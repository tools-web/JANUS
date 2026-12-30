// 2.52.0：Reflexion 双环自我反思、检查点回滚顾问与程序化经验蒸馏引擎（零依赖、零 LLM 消耗）
// 1. 失败根因确定性归类（syntax / type / import / assertion / edit_mismatch / permission / network / timeout_oom）；
// 2. 连续失败或验收未过时生成零前缀缓存击穿的尾部 <reflexion-critique> 自我反思块；
// 3. 追踪最近一次绿色验收检查点，连续 >=2 次验收失败且已改多文件时给出 [Rollback Advisory] 回滚建议；
// 4. 当先前失败的检查或工具经修复后转为通过时，自动蒸馏 1 行程序化经验（Procedural Lesson）跨压缩留存。

const FAILURE_PATTERNS = [
    { category: 'syntax_error', re: /\b(?:SyntaxError|IndentationError|ParserError|Unexpected token|Unexpected EOF)\b/i, pivot: 'Inspect the exact failing line/brace/quote with Read before editing; do not patch blindly.' },
    { category: 'type_error', re: /\b(?:TypeError|ReferenceError|AttributeError|error TS\d{4}|cannot read propert|is not a function|is not defined)\b/i, pivot: 'Check the symbol definition, import name, and nullability at the call site.' },
    { category: 'missing_module', re: /\b(?:ModuleNotFoundError|Cannot find module|ERR_MODULE_NOT_FOUND|ImportError|No module named)\b/i, pivot: 'Verify the package/relative path or switch to a built-in zero-dependency tool / correct interpreter.' },
    { category: 'assertion_failure', re: /\b(?:AssertionError|AssertionFailed|Expected values to be|FAIL\b|✖|not equal|toBe\(|toEqual\()\b/i, pivot: 'Compare expected vs actual contract carefully; verify whether the implementation or assumption drifted.' },
    { category: 'edit_mismatch', re: /\b(?:old_string not found|Hashline mismatch|modified since read|matches multiple)\b/i, pivot: 'Use the fresh Hashline anchors from the error or Read the exact region before retrying Edit.' },
    { category: 'permission_denied', re: /\b(?:EACCES|EPERM|Permission denied|Access is denied|Operation not permitted|EBUSY|locked)\b/i, pivot: 'Check file locks, ownership, or read-only constraints instead of retrying the same write.' },
    { category: 'timeout_oom', re: /\b(?:ETIMEDOUT|timed out|JavaScript heap out of memory|ENOMEM|MemoryError|Killed\b|SIGKILL|SIGTERM)\b/i, pivot: 'Narrow the input scope, stream/chunk the workload, or run long tasks in background.' },
    { category: 'network_error', re: /\b(?:ECONNREFUSED|ECONNRESET|ENOTFOUND|HTTP\/[\d.]+\s+(?:401|403|404|429|500|502|503))\b/i, pivot: 'Verify service availability, auth headers, or rate-limit backoff before retrying.' },
    { category: 'command_not_found', re: /\b(?:command not found|is not recognized as an internal or external command|CommandNotFoundException)\b/i, pivot: 'Check installed binaries with where/which or use a built-in tool / WSL equivalent.' },
];

/** 对失败工具结果做毫秒级根因分类并提取最凝练的观测差异行 */
export function classifyFailurePattern(rawText = '') {
    const s = String(rawText ?? '');
    const lines = s.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    for (const p of FAILURE_PATTERNS) {
        if (p.re.test(s)) {
            const hitLine = lines.find(l => p.re.test(l)) || lines[0] || p.category;
            return {
                category: p.category,
                pivot: p.pivot,
                excerpt: hitLine.slice(0, 160),
            };
        }
    }
    return {
        category: 'runtime_error',
        pivot: 'Inspect the exact stderr/output above and test a smaller isolated hypothesis before editing further.',
        excerpt: (lines.find(l => /error|fail|exception/i.test(l)) || lines[0] || 'command failed').slice(0, 160),
    };
}

export class ReflexionEngine {
    consecutiveFailures = 0;
    consecutiveVerifyFailures = 0;
    lastFailure = null;
    safeCheckpoint = null; // { checkpointId, turn, at }
    filesModifiedSinceSafe = new Set();
    critiquesIssued = 0;
    rollbackAdvisories = 0;
    lessons = []; // Procedural memory lessons distilled after verified recovery
    maxLessons = 16;

    /** 记录最近一次已知安全/验收通过的检查点（供连续失败漂移时提供精准回滚坐标） */
    noteSafeCheckpoint({ checkpointId = '', turn = 0, now = Date.now() } = {}) {
        this.safeCheckpoint = { checkpointId: String(checkpointId || ''), turn: Number(turn) || 0, at: now };
        this.filesModifiedSinceSafe.clear();
        this.consecutiveVerifyFailures = 0;
    }

    noteFileModified(filePath = '') {
        const fp = String(filePath ?? '').trim();
        if (fp)
            this.filesModifiedSinceSafe.add(fp);
    }

    /**
     * 观察工具执行结果：
     * - 失败时：更新失败计数，若达到连续失败 >=2 或验收失败，返回结构化 <reflexion-critique> 尾部提示；
     * - 成功时：若先前存在活跃失败且本次验证/同类工具转绿，自动蒸馏 1 条可复用程序化经验（Procedural Lesson）。
     */
    observe({ toolName = '', input = {}, text = '', isError = false, isVerify = false, checkpointCount = 0, now = Date.now() } = {}) {
        const name = String(toolName || '').trim();
        if (!name)
            return { critique: '', lesson: null, rollbackRecommended: false };

        if (isError) {
            this.consecutiveFailures++;
            if (isVerify)
                this.consecutiveVerifyFailures++;
            const cls = classifyFailurePattern(text);
            const target = typeof input?.command === 'string'
                ? input.command.trim().replace(/\s+/g, ' ').slice(0, 100)
                : String(input?.file_path ?? input?.path ?? '').trim().slice(-80);
            this.lastFailure = {
                tool: name,
                target,
                category: cls.category,
                excerpt: cls.excerpt,
                pivot: cls.pivot,
                isVerify: Boolean(isVerify),
                at: now,
            };

            const shouldCritique = Boolean(isVerify) || this.consecutiveFailures >= 2;
            if (!shouldCritique)
                return { critique: '', lesson: null, rollbackRecommended: false };

            const rollbackRecommended = this.consecutiveVerifyFailures >= 2
                && this.filesModifiedSinceSafe.size >= 2
                && (Boolean(this.safeCheckpoint) || checkpointCount > 0);
            if (rollbackRecommended)
                this.rollbackAdvisories++;

            this.critiquesIssued++;
            const lines = [
                `<reflexion-critique category="${cls.category}" streak="${this.consecutiveFailures}">`,
                `Observed: ${cls.excerpt}`,
                `Pivot: ${cls.pivot}`,
            ];
            if (this.filesModifiedSinceSafe.size > 0) {
                lines.push(`Modified since last green check (${this.filesModifiedSinceSafe.size}): ${[...this.filesModifiedSinceSafe].slice(-5).join(', ')}`);
            }
            if (rollbackRecommended) {
                const cpHint = this.safeCheckpoint?.checkpointId
                    ? `checkpoint ${this.safeCheckpoint.checkpointId} (turn ${this.safeCheckpoint.turn})`
                    : `${checkpointCount} saved checkpoint(s)`;
                lines.push(`[Rollback Advisory] ${this.consecutiveVerifyFailures} consecutive verification failures across ${this.filesModifiedSinceSafe.size} edited files. Consider reverting/narrowing changes back to ${cpHint} instead of stacking speculative patches.`);
            }
            lines.push('</reflexion-critique>');
            return { critique: lines.join('\n'), lesson: null, rollbackRecommended };
        }

        // 成功路径：检查是否完成了对先前失败的有效恢复，若是则蒸馏程序化经验
        let distilled = null;
        if (this.lastFailure && (isVerify || this.lastFailure.tool === name)) {
            const prev = this.lastFailure;
            const resolvedBy = typeof input?.command === 'string'
                ? input.command.trim().replace(/\s+/g, ' ').slice(0, 90)
                : name;
            const edited = [...this.filesModifiedSinceSafe].slice(-4);
            distilled = {
                id: `L${this.lessons.length + 1}`,
                category: prev.category,
                failedSignal: prev.excerpt.slice(0, 100),
                resolvedBy,
                editedFiles: edited,
                at: now,
            };
            // 按 category + failedSignal 去重刷新
            const dupIdx = this.lessons.findIndex(l => l.category === distilled.category && l.failedSignal === distilled.failedSignal);
            if (dupIdx >= 0)
                this.lessons.splice(dupIdx, 1);
            this.lessons.push(distilled);
            if (this.lessons.length > this.maxLessons)
                this.lessons.splice(0, this.lessons.length - this.maxLessons);
            this.lastFailure = null;
        }
        this.consecutiveFailures = 0;
        if (isVerify) {
            this.consecutiveVerifyFailures = 0;
            this.filesModifiedSinceSafe.clear();
        }
        return { critique: '', lesson: distilled, rollbackRecommended: false };
    }

    /** 跨压缩导出结构化程序化经验账本（Procedural Memory） */
    formatProceduralLessonsBlock(maxItems = 8) {
        if (!this.lessons.length)
            return '';
        const rows = this.lessons.slice(-maxItems).map(l => {
            const files = l.editedFiles?.length ? ` [files: ${l.editedFiles.join(', ')}]` : '';
            return `- [${l.category}] After "${l.failedSignal}" → verified via \`${l.resolvedBy}\`${files}`;
        });
        return `Verified procedural recovery lessons from this session (do not regress these fixes):\n<procedural-lessons>\n${rows.join('\n')}\n</procedural-lessons>`;
    }

    summary() {
        return {
            consecutiveFailures: this.consecutiveFailures,
            consecutiveVerifyFailures: this.consecutiveVerifyFailures,
            critiquesIssued: this.critiquesIssued,
            rollbackAdvisories: this.rollbackAdvisories,
            modifiedSinceSafe: this.filesModifiedSinceSafe.size,
            lessonCount: this.lessons.length,
            recentLessons: this.lessons.slice(-5),
            lastFailure: this.lastFailure ? { category: this.lastFailure.category, tool: this.lastFailure.tool, excerpt: this.lastFailure.excerpt } : null,
        };
    }
}
