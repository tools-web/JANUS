import { h, icon } from './dom.js';
import { toast } from './ui.js';
import { badge, button } from './team-controls.js';
import { hasReceipt } from './team-board-model.js';
import { gap, line, neighbors, section, taskExplorer, verification } from './team-explorer.js';

export function deliveryPane(team, state, model, { drafts, change, locate, follow }) {
    const { byId: parents, children, status, unlocks } = model;
    const records = team.tasks.filter(hasReceipt).sort((a, b) =>
        Number(b.status === 'review') - Number(a.status === 'review') ||
        (a.status === 'review' ? a.updatedAt - b.updatedAt : b.updatedAt - a.updatedAt));
    if (!records.length) return h('section', { class: 'tw-empty' },
        icon('inbox'), h('h3', null, '还没有交付记录'), '在任务看板派发任务，队员提交的说明、文件和检查结果将汇集在这里。');
    const groups = [['all', '全部', records], ['review', '待复核', records.filter(t => t.status === 'review')],
        ['completed', '已完成', records.filter(t => t.status === 'completed')], ['issues', '异常', records.filter(t => status(t)[1] === 'err')]];
    return taskExplorer(team, state, model, { kind: 'delivery', title: '交付列表', placeholder: '搜索任务、队员或交付文件',
        groups, render: receipt, nextReview: true });

    function receipt(t, { advance, owner, name }) {
        const ev = t.evidence, review = t.status === 'review', reviewer = t.approvedBy || t.reviewer;
        const warning = ev?.needsNote && t.verification;
        const text = warning && t.resultSummary?.startsWith(warning + '。') ? t.resultSummary.slice(warning.length + 1) : t.resultSummary;
        const files = t.deliverables || [];
        const next = children(t);
        const jump = (d, upstream) => {
            const others = d.unmetDeps?.filter(id => id !== t.id) || [];
            const effect = !upstream && review && d.status === 'pending'
                ? unlocks(t, d) ? '通过后解锁' : '还等 ' + others.join('、') : '';
            return h('button', { type: 'button', class: 'tw-jump', disabled: !team.active, [upstream ? 'data-upstream' : 'data-downstream']: d.id,
                title: '到看板定位 ' + d.title, onclick: () => locate(d.id) },
                h('b', null, d.id), h('span', null, d.title), effect && h('small', null, effect), icon('right'));
        };
        function related(upstream, items) {
            if (!items?.length) return null;
            const box = h('section');
            neighbors(items, 5, (page, controls) => {
                const title = upstream ? '前置任务' : '下游任务';
                box.replaceChildren(line(icon(upstream ? 'link' : 'branch'), h('strong', null, title), gap(), controls),
                    ...page.map(item => !upstream ? jump(item, false)
                        : parents.has(item) ? jump(parents.get(item), true) : badge('缺少 ' + item, 'err')));
            });
            return box;
        }
        return h('div', { class: 'tw-sheet' },
            h('header', null, line(badge(...status(t)), h('b', null, `${t.id} · v${t.version}`), gap(),
                button('协作图', () => follow(t.id), 'ghost', 'branch'),
                team.active ? button('定位任务', () => locate(t.id), 'ghost', 'layers') : '已解散 · 只读', advance),
                h('h2', null, t.title), line(icon('user'), owner(t), reviewer && [icon('right'), icon('shield'), name(reviewer)]),
                h('p', null, text || '队员未填写交付说明。')),
            verification(t),
            section('file', `交付文件 · ${files.length}`, files.length
                ? line(files.map(path => h('code', { title: path }, path))) : line('没有登记交付文件')),
            (t.blockedBy?.length || next.length) ? h('div', { class: 'tw-links' },
                related(true, t.blockedBy), related(false, next)) : null,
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
}
