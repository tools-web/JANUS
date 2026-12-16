import { ago, h, icon } from './dom.js';

// Keep task identities in this renderer only. Do not change session pins or
// write task titles, search terms, projects or watched IDs to browser storage.
const watch = new Set();
const preference = 'janus.inbox.layout.v1';
let lastLayout;
export const isWatched = id => watch.has(id);
export const forgetWatch = id => watch.delete(id);
export function toggleWatch(id) {
    if (watch.has(id)) watch.delete(id);
    else watch.add(id);
}
export function preferBoard() {
    if (lastLayout === undefined) {
        try { lastLayout = localStorage.getItem(preference) === 'board'; }
        catch { lastLayout = false; }
    }
    return lastLayout;
}
export function saveLayout(board) {
    lastLayout = board;
    try { localStorage.setItem(preference, board ? 'board' : 'list'); }
    catch { return false; }
    return true;
}

const titles = { waiting: '待处理', running: '运行中', recover: '可恢复', finished: '近期结果' };
const emptyHints = { waiting: '暂无待处理任务', running: '暂无运行中的任务', recover: '暂无可恢复任务', finished: '暂无近期结果' };
function card(row, { open, change, projectTitle, actionFor }) {
    const watched = isWatched(row.id);
    const project = projectTitle(row.cwd);
    const action = actionFor(row);
    const step = row.step ? '第 ' + row.step + '/' + row.total + ' 步' : '';
    const note = row.detail.split(' · ').filter(s => s && s !== step).join(' · ');
    const subtitle = row.workflow && !row.title.startsWith(row.workflow) ? row.workflow : '';
    const title = [row.label, row.title, project, subtitle, row.detail, action].filter(Boolean).join(' · ');
    const jump = h('button', {
        type: 'button', class: 'ib-row ib-card-body', disabled: row.managed, title, 'aria-label': title,
        'data-bucket': row.bucket, 'data-id': row.id, 'data-type': row.type, 'data-key': row.id,
        onclick: () => void open(row),
    },
    h('span', { class: 'ib-card-state' }, icon(row.icon), row.label),
    h('b', { class: 'ib-card-title', dir: 'auto' }, row.title),
    h('span', { class: 'ib-card-project' }, icon(row.cwd.startsWith('ssh://') ? 'server' : 'folder'),
        h('span', { dir: 'auto' }, project), subtitle ? h('span', { dir: 'auto' }, subtitle) : null),
    note ? h('span', { class: 'ib-card-note' }, note) : null,
    // A branch can jump or repeat. This marks the current position, not a completion percentage.
    step ? h('span', { class: 'ib-card-position' }, step,
        h('span', { class: 'ib-track', 'aria-hidden': 'true' },
            h('i', { style: '--position:' + (row.total === 1 ? 100 : 100 * (row.step - 1) / (row.total - 1)) + '%' }))) : null,
    h('span', { class: 'ib-card-foot' }, row.updated ? h('time', null, ago(row.updated)) : h('span'),
        h('span', null, action, icon('right'))));
    const hint = (watched ? '取消关注' : '本窗口关注') + ' · ' + row.title;
    const star = h('button', { class: 'ib-watch', type: 'button', title: hint,
        'data-key': row.id, 'aria-label': hint, 'aria-pressed': String(watched),
        onclick: () => change(row.id) }, icon('star'));
    return h('div', { class: 'ib-card', 'data-watch': String(watched) }, jump, star);
}

export function boardNodes(columns, opts) {
    return columns.map(({ id, total, rows }) => {
        const name = titles[id];
        const remaining = total - rows.length;
        const more = remaining > 0 ? h('button', { class: 'ib-more', type: 'button',
            'aria-label': '显示更多' + name + '任务，剩余 ' + remaining + ' 项',
            'data-key': id, onclick: () => opts.more(id, rows.length) }, '再看更多 · 还有 ' + remaining + ' 项') : null;
        return h('section', { class: 'ib-lane', 'data-lane': id, 'aria-label': name + ' ' + total },
            h('div', { class: 'ib-lane-head' }, h('i'), h('strong', null, name), h('span', null, total)),
            h('div', { class: 'ib-deck' }, rows.length ? rows.map(row => card(row, opts)) :
                h('div', { class: 'ib-lane-empty' }, emptyHints[id]), more));
    });
}
