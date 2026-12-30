// 2.35.0–2.36.0：输入框智能文本/粘贴即诊（0ms 本地零 LLM）
// 私钥/API Key 外泄预警与一键脱敏 + JWT/Base64/Hex/Shellcode + nc/SSH/Curl/HTTP/Hash/CVE/路径快捷芯片（绝不自动发送）
import { h } from './dom.js';
import { decodeJwt, magicPeel, parseHexBytes } from './codec-lab.js';

const SECRET_RULES = [
    [/-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z0-9 ]+ )?PRIVATE KEY-----|$)/g, '<REDACTED_PRIVATE_KEY>', 'PEM 私钥'],
    [/\bsk-(?:ant|proj|live|test)-[A-Za-z0-9_-]{16,}\b/g, '<REDACTED_API_KEY>', 'API Key'],
    [/\bsk-[A-Za-z0-9]{24,}\b/g, '<REDACTED_API_KEY>', 'API Key'],
    [/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g, '<REDACTED_GH_TOKEN>', 'GitHub Token'],
    [/\bgithub_pat_[A-Za-z0-9_]{24,}\b/g, '<REDACTED_GH_PAT>', 'GitHub PAT'],
    [/\bAKIA[0-9A-Z]{16}\b/g, '<REDACTED_AWS_KEY>', 'AWS Access Key'],
];

/** 对草稿文本中的疑似私钥与云端凭据执行本地就地脱敏替换（纯函数，绝不外发） */
export function redactInputSecrets(rawText) {
    let text = String(rawText ?? '');
    const matchedLabels = [];
    for (const [re, placeholder, label] of SECRET_RULES) {
        re.lastIndex = 0;
        if (re.test(text)) {
            matchedLabels.push(label);
            re.lastIndex = 0;
            text = text.replace(re, placeholder);
        }
    }
    return {
        redacted: text,
        changed: matchedLabels.length > 0,
        labels: [...new Set(matchedLabels)],
    };
}

