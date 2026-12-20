// 0.99：领域工具按需加载。
// 以前不管什么会话，每次请求都带上全部取证 / CTF 工具的完整定义（Case、Pcap、Disk、Memory、ForensicsIndex、
// MobileForensics、Evidence、AwdpPatch、Competition … 再加内置 forensics MCP 的 14 个工具），约 4 万字符、
// 占工具定义的一半——写代码、日常聊天时全是白占上下文，还让弱模型在一堆不相关的工具里挑。
// 现在：只有当这条会话确实是取证 / 攻防 / 应急的活（选了对应领域、话里出现检材 / CTF 信号、或已经用过这些工具）
// 才把它们放进请求；否则只在 ToolSearch 的清单里列名字，模型要用时一次加载（直接按名字调用也照样能跑）。
// 子 Agent 不受影响（它们的工具集本来就按任务挑好了）。
import { scanWindow } from './workflow-router.js';

// 桌面与 CLI 都以 messages 数组交接历史。弱引用随该段历史释放，
// 不往消息正文、模型请求或会话索引里插入任何标记。
const inferredDomainLocks = new WeakMap();
export function validInferredDomain(value) {
    return value === 'forensics' || value === 'ir' || value === 'security';
}
export function inferredDomainLock(messages) {
    return inferredDomainLocks.get(messages);
}
export function bindInferredDomain(messages, value, restored = false) {
    if (Array.isArray(messages) && validInferredDomain(value))
        inferredDomainLocks.set(messages, { value, restored });
}
export function carryInferredDomain(previous, next) {
    const lock = inferredDomainLock(previous);
    if (lock)
        inferredDomainLocks.set(next, lock);
    return next;
}

/**
 * 全链哨兵安全交付工具。它们比一般的领域工具更窄：只有渗透 / 应急 / 取证这类「交付」才用得上，
 * 纯 CTF 比赛用不着。所以普通会话里连名字都不列（请求逐字节不变），领域会话里先只列名字，成了交付才带完整定义。
 */
export const SENTINEL_TOOL_NAMES = new Set(['SentinelVulnReport', 'SentinelTrafficQuery', 'SentinelReplay', 'SentinelBizModel']);
/** 只在取证 / 攻防 / 应急场景用得上的内置工具 */
export const DOMAIN_TOOL_NAMES = new Set([
    'Case', 'Pcap', 'Memory', 'Disk', 'ForensicsIndex', 'MobileForensics', 'Evidence',
    'WslAnalyzeFile', 'WslDiscoverTools', 'WslEnvironment', 'WslPath', 'MutekiBridge', 'AwdpPatch', 'Competition', 'PortableCheck', 'CrsLedger', 'AdGraph', 'BinaryTriage', 'CyberDecode', 'WebFingerprint', 'CryptoSolve', 'StegoMedia',
    // 2.6.25：痕迹台账只用于授权 AWD / 渗透作业——写代码、日常会话里每次请求白带 ~730 token（本机模型约占工具定义的 1/10）
    'Trace',
    // 全链哨兵安全交付工具（漏洞中枢 / 流量检索 / 授权重放 / 业务建模）：是领域工具，但还要再过一层 sentinel 门（见 wantsSentinelTools）
    ...SENTINEL_TOOL_NAMES,
]);
/** 结果来自目标 / 抓包记录的工具：输出按不可信外部内容处理（agent.js 里做注入检测） */
export const SENTINEL_UNTRUSTED_TOOLS = new Set(['SentinelTrafficQuery', 'SentinelReplay']);
export function isSentinelTool(name) {
    return SENTINEL_TOOL_NAMES.has(String(name ?? ''));
}
/** 内置取证 MCP 服务器的工具前缀 */
const DOMAIN_MCP_PREFIX = 'mcp__forensics__';

export function isDomainTool(name) {
    const n = String(name ?? '');
    return DOMAIN_TOOL_NAMES.has(n) || n.startsWith(DOMAIN_MCP_PREFIX);
}

/**
 * 会话里出现取证 / CTF / 应急信号。刻意写得具体一点：「内存」「镜像」「漏洞」「flag」单独出现在编程里也很常见
 * （内存泄漏、Docker 镜像、修漏洞、feature flag），所以要求组合词或检材扩展名。
 * 全部是不回溯的简单分支，再配合 scanWindow 只看开头 + 结尾，长文本也是线性时间。
 */
