import { randomUUID } from 'node:crypto';

// The persisted form is an event log, not a second mutable projection. Replaying
// validation prevents stale/corrupt cached state from silently becoming truth.
export const FGS_LIMITS = Object.freeze({ events: 1200, reserve: 12, goals: 64, steps: 128, facts: 256, findings: 128, hints: 128, receipts: 256, spawnedTasks: 32, frontier: 256 });
const DEFAULTS = Object.freeze({ maxCycles: 6, phaseMaxSteps: 6, tokens: 50_000 });
const EXPLORATION_MODES = new Set(['reach', 'coverage']);
const FRONTIER_STATUSES = new Set(['untested', 'in_progress', 'tested_clean', 'vulnerable', 'blocked_partial', 'out_of_scope']);
const FRONTIER_CLOSED = new Set(['tested_clean', 'vulnerable', 'out_of_scope']);
const OVERBROAD_NEGATIVE_RE = /(?:无法访问|不可访问|禁止访问|完全封禁|彻底拦截|不存在漏洞|没有漏洞|无漏洞|已全部修复|均不可达|cannot\s+access|inaccessible|completely\s+blocked|not\s+vulnerable|no\s+vulnerabilit(?:y|ies)|unreachable|all\s+denied)/i;
const PARTIAL_BLOCK_STATUS_RE = /\b(?:401|403|405|429)\b|forbidden|unauthorized|method\s+not\s+allowed|access\s+denied/i;
const SCENARIOS = new Set([
    'default', 'external-pentest', 'internal-lateral', 'vuln-research', 'code-audit', 'crs-patch-loop',
    'sentinel-web-pentest', 'sentinel-attack-defense', 'sentinel-auto-ir', 'sentinel-business-model', 'sentinel-vuln-repro',
]);
const GUARD_PROFILES = new Set(['off', 'lab', 'redteam-strict']);
const clone = value => JSON.parse(JSON.stringify(value));
const fail = message => { throw new Error(`FGS: ${message}`); };
const terminal = new Set(['run.pause', 'run.interrupt', 'graph.invalidate', 'usage.add', 'step.finish']);
const closing = new Set(['run.pause', 'run.interrupt', 'graph.invalidate']);
const actors = {
    'hint.add': 'user', 'goal.confirm': 'user', 'orchestration.config': 'user', 'limits.extend': 'user',
    'run.start': 'controller', 'phase.start': 'controller', 'step.claim': 'controller', 'step.finish': 'controller',
    'step.seed': 'controller', 'step.prereview': 'controller',
    'usage.add': 'controller', 'receipt.add': 'controller', 'run.pause': 'controller', 'run.interrupt': 'controller', 'graph.invalidate': 'controller',
    'goal.add': 'decide', 'goal.retire': 'decide', 'step.add': 'decide', 'step.priority': 'decide', 'step.discard': 'decide', 'run.propose': 'decide',
    'step.propose': ['decide', 'execute', 'user'],
    'step.update': ['decide', 'user'],
    'step.draft': ['user', 'controller'],
    'step.review': ['user', 'controller'],
    'finding.retest': ['controller', 'user'],
    'task.spawned': ['controller', 'user'],
    'frontier.register': ['decide', 'execute', 'user', 'controller'],
    'frontier.update': ['decide', 'execute', 'user', 'controller'],
    'fact.add': 'execute', 'finding.add': 'execute',
};

function object(value, label, keys) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) fail(`${label} must be a plain object`);
    for (const k of Reflect.ownKeys(value)) {
        if (typeof k !== 'string' || k === '__proto__' || k === 'prototype' || k === 'constructor' || (keys && !keys.includes(k))) fail(`${label} has unsupported field ${String(k)}`);
        if (!Object.hasOwn(Object.getOwnPropertyDescriptor(value, k), 'value')) fail(`${label} must contain data values, not accessors`);
    }
    return value;
}
function text(value, label, max = 8000, empty = false) {
    if (typeof value !== 'string' || value.length > max || (!empty && !value.trim())) fail(`${label} must be ${empty ? 'a' : 'nonempty'} text of at most ${max} characters`);
    return value;
}
function integer(value, label, min = 0, max = Number.MAX_SAFE_INTEGER) {
    if (!Number.isSafeInteger(value) || value < min || value > max) fail(`${label} must be an integer in ${min}..${max}`);
    return value;
}
function boolean(value, label) {
    if (typeof value !== 'boolean') fail(`${label} must be a boolean`);
    return value;
}
function ids(value, label, max = 256) {
    if (!Array.isArray(value) || value.length > max) fail(`${label} must be an array of at most ${max} IDs`);
    value.forEach(v => text(v, label, 200));
    if (new Set(value).size !== value.length) fail(`${label} contains duplicate IDs`);
    return value;
}
function date(value) {
    if (typeof value !== 'string' || value.length > 40 || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) fail('invalid event timestamp');
}
function checkLoc(loc) {
    // Loc is application data: Windows/SSH location objects are preserved, not
    // turned into commands or used to reach a different project.
    const inspect = (v, depth = 0) => {
        if (depth > 4) fail('location is too deeply nested');
        if (v === null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) return;
        if (typeof v === 'string') { text(v, 'location', 4000, true); return; }
        object(v, 'location');
        for (const val of Object.values(v)) inspect(val, depth + 1);
    };
    inspect(loc);
    if (JSON.stringify(loc).length > 8000) fail('location is too large');
}
function limits(value) {
    object(value, 'limits', ['maxCycles', 'phaseMaxSteps', 'tokens']);
    const result = { ...DEFAULTS, ...value };
    integer(result.maxCycles, 'maxCycles', 1, 12);
    integer(result.phaseMaxSteps, 'phaseMaxSteps', 1, 12);
    integer(result.tokens, 'tokens', 1000, 200_000);
    return result;
}
export function normalizeOrchestration(value) {
    if (value === undefined) return undefined;
    object(value, 'orchestration', [
        'enabled', 'scenario', 'plannerTemplateId', 'plannerPrompt',
        'kickoffAgent', 'seedIntent', 'workerConcurrency',
        'intentReview', 'guardProfile', 'scopeAllowlist', 'minProofCount',
        'onFindingRules', 'onFindingAgent', 'spawnDepth', 'parentTask',
        'explorationMode', 'minCoverageRatio', 'compactView',
    ]);
    const scenario = value.scenario ?? 'default';
    if (!SCENARIOS.has(scenario)) fail(`unsupported scenario ${String(scenario)}`);
    const explorationMode = value.explorationMode ?? 'reach';
    if (!EXPLORATION_MODES.has(explorationMode)) fail(`unsupported explorationMode ${String(explorationMode)}`);
    const minCoverageRatio = integer(value.minCoverageRatio ?? 0, 'minCoverageRatio', 0, 100);
    const compactView = value.compactView !== undefined ? boolean(value.compactView, 'compactView') : true;
    const guardProfile = value.guardProfile ?? 'off';
    if (!GUARD_PROFILES.has(guardProfile)) fail(`unsupported guardProfile ${String(guardProfile)}`);
    const scopeAllowlistRaw = value.scopeAllowlist ?? [];
    if (!Array.isArray(scopeAllowlistRaw) || scopeAllowlistRaw.length > 32) fail('scopeAllowlist must be an array of at most 32 domains');
    const scopeAllowlist = [...new Set(scopeAllowlistRaw.map(s => text(s, 'scopeAllowlist item', 200).trim().toLowerCase()).filter(Boolean))];
    const minProofCount = integer(value.minProofCount ?? 0, 'minProofCount', 0, 20);
    const plannerTemplateId = text(value.plannerTemplateId ?? '', 'plannerTemplateId', 200, true).trim();
    const plannerPrompt = text(value.plannerPrompt ?? '', 'plannerPrompt', 16_000, true);
    const kickoffAgent = text(value.kickoffAgent ?? '', 'kickoffAgent', 120, true).trim();
    const seedIntent = text(value.seedIntent ?? '', 'seedIntent', 8000, true).trim();
    const workerConcurrency = integer(value.workerConcurrency ?? 1, 'workerConcurrency', 0, 16);
    const reviewRaw = value.intentReview ?? { enabled: false, reviewAuto: false };
    object(reviewRaw, 'intentReview', ['enabled', 'reviewAuto']);
    const intentReview = {
        enabled: boolean(reviewRaw.enabled ?? false, 'intentReview.enabled'),
        reviewAuto: boolean(reviewRaw.reviewAuto ?? false, 'intentReview.reviewAuto'),
    };
    const onFindingAgent = text(value.onFindingAgent ?? '', 'onFindingAgent', 120, true).trim();
    const spawnDepth = integer(value.spawnDepth ?? 0, 'spawnDepth', 0, 4);
    const rulesRaw = value.onFindingRules ?? [];
    if (!Array.isArray(rulesRaw) || rulesRaw.length > 16) fail('onFindingRules must be an array of at most 16 rules');
    const onFindingRules = rulesRaw.map((rule, idx) => {
        object(rule, `onFindingRules[${idx}]`, [
            'id', 'name', 'match', 'targetScenario', 'plannerTemplateId', 'plannerPrompt',
            'kickoffAgent', 'seedIntent', 'workerConcurrency', 'reviewEnabled', 'enabled',
        ]);
        const targetScenario = rule.targetScenario ?? 'internal-lateral';
        if (!SCENARIOS.has(targetScenario)) fail(`unsupported rule targetScenario ${String(targetScenario)}`);
        return {
            id: text(rule.id ?? `rule-${idx + 1}`, 'rule.id', 120),
            name: text(rule.name ?? 'Finding 自动编排规则', 'rule.name', 200),
            match: text(rule.match, 'rule.match', 500),
            targetScenario,
            plannerTemplateId: text(rule.plannerTemplateId ?? '', 'rule.plannerTemplateId', 200, true).trim(),
            plannerPrompt: text(rule.plannerPrompt ?? '', 'rule.plannerPrompt', 16_000, true),
            kickoffAgent: text(rule.kickoffAgent ?? '', 'rule.kickoffAgent', 120, true).trim(),
            seedIntent: text(rule.seedIntent ?? '', 'rule.seedIntent', 8000, true).trim(),
            workerConcurrency: integer(rule.workerConcurrency ?? 1, 'rule.workerConcurrency', 0, 16),
            reviewEnabled: boolean(rule.reviewEnabled ?? false, 'rule.reviewEnabled'),
            enabled: boolean(rule.enabled ?? true, 'rule.enabled'),
        };
    });
    let parentTask = null;
    if (value.parentTask !== undefined && value.parentTask !== null) {
        object(value.parentTask, 'parentTask', ['sessionId', 'findingId', 'findingTitle', 'scenarioFrom']);
        parentTask = {
            sessionId: text(value.parentTask.sessionId, 'parentTask.sessionId', 200),
            findingId: text(value.parentTask.findingId ?? '', 'parentTask.findingId', 200, true),
            findingTitle: text(value.parentTask.findingTitle ?? '', 'parentTask.findingTitle', 500, true),
            scenarioFrom: text(value.parentTask.scenarioFrom ?? 'default', 'parentTask.scenarioFrom', 80, true),
        };
    }
    const implicitEnabled = scenario !== 'default'
        || guardProfile !== 'off'
        || scopeAllowlist.length > 0
        || minProofCount > 0
        || Boolean(plannerPrompt.trim())
        || Boolean(kickoffAgent)
        || Boolean(seedIntent)
        || workerConcurrency !== 1
        || intentReview.enabled
        || intentReview.reviewAuto
        || Boolean(onFindingAgent)
        || onFindingRules.some(r => r.enabled)
        || Boolean(parentTask)
        || explorationMode !== 'reach'
        || minCoverageRatio > 0
        || value.compactView === false;
    const enabled = value.enabled !== undefined ? boolean(value.enabled, 'orchestration.enabled') || implicitEnabled : implicitEnabled;
    if (!enabled) return undefined;
    return {
        enabled: true,
        scenario,
        plannerTemplateId,
        plannerPrompt,
        kickoffAgent,
        seedIntent,
        workerConcurrency,
        intentReview,
        guardProfile,
        scopeAllowlist,
        minProofCount,
        onFindingAgent,
        onFindingRules,
        spawnDepth,
        parentTask,
        explorationMode,
        minCoverageRatio,
        compactView,
    };
}
function defaultOrchestration() {
    return {
        enabled: true,
        scenario: 'default',
        plannerTemplateId: '',
        plannerPrompt: '',
        kickoffAgent: '',
        seedIntent: '',
        workerConcurrency: 1,
        intentReview: { enabled: false, reviewAuto: false },
        guardProfile: 'off',
        scopeAllowlist: [],
        minProofCount: 0,
        onFindingAgent: '',
        onFindingRules: [],
        spawnDepth: 0,
        parentTask: null,
        explorationMode: 'reach',
        minCoverageRatio: 0,
        compactView: true,
    };
}

