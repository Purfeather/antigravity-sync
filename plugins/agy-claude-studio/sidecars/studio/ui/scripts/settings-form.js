    function buildFormRenderKey(cfg) {
      const packs = Array.isArray(lastStatus?.i18nPack?.packs) ? lastStatus.i18nPack.packs : null;
      return JSON.stringify({
        cfg: cfg || {},
        packs,
      });
    }

    function renderForm(cfg, { force = false } = {}) {
      document.documentElement.toggleAttribute('data-sidebar-compact', Boolean(cfg?.sidebarCompact));
      const t = getT();
      const statsOn = isUsageStatsOn(cfg);
      const container = document.getElementById('sections');
      const nextKey = buildFormRenderKey(cfg);
      if (!force && container.childElementCount > 0) {
        if (nextKey === lastFormRenderKey) return;
        const activeCompactInput = container.querySelector('.compact-preset-input');
        if (activeCompactInput && (document.activeElement === activeCompactInput || compactDraftDirty)) {
          return;
        }
        if (document.activeElement?.closest?.('.ai-tr-card') || aiTrState.dirty) {
          return;
        }
        if (sidebarGlassDragging || sidebarGlassDraftOpacity !== null || document.activeElement?.classList?.contains?.('claude-range')) {
          return;
        }
      }
      lastFormRenderKey = nextKey;
      compactDraftDirty = false;
      container.innerHTML = '';
      for (const group of GROUP_DEFS) {
        const isCollapsed = collapsedGroups.has(group.id);
        const sec = document.createElement('div');
        sec.className = isCollapsed ? 'section is-collapsed' : 'section';
        sec.setAttribute('data-group-id', group.id);

        const head = document.createElement('button');
        head.type = 'button';
        head.className = 'section-head';
        head.setAttribute('aria-expanded', String(!isCollapsed));
        const h = document.createElement('span');
        h.className = 'section-title';
        setSectionTitle(h, group.iconKey, t[group.titleKey]);

        const headRight = document.createElement('span');
        headRight.className = 'section-head-right';
        const badge = document.createElement('span');
        const badgeInfo = getGroupBadgeInfo(group.id, cfg, t, statsOn);
        badge.className = `section-badge${badgeInfo.cls ? ' ' + badgeInfo.cls : ''}`;
        badge.textContent = badgeInfo.text;

        const chevron = document.createElement('span');
        chevron.className = 'section-chevron';
        chevron.setAttribute('aria-hidden', 'true');
        chevron.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>';

        headRight.appendChild(badge);
        headRight.appendChild(chevron);
        head.appendChild(h);
        head.appendChild(headRight);
        head.addEventListener('click', () => toggleGroupCollapse(group.id, sec, head));
        sec.appendChild(head);

        const body = document.createElement('div');
        body.className = 'section-body';

        let renderKeys = group.keys;
        if (group.id === 'labs') {
          const betaEnabled = Boolean(cfg?.receivePrerelease);
          if (!betaEnabled) {
            renderKeys = [];
            const gate = document.createElement('div');
            gate.className = 'labs-empty labs-gate';
            const ico = document.createElement('span');
            ico.className = 'labs-empty-ico';
            ico.setAttribute('aria-hidden', 'true');
            ico.innerHTML = SECTION_ICONS.labs;
            const title = document.createElement('div');
            title.className = 'labs-empty-title';
            title.textContent = t.labsGateTitle || '';
            const desc = document.createElement('div');
            desc.className = 'labs-empty-desc';
            desc.textContent = t.labsGateDesc || '';
            const actions = document.createElement('div');
            actions.className = 'labs-empty-actions';
            const enableBtn = document.createElement('button');
            enableBtn.type = 'button';
            enableBtn.className = 'labs-enable-btn';
            enableBtn.textContent = t.labsGateBtn || '';
            enableBtn.addEventListener('click', async () => {
              enableBtn.disabled = true;
              try {
                await saveOne('receivePrerelease', true);
                await checkUpdateSilently({ force: true });
              } finally {
                enableBtn.disabled = false;
              }
            });
            const goUpdateBtn = document.createElement('button');
            goUpdateBtn.type = 'button';
            goUpdateBtn.className = 'labs-link-btn';
            goUpdateBtn.textContent = t.labsGateLink || '';
            goUpdateBtn.addEventListener('click', () => {
              setSettingsAccordionOpen('updates');
            });
            actions.append(enableBtn, goUpdateBtn);
            gate.append(ico, title, desc, actions);
            body.appendChild(gate);
          } else if (group.keys.length > 0 && t.labsIntro) {
            const intro = document.createElement('div');
            intro.className = 'labs-intro';
            intro.textContent = t.labsIntro;
            body.appendChild(intro);
          } else if (group.keys.length === 0) {
            const empty = document.createElement('div');
            empty.className = 'labs-empty';
            const ico = document.createElement('span');
            ico.className = 'labs-empty-ico';
            ico.setAttribute('aria-hidden', 'true');
            ico.innerHTML = SECTION_ICONS.labs;
            const title = document.createElement('div');
            title.className = 'labs-empty-title';
            title.textContent = t.labsEmptyTitle || '';
            const desc = document.createElement('div');
            desc.className = 'labs-empty-desc';
            desc.textContent = t.labsEmptyDesc || '';
            empty.append(ico, title, desc);
            body.appendChild(empty);
          }
        }

        const subgroupMap = new Map(
          Array.isArray(group.subgroups)
            ? group.subgroups.map((s) => [s.beforeKey, s.titleKey])
            : []
        );

        for (const key of renderKeys) {
          if (key === 'thoughtAutoTranslate') continue;
          const itemDef = t.items[key];
          if (!itemDef) continue;
          const subTitleKey = subgroupMap.get(key);
          if (subTitleKey && t[subTitleKey]) {
            const subEl = document.createElement('div');
            subEl.className = 'settings-subhead';
            subEl.setAttribute('data-subgroup', subTitleKey);
            subEl.textContent = t[subTitleKey];
            body.appendChild(subEl);
          }
          if (isRowCollapsedByParent(key, cfg)) continue;
          const [labelText, rawDescText, options] = itemDef;
          const descText = rawDescText;
          const dimmed = isRowDimmed(key, cfg);

          if (key === 'thoughtTranslate') {
            const uiLang = currentConfig.language || 'zh-CN';
            const mode = cfg.thoughtTranslate === false ? 'off' : (cfg.thoughtAutoTranslate ? 'auto' : 'manual');
            const segMeta = uiLang === 'en'
              ? {
                  title: 'Translation Mode',
                  descs: {
                    off: 'Keep original text and hide translate controls',
                    manual: 'Click the button beside a thought header to translate',
                    auto: 'Automatically translate expanded thought summaries',
                  },
                  opts: [['off', 'Off'], ['manual', 'On Demand'], ['auto', 'Auto']],
                  warn: 'Auto mode sends frequent requests. Adding an AI Studio key below helps avoid rate limits.',
                }
              : uiLang === 'ja'
              ? {
                  title: '翻訳モード',
                  descs: {
                    off: '原文のみを表示し、翻訳ボタンを隠します',
                    manual: '思考見出し横のボタンを押したときに翻訳します',
                    auto: '展開された思考サマリーを自動で翻訳します',
                  },
                  opts: [['off', 'オフ'], ['manual', '手動'], ['auto', '自動']],
                  warn: '自動モードはリクエスト頻度が高いため、下の AI Studio Key 設定をおすすめします',
                }
              : uiLang === 'zh-TW'
              ? {
                  title: '翻譯模式',
                  descs: {
                    off: '僅保留原文，不顯示翻譯入口',
                    manual: '點擊思考標題旁的按鈕後再翻譯',
                    auto: '展開思考過程時自動呈現譯文',
                  },
                  opts: [['off', '關閉'], ['manual', '按需'], ['auto', '自動']],
                  warn: '自動模式請求較頻繁，建議配置下方 AI Studio Key 以免觸發限流',
                }
              : uiLang === 'yue'
              ? {
                  title: '翻譯模式',
                  descs: {
                    off: '只保留原文，唔顯示翻譯掣',
                    manual: '撳思考標題隔籬個掣先至翻譯',
                    auto: '展開思考過程時自動顯示譯文',
                  },
                  opts: [['off', '關閉'], ['manual', '按需'], ['auto', '自動']],
                  warn: '自動模式請求比較密，建議配置下方 AI Studio Key 以免觸發限流',
                }
              : {
                  title: '翻译模式',
                  descs: {
                    off: '仅保留原文，不显示翻译入口',
                    manual: '点击思考标题旁的按钮后再翻译',
                    auto: '展开思考过程时自动呈现译文',
                  },
                  opts: [['off', '关闭'], ['manual', '按需'], ['auto', '自动']],
                  warn: '自动模式请求较频繁，建议配置下方 AI Studio Key 以免触发限流',
                };

            const segRow = document.createElement('div');
            segRow.className = 'row is-stacked';
            segRow.setAttribute('data-row-key', 'thoughtTranslate');
            const segLabel = document.createElement('div');
            segLabel.className = 'row-label';
            const segName = document.createElement('div');
            segName.className = 'row-name';
            segName.textContent = segMeta.title;
            const segDesc = document.createElement('div');
            segDesc.className = 'row-desc';
            segDesc.textContent = segMeta.descs[mode] || segMeta.descs.manual;
            segLabel.append(segName, segDesc);

            const segCtrl = document.createElement('div');
            segCtrl.className = 'seg-control';
            segCtrl.setAttribute('role', 'radiogroup');
            segCtrl.setAttribute('aria-label', segMeta.title);
            for (const [mVal, mLbl] of segMeta.opts) {
              const b = document.createElement('button');
              b.type = 'button';
              b.className = 'seg-btn' + (mode === mVal ? ' is-active' : '') + (mVal === 'auto' ? ' is-warn-mode' : '');
              b.setAttribute('role', 'radio');
              b.setAttribute('aria-checked', String(mode === mVal));
              b.textContent = mLbl;
              b.addEventListener('click', () => {
                if (mVal === mode) return;
                if (mVal === 'off') {
                  void saveMany({ thoughtTranslate: false, thoughtAutoTranslate: false }, 'thoughtTranslate');
                } else if (mVal === 'auto') {
                  void saveMany({ thoughtTranslate: true, thoughtAutoTranslate: true }, 'thoughtAutoTranslate');
                } else {
                  void saveMany({ thoughtTranslate: true, thoughtAutoTranslate: false }, 'thoughtTranslate');
                }
              });
              segCtrl.appendChild(b);
            }
            segRow.append(segLabel, segCtrl);
            body.appendChild(segRow);

            if (mode === 'auto') {
              const warn = document.createElement('div');
              warn.className = 'ai-tr-warn-banner';
              const icon = document.createElement('span');
              icon.className = 'ai-tr-warn-banner-icon';
              icon.setAttribute('aria-hidden', 'true');
              icon.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><line x1="12" y1="8" x2="12" y2="12.5"/><circle cx="12" cy="16" r="0.6" fill="currentColor"/></svg>';
              const msg = document.createElement('span');
              msg.textContent = segMeta.warn;
              warn.append(icon, msg);
              body.appendChild(warn);
            }

            continue;
          }

          if (key === 'sidebarGlassOpacity') {
            if (cfg.glassEffect === false) continue;
            const isLegacyV2Solid =
              cfg.sidebarGlass === false &&
              (!Number.isInteger(cfg.configSchemaVersion) || cfg.configSchemaVersion < 3);
            const rawOp = isLegacyV2Solid ? 100 : Number(cfg.sidebarGlassOpacity);
            const curOpacity = Number.isInteger(rawOp) ? Math.max(0, Math.min(100, rawOp)) : 100;
            const rangeRow = document.createElement('div');
            rangeRow.className = 'row is-stacked is-attached-sub';
            rangeRow.setAttribute('data-row-key', key);

            const rangeLabel = document.createElement('div');
            rangeLabel.className = 'row-label';
            const rangeHead = document.createElement('div');
            rangeHead.className = 'range-head';
            const rangeName = document.createElement('div');
            rangeName.className = 'row-name';
            rangeName.textContent = labelText;
            const valBadge = document.createElement('span');
            valBadge.className = 'range-val';
            valBadge.textContent = `${curOpacity}%`;
            rangeHead.append(rangeName, valBadge);
            const rangeDesc = document.createElement('div');
            rangeDesc.className = 'row-desc';
            rangeDesc.textContent = descText;
            rangeLabel.append(rangeHead, rangeDesc);

            const rangeCtrl = document.createElement('div');
            rangeCtrl.className = 'range-control';
            const slider = document.createElement('input');
            slider.type = 'range';
            slider.className = 'claude-range';
            slider.min = '0';
            slider.max = '100';
            slider.step = '1';
            slider.value = String(curOpacity);
            slider.setAttribute('aria-label', labelText);
            slider.style.setProperty('--range-pct', `${curOpacity}%`);
            slider.addEventListener('pointerdown', () => {
              sidebarGlassDragging = true;
              sidebarGlassDraftOpacity = Math.max(0, Math.min(100, Math.round(Number(slider.value) || 0)));
            });
            slider.addEventListener('pointerup', () => {
              sidebarGlassDragging = false;
              const v = Math.max(0, Math.min(100, Math.round(Number(slider.value) || 0)));
              if (v === curOpacity) sidebarGlassDraftOpacity = null;
            });
            slider.addEventListener('pointercancel', () => {
              sidebarGlassDragging = false;
              sidebarGlassDraftOpacity = null;
              valBadge.textContent = `${curOpacity}%`;
              slider.value = String(curOpacity);
              slider.style.setProperty('--range-pct', `${curOpacity}%`);
              syncHostThemeAttr();
            });
            slider.addEventListener('blur', () => {
              if (!sidebarGlassDragging && Math.max(0, Math.min(100, Math.round(Number(slider.value) || 0))) === curOpacity) {
                sidebarGlassDraftOpacity = null;
              }
            });
            slider.addEventListener('input', () => {
              const v = Math.max(0, Math.min(100, Math.round(Number(slider.value) || 0)));
              sidebarGlassDraftOpacity = v;
              valBadge.textContent = `${v}%`;
              slider.style.setProperty('--range-pct', `${v}%`);
              syncHostThemeAttr();
            });
            slider.addEventListener('change', () => {
              sidebarGlassDragging = false;
              const v = Math.max(0, Math.min(100, Math.round(Number(slider.value) || 0)));
              sidebarGlassDraftOpacity = v;
              void saveOne('sidebarGlassOpacity', v);
            });
            rangeCtrl.appendChild(slider);
            rangeRow.append(rangeLabel, rangeCtrl);
            body.appendChild(rangeRow);
            continue;
          }

          const row = document.createElement('div');
          row.className = 'row';
          row.setAttribute('data-row-key', key);
          if (SUB_ROW_KEYS.has(key)) row.classList.add('is-sub-row');
          if (ATTACHED_SUB_KEYS.has(key)) row.classList.add('is-attached-sub');
          if (dimmed) row.classList.add('is-dimmed');

          const label = document.createElement('div');
          label.className = 'row-label';
          const name = document.createElement('div');
          name.className = 'row-name';
          name.textContent = labelText;
          const desc = document.createElement('div');
          desc.className = 'row-desc';
          desc.textContent = descText;
          label.appendChild(name);
          label.appendChild(desc);
          row.appendChild(label);

          if (!options) {
            const sw = document.createElement('label');
            sw.className = 'switch';
            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.checked =
              key === 'glassEffect' || key === 'orchestratorSwitch' || key === 'pluginPageTranslate' || key === 'thoughtTranslate' || key === 'fileLinkContextMenu' || key === 'toolbarPluginPin' || key === 'workedForSummary' || key === 'conversationFork' || key === 'quotaAutoRetry' || key === 'compactEnhance' || key === 'geminiLoader' || key === 'hudTopBarQuota'
                ? cfg[key] !== false
                : key === 'mascot'
                ? cfg[key] === 'crab'
                : key === 'pinRightPane'
                ? getEffectivePinRightPane(cfg) === 'studio'
                : key === 'nativeContextRing'
                ? cfg[key] !== 'hide' && cfg[key] !== false
                : key === 'usageStatsEnabled'
                ? statsOn
                : Boolean(cfg[key]);
            cb.disabled = dimmed;
            cb.addEventListener('change', () =>
              saveOne(
                key,
                key === 'mascot'
                  ? (cb.checked ? 'crab' : 'off')
                  : key === 'pinRightPane'
                  ? (cb.checked ? 'studio' : 'off')
                  : key === 'nativeContextRing'
                  ? (cb.checked ? 'auto' : 'hide')
                  : cb.checked
              )
            );
            const track = document.createElement('span');
            track.className = 'switch-track';
            sw.appendChild(cb);
            sw.appendChild(track);
            row.appendChild(sw);
          } else {
            const sel = document.createElement('select');
            sel.disabled = dimmed;
            const currentVal =
              key === 'compactPreset'
                ? cfg.compactPreset || 'clean'
                : key === 'stepTimelineStyle'
                ? cfg.stepTimelineStyle || 'card'
                : key === 'hudTopBarMode'
                ? cfg.hudTopBarMode || 'remaining'
                : key === 'ringMode'
                ? (['quota', 'quota-used', 'context', 'context-used', 'off'].includes(cfg.ringMode) ? cfg.ringMode : 'quota')
                : cfg[key];
            for (const [val, text] of options) {
              const opt = document.createElement('option');
              opt.value = val;
              const langPacks = Array.isArray(lastStatus?.i18nPack?.packs) ? lastStatus.i18nPack.packs : [];
              const langPackMeta = key === 'language' ? langPacks.find((p) => p.lang === val) : null;
              const isMissingLangPack = Boolean(key === 'language' && val !== 'en' && langPackMeta && !langPackMeta.installed);
              if (isMissingLangPack) {
                opt.textContent = `${text} (${currentConfig.language === 'en' ? 'Download Below' : currentConfig.language === 'ja' ? '未ダウンロード' : '未下载'})`;
                if (currentVal !== val) opt.disabled = true;
              } else {
                opt.textContent = text;
              }
              if (currentVal === val) opt.selected = true;
              sel.appendChild(opt);
            }
            sel.addEventListener('change', () => saveOne(key, sel.value));
            row.appendChild(sel);
          }
          body.appendChild(row);

          if (key === 'language' && Array.isArray(lastStatus?.i18nPack?.packs) && lastStatus.i18nPack.packs.length) {
            const uiLang = currentConfig.language || 'zh-CN';
            const isEnUi = uiLang === 'en';
            const isJaUi = uiLang === 'ja';
            const isTradUi = uiLang === 'zh-TW' || uiLang === 'yue';
            const packsArr = lastStatus.i18nPack.packs;
            const installedCnt = packsArr.filter((p) => p.installed).length;
            const hasPackUpdate = packsArr.some((p) => p.installed && p.hasRemoteUpdate);

            const box = document.createElement('div');
            box.className = 'i18n-packs-box' + (i18nPacksExpanded ? ' is-open' : '');

            const toggleBtn = document.createElement('button');
            toggleBtn.type = 'button';
            toggleBtn.className = 'i18n-packs-toggle';
            toggleBtn.setAttribute('aria-expanded', String(i18nPacksExpanded));

            const sumSpan = document.createElement('span');
            sumSpan.className = 'i18n-packs-summary';
            const sumTitle = document.createElement('span');
            sumTitle.textContent = isEnUi ? 'Language Packs' : isJaUi ? '言語パック' : isTradUi ? '多語種詞庫' : '多语种词库';
            const sumCount = document.createElement('span');
            sumCount.className = 'i18n-packs-summary-count';
            sumCount.textContent = `${installedCnt}/${packsArr.length}`;
            sumSpan.append(sumTitle, sumCount);
            if (hasPackUpdate) {
              const updTag = document.createElement('span');
              updTag.className = 'i18n-pack-tag is-update';
              updTag.textContent = isEnUi ? 'Update' : isJaUi ? '更新あり' : '可更新';
              sumSpan.appendChild(updTag);
            }

            const rightSpan = document.createElement('span');
            rightSpan.className = 'i18n-packs-toggle-right';
            const rightLbl = document.createElement('span');
            const syncToggleLbl = () => {
              rightLbl.textContent = i18nPacksExpanded
                ? (isEnUi ? 'Hide' : isJaUi ? '閉じる' : '收起')
                : (isEnUi ? 'Manage' : isJaUi ? '管理' : '管理');
            };
            syncToggleLbl();
            const chev = document.createElement('span');
            chev.className = 'i18n-packs-chev';
            chev.setAttribute('aria-hidden', 'true');
            chev.innerHTML = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>';
            rightSpan.append(rightLbl, chev);
            toggleBtn.append(sumSpan, rightSpan);
            toggleBtn.addEventListener('click', () => {
              i18nPacksExpanded = !i18nPacksExpanded;
              box.classList.toggle('is-open', i18nPacksExpanded);
              toggleBtn.setAttribute('aria-expanded', String(i18nPacksExpanded));
              syncToggleLbl();
            });
            box.appendChild(toggleBtn);

            const listEl = document.createElement('div');
            listEl.className = 'i18n-packs-list';
            const head = document.createElement('div');
            head.className = 'i18n-packs-head';
            head.textContent = isEnUi
              ? 'Simplified Chinese & English built-in; others download on demand from GitHub.'
              : isJaUi
              ? '簡体中国語・英語は内蔵。その他は GitHub からオンデマンド取得できます。'
              : isTradUi
              ? '預設內建簡中 + 英文，其他語言按需從 GitHub 下載。'
              : '默认内置简中 + 英文，其他语种按需从 GitHub 手动下载。';
            listEl.appendChild(head);

            for (const pack of packsArr) {
              const pRow = document.createElement('div');
              pRow.className = 'i18n-pack-row';
              const info = document.createElement('div');
              info.className = 'i18n-pack-info';

              const titleLine = document.createElement('div');
              titleLine.className = 'i18n-pack-title';
              titleLine.appendChild(document.createTextNode(`${pack.label} (${pack.lang})`));

              const tag = document.createElement('span');
              tag.className = 'i18n-pack-tag';
              if (pack.installed && pack.hasRemoteUpdate) {
                tag.classList.add('is-update');
                tag.textContent = isEnUi
                  ? 'Cloud Updated'
                  : isJaUi
                  ? 'クラウド更新あり'
                  : isTradUi
                  ? '雲端已更新'
                  : '云端已更新';
              } else if (pack.hasCloudOverride) {
                tag.classList.add('is-cloud');
                tag.textContent = isEnUi ? 'Cloud' : isJaUi ? 'クラウド' : isTradUi ? '雲端' : '云端';
              } else if (pack.bundled) {
                tag.textContent = isEnUi ? 'Built-in' : isJaUi ? '内蔵' : isTradUi ? '內建' : '内置';
              } else {
                tag.classList.add('is-missing');
                tag.textContent = isEnUi ? 'Not Downloaded' : isJaUi ? '未導入' : isTradUi ? '未下載' : '未下载';
              }
              titleLine.appendChild(tag);

              const metaLine = document.createElement('div');
              metaLine.className = 'i18n-pack-meta';
              const sizeKb = pack.bytes ? `${Math.max(1, Math.round(pack.bytes / 1024))} KB` : '';
              const cntStr = pack.dictCount
                ? (isEnUi ? `${pack.dictCount} entries` : isJaUi ? `${pack.dictCount} 語` : isTradUi ? `${pack.dictCount} 詞條` : `${pack.dictCount} 词条`)
                : '';
              const agyStr = pack.agyVersion ? `AGY v${pack.agyVersion}` : '';
              metaLine.textContent = [cntStr, agyStr, sizeKb].filter(Boolean).join(' · ');

              info.appendChild(titleLine);
              info.appendChild(metaLine);

              const btns = document.createElement('div');
              btns.className = 'i18n-pack-btns';

              const syncBtn = document.createElement('button');
              syncBtn.type = 'button';
              syncBtn.className =
                'i18n-pack-btn' +
                (!pack.installed ? ' primary' : pack.hasRemoteUpdate ? ' is-update' : '');
              syncBtn.textContent = pack.installed
                ? (isEnUi ? 'Update' : isJaUi ? '更新' : '更新')
                : (isEnUi ? 'Download' : isJaUi ? 'ダウンロード' : isTradUi ? '下載' : '下载');
              syncBtn.addEventListener('click', () => triggerSyncI18nPack(pack.lang, syncBtn));
              btns.appendChild(syncBtn);

              if (pack.hasCloudOverride) {
                const delBtn = document.createElement('button');
                delBtn.type = 'button';
                delBtn.className = 'i18n-pack-btn';
                delBtn.textContent = pack.bundled
                  ? (isEnUi ? 'Reset' : isJaUi ? '戻す' : isTradUi ? '恢復內建' : '恢复内置')
                  : (isEnUi ? 'Remove' : isJaUi ? '削除' : isTradUi ? '刪除' : '删除');
                delBtn.addEventListener('click', () => triggerResetI18nPack(pack.lang, delBtn));
                btns.appendChild(delBtn);
              }

              pRow.appendChild(info);
              pRow.appendChild(btns);
              listEl.appendChild(pRow);
            }
            box.appendChild(listEl);
            body.appendChild(box);
          }

          if (key === 'compactPreset') {
            const presetMode = cfg.compactPreset || 'clean';
            if (cfg.compactEnhance !== false && presetMode !== 'empty') {
              const cpCopy = COMPACT_PRESET_COPY[currentConfig.language] || COMPACT_PRESET_COPY['zh-CN'];
              const initialText =
                presetMode === 'clean'
                  ? cpCopy.clean
                  : presetMode === 'dev'
                  ? cpCopy.dev
                  : presetMode === 'continue'
                  ? cpCopy.continue
                  : String(cfg.compactCustomText || '');
              const box = document.createElement('div');
              box.className = 'compact-preset-box';
              const ta = document.createElement('textarea');
              ta.className = 'compact-preset-input';
              ta.rows = 3;
              ta.maxLength = 600;
              ta.placeholder = cpCopy.placeholder;
              ta.value = initialText;
              const foot = document.createElement('div');
              foot.className = 'compact-preset-foot';
              const hint = document.createElement('span');
              hint.className = 'compact-preset-hint';
              hint.textContent = cpCopy.hint;
              const saveBtn = document.createElement('button');
              saveBtn.type = 'button';
              saveBtn.className = 'compact-preset-save';
              saveBtn.textContent = cpCopy.saveBtn;
              saveBtn.disabled = presetMode !== 'custom' || ta.value.trim() === String(cfg.compactCustomText || '').trim();
              const commitCustom = () => {
                const nextText = ta.value.trim();
                if (presetMode === 'custom' && nextText === String(cfg.compactCustomText || '').trim()) return;
                saveMany({ compactPreset: 'custom', compactCustomText: nextText }, 'compactPreset');
              };
              ta.addEventListener('input', () => {
                compactDraftDirty = ta.value.trim() !== initialText.trim();
                saveBtn.disabled = ta.value.trim() === initialText.trim() && presetMode === 'custom';
              });
              ta.addEventListener('keydown', (ev) => {
                if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') {
                  ev.preventDefault();
                  commitCustom();
                }
              });
              saveBtn.addEventListener('click', commitCustom);
              foot.appendChild(hint);
              foot.appendChild(saveBtn);
              box.appendChild(ta);
              box.appendChild(foot);
              body.appendChild(box);
            }
          }
        }
        if (group.id === 'thought') {
          if (cfg.thoughtTranslate !== false) {
            body.appendChild(buildAiTranslateCard());
          } else if (hasClearableAiTrKey()) {
            body.appendChild(buildAiTranslateClearKeyRow());
          }
        }
        sec.appendChild(body);
        container.appendChild(sec);
      }
      renderNotifySection({ rebuildCreds: !notifyDirty });
      renderSettingsRail();
    }

