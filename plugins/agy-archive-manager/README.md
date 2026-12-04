# agy-archive-manager

**简体中文** · [English](./README.en.md)

**Google Antigravity 归档对话管理插件** —— 直接镶嵌在 Antigravity **系统设置 → 本地扩展** 中的原生风格归档管理面板，让你一目了然地查看已归档会话、统计已归档天数与磁盘占用，支持多选批量回档、彻底清理本地残留文件，以及定期自动清理过期归档。

---

## 核心功能

- **原生融入系统设置**：通过 CDP + Shadow DOM 无损注入到 Antigravity **系统设置 → 本地扩展** 菜单（紧随 `Token 统计` 之后），自动适配浅色 / 深色主题，不占用左侧栏扩展位。
- **归档天数精准追踪**：后台常驻追踪会话状态，新归档对话精确记录归档时间；安装前已归档的存量对话自动回溯注解文件修改时间或最后更新时间；回档后自动重置计时。
- **磁盘空间统计与内容预览**：自动统计每篇对话占用的 `brain/`、`conversations/`、`annotations/` 物理磁盘空间，并提供对话摘要快速预览，防止误删重要记录。
- **单选 & 多选批量操作**：支持按关键词搜索、按已归档天数筛选（≥7 / ≥30 / ≥90 天）、按归档天数或占用体积排序；支持全选、一键选中超期对话、批量**回档（恢复到活跃列表）**与批量**彻底删除**（删前弹窗二次确认）。
- **定期自动清理（防误删保护）**：
  - **默认关闭**，需在设置弹窗中手动开启。
  - 支持自定义保留天数（默认 **30 天**）与检查周期（默认 **24 小时**）。
  - 自动跳过**已星标（Starred）**、**已置顶（Pinned）**及正在运行的对话。
  - 提供**待清理清单预览**、**手动立即执行一次**与最近 50 条清理日志记录。
- **配套 MCP 工具与自然语言技能**：也可直接在 Antigravity 对话中通过自然语言查询、回档或清理归档会话。

---

## 安装方式

### 方式一：通过 AGY Market 一键安装
在 **AGY Market** 中选择从 GitHub URL 安装，填入仓库地址：
```text
https://github.com/Alwayslikehaimeng/agy-archive-manager
```

### 方式二：手动克隆到全局插件目录
```bash
git clone https://github.com/Alwayslikehaimeng/agy-archive-manager.git ~/.gemini/config/plugins/archive-manager
```
Windows PowerShell：
```powershell
git clone https://github.com/Alwayslikehaimeng/agy-archive-manager.git "$env:USERPROFILE\.gemini\config\plugins\archive-manager"
```

安装完成后，在 Antigravity 的 **Customizations / Plugins** 中确认「归档对话管理」已启用（若已打开应用，可开关一次插件或重启 Antigravity 使 Sidecar 生效）。

> **说明**：系统设置页内嵌入口依赖 Antigravity 的本地 DevTools 端口（`DevToolsActivePort`），常见使用 `agy-capsule`、`agy-beautify` 等插件的环境均已默认开启；即使未开启调试端口，仍可通过对话中的自然语言技能与 MCP 工具完整管理已归档对话。

---

## 常见问题

### 1. 「彻底删除」会删除哪些文件？会不会删掉我项目里的代码？
- **不会删除**你工作区、项目目录或电脑其他位置生成的正常源码与业务文件。
- **只会删除**该对话在 `~/.gemini/antigravity/` 下的专属数据：
  - 通过官方 `DeleteConversation` 接口移除会话列表与摘要缓存；
  - 清理 `conversations/<ID>.pb` / `.db*`、`annotations/<ID>.pbtxt` 以及 `brain/<ID>/`（对话日志、内部 Artifacts 文档与临时草稿）。

### 2. 运行测试
插件零第三方运行依赖（需 Node.js 20+）：
```bash
node --test sidecars/archive_manager/test/archive_manager.test.mjs
```

---

## License

[MIT](./LICENSE)
