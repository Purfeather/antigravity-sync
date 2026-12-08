import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ai from '../src/ai-translate-core.js';
import { getNotifyConfigApi, saveNotifyConfigApi, testNotifyApi } from '../sidecars/studio/server/integrations.mjs';

test('notification drafts and saves bind hidden recipient identifiers to their original server', async t => {
  const dataDir = realpathSync.native(mkdtempSync(join(tmpdir(), 'studio-notify-boundary-')));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const ctx = { dataDir, language: 'en', fetchFn: null }; // offline for every test action
  for (const [channel, dest, recipient, credential] of [
    ['ntfy', 'serverUrl', 'topic', 'token'],
    ['telegram', 'apiBase', 'chatId', 'botToken'],
  ]) {
    const config = (fields) => ({ channel, channels: { [channel]: fields } });
    saveNotifyConfigApi(config({ [dest]: 'https://one.invalid', [recipient]: 'fixture-recipient',
      [credential]: 'fixture-credential' }), ctx);
    const initial = saveNotifyConfigApi({ suppressChildNotifications: false }, ctx);
    assert.equal(initial.configured, true);
    assert.deepEqual(new Set(initial.savedFields[channel]), new Set([dest, recipient, credential]));
    assert.doesNotMatch(JSON.stringify(initial), /fixture-recipient|fixture-credential/);

    const replacement = config({ [dest]: 'https://two.invalid', [credential]: 'replacement-credential' });
    assert.equal((await testNotifyApi(replacement, ctx)).error, 'not_configured');
    assert.equal(getNotifyConfigApi(ctx).configured, true, 'testing an incomplete draft must not change the saved settings');

    const saved = saveNotifyConfigApi(replacement, ctx);
    assert.equal(saved.configured, false);
    assert.deepEqual(new Set(saved.savedFields[channel]), new Set([dest, credential]));
    const rebound = saveNotifyConfigApi(config({ [recipient]: 'replacement-recipient' }), ctx);
    assert.equal(rebound.configured, true);
    assert.doesNotMatch(JSON.stringify(rebound), /replacement-recipient|replacement-credential/);
  }
});

test('both fixed Google transports disallow redirects and expose only public output', async t => {
  const dataDir = realpathSync.native(mkdtempSync(join(tmpdir(), 'studio-translation-boundary-')));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const marker = 'fixture-private-marker';
  const deadline = new AbortController().signal;
  t.mock.method(AbortSignal, 'timeout', ms => { assert.equal(ms, 1500); return deadline; });
  const ctx = { text: 'sample', env: {}, pluginDataDir: dataDir, force: true, timeoutMs: 1500, configOverride: { apiKey: marker, fallbackModel: '' } };
  for (const fallback of [false, true]) {
    const seen = [];
    const result = await ai.translateText({ ...ctx, fetchImpl: async (raw, init) => {
      const host = new URL(raw).hostname;
      seen.push(host);
      assert.equal(init.signal, deadline);
      assert.equal(init.redirect, 'error');
      assert.equal(init.credentials, 'omit');
      if (host === 'generativelanguage.googleapis.com') {
        return fallback ? new Response(null, { status: 503 })
          : Response.json({ candidates: [{ content: { parts: [{ text: 'sample ' + marker }] } }] });
      }
      assert.equal(host, 'translate.googleapis.com');
      assert.ok(!Object.hasOwn(init.headers, 'x-goog-api-key'));
      return Response.json([[['sample ' + marker]]]);
    } });
    assert.deepEqual(seen, fallback ? ['generativelanguage.googleapis.com', 'translate.googleapis.com'] : ['generativelanguage.googleapis.com']);
    assert.equal(result.ok, true);
    assert.equal(result.translatedText, 'sample [REDACTED]');
    assert.ok(!JSON.stringify(result).includes(marker));
  }
  const failure = await ai.translateText({ ...ctx, configOverride: { apiKey: '' },
    fetchImpl: async () => new Response('fixture only') });
  assert.equal(failure.error, 'invalid_response');
});
