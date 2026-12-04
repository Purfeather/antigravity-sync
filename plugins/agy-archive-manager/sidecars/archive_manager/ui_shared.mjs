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
    padding: 24px 28px;
    min-height: 100%;
  }

  .am-wrap {
    max-width: 820px;
    margin: 0 auto;
  }

  .header {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
    padding: 0 44px 16px 0;
    border-bottom: 1px solid var(--am-border);
    margin-bottom: 16px;
    flex-wrap: wrap;
  }

  .title-block h2 {
    font-size: 18px;
    font-weight: 600;
    color: var(--am-text);
    letter-spacing: -0.01em;
    margin-bottom: 4px;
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
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    margin-bottom: 14px;
    background: var(--am-surface);
    padding: 10px 12px;
    border-radius: 10px;
    border: 1px solid var(--am-border);
  }

  .toolbar-left, .toolbar-right {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }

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
    justify-content: space-between;
    gap: 12px;
  }

  .card-title-row {
    display: flex;
    align-items: center;
    gap: 8px;
    flex: 1;
    min-width: 0;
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
  .badge-size { background: var(--am-surface-subtle); color: var(--am-text-muted); }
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
    <div class="header">
      <div class="title-block">
        <h2>归档管理</h2>
        <div class="title-sub">
          <span class="stats-pill" id="statsPill">已归档 <strong id="statCount">0</strong> 篇 · 占用 <strong id="statSize">0 B</strong></span>
          <span class="stats-pill" id="autoStatusPill">定期清理：关闭</span>
        </div>
      </div>
      <div style="display:flex;gap:8px;align-items:center;">
        <button class="btn btn-secondary btn-sm" id="btnSettings">${SVG_SETTINGS}定期清理设置</button>
        <button class="btn btn-secondary btn-sm" id="btnRefresh">${SVG_REFRESH}刷新</button>
      </div>
    </div>

    <div class="toast" id="toastBar"></div>

    <div class="toolbar">
      <div class="toolbar-left">
        <input type="text" id="searchInput" placeholder="搜索标题、摘要或 ID..." style="width:176px;">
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
      <div class="toolbar-right">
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
  </div>

  <div class="modal-overlay" id="deleteModal">
    <div class="modal">
      <div class="modal-header">
        <h3 style="font-size:14px;font-weight:600;color:var(--am-danger);">确认彻底删除</h3>
        <button class="btn btn-secondary btn-sm" id="btnCloseDeleteModal" aria-label="关闭">${SVG_CLOSE}</button>
      </div>
      <div class="modal-body">
        <div class="danger-tip">
          <strong>此操作不可逆。</strong>将从 Antigravity 会话列表中移除，并直接删除本地磁盘文件（包含 brain 目录、运行日志及元数据）。
        </div>
        <div style="font-size:12px;">
          待删除对话：<strong id="deleteModalCount">0</strong> 篇 · 预计释放空间：<strong id="deleteModalSize" style="color:var(--am-success);">0 B</strong>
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
          <button class="btn btn-secondary btn-sm" id="btnPreviewCleanup">预览待清理清单</button>
          <button class="btn btn-danger-ghost btn-sm" id="btnRunCleanupNow">立即执行一次清理</button>
        </div>
        <div id="cleanupPreviewResult" style="display:none;font-size:12px;padding:8px 10px;border-radius:8px;background:var(--am-surface-subtle);border:1px solid var(--am-border);"></div>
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
    if (currentSettings.autoCleanupEnabled) {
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
          '<div style="display:flex;gap:6px;align-items:center;">' +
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

  function openDeleteModal(ids) {
    pendingDeleteIds = ids;
    const targetConvs = conversations.filter((c) => ids.includes(c.id));
    const totalSize = targetConvs.reduce((acc, c) => acc + (c.diskBytes || 0), 0);
    $('deleteModalCount').textContent = String(ids.length);
    $('deleteModalSize').textContent = formatBytes(totalSize);
    $('deleteModalItems').innerHTML = targetConvs
      .map((c) => '• ' + escapeHtml(c.title) + '（' + formatBytes(c.diskBytes) + '）')
      .join('<br>');
    $('deleteModal').classList.add('active');
  }

  function closeDeleteModal() {
    $('deleteModal').classList.remove('active');
    pendingDeleteIds = [];
  }

  $('btnCloseDeleteModal').addEventListener('click', closeDeleteModal);
  $('btnCancelDelete').addEventListener('click', closeDeleteModal);

  $('btnConfirmDelete').addEventListener('click', async () => {
    const btn = $('btnConfirmDelete');
    btn.disabled = true;
    btn.textContent = '正在删除...';
    try {
      const res = await rpc('/api/delete', 'POST', { ids: pendingDeleteIds });
      pendingDeleteIds.forEach((id) => selectedIds.delete(id));
      closeDeleteModal();
      showToast('已彻底删除 ' + (res?.deletedCount ?? 0) + ' 篇对话，释放 ' + formatBytes(res?.freedBytes || 0), 'success');
      await loadData();
    } catch (e) {
      showToast('删除失败：' + e.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = '确认永久删除';
    }
  });

  $('btnSettings').addEventListener('click', async () => {
    confirmRunCleanup = false;
    $('btnRunCleanupNow').textContent = '立即执行一次清理';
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
    $('cleanupPreviewResult').style.display = 'none';
    const logList = Array.isArray(logs) ? logs.slice(0, 5) : [];
    $('cleanupLogsBox').innerHTML = logList.length
      ? '<strong>最近清理记录：</strong><br>' + logList.map((l) =>
          '• ' + escapeHtml(new Date(l.timestamp).toLocaleString()) + ' [' + (l.mode === 'manual' ? '手动' : '定时') + '] 删除 ' + l.count + ' 篇，释放 ' + formatBytes(l.freedBytes)
        ).join('<br>')
      : '暂无历史清理记录。';
    $('settingsModal').classList.add('active');
  });

  function closeSettingsModal() {
    $('settingsModal').classList.remove('active');
    confirmRunCleanup = false;
    $('btnRunCleanupNow').textContent = '立即执行一次清理';
  }
  $('btnCloseSettingsModal').addEventListener('click', closeSettingsModal);
  $('btnCancelSettings').addEventListener('click', closeSettingsModal);

  $('btnSaveSettings').addEventListener('click', async () => {
    const payload = {
      autoCleanupEnabled: $('cfgAutoEnabled').checked,
      retentionDays: parseInt($('cfgRetentionDays').value, 10) || 30,
      checkIntervalHours: parseInt($('cfgCheckInterval').value, 10) || 24,
      skipStarred: $('cfgSkipStarred').checked,
      skipPinned: $('cfgSkipPinned').checked,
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
      $('btnRunCleanupNow').textContent = '再次点击确认永久清理';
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
      $('btnRunCleanupNow').textContent = '立即执行一次清理';
    }
  });

  $('searchInput').addEventListener('input', renderList);
  $('filterDays').addEventListener('change', renderList);
  $('sortBy').addEventListener('change', renderList);
  $('btnRefresh').addEventListener('click', loadData);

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
        appInfo: { name: 'archive-manager', version: '1.0.0' },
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
