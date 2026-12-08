    // Report only first-party, constant chrome. Never read the visible panel or its scrollWidth.
    function measureStudioDockWidth(doc, labels, activity) {
      const template = doc.getElementById('dock-width-skeleton');
      const probe = template.content.firstElementChild.cloneNode(true);
      const copy = {
        brand: labels.brandTitle, upgrade: labels.upgradePill('8.8.8'), status: labels.waitingPort,
        chat: labels.tabChat, tools: labels.tabTools, settings: labels.tabSettings,
        activity: activity.liveTitle, subs: activity.liveSubToggle(88),
        language: labels.items.language[0], compact: labels.items.sidebarCompact[0],
      };
      for (const el of probe.querySelectorAll('[data-metric]')) el.textContent = copy[el.dataset.metric];
      doc.body.appendChild(probe);
      try {
        // DOMRect is already expressed in CSS pixels, not physical pixels.
        return Math.ceil(probe.getBoundingClientRect().width);
      } finally {
        probe.remove();
      }
    }

    function studioDockParentOrigin(win, doc) {
      // ancestorOrigins[0] is supplied by the browser, not by the message. An
      // opaque ancestor is authoritative: never replace it with a guessed URL.
      try {
        const url = new URL(win.location.ancestorOrigins?.[0] ?? doc.referrer);
        if (url.username || url.password) return null;
        if (/^https?:$/.test(url.protocol) && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return url.origin;
        if (url.protocol === 'vscode-file:' && url.host === 'vscode-app') return 'vscode-file://vscode-app';
      } catch {}
      return null;
    }

    function installStudioDockWidthBridge(win, doc, measure) {
      const parent = win.parent;
      const origin = studioDockParentOrigin(win, doc);
      if (!parent || parent === win || !origin) return;
      let requestId = 0, lastWidth = 0, timer = null;
      let observer, resolution, layoutKey;

      function schedule() {
        if (!requestId) return;
        clearTimeout(timer);
        timer = setTimeout(() => {
          timer = null;
          try {
            const width = measure();
            if (!Number.isFinite(width) || width <= 0 || width === lastWidth) return;
            parent.postMessage({ type: 'ag-cs:dock-min-width', requestId, minWidth: width }, origin);
            lastWidth = width;
          } catch {
            // A detaching/restricted frame has no usable metric. Keep the host fallback.
          }
        }, 80);
      }
      function watchResolution() {
        resolution?.removeEventListener('change', watchResolution);
        resolution = win.matchMedia?.(`(resolution: ${win.devicePixelRatio || 1}dppx)`);
        resolution?.addEventListener('change', watchResolution);
        schedule();
      }
      function checkLayout() {
        const root = doc.documentElement;
        const key = [root.lang, root.hasAttribute('data-sidebar-compact')].join(':');
        if (key !== layoutKey) { layoutKey = key; schedule(); }
      }
      function stop() {
        requestId = 0;
        clearTimeout(timer);
        timer = null;
        observer?.disconnect();
        observer = null;
        resolution?.removeEventListener('change', watchResolution);
        resolution = null;
        doc.fonts?.removeEventListener('loadingdone', schedule);
        doc.fonts?.removeEventListener('loadingerror', schedule);
        win.visualViewport?.removeEventListener('resize', schedule);
        win.removeEventListener('resize', schedule);
      }
      function receive(ev) {
        if (ev.source !== parent || ev.origin !== origin) return;
        const msg = ev.data;
        if (!msg || typeof msg !== 'object' || Array.isArray(msg) || Object.keys(msg).length !== 2 ||
            !Object.hasOwn(msg, 'type') || !Object.hasOwn(msg, 'requestId') ||
            !Number.isSafeInteger(msg.requestId) || msg.requestId <= 0) return;
        if (msg.type === 'ag-cs:release-dock-min-width') {
          if (msg.requestId === requestId) stop();
          return;
        }
        if (msg.type !== 'ag-cs:request-dock-min-width') return;
        if (!requestId) {
          // Language and density are the only DOM inputs. Never watch panel content.
          if (win.MutationObserver) {
            observer = new win.MutationObserver(checkLayout);
            observer.observe(doc.documentElement, { attributes: true, attributeFilter: ['lang', 'data-sidebar-compact'] });
          }
          win.addEventListener('resize', schedule);
          win.visualViewport?.addEventListener('resize', schedule);
          doc.fonts?.addEventListener('loadingdone', schedule);
          doc.fonts?.addEventListener('loadingerror', schedule);
          doc.fonts?.ready.then(schedule);
          checkLayout();
          watchResolution();
        }
        requestId = msg.requestId;
        lastWidth = 0; // Even an unchanged size must be replayed after host rebind.
        schedule();
      }
      function dispose() {
        stop();
        win.removeEventListener('message', receive);
        win.removeEventListener('pagehide', dispose);
      }
      win.addEventListener('message', receive);
      win.addEventListener('pagehide', dispose);
    }

    installStudioDockWidthBridge(window, document, () =>
      measureStudioDockWidth(document, getT(), getOverviewExtrasCopy(currentConfig?.language)));
