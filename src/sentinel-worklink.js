// 工作链路（Work Link）：把子任务 / 工作流步骤强归属到拥有它的工程运行（engineering run）。
//
// 参考全链哨兵 v2.3.7「resolve task work links to owning engineering runs」的契约：
//   - 一条工作链路只属于一个工程运行；任务会话 / 子步骤本身不再被当成独立工程图调度；
//   - 读取、控制、回写、断点恢复都先经 resolveWorkLink 找到拥有它的工程运行，避免多工程并发串链；
//   - 迁移只改归属、不删记录：旧链路保留在 worklinks.json 里，解析不到归属时标 orphaned 而不是继续跑。
//
// 存储：${SOLO_HOME}/sentinel/worklinks.json
// 记录：{ workLinkId, engineeringRunId, taskId, stepId, title, status, reportTemplateId,
//         parentLinkId, startedAt, updatedAt, finishedAt, summary }
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { readJSON, writeJSON } from './config.js';
import { resolveSoloHome } from './solo-home.js';

export const WORKLINK_SCHEMA_VERSION = 1;
export const WORKLINK_STATUSES = Object.freeze(['running', 'paused', 'done', 'failed', 'cancelled', 'orphaned']);
export const TERMINAL_WORKLINK_STATUSES = Object.freeze(['done', 'failed', 'cancelled', 'orphaned']);
export const ENGINEERING_RUN_STATUSES = Object.freeze(['running', 'paused', 'done', 'failed', 'cancelled']);
const TERMINAL_RUN_STATUSES = new Set(['done', 'failed', 'cancelled']);
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/;
const MAX_TITLE = 280;
const MAX_SUMMARY = 4000;
const MAX_TASKS = 400;
const MAX_LINKS = 4000;
const LOCK_WAIT_MS = 5000;
const LOCK_STALE_MS = 15_000;

function defaultHome(home) {
    return typeof home === 'string' && home.trim() ? home : resolveSoloHome();
}

export function sentinelDir(home) {
    return path.join(defaultHome(home), 'sentinel');
}

export function workLinksFile(home) {
    return path.join(sentinelDir(home), 'worklinks.json');
}

const text = (value, field, max, { required = false } = {}) => {
    if (value === undefined || value === null) {
        if (required) throw new Error(`工作链路缺少 ${field}`);
        return '';
    }
    if (typeof value !== 'string') throw new Error(`工作链路的 ${field} 必须是文字`);
    const out = value.trim();
    if (required && !out) throw new Error(`工作链路缺少 ${field}`);
    if (out.length > max) throw new Error(`工作链路的 ${field} 过长（最多 ${max} 字）`);
    return out;
};

const id = (value, field, { required = true } = {}) => {
    const out = text(value, field, 160, { required });
    if (out && !ID_RE.test(out)) throw new Error(`工作链路的 ${field} 含非法字符：${JSON.stringify(out.slice(0, 40))}`);
    return out;
};

const time = (value, field) => {
    if (value === undefined || value === null) return null;
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0) throw new Error(`工作链路的 ${field} 必须是毫秒时间戳`);
    return Math.round(n);
};

/** 记录只保留契约字段：多余字段不落盘，避免把调用方的临时对象写进共享文件。 */
export function normalizeWorkLink(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    let workLinkId, engineeringRunId, taskId;
    try {
        workLinkId = id(raw.workLinkId, 'workLinkId');
        engineeringRunId = id(raw.engineeringRunId, 'engineeringRunId');
        taskId = id(raw.taskId, 'taskId', { required: false });
    }
    catch {
        return null;
    }
    const status = WORKLINK_STATUSES.includes(raw.status) ? raw.status : 'running';
    const startedAt = time(raw.startedAt, 'startedAt') ?? Date.now();
    const updatedAt = time(raw.updatedAt, 'updatedAt') ?? startedAt;
    return {
        workLinkId,
        engineeringRunId,
        taskId,
        stepId: id(raw.stepId, 'stepId', { required: false }),
        title: text(raw.title, 'title', MAX_TITLE),
        status,
        reportTemplateId: id(raw.reportTemplateId, 'reportTemplateId', { required: false }),
        parentLinkId: id(raw.parentLinkId, 'parentLinkId', { required: false }),
        startedAt,
        updatedAt,
        finishedAt: time(raw.finishedAt, 'finishedAt'),
        summary: text(raw.summary, 'summary', MAX_SUMMARY),
    };
}

