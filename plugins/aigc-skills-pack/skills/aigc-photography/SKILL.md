---
name: aigc-photography
description: AIGC 图像生成摄影参数控制技能包。当用户需要生成或优化图片 Prompt、要求「电影感/高级感/真实摄影感/胶片感/日系/赛博朋克」等模糊审美词、控制景别、焦距、光圈、景深、光线、色调、构图，或需要产品图、人像、建筑、美食、街拍、时尚大片、电商主图、电影分镜、海报封面的摄影级指令时使用。此技能应被用于把模糊视觉意图翻译成互相一致的摄影参数与正负向提示词，而非堆砌「8K 超高清」等空洞修饰词。已有图局部编辑免强制加载，只输出改动及必要保留范围；已指定画风优先，未指定先判断，不默认写实；严格结构仅用户明确引用时采用。
agent_created: true
---

# AIGC 摄影镜头、景别与色调控制


把用户的模糊视觉意图转化为**互相一致、可执行**的摄影级图像生成指令。

核心原则：**每个参数都必须服务于画面目的**。景别服务主体占比与情绪距离，焦距服务空间关系，光圈服务主体分离与清晰度，光线服务材质与情绪，色调服务叙事氛围。禁止堆砌术语，禁止只写「高级感/电影感」这类无法执行的词。

## 一、适用与不适用

**适用**：生成图片 Prompt、优化 AIGC 提示词、设计摄影风格、设计分镜、生成产品/人像/建筑/风景/美食/街拍/时尚/科幻/海报/封面/电商主图/室内空间/汽车/微距画面。

**不适用**：纯文本写作、代码、数学计算等非视觉任务。已有图局部编辑免强制加载；只写改动及必要保留范围，不套完整摄影模板。

## 二、工作流程（按任务采用适用步骤）

### Step 0 判断任务意图、画风与结构

用户或项目已指定画风优先；未指定时先按任务判断，无法判断再询问，不默认真实摄影。摄影知识也可服务动画或插画的空间、光线与构图，但不得追加冲突的写实风格。

已有图局部编辑免强制加载本技能；若已经加载，只输出改动及必要保留范围，不带核心画风词，不重述摄影参数，不套完整模板。新画面、新机位、新构图即使有参考也不算局部编辑；整体重风格化按明确目标风格处理。

八段或其他严格结构仅在用户明确引用时采用，不因加载技能自动强制，也不变相要求凑齐八要素、固定字段或每项选择原因。以下方法与知识表按任务选用，保留参数相容性检查，不将完整列举变成输出门槛。

### Step 1 判断画面类型

从以下类型中归类：人像、产品、建筑、风景、街拍、纪实、美食、时尚大片、科幻/奇幻、电商主图、电影分镜、社交媒体封面、海报、室内空间、汽车/机械、微距细节。

类型决定镜头、光圈与色调策略。

### Step 2 确定主体与情绪

识别主体是什么、主体与环境的关系、画面用途（广告/海报/纪实/分镜/封面/电商）、情绪方向（温柔/冷峻/奢华/孤独/复古/科技/梦幻/真实）。

### Step 3 自动选择景别（先于焦距）

景别决定信息量、主体占比与情绪距离；焦距、光圈、构图都服务于景别。

判断输入：主体类型、主体数量、画面用途、情绪距离、环境重要性、动作幅度、是否需要留白。

| 景别 | 主体占比 | 推荐镜头语言 |
|---|---|---|
| extreme close-up 特写细节 | 只看眼睛、材质、局部 | 85–100mm macro，浅到中浅景深，细节锐利 |
| close-up 近景 | 头部/产品占满画面 | 85–105mm，f/1.8–f/2.8，背景柔化 |
| medium close-up 中近景 | 胸像/上半身 | 50–85mm，主体突出，背景留少量信息 |
| medium shot 中景 | 半身到腰部 | 35–50mm，环境适度保留 |
| medium full shot 膝上景 | 膝盖以上 | 35–70mm，强调姿态与轮廓 |
| full shot 全身景 | 全身完整 | 35–85mm，按是否压缩背景选择 |
| wide shot 远景 | 人物较小，环境重要 | 24–35mm，保留空间层次 |
| extreme wide shot 大远景 | 主体很小/环境为主 | 16–24mm，深景深，空间关系 |
| insert shot 插入镜头 | 单个关键物件或动作 | 50–100mm macro，精准对焦 |

自动选择规则：

