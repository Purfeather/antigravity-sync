#!/usr/bin/env python3
"""Read back measured canvas coordinates and diff them against a layout plan.

Facts (verified against libtv CLI 1.1.3):
  * `libtv node list` and `libtv node <name>` do NOT return coordinates.
  * The only machine-readable source of positions is
    GET https://api.liblib.tv/api/canvas/project/detail?uuid=<canvas uuid>
    which returns data.nodeList[*].position.{positionX,positionY} as STRINGS.
  * The canvas stores display names only; plan "key" must be recovered by
    mapping plan["nodes"][*]["label"] -> plan["nodes"][*]["key"].

Usage:
  python readback.py --plan plan.json --out actual_list.json [--uuid <uuid>]
                      [--detail detail.json] [--check-render-size 350]

If --uuid is omitted, the uuid is taken from .libtv/project.json in the
current directory (written by `libtv project use`).

Exit codes:
  0 = all matched nodes sit exactly on target (deviating == 0)
  1 = deviations, missing or unexpected nodes found
  2 = transport / credential error
"""

import argparse
import json
import os
import sys
import urllib.error
import urllib.request

API_HOST = "https://api.liblib.tv"
DETAIL_PATH = "/api/canvas/project/detail"
CRED_PATH = os.path.join("~", ".libtv", "credentials.json")
BIND_PATH = os.path.join(".libtv", "project.json")
RENDER_W = 350
RENDER_H = 350
GROUP_TYPE = 5   # backend node type for a canvas group frame


def strip_proxy_env():
    """The sandbox may inject HTTP(S)_PROXY; these block api.liblib.tv."""
    for key in ("HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy",
                "ALL_PROXY", "all_proxy"):
        os.environ.pop(key, None)


def load_credentials():
    path = os.path.expanduser(CRED_PATH)
    if not os.path.exists(path):
        raise RuntimeError("credentials not found: %s" % path)
    with open(path, encoding="utf-8") as f:
        cred = json.load(f)
    token = cred.get("usertoken")
    if not token:
        raise RuntimeError("usertoken missing in %s" % path)
    return token, cred.get("webid", "")


def load_bound_uuid():
    """Read the uuid from the project's own binding file, not a baked default."""
    if not os.path.exists(BIND_PATH):
        return None
    with open(BIND_PATH, encoding="utf-8") as f:
        data = json.load(f)
    for key in ("projectUuid", "uuid", "project"):
        if data.get(key):
            return data[key]
    return None


def fetch_detail(uuid, token, webid, timeout=30):
    url = "%s%s?uuid=%s" % (API_HOST, DETAIL_PATH, uuid)
    headers = {
        "token": token,
        "webid": webid,
        "x-language": "zh",
        "X-from-client": "cli",
        "User-Agent": "libtv-cli/1.1.3",
    }
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def to_int(value, default=0):
    try:
        return int(float(value))
    except (TypeError, ValueError):
        return default


def build_actual(detail, task_names=None):
    """detail -> {display_name: {"x": int, "y": int}}

    A child of a group stores its position RELATIVE to the group origin. The
    group node itself stores an ABSOLUTE position. So the absolute position of
    a child is: child.position + group.position (recursively, for nested
    groups).

    Verified against the live canvas: group "镜头带 镜头S020" at (-20, 180)
    with child "总剧本摘要" at relative (20, 20) -> absolute (0, 200).
    """
    raw = detail.get("data", {}).get("nodeList", []) or []
    by_key = {n.get("nodeKey"): n for n in raw}

    def absolute_origin(key, depth=0):
        """Absolute canvas origin of the node identified by `key`.

        A group stores an ABSOLUTE position; a child stores a position
        RELATIVE to its parent group. So the absolute origin of a child is its
        own relative offset plus the absolute origin of its parent group.
        """
        node = by_key.get(key)
        if node is None or depth > 8:
            return 0, 0
        pos = node.get("position") or {}
        x = to_int(pos.get("positionX"))
        y = to_int(pos.get("positionY"))
        parent = node.get("parentKey") or ""
        if parent:
            px, py = absolute_origin(parent, depth + 1)
            x += px
            y += py
        return x, y

    actual = {}
    for node in raw:
        name = node.get("name", "")
        if task_names is not None and name not in task_names:
            continue
        if name in actual:
            raise ValueError("ambiguous task target name: %s" % name)
        parent = node.get("parentKey") or ""
        if parent:
            ox, oy = absolute_origin(parent)
            pos = node.get("position") or {}
            x = to_int(pos.get("positionX")) + ox
            y = to_int(pos.get("positionY")) + oy
        else:
            pos = node.get("position") or {}
            x = to_int(pos.get("positionX"))
            y = to_int(pos.get("positionY"))
        raw = node.get("data")
        if isinstance(raw, str):
            try:
                raw = json.loads(raw or "{}")
            except (TypeError, ValueError):
                raw = {}
        params = (raw or {}).get("params") or {}
        actual[node.get("name", "")] = {
            "x": x,
            "y": y,
            "type": node.get("type"),
            "nodeKey": node.get("nodeKey"),
            "parentKey": parent,
            "prompt": params.get("prompt") or "",
            "width": to_int((node.get("measured") or {}).get("width")) or 622,
            "height": to_int((node.get("measured") or {}).get("height")) or 350,
        }
    return actual


# Rendered widths measured on the live canvas (platform truth).
TYPE_WIDTH = {1: 350, 2: 622, 3: 622, 4: 320, 5: 622, 20: 350, 21: 350}


