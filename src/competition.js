import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PATHS } from './config.js';
import { extractJson } from './json-reply.js';
import { nullableScore } from './competition-fields.js';
import { categoryToolHint } from './ctf-autotriage.js';

const pageSize = 100;
const keyOf = (ground, id) => `${ground}/${id}`;
/**
 * 2.6.58：平台拒收带外站前缀（de1ctf{}/pctf{}/zer0pts{}/hackim20{}/BJD{}/CTF{}）或内含空格的 Flag 时，
 * 生成标准改写建议（flag{内层} / 空格转下划线），过滤掉当前值与已提交过的指纹，帮助模型一步挽回搬运题。
 */
export function suggestFlagRewraps(candidate, state, item, instanceId = '') {
    const raw = String(candidate ?? '').trim();
    if (!raw)
        return [];
    const out = [];
    const add = (v) => {
        if (!v || v === raw || out.includes(v))
            return;
        if (state?.submissions && item) {
            const h = createHash('sha256').update(v).digest('hex');
            const claim = `${state.accountId}/${item.groundId}/${item.id}/${instanceId}/${h}`;
            if (state.submissions[claim])
                return;
        }
        out.push(v);
    };
    const m = /^([A-Za-z0-9_-]{2,24})\{([^{}]{4,200})\}$/.exec(raw);
    if (m) {
        const [, prefix, body] = m;
        const trimmed = body.trim();
        const isDynamicUuid = /^ctf2$/i.test(prefix) && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(trimmed);
        if (!isDynamicUuid) {
            if (prefix !== 'flag')
                add(`flag{${trimmed}}`);
            if (/\s/.test(trimmed)) {
                const under = trimmed.replace(/\s+/g, '_');
                add(`flag{${under}}`);
                if (prefix.toLowerCase() !== 'flag')
                    add(`${prefix}{${under}}`);
            }
        }
    }
    else if (/^[A-Za-z0-9_@.!+-]{8,128}$/.test(raw) && !/[{}]/.test(raw)) {
        add(`flag{${raw}}`);
    }
    return out;
}
const isCtfGoal = text => /(?:\bctf\b|dasctf|ctfd|gzctf|buuctf|ctf2|比赛|做题|刷题|题目|挑战题|夺旗)/i.test(String(text ?? ''));
const textOf = (result) => typeof result.content === 'string'
    ? result.content
    : (result.content ?? []).filter(part => part.type === 'text').map(part => part.text).join('\n');

