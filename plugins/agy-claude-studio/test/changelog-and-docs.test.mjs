import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { execFileSync } from 'node:child_process';

import {
  TRANSLATED_CACHE_VERSION,
  parseCliArgs,
  parseLatestReleases,
  structureRelease,
  formatCountsBadge,
  formatChangelogReport,
  preprocessTranslationText,
  postprocessTranslationText,
  buildReleaseContentHash,
  buildTranslationCacheKey,
  translateLineDetailed,
  translateLinesBatched,
  translateViaMyMemory,
  translateReleasesWithCache,
} from '../scripts/fetch-agy-changelog.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

test('parseLatestReleases preserves short headlines and short bullet entries', () => {
  const sample = [
    'Antigravity App',
    'v2.35.3',
    'Latest',
    'November 25, 2026',
    'UI polish',
    'Fixed crash.',
    'Added /btw.',
    'Improvements(1)Faster boot.',
  ].join('\n');

  const releases = parseLatestReleases(sample, 2);
  assert.equal(releases.length, 1);
  assert.equal(releases[0].version, 'v2.35.3');
  assert.equal(releases[0].date, 'November 25, 2026');
  assert.equal(releases[0].headline, 'UI polish');
  assert.deepEqual(releases[0].bullets, [
    'Fixed crash.',
    'Added /btw.',
    '【改进 (1)】Faster boot.',
  ]);
});

test('translateReleasesWithCache keys by SHA-256 content digest + targetLang and invalidates when body changes', async () => {
  const state = {};
  let calls = 0;
  const mockTranslate = async (line, targetLang) => {
    calls += 1;
    return { text: `[${targetLang}] ${line}`, failed: false };
  };

  const relA = {
    version: 'v2.35.3',
    date: 'November 25, 2026',
    headline: 'Same Title',
    bullets: ['Fixed crash A.', 'Improved speed.'],
  };

  const first = await translateReleasesWithCache([relA], 'zh-CN', state, { translateLineFn: mockTranslate });
  assert.equal(calls, 3);
  assert.equal(first[0].bulletsZh[0], '[zh-CN] Fixed crash A.');

  const keyA = buildTranslationCacheKey(relA, 'zh-CN');
  assert.ok(keyA.startsWith(`v2.35.3:zh-CN:${buildReleaseContentHash(relA)}`));
  assert.ok(state.translatedCache[keyA]);

  // Same version, same headline, same bullet count — cache hit
  await translateReleasesWithCache([relA], 'zh-CN', state, { translateLineFn: mockTranslate });
  assert.equal(calls, 3);

  // Body changed while headline and bullet count remained identical — cache miss
  const relB = {
    version: 'v2.35.3',
    date: 'November 25, 2026',
    headline: 'Same Title',
    bullets: ['Fixed crash B.', 'Improved speed.'],
  };
  const second = await translateReleasesWithCache([relB], 'zh-CN', state, { translateLineFn: mockTranslate });
  assert.equal(calls, 6);
  assert.equal(second[0].bulletsZh[0], '[zh-CN] Fixed crash B.');
});

test('translateReleasesWithCache does not persist failed fallback translations into cache', async () => {
  const state = {};
  let shouldFail = true;
  let calls = 0;
  const mockTranslate = async (line, targetLang) => {
    calls += 1;
    if (shouldFail) return { text: line, failed: true };
    return { text: `[${targetLang}] ${line}`, failed: false };
  };

  const rel = {
    version: 'v2.35.3',
    date: 'November 25, 2026',
    headline: 'Release title',
    bullets: ['Short fix.'],
  };

  const fallbackRes = await translateReleasesWithCache([rel], 'zh-CN', state, { translateLineFn: mockTranslate });
  assert.equal(fallbackRes[0].headlineZh, 'Release title');
  assert.equal(fallbackRes[0].bulletsZh[0], 'Short fix.');
  assert.equal(Object.keys(state.translatedCache).length, 0);

  // Next attempt after translation service recovers should retry and cache
  shouldFail = false;
  const recoveredRes = await translateReleasesWithCache([rel], 'zh-CN', state, { translateLineFn: mockTranslate });
  assert.equal(calls, 4);
  assert.equal(recoveredRes[0].headlineZh, '[zh-CN] Release title');
  assert.equal(recoveredRes[0].bulletsZh[0], '[zh-CN] Short fix.');
  assert.equal(Object.keys(state.translatedCache).length, 1);
});

