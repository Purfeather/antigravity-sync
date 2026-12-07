# Colab Monitor (`agy-colab-monitor`)

面向 **Google Antigravity** 的 Windows 本地 Google Colab 多号算力监控与 CLI 协作插件（插件 ID：`local-colab-cli`）。界面风格与交互体验对齐 [`agy-codex-monitor`](https://github.com/Purfeather/agy-codex-monitor)。

## 主要功能

- **多号计算单元（CU）同屏监控**：支持绑定 2 个及以上 Google 账号，实时汇总多号总剩余 CU、当前消耗速率（`CU/hr`）与预计可跑时长；后台刷额互不干扰当前活跃的 `colab` CLI 凭据。
- **查看额度与切换活跃 CLI 分离**：每个账号的 OAuth2 Token 通过 Windows DPAPI（`CurrentUser`）加密保存在单文件保险库中（磁盘零明文 Token）；点击任意账号芯片仅查看该号额度与刷新日，确认切号时点「切到此账号」才原子同步官方 `google-colab-cli` 凭据并隔离 `sessions.json`，无需反复浏览器授权。若旧号仍有活跃 GPU 会话，切号前会弹窗预警。
- **月度刷新日倒计时 & 90 天过期提示**：按账号自由配置月度刷新日（1–31 号）与月度基线（如 200 CU），自动滚动计算下次发放日期与倒计时，附带 90 天有效期提醒与余额回升自动记录。
- **活跃 GPU / TPU 会话安全停止**：实时列出各账号运行中的远端实例（T4 / L4 / A100 / H100 / TPU、Standard / High-RAM），支持一键在浏览器打开或带二次确认的安全停止，防忘关烧光 CU。
- **与官方 `google-colab-cli` 完全解耦**：不内嵌、不魔改 CLI 源码；自动定位本机的 `colab` 和 `uv`，内置 PyPI 官方最新版本检测与一键 `uv tool install -U google-colab-cli` 升级。
- **双视图模式 + 代理自适应**：内置「精简（Claude Studio 扁平侧栏风格）」与「卡片（宽屏仪表盘 + 环形图）」双模式，自动识别 `HTTP(S)_PROXY` 及 Windows 系统代理（WinINet）。
- **内置 Colab CLI 调用技能（`local-colab-cli`）**：覆盖安全启动/停止 GPU、非交互执行规范与多号查询脚本。

## 安装方式（Windows）

将本仓库复制到 Antigravity 插件目录 `%USERPROFILE%\.gemini\config\plugins\local-colab-cli`：

```powershell
git clone https://github.com/Purfeather/agy-colab-monitor.git "$env:USERPROFILE\.gemini\config\plugins\local-colab-cli"
```

（或本地部署至 `%USERPROFILE%\.gemini\config\plugins\local-colab-cli`）

安装完成后，**重启 Antigravity 客户端**并在插件页启用 **Colab Monitor** 即可。

## CLI 探测与路径缓存

| 工具 | 探测顺序（从左到右） |
| --- | --- |
| `colab` | `COLAB_CLI_PATH` → `PATH` → `UV_TOOL_BIN_DIR` → 缓存的 `colabPath` → `~/.local/bin` → 标准 uv、pipx 环境 → Unix 的 `/usr/local/bin` |
| `uv` | `UV_PATH` → `PATH` → 缓存的 `uvPath` → `~/.local/bin` → `~/.cargo/bin` → Unix 的 `/usr/local/bin` |

Windows 上依次检查 `%APPDATA%\uv\tools`、`~/.local/share/uv/tools`、`~/.local/pipx/venvs` 下的 `google-colab-cli/Scripts`。Unix 虚拟环境使用 `bin` 子目录。

插件和 PowerShell 定位脚本共用 `~/.gemini/antigravity/plugin_data/local-colab-cli/locator-cache.json`（Windows 的 `~` 为 `%USERPROFILE%`）。每个工具的有效路径发生变化时才更新对应字段，并用临时文件原子替换缓存。缓存损坏或路径失效时继续探测。独立预览只读缓存。调用 JS 定位函数时，可用 `cachePath` 指定其他缓存文件，或用 `persistCache: false`、`readOnly: true` 禁止写入。

若 CLI 位于 `<root>/bin` 且同级存在 `<root>/uv-tools`，面板升级时会沿用这两个目录。已显式设置的 `UV_TOOL_DIR` 和 `UV_TOOL_BIN_DIR` 各自优先。

## 本地预览与测试

```powershell
# 运行单元测试
node --test test/colab-monitor.test.mjs

# 启动独立只读预览（浏览器打开 http://127.0.0.1:43220）
node sidecars/monitor/main.mjs --standalone --port 43220
```