export function normalizeEngineeringRun(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    let engineeringRunId;
    try {
        engineeringRunId = id(raw.engineeringRunId, 'engineeringRunId');
    }
    catch {
        return null;
    }
    const tasks = (Array.isArray(raw.tasks) ? raw.tasks : [])
        .map(task => {
            try {
                const taskId = id(task?.taskId, 'taskId', { required: false });
                if (!taskId) return null;
                return { taskId, stepId: id(task?.stepId, 'stepId', { required: false }), title: text(task?.title, 'task title', MAX_TITLE) };
            }
            catch {
                return null;
            }
        })
        .filter(Boolean)
        .slice(0, MAX_TASKS);
    const status = ENGINEERING_RUN_STATUSES.includes(raw.status) ? raw.status : 'running';
    const startedAt = time(raw.startedAt, 'startedAt') ?? Date.now();
    return {
        engineeringRunId,
        title: text(raw.title, 'run title', MAX_TITLE),
        workflowId: id(raw.workflowId, 'workflowId', { required: false }),
        status,
        tasks,
        startedAt,
        updatedAt: time(raw.updatedAt, 'updatedAt') ?? startedAt,
        finishedAt: time(raw.finishedAt, 'finishedAt'),
    };
}

/** 存储读只是快照；损坏的文件改名留档，避免整条工作链路服务被一份坏 JSON 拖死。 */
export function readWorkLinkStore(home) {
    const file = workLinksFile(home);
    let raw;
    try {
        raw = readJSON(file, null);
    }
    catch (error) {
        try {
            fs.renameSync(file, `${file}.corrupt-${Date.now()}`);
        }
        catch { }
        console.warn(`[sentinel-worklink] 存储损坏，已留档并重建：${error.message}`);
        raw = null;
    }
    const store = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    return {
        schemaVersion: WORKLINK_SCHEMA_VERSION,
        revision: Number.isSafeInteger(store.revision) && store.revision >= 0 ? store.revision : 0,
        engineeringRuns: (Array.isArray(store.engineeringRuns) ? store.engineeringRuns : []).map(normalizeEngineeringRun).filter(Boolean).slice(-MAX_TASKS),
        links: (Array.isArray(store.links) ? store.links : []).map(normalizeWorkLink).filter(Boolean).slice(-MAX_LINKS),
    };
}

async function acquireLock(home) {
    const file = `${workLinksFile(home)}.lock`;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const start = Date.now();
    for (;;) {
        try {
            const fd = fs.openSync(file, 'wx');
            try {
                fs.writeSync(fd, `${process.pid}:${Date.now()}`);
            }
            finally {
                fs.closeSync(fd);
            }
            return () => {
                try {
                    fs.rmSync(file, { force: true });
                }
                catch { }
            };
        }
        catch (error) {
            if (error?.code !== 'EEXIST') throw error;
            try {
                if (Date.now() - fs.statSync(file).mtimeMs > LOCK_STALE_MS) fs.rmSync(file, { force: true });
            }
            catch { }
            if (Date.now() - start > LOCK_WAIT_MS) {
                throw Object.assign(new Error('工作链路存储正被其他进程写入，请稍后重试'), { code: 'WORKLINK_LOCK_TIMEOUT' });
            }
            await new Promise(resolve => setTimeout(resolve, 5 + Math.random() * 10));
        }
    }
}

/** 读改写一整份存储：锁内重读，避免调用方拿着过期快照覆盖别人的链路。 */
async function mutate(home, fn) {
    const release = await acquireLock(home);
    try {
        const store = readWorkLinkStore(home);
        const result = await fn(store);
        store.schemaVersion = WORKLINK_SCHEMA_VERSION;
        store.revision = store.revision + 1;
        writeJSON(workLinksFile(home), store);
        return result;
    }
    finally {
        release();
    }
}

const findRun = (store, engineeringRunId) => store.engineeringRuns.find(run => run.engineeringRunId === engineeringRunId) ?? null;

const taskClaims = (store, taskId, stepId = '') => store.engineeringRuns.filter(run =>
    run.tasks.some(task => task.taskId === taskId && (task.stepId || '') === (stepId || '')));

function resolveTaskOwnerQuiet(store, taskId, stepId = '') {
    if (!taskId) return null;
    const claims = taskClaims(store, taskId, stepId);
    if (!claims.length) return null;
    if (claims.length === 1) return claims[0];
    const open = claims.filter(run => !TERMINAL_RUN_STATUSES.has(run.status));
    if (open.length === 1) return open[0];
    if (!open.length) return [...claims].sort((a, b) => b.startedAt - a.startedAt)[0];
    return null;
}

