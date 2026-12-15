// 会话持久化：~/.solo/sessions/<id>.json，支持 solo -c 继续 / /resume 恢复。
import fs from 'node:fs';
import path from 'node:path';
import { bindInferredDomain, inferredDomainLock, validInferredDomain } from './tool-domains.js';
import { PATHS } from './config.js';
import { renameAsyncRetry, renameSyncRetry } from './fsretry.js';
import { redactSecrets } from './redact.js';
import { runActivity } from '../desktop/renderer/src/inbox-model.js';
export function newSessionId() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${Math.random().toString(36).slice(2, 6)}`;
}
export function titleOf(messages) {
    for (const m of messages) {
        if (m.role !== 'user' || m.kind)
            continue;
        if (m.meta?.step)
            return titleText(`${m.meta.step.workflow}：${m.meta.step.display}`);
        if (m.meta?.display)
            return titleText(m.meta.display);
        // 跳过系统附带的说明（以 [ 开头）和工具结果
        const t = m.content.find(b => b.type === 'text' && !b.text.startsWith('['));
        if (t?.text)
            return titleText(t.text);
    }
    return '(空会话)';
}
/**
 * 2.6.77：会话标题不露出密钥。以前直接取第一条消息的前 60 字——第一行贴比赛平台令牌的会话（实际使用记录：
 * 令牌 + MCP 配置 JSON + 「冲前十」），侧栏、窗口标题、会话索引里显示的就是那串令牌。
 * 现在先按 redact.js 的规则打码，跳过开头只有令牌 / JSON 结构的行，剩下像令牌的单独长串也打码。
 * 普通消息（第一行就是正文、没有长串）结果和以前一样。
 */
const TITLE_SCAN = 4000;
const SECRET_MARK = '‹密钥›';
const LONE_TOKEN = /^[A-Za-z0-9_\-+/=.:]{24,}$/;
const BARE_TOKEN = /(?<![\w\-+/=.:\\])[A-Za-z0-9][A-Za-z0-9_\-]{23,}(?![\w\-+/=.:\\])/g;
const SECRET_PARAM = /([?&;](?:[A-Za-z0-9_.-]*(?:token|key|secret|passw(?:or)?d|pwd|auth|sig(?:nature)?)[A-Za-z0-9_.-]*)=)([^&#\s]{6,})/gi;
/** 像随机串的长词：字母数字都有、用到的字符够多（长英文标识符、日期编号不算） */
const tokenLike = (w) => /\d/.test(w) && /[A-Za-z]/.test(w) && new Set(w.toLowerCase()).size >= 10;
const titleNoise = (line) => {
    const s = line.trim();
    return !s || s === SECRET_MARK || /^[[\]{}(),:;"'`]+$/.test(s) || /^"[^"\n]*"\s*:/.test(s) || (LONE_TOKEN.test(s) && tokenLike(s));
};
export function titleText(raw) {
    const masked = redactSecrets(String(raw ?? '').slice(0, TITLE_SCAN)).text
        .replace(/‹redacted[^›]*›/g, SECRET_MARK)
        .replace(SECRET_PARAM, (_m, head) => head + SECRET_MARK);
    const lines = masked.split(/\r?\n/);
    const start = lines.findIndex(l => !titleNoise(l));
    const body = (start < 0 ? lines : lines.slice(start)).join(' ')
        .replace(BARE_TOKEN, w => tokenLike(w) ? SECRET_MARK : w)
        .replace(/\s+/g, ' ').trim();
    return body.slice(0, 60);
}
function isWorkflowRun(run) {
    if (!run || typeof run !== 'object' || Array.isArray(run))
        return false;
    const wf = run.workflow;
    return !!wf && typeof wf === 'object' && !Array.isArray(wf)
        && typeof wf.id === 'string' && !!wf.id.trim()
        && typeof wf.name === 'string' && !!wf.name.trim()
        && Array.isArray(wf.steps) && wf.steps.length > 0
        && Array.from(wf.steps).every(step => step && typeof step === 'object' && !Array.isArray(step)
            && typeof step.id === 'string' && !!step.id.trim()
            && ['agent', 'parallel', 'command', 'approval', 'review', 'route'].includes(step.kind))
        && Number.isInteger(run.index) && run.index >= 0 && run.index <= wf.steps.length
        && Array.isArray(run.statuses) && run.statuses.length === wf.steps.length
        && Array.from(run.statuses).every(status => typeof status === 'string' && !!status.trim());
}
const writeEpochs = new Map();
const asyncWriteChains = new Map();
function prepareSessionOut(s) {
    // Command/approval-first workflows have useful recovery state before any chat.
    const workflowOnly = !s.messages.length && isWorkflowRun(s.workflow);
    // Rewound explorations retain their invalidation ledger even without messages.
    const explorationOnly = !s.messages.length && s.fgs?.schemaVersion === 1 && s.fgs.sessionId === s.id && Array.isArray(s.fgs.events);
    const domain = inferredDomainLock(s.messages)?.value ?? s.inferredDomain;
    if (!s.messages.length && !workflowOnly && !explorationOnly && !validInferredDomain(domain))
        return null;
    let title = s.customTitle;
    if (!title) {
        const archTitle = s.archived?.length ? titleOf(s.archived) : '(空会话)';
        title = archTitle !== '(空会话)' ? archTitle : titleOf(s.messages);
        if (workflowOnly && title === '(空会话)')
            title = titleText(String(s.workflow.workflow.name || '工作流'));
        if (explorationOnly && title === '(空会话)')
            title = String(s.fgs.seed?.goal ?? '探索').slice(0, 60);
    }
    const out = { ...s, updated: Date.now(), title };
    if (validInferredDomain(domain))
        out.inferredDomain = domain;
    else
        delete out.inferredDomain;
    return out;
}
export function saveSession(s) {
    const out = prepareSessionOut(s);
    if (!out)
        return;
    writeEpochs.set(s.id, (writeEpochs.get(s.id) ?? 0) + 1);
    fs.mkdirSync(PATHS.sessions, { recursive: true });
    const file = path.join(PATHS.sessions, `${s.id}.json`);
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(out));
    // 目标正被别的进程读（命令行版 solo、索引、杀软…）时 Windows 的 rename 覆盖会瞬时报 EPERM：重试，别丢这次保存
    renameSyncRetry(tmp, file);
    // 刚写的文件不用再读回来解析：直接更新列表缓存
    try {
        const st = fs.statSync(file);
        metaCache.set(`${s.id}.json`, indexEntry(out, st));
        if (indexLoaded)
            persistIndexSoon();
    }
    catch { }
}
/**
 * 0.99.28：非阻塞异步存盘（供运行中 20 秒一次的 checkpointSave 使用）。
 * 1) JSON 序列化后用 fs.promises.writeFile + renameAsyncRetry 落盘，彻底消除 15~20MB 会话同步写盘 + Atomics.wait 卡死主进程；
 * 2) 按会话 ID 串行排队，且带 epoch 栅栏——若有更新的同步 saveSession 已落盘，过期的异步写入自动放弃并删掉临时文件，绝不覆盖新状态。
 */
