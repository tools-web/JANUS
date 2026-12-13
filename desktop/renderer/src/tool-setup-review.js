import { h } from './dom.js';

// Review the exact request, including selected items on the other tab. No
// IPC takes place here. Returning to the catalog preserves both filters.
export function showSetupReview({ dialog, request, entries, visible, back, keepVisible, confirm }) {
    const hidden = entries.filter(entry => !visible.has(entry));
    const reinstall = request.reinstallIds.length;
    const needsUv = entries.some(entry => entry.kind === 'tools' && entry.item.strategy === 'uv');
    const summary = [
        '共 ' + entries.length + ' 项',
        hidden.length && '其中 ' + hidden.length + ' 项不在当前列表',
        reinstall && '含 ' + reinstall + ' 项重装',
    ].filter(Boolean).join(' · ');
    function row(entry) {
        const tool = entry.kind === 'tools';
        const action = tool ? entry.ready ? '重装' : '安装' : entry.kind === 'external' ? '配置' : '启用';
        const detail = entry.kind === 'skills' ? request.enableSkills.join('、')
            : entry.item.strategy === 'winget' ? ['WinGet 管理安装位置', entry.item.path].filter(Boolean).join(' · ')
            : entry.detail;
        return h('div', { class: 'ts-row ts-review-row', role: 'listitem' },
            h('div', { class: 'ts-info' }, h('b', null, entry.title),
                detail ? h('small', { title: detail }, detail) : null),
            h('span', { class: 'ts-state' + (tool && entry.ready ? ' is-warning' : '') }, action));
    }
    const list = h('div', { class: 'ts-list ts-review-list', role: 'list', tabindex: 0, 'aria-label': '待处理清单' });
    const group = (label, items) => {
        if (!items.length) return;
        list.append(h('h4', null, label + ' · ' + items.length), ...items.map(row));
    };
    group('其他筛选结果或标签页', hidden);
    group('当前列表', entries.filter(entry => visible.has(entry)));
    const edit = h('button', { type: 'button', class: 'btn', onclick: back }, '返回编辑');
    dialog.replaceChildren(
        h('div', { class: 'ts-heading' }, h('div', { class: 'ts-heading-text' },
            h('h3', null, '确认配置清单'), h('small', { title: request.installRoot }, '安装目录 · ' + request.installRoot))),
        h('div', { class: 'ts-review-notice' }, h('b', null, summary),
            needsUv ? h('small', null, '部分软件依赖 uv，缺失时会一并安装。') : null),
        list,
        h('div', { class: 'ts-foot' },
            h('span', { class: 'ts-summary' }, hidden.length && hidden.length < entries.length
                ? h('button', { type: 'button', class: 'btn sm ghost', onclick: keepVisible }, '仅保留当前列表勾选') : null),
            h('button', { type: 'button', class: 'btn primary', onclick: confirm }, '确认执行'), edit));
    edit.focus();
}
