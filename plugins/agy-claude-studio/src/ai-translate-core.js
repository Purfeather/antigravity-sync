// Zero-dependency AI Studio (BYOK) translation engine & isolated key storage for Claude Studio.
// Node-only (watcher CDP bridge + studio sidecar). Never bundled or injected into renderer pages.
const { createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cdp = require('./cdp.js');

const MAX_TRANSLATE_TEXT_LEN = 12000;
const MAX_CUSTOM_PROMPT_LEN = 500;
const TRANSLATE_CACHE_MAX = 200;
const DEFAULT_TIMEOUT_MS = 9500;

const AI_TRANSLATE_MODELS = [
  {
    id: 'gemma-4-26b-a4b-it',
    label: 'Gemma 4 26B MoE',
    quota: '30 RPM / 14.4K RPD',
    role: '思考摘要默认主力',
    description: 'Gemma 4 26B MoE · 30 RPM / 14.4K RPD，思考摘要默认主力',
  },
  {
    id: 'gemma-4-31b-it',
    label: 'Gemma 4 31B',
    quota: '30 RPM / 14.4K RPD',
    role: '高精度备用',
    description: 'Gemma 4 31B · 30 RPM / 14.4K RPD，高精度备用',
  },
  {
    id: 'gemini-3.5-flash-lite',
    label: 'Gemini 3.5 Flash Lite',
    quota: '15 RPM / 250K TPM / 500 RPD',
    role: '长文默认主力',
    description: 'Gemini 3.5 Flash Lite · 15 RPM / 250K TPM / 500 RPD，长文默认主力',
  },
  {
    id: 'gemini-3.1-flash-lite',
    label: 'Gemini 3.1 Flash Lite',
    quota: '15 RPM / 250K TPM / 500 RPD',
    role: '长文备用',
    description: 'Gemini 3.1 Flash Lite · 15 RPM / 250K TPM / 500 RPD',
  },
];

const DEFAULT_AI_TRANSLATE_CONFIG = {
  apiKey: '',
  model: 'gemma-4-26b-a4b-it',
  fallbackModel: 'gemma-4-31b-it',
  longTextModel: 'gemini-3.5-flash-lite',
  customPrompt: '',
};

const translateCache = new Map();
const inFlightRequests = new Map();

function isUnresolvedVar(raw) {
  const s = String(raw || '').trim();
  return !s || s.includes('${');
}

function resolveAiTranslateDataDir(env = process.env, fallbackDir = null) {
  const testOverride = String(env?.AGY_CLAUDE_STUDIO_AI_TRANSLATE_DATA_DIR || '').trim();
  if (!isUnresolvedVar(testOverride)) {
    return path.resolve(testOverride);
  }
  const cdpResolved = cdp.resolvePluginDataDir(env);
  if (cdpResolved) {
    return cdpResolved;
  }
  if (fallbackDir !== undefined && fallbackDir !== null && fallbackDir !== '') {
    if (typeof fallbackDir !== 'string') {
      throw new TypeError(`Expected fallbackDir to be a string, got ${typeof fallbackDir}`);
    }
    return path.resolve(fallbackDir);
  }
  return path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'agy-claude-studio');
}

function getAiTranslateConfigPath(dataDir) {
  if (dataDir !== undefined && dataDir !== null && dataDir !== '' && typeof dataDir !== 'string') {
    throw new TypeError(`Expected dataDir to be a string, got ${typeof dataDir}`);
  }
  const dir = dataDir ? path.resolve(dataDir) : resolveAiTranslateDataDir();
  return path.join(dir, 'ai-translate.json');
}

function sanitizeApiKey(raw) {
  if (raw === undefined || raw === null) return '';
  return String(raw).replace(/[\r\n\0]/g, '').trim().slice(0, 512);
}

function sanitizeModelId(raw, fallback) {
  const s = typeof raw === 'string' ? raw.trim().slice(0, 128) : '';
  if (!s || !/^[a-zA-Z0-9._-]+$/.test(s)) return fallback;
  return s;
}

