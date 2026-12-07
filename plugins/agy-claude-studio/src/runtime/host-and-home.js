(function (factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory;
  else (globalThis.__agCsRuntimeParts ||= []).push(factory);
})(function createHostAndHome(runtime) {
  const {
    usageCore, rippleCore, domTranslator, STORAGE_USAGE_CACHE_KEY, setTimeout, clearTimeout,
    requestAnimationFrame, cancelAnimationFrame, snapshotWaiters, getLang, uiText, isDarkTheme,
    scheduleSync, onStoreChanged,
  } = runtime;

  // ── Antigravity React Fiber & Store Bridge ─────────────────────────────
  let cachedSvc = null;
  let cachedStore = null;
  let cachedTrajCtx = null;
  let trajCtxScannedAnchorCount = -1;
  let lastTrajAnchorEl = null;
  let storeUnsub = null;
  let storeDebounce = null;
  const cloudOnlyCascadeIds = new Set();
  const watchedAgentProviders = new Map(); // cascadeId -> { provider, disposable, timer }

  function sameCascadeId(a, b) {
    const sa = String(a || '').trim();
    const sb = String(b || '').trim();
    if (!sa || !sb) return false;
    if (sa === sb) return true;
    const tailA = sa.includes('/') ? sa.split('/').pop() : sa;
    const tailB = sb.includes('/') ? sb.split('/').pop() : sb;
    return Boolean(tailA && tailA === tailB);
  }

  function isTrajectoriesContext(v) {
    if (!v || typeof v !== 'object') return false;
    return (
      typeof v.getAgentStates === 'function' ||
      (typeof v.peek === 'function' && typeof v.subscribe === 'function')
    );
  }

  function isAppRootStore(s) {
    if (!s || typeof s.getState !== 'function') return false;
    try {
      const st = s.getState();
      return Boolean(
        st &&
          typeof st === 'object' &&
          ('trajectorySummaries' in st ||
            'cascadeTrajectorySummaries' in st ||
            'userStatus' in st ||
            'modelQuotaApi' in st ||
            'conversation' in st)
      );
    } catch {
      return false;
    }
  }

  function ensureHooks(allowPartial = false) {
    if (runtime.destroyed) return null;
    const anchors = document.querySelectorAll(
      '[data-testid="conversation-view"], [data-testid="agent-input-box"], [data-testid="agent-response"], [data-testid="conversation-row-sidebar"], [data-testid="new-conversation-button"], [data-testid="home-greeting"]'
    );
    const primaryAnchor = anchors[0] || null;
    if (
      cachedSvc &&
      cachedStore &&
      isAppRootStore(cachedStore) &&
      (cachedTrajCtx || (trajCtxScannedAnchorCount === anchors.length && lastTrajAnchorEl === primaryAnchor))
    ) {
      return { svc: cachedSvc, store: cachedStore, trajCtx: cachedTrajCtx };
    }
    let bestRootStore = isAppRootStore(cachedStore) ? cachedStore : null;
    let fallbackStore = cachedStore || null;
    for (const el of anchors) {
      const key = Object.keys(el).find((k) => k.startsWith('__reactFiber$'));
      for (let f = key && el[key]; f && !(cachedSvc && bestRootStore && cachedTrajCtx); f = f.return) {
        const p = f.memoizedProps;
        if (p && p.store && typeof p.store.getState === 'function') {
          if (isAppRootStore(p.store)) bestRootStore = bestRootStore || p.store;
          else if (!fallbackStore) fallbackStore = p.store;
        }
        for (let d = f.dependencies && f.dependencies.firstContext; d; d = d.next) {
          const v = d.memoizedValue;
          if (!v || typeof v !== 'object') continue;
          if (!cachedSvc && typeof v.getCascadeTrajectory === 'function') cachedSvc = v;
          if (!cachedTrajCtx && isTrajectoriesContext(v)) cachedTrajCtx = v;
          if (v.store && typeof v.store.getState === 'function') {
            if (isAppRootStore(v.store)) bestRootStore = bestRootStore || v.store;
            else if (!fallbackStore) fallbackStore = v.store;
          }
        }
      }
      if (cachedSvc && bestRootStore && cachedTrajCtx) break;
    }
    trajCtxScannedAnchorCount = anchors.length;
    lastTrajAnchorEl = primaryAnchor;
    const chosenStore = bestRootStore || fallbackStore;
    if (chosenStore && chosenStore !== cachedStore) {
      if (storeUnsub) {
        try {
          storeUnsub();
        } catch {}
        storeUnsub = null;
      }
      cachedStore = chosenStore;
    }
    if (cachedStore && !storeUnsub && typeof cachedStore.subscribe === 'function') {
      storeUnsub = cachedStore.subscribe(() => {
        if (runtime.destroyed || storeDebounce) return;
        storeDebounce = setTimeout(() => {
          storeDebounce = null;
          if (!runtime.destroyed) onStoreChanged();
        }, 150);
      });
    }
    if (cachedSvc && cachedStore) return { svc: cachedSvc, store: cachedStore, trajCtx: cachedTrajCtx };
    if (allowPartial && (cachedSvc || cachedStore || cachedTrajCtx)) {
      return { svc: cachedSvc, store: cachedStore, trajCtx: cachedTrajCtx };
    }
    return null;
  }

  function findCascadeAgentStateProvider(cascadeId, scopeEl) {
    const id = String(cascadeId || '').trim();
    const peekFromTrajCtx = (ctx) => {
      if (!ctx || !id) return null;
      try {
        if (typeof ctx.peek === 'function') {
          const p = ctx.peek(id);
          if (p && typeof p.getState === 'function') return p;
        }
        if (typeof ctx.getAgentStates === 'function') {
          const states = ctx.getAgentStates();
          if (states instanceof Map) {
            const direct = states.get(id);
            if (direct?.provider && typeof direct.provider.getState === 'function') return direct.provider;
            for (const [k, entry] of states.entries()) {
              if (sameCascadeId(k, id) && entry?.provider && typeof entry.provider.getState === 'function') {
                return entry.provider;
              }
            }
          } else if (states && typeof states === 'object') {
            const direct = states[id];
            if (direct?.provider && typeof direct.provider.getState === 'function') return direct.provider;
          }
        }
      } catch {}
      return null;
    };

    const fromCached = peekFromTrajCtx(cachedTrajCtx);
    if (fromCached) return fromCached;

    const probes = [];
    if (scopeEl) probes.push(scopeEl);
    const cv = document.querySelector('[data-testid="conversation-view"]');
    if (cv && !probes.includes(cv)) probes.push(cv);
    const ib = document.querySelector('[data-testid="agent-input-box"]');
    if (ib && !probes.includes(ib)) probes.push(ib);

    for (const el of probes) {
      const key = Object.keys(el).find((k) => k.startsWith('__reactFiber$'));
      for (let f = key && el[key], depth = 0; f && depth < 80; f = f.return, depth++) {
        for (let d = f.dependencies && f.dependencies.firstContext; d; d = d.next) {
          const v = d.memoizedValue;
          if (!v || typeof v !== 'object') continue;
          if (!cachedTrajCtx && isTrajectoriesContext(v)) {
            cachedTrajCtx = v;
            const hit = peekFromTrajCtx(v);
            if (hit) return hit;
          }
          const prov = v.cascadeContext?.state?.agentStateProvider || v.agentStateProvider;
          if (prov && typeof prov.getState === 'function') {
            try {
              const pCid = prov.getState()?.conversationId || '';
              if (!id || !pCid || sameCascadeId(pCid, id)) return prov;
            } catch {}
          }
        }
      }
    }
    return null;
  }

  function unwatchAgentStateProvider(cascadeId) {
    const rec = watchedAgentProviders.get(cascadeId);
    if (!rec) return;
    watchedAgentProviders.delete(cascadeId);
    if (rec.timer) {
      clearTimeout(rec.timer);
      rec.timer = null;
    }
    try {
      if (typeof rec.disposable === 'function') rec.disposable();
      else if (rec.disposable && typeof rec.disposable.dispose === 'function') rec.disposable.dispose();
    } catch {}
  }

  function unwatchAllAgentStateProviders() {
    for (const id of Array.from(watchedAgentProviders.keys())) {
      unwatchAgentStateProvider(id);
    }
  }

  function watchAgentStateProvider(cascadeId, provider) {
    if (runtime.destroyed || !cascadeId || !provider || typeof provider.onDidChange !== 'function') return;
    const existing = watchedAgentProviders.get(cascadeId);
    if (existing && existing.provider === provider) return;
    if (existing) unwatchAgentStateProvider(cascadeId);
    if (watchedAgentProviders.size >= 4) {
      for (const oldId of watchedAgentProviders.keys()) {
        if (oldId !== cascadeId) {
          unwatchAgentStateProvider(oldId);
          break;
        }
      }
    }
    const rec = { provider, disposable: null, timer: null };
    try {
      rec.disposable = provider.onDidChange(() => {
        if (runtime.destroyed || rec.timer) return;
        rec.timer = setTimeout(() => {
          rec.timer = null;
          if (runtime.destroyed) return;
          const cacheEntry = runtime.activeTrajCache.get(cascadeId);
          if (cacheEntry) cacheEntry.dirty = true;
          scheduleSync();
        }, 150);
      });
      watchedAgentProviders.set(cascadeId, rec);
    } catch {}
  }

  function hasUsableAgentState(state) {
    if (!state || typeof state !== 'object') return false;
    const slice = state.trajectorySlice;
    if (Array.isArray(slice?.stepsInSlice) && slice.stepsInSlice.length > 0) return true;
    if (Array.isArray(state.steps) && state.steps.length > 0) return true;
    if (state.contextWindowUsage && Number(state.contextWindowUsage.estimatedTokensUsed || 0) > 0) return true;
    return false;
  }

  function isCloudOnlyTrajectoryError(err) {
    const msg = String(err?.message || err || '');
    return /unimplemented|cloudproxy|GetConversation/i.test(msg);
  }

  async function fetchAgentStateSnapshot(cascadeId, h, timeoutMs = 3500) {
    if (!cascadeId || runtime.destroyed) return null;
    let prov = null;
    let cleanup = null;
    try {
      if (typeof h?.trajCtx?.subscribe === 'function') {
        const sub = h.trajCtx.subscribe(cascadeId);
        if (sub?.agentStateProvider && typeof sub.agentStateProvider.getState === 'function') {
          prov = sub.agentStateProvider;
          cleanup = () => {
            try {
              if (typeof sub.unsubscribe === 'function') sub.unsubscribe();
            } catch {}
          };
        }
      }
      if (!prov && typeof h?.svc?.createAgentStateProviderForConvo === 'function') {
        const created = h.svc.createAgentStateProviderForConvo(cascadeId);
        if (created && typeof created.getState === 'function') {
          prov = created;
          cleanup = () => {
            try {
              if (typeof created.dispose === 'function') created.dispose();
            } catch {}
          };
        }
      }
      if (!prov) return null;
      const initial = prov.getState();
      if (hasUsableAgentState(initial)) return initial;
      if (typeof prov.onDidChange === 'function' && timeoutMs > 0) {
        await new Promise((resolve) => {
          let settled = false;
          let disp = null;
          const finish = () => {
            if (settled) return;
            settled = true;
            snapshotWaiters.delete(finish);
            clearTimeout(timer);
            try {
              if (typeof disp === 'function') disp();
              else if (disp && typeof disp.dispose === 'function') disp.dispose();
            } catch {}
            resolve();
          };
          snapshotWaiters.add(finish);
          const timer = setTimeout(finish, timeoutMs);
          try {
            disp = prov.onDidChange(() => {
              try {
                if (hasUsableAgentState(prov.getState())) finish();
              } catch {}
            });
          } catch {
            finish();
          }
          try {
            if (hasUsableAgentState(prov.getState())) finish();
          } catch {}
        });
      }
      return runtime.destroyed ? null : prov.getState();
    } catch {
      return null;
    } finally {
      if (cleanup) cleanup();
    }
  }

  function normalizeAgentStatePayload(state, cascadeId) {
    if (!state || typeof state !== 'object') return null;
    if (typeof usageCore?.normalizeAgentStateToTrajectory === 'function') {
      return usageCore.normalizeAgentStateToTrajectory(state, cascadeId);
    }
    const slice = state.trajectorySlice || {};
    return {
      trajectory: {
        cascadeId: String(cascadeId || state.conversationId || slice.conversationId || ''),
        steps: Array.isArray(slice.stepsInSlice) ? slice.stepsInSlice : Array.isArray(state.steps) ? state.steps : [],
        generatorMetadata: slice.generatorMetadatasInSlice ?? state.generatorMetadata ?? [],
        executorMetadatas: Array.isArray(slice.executorMetadatasInSlice)
          ? slice.executorMetadatasInSlice
          : Array.isArray(state.executorMetadatas) ? state.executorMetadatas
          : state.executorMetadata
          ? [state.executorMetadata]
          : [],
        contextWindowUsage: state.contextWindowUsage || null,
        agentStatus: Number(state.status || 0),
        fullyIdle: typeof state.fullyIdle === 'boolean' ? state.fullyIdle : undefined,
      },
    };
  }

  // Step count is a conservative proxy, not a database-size measurement. Never wake a
  // large/unknown local history just to draw Home. An active HUD may need the real steps.
  const MAX_HOME_FULL_STEPS = 256;
  const HOME_BATCH_SIZE = 2;
  const HOME_VISIT_BUDGET = 6;
  const HOME_FULL_MAX_AGE_MS = 30 * 86400000;

  function timeSec(ts) {
    if (!ts) return 0;
    if (typeof ts === 'object' && ts.seconds != null) return Number(ts.seconds) + Number(ts.nanos || 0) / 1e9;
    if (typeof usageCore?.tsSec === 'function') return Number(usageCore.tsSec(ts)) || 0;
    return typeof ts === 'string' ? Date.parse(ts) / 1000 || 0 : Number(ts) || 0;
  }

  function readProviderState(provider) {
    try { return provider?.getState?.() || null; } catch { return null; }
  }

  function freshLocalSteps(state, id, sum) {
    const slice = state?.trajectorySlice;
    const ids = [state?.conversationId, slice?.conversationId].filter(Boolean);
    if (!ids.length || ids.some((v) => !sameCascadeId(v, id))) return null;
    const steps = slice ? slice.stepsInSlice : state.steps;
    if (!Array.isArray(steps) || !steps.length || Number(steps[0]?.metadata?.sourceTrajectoryStepInfo?.stepIndex || 0) !== 0) return null;
    if ([slice?.stepOffset, slice?.stepsSlice?.startIndex].some((v) => v != null && Number(v) !== 0)) return null;
    // Without an advertised length, the visible tail cannot establish full coverage.
    const total = slice?.totalStepsLength ?? sum?.stepCount;
    if (steps.length !== Number(total) || steps.length < Number(sum?.stepCount || 0)) return null;
    if (sum?.status && state.status && String(sum.status) !== String(state.status)) return null;
    const last = steps[steps.length - 1]?.metadata;
    const modified = timeSec(sum?.lastModifiedTime);
    const stateTime = Math.max(timeSec(state.lastModifiedTime), timeSec(slice?.lastModifiedTime),
      timeSec(last?.createdAt), timeSec(last?.viewableAt), timeSec(last?.finishedGeneratingAt));
    if (modified && stateTime < modified) return null;
    return steps;
  }

  function completeLocalPayload(state, steps, id, forHud = false) {
    if (!steps) return null;
    const slice = state.trajectorySlice || {};
    const gm = slice.generatorMetadatasInSlice ?? state.generatorMetadata;
    if (!Array.isArray(gm) || !gm.length) return null;
    // A full step range can still be paired with a truncated metadata range.
    if ([slice.generatorMetadataOffset, slice.generatorMetadatasSlice?.startIndex,
      slice.executorMetadataOffset, slice.executorMetadatasSlice?.startIndex].some((v) => v != null && Number(v) !== 0)) return null;
    if (slice.totalGeneratorMetadatasLength != null && Number(slice.totalGeneratorMetadatasLength) !== gm.length) return null;
    const executors = slice.executorMetadatasInSlice ?? state.executorMetadatas;
    if (slice.totalExecutorMetadatasLength != null && Number(slice.totalExecutorMetadatasLength) !==
        (executors?.length ?? (state.executorMetadata ? 1 : 0))) return null;
    // With no coverage counter, a GM stub or an unexplained planner turn isn't proof.
    const covered = new Set();
    for (const row of gm) {
      if (row?.metadata?.value?.usage || row?.chatModel?.usage) {
        for (const index of Array.isArray(row.stepIndices) ? row.stepIndices : []) {
          if (Number.isInteger(Number(index)) && steps[Number(index)]) covered.add(Number(index));
        }
      }
    }
    if (!covered.size || steps.some((step, i) => step?.step?.case === 'plannerResponse' &&
      !covered.has(i))) return null;
    if (forHud && !Array.isArray(executors) && !state.executorMetadata && !state.contextWindowUsage &&
        !gm.some((row) => (row?.metadata?.value || row?.chatModel)?.chatStartMetadata?.contextWindowMetadata)) return null;
    const payload = normalizeAgentStatePayload(state, id);
    const t = payload?.response?.trajectory || payload?.trajectory || payload;
    return t?.steps?.length === steps.length && t.generatorMetadata?.length === gm.length &&
      Number(t.stepOffset || 0) === 0 ? payload : null;
  }

  // Share only in-flight full reads, never retain a potentially huge raw response.
  const fullReadsByService = new WeakMap();
  const fullWaiters = [];
  let activeFullReads = 0;
  function readFullTrajectory(svc, cascadeId) {
    let fullReads = fullReadsByService.get(svc);
    if (!fullReads) fullReadsByService.set(svc, (fullReads = new Map()));
    if (fullReads.has(cascadeId)) return fullReads.get(cascadeId);
    const pending = (async () => {
      if (activeFullReads >= 2) await new Promise((resolve) => fullWaiters.push(resolve));
      else activeFullReads++;
      try {
        return runtime.destroyed ? null : await svc.getCascadeTrajectory({ cascadeId });
      } finally {
        const next = fullWaiters.shift();
        if (next) next();
        else activeFullReads--;
      }
    })().finally(() => fullReads.delete(cascadeId));
    fullReads.set(cascadeId, pending);
    return pending;
  }

  async function resolveTrajectoryPayload(cascadeId, sum, h, opts = {}) {
    if (!cascadeId) return null;
    const isCloud = Boolean(sum?.cloud === true || cloudOnlyCascadeIds.has(cascadeId));
    const liveProv = findCascadeAgentStateProvider(cascadeId, opts.scopeEl);
    const liveState = readProviderState(liveProv);
    if (liveProv && isCloud) {
      watchAgentStateProvider(cascadeId, liveProv);
    }

    if (isCloud) {
      if (hasUsableAgentState(liveState)) {
        return normalizeAgentStatePayload(liveState, cascadeId);
      }
      if (!liveProv || opts.allowTempStream) {
        const snap = await fetchAgentStateSnapshot(cascadeId, h, opts.timeoutMs || 3500);
        if (hasUsableAgentState(snap)) return normalizeAgentStatePayload(snap, cascadeId);
        if (snap) return normalizeAgentStatePayload(snap, cascadeId);
      }
      return liveState ? normalizeAgentStatePayload(liveState, cascadeId) : null;
    }

    const complete = completeLocalPayload(liveState, freshLocalSteps(liveState, cascadeId, sum), cascadeId, true);
    if (complete) {
      if (opts.watchLive) watchAgentStateProvider(cascadeId, liveProv);
      return complete;
    }

    if (typeof h?.svc?.getCascadeTrajectory === 'function') {
      try {
        const res = await readFullTrajectory(h.svc, cascadeId);
        const traj = res?.response?.trajectory || res?.trajectory || res;
        if (
          res &&
          ((Array.isArray(traj?.steps) && traj.steps.length > 0) ||
            (Array.isArray(traj?.generatorMetadata) && traj.generatorMetadata.length > 0) ||
            !hasUsableAgentState(liveState))
        ) {
          return res;
        }
      } catch (err) {
        if (isCloudOnlyTrajectoryError(err)) {
          cloudOnlyCascadeIds.add(cascadeId);
          if (liveProv) watchAgentStateProvider(cascadeId, liveProv);
        }
      }
    }

    // Local slices are not authoritative on RPC failure either. Keep any previous HUD
    // data instead of publishing a truncated replacement. Unknown-cloud discovery above
    // retains its original provider/snapshot fallback.
    if (!cloudOnlyCascadeIds.has(cascadeId) && (typeof h?.svc?.getCascadeTrajectory === 'function' || sum?.cloud === false)) {
      if (!liveProv && opts.allowTempStream !== false) {
        const snap = await fetchAgentStateSnapshot(cascadeId, h, opts.timeoutMs || 3500);
        return completeLocalPayload(snap, freshLocalSteps(snap, cascadeId, sum), cascadeId, true);
      }
      return null;
    }
    if (hasUsableAgentState(liveState)) {
      if (liveProv) watchAgentStateProvider(cascadeId, liveProv);
      return normalizeAgentStatePayload(liveState, cascadeId);
    }
    if (opts.allowTempStream !== false) {
      const snap = await fetchAgentStateSnapshot(cascadeId, h, opts.timeoutMs || 3500);
      if (snap) return normalizeAgentStatePayload(snap, cascadeId);
    }
    return liveState ? normalizeAgentStatePayload(liveState, cascadeId) : null;
  }

  function getDisplayName() {
    const h = ensureHooks(true);
    const raw = String(h?.store?.getState()?.userStatus?.name || '').trim();
    if (!raw) return '';
    return raw.split(/\s+/)[0] || raw;
  }

  function normalizeCascadeId(raw) {
    const s = String(raw || '').trim();
    if (!s || s === 'conversation') return '';
    const m = s.match(/\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i);
    return m ? m[1] : s;
  }

  function resolveCascadeId(inputBox, opts = {}) {
    if (inputBox) {
      const selfAttrId = normalizeCascadeId(inputBox.getAttribute?.('data-cascade-id'));
      if (selfAttrId) return selfAttrId;
    }
    if (opts?.viewScopedOnly && !inputBox) return '';
    const cv = inputBox ? inputBox.closest('[data-testid="conversation-view"]') : document.querySelector('[data-testid="conversation-view"]');
    if (inputBox && !cv && inputBox.closest('.agy-home')) {
      return '';
    }
    if (cv) {
      const attrId = normalizeCascadeId(cv.getAttribute('data-cascade-id'));
      if (attrId) return attrId;
    }
    const readIdFromObj = (obj) => {
      if (!obj || typeof obj !== 'object') return '';
      if (typeof obj.cascadeId === 'string') {
        const id = normalizeCascadeId(obj.cascadeId);
        if (id) return id;
      }
      if (typeof obj.conversationId === 'string') {
        const id = normalizeCascadeId(obj.conversationId);
        if (id) return id;
      }
      if (typeof obj.trajectory?.cascadeId === 'string') {
        const id = normalizeCascadeId(obj.trajectory.cascadeId);
        if (id) return id;
      }
      const provCid =
        obj.cascadeContext?.state?.agentStateProvider?.getState?.()?.conversationId ||
        obj.agentStateProvider?.getState?.()?.conversationId ||
        '';
      if (typeof provCid === 'string') {
        const id = normalizeCascadeId(provCid);
        if (id) return id;
      }
      return '';
    };
    const readCascadeFromFiber = (el, maxDepth) => {
      if (!el) return '';
      const key = Object.keys(el).find((k) => k.startsWith('__reactFiber$'));
      for (let f = key && el[key], d = 0; f && d < maxDepth; f = f.return, d++) {
        const fromProps = readIdFromObj(f.memoizedProps) || readIdFromObj(f.pendingProps);
        if (fromProps) return fromProps;
        for (let ctx = f.dependencies && f.dependencies.firstContext; ctx; ctx = ctx.next) {
          const fromCtx = readIdFromObj(ctx.memoizedValue);
          if (fromCtx) return fromCtx;
        }
      }
      return '';
    };
    const fromInputFiber = readCascadeFromFiber(inputBox, 60);
    if (fromInputFiber) return fromInputFiber;
    const fromCvFiber = readCascadeFromFiber(cv, 40);
    if (fromCvFiber) return fromCvFiber;
    if (cv) {
      const resp = cv.querySelector('[data-testid="agent-response"]');
      const tf = resp && runtime.extractFiberTurnContainer(resp);
      const tfId = normalizeCascadeId(tf?.cascadeId);
      if (tfId) return tfId;
    }
    if (opts && opts.viewScopedOnly) return '';
    if (!inputBox?.closest?.('[data-testid="subagent-tab-conversation"]')) {
      const h = ensureHooks(true);
      const convoState = h?.store?.getState?.()?.conversation?.convoState;
      if (convoState?.type === 'active' && typeof convoState.cascadeId === 'string') {
        const id = normalizeCascadeId(convoState.cascadeId);
        if (id) return id;
      }
      if (convoState?.type === 'subagent' && typeof convoState.childConversationId === 'string') {
        const id = normalizeCascadeId(convoState.childConversationId);
        if (id) return id;
      }
    }
    const m = location.pathname.match(/\/c\/([0-9a-f-]{36})/i);
    if (m) return m[1];
    return '';
  }

  // ── Usage Rollup Store (Incremental localStorage cache + live refresh) ──
  const usageRecords = new Map(); // cascadeId -> record
  const deferredUsage = new Map(); // id -> { version, retryAt }; never a synthetic zero record
  const HOME_NO_READ = Symbol('no eligible Home trajectory read');
  let homeVisitUsed = 0;
  let homeVisitEpoch = 0;
  let usageLoading = false;
  let usageHasData = false;
  let lastUsageFetchAt = 0;
  let bookPick = 0.07; // picks Alice / classic benchmark stably per home mount, refreshed on return
  let activeTab = 'overview';
  let activeRange = 'all';
  let modelsExpanded = false;
  let lastPanelRenderKey = '';

  function loadUsageCache() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_USAGE_CACHE_KEY) || '{}');
      if (raw && typeof raw === 'object') {
        for (const [id, rec] of Object.entries(raw)) {
          if (rec && rec.days) usageRecords.set(id, rec);
        }
        if (usageRecords.size > 0) usageHasData = true;
      }
    } catch {}
  }

  function saveUsageCache() {
    try {
      const obj = {};
      for (const [id, rec] of usageRecords.entries()) obj[id] = rec;
      localStorage.setItem(STORAGE_USAGE_CACHE_KEY, JSON.stringify(obj));
    } catch {}
  }

  loadUsageCache();

  const MAX_DELETED_USAGE_RECORDS = 400;
  function hasHistoricalUsage(rec) {
    if (!rec || typeof rec !== 'object') return false;
    if (Number(rec.calls || 0) > 0) return true;
    return Boolean(rec.days && typeof rec.days === 'object' && Object.keys(rec.days).length > 0);
  }
  // Keep memory/localStorage bounded: only the most recently active deleted records survive.
  function pruneDeletedUsageRecords() {
    const deleted = [];
    for (const [id, rec] of usageRecords.entries()) {
      if (rec && rec.deleted) deleted.push([id, Number(rec.lastModifiedSec || 0)]);
    }
    if (deleted.length <= MAX_DELETED_USAGE_RECORDS) return;
    deleted.sort((a, b) => a[1] - b[1]);
    for (let i = 0; i < deleted.length - MAX_DELETED_USAGE_RECORDS; i += 1) {
      usageRecords.delete(deleted[i][0]);
    }
  }

  function sameUsageHour(a, b) {
    const start = timeSec(a), end = timeSec(b);
    if (!(start > 0 && end >= start && end - start < 3600)) return false;
    const first = new Date(start * 1000), last = new Date(end * 1000);
    return first.toDateString() === last.toDateString() && first.getHours() === last.getHours();
  }

  function mayReadFullOnHome(sum) {
    const count = Number(sum.stepCount), last = timeSec(sum.lastModifiedTime || sum.createdTime);
    return Number.isSafeInteger(count) && count > 0 && count <= MAX_HOME_FULL_STEPS &&
      last > 0 && Date.now() - last * 1000 <= HOME_FULL_MAX_AGE_MS;
  }

  async function readHomeUsage(id, sum, h) {
    const cloud = sum.cloud === true || cloudOnlyCascadeIds.has(id);
    if (!cloud) {
      const state = readProviderState(findCascadeAgentStateProvider(id));
      const steps = freshLocalSteps(state, id, sum);
      const complete = completeLocalPayload(state, steps, id);
      if (complete) return usageCore.analyzeTrajectoryForUsage(complete, sum, id);
      // The metadata RPC doesn't supply step timestamps. Keep the original step dates
      // when available; don't collapse a multi-day history into its last modified day.
      const meta = sum.trajectoryMetadata;
      const sameHour = !sum.forkParentConversationId && !meta?.forkParentConversationId && !meta?.parentConversationId &&
        !meta?.rootConversationId && sameUsageHour(sum.createdTime, sum.lastModifiedTime);
      const mayReadLight = typeof h.svc?.getCascadeTrajectoryGeneratorMetadata === 'function' && (steps || sameHour);
      if (mayReadLight) {
        try {
          const res = await h.svc.getCascadeTrajectoryGeneratorMetadata({ cascadeId: id });
          const body = res?.response || res;
          const gm = body?.generatorMetadata;
          if (Array.isArray(gm) && gm.length && !body.nextPageToken &&
              (!steps || gm.every((row) => Array.isArray(row?.stepIndices) && row.stepIndices.length &&
                row.stepIndices.every((i) => steps[i]?.metadata?.createdAt)))) {
            const rec = usageCore.analyzeTrajectoryForUsage({ trajectory: { cascadeId: id, steps: steps || [], generatorMetadata: gm } }, sum, id);
            if (rec?.calls > 0) return rec;
          }
        } catch { /* Capability absent/unusable: small local fallback only. */ }
      }
      // A failed lightweight read may recover without any summary version change.
      if (!mayReadFullOnHome(sum)) return mayReadLight ? null : HOME_NO_READ;
    }
    const res = await resolveTrajectoryPayload(id, sum, h, { allowTempStream: cloud, timeoutMs: 2500 });
    const t = res?.response?.trajectory || res?.trajectory || res;
    if (!(Array.isArray(t?.steps) && t.steps.length) && !(Array.isArray(t?.generatorMetadata) && t.generatorMetadata.length)) return null;
    const rec = usageCore.analyzeTrajectoryForUsage(res, sum, id);
    return cloud && !hasHistoricalUsage(rec) ? null : rec;
  }

  async function refreshUsageRollup(force = false) {
    if (runtime.destroyed || usageLoading) return;
    const h = ensureHooks();
    if (!h) return;
    if (force) homeVisitUsed = 0;
    const home = document.querySelector('.agy-home');
    // Poll/store ticks can see the shell before its greeting marks the start of a visit.
    if (home && !wasHero && !force) return;
    const visit = homeVisitEpoch;
    const now = Date.now();
    if (!force && usageHasData && now - lastUsageFetchAt < 15000) return;
    const stRollup = h.store.getState();
    const sums = { ...(stRollup.cascadeTrajectorySummaries || {}), ...(stRollup.trajectorySummaries?.summaries || {}) };
    const entries = Object.entries(sums).filter(([, s]) => !!s);
    if (entries.length === 0) {
      usageHasData = true;
      renderHomePanel();
      return;
    }

    const staleIds = [];
    const presentIds = new Set();
    for (const [id, raw] of entries) {
      presentIds.add(id);
      const sum = raw.summary && typeof raw.summary === 'object' ? raw.summary : raw;
      const stepCount = Number(sum.stepCount || 0);
      const lastModSec = Math.floor(
        typeof usageCore?.tsSec === 'function' ? usageCore.tsSec(sum.lastModifiedTime) : Number(sum.lastModifiedTime?.seconds || 0)
      );
      const cached = usageRecords.get(id);
      const cachedSumSteps = cached && cached.summaryStepCount !== undefined ? cached.summaryStepCount : cached?.stepCount;
      const isCloudSum = Boolean(sum.cloud === true || cloudOnlyCascadeIds.has(id));
      const ts = sum.lastModifiedTime;
      const version = [isCloudSum ? '' : sum.stepCount, ts?.seconds != null ? ts.seconds + ':' + (ts.nanos || 0) : ts,
        sum.status, isCloudSum].join('|');
      const sameVersion = cached && (cached.homeVersion != null ? cached.homeVersion === version :
        cached.lastModifiedSec === lastModSec && (isCloudSum || cachedSumSteps === stepCount));
      if (sameVersion) {
        deferredUsage.delete(id);
        continue;
      }
      if (sum.annotations?.archived) continue;
      const deferred = deferredUsage.get(id);
      if (force || deferred?.version !== version || now >= deferred.retryAt) staleIds.push([id, sum, lastModSec, version]);
    }
    for (const id of deferredUsage.keys()) {
      if (!presentIds.has(id)) deferredUsage.delete(id);
    }
    let deletedStateMutated = false;
    for (const [id, rec] of Array.from(usageRecords.entries())) {
      if (presentIds.has(id)) {
        if (rec && rec.deleted) {
          delete rec.deleted;
          deletedStateMutated = true;
        }
        continue;
      }
      if (hasHistoricalUsage(rec)) {
        // The conversation was deleted in the host, but its past token usage stays in the rollup.
        if (rec && !rec.deleted) {
          rec.deleted = true;
          deletedStateMutated = true;
        }
      } else {
        usageRecords.delete(id);
        deletedStateMutated = true;
      }
    }
    const sizeBeforePrune = usageRecords.size;
    pruneDeletedUsageRecords();
    if (usageRecords.size !== sizeBeforePrune) deletedStateMutated = true;

    if (staleIds.length === 0 || homeVisitUsed >= HOME_VISIT_BUDGET) {
      if (deletedStateMutated) saveUsageCache();
      usageHasData = true;
      lastUsageFetchAt = now;
      renderHomePanel();
      return;
    }

    usageLoading = true;
    renderHomePanel();
    try {
      // Newest first, finite work on each visit. Do not drain an entire account in
      // batches; only a new visit or an explicit forced refresh opens a fresh budget.
      staleIds.sort((a, b) => b[2] - a[2]);
      const work = staleIds.slice(0, HOME_VISIT_BUDGET - homeVisitUsed);
      for (let i = 0; i < work.length && !runtime.destroyed && !document.hidden && (!home || home.isConnected); i += HOME_BATCH_SIZE) {
        if (visit !== homeVisitEpoch) break;
        const batch = work.slice(i, i + HOME_BATCH_SIZE);
        homeVisitUsed += batch.length;
        await Promise.all(batch.map(async ([id, sum, , version]) => {
          let rec;
          try {
            rec = await readHomeUsage(id, sum, h);
            if (runtime.destroyed) return;
            if (rec && rec !== HOME_NO_READ && (hasHistoricalUsage(rec) || !hasHistoricalUsage(usageRecords.get(id)))) {
              rec.homeVersion = version;
              usageRecords.set(id, rec);
              deferredUsage.delete(id);
              return;
            }
          } catch {}
          deferredUsage.set(id, { version, retryAt: rec === HOME_NO_READ ? Infinity : Date.now() + 300000 });
        }));
      }
      if (!runtime.destroyed) {
        usageHasData = true;
        if (visit === homeVisitEpoch) lastUsageFetchAt = Date.now();
        saveUsageCache();
      }
    } finally {
      usageLoading = false;
      if (!runtime.destroyed) renderHomePanel();
    }
  }

  // ── Home Greeting Copy Manager (reversible) ────────────────────────────
  const replacedGreetings = new Map();
  let wasHero = false;

  function syncGreeting(inHero) {
    const entering = inHero && !wasHero;
    if (inHero !== wasHero) homeVisitEpoch++;
    wasHero = inHero;
    if (entering) {
      homeVisitUsed = 0;
      lastUsageFetchAt = 0;
      bookPick = Math.random();
      if (runtime.cfg.homeLayout === 'studio') refreshUsageRollup(false);
    }

    const h1 = document.querySelector('[data-testid="home-greeting"] h1');
    if (!h1) return;

    if (runtime.cfg.homeLayout !== 'studio') {
      h1.removeAttribute('data-ag-no-i18n');
      const orig = replacedGreetings.get(h1);
      if (orig !== undefined) {
        if (h1.textContent !== orig.host) {
          h1.textContent = orig.host;
        }
        replacedGreetings.delete(h1);
      }
      if (domTranslator && typeof domTranslator.translateNode === 'function') {
        domTranslator.translateNode(h1);
      }
      return;
    }

    const name = getDisplayName();
    const target = name ? `What's up next, ${name}?` : "What's up next?";
    h1.setAttribute('data-ag-no-i18n', '');
    if (h1.textContent !== target) {
      if (domTranslator && typeof domTranslator.revertNode === 'function') {
        domTranslator.revertNode(h1);
      }
      const prev = replacedGreetings.get(h1);
      const hostText = prev && h1.textContent === prev.written ? prev.host : h1.textContent || '';
      h1.textContent = target;
      replacedGreetings.set(h1, { host: hostText, written: target });
    }
  }

  function restoreGreetings() {
    for (const [el, rec] of replacedGreetings.entries()) {
      el.removeAttribute('data-ag-no-i18n');
      if (el.isConnected && el.textContent === rec.written) {
        el.textContent = rec.host;
      }
    }
    replacedGreetings.clear();
  }

  // ── Home Dashboard Card Renderer ───────────────────────────────────────
  let panelSeat = null;
  let panelEl = null;
  let heatTipEl = null;
  let modelColours = usageCore.createHomeModelColours();

  function ensurePanelSeat() {
    const home = document.querySelector('.agy-home');
    if (!home || runtime.cfg.homeLayout !== 'studio') {
      unmountPanelSeat();
      return null;
    }
    const greeting = home.querySelector('[data-testid="home-greeting"]');
    if (!greeting || !greeting.parentElement) return null;

    if (!panelSeat || !panelSeat.isConnected || panelSeat.parentElement !== greeting.parentElement) {
      unmountPanelSeat();
      panelSeat = document.createElement('div');
      panelSeat.className = 'ag-cs-home-panel-seat';
      panelSeat.setAttribute('data-ag-no-i18n', '');
      panelEl = document.createElement('section');
      panelEl.className = 'ag-cs-home-panel';
      panelSeat.appendChild(panelEl);
      greeting.parentElement.insertBefore(panelSeat, greeting.nextSibling);
    }
    return panelEl;
  }

  function unmountPanelSeat() {
    if (panelSeat && panelSeat.parentElement) panelSeat.parentElement.removeChild(panelSeat);
    panelSeat = null;
    panelEl = null;
    heatTipEl = null;
    lastPanelRenderKey = '';
  }

  function showHeatTip(cell, grid) {
    const tipText = cell.getAttribute('data-tip');
    if (!tipText || !heatTipEl) return;
    heatTipEl.textContent = tipText;
    heatTipEl.setAttribute('data-shown', 'true');
    const gBox = grid.getBoundingClientRect();
    const cBox = cell.getBoundingClientRect();
    const tBox = heatTipEl.getBoundingClientRect();
    const centred = cBox.left + cBox.width / 2 - tBox.width / 2;
    const left = Math.min(Math.max(centred, gBox.left), gBox.right - tBox.width) - gBox.left;
    const above = cBox.top - gBox.top;
    const below = gBox.bottom - cBox.bottom;
    const sideBelow = below > above && below >= tBox.height + 6;
    const top = (sideBelow ? cBox.bottom + 6 : cBox.top - 6 - tBox.height) - gBox.top;
    heatTipEl.style.left = Math.round(left) + 'px';
    heatTipEl.style.top = Math.round(top) + 'px';
  }

  function hideHeatTip() {
    if (heatTipEl) heatTipEl.removeAttribute('data-shown');
  }

  function renderHomePanel(force = false) {
    const panel = ensurePanelSeat();
    if (!panel) return;
    const lang = getLang();
    const ui = uiText(lang);
    const skeleton = !usageHasData && usageLoading;
    const data = usageCore.aggregateUsageRollup(Array.from(usageRecords.values()), activeRange, bookPick, lang);
    const renderKey = [
      lang,
      activeTab,
      activeRange,
      modelsExpanded ? '1' : '0',
      skeleton ? 'skel' : 'ready',
      usageRecords.size,
      data.sessions,
      data.calls,
      data.tokens,
      data.activeDays,
      data.peakHour || '',
      data.model || '',
    ].join('|');
    if (!force && renderKey === lastPanelRenderKey && panel.childElementCount > 0) return;
    lastPanelRenderKey = renderKey;

    panel.innerHTML = '';

    // Header: Tabs + Range Pills
    const head = document.createElement('div');
    head.className = 'ag-cs-home-panel-head';

    const tabs = document.createElement('div');
    tabs.className = 'ag-cs-home-tabs';
    for (const [id, label] of [
      ['overview', ui.tabOverview || 'Overview'],
      ['models', ui.tabModels || 'Models'],
    ]) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ag-cs-home-tab';
      btn.setAttribute('data-tab', id);
      btn.textContent = label;
      if (activeTab === id) btn.setAttribute('data-active', '');
      btn.addEventListener('click', () => {
        activeTab = id;
        renderHomePanel();
      });
      tabs.appendChild(btn);
    }

    const ranges = document.createElement('div');
    ranges.className = 'ag-cs-home-ranges';
    for (const r of usageCore.HOME_RANGES) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ag-cs-home-range';
      btn.setAttribute('data-range', r.id);
      btn.textContent = typeof usageCore.homeRangeLabel === 'function' ? usageCore.homeRangeLabel(r, lang) : r.labelEn;
      if (activeRange === r.id) btn.setAttribute('data-active', '');
      btn.addEventListener('click', () => {
        activeRange = r.id;
        renderHomePanel();
      });
      ranges.appendChild(btn);
    }

    head.appendChild(tabs);
    head.appendChild(ranges);
    panel.appendChild(head);

    if (activeTab === 'overview') {
      // 3x2 KPI grid
      const stats = document.createElement('div');
      stats.className = 'ag-cs-home-stats';
      const items = [
        ['sessions', ui.kpiSessions || 'Sessions', usageCore.formatHomeCount(data.sessions), String(data.sessions)],
        ['calls', ui.kpiCalls || 'Messages', usageCore.formatHomeCount(data.calls), String(data.calls)],
        ['tokens', ui.kpiTokens || 'Total tokens', usageCore.formatCompactTokens(data.tokens), usageCore.formatHomeCount(data.tokens) + ' tokens'],
        ['days', ui.kpiDays || 'Active days', usageCore.formatHomeCount(data.activeDays), String(data.activeDays)],
        ['peak', ui.kpiPeak || 'Peak hour', data.peakHour || '—', data.peakHour || '—'],
        ['model', ui.kpiFavModel || 'Favorite model', data.model || '—', data.model || '—'],
      ];
      for (const [k, label, valText, titleText] of items) {
        const cell = document.createElement('div');
        cell.className = 'ag-cs-home-stat';
        cell.setAttribute('data-stat', k);
        if (skeleton) cell.setAttribute('data-skeleton', '');
        const lbl = document.createElement('span');
        lbl.className = 'ag-cs-home-stat-label';
        lbl.textContent = label;
        const val = document.createElement('span');
        val.className = 'ag-cs-home-stat-value';
        val.textContent = skeleton ? '' : valText;
        if (!skeleton) val.title = titleText;
        cell.appendChild(lbl);
        cell.appendChild(val);
        stats.appendChild(cell);
      }
      panel.appendChild(stats);

      // 26x7 Heatmap grid
      const heat = document.createElement('div');
      heat.className = 'ag-cs-home-heat';
      if (skeleton) heat.setAttribute('data-skeleton', '');
      const fmt = usageCore.homeShortDateFormat(lang);
      for (const c of data.grid.cells) {
        const sq = document.createElement('span');
        sq.className = 'ag-cs-home-heat-cell';
        sq.setAttribute('data-level', String(c.level));
        if (!skeleton) {
          const tip = `${usageCore.homeShortDate(fmt, c.date)} — ${usageCore.formatCompactTokens(c.tokens)} ${ui.tokenUnit || 'tokens'}`;
          sq.setAttribute('data-tip', tip);
          sq.setAttribute('aria-label', tip);
        }
        heat.appendChild(sq);
      }
      heatTipEl = document.createElement('span');
      heatTipEl.className = 'ag-cs-home-heat-hint';
      heatTipEl.setAttribute('aria-hidden', 'true');
      heat.appendChild(heatTipEl);

      heat.addEventListener('mouseover', (ev) => {
        const target = ev.target && ev.target.closest ? ev.target.closest('.ag-cs-home-heat-cell') : null;
        if (target) showHeatTip(target, heat);
      });
      heat.addEventListener('mouseleave', hideHeatTip);
      panel.appendChild(heat);

      if (data.funBook) {
        const fun = document.createElement('span');
        fun.className = 'ag-cs-home-fun';
        fun.textContent = data.funBook;
        panel.appendChild(fun);
      }
    } else {
      // Models Tab: 30d/7d stacked bar chart + ranked list
      const models = data.models || [];
      if (models.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'ag-cs-home-models-empty';
        empty.textContent = ui.noModelUsage || 'No model usage data yet';
        panel.appendChild(empty);
        return;
      }

      const ids = models.map((m) => m.id);
      for (const col of data.modelDays || []) {
        for (const id of Object.keys(col.models || {})) ids.push(id);
      }
      const colours = modelColours(ids);
      const columns = data.modelDays || [];
      const fmt = usageCore.homeShortDateFormat(lang);

      if (columns.length > 0) {
        let peak = 0;
        for (const col of columns) {
          let sum = 0;
          for (const t of Object.values(col.models)) sum += t;
          if (sum > peak) peak = sum;
        }
        const top = usageCore.axisMax(peak);
        const chart = document.createElement('div');
        chart.className = 'ag-cs-home-chart';

        const plot = document.createElement('div');
        plot.className = 'ag-cs-home-chart-plot';
        for (const at of [1, 0.75, 0.5, 0.25, 0]) {
          const tick = document.createElement('span');
          tick.className = 'ag-cs-home-chart-tick';
          tick.style.bottom = `${at * 100}%`;
          tick.textContent = top > 0 ? usageCore.formatCompactTokens(top * at) : '';
          plot.appendChild(tick);
        }

        const bars = document.createElement('div');
        bars.className = 'ag-cs-home-chart-bars';
        for (const col of columns) {
          let dayTotal = 0;
          const stack = [];
          for (const [mId, tok] of Object.entries(col.models)) {
            dayTotal += tok;
            stack.push({ id: mId, tokens: tok });
          }
          stack.sort((a, b) => b.tokens - a.tokens || a.id.localeCompare(b.id));
          const colEl = document.createElement('span');
          colEl.className = 'ag-cs-home-chart-col';
          colEl.title = `${usageCore.homeShortDate(fmt, col.date)} · ${usageCore.formatCompactTokens(dayTotal)}`;
          colEl.style.height = `${top > 0 ? (dayTotal / top) * 100 : 0}%`;
          for (const slice of stack) {
            const seg = document.createElement('span');
            seg.className = 'ag-cs-home-chart-seg';
            seg.setAttribute('data-color', String(colours[slice.id] ?? 0));
            seg.style.height = `${dayTotal > 0 ? (slice.tokens / dayTotal) * 100 : 0}%`;
            colEl.appendChild(seg);
          }
          bars.appendChild(colEl);
        }
        plot.appendChild(bars);
        chart.appendChild(plot);

        const axis = document.createElement('div');
        axis.className = 'ag-cs-home-chart-axis';
        chart.appendChild(axis);
        panel.appendChild(chart);

        // Compute non-overlapping X ticks after layout
        requestAnimationFrame(() => {
          if (!axis.isConnected) return;
          const labels = columns.map((c) => usageCore.homeShortDate(fmt, c.date));
          const widths = labels.map((l) => Math.max(32, l.length * 6.5));
          const ticks = usageCore.homeChartTicks(widths, plot.clientWidth || 420);
          axis.innerHTML = '';
          for (const tk of ticks) {
            const sp = document.createElement('span');
            sp.className = 'ag-cs-home-chart-label';
            sp.style.left = `${tk.left}px`;
            sp.textContent = labels[tk.index];
            axis.appendChild(sp);
          }
        });
      }

      // Ranked model rows
      let totalAll = 0;
      for (const m of models) totalAll += m.tokens;
      const shown = modelsExpanded ? models : models.slice(0, usageCore.HOME_MODEL_ROWS);
      const listEl = document.createElement('div');
      listEl.className = 'ag-cs-home-models';
      for (const m of shown) {
        const row = document.createElement('div');
        row.className = 'ag-cs-home-model';
        row.title = `${m.id} · ${m.sessions} ${ui.sessionsUnit || 'sessions'}`;
        const sw = document.createElement('span');
        sw.className = 'ag-cs-home-model-swatch';
        sw.setAttribute('data-color', String(colours[m.id] ?? 0));
        const nm = document.createElement('span');
        nm.className = 'ag-cs-home-model-name';
        nm.textContent = m.id;
        const inp = (m.input || 0) + (m.cacheRead || 0) + (m.cacheWrite || 0);
        const outTok = m.output || 0;
        const sp = document.createElement('span');
        sp.className = 'ag-cs-home-model-split';
        sp.textContent = `${usageCore.formatCompactTokens(inp)} in · ${usageCore.formatCompactTokens(outTok)} out`;
        const sh = document.createElement('span');
        sh.className = 'ag-cs-home-model-share';
        sh.textContent = totalAll > 0 ? ((Math.round((m.tokens / totalAll) * 1000) / 10).toFixed(1) + '%') : '—';
        row.appendChild(sw);
        row.appendChild(nm);
        row.appendChild(sp);
        row.appendChild(sh);
        listEl.appendChild(row);
      }
      if (models.length > usageCore.HOME_MODEL_ROWS) {
        const more = document.createElement('button');
        more.type = 'button';
        more.className = 'ag-cs-home-models-more';
        const hiddenCount = models.length - shown.length;
        more.textContent = modelsExpanded
          ? ui.showLess || 'Show less'
          : typeof ui.showMoreN === 'function'
          ? ui.showMoreN(hiddenCount)
          : `Show ${hiddenCount} more`;
        more.addEventListener('click', () => {
          modelsExpanded = !modelsExpanded;
          renderHomePanel();
        });
        listEl.appendChild(more);
      }
      panel.appendChild(listEl);
    }
  }

  // ── Home Interactive ASCII Matrix & Ripple Field ───────────────────────
  let rippleMount = null;

  function motionReduced() {
    return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  function readRipplePalette(canvas) {
    const cs = getComputedStyle(canvas);
    const ink = rippleCore.parseCssColorToRgb(cs.getPropertyValue('--ag-cs-ripple-ink')) || [136, 146, 159];
    const wave = rippleCore.parseCssColorToRgb(cs.getPropertyValue('--ag-cs-ripple-wave')) || [127, 166, 255];
    const dark = isDarkTheme();
    const fontFamily = cs.getPropertyValue('--font-mono').trim() || 'ui-monospace, Consolas, monospace';
    return { ink, wave, dark, fontFamily };
  }

  function unmountRipple() {
    if (!rippleMount) return;
    rippleMount.disposed = true;
    clearTimeout(rippleMount.timer);
    if (rippleMount.rafId) cancelAnimationFrame(rippleMount.rafId);
    if (rippleMount.resizeRafId && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rippleMount.resizeRafId);
    }
    rippleMount.resizeRafId = 0;
    if (rippleMount.ro && typeof rippleMount.ro.disconnect === 'function') rippleMount.ro.disconnect();
    if (rippleMount.root && typeof rippleMount.root.removeEventListener === 'function') {
      rippleMount.root.removeEventListener('pointerdown', rippleMount.onPress);
    }
    document.removeEventListener('visibilitychange', rippleMount.onVis);
    if (rippleMount.field && typeof rippleMount.field.dispose === 'function') {
      rippleMount.field.dispose();
    }
    if (rippleMount.host && typeof rippleMount.host.remove === 'function') {
      rippleMount.host.remove();
    }
    rippleMount = null;
  }

  function syncRipple() {
    const home = runtime.cfg.homeRipple !== false && runtime.cfg.homeLayout !== 'off' ? document.querySelector('.agy-home') : null;
    if (rippleMount && (rippleMount.root !== home || !rippleMount.canvas.isConnected)) {
      unmountRipple();
    }
    if (!home || rippleMount) return;

    const host = document.createElement('div');
    host.className = 'ag-cs-ripple-host';
    host.setAttribute('aria-hidden', 'true');
    const canvas = document.createElement('canvas');
    canvas.className = 'ag-cs-ripple-canvas';
    canvas.setAttribute('aria-hidden', 'true');
    host.appendChild(canvas);
    home.insertBefore(host, home.firstChild);

    const state = {
      root: home,
      host,
      canvas,
      width: -1,
      height: -1,
      dpr: 0,
      waves: null,
      field: null,
      timer: 0,
      rafId: 0,
      resizeRafId: 0,
      disposed: false,
      ro: null,
      onPress: null,
      onVis: null,
    };
    let previous = performance.now();
    let frameWanted = false;
    let drawnOnce = false;

    function layout() {
      const w = home.clientWidth;
      const h = home.clientHeight;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (w === state.width && h === state.height && dpr === state.dpr) return;
      state.width = w;
      state.height = h;
      state.dpr = dpr;
      if (w <= 0 || h <= 0) {
        if (state.field) {
          state.field.dispose();
          state.field = null;
        }
        state.waves = null;
        canvas.width = 0;
        canvas.height = 0;
        drawnOnce = false;
        return;
      }
      const cols = Math.ceil(w / rippleCore.RIPPLE.cellWidth);
      const rows = Math.ceil(h / rippleCore.RIPPLE.cellHeight);
      canvas.width = Math.round(cols * rippleCore.RIPPLE.cellWidth * dpr);
      canvas.height = Math.round(rows * rippleCore.RIPPLE.cellHeight * dpr);
      canvas.style.width = `${cols * rippleCore.RIPPLE.cellWidth}px`;
      canvas.style.height = `${rows * rippleCore.RIPPLE.cellHeight}px`;
      if (state.field) state.field.dispose();
      state.waves = rippleCore.createWaveField(cols, rows);
      state.field = rippleCore.createGlyphField(canvas, cols, rows, state.waves);
      drawnOnce = false;
    }

    function wake() {
      clearTimeout(state.timer);
      state.timer = 0;
      if (runtime.destroyed || frameWanted) return;
      if (document.hidden) {
        if (!drawnOnce && canvas.width > 0) drawFrame(performance.now());
        return;
      }
      frameWanted = true;
      state.rafId = requestAnimationFrame(drawFrame);
    }

    function sleep(now) {
      if (runtime.destroyed || document.hidden) return;
      const period = 1000 / rippleCore.RIPPLE.changeRate;
      state.timer = setTimeout(wake, period - (now % period) + 1);
    }

    function drawFrame(now) {
      state.rafId = 0;
      frameWanted = false;
      if (runtime.destroyed) return;
      const still = motionReduced();
      if (state.waves) state.waves.advance(still ? 0 : (now - previous) / 1000);
      previous = now;
      if (canvas.width > 0 && state.field && state.field.needsDraw(now, still)) {
        const pal = readRipplePalette(canvas);
        state.field.draw(now, pal, still);
        drawnOnce = true;
      }
      if (state.field && state.field.busy() && !still) wake();
      else sleep(now);
    }

    state.onPress = (ev) => {
      if (ev.button !== 0 || motionReduced() || !state.waves) return;
      const rect = canvas.getBoundingClientRect();
      const col = Math.floor((ev.clientX - rect.left) / rippleCore.RIPPLE.cellWidth);
      const row = Math.floor((ev.clientY - rect.top) / rippleCore.RIPPLE.cellHeight);
      previous = performance.now();
      state.waves.disturb(col, row);
      wake();
    };
    home.addEventListener('pointerdown', state.onPress, { passive: true });

    state.onVis = () => {
      if (!document.hidden) {
        previous = performance.now();
        wake();
      } else {
        clearTimeout(state.timer);
        state.timer = 0;
        if (state.rafId) cancelAnimationFrame(state.rafId);
        state.rafId = 0;
        frameWanted = false;
      }
    };
    document.addEventListener('visibilitychange', state.onVis);

    if (typeof ResizeObserver === 'function') {
      state.ro = new ResizeObserver(() => {
        if (runtime.destroyed || state.disposed || state.resizeRafId) return;
        if (typeof requestAnimationFrame === 'function') {
          state.resizeRafId = requestAnimationFrame(() => {
            state.resizeRafId = 0;
            if (runtime.destroyed || state.disposed) return;
            layout();
            // Paint the freshly resized canvas in this same frame: assigning canvas.width/height
            // cleared the buffer, and waiting for a second rAF would composite a blank frame.
            if (canvas.width > 0 && state.field) {
              try {
                state.field.draw(performance.now(), readRipplePalette(canvas), motionReduced());
                drawnOnce = true;
              } catch {}
            }
            wake();
          });
        } else {
          layout();
          wake();
        }
      });
      state.ro.observe(home);
    }
    layout();
    state.refreshTheme = () => {
      if (state.field) state.field.invalidate();
      if (document.hidden && canvas.width > 0) drawFrame(performance.now());
      else wake();
    };
    wake();
    rippleMount = state;
  }

  return {
    cloudOnlyCascadeIds, MAX_HOME_FULL_STEPS, sameCascadeId, ensureHooks, findCascadeAgentStateProvider,
    unwatchAllAgentStateProviders, watchAgentStateProvider, resolveTrajectoryPayload,
    normalizeCascadeId, resolveCascadeId, usageRecords, saveUsageCache, refreshUsageRollup,
    syncGreeting, restoreGreetings, unmountPanelSeat, renderHomePanel, motionReduced,
    unmountRipple, syncRipple,
    get cachedSvc() { return cachedSvc; },
    get storeUnsub() { return storeUnsub; },
    set storeUnsub(value) { storeUnsub = value; },
    get storeDebounce() { return storeDebounce; },
    set storeDebounce(value) { storeDebounce = value; },
    get panelEl() { return panelEl; },
    get rippleMount() { return rippleMount; },
  };
});