export function saveSessionAsync(s) {
    const out = prepareSessionOut(s);
    if (!out)
        return Promise.resolve();
    const epoch = (writeEpochs.get(s.id) ?? 0) + 1;
    writeEpochs.set(s.id, epoch);
    const json = JSON.stringify(out);
    const file = path.join(PATHS.sessions, `${s.id}.json`);
    const tmp = `${file}.${epoch}.tmp`;
    const prev = asyncWriteChains.get(s.id) ?? Promise.resolve();
    const next = prev.catch(() => { }).then(async () => {
        if (writeEpochs.get(s.id) !== epoch)
            return;
        await fs.promises.mkdir(PATHS.sessions, { recursive: true });
        await fs.promises.writeFile(tmp, json);
        if (writeEpochs.get(s.id) !== epoch) {
            await fs.promises.rm(tmp, { force: true }).catch(() => { });
            return;
        }
        await renameAsyncRetry(tmp, file);
        try {
            const st = await fs.promises.stat(file);
            metaCache.set(`${s.id}.json`, indexEntry(out, st));
            if (indexLoaded)
                persistIndexSoon();
        }
        catch { }
    }).catch(async (err) => {
        await fs.promises.rm(tmp, { force: true }).catch(() => { });
        throw err;
    });
    const tracked = next.finally(() => {
        if (asyncWriteChains.get(s.id) === tracked)
            asyncWriteChains.delete(s.id);
    });
    asyncWriteChains.set(s.id, tracked);
    return tracked;
}
/**
 * 2.6.6（参考 Claude Code 2.1.330“末条消息时间戳缺失 / 无效时恢复会话打开是空的”）：时间统一成毫秒数字。
 * 数字原样；纯数字字符串、ISO 日期字符串解析；其他（null、"abc"、NaN、负数）用 fallback。
 * 以前会话文件里的 updated 是字符串或缺失时，侧栏出“NaN 年 NaN 月”“NaNmo”，排序也乱（今天的会话排到最底下）。
 */
