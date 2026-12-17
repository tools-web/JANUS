import { clear, h, icon } from './dom.js';

const states = new Map([
    ['system', { title: '系统已有', ready: true }],
    ['ready', { title: '已缓存', ready: true }],
    ['bundled', { title: '随包可用', ready: true }],
    ['missing', { title: '可按需下载', action: '下载' }],
    ['damaged', { title: '校验异常', action: '修复' }],
    ['unsupported', { title: '暂不可用' }],
]);
const filters = [
    ['all', '全部', () => true],
    ['missing', '待下载', row => row.status === 'missing'],
    ['damaged', '待修复', row => row.status === 'damaged'],
    ['ready', '可用', row => row.ready],
];

function sizeLabel(size) {
    if (!Number.isSafeInteger(size) || size <= 0) return '';
    if (size < 1024 * 1024) return Math.ceil(size / 1024) + ' KB';
    return Number((size / 1024 / 1024).toFixed(1)) + ' MB';
}

// Only describe the catalog returned by the main process. No paths, links or
// commands are accepted here. Unknown states never produce an install button.
export function utilityRows(report) {
    if (typeof report?.enabled !== 'boolean' || !Array.isArray(report.tools)) return null;
    const ids = new Set();
    const rows = [];
    const text = value => typeof value === 'string' ? value.trim() : '';
    for (const tool of report.tools) {
        const id = text(tool?.id);
        if (!/^[a-zA-Z0-9._-]+$/.test(id) || ids.has(id)) return null;
        ids.add(id);
        const status = states.has(tool.status) ? tool.status : 'unsupported';
        const bytes = tool.downloadSize ?? tool.size;
        const meta = [text(tool.source), text(tool.version), sizeLabel(bytes)].filter(Boolean).join(' · ');
        rows.push({ id, status, label: text(tool.label) || id, summary: text(tool.summary), meta,
            bytes: sizeLabel(bytes) ? bytes : 0, ...states.get(status) });
    }
    return rows;
}

function actionLabel(rows) {
    const verbs = new Set(rows.map(row => row.action));
    const size = rows.every(row => row.bytes) && sizeLabel(rows.reduce((sum, row) => sum + row.bytes, 0));
    return (verbs.size > 1 ? '下载并修复' : rows[0].action) + ' ' + rows.length + ' 项' + (size ? ' · ' + size : '');
}

