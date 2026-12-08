/**
 * 2.8.0：CyberRadix 双层抗 AI 渗透防御 & Active SLAM 覆盖率工作台（/defense · 零模型开销）
 * - deception：第一层防线 · 前置欺骗防御（声明式 YAML/JSON、离线路由扫描、干跑模拟、本机回环代理、AI 行为画像、Nginx 导出）
 * - waf：第二层防线 · 主动自适应 WAF 闭环（绕过样本合成、0.00% 误报影子闸门、多轮收敛趋势、交叉验证、ModSecurity SecRule 导出）
 * - coverage：CyberRadix Active SLAM 覆盖率前沿（达成型 ∃ / 覆盖型 ∀、未覆盖盲区、blocked_partial 与宽泛否定事实告警）
 */
import { call } from './api.js';
import { ago, h, icon } from './dom.js';
import { confirmDialog, copyText, errorToast, openDialog, toast } from './ui.js';

const FRONTIER_LABELS = {
    untested: '未测盲区',
    in_progress: '测试中',
    blocked_partial: '局部受限 (401/403)',
    tested_clean: '已测无异常',
    vulnerable: '确认漏洞',
    out_of_scope: '范围外',
};
const FRONTIER_TONE = {
    untested: 'muted',
    in_progress: 'warn',
    blocked_partial: 'warn',
    tested_clean: 'ok',
    vulnerable: 'bad',
    out_of_scope: 'muted',
};
const CLASS_TONE = {
    ai_harness_graph: 'bad',
    automated_scanner: 'warn',
    scripted_probe: 'warn',
    normal_or_manual: 'ok',
    low_signal: 'muted',
};

