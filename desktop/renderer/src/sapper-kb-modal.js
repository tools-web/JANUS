// 2.6.73：Sapper 离线攻防知识库（56+ 条，融合 N1nEmAn/sapper-v2 MIT）与零 Token 盲点审计弹窗
import { call } from './api.js';
import { clear, debounce, h, icon } from './dom.js';
import { copyText, openDialog, toast } from './ui.js';

const SEV_META = {
    high: { label: '高优先', cls: 'high' },
    medium: { label: '中优先', cls: 'med' },
    low: { label: '低优先', cls: 'low' },
};

const TOPIC_STATUS_LABEL = {
    solved: '已解出',
    flag_open: '待核验 Flag',
    active: '推进中',
    stalled: '已停滞',
    noted: '已记录',
};

function formatEntryForAi(entry) {
    const lines = [
        `参考 Sapper 离线知识库条目 [${entry.id}] ${entry.title}`,
        entry.tags?.length ? `标签：${entry.tags.join(', ')}` : '',
        entry.description ? `摘要：${entry.description}` : '',
        entry.detail ? `\n要点：\n${entry.detail.slice(0, 1200)}` : '',
        entry.commands?.length ? `\n参考命令：\n${entry.commands.slice(0, 6).map(c => `- \`${c}\``).join('\n')}` : '',
    ].filter(Boolean);
    return lines.join('\n') + '\n\n请结合当前目标实际情况核实并调整上述思路：';
}

function formatEntryMarkdown(entry) {
    const out = [
        `# [${entry.id}] ${entry.title}`,
        entry.tags?.length ? `> Tags: ${entry.tags.join(', ')} (${entry.origin === 'user' ? '用户沉淀' : 'sapper-v2 MIT 内置'})` : '',
        '',
        entry.description || '',
    ];
    if (entry.detail) out.push('', '## 方法论与排查细节', entry.detail);
    if (entry.commands?.length) {
        out.push('', '## 参考命令', ...entry.commands.map(c => '```bash\n' + c + '\n```'));
    }
    return out.join('\n').trim() + '\n';
}

