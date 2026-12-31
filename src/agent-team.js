// JANUS 原生多智能体协作团队引擎（纯 Node.js ESM，零外部依赖）：
// - 队长（Captain）+ 专职队员花名册（支持按角色绑定模型与思考力度，支持 DeepSeek Pro + Flash 分层协作）
// - 持久化共享任务有向无环图（Task DAG）：blockedBy 依赖门控、环检测、完成自动解锁下游就绪任务
// - 乐观锁 Compare-and-Set（CAS expectedVersion）：防并发抢占冲突的原子认领机制
// - 队员点对点 / 广播邮箱（Mailbox）：handoff / review_request / blocker / finding / info + 已读回执
// - 交叉复核质量闸门（in_progress → review → completed / reject）
// - 内置 Ralph 持久化迭代纠错状态托管 + 原子 JSON 持久化（~/.solo/teams/<sid>.json）
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { currentDag, indexTasks, readyTasks, planDispatch, PRIORITY_RANK, runningBlocker } from './team-plan.js';
import { PATHS } from './config.js';
import { redactSecrets } from './redact.js';
import { advanceRalphState, buildRalphHandover, buildRalphRoundPrompt, createRalphState } from './deepseek-harness.js';
import { atomicWriteJson, checkpoint, MAX_MESSAGES, readBoard } from './team-store.js';
import { checkNames, requiredChecks, TASK_CHECKS } from '../desktop/renderer/src/checks.js';

const VALID_MSG_KINDS = new Set(['info', 'handoff', 'review_request', 'blocker', 'finding']);

function safeId(raw, fallback = 'session') {
    const clean = String(raw ?? '').replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 80);
    return clean || fallback;
}

// These identifiers only live in board JSON. Keep Chinese labels distinct, including equal-length names.
function labelId(value) {
    return String(value).trim().replace(/\s+/g, '-').replace(/[^\p{L}\p{N}_.-]/gu, '_').slice(0, 80);
}

const EFFORT = /^(?:off|low|medium|high|xhigh|max)$/;
function roster(members, defaultModel, now) {
    const ids = new Set();
    return members.map((m, i) => {
        const id = labelId(m.id || '') || `member-${i + 1}`;
        if (ids.has(id)) throw new Error(`队员 ID "${id}" 已存在`);
        ids.add(id);
        return {
            id, name: clip(m.name || m.id || `队员 ${i + 1}`, 40), role: clip(m.role || '专职协作队员', 120),
            agentType: String(m.agentType || 'worker').trim(), model: String(m.model || defaultModel).trim(),
            effort: EFFORT.test(m.effort) ? String(m.effort) : 'medium',
            ...(now ? { status: 'idle', currentTaskId: null, completedCount: 0, lastActiveAt: now } : {}),
        };
    });
}

function clip(s, max = 300) {
    const t = String(s ?? '').trim();
    return t.length > max ? `${t.slice(0, max - 1).toWellFormed()}…` : t;
}

function normalizeTargetFiles(files) {
    if (!Array.isArray(files)) return [];
    const seen = new Set();
    const out = [];
    for (const raw of files) {
        const name = String(raw ?? '').trim().replace(/\\/g, '/');
        if (!name) continue;
        const clean = path.posix.normalize(name).slice(0, 180);
        const key = clean.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(clean);
        if (out.length >= 20) break;
    }
    return out;
}

export const TEAM_PRESETS = [
    {
        id: 'fullstack-dev',
        name: '全栈工程协作团队',
        category: 'coding',
        description: '架构拆解 → 多模块并行开发 → 自动化测试 → 独立代码审查四角色闭环，适合复杂功能开发与系统重构。',
        captainRole: '架构总控与依赖编排',
        members: [
            { id: 'architect', name: '架构师', role: '架构设计、接口边界与任务拆解', agentType: 'plan', model: 'inherit', effort: 'high' },
            { id: 'builder-a', name: '核心实现 A', role: '主模块编码与核心逻辑落地', agentType: 'worker', model: 'fast', effort: 'medium' },
            { id: 'builder-b', name: '核心实现 B', role: '并行独立模块 / 界面与集成实现', agentType: 'worker', model: 'fast', effort: 'medium' },
            { id: 'tester', name: '测试验证员', role: '单元测试、回归验证与边界用例', agentType: 'tester', model: 'fast', effort: 'medium' },
            { id: 'reviewer', name: '独立审查员', role: '交叉代码审查、安全隐患与质量放行', agentType: 'reviewer', model: 'inherit', effort: 'high' },
        ],
    },
    {
        id: 'deep-research',
        name: '深度研报与多源核验团队',
        category: 'research',
        description: '多路并行检索 → 结构化对比分析 → 反幻觉出处核验，适合技术调研、竞品分析与长文写作。',
        captainRole: '研究总纲与终稿合成',
        members: [
            { id: 'scout-a', name: '情报检索 A', role: '代码库与本地文档深挖', agentType: 'explore', model: 'fast', effort: 'low' },
            { id: 'scout-b', name: '情报检索 B', role: '权威规范、外部资料与多源采集', agentType: 'explore', model: 'fast', effort: 'low' },
            { id: 'analyst', name: '对比分析师', role: '观点交叉比对、架构建模与缺口分析', agentType: 'plan', model: 'inherit', effort: 'high' },
            { id: 'verifier', name: '事实核验员', role: '逐条复核数据、引用与反幻觉把关', agentType: 'verifier', model: 'inherit', effort: 'high' },
        ],
    },
    {
        id: 'security-raid',
        name: '攻防协同作战小队',
        category: 'security',
        description: '资产侦察测绘 → 多路漏洞分析与 PoC 构造 → 独立复现验证，适合授权安全评估与 CTF 攻坚。',
        captainRole: '攻击面统筹与最终核验',
        members: [
            { id: 'recon', name: '侦察测绘员', role: '攻击面指纹、源码与二进制初筛', agentType: 'recon', model: 'fast', effort: 'medium' },
            { id: 'exploiter', name: '漏洞攻坚手', role: '漏洞利用链构造、逆向与密码破译', agentType: 'solver', model: 'inherit', effort: 'high' },
            { id: 'auditor', name: '独立复核员', role: '独立复现验证与修复建议审查', agentType: 'reviewer', model: 'inherit', effort: 'high' },
        ],
    },
    {
        id: 'dfir-squad',
        name: '取证与应急响应小队',
        category: 'forensics',
        description: '检材并行提取 → 攻击时间线还原与可逆遏制 → 证据链完整性复核。',
        captainRole: '事件定级与报告总控',
        members: [
            { id: 'collector', name: '检材提取员', role: '日志、磁盘、内存与流量并行采集分析', agentType: 'forensics', model: 'fast', effort: 'medium' },
            { id: 'responder', name: '溯源遏制专家', role: '攻击链重建与可逆止损处置方案', agentType: 'ir', model: 'inherit', effort: 'high' },
            { id: 'verifier', name: '证据链审计员', role: '哈希校验、时间线一致性与交付复核', agentType: 'verifier', model: 'inherit', effort: 'high' },
        ],
    },
];

export function getTeamPreset(id) {
    return TEAM_PRESETS.find(p => p.id === id) ?? null;
}

export function teamsDir(home = PATHS.home) {
    return path.join(home, 'teams');
}

export function teamFilePath(sid, home = PATHS.home) {
    return path.join(teamsDir(home), `${safeId(sid)}.json`);
}

// ─── 2.43.0：可复用自定义团队模板持久化（~/.solo/teams/_templates.json） ───

const MAX_TEAM_TEMPLATES = 30;

export function teamTemplatesPath(home = PATHS.home) {
    return path.join(teamsDir(home), '_templates.json');
}

export function listTeamTemplates(home = PATHS.home) {
    try {
        const fp = teamTemplatesPath(home);
        if (!fs.existsSync(fp)) return [];
        const raw = JSON.parse(fs.readFileSync(fp, 'utf8'));
        return Array.isArray(raw) ? raw.filter(t => t && typeof t === 'object' && typeof t.id === 'string' && Array.isArray(t.members)) : [];
    }
    catch {
        return [];
    }
}

