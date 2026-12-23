import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PLUGIN_ROOT = path.resolve(__dirname, '..');
export const RULES_DB_DIR = path.join(PLUGIN_ROOT, 'rules-db');

export function buildEnvMap(env = process.env) {
  const map = new Map();
  for (const [k, v] of Object.entries(env || {})) {
    if (typeof v === 'string' && v.length > 0) {
      map.set(k.toUpperCase(), v);
    }
  }
  const userProfile = map.get('USERPROFILE') || '';
  const localAppData = map.get('LOCALAPPDATA') || (userProfile ? path.join(userProfile, 'AppData', 'Local') : '');
  const appData = map.get('APPDATA') || (userProfile ? path.join(userProfile, 'AppData', 'Roaming') : '');
  const programData = map.get('PROGRAMDATA') || 'C:\\ProgramData';
  const systemDrive = map.get('SYSTEMDRIVE') || 'C:';
  const winDir = map.get('WINDIR') || `${systemDrive}\\Windows`;
  const tempDir = map.get('TEMP') || map.get('TMP') || (localAppData ? path.join(localAppData, 'Temp') : '');

  const defaults = {
    USERPROFILE: userProfile,
    LOCALAPPDATA: localAppData,
    APPDATA: appData,
    PROGRAMDATA: programData,
    COMMONAPPDATA: programData,
    SYSTEMDRIVE: systemDrive,
    WINDIR: winDir,
    SYSTEMROOT: winDir,
    TEMP: tempDir,
    TMP: tempDir,
    PUBLIC: map.get('PUBLIC') || `${systemDrive}\\Users\\Public`,
    DOCUMENTS: userProfile ? path.join(userProfile, 'Documents') : '',
    MYDOCUMENTS: userProfile ? path.join(userProfile, 'Documents') : '',
    PICTURES: userProfile ? path.join(userProfile, 'Pictures') : '',
    MUSIC: userProfile ? path.join(userProfile, 'Music') : '',
    VIDEO: userProfile ? path.join(userProfile, 'Videos') : '',
    LOCALLOWAPPDATA: userProfile ? path.join(userProfile, 'AppData', 'LocalLow') : '',
    LOCALLOW: userProfile ? path.join(userProfile, 'AppData', 'LocalLow') : '',
  };
  for (const [k, v] of Object.entries(defaults)) {
    if (v && !map.has(k)) map.set(k, v);
  }
  return map;
}

export function expandWinEnv(rawPath, envMap = buildEnvMap()) {
  if (typeof rawPath !== 'string' || !rawPath.trim()) return null;
  let unresolved = false;
  const expanded = rawPath.trim().replace(/%([^%]+)%/g, (full, name) => {
    const val = envMap.get(String(name).toUpperCase());
    if (val === undefined) {
      unresolved = true;
      return full;
    }
    return val;
  });
  if (unresolved || expanded.includes('%')) return null;
  const full = /^[a-z]:$/i.test(expanded) ? expanded + '\\' : expanded;
  if (!/^[a-z]:[\\/]/i.test(full) || full.slice(2).includes(':') || full.split(/[\\/]/).includes('..')) return null;
  const normalized = path.win32.normalize(full);
  return normalized.length > 3 ? normalized.replace(/\\$/, '') : normalized;
}

export function parseFileKey(rawValue, envMap = buildEnvMap()) {
  if (typeof rawValue !== 'string' || !rawValue.includes('|')) return null;
  const parts = rawValue.split('|').map(p => p.trim());
  const rawDir = parts[0];
  if (!parts[1] || parts.slice(2).some(f => !/^(RECURSE|REMOVESELF)$/i.test(f))) return null;
  const rawPattern = parts[1];
  const flags = new Set(parts.slice(2).map(f => f.toUpperCase()));
  const dir = expandWinEnv(rawDir, envMap);
  if (!dir) return null;
  const patterns = rawPattern.split(';').map(p => p.trim()).filter(Boolean);
  if (!patterns.length) return null;
  return {
    dir,
    patterns,
    recurse: flags.has('RECURSE') || flags.has('REMOVESELF'),
    removeSelf: flags.has('REMOVESELF'),
  };
}

const sensitive = /password|cookies?|chat[\s_-]*(history|log)|saved|backups?|savegame|tencent files|wechat files|xwechat_files|session|token|credential|bookmark|history|login data|autofill|private key/i;

