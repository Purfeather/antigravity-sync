---
name: agy-archive-manager
description: 管理 Antigravity 已归档对话，查看磁盘占用、预览摘要、批量回档或删除。支持预览和清理普通子代理、SDK / Swarm 子代理及手动指定的孤儿 brain 目录，并可分别配置归档与子代理定期清理。
---

# 归档对话管理（Archive Manager）

当用户希望查看或管理已归档对话、清理子代理、检查孤儿目录或配置定期清理时使用本技能。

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

### 6. 预览与清理子代理

在面板顶部选择「子代理清理」。列表默认按根主会话分组折叠。组头显示整组占用，勾选组头只会选中当前筛选范围内可清理的子代理。展开后可逐项调整，半选框表示只选了部分可清理项。来源未知的子代理和孤儿目录分别成组，孤儿目录只能逐项勾选。

多层任务沿 `directParentId` 逐级追溯。`parentId`、`parentTitle`、`parentStatus` 对应根主会话，`depth` 从直属子代理的 1 开始。循环引用或超过 16 层的链会被保护。若中间层已被本插件回收，可利用最近 50 条清理日志中记录的父指针继续追溯，根主会话状态会重新核实。

列表和预览支持 `parentStatus` 筛选，默认 `all`。选择「可优先清理」或传入 `{"parentStatus":"priority"}`，只查看已归档和已删除主对话的子代理。返回结果中的 `summary.parentStatus` 统计当前清单内各状态的数量。

| 主对话状态 | 识别依据 | 默认处理 |
|---|---|---|
| `active` 进行中 | 主对话未归档，或仅留有本地会话文件 | 一键勾选、预览和定时清理跳过 |
| `archived` 已归档 | 列表或注释确认归档，且没有明确的进行中状态 | 优先清理 |
| `missing` 已删除 | 有合法父 ID，完整主列表、注释和本地会话文件均无记录 | 优先清理 |
| `unknown` 来源未知 | 没有可用的发送者 ID，例如旧记录或孤儿目录 | 普通和 SDK 子代理按常规规则处理，孤儿目录仅限手选 |

主列表无法核实时不会执行清理。列表默认展示所有状态，可通过 `skipActiveParents: true` 隐藏进行中主对话的子代理。预览默认沿用定时设置，`skipped` 列出跳过原因。用户明确要求处理进行中项目时，先用指定的 `ids` 和 `skipActiveParents: false` 预览，告知涉及的主对话和数量，确认后再手动操作。运行态与冷却期保护仍生效。

1. 调用 `agy_archive_manager_list_subagent_sessions`。查看 `counts` 中的普通子代理（`system`）、SDK / Swarm 子代理（`system_sdk`）、孤儿目录（`orphan_brain`）数量及 `totalBytes`。逐项核对完整 UUID、`lastActiveAtMs`、`diskBytes` 和 `protectedReason`。
2. **先调用 `agy_archive_manager_preview_subagent_cleanup` 做只读预览（dry-run）。** 例如传入 `{"minAgeHours":24,"includeSdk":false}` 预览至少 24 小时无修改的普通子代理。默认保护最近 6 小时有修改的会话，默认包含 SDK。可用 `ids` 限定范围，孤儿目录必须由用户逐项指定，默认预览会排除它们。
3. 向用户展示预览中的 ID、分类、主对话状态、数量和文件大小。确认后调用 `agy_archive_manager_delete_subagent_sessions`，只传入本次核对过的 `ids`，保持预览时的 `minAgeHours` 和 `includeSdk`。用 `expectedKinds`、`expectedParentIds` 和 `expectedParentStatuses` 分别传入子代理 UUID 到预览分类、根主会话 ID 及状态的映射，发生变化时将跳过。

**手动和定期清理均默认将本地文件移入系统回收站。** 清空前可从回收站还原同一 UUID 的 brain 目录和会话文件。请将目录放回 `brain/`，将配套文件放回 `conversations/`。移入回收站通常不会立即释放磁盘空间。

仅在全部本地文件移入成功后才清理索引。文件被锁定或回收站不可用时停止处理该条，严禁降级为永久删除。如报告部分移动，请先核对回收站中的同名文件和原目录。根据 `trashed`、`trashedBytes`、`failed` 和 `indexWarnings` 报告结果。兼容字段 `deletedCount` 与 `freedBytes` 表示已移入的项数和字节数。审计记录的 `mode` 为 `recycle_bin`，`trigger` 区分手动和定时操作。

执行前会逐条复核。存在注释文件、首条记录为用户输入或属于主对话列表的条目不能通过子代理清理删除。运行中、冷却期内或无法核实主列表时会跳过。请勿用归档删除工具替代子代理清理。

### 7. 子代理定期清理

通过 `agy_archive_manager_get_auto_cleanup_settings` 查看配置，使用 `agy_archive_manager_update_auto_cleanup_settings` 更新下列字段。

- `subagentAutoCleanupEnabled` 控制子代理定期清理，默认关闭，与归档开关独立。
- `subagentRetentionHours` 默认为 24，可设为 1 至 8760 的整数。定时任务至少保护最近 6 小时有修改的会话。
- `subagentIncludeSdk` 控制是否包含 SDK / Swarm，默认为 `true`。
- `subagentSkipActiveParents` 默认为 `true`，即使子代理超过保留时间，也会跳过进行中的项目。关闭后，定时清理和默认预览可包含这些子代理。工具栏「勾选符合项」仍会跳过，手动勾选组头或单项时，确认框会提示涉及的进行中项目子代理数量。

启用前，先按保留小时数与 6 的较大值设置 `minAgeHours`，并按 SDK 选项设置 `includeSdk` 做预览。定时任务共用 `checkIntervalHours`，永远跳过孤儿目录。原有 `preview_auto_cleanup` 和 `run_auto_cleanup` 仅处理归档。调用 `agy_archive_manager_get_cleanup_logs` 可查看清理记录，子代理记录带有 `scope: "subagent"`。
