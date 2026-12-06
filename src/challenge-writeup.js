// 2.6.67：对话中一键导出某个题目的完整 Writeup（WP）核心引擎
// 纯数据提取与 Markdown 构建（零 Electron / DOM / 文件系统直接依赖；本机脚本回读由调用方按需注入 readLocalFile）。
import { nullableScore } from './competition-fields.js';
import { answerOutcome, displayFlagLiteral, isFlagContext } from '../desktop/renderer/src/result-rows.js';

const TOPIC_PARTS_RE = /^\s*[\[【]\s*([^\]】·|,，\s]+)\s*[·|,，]?\s*(\d+)?\s*[\]】]\s*(.*)$/;
const META_TOPIC_RE = /^(?:总览|概览|汇总|总结|题单|总表|目录|整体进度|全局|比赛总览|任务总览|赛题总览|进度总览|总体|全部题目|全部|overview|summary|general|global|index|meta|all|backlog|status|dashboard|report|triage)$/i;
const NO_TOPIC_RE = /^(?:未归档|未归类|未分类|未指定题目|题目未关联|未关联题目|未命名题目|待认领|待归类|本次任务)$/u;
const FLAG_SCAN_RE = /(?<![A-Za-z0-9_])([A-Za-z][A-Za-z0-9_-]{1,31})\{([!-~]{4,180})\}/g;
const KNOWN_FLAG_PREFIX_RE = /(?:^|[_-])(?:flag|ctf|htb|thm|0xgame|ciscn|qwb|hgame|pcb|ccb|syc|minil|xgame|wdb|gxf|sctf|rctf|actf|bjd|vnctf|isctf|buuctf|dasctf|nssctf|wmctf|suctf|bytectf|de1ctf|roarctf|swpuctf|xyctf|moectf|newstar|basectf|polar|litctf|shctf|l3h|n1ctf|d3ctf|tctf|0ctf|gkctf|mrctf|gyctf|unctf|awd|pwn|crypto|misc|demo|case|team|utflag)(?:$|[_-]|[0-9]{0,4})|ctf$/i;
const SCRIPT_EXT_LANG = {
    py: 'python', pyw: 'python',
    js: 'javascript', mjs: 'javascript', cjs: 'javascript', ts: 'typescript',
    c: 'c', h: 'c', cpp: 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'cpp',
    rs: 'rust', go: 'go', java: 'java', kt: 'kotlin', cs: 'csharp',
    sh: 'bash', bash: 'bash', zsh: 'bash', ps1: 'powershell', bat: 'batch', cmd: 'batch',
    php: 'php', rb: 'ruby', pl: 'perl', lua: 'lua', sql: 'sql',
    html: 'html', htm: 'html', xml: 'xml', json: 'json', yml: 'yaml', yaml: 'yaml',
    s: 'asm', asm: 'asm', sol: 'solidity',
};
const SCRIPT_REF_RE = /(?:^|[\s"'`(\[（【])([A-Za-z0-9_./\\-]{1,120}\.(?:py|sh|bash|ps1|js|mjs|ts|c|cpp|go|rs|php|rb|pl|lua|sol|sql))\b/gi;
const SKIP_TOOLS = new Set(['Notes', 'TodoWrite', 'ToolSearch', 'Skill', 'Task', 'AskUserQuestion']);
const KEY_TOOLS = new Set([
    'Bash', 'PowerShell', 'Write', 'Edit', 'MultiEdit',
    'BinaryTriage', 'CryptoSolve', 'CyberDecode', 'StegoMedia', 'Pcap',
    'ForensicsIndex', 'MobileForensics', 'Disk', 'Memory', 'WebFp',
    'OcrRead', 'Competition', 'WebFetch', 'Browser', 'AdGraph', 'Awpd', 'Awdp',
]);

const STATUS_META = {
    solved: { label: '已解出', rank: 0 },
    candidate: { label: '有候选结果（待确认）', rank: 1 },
    approach: { label: '有思路（未拿到最终 Flag）', rank: 2 },
    working: { label: '解题中', rank: 3 },
    noted: { label: '已有分析记录', rank: 4 },
};

function cleanStr(v, max = 512) {
    if (typeof v !== 'string')
        return '';
    const s = v.replace(/\r\n?|\u2028|\u2029/g, '\n').trim();
    return s.length > max ? s.slice(0, max) : s;
}

function normKey(s) {
    return String(s ?? '')
        .normalize('NFKC')
        .toLowerCase()
        .replace(/[\s\-_·.,:：/\\|()（）\[\]【】《》'"`]+/g, '')
        .trim();
}

export function isMetaTopic(raw) {
    const t = cleanStr(raw, 200);
    if (!t)
        return true;
    const m = TOPIC_PARTS_RE.exec(t);
    const body = (m ? m[3] : t).trim();
    return !body || META_TOPIC_RE.test(body) || NO_TOPIC_RE.test(body);
}

/** 解析 `[Web 200] ez_sql` / `【Pwn·150】heap` / `求解 串线` 为结构化题名元信息 */
export function parseTopicMeta(raw, { stripAction = false } = {}) {
    const s = cleanStr(raw, 200);
    if (!s)
        return { raw: '', category: '', points: null, title: '', normKey: '' };
    const m = TOPIC_PARTS_RE.exec(s);
    let category = m ? m[1].trim() : '';
    const points = m && m[2] ? Number(m[2]) : null;
    let title = (m ? m[3] : s).trim();
    if (stripAction) {
        title = title
            .replace(/^(?:请|尝试|帮我)?(?:(?:续跑|继续|重跑|重试|重启|恢复|重新派发|resume|retry|rerun|continue)\s*[:：]?\s*)+/i, '')
            .replace(/^(?:请|尝试|帮我)?(?:求解|攻克|解决|破解|分析|逆向|排查|解|验证|核验|复核|solve|attack|pwn|crack|analyze|reverse|triage|verify)\s*[:：]?\s*/i, '')
            .replace(/^(?:ctf\s+)?(?:pwn|crypto|reverse|rev|misc|web|forensics?|blockchain|ai|密码学?|逆向|杂项|取证|二进制|链上)\s*[:：\-—/·]?\s*/i, (hit) => {
                if (!category) {
                    const cat = hit.replace(/^ctf\s+/i, '').replace(/[:：\-—/·\s]+$/g, '').trim();
                    if (cat) category = cat;
                }
                return '';
            })
            .replace(/\s*(?:(?:pwn|crypto|reverse|rev|misc|web|forensics?|blockchain|ai|密码学?|逆向|杂项|取证|二进制)\s*)?(?:附件题|静态附件题|动态题|附件|题目|挑战题|题)\s*$/i, '')
            .replace(/^[《「『"']+|[》」』"']+$/g, '')
            .trim();
    }
    if (!title)
        title = s;
    return {
        raw: s,
        category,
        points: Number.isFinite(points) ? points : null,
        title,
        normKey: normKey(title),
    };
}

/** 生成跨平台安全文件名（WP- 前缀天然规避 Windows CON/NUL/COM1 设备名与隐藏点文件） */
export function sanitizeWriteupFilename(title, ext = 'md') {
    const cleanExt = String(ext || 'md').toLowerCase().replace(/[^a-z0-9]/g, '') || 'md';
    const raw = String(title ?? '')
        .normalize('NFC')
        .replace(/[\\/:"*?<>|\u0000-\u001f\u007f]/gu, ' ')
        .replace(/[\s.]+/gu, ' ')
        .trim();
    const stem = Array.from(raw).slice(0, 54).join('').trim() || '未命名题目';
    return `WP-${stem}.${cleanExt}`;
}

/** 根据正文里是否含三反引号自动选更长围栏，防止代码块被内部 ``` 截断 */
function codeFence(content, lang = '') {
    const text = String(content ?? '').replace(/\r\n?/g, '\n').replace(/\n+$/, '');
    let ticks = '```';
    while (text.includes(ticks))
        ticks += '`';
    return `${ticks}${lang}\n${text}\n${ticks}`;
}

function escapeTableCell(value) {
    return String(value ?? '')
        .replace(/\r\n?|\n/g, ' ')
        .replace(/\|/g, '\\|')
        .trim();
}

function langForFile(filePath) {
    const base = String(filePath || '').split(/[\\/]/).pop() || '';
    const idx = base.lastIndexOf('.');
    if (idx < 0)
        return '';
    return SCRIPT_EXT_LANG[base.slice(idx + 1).toLowerCase()] || '';
}

function relPathOf(filePath, cwd) {
    const raw = String(filePath || '').trim();
    if (!raw)
        return '';
    const normRaw = raw.replace(/\\/g, '/');
    const normCwd = String(cwd || '').replace(/\\/g, '/').replace(/\/+$/, '');
    if (normCwd && normRaw.toLowerCase().startsWith(normCwd.toLowerCase() + '/'))
        return normRaw.slice(normCwd.length + 1);
    return normRaw;
}

function extractFlagsInText(text) {
    const raw = String(text ?? '');
    if (!raw || !raw.includes('{'))
        return [];
    const sample = raw.length > 240_000 ? `${raw.slice(0, 120_000)}\n${raw.slice(-120_000)}` : raw;
    const out = [];
    const seen = new Set();
    FLAG_SCAN_RE.lastIndex = 0;
    let m;
    while ((m = FLAG_SCAN_RE.exec(sample)) !== null) {
        const prefix = m[1];
        const full = `${prefix}{${m[2]}}`;
        if (!KNOWN_FLAG_PREFIX_RE.test(prefix))
            continue;
        if (!displayFlagLiteral(full))
            continue;
        if (seen.has(full))
            continue;
        seen.add(full);
        out.push(full);
        if (out.length >= 16)
            break;
    }
    return out;
}

function inferInlineFlagTopic(text, flagVal) {
    const raw = String(text ?? '');
    const idx = raw.indexOf(flagVal);
    if (idx < 0)
        return '';
    const start = raw.lastIndexOf('\n', idx) + 1;
    const end = raw.indexOf('\n', idx);
    const line = raw.slice(start, end < 0 ? raw.length : end).trim();
    if (!line)
        return '';
    if (line.startsWith('|')) {
        const first = line.split('|')[1]?.replace(/[*`~]/g, '').replace(/[（(][^）)]{1,28}[）)]\s*$/, '').trim();
        const parsed = parseTopicMeta(first, { stripAction: true });
        if (parsed.title && !parsed.title.includes(flagVal) && !isMetaTopic(parsed.title) && !/^(?:题|题目|名称|challenge|flag|状态|结果)$/i.test(parsed.title))
            return parsed.title;
    }
    const before = line.slice(0, Math.max(0, line.indexOf(flagVal))).replace(/[*`✅🚩🎯\s]+/g, ' ').trim();
    const mColon = /([^\s|｜:：—-]{2,28})\s*(?:[（(][^）)]{1,24}[）)])?\s*[:：\-—]\s*$/.exec(before);
    if (mColon) {
        const rawCandidate = mColon[1];
        if (/(?:得到|获得|获取|解出|找到|输出|打印|完成|经过|如下|即为|最终结果|最终答案|(?:结果|答案|flag|如下|为|是)$)/i.test(rawCandidate))
            return '';
        const parsed = parseTopicMeta(rawCandidate, { stripAction: true });
        if (parsed.title && parsed.title.length <= 24 && !isMetaTopic(parsed.title) && !/^(?:flag|结果|答案|输出|stdout|verified|confirmed|real|final)$/i.test(parsed.title))
            return parsed.title;
    }
    return '';
}

function buildTopicResolver(sessionData) {
    const map = new Map();
    for (const r of Array.isArray(sessionData?.resultTopics) ? sessionData.resultTopics : []) {
        const k = cleanStr(r?.topic, 200);
        const v = cleanStr(r?.name, 200);
        if (k && v)
            map.set(k, v);
    }
    const comp = sessionData?.competition;
    if (comp?.challenges && typeof comp.challenges === 'object') {
        for (const c of Object.values(comp.challenges)) {
            const name = cleanStr(c?.name, 200);
            if (!name) continue;
            for (const alias of [c?.id, c?.friendlyId, c?.groundId && c?.id ? `${c.groundId}/${c.id}` : '']) {
                const k = alias != null ? String(alias).trim() : '';
                if (k && !map.has(k))
                    map.set(k, name);
            }
        }
    }
    for (const c of Array.isArray(comp?.next) ? comp.next : []) {
        const name = cleanStr(c?.name, 200);
        if (!name) continue;
        for (const alias of [c?.id, c?.friendlyId, c?.groundId && c?.id ? `${c.groundId}/${c.id}` : '']) {
            const k = alias != null ? String(alias).trim() : '';
            if (k && !map.has(k))
                map.set(k, name);
        }
    }
    return (raw) => {
        const s = cleanStr(raw, 200);
        return (s && map.get(s)) || s;
    };
}

/** 扫描子 Agent（Task）内部调用过的 Notes，建立 taskId -> Set<topic> 的强关联边 */
function indexTaskNoteTopics(items, resolveTopic) {
    const byTask = new Map();
    for (const it of items) {
        if (!it || it.kind !== 'tool' || !it.parentId || it.name !== 'Notes')
            continue;
        const ops = Array.isArray(it.input?.ops) ? it.input.ops : [];
        for (const op of ops) {
            const raw = resolveTopic(op?.topic || op?.challengeName || '');
            if (!raw || isMetaTopic(raw))
                continue;
            let set = byTask.get(it.parentId);
            if (!set)
                byTask.set(it.parentId, set = new Set());
            set.add(raw);
        }
    }
    return byTask;
}

function buildCompetitionIndex(comp) {
    const list = [];
    if (comp?.challenges && typeof comp.challenges === 'object' && !Array.isArray(comp.challenges)) {
        for (const c of Object.values(comp.challenges))
            if (c && c.name) list.push(c);
    }
    else if (Array.isArray(comp?.next)) {
        for (const c of comp.next)
            if (c && c.name) list.push(c);
    }
    const byNorm = new Map();
    for (const c of list) {
        const meta = parseTopicMeta(c.name);
        if (meta.normKey && !byNorm.has(meta.normKey))
            byNorm.set(meta.normKey, c);
    }
    return { list, byNorm };
}

function flagRank(st) {
    if (st === 'submitted') return 4;
    if (st === 'verified' || st === 'confirmed') return 3;
    if (st === 'candidate' || st === 'open') return 2;
    if (st === 'live') return 1;
    return 0;
}

/**
 * 发现当前会话中所有可导出 WP 的题目列表（支持多题并解、单题对话、纯 Notes、纯子 Agent、纯实时 Flag 与自由对话兜底）。
 */
export function discoverSessionChallenges(sessionData = {}) {
    const items = Array.isArray(sessionData?.items) ? sessionData.items : [];
    const notesItems = Array.isArray(sessionData?.notes?.items) ? sessionData.notes.items : [];
    const flags = Array.isArray(sessionData?.flags) ? sessionData.flags : [];
    const activeTopics = Array.isArray(sessionData?.activeTopics) ? sessionData.activeTopics : [];
    const resolveTopic = buildTopicResolver(sessionData);
    const compIdx = buildCompetitionIndex(sessionData?.competition);
    const flagCtx = isFlagContext(sessionData, Boolean(sessionData?.ctfWorkflow));
    const taskNoteTopics = indexTaskNoteTopics(items, resolveTopic);

    const entries = [];
    const byNorm = new Map();
    const wrongFlagValues = new Set();

    for (const f of flags) {
        if (f && (f.status === 'wrong' || f.status === 'ruled_out') && f.value)
            wrongFlagValues.add(String(f.value).trim());
    }
    for (const n of notesItems) {
        if (n && !n.arch && (n.kind === 'flag' || n.kind === 'answer') && n.status === 'ruled_out' && n.text)
            wrongFlagValues.add(String(n.text).trim());
    }

    function ensureEntry(rawTopic, sourceTag, { stripAction = false } = {}) {
        const resolved = resolveTopic(rawTopic);
        const meta = parseTopicMeta(resolved, { stripAction });
        if (!meta.title || isMetaTopic(meta.title) || !meta.normKey)
            return null;
        let entry = byNorm.get(meta.normKey);
        if (!entry) {
            const comp = compIdx.byNorm.get(meta.normKey) || null;
            entry = {
                id: meta.raw,
                topic: meta.raw,
                title: meta.title,
                normKey: meta.normKey,
                category: meta.category || cleanStr(comp?.category || '', 40),
                points: meta.points ?? nullableScore(comp?.points),
                aliases: new Set([meta.raw, meta.title]),
                flagsMap: new Map(),
                ruledOutFlags: new Set(),
                goals: [],
                answers: [],
                facts: [],
                hypotheses: [],
                ruledOut: [],
                taskIds: new Set(),
                sources: new Set(),
                active: false,
                order: entries.length,
                comp,
            };
            entries.push(entry);
            byNorm.set(meta.normKey, entry);
        }
        else {
            entry.aliases.add(meta.raw);
            entry.aliases.add(meta.title);
            if (!entry.category && meta.category)
                entry.category = meta.category;
            if (entry.points == null && meta.points != null)
                entry.points = meta.points;
            // 若后来拿到带 `[Cat Pts]` 前缀的更完整题名，升级主 topic 字段
            if (meta.category && !TOPIC_PARTS_RE.test(entry.topic))
                entry.topic = meta.raw;
        }
        if (sourceTag)
            entry.sources.add(sourceTag);
        return entry;
    }

    function addFlag(entry, rawVal, status) {
        const val = displayFlagLiteral(rawVal);
        if (!val)
            return;
        if (status === 'wrong' || status === 'ruled_out') {
            entry.ruledOutFlags.add(val);
            return;
        }
        if (wrongFlagValues.has(val))
            return;
        const prev = entry.flagsMap.get(val);
        if (!prev || flagRank(status) > flagRank(prev.status))
            entry.flagsMap.set(val, { value: val, status });
    }

    // 1) Notes 笔记条目
    const untopicedNotes = [];
    for (const n of notesItems) {
        if (!n || n.arch)
            continue;
        const rawTopic = n.topic || n.challengeName || '';
        const entry = rawTopic ? ensureEntry(rawTopic, 'notes') : null;
        if (!entry) {
            untopicedNotes.push(n);
            continue;
        }
        if (n.kind === 'goal')
            entry.goals.push(n);
        else if (n.kind === 'answer' || n.kind === 'flag') {
            if (n.status === 'ruled_out') {
                entry.ruledOut.push(n);
                const fv = displayFlagLiteral(n.text);
                if (fv) entry.ruledOutFlags.add(fv);
            }
            else {
                const outcome = answerOutcome(n, flagCtx);
                entry.answers.push({ ...n, outcome });
                if (n.kind === 'flag' || displayFlagLiteral(n.text)) {
                    addFlag(entry, n.text, n.status === 'confirmed' ? 'verified' : 'candidate');
                }
                else {
                    for (const fv of extractFlagsInText(n.text))
                        addFlag(entry, fv, n.status === 'confirmed' ? 'verified' : 'candidate');
                }
            }
        }
        else if (n.kind === 'fact') {
            if (n.status === 'ruled_out')
                entry.ruledOut.push(n);
            else
                entry.facts.push(n);
        }
        else if (n.kind === 'hypothesis') {
            if (n.status === 'ruled_out')
                entry.ruledOut.push(n);
            else
                entry.hypotheses.push(n);
        }
    }

    // 2) state.flags（权威状态与题名映射）
    const ownerMap = new Map();
    for (const o of Array.isArray(sessionData?.resultOwners) ? sessionData.resultOwners : []) {
        if (o?.value && o?.topic)
            ownerMap.set(String(o.value).trim(), String(o.topic).trim());
    }
    const untopicedFlags = [];
    for (const f of flags) {
        if (!f || !f.value)
            continue;
        const val = displayFlagLiteral(f.value);
        if (!val)
            continue;
        const rawTopic = f.topic || f.challengeName || ownerMap.get(val) || '';
        const entry = rawTopic ? ensureEntry(rawTopic, 'flags') : null;
        if (!entry) {
            untopicedFlags.push(f);
            continue;
        }
        addFlag(entry, val, f.status || 'candidate');
    }

    // 3) 子 Agent（Task）卡片：优先用子步骤里调用过的 Notes 强关联，其次解析 description/label
    const childCountByTask = new Map();
    for (const it of items) {
        if (it?.kind === 'tool' && it.parentId)
            childCountByTask.set(it.parentId, (childCountByTask.get(it.parentId) || 0) + 1);
    }
    for (const it of items) {
        if (!it || it.kind !== 'tool' || it.name !== 'Task' || !it.id)
            continue;
        const noteTopics = taskNoteTopics.get(it.id);
        let linked = [];
        if (noteTopics && noteTopics.size) {
            for (const t of noteTopics) {
                const e = ensureEntry(t, 'task');
                if (e) linked.push(e);
            }
        }
        if (!linked.length) {
            const desc = cleanStr(it.input?.description || it.label || '', 160);
            const meta = parseTopicMeta(desc, { stripAction: true });
            // 避免把纯通用描述（例如 "读取代码"、"核验结果"）强行当成新题，但已存在同题名或像 CTF 题目的描述都收进来
            const existing = meta.normKey ? byNorm.get(meta.normKey) : null;
            if (existing) {
                linked.push(existing);
            }
            else if (desc && meta.title && meta.title.length <= 48 && !isMetaTopic(meta.title) && (
                TOPIC_PARTS_RE.test(desc) ||
                /^(?:ctf|web|pwn|rev|reverse|crypto|misc|forensics|blockchain|ai|solver|exploit|recon)/i.test(String(it.input?.subagent_type || '')) ||
                extractFlagsInText(it.output || '').length > 0
            )) {
                const e = ensureEntry(desc, 'task', { stripAction: true });
                if (e) linked.push(e);
            }
        }
        for (const e of linked) {
            e.taskIds.add(it.id);
            e.sources.add('task');
            if (it.status === 'running')
                e.active = true;
            for (const fv of extractFlagsInText(it.output || ''))
                addFlag(e, fv, 'live');
        }
    }

    // 4) 正在运行中的子 Agent 登记表
    for (const at of activeTopics) {
        const rawT = cleanStr(at?.topic || '', 160);
        if (!rawT || isMetaTopic(rawT))
            continue;
        const e = ensureEntry(rawT, 'active', { stripAction: true });
        if (e)
            e.active = true;
    }

    // 5) 对话正文里的实时 Flag（若行内自带题名，合并或新建）
    const liveUnmatchedFlags = [];
    for (const it of items) {
        if (!it || it.kind !== 'assistant' || typeof it.text !== 'string' || !it.text.includes('{'))
            continue;
        for (const fv of extractFlagsInText(it.text)) {
            if (wrongFlagValues.has(fv))
                continue;
            const inline = inferInlineFlagTopic(it.text, fv);
            if (inline) {
                const e = ensureEntry(inline, 'chat', { stripAction: true });
                if (e) {
                    addFlag(e, fv, 'live');
                    continue;
                }
            }
            liveUnmatchedFlags.push(fv);
        }
    }

    // 6) 若只有 1 道题，把未标 topic 的笔记与 Flag 自动归入它；若一道都没发现但有会话内容，用会话标题兜底生成单题入口
    if (entries.length === 1) {
        const only = entries[0];
        for (const n of untopicedNotes) {
            if (n.kind === 'goal') only.goals.push(n);
            else if (n.kind === 'answer' || n.kind === 'flag') {
                if (n.status === 'ruled_out') only.ruledOut.push(n);
                else {
                    only.answers.push({ ...n, outcome: answerOutcome(n, flagCtx) });
                    if (n.kind === 'flag' || displayFlagLiteral(n.text))
                        addFlag(only, n.text, n.status === 'confirmed' ? 'verified' : 'candidate');
                }
            }
            else if (n.kind === 'fact') (n.status === 'ruled_out' ? only.ruledOut : only.facts).push(n);
            else if (n.kind === 'hypothesis') (n.status === 'ruled_out' ? only.ruledOut : only.hypotheses).push(n);
        }
        for (const f of untopicedFlags)
            addFlag(only, f.value, f.status || 'candidate');
        for (const fv of liveUnmatchedFlags)
            addFlag(only, fv, 'live');
    }
    else if (entries.length === 0) {
        const hasSubstance = items.some(it => it && (it.kind === 'assistant' || it.kind === 'user' || it.kind === 'tool')) || untopicedNotes.length > 0 || untopicedFlags.length > 0;
        if (hasSubstance) {
            const fallbackTitle = cleanStr(
                untopicedNotes.find(n => n.kind === 'goal')?.text ||
                sessionData?.title ||
                '当前会话题目',
                80,
            ) || '当前会话题目';
            const meta = parseTopicMeta(fallbackTitle, { stripAction: true });
            const entry = {
                id: '__session__',
                topic: fallbackTitle,
                title: meta.title || fallbackTitle,
                normKey: meta.normKey || 'session',
                category: meta.category || '',
                points: meta.points,
                aliases: new Set([fallbackTitle, meta.title || fallbackTitle]),
                flagsMap: new Map(),
                ruledOutFlags: new Set(),
                goals: [],
                answers: [],
                facts: [],
                hypotheses: [],
                ruledOut: [],
                taskIds: new Set(),
                sources: new Set(['session']),
                active: Boolean(sessionData?.running),
                order: 0,
                comp: null,
                isSessionFallback: true,
            };
            for (const n of untopicedNotes) {
                if (n.kind === 'goal') entry.goals.push(n);
                else if (n.kind === 'answer' || n.kind === 'flag') {
                    if (n.status === 'ruled_out') entry.ruledOut.push(n);
                    else {
                        entry.answers.push({ ...n, outcome: answerOutcome(n, flagCtx) });
                        if (n.kind === 'flag' || displayFlagLiteral(n.text))
                            addFlag(entry, n.text, n.status === 'confirmed' ? 'verified' : 'candidate');
                    }
                }
                else if (n.kind === 'fact') (n.status === 'ruled_out' ? entry.ruledOut : entry.facts).push(n);
                else if (n.kind === 'hypothesis') (n.status === 'ruled_out' ? entry.ruledOut : entry.hypotheses).push(n);
            }
            for (const f of untopicedFlags)
                addFlag(entry, f.value, f.status || 'candidate');
            for (const fv of liveUnmatchedFlags)
                addFlag(entry, fv, 'live');
            entries.push(entry);
        }
    }

    // 7) 补齐状态、排序并输出干净 DTO
    const list = entries.map(e => {
        const flagArr = [...e.flagsMap.values()].sort((a, b) => flagRank(b.status) - flagRank(a.status));
        const hasSolvedAns = e.answers.some(a => a.outcome === 'solved');
        const hasCandAns = e.answers.some(a => a.outcome === 'candidate');
        const hasApproachAns = e.answers.some(a => a.outcome === 'approach');
        const hasVerifiedFlag = flagArr.some(f => f.status === 'submitted' || f.status === 'verified');
        const hasAnyFlag = flagArr.length > 0;
        const status = (hasSolvedAns || hasVerifiedFlag) ? 'solved'
            : (hasCandAns || hasAnyFlag) ? 'candidate'
            : e.active ? 'working'
            : hasApproachAns ? 'approach'
            : 'noted';
        const stepCount = [...e.taskIds].reduce((sum, tid) => sum + (childCountByTask.get(tid) || 0), 0);
        return {
            id: e.id,
            topic: e.topic,
            title: e.title,
            normKey: e.normKey,
            category: e.category,
            points: e.points,
            status,
            statusLabel: STATUS_META[status].label,
            flags: flagArr,
            ruledOutFlags: [...e.ruledOutFlags],
            answers: e.answers,
            goals: e.goals,
            facts: e.facts,
            hypotheses: e.hypotheses,
            ruledOut: e.ruledOut,
            taskIds: [...e.taskIds],
            aliases: [...e.aliases].filter(Boolean),
            sources: [...e.sources],
            isSessionFallback: Boolean(e.isSessionFallback),
            competition: e.comp ? {
                id: e.comp.id,
                description: cleanStr(e.comp.description || '', 2000),
                files: Array.isArray(e.comp.files) ? e.comp.files.slice(0, 20) : [],
                url: cleanStr(e.comp.url || '', 300),
            } : null,
            stats: {
                flagCount: flagArr.length,
                evidenceCount: e.facts.length + e.answers.filter(a => a.evidence).length,
                stepCount,
            },
            _order: e.order,
        };
    });

    list.sort((a, b) => (STATUS_META[a.status].rank - STATUS_META[b.status].rank) || (a._order - b._order));
    for (const c of list)
        delete c._order;
    return list;
}

/** 构造题目关键词匹配器，用于在多题会话中精准隔离本题的工具步骤、脚本与对话段落 */
function makeChallengeMatcher(challenge) {
    const terms = new Set();
    for (const raw of [challenge.title, challenge.topic, ...(challenge.aliases || [])]) {
        const t = cleanStr(raw, 120);
        if (t && t.length >= 2)
            terms.add(t.toLowerCase());
        const m = TOPIC_PARTS_RE.exec(t);
        if (m && m[3]?.trim().length >= 2)
            terms.add(m[3].trim().toLowerCase());
    }
    for (const f of challenge.flags || []) {
        if (f?.value)
            terms.add(f.value.toLowerCase());
    }
    const sorted = [...terms].filter(t => t.length >= 2).sort((a, b) => b.length - a.length);
    const normTitle = normKey(challenge.title);
    return {
        terms: sorted,
        matches(text) {
            if (!text || typeof text !== 'string')
                return false;
            const low = text.toLowerCase();
            for (const t of sorted) {
                if (low.includes(t))
                    return true;
            }
            if (normTitle.length >= 3 && normKey(text.slice(0, 3000)).includes(normTitle))
                return true;
            return false;
        },
    };
}

/** 从可能包含多道题的助手 Markdown 回复中，仅切出与本题相关的章节；若本身就是单题回复则保留全文 */
function extractRelevantMarkdownSections(text, matcher, isSingleChallenge) {
    const raw = String(text ?? '').replace(/\r\n?/g, '\n').trim();
    if (!raw)
        return '';
    if (isSingleChallenge)
        return raw;
    const lines = raw.split('\n');
    const headings = [];
    for (let i = 0; i < lines.length; i++) {
        const m = /^(#{1,4})\s+(.+)$/.exec(lines[i]);
        if (m)
            headings.push({ line: i, level: m[1].length, title: m[2].trim() });
    }
    if (headings.length >= 2) {
        const matchedRanges = [];
        for (let h = 0; h < headings.length; h++) {
            const start = headings[h].line;
            let end = lines.length;
            for (let k = h + 1; k < headings.length; k++) {
                if (headings[k].level <= headings[h].level) {
                    end = headings[k].line;
                    break;
                }
            }
            const headMatches = matcher.matches(headings[h].title);
            const slice = lines.slice(start, end).join('\n');
            if (headMatches) {
                matchedRanges.push([start, end]);
            }
            else if (h === headings.length - 1 || !headings.some(x => matcher.matches(x.title))) {
                // 若所有标题都没直接写题名，则检查子章节正文是否命中题名或 Flag
                if (matcher.matches(slice) && !headings.slice(h + 1).some(x => x.line < end && matcher.matches(x.title)))
                    matchedRanges.push([start, end]);
            }
        }
        if (matchedRanges.length) {
            const parts = [];
            let lastEnd = -1;
            for (const [s, e] of matchedRanges) {
                if (s < lastEnd)
                    continue;
                parts.push(lines.slice(s, e).join('\n').trim());
                lastEnd = e;
            }
            const joined = parts.filter(Boolean).join('\n\n');
            if (joined)
                return joined;
        }
    }
    return matcher.matches(raw) ? raw : '';
}

function trimSnippet(text, max = 900) {
    const s = String(text ?? '').replace(/\r\n?/g, '\n').trim();
    if (!s || s.length <= max)
        return s;
    const head = Math.floor(max * 0.65);
    const tail = max - head - 24;
    return `${s.slice(0, head).trimEnd()}\n…（已省略中间 ${s.length - head - tail} 字符）…\n${s.slice(-tail).trimStart()}`;
}

function collectScriptPathsFromText(text) {
    const out = [];
    const s = String(text ?? '');
    if (!s) return out;
    SCRIPT_REF_RE.lastIndex = 0;
    let m;
    while ((m = SCRIPT_REF_RE.exec(s)) !== null) {
        const p = m[1].replace(/^['"`]+|['"`.,;:)]+$/g, '');
        if (!p || p.startsWith('http') || p.includes('..') || /^\/(?:usr|etc|lib|bin|proc|sys|dev)\//i.test(p))
            continue;
        out.push(p);
        if (out.length >= 12)
            break;
    }
    return out;
}

/**
 * 为某一道选定题目采集全量 Writeup 素材（Notes、Flag、子 Agent 轨迹、关键命令、Exploit 脚本源码、对话分析摘录）。
 * @param {object} sessionData  { id, title, cwd, model, items, notes, flags, competition, activeTopics, resultTopics, resultOwners, ctfWorkflow }
 * @param {string|object} selector  题目 id / topic / 题名 / 自定义关键词
 * @param {object} options  { readLocalFile?: (pathStr: string) => string|null, exportedAt?: string }
 */
export function collectChallengeMaterial(sessionData = {}, selector = '', options = {}) {
    const all = discoverSessionChallenges(sessionData);
    const rawSel = typeof selector === 'string' ? selector.trim() : cleanStr(selector?.id || selector?.topic || selector?.title || '', 200);
    const selNorm = normKey(parseTopicMeta(rawSel, { stripAction: true }).title || rawSel);

    let challenge = null;
    if (rawSel) {
        challenge = all.find(c => c.id === rawSel || c.topic === rawSel || c.title === rawSel)
            || all.find(c => c.aliases.some(a => a === rawSel || a.toLowerCase() === rawSel.toLowerCase()))
            || all.find(c => selNorm && (c.normKey === selNorm || c.normKey.includes(selNorm) || selNorm.includes(c.normKey)));
    }
    else if (all.length) {
        challenge = all[0];
    }

    // 允许用户输入自定义题名/关键词，从自由对话里抽取相关段落
    if (!challenge) {
        const parsed = parseTopicMeta(rawSel || sessionData?.title || '未命名题目', { stripAction: true });
        challenge = {
            id: parsed.raw || 'custom',
            topic: parsed.raw || '未命名题目',
            title: parsed.title || '未命名题目',
            normKey: parsed.normKey || 'custom',
            category: parsed.category,
            points: parsed.points,
            status: 'noted',
            statusLabel: STATUS_META.noted.label,
            flags: [],
            ruledOutFlags: [],
            answers: [],
            goals: [],
            facts: [],
            hypotheses: [],
            ruledOut: [],
            taskIds: [],
            aliases: [parsed.raw, parsed.title].filter(Boolean),
            sources: ['custom'],
            isSessionFallback: all.length === 0,
            competition: null,
            stats: { flagCount: 0, evidenceCount: 0, stepCount: 0 },
        };
    }

    const items = Array.isArray(sessionData?.items) ? sessionData.items : [];
    const cwd = cleanStr(sessionData?.cwd || '', 500);
    const isSingle = all.length <= 1 || challenge.isSessionFallback;
    const matcher = makeChallengeMatcher(challenge);
    const taskIdSet = new Set(challenge.taskIds || []);
    const readLocalFile = typeof options.readLocalFile === 'function' ? options.readLocalFile : null;

    // 补充通过关键词匹配的 Task（防止子 Agent 没调 Notes 但标题/prompt 里含题名）
    for (const it of items) {
        if (!it || it.kind !== 'tool' || it.name !== 'Task' || !it.id)
            continue;
        if (taskIdSet.has(it.id))
            continue;
        const text = `${it.label || ''}\n${it.input?.description || ''}\n${it.input?.prompt || ''}`;
        if (isSingle || matcher.matches(text))
            taskIdSet.add(it.id);
    }

    // 1) 采集关键工具步骤与脚本文件
    const steps = [];
    const scriptsMap = new Map();
    const mentionedScriptPaths = new Set();
    const taskSummaries = [];

    function registerScript(filePath, content, source) {
        const rel = relPathOf(filePath, cwd);
        if (!rel)
            return;
        const lang = langForFile(rel);
        const key = rel.toLowerCase();
        const prev = scriptsMap.get(key);
        const cleanContent = typeof content === 'string' && content.trim() ? content.replace(/\r\n?/g, '\n') : '';
        if (!prev) {
            scriptsMap.set(key, { path: filePath, relPath: rel, lang, content: cleanContent, source, truncated: false });
        }
        else if (cleanContent && cleanContent.length > prev.content.length) {
            prev.content = cleanContent;
            prev.source = source;
        }
    }

    for (const n of [...challenge.answers, ...challenge.facts, ...challenge.goals, ...challenge.ruledOut]) {
        for (const p of collectScriptPathsFromText(`${n.text || ''}\n${n.evidence || ''}\n${n.reason || ''}`))
            mentionedScriptPaths.add(p);
    }

    for (const it of items) {
        if (!it || it.kind !== 'tool')
            continue;

        // Task 卡片本身的总结输出非常精炼，直接记入子 Agent 摘要
        if (it.name === 'Task' && taskIdSet.has(it.id)) {
            const out = cleanStr(it.output || '', 6000);
            if (out) {
                taskSummaries.push({
                    agent: cleanStr(it.input?.subagent_type || 'subagent', 60),
                    desc: cleanStr(it.input?.description || it.label || '', 160),
                    text: out,
                });
                for (const p of collectScriptPathsFromText(out))
                    mentionedScriptPaths.add(p);
            }
            continue;
        }

        if (SKIP_TOOLS.has(it.name))
            continue;

        const belongsByTask = Boolean(it.parentId && taskIdSet.has(it.parentId));
        const inputText = [
            it.label || '',
            it.input?.command || '',
            it.input?.file_path || '',
            it.input?.path || '',
            it.input?.url || '',
            it.input?.pattern || '',
        ].join('\n');
        const belongsByMatch = !it.parentId && (isSingle || matcher.matches(inputText) || matcher.matches(String(it.output || '').slice(0, 1600)));

        if (!belongsByTask && !belongsByMatch)
            continue;

        // 收集 Write / Edit 写出的求解脚本或关键代码
        if (it.name === 'Write' || it.name === 'Edit' || it.name === 'MultiEdit') {
            const fp = cleanStr(it.input?.file_path || it.diff?.path || '', 400);
            if (fp) {
                const rawContent = typeof it.input?.content === 'string' && !/…（共 \d+ 字符）$/.test(it.input.content)
                    ? it.input.content
                    : '';
                registerScript(fp, rawContent, it.name);
            }
        }

        if (!KEY_TOOLS.has(it.name) && it.name !== 'Read' && it.name !== 'Grep')
            continue;
        // 过滤纯 Read/Grep 噪音（除非带有明确重要输出或很少步骤）
        if ((it.name === 'Read' || it.name === 'Grep') && steps.length >= 12)
            continue;

        const cmd = cleanStr(it.input?.command || '', 1200);
        if (cmd) {
            for (const p of collectScriptPathsFromText(cmd))
                mentionedScriptPaths.add(p);
        }
        const out = trimSnippet(it.output || '', 650);
        steps.push({
            tool: it.name,
            label: cleanStr(it.label || it.input?.file_path || it.input?.url || cmd.split('\n')[0] || it.name, 220),
            command: cmd,
            output: out,
            status: it.status || 'done',
        });
    }

    // 尝试通过注入的安全回读器补全本地工作区内的脚本源码（兼容 slimItems 裁剪与 shell heredoc 写入的 exp.py）
    for (const p of mentionedScriptPaths) {
        if (!scriptsMap.has(relPathOf(p, cwd).toLowerCase()))
            registerScript(p, '', 'ref');
    }
    if (readLocalFile) {
        for (const sc of scriptsMap.values()) {
            if (!sc.content || sc.content.length < 32) {
                try {
                    const disk = readLocalFile(sc.path) || readLocalFile(sc.relPath);
                    if (typeof disk === 'string' && disk.trim()) {
                        const maxChars = 24_000;
                        sc.truncated = disk.length > maxChars;
                        sc.content = sc.truncated ? `${disk.slice(0, maxChars)}\n# ... (脚本较长，已截断显示，完整文件见 ${sc.relPath})` : disk;
                    }
                }
                catch { }
            }
        }
    }

    const scripts = [...scriptsMap.values()]
        .filter(s => s.content || /\.(?:py|sh|c|cpp|go|js|ts|rs|php|rb|sol)$/i.test(s.relPath))
        .slice(0, 8);

    // 2) 采集相关用户输入（题面/附件）与助手分析摘录
    const userExcerpts = [];
    const assistantExcerpts = [];
    const attachments = new Set(challenge.competition?.files || []);

    for (const it of items) {
        if (!it)
            continue;
        if (it.kind === 'user' && !it.step && !it.parentId) {
            const text = cleanStr(it.text || '', 4000);
            const files = Array.isArray(it.files) ? it.files : [];
            const matchedFiles = files.filter(f => isSingle || matcher.matches(f));
            if (isSingle || matcher.matches(text) || matchedFiles.length) {
                for (const f of (isSingle ? files : matchedFiles))
                    attachments.add(relPathOf(f, cwd));
                if (text && userExcerpts.length < 3)
                    userExcerpts.push(trimSnippet(text, 1200));
            }
        }
        else if (it.kind === 'assistant' && typeof it.text === 'string' && it.text.trim()) {
            const slice = extractRelevantMarkdownSections(it.text, matcher, isSingle);
            if (slice)
                assistantExcerpts.push(trimSnippet(slice, 4500));
        }
    }

    const exportedAt = options.exportedAt || new Date().toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
    return {
        challenge,
        meta: {
            title: challenge.title,
            topic: challenge.topic,
            category: challenge.category,
            points: challenge.points,
            status: challenge.status,
            statusLabel: challenge.statusLabel,
            cwd,
            model: cleanStr(sessionData?.model || '', 120),
            sessionTitle: cleanStr(sessionData?.title || '', 160),
            exportedAt,
            platformUrl: challenge.competition?.url || '',
            description: challenge.competition?.description || '',
            attachments: [...attachments].filter(Boolean).slice(0, 16),
        },
        flags: challenge.flags,
        ruledOutFlags: challenge.ruledOutFlags,
        goals: challenge.goals,
        answers: challenge.answers,
        facts: challenge.facts,
        hypotheses: challenge.hypotheses,
        ruledOut: challenge.ruledOut,
        steps: steps.slice(0, 24),
        scripts,
        taskSummaries: taskSummaries.slice(-4),
        userExcerpts,
        assistantExcerpts: assistantExcerpts.slice(-4),
    };
}

/**
 * 确定性构建比赛可直接提交 / 存档的中文 CTF Writeup Markdown（参考 skills/ctf-writeup/SKILL.md）。
 */
export function buildChallengeWriteupMarkdown(material, options = {}) {
    const includeScripts = options.includeScripts !== false;
    const includeCommands = options.includeCommands !== false;
    const includePitfalls = options.includePitfalls !== false;
    const includeExcerpts = options.includeExcerpts === true;

    const { meta, flags, ruledOutFlags, goals, answers, facts, hypotheses, ruledOut, steps, scripts, taskSummaries, userExcerpts, assistantExcerpts } = material;
    const lines = [];

    lines.push(`# ${meta.title} Writeup`, '');

    // 1. 题目信息表
    const infoRows = [
        ['题目名称', meta.title],
        meta.category ? ['题目类别', meta.category] : null,
        meta.points != null ? ['题目分值', `${meta.points}`] : null,
        ['解题状态', meta.statusLabel],
        flags.length ? ['Flag / 结果', flags.map(f => `\`${f.value}\``).join(' · ')] : (answers.length ? ['当前结论', escapeTableCell(answers[0].text.slice(0, 160))] : null),
        meta.attachments.length ? ['相关附件', meta.attachments.map(a => `\`${a}\``).join('、')] : null,
        meta.platformUrl ? ['题目链接', meta.platformUrl] : null,
        meta.cwd ? ['工作目录', `\`${meta.cwd}\``] : null,
        meta.model ? ['协作模型', `\`${meta.model}\``] : null,
        ['导出时间', meta.exportedAt],
    ].filter(Boolean);

    lines.push('## 1. 题目信息', '');
    lines.push('| 项目 | 内容 |', '| --- | --- |');
    for (const [k, v] of infoRows)
        lines.push(`| ${escapeTableCell(k)} | ${escapeTableCell(v)} |`);
    lines.push('');

    if (meta.status === 'approach' || meta.status === 'working') {
        lines.push(`> **进度说明**：当前记录状态为「${meta.statusLabel}」，以下内容忠实反映截至导出时刻已验证的事实、思路与卡点，不代表已拿到最终 Flag。`, '');
    }

    if (meta.description) {
        lines.push('### 题目描述', '', meta.description, '');
    }
    else if (userExcerpts.length && !goals.length) {
        lines.push('### 题目背景', '', userExcerpts[0], '');
    }

    // 2. 解题思路
    lines.push('## 2. 解题思路', '');
    let hasIdeaBody = false;
    if (goals.length) {
        for (const g of goals)
            lines.push(`- **目标**：${g.text}`);
        hasIdeaBody = true;
    }
    if (answers.length) {
        for (const a of answers) {
            const tag = a.outcome === 'solved' ? '已确认结论' : a.outcome === 'approach' ? '当前思路' : '候选结论';
            lines.push(`- **${tag}**：${a.text}${a.evidence ? `（依据：${a.evidence}）` : ''}`);
        }
        hasIdeaBody = true;
    }
    const confirmedHyp = hypotheses.filter(h => h.status === 'confirmed');
    if (confirmedHyp.length) {
        for (const h of confirmedHyp)
            lines.push(`- **已验证突破口**：${h.text}${h.evidence ? `（${h.evidence}）` : ''}`);
        hasIdeaBody = true;
    }
    if (!hasIdeaBody && taskSummaries.length) {
        lines.push(trimSnippet(taskSummaries[taskSummaries.length - 1].text, 1600));
        hasIdeaBody = true;
    }
    if (!hasIdeaBody && assistantExcerpts.length) {
        lines.push(trimSnippet(assistantExcerpts[assistantExcerpts.length - 1], 1800));
        hasIdeaBody = true;
    }
    if (!hasIdeaBody) {
        lines.push('（当前会话尚未写入结构化思路笔记，可结合下方步骤或点击「AI 精修 WP」自动整理完整思路。）');
    }
    lines.push('');

    // 3. 关键证据与复现步骤
    lines.push('## 3. 关键证据与复现步骤', '');
    let stepIdx = 0;
    if (facts.length) {
        lines.push('### 关键发现（已确认证据）', '');
        for (const f of facts) {
            stepIdx++;
            lines.push(`${stepIdx}. **${f.text}**`);
            if (f.evidence)
                lines.push(`   - 证据：\`${f.evidence.replace(/`/g, "'")}\``);
        }
        lines.push('');
    }
    if (includeCommands && steps.length) {
        lines.push('### 关键操作与命令记录', '');
        const shownSteps = steps.filter(s => s.command || s.output || s.tool === 'Write' || s.tool === 'Edit').slice(0, 14);
        if (shownSteps.length) {
            shownSteps.forEach((s, i) => {
                const statusMark = s.status === 'error' ? '（失败/报错）' : '';
                lines.push(`#### 步骤 ${i + 1}：${s.tool} — ${s.label}${statusMark}`, '');
                if (s.command)
                    lines.push(codeFence(s.command, s.tool === 'PowerShell' ? 'powershell' : 'bash'), '');
                if (s.output)
                    lines.push('关键输出：', '', codeFence(s.output, 'text'), '');
            });
        }
        else {
            lines.push('（暂无额外命令输出记录。）', '');
        }
    }
    else if (!facts.length) {
        lines.push('（暂无记录到具体工具步骤或结构化证据。）', '');
    }

    // 4. Exploit / 求解脚本
    if (includeScripts && scripts.length) {
        lines.push('## 4. Exploit / 求解脚本', '');
        for (const sc of scripts) {
            lines.push(`### \`${sc.relPath}\``, '');
            if (sc.content)
                lines.push(codeFence(sc.content, sc.lang), '');
            else
                lines.push(`> 脚本路径：\`${sc.relPath}\`（本次导出未读取到正文，可在工作目录直接查看）`, '');
        }
    }

    // 5. 最终结果 / Flag
    const secNumFlag = (includeScripts && scripts.length) ? 5 : 4;
    lines.push(`## ${secNumFlag}. 最终结果 / Flag`, '');
    if (flags.length) {
        for (const f of flags) {
            const stText = f.status === 'submitted' ? '已提交' : f.status === 'verified' ? '本地已确认（非平台回执）' : f.status === 'live' ? '对话实时捕获' : '待验证（非平台回执）';
            lines.push(codeFence(f.value, 'text'), '', `- 状态：${stText}`, '');
        }
    }
    else if (answers.length) {
        for (const a of answers) {
            lines.push(codeFence(a.text, 'text'), '');
        }
    }
    else {
        lines.push('（暂未获取到最终 Flag / 答案。）', '');
    }

    // 6. 可选：独立复核结论（来自 .janus-graph/findings 与 capabilities）
    const openHyp = hypotheses.filter(h => h.status === 'open');
    let nextSec = secNumFlag + 1;
    const graphFindings = Array.isArray(material?.graphFindings) ? material.graphFindings : [];
    const graphCapabilities = Array.isArray(material?.graphCapabilities) ? material.graphCapabilities : [];
    if (graphFindings.length || graphCapabilities.length) {
        const stMap = {
            verified: '已独立验证',
            draft: '待独立复核',
            needs_evidence: '需补证/重核',
            not_reproduced: '未复现',
            invalidated: '已失效',
        };
        lines.push(`## ${nextSec}. 推理图独立复核与能力证据`, '');
        nextSec++;
        if (graphFindings.length) {
            lines.push('| ID | 严重度 | 状态 | 标题 | 基线 / 证明 / 负对照三元组 |', '| --- | --- | --- | --- | --- |');
            for (const d of graphFindings) {
                const v = d.verification || {};
                const triad = [v.baselineFactId || '—', v.proofFactId || '—', v.negativeControlFactId || '—'].join(' / ');
                const titleClean = String(d.title || '').replace(/\|/g, '/').replace(/\r?\n/g, ' ');
                lines.push(`| \`${d.id}\` | ${String(d.severity || 'medium').toUpperCase()} | ${stMap[d.status] || d.status} | ${titleClean} | \`${triad}\` |`);
            }
            lines.push('');
        }
        if (graphCapabilities.length) {
            lines.push('### 关联能力演进', '');
            for (const c of graphCapabilities) {
                lines.push(`- \`${c.id}@v${c.version || 1}\` **${c.name}**（${c.kind || 'auth'}${c.principal ? ` · 主体: ${c.principal}` : ''} · 状态: ${c.status || 'active'}${c.factId ? ` · 依据: ${c.factId}` : ''}）`);
            }
            lines.push('');
        }
    }

    // 7. 踩坑与已排除方向
    if (includePitfalls && (ruledOut.length || ruledOutFlags.length || openHyp.length)) {
        lines.push(`## ${nextSec}. 踩坑与排查记录`, '');
        nextSec++;
        if (ruledOut.length) {
            lines.push('### 已排除方向', '');
            for (const r of ruledOut)
                lines.push(`- ~~${r.text}~~${r.reason ? ` — 原因：${r.reason}` : ''}${r.evidence ? `（${r.evidence}）` : ''}`);
            lines.push('');
        }
        if (ruledOutFlags.length) {
            lines.push('### 已排除的错误候选', '');
            for (const rf of ruledOutFlags)
                lines.push(`- \`${rf}\``);
            lines.push('');
        }
        if (openHyp.length) {
            lines.push('### 仍待验证的假设 / 后续方向', '');
            for (const h of openHyp)
                lines.push(`- [ ] ${h.text}`);
            lines.push('');
        }
    }

    // 7. 详细分析过程摘录（可选）
    if (includeExcerpts && (taskSummaries.length || assistantExcerpts.length)) {
        lines.push(`## ${nextSec}. 对话与子 Agent 分析摘录`, '');
        for (const ts of taskSummaries) {
            lines.push(`### 子 Agent（${ts.agent}）· ${ts.desc}`, '', ts.text, '');
        }
        for (let i = 0; i < assistantExcerpts.length; i++) {
            lines.push(`### 助手分析片段 ${i + 1}`, '', assistantExcerpts[i], '');
        }
    }

    lines.push('---', '', '> 本 Writeup 由 JANUS Desktop 一键导出，内容严格基于当前会话真实记录生成。', '');
    return lines.join('\n').replace(/\n{3,}/g, '\n\n');
}

/** 为可选的「AI 精修 WP」构造严谨的系统提示词与素材上下文（禁止编造 Flag / 命令 / 偏移） */
export function buildAiWriteupPrompt(material, draftMarkdown) {
    const system = `你是一名资深 CTF 选手与安全技术文档作者。请根据提供的真实解题素材，整理一份清晰、简洁、可直接提交或存档的中文 CTF Writeup（Markdown 格式）。

严格要求：
1. **结构清晰**（参考标准 CTF Writeup）：
   - \`# <题名> Writeup\`
   - \`## 题目信息\`（名称、类别、分值、解题状态、附件/目标、Flag）
   - \`## 解题思路\`（2-4 句话点明核心漏洞/突破口与整体解法）
   - \`## 关键复现步骤\`（按序号写清每步目的、真实命令/工具与最短关键输出片段）
   - \`## Exploit / 求解脚本\`（若素材中提供了完整脚本，原样保留完整可运行代码，不要擅自省略或改坏逻辑）
   - \`## Flag / 最终结果\`（原样代码块展示）
   - \`## 踩坑与总结\`（若有已排除方向或未解卡点，简要归纳）
2. **严禁编造**：不得虚构素材中没有出现的地址、函数偏移、密钥、命令、输出或 Flag。
3. **Flag 零篡改铁律**：素材中出现的真实 Flag 必须逐字符原样保留，不得改写任何字母、数字、符号或前缀。
4. **诚实标注进度**：如果题目状态是「有思路（未拿到最终 Flag）」或「解题中」，必须如实写明已验证进展与当前卡点，绝不可假装已解出。
5. 直接输出最终 Markdown 正文，不要在最外层包裹 \`\`\`markdown 围栏，不要加寒暄语。`;

    const extraExcerpts = [
        ...material.taskSummaries.map(t => `### 子 Agent (${t.agent}): ${t.desc}\n${t.text}`),
        ...material.assistantExcerpts.map((t, i) => `### 对话分析 ${i + 1}\n${t}`),
    ].join('\n\n').slice(0, 14_000);

    const user = [
        `请将以下关于题目「${material.meta.title}」的真实解题草稿与对话分析素材精修为一份规范、可复现的中文 Writeup：`,
        '',
        '=== 结构化草稿 ===',
        String(draftMarkdown || '').slice(0, 18_000),
        extraExcerpts ? `\n=== 补充对话与子 Agent 分析原文 ===\n${extraExcerpts}` : '',
    ].join('\n');

    return { system, user };
}

/** 2.6.68：批量导出多题 Writeup 时生成赛题总览目录（README.md） */
export function buildBatchWriteupIndexMarkdown(items = [], { sessionTitle = '', exportedAt = new Date().toISOString() } = {}) {
    const esc = s => String(s ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
    const rows = Array.isArray(items) ? items : [];
    const solvedCount = rows.filter(x => x.status === 'solved').length;
    const lines = [
        `# ${sessionTitle ? `${sessionTitle} · ` : ''}Writeup 合集`,
        '',
        `- 导出时间：${exportedAt.slice(0, 19).replace('T', ' ')} UTC`,
        `- 收录题目：${rows.length} 题（已解 ${solvedCount} 题）`,
        '',
        '| 题目 | 类别 | 分值 | 状态 | Flag / 结果 | 文件 |',
        '| --- | --- | --- | --- | --- | --- |',
    ];
    for (const item of rows) {
        const title = esc(item.title || '未命名题目');
        const cat = esc(item.category || '—');
        const pts = item.points != null ? String(item.points) : '—';
        const st = esc(item.statusLabel || item.status || '—');
        const flag = item.flag ? `\`${esc(item.flag).replace(/`/g, '')}\`` : '—';
        const file = item.fileName ? `[${esc(item.fileName)}](./${encodeURIComponent(item.fileName)})` : '—';
        lines.push(`| ${title} | ${cat} | ${pts} | ${st} | ${flag} | ${file} |`);
    }
    lines.push('', '---', '', '> 本合集由 JANUS Desktop 批量一键导出，每题 Writeup 均隔离自对应题目的真实解题记录。', '');
    return lines.join('\n');
}