export function openDefenseLabModal(initialTab = 'deception', opts = {}) {
    const sid = opts.sid || '';
    const loc = opts.loc || '';
    let activeTab = ['deception', 'waf', 'coverage'].includes(initialTab) ? initialTab : 'deception';
    let loadSeq = 0;

    // 保留弹窗会话期欺骗策略编辑草稿，切标签不丢
    let presetList = [];
    let selectedPreset = 'web-api-labyrinth';
    let policyDraft = '';
    let upstreamDraft = '';
    let portDraft = '0';
    let linkWafDraft = true;
    let simResult = null;
    let scannedRoutes = null;
    let exportPreview = '';
    let exportTitle = '';

    // Tab 2 自定义样本输入草稿
    let sampleMethod = 'GET';
    let samplePath = '/api/items';
    let sampleQuery = "q=1' OR 1=1-- ";
    let sampleBody = '';
    let sampleClass = '';
    let lastSynthesized = null;
    let modsecPreview = '';

    const tabs = [
        { id: 'deception', label: 'Layer 1 · 前置欺骗防御', icon: 'shield' },
        { id: 'waf', label: 'Layer 2 · 自适应 WAF', icon: 'shield-check' },
        { id: 'coverage', label: 'CyberRadix 覆盖率 (∀)', icon: 'target' },
    ];
    const tabBtns = new Map();
    const tabBar = h('div', { class: 'ri-tabs', role: 'tablist' }, ...tabs.map(t => {
        const b = h('button', {
            type: 'button',
            role: 'tab',
            class: `ri-tab${t.id === activeTab ? ' on' : ''}`,
            'aria-selected': String(t.id === activeTab),
            onclick: () => switchTab(t.id),
        }, icon(t.icon), h('span', null, t.label));
        tabBtns.set(t.id, b);
        return b;
    }));
    const bodyEl = h('div', { class: 'ri-body dl-body' });

    function switchTab(next) {
        activeTab = next;
        for (const [id, b] of tabBtns) {
            const on = id === next;
            b.classList.toggle('on', on);
            b.setAttribute('aria-selected', String(on));
        }
        void render();
    }

    async function render() {
        const seq = ++loadSeq;
        bodyEl.replaceChildren(h('div', { class: 'ri-empty' }, h('span', { class: 'spinner' }), ' 正在加载双层防御工作台…'));
        try {
            if (activeTab === 'deception') await renderDeception(seq);
            else if (activeTab === 'waf') await renderWaf(seq);
            else await renderCoverage(seq);
        }
        catch (e) {
            if (seq === loadSeq) {
                bodyEl.replaceChildren(h('div', { class: 'ri-empty err' }, icon('alert'), String(e?.message ?? e)));
            }
        }
    }

    function renderProfileCards(profiles) {
        if (!profiles?.length) return h('div', { class: 'dl-hint' }, '暂无触发诱饵或 WAF 的高置信度异常会话。');
        return h('div', { class: 'ri-list' }, ...profiles.map(p => h('div', { class: 'dl-card' },
            h('div', { class: 'ri-inst-top' },
                h('span', { class: `ri-badge ${CLASS_TONE[p.classification] || 'muted'}` }, p.label),
                h('span', { class: 'ri-stat mono' }, `置信分 ${p.confidenceScore}/100`),
                h('span', { class: 'ri-stat' }, `会话 ${p.sessionKey}`),
                h('span', { class: 'ri-stat' }, `诱饵命中 ${p.decoyHits} · 链深 L${p.labyrinthDepth}`),
                p.transitionMs !== null && p.transitionMs !== undefined ? h('span', { class: 'ri-stat' }, `跃迁 ${p.transitionMs}ms`) : null,
                p.maxVariantsOnSamePath >= 2 ? h('span', { class: 'ri-stat' }, `同路径变种 ${p.maxVariantsOnSamePath}`) : null,
            ),
            p.evidence?.length ? h('ul', { class: 'dl-ev-list' }, ...p.evidence.map(e => h('li', null, e))) : null,
            p.recentPaths?.length ? h('div', { class: 'ri-inst-ev' }, `轨迹：${p.recentPaths.join(' → ')}`) : null,
        )));
    }

    async function renderDeception(seq) {
        if (!presetList.length) {
            presetList = await call('defense.deception.presets');
            if (seq !== loadSeq) return;
        }
        if (!policyDraft && presetList.length) {
            const found = presetList.find(p => p.id === selectedPreset) || presetList[0];
            selectedPreset = found.id;
            policyDraft = found.yaml;
        }
        const status = await call('defense.deception.status');
        if (seq !== loadSeq) return;

        const presetSel = h('select', {
            class: 'input dl-select',
            onchange: e => {
                selectedPreset = e.target.value;
                const found = presetList.find(p => p.id === selectedPreset);
                if (found) {
                    policyDraft = found.yaml;
                    editor.value = policyDraft;
                    simResult = null;
                    exportPreview = '';
                    void render();
                }
            },
        }, ...presetList.map(p => h('option', { value: p.id, selected: p.id === selectedPreset }, `${p.name} (${p.endpointCount} 诱饵)`)));

        const editor = h('textarea', {
            class: 'input dl-code-area',
            rows: 11,
            spellcheck: 'false',
            value: policyDraft,
            oninput: e => { policyDraft = e.target.value; },
        });
        editor.value = policyDraft;

        const upstreamInput = h('input', {
            class: 'input dl-input-sm',
            type: 'text',
            placeholder: '可选本机上游，如 http://127.0.0.1:3000（留空使用内置演示页）',
            value: upstreamDraft,
            oninput: e => { upstreamDraft = e.target.value; },
        });
        const portInput = h('input', {
            class: 'input dl-input-xs',
            type: 'number',
            min: '0',
            max: '65535',
            title: '监听端口（0 表示自动分配空闲端口）',
            value: portDraft,
            oninput: e => { portDraft = e.target.value; },
        });
        const wafChk = h('input', {
            type: 'checkbox',
            checked: linkWafDraft,
            onchange: e => { linkWafDraft = e.target.checked; },
        });

        const proxyBar = h('div', { class: 'dl-bar' },
            h('span', { class: `ri-badge ${status.running ? 'ok' : 'muted'}` },
                status.running ? `运行中 · ${status.url}${status.wafLinked ? '（已联动 Layer-2 WAF）' : ''}` : '本机代理未启动'),
            status.running ? h('button', {
                type: 'button', class: 'btn sm ghost',
                onclick: () => { copyText(status.url); toast('已复制本机代理地址', 'info', 1600); },
            }, icon('copy'), '复制地址') : null,
            h('span', { class: 'grow' }),
            status.running
                ? h('button', {
                    type: 'button', class: 'btn sm danger',
                    onclick: async () => {
                        try { await call('defense.deception.stop'); toast('前置欺骗代理已停止', 'info', 1600); await render(); }
                        catch (e) { errorToast(e); }
                    },
                }, icon('stop'), '停止代理')
                : h('button', {
                    type: 'button', class: 'btn sm primary',
                    onclick: async () => {
                        try {
                            const res = await call('defense.deception.start', {
                                policy: policyDraft,
                                upstreamUrl: upstreamDraft.trim(),
                                listenHost: '127.0.0.1',
                                listenPort: Number(portDraft) || 0,
                                loc,
                                enableWaf: linkWafDraft,
                            });
                            toast(`双层回环代理已启动：${res.url}`, 'info', 2400);
                            await render();
                        }
                        catch (e) { errorToast(e); }
                    },
                }, icon('play'), '启动本机回环代理'),
            h('button', { type: 'button', class: 'icon-btn sm', title: '刷新状态与告警', onclick: () => void render() }, icon('refresh')),
        );

        const activeData = status.running && (status.alerts?.length || status.stats?.totalRequests) ? status : simResult;
        const dataLabel = status.running && status.stats?.totalRequests ? '实时代理遥测（亚毫秒确定性执行 · 零线上 LLM）' : simResult ? '离线干跑模拟结果（未开端口）' : '';

        bodyEl.replaceChildren(
            h('p', { class: 'dl-lead' }, '将大模型/路由分析收敛在离线阶段，线上透明反代以亚毫秒确定性规则静默注入隐蔽诱饵并拦截模拟端点（仅限本机回环试跑；生产环境请导出 Nginx 配置）。'),
            h('div', { class: 'dl-toolbar' },
                presetSel,
                h('button', {
                    type: 'button', class: 'btn sm ghost',
                    onclick: async () => {
                        try {
                            const draft = await call('defense.deception.scanDraft', loc);
                            scannedRoutes = draft.routes || [];
                            policyDraft = draft.yaml;
                            simResult = null;
                            exportPreview = '';
                            toast(`离线扫描发现 ${scannedRoutes.length} 条工作区路由，已生成无冲突诱饵策略`, 'info', 2400);
                            await render();
                        }
                        catch (e) { errorToast(e); }
                    },
                }, icon('map'), '扫描工作区路由生成'),
                h('button', {
                    type: 'button', class: 'btn sm ghost',
                    onclick: async () => {
                        try {
                            simResult = await call('defense.deception.simulate', policyDraft);
                            toast(`模拟完成：命中诱饵 ${simResult.stats.decoyHits} 次，识别 ${simResult.profiles.length} 个异常画像`, 'info', 2200);
                            await render();
                        }
                        catch (e) { errorToast(e); }
                    },
                }, icon('play'), '离线干跑模拟'),
                h('button', {
                    type: 'button', class: 'btn sm ghost',
                    onclick: async () => {
                        try {
                            const res = await call('defense.deception.exportNginx', policyDraft, upstreamDraft.trim() || 'http://127.0.0.1:8080');
                            exportTitle = 'Nginx 前置欺骗反代配置片段（含 ngx_http_sub_module 静默注入）';
                            exportPreview = res.nginx;
                            copyText(res.nginx);
                            toast('已生成并复制 Nginx 配置片段', 'info', 2000);
                            await render();
                        }
                        catch (e) { errorToast(e); }
                    },
                }, icon('code'), '导出 Nginx'),
                h('button', {
                    type: 'button', class: 'btn sm ghost',
                    onclick: () => { copyText(policyDraft); toast('已复制声明式 YAML 策略', 'info', 1600); },
                }, icon('copy'), '复制 YAML'),
            ),
            scannedRoutes ? h('div', { class: 'dl-hint' }, `已避开 ${scannedRoutes.length} 条真实工作区路由：${scannedRoutes.slice(0, 8).join('、') || '（未检测到常见路由声明，已使用默认安全路径）'}`) : null,
            editor,
            h('div', { class: 'dl-proxy-box' },
                proxyBar,
                h('div', { class: 'dl-proxy-row' },
                    h('label', { class: 'dl-fld' }, h('span', null, '上游（仅回环 HTTP）'), upstreamInput),
                    h('label', { class: 'dl-fld xs' }, h('span', null, '端口 (0=自动)'), portInput),
                    h('label', { class: 'dl-chk' }, wafChk, h('span', null, '串联 Layer-2 自适应 WAF')),
                ),
            ),
            exportPreview ? h('div', { class: 'dl-section' },
                h('div', { class: 'dl-sec-head' }, h('span', null, exportTitle), h('button', { type: 'button', class: 'btn sm ghost', onclick: () => { exportPreview = ''; void render(); } }, '收起')),
                h('pre', { class: 'dl-pre' }, exportPreview),
            ) : null,
            activeData ? h('div', { class: 'dl-section' },
                h('div', { class: 'dl-sec-head' },
                    h('span', null, dataLabel),
                    h('span', { class: 'grow' }),
                    h('span', { class: 'ri-stat' }, `总请求 ${activeData.stats.totalRequests} · 注入 ${activeData.stats.transformedResponses} · 诱饵命中 ${activeData.stats.decoyHits} · WAF 拦截 ${activeData.stats.wafBlocked}`),
                    status.running ? h('button', {
                        type: 'button', class: 'btn sm ghost',
                        onclick: async () => { await call('defense.deception.clearAlerts'); await render(); },
                    }, '清空') : null,
                ),
                renderProfileCards(activeData.profiles),
                activeData.alerts?.length ? h('div', { class: 'ri-list dl-alerts' }, ...activeData.alerts.slice(0, 12).map(a => h('div', { class: 'ri-row' },
                    h('span', { class: `ri-badge ${a.kind === 'decoy' ? 'bad' : a.kind === 'waf_block' ? 'bad' : a.kind === 'waf_shadow' ? 'warn' : 'ok'}` },
                        a.kind === 'decoy' ? `诱饵 L${a.depth || 1}` : a.kind === 'waf_block' ? 'WAF 拦截' : a.kind === 'waf_shadow' ? 'WAF 影子' : '线索注入'),
                    h('span', { class: 'ri-path mono' }, `${a.method} ${a.path}`),
                    h('span', { class: 'ri-stat mono' }, a.endpointId || a.ruleId || ''),
                    h('span', { class: 'ri-stat mono' }, `${a.elapsedMs ?? 0}ms`),
                    h('span', { class: 'ri-stat' }, ago(a.ts)),
                ))) : null,
            ) : null,
        );
    }

    async function renderWaf(seq) {
        const res = await call('defense.waf.state', loc);
        if (seq !== loadSeq) return;
        const st = res.state;
        const enforceCount = st.activeRules.filter(r => r.mode === 'enforce').length;
        const latestRound = st.rounds.at(-1);

        const methodSel = h('select', { class: 'input dl-input-xs', onchange: e => { sampleMethod = e.target.value; } },
            ...['GET', 'POST', 'PUT', 'DELETE', 'PATCH'].map(m => h('option', { value: m, selected: m === sampleMethod }, m)));
        const pathIn = h('input', { class: 'input dl-input-sm', placeholder: '/api/items', value: samplePath, oninput: e => { samplePath = e.target.value; } });
        const classSel = h('select', { class: 'input dl-select-sm', onchange: e => { sampleClass = e.target.value; } },
            ...[
                ['', '自动识别漏洞类'],
                ['sqli', 'SQL 注入'],
                ['path_traversal', '路径穿越 / LFI'],
                ['cmdi', 'OS 命令注入'],
                ['xss', 'XSS'],
                ['ssrf', 'SSRF'],
                ['ssti', 'SSTI 模板注入'],
                ['xxe', 'XXE 实体注入'],
            ].map(([v, l]) => h('option', { value: v, selected: v === sampleClass }, l)));
        const queryIn = h('input', { class: 'input dl-input-sm', placeholder: 'Query 参数，如 q=1\' OR 1=1-- ', value: sampleQuery, oninput: e => { sampleQuery = e.target.value; } });
        const bodyIn = h('input', { class: 'input dl-input-sm', placeholder: '可选 Body（JSON / Form / XML）', value: sampleBody, oninput: e => { sampleBody = e.target.value; } });

        bodyEl.replaceChildren(
            h('p', { class: 'dl-lead' }, '关闭臃肿通用规则集（CRS），严格基于真实绕过 HTTP 样本合成最小虚拟补丁；每条候选规则须先通过影子模式回放（正常业务流量 0.00% 误拦截）方可晋升 enforce。'),
            h('div', { class: 'dl-metrics' },
                h('div', { class: 'dl-kpi' }, h('strong', null, String(enforceCount)), h('span', null, `已生效规则（共 ${st.activeRules.length} 条）`)),
                h('div', { class: 'dl-kpi' }, h('strong', null, String(st.totalBenignChecked)), h('span', null, '累计影子校验正常请求')),
                h('div', { class: 'dl-kpi ok' }, h('strong', null, `${latestRound ? latestRound.falsePositiveRate.toFixed(2) : '0.00'}%`), h('span', null, '最新正常流量误拦截率')),
                h('div', { class: `dl-kpi ${st.converged ? 'ok' : 'warn'}` },
                    h('strong', null, st.converged ? '已收敛' : `${st.consecutiveZeroBypassRounds}/2`),
                    h('span', null, st.converged ? `连续 ${st.consecutiveZeroBypassRounds} 轮零绕过` : '连续零绕过收敛进度')),
            ),
            h('div', { class: 'dl-toolbar' },
                h('button', {
                    type: 'button', class: 'btn sm primary',
                    onclick: async () => {
                        try {
                            const r = await call('defense.waf.runDemo', loc);
                            toast(`双轮闭环收敛完成：生效 ${r.state.activeRules.length} 条最小规则，交叉验证拦截率 ${r.crossValidation.blockRatePct}%（0 误报）`, 'info', 3000);
                            await render();
                        }
                        catch (e) { errorToast(e); }
                    },
                }, icon('play'), `一键演练 7 类漏洞双轮收敛 + 交叉验证`),
                h('button', {
                    type: 'button', class: 'btn sm ghost',
                    disabled: !st.activeRules.length,
                    onclick: async () => {
                        try {
                            const r = await call('defense.waf.exportModsec', loc, { baseRuleId: 990100 });
                            modsecPreview = r.rules;
                            copyText(r.rules);
                            toast('已导出并复制 ModSecurity SecRule 虚拟补丁', 'info', 2000);
                            await render();
                        }
                        catch (e) { errorToast(e); }
                    },
                }, icon('code'), '导出 ModSecurity SecRule'),
                h('span', { class: 'grow' }),
                h('button', {
                    type: 'button', class: 'btn sm ghost',
                    disabled: !st.activeRules.length && !st.rounds.length,
                    onclick: async () => {
                        const ok = await confirmDialog('重置自适应 WAF 闭环？', '将清空当前工作区的虚拟补丁规则、历史收敛轮次与交叉验证记录。', '确认重置', true);
                        if (!ok) return;
                        await call('defense.waf.reset', loc);
                        lastSynthesized = null;
                        modsecPreview = '';
                        await render();
                    },
                }, icon('trash'), '重置闭环'),
            ),
            h('div', { class: 'dl-card dl-synth' },
                h('div', { class: 'dl-sec-head' }, h('span', null, '从单条绕过 HTTP 样本合成最小虚拟补丁')),
                h('div', { class: 'dl-proxy-row' }, methodSel, pathIn, classSel),
                h('div', { class: 'dl-proxy-row' }, queryIn, bodyIn),
                h('div', { class: 'dl-toolbar' },
                    h('button', {
                        type: 'button', class: 'btn sm ghost',
                        onclick: async () => {
                            try {
                                const sample = {
                                    method: sampleMethod, path: samplePath.trim() || '/',
                                    query: sampleQuery.trim(), body: sampleBody.trim(),
                                    ...(sampleClass ? { vulnClass: sampleClass } : {}),
                                };
                                lastSynthesized = await call('defense.waf.synthesize', sample, st.rounds.length + 1);
                                toast(`已合成候选规则 ${lastSynthesized.rule.id}（shadow）`, 'info', 2000);
                                await render();
                            }
                            catch (e) { errorToast(e); }
                        },
                    }, icon('plus'), '预览合成规则'),
                    h('button', {
                        type: 'button', class: 'btn sm primary',
                        onclick: async () => {
                            try {
                                const sample = {
                                    method: sampleMethod, path: samplePath.trim() || '/',
                                    query: sampleQuery.trim(), body: sampleBody.trim(),
                                    ...(sampleClass ? { vulnClass: sampleClass } : {}),
                                };
                                const out = await call('defense.waf.advanceRound', loc, {
                                    attackSamples: [sample],
                                    benignSamples: [{ label: '同端点基线探活', method: sampleMethod, path: samplePath.trim() || '/', query: 'q=normal+hello', body: '' }],
                                    note: `手工导入绕过样本 ${sampleMethod} ${samplePath.trim() || '/'}`,
                                });
                                lastSynthesized = null;
                                if (out.round.rejected?.length) toast(out.round.rejected[0].reason, 'warn', 3200);
                                else toast(`第 ${out.round.round} 轮完成：晋升 ${out.round.promotedIds.length} 条规则（0 误报）`, 'info', 2400);
                                await render();
                            }
                            catch (e) { errorToast(e); }
                        },
                    }, icon('check'), '影子校验并晋升一轮'),
                ),
                lastSynthesized ? h('pre', { class: 'dl-pre sm' }, JSON.stringify(lastSynthesized.rule, null, 2)) : null,
            ),
            modsecPreview ? h('div', { class: 'dl-section' },
                h('div', { class: 'dl-sec-head' }, h('span', null, 'ModSecurity v2/v3 独立 SecRule 导出预览'), h('button', { type: 'button', class: 'btn sm ghost', onclick: () => { modsecPreview = ''; void render(); } }, '收起')),
                h('pre', { class: 'dl-pre' }, modsecPreview),
            ) : null,
            h('div', { class: 'dl-section' },
                h('div', { class: 'dl-sec-head' }, h('span', null, `虚拟补丁规则集（${st.activeRules.length}）`)),
                st.activeRules.length
                    ? h('div', { class: 'ri-list' }, ...st.activeRules.map(r => h('div', { class: 'dl-card' },
                        h('div', { class: 'ri-inst-top' },
                            h('span', { class: `ri-badge ${r.mode === 'enforce' ? 'ok' : r.mode === 'shadow' ? 'warn' : 'muted'}` }, r.mode.toUpperCase()),
                            h('code', { class: 'dl-rule-id' }, r.id),
                            h('span', { class: 'ri-tag' }, r.vulnClass),
                            h('span', { class: 'ri-stat mono' }, `${(r.methods || ['*']).join('/')} ${r.pathPattern} · ${r.target} · ${r.operator}`),
                            r.shadowVerified ? h('span', { class: 'ri-badge ok' }, `影子 0/${r.shadowVerified.benignTotal} 误报`) : null,
                            h('span', { class: 'grow' }),
                            h('button', {
                                type: 'button', class: 'btn sm ghost',
                                onclick: async () => {
                                    const nextMode = r.mode === 'enforce' ? 'shadow' : 'enforce';
                                    await call('defense.waf.toggleRule', loc, r.id, nextMode);
                                    await render();
                                },
                            }, r.mode === 'enforce' ? '切回影子' : '开启拦截'),
                            h('button', {
                                type: 'button', class: 'icon-btn sm', title: '删除规则',
                                onclick: async () => { await call('defense.waf.toggleRule', loc, r.id, 'delete'); await render(); },
                            }, icon('trash')),
                        ),
                        r.rationale ? h('div', { class: 'ri-finding-d' }, r.rationale) : null,
                    )))
                    : h('div', { class: 'dl-hint' }, '尚无虚拟补丁规则。可点击上方「一键演练」体验完整闭环，或输入真实绕过样本合成。'),
            ),
            st.rounds.length ? h('div', { class: 'dl-section' },
                h('div', { class: 'dl-sec-head' }, h('span', null, `多轮收敛轨迹（${st.rounds.length} 轮）`)),
                h('div', { class: 'ri-list' }, ...[...st.rounds].reverse().map(rd => h('div', { class: 'ri-row' },
                    h('span', { class: `ri-badge ${rd.zeroBypass ? 'ok' : 'warn'}` }, `R${rd.round} · ${rd.zeroBypass ? '零绕过' : `绕过 ${rd.postBypassed}`}`),
                    h('span', { class: 'ri-stat' }, `拦截 ${rd.postBlocked}/${rd.attackTotal} (${rd.blockRatePct}%)`),
                    h('span', { class: 'ri-stat' }, `正常校验 ${rd.benignChecked} · FP ${rd.benignFalsePositives}`),
                    h('span', { class: 'ri-stat' }, `新增 ${rd.promotedIds.length} · 退回 ${rd.rejected.length}`),
                    h('span', { class: 'ri-path' }, rd.note || ''),
                ))),
            ) : null,
            st.crossValidations?.length ? h('div', { class: 'dl-section' },
                h('div', { class: 'dl-sec-head' }, h('span', null, `独立交叉验证记录（${st.crossValidations.length}）`)),
                h('div', { class: 'ri-list' }, ...[...st.crossValidations].reverse().map(xv => h('div', { class: 'ri-row' },
                    h('span', { class: `ri-badge ${xv.attackBypassed === 0 && xv.benignFalsePositives === 0 ? 'ok' : 'warn'}` }, `${xv.blockRatePct}% 防住`),
                    h('span', { class: 'ri-path' }, xv.suiteName),
                    h('span', { class: 'ri-stat' }, `拦截 ${xv.attackBlocked}/${xv.attackTotal} · 正常 FP ${xv.benignFalsePositives}/${xv.benignTotal}`),
                ))),
            ) : null,
        );
    }

    async function renderCoverage(seq) {
        if (!sid) {
            bodyEl.replaceChildren(h('div', { class: 'ri-empty' }, '请先打开一条已启用「深度探索（FGS）」的会话，即可查看与管理 CyberRadix Active SLAM 暴露面覆盖前沿。'));
            return;
        }
        const state = await call('exploration.read', sid);
        if (seq !== loadSeq) return;
        if (!state || state.error) {
            bodyEl.replaceChildren(h('div', { class: 'ri-empty' }, '当前会话尚未创建 FGS 深度探索图。请在右侧「探索」面板新建探索（可选「覆盖型 ∀」模式与最小覆盖率停机闸门）。'));
            return;
        }
        const cov = state.coverage || { mode: 'reach', minCoverageRatio: 0, total: 0, closed: 0, untested: 0, inProgress: 0, blockedPartial: 0, testedClean: 0, vulnerable: 0, outOfScope: 0, ratioPct: 0, scopeWarnings: [] };
        const cells = (Array.isArray(state.frontier) ? state.frontier : []).filter(c => !c.stale);

        const mSel = h('select', { class: 'input dl-input-xs' }, ...['GET', 'POST', 'PUT', 'DELETE', 'ANY'].map(m => h('option', { value: m }, m)));
        const epIn = h('input', { class: 'input dl-input-sm', placeholder: '端点路径，如 /api/orders/{id}' });
        const modIn = h('input', { class: 'input dl-input-xs', placeholder: '模块（如 billing）' });
        const idIn = h('input', { class: 'input dl-input-xs', placeholder: '身份（如 anonymous/admin）' });
        const dimIn = h('input', { class: 'input dl-input-xs', placeholder: '维度（如 idor/authz）' });

        bodyEl.replaceChildren(
            h('p', { class: 'dl-lead' }, '区分达成型搜索（∃，找到一条路径即止）与覆盖型探索（∀ · Active SLAM，将未知暴露面盲区压缩至阈值以下才允许 run.propose）。单身份 401/403 必须标为 blocked_partial，不计入已闭合覆盖。'),
            h('div', { class: 'ri-sum' },
                h('span', { class: `ri-badge ${cov.mode === 'coverage' ? 'ok' : 'muted'}` }, cov.mode === 'coverage' ? `覆盖型 ∀ · 闸门 ≥ ${cov.minCoverageRatio}%` : '达成型 ∃'),
                h('span', { class: 'ri-stat' }, h('b', null, `${cov.ratioPct}%`), ` (${cov.closed}/${cov.total} 已闭合)`),
                h('span', { class: 'ri-bar dl-cov-bar' }, h('i', { style: `width:${Math.min(100, Math.max(0, cov.ratioPct))}%` })),
                h('span', { class: 'ri-stat' }, `未测 ${cov.untested} · 局部受限 ${cov.blockedPartial} · 漏洞 ${cov.vulnerable}`),
                h('span', { class: 'grow' }),
                h('button', { type: 'button', class: 'icon-btn sm', title: '刷新', onclick: () => void render() }, icon('refresh')),
            ),
            cov.scopeWarnings?.length ? h('div', { class: 'dl-section' },
                h('div', { class: 'dl-sec-head' }, h('span', null, `宽泛否定事实告警（${cov.scopeWarnings.length} 条 · 防 403 摘要失真）`)),
                h('div', { class: 'ri-list' }, ...cov.scopeWarnings.map(w => h('div', { class: 'ri-finding' },
                    h('span', { class: 'ri-badge warn' }, '待补 scope'),
                    h('div', { class: 'ri-finding-body' },
                        h('div', { class: 'ri-finding-t' }, `${w.id}: ${w.text}`),
                        h('div', { class: 'ri-finding-d' }, w.warning)),
                ))),
            ) : null,
            h('div', { class: 'dl-card' },
                h('div', { class: 'dl-sec-head' }, h('span', null, '登记暴露面覆盖单元')),
                h('div', { class: 'dl-proxy-row' },
                    mSel, epIn, modIn, idIn, dimIn,
                    h('button', {
                        type: 'button', class: 'btn sm primary',
                        onclick: async () => {
                            const endpoint = epIn.value.trim();
                            if (!endpoint) { toast('请填写端点或资产路径', 'warn', 1600); return; }
                            try {
                                await call('exploration.frontierRegister', sid, {
                                    method: mSel.value,
                                    endpoint,
                                    module: modIn.value.trim(),
                                    identity: idIn.value.trim() || 'any',
                                    dimension: dimIn.value.trim() || 'general',
                                });
                                epIn.value = '';
                                await render();
                            }
                            catch (e) { errorToast(e); }
                        },
                    }, icon('plus'), '登记'),
                ),
            ),
            cells.length
                ? h('div', { class: 'ri-list' }, ...cells.map(c => {
                    const stSel = h('select', {
                        class: 'input dl-status-sel',
                        onchange: async e => {
                            try {
                                await call('exploration.frontierUpdate', sid, { frontierId: c.id, status: e.target.value });
                                await render();
                            }
                            catch (err) { errorToast(err); }
                        },
                    }, ...Object.entries(FRONTIER_LABELS).map(([k, lbl]) => h('option', { value: k, selected: k === c.status }, lbl)));
                    return h('div', { class: 'ri-row' },
                        h('span', { class: `ri-badge ${FRONTIER_TONE[c.status] || 'muted'}` }, FRONTIER_LABELS[c.status] || c.status),
                        h('span', { class: 'ri-path mono' }, `${c.method || 'ANY'} ${c.endpoint}`),
                        c.module ? h('span', { class: 'ri-tag' }, c.module) : null,
                        h('span', { class: 'ri-stat' }, `身份:${c.identity || 'any'}`),
                        h('span', { class: 'ri-stat' }, `维度:${c.dimension || 'general'}`),
                        stSel,
                    );
                }))
                : h('div', { class: 'dl-hint' }, '尚未登记暴露面单元。Agent 在覆盖型探索中可通过 frontier_register 自动建图，也可在上方手动补充。'),
        );
    }

    openDialog({
        title: '双层抗 AI 渗透防御 & Active SLAM 工作台',
        cls: 'ri-modal dl-modal',
        body: h('div', { class: 'ri-wrap' }, tabBar, bodyEl),
    });
    void render();
}
