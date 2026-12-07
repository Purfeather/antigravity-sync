(function (factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory;
  else (globalThis.__agCsRuntimeParts ||= []).push(factory);
})(function createComposerLayout(runtime) {
  const {
    usageCore, periodicCore, isUsageStatsEnabled, getLang, uiText, effortCutCache,
    isEffortSliderEnabled, sameCascadeId, resolveCascadeId, activeTrajCache,
    getKnownMaxContextForCard, createEmptyConvoData, resolveCardConvoData, closeContextPopover,
    formatCompactK, syncPassiveQuotaCache, resolveEffectiveRingMode, isQuotaRingMode,
    getRingTelemetryForCard, teardownCompactGuideHints, syncCompactGuideHint, ringDasharray,
    singleRingSvg, dualRingSvg, renderContextPopoverContent, positionPopoverAboveAnchor,
    openContextPopover, fetchActiveConvo, syncCrab, clearTurnBadges, syncTurnBadges,
    hasAnySurroundHudEnabled, syncSurroundHud, closeEffortPopover, getModelFiberProps,
    stripEffortBadgeSuffix, findModelEffortBadgeSpan, isModelButtonLocked, syncPeriodicTrigger,
    syncOrchestratorSwitch, syncSmoothCaret, syncCrabClearance, cleanupUsageMonitorFooterSplit,
    syncPinRightPane,
  } = runtime;

  function commitComposerHud(card, footer, data, { isPrimary = false, turnBadgeData = undefined } = {}) {
    const d = data || createEmptyConvoData('', getKnownMaxContextForCard(card, data));
    const needInlineStats = runtime.cfg.inlineStats !== false;
    const needSurroundHud = hasAnySurroundHudEnabled();
    const sharedTelemetry =
      isUsageStatsEnabled() && (needInlineStats || needSurroundHud)
        ? getRingTelemetryForCard(card, d)
        : null;
    updateFooterWidgets(card, footer, d, sharedTelemetry);
    syncSurroundHud(card, footer, d, sharedTelemetry);
    if (isPrimary && turnBadgeData !== undefined) {
      syncTurnBadges(turnBadgeData);
    }
  }

  function isCardStillInCascade(card, expectedCascadeId) {
    if (!card || !card.isConnected) return false;
    if (!expectedCascadeId) return true;
    if (card.closest && card.closest('.agy-home') && !card.closest('[data-testid="conversation-view"]')) {
      return false;
    }
    const liveInputBox = card.closest ? card.closest('[data-testid="agent-input-box"]') : null;
    const currentCascadeId = resolveCascadeId(liveInputBox);
    if (!currentCascadeId) return false;
    return sameCascadeId(currentCascadeId, expectedCascadeId);
  }

  function syncComposers() {
    if (runtime.cfg.compactEnhance === false && runtime.compactGuideHintsMounted) teardownCompactGuideHints();
    const cards = Array.from(document.querySelectorAll('[data-testid="agent-input-box"] .surface-composer-card'));
    const lang = getLang();
    const ui = uiText(lang);

    // Pick primary card (home card or main conversation card, skipping subagent side panel if main exists)
    let primaryCard = null;
    for (const c of cards) {
      if (!c.closest('[data-testid="subagent-tab-conversation"]')) {
        primaryCard = c;
        break;
      }
    }
    if (!primaryCard && cards.length > 0) primaryCard = cards[0];

    let activeInfoForCrab = null;

    for (const card of cards) {
      const inputBox = card.closest('[data-testid="agent-input-box"]');

      // 0. Fix Queued-Message, Takeover Q&A Card, Side-Question, and Running-Tasks overlap with Clawd Mascot
      syncCrabClearance(card, inputBox, runtime.cfg.mascot === 'crab' && card === primaryCard);

      // 1. Studio placeholder override via attribute + ::before
      const p = card.querySelector('div.relative.w-full p.pointer-events-none');
      if (p) {
        if (runtime.cfg.composerRestyle !== false && runtime.cfg.placeholderStyle === 'studio') {
          const text = ui.studioPlaceholder || 'How can I help you today?';
          if (p.getAttribute('data-ag-cs-placeholder') !== text) {
            p.setAttribute('data-ag-cs-placeholder', text);
          }
        } else {
          p.removeAttribute('data-ag-cs-placeholder');
        }
      }

      // 1b. Inline ghost guidance hint when standalone /compact pill is active
      if (runtime.cfg.compactEnhance !== false) {
        syncCompactGuideHint(card, ui);
      }

      // 2. Effort level accent badge inside [data-testid="model-selector-trigger"]
      const modelBtn = card.querySelector('[data-testid="model-selector-trigger"]');
      if (modelBtn) {
        if (!isEffortSliderEnabled()) {
          effortCutCache.delete(modelBtn);
          if (
            modelBtn._agCsHasEffortTagged ||
            modelBtn.hasAttribute('data-ag-cs-has-effort') ||
            modelBtn.style?.getPropertyValue?.('--ag-cs-effort-cut')
          ) {
            if (runtime.openEffortPop && runtime.openEffortModelBtn === modelBtn) {
              closeEffortPopover();
            }
            for (const el of modelBtn.querySelectorAll('.ag-cs-effort-badge, [data-ag-cs-effort]')) {
              if (el.hasAttribute('data-ag-cs-effort')) el.removeAttribute('data-ag-cs-effort');
              if (el.classList.contains('ag-cs-effort-badge')) el.classList.remove('ag-cs-effort-badge');
            }
            if (modelBtn.hasAttribute('data-ag-cs-has-effort')) {
              modelBtn.removeAttribute('data-ag-cs-has-effort');
            }
            if (modelBtn.style?.getPropertyValue?.('--ag-cs-effort-cut')) {
              modelBtn.style.removeProperty('--ag-cs-effort-cut');
            }
            modelBtn._agCsHasEffortTagged = false;
          }
        } else {
        if (isModelButtonLocked(modelBtn) && runtime.openEffortPop && runtime.openEffortModelBtn === modelBtn) {
          closeEffortPopover();
        }
        const sub = findModelEffortBadgeSpan(modelBtn, { preferTagged: false });
        for (const el of modelBtn.querySelectorAll('.ag-cs-effort-badge, [data-ag-cs-effort]')) {
          if (el !== sub) {
            if (el.hasAttribute('data-ag-cs-effort')) el.removeAttribute('data-ag-cs-effort');
            if (el.classList.contains('ag-cs-effort-badge')) el.classList.remove('ag-cs-effort-badge');
          }
        }
        if (sub && sub.childElementCount === 0) {
          const fpForBadge = getModelFiberProps(modelBtn);
          const isOrchBadge = Boolean(
            periodicCore &&
              typeof periodicCore.parseOrchestratorOption === 'function' &&
              fpForBadge?.selectedModel &&
              periodicCore.parseOrchestratorOption(fpForBadge.selectedModel)
          );
          const canTuneOrchBadge = Boolean(
            !isOrchBadge ||
              (Array.isArray(fpForBadge?.orchestratorPlanners) &&
                fpForBadge.orchestratorPlanners.length > 0 &&
                typeof fpForBadge?.orchestratorPick?.select === 'function')
          );
          const txt = stripEffortBadgeSuffix(sub.textContent).toLowerCase().replace(/\s+/g, ' ');
          let level = '';
          if (canTuneOrchBadge) {
            if (/\bmax\b/.test(txt)) level = 'max';
            else if (/\b(?:extra high|xhigh)\b/.test(txt)) level = 'xhigh';
            else if (/\bhigh\b/.test(txt)) level = 'high';
            else if (/\bmed(?:ium)?\b/.test(txt)) level = 'medium';
            else if (/\blow\b/.test(txt)) level = 'low';
            else if (/\bextra\b/.test(txt)) level = 'extra';
          }
          if (level) {
            if (sub.getAttribute('data-ag-cs-effort') !== level) sub.setAttribute('data-ag-cs-effort', level);
            if (!sub.classList.contains('ag-cs-effort-badge')) sub.classList.add('ag-cs-effort-badge');
          } else {
            if (sub.hasAttribute('data-ag-cs-effort')) sub.removeAttribute('data-ag-cs-effort');
            if (sub.classList.contains('ag-cs-effort-badge')) sub.classList.remove('ag-cs-effort-badge');
          }
        }
        const activeEffortSpan = modelBtn.querySelector('.ag-cs-effort-badge, [data-ag-cs-effort]');
        if (activeEffortSpan) {
          if (modelBtn.getAttribute('data-ag-cs-has-effort') !== '1') {
            modelBtn.setAttribute('data-ag-cs-has-effort', '1');
          }
          modelBtn._agCsHasEffortTagged = true;
          const winW = typeof window !== 'undefined' && Number.isFinite(window.innerWidth) ? window.innerWidth : 0;
          const effortAttr = activeEffortSpan.getAttribute ? activeEffortSpan.getAttribute('data-ag-cs-effort') || '' : '';
          const cutSig = `${runtime.effortCutEpoch}|${winW}|${String(modelBtn.textContent || '')}|${String(activeEffortSpan.textContent || '')}|${effortAttr}|${runtime.cfg.effortSliderStyle || ''}|${runtime.cfg.effortAccent !== false ? '1' : '0'}`;
          const cachedCut = effortCutCache.get(modelBtn);
          let cutVal;
          if (cachedCut && cachedCut.sig === cutSig && cachedCut.span === activeEffortSpan) {
            cutVal = cachedCut.cutVal;
          } else {
            let effortCut = 0;
            if (typeof modelBtn.getBoundingClientRect === 'function' && typeof activeEffortSpan.getBoundingClientRect === 'function') {
              const btnRect = modelBtn.getBoundingClientRect();
              const effortRect = activeEffortSpan.getBoundingClientRect();
              if (btnRect && effortRect && btnRect.width > 0 && effortRect.width > 0) {
                effortCut = Math.max(0, Math.round(btnRect.right - effortRect.left) + 4);
              }
            }
            cutVal = effortCut + 'px';
            effortCutCache.set(modelBtn, { sig: cutSig, span: activeEffortSpan, cutVal });
          }
          if (modelBtn.style?.getPropertyValue?.('--ag-cs-effort-cut') !== cutVal) {
            modelBtn.style?.setProperty?.('--ag-cs-effort-cut', cutVal);
          }
        } else {
          effortCutCache.delete(modelBtn);
          if (modelBtn.hasAttribute('data-ag-cs-has-effort')) {
            modelBtn.removeAttribute('data-ag-cs-has-effort');
          }
          if (modelBtn.style?.getPropertyValue?.('--ag-cs-effort-cut')) {
            modelBtn.style.removeProperty('--ag-cs-effort-cut');
          }
        }
        }
      }

      // 3. Inline stats, remaining-usage ring, turn badges & surround HUD (both new conversations & active chats)
      const footer = card.querySelector('.agy-composer-footer');
      syncPeriodicTrigger(card, footer, modelBtn);
      syncOrchestratorSwitch(card, footer, modelBtn);
      const isHomeCard = Boolean(card.closest('.agy-home') && !card.closest('[data-testid="conversation-view"]'));
      const cascadeId = isHomeCard ? '' : resolveCascadeId(inputBox);
      const inConvo = Boolean(cascadeId || card.closest('[data-testid="conversation-view"]'));
      if (card === primaryCard) {
        const paneKey = inConvo ? cascadeId || (typeof location !== 'undefined' ? location.pathname : 'convo') : '';
        syncPinRightPane(paneKey);
      }
      const hudSuppressed = !isUsageStatsEnabled();

      if (hudSuppressed || !footer) {
        card
          .querySelectorAll('.ag-cs-inline-stats, .ag-cs-context-ring, .ag-cs-hud-top-bar, .ag-cs-hud-bottom-bar, .ag-cs-hud-rim-progress, .ag-cs-hud-footer-chip')
          .forEach((n) => n.remove());
        if (footer?.hasAttribute?.('data-ag-cs-has-hud-widgets')) {
          footer.removeAttribute('data-ag-cs-has-hud-widgets');
        }
        const composerShell = card.closest?.('#antigravity\\.agentSidePanelInputBox') || card.parentElement;
        if (composerShell) composerShell.removeAttribute('data-ag-cs-rim');
        if (hudSuppressed) {
          if (card === primaryCard) clearTurnBadges();
          if (runtime.openPopover) closeContextPopover();
          const cachedForCrab = inConvo && cascadeId ? activeTrajCache.get(cascadeId)?.data || null : null;
          if (card === primaryCard) activeInfoForCrab = cachedForCrab;
          if (runtime.cfg.mascot === 'crab' && inConvo && cascadeId && card === primaryCard) {
            fetchActiveConvo(cascadeId, false, card).then((fresh) => {
              if (!runtime.destroyed && fresh && fresh !== cachedForCrab && isCardStillInCascade(card, cascadeId)) {
                syncCrab(primaryCard, fresh);
              }
            });
          }
        }
        continue;
      }

      const isPrimary = card === primaryCard;
      const cached = inConvo && cascadeId ? activeTrajCache.get(cascadeId)?.data || null : null;
      const baseData = cached || createEmptyConvoData(cascadeId, getKnownMaxContextForCard(card, null));
      if (isPrimary) activeInfoForCrab = cached;

      syncPassiveQuotaCache();
      commitComposerHud(card, footer, baseData, { isPrimary, turnBadgeData: cached });

      if (inConvo && cascadeId) {
        fetchActiveConvo(cascadeId, false, card).then((fresh) => {
          if (runtime.destroyed || !fresh || !isCardStillInCascade(card, cascadeId)) return;
          if (fresh !== cached) {
            commitComposerHud(card, footer, fresh, { isPrimary, turnBadgeData: fresh });
            if (isPrimary) {
              syncCrab(primaryCard, fresh);
            }
          }
          if (
            runtime.openPopover &&
            runtime.openPopover.isConnected &&
            runtime.openPopoverCascadeId === cascadeId &&
            runtime.openPopover._agCsRenderedData !== fresh
          ) {
            renderContextPopoverContent(runtime.openPopover, fresh, cascadeId);
            if (runtime.openPopoverAnchor && runtime.openPopoverAnchor.isConnected) {
              positionPopoverAboveAnchor(runtime.openPopover, runtime.openPopoverAnchor);
            }
          }
        });
      }
    }

    cleanupUsageMonitorFooterSplit();
    syncCrab(primaryCard, activeInfoForCrab);
    syncSmoothCaret(false);
  }

  function updateFooterWidgets(card, footer, data, precomputedTelemetry = null) {
    const d = data || createEmptyConvoData('', getKnownMaxContextForCard(card, data));
    card._agCsLastData = d;
    if (runtime.cfg.inlineStats === false) {
      footer.querySelectorAll('.ag-cs-inline-stats, .ag-cs-context-ring').forEach((n) => n.remove());
      if (footer.hasAttribute?.('data-ag-cs-has-hud-widgets')) {
        footer.removeAttribute('data-ag-cs-has-hud-widgets');
      }
      return;
    }
    const lang = getLang();
    const ui = uiText(lang);
    let statsBtn = footer.querySelector('.ag-cs-inline-stats');
    let ringBtn = footer.querySelector('.ag-cs-context-ring');

    // Bottom-right circular ring displays REMAINING capacity percentage (usageCore.computeRingTelemetry)
    const { ring, draftEst } = precomputedTelemetry || getRingTelemetryForCard(card, d);

    const turnsTxt = `${d.calls} ${ui.callsShortUnit || 'calls'} ${d.steps} ${ui.stepsUnit || 'steps'}`;
    const speedVal = Number(d.displaySpeed || d.lastSpeed || 0);
    const speedTxt = speedVal > 0 ? ` · ${speedVal} tok/s` : '';
    const totalTxt =
      d.totalTokens > 0
        ? ` · ${usageCore.formatCompactTokens(d.totalTokens)} tok`
        : d.liveTokens > 0
        ? ` · ~${usageCore.formatCompactTokens(d.liveTokens)} tok`
        : draftEst.tokens > 0
        ? ` · ~${usageCore.formatCompactTokens(draftEst.tokens)} tok`
        : ' · 0 tok';
    const cacheTxt = ` · ${Math.round(d.cacheHitPct || 0)}% ${ui.cacheShort || 'Cache'}`;
    const statsKey = `${turnsTxt}|${speedTxt}|${totalTxt}|${cacheTxt}|${lang}`;

    if (!statsBtn) {
      statsBtn = document.createElement('button');
      statsBtn.type = 'button';
      statsBtn.className = 'ag-cs-inline-stats';
      statsBtn.setAttribute('data-ag-no-i18n', '');
      for (const cls of ['ag-cs-stat-turns', 'ag-cs-stat-speed', 'ag-cs-stat-total', 'ag-cs-stat-cache']) {
        const sp = document.createElement('span');
        sp.className = cls;
        statsBtn.appendChild(sp);
      }
      statsBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        openContextPopover(statsBtn, resolveCardConvoData(card, d), 'breakdown');
      });
      footer.appendChild(statsBtn);
    }

    if (statsBtn.getAttribute('data-ag-cs-stats-key') !== statsKey) {
      statsBtn.setAttribute('data-ag-cs-stats-key', statsKey);
      const turnsEl = statsBtn.querySelector('.ag-cs-stat-turns');
      const speedEl = statsBtn.querySelector('.ag-cs-stat-speed');
      const totalEl = statsBtn.querySelector('.ag-cs-stat-total');
      const cacheEl = statsBtn.querySelector('.ag-cs-stat-cache');
      if (turnsEl) turnsEl.textContent = turnsTxt;
      if (speedEl) {
        speedEl.textContent = speedTxt;
        speedEl.style.display = speedTxt ? '' : 'none';
      }
      if (totalEl) totalEl.textContent = totalTxt;
      if (cacheEl) cacheEl.textContent = cacheTxt;
    }

    if (resolveEffectiveRingMode(runtime.cfg.ringMode) === 'off') {
      if (ringBtn) ringBtn.remove();
      if (footer.getAttribute?.('data-ag-cs-has-hud-widgets') !== '1') {
        footer.setAttribute?.('data-ag-cs-has-hud-widgets', '1');
      }
      return;
    }

    const pct = Math.max(0, Math.min(100, ring.pct));
    const ringDisplay = ring.display === 'used' ? 'used' : 'remaining';
    const dual = ring.mode === 'quota' && ring.dualQuota?.isDual ? ring.dualQuota : null;
    const color = ring.color;
    const strokeColor = color === '#fbb315' ? 'var(--ag-cs-warn-fg, #b45309)' : color;
    const pctRound = ring.pctRound;
    const remStr = formatCompactK(ring.remainingTokens);
    const maxStr = formatCompactK(ring.maxTokens);
    const usedStr = formatCompactK(ring.usedTokens);
    const ringTitle =
      typeof ui.ringTooltip === 'function'
        ? ui.ringTooltip(remStr, maxStr, ring.contextRemainingPct.toFixed(1), usedStr, ring.contextUsedPct.toFixed(1), ring.quotaRemainingPct, ringDisplay, dual)
        : ringDisplay === 'used'
        ? `Used ${usedStr} / ${maxStr} (${ring.contextUsedPct.toFixed(1)}%) · Remaining ${remStr} (${ring.contextRemainingPct.toFixed(1)}%)`
        : `Remaining ${remStr} / ${maxStr} (${ring.contextRemainingPct.toFixed(1)}%) · Used ${usedStr} (${ring.contextUsedPct.toFixed(1)}%)`;
    const lowCtxRingAttr =
      ring.mode === 'context' && (d.calls > 0 || ring.usedTokens > 0) && ring.contextRemainingPct <= 20
        ? ring.contextRemainingPct <= 10
          ? 'danger'
          : 'warn'
        : '';
    const graphicKey = dual
      ? `${dual.outer.pct}|${dual.outer.color}|${dual.inner.pct}|${dual.inner.color}|${pctRound}`
      : `${pct}|${strokeColor}`;
    const ringKey = `${ring.mode}|${ringDisplay}|${lowCtxRingAttr}|${graphicKey}|${ringTitle}`;

    if (!ringBtn) {
      ringBtn = document.createElement('button');
      ringBtn.type = 'button';
      ringBtn.className = 'ag-cs-context-ring';
      ringBtn.setAttribute('data-ag-no-i18n', '');
      ringBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const targetTab = isQuotaRingMode(runtime.cfg.ringMode) ? 'quotas' : 'breakdown';
        openContextPopover(ringBtn, resolveCardConvoData(card, d), targetTab);
      });
      footer.appendChild(ringBtn);
    }
    if (ringBtn.getAttribute('data-ag-cs-ring-key') !== ringKey) {
      ringBtn.setAttribute('data-ag-cs-ring-key', ringKey);
      ringBtn.setAttribute('data-ring-mode', ring.mode);
      ringBtn.setAttribute('data-ring-display', ringDisplay);
      if (lowCtxRingAttr) ringBtn.setAttribute('data-ctx-low', lowCtxRingAttr);
      else ringBtn.removeAttribute('data-ctx-low');
      ringBtn.setAttribute('title', ringTitle);
      if (ringBtn._agCsGraphicKey !== graphicKey) {
        const updateSingle = !dual && ringBtn._agCsGraphicKey && !ringBtn.hasAttribute('data-ring-dual');
        ringBtn._agCsGraphicKey = graphicKey;
        const fill = updateSingle && ringBtn.querySelector('.ag-cs-ring-fill');
        const label = updateSingle && ringBtn.querySelector('span');
        if (fill && label) {
          // Draft typing changes the context percentage frequently; keep its SVG mounted.
          fill.setAttribute('stroke', strokeColor);
          fill.setAttribute('stroke-opacity', pct > 0 ? '1' : '0');
          fill.setAttribute('stroke-dasharray', ringDasharray(5.5, pct));
          label.textContent = `${pctRound}%`;
        } else {
          if (dual) ringBtn.setAttribute('data-ring-dual', '1');
          else ringBtn.removeAttribute('data-ring-dual');
          ringBtn.innerHTML = `${dual ? dualRingSvg(dual, 'pct') : singleRingSvg(pct, strokeColor)}<span>${pctRound}%</span>`;
        }
      }
    }
    if (footer.getAttribute?.('data-ag-cs-has-hud-widgets') !== '1') {
      footer.setAttribute?.('data-ag-cs-has-hud-widgets', '1');
    }
  }

  return {
    isCardStillInCascade, syncComposers,
  };
});
