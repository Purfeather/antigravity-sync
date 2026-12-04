---
name: agy-archive-manager
description: 查看与管理 Antigravity 已归档对话。支持展示已归档天数与磁盘空间占用、预览对话摘要、批量回档（取消归档）、彻底删除本地残留文件，以及配置或执行过期归档对话的定期自动清理。
---

# 归档对话管理（Archive Manager）

当用户询问已归档对话的管理、查看已归档会话、取消归档、删除归档、或者配置自动清理过期归档对话时使用本技能。

## 主要功能与操作

### 1. 打开图形化管理面板
用户想要可视化查看或操作时，可直接呼出 MCP App 界面或提供 Sidecar 链接：
- 打开界面工具：`agy_archive_manager_open_archive_manager`
- 或在聊天回复中提供辅助面板链接：
  ```markdown
  [打开归档管理面板](sidecar://agy-archive-manager/archive_manager/)
  ```

### 2. 查看已归档对话列表
当用户询问“有哪些已归档对话”、“帮我看看归档列表”时：
- 调用 `agy_archive_manager_list_archived_conversations`
- 返回结果包含每篇对话的 ID、标题、已归档天数（`archivedDays`）、本地磁盘占用大小（`diskBytes`）、星标/置顶状态及内容摘要。

### 3. 批量或单条回档（取消归档）
当用户希望恢复某些对话时：
- 调用 `agy_archive_manager_unarchive_conversations`，传入 `ids: ["..."]`。
- 会话将从归档状态恢复为正常活跃会话。

### 4. 彻底物理删除对话
当用户要求“直接删除对话”、“清理本地文件”时：
- 调用 `agy_archive_manager_delete_archived_conversations`，传入 `ids: ["..."]`。
- 该操作会通过官方接口从会话列表中移除，并彻底删除本地 `brain/<id>`、`annotations/<id>.pbtxt` 及 `conversations/<id>.*` 数据文件，不可逆。

### 5. 定期自动清理过期归档
- 查看规则：`agy_archive_manager_get_auto_cleanup_settings`
- 修改规则：`agy_archive_manager_update_auto_cleanup_settings`
  - `autoCleanupEnabled`: 是否启用
  - `retentionDays`: 保留天数（默认 30 天）
  - `checkIntervalHours`: 检查周期（默认 24 小时）
  - `skipStarred`: 是否跳过星标对话（默认 true）
  - `skipPinned`: 是否跳过置顶对话（默认 true）
- 立即执行一次清理：`agy_archive_manager_run_auto_cleanup`
