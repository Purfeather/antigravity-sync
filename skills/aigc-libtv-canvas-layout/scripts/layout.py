#!/usr/bin/env python3
"""Deterministic layout engine for LibTV canvas node placement.

Coordinates are COMPUTED from (profile + integer slot numbers), never derived
from the previous node's measured position. Same spec => same coordinates.

Commands:
    layout.py plan   --spec spec.json [--out plan.json]
    layout.py emit   --spec spec.json [--out commands.sh]
    layout.py check  --spec spec.json
    layout.py verify --plan plan.json --actual actual.json
    layout.py selfcheck

--------------------------------------------------------------------------
MODEL (calibrated against two finished production projects)
--------------------------------------------------------------------------
The layout is a CHAIN, not a grid of reserved cells.

Measured facts from project 57706ad9 (工作室短片, 173 nodes):
  * A shot's nodes form ONE horizontal chain: X advances by ~723 px per
    node (= rendered width 622 + gap 100). All of one shot's nodes sit on
    the same Y row. 2026-11-05 rule supersedes historical wrapping: no wrap.
  * Shot 6 holds 22 nodes, v4..v10, INCLUDING the nine abandoned takes
    still labelled 「旧·勿用」. The discarded iterations still occupy their
    slot -- they ARE the growth space.
  * Shots stack downward one band each; band tops step by ~550 px.
  * ZERO standalone text nodes in both projects (0/173 and 0/130). A prompt
    lives in `params.prompt` of the image/video/audio node it describes.

Consequences encoded here:
  * No prompt cards. `--prompt` writes into the media node itself.
  * No placeholder nodes. Reserve image/video row capacity geometrically;
    append versions horizontally. Supply existing_nodes for append checks:
    displaced or missing old nodes are rejected, never silently shifted.
  * No zone frames and no group frames. Classification comes from position
    convention + display names.
  * Fixed reusable assets are physically separated from shot-local nodes:
    assets live to the LEFT of the shot area, versions growing leftward
    (newest closest to the shot area).
"""

import argparse
import json
import math
import sys
from dataclasses import dataclass, field, asdict

GRID = 100  # COORDINATE QUANTUM. Every emitted x/y must be a multiple of
             # this. Rationale (user requirement, 2026-11-01): a canvas where
             # every node sits on a 100 px lattice can be audited by eye and
             # a drifted node is immediately visible as "the one that is not
             # on the grid".
             #
             # ONE CELL PER TYPE. The rendered node widths (622 / 350 / 320)
             # are platform facts and are NOT multiples of 100, so a cell of
             # exactly "width + gap" would push the next node off the lattice.
             # The cell therefore absorbs the remainder:
             #
             #   cell_w(type) = ceil((rendered_width + gap) / GRID) * GRID
             #   media (622) -> 800   -> visual gap 178
             #   audio (320) -> 500   -> visual gap 180
             #   text  (350) -> 500   -> visual gap 150
             #
             # The gap is therefore NOT a multiple of 100 -- that is
             # deliberate and accepted. The COORDINATES are what must be
             # on the grid.
             #
             # NOTE (v7 was reverted, 2026-11-01): a single shared 800 cell
             # was tried to make the asset lane's columns line up. It was
             # rolled back because uploaded assets render at the size of
             # their own aspect ratio (short edge 350 -> 350x350, 467x350,
             # 622x350, 350x467 ... 350x700), so "one width for every card"
             # is not a property this canvas has.


# ---------------------------------------------------------------- profiles ---


@dataclass(frozen=True)
class Profile:
    """Size configuration.

    Grid quantities must be a multiple of GRID. Measured widths are FACTS
    (what the platform actually renders) and are never forced onto a grid.
    """

    profile_id: str = "measured"
    # Measured render widths (platform truth, from the canvas API).
    # These are FACTS and are never rounded -- the cell width absorbs the
    # remainder so that the COORDINATES stay on the 100 px grid.
    width_text: int = 350
    width_audio: int = 320
    width_image: int = 622
    width_video: int = 622
    node_h: int = 350          # reserved node outer height (measured fact)
    gap: int = 100             # minimum edge gap between two nodes
    row_step: int = 500        # vertical pitch between rows inside a band
                               # (white gap = row_step - node_h = 150)
    band_gap: int = 300        # EXTRA gap between two bands
                               # (white gap = band_gap + row_step - node_h = 450)
    type_sep: int = 200        # EXTRA gap at a type boundary inside a band
                               # (white gap = type_sep + row_step - node_h = 350)
    lane_gap: int = 1000       # horizontal gap between the asset lane and
                               # the shot area (carries edges only)
    chain_per_row: int = 0     # deprecated input, ignored: shot rows never wrap
    control_gy: int = -700     # top control strip, Y in px
    asset_cols: int = 2        # asset columns reserved per role

    def __post_init__(self):
        # Every LAYOUT quantity must be a multiple of GRID, so that all
        # emitted coordinates land on the 100 px lattice.
        # node_h and the widths are measured facts and are exempt.
        for f in ("gap", "row_step", "band_gap", "type_sep", "lane_gap"):
            v = getattr(self, f)
            if v % GRID != 0:
                raise ValueError("profile.%s=%d is not a multiple of %d" % (f, v, GRID))
        for f in ("width_text", "width_audio", "width_image", "width_video"):
            if getattr(self, f) <= 0:
                raise ValueError("profile.%s must be positive" % f)
        if self.node_h <= 0:
            raise ValueError("profile.node_h must be positive")
        if self.row_step < self.node_h + 40:
            raise ValueError("profile.row_step too small for node_h")
        if self.chain_per_row < 0:
            raise ValueError("profile.chain_per_row must be nonnegative (deprecated)")

    def width_of(self, node_type: str) -> int:
        """Actual rendered width for a node type."""
        return {
            "text": self.width_text,
            "audio": self.width_audio,
            "image": self.width_image,
            "video": self.width_video,
        }.get(node_type, self.width_text)

    def col_step(self, node_type: str) -> "int":
        """CELL WIDTH: the horizontal advance of one chain slot.

        The cell is the rendered width plus the gap, rounded UP to the next
        multiple of GRID. Because the rendered widths (622 / 350 / 320) are
        platform facts and are not multiples of 100, the remainder is
        absorbed by the CELL, not by the gap -- so the visual gap varies a
        little between node types (media 178 px, audio 180 px, text 150 px)
        while every COORDINATE stays on the 100 px lattice.

            media (622) -> cell 800
            audio (320) -> cell 500
            text  (350) -> cell 500
        """
        return int(math.ceil((self.width_of(node_type) + self.gap) / GRID) * GRID)

    @staticmethod
    def cell_for_width(w: int, gap: int) -> int:
        """Cell width for ONE node of a known rendered width.

        Same rule as col_step(), but driven by the node's own width instead
        of its type's nominal width. Uploaded assets render at the size of
        their aspect ratio (350x350, 467x350, 622x350, 350x467 ... 350x700),
        so for a spec that carries measured sizes this is what keeps the
        chain on the lattice without leaving a 470 px hole next to a
        350-wide portrait card.
        """
        return int(math.ceil((w + gap) / GRID) * GRID)

    @property
    def media_step(self) -> int:
        """Chain step for image/video (the two types that fill shot bands)."""
        return self.col_step("video")

    @classmethod
    def for_actual(cls, max_w: int, max_h: int, profile_id: str = "custom") -> "Profile":
        """Derive a profile that fits the largest actual node size."""
        base = cls()
        ratio = max_w / float(base.width_video)
        return cls(
            profile_id=profile_id,
            width_text=int(round(base.width_text * ratio)),
            width_audio=int(round(base.width_audio * ratio)),
            width_image=int(round(base.width_image * ratio)),
            width_video=int(round(base.width_video * ratio)),
            node_h=int(math.ceil(max_h / GRID) * GRID),
            gap=base.gap,
            row_step=int(math.ceil((max_h + 100) / GRID) * GRID),
            band_gap=base.band_gap,
            type_sep=base.type_sep,
            lane_gap=base.lane_gap,
            chain_per_row=base.chain_per_row,
            control_gy=base.control_gy,
            asset_cols=base.asset_cols,
        )


