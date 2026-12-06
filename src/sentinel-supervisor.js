// 执行监督（融合全链哨兵 supervisor：不另起模型、纯确定性，零额外推理开销）。
// 只在安全交付会话里挂在主 Agent 的工具循环上（见 agent.js sentinelActive），做四件事：
//   ① 把每次工具调用压成一条摘要（工具 + 参数指纹、状态、耗时、输出哈希、新接口 / 新参数、报错类别）；
//   ② 盯三类空转：同一调用在最近 10 次里重复 ≥3（duplicate）、连续 ≥10 次没有带来新证据（no-progress）、单次调用超过 120 s（long-call）；
//   ③ 每隔一段给一份精简的阶段摘要（现在在哪个阶段、已测 / 新证据 / 已排除各多少），长链路里不至于忘了自己走到哪；
//   ④ 纠偏提醒经 <system-reminder> 注入，同类提醒有冷却（与全链哨兵一致：5 分钟），一轮里次数有上限。
// 另外给「指挥官 → 子 Agent」的收口用：子 Agent 跑完时读漏洞中枢，看这段时间到底有没有漏洞沉淀进去。
// 参数与输出摘要都只在本进程内存里，不落盘；提醒里引用工具输出前先把凭据抹掉。
import crypto from 'node:crypto';
import { loadJsonList, redactSecrets, vulnsFile, listTrafficFiles, trafficDir } from './tools/sentinel-store.js';

export const SUPERVISOR_DEFAULTS = {
    duplicateThreshold: 3,
    noProgressCalls: 10,
    longCallMs: 120_000,
    adviceCooldownMs: 5 * 60_000,
    digestEvery: 20,
    maxAdvicePerTurn: 6,
    maxDigestsPerTurn: 3,
};
export const PHASES = ['recon', 'modeling', 'enum', 'vuln_mapping', 'exploitation', 'report'];
export const PHASE_LABELS = { recon: '侦察', modeling: '业务建模', enum: '枚举打点', vuln_mapping: '漏洞验证', exploitation: '利用 / 打点', report: '收口上报' };

const stable = v => {
    if (Array.isArray(v))
        return `[${v.map(stable).join(',')}]`;
    if (v && typeof v === 'object')
        return `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}`;
    return JSON.stringify(v) ?? 'null';
};
const resultText = r => {
    if (!r)
        return '';
    if (typeof r.content === 'string')
        return r.content;
    if (Array.isArray(r.content))
        return r.content.filter(b => b?.type === 'text').map(b => b.text).join('\n');
    return '';
};
const argText = i => { try { return stable(i); } catch { return String(i); } };
const cmdOf = i => String(i?.command ?? '');