export function toMs(v, fallback) {
    if (typeof v === 'number')
        return Number.isFinite(v) && v > 0 ? v : fallback;
    if (typeof v === 'string' && v.trim()) {
        const t = v.trim();
        const n = /^\d{10,16}$/.test(t) ? Number(t) : Date.parse(t);
        if (Number.isFinite(n) && n > 0)
            return n;
    }
    return fallback;
}
/** 读进来的会话：会话级 updated / created 规整成数字（坏了用文件修改时间），消息上的坏时间戳去掉（UI 对缺失本来就有处理） */
export function normalizeSessionTimes(s, fileMtimeMs = Date.now()) {
    if (!s || typeof s !== 'object')
        return s;
    s.updated = toMs(s.updated, Math.round(fileMtimeMs));
    s.created = toMs(s.created, s.updated);
    if (Array.isArray(s.messages))
        for (const m of s.messages) {
            if (!m || typeof m !== 'object' || m.ts === undefined)
                continue;
            const t = toMs(m.ts, undefined);
            if (t === undefined)
                delete m.ts;
            else
                m.ts = t;
        }
    return s;
}
export function loadSession(id) {
    const file = path.join(PATHS.sessions, `${id}.json`);
    try {
        const s = JSON.parse(fs.readFileSync(file, 'utf8'));
        let mtime;
        try {
            mtime = fs.statSync(file).mtimeMs;
        }
        catch { }
        if (s && typeof s === 'object') {
            if (validInferredDomain(s.inferredDomain))
                bindInferredDomain(s.messages, s.inferredDomain, true);
            else
                delete s.inferredDomain;
        }
        return normalizeSessionTimes(s, mtime);
    }
    catch {
        return null;
    }
}
/**
 * 0.99.10：打开一条存盘会话时，先 peek（秒开显示），紧接着 load（建运行时）——同一个文件读两遍、解析两遍。
 * 实测 57MB 的会话每次读 + 解析约 246ms，而且主进程卡住期间别的会话的流式输出也停。
 * 现在 peek 读过的结果交接给紧随其后的 load：只用一次、30 秒内、文件修改时间和大小都没变才用，否则照常重读。
 * peek 的结果在 load 之前已经通过 IPC 发出（序列化完了），所以把同一个对象交给 load 不会互相影响。
 */
