// 2.13.0：确定性证据胶囊验证与 Gap 阻断裁决账本（Java 白盒审计工作台状态层）。
// 纯 Node 零依赖 ESM 干净室原创实现（设计理念参考 Gary-yang1/Corvus 公开 README 的核心原则：
//   "LLMs never rubber-stamp security verdicts"——所有代码锚点须逐字+SHA-256 核验、未解决 Gap 硬阻断确认裁决、
//   支持去偏见盲审复核、按根因去重合并，以及增量复审继承未变文件结论）。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { diffJavaFileHashes, indexJavaRepository } from './java-audit-index.js';

const STATE_DIR = '.janus-java-audit';
const STATE_FILE = 'audit-state.json';

function statePathOf(rootDir) {
    return path.join(path.resolve(rootDir), STATE_DIR, STATE_FILE);
}

function atomicWriteJson(filePath, obj) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8');
    fs.renameSync(tmp, filePath);
}

function safeResolveInside(rootDir, relOrAbs) {
    const root = path.resolve(String(rootDir || ''));
    const raw = String(relOrAbs ?? '').trim();
    if (!root || !raw)
        return { ok: false, error: '文件路径为空' };
    const abs = path.resolve(root, raw);
    const rootNorm = root.endsWith(path.sep) ? root : root + path.sep;
    const cmpRoot = process.platform === 'win32' ? rootNorm.toLowerCase() : rootNorm;
    const cmpAbs = process.platform === 'win32' ? abs.toLowerCase() : abs;
    if (!cmpAbs.startsWith(cmpRoot))
        return { ok: false, error: `路径越界（拒绝访问工作区之外的文件）：${raw}` };
    return { ok: true, abs, rel: path.relative(root, abs).replace(/\\/g, '/') };
}

function normSlice(s) {
    return String(s ?? '').replace(/\r\n/g, '\n');
}

function sha256Hex(s) {
    return crypto.createHash('sha256').update(normSlice(s), 'utf8').digest('hex');
}

/**
 * 确定性代码/配置证据锚点校验：
 * 1. 严格限制路径位于 rootDir 内（防止路径穿越）；
 * 2. 读取 [startLine, endLine] 闭区间真实文本并计算 SHA-256；
 * 3. 若传入 quote，校验其逐字（允许首尾空白裁剪与 CRLF→LF 归一）出现在该行段中；
 * 4. 若传入 expectedSha256，校验与实际片段摘要一致。
 */
export function verifyEvidenceAnchor(rootDir, { file, startLine, endLine, quote = '', sha256 = '' } = {}) {
    const resolved = safeResolveInside(rootDir, file);
    if (!resolved.ok)
        return { valid: false, reason: resolved.error };
    if (!fs.existsSync(resolved.abs) || !fs.statSync(resolved.abs).isFile())
        return { valid: false, reason: `文件不存在：${resolved.rel}` };
    const content = normSlice(fs.readFileSync(resolved.abs, 'utf8'));
    const lines = content.split('\n');
    const s = Math.max(1, Math.floor(Number(startLine) || 1));
    const e = Math.min(lines.length, Math.max(s, Math.floor(Number(endLine) || s)));
    if (s > lines.length)
        return { valid: false, reason: `起始行 ${s} 超出文件总行数 ${lines.length}（${resolved.rel}）` };
    if (e - s > 200)
        return { valid: false, reason: `单个证据锚点跨度过大（${e - s + 1} 行 > 200 行），请缩小到关键语句` };
    const actual = lines.slice(s - 1, e).join('\n');
    const digest = sha256Hex(actual);
    const wantQuote = normSlice(quote).trim();
    if (wantQuote && !actual.includes(wantQuote)) {
        return {
            valid: false,
            reason: `引用文本与 ${resolved.rel}:${s}-${e} 源码不匹配（疑似行号漂移或幻觉引文）`,
            file: resolved.rel,
            startLine: s,
            endLine: e,
            actualSha256: digest,
            actualPreview: actual.slice(0, 240),
        };
    }
    const wantHash = String(sha256 ?? '').trim().toLowerCase();
    if (wantHash && digest !== wantHash && !digest.startsWith(wantHash)) {
        return {
            valid: false,
            reason: `SHA-256 摘要不匹配：期望 ${wantHash}，实际 ${digest.slice(0, wantHash.length)}`,
            file: resolved.rel,
            startLine: s,
            endLine: e,
            actualSha256: digest,
        };
    }
    return {
        valid: true,
        file: resolved.rel,
        startLine: s,
        endLine: e,
        quote: wantQuote || actual.trim().slice(0, 400),
        sha256: digest,
        fileSha256: sha256Hex(content).slice(0, 16),
    };
}

