import { h, icon, iconBtn, clear } from './dom.js';
import { S, currentLoc, emit } from './state.js';
import { call } from './api.js';
import { errorToast, toast } from './ui.js';
import { categoryBadgeInfo, skillCategory } from './workspace-mode.js';
import { filterSkills, SKILL_SCOPES, scopeName, skillChanges } from './skill-catalog.js';
import { archiveSkill, confirmSkillChanges, previousSkill, restoreSkill } from './skill-actions.js';

const PAGE = 30;
const action = (text, click, cls = 'btn sm ghost', art) =>
    h('button', { type: 'button', class: cls, onclick: click }, art ? icon(art) : null, text);
const norm = path => {
    const value = path.replaceAll('\\', '/').replace(/\/+$/, '');
    return S.boot.platform === 'win32' ? value.toLowerCase() : value;
};

function options(select, label, values, value) {
    select.replaceChildren(h('option', { value: '' }, label), ...values.map(([id, name, count]) =>
        h('option', { value: id }, name + ' · ' + count)));
    select.value = value;
    if (select.selectedIndex < 0) select.value = '';
}

async function inventory(loc) {
    const [skills, commands, backups, archived] = await Promise.all([
        call('skills.catalog', loc), call('commands.list', loc),
        call('skills.backups').catch(() => null), call('skills.archived').catch(() => null),
    ]);
    const byPath = new Map((backups || []).map(b => [norm(b.targetPath), b]));
    return {
        skills: skills.map(s => ({ ...s, category: skillCategory(s.name),
            backup: s.source === 'user' ? byPath.get(norm(s.path.replace(/[\\/]SKILL\.md$/i, ''))) : null })),
        commands: commands.filter(c => !c.builtin && !c.skill),
        archived: archived?.items || [],
        warnings: [
            !backups && '暂时无法读取上一版备份。',
            !archived && '「已移出」暂时不可用。请检查目录和权限。',
            archived?.unreadable && archived.unreadable + ' 个移出目录无法核对，已保留文件。',
        ].filter(Boolean).join(' '),
        archiveAvailable: Boolean(archived),
    };
}

/** Own one settings page. Keep the search and installation inputs mounted
 * while the list changes. A preview or dialog can outlive the settings page. */