DEFAULT_PROFILE = Profile()

# ---------------------------------------------------------------- modes ----

# The platform REJECTS an inbound image edge on a text2image node:
#   "图片生成节点须为图生图模式（params.modeType=image2image）才允许图片参考入边"
# A node that consumes an upstream reference must therefore switch to the
# matching "2xxx" mode. Verified on the finished projects:
#   project 57706ad9: image text2image 17 / image2image 38
#                     video mixed2video 70
#                     audio text2audio 13 / audio2audio 1
MODE_PLAIN = {
    "image": "text2image",
    "video": "text2video",
    "audio": "text2audio",
    "text": None,
    "script": None,
}
MODE_REFERENCE = {
    "image": "image2image",
    "video": "mixed2video",
    "audio": "audio2audio",
}

# Hard limits enforced by the platform when an edge is created:
#   "图片最多 9 个，当前 10 个"          -> at most 9 image in-edges
#   "须为图生图模式才允许图片参考入边"    -> mode must match the reference
MAX_IMAGE_INBOUND = 9


# ------------------------------------------------------------ zone anchors ---

SHOT_X0 = 0                # left edge of the shot area (pre-offset)
ASSET_RIGHT = -1000        # right edge of the asset lane (SHOT_X0 - lane_gap)

# Global origin offset applied to the whole plan before it is written.
#
# 2026-11-05 rule revision: either zero axis is forbidden, not only (0,0).
# Negative coordinates are permitted by zone. Both axes must be on GRID.
# Offset helps avoid zero; validate_plan remains authoritative for all nodes.
ORIGIN_X = 100
ORIGIN_Y = 100


# --------------------------------------------------------------- entities ----

@dataclass
class Placed:
    key: str
    label: str
    zone: str
    role: str
    node_type: str
    x: int
    y: int
    w: int
    h: int
    prompt: str = ""
    group: str = ""
    slots: dict = field(default_factory=dict)
    links: list = field(default_factory=list)
    chain_index: int = -1
    row: int = 0
    col: int = 0
    upstream_types: list = field(default_factory=list)
    mode_type: str = ""

    def as_dict(self):
        d = asdict(self)
        d["right"] = self.x + self.w
        d["bottom"] = self.y + self.h
        d["gx"] = self.x // GRID
        d["gy"] = self.y // GRID
        return d


def g2p(g: int) -> int:
    return g * GRID


# ------------------------------------------------------------ naming rules ---

def shot_node_name(shot, desc, kind, index):
    """Display name for a shot-scoped node.

    Format follows the finished project convention:
        <段> · <镜头N> · <描述> v<版本>
    Storyboard frames carry a 「分镜」 suffix so they never collide with the
    takes of the same shot.
    """
    seg = shot.get("segment")
    label = shot.get("label") or shot.get("key")
    parts = [p for p in (seg, label) if p]
    head = " · ".join(parts)
    bits = [head] if head else []
    if desc:
        bits.append(desc)
    name = " · ".join(bits)
    if kind == "ref":
        name += " · 分镜%d" % (index + 1)
    else:
        name += " v%d" % (index + 1)
    return name


def asset_node_name(role, label, desc, index):
    """Display name for an asset-scoped node: <角色> · <用途> v<版本>."""
    bits = [label]
    if desc:
        bits.append(desc)
    name = " · ".join(bits)
    if index is not None:
        name += " v%d" % index
    return name


def infer_mode(node_type, upstream_types):
    """Mode type for a node, given the types of its upstream references.

    A node that references an IMAGE must be image2image (image) or
    mixed2video (video). A node that references an AUDIO must be
    audio2audio. Otherwise the plain text mode is correct.
    """
    if not upstream_types:
        return MODE_PLAIN.get(node_type)
    if "image" in upstream_types:
        return MODE_REFERENCE.get(node_type, MODE_PLAIN.get(node_type))
    if "audio" in upstream_types:
        return MODE_REFERENCE.get(node_type, MODE_PLAIN.get(node_type))
    if "video" in upstream_types:
        return MODE_REFERENCE.get(node_type, MODE_PLAIN.get(node_type))
    return MODE_PLAIN.get(node_type)


# --------------------------------------------------------------- placement ---

def place_project_control(spec, profile):
    """Top control strip: script / outline nodes.

    Optional. The finished projects contain exactly one such node (a script)
    and no free-form text nodes at all.
    """
    out = []
    x = 0
    for item in spec.get("project_control", []):
        ntype = item.get("type", "text")
        out.append(Placed(
            key=item["key"], label=item.get("label", item["key"]),
            zone="project_control", role="entry",
            node_type=ntype,
            x=x, y=profile.control_gy,
            w=profile.width_of(ntype), h=profile.node_h,
            prompt=item.get("prompt", ""),
        ))
        x += profile.col_step(ntype)
    return out