export function loadJavaAuditState(rootDir) {
    const p = statePathOf(rootDir);
    if (!fs.existsSync(p))
        return null;
    try {
        return JSON.parse(fs.readFileSync(p, 'utf8'));
    }
    catch {
        return null;
    }
}

export function resetJavaAuditState(rootDir) {
    const p = statePathOf(rootDir);
    if (fs.existsSync(p))
        fs.rmSync(p, { force: true });
    return { ok: true };
}

/** 执行索引并持久化状态；若已有基线且 incremental=true，则自动继承未变文件的假设胶囊与裁决结论 */
export function scanAndSaveJavaAudit(rootDir, { skills = [], incremental = true } = {}) {
    const prev = incremental ? loadJavaAuditState(rootDir) : null;
    const index = indexJavaRepository(rootDir, { skills });
    let diff = null;
    let reusedHypotheses = 0;
    let invalidatedHypotheses = 0;
    const hypotheses = [];
    const unitVerdicts = {};

    if (prev) {
        diff = diffJavaFileHashes(prev.fileHashes || {}, index.fileHashes || {});
        const unchangedSet = new Set(diff.unchanged);
        for (const h of prev.hypotheses || []) {
            const anchorFiles = (h.anchors || []).map(a => a.file).filter(Boolean);
            const allIntact = anchorFiles.length > 0 && anchorFiles.every(f => unchangedSet.has(f));
            if (allIntact) {
                hypotheses.push({ ...h, inheritedFromScan: prev.indexedAt || true });
                reusedHypotheses++;
            }
            else {
                invalidatedHypotheses++;
            }
        }
        for (const [uid, v] of Object.entries(prev.unitVerdicts || {})) {
            if (v?.file && unchangedSet.has(v.file))
                unitVerdicts[uid] = v;
        }
    }

    const state = {
        version: 1,
        rootDir: index.rootDir,
        indexedAt: index.indexedAt,
        selectedSkills: index.selectedSkills,
        stats: index.stats,
        incremental: diff
            ? {
                added: diff.added.length,
                changed: diff.changed.length,
                unchanged: diff.unchanged.length,
                removed: diff.removed.length,
                reusedHypotheses,
                invalidatedHypotheses,
            }
            : null,
        collapsedDelegations: index.collapsedDelegations,
        hotMethods: index.hotMethods,
        fileHashes: index.fileHashes,
        mybatisUnsafe: index.mybatisUnsafe,
        dependencies: index.dependencies,
        units: index.units,
        methods: index.methods,
        hypotheses,
        unitVerdicts,
    };
    atomicWriteJson(statePathOf(rootDir), state);
    return state;
}

/** 登记一条带程序核验代码锚点的漏洞假设；strict=true 时要求至少 1 条有效锚点与非空 toolCallId */
export function recordJavaHypothesis(rootDir, input = {}, { strict = true } = {}) {
    const state = loadJavaAuditState(rootDir);
    if (!state)
        throw new Error('当前目录尚未建立 Java 审计索引，请先运行索引扫描');
    const title = String(input.title ?? '').trim().slice(0, 220);
    const category = String(input.category ?? '').trim();
    if (!title || !category)
        throw new Error('假设缺少必填字段 title 或 category');
    const toolCallId = String(input.toolCallId ?? '').trim();
    if (strict && !toolCallId)
        throw new Error('证据溯源校验失败：缺少 toolCallId（拒绝无工具回执的口头结论）');
    const rawAnchors = Array.isArray(input.anchors) ? input.anchors : [];
    if (strict && !rawAnchors.length)
        throw new Error('证据锚点校验失败：至少需要提供 1 条可验证的源码/配置锚点');

    const verifiedAnchors = [];
    for (const a of rawAnchors) {
        const chk = verifyEvidenceAnchor(state.rootDir, a);
        if (!chk.valid)
            throw new Error(`证据锚点校验失败：${chk.reason}`);
        verifiedAnchors.push({ ...chk, role: String(a.role || 'evidence').slice(0, 40) });
    }

    const gaps = (Array.isArray(input.gaps) ? input.gaps : [])
        .map((g, idx) => {
            const text = typeof g === 'string' ? g.trim() : String(g?.text ?? g?.description ?? '').trim();
            if (!text) return null;
            return {
                id: `G-${idx + 1}`,
                text: text.slice(0, 300),
                status: 'open',
                reason: '',
                resolvedBy: '',
                resolvedAt: null,
            };
        })
        .filter(Boolean);

    const openGapCount = gaps.length;
    const id = `H-${String((state.hypotheses?.length || 0) + 1).padStart(3, '0')}`;
    const hyp = {
        id,
        unitId: String(input.unitId ?? '').trim(),
        category,
        cwe: String(input.cwe ?? '').trim(),
        severity: ['critical', 'high', 'medium', 'low'].includes(input.severity) ? input.severity : 'medium',
        title,
        summary: String(input.summary ?? '').trim().slice(0, 2000),
        sinkFile: String(input.sinkFile || verifiedAnchors.at(-1)?.file || ''),
        sinkLine: Number(input.sinkLine || verifiedAnchors.at(-1)?.startLine || 0),
        entryRoute: String(input.entryRoute ?? '').trim(),
        pathNodes: Array.isArray(input.pathNodes) ? input.pathNodes.map(x => String(x)).slice(0, 16) : [],
        toolCallId,
        anchors: verifiedAnchors,
        gaps,
        challenge: null,
        status: openGapCount > 0 ? 'partial' : 'pending_review',
        verdictReason: '',
        verdictBy: '',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
    };
    state.hypotheses.push(hyp);
    atomicWriteJson(statePathOf(rootDir), state);
    return hyp;
}

