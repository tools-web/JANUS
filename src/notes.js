// 0.16.0 侦查笔记本：长任务里“知道了什么”的结构化记录（目标、已确认的事实和证据、待验证的假设、已排除的方向、flag 候选）。
// 参考 Anthropic「Effective harnesses for long-running agents」（进度用 JSON 记、模型只改状态不整份重写）、
// ConPAct（arXiv 2609.38891，结构化的状态断言）、Scaling Test-Time Compute for Agentic Coding（arXiv 2604.16529，
// 轨迹压成“假设 / 进展 / 失败原因”）。
// 笔记不单独存盘：由对话里的 Notes 调用按顺序重放得出，压缩时整份写进摘要消息的 meta，之后接着重放——会话保存、
// 回滚、分叉都自动跟着走。条目 id 由调用 id 派生（并行调用、重放顺序不同也不会对不上）。
export const NOTE_KINDS = ['goal', 'fact', 'hypothesis', 'flag', 'answer'];
export const NOTE_STATUS = ['open', 'confirmed', 'ruled_out'];
/** Sapper 事实子类型（可选字段，兼容原有 Notes 结构与重放） */
export const SAPPER_FACT_KINDS = ['host', 'service', 'cred', 'vuln', 'loot', 'flag', 'note'];
const MAX_FACT_DATA_KEYS = 16;
const FACT_DATA_KEY_RE = /^[A-Za-z0-9_.-]{1,40}$/;
function cleanFactKind(raw) {
    const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    return SAPPER_FACT_KINDS.includes(s) ? s : undefined;
}
function cleanFactData(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
        return undefined;
    const out = {};
    let count = 0;
    for (const [k, v] of Object.entries(raw)) {
        if (count >= MAX_FACT_DATA_KEYS)
            break;
        if (!FACT_DATA_KEY_RE.test(k))
            continue;
        if (typeof v === 'string') {
            const t = clip(v, 240);
            if (t) {
                out[k] = t;
                count++;
            }
        }
        else if ((typeof v === 'number' && Number.isFinite(v)) || typeof v === 'boolean') {
            out[k] = v;
            count++;
        }
    }
    return count ? out : undefined;
}
const MAX_ITEMS = 120;
/** 超过 SOFT_CAP 条就开始压缩归档旧记录；每次多清 ARCHIVE_BATCH 条，避免每加一条就压一次 */
const SOFT_CAP = 70;
const ARCHIVE_BATCH = 12;
const TEXT_CHARS = 600;
const EVIDENCE_CHARS = 400;
const TOPIC_CHARS = 80;
/** 放进上下文的笔记最多这么多字（太长时先省略已排除方向的原因和较早的证据） */
export const VIEW_CHARS = 1800;
export const emptyNotes = () => ({ items: [] });
const clip = (s, n) => {
    const t = String(s ?? '').replace(/\s+\n/g, '\n').trim();
    return t.length > n ? `${t.slice(0, n)}…` : t;
};
/** 这次调用新加条目的 id 前缀：调用 id 的最后 4 位（字母数字） */
export function idPrefix(callId) {
    const s = String(callId ?? '').replace(/[^A-Za-z0-9]/g, '');
    return (s.slice(-4) || Math.random().toString(36).slice(2, 6)).toLowerCase();
}
/**
 * 把一次 Notes 调用的操作作用到笔记上（不修改原对象）。返回新笔记、新加的 id、出错的操作。
 * add:    { action: 'add', kind, text, evidence? }
 * update: { action: 'update', id, status?, text?, evidence?, reason? }
 */
/** 笔记过多时自动压缩重点（0.28，参考 DeepSeek harness 的“上下文管理”）：把旧的死路、已验证的假设
 *  按题目归档成一条摘要，关键事实、答案、flag、还没验证的假设都原样保留。确定性：重放会得到同样结果。 */