function assertTaskOwner(store, taskId, stepId = '') {
    if (!taskId) return null;
    const claims = taskClaims(store, taskId, stepId);
    const open = claims.filter(run => !TERMINAL_RUN_STATUSES.has(run.status));
    if (open.length > 1) {
        const error = new Error(`任务「${taskId}」同时被多个工程运行认领（${open.map(run => run.engineeringRunId).join('、')}），拒绝串链`);
        error.code = 'WORKLINK_TASK_CONFLICT';
        error.engineeringRunIds = open.map(run => run.engineeringRunId);
        throw error;
    }
    return open[0] ?? (claims.length ? [...claims].sort((a, b) => b.startedAt - a.startedAt)[0] : null);
}

const sameWork = (link, engineeringRunId, taskId, stepId) =>
    link.engineeringRunId === engineeringRunId && link.taskId === taskId && (link.stepId || '') === (stepId || '');

/**
 * 登记 / 更新一个工程运行。工程运行是工作链路的归属方：它带着自己的任务列表，
 * 之后所有「这个任务属于哪个工程」的解析都以这里为准。
 */
export async function registerEngineeringRun(input, { home, at = Date.now() } = {}) {
    if (!input || typeof input !== 'object') throw new Error('无效的工程运行参数');
    const engineeringRunId = id(input.engineeringRunId, 'engineeringRunId');
    const title = text(input.title, '工程运行标题', MAX_TITLE);
    const workflowId = id(input.workflowId, 'workflowId', { required: false });
    const status = input.status === undefined ? 'running' : input.status;
    if (!ENGINEERING_RUN_STATUSES.includes(status)) throw new Error(`无效的工程运行状态：${String(status)}`);
    const taskInputs = Array.isArray(input.tasks) ? input.tasks : [];
    if (taskInputs.length > MAX_TASKS) throw new Error(`工程运行的任务最多 ${MAX_TASKS} 个`);
    const tasks = taskInputs.map(task => ({
        taskId: id(task?.taskId, 'taskId'),
        stepId: id(task?.stepId, 'stepId', { required: false }),
        title: text(task?.title, 'task title', MAX_TITLE),
    }));
    return mutate(home, store => {
        for (const task of tasks) {
            const owner = assertTaskOwner(store, task.taskId, task.stepId);
            if (owner && owner.engineeringRunId !== engineeringRunId && !TERMINAL_RUN_STATUSES.has(owner.status) && !input.force) {
                const error = new Error(`任务「${task.taskId}」已归属工程运行「${owner.engineeringRunId}」，不能重复登记到「${engineeringRunId}」`);
                error.code = 'WORKLINK_OWNERSHIP_CONFLICT';
                error.ownerEngineeringRunId = owner.engineeringRunId;
                throw error;
            }
        }
        let run = findRun(store, engineeringRunId);
        if (!run) {
            run = { engineeringRunId, title, workflowId, status, tasks: [], startedAt: at, updatedAt: at, finishedAt: null };
            store.engineeringRuns.push(run);
        }
        if (title) run.title = title;
        if (workflowId) run.workflowId = workflowId;
        if (input.status !== undefined) {
            run.status = status;
            run.finishedAt = TERMINAL_RUN_STATUSES.has(status) ? (input.finishedAt ?? at) : null;
        }
        for (const task of tasks) {
            const existing = run.tasks.find(item => item.taskId === task.taskId && (item.stepId || '') === (task.stepId || ''));
            if (existing) {
                if (task.title) existing.title = task.title;
            }
            else run.tasks.push(task);
        }
        run.updatedAt = at;
        run.tasks = run.tasks.slice(-MAX_TASKS);
        return { ...run, tasks: run.tasks.map(task => ({ ...task })) };
    });
}

/**
 * 把任务强绑到指定工程运行。已被另一个仍在运行的工程认领时拒绝（多工程并发串链闸门）；
 * 旧链路只改归属不删除，返回 repointed 计数供审计。
 */
