// JANUS 原生多智能体协作团队引擎（纯 Node.js ESM，零外部依赖）：
// - 队长（Captain）+ 专职队员花名册（支持按角色绑定模型与思考力度，支持 DeepSeek Pro + Flash 分层协作）
// - 持久化共享任务有向无环图（Task DAG）：blockedBy 依赖门控、环检测、完成自动解锁下游就绪任务
// - 乐观锁 Compare-and-Set（CAS expectedVersion）：防并发抢占冲突的原子认领机制
// - 队员点对点 / 广播邮箱（Mailbox）：handoff / review_request / blocker / finding / info + 已读回执
// - 交叉复核质量闸门（in_progress → review → completed / reject）
// - 内置 Ralph 持久化迭代纠错状态托管 + 原子 JSON 持久化（~/.solo/teams/<sid>.json）
import fs from 'node:fs';
import path from 'node:path';
import { PATHS } from './config.js';
import { redactSecrets } from './redact.js';
import { advanceRalphState, buildRalphHandover, buildRalphRoundPrompt, createRalphState } from './deepseek-harness.js';

const MAX_MESSAGES = 300;
const PRIORITY_RANK = { high: 0, normal: 1, low: 2 };
const VALID_STATUSES = new Set(['pending', 'in_progress', 'review', 'completed', 'blocked', 'failed']);
const VALID_MSG_KINDS = new Set(['info', 'handoff', 'review_request', 'blocker', 'finding']);

function safeId(raw, fallback = 'session') {
    const clean = String(raw ?? '').replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 80);
    return clean || fallback;
}

function clip(s, max = 300) {
    const t = String(s ?? '').trim();
    return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

function normalizeTargetFiles(files) {
    if (!Array.isArray(files))
        return [];
    const seen = new Set();
    const out = [];
    for (const raw of files) {
        const clean = String(raw ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
        if (!clean)
            continue;
        const key = clean.toLowerCase();
        if (seen.has(key))
            continue;
        seen.add(key);
        out.push(clean.slice(0, 180));
        if (out.length >= 20)
            break;
    }
    return out;
}

function atomicWriteJson(filePath, obj) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8');
    fs.renameSync(tmp, filePath);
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
        if (!fs.existsSync(fp))
            return [];
        const raw = JSON.parse(fs.readFileSync(fp, 'utf8'));
        return Array.isArray(raw) ? raw.filter(t => t && typeof t === 'object' && typeof t.id === 'string' && Array.isArray(t.members)) : [];
    }
    catch {
        return [];
    }
}

