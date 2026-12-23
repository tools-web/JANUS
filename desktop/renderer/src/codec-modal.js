// 2.35.0–2.36.0：/codec 随手编解码、经典密码与熵值工作台（CyberChef-Lite，纯本地零 LLM 消耗）
import { clear, h } from './dom.js';
import { copyText, openDialog, toast } from './ui.js';
import {
    analyzeEntropyAndStats,
    atbash,
    caesarBruteforce,
    decodeBase58Smart,
    decodeBase64Smart,
    decodeBase85Smart,
    decodeHexSmart,
    decodeJwt,
    decodeMorseSmart,
    digestAllHashes,
    encodeBase58Utf8,
    encodeBase64Utf8,
    encodeHexUtf8,
    encodeMorse,
    magicPeel,
    parseTimestamp,
    railFenceBruteforce,
    repeatingKeyXor,
    rot13,
    singleByteXorBruteforce,
} from './codec-lab.js';

const TABS = [
    ['magic', 'Magic 自动剥离 & JWT'],
    ['transform', '双向编解码'],
    ['xor', 'XOR & 经典密码爆破'],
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
    let xorKey = '';
    let hashEpoch = 0;
    let closeModal = null;

    const tabBar = h('div', { style: 'display:flex;gap:6px;flex-wrap:wrap;margin:6px 0 10px;border-bottom:1px solid var(--border, #30363d);padding-bottom:8px' });
    const statsBar = h('div', { style: 'display:flex;gap:6px;flex-wrap:wrap;align-items:center;font-size:11px;color:var(--fg-muted, #8b949e)' });
    const ta = h('textarea', {
        class: 'textarea',
        rows: 4,
        placeholder: '粘贴 Base64 / Base58 / ASCII85 / Hex / Morse / URL / JWT / 时间戳 / 待 XOR 或古典密码爆破文本（纯本地 0ms，不消耗 Token）…',
        style: 'width:100%;font-family:ui-monospace,Consolas,monospace;font-size:12px',
    });
    ta.value = inputText;
    const outBox = h('div', { style: 'max-height:48vh;overflow:auto;display:flex;flex-direction:column;gap:8px;padding-right:2px' });
    const root = h('div', { style: 'display:flex;flex-direction:column;gap:8px;min-width:min(800px, 86vw)' },
        ta,
        statsBar,
        h('div', { style: 'display:flex;gap:6px;flex-wrap:wrap;align-items:center' },
            h('button', { class: 'btn sm', onClick: () => { inputText = ''; ta.value = ''; renderStats(); renderOut(); ta.focus(); } }, '清空'),
            h('button', { class: 'btn sm', onClick: () => { inputText = String(Math.floor(Date.now() / 1000)); ta.value = inputText; tab = 'hash'; renderTabs(); renderStats(); renderOut(); } }, '填入当前 Unix 时间戳'),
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
        renderStats();
        renderOut();
    });

    function renderStats() {
        const st = analyzeEntropyAndStats(inputText);
        if (!st.bytes) {
            clear(statsBar, h('span', null, '输入后自动显示字节长度、香农熵（0–8 bits/byte）与密文/编码特征判定'));
            return;
        }
        const tone = st.shannonEntropy >= 5.6 ? 'warn' : st.shannonEntropy >= 4.2 ? 'info' : 'ok';
        clear(statsBar,
            pill(`${st.chars} 字符 / ${st.bytes} B`),
            pill(`香农熵 H=${st.shannonEntropy}`, tone),
            pill(`可打印 ${st.printablePct}%`),
            pill(st.verdict, tone),
            st.hint ? h('span', null, st.hint) : null,
        );
    }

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
            clear(outBox, h('div', { style: 'font-size:12px;color:var(--fg-muted, #8b949e)' }, '在上方粘贴编码串、JWT、Morse、Base58/ASCII85 或嵌套密文，实时自动多层剥离。'));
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
            blocks.push(h('div', { style: 'font-size:12px;color:var(--fg-muted, #8b949e)' }, '未检测到明显的 Base64 / Base58 / ASCII85 / Hex / URL / Morse / Binary / JWT 编码层，可切换到「双向编解码」或「XOR & 经典密码爆破」。'));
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
            ['Base58 编码', encodeBase58Utf8(s)],
            ['Base58 解码', decodeBase58Smart(s)?.text ?? '（非有效 UTF-8 Base58）'],
            ['ASCII85 解码', decodeBase85Smart(s)?.text ?? '（非有效 ASCII85 / Base85）'],
            ['URL 编码', encodeURIComponent(s)],
            ['URL 解码', (() => { try { return decodeURIComponent(s); } catch { return '（URL 序列无效）'; } })()],
            ['Hex 编码', encodeHexUtf8(s)],
            ['Hex 解码', decodeHexSmart(s)?.text ?? '（非有效 UTF-8 Hex）'],
            ['Morse 编码', encodeMorse(s)],
            ['Morse 解码', decodeMorseSmart(s) ?? '（非标准摩尔斯电码）'],
            ['ROT13', rot13(s)],
            ['Atbash 镜像', atbash(s)],
            ['字符串反转', [...s].reverse().join('')],
        ];
        clear(outBox, ...rows.map(([label, val]) => h('div', {
            style: 'padding:7px 9px;border-radius:7px;border:1px solid var(--border, #30363d);display:flex;gap:8px;align-items:flex-start;font-size:12px',
        },
        h('span', { style: 'min-width:96px;color:var(--fg-muted, #8b949e);font-size:11px;padding-top:2px' }, label),
        h('code', { style: 'flex:1;word-break:break-all;white-space:pre-wrap;font-size:11.5px' }, val),
        h('button', { class: 'btn sm', onClick: () => void copyText(val) }, '复制'))));
    }

    function renderXor() {
        const s = inputText.trim();
        const multiOut = h('div', { style: 'display:flex;flex-direction:column;gap:5px' });
        const paintMulti = () => {
            if (!s || !xorKey.trim()) {
                clear(multiOut, h('div', { style: 'font-size:11px;color:var(--fg-muted, #8b949e)' }, '输入自定义重复键（如 secret 或 0xdeadbeef）实时执行多字节 XOR 加解密。'));
                return;
            }
            const res = repeatingKeyXor(s, xorKey);
            if (!res) {
                clear(multiOut, h('div', { style: 'font-size:11px;color:#ffa657' }, '密钥格式无效（Hex 密钥需以 0x 开头且为偶数位）。'));
                return;
            }
            clear(multiOut,
                h('div', { style: 'padding:7px 9px;border-radius:7px;border:1px solid var(--border, #30363d);display:flex;flex-direction:column;gap:5px;font-size:11.5px' },
                    h('div', { style: 'display:flex;gap:6px;align-items:center;flex-wrap:wrap' },
                        pill(`key=${res.keyLen}B (0x${res.keyHex})`, 'info'),
                        pill(`输入模式：${res.inputMode}`),
                        pill(res.printable ? '可读明文' : '二进制输出', res.printable ? 'ok' : 'warn'),
                    ),
                    res.text ? h('div', { style: 'display:flex;gap:6px;align-items:center' },
                        h('code', { style: 'flex:1;word-break:break-all' }, res.text),
                        h('button', { class: 'btn sm primary', onClick: () => void copyText(res.text) }, '复制明文')) : null,
                    h('div', { style: 'display:flex;gap:6px;align-items:center' },
                        h('code', { style: 'flex:1;word-break:break-all;color:var(--fg-muted, #8b949e)' }, res.hex),
                        h('button', { class: 'btn sm', onClick: () => void copyText(res.hex) }, '复制 Hex'))));
        };

        const multiBox = h('div', { style: 'padding:9px 10px;border-radius:8px;border:1px solid var(--border, #30363d);background:rgba(127,127,127,.04);display:flex;flex-direction:column;gap:6px;font-size:12px' },
            h('strong', null, '自定义多字节重复键 XOR'),
            h('input', {
                class: 'input',
                value: xorKey,
                placeholder: '输入 ASCII 密钥（如 key123）或 Hex 密钥（如 0xdeadbeef）…',
                onInput: (e) => { xorKey = e.target.value; paintMulti(); },
            }),
            multiOut);
        paintMulti();

        if (!s) {
            clear(outBox, multiBox, h('div', { style: 'font-size:12px;color:var(--fg-muted, #8b949e)' }, '粘贴十六进制密文或经典密文，0ms 自动爆破单字节 XOR、Caesar 25 位移与 Rail Fence 栅栏密码。'));
            return;
        }
        const topXor = singleByteXorBruteforce(s, { topN: 6 });
        const topCaesar = caesarBruteforce(s, { topN: 5 });
        const topRail = railFenceBruteforce(s, { minRails: 2, maxRails: 6, topN: 4 });

        clear(outBox,
            multiBox,
            h('strong', { style: 'font-size:12px' }, '单字节 XOR 255 键 Top 候选'),
            ...(topXor.length ? topXor.map(r => h('div', {
                style: 'padding:6px 9px;border-radius:7px;border:1px solid var(--border, #30363d);display:flex;gap:8px;align-items:center;flex-wrap:wrap;font-size:12px',
            },
            pill(`key=${r.keyHex} (${r.keyDec})`, 'info'),
            pill(`score ${r.score}`, r.score >= 3 ? 'ok' : ''),
            h('code', { style: 'flex:1;word-break:break-all;font-size:11.5px' }, r.text),
            h('button', { class: 'btn sm', onClick: () => void copyText(r.text) }, '复制'))) : [h('div', { style: 'font-size:11.5px;color:var(--fg-muted, #8b949e)' }, '未找到可读率 ≥85% 的单字节 XOR 候选。')]),
            topCaesar.length ? h('strong', { style: 'font-size:12px;margin-top:4px' }, 'Caesar 25 位移 Top 候选') : null,
            ...topCaesar.map(r => h('div', {
                style: 'padding:6px 9px;border-radius:7px;border:1px solid var(--border, #30363d);display:flex;gap:8px;align-items:center;flex-wrap:wrap;font-size:12px',
            },
            pill(r.label, 'info'),
            pill(`score ${r.score}`, r.score >= 3 ? 'ok' : ''),
            h('code', { style: 'flex:1;word-break:break-all;font-size:11.5px' }, r.text),
            h('button', { class: 'btn sm', onClick: () => void copyText(r.text) }, '复制'))),
            topRail.length ? h('strong', { style: 'font-size:12px;margin-top:4px' }, 'Rail Fence 栅栏密码（2–6 轨）') : null,
            ...topRail.map(r => h('div', {
                style: 'padding:6px 9px;border-radius:7px;border:1px solid var(--border, #30363d);display:flex;gap:8px;align-items:center;flex-wrap:wrap;font-size:12px',
            },
            pill(`${r.rails} 轨`, 'info'),
            pill(`score ${r.score}`, r.score >= 3 ? 'ok' : ''),
            h('code', { style: 'flex:1;word-break:break-all;font-size:11.5px' }, r.text),
            h('button', { class: 'btn sm', onClick: () => void copyText(r.text) }, '复制'))),
        );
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
        title: '随手编解码、经典密码与熵值工作台（/codec）',
        message: '纯本地零 LLM：多层 Magic 剥离 · JWT · Base58/ASCII85/Morse · 单/多字节 XOR · Caesar/RailFence · 香农熵与 SHA',
        wide: true,
        body: root,
    });
    renderTabs();
    renderStats();
    renderOut();
    ta.focus();
}
