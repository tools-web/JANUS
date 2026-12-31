// 2.6.69：会话实时「上下文 · KV 缓存 · 轨迹健康」零开销体检弹窗与一键优化操作台
import { call } from './api.js';
import { fmtTokens, h, icon } from './dom.js';
import { errorToast, openDialog, toast } from './ui.js';

export function gradeTone(grade) {
    if (grade === 'A') return 'ok';
    if (grade === 'B') return 'info';
    if (grade === 'C') return 'warn';
    return 'bad';
}

export function formatContextHealthSummary(audit) {
    if (!audit || audit.empty) {
        return {
            grade: 'A',
            score: 100,
            tone: 'ok',
            pct: 0,
            cacheLabel: '暂无数据',
            cacheSub: '发出一轮对话后统计 KV 前缀复用',
            prunableLabel: '0',
            prunableSub: '暂无可裁剪大输出',
            toolsLabel: '0 次',
            toolsSub: '错误率 0% · 重试循环 0',
            qualityLabel: '良好',
            qualitySub: '无重复全读或未验证修改',
        };
    }
    const kv = audit.kvCache || {};
    const tools = audit.tools || {};
    const pct = Number.isFinite(audit.activeWindowPct)
        ? Math.max(0, Math.min(100, Math.round(audit.activeWindowPct)))
        : (audit.contextWindow ? Math.min(100, Math.round(((audit.activeTokensEst || 0) / audit.contextWindow) * 100)) : 0);
    const dupCount = Array.isArray(tools.duplicateReads) ? tools.duplicateReads.length : 0;
    const unvCount = Array.isArray(tools.unverifiedEdits) ? tools.unverifiedEdits.length : 0;
    return {
        grade: audit.grade || 'A',
        score: Number.isFinite(audit.score) ? audit.score : 100,
        tone: gradeTone(audit.grade || 'A'),
        pct,
        cacheLabel: kv.hitRatePct == null ? '未报告' : `${kv.hitRatePct}%`,
        cacheSub: kv.totalInputTokens > 0
            ? `命中 ${fmtTokens(kv.cacheReadTokens || 0)} / 总输入 ${fmtTokens(kv.totalInputTokens)}`
            : '当前服务未上报缓存统计',
        prunableLabel: tools.prunableTokensEst > 0 ? `~${fmtTokens(tools.prunableTokensEst)}` : '0',
        prunableSub: tools.bloatedCount > 0 ? `${tools.bloatedCount} 条早期超大工具输出` : '上下文紧凑，无冗余大输出',
        toolsLabel: `${tools.totalCalls || 0} 次`,
        toolsSub: `错误率 ${tools.errorRatePct || 0}% · 连续重试循环 ${tools.retryLoops || 0}`,
        qualityLabel: dupCount || unvCount ? `${dupCount + unvCount} 项提醒` : '良好',
        qualitySub: `重复全读 ${dupCount} · 改后未检 ${unvCount}`,
    };
}

