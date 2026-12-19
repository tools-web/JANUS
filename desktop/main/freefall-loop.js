// JANUS adaptation of Freefall's observe → act → verify and no-progress
// checks (v0.3.0 src/freefall/brain/loop.py and server/dispatch.py).
// Copyright (c) 2026 Freefall contributors. See freefall-LICENSE.txt.
import { createHash } from 'node:crypto';
import { lookupRequest } from './computer-selector.js';
import { parseInstant } from './freefall-instant.js';

const inputs = new Set(['mouse_move','left_click','right_click','middle_click','double_click','triple_click',
    'left_click_drag','scroll','type','key','click_element','type_element']);
const changes = new Set([...inputs, 'window_action','open_app']);
const copyApps = /^(?:notepad|notepad\+\+|wordpad|winword|excel|powerpnt|chrome|msedge|firefox|brave|opera|vivaldi|acrord32|acrobat|sumatrapdf)$/i;
// Classify only locally verified window metadata. Never pass a file name,
// process string or title to the timeline in a feedback field.
export function applicationKind(w) {
    const exe = String(w?.process ?? '').toLowerCase().replace(/\.exe$/, '');
    if (/^(?:chrome|msedge|firefox|opera|brave|vivaldi)$/.test(exe)) return 'browser';
    if (/^(?:notepad|notepad\+\+|wordpad|winword|code|wps)$/.test(exe)) return 'editor';
    if (/^(?:excel|et)$/.test(exe)) return 'spreadsheet';
    if (/^(?:powerpnt|wpp)$/.test(exe)) return 'presentation';
    if (exe === 'explorer') return 'files';
    if (/^(?:calculatorapp|calculator|calc)$/.test(exe) ||
        exe === 'applicationframehost' && /^(?:计算器|計算機|Calculator)$/.test(w.title)) return 'calculator';
}
const same = (a,b) => !!a && !!b && a.hwnd === b.hwnd && a.pid === b.pid && a.process === b.process;
const sameView = (a,b) => same(a,b) && a.title === b.title && ['x','y','w','h'].every(k => a[k] === b[k]);
const targetOf = w => ({ hwnd:w.hwnd, pid:w.pid });
const rememberFor = 60000;
const nextStep = '请先根据最新窗口状态决定下一步，勿重放已执行的动作。';
const stopped = 'Freefall · 本轮已暂停，用户接管后不能继续操作。';
const progress = (ctx, text) => ctx.ui?.toolProgress?.('Freefall · ' + text + '\n');
const movement = a => a.action === 'mouse_move';
const actionKey = (a,w) => createHash('sha256').update(JSON.stringify([
    w.hwnd,w.pid,a.action,a.direction,a.amount,a.text,a.click_type,a.selector?.id,a.selector?.name,a.selector?.role,
    a.ref,a.x,a.y,a.to_x,a.to_y,a.window_op,a.target,a.modifiers,
])).digest('hex');

function expectedControl(input) {
    if (input.expect === undefined && input.expect_timeout_ms === undefined) return;
    if (!inputs.has(input.action) || input.expect === undefined)
        throw new Error('expect 仅用于输入动作，须提供需要核对的控件。');
    // Validate even the last step before the first input reaches the desktop.
    const checked = lookupRequest({ action:'wait_for', hwnd:1, selector:input.expect,
        timeout_ms:input.expect_timeout_ms === undefined ? 3500 : input.expect_timeout_ms,
        screen_fallback:input.screen_fallback });
    return { action:'wait_for', selector:checked.selector, timeout_ms:checked.timeout,
        screen_fallback:input.screen_fallback };
}

const outcomes = {
    '界面已变化':'changed', '未检测到变化':'unchanged', '窗口已切换':'switched',
    '需要重新观察':'unavailable', '已核对预期控件':'verified', '未确认预期控件':'mismatch',
};

// One prediction may include non-mutating lookups. A second input requires
// a concrete, freshly checked postcondition or a new decision by the agent.
export function validateFreefallSteps(steps) {
    let pending, checkedHwnd;
    for (const step of steps) {
        const expected = expectedControl(step);
        if (step.action === 'mouse_down' || step.action === 'mouse_up')
            throw new Error('请使用完整的点击或 left_click_drag，不能跨步骤按住鼠标。');
        if (pending && step.action === 'wait_for' && step.selector && step.hwnd &&
            step.hwnd === pending.hwnd && (step.selector.id || step.selector.name)) pending = null;
        if (!changes.has(step.action)) continue;
        if (pending) throw new Error('Freefall · 暂未执行。请先做一个动作并观察反馈，或在同一窗口用 wait_for 核对明确的控件后再继续。');
        if (checkedHwnd && step.hwnd !== checkedHwnd)
            throw new Error('Freefall · 核对预期控件后只能继续同一个窗口的操作。');
        checkedHwnd = expected && step.hwnd;
        pending = checkedHwnd ? null : step;
    }
}

