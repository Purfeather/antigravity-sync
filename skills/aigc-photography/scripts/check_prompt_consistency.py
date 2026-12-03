#!/usr/bin/env python3
"""Consistency checker for AIGC photography prompts.

Usage:
    python check_prompt_consistency.py "<prompt text>"
    python check_prompt_consistency.py --file prompt.txt
    echo "prompt" | python check_prompt_consistency.py -

Output: JSON with {"ok": bool, "issues": [...], "summary": str}
Exit code: 0 if no errors, 1 if conflicts found, 2 on bad input.
"""

import json
import re
import sys

# --- keyword sets -------------------------------------------------------------

ULTRA_WIDE = re.compile(r"\b(1[4-9]mm|20mm)\b|ultra[-\s]?wide", re.I)
WIDE = re.compile(r"\b(24mm|28mm)\b|wide[-\s]?angle", re.I)
NORMAL = re.compile(r"\b(35mm|50mm)\b", re.I)
TELE = re.compile(r"\b(70mm|85mm|105mm|135mm|200mm)\b|telephoto", re.I)
MACRO = re.compile(r"macro", re.I)

CLOSE_UP = re.compile(r"extreme close[-\s]?up|close[-\s]?up", re.I)
FULL_SHOT = re.compile(r"full[-\s]?(body|shot)|full[-\s]?length", re.I)
WIDE_SHOT = re.compile(r"extreme wide[-\s]?shot|\bwide shot\b|establishing shot", re.I)
MACRO_SHOT = re.compile(r"extreme close[-\s]?up|macro", re.I)

VERY_SHALLOW = re.compile(r"f/1\.[0-4]\b|f/1\b", re.I)
NARROW = re.compile(r"f/(1[1-9]|2[0-2])\b", re.I)
DEEP = re.compile(r"f/(5\.6|8|11|16)\b|deep focus", re.I)

ARCHITECTURE = re.compile(r"architectur|building|interior|skyscraper|corridor|room\b", re.I)
LANDSCAPE = re.compile(r"landscape|mountain|horizon|vista|seascape|cityscape", re.I)

HIGH_SAT = re.compile(r"high saturation|vivid|vibrant|saturated", re.I)
MUTED = re.compile(r"muted|low saturation|desaturat", re.I)
LOW_CONTRAST = re.compile(r"low contrast", re.I)
HIGH_CONTRAST = re.compile(r"high contrast", re.I)

FAKE_BOOK = re.compile(r"8k|ultra hd|masterpiece|best quality|hdr,|award winning", re.I)

# negative-prompt section marker
NEG_MARKER = re.compile(r"negative|负向|避免", re.I)

# 仅在用户明确指定所需结构字段时传入required_fields；默认不设固定字段门槛。
FIELD_PATTERNS = {
    "shot_size": re.compile(r"extreme close[-\s]?up|close[-\s]?up|medium close[-\s]?up|"
                             r"medium shot|medium full[-\s]?shot|full[-\s]?(body|shot)|"
                             r"wide shot|extreme wide[-\s]?shot|insert shot|"
                             r"特写|近景|中近景|中景|全身景|远景|大远景|插入镜头", re.I),
    "focal_length": re.compile(r"\d{2,3}\s?mm|微距|macro", re.I),
    "aperture": re.compile(r"f/\d", re.I),
    "depth_of_field": re.compile(r"depth of field|bokeh|deep focus|景深|虚化", re.I),
    "lighting": re.compile(r"light|lighting|backlight|rim light|逆光|侧光|柔光|硬光", re.I),
    "color_tone": re.compile(r"color grading|color grade|tone|palette|saturation|contrast|色调|色温", re.I),
}


def add(issues, level, code, msg, fix):
    issues.append({"level": level, "code": code, "message": msg, "fix": fix})


