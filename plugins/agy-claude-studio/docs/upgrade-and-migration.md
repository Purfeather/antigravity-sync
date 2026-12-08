# 升级、旧版迁移与手动安装 / Upgrade, Migration & Manual Install

> [简体中文](#升级与旧版迁移核对清单) · [English](#upgrade--legacy-migration-checklist) · [返回中文 README](../README.zh-CN.md) · [Back to English README](../README.md)

---

## 升级与旧版迁移核对清单

无论是点击控制室顶栏「升级」、运行最新安装器，还是让 AI 助手协助从旧版 `v2.1` / `v2.2` / `agy-claude-style` 迁移，请按以下三点核对：

1. **完整保留本地个人数据与自动迁移**
   - 升级过程必须保留 `~/.gemini/antigravity/plugin_data/agy-claude-studio/` 下的全部个人数据：`config.json`（偏好设置）、`notify.json`（推送凭据）、`notify-state.json`（通知状态）、`scripts.json`（脚本列表）、`i18n-packs/`（语言包缓存）以及插件目录下的用户自建脚本 `scripts/ops/`。
   - 新版首次启动时会自动迁移遗留的 `plugin_data/agy-claude-style/config.json`，并按当前 Schema（`configSchemaVersion: 3`）平滑升级偏好字段；从 `v2.2.4` 之前升级时，会通过 SHA-256 白名单自动清理根目录遗留旧文件（保留用户自定义修改）。
2. **Windows 旧版独立守护进程清理（`agy-claude-style-watcher.exe`）**
   - Windows 用户直接运行最新版 `Claude-Studio-v<version>-Windows-x64.exe` 安装器即可自动检测并清理旧版守护与残留。
   - 若手动升级或由 AI 助手协助迁移：仅覆盖插件源码**不会**停掉旧安装目录（如 `%LOCALAPPDATA%\agy-claude-style`）中仍在后台运行的 `agy-claude-style-watcher.exe`。
   - 请先执行只读检查确认后台是否存在 `agy-claude-style-watcher` 进程或旧版开机自启/卸载项；若存在，请在**征得用户确认后**通过旧版卸载入口关闭自启并确保旧进程退出，再启用新版原生插件（新版已接入宿主生命周期，在插件管理关闭开关即可自动停注还原，不留孤儿进程）。
3. **热刷新与安全规范**
   - 若 Antigravity 已携带 `--remote-debugging-port=0` 运行，可在控制室顶栏点「升级」，或在插件目录执行 `npm run inject`（即 `node src/inject.js`）热刷新生效。
   - **切勿未经用户确认强杀正在运行的 `Antigravity.exe` 进程。** 升级后可对 Gemini 说「帮我诊断 Claude Studio」运行 `studio-doctor` 自检。

### 离线与手动安装方式

#### 跨平台通用插件包（`plugin.zip`）
1. 从 [GitHub Releases](https://github.com/eosglyph/agy-claude-studio/releases) 下载 `Claude-Studio-v<version>-plugin.zip`。
2. 解压至 `~/.gemini/config/plugins/`（形成 `~/.gemini/config/plugins/agy-claude-studio` 目录）。
3. 彻底退出 Antigravity（含系统托盘），携带 `--remote-debugging-port=0` 重新启动，并在 **Customizations → Plugins** 中启用 **Claude Studio**。

#### 手动 Git 克隆
```powershell
# Windows (PowerShell)
git clone https://github.com/eosglyph/agy-claude-studio.git "$env:USERPROFILE\.gemini\config\plugins\agy-claude-studio"
```
```bash
# macOS / Linux
git clone https://github.com/eosglyph/agy-claude-studio.git "$HOME/.gemini/config/plugins/agy-claude-studio"
```

#### 本地构建安装包与 Node.js CLI 模式
```bash
# 构建 Windows 原生安装器（与可选通用插件包）
npm run build:installer
node scripts/build-installer.mjs --plugin-zip dist/Claude-Studio-plugin.zip

# 独立 CLI 尝鲜 / 本地开发热重载
cp config.example.json config.json   # 可选，内置默认值开箱即用
npm run inject                       # 单次注入当前窗口
npm run watch                        # 后台热更新守护
npm run remove                       # 停止守护并无损还原原生界面
```

---

## Upgrade & Legacy Migration Checklist

Whether upgrading via the Studio header **Upgrade** button, the latest installer, or delegating the upgrade to an AI assistant from legacy `v2.1` / `v2.2` / `agy-claude-style`, verify these three items:

1. **Preserve Personal Data & Schema Migration**
   - Preserve everything in `~/.gemini/antigravity/plugin_data/agy-claude-studio/` (`config.json`, `notify.json`, `notify-state.json`, `scripts.json`, `i18n-packs/`) as well as custom operational scripts in `scripts/ops/`.
   - First launch automatically migrates legacy `plugin_data/agy-claude-style/config.json` and upgrades preferences cleanly to `configSchemaVersion: 3`. Upgrades from pre-`v2.2.4` versions also prune retired root-level files via a SHA-256 allowlist without touching user edits.
2. **Legacy Windows Watcher Cleanup (`agy-claude-style-watcher.exe`)**
   - Running the latest `Claude-Studio-v<version>-Windows-x64.exe` installer handles legacy watcher cleanup automatically.
   - When upgrading manually or via an AI assistant: replacing plugin source files does **not** terminate a standalone `agy-claude-style-watcher.exe` still running from an older folder (e.g., `%LOCALAPPDATA%\agy-claude-style`).
   - Run a read-only check first for running `agy-claude-style-watcher` processes or legacy startup/uninstall entries. Ask for user confirmation before stopping or uninstalling the legacy watcher, then enable the new native plugin.
3. **Hot-Refresh & Safety**
   - If Antigravity is already running with `--remote-debugging-port=0`, click **Upgrade** in the Studio header or run `npm run inject` (`node src/inject.js`) from the plugin directory to hot-refresh active windows.
   - **Never force-kill a running Antigravity process without explicit user confirmation.** Run `studio-doctor` afterward to verify health.

### Offline, Manual Clone & CLI Modes

- **Universal Plugin ZIP**: Download `Claude-Studio-v<version>-plugin.zip` from [GitHub Releases](https://github.com/eosglyph/agy-claude-studio/releases), extract into `~/.gemini/config/plugins/agy-claude-studio`, relaunch Antigravity with `--remote-debugging-port=0`, and enable **Claude Studio** under **Customizations → Plugins**.
- **Manual Git Clone / Local Build / CLI**: Use the same `git clone`, `npm run build:installer`, `npm run inject`, `npm run watch`, and `npm run remove` commands listed above.