function normalizeFactScope(raw) {
    if (raw === undefined || raw === null) return null;
    object(raw, 'fact.scope', ['target', 'identity', 'condition', 'rawStatus', 'untestedHints']);
    const out = {};
    if (raw.target !== undefined) {
        const s = text(raw.target, 'scope.target', 400, true).trim();
        if (s) out.target = s;
    }
    if (raw.identity !== undefined) {
        const s = text(raw.identity, 'scope.identity', 160, true).trim();
        if (s) out.identity = s;
    }
    if (raw.condition !== undefined) {
        const s = text(raw.condition, 'scope.condition', 400, true).trim();
        if (s) out.condition = s;
    }
    if (raw.rawStatus !== undefined) {
        const s = text(raw.rawStatus, 'scope.rawStatus', 80, true).trim();
        if (s) out.rawStatus = s;
    }
    if (raw.untestedHints !== undefined) {
        if (!Array.isArray(raw.untestedHints) || raw.untestedHints.length > 12) fail('scope.untestedHints must be an array of at most 12 strings');
        const hints = [...new Set(raw.untestedHints.map(h => text(h, 'scope.untestedHints item', 200).trim()).filter(Boolean))];
        if (hints.length) out.untestedHints = hints;
    }
    return Object.keys(out).length ? out : null;
}

/**
 * CyberRadix 事实保真检测：识别未限定身份/条件的宽泛否定表述（如把单身份 403 压缩成「该接口无法访问」），
 * 防止后续 Planner/Worker 误剪枝尚未验证的身份、HTTP 方法与路径。
 */
export function detectOverbroadFactClaim(factText = '', scope = null) {
    const raw = String(factText ?? '').trim();
    if (!raw) return null;
    const hasIdentity = Boolean(scope?.identity);
    const hasCondition = Boolean(scope?.condition || scope?.rawStatus);
    const partialStatus = PARTIAL_BLOCK_STATUS_RE.test(`${raw} ${scope?.rawStatus ?? ''}`);
    const overbroad = OVERBROAD_NEGATIVE_RE.test(raw);
    if (overbroad && (!hasIdentity || !hasCondition)) {
        return '该事实包含宽泛否定表述但未完整限定 scope（identity / condition），仅代表本次请求条件下的观察，请勿据此直接排除其他身份、HTTP 方法或路径。';
    }
    if (partialStatus && !hasIdentity) {
        return '检测到 401/403/405/429 等局部受限响应但未记录 scope.identity，建议补充测试身份与 untestedHints，防止误判为全角色不可达。';
    }
    if (overbroad && partialStatus && !(scope?.untestedHints?.length)) {
        return '401/403/405/429 仅表明当前身份或方法受拒；建议在 scope.untestedHints 标注待验角色/方法并在覆盖前沿标记为 blocked_partial。';
    }
    return null;
}

function normalizeFrontierKey({ key, method, endpoint, identity, dimension }) {
    if (key && String(key).trim()) return String(key).trim().toLowerCase().slice(0, 300);
    const m = String(method || 'ANY').trim().toUpperCase().slice(0, 16) || 'ANY';
    const ep = String(endpoint || '').trim().slice(0, 180);
    const id = String(identity || 'any').trim().toLowerCase().slice(0, 48) || 'any';
    const dim = String(dimension || 'general').trim().toLowerCase().slice(0, 48) || 'general';
    return `${m} ${ep}::${id}::${dim}`.toLowerCase().slice(0, 300);
}

/**
 * CyberRadix Active SLAM 覆盖率统计：显式区分已闭合（tested_clean / vulnerable / out_of_scope）
 * 与未闭合盲区（untested / in_progress / blocked_partial）。
 */
