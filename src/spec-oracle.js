// 2.57.0：规范驱动验收预言机（Spec-Driven Verification Oracle）与 A2A 结构化交接信封协议
// 纯零依赖、零 LLM 开销、零前缀缓存击穿：
// 1. SpecContractEngine：以机读规范合约锁定任务允许改动的文件边界（Scope Envelope），对越界编辑发出 [Spec Oracle · SCOPE_DRIFT] 提醒；
// 2. Verification Oracle：记录非 LLM 确定性测试/构建门禁的通过与失败轮次，计算修复乘数 φ（repairMultiplier），
//    当连续修复超限（repairRounds >= maxRepairRounds）时触发 ORACLE_REPAIR_EXHAUSTED 升级建议，并生成规范溯源 SHA-256 摘要；
// 3. A2A Handoff Protocol：生成符合 2026 A2A 隐蔽执行范式的结构化任务状态交接信封（含权限租约 Scope Lease 与产物 SHA-256 摘要，防多跳提权）。
import { createHash } from 'node:crypto';
import path from 'node:path';
import { claimedChecks } from './harness.js';
import { TASK_CHECKS } from '../desktop/renderer/src/checks.js';

export const A2A_PROTOCOL_VERSION = 'janus-a2a/1.0';
const VALID_A2A_STATES = new Set(['submitted', 'working', 'input_required', 'completed', 'failed']);

function normRelPath(filePath, cwd) {
    const raw = String(filePath || '').trim();
    if (!raw) return '';
    try {
        const resolved = cwd
            ? (path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(cwd, raw))
            : path.resolve(raw);
        const rel = cwd ? path.relative(path.resolve(cwd), resolved) : resolved;
        return rel.replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
    }
    catch {
        return raw.replace(/\\/g, '/').toLowerCase();
    }
}

function matchesPattern(relPath, pattern) {
    const p = String(pattern || '').trim().replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
    if (!p || !relPath) return false;
    if (p.endsWith('/*') || p.endsWith('/**')) {
        const prefix = p.replace(/\/\*+$/, '');
        return relPath === prefix || relPath.startsWith(`${prefix}/`);
    }
    if (p.endsWith('/')) return relPath.startsWith(p);
    return relPath === p || path.basename(relPath) === p;
}

/** 生成符合 2026 A2A 规范的结构化多智能体交接信封（严格隔离权限租约与产物哈希） */
export function createA2AHandoffEnvelope({
    taskId = '',
    sessionId = '',
    fromAgent = 'captain',
    toAgent = 'worker',
    state = 'submitted',
    objective = '',
    scopeLease = {},
    artifacts = [],
    now = Date.now(),
} = {}) {
    const safeState = VALID_A2A_STATES.has(state) ? state : 'submitted';
    const cleanArtifacts = (Array.isArray(artifacts) ? artifacts : []).slice(0, 12).map((a, idx) => {
        const body = String(a?.summary || a?.content || '').slice(0, 400);
        const digest = a?.sha256 || createHash('sha256').update(`${a?.name || idx}|${body}`).digest('hex').slice(0, 16);
        return {
            artifactId: String(a?.artifactId || `art_${idx + 1}`),
            name: String(a?.name || `artifact_${idx + 1}`).slice(0, 80),
            mimeType: String(a?.mimeType || 'text/plain').slice(0, 60),
            sha256: digest,
            summary: body,
        };
    });

    const lease = {
        allowedPaths: (Array.isArray(scopeLease.allowedPaths) ? scopeLease.allowedPaths : []).slice(0, 20).map(s => String(s).slice(0, 160)),
        allowedTools: (Array.isArray(scopeLease.allowedTools) ? scopeLease.allowedTools : []).slice(0, 24).map(s => String(s).slice(0, 60)),
        maxSteps: Math.max(1, Math.min(60, Number(scopeLease.maxSteps) || 18)),
        readOnly: Boolean(scopeLease.readOnly),
    };

    const id = String(taskId || `a2a_${createHash('sha1').update(`${sessionId}|${fromAgent}|${toAgent}|${now}|${objective}`).digest('hex').slice(0, 10)}`);
    const envelope = {
        protocol: A2A_PROTOCOL_VERSION,
        taskId: id,
        sessionId: String(sessionId || ''),
        state: safeState,
        sender: { role: String(fromAgent || 'captain').slice(0, 40) },
        recipient: { role: String(toAgent || 'worker').slice(0, 40) },
        objective: String(objective || '').slice(0, 240),
        scopeLease: lease,
        artifacts: cleanArtifacts,
        timestamp: now,
    };
    envelope.provenanceHash = createHash('sha256')
        .update(JSON.stringify({ id: envelope.taskId, state: envelope.state, objective: envelope.objective, lease, hashes: cleanArtifacts.map(a => a.sha256) }))
        .digest('hex')
        .slice(0, 16);
    return envelope;
}

