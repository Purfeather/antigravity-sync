import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { readStudioHtml } from '../sidecars/studio/main.mjs';

test('Environment git metadata detects worktree & normalizes remotes, and performEnvironmentActionApi enforces workspace boundary', async () => {
  const { normalizeGitRemoteToWebUrl, inspectWorkspaceGitMeta, performEnvironmentActionApi } = await import('../sidecars/studio/main.mjs');

  assert.deepEqual(normalizeGitRemoteToWebUrl('git@github.com:eosglyph/agy-claude-studio.git'), {
    url: 'https://github.com/eosglyph/agy-claude-studio',
    host: 'github.com',
    isGitHub: true,
  });
  assert.deepEqual(normalizeGitRemoteToWebUrl('https://gitlab.com/org/proj.git'), {
    url: 'https://gitlab.com/org/proj',
    host: 'gitlab.com',
    isGitHub: false,
  });
  assert.equal(normalizeGitRemoteToWebUrl('javascript:alert(1)').url, '');
  assert.equal(normalizeGitRemoteToWebUrl('file:///C:/Windows/win.ini').url, '');
  assert.equal(normalizeGitRemoteToWebUrl('https://github.com/a/b; calc.exe').url, '');

  const tmpRoot = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'agy-env-test-')));
  try {
    const commonGit = path.join(tmpRoot, 'main-repo', '.git');
    const wtGitDir = path.join(commonGit, 'worktrees', 'feat-demo');
    const wtDir = path.join(tmpRoot, 'wt-demo');
    const outsideDir = path.join(tmpRoot, 'outside');
    fs.mkdirSync(wtGitDir, { recursive: true });
    fs.mkdirSync(wtDir, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });
    fs.writeFileSync(path.join(commonGit, 'config'), '[remote "origin"]\n\turl = git@github.com:eosglyph/agy-claude-studio.git\n');
    fs.writeFileSync(path.join(wtGitDir, 'commondir'), '../..\n');
    fs.writeFileSync(path.join(wtGitDir, 'HEAD'), 'ref: refs/heads/claude/adoring-han-edf0d3\n');
    fs.writeFileSync(path.join(wtDir, '.git'), `gitdir: ${wtGitDir}\n`);

    const meta = inspectWorkspaceGitMeta(wtDir);
    assert.equal(meta.isWorktree, true);
    assert.equal(meta.branch, 'claude/adoring-han-edf0d3');
    assert.equal(meta.repoWebUrl, 'https://github.com/eosglyph/agy-claude-studio');
    assert.equal(meta.isGitHub, true);

    const plat = process.platform;
    const isWin = plat === 'win32';
    const isMac = plat === 'darwin';
    const spawned = [];
    const fakeSpawn = (cmd, args, opts) => {
      spawned.push({ cmd, args, opts });
      const handlers = new Map();
      const child = {
        once(ev, fn) { handlers.set(ev, fn); },
        unref() {},
      };
      setImmediate(() => {
        if (cmd === 'wt.exe' || cmd === 'x-terminal-emulator') handlers.get('error')?.({ code: 'ENOENT' });
        else handlers.get('exit')?.(0);
      });
      return child;
    };

    const revealCalls = [];
    const revealViaHelper = await performEnvironmentActionApi(
      { action: 'reveal', path: wtDir },
      {
        allowedDirs: [wtDir],
        revealFn: async (opts) => {
          revealCalls.push(opts);
          return { ok: true, mode: 'reveal' };
        },
        platform: plat,
      }
    );
    assert.equal(revealViaHelper.ok, true);
    assert.equal(revealCalls.length, 1);
    assert.equal(revealCalls[0].mode, 'reveal');
    assert.ok(revealCalls[0].target.startsWith('file:///'), 'Passes file:/// URI to shared reveal helper');

    const revealOk = await performEnvironmentActionApi(
      { action: 'reveal', path: wtDir },
      { allowedDirs: [wtDir], spawnFn: fakeSpawn, platform: plat }
    );
    assert.equal(revealOk.ok, true);
    assert.equal(spawned[0].cmd, isWin ? 'explorer.exe' : isMac ? '/usr/bin/open' : 'xdg-open');
    assert.deepEqual(spawned[0].args, isMac ? ['-R', wtDir] : [wtDir]);
    assert.equal(spawned[0].opts.shell, false);
    assert.equal(spawned[0].opts.windowsHide, false);

    const termOk = await performEnvironmentActionApi(
      { action: 'terminal', path: wtDir },
      { allowedDirs: [wtDir], spawnFn: fakeSpawn, platform: plat }
    );
    assert.equal(termOk.ok, true);
    if (isWin) {
      assert.equal(spawned[1].cmd, 'wt.exe');
      assert.equal(spawned[2].cmd, 'pwsh.exe');
      assert.equal(spawned[2].opts.cwd, wtDir);
      assert.equal(spawned[2].opts.shell, false);
    } else if (isMac) {
      assert.equal(spawned[1].cmd, '/usr/bin/open');
      assert.deepEqual(spawned[1].args, ['-a', 'Terminal', wtDir]);
      assert.equal(spawned[1].opts.cwd, wtDir);
      assert.equal(spawned[1].opts.shell, false);
    } else {
      assert.equal(spawned[1].cmd, 'x-terminal-emulator');
      assert.equal(spawned[2].cmd, 'gnome-terminal');
      assert.equal(spawned[2].opts.cwd, wtDir);
      assert.equal(spawned[2].opts.shell, false);
    }

    const repoOk = await performEnvironmentActionApi(
      { action: 'open-repo', url: 'https://github.com/eosglyph/agy-claude-studio' },
      { allowedUrls: ['https://github.com/eosglyph/agy-claude-studio'], spawnFn: fakeSpawn, platform: plat }
    );
    assert.equal(repoOk.ok, true);

    const blockedDir = await performEnvironmentActionApi(
      { action: 'reveal', path: outsideDir },
      { allowedDirs: [wtDir], spawnFn: fakeSpawn, platform: plat }
    );
    assert.equal(blockedDir.ok, false);
    assert.equal(blockedDir.error, 'path_not_allowed');

    const blockedUrl = await performEnvironmentActionApi(
      { action: 'open-repo', url: 'https://evil.example/repo' },
      { allowedUrls: ['https://github.com/eosglyph/agy-claude-studio'], spawnFn: fakeSpawn, platform: plat }
    );
    assert.equal(blockedUrl.ok, false);
    assert.equal(blockedUrl.error, 'url_not_allowed');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('Environment container worktree detection discovers .repo & worktree/* layouts, selects active branch, and scopes actions safely', async () => {
  const { inspectWorkspaceGitMeta, performEnvironmentActionApi } = await import('../sidecars/studio/main.mjs');

  const tmpRoot = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'agy-env-container-')));
  try {
    const containerRoot = path.join(tmpRoot, 'project-container');
    const repoGit = path.join(containerRoot, '.repo', '.git');
    const wtMainGit = path.join(repoGit, 'worktrees', 'main');
    const wtDevGit = path.join(repoGit, 'worktrees', 'dev');
    const wtOutsideGit = path.join(repoGit, 'worktrees', 'escaped');
    const wtMainDir = path.join(containerRoot, 'worktree', 'main');
    const wtDevDir = path.join(containerRoot, 'worktree', 'dev');
    const notesDir = path.join(containerRoot, 'notes');
    const outsideWtDir = path.join(tmpRoot, 'outside-wt');

    for (const d of [wtMainGit, wtDevGit, wtOutsideGit, wtMainDir, wtDevDir, notesDir, outsideWtDir]) {
      fs.mkdirSync(d, { recursive: true });
    }

    fs.writeFileSync(path.join(repoGit, 'config'), '[remote "origin"]\n\turl = git@github.com:eosglyph/agy-claude-studio.git\n');

    fs.writeFileSync(path.join(wtMainGit, 'commondir'), '../..\n');
    fs.writeFileSync(path.join(wtMainGit, 'HEAD'), 'ref: refs/heads/main\n');
    fs.writeFileSync(path.join(wtMainGit, 'gitdir'), `${path.join(wtMainDir, '.git')}\n`);
    fs.writeFileSync(path.join(wtMainGit, 'index'), 'idx-main');
    fs.writeFileSync(path.join(wtMainDir, '.git'), `gitdir: ${wtMainGit}\n`);

    fs.writeFileSync(path.join(wtDevGit, 'commondir'), '../..\n');
    fs.writeFileSync(path.join(wtDevGit, 'HEAD'), 'ref: refs/heads/dev\n');
    fs.writeFileSync(path.join(wtDevGit, 'gitdir'), `${path.join(wtDevDir, '.git')}\n`);
    fs.writeFileSync(path.join(wtDevGit, 'index'), 'idx-dev');
    fs.writeFileSync(path.join(wtDevDir, '.git'), `gitdir: ${wtDevGit}\n`);

    // External worktree registered in .repo/.git/worktrees but physically outside containerRoot
    fs.writeFileSync(path.join(wtOutsideGit, 'commondir'), '../..\n');
    fs.writeFileSync(path.join(wtOutsideGit, 'HEAD'), 'ref: refs/heads/feat/outside\n');
    fs.writeFileSync(path.join(wtOutsideGit, 'gitdir'), `${path.join(outsideWtDir, '.git')}\n`);
    fs.writeFileSync(path.join(outsideWtDir, '.git'), `gitdir: ${wtOutsideGit}\n`);

    // Make dev clearly newer than main
    const older = new Date('2026-11-27T09:00:00Z');
    const newer = new Date('2026-11-27T11:00:00Z');
    fs.utimesSync(path.join(wtMainGit, 'HEAD'), older, older);
    fs.utimesSync(path.join(wtMainGit, 'index'), older, older);
    fs.utimesSync(path.join(wtDevGit, 'HEAD'), newer, newer);
    fs.utimesSync(path.join(wtDevGit, 'index'), newer, newer);

    // Explicit branchName matching a worktree must stay on that branch (inferredRecent: false)
    const metaExplicit = inspectWorkspaceGitMeta(containerRoot, { branchName: 'main' });
    assert.equal(metaExplicit.isWorktree, true);
    assert.equal(metaExplicit.branch, 'main');
    assert.equal(metaExplicit.worktreeName, 'main');
    assert.equal(metaExplicit.inferredRecent, false);
    assert.equal(fs.realpathSync.native(metaExplicit.worktreePath), fs.realpathSync.native(wtMainDir));

    // Subdirectory cwd inside main worktree must still resolve to main (inferredRecent: false)
    const wtMainSubdir = path.join(wtMainDir, 'src');
    fs.mkdirSync(wtMainSubdir, { recursive: true });
    const metaSubdir = inspectWorkspaceGitMeta(containerRoot, { cwd: wtMainSubdir, branchName: 'unmatched-branch' });
    assert.equal(metaSubdir.branch, 'main');
    assert.equal(metaSubdir.inferredRecent, false);
    assert.equal(fs.realpathSync.native(metaSubdir.worktreePath), fs.realpathSync.native(wtMainDir));
    assert.equal(metaExplicit.repoWebUrl, 'https://github.com/eosglyph/agy-claude-studio');
    assert.equal(metaExplicit.isGitHub, true);
    assert.equal(metaExplicit.worktrees.length, 2, 'Deduplicates .repo and worktree/* entries and excludes outside worktrees');
    assert.equal(metaExplicit.worktrees[0].branch, 'main');
    assert.equal(metaExplicit.worktrees[0].active, true);
    assert.equal(metaExplicit.worktrees[0].relPath, 'worktree/main');
    assert.equal(metaExplicit.worktrees[1].branch, 'dev');
    assert.equal(metaExplicit.worktrees[1].active, false);

    // Without matching branchName/cwd, mtime heuristic selects newer dev (inferredRecent: true)
    const meta = inspectWorkspaceGitMeta(containerRoot, { branchName: 'unmatched-branch' });
    assert.equal(meta.isWorktree, true);
    assert.equal(meta.branch, 'dev');
    assert.equal(meta.worktreeName, 'dev');
    assert.equal(meta.inferredRecent, true);
    assert.equal(fs.realpathSync.native(meta.worktreePath), fs.realpathSync.native(wtDevDir));
    assert.equal(meta.worktrees[0].branch, 'dev');
    assert.equal(meta.worktrees[0].active, true);
    assert.equal(meta.worktrees[0].relPath, 'worktree/dev');
    assert.equal(meta.worktrees[1].branch, 'main');
    assert.equal(meta.worktrees[1].active, false);

    // Equal timestamps tie-break: feature branch > dev > main
    const wtFeatGit = path.join(repoGit, 'worktrees', 'feat-ui');
    const wtFeatDir = path.join(containerRoot, 'worktrees', 'feat-ui');
    fs.mkdirSync(wtFeatGit, { recursive: true });
    fs.mkdirSync(wtFeatDir, { recursive: true });
    fs.writeFileSync(path.join(wtFeatGit, 'commondir'), '../..\n');
    fs.writeFileSync(path.join(wtFeatGit, 'HEAD'), 'ref: refs/heads/feat/branch-tooltip\n');
    fs.writeFileSync(path.join(wtFeatDir, '.git'), `gitdir: ${wtFeatGit}\n`);
    for (const g of [wtMainGit, wtDevGit, wtFeatGit]) {
      fs.utimesSync(path.join(g, 'HEAD'), newer, newer);
      if (fs.existsSync(path.join(g, 'index'))) fs.utimesSync(path.join(g, 'index'), newer, newer);
    }
    const metaTie = inspectWorkspaceGitMeta(containerRoot);
    assert.equal(metaTie.branch, 'feat/branch-tooltip');
    assert.equal(metaTie.worktrees.length, 3);
    assert.equal(metaTie.worktrees[0].relPath, 'worktrees/feat-ui');

    // performEnvironmentActionApi permits child worktrees inside containerRoot, blocks arbitrary subdirs & external worktrees
    const spawned = [];
    const fakeSpawn = (cmd, args, opts) => {
      spawned.push({ cmd, args, opts });
      const handlers = new Map();
      const child = {
        once(ev, fn) { handlers.set(ev, fn); },
        unref() {},
      };
      setImmediate(() => handlers.get('exit')?.(0));
      return child;
    };

    const childWtTerm = await performEnvironmentActionApi(
      { action: 'terminal', path: wtDevDir },
      { allowedDirs: [containerRoot], spawnFn: fakeSpawn, platform: process.platform }
    );
    assert.equal(childWtTerm.ok, true);
    assert.equal(fs.realpathSync.native(spawned[0].opts.cwd), fs.realpathSync.native(wtDevDir));

    const blockedNotes = await performEnvironmentActionApi(
      { action: 'reveal', path: notesDir },
      { allowedDirs: [containerRoot], spawnFn: fakeSpawn, platform: process.platform }
    );
    assert.equal(blockedNotes.ok, false);
    assert.equal(blockedNotes.error, 'path_not_allowed');

    const blockedOutside = await performEnvironmentActionApi(
      { action: 'reveal', path: outsideWtDir },
      { allowedDirs: [containerRoot], spawnFn: fakeSpawn, platform: process.platform }
    );
    assert.equal(blockedOutside.ok, false);
    assert.equal(blockedOutside.error, 'path_not_allowed');

    // Verify Studio HTML dark branch tooltip markup, read-only worktree list rows, and inline script syntax
    const html = readStudioHtml();
    assert.match(html, /id="cd-env-branch-tooltip"/);
    assert.match(html, /function showBranchTooltip\(/);
    assert.match(html, /className = `cd-env-wt-row/);
    assert.doesNotMatch(html, /is-worktree-item|selectedWorktreePath/);
    const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
    assert.ok(scriptMatch && scriptMatch[1], 'Studio HTML contains inline script');
    new vm.Script(scriptMatch[1]);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