export function openSapperKbModal({
    tab = 'kb',
    query = '',
    sessionId = '',
    cwd = '',
    onFillTerminal,
    onInsertPrompt,
    onSendPrompt,
} = {}) {
    let closeDlg = null;
    let closed = false;
    let activeTab = tab === 'blindspot' ? 'blindspot' : 'kb';
    let currentQuery = String(query ?? '').trim();
    let activeTag = '';
    let selectedId = '';
    let kbItems = [];
    let allTags = [];
    let kbTotal = 0;
    let auditData = null;
    let searchSeq = 0;
    let detailSeq = 0;

    const kbCountBadge = h('span', { class: 'skb-badge' }, '…');
    const bsCountBadge = h('span', { class: 'skb-badge' }, '0');
    const tabKbBtn = h('button', {
        type: 'button',
        class: `skb-tab ${activeTab === 'kb' ? 'on' : ''}`,
        onclick: () => switchTab('kb'),
    }, icon('book'), '离线知识库', kbCountBadge);
    const tabBsBtn = h('button', {
        type: 'button',
        class: `skb-tab ${activeTab === 'blindspot' ? 'on' : ''}`,
        onclick: () => switchTab('blindspot'),
    }, icon('shield'), '盲点审计与情报复用', bsCountBadge);
    const tabBar = h('div', { class: 'skb-tabs', role: 'tablist' }, tabKbBtn, tabBsBtn);

    // ─── Tab 1: 离线知识库 ───
    const searchInput = h('input', {
        type: 'search',
        class: 'skb-search-input',
        value: currentQuery,
        placeholder: '搜索 CVE、中间件版本、命令、中文关键词（如 Redis / SSRF / SUID / Shiro / Kerberos / SQLi）…',
    });
    const clearFilterBtn = h('button', {
        type: 'button',
        class: 'btn sm ghost',
        hidden: !currentQuery && !activeTag,
        onclick: () => {
            currentQuery = '';
            activeTag = '';
            searchInput.value = '';
            renderTags();
            void runKbSearch();
        },
    }, '重置筛选');
    const searchRow = h('div', { class: 'skb-search-row' }, searchInput, clearFilterBtn);
    const tagRow = h('div', { class: 'skb-tags' });
    const listPane = h('div', { class: 'skb-list' }, h('div', { class: 'skb-empty' }, '正在加载离线知识库…'));
    const detailPane = h('div', { class: 'skb-detail' }, h('div', { class: 'skb-empty' }, '点击左侧条目查看完整排查思路与现成命令'));
    const splitPane = h('div', { class: 'skb-split' }, listPane, detailPane);
    const kbView = h('div', { class: 'skb-pane', hidden: activeTab !== 'kb' }, searchRow, tagRow, splitPane);

    // ─── Tab 2: 盲点审计 ───
    const bsSummary = h('div', { class: 'skb-bs-summary' });
    const bsBody = h('div', { class: 'skb-bs-body' }, h('div', { class: 'skb-empty' }, '正在扫描当前会话 Notes 与 .janus-graph/…'));
    const copyHandoverBtn = h('button', {
        type: 'button',
        class: 'btn sm ghost',
        disabled: true,
        onclick: () => {
            if (!auditData?.handover) return;
            void copyText(auditData.handover);
            toast('已复制 Sapper 交接简报（Markdown）', 'info', 2000);
        },
    }, '复制交接简报');
    const dispatchAuditorBtn = h('button', {
        type: 'button',
        class: 'btn sm primary',
        disabled: typeof onSendPrompt !== 'function',
        onclick: () => {
            if (typeof onSendPrompt !== 'function') return;
            const brief = auditData?.handover ? `\n\n当前零 Token 审计摘要：\n\`\`\`markdown\n${auditData.handover.slice(0, 2600)}\n\`\`\`` : '';
            const prompt = `请使用 Task 派出只读的 blindspot（盲点审计员）复核当前会话的 Notes、代码/脚本及工作区 .janus-graph/（如存在），按高/中/低优先级指出：未提交候选 Flag、缺少证据的断言或误判死路、获得立足点后未重枚举项、可跨题复用的凭证/手法，以及潜在提示词注入陷阱，并给出下一步最值得执行的动作。${brief}`;
            closeDlg?.();
            onSendPrompt(prompt);
        },
    }, icon('spark'), '派盲点审计员复核');
    const refreshAuditBtn = h('button', {
        type: 'button',
        class: 'btn sm ghost',
        onclick: () => void loadBlindspot(),
    }, '刷新审计');
    const bsToolbar = h('div', { class: 'skb-bs-bar' }, bsSummary, h('div', { class: 'skb-bs-acts' }, refreshAuditBtn, copyHandoverBtn, dispatchAuditorBtn));
    const bsView = h('div', { class: 'skb-pane', hidden: activeTab !== 'blindspot' }, bsToolbar, bsBody);

    function switchTab(next) {
        activeTab = next;
        tabKbBtn.classList.toggle('on', next === 'kb');
        tabBsBtn.classList.toggle('on', next === 'blindspot');
        kbView.hidden = next !== 'kb';
        bsView.hidden = next !== 'blindspot';
        if (next === 'blindspot' && !auditData) {
            void loadBlindspot();
        }
        else if (next === 'kb') {
            setTimeout(() => searchInput.focus(), 20);
        }
    }

    function renderTags() {
        clear(tagRow);
        clearFilterBtn.hidden = !currentQuery && !activeTag;
        const makePill = (label, tagVal, count) => h('button', {
            type: 'button',
            class: `skb-pill ${activeTag === tagVal ? 'on' : ''}`,
            onclick: () => {
                activeTag = activeTag === tagVal ? '' : tagVal;
                renderTags();
                void runKbSearch();
            },
        }, label, count != null ? h('span', { class: 'skb-pill-n' }, String(count)) : null);
        tagRow.append(makePill('全部', '', kbTotal || null));
        for (const t of allTags.slice(0, 24)) {
            tagRow.append(makePill(t.tag, t.tag, t.count));
        }
    }

    function renderKbList() {
        clear(listPane);
        if (!kbItems.length) {
            listPane.append(h('div', { class: 'skb-empty' }, '未找到匹配的离线知识库条目，可换关键词或清空标签筛选。'));
            clear(detailPane);
            detailPane.append(h('div', { class: 'skb-empty' }, '无匹配详情'));
            return;
        }
        for (const it of kbItems) {
            const active = it.id === selectedId;
            const row = h('button', {
                type: 'button',
                class: `skb-item ${active ? 'on' : ''}`,
                onclick: () => void selectEntry(it.id),
            },
            h('div', { class: 'skb-item-top' },
                h('span', { class: `skb-id ${it.origin === 'user' ? 'user' : ''}` }, it.id),
                it.origin === 'user' ? h('span', { class: 'skb-origin' }, '自定义') : null,
                typeof it.score === 'number' && currentQuery ? h('span', { class: 'skb-score' }, `${Math.round(it.score * 100)}%`) : null),
            h('div', { class: 'skb-item-title' }, it.title),
            it.description ? h('div', { class: 'skb-item-desc' }, it.description) : null,
            it.tags?.length ? h('div', { class: 'skb-item-tags' }, ...it.tags.slice(0, 4).map(t => h('span', { class: 'skb-mini-tag' }, t))) : null);
            listPane.append(row);
        }
    }

    async function selectEntry(id) {
        selectedId = id;
        for (const btn of listPane.querySelectorAll('.skb-item')) {
            const idEl = btn.querySelector('.skb-id');
            btn.classList.toggle('on', idEl?.textContent === id);
        }
        const seq = ++detailSeq;
        clear(detailPane);
        detailPane.append(h('div', { class: 'skb-empty' }, '读取条目详情…'));
        try {
            const entry = await call('sapper.kbGet', id);
            if (closed || seq !== detailSeq) return;
            clear(detailPane);
            const headActs = h('div', { class: 'skb-detail-acts' },
                typeof onInsertPrompt === 'function'
                    ? h('button', {
                        type: 'button',
                        class: 'btn sm primary',
                        onclick: () => {
                            onInsertPrompt(formatEntryForAi(entry));
                            closeDlg?.();
                        },
                    }, icon('spark'), '发给 AI 参考')
                    : null,
                h('button', {
                    type: 'button',
                    class: 'btn sm ghost',
                    onclick: () => {
                        void copyText(formatEntryMarkdown(entry));
                        toast(`已复制 [${entry.id}] 完整 Markdown`, 'info', 1800);
                    },
                }, '复制卡片'));
            detailPane.append(
                h('div', { class: 'skb-detail-head' },
                    h('div', { class: 'skb-detail-meta' },
                        h('span', { class: `skb-id ${entry.origin === 'user' ? 'user' : ''}` }, entry.id),
                        h('span', { class: 'skb-meta-src' }, entry.origin === 'user' ? '用户沉淀 (~/.solo/sapper-kb)' : (entry.source || 'N1nEmAn/sapper-v2 · MIT'))),
                    headActs),
                h('h3', { class: 'skb-detail-title' }, entry.title),
                entry.tags?.length
                    ? h('div', { class: 'skb-detail-tags' }, ...entry.tags.map(t => h('button', {
                        type: 'button',
                        class: 'skb-mini-tag clickable',
                        title: `按标签 ${t} 筛选`,
                        onclick: () => {
                            activeTag = t;
                            renderTags();
                            void runKbSearch();
                        },
                    }, t)))
                    : null,
                entry.description ? h('p', { class: 'skb-detail-desc' }, entry.description) : null,
            );
            if (entry.commands?.length) {
                const cmdWrap = h('div', { class: 'skb-cmds' }, h('h4', null, `现成命令 / Payload（${entry.commands.length}）`));
                for (const cmd of entry.commands) {
                    const text = String(cmd ?? '').trim();
                    if (!text) continue;
                    cmdWrap.append(h('div', { class: 'skb-cmd-card' },
                        h('pre', { class: 'skb-cmd-code' }, h('code', null, text)),
                        h('div', { class: 'skb-cmd-btns' },
                            typeof onFillTerminal === 'function'
                                ? h('button', {
                                    type: 'button',
                                    class: 'btn sm ghost',
                                    title: '填入底部内嵌终端（不自动回车）',
                                    onclick: () => {
                                        onFillTerminal(text);
                                        closeDlg?.();
                                    },
                                }, icon('terminal'), '填入终端')
                                : null,
                            h('button', {
                                type: 'button',
                                class: 'btn sm ghost',
                                onclick: () => {
                                    void copyText(text);
                                    toast('已复制命令', 'info', 1500);
                                },
                            }, '复制'))));
                }
                detailPane.append(cmdWrap);
            }
            if (entry.detail) {
                detailPane.append(
                    h('div', { class: 'skb-detail-sec' },
                        h('h4', null, '方法论与排查细节'),
                        h('pre', { class: 'skb-detail-text' }, entry.detail)));
            }
        }
        catch (e) {
            if (closed || seq !== detailSeq) return;
            clear(detailPane);
            detailPane.append(h('div', { class: 'skb-empty' }, `读取失败：${e?.message || String(e)}`));
        }
    }

    async function runKbSearch() {
        const seq = ++searchSeq;
        clearFilterBtn.hidden = !currentQuery && !activeTag;
        try {
            const res = await call('sapper.kbSearch', { query: currentQuery, tag: activeTag, limit: 60 });
            if (closed || seq !== searchSeq) return;
            kbItems = Array.isArray(res?.items) ? res.items : [];
            if (typeof res?.total === 'number') {
                kbTotal = res.total;
                kbCountBadge.textContent = String(kbTotal);
            }
            const keep = kbItems.some(x => x.id === selectedId);
            selectedId = keep ? selectedId : (kbItems[0]?.id || '');
            renderKbList();
            if (selectedId) void selectEntry(selectedId);
        }
        catch (e) {
            if (closed || seq !== searchSeq) return;
            clear(listPane);
            listPane.append(h('div', { class: 'skb-empty' }, `检索失败：${e?.message || String(e)}`));
        }
    }

    async function loadBlindspot() {
        clear(bsBody);
        bsBody.append(h('div', { class: 'skb-empty' }, '正在执行零 Token 盲点与跨题情报审计…'));
        try {
            const data = await call('sapper.blindspot', { sessionId, cwd });
            if (closed) return;
            auditData = data;
            copyHandoverBtn.disabled = !data?.handover;

            const merged = [];
            for (const f of data?.notesAudit?.findings || []) {
                merged.push({
                    source: 'Notes',
                    severity: f.severity || 'low',
                    topic: f.topic || '',
                    title: f.title || f.code,
                    detail: f.detail || '',
                    action: '',
                });
            }
            for (const b of data?.graphAudit?.blindspots || []) {
                merged.push({
                    source: 'Graph',
                    severity: b.severity || 'low',
                    topic: b.topic || '',
                    title: b.kind || 'graph_blindspot',
                    detail: b.message || '',
                    action: b.action || '',
                });
            }
            const ord = { high: 0, medium: 1, low: 2 };
            merged.sort((a, b) => (ord[a.severity] ?? 9) - (ord[b.severity] ?? 9));

            const hi = merged.filter(x => x.severity === 'high').length;
            const md = merged.filter(x => x.severity === 'medium').length;
            const lo = merged.filter(x => x.severity === 'low').length;
            bsCountBadge.textContent = String(merged.length);
            bsCountBadge.classList.toggle('warn', hi > 0);

            clear(bsSummary);
            const tSum = data?.notesAudit?.summary || { topicCount: 0, solvedCount: 0 };
            bsSummary.append(
                h('span', { class: `skb-stat ${hi ? 'high' : ''}` }, `高优先 ${hi}`),
                h('span', { class: `skb-stat ${md ? 'med' : ''}` }, `中优先 ${md}`),
                h('span', { class: 'skb-stat' }, `低优先 ${lo}`),
                h('span', { class: 'skb-stat' }, `笔记 ${data?.noteCount || 0} 条 · 题目 ${tSum.solvedCount}/${tSum.topicCount}`),
                h('span', { class: 'skb-stat' }, data?.graphAudit?.exists
                    ? `.janus-graph: ${data.graphAudit.factCount} 事实 / ${data.graphAudit.intentCount} 意图`
                    : '.janus-graph 未初始化'),
            );

            clear(bsBody);
            if (!merged.length) {
                bsBody.append(h('div', { class: 'skb-bs-ok' },
                    h('strong', null, '当前未检出明显盲点'),
                    h('p', null, sessionId
                        ? '已扫描当前会话 Notes 与工作区 .janus-graph/。多阶段或卡题任务可让 Agent 调用 mcp__sapper-kb__graph_fact / graph_intent，或点右上角「派盲点审计员复核」做深度语义审计。'
                        : '当前在首页未打开会话；进入任意会话后执行 /blindspot 可同时审计会话 Notes 与工作区事实图。')));
            }
            else {
                const list = h('div', { class: 'skb-bs-list' }, h('h4', null, `检出的盲点与建议（${merged.length}）`));
                for (const f of merged) {
                    const sm = SEV_META[f.severity] || SEV_META.low;
                    list.append(h('div', { class: `skb-bs-card sev-${sm.cls}` },
                        h('div', { class: 'skb-bs-head' },
                            h('span', { class: `skb-sev ${sm.cls}` }, sm.label),
                            h('span', { class: 'skb-src-tag' }, f.source),
                            f.topic ? h('span', { class: 'skb-topic-tag' }, `《${f.topic}》`) : null,
                            h('span', { class: 'skb-bs-title' }, f.title)),
                        f.detail ? h('div', { class: 'skb-bs-detail' }, f.detail) : null,
                        f.action ? h('div', { class: 'skb-bs-action' }, `建议：${f.action}`) : null));
                }
                bsBody.append(list);
            }

            const topics = data?.notesAudit?.topics || [];
            if (topics.length) {
                const tbl = h('table', { class: 'skb-table' },
                    h('thead', null, h('tr', null,
                        h('th', null, '题目 / Topic'),
                        h('th', null, '状态'),
                        h('th', null, '事实'),
                        h('th', null, '待测假设'),
                        h('th', null, '已排除'),
                        h('th', null, 'Flag'))),
                    h('tbody', null, ...topics.map(t => h('tr', null,
                        h('td', null, t.topic),
                        h('td', null, h('span', { class: `skb-tstat st-${t.status}` }, TOPIC_STATUS_LABEL[t.status] || t.status)),
                        h('td', null, String(t.factCount)),
                        h('td', null, String(t.openCount)),
                        h('td', null, String(t.ruledOutCount)),
                        h('td', null, String(t.flagCount))))));
                bsBody.append(h('div', { class: 'skb-bs-sec' }, h('h4', null, '题目状态分配表 (Allocation)'), tbl));
            }

            const intel = [
                ...(data?.notesAudit?.transferableIntel || []).map(i => ({ src: 'Notes', kind: i.kind, topic: i.topic, text: i.text })),
                ...(data?.graphAudit?.transferableIntel || []).map(i => ({ src: 'Graph', kind: i.kind, topic: i.fromTopic || 'shared', text: `${i.title} → 可试：${(i.candidateTopics || []).slice(0, 4).join('、')}` })),
            ];
            if (intel.length) {
                bsBody.append(h('div', { class: 'skb-bs-sec' },
                    h('h4', null, `可跨题复用情报（${intel.length}）`),
                    h('div', { class: 'skb-intel-list' }, ...intel.slice(0, 16).map(i =>
                        h('div', { class: 'skb-intel-row' },
                            h('span', { class: 'skb-src-tag' }, `${i.src} · ${i.kind}`),
                            h('span', { class: 'skb-topic-tag' }, `《${i.topic}》`),
                            h('span', { class: 'skb-intel-text' }, i.text))))));
            }
        }
        catch (e) {
            if (closed) return;
            clear(bsBody);
            bsBody.append(h('div', { class: 'skb-empty' }, `盲点审计失败：${e?.message || String(e)}`));
        }
    }

    const debouncedSearch = debounce(() => void runKbSearch(), 140);
    searchInput.addEventListener('input', () => {
        currentQuery = searchInput.value.trim();
        debouncedSearch();
    });

    const foot = h('div', { class: 'skb-foot' },
        h('span', { class: 'skb-attr' }, '内置 56 条离线知识库与三层事实图融合自 N1nEmAn/sapper-v2 (MIT) · Agent 可调 mcp__sapper-kb__kb_add 持续沉淀'),
        h('button', { type: 'button', class: 'btn sm ghost', onclick: () => closeDlg?.() }, icon('x'), '关闭'));

    closeDlg = openDialog({
        title: 'Sapper 离线知识库与盲点审计',
        message: '零模型消耗检索离线实战卡与现成命令，或实时体检当前会话 Notes / .janus-graph 盲点与跨题凭证复用机会。',
        wide: true,
        body: h('div', { class: 'skb-modal' }, tabBar, kbView, bsView, foot),
        onClose: () => { closed = true; },
    });

    // 异步初始化标签、知识库与盲点计数
    void call('sapper.kbTags').then(res => {
        if (closed) return;
        allTags = Array.isArray(res?.tags) ? res.tags : [];
        kbTotal = Number(res?.total) || 0;
        kbCountBadge.textContent = String(kbTotal);
        renderTags();
    }).catch(() => { });
    void runKbSearch();
    void loadBlindspot();
    if (activeTab === 'kb') setTimeout(() => searchInput.focus(), 30);

    return closeDlg;
}