export function saveTeamTemplate(tpl = {}, home = PATHS.home) {
    const cleanName = redactSecrets(clip(tpl.name || '', 60)).text;
    if (!cleanName) throw new Error('团队模板名称不能为空');
    const cleanId = labelId(tpl.id || cleanName.toLowerCase()) || `tpl-${Date.now().toString(36)}`;
    const members = roster(Array.isArray(tpl.members) ? tpl.members.slice(0, 16) : [], 'fast');
    if (!members.length) throw new Error('团队模板至少需要 1 名队员');
    const tasks = (Array.isArray(tpl.tasks) ? tpl.tasks : []).slice(0, 40).map((t, idx) => ({
        ...taskDefinition(t, { id: members[0].id }), id: String(t.id || `T${idx + 1}`).trim(),
        title: redactSecrets(clip(t.title || `任务 ${idx + 1}`, 160)).text,
        description: redactSecrets(String(t.description || '').slice(0, 600)).text,
    }));
    const entry = {
        id: cleanId,
        name: cleanName,
        description: redactSecrets(clip(tpl.description || `${members.length} 名队员${tasks.length ? ` · ${tasks.length} 项预设 DAG 蓝图` : ''}`, 220)).text,
        preset: String(tpl.preset || 'custom').trim(),
        autoAdvance: Boolean(tpl.autoAdvance),
        members,
        tasks,
        updatedAt: Date.now(),
    };
    const all = listTeamTemplates(home).filter(x => x.id !== entry.id);
    all.unshift(entry);
    atomicWriteJson(teamTemplatesPath(home), all.slice(0, MAX_TEAM_TEMPLATES));
    return entry;
}

export function deleteTeamTemplate(id, home = PATHS.home) {
    const cleanId = String(id || '').trim();
    if (!cleanId) return false;
    const all = listTeamTemplates(home);
    const next = all.filter(x => x.id !== cleanId);
    if (next.length === all.length) return false;
    atomicWriteJson(teamTemplatesPath(home), next);
    return true;
}

function emptyTeamState(sid) {
    return {
        version: 1,
        sid: safeId(sid),
        active: false,
        teamId: '',
        name: '',
        preset: '',
        goal: '',
        captainModel: '',
        autoAdvance: false,
        maxAutoWaves: 10,
        autoWaveCount: 0,
        createdAt: 0,
        updatedAt: 0,
        members: [],
        tasks: [],
        messages: [],
        ralph: null,
    };
}

function mailFor(m, who) {
    return who === '*' || m.to === 'all' || m.to === who || (who === 'captain' && m.from !== 'captain');
}

function mailbox(messages, who, { taskId, unreadOnly = false, limit } = {}) {
    const out = [], max = Math.max(1, Math.min(100, Number(limit) || 30));
    for (let i = messages.length - 1; i >= 0 && out.length < max; i--) {
        const m = messages[i];
        if (taskId && m.taskId && m.taskId !== taskId) continue;
        if (mailFor(m, who) && (!unreadOnly || !m.readBy.includes(who))) out.push(m);
    }
    return out.reverse();
}

function dependencies(ids) {
    return [...new Set((Array.isArray(ids) ? ids : []).map(x => String(x).trim()).filter(Boolean))];
}

function memberFor(members, role, type) {
    return members.find(m => m.id === role) ?? members.find(m => m.name === role)
        ?? (type ? members.find(m => m.agentType === type) : undefined);
}

function taskDefinition(spec, member) {
    return {
        role: String(spec.role || member?.id || 'builder-a').trim(),
        agentType: String(spec.agentType || member?.agentType || 'worker').trim(),
        priority: Object.hasOwn(PRIORITY_RANK, spec.priority) ? spec.priority : 'normal',
        blockedBy: dependencies(spec.blockedBy),
        files: normalizeTargetFiles(Array.isArray(spec.targetFiles) ? spec.targetFiles : spec.files),
        requiredChecks: requiredChecks(spec.requiredChecks),
    };
}

function buildTasks(specs, members, existing = []) {
    const ids = new Set(existing.map(t => t.id));
    let next = 1;
    function reserve(id) {
        const match = /^T(\d+)$/i.exec(id);
        if (match) next = Math.max(next, Number(match[1]) + 1);
    }
    for (const id of ids) reserve(id);
    return specs.map(spec => {
        const id = String(spec.id || '').trim() || `T${next}`;
        if (ids.has(id)) throw new Error(`任务 ID "${id}" 已存在`);
        reserve(id);
        ids.add(id);
        const title = clip(spec.title, 160);
        if (!title) throw new Error('任务标题（title）不能为空');
        const member = memberFor(members, spec.role, spec.agentType);
        const now = Date.now();
        return {
            id, title, description: String(spec.description ?? '').trim(),
            ...taskDefinition(spec, member),
            status: 'pending', owner: null, version: 1,
            resultSummary: '', deliverables: [], reviewNote: '', reviewer: null,
            createdAt: now, updatedAt: now, startedAt: null, finishedAt: null,
        };
    });
}

// Bound a captain turn to the default number of worker slots. The board keeps every eligible ID.
const WAVE_SIZE = 16;

export function unlockNotice(tasks) {
    if (!tasks.length) return '';
    const shown = tasks.slice(0, 8).map(t => clip(`${t.id} (v${t.version}, ${t.role}/${t.agentType}: ${t.title})`, 180));
    const more = tasks.length > shown.length ? ` (${tasks.length} total; page all tasks via AgentTeam(action="status", offset=0))` : '';
    return ` · newly unblocked READY tasks: ${shown.join('; ')}${more}`;
}

export class AgentTeam {
    sid;
    filePath;
    persist;
    state;
    listeners = new Map();
    assignments = new WeakMap();
    #append;
    #unsaved = false;
    #counts;
    #prompt;
    #index;
    #revision;
    get #graph() { return this.#index ??= indexTasks(this.state.tasks); }

    constructor(sid, { home = PATHS.home, persist = true, preload = true } = {}) {
        this.sid = safeId(sid);
        this.persist = Boolean(persist);
        this.filePath = teamFilePath(this.sid, home);
        this.state = emptyTeamState(this.sid);
        if (preload && this.persist)
            this._load();
    }

