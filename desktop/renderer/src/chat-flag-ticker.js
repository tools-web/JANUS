// 2.6.63：对话顶部醒目实时 Flag 滚动播报插件
// 直接扫描当前会话的实时流式回复、运行中工具输出/进度以及看板已登记结果，无需等待整道题或后台子 Agent 结束即可第一时间高亮展示并一键复制。
import { h, icon } from './dom.js';
import { toast } from './ui.js';

const FLAG_TOKEN_RE = /(?<![A-Za-z0-9_])([A-Za-z0-9][A-Za-z0-9_-]{1,20})\{([!-~]{4,180})\}/g;
const KNOWN_FLAG_PREFIX_RE = /(?:^|[_-])(?:flag|ctf|htb|thm|0xgame|ciscn|qwb|hgame|pcb|ccb|syc|minil|xgame|wdb|gxf|sctf|rctf|actf|bjd|vnctf|isctf|buuctf|dasctf|nssctf|wmctf|suctf|bytectf|de1ctf|roarctf|swpuctf|xyctf|moectf|newstar|basectf|polar|litctf|shctf|l3h|n1ctf|d3ctf|tctf|0ctf|gkctf|mrctf|gyctf|unctf|awd|pwn|crypto|misc)(?:$|[_-]|[0-9]{0,4})|ctf$/i;
const PLACEHOLDER_BODY_RE = /^(?:test|example|sample|placeholder|flag|fake|demo|your_?flag(?:_?here)?|here|inner|redacted|xxx+|\.\.\.+|123456(?:789)?|abcdef|0{4,}|a{4,}|fake_?flag|decoy(?:_?flag)?|flag_?here|put_?flag_?here|\d+:[A-Za-z0-9]+)$/i;
const TOPIC_PREFIX_RE = /^\s*[\[【]\s*([^\]】·|,，\s]+)\s*[·|,，]?\s*(\d+)?\s*[\]】]\s*(.*)$/;
const UNNAMED_TOPIC_RE = /^(?:未归档|未归类|未分类|题目未关联|未关联题目|总览|汇总|overview|summary)$/i;

function cleanTopicLabel(raw) {
    const s = String(raw ?? '').trim();
    if (!s)
        return '';
    const m = TOPIC_PREFIX_RE.exec(s);
    const body = (m ? m[3] : s)
        .replace(/^(?:请|尝试|帮我)?(?:(?:续跑|继续|重跑|重试|重启|恢复|重新派发|resume|retry|rerun|continue)\s*[:：]?\s*)+/i, '')
        .replace(/^(?:请|尝试|帮我)?(?:求解|攻克|解决|破解|分析|逆向|排查|解|solve|attack|pwn|crack|analyze|reverse|triage)\s*[:：]?\s*/i, '')
        .replace(/^(?:ctf\s+)?(?:pwn|crypto|reverse|rev|misc|web|forensics?|blockchain|ai|密码学?|逆向|杂项|取证|二进制|链上)\s*[:：\-—/·]?\s*/i, '')
        .replace(/\s*(?:(?:pwn|crypto|reverse|rev|misc|web|forensics?|blockchain|ai|密码学?|逆向|杂项|取证|二进制)\s*)?(?:附件题|静态附件题|动态题|附件|题目|挑战题|题)\s*$/i, '')
        .trim();
    if (!body || body.length > 48 || UNNAMED_TOPIC_RE.test(body))
        return '';
    return body;
}

export function isLikelyFlagToken(prefix, body) {
    if (!prefix || !body || body.length < 4 || body.length > 180)
        return false;
    if (!KNOWN_FLAG_PREFIX_RE.test(prefix))
        return false;
    if (body.includes('{') || body.includes('}') || body.includes('"') || body.includes('\\') || body.includes('<') || body.includes('>'))
        return false;
    if (/^[/+?;]/.test(body) || /%[sdxX]/.test(body))
        return false;
    if (PLACEHOLDER_BODY_RE.test(body))
        return false;
    if (/;(?:[a-z-]+:|\s*$)/i.test(body) || /--[a-z0-9-]+:|(?:\b(?:display|margin|padding|font-size|color|background|border)\s*:)/i.test(body))
        return false;
    let noisy = 0;
    for (const ch of body) {
        if ('`|~;<>^'.includes(ch))
            noisy++;
    }
    if (body.length >= 6 && noisy / body.length > 0.35)
        return false;
    return true;
}