def place_assets(spec, profile):
    """Fixed reusable assets, one band per role.

    A role band holds, from right to left:
        current look (image) | voice reference (audio, optional)
        | older versions, growing leftward (newest closest to the shots)

    Version growth is leftward on purpose: the freshest asset sits nearest
    the shot area, so the eye reaches the live asset first.

    Same type-homogeneous rule as the shot bands: the image (look + image
    revisions) occupies the upper row, the audio (voice + audio revisions)
    the row below it, separated by `type_sep`. A role therefore occupies
    two rows instead of one.
    """
    out = []
    assets = spec.get("assets", [])
    band_y = 0
    for ent in assets:
        slot = int(ent["slot"])
        label = ent.get("label", ent["key"])
        ntype = ent.get("type", "image")
        voice = ent.get("voice")

        # Collect every node of this role, then group them by resolved type.
        items = []
        look_desc = "形象" if ntype == "image" else (
            "音乐" if ntype == "audio" else "素材")
        items.append(("look", None, ntype, ent.get("prompt", ""), look_desc, 1))
        if voice:
            items.append(("voice", None, "audio",
                          voice.get("prompt", "") if isinstance(voice, dict)
                          else str(voice), "音色", None))
        for i, rev in enumerate(ent.get("revisions", [])):
            items.append(("revision", i, rev.get("type", ntype),
                          rev.get("prompt", ""),
                          rev.get("label", look_desc), i + 2))

        # Group by type, keeping the order the types first appear in. All
        # nodes of one type share ONE row and grow leftward together.
        groups = []
        index = {}
        for it in items:
            gtype = it[2]
            if gtype not in index:
                index[gtype] = len(groups)
                groups.append((gtype, []))
            groups[index[gtype]][1].append(it)

        row_y = band_y
        for gi, (gtype, gitems) in enumerate(groups):
            cursor = ASSET_RIGHT
            max_h = profile.node_h
            for role, idx, _t, prompt, desc, ver in gitems:
                src = ent if role == "look" else (voice if role == "voice"
                                                   else ent["revisions"][idx])
                src = src if isinstance(src, dict) else {}
                blank = not (src.get("existing_content") or src.get("url"))
                w = max(profile.width_of(gtype), int(src.get("w", 0)),
                        622 if blank else 1)
                h = max(profile.node_h, int(src.get("h", 0)), 350 if blank else 1)
                max_h = max(max_h, h)
                cell = Profile.cell_for_width(w, profile.gap)
                x = cursor - cell
                if role == "look":
                    key = "%s/look" % ent["key"]
                    label_out = asset_node_name("look", label, desc, ver)
                elif role == "voice":
                    key = "%s/voice" % ent["key"]
                    label_out = asset_node_name("voice", label, desc, None)
                else:
                    key = "%s/rev%d" % (ent["key"], idx)
                    label_out = asset_node_name("revision", label, desc, ver)
                out.append(Placed(
                    key=key, label=label_out,
                    zone="asset", role=role, node_type=gtype,
                    x=x, y=row_y, w=w, h=h,
                    prompt=prompt,
                    slots={"slot": slot, "row_slot": gi,
                           "revision_slot": idx if role == "revision" else None,
                           "type_group": gi},
                ))
                cursor = x
            row_y += max(profile.row_step,
                         int(math.ceil((max_h + profile.gap) / GRID) * GRID))
            if gi < len(groups) - 1:
                row_y += profile.type_sep
        band_y = row_y + profile.band_gap
    return out


def shot_chain(shot):
    """The ordered chain of nodes belonging to one shot.

    Storyboard frames first, then the takes: the chain reads left to right
    in production order, and every image -> video edge is a short hop.
    """
    items = []
    for i, ref in enumerate(shot.get("refs", [])):
        items.append(("ref", i, ref))
    for i, vid in enumerate(shot.get("videos", [])):
        items.append(("video", i, vid))
    return items


def shot_type_groups(shot):
    """Split one shot into type-homogeneous groups.

    A group is a run of nodes that share the same node_type. Storyboard
    frames come first, then the takes. Two groups of different types never
    share a row -- that is the whole point of the split.

    Returns a list of (node_type, [(role, index, src), ...]).
    """
    ordered = []
    for role, field in (("ref", "refs"), ("video", "videos")):
        for i, src in enumerate(shot.get(field, []) or []):
            ntype = src.get("type", "image" if role == "ref" else "video")
            ordered.append((role, i, src, ntype))
    groups = []
    for role, i, src, ntype in ordered:
        if groups and groups[-1][0] == ntype:
            groups[-1][1].append((role, i, src))
        else:
            groups.append((ntype, [(role, i, src)]))
    return groups


def place_shots(spec, profile):
    """One unbounded horizontal row per type, shots downward.

    Reserve both image/video rows even when empty. Width/height cover both
    current content and blank creation cards. Append tasks must supply the
    prior plan via spec.existing_nodes; any displaced old node is rejected.
    Optional shot.top is an absolute canvas Y; row_heights reserves capacity.
    """
    out = []
    band_top = 0
    for shot in spec.get("shots", []):
        slot = int(shot["slot"])
        if "top" in shot:
            top = int(shot["top"])
            if top == 0 or top % GRID:
                raise ValueError("shot.top must be nonzero and on grid")
            band_top = top - ORIGIN_Y
        groups = []
        for ntype, role, field_name in (("image", "ref", "refs"),
                                         ("video", "video", "videos")):
            entries = []
            for i, src in enumerate(shot.get(field_name, []) or []):
                if src.get("type", ntype) != ntype:
                    raise ValueError("shot refs must be image, videos must be video")
                entries.append((role, i, src))
            groups.append((ntype, entries))
        y = band_top
        chain_i = 0
        for gi, (ntype, entries) in enumerate(groups):
            x = SHOT_X0
            max_h = profile.node_h
            reserved = (shot.get("row_heights") or {}).get(ntype)
            for j, (role, i, src) in enumerate(entries):
                w = max(622, profile.width_of(ntype), int(src.get("w", 0)),
                        int(src.get("reserve_w", 0)))
                h = max(profile.node_h, 350, int(src.get("h", 0)),
                        int(src.get("reserve_h", 0)))
                max_h = max(max_h, h)
                key = "%s/%s%d" % (shot["key"], role, i)
                label = shot_node_name(shot, src.get("desc"), role, i)
                out.append(Placed(
                    key=key, label=label, zone="shot", role=role,
                    node_type=ntype, x=x, y=y, w=w, h=h,
                    prompt=src.get("prompt", ""),
                    slots={"shot_slot": slot, "chain_index": chain_i,
                           "type_index": j, "row": 0, "col": j,
                           "band_row": gi, "type_group": gi},
                    chain_index=chain_i, row=0, col=j))
                chain_i += 1
                x += max(800, Profile.cell_for_width(w, profile.gap))
            if reserved is not None:
                if int(reserved) < max_h:
                    raise ValueError("row exceeds reserved height; report, do not shift lower shots")
                max_h = int(reserved)
            pitch = max(profile.row_step,
                        int(math.ceil((max_h + profile.gap) / GRID) * GRID))
            y += pitch
            if gi < len(groups) - 1:
                y += profile.type_sep
        band_top = y + profile.band_gap
    return out