const handoff = new Map();
const HANDOFF_MS = 30_000;
function stampOf(id) {
    try {
        const st = fs.statSync(path.join(PATHS.sessions, `${id}.json`));
        return `${st.mtimeMs}:${st.size}`;
    }
    catch {
        return null;
    }
}
/** 给 peek 用：照常读，同时留一份给紧接着的 takeSession（只留最近一条，免得大会话占内存） */
export function loadSessionForPeek(id) {
    const stamp = stampOf(id);
    const data = loadSession(id);
    handoff.clear();
    if (data && stamp)
        handoff.set(id, { stamp, data, at: Date.now() });
    return data;
}
/** 给 load 用：peek 刚读过且文件没变就直接拿，否则重读 */
export function takeSession(id) {
    const h = handoff.get(id);
    handoff.delete(id);
    if (h && Date.now() - h.at < HANDOFF_MS && h.stamp === stampOf(id))
        return h.data;
    return loadSession(id);
}
/** 同一个项目：同一台机器上的同一个目录 */
export function sameProject(a, b) {
    if ((a.host ?? '') !== (b.host ?? ''))
        return false;
    if (a.host)
        return a.cwd === b.cwd;
    const left = path.resolve(a.cwd);
    const right = path.resolve(b.cwd);
    // Match normal Windows filesystem semantics; remote paths remain exact.
    return process.platform === 'win32'
        ? left.toLowerCase() === right.toLowerCase()
        : left === right;
}
/** 2.6.77：旧版本存下的标题可能就是第一行的令牌——按新规则从消息重算；你自己改的标题不动 */
function savedTitle(s) {
    if (s.customTitle || typeof s.title !== 'string' || titleText(s.title) === s.title)
        return s.title;
    try {
        const fresh = titleOf([...(s.archived ?? []), ...(s.messages ?? [])]);
        if (fresh && fresh !== '(空会话)')
            return fresh;
    }
    catch { }
    return titleText(s.title);
}
function metaOf(s, mtimeMs) {
    const run = s.workflow;
    return {
        id: s.id, title: savedTitle(s), updated: toMs(s.updated, Math.round(mtimeMs ?? Date.now())), cwd: s.cwd, host: s.host, turns: s.messages.filter(m => m.role === 'user').length, archivedAt: s.archivedAt, taskId: s.taskId,
        pinned: s.pinned, workflow: run?.workflow?.name ? titleText(String(run.workflow.name)) : undefined,
        ...(run?.workflow ? { activity: runActivity({ id: run.workflow.id, steps: run.workflow.steps,
            result: run.result, index: run.index }) } : {}),
    };
}
function indexEntry(session, { mtimeMs, size }) {
    const info = detectSessionInterruption(session);
    return { mtimeMs, size, meta: metaOf(session, mtimeMs), recovery: info.interrupted ? info : null };
}
/**
 * 会话列表的缓存：文件名 → 修改时间、大小、摘要。文件没变就不再读取和解析（会话文件可能有好几 MB）。
 * 缓存也存在 ~/.solo/sessions-index.json，启动时不用把所有会话文件重新解析一遍。
 */
