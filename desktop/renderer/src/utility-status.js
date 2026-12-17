import { clear, h, icon } from './dom.js';

const states = new Map([
    ['system', { title: '系统已有', ready: true }],
    ['ready', { title: '已缓存', ready: true }],
    ['bundled', { title: '随包可用', ready: true }],
    ['missing', { title: '可按需下载', action: '下载' }],
    ['damaged', { title: '校验异常', action: '修复' }],
    ['unsupported', { title: '暂不可用' }],
]);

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
        const meta = [text(tool.source), text(tool.version), sizeLabel(tool.size)].filter(Boolean).join(' · ');
        rows.push({ id, status, label: text(tool.label) || id, summary: text(tool.summary), meta, ...states.get(status) });
    }
    return rows;
}

export function mountUtilityStatus(el, { windows, check, prepare, save }) {
    const root = h('div', { class: 'utility-status' });
    el.append(root);
    if (!windows) {
        root.append(h('p', null, '按需下载小工具目前仅支持本机 Windows 会话。'));
        return () => {};
    }

    let disposed = false, busy = false, enabled, rows = [];
    const mode = h('span', { class: 'utility-mode', role: 'status' });
    const toggle = h('button', {
        class: 'toggle utility-toggle', type: 'button', role: 'switch',
        'aria-label': '缺少工具时自动下载', onclick: () => run('save'),
    });
    const refresh = h('button', { class: 'btn sm utility-refresh', type: 'button', onclick: () => run('refresh') });
    const summary = h('span', { class: 'utility-summary', role: 'status', 'aria-atomic': 'true' });
    const error = h('p', { class: 'utility-error', role: 'alert', hidden: true });
    const list = h('ul', { class: 'utility-list group', 'aria-label': '本机小工具' });
    root.append(
        h('div', { class: 'group utility-policy' },
            h('div', { class: 'utility-line' }, h('b', null, '缺少工具时自动下载'), mode, toggle),
            h('p', null, '在本机 Windows 上执行已获准的 PowerShell 或 Git Bash 命令时，按需准备缺少的工具。关闭后仍可使用已有工具和通过校验的缓存。')),
        h('div', { class: 'utility-line utility-heading' }, h('h2', null, '本机工具'), summary, refresh),
        error, list,
        h('div', { class: 'utility-note' }, icon('shield'),
            h('div', null,
                h('p', null, '刷新只检查本机。下载时会连接清单中的来源，文件通过 SHA-256 校验后保存在 JANUS 私有目录。仅在当前任务中加载，不修改系统 PATH。'),
                h('p', null, 'WSL、SSH 和脚本里的嵌套命令不会触发自动下载。'))));

    function controls(action = '') {
        mode.textContent = action === 'save' ? '保存中…' : enabled == null ? '待检测' : enabled ? '已开启' : '已关闭';
        toggle.classList.toggle('on', enabled === true);
        toggle.setAttribute('aria-checked', String(enabled === true));
        toggle.setAttribute('aria-disabled', String(busy || enabled == null));
        refresh.setAttribute('aria-disabled', String(busy));
        clear(refresh, action === 'refresh' ? h('span', { class: 'spinner' }) : icon('refresh'),
            action === 'refresh' ? '检查中…' : '刷新状态');
        for (const button of list.querySelectorAll('button')) button.setAttribute('aria-disabled', String(busy));
        list.setAttribute('aria-busy', String(busy));
    }

    function item(row) {
        const symbol = { rg: 'search', ripgrep: 'search', jq: 'code', yq: 'layers', dasel: 'branch', shfmt: 'terminal' }[row.id] ?? 'terminal';
        const button = row.action && h('button', {
            class: 'btn sm utility-prepare', type: 'button', 'aria-label': row.action + ' ' + row.label,
            onclick: () => run('prepare', row, button),
        }, icon(row.status === 'damaged' ? 'refresh' : 'download'), row.action);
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

    // Serialize check, download and toggle changes. A late reply from another
    // settings page must never replace the current list or steal keyboard focus.
    async function run(action, row, button) {
        if (disposed || busy || (action === 'save' && enabled == null) || (row && !rows.includes(row))) return;
        busy = true;
        error.hidden = true;
        controls(action);
        let message = '未能读取本机状态，请刷新重试。';
        try {
            if (action === 'save') {
                message = '设置未保存，请检查本机设置目录是否可写。';
                await save(!enabled);
                if (!disposed) enabled = !enabled;
                return;
            }
            if (action === 'prepare') {
                message = row.label + ' 未能准备好。请检查网络连接和可用磁盘空间后重试。';
                summary.textContent = '正在准备 ' + row.label + '…';
                clear(button, h('span', { class: 'spinner' }), '准备中…');
                await prepare(row.id);
                if (disposed) return;
                message = row.label + ' 的状态尚未确认，请刷新查看。';
            }
            summary.textContent = '正在检查本机…';
            const report = await check();
            if (disposed) return;
            const next = utilityRows(report);
            if (!next) throw new Error();
            const restoreFocus = button && document.activeElement === button;
            enabled = report.enabled;
            rows = next;
            const items = rows.map(item);
            clear(list, items);
            const index = row ? rows.findIndex(entry => entry.id === row.id) : -1;
            if (restoreFocus) (items[index] ?? refresh).focus({ preventScroll: true });
            summary.textContent = rows.length ? rows.filter(entry => entry.ready).length + ' / ' + rows.length + ' 可用' : '暂无工具';
            if (row && !rows[index]?.ready) throw new Error();
        } catch {
            if (disposed) return;
            error.textContent = message;
            error.hidden = false;
            if (action !== 'save') summary.textContent = rows.length ? '上次检测结果' : '未取得结果';
            if (button) {
                clear(button, icon('refresh'), '重试');
                button.setAttribute('aria-label', '重试' + row.action + ' ' + row.label);
            }
        } finally {
            busy = false;
            if (!disposed) controls();
        }
    }
    void run('refresh');
    return () => { disposed = true; };
}