function archiveOld(items, pre) {
    if (items.length <= SOFT_CAP)
        return items;
    const essential = (x) => x.arch || x.kind === 'goal' || x.kind === 'answer' || x.kind === 'flag'
        || (x.kind === 'hypothesis' && x.status === 'open')
        || (x.kind === 'fact' && x.status !== 'ruled_out' && Boolean(x.evidence));
    const droppable = items.filter(x => !essential(x));
    const toArch = droppable.slice(0, Math.max(0, items.length - SOFT_CAP + ARCHIVE_BATCH));
    if (toArch.length < 4)
        return items;
    const drop = new Set(toArch);
    const byTopic = new Map();
    for (const x of toArch) {
        const key = x.topic || '';
        if (!byTopic.has(key))
            byTopic.set(key, []);
        byTopic.get(key).push(x);
    }
    const kept = items.filter(x => !drop.has(x));
    let k = 0;
    for (const [topic, arr] of byTopic) {
        const gist = clip(arr.map(x => x.text).join('；'), 500);
        kept.push({ id: `${pre}.a${++k}`, kind: 'fact', status: 'confirmed', arch: true, ...(topic ? { topic } : {}), text: `已归档 ${arr.length} 条旧记录（排除的死路 / 已验证的假设）：${gist}` });
    }
    return kept;
}
// Optional display provenance. Keep exactly what was attached to this note, never
// the currently running/recent task. Existing notes without provenance are unchanged.
function noteOwnerFields(op,prev={}) {
    const clean=x=>typeof x==='number'&&Number.isSafeInteger(x)?String(x):typeof x==='string'&&x.length<=512&&!/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(x)?x.trim():'';
    const keys=['groundId','challengeId','challengeName','goalId'],out={};
    const changedRef=['groundId','challengeId','goalId'].some(k=>op[k]!==undefined&&clean(op[k])!==clean(prev[k]));
    for(const k of keys){
        if(op[k]===undefined){if(changedRef && k==='challengeName' && prev[k])out[k]=undefined;continue;}
        const v=clean(op[k]);if(v || prev[k])out[k]=v||undefined;
    }
    return out;
}
export function applyNoteOps(state, ops, callId) {
    let items = (state?.items ?? []).map(x => ({ ...x }));
    const added = [];
    const errors = [];
    const pre = idPrefix(callId);
    let k = 0;
    for (const op of Array.isArray(ops) ? ops : []) {
        const action = op?.action ?? (op?.id ? 'update' : 'add');
        if (action === 'add') {
            const kind = NOTE_KINDS.includes(op.kind) ? op.kind : undefined;
            const text = clip(op.text, TEXT_CHARS);
            if (!kind || !text) {
                errors.push(`add needs kind (${NOTE_KINDS.join(' | ')}) and text`);
                continue;
            }
            let id = `${pre}.${++k}`;
            while (items.some(x => x.id === id))
                id = `${pre}.${++k}`;
            const status = NOTE_STATUS.includes(op.status) ? op.status : kind === 'fact' ? 'confirmed' : 'open';
            const topic = clip(op.topic, TOPIC_CHARS);
            const factKind = cleanFactKind(op.factKind);
            const data = cleanFactData(op.data);
            items.push({ id, kind, text, status, ...noteOwnerFields(op), ...(topic ? { topic } : {}), ...(factKind ? { factKind } : {}), ...(data ? { data } : {}), ...(op.evidence ? { evidence: clip(op.evidence, EVIDENCE_CHARS) } : {}), ...(op.reason ? { reason: clip(op.reason, EVIDENCE_CHARS) } : {}) });
            added.push(id);
        }
        else if (action === 'update') {
            const wantId = String(op.id ?? '').trim();
            let hits = wantId ? items.filter(x => x.id === wantId) : [];
            // 2.0.0：上下文压缩后模型可能记错 4 位调用前缀（如把 a7f2.1 写成 9188.1）；尝试按精确文本或同 topic 唯一后缀匹配，仍找不到但给出了完整 text 时自动转为新增条目而不抛错中断
            if (!hits.length && op.text) {
                const wantText = clip(op.text, TEXT_CHARS).toLowerCase();
                const byText = items.find(x => !x.arch && x.text.toLowerCase() === wantText);
                if (byText)
                    hits = [byText];
            }
            if (!hits.length && wantId.includes('.') && op.topic) {
                const suf = '.' + wantId.split('.').pop();
                const wantTopic = clip(op.topic, TOPIC_CHARS);
                const cands = items.filter(x => !x.arch && x.topic === wantTopic && x.id.endsWith(suf));
                if (cands.length === 1)
                    hits = [cands[0]];
            }
            if (!hits.length) {
                const fallbackText = clip(op.text, TEXT_CHARS);
                if (fallbackText) {
                    const kind = NOTE_KINDS.includes(op.kind) ? op.kind : op.status === 'ruled_out' ? 'hypothesis' : 'fact';
                    let id = `${pre}.${++k}`;
                    while (items.some(x => x.id === id))
                        id = `${pre}.${++k}`;
                    const status = NOTE_STATUS.includes(op.status) ? op.status : kind === 'fact' ? 'confirmed' : 'open';
                    const topic = clip(op.topic, TOPIC_CHARS);
                    const factKind = cleanFactKind(op.factKind);
                    const data = cleanFactData(op.data);
                    items.push({ id, kind, text: fallbackText, status, ...noteOwnerFields(op), ...(topic ? { topic } : {}), ...(factKind ? { factKind } : {}), ...(data ? { data } : {}), ...(op.evidence ? { evidence: clip(op.evidence, EVIDENCE_CHARS) } : {}), ...(op.reason ? { reason: clip(op.reason, EVIDENCE_CHARS) } : {}) });
                    added.push(id);
                    continue;
                }
                errors.push(`no note with id "${op.id}"`);
                continue;
            }
            if (op.status !== undefined && !NOTE_STATUS.includes(op.status)) {
                errors.push(`status must be ${NOTE_STATUS.join(' | ')}`);
                continue;
            }
            for (const it of hits) {
                if (op.status !== undefined)
                    it.status = op.status;
                if (op.text)
                    it.text = clip(op.text, TEXT_CHARS);
                Object.assign(it,noteOwnerFields(op,it));
                if (op.topic !== undefined)
                    it.topic = clip(op.topic, TOPIC_CHARS) || undefined;
                if (op.factKind !== undefined)
                    it.factKind = cleanFactKind(op.factKind);
                if (op.data !== undefined) {
                    const cleaned = cleanFactData(op.data);
                    it.data = cleaned ? { ...(it.data || {}), ...cleaned } : undefined;
                }
                if (op.evidence)
                    it.evidence = clip(it.evidence && !String(op.evidence).includes(it.evidence) ? `${it.evidence}; ${op.evidence}` : op.evidence, EVIDENCE_CHARS);
                if (op.reason)
                    it.reason = clip(op.reason, EVIDENCE_CHARS);
            }
        }
        else
            errors.push(`unknown action "${action}" (use add or update)`);
    }
    // 先把旧的死路 / 已验证假设压缩归档（保留重点），再对极端情况做硬上限兜底
    items = archiveOld(items, pre);
    while (items.length > MAX_ITEMS) {
        const i = items.findIndex(x => x.kind === 'hypothesis' && x.status !== 'open');
        items.splice(i >= 0 ? i : items.findIndex(x => x.kind !== 'goal' && x.kind !== 'flag' && x.kind !== 'answer'), 1);
    }
    return { state: { items }, added, errors };
}
export function replayNoteCalls(initial, messages, { start = 0, skip, onTouch } = {}) {
    let state = { items: (initial?.items ?? []).map(x => ({ ...x })) };
    const done = new Set();
    const failed = new Set();
    for (let i = start; i < messages.length; i++)
        if (messages[i]?.role === 'user' && Array.isArray(messages[i].content))
            for (const b of messages[i].content)
                if (b?.type === 'tool_result') {
                    done.add(b.tool_use_id);
                    if (b.is_error)
                        failed.add(b.tool_use_id);
                }
    for (let i = start; i < messages.length; i++) {
        const m = messages[i];
        if (m?.role !== 'assistant' || !Array.isArray(m.content))
            continue;
        for (const b of m.content) {
            if (b?.type === 'tool_use' && b.name === 'Notes' && b.id !== skip && done.has(b.id) && !failed.has(b.id)) {
                const beforeById = onTouch ? new Map(state.items.map(x => [x.id, JSON.stringify(x)])) : null;
                state = applyNoteOps(state, b.input?.ops, b.id).state;
                if (beforeById) {
                    const ts = Number(m.ts) || (i + 1);
                    for (const x of state.items) {
                        if (beforeById.has(x.id) && beforeById.get(x.id) !== JSON.stringify(x))
                            onTouch(x.id, ts);
                    }
                }
            }
        }
    }
    return state;
}
/**
 * 从对话重放出当前的笔记：从最近一条压缩摘要里存的笔记开始，按顺序应用之后每次成功的 Notes 调用。
 * skip：不算这个调用（正在执行的那次）。
 */