const metaCache = new Map();
const INDEX_FILE = () => path.join(PATHS.home, 'sessions-index.json');
let indexLoaded = false;
let indexTimer;
function loadIndex() {
    if (indexLoaded)
        return;
    indexLoaded = true;
    let cleaned = false;
    try {
        const saved = JSON.parse(fs.readFileSync(INDEX_FILE(), 'utf8'));
        for (const [f, c] of Object.entries(saved))
            if (!metaCache.has(f) && c?.meta?.id) {
                // 2.6.6：旧版本存下的索引里 updated 可能是字符串 / 缺失，载入时规整
                c.meta.updated = toMs(c.meta.updated, Math.round(c.mtimeMs ?? Date.now()));
                // 2.6.77：旧索引里缓存的标题可能是令牌（文件没变就不会重读）：丢掉这条缓存，下次列会话时重读一次、按新规则重算
                if (typeof c.meta.title === 'string' && titleText(c.meta.title) !== c.meta.title) {
                    cleaned = true;
                    continue;
                }
                metaCache.set(f, c);
            }
    }
    catch { }
    if (cleaned)
        persistIndexSoon();
}
/** 缓存有变化：2 秒后写回索引文件（合并多次变化） */
function persistIndexSoon() {
    if (indexTimer)
        return;
    indexTimer = setTimeout(() => {
        indexTimer = undefined;
        try {
            const tmp = `${INDEX_FILE()}.tmp`;
            fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(metaCache)));
            renameSyncRetry(tmp, INDEX_FILE());
        }
        catch { }
    }, 2000);
    indexTimer.unref?.();
}
export function listSessions(cwd, limit = 20, host, includeIds = []) {
    let files = [];
    try {
        files = fs.readdirSync(PATHS.sessions).filter(f => f.endsWith('.json'));
    }
    catch {
        return [];
    }
    loadIndex();
    // 文件名以时间开头，倒序后只看最近的一批
    files.sort().reverse();
    const present = new Set(files);
    let changed = false;
    for (const f of metaCache.keys()) {
        if (!present.has(f)) {
            metaCache.delete(f);
            changed = true;
        }
    }
    // At most 64 held queues plus 64 marked sessions can predate the normal
    // window. Only add existing directory entries, never resolve caller paths.
    const candidates = new Set(files.slice(0, 300));
    if (Array.isArray(includeIds)) {
        for (const id of includeIds.slice(0, 128)) {
            if (typeof id !== 'string' || id.length > 96) continue;
            const name = id + '.json';
            if (present.has(name)) candidates.add(name);
        }
    }
    const out = [];
    for (const f of candidates) {
        const file = path.join(PATHS.sessions, f);
        let c = metaCache.get(f);
        try {
            const st = fs.statSync(file);
            if (!c || c.mtimeMs !== st.mtimeMs || c.size !== st.size || (c.meta.workflow && !c.meta.activity)) {
                c = indexEntry(JSON.parse(fs.readFileSync(file, 'utf8')), st);
                metaCache.set(f, c);
                changed = true;
            }
        }
        catch {
            continue;
        }
        if (cwd && !sameProject(c.meta, { cwd, host }))
            continue;
        out.push({ ...c.meta });
    }
    if (changed)
        persistIndexSoon();
    return out.sort((a, b) => (toMs(b.updated, 0) - toMs(a.updated, 0))).slice(0, limit);
}
/**
 * 2.6.79（对齐 dsh-v0.2.3-alpha.4 会话续跑发现能力）：
 * 确定性判断一条已保存会话是否处于“上次运行被中断 / 等待工具完成 / 持续目标仍未收尾”的可续跑状态。
 * 绝不自动发请求，只返回结构化诊断供界面或启动恢复提示用户显式确认继续。
 */