export function mountUtilityStatus(el, { windows, check, prepare, save }) {
    const root = h('div', { class: 'utility-status' });
    el.append(root);
    if (!windows) {
        root.append(h('p', null, '按需下载小工具目前仅支持本机 Windows 会话。'));
        return () => {};
    }

    let disposed = false, busy = false, enabled, stale = false;
    let rows = [], selected = filters[0], pending = [], stopped = false;
    const buttons = new Map();
    const mode = h('span', { class: 'utility-mode', role: 'status' });
    const toggle = h('button', {
        class: 'toggle utility-toggle', type: 'button', role: 'switch',
        'aria-label': '缺少工具时自动下载', onclick: () => run('save'),
    });
    const refresh = h('button', { class: 'btn sm utility-refresh', type: 'button', onclick: () => run('refresh') });
    const summary = h('span', { class: 'utility-summary', role: 'status', 'aria-atomic': 'true' });
    const error = h('p', { class: 'utility-error', role: 'alert', hidden: true });
    const search = h('input', {
        type: 'search', class: 'input utility-search', autocomplete: 'off', spellcheck: 'false',
        placeholder: '搜索名称、用途或来源', 'aria-label': '搜索本机工具', oninput: () => { if (!busy) render(); },
    });
    const tabs = filters.map(filter => h('button', {
        type: 'button', class: 'utility-filter', 'data-filter': filter[0],
        onclick: () => { if (!busy) { selected = filter; render(); } },
    }));
    const toolbar = h('div', { class: 'utility-toolbar', hidden: true },
        h('label', { class: 'utility-query' }, icon('search'), search),
        h('div', { class: 'seg utility-filters', role: 'group', 'aria-label': '按状态筛选' }, tabs));
    const batch = h('button', {
        class: 'btn sm accent utility-batch', type: 'button', hidden: true,
        title: '只准备当前列表中待下载或待修复的工具', onclick: () => run('prepare', pending, batch),
    });
    const stop = h('button', {
        class: 'btn sm utility-stop', type: 'button', hidden: true,
        onclick: () => {
            if (!busy || stop.hidden || stopped) return;
            stopped = true;
            stop.setAttribute('aria-disabled', 'true');
            stop.textContent = '当前项完成后停止';
        },
    }, icon('stop'), '停止后续');
    const notice = h('span', { class: 'utility-notice', role: 'status', 'aria-atomic': 'true' });
    const progress = h('progress', { class: 'utility-progress', 'aria-label': '工具准备进度' });
    const activity = h('div', { class: 'utility-activity', hidden: true },
        h('div', { class: 'utility-line' }, notice, stop), progress);
    const list = h('ul', { class: 'utility-list group', 'aria-label': '本机小工具' });
    const empty = h('div', { class: 'utility-empty', hidden: true },
        h('p', null, '没有符合条件的工具'),
        h('button', { type: 'button', class: 'btn sm utility-reset', onclick: () => {
            if (busy) return;
            search.value = '';
            selected = filters[0];
            render();
            search.focus();
        } }, '清除筛选'));
    root.append(
        h('div', { class: 'group utility-policy' },
            h('div', { class: 'utility-line' }, h('b', null, '缺少工具时自动下载'), mode, toggle),
            h('p', null, '执行已获准的本机 PowerShell 或 Git Bash 命令时，按需下载缺少的工具。关闭后仍可手动下载或使用已校验的缓存。')),
        h('div', { class: 'utility-line utility-heading' }, h('h2', null, '本机工具'), summary, refresh, batch),
        toolbar, activity, error, list, empty,
        h('div', { class: 'utility-note' }, icon('shield'),
            h('div', null,
                h('p', null, '刷新只检查本机。文件从清单中的来源下载，通过 SHA-256 校验后保存在 JANUS 私有目录，不修改系统 PATH。'),
                h('p', null, 'WSL、SSH 和脚本里的嵌套命令不会触发自动下载。'))));

    function controls(action = '') {
        mode.textContent = action === 'save' ? '保存中…' : enabled == null ? '待检测' : enabled ? '已开启' : '已关闭';
        toggle.classList.toggle('on', enabled === true);
        toggle.setAttribute('aria-checked', String(enabled === true));
        toggle.setAttribute('aria-disabled', String(busy || enabled == null));
        refresh.setAttribute('aria-disabled', String(busy));
        clear(refresh, action === 'refresh' ? h('span', { class: 'spinner' }) : icon('refresh'),
            action === 'refresh' ? '检查中…' : '刷新状态');
        search.disabled = busy;
        for (const tab of tabs) tab.disabled = busy;
        for (const button of [batch, ...list.querySelectorAll('button')])
            button.setAttribute('aria-disabled', String(busy || stale));
        list.setAttribute('aria-busy', String(busy));
    }

    function item(row) {
        const symbol = {
            rg: 'search', ripgrep: 'search', jq: 'code', yq: 'layers', dasel: 'branch',
            fd: 'folder', bat: 'file', mlr: 'list', scc: 'chart', dust: 'layers', typos: 'book', sd: 'edit', duf: 'server',
        }[row.id] ?? 'terminal';
        const button = row.action && h('button', {
            class: 'btn sm utility-prepare', type: 'button', 'aria-label': row.action + ' ' + row.label,
            'aria-disabled': String(stale), onclick: () => run('prepare', [row], button),
        }, icon(row.status === 'damaged' ? 'refresh' : 'download'), row.action);
        if (button) buttons.set(row, button);
        return h('li', { class: 'utility-item', 'data-tool': row.id, 'data-state': row.status, tabindex: '-1' },
            h('span', { class: 'utility-symbol' }, icon(symbol)),
            h('div', { class: 'utility-description' },
                h('div', { class: 'utility-name' }, h('b', null, row.label),
                    h('span', { class: 'utility-badge' },
                        row.ready ? icon('check') : row.status === 'damaged' ? icon('alert') : null, row.title)),
                row.summary && h('p', null, row.summary),
                row.meta && h('span', { class: 'utility-meta' }, row.meta)),
            button);
    }

    function render(focusId) {
        const words = (search.value || '').toLowerCase().trim().split(/\s+/);
        const matches = rows.filter(row => {
            const text = [row.id, row.label, row.summary, row.meta].join(' ').toLowerCase();
            return words.every(word => text.includes(word));
        });
        filters.forEach((filter, i) => {
            tabs[i].classList.toggle('on', filter === selected);
            tabs[i].setAttribute('aria-pressed', String(filter === selected));
            clear(tabs[i], filter[1], h('span', null, matches.filter(filter[2]).length));
        });
        toolbar.hidden = !rows.length;
        const visible = matches.filter(selected[2]);
        pending = visible.filter(row => row.action);
        batch.hidden = pending.length < 2;
        if (!batch.hidden) clear(batch, icon('download'), actionLabel(pending));
        empty.hidden = !rows.length || visible.length > 0;
        buttons.clear();
        const items = visible.map(item);
        clear(list, items);
        if (focusId) (items[visible.findIndex(row => row.id === focusId)] ?? refresh).focus({ preventScroll: true });
    }

    function showStep(row, label, symbol) {
        const button = buttons.get(row);
        if (!button) return;
        button.setAttribute('aria-label', label + ' ' + row.label);
        button.classList.toggle('running', !symbol);
        clear(button, symbol ? icon(symbol) : h('span', { class: 'spinner' }), label);
    }

    function showError(text) {
        error.textContent = text;
        error.hidden = false;
    }

    // Snapshot the visible tools on click and keep the single-file IPC contract.
    // A stop or page change never starts another download. Recheck the catalog
    // at the end so a completed request alone cannot imply a verified tool.
    async function run(action, queue = [], button) {
        if (disposed || busy || (action === 'save' && enabled == null)) return;
        if (action === 'prepare' && (stale || !queue.length || queue.some(row => !pending.includes(row)) ||
            (button === batch ? batch.hidden : buttons.get(queue[0]) !== button))) return;
        busy = true;
        stopped = false;
        if (!stale || action === 'refresh') error.hidden = true;
        activity.hidden = true;
        controls(action);
        let attempts = 0;
        let rejected = false;
        try {
            if (action === 'save') {
                await save(!enabled);
                if (!disposed) enabled = !enabled;
                return;
            }
            if (queue.length) {
                activity.hidden = false;
                progress.hidden = queue.length === 1;
                progress.max = queue.length;
                progress.value = 0;
                stop.setAttribute('aria-disabled', 'false');
                clear(stop, icon('stop'), '停止后续');
                for (const row of queue) showStep(row, '排队中', 'clock');
                for (const row of queue) {
                    stop.hidden = attempts + 1 === queue.length;
                    const step = queue.length === 1 ? '' : (attempts + 1) + ' / ' + queue.length + ' · ';
                    notice.textContent = step + '正在' + row.action + ' ' + row.label + '…';
                    showStep(row, '准备中…');
                    try {
                        await prepare(row.id);
                        if (!disposed) showStep(row, '待核对', 'clock');
                    } catch {
                        rejected = true;
                        if (!disposed) showStep(row, '失败', 'alert');
                    }
                    if (disposed) return;
                    progress.value = ++attempts;
                    if (stopped) break;
                }
                if (document.activeElement === stop) refresh.focus({ preventScroll: true });
                stop.hidden = true;
                notice.textContent = '正在核对本机状态…';
            }
            summary.textContent = '正在检查本机…';
            const report = await check();
            if (disposed) return;
            const next = utilityRows(report);
            if (!next) throw new Error();
            enabled = report.enabled;
            stale = false;
            rows = next;
            const focused = button && document.activeElement === button;
            render(focused && button !== batch ? queue[0].id : undefined);
            if (focused && batch.hidden && button === batch) refresh.focus({ preventScroll: true });
            summary.textContent = rows.length ? rows.filter(entry => entry.ready).length + ' / ' + rows.length + ' 可用' : '暂无工具';
            if (attempts) {
                progress.hidden = true;
                const failed = queue.slice(0, attempts).filter(row => !rows.some(entry => entry.id === row.id && entry.ready));
                const ok = attempts - failed.length;
                const remaining = queue.length - attempts;
                notice.textContent = (stopped ? '已停止 · ' : '') + ok + ' 项已就绪' +
                    (failed.length ? ' · ' + failed.length + ' 项未就绪' : '') + (remaining ? ' · ' + remaining + ' 项未开始' : '');
                if (failed.length) {
                    const names = failed.map(row => row.label).join('、');
                    for (const row of pending) {
                        if (failed.some(entry => entry.id === row.id)) showStep(row, '重试', 'refresh');
                    }
                    showError(names + (rejected ? ' 未能准备好。请检查网络和磁盘空间后重试。' : ' 的状态尚未确认，请刷新查看。'));
                }
            }
        } catch {
            if (disposed) return;
            if (action === 'save') showError('设置未保存，请检查本机设置目录是否可写。');
            else {
                stale = true;
                activity.hidden = true;
                summary.textContent = rows.length ? '上次检测结果' : '未取得结果';
                showError(attempts ? '本机工具的状态尚未确认，请刷新后再试。' : '未能读取本机状态，请刷新重试。');
                render();
            }
        } finally {
            busy = false;
            if (!disposed) controls();
        }
    }
    void run('refresh');
    return () => { disposed = true; };
}