export function fgsCoverageStats(view) {
    const cells = (Array.isArray(view?.frontier) ? view.frontier : []).filter(c => !c.stale);
    const counts = { untested: 0, in_progress: 0, tested_clean: 0, vulnerable: 0, blocked_partial: 0, out_of_scope: 0 };
    const byModule = {};
    const byIdentity = {};
    const blindSpots = [];
    const blockedPartialItems = [];
    for (const c of cells) {
        const st = FRONTIER_STATUSES.has(c.status) ? c.status : 'untested';
        counts[st]++;
        const mod = c.module || 'default';
        byModule[mod] ??= { total: 0, closed: 0, vulnerable: 0, blockedPartial: 0 };
        byModule[mod].total++;
        if (FRONTIER_CLOSED.has(st)) byModule[mod].closed++;
        if (st === 'vulnerable') byModule[mod].vulnerable++;
        if (st === 'blocked_partial') byModule[mod].blockedPartial++;
        const ident = c.identity || 'any';
        byIdentity[ident] ??= { total: 0, closed: 0, blockedPartial: 0 };
        byIdentity[ident].total++;
        if (FRONTIER_CLOSED.has(st)) byIdentity[ident].closed++;
        if (st === 'blocked_partial') byIdentity[ident].blockedPartial++;
        if (!FRONTIER_CLOSED.has(st)) {
            const brief = {
                id: c.id, key: c.key, module: c.module || '', method: c.method || 'ANY',
                endpoint: c.endpoint, identity: c.identity || 'any', dimension: c.dimension || 'general',
                status: st, priority: c.priority ?? 0, ...(c.note ? { note: c.note.slice(0, 140) } : {}),
            };
            blindSpots.push(brief);
            if (st === 'blocked_partial') blockedPartialItems.push(brief);
        }
    }
    blindSpots.sort((a, b) => (a.status === 'blocked_partial' ? -1 : b.status === 'blocked_partial' ? 1 : 0) || (b.priority - a.priority));
    const total = cells.length;
    const closed = counts.tested_clean + counts.vulnerable + counts.out_of_scope;
    const ratioPct = total === 0 ? 0 : Math.round((closed / total) * 1000) / 10;
    const scopeWarnings = (Array.isArray(view?.facts) ? view.facts : [])
        .filter(f => !f.stale && f.scopeWarning)
        .map(f => ({ id: f.id, text: String(f.text || '').slice(0, 140), warning: f.scopeWarning, ...(f.scope ? { scope: f.scope } : {}) }));
    return {
        mode: view?.orchestration?.explorationMode ?? 'reach',
        minCoverageRatio: view?.orchestration?.minCoverageRatio ?? 0,
        total,
        closed,
        untested: counts.untested,
        inProgress: counts.in_progress,
        blockedPartial: counts.blocked_partial,
        testedClean: counts.tested_clean,
        vulnerable: counts.vulnerable,
        outOfScope: counts.out_of_scope,
        ratioPct,
        byModule,
        byIdentity,
        blindSpots,
        blockedPartialItems,
        scopeWarnings,
    };
}
function capacity(v, key) { if (v[key].length >= FGS_LIMITS[key]) fail(`${key} capacity reached; pause and create a new exploration`); }
function find(v, key, id) { text(id, `${key} id`, 200); const item = v[key].find(x => x.id === id); if (!item) fail(`unknown ${key} ID ${id}`); return item; }
function active(v, e, allow = ['running']) {
    if (!allow.includes(v.status) || !e.runId || v.runId !== e.runId) fail('stale or inactive run');
}
function claimed(v, e) {
    active(v, e);
    if (v.phase !== 'execute') fail('Execute phase required');
    const step = find(v, 'steps', e.stepId);
    if (step.status !== 'running' || step.runId !== e.runId || step.claimToken !== e.claimToken) fail('stale or invalid step claim');
    return step;
}
function cancelRunning(v, reason, status = 'cancelled') {
    for (const step of v.steps) if (step.status === 'running') { step.status = status; step.reason = reason; }
}
function payload(e, keys) { return object(e.payload, `${e.type} payload`, keys); }

