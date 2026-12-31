import { h, icon } from './dom.js';
import { button, pager, badge } from './team-controls.js';
import { CHECK_LABELS, checkNames } from './checks.js';

export const line = (...parts) => h('div', { class: 'tw-rline' }, parts);
const empty = message => h('div', { class: 'tw-empty' }, message);
export const gap = () => h('span', { class: 'grow' });
const PAGE = 16;

export const section = (glyph, heading, ...content) => h('section', null,
    line(icon(glyph), h('strong', null, heading)), content);

// Keep a shared, bounded slice of each direction even for very wide fan-out.
export function neighbors(items, size, paint) {
    const count = Math.ceil(items.length / size);
    function show(page) {
        const controls = count > 1 && pager(page, count, step => {
            const next = show(page + step);
            const buttons = next.querySelectorAll('button:enabled');
            buttons[step > 0 ? buttons.length - 1 : 0].focus();
        });
        paint(items.slice(page * size, (page + 1) * size), controls);
        return controls;
    }
    show(0);
}

export function verification(t) {
    const ev = t.evidence;
    const evidence = [
        ...(ev?.passed || []).map(key => badge([icon('check'), CHECK_LABELS[key]], 'ok')),
        ...(ev?.missing || []).map(key => badge('缺少' + CHECK_LABELS[key], 'warn')),
    ];
    if (ev?.pending) evidence.push(badge(`${ev.pending} 项未通过`, 'err'));
    if (ev?.stale) evidence.push(badge(`${ev.stale} 项已过期`, 'warn'));
    if (ev?.outside) evidence.push(badge(`${ev.outside} 个文件超出范围`, 'warn'));
    return section('shield-check', '验证记录',
        t.requiredChecks?.length ? line('必验 · ' + checkNames(t.requiredChecks)) : null,
        line(evidence.length ? evidence : '暂无检查记录', ev && h('small', null, `修改版本 ${ev.revision}`)),
        ev?.needsNote && h('div', { class: 'tw-caution' }, icon('alert'),
            t.status === 'completed' ? '已人工复核，保留提交时的验证记录。' : t.verification || '请填写人工复核依据。'));
}

export function taskExplorer(team, state, model, { kind, title, placeholder, groups, render, nextReview }) {
    const { members, status, matching } = model;
    const name = key => members.get(key) || key || '未指定';
    const owner = t => name(t.reviewFrom || t.owner || t.role);
    const list = h('div', { class: 'tw-delivery-queue', role: 'group', 'aria-label': title });
    const detail = h('article', { class: 'tw-receipt', tabindex: -1, 'aria-label': title + '详情' });
    const foot = h('div', { class: 'tw-rline', role: 'status' });
    const search = h('input', { type: 'search', value: state.query || '', placeholder,
        'aria-label': placeholder, 'data-focus': kind + '-search', oninput: () => { state.query = search.value; draw(); } });
    const filters = h('div', { class: 'tw-filters', role: 'group', 'aria-label': title + '筛选' });
    const root = h('div', { class: 'tw-explorer tw-' + kind },
        h('aside', { class: 'tw-inbox' }, line(icon(kind === 'map' ? 'branch' : 'inbox'), h('strong', null, title), gap(), h('span', { title: team.name }, team.name)),
            h('label', { class: 'tw-search' }, icon('search'), search), filters, list, foot), detail);
    for (const [key, label, rows] of groups) {
        const chip = button(label, () => { state.filter = key; draw(); }, 'ghost tw-chip');
        chip.dataset.focus = 'group-' + key;
        chip.append(h('b', null, rows.size ?? rows.length));
        filters.append(chip);
    }

    let query, group, rows, positions, visiblePage;
    function draw() {
        const q = search.value.toLowerCase().trim();
        const index = Math.max(0, groups.findIndex(([key]) => key === state.filter));
        [...filters.children].forEach((c, i) => c.setAttribute('aria-pressed', String(i === index)));
        const [filter, , items] = groups[index];
        if (group !== index || query !== q) {
            query = q;
            group = index;
            visiblePage = -1;
            rows = Array.isArray(items) ? !q ? items : items.filter(t =>
                [t.id, t.title, t.owner, owner(t), ...(t.deliverables || [])].join(' ').toLowerCase().includes(q))
                : [...matching(filter, q)];
            positions = new Map(rows.map((t, i) => [t.id, i]));
        }
        const current = positions.get(state.id) ?? 0;
        const page = Math.floor(current / PAGE), pages = Math.ceil(rows.length / PAGE);
        const select = (i, keyboard = false) => {
            if (!rows[i]) return;
            state.id = rows[i].id;
            state.detail = true;
            draw();
            if (detail.offsetWidth && !list.offsetWidth) detail.focus();
            else if (keyboard) list.children[i % PAGE]?.focus();
        };
        const row = (t, pos) => {
            const i = page * PAGE + pos;
            return h('button', { type: 'button', class: 'tw-entry', [kind === 'map' ? 'data-task' : 'data-receipt']: t.id, 'data-focus': 'row-' + t.id,
                'aria-current': String(i === current), onclick: e => select(i, e.detail === 0),
                onkeydown: e => {
                    if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return;
                    e.preventDefault();
                    select(i + (e.key === 'ArrowDown' ? 1 : -1), true);
                } },
                line(h('b', null, t.id), owner(t), gap(), badge(...status(t))),
                h('strong', { title: t.title }, t.title),
                t.evidence?.needsNote && t.status === 'review' && line(icon('alert'), t.verification));
        };
        if (visiblePage !== page) {
            visiblePage = page;
            list.replaceChildren(...rows.slice(page * PAGE, (page + 1) * PAGE).map(row));
            if (!rows.length) list.append(empty('没有匹配的任务'));
            list.scrollTop = 0;
        } else if (rows.length) {
            list.querySelector('[aria-current=true]')?.setAttribute('aria-current', 'false');
            list.children[current % PAGE].setAttribute('aria-current', 'true');
        }
        foot.replaceChildren(h('span', null, `共 ${rows.length} 项`), pages > 1 ? pager(page, pages, d => {
            delete state.detail;
            state.id = rows[(page + d) * PAGE].id;
            draw();
            list.scrollTop = 0;
        }) : h('span', null, '↑ ↓ 切换任务'));
        const t = rows[current];
        if (!t || t.id !== state.id) state.detail = false;
        state.id = t?.id;
        root.classList.toggle('is-detail', Boolean(state.detail));
        const back = button('返回' + title, () => {
            state.detail = false;
            root.classList.remove('is-detail');
            list.querySelector('[aria-current=true]')?.focus();
        }, 'ghost tw-back', 'left');
        function follow(id) {
            if (!positions.has(id)) {
                state.query = search.value = '';
                state.filter = 'all';
            }
            state.id = id;
            state.detail = true;
            draw();
            list.querySelector('[aria-current=true]')?.scrollIntoView({ block: 'nearest' });
            detail.focus({ preventScroll: true });
        }
        // Reviews lead every filtered list. Keep the next decision explicit, even after approval.
        const target = rows[current + 1]?.status === 'review' ? current + 1 : 0;
        const advance = nextReview && target !== current && rows[target]?.status === 'review' && team.active &&
            button('下一项待复核', () => select(target, true), 'ghost', 'right');
        detail.replaceChildren(back, t ? render(t, { advance, follow, owner, name }) : empty('调整筛选条件后，选择一项任务查看详情。'));
        detail.scrollTop = 0;
    }

    draw();
    requestAnimationFrame(() => {
        if (root.isConnected) list.querySelector('[aria-current=true]')?.scrollIntoView({ block: 'nearest' });
    });
    return root;
}