export function parseWinapp2Ini(content, envMap = buildEnvMap(), stats = {}) {
  stats.skippedEntries = 0;
  stats.skippedKeys = 0;
  const clean = String(content || '').replace(/^\uFEFF/, '');
  const lines = clean.split(/\r?\n/);
  const entries = [];
  let current = null;

  const flush = () => {
    if (!current) return;
    if (current.fileKeys.length > 0) {
      entries.push({
        id: `winapp2:${current.name}`,
        source: 'winapp2',
        name: current.name,
        category: current.section || 'Winapp2',
        risk: current.sensitive ? 'sensitive' : 'caution',
        excludes: current.excludes,
        unsupportedExclude: current.unsupportedExclude,
        unresolvedDetect: current.unresolvedDetect,
        registryDetect: current.registryDetect,
        warning: current.warning || null,
        detectFiles: current.detectFiles,
        fileKeys: current.fileKeys,
        notes: current.warning || `Winapp2.ini (${current.section || 'General'})`,
      });
    } else stats.skippedEntries++;
    current = null;
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith(';')) continue;
    if (line.startsWith('[') && line.endsWith(']')) {
      flush();
      const rawName = line.slice(1, -1).trim();
      current = {
        name: rawName.replace(/\s*\*$/, '').trim(),
        section: '',
        warning: '',
        sensitive: sensitive.test(rawName),
        excludes: [],
        unsupportedExclude: false,
        unresolvedDetect: false,
        registryDetect: false,
        detectFiles: [],
        fileKeys: [],
      };
      continue;
    }
    if (!current) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) {
      if (/^ExcludeKey/i.test(line)) current.unsupportedExclude = true;
      continue;
    }
    const key = line.slice(0, eq).trim();
    const val = line.slice(eq + 1).trim();
    const upperKey = key.toUpperCase();

    if (upperKey === 'SECTION' || upperKey === 'LANGSECREF') {
      if (!current.section) current.section = val;
    } else if (upperKey === 'WARNING') {
      current.warning = val;
      if (sensitive.test(val)) current.sensitive = true;
    } else if (upperKey.startsWith('EXCLUDEKEY')) {
      const parts = val.split('|').map(s => s.trim());
      const [kind, rawDir, mask] = parts;
      const dir = expandWinEnv(rawDir, envMap);
      const patterns = mask?.split(';').map(s => s.trim()).filter(Boolean);
      if (!/^EXCLUDEKEY\d+$/.test(upperKey) || parts.length !== 3 || !/^(FILE|PATH)$/i.test(kind) ||
          !dir || !patterns?.length || /[\\/]/.test(mask)) {
        current.unsupportedExclude = true;
        stats.skippedKeys++;
      } else current.excludes.push({ kind: kind.toUpperCase(), dir, patterns });
    } else if (/^DETECT\d*$/.test(upperKey)) {
      current.registryDetect = true;
    } else if (/^DETECTFILE\d*$/.test(upperKey)) {
      const expanded = expandWinEnv(val, envMap);
      if (expanded) current.detectFiles.push(expanded);
      else {
        current.unresolvedDetect = true;
        stats.skippedKeys++;
      }
    } else if (/^FILEKEY\d+$/.test(upperKey)) {
      const fk = parseFileKey(val, envMap);
      if (sensitive.test(val)) current.sensitive = true;
      if (fk) current.fileKeys.push(fk);
      else stats.skippedKeys++;
    }
  }
  flush();
  return entries;
}

export function loadCustomTable(filePath, sourceName, envMap = buildEnvMap()) {
  if (!fs.existsSync(filePath)) return [];
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  const list = Array.isArray(raw?.entries) ? raw.entries : [];
  return list.map(item => {
    const fileKeys = (item.targets || [])
      .map(t => expandWinEnv(t, envMap))
      .filter(Boolean)
      .map(dir => ({ dir, patterns: ['*'], recurse: true, removeSelf: false }));
    return {
      id: item.id || `${sourceName}:${item.name}`,
      source: sourceName,
      name: item.name,
      category: item.category || sourceName,
      risk: ['safe', 'caution', 'sensitive'].includes(item.risk) ? item.risk : 'caution',
      warning: item.risk === 'sensitive' ? item.notes : null,
      detectFiles: [],
      fileKeys,
      notes: item.notes || '',
    };
  });
}

export function readMetadata(dbDir = RULES_DB_DIR) {
  const metaPath = path.join(dbDir, 'metadata.json');
  if (!fs.existsSync(metaPath)) return null;
  return JSON.parse(fs.readFileSync(metaPath, 'utf8'));
}

export function writeMetadataAtomic(meta, dbDir = RULES_DB_DIR) {
  const metaPath = path.join(dbDir, 'metadata.json');
  const tmpPath = `${metaPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(meta, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' });
  fs.renameSync(tmpPath, metaPath);
}

export function daysSince(isoString, nowMs = Date.now()) {
  if (!isoString) return null;
  const ts = Date.parse(isoString);
  if (!Number.isFinite(ts)) return null;
  return Math.max(0, Math.floor((nowMs - ts) / 86_400_000));
}

export function loadAllRules({ dbDir = RULES_DB_DIR, source = 'all', env = process.env, stats = {} } = {}) {
  const envMap = buildEnvMap(env);
  const rules = [];
  if (source === 'all' || source === 'cn') {
    rules.push(...loadCustomTable(path.join(dbDir, 'cn-apps.json'), 'cn', envMap));
  }
  if (source === 'all' || source === 'dev') {
    rules.push(...loadCustomTable(path.join(dbDir, 'dev-ai.json'), 'dev', envMap));
  }
  if (source === 'all' || source === 'winapp2') {
    const iniPath = path.join(dbDir, 'winapp2.ini');
    if (fs.existsSync(iniPath)) {
      rules.push(...parseWinapp2Ini(fs.readFileSync(iniPath, 'utf8'), envMap, stats));
    }
  }
  return rules;
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let idx = 0;
  let n = bytes;
  while (n >= 1024 && idx < units.length - 1) {
    n /= 1024;
    idx++;
  }
  return `${n >= 100 ? n.toFixed(0) : n >= 10 ? n.toFixed(1) : n.toFixed(2)} ${units[idx]}`;
}