/** 校验 A2A 交接信封完整性与多跳权限不越权 */
export function validateA2AHandoff(envelope, parentLease = null) {
    const errors = [];
    if (!envelope || typeof envelope !== 'object') return { ok: false, errors: ['信封为空或格式非法'] };
    if (envelope.protocol !== A2A_PROTOCOL_VERSION)
        errors.push(`未知 A2A 协议版本：${envelope.protocol}`);
    if (!VALID_A2A_STATES.has(envelope.state))
        errors.push(`非法任务状态：${envelope.state}`);
    if (!envelope.taskId || !envelope.objective)
        errors.push('缺少 taskId 或 objective');
    if (parentLease?.readOnly && !envelope.scopeLease?.readOnly)
        errors.push('检测到多跳权限扩张：只读父租约禁止派发可写子信封');
    if (parentLease?.allowedPaths?.length && envelope.scopeLease?.allowedPaths?.length) {
        const escaped = envelope.scopeLease.allowedPaths.filter(p => !parentLease.allowedPaths.some(ap => matchesPattern(p.replace(/\\/g, '/').toLowerCase(), ap)));
        if (escaped.length)
            errors.push(`子租约路径越出父边界：${escaped.slice(0, 3).join(', ')}`);
    }
    return { ok: errors.length === 0, errors };
}

export class SpecContractEngine {
    cwd;
    spec = null;
    touchedFiles = new Set();
    scopeDrifts = [];
    oracleRuns = [];
    revision = 0;
    #failedChecks = new Map();
    #provenance;
    #passed = new Set();
    #workspace = { edits: 0 };
    #seen = 0;
    #epoch = 0;
    #flow;

