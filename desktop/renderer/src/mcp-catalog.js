import { h, icon } from './dom.js';
import { mcpReadiness, mcpSafeError } from './mcp-view.js';

const states = new Map([
    ['connected', '已连接'], ['idle', '按需加载'], ['connecting', '连接中'],
    ['error', '连接异常'], ['untrusted', '待信任'], ['disabled', '未启用'], ['unknown', '状态未知'],
]);
const scopes = new Map([['builtin', '内置'], ['user', '用户'], ['project', '项目']]);
const priority = ['error', 'untrusted', 'connected', 'connecting', 'idle', 'unknown', 'disabled'];
const guidance = new Map([
    ['idle', '尚未加载，按需启动后才会显示可用工具。'],
    ['connecting', '等待服务连接，稍后可刷新状态。'],
    ['untrusted', '请先在 MCP 设置中核对项目来源和配置。'],
    ['disabled', '此服务未启用。'],
    ['unknown', '请在 MCP 设置中核对服务状态。'],
]);
const normalize = text => text.normalize('NFKC').trim().toLowerCase();

// Treat identifiers as untrusted labels. Keep paths, URLs, control characters
// and token-like names out of the DOM, including titles and the search index.
function label(value) {
    if (typeof value !== 'string' || value.length > 128) return '';
    const name = value.trim().normalize('NFKC');
    return /^[\p{L}\p{M}\p{N}_. ()-]{1,128}$/u.test(name) &&
        !/(?:^|[ ._-])(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-|Bearer\s)/i.test(name) ? name : '';
}

/**
 * Project the status response onto display-only data. Do not retain raw
 * transport notes, errors, project paths or server configuration.
 * @param {Array<{name:string, scope:string, status:string, tools?:string[], error?:unknown, sessionKey?:string}>} rows
 */
export function catalogFromSnapshot(rows) {
    if (!Array.isArray(rows)) throw new TypeError('MCP 状态不可用');
    const { connected, registrations, incomplete } = mcpReadiness(rows);
    const services = rows.map(row => {
        const state = states.has(row.status) ? row.status : 'unknown';
        const safe = label(row.name);
        const name = safe || '已隐藏服务名称';
        const sessionKey = safe && typeof row.sessionKey === 'string' && /^[a-f0-9]{64}$/.test(row.sessionKey)
            ? row.sessionKey : '';
        const scope = scopes.get(row.scope) || '其他';
        const all = state === 'connected' && Array.isArray(row.tools) ? [...new Set(row.tools)] : [];
        const tools = all.map(label).filter(Boolean);
        const hint = state === 'error' ? mcpSafeError(row.error)
            : state !== 'connected' ? guidance.get(state)
            : !Array.isArray(row.tools) ? '尚未收到工具清单。'
            : !all.length ? '服务已连接，尚未注册工具。'
            : tools.length < all.length ? '部分工具名称已隐藏。' : '';
        return { name, scope, state, hint, tools, key: normalize(name), index: tools.map(normalize),
            ...(sessionKey ? { sessionKey } : {}) };
    });
    services.sort((a, b) => priority.indexOf(a.state) - priority.indexOf(b.state));
    const errors = services.filter(s => s.state === 'error').length;
    const untrusted = services.filter(s => s.state === 'untrusted').length;
    const summary = ['MCP 目录', '已连接 ' + connected + ' 个服务', !incomplete && registrations + ' 项工具',
        errors && errors + ' 项异常', untrusted && untrusted + ' 项待信任'].filter(Boolean).join(' · ');
    return { services, summary };
}

/** Counts selected names once, even when registered at more than one scope. */
export function mcpExclusionSummary(services, keys, paused) {
    if (paused) return '本会话暂停全部 MCP 工具，保留排除名单。';
    if (!keys.size) return '排除同名服务只影响此会话，应用后生效。';
    const connected = new Set(services.filter(s => s.state === 'connected' && keys.has(s.sessionKey)).map(s => s.sessionKey));
    const missing = keys.size - connected.size;
    if (!connected.size) return '这些服务尚未连接或已移除，连接后本会话仍会跳过。';
    return '本会话将跳过 ' + connected.size + ' 个已连接服务' + (missing ? '，另有 ' + missing + ' 项暂未连接。' : '，其他会话不受影响。');
}