export function detectSessionInterruption(session) {
    if (!session || typeof session !== 'object' || session.archivedAt)
        return { interrupted: false, reason: '', pendingTools: 0, resumableSubagents: 0, awaitingSubagents: 0 };
    const msgs = Array.isArray(session.messages) ? session.messages : [];
    const last = msgs.length ? msgs[msgs.length - 1] : null;
    const content = Array.isArray(last?.content) ? last.content : [];
    // 2.7.1：同时读取实际持久化的 subArtifacts 与兼容字段 subagents（按 id 去重），并识别 v2.7.0 awaiting_user 待细化子 Agent
    const subById = new Map();
    for (const src of [session.subagents, session.subArtifacts]) {
        if (!Array.isArray(src))
            continue;
        for (const sa of src) {
            if (!sa || typeof sa !== 'object')
                continue;
            const k = sa.id || sa.callId || `idx_${subById.size}`;
            subById.set(k, sa);
        }
    }
    let resumableSubagents = 0;
    let awaitingSubagents = 0;
    for (const sa of subById.values()) {
        if (sa.status === 'stopped' || sa.status === 'running' || sa.status === 'timeout')
            resumableSubagents++;
        else if (sa.status === 'awaiting_user')
            awaitingSubagents++;
    }

    if (last?.role === 'assistant') {
        const pendingTools = content.filter(b => b?.type === 'tool_use').length;
        if (pendingTools > 0)
            return { interrupted: true, reason: 'pending_tool_use', pendingTools, resumableSubagents, awaitingSubagents };
    }
    if (last?.role === 'user') {
        if (last.kind === 'interrupt')
            return { interrupted: true, reason: 'interrupted_turn', pendingTools: 0, resumableSubagents, awaitingSubagents };
        const interruptedResults = content.filter(b => b?.type === 'tool_result'
            && typeof b.content === 'string'
            && /^Interrupted by user\./i.test(b.content.trim()));
        if (interruptedResults.length > 0)
            return { interrupted: true, reason: 'user_interrupted_tool', pendingTools: 0, resumableSubagents, awaitingSubagents };
        const texts = content.filter(b => b?.type === 'text').map(b => String(b.text || '').trim());
        if (texts.some(t => /^\[Interrupted\b|^\[The previous turn was interrupted|^\[Request interrupted by user\]/i.test(t)))
            return { interrupted: true, reason: 'interrupted_turn', pendingTools: 0, resumableSubagents, awaitingSubagents };
    }
    if (session.lastOutcome?.status === 'aborted' || session.interrupted === true)
        return { interrupted: true, reason: 'aborted_outcome', pendingTools: 0, resumableSubagents, awaitingSubagents };
    if (session.goal?.status === 'active')
        return { interrupted: true, reason: 'active_goal', pendingTools: 0, resumableSubagents, awaitingSubagents };
    if (awaitingSubagents > 0)
        return { interrupted: true, reason: 'awaiting_subagent_refine', pendingTools: 0, resumableSubagents, awaitingSubagents };
    return { interrupted: false, reason: '', pendingTools: 0, resumableSubagents, awaitingSubagents };
}
/** Read the same small, typed summary as the index writer. On older indexes,
 * migrate only eligible recent entries and leave the peek handoff untouched. */
export function listInterruptedSessions({ now = Date.now(), limit = 10, maxAgeMs = 48 * 3600_000,
    eligible = () => true } = {}) {
    const rows = [];
    if (limit <= 0) return rows;
    for (const meta of listSessions(undefined, 32)) {
        if (!meta.id || meta.archivedAt || (maxAgeMs > 0 && now - meta.updated > maxAgeMs) || !eligible(meta)) continue;
        const entry = metaCache.get(`${meta.id}.json`);
        if (!entry || entry.meta.id !== meta.id) continue;
        if (entry.recovery === undefined) {
            const doc = loadSession(meta.id);
            if (!doc || doc.id !== meta.id) continue;
            const info = detectSessionInterruption(doc);
            entry.recovery = info.interrupted ? info : null;
            persistIndexSoon();
        }
        if (!entry.recovery?.interrupted) continue;
        rows.push(recoveryRow(meta, meta.updated, entry.recovery));
        if (rows.length >= limit) break;
    }
    return rows;
}
function recoveryRow(s, updated, info) {
    return {
        id: s.id, title: savedTitle(s), cwd: s.cwd, ...(s.host ? { host: s.host } : {}), updated,
        reason: info.reason, pendingTools: info.pendingTools,
        resumableSubagents: info.resumableSubagents, awaitingSubagents: info.awaitingSubagents,
    };
}
/** 从一组会话对象中筛选近期被中断、值得提示用户确认续跑的会话（按更新时间倒序） */
export function findInterruptedSessions(sessions, { now = Date.now(), maxAgeMs = 48 * 3600_000, limit = 10 } = {}) {
    const out = [];
    for (const s of Array.isArray(sessions) ? sessions : []) {
        if (!s || s.archivedAt)
            continue;
        const updated = toMs(s.updated, 0);
        if (maxAgeMs > 0 && updated > 0 && (now - updated) > maxAgeMs)
            continue;
        const info = detectSessionInterruption(s);
        if (!info.interrupted)
            continue;
        out.push(recoveryRow(s, updated, info));
    }
    return out.sort((a, b) => b.updated - a.updated).slice(0, limit);
}