/** 从一段实时文本（对话回复 / 工具输出 / 进度流）中提取全部疑似真实 Flag（去重、过滤占位符与代码噪声） */
export function extractFlagsFromText(text) {
    const raw = String(text ?? '');
    if (!raw || !raw.includes('{'))
        return [];
    const sample = raw.length > 360_000 ? `${raw.slice(0, 180_000)}\n${raw.slice(-180_000)}` : raw;
    const found = [];
    const seen = new Set();
    FLAG_TOKEN_RE.lastIndex = 0;
    let m;
    while ((m = FLAG_TOKEN_RE.exec(sample)) !== null) {
        const prefix = m[1];
        const body = m[2];
        if (!isLikelyFlagToken(prefix, body))
            continue;
        const val = `${prefix}{${body}}`;
        if (seen.has(val))
            continue;
        seen.add(val);
        found.push(val);
        if (found.length >= 32)
            break;
    }
    return found;
}

/** 尝试从包含该 flag 的同一行 Markdown 表格或冒号上下文里顺手提取题名（如 `| 夜递固件 (Reverse 100) | ✅ 已解出 | flag{...} |`） */
function inferInlineTopic(text, flagVal) {
    const raw = String(text ?? '');
    const idx = raw.indexOf(flagVal);
    if (idx < 0)
        return '';
    const lineStart = raw.lastIndexOf('\n', idx) + 1;
    const lineEnd = raw.indexOf('\n', idx);
    const line = raw.slice(lineStart, lineEnd < 0 ? raw.length : lineEnd).trim();
    if (!line)
        return '';
    // Markdown 表格行：取第一列题名
    if (line.startsWith('|')) {
        const firstCell = line.split('|')[1]?.replace(/[*`~]/g, '').replace(/[（(][^）)]{1,28}[）)]\s*$/, '').trim();
        const cleaned = cleanTopicLabel(firstCell);
        if (cleaned && !cleaned.includes(flagVal) && !/^(?:题|题目|名称|challenge|flag|状态|结果)$/i.test(cleaned))
            return cleaned;
    }
    // 冒号/破折号前缀：如 `夜递固件：flag{...}` 或 `**门闩** - flag{...}`
    const before = line.slice(0, Math.max(0, line.indexOf(flagVal))).replace(/[*`✅🚩🎯\s]+/g, ' ').trim();
    const mColon = /([^\s|｜:：—-]{2,28})\s*(?:[（(][^）)]{1,24}[）)])?\s*[:：\-—]\s*$/.exec(before);
    if (mColon) {
        const cleaned = cleanTopicLabel(mColon[1]);
        if (cleaned && !/^(?:flag|结果|答案|输出|stdout|verified|confirmed|real|final)$/i.test(cleaned))
            return cleaned;
    }
    return '';
}

/**
 * 2.10.4：逐条缓存扫描结果。对话条目在界面里是原地更新的（流式 delta 追加、patch 合并），
 * 某个字段的字符串没变就直接复用上次扫出的 [flag, 行内题名]；以前每次刷新都把整段对话重新正则扫一遍
 * （8700 条的长会话一次约 107 ms，运行中每 90 ms 一次）。结果只取决于字符串内容，顺序与以前逐条扫描完全一致。
 */
const flagScanCache = new WeakMap();
const NO_FLAGS = Object.freeze([]);
function scanFlags(text) {
    if (typeof text !== 'string' || !text.includes('{'))
        return NO_FLAGS;
    const vals = extractFlagsFromText(text);
    return vals.length ? vals.map(val => [val, inferInlineTopic(text, val)]) : NO_FLAGS;
}
function cachedScan(it, field) {
    const value = it[field];
    if (typeof it !== 'object')
        return scanFlags(value);
    let entry = flagScanCache.get(it);
    if (!entry)
        flagScanCache.set(it, entry = {});
    const slot = entry[field];
    if (slot && slot.src === value)
        return slot.res;
    const res = scanFlags(value);
    entry[field] = { src: value, res };
    return res;
}