function serviceRow(service, words) {
    const { name, scope, state, hint, tools, key, index } = service;
    // A query can include both a server and a tool. Every remaining token
    // must belong to one tool, rather than matching unrelated registrations.
    const terms = words.filter(word => !key.includes(word));
    const matches = terms.length ? tools.filter((_, i) => terms.every(t => index[i].includes(t))) : tools;
    if (terms.length && !matches.length) return null;
    const head = h('span', { class: 'mc-service' },
        h('span', { class: 'mc-scope' }, scope), h('b', { title: name, dir: 'auto' }, name),
        matches.length ? h('span', { class: 'mc-count' }, matches.length + ' 项') : null,
        h('span', { class: 'mc-state ' + state }, states.get(state)));
    const message = hint && h('div', { class: 'mc-hint' }, hint);
    if (!matches.length) return h('div', { class: 'mc-entry' }, head, message);

    const chips = h('div', { class: 'mc-tools' });
    let offset = 0;
    function more() {
        const slice = matches.slice(offset, offset + 16);
        chips.append(...slice.map(tool => h('code', { dir: 'auto' }, tool)));
        offset += slice.length;
        expand.hidden = offset >= matches.length;
        expand.textContent = '显示更多工具（剩余 ' + (matches.length - offset) + ' 项）';
    }
    const expand = h('button', { type: 'button', class: 'rs-link', onclick: () => {
        more();
        if (expand.hidden) summary.focus({ preventScroll: true });
    } });
    const summary = h('summary', null, icon('right'), head);
    const details = h('details', { class: 'mc-entry', open: Boolean(terms.length) }, summary, chips, expand, message);
    if (details.open) more();
    details.addEventListener('toggle', () => { if (details.open && !offset) more(); });
    return details;
}

/**
 * One catalog per dialog, with no shared cache or automatic retries.
 * @param {{read:()=>Promise<Parameters<typeof catalogFromSnapshot>[0]>, active:()=>boolean, current:()=>boolean,
 *    selection?:{keys:()=>Set<string>, locked:()=>boolean, paused?:()=>boolean, change:(keys:string[])=>void}}} hooks
 */