function responseOf(result) {
    if (result.isError)
        throw new Error(textOf(result).slice(0, 300));
    if (Array.isArray(result.content)) {
        for (const part of result.content) {
            if (part?.type !== 'text' || typeof part.text !== 'string')
                continue;
            const trimmed = part.text.trim();
            if (!trimmed.startsWith('{'))
                continue;
            try {
                const parsed = JSON.parse(trimmed);
                if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
                    return parsed;
            }
            catch { }
        }
    }
    const raw = textOf(result);
    try {
        return JSON.parse(raw);
    }
    catch {
        try {
            return extractJson(raw, 'object');
        }
        catch {
            // 2.5.0：若超大题单输出被 Agent spillOutput 落盘到 PATHS.tmp，自动从该临时文件读取完整 JSON
            const tmpRoot = path.resolve(PATHS.tmp);
            for (const m of raw.matchAll(/(?:Saved to|完整输出已保存到|完整结果见|saved to)[:：]\s*([^\r\n\]"']+)/gi)) {
                const candPath = path.resolve(m[1].trim());
                if ((candPath.startsWith(tmpRoot + path.sep) || candPath === tmpRoot) && fs.existsSync(candPath)) {
                    try {
                        const diskRaw = fs.readFileSync(candPath, 'utf8');
                        return JSON.parse(diskRaw);
                    }
                    catch { }
                }
            }
            throw new Error(`平台返回的数据无法解析：${raw.slice(0, 160)}`);
        }
    }
}

/**
 * 在当前已设定比赛范围（state.groundIds）内解析题目：
 * - 若显式给了 ground_id 但不在 state.groundIds 内，直接拒绝（越界零平台调用）；
 * - 若省略了 ground_id（模型常只传全局唯一的 challenge UUID / friendly_id / >=8位前缀），自动从已缓存题单反查唯一匹配的题目与所属 groundId。
 */
function resolveScopedChallenge(state, input) {
    const rawGround = typeof input.ground_id === 'string' ? input.ground_id.trim() : '';
    const rawCid = typeof input.challenge_id === 'string' ? input.challenge_id.trim() : '';
    if (rawGround && !state.groundIds.includes(rawGround))
        return null;
    if (!rawCid)
        return null;
    if (!rawGround && rawCid.includes('/')) {
        const slashIdx = rawCid.indexOf('/');
        const gPart = rawCid.slice(0, slashIdx).trim();
        const cPart = rawCid.slice(slashIdx + 1).trim();
        if (state.groundIds.includes(gPart) && state.challenges[keyOf(gPart, cPart)])
            return state.challenges[keyOf(gPart, cPart)];
    }
    if (rawGround) {
        const direct = state.challenges[keyOf(rawGround, rawCid)];
        if (direct)
            return direct;
    }
    const allowedGrounds = new Set(rawGround ? [rawGround] : state.groundIds);
    const inScope = Object.values(state.challenges ?? {}).filter(c => allowedGrounds.has(c.groundId));
    const cidLower = rawCid.toLowerCase();

    const exactId = inScope.filter(c => String(c.id).toLowerCase() === cidLower);
    if (exactId.length === 1)
        return exactId[0];

    const exactFriendly = inScope.filter(c => c.friendlyId && String(c.friendlyId).toLowerCase() === cidLower);
    if (exactFriendly.length === 1)
        return exactFriendly[0];

    if (rawCid.length >= 8) {
        const prefixHits = inScope.filter(c => String(c.id).toLowerCase().startsWith(cidLower));
        if (prefixHits.length === 1)
            return prefixHits[0];
    }

    const exactName = inScope.filter(c => c.name && String(c.name).trim().toLowerCase() === cidLower);
    if (exactName.length === 1)
        return exactName[0];
    return null;
}

export function competitionActive({ workflowId, state, goal, ctfMcpActive } = {}) {
    return workflowId === 'race'
        || Boolean(state?.groundIds?.length)
        || (goal?.status === 'active' && isCtfGoal(goal.text))
        || Boolean(ctfMcpActive);
}

// Keep the historical solved bit for old saves and duplicate-action guards; only the
// reporting layer decides whether that history still agrees with the last explicit inventory.
function verifiedForBoard(item) { return item.solved === true && item.resultConflict !== true; }
function byScore(a, b) {
    const x = nullableScore(a.points), y = nullableScore(b.points);
    if (x === null || y === null) return Number(x === null) - Number(y === null);
    return y - x;
}
export function campaignSummary(state) {
    const challenges = Object.values(state?.challenges ?? {});
    const solved = challenges.filter(verifiedForBoard).length;
    const pending = challenges.filter(item => !verifiedForBoard(item));
    const conflicts = pending.filter(item => item.resultConflict === true);
    const actionable = pending.filter(item => !item.resultConflict && item.status !== 'blocked');
    const blocked = pending.filter(item => !item.resultConflict && item.status === 'blocked');
    const ordered = [
        ...actionable.sort((a, b) => byScore(a, b) || ((a.updated ?? 0) - (b.updated ?? 0))),
        ...conflicts,
        ...blocked.sort((a, b) => ((a.updated ?? 0) - (b.updated ?? 0)) || byScore(a, b)),
    ];
    return {
        scope: state?.groundIds ?? [],
        maxEnvironments: state?.maxEnvironments ?? 1,
        complete: Boolean(state?.complete && challenges.length && !pending.length),
        inventoryComplete: Boolean(state?.complete),
        discovered: challenges.length,
        solved,
        remaining: pending.length,
        actionableRemaining: actionable.length,
        blockedCount: blocked.length,
        conflictCount: conflicts.length,
        next: ordered.slice(0, 12).map(item => ({
            groundId: item.groundId, id: item.id, ...(item.friendlyId ? { friendlyId: item.friendlyId } : {}),
            name: item.name, points: nullableScore(item.points),
            category: item.category, status: item.resultConflict ? 'result_conflict' : (item.status ?? 'todo'),
            ...(item.category && !item.resultConflict ? { toolHint: categoryToolHint(item.category) } : {}),
        })),
        pendingSubmissions: Object.values(state?.submissions ?? {}).filter(s => s.status === 'unknown').length,
        activeEnvironments: Object.entries(state?.environments ?? {})
            .filter(([, e]) => e.status !== 'deleted')
            .map(([instanceId, e]) => ({ instanceId, ...e })),
    };
}

function resolveTrackedEnvironment(state, input, resolvedTarget = null) {
    const envs = Object.entries(state?.environments ?? {}).filter(([, e]) => e && e.status !== 'deleted');
    const rawId = typeof input.instance_id === 'string' ? input.instance_id.trim() : '';
    if (rawId) {
        if (state.environments?.[rawId] && state.environments[rawId].status !== 'deleted')
            return [rawId, state.environments[rawId]];
        const lower = rawId.toLowerCase();
        if (rawId.length >= 8) {
            const pref = envs.filter(([k]) => k.toLowerCase().startsWith(lower));
            if (pref.length === 1) return pref[0];
        }
        const byChallengeId = envs.filter(([, e]) => String(e.challengeId ?? '').toLowerCase() === lower);
        if (byChallengeId.length === 1) return byChallengeId[0];
    }
    if (resolvedTarget) {
        const byTarget = envs.filter(([, e]) => e.groundId === resolvedTarget.groundId && e.challengeId === resolvedTarget.id);
        if (byTarget.length === 1) return byTarget[0];
    }
    return [null, null];
}

export function applyInventory(state, groundId, pages) {
    const found = new Map();
    for (const page of pages) {
        for (const item of page.items) {
            if (!item.id || String(item.practice_ground_id) !== groundId)
                throw new Error('平台题单的范围或题目 ID 不匹配');
            found.set(keyOf(groundId, item.id), item);
        }
    }
    const total = Number(pages[0]?.total);
    if (!Number.isSafeInteger(total) || found.size !== total)
        throw new Error(`题单分页不完整，平台报告 ${total} 道，实际读到 ${found.size} 道`);
    for (const [key, item] of found) {
        const prior = state.challenges[key] ?? {};
        // Missing or non-boolean metadata is not an official ruling.
        const explicit = typeof item.is_solved === 'boolean';
        state.challenges[key] = {
            ...prior, groundId, id: item.id,
            ...(item.friendly_id ? { friendlyId: String(item.friendly_id) } : {}),
            name: String(item.name ?? ''),
            category: String(item.category ?? ''), points: nullableScore(item.points),
            hasContainer: Boolean(item.has_container),
            solved: prior.solved === true || item.is_solved === true,
            platformSolved: explicit ? item.is_solved : (prior.platformSolved ?? null),
            resultConflict: explicit ? (item.is_solved === false && prior.solved === true) : prior.resultConflict === true,
        };
    }
    for (const key of Object.keys(state.challenges))
        if (key.startsWith(`${groundId}/`) && !found.has(key))
            delete state.challenges[key];
    return found.size;
}

export function makeCompetitionTool(sessionId, campaign, availableTools) {
    const getState = () => campaign.get();
    const save = state => campaign.set(state);
    const platformTool = suffix => {
        const tool = availableTools().find(t => suffix === 'delete_environment'
            ? t.name.includes('__ctf2_user_delete_practice_id_challenges')
            : t.name.endsWith(`__ctf2_${suffix}`));
        if (!tool)
            throw new Error(`找不到 DASCTF MCP 工具 ctf2_${suffix}`);
        return tool;
    };
    const sleepAbortable = (ms, signal) => new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(new Error('操作已中断'));
        const timer = setTimeout(resolve, ms);
        signal?.addEventListener('abort', () => {
            clearTimeout(timer);
            reject(new Error('操作已中断'));
        }, { once: true });
    });
    const call = async (suffix, input, signal) => {
        const idempotent = ['agent_whoami', 'list_practice_challenges', 'get_environment'].includes(suffix);
        const rateRetryable = idempotent || suffix === 'start_challenge_environment' || suffix === 'delete_environment' || suffix === 'submit_flag';
        let lastErr;
        for (let attempt = 0; attempt < 4; attempt++) {
            try {
                return responseOf(await platformTool(suffix).run(input, { signal }));
            }
            catch (err) {
                lastErr = err;
                const msg = String(err?.message ?? '');
                if (signal?.aborted) throw err;
                // 1.8.0 + 2.6.53：平台删除环境后重新起环境常有 60~75 秒写冷却（retry_after_ms: 65000），且每次失败的 start 也消耗写配额；
                // 将显式 retry_after 上限从 20s 提升至 90s（一次睡足冷却窗口而非连撞 3 次 429 自饿死）；submit_flag 仅在携带明确冷却时长时退避重试
                if (rateRetryable && attempt < 3 && /RATE_LIMIT_EXCEEDED|Too many requests|\b429\b/i.test(msg)) {
                    const msMatch = /"retry_after_ms"\s*:\s*(\d+)/i.exec(msg);
                    const secMatch = !msMatch ? /"retry_after"\s*:\s*(\d+(?:\.\d+)?)/i.exec(msg) : null;
                    if (msMatch || secMatch) {
                        const requestedMs = msMatch
                            ? Number(msMatch[1]) + 250
                            : Math.ceil(Number(secMatch[1]) * 1000) + 250;
                        const waitMs = Math.min(90_000, Math.max(250, requestedMs || 2000));
                        await sleepAbortable(waitMs, signal);
                        continue;
                    }
                }
                if (idempotent && attempt === 0 && /ERR_SSL_BAD_RECORD_MAC_ALERT|SEC_E_MESSAGE_ALTERED|0x8009030f|schannel|ERR_CONNECTION_CLOSED|ERR_CONNECTION_RESET|ECONNRESET|ETIMEDOUT|socket hang up|UND_ERR_SOCKET|fetch failed|连接失败|连接已关闭/i.test(msg)) {
                    continue;
                }
                throw err;
            }
        }
        throw lastErr;
    };
    return {
        name: 'Competition',
        description: 'Manage a DASCTF practice campaign in this Solo session. Available for an explicit CTF goal or the built-in race workflow. For an all-challenges goal, include every requested public practice ground in set_scope, refresh the complete paginated inventory, then use status to work highest-point unsolved challenges first until none remain. Record per-challenge progress, submit one evidenced candidate, and track environment start/get/delete. The state survives restart.',
        schema: {
            type: 'object',
            properties: {
                action: { type: 'string', enum: ['set_scope', 'refresh', 'status', 'record', 'submit', 'start_environment', 'get_environment', 'delete_environment', 'reconcile'] },
                ground_ids: { type: 'array', items: { type: 'string' }, description: 'Practice ground UUIDs for set_scope' },
                ground_id: { type: 'string', description: 'Practice ground UUID (optional for submit/record/start_environment/get_environment/delete_environment when challenge_id uniquely matches a cached challenge)' },
                challenge_id: { type: 'string', description: 'Challenge UUID, >=8-char UUID prefix, or friendly_id (e.g. PCHAL-2026-0015)' },
                status: { type: 'string', enum: ['todo', 'working', 'blocked', 'candidate'] },
                evidence: { type: 'string' },
                evidence_call_id: { type: 'string', description: 'tool_use_id (or sub-agent agent_id) whose real output produced the candidate. Optional: if omitted or wrong, solo searches this session and its sub-agents for a non-echo tool output that produced it' },
                next: { type: 'string' },
                candidate: { type: 'string' },
                instance_id: { type: 'string' },
            },
            required: ['action'],
        },
        readOnly: input => input.action === 'status' || input.action === 'get_environment',
        label: input => `${input.action} ${input.challenge_id ?? ''}`.trim(),
        async run(input, ctx) {
            if (!campaign.active())
                // 2.6.41：直接告诉模型怎么走下一步（以前只说「请先启动」，模型不知道该调什么、会在新会话里跑、要等用户确认）
                throw new Error('请先启动内置「比赛协调」工作流：用 Workflow(action="run", id="race", inputs={"比赛": "<比赛 / 练习场说明>"}) 发起——它会在新会话里运行（需要用户确认），题目的查看、提交都在那个会话里做；或者用户给这条会话设一个 CTF 目标（/goal）后，本会话也能直接用比赛工具。');
            const state = getState() ?? {
                sessionId, groundIds: [], challenges: {}, submissions: {}, environments: {}, complete: false,
            };
            const resolvedTarget = ['submit', 'record', 'start_environment', 'get_environment', 'delete_environment'].includes(input.action)
                ? resolveScopedChallenge(state, input)
                : null;
            if (['submit', 'start_environment', 'get_environment'].includes(input.action)) {
                const explicitGround = typeof input.ground_id === 'string' ? input.ground_id.trim() : '';
                if ((explicitGround && !state.groundIds.includes(explicitGround)) || (!explicitGround && !resolvedTarget))
                    throw new Error('题目不在当前已核对的比赛范围内');
            }
            if (['submit', 'start_environment', 'delete_environment', 'reconcile'].includes(input.action)) {
                const identity = await call('agent_whoami', {}, ctx.signal);
                if (String(identity.agent?.id ?? '') !== state.accountId)
                    throw new Error('平台账号已变化，先核对原会话');
            }
            if (input.action === 'set_scope') {
                const ids = [...new Set((input.ground_ids ?? []).map(String).map(s => s.trim()).filter(Boolean))];
                if (!ids.length)
                    throw new Error('请选择至少一个练习场 ID');
                if (state.groundIds.length) {
                    const nextSet = new Set(ids);
                    const removedExisting = state.groundIds.some(g => !nextSet.has(g));
                    if (removedExisting)
                        throw new Error('比赛范围已设定。请为另一范围开启新的比赛会话');
                }
                const identity = await call('agent_whoami', {}, ctx.signal);
                const accountId = String(identity.agent?.id ?? '');
                if (!accountId)
                    throw new Error('平台未返回账号 ID');
                if (state.accountId && state.accountId !== accountId)
                    throw new Error('平台账号已变化，请核对原会话的提交和容器记录');
                const addedNewGround = ids.some(g => !state.groundIds.includes(g));
                state.accountId = accountId;
                state.maxEnvironments = Math.max(1, Number(identity.quotas?.max_environments) || 1);
                state.groundIds = ids;
                if (addedNewGround)
                    state.complete = false;
                save(state);
            }
            else if (input.action === 'refresh') {
                if (!state.groundIds.length)
                    throw new Error('先用 set_scope 指定完整的练习场范围');
                const identity = await call('agent_whoami', {}, ctx.signal);
                if (String(identity.agent?.id ?? '') !== state.accountId)
                    throw new Error('平台账号已变化，先核对原会话');
                // 事务式拉取：先在内存收齐并校验全部练习场分页，成功后再一次性写回题单与 complete=true，
                // 避免中途网络抖动或单页异常把原本已经核对完好的 inventoryComplete 刷成 false 锁死提交。
                const targetGrounds = input.ground_id && state.groundIds.includes(String(input.ground_id).trim())
                    ? [String(input.ground_id).trim()]
                    : state.groundIds;
                const fetchedByGround = new Map();
                for (const groundId of targetGrounds) {
                    let pages = null;
                    let lastErr = null;
                    for (const size of [pageSize, 25, 10, 5]) {
                        try {
                            const attemptPages = [];
                            const first = await call('list_practice_challenges', { practice_ground_id: groundId, page: 1, limit: size }, ctx.signal);
                            const totalPages = Number(first.total_page);
                            if (!Array.isArray(first.items) || !Number.isSafeInteger(totalPages) || totalPages < 0 || totalPages > 2000)
                                throw new Error('平台题单分页信息无效');
                            attemptPages.push(first);
                            for (let page = 2; page <= totalPages; page++) {
                                const next = await call('list_practice_challenges', { practice_ground_id: groundId, page, limit: size }, ctx.signal);
                                if (!Array.isArray(next.items) || Number(next.page) !== page || Number(next.total) !== Number(first.total))
                                    throw new Error(`练习场 ${groundId} 第 ${page} 页未完整返回`);
                                attemptPages.push(next);
                            }
                            pages = attemptPages;
                            break;
                        }
                        catch (err) {
                            lastErr = err;
                            // 若不是解析/截断类错误（如平台明确返回业务错误或取消），不重复换分页大小
                            if (!/无法解析|JSON/i.test(String(err?.message ?? '')))
                                break;
                        }
                    }
                    if (!pages)
                        throw lastErr ?? new Error(`刷新练习场 ${groundId} 失败`);
                    fetchedByGround.set(groundId, pages);
                }
                const nextChallenges = { ...state.challenges };
                const staging = { ...state, challenges: nextChallenges };
                for (const [groundId, pages] of fetchedByGround) {
                    applyInventory(staging, groundId, pages);
                }
                state.challenges = staging.challenges;
                for (const submission of Object.values(state.submissions))
                    if (submission.status === 'unknown' && fetchedByGround.has(submission.groundId) &&
                        state.challenges[keyOf(submission.groundId, submission.challengeId)]?.platformSolved === true)
                        submission.status = 'resolved_solved';
                const allGroundsCovered = state.groundIds.every(gid => fetchedByGround.has(gid) || Object.keys(state.challenges).some(k => k.startsWith(`${gid}/`)));
                if (allGroundsCovered)
                    state.complete = true;
                save(state);
            }
            else if (input.action === 'record') {
                const item = resolvedTarget;
                if (!item)
                    throw new Error('题目不在当前已核对的比赛范围内');
                if (!input.status)
                    throw new Error('record 需要 status');
                if (item.solved) {
                    if (input.evidence)
                        item.evidence = String(input.evidence).slice(0, 1000);
                    item.status = 'solved';
                    item.updated = Date.now();
                    save(state);
                    return {
                        content: JSON.stringify({
                            alreadySolved: true,
                            challengeId: item.id,
                            ...(item.friendlyId ? { friendlyId: item.friendlyId } : {}),
                            status: 'solved',
                            summary: campaignSummary(state),
                        }),
                        display: '题目已解出（保持 solved）',
                    };
                }
                item.status = input.status;
                item.evidence = String(input.evidence ?? '').slice(0, 1000);
                item.next = String(input.next ?? '').slice(0, 500);
                item.updated = Date.now();
                save(state);
            }
            else if (input.action === 'submit') {
                if (!state.complete)
                    throw new Error('先完整刷新题单');
                const item = resolvedTarget;
                if (!item)
                    throw new Error('题目不在当前已核对的比赛范围内');
                if (item.solved) {
                    return {
                        content: JSON.stringify({
                            accepted: true,
                            alreadySolved: true,
                            challengeId: item.id,
                            ...(item.friendlyId ? { friendlyId: item.friendlyId } : {}),
                            name: item.name,
                            summary: campaignSummary(state),
                        }),
                    };
                }
                const candidate = String(input.candidate ?? '').trim();
                if (!candidate || /^(?:flag|ctf2)\{\s*\}$/i.test(candidate))
                    throw new Error('候选值为空或占位符');
                // 2.6.10：实际使用记录里这条报错一场比赛出现 4 次——模型记不准、或干脆没填调用 ID。核验本来就会在本会话 + 子 Agent 的
                // 历史里自动找独立产出（1.7.0），填的 ID 只是加速；所以没填也照样找，找不到才拒绝，并说清已经替它找过了
                if (!ctx.flagEvidence?.(candidate, String(input.evidence_call_id ?? '')))
                    throw new Error(`请提供独立产生这个候选值的工具调用 ID；Task 报告和命令回显不计入核验证据（${input.evidence_call_id ? '给的这个调用没有产出它，' : ''}已自动搜过本会话和子 Agent 的工具输出，都没有独立产出这个值：先用解码 / 解密 / 读文件 / 脚本等工具真实得出它再提交）`);
                const hash = createHash('sha256').update(candidate).digest('hex');
                const claim = `${state.accountId}/${item.groundId}/${item.id}/${input.instance_id ?? ''}/${hash}`;
                if (state.submissions[claim])
                    throw new Error(`这个候选已有记录，状态 ${state.submissions[claim].status}。先查平台结果`);
                state.submissions[claim] = { groundId: item.groundId, challengeId: item.id, status: 'unknown', at: Date.now() };
                save(state);
                try {
                    const reply = await call('submit_flag', {
                        practice_ground_id: item.groundId, challenge_id: item.id,
                        flag: candidate, confirmation: true,
                    }, ctx.signal);
                    const accepted = reply.accepted === true || reply.is_correct === true;
                    state.submissions[claim].status = accepted ? 'accepted' : 'rejected';
                    state.submissions[claim].receipt = reply;
                    if (accepted) {
                        item.solved = true;
                        item.status = 'solved';
                    }
                    save(state);
                    const suggestedRewraps = accepted ? [] : suggestFlagRewraps(candidate, state, item, input.instance_id ?? '');
                    return {
                        content: JSON.stringify({
                            accepted,
                            receipt: reply,
                            ...(suggestedRewraps.length ? {
                                suggestedRewraps,
                                rewrapHint: `平台拒收了当前格式；搬运题/外站原题常要求去掉原前缀统一套 \`flag{内层}\`（内含空格时改为下划线），可优先验证并提交：${suggestedRewraps.join(' 或 ')}`,
                            } : {}),
                            summary: campaignSummary(state),
                        }),
                    };
                }
                catch (error) {
                    save(state);
                    throw new Error(`提交结果待核对。已保存候选指纹，刷新题单并查平台回执后处理。原因：${error.message}`);
                }
            }
            else if (input.action === 'start_environment') {
                const item = resolvedTarget;
                if (!item)
                    throw new Error('题目不在当前已核对的比赛范围内');
                if (item.solved)
                    throw new Error('该题目已解出，无需再启动动态容器');
                if (!item.hasContainer)
                    throw new Error('该题目为静态附件题（has_container=false），无需启动动态容器');
                const hasPlatformTool = suffix => availableTools().some(t => suffix === 'delete_environment'
                    ? t.name.includes('__ctf2_user_delete_practice_id_challenges')
                    : t.name.endsWith(`__ctf2_${suffix}`));
                const hasGetEnv = hasPlatformTool('get_environment');
                const hasDelEnv = hasPlatformTool('delete_environment');
                const nonDeleted = () => Object.entries(state.environments).filter(([, e]) => e.status !== 'deleted');
                if (nonDeleted().length >= state.maxEnvironments) {
                    // 2.3.0：自动核对处于 deleting / unknown / 陈旧 starting-*，以及（当支持 get_environment 时）平台已过期或所属题目已解出的残留 active 槽位
                    let changed = false;
                    for (const [knownId, env] of nonDeleted()) {
                        const isStaleStart = knownId.startsWith('starting-') && (Date.now() - Number(env.started || 0) > 15_000);
                        const envSolved = Boolean(state.challenges[keyOf(env.groundId, env.challengeId)]?.solved);
                        if (env.status === 'deleting' || env.status === 'unknown' || isStaleStart || (hasGetEnv && env.status === 'active')) {
                            const maxPolls = env.status === 'deleting' ? 8 : 1;
                            for (let p = 0; p < maxPolls; p++) {
                                if (p > 0) await sleepAbortable(2000, ctx.signal);
                                try {
                                    const probe = await call('get_environment', {
                                        practice_ground_id: env.groundId, challenge_id: env.challengeId,
                                    }, ctx.signal);
                                    const obs = probe.environment?.environment_id ?? null;
                                    const obsGone = !obs || probe.environment?.removed === true || /^(?:deleted|removed|terminated)$/i.test(String(probe.environment?.status ?? ''));
                                    if (obsGone) {
                                        env.status = 'deleted';
                                        env.deleted = Date.now();
                                        changed = true;
                                        break;
                                    }
                                    if (probe.environment?.access_url && !env.accessUrl) {
                                        env.accessUrl = probe.environment.access_url;
                                        changed = true;
                                    }
                                    if (knownId.startsWith('starting-')) {
                                        delete state.environments[knownId];
                                        state.environments[obs] = { ...env, status: 'active' };
                                        changed = true;
                                        break;
                                    }
                                    // 若该活跃实例属于已解出的旧题，自动替模型清理腾出配额槽位
                                    if (env.status === 'active' && envSolved && hasDelEnv) {
                                        await call('delete_environment', {
                                            practice_ground_id: env.groundId, challenge_id: env.challengeId, environment_id: obs,
                                        }, ctx.signal).catch(() => { });
                                        for (let dp = 0; dp < 4; dp++) {
                                            const chk = await call('get_environment', {
                                                practice_ground_id: env.groundId, challenge_id: env.challengeId,
                                            }, ctx.signal).catch(() => null);
                                            const chkObs = chk?.environment?.environment_id ?? null;
                                            if (!chkObs || chk?.environment?.removed === true || /^(?:deleted|removed|terminated)$/i.test(String(chk?.environment?.status ?? ''))) {
                                                env.status = 'deleted';
                                                env.deleted = Date.now();
                                                changed = true;
                                                break;
                                            }
                                            await sleepAbortable(1500, ctx.signal);
                                        }
                                        break;
                                    }
                                }
                                catch { break; }
                            }
                        }
                    }
                    if (changed)
                        save(state);
                }
                if (nonDeleted().length >= state.maxEnvironments) {
                    const sameLive = nonDeleted().find(([, e]) => e.groundId === item.groundId && e.challengeId === item.id);
                    const hint = sameLive
                        ? `（本题实例 ${sameLive[0]}${sameLive[1].accessUrl ? ` @ ${sameLive[1].accessUrl}` : ''} 已在运行，可直接调用 get_environment 查看）`
                        : '';
                    throw new Error(`当前比赛实例已达到平台配额，请先核对并清理${hint}`);
                }
                const pendingId = `starting-${Date.now()}`;
                state.environments[pendingId] = { groundId: item.groundId, challengeId: item.id, status: 'starting', started: Date.now() };
                save(state);
                let reply;
                const isLiveEnv = envObj => {
                    const obsId = envObj?.environment_id ?? null;
                    return Boolean(obsId) && envObj?.removed !== true && !/^(?:deleted|removed|terminated)$/i.test(String(envObj?.status ?? ''));
                };
                try {
                    reply = await call('start_challenge_environment', {
                        practice_ground_id: item.groundId, challenge_id: item.id,
                    }, ctx.signal);
                }
                catch (err) {
                    const msg = String(err?.message ?? '');
                    // 2.6.53 实战自愈 1：若平台报 agent_environment_limit（之前 TLS 抖动或外部脚本遗留未登记僵尸容器），自动反查本题或近期已解/在研容器题并回收释放配额
                    if (/agent_environment_limit|environment.*limit|实例.*上限|已有.*实例|already.*environment|配额|quota/i.test(msg) && hasGetEnv) {
                        if (hasGetEnv) {
                            const selfChk = await call('get_environment', {
                                practice_ground_id: item.groundId, challenge_id: item.id,
                            }, ctx.signal).catch(() => null);
                            if (isLiveEnv(selfChk?.environment))
                                reply = selfChk;
                        }
                        if (!reply && hasDelEnv) {
                            const candidates = Object.values(state.challenges ?? {})
                                .filter(c => c.hasContainer && !(c.groundId === item.groundId && c.id === item.id) && (c.solved || c.updated || (c.status && c.status !== 'todo')))
                                .sort((a, b) => (Number(Boolean(b.solved)) - Number(Boolean(a.solved))) || ((b.updated ?? 0) - (a.updated ?? 0)))
                                .slice(0, 24);
                            let reclaimed = false;
                            for (const cand of candidates) {
                                const probe = await call('get_environment', {
                                    practice_ground_id: cand.groundId, challenge_id: cand.id,
                                }, ctx.signal).catch(() => null);
                                if (!isLiveEnv(probe?.environment))
                                    continue;
                                const zId = String(probe.environment.environment_id);
                                await call('delete_environment', {
                                    practice_ground_id: cand.groundId, challenge_id: cand.id, environment_id: zId,
                                }, ctx.signal).catch(() => { });
                                if (state.environments[zId]) {
                                    state.environments[zId].status = 'deleted';
                                    state.environments[zId].deleted = Date.now();
                                }
                                for (let dp = 0; dp < 6; dp++) {
                                    await sleepAbortable(1500, ctx.signal);
                                    const chkGone = await call('get_environment', {
                                        practice_ground_id: cand.groundId, challenge_id: cand.id,
                                    }, ctx.signal).catch(() => null);
                                    if (!isLiveEnv(chkGone?.environment))
                                        break;
                                }
                                reclaimed = true;
                                break;
                            }
                            if (reclaimed) {
                                try {
                                    reply = await call('start_challenge_environment', {
                                        practice_ground_id: item.groundId, challenge_id: item.id,
                                    }, ctx.signal);
                                }
                                catch (retryErr) {
                                    delete state.environments[pendingId];
                                    save(state);
                                    throw retryErr;
                                }
                            }
                        }
                        if (!reply) {
                            delete state.environments[pendingId];
                            save(state);
                            throw err;
                        }
                    }
                    else if (/RATE_LIMIT|429|NOT_FOUND/i.test(msg)) {
                        delete state.environments[pendingId];
                        save(state);
                        throw err;
                    }
                    else {
                        // 2.6.53 实战自愈 2：TLS 抖动（如 schannel rc=56 / ECONNRESET）发生在服务端创建容器之后时，get_environment 已能查到运行中实例，直接接管返回而非报错留僵尸
                        let recovered = null;
                        if (hasGetEnv) {
                            try {
                                const chk = await call('get_environment', {
                                    practice_ground_id: item.groundId, challenge_id: item.challengeId ?? item.id,
                                }, ctx.signal);
                                if (isLiveEnv(chk?.environment))
                                    recovered = chk;
                            }
                            catch { }
                        }
                        if (recovered) {
                            reply = recovered;
                        }
                        else {
                            delete state.environments[pendingId];
                            save(state);
                            throw err;
                        }
                    }
                }
                const instanceId = String(reply.environment?.environment_id ?? reply.environment_id ?? reply.id ?? '');
                if (!instanceId)
                    throw new Error('起容器返回未包含实例 ID，先查询平台活跃实例');
                delete state.environments[pendingId];
                // 1.8.0：若新起容器仍处于 creating / 尚未分配 access_url，礼貌等待后自动补拉一次实例接入地址
                if (reply.environment && !reply.environment.access_url && !reply.environment.host && /^(?:creating|starting|pending)$/i.test(String(reply.environment.status ?? ''))) {
                    for (let w = 0; w < 2; w++) {
                        await sleepAbortable(1500, ctx.signal);
                        try {
                            const hydrated = await call('get_environment', {
                                practice_ground_id: item.groundId, challenge_id: item.id,
                            }, ctx.signal);
                            if (hydrated?.environment) {
                                reply = hydrated;
                                if (hydrated.environment.access_url || hydrated.environment.host) break;
                            }
                        }
                        catch { break; }
                    }
                }
                state.environments[instanceId] = {
                    groundId: item.groundId,
                    challengeId: item.id,
                    status: 'active',
                    started: Date.now(),
                    ...(reply.environment?.access_url ? { accessUrl: reply.environment.access_url } : {}),
                };
                save(state);
                return { content: JSON.stringify(reply) };
            }
            else if (input.action === 'get_environment') {
                const item = resolvedTarget;
                if (!item)
                    throw new Error('题目不在当前已核对的比赛范围内');
                const current = await call('get_environment', {
                    practice_ground_id: item.groundId, challenge_id: item.id,
                }, ctx.signal);
                return { content: JSON.stringify(current) };
            }
            else if (input.action === 'delete_environment') {
                const [, env] = resolveTrackedEnvironment(state, input, resolvedTarget);
                if (!env || env.status === 'deleted')
                    throw new Error('此实例不属于当前比赛，或已经回收');
                let reply;
                try {
                    reply = await call('delete_environment', {
                        practice_ground_id: env.groundId, challenge_id: env.challengeId,
                    }, ctx.signal);
                }
                catch (delErr) {
                    try {
                        const chk = await call('get_environment', {
                            practice_ground_id: env.groundId, challenge_id: env.challengeId,
                        }, ctx.signal);
                        if (!chk.environment) {
                            env.status = 'deleted';
                            env.deleted = Date.now();
                            save(state);
                            return { content: JSON.stringify({ environment: { removed: true, reconciled: true } }) };
                        }
                    }
                    catch { }
                    throw delErr;
                }
                if (reply.environment?.removed !== true && reply.removed !== true) {
                    try {
                        const chk = await call('get_environment', {
                            practice_ground_id: env.groundId, challenge_id: env.challengeId,
                        }, ctx.signal);
                        if (!chk.environment) {
                            env.status = 'deleted';
                            env.deleted = Date.now();
                            save(state);
                            return { content: JSON.stringify({ environment: { removed: true, reconciled: true } }) };
                        }
                    }
                    catch { }
                    throw new Error('平台尚未确认实例回收，请先核对实例状态');
                }
                env.status = reply.environment?.status === 'deleting' ? 'deleting' : 'deleted';
                save(state);
                // 1.9.0 + 2.1.0：K8s/Docker 容器优雅退出通常需 15~35 秒；统一按 !environment_id / removed / deleted 状态判停，
                // 若超过 30 秒平台仍在后台异步收尾，保留 deleting 状态并返回非报错回执（下次 start_environment 会自动等待槽位释放），彻底消除 17 次无效报错与手动 reconcile 轮询
                for (let attempt = 0; env.status === 'deleting' && attempt < 12; attempt++) {
                    await sleepAbortable(2500, ctx.signal);
                    const current = await call('get_environment', {
                        practice_ground_id: env.groundId, challenge_id: env.challengeId,
                    }, ctx.signal);
                    const obsId = current.environment?.environment_id ?? null;
                    if (!obsId || current.environment?.removed === true || /^(?:deleted|removed|terminated)$/i.test(String(current.environment?.status ?? '')))
                        env.status = 'deleted';
                }
                if (env.status !== 'deleted') {
                    save(state);
                    return {
                        content: JSON.stringify({
                            ...reply,
                            asyncCleanup: true,
                            note: '平台已受理销毁并在后台异步收尾；无需重复调用 reconcile，后续 start_environment 若遇收尾中槽位会自动等待对齐。',
                            summary: campaignSummary(state),
                        }),
                        display: '后台异步回收中',
                    };
                }
                env.deleted = Date.now();
                save(state);
                return { content: JSON.stringify(reply) };
            }
            else if (input.action === 'reconcile') {
                for (const [knownId, env] of Object.entries(state.environments).filter(([, e]) => e.status !== 'deleted')) {
                    try {
                        const reply = await call('get_environment', {
                            practice_ground_id: env.groundId, challenge_id: env.challengeId,
                        }, ctx.signal);
                        env.observed = reply.environment?.environment_id ?? null;
                        if (!env.observed) {
                            env.status = 'deleted';
                            continue;
                        }
                        if (knownId.startsWith('starting-') && env.observed) {
                            delete state.environments[knownId];
                            state.environments[env.observed] = env;
                            env.status = 'active';
                        }
                        else {
                            env.status = env.observed === knownId ? 'active' : 'unknown';
                        }
                    }
                    catch {
                        env.status = 'unknown';
                    }
                }
                save(state);
            }
            return { content: JSON.stringify(campaignSummary(state)), display: '比赛状态' };
        },
    };
}
