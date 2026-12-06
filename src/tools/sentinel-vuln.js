// 漏洞中枢 · Agent 上报工具（融合全链哨兵 v2.3.7「上报必须携带一键复现脚本」+ 评比自检）。
// 只写 ${SOLO_HOME}/sentinel/vulns.json（四路共享契约：单条字段固定 19 个），与后端线的漏洞中枢面板读同一份文件。
// 三道门：
//   ① 强制复现：pocScript / pocLang / verifyCmd / evidence 缺一个、或只是路径 / 占位 / 伪代码 → 拒绝并逐条说缺什么；
//   ② 去重：同目标同类型已有记录 → 拒绝并列出疑似重复，确认是新问题才允许带 allowDuplicate 重交；
//   ③ 自检：严重度与 CVSS 是否对得上、证据里有没有原始报文和实际输出、有没有修复建议……只提醒不拦，供提交前补齐。
// 写入：锁文件串行 + 原子改名（见 sentinel-store.js），复现脚本另存一份到 sentinel/pocs/ 供一键执行。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { loadJsonList, saveJsonList, vulnsFile, pocsDir, withFileLock } from './sentinel-store.js';
import { listReportTemplates, validateReportTemplate, exportReportHtml } from '../sentinel-report-templates.js';

export const SEVERITIES = ['critical', 'high', 'medium', 'low', 'info'];
export const SEVERITY_LABELS = { critical: '严重', high: '高危', medium: '中危', low: '低危', info: '信息' };
/** CVSS v3.1 基础分落在哪一档（与全链哨兵 vulnerabilities.ts 一致） */
export function severityForCvss(cvss) {
    const c = Number(cvss);
    if (!Number.isFinite(c))
        return null;
    if (c >= 9)
        return 'critical';
    if (c >= 7)
        return 'high';
    if (c >= 4)
        return 'medium';
    return c > 0 ? 'low' : 'info';
}
export const isSeverityMismatch = (severity, cvss) => SEVERITIES.includes(severity) && Number.isFinite(Number(cvss)) && severityForCvss(Number(cvss)) !== severity;

export const STATUSES = ['pending', 'confirmed', 'false_positive', 'fixed'];
export const STATUS_LABELS = { pending: '待复核', confirmed: '已确认', false_positive: '误报', fixed: '已修复' };

/** 复现脚本语言 → 保存用的扩展名 */
export const POC_LANGS = { python: 'py', bash: 'sh', powershell: 'ps1', cmd: 'bat', node: 'js', perl: 'pl', php: 'php', http: 'http', sql: 'sql', other: 'txt' };
const POC_ALIASES = { py: 'python', python3: 'python', sh: 'bash', shell: 'bash', zsh: 'bash', ps1: 'powershell', bat: 'cmd', js: 'node', javascript: 'node' };
export function normalizePocLang(v) {
    const k = String(v ?? '').trim().toLowerCase();
    return POC_LANGS[k] ? k : POC_ALIASES[k];
}
/** 契约里单条记录的全部字段（顺序也按契约）；新记录 score / rank 留空，等中枢评比 */
export const VULN_FIELDS = ['id', 'projectId', 'engineeringRunId', 'title', 'severity', 'cvss', 'status', 'score', 'rank', 'target', 'asset', 'pocScript', 'pocLang', 'verifyCmd', 'evidence', 'reviewNote', 'reviewedAt', 'notifiedAt', 'createdAt', 'updatedAt'];

// ───────────────────────── 校验 ─────────────────────────

