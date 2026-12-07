    function getAiTrModelNote(modelId, lang = currentConfig.language || 'zh-CN') {
      const table = {
        'gemma-4-26b-a4b-it': {
          'zh-CN': '约1.4万次/天 · 极速均衡',
          'zh-TW': '約1.4萬次/天 · 極速均衡',
          yue: '約1.4萬次/天 · 極速均衡',
          en: '~14.4K/day · Fast & Balanced',
          ja: '約1.4万回/日 · 高速バランス',
        },
        'gemma-4-31b-it': {
          'zh-CN': '约1.4万次/天 · 精翻高质',
          'zh-TW': '約1.4萬次/天 · 精翻高質',
          yue: '約1.4萬次/天 · 精翻高質',
          en: '~14.4K/day · High Quality',
          ja: '約1.4万回/日 · 高精度',
        },
        'gemini-3.5-flash-lite': {
          'zh-CN': '约500次/天 · 长文稳健',
          'zh-TW': '約500次/天 · 長文穩健',
          yue: '約500次/天 · 長文穩健',
          en: '~500/day · Long-Text Solid',
          ja: '約500回/日 · 長文安定',
        },
        'gemini-3.1-flash-lite': {
          'zh-CN': '约500次/天 · 轻量备选',
          'zh-TW': '約500次/天 · 輕量備選',
          yue: '約500次/天 · 輕量備選',
          en: '~500/day · Lightweight',
          ja: '約500回/日 · 軽量予備',
        },
      };
      const entry = table[String(modelId || '').trim()];
      if (!entry) return '';
      return entry[lang] || entry['zh-CN'] || '';
    }

    const aiTrState = {
      loaded: false,
      loading: false,
      open: false,
      saving: false,
      testing: false,
      dirty: false,
      keyRevealed: false,
      apiKeyInput: '',
      config: {
        hasKey: false,
        keyMasked: '',
        hasEnvKey: false,
        model: 'gemma-4-26b-a4b-it',
        fallbackModel: 'gemma-4-31b-it',
        longTextModel: 'gemini-3.5-flash-lite',
        customPrompt: '',
        autoTranslateThoughts: false,
      },
      models: AI_TR_DEFAULT_MODELS.slice(),
      testResult: null,
    };

    function getAiTrCopy(lang = currentConfig.language || 'zh-CN') {
      if (lang === 'en') {
        return {
          title: 'AI Studio Engine',
          sub: 'Optional key for higher-quality translation; uses Google Translate when unset',
          pillKey: 'Key Saved',
          pillEnv: 'Env Key',
          pillFallback: 'Google Translate',
          keyLabel: 'API Key',
          keyHint: 'Local only',
          keyEnvHint: 'Using env key',
          keyPlaceholderNew: 'AIzaSy...',
          keyPlaceholderSaved: 'Enter new key to replace',
          primaryModel: 'Primary Model',
          fallbackModel: 'Fallback Model',
          fallbackNone: 'None (Google Translate)',
          longTextModel: 'Long-Text Model',
          longTextHint: 'Changelogs',
          chainLabel: 'Fallback: ',
          chainGoogle: 'Google Translate',
          customPromptLabel: 'Style Prompt',
          customPromptHint: 'Optional',
          customPromptPlaceholder: 'e.g. Concise dev tone; keep library names in English',
          presetsLabel: 'Presets:',
          presets: [
            ['Frontend / UI', 'Use concise frontend and UI engineering phrasing; keep DOM, CSS, SVG, component names, and code identifiers intact; render visual hierarchy, spacing, motion, and interaction details naturally.'],
            ['Academic', 'Formal academic style; preserve standard domain terminology and equations accurately.'],
            ['Casual', 'Plain, conversational phrasing; avoid stiff literal translation.'],
          ],
          btnTest: 'Test',
          btnTesting: 'Testing...',
          btnSave: 'Save',
          btnSaving: 'Saving...',
          btnClearKey: 'Clear Key',
          savedToast: 'AI Studio settings saved',
          clearedToast: 'API key cleared',
          saveErr: (msg) => `Save failed: ${msg}`,
          testErr: (msg) => `Test failed: ${msg}`,
          samplePrefix: 'Sample: ',
          outputPrefix: 'Output: ',
        };
      }
      if (lang === 'ja') {
        return {
          title: 'AI Studio 精翻エンジン',
          sub: '未設定時は Google 翻訳を自動で使用します',
          pillKey: 'Key 設定済',
          pillEnv: '環境変数',
          pillFallback: 'Google 翻訳',
          keyLabel: 'API Key',
          keyHint: 'ローカル保存',
          keyEnvHint: '環境変数を使用中',
          keyPlaceholderNew: 'AIzaSy...',
          keyPlaceholderSaved: '新しい Key を入力して更新',
          primaryModel: '主力モデル',
          fallbackModel: '代替モデル',
          fallbackNone: 'なし（Google 翻訳へ）',
          longTextModel: '長文モデル',
          longTextHint: '更新履歴向け',
          chainLabel: 'フォールバック：',
          chainGoogle: 'Google 翻訳',
          customPromptLabel: '翻訳スタイル',
          customPromptHint: '任意',
          customPromptPlaceholder: '例：簡潔な開発者向け表現、専門用語は英語のまま',
          presetsLabel: '例：',
          presets: [
            ['フロント・UI', '簡潔で自然なフロントエンド・UI開発向け表現にし、DOM・CSS・SVG・コンポーネント名やコード識別子は英語のまま残し、視覚階層・余白・インタラクションの手触りを自然に訳す。'],
            ['学術・論文', '正確で落ち着いた学術調で訳し、専門用語の訳語を統一する。'],
            ['やさしい口調', '硬い直訳を避け、わかりやすく自然な話し言葉寄りで訳す。'],
          ],
          btnTest: '接続テスト',
          btnTesting: 'テスト中...',
          btnSave: '保存',
          btnSaving: '保存中...',
          btnClearKey: 'Key 削除',
          savedToast: 'AI Studio 設定を保存しました',
          clearedToast: 'API Key を削除しました',
          saveErr: (msg) => `保存失敗: ${msg}`,
          testErr: (msg) => `テスト失敗: ${msg}`,
          samplePrefix: '原文: ',
          outputPrefix: '訳文: ',
        };
      }
      if (lang === 'zh-TW' || lang === 'yue') {
        return {
          title: 'AI Studio 精翻引擎',
          sub: '未配置時自動使用 Google 翻譯',
          pillKey: '已配置 Key',
          pillEnv: '環境變數',
          pillFallback: 'Google 翻譯',
          keyLabel: 'API Key',
          keyHint: '僅存本機',
          keyEnvHint: '已使用環境變數',
          keyPlaceholderNew: 'AIzaSy...',
          keyPlaceholderSaved: '輸入新 Key 以替換',
          primaryModel: '主力模型',
          fallbackModel: '備選模型',
          fallbackNone: '不設 AI 備選',
          longTextModel: '長文模型',
          longTextHint: '更新日誌',
          chainLabel: '回退順序：',
          chainGoogle: 'Google 翻譯',
          customPromptLabel: '風格提示',
          customPromptHint: '可選',
          customPromptPlaceholder: '例：簡潔研發口語，保留常見英文技術詞',
          presetsLabel: '示例：',
          presets: [
            ['前端 / UI', '採用簡潔自然的前端與 UI 開發中文表達；DOM、CSS、SVG、元件名、程式碼識別符與常見技術術語保留英文；將視覺層級、留白、互動動效與排版手感譯得貼切地道，避免生硬直譯。'],
            ['學術科研', '保持嚴謹準確的學術論文風格，專有名詞首次出現可附英文原詞。'],
            ['輕鬆口語', '用直白好懂的日常口語意譯，避免書面腔和生硬直譯。'],
          ],
          btnTest: '測試連接',
          btnTesting: '測試中...',
          btnSave: '儲存',
          btnSaving: '儲存中...',
          btnClearKey: '清除 Key',
          savedToast: 'AI Studio 設定已儲存',
          clearedToast: '已清除 API Key',
          saveErr: (msg) => `儲存失敗：${msg}`,
          testErr: (msg) => `測試失敗：${msg}`,
          samplePrefix: '範例：',
          outputPrefix: '譯文：',
        };
      }
      return {
        title: 'AI Studio 精翻引擎',
        sub: '未配置时自动使用 Google 翻译',
        pillKey: '已配置 Key',
        pillEnv: '环境变量',
        pillFallback: 'Google 翻译',
        keyLabel: 'API Key',
        keyHint: '仅存本机',
        keyEnvHint: '已使用环境变量',
        keyPlaceholderNew: 'AIzaSy...',
        keyPlaceholderSaved: '输入新 Key 以替换',
        primaryModel: '主力模型',
        fallbackModel: '备选模型',
        fallbackNone: '不设 AI 备选',
        longTextModel: '长文模型',
        longTextHint: '更新日志',
        chainLabel: '回退顺序：',
        chainGoogle: 'Google 翻译',
        customPromptLabel: '风格提示',
        customPromptHint: '可选',
        customPromptPlaceholder: '例：简洁研发口语，保留常见英文技术词',
        presetsLabel: '示例：',
        presets: [
          ['前端 / UI', '采用简洁自然的前端与 UI 开发中文表达；DOM、CSS、SVG、组件名、代码标识符与常见技术术语保留英文；将视觉层级、留白、交互动效与排版手感译得贴切地道，避免生硬直译。'],
          ['学术科研', '保持严谨准确的学术论文风格，专业术语译法统一，必要时保留英文原词。'],
          ['轻松口语', '用直白好懂的日常口语意译，避免生硬的翻译腔和冗余表述。'],
        ],
        btnTest: '测试连接',
        btnTesting: '测试中...',
        btnSave: '保存',
        btnSaving: '保存中...',
        btnClearKey: '清除 Key',
        savedToast: 'AI Studio 设置已保存',
        clearedToast: '已清除 API Key',
        saveErr: (msg) => `保存失败：${msg}`,
        testErr: (msg) => `测试失败：${msg}`,
        samplePrefix: '示例：',
        outputPrefix: '译文：',
      };
    }

    function normalizeAiTrModels(rawModels) {
      const seen = new Set();
      const out = [];
      const addItem = (item) => {
        const id = typeof item === 'string' ? item : String(item?.id || '').trim();
        if (!id || seen.has(id)) return;
        seen.add(id);
        const label = typeof item === 'object' && item?.label ? String(item.label) : id;
        out.push({ id, label });
      };
      if (Array.isArray(rawModels)) rawModels.forEach(addItem);
      AI_TR_DEFAULT_MODELS.forEach(addItem);
      return out;
    }

    function buildAiTranslateClearKeyRow() {
      const copy = getAiTrCopy();
      const keyRow = document.createElement('div');
      keyRow.className = 'row is-attached-sub';
      keyRow.setAttribute('data-row-key', 'aiTranslateClearKey');
      const keyLbl = document.createElement('div');
      keyLbl.className = 'row-label';
      const keyName = document.createElement('div');
      keyName.className = 'row-name';
      keyName.textContent = copy.keyLabel;
      const keyDesc = document.createElement('div');
      keyDesc.className = 'row-desc';
      keyDesc.textContent = aiTrState.config?.keyMasked || copy.statusReady;
      keyLbl.append(keyName, keyDesc);
      const clearBtn = document.createElement('button');
      clearBtn.type = 'button';
      clearBtn.className = 'ai-tr-btn danger';
      clearBtn.disabled = aiTrState.saving || aiTrState.testing;
      clearBtn.textContent = copy.btnClearKey;
      clearBtn.addEventListener('click', () => void saveAiTranslateConfig({ clearKey: true }));
      keyRow.append(keyLbl, clearBtn);
      return keyRow;
    }

    function hasClearableAiTrKey() {
      return Boolean(aiTrState.config?.hasKey && !aiTrState.config?.hasEnvKey);
    }

    function refreshAiTranslateCardInPlace() {
      const existing = document.querySelector('#sections .ai-tr-card');
      if (existing && existing.parentElement) {
        const nextCard = buildAiTranslateCard();
        existing.parentElement.replaceChild(nextCard, existing);
        return;
      }
      const thoughtBody = document.querySelector('#sections .section[data-group-id="thought"] .section-body');
      if (!thoughtBody) return;
      const existingClearRow = thoughtBody.querySelector('[data-row-key="aiTranslateClearKey"]');
      if (currentConfig?.thoughtTranslate === false && hasClearableAiTrKey()) {
        const nextRow = buildAiTranslateClearKeyRow();
        if (existingClearRow && existingClearRow.parentElement) {
          existingClearRow.parentElement.replaceChild(nextRow, existingClearRow);
        } else {
          thoughtBody.appendChild(nextRow);
        }
      } else if (existingClearRow && existingClearRow.parentElement) {
        existingClearRow.parentElement.removeChild(existingClearRow);
      }
    }

    async function loadAiTranslateConfig({ silent = true } = {}) {
      if (aiTrState.loading) return;
      aiTrState.loading = true;
      try {
        const res = await apiFetch('/api/ai-translate/read', { body: '{}' });
        const data = await res.json();
        if (data && data.config) {
          aiTrState.config = {
            ...aiTrState.config,
            ...data.config,
          };
        }
        if (Array.isArray(data?.models) && data.models.length) {
          aiTrState.models = normalizeAiTrModels(data.models);
        }
        aiTrState.loaded = true;
        refreshAiTranslateCardInPlace();
      } catch (err) {
        if (!silent) showToast(getAiTrCopy().saveErr(err.message));
      } finally {
        aiTrState.loading = false;
      }
    }

    async function saveAiTranslateConfig({ clearKey = false } = {}) {
      if (aiTrState.saving) return;
      const copy = getAiTrCopy();
      aiTrState.saving = true;
      refreshAiTranslateCardInPlace();
      try {
        const payload = {
          apiKey: clearKey ? '' : aiTrState.apiKeyInput.trim(),
          clearKey: Boolean(clearKey),
          model: aiTrState.config.model || 'gemma-4-26b-a4b-it',
          fallbackModel: typeof aiTrState.config.fallbackModel === 'string' ? aiTrState.config.fallbackModel : '',
          longTextModel: aiTrState.config.longTextModel || 'gemini-3.5-flash-lite',
          customPrompt: typeof aiTrState.config.customPrompt === 'string' ? aiTrState.config.customPrompt : '',
          autoTranslateThoughts: Boolean(aiTrState.config.autoTranslateThoughts),
        };
        const res = await apiFetch('/api/ai-translate/save', { body: JSON.stringify(payload) });
        const data = await res.json();
        if (!data || data.ok === false) {
          throw new Error(data?.error || 'save_failed');
        }
        if (data.config) {
          aiTrState.config = { ...aiTrState.config, ...data.config };
        }
        aiTrState.apiKeyInput = '';
        aiTrState.dirty = false;
        aiTrState.loaded = true;
        showToast(clearKey ? copy.clearedToast : copy.savedToast);
      } catch (err) {
        showToast(copy.saveErr(err.message || 'unknown'));
      } finally {
        aiTrState.saving = false;
        refreshAiTranslateCardInPlace();
      }
    }

    async function testAiTranslateConfig() {
      if (aiTrState.testing) return;
      const copy = getAiTrCopy();
      aiTrState.testing = true;
      aiTrState.testResult = null;
      refreshAiTranslateCardInPlace();
      try {
        const payload = {
          apiKey: aiTrState.apiKeyInput.trim(),
          model: aiTrState.config.model || 'gemma-4-26b-a4b-it',
          fallbackModel: typeof aiTrState.config.fallbackModel === 'string' ? aiTrState.config.fallbackModel : '',
          customPrompt: typeof aiTrState.config.customPrompt === 'string' ? aiTrState.config.customPrompt : '',
        };
        const res = await apiFetch('/api/ai-translate/test', { body: JSON.stringify(payload) });
        const data = await res.json();
        if (!data || data.ok === false) {
          aiTrState.testResult = {
            ok: false,
            error: String(data?.error || 'test_failed'),
          };
        } else {
          aiTrState.testResult = {
            ok: true,
            provider: String(data.provider || 'ai-studio'),
            modelUsed: String(data.modelUsed || data.model || payload.model),
            latencyMs: Number(data.latencyMs || 0),
            sampleText: String(data.sampleOriginal || data.sampleText || data.sourceText || ''),
            translatedText: String(data.sampleTranslated || data.translatedText || ''),
            fallbackReason: String(data.fallbackReason || ''),
          };
        }
      } catch (err) {
        aiTrState.testResult = {
          ok: false,
          error: String(err?.message || 'network_error'),
        };
      } finally {
        aiTrState.testing = false;
        refreshAiTranslateCardInPlace();
      }
    }

    function buildAiTranslateCard() {
      const copy = getAiTrCopy();
      const card = document.createElement('div');
      card.className = 'ai-tr-card';

      const head = document.createElement('div');
      head.className = 'ai-tr-head';

      const headTop = document.createElement('div');
      headTop.className = 'ai-tr-head-top';

      const title = document.createElement('div');
      title.className = 'ai-tr-title';
      title.textContent = copy.title;

      const headRight = document.createElement('div');
      headRight.className = 'ai-tr-head-right';
      const pill = document.createElement('span');
      pill.className = 'ai-tr-status-pill';
      if (aiTrState.config.hasKey) {
        pill.classList.add('is-ready');
        pill.textContent = copy.pillKey;
      } else if (aiTrState.config.hasEnvKey) {
        pill.classList.add('is-ready');
        pill.textContent = copy.pillEnv;
      } else {
        pill.textContent = copy.pillFallback;
      }
      headRight.appendChild(pill);
      headTop.append(title, headRight);

      const sub = document.createElement('div');
      sub.className = 'ai-tr-sub';
      sub.textContent = copy.sub;

      head.append(headTop, sub);

      const body = document.createElement('div');
      body.className = 'ai-tr-body';

      // API Key input with inline masked status & eye toggle
      const keyField = document.createElement('div');
      keyField.className = 'ai-tr-field';
      const keyHead = document.createElement('div');
      keyHead.className = 'ai-tr-field-head';
      const keyLbl = document.createElement('label');
      keyLbl.className = 'ai-tr-field-label';
      keyLbl.setAttribute('for', 'ai-tr-api-key');
      keyLbl.textContent = copy.keyLabel;
      const keyHint = document.createElement('span');
      keyHint.className = 'ai-tr-field-hint' + (aiTrState.config.hasKey ? ' is-mono' : '');
      keyHint.textContent = aiTrState.config.hasKey
        ? (aiTrState.config.keyMasked || '****')
        : aiTrState.config.hasEnvKey
        ? copy.keyEnvHint
        : copy.keyHint;
      keyHead.append(keyLbl, keyHint);

      const inputWrap = document.createElement('div');
      inputWrap.className = 'notify-input-wrap has-eye';
      const inp = document.createElement('input');
      inp.id = 'ai-tr-api-key';
      inp.className = 'notify-input';
      inp.type = aiTrState.keyRevealed ? 'text' : 'password';
      inp.autocomplete = 'off';
      inp.spellcheck = false;
      inp.placeholder = aiTrState.config.hasKey ? copy.keyPlaceholderSaved : copy.keyPlaceholderNew;
      inp.value = aiTrState.apiKeyInput;
      inp.addEventListener('input', () => {
        aiTrState.apiKeyInput = inp.value;
        aiTrState.dirty = true;
      });
      inp.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') {
          ev.preventDefault();
          void saveAiTranslateConfig({ clearKey: false });
        }
      });

      const eye = document.createElement('button');
      eye.type = 'button';
      eye.className = 'notify-eye-btn';
      eye.title = 'Show / Hide';
      const syncEye = () => {
        eye.innerHTML = aiTrState.keyRevealed
          ? '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><line x1="2" x2="22" y1="2" y2="22"/></svg>'
          : '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>';
      };
      syncEye();
      eye.addEventListener('click', () => {
        aiTrState.keyRevealed = !aiTrState.keyRevealed;
        inp.type = aiTrState.keyRevealed ? 'text' : 'password';
        syncEye();
      });
      inputWrap.append(inp, eye);
      keyField.append(keyHead, inputWrap);
      body.appendChild(keyField);

      // Model selectors (clean single-column stack)
      const modelGrid = document.createElement('div');
      modelGrid.className = 'ai-tr-model-grid';

      const closeAllAiPickers = (exceptEl = null) => {
        document.querySelectorAll('.ai-tr-picker.is-open').forEach((el) => {
          if (el === exceptEl) return;
          el.classList.remove('is-open');
          const tr = el.querySelector('.ai-tr-picker-trigger');
          if (tr) tr.setAttribute('aria-expanded', 'false');
        });
      };

      const buildModelField = (id, labelText, currentVal, onChange, { allowEmpty = false, emptyLabel = '' } = {}) => {
        let selectedVal = String(currentVal || '');
        const f = document.createElement('div');
        f.className = 'ai-tr-field';
        const fh = document.createElement('div');
        fh.className = 'ai-tr-field-head';
        const l = document.createElement('label');
        l.className = 'ai-tr-field-label';
        l.setAttribute('for', id);
        l.textContent = labelText;
        const h = document.createElement('span');
        h.className = 'ai-tr-field-hint';
        const syncHint = (val) => {
          const note = getAiTrModelNote(val);
          h.textContent = note;
          h.style.display = note ? '' : 'none';
        };
        syncHint(selectedVal);
        fh.append(l, h);

        const list = normalizeAiTrModels(aiTrState.models);
        if (selectedVal && !list.some((m) => m.id === selectedVal)) {
          list.unshift({ id: selectedVal, label: selectedVal });
        }
        const entries = [];
        if (allowEmpty) {
          entries.push({ id: '', label: emptyLabel || copy.fallbackNone, note: '' });
        }
        for (const m of list) {
          entries.push({ id: m.id, label: m.label, note: getAiTrModelNote(m.id) });
        }

        const picker = document.createElement('div');
        picker.className = 'ai-tr-picker';

        const trigger = document.createElement('button');
        trigger.type = 'button';
        trigger.id = id;
        trigger.className = 'ai-tr-picker-trigger';
        trigger.setAttribute('aria-haspopup', 'listbox');
        trigger.setAttribute('aria-expanded', 'false');
        const valSpan = document.createElement('span');
        valSpan.className = 'ai-tr-picker-val';
        const chev = document.createElement('span');
        chev.className = 'ai-tr-picker-chev';
        chev.setAttribute('aria-hidden', 'true');
        chev.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>';
        trigger.append(valSpan, chev);

        const menu = document.createElement('div');
        menu.className = 'ai-tr-picker-menu';
        menu.setAttribute('role', 'listbox');

        const renderOptions = () => {
          const curEntry = entries.find((e) => e.id === selectedVal) || entries[0];
          valSpan.textContent = curEntry ? curEntry.label : selectedVal;
          menu.innerHTML = '';
          for (const e of entries) {
            const isSel = e.id === selectedVal;
            const optBtn = document.createElement('button');
            optBtn.type = 'button';
            optBtn.className = 'ai-tr-picker-opt' + (isSel ? ' is-selected' : '');
            optBtn.setAttribute('role', 'option');
            optBtn.setAttribute('aria-selected', String(isSel));
            const main = document.createElement('span');
            main.className = 'ai-tr-picker-opt-main';
            const nameEl = document.createElement('span');
            nameEl.className = 'ai-tr-picker-opt-name';
            nameEl.textContent = e.label;
            main.appendChild(nameEl);
            if (e.note) {
              const metaEl = document.createElement('span');
              metaEl.className = 'ai-tr-picker-opt-meta';
              metaEl.textContent = e.note;
              main.appendChild(metaEl);
            }
            optBtn.appendChild(main);
            if (isSel) {
              const chk = document.createElement('span');
              chk.className = 'ai-tr-picker-check';
              chk.setAttribute('aria-hidden', 'true');
              chk.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>';
              optBtn.appendChild(chk);
            }
            optBtn.addEventListener('click', (ev) => {
              ev.stopPropagation();
              selectedVal = e.id;
              picker.classList.remove('is-open');
              trigger.setAttribute('aria-expanded', 'false');
              onChange(selectedVal);
              syncHint(selectedVal);
              renderOptions();
              aiTrState.dirty = true;
              updateChainPreview();
            });
            menu.appendChild(optBtn);
          }
        };
        renderOptions();

        trigger.addEventListener('click', (ev) => {
          ev.stopPropagation();
          const willOpen = !picker.classList.contains('is-open');
          closeAllAiPickers(picker);
          picker.classList.toggle('is-open', willOpen);
          trigger.setAttribute('aria-expanded', String(willOpen));
        });

        picker.append(trigger, menu);
        f.append(fh, picker);
        return f;
      };

      const chainBox = document.createElement('div');
      chainBox.className = 'ai-tr-chain-note';

      const getModelDisplayLabel = (modelId) => {
        const hit = normalizeAiTrModels(aiTrState.models).find((m) => m.id === modelId);
        return hit ? hit.label : modelId;
      };

      const updateChainPreview = () => {
        const primary = aiTrState.config.model || 'gemma-4-26b-a4b-it';
        const fb = typeof aiTrState.config.fallbackModel === 'string' ? aiTrState.config.fallbackModel.trim() : '';
        const steps = [getModelDisplayLabel(primary)];
        if (fb && fb !== primary) steps.push(getModelDisplayLabel(fb));
        steps.push(copy.chainGoogle);
        chainBox.textContent = copy.chainLabel + steps.join(' → ');
      };

      modelGrid.append(
        buildModelField('ai-tr-model-primary', copy.primaryModel, aiTrState.config.model, (val) => {
          aiTrState.config.model = val;
        }),
        buildModelField(
          'ai-tr-model-fallback',
          copy.fallbackModel,
          typeof aiTrState.config.fallbackModel === 'string' ? aiTrState.config.fallbackModel : '',
          (val) => {
            aiTrState.config.fallbackModel = val;
          },
          { allowEmpty: true, emptyLabel: copy.fallbackNone }
        )
      );
      updateChainPreview();
      body.append(modelGrid, chainBox);

      // Optional custom translation style prompt
      const promptField = document.createElement('div');
      promptField.className = 'ai-tr-field';
      const promptHead = document.createElement('div');
      promptHead.className = 'ai-tr-field-head';
      const promptLbl = document.createElement('label');
      promptLbl.className = 'ai-tr-field-label';
      promptLbl.setAttribute('for', 'ai-tr-custom-prompt');
      promptLbl.textContent = copy.customPromptLabel;
      const promptHint = document.createElement('span');
      promptHint.className = 'ai-tr-field-hint';
      promptHint.textContent = copy.customPromptHint;
      promptHead.append(promptLbl, promptHint);

      const promptArea = document.createElement('textarea');
      promptArea.id = 'ai-tr-custom-prompt';
      promptArea.className = 'ai-tr-prompt-input';
      promptArea.maxLength = 500;
      promptArea.placeholder = copy.customPromptPlaceholder;
      promptArea.value = typeof aiTrState.config.customPrompt === 'string' ? aiTrState.config.customPrompt : '';
      promptArea.addEventListener('input', () => {
        aiTrState.config.customPrompt = promptArea.value;
        aiTrState.dirty = true;
      });

      const presetsRow = document.createElement('div');
      presetsRow.className = 'ai-tr-presets';
      const presetsLbl = document.createElement('span');
      presetsLbl.className = 'ai-tr-presets-label';
      presetsLbl.textContent = copy.presetsLabel;
      presetsRow.appendChild(presetsLbl);
      (copy.presets || []).forEach(([pName, pText]) => {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'ai-tr-preset-chip';
        chip.textContent = pName;
        chip.title = pText;
        chip.addEventListener('click', () => {
          aiTrState.config.customPrompt = pText;
          promptArea.value = pText;
          aiTrState.dirty = true;
          promptArea.focus();
        });
        presetsRow.appendChild(chip);
      });
      promptField.append(promptHead, promptArea, presetsRow);
      body.appendChild(promptField);

      // Action buttons
      const actions = document.createElement('div');
      actions.className = 'ai-tr-actions';

      const testBtn = document.createElement('button');
      testBtn.type = 'button';
      testBtn.className = 'ai-tr-btn';
      testBtn.disabled = aiTrState.testing || aiTrState.saving;
      testBtn.textContent = aiTrState.testing ? copy.btnTesting : copy.btnTest;
      testBtn.addEventListener('click', () => void testAiTranslateConfig());

      const saveBtn = document.createElement('button');
      saveBtn.type = 'button';
      saveBtn.className = 'ai-tr-btn primary';
      saveBtn.disabled = aiTrState.saving || aiTrState.testing;
      saveBtn.textContent = aiTrState.saving ? copy.btnSaving : copy.btnSave;
      saveBtn.addEventListener('click', () => void saveAiTranslateConfig({ clearKey: false }));

      actions.append(saveBtn, testBtn);

      if (hasClearableAiTrKey()) {
        const clearBtn = document.createElement('button');
        clearBtn.type = 'button';
        clearBtn.className = 'ai-tr-btn danger';
        clearBtn.disabled = aiTrState.saving || aiTrState.testing;
        clearBtn.textContent = copy.btnClearKey;
        clearBtn.addEventListener('click', () => void saveAiTranslateConfig({ clearKey: true }));
        actions.appendChild(clearBtn);
      }
      body.appendChild(actions);

      // Test result box
      if (aiTrState.testResult) {
        const resBox = document.createElement('div');
        resBox.className = 'ai-tr-test-res ' + (aiTrState.testResult.ok ? 'is-ok' : 'is-err');
        if (aiTrState.testResult.ok) {
          const meta = document.createElement('div');
          meta.className = 'ai-tr-test-meta';
          const parts = [aiTrState.testResult.provider, aiTrState.testResult.modelUsed];
          if (aiTrState.testResult.latencyMs > 0) parts.push(`${aiTrState.testResult.latencyMs}ms`);
          if (aiTrState.testResult.fallbackReason) parts.push(`fallback: ${aiTrState.testResult.fallbackReason}`);
          meta.textContent = parts.filter(Boolean).join(' · ');
          resBox.appendChild(meta);
          if (aiTrState.testResult.sampleText) {
            const sample = document.createElement('div');
            sample.className = 'ai-tr-test-sample';
            sample.textContent = `${copy.samplePrefix}${aiTrState.testResult.sampleText}`;
            resBox.appendChild(sample);
          }
          if (aiTrState.testResult.translatedText) {
            const out = document.createElement('div');
            out.className = 'ai-tr-test-out';
            out.textContent = `${copy.outputPrefix}${aiTrState.testResult.translatedText}`;
            resBox.appendChild(out);
          }
        } else {
          resBox.textContent = copy.testErr(aiTrState.testResult.error || 'unknown');
        }
        body.appendChild(resBox);
      }

      card.append(head, body);
      return card;
    }