const STATUS_RANK = { submitted: 4, verified: 3, candidate: 2, live: 1 };
const STATUS_LABEL = { submitted: '已提交', verified: '已确认', candidate: '待验证', live: '实时捕获' };

/** 2.6.71：计算舒缓易读的 Flag 播报滚动时长（目标约 24–28 px/s，取消 48s 高速封顶，不再晃眼） */
export function computeTickerDuration(entries, bandWidthPx = 0) {
    const list = Array.isArray(entries) ? entries : [];
    if (!list.length)
        return 40;
    if (Number.isFinite(bandWidthPx) && bandWidthPx > 0) {
        return Math.max(36, Math.min(260, Math.round(bandWidthPx / 26)));
    }
    const totalChars = list.reduce((s, e) => s + String(e?.value ?? '').length + String(e?.topic ?? '').length + 14, 0);
    return Math.max(36, Math.min(260, Math.round(totalChars * 0.72 + 22)));
}

/**
 * 汇总当前会话全部实时捕获与看板确认的 Flag（最新在前）：
 * 1) 优先合并 `view.state.flags` 权威状态与题名，排除已标记 `wrong`/`ruled_out` 的错误候选；
 * 2) 实时扫描 `view.items` 中所有 assistant 流式正文与 tool 的 `output` / `progress`（包含运行中的子 Agent 子步骤），
 *    无需等待子 Agent 或本轮回答完成即可立刻在对话顶栏醒目播报并一键复制。
 */
export function extractLiveSessionFlags(view) {
    if (!view)
        return [];
    const wrongSet = new Set();
    const byVal = new Map();
    let seq = 0;

    // 1. 先读看板/笔记的权威状态与排除集
    for (const f of view.state?.flags ?? []) {
        const val = String(f?.value ?? '').trim();
        if (!val)
            continue;
        if (f.status === 'wrong' || f.status === 'ruled_out') {
            wrongSet.add(val);
            continue;
        }
        const status = f.status === 'submitted' ? 'submitted' : (f.status === 'verified' || f.status === 'confirmed') ? 'verified' : 'candidate';
        const topic = cleanTopicLabel(f.topic);
        const prev = byVal.get(val);
        if (!prev || (STATUS_RANK[status] ?? 0) >= (STATUS_RANK[prev.status] ?? 0)) {
            byVal.set(val, {
                value: val,
                topic: topic || prev?.topic || '',
                status,
                itemId: prev?.itemId || '',
                order: prev?.order ?? (++seq),
            });
        }
        else if (!prev.topic && topic) {
            prev.topic = topic;
        }
    }

    // 2. 索引每个子 Agent Task 的题名，便于把子步骤 stdout 里刚跑出来的 Flag 直接标出所属题目
    const items = Array.isArray(view.items) ? view.items : [];
    const taskTopicById = new Map();
    for (const it of items) {
        if (it?.kind === 'tool' && it.name === 'Task' && it.id) {
            const label = cleanTopicLabel(it.input?.description || it.label || '');
            if (label)
                taskTopicById.set(it.id, label);
        }
    }

    // 3. 实时扫对话正文（含正在流式输出的 delta）与工具输出/进度（含运行中的后台/子 Agent 工具）
    const recordLive = (val, topic, itemId) => {
        if (!val || wrongSet.has(val))
            return;
        const prev = byVal.get(val);
        if (prev) {
            if (!prev.topic && topic)
                prev.topic = topic;
            if (!prev.itemId && itemId)
                prev.itemId = itemId;
            prev.order = ++seq;
            return;
        }
        byVal.set(val, {
            value: val,
            topic: topic || '',
            status: 'live',
            itemId: itemId || '',
            order: ++seq,
        });
    };

    for (const it of items) {
        if (!it)
            continue;
        if (it.kind === 'assistant') {
            for (const [val, topic] of cachedScan(it, 'text'))
                recordLive(val, topic, it.id || '');
        }
        else if (it.kind === 'tool') {
            if (it.name === 'Skill' || it.name === 'TodoWrite')
                continue;
            const parentTopic = it.parentId ? (taskTopicById.get(it.parentId) || '') : (it.name === 'Task' ? (taskTopicById.get(it.id) || '') : '');
            for (const field of ['output', 'progress']) {
                for (const [val, topic] of cachedScan(it, field))
                    recordLive(val, parentTopic || topic, it.id || '');
            }
        }
    }

    // 按最新出现倒序，刚捕获的 Flag 永远排在最前面
    return [...byVal.values()].sort((a, b) => b.order - a.order);
}

