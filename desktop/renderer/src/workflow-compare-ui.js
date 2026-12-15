import { h } from './dom.js';
import { compareWorkflowRuns, elapsedLabel } from './workflow-compare.js';

const projectLabel = { same: '同一项目', different: '跨项目', unknown: '项目未知' };
const templateLabel = { same: '模板一致', different: '模板有变化', unknown: '模板版本未知' };
const rowLabel = { same: '无变化', base: '仅基准', target: '仅对照', ambiguous: '无法配对', incomplete: '信息不足' };

function difference(row) {
    if (row.kind !== 'changed') return rowLabel[row.kind];
    return [row.status && '状态', row.visits && '次数', row.position && ('位置 ' + (row.from + 1) + ' → ' + (row.to + 1)), row.incomplete && '信息不足'].filter(Boolean).join(' · ');
}

export function workflowComparison(list, resultText, stepText) {
    const button = h('button', { type: 'button', class: 'btn sm workflow-compare-toggle', disabled: true, 'aria-pressed': 'false' }, '对照记录');
    const panel = h('section', { class: 'workflow-compare', hidden: true, 'aria-label': '运行记录对照' });
    let items = [];
    let active = false;
    const show = on => {
        active = on && items.length >= 2 && !button.disabled;
        button.textContent = active ? '返回列表' : '对照记录';
        button.setAttribute('aria-pressed', String(active));
        panel.hidden = !active;
        list.hidden = active;
        panel.replaceChildren();
        if (!active) return;

        let left = 1, right = 0;
        const chooser = (role, label) => h('select', { class: 'select workflow-compare-' + role, 'aria-label': label },
            items.map((item, i) => h('option', { value: String(i) }, [
                '#' + (i + 1), item.at === null ? '时间未知' : new Date(item.at).toLocaleString(), resultText[item.result],
            ].join('  '))));
        const base = chooser('base', '基准记录'), target = chooser('target', '对照记录');
        const changes = h('input', { type: 'checkbox', class: 'workflow-compare-changes' });
        const context = h('div', { class: 'workflow-compare-context' });
        const count = h('span', { class: 'workflow-compare-count', role: 'status' });
        const output = h('div', { class: 'workflow-compare-output', tabindex: '0', role: 'region', 'aria-label': '节点对照明细' });
        const cell = step => step ? h('td', { class: 's-' + step.status },
            h('span', { class: 'workflow-history-step-state s-' + step.status }, stepText[step.status]),
            h('span', { class: 'workflow-compare-visits' }, step.visitsKnown ? step.visits + ' 次' : '次数未知')) : h('td', { 'aria-label': '没有对应节点' }, '—');
        const paint = () => {
            base.value = String(left);
            target.value = String(right);
            const a = items[left], b = items[right];
            const diff = compareWorkflowRuns(a, b);
            const visible = diff.rows.filter(row => !changes.checked || row.kind !== 'same');
            const tags = [
                h('span', { class: 'wc-tag ' + diff.projects }, projectLabel[diff.projects]),
                h('span', { class: 'wc-tag ' + diff.template }, templateLabel[diff.template]),
            ];
            if (diff.sameRun) tags.push(h('span', { class: 'wc-tag wc-linked' }, '同一轮的两次记录'));
            const details = [];
            if (diff.projects !== 'same') details.push(h('div', { class: 'wc-projects' },
                h('span', null, '基准 · ' + (a.project || '未知项目')), h('span', null, '对照 · ' + (b.project || '未知项目'))));
            if (diff.sameRun) details.push(h('span', null, '累计耗时已扣除暂停时间，两条记录不能相加。'));
            if (diff.truncated) details.push(h('span', null, '长记录仅比较前 128 个节点。'));
            if (diff.uncertain) details.push(h('span', null, '重名或缺少标识的节点不配对，未知状态和次数不作推断。'));
            context.replaceChildren(h('div', { class: 'wc-tags' }, tags), ...details);
            count.textContent = [diff.changed + ' 个节点有变化', diff.unmatched ? '仅一侧出现 ' + diff.unmatched + ' 个' : '',
                diff.uncertain ? diff.uncertain + ' 条待核对' : ''].filter(Boolean).join(' · ');
            const heading = (name, entry) => h('th', { scope: 'col' }, name, h('span', { class: 'wc-duration' }, '累计 ' + elapsedLabel(entry)));
            const table = h('table', { 'aria-label': '按节点标识对照状态、次数和位置' },
                h('thead', null, h('tr', null, h('th', { scope: 'col' }, '节点'), heading('基准', a), heading('对照', b), h('th', { scope: 'col' }, '变化'))),
                h('tbody', null, visible.length ? visible.map(row => h('tr', { 'data-kind': row.kind },
                    h('th', { scope: 'row', dir: 'auto' }, row.id), cell(row.before), cell(row.after), h('td', null, difference(row)))) :
                    h('tr', null, h('td', { colspan: '4', class: 'wc-empty' }, diff.rows.length ? '所选记录没有节点变化。' : '所选记录未保存节点。'))));
            output.replaceChildren(table);
            output.scrollTop = 0;
        };
        base.addEventListener('change', () => { if (+base.value === right) right = left; left = +base.value; paint(); });
        target.addEventListener('change', () => { if (+target.value === left) left = right; right = +target.value; paint(); });
        changes.addEventListener('change', paint);
        const swap = h('button', { type: 'button', class: 'btn sm workflow-compare-swap', 'aria-label': '交换基准和对照',
            onclick: () => { [left, right] = [right, left]; paint(); } }, '交换');
        panel.replaceChildren(
            h('div', { class: 'workflow-compare-selectors' }, h('label', null, '基准', base), swap, h('label', null, '对照', target)),
            context,
            h('div', { class: 'workflow-compare-bar' }, count, h('label', null, changes, '隐藏无变化节点')),
            output, h('div', { class: 'workflow-compare-foot' }, '按节点标识配对。即便模板一致，输入和工作区内容也可能不同。这里仅展示历史记录。'));
        paint();
    };
    button.addEventListener('click', () => { if (!button.disabled) show(!active); });
    return { button, panel, setRows(rows) {
        items = rows;
        button.disabled = items.length < 2;
        button.title = button.disabled ? '至少需要两条记录，可扩大项目或结果范围' : '对照筛选范围内的两条记录';
        show(active);
    } };
}
