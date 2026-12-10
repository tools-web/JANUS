// 2.11.0：同题多路 / 多模型并发竞速协调器（Clean-room，参考 verialabs/ctf-agent BSidesSF 2026 并行竞速思路）。
// 多个并行 Task 传入相同的 race_group 时：
//   - winOn = 'flag'（默认）：任一路在工具输出或回复中率先捕获非占位符 Flag，立刻广播 abort('race-won') 终止其余冗余轨道；
//   - winOn = 'first_done'：任一路率先正常完成即宣告胜出并中止其余轨道（适合编程多模型竞速）。
// 被提前终止的兄弟轨道返回清晰的非错误回执（isError: false），不污染 ErrorStreak / 自动重试。
import { findFlags } from './context.js';

const PLACEHOLDER_INNER = /^(?:|\.{2,}|x+|0+|test(?:_?flag)?|example(?:_?flag)?|dummy|fake|sample|placeholder|redacted|your[_-]?flag(?:[_-]?here)?|flag[_-]?here|insert[_-]?here|todo|none|null|undefined|aaa+|123456?|ctf|demo|abc+)$/i;

/** 过滤明显占位符 / 示例假旗（如 flag{...}、flag{example}、flag{test}），避免误杀正在真正利用的兄弟轨道 */
export function isPlaceholderFlag(raw) {
    const s = String(raw ?? '').trim();
    const open = s.indexOf('{');
    const close = s.lastIndexOf('}');
    if (open < 0 || close <= open + 1)
        return true;
    const inner = s.slice(open + 1, close).trim();
    if (inner.length < 3)
        return true;
    if (PLACEHOLDER_INNER.test(inner))
        return true;
    if (/^(?:xxx+|your_|example_|sample_|dummy_|fake_|replace_me|<[^>]+>|\$\{[^}]+\})/i.test(inner))
        return true;
    return false;
}

/** 从原始文本中抽取候选真实 Flag（自动过滤常见占位符；复用 context.js findFlags 与自定义赛题格式） */
export function extractRaceFlags(text, formats = '') {
    if (!text || typeof text !== 'string')
        return [];
    const synthetic = [{ role: 'assistant', content: [{ type: 'text', text }] }];
    const found = findFlags(synthetic, [], formats);
    return found.filter(f => !isPlaceholderFlag(f));
}

/** 生成被首旗/首完竞速提前取消的兄弟轨道简报（供主 Agent 复用胜者结果） */
export function formatRaceLostNote(winner, group) {
    const secs = ((winner.elapsedMs ?? 0) / 1000).toFixed(1);
    const who = winner.model ? `${winner.label} (${winner.model})` : winner.label;
    const flagPart = winner.flag ? ` | flag: ${winner.flag}` : '';
    return `[Race "${group}" won by ${who} (${winner.id}) in ${secs}s${flagPart}. This sibling track was cancelled automatically to save time and tokens. Proceed directly with the winner's result — do NOT retry this track.]`;
}

export class RaceCoordinator {
    groups = new Map();
    history = [];
    maxHistory = 24;
    totalCancelled = 0;

    static normalizeGroup(name) {
        return String(name ?? '').trim().slice(0, 80);
    }

    /** 将一条子 Agent 轨道注册到 race_group；若该组已决出胜者，立即返回 alreadyWon 与 winner 并中止当前 controller */
    register(rawGroup, { id, label = '', model = '', controller, winOn = 'flag', startedAt = Date.now(), onWin } = {}) {
        const group = RaceCoordinator.normalizeGroup(rawGroup);
        if (!group || !id || !controller)
            return { active: false, group: '', alreadyWon: false, winner: null };
        let g = this.groups.get(group);
        if (!g) {
            g = {
                name: group,
                winOn: winOn === 'first_done' ? 'first_done' : 'flag',
                startedAt,
                entries: new Map(),
                winner: null,
                settledAt: 0,
            };
            this.groups.set(group, g);
        }
        if (g.winner) {
            try {
                if (!controller.signal.aborted)
                    controller.abort('race-won');
            }
            catch { }
            this.totalCancelled++;
            g.winner.cancelledSiblings = (g.winner.cancelledSiblings ?? 0) + 1;
            return { active: true, group, alreadyWon: true, winner: g.winner };
        }
        g.entries.set(id, { id, label: label || id, model: model || '', controller, startedAt, onWin });
        return { active: true, group, alreadyWon: false, winner: null };
    }

