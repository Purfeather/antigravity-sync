import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const css = fs.readFileSync(path.join(root, 'src', 'style.css'), 'utf8');
const cssNoComments = css.replace(/\/\*[\s\S]*?\*\//g, '');

function extractRuleBody(source, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`);
  const match = source.match(re);
  return match ? match[1] : null;
}

test('media-modal floating header capsule stacks above preview image and stays clickable', () => {
  const headerSelector = 'html[data-ag-cs-style][data-ag-cs-glass="on"] [data-testid="media-modal-header"]';
  const headerBody = extractRuleBody(cssNoComments, headerSelector);
  assert.ok(headerBody, 'glass media-modal-header rule must exist');

  assert.match(headerBody, /position:\s*absolute\s*!important\s*;/, 'header stays floating overlay');
  assert.match(headerBody, /pointer-events:\s*none\s*!important\s*;/, 'transparent header bar passes clicks through');

  const zMatch = headerBody.match(/z-index:\s*(\d+)\s*!important\s*;/);
  assert.ok(zMatch, 'floating media-modal-header must declare an explicit positive z-index !important');
  const zVal = Number(zMatch[1]);
  assert.ok(
    zVal > 0 && zVal < 8000,
    `media-modal-header z-index (${zVal}) must be > 0 (above transformed media-modal-image) and < 8000 (below host portaled tooltips/menus)`
  );

  // Must not introduce a Backdrop Root on the header container, which would break child backdrop-filter blur.
  assert.doesNotMatch(headerBody, /isolation:\s*isolate/, 'media-modal-header must not set isolation: isolate');

  // Inner capsule keeps pointer-events: auto and frosted glass blur.
  const capsuleMatch = cssNoComments.match(
    /html\[data-ag-cs-style\]\[data-ag-cs-glass="on"\] \[data-testid="media-modal-header"\] > div,\s*html\[data-ag-cs-style\]\[data-ag-cs-glass="on"\] \[data-testid="media-modal-zoom-controls"\]\s*\{([^}]*)\}/
  );
  assert.ok(capsuleMatch, 'glass capsule rule must exist');
  assert.match(capsuleMatch[1], /pointer-events:\s*auto\s*!important\s*;/, 'action capsule remains clickable');
  assert.match(capsuleMatch[1], /backdrop-filter:\s*blur\(/, 'action capsule preserves frosted glass blur');
});

test('media-modal rules introduce no forbidden document-wide :has() or universal scrollbar selectors', () => {
  const start = cssNoComments.indexOf('html[data-ag-cs-style][data-ag-cs-glass="on"] [data-testid="media-modal-header"]');
  const end = cssNoComments.indexOf('html[data-ag-cs-style][data-ag-cs-glass="on"][data-ag-cs-composer="on"]', start);
  assert.ok(start >= 0 && end > start, 'section 13.2 media-modal block exists');
  const block = cssNoComments.slice(start, end);

  assert.equal(/:has\(/.test(block), false, 'media-modal block must not use :has()');
  assert.equal(/\*\s*\{[^}]*scrollbar-width/.test(cssNoComments), false, 'style.css must not use * { scrollbar-width }');
  assert.equal(/(?:^|[\s,}])(?:\*|div):has\(/m.test(cssNoComments), false, 'no document-wide *:has() or div:has()');
  assert.equal(/:has\([^)]*\*/.test(cssNoComments), false, 'no wildcard :has(... *)');
  assert.equal(/:has\(\[role=/.test(cssNoComments), false, 'no :has([role="..."])');
});
