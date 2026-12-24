export function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  return `${(bytes / Math.pow(1024, i)).toFixed(i > 1 ? 2 : 0)} ${units[i] || 'TB'}`;
}

export const UI_STYLES = `
  :host, :root {
    --am-bg: var(--color-background-primary, #faf9f6);
    --am-surface: var(--color-background-secondary, #ffffff);
    --am-surface-subtle: var(--color-background-tertiary, #f3f2ee);
    --am-surface-hover: rgba(128, 128, 128, 0.08);
    --am-text: var(--color-text-primary, #1f1f1f);
    --am-text-muted: var(--color-text-secondary, #6b6b6b);
    --am-border: var(--color-border-primary, rgba(0, 0, 0, 0.1));
    --am-accent: #2563eb;
    --am-accent-soft: rgba(37, 99, 235, 0.1);
    --am-danger: #dc2626;
    --am-danger-hover: #b91c1c;
    --am-danger-soft: rgba(220, 38, 38, 0.08);
    --am-success: #16a34a;
    --am-success-soft: rgba(22, 163, 74, 0.1);
    --am-warning: #d97706;
    --am-warning-soft: rgba(217, 119, 6, 0.1);
    --am-font: var(--font-sans, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei UI", sans-serif);
  }

  :host([data-theme="dark"]), :root[data-theme="dark"] {
    --am-bg: var(--color-background-primary, #141417);
    --am-surface: var(--color-background-secondary, #1c1c21);
    --am-surface-subtle: var(--color-background-tertiary, #24242b);
    --am-surface-hover: rgba(255, 255, 255, 0.06);
    --am-text: var(--color-text-primary, #f4f4f5);
    --am-text-muted: var(--color-text-secondary, #a1a1aa);
    --am-border: var(--color-border-primary, rgba(255, 255, 255, 0.1));
    --am-accent: #38bdf8;
    --am-accent-soft: rgba(56, 189, 248, 0.14);
    --am-danger: #ef4444;
    --am-danger-hover: #dc2626;
    --am-danger-soft: rgba(239, 68, 68, 0.14);
    --am-success: #22c55e;
    --am-success-soft: rgba(34, 197, 94, 0.14);
    --am-warning: #f59e0b;
    --am-warning-soft: rgba(245, 158, 11, 0.14);
  }

  * { box-sizing: border-box; margin: 0; padding: 0; }
  body, .am-root {
    background: var(--am-bg);
    color: var(--am-text);
    font-family: var(--am-font);
    font-size: 13px;
    line-height: 1.5;
    min-height: 100%;
  }
  .am-root {
    min-width: 0;
    padding: 24px min(5%, 28px);
    overflow-wrap: anywhere;
  }

  .am-wrap {
    width: 100%;
    max-width: 820px;
    margin: 0 auto;
  }

  .header {
    display: flex;
    align-items: center;
    gap: 8px 12px;
    padding-bottom: 16px;
    border-bottom: 1px solid var(--am-border);
    margin-bottom: 16px;
    flex-wrap: wrap;
  }

  .title-block, #sessionStats { display: contents; }
  .title-block > .title-sub { order: 2; flex: 1 0 100%; min-width: 0; }
  .header-actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    margin-inline-start: auto;
    max-width: 100%;
    gap: 8px;
  }

  .title-block h2 {
    font-size: 18px;
    font-weight: 600;
    color: var(--am-text);
    letter-spacing: -0.01em;
  }

  .title-sub {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    font-size: 12px;
    color: var(--am-text-muted);
  }

  .stats-pill {
    max-width: 100%;
    flex-wrap: wrap;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    background: var(--am-surface-subtle);
    border: 1px solid var(--am-border);
    padding: 2px 9px;
    border-radius: 9999px;
    font-size: 12px;
    color: var(--am-text-muted);
  }

  .stats-pill strong { color: var(--am-text); font-weight: 600; }

  .am-root [hidden], #sessionStats[hidden] { display: none; }
  .view-tabs {
    display: inline-flex;
    max-width: 100%;
    flex-wrap: wrap;
    gap: 4px;
    padding: 3px;
    margin-bottom: 14px;
    background: var(--am-surface-subtle);
    border-radius: 10px;
  }
  .view-tabs .btn { background: transparent; border-color: transparent; color: var(--am-text-muted); }
  .view-tabs .btn[aria-pressed="true"] {
    background: var(--am-surface);
    border-color: var(--am-border);
    color: var(--am-text);
    font-weight: 600;
  }

  .toast {
    display: none;
    margin-bottom: 12px;
    padding: 8px 12px;
    border-radius: 8px;
    font-size: 12px;
    border: 1px solid var(--am-border);
    background: var(--am-surface);
    color: var(--am-text);
  }
  .toast.show { display: block; }
  .toast.success { border-color: var(--am-success); background: var(--am-success-soft); color: var(--am-success); }
  .toast.error { border-color: var(--am-danger); background: var(--am-danger-soft); color: var(--am-danger); }

  .icon {
    width: 14px;
    height: 14px;
    flex-shrink: 0;
    display: inline-block;
  }

  .btn {
    display: inline-flex;
    max-width: 100%;
    align-items: center;
    justify-content: center;
    gap: 5px;
    padding: 6px 12px;
    border-radius: 8px;
    font-size: 12px;
    font-weight: 500;
    cursor: pointer;
    border: 1px solid var(--am-border);
    background: var(--am-surface);
    color: var(--am-text);
    transition: background 0.15s ease, border-color 0.15s ease, opacity 0.15s ease;
    white-space: nowrap;
  }
  .btn:hover:not(:disabled) { background: var(--am-surface-hover); }
  .btn:disabled { opacity: 0.45; cursor: not-allowed; }
  .btn-primary { background: var(--am-text); color: var(--am-bg); border-color: var(--am-text); }
  .btn-primary:hover:not(:disabled) { opacity: 0.88; background: var(--am-text); }
  .btn-secondary { background: var(--am-surface); color: var(--am-text); border-color: var(--am-border); }
  .btn-danger { background: var(--am-danger); color: #fff; border-color: var(--am-danger); }
  .btn-danger:hover:not(:disabled) { background: var(--am-danger-hover); }
  .btn-danger-ghost { background: transparent; color: var(--am-danger); border-color: var(--am-border); }
  .btn-danger-ghost:hover:not(:disabled) { background: var(--am-danger-soft); border-color: var(--am-danger); }
  .btn-sm { padding: 4px 9px; font-size: 12px; border-radius: 7px; }

  .toolbar {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin-bottom: 14px;
    background: var(--am-surface);
    padding: 10px 12px;
    border-radius: 10px;
    border: 1px solid var(--am-border);
  }

  .toolbar-row {
    display: flex;
    align-items: center;
    justify-content: flex-start;
    gap: 6px;
    flex-wrap: wrap;
    min-width: 0;
  }
  .toolbar-row > * { max-width: 100%; }
  .toolbar-row input[type="text"] { flex: 1 1 112px; min-width: 0; max-width: min(176px, 100%); }
  .toolbar-row select { min-width: 0; padding-inline: 5px; }
  #sessionParentStatus { field-sizing: content; }
  .toolbar-row .btn { padding-inline: 7px; }
  .toolbar-hint { font-size: 11px; color: var(--am-text-muted); }
  .selection-size { font-size: 12px; font-variant-numeric: tabular-nums; }

  input[type="text"], select, input[type="number"] {
    background: var(--am-bg);
    border: 1px solid var(--am-border);
    color: var(--am-text);
    padding: 5px 9px;
    border-radius: 7px;
    font-size: 12px;
    outline: none;
  }
  input[type="text"]:focus, select:focus, input[type="number"]:focus {
    border-color: var(--am-accent);
  }

  .list-container {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .group-tools, .group-head, .group-toggle, .group-line {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  .group-tools {
    justify-content: space-between;
    flex-wrap: wrap;
    margin: 0 2px 8px;
    font-size: 12px;
    color: var(--am-text-muted);
  }
  .session-group {
    min-width: 0;
    background: var(--am-surface);
    border: 1px solid var(--am-border);
    border-radius: 10px;
  }
  .group-head { padding: 0 12px; }
  .group-head:hover { background: var(--am-surface-hover); border-radius: 10px; }
  .group-toggle {
    flex: 1;
    text-align: left;
    background: transparent;
    border: none;
    font: inherit;
    color: inherit;
    cursor: pointer;
    padding: 11px 0;
  }
  .group-toggle[aria-expanded="true"] .icon { transform: rotate(90deg); }
  .group-info { min-width: 0; flex: 1; }
  .group-line { flex-wrap: wrap; gap: 5px 8px; }
  .group-line .card-title {
    max-width: 100%;
    white-space: normal;
    overflow-wrap: anywhere;
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
  }
  .group-line .badge-size { margin-inline-start: auto; }
  .group-summary { display: block; color: var(--am-text-muted); font-size: 12px; margin-top: 4px; }
  .group-children {
    padding: 8px;
    background: var(--am-surface-subtle);
    border-top: 1px solid var(--am-border);
    border-radius: 0 0 10px 10px;
  }

  .card {
    background: var(--am-surface);
    border: 1px solid var(--am-border);
    border-radius: 10px;
    padding: 12px 14px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    transition: border-color 0.15s ease;
  }
  .card:hover { border-color: var(--am-text-muted); }

  .card-header {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px 12px;
  }

  .card-title-row {
    display: flex;
    align-items: center;
    gap: 8px;
    flex: 1 1 180px;
    min-width: 0;
  }
  label.card-title-row { cursor: pointer; }
  .card-badges {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    margin-inline-start: auto;
  }

  .card-title {
    font-size: 13px;
    font-weight: 600;
    color: var(--am-text);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .badge {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    padding: 2px 7px;
    border-radius: 9999px;
    font-size: 11px;
    font-weight: 500;
    white-space: nowrap;
  }
  .badge-days { background: var(--am-accent-soft); color: var(--am-accent); }
  .badge-size, .badge-neutral { background: var(--am-surface-subtle); color: var(--am-text-muted); }
  .badge-star { background: var(--am-warning-soft); color: var(--am-warning); }
  .badge-pin { background: var(--am-success-soft); color: var(--am-success); }

  .card-preview {
    font-size: 12px;
    color: var(--am-text-muted);
    line-height: 1.5;
    background: var(--am-surface-subtle);
    padding: 7px 10px;
    border-radius: 7px;
    word-break: break-word;
  }
  .card-preview-text {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 3;
    overflow: hidden;
  }

  .card-footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: 11px;
    color: var(--am-text-muted);
    padding-top: 6px;
    border-top: 1px solid var(--am-border);
    gap: 8px;
    flex-wrap: wrap;
  }

  .card-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }

  .modal-overlay {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.45);
    backdrop-filter: blur(2px);
    display: none;
    align-items: center;
    justify-content: center;
    z-index: 1000;
  }
  .modal-overlay.active { display: flex; }

  .modal {
    background: var(--am-surface);
    border: 1px solid var(--am-border);
    border-radius: 12px;
    width: min(480px, calc(100vw - 32px));
    max-height: 85vh;
    display: flex;
    flex-direction: column;
    box-shadow: 0 20px 40px rgba(0, 0, 0, 0.2);
  }

  .modal-header {
    padding: 14px 16px;
    border-bottom: 1px solid var(--am-border);
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .modal-body {
    padding: 16px;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .modal-footer {
    padding: 12px 16px;
    border-top: 1px solid var(--am-border);
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 8px;
  }

  .form-group {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .form-group label {
    font-size: 12px;
    font-weight: 500;
    color: var(--am-text);
  }
  .form-group .hint {
    font-size: 11px;
    color: var(--am-text-muted);
  }
  .form-check {
    display: flex;
    align-items: center;
    gap: 7px;
    font-size: 12px;
    cursor: pointer;
    color: var(--am-text);
  }

  .empty-state {
    text-align: center;
    padding: 56px 16px;
    color: var(--am-text-muted);
    background: var(--am-surface);
    border: 1px dashed var(--am-border);
    border-radius: 10px;
  }

  .danger-tip {
    background: var(--am-danger-soft);
    border: 1px solid var(--am-danger);
    color: var(--am-danger);
    padding: 10px 12px;
    border-radius: 8px;
    font-size: 12px;
  }
`;