function applyProjection(v, e) {
    const expectedActor = actors[e.type];
    const actorOk = Array.isArray(expectedActor) ? expectedActor.includes(e.actor) : expectedActor === e.actor;
    if (!expectedActor || !actorOk) fail('invalid event type or actor');
    if (e.actor === 'decide') {
        active(v, e);
        if (v.phase !== 'decide') fail('Decide phase required');
    }
    if (e.actor === 'execute') claimed(v, e);
    switch (e.type) {
        case 'orchestration.config': {
            const p = payload(e, ['workerConcurrency', 'reviewEnabled', 'reviewAuto', 'guardProfile', 'scopeAllowlist', 'minProofCount', 'onFindingAgent', 'explorationMode', 'minCoverageRatio', 'compactView']);
            v.orchestration ??= defaultOrchestration();
            if (p.workerConcurrency !== undefined) v.orchestration.workerConcurrency = integer(p.workerConcurrency, 'workerConcurrency', 0, 16);
            if (p.reviewEnabled !== undefined) v.orchestration.intentReview.enabled = boolean(p.reviewEnabled, 'reviewEnabled');
            if (p.reviewAuto !== undefined) v.orchestration.intentReview.reviewAuto = boolean(p.reviewAuto, 'reviewAuto');
            if (p.guardProfile !== undefined) {
                if (!GUARD_PROFILES.has(p.guardProfile)) fail(`unsupported guardProfile ${String(p.guardProfile)}`);
                v.orchestration.guardProfile = p.guardProfile;
            }
            if (p.scopeAllowlist !== undefined) {
                if (!Array.isArray(p.scopeAllowlist) || p.scopeAllowlist.length > 32) fail('scopeAllowlist must be an array of at most 32 domains');
                v.orchestration.scopeAllowlist = [...new Set(p.scopeAllowlist.map(s => text(s, 'scopeAllowlist item', 200).trim().toLowerCase()).filter(Boolean))];
            }
            if (p.minProofCount !== undefined) v.orchestration.minProofCount = integer(p.minProofCount, 'minProofCount', 0, 20);
            if (p.onFindingAgent !== undefined) v.orchestration.onFindingAgent = text(p.onFindingAgent, 'onFindingAgent', 120, true).trim();
            if (p.explorationMode !== undefined) {
                if (!EXPLORATION_MODES.has(p.explorationMode)) fail(`unsupported explorationMode ${String(p.explorationMode)}`);
                v.orchestration.explorationMode = p.explorationMode;
            }
            if (p.minCoverageRatio !== undefined) v.orchestration.minCoverageRatio = integer(p.minCoverageRatio, 'minCoverageRatio', 0, 100);
            if (p.compactView !== undefined) v.orchestration.compactView = boolean(p.compactView, 'compactView');
            v.orchestration.enabled = true;
            break;
        }
        case 'limits.extend': {
            const p = payload(e, ['maxCycles', 'phaseMaxSteps', 'tokens']);
            if (v.status === 'running') fail('pause run before extending exploration limits');
            if (p.maxCycles !== undefined) v.limits.maxCycles = integer(p.maxCycles, 'maxCycles', v.limits.maxCycles, 24);
            if (p.phaseMaxSteps !== undefined) v.limits.phaseMaxSteps = integer(p.phaseMaxSteps, 'phaseMaxSteps', 1, 16);
            if (p.tokens !== undefined) v.limits.tokens = integer(p.tokens, 'tokens', v.limits.tokens, 500_000);
            if (v.status === 'confirmed' || v.status === 'awaiting_confirmation') {
                v.status = 'paused'; v.phase = null; v.goalProof = null;
                v.reason = '已扩容探索轮次/预算上限，可补充目标或继续探索';
            }
            break;
        }
        case 'hint.add': {
            const p = payload(e, ['text', 'messageRef']);
            text(p.text, 'hint text', 24_000); capacity(v, 'hints');
            if (p.messageRef !== undefined) text(p.messageRef, 'messageRef', 200);
            v.hints.push({ id: e.id, text: p.text, ...(p.messageRef === undefined ? {} : { messageRef: p.messageRef }), at: e.at, stale: false });
            if (v.status === 'confirmed' || v.status === 'awaiting_confirmation') { v.status = 'paused'; v.phase = null; v.goalProof = null; v.reason = '新增用户提示，需重新审阅后继续'; }
            break;
        }
        case 'goal.confirm':
            payload(e, []);
            if (v.status !== 'awaiting_confirmation') fail('only a proposed completion can be confirmed');
            v.status = 'confirmed'; v.phase = null; v.reason = '用户确认完成；不是自动真实性验收';
            break;
        case 'run.start':
            payload(e, []);
            text(e.runId, 'runId', 200);
            if (!['idle', 'paused'].includes(v.status)) fail('run is already active or completed');
            if (v.usage.accountingIncomplete) fail('usage accounting incomplete; cannot safely resume this exploration');
            if (v.usage.tokens >= v.limits.tokens || v.usage.cycles >= v.limits.maxCycles) fail('cumulative exploration budget exhausted');
            if (v._runIds.has(e.runId)) fail('runId must be unique');
            v._runIds.add(e.runId);
            v.runId = e.runId; v.status = 'running'; v.phase = null; v.reason = '';
            break;
        case 'phase.start': {
            const p = payload(e, ['phase']); active(v, e);
            if (!['decide', 'execute'].includes(p.phase)) fail('invalid phase');
            if (p.phase === 'decide' && v.steps.some(s => s.status === 'running')) fail('finish claimed step before Decide');
            v.phase = p.phase; break;
        }
        case 'goal.add': {
            const p = payload(e, ['text', 'parentId']); text(p.text, 'goal text'); capacity(v, 'goals');
            const parent = find(v, 'goals', p.parentId);
            if (parent.status !== 'active') fail('parent goal is retired');
            v.goals.push({ id: e.id, text: p.text, parentId: p.parentId, status: 'active' }); break;
        }
        case 'goal.retire': {
            const p = payload(e, ['goalId']); const goal = find(v, 'goals', p.goalId);
            if (goal.parentId === null) fail('root goal cannot be retired');
            if (goal.status !== 'active') fail('goal already retired');
            const retired = new Set([goal.id]);
            for (const item of v.goals) if (retired.has(item.id) || retired.has(item.parentId)) { item.status = 'retired'; retired.add(item.id); }
            for (const step of v.steps) if (retired.has(step.goalId) && (step.status === 'pending' || step.status === 'proposed')) { step.status = 'discarded'; step.reason = '所属子目标已废弃'; }
            break;
        }
        case 'step.seed': {
            const p = payload(e, ['text', 'goalId', 'executor', 'priority']);
            active(v, e);
            if (v.kickoffSeeded) fail('kickoff seed intent already created');
            text(p.text, 'seed step text'); capacity(v, 'steps');
            const goal = find(v, 'goals', p.goalId); if (goal.status !== 'active') fail('step goal is retired');
            const executor = p.executor !== undefined ? text(p.executor, 'executor', 120, true).trim() : '';
            const priority = integer(p.priority ?? 1000, 'priority', -1000, 1000);
            v.kickoffSeeded = true;
            v.steps.push({
                id: e.id, text: p.text, goalId: goal.id, factIds: [], priority,
                status: 'pending', isKickoff: true,
                ...(executor ? { executor } : {}),
            });
            break;
        }
        case 'step.add': {
            const p = payload(e, ['text', 'goalId', 'factIds', 'priority', 'executor', 'requireReview']);
            text(p.text, 'step text'); capacity(v, 'steps');
            const goal = find(v, 'goals', p.goalId); if (goal.status !== 'active') fail('step goal is retired');
            const refs = ids(p.factIds ?? [], 'factIds');
            for (const id of refs) if (find(v, 'facts', id).stale) fail('cannot derive a step from stale facts');
            const priority = integer(p.priority ?? 0, 'priority', -1000, 1000);
            const executor = p.executor !== undefined ? text(p.executor, 'executor', 120, true).trim() : '';
            if (p.requireReview !== undefined) boolean(p.requireReview, 'requireReview');
            const gated = Boolean(v.orchestration?.intentReview?.enabled || p.requireReview);
            v.steps.push({
                id: e.id, text: p.text, goalId: goal.id, factIds: [...refs], priority,
                status: gated ? 'proposed' : 'pending',
                ...(executor ? { executor } : {}),
            });
            break;
        }
        case 'step.propose': {
            const p = payload(e, ['text', 'goalId', 'factIds', 'priority', 'executor', 'rationale']);
            text(p.text, 'step text'); capacity(v, 'steps');
            const goal = find(v, 'goals', p.goalId); if (goal.status !== 'active') fail('step goal is retired');
            const refs = ids(p.factIds ?? [], 'factIds');
            for (const id of refs) if (find(v, 'facts', id).stale) fail('cannot derive a step from stale facts');
            const priority = integer(p.priority ?? 0, 'priority', -1000, 1000);
            const executor = p.executor !== undefined ? text(p.executor, 'executor', 120, true).trim() : '';
            const rationale = p.rationale !== undefined ? text(p.rationale, 'rationale', 2000, true).trim() : '';
            v.orchestration ??= defaultOrchestration();
            v.steps.push({
                id: e.id, text: p.text, goalId: goal.id, factIds: [...refs], priority,
                status: 'proposed', proposedBy: e.actor,
                ...(executor ? { executor } : {}),
                ...(rationale ? { rationale } : {}),
            });
            break;
        }
        case 'step.prereview': {
            const p = payload(e, ['stepId', 'verdict', 'relevance', 'risk', 'executorFit', 'suggestedExecutor', 'narrowedHint', 'summary']);
            if (e.runId) active(v, e, ['running', 'paused', 'idle']);
            const step = find(v, 'steps', p.stepId);
            if (step.status !== 'proposed') fail('only proposed steps can receive pre-review');
            if (!['approve', 'reject', 'discuss'].includes(p.verdict)) fail('invalid pre-review verdict');
            if (!['high', 'medium', 'low'].includes(p.relevance)) fail('invalid pre-review relevance');
            if (!['low', 'medium', 'high'].includes(p.risk)) fail('invalid pre-review risk');
            if (!['good', 'suboptimal', 'fallback'].includes(p.executorFit)) fail('invalid pre-review executorFit');
            text(p.summary, 'summary', 2000);
            const suggestedExecutor = p.suggestedExecutor !== undefined ? text(p.suggestedExecutor, 'suggestedExecutor', 120, true).trim() : '';
            const narrowedHint = p.narrowedHint !== undefined ? text(p.narrowedHint, 'narrowedHint', 1000, true).trim() : '';
            step.preReview = {
                verdict: p.verdict, relevance: p.relevance, risk: p.risk, executorFit: p.executorFit,
                summary: p.summary,
                ...(suggestedExecutor ? { suggestedExecutor } : {}),
                ...(narrowedHint ? { narrowedHint } : {}),
                at: e.at,
            };
            break;
        }
        case 'step.draft': {
            const p = payload(e, ['stepId', 'userMessage', 'reply', 'proposedText', 'proposedExecutor', 'proposedPriority']);
            if (e.actor === 'controller' && e.runId) active(v, e, ['running', 'paused', 'idle']);
            const step = find(v, 'steps', p.stepId);
            if (step.status !== 'proposed') fail('only proposed steps support review discussion');
            const userMessage = p.userMessage !== undefined ? text(p.userMessage, 'userMessage', 4000, true).trim() : '';
            const reply = text(p.reply, 'reply', 4000);
            const proposedText = p.proposedText !== undefined ? text(p.proposedText, 'proposedText', 8000, true).trim() : '';
            const proposedExecutor = p.proposedExecutor !== undefined ? text(p.proposedExecutor, 'proposedExecutor', 120, true).trim() : undefined;
            const proposedPriority = p.proposedPriority !== undefined ? integer(p.proposedPriority, 'proposedPriority', -1000, 1000) : undefined;
            step.discussions ??= [];
            if (step.discussions.length >= 24) step.discussions.shift();
            step.discussions.push({ ...(userMessage ? { userMessage } : {}), reply, at: e.at });
            if (proposedText || proposedExecutor !== undefined || proposedPriority !== undefined) {
                step.pendingRevision = {
                    text: proposedText || step.text,
                    executor: proposedExecutor !== undefined ? proposedExecutor : (step.executor ?? ''),
                    priority: proposedPriority !== undefined ? proposedPriority : step.priority,
                    reply,
                    at: e.at,
                };
            }
            break;
        }
        case 'step.review': {
            const p = payload(e, ['stepId', 'decision', 'reason', 'executor', 'text', 'priority', 'by']);
            if (e.actor === 'controller') {
                active(v, e);
                if (p.by !== 'review_auto' || !v.orchestration?.intentReview?.reviewAuto) fail('controller review requires review_auto enabled');
            }
            const step = find(v, 'steps', p.stepId);
            if (step.status !== 'proposed') fail('only proposed steps can be reviewed');
            if (!['approve', 'reject', 'revise'].includes(p.decision)) fail('invalid review decision');
            const by = p.by !== undefined ? text(p.by, 'by', 40) : (e.actor === 'user' ? 'human' : 'review_auto');
            if (p.text !== undefined) step.text = text(p.text, 'text', 8000);
            if (p.executor !== undefined) {
                const exec = text(p.executor, 'executor', 120, true).trim();
                if (exec) step.executor = exec;
                else delete step.executor;
            }
            if (p.priority !== undefined) step.priority = integer(p.priority, 'priority', -1000, 1000);
            if (p.decision === 'approve') {
                if (find(v, 'goals', step.goalId).status !== 'active') fail('cannot approve step under retired goal');
                const reason = p.reason !== undefined ? text(p.reason, 'reason', 4000, true).trim() : '';
                step.status = 'pending';
                step.reviewedBy = by;
                step.reviewedAt = e.at;
                if (reason) step.reviewReason = reason;
                delete step.pendingRevision;
            } else if (p.decision === 'reject') {
                const reason = text(p.reason, 'reject reason', 4000).trim();
                step.status = 'rejected';
                step.reason = reason;
                step.reviewReason = reason;
                step.reviewedBy = by;
                step.reviewedAt = e.at;
                delete step.pendingRevision;
            } else {
                const reason = p.reason !== undefined ? text(p.reason, 'reason', 4000, true).trim() : '';
                if (reason) step.reviewReason = reason;
                delete step.pendingRevision;
                delete step.preReview;
            }
            break;
        }
        case 'step.update': {
            const p = payload(e, ['stepId', 'status', 'priority', 'executor', 'reason']);
            const step = find(v, 'steps', p.stepId);
            if (!['pending', 'proposed'].includes(step.status)) fail('only pending or proposed steps can be updated');
            if (p.priority !== undefined) step.priority = integer(p.priority, 'priority', -1000, 1000);
            if (p.executor !== undefined) {
                const exec = text(p.executor, 'executor', 120, true).trim();
                if (exec) step.executor = exec;
                else delete step.executor;
            }
            if (p.status !== undefined) {
                if (!['pending', 'proposed', 'discarded'].includes(p.status)) fail('unsupported target status in step.update');
                if (step.status === 'proposed' && p.status === 'pending' && e.actor !== 'user'
                    && v.orchestration?.intentReview?.enabled && !v.orchestration?.intentReview?.reviewAuto) {
                    fail('proposed step requires human approval before becoming pending');
                }
                step.status = p.status;
                if (p.reason !== undefined) step.reason = text(p.reason, 'reason', 8000, true);
            }
            break;
        }
        case 'step.priority': {
            const p = payload(e, ['stepId', 'priority']); const step = find(v, 'steps', p.stepId);
            if (step.status !== 'pending') fail('only pending steps can be prioritized');
            step.priority = integer(p.priority, 'priority', -1000, 1000); break;
        }
        case 'step.discard': {
            const p = payload(e, ['stepId', 'reason']); const step = find(v, 'steps', p.stepId);
            if (step.status !== 'pending' && step.status !== 'proposed') fail('only pending steps can be discarded');
            if (p.reason !== undefined) text(p.reason, 'reason', 8000, true);
            step.status = 'discarded'; step.reason = p.reason ?? ''; break;
        }
        case 'step.claim': {
            const p = payload(e, ['stepId', 'claimToken', 'executedBy', 'executedByLabel', 'fallbackFrom', 'fallbackReason']);
            active(v, e);
            const step = find(v, 'steps', p.stepId); text(p.claimToken, 'claimToken', 200);
            const maxClaims = Math.max(1, v.orchestration?.workerConcurrency ?? 1);
            const runningCount = v.steps.filter(s => s.status === 'running').length;
            if (step.status !== 'pending' || runningCount >= maxClaims) {
                fail(maxClaims === 1 ? 'step is not available for a serial claim' : 'step is not available or worker concurrency limit reached');
            }
            if (v._claimTokens.has(p.claimToken)) fail('claimToken must be unique');
            if (find(v, 'goals', step.goalId).status !== 'active' || step.factIds.some(id => find(v, 'facts', id).stale)) fail('step references invalidated context');
            v._claimTokens.add(p.claimToken);
            step.status = 'running'; step.runId = e.runId; step.claimToken = p.claimToken;
            if (p.executedBy !== undefined) step.executedBy = text(p.executedBy, 'executedBy', 120);
            if (p.executedByLabel !== undefined) step.executedByLabel = text(p.executedByLabel, 'executedByLabel', 160);
            if (p.fallbackFrom !== undefined) step.fallbackFrom = text(p.fallbackFrom, 'fallbackFrom', 120);
            if (p.fallbackReason !== undefined) step.fallbackReason = text(p.fallbackReason, 'fallbackReason', 500);
            break;
        }
        case 'receipt.add': {
            const step = claimed(v, e); const p = payload(e, ['tool', 'callId', 'ok', 'summary', 'sha256']); capacity(v, 'receipts');
            text(p.tool, 'tool', 200); text(p.callId, 'callId', 200); text(p.summary, 'summary', 2000, true);
            if (['FGSRead', 'FGSPlan', 'submit_fact', 'submit_finding', 'list_intents', 'set_intent_status', 'add_review_intent', 'spawn_task', 'frontier_register', 'frontier_update', 'frontier_status'].includes(p.tool)) fail('graph writes are not world-tool evidence');
            if (typeof p.ok !== 'boolean' || typeof p.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(p.sha256)) fail('invalid receipt result or digest');
            if (v.receipts.some(r => r.runId === e.runId && r.callId === p.callId)) fail('duplicate tool receipt');
            v.receipts.push({
                id: e.id, tool: p.tool, callId: p.callId, runId: e.runId, stepId: step.id,
                ok: p.ok, summary: p.summary, sha256: p.sha256.toLowerCase(),
                ...(step.executedBy ? { executedBy: step.executedBy } : {}),
            });
            break;
        }
        case 'fact.add': {
            const step = claimed(v, e); const p = payload(e, ['text', 'receiptIds', 'scope']); text(p.text, 'fact text'); capacity(v, 'facts');
            const refs = ids(p.receiptIds, 'receiptIds'); if (!refs.length) fail('fact requires actual receipt references');
            for (const id of refs) { const r = find(v, 'receipts', id); if (r.stepId !== step.id || r.runId !== e.runId) fail('receipt is outside this execution claim'); }
            const scope = normalizeFactScope(p.scope);
            const scopeWarning = detectOverbroadFactClaim(p.text, scope);
            v.facts.push({
                id: e.id, text: p.text, stepId: step.id, receiptIds: [...refs], sourceStatus: 'recorded', stale: false,
                ...(scope ? { scope } : {}),
                ...(scopeWarning ? { scopeWarning } : {}),
                _rev: v.revision + 1,
            });
            break;
        }
        case 'frontier.register': {
            const p = payload(e, ['key', 'module', 'method', 'endpoint', 'identity', 'dimension', 'priority', 'note']);
            if (e.actor === 'controller' && e.runId) active(v, e, ['running', 'paused', 'idle', 'awaiting_confirmation']);
            const endpoint = p.endpoint !== undefined ? text(p.endpoint, 'frontier.endpoint', 300, true).trim() : '';
            const rawKey = p.key !== undefined ? text(p.key, 'frontier.key', 300, true).trim() : '';
            if (!endpoint && !rawKey) fail('frontier.register requires endpoint or key');
            const method = p.method !== undefined ? text(p.method, 'frontier.method', 16, true).trim().toUpperCase() : 'ANY';
            const mod = p.module !== undefined ? text(p.module, 'frontier.module', 120, true).trim() : '';
            const identity = p.identity !== undefined ? text(p.identity, 'frontier.identity', 120, true).trim() : 'any';
            const dimension = p.dimension !== undefined ? text(p.dimension, 'frontier.dimension', 120, true).trim() : 'general';
            const priority = integer(p.priority ?? 0, 'frontier.priority', -1000, 1000);
            const note = p.note !== undefined ? text(p.note, 'frontier.note', 1000, true).trim() : '';
            const key = normalizeFrontierKey({ key: rawKey, method, endpoint: endpoint || rawKey, identity, dimension });
            const existing = v.frontier.find(c => !c.stale && c.key === key);
            if (existing) {
                if (mod) existing.module = mod;
                if (p.priority !== undefined) existing.priority = priority;
                if (note) existing.note = note;
                existing.updatedAt = e.at;
            }
            else {
                capacity(v, 'frontier');
                v.frontier.push({
                    id: e.id, key, module: mod, method: method || 'ANY', endpoint: endpoint || rawKey,
                    identity: identity || 'any', dimension: dimension || 'general', priority,
                    status: 'untested', ...(note ? { note } : {}),
                    evidenceFactIds: [], evidenceFindingIds: [], stale: false, updatedAt: e.at,
                });
            }
            break;
        }
        case 'frontier.update': {
            const p = payload(e, ['frontierId', 'key', 'status', 'condition', 'note', 'evidenceFactIds', 'evidenceFindingIds']);
            if (e.actor === 'controller' && e.runId) active(v, e, ['running', 'paused', 'idle', 'awaiting_confirmation']);
            let cell = null;
            if (p.frontierId !== undefined) cell = find(v, 'frontier', p.frontierId);
            else if (p.key !== undefined) {
                const k = text(p.key, 'frontier.key', 300).trim().toLowerCase();
                cell = v.frontier.find(c => !c.stale && c.key === k);
                if (!cell) fail(`unknown frontier key ${k}`);
            }
            else fail('frontier.update requires frontierId or key');
            if (cell.stale) fail('cannot update stale frontier entry');
            if (!FRONTIER_STATUSES.has(p.status)) fail(`unsupported frontier status ${String(p.status)}`);
            const factRefs = ids(p.evidenceFactIds ?? [], 'evidenceFactIds');
            const findingRefs = ids(p.evidenceFindingIds ?? [], 'evidenceFindingIds');
            for (const id of factRefs) if (find(v, 'facts', id).stale) fail('cannot link stale fact to frontier');
            for (const id of findingRefs) if (find(v, 'findings', id).stale) fail('cannot link stale finding to frontier');
            cell.status = p.status;
            if (p.condition !== undefined) {
                const cond = text(p.condition, 'frontier.condition', 400, true).trim();
                if (cond) cell.condition = cond;
                else delete cell.condition;
            }
            if (p.note !== undefined) {
                const note = text(p.note, 'frontier.note', 1000, true).trim();
                if (note) cell.note = note;
                else delete cell.note;
            }
            if (factRefs.length) cell.evidenceFactIds = [...new Set([...cell.evidenceFactIds, ...factRefs])].slice(0, 64);
            if (findingRefs.length) cell.evidenceFindingIds = [...new Set([...cell.evidenceFindingIds, ...findingRefs])].slice(0, 64);
            cell.updatedAt = e.at;
            break;
        }
        case 'finding.add': {
            const step = claimed(v, e); const p = payload(e, ['title', 'text', 'receiptIds', 'factIds']); text(p.title, 'finding title', 500); text(p.text, 'finding text'); capacity(v, 'findings');
            const receipts = ids(p.receiptIds ?? [], 'receiptIds'); const facts = ids(p.factIds ?? [], 'factIds');
            if (!receipts.length && !facts.length) fail('finding requires recorded sources');
            for (const id of receipts) { const r = find(v, 'receipts', id); if (r.stepId !== step.id || r.runId !== e.runId) fail('receipt is outside this execution claim'); }
            for (const id of facts) { const f = find(v, 'facts', id); if (f.stale || (f.stepId !== step.id && !step.factIds.includes(id))) fail('finding fact is stale or outside step inputs'); }
            v.findings.push({
                id: e.id, title: p.title, text: p.text, stepId: step.id, receiptIds: [...receipts], factIds: [...facts], stale: false,
                ...(step.executedBy ? { executedBy: step.executedBy } : {}),
                _rev: v.revision + 1,
            });
            break;
        }
        case 'finding.retest': {
            const p = payload(e, ['findingId', 'verdict', 'summary', 'executedBy']);
            if (e.actor === 'controller' && e.runId) active(v, e, ['running', 'paused', 'awaiting_confirmation', 'idle', 'confirmed']);
            const finding = find(v, 'findings', p.findingId);
            if (!['verified', 'refuted', 'fixed', 'uncertain'].includes(p.verdict)) fail('invalid finding retest verdict');
            text(p.summary, 'summary', 2000);
            const executedBy = p.executedBy !== undefined ? text(p.executedBy, 'executedBy', 120, true).trim() : e.actor;
            finding.retest = { verdict: p.verdict, summary: p.summary, executedBy, at: e.at };
            break;
        }
        case 'task.spawned': {
            const p = payload(e, ['childSessionId', 'title', 'scenario', 'findingId', 'kickoffAgent', 'workerConcurrency', 'reviewEnabled', 'triggeredBy']);
            if (e.actor === 'controller' && e.runId) active(v, e, ['running', 'paused', 'awaiting_confirmation', 'idle', 'confirmed']);
            capacity(v, 'spawnedTasks');
            text(p.childSessionId, 'childSessionId', 200);
            text(p.title, 'title', 500);
            if (!SCENARIOS.has(p.scenario)) fail(`unsupported spawned scenario ${String(p.scenario)}`);
            if (p.findingId !== undefined && p.findingId !== '') find(v, 'findings', p.findingId);
            const kickoffAgent = p.kickoffAgent !== undefined ? text(p.kickoffAgent, 'kickoffAgent', 120, true).trim() : '';
            const workerConcurrency = p.workerConcurrency !== undefined ? integer(p.workerConcurrency, 'workerConcurrency', 0, 16) : 1;
            const reviewEnabled = p.reviewEnabled !== undefined ? boolean(p.reviewEnabled, 'reviewEnabled') : false;
            const triggeredBy = p.triggeredBy !== undefined ? text(p.triggeredBy, 'triggeredBy', 120, true).trim() : e.actor;
            v.orchestration ??= defaultOrchestration();
            v.spawnedTasks.push({
                id: e.id, childSessionId: p.childSessionId, title: p.title, scenario: p.scenario,
                ...(p.findingId ? { findingId: p.findingId } : {}),
                ...(kickoffAgent ? { kickoffAgent } : {}),
                workerConcurrency, reviewEnabled, triggeredBy, at: e.at,
            });
            break;
        }
        case 'step.finish': {
            const p = payload(e, ['stepId', 'status', 'reason']); const step = claimed(v, e);
            if (p.stepId !== step.id || !['succeeded', 'failed', 'cancelled'].includes(p.status)) fail('invalid step completion');
            if (p.reason !== undefined) text(p.reason, 'reason', 8000, true);
            if (p.status === 'succeeded' && !v.facts.some(f => f.stepId === step.id && !f.stale) && !v.findings.some(f => f.stepId === step.id && !f.stale)) fail('step cannot succeed without sourced output');
            step.status = p.status; step.reason = p.reason ?? ''; step._rev = v.revision + 1; break;
        }
        case 'usage.add': {
            active(v, e, ['running', 'awaiting_confirmation', 'paused']);
            const p = payload(e, ['input', 'output', 'cacheRead', 'cacheWrite', 'usd', 'cycles', 'accountingIncomplete', 'review']);
            if (p.accountingIncomplete !== undefined && p.accountingIncomplete !== true) fail('accountingIncomplete may only be set true');
            if (p.review !== undefined) boolean(p.review, 'review');
            if (p.accountingIncomplete) v.usage.accountingIncomplete = true;
            for (const k of ['input', 'output', 'cacheRead', 'cacheWrite', 'cycles']) { const n = integer(p[k] ?? 0, k, 0, 1_000_000_000); if (!Number.isSafeInteger(v.usage[k] + n)) fail('cumulative usage overflow'); v.usage[k] += n; }
            if (p.usd !== null && (typeof p.usd !== 'number' || !Number.isFinite(p.usd) || p.usd < 0 || p.usd > 1_000_000_000)) fail('usd must be a finite nonnegative delta or null');
            v.usage.usd = v.usage.usd === null || p.usd === null ? null : v.usage.usd + p.usd;
            v.usage.tokens = v.usage.input + v.usage.output + v.usage.cacheRead + v.usage.cacheWrite;
            if (p.review) {
                const deltaIn = p.input ?? 0, deltaOut = p.output ?? 0, deltaCache = (p.cacheRead ?? 0) + (p.cacheWrite ?? 0);
                v.reviewUsage.calls += 1;
                v.reviewUsage.input += deltaIn;
                v.reviewUsage.output += deltaOut;
                v.reviewUsage.tokens += deltaIn + deltaOut + deltaCache;
            }
            break;
        }
        case 'run.propose': {
            const p = payload(e, ['reason', 'proofFactIds', 'proofFindingIds']); text(p.reason, 'reason');
            const proofFacts = ids(p.proofFactIds ?? [], 'proofFactIds');
            const proofFindings = ids(p.proofFindingIds ?? [], 'proofFindingIds');
            for (const id of proofFacts) if (find(v, 'facts', id).stale) fail('cannot cite stale fact in goal proof');
            for (const id of proofFindings) if (find(v, 'findings', id).stale) fail('cannot cite stale finding in goal proof');
            if (!v.facts.some(f => !f.stale) && !v.findings.some(f => !f.stale)) fail('completion proposal requires sourced, current output');
            const minProof = v.orchestration?.minProofCount ?? 0;
            if (minProof > 0 && (proofFacts.length + proofFindings.length) < minProof) {
                fail(`goal completion requires at least ${minProof} explicit proofFactIds/proofFindingIds`);
            }
            if (v.orchestration?.explorationMode === 'coverage') {
                const cov = fgsCoverageStats(v);
                const minCov = v.orchestration.minCoverageRatio ?? 0;
                if (minCov > 0 && cov.total === 0) {
                    fail('coverage mode requires registering at least one frontier surface unit before proposing completion');
                }
                if (minCov > 0 && cov.ratioPct < minCov) {
                    fail(`coverage gate not met (${cov.ratioPct}% < ${minCov}%): ${cov.untested} untested, ${cov.inProgress} in_progress, ${cov.blockedPartial} blocked_partial blind spots remain`);
                }
            }
            v.goalProof = (proofFacts.length || proofFindings.length) ? { factIds: [...proofFacts], findingIds: [...proofFindings], at: e.at } : null;
            v.status = 'awaiting_confirmation'; v.phase = null; v.reason = p.reason; break;
        }
        case 'run.pause': {
            const p = payload(e, ['reason']); text(p.reason, 'reason'); active(v, e, ['running', 'awaiting_confirmation']);
            cancelRunning(v, p.reason); v.status = 'paused'; v.phase = null; v.reason = p.reason; break;
        }
        case 'run.interrupt': {
            const p = payload(e, ['reason']); text(p.reason, 'reason');
            if (v.status !== 'running') fail('only a running graph can be interrupted');
            cancelRunning(v, p.reason); v.status = 'paused'; v.phase = null;
            // A crashed phase may have consumed unreported tokens. Never let a
            // restart turn that unknown spend into a fresh, apparently free run.
            v.usage.accountingIncomplete = true;
            v.reason = `${p.reason}（中断前用量可能不完整；请核查用量后新建探索）`; break;
        }
        case 'graph.invalidate': {
            const p = payload(e, ['reason', 'invalidMessageRefs']); text(p.reason, 'reason');
            const refs = p.invalidMessageRefs === undefined ? null : new Set(ids(p.invalidMessageRefs, 'invalidMessageRefs', 128));
            for (const f of [...v.facts, ...v.findings, ...v.frontier]) f.stale = true;
            for (const h of v.hints) if (!refs || (h.messageRef && refs.has(h.messageRef))) h.stale = true;
            for (const s of v.steps) if (s.status !== 'discarded' && s.status !== 'rejected') { s.status = 'stale'; s.reason = p.reason; }
            v.goalProof = null; v.status = 'paused'; v.phase = null; v.reason = p.reason; break;
        }
    }
    v.revision++;
}