function sanitizeOptionalModelId(raw, fallback) {
  if (raw === '' || raw === null) return '';
  if (typeof raw !== 'string') return fallback;
  const s = raw.trim().slice(0, 128);
  if (!s) return '';
  if (!/^[a-zA-Z0-9._-]+$/.test(s)) return fallback;
  return s;
}

function sanitizeCustomPrompt(raw) {
  if (raw === undefined || raw === null) return '';
  return String(raw)
    .replace(/\r\n/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .trim()
    .slice(0, MAX_CUSTOM_PROMPT_LEN);
}

function cloneDefaultConfig() {
  return { ...DEFAULT_AI_TRANSLATE_CONFIG };
}

function sanitizeAiTranslateConfig(raw, base = DEFAULT_AI_TRANSLATE_CONFIG) {
  const safeBase = base && typeof base === 'object' ? base : DEFAULT_AI_TRANSLATE_CONFIG;
  const out = {
    apiKey: sanitizeApiKey(safeBase.apiKey),
    model: sanitizeModelId(safeBase.model, DEFAULT_AI_TRANSLATE_CONFIG.model),
    fallbackModel: sanitizeOptionalModelId(safeBase.fallbackModel, DEFAULT_AI_TRANSLATE_CONFIG.fallbackModel),
    longTextModel: sanitizeModelId(safeBase.longTextModel, DEFAULT_AI_TRANSLATE_CONFIG.longTextModel),
    customPrompt: sanitizeCustomPrompt(safeBase.customPrompt),
  };
  if (!raw || typeof raw !== 'object') return out;

  if (Object.prototype.hasOwnProperty.call(raw, 'apiKey')) {
    out.apiKey = sanitizeApiKey(raw.apiKey);
  }
  if (Object.prototype.hasOwnProperty.call(raw, 'model')) {
    out.model = sanitizeModelId(raw.model, out.model);
  }
  if (Object.prototype.hasOwnProperty.call(raw, 'fallbackModel')) {
    out.fallbackModel = sanitizeOptionalModelId(raw.fallbackModel, out.fallbackModel);
  }
  if (Object.prototype.hasOwnProperty.call(raw, 'longTextModel')) {
    out.longTextModel = sanitizeModelId(raw.longTextModel, out.longTextModel);
  }
  if (Object.prototype.hasOwnProperty.call(raw, 'customPrompt')) {
    out.customPrompt = sanitizeCustomPrompt(raw.customPrompt);
  }
  return out;
}

function privateAiTranslateDir(filePath) {
  const dir = path.dirname(filePath);
  if (fs.lstatSync(dir).isSymbolicLink()) throw new Error('Invalid AI translate directory');
  if (process.platform !== 'win32' && (fs.statSync(dir).mode & 0o777) !== 0o700) {
    fs.chmodSync(dir, 0o700);
  }
}

function readAiTranslateConfig(dataDir, { strict = false } = {}) {
  const filePath = getAiTranslateConfigPath(dataDir);
  let fd;
  try {
    if (!fs.lstatSync(filePath).isFile()) throw new Error('Invalid AI translate settings file');
    privateAiTranslateDir(filePath);
    fd = fs.openSync(filePath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1) throw new Error('Invalid AI translate settings file');
    if (process.platform !== 'win32' && (stat.mode & 0o777) !== 0o600) {
      fs.fchmodSync(fd, 0o600);
    }
    const raw = JSON.parse(fs.readFileSync(fd, 'utf8'));
    return sanitizeAiTranslateConfig(raw, DEFAULT_AI_TRANSLATE_CONFIG);
  } catch (error) {
    if (strict && (error.code !== 'ENOENT' || fd !== undefined)) {
      throw new Error('Could not read AI translate settings');
    }
    return cloneDefaultConfig();
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function writeAiTranslateConfig(dataDir, raw, mergeExisting = true) {
  const filePath = getAiTranslateConfigPath(dataDir);
  const base = mergeExisting ? readAiTranslateConfig(dataDir, { strict: true }) : DEFAULT_AI_TRANSLATE_CONFIG;
  const sanitized = sanitizeAiTranslateConfig(raw, base);
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  privateAiTranslateDir(filePath);
  const tempPath = `${filePath}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tempPath, JSON.stringify(sanitized, null, 2) + '\n', {
      encoding: 'utf8',
      mode: 0o600,
      flag: 'wx',
    });
    fs.renameSync(tempPath, filePath);
  } finally {
    try {
      fs.unlinkSync(tempPath);
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }
  return { config: sanitized, path: filePath };
}

function maskApiKey(key) {
  const s = sanitizeApiKey(key);
  if (!s) return '';
  if (s.length <= 4) return '••••';
  if (s.length <= 10) return `${s.slice(0, 2)}••••${s.slice(-2)}`;
  return `${s.slice(0, 6)}••••${s.slice(-4)}`;
}

function resolveEffectiveApiKey(config, env = process.env) {
  const storedKey = sanitizeApiKey(config?.apiKey);
  const envKey = sanitizeApiKey(env?.GEMINI_API_KEY || env?.GOOGLE_API_KEY || '');
  const apiKey = storedKey || envKey;
  return {
    apiKey,
    storedKey,
    envKey,
    hasKey: Boolean(apiKey),
    hasEnvKey: Boolean(!storedKey && envKey),
  };
}

function toPublicAiTranslateConfig(config, env = process.env) {
  const safe = sanitizeAiTranslateConfig(config, DEFAULT_AI_TRANSLATE_CONFIG);
  const keyInfo = resolveEffectiveApiKey(safe, env);
  return {
    hasKey: keyInfo.hasKey,
    keyMasked: maskApiKey(keyInfo.apiKey),
    hasEnvKey: keyInfo.hasEnvKey,
    model: safe.model,
    fallbackModel: safe.fallbackModel,
    longTextModel: safe.longTextModel,
    customPrompt: safe.customPrompt,
  };
}

function buildModelChain(config, scene = 'thought') {
  const safe = sanitizeAiTranslateConfig(config, DEFAULT_AI_TRANSLATE_CONFIG);
  // Strict WYSIWYG fallback chain: never silently invoke models the user did not select for this scene.
  const rawList =
    scene === 'long'
      ? [safe.longTextModel, safe.fallbackModel]
      : [safe.model, safe.fallbackModel];
  const out = [];
  const seen = new Set();
  for (const item of rawList) {
    if (!item || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

function resolveTargetLanguageName(targetLang) {
  const code = String(targetLang || 'zh-CN').trim();
  const map = {
    'zh-CN': 'Simplified Chinese (简体中文)',
    'zh-TW': 'Traditional Chinese (繁體中文)',
    yue: 'Cantonese Traditional Chinese (粵語繁體)',
    en: 'English',
    ja: 'Japanese (日本語)',
    ko: 'Korean (한국어)',
  };
  return map[code] || code || 'Simplified Chinese (简体中文)';
}

function resolveGoogleGtxTargetLang(targetLang) {
  const code = String(targetLang || 'zh-CN').trim();
  if (code === 'yue') return 'zh-TW';
  return code || 'zh-CN';
}

function buildTranslationPrompt(text, targetLang, scene = 'thought', customPrompt = '') {
  const langName = resolveTargetLanguageName(targetLang);
  const contextLine =
    scene === 'long'
      ? '- Context: Software release notes, plugin documentation, or technical UI copy. Use clear, natural, idiomatic terminology in the target language and avoid stiff literal translation.'
      : '- Context: Reasoning summary of an AI assistant working on software, research, or productivity tasks. Translate naturally and concisely into the target language\'s professional register, preferring domain-appropriate meanings over stiff dictionary/word-for-word translation and avoiding redundant phrasing.';
  const rules = [
    `Translate the following text into ${langName}.`,
    'Rules:',
    contextLine,
    '- Preserve all code identifiers, symbol names, file paths, CLI commands, URLs, and Markdown formatting/paragraphs.',
  ];
  const safeCustom = sanitizeCustomPrompt(customPrompt);
  if (safeCustom) {
    rules.push(`- User style/glossary preference: ${safeCustom}`);
  }
  rules.push('- Output only the translated text directly without any preamble, notes, or explanations.');
  rules.push('');
  rules.push(text);
  return rules.join('\n');
}

function redactSecret(message, secret) {
  const raw = String(message || '');
  if (!secret) return raw;
  return raw.split(secret).join('[REDACTED]');
}

function buildCacheKey({ modelChain, targetLang, scene = 'thought', customPrompt = '', text, apiKey }) {
  const authScope = apiKey
    ? createHash('sha256').update(apiKey).digest('hex').slice(0, 8)
    : 'noauth';
  return createHash('sha256')
    .update(`${authScope}\0${scene}\0${modelChain.join(',')}\0${targetLang}\0${customPrompt}\0${text}`)
    .digest('hex');
}

function getCachedTranslation(cacheKey) {
  if (!translateCache.has(cacheKey)) return null;
  const entry = translateCache.get(cacheKey);
  translateCache.delete(cacheKey);
  translateCache.set(cacheKey, entry);
  return entry;
}

function setCachedTranslation(cacheKey, value) {
  if (translateCache.has(cacheKey)) {
    translateCache.delete(cacheKey);
  } else if (translateCache.size >= TRANSLATE_CACHE_MAX) {
    const oldestKey = translateCache.keys().next().value;
    if (oldestKey !== undefined) translateCache.delete(oldestKey);
  }
  translateCache.set(cacheKey, value);
}

function clearTranslateCache() {
  translateCache.clear();
  inFlightRequests.clear();
}

async function fetchWithTimeout(fetchImpl, url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('timeout')), timeoutMs);
  try {
    return await fetchImpl(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function buildThinkingConfigForModel(modelId) {
  const id = String(modelId || '').toLowerCase();
  if (/^gemma-4\b|^gemini-3\b|^gemini-4\b/.test(id)) {
    return { includeThoughts: false, thinkingLevel: 'MINIMAL' };
  }
  if (/^gemini-2\.5\b/.test(id)) {
    return { includeThoughts: false, thinkingBudget: 0 };
  }
  return null;
}

function extractAnswerTextFromParts(parts) {
  if (!Array.isArray(parts)) return '';
  // Strictly ignore reasoning/thought parts (`part.thought === true`) so Gemma 4 / Gemini
  // internal chain-of-thought drafts never leak into the translation output.
  const nonThought = parts
    .filter((p) => p && p.thought !== true && typeof p.text === 'string')
    .map((p) => p.text)
    .join('')
    .trim();
  return nonThought;
}

async function callGeminiModel({ modelId, apiKey, prompt, fetchImpl, timeoutMs }) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelId)}:generateContent`;
  const thinkingConfig = buildThinkingConfigForModel(modelId);

  const sendOnce = async (withThinkingConfig) => {
    const generationConfig = { temperature: 0.2 };
    if (withThinkingConfig && thinkingConfig) {
      generationConfig.thinkingConfig = thinkingConfig;
    }
    return fetchWithTimeout(
      fetchImpl,
      url,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify({
          contents: [
            {
              role: 'user',
              parts: [{ text: prompt }],
            },
          ],
          generationConfig,
        }),
      },
      timeoutMs
    );
  };

  let res = await sendOnce(true);
  if (res && res.status === 400 && thinkingConfig) {
    // Graceful retry without thinkingConfig if a model endpoint rejects thinkingLevel/thinkingBudget.
    res = await sendOnce(false);
  }

  if (!res || !res.ok) {
    const status = res?.status || 0;
    const err = new Error(`http_${status}`);
    err.status = status;
    err.reason = `http_${status}`;
    throw err;
  }

  const data = await res.json();
  const parts = data?.candidates?.[0]?.content?.parts;
  const translated = extractAnswerTextFromParts(parts);
  if (!translated) {
    const err = new Error('empty_response');
    err.reason = 'empty_response';
    throw err;
  }
  return translated;
}

const GTX_MAX_CHUNK_CHARS = 4200;

function splitTextForGoogleGtx(text, maxChars = GTX_MAX_CHUNK_CHARS) {
  const src = String(text || '').trim();
  if (!src || src.length <= maxChars) return src ? [src] : [];
  const paragraphs = src.split(/\n{2,}/);
  const chunks = [];
  let cur = '';
  const pushPiece = (piece) => {
    const p = String(piece || '').trim();
    if (!p) return;
    if (p.length > maxChars) {
      if (cur) {
        chunks.push(cur);
        cur = '';
      }
      let i = 0;
      while (i < p.length) {
        let end = Math.min(i + maxChars, p.length);
        if (end < p.length && end - 1 > i) {
          const hi = p.charCodeAt(end - 1);
          const lo = p.charCodeAt(end);
          // Never cut an astral character (UTF-16 surrogate pair) in half.
          if (hi >= 0xd800 && hi <= 0xdbff && lo >= 0xdc00 && lo <= 0xdfff) end -= 1;
        }
        chunks.push(p.slice(i, end));
        i = end;
      }
      return;
    }
    if (cur && cur.length + p.length + 2 > maxChars) {
      chunks.push(cur);
      cur = p;
    } else {
      cur = cur ? `${cur}\n\n${p}` : p;
    }
  };
  for (const para of paragraphs) {
    pushPiece(para);
  }
  if (cur) chunks.push(cur);
  return chunks;
}

async function callGoogleGtx({ text, targetLang, fetchImpl, timeoutMs }) {
  const tl = resolveGoogleGtxTargetLang(targetLang);
  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(tl)}&dt=t`;
  const chunks = splitTextForGoogleGtx(text, GTX_MAX_CHUNK_CHARS);
  if (!chunks.length) {
    throw new Error('gtx_empty_response');
  }
  const translatedChunks = [];
  for (const chunk of chunks) {
    const body = new URLSearchParams({ q: chunk }).toString();
    const res = await fetchWithTimeout(
      fetchImpl,
      url,
      {
        method: 'POST',
        credentials: 'omit',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
        },
        body,
      },
      timeoutMs
    );

    if (!res || !res.ok) {
      const status = res?.status || 0;
      throw new Error(`gtx_http_${status}`);
    }

    const data = await res.json();
    const segments = Array.isArray(data?.[0]) ? data[0] : [];
    const translated = segments
      .map((seg) => (Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : ''))
      .join('')
      .trim();
    if (!translated) {
      throw new Error('gtx_empty_response');
    }
    translatedChunks.push(translated);
  }
  return translatedChunks.join('\n\n');
}

function classifyErrorReason(err) {
  if (err?.reason) return err.reason;
  if (err?.name === 'AbortError' || /timeout/i.test(String(err?.message || ''))) return 'timeout';
  if (typeof err?.status === 'number' && err.status > 0) return `http_${err.status}`;
  return 'network_error';
}

async function executeTranslate({ text, targetLang, scene, config, apiKey, fetchImpl, timeoutMs }) {
  const startedAt = Date.now();
  const modelChain = buildModelChain(config, scene);
  const prompt = buildTranslationPrompt(text, targetLang, scene, config?.customPrompt || '');
  const failures = [];

  if (apiKey) {
    for (const modelId of modelChain) {
      try {
        const translatedText = await callGeminiModel({
          modelId,
          apiKey,
          prompt,
          fetchImpl,
          timeoutMs,
        });
        return {
          ok: true,
          translatedText,
          provider: 'ai-studio',
          modelUsed: modelId,
          cached: false,
          latencyMs: Math.max(0, Date.now() - startedAt),
          fallbackReason: failures.join('; '),
        };
      } catch (err) {
        failures.push(`${modelId}:${classifyErrorReason(err)}`);
      }
    }
  }

  const fallbackReason = apiKey ? failures.join('; ') : 'no_api_key';
  try {
    const translatedText = await callGoogleGtx({
      text,
      targetLang,
      fetchImpl,
      timeoutMs,
    });
    return {
      ok: true,
      translatedText,
      provider: 'google-gtx',
      modelUsed: 'google-gtx',
      cached: false,
      latencyMs: Math.max(0, Date.now() - startedAt),
      fallbackReason,
    };
  } catch (err) {
    const errMsg = redactSecret(err?.message || 'translate_failed', apiKey).slice(0, 200);
    return {
      ok: false,
      translatedText: '',
      provider: '',
      modelUsed: '',
      cached: false,
      latencyMs: Math.max(0, Date.now() - startedAt),
      fallbackReason,
      error: errMsg,
    };
  }
}

async function translateText({
  text,
  targetLang = 'zh-CN',
  scene = 'thought',
  force = false,
  pluginDataDir,
  configOverride,
  fetchImpl = typeof fetch === 'function' ? fetch : null,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  env = process.env,
} = {}) {
  if (typeof text !== 'string' || !text.trim()) {
    return {
      ok: true,
      translatedText: '',
      provider: '',
      modelUsed: '',
      cached: false,
      latencyMs: 0,
      fallbackReason: '',
    };
  }
  if (typeof fetchImpl !== 'function') {
    return {
      ok: false,
      translatedText: '',
      provider: '',
      modelUsed: '',
      cached: false,
      latencyMs: 0,
      fallbackReason: '',
      error: 'fetch_unavailable',
    };
  }

  const normalizedText = text.length > MAX_TRANSLATE_TEXT_LEN ? text.slice(0, MAX_TRANSLATE_TEXT_LEN) : text;
  const normalizedLang = String(targetLang || 'zh-CN').trim() || 'zh-CN';
  const normalizedScene = scene === 'long' ? 'long' : 'thought';
  const safeTimeout = Math.max(500, Math.min(60000, Number(timeoutMs) || DEFAULT_TIMEOUT_MS));

  const storedConfig = readAiTranslateConfig(pluginDataDir || resolveAiTranslateDataDir(env));
  const mergedConfig = configOverride && typeof configOverride === 'object'
    ? sanitizeAiTranslateConfig(configOverride, storedConfig)
    : storedConfig;
  const keyInfo = resolveEffectiveApiKey(mergedConfig, env);
  const modelChain = buildModelChain(mergedConfig, normalizedScene);
  const cacheKey = buildCacheKey({
    modelChain,
    targetLang: normalizedLang,
    scene: normalizedScene,
    customPrompt: mergedConfig.customPrompt || '',
    text: normalizedText,
    apiKey: keyInfo.apiKey,
  });

  const cached = force ? null : getCachedTranslation(cacheKey);
  if (cached) {
    return {
      ...cached,
      cached: true,
      latencyMs: 0,
    };
  }

  if (!force && inFlightRequests.has(cacheKey)) {
    return inFlightRequests.get(cacheKey);
  }

  const task = (async () => {
    const result = await executeTranslate({
      text: normalizedText,
      targetLang: normalizedLang,
      scene: normalizedScene,
      config: mergedConfig,
      apiKey: keyInfo.apiKey,
      fetchImpl,
      timeoutMs: safeTimeout,
    });
    if (result.ok) {
      setCachedTranslation(cacheKey, result);
    }
    return result;
  })();

  inFlightRequests.set(cacheKey, task);
  try {
    return await task;
  } finally {
    if (inFlightRequests.get(cacheKey) === task) {
      inFlightRequests.delete(cacheKey);
    }
  }
}

module.exports = {
  AI_TRANSLATE_MODELS,
  DEFAULT_AI_TRANSLATE_CONFIG,
  MAX_TRANSLATE_TEXT_LEN,
  TRANSLATE_CACHE_MAX,
  resolveAiTranslateDataDir,
  getAiTranslateConfigPath,
  sanitizeAiTranslateConfig,
  readAiTranslateConfig,
  writeAiTranslateConfig,
  maskApiKey,
  resolveEffectiveApiKey,
  toPublicAiTranslateConfig,
  buildModelChain,
  buildTranslationPrompt,
  clearTranslateCache,
  translateText,
  splitTextForGoogleGtx,
};
