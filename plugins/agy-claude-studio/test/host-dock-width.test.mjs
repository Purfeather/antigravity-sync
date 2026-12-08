import test from 'node:test';
import assert from 'node:assert/strict';
import core from '../src/sidecar-core.js';
import mount from '../src/ui-runtime.js';
import vm from 'node:vm';

test('Dock content floor accounts for shell edges, bounded independently of the preferred width', () => {
  const { clampDockMinWidth: min, clampPinnedDockWidth: width } = core;
  assert.equal(min(302.2, 14), 317);
  assert.equal(min(50, 1), 250);
  assert.equal(min(339, 14), 340);
  for (const bad of [undefined, null, false, '340', NaN, Infinity, -Infinity, -30, 0]) assert.equal(min(bad, 14), 250);
  assert.equal(width(260, 1200, false, 329, 4), 333);
  assert.equal(width(460, 1200, false, 329, 4), 460);
  assert.equal(width(999, 1200, false, 1000), 480);
  assert.equal(width(NaN, 1200, false), 310);
  assert.equal(width(260, 560.9, true, 330), 220);
  assert.equal(width(260, 900, false, 330), 252);
  for (const w of [320, 0, -1, NaN, Infinity]) assert.equal(width(260, w, true, 330), 0);
});

test('width target is independently derived from matching registered Studio slot and iframe URLs', () => {
  const id = 'agy-claude-studio/studio';
  const plugin = 'plugin://agy-claude-studio--studio-4332';
  const http = 'http://127.0.0.1:4332/agy-claude-studio--studio/';
  const origin = (src, slot = src, sid = id) => core.dockWidthTargetOrigin(src, slot, sid);
  assert.equal(origin(plugin + '/?conversationId=1'), plugin);
  assert.equal(origin(http + '?conversationId=1', http), 'http://127.0.0.1:4332');
  assert.equal(origin('https://[::1]:4332/agy-claude-studio--studio'), 'https://[::1]:4332');
  const root = 'http://127.0.0.1:4332/';
  assert.equal(origin(root + '?conversationId=1', root), 'http://127.0.0.1:4332');
  assert.equal(origin(root, http), null);
  assert.equal(origin(http, root), null);
  assert.equal(origin(root, root, 'other/sidecar'), null);
  assert.equal(origin(root, root.replace('4332', '4333')), null);
  assert.equal(origin(http, null), null);
  assert.equal(origin(plugin, '', id), null);
  assert.equal(origin(http, http, 'other/sidecar'), null);
  assert.equal(origin(http, http.replace('4332', '4333')), null);
  assert.equal(origin(plugin, plugin.replace('4332', '4333')), null);
  for (const invalid of ['file:///studio', 'about:blank', 'null', '*', 'plugin://other',
    plugin + '.example.test/', plugin + '-preview/', http.replace('127.0.0.1', '127.0.0.1.example.test'),
    http.replace('127.0.0.1', 'user@127.0.0.1'), http.replace('--studio/', '--another/'),
    'https://example.test/agy-claude-studio--studio/']) assert.equal(origin(invalid), null);
});

test('the standalone orphan sweep disposes the width binding and never touches React slot style', () => {
  const edges = new Set(['left', 'top', 'width', 'height'].map(e => '--ag-cs-dock-slot-' + e));
  const overlay = { style: { removeProperty: k => edges.delete(k) } };
  const attrs = new Map([['data-testid', 'sidecar-iframe-slot'], ['data-ag-cs-docked-slot', '1']]);
  const slot = {
    parentElement: overlay, getAttribute: k => attrs.get(k), hasAttribute: k => attrs.has(k),
    getAttributeNames: () => [...attrs.keys()], removeAttribute: k => attrs.delete(k),
    get style() { assert.fail('the orphan sweep must not access React slot style'); },
  };
  const document = { querySelectorAll: sel => sel.includes('[data-ag-cs-docked-slot]') ? [slot] : [] };
  let disposals = 0;
  vm.runInNewContext('(' + mount.clearRuntimeDom + ')()', {
    document, [Symbol.for('ag-cs.dock-width-cleanup')]: () => { disposals++; },
  });
  assert.equal(disposals, 1);
  assert.equal(edges.size, 0);
  assert.equal(attrs.has('data-ag-cs-docked-slot'), false);
});
