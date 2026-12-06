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

const KB_STATUS_META = {
    candidate: { label: '候选经验', cls: 'cand' },
    active: { label: '已验证可用', cls: 'ok' },
    caution: { label: '存疑/注意', cls: 'warn' },
    retracted: { label: '已撤回', cls: 'bad' },
};

const PERSP_META = {
    explore: { label: '常规探索', cls: 'exp' },
    bizlogic: { label: '业务逻辑', cls: 'biz' },
    counter: { label: '反向假设', cls: 'cnt' },
};

const FINDING_STATUS_META = {
    draft: { label: '待独立复核', cls: 'med' },
    needs_evidence: { label: '需补证/重核', cls: 'med' },
    verified: { label: '已独立验证', cls: 'ok' },
    not_reproduced: { label: '未复现', cls: 'low' },
    invalidated: { label: '已失效', cls: 'high' },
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
    let activeTab = tab === 'blindspot' ? 'blindspot' : tab === 'reasoning' ? 'reasoning' : 'kb';
    let currentQuery = String(query ?? '').trim();
    let activeTag = '';
    let includeRetracted = false;
    let addFormOpen = false;
    let selectedId = '';
    let kbItems = [];
    let allTags = [];
    let kbTotal = 0;
    let auditData = null;
    let reasoningData = null;
    let searchSeq = 0;
    let detailSeq = 0;

    const kbCountBadge = h('span', { class: 'skb-badge' }, '…');
    const bsCountBadge = h('span', { class: 'skb-badge' }, '0');
    const rsCountBadge = h('span', { class: 'skb-badge' }, '0');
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
    const tabRsBtn = h('button', {
        type: 'button',
        class: `skb-tab ${activeTab === 'reasoning' ? 'on' : ''}`,
        onclick: () => switchTab('reasoning'),
    }, icon('target'), '推理验证与调度', rsCountBadge);
    const tabBar = h('div', { class: 'skb-tabs', role: 'tablist' }, tabKbBtn, tabBsBtn, tabRsBtn);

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
    const retractedToggle = h('input', { type: 'checkbox', onchange: () => {
        includeRetracted = retractedToggle.checked;
        void runKbSearch();
    } });
    const retractedLbl = h('label', { class: 'skb-toggle', title: '显示因矛盾或来源事实失效而被撤回的用户经验条目' }, retractedToggle, '含已撤回');
    const toggleAddBtn = h('button', {
        type: 'button',
        class: 'btn sm ghost',
        onclick: () => {
            addFormOpen = !addFormOpen;
            addForm.hidden = !addFormOpen;
            if (addFormOpen) setTimeout(() => addTitle.focus(), 20);
        },
    }, '+ 新增经验');
    const searchRow = h('div', { class: 'skb-search-row' }, searchInput, retractedLbl, toggleAddBtn, clearFilterBtn);
    const addTitle = h('input', { class: 'skb-search-input', placeholder: '标题（必填，如：Spring Cloud Gateway SpEL 检测）' });
    const addTags = h('input', { class: 'skb-search-input', placeholder: '标签（逗号分隔，小写字母/数字，如：web, cve, spring）' });
    const addDesc = h('input', { class: 'skb-search-input', placeholder: '一句话摘要' });
    const addPre = h('input', { class: 'skb-search-input', placeholder: '适用前提（可选，分号/逗号分隔，如：暴露 /actuator/gateway）' });
    const addCmds = h('textarea', { class: 'skb-ta mono', rows: 2, placeholder: '现成命令模板（可选，每行一条，切勿填写真实密钥）' });
    const addDetail = h('textarea', { class: 'skb-ta', rows: 3, placeholder: '详细方法论、绕过条件与注意事项（可选）' });
    const addSaveBtn = h('button', {
        type: 'button',
        class: 'btn sm primary',
        onclick: async () => {
            const title = addTitle.value.trim();
            if (!title) return toast('请填写经验标题');
            const tags = addTags.value.split(/[,，\s]+/).map(x => x.trim().toLowerCase()).filter(Boolean);
            const preconditions = addPre.value.split(/[;；,，]+/).map(x => x.trim()).filter(Boolean);
            const commands = addCmds.value.split(/\r?\n/).map(x => x.trim()).filter(Boolean);
            addSaveBtn.disabled = true;
            try {
                const created = await call('sapper.kbAdd', {
                    title,
                    tags,
                    description: addDesc.value.trim(),
                    preconditions,
                    commands,
                    detail: addDetail.value.trim(),
                    source: 'desktop-manual',
                });
                addTitle.value = '';
                addTags.value = '';
                addDesc.value = '';
                addPre.value = '';
                addCmds.value = '';
                addDetail.value = '';
                addFormOpen = false;
                addForm.hidden = true;
                selectedId = created.id;
                toast(`已保存自定义经验 [${created.id}] 到 ~/.solo/sapper-kb/`, 'info', 2600);
                void call('sapper.kbTags').then(res => {
                    if (closed) return;
                    allTags = Array.isArray(res?.tags) ? res.tags : [];
                    kbTotal = Number(res?.total) || 0;
                    kbCountBadge.textContent = String(kbTotal);
                    renderTags();
                }).catch(() => { });
                await runKbSearch();
                await selectEntry(created.id);
            }
            catch (e) {
                toast(`保存失败：${e?.message || String(e)}`, 'error', 3600);
            }
            finally {
                addSaveBtn.disabled = false;
            }
        },
    }, '保存到离线知识库');
    const addForm = h('div', { class: 'skb-add-form', hidden: true },
        h('div', { class: 'skb-add-grid' }, addTitle, addTags, addDesc, addPre),
        addCmds,
        addDetail,
        h('div', { class: 'skb-add-acts' },
            h('span', { class: 'skb-attr' }, '持久化到 ~/.solo/sapper-kb/entries/（默认标为候选经验，可用下方反馈按钮升级或撤回）'),
            h('button', { type: 'button', class: 'btn sm ghost', onclick: () => { addFormOpen = false; addForm.hidden = true; } }, '取消'),
            addSaveBtn));
    const tagRow = h('div', { class: 'skb-tags' });
    const listPane = h('div', { class: 'skb-list' }, h('div', { class: 'skb-empty' }, '正在加载离线知识库…'));
    const detailPane = h('div', { class: 'skb-detail' }, h('div', { class: 'skb-empty' }, '点击左侧条目查看完整排查思路与现成命令'));
    const splitPane = h('div', { class: 'skb-split' }, listPane, detailPane);
    const kbView = h('div', { class: 'skb-pane', hidden: activeTab !== 'kb' }, searchRow, addForm, tagRow, splitPane);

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

    // ─── Tab 3: 推理验证与调度（可修订证据图 / 能力依赖 / 评分队列 / 独立三元组复核） ───
    const rsSummary = h('div', { class: 'skb-bs-summary' });
    const rsBody = h('div', { class: 'skb-bs-body' }, h('div', { class: 'skb-empty' }, '正在加载能力表、多视角调度队列与发现复核状态…'));
    const refreshRsBtn = h('button', {
        type: 'button',
        class: 'btn sm ghost',
        onclick: () => void loadReasoning(),
    }, '刷新状态');
    const dispatchBizBtn = h('button', {
        type: 'button',
        class: 'btn sm ghost',
        disabled: typeof onSendPrompt !== 'function',
        onclick: () => {
            if (typeof onSendPrompt !== 'function') return;
            closeDlg?.();
            onSendPrompt('请使用 Task 派出 bizlogic（业务建模师）梳理当前目标的角色/租户边界、对象归属（IDOR/BOLA）与状态机不变量，登记 mcp__sapper-kb__graph_capability 并提交 perspective="bizlogic" 的待验证意图（附停止条件）。');
        },
    }, '派业务建模师');
    const dispatchCounterBtn = h('button', {
        type: 'button',
        class: 'btn sm primary',
        disabled: typeof onSendPrompt !== 'function',
        onclick: () => {
            if (typeof onSendPrompt !== 'function') return;
            closeDlg?.();
            onSendPrompt('请使用 Task 派出只读的 counter（反向规划师），针对当前主流判断独立提出 2–4 条相反假设、显式可证伪条件（falsify_condition）与负对照实验设计，排查确认偏误与同上下文矛盾事实。');
        },
    }, icon('spark'), '派反向规划师');
    const rsToolbar = h('div', { class: 'skb-bs-bar' }, rsSummary, h('div', { class: 'skb-bs-acts' }, refreshRsBtn, dispatchBizBtn, dispatchCounterBtn));
    const rsView = h('div', { class: 'skb-pane', hidden: activeTab !== 'reasoning' }, rsToolbar, rsBody);

    function switchTab(next) {
        activeTab = next;
        tabKbBtn.classList.toggle('on', next === 'kb');
        tabBsBtn.classList.toggle('on', next === 'blindspot');
        tabRsBtn.classList.toggle('on', next === 'reasoning');
        kbView.hidden = next !== 'kb';
        bsView.hidden = next !== 'blindspot';
        rsView.hidden = next !== 'reasoning';
        if (next === 'blindspot' && !auditData) {
            void loadBlindspot();
        }
        else if (next === 'reasoning' && !reasoningData) {
            void loadReasoning();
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
                it.origin === 'user' && it.status && it.status !== 'active' && KB_STATUS_META[it.status]
                    ? h('span', { class: `skb-r-kbst ${KB_STATUS_META[it.status].cls}` }, KB_STATUS_META[it.status].label)
                    : null,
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
            if (entry.origin === 'user') {
                const km = KB_STATUS_META[entry.status || 'active'] || KB_STATUS_META.active;
                const sendFb = async (opts, okMsg) => {
                    try {
                        await call('sapper.kbFeedback', { id: entry.id, ...opts });
                        toast(okMsg, 'info', 2000);
                        await runKbSearch();
                        if (includeRetracted || !opts.retract) await selectEntry(entry.id);
                    }
                    catch (e) {
                        toast(`更新反馈失败：${e?.message || String(e)}`, 'error', 3000);
                    }
                };
                const fbBar = h('div', { class: 'skb-fb-bar' },
                    h('span', { class: 'skb-attr' }, '经验反馈：'),
                    h('button', { type: 'button', class: 'btn sm ghost', onclick: () => void sendFb({ outcome: 'effective' }, `[${entry.id}] 已记为有效`) }, '有效'),
                    h('button', { type: 'button', class: 'btn sm ghost', onclick: () => void sendFb({ outcome: 'doubtful' }, `[${entry.id}] 已记为存疑（降权）`) }, '存疑'),
                    h('button', { type: 'button', class: 'btn sm ghost', onclick: () => void sendFb({ outcome: 'contradicted' }, `[${entry.id}] 已记为矛盾`) }, '矛盾'),
                    entry.status !== 'retracted'
                        ? h('button', { type: 'button', class: 'btn sm ghost skb-r-bad', onclick: () => void sendFb({ retract: true, retractReason: '桌面端手动撤回' }, `[${entry.id}] 已撤回`) }, '撤回')
                        : null);
                const provBox = h('div', { class: 'skb-r-prov' },
                    h('div', { class: 'skb-bs-head' },
                        h('span', { class: `skb-r-kbst ${km.cls}` }, km.label),
                        entry.provenance?.evidenceRefs?.length
                            ? h('span', { class: 'skb-src-tag' }, `证据引用: ${entry.provenance.evidenceRefs.join(', ')}`)
                            : null,
                        entry.feedback?.length
                            ? h('span', { class: 'skb-src-tag' }, `反馈 ${entry.feedback.length} 条`)
                            : null),
                    entry.retractReason ? h('div', { class: 'skb-bs-detail' }, `撤回原因：${entry.retractReason}`) : null,
                    entry.preconditions?.length ? h('div', { class: 'skb-bs-detail' }, `适用前提：${entry.preconditions.join('；')}`) : null,
                    fbBar);
                detailPane.append(provBox);
            }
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
            const res = await call('sapper.kbSearch', { query: currentQuery, tag: activeTag, includeRetracted, limit: 60 });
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

    async function loadReasoning() {
        clear(rsBody);
        rsBody.append(h('div', { class: 'skb-empty' }, '正在读取 .janus-graph/ 能力依赖、评分队列与独立复核闭环…'));
        try {
            const data = await call('sapper.reasoning', { sessionId, cwd });
            if (closed) return;
            reasoningData = data;
            const cov = data?.coverage || {};
            const fs = cov.findingStats || { total: 0, verified: 0, pending: 0 };
            const sch = data?.schedule || { ranked: [], blocked: [] };
            const pendingCount = (fs.pending || 0) + (sch.blocked?.length || 0) + (data?.contradictions?.length || 0);
            rsCountBadge.textContent = String((sch.ranked?.length || 0) + (fs.total || 0));
            rsCountBadge.classList.toggle('warn', (data?.contradictions?.length || 0) > 0 || (fs.pending || 0) > 0);

            clear(rsSummary);
            const pc = cov.perspectiveCounts || { explore: 0, bizlogic: 0, counter: 0 };
            rsSummary.append(
                h('span', { class: 'skb-stat' }, `能力 ${cov.activeCapCount || 0} 活跃 / ${cov.revokedCapCount || 0} 失效`),
                h('span', { class: `skb-stat ${fs.pending ? 'med' : ''}` }, `发现 ${fs.verified || 0} 已验证 / ${fs.pending || 0} 待复核`),
                h('span', { class: `skb-stat ${(data?.contradictions?.length || 0) ? 'high' : ''}` }, `矛盾 ${data?.contradictions?.length || 0}`),
                h('span', { class: 'skb-stat' }, `视角 探${pc.explore} · 业${pc.bizlogic} · 反${pc.counter}`),
            );

            clear(rsBody);
            if (!data?.exists) {
                rsBody.append(h('div', { class: 'skb-bs-ok' },
                    h('strong', null, '当前工作区尚未初始化 .janus-graph/ 推理图'),
                    h('p', null, '可发送 /bizlogic、/counter 或让 Agent 调用 mcp__sapper-kb__graph_fact / graph_capability / graph_intent / graph_finding 建立可修订的版本化证据图。所有数据 100% 本地保存在工作区 .janus-graph/，无任何外传。')));
                return;
            }

            if (sch.caveat) {
                rsBody.append(h('div', { class: 'skb-r-note' }, sch.caveat));
            }

            // 1. 发现与独立三元组复核闭环
            const findings = Array.isArray(data.findings) ? data.findings : [];
            const fSec = h('div', { class: 'skb-bs-sec' }, h('h4', null, `发现与独立复核闭环（${findings.length}）`));
            if (!findings.length) {
                fSec.append(h('div', { class: 'skb-r-muted' }, '暂无登记发现；使用 graph_finding 登记候选发现后，需经不同意图采集「基线 + 证明 + 负对照」三元组方可标为 verified（禁止自证）。'));
            }
            else {
                const fl = h('div', { class: 'skb-bs-list' });
                for (const d of findings) {
                    const fm = FINDING_STATUS_META[d.status] || FINDING_STATUS_META.draft;
                    const v = d.verification || {};
                    fl.append(h('div', { class: `skb-bs-card sev-${fm.cls === 'ok' ? 'low' : fm.cls}` },
                        h('div', { class: 'skb-bs-head' },
                            h('span', { class: 'skb-id' }, d.id),
                            h('span', { class: `skb-sev ${fm.cls === 'ok' ? 'ok' : fm.cls}` }, fm.label),
                            h('span', { class: 'skb-src-tag' }, String(d.severity || 'medium').toUpperCase()),
                            d.topic ? h('span', { class: 'skb-topic-tag' }, `《${d.topic}》`) : null,
                            h('span', { class: 'skb-bs-title' }, d.title),
                            typeof onSendPrompt === 'function' && (d.status === 'draft' || d.status === 'needs_evidence')
                                ? h('button', {
                                    type: 'button',
                                    class: 'btn sm ghost skb-r-right',
                                    onclick: () => {
                                        closeDlg?.();
                                        onSendPrompt(`请对候选发现 [${d.id}] "${d.title}" 执行独立复核：1) 新建一条不同于 ${d.originIntentId || '原发现'} 的复核意图；2) 独立采集三条互异且有效的事实——正常基线（baseline）、新鲜复现证明（禁止复用 ${d.originFactId || '原发现事实'}）、负对照边界（negative control）；3) 调用 mcp__sapper-kb__graph_verify_finding 写入最终结论。`);
                                    },
                                }, '派独立复核')
                                : null),
                        d.summary ? h('div', { class: 'skb-bs-detail' }, d.summary) : null,
                        h('div', { class: 'skb-r-triad' },
                            h('span', { class: `skb-r-chip ${v.baselineFactId ? 'on' : ''}` }, `基线: ${v.baselineFactId || '缺'}`),
                            h('span', { class: `skb-r-chip ${v.proofFactId ? 'on' : ''}` }, `证明: ${v.proofFactId || '缺'}`),
                            h('span', { class: `skb-r-chip ${v.negativeControlFactId ? 'on' : ''}` }, `负对照: ${v.negativeControlFactId || '缺'}`),
                            v.verifierIntentId ? h('span', { class: 'skb-src-tag' }, `复核意图: ${v.verifierIntentId}`) : null,
                            d.needsRecheck ? h('span', { class: 'skb-sev high' }, `待重核: ${d.recheckReason || '上游修订'}`) : null)));
                }
                fSec.append(fl);
            }
            rsBody.append(fSec);

            // 2. 探索价值 vs 执行成本调度队列
            const qAll = [...(sch.ranked || []), ...(sch.blocked || [])];
            const qSec = h('div', { class: 'skb-bs-sec' },
                h('h4', null, `探索价值-成本调度队列（就绪 ${sch.ranked?.length || 0} · 阻塞 ${sch.blocked?.length || 0}）`));
            if (!qAll.length) {
                qSec.append(h('div', { class: 'skb-r-muted' }, '暂无待执行或挂起意图。'));
            }
            else {
                const ql = h('div', { class: 'skb-bs-list' });
                for (const it of qAll.slice(0, 24)) {
                    const pm = PERSP_META[it.perspective] || PERSP_META.explore;
                    ql.append(h('div', { class: `skb-bs-card ${it.ready ? (it.needsRecheck ? 'sev-med' : 'sev-low') : 'sev-high'}` },
                        h('div', { class: 'skb-bs-head' },
                            h('span', { class: 'skb-id' }, it.id),
                            h('span', { class: `skb-r-persp ${pm.cls}` }, pm.label),
                            h('span', { class: 'skb-src-tag' }, it.status),
                            it.topic ? h('span', { class: 'skb-topic-tag' }, `《${it.topic}》`) : null,
                            h('span', { class: 'skb-bs-title' }, it.title),
                            h('span', { class: 'skb-r-score' }, `${it.score >= 0 ? '+' : ''}${it.score}`)),
                        !it.ready && it.blockedReasons?.length
                            ? h('div', { class: 'skb-bs-detail skb-r-bad' }, `已阻塞：${it.blockedReasons.join('；')}`)
                            : null,
                        it.falsifyCondition
                            ? h('div', { class: 'skb-bs-detail' }, `证伪条件：${it.falsifyCondition}`)
                            : null,
                        it.factors?.length
                            ? h('div', { class: 'skb-r-factors' }, ...it.factors.map(f =>
                                h('span', { class: `skb-r-fac ${f.delta > 0 ? 'pos' : 'neg'}` }, `${f.label} ${f.delta > 0 ? '+' : ''}${f.delta}`)))
                            : null));
                }
                qSec.append(ql);
            }
            rsBody.append(qSec);

            // 3. 能力依赖注册表
            const caps = Array.isArray(data.capabilities) ? data.capabilities : [];
            if (caps.length) {
                const tbl = h('table', { class: 'skb-table' },
                    h('thead', null, h('tr', null,
                        h('th', null, 'ID'),
                        h('th', null, '能力名'),
                        h('th', null, '类型'),
                        h('th', null, '主体'),
                        h('th', null, '版本'),
                        h('th', null, '来源事实'),
                        h('th', null, '状态'))),
                    h('tbody', null, ...caps.map(c => h('tr', null,
                        h('td', null, c.id),
                        h('td', null, c.name),
                        h('td', null, c.kind || 'auth'),
                        h('td', null, c.principal || '—'),
                        h('td', null, `v${c.version || 1}`),
                        h('td', null, c.factId ? `${c.factId}@v${c.factVersion || 1}` : '—'),
                        h('td', null, h('span', { class: `skb-tstat ${c.status === 'active' ? 'st-solved' : 'st-flag_open'}` }, c.status || 'active'))))));
                rsBody.append(h('div', { class: 'skb-bs-sec' }, h('h4', null, `能力依赖注册表（${caps.length}）`), tbl));
            }

            // 4. 矛盾断言与已修订事实
            const rev = Array.isArray(data.revisedFacts) ? data.revisedFacts : [];
            const con = Array.isArray(data.contradictions) ? data.contradictions : [];
            if (con.length || rev.length) {
                const rl = h('div', { class: 'skb-intel-list' });
                for (const c of con) {
                    rl.append(h('div', { class: 'skb-intel-row' },
                        h('span', { class: 'skb-sev high' }, '矛盾'),
                        h('span', { class: 'skb-intel-text' }, c.reason)));
                }
                for (const r of rev) {
                    rl.append(h('div', { class: 'skb-intel-row' },
                        h('span', { class: 'skb-src-tag' }, `${r.id} v${r.version} · ${r.status}`),
                        h('span', { class: 'skb-intel-text' }, `${r.title}${r.reason ? `（${r.reason}）` : ''}`)));
                }
                rsBody.append(h('div', { class: 'skb-bs-sec' }, h('h4', null, `事实修订与矛盾校准（${con.length + rev.length}）`), rl));
            }

            if (pendingCount === 0 && cov.uncoveredPerspectives?.length) {
                rsBody.append(h('div', { class: 'skb-r-muted' }, `未覆盖规划视角：${cov.uncoveredPerspectives.map(p => PERSP_META[p]?.label || p).join('、')}`));
            }
        }
        catch (e) {
            if (closed) return;
            clear(rsBody);
            rsBody.append(h('div', { class: 'skb-empty' }, `读取推理验证状态失败：${e?.message || String(e)}`));
        }
    }

    const debouncedSearch = debounce(() => void runKbSearch(), 140);
    searchInput.addEventListener('input', () => {
        currentQuery = searchInput.value.trim();
        debouncedSearch();
    });

    const foot = h('div', { class: 'skb-foot' },
        h('span', { class: 'skb-attr' }, '离线知识库源自 sapper-v2 (MIT) · 可修订证据图/调度/三元组复核为 JANUS 纯 Node 原创实现，100% 本地无遥测'),
        h('button', { type: 'button', class: 'btn sm ghost', onclick: () => closeDlg?.() }, icon('x'), '关闭'));

    closeDlg = openDialog({
        title: 'Sapper 离线知识库 · 盲点审计 · 推理验证台',
        message: '零模型消耗检索离线实战卡，审计 Notes / .janus-graph 盲点，或查看能力依赖、多视角评分队列与独立三元组复核闭环。',
        wide: true,
        body: h('div', { class: 'skb-modal' }, tabBar, kbView, bsView, rsView, foot),
        onClose: () => { closed = true; },
    });

    // 异步初始化标签、知识库、盲点与推理计数
    void call('sapper.kbTags').then(res => {
        if (closed) return;
        allTags = Array.isArray(res?.tags) ? res.tags : [];
        kbTotal = Number(res?.total) || 0;
        kbCountBadge.textContent = String(kbTotal);
        renderTags();
    }).catch(() => { });
    void runKbSearch();
    void loadBlindspot();
    void loadReasoning();
    if (activeTab === 'kb') setTimeout(() => searchInput.focus(), 30);

    return closeDlg;
}