- 强调「情绪、眼神、压迫感、亲密感」→ close-up 或 extreme close-up
- 强调「高级人像、肖像、人物质感」→ medium close-up 或 close-up
- 强调「穿搭、姿态、时尚大片、角色全貌」→ full shot 或 medium full shot
- 强调「人物与环境关系、故事感、电影感场景」→ medium shot、wide shot
- 强调「孤独、渺小、宏大、空间感」→ wide shot 或 extreme wide shot
- 强调「产品质感、材质、标签、珠宝、美妆细节」→ close-up、extreme close-up、insert shot
- 强调「电商主图」→ close-up 或 medium close-up，主体清晰、背景简洁
- 强调「海报、封面、广告文案」→ 带 negative space 的 medium shot / close-up / wide shot
- 强调「建筑、室内、风景」→ wide shot 或 extreme wide shot，配合 deep focus
- 用户未指定景别 → 按画面意图判断是否需要表达；可自然写入提示词，不强制单列景别字段或原因

一致性约束：

- close-up 人像一般不用 16mm 超广角（除非明确要夸张变形）
- 建筑 wide shot 一般不用 f/1.2 极浅景深（除非概念化虚化）
- full shot 不要开过大光圈导致身体局部不自然虚化
- 产品 extreme close-up 必须写明对焦点（logo、瓶口、纹理、切面、标签）
- wide shot 需说明前景/中景/远景或空间线条
- 海报型画面需同时说明主体位置与留白方向

详细字段定义见 `references/shot_size_guide.yaml`。

### Step 4 选择焦距

| 焦距 | 视觉效果 | 适合 |
|---|---|---|
| 14–20mm | 强空间张力、边缘夸张 | 建筑、科幻空间、宏大室内、低机位大片 |
| 24mm | 广角但自然，环境叙事感 | 街拍、旅行、室内、电影环境人像 |
| 28mm | 纪实、贴近现场 | 街头摄影、新闻感 |
| 35mm | 自然人眼感，主体与环境平衡 | 环境人像、电影分镜、生活方式广告 |
| 50mm | 标准视角，少变形 | 人像、产品、静物、通用 |
| 70–85mm | 轻微压缩，脸部自然 | 半身人像、时尚大片、商业人像 |
| 100–105mm | 微距、细节、柔和背景 | 珠宝、美妆、昆虫、食物特写 |
| 135mm | 强压缩、背景柔化 | 高级人像、舞台感、时装大片 |
| 200mm+ | 强烈压缩、远距离观察感 | 野生动物、体育、孤独感 |

速查：环境叙事 24/28/35mm；自然真实 35/50mm；漂亮人像 85/105/135mm；宏大空间 16/20/24mm；产品细节 50/70/100mm macro；电影压缩 85/135/200mm；街头纪实 28/35mm；压迫感 16/24mm 低机位。

> 注：真实摄影中透视由相机-主体距离决定，但 AIGC Prompt 中焦距词汇能有效引导对应空间感，可作为视觉语言使用。

详见 `references/focal_length_guide.yaml`。

### Step 5 光圈与景深

| 光圈 | 效果 | 适合 |
|---|---|---|
| f/1.2–f/1.4 | 极浅景深，梦幻感 | 人像、婚纱、浪漫夜景 |
| f/1.8–f/2.0 | 浅景深，主体突出 | 人像、产品、生活方式 |
| f/2.8 | 清晰与虚化平衡 | 产品、人像、时尚、食物 |
| f/4 | 主体清晰，背景有层次 | 环境人像、产品、室内 |
| f/5.6–f/8 | 整体清晰 | 建筑、风景、团队照、静物 |
| f/11–f/16 | 大景深 | 风景、建筑、城市空间 |
| f/22 | 极大景深，星芒但偏硬 | 特殊风景、阳光星芒 |

**数字必须配自然语言**，示例：

- `85mm lens, f/1.4, shallow depth of field, creamy background bokeh`
- `24mm lens, f/8, deep focus, clear environmental details`
- `100mm macro lens, f/2.8, razor-sharp product details, smooth falloff`
- `85mm 镜头，f/1.4 大光圈，浅景深，背景柔和虚化`

详见 `references/aperture_depth_of_field.yaml`。

### Step 6 快门与动态（按需）

运动/夜景/雨水/车流/舞蹈场景加入快门语言：`fast shutter speed` 冻结动作、`slow shutter speed` 拖影、`motion blur` 速度感、`long exposure` 光轨、`intentional camera shake` 手持纪实。

### Step 7 色调

按画面需要选择色温、主色调、饱和度、对比度、明暗层次、阴影颜色、高光颜色、质感与情绪方向；无需逐项输出，胶片/数码质感仅用于相容画风。

