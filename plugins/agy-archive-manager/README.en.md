# agy-archive-manager

[简体中文](./README.md) · **English**

**Archive Manager Plugin for Google Antigravity** — natively embedded inside Antigravity **Settings → Local Extensions**. Inspect archived conversations at a glance, track archived days and local disk usage, batch unarchive or permanently clean local files, and configure scheduled auto-cleanup with built-in safeguards.

---

## Features

- **Native Settings Integration**: Injects cleanly into Antigravity **Settings → Local Extensions** via CDP + Shadow DOM, matching native light/dark themes without cluttering the left sidebar.
- **Accurate Archived-Day Tracking**: Continuously observes newly archived conversations in the background, backfills pre-existing archives from annotation file timestamps or last update times, and resets tracking when unarchived.
- **Disk Usage & Quick Preview**: Calculates local disk usage across `brain/`, `conversations/`, and `annotations/`, and displays a quick transcript summary before deletion.
- **Search, Filter & Batch Actions**: Search by title/summary/ID, filter by archived age (`>=7d`, `>=30d`, `>=90d`), sort by age/size/time, select overdue items with one click, and batch **Unarchive** or **Delete** with confirmation.
- **Scheduled Auto-Cleanup (Safe by Default)**:
  - **Disabled by default**; opt-in via the cleanup settings modal.
  - Configurable retention days (default `30` days) and check interval (default `24` hours).
  - Automatically skips **Starred**, **Pinned**, and **Running** conversations.
  - Includes a dry-run preview list, manual run button, and history of the last 50 cleanup runs.
- **MCP Tools & Natural Language Skill**: Query, unarchive, or clean up archived conversations directly from chat.

---

## Installation

### Option 1: AGY Market (Recommended)
Install directly from AGY Market using the repository URL:
```text
https://github.com/Alwayslikehaimeng/agy-archive-manager
```

### Option 2: Manual Clone
```bash
git clone https://github.com/Alwayslikehaimeng/agy-archive-manager.git ~/.gemini/config/plugins/archive-manager
```
Windows PowerShell:
```powershell
git clone https://github.com/Alwayslikehaimeng/agy-archive-manager.git "$env:USERPROFILE\.gemini\config\plugins\archive-manager"
```

---

## Safety FAQ

**Does permanent deletion touch files in my workspace or projects?**
- **No.** Project source code and files in your workspaces are never touched.
- Permanent deletion only calls `DeleteConversation` and cleans conversation-internal storage under `~/.gemini/antigravity/` (`brain/<id>/`, `conversations/<id>.*`, `annotations/<id>.pbtxt`).

## Testing

Zero runtime dependencies (Node.js >= 20):
```bash
node --test sidecars/archive_manager/test/archive_manager.test.mjs
```

## License

[MIT](./LICENSE)
