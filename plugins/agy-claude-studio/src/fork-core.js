(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.__agCsForkCore = factory();
})(typeof globalThis !== 'undefined' ? globalThis : window, function () {
  const NATIVE_FORK_LABEL_RE = /fork|分支|分叉|フォーク/i;
  const SUBAGENT_CONTAINER_SEL = '[data-testid="subagent-tab-conversation"]';
  const RESPONSE_SEL = '[data-testid="agent-response"]';

  function isNativeForkFlagEnabled(featureFlags) {
    try {
      return Boolean(
        featureFlags &&
          typeof featureFlags.get === 'function' &&
          featureFlags.get('conversationView')?.conversationForkingEnabled === true
      );
    } catch {
      return false;
    }
  }

  function getFiberFromEl(el, allowContainer = false) {
    if (!el || typeof el !== 'object') return null;
    try {
      const keys = Object.keys(el);
      for (let i = 0; i < keys.length; i += 1) {
        if (keys[i].startsWith('__reactFiber$')) return el[keys[i]];
      }
      if (allowContainer) {
        for (let i = 0; i < keys.length; i += 1) {
          if (keys[i].startsWith('__reactContainer$')) return el[keys[i]];
        }
      }
      for (let i = 0; i < keys.length; i += 1) {
        if (keys[i].startsWith('__reactFiber')) return el[keys[i]];
      }
    } catch {}
    return null;
  }

  function hasForkIdPrefix(val) {
    return typeof val === 'string' && val.startsWith('fork-');
  }

  function hasNativeForkButton(barEl) {
    if (!barEl || typeof barEl.querySelectorAll !== 'function') return false;
    if (typeof barEl.querySelector === 'function') {
      const targetOpt = barEl.querySelector('[data-testid*="fork"]');
      if (targetOpt && !targetOpt.closest?.('.ag-cs-fork-btn')) return true;
    }
    const buttons = barEl.querySelectorAll('button');
    for (let i = 0; i < buttons.length; i += 1) {
      const btn = buttons[i];
      if (!btn || btn.classList?.contains?.('ag-cs-fork-btn')) continue;

      const testId = String(btn.getAttribute?.('data-testid') || '');
      const tooltipId = String(btn.getAttribute?.('data-tooltip-id') || '');
      const btnId = String(btn.getAttribute?.('id') || btn.id || '');
      if (/fork/i.test(testId) || hasForkIdPrefix(tooltipId) || hasForkIdPrefix(btnId)) {
        return true;
      }

      if (
        typeof btn.querySelector === 'function' &&
        btn.querySelector('[data-icon="fork_left"], [name="fork_left"], [data-testid*="fork"]')
      ) {
        return true;
      }

      const txt = String(btn.textContent || '');
      if (txt.includes('fork_left')) return true;

      const fiber = getFiberFromEl(btn);
      if (fiber) {
        let f = fiber;
        for (let d = 0; f && d < 6; d += 1, f = f.return) {
          const mp = f.memoizedProps;
          if (mp && (hasForkIdPrefix(mp.id) || hasForkIdPrefix(mp['data-tooltip-id']))) {
            return true;
          }
        }
      }

      const aria = String(btn.getAttribute?.('aria-label') || '');
      const title = String(btn.getAttribute?.('title') || '');
      if (NATIVE_FORK_LABEL_RE.test(aria) || NATIVE_FORK_LABEL_RE.test(title)) {
        return true;
      }
    }
    return false;
  }

  function extractStepIndexFromSteps(steps) {
    if (!Array.isArray(steps) || steps.length === 0) return -1;
    for (let i = steps.length - 1; i >= 0; i -= 1) {
      const st = steps[i];
      const metaIdx = st?.metadata?.sourceTrajectoryStepInfo?.stepIndex;
      if (Number.isInteger(metaIdx) && metaIdx >= 0) return metaIdx;
      const directIdx = st?.stepIndex;
      if (Number.isInteger(directIdx) && directIdx >= 0) return directIdx;
    }
    return -1;
  }

  function extractDomResponseText(respEl) {
    if (!respEl) return '';
    const parts = [];
    const walk = (node) => {
      if (!node) return;
      if (node.nodeType === 3) {
        parts.push(node.nodeValue || node.textContent || '');
        return;
      }
      const tag = String(node.tagName || '').toUpperCase();
      if (tag === 'BUTTON' || node.classList?.contains?.('sr-only')) return;
      if (typeof node.className === 'string' && /\bag-cs-/.test(node.className)) return;
      if (node.getAttribute?.('aria-hidden') === 'true') return;
      const kids = node.childNodes && node.childNodes.length ? node.childNodes : node.children;
      if (kids && kids.length) {
        for (let i = 0; i < kids.length; i += 1) walk(kids[i]);
      } else if (node.textContent) {
        parts.push(node.textContent);
      }
    };
    walk(respEl);
    return parts.join(' ').replace(/\s+/g, ' ').trim();
  }

  function alignPlannerResponseStepIndex(steps, respEl, doc) {
    if (!Array.isArray(steps) || steps.length === 0) return -1;
    const allPlanner = [];
    for (let i = 0; i < steps.length; i += 1) {
      const st = steps[i];
      const c = String(st?.step?.case || st?.type || '').toLowerCase();
      if (c.includes('plannerresponse') || c.includes('planner_response') || c.includes('assistant')) {
        const realIdx = st?.metadata?.sourceTrajectoryStepInfo?.stepIndex;
        const fallbackIdx = st?.stepIndex;
        const stepIndex =
          Number.isInteger(realIdx) && realIdx >= 0
            ? realIdx
            : Number.isInteger(fallbackIdx) && fallbackIdx >= 0
            ? fallbackIdx
            : i;
        const rawText = String(
          st?.step?.value?.response ||
            st?.step?.value?.modifiedResponse ||
            st?.step?.value?.text ||
            ''
        ).trim();
        const fullText = rawText.replace(/\s+/g, ' ').trim();
        allPlanner.push({
          stepIndex,
          fullText,
          cleanText: fullText.slice(0, 80),
        });
      }
    }
    const responseSteps = allPlanner.filter((item) => item.fullText.length > 0);
    if (responseSteps.length === 0) return -1;

    const d = doc || (typeof document !== 'undefined' ? document : null);
    const targetResp =
      respEl && typeof respEl.closest === 'function'
        ? respEl.closest(RESPONSE_SEL) || respEl
        : respEl;
    const allResp =
      d && typeof d.querySelectorAll === 'function'
        ? Array.from(d.querySelectorAll(RESPONSE_SEL)).filter(
            (el) => !el.closest?.(SUBAGENT_CONTAINER_SEL)
          )
        : [];
    const domIdx = targetResp ? allResp.indexOf(targetResp) : -1;
    const domFull = extractDomResponseText(targetResp);

    if (!domFull) return -1;

    // 1. Prefer full normalized text match before any prefix/position heuristic.
    const exactMatches = responseSteps.filter((item) => item.fullText === domFull);
    if (exactMatches.length === 1) {
      return exactMatches[0].stepIndex;
    }
    if (exactMatches.length > 1) {
      if (
        domIdx >= 0 &&
        allResp.length === responseSteps.length &&
        responseSteps[domIdx]?.fullText === domFull
      ) {
        return responseSteps[domIdx].stepIndex;
      }
      return -1;
    }

    // 2. Fallback to longer prefix/containment matching only when a single unique candidate matches.
    if (domFull.length >= 6) {
      const prefixMatches = responseSteps.filter((cand) => {
        if (!cand.fullText) return false;
        const cmpLen = Math.min(80, domFull.length, cand.fullText.length);
        if (cmpLen < 6) return false;
        const domHead = domFull.slice(0, cmpLen);
        const candHead = cand.fullText.slice(0, cmpLen);
        return (
          cand.fullText.startsWith(domHead) ||
          domFull.startsWith(candHead) ||
          (domFull.length >= 16 && cand.fullText.includes(domFull.slice(0, Math.min(80, domFull.length)))) ||
          (cand.fullText.length >= 16 && domFull.includes(cand.fullText.slice(0, Math.min(80, cand.fullText.length))))
        );
      });
      if (prefixMatches.length === 1) {
        return prefixMatches[0].stepIndex;
      }
    }

    return -1;
  }

  function extractStepIndexFromFiber(anchorEl, respEl, doc) {
    let trajSteps = null;
    const probes = [];
    if (anchorEl) probes.push(anchorEl);
    if (respEl && respEl !== anchorEl) probes.push(respEl);

    for (let p = 0; p < probes.length; p += 1) {
      let node = getFiberFromEl(probes[p]);
      for (let i = 0; node && i < 60; i += 1, node = node.return) {
        const mp = node.memoizedProps;
        if (!mp || typeof mp !== 'object') continue;
        if (Array.isArray(mp.steps) && mp.steps.length) {
          const idx = extractStepIndexFromSteps(mp.steps);
          if (idx >= 0) return idx;
        }
        if (Array.isArray(mp.container?.steps) && mp.container.steps.length) {
          const idx = extractStepIndexFromSteps(mp.container.steps);
          if (idx >= 0) return idx;
        }
        const metaIdx = mp.step?.metadata?.sourceTrajectoryStepInfo?.stepIndex;
        if (Number.isInteger(metaIdx) && metaIdx >= 0) return metaIdx;
        if (Number.isInteger(mp.stepIndex) && mp.stepIndex >= 0) return mp.stepIndex;
        if (!trajSteps && Array.isArray(mp.trajectorySteps) && mp.trajectorySteps.length) {
          trajSteps = mp.trajectorySteps;
        }
      }
    }

    if (trajSteps) {
      return alignPlannerResponseStepIndex(trajSteps, respEl || anchorEl, doc);
    }
    return -1;
  }

  function extractStepIndexFromTrajectory(trajRes, respEl, doc) {
    const steps =
      trajRes?.trajectory?.steps ||
      trajRes?.steps ||
      (Array.isArray(trajRes) ? trajRes : null);
    if (!Array.isArray(steps) || steps.length === 0) return -1;
    return alignPlannerResponseStepIndex(steps, respEl, doc);
  }

  function isFieldsetDisabled(el) {
    const fs = el?.closest?.('fieldset');
    if (!fs) return false;
    return fs.disabled === true || (typeof fs.hasAttribute === 'function' && fs.hasAttribute('disabled'));
  }

  function isTurnRunningFromFiber(anchorEl, respEl) {
    if (isFieldsetDisabled(anchorEl) || isFieldsetDisabled(respEl)) return true;
    const probes = [];
    if (anchorEl) probes.push(anchorEl);
    if (respEl && respEl !== anchorEl) probes.push(respEl);
    for (let p = 0; p < probes.length; p += 1) {
      let node = getFiberFromEl(probes[p]);
      for (let i = 0; node && i < 60; i += 1, node = node.return) {
        const mp = node.memoizedProps;
        if (!mp || typeof mp !== 'object') continue;
        if (mp.isRunning === true && (mp.isLatest === true || mp.container?.isLatest === true)) {
          return true;
        }
      }
    }
    return false;
  }

  // The DOM's __reactFiber$ pointer may be an alternate from a previous render.
  // Read props only below this row's actual view; walk further only to identify
  // the committed root. Never try siblings, child trees, context services or RPC.
  // Live Antigravity HostRoot sits ~276 Fibers above a user-input-step row.
  function readCascadeIdFromObject(obj) {
    if (!obj || typeof obj !== 'object') return '';
    const candidates = [
      obj.cascadeId,
      obj.conversationId,
      obj.cascadeContext?.state?.conversationId,
      obj.cascadeContext?.state?.agentStateProvider?.getState?.()?.conversationId,
      obj.agentStateProvider?.getState?.()?.conversationId,
    ];
    for (let i = 0; i < candidates.length; i += 1) {
      const c = candidates[i];
      if (typeof c === 'string' && c.trim().length > 6) return c.trim();
    }
    return '';
  }

  function isActiveBattleInfo(info) {
    if (!info || typeof info !== 'object') return false;
    const resolved =
      (info.endType !== undefined && info.endType !== 0) ||
      Boolean(
        info.winningConversationId &&
          Array.isArray(info.childrenConversationIds) &&
          info.childrenConversationIds.includes(info.winningConversationId)
      );
    return !resolved;
  }

  function getSummaryFromStoreState(state, cascadeId) {
    if (!state || typeof state !== 'object' || !cascadeId) return null;
    const summaries = state.trajectorySummaries?.summaries;
    const extSummaries = state.trajectorySummaries?.externalSummaries;
    return summaries?.[cascadeId] ?? extSummaries?.[cascadeId] ?? null;
  }

  function isBattleInStoreState(state, cascadeId) {
    if (!state || typeof state !== 'object' || !cascadeId) return false;
    const summaries = state.trajectorySummaries?.summaries;
    const summary = getSummaryFromStoreState(state, cascadeId);
    if (summary) {
      if (summary.trajectoryMetadata?.isBattleModeFork) return true;
      if (isActiveBattleInfo(summary.battleModeInfo)) return true;
      const parentId = summary.trajectoryMetadata?.battleModeMetadata?.parentConversationId;
      if (parentId) {
        const parentSummary = getSummaryFromStoreState(state, parentId);
        if (isActiveBattleInfo(parentSummary?.battleModeInfo)) return true;
      }
    }
    if (summaries && typeof summaries === 'object') {
      for (const k of Object.keys(summaries)) {
        const s = summaries[k];
        if (
          Array.isArray(s?.battleModeInfo?.childrenConversationIds) &&
          s.battleModeInfo.childrenConversationIds.includes(cascadeId) &&
          isActiveBattleInfo(s.battleModeInfo)
        ) {
          return true;
        }
      }
    }
    return false;
  }

  function inspectHostForkContext(anchorEl, doc, win, opts = {}) {
    const d = doc || (typeof document !== 'undefined' ? document : null);
    const w = win || (typeof window !== 'undefined' ? window : globalThis);
    const needRouter = opts?.needRouter !== false;

    let svc = null;
    let fallbackSvc = null;
    let router = null;
    let store = null;
    let featureFlags = null;
    let cascadeId = '';
    let nativeForkEnabled = false;
    let isBattleConversation = false;
    const isRunning = isTurnRunningFromFiber(anchorEl, null);
    let forkExplicitlyDisabled = false;
    let remoteFlagSeen = false;
    let remoteCapsDisabledSeen = false;

    if (needRouter && w && w.__TSR_ROUTER__ && typeof w.__TSR_ROUTER__.navigate === 'function') {
      router = w.__TSR_ROUTER__;
    }

    const seenValues = new Set();
    const collectedValues = [];
    const pushValue = (val) => {
      if (!val || typeof val !== 'object' || seenValues.has(val)) return;
      seenValues.add(val);
      collectedValues.push(val);
    };

    const walkUp = (el, maxDepth) => {
      let node = getFiberFromEl(el);
      for (let depth = 0; node && depth < maxDepth; depth += 1, node = node.return) {
        const mp = node.memoizedProps;
        if (mp && typeof mp === 'object') {
          if (mp.value && typeof mp.value === 'object') pushValue(mp.value);
          pushValue(mp);
        }
        for (let dep = node.dependencies && node.dependencies.firstContext; dep; dep = dep.next) {
          if (dep.memoizedValue && typeof dep.memoizedValue === 'object') {
            pushValue(dep.memoizedValue);
          }
        }
      }
    };

    if (anchorEl) walkUp(anchorEl, 120);
    if (d && typeof d.querySelector === 'function') {
      const cv = d.querySelector('[data-testid="conversation-view"]');
      const ib = d.querySelector('[data-testid="agent-input-box"]');
      const rootEl = d.getElementById?.('root') || d.body?.firstElementChild;
      const rootChild = rootEl?.firstElementChild || rootEl;
      if (cv && cv !== anchorEl) walkUp(cv, 120);
      if (ib && ib !== anchorEl) walkUp(ib, 120);
      if (rootChild && rootChild !== anchorEl) walkUp(rootChild, 80);
    }

    const inspectVal = (v) => {
      if (!v || typeof v !== 'object') return;
      if (typeof v.forkConversation === 'function') {
        if (!svc) svc = v;
      } else if (!fallbackSvc && typeof v.getCascadeTrajectory === 'function') {
        fallbackSvc = v;
      }
      if (!router && typeof v.navigate === 'function' && v.routesByPath) {
        router = v;
      }
      if (!store && v.store && typeof v.store.getState === 'function') {
        store = v.store;
      } else if (!store && typeof v.getState === 'function' && v.getState()?.trajectorySummaries) {
        store = v;
      }
      if (!featureFlags && typeof v.get === 'function') {
        try {
          if (
            Array.isArray(v.featureNames) ||
            v.get('conversationView') !== undefined ||
            v.get('remoteConversationCapabilities') !== undefined
          ) {
            featureFlags = v;
          }
        } catch {}
      }
      if (!cascadeId) {
        cascadeId = readCascadeIdFromObject(v);
      }
      if (!nativeForkEnabled && isNativeForkFlagEnabled(v)) {
        nativeForkEnabled = true;
      }
      if (
        !isBattleConversation &&
        (v.isBattleConversation === true ||
          v.isBattleContext === true ||
          v.cascadeContext?.state?.isBattleConversation === true)
      ) {
        isBattleConversation = true;
      }
      if (v.isCloud === true || v.isRemote === true || v.backendType === 2) {
        remoteFlagSeen = true;
      }
      if (v.remoteConversationCapabilities?.fork === false) {
        remoteCapsDisabledSeen = true;
      }
      if (
        v.capabilities?.fork === false ||
        v.remoteCapabilities?.fork === false ||
        v.cascadeCapabilities?.fork === false ||
        v.forkCapable === false
      ) {
        forkExplicitlyDisabled = true;
      }
    };

    for (let i = 0; i < collectedValues.length; i += 1) {
      inspectVal(collectedValues[i]);
    }

    if ((!svc || (needRouter && !router)) && d) {
      const rootEl = d.getElementById?.('root') || d.body?.firstElementChild;
      const rootFiber = getFiberFromEl(rootEl, true);
      if (rootFiber) {
        const seenFibers = new Set();
        const stack = [rootFiber];
        let steps = 0;
        while (stack.length > 0 && steps < 5000 && (!svc || (needRouter && !router))) {
          steps += 1;
          const f = stack.pop();
          if (!f || seenFibers.has(f)) continue;
          seenFibers.add(f);
          const mp = f.memoizedProps;
          if (mp && typeof mp === 'object') {
            if (mp.value && typeof mp.value === 'object') {
              pushValue(mp.value);
              inspectVal(mp.value);
            }
            pushValue(mp);
            inspectVal(mp);
          }
          for (let dep = f.dependencies && f.dependencies.firstContext; dep; dep = dep.next) {
            if (dep.memoizedValue && typeof dep.memoizedValue === 'object') {
              pushValue(dep.memoizedValue);
              inspectVal(dep.memoizedValue);
            }
          }
          if (f.child) stack.push(f.child);
          if (f.sibling) stack.push(f.sibling);
        }
      }
    }

    if (!svc) svc = fallbackSvc;

    if (!cascadeId) {
      const domCid =
        anchorEl?.closest?.('[data-cascade-id]')?.getAttribute?.('data-cascade-id') ||
        d?.querySelector?.('[data-testid="conversation-view"]')?.getAttribute?.('data-cascade-id') ||
        '';
      if (typeof domCid === 'string' && domCid.trim().length > 6) {
        cascadeId = domCid.trim();
      }
    }

    if (!cascadeId && w && w.location) {
      const locStr = String(w.location.pathname || w.location.href || '');
      const m = locStr.match(/\/c\/([a-zA-Z0-9_-]{8,})/);
      if (m) cascadeId = m[1];
    }

    if (cascadeId) {
      for (let i = 0; i < collectedValues.length; i += 1) {
        const v = collectedValues[i];
        try {
          if (v?.isBattleConversation?.[cascadeId] === true) {
            isBattleConversation = true;
          }
          if (v?.capabilities?.[cascadeId]?.fork === false) {
            forkExplicitlyDisabled = true;
          }
          if (typeof v?.getCapabilities === 'function' && v.getCapabilities(cascadeId)?.fork === false) {
            forkExplicitlyDisabled = true;
          }
        } catch {}
      }
    }

    let storeState = null;
    try {
      storeState = store && typeof store.getState === 'function' ? store.getState() : null;
    } catch {}

    if (!isBattleConversation && storeState && cascadeId && isBattleInStoreState(storeState, cascadeId)) {
      isBattleConversation = true;
    }

    if (!forkExplicitlyDisabled) {
      try {
        const summary = storeState && cascadeId ? getSummaryFromStoreState(storeState, cascadeId) : null;
        const isRemote = Boolean(
          summary?.cloud === true ||
            summary?.backendType === 2 ||
            summary?.trajectoryMetadata?.backendType === 2 ||
            remoteFlagSeen
        );
        if (isRemote) {
          const remoteCaps = featureFlags ? featureFlags.get('remoteConversationCapabilities') : null;
          if ((remoteCaps && typeof remoteCaps === 'object' && remoteCaps.fork !== true) || remoteCapsDisabledSeen) {
            forkExplicitlyDisabled = true;
          }
        }
      } catch {}
    }

    const forkCapable = Boolean(
      svc && typeof svc.forkConversation === 'function' && !forkExplicitlyDisabled
    );

    return {
      svc,
      router,
      store,
      cascadeId,
      nativeForkEnabled,
      isBattleConversation,
      isRunning,
      forkCapable,
    };
  }

  function buildForkPayload(cascadeId, stepIndex, targetForkWorkspace = 1) {
    const payload = {
      sourceCascadeId: String(cascadeId || '').trim(),
      targetForkWorkspace: Number.isInteger(targetForkWorkspace) ? targetForkWorkspace : 1,
    };
    if (Number.isInteger(stepIndex) && stepIndex >= 0) {
      payload.forkAtStepIndex = stepIndex;
    }
    return payload;
  }

  function extractNewCascadeId(res) {
    if (typeof res === 'string') return res.trim();
    if (!res || typeof res !== 'object') return '';
    return String(res.newCascadeId || res.cascadeId || res.conversationId || '').trim();
  }

  function classifyForkError(err) {
    if (err && typeof err === 'object' && err.code === 'no_target') return 'no_target';
    const msg = String(err?.rawMessage || err?.message || err || '').toLowerCase();
    if (msg.includes('subagent') && (msg.includes('not supported') || msg.includes('fork'))) {
      return 'subagent';
    }
    if (
      msg.includes('no conversation to fork') ||
      msg.includes('no target') ||
      msg.includes('no_target') ||
      msg.includes('returned no cascade')
    ) {
      return 'no_target';
    }
    return 'generic';
  }

  async function navigateToForkedConversation({ router, newCascadeId, newProjectId, win } = {}) {
    const cid = String(newCascadeId || '').trim();
    if (!cid) return false;
    const w = win || (typeof window !== 'undefined' ? window : null);
    const proj = typeof newProjectId === 'string' && newProjectId.trim() ? newProjectId.trim() : '';

    if (router && typeof router.navigate === 'function') {
      try {
        await router.navigate({
          to: '/c/$cascadeId',
          params: { cascadeId: cid },
          search: (prev) => ({
            ...(prev && typeof prev === 'object' ? prev : {}),
            ...(proj ? { project: proj } : {}),
          }),
        });
        return true;
      } catch {}

      try {
        const nextOpts = { to: '/c/' + encodeURIComponent(cid) };
        if (proj) {
          nextOpts.search = (prev) => ({
            ...(prev && typeof prev === 'object' ? prev : {}),
            project: proj,
          });
        }
        await router.navigate(nextOpts);
        return true;
      } catch {}
    }

    if (w && w.history && typeof w.history.pushState === 'function') {
      try {
        const loc = w.location || {};
        const params = new URLSearchParams(String(loc.search || ''));
        if (proj) params.set('project', proj);
        const qs = params.toString();
        const targetPath = '/c/' + encodeURIComponent(cid) + (qs ? '?' + qs : '') + (loc.hash || '');
        w.history.pushState({}, '', targetPath);
        if (typeof w.dispatchEvent === 'function') {
          const PopEv = w.PopStateEvent || (typeof PopStateEvent === 'function' ? PopStateEvent : null);
          w.dispatchEvent(PopEv ? new PopEv('popstate') : { type: 'popstate' });
        }
        return true;
      } catch {}
    }

    return false;
  }

  function getConversationDisplayTitle(summary) {
    if (!summary || typeof summary !== 'object') return '';
    const annTitle = typeof summary.annotations?.title === 'string' ? summary.annotations.title.trim() : '';
    if (annTitle) return annTitle;
    const rawSummary = typeof summary.summary === 'string' ? summary.summary.trim() : '';
    return rawSummary;
  }

  function collectAllSummariesFromStoreState(state) {
    const out = {};
    if (!state || typeof state !== 'object') return out;
    const ts = state.trajectorySummaries;
    if (!ts || typeof ts !== 'object') return out;
    const sources = [ts.externalSummaries, ts.summaries];
    for (let i = 0; i < sources.length; i += 1) {
      const src = sources[i];
      if (!src || typeof src !== 'object') continue;
      for (const k of Object.keys(src)) {
        const val = src[k];
        if (val && typeof val === 'object') out[k] = val;
      }
    }
    return out;
  }

  function buildForkedTitle(sourceTitle, existingTitles = []) {
    const raw = String(sourceTitle || '').trim();
    if (!raw) return '';
    const suffixMatch = raw.match(/^(.*?)\s*\(Fork(?:\s+(\d+))?\)$/i);
    const base = suffixMatch && suffixMatch[1].trim() ? suffixMatch[1].trim() : raw;
    let nextNum = 1;
    if (suffixMatch && suffixMatch[1].trim()) {
      const parsed = suffixMatch[2] ? parseInt(suffixMatch[2], 10) : 1;
      nextNum = Number.isInteger(parsed) && parsed >= 1 ? parsed + 1 : 2;
    }

    const taken = new Set();
    if (Array.isArray(existingTitles) || existingTitles instanceof Set) {
      for (const t of existingTitles) {
        const norm = String(t || '').trim().toLowerCase();
        if (norm) taken.add(norm);
      }
    }

    const formatCandidate = (n) => (n <= 1 ? `${base} (Fork)` : `${base} (Fork ${n})`);
    let candidate = formatCandidate(nextNum);
    let guard = 0;
    while (taken.has(candidate.toLowerCase()) && guard < 99) {
      nextNum += 1;
      guard += 1;
      candidate = formatCandidate(nextNum);
    }
    return candidate;
  }

  async function renameForkedConversation({
    svc,
    newCascadeId,
    sourceTitle,
    existingTitles = [],
    retryDelayMs = 250,
  } = {}) {
    const cid = String(newCascadeId || '').trim();
    if (!cid || !svc || typeof svc.updateConversationAnnotations !== 'function') {
      return { ok: false, title: '' };
    }
    const nextTitle = buildForkedTitle(sourceTitle, existingTitles);
    if (!nextTitle) return { ok: false, title: '' };

    const attempt = async () => {
      await svc.updateConversationAnnotations(cid, { title: nextTitle }, true);
      return true;
    };

    try {
      await attempt();
      return { ok: true, title: nextTitle };
    } catch {}

    if (retryDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
    }
    try {
      await attempt();
      return { ok: true, title: nextTitle };
    } catch {
      return { ok: false, title: nextTitle };
    }
  }

  function parseSummaryCreatedMs(summary) {
    if (!summary || typeof summary !== 'object') return 0;
    const ct = summary.createdTime;
    if (ct == null) return 0;
    if (typeof ct === 'number') {
      if (!Number.isFinite(ct) || ct <= 0) return 0;
      return ct > 1e12 ? ct : ct * 1000;
    }
    if (typeof ct === 'bigint') {
      const n = Number(ct);
      if (!Number.isFinite(n) || n <= 0) return 0;
      return n > 1e12 ? n : n * 1000;
    }
    if (typeof ct === 'string') {
      const trimmed = ct.trim();
      if (!trimmed) return 0;
      if (/^\d+$/.test(trimmed)) {
        const n = Number(trimmed);
        return n > 1e12 ? n : n * 1000;
      }
      const parsed = Date.parse(trimmed);
      return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
    }
    if (typeof ct === 'object' && ct.seconds != null) {
      const sec = typeof ct.seconds === 'bigint' ? Number(ct.seconds) : Number(ct.seconds);
      const nanos = Number(ct.nanos || 0);
      if (!Number.isFinite(sec) || sec <= 0) return 0;
      return sec * 1000 + (Number.isFinite(nanos) ? Math.floor(nanos / 1e6) : 0);
    }
    return 0;
  }

  function findNewForksToRename({
    storeState,
    knownForkIds = null,
    renamedForkIds = null,
    nowMs = Date.now(),
    maxAgeMs = 90000,
  } = {}) {
    const all = collectAllSummariesFromStoreState(storeState);
    const ids = Object.keys(all);
    if (ids.length === 0) return [];

    const existingTitles = [];
    for (let i = 0; i < ids.length; i += 1) {
      const t = getConversationDisplayTitle(all[ids[i]]);
      if (t) existingTitles.push(t);
    }

    const candidates = [];
    for (let i = 0; i < ids.length; i += 1) {
      const cid = ids[i];
      if (knownForkIds && knownForkIds.has(cid)) continue;
      if (renamedForkIds && renamedForkIds.has(cid)) continue;

      const summary = all[cid];
      if (!summary || typeof summary !== 'object') continue;
      if (summary.trajectoryMetadata?.isBattleModeFork === true) continue;

      const parentId =
        typeof summary.forkParentConversationId === 'string'
          ? summary.forkParentConversationId.trim()
          : '';
      if (!parentId) continue;

      const createdMs = parseSummaryCreatedMs(summary);
      if (!createdMs) continue;
      const ageMs = nowMs - createdMs;
      if (ageMs < -30000 || ageMs > maxAgeMs) continue;

      const parentTitle = getConversationDisplayTitle(all[parentId]);
      if (!parentTitle) continue;

      const childTitle = getConversationDisplayTitle(summary);
      // Only auto-rename when the host kept the child untitled or copied the parent title verbatim.
      if (childTitle && childTitle.toLowerCase() !== parentTitle.toLowerCase()) continue;

      candidates.push({
        cascadeId: cid,
        parentId,
        sourceTitle: parentTitle,
        existingTitles,
      });
    }
    return candidates;
  }

  function extractForkLineageMap(storeState) {
    const lineage = new Map();
    const all = collectAllSummariesFromStoreState(storeState);
    for (const cid of Object.keys(all)) {
      const summary = all[cid];
      if (!summary || typeof summary !== 'object') continue;
      if (summary.trajectoryMetadata?.isBattleModeFork === true) continue;
      const parentId =
        typeof summary.forkParentConversationId === 'string'
          ? summary.forkParentConversationId.trim()
          : '';
      if (!parentId) continue;
      const parentSummary = all[parentId] || null;
      const parentTitle = getConversationDisplayTitle(parentSummary);
      lineage.set(cid, { parentId, parentTitle });
    }
    return lineage;
  }

  function formatForkParentTooltip(parentTitle, ui = {}) {
    const clean = String(parentTitle || '').trim();
    if (clean) {
      if (typeof ui.forkedFromTitle === 'function') return ui.forkedFromTitle(clean);
      const prefix = typeof ui.forkedFromPrefix === 'string' && ui.forkedFromPrefix ? ui.forkedFromPrefix : 'Forked from: ';
      return prefix + clean;
    }
    return (typeof ui.forkedBadgeTooltip === 'string' && ui.forkedBadgeTooltip) || 'Forked conversation';
  }

  return {
    isNativeForkFlagEnabled,
    hasNativeForkButton,
    extractStepIndexFromSteps,
    extractStepIndexFromFiber,
    extractStepIndexFromTrajectory,
    isTurnRunningFromFiber,
    inspectHostForkContext,
    buildForkPayload,
    extractNewCascadeId,
    classifyForkError,
    navigateToForkedConversation,
    getConversationDisplayTitle,
    collectAllSummariesFromStoreState,
    buildForkedTitle,
    renameForkedConversation,
    parseSummaryCreatedMs,
    findNewForksToRename,
    extractForkLineageMap,
    formatForkParentTooltip,
  };
});