export function notesFromMessages(messages, skip) {
    let start = 0;
    let state = emptyNotes();
    for (let i = messages.length - 1; i >= 0; i--) {
        if (messages[i].kind === 'summary') {
            state = messages[i].meta?.compact?.notes ?? emptyNotes();
            start = i + 1;
            break;
        }
    }
    return replayNoteCalls(state, messages, { start, skip });
}
const LABEL = { goal: 'Goal', answer: 'Answers', fact: 'Confirmed facts', hypothesis: 'Hypotheses to test', flag: 'Flag candidates' };
const line = (x, full) => `- [${x.id}] ${x.topic ? `《${x.topic}》 ` : ''}${x.text}${x.evidence ? ` (evidence: ${x.evidence})` : ''}${full && x.reason ? ` (reason: ${x.reason})` : ''}${(x.kind === 'flag' || x.kind === 'answer') && x.status !== 'open' ? ` [${x.status === 'confirmed' ? 'verified' : 'wrong'}]` : ''}`;
/** 笔记的文字版（给模型看）。maxChars 限长时先省略细节，再只留每节最近的条目 */
export function renderNotes(state, maxChars = VIEW_CHARS) {
    const items = state?.items ?? [];
    if (!items.length)
        return '';
    const build = (full, per) => {
        const sec = [];
        const pick = (arr) => (per ? arr.slice(-per) : arr);
        const more = (arr) => (per && arr.length > per ? `\n  (+${arr.length - per} earlier, not shown)` : '');
        for (const kind of ['goal', 'answer', 'flag', 'fact']) {
            const arr = items.filter(x => x.kind === kind && (kind !== 'fact' || x.status !== 'ruled_out'));
            if (arr.length)
                sec.push(`${LABEL[kind]}:\n${pick(arr).map(x => line(x, full)).join('\n')}${more(arr)}`);
        }
        const open = items.filter(x => x.kind === 'hypothesis' && x.status === 'open');
        if (open.length)
            sec.push(`${LABEL.hypothesis}:\n${pick(open).map(x => line(x, full)).join('\n')}${more(open)}`);
        const confirmed = items.filter(x => x.kind === 'hypothesis' && x.status === 'confirmed');
        if (confirmed.length)
            sec.push(`Hypotheses confirmed:\n${pick(confirmed).map(x => line(x, full)).join('\n')}${more(confirmed)}`);
        const out = items.filter(x => x.status === 'ruled_out' && x.kind !== 'flag');
        if (out.length)
            sec.push(`Ruled out (don't retry these):\n${pick(out).map(x => line(x, true)).join('\n')}${more(out)}`);
        return sec.join('\n\n');
    };
    let t = build(true);
    if (t.length > maxChars)
        t = build(false);
    for (const per of [12, 8, 5, 3])
        if (t.length > maxChars)
            t = build(false, per);
    return t.length > maxChars ? `${t.slice(0, maxChars)}…` : t;
}
/** 证据板：按题目（topic）把笔记分组，每组给出最终答案和关键证据，顺序按条目第一次出现。
 *  没有 topic 的条目归到一组（只有一个目标时用目标文字当标题，否则叫「本次任务」）。 */