export const DOMAIN_SIGNAL = new RegExp([
    // 中文场景词
    '取证', '检材', '勘验', '证据链', '案件', '涉案', '比武', '美亚杯', '盘古石', '长安杯',
    '内存镜像', '内存转储', '内存分析', '磁盘镜像', '硬盘镜像', '镜像文件', '流量包', '流量分析', '抓包', '数据包分析',
    '手机取证', '手机备份', '夺旗', '靶机', '靶场', '赛题', '比赛平台', '刷题', '做题', '解题', '渗透', '提权', '漏洞利用', '反弹shell', '反弹 shell',
    '应急响应', '入侵', '溯源', '失陷', '木马', '勒索', '挖矿', '后门', '隐写', '逆向', '脱壳', '密码学', '频谱', '伪加密', '二维码',
    // 英文 / 工具名
    '\\bctf\\b', 'flag\\{', '\\bawdp?\\b', '\\bpwn\\b', 'forensic', '\\bdfir\\b', 'volatility', 'wireshark', 'tshark',
    'sleuthkit', 'autopsy', 'pcap', 'memdump', 'webshell', 'malware', 'incident response', 'dasctf', 'ctfd', 'gzctf', 'writeup',
    // 检材 / 样本扩展名
    '\\.(?:pcapng|pcap|cap|vmem|mem|lime|dmp|raw|e01|ex01|dd|img|vmdk|vhdx|vhd|qcow2|evtx|apk|ipa|aff4|elf|pem|pub|der|enc|flag)\\b',
].join('|'), 'i');

/** 取证 / CTF / 应急专用技能：按名字认，认不出的（用户自己加的）再看描述开头有没有领域信号 */
const DOMAIN_SKILL_NAME = /^(?:ctf(?:-|$)|awdp?(?:-|$)|awd-|dfir|forensics$|disk-forensics|memory-forensics|mobile-forensics|server-forensics|traffic-analysis|data-crypto-forensics|apk-malware|binary-pwn|web-pentest|ir-|incident-response|sigma-yara|agentic-security-audit)/i;
export function isDomainSkill(skill) {
    const name = String(skill?.name ?? '');
    return DOMAIN_SKILL_NAME.test(name) || DOMAIN_SIGNAL.test(String(skill?.description ?? '').slice(0, 400));
}

function isInternalNotificationText(text) {
    const trimmed = String(text ?? '').trimStart();
    return trimmed.startsWith('<task-notification>') || trimmed.startsWith('<system-reminder>');
}

function userTexts(messages) {
    const out = [];
    for (const m of messages ?? []) {
        if (m?.role !== 'user')
            continue;
        if (m.kind && m.kind !== 'normal')
            continue;
        if (typeof m.content === 'string') {
            if (!isInternalNotificationText(m.content))
                out.push(m.content);
        }
        else if (Array.isArray(m.content)) {
            for (const b of m.content)
                if (b?.type === 'text' && typeof b.text === 'string' && !isInternalNotificationText(b.text))
                    out.push(b.text);
        }
    }
    return out;
}