/** 显式解决或豁免某条未闭合 Gap（留痕审计；全部闭合后方可确认漏洞） */
export function resolveJavaGap(rootDir, hypId, gapId, { status = 'resolved', reason = '', by = 'reviewer' } = {}) {
    const state = loadJavaAuditState(rootDir);
    if (!state)
        throw new Error('尚未建立 Java 审计索引');
    const hyp = (state.hypotheses || []).find(h => h.id === hypId);
    if (!hyp)
        throw new Error(`未找到假设：${hypId}`);
    const gap = (hyp.gaps || []).find(g => g.id === gapId);
    if (!gap)
        throw new Error(`未找到 Gap：${gapId}`);
    if (!['resolved', 'waived'].includes(status))
        throw new Error('Gap 状态只能为 resolved 或 waived');
    const cleanReason = String(reason ?? '').trim();
    if (!cleanReason)
        throw new Error('解决或豁免 Gap 必须填写理由（审计留痕）');
    gap.status = status;
    gap.reason = cleanReason.slice(0, 400);
    gap.resolvedBy = String(by || 'reviewer').slice(0, 80);
    gap.resolvedAt = new Date().toISOString();
    const stillOpen = hyp.gaps.some(g => g.status === 'open');
    if (!stillOpen && hyp.status === 'partial')
        hyp.status = 'pending_review';
    hyp.updatedAt = new Date().toISOString();
    atomicWriteJson(statePathOf(rootDir), state);
    return hyp;
}

/** 裁决假设（确认前由程序强制校验所有 Gap 均已 resolved/waived，杜绝跳门禁误报） */
export function setJavaHypothesisVerdict(rootDir, hypId, verdict, { reason = '', by = 'reviewer' } = {}) {
    const state = loadJavaAuditState(rootDir);
    if (!state)
        throw new Error('尚未建立 Java 审计索引');
    const hyp = (state.hypotheses || []).find(h => h.id === hypId);
    if (!hyp)
        throw new Error(`未找到假设：${hypId}`);
    if (!['confirmed', 'dismissed', 'verified_safe'].includes(verdict))
        throw new Error('裁决只能为 confirmed / dismissed / verified_safe');
    if (verdict === 'confirmed') {
        const openGaps = (hyp.gaps || []).filter(g => g.status === 'open');
        if (openGaps.length > 0)
            throw new Error(`Gap 阻断门禁：${hypId} 仍有 ${openGaps.length} 项未闭合 Gap（${openGaps.map(g => g.id).join(', ')}），请先解决或豁免留痕后再确认`);
        if (!(hyp.anchors || []).length)
            throw new Error(`证据门禁：${hypId} 缺少已核验的代码锚点，无法确认`);
    }
    hyp.status = verdict;
    hyp.verdictReason = String(reason ?? '').trim().slice(0, 500);
    hyp.verdictBy = String(by || 'reviewer').slice(0, 80);
    hyp.updatedAt = new Date().toISOString();
    if (hyp.unitId)
        state.unitVerdicts[hyp.unitId] = { status: verdict, file: hyp.sinkFile, hypId: hyp.id, updatedAt: hyp.updatedAt };
    atomicWriteJson(statePathOf(rootDir), state);
    return hyp;
}

