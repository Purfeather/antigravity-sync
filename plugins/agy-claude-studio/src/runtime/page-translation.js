(function (factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory;
  else (globalThis.__agCsRuntimeParts ||= []).push(factory);
})(function createPageTranslation(runtime) {
  const {
    nodeContains, setTimeout, clearTimeout, getLang, escapeHtml,
  } = runtime;

  // ── Legacy Settings Dialog Cleanup (settings now live in right Aux Pane) ──
  const SETTINGS_SEC_ID = 'ag-cs-settings-sec';

  // ── Plugin Detail Page On-Demand Translation ───────────────────────────

  const PAGE_TRANSLATE_BTN_CLS = 'ag-cs-page-translate-btn';
  const PAGE_TRANSLATE_URL = 'https://translate.googleapis.com/translate_a/single';
  const PAGE_TRANSLATE_FALLBACK_URL = 'https://api.mymemory.translated.net/get';
  const PAGE_TRANSLATE_MAX_ENCODED_LEN = 1500;
  const PAGE_TRANSLATE_MAX_BATCH_ITEMS = 25;
  const PAGE_TRANSLATE_MYMEMORY_MAX_LEN = 450;
  const PAGE_TRANSLATE_TIMEOUT_MS = 20000;
  const PAGE_TRANSLATE_CACHE_LIMIT = 2000;
  let googleTranslateCooldownUntil = 0;
  const PAGE_TRANSLATE_SKIP_TAGS = new Set([
    'CODE',
    'PRE',
    'KBD',
    'SAMP',
    'VAR',
    'SVG',
    'SCRIPT',
    'STYLE',
    'NOSCRIPT',
    'TEXTAREA',
    'INPUT',
    'SELECT',
    'OPTION',
  ]);

  const pageTranslateNodeMeta = new WeakMap();
  const pageTranslateTextCache = new Map();
  const pageTranslateActiveNodes = new Set();
  const pageTranslateState = {
    btn: null,
    status: 'idle', // 'idle' | 'loading' | 'translated' | 'error'
    kind: 'page', // 'page' | 'skills'
    pageKey: '',
    lang: '',
    depth: 'full',
    errorMsg: '',
    errorTimer: null,
    abortCtrl: null,
    reqSeq: 0,
  };
  const SKILLS_HEADING_RE = /^(?:skills|技能|スキル)$/i;
  let nextSkillsSectionSeq = 1;
  const skillsSectionIdMap = new WeakMap();

  function getSkillsSectionId(root) {
    let id = skillsSectionIdMap.get(root);
    if (!id) {
      id = nextSkillsSectionSeq++;
      skillsSectionIdMap.set(root, id);
    }
    return id;
  }

  function hasActiveTranslatedNodesIn(scopeRoot) {
    if (!scopeRoot) return false;
    for (const node of Array.from(pageTranslateActiveNodes)) {
      if (!node || !node.isConnected) {
        pageTranslateActiveNodes.delete(node);
        continue;
      }
      if (nodeContains(scopeRoot, node)) return true;
    }
    return false;
  }

  function getPageTranslateTarget(lang) {
    if (lang === 'zh-CN') return 'zh-CN';
    if (lang === 'zh-TW') return 'zh-TW';
    if (lang === 'yue') return 'zh-TW';
    if (lang === 'ja') return 'ja';
    return '';
  }

  function getPageTranslateStrings(lang) {
    if (lang === 'zh-TW') {
      return {
        translate: '翻譯此頁',
        translateSkills: '翻譯說明',
        showOriginal: '顯示原文',
        loading: '翻譯中…',
        error: '翻譯失敗，請檢查網絡',
        empty: '暫無可翻譯英文',
        tipTranslate: '使用 Google 翻譯此頁英文內容（不消耗模型額度）',
        tipTranslateSkills: '使用 Google 翻譯技能英文說明（不消耗模型額度）',
        tipOriginal: '切回英文原文',
      };
    }
    if (lang === 'yue') {
      return {
        translate: '翻譯呢頁',
        translateSkills: '翻譯說明',
        showOriginal: '顯示原文',
        loading: '翻譯緊…',
        error: '翻譯失敗，請檢查網絡',
        empty: '暫無可翻譯英文',
        tipTranslate: '用 Google 翻譯呢頁英文內容（唔扣模型額度）',
        tipTranslateSkills: '用 Google 翻譯技能英文說明（唔扣模型額度）',
        tipOriginal: '切返英文原文',
      };
    }
    if (lang === 'ja') {
      return {
        translate: 'このページを翻訳',
        translateSkills: '説明を翻訳',
        showOriginal: '原文を表示',
        loading: '翻訳中…',
        error: '翻訳に失敗しました',
        empty: '翻訳対象の英語なし',
        tipTranslate: 'Google 翻訳でこのページの英語を翻訳（トークン消費なし）',
        tipTranslateSkills: 'Google 翻訳でスキルの英語説明を翻訳（トークン消費なし）',
        tipOriginal: '英語の原文に戻す',
      };
    }
    return {
      translate: '翻译此页',
      translateSkills: '翻译说明',
      showOriginal: '显示原文',
      loading: '翻译中…',
      error: '翻译失败，请检查网络',
      empty: '暂无可翻译英文',
      tipTranslate: '使用谷歌翻译此页英文内容（不消耗模型额度）',
      tipTranslateSkills: '使用谷歌翻译技能英文说明（不消耗模型额度）',
      tipOriginal: '切回英文原文',
    };
  }

  function normalizeTranslateSource(raw) {
    return String(raw || '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
  }

  function isTranslatableEnglishText(raw) {
    if (typeof raw !== 'string') return false;
    const trimmed = normalizeTranslateSource(raw);
    if (trimmed.length < 2) return false;
    if (
      /^(?:https?:\/\/|mailto:|\/|~\/|\.\.?\/|@[a-z0-9._-]+\/[a-z0-9._-]+|--?[a-z0-9-]+|[A-Z0-9_]{2,}|v?\d+(?:\.\d+)+)$/i.test(
        trimmed
      )
    ) {
      return false;
    }
    if (!/[A-Za-z]{2,}/.test(trimmed)) return false;
    const cjkMatches = trimmed.match(/[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]/g);
    const latinMatches = trimmed.match(/[A-Za-z]/g);
    if (cjkMatches && cjkMatches.length > 0 && (!latinMatches || latinMatches.length < cjkMatches.length * 2)) {
      return false;
    }
    if (!/\s/.test(trimmed)) {
      if (/[_./:\\@#]/.test(trimmed)) return false;
      if (/^[a-z]+[A-Z]/.test(trimmed)) return false;
      if (trimmed.length <= 3) return false;
    }
    return true;
  }

  function preserveOuterWhitespace(original, translated) {
    const lead = original.match(/^\s*/)?.[0] || '';
    const tail = original.match(/\s*$/)?.[0] || '';
    return lead + String(translated || '').trim() + tail;
  }

  function resolvePluginDetailMount(detailRoot, titleEl, tablist) {
    if (detailRoot && titleEl) {
      let cur = titleEl.parentElement;
      let steps = 0;
      while (cur && cur !== detailRoot && steps < 4) {
        const btns = Array.from(cur.querySelectorAll?.('button') || []).filter(
          (b) =>
            b &&
            !b.classList?.contains(PAGE_TRANSLATE_BTN_CLS) &&
            (!tablist || !tablist.contains(b)) &&
            !titleEl.contains(b)
        );
        if (btns.length > 0) {
          const actionBtn = btns[0];
          let slot = actionBtn;
          while (slot && slot.parentElement && slot.parentElement !== cur) {
            slot = slot.parentElement;
          }
          if (slot === actionBtn) {
            return { mountParent: cur, beforeNode: actionBtn, inHeader: true, inActionGroup: false };
          }
          if (slot && slot.parentElement === cur) {
            return { mountParent: slot, beforeNode: slot.firstChild, inHeader: true, inActionGroup: true };
          }
        }
        cur = cur.parentElement;
        steps += 1;
      }
    }
    return { mountParent: tablist, beforeNode: null, inHeader: false, inActionGroup: false };
  }

  function isElementHiddenForTranslate(el) {
    if (!el) return true;
    if (el.hidden || el.getAttribute?.('aria-hidden') === 'true') return true;
    if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
      try {
        const cs = window.getComputedStyle(el);
        if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) return true;
      } catch {}
    }
    return false;
  }

  function isElementTreeHiddenForTranslate(el) {
    let cur = el;
    while (cur && cur !== document.body && cur !== document.documentElement) {
      if (isElementHiddenForTranslate(cur)) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  function findSkillsSectionContext({ dialogOnly = false } = {}) {
    const roots = dialogOnly
      ? Array.from(document.querySelectorAll('[role="dialog"]')).filter(
          (d) => d && d.isConnected && !isElementTreeHiddenForTranslate(d)
        )
      : [document];

    for (const scope of roots) {
      const expandBtns = scope.querySelectorAll?.('button[aria-expanded]') || [];
      for (const btn of expandBtns) {
        if (!btn || !btn.isConnected) continue;
        if (btn.getAttribute('aria-expanded') !== 'true') continue;
        if (btn.closest?.('.md-divider-spacing')) continue;
        if (isElementTreeHiddenForTranslate(btn)) continue;

        const heading = btn.querySelector?.('h2, h3, h4') || null;
        const headingText = (heading?.textContent || '').trim();
        if (!SKILLS_HEADING_RE.test(headingText)) continue;

        const headerRow = btn.parentElement;
        if (!headerRow || !headerRow.isConnected) continue;

        let sectionRoot = null;
        let listBox = null;
        let cur = headerRow;
        for (let depth = 0; depth < 3 && cur && cur.parentElement; depth += 1) {
          const nextSib = cur.nextElementSibling;
          if (nextSib && !isElementHiddenForTranslate(nextSib)) {
            sectionRoot = cur.parentElement;
            listBox = nextSib;
            break;
          }
          cur = cur.parentElement;
        }
        if (!sectionRoot || !listBox) continue;

        const hasSkillItems = Boolean(
          listBox.querySelector?.('[data-tooltip-id$="-name"], .text-muted-foreground, .border-b')
        );
        if (!hasSkillItems) continue;

        const countBadge = (btn.querySelector?.('span')?.textContent || '').trim();
        const sectionId = getSkillsSectionId(sectionRoot);
        return {
          kind: 'skills',
          tablist: btn,
          bodySection: listBox,
          detailRoot: listBox,
          tabpanel: listBox,
          activeTabId: countBadge,
          pageKey: `skills|${sectionId}|${countBadge}`,
          mountParent: headerRow,
          beforeNode: null,
          inHeader: false,
          inActionGroup: false,
          inSection: true,
        };
      }

      if (!dialogOnly && /\/customizations(?:[/?#]|$)/i.test(String(location?.pathname || ''))) {
        const headings = scope.querySelectorAll?.('h2, h3') || [];
        for (const heading of headings) {
          if (!heading || !heading.isConnected) continue;
          if (heading.closest?.('button[aria-expanded], .md-divider-spacing')) continue;
          if (isElementTreeHiddenForTranslate(heading)) continue;
          const headingText = (heading.textContent || '').trim();
          if (!SKILLS_HEADING_RE.test(headingText)) continue;

          const headerRow = heading.parentElement;
          if (!headerRow || !headerRow.isConnected) continue;

          let sectionRoot = null;
          let listBox = null;
          let cur = headerRow;
          for (let depth = 0; depth < 3 && cur && cur.parentElement; depth += 1) {
            const nextSib = cur.nextElementSibling;
            if (
              nextSib &&
              !isElementHiddenForTranslate(nextSib) &&
              nextSib.querySelector?.('[data-tooltip-id$="-name"]')
            ) {
              sectionRoot = cur.parentElement;
              listBox = nextSib;
              break;
            }
            cur = cur.parentElement;
          }
          if (!sectionRoot || !listBox) continue;

          const sectionId = getSkillsSectionId(sectionRoot);
          return {
            kind: 'skills',
            tablist: heading,
            bodySection: listBox,
            detailRoot: listBox,
            tabpanel: listBox,
            activeTabId: 'customizations',
            pageKey: `skills|${sectionId}|customizations`,
            mountParent: headerRow,
            beforeNode: null,
            inHeader: false,
            inActionGroup: false,
            inSection: true,
          };
        }
      }
    }

    return null;
  }

  function findPluginDetailContext() {
    const dialogSkills = findSkillsSectionContext({ dialogOnly: true });
    if (dialogSkills) return dialogSkills;

    const firstTab = document.querySelector('[role="tablist"] button[id^="plugin-detail-tab-"]');
    if (firstTab && firstTab.isConnected && !isElementTreeHiddenForTranslate(firstTab)) {
      const tablist = firstTab.closest?.('[role="tablist"]') || firstTab.parentElement || null;
      if (tablist && tablist.isConnected) {
        const bodySection = tablist.parentElement || null;
        const detailRoot = bodySection?.parentElement || bodySection || tablist;
        const tabpanel =
          document.getElementById('plugin-detail-tabpanel') ||
          detailRoot.querySelector?.('#plugin-detail-tabpanel, [role="tabpanel"]') ||
          null;
        const activeTabBtn = tablist.querySelector?.('[role="tab"][aria-selected="true"]') || firstTab;
        const activeTabId = activeTabBtn?.id || '';
        const titleEl = detailRoot.querySelector?.('h1') || null;
        const pageKey = `${(titleEl?.textContent || '').trim()}|${activeTabId}`;
        const mount = resolvePluginDetailMount(detailRoot, titleEl, tablist);
        return { kind: 'page', tablist, bodySection, detailRoot, tabpanel, activeTabId, pageKey, inSection: false, ...mount };
      }
    }

    const pluginsNav = document.querySelector('nav[data-testid="plugins-tabs"]');
    if (pluginsNav && pluginsNav.isConnected && pluginsNav.parentElement && !isElementTreeHiddenForTranslate(pluginsNav)) {
      const headerRow = pluginsNav.parentElement;
      let detailRoot = headerRow.parentElement || headerRow;
      let up = 0;
      while (
        detailRoot &&
        detailRoot.parentElement &&
        detailRoot.parentElement !== document.body &&
        detailRoot.parentElement !== document.documentElement &&
        up < 4
      ) {
        const len = (detailRoot.textContent || '').trim().length;
        const hasCards = Boolean(detailRoot.querySelector?.('h2, h3, p'));
        if (hasCards && len > 180) break;
        detailRoot = detailRoot.parentElement;
        up += 1;
      }
      const activeNavBtn =
        pluginsNav.querySelector?.('[aria-selected="true"], [aria-current="page"], [data-state="active"]') ||
        pluginsNav.querySelector?.('button') ||
        null;
      const activeTabId = (activeNavBtn?.textContent || '').trim();
      const pageKey = `marketplace|${activeTabId}`;
      return {
        kind: 'page',
        tablist: pluginsNav,
        bodySection: detailRoot,
        detailRoot,
        tabpanel: null,
        activeTabId,
        pageKey,
        mountParent: headerRow,
        beforeNode: pluginsNav,
        inHeader: true,
        inActionGroup: false,
        inSection: false,
      };
    }

    const pageSkills = findSkillsSectionContext({ dialogOnly: false });
    if (pageSkills) return pageSkills;

    return null;
  }

  function keepPageTerm(source) {
    return runtime.cfg.translationDepth === 'keep-terms' && globalThis.__agCsI18nCore?.isTechnicalTerm?.(source);
  }

  function isProtectedPageRoot(el) {
    return !el || runtime.domTranslator?.isTranslationOptOut?.(el) ||
      el.closest?.('[data-testid="agent-response"],[data-testid="user-message-content"],[data-testid="user-input-step"],[data-testid="conversation-row-sidebar"]');
  }

  function collectTranslatableTextNodes(ctx) {
    if (!ctx?.detailRoot) return [];
    const isSkills = ctx.kind === 'skills';
    const out = [];
    const walk = (node) => {
      if (!node) return;
      if (node.nodeType === 3) {
        let meta = pageTranslateNodeMeta.get(node);
        // React can reuse a text node for a different skill while a request is pending.
        // Never apply the previous label's cache (or restore it on teardown).
        if (meta && node.nodeValue !== meta.original && node.nodeValue !== meta.displayed) {
          pageTranslateNodeMeta.delete(node);
          pageTranslateActiveNodes.delete(node);
          meta = null;
        }
        const orig = meta ? meta.original : node.nodeValue;
        if (isTranslatableEnglishText(orig) && !keepPageTerm(normalizeTranslateSource(orig))) {
          if (isSkills) {
            const norm = normalizeTranslateSource(orig);
            if (!/\s/.test(norm) && /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/i.test(norm)) return;
          }
          out.push(node);
        }
        return;
      }
      if (node.nodeType !== 1) return;
      const tag = node.tagName;
      if (PAGE_TRANSLATE_SKIP_TAGS.has(tag) || isProtectedPageRoot(node)) return;
      if (
        node === ctx.tablist ||
        node.classList?.contains(PAGE_TRANSLATE_BTN_CLS) ||
        node.hasAttribute?.('data-ag-no-i18n') ||
        node.getAttribute?.('translate') === 'no' ||
        node.classList?.contains('notranslate') ||
        node.getAttribute?.('role') === 'tablist' ||
        node.getAttribute?.('role') === 'tab'
      ) {
        return;
      }
      if (isSkills) {
        const tipId = node.getAttribute?.('data-tooltip-id') || '';
        if (/-name$/i.test(tipId)) return;
        if (tag === 'SPAN' && node.classList?.contains('font-medium') && node.classList?.contains('truncate')) return;
        if (tag === 'BUTTON') return;
      }
      if (isElementHiddenForTranslate(node)) return;
      const inPanel = ctx.tabpanel ? nodeContains(ctx.tabpanel, node) : false;
      const inBody = ctx.bodySection ? nodeContains(ctx.bodySection, node) : false;
      // Preserve plugin proper-noun title and top header action buttons/badges.
      if (tag === 'H1' && !inPanel) return;
      if (tag === 'BUTTON' && !inBody) return;
      const children = node.childNodes || node.children;
      if (!children || !children.length) return;
      for (let i = 0; i < children.length; i++) {
        walk(children[i]);
      }
    };
    walk(ctx.detailRoot);
    return out;
  }

  function restorePageTranslationNodes(scopeRoot = null) {
    for (const node of Array.from(pageTranslateActiveNodes)) {
      if (!node || !node.isConnected) {
        pageTranslateActiveNodes.delete(node);
        continue;
      }
      if (scopeRoot && !nodeContains(scopeRoot, node)) continue;
      const meta = pageTranslateNodeMeta.get(node);
      if (meta && node.nodeValue === meta.displayed) {
        try {
          node.nodeValue = meta.original;
        } catch {}
      }
      pageTranslateNodeMeta.delete(node);
      pageTranslateActiveNodes.delete(node);
    }
  }

  function setPageTranslateCache(cacheKey, value) {
    if (pageTranslateTextCache.size >= PAGE_TRANSLATE_CACHE_LIMIT) {
      const oldestKey = pageTranslateTextCache.keys().next().value;
      if (oldestKey !== undefined) pageTranslateTextCache.delete(oldestKey);
    }
    pageTranslateTextCache.set(cacheKey, value);
  }

  async function fetchGoogleTranslateText(text, targetLang, signal) {
    if (typeof fetch !== 'function') {
      throw new Error('fetch_unavailable');
    }
    const url = `${PAGE_TRANSLATE_URL}?client=gtx&sl=auto&tl=${encodeURIComponent(targetLang)}&dt=t`;
    const body = `q=${encodeURIComponent(String(text || ''))}`;
    const res = await fetch(url, {
      method: 'POST',
      credentials: 'omit',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
      body,
      signal,
    });
    if (!res.ok) {
      if (res.status === 429 || res.status === 403) {
        googleTranslateCooldownUntil = Date.now() + 10 * 60 * 1000;
      }
      const err = new Error(`HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    const data = await res.json();
    if (!Array.isArray(data) || !Array.isArray(data[0])) {
      throw new Error('invalid_translate_payload');
    }
    return data[0].map((seg) => (Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : '')).join('');
  }

  async function fetchMyMemoryTranslateText(text, targetLang, signal) {
    if (typeof fetch !== 'function') {
      throw new Error('fetch_unavailable');
    }
    const tl = targetLang === 'zh-TW' ? 'zh-TW' : targetLang === 'ja' ? 'ja' : 'zh-CN';
    const url = `${PAGE_TRANSLATE_FALLBACK_URL}?q=${encodeURIComponent(text)}&langpair=${encodeURIComponent('en|' + tl)}`;
    const res = await fetch(url, { method: 'GET', credentials: 'omit', signal });
    if (!res.ok) {
      const err = new Error(`HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    const data = await res.json();
    const out = data?.responseData?.translatedText;
    if (
      data?.quotaFinished === true ||
      typeof out !== 'string' ||
      !out.trim() ||
      /^MYMEMORY WARNING:/i.test(out) ||
      /^QUERY LENGTH LIMIT EXCEEDED/i.test(out)
    ) {
      throw new Error('fallback_translate_failed');
    }
    return out;
  }

  async function translateBatchViaMyMemory(batch, targetLang, signal) {
    // MyMemory caps q at ~500 raw chars; split into small chunks and run with bounded concurrency.
    const chunks = [];
    let cur = [];
    let curLen = 0;
    for (const item of batch) {
      const trimmed = item.length > PAGE_TRANSLATE_MYMEMORY_MAX_LEN ? item.slice(0, PAGE_TRANSLATE_MYMEMORY_MAX_LEN) : item;
      const addLen = trimmed.length + (cur.length > 0 ? 1 : 0);
      if (cur.length > 0 && curLen + addLen > PAGE_TRANSLATE_MYMEMORY_MAX_LEN) {
        chunks.push(cur);
        cur = [];
        curLen = 0;
      }
      cur.push({ orig: item, q: trimmed });
      curLen += trimmed.length + (cur.length > 1 ? 1 : 0);
    }
    if (cur.length > 0) chunks.push(cur);

    let nextIdx = 0;
    const workerCount = Math.min(3, chunks.length);
    const workers = Array.from({ length: workerCount }, async () => {
      while (nextIdx < chunks.length) {
        if (signal?.aborted) throw new Error('aborted');
        const chunk = chunks[nextIdx++];
        if (chunk.length === 1) {
          const translated = await fetchMyMemoryTranslateText(chunk[0].q, targetLang, signal);
          setPageTranslateCache(`${targetLang}\0${chunk[0].orig}`, translated);
          continue;
        }
        const joined = chunk.map((c) => c.q).join('\n');
        const translatedBlock = await fetchMyMemoryTranslateText(joined, targetLang, signal);
        const lines = translatedBlock.split('\n');
        if (lines.length === chunk.length) {
          for (let i = 0; i < chunk.length; i++) {
            setPageTranslateCache(`${targetLang}\0${chunk[i].orig}`, lines[i]);
          }
        } else {
          for (const entry of chunk) {
            if (signal?.aborted) throw new Error('aborted');
            const single = await fetchMyMemoryTranslateText(entry.q, targetLang, signal);
            setPageTranslateCache(`${targetLang}\0${entry.orig}`, single);
          }
        }
      }
    });
    await Promise.all(workers);
  }

  async function translateTextsInBatches(uniqueTexts, targetLang, signal) {
    const batches = [];
    let current = [];
    let currentEncodedLen = 0;
    for (const text of uniqueTexts) {
      const encLen = encodeURIComponent(text).length + 3; // + %0A
      if (
        current.length > 0 &&
        (current.length >= PAGE_TRANSLATE_MAX_BATCH_ITEMS || currentEncodedLen + encLen > PAGE_TRANSLATE_MAX_ENCODED_LEN)
      ) {
        batches.push(current);
        current = [];
        currentEncodedLen = 0;
      }
      current.push(text);
      currentEncodedLen += encLen;
    }
    if (current.length > 0) batches.push(current);

    for (const batch of batches) {
      if (signal?.aborted) throw new Error('aborted');
      const useFallbackDirect = Date.now() < googleTranslateCooldownUntil;
      if (useFallbackDirect) {
        await translateBatchViaMyMemory(batch, targetLang, signal);
        continue;
      }
      try {
        if (batch.length === 1) {
          const translated = await fetchGoogleTranslateText(batch[0], targetLang, signal);
          setPageTranslateCache(`${targetLang}\0${batch[0]}`, translated);
          continue;
        }
        const joined = batch.join('\n');
        const translatedBlock = await fetchGoogleTranslateText(joined, targetLang, signal);
        const lines = translatedBlock.split('\n');
        if (lines.length === batch.length) {
          for (let i = 0; i < batch.length; i++) {
            setPageTranslateCache(`${targetLang}\0${batch[i]}`, lines[i]);
          }
        } else {
          for (const item of batch) {
            if (signal?.aborted) throw new Error('aborted');
            const single = await fetchGoogleTranslateText(item, targetLang, signal);
            setPageTranslateCache(`${targetLang}\0${item}`, single);
          }
        }
      } catch (err) {
        if (signal?.aborted || err?.message === 'aborted') throw err;
        // Fall back to MyMemory when Google Translate rate-limits (HTTP 429) or fails.
        await translateBatchViaMyMemory(batch, targetLang, signal);
      }
    }
  }

  function applyCachedTranslationsToNodes(nodes, targetLang) {
    let applied = 0;
    for (const node of nodes) {
      if (!node || !node.isConnected) continue;
      let meta = pageTranslateNodeMeta.get(node);
      if (!meta) {
        meta = { original: node.nodeValue || '', translations: new Map() };
        pageTranslateNodeMeta.set(node, meta);
      }
      const norm = normalizeTranslateSource(meta.original);
      const translated = meta.translations.get(targetLang) || pageTranslateTextCache.get(`${targetLang}\0${norm}`);
      if (typeof translated === 'string' && translated.trim()) {
        meta.translations.set(targetLang, translated);
        const nextVal = keepPageTerm(norm) ? meta.original : preserveOuterWhitespace(meta.original, translated);
        meta.displayed = nextVal;
        if (node.nodeValue !== nextVal) {
          node.nodeValue = nextVal;
        }
        pageTranslateActiveNodes.add(node);
        applied += 1;
      }
    }
    return applied;
  }

  function clearPageTranslateErrorTimer() {
    if (pageTranslateState.errorTimer) {
      clearTimeout(pageTranslateState.errorTimer);
      pageTranslateState.errorTimer = null;
    }
  }

  function abortPageTranslateRequest() {
    if (pageTranslateState.abortCtrl) {
      try {
        pageTranslateState.abortCtrl.abort();
      } catch {}
      pageTranslateState.abortCtrl = null;
    }
  }

  function renderPageTranslateButton() {
    const btn = pageTranslateState.btn;
    if (!btn || !btn.isConnected) return;
    const lang = getLang();
    const s = getPageTranslateStrings(lang);
    const status = pageTranslateState.status;
    const isSkills = pageTranslateState.kind === 'skills';
    const label =
      status === 'loading'
        ? s.loading
        : status === 'translated'
        ? s.showOriginal
        : status === 'error'
        ? pageTranslateState.errorMsg || s.error
        : isSkills
        ? s.translateSkills
        : s.translate;
    const title = status === 'translated' ? s.tipOriginal : isSkills ? s.tipTranslateSkills : s.tipTranslate;
    const renderKey = `${status}|${lang}|${pageTranslateState.kind}|${label}|${title}`;
    if (btn.getAttribute('data-ag-cs-pt-key') === renderKey) return;
    btn.setAttribute('data-ag-cs-pt-key', renderKey);

    btn.classList.toggle('is-loading', status === 'loading');
    btn.classList.toggle('is-translated', status === 'translated');
    btn.classList.toggle('is-error', status === 'error');
    btn.disabled = status === 'loading';
    btn.setAttribute('aria-busy', status === 'loading' ? 'true' : 'false');
    btn.setAttribute('aria-pressed', status === 'translated' ? 'true' : 'false');
    btn.title = title;

    const iconSvg =
      status === 'loading'
        ? '<svg class="ag-cs-pt-ico ag-cs-pt-spin" viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="8" cy="8" r="5.5" stroke="currentColor" stroke-width="1.6" stroke-opacity="0.28"/><path d="M13.5 8a5.5 5.5 0 0 0-5.5-5.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>'
        : '<svg class="ag-cs-pt-ico" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M2.5 4h6.5M5.75 2.5V4m2.1 0c-.5 2.3-1.8 4.2-4.35 5.6m.95-3.4c.85 1.35 2.05 2.45 3.45 3.2M9.2 13.5l2.25-6.2h.7l2.25 6.2m-4.2-1.8h3.2" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    btn.innerHTML = `${iconSvg}<span class="ag-cs-pt-label">${escapeHtml(label)}</span>`;
  }

  function showPageTranslateTransientError(msg) {
    clearPageTranslateErrorTimer();
    pageTranslateState.status = 'error';
    pageTranslateState.errorMsg = msg;
    renderPageTranslateButton();
    pageTranslateState.errorTimer = setTimeout(() => {
      pageTranslateState.errorTimer = null;
      if (runtime.destroyed) return;
      if (pageTranslateState.status === 'error') {
        pageTranslateState.status = 'idle';
        pageTranslateState.errorMsg = '';
        renderPageTranslateButton();
      }
    }, 3000);
  }

  async function onPageTranslateButtonClick(ev) {
    if (ev) {
      ev.preventDefault();
      ev.stopPropagation();
    }
    if (runtime.destroyed || pageTranslateState.status === 'loading') return;
    const lang = getLang();
    const targetLang = getPageTranslateTarget(lang);
    if (!targetLang) return;
    const ctx = findPluginDetailContext();
    if (!ctx) return;
    const s = getPageTranslateStrings(lang);

    if (pageTranslateState.status === 'translated') {
      restorePageTranslationNodes(ctx.detailRoot);
      pageTranslateState.status = 'idle';
      pageTranslateState.errorMsg = '';
      renderPageTranslateButton();
      return;
    }

    const nodes = collectTranslatableTextNodes(ctx);
    if (!nodes.length) {
      showPageTranslateTransientError(s.empty);
      return;
    }

    const missingSet = new Set();
    for (const node of nodes) {
      let meta = pageTranslateNodeMeta.get(node);
      if (!meta) {
        meta = { original: node.nodeValue || '', translations: new Map() };
        pageTranslateNodeMeta.set(node, meta);
      }
      const norm = normalizeTranslateSource(meta.original);
      if (!norm) continue;
      if (!meta.translations.has(targetLang) && !pageTranslateTextCache.has(`${targetLang}\0${norm}`)) {
        missingSet.add(norm);
      }
    }

    if (missingSet.size === 0) {
      applyCachedTranslationsToNodes(nodes, targetLang);
      clearPageTranslateErrorTimer();
      pageTranslateState.status = 'translated';
      pageTranslateState.errorMsg = '';
      renderPageTranslateButton();
      return;
    }

    clearPageTranslateErrorTimer();
    abortPageTranslateRequest();
    const seq = ++pageTranslateState.reqSeq;
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    pageTranslateState.abortCtrl = ctrl;
    pageTranslateState.status = 'loading';
    pageTranslateState.errorMsg = '';
    renderPageTranslateButton();

    const timeoutId = ctrl ? setTimeout(() => ctrl.abort(), PAGE_TRANSLATE_TIMEOUT_MS) : null;
    try {
      await translateTextsInBatches(Array.from(missingSet), targetLang, ctrl?.signal);
      if (runtime.destroyed || seq !== pageTranslateState.reqSeq) return;
      const liveCtx = findPluginDetailContext();
      if (!liveCtx || liveCtx.pageKey !== ctx.pageKey) {
        pageTranslateState.status = 'idle';
        renderPageTranslateButton();
        return;
      }
      const applied = applyCachedTranslationsToNodes(collectTranslatableTextNodes(liveCtx), targetLang);
      pageTranslateState.status = applied > 0 ? 'translated' : 'idle';
      renderPageTranslateButton();
    } catch {
      if (runtime.destroyed || seq !== pageTranslateState.reqSeq) return;
      showPageTranslateTransientError(s.error);
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
      if (pageTranslateState.abortCtrl === ctrl) {
        pageTranslateState.abortCtrl = null;
      }
    }
  }

  function teardownPageTranslate() {
    pageTranslateState.reqSeq += 1;
    abortPageTranslateRequest();
    clearPageTranslateErrorTimer();
    restorePageTranslationNodes();
    if (pageTranslateState.btn) {
      try {
        pageTranslateState.btn.remove();
      } catch {}
      pageTranslateState.btn = null;
    }
    pageTranslateState.status = 'idle';
    pageTranslateState.kind = 'page';
    pageTranslateState.pageKey = '';
    pageTranslateState.errorMsg = '';
  }

  function syncPluginDetailTranslateButton() {
    const lang = getLang();
    const targetLang = runtime.cfg.pluginPageTranslate === false ? '' : getPageTranslateTarget(lang);
    const ctx = targetLang ? findPluginDetailContext() : null;

    if (!targetLang || !ctx || !ctx.mountParent) {
      if (pageTranslateState.btn || pageTranslateActiveNodes.size > 0) {
        teardownPageTranslate();
      }
      return;
    }

    if (pageTranslateState.lang && pageTranslateState.lang !== lang) {
      pageTranslateState.reqSeq += 1;
      abortPageTranslateRequest();
      clearPageTranslateErrorTimer();
      restorePageTranslationNodes();
      pageTranslateState.status = 'idle';
      pageTranslateState.errorMsg = '';
    }
    pageTranslateState.lang = lang;
    const depth = runtime.cfg.translationDepth === 'keep-terms' ? 'keep-terms' : 'full';
    if (depth !== pageTranslateState.depth) {
      pageTranslateState.depth = depth;
      // Never translate on a preference change. Only re-display intact term
      // labels for which the user previously requested a page translation.
      for (const node of pageTranslateActiveNodes) {
        const meta = pageTranslateNodeMeta.get(node);
        if (meta && node.nodeValue === meta.displayed && !isProtectedPageRoot(node.parentElement) &&
            globalThis.__agCsI18nCore?.isTechnicalTerm?.(normalizeTranslateSource(meta.original))) {
          applyCachedTranslationsToNodes([node], targetLang);
        }
      }
    }

    if (pageTranslateState.pageKey && pageTranslateState.pageKey !== ctx.pageKey) {
      pageTranslateState.reqSeq += 1;
      abortPageTranslateRequest();
      clearPageTranslateErrorTimer();
      pageTranslateState.status = hasActiveTranslatedNodesIn(ctx.detailRoot) ? 'translated' : 'idle';
      pageTranslateState.errorMsg = '';
    }
    pageTranslateState.pageKey = ctx.pageKey;
    pageTranslateState.kind = ctx.kind || 'page';

    let btn = pageTranslateState.btn;
    const needRemount = !btn || !btn.isConnected || btn.parentElement !== ctx.mountParent;
    if (needRemount) {
      if (btn) {
        try {
          btn.remove();
        } catch {}
      }
      document.querySelectorAll('.' + PAGE_TRANSLATE_BTN_CLS).forEach((el) => el.remove());
      btn = document.createElement('button');
      btn.type = 'button';
      btn.className = PAGE_TRANSLATE_BTN_CLS;
      btn.setAttribute('data-ag-no-i18n', '1');
      btn.addEventListener('click', onPageTranslateButtonClick);
      if (ctx.beforeNode && ctx.beforeNode.parentElement === ctx.mountParent) {
        ctx.mountParent.insertBefore(btn, ctx.beforeNode);
      } else {
        ctx.mountParent.appendChild(btn);
      }
      pageTranslateState.btn = btn;
    }
    btn.classList.toggle('is-header', Boolean(ctx.inHeader));
    btn.classList.toggle('is-in-action-group', Boolean(ctx.inActionGroup));
    btn.classList.toggle('is-section', Boolean(ctx.inSection));

    renderPageTranslateButton();
  }

  return {
    SETTINGS_SEC_ID, fetchGoogleTranslateText, teardownPageTranslate,
    syncPluginDetailTranslateButton,
  };
});
