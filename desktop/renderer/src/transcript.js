import { clear, esc, fmtElapsed, fmtMs, h, icon, iconBtn, imgSrc, locParts, reducedMotion, slide } from './dom.js';
import { markdown } from './markdown.js';
import { settleReply, streamReply } from './transcript-stream.js';
import { copyText, viewImage } from './ui.js';
import { agentChip, agentInfo, workflowCard } from './workflows.js';
import { addChildToIndex, indexChildrenByParent } from './task-index.js';
import { attachmentLabel } from './attachment-display.js';
import { appendRoutineNotice, replaceNoticeNode, routineNotice } from './notice-bundle.js';
import { computerAction, computerStep, computerStepDetail } from './computer-status.js';
import { classifyErrorRecoveryActions } from './error-recovery.js';
const NAMES = {
    Read: '读取', Edit: '编辑', Write: '写入', Bash: '命令', PowerShell: '命令', Grep: '搜索', Glob: '查找文件', RepoMap: '代码地图',
    WebFetch: '抓取网页', WebSearch: '联网搜索', Task: '子 Agent', AgentTeam: '协作团队', RalphCheck: 'Ralph 验收', TodoWrite: '任务清单', AskUserQuestion: '提问', Browser: '浏览器', Skill: 'Skill',
    GoalCheck: '目标检查', ToolSearch: '加载工具', WaitBackground: '等待后台命令', Computer: '电脑', ForensicsIndex: '检材检索', MobileForensics: '手机取证',
};
/** 内置 MCP 的中文名 */
const MCP_NAMES = { context7: '库文档', memory: '长期记忆', sqlite: 'SQLite', forensics: '镜像取证', 'java-decompiler': 'JAR反编译', 'sapper-kb': 'Sapper知识库', 'sequential-thinking': '分步思考' };
export const toolName = (n) => NAMES[n] ?? n.replace(/^mcp__([^_]+)__/, (_, s) => `${MCP_NAMES[s] ?? s} · `);
/** 每类操作的动词：[进行中, 完成] */
const VERBS = {
    Read: ['正在读取', '已读取'], Edit: ['正在编辑', '已编辑'], Write: ['正在写入', '已写入'], Bash: ['正在运行', '已运行'], PowerShell: ['正在运行', '已运行'],
    Grep: ['正在搜索', '已搜索'], Glob: ['正在查找', '已查找'], RepoMap: ['正在绘制代码地图', '已绘制代码地图'], WebFetch: ['正在抓取', '已抓取'], WebSearch: ['正在联网搜索', '已联网搜索'],
    Task: ['子 Agent 正在处理', '子 Agent 完成'], AgentTeam: ['正在编排协作团队', '更新了协作团队'], RalphCheck: ['正在运行 Ralph 验收', '完成了 Ralph 验收'], TodoWrite: ['更新任务清单', '已更新任务清单'], AskUserQuestion: ['正在提问', '已提问'],
    Browser: ['正在使用浏览器', '已使用浏览器'], Skill: ['正在加载 Skill', '已加载 Skill'],
    GoalCheck: ['正在检查目标', '检查了目标'], ToolSearch: ['正在加载工具', '已加载工具'], WaitBackground: ['正在等待后台命令', '等待了后台命令'], Computer: ['正在操作电脑', '操作了电脑'],
    ForensicsIndex: ['正在检索检材库', '已检索检材库'], MobileForensics: ['正在分析手机检材', '已分析手机检材'],
};
/** 进行中的动词（顶栏运行状态用），没有就返回 null */
export const toolVerb = (n) => VERBS[n]?.[0] ?? null;
/** 0.99.9：渲染出错时说明是哪类记录 */
const RENDER_KIND = { user: '你的消息', assistant: '回答', thinking: '思考过程', tool: '步骤', notice: '提示', changes: '改动摘要', plan: '计划', workflow: '工作流' };
/** 0.99.8：草稿卡的动词——参数还没写完，工具还没开始跑，所以是"准备" */
const DRAFT_VERBS = { Write: '正在写入', Edit: '正在编辑', MultiEdit: '正在编辑', NotebookEdit: '正在编辑', Bash: '正在准备命令', PowerShell: '正在准备命令', Task: '正在交代子 Agent' };
export const draftVerb = (n) => DRAFT_VERBS[n] ?? `正在准备 ${toolName(n)}`;
/** 长路径只留最后两段（文件名最要紧，完整路径在悬停提示里）；命令 / 子 Agent 交代的是文字预览，原样返回 */
export const shortTarget = (t, name) => {
    const s = String(t ?? '');
    if (s.length <= 48 || ['Bash', 'PowerShell', 'Task'].includes(name) || !/[\\/]/.test(s))
        return s;
    const parts = s.split(/[\\/]+/).filter(Boolean);
    return parts.length > 2 ? `…/${parts.slice(-2).join('/')}` : s;
};
/** 浏览器每个动作的动词 */
const BROWSER_VERBS = {
    navigate: ['正在打开', '已打开'], snapshot: ['正在读取页面', '已读取页面'], click: ['正在点击', '已点击'], hover: ['正在悬停', '已悬停'], select: ['正在选择', '已选择'], type: ['正在输入', '已输入'],
    press: ['正在按键', '已按键'], wait: ['正在等待页面', '已等待'], scroll: ['正在滚动', '已滚动'], screenshot: ['正在截图', '已截图'], back: ['正在后退', '已后退'],
    forward: ['正在前进', '已前进'], reload: ['正在刷新', '已刷新'], console: ['正在读取控制台', '已读取控制台'], eval: ['正在执行脚本', '已执行脚本'],
    close: ['正在关闭浏览器', '已关闭浏览器'],
};
/** 每类操作的图标 */
const ICONS = {
    Read: 'file', Edit: 'file-edit', Write: 'file-plus', Bash: 'terminal', PowerShell: 'terminal', Grep: 'search', Glob: 'folder2', RepoMap: 'map',
    WebFetch: 'globe', WebSearch: 'globe', Task: 'bot', AgentTeam: 'layers', RalphCheck: 'target', TodoWrite: 'list', AskUserQuestion: 'info', Browser: 'monitor', Skill: 'book',
    GoalCheck: 'target', ToolSearch: 'plug', WaitBackground: 'clock', Computer: 'monitor', ForensicsIndex: 'search', MobileForensics: 'shield',
};
/** 目标检查没通过：是正常的结果（接着做），不按“失败”显示 */
const goalUnmet = (it) => it.name === 'GoalCheck' && it.status === 'error' && it.display !== '检查失败' && it.display !== '已中断';
const toolIcon = (n) => ICONS[n] ?? (n.startsWith('mcp__') ? 'plug' : 'zap');
/** 正则转义 */
const reEsc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/**
 * 0.20：步骤里的路径相对项目显示（C:\…\demo-shop\src\a.js → src\a.js），
 * 搜索标签末尾的“ in <项目目录>”整个去掉——在项目里搜是默认情况，不值得占一行的宽度
 */