def build_plan(spec, profile=None):
    if profile is None:
        p = spec.get("profile")
        profile = Profile(**p) if p else DEFAULT_PROFILE
    nodes = []
    nodes += place_project_control(spec, profile)
    nodes += place_assets(spec, profile)
    nodes += place_shots(spec, profile)

    # --- wire the edges -------------------------------------------------
    # Real projects are dominated by image -> video edges (338 of 412 in one
    # sample). Every take is therefore linked from the storyboard frames of
    # its own shot. Extra links can be declared explicitly in the spec.
    by_key = {n.key: n for n in nodes}
    for shot in spec.get("shots", []):
        shot_key = shot["key"]
        refs = shot.get("refs", [])
        for i, vid in enumerate(shot.get("videos", [])):
            vkey = "%s/video%d" % (shot_key, i)
            if vkey not in by_key:
                continue
            # Each take references AT MOST ONE storyboard frame of its own:
            # the frame it was actually generated from. Linking every frame to
            # every take would blow past the platform's 9-image in-edge limit
            # and would misrepresent the workflow.
            #   "refs": index list on the take -> explicit frames
            #   "from_ref": index of the single frame -> one frame
            #   default: the take's own position in the chain
            wanted = vid.get("refs")
            if wanted is None:
                wanted = [vid.get("from_ref", i)]
            for ri in wanted:
                if ri is None or ri < 0 or ri >= len(refs):
                    continue
                rkey = "%s/ref%d" % (shot_key, ri)
                if rkey in by_key and rkey not in by_key[vkey].links:
                    by_key[vkey].links.append(rkey)
    for pair in spec.get("links", []):
        if len(pair) != 2:
            raise ValueError("links entries must be [fromKey, toKey], got %r" % (pair,))
        src, dst = pair
        if src not in by_key or dst not in by_key:
            raise ValueError("link references unknown node: %r -> %r" % (src, dst))
        if src not in by_key[dst].links:
            by_key[dst].links.append(src)

    # A node that consumes an upstream reference must switch to the matching
    # "2xxx" mode, otherwise the platform rejects the inbound edge.
    for n in nodes:
        ups = [by_key[k].node_type for k in n.links if k in by_key]
        n.upstream_types = ups
        n.mode_type = infer_mode(n.node_type, ups) or ""

    # Shift internal coordinates to canvas coordinates. The layout rule forbids either
    # zero axis; validation rejects any invalid custom origin or profile.
    for n in nodes:
        n.x += ORIGIN_X
        n.y += ORIGIN_Y

    old_nodes = {n["key"]: n for n in spec.get("existing_nodes", [])}
    for n in nodes:
        old = old_nodes.get(n.key)
        if old and (n.x, n.y) != (old["x"], old["y"]):
            raise ValueError("existing node %s would move; preserve anchors or report capacity conflict" % n.key)
    if old_nodes.keys() - {n.key for n in nodes}:
        raise ValueError("existing_nodes contains missing nodes; append plan cannot remove them")

    return {
        "profile": asdict(profile),
        "derived": {
            "cell_media": profile.col_step("video"),
            "cell_audio": profile.col_step("audio"),
            "cell_text": profile.col_step("text"),
            "row_step": profile.row_step,
            "type_sep": profile.type_sep,
            "band_gap": profile.band_gap,
            "chain_per_row": profile.chain_per_row,
            "shot_x0": SHOT_X0,
            "asset_right": ASSET_RIGHT,
            "grid": GRID,
            "visual_gap_media": profile.media_step - profile.width_video,
            "visual_gap_audio": profile.col_step("audio") - profile.width_audio,
            "visual_gap_text": profile.col_step("text") - profile.width_text,
            "visual_gap_row": profile.row_step - profile.node_h,
            "visual_gap_type": profile.row_step + profile.type_sep - profile.node_h,
            "visual_gap_band": profile.row_step + profile.band_gap - profile.node_h,
        },
        "nodes": [n.as_dict() for n in nodes],
    }


# -------------------------------------------------------------- validation ---