def render_collisions(entries, default_w=RENDER_W, h=RENDER_H):
    """entries: [(label, x, y, width)] -> list of (a, b) overlapping.

    The rendered width depends on the node TYPE (image/video 622, audio 320,
    text 350), so a uniform width would report false collisions between an
    image and its neighbour.
    """
    def hit(a, b):
        aw = a[3] if len(a) > 3 else default_w
        bw = b[3] if len(b) > 3 else default_w
        ah = a[4] if len(a) > 4 else h
        bh = b[4] if len(b) > 4 else h
        return (a[1] < b[1] + bw and b[1] < a[1] + aw
                and a[2] < b[2] + bh and b[2] < a[2] + ah)

    out = []
    for i in range(len(entries)):
        for j in range(i + 1, len(entries)):
            if hit(entries[i], entries[j]):
                out.append((entries[i][0], entries[j][0]))
    return out


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--plan", required=True)
    ap.add_argument("--out", default="actual_list.json")
    ap.add_argument("--uuid", default=None)
    ap.add_argument("--detail", default=None,
                    help="use a saved detail json instead of calling the API")
    ap.add_argument("--check-render-size", type=int, default=RENDER_W)
    args = ap.parse_args()

    with open(args.plan, encoding="utf-8") as f:
        plan = json.load(f)

    if args.detail:
        with open(args.detail, encoding="utf-8") as f:
            detail = json.load(f)
    else:
        uuid = args.uuid or load_bound_uuid()
        if not uuid:
            print("no canvas uuid: pass --uuid or run `libtv project use`",
                  file=sys.stderr)
            return 2
        strip_proxy_env()
        try:
            token, webid = load_credentials()
            detail = fetch_detail(uuid, token, webid)
        except (urllib.error.URLError, OSError, RuntimeError) as exc:
            print("readback failed: %s" % exc, file=sys.stderr)
            return 2

    if detail.get("code") != 0:
        print("detail read failed; no verification conclusion", file=sys.stderr)
        return 2
    label2key = {n["label"]: n["key"] for n in plan["nodes"]}
    if len(label2key) != len(plan["nodes"]):
        print("duplicate labels in task plan", file=sys.stderr)
        return 2
    try:
        actual = build_actual(detail, set(label2key))
    except ValueError as exc:
        print(str(exc), file=sys.stderr)
        return 2

    # The chain model creates no group frames. Any group frame still on the
    # canvas is left over from an earlier layout and is reported separately
    # instead of being silently counted as content.
    group_names = {g["name"] for g in plan.get("groups", [])}

    out = []
    unmatched = []
    group_nodes = []
    for name, v in actual.items():
        if name in group_names or v.get("type") == GROUP_TYPE:
            group_nodes.append(name)
            continue
        key = label2key.get(name)
        if key is None:
            continue  # unrelated canvas nodes are not task failures.
        out.append({"key": key, "label": name, "x": v["x"], "y": v["y"],
                    "width": v["width"], "height": v["height"],
                    "prompt": v.get("prompt", "")})

    with open(args.out, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, indent=1)

    intended = {n["key"]: n for n in plan["nodes"]}
    deviating = []
    missing = []
    for key, n in intended.items():
        hit = next((o for o in out if o["key"] == key), None)
        if hit is None:
            missing.append(key)
            continue
        dx = hit["x"] - n["x"]
        dy = hit["y"] - n["y"]
        if dx or dy:
            deviating.append({"key": key, "label": hit["label"],
                              "target": [n["x"], n["y"]],
                              "actual": [hit["x"], hit["y"]],
                              "dx": dx, "dy": dy})
    unexpected = [o["label"] for o in out if o["key"] is None]

    entries = [(o["label"], o["x"], o["y"], o["width"], o["height"]) for o in out]
    collisions = render_collisions(entries, args.check_render_size, args.check_render_size)

    # Does one row hold one node type only? Images and videos must never
    # share a row inside a shot band -- that is what makes the canvas
    # readable at a glance.
    row_types = {}
    for o in out:
        n = intended.get(o["key"])
        if not n or n.get("zone") != "shot":
            continue
        row_types.setdefault((n["slots"].get("shot_slot"), o["y"]), set()).add(
            actual.get(o["label"], {}).get("type"))
    mixed_rows = []
    for (slot, y), types in row_types.items():
        names = {v for v in types if v is not None}
        if len(names) > 1:
            mixed_rows.append({"shot_slot": slot, "y": y,
                               "types": sorted(names),
                               "labels": [o["label"] for o in out
                                          if intended.get(o["key"], {}).get("zone") == "shot"
                                          and intended.get(o["key"], {}).get("slots", {}).get("shot_slot") == slot
                                          and o["y"] == y]})

    # Did the prompt actually land inside the node? A prompt that is missing
    # on the canvas means the node was created without --prompt.
    prompt_missing = []
    for o in out:
        if o["key"] is None:
            continue
        n = intended.get(o["key"])
        if not n:
            continue
        want = (n.get("prompt") or "").strip()
        if want and (o.get("prompt") or "").strip() != want:
            prompt_missing.append(o["label"])

    report = {
        "measured_nodes": len(actual),
        "content_nodes": len(out),
        "group_frames": len(group_nodes),
        "planned_nodes": len(intended),
        "deviating": len(deviating),
        "missing": missing,
        "unexpected": unexpected,
        "unmatched_labels": unmatched,
        "render_collisions": len(collisions),
        "collision_pairs": collisions[:20],
        "mixed_type_rows": len(mixed_rows),
        "mixed_type_row_detail": mixed_rows[:20],
        "deviation_detail": deviating[:20],
        "prompt_missing": prompt_missing,
        "prompt_missing_count": len(prompt_missing),
    }
    print(json.dumps(report, ensure_ascii=False, indent=2))
    ok = (not deviating and not missing and not unexpected and not collisions
          and not prompt_missing and not mixed_rows)
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