const SVG_SETTINGS = '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>';
const SVG_REFRESH = '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36L21 8"/><path d="M21 3v5h-5"/></svg>';
const SVG_CLOSE = '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>';

export const UI_MARKUP = `
<div class="am-root">
  <div class="am-wrap">
    <div class="view-tabs" role="group" aria-label="管理视图">
      <button class="btn" id="tabArchived" aria-pressed="true" aria-controls="archiveView">已归档对话</button>
      <button class="btn" id="tabSubagents" aria-pressed="false" aria-controls="subagentView">子代理清理</button>
    </div>
    <div class="header">
      <div class="title-block">
        <h2 id="viewTitle">归档管理</h2>
        <div class="title-sub">
          <span class="stats-pill" id="statsPill">已归档 <strong id="statCount">0</strong> 篇 · 占用 <strong id="statSize">0 B</strong></span>
          <span class="title-sub" id="sessionStats" hidden></span>
          <span class="stats-pill" id="autoStatusPill">定期清理：关闭</span>
        </div>
      </div>
      <div class="header-actions">
        <button class="btn btn-secondary btn-sm" id="btnSettings">${SVG_SETTINGS}定期清理设置</button>
        <button class="btn btn-secondary btn-sm" id="btnRefresh">${SVG_REFRESH}刷新</button>
      </div>
    </div>

    <div class="toast" id="toastBar" role="status"></div>

    <section id="archiveView">
      <div class="toolbar">
        <div class="toolbar-row">
          <input type="text" id="searchInput" placeholder="搜索标题、摘要或 ID...">
          <select id="filterDays">
            <option value="0">全部天数</option>
            <option value="7">≥ 7 天</option>
            <option value="30">≥ 30 天</option>
            <option value="90">≥ 90 天</option>
          </select>
          <select id="sortBy">
            <option value="days_desc">归档天数（从久到近）</option>
            <option value="days_asc">归档天数（从近到久）</option>
            <option value="size_desc">占用空间（从大到小）</option>
            <option value="time_desc">最后更新时间</option>
          </select>
        </div>
        <div class="toolbar-row">
          <label class="form-check">
            <input type="checkbox" id="selectAllCheckbox"> 全选
          </label>
          <button class="btn btn-secondary btn-sm" id="btnSelectOverdue">选中 &gt;30天</button>
          <button class="btn btn-primary btn-sm" id="btnBatchUnarchive" disabled>批量回档 (<span id="batchCountUnarchive">0</span>)</button>
          <button class="btn btn-danger btn-sm" id="btnBatchDelete" disabled>批量删除 (<span id="batchCountDelete">0</span>)</button>
        </div>
      </div>

      <div id="listContainer" class="list-container">
        <div class="empty-state">正在加载归档对话...</div>
      </div>
    </section>
    <section id="subagentView" hidden>
      <div class="toolbar">
        <div class="toolbar-row">
          <input type="text" id="sessionSearch" placeholder="搜索任务或 ID…" title="搜索任务、父对话、工作区或 ID" aria-label="搜索任务、父对话、工作区或 ID">
          <select id="sessionKind" aria-label="子代理分类">
            <option value="">全部子代理</option>
            <option value="system">普通子代理</option>
            <option value="system_sdk">SDK 子代理</option>
            <option value="orphan_brain">孤儿目录</option>
          </select>
          <select id="sessionParentStatus" aria-label="主对话状态">
            <option value="all">全部主对话状态</option>
            <option value="priority">可优先清理（已归档/已删除）</option>
            <option value="archived">主对话已归档</option>
            <option value="missing">主对话已删除</option>
            <option value="active">主对话进行中</option>
            <option value="unknown">来源未知</option>
          </select>
          <select id="sessionAge" aria-label="距最后活跃时间">
            <option value="0">全部时长</option>
            <option value="6">≥ 6 小时</option>
            <option value="24">≥ 24 小时</option>
            <option value="168">≥ 7 天</option>
          </select>
          <select id="sessionSort" aria-label="子代理排序">
            <option value="size_desc">整组占用从大到小</option>
            <option value="time_asc">组内最新活跃从久到近</option>
            <option value="time_desc">组内最新活跃从近到久</option>
          </select>
        </div>
        <div class="toolbar-row">
          <button class="btn btn-secondary btn-sm" id="btnSelectSessions">勾选符合项</button>
          <button class="btn btn-secondary btn-sm" id="btnClearSessions" disabled>取消选择</button>
          <button class="btn btn-primary btn-sm" id="btnDeleteSessions" disabled>移入回收站 (0)</button>
          <span class="selection-size" id="sessionSize" title="清空系统回收站后预计释放的空间" aria-live="polite" hidden></span>
          <span class="toolbar-hint">组内勾选仅作用于筛选结果。勾选符合项会跳过进行中的主对话。</span>
        </div>
      </div>
      <div class="group-tools">
        <span id="groupStats"></span>
        <button class="btn btn-secondary btn-sm" id="btnToggleGroups" disabled>全部展开</button>
      </div>
      <div id="sessionList" class="list-container"></div>
    </section>
  </div>

  <div class="modal-overlay" id="deleteModal">
    <div class="modal">
      <div class="modal-header">
        <h3 id="deleteModalTitle" style="font-size:14px;font-weight:600;color:var(--am-danger);">确认彻底删除</h3>
        <button class="btn btn-secondary btn-sm" id="btnCloseDeleteModal" aria-label="关闭">${SVG_CLOSE}</button>
      </div>
      <div class="modal-body">
        <div class="danger-tip" id="archiveDeleteTip">
          <strong>此操作不可逆。</strong>将从 Antigravity 会话列表中移除，并直接删除本地磁盘文件（包含 brain 目录、运行日志及元数据）。
        </div>
        <div class="card-preview" id="sessionTrashTip" hidden>
          <strong>可从系统回收站还原。</strong>请一并还原同一 ID 的目录和文件。移入回收站通常不会立即释放磁盘空间。回收失败时不会改为永久删除。
        </div>
        <div id="activeParentNotice" role="status" hidden></div>
        <div style="font-size:12px;">
          <span id="deleteActionLabel">待删除</span> <strong id="deleteModalCount">0</strong> 项 · <span id="deleteSizeLabel">预计释放空间</span> <strong id="deleteModalSize" style="color:var(--am-success);">0 B</strong>
        </div>
        <div id="deleteModalItems" style="max-height:150px;overflow-y:auto;font-size:12px;color:var(--am-text-muted);border:1px solid var(--am-border);border-radius:8px;padding:8px 10px;background:var(--am-surface-subtle);"></div>
      </div>
      <div class="modal-footer">
        <button class="btn btn-secondary btn-sm" id="btnCancelDelete">取消</button>
        <button class="btn btn-danger btn-sm" id="btnConfirmDelete">确认永久删除</button>
      </div>
    </div>
  </div>

  <div class="modal-overlay" id="settingsModal">
    <div class="modal">
      <div class="modal-header">
        <h3 style="font-size:14px;font-weight:600;">定期自动清理设置</h3>
        <button class="btn btn-secondary btn-sm" id="btnCloseSettingsModal" aria-label="关闭">${SVG_CLOSE}</button>
      </div>
      <div class="modal-body">
        <div class="form-group">
          <label class="form-check">
            <input type="checkbox" id="cfgAutoEnabled"> 启用过期归档自动清理
          </label>
          <span class="hint">默认关闭。开启后，后台将按设定周期自动清理超出保留天数的已归档对话。</span>
        </div>
        <div class="form-group">
          <label>归档保留天数（超出此天数将被清理）</label>
          <input type="number" id="cfgRetentionDays" min="1" max="3650" value="30">
          <span class="hint">默认 30 天。</span>
        </div>
        <div class="form-group">
          <label>自动检查周期（小时）</label>
          <input type="number" id="cfgCheckInterval" min="1" max="720" value="24">
          <span class="hint">默认每 24 小时检查一次。</span>
        </div>
        <div class="form-group">
          <label class="form-check">
            <input type="checkbox" id="cfgSkipStarred" checked> 自动跳过已星标（Starred）的对话
          </label>
        </div>
        <div class="form-group">
          <label class="form-check">
            <input type="checkbox" id="cfgSkipPinned" checked> 自动跳过已置顶（Pinned）的对话
          </label>
        </div>
        <div style="margin-top:4px;display:flex;gap:8px;flex-wrap:wrap;">
          <button class="btn btn-secondary btn-sm" id="btnPreviewCleanup">预览归档清单</button>
          <button class="btn btn-danger-ghost btn-sm" id="btnRunCleanupNow">立即清理过期归档</button>
        </div>
        <div id="cleanupPreviewResult" style="display:none;font-size:12px;padding:8px 10px;border-radius:8px;background:var(--am-surface-subtle);border:1px solid var(--am-border);"></div>
        <div class="form-group" style="border-top:1px solid var(--am-border);padding-top:12px;">
          <label class="form-check">
            <input type="checkbox" id="cfgSubagentEnabled"> 子代理定期清理
          </label>
          <label for="cfgSubagentHours">子代理保留小时数（1–8760）</label>
          <input type="number" id="cfgSubagentHours" min="1" max="8760" required value="24">
          <label class="form-check">
            <input type="checkbox" id="cfgIncludeSdk" checked> 包含 SDK / Swarm 子代理
          </label>
          <label class="form-check">
            <input type="checkbox" id="cfgSkipActiveParents" checked> 跳过进行中主对话的子代理
          </label>
          <span class="hint">默认关闭，与归档共用检查周期。过期子代理将移入系统回收站，可从回收站还原。至少保护最近 6 小时的会话，始终跳过运行中的会话和孤儿目录。</span>
        </div>
        <div id="cleanupLogsBox" style="font-size:11px;color:var(--am-text-muted);border-top:1px solid var(--am-border);padding-top:8px;"></div>
      </div>
      <div class="modal-footer">
        <button class="btn btn-secondary btn-sm" id="btnCancelSettings">关闭</button>
        <button class="btn btn-primary btn-sm" id="btnSaveSettings">保存设置</button>
      </div>
    </div>
  </div>
</div>
`;

