# Changelog

All notable changes to **Claude Studio (`agy-claude-studio`)** and its upstream base **AGY Claude Style (`0DNANCY/agy-claude-style`)** are documented in this file.

## [v2.4.2] - 2026-12-07

> [中文](#v242-更新亮点) · [English](#whats-new-in-v242)

### v2.4.2 更新亮点

`v2.4.2` 聚焦于后台性能减负、原生分支体验对齐与架构重构：大幅降低控制室侧栏轮询与长对话轨迹读取带来的内存和 CPU 占用，补齐官方原生分支自动命名与图标统一，并完成全项目零构建模块化拆解与中英文文档精简（[#28](https://github.com/eosglyph/agy-claude-studio/pull/28)）。

#### 优化与调整

- **大幅降低侧栏轮询与后台资源占用**：将控制室「对话」页原有的交错双定时器合并为自适应单节拍（前台运行 5 秒 / 空闲 20 秒、失焦自动降频、切离对话页即刻暂停），并在后端共享 3 秒索引缓存与在途请求合并，日常侧栏后台请求频次下降一半以上；同时打通宿主窗口真实焦点状态，点回主输入框不再误判为后台失焦。
- **首页用量统计与长对话上下文读取减负**：首页历史统计改为按访问分批补读并跳过已归档、超长与超过 30 天的旧对话全量读取；活跃会话优先复用宿主内存快照，并收口全量与子智能体读取并发上限及超长父会话复用周期，显著减轻重度多会话场景下的内存上涨与卡顿。
- **原生分支体验统一与词库微调**：通过 Antigravity 官方原生按钮/菜单创建的分支现同样自动追加 `(Fork)` 标题后缀；分支按钮与侧栏角标统一为 Material `fork_left` 图标，并补全侧栏菜单中 `Subtitle` 的 4 语种词条。
- **零构建模块化架构升级与文档精简（[#28](https://github.com/eosglyph/agy-claude-studio/pull/28)）**：完成运行时、样式表、控制室后端/前端与测试套件的模块化拆解及仓库自动化质量门禁，并将中英文 README 精简为清晰速览配专题文档与配置参考。

#### 问题修复

- **修复首页用量归属与历史统计边界问题**：修正分支会话轻量统计误将父会话历史归到分支当天的偏差，防止空响应覆写已有历史用量记录，并修复轻量读取瞬时失败后长期不再重试与窗口化快照被误判为完整数据的问题。
- **修复控制室无缝升级过渡与异步竞态**：旧版控制室进程在线升级重启期间新增双语静态过渡页避免空白；快速切换会话或销毁视图时及时中止过期异步回写，避免界面错位或状态残留。

---

### What's New in v2.4.2

`v2.4.2` focuses on background resource efficiency, native fork polish, and zero-build modular architecture: significantly reducing memory and CPU overhead from Studio polling and large-conversation trajectory reads, aligning native fork auto-naming and iconography, and streamlining the codebase and bilingual documentation ([#28](https://github.com/eosglyph/agy-claude-studio/pull/28)).

#### Improvements

- **Unified Adaptive Studio Polling & Shared Backend Cache**: Consolidated the Chat tab's staggered timers into a single adaptive cadence (5s active / 20s idle in foreground, slower when unfocused, paused off-tab) backed by a shared 3-second index cache and in-flight request deduplication—cutting steady-state sidecar RPC volume by over half while forwarding real host-window focus so clicking back into the main composer never triggers false background throttling.
- **Lighter Home Rollup & Long-Conversation Context Reads**: Switched Home usage aggregation to bounded per-visit batching while skipping full reads for archived, oversized, or 30+ day old threads; active conversations now prefer complete in-memory host snapshots with capped full/subagent read concurrency and reuse windows for large parent threads.
- **Native Fork Parity & Locale Polish**: Conversations forked via Antigravity's native button or menu now automatically receive the `(Fork)` title suffix as well; unified fork actions and sidebar indicators to Material `fork_left` icons and added 4-language translations for the singular `Subtitle` menu label.
- **Zero-Build Modularization & Streamlined Docs ([#28](https://github.com/eosglyph/agy-claude-studio/pull/28))**: Modularized the runtime, stylesheets, Studio sidecar, and test suites with automated hygiene gates, and condensed the bilingual READMEs with dedicated guides and an up-to-date configuration example.

#### Bug Fixes

- **Fix Home Usage Attribution & Snapshot Edge Cases**: Prevented forked threads from misattributing inherited calls to the fork day, stopped empty responses from overwriting saved historical usage, added 5-minute retries after transient lightweight-read failures, and rejected shifted/windowed snapshots from being treated as full trajectories.
- **Fix Upgrade Transition Page & Stale Async Writes**: Added a bilingual restart transition page for smoother in-place Studio upgrades and hardened async guards to discard stale writes on rapid conversation switches or teardown.

**Full Changelog**: https://github.com/eosglyph/agy-claude-studio/compare/v2.4.1...v2.4.2

---

## [v2.4.1] - 2026-12-05

> [中文](#v241-更新亮点) · [English](#whats-new-in-v241)

### v2.4.1 更新亮点

`v2.4.1` 带来消息级会话分支（[#19](https://github.com/eosglyph/agy-claude-studio/issues/19)）、侧边栏半透明毛玻璃与壁纸透底（[#16](https://github.com/eosglyph/agy-claude-studio/issues/16)）、5h / 7d 双窗口同心圆环配额显示（[#24](https://github.com/eosglyph/agy-claude-studio/issues/24), [#25](https://github.com/eosglyph/agy-claude-studio/pull/25)）与思考过程翻译正式版转正，重组 10 栏无框折叠设置页，补齐 Antigravity `v2.38.0` 全面汉化，并修复常驻右栏主题同步（[#20](https://github.com/eosglyph/agy-claude-studio/issues/20)）与配额兜底合池（[#17](https://github.com/eosglyph/agy-claude-studio/issues/17)）等问题。

#### 新功能

- **消息级会话分支与分支标识（[#19](https://github.com/eosglyph/agy-claude-studio/issues/19)）**：已完成 AI 回复操作栏新增分叉按钮，可从任意步骤原地分叉新对话；分叉后自动追加 `(Fork)` 标题后缀并在左侧栏标注分支图标与来源提示，官方开放原生分叉按钮时自动退让。
- **侧边栏半透明毛玻璃与壁纸透底（[#16](https://github.com/eosglyph/agy-claude-studio/issues/16)）**：合并为单一「毛玻璃质感」开关与折叠式「侧边栏不透明度（`0%–100%`）」滑块——默认 `100%` 实色、调低开启半透明磨砂、`0%` 纯透底适配壁纸插件；「跟随宿主」配色自动透底并自适应增强高透明文字与控件可读性，浮层与弹窗始终保持清晰对比。
- **5h / 7d 双窗口配额显示（[#24](https://github.com/eosglyph/agy-claude-studio/issues/24), [#25](https://github.com/eosglyph/agy-claude-studio/pull/25)）**：右下角配额圆环与顶部上下文条同步展示 5 小时与 7 天双窗口余量，配额详情浮窗升级为双窗口进度展示并自适应主题毛玻璃效果。
- **思考过程翻译正式开放 & 设置页 10 栏重组**：思考过程翻译正式解除测试版限制，独立为设置侧栏「翻译」页（默认按需点击翻译，保留「实验」栏专放测试版功能）；优化四级标题层级并将同页依赖子项改为无框条件折叠，界面更清爽。

#### 优化与调整

- **恢复右下角圆环上下文模式与双环指引（[#21](https://github.com/eosglyph/agy-claude-studio/issues/21)）**：圆环指标重新提供「上下文剩余 / 上下文已用」选项（默认保持模型配额剩余），并在「互补双环」说明中补充宿主开启路径提示。
- **Antigravity `v2.38.0` 全面汉化与凭据防误翻**：补齐 `v2.38.0` 环境与凭据页、新版设置、侧栏菜单、Apps 及官方分支 4 语种离线词库（新增 194 条词条与 15 条规则），同时保护用户自定义凭据名称与描述不被误翻。

#### 问题修复

- **修复常驻右栏下「跟随宿主」配色失效（[#20](https://github.com/eosglyph/agy-claude-studio/issues/20)）**：三栏常驻 Claude Studio 现可实时同步宿主主题配色变量，不再因默认浅色回退值而错显白底。
- **修复配额冷启动合池与快照保护（[#17](https://github.com/eosglyph/agy-claude-studio/issues/17), [#18](https://github.com/eosglyph/agy-claude-studio/pull/18)）**：冷启动兜底按同池模型合并展示共享数量、未知周期改用中性标签，且过期或异常缓存不再覆盖已有的手动刷新快照。
- **修复全关休眠与配置迁移边界**：关闭用量统计总开关时折叠子项不再阻止全关休眠；升级至新版时自动保留原有透明度与测试版翻译偏好，关闭翻译后仍保留本地 API Key 清除入口。

---

### What's New in v2.4.1

`v2.4.1` introduces message-level conversation forking ([#19](https://github.com/eosglyph/agy-claude-studio/issues/19)), translucent frosted sidebar glass with wallpaper passthrough ([#16](https://github.com/eosglyph/agy-claude-studio/issues/16)), 5h / 7d dual-window quota indicators ([#24](https://github.com/eosglyph/agy-claude-studio/issues/24), [#25](https://github.com/eosglyph/agy-claude-studio/pull/25)), and general availability for thought-summary translation in a reorganized 10-rail Settings layout, alongside full Antigravity `v2.38.0` localization and fixes for docked host-theme syncing ([#20](https://github.com/eosglyph/agy-claude-studio/issues/20)) and quota fallback grouping ([#17](https://github.com/eosglyph/agy-claude-studio/issues/17)).

#### New Features

- **Message-Level Conversation Fork & Badges ([#19](https://github.com/eosglyph/agy-claude-studio/issues/19))**: Adds a Fork button on completed AI replies to branch a new conversation from any step, auto-appends `(Fork)` to the new title, and marks forked threads with a subtle sidebar icon and parent tooltip (automatically yielding when Antigravity enables native forking).
- **Translucent Sidebar Glass & Wallpaper Passthrough ([#16](https://github.com/eosglyph/agy-claude-studio/issues/16))**: Unified **Frosted Glass** toggle with a collapsible **Sidebar Opacity (`0%–100%`)** slider (`100%` solid by default, `<100%` frosted, `0%` full passthrough for wallpaper extensions); **Host Native** palette passes through automatically with adaptive text/control contrast while popovers stay crisp and opaque.
- **5h / 7d Dual-Window Quota Indicators ([#24](https://github.com/eosglyph/agy-claude-studio/issues/24), [#25](https://github.com/eosglyph/agy-claude-studio/pull/25))**: Displays both 5-hour and 7-day model quota windows on the bottom-right ring, top context bar pill, and theme-adaptive quota popover.
- **Thought Translation GA & 10-Rail Settings Reorganization**: Graduated thought-summary translation out of the pre-release gate into its own **Trans** tab (on-demand by default; **Labs** stays dedicated to pre-release previews), improved 4-tier heading clarity, and collapsed inactive dependent sub-options inline.

#### Improvements

- **Restored Context Ring Modes & Host Path Hints ([#21](https://github.com/eosglyph/agy-claude-studio/issues/21))**: Brought back **Context Remaining / Used** options on the Studio ring (default remains **Quota Remaining**) and added localized Antigravity settings paths to the **Dual Rings** description.
- **Full Antigravity `v2.38.0` Localization & Credential Protection**: Added 194 static entries and 15 dynamic rules across all 4 locale packs covering `v2.38.0` Environments/Credentials, Settings, Sidebar menus, Apps, and official Fork strings, while shielding user credential names and descriptions from translation.

#### Bug Fixes

- **Fix Docked Studio Host-Theme Syncing ([#20](https://github.com/eosglyph/agy-claude-studio/issues/20))**: Bridges host CSS theme variables into persistent docked Claude Studio panels and avoids false light-mode lock from preload fallbacks.
- **Fix Cold-Start Quota Pool Grouping & Snapshot Protection ([#17](https://github.com/eosglyph/agy-claude-studio/issues/17), [#18](https://github.com/eosglyph/agy-claude-studio/pull/18))**: Groups same-provider fallback pools with shared-model counts, labels unknown reset windows neutrally, and prevents stale or failed host reads from overwriting manual quota snapshots.
- **Fix All-Off Dormancy & Config Upgrade Edge Cases**: Hidden HUD sub-options no longer block full dormancy when Usage Stats is disabled; schema upgrades preserve legacy opacity and beta auto-translate preferences, and a lightweight key-clear action remains available when thought translation is turned off.

**Full Changelog**: https://github.com/eosglyph/agy-claude-studio/compare/v2.4.0...v2.4.1

---

## [v2.4.0] - 2026-12-04

> [中文](#v240-更新亮点) · [English](#whats-new-in-v240)

### v2.4.0 更新亮点

`v2.4.0` 是一次面向日常体验与底层稳定性的大版本更新：新增消息流步骤卡片与折叠头统计摘要（[#5](https://github.com/eosglyph/agy-claude-studio/issues/5)）、配额耗尽自动重试、9 栏侧边设置轨与实验性思考过程翻译，支持每一项改动单独开关（全部关闭即可还原原版界面），并完成 Antigravity `v2.37.0`–`v2.38.0` 全面适配、配额被动缓存与多轮性能优化。

#### 新功能

- **消息流步骤视觉升级与折叠头统计摘要（[#5](https://github.com/eosglyph/agy-claude-studio/issues/5)）**：展开后的思考块与工具步骤支持「Claude 卡片（默认）/ 导引线 / 关闭」三种风格及 8 类线框动作图标；原生「已运行」折叠头右侧新增轻量统计摘要（进度数、工具步数与思考次数），收起状态也能一眼了解执行规模。
- **配额耗尽自动重试与 Claude 风格限额卡片（[#11](https://github.com/eosglyph/agy-claude-studio/issues/11)）**：遇到模型额度耗尽提示时可勾选「额度恢复后自动重试」，自动解析重置时刻并按 `+1 / +5 / +30 分钟` 三档退避重试；同时将原生限额提示整理为精简底条与对话内统一限额卡片，手动干预或切换会话时自动撤回。
- **设置页 9 栏侧边图标轨与实验性思考过程翻译（[#9](https://github.com/eosglyph/agy-claude-studio/issues/9)）**：设置页重组为左侧 9 栏贴边图标轨（独立拆分「效率」与「实验」分组、多语种词库单行折叠、毛玻璃提示胶囊）；开启测试版通道后可在「实验」栏启用思考过程翻译，支持三态切换、自动展开与自备 Gemini API Key 精翻。
- **按需自由开关，全关即还原原版界面**：补齐「限额恢复自动重试」「`/compact` 增强」与「跟随宿主 Logo」选项；每一项改动都可单独关闭，把所有功能开关关掉后，界面样式、快捷键与后台监听都会彻底休眠，不用卸载就能一键回到 Antigravity 原版外观与交互。

#### 优化与调整

- **Antigravity `v2.37.0`–`v2.38.0` 适配与互补双环**：对接原生上下文指示器并默认开启「互补双环」（原生环显示上下文，Studio 环专注模型配额剩余 / 已用，也可关闭交还原生）；移除与原生图标重复的周期表紫色入口（点击模型名直开），重塑输入框时自动隐藏冲突的季节叠层，并补全 `v2.37`–`v2.38` 4 语种词条与工具分组摘要翻译。
- **配额查询改为被动读取本地缓存（[#12](https://github.com/eosglyph/agy-claude-studio/issues/12)）**：移除每 25 秒的后台自动额度轮询，直接复用宿主本地配额缓存，手动刷新增加 180 秒冷却保护。
- **热路径性能与翻译传输再减负**：移除 53 处宽范围样式选择器并优化多处高频 DOM 扫描与布局测量，消除稳态冗余重排与关闭态后台开销；全链路翻译升级为 POST 分段传输，突破 URL 长度上限，避免思考过程、插件市场与更新日志长文本被截断。
- **技能指南、更新日志脚本与默认体验升级**：Antigravity 更新日志脚本升级为总览表、完整章节与批量翻译输出；内置技能同步补充 Windows 非 TUN 代理排查指引；开箱默认启用步骤卡片样式，并清理历史废弃脚本。

#### 问题修复

- **修复 `v2.37+` 无边框布局与内置浏览器兼容**：修正无边框窗口下常驻右栏顶部安全区与折叠按钮遮挡、打开内置浏览器时画面黑屏，以及三栏模式下辅助浏览器宽度收口问题。
- **修复看图灯箱遮挡、标题栏取色与拖拽高亮（[#10](https://github.com/eosglyph/agy-claude-studio/issues/10)）**：修正毛玻璃模式下全屏看图顶部操作胶囊被高图遮挡、Windows 右上角窗口三键取色偏差、跨明暗主题边框高光，以及文件拖入输入框时高亮溢出。
- **修复 `v2.37` 对话正文误翻与模型抽屉交互**：保护助手正文区域不被界面汉化误翻；修复模型抽屉状态同步与套餐锁定分组过滤，并补齐元素周期表 `Extra High` 选项与编排器偏好同步。
- **修复 15+ 项跨平台与日常稳定性问题**：涵盖带 BOM 配置文件保护、`/compact` 后旧统计残留清理、删除会话后保留首页历史用量统计、宽表格横向滚动、双滚动条与丝滑光标越界、小螃蟹与滑块拖拽中断复位、代理环境下本地回环防控制室白屏、Windows 热更新/卸载目录锁死与重启代理传递安全，以及安装器 High-DPI 缩放与自删兼容。

---

### What's New in v2.4.0

`v2.4.0` is a major feature and stability release introducing stream step cards with lightweight Worked-for header summaries ([#5](https://github.com/eosglyph/agy-claude-studio/issues/5)), quota auto-retry, a 9-rail Settings layout with experimental thought translation, full per-feature toggles that cleanly restore stock Antigravity when turned off, full Antigravity `v2.37.0`–`v2.38.0` compatibility, passive quota caching, and extensive performance hardening.

#### New Features

- **Stream Step Visuals & Worked-for Header Summary ([#5](https://github.com/eosglyph/agy-claude-studio/issues/5))**: Style expanded reasoning and tool steps with **Claude Card (default)**, **Guide Line**, or **Off** plus 8 wireframe action icons, and show lightweight progress, tool-step, and reasoning counts right beside the native **Worked for** header even when collapsed.
- **Quota Auto-Retry & Unified Claude Quota Cards ([#11](https://github.com/eosglyph/agy-claude-studio/issues/11))**: Opt in to automatic retry after model quota resets with `+1 / +5 / +30 min` backoff, paired with a slim bottom bar and unified in-chat Claude-style quota card that cancels cleanly on manual actions or conversation switches.
- **9-Rail Settings Panel & Experimental Thought Translation ([#9](https://github.com/eosglyph/agy-claude-studio/issues/9))**: Reorganized Settings into a 9-icon side rail with dedicated **Efficiency** and **Labs** tabs, 1-line collapsible language packs, and adaptive glass toasts; opt into the pre-release channel to unlock **Labs** thought-summary translation (tri-state toggle, auto-expand, and optional BYOK Gemini API key).
- **Every Feature Toggleable — Turn All Off for Stock UI**: Added toggles for **Quota Auto-Retry**, **`/compact` Enhancements**, and **Host Default Logo**; disable any tweak individually, or turn every toggle off to put styling, listeners, and background timers completely to sleep and return to stock Antigravity without uninstalling.

#### Improvements

- **Antigravity `v2.37.0`–`v2.38.0` Support & Complementary Dual Rings**: Paired the native context indicator with a default-on **Dual Rings** mode (native ring for context, Studio ring for quota left/used, or disable Studio's ring), removed the duplicate periodic sparkle icon (click the model name directly), hid conflicting seasonal composer overlays when restyled, and updated 4-language packs including tool-group summary phrases.
- **Passive Local Quota Cache ([#12](https://github.com/eosglyph/agy-claude-studio/issues/12))**: Removed 25-second background quota polling in favor of passively reading the host's local quota cache, with a 180-second manual refresh cooldown.
- **Lower Hot-Path Overhead & Chunked POST Translation**: Eliminated 53 broad style selectors and added caching/dirty guards across frequent DOM scans and layout measurements, removing steady-state reflows and off-state background work; upgraded translation requests to chunked POST bodies so long thought, marketplace, and changelog texts are no longer truncated by URL length limits.
- **Skills, Changelog Fetcher & Defaults**: Upgraded the built-in Antigravity changelog script with an overview table, full sections, and batched translation; added Windows non-TUN proxy troubleshooting to built-in skills; enabled Card step visuals by default and removed legacy companion scripts.

#### Bug Fixes

- **Fix `v2.37+` Inset-Shell & Built-in Browser Compatibility**: Fixed persistent dock top safe-area alignment and collapse-button overlap in frameless windows, black screens in the built-in browser hole, and auxiliary browser width clamping.
- **Fix Media Lightbox, Titlebar Controls & Drag Highlight ([#10](https://github.com/eosglyph/agy-claude-studio/issues/10))**: Fixed floating lightbox controls falling behind tall images under frosted glass, Windows titlebar control color mismatches, cross-theme shell edge contrast, and composer drag-over highlight overflow.
- **Fix `v2.37` Prose Mistranslation & Model Picker Sync**: Shielded agent response prose from UI translation, kept model drawer state in sync while filtering plan-locked groups, and added periodic `Extra High` and orchestrator preference sync.
- **15+ Cross-Platform & Stability Fixes**: Resolved UTF-8 BOM config preservation, stale breakdown state after `/compact`, preserving home usage totals after deleting conversations, wide table horizontal scrolling, double scrollbars, smooth-caret overflow, pointer-cancel resets for the crab and slider, loopback proxy bypass to prevent blank Studio panels, Windows directory locking during upgrades, safer relaunch proxy passing, and Windows installer High-DPI scaling/self-cleanup.

**Full Changelog**: https://github.com/eosglyph/agy-claude-studio/compare/v2.3.1...v2.4.0

---

## [v2.3.1] - 2026-12-01

> [中文](#v231-更新亮点) · [English](#whats-new-in-v231)

### v2.3.1 更新亮点

`v2.3.1` 聚焦性能根治、用量可读性与跨平台安装：彻底修复内置预览面板打开 PDF 卡死与待机高 GPU 占用（[#8](https://github.com/eosglyph/agy-claude-studio/issues/8)），新增用量圆环与顶部上下文条的「剩余 / 已用」百分比切换（[#6](https://github.com/eosglyph/agy-claude-studio/issues/6)），并推出 macOS / Linux 零依赖一键安装脚本 `install.sh`。

#### 新功能

- **用量圆环与顶部上下文条支持「剩余 / 已用」切换（[#6](https://github.com/eosglyph/agy-claude-studio/issues/6)）**：右下角圆环支持上下文剩余 / 已用、模型配额剩余 / 已用 4 种模式，顶部上下文条也可切换为优先显示已用百分比（告警色始终按真实余量提醒）。
- **脚本输出卡片支持 Markdown 表格**：聊天区内嵌宽屏卡片现可正常排版对齐表格，内置仓库数据日报脚本同步升级为双表展示。
- **macOS / Linux 一键安装脚本 `install.sh`**：零依赖自动下载校验插件包并无损保留个人配置与自定义脚本，支持 `--status`、`--uninstall` 与离线安装。

#### 优化与调整

- **编排器译名回调与图标更新**：将「协作模式」回调为更贴合原意的「编排 / 编排模式 / 编排器」，并重绘快捷开关图标。
- **精简跨平台发布链路**：移除已停发的 macOS DMG 构建任务，缩短构建耗时并降低维护负担。

#### 问题修复

- **修复预览面板打开 PDF 卡死与误翻（[#8](https://github.com/eosglyph/agy-claude-studio/issues/8)）**：4 页 PDF 渲染耗时从 `39.58s` 降至 `0.77s`，且不再误翻 PDF 正文。
- **修复窗口待机高 CPU / GPU 占用（[#8](https://github.com/eosglyph/agy-claude-studio/issues/8)）**：窗口隐藏时自动暂停小螃蟹动画与后台轮询，待机 GPU 占用从 ~`82%` 降至 `0~1%`；隔离非宿主页面与无关 iframe，避免样式污染和卡顿。
- **修正设置页更新按钮图标**：统一「检查更新」与「一键更新」按钮图标，消除图标错位。

---

### What's New in v2.3.1

`v2.3.1` focuses on resolving PDF preview freezes and high idle GPU usage ([#8](https://github.com/eosglyph/agy-claude-studio/issues/8)), adding Remaining / Used percentage switching to usage indicators ([#6](https://github.com/eosglyph/agy-claude-studio/issues/6)), and introducing a zero-dependency `install.sh` one-liner for macOS and Linux.

#### New Features

- **Remaining / Used % Switching ([#6](https://github.com/eosglyph/agy-claude-studio/issues/6))**: Switch the bottom-right ring across 4 modes (Context Left / Used, Quota Left / Used) and toggle the top context bar to prioritize used percentage, while severity colors always track real remaining headroom.
- **Markdown Tables in Script Output Cards**: Wide in-chat script output cards now render formatted Markdown tables cleanly.
- **macOS / Linux One-Line Installer (`install.sh`)**: Zero-dependency script that downloads, verifies checksums, preserves personal data, and supports `--status`, `--uninstall`, and offline `--zip`.

#### Improvements

- **Orchestrator Wording & Icon**: Reverted the Chinese Orchestrator label to `编排 / 编排模式 / 编排器` and refreshed its toggle icon.
- **Leaner Release Pipeline**: Removed the retired macOS DMG build chain to keep CI and releases fast.

#### Bug Fixes

- **Fix PDF Preview Freeze & Text-Layer Mistranslation ([#8](https://github.com/eosglyph/agy-claude-studio/issues/8))**: Cuts 4-page PDF render time from `39.58s` to `0.77s` and prevents accidental translation of PDF text layers.
- **Fix High Idle CPU / GPU Usage ([#8](https://github.com/eosglyph/agy-claude-studio/issues/8))**: Automatically pauses pixel crab animations and background polling when the window is hidden (idle GPU drops from ~`82%` to `0–1%`), and skips non-host frames and unrelated iframes to avoid style recalculation overhead.
- **Fix Update Button Icons**: Aligned **Check for Updates** and **One-Click Update** icons in Settings.

**Full Changelog**: https://github.com/eosglyph/agy-claude-studio/compare/v2.3.0...v2.3.1

---

## [v2.3.0] - 2026-11-28

> [中文](#v230-更新亮点) · [English](#whats-new-in-v230)

### v2.3.0 更新亮点

`v2.3.0` 推出独立三栏常驻 Claude Studio 侧栏与对话顶栏插件钉住，升级 5 套显式浅 / 深色配色，新增 Claude 风格环境分支菜单与 `/btw` 旁支提问追踪，并完成 Antigravity `v2.36.0` 本地化与多项稳定性加固。

#### 新功能

- **独立三栏常驻侧栏与顶栏插件钉住**：可将 Claude Studio 固定为最右侧独立第三栏，与浏览器、文件预览、终端共存不遮挡；全屏看图时自动让位、收起后留单枚 `✦` 按钮，并支持在「插件」菜单将任意侧栏插件一键钉到顶栏。
- **5 套显式浅色与深色配色**：提供 Claude 浅 / 深、Obsidian 浅 / 深与跟随宿主 5 套选择，完整覆盖代码块、图表、滑块与控制室，不再受宿主明暗限制。
- **环境分支菜单与 `/btw` 旁支提问追踪**：新增 Claude 风格 Git 分支 / Worktree 切换菜单；控制室「对话」页完整追踪 `/btw` 旁支提问，`/compact` 新增「继续压缩」预设并支持与 `/btw` 无感互换。
- **技能翻译胶囊与测试版更新通道**：为技能页新增按需「翻译说明」胶囊；设置页新增「接受测试版本推送」开关，支持提前体验测试版。

#### 优化与调整

- **Antigravity `v2.36.0` 本地化与按需语言包**：补全 4 语种新词条并防止旧云端包回退覆盖；繁体中文改为按需下载以缩减基础包体积。
- **模型胶囊与原生控件隔离**：`✦` 与模型名合为统一胶囊、思考强度独立等高；支持关闭自定义滑块保留原生思考控件，关闭输入框美化时完整隔离原生布局。
- **暖白 Windows 安装器与体验精修**：Windows 安装器升级为暖白界面并持久化快捷方式图标；Gemini 娘加载动效升级为 12 刻度光环；更新日志脚本支持自动中文翻译；升级时自动清理早期残留旧文件。
- **Windows 非 TUN 代理兼容（[#3](https://github.com/eosglyph/agy-claude-studio/issues/3) / [#4](https://github.com/eosglyph/agy-claude-studio/pull/4)）**：带调试端口重启 Antigravity 时自动保留进程级代理环境变量并补充排查文档，避免非 TUN 代理环境下重启断网或白屏（感谢 `@fexpopopoi`）。

#### 问题修复

- **多会话与宿主隔离修复**：隔离 CLI 宿主防止误注入；修复多会话桥接串扰、辅助栏关闭误判以及词库同步状态显示异常。

---

### What's New in v2.3.0

`v2.3.0` introduces an independent persistent 3-column Studio dock with titlebar plugin pinning, 5 explicit light and dark palettes, Claude-style Environment menus, full `/btw` side-question tracking, and Antigravity `v2.36.0` localization.

#### New Features

- **Persistent 3-Column Studio Dock & Titlebar Plugin Pinning**: Dock Claude Studio as an independent far-right pane alongside the browser, preview, or terminal with zero-frame auto-yield during full-screen previews, a compact `✦` toggle when collapsed, and one-click pinning for any sidecar plugin.
- **5 Explicit Light & Dark Palettes**: Choose from Claude Light/Dark, Obsidian Light/Dark, or Host Default across syntax highlighting, charts, sliders, overlays, and the Studio panel.
- **Environment Branch Menus & `/btw` Tracking**: Switch Git branches and worktrees from a Claude-style Environment menu; track `/btw` side questions in the Chat tab and swap `/compact` ↔ `/btw` seamlessly with a new Continue preset.
- **On-Demand Skills Translation & Beta Channel**: Added a "Translate Descriptions" pill for Skills settings and an opt-in pre-release channel toggle in Settings.

#### Improvements

- **Antigravity `v2.36.0` Localization & Lighter Base Pack**: Completed 4-language coverage with stale cloud pack protection and moved Traditional Chinese to on-demand download.
- **Unified Model Pill & Native Isolation**: Grouped `✦` with the model selector, separated the effort pill, added an option to keep native effort controls, and cleanly isolated native composer layout when restyling is off.
- **Warm Ivory Windows Installer & Polish**: Refreshed the Windows installer in warm ivory with persistent icons, upgraded the Gemini-chan loader to a 12-tick ring, added auto-translation to the changelog script, and automated legacy file cleanup on upgrade.
- **Windows Non-TUN Proxy Compatibility ([#3](https://github.com/eosglyph/agy-claude-studio/issues/3) / [#4](https://github.com/eosglyph/agy-claude-studio/pull/4))**: Preserves process-level proxy environment variables across Windows Antigravity relaunches and adds troubleshooting docs (thanks `@fexpopopoi`).

#### Bug Fixes

- **Session & Host Isolation**: Isolated CLI hosts from desktop injection and fixed multi-conversation bridge bleed, aux-pane close detection, and locale sync status states.

**Full Changelog**: https://github.com/eosglyph/agy-claude-studio/compare/v2.2.3...v2.3.0

---

## [v2.2.3] - 2026-11-26

> [中文](#v223-更新亮点) · [English](#whats-new-in-v223)

### v2.2.3 更新亮点

`v2.2.3` 全面收敛为 Antigravity 原生插件架构：推出全新 Windows 一键原生安装器，补齐 Antigravity `v2.35.2` 本地化并支持粤语 / 日语按需下载，新增 Gemini 娘加载动效与聊天区宽屏脚本输出卡片，并完成一轮热路径性能优化。

> `v2.2.2` 被猫猫吃掉了

#### 新功能

- **Windows 一键原生安装器与通用插件包**：新版 `.exe` 直接部署并启用原生插件、自动定位自定义盘符安装路径，无损清理早期独立守护进程；同步提供跨平台 `plugin.zip`。
- **Gemini 娘加载动效**：设置页新增开关，可将开屏与面板加载转圈替换为 Gemini 娘与头顶刻度环，随时一键还原。
- **聊天区内嵌宽屏脚本输出**：工具页运行本地脚本后，完整 Markdown 结果以可收起宽屏卡片展示在输入框上方，不占对话上下文。
- **粤语 / 日语云端按需语言包**：粤语和日语改为在设置页按需下载、校验与更新，原地升级自动保留，进一步精简基础包体积。

#### 优化与调整

- **Antigravity `v2.35.2` 本地化补齐**：补全蜂群侧栏与新版界面文案；插件市场翻译遇限流时自动切换备用通道。
- **渲染与轮询减负**：消除输入框草稿与回合徽标重复计算，未聚焦时不执行光标测量，侧边栏表单未变化时不再打断编辑。
- **窄栏排版更紧凑**：重排控制室顶栏与三栏切换条，在窄栏宽度下保持单行清爽显示。

#### 问题修复

- **异步会话防串写**：切换回首页或新对话时自动丢弃迟到的旧会话统计，避免覆盖当前界面。
- **Windows 文件右键与统计修复**：修复聊天文件右键图标偏大与资源管理器定位偶发窗口闪烁问题，修正顶栏窗口数量统计。

---

### What's New in v2.2.3

`v2.2.3` unifies distribution around the native Antigravity plugin architecture with a new 1-click Windows installer, Antigravity `v2.35.2` localization with on-demand language packs, the Gemini-chan loader, wide in-chat script output cards, and targeted performance optimizations.

> `v2.2.2` was eaten by the cat

#### New Features

- **Native Windows 1-Click Installer & Universal ZIP**: Automatically deploys and enables the native plugin, locates custom install drives, cleans up legacy standalone watchers while preserving personal data, and ships alongside a cross-platform `plugin.zip`.
- **Gemini-chan Loading Spinner**: Optional toggle in Settings to replace splash and panel spinners with Gemini-chan and a tick ring.
- **Wide In-Chat Script Output Cards**: Displays full Markdown output from local scripts in a collapsible card above the composer without polluting conversation context.
- **On-Demand Cantonese & Japanese Packs**: Download, verify, update, or reset Cantonese and Japanese packs on demand while keeping the base package compact.

#### Improvements

- **Antigravity `v2.35.2` Localization**: Completed Swarm sidebar and UI coverage with automatic fallback when marketplace translation is rate-limited.
- **Lower Rendering & Polling Overhead**: Deduplicated draft and turn-badge scans, skipped smooth-caret measurements on unfocused editors, and avoided redundant sidecar form rebuilds.
- **Compact Narrow-Pane Header**: Tightened the Studio sidecar header and tab bar to stay clean on a single row.

#### Bug Fixes

- **Stale Async Session Guard**: Discards late stats responses after navigating back to Home or starting a new conversation.
- **Windows Context Menu & Counter Fixes**: Fixed oversized file context-menu icons, Windows file-reveal flicker, and the header window count.

**Full Changelog**: https://github.com/eosglyph/agy-claude-studio/compare/v2.2.1...v2.2.3

---

## [v2.2.1] - 2026-11-26

> [中文](#v221-更新亮点) · [English](#whats-new-in-v221)

### v2.2.1 更新亮点

`v2.2.1` 聚焦本地安全加固与日常交互：新增聊天文件链接右键菜单，支持停用插件后自动停注并还原窗口，并全面收紧侧边栏通信、推送凭据、本地脚本与文件操作的权限边界。

#### 新功能

- **聊天文件链接右键菜单**：右击对话中的本地文件链接或提及胶囊，可直接「打开文件」「在文件夹中显示」或「复制完整路径」（设置页可随时开关）。
- **停用插件自动停注与还原**：在插件管理中关闭 Claude Studio 后立即停止注入并无损还原已打开窗口，重启不再重复注入。

#### 优化与调整

- **本地安全边界加固**：为侧边栏通信加上令牌鉴权、手机推送密钥脱敏与严格权限写入；收紧本地脚本运行隔离与超时终止，统一三端文件打开规则（可执行文件仅允许定位或复制路径），原地升级增加个人数据保护与失败回滚。
- **本地化补齐**：补充 `/btw` 等新增界面提示的 5 语言翻译，并在文档中补充旧版守护进程迁移指引。

---

### What's New in v2.2.1

`v2.2.1` focuses on local security hardening and everyday ergonomics, adding a chat file-link context menu, automatic teardown when the plugin is disabled, and stricter boundaries across sidecar messaging, notifications, scripts, and file actions.

#### New Features

- **Chat File-Link Context Menu**: Right-click local file links or mention pills in chat to open files, reveal in folder, or copy full paths (toggleable in Settings).
- **Auto-Teardown on Plugin Disable**: Disabling Claude Studio immediately stops injection, restores open windows cleanly, and stays inactive across restarts until re-enabled.

#### Improvements

- **Local Security Hardening**: Added token auth for sidecar messaging, masked push credentials with stricter file permissions, isolated local script execution with process-tree timeouts, restricted direct file-open to safe document/media types, and added data checks with rollback for in-place upgrades.
- **Localization**: Added 5-language translations for `/btw` and new UI prompts.

**Full Changelog**: https://github.com/eosglyph/agy-claude-studio/compare/v2.2.0...v2.2.1

---

## [v2.2.0] - 2026-11-25

> [中文](#v220-更新亮点) · [English](#whats-new-in-v220)

### v2.2.0 更新亮点

`v2.2.0` 全新重构右侧三栏控制室，补齐 8 渠道手机推送提醒、本地脚本工具箱与 4 项原生技能，并完成 Antigravity `v2.35.x` 全面适配。

#### 新功能

- **三栏控制室全新改版（`对话 | 工具 | 设置`）**：新增「对话」实时状态页，一屏查看工作区、Git 分支、连接器、上下文明细及任务 / 子代理 / 蜂群实时进展；顶栏支持一键原地升级。
- **8 渠道手机推送提醒**：任务结束后自动推送（不占对话额度），支持 Server酱（含 28KB 完整 Markdown 回复）、Bark、ntfy、飞书、钉钉、企业微信、Telegram 与自定义 Webhook，可按耗时门槛与子代理状态过滤。
- **本地脚本工具箱与 4 项内置技能**：「工具」页支持登记并一键运行本机 Node / Python / Shell 脚本（内置 Antigravity 更新日志抓取脚本）；内置 `studio-setup`、`studio-doctor`、`studio-notify` 与 `studio-translation-protect` 4 项引导技能。
- **编排开关、`/compact` 预设与周期表同步**：模型选择器旁新增快捷开关并在运行期间防误触锁定；`/compact` 内置 4 套压缩预设；元素周期表可直接从 AI Studio 同步最新模型与配色。
- **插件市场按需翻译与免翻译保护**：插件市场顶部新增按需翻译胶囊；支持遵循通用免翻译标记与云端第三方插件保护名单，避免误翻其他插件。

#### 优化与调整

- **Antigravity `v2.35.x` 适配**：补齐 100+ 条新版词条，支持 React 拆分文本节点翻译。
- **视觉与默认体验精修**：三页切换为极简扁平样式与线性图标，常驻侧栏支持三选一并自动迁移旧配置，精简冗余用量选项并优化开箱默认配置。

---

### What's New in v2.2.0

`v2.2.0` redesigns the right-hand Claude Studio panel into a 3-tab control room and introduces 8-channel mobile push notifications, a local script runner, 4 built-in skills, and full Antigravity `v2.35.x` localization.

#### New Features

- **Redesigned 3-Tab Studio Panel (`Chat | Tools | Settings`)**: Added a live Chat status tab showing workspace, Git branch, connectors, context breakdown, and live task/subagent/swarm progress, plus 1-click in-place upgrades in the header.
- **8-Channel Mobile Push Alerts**: Sends automatic completion alerts via ServerChan (with up to 28KB full Markdown replies), Bark, ntfy, Feishu, DingTalk, WeCom, Telegram, and custom Webhooks with duration and subagent filters.
- **Local Script Runner & 4 Built-in Skills**: Run local Node / Python / Shell scripts from the Tools tab (including a built-in Antigravity changelog fetcher), accompanied by `studio-setup`, `studio-doctor`, `studio-notify`, and `studio-translation-protect`.
- **Orchestrator Toggle, `/compact` Presets & Periodic Sync**: Added a quick Orchestrator toggle with run-time lock protection, 4 `/compact` instruction presets, and direct AI Studio sync for the periodic model picker.
- **Marketplace Translation & Opt-Out Protocol**: Added an on-demand translate pill for the plugin marketplace and cloud-synced third-party translation protection rules.

#### Improvements

- **Antigravity `v2.35.x` Localization**: Added 100+ new strings and support for React split text nodes.
- **Flat Visual Polish & Defaults**: Unified all three tabs in a clean flat aesthetic, expanded right-pane pinning options with automatic migration, and streamlined out-of-the-box defaults.

**Full Changelog**: https://github.com/eosglyph/agy-claude-studio/compare/v2.1.0...v2.2.0

---

## [v2.1.0] - 2026-11-22

> [中文](#v210-更新亮点) · [English](#whats-new-in-v210)

### v2.1.0 更新亮点

**Claude Studio（`eosglyph/agy-claude-studio`）**首个正式版本，基于上游 `0DNANCY/agy-claude-style v2.1.0` 独立演进，正式接入原生插件托管并带来控制面板、元素周期表选模与 60fps 思考强度滑块。

#### 新功能

- **原生插件托管与右侧「Claude Studio」面板**：接入 Antigravity 原生插件体系随宿主启停、不留后台孤儿进程，首次启用自动迁移旧版配置；右侧面板支持主题、动效、语言等所有选项实时生效。
- **Gemini 4 元素周期表模型选择器**：提供卡片式模型快选、分类筛选、即时搜索与思考档位切换，并支持生成 AI Studio 模型同步提示词。
- **独立毛玻璃开关与 60fps 思考强度滑块**：新增毛玻璃效果独立开关；重写 Codex 星云与 Claude 点阵两套 60fps 滑块并兼容 Antigravity `v2.33.1`。

#### 优化与调整

- **搭档插件协同与上游特性整合**：支持与 `antigravity-usage-monitor` 协同与免打扰翻译保护，整合上游 Swarm 蜂群侧栏 5 语言本地化与长对话轮次统计修复。

---

### What's New in v2.1.0

The inaugural release of **Claude Studio (`eosglyph/agy-claude-studio`)**, evolving independently from upstream `0DNANCY/agy-claude-style v2.1.0` with native plugin hosting, a live control panel, a periodic model picker, and 60fps effort sliders.

#### New Features

- **Native Plugin Hosting & Claude Studio Panel**: Runs natively with the Antigravity host lifecycle (no orphan watchers), auto-migrates legacy configs, and provides a live right-hand settings panel.
- **Gemini 4 Periodic Model Picker**: Card-based model selector with category filters, instant search, effort switching, and AI Studio sync prompt generation.
- **Glassmorphism Toggle & 60fps Effort Sliders**: Added an independent glass effect toggle and rebuilt 60fps Codex Nebula and Claude Dot-Matrix sliders for Antigravity `v2.33.1`.

#### Improvements

- **Partner Plugin Harmony & Upstream `v2.1.0` Merge**: Coordinated cleanly with `antigravity-usage-monitor` and integrated upstream Swarm 5-language localization and long-chat turn-badge fixes.

**Full Changelog**: https://github.com/eosglyph/agy-claude-studio/commits/v2.1.0

---

## [v2.1.0 (Upstream)] - 2026-11-22

`v2.1.0` 新增 **Swarm 蜂群侧栏（`/swarm` 面板）与 Plan / Orchestrator 模式完整 5 语言本地化**（#15），并修复了长对话虚拟列表及模型思考阶段输出下方轮次 HUD（`#T` 徽章）可能出现历史或残缺虚假信息的问题。

### 🌐 语言支持增强（Swarm UI 侧栏 & Plan / Orchestrator 模式，#15）
- **Swarm 蜂群侧栏（`/swarm` 面板）完整 5 语言本地化**：
  - Node（`cdp.js`）、Windows C#（`CdpClient.cs`）与 macOS Swift（`CdpClient.swift`）三端 CDP 目标过滤统一支持 `plugin://swarm--` 侧栏 OOPIF `iframe` 目标，并自动随主窗口语言切换通过轻量 `refreshConfig` 实时同步。
  - 新增 `sidecar-core.js` 侧栏精简运行时：在 `plugin:` 协议上下文下跳过主窗口 `style.css` 与 UI 增强，仅挂载可逆 DOM 翻译器，精准保护帖子正文、成员句柄、任务描述与叙述者视图，同时放行 `<select><option>` 筛选选项翻译，卸载时无损还原。
- **Plan / Orchestrator / Coordinator / Plugins 词典补齐**：
  - 扩充 `i18n-locales.js` 约 180+ 条 5 语言静态词条与 25 条动态正则规则，覆盖 Swarm 面板（Overview / Board / Members / Graph / Raw / Hive / Replay / GIF 导出）及主窗口新版 Orchestrator 模型设置、Coordinator/Subagent 控件、Pause/Resume 提示与插件管理界面。

### 🐛 Token HUD 轮次徽章（`#T`）精准对齐与思考态防串位修复
- **消除长对话思考阶段 `#T` 徽章盗用历史轮次问题**：
  - 修复在长对话虚拟列表仅挂载最近若干轮次（如 `#T12`～`#T20`）时，新提问处于“工作中 / 思考中”阶段因 `matchTurnByFiber` 返回 `null` 而掉入 `remainingTurns` 尾部回退队列、导致 `#T20` 下方的思考中节点错误挂载未渲染历史轮次（如 `#T11`）的问题。
  - 对缺失 Fiber 定位器的降级匹配施加严格的 DOM 先后单调性约束，并禁止自身已携带 Fiber 索引/时间戳的新轮次节点进入降级回退队列。
- **禁止进行中（思考中 / 流式生成中 / 工具执行中）轮次提前挂载残缺 HUD**：
  - 在 `usage-core.js` 中为仍包含 `status === 1` / `status === 2` 步骤或正在等待工具调用后模型响应的轮次标记 `inProgress: true`；在 `ui-runtime.js` 的 `extractFiberTurnContainer` 与多响应合并 `mergeFiberInfo` 中追踪 `hasRunningStep` / `isEmptySteps`（同时覆盖主会话与子智能体面板），确保模型思考期间下方不出现半成品或虚假 HUD，待生成完成后立即挂载完整 `#T` 统计。
- **防御发送瞬间缓存窗口期抢占与 0-Token 启动占位**：
  - 防止刚按下发送键、轨迹轮询尚未闭合上一轮 `nextUserStepIdx`（仍为 `Infinity`）的瞬间，新插入的 DOM 轮次节点覆盖抢占上一轮的 `#T` 徽章。
  - 过滤 `generatorMetadata` 启动期仅有 `chatStartMetadata` 尚无 `usage` token 的占位条目进入 `callList`（同时保留其实时上下文窗口占用更新）。

### 🧪 自动化测试扩充
- 全平台自动化测试扩展至 **90 项**（新增 Swarm 侧栏翻译器与 OOPIF 目标发现测试、20 轮虚拟列表 + 第 21 轮思考中四阶段防串位回归测试及未完成调用过滤测试）。

**Full Changelog**: https://github.com/0DNANCY/agy-claude-style/compare/v2.0.0...v2.1.0

---

## [v2.0.0] - 2026-11-21

`v2.0.0` 为重大架构与体验升级版本：正式引入 **「启动器托管模式（随宿主生灭、零后台常驻）」**（#4、#14），并全面整合 **PR #13**（@zhyan0603 / ZihanYAN）在守护进程安全加固、轻量配置热更新与 Token HUD 方面的深度优化。

### 🚀 启动器托管模式与双模式切换（#4、#14）
- **三端统一无窗启动器（`--launch` / `--managed`）**：
  - Windows `agy-claude-style-watcher.exe` 与 macOS `agy-claude-style-watcher` 新增 `--launch`、`--relaunch`、`--replace`、`--startup-grace <sec>`（默认 `90` 秒），Node 端 `inject.js` 同步新增 `--managed` 一键组合参数与 `npm run managed`。
  - 启动时优先复用并激活已有 CDP 窗口；未运行或未开启 CDP 时按参数/配置以 `--remote-debugging-port=0` 启动或温和重启，随后直接进入 `--exit-on-host-close` 监听并在宿主关闭后自动退出。
  - 新增重复实例去重（托管启动不重复驻留）与 **90 秒启动宽限保护**：若在首个窗口附着前宿主启动失败或中途关闭，watcher 会在宽限期后自动退出并清理 `.watch.pid`，避免孤儿进程挂起；普通 `--watch` 守护模式即使配置了 `exitOnHostClose: true` 也不会误触发宽限退出。
- **Windows 与 macOS 独立安装器双模式改造**：
  - 安装器 GUI 与 CLI 均默认推荐 **托管启动模式（免后台常驻）**，同时完整保留 **常驻守护模式（开机自启）**，支持 `--mode=managed|daemon`、`--managed`、`--daemon`、`--desktop-shortcut` / `--no-desktop-shortcut`（Windows）、`--app-launcher` / `--no-app-launcher`（macOS），并兼容 `--no-autostart`。
  - 托管模式下平时 **0 后台进程常驻**：不写入 Windows Startup / macOS `LaunchAgent`；仅当安装时检测到 Antigravity 已开启 CDP 会话才拉起一次性 `--exit-on-host-close` 监听接管当前会话。
  - 升级自动保留已有 `config.json` 并通过 `.install-mode` 记录当前模式；从常驻模式切换至托管模式时，主动删除旧版 Startup 快捷方式 / `LaunchAgent` plist 并停止原常驻进程；卸载时一并清理所有启动入口。
  - 统一启动入口：Windows 安装目录、开始菜单及桌面生成 `Antigravity (AGY Claude Style).lnk`（指向无黑框 watcher `--launch --relaunch --exit-on-host-close`）；macOS 生成 `Antigravity (AGY Claude Style).app` 与 `launch-antigravity.command`。
- **脚本模式升级**：
  - `launch.bat` 与 `launch.sh` 默认以托管模式启动并在关闭宿主后自动退出，传入 `--daemon` 可切回常驻守护模式；`watch-hidden.vbs` 支持命令行参数透传（无参保持默认 `--watch --replace`）。
- **零侵入安全原则**：全程不改动 Antigravity 原版安装目录，不使用 DLL 劫持或 IFEO 映像劫持，避免安全软件误报并保持 Windows / macOS / Linux 跨平台统一。

### 🛡️ 守护进程安全加固与轻量配置热更新（整合自 #13，致谢 @zhyan0603）
- **Fail-Closed PID 归属校验**：
  - 在 `cdp.js`、`inject.js`、`remove.js` 与 Windows C# / macOS Swift 安装器及守护进程中引入严格进程归属判定，综合校验可执行文件路径、命令行参数、`--dir` 及 macOS `/private/(var|tmp|etc)` 软链路径（支持 `--watch` 与 `--managed`）。
  - 仅终止确认属于目标安装目录的守护进程；遇到失效或属于其他程序的 PID 仅清理锁文件而不误杀；进程信息无法确认时执行 **Fail-Closed 拒绝策略**，既不发信号也不覆盖 `.watch.pid`。
  - `watch.sh` 与 `launch.sh` 统一改用 `$PWD/inject.js` 绝对路径启动，消除相对路径判重盲区；Windows 卸载自删除改用编码 PowerShell `-LiteralPath` 安全处理特殊路径字符。
- **`<2KB` 轻量配置热更新与三方配置合并**：
  - 将页面注入脚本拆分为不可变完整运行时（`bootstrapScriptId`）与独立短配置脚本（`configScriptId`）。仅编辑 `config.json` 或在面板切换设置时，仅下发 `<2KB` 配置脚本并触发 `window.__agClaudeStyle.refreshConfig()`，避免重复传输整包运行时与样式表；新开窗口、页面重载及轻量刷新回退时均保持最新配置生效。
  - 共享 `CONFIG_VALIDATORS` 单一校验源并消除重复校验表；`config.json` 改用临时文件原子替换写入（替换失败保留原文件）；前端 `loadSettings` 对前后配置快照与 `localStorage` 执行 **3-way 合并**，保留本地 UI 偏好不被外部非相关变更覆盖；对齐三端 `autoRelaunchWithCdp` 缺省值为 `true`，Windows `MiniJson.cs` 补齐 `\u2028`/`\u2029` 转义。

### 📊 Token HUD 增强与运行时性能优化（整合自 #13）
- **低上下文预警与精准 `/compact`**：上下文剩余 `<= 20%`（琥珀色预警）及 `<= 10%`（红色紧急）时，状态环、顶部 HUD `/compact` 按钮与详情浮窗同步展示提醒并支持点击一键填充 `/compact`；多会话视图下优先向当前卡片关联输入框填入指令。
- **配额联动与剪贴板反馈**：开启底部 HUD（`hudBottomBar`）时，即使圆环处于 `context` 模式也会同步拉取模型配额；点击复制遥测报告在剪贴板拒绝或失败时显示明确 `✕ 失败` 状态反馈。
- **绘制与缓存优化**：草稿输入时的弹层数据刷新通过 `requestAnimationFrame` 合并并优先局部更新数字节点；过滤非输入区的 `.monaco-editor` 与 `.xterm` 高频 DOM 变更；为主会话与子代理轨迹缓存增加 LRU 淘汰；首页字符波纹静止时跳过冗余计算并在零尺寸容器下安全创建与卸载绘制资源。

### 🧪 自动化测试扩充
- 全平台自动化测试扩展至 **84 项**（覆盖托管启动、90s 启动宽限、重复实例去重、Windows/macOS 双模式切换与卸载 E2E、fail-closed PID 归属保护、原子配置替换、`<2KB` 轻量热更新、低上下文预警及零尺寸波纹卸载）。

**Full Changelog**: https://github.com/0DNANCY/agy-claude-style/compare/v1.3.0...v2.0.0

---

## [v1.3.0] - 2026-11-20

- **Remote（Cloud）模式 Token HUD 与用量遥测支持（#11）**：接入 `AgentState` 流式遥测与状态订阅，解决 Remote 会话下 HUD、状态条、内联统计与 `#T` 轮次徽章缺失的问题，并支持带有 `v1/default/jetski_remote_agents_3p/...` 前缀的 `cascadeId` 与更准确的模型上下文上限/速度统计。
- **CI / Release 工作流优化与产物命名统一（#12）**：引入共享工作流 `.github/workflows/_build-and-test.yml`，统一输出 `AGY-Claude-Style-v<version>-Windows-x64.exe`、`AGY-Claude-Style-v<version>-macOS-universal.dmg` 与 `SHA256SUMS.txt`。

**Full Changelog**: https://github.com/0DNANCY/agy-claude-style/compare/v1.1.1...v1.3.0

---

## [v1.1.1] - 2026-11-20

- 修复 PR #8 复查反馈的问题（#9、#10）：加固 CDP 自动重启接管前对原生可执行路径的校验，修复流式回复阶段 `#T` 徽章跳位与用量统计双倍计数，并降低全局 DOM 监听开销。

**Full Changelog**: https://github.com/0DNANCY/agy-claude-style/compare/v1.1.0...v1.1.1

---

## [v1.1.0] - 2026-11-20

- 适配 **Antigravity 2.33.0+** 默认关闭 CDP 调试端口的变更（#2、#3、#5、#6、#7、#8）：新增 `--launch` / `--relaunch`、默认启用 `autoRelaunchWithCdp`、Windows 开始菜单启动快捷方式与 macOS `launch-antigravity.command`，修复 Token HUD 实时刷新、对话轮次统计与侧边栏样式。

**Full Changelog**: https://github.com/0DNANCY/agy-claude-style/compare/v1.0.0...v1.1.0

---

## [v1.0.0] - 2026-11-15

- 首个公开版本（#1）：基于 CDP 的 Antigravity 无损实时样式注入、Studio 首页与字符波纹场、Token HUD、5 语言翻译、像素螃蟹 `Clawd`、思考强度滑块，以及 Windows（C#）与 macOS（Swift Universal）独立免 Node.js 安装器。