const RECON = new Set(['WebFingerprint', 'RepoMap', 'FastScan', 'Glob', 'Grep', 'Read', 'LocalRead', 'WebFetch', 'WebSearch']);
const CMD_RE = [
    ['enum', /\b(?:nmap|masscan|rustscan|naabu|ffuf|feroxbuster|gobuster|dirsearch|dirb|katana|httpx|subfinder|amass|dnsx|wfuzz|wpscan|whatweb|nikto)\b/i],
    ['vuln_mapping', /\b(?:nuclei|sqlmap|dalfox|arjun|testssl|sslyze|nuclei|grype|trivy|semgrep)\b/i],
    ['exploitation', /\b(?:msfconsole|msfvenom|python3?\s+\S*(?:poc|exp|exploit|solver)\w*\.py|hydra|hashcat|john|responder|impacket-\w+|crackmapexec|netexec|evil-winrm|burpsuite)\b/i],
];
/** 这次调用属于哪个阶段；判不出返回 null（沿用上一阶段） */
export function phaseOf(name, input = {}) {
    const a = String(input?.action ?? '');
    if (name === 'SentinelBizModel')
        return /^(?:from_traffic|scan_source|submit_)/.test(a) ? 'modeling' : 'recon';
    if (name === 'SentinelTrafficQuery')
        return 'recon';
    if (name === 'SentinelReplay')
        return a === 'proxy' ? 'recon' : 'vuln_mapping';
    if (name === 'SentinelVulnReport')
        return /^(?:submit|update)$/.test(a) || !a ? 'report' : 'recon';
    if (RECON.has(name))
        return 'recon';
    if (name === 'Task' && /^(?:exploit|web|pwn|recon|verifier)$/.test(String(input?.subagent_type ?? '')))
        return input.subagent_type === 'recon' ? 'recon' : input.subagent_type === 'verifier' ? 'vuln_mapping' : 'exploitation';
    if (['Write', 'Edit', 'LocalWrite', 'LocalEdit'].includes(name))
        return /\.(?:py|sh|ps1|js|rb|php)$/i.test(String(input?.file_path ?? '')) && /poc|exp|exploit|solver|payload/i.test(String(input?.file_path ?? '')) ? 'exploitation' : null;
    if (['Bash', 'PowerShell', 'LocalBash', 'LocalPowerShell'].includes(name)) {
        const hit = CMD_RE.find(([, re]) => re.test(cmdOf(input)));
        if (hit)
            return hit[0];
        if (/curl|wget|invoke-webrequest|\biwr\b/i.test(cmdOf(input)))
            return 'vuln_mapping';
    }
    return null;
}
const URL_RE = /https?:\/\/(?:\[([^\]]+)\]|([a-zA-Z0-9.-]+))(?::\d+)?(\/[^\s"'`<>)\]}，。；]*)?/gi;
const normUrl = raw => { try { const u = new URL(raw); return `${u.origin}${u.pathname}`; } catch { return null; } };
const statusIn = t => { const m = /\bHTTP(?:\/\d(?:\.\d)?)?\s+(\d{3})\b|(?:状态码|status(?:_code)?|"status")\D{0,8}?\b([1-5]\d{2})\b/.exec(t); return m ? Number(m[1] ?? m[2]) : null; };
function errorKind(t) {
    const first = t.split(/\r?\n/).find(l => l.trim())?.trim() ?? '';
    if (/timed?\s*out|timeout|超时/i.test(first))
        return 'timeout';
    if (/refused|econnrefused|connection reset|unreachable|enotfound|getaddrinfo|不通|连不上/i.test(first))
        return 'connection-error';
    if (/permission denied|forbidden|eacces|eperm|权限/i.test(first))
        return 'permission-denied';
    if (/not found|enoent|no such file|不存在/i.test(first))
        return 'not-found';
    return 'error';
}
const STATEFUL = new Set(['Edit', 'Write', 'LocalEdit', 'LocalWrite']);

/** 把一次调用及其结果压成一条摘要；seen 是监督器累积的「见过」集合（接口 / 参数 / 输出哈希），就地更新 */
export function digestCall({ name, input, result, durationMs, now, seen }) {
    const text = redactSecrets(resultText(result).replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, ''));
    const isError = Boolean(result?.is_error ?? result?.isError);
    const args = redactSecrets(argText(input).slice(0, 400));
    const both = `${args}\n${text}`;
    const newEndpoints = [], newParams = [];
    for (const m of both.matchAll(URL_RE)) {
        const u = normUrl(m[0]);
        if (!u || seen.endpoints.has(u))
            continue;
        seen.endpoints.add(u);
        newEndpoints.push(u);
        try {
            for (const k of new URL(m[0]).searchParams.keys())
                if (!seen.params.has(k)) {
                    seen.params.add(k);
                    newParams.push(k);
                }
        }
        catch { }
    }
    const hash = crypto.createHash('sha256').update(text).digest('hex').slice(0, 12);
    const httpStatus = statusIn(text);
    const signals = [];
    if (httpStatus !== null)
        signals.push(`http:${httpStatus}`);
    if (isError)
        signals.push(`error:${errorKind(text)}`);
    if (newEndpoints.length)
        signals.push(`new-endpoint:${newEndpoints.length}`);
    if (newParams.length)
        signals.push(`new-param:${newParams.length}`);
    const finding = !isError && ((name === 'SentinelVulnReport' && /^(?:submit|update)$/.test(String(input?.action ?? 'precheck'))) || (name === 'Evidence' && String(input?.action) === 'conclusion'));
    if (finding)
        signals.push('finding');
    if (!isError && STATEFUL.has(name))
        signals.push('state-change');
    if (name === 'SentinelReplay' && /与基线不同/.test(text))
        signals.push('diff');
    if (name === 'Task' && !isError && !result?.pending)
        signals.push('subagent-report');
    // 同一个调用的输出一个字都没变：一定没有新信息
    const outputSeen = !isError && text.length > 0 && seen.outputs.has(hash);
    if (!isError && text)
        seen.outputs.add(hash);
    const newEvidence = !outputSeen && (newEndpoints.length > 0 || newParams.length > 0 || finding || signals.includes('diff') || signals.includes('subagent-report') || (!isError && httpStatus !== null && !seen.statuses.has(`${args.slice(0, 120)}→${httpStatus}`)));
    if (httpStatus !== null)
        seen.statuses.add(`${args.slice(0, 120)}→${httpStatus}`);
    return {
        name, args: args.length > 120 ? `${args.slice(0, 120)}…` : args, isError, durationMs: durationMs ?? null,
        hash, httpStatus, newEndpoints: newEndpoints.slice(0, 4), newParams: newParams.slice(0, 6), signals, newEvidence,
        fingerprint: crypto.createHash('sha1').update(`${name}\n${argText(input)}`).digest('hex'),
        phase: phaseOf(name, input),
    };
}

export class SentinelSupervisor {
    constructor(opts = {}) {
        this.o = { ...SUPERVISOR_DEFAULTS, ...opts };
        this.recent = [];
        this.starts = new Map();
        this.seen = { endpoints: new Set(), params: new Set(), outputs: new Set(), statuses: new Set() };
        this.tested = new Map(); // 指纹 → 次数
        this.deadEnds = new Map(); // 指纹 → { label, reason, count }
        this.evidence = [];
        this.phase = 'recon';
        this.calls = 0;
        this.lastEvidenceAt = 0;
        this.errorStreak = 0;
        this.pending = [];
        this.nudgedDup = new Set();
        this.nudgedLong = new Set();
        this.lastAdviceAt = 0;
        this.lastDigestAt = 0;
        this.turn = { advice: 0, digests: 0 };
    }
    resetTurn() {
        this.turn = { advice: 0, digests: 0 };
        this.pending = [];
    }
    /** 这一批调用开始执行（记下开始时间，算单次耗时用） */
    start(uses, { now = Date.now() } = {}) {
        for (const u of uses ?? [])
            this.starts.set(u.id, now);
    }
    /** 这一批调用有结果了：压摘要、更新滚动状态，把该发的提醒放进 pending */
    observe(uses, results, { now = Date.now() } = {}) {
        const d = [];
        for (let i = 0; i < (uses ?? []).length; i++) {
            const u = uses[i];
            const r = results?.[i];
            if (!u?.name || r === undefined)
                continue;
            const rec = digestCall({ name: u.name, input: u.input ?? {}, result: r, durationMs: now - (this.starts.get(u.id) ?? now), now, seen: this.seen });
            this.starts.delete(u.id);
            this.recent.push(rec);
            this.calls++;
            if (rec.phase)
                this.phase = rec.phase;
            this.tested.set(rec.fingerprint, (this.tested.get(rec.fingerprint) ?? 0) + 1);
            if (rec.isError)
                this.deadEnds.set(rec.fingerprint, { label: `${rec.name} ${rec.args}`.slice(0, 110), reason: rec.signals.find(s => s.startsWith('error:'))?.slice(6) ?? 'error', count: (this.deadEnds.get(rec.fingerprint)?.count ?? 0) + 1 });
            this.errorStreak = rec.isError ? this.errorStreak + 1 : 0;
            if (rec.newEvidence) {
                this.lastEvidenceAt = this.calls;
                this.evidence = [...this.evidence, ...rec.newEndpoints.map(e => e.slice(0, 100)), ...(rec.signals.includes('finding') ? [`${rec.name}:finding`] : []), ...(rec.signals.includes('diff') ? [`${rec.name}:diff`] : []), ...(rec.signals.includes('subagent-report') ? [`${rec.name}:${rec.args.slice(0, 60)}`] : [])].slice(-12);
            }
            d.push(rec);
        }
        if (this.recent.length > 20)
            this.recent = this.recent.slice(-20);
        this.evaluate(d, now);
        return d;
    }
    /** 同一调用（工具 + 参数）在最近 10 次里出现几次 */
    dupCount(fp) {
        return this.recent.slice(-10).filter(r => r.fingerprint === fp).length;
    }
    evaluate(last, now) {
        const o = this.o;
        const latest = last.at(-1);
        if (!latest)
            return;
        // ① 同一调用重复
        if (!this.nudgedDup.has(latest.fingerprint) && this.dupCount(latest.fingerprint) >= o.duplicateThreshold && !latest.newEvidence) {
            this.nudgedDup.add(latest.fingerprint);
            const n = this.dupCount(latest.fingerprint);
            this.advice(`【执行监督 · 重复调用】${latest.name} 用同样的参数在最近 10 次里已经第 ${n} 次调用，结果没有变化。这条测试已经试过了：不要再用同样参数重发。把「${latest.args}」记为已排除（Notes），换一个参数 / 载荷类别 / 接口，或者换一个假设；确实没有新思路就收口汇报。`, 'duplicate', now);
        }
        // ② 连续没有新证据
        if (this.calls - this.lastEvidenceAt >= o.noProgressCalls && this.errorStreak < o.noProgressCalls) {
            if (this.advice(`【执行监督 · 空转】最近 ${o.noProgressCalls} 次工具调用没有带来新接口、新参数或新证据。
- 当前阶段：${PHASE_LABELS[this.phase]}（本会话共 ${this.calls} 次调用；已测 ${this.tested.size} 种，新证据 ${this.evidence.length} 条，已排除 ${this.deadEnds.size} 种）。
${this.evidence.length ? `- 最近的新证据：${this.evidence.slice(-4).join('；')}\n` : ''}${this.deadEnds.size ? `- 已排除（别再试）：${[...this.deadEnds.values()].slice(-4).map(x => `${x.label}（${x.reason}）`).join('；')}\n` : ''}现在明确做一个决定：(a) 有具体的下一步线索就继续，并说出是什么；(b) 换假设 / 换工具 / 换角度（先看业务模型里没鉴权的接口、状态机和归属规则）；(c) 合理的路子确实试完了，就收口：把已复现的漏洞补一键复现脚本上报（SentinelVulnReport），没能复现的在回复里标「未验证」，然后结束。不要继续用差不多的调用枚举变体。`, 'no-progress', now))
                this.lastEvidenceAt = this.calls; // 提醒过了：计数重置，冷却期内不再重复
        }
        // ③ 单次调用太久
        for (const r of last) {
            if (r.durationMs >= o.longCallMs && !this.nudgedLong.has(r.fingerprint + r.durationMs)) {
                this.nudgedLong.add(r.fingerprint + r.durationMs);
                this.advice(`【执行监督 · 长调用】${r.name} 这一次跑了 ${Math.round(r.durationMs / 1000)} 秒。如果它还在等输入（交互提示）或卡在网络 / 大输入上：挪到后台、给出非交互的输入或换做法；不要原地再等一次。`, 'long-call', now, { cooldown: 0 });
            }
        }
        // ④ 阶段摘要（按累计次数算，一批里来多个调用也不会跳过节点）
        if (this.turn.digests < o.maxDigestsPerTurn && this.calls - this.lastDigestAt >= o.digestEvery) {
            this.lastDigestAt = this.calls;
            this.turn.digests++;
            const byPhase = {};
            for (const r of this.recent)
                if (r.phase)
                    byPhase[r.phase] = (byPhase[r.phase] ?? 0) + 1;
            this.pending.push(`【执行监督 · 阶段摘要】第 ${this.calls} 次调用。当前阶段：${PHASE_LABELS[this.phase]}（最近 20 次：${Object.entries(byPhase).map(([p, n]) => `${PHASE_LABELS[p]} ${n}`).join('、') || '—'}）。
- 覆盖接口 ${this.seen.endpoints.size} 个 / 参数 ${this.seen.params.size} 个；已测 ${this.tested.size} 种调用，其中 ${this.deadEnds.size} 种报错或无差异（已排除）。
${this.phase === 'vuln_mapping' || this.phase === 'exploitation' ? '- 提醒：验证通过的漏洞要先沉淀一键复现脚本（SentinelVulnReport precheck → submit），再往下打点；不要攒到最后。' : ''}${this.phase === 'recon' && this.calls >= o.digestEvery * 2 ? '- 提醒：侦察 / 枚举已经不少了，转入验证阶段：挑指纹和业务模型指向的攻击面做最小、可溯源的授权验证。' : ''}`);
        }
    }
    advice(text, kind, now, { cooldown } = {}) {
        const cd = cooldown ?? this.o.adviceCooldownMs;
        if (kind !== 'long-call' && now - this.lastAdviceAt < cd)
            return false;
        if (this.turn.advice >= this.o.maxAdvicePerTurn)
            return false;
        this.turn.advice++;
        this.lastAdviceAt = now;
        this.pending.push(text);
        return true;
    }
    /** 取走待发的提醒（driftNotes 每次调模型前调一次） */
    notes() {
        return this.pending.splice(0);
    }
    /** 当前滚动状态（给界面 / 测试看） */
    snapshot() {
        return { phase: this.phase, calls: this.calls, tested: this.tested.size, deadEnds: this.deadEnds.size, evidence: this.evidence.length, endpoints: this.seen.endpoints.size, sinceEvidence: this.calls - this.lastEvidenceAt, adviceThisTurn: this.turn.advice };
    }
}

// ───────────────────────── 指挥官 ↔ 子 Agent：交接与收口 ─────────────────────────

/**
 * 派安全测试任务给子 Agent 时自动带上的交接：指挥官这边已经知道的事实（授权范围、业务模型、中枢已有、抓包情况），
 * 直接拼进子 Agent 的系统提示，不靠主 Agent 自己在 prompt 里复述。读不到的一律写「没有」，不猜。
 */
export function sentinelHandoffBlock({ home, scope, cwd, modelId, models = [], maxTrafficFiles = 64 } = {}) {
    // 不从普通核心导入可选建模模块；没有只读快照时不查询模型。
    let vulns = [], trafficFiles = 0;
    try { vulns = loadJsonList(vulnsFile(home)).list.filter(v => v && typeof v === 'object'); } catch { }
    try { trafficFiles = listTrafficFiles(trafficDir(home), { maxFiles: maxTrafficFiles }).length; } catch { }
    const model = models.find(m => m.id === modelId) ?? models[0];
    const s = model ? summarizeForHandoff(model) : '';
    return `# 安全交付交接（指挥官提供）
- 授权范围：${String(scope ?? '').trim() ? `\`${String(scope).trim()}\`。范围外的主机 / 接口不碰（越界发包会被 RoE 护栏拦下转人工确认）。` : '任务说明里给的目标；没有明确授权的不要测。'}
- 业务模型：${model ? `${model.id}「${model.title}」${model.target ? `（目标 ${model.target}）` : ''} · ${s}。用 SentinelBizModel(action="get") 读，不要从零重建；你核实出的调用链 / 鉴权位置用 submit_source 补进去。` : '还没有（SentinelBizModel list 为空）；有抓包先 from_traffic，有源码先 scan_source。'}
- 漏洞中枢已有：${vulns.length ? `${vulns.length} 条，最近的是 ${vulns.slice(-3).map(v => `${v.id}「${v.title}」`).join('、')}。同一个问题不要重复报，先 dedupe。` : '空的。'}
- 抓包记录：${trafficFiles ? `${trafficFiles} 个记录文件（SentinelTrafficQuery stats 看主机与接口分布）。` : '没有。没抓到不等于接口不存在。'}`;
}
function summarizeForHandoff(m) {
    const paths = m.openapi?.paths ?? {};
    const ops = Object.values(paths).reduce((n, item) => n + Object.keys(item ?? {}).filter(k => ['get', 'put', 'post', 'delete', 'patch'].includes(k)).length, 0);
    const unguarded = (m.apis ?? []).filter(a => Array.isArray(a.authChecks) && a.authChecks.length === 0);
    return `接口 ${ops} 个 / 源码映射 ${m.apis?.length ?? 0}（没找到鉴权校验的 ${unguarded.length}）/ 规则 ${m.rules?.length ?? 0} / 状态机 ${m.stateMachines?.length ?? 0}`;
}

// ───────────────────────── 收口（指挥官 ↔ 子 Agent） ─────────────────────────

const VULN_WORDS = /漏洞|未授权|越权|注入|\bsql\s*注入|\bxss\b|\bssrf\b|\brce\b|命令执行|任意文件|反序列化|弱口令|可利用|可复现|vulnerab|exploit(?:able)?|\bida?or\b/i;
const lineOf = v => `${v.id} [${v.severity ?? '?'} ${v.cvss ?? '-'}] ${v.title ?? ''} · ${v.target ?? ''}`;
/** 一次子 Agent 运行窗口里，漏洞中枢新进来的（fresh）和被改动过的记录 */
export function vulnsInWindow(home, startedAt, now = Date.now()) {
    try {
        const all = loadJsonList(vulnsFile(home)).list.filter(v => v && typeof v === 'object');
        const inWin = t => { const n = Date.parse(t); return Number.isFinite(n) && n >= startedAt && n <= now; };
        return { fresh: all.filter(v => inWin(v.createdAt)), touched: all.filter(v => !inWin(v.createdAt) && inWin(v.updatedAt)), total: all.length };
    }
    catch {
        return { fresh: [], touched: [], total: 0 };
    }
}
/**
 * 子 Agent 收口：它跑的这段时间里，漏洞中枢有没有新记录。报告回到主 Agent 时附在后面，
 * 让指挥官按「中枢里有没有」核对报告里的漏洞结论，而不是按子 Agent 的口头声称。
 */
export function closeoutNote({ home, startedAt, type, label, now = Date.now() }) {
    const { fresh, touched } = vulnsInWindow(home, startedAt, now);
    const scope = `【漏洞中枢收口 · ${label ?? type ?? '子 Agent'}】`;
    if (fresh.length)
        return `${scope}它运行期间新入中枢 ${fresh.length} 条：${fresh.slice(0, 6).map(lineOf).join('；')}。\n核对它的报告：报告里的漏洞结论必须能对上中枢里的记录（都带一键复现脚本）；对不上的那条就是没有沉淀复现 —— 续用它（Task resume）要它补 PoC 后 SentinelVulnReport 上报，或由你补；补不了的按「未验证」写进结论，不能算已确认。`;
    if (touched.length)
        return `${scope}它运行期间没有新入中枢的漏洞（只更新了 ${touched.length} 条已有记录）。`;
    return `${scope}它运行期间漏洞中枢没有新增记录。如果它的报告声称发现了漏洞，那只是「声称」：续用它（Task resume）要它把已经执行过的一键复现脚本和实际输出用 SentinelVulnReport 上报，或由你补；确实复现不了的，在结论里明确标注「未验证」。`;
}
/**
 * 主 Agent 一轮结束时的收口自检：回复里提到了漏洞、这一轮工具调用也不少，但漏洞中枢这一轮一条没进 → 提醒一次。
 * 返回提醒文本或空串。
 */
export function closingCheck({ home, turnStartedAt, finalText, turnTools, minTools = 6 }) {
    if (turnTools < minTools || !VULN_WORDS.test(finalText ?? ''))
        return '';
    let fresh = 0, total = 0;
    try {
        const all = loadJsonList(vulnsFile(home)).list.filter(v => v && typeof v === 'object');
        total = all.length;
        fresh = all.filter(v => Date.parse(v.createdAt) >= turnStartedAt).length;
    }
    catch {
        return '';
    }
    if (fresh)
        return '';
    return `【交付收口自检】这条回复里提到了漏洞类结论，但这一轮漏洞中枢没有新增任何记录（中枢里现在共 ${total} 条）。按交付纪律，漏洞结论分两类，不能混着写：
- 已复现的：先 SentinelVulnReport precheck，补齐一键复现脚本（pocScript / pocLang / verifyCmd）和证据后 submit，再在回复里引用中枢编号；
- 只推断、没能复现的：明确写「未验证 / 待复核」，不要写成已确认的漏洞。
${total ? '如果上面提到的漏洞此前已经入过中枢（list 可查），在回复里引用它的编号即可，不用重复上报。' : ''}处理完这两类再结束。`;
}
export default SentinelSupervisor;