// Self-contained UI controller; works in both `document` and `ShadowRoot`
export function initArchiveManagerUI(root, rpc) {
  let conversations = [];
  let selectedIds = new Set();
  let pendingDeleteIds = [];
  let pendingSessionKinds = null;
  let pendingParentStatuses = null;
  let pendingParentIds = null;
  let sessionView = false;
  let sessions = [];
  let sessionRequest = 0;
  const sessionIds = new Set();
  const expandedGroups = new Set();
  let sessionGroups = new Map();
  const labels = { system: '普通子代理', system_sdk: 'SDK 子代理', orphan_brain: '孤儿目录' };
  const parentLabels = { active: '主对话进行中', archived: '主对话已归档', missing: '主对话已删除', unknown: '来源未知' };
  let currentSettings = { autoCleanupEnabled: false, retentionDays: 30 };
  let confirmRunCleanup = false;
  const $ = (id) => root.getElementById(id);

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatBytes(bytes) {
    if (!bytes || bytes <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(1024));
    return (bytes / Math.pow(1024, i)).toFixed(i > 1 ? 2 : 0) + ' ' + (units[i] || 'TB');
  }

  let toastTimer = null;
  function showToast(msg, type = '') {
    const bar = $('toastBar');
    if (!bar) return;
    bar.textContent = msg;
    bar.className = 'toast show ' + type;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { bar.className = 'toast'; }, 4000);
  }

  function renderAutoStatus() {
    const pill = $('autoStatusPill');
    if (!pill) return;
    if (sessionView) {
      pill.textContent = currentSettings.subagentAutoCleanupEnabled
        ? '定期清理已开启 · 保留 ' + Math.max(6, currentSettings.subagentRetentionHours) + ' 小时'
        : '定期清理已关闭';
    } else if (currentSettings.autoCleanupEnabled) {
      pill.innerHTML = '定期清理：<strong style="color:var(--am-success);">已开启（>' + Number(currentSettings.retentionDays || 30) + ' 天）</strong>';
    } else {
      pill.textContent = '定期清理：关闭';
    }
  }

  async function loadData() {
    try {
      const [res, settings] = await Promise.all([
        rpc('/api/archived', 'GET'),
        rpc('/api/settings', 'GET').catch(() => currentSettings),
      ]);
      conversations = Array.isArray(res) ? res : (res?.items || []);
      if (settings && typeof settings === 'object') {
        currentSettings = settings;
        renderAutoStatus();
      }
      renderList();
    } catch (e) {
      $('listContainer').innerHTML = '<div class="empty-state" style="color:var(--am-danger);">加载失败：' + escapeHtml(e.message) + '</div>';
    }
  }

  function updateSessionBar() {
    let bytes = 0;
    let hidden = 0;
    const matches = sessionFilter();
    for (const item of sessions) {
      if (!sessionIds.has(item.id)) continue;
      bytes += item.diskBytes;
      if (!matches(item)) hidden++;
    }
    $('sessionSize').hidden = !sessionIds.size;
    $('sessionSize').textContent = '清空后预计释放 ' + formatBytes(bytes) + (hidden ? '（含隐藏的 ' + hidden + ' 项）' : '');
    $('btnDeleteSessions').textContent = '移入回收站 (' + sessionIds.size + ')';
    $('btnDeleteSessions').disabled = $('btnClearSessions').disabled = !sessionIds.size;
  }

  function sessionFilter() {
    const kind = $('sessionKind').value;
    const parent = $('sessionParentStatus').value || 'all';
    const age = Number($('sessionAge').value || 0);
    const search = ($('sessionSearch').value || '').trim().toLowerCase();
    return (item) => {
      if ((kind && item.kind !== kind) || item.ageHours < age) return false;
      if (parent === 'priority') {
        if (!['archived', 'missing'].includes(item.parentStatus)) return false;
      } else if (parent !== 'all' && item.parentStatus !== parent) return false;
      return !search || [item.title, item.preview, item.workspace, item.parentTitle, item.id, item.parentId, item.directParentId]
        .some((value) => value && value.toLowerCase().includes(search));
    };
  }

  function canQuickSelect(item) {
    return !item.protected && item.kind !== 'orphan_brain' && item.parentStatus !== 'active';
  }

  function renderSessionItems(items) {
    return items.map((item) => {
      const id = escapeHtml(item.id);
      const title = escapeHtml(item.title);
      const preview = escapeHtml(item.preview);
      const parent = item.parentTitle || item.parentId?.slice(0, 8);
      const source = parent ? '来自主对话：' + parent : item.kind === 'orphan_brain' ? '本地 brain 目录' : labels[item.kind];
      const details = ['ID: ' + id.slice(0, 8), escapeHtml(source)];
      if (item.depth > 1) details.push('嵌套子代理 · 第 ' + item.depth + ' 层 · 上级 ' + escapeHtml(item.directParentId.slice(0, 8)));
      if (item.workspace) details.push('工作区：' + escapeHtml(item.workspace));
      details.push('最后活跃 ' + escapeHtml(new Date(item.lastActiveAtMs).toLocaleString()));
      const badge = item.kind === 'system_sdk' ? 'badge-pin' : item.kind === 'system' ? 'badge-days' : 'badge-size';
      const parentBadge = item.parentStatus === 'active' ? 'badge-pin' : item.parentStatus === 'archived' ? 'badge-days' : 'badge-size';
      return '<div class="card" data-id="' + id + '">' +
        '<div class="card-header">' +
          '<label class="card-title-row">' +
            '<input type="checkbox" data-id="' + id + '"' + (item.protected ? ' disabled' : sessionIds.has(item.id) ? ' checked' : '') + '>' +
            '<span class="badge ' + badge + '">' + labels[item.kind] + '</span>' +
            '<span class="card-title" title="' + title + '">' + title + '</span>' +
          '</label>' +
          '<div class="card-badges">' +
            '<span class="badge ' + parentBadge + '">' + parentLabels[item.parentStatus] + '</span>' +
            (item.protected ? '<span class="badge badge-star">受保护</span>' : '') +
            '<span class="badge badge-size">' + formatBytes(item.diskBytes) + '</span>' +
          '</div>' +
        '</div>' +
        '<div class="card-preview"><span class="card-preview-text" title="' + preview + '">' + preview + '</span></div>' +
        '<div class="card-footer">' +
          '<span title="' + id + '">' + details.join(' · ') + '</span>' +
          (item.protected ? '<span>' + escapeHtml(item.protectedReason) + '</span>' : '') +
        '</div></div>';
    }).join('');
  }

  function groupTitle(item) {
    if (item.kind === 'orphan_brain') return '孤儿目录（仅手动勾选）';
    if (!item.parentId || item.parentStatus === 'unknown') return '来源未知子代理';
    const prefix = item.parentStatus === 'missing' ? '已删除主对话 ' : '主对话 ';
    return item.parentTitle || prefix + item.parentId.slice(0, 8);
  }

  function buildGroups() {
    const matches = sessionFilter();
    const groups = new Map();
    for (const item of sessions) {
      const orphan = item.kind === 'orphan_brain';
      const key = orphan ? 'orphan_brain' : item.parentStatus === 'unknown' ? 'unknown' : item.parentId;
      if (!groups.has(key)) {
        groups.set(key, {
          key, title: groupTitle(item), status: item.parentStatus, orphan,
          total: 0, diskBytes: 0, lastActiveAtMs: 0, items: [], selectable: [],
        });
      }
      const group = groups.get(key);
      group.total++;
      group.diskBytes += item.diskBytes;
      group.lastActiveAtMs = Math.max(group.lastActiveAtMs, item.lastActiveAtMs);
      if (!matches(item)) continue;
      group.items.push(item);
      if (!item.protected && !orphan) group.selectable.push(item);
    }
    const sort = $('sessionSort').value;
    const compare = (a, b) => {
      if (sort === 'time_asc') return a.lastActiveAtMs - b.lastActiveAtMs;
      if (sort === 'time_desc') return b.lastActiveAtMs - a.lastActiveAtMs;
      return b.diskBytes - a.diskBytes;
    };
    const visible = [...groups.values()].filter((group) => group.items.length).sort(compare);
    for (const group of visible) group.items.sort(compare);
    return new Map(visible.map((group) => [group.key, group]));
  }

  function updateGroupChecks() {
    for (const checkbox of $('sessionList').querySelectorAll('[data-group-check]')) {
      const group = sessionGroups.get(checkbox.dataset.groupCheck);
      const count = group.selectable.filter((item) => sessionIds.has(item.id)).length;
      checkbox.checked = count > 0 && count === group.selectable.length;
      checkbox.indeterminate = count > 0 && !checkbox.checked;
    }
    updateSessionBar();
  }

  function renderGroup(group) {
    const key = escapeHtml(group.key);
    const title = escapeHtml(group.title);
    const open = expandedGroups.has(group.key);
    const statusClass = group.status === 'active' ? 'badge-pin' : group.status === 'archived' ? 'badge-days' : 'badge-neutral';
    const protectedCount = group.items.filter((item) => item.protected).length;
    const summary = ['共 ' + group.total + (group.orphan ? ' 个目录' : ' 个子代理')];
    if (group.items.length < group.total) summary.push('匹配 ' + group.items.length + ' 个');
    summary.push((group.orphan ? '可手选 ' : '可清理 ') + (group.items.length - protectedCount) + ' 个', '受保护 ' + protectedCount + ' 个');
    return '<section class="session-group" data-group="' + key + '">' +
      '<div class="group-head">' +
        '<input type="checkbox" data-group-check="' + key + '" aria-label="勾选 ' + title + ' 中符合筛选的可清理项"' +
          (group.selectable.length ? '' : ' disabled') + '>' +
        '<button type="button" class="group-toggle" data-toggle-group="' + key + '" aria-expanded="' + open + '">' +
          '<svg class="icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="m6 3 5 5-5 5"/></svg>' +
          '<span class="group-info">' +
            '<span class="group-line">' +
              '<span class="card-title" title="' + title + '">' + title + '</span>' +
              '<span class="badge ' + statusClass + '">' + parentLabels[group.status] + '</span>' +
              '<span class="badge badge-size" title="整组占用">' + formatBytes(group.diskBytes) + '</span>' +
            '</span>' +
            '<span class="group-summary">' + summary.join(' · ') + '</span>' +
          '</span>' +
        '</button>' +
      '</div>' +
      (open ? '<div class="list-container group-children">' + renderSessionItems(group.items) + '</div>' : '') +
    '</section>';
  }

  function renderSessions() {
    sessionGroups = buildGroups();
    const groups = [...sessionGroups.values()];
    const count = groups.reduce((n, group) => n + group.items.length, 0);
    $('groupStats').textContent = groups.length + ' 组 · ' + count + ' 项';
    $('btnToggleGroups').disabled = !groups.length;
    $('btnToggleGroups').textContent = groups.length && groups.every((group) => expandedGroups.has(group.key)) ? '全部折叠' : '全部展开';
    $('btnSelectSessions').disabled = !groups.some((group) => group.items.some(canQuickSelect));
    $('sessionList').innerHTML = groups.map(renderGroup).join('') ||
      '<div class="empty-state">' + (sessions.length ? '没有符合筛选条件的条目。' : '目前没有子代理或孤儿目录。') + '</div>';
    updateGroupChecks();
  }

  async function loadSessions() {
    const request = ++sessionRequest;
    sessions = [];
    sessionIds.clear();
    sessionGroups.clear();
    expandedGroups.clear();
    $('groupStats').textContent = '';
    $('btnToggleGroups').disabled = true;
    $('btnSelectSessions').disabled = true;
    updateSessionBar();
    $('sessionStats').textContent = '';
    $('sessionList').innerHTML = '<div class="empty-state">正在检查会话身份和磁盘占用…</div>';
    try {
      const [res, settings] = await Promise.all([rpc('/api/subagents', 'GET'), rpc('/api/settings', 'GET')]);
      if (request !== sessionRequest) return;
      currentSettings = settings;
      renderAutoStatus();
      sessions = res.items;
      $('sessionStats').innerHTML = Object.keys(labels).map((kind) =>
        '<span class="stats-pill">' + labels[kind] + ' <strong>' + Number(res.counts[kind]) + '</strong></span>'
      ).join('') + '<span class="stats-pill">共占用 <strong>' + (res.totalBytes / 1048576).toFixed(2) + ' MB</strong></span>';
      renderSessions();
    } catch (e) {
      if (request === sessionRequest) $('sessionList').innerHTML = '<div class="empty-state">加载失败：' + escapeHtml(e.message) + '</div>';
    }
  }

  function switchView(showSessions) {
    if (sessionView === showSessions) return;
    sessionView = showSessions;
    sessionRequest++;
    $('tabArchived').setAttribute('aria-pressed', String(!sessionView));
    $('tabSubagents').setAttribute('aria-pressed', String(sessionView));
    $('archiveView').hidden = $('statsPill').hidden = sessionView;
    $('subagentView').hidden = $('sessionStats').hidden = !sessionView;
    $('viewTitle').textContent = sessionView ? '子代理清理' : '归档管理';
    renderAutoStatus();
    return sessionView ? loadSessions() : loadData();
  }

  $('tabArchived').addEventListener('click', () => switchView(false));
  $('tabSubagents').addEventListener('click', () => switchView(true));
  $('sessionSearch').addEventListener('input', renderSessions);
  $('sessionKind').addEventListener('change', renderSessions);
  $('sessionParentStatus').addEventListener('change', renderSessions);
  $('sessionAge').addEventListener('change', renderSessions);
  $('sessionSort').addEventListener('change', renderSessions);
  $('btnToggleGroups').addEventListener('click', () => {
    const keys = [...sessionGroups.keys()];
    if (keys.every((key) => expandedGroups.has(key))) expandedGroups.clear();
    else keys.forEach((key) => expandedGroups.add(key));
    renderSessions();
  });
  $('sessionList').addEventListener('click', (e) => {
    const key = e.target.closest('[data-toggle-group]')?.dataset.toggleGroup;
    if (!sessionGroups.has(key)) return;
    if (expandedGroups.has(key)) expandedGroups.delete(key);
    else expandedGroups.add(key);
    renderSessions();
    $('sessionList').querySelector('[data-toggle-group="' + key + '"]')?.focus({ preventScroll: true });
  });
  $('sessionList').addEventListener('change', (e) => {
    if (e.target.disabled) return;
    const group = sessionGroups.get(e.target.dataset?.groupCheck);
    if (group) {
      for (const item of group.selectable) {
        if (e.target.checked) sessionIds.add(item.id);
        else sessionIds.delete(item.id);
      }
      for (const input of $('sessionList').querySelectorAll('input[data-id]')) {
        input.checked = sessionIds.has(input.dataset.id);
      }
      updateGroupChecks();
      return;
    }
    const id = e.target.getAttribute('data-id');
    if (!id) return;
    if (e.target.checked) sessionIds.add(id);
    else sessionIds.delete(id);
    updateGroupChecks();
  });
  $('btnSelectSessions').addEventListener('click', () => {
    const matches = sessionFilter();
    sessionIds.clear();
    for (const item of sessions) {
      if (canQuickSelect(item) && matches(item)) {
        sessionIds.add(item.id);
      }
    }
    renderSessions();
    if (!sessionIds.size) showToast('没有符合条件的可清理子代理');
  });
  $('btnClearSessions').addEventListener('click', () => {
    sessionIds.clear();
    renderSessions();
  });
  $('btnDeleteSessions').addEventListener('click', async () => {
    const ids = Array.from(sessionIds);
    if (!ids.length) return;
    const request = ++sessionRequest;
    $('btnDeleteSessions').disabled = true;
    try {
      // Active parents can only enter this selection through a manual check.
      const preview = await rpc('/api/subagents/preview', 'POST', { ids, skipActiveParents: false });
      if (request !== sessionRequest) return;
      const selected = new Map(sessions.filter((item) => sessionIds.has(item.id)).map((item) => [item.id, item]));
      if (preview.count !== ids.length || selected.size !== ids.length ||
          preview.items.some((item) => selected.get(item.id)?.kind !== item.kind ||
            selected.get(item.id)?.parentId !== item.parentId ||
            selected.get(item.id)?.parentStatus !== item.parentStatus)) {
        showToast('清单已变化，请重新选择并核对', 'error');
        return await loadSessions();
      }
      openDeleteModal(ids, preview.items);
    } catch (e) {
      showToast('预览失败：' + e.message, 'error');
    } finally {
      updateSessionBar();
    }
  });

  function updateBatchBar() {
    const count = selectedIds.size;
    $('batchCountUnarchive').textContent = String(count);
    $('batchCountDelete').textContent = String(count);
    $('btnBatchUnarchive').disabled = count === 0;
    $('btnBatchDelete').disabled = count === 0;
  }

  function getFiltered() {
    const search = ($('searchInput').value || '').toLowerCase();
    const minDays = parseInt($('filterDays').value || '0', 10);
    const sortBy = $('sortBy').value;

    const filtered = conversations.filter((c) => {
      if ((c.archivedDays || 0) < minDays) return false;
      if (search) {
        const matchTitle = (c.title || '').toLowerCase().includes(search);
        const matchPreview = (c.preview || '').toLowerCase().includes(search);
        const matchId = (c.id || '').toLowerCase().includes(search);
        if (!matchTitle && !matchPreview && !matchId) return false;
      }
      return true;
    });

    filtered.sort((a, b) => {
      if (sortBy === 'days_desc') return (b.archivedDays || 0) - (a.archivedDays || 0);
      if (sortBy === 'days_asc') return (a.archivedDays || 0) - (b.archivedDays || 0);
      if (sortBy === 'size_desc') return (b.diskBytes || 0) - (a.diskBytes || 0);
      if (sortBy === 'time_desc') return (Date.parse(b.updateTime) || 0) - (Date.parse(a.updateTime) || 0);
      return 0;
    });
    return filtered;
  }

  function renderList() {
    const filtered = getFiltered();
    const totalBytes = conversations.reduce((acc, c) => acc + (c.diskBytes || 0), 0);
    $('statCount').textContent = String(conversations.length);
    $('statSize').textContent = formatBytes(totalBytes);

    const container = $('listContainer');
    if (filtered.length === 0) {
      container.innerHTML = '<div class="empty-state">' + (conversations.length === 0 ? '目前没有已归档的对话。' : '没有符合筛选条件的对话。') + '</div>';
      updateBatchBar();
      return;
    }

    container.innerHTML = filtered.map((c) => {
      const isSelected = selectedIds.has(c.id);
      const daysText = c.archivedDays === 0 ? '今日归档' : '已归档 ' + c.archivedDays + ' 天';
      const archivedDate = c.firstArchivedAtMs ? new Date(c.firstArchivedAtMs).toLocaleString() : '未知';
      const safeId = escapeHtml(c.id);
      const safeTitle = escapeHtml(c.title);
      const safePreview = escapeHtml(c.preview || '无内容预览');
      const updateText = c.updateTime ? escapeHtml(new Date(c.updateTime).toLocaleDateString()) : '未知';
      return '<div class="card" data-id="' + safeId + '">' +
        '<div class="card-header">' +
          '<div class="card-title-row">' +
            '<input type="checkbox" class="conv-checkbox" data-id="' + safeId + '"' + (isSelected ? ' checked' : '') + '>' +
            '<div class="card-title" title="' + safeTitle + '">' + safeTitle + '</div>' +
            (c.starred ? '<span class="badge badge-star">星标</span>' : '') +
            (c.pinned ? '<span class="badge badge-pin">置顶</span>' : '') +
          '</div>' +
          '<div class="card-badges">' +
            '<span class="badge badge-days" title="归档时间: ' + escapeHtml(archivedDate) + '">' + daysText + '</span>' +
            '<span class="badge badge-size">' + formatBytes(c.diskBytes) + '</span>' +
          '</div>' +
        '</div>' +
        '<div class="card-preview">' + safePreview + '</div>' +
        '<div class="card-footer">' +
          '<div>ID: ' + safeId.slice(0, 8) + '... · 更新于 ' + updateText + '</div>' +
          '<div class="card-actions">' +
            '<button class="btn btn-secondary btn-sm btn-unarchive" data-id="' + safeId + '">回档</button>' +
            '<button class="btn btn-danger-ghost btn-sm btn-delete" data-id="' + safeId + '">彻底删除</button>' +
          '</div>' +
        '</div>' +
      '</div>';
    }).join('');

    updateBatchBar();
  }

  $('listContainer').addEventListener('change', (e) => {
    if (e.target.classList.contains('conv-checkbox')) {
      const id = e.target.getAttribute('data-id');
      if (e.target.checked) selectedIds.add(id);
      else selectedIds.delete(id);
      updateBatchBar();
    }
  });

  $('selectAllCheckbox').addEventListener('change', (e) => {
    const visible = getFiltered();
    if (e.target.checked) visible.forEach((c) => selectedIds.add(c.id));
    else visible.forEach((c) => selectedIds.delete(c.id));
    renderList();
  });

  $('btnSelectOverdue').addEventListener('click', () => {
    const threshold = currentSettings.retentionDays || 30;
    selectedIds.clear();
    conversations.forEach((c) => {
      if ((c.archivedDays || 0) >= threshold && !c.starred && !c.pinned) {
        selectedIds.add(c.id);
      }
    });
    renderList();
    showToast('已选中 ' + selectedIds.size + ' 篇超过 ' + threshold + ' 天且未星标/置顶的归档对话');
  });

  $('listContainer').addEventListener('click', async (e) => {
    const id = e.target.getAttribute('data-id');
    if (!id) return;
    if (e.target.classList.contains('btn-unarchive')) {
      e.target.disabled = true;
      try {
        await rpc('/api/unarchive', 'POST', { ids: [id] });
        selectedIds.delete(id);
        showToast('已恢复对话到活跃列表', 'success');
        await loadData();
      } catch (err) {
        showToast('回档失败：' + err.message, 'error');
        e.target.disabled = false;
      }
    } else if (e.target.classList.contains('btn-delete')) {
      openDeleteModal([id]);
    }
  });

  $('btnBatchUnarchive').addEventListener('click', async () => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    $('btnBatchUnarchive').disabled = true;
    try {
      const res = await rpc('/api/unarchive', 'POST', { ids });
      selectedIds.clear();
      showToast('已批量回档 ' + (res?.unarchivedCount ?? ids.length) + ' 篇对话', 'success');
      await loadData();
    } catch (err) {
      showToast('批量回档失败：' + err.message, 'error');
      updateBatchBar();
    }
  });

  $('btnBatchDelete').addEventListener('click', () => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    openDeleteModal(ids);
  });

  function openDeleteModal(ids, sessionItems = null) {
    $('deleteModalTitle').textContent = sessionItems ? '确认移入回收站' : '确认彻底删除';
    $('deleteModalTitle').style.color = sessionItems ? 'var(--am-text)' : 'var(--am-danger)';
    $('archiveDeleteTip').hidden = Boolean(sessionItems);
    $('sessionTrashTip').hidden = !sessionItems;
    $('deleteActionLabel').textContent = sessionItems ? '待移入回收站' : '待删除';
    $('deleteSizeLabel').textContent = sessionItems ? '文件大小' : '预计释放空间';
    $('btnConfirmDelete').textContent = sessionItems ? '确认移入回收站' : '确认永久删除';
    $('btnConfirmDelete').className = sessionItems ? 'btn btn-primary btn-sm' : 'btn btn-danger btn-sm';
    pendingSessionKinds = sessionItems && Object.fromEntries(sessionItems.map((item) => [item.id, item.kind]));
    pendingParentStatuses = sessionItems && Object.fromEntries(sessionItems.map((item) => [item.id, item.parentStatus]));
    pendingParentIds = sessionItems && Object.fromEntries(sessionItems.map((item) => [item.id, item.parentId]));
    const notice = $('activeParentNotice');
    notice.hidden = !sessionItems;
    if (sessionItems) {
      const activeCount = sessionItems.filter((item) => item.parentStatus === 'active').length;
      notice.className = activeCount ? 'danger-tip' : 'title-sub';
      notice.textContent = activeCount
        ? '包含 ' + activeCount + ' 个主对话仍在进行中的子代理。请确认项目不再需要这些文件。'
        : '未包含进行中主对话的子代理。';
    }
    pendingDeleteIds = ids;
    const targetConvs = sessionItems || conversations.filter((c) => ids.includes(c.id));
    const totalSize = targetConvs.reduce((acc, c) => acc + (c.diskBytes || 0), 0);
    $('deleteModalCount').textContent = String(ids.length);
    $('deleteModalSize').textContent = formatBytes(totalSize);
    $('deleteModalItems').innerHTML = targetConvs
      .map((c) => '• ' + escapeHtml(sessionItems ? [labels[c.kind], parentLabels[c.parentStatus], c.title,
        c.parentTitle && c.parentTitle !== c.title ? c.parentTitle : '', c.id].filter(Boolean).join(' · ') : c.title) +
        '（' + formatBytes(c.diskBytes) + '）')
      .join('<br>');
    $('deleteModal').classList.add('active');
  }

  function closeDeleteModal() {
    $('deleteModal').classList.remove('active');
    pendingSessionKinds = null;
    pendingParentStatuses = null;
    pendingParentIds = null;
    pendingDeleteIds = [];
  }

  $('btnCloseDeleteModal').addEventListener('click', closeDeleteModal);
  $('btnCancelDelete').addEventListener('click', closeDeleteModal);

  $('btnConfirmDelete').addEventListener('click', async () => {
    const btn = $('btnConfirmDelete');
    btn.disabled = true;
    const recycling = Boolean(pendingSessionKinds);
    btn.textContent = recycling ? '正在移入回收站…' : '正在删除...';
    try {
      if (pendingSessionKinds) {
        const res = await rpc('/api/subagents/delete', 'POST', {
          ids: pendingDeleteIds, expectedKinds: pendingSessionKinds, expectedParentStatuses: pendingParentStatuses,
          expectedParentIds: pendingParentIds,
        });
        closeDeleteModal();
        const failed = res.failed.length;
        const warnings = res.indexWarnings.length;
        const partial = res.failed.find((item) => item.missing?.length);
        showToast('已移入回收站 ' + res.trashedCount + ' 项（' + formatBytes(res.trashedBytes) + '），可从系统回收站还原。' +
          (failed ? failed + ' 项未完成。' + (partial || res.failed[0]).error : '') +
          (warnings ? warnings + ' 项索引未清理。' : ''), failed || warnings ? 'error' : 'success');
        return await loadSessions();
      }
      const res = await rpc('/api/delete', 'POST', { ids: pendingDeleteIds });
      pendingDeleteIds.forEach((id) => selectedIds.delete(id));
      closeDeleteModal();
      showToast('已彻底删除 ' + (res?.deletedCount ?? 0) + ' 篇对话，释放 ' + formatBytes(res?.freedBytes || 0), 'success');
      await loadData();
    } catch (e) {
      if (recycling) closeDeleteModal();
      showToast((recycling ? '移入回收站失败：' : '删除失败：') + e.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = recycling ? '确认移入回收站' : '确认永久删除';
    }
  });

  $('btnSettings').addEventListener('click', async () => {
    confirmRunCleanup = false;
    $('btnRunCleanupNow').textContent = '立即清理过期归档';
    const [settings, logs] = await Promise.all([
      rpc('/api/settings', 'GET'),
      rpc('/api/cleanup/logs', 'GET').catch(() => []),
    ]);
    currentSettings = settings || currentSettings;
    $('cfgAutoEnabled').checked = Boolean(currentSettings.autoCleanupEnabled);
    $('cfgRetentionDays').value = currentSettings.retentionDays || 30;
    $('cfgCheckInterval').value = currentSettings.checkIntervalHours || 24;
    $('cfgSkipStarred').checked = currentSettings.skipStarred !== false;
    $('cfgSkipPinned').checked = currentSettings.skipPinned !== false;
    $('cfgSubagentEnabled').checked = currentSettings.subagentAutoCleanupEnabled === true;
    $('cfgSubagentHours').value = currentSettings.subagentRetentionHours || 24;
    $('cfgIncludeSdk').checked = currentSettings.subagentIncludeSdk !== false;
    $('cfgSkipActiveParents').checked = currentSettings.subagentSkipActiveParents !== false;
    $('cleanupPreviewResult').style.display = 'none';
    const logList = Array.isArray(logs) ? logs.slice(0, 5) : [];
    $('cleanupLogsBox').innerHTML = logList.length
      ? '<strong>最近清理记录：</strong><br>' + logList.map((l) =>
          '• ' + escapeHtml(new Date(l.timestamp).toLocaleString()) + ' [' + ((l.trigger || l.mode) === 'manual' ? '手动' : '定时') +
          (l.scope === 'subagent' ? '子代理' : '归档') + '] ' +
          (l.mode === 'recycle_bin' ? '已移入回收站 ' + Number(l.count) + ' 项，共 ' + formatBytes(l.trashedBytes)
            : '删除 ' + Number(l.count) + ' 项，释放 ' + formatBytes(l.freedBytes)) +
          (l.failed?.length ? '，失败 ' + l.failed.length + ' 项' : '') +
          (l.indexWarnings?.length ? '，索引未清理 ' + l.indexWarnings.length + ' 项' : '')
        ).join('<br>')
      : '暂无历史清理记录。';
    $('settingsModal').classList.add('active');
  });

  function closeSettingsModal() {
    $('settingsModal').classList.remove('active');
    confirmRunCleanup = false;
    $('btnRunCleanupNow').textContent = '立即清理过期归档';
  }
  $('btnCloseSettingsModal').addEventListener('click', closeSettingsModal);
  $('btnCancelSettings').addEventListener('click', closeSettingsModal);

  $('btnSaveSettings').addEventListener('click', async () => {
    if (!$('cfgSubagentHours').reportValidity()) return;
    const payload = {
      autoCleanupEnabled: $('cfgAutoEnabled').checked,
      retentionDays: parseInt($('cfgRetentionDays').value, 10) || 30,
      checkIntervalHours: parseInt($('cfgCheckInterval').value, 10) || 24,
      skipStarred: $('cfgSkipStarred').checked,
      skipPinned: $('cfgSkipPinned').checked,
      subagentAutoCleanupEnabled: $('cfgSubagentEnabled').checked,
      subagentRetentionHours: Number($('cfgSubagentHours').value),
      subagentIncludeSdk: $('cfgIncludeSdk').checked,
      subagentSkipActiveParents: $('cfgSkipActiveParents').checked,
    };
    currentSettings = await rpc('/api/settings', 'POST', payload);
    renderAutoStatus();
    showToast('定期清理设置已保存', 'success');
    closeSettingsModal();
  });

  $('btnPreviewCleanup').addEventListener('click', async () => {
    const res = await rpc('/api/cleanup/preview', 'GET');
    const box = $('cleanupPreviewResult');
    box.style.display = 'block';
    const items = Array.isArray(res?.items) ? res.items : [];
    box.innerHTML = '待清理：<strong>' + (res?.count ?? 0) + '</strong> 篇对话，预计释放空间：<strong>' + formatBytes(res?.totalBytes || 0) + '</strong><br>' +
      (items.map((i) => '• ' + escapeHtml(i.title) + '（已归档 ' + i.archivedDays + ' 天）').join('<br>') || '暂无符合条件的对话');
  });

  $('btnRunCleanupNow').addEventListener('click', async () => {
    if (!confirmRunCleanup) {
      confirmRunCleanup = true;
      $('btnRunCleanupNow').textContent = '再次点击确认删除过期归档';
      return;
    }
    confirmRunCleanup = false;
    $('btnRunCleanupNow').disabled = true;
    try {
      const res = await rpc('/api/cleanup/run', 'POST', {});
      showToast('自动清理完成：删除 ' + (res?.cleanedCount ?? 0) + ' 篇，释放 ' + formatBytes(res?.freedBytes || 0), 'success');
      await loadData();
      closeSettingsModal();
    } catch (e) {
      showToast('清理执行失败：' + e.message, 'error');
    } finally {
      $('btnRunCleanupNow').disabled = false;
      $('btnRunCleanupNow').textContent = '立即清理过期归档';
    }
  });

  $('searchInput').addEventListener('input', renderList);
  $('filterDays').addEventListener('change', renderList);
  $('sortBy').addEventListener('change', renderList);
  $('btnRefresh').addEventListener('click', () => sessionView ? loadSessions() : loadData());

  loadData();
}

