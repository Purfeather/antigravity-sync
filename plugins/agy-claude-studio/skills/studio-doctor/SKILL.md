---
name: studio-doctor
description: >-
  Claude Studio 一键诊断、自愈与自然语言调参助手。当用户遇到「主题/汉化没生效」「Antigravity 更新后样式消失」「找不到调试端口」「侧边栏异常」「检查更新/同步词库超时」「Windows 免 TUN / 非 TUN 代理配置与重启白屏」「关闭插件后重启仍注入 / 旧版守护迁移」，或想直接用自然语言切换配色/定制 /compact 预设时触发。
---

# Claude Studio 一键诊断与自愈助手 (`studio-doctor`)

快速排查并修复 `Claude Studio`（`agy-claude-studio`）的注入、CDP 调试端口、配置文件、网络代理或侧边栏异常，同时支持用自然语言快速修改主题、效率开关或 `/compact` 预设文案。

## 场景 A：故障诊断与一键修复

按顺序执行只读排查，定位真正病因后再动手修复：

1. **检查安装与配置完整性**：
   - 确认插件目录（`~/.gemini/config/plugins/agy-claude-studio`）关键文件齐全（`plugin.json`、`src/cdp.js`、`src/inject.js`、`src/ui-runtime.js`、`src/style.css`、`src/i18n-core.js`、`src/i18n-locales.js`、`sidecars/studio/main.mjs`）。
   - 检查 `~/.gemini/antigravity/plugin_data/agy-claude-studio/config.json` 是否为合法 JSON，必要时用 `src/cdp.js` 的 `sanitizeConfig` 检查字段合法性（切勿丢失用户配置）。
2. **检查 CDP 调试端口与进程状态**：
   - 运行插件目录下的 `node src/inject.js`（最直接、安全的一键探活与热重注入）。
   - 如果输出提示 **未找到调试端口 / Antigravity 未带 `--remote-debugging-port` 启动**：
     - 清晰向用户解释：Antigravity 需要通过带调试端口的快捷方式启动（或通过 Claude Studio 侧边栏点击「带调试端口重启」）；
     - 绝不擅自强杀正在运行的 Antigravity 主进程，先征得用户同意或引导其点击侧边栏按钮重启。
3. **检查独立守护残留与旧版迁移（特别是「关闭插件重启仍注入」）**：
   - 只读检查是否存在旧版独立守护进程（如 Windows 下的 `agy-claude-style-watcher.exe`、`%LOCALAPPDATA%\agy-claude-style`，或非本插件目录的旧版 `agy-claude-studio-watcher.exe`）。
   - 若用户反馈「在插件管理中禁用 Claude Studio 后重启依然被注入」，先排查是否来自旧版目录进程或未升级至 `v2.2.1+` 的独立安装版；**仅更新插件源码或安装到新目录不会替换旧目录中运行的旧进程**，向用户说明后在确认前提下引导运行旧版卸载入口关闭自启并停止旧进程。
4. **检查侧边栏（Studio Sidecar）同步问题**：
   - 若用户反馈「改了新开关没保存 / 看不到新功能」，提示可能是 Antigravity 更新插件文件后 sidecar 进程尚未重启，引导用户在插件管理中重载 `Claude Studio` 或重启一次 Antigravity 即可。
5. **检查 Windows 免 TUN / 非 TUN 进程级代理环境（遇到免 TUN 配置需求、检查更新/词库/元素周期表同步超时或重启后白屏时）**：
   - 只读检查当前进程与 Windows 用户/系统环境变量中的 `HTTP_PROXY`、`HTTPS_PROXY`、`ALL_PROXY`、`NO_PROXY`、`NODE_USE_ENV_PROXY`（注意若值含认证信息须打码，切勿明文输出密码）。
   - 向用户清晰说明底层原因：在 Windows 下若仅开启系统代理、未开启 TUN 模式，Antigravity 的 Go 内核（`language_server.exe`）和侧栏的 Node.js 22+ `fetch` 默认不读取 Windows 系统代理。
   - 给出两条干净方案供用户选择：
     1. **最省心**：在代理客户端中开启 **TUN 模式**；
     2. **坚持不开 TUN**：通过本地代理启动脚本（支持 `%*` 透传 `--remote-debugging-port=0`）或 Windows 用户环境变量为 Antigravity 进程树配置（以本地端口 `127.0.0.1:7890` 为例）：
        - `HTTP_PROXY=http://127.0.0.1:7890` 与 `HTTPS_PROXY=http://127.0.0.1:7890`（如需 SOCKS5 可加 `ALL_PROXY`）
        - `NODE_USE_ENV_PROXY=1`（确保侧栏检查更新、词库更新与元素周期表同步正常联网）
        - `NO_PROXY=localhost,127.0.0.1,::1`（确保本地 CDP 端口与 `language_server` 回环通信保持直连）
     - 同步告知用户：从右侧 Claude Studio 面板触发重启时，插件已支持自动安全透传这 5 项白名单代理环境变量，重启后不会丢失代理。
6. **验证并简明汇报**：给出「问题原因 + 已执行动作 + 当前状态」三行清晰结论。

## 场景 B：自然语言快捷改配置

当用户说类似「换成黑曜石深色主题」「关掉顶栏插件钉选」「把 `/compact` 预设改成保留接口文档和报错堆栈」「关掉像素螃蟹」时：
1. 对照插件目录 `src/cdp.js` 中的 `DEFAULT_CONFIG` 与 `CONFIG_VALIDATORS` 确认合法键名与取值（如 `palette` 取 `claude` / `claude-dark` / `obsidian` / `obsidian-dark` / `host`、`glassEffect`、`language`、`pluginPageTranslate`、`fileLinkContextMenu`、`pinRightPane` 取 `studio` / `off`、`toolbarPluginPin`、`composerRestyle`、`effortSliderStyle` 取 `chatgpt` / `claude` / `off`、`orchestratorSwitch`、`periodicSelector`、`compactPreset`、`compactCustomText`、`mascot`、`geminiLoader`、`smoothCaret`、`homeRipple`、`usageStatsEnabled`、`receivePrerelease` 等）。
2. 通过 `src/cdp.js` 的 `updateConfigSetting` 安全写入 `config.json`。
3. 运行 `node src/inject.js` 立即热生效，并告知用户已生效（随时可撤销）。
