import { spawn } from 'node:child_process';
import { lstatSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';

// Only data crosses stdin. Keep the PowerShell program constant even when
// the profile path contains quotes, brackets, dollar signs or non-ASCII text.
export const WINDOWS_TRASH_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName Microsoft.VisualBasic

function Test-TrashItem([string]$p) {
  $attrs = [IO.File]::GetAttributes($p)
  if ($attrs -band [IO.FileAttributes]::ReparsePoint) { throw 'Unsafe reparse point' }
  if ($attrs -band [IO.FileAttributes]::Directory) {
    foreach ($child in [IO.Directory]::EnumerateFileSystemEntries($p)) {
      Test-TrashItem $child
    }
  } else {
    $handle = [IO.File]::Open($p, 'Open', 'Read', 'None')
    $handle.Dispose()
  }
}

while ($null -ne ($line = [Console]::ReadLine())) {
  try {
    $batch = ConvertFrom-Json -InputObject $line
    $root = [IO.Path]::GetFullPath($batch.root)
    $id = [IO.Path]::GetFileName($batch.paths[-1])
    if ($id -notmatch '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') {
      throw 'Invalid session ID'
    }
    if (-not [Environment]::UserInteractive -or $root -notmatch '^[a-z]:\\' -or
        [IO.DriveInfo]::new([IO.Path]::GetPathRoot($root)).DriveType -ne 'Fixed') {
      throw 'Recycle Bin unavailable on this drive or in this session'
    }
    foreach ($p in $batch.paths) {
      $parent = [IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($p))
      $name = [IO.Path]::GetFileName($p)
      $isBrain = [IO.Path]::GetFileName($parent) -eq 'brain'
      if ([IO.Path]::GetDirectoryName($parent) -ne $root -or
          [IO.Path]::GetFileName($parent) -notin @('brain', 'conversations') -or
          ($isBrain -and $name -ne $id) -or
          (-not $isBrain -and $name -notin @("$id.db", "$id.pb", "$id.db-wal", "$id.db-shm")) -or
          [IO.Directory]::Exists($p) -ne $isBrain -or
          ([IO.File]::GetAttributes($root) -band [IO.FileAttributes]::ReparsePoint) -or
          ([IO.File]::GetAttributes($parent) -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'Unsafe recycle path'
      }
      Test-TrashItem $p
    }
    if (Test-Path -LiteralPath ([IO.Path]::Combine($root, 'annotations', "$id.pbtxt"))) {
      throw 'Session is now annotated'
    }
    foreach ($p in $batch.paths) {
      if ([IO.File]::GetAttributes($p) -band [IO.FileAttributes]::ReparsePoint) { throw 'Unsafe reparse point' }
      if ([IO.Directory]::Exists($p)) {
        [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($p, 'OnlyErrorDialogs', 'SendToRecycleBin')
      } else {
        [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($p, 'OnlyErrorDialogs', 'SendToRecycleBin')
      }
    }
    [Console]::WriteLine('{"ok":true}')
  } catch {
    [Console]::WriteLine((ConvertTo-Json -Compress -InputObject @{ok=$false; error=$_.Exception.Message}))
  }
}
`;

export function serializeTrashBatch(appDataDir, paths) {
  const root = resolve(appDataDir);
  if (!lstatSync(root).isDirectory() || !paths.length) throw new Error('Unsafe recycle root');
  for (const path of paths) {
    const parent = dirname(path);
    if (resolve(path) !== path || dirname(parent) !== root ||
        !['brain', 'conversations'].includes(basename(parent)) || !lstatSync(parent).isDirectory()) {
      throw new Error('Unsafe recycle path');
    }
    const stat = lstatSync(path);
    if (basename(parent) === 'brain' ? !stat.isDirectory() : !stat.isFile()) {
      throw new Error('Unsafe recycle item');
    }
  }
  return JSON.stringify({ root, paths }) + '\n';
}

// One lazy worker for a whole cleanup request. Each line is a separately
// checked session, so the caller can revalidate the next ID after its RPC.
export function createWindowsTrashWorker() {
  const executable = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const child = spawn(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', WINDOWS_TRASH_SCRIPT],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  let error = '';
  child.stderr.on('data', (chunk) => { error = (error + chunk).slice(-1024); });
  child.on('error', (err) => { error = err.message; });
  child.stdin.on('error', (err) => { error = err.message; });
  const replies = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  return {
    async move(batch) {
      if (!child.stdin.writable) throw new Error(error || 'Recycle Bin worker unavailable');
      child.stdin.write(batch, 'utf8');
      const reply = await replies.next();
      if (reply.done) throw new Error(error || 'Recycle Bin worker stopped');
      const result = JSON.parse(reply.value);
      if (result.ok !== true) throw new Error(result.error || 'Recycle Bin failed');
    },
    close() { child.stdin.end(); },
  };
}

function exists(path) {
  return Boolean(lstatSync(path, { throwIfNoEntry: false }));
}

// Use same-volume renames only. A cross-device move must fail without
// copying and unlinking the original. XDG metadata precedes each rename.
export function moveToUnixTrash(paths, platform = process.platform, home = homedir(), dataHome = process.env.XDG_DATA_HOME) {
  if (platform !== 'linux' && platform !== 'darwin') throw new Error('Unsupported system trash');
  const linux = platform === 'linux';
  const base = dataHome && isAbsolute(dataHome) ? dataHome : join(home, '.local', 'share');
  const trash = linux ? join(base, 'Trash') : join(home, '.Trash');
  const files = linux ? join(trash, 'files') : trash;
  const info = join(trash, 'info');
  for (const dir of linux ? [trash, files, info] : [trash]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (!lstatSync(dir).isDirectory()) throw new Error('Unsafe trash directory');
  }
  const now = new Date();
  const date = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 19);
  const moved = [];
  try {
    for (const path of paths) {
      const name = basename(path);
      let target = name;
      let n = 0;
      while (exists(join(files, target)) || (linux && exists(join(info, target + '.trashinfo')))) {
        target = name + '.' + now.getTime() + '-' + ++n;
      }
      const dest = join(files, target);
      const metadata = linux && join(info, target + '.trashinfo');
      if (metadata) {
        const original = encodeURIComponent(path).replace(/%2F/g, '/');
        writeFileSync(metadata, '[Trash Info]\nPath=' + original + '\nDeletionDate=' + date + '\n', { flag: 'wx', mode: 0o600 });
      }
      try {
        renameSync(path, dest);
      } catch (err) {
        if (metadata) unlinkSync(metadata);
        throw err;
      }
      moved.push({ path, dest, metadata });
    }
  } catch (err) {
    for (const { path, dest, metadata } of moved.reverse()) {
      if (exists(path)) continue;
      try {
        renameSync(dest, path);
        if (metadata) unlinkSync(metadata);
      } catch {
        // Leave any unrestored item in the trash with its recovery metadata.
      }
    }
    throw err;
  }
}
