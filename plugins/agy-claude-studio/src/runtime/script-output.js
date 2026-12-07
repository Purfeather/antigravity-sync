(function (factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory;
  else (globalThis.__agCsRuntimeParts ||= []).push(factory);
})(function createScriptOutput(runtime) {
  const {
    setTimeout, getLang,
  } = runtime;

  // ── In-Chat Local Script Output Card (0-Token, Never Triggers AI Turn) ──
  let scriptChatCardEl = null;
  let scriptChatResizeHandler = null;
  let scriptChatKeyHandler = null;

  function closeScriptOutputCard() {
    if (scriptChatResizeHandler) {
      window.removeEventListener('resize', scriptChatResizeHandler);
      scriptChatResizeHandler = null;
    }
    if (scriptChatKeyHandler) {
      document.removeEventListener('keydown', scriptChatKeyHandler, true);
      scriptChatKeyHandler = null;
    }
    if (scriptChatCardEl) {
      try {
        scriptChatCardEl.remove();
      } catch {}
      scriptChatCardEl = null;
    }
  }

  function positionScriptOutputCard() {
    if (!scriptChatCardEl || !scriptChatCardEl.isConnected) return;
    const vw = window.innerWidth || 1024;
    const vh = window.innerHeight || 768;
    const ib = document.querySelector('[data-testid="agent-input-box"]');
    const conv = document.querySelector('[data-testid="conversation-view"]');
    const ibRect = ib && typeof ib.getBoundingClientRect === 'function' ? ib.getBoundingClientRect() : null;
    const convRect = conv && typeof conv.getBoundingClientRect === 'function' ? conv.getBoundingClientRect() : null;

    let left;
    let width;
    let bottom;
    let maxHeight;

    if (ibRect && ibRect.width > 220 && ibRect.top > 140) {
      width = Math.min(Math.max(ibRect.width, 420), vw - 32);
      left = Math.max(16, Math.min(vw - width - 16, ibRect.left + (ibRect.width - width) / 2));
      bottom = Math.max(16, vh - ibRect.top + 12);
      maxHeight = Math.max(180, Math.min(Math.round(vh * 0.56), Math.round(ibRect.top - 84)));
    } else if (convRect && convRect.width > 260) {
      width = Math.min(760, convRect.width - 32);
      left = Math.max(16, Math.min(vw - width - 16, convRect.left + (convRect.width - width) / 2));
      bottom = 24;
      maxHeight = Math.max(200, Math.round(vh * 0.6));
    } else {
      width = Math.min(740, vw - 32);
      left = Math.max(16, Math.round((vw - width) / 2));
      bottom = 24;
      maxHeight = Math.max(200, Math.round(vh * 0.6));
    }

    scriptChatCardEl.style.left = Math.round(left) + 'px';
    scriptChatCardEl.style.width = Math.round(width) + 'px';
    scriptChatCardEl.style.bottom = Math.round(bottom) + 'px';
    scriptChatCardEl.style.maxHeight = Math.round(maxHeight) + 'px';
  }

  function appendInlineRichText(parent, text) {
    const tokenRe = /(\*\*[^*]+\*\*|`[^`]+`)/g;
    let last = 0;
    let m;
    while ((m = tokenRe.exec(text)) !== null) {
      if (m.index > last) parent.appendChild(document.createTextNode(text.slice(last, m.index)));
      const tok = m[0];
      if (tok.startsWith('**') && tok.endsWith('**')) {
        const strong = document.createElement('strong');
        strong.textContent = tok.slice(2, -2);
        parent.appendChild(strong);
      } else if (tok.startsWith('`') && tok.endsWith('`')) {
        const code = document.createElement('code');
        code.className = 'ag-cs-script-md-code';
        code.textContent = tok.slice(1, -1);
        parent.appendChild(code);
      }
      last = m.index + tok.length;
    }
    if (last < text.length) parent.appendChild(document.createTextNode(text.slice(last)));
  }

  function parseMdTableRow(rawLine) {
    const trimmed = String(rawLine || '').trim();
    if (!trimmed || !trimmed.includes('|')) return null;
    let body = trimmed;
    if (body.startsWith('|')) body = body.slice(1);
    if (body.endsWith('|') && !body.endsWith('\\|')) body = body.slice(0, -1);
    const cells = [];
    let cur = '';
    for (let i = 0; i < body.length; i += 1) {
      const ch = body[i];
      if (ch === '\\' && body[i + 1] === '|') {
        cur += '|';
        i += 1;
      } else if (ch === '|') {
        cells.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    cells.push(cur.trim());
    return cells.length >= 2 ? cells : null;
  }

  function parseMdTableAlign(rawLine) {
    const cells = parseMdTableRow(rawLine);
    if (!cells) return null;
    const aligns = [];
    for (const c of cells) {
      if (!/^:?-{3,}:?$/.test(c)) return null;
      if (c.startsWith(':') && c.endsWith(':')) aligns.push('center');
      else if (c.endsWith(':')) aligns.push('right');
      else aligns.push('left');
    }
    return aligns;
  }

  function renderScriptOutputBody(container, payload) {
    const combined = String(payload?.combined || '').trim();
    const stderrIdx = combined.indexOf('[stderr]\n');
    const mainText = stderrIdx >= 0 ? combined.slice(0, stderrIdx).trim() : combined;
    const stderrText = stderrIdx >= 0 ? combined.slice(stderrIdx + '[stderr]\n'.length).trim() : '';

    if (mainText) {
      const lines = mainText.split(/\r?\n/);
      let curList = null;
      const flushList = () => {
        if (curList) {
          container.appendChild(curList);
          curList = null;
        }
      };
      for (let i = 0; i < lines.length; i += 1) {
        const rawLine = lines[i];
        const line = rawLine.trimEnd();
        if (!line.trim()) {
          flushList();
          continue;
        }
        const hMatch = line.match(/^#{1,4}\s+(.+)$/);
        if (hMatch) {
          flushList();
          const h = document.createElement('div');
          h.className = 'ag-cs-script-md-h';
          appendInlineRichText(h, hMatch[1].trim());
          container.appendChild(h);
          continue;
        }
        if (i + 1 < lines.length && line.includes('|')) {
          const headCells = parseMdTableRow(line);
          const aligns = headCells ? parseMdTableAlign(lines[i + 1]) : null;
          if (headCells && aligns && headCells.length === aligns.length) {
            flushList();
            const wrap = document.createElement('div');
            wrap.className = 'ag-cs-script-md-table-wrap';
            const table = document.createElement('table');
            table.className = 'ag-cs-script-md-table';
            const thead = document.createElement('thead');
            const headTr = document.createElement('tr');
            for (let c = 0; c < headCells.length; c += 1) {
              const th = document.createElement('th');
              if (aligns[c] === 'right') th.className = 'is-right';
              else if (aligns[c] === 'center') th.className = 'is-center';
              appendInlineRichText(th, headCells[c]);
              headTr.appendChild(th);
            }
            thead.appendChild(headTr);
            table.appendChild(thead);

            const tbody = document.createElement('tbody');
            i += 2;
            while (i < lines.length) {
              const rowLine = lines[i].trimEnd();
              if (!rowLine.trim() || !rowLine.includes('|')) {
                i -= 1;
                break;
              }
              const rowCells = parseMdTableRow(rowLine);
              if (!rowCells) {
                i -= 1;
                break;
              }
              const tr = document.createElement('tr');
              for (let c = 0; c < headCells.length; c += 1) {
                const td = document.createElement('td');
                if (aligns[c] === 'right') td.className = 'is-right';
                else if (aligns[c] === 'center') td.className = 'is-center';
                appendInlineRichText(td, rowCells[c] ?? '');
                tr.appendChild(td);
              }
              tbody.appendChild(tr);
              i += 1;
            }
            table.appendChild(tbody);
            wrap.appendChild(table);
            container.appendChild(wrap);
            continue;
          }
        }
        const liMatch = line.match(/^\s*[-*•]\s+(.+)$/);
        if (liMatch) {
          if (!curList) {
            curList = document.createElement('ul');
            curList.className = 'ag-cs-script-md-list';
          }
          const li = document.createElement('li');
          appendInlineRichText(li, liMatch[1]);
          curList.appendChild(li);
          continue;
        }
        if (curList && /^\s{2,}/.test(rawLine) && curList.lastElementChild) {
          curList.lastElementChild.appendChild(document.createElement('br'));
          appendInlineRichText(curList.lastElementChild, line.trim());
          continue;
        }
        flushList();
        const p = document.createElement('p');
        p.className = 'ag-cs-script-md-p';
        appendInlineRichText(p, line);
        container.appendChild(p);
      }
      flushList();
    }

    if (stderrText) {
      const pre = document.createElement('pre');
      pre.className = 'ag-cs-script-md-stderr';
      pre.textContent = stderrText;
      container.appendChild(pre);
    }

    if (!mainText && !stderrText) {
      const empty = document.createElement('p');
      empty.className = 'ag-cs-script-md-p';
      empty.textContent = '(empty output)';
      container.appendChild(empty);
    }
  }

  function showScriptOutputInChat(payload) {
    if (runtime.destroyed || !document.body) return { ok: false, status: 'not_ready' };
    closeScriptOutputCard();

    const lang = getLang();
    const isEn = lang === 'en';
    const isJa = lang === 'ja';
    const isTrad = lang === 'zh-TW' || lang === 'yue';
    const copyLabel = isEn ? 'Copy' : isJa ? 'コピー' : isTrad ? '複製' : '复制';
    const copiedLabel = isEn ? 'Copied' : isJa ? 'コピー済み' : isTrad ? '已複製' : '已复制';
    const collapseLabel = isEn ? 'Collapse' : isJa ? '折りたたむ' : '收起';
    const expandLabel = isEn ? 'Expand' : isJa ? '展開' : isTrad ? '展開' : '展开';

    const ok = Boolean(payload?.ok);
    const durMs = Number(payload?.durationMs || 0);
    const exitCode = payload?.exitCode ?? (ok ? 0 : 1);
    const statusText = ok
      ? (isEn ? `OK · ${(durMs / 1000).toFixed(1)}s` : isJa ? `成功 · ${(durMs / 1000).toFixed(1)}s` : `成功 · ${(durMs / 1000).toFixed(1)}s`)
      : (isEn ? `Exit ${exitCode}` : isJa ? `終了 ${exitCode}` : isTrad ? `失敗 (${exitCode})` : `失败 (${exitCode})`);

    const card = document.createElement('div');
    card.className = 'ag-cs-script-chat-card';
    card.setAttribute('data-ag-no-i18n', '1');
    card.setAttribute('role', 'region');
    card.setAttribute('aria-label', String(payload?.name || 'Script Output'));

    const head = document.createElement('div');
    head.className = 'ag-cs-script-chat-head';

    const titleWrap = document.createElement('div');
    titleWrap.className = 'ag-cs-script-chat-title-wrap';
    const dot = document.createElement('span');
    dot.className = 'ag-cs-script-chat-dot' + (ok ? '' : ' is-err');
    const nameEl = document.createElement('span');
    nameEl.className = 'ag-cs-script-chat-name';
    nameEl.textContent = String(payload?.name || 'Script Output');
    const meta = document.createElement('span');
    meta.className = 'ag-cs-script-chat-meta' + (ok ? '' : ' is-err');
    meta.textContent = statusText;
    titleWrap.append(dot, nameEl, meta);

    const actions = document.createElement('div');
    actions.className = 'ag-cs-script-chat-actions';

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'ag-cs-script-chat-btn';
    copyBtn.textContent = copyLabel;
    copyBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(String(payload?.combined || ''));
        copyBtn.textContent = copiedLabel;
        setTimeout(() => {
          if (copyBtn.isConnected) copyBtn.textContent = copyLabel;
        }, 1400);
      } catch {}
    });

    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'ag-cs-script-chat-btn';
    toggleBtn.textContent = collapseLabel;
    toggleBtn.addEventListener('click', () => {
      const nextCollapsed = !card.classList.contains('is-collapsed');
      card.classList.toggle('is-collapsed', nextCollapsed);
      toggleBtn.textContent = nextCollapsed ? expandLabel : collapseLabel;
      positionScriptOutputCard();
    });

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'ag-cs-script-chat-btn is-close';
    closeBtn.textContent = '×';
    closeBtn.setAttribute('aria-label', 'Close');
    closeBtn.addEventListener('click', closeScriptOutputCard);

    actions.append(copyBtn, toggleBtn, closeBtn);
    head.append(titleWrap, actions);

    const body = document.createElement('div');
    body.className = 'ag-cs-script-chat-body';
    renderScriptOutputBody(body, payload);

    card.append(head, body);
    document.body.appendChild(card);
    scriptChatCardEl = card;
    positionScriptOutputCard();

    scriptChatResizeHandler = () => positionScriptOutputCard();
    window.addEventListener('resize', scriptChatResizeHandler);
    scriptChatKeyHandler = (ev) => {
      if (ev.key === 'Escape') closeScriptOutputCard();
    };
    document.addEventListener('keydown', scriptChatKeyHandler, true);

    return { ok: true };
  }

  return {
    closeScriptOutputCard, showScriptOutputInChat,
  };
});