def validate_plan(plan):
    """Return list of violation dicts. Empty list == layout is valid."""
    issues = []
    nodes = plan["nodes"]

    # 1. collision: two content nodes need min gap on at least one axis
    for i in range(len(nodes)):
        for j in range(i + 1, len(nodes)):
            a, b = nodes[i], nodes[j]
            gap = plan["profile"]["gap"]
            if (a["right"] + gap <= b["x"] or b["right"] + gap <= a["x"]
                    or a["bottom"] + gap <= b["y"] or b["bottom"] + gap <= a["y"]):
                continue
            issues.append({
                "level": "error", "code": "COLLISION",
                "message": "%s and %s violate the %dpx minimum gap" % (a["key"], b["key"], gap),
                "fix": "Recompute the affected slot; do not hand-nudge one node.",
            })

    # 2. the asset lane and the shot area must not overlap
    # The shot area starts at SHOT_X0 + ORIGIN_X after the global shift.
    lane_gap = plan["profile"]["lane_gap"]
    shot_area_x = SHOT_X0 + ORIGIN_X
    for n in nodes:
        if n["zone"] == "asset" and n["right"] > shot_area_x - lane_gap:
            issues.append({
                "level": "error", "code": "LANE_OVERLAP",
                "message": "%s reaches into the shot area" % n["key"],
                "fix": "Keep reusable assets left of the shot area.",
            })

    # 3. duplicate display names (LibTV rejects them)
    labels = {}
    for n in nodes:
        if n["label"] in labels:
            issues.append({
                "level": "error", "code": "DUPLICATE_LABEL",
                "message": "%s and %s share the display name %r"
                           % (labels[n["label"]], n["key"], n["label"]),
                "fix": "Display names are the canvas identity; make them unique.",
            })
        labels[n["label"]] = n["key"]

    # 4. no standalone prompt nodes -- the prompt lives on the media node
    for n in nodes:
        if n["node_type"] == "text" and n["prompt"].strip():
            issues.append({
                "level": "warning", "code": "TEXT_NODE_WITH_PROMPT",
                "message": "%s is a text node carrying a prompt" % n["key"],
                "fix": "Put the prompt on the image/video/audio node it describes.",
            })

    # 5. every link must point at an existing node
    keys = {n["key"] for n in nodes}
    for n in nodes:
        for lk in n.get("links", []):
            if lk not in keys:
                issues.append({
                    "level": "error", "code": "DANGLING_LINK",
                    "message": "%s links from unknown node %s" % (n["key"], lk),
                    "fix": "Link keys must exist in the same spec.",
                })

    # 6. a node must not exceed the platform's in-edge budget
    for n in nodes:
        ups = n.get("upstream_types") or []
        n_img = ups.count("image")
        if n_img > MAX_IMAGE_INBOUND:
            issues.append({
                "level": "error", "code": "TOO_MANY_IMAGE_EDGES",
                "message": "%s has %d image in-edges, the platform allows %d"
                           % (n["key"], n_img, MAX_IMAGE_INBOUND),
                "fix": "A take may reference at most %d frames; split the "
                       "shot into two bands or trim the reference list."
                       % MAX_IMAGE_INBOUND,
            })

    # Shot version rows are unbounded; legacy chain_per_row is ignored.
    for n in nodes:
        if n["zone"] == "shot" and n["row"] != 0:
            issues.append({"level": "error", "code": "SHOT_WRAPPED",
                           "message": "%s wraps a shot row" % n["key"],
                           "fix": "Append to the right; never wrap or shift lower shots."})

    # 8. one row = one node type (images and videos must never share a row)
    rows = {}
    for n in nodes:
        if n["zone"] != "shot":
            continue
        key = (n["slots"].get("shot_slot"), n["y"])
        rows.setdefault(key, []).append(n)
    for (slot, y), mem in rows.items():
        types = set(m["node_type"] for m in mem)
        if len(types) > 1:
            issues.append({
                "level": "error", "code": "MIXED_TYPE_ROW",
                "message": "shot %s row at Y=%d mixes %s"
                           % (slot, y, ", ".join(sorted(types))),
                "fix": "Separate image/video rows; append each type to the right without wrapping.",
            })

    # 9. the type boundary inside a band must keep the extra separation
    type_sep = plan["profile"].get("type_sep", 0)
    if type_sep:
        node_h = plan["profile"]["node_h"]
        row_step = plan["profile"]["row_step"]
        # gap between the last frame's bottom edge and the first take's top
        min_gap = row_step + type_sep - node_h
        for shot_slot in set(n["slots"].get("shot_slot") for n in nodes
                              if n["zone"] == "shot"):
            mem = [n for n in nodes if n["zone"] == "shot"
                   and n["slots"].get("shot_slot") == shot_slot]
            groups = {}
            for n in mem:
                groups.setdefault(n["slots"].get("type_group"), []).append(n)
            ordered = [groups[k] for k in sorted(groups)]
            for a, b in zip(ordered, ordered[1:]):
                gap = min(n["y"] for n in b) - max(n["bottom"] for n in a)
                # Pitch is derived from actual card heights. The nominal
                # 350-high min_gap only applies when the upper row is at most
                # nominal height; taller rows reduce the visual gap by design.
                upper_h = max(n["h"] for n in a)
                need = max(plan["profile"]["gap"],
                           row_step + type_sep - upper_h) if upper_h <= node_h \
                    else plan["profile"]["gap"]
                if gap < need:
                    issues.append({
                        "level": "error", "code": "TYPE_SEP_TOO_SMALL",
                        "message": "shot %s type boundary gap is %dpx, "
                                   "needs %dpx" % (shot_slot, gap, need),
                        "fix": "Raise profile.type_sep so the two types are "
                               "visibly separated.",
                    })

    # 10. no node may sit at (0, 0) -- a poison coordinate on this platform
    # (0, 0) is where the browser's stale layout wins: the node renders at
    # its OLD position, not at (0, 0). Verified 2026-11-01.
    for n in nodes:
        if n["x"] == 0 or n["y"] == 0:
            issues.append({
                "level": "error", "code": "ORIGIN_POISON",
                "message": "%s has a forbidden zero coordinate axis" % n["key"],
                "fix": "Use nonzero coordinates on both axes, on the 100px grid.",
            })

    # 11. EVERY coordinate must sit on the 100 px lattice.
    # This is the auditability contract: a node that is off the lattice is
    # visibly off in the canvas overview, so a hand-drifted node can be
    # found at a glance instead of by measuring.
    for n in nodes:
        if n["x"] % GRID or n["y"] % GRID:
            issues.append({
                "level": "error", "code": "GRID_OFF",
                "message": "%s sits at (%d, %d), which is not on the %d px "
                           "lattice" % (n["key"], n["x"], n["y"], GRID),
                "fix": "Cell widths must be multiples of GRID and every "
                       "origin must be a multiple of GRID.",
            })

    return issues


# ---------------------------------------------------------------- helpers ---

def recompute(spec, times=3):
    """Determinism check: the same spec must always yield identical coordinates."""
    runs = []
    for _ in range(times):
        p = build_plan(spec)
        runs.append([(n["key"], n["x"], n["y"]) for n in p["nodes"]])
    return all(r == runs[0] for r in runs), runs[0]


def shell_quote(text):
    """Quote a string for bash, keeping CJK intact."""
    s = str(text).replace("\r", " ").replace("\n", " ")
    s = s.replace("\\", "\\\\").replace('"', '\\"')
    s = s.replace("$", "\\$").replace("`", "\\`")
    return '"%s"' % s


def emit_commands(plan):
    """Render the plan as runnable `libtv node ... create ...` commands.

    Every media node receives its own prompt via --prompt, so the canvas
    holds the text where it belongs: inside the node that generates from it.
    """
    lines = ["#!/usr/bin/env bash", "set -euo pipefail", ""]
    lines.append("# --- nodes, in creation order (upstream before downstream) ---")
    lines.append("# Each node carries its own prompt (--prompt); there are no")
    lines.append("# standalone prompt cards; row capacity is reserved geometrically.")
    label_of = {n["key"]: n["label"] for n in plan["nodes"]}
    for n in plan["nodes"]:
        cmd = "libtv node --x %d --y %d create %s -t %s" % (
            n["x"], n["y"], shell_quote(n["label"]), n["node_type"])
        if n["prompt"].strip():
            cmd += " --prompt %s" % shell_quote(n["prompt"])
        if n.get("mode_type"):
            cmd += " -s modeType=%s" % shell_quote(n["mode_type"])
        for lk in n.get("links", []):
            cmd += " --left %s" % shell_quote(label_of[lk])
        lines.append(cmd)
    lines.append("")
    return "\n".join(lines)