const text = v => (typeof v === 'string' ? v : v == null ? '' : String(v)).trim();
/** 只有一个路径 / 链接，不是脚本内容 */
const PATH_ONLY = /^(?:[a-zA-Z]:[\\/]|\/|\.\/|~\/|\\\\|https?:\/\/)\S*$/;
const PLACEHOLDER = /^(?:\.{3,}|…+|todo|tbd|n\/?a|待补|略|无|见(?:上|附|注)|同上)+[。.]?$/i;
const ELSEWHERE = /见(?:上文|附件|另一(?:个|份)(?:文件|脚本))|此处省略|(?:代码|脚本|内容)略|此处略|请参见/;
const POC_LOOKS = {
    python: /#!.*python|^\s*(?:import\s+\w|from\s+[\w.]+\s+import|def\s+\w|class\s+\w)|requests\.|urllib|httpx\.|print\(/m,
    bash: /#!.*(?:bash|sh)|^\s*(?:curl\b|wget\b|for\s|set\s+-|echo\b)/m,
    powershell: /#!.*pwsh|Invoke-|\biwr\b|\birm\b|\$[A-Za-z_][\w]*\s*=/,
    cmd: /@echo|^\s*(?:curl\b|set\s+"|powershell\b|for\s)/m,
    node: /\b(?:require\(|import\s+[\w{*]+\s+from|fetch\(|axios|\.request\()/,
    http: /^(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+\S+\s+HTTP\/\d/m,
    sql: /\b(?:select|union|insert|update|delete|drop|sleep|benchmark|waitfor|extractvalue|updatexml)\b/i,
    perl: /\buse\s+\w+;|\$\w+/,
    php: /<\?php|\$\w+\s*=/,
};

/** 一键复现脚本三件套：hard = 拒绝上报的原因，soft = 建议补齐 */
export function checkPoc({ pocScript, pocLang, verifyCmd } = {}) {
    const hard = [], soft = [];
    const script = text(pocScript);
    const lang = normalizePocLang(pocLang);
    const cmd = text(verifyCmd);
    if (!script)
        hard.push('pocScript：缺一键复现脚本。贴上你已经跑通的那份完整脚本（含 import 和依赖 / 环境说明），不要只给路径、片段或伪代码。');
    else {
        if (PATH_ONLY.test(script))
            hard.push('pocScript：只给了一个路径 / 链接，不是脚本内容。把脚本全文贴进来（会随这条漏洞一起保存）。');
        if (PLACEHOLDER.test(script) || ELSEWHERE.test(script.slice(0, 300)))
            hard.push('pocScript：这是占位符或「见上文 / 代码略」一类的说明，不是可执行脚本。贴完整脚本。');
        if (script.length < 24)
            hard.push('pocScript：太短，不像一份能跑的复现脚本（至少要有请求或利用逻辑）。');
        if (script.length > 64_000)
            hard.push('pocScript：超过 64K 字符，请精简到复现所需的最小脚本。');
    }
    if (!lang)
        hard.push(`pocLang：缺或不认识（可选：${Object.keys(POC_LANGS).join(' / ')}）。`);
    if (!cmd)
        hard.push('verifyCmd：缺一键验证命令。写出你实际执行过的那条命令，脚本保存路径用 {poc} 代替，例如 `python {poc} https://target.example/login`。');
    else if (cmd.length > 4096)
        hard.push('verifyCmd：超过 4096 字符。');
    else if (!/\{poc\}|poc/i.test(cmd))
        soft.push('verifyCmd 没有引用复现脚本：写成 `python {poc} <参数>`，{poc} 会替换成保存后的脚本路径。');
    if (script && lang && POC_LOOKS[lang] && !POC_LOOKS[lang].test(script))
        soft.push(`pocScript 的内容看起来不像 ${lang}：确认 pocLang 选对了，别把别的脚本贴进来。`);
    return { hard, soft };
}

/** 证据正文：自由文本 + 结构化几段拼成一份（契约里只有一个 evidence 字段，描述 / 报文 / 输出 / 修复建议都收在这里）。
 *  hasProof：有没有「证明材料」——原始报文、实际输出或说明性证据至少一样；只有描述和修复建议不算证据 */
export function composeEvidence({ evidence, packet, output, description, remediation, references } = {}) {
    const parts = [];
    const desc = text(description), pkt = text(packet), out = text(output), ev = text(evidence);
    if (desc)
        parts.push(`【描述】\n${desc}`);
    if (ev)
        parts.push(`【说明】\n${ev}`);
    if (pkt)
        parts.push(`【原始请求 / 响应】\n${pkt}`);
    if (out)
        parts.push(`【复现脚本实际输出】\n${out}`);
    const fix = text(remediation);
    if (fix)
        parts.push(`【修复建议】\n${fix}`);
    const refs = (Array.isArray(references) ? references : typeof references === 'string' ? references.split(/[\s,，;；]+/) : []).map(text).filter(Boolean).slice(0, 12);
    if (refs.length)
        parts.push(`【参考】\n${refs.join('、')}`);
    const hasPacket = Boolean(pkt) || /HTTP\/\d(?:\.\d)?\s+\d{3}|^(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+\S+\s+HTTP\/\d/m.test(ev);
    return { text: parts.join('\n\n'), hasPacket, hasOutput: Boolean(out), hasProof: Boolean(pkt || out || ev) };
}

/** 评比自检：hard 拦上报，soft 只提醒。score 是提交前的「完整度」估计（0–100），不是中枢的评比结果 */
export function selfCheckVuln(input = {}) {
    const hard = [], soft = [];
    const title = text(input.title);
    if (!title)
        hard.push('title：缺标题。写成「漏洞类型 + 受影响对象」，如「后台登录接口 SQL 注入」。');
    else if (title.length > 80)
        soft.push(`title 太长（${title.length} 字）：标题只写漏洞类型 + 受影响对象，细节放 evidence。`);
    if (title && /^[【\[（(]\S{1,40}[】\]）)]/.test(title))
        soft.push('title 开头的【】 / 编号前缀去掉：那是报告排版，标题只留漏洞本身。');
    if (!text(input.target))
        hard.push('target：缺受影响目标（主机 / URL / IP:端口 / 接口）。');
    const sev = text(input.severity).toLowerCase();
    const cvss = Number(input.cvss);
    if (!SEVERITIES.includes(sev))
        hard.push(`severity：缺或不在 ${SEVERITIES.join(' / ')} 里。`);
    if (!Number.isFinite(cvss) || cvss < 0 || cvss > 10)
        hard.push('cvss：缺或不在 0.0–10.0 之间（CVSS v3.1 基础分）。');
    else if (SEVERITIES.includes(sev) && isSeverityMismatch(sev, cvss))
        soft.push(`severity 与 CVSS 对不上：${cvss} 属于「${SEVERITY_LABELS[severityForCvss(cvss)]}」，你填的是 ${sev}。改其中一个。`);
    const poc = checkPoc(input);
    hard.push(...poc.hard);
    soft.push(...poc.soft);
    const evidence = composeEvidence(input);
    if (!evidence.hasProof)
        hard.push('evidence：缺证据。贴原始请求 / 响应报文（packet）和执行复现脚本的实际输出（output）——只有描述和修复建议不算证据，也不要凭记忆编写或「预测」输出。');
    else {
        // 只看「证明材料」那几段（报文 / 输出 / 说明），不把描述里的「修复请参见公告」误判成占位；每一行都是占位才算
        const proof = [text(input.packet), text(input.output), text(input.evidence)].filter(Boolean).join('\n');
        const lines = proof.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
        if (lines.length && lines.every(l => PLACEHOLDER.test(l)) || (lines.length && lines.join('\n').length < 120 && ELSEWHERE.test(proof)))
            hard.push('evidence：只有占位或「见上文」一类的说明，没有实际证据。');
        if (!evidence.hasPacket)
            soft.push('证据里没看到原始请求 / 响应报文：用 packet 贴上（原样，含状态码）。');
        if (!evidence.hasOutput)
            soft.push('证据里没看到复现脚本的实际输出：用 output 贴上执行结果（什么都没打印就写退出码）。');
        if (!text(input.description))
            soft.push('缺 description：这个漏洞是什么、能让攻击者做什么，一两句。');
        if (!text(input.remediation))
            soft.push('缺 remediation：最小修复方案。');
    }
    const score = Math.max(0, 100 - 25 * hard.length - 8 * soft.length);
    const grade = hard.length ? 'F' : score >= 85 ? 'A' : score >= 70 ? 'B' : score >= 50 ? 'C' : 'D';
    return { score, grade, hard, soft };
}

// ───────────────────────── 去重 ─────────────────────────

const normTarget = t => {
    const s = text(t).toLowerCase();
    try {
        const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//.test(s) ? s : `http://${s}`);
        return `${u.host}${u.pathname.replace(/\/+$/, '')}`;
    }
    catch {
        return s.replace(/[?#].*$/, '').replace(/\/+$/, '');
    }
};
const TYPE_TAGS = [
    ['sqli', /sql\s*注入|sql\s*injection|\bsqli\b/i], ['xss', /跨站|\bxss\b/i], ['ssrf', /\bssrf\b/i], ['rce', /\brce\b|远程代码执行|远程命令执行|命令执行|命令注入/i],
    ['authz', /越权|未授权(?:访问)?|\bidor\b|水平越权|垂直越权|unauthori[sz]ed/i], ['info-leak', /信息泄露|敏感信息|泄露/i], ['upload', /文件上传|upload/i],
    ['traversal', /(?:目录|路径)(?:遍历|穿越)|traversal|任意文件(?:读|写|下载|删除)/i], ['deser', /反序列化|deserial/i], ['credential', /弱口令|默认口令|弱密码|暴力破解/i],
    ['csrf', /\bcsrf\b/i], ['xxe', /\bxxe\b/i], ['ssti', /\bssti\b|模板注入/i], ['logic', /逻辑漏洞|支付逻辑|业务逻辑|竞态|race/i], ['redirect', /开放重定向|open\s*redirect/i],
    ['authn', /认证绕过|登录绕过|auth(?:entication)?\s*bypass|任意用户(?:登录|密码重置)/i],
];
const typeTags = title => new Set(TYPE_TAGS.filter(([, re]) => re.test(title)).map(([t]) => t));
const bigrams = s => {
    const out = new Set();
    for (let i = 0; i + 2 <= s.length; i++)
        out.add(s.slice(i, i + 2));
    return out;
};
const jaccard = (a, b) => {
    if (!a.size || !b.size)
        return 0;
    let n = 0;
    for (const x of a)
        if (b.has(x))
            n++;
    return n / (a.size + b.size - n);
};
/** 两条记录像不像同一个漏洞：目标（主机 + 路径）必须相同，再看漏洞类型和标题。0 = 不像 */
export function duplicateScore(a, b) {
    if (normTarget(a?.target) !== normTarget(b?.target))
        return 0;
    const ta = text(a?.title), tb = text(b?.title);
    if (ta && ta === tb)
        return 1;
    const ya = typeTags(ta), yb = typeTags(tb);
    if (ya.size && yb.size) {
        let common = 0;
        for (const t of ya)
            if (yb.has(t))
                common++;
        if (!common)
            return 0; // 同一个接口上的不同类型漏洞：不是重复
        return 0.6 + 0.4 * (common / Math.max(ya.size, yb.size));
    }
    return jaccard(bigrams(ta.toLowerCase().replace(/\s+/g, '')), bigrams(tb.toLowerCase().replace(/\s+/g, '')));
}
export const DUPLICATE_AT = 0.5;
export function findDuplicates(list, cand) {
    return (Array.isArray(list) ? list : [])
        .map(v => ({ v, s: duplicateScore(cand, v) }))
        .filter(x => x.s >= DUPLICATE_AT && text(x.v?.status) !== 'false_positive')
        .sort((a, b) => b.s - a.s);
}

// ───────────────────────── 工具 ─────────────────────────

const SEV_RANK = { critical: 5, high: 4, medium: 3, low: 2, info: 1 };
const clip = (s, n) => { const t = text(s); return t.length > n ? `${t.slice(0, n)}\n…（已截断，共 ${t.length} 字符）` : t; };
export const lineOf = v => `${v.id}${v.rank ? ` #${v.rank}` : ''} [${SEVERITY_LABELS[v.severity] ?? v.severity ?? '?'} ${v.cvss ?? '-'}] ${v.title ?? ''} · ${v.target ?? ''} · ${STATUS_LABELS[v.status] ?? v.status ?? '-'}${v.score != null ? ` · 评分 ${v.score}` : ''}`;
function nextId(list) {
    let n = 0;
    for (const v of list) {
        const m = /^VULN-(\d+)$/.exec(String(v?.id ?? ''));
        if (m)
            n = Math.max(n, Number(m[1]));
    }
    let id;
    do
        id = `VULN-${String(++n).padStart(4, '0')}`;
    while (list.some(v => v?.id === id));
    return id;
}
const locate = (list, id) => list.find(v => v?.id === text(id)) ?? list.find(v => text(v?.title) && text(v.title) === text(id));
const ACTIONS = ['precheck', 'submit', 'list', 'get', 'update', 'dedupe', 'templates', 'export_report'];

export function makeSentinelVulnTool({ home, projectId } = {}) {
    const file = () => vulnsFile(home);
    /** 默认项目：按工作目录算一个稳定 id（会话没有显式的项目概念时用它把同一条线的发现归到一起） */
    const projectOf = cwd => {
        try {
            return typeof projectId === 'function' ? text(projectId()) : text(projectId) || `p-${crypto.createHash('sha1').update(String(cwd ?? '')).digest('hex').slice(0, 8)}`;
        }
        catch {
            return '';
        }
    };
    return {
        name: 'SentinelVulnReport',
        description: `Report, self-check and look up findings in the local vulnerability hub (~/.solo/sentinel/vulns.json, shared with the hub panel) during AUTHORIZED security testing of in-scope targets.
- A finding is accepted ONLY with a one-click reproduction: pocScript (the complete self-contained script you already ran — imports and setup included; never a path, a snippet or pseudocode), pocLang, verifyCmd (the exact command you ran; write {poc} where the saved script path goes) and evidence (verbatim request/response packet + the script's ACTUAL output). Anything missing is refused with exactly what to add. Never invent or "predict" output; what you could not reproduce, report to the user as unverified instead of submitting it.
- Flow: precheck (validation + self-check + duplicate check, nothing written) → fix what it lists → submit. Before testing a target, list what is already recorded so you don't redo known findings; dedupe tells you whether a candidate is already in the hub.
- Submissions start as "pending" until reviewed. Use update only to correct a record (status confirmed / false_positive / fixed, severity, PoC, evidence) with a reviewNote saying why.
- Delivery HTML reports: call action="templates" to inspect built-in report templates (tpl-pentest-html, tpl-redteam-html, tpl-web-audit-html, tpl-ir-html) and required fields, then action="export_report" to render and archive the standalone HTML report (auto-collecting recorded findings from the hub when findings is omitted).`,
        schema: {
            type: 'object',
            properties: {
                action: { type: 'string', enum: ACTIONS, description: 'precheck: validate without writing (default). submit: record a finding. list: query the hub (filters below). get: one record in full. update: correct a record. dedupe: is this candidate already recorded? templates: list HTML report templates. export_report: export standalone HTML delivery report.' },
                title: { type: 'string', description: 'Finding title: vulnerability class + affected object, e.g. "后台登录接口 SQL 注入". No 【】/number prefix. export_report: report title.' },
                severity: { type: 'string', enum: SEVERITIES, description: 'Severity bucket; must agree with the CVSS score (≥9 critical, ≥7 high, ≥4 medium, >0 low). list: filter.' },
                cvss: { type: 'number', description: 'CVSS v3.1 base score, 0.0–10.0' },
                target: { type: 'string', description: 'Affected target: host, URL, IP:port or endpoint. list: substring filter. export_report: target scope summary.' },
                asset: { type: 'string', description: 'Optional asset label / id the finding belongs to' },
                pocScript: { type: 'string', description: 'COMPLETE reproduction script you already executed (max 64K chars) — never a path, a fragment or pseudocode' },
                pocLang: { type: 'string', enum: Object.keys(POC_LANGS), description: 'Language of pocScript' },
                verifyCmd: { type: 'string', description: 'The one command that reruns it, e.g. `python {poc} https://target/login` ({poc} = saved script path)' },
                evidence: { type: 'string', description: 'What proves it: why this is a flaw and what an attacker gets from it (packet and output go in their own fields)' },
                packet: { type: 'string', description: 'Raw request / response that proves it, verbatim' },
                output: { type: 'string', description: 'Actual output of running pocScript (exit status if it printed nothing)' },
                description: { type: 'string', description: 'What the flaw is and its impact, 1–2 sentences' },
                remediation: { type: 'string', description: 'Minimal fix' },
                references: { type: 'array', items: { type: 'string' }, description: 'CVE / CWE ids or links' },
                projectId: { type: 'string', description: 'Project the finding belongs to (defaults to this workspace)' },
                engineeringRunId: { type: 'string', description: 'Engineering run that produced it, when the task came from a workflow' },
                id: { type: 'string', description: 'get / update: record id, e.g. VULN-0003' },
                status: { type: 'string', enum: STATUSES, description: 'update: new status; list: only this status' },
                reviewNote: { type: 'string', description: 'update: why you change it (goes into the record, max 2000 chars)' },
                replaceEvidence: { type: 'boolean', description: 'update: replace the evidence instead of appending to it' },
                q: { type: 'string', description: 'list: substring match on id / title / target / evidence' },
                limit: { type: 'integer', description: 'list: max rows, default 50, max 200' },
                allowDuplicate: { type: 'boolean', description: 'submit: set true only after reviewing the listed near-duplicates and confirming this is a different finding' },
                templateId: { type: 'string', description: 'export_report: template id (tpl-pentest-html | tpl-redteam-html | tpl-web-audit-html | tpl-ir-html)' },
                summary: { type: 'string', description: 'export_report: executive summary' },
                scenario: { type: 'string', description: 'export_report (tpl-redteam-html): red-team exercise scenario & rules' },
                incident: { type: 'string', description: 'export_report (tpl-ir-html): incident overview & scope' },
                timeline: { type: 'array', items: { type: 'string' }, description: 'export_report: chronological event / strike timeline entries' },
                recommendations: { type: 'array', items: { type: 'string' }, description: 'export_report: prioritized remediation or containment recommendations' },
                markdown: { type: 'string', description: 'export_report: optional detailed markdown body section' },
                findings: { type: 'array', items: { type: 'object' }, description: 'export_report: optional explicit findings array; when omitted, non-false_positive records in vulns.json are collected automatically' },
                fields: { type: 'object', description: 'export_report: optional header metadata { client, reportNo, classification }' },
                outputFile: { type: 'string', description: 'export_report: optional relative path inside the workspace (e.g. "reports/pentest-report.html") to also save a copy in the project folder' },
            },
        },
        // 读类动作只读；submit / update / 不写项目的 export_report 只写 ~/.solo/sentinel 下的台账与报告归档，按记账处理
        readOnly: i => !['submit', 'update', 'export_report'].includes(i?.action),
        bookkeeping: i => ['submit', 'update'].includes(i?.action) || (i?.action === 'export_report' && !text(i?.outputFile)),
        label: i => ({ precheck: '自检', submit: '上报漏洞', list: '查漏洞中枢', get: '看漏洞', update: '更新漏洞', dedupe: '查重', templates: '报告模板', export_report: '导出交付报告' }[i?.action] ?? '漏洞中枢') + (i?.title ? ` · ${text(i.title).slice(0, 40)}` : i?.id ? ` · ${text(i.id)}` : i?.templateId ? ` · ${text(i.templateId)}` : ''),
        async run(input, ctx) {
            const action = ACTIONS.includes(input?.action) ? input.action : 'precheck';
            const ok = (content, extra = {}) => ({ content, ...extra });
            const refuse = why => ok(`上报被拒绝，先补齐再提交：\n${why.map(w => `- ${w}`).join('\n')}`, { isError: true, ok: false });
            const dupLines = dups => dups.slice(0, 5).map(x => `- ${lineOf(x.v)}（相似度 ${x.s.toFixed(2)}）`).join('\n');

            if (action === 'templates') {
                const tpls = listReportTemplates();
                return ok(`内置交付报告模板（共 ${tpls.length} 套）：\n${tpls.map(t => `- ${t.id}「${t.name}」：必填 [${t.requiredFields.join(', ')}] · 章节 [${t.sections.join(' / ')}]`).join('\n')}\n用 SentinelVulnReport(action="export_report", templateId="...", title="...", summary="...", ...) 即可生成独立 HTML 交付报告。`, { templates: tpls });
            }
            if (action === 'export_report') {
                const templateId = text(input.templateId) || 'tpl-pentest-html';
                const allRows = loadJsonList(file()).list.filter(v => v && typeof v === 'object' && text(v.status) !== 'false_positive');
                const explicitProj = text(input.projectId);
                const defaultProj = projectOf(ctx?.cwd);
                const scopedRows = explicitProj
                    ? allRows.filter(v => text(v.projectId) === explicitProj)
                    : (allRows.filter(v => text(v.projectId) === defaultProj).length
                        ? allRows.filter(v => text(v.projectId) === defaultProj)
                        : allRows);
                const hubFindings = scopedRows.map(v => ({
                    id: v.id,
                    title: `[${SEVERITY_LABELS[v.severity] ?? v.severity ?? '?'} · CVSS ${v.cvss ?? '-'}] ${v.title ?? ''}`,
                    target: v.target ?? '',
                    status: STATUS_LABELS[v.status] ?? v.status ?? 'pending',
                    reproduction: `${v.pocLang ?? 'script'}: ${v.verifyCmd ?? ''}`,
                    pocScript: clip(v.pocScript, 4000),
                    evidence: clip(v.evidence, 4000),
                }));
                const findings = Array.isArray(input.findings) && input.findings.length ? input.findings : hubFindings;
                const report = {
                    title: text(input.title),
                    summary: text(input.summary) || text(input.description),
                    target: text(input.target) || [...new Set(scopedRows.map(v => text(v.target)).filter(Boolean))].slice(0, 8).join('、'),
                    scenario: text(input.scenario),
                    incident: text(input.incident),
                    findings,
                    timeline: Array.isArray(input.timeline) ? input.timeline : undefined,
                    recommendations: Array.isArray(input.recommendations) ? input.recommendations : undefined,
                    markdown: typeof input.markdown === 'string' ? input.markdown : '',
                    fields: input.fields && typeof input.fields === 'object' && !Array.isArray(input.fields) ? input.fields : {},
                };
                const check = validateReportTemplate({ templateId, report });
                if (!check.valid)
                    return ok(`报告导出未通过模板校验（${templateId}）：\n${check.errors.map(e => `- ${e}`).join('\n')}`, { isError: true, ok: false });
                let workspaceCopy = '';
                if (text(input.outputFile)) {
                    const baseDir = path.resolve(ctx?.cwd ?? process.cwd());
                    const rawOut = text(input.outputFile);
                    if (path.isAbsolute(rawOut) || /^[a-zA-Z]:/.test(rawOut))
                        return ok('outputFile 请填写相对于当前工作目录的路径（如 "reports/delivery.html"）。', { isError: true, ok: false });
                    const resolvedOut = path.resolve(baseDir, rawOut);
                    if (!resolvedOut.startsWith(baseDir + path.sep))
                        return ok(`outputFile 超出了当前工作目录范围：${rawOut}`, { isError: true, ok: false });
                    workspaceCopy = resolvedOut;
                }
                const saved = exportReportHtml({ templateId, report }, { home });
                if (workspaceCopy) {
                    fs.mkdirSync(path.dirname(workspaceCopy), { recursive: true });
                    fs.writeFileSync(workspaceCopy, saved.html, 'utf8');
                }
                return ok([
                    `已生成 HTML 安全交付报告（模板 ${templateId}，共纳入 ${findings.length} 条发现，${saved.bytes} 字节）：`,
                    `- 哨兵报告归档：${saved.path}`,
                    workspaceCopy ? `- 项目内副本：${workspaceCopy}` : '',
                ].filter(Boolean).join('\n'), { ok: true, path: saved.path, workspacePath: workspaceCopy || undefined, bytes: saved.bytes, templateId, findingsCount: findings.length });
            }
            if (action === 'list') {
                let rows = loadJsonList(file()).list.filter(v => v && typeof v === 'object');
                if (STATUSES.includes(input.status))
                    rows = rows.filter(v => text(v.status) === input.status);
                if (SEVERITIES.includes(input.severity))
                    rows = rows.filter(v => text(v.severity) === input.severity);
                for (const f of ['target', 'q']) {
                    const needle = text(input[f]).toLowerCase();
                    if (needle)
                        rows = rows.filter(v => f === 'target'
                            ? [v.target, v.asset].some(s => text(s).toLowerCase().includes(needle))
                            : [v.id, v.title, v.target, v.evidence].some(s => text(s).toLowerCase().includes(needle)));
                }
                rows.sort((a, b) => (Number(b.rank) || 99) - (Number(a.rank) || 99) || (SEV_RANK[text(b.severity)] ?? 0) - (SEV_RANK[text(a.severity)] ?? 0) || (Number(b.cvss) || 0) - (Number(a.cvss) || 0) || (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0));
                const limit = Math.min(200, Math.max(1, Number(input.limit) || 50));
                return ok(rows.length
                    ? `漏洞中枢：${rows.length} 条${rows.length > limit ? `（只列前 ${limit} 条，加过滤条件或 limit 翻看）` : ''}\n${rows.slice(0, limit).map(lineOf).join('\n')}`
                    : '漏洞中枢里没有符合条件的记录。');
            }
            if (action === 'get') {
                if (!text(input.id))
                    return ok('get 需要 id（如 VULN-0003）。', { isError: true });
                const v = locate(loadJsonList(file()).list, input.id);
                if (!v)
                    return ok(`漏洞中枢里没有「${text(input.id)}」。`, { isError: true });
                return ok([
                    lineOf(v),
                    `状态：${STATUS_LABELS[v.status] ?? v.status ?? '-'}　项目：${v.projectId ?? '-'}　工程运行：${v.engineeringRunId || '-'}　资产：${v.asset || '-'}`,
                    `创建：${v.createdAt ?? '-'}　更新：${v.updatedAt ?? '-'}　复核：${v.reviewedAt ?? '-'}　通知：${v.notifiedAt ?? '-'}`,
                    v.reviewNote ? `复核意见：${clip(v.reviewNote, 2000)}` : '',
                    `\n【一键复现】${v.pocLang ?? '-'}　${v.verifyCmd ?? '-'}\n${clip(v.pocScript, 4000)}`,
                    `\n【证据】\n${clip(v.evidence, 6000)}`,
                ].filter(Boolean).join('\n'));
            }
            if (action === 'dedupe') {
                const dups = findDuplicates(loadJsonList(file()).list, input);
                return ok(dups.length
                    ? `疑似已有 ${dups.length} 条同类记录（相似度降序）：\n${dupLines(dups)}\n同一个问题就不要重复上报；确认是新问题，提交时带 allowDuplicate: true。`
                    : '漏洞中枢里没有同一目标上的同类记录。', { ok: true, duplicates: dups.length });
            }
            if (action === 'update') {
                if (!text(input.id))
                    return ok('update 需要 id（如 VULN-0003）。', { isError: true });
                if (!text(input.reviewNote))
                    return ok('update 需要 reviewNote：一句话写明为什么改（会记进这条记录）。', { isError: true });
                const now = new Date().toISOString();
                let res;
                await withFileLock(file(), () => {
                    const store = loadJsonList(file());
                    const v = locate(store.list, input.id);
                    if (!v) {
                        res = { missing: true };
                        return;
                    }
                    const next = { ...v };
                    const fail = bad => { res = { bad }; };
                    if (STATUSES.includes(input.status))
                        next.status = input.status;
                    if (SEVERITIES.includes(input.severity))
                        next.severity = input.severity;
                    if (input.cvss !== undefined) {
                        if (!(Number(input.cvss) >= 0 && Number(input.cvss) <= 10))
                            return fail(['cvss：不在 0.0–10.0 之间。']);
                        next.cvss = Math.round(Number(input.cvss) * 10) / 10;
                    }
                    if (isSeverityMismatch(next.severity, next.cvss))
                        return fail([`severity 与 CVSS 对不上：${next.cvss} 属于「${SEVERITY_LABELS[severityForCvss(next.cvss)]}」，记录里是 ${next.severity}。把两个一起改。`]);
                    for (const f of ['title', 'target', 'asset'])
                        if (input[f] !== undefined)
                            next[f] = text(input[f]);
                    // 复现脚本与证据：换了要过同一道强制门，也不许借「更新」把已有的清空
                    const poc = checkPoc({ pocScript: input.pocScript ?? v.pocScript, pocLang: input.pocLang ?? v.pocLang, verifyCmd: input.verifyCmd ?? v.verifyCmd });
                    if (poc.hard.length)
                        return fail(poc.hard);
                    const ev = composeEvidence(input);
                    // 整份替换也得是真证据：只有描述的新文本不拿去覆盖已有的报文和输出，更不能替换成空
                    if (input.replaceEvidence === true && !ev.hasProof)
                        return fail(['evidence：要替换证据就得给新的证明材料（packet / output / evidence），不能替换成空或只有描述。']);
                    next.evidence = input.replaceEvidence === true ? ev.text : ev.text ? `${text(v.evidence)}\n\n──── ${now} 补充 ────\n${ev.text}` : v.evidence;
                    if (!text(next.evidence))
                        return fail(['evidence：不能清空。']);
                    next.pocScript = text(input.pocScript) || v.pocScript;
                    next.pocLang = normalizePocLang(input.pocLang) || v.pocLang;
                    next.verifyCmd = text(input.verifyCmd) || v.verifyCmd;
                    if (next.pocScript !== v.pocScript || next.pocLang !== v.pocLang) {
                        next.pocScript = text(next.pocScript);
                        const pocFile = path.join(pocsDir(home), `${v.id}.${POC_LANGS[next.pocLang] ?? 'txt'}`);
                        fs.mkdirSync(path.dirname(pocFile), { recursive: true });
                        fs.writeFileSync(pocFile, `${next.pocScript}\n`);
                    }
                    next.reviewNote = text(input.reviewNote).slice(0, 2000);
                    next.reviewedAt = now;
                    next.updatedAt = now;
                    store.list[store.list.indexOf(v)] = next;
                    saveJsonList(file(), store);
                    res = { v: next };
                });
                if (res.missing)
                    return ok(`漏洞中枢里没有「${text(input.id)}」。`, { isError: true });
                if (res.bad)
                    return refuse(res.bad);
                return ok(`已更新 ${res.v.id}：${lineOf(res.v)}\n复核意见：${res.v.reviewNote}${text(res.v.pocScript) ? '' : '\n提醒：这条记录还没有一键复现脚本，补齐后才算完整交付。'}`, { ok: true, id: res.v.id });
            }

            // precheck / submit：同一套校验
            const check = selfCheckVuln(input);
            if (check.hard.length)
                return refuse(check.hard);
            const dups = findDuplicates(loadJsonList(file()).list, input);
            const softLine = check.soft.length ? `建议补齐（不拦上报，评比时会扣分）：\n${check.soft.map(s => `- ${s}`).join('\n')}` : '自检项全部齐备。';
            if (action === 'precheck')
                return ok(`自检通过：完整度 ${check.score} 分（${check.grade}）。${dups.length ? `\n疑似重复 ${dups.length} 条：\n${dupLines(dups)}` : '\n没有疑似重复。'}\n${softLine}`, { ok: true, score: check.score, grade: check.grade, duplicates: dups.length });
            if (dups.length && input.allowDuplicate !== true)
                return refuse([`漏洞中枢里已有同一目标上的同类记录，疑似重复上报：\n${dupLines(dups)}\n同一个问题不要重复提交；核对后确认是另一个问题，再带 allowDuplicate: true 提交。`]);
            const now = new Date().toISOString();
            let saved;
            const id = await withFileLock(file(), () => {
                const store = loadJsonList(file());
                // 拿到锁之后再查一遍：等锁的这会儿别的 Agent / 面板可能刚记入同一条
                if (input.allowDuplicate !== true && findDuplicates(store.list, input).length)
                    return null;
                const id = nextId(store.list);
                const lang = normalizePocLang(input.pocLang);
                const script = text(input.pocScript);
                const pocFile = path.join(pocsDir(home), `${id}.${POC_LANGS[lang]}`);
                fs.mkdirSync(path.dirname(pocFile), { recursive: true });
                fs.writeFileSync(pocFile, `${script}\n`);
                saved = { pocFile, verifyCmd: text(input.verifyCmd).replaceAll('{poc}', pocFile) };
                store.list.push({
                    id,
                    projectId: text(input.projectId) || projectOf(ctx?.cwd),
                    engineeringRunId: text(input.engineeringRunId),
                    title: text(input.title),
                    severity: text(input.severity).toLowerCase(),
                    cvss: Math.round(Number(input.cvss) * 10) / 10,
                    status: 'pending',
                    score: null,
                    rank: null,
                    target: text(input.target),
                    asset: text(input.asset),
                    pocScript: script,
                    pocLang: lang,
                    verifyCmd: text(input.verifyCmd),
                    evidence: composeEvidence(input).text,
                    reviewNote: '',
                    reviewedAt: null,
                    notifiedAt: null,
                    createdAt: now,
                    updatedAt: now,
                });
                saveJsonList(file(), store);
                return id;
            });
            if (!id)
                return refuse(['提交瞬间别的进程记入了一条同类漏洞，请 list 核对后再决定是否带 allowDuplicate 提交。']);
            return ok([
                `已上报到漏洞中枢：${id}「${text(input.title)}」（${SEVERITY_LABELS[text(input.severity).toLowerCase()]} ${input.cvss}，状态 pending，等复核）。`,
                `一键复现：${saved.verifyCmd}\n脚本已存：${saved.pocFile}`,
                softLine.replace('建议补齐（不拦上报，评比时会扣分）', '建议补齐（评比时会扣分）'),
            ].join('\n'), { ok: true, id, score: check.score, grade: check.grade });
        },
    };
}
export default makeSentinelVulnTool;