test('README.md and README.zh-CN.md do not reference retired flat-root commands or paths', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts.inject, 'node src/inject.js');
  assert.equal(pkg.scripts.launch, 'node src/inject.js --launch');
  assert.equal(pkg.scripts.remove, 'node src/remove.js');

  for (const file of ['README.md', 'README.zh-CN.md']) {
    const content = fs.readFileSync(path.join(ROOT_DIR, file), 'utf8');
    assert.doesNotMatch(content, /\blaunch\.bat\b/);
    assert.doesNotMatch(content, /\.\/launch\.sh\b/);
    assert.doesNotMatch(content, /\bwatch\.bat\b/);
    assert.doesNotMatch(content, /\binject\.bat\b/);
    assert.doesNotMatch(content, /\bnode inject\.js\b/);
    assert.doesNotMatch(content, /\bnode remove\.js\b/);
    assert.doesNotMatch(content, /0-Token|零\s*Token/i);
  }
});

test('release.yml enforces strict version parity across tag, package/plugin manifests, cdp, and installers', () => {
  const workflow = fs.readFileSync(path.join(ROOT_DIR, '.github', 'workflows', 'release.yml'), 'utf8');
  assert.doesNotMatch(workflow, /::warning::Release version/);
  assert.match(workflow, /::error::Release version/);
  assert.match(workflow, /process\.exit\(1\)/);
  assert.match(workflow, /plugin\.json/);
  assert.match(workflow, /src\/cdp\.js/);
  assert.match(workflow, /installer\/common\/CdpClient\.cs/);
  assert.match(workflow, /installer\/setup\/Program\.cs/);
  assert.match(workflow, /FallbackVersion/);
  assert.doesNotMatch(workflow, /installer\/macos\/Common\/CdpClient\.swift/);
  const buildWorkflow = fs.readFileSync(path.join(ROOT_DIR, '.github', 'workflows', '_build-and-test.yml'), 'utf8');
  assert.doesNotMatch(buildWorkflow, /build-macos|macos-latest|build-macos\.mjs/);
  assert.match(buildWorkflow, /build_windows:/);
  assert.match(buildWorkflow, /if:\s*\$\{\{\s*inputs\.build_windows\s*\}\}/);
  assert.match(workflow, /build_windows:\s*\$\{\{\s*needs\.prepare\.outputs\.prerelease != 'true'\s*\}\}/);
  assert.match(workflow, /if:\s*\$\{\{\s*needs\.prepare\.outputs\.prerelease != 'true'\s*\}\}/);
  assert.match(workflow, /sha256sum "\$PLUGIN_ZIP" > SHA256SUMS\.txt/);

  // Execute the embedded version gate script from release.yml against real repo files
  const match = workflow.match(/node --input-type=module - "\$VERSION" <<'EOF'\r?\n([\s\S]*?)\r?\n\s*EOF/);
  assert.ok(match, 'release.yml must contain embedded node version check script');
  const script = match[1].replace(/^ {10}/gm, '');
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));
  execFileSync(process.execPath, ['--input-type=module', '-', pkg.version], {
    cwd: ROOT_DIR,
    input: script,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  assert.throws(() => {
    execFileSync(process.execPath, ['--input-type=module', '-', '9.9.9'], {
      cwd: ROOT_DIR,
      input: script,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  });
});

test('parseLatestReleases distinguishes standalone category headings from normal sentences', () => {
  const sample = [
    'Antigravity App',
    'v2.36.0',
    'Latest',
    'November 26, 2026',
    'Fixes(2)',
    'Fixed bug A.',
    'Fixed bug B.',
    'v2.35.9',
    'November 24, 2026',
    'Performance improved.',
    'Improvements',
    'Faster startup.',
  ].join('\n');

  const releases = parseLatestReleases(sample, 2);
  assert.equal(releases.length, 2);
  assert.equal(releases[0].headline, '');
  assert.deepEqual(releases[0].bullets, ['【修复 (2)】', 'Fixed bug A.', 'Fixed bug B.']);
  assert.equal(releases[1].headline, 'Performance improved.');
  assert.deepEqual(releases[1].bullets, ['Improvements', 'Faster startup.']);
});

test('translateViaMyMemory uses requested targetLang and rejects non-200 responseStatus', async () => {
  const requestedUrls = [];
  const mockFetchOk = async (url) => {
    requestedUrls.push(url);
    if (url.includes('translate.googleapis.com')) {
      return { ok: false, status: 503 };
    }
    return {
      ok: true,
      status: 200,
      async json() {
        return { responseStatus: 200, responseData: { translatedText: '日本語のテスト' } };
      },
    };
  };

  const jaRes = await translateLineDetailed('Fixed crash.', 'ja', { fetchFn: mockFetchOk });
  assert.equal(jaRes.failed, false);
  assert.equal(jaRes.text, '日本語のテスト');
  assert.ok(requestedUrls.some((u) => u.includes('api.mymemory.translated.net') && u.includes('langpair=en|ja')));

  await assert.rejects(
    () =>
      translateViaMyMemory('Fixed crash.', 'ja', async () => ({
        ok: true,
        status: 200,
        async json() {
          return { responseStatus: 429, responseData: { translatedText: 'MYMEMORY WARNING' } };
        },
      })),
    /mymemory_status_429/
  );
});

test('translateReleasesWithCache invalidates legacy cache without current translatedCacheVersion', async () => {
  const rel = {
    version: 'v2.35.3',
    date: 'November 25, 2026',
    headline: 'Release title',
    bullets: ['Fixed crash.'],
  };
  const legacyKey = buildTranslationCacheKey(rel, 'ja');
  const legacyHash = buildReleaseContentHash(rel);
  const state = {
    translatedCache: {
      [legacyKey]: {
        contentHash: legacyHash,
        targetLang: 'ja',
        headlineSrc: rel.headline,
        headlineZh: '发布标题（旧缓存误存中文）',
        bullets: ['修复崩溃（旧缓存误存中文）'],
      },
    },
  };

  let calls = 0;
  const translated = await translateReleasesWithCache([rel], 'ja', state, {
    translateLineFn: async (line, lang) => {
      calls += 1;
      return { text: `[${lang}] ${line}`, failed: false };
    },
  });

  assert.equal(calls, 2);
  assert.equal(state.translatedCacheVersion, TRANSLATED_CACHE_VERSION);
  assert.equal(translated[0].headlineZh, '[ja] Release title');
  assert.equal(translated[0].bulletsZh[0], '[ja] Fixed crash.');
});

test('parseLatestReleases preserves large releases beyond 16 bullets and structureRelease separates summary and sections', () => {
  const impLines = Array.from({ length: 13 }, (_, i) => (i === 0 ? `Improvements(13)Imp item 1.` : `Imp item ${i + 1}.`));
  const fixLines = Array.from({ length: 26 }, (_, i) => (i === 0 ? `Fixes(26)Fix item 1.` : `Fix item ${i + 1}.`));
  const sample = [
    'Antigravity App',
    'v2.36.0',
    'Latest',
    'November 27, 2026',
    'Floating composer in maximized panels',
    'This release adds a floating composer. It includes 13 improvements and 26 fixes.',
    ...impLines,
    ...fixLines,
  ].join('\n');

  const releases = parseLatestReleases(sample, 5);
  assert.equal(releases.length, 1);
  assert.equal(releases[0].bullets.length, 40);

  const structured = structureRelease(releases[0], { useTranslated: false });
  assert.equal(structured.summary, 'This release adds a floating composer. It includes 13 improvements and 26 fixes.');
  assert.equal(structured.sections.length, 2);
  assert.equal(structured.sections[0].key, 'improvements');
  assert.equal(structured.sections[0].items.length, 13);
  assert.equal(structured.sections[1].key, 'fixes');
  assert.equal(structured.sections[1].items.length, 26);
  assert.deepEqual(structured.counts, { improvements: 13, fixes: 26 });
  assert.equal(formatCountsBadge(structured.counts), '13 改进 / 26 修复');
});

test('Antigravity translation pre/post-processing fixes composer, agent, pill, shortcut, and turn mistranslations', () => {
  const pre = preprocessTranslationText(
    'Added a floating composer pill for the agent while a turn is running with a shortcut.'
  );
  assert.match(pre, /floating input pill/i);
  assert.match(pre, /the AI agent/i);
  assert.match(pre, /conversation turn/i);
  assert.match(pre, /keyboard shortcut/i);

  const cleaned = postprocessTranslationText(
    '在最大化面板添加浮动作曲家药丸，方便在线客服在回合中触发捷径。',
    'Added floating composer pill for agent turn shortcut.',
    'zh-CN'
  );
  assert.equal(cleaned, '在最大化面板添加浮动输入胶囊，方便代理在对话轮次中触发快捷键。');
  assert.doesNotMatch(cleaned, /作曲家|在线客服|药丸|捷径|回合/);
});

test('formatChangelogReport outputs overview Markdown table and structured sections and detailCount skips old bullet translations', async () => {
  const state = {};
  let calls = 0;
  const mockTranslate = async (line) => {
    calls += 1;
    return { text: `ZH:${line}`, failed: false };
  };

  const raw = [
    {
      version: 'v2.36.0',
      date: 'November 27, 2026',
      headline: 'Latest headline',
      bullets: ['Release summary.', '【改进 (2)】Imp 1.', 'Imp 2.', '【修复 (1)】Fix 1.'],
    },
    {
      version: 'v2.35.2',
      date: 'November 25, 2026',
      headline: 'Older headline',
      bullets: ['Old summary.', '【修复 (1)】Old fix 1.', 'Old fix 2.'],
    },
  ];

  const translated = await translateReleasesWithCache(raw, 'zh-CN', state, {
    translateLineFn: mockTranslate,
    detailCount: 1,
  });
  // Latest: 1 headline + 4 bullets = 5 calls; Older: 1 headline only = 1 call -> 6 total
  assert.equal(calls, 6);
  assert.equal(translated[1].headlineZh, 'ZH:Older headline');

  const report = formatChangelogReport({
    releases: translated,
    prevVersion: 'v2.35.2',
    isNew: true,
    showAll: false,
    rawOnly: false,
  });
  assert.match(report, /^🆕 发现 Antigravity 新版本 v2\.36\.0（上次 v2\.35\.2） · 2026-11-27 · 2 改进 \/ 1 修复/);
  assert.match(report, /\| 版本 \| 发布日期 \| 改动规模 \| 核心主题 \|/);
  assert.match(report, /\| `v2\.36\.0` \*\*最新\*\* \| 2026-11-27 \| 2 改进 \/ 1 修复 \| ZH:Latest headline \|/);
  assert.match(report, /\| `v2\.35\.2` \| 2026-11-25 \| 2 修复 \| ZH:Older headline \|/);
  assert.match(report, /#### 改进（2 项）/);
  assert.match(report, /#### 修复（1 项）/);
  assert.doesNotMatch(report, /\*\*`[^`]+`\*\*/);

  assert.deepEqual(parseCliArgs(['--all', '--limit', '10', '--raw']), {
    push: false,
    showAll: true,
    asJson: false,
    rawOnly: true,
    limit: 10,
  });
});

test('translateLinesBatched batches multiple bullets into 1 Google POST request, ignores blank lines, and circuit-breaks immediately on 429', async () => {
  const calls = [];
  const mockBatchFetch = async (url, opts) => {
    assert.ok(url.includes('translate.googleapis.com'));
    assert.equal(url.includes('&q='), false, 'Google translate must send q in POST body rather than URL query');
    assert.equal(opts?.method, 'POST');
    assert.equal(opts?.credentials, 'omit');
    assert.ok(typeof opts?.body === 'string' && opts.body.startsWith('q='));
    calls.push({ url, body: new URLSearchParams(opts.body).get('q') });
    return {
      ok: true,
      status: 200,
      async json() {
        return [[['浮动输入框标题\n\n', 'x'], ['添加浮动输入胶囊\n', 'y'], ['修复快捷键问题\n', 'z']]];
      },
    };
  };

  const batched = await translateLinesBatched(
    ['Floating composer title', '【改进 (1)】Added floating composer pill', 'Fixed shortcut issue'],
    'zh-CN',
    { fetchFn: mockBatchFetch, providerState: { googleTripped: false, myMemoryTripped: false } }
  );
  assert.equal(calls.length, 1);
  assert.equal(batched[0].text, '浮动输入框标题');
  assert.equal(batched[1].text, '【改进 (1)】添加浮动输入胶囊');
  assert.equal(batched[2].text, '修复快捷键问题');
  assert.equal(batched.every((r) => !r.failed), true);

  // 15 long bullets (~2200 chars) should still fit in a single POST batch under 3500-char limit
  let bigBatchCalls = 0;
  const fifteenLines = Array.from({ length: 15 }, (_, i) => `Fixed issue #${i + 1}: ` + 'detail '.repeat(18));
  const bigRes = await translateLinesBatched(fifteenLines, 'zh-CN', {
    fetchFn: async (url, opts) => {
      assert.equal(opts?.method, 'POST');
      bigBatchCalls += 1;
      const q = new URLSearchParams(opts.body).get('q') || '';
      const count = q.split('\n').filter(Boolean).length;
      return {
        ok: true,
        status: 200,
        async json() {
          return [[[Array.from({ length: count }, (_, i) => `已修复第 ${i + 1} 项`).join('\n'), q]]];
        },
      };
    },
    providerState: { googleTripped: false, myMemoryTripped: false },
  });
  assert.equal(bigBatchCalls, 1);
  assert.equal(bigRes.length, 15);
  assert.equal(bigRes.every((r) => !r.failed && r.text.startsWith('已修复第 ')), true);

  // When both Google and MyMemory return 429, circuit breaker trips after 1 call each (not N calls)
  let g429 = 0;
  let m429 = 0;
  const providerState = { googleTripped: false, myMemoryTripped: false };
  const mock429Fetch = async (url) => {
    if (url.includes('translate.googleapis.com')) {
      g429 += 1;
      return { ok: false, status: 429 };
    }
    m429 += 1;
    return {
      ok: true,
      status: 200,
      async json() {
        return { responseStatus: 429, responseData: { translatedText: 'MYMEMORY WARNING' } };
      },
    };
  };

  const failed = await translateLinesBatched(
    ['Line one.', 'Line two.', 'Line three.', 'Line four.'],
    'zh-CN',
    { fetchFn: mock429Fetch, providerState }
  );
  assert.equal(g429, 1);
  assert.equal(m429, 1);
  assert.equal(providerState.googleTripped, true);
  assert.equal(providerState.myMemoryTripped, true);
  assert.equal(failed.every((r) => r.failed), true);
});
