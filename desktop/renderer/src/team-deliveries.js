import { h, icon } from './dom.js';
import { toast } from './ui.js';
import { CHECK_LABELS as checks } from './flow-stepper.js';
import { badge, button, pager } from './team-controls.js';

const labels = { review: ['待复核', 'purple'], completed: ['已完成', 'ok'], failed: ['失败', 'err'], blocked: ['受阻', 'err'] };
const line = (...parts) => h('div', { class: 'tw-rline' }, parts);
const empty = message => h('div', { class: 'tw-empty' }, message);
const gap = () => h('span', { class: 'grow' });
const PAGE = 16;

export function deliveryPane(team, state, { drafts, change, locate }) {
    const tasks = team?.tasks || [];
    const records = tasks.filter(t => Object.hasOwn(labels, t.status)).sort((a, b) =>
        Number(b.status === 'review') - Number(a.status === 'review') ||
        (a.status === 'review' ? a.updatedAt - b.updatedAt : b.updatedAt - a.updatedAt));
    if (!records.length) return h('section', { class: 'tw-empty' },
        icon('inbox'), h('h3', null, '还没有交付记录'), '在任务看板派发任务，队员提交的说明、文件和检查结果将汇集在这里。');
    const names = new Map(team.members.map(m => [m.id, m.name]));
    const name = key => names.get(key) || key || '未指定';
    const owner = t => name(t.reviewFrom || t.owner || t.role);
    const list = h('div', { class: 'tw-delivery-queue', role: 'group', 'aria-label': '交付列表' });
    const detail = h('article', { class: 'tw-receipt', tabindex: -1, 'aria-label': '交付详情' });
    const foot = h('div', { class: 'tw-rline', role: 'status' });
    const search = h('input', { type: 'search', value: state.query || '', placeholder: '搜索任务、队员或交付文件',
        'aria-label': '搜索交付记录', 'data-focus': 'receipt-search', oninput: () => { state.query = search.value; draw(); } });
    const filters = h('div', { class: 'tw-filters', role: 'group', 'aria-label': '交付状态' });
    const root = h('div', { class: 'tw-delivery' },
        h('aside', { class: 'tw-inbox' }, line(icon('inbox'), h('strong', null, '交付列表'), gap(), h('span', { title: team.name }, team.name)),
            h('label', { class: 'tw-search' }, icon('search'), search), filters, list, foot), detail);
    const groups = [['all', '全部', records], ['review', '待复核', records.filter(t => t.status === 'review')],
        ['completed', '已完成', records.filter(t => t.status === 'completed')], ['issues', '异常', records.filter(t => labels[t.status][1] === 'err')]];
    for (const [key, label, rows] of groups) {
        const chip = button(label, () => { state.filter = key; draw(); }, 'ghost tw-chip');
        chip.dataset.focus = 'group-' + key;
        chip.append(h('b', null, rows.length));
        filters.append(chip);
    }

    function draw() {
        const q = search.value.toLowerCase().trim();
        const index = Math.max(0, groups.findIndex(([key]) => key === state.filter));
        [...filters.children].forEach((c, i) => c.setAttribute('aria-pressed', String(i === index)));
        const rows = groups[index][2].filter(t => !q || [t.id, t.title, t.owner, owner(t), ...(t.deliverables || [])].join(' ').toLowerCase().includes(q));
        const current = Math.max(0, rows.findIndex(t => t.id === state.id));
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
            return h('button', { type: 'button', class: 'tw-entry', 'data-receipt': t.id, 'data-focus': 'row-' + t.id,
                'aria-current': String(i === current), onclick: e => select(i, e.detail === 0),
                onkeydown: e => {
                    if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return;
                    e.preventDefault();
                    select(i + (e.key === 'ArrowDown' ? 1 : -1), true);
                } },
                line(h('b', null, t.id), owner(t), gap(), badge(...labels[t.status])),
                h('strong', { title: t.title }, t.title),
                t.evidence?.needsNote && t.status === 'review' && line(icon('alert'), t.verification));
        };
        list.replaceChildren(...rows.slice(page * PAGE, (page + 1) * PAGE).map(row));
        if (!rows.length) list.append(empty('没有匹配的交付记录'));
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
        const back = button('返回交付列表', () => {
            state.detail = false;
            root.classList.remove('is-detail');
            list.querySelector('[aria-current=true]')?.focus();
        }, 'ghost tw-back', 'left');
        // Reviews lead every filtered list. Keep the next decision explicit, even after approval.
        const target = rows[current + 1]?.status === 'review' ? current + 1 : 0;
        const advance = target !== current && rows[target]?.status === 'review' && team.active &&
            button('下一项待复核', () => select(target, true), 'ghost', 'right');
        detail.replaceChildren(back, t ? receipt(t, advance) : empty('调整筛选条件后，选择一项交付查看详情。'));
        detail.scrollTop = 0;
    }

    function receipt(t, advance) {
        const ev = t.evidence, review = t.status === 'review', reviewer = t.approvedBy || t.reviewer;
        const warning = ev?.needsNote && t.verification;
        const text = warning && t.resultSummary?.startsWith(warning + '。') ? t.resultSummary.slice(warning.length + 1) : t.resultSummary;
        const files = t.deliverables || [];
        const next = tasks.filter(d => d.blockedBy?.includes(t.id));
        const parents = new Map(tasks.map(d => [d.id, d]));
        const jump = (d, upstream) => {
            const others = d.unmetDeps?.filter(id => id !== t.id) || [];
            const effect = !upstream && review && d.status === 'pending'
                ? others.length ? '还等 ' + others.join('、') : '通过后解锁' : '';
            return h('button', { type: 'button', class: 'tw-jump', disabled: !team.active, [upstream ? 'data-upstream' : 'data-downstream']: d.id,
                title: '到看板定位 ' + d.title, onclick: () => locate(d.id) },
                h('b', null, d.id), h('span', null, d.title), effect && h('small', null, effect), icon('right'));
        };
        const evidence = [
            ...(ev?.passed || []).map(key => badge([icon('check'), checks[key]], 'ok')),
            ...(ev?.missing || []).map(key => badge('缺少' + checks[key], 'warn')),
        ];
        if (ev?.pending) evidence.push(badge(`${ev.pending} 项未通过`, 'err'));
        if (ev?.stale) evidence.push(badge(`${ev.stale} 项已过期`, 'warn'));
        if (ev?.outside) evidence.push(badge(`${ev.outside} 个文件超出范围`, 'warn'));
        const section = (glyph, heading, ...content) => h('section', null,
            line(icon(glyph), h('strong', null, heading)), content);
        return h('div', { class: 'tw-sheet' },
            h('header', null, line(badge(...labels[t.status]), h('b', null, `${t.id} · v${t.version}`), gap(),
                team.active ? button('定位任务', () => locate(t.id), 'ghost', 'layers') : '已解散 · 只读', advance),
                h('h2', null, t.title), line(icon('user'), owner(t), reviewer && [icon('right'), icon('shield'), name(reviewer)]),
                h('p', null, text || '队员未填写交付说明。')),
            section('shield-check', '验证记录', ev && h('small', null, `修改版本 ${ev.revision}`),
                line(evidence.length ? evidence : '暂无检查记录'),
                warning && h('div', { class: 'tw-caution' }, icon('alert'), ev.missing.length
                    ? '交付说明与验证记录不一致，请核实。' : warning)),
            section('file', `交付文件 · ${files.length}`, files.length
                ? line(files.map(path => h('code', { title: path }, path))) : line('没有登记交付文件')),
            (t.blockedBy?.length || next.length) ? h('div', { class: 'tw-links' },
                t.blockedBy?.length ? section('link', '前置任务', t.blockedBy.map(id =>
                    parents.has(id) ? jump(parents.get(id), true) : badge('缺少 ' + id, 'err'))) : null,
                next.length ? section('branch', '下游任务', next.map(d => jump(d, false))) : null) : null,
            review && team.active ? form(t) : t.reviewNote && section('message', '复核意见', h('p', null, t.reviewNote)));
    }

    function form(t) {
        const expectedVersion = { teamId: team.teamId, version: t.version, reviewId: t.reviewId };
        const key = 'review-' + JSON.stringify([t.id, expectedVersion]);
        const required = t.evidence?.needsNote;
        const note = h('textarea', { class: 'input', name: key, rows: 2, maxlength: 400, 'aria-label': '复核意见',
            placeholder: required ? '说明人工验证依据，或填写需要补充的内容' : '记录复核意见，退回时请说明需要修改的内容',
            oninput: update }, drafts.get(key) || '');
        const send = async pass => {
            approve.disabled = reject.disabled = note.disabled = true;
            const method = pass ? 'team.completeTask' : 'team.rejectTask';
            const feedback = pass ? { actor: '用户', reviewNote: note.value.trim() } : { reviewer: '用户', reason: note.value.trim() };
            try {
                const { newlyUnblocked = [] } = await change(method, t.id, { ...feedback, expectedVersion });
                drafts.delete(key);
                const ready = newlyUnblocked.map(d => d.id);
                const unlocked = ready.length > 3 ? `，已解锁 ${ready.length} 项任务` : ready.length ? '，已解锁 ' + ready.join('、') : '';
                toast(t.id + (pass ? ' 已通过' + unlocked : ' 已退回修改'), 'ok', 2200);
            } finally { note.disabled = false; update(); }
        };
        const approve = button('确认通过', () => send(true), 'primary', 'check');
        const reject = button('退回修改', () => send(false), '', 'left');
        function update() {
            reject.disabled = !note.value.trim();
            approve.disabled = Boolean(required && reject.disabled);
        }
        update();
        return h('footer', null, line(icon('message'), h('strong', null, '复核意见'), required ? '通过需填写依据' : '退回必填'),
            note, h('div', { class: 'tw-actions tw-receipt-actions' }, reject, approve));
    }
    draw();
    return root;
}
