# MiniMax H3 完整参考模式规范（简体中文）

适用于 Ref2VA。六个部分的正文使用简体中文；字段名、参考标签、固定关系标记、任务类型前缀和特殊控制词保持英文原样，以便其他 AI 或下游流程识别。

## 六部分顺序

```text
subject_definitions:
summary:
retention_analysis:
detailed_description:
overall_soundscape:
non_diegetic_music:
```

不得调换顺序。`detailed_description` 是主要内容，不能只写剧情梗概或参考关系清单。

## 参考标签定义

- `<Subject N>`：从参考素材中抽象出的、会在目标视频中复用或改造的可见内容，如人物、动物、物体、环境、服装、道具、界面、动作、姿态或视觉效果。
- `<Picture N>`：作为第一帧、关键帧、最后一帧或构图锚点使用的图片。
- `<Video N>`：作为直接编辑源、续写起点，或提供剪辑、镜头、节奏和时间结构的视频。
- `<Audio N>`：被复制或被引用的独立音频信号。

一个标签一旦定义，之后所有部分都必须保持相同含义。只有需要单独分析或作为镜头锚点使用的图片，才建立独立的 `<Picture N>` 条目；如果图片只用来定义人物、环境、服装或风格，应在对应 `<Subject N>` 中引用，不必单独建立图片条目。

示例：

```text
<Subject 1> 是 <Picture 1> 中的年轻女性，长黑发，穿蓝色开衫，佩戴细银项链。
<Subject 2> 是人物的行走动作，动作来源于 <Video 1>，外观来源于 <Picture 2>。
<Picture 3> 是 [Shot 1] 和 [Shot 2] 的分镜参考，用于确定视角、主体位置和镜头顺序。
<Video 1> 是目标视频的原始编辑素材。
<Audio 1> 是 <Subject 1> (S1) 的声音音色参考，不直接复制原始信号。
```

`<Video N>` 与 `<Audio N>` 独立编号，不表示两者必须配对。普通参考视频包含声音时，不会自动生成 `<Audio N>`；只有用户要求复用或引用该音频时才建立音频标签。

## subject_definitions

每行定义一个后续需要追踪的主体或参考资产，并写清来源、参考作用和需要保持的关键特征。若同一主体来自多个素材，应在同一行说明每个素材分别提供什么。

人物实际说话时，在主体定义或镜头描述中绑定稳定的 `(S1)`、`(S2)` 等说话人 ID。音频定义绑定已有说话人时复用该 ID，不独立重新编号。

## summary

用一个简短的简体中文段落概括目标视频、任务类型和主要参考关系。开头使用固定的方括号任务类型前缀，并只使用已在 `subject_definitions` 中定义的标签。

可用任务类型：

- `[keyframe completion]`：图片充当第一帧、关键帧、最后一帧或其他具体帧锚点。
- `[reference generation]`：图片、视频或音频只提供人物、场景、风格、动作、摄影机、分镜或声音参考。
- `[video editing]`：直接修改已有视频。
- `[video continuation]`：延续、扩展或恢复已有视频。
- `[audio reuse]`：完整或部分复用同一音频信号。
- `[audio reference]`：只参考音色、节奏、音乐风格、对白内容、歌词、音效纹理或连续性，不直接复制信号。

多个类型用 ` + ` 连接，不重复类型。例如 `[video continuation + keyframe completion]`。只有直接编辑源视频并保留其原始声音时，才同时使用 `[video editing + audio reuse]`。视频或音频的存在本身不自动产生对应任务类型。

直接编辑源视频时，summary 在任务类型后使用：“目标视频是 <Video 1> 的编辑版本。”

## retention_analysis

为每个已经定义的参考标签写一行，说明它出现在哪些镜头以及被如何保留、转移、复制或引用。可见内容使用以下关系标记：

- `fully_preserved`：定义的参考特征完整保留。
- `partially_preserved`：仍在使用，但部分特征被改变或只保留一部分。
- `attribute_transfer`：参考特征转移到另一个可识别的目标主体。
- `weak_reference`：只保留大致风格、类别、构图或氛围。

音频使用：

- `fully_copy`：完整源音频 1:1 作为目标视频完整最终音轨。
- `partially_copy`：只复制部分时间段或部分音频层，其他声音被增删或替换。
- `reference`：不直接复制，只参考音色、节奏、音乐风格、对白内容或音效纹理。
- `weak_reference`：只保留大致类别或氛围。

格式示例：

```text
<Subject 1>（出现在 [Shot 1]、[Shot 3]）：fully_preserved - 保留人物身份、发型、服装和关键动作。
<Picture 2>（[Shot 1] 第一帧）：fully_preserved - 保留构图、主体位置和光线关系。
<Audio 1>：reference - 只用于指导 <Subject 1> (S1) 的音色和语速，不复制原始信号。
```

## detailed_description

这是完整参考模式的主要正文。开头用一到两句简体中文建立整体风格，然后按目标视频播放顺序逐镜头描述：当前构图、主体外观和位置、环境与光线、动作和状态变化、镜头运动、画内声音、对白，以及参考标签实际出现或生效的时间点。