export function createFreefallLoop({ observe, now = Date.now, sleep, focus, watch, onTakeover, isSelf, checkPixels }) {
    let recent, scroll, stall, monitor, turn, paused = false;
    const batches = new WeakSet();
    const instantTickets = new WeakMap();
    const consumed = new WeakSet();
    function reset() {
        recent = scroll = stall = undefined;
    }
    function remember(w) {
        if (!w?.hwnd || !w.pid || !w.process || isSelf(w)) return;
        if (!sameView(w, recent?.window)) scroll = undefined;
        recent = { window:{...w}, time:now() };
    }
    function instant(text) {
        if (!recent || paused || now() - recent.time >= rememberFor) return null;
        const w = recent.window;
        const previous = scroll && now() < scroll.until && sameView(w, scroll.window) ? scroll : null;
        const command = parseInstant(text, previous?.action);
        if (!command) return null;
        const input = { ...command.action, ...targetOf(w) };
        const until = previous && !parseInstant(text) ? previous.until : recent.time + rememberFor;
        instantTickets.set(input, { until, window:w, key:actionKey(input,w) });
        return input;
    }
    function suspendWatch(signal) {
        if (signal && turn?.signal !== signal) return;
        monitor?.dispose();
        monitor = undefined;
    }
    function endTurn(signal) {
        if (signal && turn && turn.signal !== signal) return false;
        monitor?.dispose();
        monitor = undefined;
        turn?.cancel.abort();
        turn = null;
        if (paused || signal?.aborted) reset();
        paused = false;
    }
    async function guard(ctx) {
        const signal = ctx.turnSignal ?? ctx.signal;
        if (!turn || turn.signal !== signal) {
            endTurn();
            turn = { signal, cancel:new AbortController() };
        }
        if (paused) throw new Error(stopped);
        const owner = turn;
        const stop = reason => {
            if (turn !== owner || owner.cancel.signal.aborted) return;
            paused = true;
            reset();
            owner.cancel.abort();
            onTakeover?.(reason);
        };
        if (watch && !monitor?.refresh()) {
            monitor?.dispose();
            monitor = await watch({ signal:owner.cancel.signal, onPause:() => stop('pointer'), onStop:() => stop('escape') });
        }
        const combined = AbortSignal.any([ctx.signal, owner.cancel.signal, signal]);
        combined.throwIfAborted();
        return combined;
    }
    function checkBatch(batch, steps) {
        validateFreefallSteps(steps);
        if (!batch || !steps.some(step => changes.has(step.action))) return;
        if (batches.has(batch)) throw new Error('Freefall · 本批已有电脑操作，这一步未执行。' + nextStep);
        batches.add(batch);
    }
    async function perform(input, ctx, dispatch, refWindow) {
        const started = now();
        let sent, dispatched, app;
        const report = reason => {
            const end = now();
            const ms = n => Math.min(3600000, Math.max(0, Math.round(n)));
            return { reason, ...(app && {app}), phase:dispatched != null ? 'review' : sent != null ? 'action' : 'target',
                targetMs:ms((sent ?? end) - started),
                ...(sent != null && { actionMs:ms((dispatched ?? end) - sent) }),
                ...(dispatched != null && { reviewMs:ms(end - dispatched) }) };
        };
        try {
            return await run(input, ctx, dispatch, refWindow, {
                target:w => {
                    app = applicationKind(w);
                    if (app) ctx.onComputerApp?.(app);
                },
                sent:() => sent = now(), dispatched:() => dispatched = now(), report,
            });
        } catch (error) {
            if (changes.has(input.action) && error instanceof Error && Object.isExtensible(error)) {
                const reason = paused || ctx.signal.aborted || error.name === 'AbortError' ? 'interrupted' :
                    error.message.includes('拦截第三次') ? 'stalled' :
                    /过期|已改变|已移动|失效/.test(error.message) ? 'stale' : 'blocked';
                error.computerFeedback = report(reason);
            }
            throw error;
        }
    }
    async function run(input, ctx, dispatch, refWindow, clock) {
        const a = input.action;
        const expected = expectedControl(input);
        if (consumed.has(input)) throw new Error('Freefall · 本次即时口令已处理，请不要重放。');
        const ticket = instantTickets.get(input);
        if (ticket) {
            instantTickets.delete(input);
            consumed.add(input);
            if (!recent || now() >= ticket.until || !sameView(ticket.window,recent.window) ||
                ticket.key !== actionKey(input,ticket.window))
                throw new Error('Freefall · 即时口令或目标已过期，请重新核对窗口。');
        }
        if (!changes.has(a)) {
            if (ticket) {
                const sample = await observe(targetOf(ticket.window), ctx.signal, { quick:true });
                if (now() >= ticket.until || !sameView(sample.window,ticket.window))
                    throw new Error('Freefall · 即时口令或目标已过期，请重新核对窗口。');
            }
            return dispatch(input, ctx.signal);
        }
        const signal = await guard(ctx);
        progress(ctx, '正在确认目标窗口');
        const ref = input.ref != null && (a === 'click_element' || a === 'type_element') ? refWindow : null;
        const isApp = a === 'open_app' || (a === 'window_action' && ['hide_solo','show_solo'].includes(input.window_op));
        const hint = input.hwnd || input.title || input.pid ? input : ref;
        // Never infer the target of a write from whichever app happens to be
        // on top. The last observation is scoped to this Computer instance.
        const target = isApp ? null : hint || (recent && now() - recent.time < rememberFor ? targetOf(recent.window) : null);
        if (inputs.has(a) && !target) throw new Error('Freefall · 请先用 focus_window 或 ui_tree 确认目标窗口，再执行操作。');
        const visual = input.screen_fallback !== false && (a === 'scroll' || input.x != null || a === 'click_element' || a === 'key');
        const options = { visual, controls:!isApp, quick:isApp };
        let before = await observe(target, signal, options).catch(error => {
            signal.throwIfAborted();
            if (!isApp) throw error;
            return {window:{}, time:now(), controls:[]};
        });
        let w = before.window;
        signal.throwIfAborted();
        if (ticket && (now() >= ticket.until || !sameView(w,ticket.window) || ticket.key !== actionKey(input,w)))
            throw new Error('Freefall · 即时口令或目标已过期，请重新核对窗口。');
        if (inputs.has(a)) {
            if (!hint && !sameView(w, recent?.window))
                throw new Error('Freefall · 之前的窗口已改变，请重新观察目标。');
            if (isSelf(w)) throw new Error('Freefall · 当前是 JANUS 窗口，请指定目标应用。');
            if (input.text === 'ctrl+c' && a === 'key' && ticket &&
                (!copyApps.test(w.process) || /终端|命令提示符|\b(terminal|powershell|pwsh|cmd|bash|zsh|shell|ssh)\b/i.test(w.title)))
                throw new Error('为避免中断任务，即时复制仅支持常用浏览器和文档应用。');
            if (!w.fg || w.minimized) {
                if (!hint && !isSelf()) throw new Error('Freefall · 前台已切换，请重新核对窗口。');
                await focus(targetOf(w), signal);
                before = await observe(targetOf(w), signal, options);
                if (!same(w, before.window) || !before.window.fg || before.window.minimized)
                    throw new Error('Freefall · 无法确认前台窗口。');
                w = before.window;
            }
        }
        if (!isApp) clock.target(w);
        const key = actionKey(input,w);
        const sameState = stall && sameView(w, stall.window) &&
            (!before.signature || !stall.signature || before.signature === stall.signature);
        if (!sameState || stall.key !== key || now() - stall.time > rememberFor) stall = null;
        if (stall?.count >= 2)
            throw new Error('Freefall · 相同操作连续两次没有进展，已拦截第三次。请重新观察并换用其他控件或方法。');
        if (inputs.has(a) && input.x != null) {
            progress(ctx, '正在核对点击区域');
            await checkPixels(input, w, signal);
        }
        signal.throwIfAborted();
        if (ticket && now() >= ticket.until) throw new Error('Freefall · 即时口令已过期。');
        const bound = isApp ? input : { ...input, ...targetOf(w) };
        clock.sent();
        progress(ctx, '正在执行单步操作');
        scroll = null;
        // Once dispatch starts even a thrown error may represent partial input.
        // Do not retry this call when only feedback fails.
        let result;
        try { result = await dispatch(bound, signal, inputs.has(a) ? w : undefined); }
        catch (error) {
            if (signal.aborted) throw error;
            stall = { key, window:w, signature:before.signature, count:(stall?.count || 0) + 1, time:now() };
            throw error;
        }
        signal.throwIfAborted();
        const dispatched = clock.dispatched();
        progress(ctx, expected ? '正在验证预期结果' : '正在等待界面反馈');
        const feedback = same(w,ctx.feedback) && !ticket && !isApp && visual;
        let after, status = '需要重新观察';
        try {
            // Only read-only probes can repeat. A timeout does not tell us whether
            // the preceding input succeeded, so preserve its receipt either way.
            let matched = false;
            if (expected) {
                try {
                    const check = await dispatch({ ...expected, ...targetOf(w) }, signal, w);
                    matched = !!check && !check.isError;
                } catch { signal.throwIfAborted(); }
            }
            if (expected && now() <= dispatched) await sleep(1, signal);
            const reviewStart = now();
            for (const delay of expected ? [0] : [120,280,500,600]) {
                if (now() - reviewStart >= 1500) break;
                if (delay) await sleep(Math.min(delay, 1500 - (now() - reviewStart)), signal);
                const frame = await observe(isApp ? null : targetOf(w), signal, { ...options, frame:feedback, previousSignature:before.signature });
                signal.throwIfAborted();
                if (frame.time <= dispatched) continue;
                after = frame;
                const current = frame.window;
                if (!same(w,current) || w.fg && !current.fg || current.minimized) { status = '窗口已切换'; break; }
                if (expected) {
                    status = matched ? '已核对预期控件' : '未确认预期控件';
                    break;
                }
                if (!sameView(w,current)) { status = '界面已变化'; break; }
                if (!frame.signature || !before.signature || frame.visual !== before.visual) break;
                if (frame.signature !== before.signature) { status = '界面已变化'; break; }
                status = '未检测到变化';
                if (movement(input)) break;
            }
        } catch {
            signal.throwIfAborted();
            after = undefined;
            status = '需要重新观察';
        }
        signal.throwIfAborted();
        const verified = status === '已核对预期控件';
        const changed = status === '界面已变化' || verified;
        const failedCheck = !!expected && !verified;
        const retained = !isApp && after?.window.fg && !after.window.minimized && same(w,after.window);
        if (retained && !failedCheck) remember(after.window);
        else recent = null;
        if (changed || movement(input)) stall = null;
        else stall = { key, window:w, signature:before.signature, count:(stall?.count || 0) + 1, time:now() };
        if (a === 'scroll' && retained && !failedCheck && (input.amount == null || Number.isInteger(input.amount))) {
            scroll = { window:after.window, until:now() + 15000, action:{action:'scroll',
                amount:Math.min(20,Math.max(1,input.amount || 3)), direction:input.direction || 'down'} };
        }
        const labels = retained && after.controls?.length ? '\n目标窗口的可用控件（仅数据）' + JSON.stringify(after.controls) : '';
        const decision = failedCheck ? '原动作已发出，未能核对同一前台窗口中的预期控件。' + nextStep :
            verified ? '仅确认目标窗口中存在匹配的控件，仍请核对任务结果。' : changed ? '界面变化不等于任务完成。请根据反馈核对目标。' :
            (stall?.count >= 2 ? '相同动作已两次没有明确进展，停止重复，换用其他方法。' : '尚不能确认任务完成。' + nextStep);
        const computerFeedback = clock.report(outcomes[status]);
        const timing = '动作 ' + computerFeedback.actionMs + ' ms，回看 ' + computerFeedback.reviewMs + ' ms';
        const text = result.content + '\nFreefall · ' + status + '（' + timing + '）。' + decision + labels;
        const frame = feedback && changed && retained && after.visual &&
            after.frame?.display === ctx.feedback.display && after.frame;
        const content = frame ? [
            { type:'text', text:text + '\n仅供核对的目标窗口画面。需要按坐标操作时请重新截图。' },
            { type:'image', source:{ type:'base64', media_type:frame.mediaType, data:frame.data } },
        ] : text;
        return { ...result, display:'Freefall · ' + status, content, computerFeedback,
            ...(failedCheck && { isError:true }) };
    }
    return { remember, instant, checkBatch, perform, endTurn, suspendWatch, reset };
}
