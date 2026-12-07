/**
 * 2.7.0：交互式子 Agent 直接对话抽屉（主 Agent 派发 → 用户直接与子 Agent 多轮对话细化需求 → 一键同步回主 Agent）。
 * 遵循 ZCode 设计系统：纯黑基底、hairline 细边分层、绿色等待确认语义、无多余光晕。
 */
import { call } from './api.js';
import { fmtMs, h, icon } from './dom.js';
import { markdown } from './markdown.js';
import { toolName } from './transcript.js';
import { copyText, errorToast, showMenu, toast } from './ui.js';
import { agentInfo } from './workflows.js';

const STATUS_META = {
    running: { label: '运行中', cls: 'is-running' },
    awaiting_user: { label: '待你细化', cls: 'is-wait' },
    done: { label: '已完成', cls: 'is-done' },
    stopped: { label: '已停止', cls: 'is-stopped' },
    timeout: { label: '超时收口', cls: 'is-warn' },
    blocked: { label: '受阻待处理', cls: 'is-warn' },
    limited: { label: '达步数上限', cls: 'is-warn' },
    failed: { label: '失败', cls: 'is-bad' },
    error: { label: '失败', cls: 'is-bad' },
};

const QUICK_CHIPS = [
    { label: '先出方案与疑问', text: '先不要改文件，请基于主 Agent 分配的任务列出你的理解、执行方案和需要我确认的 2~4 个关键问题。', refineOnly: true },
    { label: '补充约束条件', text: '补充一下约束条件：', append: true },
    { label: '确认按此执行', text: '需求已确认，请按刚才细化好的方案开始执行，并汇报关键改动与验证结果。', refineOnly: false },
    { label: '汇报当前进展', text: '简要汇报一下你目前已经查到的结论、改动的文件以及下一步计划。' },
];

export function statusMeta(status) {
    return STATUS_META[String(status || 'done')] || { label: String(status || '已完成'), cls: 'is-done' };
}

export function fallbackFromTaskItem(it) {
    if (!it || typeof it !== 'object')
        return null;
    const inp = it.input ?? {};
    const outId = it.agentId || String(it.output ?? '').match(/\bagent_id:\s*([a-z0-9_-]+)/i)?.[1] || inp.resume || '';
    return {
        agentId: outId || undefined,
        callId: it.id,
        agentType: String(inp.subagent_type || 'explore'),
        description: String(inp.description || it.label || '子 Agent'),
        prompt: String(inp.prompt ?? ''),
        output: String(it.output ?? ''),
        status: it.subStatus || (it.status === 'error' ? 'failed' : it.status || 'done'),
        background: inp.run_in_background === true,
        interactiveRefine: Boolean(it.interactiveRefine || inp.interactive_refine),
        userTurns: Number(it.userTurns ?? 0),
        pendingSync: Boolean(it.pendingSync),
        ts: it.ts ?? Date.now(),
    };
}

function fmtClock(ts) {
    if (!Number.isFinite(ts) || ts <= 0)
        return '';
    try {
        return new Date(ts).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
    }
    catch {
        return '';
    }
}

export class SubagentChatDrawer {
    backdrop;
    el;
    tabsEl;
    headEl;
    filesEl;
    briefEl;
    streamEl;
    chipsEl;
    inputEl;
    modeExecBtn;
    modeRefineBtn;
    sendBtn;
    stopBtn;
    syncBtn;
    syncAllBtn;
    hintEl;

    isOpen = false;
    sid = null;
    activeId = null;
    activeMeta = null;
    agents = [];
    items = [];
    itemEls = new Map();
    unread = new Set();
    drafts = new Map();
    refineOnly = false;
    briefExpanded = false;
    filesExpanded = false;
    sending = false;
    loadSeq = 0;
    dirtyMarkdown = new Set();
    rafId = 0;
    hooks;

