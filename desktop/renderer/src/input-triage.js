// 2.35.0：输入框智能文本/粘贴即诊（0ms 本地零 LLM：JWT/Base64/Hex 实时预览 + nc/Web 靶机/Hash/CVE/路径一键快捷芯片，绝不自动发送）
import { h } from './dom.js';
import { decodeJwt, magicPeel } from './codec-lab.js';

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
 * 仅对短中长度（6..1200 字符）非斜杠输入触发，命中高置信度安全/开发对象时返回紧凑建议。
 */
export function detectInputArtifact(rawText) {
    const raw = String(rawText ?? '').trim();
    if (raw.length < 6 || raw.length > 1200 || raw.startsWith('/'))
        return null;

    // 1. JWT（最高优先级：直接本地解码预览 Header/Payload 核心字段）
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

    // 2. 常见哈希（独立粘贴或带简短前后缀）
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

    // 3. 纯编码串（Base64 / Hex / URL / Base32 / Binary）—— 0ms 本地试解并内联展示明文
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

    // 4. Pwn / 远程 TCP 靶机 (`nc host port` / `ncat host port` / 独立 `ip:port`)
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

    // 5. Web 靶机 URL（仅当整条输入以单 URL 为主，避免干扰长段技术提问）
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

    // 6. CVE / GHSA 编号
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

    // 7. 单行 Windows / WSL 绝对路径互转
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
    hostEl.hidden = false;
    hostEl.replaceChildren(
        h('span', {
            style: 'font-size:11px;font-weight:600;color:#79c0ff;white-space:nowrap',
        }, hit.badge),
        hit.preview ? h('code', {
            style: 'font-size:11px;color:var(--fg-muted, #8b949e);max-width:280px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:1px 5px;border-radius:4px;background:rgba(127,127,127,.1)',
            title: hit.decoded || hit.preview,
        }, hit.preview) : null,
        ...hit.actions.map(act => h('button', {
            type: 'button',
            class: 'btn sm',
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
