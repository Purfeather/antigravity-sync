import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const aiTranslateCore = require('../src/ai-translate-core.js');
const cdp = require('../src/cdp.js');
const {
  getAiTranslateConfigApi,
  saveAiTranslateConfigApi,
  testAiTranslateApi,
} = await import('../sidecars/studio/main.mjs');

function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-cs-ai-tr-test-'));
  return fs.realpathSync.native(dir);
}

test('isolated ai-translate.json storage, masking, and env fallback never leak plaintext key', () => {
  const dir = makeTempDir();
  try {
    aiTranslateCore.clearTranslateCache();

    // Default read when file does not exist
    const initial = aiTranslateCore.readAiTranslateConfig(dir);
    assert.equal(initial.apiKey, '');
    assert.equal(initial.model, 'gemma-4-26b-a4b-it');
    assert.equal(initial.fallbackModel, 'gemma-4-31b-it');
    assert.equal(initial.longTextModel, 'gemini-3.5-flash-lite');
    assert.equal('autoTranslateThoughts' in initial, false);

    // Env fallback
    const envPublic = aiTranslateCore.toPublicAiTranslateConfig(initial, {
      GEMINI_API_KEY: 'AIzaSyEnvSecretKeyValue9876',
    });
    assert.equal(envPublic.hasKey, true);
    assert.equal(envPublic.hasEnvKey, true);
    assert.equal(envPublic.keyMasked, 'AIzaSy••••9876');
    assert.equal('apiKey' in envPublic, false);

    // Write config and verify config.json is untouched (dead autoTranslateThoughts is ignored)
    const saved = aiTranslateCore.writeAiTranslateConfig(dir, {
      apiKey: 'AIzaSyTestSecretKeyValue1234',
      model: 'gemma-4-31b-it',
      autoTranslateThoughts: true,
    });
    assert.equal(fs.existsSync(path.join(dir, 'ai-translate.json')), true);
    assert.equal(fs.existsSync(path.join(dir, 'config.json')), false);
    assert.equal(saved.config.apiKey, 'AIzaSyTestSecretKeyValue1234');

    const pub = aiTranslateCore.toPublicAiTranslateConfig(saved.config, {
      GEMINI_API_KEY: 'AIzaSyEnvSecretKeyValue9876',
    });
    assert.equal(pub.hasKey, true);
    assert.equal(pub.hasEnvKey, false);
    assert.equal(pub.keyMasked, 'AIzaSy••••1234');
    assert.equal(pub.model, 'gemma-4-31b-it');
    assert.equal('autoTranslateThoughts' in pub, false);
    assert.equal('apiKey' in pub, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('translateText handles empty text, 12000-char truncation, x-goog-api-key header, and Gemma4-compatible prompt', async () => {
  const dir = makeTempDir();
  try {
    aiTranslateCore.clearTranslateCache();
    let fetchCalls = 0;
    const mockFetch = async () => {
      fetchCalls++;
      return { ok: true, json: async () => ({}) };
    };

    const emptyRes = await aiTranslateCore.translateText({
      text: '   ',
      pluginDataDir: dir,
      fetchImpl: mockFetch,
    });
    assert.equal(emptyRes.ok, true);
    assert.equal(emptyRes.translatedText, '');
    assert.equal(fetchCalls, 0);

    aiTranslateCore.writeAiTranslateConfig(dir, { apiKey: 'AIzaSyHeaderTestKey0001' });

    let capturedUrl = '';
    let capturedOpts = null;
    const captureFetch = async (url, opts) => {
      capturedUrl = url;
      capturedOpts = opts;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [{ content: { parts: [{ text: '已截断并翻译' }] } }],
        }),
      };
    };

    const longInput = 'A'.repeat(13500);
    const res = await aiTranslateCore.translateText({
      text: longInput,
      targetLang: 'zh-CN',
      scene: 'long',
      pluginDataDir: dir,
      fetchImpl: captureFetch,
      env: {},
    });

    assert.equal(res.ok, true);
    assert.equal(res.provider, 'ai-studio');
    assert.equal(res.modelUsed, 'gemini-3.5-flash-lite');
    assert.equal(res.translatedText, '已截断并翻译');
    assert.equal(capturedUrl.includes('AIzaSyHeaderTestKey0001'), false);
    assert.equal(
      capturedUrl,
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent'
    );
    assert.equal(capturedOpts.headers['x-goog-api-key'], 'AIzaSyHeaderTestKey0001');

    const body = JSON.parse(capturedOpts.body);
    assert.equal('systemInstruction' in body, false);
    assert.equal(body.generationConfig.temperature, 0.2);
    const promptText = body.contents[0].parts[0].text;
    assert.equal(promptText.includes('A'.repeat(12000)), true);
    assert.equal(promptText.includes('A'.repeat(12001)), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('translateText falls back across model chain on 429/5xx and finally to google-gtx', async () => {
  const dir = makeTempDir();
  try {
    aiTranslateCore.clearTranslateCache();
    aiTranslateCore.writeAiTranslateConfig(dir, { apiKey: 'AIzaSyFallbackKey1111' });

    const calledUrls = [];
    const fallbackFetch = async (url) => {
      calledUrls.push(url);
      if (url.includes('gemma-4-26b-a4b-it')) {
        return { ok: false, status: 429, json: async () => ({}) };
      }
      if (url.includes('gemma-4-31b-it')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            candidates: [{ content: { parts: [{ text: '备选模型降级成功' }] } }],
          }),
        };
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const aiFallbackRes = await aiTranslateCore.translateText({
      text: 'Checking model fallback chain.',
      scene: 'thought',
      pluginDataDir: dir,
      fetchImpl: fallbackFetch,
      env: {},
    });
    assert.equal(aiFallbackRes.ok, true);
    assert.equal(aiFallbackRes.provider, 'ai-studio');
    assert.equal(aiFallbackRes.modelUsed, 'gemma-4-31b-it');
    assert.equal(aiFallbackRes.translatedText, '备选模型降级成功');
    assert.match(aiFallbackRes.fallbackReason, /gemma-4-26b-a4b-it:http_429/);
    assert.equal(calledUrls.length, 2);

    // When fallbackModel is explicitly disabled (''), never silently invoke another AI model (like longTextModel)
    const noFallbackUrls = [];
    const noFallbackRes = await aiTranslateCore.translateText({
      text: 'No silent AI fallback.',
      scene: 'thought',
      pluginDataDir: dir,
      configOverride: { model: 'gemma-4-26b-a4b-it', fallbackModel: '', longTextModel: 'gemini-3.5-flash-lite' },
      fetchImpl: async (url) => {
        noFallbackUrls.push(url);
        if (url.startsWith('https://generativelanguage.googleapis.com/')) {
          return { ok: false, status: 503, json: async () => ({}) };
        }
        return {
          ok: true,
          status: 200,
          json: async () => [[['直接谷歌兜底', 'No silent AI fallback.', null, null, 1]]],
        };
      },
      env: {},
    });
    assert.equal(noFallbackRes.ok, true);
    assert.equal(noFallbackRes.provider, 'google-gtx');
    assert.equal(noFallbackUrls.filter((u) => u.includes('generativelanguage.googleapis.com')).length, 1);
    assert.equal(noFallbackUrls.some((u) => u.includes('gemini-3.5-flash-lite')), false);
    assert.equal(noFallbackUrls.some((u) => u.includes('gemma-4-31b-it')), false);

    // All AI models fail -> smooth fallback to google-gtx
    const gtxUrls = [];
    const allFailFetch = async (url) => {
      gtxUrls.push(url);
      if (url.startsWith('https://generativelanguage.googleapis.com/')) {
        return { ok: false, status: 429, json: async () => ({}) };
      }
      if (url.startsWith('https://translate.googleapis.com/translate_a/single')) {
        return {
          ok: true,
          status: 200,
          json: async () => [[['谷歌免登降级译文', 'All models failed.', null, null, 1]]],
        };
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const gtxRes = await aiTranslateCore.translateText({
      text: 'All models failed.',
      targetLang: 'zh-CN',
      pluginDataDir: dir,
      fetchImpl: allFailFetch,
      env: {},
    });
    assert.equal(gtxRes.ok, true);
    assert.equal(gtxRes.provider, 'google-gtx');
    assert.equal(gtxRes.modelUsed, 'google-gtx');
    assert.equal(gtxRes.translatedText, '谷歌免登降级译文');
    assert.match(gtxRes.fallbackReason, /http_429/);
    assert.equal(gtxUrls.length, 3);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('translateText deduplicates concurrent requests and uses LRU cache (max 200)', async () => {
  const dir = makeTempDir();
  try {
    aiTranslateCore.clearTranslateCache();
    aiTranslateCore.writeAiTranslateConfig(dir, { apiKey: 'AIzaSyCacheKey2222' });

    let fetchCount = 0;
    const slowFetch = async () => {
      fetchCount++;
      await new Promise((r) => setTimeout(r, 25));
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [{ content: { parts: [{ text: `译文-${fetchCount}` }] } }],
        }),
      };
    };

    const [a, b] = await Promise.all([
      aiTranslateCore.translateText({ text: 'Concurrent test', pluginDataDir: dir, fetchImpl: slowFetch, env: {} }),
      aiTranslateCore.translateText({ text: 'Concurrent test', pluginDataDir: dir, fetchImpl: slowFetch, env: {} }),
    ]);
    assert.equal(fetchCount, 1);
    assert.equal(a.translatedText, '译文-1');
    assert.equal(b.translatedText, '译文-1');

    const cachedRes = await aiTranslateCore.translateText({
      text: 'Concurrent test',
      pluginDataDir: dir,
      fetchImpl: slowFetch,
      env: {},
    });
    assert.equal(fetchCount, 1);
    assert.equal(cachedRes.cached, true);
    assert.equal(cachedRes.translatedText, '译文-1');

    // Fill 200 more entries to evict 'Concurrent test'
    for (let i = 0; i < 200; i++) {
      await aiTranslateCore.translateText({
        text: `Item-${i}`,
        pluginDataDir: dir,
        fetchImpl: slowFetch,
        env: {},
      });
    }
    assert.equal(fetchCount, 201);

    const afterEvict = await aiTranslateCore.translateText({
      text: 'Concurrent test',
      pluginDataDir: dir,
      fetchImpl: slowFetch,
      env: {},
    });
    assert.equal(fetchCount, 202);
    assert.equal(afterEvict.cached, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('sidecar AI translate APIs read, save, clear, and test with unsaved override', async () => {
  const dir = makeTempDir();
  try {
    aiTranslateCore.clearTranslateCache();

    const read1 = getAiTranslateConfigApi({ dataDir: dir, env: {} });
    assert.equal(read1.ok, true);
    assert.equal(read1.config.hasKey, false);
    assert.equal(read1.models.length, 4);

    const saved1 = saveAiTranslateConfigApi(
      { apiKey: 'AIzaSySidecarSecret7777', model: 'gemma-4-31b-it', autoTranslateThoughts: true },
      { dataDir: dir, env: {} }
    );
    assert.equal(saved1.ok, true);
    assert.equal(saved1.config.hasKey, true);
    assert.equal(saved1.config.keyMasked, 'AIzaSy••••7777');
    assert.equal(saved1.config.model, 'gemma-4-31b-it');
    assert.equal('autoTranslateThoughts' in saved1.config, false);
    assert.equal('apiKey' in saved1.config, false);

    // Updating model without apiKey preserves existing key
    const saved2 = saveAiTranslateConfigApi(
      { longTextModel: 'gemini-3.1-flash-lite' },
      { dataDir: dir, env: {} }
    );
    assert.equal(saved2.config.hasKey, true);
    assert.equal(saved2.config.keyMasked, 'AIzaSy••••7777');
    assert.equal(saved2.config.longTextModel, 'gemini-3.1-flash-lite');

    // Test endpoint with unsaved temporary key & model
    let usedHeaderKey = '';
    let usedUrl = '';
    const testRes = await testAiTranslateApi(
      { apiKey: 'AIzaSyTempUnsaved8888', model: 'gemini-3.5-flash-lite' },
      {
        dataDir: dir,
        env: {},
        language: 'zh-CN',
        fetchImpl: async (url, opts) => {
          usedUrl = url;
          usedHeaderKey = opts.headers['x-goog-api-key'];
          return {
            ok: true,
            status: 200,
            json: async () => ({
              candidates: [{ content: { parts: [{ text: '检查旧版伴生资源后确认仅图标文件仍为安装器构建脚本所需。' }] } }],
            }),
          };
        },
      }
    );
    assert.equal(testRes.ok, true);
    assert.equal(testRes.provider, 'ai-studio');
    assert.equal(testRes.modelUsed, 'gemini-3.5-flash-lite');
    assert.equal(usedHeaderKey, 'AIzaSyTempUnsaved8888');
    assert.match(usedUrl, /gemini-3\.5-flash-lite:generateContent/);
    assert.equal(typeof testRes.sampleOriginal, 'string');
    assert.equal(testRes.sampleTranslated, '检查旧版伴生资源后确认仅图标文件仍为安装器构建脚本所需。');

    // Stored key remains unchanged after temp test
    const readAfterTest = getAiTranslateConfigApi({ dataDir: dir, env: {} });
    assert.equal(readAfterTest.config.keyMasked, 'AIzaSy••••7777');

    // clearKey: true wipes stored key
    const cleared = saveAiTranslateConfigApi({ clearKey: true }, { dataDir: dir, env: {} });
    assert.equal(cleared.config.hasKey, false);
    assert.equal(cleared.config.keyMasked, '');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('cdp.js schema & REMOVE_EXPRESSION and build-installer.mjs whitelist include thoughtTranslate', () => {
  assert.equal(cdp.DEFAULT_CONFIG.thoughtTranslate, true);
  assert.equal(cdp.CONFIG_VALIDATORS.thoughtTranslate, 'boolean');
  assert.equal(cdp.DEFAULT_CONFIG.thoughtAutoTranslate, true);
  assert.equal(cdp.CONFIG_VALIDATORS.thoughtAutoTranslate, 'boolean');
  assert.equal(cdp.DEFAULT_CONFIG.thoughtAutoExpand, true);
  assert.equal(cdp.CONFIG_VALIDATORS.thoughtAutoExpand, 'boolean');
  assert.equal(cdp.sanitizeConfig({}).thoughtAutoExpand, true);
  assert.equal(cdp.sanitizeConfig({ thoughtAutoExpand: false }).thoughtAutoExpand, false);
  assert.equal(cdp.REMOVE_EXPRESSION.includes('.ag-cs-thought-tr-btn'), true);
  assert.equal(cdp.REMOVE_EXPRESSION.includes('.ag-cs-thought-tr-box'), true);
  assert.equal(cdp.REMOVE_EXPRESSION.includes('.ag-cs-thought-orig-hidden'), true);

  const buildInstallerSrc = fs.readFileSync(
    path.resolve(import.meta.dirname, '..', 'scripts', 'build-installer.mjs'),
    'utf8'
  );
  assert.equal(buildInstallerSrc.includes("'ai-translate-core.js'"), true);

  const studioHtml = fs.readFileSync(
    path.resolve(import.meta.dirname, '..', 'sidecars', 'studio', 'index.html'),
    'utf8'
  );
  const autoExpandMatches = studioHtml.match(/thoughtAutoExpand:\s*\[/g) || [];
  assert.equal(autoExpandMatches.length, 5, 'thoughtAutoExpand should be localized in all 5 languages');
  assert.equal(studioHtml.includes("'thoughtAutoExpand'"), true);
});

test('translateText strips thought:true reasoning parts and sends thinkingConfig with 400 retry', async () => {
  const dir = makeTempDir();
  try {
    aiTranslateCore.clearTranslateCache();
    aiTranslateCore.writeAiTranslateConfig(dir, { apiKey: 'AIzaSyThoughtTest9999', model: 'gemma-4-26b-a4b-it' });

    const seenBodies = [];
    let attempt = 0;
    const mockFetch = async (_url, opts) => {
      attempt++;
      seenBodies.push(JSON.parse(opts.body));
      if (attempt === 1) {
        // Simulate endpoint rejecting thinkingConfig with 400 -> should retry without it
        return { ok: false, status: 400, json: async () => ({ error: { message: 'unsupported thinkingConfig' } }) };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [
            {
              content: {
                parts: [
                  { thought: true, text: '* Source text: "Hello"\n* Target language: Simplified Chinese' },
                  { text: '初始化序列已完成。' },
                ],
              },
            },
          ],
        }),
      };
    };

    const res = await aiTranslateCore.translateText({
      text: 'Initialization sequence complete.',
      targetLang: 'zh-CN',
      scene: 'thought',
      pluginDataDir: dir,
      fetchImpl: mockFetch,
      env: {},
    });

    assert.equal(res.ok, true);
    assert.equal(res.provider, 'ai-studio');
    assert.equal(res.modelUsed, 'gemma-4-26b-a4b-it');
    assert.equal(res.translatedText, '初始化序列已完成。');
    assert.equal(seenBodies.length, 2);
    assert.deepEqual(seenBodies[0].generationConfig.thinkingConfig, {
      includeThoughts: false,
      thinkingLevel: 'MINIMAL',
    });
    assert.equal('thinkingConfig' in seenBodies[1].generationConfig, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('customPrompt stays optional (0 extra rules when blank) and participates in cache key', async () => {
  const dir = makeTempDir();
  try {
    aiTranslateCore.clearTranslateCache();
    aiTranslateCore.writeAiTranslateConfig(dir, { apiKey: 'AIzaSyPromptKey0001' });

    const seenPrompts = [];
    const mockFetch = async (_url, opts) => {
      const b = JSON.parse(opts.body);
      seenPrompts.push(b.contents[0].parts[0].text);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [{ content: { parts: [{ text: `译文-${seenPrompts.length}` }] } }],
        }),
      };
    };

    const r1 = await aiTranslateCore.translateText({
      text: 'Evaluate ergonomics and trade-offs.',
      targetLang: 'zh-CN',
      scene: 'thought',
      pluginDataDir: dir,
      fetchImpl: mockFetch,
      env: {},
    });
    assert.equal(r1.ok, true);
    assert.equal(seenPrompts[0].includes('User style/glossary preference'), false);

    saveAiTranslateConfigApi(
      { customPrompt: 'Render ergonomics as 交互手感' },
      { dataDir: dir, env: {} }
    );
    const readCfg = getAiTranslateConfigApi({ dataDir: dir, env: {} });
    assert.equal(readCfg.config.customPrompt, 'Render ergonomics as 交互手感');

    const r2 = await aiTranslateCore.translateText({
      text: 'Evaluate ergonomics and trade-offs.',
      targetLang: 'zh-CN',
      scene: 'thought',
      pluginDataDir: dir,
      fetchImpl: mockFetch,
      env: {},
    });
    assert.equal(r2.ok, true);
    assert.equal(r2.cached, false);
    assert.equal(r2.translatedText, '译文-2');
    assert.equal(seenPrompts[1].includes('User style/glossary preference: Render ergonomics as 交互手感'), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('extractThoughtSourceText avoids cloneNode and getThoughtSourceSnapshot caches by WeakMap + textContent', () => {
  const runtimeSrc = fs.readFileSync(
    path.resolve(import.meta.dirname, '..', 'src', 'ui-runtime.js'),
    'utf8'
  );
  const cacheDeclStart = runtimeSrc.indexOf('const thoughtSourceCache = new WeakMap();');
  const cacheDeclEnd = runtimeSrc.indexOf('const THOUGHT_AUTO_STABLE_MS');
  const hashStart = runtimeSrc.indexOf('function hashThoughtText(');
  const hashEnd = runtimeSrc.indexOf('function hydrateThoughtTranslateCache(');
  const extractStart = runtimeSrc.indexOf('function readThoughtNodeText(');
  const extractEnd = runtimeSrc.indexOf('function formatThoughtProviderBadge(');
  assert.ok(cacheDeclStart > 0 && cacheDeclEnd > cacheDeclStart);
  assert.ok(hashStart > 0 && hashEnd > hashStart);
  assert.ok(extractStart > 0 && extractEnd > extractStart);

  const slice = [
    runtimeSrc.slice(cacheDeclStart, cacheDeclEnd),
    runtimeSrc.slice(hashStart, hashEnd),
    runtimeSrc.slice(extractStart, extractEnd),
    '({ extractThoughtSourceText, getThoughtSourceSnapshot, hashThoughtText })',
  ].join('\n');
  const api = vm.runInNewContext(slice, {});

  function makeNode(tag, children = [], textValue = null) {
    if (tag === '#text') {
      return { nodeType: 3, nodeValue: textValue };
    }
    const el = {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      childNodes: [],
      children: [],
      get childElementCount() {
        return this.children.length;
      },
      getElementsByTagName(targetTag) {
        const want = String(targetTag || '').toUpperCase();
        const out = [];
        const walk = (n) => {
          for (const ch of n._rawChildren || n.children || []) {
            if (ch.tagName === want) out.push(ch);
            walk(ch);
          }
        };
        walk(this);
        return out;
      },
      cloneNode() {
        throw new Error('extractThoughtSourceText must never call cloneNode');
      },
      get textContent() {
        return this.childNodes
          .map((c) => (c.nodeType === 3 ? c.nodeValue : c.textContent))
          .join('');
      },
    };
    for (const c of children) {
      el.childNodes.push(c);
      if (c.nodeType === 1) el.children.push(c);
    }
    return el;
  }
  const txt = (s) => makeNode('#text', [], s);

  const mdRoot = makeNode('div', [
    makeNode('style', [txt('.x { color: red; }')]),
    makeNode('p', [
      txt('Check '),
      makeNode('code', [txt('foo()')]),
      txt(' and '),
      makeNode('code', [txt('`bar`')]),
      makeNode('script', [txt('ignored()')]),
    ]),
    makeNode('ul', [
      makeNode('li', [makeNode('p', [txt('Nested item')])]),
      makeNode('li', [txt('Direct '), makeNode('code', [txt('baz')])]),
    ]),
    makeNode('pre', [makeNode('code', [txt('const x = 1;')])]),
  ]);

  let childrenReads = 0;
  const origChildren = mdRoot.children;
  mdRoot._rawChildren = origChildren;
  Object.defineProperty(mdRoot, 'childElementCount', {
    get() {
      return origChildren.length;
    },
  });
  Object.defineProperty(mdRoot, 'children', {
    get() {
      childrenReads += 1;
      return origChildren;
    },
  });

  const snap1 = api.getThoughtSourceSnapshot(mdRoot);
  assert.equal(
    snap1.text,
    'Check `foo()` and `bar`\n\nNested item\n\nDirect `baz`\n\nconst x = 1;'
  );
  assert.equal(snap1.hash, api.hashThoughtText(snap1.text));
  assert.equal(childrenReads, 1);

  // Cache hit: O(1) textContent + structural signature check only, zero DOM walk.
  const snap2 = api.getThoughtSourceSnapshot(mdRoot);
  assert.deepEqual(snap2, snap1);
  assert.equal(childrenReads, 1, 'cached snapshot must not re-walk DOM children');

  // Cache invalidates when textContent mutates (streaming append).
  const pNew = makeNode('p', [txt('Appended line')]);
  mdRoot.childNodes.push(pNew);
  origChildren.push(pNew);
  const snap3 = api.getThoughtSourceSnapshot(mdRoot);
  assert.equal(
    snap3.text,
    'Check `foo()` and `bar`\n\nNested item\n\nDirect `baz`\n\nconst x = 1;\n\nAppended line'
  );
  assert.notEqual(snap3.hash, snap1.hash);
  assert.equal(childrenReads, 2, 'mutated textContent triggers fresh extraction');

  // Structural change under identical textContent (<p>foo</p> -> <p><code>foo</code></p>) must bust cache.
  const structRoot = makeNode('div', [makeNode('p', [txt('foo')])]);
  const s1 = api.getThoughtSourceSnapshot(structRoot);
  assert.equal(s1.text, 'foo');
  const pEl = structRoot.children[0];
  pEl.childNodes = [makeNode('code', [txt('foo')])];
  pEl.children = [...pEl.childNodes];
  assert.equal(structRoot.textContent, 'foo');
  const s2 = api.getThoughtSourceSnapshot(structRoot);
  assert.equal(s2.text, '`foo`');
  assert.notEqual(s2.hash, s1.hash);

  // Fallback non-block extraction collapses excess newlines and strips style/script.
  const fallbackRoot = makeNode('div', [
    txt('Alpha '),
    makeNode('code', [txt('beta')]),
    txt('\r\n\r\n\r\n\r\nGamma'),
    makeNode('style', [txt('hidden')]),
  ]);
  assert.equal(api.extractThoughtSourceText(fallbackRoot), 'Alpha `beta`\n\nGamma');
});

test('google-gtx uses POST form body with omit credentials and chunks long text safely', async () => {
  const dir = makeTempDir();
  try {
    const calls = [];
    const p1 = 'Paragraph one. ' + 'alpha '.repeat(550);
    const p2 = 'Paragraph two. ' + 'beta '.repeat(550);
    const longText = `${p1}\n\n${p2}`;
    assert.ok(longText.length > 4200, 'test fixture must exceed single-chunk limit');

    const res = await aiTranslateCore.translateText({
      text: longText,
      targetLang: 'zh-CN',
      pluginDataDir: dir,
      env: {},
      fetchImpl: async (url, opts) => {
        assert.ok(url.startsWith('https://translate.googleapis.com/translate_a/single'));
        assert.equal(url.includes('&q='), false, 'must not place q in GET query string');
        assert.equal(opts?.method, 'POST');
        assert.equal(opts?.credentials, 'omit');
        assert.match(String(opts?.headers?.['Content-Type'] || ''), /application\/x-www-form-urlencoded/);
        const q = new URLSearchParams(opts.body).get('q') || '';
        calls.push(q);
        return {
          ok: true,
          status: 200,
          json: async () => [[[`译块${calls.length}`, q, null, null, 1]]],
        };
      },
    });
    assert.equal(res.ok, true);
    assert.equal(res.provider, 'google-gtx');
    assert.equal(calls.length, 2, 'long text > 4200 chars must split into 2 POST chunks');
    assert.equal(res.translatedText, '译块1\n\n译块2');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('thought auto-translate queue does not permanently blacklist temporarily collapsed blocks and enforces attempt cap', () => {
  const runtimeSrc = fs.readFileSync(new URL('../src/ui-runtime.js', import.meta.url), 'utf8');
  assert.equal(runtimeSrc.includes('thoughtAutoTried'), false, 'permanent thoughtAutoTried blacklist must be removed');
  assert.ok(runtimeSrc.includes('const thoughtAutoQueued = new Set();'));
  assert.ok(runtimeSrc.includes('const thoughtAutoAttempts = new Map();'));
  assert.ok(runtimeSrc.includes('THOUGHT_AUTO_MAX_ATTEMPTS = 2'));
  assert.ok(runtimeSrc.includes('function scheduleThoughtStabilityTimer('));
  assert.ok(runtimeSrc.includes('thoughtAutoQueued.delete(item.cacheKey)'));
  assert.ok(runtimeSrc.includes('thoughtAutoExpandPostTimer'));
  assert.match(
    runtimeSrc,
    /async function fetchGoogleTranslateText[\s\S]*?method:\s*'POST'[\s\S]*?credentials:\s*'omit'/,
    'frontend Google translate helper must use POST with credentials: omit'
  );
});

test('thoughtTranslate runtime and watcher bridge enforce receivePrerelease gate and strict host origin', async () => {
  const hotExprOn = cdp.buildConfigScriptExpression({ ...cdp.DEFAULT_CONFIG, receivePrerelease: true, thoughtTranslate: true }, 'h1');
  const hotExprOff = cdp.buildConfigScriptExpression({ ...cdp.DEFAULT_CONFIG, receivePrerelease: false, thoughtTranslate: true }, 'h1');
  assert.ok(hotExprOn.includes('"receivePrerelease":true'), 'hot config must preserve receivePrerelease=true');
  assert.ok(hotExprOff.includes('"receivePrerelease":false'), 'hot config must preserve receivePrerelease=false');

  const runtimeSrc = fs.readFileSync(new URL('../src/ui-runtime.js', import.meta.url), 'utf8');
  assert.match(runtimeSrc, /function isThoughtTranslateEnabled\(\)\s*\{\s*return cfg\.receivePrerelease === true && cfg\.thoughtTranslate !== false;/);
  assert.match(runtimeSrc, /\(cfg\.receivePrerelease !== true \|\| cfg\.thoughtTranslate === false\) && typeof teardownThoughtTranslate === 'function'/);

  const watcherSrc = fs.readFileSync(new URL('../src/watcher-core.js', import.meta.url), 'utf8');
  assert.ok(watcherSrc.includes('const strictSource = fileAction || translateAction;'), 'translateText must use strict document origin check');
  assert.ok(watcherSrc.includes('if (cfg.receivePrerelease !== true || cfg.thoughtTranslate === false)'), 'watcher bridge must gate translateText on receivePrerelease and thoughtTranslate');

  // Verify strict source check accepts conversation/workbench docs and rejects ordinary preview pages
  const checkStrict = async (pageUrl, frameUrl) => {
    const handlers = new Map();
    const page = { type: 'page', url: pageUrl, title: 'Antigravity', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/p' };
    const allow = cdp.trackBindingSource(
      { on: (ev, cb) => handlers.set(ev, cb), send: async () => ({ frameTree: { frame: { id: 'f1', url: frameUrl } } }) },
      page
    );
    handlers.get('Runtime.executionContextCreated')({ context: { id: 1, auxData: { isDefault: true, frameId: 'f1' } } });
    return allow(1, true);
  };
  assert.equal(await checkStrict('https://127.0.0.1:4122/c/8c77a271-9699-42a2-9411-c4332b4a857c', 'https://127.0.0.1:4122/c/8c77a271-9699-42a2-9411-c4332b4a857c'), true);
  assert.equal(await checkStrict('http://127.0.0.1:3000/preview.html', 'http://127.0.0.1:3000/preview.html'), false);
  assert.equal(await checkStrict('file:///C:/Users/demo/preview.html', 'file:///C:/Users/demo/preview.html'), false);
});

test('resolveAiTranslateDataDir and getAiTranslateConfigPath reject non-string truthy inputs with TypeError', () => {
  for (const invalid of [{}, { toString: () => 'evil' }, 123, true, ['x']]) {
    assert.throws(() => aiTranslateCore.resolveAiTranslateDataDir({}, invalid), TypeError);
    assert.throws(() => aiTranslateCore.getAiTranslateConfigPath(invalid), TypeError);
  }
  assert.equal(fs.existsSync(path.resolve('[object Object]')), false);
});
