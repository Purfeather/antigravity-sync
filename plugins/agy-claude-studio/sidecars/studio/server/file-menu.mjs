// Shared by the authenticated Sidecar POST and the trusted main-world Node watchers.
import { accessSync, constants, lstatSync, realpathSync, statSync } from 'node:fs';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { cdp } from './shared.mjs';
import { collectKnownWorkspaceAllowlist, spawnDetachedSafe } from './workspace-inspector.mjs';

const hostEnabled = cdp.createWatcherEnabledReader();
const fail = reason => ({ ok: false, reason });
const feature = new Map([['chat', 'fileLinkContextMenu'], ['tree', 'fileTreeContextMenu'], ['plugin', 'pluginCardContextMenu']]);
const modes = new Set(['open', 'reveal', 'list-tools', 'open-with', 'copy-file']);

// Do not resolve user-supplied program names via PATH, shell associations, or the workspace cwd.
// Paths are host install candidates, not values accepted over either transport.
function installedFileMenuTools({ platform = process.platform, env = process.env, executable = isExecutable } = {}) {
  const tools = [];
  const add = (id, label, kind, candidates) => {
    const bin = candidates.find(p => p && executable(p));
    if (bin) tools.push({ id, label, kind, bin });
  };
  if (platform === 'win32') {
    const under = (base, ...parts) => typeof base === 'string' && /^[a-z]:\\/i.test(base)
      ? path.win32.join(base, ...parts) : null;
    const program = env.ProgramFiles || 'C:\\Program Files';
    const local = env.LOCALAPPDATA;
    const system = env.SystemRoot || 'C:\\Windows';
    for (const [id, label, folder, exe] of [
      ['vscode', 'VS Code', 'Microsoft VS Code', 'Code.exe'], ['cursor', 'Cursor', 'Cursor', 'Cursor.exe'],
      ['antigravity', 'Antigravity', 'Antigravity', 'Antigravity.exe'],
    ]) add(id, label, 'editor', [under(program, folder, exe), under(local, 'Programs', folder, exe)]);
    add('notepad-plus-plus', 'Notepad++', 'text', [under(program, 'Notepad++', 'notepad++.exe')]);
    add('windows-terminal', 'Windows Terminal', 'wt', [under(local, 'Microsoft', 'WindowsApps', 'wt.exe')]);
    add('powershell', 'PowerShell', 'ps', [under(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')]);
    add('explorer', 'Explorer', 'manager', [under(system, 'explorer.exe')]);
  } else if (platform === 'darwin') {
    for (const [id, label, app, cli] of [
      ['vscode', 'VS Code', 'Visual Studio Code', 'code'], ['cursor', 'Cursor', 'Cursor', 'cursor'],
      ['antigravity', 'Antigravity', 'Antigravity', 'antigravity'],
    ]) add(id, label, 'editor', ['/Applications/' + app + '.app/Contents/Resources/app/bin/' + cli]);
    if (executable('/System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal'))
      add('terminal', 'Terminal', 'mac-terminal', ['/usr/bin/open']);
    add('finder', 'Finder', 'manager', ['/usr/bin/open']);
  } else if (platform === 'linux') {
    for (const [id, label, cli] of [['vscode', 'VS Code', 'code'], ['cursor', 'Cursor', 'cursor'], ['antigravity', 'Antigravity', 'antigravity']])
      add(id, label, 'editor', ['/usr/bin/' + cli, '/usr/local/bin/' + cli, '/snap/bin/' + cli]);
    add('terminal', 'Terminal', 'terminal', ['/usr/bin/x-terminal-emulator', '/usr/bin/xterm']);
    add('file-manager', 'File Manager', 'manager', ['/usr/bin/xdg-open']);
  }
  return tools;
}

function isExecutable(p) {
  try { accessSync(p, constants.X_OK); return statSync(p).isFile(); } catch { return false; }
}

function parseMenuUri(uri, platform = process.platform) {
  const filename = cdp.resolveLocalFileUri(uri, platform);
  if (!filename) return null;
  const raw = uri.split('#', 1)[0];
  if (raw.slice(7).includes('//') || raw.includes('?') || /%2f|%5c/i.test(raw) || /(^|[\\/])\.{1,2}(?:[\\/]|$)/.test(filename)) return null;
  if (platform === 'win32' && (/[<>|?*]/.test(filename) || filename.slice(3).split('\\').some(part =>
    /[. ]$/.test(part) || /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part)))) return null;
  const hash = uri.indexOf('#');
  const match = hash < 0 ? null : /^#L?([1-9]\d{0,7})(?::C?([1-9]\d{0,7}))?(?:-L?([1-9]\d{0,7})(?::C?[1-9]\d{0,7})?)?$/i.exec(uri.slice(hash));
  if (hash >= 0 && !match) return null;
  const line = match ? Number(match[1]) : 0;
  const endLine = match?.[3] ? Number(match[3]) : 0;
  if (endLine && endLine < line) return null;
  return { filename, line, column: match ? Number(match[2] || 1) : 0 };
}

// Check containment both BEFORE inspecting descendant components and AFTER canonicalizing.
// Reject junctions/symlinks within an authorized root, special files, and sibling prefix matches.
function authorizedNode(roots, filename, { plugin = false } = {}) {
  for (const root of roots) {
    const rel = path.relative(root, filename);
    if (path.isAbsolute(rel) || rel === '..' || rel.startsWith('..' + path.sep)) continue;
    if (plugin && (!rel || rel.includes(path.sep))) continue;
    try {
      if (!lstatSync(root).isDirectory()) continue;
      const base = realpathSync.native(root);
      let current = base;
      for (const part of rel.split(path.sep).filter(Boolean)) {
        current = path.join(current, part);
        if (lstatSync(current).isSymbolicLink()) return null;
      }
      const canonical = realpathSync.native(current);
      const check = path.relative(base, canonical);
      if (path.isAbsolute(check) || check === '..' || check.startsWith('..' + path.sep)) continue;
      const st = statSync(canonical);
      if (!st.isFile() && !st.isDirectory()) continue;
      if (plugin && (!st.isDirectory() || !lstatSync(path.join(canonical, 'plugin.json')).isFile())) continue;
      return { canonical, directory: st.isDirectory() };
    } catch { /* stale workspace or missing target */ }
  }
  return null;
}

function validateLocalNode(filename, platform = process.platform) {
  try {
    if (platform === 'win32') {
      const root = path.win32.parse(filename).root;
      if (!/^[A-Za-z]:\\$/.test(root) || !lstatSync(root).isDirectory()) return { node: null, reason: 'not-found' };
      let current = root;
      for (const part of filename.slice(root.length).split('\\').filter(Boolean)) {
        current = path.win32.join(current, part);
        if (lstatSync(current).isSymbolicLink()) return { node: null, reason: 'invalid-path' };
      }
      const canonical = realpathSync.native(current);
      const st = statSync(canonical);
      if (!st.isFile() && !st.isDirectory()) return { node: null, reason: 'invalid-path' };
      return { node: { canonical, directory: st.isDirectory() } };
    }
    // Walk every ancestor component before canonicalization so symlinked parent directories cannot escape.
    // On macOS, permit only standard root OS symlinks (/tmp, /var, /etc -> /private/...).
    const parts = filename.split('/').filter(Boolean);
    let current = '/';
    for (let i = 0; i < parts.length; i += 1) {
      current = current === '/' ? '/' + parts[i] : current + '/' + parts[i];
      if (lstatSync(current).isSymbolicLink()) {
        const isDarwinRootAlias = platform === 'darwin' && i === 0 && (parts[0] === 'tmp' || parts[0] === 'var' || parts[0] === 'etc');
        if (!isDarwinRootAlias) return { node: null, reason: 'invalid-path' };
      }
    }
    const canonical = realpathSync.native(current);
    const st = statSync(canonical);
    if (!st.isFile() && !st.isDirectory()) return { node: null, reason: 'invalid-path' };
    return { node: { canonical, directory: st.isDirectory() } };
  } catch (err) {
    return { node: null, reason: err?.code === 'ENOENT' || err?.code === 'ENOTDIR' ? 'not-found' : 'invalid-path' };
  }
}

function menuChildEnv(env, platform) {
  // A tool needs GUI/session and user-directory settings, not the MCP host's
  // provider keys, credentials or language/loader startup overrides.
  const allowed = new Set(('HOME USER LOGNAME TMPDIR LANG LC_ALL LC_CTYPE LC_MESSAGES DISPLAY WAYLAND_DISPLAY ' +
    'XAUTHORITY XDG_RUNTIME_DIR DBUS_SESSION_BUS_ADDRESS XDG_CURRENT_DESKTOP DESKTOP_SESSION ' +
    'SYSTEMROOT WINDIR SYSTEMDRIVE USERPROFILE HOMEDRIVE HOMEPATH USERNAME LOCALAPPDATA APPDATA ' +
    'PROGRAMDATA PROGRAMFILES PROGRAMFILES(X86) PROGRAMW6432 TEMP TMP').split(' '));
  const child = Object.fromEntries(Object.entries(env).filter(([key]) => allowed.has(key.toUpperCase())));
  child.PATH = platform === 'win32' ? path.win32.join(env.SystemRoot || 'C:\\Windows', 'System32') : '/usr/bin:/bin:/usr/local/bin';
  return child;
}

function copyWindowsFile(uri, env, run = execFile) {
  // Static source; even a literal apostrophe, dollar or semicolon in the path is DATA.
  // Validate again on the Windows side (local drive, no device, ADS or reparse point).
  const parts = cdp.prepareLocalFileAction({ mode: 'reveal', target: uri, platform: 'win32' });
  if (!parts.ok) return Promise.resolve(fail('invalid-path'));
  const script = [
    "$ErrorActionPreference='Stop'",
    'Add-Type -LiteralPath $env:AGY_FILE_HELPER',
    "$p=[AgyClaudeStudio.WindowsFileAction]::Validate($env:AGY_FILE_URI,'reveal')",
    'if ([string]::IsNullOrEmpty($p)) { exit 1 }',
    'Add-Type -AssemblyName System.Windows.Forms',
    '$files=New-Object System.Collections.Specialized.StringCollection',
    '[void]$files.Add($p)',
    '[System.Windows.Forms.Clipboard]::SetFileDropList($files)',
  ].join('; ');
  return new Promise(resolve => {
    run(parts.bin, ['-NoProfile', '-NonInteractive', '-STA', '-Command', script], {
      shell: false, windowsHide: true, timeout: 8000, maxBuffer: 16384,
      env: { ...env, AGY_FILE_HELPER: parts.options.env.AGY_FILE_HELPER, AGY_FILE_URI: uri },
    }, err => resolve(err ? fail('clipboard-failed') : { ok: true }));
  });
}

async function performFileMenuAction(data, {
  platform = process.platform, env = process.env, fetchFn = globalThis.fetch,
  conversationId = '', allowedRoots, fallbackWorkspaceUris = null, allowExternalChatActions = false,
  pluginsRoot = path.join(homedir(), '.gemini', 'config', 'plugins'),
  appDataDir = path.join(homedir(), '.gemini', 'antigravity'), executable = isExecutable,
  config = () => cdp.readConfig(), stillCurrent = hostEnabled, nativeAction = cdp.openLocalFileActionAsync,
  validateWindowsPath = (uri, childEnv) => cdp.validateWindowsLocalFileUriAsync(uri, { platform, childEnv }),
  launch = spawnDetachedSafe, clipboard = copyWindowsFile,
} = {}) {
  const explicitSource = data?.source;
  const { mode, uri, source = 'chat', toolId } = data || {};
  const key = feature.get(source);
  const enabled = () => Boolean(key && config()?.[key] !== false);
  if (!enabled()) return fail('disabled');
  if ((source === 'plugin' ? mode !== 'open-plugin' : !modes.has(mode)) ||
      (source === 'tree' && mode === 'open')) return fail('invalid-mode');
  if (mode === 'copy-file' && platform !== 'win32') return fail('unsupported-platform');
  const target = parseMenuUri(uri, platform);
  if (!target) return fail('invalid-path');
  const externalChatAllowed = Boolean(
    allowExternalChatActions && !allowedRoots && explicitSource === 'chat' &&
    (mode === 'reveal' || mode === 'open' || mode === 'copy-file')
  );
  const childEnv = menuChildEnv(env, platform);
  if (!await stillCurrent() || !enabled()) return fail('disabled');
  if (platform === 'win32') {
    // Enforce the native Windows local-drive & ReparsePoint policy before any filesystem traversal,
    // tool discovery, Explorer fast path, or app launcher dispatch.
    const rawTargetUri = 'file:///' + target.filename.replace(/\\/g, '/').split('/').map(encodeURIComponent).join('/').replace(/%3A/i, ':');
    const winCheck = await validateWindowsPath(rawTargetUri, childEnv);
    if (!winCheck?.ok) {
      if (winCheck?.reason === 'not-found') return fail(externalChatAllowed ? 'not-found' : 'path-not-allowed');
      return fail('invalid-path');
    }
  }
  let roots = null;
  if (!externalChatAllowed) {
    if (source === 'plugin') roots = [pluginsRoot];
    else if (allowedRoots) roots = allowedRoots; // transport never accepts test/host options from the payload
    else {
      roots = (await collectKnownWorkspaceAllowlist({ env, fetchFn, rootsOnly: true, conversationId })).dirs;
      // MCP host processes may lack ANTIGRAVITY_CSRF_TOKEN for direct LS RPCs; fall back
      // to host-verified workspace URIs read from the originating Antigravity document.
      if (roots.size === 0 && typeof fallbackWorkspaceUris === 'function') {
        let uris = null;
        try { uris = await fallbackWorkspaceUris(); } catch {}
        if (Array.isArray(uris)) {
          for (const raw of uris.slice(0, 64)) {
            const parsed = typeof raw === 'string' && !raw.includes('#') ? parseMenuUri(raw, platform) : null;
            if (!parsed) continue;
            try {
              if (!lstatSync(parsed.filename).isDirectory()) continue;
              const real = realpathSync.native(parsed.filename);
              roots.add(platform === 'win32' ? real.toLowerCase() : real);
            } catch {}
          }
        }
      }
      if (/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(conversationId)) {
        const artifactDir = authorizedNode([appDataDir], path.join(appDataDir, 'brain', conversationId));
        if (artifactDir?.directory) roots.add(artifactDir.canonical);
      }
    }
  }

  if (!await stillCurrent() || !enabled()) return fail('disabled');
  let node = null;
  let denyReason = 'path-not-allowed';
  if (externalChatAllowed) {
    const validated = validateLocalNode(target.filename, platform);
    node = validated.node;
    if (validated.reason) denyReason = validated.reason;
  } else {
    node = authorizedNode(roots, target.filename, { plugin: source === 'plugin' });
  }
  if (!node) return fail(denyReason);
  const { canonical, directory } = node;
  const localUri = pathToFileURL(canonical).href;
  const native = mode => nativeAction({ mode, target: localUri, platform, childEnv });
  if (mode === 'open-plugin' || mode === 'open') return native('open');
  if (mode === 'reveal') return native('reveal');
  if (mode === 'copy-file') return clipboard(localUri, childEnv);

  const tools = installedFileMenuTools({ platform, env, executable }).filter(tool => !directory || tool.kind !== 'text');
  if (mode === 'list-tools') return { ok: true, tools: tools.map(({ id, label }) => ({ id, label })) };
  const tool = tools.find(t => t.id === toolId);
  if (!tool) return fail('tool-unavailable');
  if (tool.kind === 'manager') return native(directory ? 'open' : 'reveal');
  const plan = planFileMenuLaunch(tool, target, node, platform);
  if (!plan) return fail('tool-unavailable');
  const result = await launch(tool.bin, plan.args, { ...plan.options, env: childEnv });
  return result.ok ? { ok: true } : fail('launcher-failed');
}

function planFileMenuLaunch(tool, target, { canonical, directory }, platform) {
  const cwd = directory ? canonical : (platform === 'win32' ? path.win32 : path.posix).dirname(canonical);
  const options = {};
  let args;
  switch (tool.kind) {
    case 'editor': args = !directory && target.line ? ['-g', canonical + ':' + target.line + ':' + target.column] : [canonical]; break;
    case 'text': if (directory) return null; args = [canonical]; break;
    case 'mac-terminal': args = ['-a', '/System/Applications/Utilities/Terminal.app', cwd]; break;
    // Terminal grammar (including wt's ';' separator) never receives a user path as command text.
    case 'wt': args = ['-d', '.']; options.cwd = cwd; break;
    case 'ps': args = ['-NoProfile', '-NoLogo', '-NoExit']; options.cwd = cwd; break;
    case 'terminal': args = []; options.cwd = cwd; break;
    default: return null;
  }
  return { args, options };
}

export { installedFileMenuTools, parseMenuUri, planFileMenuLaunch, copyWindowsFile, performFileMenuAction };
