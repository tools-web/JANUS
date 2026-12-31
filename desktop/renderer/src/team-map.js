import { h, icon } from './dom.js';
import { badge, button } from './team-controls.js';
import { hasReceipt } from './team-board-model.js';
import { gap, line, neighbors, section, taskExplorer, verification } from './team-explorer.js';

// Connector coordinates are proportions of the grid tracks. No resize observer or layout reads.
function connectors(edges, incoming) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 100 100');
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('aria-hidden', 'true');
    edges.forEach((tone, i) => {
        const port = (i + 0.5) * 100 / edges.length;
        const [a, b] = incoming ? [port, 50] : [50, port];
        const path = document.createElementNS(ns, 'path');
        path.setAttribute('class', tone);
        path.setAttribute('d', `M0 ${a} C55 ${a} 45 ${b} 100 ${b}`);
        svg.append(path);
    });
    return svg;
}

export function mapPane(team, state, model, { locate, review }) {
    const { filters, byId, critical, delays, children, status, unlocks } = model;
    const groups = filters.filter(f => ['all', 'critical', 'attention'].includes(f.id)).map(f => [f.id, f.label, f.items]);
    state.id ??= team.tasks.find(t => t.status === 'review')?.id || team.readyTaskIds[0] || team.tasks[0].id;
    return taskExplorer(team, state, model, { kind: 'map', title: '任务导航',
        placeholder: '搜索任务、队员或文件', groups, render });

    function render(t, { follow, owner }) {
        const parents = t.blockedBy || [], next = children(t), delay = delays.get(t.id);
        const open = next.filter(d => unlocks(t, d)).length;
        const left = t.unmetDeps?.length || 0;
        const effect = t.status === 'review' ? '通过后解锁' : '完成后解锁';
        const lane = (incoming, items, title) => {
            const label = h('div', { class: 'tw-lane-title' });
            const column = h('div', { class: 'tw-lane', role: 'group', 'aria-label': title });
            const edge = h('div', { class: 'tw-wires' });
            neighbors(items, 3, (page, controls) => {
                const tones = [];
                const cards = page.map(item => {
                    const d = incoming ? byId.get(item) : item;
                    const ready = incoming ? d?.status === 'completed' : d && unlocks(t, d);
                    const fulfilled = !incoming && t.status === 'completed' && !d.unmetDeps?.length;
                    tones.push(ready || fulfilled ? 'ready' : 'waiting');
                    if (!d) return h('div', { class: 'tw-node' }, badge('缺少 ' + item, 'err'));
                    const other = !incoming && d.status === 'pending' && d.unmetDeps?.filter(id => id !== t.id);
                    return h('button', { type: 'button', class: 'tw-node', 'data-neighbor': d.id, 'data-focus': 'node-' + d.id,
                        title: d.title, onclick: () => follow(d.id) },
                        line(h('b', null, d.id), gap(), badge(...status(d))),
                        h('strong', null, d.title),
                        line(!incoming && ready ? [icon('check'), effect] : other?.length
                            ? [icon('clock'), '还等 ' + other.slice(0, 2).join('、') + (other.length > 2 ? '…' : '')]
                            : [icon('user'), owner(d)], gap(), icon('right')));
                });
                label.replaceChildren(line(h('strong', null, title), String(items.length), gap(), controls));
                column.replaceChildren(...cards);
                if (!items.length) column.append(h('span', { class: 'tw-end' }, incoming ? '无需前置任务' : '没有下游任务'));
                edge.replaceChildren(connectors(tones, incoming));
            });
            return h('div', { class: incoming ? 'tw-sources' : 'tw-targets' }, label, column, edge);
        };
        const files = t.files || [];
        const summary = t.resultSummary || t.description;
        return h('div', { class: 'tw-sheet tw-route', 'data-current': t.id },
            h('header', null,
                line(icon('branch'), h('strong', null, '协作图'), critical.has(t.id) && badge([icon('star'), '关键路径'], 'warn'), gap(),
                    team.active && button('定位任务', () => locate(t.id), 'ghost', 'layers'),
                    hasReceipt(t) && button(t.status === 'review' ? '交接复核' : '查看交接', () => review(t.id), 'primary', 'shield-check')),
                h('h2', null, t.title),
                line(h('b', null, t.id + ' · v' + t.version), '前置完成 ' + (parents.length - left) + ' / ' + parents.length,
                    '·', '下游 ' + next.length + ' 项', open > 0 && badge(`${effect} ${open} 项`, 'info')),
                delay && button(`等待 ${delay.owner} 释放 ${delay.file}`, () => follow(delay.owner), 'ghost tw-wait', 'clock')),
            h('div', { class: 'tw-canvas' },
                lane(true, parents, '前置任务'),
                h('div', { class: 'tw-lane-title' }, line(icon('branch'), h('strong', null, '当前任务'))),
                h('div', { class: 'tw-center' },
                    h('div', { class: 'tw-node' }, line(h('b', null, t.id), gap(), badge(...status(t))),
                        h('strong', null, t.title), line(icon('user'), owner(t)))),
                lane(false, next, '下游任务'),
                h('div', { class: 'tw-legend' }, h('span', null, '依赖已满足或将解锁'),
                    h('span', null, '仍需其他任务'), gap(), '点击相邻任务查看它的上下游')),
            verification(t),
            section('file', `目标文件 · ${files.length}`, line(files.length ? files.map(f => h('code', null, f)) : '未限定目标文件')),
            summary && section('message', t.resultSummary ? '交付说明' : '验收条件', h('p', null, summary)));
    }
}
