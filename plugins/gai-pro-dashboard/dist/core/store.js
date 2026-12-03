import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { POOL_ORDER, createDefaultCollectors, createDefaultPools, getCurrentMonthKey, getNextMonthlyResetIso, getNextPacificMidnightIso, } from '../shared/defaults.js';
import { buildAdvisorRecommendation } from './advisor.js';
const MAX_HISTORY_POINTS = 200;
const LOCK_WAIT_MS = 3_000;
export class StoreCorruptedError extends Error {
    constructor(message) {
        super(message);
        this.name = 'StoreCorruptedError';
    }
}
export class ValidationError extends Error {
    constructor(message) {
        super(message);
        this.name = 'ValidationError';
    }
}
function toCents(usd) {
    return Math.round(usd * 100);
}
function fromCents(cents) {
    return Math.round(cents) / 100;
}
export function sanitizePoolMeta(raw, allowLegacyUpgrade = false) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
        return {};
    const obj = raw;
    const out = {};
    if (typeof obj.weeklyPct === 'number' && Number.isFinite(obj.weeklyPct)) {
        if (obj.weeklyPct < 0 || obj.weeklyPct > 100) {
            throw new ValidationError('weeklyPct 必须在 0 到 100 之间');
        }
        out.weeklyPct = Math.round(obj.weeklyPct);
    }
    if (typeof obj.activeVms === 'number' && Number.isFinite(obj.activeVms) && obj.activeVms >= 0) {
        out.activeVms = Math.floor(obj.activeVms);
    }
    if (typeof obj.burnRatePerHr === 'number' &&
        Number.isFinite(obj.burnRatePerHr) &&
        obj.burnRatePerHr >= 0) {
        out.burnRatePerHr = Math.round(obj.burnRatePerHr * 100) / 100;
    }
    if (typeof obj.prepayActivated === 'boolean') {
        out.prepayActivated = obj.prepayActivated;
    }
    if (Array.isArray(obj.tranches)) {
        const validTranches = [];
        for (const item of obj.tranches) {
            if (!item || typeof item !== 'object')
                continue;
            const t = item;
            if (typeof t.id === 'string' &&
                typeof t.month === 'string' &&
                typeof t.amountUsd === 'number' &&
                Number.isFinite(t.amountUsd) &&
                t.amountUsd > 0 &&
                typeof t.remainingUsd === 'number' &&
                Number.isFinite(t.remainingUsd) &&
                t.remainingUsd >= 0 &&
                typeof t.claimedAt === 'string' &&
                typeof t.expiresAt === 'string') {
                if (!allowLegacyUpgrade && t.remainingUsd > t.amountUsd) {
                    throw new ValidationError('赠金批次的 remainingUsd 不能大于 amountUsd');
                }
                const normRemaining = fromCents(toCents(t.remainingUsd));
                const normAmount = allowLegacyUpgrade
                    ? fromCents(Math.max(toCents(t.amountUsd), toCents(t.remainingUsd)))
                    : fromCents(toCents(t.amountUsd));
                validTranches.push({
                    id: t.id,
                    month: t.month,
                    amountUsd: normAmount,
                    remainingUsd: normRemaining,
                    claimedAt: t.claimedAt,
                    expiresAt: t.expiresAt,
                });
            }
        }
        out.tranches = validTranches;
    }
    return out;
}
export function computePoolPct(pool) {
    if (pool.remaining === null || pool.total <= 0)
        return 0;
    return Math.max(0, Math.min(100, Math.round((pool.remaining / pool.total) * 100)));
}
export function getActiveTranches(pool, now = new Date()) {
    const tranches = pool.meta?.tranches ?? [];
    const nowMs = now.getTime();
    return tranches
        .filter((t) => new Date(t.expiresAt).getTime() > nowMs && t.remainingUsd > 0)
        .sort((a, b) => new Date(a.expiresAt).getTime() - new Date(b.expiresAt).getTime());
}
export function getActiveCreditBalance(pool, now = new Date()) {
    const tranches = pool.meta?.tranches;
    if (tranches && tranches.length > 0) {
        const cents = getActiveTranches(pool, now).reduce((acc, t) => acc + toCents(t.remainingUsd), 0);
        return fromCents(cents);
    }
    return Math.max(0, fromCents(toCents(pool.remaining ?? 0)));
}
export function isMonthlyCreditClaimDue(pool, now = new Date()) {
    const currentMonth = getCurrentMonthKey(now);
    const tranches = pool.meta?.tranches ?? [];
    return !tranches.some((t) => t.month === currentMonth);
}
export function computePoolStatus(pool, now = new Date()) {
    if (pool.id === 'aistudio') {
        const claimDue = isMonthlyCreditClaimDue(pool, now);
        const activeBalance = getActiveCreditBalance(pool, now);
        if (claimDue)
            return 'warn';
        if (activeBalance <= 0)
            return 'unconfigured';
        if (activeBalance < 3)
            return 'critical';
        return 'healthy';
    }
    if (pool.remaining === null)
        return 'unconfigured';
    if (!pool.lastSyncedAt)
        return 'unconfigured';
    const pct = computePoolPct(pool);
    if (pct <= 15)
        return 'critical';
    if (pct <= 35)
        return 'warn';
    return 'healthy';
}
function buildAiStudioSecondaryLabel(pool, now) {
    const claimDue = isMonthlyCreditClaimDue(pool, now);
    const activeList = getActiveTranches(pool, now);
    const nextExpiry = activeList[0]?.expiresAt?.slice(0, 10);
    return [
        claimDue ? `${getCurrentMonthKey(now)} $10 待领取` : `${getCurrentMonthKey(now)} $10 已领取`,
        pool.meta?.prepayActivated ? '$5 预存已激活' : '未激活 $5 预存',
        nextExpiry ? `最早到期 ${nextExpiry}` : null,
    ]
        .filter(Boolean)
        .join(' · ');
}
function advanceResetAtIfStale(pool, now) {
    if (pool.resetRule === 'daily-pt') {
        if (!pool.resetAt || new Date(pool.resetAt).getTime() <= now.getTime()) {
            return getNextPacificMidnightIso(now);
        }
        return pool.resetAt;
    }
    if (pool.resetRule === 'monthly') {
        if (!pool.resetAt || new Date(pool.resetAt).getTime() <= now.getTime()) {
            return getNextMonthlyResetIso(now);
        }
        return pool.resetAt;
    }
    return pool.resetAt;
}
export class QuotaStore {
    dataPath;
    lockDbPath;
    httpPort;
    httpListening = false;
    constructor(dataDir, httpPort = 4310) {
        fs.mkdirSync(dataDir, { recursive: true });
        this.dataPath = path.join(dataDir, 'quotas.json');
        this.lockDbPath = path.join(dataDir, '.quotas.lock.sqlite');
        this.httpPort = httpPort;
        this.ensureInitialized();
    }
    setHttpStatus(listening, actualPort) {
        this.httpListening = listening;
        if (typeof actualPort === 'number' && actualPort > 0) {
            this.httpPort = actualPort;
        }
    }
    getHttpStatus() {
        return {
            listening: this.httpListening,
            port: this.httpPort,
            url: this.httpListening && this.httpPort > 0 ? `http://127.0.0.1:${this.httpPort}` : null,
        };
    }
    /**
     * Acquire an OS-kernel-enforced cross-process exclusive write lock via built-in node:sqlite
     * (`BEGIN IMMEDIATE` + `busy_timeout`). Automatically released by the OS on process exit/crash,
     * eliminating stale lockfiles, PID reuse, and reclaim races.
     */
    withFileLock(fn) {
        const db = new DatabaseSync(this.lockDbPath, { timeout: LOCK_WAIT_MS });
        let inTx = false;
        try {
            db.exec(`PRAGMA busy_timeout = ${LOCK_WAIT_MS}`);
            db.exec('BEGIN IMMEDIATE');
            inTx = true;
            const result = fn();
            db.exec('COMMIT');
            inTx = false;
            return result;
        }
        catch (err) {
            if (inTx) {
                try {
                    db.exec('ROLLBACK');
                }
                catch {
                    // ignore
                }
            }
            const msg = err instanceof Error ? err.message : String(err);
            if (/database is locked/i.test(msg)) {
                throw new Error('获取本地账本锁超时，请稍后重试');
            }
            throw err;
        }
        finally {
            try {
                db.close();
            }
            catch {
                // ignore
            }
        }
    }
    readDataStrict() {
        return QuotaStore.readLedger(this.dataPath, this.httpPort);
    }
    static readLedger(dataPath, httpPort) {
        let raw;
        try {
            raw = fs.readFileSync(dataPath, 'utf-8');
        }
        catch (err) {
            const code = err?.code;
            if (code === 'ENOENT') {
                throw err;
            }
            throw new StoreCorruptedError(`无法读取本地账本文件: ${err.message}`);
        }
        let parsed;
        try {
            parsed = JSON.parse(raw);
        }
        catch (err) {
            throw new StoreCorruptedError(`本地账本 quotas.json 已损坏（JSON 解析失败），已拒绝覆盖原件以防数据丢失: ${err.message}`);
        }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            throw new StoreCorruptedError('本地账本 quotas.json 结构异常，已拒绝覆盖原件');
        }
        const obj = parsed;
        if (!obj.pools || typeof obj.pools !== 'object' || Array.isArray(obj.pools)) {
            throw new StoreCorruptedError('本地账本 quotas.json 缺少有效的 pools 对象，已拒绝覆盖原件');
        }
        if (obj.history !== undefined) {
            if (!Array.isArray(obj.history) ||
                obj.history.some((h) => {
                    if (!h || typeof h !== 'object' || Array.isArray(h))
                        return true;
                    const rec = h;
                    return typeof rec.timestamp !== 'string' || typeof rec.poolId !== 'string';
                })) {
                throw new StoreCorruptedError('本地账本 quotas.json 的 history 字段损坏，已拒绝覆盖原件');
            }
        }
        if (obj.collectors !== undefined) {
            if (typeof obj.collectors !== 'object' || obj.collectors === null || Array.isArray(obj.collectors)) {
                throw new StoreCorruptedError('本地账本 quotas.json 的 collectors 字段损坏，已拒绝覆盖原件');
            }
            for (const val of Object.values(obj.collectors)) {
                if (!val || typeof val !== 'object' || Array.isArray(val)) {
                    throw new StoreCorruptedError('本地账本 quotas.json 的 collectors 条目损坏，已拒绝覆盖原件');
                }
                const rec = val;
                if (typeof rec.id !== 'string' || typeof rec.available !== 'boolean') {
                    throw new StoreCorruptedError('本地账本 quotas.json 的 collectors 条目缺少必要字段，已拒绝覆盖原件');
                }
            }
        }
        const defaults = createDefaultPools();
        const mergedPools = {};
        for (const id of POOL_ORDER) {
            const existingPool = obj.pools[id];
            if (existingPool !== undefined) {
                if (!existingPool || typeof existingPool !== 'object' || Array.isArray(existingPool)) {
                    throw new StoreCorruptedError(`本地账本 quotas.json 的池记录 ${id} 损坏，已拒绝覆盖原件`);
                }
                const rec = existingPool;
                if (typeof rec.id !== 'string' ||
                    typeof rec.total !== 'number' ||
                    !Number.isFinite(rec.total) ||
                    typeof rec.unit !== 'string') {
                    throw new StoreCorruptedError(`本地账本 quotas.json 的池记录 ${id} 缺少必要字段，已拒绝覆盖原件`);
                }
            }
            const typedPool = existingPool;
            let safeMeta;
            try {
                safeMeta = sanitizePoolMeta(typedPool?.meta, true);
            }
            catch (err) {
                if (err instanceof ValidationError)
                    throw new StoreCorruptedError(`账本中的 ${id} 元数据无效: ${err.message}`);
                throw err;
            }
            mergedPools[id] = {
                ...defaults[id],
                ...(typedPool ?? {}),
                meta: {
                    ...(defaults[id].meta ?? {}),
                    ...safeMeta,
                },
            };
        }
        const defaultCollectors = createDefaultCollectors();
        return {
            version: 1,
            syncToken: typeof obj.syncToken === 'string' && obj.syncToken.length >= 16 ? obj.syncToken : '',
            httpPort,
            pools: mergedPools,
            history: Array.isArray(obj.history) ? obj.history.slice(-MAX_HISTORY_POINTS) : [],
            collectors: {
                antigravity: {
                    ...defaultCollectors.antigravity,
                    ...(obj.collectors?.antigravity ?? {}),
                },
                colab: { ...defaultCollectors.colab, ...(obj.collectors?.colab ?? {}) },
            },
            updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : new Date().toISOString(),
        };
    }
    writeDataAtomic(data) {
        data.updatedAt = new Date().toISOString();
        const tmpPath = `${this.dataPath}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.tmp`;
        fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf-8');
        try {
            fs.renameSync(tmpPath, this.dataPath);
        }
        catch (err) {
            try {
                fs.unlinkSync(tmpPath);
            }
            catch {
                // ignore
            }
            throw err;
        }
    }
    ensureInitialized() {
        this.withFileLock(() => {
            try {
                const data = this.readDataStrict();
                // One-time migration if syncToken is missing in a valid legacy file
                if (!data.syncToken) {
                    data.syncToken = crypto.randomBytes(24).toString('hex');
                    this.writeDataAtomic(data);
                }
            }
            catch (err) {
                if (err?.code === 'ENOENT') {
                    const initial = QuotaStore.emptyLedger(this.httpPort, new Date());
                    initial.syncToken = crypto.randomBytes(24).toString('hex');
                    this.writeDataAtomic(initial);
                    return;
                }
                // Do NOT overwrite corrupted file! Re-throw so callers handle cleanly.
                throw err;
            }
        });
    }
    applyPoolPatchInMemory(data, id, patch, now) {
        const existing = data.pools[id];
        if (patch.remaining !== undefined && patch.remaining !== null) {
            if (typeof patch.remaining !== 'number' || !Number.isFinite(patch.remaining) || patch.remaining < 0) {
                throw new ValidationError('remaining 必须是非负有限数字');
            }
            if (existing.unit === '%' && patch.remaining > 100) {
                throw new ValidationError('百分比池的 remaining 不能超过 100');
            }
        }
        if (patch.total !== undefined) {
            if (typeof patch.total !== 'number' || !Number.isFinite(patch.total) || patch.total <= 0) {
                throw new ValidationError('total 必须是大于 0 的有限数字');
            }
            if (existing.unit === '%' && patch.total > 100) {
                throw new ValidationError('百分比池的 total 不能超过 100');
            }
        }
        const safeMeta = patch.meta ? sanitizePoolMeta(patch.meta) : {};
        const updated = {
            ...existing,
            ...(patch.remaining !== undefined ? { remaining: patch.remaining } : {}),
            ...(patch.total !== undefined ? { total: patch.total } : {}),
            ...(patch.secondaryLabel !== undefined ? { secondaryLabel: patch.secondaryLabel } : {}),
            ...(patch.resetAt !== undefined ? { resetAt: patch.resetAt } : {}),
            ...(patch.syncMode !== undefined ? { syncMode: patch.syncMode } : {}),
            ...(patch.note !== undefined ? { note: patch.note } : {}),
            meta: {
                ...(existing.meta ?? {}),
                ...safeMeta,
            },
            lastSyncedAt: now.toISOString(),
        };
        if (patch.meta?.weeklyPct === null)
            delete updated.meta.weeklyPct;
        if (id === 'aistudio') {
            const tranches = [...(updated.meta?.tranches ?? [])];
            if (patch.remaining !== undefined && patch.remaining !== null && tranches.length > 0) {
                this.reconcileTranchesToBalance(tranches, patch.remaining, now);
                updated.meta = { ...(updated.meta ?? {}), tranches };
            }
            const activeBalance = getActiveCreditBalance(updated, now);
            updated.remaining = activeBalance;
            updated.total = Math.max(updated.total, activeBalance, 10);
            updated.secondaryLabel = buildAiStudioSecondaryLabel(updated, now);
        }
        updated.status = computePoolStatus(updated, now);
        data.pools[id] = updated;
        data.history.push({
            timestamp: now.toISOString(),
            poolId: id,
            remaining: updated.remaining,
            pct: computePoolPct(updated),
        });
        if (data.history.length > MAX_HISTORY_POINTS) {
            data.history = data.history.slice(-MAX_HISTORY_POINTS);
        }
        return updated;
    }
    reconcileTranchesToBalance(tranches, targetBalanceUsd, now) {
        const active = tranches
            .filter((t) => new Date(t.expiresAt).getTime() > now.getTime())
            .sort((a, b) => new Date(a.expiresAt).getTime() - new Date(b.expiresAt).getTime());
        const currentCents = active.reduce((acc, t) => acc + toCents(t.remainingUsd), 0);
        const targetCents = toCents(targetBalanceUsd);
        let deltaCents = currentCents - targetCents;
        if (deltaCents > 0) {
            // Deduct FIFO from earliest-expiring active tranches
            for (const t of active) {
                if (deltaCents <= 0)
                    break;
                const avail = toCents(t.remainingUsd);
                const deduct = Math.min(avail, deltaCents);
                t.remainingUsd = fromCents(avail - deduct);
                deltaCents -= deduct;
            }
        }
        else if (deltaCents < 0) {
            // Positive adjustment: first top up active tranches up to their face amountUsd,
            // then add an explicit adjustment tranche for any remainder so 0 <= remaining <= amountUsd always holds.
            let addCents = Math.abs(deltaCents);
            for (let i = active.length - 1; i >= 0 && addCents > 0; i--) {
                const t = active[i];
                const headroom = toCents(t.amountUsd) - toCents(t.remainingUsd);
                if (headroom > 0) {
                    const add = Math.min(headroom, addCents);
                    t.remainingUsd = fromCents(toCents(t.remainingUsd) + add);
                    addCents -= add;
                }
            }
            if (addCents > 0) {
                const expires = new Date(now.getTime());
                expires.setUTCFullYear(expires.getUTCFullYear() + 1);
                const addedUsd = fromCents(addCents);
                tranches.push({
                    id: `tranche-adj-${Date.now()}`,
                    month: '手动调增',
                    amountUsd: addedUsd,
                    remainingUsd: addedUsd,
                    claimedAt: now.toISOString(),
                    expiresAt: expires.toISOString(),
                });
            }
        }
    }
    getSyncToken() {
        return this.readDataStrict().syncToken;
    }
    getDataPath() {
        return this.dataPath;
    }
    getPool(id) {
        return this.readDataStrict().pools[id];
    }
    updateCollectorStatus(status) {
        this.withFileLock(() => {
            const data = this.readDataStrict();
            data.collectors[status.id] = status;
            this.writeDataAtomic(data);
        });
    }
    applyRefreshResults(items, observedAt = new Date()) {
        const observedMs = observedAt.getTime();
        this.withFileLock(() => {
            const data = this.readDataStrict();
            let changed = false;
            for (const item of items) {
                const prevChecked = data.collectors[item.status.id]?.lastCheckedAt;
                if (prevChecked && Date.parse(prevChecked) >= observedMs)
                    continue;
                data.collectors[item.status.id] = item.status;
                changed = true;
                const existingSynced = data.pools[item.poolId].lastSyncedAt;
                if (existingSynced && Date.parse(existingSynced) >= observedMs)
                    continue;
                if (item.patch)
                    this.applyPoolPatchInMemory(data, item.poolId, item.patch, observedAt);
            }
            if (changed)
                this.writeDataAtomic(data);
        });
        return this.getSnapshot();
    }
    updatePool(id, patch, now = new Date()) {
        return this.withFileLock(() => {
            const data = this.readDataStrict();
            const updated = this.applyPoolPatchInMemory(data, id, patch, now);
            this.writeDataAtomic(data);
            return updated;
        });
    }
    claimMonthlyAiStudioCredit(amountUsd = 10, month, now = new Date()) {
        if (typeof amountUsd !== 'number' ||
            !Number.isFinite(amountUsd) ||
            amountUsd < 0.01 ||
            amountUsd > 500) {
            throw new ValidationError('赠金金额必须在 [$0.01, $500] 之间');
        }
        const currentMonth = getCurrentMonthKey(now);
        const targetMonth = month || currentMonth;
        if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(targetMonth)) {
            throw new ValidationError('月份格式必须为 YYYY-MM');
        }
        if (targetMonth > currentMonth) {
            throw new ValidationError(`不能提前领取未来月份 (${targetMonth}) 的赠金`);
        }
        return this.withFileLock(() => {
            const data = this.readDataStrict();
            const pool = data.pools.aistudio;
            const tranches = [...(pool.meta?.tranches ?? [])];
            // Idempotent: if already claimed for targetMonth, return without mutating history or prepayActivated
            if (tranches.some((t) => t.month === targetMonth)) {
                return pool;
            }
            // Preserve any previously entered manual balance before adding the first monthly tranche
            if (tranches.length === 0 && (pool.remaining ?? 0) > 0) {
                const carriedExpires = new Date(now.getTime());
                carriedExpires.setUTCFullYear(carriedExpires.getUTCFullYear() + 1);
                const carriedUsd = fromCents(toCents(pool.remaining));
                tranches.push({
                    id: 'tranche-carried-over',
                    month: '结转余额',
                    amountUsd: carriedUsd,
                    remainingUsd: carriedUsd,
                    claimedAt: now.toISOString(),
                    expiresAt: carriedExpires.toISOString(),
                });
            }
            const expires = new Date(now.getTime());
            expires.setUTCFullYear(expires.getUTCFullYear() + 1);
            const cleanUsd = fromCents(toCents(amountUsd));
            tranches.push({
                id: `tranche-${targetMonth}`,
                month: targetMonth,
                amountUsd: cleanUsd,
                remainingUsd: cleanUsd,
                claimedAt: now.toISOString(),
                expiresAt: expires.toISOString(),
            });
            const nextBalanceCents = tranches
                .filter((t) => new Date(t.expiresAt).getTime() > now.getTime())
                .reduce((acc, t) => acc + toCents(t.remainingUsd), 0);
            const nextBalance = fromCents(nextBalanceCents);
            const updated = this.applyPoolPatchInMemory(data, 'aistudio', {
                remaining: nextBalance,
                total: Math.max(pool.total, Math.ceil(nextBalance / 10) * 10, 10),
                syncMode: 'manual',
                meta: {
                    ...pool.meta,
                    prepayActivated: true,
                    tranches,
                },
            }, now);
            this.writeDataAtomic(data);
            return updated;
        });
    }
    static emptyLedger(httpPort, now) {
        return {
            version: 1, syncToken: '', httpPort, pools: createDefaultPools(now),
            history: [], collectors: createDefaultCollectors(), updatedAt: now.toISOString(),
        };
    }
    static readOnlySnapshot(dataDir, now = new Date()) {
        let data;
        try {
            data = QuotaStore.readLedger(path.join(dataDir, 'quotas.json'), 0);
        }
        catch (err) {
            if (err.code !== 'ENOENT')
                throw err;
            data = QuotaStore.emptyLedger(0, now);
        }
        return QuotaStore.buildSnapshot(data, now, null);
    }
    getSnapshot(now = new Date()) {
        return QuotaStore.buildSnapshot(this.readDataStrict(), now, this.getHttpStatus().url);
    }
    static buildSnapshot(data, now, httpUrl) {
        const pools = POOL_ORDER.map((id) => {
            const p = {
                ...data.pools[id],
                meta: { ...(data.pools[id].meta ?? {}) },
            };
            p.resetAt = advanceResetAtIfStale(p, now);
            if (id === 'aistudio') {
                p.remaining = getActiveCreditBalance(p, now);
                p.secondaryLabel = buildAiStudioSecondaryLabel(p, now);
            }
            else if ((id === 'antigravity' || id === 'gemini-app') && typeof p.meta?.weeklyPct === 'number') {
                const weeklyPrefix = `本周余量 ${p.meta.weeklyPct}%`;
                if (!p.secondaryLabel.includes('本周余量')) {
                    p.secondaryLabel = `${weeklyPrefix} · ${p.secondaryLabel}`;
                }
                else {
                    p.secondaryLabel = p.secondaryLabel.replace(/本周余量\s*\d+%/, weeklyPrefix);
                }
            }
            p.status = computePoolStatus(p, now);
            return p;
        });
        const measuredPcts = pools
            .filter((p) => p.remaining !== null && p.lastSyncedAt !== null && p.total > 0)
            .map((p) => computePoolPct(p));
        const overallHealthPct = measuredPcts.length > 0
            ? Math.round((measuredPcts.reduce((a, b) => a + b, 0) / measuredPcts.length) * 10) / 10
            : 0;
        const onlinePools = pools.filter((p) => p.status !== 'unconfigured').length;
        const aiStudioPool = pools.find((p) => p.id === 'aistudio');
        const aiStudioCreditUsd = getActiveCreditBalance(aiStudioPool, now);
        const monthlyCreditClaimDue = isMonthlyCreditClaimDue(aiStudioPool, now);
        const advisor = buildAdvisorRecommendation(pools, now);
        return {
            pools,
            kpis: {
                overallHealthPct,
                onlinePools,
                totalPools: pools.length,
                antigravityRemainingPct: pools.find((p) => p.id === 'antigravity').remaining,
                colabRemainingCcu: pools.find((p) => p.id === 'colab').remaining,
                aiStudioCreditUsd,
                monthlyCreditClaimDue,
                currentMonth: getCurrentMonthKey(now),
            },
            advisor,
            collectors: [data.collectors.antigravity, data.collectors.colab],
            updatedAt: data.updatedAt,
            httpUrl: httpUrl ?? '未启动本地 HTTP 服务',
        };
    }
}
