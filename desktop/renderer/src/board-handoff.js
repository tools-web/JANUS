// Presentation-only handoff. No transcripts, raw clues, answers, usernames or service calls.
// Per-snapshot row numbers are intentionally not session/challenge identifiers.
const LIMIT = 12;
const count = n => Number.isSafeInteger(n) && n >= 0 ? n : null;
const displayCount = n => count(n) ?? '未知';
const localGroups = ['本地已解', '候选待核对', '有思路 / 有记录', '待处理'];
const platformStates = new Map([['working','标记在做'], ['candidate','候选待核对'], ['blocked','受阻'], ['result_conflict','平台状态冲突，待核对'], ['todo','待做']]);
const localStates = new Map([['solved','已确认结果'], ['candidate','候选待核对'], ['solving','在做'], ['working','计划进行中'],
    ['pausedPlan','上次计划在做'], ['planned','计划待办'], ['donePlan','计划项完成，未确认结果'],
    ['approach','有思路'], ['hypothesis','假设待验证'], ['evidence','已有记录']]);
// Inspect only each possible public JOSE header, not claims or signatures. Dots
// by themselves are ordinary in challenge names; no signature verification here.
function hasCompactCredential(title) {
    // Look at overlapping candidates: a display prefix can itself be base64url, e.g. round-.
    for (const [, segment] of title.matchAll(/(?=([A-Za-z0-9_-]{4,})\.[A-Za-z0-9_-]*\.)/gu)) {
        try {
            const raw = atob(segment.replace(/-/g, '+').replace(/_/g, '/'));
            if (!raw.trimStart().startsWith('{')) continue;
            const header = JSON.parse(raw);
            if (typeof header.alg === 'string' || typeof header.enc === 'string' || (typeof header.typ === 'string' && header.typ.toUpperCase() === 'JWT')) return true;
        } catch { /* not a JOSE header */ }
    }
    return false;
}
function named(title) {
    // Free-form titles are opt-in. Do not export links, paths, brace-wrapped
    // answers, obvious assignments/secrets or control characters even on opt-in.
    if (typeof title !== 'string' || title.length > 100 || !/^[\p{L}\p{N}\p{M} ._·—–\-()（）【】[\]]+$/u.test(title)) return '';
    if (/(?:password|passwd|api[_ -]?key|bearer|token|secret|密码|令牌|密钥)\s*[- _.:=]/iu.test(title) || /(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-|AKIA[A-Z0-9]{12})/u.test(title)) return '';
    if (hasCompactCredential(title)) return '';
    return title.trim();
}
function label(row, i, includeTitles, source) {
    const id = source + String(i + 1).padStart(2, '0');
    if (!includeTitles) return id;
    const t = named(row?.title);
    return t ? id + ' ' + t : id + '（题名已省略）';
}
/** Safe renderer input: local is the board's row projection, never the Notes items. */
export function boardHandoffText(local, campaign, includeTitles = false) {
    const lines = ['赛况交班摘要', includeTitles === true ? '含题名，请在分享前复核。' : '匿名题号仅用于本次快照，不是平台 ID。'];
    const localRows = Array.isArray(local) ? local : [];
    if (campaign) {
        lines.push('', '【平台快照】', '已解 ' + displayCount(campaign.solved) + ' / 已发现 ' + displayCount(campaign.discovered)
            + '；剩余 ' + displayCount(campaign.remaining) + '；题单' + (campaign.inventoryComplete === true ? '已核对。' : '待核对。'));
        const warnings = [];
        if (count(campaign.pendingSubmissions) > 0) warnings.push(campaign.pendingSubmissions + ' 条提交待核对');
        if (count(campaign.blockedCount) > 0) warnings.push(campaign.blockedCount + ' 题受阻');
        if (count(campaign.conflictCount) > 0) warnings.push(campaign.conflictCount + ' 题平台状态冲突，待核对');
        if (warnings.length) lines.push('交接提醒：' + warnings.join('；') + '。');
        const next = Array.isArray(campaign.next) ? campaign.next : [];
        const shown = Math.min(next.length, LIMIT);
        if (shown) {
            lines.push('看板列出的未解题（' + shown + ' 项，不是完整题单）：');
            for (let i = 0; i < shown; i++) {
                const row = next[i];
                lines.push('• ' + label({ title: row?.name }, i, includeTitles === true, 'P') + ' · ' + (platformStates.get(row?.status) || '状态未记录'));
            }
        } else if (count(campaign.remaining) !== 0) lines.push('当前快照没有未解题明细；请对照平台记录。');
    }
    lines.push('', '【本地题目笔记】');
    if (!localRows.length) {
        lines.push('暂无带题名的本地记录。');
        if (!campaign) lines.push('没有平台快照；不能据此推断赛况或得分。');
        return lines.join('\n');
    }
    const counts = [0, 0, 0, 0], details = [[], [], [], []];
    localRows.forEach((row, i) => {
        const s = row?.status;
        const evidence = count(row?.evidenceCount) ?? 0, hypotheses = count(row?.openCount) ?? 0;
        const bucket = s === 'solved' ? 0 : s === 'candidate' ? 1
            : (row?.hasApproach === true || evidence || hypotheses || ['approach','hypothesis','evidence'].includes(s)) ? 2 : 3;
        counts[bucket]++;
        if (details[bucket].length === LIMIT) return;
        const fields = [label(row, i, includeTitles === true, 'L'), localStates.get(s) || '未记录进度'];
        if (evidence) fields.push('证据 ' + evidence);
        if (hypotheses) fields.push('待验假设 ' + hypotheses);
        details[bucket].push('• ' + fields.join(' · '));
    });
    lines.push('仅本地状态，不等于平台验收或得分。', localGroups.map((g,i) => g + ' ' + counts[i]).join('；'));
    // Put work the next teammate can take on before the completed list.
    for (const i of [1,2,3,0]) {
        if (!counts[i]) continue;
        lines.push('', localGroups[i] + '（' + counts[i] + '）', ...details[i]);
        if (counts[i] > LIMIT) lines.push('另有 ' + (counts[i] - LIMIT) + ' 项未展开。');
    }
    return lines.join('\n');
}