export function createMcpCatalog({ read, active, current, selection }) {
    let services = [], pending = false, problem = '', composing = false;
    const description = h('span', { role: 'status' }, '正在读取 MCP 状态…');
    const toggle = h('button', { type: 'button', class: 'rs-link mc-toggle', 'aria-expanded': 'false',
        title: '查看已注册的服务和工具', onclick: () => {
            panel.hidden = !panel.hidden;
            toggle.setAttribute('aria-expanded', String(!panel.hidden));
            if (panel.hidden) return;
            paint();
            panel.scrollIntoView?.({ block: 'nearest' });
            search.focus({ preventScroll: true });
        } }, icon('plug'), description, icon('down'));
    const search = h('input', { type: 'search', class: 'input', autocomplete: 'off', spellcheck: false,
        maxLength: 128, placeholder: '搜索服务或工具名', 'aria-label': '搜索 MCP 服务或工具名称',
        oncompositionstart: () => { composing = true; },
        oncompositionend: () => { composing = false; paint(); },
        oninput: e => { if (!e.isComposing && !composing) paint(); } });
    const state = h('select', { class: 'select', 'aria-label': '筛选 MCP 状态', onchange: paint },
        h('option', { value: '' }, '全部状态'),
        selection ? h('option', { value: 'excluded' }, '已排除') : null,
        [...states].map(([value, text]) => h('option', { value }, text)));
    const refresh = h('button', { type: 'button', class: 'rs-link', title: '只读取状态，不启动服务',
        onclick: () => void load() }, icon('refresh'), '刷新');
    const count = h('span', { role: 'status' });
    const impact = h('span', { class: 'mc-impact', role: 'status' }, '仅显示已注册的服务。暂停会话工具后，其他会话仍可使用。');
    const list = h('div', { class: 'mc-list', tabindex: 0, role: 'region', 'aria-label': 'MCP 服务列表' });
    const switches = new Map();
    const reset = h('button', { type: 'button', class: 'rs-link mc-reset', hidden: true,
        title: '移除本次选择中的全部排除项，应用后生效',
        onclick: () => {
            if (!available()) return;
            selection.change([]);
            if (state.value === 'excluded') { state.value = ''; paint(); }
            search.focus();
        },
    });
    const panel = h('section', { class: 'mc-panel', hidden: true, 'aria-label': 'MCP 工具目录' },
        h('div', { class: 'mc-filter' }, search, state, refresh),
        h('div', { class: 'mc-meta' }, count, impact, reset), list);

    function available() {
        return selection && active() && current() && !selection.locked() && !pending;
    }
    // Keep an expanded tool list, search focus and scroll position intact
    // while reviewing individual servers. No connection is opened here.
    function syncSelection() {
        if (!selection || panel.hidden) return;
        const keys = selection.keys();
        const disabled = !available();
        impact.textContent = pending ? '正在核对服务状态…' : problem ? '无法核对当前服务。' :
            mcpExclusionSummary(services, keys, selection.paused?.());
        reset.hidden = !keys.size;
        reset.disabled = disabled;
        reset.textContent = '清除排除项（' + keys.size + '）';
        for (const [btn, service] of switches) {
            const excluded = keys.has(service.sessionKey);
            btn.disabled = disabled;
            btn.textContent = excluded ? '已排除' : '排除';
            btn.setAttribute('aria-pressed', String(excluded));
            btn.setAttribute('aria-label', '在本会话排除 ' + service.name);
            btn.title = excluded ? '取消本会话对同名服务的排除' : '本会话不使用此名称下的所有服务工具';
        }
    }
    function selectable(service, words) {
        const row = serviceRow(service, words);
        if (!row || !selection || !service.sessionKey) return row;
        const btn = h('button', { type: 'button', class: 'mc-exclude', onclick: () => {
            if (!available() || !switches.has(btn)) return;
            const next = new Set(selection.keys());
            if (next.has(service.sessionKey)) next.delete(service.sessionKey);
            else next.add(service.sessionKey);
            selection.change([...next].sort());
            if (state.value === 'excluded') { paint(); state.focus(); }
        } });
        switches.set(btn, service);
        return h('div', { class: 'mc-selectable' }, row, btn);
    }

    function paint() {
        if (panel.hidden) return;
        if (!current()) expired();
        switches.clear();
        const words = normalize(search.value).split(/\s+/).filter(Boolean);
        const keys = state.value === 'excluded' ? selection?.keys() : null;
        const visible = services.filter(s => keys ? keys.has(s.sessionKey) : !state.value || state.value === s.state)
            .map(s => selectable(s, words)).filter(Boolean);
        count.textContent = pending ? '正在刷新…' : problem ? '' : visible.length + ' / ' + services.length + ' 个服务';
        const empty = problem || (pending ? '正在读取状态…' : services.length ? '没有匹配项，请调整搜索或筛选条件。' : '当前没有可显示的服务。');
        list.replaceChildren(...(visible.length ? visible : [h('div', { class: 'mc-empty' }, empty)]));
        list.scrollTop = 0;
        syncSelection();
    }
    function expired() {
        services = [];
        problem = '会话或项目已更改，请重新打开运行方案。';
        description.textContent = 'MCP · 需要重新打开';
        refresh.disabled = true;
    }
    async function load() {
        if (!active() || pending) return;
        if (!current()) { expired(); paint(); return; }
        pending = true;
        syncSelection();
        refresh.disabled = true;
        count.textContent = '正在刷新…';
        list.setAttribute('aria-busy', 'true');
        try {
            const rows = await read();
            if (!active() || !current()) return;
            const next = catalogFromSnapshot(rows);
            services = next.services;
            description.textContent = next.summary;
            problem = '';
        } catch {
            services = [];
            problem = '读取失败，请刷新或前往 MCP 设置。';
            description.textContent = 'MCP · 状态暂不可用';
        } finally {
            pending = false;
            if (active()) {
                if (!current()) expired();
                else refresh.disabled = false;
                list.setAttribute('aria-busy', 'false');
                paint();
            }
        }
    }
    return { toggle, panel, load, syncSelection };
}
