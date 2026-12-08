import assert from 'node:assert/strict';
import { readFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  extractUiStrings, findUntranslatedUiStrings, formatUiStringReport, main,
} from '../scripts/extract-ui-strings.mjs';

test('lexes compiled React props, immediate text arrays and child arguments without reading free tokens', () => {
  const src = String.raw`
    // jsx("button", {title: "Comment title"})
    const pattern = /jsx\("button"\)/;
    const metadata = {title: "Library catalogue title", placeholder: "Library only"};
    React.createElement("button", {title:"Open\u0020Control Room", "aria-label":"Open controls"}, "Run now", dynamic);
    (0,r.jsx)("input",{placeholder:"Search commands", title:"https://private.invalid/path"});
    r.jsxs("div",{children:["Open controls","Retry connection",n.jsx("img",{alt:"Account avatar preview"})]});
    jsx("div",{children:"Partly static " + userText, title: \`Template \${userText}\`});
    jsx("div",{alt:"secret-value-with-high-entropy-token-12345",title:"/home/specific-user"});
    jsx("p",{children:"userName", title:"ada@example.invalid"});
  `.replaceAll("\\`","`").replaceAll("\\$","$");
  assert.deepEqual(extractUiStrings(src), [
    'Account avatar preview', 'Open Control Room', 'Open controls', 'Retry connection', 'Run now', 'Search commands',
  ]);
});

test('nested dynamic templates do not masquerade as static React UI source', () => {
  const input = 'const t = `outer ${`jsx("p",{title:"Nested template decoy"})`}`; jsx("p",{title:"Real label"});';
  assert.deepEqual(extractUiStrings(input), ['Real label']);
});

test('known bundler provenance boundaries keep third-party UI labels out', () => {
  const input = [
    '// node_modules/vendor/dist/widget.js',
    'jsx("button", {title: "Vendor control"});',
    '// src/settings.tsx',
    '_jsx("button", {title: "Project setting"});',
  ].join('\n');
  assert.deepEqual(extractUiStrings(input), ['Project setting']);
});

test('locale diff reuses dictionary and runtime regex rules without a DOM', async () => {
  const pack = JSON.parse(await readFile(new URL('../locales/zh-CN.json', import.meta.url), 'utf8'));
  const src = 'jsx("p",{children:["File", "file", "Made up control room caption", "2 days ago"]})';
  assert.deepEqual(findUntranslatedUiStrings(extractUiStrings(src), pack), ['Made up control room caption', 'file']);
  const collisions = { lang: 'zh-CN', dict: { Save: '保存', 'Do It': '执行', 'DO IT': '现在办' },
    sentences: [['Follow the instructions below', { Follow: '按照', 'the instructions below': '下面的说明' }]] };
  assert.deepEqual(findUntranslatedUiStrings([
    'Save', 'save', 'Do It', 'do it', 'Follow the instructions below', 'Follow',
  ], collisions), ['Follow', 'do it', 'save']);
  assert.deepEqual(JSON.parse(formatUiStringReport(['New caption'])), { count: 1, strings: ['New caption'] });
  assert.match(formatUiStringReport(['New caption'], 'markdown'), /Candidates: 1[\s\S]*- `New caption`/);
});

test('offline CLI flag, help, privacy-safe errors and no bundle writes', async (t) => {
  const tmp = realpathSync.native(await mkdtemp(join(tmpdir(), 'agy-ui-lex-')));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const bundle = join(tmp, 'bundle.js');
  const source = 'throw new Error("must not execute"); jsx("button",{title:"A new synthetic control"})';
  await writeFile(bundle, source);
  const call = async args => {
    let json = '', errors = '';
    const code = await main(args, {
      stdout: { write: x => { json += x; } },
      stderr: { write: x => { errors += x; } },
    });
    return { code, json, errors };
  };
  const report = await call(['--bundle', bundle]);
  assert.equal(report.code, 0);
  assert.deepEqual(JSON.parse(report.json).strings, ['A new synthetic control']);
  assert.equal(await readFile(bundle, 'utf8'), source);
  assert.match((await call(['--help'])).json, /--bundle/);
  const missing = await call(['--bundle', join(tmp, 'private-input-file.js')]);
  assert.equal(missing.code, 2);
  assert.doesNotMatch(missing.errors, /private-input-file|agy-ui-lex/);
});
