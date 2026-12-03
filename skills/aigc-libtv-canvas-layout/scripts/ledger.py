#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Canvas ledger -- the canvas's own memory, independent of the conversation.

WHY THIS EXISTS
    Chat history is not a reliable record of the canvas. It gets compacted,
    it belongs to one session, and it cannot see what another session, another
    operator, or the user's own mouse did. Every one of those leaves the canvas
    in a state the current conversation does not know about.

    The ledger is a file on disk keyed by nodeKey (the platform's stable id,
    NOT the display name -- names repeat and names get edited). It records what
    each node is, where it is, and which zone/band/column it belongs to, plus
    when it was first and last seen. `sync` diffs the live canvas against it
    and reports what changed while nobody was looking.

USAGE
    ledger.py init    [--dir D] [--uuid U]          first snapshot
    ledger.py sync    [--dir D] [--uuid U] [--apply]  diff, optionally record
    ledger.py report  [--dir D]                     rewrite CANVAS.md

STORAGE (default ./.workbuddy/canvas-ledger/)
    ledger.json          authoritative node table
    CANVAS.md            human-readable inventory + change log
    history/<ts>.json    one file per sync that found a change

The output is deliberately verbose about *what changed and when*: that is the
part a fresh session cannot reconstruct.
"""
import argparse
import json
import os
import sys
import urllib.request
from datetime import datetime

API = "https://api.liblib.tv"
DETAIL = "/api/canvas/project/detail"
CRED = os.path.join("~", ".libtv", "credentials.json")
SCHEMA = 1

ZONE_SPLIT_X = 0        # x >= 0 -> shot area, x < 0 -> asset lane
BAND_SPLIT = 800        # y gap that starts a new band
COL_SPLIT = 250         # x gap that starts a new column inside a band
SKILL_VERSION = "0.1.0"

ZONE_NAME = {"asset": "资产区", "shot": "镜头区"}


# ------------------------------------------------------------------ canvas ---

def strip_proxy():
    for k in ("HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy",
              "ALL_PROXY", "all_proxy"):
        os.environ.pop(k, None)


def creds():
    c = json.load(open(os.path.expanduser(CRED), encoding="utf-8"))
    return c["usertoken"], c.get("webid", "")


def fetch(uuid):
    strip_proxy()
    t, w = creds()
    url = "%s%s?uuid=%s" % (API, DETAIL, uuid)
    req = urllib.request.Request(url, headers={
        "token": t, "webid": w, "x-language": "zh",
        "X-from-client": "cli", "User-Agent": "libtv-cli/1.1.3"})
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    with opener.open(req, timeout=60) as r:
        return json.loads(r.read().decode("utf-8"))


def toi(v):
    try:
        return int(float(v))
    except (TypeError, ValueError):
        return 0


def read_canvas(detail):
    """nodeKey -> everything the ledger needs to remember about a node."""
    out = {}
    for n in (detail.get("data") or {}).get("nodeList") or []:
        p = n.get("position") or {}
        m = n.get("measured") or {}
        try:
            dat = json.loads(n.get("data") or "{}")
        except Exception:
            dat = {}
        meta = dat.get("_meta") or {}
        key = n.get("nodeKey")
        if not key:
            continue
        out[key] = {
            "label": n.get("name", ""),
            "type": dat.get("type") or "image",
            "x": toi(p.get("positionX")),
            "y": toi(p.get("positionY")),
            "w": toi(m.get("width")) or 622,
            "h": toi(m.get("height")) or 350,
            "createdAtMs": n.get("createdAtMs") or 0,
            "updatedAtMs": n.get("updatedAtMs") or 0,
            "lastWriter": meta.get("lastWriter") or "",
            "stale": bool(dat.get("isStale")),
        }
    return out


# ---------------------------------------------------------------- structure ---

def annotate(nodes):
    """Assign zone / band / column / row from geometry only (names never read)."""
    for zone in ("asset", "shot"):
        mem = [n for n in nodes.values()
               if ("shot" if n["x"] >= ZONE_SPLIT_X else "asset") == zone]
        if not mem:
            continue
        # bands: split on vertical gaps
        mem.sort(key=lambda n: (n["y"], n["x"]))
        bands, cur = [], [mem[0]]
        for a, b in zip(mem, mem[1:]):
            if b["y"] - a["y"] > BAND_SPLIT:
                bands.append(cur)
                cur = [b]
            else:
                cur.append(b)
        bands.append(cur)
        for bi, band in enumerate(bands):
            # columns: split on horizontal gaps, right to left
            band.sort(key=lambda n: -n["x"])
            cols, cur = [], [band[0]]
            for a, b in zip(band, band[1:]):
                if a["x"] - b["x"] > COL_SPLIT:
                    cols.append(cur)
                    cur = [b]
                else:
                    cur.append(b)
            cols.append(cur)
            for ci, col in enumerate(cols):
                col.sort(key=lambda n: n["y"])
                for ri, n in enumerate(col):
                    n["zone"] = zone
                    n["band"] = bi
                    n["col"] = ci
                    n["row"] = ri
    for n in nodes.values():
        n.setdefault("zone", "shot" if n["x"] >= ZONE_SPLIT_X else "asset")
        n.setdefault("band", 0)
        n.setdefault("col", 0)
        n.setdefault("row", 0)
    return nodes


def bounds(nodes):
    if not nodes:
        return {}
    xs = [n["x"] for n in nodes.values()]
    ys = [n["y"] for n in nodes.values()]
    return {"x": [min(xs), max(n["x"] + n["w"] for n in nodes.values())],
            "y": [min(ys), max(n["y"] + n["h"] for n in nodes.values())]}


# ------------------------------------------------------------------- ledger ---

def paths(d):
    return (os.path.join(d, "ledger.json"),
            os.path.join(d, "CANVAS.md"),
            os.path.join(d, "history"))


def load_ledger(d):
    p, _, _ = paths(d)
    if not os.path.exists(p):
        return None
    return json.load(open(p, encoding="utf-8"))


def save_ledger(d, data):
    p, _, _ = paths(d)
    os.makedirs(d, exist_ok=True)
    json.dump(data, open(p, "w", encoding="utf-8"), ensure_ascii=False, indent=1)


def now():
    return datetime.now().astimezone().isoformat(timespec="seconds")


def diff(old, new):
    """What changed between the ledger and the live canvas."""
    ok, nk = set(old), set(new)
    added = sorted(nk - ok)
    removed = sorted(ok - nk)
    moved, renamed = [], []
    for k in sorted(ok & nk):
        a, b = old[k], new[k]
        if (a["x"], a["y"]) != (b["x"], b["y"]):
            moved.append({"key": k, "label": b["label"],
                          "from": [a["x"], a["y"]], "to": [b["x"], b["y"]]})
        elif a["label"] != b["label"]:
            renamed.append({"key": k, "from": a["label"], "to": b["label"]})
    return {"added": added, "removed": removed, "moved": moved,
            "renamed": renamed}


def describe(delta, new, old):
    lines = []
    if delta["added"]:
        lines.append("新增 %d 个：" % len(delta["added"]))
        for k in delta["added"]:
            n = new[k]
            lines.append("  + %s  (%s, %d,%d)" % (n["label"], n["type"], n["x"], n["y"]))
    if delta["removed"]:
        lines.append("删除 %d 个：" % len(delta["removed"]))
        for k in delta["removed"]:
            n = old[k]
            lines.append("  - %s  (%s, %d,%d)" % (n["label"], n["type"], n["x"], n["y"]))
    if delta["moved"]:
        lines.append("移动 %d 个：" % len(delta["moved"]))
        for m in delta["moved"]:
            lines.append("  ~ %s  %s -> %s" % (m["label"], m["from"], m["to"]))
    if delta["renamed"]:
        lines.append("改名 %d 个：" % len(delta["renamed"]))
        for r in delta["renamed"]:
            lines.append("  = %s -> %s" % (r["from"], r["to"]))
    return lines


def empty_delta(delta):
    return not any(delta[k] for k in ("added", "removed", "moved", "renamed"))


# ------------------------------------------------------------------- report ---

def write_report(d, ledger):
    _, md_path, _ = paths(d)
    nodes = ledger["nodes"]
    t = ledger.get("syncedAt", "")
    b = ledger.get("bounds") or {}
    out = []
    out.append("# 画布节点登记册")
    out.append("")
    out.append("> 本文件为可选机器登记历史报告，不是唯一实时事实来源；以各条观测时间为准。")
    out.append("> 项目的主状态入口以该项目的规则或绑定配置为准；本文件不每次必读、不自动全量sync。")
    out.append("> 仅更新本任务已核实范围与时间；实时观测优先，业务定稿另核用户确认。绑定必查、引用必查、不查顺序。")
    out.append("")
    out.append("| 项 | 值 |")
    out.append("|---|---|")
    out.append("| 生成时间 | %s |" % t)
    out.append("| 项目 | `%s` |" % ledger.get("projectUuid", ""))
    out.append("| skill 版本 | %s |" % ledger.get("skillVersion", ""))
    out.append("| 节点总数 | **%d** |" % len(nodes))
    if b:
        out.append("| X 范围 | %d ~ %d |" % (b["x"][0], b["x"][1]))
        out.append("| Y 范围 | %d ~ %d |" % (b["y"][0], b["y"][1]))
    hist = ledger.get("changeLog") or []
    out.append("| 最近一次变更 | %s |" % (hist[-1]["at"] if hist else "—"))
    out.append("")

    for zone in ("asset", "shot"):
        mem = [n for n in nodes.values() if n.get("zone") == zone]
        if not mem:
            continue
        out.append("## %s（%d 个）" % (ZONE_NAME[zone], len(mem)))
        out.append("")
        bands = sorted({n.get("band", 0) for n in mem})
        for bi in bands:
            bmem = [n for n in mem if n.get("band") == bi]
            ys = [n["y"] for n in bmem]
            cols = len({n.get("col", 0) for n in bmem})
            out.append("### 第 %d 带（y %d~%d，%d 列，%d 个）"
                       % (bi + 1, min(ys), max(ys), cols, len(bmem)))
            out.append("")
            out.append("| 列 | 行 | 名称 | 类型 | 坐标 | 尺寸 |")
            out.append("|---|---|---|---|---|---|")
            for n in sorted(bmem, key=lambda n: (n.get("col", 0), n.get("row", 0))):
                out.append("| %d | %d | %s | %s | (%d, %d) | %d×%d |"
                           % (n.get("col", 0) + 1, n.get("row", 0) + 1,
                              n["label"].replace("|", "/"), n["type"],
                              n["x"], n["y"], n["w"], n["h"]))
            out.append("")

    out.append("## 变更记录（最近 20 条）")
    out.append("")
    if not hist:
        out.append("（暂无）")
    else:
        for h in hist[-20:]:
            out.append("- `%s` 新增 %d / 删除 %d / 移动 %d / 改名 %d"
                       % (h["at"], h["added"], h["removed"], h["moved"], h["renamed"]))
            for line in h.get("detail", [])[:12]:
                out.append("  - " + line.strip())
    out.append("")
    os.makedirs(d, exist_ok=True)
    open(md_path, "w", encoding="utf-8").write("\n".join(out))
    return md_path


# --------------------------------------------------------------------- main ---

def cmd_init(a):
    if not a.uuid:
        raise SystemExit("missing --uuid; read it from the project binding, never guess")
    detail = fetch(a.uuid)
    nodes = annotate(read_canvas(detail))
    ts = now()
    for n in nodes.values():
        n["firstSeenAt"] = ts
        n["lastSeenAt"] = ts
    ledger = {"schema": SCHEMA, "skillVersion": SKILL_VERSION,
              "projectUuid": a.uuid, "syncedAt": ts,
              "bounds": bounds(nodes), "nodes": nodes, "changeLog": []}
    save_ledger(a.dir, ledger)
    md = write_report(a.dir, ledger)
    print("登记册已建立：%d 个节点" % len(nodes))
    print("  %s" % os.path.join(a.dir, "ledger.json"))
    print("  %s" % md)
    return 0


def cmd_sync(a):
    ledger = load_ledger(a.dir)
    if ledger is None:
        print("还没有登记册，请先运行 init")
        return 1
    uuid = a.uuid or ledger.get("projectUuid")
    if not uuid:
        raise SystemExit("missing --uuid and ledger has no bound projectUuid; read it from the project binding")
    detail = fetch(uuid)
    live = annotate(read_canvas(detail))
    old = ledger["nodes"]
    delta = diff(old, live)
    ts = now()

    if empty_delta(delta):
        print("画布与登记册一致：%d 个节点，无变化" % len(live))
        if a.apply:
            ledger["syncedAt"] = ts
            for k, n in live.items():
                old[k]["lastSeenAt"] = ts
            save_ledger(a.dir, ledger)
        return 0

    print("发现画布变化（%s）：" % ts)
    lines = describe(delta, live, old)
    for line in lines:
        print("  " + line)

    if not a.apply:
        print("(dry run；加 --apply 写入登记册)")
        return 0

    # merge: keep firstSeen, refresh the rest
    for k, n in live.items():
        prev = old.get(k)
        n["firstSeenAt"] = prev["firstSeenAt"] if prev else ts
        n["lastSeenAt"] = ts
    removed = [dict(label=old[k]["label"], x=old[k]["x"], y=old[k]["y"],
                    key=k) for k in delta["removed"]]
    ledger["nodes"] = live
    ledger["syncedAt"] = ts
    ledger["bounds"] = bounds(live)
    ledger.setdefault("changeLog", []).append({
        "at": ts,
        "added": len(delta["added"]), "removed": len(delta["removed"]),
        "moved": len(delta["moved"]), "renamed": len(delta["renamed"]),
        "detail": lines,
        "removedNodes": removed,
    })
    ledger["changeLog"] = ledger["changeLog"][-200:]
    save_ledger(a.dir, ledger)

    _, _, hd = paths(a.dir)
    os.makedirs(hd, exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    json.dump({"at": ts, "projectUuid": uuid, "delta": delta},
              open(os.path.join(hd, "sync-%s.json" % stamp), "w", encoding="utf-8"),
              ensure_ascii=False, indent=1)
    md = write_report(a.dir, ledger)
    print("登记册已更新（%d 个节点），%s" % (len(live), md))
    return 0


def cmd_report(a):
    ledger = load_ledger(a.dir)
    if ledger is None:
        print("还没有登记册")
        return 1
    md = write_report(a.dir, ledger)
    print(md)
    return 0


def main():
    ap = argparse.ArgumentParser(description="LibTV canvas ledger")
    ap.add_argument("cmd", choices=["init", "sync", "report"])
    ap.add_argument("--dir", default=os.path.join(".workbuddy", "canvas-ledger"))
    ap.add_argument("--uuid", default=None,
                    help="canvas uuid; no project default baked into this script")
    ap.add_argument("--apply", action="store_true")
    a = ap.parse_args()
    return {"init": cmd_init, "sync": cmd_sync, "report": cmd_report}[a.cmd](a)


if __name__ == "__main__":
    sys.exit(main())
