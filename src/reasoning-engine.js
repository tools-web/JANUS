// JANUS 原创安全推理与验证引擎（纯 Node 零依赖，干净室实现）。
// 工程设计灵感记录见 docs/agent-integration-sources.md（仅吸收公开架构思想，不含任何第三方源码）。
//
// 核心职责：
// 1. 能力前提校验（evaluateIntentPreconditions）：支持 `c001` 与固定版本 `c001@v2` 依赖检查。
// 2. 探索价值 vs 执行成本可解释评分（rankIntentsByValueCost）：
//    - 将评分元数据与业务观察事实严格分离（启发式调度分，不代表漏洞概率，不自动作为新证据唤醒循环）。
//    - 结合多视角配额均衡（explore / bizlogic / counter）与等待补偿（防低频方向饿死）。
// 3. 独立复核防自证校验（validateIndependentVerification）：
//    - 复核意图必须不同于原发现意图（verifierIntentId !== originIntentId）。
//    - 证明事实不能直接复用原发现事实（proofFactId !== originFactId）。
//    - 判定 `verified` 时必须引用有效且互异的「基线 + 证明 + 负对照」三元组事实 ID。
// 4. 覆盖矩阵（buildCoverageMatrix）：统计视角分布、主体×题目能力边界与未覆盖视角。

export const FACT_STATUSES = Object.freeze(['valid', 'revised', 'invalidated', 'contested']);
export const INTENT_PERSPECTIVES = Object.freeze(['explore', 'bizlogic', 'counter']);
export const CAPABILITY_KINDS = Object.freeze(['auth', 'role', 'tenant', 'crypto', 'route', 'exec', 'pivot']);
export const CAPABILITY_STATUSES = Object.freeze(['active', 'revoked', 'expired']);
export const FINDING_STATUSES = Object.freeze(['draft', 'needs_evidence', 'verified', 'not_reproduced', 'invalidated']);
export const FINDING_SEVERITIES = Object.freeze(['critical', 'high', 'medium', 'low', 'info']);
export const KB_STATUSES = Object.freeze(['candidate', 'active', 'caution', 'retracted']);
export const KB_FEEDBACK_OUTCOMES = Object.freeze(['effective', 'inapplicable', 'doubtful', 'contradicted']);

export const DEFAULT_PERSPECTIVE_SHARES = Object.freeze({
    explore: 0.45,
    bizlogic: 0.35,
    counter: 0.20,
});

export const HEURISTIC_SCORE_CAVEAT = '调度评分仅用于排队启发式与视角配额均衡，不代表漏洞存在概率，也不构成新的有效业务证据。';

/** 解析能力依赖引用，如 "c001" 或 "c001@v2" */
export function parseCapabilityRef(raw) {
    const s = String(raw ?? '').trim();
    if (!s) return null;
    const m = s.match(/^([A-Za-z0-9_.-]+?)(?:@v?(\d+))?$/i);
    if (!m) return { ref: s.toLowerCase(), minVersion: null, raw: s };
    return {
        ref: m[1].toLowerCase(),
        minVersion: m[2] ? Number(m[2]) : null,
        raw: s,
    };
}