export function evidenceBoard(state) {
    const items = state?.items ?? [];
    if (!items.length)
        return [];
    const goals = items.filter(x => x.kind === 'goal');
    const order = [];
    const map = new Map();
    const keyOf = (x) => x.topic || '';
    const titleOf = (key) => key || (goals.length === 1 ? goals[0].text : '本次任务');
    for (const x of items) {
        const key = keyOf(x);
        if (!map.has(key)) {
            const g = { key, title: titleOf(key), answers: [], evidence: [], openCount: 0, solved: false, hasGoal: false };
            map.set(key, g);
            order.push(g);
        }
        const g = map.get(key);
        if (x.kind === 'goal')
            g.hasGoal = true;
        if (x.kind === 'answer' || x.kind === 'flag') {
            if (x.status !== 'ruled_out')
                g.answers.push(x);
            if (x.status === 'confirmed')
                g.solved = true;
        }
        else if (x.kind === 'fact' && x.status !== 'ruled_out' && x.evidence)
            g.evidence.push(x);
        else if (x.kind === 'hypothesis' && x.status === 'confirmed' && x.evidence)
            g.evidence.push(x);
        else if (x.kind === 'hypothesis' && x.status === 'open')
            g.openCount++;
    }
    // 没有答案也没有证据的空组（只有目标 / 全是待验证假设）不显示在证据板
    return order.filter(g => g.hasGoal || g.answers.length || g.evidence.length);
}
/** 已排除的方向（连续失败提醒里带上，换思路时不走回头路） */
export function ruledOut(state, n = 8) {
    return (state?.items ?? []).filter(x => x.status === 'ruled_out' && x.kind !== 'flag').slice(-n);
}
const FOOTHOLD_RE = /\b(shell|rce|foothold|ssh\s+access|webshell|lfi|sqli|ssrf|auth\s*bypass|admin\s+login|reverse\s+shell|ssti|xxe|deserializ)\b|拿[到下].{0,10}(shell|权限|后台|webshell|立足点)|突破口|命令执行/i;
const CRED_RE = /\b(password|passwd|secret|api[_-]?key|token|jwt|private\s+key|cookie|credential|htpasswd|ntlm)\b|密码|口令|凭证|私钥/i;
/**
 * 零模型开销的侦查笔记盲点与跨题情报审计（融合 sapper-v2 盲点检查与跨题凭证/手法迁移）。
 * 不修改 state；输出 findings、topics 分配表与 transferableIntel。
 */
