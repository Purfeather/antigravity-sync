# 安全政策 / Security Policy

## 支持的版本 / Supported Versions

目前仅为最新正式发布版本提供安全修复：

| 版本 / Version | 是否提供安全更新 / Supported |
| --- | --- |
| `v2.4.x` (Latest) | ✅ 支持 / Supported |
| `< v2.4.0` | ❌ 不再维护 / Unsupported |

## 如何上报安全漏洞 / Reporting a Vulnerability

Claude Studio 涉及本机 CDP 调试通道、本地 Sidecar HTTP 服务、AI Studio API Key、手机推送 Webhook 与本地脚本执行等敏感边界。

如果你发现了任何安全漏洞（例如凭据泄露、跨源越权访问、命令注入、路径穿越或权限绕过），**请勿通过公开 Issue、PR 或社区群直接披露**。

请通过 GitHub 官方私密通道提交：
- **Private Security Advisory**：[Report a vulnerability](https://github.com/eosglyph/agy-claude-studio/security/advisories/new)

上报时请尽量包含：
1. 影响的 Claude Studio 版本、Antigravity 版本与操作系统；
2. 清晰的复现步骤或最小 PoC；
3. 潜在影响范围（以及如有修复建议，欢迎一并附上）。

## 响应与披露流程 / Response & Disclosure

- 我们通常会在 **72 小时内** 确认收到报告并评估影响范围；
- 确认漏洞后，将优先在私密分支完成修复与回归测试，随新版本正式发布并同步公开致谢（如你希望匿名请提前说明）。

## 安全边界说明 / Security Design Principles

- 本插件仅与本机运行中的 Antigravity 实例及本地回环服务交互，不收集或上报任何遥测数据；
- 用户配置的 AI Studio API Key、手机推送密钥等均隔离存储在本地用户数据目录，绝不注入前端渲染页面。