/** 评估一条意图对能力与事实前提的满足情况 */
export function evaluateIntentPreconditions(intent, factsById, capsByIdOrName) {
    const blockedReasons = [];
    const metCaps = [];
    const validFacts = [];
    const staleFacts = [];

    for (const fid of Array.isArray(intent?.from) ? intent.from : []) {
        const key = String(fid).trim().toLowerCase();
        const f = factsById.get(key);
        if (!f) {
            staleFacts.push({ id: key, reason: 'missing' });
            continue;
        }
        const st = f.status || 'valid';
        if (st === 'invalidated') {
            staleFacts.push({ id: f.id, reason: 'invalidated' });
            blockedReasons.push(`前提事实 [${f.id}] 已失效（invalidated）`);
        }
        else if (st === 'contested') {
            staleFacts.push({ id: f.id, reason: 'contested' });
        }
        else {
            validFacts.push(f.id);
        }
    }

    for (const rawReq of Array.isArray(intent?.requires) ? intent.requires : []) {
        const parsed = parseCapabilityRef(rawReq);
        if (!parsed) continue;
        const cap = capsByIdOrName.get(parsed.ref);
        if (!cap) {
            blockedReasons.push(`缺少前置能力 "${parsed.raw}"`);
            continue;
        }
        const capStatus = cap.status || 'active';
        if (capStatus !== 'active') {
            blockedReasons.push(`能力 [${cap.id}] ${cap.name} 状态为 ${capStatus}`);
            continue;
        }
        const capVer = Number(cap.version) || 1;
        if (parsed.minVersion !== null && capVer !== parsed.minVersion) {
            blockedReasons.push(`能力 [${cap.id}] 版本已变更（需要 v${parsed.minVersion}，当前 v${capVer}）`);
            continue;
        }
        metCaps.push(`${cap.id}@v${capVer}`);
    }

    return {
        ready: blockedReasons.length === 0,
        blockedReasons,
        metCaps,
        validFacts,
        staleFacts,
    };
}

/**
 * 探索价值 vs 执行成本联合评分 + 多视角配额均衡 + 等待补偿。
 * 纯函数、零副作用，绝不修改输入节点，不写入事实事件。
 */
