import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';

/**
 * Execute a single JSON-RPC call against an on-demand `codex app-server --stdio` child process.
 * Always terminates the child cleanly so no lingering processes or SQLite locks remain.
 */
export function callCodexAppServer(codexPath, method, params = {}, options = {}) {
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 12000;
  const spawnFn = options.spawnFn || spawn;

  return new Promise((resolve, reject) => {
    if (!codexPath) {
      reject(new Error('Codex executable path not found'));
      return;
    }

    let settled = false;
    let buf = '';
    let stderrBuf = '';

    const child = spawnFn(codexPath, ['app-server', '--stdio'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    const cleanup = () => {
      clearTimeout(timer);
      try {
        if (!child.killed) child.kill();
      } catch {
        // ignore
      }
    };

    const finishOk = (value) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };

    const finishErr = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err instanceof Error ? err : new Error(String(err)));
    };

    const timer = setTimeout(() => {
      finishErr(new Error(`codex app-server timeout (${timeoutMs}ms) calling ${method}`));
    }, timeoutMs);
    timer.unref?.();

    child.on('error', (err) => {
      finishErr(new Error(`Failed to spawn codex app-server: ${err.message}`));
    });

    child.on('exit', (code, signal) => {
      if (!settled) {
        const detail = stderrBuf.trim().slice(0, 300);
        finishErr(
          new Error(
            `codex app-server exited before responding (code=${code}, signal=${signal})${detail ? `: ${detail}` : ''}`
          )
        );
      }
    });

    child.stderr?.setEncoding('utf8').on('data', (chunk) => {
      if (stderrBuf.length < 4096) stderrBuf += chunk;
    });

    child.stdout?.setEncoding('utf8').on('data', (chunk) => {
      buf += chunk;
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() ?? '';

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }

        if (msg.id === 1) {
          if (msg.error) {
            finishErr(new Error(msg.error.message || 'codex app-server initialize error'));
            return;
          }
          try {
            child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'initialized' }) + '\n');
            child.stdin.write(
              JSON.stringify({ jsonrpc: '2.0', id: 2, method, params }) + '\n'
            );
          } catch (err) {
            finishErr(err);
            return;
          }
        } else if (msg.id === 2) {
          if (msg.error) {
            finishErr(
              new Error(msg.error.message || `RPC error calling ${method} (code=${msg.error.code})`)
            );
          } else {
            finishOk(msg.result);
          }
          return;
        }
      }
    });

    try {
      child.stdin.write(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            clientInfo: { name: 'antigravity-codex-monitor', version: '1.0.0' },
            capabilities: {},
          },
        }) + '\n'
      );
    } catch (err) {
      finishErr(err);
    }
  });
}

/**
 * Normalize rate limit response from `account/rateLimits/read` into a clean UI-friendly shape.
 */
export function normalizeRateLimitsResponse(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const rl = raw.rateLimits || {};

  const normalizeWindow = (win) => {
    if (!win || typeof win !== 'object') return null;
    const usedPercent = clampPercent(win.usedPercent ?? win.used_percent);
    const remainingPercent = Math.max(0, Math.min(100, 100 - usedPercent));
    const windowDurationMins = Number(win.windowDurationMins ?? win.window_minutes ?? 0) || null;
    const resetsAtSec = Number(win.resetsAt ?? win.resets_at ?? 0) || null;
    return {
      usedPercent,
      remainingPercent,
      windowDurationMins,
      windowLabel: formatWindowLabel(windowDurationMins),
      resetsAt: resetsAtSec ? resetsAtSec * 1000 : null,
    };
  };

  const resetRaw = raw.rateLimitResetCredits || null;
  const creditsList = Array.isArray(resetRaw?.credits)
    ? resetRaw.credits.map((c) => ({
        id: String(c.id || ''),
        resetType: String(c.resetType || 'codexRateLimits'),
        status: String(c.status || 'available'),
        title: String(c.title || 'Full reset'),
        description: String(c.description || ''),
        grantedAt: c.grantedAt ? Number(c.grantedAt) * 1000 : null,
        expiresAt: c.expiresAt ? Number(c.expiresAt) * 1000 : null,
      }))
    : [];

  const availableCount =
    typeof resetRaw?.availableCount === 'number'
      ? resetRaw.availableCount
      : creditsList.filter((c) => c.status === 'available').length;

  const extraBuckets = [];
  if (raw.rateLimitsByLimitId && typeof raw.rateLimitsByLimitId === 'object') {
    for (const [key, bucket] of Object.entries(raw.rateLimitsByLimitId)) {
      if (!bucket || key === (rl.limitId || 'codex')) continue;
      extraBuckets.push({
        limitId: key,
        limitName: bucket.limitName || key,
        primary: normalizeWindow(bucket.primary),
        secondary: normalizeWindow(bucket.secondary),
      });
    }
  }

  return {
    source: 'app-server',
    fetchedAt: Date.now(),
    ordinaryUsageAllowed: raw.ordinaryUsageAllowed ?? null,
    planType: rl.planType || rl.plan_type || null,
    limitId: rl.limitId || rl.limit_id || 'codex',
    limitName: rl.limitName || rl.limit_name || null,
    rateLimitReachedType: rl.rateLimitReachedType || rl.rate_limit_reached_type || null,
    spendControlReached: rl.spendControlReached ?? rl.spend_control_reached ?? null,
    primary: normalizeWindow(rl.primary),
    secondary: normalizeWindow(rl.secondary),
    credits: rl.credits
      ? {
          hasCredits: Boolean(rl.credits.hasCredits ?? rl.credits.has_credits),
          unlimited: Boolean(rl.credits.unlimited),
          balance: rl.credits.balance ?? '0',
        }
      : null,
    extraBuckets,
    resetCredits: {
      availableCount,
      credits: creditsList,
    },
  };
}

export async function fetchCodexRateLimits(codexPath, options = {}) {
  const result = await callCodexAppServer(
    codexPath,
    'account/rateLimits/read',
    { excludeResetCreditDetails: false },
    options
  );
  return normalizeRateLimitsResponse(result);
}

export async function consumeCodexResetCredit(codexPath, { creditId = null, idempotencyKey = null } = {}, options = {}) {
  const key = idempotencyKey || randomUUID();
  const params = { idempotencyKey: key };
  if (creditId) params.creditId = String(creditId);

  const result = await callCodexAppServer(
    codexPath,
    'account/rateLimitResetCredit/consume',
    params,
    { ...options, timeoutMs: options.timeoutMs || 15000 }
  );

  const outcome = String(result?.outcome || 'unknown');
  const messages = {
    reset: '重置卡已成功兑换，当前配额窗口已重置！',
    nothingToReset: '当前配额窗口暂不满足重置条件（未达到官方可重置阈值或未消耗），未扣除重置卡。',
    noCredit: '当前账户没有可用的重置卡。',
    alreadyRedeemed: '该次重置请求已完成兑换（幂等保护）。',
  };

  return {
    ok: outcome === 'reset' || outcome === 'alreadyRedeemed',
    outcome,
    message: messages[outcome] || `重置卡返回状态：${outcome}`,
    idempotencyKey: key,
    creditId: creditId || null,
  };
}

function clampPercent(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, Math.round(n)));
}

export function formatWindowLabel(mins) {
  if (!mins || !Number.isFinite(mins)) return '配额窗口';
  if (mins >= 10080) {
    const days = Math.round(mins / 1440);
    return `${days} 天窗口`;
  }
  if (mins >= 60) {
    const hours = Math.round(mins / 60);
    return `${hours} 小时窗口`;
  }
  return `${mins} 分钟窗口`;
}