function project(state, { keepRev = false } = {}) {
    object(state, 'graph', ['schemaVersion', 'sessionId', 'loc', 'limits', 'seed', 'orchestration', 'revision', 'events']);
    if (state.schemaVersion !== 1) fail('unsupported graph schema');
    text(state.sessionId, 'sessionId', 200); checkLoc(state.loc);
    const lim = limits(state.limits);
    const orch = normalizeOrchestration(state.orchestration);
    object(state.seed, 'seed', ['goal', 'context', 'at']); text(state.seed.goal, 'goal'); text(state.seed.context, 'context', 24_000, true); date(state.seed.at);
    integer(state.revision, 'revision', 0, FGS_LIMITS.events);
    if (!Array.isArray(state.events) || state.events.length !== state.revision || state.events.length > FGS_LIMITS.events) fail('event count/revision mismatch');
    const v = { schemaVersion: 1, revision: 0, status: 'idle', phase: null, goal: state.seed.goal,
        goals: [{ id: 'goal-root', text: state.seed.goal, parentId: null, status: 'active' }], steps: [], facts: [], findings: [], frontier: [],
        hints: state.seed.context ? [{ id: 'hint-origin', text: state.seed.context, at: state.seed.at, stale: false }] : [], receipts: [],
        spawnedTasks: [], kickoffSeeded: false, goalProof: null, orchestration: orch ?? null,
        reviewUsage: { calls: 0, input: 0, output: 0, tokens: 0 },
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, tokens: 0, usd: 0, cycles: 0, accountingIncomplete: false }, limits: lim, reason: '', runId: null,
        _runIds: new Set(), _claimTokens: new Set() };
    const seen = new Set(['goal-root', 'hint-origin']);
    for (const e of state.events) {
        object(e, 'event', ['id', 'at', 'type', 'payload', 'expectedRevision', 'actor', 'runId', 'stepId', 'claimToken']);
        text(e.id, 'event ID', 200); if (!/^e_[a-f0-9-]{36}$/.test(e.id) || seen.has(e.id)) fail('invalid or duplicate event ID'); seen.add(e.id);
        date(e.at);
        if (e.expectedRevision !== v.revision) fail('event revision chain mismatch');
        for (const k of ['runId', 'stepId', 'claimToken']) if (e[k] !== undefined) text(e[k], k, 200);
        if (v.revision >= FGS_LIMITS.events - FGS_LIMITS.reserve && !terminal.has(e.type)) fail('history capacity reserved for shutdown');
        if (v.revision === FGS_LIMITS.events - 1 && !closing.has(e.type)) fail('last history slot reserved for closing the run');
        applyProjection(v, e);
    }
    delete v._runIds; delete v._claimTokens;
    v.coverage = fgsCoverageStats(v);
    if (!keepRev) for (const item of [...v.facts, ...v.findings, ...v.steps]) delete item._rev;
    return v;
}
function projectWithRevs(state) { return project(state, { keepRev: true }); }

