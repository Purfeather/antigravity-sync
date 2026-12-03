#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Put hand-dragged strays into their row / column tail -- nothing else moves.

The user duplicates a card and drags it somewhere; it lands in the gap
between two rows. This script answers: which row does it belong to, and
where is that row's next free slot?

Rules (geometry only -- display names are never read):

    shot area (x >= 0)
        row   = the row of the SAME node type whose y is nearest
        slot  = row_max_right + 800, on that row's y
        no row count limit; extend right and check collisions

    asset lane (x < 0)
        column = the column (x within COL_TOL of a column line) whose cards
                 vertically bracket the stray
        slot   = column_tail_y + row_h, at that column's x

Everything that is already placed keeps its coordinate; the stray is the
only node that moves.
"""
import argparse
import json
import os
import sys
import urllib.request

API = "https://api.liblib.tv"
DETAIL = "/api/canvas/project/detail"
BATCH = "/api/canvas/nodes/batch"
CRED = os.path.join("~", ".libtv", "credentials.json")
GRID = 100
GAP = 100
CELL = 800            # image / video chain step
COL_TOL = 120         # x tolerance for "same column"
# Shot rows have no version-count cap.


def strip_proxy():
    for k in ("HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy",
              "ALL_PROXY", "all_proxy"):
        os.environ.pop(k, None)


def creds():
    c = json.load(open(os.path.expanduser(CRED), encoding="utf-8"))
    return c["usertoken"], c.get("webid", "")


def op():
    return urllib.request.build_opener(urllib.request.ProxyHandler({}))


def hdr(t, w, body=False):
    h = {"token": t, "webid": w, "x-language": "zh",
         "X-from-client": "cli", "User-Agent": "libtv-cli/1.1.3"}
    if body:
        h["Content-Type"] = "application/json"
    return h


def fetch(uuid, t, w):
    r = urllib.request.Request("%s%s?uuid=%s" % (API, DETAIL, uuid), headers=hdr(t, w))
    with op().open(r, timeout=60) as f:
        return json.loads(f.read().decode("utf-8"))


def post(uuid, t, w, payload):
    r = urllib.request.Request("%s%s" % (API, BATCH), data=json.dumps(payload).encode(),
                               method="POST", headers=hdr(t, w, True))
    with op().open(r, timeout=90) as f:
        return json.loads(f.read().decode("utf-8"))


def toi(v):
    try:
        return int(float(v))
    except (TypeError, ValueError):
        return 0


def snapshot(detail):
    out = []
    for n in (detail.get("data") or {}).get("nodeList") or []:
        p = n.get("position") or {}
        m = n.get("measured") or {}
        dat = n.get("data") or {}
        if isinstance(dat, str):
            try:
                dat = json.loads(dat)
            except (TypeError, ValueError):
                dat = {}
        if not isinstance(dat, dict):
            dat = {}
        out.append({"key": n.get("nodeKey"), "label": n.get("name", ""),
                    "x": toi(p.get("positionX")), "y": toi(p.get("positionY")),
                    "w": toi(m.get("width")) or 622, "h": toi(m.get("height")) or 350,
                    "type": n.get("type") or dat.get("type") or "image",
                    "created": n.get("createdAtMs") or 0})
    return out


def ceil100(v):
    return int(((v + GRID - 1) // GRID) * GRID)


def shot_target(stray, placed):
    """Same-type row with the nearest y; slot after its last card."""
    rows = {}
    for n in placed:
        if n["x"] < 0 or n["type"] != stray["type"]:
            continue
        rows.setdefault(n["y"], []).append(n)
    if not rows:
        return None, "no row of type %s" % stray["type"]
    y = min(rows, key=lambda yy: abs(yy - stray["y"]))
    row = sorted(rows[y], key=lambda n: n["x"])
    tail = max(row, key=lambda n: n["x"] + n["w"])
    x = max(ceil100(tail["x"] + CELL), ceil100(tail["x"] + tail["w"] + GAP))
    if x == 0 or y == 0 or x % GRID or y % GRID:
        return None, "target would violate nonzero 100px grid"
    return x, y


def asset_target(stray, placed):
    """Column whose x matches; slot after the column's last card."""
    cols = {}
    for n in placed:
        if n["x"] >= 0:
            continue
        cols.setdefault(n["x"], []).append(n)
    if not cols:
        return None, "no asset columns"
    cx = min(cols, key=lambda xx: abs(xx - stray["x"]))
    if abs(cx - stray["x"]) > COL_TOL:
        return None, "no column within %dpx of x=%d (nearest %d)" % (
            COL_TOL, stray["x"], cx)
    col = sorted(cols[cx], key=lambda n: n["y"])
    bottom = max(n["y"] + n["h"] for n in col)
    y = ceil100(bottom + GAP)
    if cx == 0 or y == 0 or cx % GRID or y % GRID:
        return None, "target would violate nonzero 100px grid"
    return cx, y


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("uuid")
    parser.add_argument("prev_plan")
    parser.add_argument("--node", action="append", required=True,
                        help="exact task target name; repeat for multiple targets")
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    uuid, prev_plan, apply = args.uuid, args.prev_plan, args.apply

    strip_proxy()
    t, w = creds()
    detail = fetch(uuid, t, w)
    if detail.get("code") != 0:
        raise SystemExit("detail read failed; stop without writing")
    # This geometry helper does not resolve group-local coordinates.
    # Refuse rather than treating local positions as absolute obstacles.
    if any(n.get("parentKey") for n in (detail.get("data") or {}).get("nodeList", [])):
        raise SystemExit("group-local geometry unsupported; use task-scoped absolute plan")
    nodes = snapshot(detail)

    # The prior plan is context only, not permission to move extra nodes.
    with open(prev_plan, encoding="utf-8") as f:
        json.load(f)["nodes"]
    targets = set(args.node)
    for name in targets:
        if sum(n["label"] == name for n in nodes) != 1:
            raise SystemExit("task target missing or ambiguous: %s" % name)
    strays = [n for n in nodes if n["label"] in targets]
    placed = [n for n in nodes if n["label"] not in targets]

    print("canvas=%d known=%d strays=%d" % (len(nodes), len(placed), len(strays)))
    moves = []
    for s in strays:
        if s["x"] >= 0:
            tgt = shot_target(s, placed)
            kind = "shot row"
        else:
            tgt = asset_target(s, placed)
            kind = "asset column"
        if tgt[0] is None:
            print("  SKIP %-42s %s" % (s["label"][:40], tgt[1]))
            continue
        x, y = tgt
        moves.append((s, x, y))
        placed.append(dict(s, x=x, y=y))
        print("  %-44s (%5d,%5d) -> (%5d,%5d)  %s" % (s["label"][:42], s["x"], s["y"], x, y, kind))

    # Keep skipped targets in the collision scene; never silently omit them.
    moved_keys = {s["key"] for s, _, _ in moves}
    final = [dict(n) for n in placed] + [dict(s) for s in strays if s["key"] not in moved_keys]
    bad = []
    for i in range(len(final)):
        for j in range(i + 1, len(final)):
            a, b = final[i], final[j]
            if a["key"] not in moved_keys and b["key"] not in moved_keys:
                continue
            if (a["x"] + a["w"] + GAP <= b["x"] or b["x"] + b["w"] + GAP <= a["x"]
                    or a["y"] + a["h"] + GAP <= b["y"] or b["y"] + b["h"] + GAP <= a["y"]):
                continue
            bad.append((a["label"][:26], b["label"][:26]))
    print("proposed moves=%d collisions=%d" % (len(moves), len(bad)))
    for p in bad[:8]:
        print("   ", p)
    if bad:
        print("abort: the targets would collide")
        return 2

    if not moves:
        print("nothing to place")
        return 0
    if not apply:
        print("(dry run; add --apply)")
        return 0

    payload = {"projectUuid": uuid, "nodes": {"update": []}}
    by_key = {n.get("nodeKey"): n for n in (detail.get("data") or {}).get("nodeList") or []}
    for s, x, y in moves:
        if by_key[s["key"]].get("parentKey"):
            raise SystemExit("grouped target: authorized ungroup and reread required")
        payload["nodes"]["update"].append({
            "nodeKey": s["key"],
            "position": {"positionX": str(x), "positionY": str(y)}})
    response = post(uuid, t, w, payload)
    print("batch:", json.dumps(response, ensure_ascii=False)[:160])
    if response.get("code") != 0:
        raise SystemExit("coordinate write failed; stop without further calls")

    d2 = fetch(uuid, t, w)
    if d2.get("code") != 0:
        raise SystemExit("verification read failed; write not confirmed")
    raw_after = (d2.get("data") or {}).get("nodeList") or []
    after = {n["key"]: (n["x"], n["y"]) for n in snapshot(d2)}
    bad2 = [(s["label"], after.get(s["key"]), (x, y)) for s, x, y in moves
            if after.get(s["key"]) != (x, y)
            or sum(n.get("nodeKey") == s["key"] for n in raw_after) != 1
            or any(n.get("parentKey") for n in raw_after if n.get("nodeKey") == s["key"])]
    print("remaining mismatches: %d" % len(bad2))
    for b in bad2:
        print("   ", b)
    return 0 if not bad2 else 1


if __name__ == "__main__":
    sys.exit(main())