export function openContextHudModal(sid, hooks = {}) {
    if (!sid) {
        toast('请先打开一个会话再查看上下文与轨迹体检');
        return null;
    }
    let disposed = false;
    let loading = true;
    let busyAction = '';
    let audit = null;
    let ctxInfo = null;
    let errorMsg = '';
    let closeDlg = null;

    const headEl = h('div', { class: 'chud-head' });
    const barEl = h('div', { class: 'chud-bar-sec' });
    const gridEl = h('div', { class: 'chud-grid' });
    const bodyEl = h('div', { class: 'chud-details' });
    const footEl = h('div', { class: 'chud-foot' });
    const root = h('div', { class: 'chud-modal' }, headEl, barEl, gridEl, bodyEl, footEl);

    const COLORS = ['var(--ctx-1)', 'var(--ctx-2)', 'var(--ctx-3)', 'var(--ctx-4)', 'var(--ctx-5)', 'var(--ctx-6)', 'var(--amber)', 'var(--accent)'];

    async function refresh() {
        loading = true;
        errorMsg = '';
        render();
        try {
            const [a, c] = await Promise.all([
                call('harness.trajectoryAudit', sid),
                call('chat.context', sid).catch(() => null),
            ]);
            if (disposed) return;
            audit = a;
            ctxInfo = c;
        }
        catch (err) {
            if (!disposed) errorMsg = String(err?.message || err || '读取会话体检数据失败');
        }
        finally {
            if (!disposed) {
                loading = false;
                render();
            }
        }
    }

    async function runAction(kind, fn) {
        if (busyAction || hooks.isRunning?.()) return;
        busyAction = kind;
        render();
        try {
            await fn?.();
            if (kind === 'prune' && !disposed) {
                await refresh();
            }
            else if (!disposed) {
                closeDlg?.();
            }
        }
        catch (err) {
            if (!disposed) errorToast(err);
        }
        finally {
            if (!disposed) {
                busyAction = '';
                render();
            }
        }
    }

    function render() {
        const running = Boolean(hooks.isRunning?.());
        if (loading && !audit) {
            headEl.replaceChildren(h('span', { class: 'field-hint' }, h('span', { class: 'spinner' }), ' 正在扫描当前会话轨迹与 KV 缓存效率…'));
            barEl.replaceChildren();
            gridEl.replaceChildren();
            bodyEl.replaceChildren();
            footEl.replaceChildren();
            return;
        }
        if (errorMsg) {
            headEl.replaceChildren(h('span', { class: 'dfir-pill bad' }, '体检失败'), h('span', { class: 'field-hint' }, errorMsg));
            barEl.replaceChildren();
            gridEl.replaceChildren();
            bodyEl.replaceChildren();
            footEl.replaceChildren(h('button', { type: 'button', class: 'btn sm', onclick: () => void refresh() }, icon('refresh'), '重试'));
            return;
        }
        const sum = formatContextHealthSummary(audit);
        const winTokens = ctxInfo?.window || audit?.contextWindow || 128_000;
        const usedTokens = ctxInfo?.used ?? audit?.activeTokensEst ?? 0;
        const pct = Math.min(100, Math.round((usedTokens / Math.max(1, winTokens)) * 100));
        const pctTone = pct >= 85 ? 'bad' : pct >= 68 ? 'warn' : 'ok';

        headEl.replaceChildren(
            h('span', { class: `chud-grade ${sum.tone}` }, sum.grade),
            h('div', { class: 'chud-head-copy' },
                h('b', null, `${audit?.title || '当前会话'} · 健康评分 ${sum.score}/100`),
                h('small', null, `${audit?.model || '当前模型'} · ${audit?.userTurns || 0} 轮对话${running ? ' · 运行中' : ''}`)),
            h('span', { class: 'grow' }),
            h('button', { type: 'button', class: 'btn sm ghost', disabled: loading, onclick: () => void refresh() }, icon('refresh'), '刷新'));

        const segs = Array.isArray(ctxInfo?.parts) && ctxInfo.parts.length
            ? ctxInfo.parts.map((p, i) => h('i', {
                style: `width:${Math.max(0.8, (p.tokens / Math.max(1, winTokens)) * 100)}%; background:${COLORS[i % COLORS.length]}`,
                title: `${p.label}：${fmtTokens(p.tokens)}`,
            }))
            : [h('i', { class: `chud-fill ${pctTone}`, style: `width:${pct}%` })];

        barEl.replaceChildren(
            h('div', { class: 'chud-bar-top' },
                h('span', null, '活跃上下文占用'),
                h('b', { class: pctTone }, `${fmtTokens(usedTokens)} / ${fmtTokens(winTokens)}（${pct}%）`)),
            h('div', { class: 'ctx-bar chud-bar' }, ...segs));

        const tile = (label, val, sub, tone = '') => h('div', { class: `chud-tile ${tone}` },
            h('span', { class: 'chud-tl' }, label),
            h('strong', { class: 'chud-tv' }, val),
            h('small', { class: 'chud-ts' }, sub));

        gridEl.replaceChildren(
            tile('KV 缓存命中率', sum.cacheLabel, sum.cacheSub, audit?.kvCache?.hitRatePct != null && audit.kvCache.hitRatePct < 30 ? 'warn' : ''),
            tile('可裁剪大工具输出', sum.prunableLabel, sum.prunableSub, (audit?.tools?.prunableTokensEst || 0) >= 3000 ? 'warn' : ''),
            tile('工具调用与错误', sum.toolsLabel, sum.toolsSub, (audit?.tools?.retryLoops || 0) > 0 ? 'bad' : ''),
            tile('代码与读取健康', sum.qualityLabel, sum.qualitySub, ((audit?.tools?.duplicateReads?.length || 0) + (audit?.tools?.unverifiedEdits?.length || 0)) > 0 ? 'warn' : 'ok'));

        const sections = [];
        const cd = audit?.cacheDiagnostics;
        const de = audit?.deadEnds;
        const rc = audit?.races;
        const fo = audit?.outputFold;
        const ts = audit?.toolScheduler;
        if (cd || de?.count || rc?.completedWins || fo?.calls || ts?.parallelBatches || ts?.dedupedCalls) {
            const stateLabel = cd?.state === 'warm' ? '已预热命中' : cd?.state === 'stale' ? 'TTL 已过期（下轮将免费瘦身）' : '冷启动';
            const rows = [];
            if (cd) {
                rows.push(h('div', { class: `chud-rx ${cd.breakCount > 0 ? 'warn' : 'ok'}` },
                    h('b', null, `Prompt Cache 状态：${stateLabel}（TTL ${Math.round((cd.ttlSec || 300) / 60)}m · 断层 ${cd.breakCount || 0} 次 · 空闲免费瘦身 ${cd.idleMicrocompacts || 0} 次${cd.idleSavedTokens ? ` / 省 ~${fmtTokens(cd.idleSavedTokens)}` : ''}）`),
                    cd.lastBreak ? h('p', null, `最近一次断层（第 ${cd.lastBreak.turn} 轮，约损失 ${fmtTokens(cd.lastBreak.lostTokens || 0)} cached tokens）：${cd.lastBreak.diagnosis}`) : null));
            }
            if (ts && (ts.parallelBatches > 0 || ts.dedupedCalls > 0)) {
                rows.push(h('div', { class: 'chud-rx ok' },
                    h('b', null, `并行调度与去重加速：${ts.parallelBatches || 0} 批并行只读（峰值宽 ${ts.maxBatchSize || 1}）${ts.dedupedCalls ? ` · 同批次去重 ${ts.dedupedCalls} 次（省 ~${fmtTokens(ts.savedTokensEst || 0)} tokens）` : ''}`)));
            }
            if (fo?.calls > 0) {
                rows.push(h('div', { class: 'chud-rx ok' },
                    h('b', null, `终端输出去噪折叠：已折叠 ${fo.calls} 次冗长输出 · 累计节省 ~${fmtTokens(fo.savedTokensEst || Math.round((fo.savedChars || 0) / 3))} tokens（界面保留原文）`)));
            }
            if (de?.count > 0) {
                rows.push(h('div', { class: `chud-rx ${de.repeatHits > 0 ? 'warn' : 'info'}` },
                    h('b', null, `死路经验去重账本：已记 ${de.count} 条失败尝试${de.repeatHits ? ` · 已拦截提醒重复试错 ${de.repeatHits} 次` : ''}（跨压缩保留）`),
                    de.recent?.length ? h('p', null, `最近：${de.recent.slice(-2).map(x => `${x.label}${x.scope ? ` [${x.scope}]` : ''} → ${x.reason}`).join('；')}`) : null));
            }
            if (rc?.completedWins > 0) {
                rows.push(h('div', { class: 'chud-rx ok' },
                    h('b', null, `并行竞速（First-Wins）：已完成 ${rc.completedWins} 组 · 自动终止 ${rc.totalCancelledSiblings || 0} 路冗余轨道`)));
            }
            if (rows.length) {
                sections.push(h('div', { class: 'chud-sec' },
                    h('h4', null, '运行时缓存断层与加速遥测'),
                    h('div', { class: 'chud-rx-list' }, ...rows)));
            }
        }
        // 2.53.0：显式执行状态机 / Reflexion 自我反思 / 工具面健康度 / 中间件与嵌套 Span 遥测控制室
        const fl = audit?.flow;
        const rxm = audit?.reflexion;
        const tsf = audit?.toolSurface;
        const sp = audit?.spans;
        const bg = audit?.budget;
        const em = audit?.episodicMemory;
        const bs = audit?.branchSearch;
        const rk = audit?.actionRisk;
        const sal = audit?.salience;
        const spec = audit?.specOracle;
        if (fl?.totalSteps || rxm?.critiquesIssued || rxm?.lessonCount || tsf?.totalTools || sp?.totalSpans || bg?.usedTokens || em?.totalEpisodes || bs?.totalBranches || rk?.totalAssessed || sal?.prunedCalls || spec?.oracleTotal || spec?.handoffCount) {
            const archRows = [];
            if (fl?.totalSteps) {
                const gateTxt = fl.verificationGate === 'passed' ? '已验通过' : fl.verificationGate === 'failed' ? '验收未过' : fl.verificationGate === 'unverified' ? '待验收' : '无代码改动';
                const flTone = fl.verificationGate === 'failed' ? 'bad' : fl.verificationGate === 'unverified' ? 'warn' : 'ok';
                archRows.push(h('div', { class: `chud-rx ${flTone}` },
                    h('b', null, `执行状态机：当前 ${fl.phase} · 共 ${fl.totalSteps} 步 · 改动 ${fl.modifiedFileCount || 0} 文件 · 门禁「${gateTxt}」`),
                    fl.nextAction ? h('p', null, `建议下一步：${fl.nextAction}`) : null));
            }
            if (bg && (bg.usedTokens > 0 || bg.avgBurnPerTurn > 0)) {
                const bgTone = bg.reserveStatus === 'reserve_low' ? 'bad' : bg.reserveStatus === 'caution' ? 'warn' : 'ok';
                archRows.push(h('div', { class: `chud-rx ${bgTone}` },
                    h('b', null, `PEVR 预算守卫：剩余 ${bg.remainingPct ?? 100}%（${fmtTokens(bg.remainingTokens || 0)}）· 均耗 ~${fmtTokens(bg.avgBurnPerTurn || 0)}/轮${bg.estimatedTurnsRemaining != null ? ` · 预估可续航 ${bg.estimatedTurnsRemaining} 轮` : ''}${bg.burnSpikes ? ` · 峰值 ${bg.burnSpikes} 次` : ''}`)));
            }
            if (bs && (bs.totalBranches > 0 || bs.complexity?.score)) {
                const bsTone = bs.prunedCount > 0 ? 'warn' : bs.evaluatorRecommended ? 'info' : 'ok';
                archRows.push(h('div', { class: `chud-rx ${bsTone}` },
                    h('b', null, `LATS 假设树与复杂度路由：${bs.complexity?.tier || 'balanced'}（${bs.complexity?.score ?? 20}/100）· 共 ${bs.totalBranches || 0} 分支 · 剪枝 ${bs.prunedCount || 0} · 回溯 ${bs.backtracks || 0}${bs.evaluatorRecommended ? ' · 建议独立复核' : ''}`),
                    bs.activeBranch?.label ? h('p', null, `当前活跃分支（${bs.activeBranch.id}）：${bs.activeBranch.label}`) : null));
            }
            if (em && (em.totalEpisodes > 0 || em.recallHits > 0)) {
                archRows.push(h('div', { class: `chud-rx ${em.recallHits > 0 ? 'ok' : 'info'}` },
                    h('b', null, `跨会话项目情景记忆：累计 ${em.totalEpisodes || 0} 条（已验配方 ${em.verifiedRecipes || 0} 条）· 本会话召回 ${em.recallHits || 0} 次 · 新增 ${em.storedThisSession || 0} 条`),
                    em.recent?.length ? h('p', null, `最近沉淀：${em.recent.slice(-2).map(e => `[${e.kind}] ${e.verifyCmd || e.summary}`).join('；')}`) : null));
            }
            if (rk && rk.totalAssessed > 0) {
                const rkTone = rk.grade === 'D_HIGH_BLAST' ? 'bad' : rk.grade === 'C_ELEVATED' ? 'warn' : 'ok';
                archRows.push(h('div', { class: `chud-rx ${rkTone}` },
                    h('b', null, `动作风险分级与爆炸半径：${rk.grade} · 已评估 ${rk.totalAssessed} 次（高影响 ${rk.highRiskCount || 0} 次 · 外呼/命令 ${rk.externalOpsCount || 0} 次 · 峰值 ${rk.maxScore || 0}）`),
                    rk.recentHighRisk?.length ? h('p', null, `最近高危：${rk.recentHighRisk.slice(-2).map(x => `${x.tool} (${x.reason})`).join('；')}`) : null));
            }
            if (sal && sal.prunedCalls > 0) {
                archRows.push(h('div', { class: 'chud-rx ok' },
                    h('b', null, `显著性上下文提纯（Attention Sinks）：已提纯 ${sal.prunedCalls} 次超大输出 · 剔除 ${sal.omittedLines || 0} 行噪声 · 约省 ~${fmtTokens(sal.savedTokensEst || 0)} tokens`)));
            }
            if (spec && (spec.oracleTotal > 0 || spec.handoffCount > 0 || spec.scopeDriftCount > 0)) {
                const spTone = spec.exhausted ? 'bad' : spec.scopeDriftCount > 0 ? 'warn' : spec.status === 'verified' ? 'ok' : 'info';
                archRows.push(h('div', { class: `chud-rx ${spTone}` },
                    h('b', null, `规范验收预言机 & A2A 信封：${spec.status} · Oracle ${spec.oraclePassed || 0}/${spec.oracleTotal || 0}（φ=${spec.repairMultiplier ?? 1}）· 越界 ${spec.scopeDriftCount || 0} · A2A 交接 ${spec.handoffCount || 0} 次 · #${spec.provenanceHash || 'init'}`)));
            }
            if (rxm && (rxm.critiquesIssued > 0 || rxm.lessonCount > 0 || rxm.rollbackAdvisories > 0)) {
                const rxTone = rxm.rollbackAdvisories > 0 ? 'bad' : rxm.lessonCount > 0 ? 'ok' : 'info';
                archRows.push(h('div', { class: `chud-rx ${rxTone}` },
                    h('b', null, `Reflexion 反思引擎：反思 ${rxm.critiquesIssued || 0} 次 · 回滚建议 ${rxm.rollbackAdvisories || 0} 次 · 已蒸馏程序化经验 ${rxm.lessonCount || 0} 条`),
                    rxm.recentLessons?.length ? h('p', null, `最近经验：${rxm.recentLessons.slice(-2).map(l => `[${l.category}] ${l.resolvedBy}`).join('；')}`) : null));
            }
            if (tsf?.totalTools) {
                const tsTone = tsf.status === 'overloaded' ? 'bad' : tsf.status === 'elevated' ? 'warn' : 'ok';
                archRows.push(h('div', { class: `chud-rx ${tsTone}` },
                    h('b', null, `工具面健康度（${tsf.status}）：挂载 ${tsf.totalTools} 项工具（含 MCP ${tsf.mcpCount || 0} 项 / 未使用 ${tsf.unusedMcpCount || 0} 项）· 约占上下文 ${tsf.schemaPct || 0}%`)));
            }
            if (sp?.totalSpans) {
                const mwAlerts = sp.middleware?.alertCount || 0;
                const spTone = mwAlerts > 0 ? 'warn' : sp.errorSpans > 0 ? 'info' : 'ok';
                const slowTop = sp.slowest?.[0];
                archRows.push(h('div', { class: `chud-rx ${spTone}` },
                    h('b', null, `Span 追踪与中间件：${sp.totalSpans} 条调用 Span · P50 ${sp.p50Ms || 0}ms / P95 ${sp.p95Ms || 0}ms · 护栏告警 ${mwAlerts} 次`),
                    slowTop ? h('p', null, `最慢调用：${slowTop.name}${slowTop.target ? ` (${slowTop.target})` : ''} · ${slowTop.durationMs}ms`) : null));
            }
            if (archRows.length) {
                sections.push(h('div', { class: 'chud-sec' },
                    h('h4', null, 'Agent 架构控制室（状态机 · Reflexion · 工具面 · Span 追踪）'),
                    h('div', { class: 'chud-rx-list' }, ...archRows)));
            }
        }
        const rx = Array.isArray(audit?.prescriptions) ? audit.prescriptions : [];
        if (rx.length) {
            sections.push(h('div', { class: 'chud-sec' },
                h('h4', null, '诊断建议'),
                h('div', { class: 'chud-rx-list' }, ...rx.map(p => h('div', { class: `chud-rx ${p.level || 'ok'}` },
                    h('b', null, p.title || p.code),
                    p.action ? h('p', null, p.action) : null)))));
        }
        const topTools = Array.isArray(audit?.tools?.topTools) ? audit.tools.topTools.slice(0, 6) : [];
        if (topTools.length) {
            const maxN = Math.max(1, ...topTools.map(t => t.count || 0));
            sections.push(h('div', { class: 'chud-sec' },
                h('h4', null, '高频工具调用分布'),
                h('div', { class: 'chud-tools' }, ...topTools.map(t => h('div', { class: 'chud-tool-row' },
                    h('span', { class: 'chud-tname mono' }, t.name),
                    h('div', { class: 'chud-tbar' }, h('i', { style: `width:${Math.max(4, Math.round(((t.count || 0) / maxN) * 100))}%` })),
                    h('span', { class: 'chud-tcnt mono' }, String(t.count || 0)))))));
        }
        bodyEl.replaceChildren(...sections);

        const canPrune = !running && !busyAction && ((ctxInfo?.prunable ?? 0) > 0 || (audit?.tools?.bloatedCount ?? 0) > 0);
        const canAct = !running && !busyAction;
        footEl.replaceChildren(
            h('button', { type: 'button', class: 'btn sm primary', disabled: !canPrune, title: '零模型消耗清理早期超大工具输出（原文自动归档）', onclick: () => void runAction('prune', hooks.pruneTools) },
                busyAction === 'prune' ? h('span', { class: 'spinner' }) : icon('compress'), '一键清理大输出'),
            h('button', { type: 'button', class: 'btn sm', disabled: !canAct || !usedTokens, title: '把当前历史浓缩为结构化摘要（/compact）', onclick: () => void runAction('compact', hooks.compact) },
                icon('zap'), '压缩上下文'),
            h('button', { type: 'button', class: 'btn sm', disabled: !canAct, title: '离线巩固长期记忆并清理冗余笔记（/dream）', onclick: () => void runAction('dream', hooks.dream) },
                icon('spark'), '巩固记忆'),
            h('button', { type: 'button', class: 'btn sm', disabled: !canAct, title: '带着当前笔记与任务状态开启一条干净新会话（/handoff）', onclick: () => void runAction('handoff', hooks.continueNew) },
                icon('fork'), '新会话交接'),
            h('span', { class: 'grow' }),
            h('button', { type: 'button', class: 'btn sm ghost', onclick: () => closeDlg?.() }, '关闭'));
    }

    closeDlg = openDialog({
        title: '上下文 · KV 缓存 · 轨迹健康体检',
        message: '零模型消耗实时分析本会话上下文占用、KV 缓存复用与工具调用瓶颈，支持一键无损瘦身。',
        wide: true,
        body: root,
        onClose: () => { disposed = true; },
    });

    void refresh();
    return closeDlg;
}