export function createSkillLibrary({ loc, installBox, newSkill }) {
    const labels = { skills: '技能', commands: '自定义命令', archived: '已移出' };
    let data, tab = 'skills', composing = false, limit = PAGE, undo, locked = false;
    let selected = null, priorScope = '', serial = 0, issue = '', outdated = false;
    let results = [];
    const expanded = new Set();
    const list = h('div', { class: 'sk-items', role: 'list' });
    const status = h('span', { role: 'status', 'aria-live': 'polite' });
    const feedback = h('div', { class: 'sk-feedback', hidden: true, role: 'status' });
    const warning = h('div', { class: 'sk-warning', hidden: true, role: 'alert' });
    const bulk = h('div', { class: 'sk-bulk', hidden: true });
    const more = action('显示更多', () => {
        const start = limit;
        limit += PAGE;
        paint();
        list.children[start]?.querySelector('button, input')?.focus();
    }, 'btn ghost sk-more', 'down');
    const search = h('input', { type: 'search', maxLength: 160, spellcheck: false,
        placeholder: '搜索名称、/命令或说明', 'aria-label': '搜索技能和命令' });
    const select = name => h('select', { class: 'input', 'aria-label': name, onchange: () => resetPage() });
    const scope = select('技能来源'), state = select('技能状态'), category = select('技能分类');
    const resets = action('清除筛选', () => { resetFilters(); paint(); search.focus(); });
    const batch = action('批量整理内置', () => {
        if (selected) {
            selected = null;
            scope.value = priorScope;
        } else {
            priorScope = scope.value;
            selected = new Set();
            scope.value = 'builtin';
            if (['backup', 'overlap'].includes(state.value)) state.value = '';
        }
        resetPage();
    }, 'btn sm');
    const tabs = Object.entries(labels).map(([id, label]) => h('button', { type: 'button',
        'data-tab': id, onclick: () => switchTab(id) }, label, h('span')));
    const install = action('从 GitHub 安装', () => {
        installBox.hidden = !installBox.hidden;
        install.setAttribute('aria-expanded', String(!installBox.hidden));
        if (!installBox.hidden) installBox.querySelector('input')?.focus();
    }, 'btn sm', 'download');
    installBox.hidden = true;
    install.setAttribute('aria-expanded', 'false');
    const reload = iconBtn('refresh', '刷新技能和命令', () => void refresh(), 'sk-refresh');
    const hint = h('p', { class: 'sk-hint' });
    const bar = h('div', { class: 'sk-tools' },
        h('label', { class: 'sk-search' }, icon('search'), search), scope, state, category);
    const el = h('div', { class: 'skill-library' },
        h('div', { class: 'sk-heading' }, h('h1', null, 'Skills 与命令'),
            h('div', { class: 'sk-buttons' }, newSkill, install)),
        installBox,
        h('div', { class: 'sk-tabs', role: 'group', 'aria-label': '技能管理视图' }, tabs, reload),
        hint, bar,
        h('div', { class: 'sk-meta' }, status, resets, batch),
        warning, feedback, bulk, list, more);
    more.hidden = batch.hidden = resets.hidden = bar.hidden = true;
    function ensure() {
        if (!el.isConnected || loc !== currentLoc()) throw new Error('当前项目或页面已切换，请重新打开技能设置。');
    }
    search.addEventListener('compositionstart', () => { composing = true; });
    search.addEventListener('compositionend', () => { composing = false; resetPage(); });
    search.addEventListener('input', () => { if (!composing) resetPage(); });
    function resetFilters() {
        search.value = state.value = category.value = '';
        scope.value = selected ? 'builtin' : '';
        limit = PAGE;
    }
    function resetPage() {
        limit = PAGE;
        paint();
    }
    function switchTab(id) {
        if (locked || selected || !data || tab === id) return;
        tab = id;
        resetFilters();
        setOptions();
        paint();
    }
    function setOptions() {
        const { scopes, categories, enabled, disabled, restorable, overlapping } = filterSkills(data[tab], { tab });
        options(scope, '全部来源', [...SKILL_SCOPES].filter(([k]) => scopes.has(k))
            .map(([id, title]) => [id, title, scopes.get(id)]), scope.value);
        options(category, '全部分类', [...categories].map(([id, n]) => [id, categoryBadgeInfo(id).label, n]), category.value);
        options(state, '全部状态', [['enabled', '已启用', enabled], ['disabled', '已停用', disabled],
            ['overlap', '有同名副本', overlapping], ['backup', '可回退', restorable]], state.value);
        state.hidden = category.hidden = tab !== 'skills';
        scope.hidden = tab === 'commands';
        search.placeholder = tab === 'archived' ? '搜索移出的技能' : '搜索名称、/命令或说明';
        hint.textContent = tab === 'commands' ? '用户或项目的 commands 目录中的 Markdown 文件会显示在这里。输入 /名称 使用。'
            : tab === 'archived' ? '这里保存手动移出的目录。恢复会核对原位置，遇到同名目录会停下。'
            : '输入 /名称 使用技能。项目和个人技能可覆盖同名内置项。内置开关对所有项目生效。';
    }

    async function refresh() {
        if (!el.isConnected) return;
        const version = ++serial;
        el.inert = true;
        if (!data) status.textContent = '正在读取技能…';
        try {
            const snapshot = await inventory(loc);
            if (!el.isConnected || version !== serial) return;
            ensure();
            data = snapshot;
            issue = '';
            outdated = false;
            selected = null;
            undo = null;
            bar.hidden = false;
            setOptions();
            paint();
        } catch (e) {
            if (version !== serial || !el.isConnected) return;
            outdated = true;
            issue = '未能读取最新技能列表。请刷新，或重新打开设置。';
            if (!data) status.textContent = '列表不可用';
            paintNotice();
            list.inert = true;
            bulk.hidden = feedback.hidden = true;
            batch.disabled = true;
            errorToast(e);
        } finally {
            if (version === serial) el.inert = locked;
        }
    }

    async function transact(task) {
        if (locked || outdated) return;
        const before = document.activeElement;
        const row = before?.closest('.sk-item')?.dataset.key;
        locked = true;
        el.inert = true;
        el.setAttribute('aria-busy', 'true');
        try {
            ensure();
            await task();
        } catch (e) {
            issue = e.message || '操作未完成，请刷新技能列表。';
            paintNotice();
            errorToast(e);
        } finally {
            el.removeAttribute('aria-busy');
            locked = false;
            el.inert = false;
            if (el.isConnected && !document.querySelector('.overlay:not(.leaving)')) {
                const current = row && [...list.children].find(n => n.dataset.key === row);
                const next = before?.isConnected && before.getClientRects().length ? before :
                    current?.querySelector('[role=switch], .sk-summary, button') || search;
                next?.focus?.({ preventScroll: true });
            }
        }
    }
    async function apply(changes, review, reversing = false) {
        if (!changes.length) return;
        const visible = new Set(results.map(s => s.name));
        const outside = changes.filter(c => !visible.has(c.name)).length;
        if (review && !await confirmSkillChanges(changes, data.skills, outside, reversing)) return;
        ensure();
        const config = await call('skills.builtins', loc, changes);
        S.config = config;
        emit('config');
        if (!el.isConnected) return;
        const known = new Set(config.disabledSkills || []);
        for (const s of data.skills) {
            if (s.source === 'builtin') s.enabled = !known.has(s.name);
        }
        const description = '已' + (changes[0].enabled ? '启用 ' : '停用 ') + changes.length + ' 个内置技能';
        undo = reversing ? null : { description, changes: changes.map(c => ({ name: c.name, enabled: !c.enabled })) };
        if (selected) {
            selected = null;
            scope.value = priorScope;
        }
        issue = '';
        setOptions();
        paint();
        if (reversing) toast('已撤销上次开关操作');
    }
    function act(fn, item, text) {
        void transact(async () => {
            if (!await fn(item, ensure, loc)) return;
            toast(text);
            await refresh();
        });
    }
    function paintNotice() {
        const warningText = [data?.warnings, issue].filter(Boolean).join(' ');
        warning.hidden = !warningText;
        warning.textContent = warningText;
        feedback.hidden = !undo || !!selected || outdated;
        if (!feedback.hidden) {
            const last = undo;
            clear(feedback, icon('check'), h('span', null, last.description),
                action('撤销', () => void transact(() => apply(last.changes, true, true)), 'btn ghost sm', 'undo'));
        }
    }
    function paintBulk() {
        bulk.hidden = !selected || outdated;
        if (bulk.hidden) return;
        const off = skillChanges(data.skills, selected, false);
        const on = skillChanges(data.skills, selected, true);
        const other = selected.size - results.filter(s => selected.has(s.name)).length;
        const pick = action('选中筛选结果 ' + results.length, () => {
            for (const item of results) selected.add(item.name);
            paint();
            bulk.querySelector('button')?.focus({ preventScroll: true });
        });
        const reset = action('清空', () => { selected.clear(); paint(); bulk.querySelector('button')?.focus(); });
        const change = (items, verb) => {
            const btn = action(verb + ' ' + items.length,
                () => void transact(() => apply(items, true)), 'btn sm');
            btn.disabled = !items.length;
            return btn;
        };
        pick.disabled = !results.length;
        reset.disabled = !selected.size;
        clear(bulk, h('span', { role: 'status' }, '已选 ' + selected.size + (other ? ' · 筛选外 ' + other : '')),
            pick, reset, change(off, '停用'), change(on, '启用'));
    }

    function skillRow(item) {
        const active = tab === 'skills', moved = tab === 'archived';
        const builtin = active && item.source === 'builtin';
        const name = item.label || '/' + item.name;
        const key = tab + ':' + (moved ? item.id : item.name);
        const expandedRow = expanded.has(key);
        const tag = active ? categoryBadgeInfo(item.category) : null;
        const shared = item.origin === 'shared' || item.source === 'shared';
        const details = h('div', { class: 'sk-detail', hidden: !expandedRow });
        const controls = h('div', { class: 'sk-controls' });
        const summary = h('button', { type: 'button', class: 'sk-summary', 'aria-expanded': String(expandedRow),
            onclick: () => {
                if (expanded.has(key)) expanded.delete(key);
                else expanded.add(key);
                summary.setAttribute('aria-expanded', String(expanded.has(key)));
                details.hidden = !expanded.has(key);
            } },
            h('span', { class: 'sk-line' }, icon('right'), h('strong', { dir: 'auto' }, name),
                item.label && h('code', null, '/' + item.name),
                tab !== 'commands' && h('span', { class: 'sk-origin' }, scopeName(item)),
                builtin && !item.enabled && h('span', { class: 'sk-off' }, '已停用'),
                item.manualOnly && h('span', { class: 'sk-origin', title: '用 /' + item.name + ' 或 $' + item.name + ' 调用' }, '仅手动'),
                item.backup && h('span', { class: 'sk-origin' }, '可回退'),
                !!item.others?.length && h('span', { class: 'sk-origin' }, '另有 ' + item.others.length + ' 份同名'),
                moved && item.occupied && h('span', { class: 'sk-off' }, '原位置已占用')),
            h('span', { class: 'sk-description', dir: 'auto' }, moved ?
                new Date(item.moved).toLocaleString() + ' 移出' : item.description || '暂无说明'));
        const node = h('div', { class: 'sk-item', role: 'listitem', 'data-key': key,
            'data-source': tab === 'commands' ? 'command' : item.origin || item.source },
            h('div', { class: 'sk-face' },
                selected && builtin && h('input', { type: 'checkbox', checked: selected.has(item.name),
                    'aria-label': '选择 ' + name, onchange: e => {
                        if (e.target.checked) selected.add(item.name);
                        else selected.delete(item.name);
                        paintBulk();
                    } }),
                summary, controls), details);
        if (active) {
            if (tag) details.append(h('span', { class: 'sk-origin' }, tag.label));
            if (item.others?.length) {
                const fallback = item.others.find(s => s.enabled);
                details.append(h('div', { class: 'sk-stack' },
                    h('div', null, h('b', null, '当前 · ' + scopeName(item)), h('code', { dir: 'ltr' }, item.path)),
                    item.others.map(s => h('div', null,
                        h('span', null, (!s.enabled ? '已停用' : s === fallback ? '下一顺位' : '被覆盖') + ' · ' + scopeName(s)),
                        h('code', { dir: 'ltr' }, s.path)))));
            } else details.append(h('code', { dir: 'ltr' }, item.path));
            controls.append(action('查看', () => void call('shell.open', item.path).catch(errorToast)));
            if (builtin && !selected) {
                controls.append(h('button', { type: 'button', class: 'toggle' + (item.enabled ? ' on' : ''),
                    role: 'switch', 'aria-label': '启用 ' + name, 'aria-checked': String(item.enabled),
                    onclick: () => void transact(() => apply([{ name: item.name, enabled: !item.enabled }], false)) }));
            }
            if (!builtin) {
                details.append(action('所在文件夹', () => void call('shell.reveal', item.path).catch(errorToast), 'btn sm', 'folder'));
            }
            if (item.backup) {
                details.append(action('恢复上一版', () => act(previousSkill, item, '已恢复上一版'), 'btn sm'));
            }
            if (item.source === 'user' && item.origin && data.archiveAvailable) {
                details.append(action('移出', () => act(archiveSkill, item, '已移出，可在「已移出」恢复'), 'btn sm', 'archive'));
                if (shared) details.append(h('small', null, '共享目录，移出也会影响其他使用它的应用。'));
            }
        } else if (moved) {
            details.append(h('span', null, '原位置'), h('code', { dir: 'ltr' }, item.target),
                h('span', null, '当前目录'), h('code', { dir: 'ltr' }, item.dir));
            const restore = action('恢复', () => act(restoreSkill, item, '已恢复到原位置'), 'btn sm', 'undo');
            restore.disabled = item.occupied;
            if (item.occupied) details.append(h('small', null, '原位置已有同名目录，未覆盖任何文件。'));
            controls.append(restore);
        } else {
            details.append(h('span', null, '输入 /' + item.name + '，再补充任务内容。'));
        }
        return node;
    }

    function paint() {
        if (!data) return;
        const isSkills = tab === 'skills';
        const { rows, enabled, disabled } = filterSkills(data[tab], {
            tab, query: search.value, source: scope.value, state: state.value, category: category.value,
        });
        results = rows;
        for (const btn of tabs) {
            const id = btn.dataset.tab;
            btn.lastChild.textContent = data[id].length;
            btn.setAttribute('aria-pressed', String(tab === id));
            btn.setAttribute('aria-label', labels[id] + ' ' + data[id].length);
            btn.disabled = !!selected && id !== tab;
        }
        list.setAttribute('aria-label', labels[tab]);
        status.textContent = '显示 ' + Math.min(limit, rows.length) + ' / ' + rows.length +
            (isSkills ? ' · 共启用 ' + enabled + ' · 已停用 ' + disabled : '');
        batch.hidden = !isSkills || !data.skills.some(item => item.source === 'builtin');
        batch.textContent = selected ? '退出批量' : '批量整理内置';
        batch.disabled = outdated;
        for (const option of state.options) option.disabled = !!selected && ['backup', 'overlap'].includes(option.value);
        batch.setAttribute('aria-pressed', String(!!selected));
        scope.disabled = !!selected;
        resets.hidden = !(search.value || (!selected && scope.value) || state.value || category.value);
        paintNotice();
        paintBulk();
        list.inert = outdated;
        const nodes = rows.slice(0, limit).map(skillRow);
        more.hidden = rows.length <= limit;
        more.textContent = '显示更多 · 还有 ' + Math.max(0, rows.length - limit) + ' 项';
        if (!nodes.length) {
            const text = !resets.hidden ? '没有匹配的结果，试试其他筛选条件。'
                : tab === 'archived' ? (data.archiveAvailable ? '还没有移出的技能。' : '无法读取已移出的技能。')
                : tab === 'commands' ? '还没有自定义命令。' : '没有可用技能。';
            nodes.push(h('div', { class: 'sk-empty', role: 'listitem' }, icon('search'), text));
        }
        list.replaceChildren(...nodes);
    }
    return { el, refresh };
}