/** 记录异构盲审（Blind Challenge）结论，可选自动驳回 refuted 或自动确认无 Gap 的 corroborated */
export function recordBlindChallenge(rootDir, hypId, { verdict, model = '', notes = '', counterAnchor = null, autoDismiss = false, autoConfirm = false } = {}) {
    const state = loadJavaAuditState(rootDir);
    if (!state)
        throw new Error('尚未建立 Java 审计索引');
    const hyp = (state.hypotheses || []).find(h => h.id === hypId);
    if (!hyp)
        throw new Error(`未找到假设：${hypId}`);
    if (!['corroborated', 'refuted', 'inconclusive'].includes(verdict))
        throw new Error('盲审结论只能为 corroborated / refuted / inconclusive');
    let verifiedCounter = null;
    if (counterAnchor) {
        const chk = verifyEvidenceAnchor(state.rootDir, counterAnchor);
        if (!chk.valid)
            throw new Error(`盲审反证锚点校验失败：${chk.reason}`);
        verifiedCounter = chk;
    }
    hyp.challenge = {
        verdict,
        model: String(model || 'blind-challenger').slice(0, 100),
        notes: String(notes ?? '').trim().slice(0, 1200),
        counterAnchor: verifiedCounter,
        at: new Date().toISOString(),
    };
    const hasOpenGap = (hyp.gaps || []).some(g => g.status === 'open');
    if (autoDismiss && verdict === 'refuted') {
        hyp.status = 'dismissed';
        hyp.verdictReason = `盲审证伪（${hyp.challenge.model}）：${hyp.challenge.notes.slice(0, 200)}`;
        hyp.verdictBy = 'blind-challenge';
    }
    else if (autoConfirm && verdict === 'corroborated' && !hasOpenGap) {
        hyp.status = 'confirmed';
        hyp.verdictReason = `盲审印证且无未闭合 Gap（${hyp.challenge.model}）`;
        hyp.verdictBy = 'blind-challenge';
    }
    hyp.updatedAt = new Date().toISOString();
    atomicWriteJson(statePathOf(rootDir), state);
    return hyp;
}

/** 构造去偏见盲审提示词（故意剥离主审置信度与情绪化修辞，要求独立核验源码路径与反例消毒点） */
export function buildBlindChallengePrompt(hyp) {
    const anchors = (hyp.anchors || []).map(a => `- \`${a.file}:${a.startLine}-${a.endLine}\` (sha256: \`${a.sha256.slice(0, 12)}\`)`).join('\n');
    const pathText = (hyp.pathNodes || []).length ? hyp.pathNodes.join(' → ') : `${hyp.entryRoute || '(未标注入口)'} → ${hyp.sinkFile}:${hyp.sinkLine}`;
    const openGaps = (hyp.gaps || []).filter(g => g.status === 'open').map(g => `- [${g.id}] ${g.text}`).join('\n');
    return [
        `【Java 白盒异构盲审 · Blind Challenge · ${hyp.id}】`,
        '请以**独立反方审计员**视角证伪或印证下列候选链路（不要盲信主审结论，一切以重新读取源码后的实际数据流为准）：',
        `- 类别 / CWE：\`${hyp.category}\` (${hyp.cwe || '待核'})`,
        `- 候选路径：${pathText}`,
        `- 待核锚点：\n${anchors || '- (无)'}`,
        ...(openGaps ? [`- 已知未闭合 Gap：\n${openGaps}`] : []),
        '',
        '核查清单：1) 入口参数是否真正外部可控；2) 中途是否存在强类型转换、白名单、参数化绑定、鉴权拦截器或全局过滤器阻断；3) 给出 `corroborated`（印证）/ `refuted`（证伪）/ `inconclusive`（存疑）之一，并附用 `java_verify_anchor` 校验过的精确 `file:line` 反证或实证锚点。',
    ].join('\n');
}

