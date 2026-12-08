// Offline maintainer tool. Lexes an explicitly chosen JavaScript bundle; never evaluates it.
import { open, readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import i18nCore from '../src/i18n-core.js';

const reactNames = new Set(['jsx', 'jsxs', 'jsxDEV', '_jsx', '_jsxs', '_jsxDEV', 'createElement']);
const uiProps = new Set(['aria-label', 'aria-description', 'title', 'placeholder', 'alt', 'label', 'children']);
const endLiteral = new Set([',', ')', '}', ']']);
const bundleLimit = 96 * 1024 * 1024;
const defaultPack = new URL('../locales/zh-CN.json', import.meta.url);

// Skip interpolation as syntax, not as a string fragment. A nested template
// can itself contain template syntax or React-looking prose.
function skipTemplateExpression(source, cursor, depth) {
  let braces = 1;
  while (cursor < source.length && braces) {
    const ch = source[cursor++];
    if (ch === '"' || ch === "'" || ch === '`') cursor = quoted(source, cursor - 1, depth).cursor;
    else if (ch === '/' && source[cursor] === '*') {
      const end = source.indexOf('*/', cursor + 1);
      cursor = end < 0 ? source.length : end + 2;
    } else if (ch === '/' && source[cursor] === '/') {
      const end = source.indexOf('\n', cursor + 1);
      cursor = end < 0 ? source.length : end + 1;
    } else if (ch === '{') braces++;
    else if (ch === '}') braces--;
  }
  return cursor;
}

function quoted(source, start, depth = 0) {
  if (depth > 128) throw new RangeError('Template nesting limit exceeded');
  const quote = source[start];
  let cursor = start + 1, value = '', dynamic = false;
  while (cursor < source.length) {
    const ch = source[cursor++];
    if (ch === quote) return { cursor, kind: dynamic ? 'dynamic' : 'string', value };
    if (quote === '`' && ch === '$' && source[cursor] === '{') {
      dynamic = true;
      cursor = skipTemplateExpression(source, cursor + 1, depth + 1);
      continue;
    }
    if (ch !== '\\') {
      if (!dynamic && value.length <= 512) value += ch;
      continue;
    }
    const esc = source[cursor++];
    const escapes = { n: '\n', r: '\r', t: '\t', v: '\v', b: '\b', f: '\f', '0': '\0' };
    if (Object.hasOwn(escapes, esc)) {
      if (value.length <= 512) value += escapes[esc];
    } else if (esc === '\n' || esc === '\r') {
      if (esc === '\r' && source[cursor] === '\n') cursor++;
    } else if (esc === 'x' || esc === 'u') {
      const brace = esc === 'u' && source[cursor] === '{';
      const span = brace
        ? /^\{([a-f\d]{1,6})\}/i.exec(source.slice(cursor, cursor + 8))
        : (esc === 'x' ? /^([a-f\d]{2})/i : /^([a-f\d]{4})/i).exec(source.slice(cursor, cursor + 4));
      if (span && Number.parseInt(span[1], 16) <= 0x10ffff) {
        if (value.length <= 512) value += String.fromCodePoint(Number.parseInt(span[1], 16));
        cursor += span[0].length;
      } else dynamic = true;
    } else if (esc && value.length <= 512) value += esc;
  }
  return { cursor, kind: 'dynamic', value: '' };
}

function* tokens(source) {
  let cursor = 0, previous = '';
  while (cursor < source.length) {
    const ch = source[cursor];
    if (/\s/u.test(ch)) { cursor++; continue; }
    if (source.startsWith('//', cursor)) {
      const end = source.indexOf('\n', cursor + 2);
      const marker = source.slice(cursor + 2, end < 0 ? source.length : end).trim();
      cursor = end < 0 ? source.length : end + 1;
      // Readable esbuild bundles retain source-section comments. Minified
      // bundles need not identify module ownership; treat results as candidates.
      if (/^(?:\.\.??[\\/])?node_modules[\\/][^\s]+\.[cm]?[jt]sx?$/.test(marker)) {
        yield { kind: 'section', value: 'vendor' };
      } else if (/^(?:\.\.??[\\/])?(?:src|app)[\\/][^\s]+\.[cm]?[jt]sx?$/.test(marker)) {
        yield { kind: 'section', value: 'app' };
      }
      continue;
    }
    if (source.startsWith('/*', cursor)) {
      const end = source.indexOf('*/', cursor + 2);
      cursor = end < 0 ? source.length : end + 2;
      continue;
    }
    if (ch === '/' && ['=', '(', '[', '{', ',', ':', ';', 'return', '=>', '!'].includes(previous)) {
      let next = cursor + 1, bracket = false;
      while (next < source.length && source[next] !== '\n') {
        const item = source[next++];
        if (item === '\\') { next++; continue; }
        if (item === '[') bracket = true;
        if (item === ']') bracket = false;
        if (item === '/' && !bracket) break;
      }
      if (source[next - 1] === '/') {
        while (/[a-z]/i.test(source[next] || '')) next++;
        cursor = next;
        previous = 'regex';
        yield { kind: 'regex', value: '' };
        continue;
      }
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      const token = quoted(source, cursor);
      cursor = token.cursor;
      previous = token.kind;
      yield token;
      continue;
    }
    if (/[A-Za-z0-9_$]/.test(ch)) {
      const start = cursor++;
      while (/[A-Za-z0-9_$]/.test(source[cursor] || '')) cursor++;
      previous = source.slice(start, cursor);
      yield { kind: 'word', value: previous };
      continue;
    }
    previous = ch === '=' && source[cursor + 1] === '>' ? '=>' : ch;
    cursor += previous.length;
    yield { kind: 'punct', value: previous };
  }
}

function isUiCopy(raw) {
  if (typeof raw !== 'string' || raw.length > 180 || /[\u0000-\u001f\u007f]/.test(raw)) return false;
  const s = raw.trim();
  if (s.length < 2 || !/[A-Za-z]{2}/.test(s) || /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(s)) return false;
  if (/(?:[\\/<>{}`@]|(?:\b\w+\.\w{2,}\b)|\b[0-9a-f]{8}-[a-f0-9-]{13,}\b|[A-Za-z0-9_-]{24,})/i.test(s)) return false;
  if (/^(?:undefined|null|true|false|warning|debug|webpack|production|development|default|className|jsx|props|React|TODO)$/i.test(s)) return false;
  return !/(?:\b\w+_\w+\b|\b[a-z]+[A-Z][a-zA-Z0-9]*\b|=>|^--|^function\s|^error:)/.test(s);
}

export function extractUiStrings(source) {
  if (typeof source !== 'string') throw new TypeError('Expected bundle source text');
  const found = new Set(), stack = [], recent = [];
  let pending = null, vendor = false;
  for (const token of tokens(source)) {
    const { kind, value } = token;
    if (kind === 'section') {
      vendor = value === 'vendor';
      pending = null;
      continue;
    }
    if (pending !== null) {
      if (kind === 'punct' && endLiteral.has(value) && isUiCopy(pending)) {
        found.add(pending.trim().replace(/ {2,}/g, ' '));
      }
      pending = null;
    }
    const top = stack.at(-1);
    const prev = recent.at(-1);
    const prev2 = recent.at(-2);
    if (!vendor && kind === 'string' && value.length <= 180) {
      if (top?.props && prev?.value === ':' && uiProps.has(prev2?.value)) pending = value;
      if (top?.childArray && ['[', ','].includes(prev?.value)) pending = value;
      if (top?.react === 'createElement' && top.arg >= 2 && prev?.value === ',') pending = value;
    }
    if (kind === 'punct') {
      if (value === '(') {
        const direct = reactNames.has(prev?.value) && prev.kind === 'word';
        // Babel/TS commonly emit (0, runtime.jsx)(...) to drop the receiver.
        const detached = prev?.value === ')' && reactNames.has(prev2?.value) &&
          recent.at(-3)?.value === '.' && recent.at(-5)?.value === ',';
        stack.push({ end: ')', react: direct ? prev.value : detached ? prev2.value : '', arg: 0 });
      } else if (value === '{') {
        stack.push({ end: '}', props: Boolean(top?.react && top.arg === 1 && prev?.value === ',') });
      } else if (value === '[') {
        stack.push({ end: ']', childArray: Boolean(top?.props && prev?.value === ':' && prev2?.value === 'children') });
      } else if (top?.end === value) {
        stack.pop();
      } else if (value === ',' && top?.react) {
        top.arg++;
      }
    }
    recent.push(token);
    if (recent.length > 6) recent.shift();
  }
  return [...found].sort();
}

export function findUntranslatedUiStrings(strings, pack) {
  if (!Array.isArray(strings) || !pack?.dict || typeof pack.dict !== 'object') throw new TypeError('Invalid strings or locale pack');
  const translator = i18nCore.createDomTranslator(() => pack);
  translator.setLanguage('zh-CN');
  try {
    const sentences = new Set((Array.isArray(pack.sentences) ? pack.sentences : [])
      .filter(row => Array.isArray(row) && typeof row[0] === 'string').map(row => row[0]));
    return [...new Set(strings)].filter(s => isUiCopy(s) &&
      !Object.hasOwn(pack.dict, s) && !sentences.has(s) && translator.t(s) == null).sort();
  } finally {
    translator.destroy();
  }
}

export function formatUiStringReport(strings, format = 'json') {
  if (format === 'json') return JSON.stringify({ count: strings.length, strings }, null, 2) + '\n';
  if (format === 'markdown') {
    return ['# Untranslated UI candidates', '', `Candidates: ${strings.length}`, '',
      ...strings.map(s => '- `' + s + '`'), ''].join('\n');
  }
  throw new TypeError('Format must be json or markdown');
}

export async function main(args = process.argv.slice(2), { stdout = process.stdout, stderr = process.stderr } = {}) {
  const help = 'Usage: node scripts/extract-ui-strings.mjs --bundle <local.js> [--format json|markdown] [--locale <locales/zh-CN.json>]\n';
  try {
    const { values } = parseArgs({ args, options: {
      bundle: { type: 'string' }, format: { type: 'string', default: 'json' },
      locale: { type: 'string' }, help: { type: 'boolean', short: 'h' },
    } });
    if (values.help) { stdout.write(help); return 0; }
    if (!values.bundle || !['json', 'markdown'].includes(values.format)) {
      stderr.write(help); return 2;
    }
    const handle = await open(values.bundle, 'r');
    let source;
    try {
      const st = await handle.stat();
      if (!st.isFile() || st.size > bundleLimit) {
        stderr.write('Bundle must be a regular file of at most 96 MiB.\n'); return 2;
      }
      const bytes = Buffer.alloc(st.size);
      let read = 0;
      while (read < bytes.length) {
        const result = await handle.read(bytes, read, bytes.length - read, read);
        if (!result.bytesRead) break;
        read += result.bytesRead;
      }
      source = bytes.toString('utf8', 0, read);
    } finally { await handle.close(); }
    const pack = JSON.parse(await readFile(values.locale || defaultPack, 'utf8'));
    stdout.write(formatUiStringReport(findUntranslatedUiStrings(extractUiStrings(source), pack), values.format));
    return 0;
  } catch {
    // Don't echo CLI arguments, local paths, raw bundle contents, or filesystem errors.
    stderr.write('Could not scan the bundle or locale pack. Use --help for options.\n');
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main();
}