export async function bindTaskToEngineeringRun(input, { home, at = Date.now() } = {}) {
    if (!input || typeof input !== 'object') throw new Error('无效的任务归属参数');
    const engineeringRunId = id(input.engineeringRunId, 'engineeringRunId');
    const taskId = id(input.taskId, 'taskId');
    const stepId = id(input.stepId, 'stepId', { required: false });
    const title = text(input.title, 'task title', MAX_TITLE);
    return mutate(home, store => {
        const owner = assertTaskOwner(store, taskId, stepId);
        if (owner && owner.engineeringRunId !== engineeringRunId && !TERMINAL_RUN_STATUSES.has(owner.status) && !input.force) {
            const error = new Error(`任务「${taskId}」已归属工程运行「${owner.engineeringRunId}」，不能再挂到「${engineeringRunId}」`);
            error.code = 'WORKLINK_OWNERSHIP_CONFLICT';
            error.ownerEngineeringRunId = owner.engineeringRunId;
            throw error;
        }
        let run = findRun(store, engineeringRunId);
        if (!run) {
            run = { engineeringRunId, title: text(input.runTitle, '工程运行标题', MAX_TITLE), workflowId: id(input.workflowId, 'workflowId', { required: false }), status: 'running', tasks: [], startedAt: at, updatedAt: at, finishedAt: null };
            store.engineeringRuns.push(run);
        }
        if (!run.tasks.some(task => task.taskId === taskId && (task.stepId || '') === stepId)) {
            run.tasks.push({ taskId, stepId, title });
            run.tasks = run.tasks.slice(-MAX_TASKS);
        }
        run.updatedAt = at;
        let repointed = 0;
        for (const link of store.links) {
            if (link.taskId !== taskId || (link.stepId || '') !== stepId) continue;
            if (link.engineeringRunId === engineeringRunId) continue;
            if (TERMINAL_WORKLINK_STATUSES.includes(link.status) && link.status !== 'orphaned') continue;
            link.engineeringRunId = engineeringRunId;
            link.updatedAt = at;
            if (link.status === 'orphaned') link.status = 'paused';
            repointed++;
        }
        return { engineeringRunId, taskId, stepId, repointed };
    });
}

/**
 * 打开（或续接）一条工作链路。同一工程 / 任务 / 步骤已有未结束的链路时续用它，
 * 而不是再开一条 —— 断点恢复后链路仍然连续，回执也只落在一个 workLinkId 上。
 */
export async function openWorkLink(input, { home, at = Date.now() } = {}) {
    if (!input || typeof input !== 'object') throw new Error('无效的工作链路参数');
    const taskId = id(input.taskId, 'taskId', { required: false });
    const stepId = id(input.stepId, 'stepId', { required: false });
    const requestedRun = id(input.engineeringRunId, 'engineeringRunId', { required: false });
    const title = text(input.title, '工作链路标题', MAX_TITLE);
    const reportTemplateId = id(input.reportTemplateId, 'reportTemplateId', { required: false });
    const parentLinkId = id(input.parentLinkId, 'parentLinkId', { required: false });
    return mutate(home, store => {
        const owner = assertTaskOwner(store, taskId, stepId);
        const engineeringRunId = requestedRun || owner?.engineeringRunId;
        if (!engineeringRunId) {
            const error = new Error('工作链路缺少归属工程运行：请先登记工程运行或提供 engineeringRunId');
            error.code = 'WORKLINK_OWNER_REQUIRED';
            throw error;
        }
        if (owner && owner.engineeringRunId !== engineeringRunId && !TERMINAL_RUN_STATUSES.has(owner.status) && !input.force) {
            const error = new Error(`任务「${taskId}」属于工程运行「${owner.engineeringRunId}」，不能挂到「${engineeringRunId}」`);
            error.code = 'WORKLINK_OWNERSHIP_CONFLICT';
            error.ownerEngineeringRunId = owner.engineeringRunId;
            throw error;
        }
        let run = findRun(store, engineeringRunId);
        if (!run) {
            run = { engineeringRunId, title: text(input.runTitle, '工程运行标题', MAX_TITLE), workflowId: id(input.workflowId, 'workflowId', { required: false }), status: 'running', tasks: [], startedAt: at, updatedAt: at, finishedAt: null };
            store.engineeringRuns.push(run);
        }
        if (taskId && !run.tasks.some(task => task.taskId === taskId && (task.stepId || '') === stepId)) {
            run.tasks.push({ taskId, stepId, title });
            run.tasks = run.tasks.slice(-MAX_TASKS);
        }
        if (!TERMINAL_RUN_STATUSES.has(run.status)) run.status = 'running';
        run.updatedAt = at;

        const existing = [...store.links].reverse().find(link => sameWork(link, engineeringRunId, taskId, stepId)
            && link.status !== 'orphaned');
        if (existing && !TERMINAL_WORKLINK_STATUSES.includes(existing.status)) {
            if (title) existing.title = title;
            if (reportTemplateId) existing.reportTemplateId = reportTemplateId;
            existing.status = 'running';
            existing.finishedAt = null;
            existing.updatedAt = at;
            return { link: { ...existing }, resumed: true, created: false };
        }
        const link = {
            workLinkId: `wl-${randomUUID().replace(/-/g, '').slice(0, 12)}`,
            engineeringRunId,
            taskId,
            stepId,
            title,
            status: 'running',
            reportTemplateId,
            parentLinkId: parentLinkId || (existing?.workLinkId ?? ''),
            startedAt: at,
            updatedAt: at,
            finishedAt: null,
            summary: '',
        };
        store.links.push(link);
        store.links = store.links.slice(-MAX_LINKS);
        return { link: { ...link }, resumed: false, created: true };
    });
}

