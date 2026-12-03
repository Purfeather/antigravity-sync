---
name: quota-planner
description: Query the user's Google AI Pro 5-pool quota dashboard (Antigravity / Agy CLI, Google Colab, AI Studio credits, Flow/Lyria, Gemini App) before planning heavy AI, coding, GPU, or creative workloads, and surface the UI plugin panel pill.
---

# Google AI Pro Quota Planner

When the user asks to check their Google AI Pro benefits, open the quota dashboard, or plan how to allocate tasks across Google AI tools:

1. Run the local read-only summary script via `run_command` to inspect the live 5-pool quotas (pass `--refresh` if the user asks to refresh `agy` / `colab` CLIs first):
   ```powershell
   node "$HOME\.gemini\config\plugins\gai-pro-dashboard\dist\server\cli-summary.js"
   ```
2. Surface the clickable UI plugin pill so the user can open/toggle the Obsidian Mission Control side pane in one click:
   ```markdown
   [AI Pro 额度](sidecar://gai-pro-dashboard/dashboard/)
   ```
3. Use the live quota snapshot to recommend concrete routing:
   - Track **Antigravity (IDE & Agy CLI)** 5h rolling and weekly limits (shared when calling `agy` CLI from third-party agents); offload lightweight API/chat/RP workloads to **AI Studio** (Free Tier or `$10`/month cumulative credits).
   - Offload heavy Python / GPU workloads to **Google Colab** (200 CCU/month), especially before monthly reset.
   - Prioritize **Flow / Flow Music (Lyria) / Whisk** monthly credits before month-end reset; remind the user that **AI Studio `$10`/mo credits** accumulate for 12 months and do not need to be rushed before month-end.
