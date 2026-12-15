import { h, icon } from './dom.js';

const viewKey = 'janus.workflowLibrary.view';
const choices = [['approval', '含确认步骤'], ['withInput', '有启动输入'], ['branch', '有分支'], ['withoutCommand', '不含命令步骤']];

export function createLibraryControls({ root, search, source, modes, legacy, reset, count, update }) {
    const selected = new Set();
    const filters = h('div', { class: 'wlib-filters', id: 'wf-filters', hidden: true });
    const toggle = h('button', {
        type: 'button', class: 'btn wlib-toggle', 'aria-controls': 'wf-filters', 'aria-expanded': 'false',
        onclick: () => expand(filters.hidden),
    }, icon('sliders'), '筛选');
    function expand(show) {
        filters.hidden = !show;
        toggle.setAttribute('aria-expanded', String(show));
    }
    const chip = ([key, title]) => h('button', {
        class: 'wlib-chip', 'aria-pressed': 'false', type: 'button', 'data-filter': key,
        title: key === 'withoutCommand' ? '只检查模板里是否有命令步骤。实际工具调用取决于运行设置。' : title,
        onclick: () => {
            if (selected.has(key)) selected.delete(key);
            else selected.add(key);
            update();
        },
    }, key === 'pinned' ? icon('star') : null, title);
    const pinned = chip(['pinned', '仅收藏']);
    const options = choices.map(chip);
    const section = (label, ...children) => h('div', { class: 'wlib-field', role: 'group', 'aria-label': label },
        h('span', { class: 'wlib-label' }, label), h('div', { class: 'wlib-options' }, children));
    filters.replaceChildren(section('来源', source, legacy),
        section('分类', h('div', { class: 'wf-mode-pills', role: 'group', 'aria-label': '按 Work / Chat 筛选' }, modes)),
        section('步骤', ...options));
    filters.addEventListener('keydown', e => {
        if (e.key === 'Escape' && !e.defaultPrevented && !e.isComposing && e.keyCode !== 229) {
            e.stopPropagation();
            expand(false);
            toggle.focus();
        }
    });
    const views = [['cards', '卡片', 'cards'], ['list', '列表', 'list']].map(([id, label, glyph]) =>
        h('button', { class: 'wlib-view', type: 'button', title: label + '视图', 'aria-label': label + '视图',
            onclick: () => showView(id, true) }, icon(glyph)));
    function showView(id, save) {
        const list = id === 'list';
        root.setAttribute('data-view', list ? 'list' : 'cards');
        views[0].setAttribute('aria-pressed', String(!list));
        views[1].setAttribute('aria-pressed', String(list));
        if (save) try { localStorage.setItem(viewKey, list ? 'list' : 'cards'); } catch { /* window only */ }
    }
    let layout = 'cards';
    try { layout = localStorage.getItem(viewKey); } catch { /* unavailable */ }
    showView(layout, false);
    const active = h('span', { class: 'wlib-active' });
    const controls = h('div', { class: 'workflow-catalog' },
        h('div', { class: 'workflow-catalog-controls' },
            h('label', { class: 'workflow-catalog-field workflow-catalog-query' }, h('span', { class: 'sr-only' }, '搜索工作流'),
                h('span', { class: 'catalog-search-box' }, icon('search'), search)),
            toggle, h('div', { class: 'wlib-views', role: 'group', 'aria-label': '工作流显示方式' }, views)),
        filters, h('div', { class: 'wlib-meta' }, pinned, active, reset, count));
    let composing = false;
    search.addEventListener('compositionstart', () => { composing = true; });
    search.addEventListener('compositionend', () => { composing = false; update(); });
    search.addEventListener('blur', () => { composing = false; });
    search.addEventListener('input', e => { if (!composing && !e.isComposing) update(); });
    search.addEventListener('keydown', e => {
        if (composing || e.isComposing || e.keyCode === 229 || e.ctrlKey || e.altKey || e.metaKey) return;
        if (e.key === 'Escape' && (search.value || !filters.hidden)) {
            e.preventDefault();
            e.stopPropagation();
            if (search.value) { search.value = ''; update(); }
            else expand(false);
        } else if (e.key === 'ArrowDown') {
            e.preventDefault();
            root.querySelector('.wf-grid:not([hidden]) .wf-pin-btn')?.focus();
        }
    });
    function sync({ category, legacyShown }) {
        const labels = [];
        if (source.value !== 'all') labels.push(({ project: '项目', user: '个人', builtin: '内置' })[source.value]);
        if (category) labels.push(category);
        if (legacyShown) labels.push('含旧版');
        pinned.setAttribute('aria-pressed', String(selected.has('pinned')));
        options.forEach((button, i) => {
            const on = selected.has(choices[i][0]);
            if (on) labels.push(choices[i][1]);
            button.setAttribute('aria-pressed', String(on));
        });
        active.hidden = !labels.length;
        active.textContent = labels.join(' · ');
        active.setAttribute('title', active.textContent);
        toggle.replaceChildren(icon('sliders'), document.createTextNode(labels.length ? '筛选 ' + labels.length : '筛选'));
    }
    return { controls, selected, sync, clear() { selected.clear(); expand(false); } };
}
