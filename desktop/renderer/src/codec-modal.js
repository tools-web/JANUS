// 2.35.0：/codec 随手编解码与哈希工作台（CyberChef-Lite，纯本地零 LLM 消耗）
import { clear, h } from './dom.js';
import { copyText, openDialog, toast } from './ui.js';
import {
    decodeBase64Smart,
    decodeHexSmart,
    decodeJwt,
    digestAllHashes,
    encodeBase64Utf8,
    encodeHexUtf8,
    magicPeel,
    parseTimestamp,
    rot13,
    singleByteXorBruteforce,
} from './codec-lab.js';

const TABS = [
    ['magic', 'Magic 自动剥离 & JWT'],
    ['transform', '双向编解码'],
    ['xor', '单字节 XOR 爆破'],
    ['hash', 'SHA 哈希 & 时间戳'],
];

function pill(text, tone = '') {
    const map = { ok: ['#3fb950', '#3fb950'], warn: ['#d29922', '#ffa657'], info: ['#58a6ff', '#79c0ff'] };
    const [b, c] = map[tone] || ['var(--border, #30363d)', 'var(--fg-muted, #8b949e)'];
    return h('span', {
        style: `display:inline-flex;align-items:center;padding:1px 7px;border-radius:999px;font-size:11px;border:1px solid ${b};color:${c};background:rgba(127,127,127,.08);white-space:nowrap`,
    }, text);
}

