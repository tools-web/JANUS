import { call } from './api.js';
import { clear, h, icon } from './dom.js';
import { openDialog, toast } from './ui.js';
import { safeText } from './skill-actions.js';

const button = (text, onclick, cls = 'btn ghost sm') => h('button', { type: 'button', class: cls, onclick }, text);
const examples = ['backnotprop/pstack/tree/main/skills', 'anthropics/skills/tree/main/skills/mcp-builder',
    'obra/superpowers/tree/main/skills/using-git-worktrees'];

function confirmInstall({ repository, commitSha, skills }) {
    return new Promise(resolve => {
        const cancel = button('取消', () => close(), 'btn ghost');
        let accepted = false;
        const list = h('ul', { tabIndex: 0, 'aria-label': '待安装技能' }, skills.map(s =>
            h('li', null, h('b', null, '/' + s.name), s.manualOnly ? '仅手动' : '允许模型调用',
                h('span', { class: s.overwrite ? 'sk-replace' : '' }, s.overwrite ? '覆盖本机版' : '新增'),
                h('small', null, safeText(s.dir) + ' · ' + s.files + ' 个文件'),
                s.description && h('small', null, safeText(s.description)),
                s.scriptPaths.length ? h('details', null, h('summary', null, '查看脚本和可执行文件 · ' + s.scriptPaths.length),
                    s.scriptPaths.map(file => h('code', null, safeText(file)))) : null)));
        const body = h('div', { class: 'sk-review sk-import-review' },
            h('b', null, safeText(repository)), h('code', null, commitSha), list,
            h('p', null, '将安装到个人技能库，所有项目可用。请先核对来源和文件。安装时不会执行脚本。'),
            h('div', { class: 'actions' }, cancel, button('确认安装', () => { accepted = true; close(); }, 'btn primary')));
        const title = '安装 ' + skills.length + ' 个技能？';
        const close = openDialog({ title, body, wide: true, containKeys: true, onClose: () => resolve(accepted) });
        body.closest('.dialog').setAttribute('aria-label', title);
        cancel.focus({ preventScroll: true });
    });
}

function picker({ entries, limit, repository, commitSha }, preview) {
    const selected = new Set(), inputs = new Map();
    const search = h('input', { type: 'search', placeholder: '按目录名筛选', 'aria-label': '筛选仓库技能' });
    const list = h('div', { class: 'sk-choices', role: 'group', 'aria-label': '仓库技能' });
    const count = h('span', { role: 'status' });
    const chosen = h('input', { type: 'checkbox', onchange: render });
    const reset = button('清空', () => { selected.clear(); chosen.checked = false; render(); });
    const next = button('预览安装', () => preview([...selected]), 'btn primary sm');
    const more = button('显示更多', () => { visible += 60; render(); });
    let visible = 60;
    function update() {
        const n = selected.size;
        const shown = [...inputs.keys()].filter(el => el.checked).length;
        count.textContent = `已选 ${n} / ${limit}` + (n > shown ? ` · 列表外 ${n - shown} 项` : '');
        for (const [input, entry] of inputs)
            input.disabled = !!entry.blocked || (!input.checked && n >= limit);
        reset.disabled = next.disabled = !n;
    }
    function render() {
        const q = search.value.trim().toLowerCase();
        const matches = entries.filter(e => (!chosen.checked || selected.has(e.dir)) && e.dir.toLowerCase().includes(q));
        inputs.clear();
        clear(list, matches.slice(0, visible).map(entry => {
            const { dir, blocked, files, scripts } = entry;
            const input = h('input', { type: 'checkbox', checked: selected.has(dir), 'aria-label': safeText(dir),
                onchange: () => {
                    if (input.checked) selected.add(dir);
                    else selected.delete(dir);
                    if (chosen.checked) render();
                    else update();
                } });
            inputs.set(input, entry);
            return h('label', { title: safeText(dir) }, input, h('b', { dir: 'auto' }, dir === '.' ? '仓库根目录' : safeText(dir)),
                h('small', { class: blocked ? 'sk-replace' : '' }, blocked || `${files} 个文件` + (scripts ? ` · ${scripts} 个脚本` : '')));
        }), matches.length ? null : h('span', { class: 'sk-empty' }, chosen.checked ? '当前筛选下没有已选技能' : '没有匹配的技能'));
        more.hidden = visible >= matches.length;
        update();
    }
    search.oninput = () => { visible = 60; render(); list.scrollTop = 0; };
    if (entries.length === 1 && !entries[0].blocked) selected.add(entries[0].dir);
    render();
    return h('div', { class: 'sk-pick' },
        h('div', { class: 'sk-meta' }, h('span', null, h('b', null, safeText(repository)), ' · ' + entries.length + ' 个技能'),
            h('code', { title: commitSha }, commitSha.slice(0, 12))),
        h('div', { class: 'sk-tools' }, h('label', { class: 'sk-search' }, icon('search'), search),
            h('label', null, chosen, '仅看已选'), reset),
        list, more, h('div', { class: 'sk-meta' }, count, next));
}

export function skillImportBox(refresh) {
    const url = h('input', { class: 'input mono', placeholder: 'owner/repo 或 GitHub 目录、SKILL.md 链接',
        'aria-label': 'GitHub 技能链接', oninput: reset });
    const cli = h('input', { type: 'checkbox', onchange: reset });
    const browse = button('浏览技能', () => run('正在读取目录…', async () => {
        clear(result);
        const catalog = await call('skills.browse', url.value.trim(), cli.checked);
        if (box.isConnected) clear(result, picker(catalog, dirs => preview(catalog.id, dirs)));
    }), 'btn primary');
    const status = h('div', { class: 'sk-hint', role: 'status' });
    const result = h('div');
    const box = h('div', { class: 'install-box sk-import' },
        h('div', { class: 'row' }, url, browse),
        h('div', { class: 'field-hint' }, '示例', examples.map((path, i) => button(i ? path.split('/').at(-1) : 'pstack',
            () => { url.value = 'https://github.com/' + path; reset(); url.focus(); })),
            h('label', { title: '通过已登录的 GitHub CLI 读取公开仓库目录。JANUS 不保存令牌。' }, cli, '使用本机 gh')),
        status, result);
    url.onkeydown = e => {
        if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229 && !e.repeat) { e.preventDefault(); browse.click(); }
    };
    function reset() {
        clear(result);
        status.textContent = '浏览时只读取目录。勾选并预览后，再确认安装。';
        browse.disabled = !url.value.trim();
    }
    async function run(message, task) {
        if (box.hasAttribute('aria-busy') || !box.isConnected) return;
        const prior = document.activeElement;
        for (const el of box.children) if (el !== status) el.inert = true;
        box.setAttribute('aria-busy', 'true');
        status.textContent = message;
        try { await task(); status.textContent = ''; }
        catch (error) { status.textContent = error.message; }
        finally {
            for (const el of box.children) el.inert = false;
            box.removeAttribute('aria-busy');
            if (box.contains(prior) && document.activeElement === document.body) prior.focus({ preventScroll: true });
        }
    }
    function preview(id, dirs) {
        return run('正在检查所选技能…', async () => {
            const review = await call('skills.preview', id, dirs);
            if (!box.isConnected || box.hidden || !await confirmInstall(review) || !box.isConnected || box.hidden) return;
            status.textContent = '正在安装…';
            const installed = await call('skills.install', review.id);
            toast(`已安装 ${installed.length} 个技能 · ${review.commitSha.slice(0, 12)}`);
            if (box.isConnected) {
                clear(result);
                await refresh();
            }
        });
    }
    reset();
    return box;
}