function copyRawFlag(value, label) {
    const text = String(value ?? '');
    if (!text)
        return;
    const done = () => toast(label || `已复制 ${text.length > 48 ? `${text.slice(0, 45)}…` : text}`);
    try {
        if (navigator?.clipboard?.writeText) {
            navigator.clipboard.writeText(text).then(done, () => {
                toast('复制失败，请点击展开清单手动复制');
            });
            return;
        }
    }
    catch { }
    done();
}

export class ChatFlagTicker {
    el;
    barEl;
    miniEl;
    drawerEl;
    badgeCountEl;
    windowEl;
    trackEl;
    bands;
    copyBtn;
    drawerBtn;
    prevBtn;
    nextBtn;
    pauseBtn;
    miniTextEl;
    hooks;
    sid = '';
    entries = [];
    sig = '';
    paused = false;
    staticMode = true;
    drawerOpen = false;
    collapsedBySid = new Map();
    knownValuesBySid = new Map();
    flashTimer = 0;
    resizeObserver = null;

    constructor(hooks = {}) {
        this.hooks = hooks;
        this.badgeCountEl = h('span', { class: 'cft-count' }, '0');
        this.bands = [0, 1].map(() => h('div', { class: 'cft-band' }));
        this.trackEl = h('div', { class: 'cft-track' }, ...this.bands);
        this.copyBtn = h('button', {
            type: 'button',
            class: 'cft-btn primary',
            title: '立即复制最新捕获的 Flag 原值',
            onclick: () => {
                if (!this.entries.length)
                    return;
                if (this.entries.length === 1)
                    copyRawFlag(this.entries[0].value);
                else
                    copyRawFlag(this.entries.map(e => e.value).join('\n'), `已复制全部 ${this.entries.length} 个 Flag`);
            },
        }, icon('copy'), h('span', null, '复制'));
        this.drawerBtn = h('button', {
            type: 'button',
            class: 'cft-btn',
            title: '展开静态 Flag 列表，方便逐条核对、复制与定位',
            'aria-expanded': 'false',
            onclick: () => this.toggleDrawer(),
        }, h('span', null, '清单'));
        this.prevBtn = h('button', {
            type: 'button',
            class: 'cft-btn icon-only',
            title: '向左翻看上一条 Flag',
            onclick: () => this.step(-1),
        }, '‹');
        this.nextBtn = h('button', {
            type: 'button',
            class: 'cft-btn icon-only',
            title: '向右翻看下一条 Flag',
            onclick: () => this.step(1),
        }, '›');
        this.pauseBtn = h('button', {
            type: 'button',
            class: 'cft-btn icon-only',
            title: '暂停 / 慢速滚动',
            'aria-pressed': 'false',
            onclick: () => this.setPaused(!this.paused),
        }, '暂停');
        const collapseBtn = h('button', {
            type: 'button',
            class: 'cft-btn icon-only',
            title: '暂时收起播报条（有新 Flag 时会自动重新弹出）',
            onclick: () => this.setCollapsed(true),
        }, icon('x'));

        this.windowEl = h('div', { class: 'cft-window', title: '鼠标移上即暂停，点击任意 Flag 立即复制原值' }, this.trackEl);
        this.windowEl.addEventListener?.('wheel', (ev) => {
            if (!this.staticMode && !this.paused)
                return;
            if (Math.abs(ev.deltaY) > Math.abs(ev.deltaX)) {
                this.windowEl.scrollLeft += ev.deltaY;
                ev.preventDefault?.();
            }
        }, { passive: false });

        this.barEl = h('div', { class: 'cft-bar' },
            h('div', { class: 'cft-lead' },
                h('span', { class: 'cft-dot', 'aria-hidden': 'true' }),
                h('span', { class: 'cft-title' }, 'FLAG 实时播报'),
                this.badgeCountEl),
            this.windowEl,
            h('div', { class: 'cft-actions' }, this.copyBtn, this.drawerBtn, this.prevBtn, this.nextBtn, this.pauseBtn, collapseBtn));

        if (typeof ResizeObserver !== 'undefined') {
            this.resizeObserver = new ResizeObserver(() => this.syncMotion());
            this.resizeObserver.observe(this.windowEl);
        }

        this.miniTextEl = h('span', { class: 'cft-mini-text' }, '');
        this.miniEl = h('button', {
            type: 'button',
            class: 'cft-mini',
            hidden: true,
            title: '点击展开对话顶栏 FLAG 实时播报',
            onclick: () => this.setCollapsed(false),
        }, h('span', { class: 'cft-dot', 'aria-hidden': 'true' }), this.miniTextEl, h('span', { class: 'cft-mini-act' }, '展开播报'));

        this.drawerEl = h('div', { class: 'cft-drawer', hidden: true });
        this.el = h('section', {
            class: 'chat-flag-ticker',
            role: 'region',
            'aria-label': '对话实时 Flag 滚动播报',
            hidden: true,
        }, this.barEl, this.miniEl, this.drawerEl);
    }