export function rankIntentsByValueCost({
    facts = [],
    intents = [],
    capabilities = [],
    nowMs = Date.now(),
    perspectiveShares = DEFAULT_PERSPECTIVE_SHARES,
    includeParked = true,
} = {}) {
    const factsById = new Map();
    for (const f of facts) {
        if (f?.id) factsById.set(String(f.id).toLowerCase(), f);
    }
    const capsByKey = new Map();
    for (const c of capabilities) {
        if (!c?.id) continue;
        capsByKey.set(String(c.id).toLowerCase(), c);
        if (c.name) capsByKey.set(String(c.name).trim().toLowerCase(), c);
    }

    // 统计各视角已消耗的活跃/完成执行份额，用于配额补偿
    const spentByPerspective = { explore: 0, bizlogic: 0, counter: 0 };
    let totalSpentUnits = 0;
    for (const it of intents) {
        if (!it || it.status === 'open') continue;
        const p = INTENT_PERSPECTIVES.includes(it.perspective) ? it.perspective : 'explore';
        const units = 1 + Math.max(0, Number(it.spentMinutes) || 0) / 10;
        spentByPerspective[p] += units;
        totalSpentUnits += units;
    }

    const actionable = intents.filter(i =>
        i && (i.status === 'open' || i.status === 'active' || (includeParked && i.status === 'parked')));

    const ranked = [];
    const blocked = [];

    for (const it of actionable) {
        const perspective = INTENT_PERSPECTIVES.includes(it.perspective) ? it.perspective : 'explore';
        const pre = evaluateIntentPreconditions(it, factsById, capsByKey);
        const factors = [];
        const addFactor = (code, label, delta) => {
            const v = Math.round(delta * 100) / 100;
            if (v !== 0) factors.push({ code, label, delta: v });
            return v;
        };

        let score = 0;
        // 1. 有效事实前提支撑（封顶 +24）
        score += addFactor('valid_premises', `有效事实前提 (${pre.validFacts.length})`, Math.min(24, pre.validFacts.length * 8));
        // 2. 已满足的活跃能力前提（封顶 +18）
        score += addFactor('met_capabilities', `已就绪能力 (${pre.metCaps.length})`, Math.min(18, pre.metCaps.length * 9));
        // 3. 预期解锁新能力加分
        if (it.unlocksCapability) {
            score += addFactor('capability_unlock', `可解锁能力: ${it.unlocksCapability}`, 14);
        }
        // 4. 明确可证伪条件与停止条件（提高判别信息量）
        if (it.falsifyCondition) {
            score += addFactor('falsifiable', '具备可证伪条件', perspective === 'counter' ? 12 : 8);
        }
        if (it.stopCondition) {
            score += addFactor('stop_bound', '具备停止边界', 4);
        }
        // 5. 上游事实修订触发的优先重核
        if (it.needsRecheck) {
            score += addFactor('recheck_required', '上游事实已修订待重核', 16);
        }
        // 6. 多视角配额均衡补偿（低于目标配额的视角获得正补偿，避免反向假设/业务逻辑饿死）
        const targetShare = Number(perspectiveShares?.[perspective]) || DEFAULT_PERSPECTIVE_SHARES[perspective];
        if (totalSpentUnits > 0) {
            const actualShare = spentByPerspective[perspective] / totalSpentUnits;
            const deficit = targetShare - actualShare;
            if (Math.abs(deficit) >= 0.03) {
                const clamped = Math.max(-10, Math.min(15, deficit * 30));
                score += addFactor('perspective_balance', `视角配额均衡 (${perspective})`, clamped);
            }
        }
        else if (perspective === 'bizlogic' || perspective === 'counter') {
            score += addFactor('perspective_seed', `多视角冷启动 (${perspective})`, 4);
        }
        // 7. 等待时间补偿（防止低频方向永久沉底，封顶 +14）
        const refTs = Date.parse(it.updatedAt || it.createdAt || '');
        const waitMin = Number.isFinite(refTs) ? Math.max(0, (nowMs - refTs) / 60_000) : 0;
        if (it.status === 'open' && waitMin >= 5) {
            score += addFactor('wait_compensation', `等待补偿 (${Math.round(waitMin)}m)`, Math.min(14, Math.log2(1 + waitMin / 5) * 4.5));
        }
        // 8. 重复尝试与耗时成本衰减
        const attempts = Math.max(0, Number(it.attempts) || 0);
        if (attempts > 0) {
            score += addFactor('repeat_attempts', `重复尝试衰减 (${attempts}次)`, -Math.min(28, attempts * 7));
        }
        const spentMin = Math.max(0, Number(it.spentMinutes) || 0);
        if (spentMin > 0) {
            score += addFactor('time_cost', `已耗执行时间 (${Math.round(spentMin)}m)`, -Math.min(22, spentMin * 0.6));
        }
        if (it.status === 'parked') {
            score += addFactor('parked_penalty', '已挂起方向', -18);
        }
        if (!pre.ready) {
            score += addFactor('blocked_precondition', '前置能力/事实未满足', -40);
        }

        const item = {
            id: it.id,
            title: it.title,
            topic: it.topic || '',
            status: it.status,
            perspective,
            angle: it.angle || '',
            owner: it.owner || '',
            score: Math.round(score * 100) / 100,
            ready: pre.ready,
            needsRecheck: Boolean(it.needsRecheck),
            recheckReason: it.recheckReason || '',
            blockedReasons: pre.blockedReasons,
            metCaps: pre.metCaps,
            falsifyCondition: it.falsifyCondition || '',
            stopCondition: it.stopCondition || '',
            attempts,
            spentMinutes: spentMin,
            factors,
        };

        if (pre.ready) ranked.push(item);
        else blocked.push(item);
    }

    ranked.sort((a, b) => (b.score - a.score) || a.id.localeCompare(b.id));
    blocked.sort((a, b) => (b.score - a.score) || a.id.localeCompare(b.id));

    return {
        heuristicOnly: true,
        caveat: HEURISTIC_SCORE_CAVEAT,
        perspectiveShares: { ...DEFAULT_PERSPECTIVE_SHARES, ...perspectiveShares },
        spentByPerspective: Object.fromEntries(
            Object.entries(spentByPerspective).map(([k, v]) => [k, Math.round(v * 100) / 100])
        ),
        rankedCount: ranked.length,
        blockedCount: blocked.length,
        ranked,
        blocked,
    };
}

/**
 * 校验漏洞/结论的独立复核请求，严格禁止「原发现自行证明自己」。
 * 返回 `{ ok, errors[] }`。
 */