格式规则：

- `[Shot 1]` 不加时间戳；后续镜头使用 `[Shot N] At MM:SS.mmm, ...`。
- 参考主体首次清晰出现时，说明其引用特征、画面位置和当前动作；后续只复用标签，不重新定义。
- 具体帧锚点使用“镜头从 <Picture 1> 开始”“镜头关键帧对应 <Picture 2>”“镜头在 <Picture 3> 上结束”等自然表达。
- 编辑或续写原视频时，在相关镜头自然引用 `<Video N>`。
- 音频关系生效时，在对应镜头或音频阶段引用 `<Audio N>`，并说明是复制还是参考。
- 角色说话时同时保留主体标签和说话人 ID，如 `<Subject 2> (S1)`。
- 对白和歌词写在 `<d>[语言] 原文</d>` 中，逐字保留用户原文，不翻译、不猜测不清晰片段；不清晰内容写 `[unclear]`。
- 只有具体人物、角色、旁白者等实际发声主体才分配 `(Sx)`。如果歌词只属于被直接复用的完整音乐，则只引用 `<Audio N>`，不要虚构说话人。
- 画外旁白后立即说明对应出镜角色嘴唇保持闭合。

完整参考生成任务应保持高信息密度；本中文修改版不机械限制字数，但必须覆盖同等程度的镜头、主体、动作、声音和参考关系细节。对白密集的内容优先保证完整时序。

## overall_soundscape 与 non_diegetic_music

`overall_soundscape` 只概括全片环境声、动作声和非语言人声，不重复对白、歌唱和镜头内音乐。若音频参考提供环境或音效，说明相应的 `<Audio N>` 复制/参考关系。

`non_diegetic_music` 只描述角色听不见的观众侧背景音乐，写清乐器、速度、节奏和动态变化。若引用音频提供观众侧配乐，在此处说明 `<Audio N>` 的复制或参考关系。没有该层音乐时使用 `N/A`。

## 完整示例

```text
subject_definitions:
<Subject 1> 是 <Picture 1> 中的咖啡店环境，包含裸砖墙、橙色绒面沙发、图案抱枕、霓虹灯招牌和木质咖啡桌。
<Subject 2> 是 <Picture 2>、<Picture 3> 和 <Picture 4> 中的白色萨摩耶犬，毛发厚实，耳朵尖立，鼻子黑色，尾巴弯曲。
<Subject 3> 是 <Video 1> 中的年轻金发女性，长金发，穿浅粉色卷袖衬衫。
<Audio 1> 是 <Subject 3> (S1) 的声音音色参考，包含英语对白音色，不直接复制信号。

summary:
[reference generation + audio reference] 目标视频展示 <Subject 3> 在 <Subject 1> 中吃饼干。<Subject 4> 带着 <Subject 2> 进入，狗扑向饼干。三镜头交流使用 <Audio 1> 作为 <Subject 3> 的音色参考，最后加入罐头笑声。

retention_analysis:
<Subject 1>（出现在 [Shot 1]、[Shot 2]、[Shot 3]）：fully_preserved - 保留裸砖墙、橙色沙发、抱枕、霓虹招牌和木桌。
<Subject 2>（出现在 [Shot 1]、[Shot 2]）：fully_preserved - 保留萨摩耶犬的白色厚毛、尖耳、黑鼻子和弯曲尾巴。
<Subject 3>（出现在 [Shot 1]、[Shot 2]、[Shot 3]）：fully_preserved - 保留人物身份、长金发和浅粉色衬衫。
<Audio 1>：reference - 只指导 <Subject 3> 的对白音色，不复制原始信号。

detailed_description:
目标视频采用写实、多机位情景喜剧风格，室内光线温暖。
[Shot 1] 中景建立 <Subject 1> 的咖啡店环境。<Subject 3> (S1) 坐在沙发上，手里拿着巧克力豆饼干。<Subject 4> 牵着 <Subject 2> 从左侧进入，狗扑向饼干并把牵引绳拉直。<Subject 3> (S1) 猛地收回手，用 <Audio 1> 参考的清晰年轻女性音色略带恼火地说：<d>[Chinese] 喂！看好你的狗！</d> 她闭上嘴唇护住饼干，<Subject 4> 把狗拉回身边。
[Shot 2] At 00:03.000，镜头切到 <Subject 4> (S2) 的近景。他坐在 <Subject 3> 旁边并抱住 <Subject 2>，用轻松的年轻男性声音说：<d>[Chinese] 它只是比喜欢我更喜欢饼干。</d> 他露出歉意的笑容，抚摸狗的白色厚毛。
[Shot 3] At 00:05.000，镜头切到 <Subject 3> (S1) 的近景。她看向萨摩耶犬，恼意缓和，用同一音色、带着轻松调侃的语调回答：<d>[Chinese] 至少它品味不错。</d> 她微笑着举起饼干，像举杯一样轻轻示意。罐头笑声紧接对白出现，并持续到最后一帧。

overall_soundscape:
柔和的咖啡店室内环境声贯穿全片。

non_diegetic_music:
N/A
```
