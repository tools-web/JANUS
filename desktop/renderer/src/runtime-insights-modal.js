/**
 * 2.7.1：运行时洞察三标签弹窗（零模型开销）
 * - deliverables (/deliverables)：会话真实交付物清单 + 磁盘存在/字节数核验 + 验证命令状态
 * - shield (/shield)：AgentShield 安全姿态评分（0–100 / A–F）+ MCP 工具指纹钉扎（mcp-tool-pins.json）管理
 * - instincts (/instincts)：置信度驱动的程序性本能记忆（instincts.json）查看、强化、降权与删除
 */
import { call } from './api.js';
import { ago, h, icon } from './dom.js';
import { confirmDialog, copyText, errorToast, openDialog, toast } from './ui.js';

const KIND_LABEL = { written: '新建/写入', edited: '修改', shell_written: '命令输出' };
const SEV_LABEL = { high: '高危', medium: '中危', low: '低危', info: '提示' };
const INST_STATUS = { promoted: '已晋升', active: '活跃', candidate: '候选', demoted: '已降级' };

function fmtBytes(n) {
    const v = Number(n) || 0;
    if (v <= 0) return '0 B';
    if (v < 1024) return `${v} B`;
    if (v < 1024 * 1024) return `${(v / 1024).toFixed(1)} KB`;
    return `${(v / (1024 * 1024)).toFixed(2)} MB`;
}

