(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.__agCsQuotaRetryCore = factory();
})(typeof globalThis !== 'undefined' ? globalThis : window, function () {
  const RETRY_BACKOFF_OFFSETS_MS = Object.freeze([60000, 300000, 1800000]);
  const DEFAULT_SAFETY_BUFFER_MS = RETRY_BACKOFF_OFFSETS_MS[0];
  const VERIFY_WINDOW_MS = 12000;
  const PAST_GRACE_MS = 60000;
  const REANCHOR_MIN_LATER_MS = 30000;
  const MIN_DURATION_MS = 1000;
  const MAX_DURATION_MS = 14 * 24 * 60 * 60 * 1000; // 14 days (covers weekly limits safely)
  const MAX_TIMEOUT_CHUNK_MS = 2147483647; // 2^31 - 1 (32-bit signed setTimeout max)
  const TICK_INTERVAL_MS = 1000;
  const TARGET_DRIFT_TOLERANCE_MS = 15000;
  const WRAP_CLASS = 'ag-cs-quota-retry-wrap';
  const CHAT_CARD_CLASS = 'ag-cs-quota-chat-card';
  const MAX_BANNER_TEXT_LEN = 800;
  const MAX_BANNER_ANCESTOR_DEPTH = 8;

  const UNIT_MS = {
    w: 7 * 24 * 60 * 60 * 1000,
    d: 24 * 60 * 60 * 1000,
    h: 60 * 60 * 1000,
    m: 60 * 1000,
    s: 1000,
  };

  const MONTH_NAME_MAP = {
    jan: 1,
    january: 1,
    feb: 2,
    february: 2,
    mar: 3,
    march: 3,
    apr: 4,
    april: 4,
    may: 5,
    jun: 6,
    june: 6,
    jul: 7,
    july: 7,
    aug: 8,
    august: 8,
    sep: 9,
    sept: 9,
    september: 9,
    oct: 10,
    october: 10,
    nov: 11,
    november: 11,
    dec: 12,
    december: 12,
  };

  // Ordered longest-first per unit so multi-char CJK/EN tokens match cleanly without partial captures.
  // English short units use (?![A-Za-z]) so "mo" / "month" / "ms" never mis-parse as minutes.
  const DURATION_TOKEN_RE =
    /(\d+(?:\.\d+)?)\s*(?:(weeks?|wks?|wk|w)(?![A-Za-z])|(days?|d)(?![A-Za-z])|(hours?|hrs?|hr|h)(?![A-Za-z])|(minutes?|mins?|min|m)(?![A-Za-z])|(seconds?|secs?|sec|s)(?![A-Za-z])|(个礼拜|個禮拜|礼拜|禮拜|星期|週間|周|週)|(日間|天|日)|(个小时|個小時|小时|小時|个钟头|個鐘頭|个钟|個鐘|钟头|鐘頭|時間|时|時)|(分钟|分鐘|分間|分)|(秒钟|秒鐘|秒間|秒))/gi;

  const CUE_EXTRACTORS = [
    // English: "Resets in 3m 20s.", "it refreshes in 1h 12m.", "will fully refresh in 6 days, 22 hours."
    /(?:resets?|refreshes?|will\s+(?:fully\s+)?refresh|available(?:\s+again)?|try\s+again|retry|renews?|replenishes?)\s+(?:in|after)\s+([^.\n!?。！？]+)/i,
    // Simplified / Traditional Chinese & Yue with explicit lead-in: "将于 1 小时 12 分钟后重置" / "會喺 2日3個鐘後完全重設"
    /(?:将于|將於|会于|會於|将在|將在|会喺|會喺|在)\s*([^。！？\n]+?)\s*(?:后|後)\s*(?:会|會|将|將)?\s*(?:完全|自动|自動)?(?:重置|重设|重設|恢复|恢復|刷新|可用)/,
    // Compact Chinese / Yue clause without lead-in: "，1個鐘12分鐘後會重設"
    /(?:^|[，,。！？!?\n])\s*([^，,。！？!?\n]+?)\s*(?:后|後)\s*(?:会|會|将|將)?\s*(?:完全|自动|自動)?(?:重置|重设|重設|恢复|恢復|刷新|可用)/,
    // Japanese: "。1時間12分後にリセットされます" / "週間上限は 6日22時間後に完全にリセットされます"
    /(?:^|[。、，,!?\n]|(?:は|が|あと)\s*)\s*([^。、，,!?\nはがあと]+?)\s*(?:後に|後)\s*(?:完全に)?(?:リセット|回復|更新|再開|利用可能)/,
  ];

  // Absolute date-time matchers (all require explicit time-of-day to prevent false positives on bare dates).
  const ISO_TZ_RE =
    /\b(\d{4})-(\d{1,2})-(\d{1,2})[T ](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})\b/i;
  const YMD_TIME_RE =
    /\b(\d{4})[\/-](\d{1,2})[\/-](\d{1,2})(?:[T,\s]+(?:at\s+)?)(上午|下午|午前|午後)?\s*(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?(?![:\d])/i;
  const CJK_YMD_TIME_RE =
    /(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日(?:\s*(上午|下午|午前|午後))?\s*(?:(\d{1,2}):(\d{2})(?::(\d{2}))?|(\d{1,2})\s*[时時]\s*(\d{1,2})\s*分(?:\s*(\d{1,2})\s*秒)?)\s*(AM|PM)?/i;
  const EN_MDY_NAMED_RE =
    /\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,\s*|\s+)(\d{4})(?:,?\s+(?:at\s+)?)(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?(?![:\d])/i;
  const EN_DMY_NAMED_RE =
    /\b(\d{1,2})(?:st|nd|rd|th)?\s+(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?(?:,\s*|\s+)(\d{4})(?:,?\s+(?:at\s+)?)(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?(?![:\d])/i;
  const US_MDY_SLASH_RE =
    /\b(\d{1,2})\/(\d{1,2})\/(\d{4})(?:,?\s+(?:at\s+)?)(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?(?![:\d])/i;
  const AT_TIME_ONLY_RE =
    /\bat\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?(?![:\d])/i;

  const PARTIAL_USAGE_RE =
    /\bused some of\b|\brunning low\b|已使用一部分|已使用部分|用咗少少|一部を使用中|即将用尽|即將用盡|残りわずか/i;

  const QUOTA_EXHAUSTED_RE =
    /\bindividual quota reached\b|\b(?:baseline\s+)?model\s+quota\s+(?:limit\s+)?reached\b|\bquota\s+(?:reached|exceeded|exhausted|depleted|limit)\b|\bout of quota\b|\b(?:hit|reached|exceeded|used all of)\s+(?:your\s+)?(?:[\w-]+\s+)?(?:quota|limit)\b|\b(?:rate|usage|model)\s+limit\b|\bbaseline\s+quota\s+will\s+(?:fully\s+)?refresh\s+on\b|已达(?:到)?[^。！？\n]{0,16}(?:配额|额度)上限|已達(?:到)?[^。！？\n]{0,16}(?:配額|額度)上限|配额已用尽|配额不足|配额已满|配额已达上限|额度已用尽|额度已满|额度不足|额度已达上限|配額已用盡|配額不足|配額已滿|配額已達上限|額度已用盡|額度已滿|額度不足|額度已達上限|用晒[^。！？\n]{0,16}(?:配額|額度)|配額用晒|額度用晒|唔夠配額|唔夠額度|(?:基础配额|基礎配額)[^。！？\n]{0,48}(?:刷新|重置|重設)|基本クォータは[^。！？\n]{0,48}リセット|クォータの上限に達し|クォータが枯渇|クォータ不足|クォータ上限|上限に達し|利用上限|レート制限/i;

  const RETRY_BUTTON_RE =
    /^(?:retry|try\s+again|重试|重試|再試|再試一次|再試行|やり直す)$/i;

  const QUOTA_ACTION_BUTTON_RE =
    /^(?:view\s+plans?|enable\s+(?:ai\s+credit\s+)?overages?|查看套餐|檢視方案|睇下方案|プランを見る|允许超额|允许\s*AI\s*额度超额|啟用超額使用|啟用\s*AI\s*點數超額使用|准許超額|准許超額用\s*AI\s*額度|超過使用を有効化|AI\s*クレジット超過使用を許可)$/i;

  const QUOTA_CLOSE_BUTTON_RE =
    /^(?:(?:×|✕|✖|x|关闭|關閉|閉じる)$|(?:close|dismiss)\b)/i;

  const VIEW_PLANS_BUTTON_RE =
    /^(?:view\s+plans?|查看套餐|檢視方案|睇下方案|プランを見る)$/i;

  const QUOTA_TITLE_HINT_RE =
    /\b(?:quota|limit)\b|配额|配額|额度|額度|上限|クォータ/i;

  const EXCLUDED_CONTEXT_SELECTOR =
    '.ag-cs-quota-chat-card, [data-ag-cs-quota-chat-card], .surface-composer-card, [data-testid="agent-response"], [data-testid="user-message"], [data-testid="user-input-step"], [data-step-rows="true"], pre, code, textarea, [contenteditable="true"], [data-lexical-editor="true"], .planner-response-text, .markdown-body, .pdfViewer, .file-viewer-root, .code-line, [data-ag-i18n-opt-out], [data-ag-cs-opt-out], .ag-cs-opt-out';

  const EXCLUDED_DESCENDANT_SELECTOR =
    '[data-testid="agent-input-box"], .surface-composer-card, [contenteditable="true"], [data-lexical-editor="true"], [data-testid="agent-response"], [data-testid="user-message"], [data-testid="user-input-step"], [data-step-rows="true"]';

  const RESUME_PROMPTS = Object.freeze({
    'zh-CN':
      '刚才任务执行中途触及模型配额上限而暂停，目前配额已恢复。请接着之前中断的进度继续完成剩余工作，不要重复已完成的部分。',
    'zh-TW':
      '剛才任務執行中途觸及模型配額上限而暫停，目前配額已恢復。請接著之前中斷的進度繼續完成剩餘工作，不要重複已完成的部分。',
    yue: '啱啱執行任務中途撞到模型配額上限而暫停咗，而家配額已經恢復。請接住之前中斷嘅進度繼續完成剩餘工作，唔好重複已經做完嘅部分。',
    en: 'The previous task was paused due to a model quota limit. Quota has now reset—please pick up right where you left off without repeating completed work.',
    ja: '先ほどのタスクはモデルのクォータ上限により一時停止されましたが、クォータが回復しました。完了済みの作業は繰り返さず、中断した箇所からそのまま続行してください。',
  });

  const FALLBACK_LABELS = {
    'zh-CN': {
      idle: '额度恢复后自动重试',
      tooltip: '勾选后将在配额恢复 1 分钟后自动重试（将在 1 / 5 / 30 分钟处最多尝试 3 次）',
      armed: (countdown) => `将于 ${countdown} 后自动重试`,
      backoff: (attempt, maxAttempts, countdown) => `第 ${attempt}/${maxAttempts} 次尝试 · ${countdown} 后自动重试`,
      verifying: '正在确认重试结果…',
    },
    'zh-TW': {
      idle: '額度恢復後自動重試',
      tooltip: '勾選後將在配額恢復 1 分鐘後自動重試（將於 1 / 5 / 30 分鐘處最多嘗試 3 次）',
      armed: (countdown) => `將於 ${countdown} 後自動重試`,
      backoff: (attempt, maxAttempts, countdown) => `第 ${attempt}/${maxAttempts} 次嘗試 · ${countdown} 後自動重試`,
      verifying: '正在確認重試結果…',
    },
    yue: {
      idle: '額度恢復後自動重試',
      tooltip: '剔咗之後會喺配額恢復 1 分鐘後自動重試（會喺 1 / 5 / 30 分鐘最多試 3 次）',
      armed: (countdown) => `將於 ${countdown} 後自動重試`,
      backoff: (attempt, maxAttempts, countdown) => `第 ${attempt}/${maxAttempts} 次嘗試 · ${countdown} 後自動重試`,
      verifying: '確認緊重試結果…',
    },
    en: {
      idle: 'Auto-retry when quota resets',
      tooltip: 'Automatically clicks Retry 1m after quota resets (up to 3 attempts at +1m / +5m / +30m)',
      armed: (countdown) => `Retrying in ${countdown}`,
      backoff: (attempt, maxAttempts, countdown) => `Attempt ${attempt}/${maxAttempts} · Retrying in ${countdown}`,
      verifying: 'Checking retry status…',
    },
    ja: {
      idle: 'クォータ回復後に自動再試行',
      tooltip: 'チェックすると回復1分後に自動で再試行します（+1分 / +5分 / +30分で最大3回）',
      armed: (countdown) => `${countdown} 後に自動再試行`,
      backoff: (attempt, maxAttempts, countdown) => `${attempt}/${maxAttempts} 回目の試行 · ${countdown} 後に自動再試行`,
      verifying: '再試行の結果を確認中…',
    },
  };

  const CONTINUE_LABELS = {
    'zh-CN': {
      idle: '额度恢复后自动继续',
      tooltip: '勾选后将在配额恢复 1 分钟后自动发送续作提示继续当前任务（将在 1 / 5 / 30 分钟处最多尝试 3 次）',
      armed: (countdown) => `将于 ${countdown} 后自动继续`,
      backoff: (attempt, maxAttempts, countdown) => `第 ${attempt}/${maxAttempts} 次尝试 · ${countdown} 后自动继续`,
      verifying: '正在确认任务恢复…',
    },
    'zh-TW': {
      idle: '額度恢復後自動繼續',
      tooltip: '勾選後將在配額恢復 1 分鐘後自動傳送續作提示繼續目前任務（將於 1 / 5 / 30 分鐘處最多嘗試 3 次）',
      armed: (countdown) => `將於 ${countdown} 後自動繼續`,
      backoff: (attempt, maxAttempts, countdown) => `第 ${attempt}/${maxAttempts} 次嘗試 · ${countdown} 後自動繼續`,
      verifying: '正在確認任務恢復…',
    },
    yue: {
      idle: '額度恢復後自動繼續',
      tooltip: '剔咗之後會喺配額恢復 1 分鐘後自動發送續作提示繼續任務（會喺 1 / 5 / 30 分鐘最多試 3 次）',
      armed: (countdown) => `將於 ${countdown} 後自動繼續`,
      backoff: (attempt, maxAttempts, countdown) => `第 ${attempt}/${maxAttempts} 次嘗試 · ${countdown} 後自動繼續`,
      verifying: '確認緊任務有冇恢復…',
    },
    en: {
      idle: 'Auto-continue when quota resets',
      tooltip: 'Automatically sends a resume prompt 1m after quota resets (up to 3 attempts at +1m / +5m / +30m)',
      armed: (countdown) => `Continuing in ${countdown}`,
      backoff: (attempt, maxAttempts, countdown) => `Attempt ${attempt}/${maxAttempts} · Continuing in ${countdown}`,
      verifying: 'Checking if task resumed…',
    },
    ja: {
      idle: 'クォータ回復後に自動続行',
      tooltip: 'チェックすると回復1分後に再開プロンプトを自動送信します（+1分 / +5分 / +30分で最大3回）',
      armed: (countdown) => `${countdown} 後に自動続行`,
      backoff: (attempt, maxAttempts, countdown) => `${attempt}/${maxAttempts} 回目の試行 · ${countdown} 後に自動続行`,
      verifying: 'タスクの再開を確認中…',
    },
  };

  const CHAT_CARD_LABELS = {
    'zh-CN': {
      defaultTitle: '已达到模型配额上限',
      checkboxLabel: '额度恢复后自动继续',
      retryCheckboxLabel: '额度恢复后自动重试',
      tryAgain: '立即重试',
      openUsage: '查看套餐',
      verifying: '正在确认任务恢复…',
      retryVerifying: '正在确认重试结果…',
      resetHint: (clock) => `将于 ${clock} 重置`,
      armedStatus: (clock, countdown) => `将于 ${clock} 自动继续 · 剩余 ${countdown}`,
      retryArmedStatus: (clock, countdown) => `将于 ${clock} 自动重试 · 剩余 ${countdown}`,
      backoffStatus: (attempt, maxAttempts, clock, countdown) =>
        `第 ${attempt}/${maxAttempts} 次尝试 · 将于 ${clock} 自动继续（剩余 ${countdown}）`,
      retryBackoffStatus: (attempt, maxAttempts, clock, countdown) =>
        `第 ${attempt}/${maxAttempts} 次尝试 · 将于 ${clock} 自动重试（剩余 ${countdown}）`,
      slimSummary: (clock) => `开启超额以继续工作 · ${clock} 刷新`,
    },
    'zh-TW': {
      defaultTitle: '已達到模型配額上限',
      checkboxLabel: '額度恢復後自動繼續',
      retryCheckboxLabel: '額度恢復後自動重試',
      tryAgain: '立即重試',
      openUsage: '檢視方案',
      verifying: '正在確認任務恢復…',
      retryVerifying: '正在確認重試結果…',
      resetHint: (clock) => `將於 ${clock} 重設`,
      armedStatus: (clock, countdown) => `將於 ${clock} 自動繼續 · 剩餘 ${countdown}`,
      retryArmedStatus: (clock, countdown) => `將於 ${clock} 自動重試 · 剩餘 ${countdown}`,
      backoffStatus: (attempt, maxAttempts, clock, countdown) =>
        `第 ${attempt}/${maxAttempts} 次嘗試 · 將於 ${clock} 自動繼續（剩餘 ${countdown}）`,
      retryBackoffStatus: (attempt, maxAttempts, clock, countdown) =>
        `第 ${attempt}/${maxAttempts} 次嘗試 · 將於 ${clock} 自動重試（剩餘 ${countdown}）`,
      slimSummary: (clock) => `開啟超額以繼續工作 · ${clock} 重設`,
    },
    yue: {
      defaultTitle: '已達到模型配額上限',
      checkboxLabel: '額度恢復後自動繼續',
      retryCheckboxLabel: '額度恢復後自動重試',
      tryAgain: '即刻再試',
      openUsage: '睇下方案',
      verifying: '確認緊任務有冇恢復…',
      retryVerifying: '確認緊重試結果…',
      resetHint: (clock) => `將於 ${clock} 重設`,
      armedStatus: (clock, countdown) => `將於 ${clock} 自動繼續 · 剩餘 ${countdown}`,
      retryArmedStatus: (clock, countdown) => `將於 ${clock} 自動重試 · 剩餘 ${countdown}`,
      backoffStatus: (attempt, maxAttempts, clock, countdown) =>
        `第 ${attempt}/${maxAttempts} 次嘗試 · 將於 ${clock} 自動繼續（剩餘 ${countdown}）`,
      retryBackoffStatus: (attempt, maxAttempts, clock, countdown) =>
        `第 ${attempt}/${maxAttempts} 次嘗試 · 將於 ${clock} 自動重試（剩餘 ${countdown}）`,
      slimSummary: (clock) => `開啟超額繼續工作 · ${clock} 重設`,
    },
    en: {
      defaultTitle: 'Model quota limit reached',
      checkboxLabel: 'Auto-continue when limits reset',
      retryCheckboxLabel: 'Auto-retry when limits reset',
      tryAgain: 'Try again',
      openUsage: 'Open usage settings',
      verifying: 'Checking if task resumed…',
      retryVerifying: 'Checking retry status…',
      resetHint: (clock, isSameDay) => (isSameDay ? `Resets at ${clock}` : `Resets ${clock}`),
      armedStatus: (clock, countdown) => `Auto-resuming at ${clock} · ${countdown} left`,
      retryArmedStatus: (clock, countdown) => `Auto-retrying at ${clock} · ${countdown} left`,
      backoffStatus: (attempt, maxAttempts, clock, countdown) =>
        `Attempt ${attempt}/${maxAttempts} · Auto-resuming at ${clock} (${countdown} left)`,
      retryBackoffStatus: (attempt, maxAttempts, clock, countdown) =>
        `Attempt ${attempt}/${maxAttempts} · Auto-retrying at ${clock} (${countdown} left)`,
      slimSummary: (clock, isSameDay) =>
        isSameDay ? `Get more usage to keep working · Resets at ${clock}` : `Get more usage to keep working · Resets ${clock}`,
    },
    ja: {
      defaultTitle: 'モデルクォータ上限に達しました',
      checkboxLabel: 'クォータ回復後に自動続行',
      retryCheckboxLabel: 'クォータ回復後に自動再試行',
      tryAgain: '今すぐ再試行',
      openUsage: 'プランを見る',
      verifying: 'タスクの再開を確認中…',
      retryVerifying: '再試行の結果を確認中…',
      resetHint: (clock) => `${clock} にリセット`,
      armedStatus: (clock, countdown) => `${clock} に自動続行 · 残り ${countdown}`,
      retryArmedStatus: (clock, countdown) => `${clock} に自動再試行 · 残り ${countdown}`,
      backoffStatus: (attempt, maxAttempts, clock, countdown) =>
        `${attempt}/${maxAttempts} 回目の試行 · ${clock} に自動続行（残り ${countdown}）`,
      retryBackoffStatus: (attempt, maxAttempts, clock, countdown) =>
        `${attempt}/${maxAttempts} 回目の試行 · ${clock} に自動再試行（残り ${countdown}）`,
      slimSummary: (clock) => `超過利用を有効にして続行 · ${clock} リセット`,
    },
  };

  const EN_WEEKDAYS = Object.freeze(['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']);
  const EN_MONTHS = Object.freeze(['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']);
  const ZH_CN_WEEKDAYS = Object.freeze(['周日', '周一', '周二', '周三', '周四', '周五', '周六']);
  const ZH_TW_WEEKDAYS = Object.freeze(['週日', '週一', '週二', '週三', '週四', '週五', '週六']);
  const JA_WEEKDAYS = Object.freeze(['日', '月', '火', '水', '木', '金', '土']);

  function resolveLang(lang) {
    if (lang === 'zh-TW' || lang === 'yue' || lang === 'en' || lang === 'ja') return lang;
    return 'zh-CN';
  }

  function pad2(n) {
    return n < 10 ? '0' + n : String(n);
  }

  function clampDurationMs(ms) {
    if (!Number.isFinite(ms) || ms < MIN_DURATION_MS || ms > MAX_DURATION_MS) return null;
    return Math.round(ms);
  }

  function clampTimeoutDelay(ms) {
    const n = Number(ms);
    if (!Number.isFinite(n) || n <= 0) return 0;
    return Math.min(Math.round(n), MAX_TIMEOUT_CHUNK_MS);
  }

  function cleanDurationSnippet(raw) {
    return String(raw || '')
      .trim()
      .replace(/\([^)]*\)/g, ' ')
      .replace(/（[^）]*）/g, ' ')
      .replace(/^(?:in|after)\s+/i, '')
      .replace(/^(?:about|approx\.?|approximately|around|roughly|nearly|almost|less than|under|within)\s+/i, '')
      .replace(/^(?:大约|大概|约|約|大約|不到|不足|唔夠|およそ)\s*/i, '')
      .replace(/^[~≈<≤]+\s*/, '')
      .replace(/\s*(?:未満|以内|以內|左右|前后|前後)\s*$/i, '')
      .replace(/[.。!！?？,，;；]+$/, '')
      .trim();
  }

  function parseColonDurationMs(snippet) {
    const m = snippet.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
    if (!m) return null;
    const a = Number(m[1]);
    const b = Number(m[2]);
    const c = m[3] !== undefined ? Number(m[3]) : null;
    if (c !== null) {
      if (b >= 60 || c >= 60) return null;
      return clampDurationMs((a * 3600 + b * 60 + c) * 1000);
    }
    if (b >= 60) return null;
    return clampDurationMs((a * 60 + b) * 1000);
  }

  /**
   * Parse a pure duration snippet (English or CJK) into milliseconds.
   * Returns null if invalid, zero/negative, out of bounds, or contains unrelated non-duration text.
   */
  function parseDurationSnippetMs(raw) {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;
    // Reject explicit negative durations such as "-5m".
    if (/(?:^|\s)-\s*\d/.test(trimmed)) return null;

    if (/^(?:less than|under)\s+(?:a|one)\s+minute$/i.test(trimmed)) {
      return 60 * 1000;
    }
    if (/^(?:less than|under)\s+(?:a|one)\s+second$/i.test(trimmed)) {
      return 1000;
    }

    const cleaned = cleanDurationSnippet(trimmed);
    if (!cleaned) return null;

    if (/^(?:a|one)\s+minute$/i.test(cleaned)) return 60 * 1000;
    if (/^(?:a|one)\s+hour$/i.test(cleaned)) return 3600 * 1000;
    if (/^(?:a|one)\s+day$/i.test(cleaned)) return 86400 * 1000;

    const colonMs = parseColonDurationMs(cleaned);
    if (colonMs !== null) return colonMs;

    DURATION_TOKEN_RE.lastIndex = 0;
    const matches = [];
    let m;
    while ((m = DURATION_TOKEN_RE.exec(cleaned)) !== null) {
      matches.push(m);
    }
    if (!matches.length) return null;

    DURATION_TOKEN_RE.lastIndex = 0;
    const leftover = cleaned
      .replace(DURATION_TOKEN_RE, '')
      .replace(/[,，、;；·•]|\band\b|[和与與同零]/gi, '')
      .trim();
    if (leftover) return null;

    let totalMs = 0;
    for (let i = 0; i < matches.length; i += 1) {
      const part = matches[i];
      const value = Number(part[1]);
      if (!Number.isFinite(value) || value < 0) return null;
      if (part[2] || part[7]) totalMs += value * UNIT_MS.w;
      else if (part[3] || part[8]) totalMs += value * UNIT_MS.d;
      else if (part[4] || part[9]) totalMs += value * UNIT_MS.h;
      else if (part[5] || part[10]) totalMs += value * UNIT_MS.m;
      else if (part[6] || part[11]) totalMs += value * UNIT_MS.s;
    }
    return clampDurationMs(totalMs);
  }

  function applyMeridiem(hour, meridiem) {
    if (!meridiem) return hour;
    const tag = String(meridiem).trim().toLowerCase();
    if (tag === 'am') {
      if (hour < 1 || hour > 12) return -1;
      return hour === 12 ? 0 : hour;
    }
    if (tag === 'pm') {
      if (hour < 1 || hour > 12) return -1;
      return hour === 12 ? 12 : hour + 12;
    }
    if (tag === '上午' || tag === '午前') {
      if (hour < 0 || hour > 12) return -1;
      return hour === 12 ? 0 : hour;
    }
    if (tag === '下午' || tag === '午後') {
      if (hour < 1 || hour > 12) return -1;
      return hour === 12 ? 12 : hour + 12;
    }
    return -1;
  }

  function buildValidatedLocalMs(year, month, day, rawHour, minute, second, meridiem) {
    if (!Number.isInteger(year) || year < 2000 || year > 2100) return null;
    if (!Number.isInteger(month) || month < 1 || month > 12) return null;
    if (!Number.isInteger(day) || day < 1 || day > 31) return null;
    if (!Number.isInteger(rawHour) || !Number.isInteger(minute) || !Number.isInteger(second)) return null;
    if (minute < 0 || minute > 59 || second < 0 || second > 59) return null;
    const hour = applyMeridiem(rawHour, meridiem);
    if (hour < 0 || hour > 23) return null;
    const dt = new Date(year, month - 1, day, hour, minute, second, 0);
    if (
      Number.isNaN(dt.getTime()) ||
      dt.getFullYear() !== year ||
      dt.getMonth() !== month - 1 ||
      dt.getDate() !== day ||
      dt.getHours() !== hour ||
      dt.getMinutes() !== minute ||
      dt.getSeconds() !== second
    ) {
      return null;
    }
    return dt.getTime();
  }

  function buildValidatedUtcMs(year, month, day, hour, minute, second) {
    if (!Number.isInteger(year) || year < 2000 || year > 2100) return null;
    if (!Number.isInteger(month) || month < 1 || month > 12) return null;
    if (!Number.isInteger(day) || day < 1 || day > 31) return null;
    if (!Number.isInteger(hour) || !Number.isInteger(minute) || !Number.isInteger(second)) return null;
    if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) return null;
    const ms = Date.UTC(year, month - 1, day, hour, minute, second, 0);
    if (Number.isNaN(ms)) return null;
    const dt = new Date(ms);
    if (
      dt.getUTCFullYear() !== year ||
      dt.getUTCMonth() !== month - 1 ||
      dt.getUTCDate() !== day ||
      dt.getUTCHours() !== hour ||
      dt.getUTCMinutes() !== minute ||
      dt.getUTCSeconds() !== second
    ) {
      return null;
    }
    return ms;
  }

  function validateAbsoluteBounds(targetMs, nowMs, pastGraceMs = PAST_GRACE_MS) {
    if (!Number.isFinite(targetMs) || !Number.isFinite(nowMs)) return null;
    const diff = targetMs - nowMs;
    if (diff > MAX_DURATION_MS) return null;
    if (diff < -Math.max(0, pastGraceMs)) return null;
    return Math.round(targetMs);
  }

  /**
   * Parse an absolute local (or explicit-TZ ISO) reset timestamp from banner text.
   * Supports YYYY/M/D HH:MM(:SS), YYYY-MM-DD HH:MM(:SS), CJK dates, EN locale dates,
   * US M/D/YYYY dates, and time-only "at 5:57 PM" next-occurrence strings.
   */
  function parseAbsoluteTimestampMs(text, nowMs = Date.now()) {
    if (typeof text !== 'string') return null;
    const now = Number(nowMs);
    if (!Number.isFinite(now)) return null;
    const normalized = text.replace(/\s+/g, ' ').trim();
    if (!normalized) return null;

    // 1. ISO timestamp with explicit timezone offset / Z
    const isoM = normalized.match(ISO_TZ_RE);
    if (isoM) {
      const year = Number(isoM[1]);
      const month = Number(isoM[2]);
      const day = Number(isoM[3]);
      const hour = Number(isoM[4]);
      const minute = Number(isoM[5]);
      const second = isoM[6] !== undefined ? Number(isoM[6]) : 0;
      if (buildValidatedUtcMs(year, month, day, hour, minute, second) !== null) {
        const parsed = Date.parse(isoM[0].replace(' ', 'T'));
        const bounded = validateAbsoluteBounds(parsed, now);
        if (bounded !== null) return bounded;
      }
    }

    // 2. YYYY/M/D HH:MM(:SS) or YYYY-MM-DD HH:MM(:SS) (with optional CJK/EN meridiem)
    const ymdM = normalized.match(YMD_TIME_RE);
    if (ymdM) {
      const ts = buildValidatedLocalMs(
        Number(ymdM[1]),
        Number(ymdM[2]),
        Number(ymdM[3]),
        Number(ymdM[5]),
        Number(ymdM[6]),
        ymdM[7] !== undefined ? Number(ymdM[7]) : 0,
        ymdM[4] || ymdM[8] || ''
      );
      const bounded = validateAbsoluteBounds(ts, now);
      if (bounded !== null) return bounded;
    }

    // 3. CJK full date: 2026年12月3日 17:57:20 / 2026年12月3日17时57分20秒
    const cjkM = normalized.match(CJK_YMD_TIME_RE);
    if (cjkM) {
      const hasColon = cjkM[5] !== undefined;
      const ts = buildValidatedLocalMs(
        Number(cjkM[1]),
        Number(cjkM[2]),
        Number(cjkM[3]),
        Number(hasColon ? cjkM[5] : cjkM[8]),
        Number(hasColon ? cjkM[6] : cjkM[9]),
        hasColon ? (cjkM[7] !== undefined ? Number(cjkM[7]) : 0) : cjkM[10] !== undefined ? Number(cjkM[10]) : 0,
        cjkM[4] || cjkM[11] || ''
      );
      const bounded = validateAbsoluteBounds(ts, now);
      if (bounded !== null) return bounded;
    }

    // 4. English named month: "Dec 3, 2026, 5:57:20 PM"
    const enMdy = normalized.match(EN_MDY_NAMED_RE);
    if (enMdy) {
      const month = MONTH_NAME_MAP[enMdy[1].toLowerCase()];
      const ts = buildValidatedLocalMs(
        Number(enMdy[3]),
        month,
        Number(enMdy[2]),
        Number(enMdy[4]),
        Number(enMdy[5]),
        enMdy[6] !== undefined ? Number(enMdy[6]) : 0,
        enMdy[7] || ''
      );
      const bounded = validateAbsoluteBounds(ts, now);
      if (bounded !== null) return bounded;
    }

    // 5. English DMY named month: "3 Dec 2026, 17:57:20"
    const enDmy = normalized.match(EN_DMY_NAMED_RE);
    if (enDmy) {
      const month = MONTH_NAME_MAP[enDmy[2].toLowerCase()];
      const ts = buildValidatedLocalMs(
        Number(enDmy[3]),
        month,
        Number(enDmy[1]),
        Number(enDmy[4]),
        Number(enDmy[5]),
        enDmy[6] !== undefined ? Number(enDmy[6]) : 0,
        enDmy[7] || ''
      );
      const bounded = validateAbsoluteBounds(ts, now);
      if (bounded !== null) return bounded;
    }

    // 6. US slash date: "12/3/2026, 5:57:20 PM"
    const usMdy = normalized.match(US_MDY_SLASH_RE);
    if (usMdy) {
      const ts = buildValidatedLocalMs(
        Number(usMdy[3]),
        Number(usMdy[1]),
        Number(usMdy[2]),
        Number(usMdy[4]),
        Number(usMdy[5]),
        usMdy[6] !== undefined ? Number(usMdy[6]) : 0,
        usMdy[7] || ''
      );
      const bounded = validateAbsoluteBounds(ts, now);
      if (bounded !== null) return bounded;
    }

    // 7. Time-only next occurrence: "at 5:57 PM", "at 17:57:20"
    const atM = normalized.match(AT_TIME_ONLY_RE);
    if (atM) {
      const rawHour = Number(atM[1]);
      const minute = Number(atM[2]);
      const second = atM[3] !== undefined ? Number(atM[3]) : 0;
      const meridiem = atM[4] || '';
      const hour = applyMeridiem(rawHour, meridiem);
      if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59 && second >= 0 && second <= 59) {
        const ref = new Date(now);
        let candidate = new Date(ref.getFullYear(), ref.getMonth(), ref.getDate(), hour, minute, second, 0).getTime();
        if (candidate <= now) {
          candidate = new Date(ref.getFullYear(), ref.getMonth(), ref.getDate() + 1, hour, minute, second, 0).getTime();
        }
        const bounded = validateAbsoluteBounds(candidate, now, 0);
        if (bounded !== null) return bounded;
      }
    }

    return null;
  }

  /**
   * Parse either a relative reset duration or an absolute local reset timestamp.
   * Returns { kind: 'relative' | 'absolute', resetAt, durationMs, inPastGrace } or null.
   */
  function parseResetInfo(text, nowMs = Date.now()) {
    if (typeof text !== 'string') return null;
    const now = Number(nowMs);
    if (!Number.isFinite(now)) return null;
    const normalized = text.replace(/\s+/g, ' ').trim();
    if (!normalized) return null;

    // 1. Cue-anchored relative extraction from full banner messages.
    for (let i = 0; i < CUE_EXTRACTORS.length; i += 1) {
      const m = normalized.match(CUE_EXTRACTORS[i]);
      if (m && m[1]) {
        const ms = parseDurationSnippetMs(m[1]);
        if (ms !== null) {
          return {
            kind: 'relative',
            resetAt: Math.round(now + ms),
            durationMs: ms,
            inPastGrace: false,
          };
        }
      }
    }

    // 2. Absolute timestamp extraction (full banner or bare local date-time).
    const absTs = parseAbsoluteTimestampMs(normalized, now);
    if (absTs !== null) {
      const diff = absTs - now;
      const inPastGrace = diff < MIN_DURATION_MS;
      return {
        kind: 'absolute',
        resetAt: absTs,
        durationMs: inPastGrace ? MIN_DURATION_MS : Math.round(diff),
        inPastGrace,
      };
    }

    // 3. Direct bare duration (e.g. "1d 2h 3m 4s", "in 12 seconds", "03:20", "3 分 20 秒", "1時間30分45秒").
    const bareMs = parseDurationSnippetMs(normalized);
    if (bareMs !== null) {
      return {
        kind: 'relative',
        resetAt: Math.round(now + bareMs),
        durationMs: bareMs,
        inPastGrace: false,
      };
    }

    return null;
  }

  /**
   * Parse a quota reset target timestamp (epoch ms) from either a relative duration
   * or an absolute local date-time string.
   */
  function parseResetTargetMs(text, nowMs = Date.now()) {
    const info = parseResetInfo(text, nowMs);
    return info ? info.resetAt : null;
  }

  /**
   * Parse a quota reset duration from either a full banner notice (EN / zh-CN / zh-TW / yue / ja),
   * an absolute reset timestamp, or a bare duration string. Anchors on reset/refresh phrases first
   * so limit names like "5-hour limit" or "5 小时额度" are never misread as the reset duration.
   */
  function parseResetDurationMs(text, nowMs = Date.now()) {
    const info = parseResetInfo(text, nowMs);
    return info ? info.durationMs : null;
  }

  function isQuotaExhaustedText(text) {
    if (typeof text !== 'string') return false;
    const normalized = text.replace(/\s+/g, ' ').trim();
    if (!normalized || normalized.length > MAX_BANNER_TEXT_LEN) return false;
    if (PARTIAL_USAGE_RE.test(normalized)) return false;
    return QUOTA_EXHAUSTED_RE.test(normalized);
  }

  function isRetryButtonText(text) {
    if (typeof text !== 'string') return false;
    const normalized = text.replace(/\s+/g, ' ').trim();
    if (!normalized || normalized.length > 24) return false;
    return RETRY_BUTTON_RE.test(normalized);
  }

  function isRetryButton(btn) {
    if (!btn || btn.tagName !== 'BUTTON') return false;
    const label = String(btn.textContent || '').trim();
    if (isRetryButtonText(label)) return true;
    const aria = typeof btn.getAttribute === 'function' ? String(btn.getAttribute('aria-label') || '').trim() : '';
    return isRetryButtonText(aria);
  }

  function isQuotaLimitActionButtonText(text) {
    if (typeof text !== 'string') return false;
    const normalized = text.replace(/\s+/g, ' ').trim();
    if (!normalized || normalized.length > 48) return false;
    return QUOTA_ACTION_BUTTON_RE.test(normalized);
  }

  function isQuotaLimitActionButton(btn) {
    if (!btn || (btn.tagName !== 'BUTTON' && btn.tagName !== 'A')) return false;
    const label = String(btn.textContent || '').trim();
    if (isQuotaLimitActionButtonText(label)) return true;
    const aria = typeof btn.getAttribute === 'function' ? String(btn.getAttribute('aria-label') || '').trim() : '';
    return isQuotaLimitActionButtonText(aria);
  }

  function isQuotaCardCloseButton(btn) {
    if (!btn || btn.tagName !== 'BUTTON') return false;
    if (isQuotaLimitActionButton(btn) || isRetryButton(btn)) return false;
    const label = String(btn.textContent || '').trim();
    const aria = typeof btn.getAttribute === 'function' ? String(btn.getAttribute('aria-label') || '').trim() : '';
    const title = typeof btn.getAttribute === 'function' ? String(btn.getAttribute('title') || '').trim() : '';
    const tid = typeof btn.getAttribute === 'function' ? String(btn.getAttribute('data-testid') || '').trim() : '';
    const matchesClose = (s) => Boolean(s && s.length <= 48 && QUOTA_CLOSE_BUTTON_RE.test(s));
    if (matchesClose(label) || matchesClose(aria) || matchesClose(title)) {
      return true;
    }
    if (/close|dismiss/i.test(tid)) return true;
    return false;
  }

  function computeTargetAt(nowMs, parsedDurationMs, safetyBufferMs = DEFAULT_SAFETY_BUFFER_MS) {
    const now = Number(nowMs);
    const dur = Number(parsedDurationMs);
    const buf = Number.isFinite(Number(safetyBufferMs)) ? Math.max(0, Number(safetyBufferMs)) : DEFAULT_SAFETY_BUFFER_MS;
    if (!Number.isFinite(now) || !Number.isFinite(dur) || dur <= 0) return 0;
    return Math.round(now + dur + buf);
  }

  /**
   * Reconcile an armed target timestamp when the host banner updates its displayed countdown.
   * Avoids jitter on minor drift/rounding while tightening if the host reports a significantly shorter reset time.
   */
  function reconcileTargetAt(currentTargetAt, nowMs, nextParsedDurationMs, safetyBufferMs = DEFAULT_SAFETY_BUFFER_MS) {
    const current = Number(currentTargetAt);
    const now = Number(nowMs);
    if (!Number.isFinite(current) || current <= 0) {
      return computeTargetAt(now, nextParsedDurationMs, safetyBufferMs);
    }
    const candidate = computeTargetAt(now, nextParsedDurationMs, safetyBufferMs);
    if (!candidate) return current;
    if (current - candidate > TARGET_DRIFT_TOLERANCE_MS) {
      const buf = Number.isFinite(Number(safetyBufferMs)) ? Math.max(0, Number(safetyBufferMs)) : DEFAULT_SAFETY_BUFFER_MS;
      return Math.max(Math.round(now + buf), candidate);
    }
    return current;
  }

  // ── Pure 4-Step Backoff State Machine ───────────────────────────────────

  function resolveOffsets(offsets) {
    if (Array.isArray(offsets) && offsets.length > 0) {
      const valid = offsets.map((n) => Number(n)).filter((n) => Number.isFinite(n) && n >= 0);
      if (valid.length > 0) return valid;
    }
    return RETRY_BACKOFF_OFFSETS_MS;
  }

  function createBackoffState(offsets = RETRY_BACKOFF_OFFSETS_MS) {
    const list = resolveOffsets(offsets);
    return {
      status: 'idle',
      resetAt: 0,
      attemptIndex: 0,
      maxAttempts: list.length,
      targetAt: 0,
      verifyUntil: 0,
      firedAt: 0,
    };
  }

  function armBackoff(resetAt, nowMs = Date.now(), offsets = RETRY_BACKOFF_OFFSETS_MS) {
    const list = resolveOffsets(offsets);
    const now = Number(nowMs);
    const anchor = Number(resetAt);
    if (!Number.isFinite(now) || !Number.isFinite(anchor) || anchor <= 0) {
      return createBackoffState(list);
    }
    const targetAt = Math.max(Math.round(now + MIN_DURATION_MS), Math.round(anchor + list[0]));
    return {
      status: 'armed',
      resetAt: Math.round(anchor),
      attemptIndex: 0,
      maxAttempts: list.length,
      targetAt,
      verifyUntil: 0,
      firedAt: 0,
    };
  }

  function markBackoffFired(state, nowMs = Date.now(), verifyWindowMs = VERIFY_WINDOW_MS) {
    const now = Number(nowMs);
    const win = Number.isFinite(Number(verifyWindowMs)) && Number(verifyWindowMs) > 0 ? Number(verifyWindowMs) : VERIFY_WINDOW_MS;
    if (!state || state.status !== 'armed') return state || createBackoffState();
    return {
      ...state,
      status: 'verifying',
      targetAt: 0,
      firedAt: Math.round(now),
      verifyUntil: Math.round(now + win),
    };
  }

  function advanceBackoffAfterFailure(state, nowMs = Date.now(), offsets = RETRY_BACKOFF_OFFSETS_MS) {
    const list = resolveOffsets(offsets);
    const now = Number(nowMs);
    if (!state || (state.status !== 'verifying' && state.status !== 'armed')) {
      return createBackoffState(list);
    }
    const nextIndex = state.attemptIndex + 1;
    if (nextIndex >= list.length) {
      return {
        ...state,
        status: 'exhausted',
        attemptIndex: list.length,
        maxAttempts: list.length,
        targetAt: 0,
        verifyUntil: 0,
      };
    }
    const anchoredTarget = Math.round(state.resetAt + list[nextIndex]);
    const prevOffset = nextIndex > 0 ? list[nextIndex - 1] : 0;
    const stepDelta = Math.max(MIN_DURATION_MS, list[nextIndex] - prevOffset);
    const targetAt = anchoredTarget > now + MIN_DURATION_MS ? anchoredTarget : Math.round(now + stepDelta);
    return {
      ...state,
      status: 'armed',
      attemptIndex: nextIndex,
      maxAttempts: list.length,
      targetAt,
      verifyUntil: 0,
    };
  }

  /**
   * Re-anchor backoff to Attempt 1 (newResetAt + 5s) if the host reports a genuinely later
   * quota reset timestamp (e.g. > 30s later than our current resetAt), rather than hammering
   * with stale backoff offsets.
   */
  function reanchorBackoffIfLater(
    state,
    nextResetAt,
    nowMs = Date.now(),
    offsets = RETRY_BACKOFF_OFFSETS_MS,
    minLaterMs = REANCHOR_MIN_LATER_MS
  ) {
    if (!state || (state.status !== 'armed' && state.status !== 'verifying')) {
      return { state: state || createBackoffState(offsets), reanchored: false };
    }
    const nextAnchor = Number(nextResetAt);
    const now = Number(nowMs);
    if (!Number.isFinite(nextAnchor) || nextAnchor <= 0 || !Number.isFinite(now)) {
      return { state, reanchored: false };
    }
    const threshold = Number.isFinite(Number(minLaterMs)) ? Math.max(0, Number(minLaterMs)) : REANCHOR_MIN_LATER_MS;
    if (nextAnchor - state.resetAt >= threshold) {
      return {
        state: armBackoff(nextAnchor, now, offsets),
        reanchored: true,
      };
    }
    return { state, reanchored: false };
  }

  function completeBackoff(state) {
    const base = state || createBackoffState();
    return {
      ...base,
      status: 'completed',
      targetAt: 0,
      verifyUntil: 0,
    };
  }

  function disarmBackoff(state) {
    const maxAttempts = state && Number.isFinite(state.maxAttempts) ? state.maxAttempts : RETRY_BACKOFF_OFFSETS_MS.length;
    return {
      status: 'idle',
      resetAt: 0,
      attemptIndex: 0,
      maxAttempts,
      targetAt: 0,
      verifyUntil: 0,
      firedAt: 0,
    };
  }

  // ── Formatting & 5-Locale Prompts / Labels ──────────────────────────────

  function formatCountdown(remainingMs, lang = 'zh-CN') {
    const l = resolveLang(lang);
    const totalSec = Math.max(0, Math.ceil(Number(remainingMs || 0) / 1000));
    if (totalSec < 3600) {
      const m = Math.floor(totalSec / 60);
      const s = totalSec % 60;
      return `${pad2(m)}:${pad2(s)}`;
    }
    const d = Math.floor(totalSec / 86400);
    const h = Math.floor((totalSec % 86400) / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    if (d > 0) {
      if (l === 'en') return `${d}d ${h}h ${pad2(m)}m`;
      if (l === 'yue') return `${d}日${h}個鐘${pad2(m)}分`;
      if (l === 'ja') return `${d}日${h}時間${pad2(m)}分`;
      if (l === 'zh-TW') return `${d}天${h}小時${pad2(m)}分`;
      return `${d}天${h}小时${pad2(m)}分`;
    }
    if (l === 'en') return `${h}h ${pad2(m)}m ${pad2(s)}s`;
    if (l === 'yue') return `${h}個鐘${pad2(m)}分${pad2(s)}秒`;
    if (l === 'ja') return `${h}時間${pad2(m)}分${pad2(s)}秒`;
    if (l === 'zh-TW') return `${h}小時${pad2(m)}分${pad2(s)}秒`;
    return `${h}小时${pad2(m)}分${pad2(s)}秒`;
  }

  function formatResumeClockTime(targetAtMs, nowMs = Date.now(), lang = 'zh-CN') {
    const targetNum = Number(targetAtMs);
    const nowNum = Number(nowMs);
    if (!Number.isFinite(targetNum) || !Number.isFinite(nowNum)) return '';
    const target = new Date(targetNum);
    const now = new Date(nowNum);
    if (Number.isNaN(target.getTime()) || Number.isNaN(now.getTime())) return '';

    const l = resolveLang(lang);
    const isSameDay =
      target.getFullYear() === now.getFullYear() &&
      target.getMonth() === now.getMonth() &&
      target.getDate() === now.getDate();
    const h24 = target.getHours();
    const min = pad2(target.getMinutes());

    if (l === 'en') {
      const h12 = h24 % 12 || 12;
      const ampm = h24 >= 12 ? 'PM' : 'AM';
      const time12 = `${h12}:${min} ${ampm}`;
      if (isSameDay) return time12;
      return `${EN_WEEKDAYS[target.getDay()]}, ${EN_MONTHS[target.getMonth()]} ${target.getDate()}, ${time12}`;
    }

    const time24 = `${pad2(h24)}:${min}`;
    if (isSameDay) return time24;
    const month = target.getMonth() + 1;
    const day = target.getDate();
    const wd = target.getDay();
    if (l === 'ja') return `${month}/${day}(${JA_WEEKDAYS[wd]}) ${time24}`;
    if (l === 'zh-TW' || l === 'yue') return `${month}/${day} ${ZH_TW_WEEKDAYS[wd]} ${time24}`;
    return `${month}/${day} ${ZH_CN_WEEKDAYS[wd]} ${time24}`;
  }

  function getQuotaChatCardStrings(lang = 'zh-CN', mode = 'continue') {
    const l = resolveLang(lang);
    const isRetry = mode === 'retry';
    const fb = CHAT_CARD_LABELS[l] || CHAT_CARD_LABELS['zh-CN'];
    return {
      defaultTitle: fb.defaultTitle,
      checkboxLabel: isRetry ? fb.retryCheckboxLabel : fb.checkboxLabel,
      tryAgain: fb.tryAgain,
      openUsage: fb.openUsage,
      verifying: isRetry ? fb.retryVerifying : fb.verifying,
      resetHint: (resetAtMs, nowMs = Date.now()) => {
        const targetNum = Number(resetAtMs);
        const nowNum = Number(nowMs);
        if (!Number.isFinite(targetNum) || targetNum <= 0 || !Number.isFinite(nowNum)) return '';
        const clock = formatResumeClockTime(targetNum, nowNum, l);
        if (!clock) return '';
        const t = new Date(targetNum);
        const n = new Date(nowNum);
        const isSameDay =
          t.getFullYear() === n.getFullYear() &&
          t.getMonth() === n.getMonth() &&
          t.getDate() === n.getDate();
        return fb.resetHint(clock, isSameDay);
      },
      armedStatus: (targetAtMs, nowMs = Date.now()) => {
        const remainingMs = Math.max(0, Number(targetAtMs || 0) - Number(nowMs || 0));
        const clock = formatResumeClockTime(targetAtMs, nowMs, l);
        const countdown = formatCountdown(remainingMs, l);
        return isRetry ? fb.retryArmedStatus(clock, countdown) : fb.armedStatus(clock, countdown);
      },
      backoffStatus: (attemptNumber, targetAtMs, nowMs = Date.now(), maxAttempts = RETRY_BACKOFF_OFFSETS_MS.length) => {
        const remainingMs = Math.max(0, Number(targetAtMs || 0) - Number(nowMs || 0));
        const clock = formatResumeClockTime(targetAtMs, nowMs, l);
        const countdown = formatCountdown(remainingMs, l);
        const k = Math.max(1, Math.round(Number(attemptNumber) || 1));
        const total = Math.max(k, Math.round(Number(maxAttempts) || RETRY_BACKOFF_OFFSETS_MS.length));
        return isRetry ? fb.retryBackoffStatus(k, total, clock, countdown) : fb.backoffStatus(k, total, clock, countdown);
      },
      slimSummary: (resetAtMs, nowMs = Date.now()) => {
        const targetNum = Number(resetAtMs);
        const nowNum = Number(nowMs);
        if (!Number.isFinite(targetNum) || targetNum <= 0 || !Number.isFinite(nowNum)) return '';
        const clock = formatResumeClockTime(targetNum, nowNum, l);
        if (!clock) return '';
        const t = new Date(targetNum);
        const n = new Date(nowNum);
        const isSameDay =
          t.getFullYear() === n.getFullYear() &&
          t.getMonth() === n.getMonth() &&
          t.getDate() === n.getDate();
        return fb.slimSummary(clock, isSameDay);
      },
    };
  }

  function getQuotaResumePrompt(lang = 'zh-CN') {
    const l = resolveLang(lang);
    return RESUME_PROMPTS[l] || RESUME_PROMPTS['zh-CN'];
  }

  function getQuotaRetryStrings(lang = 'zh-CN', uiStrings = null, mode = 'retry') {
    const l = resolveLang(lang);
    const isContinue = mode === 'continue';
    const fb = isContinue ? CONTINUE_LABELS[l] || CONTINUE_LABELS['zh-CN'] : FALLBACK_LABELS[l] || FALLBACK_LABELS['zh-CN'];
    const idleKey = isContinue ? 'quotaAutoContinueLabel' : 'quotaAutoRetryLabel';
    const tipKey = isContinue ? 'quotaAutoContinueTooltip' : 'quotaAutoRetryTooltip';
    const armedKey = isContinue ? 'quotaAutoContinueArmed' : 'quotaAutoRetryArmed';
    const backoffKey = isContinue ? 'quotaAutoContinueBackoff' : 'quotaAutoRetryBackoff';
    const verifyingKey = isContinue ? 'quotaAutoContinueVerifying' : 'quotaAutoRetryVerifying';

    return {
      idle: (uiStrings && typeof uiStrings[idleKey] === 'string' && uiStrings[idleKey]) || fb.idle,
      tooltip: (uiStrings && typeof uiStrings[tipKey] === 'string' && uiStrings[tipKey]) || fb.tooltip,
      verifying: (uiStrings && typeof uiStrings[verifyingKey] === 'string' && uiStrings[verifyingKey]) || fb.verifying,
      resumePrompt: getQuotaResumePrompt(l),
      armed: (remainingMs) => {
        const countdown = formatCountdown(remainingMs, l);
        if (uiStrings && typeof uiStrings[armedKey] === 'function') {
          return uiStrings[armedKey](countdown);
        }
        return fb.armed(countdown);
      },
      backoff: (attemptNumber, remainingMs, maxAttempts = RETRY_BACKOFF_OFFSETS_MS.length) => {
        const countdown = formatCountdown(remainingMs, l);
        const k = Math.max(1, Math.round(Number(attemptNumber) || 1));
        const total = Math.max(k, Math.round(Number(maxAttempts) || RETRY_BACKOFF_OFFSETS_MS.length));
        if (uiStrings && typeof uiStrings[backoffKey] === 'function') {
          return uiStrings[backoffKey](k, total, countdown);
        }
        return fb.backoff(k, total, countdown);
      },
    };
  }

  // ── DOM Inspection & Banner / Card Detection Helpers ────────────────────

  function isQuotaRetryOwnNode(node) {
    if (!node || node.nodeType !== 1) return false;
    if (
      node.classList &&
      typeof node.classList.contains === 'function' &&
      (node.classList.contains(WRAP_CLASS) || node.classList.contains(CHAT_CARD_CLASS))
    ) {
      return true;
    }
    const cls = typeof node.className === 'string' ? node.className : '';
    if (cls) {
      const parts = cls.split(/\s+/);
      if (parts.includes(WRAP_CLASS) || parts.includes(CHAT_CARD_CLASS)) return true;
    }
    if (
      typeof node.getAttribute === 'function' &&
      (node.getAttribute('data-ag-cs-quota-retry') || node.getAttribute('data-ag-cs-quota-chat-card'))
    ) {
      return true;
    }
    return false;
  }

  /**
   * Read native banner text while excluding our own injected auto-retry widget
   * so our ticking countdown never feeds back into duration parsing.
   * Concatenates adjacent text nodes directly so React JSX `{m}:{s}` stays `03:20`
   * while separating distinct element siblings with a space.
   */
  function extractBannerTextWithoutOwnNodes(el) {
    if (!el) return '';
    const chunks = [];
    let pendingSep = false;
    const pushText = (txt) => {
      if (!txt) return;
      if (pendingSep && chunks.length > 0) {
        const prev = chunks[chunks.length - 1];
        if (prev && !/\s$/.test(prev) && !/^\s/.test(txt)) {
          chunks.push(' ');
        }
      }
      pendingSep = false;
      chunks.push(txt);
    };
    const walk = (node) => {
      if (!node) return;
      if (node.nodeType === 3) {
        if (node.textContent) pushText(node.textContent);
        return;
      }
      if (node.nodeType === 1) {
        if (isQuotaRetryOwnNode(node)) return;
        if (chunks.length > 0) pendingSep = true;
        const ownDesc = Object.getOwnPropertyDescriptor(node, 'textContent');
        if (ownDesc && typeof ownDesc.value === 'string' && ownDesc.value) {
          pushText(ownDesc.value);
        }
        const children = node.childNodes && node.childNodes.length ? node.childNodes : node.children;
        if (children && children.length) {
          for (let i = 0; i < children.length; i += 1) {
            walk(children[i]);
          }
          if (chunks.length > 0) pendingSep = true;
          return;
        }
        if ((!ownDesc || typeof ownDesc.value !== 'string') && typeof node.textContent === 'string' && node.textContent) {
          pushText(node.textContent);
        }
        if (chunks.length > 0) pendingSep = true;
      }
    };
    walk(el);
    return chunks.join('').replace(/\s+/g, ' ').trim();
  }

  function hasExcludedDescendant(el) {
    if (!el || typeof el.querySelector !== 'function') return false;
    return Boolean(el.querySelector(EXCLUDED_DESCENDANT_SELECTOR));
  }

  function isExcludedQuotaCardContext(el) {
    if (!el || el.nodeType !== 1) return true;
    if (isQuotaRetryOwnNode(el)) return true;
    if (typeof el.closest === 'function') {
      if (el.closest(EXCLUDED_CONTEXT_SELECTOR)) return true;
    }
    return false;
  }

  function hasRetryButtonInside(el) {
    if (!el || typeof el.querySelectorAll !== 'function') return false;
    const buttons = el.querySelectorAll('button');
    for (let i = 0; i < buttons.length; i += 1) {
      if (isRetryButton(buttons[i])) return true;
    }
    return false;
  }

  /**
   * Walk upward from a Retry button to find the tightest enclosing quota-exhausted banner element (Type A).
   * Returns { banner, bannerText, durationMs, resetAt, resetKind } or null.
   */
  function findQuotaBannerForRetryButton(retryBtn, boundaryEl = null, opts = {}) {
    if (!retryBtn || !isRetryButton(retryBtn)) return null;
    if (isExcludedQuotaCardContext(retryBtn)) return null;
    const allowZeroDuration = Boolean(opts && opts.allowZeroDuration);
    const nowMs = opts && Number.isFinite(Number(opts.nowMs)) ? Number(opts.nowMs) : Date.now();
    let cur = retryBtn.parentElement;
    for (let depth = 0; cur && depth < MAX_BANNER_ANCESTOR_DEPTH; depth += 1) {
      if (cur === boundaryEl) break;
      const tag = cur.tagName;
      if (tag === 'BODY' || tag === 'HTML' || tag === 'MAIN') break;
      const tid = typeof cur.getAttribute === 'function' ? cur.getAttribute('data-testid') : '';
      if (tid === 'conversation-view' || tid === 'agent-input-box') break;
      if (hasExcludedDescendant(cur)) break;

      const bannerText = extractBannerTextWithoutOwnNodes(cur);
      if (bannerText.length > MAX_BANNER_TEXT_LEN) break;
      if (isQuotaExhaustedText(bannerText)) {
        const info = parseResetInfo(bannerText, nowMs);
        if (info !== null || allowZeroDuration) {
          return {
            banner: cur,
            bannerText,
            durationMs: info ? info.durationMs : null,
            resetAt: info ? info.resetAt : 0,
            resetKind: info ? info.kind : null,
          };
        }
      }
      cur = cur.parentElement;
    }
    return null;
  }

  function resolveTypeBActionRow(card, actionBtn) {
    let row = actionBtn.parentElement;
    if (!row || row === card) return { actionRow: row || card, anchorBtn: actionBtn };
    const countActions = (el) => {
      if (!el || typeof el.querySelectorAll !== 'function') return 0;
      const btns = el.querySelectorAll('button, a');
      let n = 0;
      for (let i = 0; i < btns.length; i += 1) {
        if (isQuotaLimitActionButton(btns[i])) n += 1;
      }
      return n;
    };
    // If actionBtn is wrapped in a single-button span/div inside a flex row that holds both View plans & Enable overages,
    // step up one level so our checkbox mounts cleanly at the start of the shared action row.
    if (countActions(row) === 1 && row.parentElement && row.parentElement !== card) {
      const parentRow = row.parentElement;
      if (countActions(parentRow) >= 2 && !isQuotaExhaustedText(extractBannerTextWithoutOwnNodes(parentRow))) {
        row = parentRow;
      }
    }
    let anchorBtn = actionBtn;
    if (row.children && row.children.length) {
      for (let i = 0; i < row.children.length; i += 1) {
        const ch = row.children[i];
        if (!isQuotaRetryOwnNode(ch)) {
          anchorBtn = ch;
          break;
        }
      }
    }
    return { actionRow: row, anchorBtn };
  }

  function findTypeBCloseButton(card, actionRow) {
    if (!card || typeof card.querySelectorAll !== 'function') return null;
    const buttons = card.querySelectorAll('button');
    for (let i = 0; i < buttons.length; i += 1) {
      const btn = buttons[i];
      if (!btn || isQuotaRetryOwnNode(btn)) continue;
      if (isQuotaCardCloseButton(btn)) return btn;
    }
    // Fallback: a single icon-only button outside the action row (typical top-right × button).
    for (let i = 0; i < buttons.length; i += 1) {
      const btn = buttons[i];
      if (!btn || isQuotaRetryOwnNode(btn) || isQuotaLimitActionButton(btn) || isRetryButton(btn)) continue;
      if (actionRow && typeof actionRow.contains === 'function' && actionRow.contains(btn)) continue;
      const txt = String(btn.textContent || '').trim();
      if (!txt || txt.length <= 2) return btn;
    }
    return null;
  }

  function findTypeAUpgradeButton(banner, retryBtn) {
    if (!banner || typeof banner.querySelectorAll !== 'function') return null;
    const candidates = banner.querySelectorAll('button, a');
    const upgradeRe = /^(?:upgrade(?:\s+plan)?|view\s+plans?|open\s+usage(?:\s+settings)?|升级|升級|升级订阅|升級訂閱|查看套餐|檢視方案|睇下方案|プランを見る|アップグレード)$/i;
    for (let i = 0; i < candidates.length; i += 1) {
      const btn = candidates[i];
      if (!btn || btn === retryBtn || isQuotaRetryOwnNode(btn) || isRetryButton(btn) || isQuotaCardCloseButton(btn)) {
        continue;
      }
      const txt = String(btn.textContent || '').replace(/\s+/g, ' ').trim();
      const aria = typeof btn.getAttribute === 'function' ? String(btn.getAttribute('aria-label') || '').trim() : '';
      if (isViewPlansButton(btn) || upgradeRe.test(txt) || upgradeRe.test(aria)) {
        return btn;
      }
    }
    return null;
  }

  function findTypeACloseButton(banner, retryBtn) {
    return findTypeBCloseButton(banner, retryBtn?.parentElement || null);
  }

  /**
   * Walk upward from a Type B action button (`View plans` / `Enable overages` / localized variants)
   * to find the enclosing floating quota-limit card (WITHOUT a native Retry button).
   * Strictly excludes composer input, `<pre>`, `<code>`, `[data-testid="agent-response"]`,
   * `[data-testid="user-message"]`, `[data-step-rows="true"]`, and OPT_OUT prose.
   */
  function findQuotaLimitCardForActionButton(actionBtn, boundaryEl = null, opts = {}) {
    if (!actionBtn || !isQuotaLimitActionButton(actionBtn)) return null;
    if (isExcludedQuotaCardContext(actionBtn)) return null;
    const allowZeroDuration = Boolean(opts && opts.allowZeroDuration);
    const nowMs = opts && Number.isFinite(Number(opts.nowMs)) ? Number(opts.nowMs) : Date.now();
    let cur = actionBtn.parentElement;
    for (let depth = 0; cur && depth < MAX_BANNER_ANCESTOR_DEPTH; depth += 1) {
      if (cur === boundaryEl) break;
      const tag = cur.tagName;
      if (tag === 'BODY' || tag === 'HTML' || tag === 'MAIN') break;
      const tid = typeof cur.getAttribute === 'function' ? cur.getAttribute('data-testid') : '';
      if (tid === 'conversation-view' || tid === 'agent-input-box') break;
      if (isExcludedQuotaCardContext(cur) || hasExcludedDescendant(cur)) break;

      const bannerText = extractBannerTextWithoutOwnNodes(cur);
      if (bannerText.length > MAX_BANNER_TEXT_LEN) break;
      if (isQuotaExhaustedText(bannerText)) {
        // Type A handles cards that already have a native Retry button.
        if (hasRetryButtonInside(cur)) return null;
        const info = parseResetInfo(bannerText, nowMs);
        if (info !== null || allowZeroDuration) {
          const { actionRow, anchorBtn } = resolveTypeBActionRow(cur, actionBtn);
          const closeBtn = findTypeBCloseButton(cur, actionRow);
          return {
            card: cur,
            banner: cur,
            actionRow,
            anchorBtn,
            closeBtn,
            bannerText,
            durationMs: info ? info.durationMs : null,
            resetAt: info ? info.resetAt : 0,
            resetKind: info ? info.kind : null,
          };
        }
      }
      cur = cur.parentElement;
    }
    return null;
  }

  /**
   * Scan a conversation container for deduplicated Type B floating quota-limit cards.
   */
  function findQuotaLimitCards(rootEl, opts = {}) {
    if (!rootEl || typeof rootEl.querySelectorAll !== 'function') return [];
    const candidates = rootEl.querySelectorAll('button, a');
    const seen = new Set();
    const hits = [];
    for (let i = 0; i < candidates.length; i += 1) {
      const btn = candidates[i];
      if (!btn || !isQuotaLimitActionButton(btn)) continue;
      const hit = findQuotaLimitCardForActionButton(btn, rootEl, opts);
      if (!hit || seen.has(hit.card)) continue;
      seen.add(hit.card);
      hits.push(hit);
    }
    return hits;
  }

  function isViewPlansButton(btn) {
    if (!btn || (btn.tagName !== 'BUTTON' && btn.tagName !== 'A')) return false;
    const label = String(btn.textContent || '').replace(/\s+/g, ' ').trim();
    if (label && VIEW_PLANS_BUTTON_RE.test(label)) return true;
    const aria = typeof btn.getAttribute === 'function' ? String(btn.getAttribute('aria-label') || '').trim() : '';
    return Boolean(aria && VIEW_PLANS_BUTTON_RE.test(aria));
  }

  function findTypeBViewPlansButton(card, actionRow) {
    const scope = actionRow && typeof actionRow.querySelectorAll === 'function' ? actionRow : card;
    if (scope && typeof scope.querySelectorAll === 'function') {
      const btns = scope.querySelectorAll('button, a');
      for (let i = 0; i < btns.length; i += 1) {
        const btn = btns[i];
        if (!btn || isQuotaRetryOwnNode(btn)) continue;
        if (isViewPlansButton(btn)) return btn;
      }
    }
    if (scope !== card && card && typeof card.querySelectorAll === 'function') {
      const btns = card.querySelectorAll('button, a');
      for (let i = 0; i < btns.length; i += 1) {
        const btn = btns[i];
        if (!btn || isQuotaRetryOwnNode(btn)) continue;
        if (isViewPlansButton(btn)) return btn;
      }
    }
    return null;
  }

  function extractTypeBCardTitle(card, actionRow, closeBtn) {
    if (!card || typeof card.querySelectorAll !== 'function') return '';
    const candidates = card.querySelectorAll('h1, h2, h3, h4, h5, h6, strong, span, div, p');
    let firstShortFallback = '';
    for (let i = 0; i < candidates.length; i += 1) {
      const el = candidates[i];
      if (!el || el === card || el === actionRow || el === closeBtn) continue;
      if (isQuotaRetryOwnNode(el)) continue;
      if (el.tagName === 'BUTTON' || el.tagName === 'A') continue;
      if (actionRow && typeof actionRow.contains === 'function' && actionRow.contains(el)) continue;
      if (closeBtn && typeof closeBtn.contains === 'function' && closeBtn.contains(el)) continue;
      // Skip wrapper containers that contain actionRow, buttons, or multiple text blocks
      if (actionRow && typeof el.contains === 'function' && el.contains(actionRow)) continue;
      if (typeof el.querySelector === 'function' && el.querySelector('button, a, p')) continue;
      const txt = extractBannerTextWithoutOwnNodes(el);
      if (!txt || txt.length < 2 || txt.length > 64) continue;
      if (isQuotaLimitActionButtonText(txt) || isRetryButtonText(txt)) continue;
      if (parseResetInfo(txt) !== null) continue;
      if (QUOTA_TITLE_HINT_RE.test(txt)) return txt;
      if (!firstShortFallback) firstShortFallback = txt;
    }
    return firstShortFallback;
  }

  return {
    RETRY_BACKOFF_OFFSETS_MS,
    DEFAULT_SAFETY_BUFFER_MS,
    VERIFY_WINDOW_MS,
    PAST_GRACE_MS,
    REANCHOR_MIN_LATER_MS,
    MIN_DURATION_MS,
    MAX_DURATION_MS,
    MAX_TIMEOUT_CHUNK_MS,
    TICK_INTERVAL_MS,
    TARGET_DRIFT_TOLERANCE_MS,
    WRAP_CLASS,
    CHAT_CARD_CLASS,
    RESUME_PROMPTS,
    parseDurationSnippetMs,
    parseAbsoluteTimestampMs,
    parseResetInfo,
    parseResetTargetMs,
    parseResetDurationMs,
    isQuotaExhaustedText,
    isRetryButtonText,
    isRetryButton,
    isQuotaLimitActionButtonText,
    isQuotaLimitActionButton,
    isViewPlansButton,
    isQuotaCardCloseButton,
    isExcludedQuotaCardContext,
    isQuotaRetryOwnNode,
    computeTargetAt,
    reconcileTargetAt,
    createBackoffState,
    armBackoff,
    markBackoffFired,
    advanceBackoffAfterFailure,
    reanchorBackoffIfLater,
    completeBackoff,
    disarmBackoff,
    clampTimeoutDelay,
    formatCountdown,
    formatResumeClockTime,
    getQuotaResumePrompt,
    getQuotaRetryStrings,
    getQuotaChatCardStrings,
    extractBannerTextWithoutOwnNodes,
    findQuotaBannerForRetryButton,
    findQuotaLimitCardForActionButton,
    findQuotaLimitCards,
    findTypeBViewPlansButton,
    findTypeAUpgradeButton,
    findTypeACloseButton,
    extractTypeBCardTitle,
  };
});
