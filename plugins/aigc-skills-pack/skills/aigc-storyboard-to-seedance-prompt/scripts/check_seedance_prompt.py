#!/usr/bin/env python3
"""Hard-rule checker for Seedance 2.0 prompts.

Usage:
    python check_seedance_prompt.py --file prompt.txt
    python check_seedance_prompt.py "<prompt text>"
    cat prompt.txt | python check_seedance_prompt.py -

Output: JSON {"ok": bool, "counts": {...}, "issues": [...], "summary": str}
Exit code: 0 = no errors, 1 = errors found, 2 = bad input.
"""

import json
import re
import sys

# --- rules -------------------------------------------------------------------

EDIT_RE = re.compile(r"严格编辑|删除视频|编辑视频")
EXTEND_RE = re.compile(r"向后延长|向前延长|延长视频")
REFERENCE_VIDEO_RE = re.compile(r"参考视频\d+")

CAMERA_MOVES = [
    ("推近", re.compile(r"推近|推镜|缓慢推|dolly\s?in|push\s?in", re.I)),
    ("拉远", re.compile(r"拉远|拉镜|缓慢拉|dolly\s?out|pull\s?out", re.I)),
    ("横移", re.compile(r"横移|平移|横摇|pan(?!orama)", re.I)),
    ("跟拍", re.compile(r"跟拍|跟随", re.I)),
    ("环绕", re.compile(r"环绕|绕拍|orbit", re.I)),
    ("变焦", re.compile(r"变焦|zoom", re.I)),
    ("手持", re.compile(r"手持", re.I)),
]

SHOT_RE = re.compile(r"(?:^|\n)[ \t]*(?:镜头\s*\d+|片段\s*\d+\s*(?:Prompt)?)[ \t]*[:：]?", re.M)

VAGUE_PRONOUN = re.compile(r"(?<![@])(?<![\u4e00-\u9fa5])他(?!们)|她(?!们)|前者|后者|那个人|这个男人|这个女人")
ROLE_DEF_RE = re.compile(r"定义为(女主|男主|警察|小偷|老师|医生|男孩|女孩|主角|配角)")
# 平台分支：LibTV使用真实nodeKey绑定；其他平台保留支持的编号语法。
NODE_REF = r"\{\{Node\s+[^\s{}<>]+\}\}"
MATERIAL_REF = r"(?:" + NODE_REF + r"|(?:图片|视频|音频)\d+)"
BOUND_RE = re.compile(r"(女主|男主|警察|小偷|老师|医生|男孩|女孩|主角)@?" + MATERIAL_REF)
BOUND_BY_RE = re.compile(
    r"(?:" + MATERIAL_REF + r"[^。；\n]{0,60}定义(?:为|是)"
    r"|(?:女主|男主|警察|小偷|老师|医生|男孩|女孩|主角)[^。；\n]{0,25}参考" + MATERIAL_REF +
    r"|(?:面部特征|发型、服装和体型|服装|妆造)[^。；\n]{0,15}参考" + MATERIAL_REF + r")"
)
SUBTITLE_NONE_RE = re.compile(r"保持无字幕|不要生成任何文字|避免生成任何文字")
SUBTITLE_ON_RE = re.compile(r"字幕[：:]|生成字幕|底部字幕|画面底部字幕")
MATERIAL_REF_RE = re.compile(MATERIAL_REF)
MATERIAL_ROLE_RE = re.compile(
    r"(?:参考|严格编辑|向后延长|向前延长)" + MATERIAL_REF +
    r"|" + MATERIAL_REF + r"[^。；\n]{0,60}定义"
)
# 只识别台词标记，不把JSON对象花括号或Node引用判作台词。
DIALOGUE_BRACE_RE = re.compile(r'''(?<!\{)\{\s*[^{}\s:："'][^{}\n:："]*\}(?!\})''')
DIALOGUE_QUOTE_RE = re.compile(r'''(?:说|问|答|喊|台词[：:])\s*["'「『](?![,，\s]*["':：])[^{}\n]+''')
DIALOGUE_META_RE = re.compile(r"只(?:念|读|朗读|说出)(?:中文双)?引号内(?:的)?(?:文字|内容|台词)")

STABILITY_RE = re.compile(r"一致|不换脸|ID漂移|不变形|无多余肢体|不穿模|不闪烁|无卡顿|不生成重复|不生成同款分身|保持一致")

WEAK_INSTRUCTION_RE = re.compile(r"模型应该理解|请尽量|尽可能地|适当处理|酌情")

SHOT_SIZE_RE = re.compile(r"全景|中景|近景|特写|远景|半身近景|面部特写|物件特写|双人中景")


def add(issues, level, code, msg, fix):
    issues.append({"level": level, "code": code, "message": msg, "fix": fix})


def split_shots(text):
    """Split text into shot blocks by 镜头N / 片段N markers."""
    marks = list(SHOT_RE.finditer(text))
    if not marks:
        return [text]
    blocks = []
    for i, m in enumerate(marks):
        start = m.start()
        end = marks[i + 1].start() if i + 1 < len(marks) else len(text)
        blocks.append(text[start:end].strip())
    return blocks