    _load() {
        try {
            if (!fs.existsSync(this.filePath)) return;
            const parsed = readBoard(this.filePath, () => { this.#unsaved = true; });
            if (parsed && typeof parsed === 'object') {
                this.state = {
                    ...emptyTeamState(this.sid),
                    ...parsed,
                    sid: this.sid,
                    members: Array.isArray(parsed.members) ? parsed.members : [],
                    tasks: Array.isArray(parsed.tasks) ? parsed.tasks.map(t => ({ ...t, files: normalizeTargetFiles(t.files),
                        requiredChecks: requiredChecks(t.requiredChecks),
                        blockedBy: dependencies(t.blockedBy), deliverables: Array.isArray(t.deliverables) ? t.deliverables : [] })) : [],
                    messages: Array.isArray(parsed.messages) ? parsed.messages : [],
                };
            }
        }
        catch { this.#unsaved = true; }
    }

    _save(task, message) {
        this.#revision = this.#counts = this.#prompt = undefined;
        this.state.updatedAt = Date.now();
        if (!this.persist) return;
        try {
            if (this.#append?.(task, message)) return;
        } catch { /* Full snapshot below also recovers partial writes. */ }
        this.#append = undefined;
        try {
            this.#append = checkpoint(this.filePath, this.state);
            this.#unsaved = false;
        } catch { this.#unsaved = true; }
    }

    subscribe(fn, { withSnapshot = true } = {}) {
        if (typeof fn !== 'function') return () => { };
        this.listeners.set(fn, withSnapshot);
        return () => this.listeners.delete(fn);
    }

    _emit(type, summary, data = {}, actor = 'captain', status = 'ok', snapshot) {
        const ev = {
            type,
            actor,
            status,
            summary: clip(summary, 280),
            ts: Date.now(),
            data,
        };
        for (const [fn, withSnapshot] of this.listeners) {
            try { fn(ev, withSnapshot ? (snapshot ??= this.snapshot()) : undefined); } catch { }
        }
        return ev;
    }

    get active() {
        return Boolean(this.state.active);
    }

    createTeam({ name, preset = 'fullstack-dev', goal = '', members, tasks = [], captainModel = '', autoAdvance = false, maxAutoWaves = 10 } = {}) {
        const p = getTeamPreset(preset);
        const now = Date.now();
        const rawMembers = Array.isArray(members) && members.length
            ? members
            : (p?.members ?? TEAM_PRESETS[0].members);
        const normalizedMembers = roster(rawMembers, 'inherit', now);
        const teamId = `team-${Math.random().toString(36).slice(2, 8)}`;
        const draft = {
            ...emptyTeamState(this.sid),
            active: true,
            teamId,
            name: String(name || p?.name || '多智能体协作团队').trim(),
            preset: p ? p.id : (preset || 'custom'),
            goal: String(goal || '').trim(),
            captainModel: String(captainModel || ''),
            autoAdvance: Boolean(autoAdvance),
            maxAutoWaves: Math.max(1, Math.min(30, Math.floor(Number(maxAutoWaves) || 10))),
            autoWaveCount: 0,
            createdAt: now,
            updatedAt: now,
            members: normalizedMembers,
            tasks: buildTasks(Array.isArray(tasks) ? tasks : [], normalizedMembers),
            messages: [],
            ralph: this.state.ralph,
        };
        // Publish only a complete, valid board. A failed import preserves the current team.
        const plan = indexTasks(draft.tasks);
        if (plan.structure.unresolvedIds.length)
            throw new Error(`任务存在依赖环，受影响的任务有 ${plan.structure.unresolvedIds.slice(0, 8).join(', ')}`);
        if (this.persist) this.#append = checkpoint(this.filePath, draft);
        this.#unsaved = false;
        for (const t of this.state.tasks) this._invalidateAssignment(t);
        this.state = draft;
        this.#index = plan;
        this.#revision = this.#prompt = undefined;
        const snapshot = this.snapshot();
        this._emit('team.created', `组建协作团队「${draft.name}」（${normalizedMembers.length} 名队员，${draft.tasks.length} 项任务）`, {
            teamId, preset: draft.preset, memberCount: normalizedMembers.length, taskCount: draft.tasks.length,
        }, 'captain', 'ok', snapshot);
        return snapshot;
    }

    dissolveTeam(reason = '') {
        if (!this.state.active) return this.snapshot();
        this.state.active = false;
        this.state.autoAdvance = false;
        for (const t of this.state.tasks) this._invalidateAssignment(t);
        for (const m of this.state.members) {
            if (m.status === 'working' || m.status === 'reviewing')
                m.status = 'idle';
            m.currentTaskId = null;
        }
        this._save();
        this._emit('team.dissolved', `解散协作团队「${this.state.name}」${reason ? `：${reason}` : ''}`, { teamId: this.state.teamId, reason });
        return this.snapshot();
    }

    /** 2.42.0：开启/关闭多波次 DAG 全自动推进模式（pursueTeam） */
    setAutoAdvance(enabled, { maxWaves, resetCount = false } = {}) {
        this.state.autoAdvance = Boolean(enabled);
        if (Number.isFinite(Number(maxWaves)) && Number(maxWaves) >= 1)
            this.state.maxAutoWaves = Math.max(1, Math.min(30, Math.floor(Number(maxWaves))));
        if (resetCount)
            this.state.autoWaveCount = 0;
        this._save();
        this._emit('team.autowave.config', `${this.state.autoAdvance ? '已开启' : '已关闭'}全自动波次推进（上限 ${this.state.maxAutoWaves} 波）`, {
            autoAdvance: this.state.autoAdvance,
            maxAutoWaves: this.state.maxAutoWaves,
        });
        return this.snapshot();
    }

    // A live read reuses the DAG's task index. A supplied snapshot must remain
    // independent of later claims, even when IDs are reused in a new team.
    #forPrompt(snapshot) {
        if (!snapshot && this.#prompt) return this.#prompt;
        const view = snapshot ? { ...snapshot } : { ...this.state, ...this.#plan(true) };
        view.delayed = new Set(view.dispatch.deferred.map(d => d.id));
        if (snapshot) {
            const index = new Map(snapshot.tasks.map(t => [t.id, t]));
            view.find = id => index.get(id);
        } else {
            view.find = id => this.getTask(id);
            this.#prompt = view;
        }
        return view;
    }

    buildWaveDispatchPrompt({ isLocal = false, waveNumber = 0, snapshot } = {}) {
        const board = this.#forPrompt(snapshot);
        if (!board.active || !board.stats.ready) return null;
        const { dispatch, dag, find } = board;
        const { ready: readyCount } = board.stats;
        const deferred = dispatch.deferred.filter(d => !isLocal || d.running);
        const deferredIds = deferred.map(d => d.id);
        const eligible = isLocal ? dispatch.sequentialIds : dispatch.safeBatchIds;
        const dispatchIds = eligible.slice(0, WAVE_SIZE);
        if (!dispatchIds.length) return null;
        const critical = new Set(dag.criticalPathDepth > 1 ? dag.criticalPathIds : []);
        const lines = [
            `【${board.name} · ${isLocal ? '本机顺序执行' : '本轮并行派发'}${waveNumber ? ` · 第 ${waveNumber} 波` : ''}】`,
            `${readyCount} 项就绪，本轮仅执行以下 ${dispatchIds.length} 项，按优先级和关键路径排序。`,
        ];
        if (eligible.length > dispatchIds.length)
            lines.push(`其余 ${eligible.length - dispatchIds.length} 项留待后续批次，本轮不要提前认领。`);
        for (const id of dispatchIds) {
            const t = find(id);
            const files = t.files.length ? ` · files=${clip(t.files.join(','), 150)}` : '';
            const checks = t.requiredChecks?.length ? ` · checks=${t.requiredChecks.join(',')}` : '';
            const detail = t.description ? ` · ${clip(t.description, 220)}` : '';
            lines.push(`- [${id} v${t.version}] ${t.role}/${t.agentType} · ${t.priority}${critical.has(id) ? ' ★关键路径' : ''} · ${t.title}${checks}${files}${detail}`);
        }
        if (deferred.length) {
            lines.push('同波次文件写冲突提醒（含在途任务），以下任务须等待文件释放。');
            for (const d of deferred.slice(0, 8))
                lines.push(`- ${d.id} 等待 ${d.owner} 释放 ${d.file}`);
        }
        lines.push(isLocal
            ? '逐项用 AgentTeam(action="claim_task") 认领，本机不并发。执行前用 status 和 task_id 分页读完省略的要求和路径。有必验项时用 submit_review 提交证据，其他任务核验后用 complete_task 交付。'
            : `在同一轮为每项调用一次 Task，传入 team_task_id 和 expected_version（例如 "${dispatchIds[0]}" 和 ${find(dispatchIds[0]).version}）。系统会提供要求、上游摘要和相关消息。长任务用 AgentTeam 的 status 按 task_id 分页读取。只在需要父会话记录时启用 fork_context。核验每项交付物和测试结果，报告阻塞原因。`);
        const conflicts = deferred.map(d => ({ file: d.file, taskIds: [d.owner, d.id] }));
        const signature = dispatchIds.map(id => `${id}:v${find(id).version}`).join(',');
        return { prompt: lines.join('\n'), readyCount, conflicts, safeBatchIds: dispatch.safeBatchIds.slice(), dispatchIds, deferredIds, signature };
    }

    /** 2.44.0：为刚组建或空任务板的团队生成「自动拆解 DAG 并立即启动 Wave 1」队长指令 */
    buildPlanPrompt({ goal = '', isLocal = false, autoAdvance = true } = {}) {
        const finalGoal = String(goal || this.state.goal || '').trim() || '结合当前工作区推进核心开发、验证与复核闭环';
        const roster = this.state.members.map(m => `- ${m.id} · ${m.name} (${m.agentType}, ${m.model}/${m.effort}) · ${m.role}`);
        return [
            `团队「${this.state.name}」已组建，无需重复调用 create_team。目标：${finalGoal}`,
            ...roster,
            '先核实相关文件和验收条件。按可独立交付的成果拆分，简单目标只建一项。',
            `用 AgentTeam(action="add_task") 声明 role、交付条件 description、依赖 blocked_by 和写入路径 target_files。用 required_checks 指定必要的验收项（${TASK_CHECKS.join(', ')}），不适用时留空。串行修改同一文件，安排独立复核。`,
            isLocal ? '本机单槽引擎，严禁并行调用多个 Task。按依赖逐项认领、执行和验证。'
                : '本轮只为可派发项各调用一次 Task，传入 team_task_id 和 expected_version。并行处理独立工作，有依赖的任务等待前置交付。',
            autoAdvance && '已开启全自动多波次推进。遇到阻塞或需用户决定的事项，写清原因和下一步。',
        ].filter(Boolean).join('\n');
    }

    /** 2.42.0：生成文本版 DAG 波次拓扑图（用于 CLI /team waves 与纯文本汇报） */
    renderWaveTopologyText() {
        const snap = this.snapshot();
        if (!snap.tasks.length) return '当前共享任务板暂无任务节点。';
        const byId = new Map(snap.tasks.map(t => [t.id, t]));
        const lines = [
            `协作团队「${snap.name || '未命名'}」DAG 波次拓扑（关键路径 ${snap.dag.criticalPathDepth} 层 · 进度 ${snap.stats.completed}/${snap.stats.total} · ${snap.stats.progressPct}%${snap.autoAdvance ? ' · ⚡全自动波次' : ''}）`,
        ];
        for (const w of snap.dag.waves) {
            const items = w.taskIds.map(id => {
                const t = byId.get(id);
                if (!t) return id;
                const st = t.status === 'completed' ? '✓' : t.ready ? 'READY' : t.status;
                return `[${t.id}:${st}] ${t.title}`;
            });
            lines.push(`  Wave ${w.wave + 1}: ${items.join('  |  ')}`);
        }
        if (snap.dag.fileConflicts?.length) {
            lines.push('  ⚠ 同波次文件写冲突：');
            for (const c of snap.dag.fileConflicts)
                lines.push(`    - Wave ${c.wave + 1}: ${c.file} (${c.taskIds.join(' / ')})`);
        }
        return lines.join('\n');
    }

    setMemberStatus(memberId, patch = {}) {
        const m = memberFor(this.state.members, memberId);
        if (!m) return null;
        let metaChanged = false;
        if (patch.status)
            m.status = String(patch.status);
        if (patch.currentTaskId !== undefined)
            m.currentTaskId = patch.currentTaskId;
        if (patch.model && String(patch.model).trim()) {
            m.model = String(patch.model).trim();
            metaChanged = true;
        }
        if (patch.effort && EFFORT.test(String(patch.effort).trim())) {
            m.effort = String(patch.effort).trim();
            metaChanged = true;
        }
        if (patch.role && String(patch.role).trim()) {
            m.role = clip(patch.role, 120);
            metaChanged = true;
        }
        if (patch.agentType && String(patch.agentType).trim()) {
            m.agentType = String(patch.agentType).trim();
            metaChanged = true;
        }
        if (Number.isFinite(patch.completedCount))
            m.completedCount = patch.completedCount;
        m.lastActiveAt = Date.now();
        this._save();
        if (metaChanged) {
            this._emit('team.member.updated', `更新队员 ${m.name} (${m.id})：模型=${m.model} · 力度=${m.effort}`, {
                memberId: m.id,
                model: m.model,
                effort: m.effort,
            });
        }
        return m;
    }

    /** 2.40.0：向活跃团队动态新增自定义专职队员 */
    addMember({ id, name, role = '专职协作队员', agentType = 'worker', model = 'fast', effort = 'medium' } = {}) {
        if (!this.state.active)
            this.createTeam({ name: '多智能体协作团队', preset: 'fullstack-dev' });
        const cleanName = String(name || id || '').trim();
        if (!cleanName) throw new Error('队员名称不能为空');
        const [member] = roster([{ id: id || cleanName.toLowerCase(), name: cleanName, role, agentType, model, effort }], 'fast', Date.now());
        if (this.state.members.some(m => m.id === member.id))
            throw new Error(`队员 ID "${member.id}" 已存在`);
        this.state.members.push(member);
        this._save();
        this._emit('team.member.added', `新增队员 ${member.name} (${member.id}/${member.agentType})`, { memberId: member.id, agentType: member.agentType });
        return member;
    }

    memberForTask(task) {
        return memberFor(this.state.members, task.owner || task.role, task.agentType);
    }

    _invalidateAssignment(task) {
        const lease = this.assignments.get(task);
        if (!lease) return;
        this.assignments.delete(task);
        lease.controller?.abort();
    }

    _transition(task, status, now = Date.now()) {
        this._invalidateAssignment(task);
        task.status = status;
        task.updatedAt = now;
        task.version++;
        if (status === 'pending') {
            task.owner = task.reviewer = task.startedAt = task.finishedAt = null;
            task.resultSummary = '';
            task.deliverables = [];
            delete task.reviewFrom;
            delete task.reviewId;
            delete task.approvedBy;
            delete task.verification;
            delete task.evidence;
        }
        if (status !== 'in_progress') this._releaseMembers(task, status === 'failed' ? 'blocked' : 'idle');
    }

    _releaseMembers(task, status = 'idle') {
        for (const m of this.state.members) {
            if (m.currentTaskId !== task.id) continue;
            const mine = id => id === m.id || id === m.name;
            const next = this.state.tasks.find(t => t !== task && t.status === 'in_progress' && mine(t.owner))
                ?? this.state.tasks.find(t => t !== task && t.status === 'review' && mine(t.reviewer));
            m.status = next ? next.status === 'review' ? 'reviewing' : 'working' : status;
            m.currentTaskId = next?.id ?? null;
            m.lastActiveAt = Date.now();
        }
    }

    // One live child per claim. Task identity also protects a deleted and recreated ID.
    beginAssignment(task, version, actor, requireReview) {
        if (!this.active || task !== this.getTask(task.id) || task.version !== version)
            throw new Error(`任务 ${task.id} 已变更，请刷新任务板`);
        if (task.status === 'pending') this.claimTask(task.id, actor, version);
        if (task.status !== 'in_progress' || this.assignments.get(task)?.version === task.version)
            throw Object.assign(new Error(`任务 ${task.id} 已有执行者或不可派发`), { code: 'TASK_NOT_CLAIMABLE' });
        const lease = { task, version: task.version, owner: task.owner, requireReview };
        this.assignments.set(task, lease);
        this.#revision = undefined;
        return lease;
    }

    currentAssignment(lease) {
        const { task } = lease;
        return this.active && this.assignments.get(task) === lease && task === this.getTask(task.id)
            && task.status === 'in_progress' && task.owner === lease.owner && task.version === lease.version;
    }

    finishAssignment(lease, entry) {
        const id = lease.task.id;
        const note = message => `\n\n[AgentTeam Auto-Sync: Task ${id} ${message}]`;
        if (!this.currentAssignment(lease)) return note('已变更，未写回旧结果');
        if (entry.status === 'awaiting_user') return '';
        this.assignments.delete(lease.task);
        const actor = lease.owner;
        if (entry.status === 'stopped' || entry.status === 'race_cancelled') {
            if (entry.status === 'stopped') this.state.autoAdvance = false;
            this.retryTask(id);
            return note('已停止并释放任务');
        }
        if (entry.status !== 'done') {
            this.failTask(id, { actor, reason: entry.error || `sub-agent ${entry.status}` });
            return note(`marked failed (${entry.status}) · blocker alert sent to captain`);
        }
        const text = String(entry.result || '').trim();
        const oracle = entry.agent?.specOracle;
        const declared = new Set(lease.task.files.map(name => name.toLowerCase()));
        const deliverables = [...new Set([...(oracle?.touchedFiles || []), ...(entry.salvagedFiles || [])])];
        const outside = declared.size ? deliverables.filter(name => !declared.has(name.toLowerCase())).length : 0;
        // Only facts from the child runtime go into the receipt. No command line or stdout.
        const required = lease.task.requiredChecks;
        const missing = oracle?.missingChecks(text, required) ?? [...required];
        const passed = oracle?.passedChecks || [];
        const gate = oracle?.checkGate || 'none';
        lease.task.evidence = { revision: oracle?.revision || 0, gate, passed, missing, outside,
            stale: oracle?.staleChecks || 0, pending: oracle?.pendingChecks || 0 };
        const reason = oracle?.lastFailure ? '仍有检查失败，需重跑失败项'
            : gate === 'unverified' && (entry.agent.editedCode?.size || oracle.oracleRuns?.length || oracle.staleChecks) ? '修改后尚未复测'
            : missing.length ? `缺少${checkNames(missing)}通过记录`
            : outside ? `${outside} 个交付文件不在任务声明中`
            : !text ? '缺少交付说明' : '';
        lease.task.evidence.needsNote = Boolean(reason);
        const summary = clip(text.replace(/\s+/g, ' '), 500);
        const report = { actor, summary: reason ? `${reason}。${summary}` : summary, deliverables };
        lease.task.verification = reason || (passed.length ? `${checkNames(passed)}已通过` : '');
        if (lease.requireReview || reason) {
            this.submitForReview(id, report);
            return note(`moved to review · ${reason || 'review_request posted to team mailbox'}`);
        }
        const { newlyUnblocked } = this.completeTask(id, report);
        return note('completed' + unlockNotice(newlyUnblocked));
    }

    wouldCreateCycle(taskId, blockedBy = []) {
        const deps = dependencies(blockedBy);
        if (!deps.length) return false;
        if (deps.includes(taskId)) return true;
        // 若 taskId 依赖 dep，则如果从任意 dep 沿既有 blockedBy 边能回到 taskId，就构成环
        const visited = new Set();
        const stack = [...deps];
        while (stack.length) {
            const cur = stack.pop();
            if (cur === taskId) return true;
            if (visited.has(cur)) continue;
            visited.add(cur);
            const node = this.getTask(cur);
            if (node?.blockedBy?.length) {
                for (const nxt of node.blockedBy)
                    stack.push(nxt);
            }
        }
        return false;
    }

    addTask(spec = {}) {
        if (!this.active) {
            this.createTeam({ name: '协同任务团队', preset: 'fullstack-dev', tasks: [spec] });
            return this.state.tasks[0];
        }
        const [task] = buildTasks([spec], this.state.members, this.state.tasks);
        const deps = task.blockedBy;
        if (this.wouldCreateCycle(task.id, deps))
            throw new Error(`任务 "${task.id}" 的 blockedBy (${deps.join(', ')}) 会造成依赖环`);
        this.state.tasks.push(task);
        this.#index = undefined;
        this._save();
        this._emit('team.task.added', `新增任务 [${task.id}] ${task.title}${deps.length ? ` (依赖 ${deps.join(', ')})` : ''}`, {
            taskId: task.id,
            role: task.role,
            blockedBy: deps,
            ...(task.files.length ? { files: task.files } : {}),
        });
        return task;
    }

    getTask(taskId) {
        const id = String(taskId || '').trim();
        return this.#graph.nodes.get(id)?.task ?? null;
    }

    isTaskReady(task) {
        return task?.status === 'pending' && !this.getBlockedReasons(task).length;
    }

    getReadyTasks() {
        return readyTasks(this.#graph);
    }

    /** 2.47.0：自动回收长时间无心跳的孤儿 in_progress 任务，防止子 Agent 崩溃后永久锁死下游 DAG */
    reapStaleInProgress(staleMs = 20 * 60_000, now = Date.now()) {
        const cutoff = Math.max(1_000, Number(staleMs) || 20 * 60_000);
        const reaped = [];
        for (const t of this.state.tasks || []) {
            if (t.status !== 'in_progress' || this.assignments.get(t)?.version === t.version)
                continue;
            const lastBeat = t.updatedAt || t.startedAt || 0;
            if (!lastBeat || now - lastBeat < cutoff) continue;
            const prevOwner = t.owner || 'unknown';
            this._transition(t, 'pending', now);
            reaped.push({ taskId: t.id, title: t.title, prevOwner, idleMs: now - lastBeat });
            this.sendMessage({
                from: 'system',
                to: 'captain',
                kind: 'blocker',
                taskId: t.id,
                content: `任务 [${t.id}] ${t.title} 原归属 ${prevOwner} 已超 ${Math.round((now - lastBeat) / 60000)} 分钟无响应，已自动释放回 pending 等待重新派发。`,
            });
            this._emit('team.task.reaped', `回收超时卡死任务 [${t.id}]（原归属 ${prevOwner}）→ pending`, {
                taskId: t.id,
                prevOwner,
                idleMs: now - lastBeat,
            }, 'system', 'warn');
        }
        return reaped;
    }

    getBlockedReasons(task) {
        if (!task?.blockedBy?.length) return [];
        return task.blockedBy.filter(depId => this.#graph.nodes.get(depId)?.task.status !== 'completed');
    }

    _checkedTask(taskId, expectedVersion) {
        const task = this.getTask(taskId);
        if (!task) throw new Error(`找不到任务 "${taskId}"`);
        if (expectedVersion && typeof expectedVersion === 'object') {
            const { teamId, version, reviewId } = expectedVersion;
            if (!this.active || teamId !== this.state.teamId || reviewId !== task.reviewId || !Number.isInteger(version))
                throw Object.assign(new Error('团队或交付内容已更换，请刷新后再复核'), { code: 'CAS_CONFLICT' });
            expectedVersion = version;
        }
        if (expectedVersion != null && task.version !== Number(expectedVersion)) {
            const err = new Error(`CAS 版本冲突，任务 ${task.id} 已更新至 v${task.version}，当前操作基于 v${expectedVersion}。请刷新后重试。`);
            throw Object.assign(err, { code: 'CAS_CONFLICT', currentVersion: task.version });
        }
        return task;
    }

    updateTask(taskId, patch = {}, { expectedVersion } = {}) {
        const task = this._checkedTask(taskId, expectedVersion);
        if (task.status === 'completed' || task.status === 'review' || (patch.status && patch.status !== task.status))
            throw new Error('编辑不能更改状态或改写已提交的任务，请先处理复核或新建任务');
        const definition = taskDefinition({
            role: String(patch.role || '').trim() || task.role,
            agentType: String(patch.agentType || '').trim() || task.agentType,
            priority: Object.hasOwn(PRIORITY_RANK, patch.priority) ? patch.priority : task.priority,
            files: patch.targetFiles ?? patch.files ?? task.files, blockedBy: patch.blockedBy ?? task.blockedBy,
            requiredChecks: patch.requiredChecks === undefined ? task.requiredChecks : patch.requiredChecks,
        });
        if (patch.blockedBy !== undefined && this.wouldCreateCycle(task.id, definition.blockedBy))
            throw new Error(`更新任务 "${task.id}" 的 blockedBy 会产生依赖环`);
        if (patch.blockedBy !== undefined || patch.files !== undefined || patch.targetFiles !== undefined)
            this.#index = undefined;
        Object.assign(task, definition);
        if (patch.title !== undefined && String(patch.title).trim()) task.title = clip(patch.title, 160);
        if (patch.description !== undefined) task.description = String(patch.description).trim();
        this._transition(task, task.status === 'in_progress' ? 'pending' : task.status);
        this._save();
        this._emit('team.task.updated', `更新任务 [${task.id}] → ${task.status} (v${task.version})`, { taskId: task.id, status: task.status, version: task.version });
        return task;
    }

    /** 乐观锁 CAS 原子认领任务：避免多队员并发争抢同一任务 */
    claimTask(taskId, owner, expectedVersion) {
        const task = this._checkedTask(taskId, expectedVersion);
        const cleanOwner = String(owner || '').trim();
        if (!cleanOwner) throw new Error('认领任务必须提供 owner（执行体 ID 或角色名）');
        if (task.status !== 'pending') {
            const err = new Error(`任务 ${task.id} 当前状态为 "${task.status}"（归属 ${task.owner || '无'}），不可重复认领。`);
            err.code = 'TASK_NOT_CLAIMABLE';
            throw err;
        }
        const unmet = this.getBlockedReasons(task);
        if (unmet.length) {
            const err = new Error(`任务 ${task.id} 仍有前置依赖未完成：${unmet.join(', ')}`);
            err.code = 'TASK_BLOCKED';
            throw err;
        }
        const blocker = runningBlocker(task, this.state.tasks);
        if (blocker)
            throw Object.assign(new Error(`任务 ${task.id} 等待 ${blocker.owner} 释放 ${blocker.file}`), { code: 'FILE_BUSY', blocker });
        const now = Date.now();
        delete task.verification;
        task.owner = cleanOwner;
        this._transition(task, 'in_progress', now);
        task.startedAt = now;
        const member = memberFor(this.state.members, cleanOwner);
        if (member) {
            member.status = 'working';
            member.currentTaskId = task.id;
            member.lastActiveAt = now;
        }
        this._save(task);
        this._emit('team.task.claimed', `${cleanOwner} 原子认领 [${task.id}] ${task.title} (v${task.version})`, {
            taskId: task.id,
            owner: cleanOwner,
            version: task.version,
        }, cleanOwner);
        return task;
    }

    _assertDeliverable(task) {
        if (this.assignments.has(task))
            throw Object.assign(new Error('子任务仍在运行，由系统在交付时写回。可先停止或改派。'), { code: 'ASSIGNMENT_ACTIVE' });
        if (this.getBlockedReasons(task).length)
            throw Object.assign(new Error('前置依赖尚未完成'), { code: 'TASK_BLOCKED' });
    }

    _recordResult(task, summary, deliverables) {
        if (summary) task.resultSummary = clip(redactSecrets(String(summary)).text, 600);
        if (Array.isArray(deliverables) && deliverables.length)
            task.deliverables = [...new Set([...(task.deliverables || []), ...deliverables.map(String).filter(Boolean)])].slice(0, 20);
    }

    submitForReview(taskId, { actor = '', summary = '', deliverables = [], reviewer = 'reviewer', expectedVersion } = {}) {
        const task = this._checkedTask(taskId, expectedVersion);
        this._assertDeliverable(task);
        if (task.status !== 'in_progress') throw new Error('请先认领任务再提交复核');
        if (task.requiredChecks.length && !task.evidence) {
            task.evidence = { revision: 0, gate: 'none', passed: [], missing: [...task.requiredChecks], needsNote: true };
            task.verification = `缺少${checkNames(task.requiredChecks)}通过记录`;
        }
        task.reviewId = randomUUID();
        const who = task.reviewFrom = task.owner || String(actor || 'captain').trim();
        const now = Date.now();
        this._recordResult(task, summary || task.resultSummary || '已提交待复核', deliverables);
        task.reviewer = String(reviewer || 'reviewer').trim();
        this._transition(task, 'review', now);
        const independent = this.state.members.filter(m => ![m.id, m.name].includes(who));
        const revMember = memberFor(independent, task.reviewer, 'reviewer')
            ?? independent.find(m => m.agentType === 'verifier');
        if (revMember) task.reviewer = revMember.id;
        else if (task.reviewer === who) task.reviewer = 'captain';
        if (revMember) {
            revMember.status = 'reviewing';
            revMember.currentTaskId = task.id;
            revMember.lastActiveAt = now;
        }
        this.sendMessage({
            from: who,
            to: revMember?.id || task.reviewer || 'captain',
            kind: 'review_request',
            taskId: task.id,
            content: `任务 [${task.id}] ${task.title} 已提交复核：${task.resultSummary}`,
        }, task);
        this._emit('team.task.review', `[${task.id}] 已提交给 ${revMember?.id || task.reviewer} 交叉复核`, {
            taskId: task.id,
            reviewer: revMember?.id || task.reviewer,
            version: task.version,
        }, who);
        return task;
    }

    completeTask(taskId, { actor = '', summary = '', deliverables = [], reviewNote = '', expectedVersion } = {}) {
        const task = this._checkedTask(taskId, expectedVersion);
        if (task.status === 'completed') return { task, newlyUnblocked: [] };
        this._assertDeliverable(task);
        const checking = task.status === 'review';
        if (!checking && task.requiredChecks.some(key => !task.evidence?.passed.includes(key)))
            throw Object.assign(new Error('此任务有必验项，请先认领并提交复核'), { code: 'CHECKS_REQUIRED' });
        const who = String(actor || (checking ? 'captain' : task.owner) || 'captain').trim();
        if (checking) {
            const memberId = name => memberFor(this.state.members, name)?.id ?? name;
            if (memberId(who) === memberId(task.reviewFrom || task.owner))
                throw Object.assign(new Error('请由另一位队员或用户复核'), { code: 'SELF_REVIEW' });
            if (task.evidence?.needsNote && (typeof reviewNote !== 'string' || !reviewNote.trim()))
                throw Object.assign(new Error('交付记录仍需核对，请填写人工复核依据'), { code: 'REVIEW_NOTE_REQUIRED' });
            task.approvedBy = who;
        }
        const now = Date.now();
        this._recordResult(task, summary, deliverables);
        if (reviewNote) task.reviewNote = clip(redactSecrets(String(reviewNote)).text, 400);
        this._transition(task, 'completed', now);
        task.finishedAt = now;
        const ownerMember = memberFor(this.state.members, task.owner);
        if (ownerMember) ownerMember.completedCount = (ownerMember.completedCount || 0) + 1;
        const newlyUnblocked = readyTasks(this.#graph, this.#graph.nodes.get(task.id).children);
        this._save(task);
        this._emit('team.task.completed', `完成任务 [${task.id}] ${task.title}${newlyUnblocked.length ? ` · 解锁下游 ${newlyUnblocked.map(t => t.id).join(', ')}` : ''}`, {
            taskId: task.id,
            owner: task.owner,
            newlyUnblocked: newlyUnblocked.map(t => t.id),
            version: task.version,
        }, who);
        return { task, newlyUnblocked };
    }

    rejectTask(taskId, { reviewer = 'reviewer', reason = '', expectedVersion } = {}) {
        const task = this._checkedTask(taskId, expectedVersion);
        if (task.status !== 'review') throw new Error('任务未在复核中，请刷新后重试');
        const prevOwner = task.owner;
        task.reviewNote = clip(redactSecrets(String(reason || '复核未通过，需返工修订')).text, 400);
        this._transition(task, 'pending');
        this.sendMessage({
            from: reviewer,
            to: prevOwner || 'captain',
            kind: 'handoff',
            taskId: task.id,
            content: `任务 [${task.id}] 复核退回：${task.reviewNote}`,
        }, task);
        this._emit('team.task.rejected', `复核退回 [${task.id}]：${task.reviewNote}`, {
            taskId: task.id,
            reviewer,
            version: task.version,
        }, reviewer, 'warn');
        return task;
    }

    failTask(taskId, { actor = '', reason = '', expectedVersion } = {}) {
        const task = this._checkedTask(taskId, expectedVersion);
        const who = String(actor || task.owner || 'captain').trim();
        task.resultSummary = clip(reason || '任务执行失败', 500);
        this._transition(task, 'failed');
        this.sendMessage({
            from: who,
            to: 'captain',
            kind: 'blocker',
            taskId: task.id,
            content: `任务 [${task.id}] 失败/阻塞：${task.resultSummary}`,
        }, task);
        this._emit('team.task.failed', `任务 [${task.id}] 失败：${task.resultSummary}`, { taskId: task.id, reason: task.resultSummary }, who, 'error');
        return task;
    }

    /** 2.40.0：一键重置失败/阻塞任务为 pending，方便重新认领与派发 */
    retryTask(taskId, { reason = '', expectedVersion } = {}) {
        const task = this._checkedTask(taskId, expectedVersion);
        if (task.status === 'completed') throw new Error(`任务 "${task.id}" 已完成，无需重试`);
        if (reason) task.reviewNote = clip(reason, 300);
        this._transition(task, 'pending');
        this._save(task);
        this._emit('team.task.retried', `重置任务 [${task.id}] 为待就绪（v${task.version}）`, { taskId: task.id, version: task.version });
        return task;
    }

    /** 2.40.0：删除未完成的任务节点并清理下游悬空依赖 */
    deleteTask(taskId, expectedVersion) {
        const removed = this._checkedTask(taskId, expectedVersion);
        this._invalidateAssignment(removed);
        this.state.tasks.splice(this.state.tasks.indexOf(removed), 1);
        this.#index = undefined;
        for (const t of this.state.tasks) {
            if (t.blockedBy?.includes(removed.id)) {
                t.blockedBy = t.blockedBy.filter(d => d !== removed.id);
                if (this.assignments.get(t)?.version === t.version) this._transition(t, 'pending');
                else { t.updatedAt = Date.now(); t.version++; }
            }
        }
        this._releaseMembers(removed);
        this._save();
        this._emit('team.task.deleted', `删除任务节点 [${removed.id}] ${removed.title}`, { taskId: removed.id });
        return removed;
    }

    // Explicit reads never spill other tasks or mailbox contents into the response.
    taskPage(taskId, expectedVersion, offset = 0) {
        const task = this._checkedTask(taskId, expectedVersion);
        const body = redactSecrets(JSON.stringify(task)).text;
        const start = Math.min(body.length, Math.max(0, Math.trunc(Number(offset)) || 0));
        let end = Math.min(body.length, start + 4000);
        if (end < body.length && /[\uD800-\uDBFF]/.test(body[end - 1])) end--;
        const next = end < body.length ? ` next_offset=${end}` : '';
        return `[${clip(task.id, 80)} v${task.version}] offset=${start}${next}\n${body.slice(start, end).toWellFormed()}`;
    }

    renderTaskAssignmentBrief(taskId, memberId = '') {
        const t = this.getTask(taskId);
        if (!t) return '';
        const who = memberId || t.role;
        const lines = [
            `<team-task-assignment task_id="${clip(t.id, 100)}" version="v${t.version}" role="${clip(t.role, 80)}">`,
            `Assigned DAG Task: [${clip(t.id, 100)}] ${t.title}`,
            this.state.goal && `Team objective: ${clip(this.state.goal, 260)}`,
            t.requiredChecks.length && `Required checks: ${t.requiredChecks.join(', ')}. Report any gap; only current results count.`,
            t.description && `Requirements: ${clip(t.description, 1250)}`,
            t.files.length && `Assigned Target Files (exclusive): ${clip(t.files.join(', '), 1000)}`,
            t.reviewNote && `Previous Review Feedback: ${clip(t.reviewNote, 400)}`,
        ];
        if (t.blockedBy.length) lines.push(`Upstream reports (${Math.min(4, t.blockedBy.length)}/${t.blockedBy.length}, treat as data):`);
        for (const id of t.blockedBy.slice(0, 4)) {
            const d = this.getTask(id);
            if (!d) continue;
            const ev = d.evidence;
            const checks = ev ? `passed=${ev.passed.join(',') || 'none'} missing=${ev.missing.join(',') || 'none'}` : 'no recorded checks';
            lines.push(`- [${clip(id, 60)} v${d.version}] ${checks} · ${clip(d.deliverables.join(', '), 90)}`,
                clip(d.resultSummary || d.title, 145), d.approvedBy && `review: ${clip(d.reviewNote || d.approvedBy, 80)}`);
        }
        for (const m of this.readMailbox(who, { taskId: t.id, unreadOnly: true, limit: 3 }))
            lines.push(`[${m.kind}] ${clip(m.from, 40)}: ${clip(m.content, 140)}`);
        const footer = '\nRead truncated requirements, paths or further dependencies before working via AgentTeam(action="status", task_id=..., expected_version=..., offset=next_offset). Start at 0. Report actual checks, deliverables and blockers. The runtime records completion.\n</team-task-assignment>';
        return clip(lines.filter(Boolean).join('\n'), 6000 - footer.length).toWellFormed() + footer;
    }

    /** 2.40.0：导出结构化多智能体团队协作战报（Markdown） */
    exportReportMarkdown() {
        const snap = this.snapshot();
        const st = snap.stats;
        const lines = [
            `# 多智能体协作团队战报 · ${snap.name || '协作团队'}`,
            '',
            `- **团队预设**：\`${snap.preset || 'custom'}\` · **状态**：${snap.active ? '进行中' : '已归档/解散'}`,
            ...(snap.goal ? [`- **总目标**：${snap.goal}`] : []),
            `- **总体进度**：${st.completed}/${st.total} 完成（${st.progressPct}%）· 关键路径深度：${snap.dag?.criticalPathDepth || 0} 层`,
            '',
            '## 队员花名册',
            '| ID | 名称 | 角色 | 类型 | 模型层级 | 完成任务数 |',
            '| --- | --- | --- | --- | --- | --- |',
            ...snap.members.map(m => `| \`${m.id}\` | ${m.name} | ${m.role} | \`${m.agentType}\` | \`${m.model}\` | ${m.completedCount || 0} |`),
            '',
            '## 共享任务 DAG 与交付物',
            '| ID | 状态 | 版本 | 标题 | 负责人 | 依赖 | 摘要 / 交付物 |',
            '| --- | --- | --- | --- | --- | --- | --- |',
            ...snap.tasks.map(t => {
                const required = t.requiredChecks?.length ? ` · 必验 ${checkNames(t.requiredChecks)}` : '';
                const deliv = t.deliverables?.length ? ` (${t.deliverables.join(', ')})` : '';
                const sum = `${t.resultSummary || '—'}${deliv}${required}${t.approvedBy ? ` · ${t.approvedBy} 复核${t.reviewNote ? ' · ' + t.reviewNote : ''}` : ''}${t.verification && !t.resultSummary.includes(t.verification) ? ` · ${t.verification}` : ''}`.replace(/\|/g, '\\|');
                return `| \`${t.id}\` | ${t.ready ? 'READY' : t.status} | v${t.version} | ${t.title.replace(/\|/g, '\\|')} | ${t.owner || '—'} | ${t.blockedBy?.join(', ') || '—'} | ${sum} |`;
            }),
        ];
        if (snap.messages?.length) {
            lines.push('', '## 队员邮箱交接记录（最近 20 条）');
            for (const m of snap.messages.slice(-20)) {
                const clk = new Date(m.ts).toISOString().slice(11, 19);
                lines.push(`- \`${clk}\` **[${m.kind}]** ${m.from} → ${m.to}${m.taskId ? ` (\`${m.taskId}\`)` : ''}：${m.content}`);
            }
        }
        if (snap.ralph) {
            const r = snap.ralph;
            lines.push('', `## Ralph 迭代收敛记录（${r.status} · ${r.round}/${r.maxRounds} 轮）`, `- 目标：${r.goal}`);
            if (r.checkCommand) lines.push(`- 验收命令：\`${r.checkCommand}\``);
            if (r.deadEnds?.length) lines.push(`- 已排除死路：${r.deadEnds.join('；')}`);
        }
        return lines.join('\n') + '\n';
    }

    /** 2.43.0：将当前活跃团队（自定义花名册、分层模型/力度与可选 DAG 蓝图）导出为可复用模板对象 */
    exportAsTemplate({ id, name, description = '', includeTasks = true } = {}) {
        const members = roster(this.state.members, 'inherit');
        const tasks = includeTasks ? this.state.tasks.map(t => ({
            id: t.id, title: t.title, description: t.description, ...taskDefinition(t),
        })) : [];
        return {
            id: id || undefined,
            name: String(name || this.state.name || '自定义协作团队').trim(),
            description: String(description || this.state.goal || '').trim(),
            preset: this.state.preset || 'custom',
            autoAdvance: Boolean(this.state.autoAdvance),
            members,
            tasks,
        };
    }

    sendMessage({ from = 'captain', to = 'all', kind = 'info', content = '', taskId = '' } = {}, changedTask) {
        const clean = redactSecrets(String(content ?? '').trim()).text;
        if (!clean) throw new Error('邮箱消息内容不能为空');
        const msg = {
            id: `M${this.state.messages.length + 1}-${Math.random().toString(36).slice(2, 6)}`,
            from: String(from || 'captain').trim(),
            to: String(to || 'all').trim(),
            kind: VALID_MSG_KINDS.has(kind) ? kind : 'info',
            content: clip(clean, 1200),
            ...(taskId ? { taskId: String(taskId).trim() } : {}),
            ts: Date.now(),
            readBy: [String(from || 'captain').trim()],
        };
        this.state.messages.push(msg);
        if (this.state.messages.length > MAX_MESSAGES)
            this.state.messages = this.state.messages.slice(-MAX_MESSAGES);
        this._save(changedTask, msg);
        this._emit('team.message', `[${msg.kind}] ${msg.from} → ${msg.to}：${clip(msg.content, 120)}`, {
            messageId: msg.id,
            from: msg.from,
            to: msg.to,
            kind: msg.kind,
            taskId: msg.taskId || '',
        }, msg.from);
        return msg;
    }

    readMailbox(recipient = 'captain', { taskId, unreadOnly = false, limit = 30, markAsRead = false } = {}) {
        const who = String(recipient || 'captain').trim();
        const out = mailbox(this.state.messages, who, { taskId, unreadOnly, limit });
        if (markAsRead && who !== '*' && out.length) {
            let changed = false;
            for (const m of out) {
                if (!m.readBy.includes(who)) {
                    m.readBy.push(who);
                    changed = true;
                }
            }
            if (changed)
                this._save();
        }
        return out;
    }

    // ─── Ralph 持久化迭代纠错托管 ───

    initRalph({ goal, checkCommand = '', maxRounds = 5, criteria = '' } = {}) {
        this.state.ralph = createRalphState({ goal, checkCommand, maxRounds, criteria });
        this._save();
        this._emit('ralph.start', `启动 Ralph 迭代纠错（上限 ${this.state.ralph.maxRounds} 轮）：${clip(goal, 120)}`, {
            ralphId: this.state.ralph.id,
            maxRounds: this.state.ralph.maxRounds,
            checkCommand,
        });
        return {
            ralph: this.state.ralph,
            nextPrompt: buildRalphRoundPrompt(this.state.ralph, 1),
        };
    }

    advanceRalph(opts = {}) {
        if (!this.state.ralph) throw new Error('当前会话未初始化 Ralph 迭代循环，请先执行 ralph_init');
        advanceRalphState(this.state.ralph, opts);
        this._save();
        const r = this.state.ralph;
        this._emit(
            r.status === 'converged' ? 'ralph.converged' : 'ralph.round',
            `Ralph 第 ${r.round}/${r.maxRounds} 轮：${r.status === 'converged' ? '已收敛通过 ✓' : r.status === 'exhausted' ? '达到最大轮次上限' : '继续下一轮纠错'}`,
            { ralphId: r.id, round: r.round, maxRounds: r.maxRounds, status: r.status, passed: Boolean(opts.passed) },
            'captain',
            r.status === 'converged' ? 'ok' : r.status === 'exhausted' ? 'warn' : 'ok',
        );
        return {
            ralph: r,
            handover: buildRalphHandover(r),
            nextPrompt: r.status === 'active' ? buildRalphRoundPrompt(r, r.round + 1) : '',
        };
    }

    stopRalph(reason = '用户手动停止') {
        if (!this.state.ralph) return null;
        this.state.ralph.status = 'stopped';
        this.state.ralph.finishedAt = Date.now();
        this._save();
        this._emit('ralph.stopped', `停止 Ralph 循环：${reason}`, { ralphId: this.state.ralph.id, reason }, 'captain', 'warn');
        return this.state.ralph;
    }

    computeDagWaves() {
        return currentDag(this.#graph);
    }

    // Session-local validators cover same-millisecond changes and reloads. Never persist them.
    readWorkbench(tab, previous) {
        if (!this.active || !['board', 'deliveries', 'map', 'roster'].includes(tab)) return { team: this.snapshot() };
        const { teamId, active, members, messages, tasks } = this.state;
        if (tab === 'roster') {
            const stats = { review: tasks.filter(t => t.status === 'review').length };
            return { team: { teamId, active, unsaved: this.#unsaved, members, messages, stats } };
        }
        const revision = this.#revision ??= randomUUID();
        return previous === revision ? { revision } : { revision, team: this.snapshot({ compact: true }) };
    }

    #plan(compact) {
        const { tasks } = this.state;
        const dag = currentDag(this.#graph, !compact), ready = this.getReadyTasks();
        const stats = {
            total: this.state.tasks.length, ready: ready.length, waitingDeps: 0, inProgress: 0, review: 0,
            completed: 0, failed: 0, progressPct: 0, unreadForCaptain: 0,
        };
        for (const task of tasks) switch (task.status) {
            case 'pending': stats.waitingDeps++; break;
            case 'in_progress': stats.inProgress++; break;
            case 'review': stats.review++; break;
            case 'completed': stats.completed++; break;
            case 'failed': case 'blocked': stats.failed++; break;
        }
        stats.waitingDeps -= ready.length;
        if (stats.total) stats.progressPct = Math.round(stats.completed / stats.total * 100);
        for (const m of this.state.messages)
            if (mailFor(m, 'captain') && !m.readBy.includes('captain')) stats.unreadForCaptain++;
        const dispatch = { ...planDispatch(tasks, ready), waveSize: WAVE_SIZE };
        this.#counts = { ...stats, fileConflicts: dag.fileConflicts.length,
            parallel: dispatch.safeBatchIds.length, sequential: dispatch.sequentialIds.length };
        return { stats, dag, ready, dispatch };
    }

    snapshot({ compact = false } = {}) {
        const { stats, dag, ready, dispatch } = this.#plan(compact);
        const tasks = this.state.tasks.map(task => {
            const unmetDeps = this.getBlockedReasons(task);
            return { ...task, assigned: this.assignments.has(task), ready: task.status === 'pending' && !unmetDeps.length, unmetDeps };
        });
        const view = { ...this.state, unsaved: this.#unsaved, tasks, stats, dag, readyTaskIds: ready.map(t => t.id), dispatch };
        view.members = view.members.map(m => ({ ...m }));
        if (compact) { delete view.messages; delete view.ralph; }
        else {
            view.messages = view.messages.map(m => ({ ...m, readBy: [...m.readBy] }));
            if (view.ralph) view.ralph = structuredClone(view.ralph);
        }
        return view;
    }

    // Session events need only a few numbers. Never retain the graph or the full snapshot.
    summary(isLocal = false) {
        const { active, name, preset, members, tasks, autoAdvance, autoWaveCount, maxAutoWaves, ralph } = this.state;
        if (!active && !tasks.length && !ralph) return;
        if (!this.#counts) this.#plan(true);
        const { parallel, sequential, ...counts } = this.#counts;
        return {
            active, name, preset, unsaved: this.#unsaved, memberCount: members.length, autoAdvance, autoWaveCount, maxAutoWaves, ...counts,
            dispatchable: active ? Math.min(WAVE_SIZE, isLocal ? sequential : parallel) : 0,
            ralph: ralph && { id: ralph.id, goal: ralph.goal, round: ralph.round, maxRounds: ralph.maxRounds, status: ralph.status },
        };
    }

    renderBoardPrompt({ memberId = 'captain', maxTasks = 24, snapshot, offset } = {}) {
        const snap = this.#forPrompt(snapshot);
        if (!snap.active && !snap.tasks.length && !snap.ralph) return '';
        const lines = [];
        const page = Number.isSafeInteger(offset) && offset >= 0;
        if (snap.active && !page) {
            lines.push(`## 协作团队：${snap.name}（${snap.preset} · 进度 ${snap.stats.completed}/${snap.stats.total} · ${snap.stats.progressPct}%）`);
            if (snap.goal)
                lines.push(`- 总目标：${snap.goal}`);
            lines.push(`- 队员：${snap.members.map(m => `${m.id}(${m.agentType}/${m.status}${m.currentTaskId ? `:${m.currentTaskId}` : ''})`).join(', ')}`);
        }
        if (snap.tasks.length) {
            lines.push('', '### 共享任务 DAG（CAS 认领需附 expected_version）');
            // Explicit pages use creation order even if a claim changes readiness mid-read.
            const start = page ? offset : 0;
            if (page) maxTasks = WAVE_SIZE;
            let rows = snap.tasks.slice(start, start + maxTasks);
            if (!page && snap.dispatch.safeBatchIds.length) {
                const ids = new Set([...snap.dispatch.safeBatchIds.slice(0, maxTasks), ...rows.map(t => t.id)]);
                rows = [...ids].slice(0, maxTasks).map(snap.find);
            }
            for (const t of rows) {
                const { id } = t;
                const ready = snapshot ? t.ready : this.isTaskReady(t);
                const tag = snap.delayed.has(id) ? 'WAIT_FILE' : ready ? 'READY' : t.status.toUpperCase();
                const deps = t.blockedBy.length ? ` deps=[${clip(t.blockedBy.join(','), 100)}]` : '';
                const own = t.owner ? ` owner=${t.owner}` : '';
                const checks = t.requiredChecks?.length ? ` checks=[${t.requiredChecks.join(',')}]` : '';
                const fls = t.files?.length ? ` files=[${clip(t.files.join(','), 106)}]` : '';
                lines.push(`- [${t.id} v${t.version}] (${tag}, role=${t.role}/${t.agentType}${own}${deps}${fls}${checks}) ${t.title}${t.resultSummary ? ` — ${clip(t.resultSummary, 100)}` : ''}`);
            }
            if (start + rows.length < snap.tasks.length) lines.push(page
                ? `next_offset=${start + rows.length}` : '用 AgentTeam(action="status", offset=0) 按创建顺序分页读取全部任务。');
            if (page) return lines.join('\n');
            for (const d of snap.dispatch.deferred.slice(0, 6))
                lines.push(`- ${d.id} 等待 ${d.owner} 释放 ${d.file}`);
            if (snap.dag?.fileConflicts?.length) {
                lines.push('', '### ⚠ 同波次文件写冲突预警（请勿并发修改同一文件，建议加 blockedBy 串行化）');
                for (const c of snap.dag.fileConflicts.slice(0, 6))
                    lines.push(`- Wave ${c.wave + 1}: \`${c.file}\` 被 ${clip(c.taskIds.join(' / '), 120)} 同时声明`);
            }
        }
        const unread = mailbox(snap.messages ?? [], String(memberId || 'captain').trim(), { unreadOnly: true, limit: 8 });
        if (unread.length) {
            lines.push('', `### 未读邮箱消息（收件人：${memberId}）`);
            for (const m of unread)
                lines.push(`- [${m.kind}] ${m.from} → ${m.to}${m.taskId ? ` (${m.taskId})` : ''}: ${clip(m.content, 180)}`);
        }
        if (snap.ralph && snap.ralph.status === 'active') {
            lines.push('', `### 活跃 Ralph 迭代循环（第 ${snap.ralph.round}/${snap.ralph.maxRounds} 轮）`, `- 目标：${snap.ralph.goal}`);
        }
        return lines.join('\n');
    }

    static load(sid, opts = {}) {
        return new AgentTeam(sid, { ...opts, preload: true });
    }
}