def verify(plan, actual):
    """Compare intended targets against measured positions.

    actual: list of {"key": ..., "x": ..., "y": ...} measured from the canvas.
    Deviation is RECORDED, never fed back into the next computation.
    """
    intended = {n["key"]: n for n in plan["nodes"]}
    actual_map = {a["key"]: a for a in actual}
    results = []
    for key, n in intended.items():
        a = actual_map.get(key)
        if a is None:
            results.append({"key": key, "status": "missing", "dx": None, "dy": None})
            continue
        dx = a["x"] - n["x"]
        dy = a["y"] - n["y"]
        status = "ok" if dx == 0 and dy == 0 else ("off_grid" if (dx % GRID or dy % GRID) else "drift")
        results.append({"key": key, "status": status, "dx": dx, "dy": dy,
                        "target_x": n["x"], "target_y": n["y"],
                        "actual_x": a["x"], "actual_y": a["y"]})
    for key in actual_map:
        if key not in intended:
            results.append({"key": key, "status": "unexpected", "dx": None, "dy": None})
    return results


# ------------------------------------------------------------- self checks ---

def selfcheck():
    """Regression assertions calibrated against the real-project model."""
    results = []

    def check(name, got, want):
        results.append({"name": name, "ok": got == want, "got": got, "want": want})

    p = DEFAULT_PROFILE

    # --- 1. cell widths are multiples of the 100 px lattice -----------
    # The rendered widths (622 / 320 / 350) are platform facts and are NOT
    # multiples of 100, so the CELL absorbs the remainder. The visual gap
    # therefore differs slightly per type -- that is accepted; the
    # COORDINATES are what must be on the lattice.
    check("media cell", p.media_step, 800)
    check("audio cell", p.col_step("audio"), 500)
    check("text cell", p.col_step("text"), 500)
    check("row step", p.row_step, 500)
    check("every cell is on the grid",
          [p.media_step % GRID, p.col_step("audio") % GRID,
           p.col_step("text") % GRID, p.row_step % GRID], [0, 0, 0, 0])
    check("visual media gap", p.media_step - p.width_video, 178)
    check("visual audio gap", p.col_step("audio") - p.width_audio, 180)
    check("visual text gap", p.col_step("text") - p.width_text, 150)
    check("visual row gap", p.row_step - p.node_h, 150)
    check("visual type-sep gap", p.row_step + p.type_sep - p.node_h, 350)
    check("visual band gap", p.row_step + p.band_gap - p.node_h, 450)

    # --- 2. a shot is a wrapping chain, split by type ------------------
    spec = {"shots": [{"key": "S1", "slot": 0, "segment": "A段", "label": "镜头3",
                       "refs": [{"desc": "示例动作", "prompt": "p1"},
                                {"desc": "移动", "prompt": "p2"}],
                       "videos": [{"desc": "示例动作", "prompt": "p3"}]}]}
    plan = build_plan(spec, p)
    by = {n["slots"].get("chain_index"): n for n in plan["nodes"]}
    check("frames fill the row left to right",
          [by[0]["x"], by[1]["x"]], [ORIGIN_X, ORIGIN_X + 800])
    check("frames stay on one row", by[1]["y"], ORIGIN_Y)
    check("chain index recorded", by[2]["slots"]["chain_index"], 2)

    # --- 2a. nothing may sit on the poison origin ----------------------
    check("no node lands on (0,0)",
          any(n["x"] == 0 and n["y"] == 0 for n in plan["nodes"]), False)
    check("shot area starts at the origin offset",
          by[0]["x"], ORIGIN_X)
    check("origin offset is on the grid",
          (ORIGIN_X % GRID, ORIGIN_Y % GRID), (0, 0))

    # --- 2a-2. EVERY coordinate is on the 100 px lattice ----------------
    check("every coordinate is on the grid",
          [n["key"] for n in plan["nodes"]
           if n["x"] % GRID or n["y"] % GRID], [])
    offgrid = json.loads(json.dumps(plan))
    offgrid["nodes"][0]["x"] += 7
    check("off-grid node is detected",
          any(i["code"] == "GRID_OFF" for i in validate_plan(offgrid)), True)

    # --- 2b. images and videos NEVER share a row ------------------------
    v0 = by[2]
    check("video starts its own row", v0["y"] > by[1]["bottom"], True)
    check("video row is separated", v0["y"] - by[1]["bottom"],
          p.row_step + p.type_sep - p.node_h)
    check("video is type-homogeneous",
          sorted({n["node_type"] for n in plan["nodes"]
                  if n["y"] == v0["y"]}), ["video"])
    check("frame row is type-homogeneous",
          sorted({n["node_type"] for n in plan["nodes"]
                  if n["y"] == by[0]["y"]}), ["image"])
    check("mixed row is detected",
          any(i["code"] == "MIXED_TYPE_ROW" for i in validate_plan(plan)),
          False)
    check("type boundary respected",
          any(i["code"] == "TYPE_SEP_TOO_SMALL" for i in validate_plan(plan)),
          False)

    # --- 2c. a deliberately mixed row IS caught -------------------------
    bad = json.loads(json.dumps(plan))
    for n in bad["nodes"]:
        if n["node_type"] == "video":
            n["y"] = ORIGIN_Y
            n["bottom"] = n["y"] + n["h"]
            n["slots"]["row"] = 0
    check("mixed row is detected when present",
          any(i["code"] == "MIXED_TYPE_ROW" for i in validate_plan(bad)),
          True)

    # --- 2c-2. a node parked on (0,0) is caught -------------------------
    poison = json.loads(json.dumps(plan))
    poison["nodes"][0]["x"] = 0
    poison["nodes"][0]["y"] = 0
    check("origin poison is detected when present",
          any(i["code"] == "ORIGIN_POISON" for i in validate_plan(poison)),
          True)

    # --- 3. no standalone text node, prompt rides the media node --------
    types = [n["node_type"] for n in plan["nodes"]]
    check("no text node", "text" in types, False)
    check("prompt on the media node",
          {n["role"]: n["prompt"] for n in plan["nodes"]},
          {"ref": "p2", "video": "p3"})

    # --- 4. naming follows the finished-project convention --------------
    check("shot node name", by[2]["label"], "A段 · 镜头3 · 示例动作 v1")
    check("storyboard name", by[0]["label"], "A段 · 镜头3 · 示例动作 · 分镜1")

    # --- 5. a group wraps after chain_per_row nodes ---------------------
    spec2 = {"shots": [{"key": "S", "slot": 0,
                        "refs": [{"prompt": "p"} for _ in range(12)]}]}
    plan2 = build_plan(spec2, p)
    refs = sorted([n for n in plan2["nodes"] if n["role"] == "ref"],
                  key=lambda n: n["slots"]["chain_index"])
    check("version 11 never wraps", refs[10]["y"], ORIGIN_Y)
    check("version 11 extends right", refs[10]["x"], ORIGIN_X + 8000)
    check("version 12 extends right", refs[11]["x"], ORIGIN_X + 8800)

    # --- 5b. a mixed chain would mix types on row 1 --------------------
    spec2b = {"shots": [{"key": "S", "slot": 0,
                         "refs": [{"prompt": "p"} for _ in range(8)],
                         "videos": [{"prompt": "v"} for _ in range(4)]}]}
    plan2b = build_plan(spec2b, p)
    rows2b = {}
    for n in plan2b["nodes"]:
        rows2b.setdefault(n["y"], set()).add(n["node_type"])
    check("every row is single-type",
          all(len(v) == 1 for v in rows2b.values()), True)
    check("frames and takes are on different rows",
          len(rows2b) == 2, True)
    check("take row sits below the frame row",
          sorted(rows2b.keys())[1] - sorted(rows2b.keys())[0],
          p.row_step + p.type_sep)

    # --- 6. shots stack downward, later shots are pushed down -----------
    spec3 = {"shots": [{"key": "S1", "slot": 0,
                        "refs": [{"prompt": "p"} for _ in range(12)]},
                       {"key": "S2", "slot": 1,
                        "refs": [{"prompt": "p"}]}]}
    plan3 = build_plan(spec3, p)
    s1 = [n for n in plan3["nodes"] if n["slots"].get("shot_slot") == 0]
    s2 = [n for n in plan3["nodes"] if n["slots"].get("shot_slot") == 1]
    check("shot 2 pushed below shot 1", s2[0]["y"] > max(n["bottom"] for n in s1) - 1, True)
    check("no collision between bands",
          [i for i in validate_plan(plan3) if i["level"] == "error"], [])

    # --- 7. growing a shot only moves the bands BELOW it ----------------
    spec4 = {"shots": [{"key": "S1", "slot": 0,
                        "refs": [{"prompt": "p"} for _ in range(12)]},
                       {"key": "S2", "slot": 1, "refs": [{"prompt": "p"}]}]}
    plan4 = build_plan(spec4, p)
    spec5 = {"shots": [{"key": "S1", "slot": 0,
                        "refs": [{"prompt": "p"} for _ in range(12)]},
                       {"key": "S2", "slot": 1,
                        "refs": [{"prompt": "p"} for _ in range(12)]}]}
    plan5 = build_plan(spec5, p)
    s1a = {n["key"]: n["x"] for n in plan4["nodes"] if n["slots"].get("shot_slot") == 0}
    s1b = {n["key"]: n["x"] for n in plan5["nodes"] if n["slots"].get("shot_slot") == 0}
    check("existing nodes never move", s1a == s1b, True)

    # --- 8. assets are physically separate from shots --------------------
    spec6 = {"assets": [{"key": "A", "slot": 0, "label": "示例角色",
                         "prompt": "形象提示词",
                         "voice": {"prompt": "音色提示词", "existing_content": True},
                         "revisions": [{"prompt": "旧版"}]}],
             "shots": [{"key": "S", "slot": 0, "videos": [{"prompt": "v"}]}]}
    plan6 = build_plan(spec6, p)
    amap = {n["role"]: n for n in plan6["nodes"] if n["zone"] == "asset"}
    # The asset lane is bounded by CELL edges, not by node edges: nodes are
    # LEFT-aligned inside their cell so that every x stays on the 100 px
    # lattice. The rightmost cell therefore ends at ASSET_RIGHT + ORIGIN_X
    # and the node inside it stops (cell - width) = 178 px short of that.
    check("asset cell right edge",
          amap["look"]["x"] + p.media_step, ASSET_RIGHT + ORIGIN_X)
    check("asset node is left-aligned in its cell",
          amap["look"]["right"], ASSET_RIGHT + ORIGIN_X - (p.media_step - p.width_image))
    check("asset x is on the grid", amap["look"]["x"] % GRID, 0)
    check("asset versions grow leftward",
          amap["revision"]["x"] < amap["look"]["x"], True)
    check("asset naming", amap["look"]["label"], "示例角色 · 形象 v1")
    check("voice naming", amap["voice"]["label"], "示例角色 · 音色")
    check("voice sits on its own row", amap["voice"]["y"] > amap["look"]["y"],
          True)
    check("voice row is single-type",
          sorted({n["node_type"] for n in plan6["nodes"]
                  if n["zone"] == "asset" and n["y"] == amap["voice"]["y"]}),
          ["audio"])
    check("asset lane free of shots",
          [i for i in validate_plan(plan6) if i["code"] == "LANE_OVERLAP"], [])

    # --- 8b. a cell can be derived from ONE node's measured width -------
    # Uploaded assets render at their own aspect ratio, so the cell must
    # follow the card, not its type. 350 -> 500, 467 -> 600, 622 -> 800.
    check("cell follows a 350-wide card", p.cell_for_width(350, 100), 500)
    check("cell follows a 467-wide card", p.cell_for_width(467, 100), 600)
    check("cell follows a 622-wide card", p.cell_for_width(622, 100), 800)
    check("cell leaves at least the minimum gap",
          [p.cell_for_width(w, 100) - w for w in (350, 467, 622)],
          [150, 133, 178])

    # --- 9. image -> video edges are wired automatically ------------------
    # Each take references exactly one storyboard frame by default.
    vnode = [n for n in plan["nodes"] if n["role"] == "video"][0]
    check("auto image->video link", len(vnode["links"]), 1)

    # an explicit frame list on the take is honoured
    spec9b = {"shots": [{"key": "S", "slot": 0,
                         "refs": [{"prompt": "a"}, {"prompt": "b"}, {"prompt": "c"}],
                         "videos": [{"prompt": "v", "refs": [0, 2]}]}]}
    plan9b = build_plan(spec9b, p)
    vnode9b = [n for n in plan9b["nodes"] if n["role"] == "video"][0]
    check("explicit frame list honoured", len(vnode9b["links"]), 2)

    # the platform allows at most 9 image in-edges per node
    spec9c = {"shots": [{"key": "S", "slot": 0,
                         "refs": [{"prompt": "a"} for _ in range(12)],
                         "videos": [{"prompt": "v", "refs": list(range(12))}]}]}
    plan9c = build_plan(spec9c, p)
    check("image in-edge limit detected",
          any(i["code"] == "TOO_MANY_IMAGE_EDGES" for i in validate_plan(plan9c)),
          True)
    check("image in-edge limit is 9", MAX_IMAGE_INBOUND, 9)

    # --- 10. duplicate display names are rejected ------------------------
    spec7 = {"shots": [{"key": "S1", "slot": 0, "label": "镜头1",
                        "videos": [{"desc": "x"}]},
                       {"key": "S2", "slot": 1, "label": "镜头1",
                        "videos": [{"desc": "x"}]}]}
    plan7 = build_plan(spec7, p)
    check("duplicate label detected",
          any(i["code"] == "DUPLICATE_LABEL" for i in validate_plan(plan7)), True)

    # --- 11. emit writes the prompt into the node ------------------------
    lines = emit_commands(build_plan(spec, p)).splitlines()
    vline = [l for l in lines if "-t video" in l]
    check("emit carries --prompt", len(vline), 1)
    check("emit prompt quoted", "--prompt" in vline[0], True)
    check("emit wires the edge", "--left" in vline[0], True)

    # --- 12. modeType follows the upstream reference ----------------------
    # The platform rejects an inbound image edge on a text2image node, so a
    # node that references an image must switch to image2image / mixed2video.
    check("image with image parent -> image2image",
          infer_mode("image", ["image"]), "image2image")
    check("video with image parent -> mixed2video",
          infer_mode("video", ["image"]), "mixed2video")
    check("audio with audio parent -> audio2audio",
          infer_mode("audio", ["audio"]), "audio2audio")
    check("image without parent -> text2image",
          infer_mode("image", []), "text2image")
    check("video without parent -> text2video",
          infer_mode("video", []), "text2video")

    spec13 = {"shots": [{"key": "S", "slot": 0,
                         "refs": [{"prompt": "r"}],
                         "videos": [{"prompt": "v"}]}],
              "links": [["S/ref0", "S/video0"]]}
    plan13 = build_plan(spec13, p)
    vmode = [n for n in plan13["nodes"] if n["role"] == "video"][0]["mode_type"]
    check("plan applies mixed2video to a referenced take", vmode, "mixed2video")
    lines13 = emit_commands(plan13).splitlines()
    check("emit passes modeType",
          any("-s modeType=" in l for l in lines13), True)

    # --- 13. determinism --------------------------------------------------
    ok, _ = recompute(spec3, times=3)
    check("determinism", ok, True)

    return results


