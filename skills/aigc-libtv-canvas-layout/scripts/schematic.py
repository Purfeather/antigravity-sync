#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Render a colour-coded schematic (SVG) from a layout plan.

Why: on the live canvas every node shows a nearly identical icon, so the node
TYPE (image / video / audio / script) and the chain order are invisible at a
glance. This script reads the very same plan.json that layout.py produces and
draws the identical geometry, but colour-codes by type, numbers the chain
positions, and outlines the shot bands and the asset lane.

Input : plan.json  (output of `layout.py plan`)
Output: schematic.svg (standalone SVG, opens in any browser)

Usage:
  python schematic.py plan.json [--out schematic.svg] [--scale 0.052]
                                [--title "..."] [--no-labels]
"""
import json
import os
import sys

DEFAULT_SCALE = 0.052

# fill, stroke
COLORS = {
    "image":  ("#85B7EB", "#185FA5"),
    "video":  ("#5DCAA5", "#0F6E56"),
    "audio":  ("#F0997B", "#993C1D"),
    "script": ("#CECBF6", "#534AB7"),
    "text":   ("#D3D1C7", "#5F5E5A"),
}
TYPE_CN = {
    "image":  "分镜图 image",
    "video":  "成片 video",
    "audio":  "音频 audio",
    "script": "剧本 script",
    "text":   "文本 text",
}
LEGEND_ORDER = ("image", "video", "audio", "script", "text")

ZONE_LABEL = {
    "project_control": "总控条",
    "asset": "固定复用资产带",
    "shot": None,  # per-shot band label comes from the node name
}


def esc(s):
    return (str(s).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;"))


def pick_arg(argv, flag, default=None):
    if flag in argv:
        i = argv.index(flag)
        if i + 1 < len(argv):
            return argv[i + 1]
    return default


def render(plan, scale=DEFAULT_SCALE, title=None, labels=True):
    nodes = plan.get("nodes") or []
    if not nodes:
        raise SystemExit("plan contains no nodes")

    xs = [n["x"] for n in nodes]
    ys = [n["y"] for n in nodes]
    x0 = min(xs)
    y0 = min(ys)
    x1 = max(n.get("right", n["x"] + n.get("w", 622)) for n in nodes)
    y1 = max(n.get("bottom", n["y"] + n.get("h", 350)) for n in nodes)

    pad = 26
    W = int((x1 - x0) * scale) + pad * 2
    H = int((y1 - y0) * scale) + pad * 2 + 34      # +34 for the legend strip

    def px(x):
        return int((x - x0) * scale) + pad

    def py(y):
        return int((y - y0) * scale) + pad

    out = []
    out.append('<svg viewBox="0 0 %d %d" width="100%%" role="img" '
               'xmlns="http://www.w3.org/2000/svg">' % (W, H))
    out.append('<title>%s</title>'
               % esc(title or "LibTV 画布布局示意图（按节点类型着色）"))
    out.append('<desc>左侧固定复用资产带，右侧镜头带按链式排列；'
               '蓝色为分镜图，绿色为成片，橙色为音频，紫色为剧本。</desc>')

    # --- type-homogeneous row bands (one tint per node type) ----------
    # Every row of the canvas holds exactly one node type. A faint tint on
    # the row makes that layering visible at a glance.
    row_tints = {
        "image":  "#85B7EB",
        "video":  "#5DCAA5",
        "audio":  "#F0997B",
        "script": "#CECBF6",
        "text":   "#D3D1C7",
    }
    rowmap = {}
    for n in nodes:
        rowmap.setdefault(n["y"], []).append(n)
    for y, mem in sorted(rowmap.items()):
        types = set(m.get("node_type") for m in mem)
        if len(types) != 1:
            continue
        tint = row_tints.get(types.pop())
        if not tint:
            continue
        rx0 = min(m["x"] for m in mem)
        rx1 = max(m.get("right", m["x"] + m.get("w", 622)) for m in mem)
        ry0 = min(m["y"] for m in mem)
        ry1 = max(m.get("bottom", m["y"] + m.get("h", 350)) for m in mem)
        out.append('<rect x="%d" y="%d" width="%d" height="%d" rx="4" '
                   'fill="%s" opacity="0.13"/>'
                   % (px(rx0) - 4, py(ry0) - 3,
                      int((rx1 - rx0) * scale) + 8,
                      int((ry1 - ry0) * scale) + 6, tint))

    # --- shot band backgrounds (dashed, one per shot) --------------------
    shots = {}
    for n in nodes:
        s = (n.get("slots") or {}).get("shot_slot")
        if s is None:
            continue
        shots.setdefault(s, []).append(n)
    for s in sorted(shots):
        mem = shots[s]
        bx0 = min(n["x"] for n in mem)
        bx1 = max(n.get("right", n["x"] + n.get("w", 622)) for n in mem)
        by0 = min(n["y"] for n in mem)
        by1 = max(n.get("bottom", n["y"] + n.get("h", 350)) for n in mem)
        out.append('<rect x="%d" y="%d" width="%d" height="%d" rx="8" '
                   'fill="none" stroke="#8B8980" stroke-width="0.5" '
                   'stroke-dasharray="3 3" opacity="0.55"/>'
                   % (px(bx0) - 3, py(by0) - 12,
                      int((bx1 - bx0) * scale) + 6,
                      int((by1 - by0) * scale) + 15))
        if labels:
            parts = mem[0]["label"].split(" · ")
            shot_name = " · ".join(parts[:2]) if len(parts) > 1 else parts[0]
            out.append('<text x="%d" y="%d" font-family="var(--font-sans)" '
                       'font-size="11" font-weight="500" fill="#5F5E5A" '
                       'dominant-baseline="central">%s</text>'
                       % (px(bx0) - 1, py(by0) - 5, esc(shot_name)))

    # --- zone outlines: asset lane / control strip -----------------------
    for zone in ("asset", "project_control"):
        mem = [n for n in nodes if n.get("zone") == zone]
        if not mem:
            continue
        ax0 = min(n["x"] for n in mem)
        ax1 = max(n.get("right", n["x"] + n.get("w", 622)) for n in mem)
        ay0 = min(n["y"] for n in mem)
        ay1 = max(n.get("bottom", n["y"] + n.get("h", 350)) for n in mem)
        is_asset = zone == "asset"
        stroke = "#185FA5" if is_asset else "#8B8980"
        dash = "" if is_asset else ' stroke-dasharray="2 2"'
        out.append('<rect x="%d" y="%d" width="%d" height="%d" rx="8" '
                   'fill="none" stroke="%s" stroke-width="0.5" opacity="0.5"%s/>'
                   % (px(ax0) - 4, py(ay0) - 12,
                      int((ax1 - ax0) * scale) + 8,
                      int((ay1 - ay0) * scale) + 16, stroke, dash))
        if labels:
            out.append('<text x="%d" y="%d" font-family="var(--font-sans)" '
                       'font-size="11" font-weight="500" fill="%s" '
                       'dominant-baseline="central">%s</text>'
                       % (px(ax0) - 3, py(ay0) - 5, stroke, ZONE_LABEL[zone]))

    # --- nodes ------------------------------------------------------------
    for n in nodes:
        fill, stroke = COLORS.get(n.get("node_type"), ("#D3D1C7", "#5F5E5A"))
        x, y = px(n["x"]), py(n["y"])
        w = max(6, int(n.get("w", 622) * scale))
        h = max(5, int(n.get("h", 350) * scale))
        out.append('<rect x="%d" y="%d" width="%d" height="%d" rx="3" '
                   'fill="%s" stroke="%s" stroke-width="0.6"/>'
                   % (x, y, w, h, fill, stroke))
        cx, cy = x + w / 2.0, y + h / 2.0
        t = n.get("node_type")
        if t == "video":
            out.append('<path d="M %.1f %.1f L %.1f %.1f L %.1f %.1f Z" '
                       'fill="%s" opacity="0.75"/>'
                       % (cx - 3.4, cy - 4.6, cx - 3.4, cy + 4.6,
                          cx + 4.6, cy, stroke))
        elif t == "image":
            out.append('<rect x="%.1f" y="%.1f" width="7.6" height="6" rx="1" '
                       'fill="none" stroke="%s" stroke-width="0.9" opacity="0.8"/>'
                       % (cx - 3.8, cy - 3, stroke))
            out.append('<circle cx="%.1f" cy="%.1f" r="1.1" fill="%s" '
                       'opacity="0.8"/>' % (cx - 1.4, cy - 1.1, stroke))
        elif t == "audio":
            out.append('<path d="M %.1f %.1f L %.1f %.1f L %.1f %.1f" '
                       'fill="none" stroke="%s" stroke-width="1" opacity="0.8"/>'
                       % (cx - 4, cy + 1, cx - 1.4, cy - 3.4, cx + 1.4, cy + 1,
                          stroke))
            out.append('<path d="M %.1f %.1f L %.1f %.1f" fill="none" '
                       'stroke="%s" stroke-width="1" opacity="0.8"/>'
                       % (cx + 3.4, cy - 1.6, cx + 3.4, cy + 2.6, stroke))
        else:
            out.append('<rect x="%.1f" y="%.1f" width="6.4" height="8" rx="1" '
                       'fill="none" stroke="%s" stroke-width="0.9" opacity="0.8"/>'
                       % (cx - 3.2, cy - 4, stroke))
        # chain index (position inside its own type group)
        ci = (n.get("slots") or {}).get("type_index")
        if ci is None:
            ci = (n.get("slots") or {}).get("chain_index")
        if ci is None:
            ci = n.get("chain_index")
        if ci is not None and ci >= 0:
            out.append('<text x="%.1f" y="%.1f" '
                       'font-family="ui-monospace,monospace" font-size="7.5" '
                       'fill="#5F5E5A" text-anchor="middle" '
                       'dominant-baseline="central">%d</text>'
                       % (cx, y - 6, ci))

    # --- legend ------------------------------------------------------------
    ly = H - 20
    lx = pad
    for t in LEGEND_ORDER:
        if not any(n.get("node_type") == t for n in nodes):
            continue
        fill, stroke = COLORS[t]
        out.append('<rect x="%d" y="%d" width="11" height="11" rx="2" fill="%s" '
                   'stroke="%s" stroke-width="0.6"/>' % (lx, ly - 5, fill, stroke))
        out.append('<text x="%d" y="%d" font-family="var(--font-sans)" '
                   'font-size="11" fill="var(--color-text-secondary)" '
                   'dominant-baseline="central">%s</text>'
                   % (lx + 16, ly, TYPE_CN[t]))
        lx += 20 + len(TYPE_CN[t]) * 12
    out.append('<text x="%d" y="%d" font-family="var(--font-sans)" '
               'font-size="11" fill="var(--color-text-tertiary)" '
               'dominant-baseline="central">数字 = 同类型组内序号；'
               '每行只放一种类型</text>' % (lx + 14, ly))
    out.append("</svg>")
    return "\n".join(out)


def main():
    argv = sys.argv[1:]
    if not argv or argv[0].startswith("--"):
        raise SystemExit("usage: schematic.py plan.json [--out out.svg] "
                         "[--scale 0.052] [--title T] [--no-labels]")
    plan_path = argv[0]
    out_path = pick_arg(argv, "--out", "schematic.svg")
    scale = float(pick_arg(argv, "--scale", DEFAULT_SCALE))
    title = pick_arg(argv, "--title")
    labels = "--no-labels" not in argv

    with open(plan_path, encoding="utf-8") as f:
        plan = json.load(f)
    svg = render(plan, scale=scale, title=title, labels=labels)
    with open(out_path, "w", encoding="utf-8") as f:
        f.write(svg)
    counts = {}
    for n in plan.get("nodes") or []:
        counts[n.get("node_type")] = counts.get(n.get("node_type"), 0) + 1
    print("schematic written: %s (%d bytes) nodes=%s"
          % (out_path, len(svg), counts))


if __name__ == "__main__":
    main()
