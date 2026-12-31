// 2.51.0：显式 Agent 执行状态机与跨窗口交接蓝图（Explicit Execution State Machine & Shift-Handoff Ledger）
// 纯零依赖确定性状态机，零 LLM 开销、零原文留存，将隐式提示流升级为显式可控 6 阶段流水线：
//   intake → explore → plan → execute → verify ⇄ recovery → complete
// 核心职责：
// 1. 确定性工具→阶段归类与跃迁记录（区分探索、规划、编辑实施、确定性验收与恢复）；
// 2. 背压与反空转护栏（连续 6 次改代码未跑检 VERIFY_DEBT、连续 14 次纯只读探索未推进 EXPLORE_STALL）；
// 3. 独立复核建议（改动 >=3 个代码文件且尚未派独立 verifier/reviewer 子 Agent 时自动标记）；
// 4. 跨压缩 / 跨上下文窗口的结构化 Shift-Handoff 蓝图与桌面实时流水线遥测快照。

import { isCodePath } from './harness.js';

export const FLOW_PHASES = Object.freeze(['intake', 'explore', 'plan', 'execute', 'verify', 'recovery', 'complete']);
export const PIPELINE_STAGES = Object.freeze([
    { id: 'explore', label: '探索' },
    { id: 'plan', label: '规划' },
    { id: 'execute', label: '实施' },
    { id: 'verify', label: '验收' },
    { id: 'complete', label: '完成' },
]);

const EXPLORE_TOOLS = new Set([
    'Read', 'LocalRead', 'Grep', 'Glob', 'LS', 'RepoMap', 'WebFetch', 'WebSearch',
    'ToolSearch', 'Recall', 'ForensicsIndex', 'MobileForensics', 'BinaryTriage',
    'WebFingerprint', 'FastScan', 'Pcap', 'Memory', 'Disk', 'OcrRead',
]);
const PLAN_TOOLS = new Set(['TodoWrite', 'AgentTeam', 'AskUserQuestion', 'Notes', 'CrsLedger', 'SentinelBizModel']);
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'LocalEdit', 'LocalWrite', 'NotebookEdit']);
const VERIFY_TOOLS = new Set(['RalphCheck', 'GoalCheck', 'PortableCheck']);
const SHELL_TOOLS = new Set(['Bash', 'PowerShell', 'LocalBash', 'LocalPowerShell']);