export function validateIndependentVerification({
    finding,
    verdict,
    verifierIntentId = '',
    baselineFactId = '',
    proofFactId = '',
    negativeControlFactId = '',
    factsById = new Map(),
    intentsById = new Map(),
} = {}) {
    const errors = [];
    if (!finding) return { ok: false, errors: ['Finding does not exist.'] };

    const cleanVerdict = String(verdict ?? '').trim().toLowerCase();
    const allowedVerdicts = new Set(['verified', 'not_reproduced', 'needs_evidence', 'invalidated']);
    if (!allowedVerdicts.has(cleanVerdict)) {
        errors.push(`Invalid verdict "${verdict}" (expected verified | not_reproduced | needs_evidence | invalidated).`);
    }

    const vIntent = String(verifierIntentId ?? '').trim().toLowerCase();
    const origIntent = String(finding.originIntentId ?? '').trim().toLowerCase();
    if (!vIntent) {
        errors.push('Independent verification requires verifierIntentId.');
    }
    else {
        if (origIntent && vIntent === origIntent) {
            errors.push(`Self-certification blocked: verifierIntentId (${vIntent}) must differ from discovery originIntentId (${origIntent}).`);
        }
        if (intentsById.size > 0 && !intentsById.has(vIntent)) {
            errors.push(`Verifier intent "${vIntent}" not found in graph.`);
        }
    }

    const bId = String(baselineFactId ?? '').trim().toLowerCase();
    const pId = String(proofFactId ?? '').trim().toLowerCase();
    const nId = String(negativeControlFactId ?? '').trim().toLowerCase();
    const origFact = String(finding.originFactId ?? '').trim().toLowerCase();

    const checkValidFact = (fid, label) => {
        if (!fid) return;
        const f = factsById.get(fid);
        if (!f) {
            errors.push(`${label} fact "${fid}" not found in graph.`);
        }
        else if ((f.status || 'valid') === 'invalidated') {
            errors.push(`${label} fact "${fid}" is invalidated and cannot certify a finding.`);
        }
    };

    if (cleanVerdict === 'verified') {
        if (!bId) errors.push('Verdict "verified" requires baselineFactId (normal baseline observation).');
        if (!pId) errors.push('Verdict "verified" requires proofFactId (fresh independent exploit/repro proof).');
        if (!nId) errors.push('Verdict "verified" requires negativeControlFactId (negative control / boundary check).');
        if (origFact && pId && pId === origFact) {
            errors.push(`Self-certification blocked: proofFactId (${pId}) cannot reuse the original discovery fact (${origFact}).`);
        }
        const present = [bId, pId, nId].filter(Boolean);
        if (new Set(present).size !== present.length) {
            errors.push('baselineFactId, proofFactId, and negativeControlFactId must be distinct fact IDs.');
        }
        checkValidFact(bId, 'Baseline');
        checkValidFact(pId, 'Proof');
        checkValidFact(nId, 'Negative control');
    }
    else {
        checkValidFact(bId, 'Baseline');
        checkValidFact(pId, 'Proof');
        checkValidFact(nId, 'Negative control');
    }

    return { ok: errors.length === 0, errors };
}