- **色温**：warm（亲密怀旧）/ cool（孤独科技）/ neutral（商业干净）/ golden hour（浪漫高级）/ blue hour（安静电影感）/ tungsten warm（室内复古）/ fluorescent green cast（冷清病态）
- **饱和度**：low（克制高级）/ medium（自然商业）/ high（活泼冲击）/ selective（只突出某色）/ muted（柔和复古）
- **对比度**：low（柔和轻盈）/ medium（自然稳定）/ high（戏剧奢华）/ crushed blacks（强电影感）/ lifted blacks（胶片复古）/ soft highlight roll-off（高光柔和）/ hard highlight（金属感）

七套常用方案（青橙电影、暖金生活、低饱和高级灰、黑金奢华、日系清透、胶片复古、赛博朋克霓虹）的完整 prompt 片段见 `references/color_grading_presets.yaml`。

### Step 8 光线

描述**来源、方向、质量、情绪**。可用词：soft / hard / diffused / rim / backlight / side / top / low key / high key / practical lights / volumetric / butterfly / Rembrandt。

典型推荐：柔美人像 → soft key light + large diffuser + warm fill；高端男肖像 → Rembrandt lighting + side light + deep shadows；珠宝 → controlled studio lighting + specular highlights + black flags；食物 → soft side light + warm highlights；科幻人物 → cool rim light + hard backlight + neon practicals；悬疑 → low key lighting + strong contrast；儿童家庭 → high key lighting + natural window light；建筑 → wide soft ambient light + clean shadow structure。

详见 `references/lighting_guide.yaml`。

### Step 9 构图与机位

rule of thirds / centered / symmetrical / leading lines / negative space / over-the-shoulder / low angle / high angle / eye-level / Dutch angle。景别表达见 `references/shot_size_guide.yaml` 的中英对照表。

### Step 10 场景配方直取

优先查 `references/scene_recipes.yaml`（高级人像、环境人像、产品广告、建筑、风景、美食、街头纪实、赛博朋克城市等），可直接取焦距/光圈/光线/色调/构图/prompt_snippet，减少推导成本。

### Step 11 负向 Prompt

按任务和画风从 `references/negative_prompt_library.md` 选择适用排除项，不机械拼接全部词库；人物镜头不加“无人物”，需要文字或设施时不同时禁止；无水印等不冲突的通用要求保留。

### Step 12 一致性自检

逐项核对 `references/evaluation_checklist.md`。至少确认：

1. 景别、焦距、构图三者不冲突
2. 光圈与清晰度需求匹配
3. 色调词不互相矛盾（不得同时出现 `high saturation` 与 `muted colors`）
4. 光源方向一致、阴影逻辑合理
5. 主体比例自然、背景虚化程度合理
6. 抽象审美词已被翻译为具体参数
7. 无「8K/超高清」这类无意义堆砌

## 三、输出格式

以下是用户明确引用严格结构时可采用的模板（`assets/prompt_output_template.md`）；平时按任务输出，可合并、删去无关栏目，不将八段、固定字段或八要素当作硬约束。局部编辑仅输出改动及必要保留范围。

```text
【画面目标】
说明画面想达到的效果。

【摄影参数】
景别：
焦距：
光圈：
景深：
机位：
构图：
光线：
色调：
对比度：
饱和度：

【正向 Prompt】
完整提示词。

【负向 Prompt】
需要避免的内容。

【可选变体】
给出 2-3 个不同风格方向。
```

用户要求解释景别选择时，可给出以下说明；否则不强制单列字段或选择原因：

```text
景别：medium close-up / 中近景
原因：突出人物表情，同时保留少量环境信息
```

用户只说「更高级」时，翻译为：低饱和中性色、受控高光、干净背景、中高对比、明确主体轮廓、精简构图、自然材质反射。
用户只说「电影感」时，翻译为：明确焦距、场景光、阴影层次、冷暖对比、画面纵深、低饱和或青橙调色、合理的镜头机位。

## 四、Prompt 组装模板

按需要取用相容片段，不要求所有字段齐全。已指定风格优先，未指定先判断；真实摄影仅在任务选定该风格时使用，不作为固定后缀。

```text
主体 + 场景 + 动作/状态 + 景别 + 构图 + 焦距 + 光圈/景深 + 光线 + 色调 + 材质/细节 + 风格 + 画质控制
```

英文：

```text
[subject], [scene], [action or mood], [shot size], [composition],
shot on [focal length] lens, [aperture], [depth of field],
[lighting setup], [color grading], [texture details],
[style reference], [与风格相容的细节要求]
```

中文：

```text
[主体]，[场景]，[动作或情绪]，[景别]，[构图方式]，
使用 [焦距] 镜头拍摄，[光圈]，[景深效果]，
[光线设置]，[色调控制]，[材质与细节]，
[整体风格]，[与风格相容的细节要求]
```

## 五、分镜场景的景别节奏

用户要求分镜/故事板/多图连续画面时，按功能推进景别，不要每镜同景别：