export function createFGS({ sessionId, loc, goal, context = '', limits: requested = {}, orchestration }) {
    checkLoc(loc);
    const orch = normalizeOrchestration(orchestration);
    const state = {
        schemaVersion: 1, sessionId, loc: clone(loc), limits: limits(requested),
        seed: { goal, context, at: new Date().toISOString() },
        ...(orch ? { orchestration: orch } : {}),
        revision: 0, events: [],
    };
    validateFGS(state); return state;
}
export function validateFGS(state) { project(state); return state; }
export function fgsView(state) { return project(state); }
export function applyFGSEvent(state, event) {
    validateFGS(state);
    object(event, 'new event', ['type', 'payload', 'expectedRevision', 'actor', 'runId', 'stepId', 'claimToken']);
    if (!Number.isInteger(event.expectedRevision) || event.expectedRevision !== state.revision) fail(`revision conflict (expected ${event.expectedRevision}, current ${state.revision})`);
    if (state.revision >= FGS_LIMITS.events || (state.revision >= FGS_LIMITS.events - FGS_LIMITS.reserve && !terminal.has(event.type))) fail('history capacity reached; pause and create a new exploration');
    if (state.revision === FGS_LIMITS.events - 1 && !closing.has(event.type)) fail('last history slot reserved for closing the run');
    // Check raw objects before JSON cloning can hide non-JSON values or toJSON.
    object(event.payload ?? {}, 'payload');
    const assertJson = (v, depth = 0) => {
        if (depth > 8) fail('event payload too deeply nested');
        if (v === null || typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) return;
        if (Array.isArray(v)) { v.forEach(x => assertJson(x, depth + 1)); return; }
        object(v, 'payload value'); for (const x of Object.values(v)) assertJson(x, depth + 1);
    };
    assertJson(event.payload ?? {});
    const next = clone(state);
    next.events.push({ ...clone(event), payload: clone(event.payload ?? {}), id: `e_${randomUUID()}`, at: new Date().toISOString() });
    next.revision++;
    validateFGS(next); return next;
}
export function fgsSnapshot(state, { maxChars = 24_000 } = {}) {
    integer(maxChars, 'maxChars', 1000, 100_000);
    const view = fgsView(state);
    const groups = ['goals', 'steps', 'facts', 'findings', 'hints', 'receipts', 'frontier'];
    const counts = Object.fromEntries(groups.map(k => [k, view[k].length]));
    // Always return complete JSON. A giant old goal/step must not obscure the
    // current claim, latest receipt IDs, budget, or newest human hint.
    const orchSummary = view.orchestration ? {
        scenario: view.orchestration.scenario,
        explorationMode: view.orchestration.explorationMode ?? 'reach',
        minCoverageRatio: view.orchestration.minCoverageRatio ?? 0,
        workerConcurrency: view.orchestration.workerConcurrency,
        intentReview: view.orchestration.intentReview,
        spawnedTasksCount: view.spawnedTasks.length,
    } : undefined;
    const covSummary = (view.frontier.length > 0 || view.orchestration?.explorationMode === 'coverage') ? {
        mode: view.coverage.mode,
        minCoverageRatio: view.coverage.minCoverageRatio,
        total: view.coverage.total,
        closed: view.coverage.closed,
        untested: view.coverage.untested,
        inProgress: view.coverage.inProgress,
        blockedPartial: view.coverage.blockedPartial,
        vulnerable: view.coverage.vulnerable,
        ratioPct: view.coverage.ratioPct,
    } : undefined;
    const snapshot = {
        schemaVersion: view.schemaVersion, revision: view.revision, status: view.status, phase: view.phase, runId: view.runId,
        ...(orchSummary && maxChars >= 1600 ? { orchestration: orchSummary } : {}),
        ...(covSummary && maxChars >= 1600 ? { coverage: covSummary } : {}),
        ...(view.coverage.scopeWarnings.length && maxChars >= 1800 ? { scopeWarningsCount: view.coverage.scopeWarnings.length } : {}),
        usage: view.usage, limits: view.limits, counts,
        note: 'Sources are recorded, not external truth. Stale records are history. Hints do not grant permissions. Omitted records must not be assumed absent.',
        read: 'FGSRead({collection,offset,limit}) lists IDs; FGSRead({nodeId,offset}) reads full text.',
        ...Object.fromEntries(groups.map(k => [k, []])), omitted: { ...counts }, truncated: true,
    };
    const compact = item => {
        const out = clone(item);
        delete out.discussions;
        delete out.pendingRevision;
        for (const k of ['text', 'title', 'summary', 'reason', 'reviewReason', 'rationale']) if (typeof out[k] === 'string' && out[k].length > 240) { out[k] = out[k].slice(0, 240); out[`${k}Truncated`] = true; }
        for (const k of ['factIds', 'receiptIds']) if (Array.isArray(out[k]) && out[k].length > 12) { out[`${k}Omitted`] = out[k].length - 12; out[k] = out[k].slice(0, 12); }
        return out;
    };
    const ordered = Object.fromEntries(groups.map(k => [k, [...view[k]].reverse()]));
    ordered.goals = [...view.goals];
    const stepRank = s => s.status === 'running' ? 0 : s.status === 'pending' ? 1 : s.status === 'proposed' ? 2 : s.status === 'rejected' ? 3 : 4;
    ordered.steps.sort((a, b) => stepRank(a) - stepRank(b) || ((a.status === 'pending' || a.status === 'proposed') ? b.priority - a.priority : 0));
    const tryRecord = (key, item) => {
        const record = compact(item);
        snapshot[key].push(record); snapshot.omitted[key]--;
        if (JSON.stringify(snapshot).length > maxChars) { snapshot[key].pop(); snapshot.omitted[key]++; return false; }
        return true;
    };
    // Round robin keeps every kind discoverable instead of filling the entire
    // overview with the oldest category. Within kinds, useful new records lead.
    const order = ['steps', 'receipts', 'frontier', 'hints', 'facts', 'findings', 'goals'];
    const longest = Math.max(0, ...groups.map(k => ordered[k].length));
    for (let i = 0; i < longest; i++) for (const key of order) if (ordered[key][i]) tryRecord(key, ordered[key][i]);
    snapshot.truncated = Object.values(snapshot.omitted).some(n => n > 0) || groups.some(k => snapshot[k].some(r => Object.keys(r).some(key => key.endsWith('Truncated') || key.endsWith('Omitted'))));
    let body = JSON.stringify(snapshot);
    // Maximum-length external run IDs could use the tiny 1000-char read budget.
    // The ID remains available in full via normal 24k snapshots/node reads.
    if (body.length > maxChars) { delete snapshot.orchestration; delete snapshot.coverage; delete snapshot.scopeWarningsCount; snapshot.runId = null; snapshot.truncated = true; body = JSON.stringify(snapshot); }
    if (body.length > maxChars) fail('snapshot budget too small for core state');
    return body;
}