def check(text, required_fields=()):
    issues = []
    low = text.lower()

    # split off negative-prompt part so negative words don't trigger false positives
    m = NEG_MARKER.search(text)
    positive = text[: m.start()] if m else text
    pos_low = positive.lower()

    # 1. focal length vs shot size
    if ULTRA_WIDE.search(pos_low) and (CLOSE_UP.search(pos_low) or MACRO_SHOT.search(pos_low)):
        add(issues, "error", "FL_WIDE_CLOSEUP",
            "超广角(14-20mm)与特写/近景景别冲突，常规人像会出现脸部畸变。",
            "改用 85mm/105mm，或明确写 'deliberate distortion' 说明是刻意效果。")
    if ULTRA_WIDE.search(pos_low) and FULL_SHOT.search(pos_low):
        add(issues, "warn", "FL_WIDE_FULLBODY",
            "超广角配全身景会拉长身形、产生透视夸张。",
            "改用 35-50mm，或在 prompt 中明确标注夸张透视意图。")
    if MACRO.search(pos_low) and WIDE_SHOT.search(pos_low):
        add(issues, "error", "MACRO_WIDE",
            "微距镜头与远景/大远景景别矛盾。",
            "微距配 close-up/extreme close-up/insert shot，远景改用 24mm。")

    # 2. aperture vs scene / shot size
    if VERY_SHALLOW.search(pos_low) and (ARCHITECTURE.search(pos_low) or LANDSCAPE.search(pos_low)):
        add(issues, "error", "AP_WIDE_SHALLOW",
            "建筑/风景场景使用 f/1.2-f/1.4 极浅景深，会丢失结构与层次。",
            "改用 f/8-f/11 并加 'deep focus, sharp architectural lines'。")
    if VERY_SHALLOW.search(pos_low) and FULL_SHOT.search(pos_low):
        add(issues, "warn", "AP_FULLBODY_SHALLOW",
            "全身景使用过浅光圈会导致身体局部不自然虚化。",
            "改用 f/4-f/5.6。")
    if NARROW.search(pos_low) and WIDE_SHOT.search(pos_low):
        add(issues, "warn", "AP_WIDE_NARROW",
            "远景/大远景使用小光圈(f/11+)画面偏硬。",
            "改用 f/8-f/11。")
    if DEEP.search(pos_low) and CLOSE_UP.search(pos_low) and not MACRO.search(pos_low):
        add(issues, "warn", "AP_CLOSEUP_DEEP",
            "近景人像使用大景深会削弱主体分离。",
            "改用 f/1.8-f/2.8 并保留 'shallow depth of field, creamy bokeh'。")

    # 3. color conflicts
    if HIGH_SAT.search(pos_low) and MUTED.search(pos_low):
        add(issues, "error", "COLOR_SAT_CONFLICT",
            "同时出现高饱和与低饱和/柔和色调，方向矛盾。",
            "确定单一方向：要么 'high saturation, vivid colors'，"
            "要么 'muted palette, low saturation'；若是局部强调请写 'selective saturation'。")
    if LOW_CONTRAST.search(pos_low) and HIGH_CONTRAST.search(pos_low):
        add(issues, "warn", "COLOR_CONTRAST_CONFLICT",
            "同时出现低对比与高对比。",
            "选择其一，或明确区分作用区域（如 'high contrast subject, low contrast background'）。")

    # 只检查用户明确引用结构中的指定字段，不能因加载技能就要求凑齐所有字段。
    for field in required_fields:
        pat = FIELD_PATTERNS[field]
        if not pat.search(positive):
            add(issues, "error", "MISSING_" + field.upper(),
                "输出缺少用户指定字段: %s" % field,
                "按用户明确引用的结构补充该字段，不额外强加其余字段。")

    # 5. empty style stacking
    if FAKE_BOOK.search(pos_low):
        add(issues, "warn", "EMPTY_STYLE_STACK",
            "存在 '8K / ultra HD / masterpiece / best quality' 等无意义堆砌。",
            "删除这类词，改为具体摄影语言（焦距、光圈、光线、色调、材质）。")

    # 不以长度、固定摄影字段或逐项选择原因判定失败；局部编辑可只写改动。

    return issues


def main():
    if len(sys.argv) < 2:
        print(json.dumps({"ok": False, "error": "no input; pass text, --file <path> or -"}, ensure_ascii=False))
        return 2
    args = sys.argv[1:]
    required_fields = []
    if args[0] == "--require-fields":
        if len(args) < 3:
            print(json.dumps({"ok": False, "error": "--require-fields需要逗号分隔字段名及输入"}, ensure_ascii=False))
            return 2
        required_fields = args[1].split(",")
        if any(field not in FIELD_PATTERNS for field in required_fields):
            print(json.dumps({"ok": False, "error": "未知字段", "allowed_fields": list(FIELD_PATTERNS)}, ensure_ascii=False))
            return 2
        args = args[2:]
    arg = args[0]
    if arg == "--file":
        if len(args) < 2:
            print(json.dumps({"ok": False, "error": "--file requires a path"}, ensure_ascii=False))
            return 2
        with open(args[1], "r", encoding="utf-8") as f:
            text = f.read()
    elif arg == "-":
        text = sys.stdin.read()
    else:
        text = " ".join(args)

    if not text.strip():
        print(json.dumps({"ok": False, "error": "empty prompt"}, ensure_ascii=False))
        return 2

    issues = check(text, required_fields=required_fields)
    errors = [i for i in issues if i["level"] == "error"]
    warns = [i for i in issues if i["level"] == "warn"]
    result = {
        "ok": len(errors) == 0,
        "counts": {"error": len(errors), "warn": len(warns), "info": len(issues) - len(errors) - len(warns)},
        "issues": issues,
        "summary": "发现 %d 个冲突、%d 个警告" % (len(errors), len(warns)) if issues else "未发现一致性问题",
    }
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
