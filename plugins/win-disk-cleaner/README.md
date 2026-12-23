# Win Disk Cleaner (`win-disk-cleaner`)

Windows 磁盘占用分析与清理插件。使用 Node.js 内置模块，无外部 npm 包。回收站请求另需 PowerShell 7，联网更新可选用 GitHub CLI 回退。

## 如何读扫描结果

- 本地查找表包括 [Winapp2](https://github.com/MoscaDotTo/Winapp2) 的 INI（保留原 CC BY-SA 4.0 声明）、中文应用表 `cn-apps.json` 和开发工具表 `dev-ai.json`。原始分段数包含纯注册表项，实际加载数取决于环境和可解析的文件规则。
- Winapp2 默认 `caution`。密码、Cookie、会话、备份、聊天、存档、历史等标为 `sensitive`，仅统计。只有自定义表中已审核的低风险项可为 `safe`。所有操作均需逐批授权。
- `--search` 只查规则，遵守来源与风险筛选。扫描支持逐级目录通配符、`DetectFile`、文件排除和子树排除。注册表条件未查询，标为 `registry-unverified`。无法解释的排除项禁止自动清理。
- JSON 中 `rulesLoaded`、`rulesEvaluated`、`matchedRules` 分别表示已加载、通过风险筛选进入评估、实际命中的规则数。`--top` 仅限制展示。`--min-mb 0` 仍要求命中文件。
- `bytes` 在每条规则内按文件去重。`totalBytes` 跨规则可能重复，`uniqueTotalBytes` 是所有过阈值规则按规范小写路径去重后的逻辑大小，包含敏感项。硬链接不同路径仍可能重复。暂存不会直接释放同卷空间。
- 每条规则最多访问 30,000 个目录项，递归深度 8，单个目录模式每级最多 64 个匹配。遇到预算上限、链接或读取失败会报告 `truncated`，按不完整统计处理。

## 清理边界

**`filtered-files` 只命中部分子文件，切勿整目录删除。** `sampleFiles` 至多列 10 个样例。清理命令只接收精确路径，不解释 FileKey 或排除项。不得把搜索结果、样例或扫描路径列表直接作为清理清单。`file` 表示单文件，`directory` 表示按全目录范围统计，两者也需核对风险和用途。

默认仅预演。输入及规范长路径都要通过保护检查。整批预检失败时零移动，执行中失败立即停止。按 `completed`、`failed`、`remaining` 查看结果。失败项若已移动但未核验成功，先检查源与目标，勿直接重试。

- `H:\AI` 内同卷暂存到 `H:\AI\.trash`，检查源、目的地祖先及卷，核验源消失、目的对象文件编号与大小。链接仅移动链接项。绝不复制后删除。
- 外部路径只在当地规则允许时请求 Windows 回收站。非交互会话和链接拒绝执行。源消失不能证明回收成功。当前 AI 工作区禁止代理借此处理范围外文件。预演返回 `batchId`。执行时用 `--batch-id <预演批次号>` 保持已确认的目的地，已有批次不可复用。
- Node 路径检查与重命名之间存在时间窗口。勿在其他进程可替换暂存路径时运行。详细操作见 [SKILL.md](skills/win-disk-cleaner/SKILL.md)。

## 规则库完整性

`--status` 离线验证字节数和 SHA-256。`--check` 联网读取配置分支并写入检查时间。`--apply` 遇到新提交、文件缺失或摘要不符时按提交下载，即使版本相同也会修复。提交查询和下载均可回退到 `gh api`。替换前至少要解析出 2,000 条文件规则和 8,000 个 FileKey。INI 与元数据分别通过临时文件替换，请勿并发更新。意外中断后用 `--status` 核对。摘要用于本地一致性检测，不能验证上游发布者身份。

## 常用命令

```powershell
# 查看规则库状态与最后更新日期
node skills/win-disk-cleaner/scripts/update-rules.mjs --status

# 联网检查 Winapp2.ini 是否有新版本
node skills/win-disk-cleaner/scripts/update-rules.mjs --check

# 更新到最新 Winapp2.ini 并记录最后更新日期
node skills/win-disk-cleaner/scripts/update-rules.mjs --apply

# 只读扫描本机 >= 10 MB 的磁盘占用
node skills/win-disk-cleaner/scripts/scan.mjs --min-mb 10

# 按关键字离线检索查找表
node skills/win-disk-cleaner/scripts/scan.mjs --search "nvidia"

# 运行单元测试
node --test test/win-disk-cleaner.test.mjs
```
