import { h } from './dom.js';
import { call } from './api.js';
import { createDefenseReview } from './defense-review.js';
import { createTrafficAuditView } from './sentinel-panel.js';

const outcomeNames = { allow: '已执行', blocked: '已拦截', error: '出错' };
const button = (label, fn, primary = false) => h('button', {
    type: 'button', class: 'btn sm' + (primary ? ' primary' : ''), onclick: fn,
}, label);
const labeled = (name, control) => h('label', { class: 'ar-field' }, h('span', null, name), control);
const value = x => String(x ?? '') || '—';
const utc = ts => String(ts || '').replace('T', ' ').slice(0, 19) || '时间未知';

function record(row, focusSession) {
    const outcome = Object.hasOwn(outcomeNames, row.outcome) ? row.outcome : '';
    const facts = [['UTC 时间', utc(row.ts)], ['会话 ID', row.sessionId], ['权限护栏', row.guard],
        ['域', row.domain], ['耗时', row.durationMs == null ? null : row.durationMs + ' ms'], ['条目哈希', row.entryHash]];
    return h('details', { class: 'ar-record' },
        h('summary', null, h('span', { class: 'ar-marker', 'aria-hidden': 'true' }, '›'),
            h('span', { class: 'ar-who' }, h('strong', null, value(row.tool)), h('small', null, utc(row.ts) + ' UTC')),
            h('span', { class: 'ar-outcome ' + outcome }, outcomeNames[outcome] || '其他'),
            h('span', { class: 'ar-seq' }, '#' + value(row.seq))),
        h('div', { class: 'ar-inspect' }, h('p', null, row.summary || '无行动摘要。'),
            h('dl', null, facts.map(([k, v]) => [h('dt', null, k), h('dd', null, value(v))])),
            row.sessionId ? button('只看此会话', () => focusSession(row.sessionId)) : null));
}

