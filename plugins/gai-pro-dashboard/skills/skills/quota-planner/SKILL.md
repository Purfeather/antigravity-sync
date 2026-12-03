---
name: quota-planner
description: Query the user's Google AI Pro 6-pool quota dashboard (Antigravity, Gemini CLI, Google Colab, AI Studio credits, Flow/Lyria, Gemini App) before planning heavy AI, coding, GPU, or creative workloads.
---

# Google AI Pro Quota Planner

When the user asks to check their Google AI Pro benefits, open the quota dashboard, or plan how to allocate tasks across Google AI tools:

1. Call `get_quota_summary` (from the `gai-pro-dashboard_gai-pro-dashboard` MCP server) to silently inspect the current remaining quotas, monthly reset deadlines, and pending `$10` AI Studio credit claim status.
2. Call `open_quota_dashboard` when the user wants to visually inspect or edit their Obsidian Mission Control dashboard in the side pane.
3. Use the live quota snapshot to recommend concrete routing:
   - Offload batch scripting / single-file coding to **Gemini CLI** (1,500 reqs/day) when Antigravity 5h window is low.
   - Offload heavy Python / GPU workloads to **Google Colab** (200 CCU/month), especially before monthly reset.
   - Prioritize **Flow / Flow Music (Lyria) / Whisk** monthly credits before month-end reset; remind the user that **AI Studio `$10`/mo credits** accumulate for 12 months and do not need to be rushed before month-end.
