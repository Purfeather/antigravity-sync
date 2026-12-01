import { readFileSync } from 'node:fs';

/**
 * RM Guard v1.1.0 — 轻量本地破坏性命令防护（借鉴 dcg 核心规则库）
 * 策略：默认放行（allow），仅对不可逆/高危破坏性命令返回 force_ask 强制弹窗确认。
 * 零外部依赖、零网络请求、不误伤 $item.key / 普通脚本 / 单文件删除。
 */
const RULES = [
  // === 1. 文件系统：递归删除与镜像覆盖 ===
  {
    group: '文件系统',
    name: 'rm 递归删除',
    re: /(?:^|[;&|(\r\n]\s*)(?:sudo\s+)?rm\b[^\r\n;&|]*(?:\s-[a-zA-Z]*[rR]|\s--recursive\b)/i,
  },
  {
    group: '文件系统',
    name: 'PowerShell Remove-Item / ri / del / rd 递归删除',
    re: /(?:^|[;&|(\r\n]\s*)(?:Remove-Item|ri|del|erase|rd|rmdir)\b[^\r\n;&|]*\s-(?:r|rec|recurse)\b/i,
  },
  {
    group: '文件系统',
    name: 'CMD rd / rmdir / del 递归删除 (/s)',
    re: /(?:^|[;&|(\r\n]\s*)(?:rd|rmdir|del|erase)\b[^\r\n;&|]*\s\/s\b/i,
  },
  {
    group: '文件系统',
    name: 'robocopy 镜像/清空覆盖 (/MIR 或 /PURGE)',
    re: /(?:^|[;&|(\r\n]\s*)robocopy\b[^\r\n;&|]*\s\/(?:mir|purge)\b/i,
  },
  {
    group: '文件系统',
    name: '清空回收站 (Clear-RecycleBin)',
    re: /(?:^|[;&|(\r\n]\s*)Clear-RecycleBin\b/i,
  },
  {
    group: '文件系统',
    name: 'Python shutil.rmtree 递归删除',
    re: /\bshutil\.rmtree\s*\(/i,
  },
  {
    group: '文件系统',
    name: 'Node fs.rm / rmSync 递归删除',
    re: /\b(?:rmSync|rm)\s*\([^\r\n)]*recursive\s*:\s*true/i,
  },

  // === 2. Windows 系统与磁盘 ===
  {
    group: '系统磁盘',
    name: '磁盘格式化 / 清空 / 删分区',
    re: /(?:^|[;&|(\r\n]\s*)(?:Format-Volume|Clear-Disk|Remove-Partition|diskpart|mkfs(?:\.\w+)?|wipefs)\b|(?:^|[;&|(\r\n]\s*)format\s+[a-z]:/i,
  },
  {
    group: '系统磁盘',
    name: '删除卷影副本 / 启动项 / 安全擦除',
    re: /\bvssadmin\s+delete\s+shadows\b|\bwmic\s+shadowcopy\s+delete\b|\bbcdedit\s+\/delete\b|\bcipher\s+\/w:/i,
  },
  {
    group: '系统磁盘',
    name: '删除注册表 / 注销 WSL / 删除系统用户',
    re: /(?:^|[;&|(\r\n]\s*)(?:reg\s+delete|wsl\s+--unregister|Remove-LocalUser)\b|\bnet\s+user\b[^\r\n;&|]*\/delete\b/i,
  },
  {
    group: '系统磁盘',
    name: '关机或重启系统',
    re: /(?:^|[;&|(\r\n]\s*)(?:Stop-Computer|Restart-Computer)\b|(?:^|[;&|(\r\n]\s*)shutdown\b[^\r\n;&|]*(?:\/[sr]|-[sr])\b/i,
  },

  // === 3. 破坏性 Git 操作 ===
  {
    group: 'Git',
    name: 'git reset --hard（丢弃未提交改动）',
    re: /\bgit\s+(?:-[^\r\n;&|]*\s+)?reset\b[^\r\n;&|]*--hard\b/i,
  },
  {
    group: 'Git',
    name: 'git push --force / -f（强制覆盖远程历史）',
    re: /\bgit\s+(?:-[^\r\n;&|]*\s+)?push\b[^\r\n;&|]*(?:\s-f\b|--force\b)/i,
  },
  {
    group: 'Git',
    name: 'git clean -f（永久删除未跟踪文件）',
    re: /\bgit\s+(?:-[^\r\n;&|]*\s+)?clean\b[^\r\n;&|]*\s-[a-zA-Z]*f/i,
  },
  {
    group: 'Git',
    name: 'git checkout . / restore .（丢弃全部工作区改动）',
    re: /\bgit\s+(?:-[^\r\n;&|]*\s+)?(?:checkout|restore)\b[^\r\n;&|]*\s(?:--\s+)?\.(?:\s|$|[;&|])/i,
  },
  {
    group: 'Git',
    name: 'git stash drop / clear 或强制删分支 (-D)',
    re: /\bgit\s+(?:-[^\r\n;&|]*\s+)?stash\s+(?:drop|clear)\b|\bgit\s+(?:-[^\r\n;&|]*\s+)?branch\b[^\r\n;&|]*\s-D\b/,
  },

  // === 4. 远程脚本直接管道执行 ===
  {
    group: '远程执行',
    name: '下载并直接执行远程脚本 (curl|bash / irm|iex)',
    re: /(?:\b(?:curl|wget|irm|Invoke-RestMethod|Invoke-WebRequest)\b[^\r\n;&|]*\|\s*(?:sh|bash|zsh|pwsh|powershell|iex|Invoke-Expression)\b|\b(?:iex|Invoke-Expression)\s*\([^\r\n)]*(?:irm|Invoke-RestMethod|Invoke-WebRequest|DownloadString))/i,
  },
];

function main() {
  let raw = '';
  try {
    raw = readFileSync(0, 'utf8');
  } catch {
    process.stdout.write(JSON.stringify({ decision: 'allow' }));
    return;
  }

  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    process.stdout.write(JSON.stringify({ decision: 'allow' }));
    return;
  }

  const cmd = String(payload?.toolCall?.args?.CommandLine ?? payload?.toolCall?.args?.command ?? '');
  if (!cmd.trim()) {
    process.stdout.write(JSON.stringify({ decision: 'allow' }));
    return;
  }

  for (const rule of RULES) {
    if (rule.re.test(cmd)) {
      process.stdout.write(JSON.stringify({
        decision: 'force_ask',
        reason: `⚠️ [RM Guard · ${rule.group}] 检测到高危/不可逆操作（${rule.name}），请核对路径与参数无误后再批准执行。`,
      }));
      return;
    }
  }

  process.stdout.write(JSON.stringify({ decision: 'allow' }));
}

main();