/** 历史里调用过的领域工具（这些要一直带着，续聊时直接可用） */
// —— 2.6.35：自动模式下认出具体是哪个领域 ——
// 真实审计台账：auto 10364 条 / security 843 条——用户绝大多数攻防/CTF 工作跑在「自动」模式，而攻防/取证/应急方法论
// （work-modes.js workDomainGuide）以前只在显式选了领域时才进系统提示。领域工具和 CTF 规则早已按信号在自动模式加载，
// 缺的只是方法论。这里按分层优先级判断，判不清（没有信号 / 只有流量包这类两边都用的词）就返回 null，保持自动。
// 全部是不回溯的简单分支，只看每条消息开头 + 结尾（scanWindow），线性时间。
const CTF_STRONG = /\bctf\b|flag\{|\bctfd\b|\bgzctf\b|\bdasctf\b|\bbuuctf\b|\bnssctf\b|\bxctf\b|\bctf2\b|\bawdp?\b|夺旗|攻防赛|比赛平台|解题榜|冲进前十/i;
const FORENSICS_SIG = /取证|检材|勘验|证据链|证据保全|涉案|案件|美亚杯|盘古石|长安杯|取证比武|内存镜像|内存转储|磁盘镜像|硬盘镜像|镜像文件|手机备份|\bforensic|\bvolatility\b|\bautopsy\b|\bsleuthkit\b|\bmemdump\b|\.(?:vmem|lime|e01|ex01|vmdk|vhdx?|qcow2|aff4)\b/i;
const IR_SIG = /应急响应|应急处置|应急排查|入侵排查|排查入侵|被入侵|失陷|溯源分析|攻击溯源|勒索病毒|被勒索|挖矿病毒|挖矿木马|木马查杀|查杀木马|后门排查|排查后门|\bincident response\b|\.evtx\b/i;
const SECURITY_SIG = /渗透|靶机|靶场|赛题|刷题|做题|解题|提权|漏洞利用|漏洞挖掘|反弹 ?shell|webshell|逆向|脱壳|密码学|隐写|\bpwn\b|writeup|\bsqli\b|sql ?注入|\bxss\b|\bssrf\b|\brce\b|代码审计|红队|授权测试/i;
const FORENSICS_TOOLS = new Set(['Memory', 'Disk', 'ForensicsIndex', 'MobileForensics', 'Evidence', 'Case']);
const SECURITY_TOOLS = new Set(['Competition', 'AwdpPatch', 'WebFingerprint', 'CrsLedger', 'AdGraph', 'Trace']);
/** 'security' | 'forensics' | 'ir' | null。顺序：CTF 比赛 → 取证 → 应急 → 一般攻防；文字判不出再看用过的领域工具。 */
export function inferWorkDomain(messages) {
    const texts = userTexts(messages).map(scanWindow);
    const any = re => texts.some(t => re.test(t));
    if (any(CTF_STRONG)) return 'security';
    if (any(FORENSICS_SIG)) return 'forensics';
    if (any(IR_SIG)) return 'ir';
    if (any(SECURITY_SIG)) return 'security';
    const used = usedDomainTools(messages);
    const f = [...used].some(n => FORENSICS_TOOLS.has(n)), s = [...used].some(n => SECURITY_TOOLS.has(n));
    if (f !== s) return f ? 'forensics' : 'security';
    return null;
}

export function usedDomainTools(messages) {
    const used = new Set();
    for (const m of messages ?? []) {
        if (m?.role !== 'assistant' || !Array.isArray(m.content))
            continue;
        for (const b of m.content)
            if (b?.type === 'tool_use' && isDomainTool(b.name))
                used.add(b.name);
    }
    return used;
}

/**
 * 这条会话要不要整组带上领域工具。
 * domain：normalizeWorkDomain 之后的 auto / coding / security / forensics / ir；mode：work / chat。
 */
export function wantsDomainTools({ domain = 'auto', mode = 'work', messages = [] } = {}) {
    if (mode !== 'chat' && (domain === 'security' || domain === 'forensics' || domain === 'ir'))
        return true;
    if (usedDomainTools(messages).size)
        return true;
    return userTexts(messages).some(t => DOMAIN_SIGNAL.test(scanWindow(t)));
}

// ───────────────────────── 全链哨兵安全交付门（2.6.x 融合） ─────────────────────────
// 领域会话里再分一层：是不是渗透 / 应急 / 取证这类「交付」，而不是纯 CTF 比赛。调用方先问过 wantsDomainTools（领域工具已激活），
// 所以普通编程 / 日常会话永远走不到这里，请求逐字节不变。满足任一条即为交付：
//   ① 顶栏明确选了攻防 / 应急 / 取证，且不在 CTF 比赛中；② 话里出现交付信号（漏洞中枢 / 一键复现 / 业务建模 …）；
//   ③ 自动模式按内容认出是攻防（且不是 CTF）；④ 历史里用过这些工具。
const SENTINEL_EXPLICIT = /漏洞中枢|全链哨兵|SentinelVulnReport|SentinelTrafficQuery|SentinelReplay|SentinelBizModel/i;
const SENTINEL_SIGNAL = /漏洞中枢|漏洞上报|上报漏洞|一键复现|复现脚本|全链哨兵|流量重放|重放(?:请求|这份|这条|抓包)|(?:接口|业务)建模|SentinelVulnReport|SentinelTrafficQuery|SentinelReplay|SentinelBizModel|渗透测试(?:报告|交付)|安全(?:交付|测试报告)/i;
/** 会话是不是 CTF 比赛：比赛平台在进行，或话里有明确的 CTF 信号 */
export function isCtfSession(messages, { competition = false } = {}) {
    return competition || userTexts(messages).some(t => CTF_STRONG.test(scanWindow(t)));
}
export function usedSentinelTools(messages) {
    const used = new Set();
    for (const m of messages ?? []) {
        if (m?.role !== 'assistant' || !Array.isArray(m.content))
            continue;
        for (const b of m.content)
            if (b?.type === 'tool_use' && isSentinelTool(b.name))
                used.add(b.name);
    }
    return used;
}
/**
 * 2.10.0：攻防极速夺旗判定（Flag-First）。
 * 当会话处于 security 领域（显式选定、CTF 比赛/信号或自动推断为攻防）且未开启全链哨兵交付时，
 * 启用精简提示词并跳过多余的核验/连通性探测/收口催促，专注于最快拿到真实 Flag。
 * 不影响 coding / forensics / ir / chat 模式。
 */
export function isFlagFirstSecurity({ domain = 'auto', messages = [], competition = false, sentinelOn = false } = {}) {
    if (sentinelOn)
        return false;
    if (domain === 'coding' || domain === 'forensics' || domain === 'ir')
        return false;
    if (domain === 'security')
        return true;
    if (isCtfSession(messages, { competition }))
        return true;
    return inferWorkDomain(messages) === 'security';
}
/** domain：normalizeWorkDomain 之后的值；competition：CTF 比赛平台是否在进行 */
export function wantsSentinelTools({ domain = 'auto', messages = [], competition = false } = {}) {
    if (usedSentinelTools(messages).size)
        return true;
    if (userTexts(messages).some(t => SENTINEL_EXPLICIT.test(scanWindow(t))))
        return true;
    if (isCtfSession(messages, { competition }))
        return false;
    if (userTexts(messages).some(t => SENTINEL_SIGNAL.test(scanWindow(t))))
        return true;
    // 2.10.0：攻防模块默认走极速夺旗（Flag-First），不再自动拉起全链哨兵交付/建模/漏洞中枢；
    // 仅在显式出现交付信号、已用过哨兵工具，或应急/取证领域时自动启用。
    if (domain !== 'auto' && ['ir', 'forensics'].includes(domain))
        return true;
    return false;
}