function convertPathLite(raw) {
    const s = raw.trim().replace(/^['"]|['"]$/g, '');
    const mWin = /^([A-Za-z]):[\\/](.+)$/.exec(s);
    if (mWin)
        return { kind: 'win->wsl', converted: `/mnt/${mWin[1].toLowerCase()}/${mWin[2].replace(/\\/g, '/')}` };
    const mMnt = /^\/mnt\/([a-zA-Z])\/(.+)$/.exec(s);
    if (mMnt)
        return { kind: 'wsl->win', converted: `${mMnt[1].toUpperCase()}:\\${mMnt[2].replace(/\//g, '\\')}` };
    return null;
}

/**
 * 纯函数确定性文本特征识别（无 DOM、无网络、无 LLM）。
 * 优先拦截私钥/密钥误贴并提供一键脱敏；对短中长度非斜杠输入提供高置信度快捷芯片。
 */
export function detectInputArtifact(rawText) {
    const raw = String(rawText ?? '').trim();
    if (raw.length < 6 || raw.length > 4000 || raw.startsWith('/'))
        return null;

    // 0. 最高优先级安全护栏：检测疑似私钥 / 云端 API 凭据（防止发给外部模型）
    const secretCheck = redactInputSecrets(raw);
    if (secretCheck.changed) {
        return {
            kind: 'pem-secret',
            tone: 'warn',
            badge: `⚠ 疑似敏感凭据 · ${secretCheck.labels.join(' / ')}`,
            preview: '发往外部模型前建议就地脱敏',
            actions: [
                { id: 'redact', label: '一键就地脱敏替换', mode: 'replace', value: secretCheck.redacted },
            ],
        };
    }

    // 1. Curl / 原始 HTTP 请求（允许较长粘贴，最多 4000 字符）
    if (/^\s*curl\s+/i.test(raw) && /https?:\/\//i.test(raw)) {
        return {
            kind: 'http-raw',
            badge: 'cURL 请求片段',
            preview: raw.replace(/\s+/g, ' ').slice(0, 68),
            actions: [
                { id: 'audit-http', label: 'Web 漏洞与鉴权审计', mode: 'append', value: '请分析上面 cURL 请求的鉴权、头字段、参数与潜在注入/越权/SSRF 攻击面，并给出可复现的验证思路。' },
                { id: 'to-py', label: '转 Python requests 脚本', mode: 'append', value: '请将上面的 cURL 请求转换为结构清晰、可直接运行的 Python requests 复现脚本（保留关键 Header 与参数）。' },
            ],
        };
    }
    if (/^(?:GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS)\s+\/\S*\s+HTTP\/[12](?:\.\d)?\r?\n/i.test(raw)) {
        const firstLine = raw.split(/\r?\n/, 1)[0];
        return {
            kind: 'http-raw',
            badge: '原始 HTTP 报文',
            preview: firstLine.slice(0, 68),
            actions: [
                { id: 'audit-raw', label: '审计该 HTTP 请求', mode: 'append', value: '请分析上面原始 HTTP 报文的路由、鉴权、参数及潜在 Web 漏洞面，并在授权范围内给出验证方案。' },
                { id: 'to-py-raw', label: '转 Python 复现脚本', mode: 'append', value: '请把上面的原始 HTTP 请求转成可运行的 Python requests 复现脚本。' },
            ],
        };
    }

    if (raw.length > 1200)
        return null;

    // 2. JWT（本地解码预览 Header/Payload 核心字段）
    const jwt = decodeJwt(raw);
    if (jwt) {
        const who = jwt.payload.sub || jwt.payload.user || jwt.payload.username || jwt.payload.role || '';
        const expTag = jwt.expired === true ? ' · 已过期' : jwt.expired === false ? ' · 有效' : '';
        const preview = `JWT (${jwt.alg}${who ? ` · ${String(who).slice(0, 24)}` : ''}${expTag})`;
        return {
            kind: 'jwt',
            badge: preview,
            preview: jwt.warnings[0] || '',
            actions: [
                { id: 'codec', label: '在 /codec 完整查看', mode: 'codec', value: jwt.token },
                { id: 'audit', label: 'JWT 验签绕过与密钥核查', mode: 'append', value: '请分析上面的 JWT 结构、算法与潜在攻击面（alg=none、RS256→HS256 混淆、kid 注入或弱密钥爆破）并给出可复现的验证步骤。' },
            ],
        };
    }

    // 3. 常见哈希
    const hashMatches = [
        [/^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/, 'bcrypt (mode 3200)', 3200],
        [/^\$6\$[./A-Za-z0-9$]+$/, 'SHA-512 crypt (mode 1800)', 1800],
        [/^\$1\$[./A-Za-z0-9$]+$/, 'MD5 crypt (mode 500)', 500],
        [/^[0-9a-f]{32}$/i, 'MD5 / NTLM (32 hex)', 0],
        [/^[0-9a-f]{40}$/i, 'SHA-1 (40 hex)', 100],
        [/^[0-9a-f]{64}$/i, 'SHA-256 (64 hex)', 1400],
    ];
    for (const [re, label, mode] of hashMatches) {
        if (re.test(raw)) {
            return {
                kind: 'hash',
                badge: `哈希 · ${label}`,
                preview: '',
                actions: [
                    { id: 'crack', label: 'WSL hashcat / john 破解', mode: 'append', value: `这是一个 ${label} 哈希，请结合本机 GPU hashcat（-m ${mode}）或 WSL john 使用常见字典与规则快速尝试恢复明文。` },
                    { id: 'codec', label: '打开 /codec', mode: 'codec', value: raw },
                ],
            };
        }
    }

    // 4. 纯编码串（Base64 / Base58 / ASCII85 / Hex / URL / Morse / Base32 / Binary）—— 0ms 本地试解
    if (!/\n/.test(raw) && !/^https?:\/\//i.test(raw)) {
        const peel = magicPeel(raw, 6);
        if (peel.steps.length && peel.final && peel.final !== raw) {
            const shortOut = peel.final.replace(/\s+/g, ' ').slice(0, 72);
            return {
                kind: 'encoded',
                badge: peel.hasFlag ? `已秒解 Flag (${peel.steps.length}层)` : `秒解 ${peel.steps[0].codec} (${peel.steps.length}层)`,
                preview: shortOut + (peel.final.length > 72 ? '…' : ''),
                decoded: peel.final,
                actions: [
                    { id: 'copy', label: '复制明文', mode: 'copy', value: peel.final },
                    { id: 'codec', label: '在 /codec 查看各层', mode: 'codec', value: raw },
                ],
            };
        }
    }

    // 5. 原始十六进制字节流 / Shellcode（如 \x48\x31\xc0... 或 48 31 c0 50 ...）
    if (!/\n/.test(raw) && (/^(?:\\x[0-9a-f]{2}){6,}$/i.test(raw) || /^(?:[0-9a-f]{2}[\s:,-]+){7,}[0-9a-f]{2}$/i.test(raw))) {
        const bytes = parseHexBytes(raw);
        if (bytes && bytes.length >= 6) {
            return {
                kind: 'hex-bytes',
                badge: `十六进制字节流 · ${bytes.length} B`,
                preview: '疑似机器码 / 密文字节',
                actions: [
                    { id: 'disasm', label: 'WSL capstone / objdump 反汇编', mode: 'append', value: '请将上面的字节流在 WSL 中使用 Python capstone 或 objdump 按 x86-64 / x86 / ARM 架构反汇编并分析功能。' },
                    { id: 'codec-xor', label: '在 /codec XOR 爆破', mode: 'codec', value: raw },
                ],
            };
        }
    }

    // 6. SSH 目标命令
    const sshMatch = /^ssh\s+(?:-[A-Za-z0-9]+\s+(?:\S+\s+)?)*([A-Za-z0-9._-]+@[A-Za-z0-9.-]+)(?:\s+-p\s*(\d{2,5}))?/i.exec(raw);
    if (sshMatch) {
        const portPart = sshMatch[2] ? `:${sshMatch[2]}` : '';
        return {
            kind: 'ssh-target',
            badge: `SSH 目标 · ${sshMatch[1]}${portPart}`,
            preview: '',
            actions: [
                { id: 'ssh-triage', label: '授权只读环境与权限排查', mode: 'replace', value: `授权 SSH 目标：${raw}。请先说明连接与只读排查方案（系统版本、当前权限、运行服务与关键文件），不修改目标配置。` },
            ],
        };
    }

    // 7. Pwn / 远程 TCP 靶机 (`nc host port` / `ncat host port` / 独立 `ip:port`)
    const ncMatch = /\b(?:nc|ncat|netcat)\s+(?:-[a-z]+\s+)*([a-zA-Z0-9.-]+)\s+(\d{2,5})\b/i.exec(raw)
        || /^((?:\d{1,3}\.){3}\d{1,3}|[a-zA-Z0-9-]+\.(?:ctfplus\.cn|ichunqiu\.com|buuoj\.cn|nssctf\.cn|local|internal)):(\d{2,5})$/i.exec(raw);
    if (ncMatch) {
        const target = `${ncMatch[1]}:${ncMatch[2]}`;
        return {
            kind: 'tcp-target',
            badge: `远程 TCP 靶机 · ${target}`,
            preview: '',
            actions: [
                { id: 'pwn', label: 'WSL pwntools 探活拿 Flag', mode: 'replace', value: `目标靶机 ${target}（${raw}）。请直接在 WSL 中用 python3 pwntools 探测交互回显，结合当前目录附件定位漏洞并尽快拿到真实 Flag。` },
                { id: 'race', label: '填入 /race 竞速', mode: 'replace', value: `/race ${raw}` },
            ],
        };
    }

    // 8. Web 靶机 URL（仅当整条输入以单 URL 为主）
    const urlOnly = /^(https?:\/\/[^\s"'<>]{4,240})$/i.exec(raw);
    if (urlOnly) {
        const u = urlOnly[1];
        return {
            kind: 'web-target',
            badge: 'Web 目标入口',
            preview: '',
            actions: [
                { id: 'rush', label: '极速 Web 侦察拿 Flag', mode: 'replace', value: `目标靶机：${u}。请以拿真实 Flag 为第一目标直接展开指纹/源码/路由/参数与漏洞验证，输出关键发现和最终 Flag。` },
                { id: 'race', label: '填入 /race 多路竞速', mode: 'replace', value: `/race ${u}` },
            ],
        };
    }

    // 9. CVE / GHSA 编号
    const cve = /\b(CVE-\d{4}-\d{4,7}|GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4})\b/i.exec(raw);
    if (cve && raw.length <= 160) {
        const id = cve[1].toUpperCase();
        return {
            kind: 'cve',
            badge: `漏洞编号 · ${id}`,
            preview: '',
            actions: [
                { id: 'kb', label: '查 Sapper 离线库 + 复现要点', mode: 'append', value: `请先查询内置 Sapper 离线攻防知识库（sapper-kb）核对 ${id} 的影响版本、利用链、绕过与检测/修复要点。` },
            ],
        };
    }

    // 10. 单行 Windows / WSL 绝对路径互转
    if (!/\n/.test(raw) && raw.length <= 260) {
        const conv = convertPathLite(raw);
        if (conv) {
            return {
                kind: 'path',
                badge: conv.kind === 'win->wsl' ? 'Windows 路径' : 'WSL /mnt 路径',
                preview: conv.converted.slice(0, 72),
                actions: [
                    { id: 'copy', label: `复制 ${conv.kind === 'win->wsl' ? 'WSL' : 'Win'} 路径`, mode: 'copy', value: conv.converted },
                ],
            };
        }
    }

    // 11. 2.44.0：Git Diff / Unified Patch 变更片段（0ms 独立代码审查与测试补齐入口）
    if (/^diff --git\s+a\/.+?\s+b\//m.test(raw) || (/^---\s+a\/.+/m.test(raw) && /^\+\+\+\s+b\/.+/m.test(raw) && /^@@\s+-\d+/m.test(raw))) {
        const files = [...raw.matchAll(/^diff --git\s+a\/(\S+)\s+b\/(\S+)/gm)].map(m => m[2]).slice(0, 3);
        const preview = files.length ? files.join(', ') : 'Unified Patch';
        return {
            kind: 'git-diff',
            badge: `Git Diff 变更${files.length ? ` (${files.length}+ 文件)` : ''}`,
            preview: preview.slice(0, 68),
            actions: [
                { id: 'diff-review', label: '独立代码与安全审查', mode: 'append', value: '请派独立 reviewer 子 Agent 审查上面这段 Git Diff 的逻辑边界、并发/回归风险与安全隐患，按严重程度列出问题与具体修改建议。' },
                { id: 'diff-test', label: '补齐回归测试', mode: 'append', value: '请针对上面这段 Git Diff 的改动路径与边界条件编写高信号单元测试，并运行测试确认全绿。' },
            ],
        };
    }

    // 12. 2.44.0：报错堆栈 / 单测失败 / 编译报错（0ms 一键定位修复或转入 /ralph 自动修到全绿）
    const isStackOrTestErr = /Traceback \(most recent call last\):/i.test(raw)
        || (/(?:TypeError|ReferenceError|SyntaxError|RangeError|AssertionError|ERR_ASSERTION|Error):/i.test(raw) && /^\s+at\s+\S+/m.test(raw))
        || /(?:✖\s*failing tests:|npm ERR!|error\[E\d{4}\]:|error TS\d{4}:|panic:\s+\S+|Exception in thread "|Caused by:\s+[A-Za-z0-9_.]+Exception)/i.test(raw);
    if (isStackOrTestErr) {
        const errLine = raw.split(/\r?\n/).map(l => l.trim()).find(l => /(?:Error|Exception|panic:|error\[E|error TS|failing tests:|FAIL\b)/i.test(l)) || raw.split(/\r?\n/, 1)[0];
        const shortSummary = errLine.slice(0, 90);
        return {
            kind: 'stack-trace',
            badge: '检测到报错 / 失败栈',
            preview: shortSummary.slice(0, 68),
            actions: [
                { id: 'fix-root', label: '定位根因并最小修复', mode: 'append', value: '请根据上面的报错堆栈精准定位根本原因，做最小精准修复并运行对应测试验证彻底通过。' },
                { id: 'to-ralph', label: '⚡ 填入 /ralph 自动修到全绿', mode: 'replace', value: `/ralph 修复报错并确保相关测试全部通过：${shortSummary}` },
            ],
        };
    }

    // 13. 2.44.0：结构化 JSON 片段（≥2 个键或元素）
    if (((raw.startsWith('{') && raw.endsWith('}')) || (raw.startsWith('[') && raw.endsWith(']'))) && raw.length >= 16) {
        try {
            const parsed = JSON.parse(raw);
            const isArr = Array.isArray(parsed);
            const keys = parsed && typeof parsed === 'object' ? (isArr ? parsed : Object.keys(parsed)) : null;
            if (keys && keys.length >= 2) {
                const preview = isArr ? `Array(${keys.length})` : `{ ${keys.slice(0, 4).join(', ')}${keys.length > 4 ? ', …' : ''} }`;
                const pretty = JSON.stringify(parsed, null, 2);
                return {
                    kind: 'json-snippet',
                    badge: `JSON ${isArr ? '数组' : '对象'}（${keys.length} 项）`,
                    preview: preview.slice(0, 68),
                    actions: [
                        { id: 'json-explain', label: '结构解读与字段排查', mode: 'append', value: '请解析上面的 JSON 数据结构、关键字段含义与潜在异常/缺失项。' },
                        { id: 'json-copy', label: '复制格式化 JSON', mode: 'copy', value: pretty },
                    ],
                };
            }
        }
        catch { }
    }

    return null;
}

/** 渲染紧凑型输入框智能即诊条（点击动作绝不自动发送） */
export function renderInputTriageBar(hostEl, rawText, { dismissedText = '', onDismiss, onReplace, onAppend, onCopy, onOpenCodec } = {}) {
    if (!hostEl) return;
    const trimmed = String(rawText ?? '').trim();
    if (!trimmed || trimmed === dismissedText) {
        hostEl.hidden = true;
        hostEl.replaceChildren();
        return;
    }
    const hit = detectInputArtifact(trimmed);
    if (!hit) {
        hostEl.hidden = true;
        hostEl.replaceChildren();
        return;
    }
    const badgeColor = hit.tone === 'warn' ? '#ff7b72' : '#79c0ff';
    hostEl.hidden = false;
    hostEl.replaceChildren(
        h('span', {
            style: `font-size:11px;font-weight:600;color:${badgeColor};white-space:nowrap`,
        }, hit.badge),
        hit.preview ? h('code', {
            style: 'font-size:11px;color:var(--fg-muted, #8b949e);max-width:280px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:1px 5px;border-radius:4px;background:rgba(127,127,127,.1)',
            title: hit.decoded || hit.preview,
        }, hit.preview) : null,
        ...hit.actions.map(act => h('button', {
            type: 'button',
            class: `btn sm${hit.tone === 'warn' ? ' primary' : ''}`,
            style: 'font-size:11px;padding:2px 8px;border-radius:999px;line-height:1.4',
            title: act.mode === 'copy' ? '复制到剪贴板' : act.mode === 'codec' ? '在 /codec 随手编解码台打开' : '填入输入框（不会自动发送）',
            onclick: () => {
                if (act.mode === 'copy') onCopy?.(act.value);
                else if (act.mode === 'codec') onOpenCodec?.(act.value);
                else if (act.mode === 'replace') onReplace?.(act.value);
                else if (act.mode === 'append') onAppend?.(act.value);
            },
        }, act.label)),
        h('button', {
            type: 'button',
            class: 'btn sm',
            style: 'margin-left:auto;font-size:11px;padding:1px 6px;opacity:.75',
            title: '忽略本次智能识别',
            'aria-label': '忽略本次智能识别',
            onclick: () => onDismiss?.(trimmed),
        }, '×'),
    );
}
