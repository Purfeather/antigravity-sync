    const HUD_CHILD_KEYS = new Set([
      'inlineStats',
      'ringMode',
      'nativeContextRing',
      'turnBadges',
      'hudTopBar',
      'hudTopBarMode',
      'hudTopBarQuota',
      'hudBottomBar',
      'hudRimProgress',
    ]);

    const SUB_ROW_KEYS = new Set();

    const COMPACT_PRESET_COPY = {
      'zh-CN': {
        clean: '丢弃冗长的工具调用输入输出、完整日志、已完成任务的试错过程，以及已处理完的图片/视频等大体积附件细节（仅留结论；若属当前未完任务，先提炼关键视觉与内容要点）；保留核心业务逻辑与架构框架、已敲定方案及用户偏好/否决项、关键约束，以及进行中任务的完整上下文与待办计划。',
        dev: '丢弃冗长的工具输入输出、大段源码原文、完整 diff 与命令/测试日志、已完成任务的试错过程，以及已处理完的截图/视频细节（仅留结论；若属当前未完任务，先提炼关键视觉问题与定位）；完整保留核心业务与技术架构、关键文件路径与接口/符号契约、当前分支及未提交改动与验证状态、报错根因、已踩过的坑与硬约束/否决项、进行中任务的实现细节及剩余待办。',
        continue: '丢弃冗长的工具输入输出与日志、已完成任务的试错过程，以及已处理完的图片/视频等大附件细节（仅留结论；若属当前未完任务，先提炼关键要点）；完整保留核心架构、硬约束与用户偏好/否决项，以及被打断任务的完整断点现场（已完成与进行中进度、关键文件路径、未提交改动、未决报错与下一步动作）和剩余待办。压缩完成后无需复述确认，直接衔接断点继续执行未完成的工作（除非存在必须由用户拍板的阻塞项）。',
        placeholder: '输入你希望点击 /compact 后自动填入的压缩要求…',
        hint: '直接修改上方文字并点保存，会自动切为「自定义文案」',
        saveBtn: '保存文案',
      },
      'zh-TW': {
        clean: '略過冗長的工具呼叫輸入輸出、完整日誌、已完成任務的試錯過程，以及已處理完的圖片/影片等大體積附件細節（僅留結論；若屬目前未完任務，先提煉關鍵視覺與內容要點）；保留核心業務邏輯與架構框架、已敲定方案及使用者偏好/否決項、關鍵約束，以及進行中任務的完整上下文與待辦計畫。',
        dev: '略過冗長的工具輸入輸出、大段原始碼全文、完整 diff 與指令/測試日誌、已完成任務的試錯過程，以及已處理完的截圖/影片細節（僅留結論；若屬目前未完任務，先提煉關鍵視覺問題與定位）；完整保留核心業務與技術架構、關鍵檔案路徑與介面/符號契約、目前分支及未提交改動與驗證狀態、報錯根因、已踩過的坑與硬約束/否決項、進行中任務的實作細節及剩餘待辦。',
        continue: '略過冗長的工具輸入輸出與日誌、已完成任務的試錯過程，以及已處理完的圖片/影片等大附件細節（僅留結論；若屬目前未完任務，先提煉關鍵要點）；完整保留核心架構、硬約束與使用者偏好/否決項，以及被打斷任務的完整斷點現場（已完成與進行中進度、關鍵檔案路徑、未提交改動、未決報錯與下一步動作）與剩餘待辦。壓縮完成後無需複述確認，直接銜接斷點繼續執行未完成的工作（除非存在必須由使用者拍板的阻塞項）。',
        placeholder: '輸入點擊 /compact 後希望自動填入的壓縮要求…',
        hint: '直接修改上方文字並點儲存，會自動切為「自訂文案」',
        saveBtn: '儲存文案',
      },
      yue: {
        clean: '丟走冗長嘅工具呼叫輸入輸出、完整日誌、已完成任務嘅試錯過程，同埋已處理完嘅圖片/影片等大體積附件細節（只留結論；如果屬於而家未完任務，先提煉關鍵視覺同內容要點）；保留核心業務邏輯同架構框架、已拍板方案同用戶偏好/否決項、關鍵約束，同埋進行中任務嘅完整上下文同待辦計畫。',
        dev: '丟走冗長嘅工具輸入輸出、大段源碼原文、完整 diff 同指令/測試日誌、已完成任務嘅試錯過程，同埋已處理完嘅截圖/影片細節（只留結論；如果屬於而家未完任務，先提煉關鍵視覺問題同定位）；完整保留核心業務同技術架構、關鍵檔案路徑同介面/符號契約、目前分支同未提交改動與驗證狀態、報錯根因、踩過嘅坑同硬約束/否決項、進行中任務嘅實作細節同剩餘待辦。',
        continue: '丟走冗長嘅工具輸入輸出同日誌、已完成任務嘅試錯過程，同埋已處理完嘅圖片/影片等大附件細節（只留結論；如果屬於而家未完任務，先提煉關鍵要點）；完整保留核心架構、硬約束同用戶偏好/否決項，同埋被打斷任務嘅完整斷點現場（已完成同進行中進度、關鍵檔案路徑、未提交改動、未決報錯同下一步動作）同剩餘待辦。壓縮完成後唔使重複確認，直接駁返斷點繼續做未完成嘅工作（除非有一定要由用戶拍板嘅阻塞項）。',
        placeholder: '輸入撳 /compact 之後想自動填入嘅壓縮要求…',
        hint: '直接改上面段字再撳儲存，會自動轉做「自訂文案」',
        saveBtn: '儲存文案',
      },
      en: {
        clean: 'Drop verbose tool I/O, full logs, finished-task trial-and-error, and processed image/video details (keep conclusions only; for active unfinished tasks, extract key visual/content points first). Keep core business logic and architecture, finalized decisions, user preferences and rejected options, key constraints, full context of work in progress, and open TODOs.',
        dev: 'Drop verbose tool I/O, raw file dumps, full diffs/logs, finished-task trial-and-error, and processed screenshot/video details (keep conclusions only; for active unfinished tasks, extract visual defects and locations first). Preserve core architecture, key file paths and symbol/API contracts, current branch, uncommitted changes and verification status, error root causes, known pitfalls, hard constraints and rejected options, active task details, and open TODOs.',
        continue: 'Drop verbose tool I/O/logs, finished-task trial-and-error, and processed image/video details (keep conclusions only; for active unfinished tasks, extract key points first). Preserve core architecture, hard constraints, user preferences/rejected options, the interrupted task checkpoint (progress, key paths, uncommitted changes, open errors, next action), and remaining TODOs. After compaction, resume immediately without recapping unless a user decision is required.',
        placeholder: 'Enter the compaction directive to pre-fill after clicking /compact…',
        hint: 'Editing and saving switches automatically to Custom Prompt',
        saveBtn: 'Save Prompt',
      },
      ja: {
        clean: '冗長なツール入出力、完全なログ、完了済みタスクの試行錯誤、および処理済みの画像・動画など大容量添付の詳細を省き（結論のみ保持；進行中の未完タスクに関するものは重要な視覚・内容の要点を先に抽出）、中核の業務ロジックとアーキテクチャ、確定方針・ユーザー好み・却下案、重要な制約、進行中タスクの完全な文脈と未完了TODOを保持してください。',
        dev: '冗長なツール入出力、長大なソース全文、完全な diff やコマンド・テストログ、完了済みタスクの試行錯誤、処理済みのスクショ・動画の詳細を省き（結論のみ保持；進行中の未完タスクは重要な視覚課題と箇所を先に抽出）、中核の業務・技術アーキテクチャ、主要ファイルパスとシンボル/API契約、現在のブランチ・未コミット変更と検証状況、エラー根本原因、既知の落とし穴・厳守制約・却下案、進行中タスクの実装詳細と残りTODOを完全に残してください。',
        continue: '冗長なツール入出力とログ、完了済みタスクの試行錯誤、処理済みの画像・動画など大容量添付の詳細を省き（結論のみ保持；進行中の未完タスクは要点を先に抽出）、中核アーキテクチャ、厳守制約とユーザー好み・却下案、中断中タスクの完全な再開コンテキスト（完了・進行状況、主要ファイルパス、未コミット変更、未解決エラーと次の手）および残りTODOを完全に保持してください。圧縮完了後は復唱や確認で止まらず、ユーザー判断が必須なブロッカーがない限り、中断地点から直ちに作業を再開してください。',
        placeholder: '/compact 押下後に自動入力する圧縮指示を入力…',
        hint: '編集して保存すると自動的に「カスタム」に切り替わります',
        saveBtn: '指示を保存',
      },
    };

    const SECTION_ICONS = {
      basics: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><line x1="4" y1="7" x2="20" y2="7"/><line x1="4" y1="17" x2="20" y2="17"/><circle cx="9" cy="7" r="2.2" fill="var(--bg)"/><circle cx="15" cy="17" r="2.2" fill="var(--bg)"/></svg>',
      appearance: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M9 4v16"/><path d="M9 12h12"/></svg>',
      motion: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.9 5.6L19.5 10.5l-5.6 1.9L12 18l-1.9-5.6L4.5 10.5l5.6-1.9Z"/><path d="M19 3v3"/><path d="M17.5 4.5h3"/></svg>',
      efficiency: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M13 3L4.5 14h6.5L10 21l9.5-11H13z"/></svg>',
      translation: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3a13.5 13.5 0 0 1 0 18 13.5 13.5 0 0 1 0-18"/></svg>',
      telemetry: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M5 19v-5"/><path d="M12 19V5"/><path d="M19 19v-9"/></svg>',
      thought: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="m5 8 6 6"/><path d="m4 14 6-6 2-3"/><path d="M2 5h12"/><path d="M7 2h1"/><path d="m22 22-5-10-5 10"/><path d="M14 18h6"/></svg>',
      notify: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M6.5 9a5.5 5.5 0 0 1 11 0c0 5.5 2.5 7.5 2.5 7.5H4s2.5-2 2.5-7.5"/><path d="M10 20a2 2 0 0 0 4 0"/></svg>',
      scripts: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="m5 7 5 5-5 5"/><path d="M12 17h7"/></svg>',
      updates: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11"/><path d="m8 11 4 4 4-4"/><path d="M5 19h14"/></svg>',
      labs: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M9 3h6"/><path d="M10 3v5.5L4.8 18.2A2 2 0 0 0 6.5 21h11a2 2 0 0 0 1.7-2.8L14 8.5V3"/><path d="M7.8 14.5h8.4"/></svg>',
    };

    function setSectionTitle(el, iconKey, text) {
      if (!el) return;
      el.innerHTML = '';
      const svg = SECTION_ICONS[iconKey];
      if (svg) {
        const iconSpan = document.createElement('span');
        iconSpan.className = 'section-icon';
        iconSpan.setAttribute('aria-hidden', 'true');
        iconSpan.innerHTML = svg;
        el.appendChild(iconSpan);
      }
      const txtSpan = document.createElement('span');
      txtSpan.textContent = text;
      el.appendChild(txtSpan);
    }

    const GROUP_DEFS = [
      {
        id: 'basics',
        iconKey: 'basics',
        titleKey: 'grpBasics',
        keys: ['pinRightPane', 'palette', 'homeLayout', 'sidebarCompact'],
      },
      {
        id: 'appearance',
        iconKey: 'appearance',
        titleKey: 'grpAppearance',
        keys: ['glassEffect', 'sidebarGlassOpacity', 'composerRestyle', 'placeholderStyle', 'sidebarRestyle', 'logoInk', 'periodicSelector', 'effortSliderStyle', 'effortAccent'],
        subgroups: [
          { beforeKey: 'glassEffect', titleKey: 'subSurfaceSkin' },
          { beforeKey: 'periodicSelector', titleKey: 'subModelWidgets' },
        ],
      },
      {
        id: 'motion',
        iconKey: 'motion',
        titleKey: 'grpMotion',
        keys: ['mascot', 'smoothCaret', 'homeRipple', 'geminiLoader'],
      },
      {
        id: 'efficiency',
        iconKey: 'efficiency',
        titleKey: 'grpEfficiency',
        keys: ['stepTimelineStyle', 'workedForSummary', 'orchestratorSwitch', 'toolbarPluginPin', 'fileLinkContextMenu', 'conversationFork', 'quotaAutoRetry', 'compactEnhance', 'compactPreset'],
        subgroups: [
          { beforeKey: 'stepTimelineStyle', titleKey: 'subReadingClarity' },
          { beforeKey: 'orchestratorSwitch', titleKey: 'subWorkflowTools' },
        ],
      },
      {
        id: 'translation',
        iconKey: 'translation',
        titleKey: 'grpTranslation',
        keys: ['language', 'pluginPageTranslate'],
      },
      {
        id: 'telemetry',
        iconKey: 'telemetry',
        titleKey: 'grpTelemetry',
        keys: ['usageStatsEnabled', 'inlineStats', 'ringMode', 'nativeContextRing', 'turnBadges', 'hudTopBar', 'hudTopBarMode', 'hudTopBarQuota', 'hudBottomBar', 'hudRimProgress'],
      },
      {
        id: 'thought',
        iconKey: 'thought',
        titleKey: 'grpThought',
        keys: ['thoughtTranslate', 'thoughtAutoTranslate', 'thoughtAutoExpand'],
      },
      {
        id: 'labs',
        iconKey: 'labs',
        titleKey: 'grpLabs',
        keys: [],
      },
    ];

    const ALL_SETTINGS_GROUP_IDS = ['basics', 'appearance', 'motion', 'efficiency', 'translation', 'telemetry', 'thought', 'notify', 'updates', 'labs'];
    const SETTINGS_RAIL_DIVIDER_BEFORE = new Set(['telemetry']);
    const LEGACY_SETTINGS_GROUP_IDS = ['basics', 'translation', 'layout', 'advanced', 'telemetry', 'notify', 'updates'];
    const LEGACY_GROUP_MAP = { layout: 'appearance', advanced: 'efficiency' };
    const SETTINGS_GROUP_SET = new Set(ALL_SETTINGS_GROUP_IDS);
    const DEFAULT_OPEN_SETTINGS_GROUP = 'updates';

    const apiFetch = async (url, { body = '{}' } = {}) => {
      if (typeof window.sidecar?.fetch !== 'function') {
        throw new Error('Antigravity sidecar bridge is unavailable');
      }
      return window.sidecar.fetch(url, {
        method: 'POST', body, headers: { 'Content-Type': 'application/json' },
      });
    };

    const COLLAPSED_STORAGE_KEY = 'agCsStudioCollapsedGroups';
    const COLLAPSE_V2_MIGRATION_KEY = 'agCsStudioCollapseDefaultV2';
    const COLLAPSE_V3_ACCORDION_MIGRATION_KEY = 'agCsStudioCollapseAccordionV3';
    const ACTIVE_TAB_STORAGE_KEY = 'agCsStudioActiveTab';

    let currentConfig = { language: 'zh-CN' };
    let lastStatus = null;
    let lastUpdateCheck = null;
    let toastTimer = null;

    let activeTab = loadActiveTab();
    const collapsedGroups = loadCollapsedGroups();

    let notifyLoaded = false;
    let notifyDirty = false;
    let notifyConfig = {
      enabled: false,
      channel: 'serverchan',
      minDurationSec: 180,
      cooldownSec: 20,
      onlyFullyIdle: true,
      notifyOnError: true,
      skipUserCanceled: true,
      includeSummary: true,
      channels: {
        serverchan: { sendKey: '', apiUrl: '', fullMarkdown: true },
        bark: { serverUrl: 'https://api.day.app', deviceKey: '', group: 'Claude Studio', sound: '' },
        ntfy: { serverUrl: 'https://ntfy.sh', topic: '', token: '' },
        feishu: { webhookUrl: '' },
        dingtalk: { webhookUrl: '' },
        wecom: { webhookUrl: '' },
        telegram: { botToken: '', chatId: '', apiBase: 'https://api.telegram.org' },
        webhook: { webhookUrl: '', authHeader: '' },
      },
    };
    let savedNotifyConfig = cloneObj(notifyConfig);
    let notifySavedFields = {};
    let notifyLoading = false;
    let notifySaving = false;
    let notifyWriteVersion = 0;
    const revealedCredFields = new Set();

    function notifyPatch() {
      const delta = (current, saved) => Object.fromEntries(Object.entries(current)
        .filter(([key, value]) => value !== saved?.[key]));
      const { channels, ...settings } = notifyConfig;
      const patch = delta(settings, savedNotifyConfig);
      for (const [channel, fields] of Object.entries(channels)) {
        const edits = delta(fields, savedNotifyConfig.channels[channel]);
        if (Object.keys(edits).length) (patch.channels ||= {})[channel] = edits;
      }
      return patch;
    }

    function acceptNotifyConfig(data) {
      savedNotifyConfig = cloneObj(data.config);
      notifyConfig = cloneObj(data.config);
      notifySavedFields = data.savedFields || {};
      revealedCredFields.clear();
      notifyLoaded = true;
      notifyDirty = false;
      renderNotifySection({ rebuildCreds: true });
    }

    function cloneObj(o) {
      return JSON.parse(JSON.stringify(o));
    }