// Recognize a direct check invocation, never a mention in an echo, search,
// shell pipeline or detached job. Unknown commands provide no pass evidence.
const CHECK_COMMAND = /^(?:(?:npm|pnpm|yarn|bun)(?:\.cmd)?\s+(?:run\s+)?(?:test|lint|typecheck|check|build)(?::[\w:-]+)?|(?:npx\s+|pnpm\s+exec\s+|bunx\s+)?(?:vitest|jest|mocha|tsc|eslint|oxlint|biome\s+(?:check|lint))|(?:uv\s+run\s+)?(?:(?:python(?:3(?:\.\d+)?)?|py(?:\s+-3(?:\.\d+)?)?)\s+-m\s+)?(?:pytest|unittest|mypy|ruff\s+check|flake8|pylint|py_compile|compileall)|cargo\s+(?:test|check|clippy|build)|go\s+(?:test|vet|build)|node\s+--(?:test|check)|mvn\s+test|(?:\.\/)?gradlew?\s+test|dotnet\s+(?:test|build)|ctest|make\s+test)(?=\s|$)/i;
function checkType(cmd) {
    const check = CHECK_COMMAND.exec(cmd)?.[0].split(':')[0].toLowerCase();
    if (!check || /[;&|\r\n`<>]|\$\(|(?:^|\s)--(?:help|version|if-present|dry-run|dryRun|no-run|listTests|showConfig|collect-only|watch|watchAll)\b|(?:^|\s)-h\b/i.test(cmd)) return '';
    if (/test|jest|mocha/.test(check)) return 'test';
    if (/build/.test(check)) return 'build';
    if (/tsc|typecheck|mypy/.test(check)) return 'types';
    if (/lint|ruff|flake8|clippy|vet/.test(check)) return 'lint';
    return 'check';
}

export function isCheckCommand(command) {
    return Boolean(checkType(String(command ?? '').trim()));
}

const READONLY_SHELL_RE = /^\s*(?:git\s+(?:status|log|diff|show|branch|rev-parse)|ls\b|dir\b|pwd\b|cat\b|head\b|tail\b|wc\b|find\b|rg\b|grep\b|which\b|where\b|Get-ChildItem|Select-String|Get-Content)\b/i;
const VERIFIER_SUBAGENT_RE = /^(?:verifier|reviewer|tester|qa|audit)$/i;
const EXPLORE_SUBAGENT_RE = /^(?:explore|plan|research|architect)$/i;

export const VERIFY_DEBT_THRESHOLD = 6;
export const EXPLORE_STALL_THRESHOLD = 14;
export const INDEPENDENT_REVIEW_FILE_THRESHOLD = 3;

/** 确定性判定一次工具调用对应的执行状态机阶段 */
export function classifyFlowTool(toolName, input = {}, result = {}) {
    const name = String(toolName ?? '').trim();
    if (!name)
        return { phase: 'explore', kind: 'other', isVerify: false, isEdit: false, isIndependentVerifier: false, filePath: '' };
    if (EDIT_TOOLS.has(name)) {
        const fp = String(input?.file_path ?? input?.path ?? input?.notebook_path ?? '').trim();
        return { phase: 'execute', kind: 'edit', isVerify: false, isEdit: true, isIndependentVerifier: false, filePath: fp };
    }
    if (VERIFY_TOOLS.has(name)) {
        return { phase: 'verify', kind: 'verify', isVerify: true, isEdit: false, isIndependentVerifier: false, filePath: '' };
    }
    if (PLAN_TOOLS.has(name)) {
        return { phase: 'plan', kind: 'plan', isVerify: false, isEdit: false, isIndependentVerifier: false, filePath: '' };
    }
    if (EXPLORE_TOOLS.has(name)) {
        return { phase: 'explore', kind: 'read', isVerify: false, isEdit: false, isIndependentVerifier: false, filePath: '' };
    }
    if (name === 'Task') {
        const sub = String(input?.subagent_type ?? input?.agent ?? '').trim();
        if (VERIFIER_SUBAGENT_RE.test(sub)) {
            return { phase: 'verify', kind: 'subagent_verify', isVerify: true, isEdit: false, isIndependentVerifier: true, filePath: '' };
        }
        if (EXPLORE_SUBAGENT_RE.test(sub)) {
            return { phase: 'explore', kind: 'subagent_explore', isVerify: false, isEdit: false, isIndependentVerifier: false, filePath: '' };
        }
        return { phase: 'execute', kind: 'subagent_exec', isVerify: false, isEdit: false, isIndependentVerifier: false, filePath: '' };
    }
    if (SHELL_TOOLS.has(name)) {
        const cmd = String(input?.command ?? '').trim();
        const check = !input.run_in_background && !result.background && !result.pending && checkType(cmd);
        if (check) {
            return { phase: 'verify', kind: 'shell_verify', check, isVerify: true, isEdit: false, isIndependentVerifier: false, filePath: '', command: cmd.slice(0, 140) };
        }
        if (READONLY_SHELL_RE.test(cmd)) {
            return { phase: 'explore', kind: 'shell_read', isVerify: false, isEdit: false, isIndependentVerifier: false, filePath: '', command: cmd.slice(0, 140) };
        }
        return { phase: 'execute', kind: 'shell_exec', isVerify: false, isEdit: false, isIndependentVerifier: false, filePath: '', command: cmd.slice(0, 140) };
    }
    return { phase: 'execute', kind: 'tool', isVerify: false, isEdit: false, isIndependentVerifier: false, filePath: '' };
}

export class AgentFlowMachine {
    phase = 'intake';
    visitedPhases = new Set(['intake']);
    transitions = [];
    maxTransitions = 24;
    totalSteps = 0;
    turnIndex = 0;
    countsByPhase = { intake: 0, explore: 0, plan: 0, execute: 0, verify: 0, recovery: 0, complete: 0 };
    modifiedFiles = new Set();
    codeFilesEdited = new Set();
    editStreakWithoutVerify = 0;
    consecutiveExplores = 0;
    verifyDebtWarned = false;
    exploreStallWarned = false;
    verificationGate = 'none'; // 'none' | 'unverified' | 'passed' | 'failed'
    lastVerifyCommand = '';
    lastVerifyAt = 0;
    independentReviewDone = false;
    lastUpdatedAt = 0;

    beginTurn({ now = Date.now() } = {}) {
        this.turnIndex++;
        if (this.phase === 'complete') {
            this._transition('intake', 'new_turn', now);
        }
        this.lastUpdatedAt = now;
    }

    _transition(nextPhase, trigger, now) {
        if (nextPhase === this.phase)
            return;
        this.transitions.push({
            from: this.phase,
            to: nextPhase,
            trigger: String(trigger || '').slice(0, 80),
            at: now,
        });
        if (this.transitions.length > this.maxTransitions) {
            this.transitions.splice(0, this.transitions.length - this.maxTransitions);
        }
        this.phase = nextPhase;
        this.visitedPhases.add(nextPhase);
    }

    /**
     * 观察一次工具调用的结果，驱动确定性状态跃迁并在触发背压护栏时返回单行尾部提醒（零前缀缓存击穿）。
     */
    observeTool({ toolName, input = {}, isError = false, domain = 'auto', now = Date.now(),
        step: cls = classifyFlowTool(toolName, input), checkGate } = {}) {
        this.totalSteps++;
        this.lastUpdatedAt = now;
        let nextPhase = cls.phase;
        let nudge = '';

        if (cls.isEdit) {
            this.consecutiveExplores = 0;
            this.exploreStallWarned = false;
            if (!isError) {
                if (cls.filePath) this.modifiedFiles.add(cls.filePath);
                const code = isCodePath(cls.filePath);
                if (code) this.codeFilesEdited.add(cls.filePath);
                // Every successful edit invalidates a previous green badge.
                this.verificationGate = checkGate ?? 'unverified';
                if (code || !cls.filePath) {
                    this.independentReviewDone = false;
                    this.editStreakWithoutVerify++;
                }
            }
            else {
                nextPhase = 'recovery';
            }
        }
        else if (cls.isVerify && cls.kind !== 'shell_verify') {
            // Reviews can satisfy the independent review requirement, never a test.
            this.consecutiveExplores = 0;
            if (cls.isIndependentVerifier && !isError) this.independentReviewDone = true;
            if (isError) nextPhase = 'recovery';
        }
        else if (cls.kind === 'shell_verify') {
            this.consecutiveExplores = 0;
            this.exploreStallWarned = false;
            this.editStreakWithoutVerify = 0;
            this.verifyDebtWarned = false;
            this.lastVerifyAt = now;
            if (cls.command)
                this.lastVerifyCommand = cls.command;
            else if (toolName)
                this.lastVerifyCommand = String(toolName);
            this.verificationGate = checkGate ?? (isError ? 'failed' : 'passed');
            nextPhase = this.verificationGate === 'passed' ? 'verify' : 'recovery';
        }
        else if (cls.phase === 'explore') {
            this.consecutiveExplores++;
            if (isError)
                nextPhase = 'recovery';
        }
        else {
            this.consecutiveExplores = 0;
            this.exploreStallWarned = false;
            if (isError)
                nextPhase = 'recovery';
        }

        this.countsByPhase[nextPhase] = (this.countsByPhase[nextPhase] || 0) + 1;
        this._transition(nextPhase, `${toolName}${isError ? ':err' : ''}`, now);

        const isCodingContext = !['security', 'forensics', 'ir'].includes(String(domain || 'auto'));
        if (isCodingContext) {
            if (this.editStreakWithoutVerify >= VERIFY_DEBT_THRESHOLD && !this.verifyDebtWarned) {
                this.verifyDebtWarned = true;
                nudge = `[Flow Guard · VERIFY_DEBT] ${this.editStreakWithoutVerify} consecutive code edits without running a check — run a fast test/build/typecheck now to catch regressions early before mutating more files.`;
            }
            else if (this.consecutiveExplores >= EXPLORE_STALL_THRESHOLD && !this.exploreStallWarned && this.modifiedFiles.size === 0) {
                this.exploreStallWarned = true;
                nudge = `[Flow Guard · EXPLORE_STALL] ${this.consecutiveExplores} consecutive read-only steps — synthesize what you already know into a concrete plan (TodoWrite) and transition to execution.`;
            }
        }

        return { phase: this.phase, kind: cls.kind, verificationGate: this.verificationGate, nudge };
    }

    markComplete({ now = Date.now() } = {}) {
        this.lastUpdatedAt = now;
        if (this.verificationGate === 'failed' || this.verificationGate === 'unverified') {
            this._transition(this.verificationGate === 'failed' ? 'recovery' : 'verify', 'turn_unverified', now);
            return;
        }
        this._transition('complete', 'turn_done', now);
        this.countsByPhase.complete = (this.countsByPhase.complete || 0) + 1;
    }

    get needsIndependentReview() {
        return this.codeFilesEdited.size >= INDEPENDENT_REVIEW_FILE_THRESHOLD && !this.independentReviewDone;
    }

    alerts() {
        const out = [];
        if (this.editStreakWithoutVerify >= VERIFY_DEBT_THRESHOLD) {
            out.push({
                code: 'VERIFY_DEBT',
                level: 'medium',
                message: `连续 ${this.editStreakWithoutVerify} 次代码修改尚未运行验证命令`,
            });
        }
        if (this.consecutiveExplores >= EXPLORE_STALL_THRESHOLD && this.modifiedFiles.size === 0) {
            out.push({
                code: 'EXPLORE_STALL',
                level: 'low',
                message: `连续 ${this.consecutiveExplores} 步纯只读探索尚未转入规划或实施`,
            });
        }
        if (this.verificationGate === 'failed') {
            out.push({
                code: 'VERIFY_FAILED',
                level: 'high',
                message: `最近验收未通过${this.lastVerifyCommand ? `（${this.lastVerifyCommand}）` : ''}`,
            });
        }
        if (this.needsIndependentReview) {
            out.push({
                code: 'INDEPENDENT_REVIEW_NEEDED',
                level: 'low',
                message: `已修改 ${this.codeFilesEdited.size} 个代码文件，建议派独立只读 reviewer/verifier 子 Agent 交叉核验`,
            });
        }
        return out;
    }

    nextRecommendedAction() {
        if (this.verificationGate === 'failed') {
            return `Fix the root cause of the failing check (${this.lastVerifyCommand || 'verification'}) and re-run until green.`;
        }
        if (this.verificationGate === 'unverified' && this.codeFilesEdited.size > 0) {
            return `Run tests/build/typecheck to verify ${this.codeFilesEdited.size} edited code file(s)${this.needsIndependentReview ? ', then optionally dispatch an independent read-only verifier/reviewer' : ''}.`;
        }
        if (this.consecutiveExplores >= EXPLORE_STALL_THRESHOLD && this.modifiedFiles.size === 0) {
            return 'Synthesize exploration findings into a concise plan and begin implementation.';
        }
        if (this.phase === 'complete') {
            return 'Turn completed cleanly; ready for next user objective.';
        }
        return `Continue in ${this.phase} phase.`;
    }

    /** 供桌面实时 UI 流水线与 trajectory-doctor 读取的精简结构化快照 */
    snapshot() {
        const stageIndex = this.phase === 'complete'
            ? 4
            : this.phase === 'verify'
                ? 3
                : (this.phase === 'execute' || this.phase === 'recovery')
                    ? 2
                    : this.phase === 'plan'
                        ? 1
                        : 0;
        return {
            phase: this.phase,
            stageIndex,
            visited: [...this.visitedPhases],
            totalSteps: this.totalSteps,
            turnIndex: this.turnIndex,
            verificationGate: this.verificationGate,
            lastVerifyCommand: this.lastVerifyCommand,
            modifiedFileCount: this.modifiedFiles.size,
            codeFileCount: this.codeFilesEdited.size,
            editStreakWithoutVerify: this.editStreakWithoutVerify,
            consecutiveExplores: this.consecutiveExplores,
            needsIndependentReview: this.needsIndependentReview,
            independentReviewDone: this.independentReviewDone,
            countsByPhase: { ...this.countsByPhase },
            alerts: this.alerts(),
            recentTransitions: this.transitions.slice(-8),
            nextAction: this.nextRecommendedAction(),
            updatedAt: this.lastUpdatedAt,
        };
    }

    /** 生成零 LLM 成本的结构化跨窗口交接蓝图（Shift-Handoff Ledger） */
    buildShiftHandoffText() {
        if (this.totalSteps === 0 && this.modifiedFiles.size === 0)
            return '';
        const snap = this.snapshot();
        const lines = [
            `Current Phase: ${snap.phase} (steps=${snap.totalSteps}, verifyGate=${snap.verificationGate}${snap.lastVerifyCommand ? `, lastCheck=\`${snap.lastVerifyCommand}\`` : ''})`,
        ];
        if (this.modifiedFiles.size > 0) {
            const list = [...this.modifiedFiles].slice(-12).join(', ');
            lines.push(`Modified Files (${this.modifiedFiles.size}): ${list}`);
        }
        if (snap.alerts.length) {
            lines.push(`Active Flow Guards: ${snap.alerts.map(a => `${a.code}(${a.message})`).join('; ')}`);
        }
        lines.push(`Next Recommended Action: ${snap.nextAction}`);
        return `Execution state-machine shift handoff (deterministic; use to resume exact phase without re-exploring from scratch):\n<execution-flow>\n${lines.join('\n')}\n</execution-flow>`;
    }
}
