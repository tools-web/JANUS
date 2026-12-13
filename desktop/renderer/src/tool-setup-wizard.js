import { call } from './api.js';
import { clear, dismiss, h, icon } from './dom.js';
import { errorToast, toast } from './ui.js';
import { createSelection, installRequest, setupCatalog, visibleEntries, isSelected, selectEntry, reconcileSelection } from './tool-setup-model.js';
import { runSetupQueue } from './tool-setup-progress.js';
import { showSetupReview } from './tool-setup-review.js';

const domains = [
    ['all', '全部模块'], ['coding', '编程开发'], ['security', '攻防安全'],
    ['forensics', '电子取证'], ['ir', '应急响应'], ['daily', '日常'],
];
const newTab = () => ({ query: '', filter: 'all', top: 0 });
const option = ([value, label]) => h('option', { value }, label);
const button = (label, onclick, glyph, props) => h('button',
    { type: 'button', class: 'btn sm', onclick, ...props }, glyph ? icon(glyph) : null, label);

export async function openToolSetupWizard({ domain = 'all', onComplete } = {}) {
    if (document.querySelector('.tool-setup:not(.leaving)')) return;
    if (!domains.some(([id]) => id === domain)) domain = 'all';
    const opener = document.activeElement;
    const dialog = h('div', { class: 'dialog ts-dialog', role: 'dialog', tabindex: -1,
        'aria-modal': 'true', 'aria-label': '工具与环境' });
    const overlay = h('div', { class: 'overlay tool-setup' }, dialog);
    document.body.append(overlay);
    let stage = 'loading', dirty = false, choosing = false;
    let plan, selected, catalog, root, page = 'tools', views;
    let list, counter, summary, start, tabs, search, count, visible, nodes;

    function close() {
        if (stage === 'installing' || stage === 'closed' || choosing) return;
        stage = 'closed';
        document.removeEventListener('keydown', keydown, true);
        dismiss(overlay);
        if (opener?.isConnected) opener.focus();
        if (dirty) onComplete?.();
    }
    // Keep application shortcuts from acting on the session behind the dialog.
    dialog.addEventListener('keydown', event => event.stopPropagation());
    function keydown(event) {
        if (event.isComposing || event.keyCode === 229) return;
        if (stage === 'setup' && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
            event.preventDefault();
            event.stopPropagation();
            search.focus();
            search.select();
            return;
        }
        if (event.key === 'Escape') {
            event.stopPropagation();
            event.preventDefault();
            if (event.repeat) return;
            if (stage === 'review') backToSetup();
            else if (stage === 'setup' && search.value) {
                search.value = '';
                search.dispatchEvent(new Event('input'));
                search.focus();
            } else close();
            return;
        }
        if (event.key === 'Tab') {
            const focusable = [...dialog.querySelectorAll('button, input, select, [tabindex="0"]')]
                .filter(el => !el.disabled && el.getClientRects().length);
            const index = focusable.indexOf(document.activeElement);
            if (index < 0 || (event.shiftKey ? index === 0 : index === focusable.length - 1)) {
                event.preventDefault();
                (event.shiftKey ? focusable.at(-1) : focusable[0])?.focus();
            }
        }
    }
    document.addEventListener('keydown', keydown, true);
    overlay.addEventListener('click', event => { if (event.target === overlay) close(); });

    async function load(next, refresh = false, reset = false) {
        if (stage === 'closed' || choosing) return;
        if (stage === 'setup') views[page].top = list.scrollTop;
        stage = 'loading';
        dialog.replaceChildren(h('div', { class: 'ts-empty', role: 'status' }, '正在识别已有工具…'));
        dialog.focus();
        try {
            const data = await call('tools.installPlan', next, refresh);
            if (stage === 'closed') return;
            const entries = setupCatalog(data);
            const changed = plan?.domain !== data.domain;
            if (changed || reset) {
                selected = createSelection(data, reset ? 'none' : 'missing');
                page = 'tools';
                views = { tools: newTab(), extras: newTab() };
            } else {
                selected = reconcileSelection(data, catalog, entries, selected);
            }
            catalog = entries;
            plan = data;
            root ??= data.defaultRoot;
            if (refresh) dirty = true;
        } catch (error) {
            if (stage === 'closed') return;
            stage = 'error';
            const retry = button('重试', () => void load(next, refresh, reset), 'refresh');
            dialog.replaceChildren(h('div', { class: 'ts-empty', role: 'alert' },
                h('h3', null, '无法读取工具列表'), h('p', null, error?.message || String(error)),
                retry, button('关闭', close, null, { class: 'btn sm ghost' })));
            retry.focus();
            return;
        }
        stage = 'setup';
        render();
    }

    function actions(item, linked) {
        const choose = button(item.found && !linked ? '更改路径' : '添加已有', async () => {
            if (choosing || !choose.isConnected) return;
            choosing = true;
            choose.disabled = true;
            try {
                const result = await call('tools.chooseExisting', item.id);
                if (!result) return;
                dirty = true;
                Object.assign(item, result, { stale: false });
                selected.tools.delete(item.id);
                if (linked) linked();
                else {
                    const top = list.scrollTop;
                    catalog = setupCatalog(plan);
                    nodes.clear();
                    paintList();
                    list.scrollTop = top;
                    const row = nodes.get(catalog.find(entry => entry.item === item));
                    (row?.querySelector('button') || search).focus({ preventScroll: true });
                }
                toast('已添加 ' + item.label);
            } catch (error) {
                errorToast(error);
            } finally {
                choosing = false;
                choose.disabled = false;
                if (choose.isConnected) choose.focus({ preventScroll: true });
            }
        }, null, { title: '选择已有的 ' + (item.cmd || item.label) + ' 程序',
            'aria-label': (item.found && !linked ? '更改路径 ' : '添加已有 ') + item.label });
        return h('div', { class: 'ts-actions' }, choose,
            item.downloadUrl ? button('官网', () => void call('shell.external', item.downloadUrl).catch(errorToast),
                'external', { class: 'btn sm ghost', title: item.downloadLabel || '访问官方网站' }) : null);
    }

    function updateSummary() {
        const { tools, builtin, external, skills } = selected;
        const n = tools.size + builtin.size + external.size + Number(skills);
        const ready = plan.items.filter(t => t.found).length;
        const reinstall = plan.items.filter(t => t.found && tools.has(t.id)).length;
        const hidden = n - visible.filter(entry => isSelected(entry, selected)).length;
        count.textContent = visible.length + ' 项';
        counter.textContent = ready + ' / ' + plan.items.length + ' 已识别';
        tabs.children[0].textContent = '软件工具 ' + tools.size;
        tabs.children[1].textContent = 'MCP 与技能 ' + (n - tools.size);
        summary.textContent = n ? [
            '已选 ' + n + ' 项', hidden && '其中 ' + hidden + ' 项不在当前列表',
            reinstall && '含 ' + reinstall + ' 项重装',
        ].filter(Boolean).join(' · ') : '可直接添加已有程序，或勾选要配置的项目';
        start.disabled = !n;
        start.textContent = n ? '查看清单（' + n + '）' : '查看清单';
    }

    function catalogRow(entry) {
        const { item, selectable, title, detail, status, ready } = entry;
        const tool = entry.kind === 'tools';
        const onChange = event => {
            selectEntry(entry, selected, event.target.checked);
            if (views[page].filter === 'selected') {
                const index = visible.indexOf(entry);
                paintList();
                const next = nodes.get(visible[index] || visible.at(-1));
                (next?.querySelector('input') || search).focus();
            } else updateSummary();
        };
        const action = tool ? ready ? '重装 ' : '安装 ' : '配置 ';
        return h(tool ? 'div' : 'label', { class: tool ? 'ts-row' : 'ts-row ts-extra', role: 'listitem',
            'data-tool': tool ? item.id : undefined },
            selectable ? h('input', { type: 'checkbox', 'aria-label': action + title, onchange: onChange })
                : h('span', { class: 'ts-manual', title: tool ? '可添加本地程序或前往官网' : '已配置的外置 MCP 请在设置中管理' }, icon(tool ? 'folder' : 'check')),
            h('div', { class: 'ts-info' }, h('b', null, title),
                h('small', { class: item.path ? 'ts-path' : '', title: detail }, detail)),
            h('span', { class: 'ts-state' + (ready ? ' is-ready' : item.path || item.stale ? ' is-warning' : '') }, status),
            tool ? actions(item) : null);
    }

    function paintList() {
        visible = visibleEntries(catalog, page, views[page], selected);
        const rows = visible.map(entry => {
            if (!nodes.has(entry)) nodes.set(entry, catalogRow(entry));
            const row = nodes.get(entry);
            if (entry.selectable) row.querySelector('input').checked = isSelected(entry, selected);
            return row;
        });
        const filtered = views[page].query || views[page].filter !== 'all';
        list.replaceChildren(...(rows.length ? rows : [h('div', { class: 'ts-empty' },
            h('p', null, filtered ? '没有符合条件的项目' : '此模块没有可配置的项目'),
            filtered ? button('清除筛选', () => { views[page] = newTab(); render(); search.focus(); }) : null)]));
        updateSummary();
    }

    function backToSetup() {
        stage = 'setup';
        render();
        (start.disabled ? search : start).focus();
    }

    function review() {
        if (stage !== 'setup' || choosing) return;
        const request = installRequest(plan, selected, root);
        if (!request.installRoot) {
            dialog.querySelector('.ts-location input').focus();
            return toast('请先选择安装目录');
        }
        const entries = catalog.filter(entry => isSelected(entry, selected));
        if (!entries.length) return;
        const shown = new Set(visible);
        stage = 'review';
        views[page].top = list.scrollTop;
        showSetupReview({
            dialog, request, entries, visible: shown, back: backToSetup,
            keepVisible() {
                for (const entry of entries) if (!shown.has(entry)) selectEntry(entry, selected, false);
                backToSetup();
            },
            confirm: () => install(request),
        });
    }

    function install(request) {
        if (stage !== 'review' || choosing) return;
        stage = 'installing';
        void runSetupQueue({
            dialog, plan, request, actions, close,
            complete() { dirty = true; stage = 'done'; },
            back: () => void load(plan.domain, true, true),
        }).catch(error => {
            errorToast(error);
            void load(plan.domain, true, true);
        });
    }

    function render() {
        const scope = h('select', { 'aria-label': '选择模块', onchange: event => void load(event.target.value) },
            ...domains.map(option));
        scope.value = plan.domain;
        counter = h('span', { class: 'ts-count' });
        const heading = h('div', { class: 'ts-heading' },
            h('h3', null, '工具与环境'), scope, counter,
            button('重新识别', () => void load(plan.domain, true), 'refresh', { class: 'btn sm ghost' }),
            button('', close, 'x', { class: 'icon-btn sm', 'aria-label': '关闭' }));

        const tab = id => button('', () => {
            if (id === page || choosing) return;
            views[page].top = list.scrollTop;
            page = id;
            render();
            tabs.querySelector('[aria-pressed="true"]').focus();
        }, null, { class: 'ts-tab', 'aria-pressed': String(page === id) });
        tabs = h('div', { class: 'ts-tabs', role: 'group', 'aria-label': '配置类型' }, tab('tools'), tab('extras'));
        const view = views[page];
        const presets = h('select', { 'aria-label': '批量选择', onchange: event => {
            const value = event.target.value;
            if (!value) return;
            if (['visible', 'uncheck', 'only'].includes(value)) {
                if (value === 'only') {
                    const shown = new Set(visible);
                    for (const entry of catalog) if (!shown.has(entry)) selectEntry(entry, selected, false);
                } else {
                    for (const entry of visible) {
                        if (value === 'uncheck' || !entry.ready) selectEntry(entry, selected, value === 'visible');
                    }
                }
            } else selected = createSelection(plan, value);
            event.target.value = '';
            paintList();
        } }, option(['', '批量选择']),
            h('optgroup', { label: '当前筛选结果' },
                ...[['visible', '勾选可见待配置项'], ['uncheck', '取消可见勾选'], ['only', '只保留可见勾选']].map(option)),
            h('optgroup', { label: '整个模块，含其他标签页' },
                ...[['core', '只选缺失推荐工具'], ['missing', '全选模块缺失项'],
                    ['all', '全选模块（含重装）'], ['none', '清空全部勾选']].map(option)));
        const applySearch = () => {
            if (view.query === search.value) return;
            view.query = search.value;
            paintList();
            list.scrollTop = 0;
        };
        search = h('input', { type: 'search', value: view.query,
            placeholder: page === 'tools' ? '名称、命令或路径  ·  Ctrl+F' : '搜索服务或技能  ·  Ctrl+F',
            'aria-label': page === 'tools' ? '搜索工具' : '搜索服务或技能',
            oninput: event => { if (!event.isComposing) applySearch(); }, oncompositionend: applySearch,
            onkeydown: event => {
                if (event.isComposing || event.keyCode === 229 || event.key !== 'ArrowDown') return;
                event.preventDefault();
                (list.querySelector('input,button') || list).focus();
            } });
        const state = h('select', { 'aria-label': '筛选配置状态', onchange: event => {
            view.filter = event.target.value;
            paintList();
            list.scrollTop = 0;
        } }, ...[['all', '全部状态'], ['missing', '待配置'], ['ready', page === 'tools' ? '已识别' : '已配置'],
            ...(page === 'tools' ? [['configured', '配置路径'], ['manual', '需手动添加']] : []),
            ['selected', '已勾选']].map(option));
        state.value = view.filter;
        count = h('small', { class: 'ts-result-count', role: 'status' });
        nodes = new Map();
        list = h('div', { class: 'ts-list', tabindex: 0, role: 'list', 'aria-label': page === 'tools' ? '软件工具' : '服务与技能' });

        const folder = h('input', { value: root, class: 'ts-path', 'aria-label': '安装目录',
            oninput: event => { root = event.target.value; drive.value = ''; } });
        const drive = h('select', { 'aria-label': '选择安装盘符', onchange: () => {
            if (!drive.value) return;
            const sep = drive.value.includes(':') ? '\\' : '/';
            root = drive.value.replace(/[\\/]+$/, '') + sep + 'SoloTools';
            folder.value = root;
        } }, option(['', '盘符']), ...plan.drives.map(d => option([d.root, (d.letter === '~' ? '用户目录' : d.letter + ' 盘')
            + (d.freeGb ? ' · ' + d.freeGb + ' GB 可用' : '') + (d.recommended ? ' · 推荐' : '')])));
        summary = h('span', { class: 'ts-summary', role: 'status' });
        start = button('', review, null, { class: 'btn primary' });
        clear(dialog, heading,
            h('div', { class: 'ts-nav' }, tabs, presets),
            h('div', { class: 'ts-filter' }, h('label', null, icon('search'), search), count, state),
            list,
            h('div', { class: 'ts-location', title: 'WinGet 工具可能安装在系统管理的目录' },
                h('span', null, '安装到'), drive, folder,
                button('浏览', async () => {
                    if (choosing) return;
                    choosing = true;
                    try {
                        const dir = await call('forensics.pickDir', '选择工具安装目录');
                        if (dir && folder.isConnected) { folder.value = root = dir; drive.value = ''; }
                    } catch (error) { errorToast(error); }
                    finally { choosing = false; }
                }, 'folder')),
            h('div', { class: 'ts-foot' }, summary, button('关闭', close, null, { class: 'btn ghost' }), start));
        paintList();
        list.scrollTop = view.top;
        dialog.focus();
    }
    await load(domain);
}