def check(text):
    issues = []
    stripped = text.strip()

    # 1. task-type hard rules: edit / extend must not say 参考视频N
    if (EDIT_RE.search(stripped) or EXTEND_RE.search(stripped)) and REFERENCE_VIDEO_RE.search(stripped):
        add(issues, "error", "TASK_REFERENCE_VIDEO",
            "编辑/延长任务中使用了「参考视频N」。",
            "硬规则：编辑写「严格编辑视频N」，延长写「向后/向前延长视频N」。")

    # 2. one camera move per shot
    for idx, block in enumerate(split_shots(stripped), start=1):
        head = block.split("\n")[0]
        found = []
        for name, pat in CAMERA_MOVES:
            if pat.search(head):
                found.append(name)
        # 「手持跟拍」「平稳跟拍」是单一术语，不算两种运镜
        if "手持" in found and "跟拍" in found and re.search(r"手持[^，。\s]{0,2}跟拍", head):
            found.remove("手持")
        if len(found) > 1:
            add(issues, "error", "CAMERA_MULTI_MOVE",
                "镜头%d 指定了多种主要运镜（%s）。" % (idx, "、".join(found)),
                "一个镜头只保留一种主要运镜，其余改为镜头切换方式描述。")

    # 3. every defined role must be bound to a material somewhere
    roles = set(ROLE_DEF_RE.findall(stripped))
    if roles and not (BOUND_RE.search(stripped) or BOUND_BY_RE.search(stripped)):
        add(issues, "warn", "ROLE_NO_BINDING",
            "定义了角色（%s）但全文未见该角色与素材的绑定。" % "、".join(sorted(roles)),
            "LibTV用已读取nodeKey的Node绑定定义角色；其他平台按支持的图片N等语法绑定，不强制双写显示名。")

    # 4. vague pronouns after subject definition
    if roles:
        pron = VAGUE_PRONOUN.findall(stripped)
        if pron:
            add(issues, "info", "VAGUE_PRONOUN",
                "出现模糊代词（%s），可能造成主体歧义。" % "、".join(sorted(set(pron))),
                "改用已定义的角色标签，如「女主」「警察」。")

    # 5. subtitle conflict
    if SUBTITLE_NONE_RE.search(stripped) and SUBTITLE_ON_RE.search(stripped):
        add(issues, "error", "SUBTITLE_CONFLICT",
            "同时要求「保持无字幕」和生成字幕，约束自相矛盾。",
            "删除「保持无字幕」，改为明确的字幕规范；或去掉字幕要求。")

    # 6. materials without role statement
    refs = set(MATERIAL_REF_RE.findall(stripped))
    if refs and not MATERIAL_ROLE_RE.search(stripped):
        add(issues, "error", "MATERIAL_NO_ROLE",
            "引用了素材（%s）但未说明每个素材的职责。" % "、".join(sorted(refs)),
            "按目标平台引用语法补充人物、场景、运镜或声音职责；LibTV用Node，编号平台用图片N/视频N/音频N。")

    # 7. stability constraints missing
    if not STABILITY_RE.search(stripped):
        add(issues, "warn", "NO_STABILITY_CONSTRAINT",
            "未见任何连续性/稳定性约束。",
            "补充「人物面部特征、发型、服装和配饰全程一致，不换脸，不发生人物ID漂移。」等全局约束。")

    # 8. weak instructions inside prompt
    if WEAK_INSTRUCTION_RE.search(stripped):
        add(issues, "warn", "WEAK_INSTRUCTION",
            "Prompt 中出现弱指令措辞。",
            "删除「模型应该理解」「请尽量」等，改为具体可执行的画面描述。")

    # 9. shot blocks without shot size
    shots = [b for b in split_shots(stripped) if b.strip()]
    if len(shots) > 1:
        for idx, b in enumerate(shots, start=1):
            if not SHOT_SIZE_RE.search(b.split("\n")[0]):
                add(issues, "info", "SHOT_NO_SIZE",
                    "镜头%d 首行未写明景别。" % idx,
                    "在镜头首行补充景别（全景/中景/半身近景/面部特写等）。")

    # 台词规则仅检查文字格式；不推断实际连边，也不校验输入顺序。
    if DIALOGUE_BRACE_RE.search(stripped) or DIALOGUE_QUOTE_RE.search(stripped):
        add(issues, "error", "DIALOGUE_FORMAT",
            "角色台词未使用中文双引号。",
            "将台词标记改为中文双引号“……”，保留JSON和Node语法。")
    if DIALOGUE_META_RE.search(stripped):
        add(issues, "error", "DIALOGUE_META_INSTRUCTION",
            "出现只念引号内文字等说教性元指令。",
            "删除元指令，直接写说话者、语气和中文双引号台词。")

    # 10. empty
    if len(stripped) < 40:
        add(issues, "warn", "TOO_SHORT",
            "提示词过于简短。",
            "补全任务与素材、整体设定、逐镜指令和全局约束。")

    return issues


def main():
    if len(sys.argv) < 2:
        print(json.dumps({"ok": False, "error": "no input; pass text, --file <path> or -"},
                         ensure_ascii=False))
        return 2
    arg = sys.argv[1]
    if arg == "--file":
        if len(sys.argv) < 3:
            print(json.dumps({"ok": False, "error": "--file requires a path"}, ensure_ascii=False))
            return 2
        with open(sys.argv[2], "r", encoding="utf-8") as f:
            text = f.read()
    elif arg == "-":
        text = sys.stdin.read()
    else:
        text = " ".join(sys.argv[1:])

    if not text.strip():
        print(json.dumps({"ok": False, "error": "empty prompt"}, ensure_ascii=False))
        return 2

    issues = check(text)
    errors = [i for i in issues if i["level"] == "error"]
    warns = [i for i in issues if i["level"] == "warn"]
    infos = [i for i in issues if i["level"] == "info"]
    result = {
        "ok": len(errors) == 0,
        "counts": {"error": len(errors), "warn": len(warns), "info": len(infos)},
        "issues": issues,
        "summary": ("发现 %d 个错误、%d 个警告、%d 个提示" % (len(errors), len(warns), len(infos)))
                   if issues else "未发现硬规则冲突",
    }
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