/** 查任务当前真正归属的工程运行（用于后端 IPC 把任务会话直接归并到工程视图）。 */
export function resolveTaskOwner(taskId, { stepId = '', home } = {}) {
    const store = readWorkLinkStore(home);
    const owner = resolveTaskOwnerQuiet(store, typeof taskId === 'string' ? taskId.trim() : '', typeof stepId === 'string' ? stepId.trim() : '');
    return owner ? { ...owner, tasks: owner.tasks.map(task => ({ ...task })) } : null;
}

export function listEngineeringRuns(filter = {}, { home } = {}) {
    const store = readWorkLinkStore(home);
    const statuses = filter.status === undefined ? null : new Set([].concat(filter.status));
    return store.engineeringRuns
        .filter(run => {
            if (filter.engineeringRunId && run.engineeringRunId !== filter.engineeringRunId) return false;
            if (filter.workflowId && run.workflowId !== filter.workflowId) return false;
            if (statuses && !statuses.has(run.status)) return false;
            return true;
        })
        .map(run => ({ ...run, tasks: run.tasks.map(task => ({ ...task })) }))
        .sort((a, b) => b.startedAt - a.startedAt);
}

/** 解析一条工作链路真正归属的工程运行。旧记录只在返回值里改归属，不偷偷写盘。 */
export function resolveWorkLink(ref, { home } = {}) {
    const store = readWorkLinkStore(home);
    let link = null;
    if (typeof ref === 'string') link = store.links.find(item => item.workLinkId === ref) ?? null;
    else if (ref && typeof ref === 'object') {
        if (ref.workLinkId) link = store.links.find(item => item.workLinkId === String(ref.workLinkId)) ?? null;
        if (!link && ref.taskId) {
            const taskId = String(ref.taskId);
            const stepId = ref.stepId ? String(ref.stepId) : '';
            const requestedRunId = ref.engineeringRunId ? String(ref.engineeringRunId) : '';
            const candidates = store.links.filter(item => {
                if (item.taskId !== taskId) return false;
                if (stepId && (item.stepId || '') !== stepId) return false;
                if (!requestedRunId) return true;
                const effectiveOwner = resolveTaskOwnerQuiet(store, item.taskId, item.stepId)?.engineeringRunId ?? item.engineeringRunId;
                return effectiveOwner === requestedRunId || item.engineeringRunId === requestedRunId;
            });
            link = candidates.filter(item => item.status !== 'orphaned').sort((a, b) => b.updatedAt - a.updatedAt)[0]
                ?? candidates.sort((a, b) => b.updatedAt - a.updatedAt)[0]
                ?? null;
        }
    }
    if (!link) return null;
    const owner = resolveTaskOwnerQuiet(store, link.taskId, link.stepId);
    if (owner && owner.engineeringRunId !== link.engineeringRunId) {
        return { ...link, engineeringRunId: owner.engineeringRunId, resolvedFrom: link.engineeringRunId };
    }
    return { ...link };
}

/** 后端 IPC 要的轻量引用：控制 / 回写 / 恢复都拿它去定位拥有者。 */
export function resolveWorkLinkRef(ref, opts = {}) {
    const link = resolveWorkLink(ref, opts);
    if (!link) return null;
    return {
        workLinkId: link.workLinkId,
        engineeringRunId: link.engineeringRunId,
        taskId: link.taskId,
        stepId: link.stepId,
        status: link.status,
        reportTemplateId: link.reportTemplateId,
        ...(link.resolvedFrom ? { resolvedFrom: link.resolvedFrom } : {}),
    };
}

/**
 * 列出工作链路。按归属工程运行过滤时，任务即使还挂在旧记录上也归到真正的工程运行下，
 * 与「任务会话显示在所属工程图里、不再作为独立链路调度」保持一致。
 */