// No automatic clipboard writes, persistence, IPC, model calls or network requests.
export function boardHandoffControl(h, copy, isCurrent) {
    let rows = [], campaign = null;
    const field = h('textarea', { class: 'input bd-handoff-ta', rows: 6, readonly: 'readonly', spellcheck: false,
        'aria-label': '赛况交班摘要预览' });
    const titles = h('input', { type: 'checkbox', onchange: () => refresh() });
    const btn = h('button', { type: 'button', class: 'btn sm', onclick: () => {
        if (isCurrent() && el.open) copy(field.value);
    } }, '复制摘要');
    const el = h('details', { class: 'panel-section bd-handoff', hidden: true, ontoggle: () => { if (el.open) refresh(); } },
        h('summary', { class: 'bd-handoff-sum' }, h('span', null, '赛况交班摘要'), h('span', { class: 'bd-handoff-tag' }, '默认匿名')),
        h('div', { class: 'bd-handoff-body' },
            h('div', { class: 'bd-handoff-bar' }, h('label', { class: 'bd-handoff-opt' }, titles, ' 附上题名'), btn),
            h('p', { class: 'bd-handoff-hint' }, '仅汇总看板进度与计数，不含答案或证据原文；分享前可先预览。'),
            field));
    function refresh() {
        if (el.open) {
            const next = boardHandoffText(rows, campaign, titles.checked);
            if (field.value !== next) field.value = next;
        }
    }
    return {
        el,
        update(local, platform) {
            rows = local;
            campaign = platform;
            el.hidden = !platform && (!Array.isArray(local) || !local.length);
            refresh();
        },
    };
}