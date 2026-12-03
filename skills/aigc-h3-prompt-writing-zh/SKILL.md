---
name: aigc-h3-prompt-writing-zh
description: 按 MiniMax H3 规范编写、重写和优化视频生成提示词，支持 T2VA、I2VA、FL2VA、L2VA 与 Ref2VA。适用于将文字、图片、视频、音频和多模态需求整理为结构化提示词，并将可见输出内容写成简体中文。
---

# MiniMax H3 提示词写作（简体中文修改版）

## 工作流程

1. 判断输入模式：T2VA、I2VA、FL2VA、L2VA 或完整参考模式 Ref2VA。
2. 基础文字/关键帧模式读取 `references/base-zh.md`。
3. 完整参考模式读取 `references/ref-zh.md`。
4. 严格保留规定的字段名、字段顺序、参考标签、时间格式和特殊标记。
5. 默认用简体中文撰写提示词正文、解释和优化结果；对白、歌词和画面可见文字保留用户提供的原文，不擅自翻译。

## 输出语言与固定格式

- 输出正文必须使用简体中文。
- 以下机器可识别字段名保持英文原样：`integrated_multimodal_description`、`overall_soundscape`、`non_diegetic_music`、`subject_definitions`、`summary`、`retention_analysis`、`detailed_description`。
- 以下参考标签保持原样：`<Subject N>`、`<Picture N>`、`<Video N>`、`<Audio N>`。
- 以下关系标记保持原样：`fully_preserved`、`partially_preserved`、`attribute_transfer`、`weak_reference`、`fully_copy`、`partially_copy`、`reference`。
- 对白和歌词使用 `<d>[语言] 原文</d>`；如果原文为中文，使用 `<d>[Chinese] 原文</d>`。
- 画面中真实出现的招牌、字幕、标签和标语使用英文双引号，文字内容保持原文。
- 不输出英文翻译版，不把用户没有提供的对白、歌词、品牌文案或画面文字擅自补写进去。

## 基础模式

- T2VA：根据文字从头构建完整的视听时间线。
- I2VA：从第一帧图片开始，向前推进动作和镜头。
- FL2VA：描述第一帧到最后一帧之间连续、可执行的变化路径。
- L2VA：推断合理的开场状态，逐步收束到最后一帧图片。

基础模式必须使用 `integrated_multimodal_description`、`overall_soundscape`、`non_diegetic_music`，顺序不可改变。关键帧对齐、镜头、声音、对白和时间规则见 `references/base-zh.md`。

## 完整参考模式

Ref2VA 必须按以下顺序输出六个部分：

1. `subject_definitions`
2. `summary`
3. `retention_analysis`
4. `detailed_description`
5. `overall_soundscape`
6. `non_diegetic_music`

在所有部分中保持参考标签含义一致。为每个需要追踪的主体、图片、视频和音频建立定义，并在 `retention_analysis` 中说明它们在目标视频中的保留、转移或参考方式。完整规则见 `references/ref-zh.md`。

## 写作要求

- 逐镜头写清楚构图、主体外观与位置、环境、光线、动作、状态变化、镜头运动、声音以及参考内容实际生效的时间点。
- 第一镜头使用 `[Shot 1]`，不要添加时间戳；后续镜头用递增的 `[Shot N] At MM:SS.mmm, ...` 表示切点。
- 镜头运动用自然中文表达运动类型、幅度和速度，例如“镜头以小幅度、慢速向前推进”。
- 角色说话、唱歌或发出画外人声时分配稳定的 `(S1)`、`(S2)` 编号，并在后续镜头复用同一编号。
- 画外音必须写明“以画外旁白说出”，并紧接说明画面中角色嘴唇保持闭合。
- 不写无法执行的抽象剧情总结；把故事意图拆成可观察的动作、构图和声音变化。
- 时长、镜头切点、关键帧位置和对白时序必须彼此一致。

## 输出策略

用户只给出创意时，先合理补足场景、主体、镜头和声音，再输出完整提示词。

用户给出原始提示词时，先识别模式和缺失信息，再在不改变意图的前提下优化；除非用户要求，否则不擅自改变时长、画幅、对白、关键帧关系或参考内容。

用户没有提供背景音乐要求时，使用 `N/A`，不要凭空添加音乐。用户要求完全静音时，`overall_soundscape` 和 `non_diegetic_music` 均按实际要求写为 `N/A`。
