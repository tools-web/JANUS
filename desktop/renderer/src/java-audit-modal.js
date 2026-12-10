// 2.13.0：Java / Spring / MyBatis 零编译白盒证据审计工作台（15 类预筛 · 调用链 · SHA-256 锚点 · Gap 门禁 · 去偏盲审 · 离线报告）
import { call } from './api.js';
import { clear, fmtTokens, h } from './dom.js';
import { confirmDialog, copyText, errorToast, openDialog, promptDialog, toast } from './ui.js';

const TABS = [
    ['setup', '索引与规划'],
    ['units', '审计单元与路径'],
    ['review', '假设与 Gap 门禁'],
    ['report', '根因合并与报告'],
];

const SEV_COLOR = {
    critical: '#f85149',
    high: '#d29922',
    medium: '#58a6ff',
    low: '#8b949e',
};

const STATUS_LABEL = {
    confirmed: '已确认',
    pending_review: '待复核',
    partial: '存在未闭合 Gap',
    verified_safe: '已核验安全',
    dismissed: '已驳回',
};

function pill(text, tone = '') {
    const border = SEV_COLOR[tone] || (tone === 'ok' ? '#3fb950' : tone === 'warn' ? '#d29922' : tone === 'bad' ? '#f85149' : 'var(--border, #30363d)');
    const color = SEV_COLOR[tone] || (tone === 'ok' ? '#3fb950' : tone === 'warn' ? '#ffa657' : tone === 'bad' ? '#ff7b72' : 'var(--fg-muted, #8b949e)');
    return h('span', {
        style: `display:inline-flex;align-items:center;padding:1px 7px;border-radius:999px;font-size:11px;border:1px solid ${border};color:${color};background:rgba(127,127,127,.08);white-space:nowrap`,
    }, text);
}

function statBox(label, value, sub = '') {
    return h('div', {
        style: 'padding:8px 10px;border-radius:8px;border:1px solid var(--border, #30363d);background:rgba(127,127,127,.05);min-width:96px;flex:1 1 110px',
    },
    h('div', { style: 'font-size:11px;color:var(--fg-muted, #8b949e)' }, label),
    h('div', { style: 'font-size:17px;font-weight:600;margin-top:2px' }, String(value)),
    sub ? h('div', { style: 'font-size:10px;color:var(--fg-muted, #8b949e);margin-top:1px' }, sub) : null);
}