export function auditNotesBlindspots(state) {
    const items = (state?.items ?? []).filter(x => x && !x.arch);
    const findings = [];
    const transferableIntel = [];
    const topicMap = new Map();
    const ensureTopic = (name) => {
        const key = String(name || '').trim() || '主任务';
        if (!topicMap.has(key)) {
            topicMap.set(key, {
                topic: key,
                factCount: 0,
                openCount: 0,
                ruledOutCount: 0,
                flagCount: 0,
                openFlagCount: 0,
                solved: false,
                hasFoothold: false,
                hasLoot: false,
                footholdSample: null,
            });
        }
        return topicMap.get(key);
    };
    const credFacts = [];
    for (const x of items) {
        const t = ensureTopic(x.topic);
        if (x.kind === 'flag') {
            if (x.status !== 'ruled_out')
                t.flagCount++;
            if (x.status === 'open') {
                t.openFlagCount++;
                findings.push({
                    severity: 'high',
                    code: 'unconfirmed_flag',
                    topic: t.topic,
                    noteId: x.id,
                    title: '候选 Flag 尚未核验/确认',
                    detail: `《${t.topic}》[${x.id}] ${clip(x.text, 120)}`,
                });
            }
            else if (x.status === 'confirmed') {
                t.solved = true;
                if (!x.evidence) {
                    findings.push({
                        severity: 'medium',
                        code: 'unverified_claim',
                        topic: t.topic,
                        noteId: x.id,
                        title: '已确认 Flag 缺少证据字段',
                        detail: `《${t.topic}》[${x.id}] 建议补充命令/输出/提交回执作为 evidence`,
                    });
                }
            }
        }
        else if (x.kind === 'answer') {
            if (x.status === 'confirmed') {
                t.solved = true;
                if (!x.evidence) {
                    findings.push({
                        severity: 'medium',
                        code: 'unverified_claim',
                        topic: t.topic,
                        noteId: x.id,
                        title: '已确认答案缺少证据字段',
                        detail: `《${t.topic}》[${x.id}] ${clip(x.text, 100)}`,
                    });
                }
            }
        }
        else if (x.kind === 'fact' && x.status !== 'ruled_out') {
            t.factCount++;
            if (x.factKind === 'loot')
                t.hasLoot = true;
            const isFoothold = x.factKind === 'vuln' || FOOTHOLD_RE.test(x.text);
            if (isFoothold) {
                t.hasFoothold = true;
                if (!t.footholdSample)
                    t.footholdSample = x;
            }
            const isCred = x.factKind === 'cred' || CRED_RE.test(x.text);
            if (isCred) {
                credFacts.push({ topic: t.topic, item: x });
            }
            if ((x.factKind === 'cred' || x.factKind === 'vuln' || x.factKind === 'service' || isCred || isFoothold) && transferableIntel.length < 12) {
                transferableIntel.push({
                    kind: x.factKind || (isCred ? 'cred' : 'vuln'),
                    topic: t.topic,
                    noteId: x.id,
                    text: clip(x.text, 140),
                });
            }
        }
        else if (x.kind === 'hypothesis' && x.status === 'open') {
            t.openCount++;
        }
        if (x.status === 'ruled_out' && x.kind !== 'flag') {
            t.ruledOutCount++;
        }
    }
    const topics = [];
    for (const t of topicMap.values()) {
        const status = t.solved
            ? 'solved'
            : t.openFlagCount > 0
                ? 'flag_open'
                : t.ruledOutCount >= 2 && t.openCount === 0
                    ? 'stalled'
                    : t.openCount > 0 || t.hasFoothold
                        ? 'active'
                        : 'noted';
        topics.push({
            topic: t.topic,
            status,
            factCount: t.factCount,
            openCount: t.openCount,
            ruledOutCount: t.ruledOutCount,
            flagCount: t.flagCount,
        });
        if (!t.solved && !t.hasLoot && t.flagCount === 0 && t.hasFoothold) {
            findings.push({
                severity: 'medium',
                code: 'foothold_needs_reenum',
                topic: t.topic,
                noteId: t.footholdSample?.id,
                title: '已获突破口但尚未拿到 Flag，建议立即重枚举',
                detail: `《${t.topic}》已有漏洞/立足点记录（${clip(t.footholdSample?.text || '', 90)}），排查环境变量、权限/SUID、数据库、配置文件与内网`,
            });
        }
        if (status === 'stalled') {
            findings.push({
                severity: 'low',
                code: 'stalled_topic',
                topic: t.topic,
                title: '已排除多条方向且无待测假设',
                detail: `《${t.topic}》已排除 ${t.ruledOutCount} 条路径，建议切换攻击面、检索 /kb 离线知识库或派 blindspot 盲点审计员复核`,
            });
        }
    }
    const unsolvedTopics = topics.filter(t => t.status !== 'solved').map(t => t.topic);
    if (topics.length >= 2 && credFacts.length > 0) {
        const seenCredTopics = new Set();
        for (const c of credFacts) {
            if (seenCredTopics.has(c.topic))
                continue;
            const targets = unsolvedTopics.filter(name => name !== c.topic);
            if (!targets.length)
                continue;
            seenCredTopics.add(c.topic);
            findings.push({
                severity: 'medium',
                code: 'cred_reuse_opportunity',
                topic: c.topic,
                noteId: c.item.id,
                title: '存在可跨题复用的凭证/密钥',
                detail: `来自《${c.topic}》[${c.item.id}] 的凭证可尝试复用到未解题：${targets.slice(0, 4).join('、')}${targets.length > 4 ? ` 等 ${targets.length} 题` : ''}`,
            });
        }
    }
    const order = { high: 0, medium: 1, low: 2 };
    findings.sort((a, b) => (order[a.severity] ?? 9) - (order[b.severity] ?? 9));
    return {
        findings,
        topics,
        transferableIntel,
        summary: {
            total: findings.length,
            high: findings.filter(f => f.severity === 'high').length,
            medium: findings.filter(f => f.severity === 'medium').length,
            low: findings.filter(f => f.severity === 'low').length,
            topicCount: topics.length,
            solvedCount: topics.filter(t => t.status === 'solved').length,
        },
    };
}
/** 界面用：分组的条目 */
export function notesView(state) {
    const items = state?.items ?? [];
    return items.length
        ? items.map(x => ({
            id: x.id,
            kind: x.kind,
            status: x.status,
            text: x.text,
            topic: x.topic,
            evidence: x.evidence,
            reason: x.reason,
            ...(x.factKind ? { factKind: x.factKind } : {}),
            ...(x.data ? { data: x.data } : {}),
        }))
        : [];
}