export function openRuntimeInsightsModal(initialTab = 'deliverables', opts = {}) {
    const sid = opts.sid || '';
    const loc = opts.loc || '';
    let activeTab = ['deliverables', 'shield', 'instincts'].includes(initialTab)
        ? initialTab
        : (sid ? 'deliverables' : 'shield');
    let showDemoted = true;
    let loadSeq = 0;
    let closeDlg = null;

    const tabs = [
        { id: 'deliverables', label: '交付物核验', icon: 'check' },
        { id: 'shield', label: '安全姿态 · MCP 钉扎', icon: 'shield' },
        { id: 'instincts', label: '本能记忆', icon: 'spark' },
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
    const bodyEl = h('div', { class: 'ri-body' });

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
        bodyEl.replaceChildren(h('div', { class: 'ri-empty' }, h('span', { class: 'spinner' }), ' 正在零开销扫描…'));
        try {
            if (activeTab === 'deliverables')
                await renderDeliverables(seq);
            else if (activeTab === 'shield')
                await renderShield(seq);
            else
                await renderInstincts(seq);
        }
        catch (e) {
            if (seq === loadSeq) {
                bodyEl.replaceChildren(h('div', { class: 'ri-empty err' }, icon('alert'), String(e?.message ?? e)));
            }
        }
    }

    async function renderDeliverables(seq) {
        if (!sid) {
            bodyEl.replaceChildren(h('div', { class: 'ri-empty' }, '请先打开一条会话，再查看该会话的确定性交付物清单。'));
            return;
        }
        const rep = await call('session.deliverables', sid);
        if (seq !== loadSeq) return;
        const files = Array.isArray(rep?.files) ? rep.files : [];
        const checks = Array.isArray(rep?.verifications) ? rep.verifications : [];
        const missing = rep?.missingOnDisk?.length ?? 0;

        const sumBar = h('div', { class: 'ri-sum' },
            h('span', { class: 'ri-stat' }, h('b', null, String(rep?.totalFiles ?? 0)), ' 个产物'),
            h('span', { class: 'ri-stat' }, `写入 ${rep?.written?.length ?? 0} · 修改 ${rep?.edited?.length ?? 0} · 命令 ${rep?.shellWritten?.length ?? 0}`),
            rep?.local && rep?.totalBytes ? h('span', { class: 'ri-stat' }, fmtBytes(rep.totalBytes)) : null,
            missing ? h('span', { class: 'ri-badge bad' }, `${missing} 个磁盘缺失`) : null,
            checks.length
                ? h('span', { class: `ri-badge ${rep.verifiedAfterLastEdit ? 'ok' : 'warn'}` },
                    rep.verifiedAfterLastEdit ? `末次改动后已验证 (${rep.passedChecks} 通过)` : `改后尚未再次验证 (${rep.passedChecks}✓/${rep.failedChecks}✗)`)
                : files.length ? h('span', { class: 'ri-badge muted' }, '尚未运行验证命令') : null,
            h('span', { class: 'grow' }),
            h('button', {
                type: 'button',
                class: 'btn sm ghost',
                onclick: () => {
                    copyText(rep?.markdown || '');
                    toast('已复制交付物 Markdown 清单', 'info', 1800);
                },
            }, icon('copy'), '复制清单'),
            h('button', { type: 'button', class: 'icon-btn sm', title: '重新核验磁盘', onclick: () => void render() }, icon('refresh')),
        );

        const filesSection = files.length
            ? h('div', { class: 'ri-list' }, ...files.map(f => {
                const isMissing = f.exists === false;
                const fullPath = rep.local && rep.cwd && !/^(?:[a-zA-Z]:|\/)/.test(f.path)
                    ? `${rep.cwd.replace(/[\\/]+$/, '')}\\${f.path.replace(/\//g, '\\')}`
                    : f.path;
                return h('div', { class: `ri-row${isMissing ? ' is-bad' : ''}` },
                    h('span', { class: `ri-tag k-${f.kind}` }, KIND_LABEL[f.kind] || f.kind),
                    h('span', { class: 'ri-path', title: fullPath }, f.path),
                    h('span', { class: 'ri-muted' }, `×${f.touches}`),
                    rep.local
                        ? (isMissing
                            ? h('span', { class: 'ri-badge bad' }, '已不存在')
                            : h('span', { class: 'ri-muted mono' }, fmtBytes(f.size)))
                        : null,
                    opts.showChanges ? h('button', {
                        type: 'button',
                        class: 'btn sm ghost',
                        title: '在右侧「改动」面板查看 Diff',
                        onclick: () => {
                            closeDlg?.();
                            opts.showChanges(f.path);
                        },
                    }, 'Diff') : null,
                    rep.local && !isMissing ? h('button', {
                        type: 'button',
                        class: 'icon-btn sm',
                        title: '在资源管理器中定位文件',
                        onclick: () => void call('shell.reveal', fullPath).catch(errorToast),
                    }, icon('folder')) : null,
                );
            }))
            : h('div', { class: 'ri-empty compact' }, '本会话尚未记录到成功写入或修改的文件交付物。');

        const checksSection = checks.length
            ? h('div', { class: 'ri-sec' },
                h('h4', null, `验证命令记录（最近 ${checks.length} 条）`),
                h('div', { class: 'ri-list' }, ...[...checks].reverse().map(c =>
                    h('div', { class: 'ri-row' },
                        h('span', { class: `ri-badge ${c.ok ? 'ok' : 'bad'}` }, c.ok ? '通过' : '失败'),
                        h('code', { class: 'ri-cmd', title: c.command }, c.command),
                    ))))
            : null;

        bodyEl.replaceChildren(sumBar, h('div', { class: 'ri-sec' }, h('h4', null, '真实文件产物（汇总主会话与子 Agent）'), filesSection), checksSection);
    }

    async function renderShield(seq) {
        const res = await call('shield.audit', loc);
        if (seq !== loadSeq) return;
        const a = res?.audit ?? { score: 100, grade: 'A', counts: {}, checked: {}, findings: [] };
        const pins = res?.pins ?? { servers: [], totalTools: 0 };
        const gradeCls = a.score >= 90 ? 'ok' : a.score >= 70 ? 'warn' : 'bad';

        const hero = h('div', { class: 'ri-shield-hero' },
            h('div', { class: `ri-grade ${gradeCls}` },
                h('strong', null, a.grade || 'A'),
                h('span', null, `${a.score ?? 100}/100`),
            ),
            h('div', { class: 'ri-shield-meta' },
                h('div', { class: 'ri-shield-t' }, 'AgentShield 一体化安全姿态（OWASP MCP & Agentic Top 10）'),
                h('div', { class: 'ri-shield-sub' },
                    `已扫描：外置 MCP ${a.checked?.mcpServers ?? 0} 个 · Hook 命令 ${a.checked?.hookCommands ?? 0} 条 · 自定义 Skill ${a.checked?.skills ?? 0} 个 · 已钉扎工具指纹 ${pins.totalTools ?? 0} 条`),
                h('div', { class: 'ri-shield-pills' },
                    h('span', { class: `ri-badge ${a.counts?.high ? 'bad' : 'muted'}` }, `高危 ${a.counts?.high ?? 0}`),
                    h('span', { class: `ri-badge ${a.counts?.medium ? 'warn' : 'muted'}` }, `中危 ${a.counts?.medium ?? 0}`),
                    h('span', { class: 'ri-badge muted' }, `低危 ${a.counts?.low ?? 0}`),
                ),
            ),
            h('button', { type: 'button', class: 'icon-btn sm', title: '重新体检', onclick: () => void render() }, icon('refresh')),
        );

        const findingsEl = a.findings?.length
            ? h('div', { class: 'ri-list' }, ...a.findings.map(f =>
                h('div', { class: 'ri-finding' },
                    h('span', { class: `ri-badge ${f.severity === 'high' ? 'bad' : f.severity === 'medium' ? 'warn' : 'muted'}` }, SEV_LABEL[f.severity] || f.severity),
                    h('span', { class: 'ri-tag' }, String(f.surface || 'mcp').toUpperCase()),
                    f.owasp ? h('span', { class: 'ri-muted mono' }, f.owasp) : null,
                    h('div', { class: 'ri-finding-body' },
                        h('div', { class: 'ri-finding-t' }, f.title || ''),
                        f.detail ? h('div', { class: 'ri-finding-d' }, f.detail) : null,
                    ),
                )))
            : h('div', { class: 'ri-empty compact ok' }, icon('shield-check'), ' 未检出 MCP、Hooks 或自定义 Skill 安全风险。');

        const clearPin = async (srv) => {
            const isAll = srv === '*';
            const ok = await confirmDialog({
                title: isAll ? '清除全部 MCP 指纹钉扎？' : `重置「${srv}」的工具指纹钉扎？`,
                message: '清除后，下次连接该 MCP 时会自动以当前工具定义重新生成 SHA-256 钉扎基线（仅在确认 MCP 为合法升级后执行）。',
                ok: '确认重置',
            });
            if (!ok) return;
            const r = await call('shield.clearPin', srv);
            toast(r?.cleared ? `已重置 ${r.cleared} 个 MCP 服务的指纹钉扎` : '没有需要重置的钉扎记录', 'info', 2200);
            void render();
        };

        const pinHead = h('div', { class: 'ri-sec-head' },
            h('h4', null, `MCP Rug-Pull 工具指纹钉扎（${pins.servers.length} 个服务 / ${pins.totalTools} 个工具）`),
            pins.servers.length >= 2
                ? h('button', { type: 'button', class: 'btn sm ghost', onclick: () => void clearPin('*') }, '全部重置')
                : null,
        );
        const pinsEl = pins.servers.length
            ? h('div', { class: 'ri-list' }, ...pins.servers.map(s =>
                h('div', { class: 'ri-row' },
                    icon('plug'),
                    h('b', { class: 'ri-srv' }, s.server),
                    h('span', { class: 'ri-muted' }, `${s.toolCount} 个工具`),
                    s.latestPinnedAt ? h('span', { class: 'ri-muted mono' }, s.latestPinnedAt.slice(0, 10)) : null,
                    h('span', { class: 'grow' }),
                    h('button', {
                        type: 'button',
                        class: 'btn sm ghost',
                        title: '合法升级该 MCP 后清除旧指纹，下次连接自动重新钉扎',
                        onclick: () => void clearPin(s.server),
                    }, '重新钉扎'),
                )))
            : h('div', { class: 'ri-empty compact' }, '尚无已钉扎的外置 MCP 工具指纹（首次连接外置 MCP 时自动写入 mcp-tool-pins.json）。');

        bodyEl.replaceChildren(
            hero,
            h('div', { class: 'ri-sec' }, h('h4', null, '静态审计发现'), findingsEl),
            h('div', { class: 'ri-sec' }, pinHead, pinsEl),
        );
    }

    async function renderInstincts(seq) {
        if (!loc) {
            bodyEl.replaceChildren(h('div', { class: 'ri-empty' }, '请先选择一个工作区项目，再查看该项目的程序性本能记忆。'));
            return;
        }
        const res = await call('instincts.list', loc, { includeDemoted: showDemoted });
        if (seq !== loadSeq) return;
        const items = Array.isArray(res?.items) ? res.items : [];
        const promoted = items.filter(i => i.effectiveStatus === 'promoted' || i.effectiveConfidence >= 0.8).length;
        const active = items.filter(i => i.effectiveStatus !== 'demoted').length;

        const bar = h('div', { class: 'ri-sum' },
            h('span', { class: 'ri-stat' }, h('b', null, String(items.length)), ' 条本能记忆'),
            h('span', { class: 'ri-stat' }, `活跃 ${active} · 已晋升 ${promoted}`),
            h('span', { class: 'grow' }),
            h('label', { class: 'ri-chk' },
                h('input', {
                    type: 'checkbox',
                    checked: showDemoted,
                    onchange: (e) => {
                        showDemoted = Boolean(e.target.checked);
                        void render();
                    },
                }),
                '显示已降级',
            ),
            h('button', { type: 'button', class: 'icon-btn sm', title: '刷新', onclick: () => void render() }, icon('refresh')),
        );

        const reinforce = async (id, outcome) => {
            try {
                await call('instincts.reinforce', loc, id, outcome);
                toast(outcome === 'helped' ? '已强化置信度' : '已下调置信度', 'info', 1500);
                void render();
            }
            catch (e) { errorToast(e); }
        };
        const del = async (id) => {
            try {
                await call('instincts.remove', loc, id);
                toast('已删除该条本能记忆', 'info', 1500);
                void render();
            }
            catch (e) { errorToast(e); }
        };

        const listEl = items.length
            ? h('div', { class: 'ri-list' }, ...items.map(it => {
                const eff = Number(it.effectiveConfidence ?? it.confidence ?? 0);
                const pct = Math.max(0, Math.min(100, Math.round(eff * 100)));
                const st = it.effectiveStatus || it.status || 'active';
                const stCls = st === 'promoted' ? 'ok' : st === 'demoted' ? 'bad' : eff >= 0.7 ? 'ok' : 'muted';
                return h('div', { class: `ri-inst${st === 'demoted' ? ' is-demoted' : ''}` },
                    h('div', { class: 'ri-inst-top' },
                        h('span', { class: 'ri-tag' }, it.domain || 'general'),
                        h('span', { class: `ri-badge ${stCls}` }, `${INST_STATUS[st] || st} · ${eff.toFixed(2)}`),
                        h('span', { class: 'ri-bar', title: `有效置信度 ${pct}%（7 天宽限 + 30 天半衰期）` }, h('i', { style: `width:${pct}%` })),
                        h('span', { class: 'ri-muted' }, `✓${it.helped ?? 0} / ✗${it.failed ?? 0}`),
                        it.lastUsedAt ? h('span', { class: 'ri-muted' }, ago(it.lastUsedAt)) : null,
                        h('span', { class: 'grow' }),
                        h('button', { type: 'button', class: 'btn sm ghost', title: '标记本条有效，提升置信度', onclick: () => void reinforce(it.id, 'helped') }, '+1'),
                        h('button', { type: 'button', class: 'btn sm ghost', title: '标记本条失效，降低置信度', onclick: () => void reinforce(it.id, 'failed') }, '-1'),
                        h('button', { type: 'button', class: 'icon-btn sm', title: '删除本条记忆', onclick: () => void del(it.id) }, icon('trash')),
                    ),
                    h('div', { class: 'ri-inst-rule' },
                        h('div', null, h('b', null, '触发：'), it.trigger || ''),
                        h('div', null, h('b', null, '动作：'), it.action || ''),
                        it.evidence ? h('div', { class: 'ri-inst-ev' }, `依据：${it.evidence}`) : null,
                    ),
                );
            }))
            : h('div', { class: 'ri-empty compact' }, '当前工作区还没有记录本能记忆（当 Agent 从工具失败中成功恢复时会自动提炼并脱敏落盘，≥0.70 将静默注入系统提示）。');

        bodyEl.replaceChildren(bar, listEl);
    }

    const foot = h('div', { class: 'actions', style: 'justify-content:flex-end' },
        h('button', { type: 'button', class: 'btn sm ghost', onclick: () => closeDlg?.() }, icon('x'), '关闭'));
    closeDlg = openDialog({
        title: '运行时洞察 · 交付物 / 安全姿态 / 本能记忆',
        message: '100% 本地零模型开销：核验真实产出文件、审计 MCP/Hooks/Skills 指纹，并管理项目沉淀的程序性本能记忆。',
        wide: true,
        body: h('div', { class: 'ri-modal' }, tabBar, bodyEl, foot),
    });
    void render();
    return closeDlg;
}