/** 检测同上下文中的矛盾事实断言 */
export function detectContradictoryFacts(facts = []) {
    const conflicts = [];
    const seenPairs = new Set();
    const groups = new Map();

    for (const f of facts) {
        if (!f || (f.status || 'valid') === 'invalidated') continue;
        if (f.status === 'contested') {
            conflicts.push({
                ids: [f.id],
                topic: f.topic || '',
                context: f.context || {},
                reason: `Fact [${f.id}] "${f.title}" is explicitly marked contested.`,
            });
            continue;
        }
        const ctx = f.context || {};
        const key = `${(f.topic || '').toLowerCase()}|${(ctx.app || '').toLowerCase()}|${(ctx.principal || '').toLowerCase()}|${(ctx.env || '').toLowerCase()}|${f.kind}`;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(f);
    }

    const POLAR_KEYS = ['allowed', 'access', 'vulnerable', 'reachable', 'auth_required', 'claim'];
    for (const arr of groups.values()) {
        if (arr.length < 2) continue;
        for (let i = 0; i < arr.length; i++) {
            for (let j = i + 1; j < arr.length; j++) {
                const a = arr[i];
                const b = arr[j];
                if (!a.data || !b.data) continue;
                // 若带 target/endpoint 字段且明显指向不同对象，则不算矛盾
                const epA = String(a.data.endpoint || a.data.target || a.data.resource || '').toLowerCase();
                const epB = String(b.data.endpoint || b.data.target || b.data.resource || '').toLowerCase();
                if (epA && epB && epA !== epB) continue;
                for (const pk of POLAR_KEYS) {
                    const va = a.data[pk];
                    const vb = b.data[pk];
                    if (va !== undefined && vb !== undefined && String(va).toLowerCase() !== String(vb).toLowerCase()) {
                        const pairKey = [a.id, b.id, pk].sort().join(':');
                        if (seenPairs.has(pairKey)) continue;
                        seenPairs.add(pairKey);
                        conflicts.push({
                            ids: [a.id, b.id],
                            topic: a.topic || b.topic || '',
                            context: a.context || b.context || {},
                            key: pk,
                            values: [String(va), String(vb)],
                            reason: `Same-context facts [${a.id}] (${pk}=${va}) and [${b.id}] (${pk}=${vb}) contradict each other.`,
                        });
                    }
                }
            }
        }
    }
    return conflicts;
}

/** 构造多视角与主体能力覆盖矩阵（用于桌面端展示与未覆盖范围提示） */
export function buildCoverageMatrix({ facts = [], intents = [], findings = [], capabilities = [] } = {}) {
    const perspectiveCounts = { explore: 0, bizlogic: 0, counter: 0 };
    const topics = new Set();
    const principals = new Set();

    for (const f of facts) {
        if (f?.topic) topics.add(f.topic);
        if (f?.context?.principal) principals.add(f.context.principal);
    }
    for (const c of capabilities) {
        if (c?.topic) topics.add(c.topic);
        if (c?.principal) principals.add(c.principal);
    }
    for (const it of intents) {
        if (it?.topic) topics.add(it.topic);
        const p = INTENT_PERSPECTIVES.includes(it?.perspective) ? it.perspective : 'explore';
        perspectiveCounts[p]++;
    }

    const uncoveredPerspectives = INTENT_PERSPECTIVES.filter(p => perspectiveCounts[p] === 0);
    const byTopic = [...topics].map(topic => {
        const tIntents = intents.filter(i => i.topic === topic);
        const tCaps = capabilities.filter(c => c.topic === topic);
        const tFindings = findings.filter(d => d.topic === topic);
        const coveredP = INTENT_PERSPECTIVES.filter(p => tIntents.some(i => (i.perspective || 'explore') === p));
        return {
            topic,
            activeCaps: tCaps.filter(c => (c.status || 'active') === 'active').length,
            revokedCaps: tCaps.filter(c => (c.status || 'active') !== 'active').length,
            intentsTotal: tIntents.length,
            intentsRecheck: tIntents.filter(i => i.needsRecheck).length,
            findingsVerified: tFindings.filter(d => d.status === 'verified').length,
            findingsPending: tFindings.filter(d => d.status === 'draft' || d.status === 'needs_evidence').length,
            coveredPerspectives: coveredP,
            missingPerspectives: INTENT_PERSPECTIVES.filter(p => !coveredP.includes(p)),
        };
    });

    const findingStats = {
        total: findings.length,
        verified: findings.filter(d => d.status === 'verified').length,
        pending: findings.filter(d => d.status === 'draft' || d.status === 'needs_evidence').length,
        notReproduced: findings.filter(d => d.status === 'not_reproduced').length,
        invalidated: findings.filter(d => d.status === 'invalidated').length,
    };

    return {
        perspectiveCounts,
        uncoveredPerspectives,
        principals: [...principals],
        topicCount: topics.size,
        activeCapCount: capabilities.filter(c => (c.status || 'active') === 'active').length,
        revokedCapCount: capabilities.filter(c => (c.status || 'active') !== 'active').length,
        findingStats,
        byTopic,
    };
}