/** 构造单审计单元的直查提示词（用于从工作台一键派发给当前会话） */
export function buildUnitAuditPrompt(unit) {
    return [
        `【Java 白盒源码审计单元 · ${unit.category} (${unit.cwe})】`,
        `- 单元 ID：\`${unit.id}\``,
        `- 目标位置：\`${unit.file}:${unit.line}\``,
        `- 摘要：${unit.title}`,
        ...(unit.entry ? [`- 推断入口：\`${unit.entry.kind} ${unit.entry.route}\`（\`${unit.entry.file}:${unit.entry.line}\`）`] : []),
        `- 调用链线索：${(unit.callChain || []).join(' → ')}`,
        `- 命中片段：\`${unit.sink?.snippet || ''}\``,
        '',
        '请使用 `Read` / `java_call_trace` / `java_verify_anchor` 沿 Source → Sanitizer → Sink 逐跳核实；不要凭猜测下结论，若存在缺失上下文（如外部网关/运行时拦截器配置），请明确列为待闭合 `Gap`。',
    ].join('\n');
}

/** 按 (category, sinkFile, sinkLine) 合并同根因漏洞假设 */
export function mergeRootCauseFindings(hypotheses = []) {
    const groups = new Map();
    for (const h of hypotheses || []) {
        const key = `${h.category}|${h.sinkFile}|${h.sinkLine}`;
        if (!groups.has(key)) {
            groups.set(key, {
                rootKey: key,
                category: h.category,
                cwe: h.cwe,
                severity: h.severity,
                sinkFile: h.sinkFile,
                sinkLine: h.sinkLine,
                status: h.status,
                title: h.title,
                hypothesisIds: [h.id],
                entryRoutes: h.entryRoute ? [h.entryRoute] : [],
                anchors: [...(h.anchors || [])],
                openGaps: (h.gaps || []).filter(g => g.status === 'open').length,
                challengeVerdict: h.challenge?.verdict || '',
            });
            continue;
        }
        const g = groups.get(key);
        g.hypothesisIds.push(h.id);
        if (h.entryRoute && !g.entryRoutes.includes(h.entryRoute))
            g.entryRoutes.push(h.entryRoute);
        const rank = { critical: 4, high: 3, medium: 2, low: 1 };
        if ((rank[h.severity] || 0) > (rank[g.severity] || 0))
            g.severity = h.severity;
        if (h.status === 'confirmed')
            g.status = 'confirmed';
        g.openGaps += (h.gaps || []).filter(x => x.status === 'open').length;
    }
    const order = { confirmed: 0, pending_review: 1, partial: 2, verified_safe: 3, dismissed: 4 };
    return [...groups.values()].sort((a, b) => (order[a.status] ?? 9) - (order[b.status] ?? 9));
}