export function saveTeamTemplate(tpl = {}, home = PATHS.home) {
    const cleanName = redactSecrets(clip(tpl.name || '', 60)).text;
    if (!cleanName)
        throw new Error('团队模板名称不能为空');
    const cleanId = safeId(tpl.id || cleanName.toLowerCase().replace(/\s+/g, '-'), `tpl-${Date.now().toString(36)}`);
    const members = (Array.isArray(tpl.members) ? tpl.members : []).slice(0, 16).map((m, idx) => ({
        id: safeId(m.id || `member-${idx + 1}`, `member-${idx + 1}`),
        name: clip(m.name || m.id || `队员 ${idx + 1}`, 40),
        role: clip(m.role || '专职协作队员', 120),
        agentType: String(m.agentType || 'worker').trim(),
        model: String(m.model || 'fast').trim(),
        effort: /^(?:off|low|medium|high|xhigh|max)$/.test(String(m.effort || '')) ? String(m.effort) : 'medium',
    }));
    if (!members.length)
        throw new Error('团队模板至少需要 1 名队员');
    const tasks = (Array.isArray(tpl.tasks) ? tpl.tasks : []).slice(0, 40).map((t, idx) => ({
        id: String(t.id || `T${idx + 1}`).trim(),
        title: redactSecrets(clip(t.title || `任务 ${idx + 1}`, 160)).text,
        description: redactSecrets(String(t.description || '').slice(0, 600)).text,
        role: String(t.role || members[0].id).trim(),
        agentType: String(t.agentType || 'worker').trim(),
        blockedBy: Array.isArray(t.blockedBy) ? [...new Set(t.blockedBy.map(x => String(x).trim()).filter(Boolean))] : [],
        files: normalizeTargetFiles(t.files),
        priority: PRIORITY_RANK[t.priority] != null ? t.priority : 'normal',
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
    if (!cleanId)
        return false;
    const all = listTeamTemplates(home);
    const next = all.filter(x => x.id !== cleanId);
    if (next.length === all.length)
        return false;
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

export class AgentTeam {
    sid;
    filePath;
    persist;
    state;
    listeners = new Set();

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
            if (!fs.existsSync(this.filePath))
                return;
            const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
            if (parsed && typeof parsed === 'object') {
                this.state = {
                    ...emptyTeamState(this.sid),
                    ...parsed,
                    sid: this.sid,
                    members: Array.isArray(parsed.members) ? parsed.members : [],
                    tasks: Array.isArray(parsed.tasks) ? parsed.tasks : [],
                    messages: Array.isArray(parsed.messages) ? parsed.messages : [],
                };
            }
        }
        catch { }
    }

    _save() {
        this.state.updatedAt = Date.now();
        if (!this.persist)
            return;
        try {
            atomicWriteJson(this.filePath, this.state);
        }
        catch { }
    }

    subscribe(fn) {
        if (typeof fn !== 'function')
            return () => { };
        this.listeners.add(fn);
        return () => this.listeners.delete(fn);
    }

    _emit(type, summary, data = {}, actor = 'captain', status = 'ok') {
        const ev = {
            type,
            actor,
            status,
            summary: clip(summary, 280),
            ts: Date.now(),
            data,
        };
        for (const fn of this.listeners) {
            try { fn(ev, this.snapshot()); } catch { }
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
        const normalizedMembers = rawMembers.map((m, idx) => ({
            id: safeId(m.id || `member-${idx + 1}`, `member-${idx + 1}`),
            name: String(m.name || m.id || `队员 ${idx + 1}`),
            role: String(m.role || '通用协作队员'),
            agentType: String(m.agentType || 'worker'),
            model: String(m.model || 'inherit'),
            effort: String(m.effort || 'medium'),
            status: 'idle',
            currentTaskId: null,
            completedCount: 0,
            lastActiveAt: now,
        }));
        const teamId = `team-${Math.random().toString(36).slice(2, 8)}`;
        this.state = {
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
            tasks: [],
            messages: [],
            ralph: this.state.ralph,
        };
        this._save();
        this._emit('team.created', `组建协作团队「${this.state.name}」（${normalizedMembers.length} 名队员）`, {
            teamId,
            preset: this.state.preset,
            memberCount: normalizedMembers.length,
        });
        if (Array.isArray(tasks) && tasks.length) {
            for (const t of tasks)
                this.addTask(t);
        }
        return this.snapshot();
    }

    dissolveTeam(reason = '') {
        if (!this.state.active)
            return this.snapshot();
        this.state.active = false;
        this.state.autoAdvance = false;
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

    /** 2.42.0 + 2.47.0：生成单波次就绪任务派发提示词（关键路径优先 + 自动列出无写冲突可执行子集） */
    buildWaveDispatchPrompt({ isLocal = false, waveNumber = 0 } = {}) {
        const ready = this.getReadyTasks();
        if (!ready.length)
            return null;
        const readyIds = new Set(ready.map(t => t.id));
        const dag = this.computeDagWaves();
        const cpSet = new Set(dag.criticalPathIds || []);
        const conflicts = (dag.fileConflicts || []).filter(c => c.taskIds.some(tid => readyIds.has(tid)));
        // 计算无写冲突的最大优先可执行子集（按优先级与关键路径顺序贪心保留，避免并发改同一文件）
        const claimedFiles = new Set();
        const safeBatchIds = [];
        const deferredIds = [];
        for (const t of ready) {
            const files = (t.files || []).map(f => f.toLowerCase());
            if (files.length && files.some(f => claimedFiles.has(f))) {
                deferredIds.push(t.id);
                continue;
            }
            for (const f of files)
                claimedFiles.add(f);
            safeBatchIds.push(t.id);
        }
        const taskLines = ready.map(t => {
            const fls = t.files?.length ? ` · files=${t.files.join(',')}` : '';
            const cpTag = cpSet.has(t.id) && (dag.criticalPathDepth || 0) > 1 ? ' ★关键路径' : '';
            return `- [${t.id} v${t.version}] (${t.role}/${t.agentType}, priority=${t.priority}${fls}${cpTag}) ${t.title}${t.description ? `：${t.description}` : ''}`;
        }).join('\n');
        const conflictWarn = conflicts.length
            ? `\n\n⚠ **同波次文件写冲突提醒**：${conflicts.map(c => `\`${c.file}\` 被 ${c.taskIds.join(' / ')} 同时声明`).join('；')}。请勿并发改写同一文件——建议本轮先安全并行派发 \`${safeBatchIds.join(', ')}\`${deferredIds.length ? `，将 \`${deferredIds.join(', ')}\` 顺延至下一波或补充 \`blocked_by\` 串行化` : ''}。`
            : '';
        const waveTag = waveNumber > 0 ? ` · 第 ${waveNumber} 波自动推进` : '';
        const prompt = isLocal
            ? `【多智能体团队任务板推进（本机单槽顺序执行${waveTag}）】\n当前就绪任务（已按优先级与关键路径排序）：\n${taskLines}${conflictWarn}\n\n请按顺序逐项使用 \`AgentTeam(action="claim_task")\` 认领并亲自完成（本地单槽引擎不并发派发子 Agent），每项完成后调用 \`AgentTeam(action="complete_task")\` 解锁下游依赖。`
            : `【多智能体协作团队 · 并行派发全部就绪任务${waveTag}】\n当前共享任务板「${this.state.name || '协作团队'}」有 ${ready.length} 项就绪（READY）任务（已按优先级与关键路径排序）：\n${taskLines}${conflictWarn}\n\n请作为队长（Captain）：\n1. 在**同一轮回复**中并发调用 \`Task\` 并为每个无写冲突的就绪任务直接传入 \`team_task_id\`（例如 \`team_task_id: "${safeBatchIds[0] || ready[0].id}"\`），系统将自动按花名册分层（Pro/Flash）完成 CAS 原子认领、注入上游依赖产出与未读邮箱、并在完成后自动标记完成并汇报新解锁的下游任务；\n2. 严禁让并行队员同时编辑同一个文件；需要复用父会话分析时设置 \`fork_context: true\`；\n3. 本波次完成后如解锁新波次 READY 任务，继续推进直至全部 DAG 任务完成验收。`;
        const signature = ready.map(t => `${t.id}:v${t.version}`).join(',');
        return { prompt, ready, conflicts, safeBatchIds, deferredIds, signature };
    }

    /** 2.44.0：为刚组建或空任务板的团队生成「自动拆解 DAG 并立即启动 Wave 1」队长指令 */
    buildPlanPrompt({ goal = '', isLocal = false, autoAdvance = true } = {}) {
        const finalGoal = String(goal || this.state.goal || '').trim() || '结合当前工作区推进核心开发、验证与复核闭环';
        const rosterLines = (this.state.members || []).map(m =>
            `- \`${m.id}\`（${m.name} · agentType=\`${m.agentType}\` · 模型层级=\`${m.model}\` · 力度=\`${m.effort}\`）：${m.role}`
        ).join('\n');
        const execNote = isLocal
            ? '当前为本机单槽引擎：拆解完 DAG 后，按拓扑顺序**逐项**认领并亲自完成（严禁并行调用多个 Task）。'
            : `拆解完 DAG 后**不要停下来等确认**：立即在同一轮回复中并发调用 \`Task\` 并传入 \`team_task_id\` 启动全部 Wave 1 就绪任务（系统将自动按花名册分层 Pro/Flash 认领与回报下游解锁${autoAdvance ? '，并已开启全自动多波次推进' : ''}）。`;
        return `【多智能体协作团队 · 自动拆解 DAG 并立即启动】
团队名称：${this.state.name || '多智能体协作团队'}（预设：${this.state.preset || 'custom'}）
总目标：${finalGoal}

可用队员花名册（已建团就绪，无需重复调用 create_team）：
${rosterLines || '- builder-a (worker) / reviewer (reviewer)'}

请作为队长（Captain）按以下 3 步流畅执行：
1. 先用只读工具（RepoMap / Glob / Grep / Read）快速摸清当前工作区结构与相关文件（避免盲猜路径）；
2. 连续调用 \`AgentTeam(action="add_task", ...)\` 将总目标拆分为 3–6 个职责清晰、粒度适中的任务节点（写明 \`role\`、\`agent_type\`、\`blocked_by\` 依赖与 \`target_files\` 改动文件列表——**同一并行波次内严禁重叠 \`target_files\`**，并把测试/交叉审查作为最后波次）；
3. ${execNote}`;
    }

    /** 2.42.0：生成文本版 DAG 波次拓扑图（用于 CLI /team waves 与纯文本汇报） */
    renderWaveTopologyText() {
        const snap = this.snapshot();
        if (!snap.tasks.length)
            return '当前共享任务板暂无任务节点。';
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
        const m = this.state.members.find(x => x.id === memberId || x.name === memberId);
        if (!m)
            return null;
        let metaChanged = false;
        if (patch.status)
            m.status = String(patch.status);
        if (patch.currentTaskId !== undefined)
            m.currentTaskId = patch.currentTaskId;
        if (patch.model && String(patch.model).trim()) {
            m.model = String(patch.model).trim();
            metaChanged = true;
        }
        if (patch.effort && /^(?:off|low|medium|high|xhigh|max)$/.test(String(patch.effort).trim())) {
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
        if (!cleanName)
            throw new Error('队员名称不能为空');
        const cleanId = safeId(id || cleanName.toLowerCase().replace(/\s+/g, '-'), `member-${this.state.members.length + 1}`);
        if (this.state.members.some(m => m.id === cleanId))
            throw new Error(`队员 ID "${cleanId}" 已存在`);
        const member = {
            id: cleanId,
            name: clip(cleanName, 40),
            role: clip(role || '专职协作队员', 120),
            agentType: String(agentType || 'worker').trim(),
            model: String(model || 'fast').trim(),
            effort: String(effort || 'medium').trim(),
            status: 'idle',
            currentTaskId: null,
            completedCount: 0,
            lastActiveAt: Date.now(),
        };
        this.state.members.push(member);
        this._save();
        this._emit('team.member.added', `新增队员 ${member.name} (${member.id}/${member.agentType})`, { memberId: member.id, agentType: member.agentType });
        return member;
    }

    _nextTaskId() {
        let max = 0;
        for (const t of this.state.tasks) {
            const m = /^T(\d+)$/i.exec(t.id);
            if (m)
                max = Math.max(max, Number(m[1]));
        }
        return `T${max + 1}`;
    }

    wouldCreateCycle(taskId, blockedBy = []) {
        const deps = (Array.isArray(blockedBy) ? blockedBy : []).map(x => String(x).trim()).filter(Boolean);
        if (deps.includes(taskId))
            return true;
        const byId = new Map(this.state.tasks.map(t => [t.id, t]));
        // 若 taskId 依赖 dep，则如果从任意 dep 沿既有 blockedBy 边能回到 taskId，就构成环
        const visited = new Set();
        const stack = [...deps];
        while (stack.length) {
            const cur = stack.pop();
            if (cur === taskId)
                return true;
            if (visited.has(cur))
                continue;
            visited.add(cur);
            const node = byId.get(cur);
            if (node?.blockedBy?.length) {
                for (const nxt of node.blockedBy)
                    stack.push(nxt);
            }
        }
        return false;
    }

    addTask({ id, title, description = '', role = '', agentType = '', blockedBy = [], priority = 'normal', files = [], targetFiles } = {}) {
        const cleanTitle = String(title ?? '').trim();
        if (!cleanTitle)
            throw new Error('任务标题（title）不能为空');
        if (!this.state.active) {
            this.createTeam({ name: '协同任务团队', preset: 'fullstack-dev' });
        }
        const taskId = String(id || '').trim() || this._nextTaskId();
        if (this.state.tasks.some(t => t.id === taskId))
            throw new Error(`任务 ID "${taskId}" 已存在`);
        const deps = [...new Set((Array.isArray(blockedBy) ? blockedBy : []).map(x => String(x).trim()).filter(Boolean))];
        if (this.wouldCreateCycle(taskId, deps))
            throw new Error(`任务 "${taskId}" 的 blockedBy (${deps.join(', ')}) 会造成依赖环`);
        const memberMatch = this.state.members.find(m => m.id === role || m.name === role || m.agentType === agentType);
        const now = Date.now();
        const task = {
            id: taskId,
            title: clip(cleanTitle, 160),
            description: String(description ?? '').trim(),
            role: String(role || memberMatch?.id || 'builder-a'),
            agentType: String(agentType || memberMatch?.agentType || 'worker'),
            priority: PRIORITY_RANK[priority] != null ? priority : 'normal',
            status: 'pending',
            blockedBy: deps,
            files: normalizeTargetFiles(Array.isArray(targetFiles) ? targetFiles : files),
            owner: null,
            version: 1,
            resultSummary: '',
            deliverables: [],
            reviewNote: '',
            reviewer: null,
            createdAt: now,
            updatedAt: now,
            startedAt: null,
            finishedAt: null,
        };
        this.state.tasks.push(task);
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
        return this.state.tasks.find(t => t.id === String(taskId || '').trim()) ?? null;
    }

    isTaskReady(task) {
        if (!task || task.status !== 'pending')
            return false;
        if (!task.blockedBy?.length)
            return true;
        const byId = new Map(this.state.tasks.map(t => [t.id, t]));
        return task.blockedBy.every(depId => byId.get(depId)?.status === 'completed');
    }

    /** 2.47.0：计算每个任务向下游展开的最长剩余依赖链深度（关键路径优先排序依据） */
    _downstreamDepths() {
        const tasks = this.state.tasks || [];
        const byId = new Map(tasks.map(t => [t.id, t]));
        const children = new Map(tasks.map(t => [t.id, []]));
        for (const t of tasks) {
            for (const dep of t.blockedBy || []) {
                if (byId.has(dep))
                    children.get(dep).push(t.id);
            }
        }
        const memo = new Map();
        const visiting = new Set();
        const depthOf = (id) => {
            if (memo.has(id))
                return memo.get(id);
            if (visiting.has(id))
                return 0;
            visiting.add(id);
            let best = 0;
            for (const cid of children.get(id) || []) {
                const ct = byId.get(cid);
                if (!ct || ct.status === 'completed')
                    continue;
                best = Math.max(best, 1 + depthOf(cid));
            }
            visiting.delete(id);
            memo.set(id, best);
            return best;
        };
        for (const t of tasks)
            depthOf(t.id);
        return memo;
    }

    getReadyTasks() {
        const ready = this.state.tasks.filter(t => this.isTaskReady(t));
        if (ready.length <= 1)
            return ready;
        const depths = this._downstreamDepths();
        return ready.sort((a, b) =>
            (PRIORITY_RANK[a.priority] ?? 1) - (PRIORITY_RANK[b.priority] ?? 1)
            || (depths.get(b.id) || 0) - (depths.get(a.id) || 0)
            || a.createdAt - b.createdAt);
    }

    /** 2.47.0：自动回收长时间无心跳的孤儿 in_progress 任务，防止子 Agent 崩溃后永久锁死下游 DAG */
    reapStaleInProgress(staleMs = 20 * 60_000, now = Date.now()) {
        const cutoff = Math.max(1_000, Number(staleMs) || 20 * 60_000);
        const reaped = [];
        for (const t of this.state.tasks || []) {
            if (t.status !== 'in_progress')
                continue;
            const lastBeat = t.updatedAt || t.startedAt || 0;
            if (!lastBeat || now - lastBeat < cutoff)
                continue;
            const prevOwner = t.owner || 'unknown';
            t.status = 'pending';
            t.owner = null;
            t.version += 1;
            t.updatedAt = now;
            const m = this.state.members.find(x => x.currentTaskId === t.id);
            if (m) {
                m.status = 'idle';
                m.currentTaskId = null;
                m.lastActiveAt = now;
            }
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
        if (reaped.length)
            this._save();
        return reaped;
    }

    getBlockedReasons(task) {
        if (!task?.blockedBy?.length)
            return [];
        const byId = new Map(this.state.tasks.map(t => [t.id, t]));
        return task.blockedBy.filter(depId => byId.get(depId)?.status !== 'completed');
    }

    updateTask(taskId, patch = {}, { expectedVersion } = {}) {
        const task = this.getTask(taskId);
        if (!task)
            throw new Error(`找不到任务 "${taskId}"`);
        if (expectedVersion != null && task.version !== Number(expectedVersion)) {
            const err = new Error(`CAS 版本冲突：任务 ${task.id} 当前版本为 v${task.version}（归属 ${task.owner || '未认领'}），预期 v${expectedVersion}`);
            err.code = 'CAS_CONFLICT';
            err.currentVersion = task.version;
            throw err;
        }
        if (patch.blockedBy !== undefined) {
            const deps = [...new Set((Array.isArray(patch.blockedBy) ? patch.blockedBy : []).map(x => String(x).trim()).filter(Boolean))];
            if (this.wouldCreateCycle(task.id, deps))
                throw new Error(`更新任务 "${task.id}" 的 blockedBy 会产生依赖环`);
            task.blockedBy = deps;
        }
        if (patch.title !== undefined && String(patch.title).trim())
            task.title = clip(patch.title, 160);
        if (patch.description !== undefined)
            task.description = String(patch.description).trim();
        if (patch.role !== undefined && String(patch.role).trim())
            task.role = String(patch.role).trim();
        if (patch.agentType !== undefined && String(patch.agentType).trim())
            task.agentType = String(patch.agentType).trim();
        if (patch.priority !== undefined && PRIORITY_RANK[patch.priority] != null)
            task.priority = patch.priority;
        if (patch.files !== undefined || patch.targetFiles !== undefined)
            task.files = normalizeTargetFiles(patch.targetFiles ?? patch.files);
        if (patch.status !== undefined && VALID_STATUSES.has(patch.status))
            task.status = patch.status;
        task.version += 1;
        task.updatedAt = Date.now();
        this._save();
        this._emit('team.task.updated', `更新任务 [${task.id}] → ${task.status} (v${task.version})`, { taskId: task.id, status: task.status, version: task.version });
        return task;
    }

    /** 乐观锁 CAS 原子认领任务：避免多队员并发争抢同一任务 */
    claimTask(taskId, owner, expectedVersion) {
        const task = this.getTask(taskId);
        if (!task)
            throw new Error(`找不到任务 "${taskId}"`);
        const cleanOwner = String(owner || '').trim();
        if (!cleanOwner)
            throw new Error('认领任务必须提供 owner（执行体 ID 或角色名）');
        if (expectedVersion != null && task.version !== Number(expectedVersion)) {
            const err = new Error(`CAS 认领冲突：任务 ${task.id} 已被更新至 v${task.version}（当前状态 ${task.status}，归属 ${task.owner || '无'}），请重新读取任务板后再认领。`);
            err.code = 'CAS_CONFLICT';
            err.currentVersion = task.version;
            throw err;
        }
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
        const now = Date.now();
        task.owner = cleanOwner;
        task.status = 'in_progress';
        task.version += 1;
        task.startedAt = task.startedAt || now;
        task.updatedAt = now;
        const member = this.state.members.find(m => m.id === cleanOwner || m.name === cleanOwner);
        if (member) {
            member.status = 'working';
            member.currentTaskId = task.id;
            member.lastActiveAt = now;
        }
        this._save();
        this._emit('team.task.claimed', `${cleanOwner} 原子认领 [${task.id}] ${task.title} (v${task.version})`, {
            taskId: task.id,
            owner: cleanOwner,
            version: task.version,
        }, cleanOwner);
        return task;
    }

    submitForReview(taskId, { actor = '', summary = '', deliverables = [], reviewer = 'reviewer' } = {}) {
        const task = this.getTask(taskId);
        if (!task)
            throw new Error(`找不到任务 "${taskId}"`);
        const who = String(actor || task.owner || 'captain').trim();
        const now = Date.now();
        task.status = 'review';
        task.resultSummary = clip(summary || task.resultSummary || '已提交待复核', 600);
        if (Array.isArray(deliverables) && deliverables.length)
            task.deliverables = [...new Set([...task.deliverables, ...deliverables.map(String).filter(Boolean)])].slice(0, 20);
        task.reviewer = String(reviewer || 'reviewer').trim();
        task.version += 1;
        task.updatedAt = now;
        const member = this.state.members.find(m => m.id === who || m.name === who);
        if (member) {
            member.status = 'idle';
            if (member.currentTaskId === task.id)
                member.currentTaskId = null;
            member.lastActiveAt = now;
        }
        const revMember = this.state.members.find(m => m.id === task.reviewer || m.agentType === 'reviewer' || m.agentType === 'verifier');
        if (revMember) {
            revMember.status = 'reviewing';
            revMember.currentTaskId = task.id;
            revMember.lastActiveAt = now;
        }
        this._save();
        this.sendMessage({
            from: who,
            to: revMember?.id || task.reviewer || 'captain',
            kind: 'review_request',
            taskId: task.id,
            content: `任务 [${task.id}] ${task.title} 已提交复核：${task.resultSummary}`,
        });
        this._emit('team.task.review', `[${task.id}] 已提交给 ${revMember?.id || task.reviewer} 交叉复核`, {
            taskId: task.id,
            reviewer: revMember?.id || task.reviewer,
            version: task.version,
        }, who);
        return task;
    }

    completeTask(taskId, { actor = '', summary = '', deliverables = [], reviewNote = '' } = {}) {
        const task = this.getTask(taskId);
        if (!task)
            throw new Error(`找不到任务 "${taskId}"`);
        const beforeReady = new Set(this.getReadyTasks().map(t => t.id));
        const who = String(actor || task.owner || 'captain').trim();
        const now = Date.now();
        task.status = 'completed';
        if (summary)
            task.resultSummary = clip(summary, 600);
        if (reviewNote)
            task.reviewNote = clip(reviewNote, 400);
        if (Array.isArray(deliverables) && deliverables.length)
            task.deliverables = [...new Set([...task.deliverables, ...deliverables.map(String).filter(Boolean)])].slice(0, 20);
        task.version += 1;
        task.finishedAt = now;
        task.updatedAt = now;
        const ownerMember = this.state.members.find(m => m.id === task.owner || m.name === task.owner);
        if (ownerMember) {
            ownerMember.completedCount = (ownerMember.completedCount || 0) + 1;
            ownerMember.status = 'idle';
            if (ownerMember.currentTaskId === task.id)
                ownerMember.currentTaskId = null;
            ownerMember.lastActiveAt = now;
        }
        const revMember = task.reviewer ? this.state.members.find(m => m.id === task.reviewer && m.currentTaskId === task.id) : null;
        if (revMember) {
            revMember.status = 'idle';
            revMember.currentTaskId = null;
            revMember.lastActiveAt = now;
        }
        const newlyUnblocked = this.getReadyTasks().filter(t => !beforeReady.has(t.id) && t.id !== task.id);
        this._save();
        this._emit('team.task.completed', `完成任务 [${task.id}] ${task.title}${newlyUnblocked.length ? ` · 解锁下游 ${newlyUnblocked.map(t => t.id).join(', ')}` : ''}`, {
            taskId: task.id,
            owner: task.owner,
            newlyUnblocked: newlyUnblocked.map(t => t.id),
            version: task.version,
        }, who);
        return { task, newlyUnblocked };
    }

    rejectTask(taskId, { reviewer = 'reviewer', reason = '' } = {}) {
        const task = this.getTask(taskId);
        if (!task)
            throw new Error(`找不到任务 "${taskId}"`);
        const now = Date.now();
        const prevOwner = task.owner;
        task.status = 'pending';
        task.owner = null;
        task.reviewNote = clip(reason || '复核未通过，需返工修订', 400);
        task.version += 1;
        task.updatedAt = now;
        for (const m of this.state.members) {
            if (m.currentTaskId === task.id) {
                m.status = 'idle';
                m.currentTaskId = null;
            }
        }
        this._save();
        this.sendMessage({
            from: reviewer,
            to: prevOwner || 'captain',
            kind: 'handoff',
            taskId: task.id,
            content: `任务 [${task.id}] 复核退回：${task.reviewNote}`,
        });
        this._emit('team.task.rejected', `复核退回 [${task.id}]：${task.reviewNote}`, {
            taskId: task.id,
            reviewer,
            version: task.version,
        }, reviewer, 'warn');
        return task;
    }

    failTask(taskId, { actor = '', reason = '' } = {}) {
        const task = this.getTask(taskId);
        if (!task)
            throw new Error(`找不到任务 "${taskId}"`);
        const who = String(actor || task.owner || 'captain').trim();
        task.status = 'failed';
        task.resultSummary = clip(reason || '任务执行失败', 500);
        task.version += 1;
        task.updatedAt = Date.now();
        for (const m of this.state.members) {
            if (m.currentTaskId === task.id) {
                m.status = 'blocked';
                m.currentTaskId = null;
            }
        }
        this._save();
        this.sendMessage({
            from: who,
            to: 'captain',
            kind: 'blocker',
            taskId: task.id,
            content: `任务 [${task.id}] 失败/阻塞：${task.resultSummary}`,
        });
        this._emit('team.task.failed', `任务 [${task.id}] 失败：${task.resultSummary}`, { taskId: task.id, reason: task.resultSummary }, who, 'error');
        return task;
    }

    /** 2.40.0：一键重置失败/阻塞任务为 pending，方便重新认领与派发 */
    retryTask(taskId, { reason = '' } = {}) {
        const task = this.getTask(taskId);
        if (!task)
            throw new Error(`找不到任务 "${taskId}"`);
        if (task.status === 'completed')
            throw new Error(`任务 "${task.id}" 已完成，无需重试`);
        task.status = 'pending';
        task.owner = null;
        if (reason)
            task.reviewNote = clip(reason, 300);
        task.version += 1;
        task.updatedAt = Date.now();
        for (const m of this.state.members) {
            if (m.currentTaskId === task.id) {
                m.status = 'idle';
                m.currentTaskId = null;
            }
        }
        this._save();
        this._emit('team.task.retried', `重置任务 [${task.id}] 为待就绪（v${task.version}）`, { taskId: task.id, version: task.version });
        return task;
    }

    /** 2.40.0：删除未完成的任务节点并清理下游悬空依赖 */
    deleteTask(taskId) {
        const idx = this.state.tasks.findIndex(t => t.id === String(taskId || '').trim());
        if (idx < 0)
            throw new Error(`找不到任务 "${taskId}"`);
        const [removed] = this.state.tasks.splice(idx, 1);
        for (const t of this.state.tasks) {
            if (Array.isArray(t.blockedBy) && t.blockedBy.includes(removed.id))
                t.blockedBy = t.blockedBy.filter(d => d !== removed.id);
        }
        for (const m of this.state.members) {
            if (m.currentTaskId === removed.id) {
                m.status = 'idle';
                m.currentTaskId = null;
            }
        }
        this._save();
        this._emit('team.task.deleted', `删除任务节点 [${removed.id}] ${removed.title}`, { taskId: removed.id });
        return removed;
    }

    /** 2.40.0：为派生子代理构建指定 DAG 任务的完整上下文（含已完成上游依赖产出与未读邮箱） */
    renderTaskAssignmentBrief(taskId, memberId = '') {
        const task = this.getTask(taskId);
        if (!task)
            return '';
        const byId = new Map(this.state.tasks.map(t => [t.id, t]));
        const lines = [
            `<team-task-assignment task_id="${task.id}" version="v${task.version}" role="${task.role}">`,
            `Assigned DAG Task: [${task.id}] ${task.title}`,
        ];
        if (task.description)
            lines.push(`Requirements: ${task.description}`);
        if (task.files?.length)
            lines.push(`Assigned Target Files (own exclusively; avoid editing files outside scope without coordinating): ${task.files.join(', ')}`);
        if (task.reviewNote)
            lines.push(`Previous Review Feedback (MUST address): ${task.reviewNote}`);
        if (task.blockedBy?.length) {
            const upstream = task.blockedBy.map(depId => {
                const d = byId.get(depId);
                if (!d) return null;
                const deliv = d.deliverables?.length ? ` · deliverables: ${d.deliverables.join(', ')}` : '';
                return `- [${d.id}] ${d.title} (${d.status}): ${d.resultSummary || '(no summary)'}${deliv}`;
            }).filter(Boolean);
            if (upstream.length)
                lines.push('', 'Completed Upstream Prerequisite Outputs:', ...upstream);
        }
        const who = memberId || task.role || 'teammate';
        const unread = this.readMailbox(who, { unreadOnly: true, limit: 6 });
        if (unread.length) {
            lines.push('', `Unread Mailbox Messages for ${who}:`, ...unread.map(m => `- [${m.kind}] ${m.from} → ${m.to}: ${clip(m.content, 200)}`));
        }
        lines.push('', 'When finished, summarize your concrete changes, verified files, and findings clearly. You may also call AgentTeam(action="send_message") to hand off notes to downstream teammates.', '</team-task-assignment>');
        return lines.join('\n');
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
                const deliv = t.deliverables?.length ? ` (${t.deliverables.join(', ')})` : '';
                const sum = `${t.resultSummary || '—'}${deliv}`.replace(/\|/g, '\\|');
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
        const members = (this.state.members || []).map(m => ({
            id: m.id,
            name: m.name,
            role: m.role,
            agentType: m.agentType,
            model: m.model,
            effort: m.effort,
        }));
        const tasks = includeTasks
            ? (this.state.tasks || []).map(t => ({
                id: t.id,
                title: t.title,
                description: t.description,
                role: t.role,
                agentType: t.agentType,
                blockedBy: [...(t.blockedBy || [])],
                files: [...(t.files || [])],
                priority: t.priority,
            }))
            : [];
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

    sendMessage({ from = 'captain', to = 'all', kind = 'info', content = '', taskId = '' } = {}) {
        const clean = redactSecrets(String(content ?? '').trim()).text;
        if (!clean)
            throw new Error('邮箱消息内容不能为空');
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
        this._save();
        this._emit('team.message', `[${msg.kind}] ${msg.from} → ${msg.to}：${clip(msg.content, 120)}`, {
            messageId: msg.id,
            from: msg.from,
            to: msg.to,
            kind: msg.kind,
            taskId: msg.taskId || '',
        }, msg.from);
        return msg;
    }

    readMailbox(recipient = 'captain', { unreadOnly = false, limit = 30, markAsRead = false } = {}) {
        const who = String(recipient || 'captain').trim();
        let list = this.state.messages.filter(m =>
            who === '*' || m.to === 'all' || m.to === who || (who === 'captain' && m.from !== 'captain')
        );
        if (unreadOnly)
            list = list.filter(m => !m.readBy.includes(who));
        const out = list.slice(-Math.max(1, Math.min(100, Number(limit) || 30)));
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
        if (!this.state.ralph)
            throw new Error('当前会话未初始化 Ralph 迭代循环，请先执行 ralph_init');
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
        if (!this.state.ralph)
            return null;
        this.state.ralph.status = 'stopped';
        this.state.ralph.finishedAt = Date.now();
        this._save();
        this._emit('ralph.stopped', `停止 Ralph 循环：${reason}`, { ralphId: this.state.ralph.id, reason }, 'captain', 'warn');
        return this.state.ralph;
    }

    /** 2.39.0：计算共享任务板 DAG 拓扑波次（Wave 0 → Wave 1 → ...）与关键路径深度 */
    computeDagWaves() {
        const tasks = this.state.tasks || [];
        if (!tasks.length)
            return { waves: [], edges: [], criticalPathDepth: 0 };
        const byId = new Map(tasks.map(t => [t.id, t]));
        const inDeg = new Map();
        const children = new Map();
        const edges = [];
        for (const t of tasks) {
            inDeg.set(t.id, 0);
            children.set(t.id, []);
        }
        for (const t of tasks) {
            for (const dep of t.blockedBy || []) {
                if (!byId.has(dep))
                    continue;
                inDeg.set(t.id, (inDeg.get(t.id) || 0) + 1);
                children.get(dep).push(t.id);
                edges.push({ from: dep, to: t.id, satisfied: byId.get(dep)?.status === 'completed' });
            }
        }
        const waves = [];
        let frontier = tasks.filter(t => (inDeg.get(t.id) || 0) === 0).map(t => t.id);
        const placed = new Set();
        while (frontier.length) {
            const waveIdx = waves.length;
            const waveTaskIds = [...frontier];
            waves.push({
                wave: waveIdx,
                taskIds: waveTaskIds,
            });
            for (const id of waveTaskIds)
                placed.add(id);
            const next = [];
            for (const id of waveTaskIds) {
                for (const cid of children.get(id) || []) {
                    const rem = (inDeg.get(cid) || 1) - 1;
                    inDeg.set(cid, rem);
                    if (rem === 0 && !placed.has(cid))
                        next.push(cid);
                }
            }
            frontier = next;
        }
        const remaining = tasks.filter(t => !placed.has(t.id)).map(t => t.id);
        if (remaining.length)
            waves.push({ wave: waves.length, taskIds: remaining });
        // 2.47.0：计算每个节点所处最长链深度并标出全局关键路径节点集合
        const waveOf = new Map();
        for (const w of waves) {
            for (const tid of w.taskIds)
                waveOf.set(tid, w.wave);
        }
        const tailDepth = new Map();
        for (let wi = waves.length - 1; wi >= 0; wi--) {
            for (const tid of waves[wi].taskIds) {
                let best = 0;
                for (const cid of children.get(tid) || [])
                    best = Math.max(best, 1 + (tailDepth.get(cid) || 0));
                tailDepth.set(tid, best);
            }
        }
        const criticalPathIds = waves.length > 0
            ? tasks.filter(t => (waveOf.get(t.id) || 0) + (tailDepth.get(t.id) || 0) + 1 === waves.length).map(t => t.id)
            : [];
        // 2.41.0：检测同一并行波次内尚未完成的任务是否声明了重叠目标文件（并发写冲突预警）
        const fileConflicts = [];
        for (const w of waves) {
            const fileMap = new Map();
            for (const tid of w.taskIds) {
                const t = byId.get(tid);
                if (!t || t.status === 'completed' || !t.files?.length)
                    continue;
                for (const fp of t.files) {
                    const key = fp.toLowerCase();
                    if (!fileMap.has(key))
                        fileMap.set(key, { file: fp, taskIds: [] });
                    fileMap.get(key).taskIds.push(tid);
                }
            }
            for (const entry of fileMap.values()) {
                if (entry.taskIds.length > 1)
                    fileConflicts.push({ wave: w.wave, file: entry.file, taskIds: entry.taskIds });
            }
        }
        return {
            waves,
            edges,
            criticalPathDepth: waves.length,
            criticalPathIds,
            fileConflicts,
        };
    }

    snapshot() {
        const readyIds = new Set(this.getReadyTasks().map(t => t.id));
        const tasks = this.state.tasks.map(t => ({
            ...t,
            ready: readyIds.has(t.id),
            unmetDeps: this.getBlockedReasons(t),
        }));
        const total = tasks.length;
        const completed = tasks.filter(t => t.status === 'completed').length;
        const inProgress = tasks.filter(t => t.status === 'in_progress').length;
        const review = tasks.filter(t => t.status === 'review').length;
        const failed = tasks.filter(t => t.status === 'failed' || t.status === 'blocked').length;
        const ready = readyIds.size;
        const waitingDeps = tasks.filter(t => t.status === 'pending' && !readyIds.has(t.id)).length;
        const unreadForCaptain = this.readMailbox('captain', { unreadOnly: true }).length;
        return {
            ...this.state,
            tasks,
            readyTaskIds: [...readyIds],
            dag: this.computeDagWaves(),
            stats: {
                total,
                ready,
                waitingDeps,
                inProgress,
                review,
                completed,
                failed,
                progressPct: total > 0 ? Math.round((completed / total) * 100) : 0,
                unreadForCaptain,
            },
        };
    }

    renderBoardPrompt({ memberId = 'captain', maxTasks = 24 } = {}) {
        const snap = this.snapshot();
        if (!snap.active && !snap.tasks.length && !snap.ralph)
            return '';
        const lines = [];
        if (snap.active) {
            lines.push(`## 协作团队：${snap.name}（${snap.preset} · 进度 ${snap.stats.completed}/${snap.stats.total} · ${snap.stats.progressPct}%）`);
            if (snap.goal)
                lines.push(`- 总目标：${snap.goal}`);
            lines.push(`- 队员：${snap.members.map(m => `${m.id}(${m.agentType}/${m.status}${m.currentTaskId ? `:${m.currentTaskId}` : ''})`).join(', ')}`);
        }
        if (snap.tasks.length) {
            lines.push('', '### 共享任务 DAG（CAS 认领需附 expected_version）');
            for (const t of snap.tasks.slice(0, maxTasks)) {
                const tag = t.ready ? 'READY' : t.status.toUpperCase();
                const deps = t.blockedBy.length ? ` deps=[${t.blockedBy.join(',')}]` : '';
                const own = t.owner ? ` owner=${t.owner}` : '';
                const fls = t.files?.length ? ` files=[${t.files.slice(0, 4).join(',')}]` : '';
                lines.push(`- [${t.id} v${t.version}] (${tag}, role=${t.role}/${t.agentType}${own}${deps}${fls}) ${t.title}${t.resultSummary ? ` — ${clip(t.resultSummary, 100)}` : ''}`);
            }
            if (snap.dag?.fileConflicts?.length) {
                lines.push('', '### ⚠ 同波次文件写冲突预警（请勿并发修改同一文件，建议加 blockedBy 串行化）');
                for (const c of snap.dag.fileConflicts.slice(0, 6))
                    lines.push(`- Wave ${c.wave + 1}: \`${c.file}\` 被 ${c.taskIds.join(' / ')} 同时声明`);
            }
        }
        const unread = this.readMailbox(memberId, { unreadOnly: true, limit: 8 });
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
