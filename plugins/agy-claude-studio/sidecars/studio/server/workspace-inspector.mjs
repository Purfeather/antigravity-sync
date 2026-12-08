import { spawn } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { cdp } from './shared.mjs';
import { queryHostSideQuestions } from './cdp-bridge.mjs';
import { buildSafeChildEnv } from './updater.mjs';
import { callLanguageServer, createHostReadCache, snapshotHostEnv, summaryCachePolicy } from './host-services.mjs';
import {
  decodeFileUriToPath,
  normalizeGitRemoteToWebUrl,
  isPathSameOrInside,
  inspectWorkspaceGitMeta,
  getCachedWorkspaceGitMeta,
} from './workspace-git.mjs';

// ── Conversation Inspector (Environment / Context / Connectors / Outputs) ──
const readContext = createHostReadCache(16);
const CONTEXT_TAIL_LIMIT = 64;

function resolveAppDataDir(customDir) {
  if (customDir) return resolve(String(customDir));
  return join(homedir(), '.gemini', 'antigravity');
}

function resolveUserConfigDir(customDir) {
  if (customDir) return resolve(String(customDir));
  return join(homedir(), '.gemini', 'config');
}

function formatConnectorDisplayName(rawId, installedPluginMap) {
  const clean = String(rawId || '').trim();
  if (!clean) return '';
  const low = clean.toLowerCase();
  for (const [slug, display] of installedPluginMap.entries()) {
    if (low === slug || low.startsWith(`${slug}_`) || low.startsWith(`${slug}-`)) {
      return display || slug;
    }
  }
  return clean;
}