export function listWorkLinks(filter = {}, { home } = {}) {
    const store = readWorkLinkStore(home);
    const statuses = filter.status === undefined ? null : new Set([].concat(filter.status));
    const out = [];
    for (const link of store.links) {
        const owner = resolveTaskOwnerQuiet(store, link.taskId, link.stepId) ?? findRun(store, link.engineeringRunId);
        const engineeringRunId = owner?.engineeringRunId ?? link.engineeringRunId;
        if (filter.engineeringRunId && engineeringRunId !== filter.engineeringRunId) continue;
        if (filter.taskId && link.taskId !== filter.taskId) continue;
        if (filter.stepId && (link.stepId || '') !== filter.stepId) continue;
        if (statuses && !statuses.has(link.status)) continue;
        if (filter.activeOnly && TERMINAL_WORKLINK_STATUSES.includes(link.status)) continue;
        out.push(engineeringRunId === link.engineeringRunId ? { ...link } : { ...link, engineeringRunId, resolvedFrom: link.engineeringRunId });
    }
    return out.sort((a, b) => b.startedAt - a.startedAt);
}

export function getWorkLink(workLinkId, opts = {}) {
    return listWorkLinks({}, opts).find(link => link.workLinkId === workLinkId) ?? null;
}

/**
 * 归属自愈（断点恢复 / 版本迁移时调用）：
 *   1. 旧链路按任务实际归属改挂到拥有它的工程运行；
 *   2. 归属工程已结束而链路还在 running / paused 的，标 orphaned，不再被当成在跑；
 *   3. 同一工程 / 任务 / 步骤重复的活动链路，只留最新一条，其余标 orphaned。
 * 只改归属与状态，不删记录。
 */
export async function normalizeWorkLinks({ home, at = Date.now() } = {}) {
    return mutate(home, store => {
        let repointed = 0, orphaned = 0, deduped = 0;
        for (const link of store.links) {
            const owner = resolveTaskOwnerQuiet(store, link.taskId, link.stepId);
            if (owner && owner.engineeringRunId !== link.engineeringRunId) {
                link.engineeringRunId = owner.engineeringRunId;
                link.updatedAt = at;
                repointed++;
            }
            const run = findRun(store, link.engineeringRunId);
            if (run && TERMINAL_RUN_STATUSES.has(run.status) && (link.status === 'running' || link.status === 'paused')) {
                link.status = 'orphaned';
                link.finishedAt = link.finishedAt ?? run.finishedAt ?? at;
                link.updatedAt = at;
                link.summary = link.summary || `归属工程运行已结束（${run.status}），链路收敛为 orphaned`;
                orphaned++;
            }
        }
        const groups = new Map();
        for (const link of store.links) {
            if (TERMINAL_WORKLINK_STATUSES.includes(link.status)) continue;
            const key = `${link.engineeringRunId}\u0000${link.taskId}\u0000${link.stepId || ''}`;
            const list = groups.get(key) ?? [];
            list.push(link);
            groups.set(key, list);
        }
        for (const list of groups.values()) {
            if (list.length < 2) continue;
            list.sort((a, b) => b.updatedAt - a.updatedAt || b.startedAt - a.startedAt);
            for (const link of list.slice(1)) {
                link.status = 'orphaned';
                link.finishedAt = link.finishedAt ?? at;
                link.updatedAt = at;
                link.summary = link.summary || `重复工作链路，已合并到 ${list[0].workLinkId}`;
                deduped++;
            }
        }
        return { revision: store.revision + 1, repointed, orphaned, deduped, kept: store.links.length };
    });
}

function locateLink(store, ref) {
    if (typeof ref === 'string') return store.links.find(link => link.workLinkId === ref) ?? null;
    if (ref && typeof ref === 'object') {
        if (ref.workLinkId) return store.links.find(link => link.workLinkId === String(ref.workLinkId)) ?? null;
        if (ref.taskId) {
            const stepId = ref.stepId ? String(ref.stepId) : '';
            const requestedRunId = ref.engineeringRunId ? String(ref.engineeringRunId) : '';
            const candidates = store.links.filter(link => {
                if (link.taskId !== String(ref.taskId)) return false;
                if (stepId && (link.stepId || '') !== stepId) return false;
                if (!requestedRunId) return true;
                const owner = resolveTaskOwnerQuiet(store, link.taskId, link.stepId)?.engineeringRunId ?? link.engineeringRunId;
                return owner === requestedRunId || link.engineeringRunId === requestedRunId;
            });
            return candidates.filter(link => !TERMINAL_WORKLINK_STATUSES.includes(link.status)).sort((a, b) => b.updatedAt - a.updatedAt)[0]
                ?? candidates.sort((a, b) => b.updatedAt - a.updatedAt)[0]
                ?? null;
        }
    }
    return null;
}