export function buildSharedHtml(options = {}) {
  const isMcp = Boolean(options.isMcp);

  const rpcFactory = isMcp
    ? `
      let mcpNextId = 1;
      const mcpPending = new Map();
      function mcpRequest(method, params) {
        return new Promise((resolve, reject) => {
          const id = mcpNextId++;
          mcpPending.set(id, { resolve, reject });
          window.parent.postMessage({ jsonrpc: '2.0', id, method, params }, '*');
        });
      }
      window.addEventListener('message', (event) => {
        const msg = event.data;
        if (!msg || msg.jsonrpc !== '2.0') return;
        if (msg.id != null && mcpPending.has(msg.id)) {
          const cb = mcpPending.get(msg.id);
          mcpPending.delete(msg.id);
          if (msg.error) cb.reject(new Error(msg.error.message || 'MCP error'));
          else cb.resolve(msg.result);
          return;
        }
        if (msg.method === 'ui/notifications/host-context-changed') {
          if (msg.params?.theme) document.documentElement.setAttribute('data-theme', msg.params.theme);
          const vars = msg.params?.styles?.variables;
          if (vars) {
            for (const [k, v] of Object.entries(vars)) document.documentElement.style.setProperty(k, v);
          }
        } else if (msg.method === 'ping' && msg.id != null) {
          window.parent.postMessage({ jsonrpc: '2.0', id: msg.id, result: {} }, '*');
        }
      });
      const mcpReady = mcpRequest('ui/initialize', {
        appInfo: { name: 'archive-manager', version: '1.1.0' },
        appCapabilities: {},
        protocolVersion: '2026-01-26',
      }).then((res) => {
        if (res?.hostContext?.theme) document.documentElement.setAttribute('data-theme', res.hostContext.theme);
        const vars = res?.hostContext?.styles?.variables;
        if (vars) {
          for (const [k, v] of Object.entries(vars)) document.documentElement.style.setProperty(k, v);
        }
        window.parent.postMessage({ jsonrpc: '2.0', method: 'ui/notifications/initialized', params: {} }, '*');
      }).catch(() => {});

      async function callToolJson(name, args) {
        await mcpReady;
        const result = await mcpRequest('tools/call', { name, arguments: args || {} });
        if (result?.structuredContent !== undefined) return result.structuredContent;
        const txt = result?.content?.[0]?.text;
        try { return txt ? JSON.parse(txt) : result; } catch { return { text: txt }; }
      }

      async function rpc(endpoint, method = 'GET', data = null) {
        if (endpoint === '/api/archived') return await callToolJson('list_archived_conversations', {});
        if (endpoint === '/api/subagents') return await callToolJson('list_subagent_sessions', {});
        if (endpoint === '/api/subagents/preview') return await callToolJson('preview_subagent_cleanup', data);
        if (endpoint === '/api/subagents/delete') return await callToolJson('delete_subagent_sessions', data);
        if (endpoint === '/api/unarchive') return await callToolJson('unarchive_conversations', { ids: data?.ids || [] });
        if (endpoint === '/api/delete') return await callToolJson('delete_archived_conversations', { ids: data?.ids || [] });
        if (endpoint === '/api/settings' && method === 'GET') return await callToolJson('get_auto_cleanup_settings', {});
        if (endpoint === '/api/settings' && method === 'POST') return await callToolJson('update_auto_cleanup_settings', data || {});
        if (endpoint === '/api/cleanup/preview') return await callToolJson('preview_auto_cleanup', {});
        if (endpoint === '/api/cleanup/run') return await callToolJson('run_auto_cleanup', {});
        if (endpoint === '/api/cleanup/logs') return await callToolJson('get_cleanup_logs', {});
        throw new Error('Unknown MCP endpoint: ' + endpoint);
      }
    `
    : `
      const uiToken = new URLSearchParams(window.location.search).get('token') || (window.__SIDECAR_BOOT__ && window.__SIDECAR_BOOT__.token) || '';
      async function rpc(endpoint, method = 'GET', data = null) {
        const headers = { 'Content-Type': 'application/json' };
        if (uiToken) headers['X-Sidecar-Token'] = uiToken;
        const opts = { method, headers };
        if (data && method !== 'GET') opts.body = JSON.stringify(data);
        const res = await fetch(endpoint, opts);
        if (!res.ok) {
          const text = await res.text().catch(() => '');
          throw new Error('HTTP ' + res.status + (text ? ': ' + text : ''));
        }
        return await res.json();
      }
    `;

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>归档管理</title>
  <style>${UI_STYLES}</style>
</head>
<body>
  ${UI_MARKUP}
  <script>
    (function() {
      ${rpcFactory}
      const init = ${initArchiveManagerUI.toString()};
      init(document, rpc);
    })();
  </script>
</body>
</html>`;
}
