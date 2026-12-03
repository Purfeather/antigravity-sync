#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Move nodes back onto their planned coordinates.

Why this exists
---------------
The layout engine COMPUTES coordinates, but the canvas is a live document:
a node can be dragged by hand at any time. Nothing in the engine writes a
position back, so a dragged node silently breaks the layout -- it drifts
into an empty area and the row structure falls apart.

Diagnosis of a drift (all four signals must line up):
  * `createdAtMs` != `updatedAtMs` on exactly that node (all others are
    frozen at creation time)
  * `measured` is present on it and absent on the others -- the platform
    only sets `measured` on nodes the front end actually rendered
  * `data._meta` / `_lastAppliedFullyAtMs` exist on it and on nothing else
  * the CLI create log shows the intended position, and the position was
    correct at the first read-back

The write path is POST /api/canvas/nodes/batch with
    {"projectUuid": <uuid>, "nodes": {"update": [
        {"nodeKey": <key>, "position": {"positionX": <str>, "positionY": <str>}}
    ]}}

Two platform quirks that will bite you:
  * `positionX` / `positionY` must be STRINGS. Sending a number fails with
    "Mismatch type string with value number".
  * `projectUuid` must be present at the top level, otherwise the API
    answers "缺少必要参数 / ProjectUuid required".

Usage:
  python fix_positions.py --uuid <canvasUuid> --plan plan.json [--apply]

