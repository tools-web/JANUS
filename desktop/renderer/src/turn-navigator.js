// 2.6.65：对话右侧竖向分格轮次导航条（点击任意刻度直达对应用户提问轮次，悬停预览，滚动实时高亮当前轮次）
import { h } from './dom.js';

function cleanPreviewText(text, files, images) {
    const raw = String(text ?? '').replace(/\r\n?/g, '\n').trim();
    if (raw) {
        const line = raw
            .split('\n')
            .map(l => l.replace(/^\s*(?:#{1,6}\s+|[-*•>]\s+|\d+[.)]\s+)/, '').trim())
            .filter(Boolean)
            .join(' · ')
            .replace(/\s+/g, ' ')
            .trim();
        if (line)
            return line.length > 96 ? `${line.slice(0, 93)}…` : line;
    }
    if (Array.isArray(files) && files.length) {
        const first = String(files[0] ?? '').split(/[\\/]/).pop() || '附件';
        return files.length > 1 ? `[附件] ${first} 等 ${files.length} 个文件` : `[附件] ${first}`;
    }
    if (Array.isArray(images) && images.length)
        return images.length > 1 ? `[图片] 共 ${images.length} 张` : '[图片]';
    return '（空消息）';
}

function fmtTurnTime(ts) {
    const n = Number(ts);
    if (!Number.isFinite(n) || n <= 0)
        return '';
    try {
        return new Date(n).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    }
    catch {
        return '';
    }
}

/**
 * 从会话条目列表抽取所有真实用户提问轮次（排除工作流步骤分隔项与子 Agent 条目）。
 */
export function extractUserTurns(items) {
    if (!Array.isArray(items) || !items.length)
        return [];
    const out = [];
    for (const it of items) {
        if (!it || it.kind !== 'user' || it.step || it.parentId)
            continue;
        if (!it.id)
            continue;
        const files = Array.isArray(it.files) ? it.files : [];
        const images = Array.isArray(it.images) ? it.images : [];
        out.push({
            id: it.id,
            index: out.length + 1,
            ts: it.ts || 0,
            time: fmtTurnTime(it.ts),
            preview: cleanPreviewText(it.text, files, images),
            attCount: files.length + images.length,
            steer: Boolean(it.steer),
        });
    }
    return out;
}

/**
 * 根据滚动容器与各已挂载用户轮次的顶部偏移，确定当前视口对应的轮次 ID。
 */
export function resolveActiveTurnId(turns, positions, { scrollTop = 0, clientHeight = 0, scrollHeight = 0 } = {}) {
    if (!Array.isArray(turns) || !turns.length)
        return '';
    if (scrollHeight > 0 && clientHeight > 0 && scrollHeight - clientHeight - scrollTop <= 24)
        return turns[turns.length - 1].id;
    const anchor = scrollTop + Math.min(180, Math.max(72, clientHeight * 0.28));
    let activeId = '';
    for (const t of turns) {
        const top = positions.get(t.id);
        if (top == null)
            continue;
        if (top <= anchor)
            activeId = t.id;
        else if (!activeId) {
            activeId = t.id;
            break;
        }
        else {
            break;
        }
    }
    return activeId || turns[turns.length - 1].id;
}

export class TurnNavigator {
    el;
    railEl;
    tipEl;
    tipMetaEl;
    tipTextEl;
    hooks;
    turns = [];
    btns = new Map();
    sig = '';
    activeId = '';
    hoveredIdx = -1;
    visible = false;
    scrollRaf = 0;

    constructor(hooks = {}) {
        this.hooks = hooks;
        this.railEl = h('div', { class: 'turn-nav-rail', role: 'list' });
        this.tipMetaEl = h('div', { class: 'turn-nav-tip-meta' });
        this.tipTextEl = h('div', { class: 'turn-nav-tip-text' });
        this.tipEl = h('div', { class: 'turn-nav-tip', hidden: true, role: 'tooltip' }, this.tipMetaEl, this.tipTextEl);
        this.el = h('nav', {
            class: 'turn-nav no-drag',
            'aria-label': '对话轮次快速导航',
            hidden: true,
        }, this.tipEl, this.railEl);
        this.el.addEventListener('pointerleave', () => this.clearHover());
    }

    hide() {
        this.visible = false;
        this.el.hidden = true;
        this.clearHover();
    }

    update(view, show = true) {
        if (!show || !view) {
            this.hide();
            return;
        }
        const turns = extractUserTurns(view.items);
        if (!turns.length) {
            this.turns = [];
            this.sig = '';
            this.btns.clear();
            this.railEl.replaceChildren();
            this.hide();
            return;
        }
        this.visible = true;
        this.el.hidden = false;
        const nextSig = `${view.sid}|${turns.map(t => `${t.id}:${t.preview.length}:${t.attCount}:${t.steer ? 1 : 0}`).join('|')}`;
        if (nextSig !== this.sig) {
            this.sig = nextSig;
            this.turns = turns;
            this.btns.clear();
            const nodes = turns.map((t, idx) => {
                const btn = h('button', {
                    type: 'button',
                    class: 'turn-tick',
                    role: 'listitem',
                    'data-id': t.id,
                    'data-idx': String(idx),
                    'aria-label': `跳到第 ${t.index} 轮对话：${t.preview}`,
                    onclick: () => this.jump(t.id),
                    onpointerenter: () => this.showHover(idx, btn),
                    onfocus: () => this.showHover(idx, btn),
                    onblur: () => this.clearHover(),
                }, h('span', { class: 'turn-dash', 'aria-hidden': 'true' }));
                this.btns.set(t.id, btn);
                return btn;
            });
            this.railEl.replaceChildren(...nodes);
            if (!this.activeId || !this.btns.has(this.activeId))
                this.activeId = turns[turns.length - 1].id;
            this.paintActive();
        }
        this.scheduleSyncActive();
    }

    jump(id) {
        if (!id)
            return;
        this.activeId = id;
        this.paintActive();
        this.hooks.onJump?.(id);
    }

    showHover(idx, btn) {
        const t = this.turns[idx];
        if (!t || !btn)
            return;
        this.hoveredIdx = idx;
        this.applyProximity(idx);
        const badges = [];
        badges.push(h('span', { class: 'turn-nav-idx' }, `#${t.index}`));
        if (t.time)
            badges.push(h('span', { class: 'turn-nav-time' }, t.time));
        if (t.attCount > 0)
            badges.push(h('span', { class: 'turn-nav-pill' }, `${t.attCount} 附件`));
        if (t.steer)
            badges.push(h('span', { class: 'turn-nav-pill steer' }, '插话'));
        this.tipMetaEl.replaceChildren(...badges);
        this.tipTextEl.textContent = t.preview;
        this.tipEl.hidden = false;
        // 垂直对齐到当前悬停的刻度格，并限制在导航容器高度范围内
        const navRect = this.el.getBoundingClientRect?.();
        const btnRect = btn.getBoundingClientRect?.();
        if (navRect && btnRect && navRect.height > 0) {
            const centerY = (btnRect.top + btnRect.height / 2) - navRect.top;
            this.tipEl.style.top = `${Math.max(12, Math.min(navRect.height - 12, Math.round(centerY)))}px`;
        }
    }

    clearHover() {
        if (this.hoveredIdx >= 0) {
            this.hoveredIdx = -1;
            this.applyProximity(-1);
        }
        this.tipEl.hidden = true;
    }

    applyProximity(hoverIdx) {
        let i = 0;
        for (const btn of this.btns.values()) {
            const dist = hoverIdx >= 0 ? Math.abs(i - hoverIdx) : 99;
            btn.classList.toggle('hovered', dist === 0);
            btn.classList.toggle('near', dist === 1);
            i++;
        }
    }

    paintActive() {
        for (const [id, btn] of this.btns) {
            const on = id === this.activeId;
            btn.classList.toggle('on', on);
            if (on)
                btn.setAttribute('aria-current', 'location');
            else
                btn.removeAttribute('aria-current');
        }
        const activeBtn = this.btns.get(this.activeId);
        if (activeBtn && this.railEl.scrollHeight > this.railEl.clientHeight + 2)
            activeBtn.scrollIntoView?.({ block: 'nearest' });
    }

    scheduleSyncActive() {
        if (!this.visible || !this.turns.length)
            return;
        if (this.scrollRaf)
            return;
        const run = () => {
            this.scrollRaf = 0;
            this.syncActive();
        };
        if (typeof requestAnimationFrame === 'function')
            this.scrollRaf = requestAnimationFrame(run);
        else
            run();
    }

    syncActive() {
        if (!this.visible || !this.turns.length)
            return;
        const scroller = this.hooks.getScroller?.();
        const getEl = this.hooks.getTurnElement;
        if (!scroller || typeof getEl !== 'function')
            return;
        const scRect = scroller.getBoundingClientRect?.();
        const positions = new Map();
        for (const t of this.turns) {
            const node = getEl(t.id);
            if (!node || !node.isConnected)
                continue;
            const r = node.getBoundingClientRect?.();
            if (r && scRect)
                positions.set(t.id, r.top - scRect.top + scroller.scrollTop);
            else if (typeof node.offsetTop === 'number')
                positions.set(t.id, node.offsetTop);
        }
        const nextId = resolveActiveTurnId(this.turns, positions, {
            scrollTop: scroller.scrollTop,
            clientHeight: scroller.clientHeight,
            scrollHeight: scroller.scrollHeight,
        });
        if (nextId && nextId !== this.activeId) {
            this.activeId = nextId;
            this.paintActive();
        }
    }
}
