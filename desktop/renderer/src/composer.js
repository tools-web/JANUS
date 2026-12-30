import { createComposerLayout } from './composer-layout.js';
import { remoteComputerSession } from './computer-status.js';
import { call, pathForFile } from './api.js';
import { attachmentLabel, attachmentOpenPath, pathAttachment } from './attachment-display.js';
import { imageFromDataUrl } from './attachment-image.js';
import { attachmentOcrButton } from './attachment-ocr.js';
import { renderAttachmentTriageBar } from './attachment-triage.js';
import { renderInputTriageBar } from './input-triage.js';
import { openCodecModal } from './codec-modal.js';
import { S, emit } from './state.js';
import { effectiveHomeOptions } from './home-options.js';
import { clear, fmtTokens, h, icon, imgSrc, modelLabel } from './dom.js';
import { confirmDialog, errorToast, promptDialog, skillPreviewDialog, showMenu, closeMenu, toast } from './ui.js';
import { matchSlashCommands } from './command-fuzzy.js';
/** 权限模式，按自主程度从低到高排 */
export const MODES = [
    { id: 'plan', label: '计划模式', short: '计划模式', icon: 'map', desc: '只调研、出方案，不动任何文件；你批准后再动手', level: 1 },
    { id: 'ask', label: '询问权限', short: '询问权限', icon: 'shield', desc: '只读操作直接做；改文件、跑命令前先问你', level: 2 },
    { id: 'edits', label: '自动接受编辑', short: '自动编辑', icon: 'edit', desc: '项目里的文件直接改；跑命令前仍会问', level: 3 },
    { id: 'direct', label: '命令直行', short: '命令直行', icon: 'terminal', desc: '普通本地命令直接运行，可能写入文件或联网。危险命令和敏感操作仍需确认，其他工具按询问模式处理。', level: 4 },
    { id: 'auto', label: '自动模式', short: '自动模式', icon: 'shield-check', desc: '常规操作直接做；会改东西的命令、联网、项目外的文件先由 AI 审核，越界或有风险的拦下', level: 4 },
    { id: 'yolo', label: '跳过权限', short: '跳过权限', icon: 'zap', desc: '普通工具操作免确认；危险操作、敏感文件仍会确认。任务提问是另一类提示，不会自动代答。', level: 5 },
];
const AUTO_INTRO = 'solo.autoModeIntro';
const seenAutoIntro = () => {
    try {
        return localStorage.getItem(AUTO_INTRO) === '1';
    }
    catch {
        return false;
    }
};
const markAutoIntro = () => {
    try {
        localStorage.setItem(AUTO_INTRO, '1');
    }
    catch { }
};
const EFFORTS = [
    { id: null, label: '默认' }, { id: 'low', label: '低' }, { id: 'medium', label: '中' }, { id: 'high', label: '高' }, { id: 'xhigh', label: '极高' }, { id: 'max', label: '最大' },
];
const EXTENDED_EFFORTS = [...EFFORTS.slice(0, -1), { id: 'max', label: 'Max' }, { id: 'ultra', label: 'Ultra' }];
function sessionEfforts(options) {
    const profile = S.config?.profiles?.find(p => p.name === (options?.provider ?? S.config.provider));
    const model = options?.model || profile?.model;
    return profile?.ultraModel && profile.ultraModel === model?.toLowerCase() ? EXTENDED_EFFORTS : EFFORTS;
}
/** 剩余额度：服务商在响应头里给了限流信息才显示（不返回限流头的服务不显示这一块） */
function quotaRows(rl) {
    if (!rl || (!rl.requests && !rl.tokens))
        return [];
    const resetText = (r) => {
        if (!r)
            return '';
        const t = Date.parse(r);
        if (/\d{4}-\d{2}-\d{2}/.test(r) && !Number.isNaN(t))
            return new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + ' 重置';
        return `${String(r).trim()} 后重置`;
    };
    const cell = (label, w, color, fmt) => {
        if (!w?.limit)
            return null;
        const pct = Math.max(0, Math.min(100, (w.remaining / w.limit) * 100));
        return h('div', { class: 'q-cell' },
            h('div', { class: 'q-top' }, h('span', { class: 'q-l' }, label), h('span', { class: 'q-r' }, resetText(w.reset))),
            h('div', { class: 'q-num' }, h('b', null, `${Math.round(pct)}%`), h('span', null, `剩 ${fmt(w.remaining)} / ${fmt(w.limit)}`)),
            h('div', { class: 'q-bar' }, h('i', { style: `width:${pct.toFixed(1)}%; background:${color}` })));
    };
    const cells = [
        cell('请求数', rl.requests, 'linear-gradient(90deg, #3aa0ff, #5b8cff)', n => (n >= 1000 ? fmtTokens(n) : String(n))),
        cell('Tokens', rl.tokens, 'linear-gradient(90deg, #8b6cff, #b07bff)', fmtTokens),
    ].filter(Boolean);
    if (!cells.length)
        return [];
    return [h('div', { class: 'mc-sec' }, h('div', { class: 'mc-h' }, h('span', null, '剩余额度'), h('b', { class: 'sub' }, modelLabel(rl.model ?? ''))), h('div', { class: 'q-grid' }, cells))];
}
/** 用量：本会话 / 今天 / 最近 7 天（token 和估算费用） */
/** 0.99.26：本机速度一行字，例如「生成 104 tok/s · 读提示 2300 tok/s · 复用 98%」 */
export function speedLabel(sp) {
    const parts = [];
    if (sp.decodeTps)
        parts.push(`生成 ${sp.decodeTps} tok/s`);
    if (sp.prefillTps)
        parts.push(`读提示 ${sp.prefillTps} tok/s`);
    if (sp.reused !== undefined && sp.prompt)
        parts.push(`复用 ${Math.round((sp.reused / sp.prompt) * 100)}%`);
    return parts.join(' · ') || '—';
}
function usageRows(days, st) {
    const sum = rows => rows.reduce((a, d) => ({ input: a.input + d.input + d.cacheRead + d.cacheWrite, output: a.output + d.output, cost: a.cost + d.cost, costUnknown: a.costUnknown + (d.costUnknown ?? 0), sessions: a.sessions + d.sessions }), { input: 0, output: 0, cost: 0, costUnknown: 0, sessions: 0 });
    const today = new Date().toLocaleDateString('en-CA');
    const td = sum((days ?? []).filter(d => d.day === today));
    const wk = sum((days ?? []).slice(0, 7));
    const u = st?.usage;
    const line = (label, d, sessions) => {
        const meta = [sessions ? `${sessions} 会话` : '', d.costUnknown ? '费用未完整估算，以服务账单为准' : d.cost ? `约 $${d.cost.toFixed(d.cost < 1 ? 3 : 2)}` : ''].filter(Boolean).join(' · ');
        return h('div', { class: 'uz-row' }, h('span', { class: 'l' }, label), h('span', { class: 'v' }, h('b', null, `${fmtTokens(d.input)} 入 · ${fmtTokens(d.output)} 出`), meta ? h('small', null, meta) : null));
    };
    return [h('div', { class: 'mc-sec' }, h('div', { class: 'mc-h' }, h('span', null, '用量')),
        u ? line('本会话', { input: u.input + u.cacheRead + u.cacheWrite, output: u.output, cost: st.cost ?? 0, costUnknown: st.cost == null && u.input + u.output > 0 ? 1 : 0 }) : null,
        line('今天', td, td.sessions),
        line('最近 7 天', wk, wk.sessions))];
}
/** 运行档位：在同一套执行引擎中按性能与成本取三个平衡点，一键设好思考强度、收尾验证、flag 核验、交叉核验与并发上限。 */
export const HARNESS_MODES = [
    { id: 'lite', label: '省', name: '省钱', effort: 'low', cfg: { verifyNudge: false, flagVerify: false, crossVerify: false, maxParallelAgents: 4 }, desc: '低思考强度，不做收尾验证和 flag 核验，在线模型最多 4 个子 Agent 并行——快、省' },
    { id: 'medium', label: '衡', name: '均衡', effort: 'medium', cfg: { verifyNudge: true, flagVerify: true, crossVerify: true, maxParallelAgents: 16 }, desc: '中等思考强度，收尾验证、flag 核验、交叉核验全开，在线模型最多 16 个子 Agent 并行' },
    { id: 'heavy', label: '强', name: '全力', effort: 'xhigh', cfg: { verifyNudge: true, flagVerify: true, crossVerify: true, maxParallelAgents: 'unlimited' }, desc: '极高思考强度，验证全开，在线模型子 Agent 并发不限（本地模型自动锁定单流）——最稳最强' },
];
function activeMode(effort, cfg) {
    const norm = (c) => [c.verifyNudge !== false, c.flagVerify !== false, c.crossVerify !== false, c.maxParallelAgents || null].join();
    const cur = norm(cfg ?? {});
    return HARNESS_MODES.find(m => m.effort === (effort ?? null) && norm(m.cfg) === cur);
}
function modePicker(getEffort, onPick) {
    const desc = h('div', { class: 'hm-desc' });
    const btns = HARNESS_MODES.map(m => h('button', { class: 'hm-b', title: m.desc, onclick: () => onPick(m) }, h('b', null, m.label), h('small', null, m.name)));
    const root = h('div', { class: 'hm' }, h('div', { class: 'esl-top' }, h('span', { class: 'esl-h' }, '运行档位'), h('span', { class: 'grow' }), h('span', { class: 'esl-kbd', title: '在速度、成本与核验深度之间一键切换' }, '省 · 衡 · 强')), h('div', { class: 'hm-seg' }, ...btns), desc);
    root._sync = () => {
        const m = activeMode(getEffort(), S.config);
        btns.forEach((b, i) => b.classList.toggle('on', HARNESS_MODES[i] === m));
        desc.textContent = m ? m.desc : '自定义：当前设置和三档都不完全一样';
    };
    root._sync();
    return root;
}
/** 思考强度滑块：拖动时滑钮和渐变连续跟手，松手用弹簧吸附到最近一档。
 *  位置由 CSS 变量 --p（0~1，用 @property 注册，可以过渡）驱动，滑钮和填充永远同步；
 *  只在松手 / 键盘停下后才提交，拖动过程中不发请求。 */