# -------------------------------------------------------------------- main ---

def main():
    ap = argparse.ArgumentParser(description="LibTV canvas deterministic layout engine")
    sub = ap.add_subparsers(dest="cmd", required=True)

    s_plan = sub.add_parser("plan")
    s_plan.add_argument("--spec", required=True)
    s_plan.add_argument("--out")

    s_emit = sub.add_parser("emit")
    s_emit.add_argument("--spec", required=True)
    s_emit.add_argument("--out")

    s_check = sub.add_parser("check")
    s_check.add_argument("--spec", required=True)

    s_verify = sub.add_parser("verify")
    s_verify.add_argument("--plan", required=True)
    s_verify.add_argument("--actual", required=True)

    sub.add_parser("selfcheck")

    args = ap.parse_args()

    if args.cmd == "selfcheck":
        res = selfcheck()
        failed = [r for r in res if not r["ok"]]
        for r in res:
            print("%s %-30s got=%s want=%s" % ("PASS" if r["ok"] else "FAIL",
                                               r["name"], r["got"], r["want"]))
        print("\n%d/%d checks passed" % (len(res) - len(failed), len(res)))
        return 1 if failed else 0

    if args.cmd == "verify":
        with open(args.plan, encoding="utf-8") as f:
            plan = json.load(f)
        with open(args.actual, encoding="utf-8") as f:
            actual = json.load(f)
        res = verify(plan, actual)
        bad = [r for r in res if r["status"] != "ok"]
        print(json.dumps({"total": len(res), "deviating": len(bad), "results": res},
                         ensure_ascii=False, indent=2))
        return 1 if bad else 0

    with open(args.spec, encoding="utf-8") as f:
        spec = json.load(f)

    if args.cmd in ("plan", "check"):
        plan = build_plan(spec)
        issues = validate_plan(plan)
        ok, _ = recompute(spec)
        if not ok:
            issues.append({"level": "error", "code": "NON_DETERMINISTIC",
                           "message": "recomputing the spec produced different coordinates",
                           "fix": "Layout must be a pure function of (profile, slots)."})

    if args.cmd == "plan":
        text = json.dumps(plan, ensure_ascii=False, indent=2)
        if args.out:
            with open(args.out, "w", encoding="utf-8") as f:
                f.write(text)
        else:
            print(text)
        for i in issues:
            print("[%s] %s: %s" % (i["level"], i["code"], i["message"]), file=sys.stderr)
        return 1 if any(i["level"] == "error" for i in issues) else 0

    if args.cmd == "check":
        for i in issues:
            print("[%s] %s: %s -> %s" % (i["level"], i["code"], i["message"], i["fix"]))
        by_type = {}
        for n in plan["nodes"]:
            by_type[n["node_type"]] = by_type.get(n["node_type"], 0) + 1
        with_prompt = sum(1 for n in plan["nodes"] if n["prompt"].strip())
        xs = [n["x"] for n in plan["nodes"]]
        ys = [n["y"] for n in plan["nodes"]]
        print("%d node(s), %d issue(s)" % (len(plan["nodes"]), len(issues)))
        print("节点类型分布：%s" % by_type)
        print("自带提示词的节点：%d / %d" % (with_prompt, len(plan["nodes"])))
        print("画布跨度：X %d..%d  Y %d..%d"
              % (min(xs), max(n["right"] for n in plan["nodes"]),
                 min(ys), max(n["bottom"] for n in plan["nodes"])))
        return 1 if any(i["level"] == "error" for i in issues) else 0

    if args.cmd == "emit":
        plan = build_plan(spec)
        issues = validate_plan(plan)
        if any(i["level"] == "error" for i in issues):
            for i in issues:
                print("[%s] %s: %s" % (i["level"], i["code"], i["message"]), file=sys.stderr)
            print("refusing to emit: layout is invalid", file=sys.stderr)
            return 1
        text = emit_commands(plan)
        if args.out:
            with open(args.out, "w", encoding="utf-8") as f:
                f.write(text)
        else:
            print(text)
        return 0

    return 0


if __name__ == "__main__":
    sys.exit(main())
