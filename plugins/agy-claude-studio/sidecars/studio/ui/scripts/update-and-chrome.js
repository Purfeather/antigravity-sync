    function formatCompatDate(raw) {
      if (!raw) return '';
      const s = String(raw).trim();
      if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
      const d = new Date(s);
      if (Number.isNaN(d.getTime())) return s;
      const pad = (n) => String(n).padStart(2, '0');
      return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    }

    let isUpgradingNow = false;

    function renderHeaderUpgradePill() {
      const t = getT();
      const pill = document.getElementById('btn-header-upgrade');
      if (!pill) return;
      const hasUpdate = Boolean(lastUpdateCheck?.hasUpdate && lastUpdateCheck?.latestVersion);
      if (!hasUpdate && !isUpgradingNow) {
        pill.hidden = true;
        return;
      }
      pill.hidden = false;
      pill.disabled = isUpgradingNow;
      if (isUpgradingNow) {
        pill.textContent = t.upgradeRunning;
        pill.title = t.updateRunning;
      } else {
        pill.textContent = t.upgradePill(lastUpdateCheck.latestVersion);
        pill.title = t.updateAvailableTitle(lastUpdateCheck.latestVersion);
      }
    }

    function renderUpdateCard() {
      const t = getT();
      const lang = currentConfig?.language || 'zh-CN';
      const isZh = lang === 'zh-CN' || lang === 'zh-TW' || lang === 'yue';
      const sec = document.getElementById('update-section');
      const head = document.getElementById('update-section-head');
      if (sec && head) {
        const isCollapsed = collapsedGroups.has('updates');
        sec.classList.toggle('is-collapsed', isCollapsed);
        head.setAttribute('aria-expanded', String(!isCollapsed));
      }

      const titleEl = document.getElementById('update-section-title');
      setSectionTitle(
        titleEl,
        'updates',
        lang === 'zh-CN' ? '版本更新' : (lang === 'zh-TW' || lang === 'yue') ? '版本更新' : lang === 'ja' ? 'アップデート' : 'Updates & Sync'
      );
      const verStr = `v${lastStatus?.version || '2.2.3'}`;
      const badgeEl = document.getElementById('update-section-badge');
      if (badgeEl) {
        badgeEl.textContent = lastUpdateCheck?.hasUpdate
          ? `v${lastUpdateCheck.latestVersion}${lastUpdateCheck.isPrerelease ? ' · Beta' : ''}`
          : verStr;
        badgeEl.classList.toggle('is-compat', Boolean(lastUpdateCheck?.hasUpdate));
      }

      const preTitleEl = document.getElementById('prerelease-meta-title');
      const preDescEl = document.getElementById('prerelease-meta-desc');
      const preChkEl = document.getElementById('chk-receive-prerelease');
      if (preTitleEl) {
        preTitleEl.textContent =
          lang === 'zh-CN'
            ? '接受测试版本推送'
            : lang === 'zh-TW'
            ? '接受測試版本推送'
            : lang === 'yue'
            ? '接收測試版本推送'
            : lang === 'ja'
            ? 'テスト版の配信を受け取る'
            : 'Receive Pre-release Updates';
      }
      if (preDescEl) {
        preDescEl.textContent =
          lang === 'zh-CN'
            ? '测试版本可能会有各种预期之外的问题，请慎重考虑选择'
            : lang === 'zh-TW'
            ? '測試版本可能會有各種預期之外的問題，請慎重考慮選擇'
            : lang === 'yue'
            ? '測試版本可能會有各種預期之外嘅問題，請慎重考慮選擇'
            : lang === 'ja'
            ? 'テスト版には予期しない不具合が含まれる可能性があります。慎重にご判断ください'
            : 'Pre-release builds may contain unexpected issues. Please enable with caution.';
      }
      if (preChkEl) {
        preChkEl.checked = Boolean(currentConfig?.receivePrerelease);
      }

      const packK = document.getElementById('i18n-pack-meta-k');
      const packV = document.getElementById('i18n-pack-meta-v');
      const packSub = document.getElementById('i18n-pack-meta-sub');
      const packSyncBtn = document.getElementById('btn-sync-i18n-pack');
      const packSyncLbl = document.getElementById('btn-sync-i18n-pack-lbl');
      const packResetBtn = document.getElementById('btn-reset-i18n-pack');
      const packResetLbl = document.getElementById('btn-reset-i18n-pack-lbl');
      const pInfo = lastStatus?.i18nPack || {};
      if (packK) {
        packK.textContent = lang === 'zh-CN' ? '翻译词库' : (lang === 'zh-TW' || lang === 'yue') ? '翻譯詞庫' : lang === 'ja' ? '翻訳辞書' : 'Translation Pack';
      }
      if (packV) {
        if (pInfo.supported === false || lang === 'en') {
          packV.textContent = isZh ? 'English (原生)' : lang === 'ja' ? 'English (標準)' : 'English (Native)';
        } else {
          const dCnt = Number(pInfo.dictCount || 0);
          const rCnt = Number(pInfo.ruleCount || 0);
          packV.textContent = isZh
            ? `${pInfo.lang || lang} · ${dCnt} 词条 · ${rCnt} 规则`
            : lang === 'ja'
            ? `${pInfo.lang || lang} · ${dCnt} 語 · ${rCnt} ルール`
            : `${pInfo.lang || lang} · ${dCnt} entries · ${rCnt} rules`;
        }
      }
      if (packSub) {
        if (pInfo.supported === false || lang === 'en') {
          packSub.textContent = t.i18nPackNativeEn;
        } else {
          const srcTxt = pInfo.hasCloudOverride
            ? (isZh ? '云端词库' : lang === 'ja' ? 'クラウド辞書' : 'Cloud synced')
            : (isZh ? '内置离线兜底' : lang === 'ja' ? '内蔵オフライン辞書' : 'Built-in offline pack');
          const verTag = pInfo.agyVersion ? `AGY v${pInfo.agyVersion}` : '';
          const ts = formatCompatDate(pInfo.updatedAt);
          packSub.textContent = [srcTxt, verTag, ts].filter(Boolean).join(' · ');
        }
      }
      if (packSyncLbl) packSyncLbl.textContent = t.btnSyncI18nPack;
      if (packSyncBtn) packSyncBtn.disabled = pInfo.supported === false || lang === 'en';
      if (packResetLbl) packResetLbl.textContent = t.btnResetI18nPack;
      if (packResetBtn) packResetBtn.style.display = pInfo.hasCloudOverride ? '' : 'none';

      const compatK = document.getElementById('compat-meta-k');
      const compatV = document.getElementById('compat-meta-v');
      const compatSub = document.getElementById('compat-meta-sub');
      const cInfo = lastStatus?.i18nCompat || {};
      const pCnt = Number(cInfo.pluginCount || 0);
      const sCnt = Number(cInfo.selectorCount || 0);
      if (compatK) {
        compatK.textContent = lang === 'zh-CN' ? '翻译保护名单' : (lang === 'zh-TW' || lang === 'yue') ? '翻譯保護名單' : lang === 'ja' ? '翻訳保護リスト' : 'Translation Protect List';
      }
      if (compatV) {
        compatV.textContent = isZh ? `${sCnt} 条规则 · ${pCnt} 个插件` : `${sCnt} rules · ${pCnt} plugins`;
      }
      if (compatSub) {
        const srcTxt = cInfo.hasRemote
          ? (isZh ? '云端同步' : 'Cloud synced')
          : (isZh ? '内置默认' : 'Built-in defaults');
        const ts = formatCompatDate(cInfo.updatedAt);
        compatSub.textContent = ts ? `${srcTxt} · ${isZh ? '更新于 ' : ''}${ts}` : srcTxt;
      }

      const verK = document.getElementById('version-meta-k');
      const verV = document.getElementById('version-meta-v');
      const verSub = document.getElementById('version-meta-sub');
      const selfBtn = document.getElementById('btn-self-update');
      if (verK) {
        verK.textContent = lang === 'zh-CN' ? '当前版本' : (lang === 'zh-TW' || lang === 'yue') ? '目前版本' : lang === 'ja' ? '現在のバージョン' : 'Current Version';
      }
      if (verV) verV.textContent = verStr;

      const isGit = Boolean(lastStatus?.update?.isGitRepo);
      const canAuto = Boolean(lastUpdateCheck?.canAutoUpdate ?? lastStatus?.update?.canAutoUpdate);
      const gitTag = isGit ? ' (Git)' : '';
      if (verSub) {
        verSub.classList.remove('is-available');
        if (lastUpdateCheck?.hasUpdate) {
          verSub.classList.add('is-available');
          const url = lastUpdateCheck.releaseUrl || lastStatus?.update?.releaseUrl || 'https://github.com/eosglyph/agy-claude-studio/releases/latest';
          verSub.innerHTML = '';
          const preTag = lastUpdateCheck.isPrerelease
            ? (lang === 'en' ? ' (Pre-release)' : lang === 'ja' ? '（テスト版）' : '（测试版）')
            : '';
          verSub.appendChild(document.createTextNode(t.updateAvailableTitle(lastUpdateCheck.latestVersion) + preTag));
          const a = document.createElement('a');
          a.href = url;
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
          a.textContent = t.btnOpenRelease;
          verSub.appendChild(a);
          if (selfBtn) selfBtn.style.display = canAuto ? '' : 'none';
        } else if (lastUpdateCheck && lastUpdateCheck.hasUpdate === false) {
          verSub.textContent = isZh ? `已是最新${gitTag}` : `Up to date${gitTag}`;
          if (selfBtn) selfBtn.style.display = 'none';
        } else {
          verSub.textContent = isGit
            ? (isZh ? 'Git 插件 · 支持一键升级' : 'Git plugin · 1-click update ready')
            : canAuto
            ? (isZh ? '原生插件 · 支持一键升级' : 'Plugin install · 1-click update ready')
            : (isZh ? '独立安装版' : 'Standalone install');
          if (selfBtn) selfBtn.style.display = 'none';
        }
      }

      const checkLbl = document.getElementById('btn-check-update-lbl');
      if (checkLbl) checkLbl.textContent = t.btnCheckUpdate;
      const syncLbl = document.getElementById('btn-sync-compat-lbl');
      if (syncLbl) syncLbl.textContent = t.btnSyncCompat;
      const selfLbl = document.getElementById('btn-self-update-lbl');
      if (selfLbl) selfLbl.textContent = t.btnSelfUpdate;
      renderHeaderUpgradePill();
      renderSettingsRail();
    }

    function renderStaticChrome() {
      const t = getT();
      document.documentElement.lang = currentConfig?.language === 'yue' ? 'zh-HK' : (currentConfig?.language || 'zh-CN');
      const bt = document.getElementById('brand-title');
      if (bt && t.brandTitle) bt.textContent = t.brandTitle;

      const tabChat = document.getElementById('tab-btn-chat');
      if (tabChat) tabChat.textContent = t.tabChat;
      const tabTools = document.getElementById('tab-btn-tools');
      if (tabTools) tabTools.textContent = t.tabTools;
      const tabSt = document.getElementById('tab-btn-settings');
      if (tabSt) tabSt.textContent = t.tabSettings;
      renderTabState();

      document.getElementById('btn-reinject').textContent = t.btnReinject;
      document.getElementById('btn-remove').textContent = t.btnRemove;
      document.getElementById('btn-reset').textContent = t.btnReset;
      document.getElementById('reset-description').textContent = t.resetDescription;
      document.getElementById('btn-reset-cancel').textContent = t.resetCancel;
      document.getElementById('btn-reset-confirm').textContent = t.resetConfirm;
      document.getElementById('btn-refresh').textContent = t.btnRefresh;
      document.getElementById('btn-relaunch').textContent = t.btnRelaunch;
      document.getElementById('cdp-banner-title').textContent = t.cdpTitle;
      const isMacSigned = lastStatus?.launcher?.reason === 'macos_app_bundle_signed';
      document.getElementById('cdp-banner-desc').textContent = isMacSigned ? t.cdpDescMac : t.cdpDesc;
      const metaBanner = document.getElementById('cdp-banner-meta');
      const relaunchBtn = document.getElementById('btn-relaunch');
      if (lastStatus) {
        const st = lastStatus;
        const pill = document.getElementById('status-pill');
        const dot = document.getElementById('status-dot');
        const txt = document.getElementById('status-text');
        const meta = document.getElementById('meta-line');
        const hasCdp = Boolean(st.cdp && st.cdp.port && st.cdp.pageCount > 0);
        const winCount = Number(st.cdp?.windowCount) > 0 ? st.cdp.windowCount : st.cdp?.pageCount;
        dot.classList.toggle('ok', hasCdp);
        pill.classList.toggle('is-ok', hasCdp);
        if (hasCdp) {
          const fullConnected = t.connected(st.cdp.port, winCount);
          const sepIdx = fullConnected.indexOf(' · ');
          if (sepIdx > 0) {
            txt.textContent = '';
            const primarySpan = document.createElement('span');
            primarySpan.textContent = fullConnected.slice(0, sepIdx);
            const detailSpan = document.createElement('span');
            detailSpan.className = 'status-detail';
            detailSpan.textContent = fullConnected.slice(sepIdx);
            txt.append(primarySpan, detailSpan);
          } else {
            txt.textContent = fullConnected;
          }
          pill.title = fullConnected;
        } else {
          txt.textContent = st.watcher?.alive ? t.waitingPort : t.disconnected;
          pill.title = txt.textContent;
        }
        const verStr = `v${st.version || '2.2.1'}`;
        const watcherStr = st.watcher?.alive ? t.watcherOn(st.watcher.pid) : t.watcherOff;
        meta.textContent = '';
        const verSpan = document.createElement('span');
        verSpan.textContent = verStr;
        const metaDetailSpan = document.createElement('span');
        metaDetailSpan.className = 'meta-detail';
        metaDetailSpan.textContent = ` · ${watcherStr}`;
        meta.append(verSpan, metaDetailSpan);
        meta.title = `${verStr} · ${watcherStr}`;
        const showBanner = Boolean(st.cdp?.needsCdpRestart);
        document.getElementById('cdp-banner').classList.toggle('show', showBanner);
        if (metaBanner) {
          if (showBanner && st.launcher?.checked && !isMacSigned) {
            const cnt = Number(st.launcher.configuredCount || 0);
            metaBanner.textContent = cnt > 0 ? t.launcherReady(cnt) : t.launcherPending;
            metaBanner.style.display = 'block';
          } else {
            metaBanner.textContent = '';
            metaBanner.style.display = 'none';
          }
        }
        if (relaunchBtn) {
          relaunchBtn.style.display = st.cdp?.canRelaunch === false ? 'none' : '';
        }
      } else {
        document.getElementById('meta-line').textContent = t.loading;
        document.getElementById('status-text').textContent = t.checking;
        if (metaBanner) metaBanner.style.display = 'none';
      }
      renderOverviewNotifyCard();
      renderUpdateCard();
      if (typeof renderConversationInspector === 'function') renderConversationInspector();
      if (typeof renderLiveTasksCard === 'function') renderLiveTasksCard();
      if (typeof renderScriptsCard === 'function') renderScriptsCard();
    }