export function auditReviewPage(el, { sessionId = '', invoke = call, initialTab = 'timeline' } = {}) {
    let disposed = false, epoch = 0, loading = false, exporting = false, goodPage = false;
    let cursor = null, count = 0, skippedCorrupt = 0, scope;
    let activeTab = ['traffic','defense'].includes(initialTab) ? initialTab : 'timeline';
    let timelineLoaded = false;
    let trafficDispose = null;
    const field = (name, type, placeholder) => h('input', { name, type, placeholder, maxlength: 512, class: 'input' });
    const tool = field('tool', 'search', '工具名的一部分');
    const session = field('sessionId', 'search', '完整会话 ID');
    session.value = sessionId;
    const from = field('fromDay', 'date'), to = field('toDay', 'date');
    const outcome = h('select', { name: 'outcome', class: 'input' },
        Object.entries({ '': '全部结果', ...outcomeNames }).map(([v, name]) => h('option', { value: v }, name)));
    const controls = { tool, sessionId: session, outcome, fromDay: from, toDay: to };
    const read = () => Object.fromEntries(Object.entries(controls).map(([k, v]) => [k, v.value.trim()]));
    const results = h('div', { class: 'ar-list' });
    const message = h('p', { class: 'ar-status', role: 'status' });
    const scopeText = h('p', { class: 'ar-applied', id: 'audit-scope-status', role: 'status', 'aria-live': 'polite' });
    const handoffStatus = h('p', { class: 'ar-status', role: 'status' });
    const more = button('加载更早记录', () => load(false));
    const include = h('input', { type: 'checkbox' });
    const handoff = button('导出筛选结果', async () => {
        if (handoff.disabled) return;
        const ticket = epoch;
        exporting = true; updateButtons();
        handoffStatus.textContent = '等待选择保存位置…';
        try {
            const r = await invoke('audit.reviewExport', { ...scope, includeDetails: include.checked });
            if (disposed || ticket !== epoch) return;
            handoffStatus.textContent = r ? `已核验并导出 ${r.count} 条${r.truncated ? '（达到 5000 条上限，请缩小日期范围）' : ''}${Number.isSafeInteger(r.redactedCount) && r.redactedCount >= 0 ? `，本次新遮盖 ${r.redactedCount} 处` : ''}：${r.path}` : '已取消，未写入文件。';
        } catch (err) { if (!disposed && ticket === epoch) handoffStatus.textContent = '导出失败：' + err.message; }
        finally { exporting = false; if (!disposed) updateButtons(); }
    }, true);
    handoff.setAttribute('aria-describedby', 'audit-scope-status');
    function updateButtons() {
        const dirty = JSON.stringify(read()) !== JSON.stringify(scope);
        more.hidden = !cursor;
        more.disabled = loading || dirty;
        handoff.disabled = !goodPage || !count || skippedCorrupt > 0 || exporting || loading || dirty;
        scopeText.textContent = dirty ? '筛选尚未应用，列表仍显示上次结果。'
            : '当前范围：' + ([outcomeNames[scope.outcome], scope.tool && '工具含 ' + scope.tool,
                scope.sessionId && '会话 ' + scope.sessionId, scope.fromDay && '自 ' + scope.fromDay,
                scope.toDay && '至 ' + scope.toDay].filter(Boolean).join(' · ') || '全部记录');
    }
    async function load(reset) {
        if (!reset && (loading || !cursor)) return;
        if (reset && from.value && to.value && from.value > to.value) {
            message.textContent = '开始日期不能晚于结束日期。'; updateButtons(); return;
        }
        const ticket = ++epoch;
        if (reset) {
            const nextScope = read();
            if (scope && Object.keys(nextScope).some(k => nextScope[k] !== scope[k])) include.checked = false;
            scope = nextScope; cursor = null; count = 0; skippedCorrupt = 0; goodPage = false;
            results.replaceChildren(); handoffStatus.textContent = '';
        }
        loading = true; updateButtons();
        message.textContent = '正在读取本地记录…';
        try {
            const page = await invoke('audit.query', { ...scope, limit: 25, cursor });
            if (disposed || ticket !== epoch) return;
            results.append(...page.entries.map(r => record(r, id => {
                Object.entries(controls).forEach(([k, v]) => { v.value = scope[k]; });
                session.value = id;
                void load(true).then(() => session.focus());
            })));
            count += page.entries.length; skippedCorrupt += page.skippedCorrupt || 0; cursor = page.nextCursor; goodPage = true;
            message.textContent = skippedCorrupt ? `检测到 ${skippedCorrupt} 条损坏记录；列表仅供定位，核验和导出会失败关闭。`
                : count ? `已显示 ${count} 条${cursor ? '，可继续向前查找。' : '，已到末尾。'}`
                : cursor ? '本段没有匹配记录，可继续加载更早记录。' : '此范围没有记录。试试其他条件，或重置筛选。';
        } catch (err) {
            if (!disposed && ticket === epoch) message.textContent = '读取失败：' + err.message + '。请重试或重新应用筛选。';
        } finally { if (!disposed && ticket === epoch) { loading = false; updateButtons(); } }
    }
    const form = h('form', { class: 'ar-filters', onsubmit: e => { e.preventDefault(); void load(true); },
        oninput: updateButtons, onchange: updateButtons },
        labeled('行动结果', outcome), labeled('工具', tool), labeled('会话', session),
        labeled('起始日期 · UTC', from), labeled('结束日期 · UTC', to),
        h('div', { class: 'ar-actions' }, h('button', { class: 'btn sm primary', type: 'submit' }, '应用筛选'),
            button('重置', () => { form.reset(); void load(true); })));
    const verdict = h('p', { class: 'ar-status', role: 'status' }, '尚未核验。本操作检查所有月份，不受列表筛选影响。');
    const issues = h('div', { class: 'ar-issues' });
    const verify = button('核验全部账本', async () => {
        if (verify.disabled) return;
        verify.disabled = true; issues.replaceChildren(); verdict.textContent = '后台核验中…';
        try {
            const v = await invoke('audit.verify');
            if (disposed) return;
            verdict.textContent = !v.ok ? `检测到 ${v.broken.length} 处不一致，请检查原始账本。`
                : v.totalEntries ? `本次核验通过：${v.filesChecked} 个月份，${v.totalEntries} 条记录；拦截 ${v.blockedCount}，错误 ${v.errorCount}。` : '未找到审计记录，没有可核验的内容。';
            if (!v.ok) issues.append(h('ul', null, v.broken.slice(0, 5).map(i => h('li', null,
                `${i.file} · 行 ${i.line}：${i.reason}`))), v.broken.length > 5 ? '仅列出前 5 处。' : '');
        } catch (err) { if (!disposed) verdict.textContent = '核验失败：' + err.message; }
        finally { if (!disposed) verify.disabled = false; }
    });
    const dirMsg = h('span', { class: 'ar-status', role: 'status' });
    const open = button('打开账本目录', async () => {
        try { const err = await invoke('audit.openDirectory'); if (!disposed) dirMsg.textContent = err || ''; }
        catch (err) { if (!disposed) dirMsg.textContent = err.message; }
    });
    const timelineHost = h('div', { class: 'ar-pane', 'data-audit-pane': 'timeline' },
        h('section', { class: 'ar-block' }, h('h2', null, h('small', null, '01'), '定位记录'), form, scopeText),
        h('section', { class: 'ar-block' }, h('h2', null, h('small', null, '02'), '行动时间线'),
            message, results, more),
        h('section', { class: 'ar-block' }, h('h2', null, h('small', null, '03'), '核验与交接'),
            h('div', { class: 'ar-end' },
                h('div', null, h('h3', null, '账本一致性'), verdict, issues, h('div', { class: 'ar-actions' }, verify, open), dirMsg),
                h('div', null, h('h3', null, '交接 CSV'), h('p', { class: 'ar-status' }, '按已应用条件重新读取，最多 5000 条，不限于已加载页。默认不含会话 ID 和摘要。导出时会按当前规则再次遮盖已知格式的凭据，不修改原始账本。其他敏感信息仍可能保留，分享前请检查 CSV。'),
                    h('label', { class: 'ar-check' }, include, '包含会话 ID 和行动摘要'), handoff, handoffStatus))));
    const trafficHost = h('div', { class: 'ar-pane', 'data-audit-pane': 'traffic', hidden: true });
    const tabTimeline = h('button', {
        type: 'button', role: 'tab', class: 'ar-subtab', 'data-audit-tab': 'timeline',
        onclick: () => switchTab('timeline'),
    }, '行动时间线');
    const tabTraffic = h('button', {
        type: 'button', role: 'tab', class: 'ar-subtab', 'data-audit-tab': 'traffic',
        onclick: () => switchTab('traffic'),
    }, '流量');
    const defenseHost = h('div', {class:'ar-pane', 'data-audit-pane':'defense', hidden:true}, createDefenseReview());
    const tabDefense = h('button', {type:'button',role:'tab',class:'ar-subtab','data-audit-tab':'defense',onclick:() => switchTab('defense')}, '防守验收');
    function switchTab(next) {
        activeTab = ['traffic','defense'].includes(next) ? next : 'timeline';
        const isTimeline = activeTab === 'timeline', isDefense = activeTab === 'defense';
        tabDefense.classList.toggle('on', isDefense); tabDefense.setAttribute('aria-selected', String(isDefense));
        defenseHost.hidden = !isDefense;
        const isTraffic = activeTab === 'traffic';
        tabTimeline.classList.toggle('on', isTimeline);
        tabTimeline.setAttribute('aria-selected', String(isTimeline));
        tabTraffic.classList.toggle('on', isTraffic);
        tabTraffic.setAttribute('aria-selected', String(isTraffic));
        timelineHost.hidden = !isTimeline;
        trafficHost.hidden = !isTraffic;
        if (isTraffic) {
            if (!trafficDispose) {
                trafficDispose = createTrafficAuditView(trafficHost, { invoke, compact: true });
            }
        }
        else if (isTimeline && !timelineLoaded) {
            timelineLoaded = true;
            void load(true);
        }
    }
    el.append(h('section', { class: 'audit-review' },
        h('header', null, h('small', { class: 'ar-kicker' }, 'JANUS  /  EXECUTION & AUDIT'),
            h('h1', null, '行动复核'), h('p', { class: 'lead' }, '按会话定位一次行动、核验账本与导出记录，或在「流量」子视图检索透明捕获的 HTTP 报文。')),
        h('div', { class: 'ar-subtabs', role: 'tablist', 'aria-label': '执行与审计子视图' }, tabTimeline, tabTraffic, tabDefense),
        timelineHost,
        trafficHost, defenseHost));
    switchTab(activeTab);
    return () => {
        disposed = true;
        ++epoch;
        if (typeof trafficDispose === 'function') {
            trafficDispose();
            trafficDispose = null;
        }
    };
}