    /** 扫描某条轨道的实时输出（工具结果或最终回复），命中非占位符 Flag 时立刻锁定胜者并中止所有兄弟轨道 */
    checkText(rawGroup, id, text, { formats = '', now = Date.now() } = {}) {
        const group = RaceCoordinator.normalizeGroup(rawGroup);
        const g = this.groups.get(group);
        if (!g || g.winner || g.winOn !== 'flag')
            return null;
        const entry = g.entries.get(id);
        if (!entry)
            return null;
        const flags = extractRaceFlags(text, formats);
        if (!flags.length)
            return null;
        return this.declareWin(group, id, { flag: flags[0], flags, reason: 'flag', now });
    }

    /** 在 winOn='first_done' 模式下，率先正常完成的轨道调用此方法宣告胜出 */
    noteCompleted(rawGroup, id, { now = Date.now() } = {}) {
        const group = RaceCoordinator.normalizeGroup(rawGroup);
        const g = this.groups.get(group);
        if (!g || g.winner || g.winOn !== 'first_done')
            return null;
        if (!g.entries.has(id))
            return null;
        return this.declareWin(group, id, { flag: '', flags: [], reason: 'first_done', now });
    }

    /** 原子宣告胜者（仅首次调用生效），并向组内其余未中止的兄弟控制器发送 abort('race-won') */
    declareWin(rawGroup, id, { flag = '', flags = [], reason = 'flag', now = Date.now() } = {}) {
        const group = RaceCoordinator.normalizeGroup(rawGroup);
        const g = this.groups.get(group);
        if (!g || g.winner)
            return null;
        const entry = g.entries.get(id);
        if (!entry)
            return null;
        const cancelledIds = [];
        for (const [otherId, other] of g.entries) {
            if (otherId === id)
                continue;
            try {
                if (!other.controller.signal.aborted) {
                    other.controller.abort('race-won');
                    cancelledIds.push(otherId);
                }
            }
            catch { }
        }
        this.totalCancelled += cancelledIds.length;
        const winner = {
            group,
            id: entry.id,
            label: entry.label,
            model: entry.model,
            flag,
            flags: flags.length ? flags : (flag ? [flag] : []),
            reason,
            elapsedMs: Math.max(0, now - entry.startedAt),
            wonAt: now,
            cancelledSiblings: cancelledIds.length,
            cancelledIds,
        };
        g.winner = winner;
        g.settledAt = now;
        this.history.push(winner);
        if (this.history.length > this.maxHistory)
            this.history.splice(0, this.history.length - this.maxHistory);
        try {
            entry.onWin?.(winner);
        }
        catch { }
        return winner;
    }

    /** 查询该轨道是否因同组其他轨道胜出而被取消 */
    winnerIfLost(rawGroup, id) {
        const group = RaceCoordinator.normalizeGroup(rawGroup);
        const g = this.groups.get(group);
        if (!g?.winner || g.winner.id === id)
            return null;
        return g.winner;
    }

    /** 轨道退出时注销；当组内活跃轨道全部清空时释放 group 槽位，避免同名新竞速复用旧结果 */
    unregister(rawGroup, id) {
        const group = RaceCoordinator.normalizeGroup(rawGroup);
        const g = this.groups.get(group);
        if (!g)
            return;
        g.entries.delete(id);
        if (g.entries.size === 0)
            this.groups.delete(group);
    }

    summary() {
        return {
            activeGroups: this.groups.size,
            completedWins: this.history.length,
            totalCancelledSiblings: this.totalCancelled,
            recentWins: this.history.slice(-5).map(w => ({
                group: w.group,
                winnerId: w.id,
                label: w.label,
                model: w.model,
                flag: w.flag ? `${w.flag.slice(0, 12)}…` : '',
                reason: w.reason,
                elapsedMs: w.elapsedMs,
                cancelledSiblings: w.cancelledSiblings,
            })),
        };
    }
}