    constructor(hooks = {}) {
        this.hooks = hooks;
        this.tabsEl = h('div', { class: 'sc-tabs', role: 'tablist', 'aria-label': '会话子 Agent 列表' });
        this.headEl = h('div', { class: 'sc-head' });
        this.filesEl = h('div', { class: 'sc-files', hidden: true });
        this.briefEl = h('div', { class: 'sc-brief', hidden: true });
        this.streamEl = h('div', { class: 'sc-stream', role: 'log', 'aria-live': 'polite' });
        this.chipsEl = h('div', { class: 'sc-chips' }, QUICK_CHIPS.map(c =>
            h('button', {
                type: 'button',
                class: 'sc-chip',
                onclick: () => this.applyChip(c),
            }, c.label),
        ));
        this.modeExecBtn = h('button', {
            type: 'button',
            class: 'sc-mode-btn on',
            title: '子 Agent 根据你的细化内容直接分析、调用工具并执行改动',
            onclick: () => this.setRefineOnly(false),
        }, icon('zap'), '细化并执行');
        this.modeRefineBtn = h('button', {
            type: 'button',
            class: 'sc-mode-btn',
            title: '仅与子 Agent 讨论、拆解和澄清需求，要求本轮不修改文件或执行写入命令',
            onclick: () => this.setRefineOnly(true),
        }, icon('message'), '仅细化需求');
        this.inputEl = h('textarea', {
            class: 'sc-input',
            rows: 2,
            placeholder: '直接对这个子 Agent 说话：补充需求细节、调整方案、指定边界或提问…（Enter 发送，Shift+Enter 换行）',
            oninput: () => {
                this.autoResize();
                this.saveDraft();
                this.syncComposer();
            },
            onkeydown: (e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
                    e.preventDefault();
                    void this.submit();
                }
            },
        });
        this.stopBtn = h('button', {
            type: 'button',
            class: 'btn sm sc-stop-btn',
            hidden: true,
            title: '仅停止当前子 Agent（不影响主 Agent 与其他并行子 Agent）',
            onclick: () => void this.stopActive(),
        }, icon('stop'), '停止');
        this.sendBtn = h('button', {
            type: 'button',
            class: 'btn sm primary sc-send-btn',
            onclick: () => void this.submit(),
        }, icon('send'), h('span', { class: 'sc-send-lbl' }, '发送'));
        this.hintEl = h('div', { class: 'sc-hint' });
        const foot = h('div', { class: 'sc-foot' },
            this.chipsEl,
            h('div', { class: 'sc-composer' },
                this.inputEl,
                h('div', { class: 'sc-composer-bar' },
                    h('div', { class: 'sc-mode-seg', role: 'group', 'aria-label': '对话阶段' }, this.modeExecBtn, this.modeRefineBtn),
                    h('span', { class: 'grow' }),
                    this.hintEl,
                    this.stopBtn,
                    this.sendBtn,
                ),
            ),
        );
        this.syncAllBtn = h('button', {
            type: 'button',
            class: 'btn sm sc-sync-hot',
            hidden: true,
            title: '一次性合并同步全部待同步子 Agent 的细化需求与结论给主 Agent',
            onclick: () => this.openSyncAllMenu(),
        }, icon('layers'), h('span', { class: 'sc-sa-lbl' }, '同步全部'), icon('down'));
        this.el = h('aside', {
            class: 'sc-drawer',
            role: 'dialog',
            'aria-modal': 'true',
            'aria-label': '子 Agent 直接对话',
        },
            h('div', { class: 'sc-topbar' },
                h('div', { class: 'sc-brand' },
                    icon('bot'),
                    h('span', { class: 'sc-brand-t' }, '子 Agent 对话 · 需求细化'),
                ),
                this.syncAllBtn,
                h('button', {
                    type: 'button',
                    class: 'icon-btn sm',
                    title: '刷新子 Agent 列表',
                    'aria-label': '刷新子 Agent 列表',
                    onclick: () => void this.refresh(),
                }, icon('refresh')),
                h('button', {
                    type: 'button',
                    class: 'icon-btn sm',
                    title: '关闭（Esc，不影响正在运行的子 Agent）',
                    'aria-label': '关闭子 Agent 对话',
                    onclick: () => this.close(),
                }, icon('x')),
            ),
            this.tabsEl,
            this.headEl,
            this.filesEl,
            this.briefEl,
            this.streamEl,
            foot,
        );
        this.backdrop = h('div', {
            class: 'sc-backdrop',
            hidden: true,
            onmousedown: (e) => {
                if (e.target === this.backdrop)
                    this.close();
            },
        }, this.el);
        document.body.appendChild(this.backdrop);
        window.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && this.isOpen) {
                e.preventDefault();
                this.close();
            }
        });
    }

    async open(sid, ref = '', fallback = null) {
        if (!sid)
            return;
        if (this.sid && this.sid !== sid)
            this.unread.clear();
        this.sid = sid;
        this.isOpen = true;
        this.backdrop.hidden = false;
        requestAnimationFrame(() => this.backdrop.classList.add('open'));
        const seq = ++this.loadSeq;
        this.streamEl.replaceChildren(h('div', { class: 'sc-empty' }, h('span', { class: 'spinner' }), ' 正在加载子 Agent 对话…'));
        try {
            const list = await call('subagent.list', sid);
            if (seq !== this.loadSeq)
                return;
            this.agents = Array.isArray(list) ? list : [];
            let targetRef = String(ref || '').trim();
            if (!targetRef) {
                const waiting = this.agents.find(a => a.status === 'awaiting_user');
                const running = this.agents.find(a => a.status === 'running');
                targetRef = (waiting || running || this.agents[0])?.id || '';
            }
            if (!targetRef && !fallback) {
                this.activeId = null;
                this.activeMeta = null;
                this.items = [];
                this.renderTabs();
                this.renderHead();
                this.renderFiles();
                this.renderBrief();
                this.streamEl.replaceChildren(h('div', { class: 'sc-empty' }, '当前会话还没有派出子 Agent。主 Agent 调用 Task 派出子 Agent 后，你可以在这里直接与它对话并细化需求。'));
                this.syncComposer();
                return;
            }
            await this.select(targetRef || fallback?.callId || fallback?.agentId, fallback);
        }
        catch (e) {
            if (seq === this.loadSeq)
                errorToast(e);
        }
    }

    close() {
        if (!this.isOpen)
            return;
        this.saveDraft();
        this.isOpen = false;
        this.backdrop.classList.remove('open');
        setTimeout(() => {
            if (!this.isOpen)
                this.backdrop.hidden = true;
        }, 160);
    }

    onSessionSwitch(nextSid) {
        if (this.isOpen && this.sid !== nextSid)
            this.close();
        if (this.sid !== nextSid) {
            this.sid = nextSid || null;
            this.activeId = null;
            this.activeMeta = null;
            this.agents = [];
            this.items = [];
            this.itemEls.clear();
            this.unread.clear();
        }
    }

    async refresh() {
        if (!this.isOpen || !this.sid)
            return;
        try {
            const list = await call('subagent.list', this.sid);
            this.agents = Array.isArray(list) ? list : [];
            if (this.activeId)
                await this.select(this.activeId, null, { keepScroll: true });
            else
                this.renderTabs();
        }
        catch (e) {
            errorToast(e);
        }
    }

    async select(ref, fallback = null, { keepScroll = false } = {}) {
        if (!this.sid || !ref)
            return;
        this.saveDraft();
        const seq = ++this.loadSeq;
        const hist = await call('subagent.history', this.sid, ref, fallback);
        if (seq !== this.loadSeq)
            return;
        if (!hist) {
            toast('未找到该子 Agent 的记录');
            return;
        }
        this.activeMeta = hist.meta;
        this.activeId = hist.meta.id;
        this.upsertAgentMeta(hist.meta);
        this.unread.delete(hist.meta.id);
        this.items = Array.isArray(hist.items) ? hist.items : [];
        this.briefExpanded = false;
        this.filesExpanded = false;
        this.setRefineOnly(hist.meta.status === 'awaiting_user' && !hist.meta.userTurns);
        this.renderTabs();
        this.renderHead();
        this.renderFiles();
        this.renderBrief();
        this.renderStream({ scrollBottom: !keepScroll });
        this.restoreDraft();
        this.syncComposer();
        requestAnimationFrame(() => this.inputEl.focus());
    }

    upsertAgentMeta(meta) {
        if (!meta?.id)
            return;
        const idx = this.agents.findIndex(a => a.id === meta.id || (meta.callId && a.callId === meta.callId));
        if (idx >= 0)
            this.agents[idx] = { ...this.agents[idx], ...meta };
        else
            this.agents.unshift(meta);
    }

    matchesActive(ev) {
        if (!this.activeMeta || !ev)
            return false;
        if (ev.agentId && ev.agentId === this.activeMeta.id)
            return true;
        if (ev.callId && (ev.callId === this.activeMeta.callId || this.activeMeta.callIds?.includes(ev.callId)))
            return true;
        return false;
    }

    onEvent(ev) {
        if (!ev || ev.sid !== this.sid)
            return;
        if (ev.kind === 'meta' && ev.meta) {
            this.upsertAgentMeta(ev.meta);
            if (this.matchesActive(ev)) {
                this.activeMeta = { ...this.activeMeta, ...ev.meta };
                this.activeId = this.activeMeta.id;
                if (this.isOpen) {
                    this.renderHead();
                    this.renderFiles();
                    this.renderTabs();
                    this.syncComposer();
                }
            }
            else if (this.isOpen) {
                this.renderTabs();
            }
            return;
        }
        if (!this.matchesActive(ev)) {
            if (ev.agentId && (ev.kind === 'item' && ev.item?.kind === 'assistant'))
                this.unread.add(ev.agentId);
            if (this.isOpen)
                this.renderTabs();
            return;
        }
        if (!this.isOpen)
            return;
        const stick = this.isNearBottom();
        switch (ev.kind) {
            case 'item': {
                if (!ev.item?.id) return;
                if (this.itemEls.has(ev.item.id)) return;
                this.items.push(ev.item);
                const empty = this.streamEl.querySelector('.sc-empty');
                if (empty) empty.remove();
                const node = this.renderItem(ev.item);
                if (node) {
                    this.itemEls.set(ev.item.id, node);
                    this.streamEl.appendChild(node);
                }
                if (stick) this.scrollToBottom();
                break;
            }
            case 'delta': {
                const it = this.items.find(x => x.id === ev.itemId);
                if (!it) return;
                const field = ev.field || 'text';
                it[field] = (it[field] || '') + String(ev.delta ?? '');
                this.dirtyMarkdown.add(it.id);
                this.scheduleFlush(stick);
                break;
            }
            case 'patch': {
                const it = this.items.find(x => x.id === ev.itemId);
                if (!it) return;
                Object.assign(it, ev.patch || {});
                const oldNode = this.itemEls.get(it.id);
                const nextNode = this.renderItem(it);
                if (oldNode && nextNode) {
                    oldNode.replaceWith(nextNode);
                    this.itemEls.set(it.id, nextNode);
                }
                if (stick) this.scrollToBottom();
                break;
            }
            case 'reset':
                void this.select(this.activeId, null, { keepScroll: !stick });
                break;
        }
    }

    scheduleFlush(stick) {
        if (this.rafId)
            return;
        this.rafId = requestAnimationFrame(() => {
            this.rafId = 0;
            for (const id of this.dirtyMarkdown) {
                const it = this.items.find(x => x.id === id);
                const node = this.itemEls.get(id);
                if (!it || !node) continue;
                if (it.kind === 'assistant') {
                    const body = node.querySelector('.sc-md');
                    if (body) body.innerHTML = markdown(it.text || '');
                }
                else if (it.kind === 'thinking') {
                    const pre = node.querySelector('.sc-think-body');
                    if (pre) pre.textContent = it.text || '';
                    const preview = node.querySelector('.sc-think-preview');
                    if (preview) preview.textContent = String(it.text || '').split('\n')[0].slice(0, 80);
                }
            }
            this.dirtyMarkdown.clear();
            if (stick)
                this.scrollToBottom();
        });
    }

    isNearBottom() {
        const el = this.streamEl;
        return el.scrollHeight - el.scrollTop - el.clientHeight < 90;
    }

    scrollToBottom() {
        this.streamEl.scrollTop = this.streamEl.scrollHeight;
    }

    draftKey() {
        return this.sid && this.activeId ? `${this.sid}:${this.activeId}` : '';
    }

    saveDraft() {
        const k = this.draftKey();
        if (!k) return;
        const val = this.inputEl.value;
        if (val) this.drafts.set(k, val);
        else this.drafts.delete(k);
    }

    restoreDraft() {
        const k = this.draftKey();
        this.inputEl.value = (k && this.drafts.get(k)) || '';
        this.autoResize();
    }

    autoResize() {
        this.inputEl.style.height = 'auto';
        this.inputEl.style.height = `${Math.min(180, Math.max(48, this.inputEl.scrollHeight))}px`;
    }

    setRefineOnly(flag) {
        this.refineOnly = Boolean(flag);
        this.modeExecBtn.classList.toggle('on', !this.refineOnly);
        this.modeRefineBtn.classList.toggle('on', this.refineOnly);
        this.inputEl.placeholder = this.refineOnly
            ? '仅细化需求模式（本轮不改文件）：和子 Agent 确认边界、接口、方案或澄清问题…'
            : this.activeMeta?.status === 'running'
                ? '子 Agent 运行中：直接发送可实时插话调整方向或补充需求（将在下一步生效）…'
                : '直接对这个子 Agent 说话：细化需求、追问细节、补充约束或让它执行改动…（Enter 发送）';
    }

    applyChip(chip) {
        if (typeof chip.refineOnly === 'boolean')
            this.setRefineOnly(chip.refineOnly);
        if (chip.append && this.inputEl.value.trim())
            this.inputEl.value = `${this.inputEl.value.trimEnd()}\n${chip.text}`;
        else
            this.inputEl.value = chip.text;
        this.autoResize();
        this.saveDraft();
        this.syncComposer();
        this.inputEl.focus();
        this.inputEl.setSelectionRange(this.inputEl.value.length, this.inputEl.value.length);
    }

    renderTabs() {
        const pendingCnt = this.agents.filter(a => a.pendingSync).length;
        this.syncAllBtn.hidden = pendingCnt < 2;
        if (pendingCnt >= 2) {
            const lbl = this.syncAllBtn.querySelector('.sc-sa-lbl');
            if (lbl) lbl.textContent = `同步全部 (${pendingCnt})`;
        }
        if (this.agents.length <= 1) {
            this.tabsEl.hidden = true;
            this.tabsEl.textContent = '';
            return;
        }
        this.tabsEl.hidden = false;
        this.tabsEl.replaceChildren(...this.agents.map(a => {
            const on = a.id === this.activeId;
            const sm = statusMeta(a.status);
            const hasUnread = !on && this.unread.has(a.id);
            return h('button', {
                type: 'button',
                role: 'tab',
                'aria-selected': String(on),
                class: `sc-tab ${sm.cls}${on ? ' on' : ''}`,
                title: `${a.description || a.id} · ${sm.label}（${a.id}）`,
                onclick: () => void this.select(a.id),
            },
                a.status === 'running' ? h('span', { class: 'spinner' }) : h('i', { class: 'sc-dot' }),
                h('span', { class: 'sc-tab-lbl' }, a.description || a.id),
                a.userTurns ? h('span', { class: 'sc-tab-cnt' }, `${a.userTurns}`) : null,
                hasUnread ? h('i', { class: 'sc-unread', title: '有新回复' }) : null,
            );
        }));
    }

    renderHead() {
        const m = this.activeMeta;
        if (!m) {
            this.headEl.textContent = '';
            this.headEl.hidden = true;
            return;
        }
        this.headEl.hidden = false;
        const info = agentInfo(m.type || 'explore');
        const sm = statusMeta(m.status);
        this.syncBtn = h('button', {
            type: 'button',
            class: `btn sm ${m.pendingSync ? 'sc-sync-hot' : 'ghost'}`,
            title: '把你和这个子 Agent 细化后的需求与最新结论同步回主 Agent',
            onclick: () => this.openSyncMenu(),
        }, icon('share'), h('span', null, m.pendingSync ? '同步给主 Agent' : '同步给主 Agent'), icon('down'));
        const idChip = h('button', {
            type: 'button',
            class: 'sc-id',
            title: `点击复制 agent_id：${m.id}`,
            onclick: () => {
                copyText(m.id);
                toast(`已复制 ${m.id}`, 'info', 1400);
            },
        }, m.id);
        this.headEl.replaceChildren(
            h('div', { class: 'sc-head-main' },
                h('div', { class: 'sc-head-row1' },
                    h('span', { class: `achip ag-${info.color}` }, h('i'), info.label),
                    h('h3', { class: 'sc-title', title: m.description }, m.description || '子 Agent'),
                    h('span', { class: `sc-status ${sm.cls}` },
                        m.status === 'running' ? h('span', { class: 'spinner' }) : h('i', { class: 'sc-dot' }),
                        sm.label,
                    ),
                ),
                h('div', { class: 'sc-head-row2' },
                    idChip,
                    m.userTurns ? h('span', { class: 'sc-meta-tag' }, `已对话 ${m.userTurns} 轮`) : h('span', { class: 'sc-meta-tag muted' }, '尚未细化'),
                    m.changedFiles?.length ? h('button', {
                        type: 'button',
                        class: `sc-id sc-files-btn${this.filesExpanded ? ' on' : ''}`,
                        title: '展开/收起该子 Agent 修改的文件列表，点击文件直达 Diff',
                        onclick: () => {
                            this.filesExpanded = !this.filesExpanded;
                            this.renderHead();
                            this.renderFiles();
                        },
                    }, `改动 ${m.changedFiles.length} 个文件`) : null,
                    m.liveStatus ? h('span', { class: 'sc-live-note', title: m.liveStatus }, m.liveStatus) : null,
                ),
            ),
            h('div', { class: 'sc-head-actions' },
                h('button', {
                    type: 'button',
                    class: 'icon-btn sm',
                    title: '复制本子 Agent 需求细化记录（Markdown）',
                    'aria-label': '复制为 Markdown',
                    onclick: () => void this.copyMarkdown(),
                }, icon('copy')),
                m.callId && this.hooks.locateTask ? h('button', {
                    type: 'button',
                    class: 'icon-btn sm',
                    title: '在主对话中定位该 Task 卡片',
                    onclick: () => {
                        this.hooks.locateTask(m.callId);
                        this.close();
                    },
                }, icon('target')) : null,
                this.syncBtn,
            ),
        );
    }

    renderFiles() {
        const files = Array.isArray(this.activeMeta?.changedFiles) ? this.activeMeta.changedFiles : [];
        if (!files.length || !this.filesExpanded) {
            this.filesEl.hidden = true;
            this.filesEl.textContent = '';
            return;
        }
        this.filesEl.hidden = false;
        this.filesEl.replaceChildren(
            h('span', { class: 'sc-files-k' }, '改动文件：'),
            ...files.map(fp => {
                const short = String(fp).split(/[\\/]/).slice(-2).join('/');
                return h('button', {
                    type: 'button',
                    class: 'sc-file-chip',
                    title: `${fp}\n点击在「改动」面板查看 Diff`,
                    onclick: () => {
                        if (this.hooks.showChanges) {
                            this.hooks.showChanges(fp);
                            this.close();
                        }
                        else {
                            copyText(fp);
                            toast(`已复制路径：${short}`, 'info', 1600);
                        }
                    },
                }, icon('file-edit'), h('span', null, short));
            }),
        );
    }

    renderBrief() {
        const prompt = String(this.activeMeta?.initialPrompt || '').trim();
        if (!prompt) {
            this.briefEl.hidden = true;
            this.briefEl.textContent = '';
            return;
        }
        this.briefEl.hidden = false;
        const preview = prompt.replace(/\s+/g, ' ').slice(0, 120);
        const body = h('div', { class: 'sc-brief-body', hidden: !this.briefExpanded }, prompt);
        const btn = h('button', {
            type: 'button',
            class: 'sc-brief-toggle',
            onclick: () => {
                this.briefExpanded = !this.briefExpanded;
                body.hidden = !this.briefExpanded;
                btn.classList.toggle('open', this.briefExpanded);
            },
        },
            h('span', { class: 'sc-brief-k' }, '主 Agent 分配的需求'),
            h('span', { class: 'sc-brief-prev' }, preview + (prompt.length > 120 ? '…' : '')),
            icon('right', 'chev'),
        );
        btn.classList.toggle('open', this.briefExpanded);
        this.briefEl.replaceChildren(btn, body);
    }

    renderStream({ scrollBottom = true } = {}) {
        this.itemEls.clear();
        this.dirtyMarkdown.clear();
        if (!this.items.length) {
            this.streamEl.replaceChildren(h('div', { class: 'sc-empty' }, '暂无对话记录，直接发一条消息开始与该子 Agent 细化需求。'));
            return;
        }
        const frag = document.createDocumentFragment();
        for (const it of this.items) {
            const node = this.renderItem(it);
            if (node) {
                this.itemEls.set(it.id, node);
                frag.appendChild(node);
            }
        }
        this.streamEl.replaceChildren(frag);
        if (scrollBottom)
            requestAnimationFrame(() => this.scrollToBottom());
    }

    renderItem(it) {
        if (!it)
            return null;
        switch (it.kind) {
            case 'delegate':
                return h('div', { class: 'sc-msg is-delegate', 'data-id': it.id },
                    h('div', { class: 'sc-msg-meta' },
                        icon('flow'),
                        h('span', null, '主 Agent 派发任务'),
                        it.refineOnly ? h('span', { class: 'sc-pill wait' }, '需先细化需求') : null,
                        h('span', { class: 'sc-ts' }, fmtClock(it.ts)),
                    ),
                    h('div', { class: 'sc-delegate-text' }, it.text || ''),
                );
            case 'user':
                return h('div', { class: 'sc-msg is-user', 'data-id': it.id },
                    h('div', { class: 'sc-msg-meta' },
                        h('span', null, '你 → 子 Agent'),
                        it.steered ? h('span', { class: 'sc-pill progress' }, '运行中插话') : null,
                        it.refineOnly ? h('span', { class: 'sc-pill wait' }, '仅细化') : null,
                        h('span', { class: 'sc-ts' }, fmtClock(it.ts)),
                    ),
                    h('div', { class: 'sc-user-bubble' }, it.text || ''),
                );
            case 'thinking': {
                const open = false;
                const body = h('pre', { class: 'sc-think-body', hidden: !open }, it.text || '');
                const line = h('button', {
                    type: 'button',
                    class: 'sc-think-line',
                    onclick: () => {
                        body.hidden = !body.hidden;
                        line.classList.toggle('open', !body.hidden);
                    },
                },
                    icon('think'),
                    h('span', { class: 'sc-think-k' }, it.done ? '思考过程' : '正在思考…'),
                    h('span', { class: 'sc-think-preview' }, String(it.text || '').split('\n')[0].slice(0, 80)),
                    icon('right', 'chev'),
                );
                return h('div', { class: `sc-think${it.done ? '' : ' live'}`, 'data-id': it.id }, line, body);
            }
            case 'assistant': {
                const info = agentInfo(this.activeMeta?.type || 'explore');
                return h('div', { class: `sc-msg is-ai${it.done === false ? ' live' : ''}`, 'data-id': it.id },
                    h('div', { class: 'sc-msg-meta' },
                        h('span', { class: `adot ag-${info.color}` }),
                        h('span', null, info.label),
                        it.done === false ? h('span', { class: 'sc-pill progress' }, '输出中…') : null,
                        h('span', { class: 'sc-ts' }, fmtClock(it.ts)),
                    ),
                    h('div', { class: 'md sc-md', html: markdown(it.text || '') }),
                );
            }
            case 'tool': {
                const st = it.status || 'done';
                const detail = it.output ? h('pre', { class: `sc-tool-out${st === 'error' ? ' err' : ''}`, hidden: true }, it.output) : null;
                const head = h('button', {
                    type: 'button',
                    class: 'sc-tool-line',
                    disabled: !detail,
                    onclick: () => {
                        if (!detail) return;
                        detail.hidden = !detail.hidden;
                        head.classList.toggle('open', !detail.hidden);
                    },
                },
                    st === 'running' ? h('span', { class: 'spinner' }) : icon(st === 'error' || st === 'denied' ? 'x' : 'check'),
                    h('b', { class: 'sc-tool-n' }, toolName(it.name || 'Tool')),
                    h('span', { class: 'sc-tool-l', title: it.label || '' }, it.label || ''),
                    it.display ? h('span', { class: 'sc-tool-d' }, it.display) : null,
                    Number.isFinite(it.ms) ? h('span', { class: 'sc-tool-ms' }, it.ms < 1000 ? `${it.ms}ms` : fmtMs(it.ms)) : null,
                    detail ? icon('right', 'chev') : null,
                );
                return h('div', { class: `sc-tool st-${st}`, 'data-id': it.id }, head, detail);
            }
            case 'sync':
                return h('div', { class: 'sc-sync-div', 'data-id': it.id },
                    icon('check'),
                    h('span', null, it.text || '已同步给主 Agent'),
                    h('span', { class: 'sc-ts' }, fmtClock(it.ts)),
                );
            case 'notice':
                return h('div', { class: `sc-notice lv-${it.level || 'info'}`, 'data-id': it.id },
                    icon(it.level === 'error' || it.level === 'warn' ? 'alert' : 'info'),
                    h('span', null, it.text || ''),
                );
            default:
                return null;
        }
    }

    syncComposer() {
        const m = this.activeMeta;
        const running = m?.status === 'running';
        const hasText = Boolean(this.inputEl.value.trim());
        this.stopBtn.hidden = !running;
        this.sendBtn.disabled = !m || this.sending || !hasText;
        const lbl = this.sendBtn.querySelector('.sc-send-lbl');
        if (lbl)
            lbl.textContent = running ? '插话' : (this.refineOnly ? '发送细化' : '发送');
        this.hintEl.textContent = !m
            ? ''
            : running
                ? '运行中可直接插话（不中断当前步骤）'
                : m.status === 'awaiting_user'
                    ? '子 Agent 正在等你细化/确认需求'
                    : m.pendingSync
                        ? '有未同步给主 Agent 的细化结果'
                        : '保留原上下文独立续聊，不打断主 Agent';
        this.setRefineOnly(this.refineOnly);
    }

    async submit() {
        if (!this.sid || !this.activeMeta || this.sending)
            return;
        const text = this.inputEl.value.trim();
        if (!text)
            return;
        const targetId = this.activeMeta.id;
        const refineOnly = this.refineOnly;
        this.sending = true;
        this.syncComposer();
        try {
            const res = await call('subagent.send', this.sid, targetId, text, { refineOnly });
            this.inputEl.value = '';
            this.drafts.delete(this.draftKey());
            this.autoResize();
            if (res?.agentId && res.agentId !== this.activeId)
                this.activeId = res.agentId;
            if (res?.mode === 'steered')
                toast('已插话给该子 Agent，将在下一步立即生效', 'info', 2200);
            this.scrollToBottom();
        }
        catch (e) {
            errorToast(e);
        }
        finally {
            this.sending = false;
            this.syncComposer();
            this.inputEl.focus();
        }
    }

    async stopActive() {
        if (!this.sid || !this.activeMeta)
            return;
        try {
            await call('subagent.stop', this.sid, this.activeMeta.id);
            toast('已停止当前子 Agent（上下文已保留，可继续对话）', 'info', 2200);
        }
        catch (e) {
            errorToast(e);
        }
    }

    openSyncMenu() {
        if (!this.sid || !this.activeMeta || !this.syncBtn)
            return;
        const m = this.activeMeta;
        showMenu(this.syncBtn, [
            { header: `同步「${m.description || m.id}」到主 Agent` },
            {
                label: '仅记入主 Agent 上下文',
                desc: '下一轮生效',
                icon: 'file',
                onClick: () => void this.doSync('note'),
            },
            {
                label: '同步并让主 Agent 立即继续',
                desc: '推送总结',
                icon: 'send',
                onClick: () => void this.doSync('continue'),
            },
        ], { width: 270 });
    }

    async doSync(mode) {
        if (!this.sid || !this.activeMeta)
            return;
        try {
            const r = await call('subagent.sync', this.sid, this.activeMeta.id, mode);
            if (mode === 'note')
                toast('已将细化需求与结论记入主 Agent 上下文', 'info', 2400);
            else
                toast(r?.steered ? '已插话同步给运行中的主 Agent' : '已同步给主 Agent 并开始继续处理', 'info', 2600);
        }
        catch (e) {
            errorToast(e);
        }
    }

    openSyncAllMenu() {
        const pendingCnt = this.agents.filter(a => a.pendingSync).length;
        if (!this.sid || pendingCnt < 1)
            return;
        showMenu(this.syncAllBtn, [
            { header: `合并同步全部 ${pendingCnt} 个待同步子 Agent` },
            {
                label: '合并记入主 Agent 上下文',
                desc: '下一轮生效',
                icon: 'file',
                onClick: () => void this.doSyncAll('note'),
            },
            {
                label: '合并同步并让主 Agent 立即继续',
                desc: '一次汇总',
                icon: 'send',
                onClick: () => void this.doSyncAll('continue'),
            },
        ], { width: 290 });
    }

    async doSyncAll(mode) {
        if (!this.sid)
            return;
        try {
            const r = await call('subagent.syncAll', this.sid, mode);
            if (!r?.count) {
                toast('当前没有待同步的子 Agent', 'info', 1800);
                return;
            }
            if (mode === 'note')
                toast(`已合并 ${r.count} 个子 Agent 的细化结果至主 Agent 上下文`, 'info', 2600);
            else
                toast(r.steered ? `已插话合并同步 ${r.count} 个子 Agent 给主 Agent` : `已合并同步 ${r.count} 个子 Agent 并让主 Agent 继续`, 'info', 2800);
            await this.refresh();
        }
        catch (e) {
            errorToast(e);
        }
    }

    async copyMarkdown() {
        if (!this.sid || !this.activeMeta)
            return;
        try {
            const md = await call('subagent.markdown', this.sid, this.activeMeta.id);
            copyText(md);
            toast('已复制子 Agent 细化记录（Markdown）', 'info', 2000);
        }
        catch (e) {
            errorToast(e);
        }
    }
}
