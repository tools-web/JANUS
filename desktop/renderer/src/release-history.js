import { call } from './api.js';
import { h, debounce } from './dom.js';

export function parseReleases(text) {
    return String(text).replace(/\r/g, '').split(/^## (?=\d+\.\d+\.\d+\b)/m).slice(1).map(entry => {
        const [title, ...body] = entry.trim().split('\n');
        const detail = body.join('\n').trim().replace(/\*\*|`/g, '');
        return { title, detail, search: (title + '\n' + detail).toLowerCase() };
    });
}

function storageSummary() {
    const meter = h('progress', { hidden: true, 'aria-label': '项目目录容量占用' });
    const status = h('span', { class: 'field-hint', role: 'status' }, '包含运行时、依赖和本机资料');
    const button = h('button', { class: 'btn sm', type: 'button', onclick: async () => {
        button.disabled = true;
        status.textContent = '正在统计文件大小…';
        try {
            const r = await call('app.storage');
            meter.max = r.limit;
            meter.value = r.bytes;
            meter.hidden = false;
            const mb = n => (n / 1e6).toFixed(1);
            const left = r.ok ? '剩余 ' + mb(r.remaining) : '超出 ' + mb(-r.remaining);
            status.textContent = mb(r.bytes) + ' / ' + mb(r.limit) + ' MB · ' + left + ' MB';
            status.classList.toggle('is-over', !r.ok);
        } catch {
            meter.hidden = true;
            status.textContent = '无法统计目录大小，请检查读取权限后重试。';
        } finally { button.disabled = false; }
    } }, '检查目录体积');
    return h('div', { class: 'release-tools' }, button, meter, status);
}

// Read only on the About page. Only expanded entries get a body node.
// Historical Markdown is displayed as inert text, never as executable HTML.
export function releaseHistory() {
    const list = h('div', { class: 'release-list' });
    const count = h('span', { role: 'status', class: 'field-hint' }, '正在读取版本记录…');
    const search = h('input', { type: 'search', class: 'input', placeholder: '按版本或关键词搜索',
        'aria-label': '搜索更新日志', disabled: true });
    const more = h('button', { type: 'button', class: 'btn sm', hidden: true, onclick: next }, '显示更多');
    let releases = [], matches = [], shown = 0;
    function next() {
        for (const r of matches.slice(shown, shown + 8)) {
            const item = h('details', null, h('summary', null, r.title));
            const fill = () => {
                if (item.open && item.childElementCount === 1) item.append(h('div', null, r.detail));
            };
            item.addEventListener('toggle', fill);
            if (shown++ === 0) { item.open = true; fill(); }
            list.append(item);
        }
        more.hidden = shown >= matches.length;
        count.textContent = matches.length ? shown + ' / ' + matches.length + ' 个版本' : '没有匹配的版本';
    }
    function filter() {
        const q = search.value.trim().toLowerCase().replace(/^v(?=\d+\.\d+\.\d+$)/, '');
        matches = q ? releases.filter(r => r.search.includes(q)) : releases;
        if (/^\d+\.\d+\.\d+$/.test(q)) {
            const index = matches.findIndex(r => r.title.match(/^\d+\.\d+\.\d+/)?.[0] === q);
            if (index > 0) matches.unshift(...matches.splice(index, 1));
        }
        list.replaceChildren();
        shown = 0;
        next();
    }
    search.addEventListener('input', debounce(filter, 120));
    const root = h('section', { class: 'release-history', 'aria-label': '版本记录与目录空间' },
        storageSummary(), h('div', { class: 'release-tools' }, search, count), list, more);
    call('app.releaseNotes').then(text => {
        if (!root.isConnected) return;
        releases = parseReleases(text);
        search.disabled = false;
        filter();
    }).catch(() => { count.textContent = '无法读取更新日志，请检查安装目录。'; });
    return root;
}