    setPaused(next) {
        this.paused = Boolean(next);
        this.el.classList.toggle('paused', this.paused);
        this.pauseBtn.setAttribute('aria-pressed', String(this.paused));
        this.pauseBtn.textContent = this.paused ? '慢滚' : '暂停';
    }

    /** 2.6.72：左右步进查看多条 Flag（自动切入暂停态并平滑横移） */
    step(dir = 1) {
        if (!this.windowEl)
            return;
        if (!this.staticMode && !this.paused)
            this.setPaused(true);
        const delta = (dir >= 0 ? 1 : -1) * 240;
        if (typeof this.windowEl.scrollBy === 'function')
            this.windowEl.scrollBy({ left: delta, behavior: 'smooth' });
        else
            this.windowEl.scrollLeft = Math.max(0, (this.windowEl.scrollLeft || 0) + delta);
    }

    /** 2.6.71：内容单条或宽度装得下时保持静止清晰展示，仅在超出视口时以约 26px/s 的极缓节奏平滑滚动 */
    syncMotion() {
        if (!this.entries.length)
            return;
        const winW = this.windowEl?.clientWidth || 0;
        const bandW = this.bands[0]?.scrollWidth || 0;
        const fits = this.entries.length <= 1 || (winW > 0 && bandW > 0 && bandW <= winW - 8);
        this.staticMode = fits;
        this.el.classList.toggle('static', fits);
        this.prevBtn.hidden = fits;
        this.nextBtn.hidden = fits;
        this.pauseBtn.hidden = fits;
        const duration = computeTickerDuration(this.entries, fits ? 0 : bandW);
        this.el.style?.setProperty?.('--cft-time', `${duration}s`);
    }

    toggleDrawer(force) {
        this.drawerOpen = force !== undefined ? Boolean(force) : !this.drawerOpen;
        this.drawerEl.hidden = !this.drawerOpen;
        this.drawerBtn.setAttribute('aria-expanded', String(this.drawerOpen));
        this.drawerBtn.classList.toggle('on', this.drawerOpen);
        if (this.drawerOpen)
            this.renderDrawer();
    }

    setCollapsed(next) {
        if (!this.sid)
            return;
        const c = Boolean(next);
        this.collapsedBySid.set(this.sid, c);
        if (c)
            this.toggleDrawer(false);
        this.syncVisibility();
    }

    syncVisibility() {
        const has = this.entries.length > 0;
        this.el.hidden = !has;
        if (!has)
            return;
        const collapsed = Boolean(this.collapsedBySid.get(this.sid));
        this.barEl.hidden = collapsed;
        this.miniEl.hidden = !collapsed;
        if (collapsed)
            this.drawerEl.hidden = true;
        this.miniTextEl.textContent = `已捕获 ${this.entries.length} 个 FLAG · 最新 ${this.entries[0].value}`;
    }

    hide() {
        this.el.hidden = true;
    }

    makeChip(entry) {
        const tag = STATUS_LABEL[entry.status] ?? '实时捕获';
        return h('button', {
            type: 'button',
            class: `cft-chip st-${entry.status}`,
            title: `点击立即复制：${entry.value}${entry.topic ? `（${entry.topic}）` : ''}`,
            onclick: () => copyRawFlag(entry.value),
        },
            entry.topic ? h('span', { class: 'cft-topic' }, entry.topic) : null,
            h('code', { class: 'cft-val', dir: 'auto' }, entry.value),
            h('span', { class: `cft-st st-${entry.status}` }, tag));
    }