/** 回写前强归属校验：同步修正滞后归属，若调用方声称的工程运行与真正拥有者不一致则拒绝错位回写。 */
function enforceWriteOwnership(store, link, expectedEngineeringRunId) {
    const owner = resolveTaskOwnerQuiet(store, link.taskId, link.stepId);
    const effectiveRunId = owner?.engineeringRunId ?? link.engineeringRunId;
    if (expectedEngineeringRunId && effectiveRunId !== expectedEngineeringRunId) {
        const error = new Error(`工作链路「${link.workLinkId}」实际归属工程运行「${effectiveRunId}」，拒绝回写到「${expectedEngineeringRunId}」`);
        error.code = 'WORKLINK_OWNERSHIP_CONFLICT';
        error.ownerEngineeringRunId = effectiveRunId;
        throw error;
    }
    if (owner && owner.engineeringRunId !== link.engineeringRunId) {
        link.engineeringRunId = owner.engineeringRunId;
    }
}

/** 中间进度回写（非终态）：携带强归属校验，避免子任务结果回写到错误工程。 */
export async function updateWorkLink(ref, patch = {}, { expectedEngineeringRunId = '', home, at = Date.now() } = {}) {
    const expected = expectedEngineeringRunId || (ref && typeof ref === 'object' ? ref.engineeringRunId || '' : '');
    return mutate(home, store => {
        const link = locateLink(store, ref);
        if (!link) {
            const error = new Error('工作链路不存在或已被删除');
            error.code = 'WORKLINK_NOT_FOUND';
            throw error;
        }
        enforceWriteOwnership(store, link, expected);
        if (TERMINAL_WORKLINK_STATUSES.includes(link.status)) return { ...link, unchanged: true };
        if (patch.summary !== undefined) link.summary = text(patch.summary, 'summary', MAX_SUMMARY);
        if (patch.reportTemplateId !== undefined) link.reportTemplateId = id(patch.reportTemplateId, 'reportTemplateId', { required: false });
        if (patch.title !== undefined) link.title = text(patch.title, '工作链路标题', MAX_TITLE);
        link.updatedAt = at;
        return { ...link };
    });
}

/** 结束一条链路（终态）。返回结束后的记录，找不到时抛 WORKLINK_NOT_FOUND，归属不符抛 WORKLINK_OWNERSHIP_CONFLICT。 */
export async function finishWorkLink(ref, patch = {}, { expectedEngineeringRunId = '', home, at = Date.now() } = {}) {
    const status = patch.status ?? 'done';
    if (!TERMINAL_WORKLINK_STATUSES.includes(status)) throw new Error(`工作链路终态无效：${String(status)}`);
    const expected = expectedEngineeringRunId || patch.expectedEngineeringRunId || (ref && typeof ref === 'object' ? ref.engineeringRunId || '' : '');
    return mutate(home, store => {
        const link = locateLink(store, ref);
        if (!link) {
            const error = new Error('工作链路不存在或已被删除');
            error.code = 'WORKLINK_NOT_FOUND';
            throw error;
        }
        enforceWriteOwnership(store, link, expected);
        if (TERMINAL_WORKLINK_STATUSES.includes(link.status) && link.status !== 'orphaned') {
            return { ...link, unchanged: true };
        }
        link.status = status;
        if (patch.summary !== undefined) link.summary = text(patch.summary, 'summary', MAX_SUMMARY);
        if (patch.reportTemplateId !== undefined) link.reportTemplateId = id(patch.reportTemplateId, 'reportTemplateId', { required: false });
        if (patch.title !== undefined) link.title = text(patch.title, '工作链路标题', MAX_TITLE);
        link.finishedAt = at;
        link.updatedAt = at;
        return { ...link };
    });
}

/** 本轮暂停（不是终态）：进程退出、审批等待、预算暂停都走它，恢复时续用同一条链路。 */
export async function pauseWorkLink(ref, { reason = '', expectedEngineeringRunId = '', home, at = Date.now() } = {}) {
    const expected = expectedEngineeringRunId || (ref && typeof ref === 'object' ? ref.engineeringRunId || '' : '');
    return mutate(home, store => {
        const link = locateLink(store, ref);
        if (!link) {
            const error = new Error('工作链路不存在或已被删除');
            error.code = 'WORKLINK_NOT_FOUND';
            throw error;
        }
        enforceWriteOwnership(store, link, expected);
        if (TERMINAL_WORKLINK_STATUSES.includes(link.status)) return { ...link, unchanged: true };
        link.status = 'paused';
        link.finishedAt = null;
        link.updatedAt = at;
        if (reason) link.summary = text(reason, 'summary', MAX_SUMMARY);
        return { ...link };
    });
}