function escHtml(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** 导出离线 Java 白盒审计报告（markdown / json / html），全部纯本地零外链 */
export function exportJavaAuditReport(state, format = 'markdown', { writeToDisk = false } = {}) {
    if (!state)
        throw new Error('无审计状态可导出');
    const fmt = ['markdown', 'json', 'html'].includes(format) ? format : 'markdown';
    const merged = mergeRootCauseFindings(state.hypotheses || []);
    let content = '';
    const ext = fmt === 'json' ? 'json' : fmt === 'html' ? 'html' : 'md';

    if (fmt === 'json') {
        content = JSON.stringify({
            rootDir: state.rootDir,
            indexedAt: state.indexedAt,
            stats: state.stats,
            incremental: state.incremental,
            mergedFindings: merged,
            hypotheses: state.hypotheses || [],
        }, null, 2);
    }
    else if (fmt === 'markdown') {
        const lines = [
            '# Java 白盒代码安全审计报告',
            '',
            `- 索引时间：\`${state.indexedAt}\``,
            `- Java 文件数：\`${state.stats?.javaFiles ?? 0}\` · MyBatis Mapper：\`${state.stats?.mybatisMappers ?? 0}\`（\`\${}\` 不安全：\`${state.stats?.mybatisUnsafeCount ?? 0}\`）`,
            `- 入口点：\`${state.stats?.entries ?? 0}\`（折叠 Servlet 委派：\`${state.stats?.collapsedDelegations ?? 0}\`）· 去重审计单元：\`${state.stats?.totalUnits ?? 0}\``,
            `- 根因合并发现：\`${merged.length}\` 条（已确认 \`${merged.filter(x => x.status === 'confirmed').length}\` / 待复核 \`${merged.filter(x => x.status === 'pending_review').length}\` / 含未闭合 Gap \`${merged.filter(x => x.status === 'partial').length}\`）`,
            '',
            '## 根因合并发现清单',
            '',
        ];
        if (!merged.length) {
            lines.push('暂无已登记假设；可从工作台挑选高优先级审计单元核验后登记。');
        }
        else {
            for (const f of merged) {
                lines.push(`### [${String(f.severity).toUpperCase()} · ${f.status}] ${f.title}`);
                lines.push(`- 类别 / CWE：\`${f.category}\` (${f.cwe || '-'}) · 关联假设：${f.hypothesisIds.join(', ')}`);
                lines.push(`- 根因位置：\`${f.sinkFile}:${f.sinkLine}\`${f.entryRoutes.length ? ` · 关联入口：${f.entryRoutes.join(', ')}` : ''}`);
                if (f.challengeVerdict)
                    lines.push(`- 盲审复核：\`${f.challengeVerdict}\``);
                if (f.openGaps > 0)
                    lines.push(`- 未闭合 Gap：\`${f.openGaps}\` 项（确认已阻断）`);
                for (const a of (f.anchors || []).slice(0, 4))
                    lines.push(`  - 锚点 \`${a.file}:${a.startLine}-${a.endLine}\` (sha256: \`${a.sha256.slice(0, 12)}\`)`);
                lines.push('');
            }
        }
        content = lines.join('\n');
    }
    else {
        const cards = merged.length
            ? merged.map(f => `<div class="card st-${escHtml(f.status)}">
  <div class="row"><span class="pill sev-${escHtml(f.severity)}">${escHtml(f.severity.toUpperCase())}</span><span class="pill">${escHtml(f.status)}</span><b>${escHtml(f.title)}</b></div>
  <div class="cols">
    <div><small>入口</small><p>${escHtml(f.entryRoutes.join(', ') || '待关联')}</p></div>
    <div><small>类别 / CWE</small><p>${escHtml(f.category)} (${escHtml(f.cwe || '-')})</p></div>
    <div><small>Sink 根因</small><p><code>${escHtml(f.sinkFile)}:${escHtml(f.sinkLine)}</code></p></div>
    <div><small>锚点 / 盲审 / Gap</small><p>${(f.anchors || []).length} 锚点 · ${escHtml(f.challengeVerdict || '未盲审')} · Gap ${f.openGaps}</p></div>
  </div>
</div>`).join('\n')
            : '<p class="muted">暂无已登记的验证假设。</p>';
        content = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>Java 白盒代码安全审计报告</title>
<style>body{font-family:system-ui,-apple-system,sans-serif;background:#0d1016;color:#e6edf3;margin:0;padding:28px;line-height:1.5}h1{margin:0 0 8px}p.muted{color:#8b949e}.meta{display:flex;gap:14px;flex-wrap:wrap;margin:14px 0 22px}.stat{background:#161b22;border:1px solid #30363d;border-radius:8px;padding:10px 14px}.stat b{display:block;font-size:20px}.card{background:#161b22;border:1px solid #30363d;border-left:4px solid #58a6ff;border-radius:8px;padding:14px;margin-bottom:12px}.card.st-confirmed{border-left-color:#f85149}.card.st-dismissed,.card.st-verified_safe{border-left-color:#3fb950}.row{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:10px}.pill{font-size:12px;padding:2px 8px;border-radius:999px;background:#21262d;border:1px solid #30363d}.sev-critical{color:#ff7b72;border-color:#f85149}.sev-high{color:#ffa657;border-color:#d29922}.cols{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px}.cols small{color:#8b949e;display:block}.cols p{margin:3px 0 0;word-break:break-all}code{font-family:ui-monospace,Consolas,monospace;font-size:12px}</style></head>
<body><h1>Java 白盒代码安全审计报告</h1><p class="muted">离线独立 HTML · 生成时间 ${escHtml(state.indexedAt)} · 所有锚点均经 SHA-256 核验</p>
<div class="meta"><div class="stat"><span>Java 文件</span><b>${state.stats?.javaFiles ?? 0}</b></div><div class="stat"><span>MyBatis \${}</span><b>${state.stats?.mybatisUnsafeCount ?? 0}</b></div><div class="stat"><span>审计单元</span><b>${state.stats?.totalUnits ?? 0}</b></div><div class="stat"><span>根因发现</span><b>${merged.length}</b></div></div>
${cards}</body></html>`;
    }

    let filePath = '';
    if (writeToDisk && state.rootDir) {
        const dir = path.join(state.rootDir, STATE_DIR);
        fs.mkdirSync(dir, { recursive: true });
        filePath = path.join(dir, `java-audit-report.${ext}`);
        fs.writeFileSync(filePath, content, 'utf8');
    }
    return { format: fmt, content, filePath, mergedCount: merged.length };
}