    renderDrawer() {
        this.drawerEl.replaceChildren(...this.entries.map(e => {
            const tag = STATUS_LABEL[e.status] ?? '实时捕获';
            return h('div', { class: `cft-drow st-${e.status}` },
                e.topic ? h('span', { class: 'cft-topic' }, e.topic) : h('span', { class: 'cft-topic muted' }, '对话捕获'),
                h('code', { class: 'cft-val', dir: 'auto', title: e.value }, e.value),
                h('span', { class: `cft-st st-${e.status}` }, tag),
                h('button', {
                    type: 'button',
                    class: 'cft-btn primary',
                    title: '复制原值',
                    onclick: () => copyRawFlag(e.value),
                }, icon('copy'), '复制'),
                e.itemId ? h('button', {
                    type: 'button',
                    class: 'cft-btn',
                    title: '跳转到该 Flag 出现的对话/工具位置',
                    onclick: () => {
                        this.toggleDrawer(false);
                        this.hooks?.reveal?.(e.itemId);
                    },
                }, '定位') : null,
                this.hooks?.exportWp ? h('button', {
                    type: 'button',
                    class: 'cft-btn',
                    title: '一键导出本题 Writeup（Shift+点击直接保存 .md）',
                    onclick: (ev) => {
                        this.toggleDrawer(false);
                        this.hooks.exportWp(e.topic || '', Boolean(ev.shiftKey));
                    },
                }, icon('book'), '导出 WP') : null);
        }));
    }

    update(view, active = true) {
        if (!active || !view) {
            this.el.hidden = true;
            return;
        }
        const switched = view.sid !== this.sid;
        if (switched) {
            this.sid = view.sid;
            this.sig = '';
            this.toggleDrawer(false);
        }
        const next = extractLiveSessionFlags(view);
        const nextSig = `${view.sid}|${next.map(e => `${e.value}:${e.status}:${e.topic}:${e.itemId}`).join('\n')}`;
        if (nextSig === this.sig) {
            this.syncVisibility();
            return;
        }
        this.sig = nextSig;
        this.entries = next;

        if (!next.length) {
            this.el.hidden = true;
            return;
        }

        // 检测本会话是否新捕获了从未见过的新 Flag：自动展开播报条并触发醒目高亮脉冲
        let known = this.knownValuesBySid.get(view.sid);
        const isFirstHydrate = !known;
        if (!known) {
            known = new Set(next.map(e => e.value));
            this.knownValuesBySid.set(view.sid, known);
        }
        else {
            let hasBrandNew = false;
            for (const e of next) {
                if (!known.has(e.value)) {
                    known.add(e.value);
                    hasBrandNew = true;
                }
            }
            if (hasBrandNew && !isFirstHydrate) {
                this.collapsedBySid.set(view.sid, false);
                this.el.classList.remove('cft-flash');
                void this.el.offsetWidth;
                this.el.classList.add('cft-flash');
                clearTimeout(this.flashTimer);
                this.flashTimer = setTimeout(() => this.el.classList.remove('cft-flash'), 2400);
            }
        }

        this.badgeCountEl.textContent = String(next.length);
        this.copyBtn.replaceChildren(icon('copy'), h('span', null, next.length > 1 ? `复制全部` : '复制'));
        this.copyBtn.title = next.length > 1 ? `一键复制全部 ${next.length} 个 Flag（每行一个）` : `立即复制 ${next[0].value}`;
        this.drawerBtn.replaceChildren(h('span', null, `清单 (${next.length})`));

        for (const band of this.bands)
            band.replaceChildren(...next.map(e => this.makeChip(e)));

        // 2.6.71：单条或放得下时静止展示；多条超出视口时以极缓匀速滚动（约 26px/s），彻底告别过快看不清
        this.syncMotion();
        if (typeof requestAnimationFrame === 'function')
            requestAnimationFrame(() => this.syncMotion());

        if (this.drawerOpen)
            this.renderDrawer();
        this.syncVisibility();
    }
}