function scanMcpAndConnectors(appDataDir, configDir) {
  const installedPlugins = new Map();
  const pluginsRoot = join(configDir, 'plugins');
  try {
    if (existsSync(pluginsRoot)) {
      for (const ent of readdirSync(pluginsRoot, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue;
        const manifestPath = join(pluginsRoot, ent.name, 'plugin.json');
        let display = ent.name;
        let slug = ent.name.toLowerCase();
        if (existsSync(manifestPath)) {
          try {
            const p = cdp.parseJsonText(readFileSync(manifestPath, 'utf8'));
            if (p?.name) slug = String(p.name).toLowerCase();
            if (p?.displayName) display = String(p.displayName);
          } catch {}
        }
        installedPlugins.set(slug, display);
        installedPlugins.set(ent.name.toLowerCase(), display);
      }
    }
  } catch {}

  const connectors = [];
  const mcpTools = [];
  const mcpRoot = join(appDataDir, 'mcp');
  try {
    if (existsSync(mcpRoot)) {
      for (const ent of readdirSync(mcpRoot, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue;
        const serverDir = join(mcpRoot, ent.name);
        let tools = [];
        try {
          tools = readdirSync(serverDir)
            .filter((f) => f.endsWith('.json'))
            .map((f) => f.slice(0, -5))
            .sort();
        } catch {}
        const low = ent.name.toLowerCase();
        let matchesInstalledPlugin = false;
        for (const slug of installedPlugins.keys()) {
          if (low === slug || low.startsWith(`${slug}_`) || low.startsWith(`${slug}-`)) {
            matchesInstalledPlugin = true;
            break;
          }
        }
        // Skip stale leftover plugin host directories that have 0 tools and are no longer installed
        if (tools.length === 0 && !matchesInstalledPlugin) continue;
        const displayName = formatConnectorDisplayName(ent.name, installedPlugins);
        connectors.push({
          id: ent.name,
          name: displayName,
          toolCount: tools.length,
          tools,
        });
        for (const tName of tools) {
          mcpTools.push({ name: tName, server: displayName });
        }
      }
    }
  } catch {}

  connectors.sort((a, b) => b.toolCount - a.toolCount || a.name.localeCompare(b.name));
  return { connectors, mcpTools };
}

function scanSkillsAndRules(configDir, workspacePath = '') {
  const skills = [];
  const rules = [];
  const seenSkill = new Set();

  const scanSkillRoot = (rootDir, scope) => {
    try {
      if (!existsSync(rootDir)) return;
      for (const ent of readdirSync(rootDir, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue;
        if (!existsSync(join(rootDir, ent.name, 'SKILL.md'))) continue;
        const key = `${scope}:${ent.name}`;
        if (seenSkill.has(key)) continue;
        seenSkill.add(key);
        skills.push({ name: ent.name, scope });
      }
    } catch {}
  };

  scanSkillRoot(join(configDir, 'skills'), 'user');
  const pluginsRoot = join(configDir, 'plugins');
  try {
    if (existsSync(pluginsRoot)) {
      for (const ent of readdirSync(pluginsRoot, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue;
        scanSkillRoot(join(pluginsRoot, ent.name, 'skills'), ent.name);
      }
    }
  } catch {}

  const addRuleFile = (filePath, scope) => {
    try {
      if (!existsSync(filePath)) return;
      const st = statSync(filePath);
      if (!st.isFile()) return;
      rules.push({ name: basename(filePath), path: filePath, scope });
    } catch {}
  };

  const userRulesDir = join(configDir, 'rules');
  try {
    if (existsSync(userRulesDir)) {
      for (const f of readdirSync(userRulesDir)) {
        if (/\.md$/i.test(f)) addRuleFile(join(userRulesDir, f), 'global');
      }
    }
  } catch {}

  if (workspacePath && existsSync(workspacePath)) {
    for (const rel of ['AGENTS.md', 'CLAUDE.md', 'GEMINI.md']) {
      addRuleFile(join(workspacePath, rel), 'workspace');
    }
    for (const sub of [join('.gemini', 'rules'), join('.agent', 'rules')]) {
      const dir = join(workspacePath, sub);
      try {
        if (existsSync(dir)) {
          for (const f of readdirSync(dir)) {
            if (/\.md$/i.test(f)) addRuleFile(join(dir, f), 'workspace');
          }
        }
      } catch {}
    }
  }

  skills.sort((a, b) => a.name.localeCompare(b.name));
  return { skills, rules };
}

const OUTPUTS_SKIP_NAMES = new Set(['scratch', 'browser_sandbox', 'browser_evidence']);

function scanConversationOutputs(appDataDir, conversationId) {
  if (!conversationId) return [];
  const brainDir = join(appDataDir, 'brain', String(conversationId));
  if (!existsSync(brainDir)) return [];
  const outputs = [];
  try {
    const entries = readdirSync(brainDir, { withFileTypes: true });
    for (const ent of entries) {
      if (!ent.isFile()) continue;
      if (ent.name.startsWith('.') || OUTPUTS_SKIP_NAMES.has(ent.name)) continue;
      const fullPath = join(brainDir, ent.name);
      try {
        const st = statSync(fullPath);
        outputs.push({
          name: ent.name,
          path: fullPath,
          ext: extname(ent.name).toLowerCase(),
          size: st.size,
          mtimeMs: st.mtimeMs,
        });
      } catch {}
    }
  } catch {}
  outputs.sort((a, b) => b.mtimeMs - a.mtimeMs || a.name.localeCompare(b.name));
  return outputs.slice(0, 20);
}

function classifyBreakdownGroupKey(grp) {
  const type = String(grp?.type || '').toUpperCase();
  const name = String(grp?.name || '').toLowerCase();
  if (type === 'TOKEN_TYPE_CHAT_MESSAGES' || type === '7' || /chat|message/.test(name)) return 'messages';
  if (type === 'TOKEN_TYPE_MCP_TOOLS' || type === '4' || /mcp/.test(name)) return 'mcpTools';
  if (type === 'TOKEN_TYPE_TOOLS' || type === '2' || name === 'tools') return 'systemTools';
  if (type === 'TOKEN_TYPE_SYSTEM_PROMPT' || type === '1' || /system\s*prompt/.test(name)) return 'systemPrompt';
  if (type === 'TOKEN_TYPE_SKILLS' || type === '6' || /skill/.test(name)) return 'skills';
  if (type === 'TOKEN_TYPE_RULES' || type === '5' || /rule|memory/.test(name)) return 'rules';
  if (type === 'TOKEN_TYPE_SUBAGENTS' || /subagent/.test(name)) return 'subagents';
  if (type === 'TOKEN_TYPE_PLUGINS' || type === '9' || /plugin/.test(name)) return 'plugins';
  return 'other';
}

const CONTEXT_SEGMENT_ORDER = [
  'messages',
  'mcpTools',
  'systemTools',
  'systemPrompt',
  'skills',
  'rules',
  'subagents',
  'plugins',
  'other',
];

function measurementStepIndex(entry) {
  return (Array.isArray(entry?.stepIndices) ? entry.stepIndices : []).reduce(
    (latest, index) => Number.isInteger(index) && index >= 0 ? Math.max(latest, index) : latest, -1,
  );
}

function isMeasuredGenerator(entry) {
  const val = entry?.chatModel || entry?.metadata?.value || entry;
  const cw = val?.chatStartMetadata?.contextWindowMetadata;
  const usage = val?.usage;
  return Number(cw?.estimatedTokensUsed) > 0 || Boolean(cw?.tokenBreakdown?.groups?.length)
    || ['inputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'outputTokens', 'responseOutputTokens']
      .some((key) => Number(usage?.[key]) > 0);
}

function generatorCheckpointIndex(entry) {
  const val = entry?.chatModel || entry?.metadata?.value || entry;
  const index = val?.chatStartMetadata?.checkpointIndex;
  // Zero is a default on older hosts; a real step zero can be read from the tail.
  return Number.isInteger(index) && index > 0 ? index : -1;
}

function windowEvidenceStep(entry) {
  const val = entry?.chatModel || entry?.metadata?.value || entry;
  const groups = val?.chatStartMetadata?.contextWindowMetadata?.tokenBreakdown?.groups;
  let last = generatorCheckpointIndex(entry);
  for (const group of Array.isArray(groups) ? groups : []) {
    if (classifyBreakdownGroupKey(group) !== 'messages' || !Array.isArray(group.children)) continue;
    for (const child of group.children) {
      const index = /^(\d+):/.exec(child?.name || '');
      if (index) last = Math.max(last, Number(index[1]));
    }
  }
  return last;
}

function windowStepIndex(entry) {
  // A later call can repeat an older header: date the snapshot by its own evidence.
  const index = windowEvidenceStep(entry);
  return index >= 0 ? index : measurementStepIndex(entry);
}

function latestMeasuredStepIndex(gmList) {
  // A later unanchored measurement makes the step comparison ambiguous.
  return measurementStepIndex(gmList.findLast(isMeasuredGenerator));
}

function latestCheckpointStep(steps, stepOffset) {
  return steps.reduce((latest, step, i) => {
    if (step?.type !== 'CORTEX_STEP_TYPE_CHECKPOINT'
        && step?.step?.case !== 'checkpoint' && !step?.checkpoint) return latest;
    const rawIndex = step?.metadata?.sourceTrajectoryStepInfo?.stepIndex;
    const index = Number.isInteger(rawIndex) && rawIndex >= 0 ? rawIndex : stepOffset + i;
    return Math.max(latest, index);
  }, -1);
}

function checkpointBaseline(maxTokens, modelName = '') {
  return { available: true, modelName, usedTokens: 0, maxTokens, freeTokens: maxTokens,
    usedPct: 0, freePct: 100, segments: [] };
}

function extractContextBreakdownFromGm(gmList, { checkpointStep = -1, maxHint = 0, checkCheckpoint = true } = {}) {
  if (!Array.isArray(gmList) || gmList.length === 0) return null;
  let latestCw = null;
  let latestVal = null;
  let detailEntry = null;
  let detailStep = -1;
  for (let i = gmList.length - 1; i >= 0; i -= 1) {
    const entry = gmList[i];
    const val = entry?.chatModel || entry?.metadata?.value || entry;
    if (!val || typeof val !== 'object') continue;
    const cw = val.chatStartMetadata?.contextWindowMetadata;
    const measuredUsage = ['inputTokens', 'cacheReadTokens', 'cacheWriteTokens'].some(k => Number(val.usage?.[k]) > 0);
    // Model capacity, without a usage measurement, is only an in-flight shell.
    if (cw && (cw.estimatedTokensUsed != null || cw.tokenBreakdown?.groups?.length || measuredUsage)) {
      latestCw = cw;
      latestVal = val;
      detailEntry = entry;
      detailStep = windowStepIndex(entry);
      break;
    }
    if (!latestVal && measuredUsage) {
      latestVal = val;
    }
  }

  if (!latestCw && !latestVal) return null;

  const usage = latestVal?.usage || {};
  const usagePrompt =
    Number(usage.inputTokens || 0) + Number(usage.cacheReadTokens || 0) + Number(usage.cacheWriteTokens || 0);
  const usageOut = Number(usage.outputTokens || 0);
  const usageThink = Number(usage.thinkingOutputTokens || 0);
  const usageResp = Number(usage.responseOutputTokens || Math.max(0, usageOut - usageThink) || 0);
  const usageAfterCall = usagePrompt > 0 ? usagePrompt + usageResp : 0;
  const maxTokens = Number(latestCw?.maxContextTokens || 0) || maxHint || 256000;
  const measuredStep = latestMeasuredStepIndex(gmList);
  const from = detailStep >= 0 && measuredStep >= 0 ? Math.min(detailStep, measuredStep)
    : Math.max(detailStep, measuredStep);
  checkpointStep = gmList.reduce((latest, entry) => Math.max(latest, generatorCheckpointIndex(entry)), checkpointStep);
  const detailCheckpoint = windowEvidenceStep(detailEntry);
  const outdatedWindow = detailCheckpoint >= 0 && detailCheckpoint < checkpointStep;
  if (checkCheckpoint && checkpointStep >= 0 && (checkpointStep > from || outdatedWindow)) {
    const freshGm = gmList.filter((entry) =>
      measurementStepIndex(entry) > checkpointStep || windowEvidenceStep(entry) >= checkpointStep).map((entry) => {
      const declared = windowEvidenceStep(entry);
      if (declared < 0 || declared >= checkpointStep) return entry;
      // Some hosts repeat the previous chat-start header on a new call.
      // Its measured usage is live, but an explicitly older window is not.
      const val = entry?.chatModel || entry?.metadata?.value || entry;
      return { stepIndices: entry.stepIndices, chatModel: { ...val, chatStartMetadata: undefined } };
    });
    // An unindexed fresh response may itself carry the checkpoint. Strip only
    // the old rows and parse the new measurement once without rechecking it.
    const rebuilt = extractContextBreakdownFromGm(freshGm, { maxHint: maxTokens, checkCheckpoint: false });
    if (rebuilt) return rebuilt;
    // GM is measured before compaction. Until the next measurement use a clean
    // baseline, never a pre-checkpoint total or old breakdown segments.
    return checkpointBaseline(maxTokens, String(latestVal?.modelDisplayName || latestVal?.responseModel || '').trim());
  }
  const rawGroups = Array.isArray(latestCw?.tokenBreakdown?.groups) ? latestCw.tokenBreakdown.groups : [];

  const buckets = new Map();
  let groupSum = 0;
  for (const grp of rawGroups) {
    const tokens = Math.max(0, Number(grp?.numTokens || 0));
    if (tokens <= 0) continue;
    const key = classifyBreakdownGroupKey(grp);
    const cur = buckets.get(key) || { key, tokens: 0, childCount: 0 };
    cur.tokens += tokens;
    cur.childCount += Array.isArray(grp?.children) ? grp.children.length : 0;
    buckets.set(key, cur);
    groupSum += tokens;
  }

  const estimatedUsed = Number(latestCw?.estimatedTokensUsed || 0);
  // Align total used tokens with usage-core.js billed context metric:
  // max(pre-request estimatedTokensUsed, actual prompt + responseOutputTokens)
  const usedTokens = Math.max(estimatedUsed, groupSum, usageAfterCall);

  if (!usedTokens && !(latestCw?.estimatedTokensUsed != null && Number(latestCw.maxContextTokens) > 0)) return null;

  if (usedTokens > 0) {
    if (buckets.size === 0) {
      buckets.set('messages', { key: 'messages', tokens: usedTokens, childCount: 0 });
    } else if (usedTokens > groupSum) {
      const delta = usedTokens - groupSum;
      const msgCur = buckets.get('messages') || { key: 'messages', tokens: 0, childCount: 0 };
      msgCur.tokens += delta;
      buckets.set('messages', msgCur);
    }
  }

  const segments = [];
  for (const key of CONTEXT_SEGMENT_ORDER) {
    const item = buckets.get(key);
    if (!item || item.tokens <= 0) continue;
    segments.push({
      key: item.key,
      tokens: item.tokens,
      pct: maxTokens > 0 ? (item.tokens / maxTokens) * 100 : 0,
      childCount: item.childCount,
    });
  }

  const freeTokens = Math.max(0, maxTokens - usedTokens);
  const usedPct = maxTokens > 0 ? Math.min(100, (usedTokens / maxTokens) * 100) : 0;
  const freePct = maxTokens > 0 ? Math.max(0, Math.min(100, (freeTokens / maxTokens) * 100)) : 100;

  return {
    available: usedTokens > 0 || maxTokens > 0,
    modelName: String(latestVal?.modelDisplayName || latestVal?.responseModel || '').trim(),
    usedTokens,
    maxTokens,
    freeTokens,
    usedPct,
    freePct,
    segments,
  };
}

async function getConversationInspectorApi({
  conversationId = '',
  env = process.env,
  fetchFn = typeof fetch === 'function' ? fetch : null,
  appDataDir = resolveAppDataDir(),
  configDir = resolveUserConfigDir(),
  allowCdpActiveLookup = fetchFn === fetch,
} = {}) {
  env = snapshotHostEnv(env);
  const requestedId = String(conversationId || '').trim();

  const hostActivePromise =
    !requestedId && allowCdpActiveLookup
      ? queryHostSideQuestions('').catch(() => null)
      : Promise.resolve(null);

  const [sumRes, hostActive] = await Promise.all([
    callLanguageServer('GetAllCascadeTrajectories', {}, { env, fetchFn, timeoutMs: 3000 }),
    hostActivePromise,
  ]);
  const summaries =
    sumRes.ok && sumRes.data?.trajectorySummaries && typeof sumRes.data.trajectorySummaries === 'object' && !Array.isArray(sumRes.data.trajectorySummaries)
      ? sumRes.data.trajectorySummaries
      : null;

  // The viewed conversation need not be running, recent or even present in
  // this index revision. Never elect another conversation from its activity.
  const targetId = requestedId || (hostActive?.ok && hostActive.conversationId) || '';
  const summary = targetId ? summaries?.[targetId] : null;
  const lsAvailable = Boolean(summaries);

  // Environment
  const workspaces = Array.isArray(summary?.workspaces) ? summary.workspaces : summary?.trajectoryMetadata?.workspaces;
  const ws = Array.isArray(workspaces) ? workspaces[0] : null;
  const fullPath = decodeFileUriToPath(ws?.workspaceFolderAbsoluteUri || '');
  const workspaceName = fullPath ? basename(fullPath) : '';
  const parentPath = fullPath ? dirname(fullPath) : '';
  const gitMeta = getCachedWorkspaceGitMeta(fullPath, ws);

  const environment = {
    host: 'local',
    workspaceName,
    parentPath,
    fullPath,
    branch: gitMeta.branch,
    isWorktree: gitMeta.isWorktree,
    inferredRecent: Boolean(gitMeta.inferredRecent),
    worktreePath: gitMeta.worktreePath || '',
    worktreeName: gitMeta.worktreeName || '',
    worktrees: Array.isArray(gitMeta.worktrees) ? gitMeta.worktrees : [],
    repoWebUrl: gitMeta.repoWebUrl,
    repoHost: gitMeta.repoHost,
    isGitHub: gitMeta.isGitHub,
    platform: process.platform,
  };

  // Cache the derived breakdown and cursor, not the generator metadata payload.
  let context = null;
  let contextEmpty = false;
  if (lsAvailable && targetId) {
    const req = { cascadeId: targetId };
    const stepCount = Number(summary?.stepCount || 0);
    const policy = summaryCachePolicy(summary);
    const result = await readContext({ env, fetchFn }, req, {
      ...policy,
      ttlMs: ({ tailVerified }) => tailVerified ? policy.ttlMs : Math.min(1000, policy.ttlMs),
      usable: (value) => Boolean(value.context),
    }, async (previous) => {
      let offset = previous && stepCount >= previous.stepCount ? Math.max(0, previous.gmCount - 3) : 0;
      const readGm = async () => {
        const body = offset ? { ...req, generatorMetadataOffset: offset } : req;
        const res = await callLanguageServer('GetCascadeTrajectoryGeneratorMetadata', body, { env, fetchFn, timeoutMs: 4000 });
        return res.ok && Array.isArray(res.data?.generatorMetadata) ? res.data.generatorMetadata : null;
      };
      let gm = await readGm();
      let breakdown = extractContextBreakdownFromGm(gm);
      if (offset && gm && !breakdown) {
        // A truncated/replaced history (or an uninformative tail) needs a fresh cursor.
        offset = 0;
        gm = await readGm();
        breakdown = extractContextBreakdownFromGm(gm);
      }
      // A failed read neither advances the cursor nor forgets a verified checkpoint.
      // Retry soon even if the summary revision remains unchanged.
      if (!gm && previous && stepCount >= previous.stepCount) {
        return { ...previous, empty: false, tailVerified: false };
      }
      const gmList = Array.isArray(gm) ? gm : [];
      const measured = latestMeasuredStepIndex(gmList);
      const lastWindow = gmList.findLast((entry) => {
        const val = entry?.chatModel || entry?.metadata?.value || entry;
        const cw = val?.chatStartMetadata?.contextWindowMetadata;
        const measuredUsage = ['inputTokens', 'cacheReadTokens', 'cacheWriteTokens'].some((k) => Number(val?.usage?.[k]) > 0);
        return Boolean(cw && (cw.estimatedTokensUsed != null || cw.tokenBreakdown?.groups?.length || measuredUsage));
      });
      const detail = windowStepIndex(lastWindow);
      const prior = previous && stepCount >= previous.stepCount ? previous : null;
      const covered = !breakdown && prior?.tailVerified ? prior.stepCount - 1 :
        measured >= 0 && detail >= 0 ? Math.min(measured, detail) : Math.max(measured, detail);
      let checkpointStep = prior?.checkpointStep ?? -1;
      checkpointStep = gmList.reduce((latest, entry) => Math.max(latest, generatorCheckpointIndex(entry)), checkpointStep);
      let tailVerified = true;
      if ((breakdown || (gm && prior?.context)) && stepCount > covered + 1) {
        // Use only a bounded recent tail, never deserialize a full trajectory.
        const stepOffset = Math.max(covered + 1, stepCount - CONTEXT_TAIL_LIMIT);
        const tail = await callLanguageServer('GetCascadeTrajectorySteps', { ...req, stepOffset }, {
          env, fetchFn, timeoutMs: 2500,
        });
        const steps = tail.ok && Array.isArray(tail.data?.steps) &&
          tail.data.steps.length <= CONTEXT_TAIL_LIMIT ? tail.data.steps : [];
        const lastIndex = steps.at(-1)?.metadata?.sourceTrajectoryStepInfo?.stepIndex;
        const reached = Number.isInteger(lastIndex) && lastIndex >= 0 ? lastIndex + 1 : stepOffset + steps.length;
        tailVerified = steps.length > 0 && reached >= stepCount;
        if (steps.length) checkpointStep = Math.max(checkpointStep, latestCheckpointStep(steps, stepOffset));
      }
      if (stepCount - covered - 1 > CONTEXT_TAIL_LIMIT && checkpointStep <= covered) {
        // The header may predate a checkpoint hidden in the gap. Independently
        // indexed, billed usage inside the checked tail is still current.
        const unseenEnd = tailVerified ? stepCount - CONTEXT_TAIL_LIMIT - 1 : stepCount - 2;
        const recentUsage = gmList.filter(entry => measurementStepIndex(entry) > unseenEnd)
          .map(entry => {
            const val = entry?.chatModel || entry?.metadata?.value || entry;
            return { stepIndices: entry.stepIndices, chatModel: { ...val, chatStartMetadata: undefined } };
          });
        breakdown = extractContextBreakdownFromGm(recentUsage, { maxHint: breakdown?.maxTokens, checkCheckpoint: false });
      } else if (gm && checkpointStep >= 0) {
        const capacity = prior?.context?.maxTokens || 256000;
        breakdown = extractContextBreakdownFromGm(gmList, { checkpointStep, maxHint: capacity }) ||
          (prior?.checkpointStep === checkpointStep ? prior.context : null) || checkpointBaseline(capacity);
      }
      // A timeout and a partial active-generation tail are not evidence that
      // an already-rendered breakdown disappeared. Only a confirmed empty
      // history AND an explicitly zero-step, non-running summary can clear it.
      const status = summary?.status;
      const empty = gm?.length === 0 && summary?.stepCount != null && stepCount === 0 &&
        (Number(status) === 1 || /(?:^|_)IDLE$/i.test(String(status)));
      return { context: breakdown, empty, gmCount: offset + gmList.length, stepCount, checkpointStep, tailVerified };
    });
    context = result.context;
    contextEmpty = result.empty;
  }

  const { connectors, mcpTools } = scanMcpAndConnectors(appDataDir, configDir);
  const { skills, rules } = scanSkillsAndRules(configDir, fullPath);
  const outputs = scanConversationOutputs(appDataDir, targetId);

  return {
    ok: true,
    available: lsAvailable || connectors.length > 0 || outputs.length > 0,
    conversationId: targetId,
    unbound: !targetId && hostActive?.unbound === true,
    workspaceKnown: Array.isArray(workspaces),
    contextEmpty,
    title: String(summary?.annotations?.title || summary?.summary || '').trim(),
    stepCount: Number(summary?.stepCount || 0),
    environment,
    context: context || {
      available: false,
      modelName: '',
      usedTokens: 0,
      maxTokens: 0,
      freeTokens: 0,
      usedPct: 0,
      freePct: 100,
      segments: [],
    },
    mcpTools,
    skills,
    rules,
    connectors,
    outputs,
    checkedAt: new Date().toISOString(),
  };
}

const OPEN_DOCUMENT_EXTS = new Set(['.md', '.markdown', '.txt', '.pdf', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.html', '.htm', '.csv', '.json']);

async function openInspectorFileApi(data, { appDataDir = resolveAppDataDir(), spawnFn = spawn } = {}) {
  const filePath = typeof data?.path === 'string' ? data.path : '';
  const conversationId = String(data?.conversationId || '').trim();
  const win = process.platform === 'win32';
  const isLocalPath = (value) => isAbsolute(value) && !/[\x00-\x1f"\x7f]/.test(value) &&
    (!win || (/^[a-z]:[\\/]/i.test(value) && !value.slice(2).includes(':')));
  if (!isLocalPath(filePath) || !/^[a-zA-Z0-9_-]{4,128}$/.test(conversationId)) {
    return { ok: false, error: 'invalid_request' };
  }
  const isBelow = (dir, target) => {
    const rel = relative(dir, target);
    return rel && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
  };
  const brainDir = resolve(appDataDir, 'brain', conversationId);
  const target = resolve(filePath);
  if (!isBelow(brainDir, target)) return { ok: false, error: 'path_not_allowed' };

  let canonical;
  try {
    const root = realpathSync.native(appDataDir);
    if (!isLocalPath(root)) return { ok: false, error: 'path_not_allowed' };
    // Reject links before resolving through them, including Windows directory junctions.
    let current = root;
    for (const part of relative(appDataDir, target).split(sep)) {
      current = join(current, part);
      if (lstatSync(current).isSymbolicLink()) return { ok: false, error: 'path_not_allowed' };
    }
    const base = realpathSync.native(brainDir);
    canonical = realpathSync.native(target);
    if (!isLocalPath(canonical) || !isBelow(root, base) || !isBelow(base, canonical)) {
      return { ok: false, error: 'path_not_allowed' };
    }
    if (!statSync(canonical).isFile()) return { ok: false, error: 'not_a_file' };
    if (!OPEN_DOCUMENT_EXTS.has(extname(canonical).toLowerCase())) return { ok: false, error: 'blocked_extension' };
  } catch (err) {
    return { ok: false, error: err.code === 'ENOENT' ? 'file_not_found' : 'stat_failed' };
  }

  return new Promise((done) => {
    const launcher = win ? 'explorer.exe' : process.platform === 'darwin' ? '/usr/bin/open' : 'xdg-open';
    let child;
    let timer;
    try {
      child = spawnFn(launcher, [canonical], { detached: true, stdio: 'ignore', windowsHide: true });
      child.once('error', () => {
        clearTimeout(timer);
        done({ ok: false, error: 'launcher_failed' });
      });
      child.once('exit', (code) => {
        clearTimeout(timer);
        if (code === 0) done({ ok: true, status: 'launcher_exited' });
        else if (win && code === 1) done({ ok: true, status: 'request_submitted' });
        else done({ ok: false, error: 'launcher_failed' });
      });
      timer = setTimeout(() => {
        child.unref();
        done({ ok: true, status: 'request_submitted' });
      }, 1000);
      timer.unref();
    } catch {
      done({ ok: false, error: 'launcher_failed' });
    }
  });
}

function spawnDetachedSafe(cmd, args, options, spawnFn = spawn) {
  return new Promise((done) => {
    let child;
    let timer;
    try {
      child = spawnFn(cmd, args, { detached: true, stdio: 'ignore', shell: false, ...options, env: buildSafeChildEnv(options?.env || process.env) });
      child.once('error', (err) => {
        clearTimeout(timer);
        done({ ok: false, error: err?.code || 'launcher_failed' });
      });
      child.once('exit', (code) => {
        clearTimeout(timer);
        if (code === 0) done({ ok: true, status: 'launcher_exited' });
        else if (process.platform === 'win32' && code === 1 && /explorer\.exe$/i.test(cmd)) {
          done({ ok: true, status: 'request_submitted' });
        } else {
          done({ ok: false, error: 'launcher_failed' });
        }
      });
      timer = setTimeout(() => {
        try {
          child.unref();
        } catch {}
        done({ ok: true, status: 'request_submitted' });
      }, 650);
      timer.unref?.();
    } catch {
      done({ ok: false, error: 'launcher_failed' });
    }
  });
}

async function collectKnownWorkspaceAllowlist({ env = process.env, fetchFn = globalThis.fetch, rootsOnly = false, conversationId = '' } = {}) {
  const dirs = new Set();
  const urls = new Set();
  const scannedRoots = new Set();
  const addDir = (p, wsMeta = null) => {
    if (wsMeta?.repository?.gitOriginUrl) {
      const norm = normalizeGitRemoteToWebUrl(wsMeta.repository.gitOriginUrl);
      if (norm.url) urls.add(norm.url.toLowerCase());
    }
    const clean = decodeFileUriToPath(p);
    if (!clean || !isAbsolute(clean) || (/^file:/i.test(p) && !cdp.resolveLocalFileUri(p))) return;
    try {
      const real = realpathSync.native(clean);
      const key = process.platform === 'win32' ? real.toLowerCase() : real;
      if (scannedRoots.has(key)) return;
      scannedRoots.add(key);
      dirs.add(key);
      // Menu file operations authorize only the host's workspace roots, not paths discovered in repository files.
      if (rootsOnly) return;
      const gitMeta = inspectWorkspaceGitMeta(real, wsMeta);
      if (Array.isArray(gitMeta.worktrees)) {
        for (const wt of gitMeta.worktrees) {
          if (!wt?.path) continue;
          try {
            const wtReal = realpathSync.native(wt.path);
            if (isPathSameOrInside(real, wtReal, process.platform === 'win32')) {
              dirs.add(process.platform === 'win32' ? wtReal.toLowerCase() : wtReal);
            }
          } catch {}
        }
      }
      if (gitMeta.repoWebUrl) urls.add(gitMeta.repoWebUrl.toLowerCase());
    } catch {}
  };
  try {
    // Authorization for opening a path or URL must use the current workspace list.
    const sumRes = await callLanguageServer('GetAllCascadeTrajectories', {}, { env, fetchFn, timeoutMs: 3000, fresh: true });
    const summaries =
      sumRes.ok && sumRes.data?.trajectorySummaries && typeof sumRes.data.trajectorySummaries === 'object'
        ? sumRes.data.trajectorySummaries
        : null;
    if (summaries) {
      for (const s of conversationId ? [summaries[conversationId]] : Object.values(summaries)) {
        const wsList = [
          ...(Array.isArray(s?.workspaces) ? s.workspaces : []),
          ...(Array.isArray(s?.trajectoryMetadata?.workspaces) ? s.trajectoryMetadata.workspaces : []),
        ];
        for (const ws of wsList) {
          if (ws?.workspaceFolderAbsoluteUri) addDir(ws.workspaceFolderAbsoluteUri, ws);
        }
      }
    }
  } catch {}
  return { dirs, urls };
}

async function performEnvironmentActionApi(
  data,
  {
    env = process.env,
    fetchFn = typeof fetch === 'function' ? fetch : null,
    spawnFn = spawn,
    revealFn = null,
    allowedDirs = null,
    allowedUrls = null,
    platform = process.platform,
  } = {}
) {
  const action = String(data?.action || '').trim().toLowerCase();
  const win = platform === 'win32';
  const isLocalPath = (value) =>
    typeof value === 'string' &&
    isAbsolute(value) &&
    !/[\x00-\x1f"\x7f]/.test(value) &&
    (!win || (/^[a-z]:[\\/]/i.test(value) && !value.slice(2).includes(':')));

  if (action === 'open-repo') {
    const norm = normalizeGitRemoteToWebUrl(data?.url || '');
    if (!norm.url) return { ok: false, error: 'invalid_url' };
    let urlAllow = null;
    if (Array.isArray(allowedUrls)) {
      urlAllow = new Set(allowedUrls.map((u) => normalizeGitRemoteToWebUrl(u).url.toLowerCase()).filter(Boolean));
    } else {
      const known = await collectKnownWorkspaceAllowlist({ env, fetchFn });
      urlAllow = known.urls;
    }
    if (!urlAllow.has(norm.url.toLowerCase())) {
      return { ok: false, error: 'url_not_allowed' };
    }
    const launcher = win ? 'explorer.exe' : platform === 'darwin' ? '/usr/bin/open' : 'xdg-open';
    return spawnDetachedSafe(launcher, [norm.url], { windowsHide: false }, spawnFn);
  }

  if (action !== 'reveal' && action !== 'terminal') {
    return { ok: false, error: 'invalid_action' };
  }

  const rawPath = typeof data?.path === 'string' ? data.path.trim() : '';
  if (!isLocalPath(rawPath)) {
    return { ok: false, error: 'invalid_path' };
  }

  let canonical = '';
  try {
    canonical = realpathSync.native(resolve(rawPath));
    if (!isLocalPath(canonical) || !statSync(canonical).isDirectory()) {
      return { ok: false, error: 'not_a_directory' };
    }
  } catch (err) {
    return { ok: false, error: err?.code === 'ENOENT' ? 'dir_not_found' : 'stat_failed' };
  }

  let dirAllow = null;
  if (Array.isArray(allowedDirs)) {
    dirAllow = new Set();
    for (const d of allowedDirs) {
      try {
        const real = realpathSync.native(resolve(String(d)));
        dirAllow.add(win ? real.toLowerCase() : real);
        const gitMeta = inspectWorkspaceGitMeta(real);
        if (Array.isArray(gitMeta.worktrees)) {
          for (const wt of gitMeta.worktrees) {
            if (!wt?.path) continue;
            try {
              const wtReal = realpathSync.native(wt.path);
              if (isPathSameOrInside(real, wtReal, win)) {
                dirAllow.add(win ? wtReal.toLowerCase() : wtReal);
              }
            } catch {}
          }
        }
      } catch {}
    }
  } else {
    const known = await collectKnownWorkspaceAllowlist({ env, fetchFn });
    dirAllow = known.dirs;
  }

  const canonKey = win ? canonical.toLowerCase() : canonical;
  if (!dirAllow.has(canonKey)) {
    return { ok: false, error: 'path_not_allowed' };
  }

  if (action === 'reveal') {
    const targetUri = pathToFileURL(canonical).href;
    if (typeof revealFn === 'function') {
      return revealFn({ mode: 'reveal', target: targetUri, platform });
    }
    if (spawnFn === spawn && typeof cdp.openLocalFileActionAsync === 'function') {
      const res = await cdp.openLocalFileActionAsync({ mode: 'reveal', target: targetUri, platform });
      if (res?.ok) return res;
      if (res?.reason === 'invalid-path' || res?.reason === 'not-found' || res?.reason === 'blocked-extension') {
        return { ok: false, error: res.reason.replace(/-/g, '_') };
      }
    }
    const launcher = win ? 'explorer.exe' : platform === 'darwin' ? '/usr/bin/open' : 'xdg-open';
    const args = win ? [canonical] : platform === 'darwin' ? ['-R', canonical] : [canonical];
    return spawnDetachedSafe(launcher, args, { windowsHide: false }, spawnFn);
  }

  // action === 'terminal'
  if (win) {
    const wtRes = await spawnDetachedSafe('wt.exe', ['-d', canonical], { cwd: canonical, windowsHide: false }, spawnFn);
    if (wtRes.ok) return wtRes;
    const pwshRes = await spawnDetachedSafe('pwsh.exe', ['-NoExit'], { cwd: canonical, windowsHide: false }, spawnFn);
    if (pwshRes.ok) return pwshRes;
    return spawnDetachedSafe('powershell.exe', ['-NoExit'], { cwd: canonical, windowsHide: false }, spawnFn);
  }
  if (platform === 'darwin') {
    return spawnDetachedSafe('/usr/bin/open', ['-a', 'Terminal', canonical], { cwd: canonical }, spawnFn);
  }
  for (const termBin of ['x-terminal-emulator', 'gnome-terminal', 'konsole', 'xterm']) {
    const res = await spawnDetachedSafe(termBin, [], { cwd: canonical }, spawnFn);
    if (res.ok) return res;
  }
  return { ok: false, error: 'terminal_not_found' };
}

export {
  collectKnownWorkspaceAllowlist,
  extractContextBreakdownFromGm,
  getConversationInspectorApi,
  openInspectorFileApi,
  spawnDetachedSafe,
  performEnvironmentActionApi,
};
