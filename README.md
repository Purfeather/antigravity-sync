# Antigravity 插件与配置同步仓库

本仓库用于在不同设备间同步 **Google Antigravity（反重力客户端）** 的本地插件与配置文件。

---

## 一、包含内容

### 1. 插件清单（`plugins/`）

各插件与配置文件的机器可读来源清单见根目录 [`sources.json`](./sources.json)，可用于单独或批量检查上游更新。

| 插件名称 | 目录名 | 版本 | 来源 | 更新检查 | 说明 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **归档对话管理** | `agy-archive-manager` | `1.1.0` | [Alwayslikehaimeng/agy-archive-manager](https://github.com/Alwayslikehaimeng/agy-archive-manager)（含 [PR #2](https://github.com/Alwayslikehaimeng/agy-archive-manager/pull/2) / [fork](https://github.com/Purfeather/agy-archive-manager/tree/feat/subagent-cleanup)） | GitHub Release / Fork Rebase | 归档对话管理、子代理安全移入回收站（按根主会话分组折叠与活跃主会话保护）及定时自动清理 |
| **Claude Studio** | `agy-claude-studio` | `2.7.1` | [eosglyph/agy-claude-studio](https://github.com/eosglyph/agy-claude-studio) | 插件内 / GitHub Release | 原生界面美学插件（暖灰/黑曜石配色、毛玻璃、模型选择器、Clawd 等） |
| **agy-fast** | `agy-fast` | `0.3.5` | [INK-Q/agy-fast](https://github.com/INK-Q/agy-fast) | 内置 updater / GitHub Release | 非侵入式 MCP 加速插件（批量搜索、原子多文件编辑、符号切片读取、并发检查与会话快照） |
| **Usage & Speed Monitor** | `usage-monitor` | `1.6.6` | [yuhuan-dev/antigravity-usage-monitor](https://github.com/yuhuan-dev/antigravity-usage-monitor) | 插件内 / GitHub Release | 实时生成速度、TTFT、上下文与配额监控插件 |
| **Chrome DevTools** | `chrome-devtools-plugin` | `1.15.0` | 官方插件市场（[ChromeDevTools/chrome-devtools-mcp](https://github.com/ChromeDevTools/chrome-devtools-mcp)） | 插件市场 | Chrome DevTools & Puppeteer 自动化与调试插件 |
| **Codex Monitor** | `local-codex-cli` | `1.3.1` | [Purfeather/agy-codex-monitor](https://github.com/Purfeather/agy-codex-monitor)（自研） | 独立仓库 `main` | Windows 本地 Codex CLI 协作技能 + 原生 Sidecar 面板（实时额度、重置卡数量/安全兑换、`codex_exec` 会话过滤与安全清理） |
| **Colab Monitor** | `local-colab-cli` | `1.0.0` | [Purfeather/agy-colab-monitor](https://github.com/Purfeather/agy-colab-monitor)（自研） | 独立仓库 `main` | Windows 本地 Google Colab CLI 监控与多号管理插件（CU 余额、消耗速率、刷新倒计时、一键切号与安全停机） |
| **RM Guard** | `rm-guard` | `1.1.0` | 本地自建（借鉴 `dcg` 规则库） | 手动维护 | 本地破坏性命令防护插件 |
| **Win Disk Cleaner** | `win-disk-cleaner` | `1.1.0` | 本地自建（内置 [MoscaDotTo/Winapp2](https://github.com/MoscaDotTo/Winapp2) 规则库） | `update-rules.mjs` | Windows 硬盘与缓存智能清理插件（4,100+ 规则查找表、只读预扫描、更新日期记录与可逆安全清理） |
| **AIGC 创作技能包** | `aigc-skills-pack` | `1.0.0` | 本地自打包（含按需自定义修改，无上游） | 手动维护 | 6 个 AIGC 提示词与画布技能合集（默认禁用，按需开启） |
| **前端设计技能包** | `frontend-design-skills-pack` | `1.0.0` | 本地自打包（含按需自定义修改，无上游） | 手动维护 | 前端与网页视觉设计技能合集（默认禁用，按需开启） |

### 2. 配置文件（`config/`）
- `mcp_config.json`：全局 MCP 服务器配置（目标：`~/.gemini/config/mcp_config.json`）
- `plugin_data/agy-claude-studio/config.json`：Claude Studio 插件偏好设置（目标：`~/.gemini/antigravity/plugin_data/agy-claude-studio/config.json`）
- `sidecar_data/usage-monitor/panel/data/settings.json`：Usage & Speed Monitor 插件偏好设置（目标：`~/.gemini/antigravity/sidecar_data/usage-monitor/panel/data/settings.json`）

---

## 二、新设备一键部署（推荐：直接让 Antigravity 读取本仓库部署）

在新设备的 Antigravity 客户端中，直接发送以下提示词（确保新设备已登录 GitHub 或有权限访问该私有仓库）：

```text
请帮我从我的 GitHub 私有仓库 https://github.com/Purfeather/antigravity-sync 同步并部署 Antigravity 插件与配置：
1. 克隆或拉取该仓库到临时目录（例如 ~/.gemini/antigravity/scratch/antigravity-sync）。
2. 阅读仓库中的 README.md，按照其中的说明将 plugins/ 下的所有插件复制到 ~/.gemini/config/plugins/，并将 config/mcp_config.json 同步到 ~/.gemini/config/mcp_config.json，同时将 config/plugin_data/ 与 config/sidecar_data/ 下的插件偏好配置还原到 ~/.gemini/antigravity/ 对应路径（如已有自定义配置请先提示我确认）。
3. 检查各插件目录下是否有 package.json（包括 sidecars 子目录），如有需要请执行 npm install 安装依赖。
4. 完成后汇报所有插件的安装状态，并提醒我重启 Antigravity 客户端使其生效。
```

---

## 三、手动 / 脚本部署（Windows PowerShell）

如果你已将本仓库克隆到本地，可以直接在仓库根目录运行：

```powershell
.\sync.ps1
```

该脚本会自动：
1. 将 `plugins/*` 复制到 `%USERPROFILE%\.gemini\config\plugins\`
2. 仅在目标不存在 `mcp_config.json` 时复制默认配置（避免覆盖已有配置；如需强制覆盖可加 `-ForceConfig`）
3. 自动检测并提示/安装包含 `package.json` 的插件依赖（`npm install`）

---

## 四、以后如何从当前设备更新到本仓库

当你在某台设备上新增或更新了插件后，可以将最新插件同步回本仓库并推送：

```powershell
# 示例：将本地插件同步回仓库目录（排除 node_modules 和 .git）
$plugins = Get-ChildItem "$env:USERPROFILE\.gemini\config\plugins" -Directory
foreach ($p in $plugins) {
  robocopy $p.FullName ".\plugins\$($p.Name)" /E /XD node_modules .git /NFL /NDL /NJH /NJS /nc /ns /np | Out-Null
}
git add .
git commit -m "chore: sync antigravity plugins"
git push
```