/**
 * CyberRadix 控制论低开销局部/增量视野快照：
 * - execute 阶段：仅注入当前认领步骤、直接引用事实（+ 同子目标 1-hop 最近事实）、本步回执、活跃提示与相关盲区；
 * - decide 阶段：以 sinceRevision 为增量基线，聚焦本轮新增事实/发现、刚结束步骤、未限定作用域的宽泛否定告警与高优未覆盖盲区；
 *   大幅削减长链路下重读整张共享黑板图的 Token 与认知开销，同时保留 FGSRead 按需回查全量节点的通道。
 */
export function fgsScopedSnapshot(state, { phase = 'decide', stepId = null, sinceRevision = 0, maxChars = 12_000 } = {}) {
    integer(maxChars, 'maxChars', 1000, 100_000);
    const since = Number.isSafeInteger(sinceRevision) && sinceRevision >= 0 ? sinceRevision : 0;
    const view = projectWithRevs(state);
    const clean = item => {
        const out = clone(item);
        delete out._rev;
        delete out.discussions;
        delete out.pendingRevision;
        for (const k of ['text', 'title', 'summary', 'reason', 'reviewReason', 'rationale', 'note']) {
            if (typeof out[k] === 'string' && out[k].length > 200) {
                out[k] = out[k].slice(0, 200);
                out[`${k}Truncated`] = true;
            }
        }
        return out;
    };
    const counts = {
        goals: view.goals.length, steps: view.steps.length, facts: view.facts.length,
        findings: view.findings.length, hints: view.hints.length, receipts: view.receipts.length,
        frontier: view.frontier.length,
    };
    const cov = view.coverage;
    const out = {
        scopedView: true,
        phase,
        revision: view.revision,
        sinceRevision: since,
        status: view.status,
        runId: view.runId,
        goal: view.goal.slice(0, 280),
        usage: view.usage,
        limits: view.limits,
        counts,
        coverage: {
            mode: cov.mode, minCoverageRatio: cov.minCoverageRatio,
            total: cov.total, closed: cov.closed, untested: cov.untested,
            inProgress: cov.inProgress, blockedPartial: cov.blockedPartial,
            vulnerable: cov.vulnerable, ratioPct: cov.ratioPct,
        },
        read: 'Scoped view omits unrelated history to reduce token overhead. Call FGSRead({collection,offset,limit}) or FGSRead({nodeId}) whenever full context is needed.',
    };
    if (phase === 'execute' && stepId) {
        const step = view.steps.find(s => s.id === stepId) ?? null;
        const citedIds = new Set(step?.factIds ?? []);
        const goalStepIds = new Set(step ? view.steps.filter(s => s.goalId === step.goalId).map(s => s.id) : []);
        const citedFacts = view.facts.filter(f => !f.stale && citedIds.has(f.id));
        const neighborFacts = view.facts.filter(f => !f.stale && !citedIds.has(f.id) && goalStepIds.has(f.id ? f.stepId : '')).slice(-6);
        const stepReceipts = view.receipts.filter(r => r.stepId === stepId);
        const relatedFindings = view.findings.filter(f => !f.stale && goalStepIds.has(f.stepId)).slice(-4);
        const activeHints = view.hints.filter(h => !h.stale).slice(-4);
        out.claimedStep = step ? clean(step) : null;
        out.facts = [...citedFacts, ...neighborFacts].map(clean);
        out.receipts = stepReceipts.map(clean);
        out.findings = relatedFindings.map(clean);
        out.hints = activeHints.map(clean);
        out.frontierFocus = cov.blindSpots.slice(0, 8);
    }
    else {
        const activeGoals = view.goals.filter(g => g.status === 'active').map(clean);
        const stepRank = s => s.status === 'running' ? 0 : s.status === 'pending' ? 1 : s.status === 'proposed' ? 2 : 3;
        const openSteps = view.steps.filter(s => ['running', 'pending', 'proposed'].includes(s.status))
            .sort((a, b) => stepRank(a) - stepRank(b) || (b.priority - a.priority))
            .slice(0, 14).map(clean);
        const deltaFacts = view.facts.filter(f => !f.stale && (f._rev ?? 0) > since).slice(-12).map(clean);
        const deltaFindings = view.findings.filter(f => !f.stale && (f._rev ?? 0) > since).slice(-8).map(clean);
        const deltaFinishedSteps = view.steps.filter(s => ['succeeded', 'failed', 'cancelled'].includes(s.status) && (s._rev ?? 0) > since).slice(-8).map(clean);
        const fallbackFacts = deltaFacts.length ? [] : view.facts.filter(f => !f.stale).slice(-6).map(clean);
        const activeHints = view.hints.filter(h => !h.stale).slice(-5).map(clean);
        out.activeGoals = activeGoals;
        out.openSteps = openSteps;
        out.deltaFinishedSteps = deltaFinishedSteps;
        out.deltaFacts = deltaFacts;
        if (fallbackFacts.length) out.recentFacts = fallbackFacts;
        out.deltaFindings = deltaFindings;
        out.hints = activeHints;
        out.frontierBlindSpots = cov.blindSpots.slice(0, 12);
        if (cov.scopeWarnings.length) out.scopeWarnings = cov.scopeWarnings.slice(-6);
    }
    // 严格遵守 maxChars 上限：按低优先级列表逐步裁剪
    const trimOrder = phase === 'execute'
        ? ['frontierFocus', 'findings', 'hints', 'facts']
        : ['recentFacts', 'frontierBlindSpots', 'scopeWarnings', 'hints', 'deltaFinishedSteps', 'deltaFacts', 'deltaFindings', 'openSteps'];
    let body = JSON.stringify(out);
    while (body.length > maxChars) {
        let trimmed = false;
        for (const k of trimOrder) {
            if (Array.isArray(out[k]) && out[k].length > 0) {
                out[k].pop();
                out.trimmed = true;
                trimmed = true;
                break;
            }
        }
        if (!trimmed) break;
        body = JSON.stringify(out);
    }
    if (body.length > maxChars) return fgsSnapshot(state, { maxChars });
    return body;
}
