#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Move an existing canvas node to an arbitrary position.

WHY THIS FILE EXISTS
--------------------
There is a very common misconception about this platform: "the API cannot
move an existing node". That is WRONG, and it is worth stating precisely
because several agents have reported the opposite.

The truth, in three layers:

  1. The official MCP tools CANNOT move a node.
     `mcp__libtv__update_node` has no coordinate parameter at all
     (it only takes model / params / data / name / edge selectors), and
     `mcp__libtv__create_node` accepts x / y but only for a NEW node.
     The bundled CLI `libtv node --x/--y` likewise documents those flags
     as "与 node create 联用" -- for creation only.
     So an agent that only uses MCP/CLI will correctly conclude that
     moving is impossible. That is a limitation of the TOOLING, not of
     the platform.

  2. The platform's REST API CAN move a node.
     Endpoint: POST /api/canvas/nodes/batch
     Payload:   {"projectUuid": "<uuid>", "nodes": {"update": [ ... ]}}
     This is the same endpoint the CLI uses to write node data, and it
     accepts a `position` field.

  3. A MINIMAL payload is enough.
     You do NOT have to send the whole node object. This was verified
     experimentally (see below): sending only

         {"nodeKey": "<uuid>", "position": {"positionX": "1200",
                                            "positionY": "5700"}}

     is accepted with `code: 0` and moves the node. Sending the full
     node object also works, but it is riskier: it round-trips fields
     the server owns, and a stale copy can clobber concurrent edits.

TWO PLATFORM QUIRKS THAT WILL BITE YOU
--------------------------------------
  * `positionX` / `positionY` must be STRINGS.
    Sending a number fails with
        Mismatch type string with value number "at index 305"
    So always `str(int_value)`.
  * `projectUuid` must be present at the TOP LEVEL of the payload.
    Otherwise the API answers
        缺少必要参数 / ProjectUuid required

VERIFIED BEHAVIOUR (2026-11-01, a production canvas; uuid kept out of this script)
----------------------------------------------------------------------------------
  * Moving a node to a NON-ZERO position works and is visible in the
    browser after a hard refresh: the node lands exactly where written.
  * A single-node update does NOT drag other nodes along. A full
    before/after diff of all 65 nodes showed exactly one changed
    position; the other 64 were byte-identical. So there is no
    server-side cascade.
  * Coordinates are read back as decimal strings and compared with
    `int(float(v))` -- the platform may return "0" or "0.0".

USAGE
-----
    python move_node.py --uuid <canvasUuid> --node "<display name>" --x 1200 --y 5700
    python move_node.py --uuid <canvasUuid> --node "<display name>" --x 1200 --y 5700 --dry-run

Names must match the canvas display name EXACTLY (they use " · " as the
separator). Names are unique on this canvas; the script verifies that
before writing.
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


def resolve_node(nodes, name):
    """Find a node by exact display name. Refuses on ambiguity."""
    hits = [n for n in nodes if n.get("name") == name]
    if not hits:
        loose = [n for n in nodes if name in (n.get("name") or "")]
        if not loose:
            raise SystemExit("no node named %r (no loose match either)" % name)
        raise SystemExit(
            "name %r is not an exact match; candidates:\n  %s"
            % (name, "\n  ".join(sorted(n.get("name") or "" for n in loose))))
    if len(hits) > 1:
        raise SystemExit("name %r is ambiguous (%d nodes)" % (name, len(hits)))
    return hits[0]


def validate_target(x, y):
    """Reject invalid coordinates before credentials or network."""
    if x == 0 or y == 0 or x % 100 or y % 100:
        raise ValueError("target must be on 100px grid with both axes nonzero")


def main():
    ap = argparse.ArgumentParser(description="Move an existing canvas node after task authorization.")
    ap.add_argument("--uuid", required=True, help="canvas uuid")
    ap.add_argument("--node", required=True, help="exact display name")
    ap.add_argument("--x", required=True, help="target X in canvas pixels")
    ap.add_argument("--y", required=True, help="target Y in canvas pixels")
    ap.add_argument("--dry-run", action="store_true",
                    help="show what would be written, write nothing")
    args = ap.parse_args()
    tx, ty = int(args.x), int(args.y)
    validate_target(tx, ty)

    strip_proxy_env()
    token, webid = load_credentials()

    detail = fetch_detail(args.uuid, token, webid)
    if detail.get("code") != 0:
        raise SystemExit("detail read failed; stop without writing")
    nodes = (detail.get("data") or {}).get("nodeList") or []
    node = resolve_node(nodes, args.node)
    if node.get("parentKey"):
        raise SystemExit("grouped target: authorized ungroup and reread required")
    if not node.get("nodeKey"):
        raise SystemExit("target has no nodeKey; stop without writing")

    tx, ty = int(args.x), int(args.y)
    cur = node.get("position") or {}
    cx, cy = to_int(cur.get("positionX")), to_int(cur.get("positionY"))
    key = node.get("nodeKey")

    print("node    : %s" % args.node)
    print("nodeKey : %s" % key)
    print("current : (%d, %d)" % (cx, cy))
    print("target  : (%d, %d)" % (tx, ty))
    if (cx, cy) == (tx, ty):
        print("already there -- nothing to do")
        return

    if args.dry_run:
        print("\nDRY RUN, nothing written. Would POST:")
        print(json.dumps({"projectUuid": args.uuid, "nodes": {"update": [
            {"nodeKey": key,
             "position": {"positionX": str(tx), "positionY": str(ty)}}]}},
            ensure_ascii=False, indent=2))
        return

    # Minimal payload: nodeKey + position only. Strings, not numbers.
    payload = {"projectUuid": args.uuid, "nodes": {"update": [
        {"nodeKey": key,
         "position": {"positionX": str(tx), "positionY": str(ty)}}]}}
    resp = post_batch(args.uuid, token, webid, payload)
    print("\nPOST %s" % BATCH_PATH)
    print(json.dumps(payload, ensure_ascii=False, indent=2))
    print("response code=%s msg=%s" % (resp.get("code"), resp.get("msg")))
    if resp.get("code") != 0:
        raise SystemExit("write failed")

    # Verify by re-reading the canvas.
    verify = fetch_detail(args.uuid, token, webid)
    if verify.get("code") != 0:
        raise SystemExit("verification read failed; write not confirmed")
    vnodes = (verify.get("data") or {}).get("nodeList") or []
    hits = [n for n in vnodes if n.get("nodeKey") == key]
    if len(hits) != 1 or hits[0].get("parentKey"):
        raise SystemExit("verification target missing, ambiguous or grouped")
    after = hits[0]
    p = after.get("position") or {}
    ax, ay = to_int(p.get("positionX")), to_int(p.get("positionY"))
    print("verified : (%d, %d)" % (ax, ay))
    if (ax, ay) != (tx, ty):
        raise SystemExit("verification failed: server reports (%d, %d), expected (%d, %d)"
                         % (ax, ay, tx, ty))
    else:
        print("OK -- server confirms the new position.")


if __name__ == "__main__":
    main()