let relCache = { loc: '', base: '', res: null };
export function relPaths(text, loc) {
    if (!text || !loc)
        return text;
    // 同一个项目的正则只编译一次（长会话打开时每个步骤都要算）
    if (relCache.loc !== loc) {
        const root = locParts(loc).path.replace(/[\\/]+$/, '');
        // 斜杠、反斜杠都认；Windows 路径不区分大小写
        const flex = reEsc(root).replace(/\\\\|\//g, '[\\\\/]');
        const flags = /^[a-z]:/i.test(root) ? 'gi' : 'g';
        const base = (root.split(/[\\/]/).pop() ?? '').toLowerCase();
        relCache = { loc, base, res: root.length < 3 || !base ? null : [new RegExp(` in ${flex}[\\\\/]?(?=$|\\s)`, flags), new RegExp(`${flex}[\\\\/]`, flags), new RegExp(`${flex}(?=$|[\\s"'])`, flags)] };
    }
    // 大多数标签里根本没有项目路径：先用目录名粗筛，省掉三次正则替换
    if (!relCache.res || !text.toLowerCase().includes(relCache.base))
        return text;
    return text.replace(relCache.res[0], '').replace(relCache.res[1], '').replace(relCache.res[2], '.');
}
/** 用户消息超过这么多行 / 字就先收起 */
const CLAMP_LINES = 12;
const CLAMP_CHARS = 900;
/** 打开会话时先渲染最后这么多条，空闲时自动再补一批，其余按需点击加载（防止数千条历史把 DOM 撑卡） */
const FIRST_RENDER = 150;
const OLDER_CHUNK = 150;
const AUTO_RENDER_MAX = 300;
/** 浏览器空闲时执行（最迟 200ms 后） */
const idle = (fn) => (typeof requestIdleCallback === 'function' ? requestIdleCallback(() => fn(), { timeout: 200 }) : setTimeout(fn, 16));
/** 思考内容的第一行（收起时显示在标题上） */
const previewMarks = /[#*`>]/g;
const firstLine = (text) => {
    // Prefer a bounded prefix. Once a newline or 160 retained characters are
    // settled, changes to the rest cannot affect the preview. trimEnd() is
    // significant: spaces before a newline survive only if later text exists.
    const head = text.slice(0, 256).replace(previewMarks, '').trimStart();
    const nl = head.indexOf('\n');
    const end = nl < 0 ? 160 : Math.min(nl, 160);
    if (head.trimEnd().length >= end)
        return head.slice(0, end);
    // Prefix was all whitespace/formatting, or an ambiguous whitespace tail.
    const whole = text.length <= 256 ? head.trimEnd() : text.replace(previewMarks, '').trim();
    return whole.split('\n', 1)[0].slice(0, 160);
};
/** 卡片标题里的统计：动作 + 量词 */
const COUNT = {
    Read: ['读取了', '个文件'], Edit: ['编辑了', '处'], Write: ['写入了', '个文件'], Bash: ['运行了', '条命令'], PowerShell: ['运行了', '条命令'],
    Grep: ['搜索了', '次'], Glob: ['查找了', '次'], RepoMap: ['映射了', '次代码结构'], WebFetch: ['抓取了', '个网页'], Task: ['派出了', '个子 Agent'], AgentTeam: ['协调了', '次团队任务'], RalphCheck: ['执行了', '次 Ralph 验收'], Browser: ['操作浏览器', '次'],
    WebSearch: ['联网搜索了', '次'], Skill: ['加载了', '个 Skill'],
};
// Remember only the source last drawn into this mounted thinking body. A closed
// card need not render new deltas. Reopening an up-to-date card keeps selection
// and DOM identity; a replaced or detached body can be garbage-collected.
const thinkingBodySource = new WeakMap();
function paintThinkingBody(text, node = h('div', { class: 'md' })) {
    if (!thinkingBodySource.has(node) || thinkingBodySource.get(node) !== text) {
        node.innerHTML = markdown(text);
        thinkingBodySource.set(node, text);
    }
    return node;
}
export function renderDiff(d, opts = {}) {
    const body = h('div', { class: 'dbody' });
    const rows = [];
    for (const l of d.lines) {
        if (l.t === '…')
            rows.push('<div class="dl gap"><span class="ln"></span><span class="sg"></span><span class="tx">⋯</span></div>');
        else
            rows.push(`<div class="dl ${l.t === '+' ? 'add' : l.t === '-' ? 'del' : ''}"><span class="ln">${l.n ?? ''}</span><span class="sg">${l.t === ' ' ? '' : l.t}</span><span class="tx">${esc(l.s) || ' '}</span></div>`);
    }
    if (d.truncated)
        rows.push('<div class="dl gap"><span class="ln"></span><span class="sg"></span><span class="tx">…（改动较多，只显示前一部分）</span></div>');
    body.innerHTML = rows.join('');
    return h('div', { class: 'diff' }, opts.head === false ? null : h('div', { class: 'dhead' }, icon('file'), h('span', { class: 'path' }, d.path), h('span', { style: 'color: var(--add-ink)' }, `+${d.added}`), h('span', { style: 'color: var(--del-ink)' }, `-${d.removed}`)), body);
}
function thumbs(images) {
    if (!images?.length)
        return null;
    return h('div', { class: 'thumbs' }, images.map(i => h('img', { src: imgSrc(i), alt: '', onclick: () => viewImage(imgSrc(i)) })));
}
const io = (title, text, o = {}) => h('div', { class: 'io' }, h('div', { class: 'io-h' }, title), h('pre', { class: `${o.err ? 'err' : ''} ${o.live ? 'live-out' : ''}` }, text));
export const TRANSCRIPT_FILTERS = [
    { id: 'all', label: '全部消息', short: '' },
    { id: 'answers', label: '仅提问与结论', short: '仅结论' },
    { id: 'code', label: '仅含代码块', short: '仅代码' },
    { id: 'errors', label: '仅报错与拦截', short: '仅报错' },
];
export function collectTranscriptErrors(items = []) {
    return (Array.isArray(items) ? items : []).filter(it =>
        (it?.kind === 'notice' && it.level === 'error')
        || (it?.kind === 'tool' && !goalUnmet(it) && (it.status === 'error' || it.status === 'denied' || it.approval?.denied)));
}
/** 2.6.71：提取当前会话全部用户提问轮次 ID（用于 Alt+↑/↓ 键盘快速跳阅） */
export function collectUserTurnIds(items = []) {
    return (Array.isArray(items) ? items : [])
        .filter(it => it?.kind === 'user' && it.id && !it.hidden && !it.parentId)
        .map(it => it.id);
}
/** 2.6.72：把 AI 回复（或框选片段）格式化为 Markdown 引用块，方便针对局部结论继续追问 */
export function formatReplyQuote(fullText, selectedText = '') {
    const raw = String(selectedText || fullText || '').trim();
    if (!raw)
        return '';
    const clipped = raw.length > 320 ? `${raw.slice(0, 320).trimEnd()}…` : raw;
    const quoted = clipped.split(/\r?\n/).slice(0, 8).map(l => `> ${l}`).join('\n');
    return `${quoted}\n\n`;
}
export class Transcript {
    el = h('div', { class: 'transcript' });
    status = h('div', { class: 'status-line', hidden: true });
    els = new Map();
    items = new Map();
    itemList = [];
    childrenByParent = new Map();
    groups = new Map();
    groupList = [];
    batching = false;
    dirtyGroups = new Set();
    olderItems = null;
    olderEnd = 0;
    olderBar = null;
    actionRev = 0;
    lastActionSig = '';
    /** 用户手动展开 / 收起过的步骤 */
    userOpen = new Map();
    pendingMd = new Set();
    raf = 0;
    mdTimer = 0;
    a;
    /** 每个用户消息 ts → 这一轮之后是否改过文件（决定回滚时要不要问“同时还原文件”） */
    changeTs = [];
    /**
     * 0.20 对话视图：verbose 详细（步骤全部展开，思考过程、命令输出也展开）/ normal 标准 / summary 精简（只看结论：
     * 内部实现说明
     */
    get view() {
        const v = document.documentElement.dataset.view;
        return v === 'verbose' || v === 'summary' ? v : 'normal';
    }
    /** 标准视图下：步骤多的卡片（历史里 ≥4 步）默认收起 */
    defaultOpen(g) {
        const view = this.view;
        if (view === 'verbose')
            return true;
        if (view === 'summary')
            return false;
        return g.ids.length < 4 || (g === this.groupList[this.groupList.length - 1] && this.turnActive);
    }
    /** 切换视图：没手动展开 / 收起过的卡片和步骤按新视图重排（只重画步骤行，不重建整条对话） */
    applyView() {
        for (const group of this.el.querySelectorAll('details.notice-bundle:not([data-manual])'))
            group.open = this.view === 'verbose';
        for (const g of this.groupList) {
            if (!g.toggled)
                this.setGroupOpen(g, this.defaultOpen(g));
            else
                this.updateHead(g);
        }
        for (const [id, g] of this.groups) {
            if (this.userOpen.has(id))
                continue;
            const it = this.items.get(id);
            const el = this.els.get(id);
            if (!it || !el || !g.body.contains(el))
                continue;
            const fresh = this.renderRow(it);
            el.replaceWith(fresh);
            this.els.set(id, fresh);
        }
    }
    constructor(a) {
        this.a = a;
        this.el.addEventListener('click', e => {
            const copyBtn = e.target.closest('[data-copy]');
            if (copyBtn) {
                const code = copyBtn.closest('.codeblock')?.querySelector('code')?.textContent ?? '';
                void copyText(code);
                return;
            }
            const saveBtn = e.target.closest('[data-save-code]');
            if (saveBtn) {
                const cb = saveBtn.closest('.codeblock');
                const code = cb?.querySelector('code')?.textContent ?? '';
                const lang = cb?.getAttribute('data-lang') || '';
                this.a.saveCode?.(code, lang);
                return;
            }
            const termBtn = e.target.closest('[data-send-term]');
            if (termBtn) {
                const cb = termBtn.closest('.codeblock');
                const code = cb?.querySelector('code')?.textContent ?? '';
                const lang = cb?.getAttribute('data-lang') || '';
                this.a.sendToTerminal?.(code, lang);
                return;
            }
            const foldBtn = e.target.closest('[data-fold]');
            if (foldBtn) {
                const cb = foldBtn.closest('.codeblock');
                if (cb) {
                    const folded = cb.classList.toggle('folded');
                    foldBtn.setAttribute('aria-expanded', String(!folded));
                }
            }
        });
    }
    reset(items, restoreReceipt = !this.a.isRunning()) {
        this.el.textContent = '';
        this.els.clear();
        this.items.clear();
        this.itemList = items.slice();
        this.childrenByParent = indexChildrenByParent(items);
        this.groups.clear();
        this.groupList = [];
        this.dirtyGroups.clear();
        this.olderItems = null;
        this.olderEnd = 0;
        this.olderBar = null;
        this.actionRev++;
        this.lastActionSig = '';
        this.errorCursor = -1;
        this.setFilter('all');
        this.userOpen.clear();
        this.clearScheduledRender();
        this.pendingMd.clear();
        this.pendingOut.clear();
        this.streams.clear();
        this.changeTs = [];
        this.stopClock();
        this.turnActive = this.a.isRunning();
        this.status.hidden = true;
        this.statusRaw = null;
        this.started = 0;
        this.stepN = 0;
        this.draft = null;
        this.draftEl = null;
        const gen = ++this.gen;
        // 先按顺序登记全部条目（改动卡片统计增删行数时要按顺序找）
        for (const it of items)
            this.items.set(it.id, it);
        // 很长的会话：先渲染最后一部分（从某条用户消息开始），更早的历史按需补到前面
        let start = 0;
        if (items.length > FIRST_RENDER) {
            start = items.length - FIRST_RENDER;
            while (start > 0 && items[start].kind !== 'user')
                start--;
        }
        this.batching = true;
        try {
            for (let i = start; i < items.length; i++)
                this.add(items[i]);
        }
        finally {
            this.batching = false;
            this.flushDirtyGroups();
        }
        // 历史记录里步骤多的卡片默认收起（详细视图全展开，精简视图全收起）
        this.el.appendChild(this.status);
        for (const g of this.groupList)
            if (!this.defaultOpen(g))
                this.setGroupOpen(g, false);
        // The last visible answer may come from a saved session. A record is
        // evidence of an item state, not a reconstructed completion timestamp.
        if (restoreReceipt && !this.a.isRunning()) this.showTurnReceipt(true);
        if (start > 0) {
            this.olderItems = items;
            this.olderEnd = start;
            this.renderOlder(items, start, gen);
        }
    }
    flushDirtyGroups() {
        if (!this.dirtyGroups.size)
            return;
        for (const g of this.dirtyGroups)
            this.updateHead(g);
        this.dirtyGroups.clear();
    }
    /** reset 的代数：切换会话后，还没补完的旧历史不再继续 */
    gen = 0;
    /** 渲染目标：平时是对话本身；补更早的历史时临时指向一个片段 */
    target = this.el;
    /** 渲染一批 [start, end) 的更早历史并插入顶部（保持滚动位置不动） */
    mountOlderRange(items, start, end) {
        const frag = document.createDocumentFragment();
        const before = this.groupList.length;
        this.target = frag;
        this.batching = true;
        try {
            for (let i = start; i < end; i++)
                this.add(items[i]);
        }
        finally {
            this.batching = false;
            this.target = this.el;
            this.flushDirtyGroups();
        }
        // 这一批新建的分组排到最前（groupList 保持从旧到新）
        const fresh = this.groupList.splice(before);
        for (const g of fresh)
            if (this.view !== 'verbose' && (this.view === 'summary' || g.ids.length >= 4))
                this.setGroupOpen(g, false);
        this.groupList.unshift(...fresh);
        const sc = this.el.parentElement;
        const h0 = sc?.scrollHeight ?? 0;
        const anchor = this.olderBar && this.olderBar.parentNode === this.el ? this.olderBar.nextSibling : this.el.firstChild;
        this.el.insertBefore(frag, anchor);
        if (sc && sc.scrollHeight !== h0)
            sc.scrollTop += sc.scrollHeight - h0;
        this.actionRev++;
        this.refreshUndoButtons();
        this.setActions(this.idle, this.failed);
    }
    updateOlderBar() {
        if (this.olderEnd <= 0 || !this.olderItems) {
            this.olderBar?.remove();
            this.olderBar = null;
            return;
        }
        const rem = this.olderEnd;
        const loadNext = () => {
            if (!this.olderItems || this.olderEnd <= 0)
                return;
            let start = Math.max(0, this.olderEnd - OLDER_CHUNK);
            while (start > 0 && this.olderItems[start].kind !== 'user')
                start--;
            const end = this.olderEnd;
            this.olderEnd = start;
            this.mountOlderRange(this.olderItems, start, end);
            this.updateOlderBar();
        };
        const bar = h('div', { class: 'older-bar', style: 'display:flex;align-items:center;justify-content:center;gap:8px;padding:10px 0 14px;color:var(--muted);font-size:12px;' },
            h('button', { class: 'btn sm ghost', type: 'button', onclick: loadNext }, icon('up'), `加载更早的记录（还有 ${rem} 条未展开）`));
        if (this.olderBar?.parentNode === this.el)
            this.olderBar.replaceWith(bar);
        else
            this.el.insertBefore(bar, this.el.firstChild);
        this.olderBar = bar;
    }
    /** 0.99.28：空闲时最多自动补到 AUTO_RENDER_MAX 条，超出则显示顶部按需加载条，彻底避免数千条历史拖垮 DOM */
    renderOlder(items, end, gen) {
        let rendered = items.length - end;
        const step = () => {
            // A jump to a previous turn can load this range before idle fires.
            if (gen !== this.gen || this.olderEnd !== end)
                return;
            if (rendered >= AUTO_RENDER_MAX) {
                this.olderEnd = end;
                this.updateOlderBar();
                return;
            }
            let start = Math.max(0, end - OLDER_CHUNK);
            while (start > 0 && items[start].kind !== 'user')
                start--;
            this.mountOlderRange(items, start, end);
            rendered += end - start;
            end = start;
            this.olderEnd = end;
            if (end > 0) {
                if (rendered < AUTO_RENDER_MAX)
                    idle(step);
                else
                    this.updateOlderBar();
            }
            else {
                this.updateOlderBar();
            }
        };
        idle(step);
    }
    /** 跳转定位到尚未挂载的历史条目时，同步补挂到该条目所在轮次 */
    loadOlderUntil(id) {
        if (!this.olderItems || this.olderEnd <= 0)
            return false;
        const idx = this.olderItems.findIndex(x => x.id === id);
        if (idx < 0 || idx >= this.olderEnd)
            return false;
        let start = idx;
        while (start > 0 && this.olderItems[start].kind !== 'user')
            start--;
        const end = this.olderEnd;
        this.olderEnd = start;
        this.mountOlderRange(this.olderItems, start, end);
        this.updateOlderBar();
        return true;
    }
    /** 这一轮开始的时间（状态行显示用时；结束后在回答下面标注“用时”） */
    started = 0;
    turnActive = false;
    clock = 0;
    statusText = h('span', { class: 'txt' });
    statusEl = h('span', { class: 'el' });
    /** 后台给的状态文字（等待后台命令、工作流步骤…）；没有时由界面根据正在跑的步骤生成 */
    statusRaw = null;
    /** 这一轮走到第几步了（不算任务清单的更新） */
    stepN = 0;
    /** 这一轮开始时已有的步骤卡片数（结束时的“回执”据此找到这一轮的卡片） */
    /**
     * 0.20 状态行（Smashing 2026《AI 透明度的界面模式》里的 Living Breadcrumb）：
     * 不写笼统的“思考中”，而是“动作 + 对象”，例如“正在编辑 src/price.js”“审查员正在处理 · 审查改动”
     */
    liveLabel() {
        const its = this.itemList;
        let steps = 0;
        let cur;
        let last;
        for (let i = its.length - 1; i >= 0; i--) {
            const it = its[i];
            if (it.kind === 'user' && !it.step)
                break;
            last ??= it;
            if (it.kind !== 'tool' || it.parentId || it.name === 'TodoWrite')
                continue;
            steps++;
            if (!cur && it.status === 'running')
                cur = it;
        }
        this.stepN = steps;
        if (this.draft) {
            const t = this.draft.target ? shortTarget(relPaths(this.draft.target, this.a.cwd?.()), this.draft.name) : '';
            return t ? `${draftVerb(this.draft.name)} · ${t}` : draftVerb(this.draft.name);
        }
        if (cur) {
            const sub = cur.name === 'Task' ? agentInfo(String(cur.input?.subagent_type || 'explore')) : null;
            const doing = sub ? `${sub.label}正在处理` : (cur.name === 'Browser' ? BROWSER_VERBS[String(cur.input?.action)]?.[0] : undefined) ?? VERBS[cur.name]?.[0] ?? `正在调用 ${toolName(cur.name)}`;
            const lbl = this.label(cur).text;
            return lbl ? `${doing} · ${lbl}` : doing;
        }
        if (last?.kind === 'thinking' && !last.done)
            return '正在思考';
        if (last?.kind === 'assistant')
            return '正在回复';
        return '思考中';
    }
    refreshStatus() {
        if (this.status.hidden)
            return;
        // 0.99.8：草稿卡在时，状态行跟着说"正在写入 xx"，不再停在主进程最后一次给的"思考中"
        const t = (this.draft ? '' : this.statusRaw) || this.liveLabel();
        if (this.statusText.textContent !== t)
            this.statusText.textContent = t;
        this.tick();
    }
    tick() {
        const ms = Date.now() - this.started;
        const parts = [];
        if (this.stepN)
            parts.push(`第 ${this.stepN} 步`);
        if (ms >= 2000)
            parts.push(fmtElapsed(ms));
        const elapsed = parts.join(' · ');
        if (this.statusEl.textContent !== elapsed) this.statusEl.textContent = elapsed;
    }
    stopClock() {
        clearInterval(this.clock);
        this.clock = 0;
    }
    showTurnReceipt(historical) {
        // Scope to the most recent real user message. Never attach an interrupted
        // or unanswered turn's counters to the previous assistant message.
        let answer, boundary = false;
        const rows = new Map();
        // Hydrating an enormous or truncated turn cannot establish its whole boundary cheaply.
        // Omit its badge instead of reporting counts for an incomplete sample.
        const floor = historical ? Math.max(0, this.itemList.length - FIRST_RENDER * 8) : 0;
        for (let i = this.itemList.length - 1; i >= floor; i--) {
            const it = this.items.get(this.itemList[i].id);
            if (!it) continue;
            if (it.kind === 'user' && !it.step && !it.parentId) { boundary = true; break; }
            if (!answer && it.kind === 'assistant' && !it.parentId) answer = it;
            if (it.kind === 'tool' && it.id && !it.parentId && it.name !== 'TodoWrite') rows.set(it.id,it);
        }
        const last = boundary && answer && this.els.get(answer.id)?.querySelector('.msg-actions');
        if (last) {
            last.querySelector('.took')?.remove();
            const turn = [...new Set([...rows.keys()].reverse().map(id=>this.groups.get(id)).filter(Boolean))];
            let ok=0, errors=0, denied=0, unresolved=0;
            for (const it of rows.values()) {
                if (it.approval?.denied || it.status === 'denied') denied++;
                else if (it.status === 'done') ok++;
                else if (it.status === 'error') errors++;
                else unresolved++;
            }
            const steps = turn.length;
            const parts = historical ? ['历史记录'] : [];
            if (!historical && Date.now() - this.started >= 3000) parts.push('用时 '+fmtElapsed(Date.now()-this.started));
            if (!ok && !errors) parts.push('未记录工具返回');
            if (ok) parts.push('工具完成记录 '+ok);
            if (errors) parts.push('工具错误记录 '+errors);
            if (denied) parts.push('已拒绝 '+denied);
            if (unresolved) parts.push('未确认结束 '+unresolved);
            const took = h(steps ? 'button' : 'span', { class: `took${errors ? ' has-err' : ''}`, title: '只统计本轮主对话的工具记录；不代表外部操作已生效。'+(steps?'点击展开步骤。':'') }, parts.join(' · '));
            if (steps)
                took.addEventListener('click', () => {
                    for (const tg of turn) {
                        tg.toggled = true;
                        if (!tg.open)
                            this.setGroupOpen(tg, true, true);
                    }
                    turn[0]?.el.scrollIntoView({ behavior: reducedMotion() ? 'instant' : 'smooth', block: 'start' });
                });
            last.append(took);
        }
    }
    // The spinner can disappear during a question, a permission prompt, or
    // between workflow steps. Only an active → idle transition ends a turn.
    setStatus(text, running, started, active = running || this.a.isRunning()) {
        const ended = this.turnActive && !active;
        this.turnActive = active;
        const hidden = !running;
        if (this.status.hidden !== hidden) this.status.hidden = hidden;
        if (this.el.lastElementChild !== this.status)
            this.el.appendChild(this.status);
        if (active && started)
            this.started = started;
        if (running) {
            this.started ||= Date.now();
            this.statusRaw = text || null;
            if (!this.status.childElementCount)
                this.status.append(h('span', { class: 'orb' }, h('i')), this.statusText, this.statusEl);
            this.refreshStatus();
            this.clock ||= setInterval(() => this.tick(), 1000);
            return;
        }
        if (this.clock) this.stopClock();
        if (active) return;
        // A late delta can arrive after the end event. Settle just that stream
        // without folding history again or replacing the completion receipt.
        if (ended || this.streams.size || this.pendingMd.size || this.pendingOut.size)
            this.finishStreams();
        if (!ended) return;
        const g = this.groupList.at(-1);
        if (g?.open && !g.toggled && g.ids.length >= 6 && this.view === 'normal')
            this.setGroupOpen(g, false, true);
        for (const gg of this.groupList)
            this.updateHead(gg);
        if (this.started && !this.a.isRunning()) this.showTurnReceipt(false);
        this.started = 0;
        this.stepN = 0;
        this.statusRaw = null;
    }
    /**
     * 内部实现说明
     * 紧挨在状态行上面；只是预览——真正的步骤卡片出现、或这次模型调用结束就撤掉。原地更新文字，转圈动画不重启。
     */
    draft = null;
    draftEl = null;
    setDraft(d) {
        if (d?.name === 'Computer') d = { name: d.name, chars: 0 };
        this.draft = d ?? null;
        if (!d) {
            this.draftEl?.remove();
            this.draftEl = null;
            if (!this.status.hidden)
                this.refreshStatus();
            return;
        }
        let el = this.draftEl;
        if (!el || el.dataset.name !== d.name) {
            el?.remove();
            el = h('div', { class: 'act-row running tool-draft', 'data-name': d.name }, h('div', { class: 'act-line' }, h('span', { class: 'ti' }, h('span', { class: 'spinner' })), h('span', { class: 'verb' }), h('span', { class: 'lbl code' }), h('span', { class: 'meta' }, h('span', { class: 'draft-tag' }, '生成参数中'), h('span', { class: 'draft-lines' }), h('span', { class: 'ms draft-size' }))));
            this.draftEl = el;
        }
        const target = d.target ? shortTarget(relPaths(d.target, this.a.cwd?.()), d.name) : '';
        el.querySelector('.verb').textContent = draftVerb(d.name);
        el.querySelector('.lbl').textContent = target;
        el.querySelector('.lbl').title = d.target || '';
        el.querySelector('.draft-lines').textContent = d.lines ? `${d.lines} 行` : '';
        el.querySelector('.draft-size').textContent = d.chars >= 1024 ? `${(d.chars / 1024).toFixed(d.chars >= 10240 ? 0 : 1)} KB` : `${d.chars} B`;
        if (!el.isConnected || el.nextElementSibling !== this.status)
            this.el.insertBefore(el, this.status.parentNode === this.el ? this.status : null);
        if (!this.status.hidden)
            this.refreshStatus();
    }
    insert(el) {
        if (this.target !== this.el)
            this.target.appendChild(el);
        else
            this.el.insertBefore(el, this.status.parentNode === this.el ? this.status : null);
    }
    lastBlock() {
        if (this.target !== this.el)
            return this.target.lastElementChild;
        const last = this.el.lastElementChild;
        return last === this.status ? this.status.previousElementSibling : last;
    }
    /**
     * 内部实现说明
     * 以前某一条的数据不对（旧版本存档、异常的工具结果）会让 add 抛出，打开会话时后面的内容全都不显示、看起来像白屏。
     * 现在这一条换成一行说明（可复制错误），其余照常显示；patch / 流式刷新同样兜住。
     */
    add(it) {
        try {
            this.addInner(it);
        }
        catch (e) {
            this.renderFailed(it, e);
        }
    }
    renderFailed(it, e) {
        console.error('[transcript] render failed', it?.kind, it?.id, e);
        const old = it?.id ? this.els.get(it.id) : undefined;
        const el = h('div', { class: 'render-error', 'data-id': it?.id ?? '' }, icon('alert'), h('span', { class: 're-t' }, `这一条（${RENDER_KIND[it?.kind] ?? it?.kind ?? '未知类型'}）显示出错，已跳过，不影响其他内容`), h('button', { class: 'link re-copy', type: 'button', onclick: () => void copyText(`${it?.kind ?? ''} ${it?.id ?? ''}\n${String(e?.stack ?? e)}`) }, '复制错误'));
        try {
            if (old?.isConnected)
                replaceNoticeNode(old, el);
            else
                this.insert(el);
            if (it?.id)
                this.els.set(it.id, el);
        }
        catch { }
    }
    addInner(it) {
        // 上一条回答流式输出结束了：先冲刷挂起增量再整体校对一次
        if (this.target === this.el && (this.streams.size || this.pendingMd.size || this.pendingOut.size))
            this.finishStreams();
        if (!this.items.has(it.id))
            this.itemList.push(it);
        this.items.set(it.id, it);
        addChildToIndex(this.childrenByParent, it);
        if (it.kind === 'changes')
            this.changeTs.push(it.ts);
        if (it.kind === 'assistant' || it.kind === 'user' || (it.kind === 'notice' && it.level === 'error'))
            this.actionRev++;
        if (it.kind === 'tool' && it.parentId)
            return this.addSub(it);
        if (it.kind === 'tool' || it.kind === 'thinking') {
            this.addStep(it);
            if (!this.batching && this.target === this.el)
                this.refreshStatus();
            return;
        }
        if (it.kind === 'assistant' && !this.batching && this.target === this.el) {
            const gen = this.gen;
            queueMicrotask(() => { if (gen === this.gen) this.refreshStatus(); });
        }
        const el = this.render(it);
        if (!el)
            return;
        this.els.set(it.id, el);
        if (it.kind === 'notice' && appendRoutineNotice(this.lastBlock(), el, this.view === 'verbose'))
            return;
        this.insert(el);
        if (it.kind === 'changes' && !this.batching)
            this.refreshUndoButtons();
    }
    patch(id, patch) {
        try {
            this.patchInner(id, patch);
        }
        catch (e) {
            this.renderFailed(this.items.get(id) ?? { id }, e);
        }
    }
    patchInner(id, patch) {
        const it = this.items.get(id);
        if (!it)
            return;
        Object.assign(it, patch);
        const el = this.els.get(id);
        if (!el)
            return;
        if (it.kind === 'tool' && it.parentId)
            return this.updateSub(it);
        if (it.kind === 'assistant' || it.kind === 'thinking') {
            this.pendingMd.delete(id);
            if (!this.pendingMd.size) this.cancelMdSchedule();
            const stream = this.streams.get(id);
            this.streams.delete(id);
            const md = it.kind === 'assistant' && el.querySelector('.md');
            if (md && 'innerHTML' in md) {
                settleReply(md, it.text ?? '', stream);
                return;
            }
        }
        else if (it.kind === 'tool' && it.status !== 'running') {
            this.pendingOut.delete(id);
        }
        if (it.kind === 'tool' || it.kind === 'thinking') {
            const fresh = this.renderRow(it);
            el.replaceWith(fresh);
            this.els.set(id, fresh);
            const g = this.groups.get(id);
            if (g)
                this.updateHead(g);
            this.refreshStatus();
            return;
        }
        const fresh = this.render(it);
        if (fresh) {
            replaceNoticeNode(el, fresh);
            this.els.set(id, fresh);
            if (it.kind === 'notice') this.actionRev++;
        }
    }
    /** 流式增量：数据已由调用方追加到 item 上（和会话状态共用同一个对象），这里只负责刷新显示 */
    delta(id, field) {
        const it = this.items.get(id);
        if (!it)
            return;
        if (field === 'progress' && it.kind === 'tool') {
            if (it.name === 'Computer' && !it.parentId) {
                // A phase change updates the track and its caption together.
                // Closed rows use the current item when the user reopens them.
                const detail = this.els.get(id)?.querySelector('.act-detail');
                if (detail && it.status === 'running') {
                    if (detail.hidden) detail.textContent = '';
                    else this.fillDetail(detail, it);
                }
                return;
            }
            // 命令输出：最多每 100ms 刷新一次（大段输出时每帧重排很费）
            this.pendingOut.add(id);
            if (!this.outTimer) {
                const timer = setTimeout(() => {
                    if (this.outTimer === timer) this.flushOut();
                }, 100);
                this.outTimer = timer;
            }
            return;
        }
        if (it.kind === 'assistant' || it.kind === 'thinking') {
            this.pendingMd.add(id);
            this.scheduleMdFlush();
        }
    }
    pendingOut = new Set();
    outTimer = 0;
    cancelMdSchedule() {
        this.mdFrame = null;
        if (this.raf) {
            if (typeof cancelAnimationFrame === 'function')
                cancelAnimationFrame(this.raf);
            this.raf = 0;
        }
        if (this.mdTimer) {
            clearTimeout(this.mdTimer);
            this.mdTimer = 0;
        }
    }
    clearScheduledRender() {
        this.cancelMdSchedule();
        if (this.outTimer) {
            clearTimeout(this.outTimer);
            this.outTimer = 0;
        }
    }
    /** 双轨调度：前台按 rAF 逐帧合批，后台切窗/高负载 rAF 被挂起时由 60ms 定时器兜底冲刷 */
    scheduleMdFlush() {
        if (this.mdFrame) return;
        const frame = () => {
            if (this.mdFrame === frame) this.flushMd();
        };
        this.mdFrame = frame;
        this.mdTimer = setTimeout(frame, 60);
        if (typeof requestAnimationFrame === 'function')
            this.raf = requestAnimationFrame(frame);
    }
    /** 强制同步冲刷全部待渲染的流式文字与工具进度（不依赖 rAF 或定时器） */
    flushPending() {
        this.clearScheduledRender();
        if (this.pendingOut.size)
            this.flushOut();
        if (this.pendingMd.size)
            this.flushMd();
    }
    flushOut() {
        if (this.outTimer) {
            clearTimeout(this.outTimer);
            this.outTimer = 0;
        }
        if (!this.pendingOut.size)
            return;
        // 内部实现说明
        // auto-follow for that result without affecting the main transcript.
        const changes = [];
        for (const id of this.pendingOut) {
            const it = this.items.get(id);
            const out = this.els.get(id)?.querySelector('.live-out');
            if (!out || it?.kind !== 'tool')
                continue;
            const text = it.name === 'Computer' ? computerStep(it).text : (it.progress ?? '').slice(-20000);
            const before = out.textContent;
            if (text !== before)
                changes.push({ out, text, before, follow: out.scrollHeight - out.clientHeight - out.scrollTop <= 6 });
        }
        this.pendingOut.clear();
        for (const { out, text, before } of changes) {
            if (out.firstChild?.nodeType === 3 && text.startsWith(before))
                out.firstChild.appendData(text.slice(before.length));
            else out.textContent = text;
        }
        for (const { out, follow } of changes)
            if (follow) out.scrollTop = out.scrollHeight;
    }
    /** 流式文字每帧最多刷新一次（rAF 或兜底定时器任一先到即刷新） */
    flushMd() {
        this.cancelMdSchedule();
        if (!this.pendingMd.size)
            return;
        const ids = [...this.pendingMd];
        this.pendingMd.clear();
        for (const id of ids) {
            const it = this.items.get(id);
            const el = this.els.get(id);
            if (!it || !el)
                continue;
            try {
                this.flushOneMd(id, it, el);
            }
            catch (e) {
                this.renderFailed(it, e);
            }
        }
    }
    flushOneMd(id, it, el) {
        {
            if (it.kind === 'assistant') {
                const md = el.querySelector('.md');
                if (md)
                    this.renderStreaming(it.id, it.text, md);
            }
            else if (it.kind === 'thinking') {
                // 收起时只更新标题那一行；展开着才重渲染内容
                const lbl = el.querySelector(':scope > .act-line .lbl');
                if (lbl) {
                    const preview = firstLine(it.text);
                    if (lbl.textContent !== preview)
                        lbl.textContent = preview;
                }
                const detail = el.querySelector(':scope > .act-detail');
                if (detail && !detail.hidden) {
                    const md = detail.querySelector('.md');
                    if (md)
                        paintThinkingBody(it.text, md);
                }
                if (el.hidden === Boolean(it.text)) {
                    el.hidden = !it.text;
                    const g = this.groups.get(id);
                    if (g)
                        this.updateHead(g);
                }
            }
        }
    }
    streams = new Map();
    renderStreaming(id, text, md) {
        this.streams.set(id, streamReply(this.streams.get(id), text, md));
    }
    /** 结束事件与最终 patch 都可以先到，按实际挂载的回答节点和文本去重。 */
    finishStreams() {
        // A pending answer already has its final text. Skip a provisional
        // repaint immediately before the synchronous final render.
        const answers = new Set(this.streams.keys());
        for (const id of this.pendingMd) {
            if (this.items.get(id)?.kind !== 'assistant' || !this.els.get(id)?.isConnected) continue;
            answers.add(id);
            this.pendingMd.delete(id);
        }
        this.flushPending();
        const finish = (id, stream) => {
            const it = this.items.get(id);
            if (it?.kind !== 'assistant') return;
            const md = this.els.get(id)?.querySelector('.md');
            if (!md?.isConnected) return;
            try {
                settleReply(md, it.text ?? '', stream);
            } catch (error) {
                this.renderFailed(it, error);
            }
        };
        for (const id of answers)
            finish(id, this.streams.get(id));
        // Cover a final reply delivered before its first animation frame.
        for (let i = this.itemList.length - 1; i >= 0; i--) {
            const ref = this.itemList[i];
            if (ref?.kind !== 'assistant') continue;
            if (!answers.has(ref.id)) finish(ref.id);
            break;
        }
        this.streams.clear();
    }
    render(it) {
        switch (it.kind) {
            case 'user': {
                if (it.step) {
                    const s = it.step;
                    const text = h('div', { class: 'step-text', hidden: true }, it.text);
                    const el = h('div', { class: 'step-div', 'data-ts': it.ts ?? '', 'data-step-index': String(s.index) }, h('button', { class: 'step-line', title: '展开这一步的说明', onclick: () => {
                            el.classList.toggle('open', Boolean(text.hidden));
                            slide(text, Boolean(text.hidden));
                        } }, h('span', { class: 'n' }, `${s.index + 1}/${s.total}`), h('span', { class: 't' }, s.title), s.kind === 'agent' && s.agent ? agentChip(s.agent) : s.kind === 'parallel' ? h('span', { class: 'achip ag-gray' }, h('i'), '并行') : null, icon('down', 'chev')), text);
                    return el;
                }
                // 0.99.9：旧存档 / 异常数据可能缺这两个字段
                it.images ??= [];
                it.files ??= [];
                const actions = it.ts
                    ? h('div', { class: 'msg-actions' }, this.a.turnMark?.(it), iconBtn('copy', '复制', () => void copyText(it.text), 'sm'), iconBtn('edit', '编辑并重新发送', () => !this.a.isRunning() && this.editUser(el, it.ts, it.text), 'sm'), iconBtn('undo', '回滚到这条消息之前', () => !this.a.isRunning() && this.a.rewind(it.ts), 'sm'), iconBtn('fork', '从这里分叉一个新会话', () => this.a.fork(it.ts), 'sm'), iconBtn('compress', '压缩到这里：把这条消息之前的对话写成摘要', () => !this.a.isRunning() && this.a.compactTo(it.ts), 'sm'))
                    : null;
                // 很长的消息（粘贴的日志、代码）先收起
                const long = it.text.length > CLAMP_CHARS || it.text.split('\n').length > CLAMP_LINES;
                const bubble = h('div', { class: `bubble ${long ? 'clamp' : ''}` }, it.text || (it.images.length ? '' : '（空消息）'), it.files.length ? h('div', { class: 'chips' }, it.files.map(f => {
                    const label = attachmentLabel({ name: f });
                    return h('span', { class: 'chip', title: label }, icon('file'), h('span', null, label));
                })) : null, thumbs(it.images));
                const expand = long ? h('button', { class: 'expand', onclick: () => {
                        const open = bubble.classList.toggle('clamp');
                        expand.textContent = open ? '展开全部' : '收起';
                    } }, '展开全部') : null;
                const tag = it.steer ? h('div', { class: 'steer-tag', title: '运行中发送的消息：JANUS 在下一步（这批工具跑完后）就会看到，不用等这一轮结束' }, icon('zap'), '运行中发送') : null;
                const el = h('div', { class: `msg user${it.steer ? ' steered' : ''}`, 'data-id': it.id ?? '', 'data-ts': it.ts ?? '' }, bubble, expand, tag, actions);
                return el;
            }
            case 'assistant':
                return h('div', { class: 'msg ai' }, settleReply(h('div', { class: 'md' }), it.text ?? ''), h('div', { class: 'msg-actions' }, iconBtn('copy', '复制', () => void copyText(it.text), 'sm'), this.a.turnMark?.(it), this.a.quoteReply ? iconBtn('at', '引用这段回复继续追问（支持先框选局部文字）', () => {
                    let sel = '';
                    try { sel = String(globalThis.getSelection?.()?.toString?.() ?? '').trim(); } catch { }
                    const q = formatReplyQuote(it.text, sel && String(it.text ?? '').includes(sel) ? sel : '');
                    if (q) this.a.quoteReply(q);
                }, 'sm') : null, Object.assign(iconBtn('refresh', '重新生成这一轮', () => !this.a.isRunning() && this.a.retry(), 'sm regen'), { hidden: !this.idle })));
            case 'notice': {
                const recActs = it.level === 'error' ? classifyErrorRecoveryActions(it.text) : [];
                const recBar = recActs.length && this.a.recoverError
                    ? h('div', { class: 'err-recovery-bar' }, ...recActs.map(act =>
                        h('button', {
                            type: 'button',
                            class: 'err-rec-btn',
                            onclick: () => this.a.recoverError(act.id, it.text),
                        }, icon(act.icon), h('span', null, act.label)),
                    ))
                    : null;
                return h('div', { class: `notice ${it.level}`, 'data-routine': routineNotice(it) }, icon(it.level === 'info' ? 'info' : 'alert'), h('span', null, it.text), it.level === 'error' ? h('button', { class: 'btn sm retry-btn', hidden: true, onclick: () => !this.a.isRunning() && this.a.retry() }, icon('refresh'), '重试') : null, recBar);
            }
            case 'workflow': {
                // Bind controls to the snapshot which supplied their labels.
                const run = it.run;
                return workflowCard(run, {
                    stop: () => this.a.stopWorkflow(),
                    pauseNext: enabled => this.a.pauseNext?.(run, enabled),
                    endCheckpoint: () => this.a.endCheckpoint?.(run),
                    resume: () => this.a.resumeWorkflow(run),
                    skip: () => this.a.skipWorkflowStep?.(run),
                    runFrom: i => this.a.runWorkflowFrom?.(i, run),
                    resumeWithGuidance: () => this.a.resumeWorkflowWithGuidance?.(run),
                    rerun: () => this.a.rerunWorkflow?.(run),
                    jumpStep: i => this.revealStep(i),
                    running: () => this.a.isRunning(),
                });
            }
            case 'compacted': {
                const sum = h('div', { class: 'card', hidden: true }, h('div', { class: 'md', html: markdown(it.summary) }));
                const btn = h('button', { onclick: () => {
                        slide(sum, Boolean(sum.hidden));
                        btn.classList.toggle('open');
                    } }, icon('layers'), '上下文已压缩 · 查看摘要');
                return h('div', null, h('div', { class: 'compacted' }, btn), sum);
            }
            case 'changes': {
                const counts = this.diffCounts(it.id, it.files);
                let add = 0;
                let del = 0;
                for (const c of counts.values()) {
                    add += c.add;
                    del += c.del;
                }
                it.files ??= [];
                const shown = it.files.slice(0, 10);
                return h('div', { class: 'card changes', 'data-ts': it.ts }, h('div', { class: 'ch-head' }, icon('file-edit'), h('span', { class: 't' }, `${it.files.length} 个文件已更改`), add || del ? h('span', { class: 'n' }, h('span', { class: 'add-n' }, `+${add}`), h('span', { class: 'del-n' }, `-${del}`)) : null, h('span', { class: 'grow' }), it.restorable ? h('button', { class: 'btn sm ghost undo-turn', title: '把这一轮改过的文件恢复原样', onclick: () => !this.a.isRunning() && this.a.undoTurn(it.ts) }, icon('undo'), '撤销') : null, h('button', { class: 'btn sm', onclick: () => this.a.showChanges() }, icon('eye'), '查看改动')), h('div', { class: 'files' }, shown.map(f => {
                    const c = counts.get(f);
                    const rel = relPaths(f, this.a.cwd()).replace(/\\/g, '/');
                    const idx = rel.lastIndexOf('/');
                    const fname = idx >= 0 ? rel.slice(idx + 1) : rel;
                    const rawDir = idx > 0 ? rel.slice(0, idx) : '';
                    const parts = rawDir ? rawDir.split('/').filter(Boolean) : [];
                    const fdir = parts.length > 3 ? `…/${parts.slice(-3).join('/')}` : rawDir;
                    return h('button', { class: 'file', title: f, onclick: () => this.a.showChanges(f) }, icon('file'), h('span', { class: 'p' }, h('span', { class: 'fname' }, fname), fdir ? h('span', { class: 'fdir' }, fdir) : null), c ? h('span', { class: 'c' }, h('span', { class: 'add-n' }, `+${c.add}`), h('span', { class: 'del-n' }, `-${c.del}`)) : null);
                }), it.files.length > shown.length ? h('div', { class: 'more-files' }, `还有 ${it.files.length - shown.length} 个文件`) : null));
            }
            case 'plan': {
                if (it.resolved) {
                    return h('div', { class: 'card plan resolved' }, h('div', { class: 'card-title' }, icon('map'), it.resolved === 'approved' ? '计划已批准' : '继续完善计划'));
                }
                return h('div', { class: 'card plan' }, h('div', { class: 'card-title' }, icon('map'), '准备开始实施？'), h('div', { class: 'card-text' }, '上面是 JANUS 给出的方案。批准后它会切换权限模式并开始动手；也可以直接在输入框里说要怎么改。'), h('div', { class: 'actions' }, h('button', { class: 'btn primary sm', onclick: () => this.a.approvePlan(it.id, 'edits') }, '批准，自动接受编辑'), h('button', { class: 'btn sm', onclick: () => this.a.approvePlan(it.id, 'ask') }, '批准，逐个确认'), h('button', { class: 'btn ghost sm', onclick: () => this.a.revisePlan(it.id) }, '继续完善方案')));
            }
            default:
                return null;
        }
    }
    /** 这一轮（上一张改动卡片之后）每个文件的增删行数 */
    diffCounts(untilId, files) {
        const out = new Map();
        let acc = new Map();
        for (const it of this.items.values()) {
            if (it.id === untilId)
                break;
            if (it.kind === 'changes') {
                acc = new Map();
                continue;
            }
            if (it.kind === 'tool' && it.diff && it.status === 'done') {
                const p = it.diff.path.replace(/\\/g, '/');
                const c = acc.get(p) ?? { add: 0, del: 0 };
                c.add += it.diff.added;
                c.del += it.diff.removed;
                acc.set(p, c);
            }
        }
        for (const f of files) {
            const norm = f.replace(/\\/g, '/');
            for (const [p, c] of acc)
                if (p === norm || p.endsWith(`/${norm}`) || norm.endsWith(`/${p}`))
                    out.set(f, c);
        }
        return out;
    }
    /** 只有最近一张改动卡片可以“撤销这一轮”，更早的用“回滚到这条消息之前” */
    refreshUndoButtons() {
        const cards = [...this.el.querySelectorAll('.card.changes')];
        cards.forEach((c, i) => {
            const b = c.querySelector('.undo-turn');
            if (b)
                b.hidden = i !== cards.length - 1;
        });
    }
    editUser(el, ts, text) {
        const ta = h('textarea', { class: 'textarea', style: 'font-family: var(--tfont); font-size: var(--fs); min-height: 90px; width: min(640px, 86%); border-radius: 14px' });
        ta.value = text;
        const box = h('div', { style: 'display:flex; flex-direction:column; align-items:flex-end; gap:8px; width:100%; margin: 22px 0' }, ta, h('div', { style: 'display:flex; gap:8px' }, h('button', { class: 'btn ghost sm', onclick: () => box.replaceWith(el) }, '取消'), h('button', { class: 'btn primary sm', onclick: () => this.a.editResend(ts, ta.value) }, '发送')));
        ta.addEventListener('keydown', e => {
            if (e.key === 'Escape')
                box.replaceWith(el);
            if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
                e.preventDefault();
                this.a.editResend(ts, ta.value);
            }
        });
        el.replaceWith(box);
        ta.focus();
    }
    // ───────── 工具步骤卡片 ─────────
    addStep(it) {
        const last = this.lastBlock();
        let g = last ? this.groupList.find(x => x.el === last) : undefined;
        if (!g) {
            const body = h('div', { class: 'act-body' });
            const head = h('button', { class: 'act-head', onclick: () => {
                    g.toggled = true;
                    this.setGroupOpen(g, !g.open, true);
                } });
            const el = h('div', { class: 'activity open flat' }, head, body);
            g = { el, head, body, ids: [], open: true, toggled: false };
            this.groupList.push(g);
            this.insert(el);
            if (this.view === 'summary' && this.target === this.el) {
                g.open = false;
                el.classList.remove('open');
                body.hidden = true;
            }
        }
        const row = this.renderRow(it);
        this.els.set(it.id, row);
        g.ids.push(it.id);
        g.body.appendChild(row);
        this.groups.set(it.id, g);
        if (this.batching)
            this.dirtyGroups.add(g);
        else
            this.updateHead(g);
    }
    setGroupOpen(g, open, animate = false) {
        g.open = open;
        g.el.classList.toggle('open', open);
        this.updateHead(g);
        if (animate)
            slide(g.body, open);
        else
            g.body.hidden = !open;
    }
    /** 卡片标题：步骤多时显示统计，可以收起 */
    updateHead(g) {
        const its = g.ids.map(id => this.items.get(id)).filter(Boolean);
        const visible = its.filter(i => i.kind === 'tool' || (i.kind === 'thinking' && i.text));
        g.el.classList.toggle('think-only', !its.some(i => i.kind === 'tool'));
        const showHead = visible.length >= 3 || !g.open || this.view === 'summary';
        g.head.hidden = !showHead;
        g.el.classList.toggle('flat', !showHead);
        if (!showHead)
            return;
        const counts = new Map();
        let running = false;
        let errors = 0;
        let todos = 0;
        for (const i of its) {
            if (i.kind !== 'tool')
                continue;
            if (i.status === 'running')
                running = true;
            if (i.status === 'error' && !goalUnmet(i))
                errors++;
            // 任务清单的更新不算进统计（顶栏和活动面板里有进度）
            if (i.name === 'TodoWrite') {
                todos++;
                continue;
            }
            const key = i.name === 'PowerShell' ? 'Bash' : i.name;
            counts.set(key, (counts.get(key) ?? 0) + 1);
        }
        const parts = [...counts].map(([n, c]) => (COUNT[n] ? `${COUNT[n][0]} ${c} ${COUNT[n][1]}` : `${toolName(n)} ${c} 次`));
        const sum = parts.length ? parts.join('，') : todos ? '更新了任务清单' : this.view === 'summary' && !its.some(i => i.kind === 'tool') ? '思考' : `${visible.length} 个步骤`;
        const title = sum + (errors ? `（${errors} 个失败）` : '');
        if (g.title === title && g.running === running) return;
        g.title = title;
        g.running = running;
        clear(g.head, icon('right', 'chev'), h('span', { class: 'sum' }, title), running ? h('span', { class: 'spinner' }) : null);
    }
    label(it) {
        const input = (it.input ?? {});
        switch (it.name) {
            case 'Computer':
                return { text: computerAction(it), code: false };
            case 'Bash':
            case 'PowerShell':
                return input.description ? { text: String(input.description), code: false } : { text: it.label, code: true };
            case 'Task':
                return { text: String(input.description ?? it.label), code: false };
            case 'GoalCheck':
                return input.command ? { text: String(input.command), code: true } : { text: '对照目标评估', code: false };
            case 'TodoWrite': {
                const todos = (input.todos ?? []);
                return { text: todos.length ? `${todos.filter(t => t.status === 'completed').length}/${todos.length}` : '', code: false };
            }
            case 'AskUserQuestion':
                return { text: String(input.question ?? ''), code: false };
            case 'Browser': {
                const a = String(input.action ?? '');
                if (a === 'navigate')
                    return { text: String(input.url ?? ''), code: true };
                if (a === 'click')
                    return { text: `[${input.ref}]`, code: true };
                if (a === 'type')
                    return { text: `${JSON.stringify(String(input.text ?? '').slice(0, 60))} → [${input.ref}]${input.submit ? ' ⏎' : ''}`, code: true };
                if (a === 'press')
                    return { text: String(input.key ?? ''), code: true };
                if (a === 'scroll')
                    return { text: input.direction === 'up' ? '向上' : '向下', code: false };
                if (a === 'eval')
                    return { text: String(input.script ?? '').slice(0, 120), code: true };
                return { text: '', code: false };
            }
            default:
                return { text: relPaths(it.label, this.a.cwd?.()), code: true };
        }
    }
    autoOpen(it) {
        if (it.name === 'Computer')
            return it.status === 'running' || this.view === 'verbose' || computerStep(it).tone === 'attention';
        // 详细视图：命令输出、子 Agent、目标检查、200 行以内的改动都展开
        if (this.view === 'verbose' && it.status !== 'running') {
            if ((it.name === 'Bash' || it.name === 'PowerShell') && (it.output || it.progress))
                return true;
            if (it.name === 'Task' || it.name === 'GoalCheck')
                return true;
            if (it.diff && it.diff.lines.length <= 200)
                return true;
        }
        if (it.status === 'running' && (it.name === 'Bash' || it.name === 'PowerShell' || it.name === 'Task' || it.name === 'GoalCheck'))
            return true;
        if (it.diff && it.diff.lines.length <= 60 && it.status === 'done')
            return true;
        return it.name === 'AskUserQuestion';
    }
    renderRow(it) {
        if (it.kind === 'thinking') {
            const open = this.userOpen.get(it.id) ?? (this.view === 'verbose' && it.done);
            const detail = h('div', { class: 'act-detail', hidden: !open }, open ? paintThinkingBody(it.text) : null);
            const row = h('div', { class: `act-row think${open ? ' open' : ''}${it.done ? '' : ' live'}`, 'data-id': it.id, hidden: !it.text }, h('button', { class: 'act-line', onclick: () => this.toggleRow(row, it, detail) }, h('span', { class: 'ti' }, icon('think')), h('span', { class: 'verb' }, it.done ? `思考了${it.ms ? ` ${fmtMs(it.ms) || '1s'}` : ''}` : '正在思考'), h('span', { class: 'lbl' }, firstLine(it.text)), h('span', { class: 'meta' }), icon('right', 'chev')), detail);
            return row;
        }
        const open = this.userOpen.get(it.id) ?? this.autoOpen(it);
        const sub = it.name === 'Task' ? agentInfo(String(it.input?.subagent_type || 'explore')) : null;
        const [doing, done] = sub ? [`${sub.label}正在处理`, `${sub.label}完成`] : (it.name === 'Browser' ? BROWSER_VERBS[String(it.input?.action)] : undefined) ?? VERBS[it.name] ?? ['正在调用', '已调用'];
        const unmet = goalUnmet(it);
        const verb = unmet
            ? '目标未达成'
            : sub && it.subStatus === 'awaiting_user'
                ? `${sub.label}待你细化`
                : sub && it.subStatus === 'running' && it.status !== 'running'
                    ? `${sub.label}对话中`
                    : it.status === 'running'
                        ? doing
                        : it.status === 'denied'
                            ? `${it.approval?.denied ? '自动模式拦下' : '已拒绝'} · ${toolName(it.name)}`
                            : it.status === 'error'
                                ? `${toolName(it.name)} 失败`
                                : it.name.startsWith('mcp__')
                                    ? toolName(it.name)
                                    : done;
        const lbl = this.label(it);
        const title = it.name === 'Computer' ? lbl.text : it.label;
        const meta = this.metaFor(it);
        const detail = h('div', { class: 'act-detail', hidden: !open });
        const row = h('div', { class: `act-row ${unmet ? 'unmet' : it.approval?.denied ? 'blocked' : it.status}${open ? ' open' : ''}`, 'data-id': it.id, 'data-name': it.name }, h('button', { class: 'act-line', title, onclick: () => this.toggleRow(row, it, detail) }, h('span', { class: 'ti' }, it.status === 'running' ? h('span', { class: 'spinner' }) : sub ? h('span', { class: `adot ag-${sub.color}` }) : icon(it.approval?.denied ? 'shield-alert' : !unmet && (it.status === 'error' || it.status === 'denied') ? 'x' : toolIcon(it.name))), h('span', { class: 'verb' }, verb), h('span', { class: `lbl ${lbl.code ? 'code' : ''}` }, lbl.text), meta, icon('right', 'chev')), it.name === 'Computer' ? null : thumbs(it.images), detail);
        row.querySelector('.act-line').title = relPaths(title, this.a.cwd?.()) === title ? title : `${relPaths(title, this.a.cwd?.())}\n${title}`;
        if (open)
            this.fillDetail(detail, it);
        return row;
    }
    /** 步骤行右侧的信息：diff 统计 / 结果摘要 / 用时；子 Agent 还显示走了几步、正在做什么 */
    metaFor(it) {
        const meta = h('span', { class: 'meta' });
        // 外部内容里像是在给 agent 下指令；自动模式审核过的步骤（放行 / 拦下）和理由
        if (it.flag && it.name !== 'Computer')
            meta.append(h('span', { class: 'badge-flag', title: `${it.flag}\nsolo 已提醒模型把这段内容当数据看，不照着做` }, icon('shield-alert'), '可疑内容'));
        const ap = it.name === 'Computer' && it.approval ? { by: it.approval.by, denied: it.approval.denied } : it.approval;
        if (ap?.by === 'auto') {
            const tip = ap.denied ? `自动模式拦下了这一步${ap.reason ? `：${ap.reason}` : ''}` : `自动模式：AI 审核后放行${ap.reason ? `（${ap.reason}）` : ''}`;
            meta.append(h('span', { class: `badge-auto${ap.denied ? ' denied' : ''}`, title: tip }, icon(ap.denied ? 'shield-alert' : 'shield-check'), ap.denied ? '已拦下' : 'AI 已批准'));
        }
        if (it.name === 'Task') {
            const kids = this.childrenByParent.get(it.id);
            const cur = it.status === 'running' ? [...(kids?.values() ?? [])].reverse().find(k => k.status === 'running') : undefined;
            if (cur)
                meta.append(h('span', { class: 'cur' }, `${VERBS[cur.name]?.[0] ?? '正在'} ${cur.name === 'Computer' ? computerAction(cur) : relPaths(cur.label, this.a.cwd?.())}`.slice(0, 48)));
            if (kids?.size)
                meta.append(h('span', null, `${kids.size} 步`));
            if (this.a.chatAgent) {
                const isLive = it.status === 'running' || it.subStatus === 'running';
                const isWait = it.subStatus === 'awaiting_user';
                const turns = Number(it.userTurns ?? 0);
                const openChat = (ev) => {
                    ev.stopPropagation();
                    ev.preventDefault();
                    this.a.chatAgent(it);
                };
                const lblTxt = isWait ? '细化需求' : turns > 0 ? `对话 · ${turns}` : isLive ? '对话' : '对话';
                meta.append(h('span', {
                    class: `badge sc-inline-btn${isWait ? ' is-wait' : it.pendingSync ? ' is-sync' : ''}`,
                    role: 'button',
                    tabindex: '0',
                    title: isLive
                        ? '打开子 Agent 对话抽屉（运行中可直接插话细化需求）'
                        : isWait
                            ? '该子 Agent 正在等你直接对话细化需求'
                            : '打开子 Agent 对话抽屉（保留原上下文多轮细化需求）',
                    onclick: openChat,
                    onkeydown: (ev) => {
                        if (ev.key === 'Enter' || ev.key === ' ')
                            openChat(ev);
                    },
                }, icon('message'), lblTxt));
            }
            if ((it.status === 'running' || it.subStatus === 'running') && this.a.stopAgent) {
                const stopOne = (ev) => {
                    ev.stopPropagation();
                    ev.preventDefault();
                    this.a.stopAgent(it.id);
                };
                meta.append(h('span', {
                    class: 'badge amber',
                    role: 'button',
                    tabindex: '0',
                    title: '仅停止这个子 Agent，不影响其他并行子 Agent 和主会话',
                    style: 'cursor:pointer;padding:1px 6px;margin-left:4px;',
                    onclick: stopOne,
                    onkeydown: (ev) => {
                        if (ev.key === 'Enter' || ev.key === ' ')
                            stopOne(ev);
                    },
                }, icon('stop'), '停止'));
            }
        }
        const feedback = it.name === 'Computer' && it.status !== 'running' ? computerStep(it) : null;
        if (feedback) {
            const timings = feedback.steps.filter(s => s.duration).map(s => s.label + ' ' + s.duration).join(' · ');
            meta.append(h('span', { class: 'computer-receipt' + (it.status === 'error' ? ' err' : ''),
                'data-tone': feedback.tone, title: timings || feedback.text }, feedback.text));
            const [, action, review] = feedback.steps;
            if (action?.duration && review?.duration)
                meta.append(h('span', { class: 'computer-times' }, '动作 ' + action.duration + ' · 回看 ' + review.duration));
        }
        else if (it.diff)
            meta.append(h('span', { class: 'add' }, `+${it.diff.added}`), h('span', { class: 'del' }, `-${it.diff.removed}`));
        else if (it.name !== 'Computer' && it.display && it.status !== 'denied' && !(it.name === 'Task' && it.status === 'running'))
            meta.append(h('span', { class: it.status === 'error' ? 'err' : '' }, it.display));
        // 0.40 耗时一律显示（不到 1 秒显示毫秒），等宽；做完的步骤末尾一个状态勾
        const ms = Number.isFinite(it.ms) && it.ms >= 0 ? (it.ms === 0 ? '0ms' : it.ms < 1000 ? `${Math.max(1, Math.round(it.ms))}ms` : fmtMs(it.ms)) : '';
        if (ms)
            meta.append(h('span', { class: 'ms' }, ms));
        if (feedback?.tone === 'attention')
            meta.append(h('span', { class: 'computer-attention', title: '需核对结果' }, icon('alert')));
        else if (it.status === 'done' && !it.approval?.denied && feedback?.tone !== 'observed')
            meta.append(h('span', { class: 'st-ok' }, icon('check')));
        return meta;
    }
    /** 子 Agent 有新动作时，只刷新它那一行的右侧信息 */
    refreshMeta(id) {
        const it = id ? this.items.get(id) : undefined;
        const row = id ? this.els.get(id) : undefined;
        if (!it || it.kind !== 'tool' || !row)
            return;
        row.querySelector(':scope > .act-line > .meta')?.replaceWith(this.metaFor(it));
    }
    /** 状态变化时：只有最后一条错误显示“重试”，只有最后一条回答显示“重新生成” */
    idle = true;
    failed = false;
    setActions(idle, failed) {
        this.idle = idle;
        this.failed = failed;
        const sig = `${idle ? 1 : 0}|${failed ? 1 : 0}|${this.actionRev}`;
        if (sig === this.lastActionSig)
            return;
        this.lastActionSig = sig;
        const retry = [...this.el.querySelectorAll('.retry-btn')];
        retry.forEach((b, i) => (b.hidden = !(idle && failed && i === retry.length - 1)));
        const regen = [...this.el.querySelectorAll('.regen')];
        regen.forEach((b, i) => (b.hidden = !(idle && i === regen.length - 1)));
        // 最后一条回答的操作按钮一直显示（和 Claude 一样），其余的悬停时显示
        const ai = [...this.el.querySelectorAll('.msg.ai')];
        ai.forEach((m, i) => m.classList.toggle('last', idle && i === ai.length - 1 && !m.nextElementSibling?.matches('.msg.user, .step-div')));
    }
    toggleRow(row, it, detail) {
        const nowOpen = Boolean(detail.hidden);
        this.userOpen.set(it.id, nowOpen);
        if (nowOpen && it.kind === 'thinking') {
            const body = detail.querySelector('.md');
            if (body)
                paintThinkingBody(it.text, body);
            else
                detail.append(paintThinkingBody(it.text));
        }
        else if (nowOpen && !detail.childElementCount && it.kind === 'tool')
            this.fillDetail(detail, it);
        row.classList.toggle('open', nowOpen);
        slide(detail, nowOpen);
    }
    fillDetail(body, it) {
        body.textContent = '';
        const input = (it.input ?? {});
        const err = it.status === 'error' || it.status === 'denied';
        switch (it.name) {
            case 'Computer':
                body.append(computerStepDetail(it));
                break;
            case 'Bash':
            case 'PowerShell': {
                body.append(io('请求', String(input.command ?? '')));
                const hasSplitStderr = it.status !== 'running' && typeof it.stderr === 'string' && it.stderr.length > 0;
                if (hasSplitStderr) {
                    const stdoutText = typeof it.stdout === 'string' ? it.stdout : (typeof it.output === 'string' && it.output !== it.stderr ? it.output : '');
                    const streamsEl = h('div', { class: 'io-streams' });
                    if (stdoutText)
                        streamsEl.append(io('stdout', stdoutText.slice(-20000)));
                    const stderrBox = io('stderr', it.stderr.slice(-20000), { err: true });
                    stderrBox.classList.add('io-stderr');
                    streamsEl.append(stderrBox);
                    body.append(streamsEl);
                    break;
                }
                const text = it.status === 'running' ? it.progress ?? '' : (typeof it.stdout === 'string' && it.stdout ? it.stdout : it.output ?? it.progress ?? '');
                if (text || it.status === 'running')
                    body.append(io('回复', text.slice(-20000), { err, live: it.status === 'running' }));
                break;
            }
            case 'Edit':
            case 'Write':
                if (it.diff)
                    body.append(renderDiff(it.diff));
                if (it.status !== 'done' && it.output)
                    body.append(io('回复', it.output, { err }));
                break;
            case 'TodoWrite': {
                const todos = (input.todos ?? []);
                body.append(h('ul', { class: 'todo-list' }, todos.map(t => h('li', { class: t.status === 'completed' ? 'done' : t.status === 'in_progress' ? 'doing' : '' }, h('span', { class: 'box' }, t.status === 'completed' ? icon('check') : null), h('span', null, t.content)))));
                break;
            }
            case 'AskUserQuestion':
                body.append(h('div', { class: 'qa' }, h('div', null, `问：${input.question ?? ''}`), it.output ? h('div', null, /^The user did not answer within/.test(it.output) ? '答：（5 分钟没人回答，按最佳判断继续）' : `答：${it.output.replace(/^The user answered: /, '')}`) : null));
                break;
            case 'Task': {
                const who = agentInfo(String(input.subagent_type || 'explore'));
                const subs = h('div', { class: 'substeps', 'data-parent': it.id });
                for (const child of this.childrenByParent.get(it.id)?.values() ?? [])
                    subs.appendChild(this.subLine(child));
                body.append(io(`交给${who.label}的任务`, String(input.prompt ?? '').slice(0, 4000)), h('div', { class: 'io-h' }, '过程'), subs);
                if (it.output)
                    body.append(h('div', { class: 'io-h' }, it.status === 'error' ? '出错' : '报告'), h('div', { class: 'md report', html: markdown(it.output.replace(/\s*\(agent_id:[^)]*\)\s*$/, '')) }));
                if (this.a.chatAgent) {
                    const isLive = it.status === 'running' || it.subStatus === 'running';
                    const isWait = it.subStatus === 'awaiting_user';
                    const turns = Number(it.userTurns ?? 0);
                    body.append(h('div', { class: 'sc-task-bar' },
                        h('button', {
                            type: 'button',
                            class: `btn sm ${isWait ? 'sc-btn-wait' : 'ghost'}`,
                            onclick: () => this.a.chatAgent(it),
                        }, icon('message'), isWait ? '直接对话 · 细化需求' : isLive ? '与运行中的子 Agent 对话 / 插话' : turns ? `继续与子 Agent 对话（已聊 ${turns} 轮）` : '与子 Agent 对话 / 细化需求'),
                        it.pendingSync ? h('span', { class: 'sc-pill wait' }, '有未同步细化结果') : null,
                        it.agentId ? h('span', { class: 'sc-task-id' }, it.agentId) : null,
                    ));
                }
                break;
            }
            case 'Read':
                if (it.output)
                    body.append(io('回复', it.output, { err }));
                break;
            case 'Grep':
            case 'Glob':
            case 'WebFetch':
            case 'WebSearch':
                body.append(io('请求', Object.entries(input).map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`).join('\n')));
                if (it.output)
                    body.append(io('回复', it.output, { err }));
                break;
            default:
                body.append(io('请求', JSON.stringify(input, null, 2)));
                if (it.output)
                    body.append(io('回复', it.output, { err }));
        }
    }
    subLine(it) {
        const st = it.status === 'running' ? h('span', { class: 'spinner' }) : it.status === 'error' || it.status === 'denied' ? icon('x') : icon('check');
        if (it.name === 'Computer')
            return h('div', { class: 'sub ' + it.status, 'data-id': it.id }, st, h('b', null, '电脑'),
                h('span', { class: 'label' }, computerAction(it)),
                h('span', { class: it.status === 'running' ? 'live-out' : '' }, computerStep(it).text));
        return h('div', { class: `sub ${it.status}`, 'data-id': it.id }, st, h('b', null, toolName(it.name)), h('span', { class: 'label', title: it.label }, relPaths(it.label, this.a.cwd?.())), it.display ? h('span', null, it.display) : null);
    }
    /** 0.32：从活动面板跳回对话——展开所在的工具组 / 子 Agent 卡片，滚到这一行并闪一下。找不到返回 false */
    reveal(id, opts = {}) {
        const it = this.items.get(id);
        if (!it)
            return false;
        const targetId = it.kind === 'tool' && it.parentId ? it.parentId : id;
        if (!this.els.has(targetId) && this.olderEnd > 0)
            this.loadOlderUntil(targetId);
        const openGroup = (rid) => {
            const g = this.groups.get(rid);
            if (g && !g.open)
                this.setGroupOpen(g, true);
        };
        let el;
        if (it.kind === 'tool' && it.parentId) {
            // 子 Agent 的步骤在它的 Task 卡片详情里（懒加载）：先展开那张卡片
            openGroup(it.parentId);
            const row = this.els.get(it.parentId);
            const rit = this.items.get(it.parentId);
            const detail = row?.querySelector(':scope > .act-detail');
            if (row && rit && detail?.hidden)
                this.toggleRow(row, rit, detail);
            el = this.el.querySelector(`.sub[data-id="${CSS.escape(id)}"]`) ?? row;
        }
        else {
            openGroup(id);
            el = this.els.get(id);
        }
        if (!el)
            return false;
        const bundle = it.kind === 'notice' && el.closest('details.notice-bundle');
        if (bundle) bundle.open = true;
        el.scrollIntoView({ block: opts.block ?? 'center', behavior: reducedMotion() ? 'instant' : 'smooth' });
        el.classList.remove('flash');
        void el.offsetWidth;
        el.classList.add('flash');
        setTimeout(() => el.classList.remove('flash'), 1300);
        return true;
    }
    errorCursor = -1;
    turnCursor = -1;
    filterMode = 'all';
    /** 2.6.71：一键折叠或展开当前会话全部过程组与思考卡（Alt+C / 视图菜单） */
    setAllGroupsOpen(open) {
        const want = Boolean(open);
        let changed = 0;
        for (const g of this.groupList) {
            if (Boolean(g.open) !== want) {
                this.setGroupOpen(g, want);
                changed++;
            }
        }
        for (const card of this.el.querySelectorAll('.think-card')) {
            const isOpen = card.classList.contains('open');
            if (isOpen !== want) {
                card.querySelector('.think-h')?.click();
                changed++;
            }
        }
        const bundles = this.el.querySelectorAll('details.notice-bundle');
        for (const bundle of bundles) {
            bundle.dataset.manual = '1';
            if (bundle.open === want) continue;
            bundle.open = want;
            changed++;
        }
        return { total: this.groupList.length + bundles.length, changed, open: want };
    }
    /** 2.6.71：按用户提问轮次快速跳转（Alt+↑ 上一轮 / Alt+↓ 下一轮） */
    jumpTurn(dir = 1) {
        const ids = collectUserTurnIds(this.itemList);
        if (!ids.length)
            return { index: 0, total: 0, found: false };
        if (this.turnCursor < 0 || this.turnCursor >= ids.length)
            this.turnCursor = dir >= 0 ? 0 : ids.length - 1;
        else
            this.turnCursor = (this.turnCursor + (dir >= 0 ? 1 : -1) + ids.length) % ids.length;
        const found = this.reveal(ids[this.turnCursor]);
        return { index: this.turnCursor + 1, total: ids.length, found };
    }
    setFilter(mode = 'all') {
        const valid = TRANSCRIPT_FILTERS.some(f => f.id === mode) ? mode : 'all';
        this.filterMode = valid;
        if (valid === 'all')
            delete this.el.dataset.filter;
        else
            this.el.dataset.filter = valid;
        if (valid === 'errors') {
            for (const g of this.groupList) {
                const hasErr = g.ids.some(id => {
                    const it = this.items.get(id);
                    return it && !goalUnmet(it) && (it.status === 'error' || it.status === 'denied' || it.approval?.denied);
                });
                if (hasErr && !g.open)
                    this.setGroupOpen(g, true);
            }
        }
        return valid;
    }
    /** 2.6.70：快速跳转到对话中的下一条 / 上一条报错或被拦截步骤（Alt+E / Alt+Shift+E） */
    jumpError(dir = 1) {
        const errs = collectTranscriptErrors(this.itemList);
        if (!errs.length)
            return { index: 0, total: 0, found: false };
        if (this.errorCursor < 0 || this.errorCursor >= errs.length)
            this.errorCursor = dir >= 0 ? 0 : errs.length - 1;
        else
            this.errorCursor = (this.errorCursor + (dir >= 0 ? 1 : -1) + errs.length) % errs.length;
        const target = errs[this.errorCursor];
        let found = false;
        if (target?.id)
            found = this.reveal(target.id);
        if (!found) {
            const domErrs = [...this.el.querySelectorAll('.notice.error, .act-row.error, .act-row.denied, .act-row.blocked')];
            const el = domErrs[this.errorCursor % Math.max(1, domErrs.length)];
            if (el) {
                el.scrollIntoView({ block: 'center', behavior: reducedMotion() ? 'instant' : 'smooth' });
                el.classList.remove('flash');
                void el.offsetWidth;
                el.classList.add('flash');
                setTimeout(() => el.classList.remove('flash'), 1300);
                found = true;
            }
        }
        return { index: this.errorCursor + 1, total: errs.length, found };
    }
    /** 跳转到对话里的工作流某一步分隔线，未执行过返回 false */
    revealStep(stepIndex) {
        const nodes = [...this.el.querySelectorAll(`.step-div[data-step-index="${CSS.escape(String(stepIndex))}"]`)];
        const el = nodes.at(-1);
        if (!el)
            return false;
        el.scrollIntoView({ block: 'center', behavior: reducedMotion() ? 'instant' : 'smooth' });
        el.classList.remove('flash');
        void el.offsetWidth;
        el.classList.add('flash');
        setTimeout(() => el.classList.remove('flash'), 1300);
        return true;
    }
    addSub(it) {
        const holder = this.el.querySelector(`.substeps[data-parent="${CSS.escape(it.parentId)}"]`);
        const line = this.subLine(it);
        this.els.set(it.id, line);
        holder?.appendChild(line);
        this.refreshMeta(it.parentId);
    }
    updateSub(it) {
        this.refreshMeta(it.parentId);
        const el = this.el.querySelector(`.sub[data-id="${CSS.escape(it.id)}"]`);
        if (!el)
            return;
        const fresh = this.subLine(it);
        el.replaceWith(fresh);
        this.els.set(it.id, fresh);
    }
}
