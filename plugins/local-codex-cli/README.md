# Codex Monitor (`agy-codex-monitor`)

面向 **Google Antigravity** 的 Windows 本地 OpenAI Codex CLI 协作与监控插件（插件 ID：`local-codex-cli`）。

## 主要功能

- **实时配额与重置卡监控**：通过本地 Codex CLI RPC 查询订阅配额（5 小时 / 周额度等）与重置卡数量，支持一键安全兑换（带二次确认弹窗）。
- **实时工作状态面板（Sidecar UI）**：在 Antigravity 右侧边栏展示当前 Codex 活跃状态、最近会话列表与运行状态。
- **内置 Codex CLI 调用技能（`local-codex-cli`）**：自动解决 Windows 下 Codex Desktop / MSIX 安装路径查找、PowerShell UTF-8 管道编码、只读代码审查（`codex exec -s read-only`）、多轮会话复用与沙箱平滑切换（`codex exec resume`，避免「先审查、后重构」重复读源码）、过期 `codex_exec` 会话安全预览与批量清理（`codex-cleanup.mjs`）及输出捕获问题。
- **低开销缓存机制**：前端面板 6 秒轮询本地状态，后端 RPC 额度查询自带 60 秒 TTL 缓存（元信息 120 秒），不频繁冲击接口；点击「刷新」按钮可按需强制刷新。

## 安装方式（Windows）

将本仓库克隆到 Antigravity 的插件目录 `%USERPROFILE%\.gemini\config\plugins\local-codex-cli`：

```powershell
git clone https://github.com/Purfeather/agy-codex-monitor.git "$env:USERPROFILE\.gemini\config\plugins\local-codex-cli"
```

安装完成后，**重启 Antigravity 客户端**并在插件页启用 **Codex Monitor** 即可。

### 让 Antigravity 自动安装（提示词）

```text
请帮我安装 Codex Monitor 插件：将 https://github.com/Purfeather/agy-codex-monitor 克隆到 ~/.gemini/config/plugins/local-codex-cli，完成后提醒我重启 Antigravity。
```

## 测试

```powershell
node --test test/codex-monitor.test.mjs
```