    // Workers share only an edit counter. Evidence, failures and file ownership remain local.
    shareWorkspace(parent, flow) {
        this.#flow = flow;
        if (this.#workspace === parent.#workspace) return this.syncWorkspace();
        this.#workspace = parent.#workspace;
        this.#seen = this.#workspace.edits;
        if (this.oracleRuns.length) this.invalidateRevision();
    }

    syncWorkspace() {
        if (this.#seen === this.#workspace.edits) return;
        this.invalidateRevision();
        this.#flow?.noteEdit();
    }

    get checkEpoch() {
        this.syncWorkspace();
        return this.#epoch;
    }
    staleChecks = 0;

    // Historic rows may fall out of the display window. Only live evidence can justify a claim.
    get passedChecks() {
        this.syncWorkspace();
        const current = new Set(this.#passed);
        for (const { check } of this.#failedChecks.values()) current.delete(check);
        return [...current];
    }
    missingChecks(text, required = []) {
        const claims = [...new Set([...claimedChecks(text), ...required])];
        if (!claims.length) return [];
        const passed = this.passedChecks;
        return claims.filter(check => check === 'check' ? !passed.length : !passed.includes(check));
    }

    get pendingChecks() { return this.#failedChecks.size; }
    get lastFailure() {
        return this.#failedChecks.size ? Array.from(this.#failedChecks.values()).at(-1) : null;
    }
    get checkGate() {
        this.syncWorkspace();
        if (this.oracleRuns.at(-1)?.revision !== this.revision)
            return this.revision ? 'unverified' : 'none';
        return this.#failedChecks.size ? 'failed' : 'passed';
    }
    repairRounds = 0;
    handoffs = [];

    constructor({ cwd = '' } = {}) {
        this.cwd = String(cwd || '');
    }

    /** 声明或更新机读规范合约 */
    setSpec({
        specId = '',
        objective = '',
        allowedFiles = [],
        forbiddenFiles = [],
        acceptanceCriteria = [],
        maxRepairRounds = 4,
    } = {}) {
        const cleanObj = String(objective || '').trim().slice(0, 220);
        // A new contract must earn its own verification evidence.
        this.#provenance = null;
        this.#failedChecks.clear();
        this.#passed.clear();
        this.#seen = this.#workspace.edits;
        this.#epoch++;
        this.staleChecks = 0;
        this.touchedFiles.clear();
        this.scopeDrifts.length = this.oracleRuns.length = this.repairRounds = this.revision = 0;
        this.spec = {
            specId: String(specId || `spec_${createHash('sha1').update(cleanObj || 'default').digest('hex').slice(0, 8)}`),
            objective: cleanObj,
            allowedFiles: (Array.isArray(allowedFiles) ? allowedFiles : []).map(s => String(s || '').trim()).filter(Boolean).slice(0, 32),
            forbiddenFiles: (Array.isArray(forbiddenFiles) ? forbiddenFiles : []).map(s => String(s || '').trim()).filter(Boolean).slice(0, 32),
            acceptanceCriteria: (Array.isArray(acceptanceCriteria) ? acceptanceCriteria : []).map(s => String(s || '').trim()).filter(Boolean).slice(0, 12),
            maxRepairRounds: Math.max(1, Math.min(12, Number(maxRepairRounds) || 4)),
        };
        return this.spec;
    }

    // Invalidate evidence without attributing another worker's files to this worker.
    invalidateRevision() {
        this.#provenance = null;
        this.#passed.clear();
        this.#seen = this.#workspace.edits;
        this.#epoch++;
        this.revision++;
    }

    checkFileScope(filePath, propagated = false) {
        if (!propagated) this.#workspace.edits++;
        this.invalidateRevision();
        const rel = normRelPath(filePath, this.cwd);
        if (!rel) return { ok: true, drift: false, advisory: '' };
        this.touchedFiles.add(rel);
        if (!this.spec) return { ok: true, drift: false, advisory: '' };

        const hitForbidden = this.spec.forbiddenFiles.some(p => matchesPattern(rel, p));
        const hasAllowed = this.spec.allowedFiles.length > 0;
        const outsideAllowed = hasAllowed && !this.spec.allowedFiles.some(p => matchesPattern(rel, p));

        if (hitForbidden || outsideAllowed) {
            const reason = hitForbidden ? '命中禁止修改文件清单' : '超出规范允许修改的文件范围';
            this.scopeDrifts.push({ file: rel, reason, at: Date.now() });
            if (this.scopeDrifts.length > 12)
                this.scopeDrifts.splice(0, this.scopeDrifts.length - 12);
            return {
                ok: false,
                drift: true,
                reason,
                advisory: `[Spec Oracle · SCOPE_DRIFT] Modified "${rel}" which violates active spec scope (${reason}). Stay inside declared spec boundaries or explicitly expand the spec first.`,
            };
        }
        return { ok: true, drift: false, advisory: '' };
    }

    /** 记录确定性 Verification Oracle（测试/构建/静态检查）结果并追踪修复乘数 φ */
    recordOracleRun({ command = '', check, passed = false, summary = '', now = Date.now(), epoch = this.checkEpoch } = {}) {
        if (epoch !== this.checkEpoch) {
            this.staleChecks++;
            return { stale: true, advisory: 'The workspace changed during this check. Rerun it on the current revision before claiming success.' };
        }
        this.#provenance = null;
        const cmd = String(command || '').trim();
        const key = createHash('sha256').update(cmd.replace(/^(npm|pnpm|yarn|bun)(?:\.cmd)?\s+(?:run\s+)?(?=(?:test|build|lint|check|typecheck)(?=[:\s]|$))/, '$1 ')).digest('hex');
        const run = {
            revision: this.revision,
            check: TASK_CHECKS.includes(check) ? check : 'check',
            command: cmd.slice(0, 120),
            passed: Boolean(passed),
            summary: String(summary || '').trim().slice(0, 140),
            at: now,
        };
        this.oracleRuns.push(run);
        if (this.oracleRuns.length > 20)
            this.oracleRuns.splice(0, this.oracleRuns.length - 20);

        let advisory = '';
        this.#failedChecks.delete(key);
        if (!run.passed) {
            // The twenty-entry display window is not an evidence boundary.
            // Keep one clipped command per unresolved check until its own rerun.
            this.#failedChecks.set(key, { command: run.command, excerpt: run.summary, check: run.check });
            this.repairRounds++;
            const cap = this.spec?.maxRepairRounds ?? 4;
            if (this.repairRounds >= cap) {
                advisory = `[Spec Oracle · REPAIR_EXHAUSTED] Verification oracle has failed ${this.repairRounds} consecutive rounds (cap ${cap}). Stop incremental patching; revert to the last green checkpoint, revisit the spec contract, or escalate to the user.`;
            }
        }
        else {
            this.#passed.add(run.check);
            this.repairRounds = 0;
        }
        return { run, repairRounds: this.repairRounds, advisory };
    }

    /** 记录一次 A2A 结构化交接 */
    recordHandoff(opts) {
        const env = createA2AHandoffEnvelope(opts);
        this.handoffs.push({
            taskId: env.taskId,
            from: env.sender.role,
            to: env.recipient.role,
            state: env.state,
            objective: env.objective,
            artifactCount: env.artifacts.length,
            readOnly: env.scopeLease.readOnly,
            provenanceHash: env.provenanceHash,
            at: env.timestamp,
        });
        if (this.handoffs.length > 16)
            this.handoffs.splice(0, this.handoffs.length - 16);
        return env;
    }

    summary() {
        const totalRuns = this.oracleRuns.length;
        const passRuns = this.oracleRuns.filter(r => r.passed).length;
        const failRuns = totalRuns - passRuns;
        const gate = this.checkGate;
        const repairMultiplier = passRuns > 0 ? Number((totalRuns / passRuns).toFixed(2)) : (failRuns > 0 ? failRuns : 1);
        const cap = this.spec?.maxRepairRounds ?? 4;
        const exhausted = this.repairRounds >= cap;
        const status = exhausted ? 'exhausted'
            : this.scopeDrifts.length ? 'scope_drift'
            : gate === 'passed' ? 'verified'
            : gate === 'failed' ? 'repairing'
            : gate === 'unverified' || this.spec ? 'active' : 'idle';

        const provenanceHash = this.#provenance ??= createHash('sha256')
            .update(JSON.stringify({
                specId: this.spec?.specId || 'implicit',
                revision: this.revision, gate,
                files: [...this.touchedFiles].sort().slice(0, 32),
                passRuns,
                failRuns,
                drifts: this.scopeDrifts.length,
            }))
            .digest('hex')
            .slice(0, 14);

        return {
            status,
            specId: this.spec?.specId || null,
            objective: this.spec?.objective || '',
            allowedFilesCount: this.spec?.allowedFiles?.length || 0,
            touchedFilesCount: this.touchedFiles.size,
            scopeDriftCount: this.scopeDrifts.length,
            recentDrifts: this.scopeDrifts.slice(-3),
            revision: this.revision,
            checkGate: gate,
            pendingChecks: this.#failedChecks.size,
            passedChecks: this.passedChecks,
            staleChecks: this.staleChecks,
            // The live desktop only needs outcomes, never the command or output.
            recentChecks: this.oracleRuns.slice(-4).reverse().map(({ at, check, revision, passed }) =>
                ({ at, check, revision, passed })),
            oracleTotal: totalRuns,
            oraclePassed: passRuns,
            oracleFailed: failRuns,
            repairRounds: this.repairRounds,
            maxRepairRounds: cap,
            repairMultiplier,
            exhausted,
            handoffCount: this.handoffs.length,
            recentHandoffs: this.handoffs.slice(-3),
            provenanceHash,
        };
    }
}