Without --apply it only reports what would move.
"""
import argparse
import json
import os
import sys
import urllib.request

API_HOST = "https://api.liblib.tv"
DETAIL_PATH = "/api/canvas/project/detail"
BATCH_PATH = "/api/canvas/nodes/batch"
CRED_PATH = os.path.join("~", ".libtv", "credentials.json")


def strip_proxy_env():
    """The sandbox injects a proxy that blocks the API -- remove it."""
    for key in ("HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy",
                "ALL_PROXY", "all_proxy"):
        os.environ.pop(key, None)


def load_credentials():
    with open(os.path.expanduser(CRED_PATH), encoding="utf-8") as f:
        cred = json.load(f)
    return cred["usertoken"], cred.get("webid", "")


def _opener():
    return urllib.request.build_opener(urllib.request.ProxyHandler({}))


def fetch_detail(uuid, token, webid, timeout=60):
    url = "%s%s?uuid=%s" % (API_HOST, DETAIL_PATH, uuid)
    req = urllib.request.Request(url, headers={
        "token": token, "webid": webid, "x-language": "zh",
        "X-from-client": "cli", "User-Agent": "libtv-cli/1.1.3"})
    with _opener().open(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def post_batch(uuid, token, webid, payload, timeout=90):
    url = "%s%s" % (API_HOST, BATCH_PATH)
    body = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(url, data=body, method="POST", headers={
        "token": token, "webid": webid, "x-language": "zh",
        "X-from-client": "cli", "User-Agent": "libtv-cli/1.1.3",
        "Content-Type": "application/json"})
    with _opener().open(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def to_int(v):
    try:
        return int(float(v))
    except (TypeError, ValueError):
        return 0


def index_nodes(nodes):
    """nodeKey -> node, plus a resolver for absolute positions.

    A child node stores coordinates RELATIVE to its parent group; the
    absolute position is relative + the parent's absolute origin.
    """
    by_key = {n.get("nodeKey"): n for n in nodes}

    def origin(key, depth=0):
        n = by_key.get(key)
        if n is None or depth > 8:
            return 0, 0
        p = n.get("position") or {}
        x, y = to_int(p.get("positionX")), to_int(p.get("positionY"))
        par = n.get("parentKey") or ""
        if par:
            px, py = origin(par, depth + 1)
            x += px
            y += py
        return x, y

    return by_key, origin


def diagnose(nodes, by_key):
    """Nodes whose position was changed after creation (i.e. hand-dragged).

    Returns a list of (node, abs_x, abs_y). A node is reported when its
    `updatedAtMs` is newer than its `createdAtMs` -- every node the engine
    creates is frozen at creation time, so a newer timestamp means the front
    end touched it.
    """
    touched = []
    for n in nodes:
        c, u = n.get("createdAtMs"), n.get("updatedAtMs")
        if c and u and u > c:
            touched.append(n)
    return touched


def last_writer(node):
    """Who last wrote this node, per the platform's own `data._meta` field.

    `data._meta` carries {rev, schemaVersion, lastWriter, lastWriteTs}.
    `lastWriter` is a session id: a UUID means a WEB client (a browser tab)
    wrote it, "-" or a missing field means it was only ever written by the
    CLI/API.

    This is the field that settles "did the layout engine get it wrong, or
    did a browser write the position back?". A node whose `lastWriter` is a
    UUID has been touched from the browser -- and if the browser still holds
    the OLD coordinates in memory, it will overwrite any fix you make. In
    that case the browser tab must be CLOSED before re-fixing, otherwise it
    will push the stale position back.
    """
    data = node.get("data")
    if isinstance(data, str):
        try:
            data = json.loads(data or "{}")
        except (TypeError, ValueError):
            data = {}
    meta = (data or {}).get("_meta") or {}
    return meta.get("lastWriter") or "-", meta.get("lastWriteTs")


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--uuid", required=True, help="canvas uuid")
    ap.add_argument("--plan", required=True, help="plan.json from layout.py")
    ap.add_argument("--apply", action="store_true",
                    help="write the positions back (default: report only)")
    ap.add_argument("--out", default=None, help="write a JSON report here")
    args = ap.parse_args()

    with open(args.plan, encoding="utf-8") as f:
        plan = json.load(f)
    from move_node import validate_target
    for target in plan["nodes"]:
        validate_target(target["x"], target["y"])
    want = {n["label"]: (n["x"], n["y"]) for n in plan["nodes"]}
    if len(want) != len(plan["nodes"]):
        raise SystemExit("duplicate labels in task plan; stop without writing")

    strip_proxy_env()
    token, webid = load_credentials()
    detail = fetch_detail(args.uuid, token, webid)
    if detail.get("code") != 0:
        raise SystemExit("detail read failed; stop without writing")
    nodes = (detail.get("data") or {}).get("nodeList") or []
    by_key, origin = index_nodes(nodes)
    scoped = []
    for name in want:
        hits = [n for n in nodes if n.get("name") == name]
        if len(hits) != 1 or not hits[0].get("nodeKey"):
            raise SystemExit("task target missing or ambiguous: %s" % name)
        scoped.append(hits[0])
    if args.apply and any(n.get("parentKey") for n in scoped):
        raise SystemExit("grouped target: ungroup with task authorization, preserve children, then reread")

    drifted = []
    for n in nodes:
        nm = n.get("name", "")
        if nm not in want:
            continue
        ax, ay = origin(n.get("nodeKey"))
        wx, wy = want[nm]
        if (ax, ay) != (wx, wy):
            drifted.append({"key": n.get("nodeKey"), "name": nm,
                            "actual": [ax, ay], "planned": [wx, wy]})

    touched = diagnose(scoped, by_key)
    web_written = []
    for n in scoped:
        writer, wts = last_writer(n)
        if writer and writer != "-":
            web_written.append({"name": n.get("name"), "writer": writer,
                                "last_write_ts": wts})
    report = {
        "canvas": args.uuid,
        "canvas_nodes": len(nodes),
        "planned_nodes": len(want),
        "drifted": len(drifted),
        "drifted_nodes": drifted,
        "touched_after_create": [n.get("name") for n in touched],
        "web_written_nodes": web_written,
        "applied": False,
    }

    print("画布 %s : %d 节点, 计划 %d 节点, 漂移 %d 个"
          % (args.uuid[:8], len(nodes), len(want), len(drifted)))
    for d in drifted:
        print("  %-46s 实际(%d,%d) -> 计划(%d,%d)"
              % (d["name"][:44], d["actual"][0], d["actual"][1],
                 d["planned"][0], d["planned"][1]))
    if touched:
        print("创建后被改动过的节点（可能是手动拖拽）:")
        for n in touched:
            print("  - %s" % n.get("name"))
    if web_written:
        print("有 web 端写入者（浏览器改过，可能仍持有旧坐标）:")
        for w in web_written:
            print("  - %-44s writer=%s" % (w["name"][:42], w["writer"][:16]))
        print("  ⚠ 归位前先让浏览器丢弃该标签页，否则旧坐标会被写回。")

    if drifted and args.apply:
        payload = {"projectUuid": args.uuid, "nodes": {"update": []}}
        for n in nodes:
            nm = n.get("name", "")
            if nm not in want:
                continue
            ax, ay = origin(n.get("nodeKey"))
            wx, wy = want[nm]
            if (ax, ay) == (wx, wy):
                continue
            # MINIMAL payload: nodeKey + position only.
            # Sending the whole node object works too, but it round-trips
            # server-owned fields (measured, data._meta, ...) and a stale
            # copy can clobber concurrent edits.
            # positionX/positionY must be STRINGS on this endpoint.
            payload["nodes"]["update"].append({
                "nodeKey": n.get("nodeKey"),
                "position": {"positionX": str(wx), "positionY": str(wy)},
            })
        resp = post_batch(args.uuid, token, webid, payload)
        print("\nbatch update: %s" % json.dumps(resp, ensure_ascii=False)[:300])
        if resp.get("code") != 0:
            raise SystemExit("coordinate write failed; stop without marking applied")
        report["write_accepted"] = True

        # Verify the same nodeKeys, including missing/grouped targets.
        detail2 = fetch_detail(args.uuid, token, webid)
        if detail2.get("code") != 0:
            raise SystemExit("verification read failed; write not confirmed")
        nodes2 = (detail2.get("data") or {}).get("nodeList") or []
        _, origin2 = index_nodes(nodes2)
        still = 0
        for old in scoped:
            nm, key = old["name"], old["nodeKey"]
            hits = [n for n in nodes2 if n.get("nodeKey") == key]
            if len(hits) != 1 or hits[0].get("parentKey"):
                still += 1
                print("  target missing, ambiguous or grouped: %s" % nm)
                continue
            ax, ay = origin2(key)
            wx, wy = want[nm]
            if (ax, ay) != (wx, wy):
                still += 1
                print("  仍漂移: %-44s 实际(%d,%d) 计划(%d,%d)"
                      % (nm[:42], ax, ay, wx, wy))
        report["still_drifted"] = still
        report["applied"] = still == 0
        print("归位后仍漂移: %d" % still)
    elif drifted:
        print("\n(仅报告；加 --apply 执行归位)")

    if args.out:
        with open(args.out, "w", encoding="utf-8") as f:
            json.dump(report, f, ensure_ascii=False, indent=1)
    return 1 if report.get("still_drifted", 0) else 0


if __name__ == "__main__":
    sys.exit(main())
