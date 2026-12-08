---
name: studio-notify
description: >-
  Claude Studio 本地手机推送配置与排障向导。当用户想配置任务完成手机提醒（Server酱微信、Bark iOS、ntfy、飞书、钉钉、企业微信、Telegram、Webhook），或排查「为什么没收到手机推送」「开启 Server酱 28KB 全文 Markdown 推送」时触发。
---

# Claude Studio 手机推送配置与排障向导 (`studio-notify`)

指导用户安全配置或排查 `Claude Studio` 的 **本地 `Stop` Hook 手机推送**（任务结束时由本地脚本自动将摘要或全文推送到手机，不向模型发送额外上下文）。

## 安全铁律

1. **凭据绝对隔离**：所有推送密钥（`sendKey`、`deviceKey`、`webhookUrl`、`botToken`、`token`、`authHeader`）**只能**存放在本机隔离文件 `~/.gemini/antigravity/plugin_data/agy-claude-studio/notify.json`（权限 `0600`）。
2. **严禁泄露**：绝不允许把任何推送 Key/Webhook 写入 `config.json`、代码仓库、Git 提交记录或注入到渲染进程 JS；只汇报凭据是否已配置，不展示密钥或完整 Webhook 地址。
3. **Server酱全文推送范围**：28KB 完整 Markdown 正文推送（`channels.serverchan.fullMarkdown`，带 64 字卡片预览与 `noip: 1`）**仅适用于 Server酱通道**，其余 7 个通道保持精简摘要。

## 场景 A：首次配置向导

1. 如果用户未指定推送渠道，用 `ask_question` 帮用户快速选通道：
   - `(Recommended) 微信接收 → Server酱 (ServerChan)`（支持 28KB 完整 Markdown 回复直推微信，零装 App）
   - `iPhone / iPad 原生推送 → Bark`（超轻量、低延迟）
   - `跨平台免费推送 → ntfy`（iOS / Android 均支持）
   - `办公群机器人 → 飞书 / 钉钉 / 企业微信`
   - `其他 → Telegram Bot / 自定义 Webhook`
2. 请用户在右侧栏 **Claude Studio → 设置 → 手机推送** 填入凭据、勾选「开启手机推送」。不要让用户在对话中粘贴密钥。需要验证通路时，可由用户点击「发送测试」；这会向所选渠道发送一条真实消息。
3. 顺手确认 3 个实用项：
   - **最短耗时门槛**（`minDurationSec`，默认 `180` 秒 / 3 分钟，短对话不打扰）；
   - **防打扰过滤**：是否仅在后台全空闲时推送（`onlyFullyIdle`，默认开启）、异常报错立即推送（`notifyOnError`，默认开启）、手动停止时不推送（`skipUserCanceled`，默认开启）；
   - 若选了 **Server酱**，确认是否开启「推送完整 Markdown 全文（最高约 28KB）」（默认开启）。

## 场景 B：没收到推送的快速排障清单

按以下顺序逐项检查（只读诊断，不打印明文密钥）：
1. 检查 `~/.gemini/antigravity/plugin_data/agy-claude-studio/notify.json` 是否存在、`enabled` 是否为 `true`、所选通道凭据是否非空。
2. 检查 `~/.gemini/config/plugins/agy-claude-studio/hooks.json` 是否正确指向 `scripts/notify-stop.mjs`。
3. 检查是否命中静默过滤条件：
   - `suppressChildNotifications`（仅推送主会话）默认开启，旧配置缺省也生效。子代理、蜂群工作节点和浏览器子会话命中该过滤时，即使报错也不推送。只有用户确实想接收这些通知时才建议关闭。
   - 本轮任务耗时是否小于 `minDurationSec`（默认 `180s` / 3 分钟）？
   - 是否开启了 `onlyFullyIdle` 而此时仍有子代理或后台任务在运行？
   - 是否为用户手动点击停止（命中 `skipUserCanceled`）或处于 `cooldownSec`（默认 20s）冷却窗口内？
4. `PLUGIN_DATA/notify-state.json` 的时间戳用于冷却，在后台投递前写入，不能证明手机已收到。需要确认通路时，请用户在设置中发送测试并核对是否收到；不要自动发送真实通知。若推送 Telegram / 海外 Webhook 在 Windows 非 TUN 环境下超时，提示补齐 `HTTP_PROXY`、`HTTPS_PROXY`、`NODE_USE_ENV_PROXY=1` 与 `NO_PROXY=localhost,127.0.0.1,::1`（或开启 TUN 模式）。

完成配置或排障时，附上 [Claude Studio](sidecar://agy-claude-studio/studio/) 控制室入口（设置 → 手机推送）。告诉用户下次可输入 `@Claude Studio`（`@[plugin:agy-claude-studio]`）再说要配置的渠道或没收到推送的情况。