/** 恢复：暂停的链路原地续跑；已结束的链路新开一次尝试并用 parentLinkId 串起历史。 */
export async function resumeWorkLink(ref, { home, at = Date.now() } = {}) {
    const current = resolveWorkLink(ref, { home });
    if (!current) {
        const error = new Error('工作链路不存在或已被删除');
        error.code = 'WORKLINK_NOT_FOUND';
        throw error;
    }
    if (!TERMINAL_WORKLINK_STATUSES.includes(current.status)) {
        return mutate(home, store => {
            const link = store.links.find(item => item.workLinkId === current.workLinkId);
            if (!link) throw Object.assign(new Error('工作链路不存在或已被删除'), { code: 'WORKLINK_NOT_FOUND' });
            const owner = resolveTaskOwnerQuiet(store, link.taskId, link.stepId);
            if (owner && owner.engineeringRunId !== link.engineeringRunId) {
                link.engineeringRunId = owner.engineeringRunId;
            }
            link.status = 'running';
            link.finishedAt = null;
            link.updatedAt = at;
            return { link: { ...link }, resumed: true, created: false };
        });
    }
    return openWorkLink({ ...current, parentLinkId: current.workLinkId, status: undefined }, { home, at });
}

/** 结束工程运行：把还在活动的工作链路收敛到对应终态，避免留下永远 running 的孤儿。 */
export async function finishEngineeringRun(engineeringRunId, { status = 'done', summary = '', home, at = Date.now() } = {}) {
    const runId = id(engineeringRunId, 'engineeringRunId');
    if (!TERMINAL_RUN_STATUSES.has(status)) throw new Error(`工程运行终态无效：${String(status)}`);
    const linkStatus = status === 'cancelled' ? 'cancelled' : status === 'failed' ? 'failed' : 'done';
    return mutate(home, store => {
        let run = findRun(store, runId);
        if (!run) {
            run = { engineeringRunId: runId, title: '', workflowId: '', status: 'running', tasks: [], startedAt: at, updatedAt: at, finishedAt: null };
            store.engineeringRuns.push(run);
        }
        run.status = status;
        run.finishedAt = at;
        run.updatedAt = at;
        let settled = 0;
        for (const link of store.links) {
            const effectiveOwner = resolveTaskOwnerQuiet(store, link.taskId, link.stepId)?.engineeringRunId ?? link.engineeringRunId;
            if (effectiveOwner !== runId) continue;
            link.engineeringRunId = runId;
            if (TERMINAL_WORKLINK_STATUSES.includes(link.status) && link.status !== 'orphaned') continue;
            link.status = linkStatus;
            link.finishedAt = at;
            link.updatedAt = at;
            if (summary) link.summary = text(summary, 'summary', MAX_SUMMARY);
            settled++;
        }
        return { engineeringRunId: runId, status, settled };
    });
}

/** 回执 / 报告摘要：不泄漏内部存储结构，只给界面和 handoff 需要的字段。 */
export function workLinkReceipt(link) {
    if (!link) return null;
    return {
        workLinkId: link.workLinkId,
        engineeringRunId: link.engineeringRunId,
        taskId: link.taskId,
        stepId: link.stepId,
        title: link.title,
        status: link.status,
        reportTemplateId: link.reportTemplateId,
        parentLinkId: link.parentLinkId,
        startedAt: link.startedAt,
        updatedAt: link.updatedAt,
        finishedAt: link.finishedAt,
        summary: link.summary,
    };
}

export function workLinkSummary(links = []) {
    const counts = Object.fromEntries(WORKLINK_STATUSES.map(status => [status, 0]));
    for (const link of links) if (counts[link.status] !== undefined) counts[link.status]++;
    return { total: links.length, counts, active: counts.running + counts.paused, finished: counts.done, failed: counts.failed + counts.cancelled };
}

/** 测试与重置入口：只删本模块的存储与锁，不碰 sentinel 目录里的其他文件。 */
export async function resetWorkLinkStore(home) {
    const release = await acquireLock(home);
    try {
        fs.rmSync(workLinksFile(home), { force: true });
    }
    finally {
        release();
    }
}