/** 2.12.0：/skill-doctor 零开销技能静态健康体检弹窗（只读） */
export function openSkillDoctorModal(loc = '') {
    let disposed = false;
    let loading = true;
    let report = null;
    let errMsg = '';
    let closeDlg = null;

    const headEl = h('div', { class: 'chud-head' });
    const bodyEl = h('div', { class: 'chud-details' });
    const footEl = h('div', { class: 'chud-foot' });
    const root = h('div', { class: 'chud-modal' }, headEl, bodyEl, footEl);

    const render = () => {
        if (disposed) return;
        if (loading) {
            headEl.replaceChildren(h('span', { class: 'spinner' }), h('span', null, '正在静态体检所有 SKILL.md…'));
            bodyEl.replaceChildren();
            footEl.replaceChildren(h('button', { type: 'button', class: 'btn sm ghost', onclick: () => closeDlg?.() }, '关闭'));
            return;
        }
        if (errMsg || !report) {
            headEl.replaceChildren(h('b', null, errMsg || '技能体检失败'));
            bodyEl.replaceChildren();
            footEl.replaceChildren(
                h('button', { type: 'button', class: 'btn sm', onclick: () => void load() }, icon('refresh'), '重试'),
                h('span', { class: 'grow' }),
                h('button', { type: 'button', class: 'btn sm ghost', onclick: () => closeDlg?.() }, '关闭'));
            return;
        }
        const tone = gradeTone(report.grade);
        headEl.replaceChildren(
            h('span', { class: `chud-grade ${tone}` }, report.grade),
            h('div', { class: 'chud-head-copy' },
                h('b', null, `技能库健康评分 ${report.score}/100`),
                h('small', null, `共扫描 ${report.total} 份（已启用 ${report.enabledCount} 份）· 前缀描述约 ~${fmtTokens(report.prefixTokensEst || 0)} tokens · 错误 ${report.counts.errors} / 警告 ${report.counts.warnings} / 提示 ${report.counts.infos}`)),
            h('span', { class: 'grow' }),
            h('button', { type: 'button', class: 'btn sm ghost', onclick: () => void load() }, icon('refresh'), '重新体检'));

        const items = Array.isArray(report.issues) ? report.issues : [];
        bodyEl.replaceChildren(items.length
            ? h('div', { class: 'chud-rx-list' }, ...items.slice(0, 80).map(it => h('div', { class: `chud-rx ${it.level === 'error' ? 'bad' : it.level === 'warn' ? 'warn' : 'info'}` },
                h('b', null, `[${it.code}] ${it.skill}（${it.source}）：${it.message}`),
                it.hint ? h('p', null, it.hint) : null)))
            : h('div', { class: 'chud-rx ok' }, h('b', null, '全部 SKILL.md 体检通过'), h('p', null, '未发现 frontmatter 缺失、重名遮蔽、超长描述、断链引用或可疑外部指令。')));

        footEl.replaceChildren(
            h('span', { class: 'grow' }),
            h('button', { type: 'button', class: 'btn sm ghost', onclick: () => closeDlg?.() }, '关闭'));
    };

    const load = async () => {
        loading = true;
        errMsg = '';
        render();
        try {
            const res = await call('harness.skillDoctor', loc || '');
            if (!disposed) report = res;
        }
        catch (e) {
            if (!disposed) errMsg = String(e?.message || e || '技能体检失败');
        }
        finally {
            if (!disposed) {
                loading = false;
                render();
            }
        }
    };

    closeDlg = openDialog({
        title: '技能库健康体检（/skill-doctor）',
        message: '零模型消耗静态检查全部 SKILL.md 的 frontmatter、重名遮蔽、常驻描述 Token 开销、相对引用断链与外部技能可疑指令（只读）。',
        wide: true,
        body: root,
        onClose: () => { disposed = true; },
    });
    void load();
    return closeDlg;
}