export function effortSlider(cur, onPick, levels = EFFORTS) {
    const N = levels.length - 1;
    let idx = Math.max(0, levels.findIndex(e => e.id === (cur ?? null)));
    let committed = idx;
    let p = idx / N;
    const val = h('b', { class: 'esl-val' }, levels[idx].label);
    const track = h('div', { class: 'esl-track', role: 'slider', tabindex: '0', 'aria-label': '思考强度', 'aria-valuemin': '0', 'aria-valuemax': String(N) }, h('span', { class: 'esl-fill' }), h('span', { class: 'esl-dots' }), h('span', { class: 'esl-thumb' }));
    const marks = levels.map((e, i) => h('button', { class: 'esl-mark', style: `--i:${i / N}`, tabindex: '-1', title: e.id ?? '由模型决定' }, e.label));
    const setP = (v) => {
        p = v;
        track.style.setProperty('--p', v.toFixed(4));
    };
    const show = (i) => {
        if (val.textContent !== levels[i].label) {
            val.textContent = levels[i].label;
            val.classList.remove('tick');
            void val.offsetWidth;
            val.classList.add('tick');
        }
        marks.forEach((m, j) => m.classList.toggle('on', j === i));
        track.setAttribute('aria-valuenow', String(i));
        track.setAttribute('aria-valuetext', levels[i].label);
    };
    const go = (i) => {
        idx = Math.max(0, Math.min(N, i));
        track.classList.remove('drag', 'press');
        setP(idx / N);
        show(idx);
    };
    let timer = 0;
    const commit = (delay = 0) => {
        clearTimeout(timer);
        timer = setTimeout(() => {
            if (idx !== committed) {
                committed = idx;
                onPick(levels[idx].id);
            }
        }, delay);
    };
    // 指针位置 → 0~1（菜单弹出动画期间整体有缩放，按实际渲染尺寸换算）
    const posAt = (x) => {
        const r = track.getBoundingClientRect();
        const k = r.width / (track.offsetWidth || r.width);
        const th = 30 * k;
        return Math.max(0, Math.min(1, (x - r.left - th / 2) / Math.max(1, r.width - th)));
    };
    let down = false, raf = 0, nextP = p, grab = 0;
    const flush = () => {
        raf = 0;
        setP(nextP);
        show(Math.round(nextP * N));
    };
    track.addEventListener('pointerdown', (e) => {
        if (e.button !== 0)
            return;
        e.preventDefault();
        track.focus({ preventScroll: true });
        track.setPointerCapture(e.pointerId);
        down = true;
        const at = posAt(e.clientX);
        // 按在滑钮上：保持抓取点不跳；按在轨道别处：滑钮快速滑过去
        const half = 15 / Math.max(1, track.offsetWidth - 30);
        grab = Math.abs(at - p) <= half ? at - p : 0;
        track.classList.add('press');
        nextP = Math.max(0, Math.min(1, at - grab));
        flush();
    });
    track.addEventListener('pointermove', (e) => {
        if (!down)
            return;
        track.classList.add('drag');
        nextP = Math.max(0, Math.min(1, posAt(e.clientX) - grab));
        if (!raf)
            raf = requestAnimationFrame(flush);
    });
    const release = () => {
        if (!down)
            return;
        down = false;
        if (raf) {
            cancelAnimationFrame(raf);
            raf = 0;
            setP(nextP);
        }
        go(Math.round(p * N));
        commit();
    };
    track.addEventListener('pointerup', release);
    track.addEventListener('pointercancel', release);
    track.addEventListener('lostpointercapture', release);
    track.addEventListener('keydown', (e) => {
        const step = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[e.key];
        if (step)
            go(idx + step);
        else if (e.key === 'Home')
            go(0);
        else if (e.key === 'End')
            go(N);
        else
            return;
        e.preventDefault();
        e.stopPropagation();
        commit(260);
    });
    marks.forEach((m, i) => m.addEventListener('click', (ev) => {
        ev.stopPropagation();
        go(i);
        commit();
    }));
    setP(p);
    show(idx);
    const root = h('div', { class: 'esl' }, h('div', { class: 'esl-top' }, h('span', { class: 'esl-h' }, '思考强度'), val, h('span', { class: 'grow' }), h('span', { class: 'esl-kbd' }, 'Ctrl T')), track, h('div', { class: 'esl-scale' }, marks));
    /** 外部改了档位（Ctrl+T）：滑块用弹簧动画跟过去，不重复提交 */
    root._set = (id) => {
        const i = levels.findIndex(e => e.id === (id ?? null));
        if (i >= 0) {
            committed = i;
            go(i);
        }
    };
    return root;
}
const exactWindow = n => Number.isSafeInteger(n) && n > 0 ? n.toLocaleString('en-US') : '未知';
// A menu is a snapshot. Retire it on session, model or turn changes, including
// changes while the IPC calls are pending. Do not key it on streaming token use.
function metricsScope(st) {
    return JSON.stringify([st?.id, st?.provider, st?.model, st?.contextWindow, !!st?.offline, !!st?.running]);
}
function windowDetails(info, st) {
    const limits = info.limits;
    if (!limits) return null;
    const decided = limits.probed && !st?.offline;
    const row = (label, value) => h('div', { class: 'ctx-kv' }, h('span', { class: 'l' }, label), h('b', null, value));
    return h('section', { class: 'mc-sec', 'aria-label': '上下文窗口明细', style: 'overflow-wrap:anywhere' },
        h('div', { class: 'mc-h' }, '窗口明细 · tokens'),
        row('会话配置上限', limits.configured == null ? '自动' : exactWindow(limits.configured)),
        row('实例窗口', !decided ? '未确认' : limits.ambiguous ? '无法唯一确定' : exactWindow(limits.loaded)),
        decided && limits.ambiguous && limits.candidateLimit ? row('候选最小窗口', exactWindow(limits.candidateLimit)) : null,
        row(!decided ? '预计窗口' : st.running ? '本轮采用' : '最近一轮采用', exactWindow(info.window)),
        h('div', { class: 'field-hint' }, decided ? limits.reason : st?.offline ? '历史会话仅显示估计，不代表当前实例。' : '尚无本轮判定。预计值不代表实例已加载的容量。'),
        h('div', { class: 'field-hint' }, decided && (limits.loaded || limits.ambiguous)
            ? '这是会话快照。发送时可复用 60 秒内的探测结果，打开此处不会重新探测。'
            : '这是会话快照，不会修改已保存的设置。'));
}

