import { call } from './api.js';
import { clear, dismiss, h, icon } from './dom.js';
import { errorToast, toast } from './ui.js';
import { createSelection, installRequest, matchesTool } from './tool-setup-model.js';
import { runSetupQueue } from './tool-setup-progress.js';

const domains = [
    ['all', '全部模块'], ['coding', '编程开发'], ['security', '攻防安全'],
    ['forensics', '电子取证'], ['ir', '应急响应'], ['daily', '日常'],
];
const sources = { config: '已配置', path: 'PATH', env: '环境变量', auto: '自动识别' };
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
    let plan, selected, root = '', page = 'tools', query = '', filter = 'all';
    let list, counter, summary, start, tabs;

    function close() {
        if (stage === 'installing' || stage === 'closed' || choosing) return;
        stage = 'closed';
        document.removeEventListener('keydown', keydown, true);
        dismiss(overlay);
        if (opener?.isConnected) opener.focus();
        if (dirty) onComplete?.();
    }
    function keydown(event) {
        if (event.key === 'Escape') {
            event.stopPropagation();
            event.preventDefault();
            close();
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
        stage = 'loading';
        dialog.replaceChildren(h('div', { class: 'ts-empty', role: 'status' }, '正在识别已有工具…'));
        dialog.focus();
        try {
            const data = await call('tools.installPlan', next, refresh);
            if (stage === 'closed') return;
            const changed = plan?.domain !== data.domain;
            if (changed || reset) {
                selected = createSelection(data, reset ? 'none' : 'missing');
                page = 'tools';
                query = '';
                filter = 'all';
            } else {
                // Keep opt-outs on rescan, and never turn a missing selection into a reinstall.
                const ready = new Set(plan.items.filter(t => t.found).map(t => t.id));
                for (const item of data.items)
                    if (item.found && !ready.has(item.id)) selected.tools.delete(item.id);
            }
            plan = data;
            root ||= data.defaultRoot;
            if (refresh) dirty = true;
        } catch (error) {
            if (stage === 'closed') return;
            errorToast(error);
            if (!plan) { close(); return; }
        }
        stage = 'setup';
        render();
    }

    function actions(item, linked) {
        const choose = button(item.found && !linked ? '更改路径' : '添加已有', async () => {
            if (choosing) return;
            choosing = true;
            choose.disabled = true;
            try {
                const result = await call('tools.chooseExisting', item.id);
                if (!result) return;
                dirty = true;
                Object.assign(item, result);
                selected.tools.delete(item.id);
                if (linked) linked();
                else {
                    const top = list.scrollTop;
                    paintList();
                    list.scrollTop = top;
                    (list.querySelector('[data-tool="' + item.id + '"] button') || list).focus({ preventScroll: true });
                }
                toast('已添加 ' + item.label);
            } catch (error) {
                errorToast(error);
            } finally {
                choosing = false;
                choose.disabled = false;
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
        counter.textContent = ready + ' / ' + plan.items.length + ' 已识别';
        tabs.children[0].textContent = '软件工具 ' + tools.size;
        tabs.children[1].textContent = 'MCP 与技能 ' + (n - tools.size);
        summary.textContent = [
            tools.size + ' 个工具', (builtin.size + external.size) + ' 个 MCP', skills ? '模块技能' : '',
            reinstall ? '含 ' + reinstall + ' 项重装' : '',
        ].filter(Boolean).join(' · ');
        start.disabled = !n;
        start.textContent = n ? '开始安装（' + n + '）' : '请选择项目';
    }

    function checkbox(name, checked, change) {
        return h('input', { type: 'checkbox', checked, 'aria-label': name,
            onchange: event => {
                change(event.target.checked);
                if (page === 'tools' && filter === 'selected') paintList();
                else updateSummary();
            } });
    }
    function toolRow(item) {
        const id = item.id;
        const status = item.found ? (sources[item.source] || '已就绪')
            : !item.autoInstallable ? '需手动添加' : item.tier === 'core' ? '推荐' : '未识别';
        const path = item.found ? item.path : item.path ? '路径失效 · ' + item.path : '';
        const detail = path || [item.strategy === 'winget' ? 'WinGet' : '', item.sizeHint, item.hint || item.installHint].filter(Boolean).join(' · ');
        return h('div', { class: 'ts-row', role: 'listitem', 'data-tool': id },
            item.autoInstallable ? checkbox((item.found ? '重装 ' : '安装 ') + item.label, selected.tools.has(id),
                on => on ? selected.tools.add(id) : selected.tools.delete(id))
                : h('span', { class: 'ts-manual', title: '可添加本地程序或前往官网' }, icon('folder')),
            h('div', { class: 'ts-info' }, h('b', null, item.label),
                h('small', { class: path ? 'ts-path' : '', title: detail }, detail)),
            h('span', { class: 'ts-state' + (item.found ? ' is-ready' : '') }, status),
            actions(item));
    }
    function extraRows() {
        const group = (label, items, set, key) => items.map(item => h('label', { class: 'ts-row ts-extra', role: 'listitem' },
            checkbox(item.label, set.has(item.name), on => on ? set.add(item.name) : set.delete(item.name)),
            h('div', { class: 'ts-info' }, h('b', null, label + ' · ' + item.label), h('small', null, item.desc)),
            h('span', { class: 'ts-state' + (item[key] ? ' is-ready' : '') }, item[key] ? '已配置' : '未配置')));
        return [
            ...group('内置 MCP', plan.builtinMcps, selected.builtin, 'enabled'),
            ...group('外置 MCP', plan.externalMcps, selected.external, 'added'),
            ...(plan.skills?.total ? [h('label', { class: 'ts-row ts-extra', role: 'listitem' },
                checkbox('启用模块技能', selected.skills, on => { selected.skills = on; }),
                h('div', { class: 'ts-info' }, h('b', null, '模块技能 · ' + plan.skills.total + ' 项'),
                    h('small', null, '启用此模块的全部配套技能')),
                h('span', { class: 'ts-state' }, plan.skills.disabledCount ? '待启用 ' + plan.skills.disabledCount : '已启用'))] : []),
        ];
    }

    function paintList() {
        const rows = page === 'tools'
            ? plan.items.filter(item => matchesTool(item, query, filter, selected)).map(toolRow) : extraRows();
        list.replaceChildren(...(rows.length ? rows : [h('div', { class: 'ts-empty' }, '没有符合条件的项目')]));
        updateSummary();
    }

    function install() {
        if (stage !== 'setup' || choosing) return;
        const request = installRequest(plan, selected, root);
        if (!request.installRoot) return toast('请先选择安装目录');
        stage = 'installing';
        void runSetupQueue({
            dialog, plan, request, actions, close,
            complete() { dirty = true; stage = 'done'; },
            back: () => void load(plan.domain, true, true),
        }).catch(error => {
            errorToast(error);
            stage = 'setup';
            render();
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
            if (id === page) return;
            page = id;
            render();
            tabs.querySelector('[aria-pressed="true"]').focus();
        }, null, { class: 'ts-tab', 'aria-pressed': String(page === id) });
        tabs = h('div', { class: 'ts-tabs', role: 'group', 'aria-label': '配置类型' }, tab('tools'), tab('extras'));
        const presets = h('select', { 'aria-label': '批量选择', onchange: event => {
            const value = event.target.value;
            if (!value) return;
            selected = createSelection(plan, value);
            event.target.value = '';
            paintList();
        } }, ...[['', '批量选择'], ['core', '只选缺失推荐工具'], ['missing', '全选模块缺失项'],
            ['all', '全选模块（含重装）'], ['none', '清空全部勾选']].map(option));
        const search = h('input', { type: 'search', value: query, placeholder: '搜索名称、命令或路径',
            'aria-label': '搜索工具', oninput: event => { query = event.target.value; paintList(); list.scrollTop = 0; } });
        const state = h('select', { 'aria-label': '筛选工具', onchange: event => {
            filter = event.target.value;
            paintList();
            list.scrollTop = 0;
        } }, ...[['all', '全部状态'], ['missing', '未识别'], ['ready', '已就绪'], ['selected', '已勾选']].map(option));
        state.value = filter;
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
        start = button('', install, null, { class: 'btn primary' });
        clear(dialog, heading,
            h('div', { class: 'ts-nav' }, tabs, presets),
            page === 'tools' ? h('div', { class: 'ts-filter' },
                h('label', null, icon('search'), search), state) : null,
            list,
            h('div', { class: 'ts-location', title: 'WinGet 工具可能安装在系统管理的目录' },
                h('span', null, '安装到'), drive, folder,
                button('浏览', async () => {
                    const dir = await call('forensics.pickDir', '选择工具安装目录').catch(errorToast);
                    if (dir) { folder.value = root = dir; drive.value = ''; }
                }, 'folder')),
            h('div', { class: 'ts-foot' }, summary, button('关闭', close, null, { class: 'btn ghost' }), start));
        paintList();
        dialog.focus();
    }
    await load(domain);
}