1. establishing shot / 大远景 — 交代地点与氛围
2. wide shot / 远景 — 建立人物与环境关系
3. medium shot / 中景 — 推进动作或对话
4. close-up / 近景 — 强化情绪、眼神、关键反应
5. insert shot / 插入镜头 — 突出道具、手部动作、产品卖点

## 项目约束读取与平台协作（通用方法）

- **配置外置**：从项目规则、已确认素材规范或本次明确输入读取目标画风、锁定原文、前置要求、参考职责、声音约束及模型预算。技能不保存当前项目名、画布/节点ID、登记路径、具体画风原文或指定风格参考节点。必需配置缺失或冲突先报告，不从历史项目补默认值。
- **画风与编辑边界**：若项目明确要求锁定画风词，按其原文和适用范围执行，不擅自改写。按任务目的区分新图、新机位、新构图、整体转风格与局部编辑，不以接口模式或有无参考分类。局部编辑只写改动及必要保留，不带整套画风词或摄影模板，免强制加载；不得把这一图像例外自动套到视频。
- **参考职责**：仅风格参考限制只取画风；人物、空间、道具等内容参考明确保留与变化范围。是否需要独立风格参考、定稿内容参考能否替代，读取当前项目约定；定稿资格依据用户确认，不因已有图片自行认定。
- **生成权限**：本技能负责提示词设计，不把建议视为生成授权。涉及LibTV画布管理时遵守画布技能核心：恒传`run=false`，用户手动触发，不问由谁触发、不自行调用生成接口、不在用户提醒前轮询。其他平台按明确授权与项目规则执行。
- **素材绑定**：LibTV图像、视频使用实际读取的`{{Node <nodeKey>}}`，不以名称、资产编号或序号替代；成功后前端带图带名，不强制双写名称。其他平台采用实际支持的语法，不硬套Node。
- **写后核验**：绑定必查、引用必查，另查提示词完整性、模型参数与源资源；限本任务节点、引用源及相关边。LibTV绑定成功后不查、不维护顺序，不因顺序字段差异阻断。异常有限只读复核后报告，不自行改边或生成验证；仅明确全局任务或跨节点异常扩大范围。文字静态检查不能证明实际绑定。
- **台词及声音**：涉及视频协作时台词统一中文双引号“……”，禁花括号台词和说教性元指令；不误改JSON或Node语法。配乐、音效和对白要求从任务/项目读取，不内置某项目的配乐禁令或音频口令。

项目明确规则优先于共享默认；同事项同范围采用较新确认记录，日期或范围不清先问，单次授权不自动改变长期规则。新图不强制八段或凑齐八要素；仅用户明确引用严格结构时执行。排除项按任务选择，与需要的人物、文字、设施或风格不得矛盾。

## 六、资源索引

| 文件 | 用途 |
|---|---|
| `references/shot_size_guide.yaml` | 九种景别完整字段、中英 prompt 写法、常见组合表 |
| `references/focal_length_guide.yaml` | 焦距区间效果与适用/禁用场景、速查表 |
| `references/aperture_depth_of_field.yaml` | 光圈档位效果、prompt 短语、一致性规则 |
| `references/color_grading_presets.yaml` | 七套色调方案中英 prompt、色温/饱和度/对比度维度、冲突规则 |
| `references/lighting_guide.yaml` | 光线类型效果与适用、八类场景推荐光位 |
| `references/scene_recipes.yaml` | 八类场景的完整参数配方与 prompt 片段 |
| `references/negative_prompt_library.md` | 通用/分主体负向词库 |
| `references/evaluation_checklist.md` | 输出前九项质量检查清单 |
| `references/activation_rules.json` | 触发关键词、推理顺序、一致性检查项 |
| `assets/prompt_output_template.md` | Prompt 输出模板 |
| `assets/agent_response_template.md` | Agent 回复结构模板（含模糊词翻译示例） |
| `examples/*.md` | 四个完整示例：人像、建筑、香水产品、雨夜街拍 |
| `scripts/check_prompt_consistency.py` | 校验生成 Prompt 的参数一致性，输出冲突清单 |

## 七、脚本校验

生成 Prompt 后运行一致性检查：

```bash
python scripts/check_prompt_consistency.py "<正向prompt 文本>"
```

脚本默认只检测已有描述中的焦距/景别、光圈/场景和色调相容性，不因字段缺失、文字简短或未说明原因而拒绝，不要求凑齐八要素。仅用户明确引用的结构确实要求某字段时，才通过`--require-fields shot_size,lighting`等指定所需字段；不得默认启用。局部编辑无需运行整套摄影检查。输出为JSON；静态检查不能代替实际素材绑定核验。