export class Composer {
    el;
    ta = h('textarea', { rows: 1, placeholder: '让 JANUS 帮你做点什么…', 'aria-label': '输入消息' });
    atts = [];
    attsEl = h('div', { class: 'atts', hidden: true, role: 'group', 'aria-label': '待发送附件' });
    triageBarEl = h('div', { class: 'attachment-triage', hidden: true, role: 'region', 'aria-label': '附件智能分诊快捷建议', style: 'display:flex;gap:6px;flex-wrap:wrap;align-items:center;padding:4px 8px 6px' });
    inputTriageEl = h('div', { class: 'input-triage', hidden: true, role: 'region', 'aria-label': '输入内容本地即诊建议', style: 'display:flex;gap:6px;flex-wrap:wrap;align-items:center;padding:4px 8px 6px' });
    inputTriageDismissed = '';
    wfHintEl = h('div', { class: 'wf-auto-hint', hidden: true, role: 'region', 'aria-label': '智能推荐工作流' });
    wfHintEpoch = 0;
    wfHintTimer = null;
    wfDismissedText = '';
    attachmentStatus = h('div', { class: 'attachment-status hint', hidden: true, role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true', style: 'white-space:normal;overflow-wrap:anywhere;padding:6px 8px' });
    stopBtn = h('button', { class: 'stop-pill', type: 'button', title: '停止当前运行（Esc）', 'aria-label': '停止当前运行', hidden: true }, icon('stop'));
    sendBtn = h('button', { class: 'send', title: '发送' }, icon('up'));
    plusBtn = h('button', { class: 'icon-btn', title: '添加文件、引用、命令' }, icon('plus'));
    /** ↑ / ↓ 翻历史消息：当前位置（-1 = 不在翻）和翻之前输入框里的内容 */
    hi = -1;
    hiSaved = '';
    modeBtn = h('button', { class: 'cpill mode' });
    modelBtn = h('button', { class: 'cpill model' });
    compBtn = h('button', { class: 'cpill comp', hidden: true });
    /** 0.25：联网从顶栏挪到这里，和「电脑操作」并排 */
    webBtn = h('button', { class: 'cpill web' });
    /** 内部实现说明 */
    ringBtn = h('button', { class: 'cpill ring cring', hidden: true });
    /** 内部实现说明 */
    enhanceBtn = h('button', { class: 'icon-btn enhance-btn', type: 'button', hidden: true, title: '润色草稿（Ctrl+Shift+E）：让模型把这段话写清楚、补全要点，发之前你看一眼；Ctrl+Z 或「撤销」恢复原文', 'aria-label': '润色草稿' }, icon('wand'));
    enhanceNote = h('div', { class: 'enhance-note', hidden: true, role: 'status', 'aria-live': 'polite' });
    enhancing = false;
    enhanceOriginal = null;
    popup = null;
    popupEl = null;
    commands = [];
    hk;
    constructor(hk) {
        this.hk = hk;
        this.el = createComposerLayout(this);
        this.enhanceBtn.addEventListener('click', () => void (this.enhancing ? this.cancelEnhance() : this.enhance()));
        this.ta.addEventListener('input', () => {
            this.hi = -1;
            this.scheduleAutosize();
            this.updatePopup();
            this.updateSend();
            this.scheduleWfHint();
            this.refreshInputTriage();
        });
        this.ta.addEventListener('keydown', e => this.onKey(e));
        this.ta.addEventListener('paste', e => this.onPaste(e));
        this.ta.addEventListener('blur', () => setTimeout(() => this.hidePopup(), 150));
        this.stopBtn.addEventListener('click', () => this.hk.stop?.());
        this.sendBtn.addEventListener('click', () => this.onSend());
        this.modeBtn.addEventListener('click', () => this.modeMenu());
        this.compBtn.addEventListener('click', () => void this.toggleComputer());
        this.webBtn.addEventListener('click', () => void this.toggleWeb());
        this.modelBtn.addEventListener('click', () => this.modelMenu());
        this.ringBtn.addEventListener('click', () => void this.metricsMenu());
        this.plusBtn.addEventListener('click', () => this.plusMenu());
        // 拖入文件
        this.el.addEventListener('dragover', e => {
            e.preventDefault();
            this.el.classList.add('drop');
        });
        this.el.addEventListener('drop', e => {
            e.preventDefault();
            this.el.classList.remove('drop');
            void this.dropFiles([...(e.dataTransfer?.files ?? [])]);
        });
    }
    running() {
        const st = this.hk.state();
        return Boolean(st?.running || st?.workflow?.active);
    }
    focus() {
        this.ta.focus();
    }
    /**
     * 0.99.9：润色草稿。润色中输入框只读（Esc 或再点按钮取消）；结果用 insertText 换进去，所以 Ctrl+Z 能直接撤回原文；
     * 上方留一行「已润色 · 撤销」。等结果期间换了会话或草稿变了，结果丢弃，不覆盖你的输入。
     */
    async enhance() {
        const draft = this.ta.value;
        if (!draft.trim() || this.enhancing || !this.hk.enhance)
            return;
        this.enhancing = true;
        this.el.classList.add('enhancing');
        this.ta.readOnly = true;
        this.enhanceBtn.replaceChildren(h('span', { class: 'spinner' }));
        this.enhanceBtn.title = '正在润色…（Esc 或再点一下取消）';
        this.showEnhanceNote('正在润色草稿…', false);
        let r;
        try {
            r = await this.hk.enhance(draft);
        }
        catch (e) {
            this.hideEnhanceNote();
            if (!/已取消/.test(String(e?.message ?? e)))
                errorToast(e);
            return;
        }
        finally {
            this.enhancing = false;
            this.el.classList.remove('enhancing');
            this.ta.readOnly = false;
            this.enhanceBtn.replaceChildren(icon('wand'));
            this.enhanceBtn.title = '润色草稿（Ctrl+Shift+E）：让模型把这段话写清楚、补全要点，发之前你看一眼；Ctrl+Z 或「撤销」恢复原文';
        }
        if (this.ta.value !== draft)
            return this.hideEnhanceNote();
        if (!r?.changed) {
            this.hideEnhanceNote();
            return toast('草稿已经很清楚了，没有改动');
        }
        this.ta.focus();
        this.ta.select();
        // insertText 走浏览器自己的编辑历史：Ctrl+Z 一下就回到原文
        if (!document.execCommand?.('insertText', false, r.text) || this.ta.value !== r.text) {
            this.ta.value = r.text;
            this.ta.dispatchEvent(new Event('input', { bubbles: true }));
        }
        this.ta.setSelectionRange(r.text.length, r.text.length);
        this.ta.scrollTop = 0;
        this.enhanceOriginal = draft;
        this.showEnhanceNote(`已润色${r.model ? ` · ${modelLabel(r.model)}` : ''}，看一眼再发`, true);
    }
    cancelEnhance() {
        if (this.enhancing)
            void this.hk.enhanceCancel?.();
    }
    showEnhanceNote(text, undoable) {
        clear(this.enhanceNote, icon('wand'), h('span', { class: 'en-t' }, text), undoable ? h('button', { class: 'link en-undo', type: 'button', onclick: () => this.undoEnhance() }, '撤销') : null, undoable ? h('button', { class: 'icon-btn sm en-x', type: 'button', title: '收起', 'aria-label': '收起', onclick: () => this.hideEnhanceNote() }, icon('x')) : null);
        this.enhanceNote.hidden = false;
    }
    hideEnhanceNote() {
        this.enhanceNote.hidden = true;
        this.enhanceOriginal = null;
    }
    undoEnhance() {
        const orig = this.enhanceOriginal;
        this.hideEnhanceNote();
        if (orig == null)
            return;
        this.ta.focus();
        this.ta.select();
        if (!document.execCommand?.('insertText', false, orig) || this.ta.value !== orig) {
            this.ta.value = orig;
            this.ta.dispatchEvent(new Event('input', { bubbles: true }));
        }
    }
    setText(text, atts = []) {
        if (this.enhancing)
            this.cancelEnhance();
        this.hideEnhanceNote();
        this.ta.value = text;
        this.atts = atts;
        const attachments = this.attachmentStates?.get(this.atts);
        if (attachments)
            attachments.saved = false;
        this.hi = -1;
        this.wfDismissedText = '';
        this.renderAtts();
        this.autosize();
        this.updateSend();
        this.scheduleWfHint();
        this.ta.focus();
        this.ta.setSelectionRange(text.length, text.length);
    }
    scheduleWfHint() {
        clearTimeout(this.wfHintTimer);
        this.refreshInputTriage();
        if (!this.hk.runRecommendedWorkflow)
            return;
        this.wfHintTimer = setTimeout(() => void this.refreshWfHint(), 240);
    }
    refreshInputTriage() {
        if (typeof renderInputTriageBar !== 'function' || !this.inputTriageEl)
            return;
        renderInputTriageBar(this.inputTriageEl, this.ta.value, {
            dismissedText: this.inputTriageDismissed,
            onDismiss: (txt) => {
                this.inputTriageDismissed = txt;
                this.inputTriageEl.hidden = true;
                this.inputTriageEl.replaceChildren();
            },
            onReplace: (txt) => {
                this.ta.value = txt;
                this.autosize();
                this.updateSend();
                this.refreshInputTriage();
                this.ta.focus();
            },
            onAppend: (txt) => {
                const cur = this.ta.value.trim();
                this.ta.value = cur ? `${cur}\n\n${txt}` : txt;
                this.autosize();
                this.updateSend();
                this.refreshInputTriage();
                this.ta.focus();
            },
            onCopy: (txt) => {
                void navigator.clipboard?.writeText?.(txt).then(() => toast('已复制明文到剪贴板', 'ok')).catch(() => {});
            },
            onOpenCodec: (txt) => {
                if (typeof openCodecModal === 'function') {
                    openCodecModal(txt, {
                        fillComposer: (val) => {
                            const cur = this.ta.value.trim();
                            this.ta.value = cur ? `${cur}\n${val}` : val;
                            this.autosize();
                            this.updateSend();
                            this.ta.focus();
                        },
                    });
                }
            },
        });
    }
    clearWfHint() {
        clearTimeout(this.wfHintTimer);
        this.wfHintEpoch++;
        this.wfHintEl.hidden = true;
        this.wfHintEl.replaceChildren();
        if (!this.ta.value.trim()) {
            this.inputTriageDismissed = '';
            this.refreshInputTriage();
        }
    }
    currentModelIsLocal() {
        const st = this.hk.state();
        const ho = st ? null : effectiveHomeOptions(S.homeOptions, S.config, S.prefs);
        const pname = st?.provider || ho?.provider || S.config?.provider;
        const p = S.config?.profiles?.find(x => x.name === pname);
        if (!p)
            return false;
        if (p.integration === 'strata' || p.integration === 'basalt')
            return true;
        return Boolean(p.authOptional && /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(String(p.baseURL ?? '').trim()));
    }
    async refreshWfHint() {
        const raw = this.ta.value;
        const text = raw.trim();
        const st = this.hk.state();
        if (!this.hk.runRecommendedWorkflow || S.prefs?.autoWorkflowHint === false || st?.workflow?.active || text.length < 4 || text.startsWith('/') || text === this.wfDismissedText) {
            this.clearWfHint();
            return;
        }
        const epoch = ++this.wfHintEpoch;
        try {
            const wmode = S.prefs?.workspaceMode || 'work';
            const wdom = S.prefs?.workDomain || 'auto';
            const localNow = this.currentModelIsLocal();
            const chat = wmode === 'chat';
            // A sampled request can reverse its meaning and silently truncate the
            // prefilled form. Above the form limit leave the original composer alone.
            if (chat && raw.length > 16000) {
                this.clearWfHint();
                return;
            }
            const sample = chat ? raw : text.length <= 3000 ? text : text.slice(0, 2000) + '\n' + text.slice(-1000);
            const cwd = this.hk.cwd(), location = JSON.stringify(cwd), session = S.current, screen = S.screen;
            const current = () => epoch === this.wfHintEpoch && this.ta.value === raw &&
                (S.prefs?.workspaceMode || 'work') === wmode && (S.prefs?.workDomain || 'auto') === wdom &&
                S.screen === screen && S.current === session &&
                JSON.stringify(this.hk.cwd()) === location && S.prefs?.autoWorkflowHint !== false && !this.hk.state()?.workflow?.active;
            const hits = await call('workflows.recommend', cwd, sample, wmode, localNow, wdom);
            if (!current()) {
                if (epoch === this.wfHintEpoch) this.clearWfHint();
                return;
            }
            const open = rec => {
                if (!current()) {
                    if (epoch === this.wfHintEpoch) this.clearWfHint();
                    this.scheduleWfHint();
                    return;
                }
                // The router trims for matching. Preserve indentation and blank
                // lines when the daily template takes the whole draft as input.
                const field = rec.id === 'daily-doc-polish' ? '内容'
                    : ['daily-plan-text', 'daily-plan-organize'].includes(rec.id) ? '任务' : null;
                if (chat && field && rec.inputs?.[field] === text && raw !== text)
                    rec = { ...rec, inputs: { ...rec.inputs, [field]: raw } };
                this.hk.runRecommendedWorkflow?.(rec, current);
            };
            if (!Array.isArray(hits) || !hits.length) {
                this.clearWfHint();
                return;
            }
            const top = hits[0];
            const alt = hits[1];
            const badge = top.category === 'daily'
                ? { cls: 'mode-chat', label: 'Chat 日常' }
                : top.category === 'forensics'
                    ? { cls: 'cat-forensics', label: 'Work 取证' }
                    : top.category === 'security'
                        ? { cls: 'cat-security', label: 'Work 攻防' }
                        : { cls: 'cat-coding', label: 'Work 编程' };
            this.wfHintEl.replaceChildren(...[
                icon('spark', 'wf-ah-ic'),
                h('span', { class: 'wf-ah-lbl' }, '匹配工作流'),
                h('span', { class: `badge ${badge.cls}` }, badge.label),
                h('b', { class: 'wf-ah-name', title: top.reason }, top.name),
                localNow && top.localFriendly ? h('span', { class: 'badge accent', title: '当前为本机模型，该工作流已做轻量小步适配' }, '本地友好') : null,
                h('span', { class: 'grow' }),
                alt ? h('button', {
                    class: 'btn sm ghost wf-ah-alt',
                    type: 'button',
                    title: alt.reason,
                    onclick: () => open(alt),
                }, alt.name) : null,
                h('button', {
                    class: 'btn sm primary wf-ah-go',
                    type: 'button',
                    title: top.reason,
                    onclick: () => open(top),
                }, icon(chat ? 'edit' : 'play'), chat ? '查看并填写' : '一键启动'),
                h('button', {
                    class: 'icon-btn sm wf-ah-x',
                    type: 'button',
                    title: '忽略本次推荐',
                    'aria-label': '忽略本次工作流推荐',
                    onclick: () => {
                        this.wfDismissedText = text;
                        this.clearWfHint();
                    },
                }, icon('x')),
            ].filter(Boolean));
            this.wfHintEl.hidden = false;
        }
        catch {
            if (epoch === this.wfHintEpoch)
                this.clearWfHint();
        }
    }
    /** 切换会话时：取出当前草稿（输入框清空），之后用 restore 放回 */
    takeDraft() {
        const d = { text: this.ta.value, atts: this.atts };
        const attachments = this.attachmentStates?.get(this.atts);
        if (attachments)
            attachments.saved = true;
        this.ta.value = '';
        this.atts = [];
        this.hi = -1;
        this.clearWfHint();
        this.hidePopup();
        this.renderAtts();
        this.autosize();
        this.updateSend();
        return d.text.trim() || d.atts.length || attachments?.pending || attachments?.batches?.some(batch => batch.failed.length) ? d : null;
    }
    restore(d) {
        this.ta.value = d?.text ?? '';
        this.atts = d?.atts ?? [];
        const attachments = this.attachmentStates?.get(this.atts);
        if (attachments)
            attachments.saved = false;
        this.hi = -1;
        this.renderAtts();
        requestAnimationFrame(() => this.autosize());
        this.updateSend();
    }
    /** ↑ / ↓：输入框为空（或正在翻历史）时翻出之前发过的消息 */
    browseHistory(dir) {
        const list = this.hk.history();
        if (!list.length)
            return false;
        if (this.hi < 0) {
            if (dir === 1 || this.ta.value.trim() || this.atts.length)
                return false;
            this.hiSaved = this.ta.value;
        }
        const next = this.hi < 0 ? list.length - 1 : this.hi + (dir === -1 ? -1 : 1);
        if (next >= list.length) {
            this.hi = -1;
            this.ta.value = this.hiSaved;
        }
        else {
            this.hi = Math.max(0, next);
            this.ta.value = list[this.hi];
        }
        this.autosize();
        this.updateSend();
        const end = this.ta.value.length;
        this.ta.setSelectionRange(end, end);
        return true;
    }
    insert(text) {
        const { selectionStart: s, selectionEnd: e, value } = this.ta;
        this.ta.value = value.slice(0, s) + text + value.slice(e);
        this.ta.selectionStart = this.ta.selectionEnd = s + text.length;
        this.autosize();
        this.updateSend();
        this.ta.focus();
    }
    /** 在光标处插入 @路径（带空格的路径加引号） */
    mention(p) {
        const ref = /\s/.test(p) ? `@"${p}"` : `@${p}`;
        const before = this.ta.value.slice(0, this.ta.selectionStart);
        this.insert(`${before && !/\s$/.test(before) ? ' ' : ''}${ref} `);
    }
    addAttachments(list, target = this.atts) {
        for (const item of list) {
            // Import recovery metadata is renderer-private, never a message attachment.
            const { retrySource: _retrySource, ...a } = item;
            if (a.error)
                continue;
            if (a.image || a.text !== undefined)
                target.push(a);
            else {
                const file = pathAttachment(a);
                if (file)
                    target.push(file);
            }
        }
        if (target === this.atts) {
            this.renderAtts();
            this.updateSend();
        }
    }
    pendingAttachments() {
        return this.attachmentStates?.get(this.atts)?.pending ?? 0;
    }
    failedAttachments() {
        return this.attachmentStates?.get(this.atts)?.batches.reduce((count, batch) => count + batch.failed.length, 0) ?? 0;
    }
    mismatchedAttachments() {
        const state = this.attachmentStates?.get(this.atts);
        return Boolean(state && this.atts.length && state.loc !== this.hk.cwd());
    }
    currentAttachmentState(state, checkLoc = true) {
        return this.atts === state.atts && this.attachmentStates?.get(this.atts) === state && (!checkLoc || this.hk.cwd() === state.loc);
    }
    async attachmentTask(work, { label = '添加文件', files = null } = {}) {
        this.attachmentStates ??= new WeakMap();
        let state = this.attachmentStates.get(this.atts);
        const loc = this.hk.cwd();
        if (state && state.loc !== loc && (state.pending || state.atts.length || state.batches.some(batch => batch.failed.length))) {
            toast('草稿仍有原项目的附件，请切回原项目，或先取消等待并移除这些附件/失败项。');
            this.renderAttachmentStatus();
            return;
        }
        if (!state || state.loc !== loc) {
            state = { atts: this.atts, loc, pending: 0, saved: false, batches: [] };
            this.attachmentStates.set(this.atts, state);
        }
        const batch = { label, pending: files?.length ?? null, prepared: 0, failed: [], running: true, cancelled: false, file: files?.[0] };
        state.batches.push(batch);
        // Unresolved failures must not be evicted to silently bypass the send guard.
        const finished = state.batches.filter(item => !item.running && !item.failed.length);
        if (finished.length > 8)
            state.batches = state.batches.filter(item => item.running || item.failed.length || finished.slice(-8).includes(item));
        state.pending++;
        const cancelled = new Promise(resolve => { batch.cancelWait = resolve; });
        this.updateSend();
        this.renderAttachmentStatus();
        try {
            // IPC cannot be interrupted here. Cancellation releases this wait only;
            // every result boundary below discards work from a cancelled batch.
            await Promise.race([work(state, batch), cancelled]);
        }
        catch (error) {
            this.attachmentFailure(state, batch, batch.file ?? { name: label }, error);
        }
        finally {
            state.pending--;
            batch.running = false;
            batch.pending = 0;
            batch.cancelWait = null;
            if (this.atts === state.atts) {
                this.updateSend();
                this.renderAttachmentStatus();
            }
        }
    }
    attachmentFailure(state, batch, file, error, retry = null) {
        if (batch.cancelled)
            return;
        const reason = String(error?.message ?? error ?? '附件读取失败').slice(0, 300);
        const source = typeof file?.retrySource?.path === 'string' && file.retrySource.path
            ? { kind: 'path', path: file.retrySource.path } : retry ?? { kind: 'pick' };
        batch.failed.push({ name: attachmentLabel(file), reason, retry: source, retrying: false });
        if (batch.pending !== null)
            batch.pending = Math.max(0, batch.pending - 1);
        errorToast(new Error(`${attachmentLabel(file)}：${reason}`));
        if (state.atts === this.atts)
            this.renderAttachmentStatus();
    }
    commitAttachments(state, list, batch, retry = null) {
        if (batch.cancelled)
            return;
        if (!list.length) {
            batch.pending = 0;
            return;
        }
        if (state.atts === this.atts) {
            if (state.loc !== this.hk.cwd())
                throw new Error('添加附件期间项目已切换，请在目标项目重新添加文件');
        }
        else if (!state.saved)
            throw new Error('添加附件期间草稿已替换，请重新添加文件');
        const ready = [];
        for (const attachment of list) {
            if (attachment.error)
                this.attachmentFailure(state, batch, attachment, attachment.error, retry);
            else if (attachment.image) {
                try {
                    const image = imageFromDataUrl(`data:${attachment.image.media_type};base64,${attachment.image.data}`);
                    ready.push({ ...attachment, image });
                }
                catch (error) {
                    this.attachmentFailure(state, batch, attachment, error, retry);
                }
            }
            else
                ready.push(attachment);
        }
        const before = state.atts.length;
        this.addAttachments(ready, state.atts);
        batch.prepared += state.atts.length - before;
        batch.pending = batch.pending === null ? 0 : Math.max(0, batch.pending - ready.length);
        if (state.atts === this.atts)
            this.renderAttachmentStatus();
        else if (ready.length)
            toast('附件已保留在原会话草稿中');
    }
    cancelAttachmentBatch(state, batch) {
        if (!this.currentAttachmentState(state, false) || !batch.running || batch.cancelled)
            return;
        batch.cancelled = true;
        batch.abortRead?.();
        batch.cancelWait?.();
        this.renderAttachmentStatus();
    }
    dismissAttachmentFailure(state, batch, failure) {
        if (!this.currentAttachmentState(state, false) || failure.retrying)
            return;
        const index = batch.failed.indexOf(failure);
        if (index >= 0) batch.failed.splice(index, 1);
        this.renderAttachmentStatus();
        this.updateSend();
    }
    async retryAttachment(state, batch, failure) {
        if (!this.currentAttachmentState(state) || failure.retrying || !batch.failed.includes(failure))
            return;
        failure.retrying = true;
        this.renderAttachmentStatus();
        try {
            await this.attachmentTask(async (origin, attempt) => {
                const source = failure.retry;
                try {
                    let list;
                    if (source?.kind === 'path') list = await call('files.fromPaths', origin.loc, [source.path]);
                    else if (source?.kind === 'image') list = [await this.readImageFile(source.file, attempt)];
                    else list = await call('files.pick', origin.loc);
                    if (attempt.cancelled || !list.length)
                        return; // Cancelling a picker/retry keeps the original failed item.
                    this.commitAttachments(origin, list, attempt, source);
                    const index = batch.failed.indexOf(failure);
                    if (index >= 0) batch.failed.splice(index, 1);
                }
                catch (error) {
                    if (attempt.cancelled)
                        return;
                    failure.reason = String(error?.message ?? error ?? '附件读取失败').slice(0, 300);
                    errorToast(new Error(`${failure.name}：${failure.reason}`));
                }
            }, { label: `${failure.retry?.kind === 'pick' ? '重新选择' : '重试'} ${failure.name}`, files: [failure] });
        }
        finally {
            failure.retrying = false;
            if (this.atts === state.atts) {
                this.renderAttachmentStatus();
                this.updateSend();
            }
        }
    }
    renderAttachmentStatus() {
        if (!this.attachmentStatus)
            return;
        const state = this.attachmentStates?.get(this.atts);
        const batches = state?.batches.filter(batch => batch.running || batch.prepared || batch.failed.length || batch.cancelled) ?? [];
        this.attachmentStatus.hidden = !batches.length;
        if (!batches.length) {
            this.attachmentStatus.replaceChildren();
            return;
        }
        const waiting = batches.filter(batch => batch.running && batch.pending === null).length;
        const pending = batches.reduce((count, batch) => count + (batch.running ? batch.pending ?? 0 : 0), 0);
        const summary = `本地读取，不是网络上传 · 待处理：${pending} 个文件${waiting ? `；另有 ${waiting} 批等待文件选择或读取结果` : ''} · 已准备：${this.atts.length} 个${this.failedAttachments() ? ' · 有失败项，请重试或移除后发送' : ''}${state.loc !== this.hk.cwd() ? ' · 原项目附件，重试需切回原项目' : ''}`;
        this.attachmentStatus.replaceChildren(h('div', null, summary), ...batches.map(batch => h('div', null,
            `${batch.label}：${batch.cancelled ? '已取消等待（晚到结果不加入） · ' : batch.running ? '处理中 · ' : ''}已准备 ${batch.prepared} · 失败 ${batch.failed.length}`,
            batch.running && !batch.cancelled ? h('button', { class: 'btn sm attachment-cancel', type: 'button', title: '取消本批等待；已开始的主进程解析不保证中断，已准备附件保留', onclick: () => this.cancelAttachmentBatch(state, batch) }, '取消等待') : null,
            ...batch.failed.map(file => h('div', { class: 'attachment-failure', style: 'padding-left:8px' }, `${file.name}：${file.reason}`,
                h('button', { class: 'btn sm attachment-retry', type: 'button', disabled: file.retrying || !this.currentAttachmentState(state), onclick: () => void this.retryAttachment(state, batch, file) }, file.retrying ? '重试中…' : file.retry?.kind === 'pick' ? '重新选择' : '重试'),
                h('button', { class: 'btn sm attachment-dismiss', type: 'button', disabled: file.retrying, title: '只移除这个未准备成功的项目，保留已成功的附件', onclick: () => this.dismissAttachmentFailure(state, batch, file) }, '移除失败项'))))));
    }
    async refreshCommands() {
        const cwd = this.hk.cwd();
        const ticket = this.commandRequest = {};
        const current = () => ticket === this.commandRequest && cwd === this.hk.cwd();
        const extra = [
            { name: 'team', description: '多智能体协作团队（无参打开工作台 Alt+T；/team <目标> 直接建团自动拆解 DAG 并全自动跑完）' },
            { name: 'ralph', description: 'Ralph 全自主多轮纠错（/ralph <目标> [--check "npm test"] [--rounds 5] 直接开跑；/ralph stop 停止）' },
            { name: 'trajectory', description: '打开 DeepSeek Harness 执行轨迹时间线、KV 缓存统计、轮次分叉与插件内核（Alt+J）' },
            { name: 'fork-agent', description: '上下文继承式派生子代理（subagent_fork · /fork-agent <任务描述>）' },
            { name: 'agents', description: '打开子 Agent 直接对话抽屉（实时插话与需求细化 · Alt+A）' },
            { name: 'deliverables', description: '查看本会话真实交付物清单与磁盘/验证核对（零开销）' },
            { name: 'shield', description: 'AgentShield 安全姿态评分与 MCP 指纹钉扎管理' },
            { name: 'defense', description: '双层抗 AI 渗透防御工作台（前置欺骗 · 自适应 WAF · 覆盖率 ∀）' },
            { name: 'instincts', description: '查看、强化或清理当前工作区的程序性本能记忆' },
            { name: 'race', description: '同题多路/多模型并发竞速夺旗（首旗自动取消冗余轨道 · /race <目标>）' },
            { name: 'skill-doctor', description: '零开销静态体检全部 SKILL.md（缺头/重名/过长/断链/可疑指令）' },
            { name: 'java-audit', description: 'Java / Spring / MyBatis 白盒证据审计工作台（15 类预筛 · 锚点核验 · Gap 门禁 · 盲审）' },
            { name: 'persona', description: '查看或开关 JANUS 专属 CTF 攻防专家人格（攻防场景自动套用 v3.0 工程化总控与答题模板）' },
            { name: 'env', description: '本机融合环境驾驶舱（Windows 120+ 工具链 · GPU/显存 · WSL2 代理 · 逆向 MCP · Muteki）' },
            { name: 'muteki', description: 'Muteki 编排与 Harness 工作台（janus.muteki.handoff/v1 生成 · 零密钥合规校验 · Docker 速查）' },
            { name: 'codec', description: '随手编解码、经典密码与熵值工作台（0ms 零 LLM · Magic · Base58/Morse · 单/多字节 XOR · Caesar · 香农熵）' },
        ];
        try {
            const list = await call('commands.list', cwd);
            if (!current()) return;
            const base = Array.isArray(list) ? list : [];
            const seen = new Set(base.map(c => c?.name));
            this.commands = [...base, ...extra.filter(c => !seen.has(c.name))];
        }
        catch {
            if (current()) this.commands = extra;
        }
    }
    /** 状态变化时更新工具栏 */
    /** 联网：没有会话时按首屏暂存选项或设置里「新会话默认联网」显示，点了只更新当前选项（不丢草稿） */
    async toggleWeb() {
        const st = this.hk.state();
        const ho = st ? null : effectiveHomeOptions(S.homeOptions, S.config, S.prefs);
        const on = st ? Boolean(st.web) : Boolean(ho.web);
        try {
            await this.hk.setOptions({ web: !on });
        }
        catch (e) {
            errorToast(e);
        }
    }
    computerSaving = false;
    async toggleComputer() {
        if (S.boot.platform !== 'win32' || this.computerSaving || remoteComputerSession(this.hk.state(), this.hk.cwd?.()))
            return;
        this.computerSaving = true;
        this.sync();
        try {
            S.prefs = await call('prefs.set', { computer: !S.prefs.computer });
            emit('prefs');
        }
        catch {
            toast('电脑操作开关未保存，请在设置中重试。', 'error');
        }
        finally {
            this.computerSaving = false;
            this.sync();
        }
    }
    syncSig = '';
    sync() {
        const st = this.hk.state();
        const ho = st ? null : effectiveHomeOptions(S.homeOptions, S.config, S.prefs);
        const running = Boolean(st?.running);
        const mode = MODES.find(m => m.id === (st?.mode ?? ho?.mode ?? S.config?.permissionMode ?? S.prefs.defaultMode)) ?? MODES[0];
        const def = S.config?.profiles.find(p => p.name === S.config?.provider)?.model;
        const eff = sessionEfforts(st ?? ho).find(e => e.id === ((st ?? ho)?.effort ?? null)) ?? EFFORTS[0];
        // 0.80 UI：默认 Standard 档不再占位显示，只有 Fast 才单独标出（详情仍在悬停提示和模型菜单里）
        const fast = (st ? st.serviceTier : ho?.serviceTier) === 'priority';
        const webOn = st ? Boolean(st.web) : Boolean(ho?.web);
        const remote = remoteComputerSession(st, this.hk.cwd?.());
        const compOn = S.boot.platform === 'win32' && !remote && Boolean(S.prefs.computer);
        const dom = S.prefs?.workDomain || 'auto';
        const wmode = S.prefs?.workspaceMode || 'work';
        const model = st?.model ?? ho?.model ?? def ?? '';
        const provKey = st?.provider ?? ho?.provider ?? '';
        const busyNow = this.running();
        const sig = `${running ? 1 : 0}|${busyNow ? 1 : 0}|${mode.id}|${provKey}|${model}|${eff.id ?? ''}|${fast ? 1 : 0}|${webOn ? 1 : 0}|${compOn ? 1 : 0}|${remote ? 1 : 0}|${this.computerSaving ? 1 : 0}|${dom}|${wmode}|${st ? 1 : 0}`;
        if (sig !== this.syncSig) {
            this.syncSig = sig;
            this.modeBtn.className = `cpill mode mode-${mode.id}`;
            this.modeBtn.replaceChildren(icon(mode.icon), h('span', null, mode.short), icon('down', 'down'));
            this.modeBtn.disabled = running;
            this.modeBtn.title = running ? '运行中不能切换，等这一轮结束' : `权限模式：${mode.desc}（Shift+Tab 切换）`;
            clear(this.modelBtn, h('span', null, modelLabel(model)), eff.id ? h('span', { class: 'eff' }, eff.label) : null, fast ? h('span', { class: 'eff tier-fast' }, 'Fast') : null, icon('down', 'down'));
            this.modelBtn.title = `模型：${model || '未设置'}${eff.id ? ` · 思考力度 ${eff.label}` : ''} · ${fast ? 'Fast' : 'Standard'}`;
            this.webBtn.className = `cpill web ${webOn ? 'on' : ''}`;
            clear(this.webBtn, icon('globe'), h('span', { class: 'lbl' }, '联网'), webOn ? h('i', { class: 'cap-dot', 'aria-hidden': 'true' }) : null);
            this.webBtn.title = webOn ? '联网：开（搜索、抓取网页）。点击关闭' : '联网：关。点击开启';
            this.webBtn.setAttribute('aria-pressed', String(webOn));
            if (S.boot.platform === 'win32') {
                this.compBtn.hidden = false;
                this.compBtn.disabled = remote || this.computerSaving;
                this.compBtn.setAttribute('aria-label', remote ? '电脑操作，SSH 会话不可用' : '电脑操作');
                this.compBtn.setAttribute('aria-busy', String(this.computerSaving));
                this.compBtn.setAttribute('aria-pressed', String(compOn));
                this.compBtn.className = `cpill comp ${compOn ? 'on' : ''}`;
                // DOM 的 replaceChildren 会把 null 变成文字 "null"（之前关着时显示"电脑 null"），只传实际节点
                this.compBtn.replaceChildren(...[icon('monitor'), h('span', { class: 'lbl' }, '电脑'), compOn ? h('i', { class: 'cap-dot', 'aria-hidden': 'true' }) : null].filter(Boolean));
                this.compBtn.title = remote ? 'SSH 会话无法操作本机桌面，请切换到本机项目。'
                    : this.computerSaving ? '正在保存电脑操作设置…'
                    : compOn ? '电脑操作已开启。点击关闭并清除本机会话授权。按 Ctrl+K 搜「电脑操作」可自检。'
                    : '点击开启所有本机会话的电脑操作。按 Ctrl+K 搜「电脑操作」可自检。';
            }
            else {
                this.compBtn.hidden = true;
            }
            const idlePlaceholder = wmode === 'chat'
                ? '写邮件、改周报、转 PPT、总结网页或分析表格…'
                : dom === 'coding'
                    ? '描述需求、Bug、重构或代码审计…（优先 RepoMap + Hashline + 实跑验证）'
                    : dom === 'security'
                        ? '输入 CTF、渗透测试、AWD 防守或逆向目标…（可用 /scope 设定授权靶标范围）'
                        : dom === 'forensics'
                            ? '指定检材路径（E01/内存/PCAP/手机/数据库）或案件目标…（已开启原始检材只读保全）'
                            : '让 JANUS 帮你做点什么…（编程 · 电子取证 · 攻防 CTF）';
            this.ta.placeholder = !st ? idlePlaceholder : busyNow ? '运行中 · ' + (S.prefs.sendKey === 'ctrl-enter' ? 'Ctrl+Enter' : 'Enter') + ' 加入消息队列…' : '回复 JANUS…';
        }
        this.syncRing(st);
        this.updateSend();
    }
    /** 发送键：有内容就入队；输入框空而队列里有消息就把队列发出去；都空且运行中则停止 */
    onSend() {
        if (this.pendingAttachments() || this.failedAttachments() || this.mismatchedAttachments())
            return this.running() ? this.hk.stop() : this.submit();
        if (this.ta.value.trim() || this.atts.length)
            return this.submit();
        if (this.hk.queueLen?.())
            return this.hk.flushQueue();
        if (this.running())
            this.hk.stop();
    }
    updateSend() {
        const running = this.running();
        const pending = this.pendingAttachments();
        const failed = this.failedAttachments();
        const mismatched = this.mismatchedAttachments();
        const hasText = Boolean(this.ta.value.trim() || this.atts.length);
        const qlen = this.hk.queueLen?.() ?? 0;
        // 有内容：运行中进队列、空闲直接发；无内容：队列里有就立刻发（再按一次 Enter）、运行中停止
        const mode = pending || failed || mismatched ? (running ? 'stop' : 'loading') : hasText ? (running ? 'enqueue' : 'send') : qlen ? 'sendq' : running ? 'stop' : 'none';
        if (this.sendMode !== mode || !this.sendBtn.firstChild)
            this.sendBtn.replaceChildren(icon(mode === 'stop' ? 'stop' : 'up'));
        this.sendMode = mode;
        this.sendBtn.className = `send ${mode === 'stop' ? 'stop' : ''} ${mode === 'sendq' ? 'sendq' : ''}`;
        const key = S.prefs.sendKey === 'ctrl-enter' ? 'Ctrl+Enter' : 'Enter';
        const queueAction = this.hk.state()?.workflow?.active ? '工作流结束后可发送队列'
            : this.hk.queueManual?.() ? '仅提交队首一条' : running ? '将队列补充到本轮' : '发送首条，后续逐轮接续';
        this.sendBtn.title = pending || failed || mismatched ? (running ? '停止当前运行（草稿中的附件保留）' : pending ? '正在读取附件，完成后再发送' : mismatched ? '附件属于原项目，请切回原项目或移除附件后再发送' : '有失败附件，请重试或移除失败项后再发送') : mode === 'enqueue' ? '加入消息队列（' + key + '）'
            : mode === 'sendq' ? queueAction + '（' + key + '）'
                : mode === 'stop' ? '停止（Esc）'
                    : '发送（' + key + '）';
        this.sendBtn.disabled = mode === 'none' || Boolean((pending || failed || mismatched) && !running);
        if (this.stopBtn)
            this.stopBtn.hidden = !(running && mode !== 'stop');
        // 0.99.9：润色按钮只在有字时出现；输入框清空（发出去了）就收起「已润色」那一行
        const typed = Boolean(this.ta.value.trim());
        this.enhanceBtn.hidden = !this.hk.enhance || (!typed && !this.enhancing);
        if (!typed && !this.enhancing && !this.enhanceNote.hidden)
            this.hideEnhanceNote();
    }
    autosizeRaf = 0;
    autosizeMaxed = false;
    scheduleAutosize() {
        const len = this.ta.value.length;
        const maxH = Math.floor(window.innerHeight * 0.4);
        // 内部实现说明
        if (this.autosizeMaxed && len > 2000 && this.ta.style.height === `${maxH}px`)
            return;
        if (this.autosizeRaf)
            return;
        this.autosizeRaf = requestAnimationFrame(() => {
            this.autosizeRaf = 0;
            this.autosize();
        });
    }
    autosize() {
        const maxH = Math.floor(window.innerHeight * 0.4);
        this.ta.style.height = 'auto';
        const h = Math.min(this.ta.scrollHeight, maxH);
        this.ta.style.height = `${h}px`;
        this.autosizeMaxed = this.ta.scrollHeight >= maxH;
    }
    submit() {
        if (this.pendingAttachments()) {
            toast('正在读取附件，请等待完成后再发送');
            return;
        }
        if (this.failedAttachments()) {
            toast('有文件未准备成功，请重试或移除失败项后再发送');
            return;
        }
        if (this.mismatchedAttachments()) {
            toast('附件属于原项目，请切回原项目或移除附件后再发送');
            return;
        }
        const text = this.ta.value.trim();
        if (!text && !this.atts.length)
            return;
        const atts = this.atts;
        this.ta.value = '';
        this.atts = [];
        this.wfDismissedText = '';
        this.clearWfHint();
        this.renderAtts();
        this.autosize();
        this.updateSend();
        this.hidePopup();
        // 空闲时直接发送；只有运行中才先进消息队列（可编辑后再发）
        if (this.running())
            this.hk.enqueue(text, atts);
        else
            this.hk.send(text, atts);
    }
    onKey(e) {
        // 0.99.9：Ctrl+Shift+E 润色；润色中 Esc 只取消润色，不去停当前任务
        if (e.ctrlKey && e.shiftKey && !e.altKey && (e.key === 'E' || e.key === 'e') && !e.isComposing) {
            e.preventDefault();
            return void (this.enhancing ? this.cancelEnhance() : this.enhance());
        }
        if (this.enhancing && e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            return this.cancelEnhance();
        }
        if (this.popup && this.popupEl) {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                this.popup.sel = (this.popup.sel + (e.key === 'ArrowDown' ? 1 : -1) + this.popup.items.length) % this.popup.items.length;
                return this.drawPopup();
            }
            if ((e.key === 'Enter' || e.key === 'Tab') && !e.isComposing && this.popup.items.length) {
                const it = this.popup.items[this.popup.sel];
                const typed = this.ta.value.slice(this.popup.start, this.ta.selectionStart);
                // 已经完整输入了选中项（如 @hello.txt、/compact）：回车直接发送，不用再按一次
                if (e.key === 'Enter' && it.value.trim() === typed)
                    this.hidePopup();
                else {
                    e.preventDefault();
                    return this.choose(it);
                }
            }
            if (e.key === 'Escape') {
                e.preventDefault();
                return this.hidePopup();
            }
        }
        if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.isComposing) {
            if (this.pendingAttachments() || this.failedAttachments()) {
                toast('请先完成附件读取，或重试/移除失败项，再编辑队列或历史输入');
                return;
            }
            // 内部实现说明
            if (e.key === 'ArrowUp' && this.hi < 0 && !this.ta.value && !this.atts.length) {
                const q = this.hk.editLastQueued?.();
                if (q) {
                    e.preventDefault();
                    this.setText(q.text, q.atts ?? []);
                    return;
                }
            }
            const pos = this.ta.selectionStart;
            const v = this.ta.value;
            const atEdge = e.key === 'ArrowUp' ? !v.slice(0, pos).includes('\n') : !v.slice(this.ta.selectionEnd).includes('\n');
            if ((this.hi >= 0 ? atEdge : !v) && this.browseHistory(e.key === 'ArrowUp' ? -1 : 1)) {
                e.preventDefault();
                return;
            }
        }
        if (e.key === 'Tab' && e.shiftKey) {
            e.preventDefault();
            const st = this.hk.state();
            if (!st?.running) {
                const ho = st ? null : effectiveHomeOptions(S.homeOptions, S.config, S.prefs);
                const curMode = st?.mode ?? ho?.mode ?? S.config?.permissionMode ?? S.prefs?.defaultMode ?? 'ask';
                const i = Math.max(0, MODES.findIndex(m => m.id === curMode));
                void this.setMode(MODES[(i + 1) % MODES.length].id);
            }
            return;
        }
        if (e.key === 'Escape' && this.running()) {
            e.preventDefault();
            this.hk.stop();
            return;
        }
        if ((e.ctrlKey || e.metaKey) && (e.key === 't' || e.key === 'T') && !e.isComposing) {
            e.preventDefault();
            const st = this.hk.state();
            const ho = st ? null : effectiveHomeOptions(S.homeOptions, S.config, S.prefs);
            const cur = st ? st.effort ?? null : ho?.effort ?? null;
            const pool = sessionEfforts(st ?? ho).filter(x => x.id);
            const i = pool.findIndex(x => x.id === cur);
            const next = pool[(i + 1) % pool.length].id;
            void this.hk.setOptions({ effort: next }).catch(errorToast);
            document.querySelector('.esl')?._set?.(next);
            toast(`思考强度：${pool.find(x => x.id === next).label}`);
            return;
        }
        const ctrlSend = S.prefs.sendKey === 'ctrl-enter';
        if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) {
            const wantsSend = ctrlSend ? e.ctrlKey || e.metaKey : !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey;
            if (wantsSend) {
                e.preventDefault();
                if (e.repeat) return;
                if (this.pendingAttachments() || this.failedAttachments() || this.mismatchedAttachments())
                    return this.submit();
                // 输入框空、队列里有 → 再按一次 Enter 立刻发出（双击 Enter 发送）
                if (!this.ta.value.trim() && !this.atts.length && this.hk.queueLen?.())
                    this.hk.flushQueue();
                else
                    this.submit();
            }
        }
    }
    // ───────── / 和 @ 弹出列表 ─────────
    updatePopup() {
        const v = this.ta.value;
        const pos = this.ta.selectionStart;
        // 0.99.28：快路径——长输入时绝不再对整个前缀做 slice + 正则匹配
        if (pos > 0 && v[0] === '/' && pos <= 64) {
            const before = v.slice(0, pos);
            const slash = before.match(/^\/([\w.\-\u4e00-\u9fa5]*)$/);
            if (slash) {
                const items = matchSlashCommands(this.commands, slash[1]).map(c => ({ label: `/${c.name}`, desc: c.description, value: `/${c.name} ` }));
                return this.openPopup({ kind: 'slash', items, sel: 0, start: 0 });
            }
        }
        const winStart = Math.max(0, pos - 256);
        const tail = v.slice(winStart, pos);
        const atIdx = tail.lastIndexOf('@');
        if (atIdx >= 0) {
            const beforeAt = atIdx > 0 ? tail[atIdx - 1] : (winStart === 0 ? '' : v[winStart - 1]);
            if (!beforeAt || /\s/.test(beforeAt)) {
                const q = tail.slice(atIdx + 1);
                if (!/[\s@"]/.test(q)) {
                    const start = winStart + atIdx;
                    const snapEnd = pos;
                    const snapTail = tail;
                    void call('files.search', this.hk.cwd(), q).then(files => {
                        const curPos = this.ta.selectionStart;
                        if (curPos !== snapEnd || this.ta.value.slice(Math.max(0, curPos - 256), curPos) !== snapTail)
                            return;
                        this.openPopup({ kind: 'mention', items: files.map(f => ({ label: f, value: `@${f} ` })), sel: 0, start });
                    }).catch(() => { });
                    return;
                }
            }
        }
        if (this.popup)
            this.hidePopup();
    }
    openPopup(p) {
        if (!p.items.length)
            return this.hidePopup();
        this.popup = p;
        this.drawPopup();
    }
    drawPopup() {
        const p = this.popup;
        this.popupEl?.remove();
        closeMenu();
        const el = h('div', { class: 'menu', style: `width: ${Math.min(560, this.el.offsetWidth)}px` }, h('div', { class: 'mh' }, p.kind === 'slash' ? '命令' : '引用文件'), p.items.slice(0, 30).map((it, i) => h('button', { class: `mi ${i === p.sel ? 'sel' : ''}`, onmousedown: (e) => {
                e.preventDefault();
                this.choose(it);
            } }, h('span', { class: p.kind === 'mention' ? 'mono-label' : '' }, it.label), it.desc ? h('span', { class: 'd' }, it.desc) : null)));
        document.body.appendChild(el);
        const r = this.el.getBoundingClientRect();
        el.style.left = `${r.left}px`;
        el.style.top = `${Math.max(8, r.top - el.offsetHeight - 6)}px`;
        el.querySelector('.sel')?.scrollIntoView({ block: 'nearest' });
        this.popupEl = el;
    }
    hidePopup() {
        this.popup = null;
        this.popupEl?.remove();
        this.popupEl = null;
    }
    choose(it) {
        const p = this.popup;
        const v = this.ta.value;
        const pos = this.ta.selectionStart;
        this.ta.value = v.slice(0, p.start) + it.value + v.slice(pos);
        const caret = p.start + it.value.length;
        this.ta.setSelectionRange(caret, caret);
        this.hidePopup();
        this.autosize();
        this.updateSend();
        // 选中无参数的内置命令时直接执行
        if (p.kind === 'slash' && ['/doctor ', '/learn ', '/prune ', '/compact ', '/context ', '/handoff ', '/lesson ', '/worktree ', '/diff ', '/forensics ', '/undo ', '/clear ', '/memory ', '/dream ', '/progress ', '/plan ', '/init ', '/goal ', '/wf ', '/ctf ', '/wp ', '/team ', '/trajectory ', '/agents ', '/deliverables ', '/shield ', '/defense ', '/instincts ', '/skill-doctor ', '/java-audit ', '/persona ', '/env ', '/muteki ', '/codec '].includes(it.value))
            this.submit();
    }
    // ───────── 附件 ─────────
    renderAtts() {
        if (this.ocrPreview && !this.ocrPreview.current()) this.ocrPreview.close();
        this.renderAttachmentStatus();
        this.attsEl.hidden = !this.atts.length;
        this.attsEl.replaceChildren(...this.atts.map((a, i) => {
            const label = attachmentLabel(a);
            const remove = h('button', { class: 'attachment-action remove', type: 'button', title: '移除文件', 'aria-label': `移除文件：${label}`, onclick: () => {
                    this.atts.splice(i, 1);
                    this.renderAtts();
                    this.updateSend();
                } }, icon('x'));
            const openPath = attachmentOpenPath(a);
            const open = openPath ? h('button', { class: 'attachment-action open', type: 'button', title: '打开文件', 'aria-label': `打开文件：${label}`, onclick: e => {
                    e.stopPropagation();
                    void call('shell.open', openPath).catch(errorToast);
                } }, icon('external')) : null;
            const preview = h('span', { class: `attachment-preview${a.image ? ' is-image' : ''}`, 'aria-hidden': 'true' },
                a.image ? h('img', { src: imgSrc(a.image), alt: '' }) : icon('file'));
            const name = h('span', { class: 'attachment-name', title: label }, label);
            const ocr = S.boot?.platform === 'win32' ? attachmentOcrButton(this, a) : null;
            return h('div', { class: 'attachment-card', role: 'group', 'aria-label': label },
                preview,
                ocr ? h('div', { class: 'attachment-caption' }, name, ocr) : name,
                h('div', { class: 'attachment-actions' }, open, remove));
        }));
        if (typeof renderAttachmentTriageBar === 'function') {
            renderAttachmentTriageBar(this.triageBarEl, this.atts, (promptText) => {
                const cur = this.ta.value.trim();
                this.ta.value = cur ? `${cur}\n${promptText}` : promptText;
                this.autosize();
                this.updateSend();
                this.ta.focus();
            });
        }
    }
    async pick() {
        return this.attachmentTask(async (state, batch) => {
            this.commitAttachments(state, await call('files.pick', state.loc), batch);
        });
    }
    async dropFiles(files) {
        return this.attachmentTask(async (state, batch) => {
            const entries = files.map(file => ({ file, path: pathForFile(file) }));
            const paths = entries.map(entry => entry.path).filter(Boolean);
            if (paths.length) {
                try {
                    this.commitAttachments(state, await call('files.fromPaths', state.loc, paths), batch);
                }
                catch (error) {
                    for (const entry of entries.filter(entry => entry.path))
                        this.attachmentFailure(state, batch, entry.file, error, { kind: 'path', path: entry.path });
                }
            }
            for (const { file, path } of entries) {
                if (batch.cancelled)
                    return;
                if (path)
                    continue;
                try {
                    if (!file.type?.startsWith('image/'))
                        throw new Error(`无法读取文件路径：${file.name || '文件'}。请使用“添加文件”重新选择本机文件`);
                    this.commitAttachments(state, [await this.readImageFile(file, batch)], batch, { kind: 'image', file });
                }
                catch (error) {
                    this.attachmentFailure(state, batch, file, error, file.type?.startsWith('image/') ? { kind: 'image', file } : null);
                }
            }
        }, { label: '拖入文件', files });
    }
    async addImageFile(f) {
        return this.attachmentTask(async (state, batch) => {
            try {
                this.commitAttachments(state, [await this.readImageFile(f, batch)], batch, { kind: 'image', file: f });
            }
            catch (error) { this.attachmentFailure(state, batch, f, error, { kind: 'image', file: f }); }
        }, { label: '粘贴图片', files: [f] });
    }
    async readImageFile(f, batch) {
        if (f.size > 5 * 1024 * 1024)
            throw new Error('图片超过 5MB');
        const dataUrl = await new Promise((resolve, reject) => {
            const r = new FileReader();
            let settled = false;
            let timeout;
            const finish = (fn, value) => {
                if (settled)
                    return;
                settled = true;
                clearTimeout(timeout);
                if (batch) batch.abortRead = null;
                r.onload = r.onerror = r.onabort = null;
                fn(value);
            };
            r.onload = () => finish(resolve, r.result);
            r.onerror = () => finish(reject, new Error(`无法读取图片 ${f.name || ''}：${r.error?.message || '读取失败'}`));
            r.onabort = () => finish(reject, new Error(`图片读取已取消：${f.name || '图片'}`));
            if (batch) batch.abortRead = () => {
                finish(reject, new Error('已取消本批附件等待'));
                try { r.abort(); } catch { }
            };
            timeout = setTimeout(() => {
                finish(reject, new Error(`图片读取超时：${f.name || '图片'}，请重试`));
                try { r.abort(); } catch { }
            }, 30_000);
            try { r.readAsDataURL(f); }
            catch (error) { finish(reject, error); }
        });
        return { name: f.name && f.name !== 'image.png' ? f.name : `截图 ${new Date().toLocaleTimeString()}.png`, image: imageFromDataUrl(dataUrl) };
    }
    onPaste(e) {
        const files = [...(e.clipboardData?.items ?? [])].filter(i => i.kind === 'file' && i.type.startsWith('image/')).map(i => i.getAsFile()).filter(Boolean);
        if (!files.length)
            return;
        e.preventDefault();
        const text = e.clipboardData?.getData?.('text/plain');
        if (text) this.insert(text);
        for (const f of files)
            void this.addImageFile(f);
    }
    // ───────── 菜单 ─────────
    async setMode(mode) {
        // An already active session mode is not a request to change a permission.
        // Never use the global default as proof that a real session is in that mode.
        const state = this.hk.state(), sid = state?.id ?? null, was = state?.mode;
        const screen = S.screen, selected = S.current, cwd = S.homeCwd;
        const onTarget = () => S.screen === screen && S.current === selected
            && (this.hk.state()?.id ?? null) === sid && (sid !== null || S.homeCwd === cwd);
        const prev = this.modeChoice;
        if (prev?.sid === sid && prev.mode === mode && prev.screen === screen
            && prev.selected === selected && (sid !== null || prev.cwd === cwd)) return;
        const choice = {sid, mode, screen, selected, cwd};
        this.modeChoice = choice;
        try {
            if (sid !== null && sid === selected && screen === 'session' && was === mode) return;
            const isCurrent = () => this.modeChoice === choice && onTarget() && this.hk.state()?.mode === was;
            if (mode === 'auto' && !seenAutoIntro()) {
                const ok = await confirmDialog({
                    title: '开启「自动模式」？',
                    message: '读文件、改项目里的文件直接做；会改东西的命令、联网、MCP 工具、项目外的文件，先由 AI 审核：它只看你说过的话和 JANUS 要做的操作（不看 JANUS 的解释和工具输出，免得被说服或被注入的内容带偏），越界或有风险的拦下，让 JANUS 换个做法。连续拦下 3 次会转为问你。\n\n危险命令和敏感文件（密钥、凭证）仍会先问你。审核也可能判断错，重要的环境请用「询问权限」。每次审核会多调用一次模型，可以在 设置 → 权限 → 自动模式 里换成更便宜的审核模型。',
                    ok: '开启',
                });
                if (!ok || !isCurrent())
                    return;
                markAutoIntro();
            }
            if (mode === 'yolo') {
                const ok = await confirmDialog({
                    title: '开启「跳过权限」？',
                    message: 'JANUS 会不经询问直接改文件、运行任何命令（rm -rf、强制推送这类危险命令仍会先问你）。只在你能随时恢复的环境里用。',
                    ok: '开启', danger: true,
                });
                if (!ok || !isCurrent())
                    return;
            }
            if (isCurrent()) await this.hk.setOptions({ mode });
        }
        catch (e) {
            errorToast(e);
        }
        finally {
            if (this.modeChoice === choice) this.modeChoice = null;
        }
    }
    modeMenu() {
        const st = this.hk.state();
        const ho = st ? null : effectiveHomeOptions(S.homeOptions, S.config, S.prefs);
        const cur = st?.mode ?? ho?.mode ?? S.config?.permissionMode ?? 'ask';
        // 自主程度刻度：从上到下越来越放手，每一档右边的格子表示放手的程度
        const dial = h('div', { class: 'dial' }, MODES.map(m => h('button', { class: `dial-row${m.id === cur ? ' on' : ''} lv-${m.level}`, onclick: () => {
                closeMenu();
                void this.setMode(m.id);
            } }, h('span', { class: 'di' }, icon(m.icon)), h('span', { class: 'dt' }, h('b', null, m.label), h('small', null, m.desc)), h('span', { class: 'meter', title: `自主程度 ${m.level}/5` }, [1, 2, 3, 4, 5].map(i => h('i', { class: i <= m.level ? 'f' : '' }))))));
        showMenu(this.modeBtn, [
            { label: '运行方案…', icon: 'sliders', desc: 'F8', sub: '权限、思考力度与队列', onClick: () => this.hk.runSetup?.() },
            { header: '自主程度 · Shift+Tab 切换' }, { node: dial },
        ], { above: true, width: 380 });
    }
    /** 0.29：把当前会话的做法总结成一个可复用的 Skill——先生成草稿，弹预览让用户看/改，确认再存（不再是黑箱直存） */
    async saveAsSkill() {
        const st = this.hk.state();
        if (!st?.id)
            return;
        toast('正在把这次的做法总结成技能…', 'info', 120000, 'mk-skill');
        let draft;
        try {
            draft = await call('skills.draftFromSession', st.id, '');
        }
        catch (e) {
            toast(String(e?.message ?? e), 'error', 6000, 'mk-skill');
            return;
        }
        toast('', 'info', 1, 'mk-skill');
        const edited = await skillPreviewDialog(draft);
        if (!edited)
            return;
        try {
            const r = await call('skills.writeDraft', edited.slug, edited.description, edited.body);
            toast(`技能「${r.slug}」已创建`, 'info', 3500, 'mk-skill');
            this.hk.openSettings('skills');
        }
        catch (e) {
            toast(String(e?.message ?? e), 'error', 6000, 'mk-skill');
        }
    }
    plusMenu() {
        showMenu(this.plusBtn, [
            { label: '添加文件或图片', icon: 'clip', onClick: () => void this.pick() },
            { label: '引用项目里的文件', icon: 'at', desc: '@', onClick: () => this.insert(this.ta.value && !/\s$/.test(this.ta.value) ? ' @' : '@') },
            { label: '命令', icon: 'cmd', desc: '/', onClick: () => {
                    if (!this.ta.value)
                        this.insert('/');
                    this.updatePopup();
                } },
            { label: '运行方案…', icon: 'sliders', desc: 'F8', onClick: () => this.hk.runSetup?.() },
            { label: '运行工作流…', icon: 'flow', desc: '/wf', onClick: () => this.hk.openWorkflowPicker?.() },
            { label: '投放新题 / 平台爬题…', icon: 'target', desc: '/ctf', onClick: () => this.hk.challengeHub?.() },
            { label: '一键导出某个题目 WP…', icon: 'book', desc: '/wp', disabled: !this.hk.state()?.id, onClick: () => this.hk.exportWp?.() },
            { label: '设定目标…', icon: 'target', desc: '/goal', onClick: () => this.hk.goal?.() },
            { label: '多智能体协作团队…', icon: 'layers', desc: 'Alt+T', disabled: !this.hk.state()?.id, onClick: () => this.hk.openTeam?.('board') },
            { label: 'Ralph 迭代纠错 / 执行轨迹…', icon: 'pulse', desc: 'Alt+J', disabled: !this.hk.state()?.id, onClick: () => this.hk.openTeam?.('trajectory') },
            ...(this.hk.canExplore?.() ? [{ label: '深度探索…', icon: 'map', onClick: () => this.hk.explore?.() }] : []),
            { sep: true },
            { label: '把这次的做法存成技能…', icon: 'book', desc: '生成可复用的 Skill', disabled: !this.hk.state()?.id, onClick: () => void this.saveAsSkill() },
        ], { above: true, width: 260 });
    }
    /** 圆环：显示当前会话已用上下文的百分比；没有会话 / 还没发过消息时显示 0% */
    syncRing(st) {
        if (this.metricsSnapshot && this.metricsSnapshot.scope !== metricsScope(st)) {
            this.metricsSnapshot.menu?.close();
            this.metricsSnapshot = null;
        }
        const pct = st?.contextWindow ? Math.min(1, (st.lastContext ?? 0) / st.contextWindow) : 0;
        const c = 2 * Math.PI * 6;
        this.ringBtn.hidden = false;
        this.ringBtn.classList.toggle('idle-home', !st);
        this.ringBtn.classList.toggle('high', pct > 0.7);
        this.ringBtn.classList.toggle('running', Boolean(st?.running));
        const parts = [st?.contextWindow ? `上下文 ${fmtTokens(st.lastContext ?? 0)} / ${exactWindow(st.contextWindow)}（${Math.round(pct * 100)}%）` : '用量与运行档位'];
        if (st?.rateLimit)
            parts.push('有接口额度信息');
        this.ringBtn.title = `${parts.join(' · ')}\n点击查看上下文、用量与思考强度`;
        if (!this.ringFg) {
            this.ringBtn.innerHTML = '<svg viewBox="0 0 16 16"><circle class="bg" cx="8" cy="8" r="6"/><circle class="fg" cx="8" cy="8" r="6"/></svg><span></span>';
            this.ringFg = this.ringBtn.querySelector('.fg');
            this.ringTxt = this.ringBtn.querySelector('span');
            this.ringFg.style.strokeDasharray = `0 ${c.toFixed(1)}`;
        }
        this.ringFg.style.strokeDasharray = `${(pct * c).toFixed(1)} ${c.toFixed(1)}`;
        this.ringTxt.textContent = st ? `${Math.round(pct * 100)}%` : '';
        this.ringTxt.hidden = !st;
    }
    /** 圆环卡片：上下文容量 + 缓存命中率 + 剩余额度 + 用量 + 思考强度滑块 */
    async metricsMenu() {
        const st = this.hk.state();
        const snapshot = this.metricsSnapshot = { scope: metricsScope(st) };
        const [info, days] = await Promise.all([
            st?.id ? call('chat.context', st.id).catch(() => null) : Promise.resolve(null),
            call('usage.stats').catch(() => []),
        ]);
        if (this.metricsSnapshot !== snapshot || snapshot.scope !== metricsScope(this.hk.state())) return;
        if (info?.contextModel && st?.model && info.contextModel !== st.model) return;
        const COLORS = ['var(--ctx-1)', 'var(--ctx-2)', 'var(--ctx-3)', 'var(--ctx-4)', 'var(--ctx-5)', 'var(--ctx-6)', 'var(--amber)', 'var(--accent)'];
        const top = [];
        if (info) {
            const total = Math.max(info.window, 1);
            const free = Math.max(0, info.window - info.used);
            top.push(windowDetails(info, st));
            top.push(h('div', { class: 'mc-sec' },
                h('div', { class: 'mc-h' }, h('span', null, '上下文容量'), h('b', null, `${fmtTokens(info.used)} / ${exactWindow(info.window)}（${Math.round((info.used / total) * 100)}%）`)),
                h('div', { class: 'ctx-bar' }, info.parts.map((p, i) => h('i', { style: `width:${Math.max(0.6, (p.tokens / total) * 100)}%; background:${COLORS[i % COLORS.length]}`, title: `${p.label}：${fmtTokens(p.tokens)}` }))),
                h('div', { class: 'ctx-legend' }, info.parts.map((p, i) => h('div', { class: 'r' }, h('i', { style: `background:${COLORS[i % COLORS.length]}` }), h('span', { class: 'l' }, p.label), h('span', { class: 'n' }, fmtTokens(p.tokens)))), h('div', { class: 'r free' }, h('i'), h('span', { class: 'l' }, '剩余'), h('span', { class: 'n' }, fmtTokens(free))))));
        }
        const u = st?.usage ?? {};
        const inTot = (u.input ?? 0) + (u.cacheRead ?? 0) + (u.cacheWrite ?? 0);
        if (inTot)
            top.push(h('div', { class: 'ctx-kv' }, h('span', { class: 'l' }, '平均缓存命中率'), h('b', null, `${Math.round(((u.cacheRead ?? 0) / inTot) * 100)}%（已命中 ${fmtTokens(u.cacheRead ?? 0)}）`)));
        // 0.99.26：本地模型（Strata / llama.cpp）最近一次请求的速度：生成多快、读提示多快、复用了多少前缀
        const sp = st?.speed;
        if (sp && (sp.decodeTps || sp.prefillTps || sp.reused !== undefined))
            top.push(h('div', { class: 'ctx-kv', title: '最近一次请求：生成速度 / 读新提示的速度 / 直接复用的前缀（复用越多，首字越快）' }, h('span', { class: 'l' }, '本机速度'), h('b', null, speedLabel(sp))));
        const ho = st ? null : effectiveHomeOptions(S.homeOptions, S.config, S.prefs);
        const activeProfName = st?.provider ?? ho?.provider ?? S.config?.provider;
        const activeProf = (S.config?.profiles ?? []).find(p => p.name === activeProfName);
        if (activeProf) {
            const isLoc = activeProf.integration === 'strata' || activeProf.integration === 'basalt' || Boolean(activeProf.authOptional && /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(String(activeProf.baseURL ?? '')));
            const onlineCap = S.config?.maxParallelAgents === 'unlimited' ? '不限' : `最多 ${S.config?.maxParallelAgents || 16} 个`;
            const policyText = isLoc
                ? (S.config?.localSubagents === 'configured' && S.config?.subagentModel ? '本机单流 · 云端探索并行' : '本机单流（严禁子 Agent 并发）')
                : `在线高并发（${onlineCap}）`;
            top.push(h('div', { class: 'ctx-kv' }, h('span', { class: 'l' }, '子 Agent 并发策略'), h('b', null, policyText)));
        }
        const card = h('div', { class: 'uqcard' }, ...top, ...quotaRows(st?.rateLimit), ...usageRows(days, st));
        let effort = st ? st.effort ?? null : ho?.effort ?? null;
        const picker = modePicker(() => effort, async (m) => {
            effort = m.effort;
            slider._set(m.effort);
            try {
                await this.hk.setOptions({ effort: m.effort });
                S.config = await call('config.save', m.cfg);
                picker._sync();
                toast(`运行档位：${m.name}（思考强度当前会话立即生效，验证 / 并发开关从新会话起完全生效）`, 'info', 3600, 'hmode');
            }
            catch (e) {
                errorToast(e);
            }
        });
        const slider = effortSlider(effort, id => {
            effort = id;
            void this.hk.setOptions({ effort: id }).catch(errorToast);
            picker._sync();
        }, sessionEfforts(st ?? ho));
        snapshot.menu = showMenu(this.ringBtn, [
            { node: card },
            { sep: true },
            { node: picker },
            { node: slider },
            { sep: true },
            { label: '上下文与轨迹深度体检…', icon: 'pulse', desc: '/context', sub: '实时诊断 KV 缓存命中率、可裁剪大输出与工具报错热点（零模型消耗）', disabled: !st?.id, onClick: () => this.hk.openContextHud?.() },
            { label: '清理旧工具输出', icon: 'compress', desc: '/prune', sub: info?.prunable ? `可释放 ${info.prunable} 条旧结果（零模型消耗，原文存档可回查）` : '暂无可清理的旧工具输出', disabled: !info?.prunable || Boolean(st?.running), onClick: () => this.hk.pruneTools?.() },
            { label: '压缩上下文', icon: 'zap', desc: '/compact', disabled: !st?.lastContext || Boolean(st?.running), onClick: () => this.hk.compact() },
            { label: '新会话续接', icon: 'fork', sub: '带着案件 / 笔记状态，开一条干净的会话接着做', disabled: !st?.id || !(st?.usage?.input > 0 || st?.caseDir) || Boolean(st?.running), onClick: () => this.hk.continueNew?.() },
            { label: '用量明细…', icon: 'chart', onClick: () => this.hk.openSettings('usage') },
        ], { above: true, width: 340, alignRight: true });
    }
    modelMenu() {
        const st = this.hk.state();
        const ho = st ? null : effectiveHomeOptions(S.homeOptions, S.config, S.prefs);
        const running = Boolean(st?.running);
        const profiles = S.config?.profiles ?? [];
        let effort = st ? st.effort ?? null : ho?.effort ?? null;
        const items = [
            { node: effortSlider(effort, id => {
                    effort = id;
                    void this.hk.setOptions({ effort: id }).catch(errorToast);
                }, sessionEfforts(st ?? ho)) },
            { sep: true },
            { header: '模型' },
        ];
        const curProv = st ? st.provider : (ho?.provider || S.config?.provider);
        const textProfile = profiles.find(p => p.name === curProv);
        const curModel = st ? st.model : (ho?.model || textProfile?.model);
        const textModel = curModel;
        items.push({
            label: '用当前模型打开纯文本对话', desc: '打开独立空白对话，不带入历史或工具权限',
            disabled: !textProfile?.name || !textModel,
            onClick: () => void call('textChat.open', { name: textProfile.name, model: textModel }).catch(errorToast),
        });
        // 同一个地址 + 同一个 Key 的服务（例如另外加的 glm-flash）合并到第一个里显示，不重复列一组（0.19.0）
        const shown = profiles.filter(p => !p.dupOf);
        for (const p of shown) {
            // 这个 key 下可用的全部模型都列出来，任选其一
            const models = p.models?.length ? p.models : (p.model ? [p.model] : []);
            if (!models.length) {
                items.push({ label: `${p.name}（未设置模型）`, disabled: true });
                continue;
            }
            const same = [p.name, ...profiles.filter(q => q.dupOf === p.name).map(q => q.name)];
            // 多个模型时，先用一行小标题标出这是哪个服务 / key
            if (shown.length > 1 || models.length > 1)
                items.push({ header: same.length > 1 ? `${p.name}（含 ${same.slice(1).join('、')}）` : p.name });
            for (const m of models) {
                // 选的是重复组里那个服务自己配的模型：仍用那个服务（保留它单独的设置，比如看图）
                const owner = profiles.find(q => same.includes(q.name) && q.model === m)?.name ?? p.name;
                items.push({ label: modelLabel(m), sub: owner, checked: same.includes(curProv) && curModel === m, disabled: running || (!p.hasKey && !p.authOptional), onClick: () => void this.hk.setOptions({ provider: owner, model: m }).catch(errorToast) });
            }
        }
        items.push({ label: '使用其他模型…', icon: 'edit', disabled: running, onClick: async () => {
                const service = curProv;
                const active = profiles.find(p => p.name === service);
                const example = active?.model || active?.models?.[0];
                const message = `请输入${service ? `「${service}」` : '当前服务'}使用的完整模型 ID。`
                    + (example ? `此服务的配置示例：${example}` : '以服务商控制台或本地模型列表中的 ID 为准。');
                const m = await promptDialog({ title: '使用其他模型', message, value: curModel });
                if (m?.trim())
                    await this.hk.setOptions({ model: m.trim() }).catch(errorToast);
            } });
        items.push({ sep: true });
        const profile = profiles.find(p => p.name === curProv);
        const tierInfo = st?.serviceTierInfo ?? ho?.serviceTierInfo ?? profile?.serviceTierInfo;
        const tier = st?.serviceTier ?? ho?.serviceTier ?? S.config?.serviceTier ?? 'default';
        const observed = st?.lastServiceTier;
        const actual = observed?.actual === 'priority' ? 'Fast' : observed?.actual === 'default' ? 'Standard' : observed?.actual ?? '未报告';
        items.push({ header: '请求处理档位（独立于思考力度）' });
        if (st?.serviceTierNotice)
            items.push({ node: h('div', { class: 'field-hint', style: 'padding:8px 12px;white-space:normal' }, st.serviceTierNotice) });
        items.push({ label: 'Standard', desc: '显式请求标准处理，不继承项目的 Fast 默认值', checked: tier === 'default', disabled: running, onClick: () => void this.hk.setOptions({ serviceTier: 'default' }).catch(errorToast) });
        items.push({ label: 'Fast', desc: tierInfo?.fastSupported ? '额外计费；账户资格未验证' : '当前服务/模型未声明支持', checked: tier === 'priority', disabled: running || !tierInfo?.fastSupported, onClick: async () => {
            if (tier === 'priority') return;
            if (!await confirmDialog({ title: '启用 Fast 处理', message: `${tierInfo?.priceNote ?? '费用以服务商报价为准。'} 本会话后续请求及使用同一服务和模型的子 Agent 将使用 Fast；不同服务的子 Agent 仍使用 Standard。服务可实际返回 Standard，界面会显示。`, ok: '同意额外费用并启用' })) return;
            await this.hk.setOptions({ serviceTier: 'priority' }).catch(errorToast);
        } });
        items.push({ node: h('div', { class: 'field-hint', style: 'padding:8px 12px;white-space:normal' }, observed ? `上次请求实际：${actual}${observed.fallback ? '（Fast 回落）' : ''} · ${observed.model}` : '实际处理档位尚未报告；支持参数不代表账户具备资格。') });
        items.push({ sep: true });
        const showThinking = st ? Boolean(st.showThinking) : Boolean(ho?.showThinking);
        items.push({ label: '显示思考过程', icon: 'think', checked: showThinking, onClick: () => void this.hk.setOptions({ showThinking: !showThinking }).catch(errorToast) });
        items.push({ label: '刷新模型列表', icon: 'refresh', desc: '从服务商重新拉取每个 Key 能用的模型', onClick: () => void call('models.refresh').then(c => {
                if (c) {
                    S.config = c;
                    emit('config');
                }
                const err = (c?.profiles ?? []).filter(p => !p.dupOf && !p.modelsFetched && p.modelsError).map(p => p.name);
                if (err.length)
                    errorToast(new Error(`${err.join('、')} 没拉到模型列表（先用内置候选）：${c.profiles.find(p => p.name === err[0])?.modelsError ?? ''}`));
            }).catch(errorToast) });
        items.push({ label: '管理模型服务…', icon: 'settings', onClick: () => this.hk.openSettings('providers') });
        showMenu(this.modelBtn, items, { above: true, width: 312, alignRight: true });
    }
}
