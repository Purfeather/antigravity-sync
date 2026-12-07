(function (factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory;
  else (globalThis.__agCsRuntimeParts ||= []).push(factory);
})(function createStreamSteps(runtime) {
  const {
    streamStepsCore, getLang,
  } = runtime;

  const taggedStepIconEls = new Set();
  const taggedStepBodyEls = new Set();
  const taggedWfSummaryEls = new Set();
  const taggedWfRowSummaryEls = new Set();
  const wfSummaryCache = new WeakMap();
  const streamStepCache = new WeakMap();
  const tgVisualCache = new WeakMap();

  function setElAttrIfChanged(el, attr, val) {
    if (!el || typeof el.getAttribute !== 'function') return;
    if (val) {
      if (el.getAttribute(attr) !== val) el.setAttribute(attr, val);
    } else if (typeof el.hasAttribute === 'function' ? el.hasAttribute(attr) : el.getAttribute(attr) !== null) {
      el.removeAttribute(attr);
    }
  }

  function getElementReactFiber(el) {
    if (!el || typeof el !== 'object') return null;
    try {
      const keys = Object.keys(el);
      for (let i = 0; i < keys.length; i += 1) {
        if (keys[i].startsWith('__reactFiber$')) return el[keys[i]];
      }
    } catch {}
    return null;
  }

  function findStepObjectFromFiber(stepEl) {
    const start = getElementReactFiber(stepEl);
    if (!start) return null;
    let cur = start;
    for (let i = 0; i < 6 && cur; i += 1, cur = cur.return) {
      const props = cur.memoizedProps;
      if (props && props.step && typeof props.step === 'object' && props.step.step) {
        return props.step;
      }
    }
    let child = start.child;
    for (let i = 0; i < 5 && child; i += 1, child = child.child) {
      const props = child.memoizedProps;
      if (props && props.step && typeof props.step === 'object' && props.step.step) {
        return props.step;
      }
    }
    return null;
  }

  function findSegmentStepsFromFiber(wfBtn) {
    let cur = getElementReactFiber(wfBtn);
    for (let i = 0; i < 16 && cur; i += 1, cur = cur.return) {
      const props = cur.memoizedProps;
      if (props && props.segment && Array.isArray(props.segment.steps)) {
        return props.segment.steps;
      }
    }
    return null;
  }

  function findCollapsibleBodyForTrigger(triggerBtn) {
    if (!triggerBtn) return null;
    const parent = triggerBtn.parentElement;
    if (!parent) return null;
    const pickDirectBody = (container, afterEl) => {
      if (!container || !container.children) return null;
      let startIdx = -1;
      for (let i = 0; i < container.children.length; i += 1) {
        if (container.children[i] === afterEl) {
          startIdx = i + 1;
          break;
        }
      }
      if (startIdx < 0) return null;
      for (let i = startIdx; i < container.children.length; i += 1) {
        const ch = container.children[i];
        if (!ch || ch === triggerBtn || ch === afterEl || runtime.isOwnPluginNode(ch)) continue;
        if (ch.tagName !== 'DIV') continue;
        if (ch.classList && ch.classList.contains('ag-cs-thought-tr-bar')) continue;
        if (ch.getAttribute && ch.getAttribute('data-testid') === 'step-plan-chip') continue;
        if (ch.classList && ch.classList.contains('overflow-y-auto')) return ch;
      }
      return null;
    };
    const direct = pickDirectBody(parent, triggerBtn);
    if (direct) return direct;
    const parentIsFlex = Boolean(parent.classList && parent.classList.contains('flex'));
    if (parent.parentElement && parentIsFlex) {
      const parentSiblingBody = pickDirectBody(parent.parentElement, parent);
      if (parentSiblingBody) return parentSiblingBody;
    }
    if (parentIsFlex) return null;
    const next = triggerBtn.nextElementSibling;
    if (
      next &&
      next.tagName === 'DIV' &&
      !runtime.isOwnPluginNode(next) &&
      !(next.classList && next.classList.contains('ag-cs-thought-tr-bar')) &&
      !(next.getAttribute && next.getAttribute('data-testid') === 'step-plan-chip') &&
      !(typeof next.querySelector === 'function' && next.querySelector('[data-testid="step-plan-chip"]'))
    ) {
      return next;
    }
    return null;
  }

  function hasLeadingNativeIcon(headerRow) {
    if (!headerRow) return false;
    let cur = headerRow.firstElementChild;
    for (let depth = 0; depth < 3 && cur; depth += 1) {
      if (cur.tagName === 'SVG' || cur.tagName === 'svg' || cur.tagName === 'IMG') return true;
      cur = cur.firstElementChild;
    }
    return false;
  }

  function clearStreamStepVisuals() {
    if (!taggedStepIconEls.size && !taggedStepBodyEls.size) return;
    for (const el of taggedStepIconEls) {
      try {
        el.removeAttribute('data-ag-cs-step-icon');
      } catch {}
    }
    taggedStepIconEls.clear();
    for (const el of taggedStepBodyEls) {
      try {
        el.removeAttribute('data-ag-cs-step-body');
      } catch {}
    }
    taggedStepBodyEls.clear();
  }

  function clearWorkedForSummaries() {
    if (!taggedWfSummaryEls.size && !taggedWfRowSummaryEls.size) return;
    for (const el of taggedWfSummaryEls) {
      try {
        el.removeAttribute('data-ag-cs-wf-text');
      } catch {}
    }
    taggedWfSummaryEls.clear();
    for (const el of taggedWfRowSummaryEls) {
      try {
        el.removeAttribute('data-ag-cs-wf-row-summary');
      } catch {}
    }
    taggedWfRowSummaryEls.clear();
  }

  function syncStreamStepVisuals() {
    if (runtime.destroyed || !streamStepsCore) return;
    const htmlHasStyle = Boolean(document.documentElement?.hasAttribute?.('data-ag-cs-style'));
    const mode = runtime.cfg.stepTimelineStyle === 'guide' ? 'guide' : runtime.cfg.stepTimelineStyle === 'off' ? 'off' : 'card';
    if (mode === 'off' || !htmlHasStyle || typeof document.querySelectorAll !== 'function') {
      clearStreamStepVisuals();
      return;
    }

    const nextIconEls = new Set();
    const nextBodyEls = new Set();

    // 1. Thinking collapsible triggers & expanded bodies
    const thinkBtns = document.querySelectorAll('button[data-testid="thinking-collapsible-trigger"]');
    for (const btn of thinkBtns) {
      if (!btn || runtime.isOwnPluginNode(btn)) continue;
      setElAttrIfChanged(btn, 'data-ag-cs-step-icon', 'thought');
      nextIconEls.add(btn);
      if (btn.getAttribute('aria-expanded') === 'true') {
        const body = findCollapsibleBodyForTrigger(btn);
        if (body) {
          setElAttrIfChanged(body, 'data-ag-cs-step-body', 'thought');
          nextBodyEls.add(body);
        }
      }
    }

    // 2. Tool-group collapsibles & expanded step bodies
    const tgBtns = document.querySelectorAll('button[data-testid="tool-group-collapsible"]');
    for (const btn of tgBtns) {
      if (!btn || runtime.isOwnPluginNode(btn)) continue;
      const tgText = (btn.textContent || '').trim().slice(0, 140);
      const cachedTg = tgVisualCache.get(btn);
      let iconKind;
      if (cachedTg && cachedTg.text === tgText) {
        iconKind = cachedTg.iconKind;
      } else {
        iconKind = streamStepsCore.classifyStepAction({
          testId: 'tool-group-collapsible',
          text: tgText,
        });
        tgVisualCache.set(btn, { text: tgText, iconKind: iconKind || null });
      }
      if (iconKind) {
        setElAttrIfChanged(btn, 'data-ag-cs-step-icon', iconKind);
        nextIconEls.add(btn);
      }
      if (btn.getAttribute('aria-expanded') === 'true') {
        const body = findCollapsibleBodyForTrigger(btn);
        if (body) {
          setElAttrIfChanged(body, 'data-ag-cs-step-body', 'steps');
          nextBodyEls.add(body);
        }
      }
    }

    // 3. Expanded Worked-for step bodies
    const wfBtns = document.querySelectorAll('button[data-testid="worked-for-collapsible"]');
    for (const btn of wfBtns) {
      if (!btn || runtime.isOwnPluginNode(btn)) continue;
      if (btn.getAttribute('aria-expanded') === 'true') {
        const body = findCollapsibleBodyForTrigger(btn);
        if (body) {
          setElAttrIfChanged(body, 'data-ag-cs-step-body', 'steps');
          nextBodyEls.add(body);
        }
      }
    }

    // 4. Individual tool step rows inside [data-step-index]
    const stepNodes = document.querySelectorAll('[data-step-index]');
    for (const stepEl of stepNodes) {
      if (!stepEl || runtime.isOwnPluginNode(stepEl)) continue;
      if (typeof stepEl.querySelector !== 'function') continue;
      const stepIdx = stepEl.getAttribute ? stepEl.getAttribute('data-step-index') || '' : '';
      const stepChildCount = stepEl.childElementCount ?? stepEl.children?.length ?? -1;
      const cachedStep = streamStepCache.get(stepEl);
      if (
        cachedStep &&
        cachedStep.skip &&
        cachedStep.stepIdx === stepIdx &&
        cachedStep.stepChildCount === stepChildCount &&
        cachedStep.nonToolEl &&
        cachedStep.nonToolEl.isConnected !== false &&
        (typeof stepEl.contains !== 'function' || stepEl.contains(cachedStep.nonToolEl))
      ) {
        continue;
      }

      let headerRow = null;
      let iconKind = null;
      if (
        cachedStep &&
        !cachedStep.skip &&
        cachedStep.stepIdx === stepIdx &&
        cachedStep.stepChildCount === stepChildCount &&
        cachedStep.headerRow &&
        cachedStep.headerRow.isConnected !== false &&
        (typeof stepEl.contains !== 'function' || stepEl.contains(cachedStep.headerRow))
      ) {
        const hr = cachedStep.headerRow;
        const hrChildCount = hr.childElementCount ?? hr.children?.length ?? -1;
        const textPreview = (hr.textContent || '').trim().slice(0, 160);
        if (cachedStep.hrChildCount === hrChildCount && cachedStep.textPreview === textPreview) {
          headerRow = hr;
          iconKind = cachedStep.iconKind;
        }
      }

      if (!headerRow) {
        const nonToolEl =
          stepEl.querySelector('[data-testid="thinking-collapsible-trigger"]') ||
          stepEl.querySelector('[data-testid="tool-group-collapsible"]') ||
          stepEl.querySelector('[data-testid="worked-for-collapsible"]') ||
          stepEl.querySelector('[data-testid="planner-response-text"]') ||
          stepEl.querySelector('[data-testid="agent-loading"]');
        if (nonToolEl) {
          streamStepCache.set(stepEl, { skip: true, stepIdx, stepChildCount, nonToolEl });
          continue;
        }
        headerRow = stepEl.querySelector('.group.flex.w-full.min-w-0.items-center');
        if (!headerRow || runtime.isOwnPluginNode(headerRow)) continue;
        const headerTestId = headerRow.getAttribute ? headerRow.getAttribute('data-testid') : '';
        if (
          nextIconEls.has(headerRow) ||
          headerTestId === 'thinking-collapsible-trigger' ||
          headerTestId === 'tool-group-collapsible' ||
          headerTestId === 'worked-for-collapsible'
        ) {
          continue;
        }
        if (typeof headerRow.closest === 'function' && headerRow.closest('[data-step-index]') !== stepEl) continue;

        const hrChildCount = headerRow.childElementCount ?? headerRow.children?.length ?? -1;
        const textPreview = (headerRow.textContent || '').trim().slice(0, 160);
        if (!hasLeadingNativeIcon(headerRow)) {
          const stepObj = findStepObjectFromFiber(stepEl);
          iconKind = streamStepsCore.classifyStepAction({ step: stepObj, text: textPreview });
        }
        streamStepCache.set(stepEl, {
          skip: false,
          stepIdx,
          stepChildCount,
          headerRow,
          hrChildCount,
          textPreview,
          iconKind: iconKind || null,
        });
      }

      if (nextIconEls.has(headerRow)) continue;
      if (iconKind) {
        setElAttrIfChanged(headerRow, 'data-ag-cs-step-icon', iconKind);
        nextIconEls.add(headerRow);
      }

      if (headerRow.getAttribute('aria-expanded') === 'true') {
        const detail = headerRow.nextElementSibling;
        if (detail && detail.tagName === 'DIV' && !runtime.isOwnPluginNode(detail) && !nextBodyEls.has(detail)) {
          setElAttrIfChanged(detail, 'data-ag-cs-step-body', 'tool-detail');
          nextBodyEls.add(detail);
        }
      }
    }

    for (const el of taggedStepIconEls) {
      if (!nextIconEls.has(el)) {
        try {
          el.removeAttribute('data-ag-cs-step-icon');
        } catch {}
        taggedStepIconEls.delete(el);
      }
    }
    for (const el of nextIconEls) taggedStepIconEls.add(el);

    for (const el of taggedStepBodyEls) {
      if (!nextBodyEls.has(el)) {
        try {
          el.removeAttribute('data-ag-cs-step-body');
        } catch {}
        taggedStepBodyEls.delete(el);
      }
    }
    for (const el of nextBodyEls) taggedStepBodyEls.add(el);
  }

  function syncWorkedForSummaries() {
    if (runtime.destroyed || !streamStepsCore) return;
    const htmlHasStyle = Boolean(document.documentElement?.hasAttribute?.('data-ag-cs-style'));
    if (runtime.cfg.workedForSummary === false || !htmlHasStyle || typeof document.querySelectorAll !== 'function') {
      clearWorkedForSummaries();
      return;
    }

    const lang = getLang();
    const nextBtnEls = new Set();
    const nextRowEls = new Set();
    const wfBtns = document.querySelectorAll('button[data-testid="worked-for-collapsible"]');

    for (const wfBtn of wfBtns) {
      if (!wfBtn || runtime.isOwnPluginNode(wfBtn)) continue;
      let summary = '';
      const segSteps = findSegmentStepsFromFiber(wfBtn);
      if (Array.isArray(segSteps) && segSteps.length > 0) {
        const sig = streamStepsCore.computeSegmentSignature(segSteps);
        const cached = wfSummaryCache.get(wfBtn);
        if (cached && cached.sig === sig && cached.lang === lang) {
          summary = cached.summary;
        } else {
          const counts = streamStepsCore.summarizeWorkedForSteps(segSteps);
          summary = streamStepsCore.formatWorkedForSummary(counts, lang);
          wfSummaryCache.set(wfBtn, { sig, lang, summary });
        }
      } else if (wfBtn.getAttribute('aria-expanded') === 'true') {
        const body = findCollapsibleBodyForTrigger(wfBtn);
        if (body && typeof body.querySelectorAll === 'function') {
          const bodyChildCount = body.childElementCount ?? body.children?.length ?? -1;
          const bodyTextLen = typeof body.textContent === 'string' ? body.textContent.length : -1;
          const cachedDom = wfSummaryCache.get(wfBtn);
          if (
            cachedDom &&
            cachedDom.mode === 'dom' &&
            cachedDom.body === body &&
            cachedDom.bodyChildCount === bodyChildCount &&
            cachedDom.bodyTextLen === bodyTextLen &&
            cachedDom.lang === lang
          ) {
            summary = cachedDom.summary;
          } else {
            const thoughts = body.querySelectorAll('button[data-testid="thinking-collapsible-trigger"]').length;
            let tools = 0;
            const stepRows = body.querySelectorAll('[data-step-index]');
            for (const row of stepRows) {
              if (
                row.querySelector &&
                !row.querySelector('[data-testid="thinking-collapsible-trigger"]') &&
                !row.querySelector('[data-testid="planner-response-text"]')
              ) {
                tools += 1;
              }
            }
            summary = streamStepsCore.formatWorkedForSummary({ progress: 0, tools, thoughts }, lang);
            wfSummaryCache.set(wfBtn, { mode: 'dom', body, bodyChildCount, bodyTextLen, lang, summary });
          }
        }
      }

      if (!summary) continue;

      const parent = wfBtn.parentElement;
      let hasPlanChip = false;
      if (parent && parent.classList && parent.classList.contains('flex') && parent.children) {
        for (let i = 0; i < parent.children.length; i += 1) {
          const ch = parent.children[i];
          if (!ch || ch === wfBtn) continue;
          if (ch.getAttribute && ch.getAttribute('data-testid') === 'step-plan-chip') {
            hasPlanChip = true;
            break;
          }
          if (
            !(ch.classList && ch.classList.contains('overflow-y-auto')) &&
            typeof ch.querySelector === 'function' &&
            ch.querySelector('[data-testid="step-plan-chip"]')
          ) {
            hasPlanChip = true;
            break;
          }
        }
      }
      if (hasPlanChip && parent) {
        setElAttrIfChanged(wfBtn, 'data-ag-cs-wf-text', '');
        setElAttrIfChanged(parent, 'data-ag-cs-wf-row-summary', summary);
        nextRowEls.add(parent);
      } else {
        if (parent) setElAttrIfChanged(parent, 'data-ag-cs-wf-row-summary', '');
        setElAttrIfChanged(wfBtn, 'data-ag-cs-wf-text', summary);
        nextBtnEls.add(wfBtn);
      }
    }

    for (const el of taggedWfSummaryEls) {
      if (!nextBtnEls.has(el)) {
        try {
          el.removeAttribute('data-ag-cs-wf-text');
        } catch {}
        taggedWfSummaryEls.delete(el);
      }
    }
    for (const el of nextBtnEls) taggedWfSummaryEls.add(el);

    for (const el of taggedWfRowSummaryEls) {
      if (!nextRowEls.has(el)) {
        try {
          el.removeAttribute('data-ag-cs-wf-row-summary');
        } catch {}
        taggedWfRowSummaryEls.delete(el);
      }
    }
    for (const el of nextRowEls) taggedWfRowSummaryEls.add(el);
  }

  return {
    clearStreamStepVisuals, clearWorkedForSummaries, syncStreamStepVisuals,
    syncWorkedForSummaries,
  };
});