export function openJavaAuditModal(initialLoc = '') {
    let tab = 'setup';
    let loc = String(initialLoc || '').trim();
    let categories = [];
    let selectedSkills = new Set();
    let incremental = true;
    let state = null;
    let mergedFindings = [];
    let jdks = [];
    let busy = false;
    let unitCatFilter = 'all';
    let unitKeyword = '';
    const traceCache = new Map();

    const tabBar = h('div', { style: 'display:flex;gap:6px;flex-wrap:wrap;margin:6px 0 12px;border-bottom:1px solid var(--border, #30363d);padding-bottom:8px' });
    const panel = h('div', { style: 'max-height:64vh;overflow:auto;padding-right:2px;display:flex;flex-direction:column;gap:10px' });
    const root = h('div', { style: 'display:flex;flex-direction:column;gap:4px;min-width:min(820px, 86vw)' }, tabBar, panel);

    async function loadMetaAndState() {
        try {
            const meta = await call('javaAudit.meta');
            categories = Array.isArray(meta?.categories) ? meta.categories : [];
            jdks = Array.isArray(meta?.jdks) ? meta.jdks : [];
            if (!selectedSkills.size)
                categories.forEach(c => selectedSkills.add(c.id));
        }
        catch (e) { errorToast(e); }
        if (loc)
            await refreshState(true);
        render();
    }

    async function refreshState(silent = false) {
        if (!loc) {
            state = null;
            mergedFindings = [];
            return;
        }
        try {
            const res = await call('javaAudit.state', loc);
            state = res?.state || null;
            mergedFindings = Array.isArray(res?.mergedFindings) ? res.mergedFindings : [];
            if (Array.isArray(state?.selectedSkills) && state.selectedSkills.length)
                selectedSkills = new Set(state.selectedSkills);
            traceCache.clear();
        }
        catch (e) {
            if (!silent) errorToast(e);
        }
    }

    async function runScan() {
        if (!loc) return toast('请先填写 Java 源码仓库目录路径', 'warn');
        if (!selectedSkills.size) return toast('请至少勾选 1 个审计类别', 'warn');
        busy = true;
        render();
        try {
            const res = await call('javaAudit.scan', { loc, skills: [...selectedSkills], incremental });
            state = res?.state || null;
            mergedFindings = Array.isArray(res?.mergedFindings) ? res.mergedFindings : [];
            traceCache.clear();
            const n = state?.stats?.totalUnits ?? 0;
            const inc = state?.incremental;
            toast(inc
                ? `索引完成：${n} 个去重单元（复用了 ${inc.reusedHypotheses} 条未变文件假设，失效 ${inc.invalidatedHypotheses} 条）`
                : `零编译索引完成：共生成 ${n} 个去重审计单元`, 'ok');
        }
        catch (e) { errorToast(e); }
        finally {
            busy = false;
            render();
        }
    }

    async function refreshJdks() {
        try {
            const res = await call('javaAudit.discoverJdks');
            jdks = Array.isArray(res?.jdks) ? res.jdks : [];
            toast(`已发现 ${jdks.length} 个本机 JDK（只读扫描）`);
            render();
        }
        catch (e) { errorToast(e); }
    }

    async function resetAudit() {
        if (!loc) return;
        const ok = await confirmDialog({
            title: '重置 Java 审计账本',
            message: `确定清空 ${loc} 下的 .janus-java-audit 索引与假设记录吗？源码文件不会被改动。`,
            okText: '确认重置',
        });
        if (!ok) return;
        try {
            await call('javaAudit.reset', loc);
            state = null;
            mergedFindings = [];
            traceCache.clear();
            toast('已重置审计状态');
            render();
        }
        catch (e) { errorToast(e); }
    }

    function renderSetup() {
        const dirInput = h('input', {
            class: 'input',
            value: loc,
            placeholder: '输入 Java / Spring / MyBatis 源码根目录绝对路径',
            style: 'flex:1 1 320px',
            onInput: (e) => { loc = e.target.value.trim(); },
        });
        const incCheck = h('input', {
            type: 'checkbox',
            checked: incremental,
            onChange: (e) => { incremental = e.target.checked; },
        });
        const controls = h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;align-items:center' },
            dirInput,
            h('button', { class: 'btn primary', disabled: busy, onClick: runScan }, busy ? '索引中…' : '零编译索引'),
            h('button', { class: 'btn', disabled: busy, onClick: async () => { await refreshState(false); render(); } }, '载入已存状态'),
            h('button', { class: 'btn', disabled: busy, onClick: refreshJdks }, '刷新 JDK'),
            h('button', { class: 'btn', disabled: busy || !state, onClick: resetAudit }, '重置状态'),
        );

        const quickBar = h('div', { style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap;font-size:12px' },
            h('strong', null, `15 类漏洞预筛（已选 ${selectedSkills.size}/${categories.length}）`),
            h('button', { class: 'btn sm', onClick: () => { selectedSkills = new Set(categories.map(c => c.id)); render(); } }, '全选'),
            h('button', { class: 'btn sm', onClick: () => { selectedSkills = new Set(categories.filter(c => c.highRisk).map(c => c.id)); render(); } }, '高危 9 类'),
            h('button', { class: 'btn sm', onClick: () => { selectedSkills = new Set(); render(); } }, '清空'),
            h('label', { style: 'margin-left:auto;display:inline-flex;align-items:center;gap:5px;cursor:pointer;color:var(--fg-muted, #8b949e)' },
                incCheck, '增量复用未变文件结论'),
        );

        const grid = h('div', { style: 'display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:6px' },
            ...categories.map(c => h('label', {
                style: 'display:flex;align-items:center;gap:6px;padding:6px 8px;border-radius:6px;border:1px solid var(--border, #30363d);font-size:12px;cursor:pointer;background:rgba(127,127,127,.04)',
            },
            h('input', {
                type: 'checkbox',
                checked: selectedSkills.has(c.id),
                onChange: (e) => {
                    if (e.target.checked) selectedSkills.add(c.id);
                    else selectedSkills.delete(c.id);
                    render();
                },
            }),
            h('span', { style: 'flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap', title: `${c.label} (${c.cwe})` }, c.label),
            pill(c.cwe, c.severity))),
        );

        const blocks = [controls, quickBar, grid];
        if (state?.stats) {
            const st = state.stats;
            blocks.push(h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap' },
                statBox('Java 文件', st.javaFiles, `总扫描 ${st.scannedFiles}`),
                statBox('MyBatis ${}', st.mybatisUnsafeCount, `${st.mybatisMappers} 个 Mapper`),
                statBox('Servlet 折叠', st.collapsedDelegations, 'doGet -> doPost 去重'),
                statBox('可达高危依赖', st.reachableRiskyDeps, `总高危 ${st.riskyDependencies}`),
                statBox('去重审计单元', st.totalUnits, st.hasTenantInterceptor ? '检测到租户拦截器' : '未见租户拦截器'),
                statBox('启发式 Token', `${fmtTokens(st.estTokensLow)}–${fmtTokens(st.estTokensHigh)}`, '仅规划参考'),
            ));
            if (state.incremental) {
                const inc = state.incremental;
                blocks.push(h('div', { style: 'font-size:12px;padding:8px 10px;border-radius:6px;border:1px solid var(--border, #30363d);background:rgba(63,185,80,.08)' },
                    `增量哈希比对：新增 ${inc.added} · 变更 ${inc.changed} · 未变 ${inc.unchanged} · 删除 ${inc.removed} ｜ 复用假设 ${inc.reusedHypotheses} 条，失效重审 ${inc.invalidatedHypotheses} 条`));
            }
            if (Array.isArray(state.dependencies) && state.dependencies.length) {
                blocks.push(h('div', { style: 'font-size:12px;display:flex;flex-direction:column;gap:4px' },
                    h('strong', null, `依赖 × import 可达性（${state.dependencies.length}）`),
                    ...state.dependencies.slice(0, 12).map(d => h('div', {
                        style: 'display:flex;gap:8px;align-items:center;padding:5px 8px;border-radius:6px;border:1px solid var(--border, #30363d);flex-wrap:wrap',
                    },
                    pill(d.reachable ? `代码可达 (${(d.importers || []).length})` : '未见直接 import', d.reachable ? 'high' : 'low'),
                    h('code', { style: 'font-size:11px' }, `${d.coord || d.name || ''}${d.version ? `@${d.version}` : ''}`),
                    h('span', { style: 'color:var(--fg-muted, #8b949e)' }, d.cveHint || ''),
                    d.file ? h('span', { style: 'margin-left:auto;font-size:11px;color:var(--fg-muted, #8b949e)' }, `${d.file}:${d.line || 1}`) : null)),
                ));
            }
        }
        else {
            blocks.push(h('div', { style: 'font-size:12px;color:var(--fg-muted, #8b949e);padding:10px;border:1px dashed var(--border, #30363d);border-radius:8px' },
                '纯本地零编译索引：不执行 mvn / gradle、不改动仓库源码、不发送任何 LLM 请求。索引与验证账本将保存在目标仓库下的 .janus-java-audit/audit-state.json。'));
        }

        blocks.push(h('div', { style: 'font-size:12px;display:flex;flex-direction:column;gap:4px' },
            h('strong', null, `本机 JDK（只读发现：${jdks.length}）`),
            jdks.length
                ? h('div', { style: 'display:flex;flex-direction:column;gap:3px' },
                    ...jdks.map(j => h('div', { style: 'display:flex;gap:8px;align-items:center;font-size:11px;color:var(--fg-muted, #8b949e)' },
                        pill(`JDK ${j.major ?? '?'} (${j.version})`, j.isEnvJavaHome ? 'ok' : ''),
                        h('code', null, j.home),
                        j.vendor ? h('span', null, j.vendor) : null)))
                : h('div', { style: 'font-size:11px;color:var(--fg-muted, #8b949e)' }, '未在常见环境变量或标准安装目录发现 JDK（零编译源码索引不依赖 JDK）。'),
        ));
        clear(panel, ...blocks);
    }

    async function toggleTrace(unit) {
        if (traceCache.has(unit.id)) {
            traceCache.delete(unit.id);
            render();
            return;
        }
        const target = String(unit.sink?.method || unit.title || '').split('#').at(-1) || unit.title;
        try {
            const tr = await call('javaAudit.trace', { loc, target, depth: 3, limit: 25 });
            traceCache.set(unit.id, tr);
            render();
        }
        catch (e) { errorToast(e); }
    }

    async function copyUnitPrompt(unit) {
        try {
            const res = await call('javaAudit.unitPrompt', { loc, unitId: unit.id });
            await copyText(res.prompt);
            toast('已复制单元证据审计提示词，可直接粘贴到对话中执行', 'ok');
        }
        catch (e) { errorToast(e); }
    }

    function renderUnits() {
        if (!state) {
            clear(panel, h('div', { style: 'color:var(--fg-muted, #8b949e);font-size:13px' }, '请先在「索引与规划」页执行零编译索引。'));
            return;
        }
        const units = Array.isArray(state.units) ? state.units : [];
        const byCat = state.stats?.byCategory || {};
        const select = h('select', {
            class: 'input',
            style: 'width:auto;min-width:210px',
            onChange: (e) => { unitCatFilter = e.target.value; render(); },
        },
        h('option', { value: 'all', selected: unitCatFilter === 'all' }, `全部类别 (${units.length})`),
        ...categories.filter(c => byCat[c.id]).map(c => h('option', { value: c.id, selected: unitCatFilter === c.id }, `${c.label} (${byCat[c.id]})`)));

        const countEl = h('span', { style: 'font-size:11px;color:var(--fg-muted, #8b949e)' });
        const listEl = h('div', { style: 'display:flex;flex-direction:column;gap:8px' });
        const renderList = () => {
            const filtered = units.filter(u => {
                if (unitCatFilter !== 'all' && u.category !== unitCatFilter) return false;
                if (!unitKeyword) return true;
                const hay = `${u.title} ${u.file} ${u.entry?.route || ''} ${u.sink?.rule || ''} ${u.sink?.method || ''}`.toLowerCase();
                return hay.includes(unitKeyword);
            });
            countEl.textContent = `显示 ${Math.min(filtered.length, 80)} / ${filtered.length}`;
            const cards = filtered.slice(0, 80).map(u => {
                const tr = traceCache.get(u.id);
                return h('div', {
                    style: 'padding:9px 10px;border-radius:8px;border:1px solid var(--border, #30363d);background:rgba(127,127,127,.04);display:flex;flex-direction:column;gap:6px;font-size:12px',
                },
                h('div', { style: 'display:flex;gap:6px;align-items:center;flex-wrap:wrap' },
                    pill(String(u.severity || 'medium').toUpperCase(), u.severity),
                    pill(u.cwe || u.category),
                    h('strong', { style: 'flex:1;min-width:180px' }, u.title),
                    h('button', { class: 'btn sm', onClick: () => void toggleTrace(u) }, tr ? '收起调用链' : '调用链'),
                    h('button', { class: 'btn sm', onClick: () => void copyUnitPrompt(u) }, '复查提示词'),
                ),
                h('div', { style: 'display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;font-size:11px' },
                    h('div', null,
                        h('div', { style: 'color:var(--fg-muted, #8b949e)' }, '入口'),
                        h('div', { style: 'word-break:break-all' }, u.entry ? `${u.entry.route} (${u.entry.kind})` : '未直连入口')),
                    h('div', null,
                        h('div', { style: 'color:var(--fg-muted, #8b949e)' }, '调用链'),
                        h('code', { style: 'font-size:10.5px;word-break:break-all' }, (u.callChain || []).slice(0, 4).join(' -> ') || '-')),
                    h('div', null,
                        h('div', { style: 'color:var(--fg-muted, #8b949e)' }, 'Sink · XML'),
                        h('code', { style: 'font-size:10.5px;word-break:break-all' }, `${u.sink?.file || u.file}:${u.sink?.line || u.line}`),
                        u.sink?.note ? h('div', { style: 'color:#3fb950' }, u.sink.note) : null),
                    h('div', null,
                        h('div', { style: 'color:var(--fg-muted, #8b949e)' }, '优先级与模式'),
                        h('div', null, `P${u.priority ?? 0} · ${u.mode || 'sink'}`)),
                ),
                tr ? h('div', { style: 'padding:7px 8px;border-radius:6px;background:rgba(0,0,0,.22);font-size:11px;display:flex;flex-direction:column;gap:3px' },
                    h('div', null, `匹配方法：${(tr.matched || []).map(m => `${m.fqn}#${m.name}:${m.startLine}`).join('；') || '无'}`),
                    h('div', null, `上游调用者 (${(tr.callers || []).length})：${(tr.callers || []).slice(0, 8).map(c => `${c.caller} (d${c.depth})`).join(' ← ') || '无'}`),
                    h('div', null, `下游被调 (${(tr.callees || []).length})：${(tr.callees || []).slice(0, 12).map(c => c.callee).join(', ') || '无'}`),
                    tr.mybatis?.length ? h('div', { style: 'color:#ffa657' }, `关联 MyBatis \${}：${tr.mybatis.map(x => `${x.statementId} (${x.file}:${x.line})`).join('；')}`) : null,
                ) : null);
            });
            clear(listEl, ...(cards.length ? cards : [h('div', { style: 'color:var(--fg-muted, #8b949e);font-size:12px' }, '当前筛选条件下无审计单元。')]));
        };
        const kwInput = h('input', {
            class: 'input',
            value: unitKeyword,
            placeholder: '按路由 / 文件 / 方法 / Sink 筛选…',
            style: 'flex:1 1 220px',
            onInput: (e) => { unitKeyword = e.target.value.trim().toLowerCase(); renderList(); },
        });
        renderList();
        clear(panel,
            h('div', { style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap' }, select, kwInput, countEl),
            listEl,
        );
    }

    async function handleResolveGap(hyp, gap, status) {
        const reason = await promptDialog({
            title: status === 'waived' ? `豁免 Gap ${gap.id}` : `解决 Gap ${gap.id}`,
            message: `${gap.text} — 必须填写留痕原因，所有 Gap 闭合后才允许将假设确认（confirmed）。`,
            placeholder: '例如：已核对 SecurityConfig.java:42，该路由纳入 permitAll()',
        });
        if (!reason || !reason.trim()) return;
        try {
            await call('javaAudit.resolveGap', { loc, hypId: hyp.id, gapId: gap.id, status, reason: reason.trim() });
            await refreshState(true);
            toast(`已${status === 'waived' ? '豁免' : '解决'} ${gap.id}`, 'ok');
            render();
        }
        catch (e) { errorToast(e); }
    }

    async function handleSetVerdict(hyp, verdict) {
        try {
            await call('javaAudit.setVerdict', { loc, hypId: hyp.id, verdict, reason: `工作台人工裁决：${verdict}` });
            await refreshState(true);
            toast(`${hyp.id} 状态已更新为 ${STATUS_LABEL[verdict] || verdict}`, 'ok');
            render();
        }
        catch (e) { errorToast(e); }
    }

    async function handleCopyChallenge(hyp) {
        try {
            const res = await call('javaAudit.challengePrompt', { loc, hypId: hyp.id });
            await copyText(res.prompt);
            toast('已复制去偏盲审提示词（已剥离主观摘要与置信度，仅保留代码锚点与哈希）', 'ok');
        }
        catch (e) { errorToast(e); }
    }

    function renderReview() {
        const hyps = Array.isArray(state?.hypotheses) ? state.hypotheses : [];
        if (!hyps.length) {
            clear(panel, h('div', { style: 'font-size:12px;color:var(--fg-muted, #8b949e);padding:12px;border:1px dashed var(--border, #30363d);border-radius:8px' },
                '暂无已登记的漏洞假设。可先在「审计单元与路径」复制复查提示词，让 Agent 通过 MCP 工具 java_verify_anchor 核验代码行与 SHA-256 后写入账本；未闭合 Gap 的假设会被硬门禁阻断，不能直接标记为 confirmed。'));
            return;
        }
        clear(panel, ...hyps.map(hyp => {
            const openGaps = (hyp.gaps || []).filter(g => g.status === 'open');
            const stTone = hyp.status === 'confirmed' ? 'bad' : (hyp.status === 'dismissed' || hyp.status === 'verified_safe') ? 'ok' : openGaps.length ? 'warn' : '';
            return h('div', {
                style: 'padding:10px;border-radius:8px;border:1px solid var(--border, #30363d);background:rgba(127,127,127,.04);display:flex;flex-direction:column;gap:7px;font-size:12px',
            },
            h('div', { style: 'display:flex;gap:6px;align-items:center;flex-wrap:wrap' },
                pill(hyp.id),
                pill(String(hyp.severity || 'medium').toUpperCase(), hyp.severity),
                pill(STATUS_LABEL[hyp.status] || hyp.status, stTone),
                hyp.challenge?.verdict ? pill(`盲审：${hyp.challenge.verdict}`, hyp.challenge.verdict === 'corroborated' ? 'bad' : 'ok') : null,
                hyp.inheritedFromScan ? pill('增量复用', 'ok') : null,
                h('strong', { style: 'flex:1;min-width:160px' }, hyp.title),
            ),
            h('div', { style: 'font-size:11px;color:var(--fg-muted, #8b949e);display:flex;gap:8px;flex-wrap:wrap' },
                h('span', null, `Sink: ${hyp.sinkFile}:${hyp.sinkLine}`),
                hyp.entryRoute ? h('span', null, `入口: ${hyp.entryRoute}`) : null,
                hyp.toolCallId ? h('span', null, `toolCallId: ${hyp.toolCallId}`) : null,
            ),
            h('div', { style: 'display:flex;gap:5px;flex-wrap:wrap' },
                ...(hyp.anchors || []).map(a => pill(`${a.file}:${a.startLine}-${a.endLine} [${String(a.sha256 || '').slice(0, 8)}]`, 'ok'))),
            (hyp.gaps || []).length ? h('div', { style: 'display:flex;flex-direction:column;gap:4px;padding-top:2px' },
                h('div', { style: 'font-size:11px;font-weight:600' }, `验证缺口 Gap（未闭合 ${openGaps.length}/${hyp.gaps.length}）`),
                ...hyp.gaps.map(g => h('div', {
                    style: 'display:flex;gap:6px;align-items:center;flex-wrap:wrap;padding:4px 7px;border-radius:6px;border:1px solid var(--border, #30363d);font-size:11px',
                },
                pill(`${g.id} · ${g.status}`, g.status === 'open' ? 'warn' : 'ok'),
                h('span', { style: 'flex:1' }, g.text),
                g.reason ? h('span', { style: 'color:var(--fg-muted, #8b949e)' }, `理由：${g.reason}`) : null,
                g.status === 'open' ? h('button', { class: 'btn sm', onClick: () => void handleResolveGap(hyp, g, 'resolved') }, '解决') : null,
                g.status === 'open' ? h('button', { class: 'btn sm', onClick: () => void handleResolveGap(hyp, g, 'waived') }, '豁免') : null)),
            ) : null,
            h('div', { style: 'display:flex;gap:6px;flex-wrap:wrap;padding-top:2px' },
                h('button', { class: 'btn sm', onClick: () => void handleCopyChallenge(hyp) }, '复制盲审提示词'),
                h('button', { class: 'btn sm primary', onClick: () => void handleSetVerdict(hyp, 'confirmed') }, openGaps.length ? `确认（受 ${openGaps.length} Gap 阻断）` : '确认漏洞'),
                h('button', { class: 'btn sm', onClick: () => void handleSetVerdict(hyp, 'verified_safe') }, '标记安全'),
                h('button', { class: 'btn sm', onClick: () => void handleSetVerdict(hyp, 'dismissed') }, '驳回'),
            ));
        }));
    }

    async function doExport(format, copyOnly = false) {
        try {
            const res = await call('javaAudit.exportReport', { loc, format, writeToDisk: !copyOnly });
            if (copyOnly) {
                await copyText(res.content);
                toast(`已复制 ${format.toUpperCase()} 报告（${res.mergedCount} 条根因）`, 'ok');
            }
            else {
                toast(`已导出 ${format.toUpperCase()} 报告：${res.filePath}`, 'ok', 4800);
            }
        }
        catch (e) { errorToast(e); }
    }

    function renderReport() {
        const actions = h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap' },
            h('button', { class: 'btn primary', disabled: !state, onClick: () => void doExport('html', false) }, '导出离线 HTML'),
            h('button', { class: 'btn', disabled: !state, onClick: () => void doExport('markdown', false) }, '导出 Markdown'),
            h('button', { class: 'btn', disabled: !state, onClick: () => void doExport('json', false) }, '导出 JSON'),
            h('button', { class: 'btn', disabled: !state, onClick: () => void doExport('markdown', true) }, '复制 Markdown'),
        );
        const rows = mergedFindings.length
            ? mergedFindings.map(f => h('div', {
                style: 'padding:9px 10px;border-radius:8px;border:1px solid var(--border, #30363d);background:rgba(127,127,127,.04);display:flex;flex-direction:column;gap:4px;font-size:12px',
            },
            h('div', { style: 'display:flex;gap:6px;align-items:center;flex-wrap:wrap' },
                pill(String(f.severity || 'medium').toUpperCase(), f.severity),
                pill(STATUS_LABEL[f.status] || f.status, f.status === 'confirmed' ? 'bad' : f.status === 'partial' ? 'warn' : 'ok'),
                h('strong', null, f.title),
                h('span', { style: 'margin-left:auto;font-size:11px;color:var(--fg-muted, #8b949e)' }, `合并 ${f.hypothesisIds.length} 条假设`),
            ),
            h('div', { style: 'font-size:11px;color:var(--fg-muted, #8b949e)' },
                `根因：${f.sinkFile}:${f.sinkLine} ｜ 类别：${f.category} (${f.cwe || '-'}) ｜ 入口：${f.entryRoutes.join(', ') || '待关联'} ｜ 锚点：${(f.anchors || []).length} ｜ 盲审：${f.challengeVerdict || '未盲审'} ｜ 未闭合 Gap：${f.openGaps}`)))
            : [h('div', { style: 'font-size:12px;color:var(--fg-muted, #8b949e)' }, '暂无根因合并记录（仍可导出仅含零编译统计概览的离线报告）。')];
        clear(panel, actions, ...rows);
    }

    function render() {
        clear(tabBar, ...TABS.map(([id, label]) => {
            const count = id === 'units' ? (state?.units?.length ?? 0)
                : id === 'review' ? (state?.hypotheses?.length ?? 0)
                    : id === 'report' ? mergedFindings.length : null;
            return h('button', {
                class: `btn sm ${tab === id ? 'primary' : ''}`,
                onClick: () => { tab = id; render(); },
            }, count !== null ? `${label} (${count})` : label);
        }));
        if (tab === 'setup') renderSetup();
        else if (tab === 'units') renderUnits();
        else if (tab === 'review') renderReview();
        else renderReport();
    }

    openDialog({
        title: 'Java 白盒代码审计工作台（/java-audit）',
        message: '零编译 15 类预筛 · Servlet 委派折叠 · MyBatis ${} 映射 · SHA-256 锚点与 Gap 硬门禁 · 去偏盲审',
        wide: true,
        body: root,
    });
    render();
    void loadMetaAndState();
}
