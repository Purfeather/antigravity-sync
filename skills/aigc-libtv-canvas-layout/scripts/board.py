#!/usr/bin/env python3
"""Build an offline review board; never read credentials or call the canvas."""
import argparse
import html
from pathlib import Path
import subprocess
import sys

HERE = Path(__file__).resolve().parent
FINDINGS = [
    ("核心", "长期画布管理", "生成审批、节点保护、引用核验与状态交接为技能核心，不是可选项目适配。"),
    ("生成", "生成由用户手动触发", "恒传run=false，不自行生成、不问由谁触发，不在用户提醒前轮询。"),
    ("接手", "先核绑定与任务范围", "读主状态入口，局部核实nodeKey、状态、引用、组与锚点；不自动全量同步或重试未确认写入。"),
    ("交接", "最小可核实记录", "记录身份、观测时间、局部布局及业务确认；已复核、写入未确认与未执行分开，不自动继承操作授权。"),
    ("布局", "镜头向下、版本向右", "图像/视频分行，始终向右不折行；不因版本增长移动下方镜头。"),
    ("布局", "默认800、超宽增大", "超宽步长取足够100倍数；纵向按最高卡与间隔计算，空卡及实际尺寸同时考虑。"),
    ("布局", "非零整百", "任一轴为0均拒绝；负坐标按分区使用。不能把历史单轴零坐标当可执行例子。"),
    ("布局", "追加保护", "传入existing_nodes，旧节点移位或消失即拒绝；row_heights超高报错，不静默重排。"),
    ("移动", "最小坐标更新", "已有节点用nodes.update；projectUuid必传，positionX/Y为字符串，不删建移动。"),
    ("保护", "组整理与内容保护", "指定组整理含解组和移动，全部子节点保留；已生成绝不删，内容参数边另须明确授权。"),
    ("核验", "有限核验", "绑定必查、引用必查、不查顺序；任务计划以外节点不自动视为失败，不以生成验证。"),
    ("状态", "一个主状态入口", "每画布从项目绑定读取自身主状态入口；技能不保存当前项目路径。辅助登记可选，不每次必读、不自动全量sync。"),
    ("尺寸", "空卡与内容尺寸不同", "历史空媒体卡622×350；已有audio宽320、上传图宽高随比例；尺寸缺失不能当0。"),
    ("资产", "方案不混用", "v8逐卡、v9紧凑、v10预留、v12主题矩阵均为可选资产知识，不自动迁移当前资产区。"),
    ("引用", "精确版本与身份", "提示词嵌入媒体节点；nodeKey为身份，不用latest漂移指针，不因采用版变化自动重连。"),
    ("边界", "离线结果不等于实机验收", "本页仅汇总离线自检与口径，不宣称实时画布状态；联网写入须项目任务授权。"),
]


def run_selfcheck():
    result = subprocess.run([sys.executable, "-B", "-X", "utf8", str(HERE / "layout.py"), "selfcheck"],
                            capture_output=True, text=True, encoding="utf-8", timeout=120)
    lines = result.stdout.strip().splitlines()
    summary = lines[-1] if lines else "selfcheck returned no output"
    return summary, result.returncode


def build_html(summary, code):
    rows = "".join("<tr>" + "".join("<td>" + html.escape(v) + "</td>" for v in item) + "</tr>"
                   for item in FINDINGS)
    return """<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>LibTV画布布局口径看板</title>
<style>body{margin:0;background:#f5f6f8;color:#253047;font:15px/1.7 system-ui,'Microsoft YaHei',sans-serif}
main{max-width:1100px;margin:auto;padding:40px 24px}h1{font-size:26px}section{background:#fff;padding:24px;border:1px solid #dce1e8;border-radius:12px;margin:18px 0}
table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:12px;border-bottom:1px solid #e4e7ed;vertical-align:top}th{background:#edf3fa}p{color:#526079}.status{font-weight:600;color:#225b8d}code{font-size:13px}</style></head><body><main>
<h1>LibTV画布布局 · 核心口径</h1><p>本页为离线自查展示，仅汇总规则与自检摘要，不宣称实时画布状态。</p>
<section><h2>引擎离线自检</h2><p class="status">""" + html.escape(summary) + " · exit=" + str(code) + """</p>
<p>本页不执行网络操作。</p></section>
<section><h2>当前口径与实现</h2><table><thead><tr><th>编号</th><th>重点</th><th>规则与边界</th></tr></thead><tbody>""" + rows + """</tbody></table></section>
<section><h2>执行边界</h2><p>尺寸上限、实际连边和模型能力须执行任务时按授权局部回读核实。</p></section>
</main></body></html>"""


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", default=str(HERE / "board.html"))
    args = parser.parse_args()
    summary, code = run_selfcheck()
    Path(args.out).write_text(build_html(summary, code), encoding="utf-8")
    print(summary)
    return code


if __name__ == "__main__":
    sys.exit(main())