export function openCodecModal(initialText = '', { fillComposer } = {}) {
    let tab = 'magic';
    let inputText = String(initialText ?? '');
    let hashEpoch = 0;
    let closeModal = null;

    const tabBar = h('div', { style: 'display:flex;gap:6px;flex-wrap:wrap;margin:6px 0 10px;border-bottom:1px solid var(--border, #30363d);padding-bottom:8px' });
    const ta = h('textarea', {
        class: 'textarea',
        rows: 4,
        placeholder: '粘贴 Base64 / Hex / URL / JWT / 时间戳 / 待 XOR 爆破或哈希的任意文本（纯本地 0ms 解析，不消耗 Token）…',
        style: 'width:100%;font-family:ui-monospace,Consolas,monospace;font-size:12px',
    });
    ta.value = inputText;
    const outBox = h('div', { style: 'max-height:48vh;overflow:auto;display:flex;flex-direction:column;gap:8px;padding-right:2px' });
    const root = h('div', { style: 'display:flex;flex-direction:column;gap:8px;min-width:min(780px, 86vw)' },
        ta,
        h('div', { style: 'display:flex;gap:6px;flex-wrap:wrap;align-items:center' },
            h('button', { class: 'btn sm', onClick: () => { inputText = ''; ta.value = ''; renderOut(); ta.focus(); } }, '清空'),
            h('button', { class: 'btn sm', onClick: () => { inputText = String(Math.floor(Date.now() / 1000)); ta.value = inputText; tab = 'hash'; renderTabs(); renderOut(); } }, '填入当前 Unix 时间戳'),
            fillComposer ? h('button', {
                class: 'btn sm',
                style: 'margin-left:auto',
                onClick: () => {
                    const text = ta.value.trim();
                    if (!text) return toast('输入框为空', 'warn');
                    fillComposer(text);
                    closeModal?.();
                    toast('已填入对话输入框', 'ok');
                },
            }, '将原文填入对话') : null),
        tabBar,
        outBox,
    );

    ta.addEventListener('input', () => {
        inputText = ta.value;
        renderOut();
    });

    function actionRow(text, label = '复制') {
        return h('div', { style: 'display:flex;gap:6px;flex-wrap:wrap' },
            h('button', { class: 'btn sm primary', onClick: () => void copyText(text) }, label),
            fillComposer ? h('button', {
                class: 'btn sm',
                onClick: () => {
                    fillComposer(text);
                    closeModal?.();
                    toast('已填入对话输入框', 'ok');
                },
            }, '填入对话') : null);
    }

    function renderMagic() {
        const s = inputText.trim();
        if (!s) {
            clear(outBox, h('div', { style: 'font-size:12px;color:var(--fg-muted, #8b949e)' }, '在上方粘贴编码串、JWT 或嵌套密文，实时自动多层剥离。'));
            return;
        }
        const blocks = [];
        const jwt = decodeJwt(s);
        if (jwt) {
            blocks.push(h('div', { style: 'padding:9px 10px;border-radius:8px;border:1px solid #58a6ff;background:rgba(88,166,255,.07);display:flex;flex-direction:column;gap:6px;font-size:12px' },
                h('div', { style: 'display:flex;gap:6px;align-items:center;flex-wrap:wrap' },
                    h('strong', null, 'JWT 无联网解析'),
                    pill(`alg=${jwt.alg}`, jwt.alg.toLowerCase() === 'none' ? 'warn' : 'info'),
                    jwt.expired === true ? pill('已过期', 'warn') : jwt.expired === false ? pill('有效期内', 'ok') : null,
                    jwt.expIso ? pill(`exp ${jwt.expIso}`) : null,
                ),
                ...jwt.warnings.map(w => h('div', { style: 'font-size:11px;color:#ffa657' }, `⚠ ${w}`)),
                h('pre', { style: 'margin:0;padding:7px;border-radius:6px;background:rgba(0,0,0,.25);font-size:11px;white-space:pre-wrap;word-break:break-all' },
                    `Header:\n${JSON.stringify(jwt.header, null, 2)}\n\nPayload:\n${JSON.stringify(jwt.payload, null, 2)}`),
                actionRow(JSON.stringify({ header: jwt.header, payload: jwt.payload }, null, 2), '复制 JWT JSON'),
            ));
        }

        const peel = magicPeel(s);
        if (peel.steps.length) {
            blocks.push(h('div', { style: 'padding:9px 10px;border-radius:8px;border:1px solid var(--border, #30363d);background:rgba(127,127,127,.04);display:flex;flex-direction:column;gap:6px;font-size:12px' },
                h('div', { style: 'display:flex;gap:6px;align-items:center;flex-wrap:wrap' },
                    h('strong', null, `Magic 自动剥离（共 ${peel.steps.length} 层）`),
                    peel.hasFlag ? pill('疑似命中 Flag', 'ok') : null,
                ),
                ...peel.steps.map((st, idx) => h('div', { style: 'font-size:11px;display:flex;flex-direction:column;gap:2px' },
                    h('div', { style: 'color:var(--fg-muted, #8b949e)' }, `第 ${idx + 1} 层 · ${st.codec}`),
                    h('code', { style: 'padding:5px 7px;border-radius:5px;background:rgba(0,0,0,.22);white-space:pre-wrap;word-break:break-all;font-size:11.5px' }, st.output))),
                actionRow(peel.final, '复制最终明文'),
            ));
        }
        else if (!jwt) {
            blocks.push(h('div', { style: 'font-size:12px;color:var(--fg-muted, #8b949e)' }, '未检测到明显的 Base64 / Hex / URL / Base32 / Unicode / Binary / JWT 编码层，可切换到「双向编解码」或「单字节 XOR 爆破」。'));
        }
        clear(outBox, ...blocks);
    }

    function renderTransform() {
        const s = inputText;
        if (!s) {
            clear(outBox, h('div', { style: 'font-size:12px;color:var(--fg-muted, #8b949e)' }, '输入任意文本后自动展示全部编解码结果。'));
            return;
        }
        const rows = [
            ['Base64 编码', encodeBase64Utf8(s)],
            ['Base64 解码', decodeBase64Smart(s)?.text ?? '（非有效 UTF-8 Base64）'],
            ['URL 编码', encodeURIComponent(s)],
            ['URL 解码', (() => { try { return decodeURIComponent(s); } catch { return '（URL 序列无效）'; } })()],
            ['Hex 编码', encodeHexUtf8(s)],
            ['Hex 解码', decodeHexSmart(s)?.text ?? '（非有效 UTF-8 Hex）'],
            ['ROT13', rot13(s)],
            ['字符串反转', [...s].reverse().join('')],
        ];
        clear(outBox, ...rows.map(([label, val]) => h('div', {
            style: 'padding:7px 9px;border-radius:7px;border:1px solid var(--border, #30363d);display:flex;gap:8px;align-items:flex-start;font-size:12px',
        },
        h('span', { style: 'min-width:92px;color:var(--fg-muted, #8b949e);font-size:11px;padding-top:2px' }, label),
        h('code', { style: 'flex:1;word-break:break-all;white-space:pre-wrap;font-size:11.5px' }, val),
        h('button', { class: 'btn sm', onClick: () => void copyText(val) }, '复制'))));
    }

    function renderXor() {
        const s = inputText.trim();
        if (!s) {
            clear(outBox, h('div', { style: 'font-size:12px;color:var(--fg-muted, #8b949e)' }, '粘贴十六进制密文（如 1c161b1d...）或原始串，0ms 爆破全部 255 个单字节 XOR 键。'));
            return;
        }
        const top = singleByteXorBruteforce(s, { topN: 8 });
        if (!top.length) {
            clear(outBox, h('div', { style: 'font-size:12px;color:var(--fg-muted, #8b949e)' }, '未找到可读率 ≥85% 的单字节 XOR 明文候选。'));
            return;
        }
        clear(outBox, ...top.map(r => h('div', {
            style: 'padding:7px 9px;border-radius:7px;border:1px solid var(--border, #30363d);display:flex;gap:8px;align-items:center;flex-wrap:wrap;font-size:12px',
        },
        pill(`key=${r.keyHex} (${r.keyDec})`, 'info'),
        pill(`score ${r.score}`, r.score >= 3 ? 'ok' : ''),
        h('code', { style: 'flex:1;word-break:break-all;font-size:11.5px' }, r.text),
        h('button', { class: 'btn sm', onClick: () => void copyText(r.text) }, '复制'))));
    }

    function renderHash() {
        const s = inputText;
        const ts = parseTimestamp(s);
        const tsCard = ts
            ? h('div', { style: 'padding:8px 10px;border-radius:7px;border:1px solid #3fb950;background:rgba(63,185,80,.06);font-size:12px;display:flex;flex-direction:column;gap:3px' },
                h('strong', null, `时间戳解析（${ts.kind}）`),
                h('div', null, `UTC ISO：${ts.iso}`),
                h('div', null, `本地时间：${ts.local}`),
                h('div', null, `Unix 秒：${ts.seconds} ｜ 毫秒：${ts.millis}`))
            : null;
        const hashList = h('div', { style: 'display:flex;flex-direction:column;gap:5px' },
            h('div', { style: 'font-size:11.5px;color:var(--fg-muted, #8b949e)' }, '正在计算 SHA 摘要…'));
        clear(outBox, tsCard, hashList);
        const ep = ++hashEpoch;
        void digestAllHashes(s).then(digests => {
            if (ep !== hashEpoch) return;
            clear(hashList, ...Object.entries(digests).map(([alg, hex]) => h('div', {
                style: 'padding:6px 9px;border-radius:7px;border:1px solid var(--border, #30363d);display:flex;gap:8px;align-items:center;font-size:11.5px',
            },
            pill(alg, 'info'),
            h('code', { style: 'flex:1;word-break:break-all' }, hex),
            h('button', { class: 'btn sm', onClick: () => void copyText(hex) }, '复制'))));
        }).catch(() => { });
    }

    function renderTabs() {
        clear(tabBar, ...TABS.map(([id, label]) => h('button', {
            class: `btn sm ${tab === id ? 'primary' : ''}`,
            onClick: () => { tab = id; renderTabs(); renderOut(); },
        }, label)));
    }

    function renderOut() {
        if (tab === 'magic') renderMagic();
        else if (tab === 'transform') renderTransform();
        else if (tab === 'xor') renderXor();
        else renderHash();
    }

    closeModal = openDialog({
        title: '随手编解码与哈希工作台（/codec）',
        message: '纯本地零 LLM：多层 Magic 剥离 · JWT 无联网解析 · 单字节 XOR 爆破 · SHA 哈希 & 时间戳',
        wide: true,
        body: root,
    });
    renderTabs();
    renderOut();
    ta.focus();
}
