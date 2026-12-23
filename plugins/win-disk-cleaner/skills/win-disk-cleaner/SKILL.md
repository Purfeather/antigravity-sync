---
name: win-disk-cleaner
description: >-
  Windows 硬盘与缓存智能清理技能：内置 Winapp2.ini（4000+ 条规则）+ 中文常见软件与 AI/开发缓存补充查找表，
  支持规则库检查更新与最后更新日期记录、有界只读预扫描、按关键字离线检索缓存路径、风险分级汇报，
  以及逐批预检、同卷 .trash 暂存与 Windows 回收站请求。当用户要求清理 C 盘/硬盘空间、查找大体积缓存、
  检查清理规则库更新或排查某款软件的缓存位置时使用。
---

# Win Disk Cleaner (Windows 硬盘垃圾清理)

本技能通过**本地大型查找表 + 零依赖 Node 脚本**完成快速扫描与路径检索，避免靠 LLM 猜测路径或逐目录盲搜。

## 规则库组成（`rules-db/`）

1. **`winapp2.ini`**：上游 [MoscaDotTo/Winapp2](https://github.com/MoscaDotTo/Winapp2) 的 4,000+ 条 Windows 声明式清理规则（含 `DetectFile` 存在性预过滤与 `Warning` 风险标注）。
2. **`cn-apps.json`**：中文常见软件补充查找表（微信、QQ/QQNT、企业微信、钉钉、飞书、WPS、网易云音乐、QQ 音乐、B 站、剪映、百度/夸克/阿里云盘、米哈游日志、WeGame 等）。
3. **`dev-ai.json`**：Windows 系统与开发/AI 缓存补充查找表（`%TEMP%`、WER/CrashDumps、GPU 着色器缓存、npm/pnpm/yarn/bun、pip/uv/conda、Rust/Go/Gradle/NuGet、Playwright、IDE 缓存、`H:\AI\Cache\`、Antigravity/Codex/AI `.trash` 仅统计保护项）。
4. **`metadata.json`**：记录 `Winapp2.ini` 的最新提交 SHA、提交时间、**最后更新日期（`lastUpdatedAt`）**、**最后检查时间（`lastCheckedAt`）**及各表条目数。

脚本位置（相对于本技能目录）：
- `scripts/update-rules.mjs` — 查看状态、检查上游更新、下载并原子更新 `winapp2.ini`
- `scripts/scan.mjs` — **纯只读**磁盘扫描 & 离线规则表检索
- `scripts/clean.mjs` — 按精确路径执行处置（默认 `--dry-run`）

---

## 标准执行流程

### 1. 检查规则库状态与更新

- **离线查看最后更新日期与条目数**：
  ```powershell
  node "$env:USERPROFILE\.gemini\config\plugins\win-disk-cleaner\skills\win-disk-cleaner\scripts\update-rules.mjs" --status
  ```
- **联网检查 `MoscaDotTo/Winapp2` 是否有新规则**（自动刷新 `lastCheckedAt`）：
  ```powershell
  node "$env:USERPROFILE\.gemini\config\plugins\win-disk-cleaner\skills\win-disk-cleaner\scripts\update-rules.mjs" --check
  ```
- **拉取并原子更新最新 `Winapp2.ini`**（校验有效规则数、FileKey 数和 SHA-256 并刷新 `lastUpdatedAt`）：
  ```powershell
  node "$env:USERPROFILE\.gemini\config\plugins\win-disk-cleaner\skills\win-disk-cleaner\scripts\update-rules.mjs" --apply
  ```
- `--status` 离线核对本地 SHA-256 与大小。校验失败时停止使用该 INI 作清理依据。`--apply` 按配置分支定位提交，版本相同也可恢复损坏文件。提交查询和下载均支持 gh 回退。下载至少包含 2,000 条有效文件规则和 8,000 个 FileKey。INI 与元数据分别替换，禁止并发更新。
- 若 `daysSinceUpdate >= 30`，主动提醒用户可以运行 `--check` / `--apply` 更新规则库。

### 2. 有界只读扫描（或按关键字离线查表）

- **有界只读预扫描**（默认阈值 `>= 10 MB`，按体积降序取前 40 项）：
  ```powershell
  node "$env:USERPROFILE\.gemini\config\plugins\win-disk-cleaner\skills\win-disk-cleaner\scripts\scan.mjs" --min-mb 10 --top 40
  ```
  常用过滤参数：
  - `--source all|winapp2|cn|dev`（只扫某一类规则表）
  - `--risk all|safe|caution|sensitive`（按风险等级过滤）
  - `--json`（输出结构化 JSON 供进一步筛选）
- **离线按关键字查表**（不扫盘、毫秒级返回某软件的已知缓存路径）：
  ```powershell
  node "$env:USERPROFILE\.gemini\config\plugins\win-disk-cleaner\skills\win-disk-cleaner\scripts\scan.mjs" --search "wechat"
  ```

### 3. 核对扫描范围与风险

按风险分组，列出精确路径、占用和用途。每条规则的 `bytes` 可能与别的规则重叠，跨规则看 `uniqueTotalBytes`。它包含仅统计项，不能承诺为可释放空间。同卷暂存不会立即腾出磁盘。

- **safe** 仅限自定义表中已审核的低风险项，仍需用户确认。
- **caution** 是 Winapp2 默认等级。逐项核对用途、重建成本和运行状态。保留 %TEMP% 目录。JetBrains 系统目录包含 LocalHistory，禁止整目录清理。
- **sensitive** 仅统计。包括密码、聊天、Cookie、备份、存档、会话、WPS 自动备份、Maven 本地仓库、Codex 会话、Antigravity brain 和 AI 暂存区。禁止将其作为清理候选。

扫描按 `DetectFile` 和受限通配符查找目标，按 FILE / PATH 排除文件和子树。`detectCounts.unresolved` 表示有无法解析且未命中的检测项。`registry-unverified` 表示注册表条件尚未验证。`unsupportedExclude`、未验证条件、`truncated` 或读取错误均须说明，不得自动清理。检查 `--json` 的完整结果，不能从截断的文本输出推断全部目标。

- `file` 是单个文件，`directory` 是整目录统计范围。两者都不代表已授权。
- **`filtered-files` 只匹配部分文件，切勿整目录删除。** `sampleFiles` 只给出最多 10 个精确样例，不能充当完整清单。逐个核对匹配与排除条件。清理器按传入的路径操作，不会重新应用过滤规则。

### 4. 预演、确认与执行

1. 先检查当前工作区的删除规则。仅在许可范围内预演，例如在插件根目录运行 `node skills/win-disk-cleaner/scripts/clean.mjs --dry-run --path "H:\AI\Cache\example.log"`。按实际目标替换示例。列明每个绝对源路径、理由和暂存目的地，逐批取得用户明确确认。执行时须传 `--batch-id <预演返回的 batchId>` 并保持清单不变，确保沿用已确认的暂存目的地。
2. 仅在符合授权与工作区规则时才使用 `--apply`。完整盘符路径和规范长路径均做检查，拦截系统保护区、敏感目录及其祖先、AI 顶层目录、任意 .trash、UNC 和穿越链接的路径。批次内不得有重复或相互包含的目标。整批预检失败则不移动任何项。
3. AI 工作区内检查暂存祖先与卷，移入 `H:\AI\.trash\<批次>\<相对路径>`，链接只移动链接项。核验源确已缺失、目标存在且编号与大小一致。禁止跨卷复制删除。
4. 外部回收站策略仅在当地规则明确允许时使用。当前 AI 工作区禁止代理处置范围外对象。非交互会话和链接会被拒绝。`recycleRequested` 记录请求，`verifiedSourceAbsent` 仅证明源已消失，不能据此保证可恢复。
5. 发生占用、权限、跨卷或核验错误立即中止。按 `completed`、`failed`、`remaining` 逐项报告源和实际目的地。核验失败时先确认两端状态，不得自动重试、强解锁或提权。
