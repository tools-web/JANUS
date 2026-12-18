import test from 'node:test';
import assert from 'node:assert/strict';
import { createFreefallLoop, validateFreefallSteps } from '../desktop/main/freefall-loop.js';
import { createPixelGuard } from '../desktop/main/freefall-pixels.js';

const w = { hwnd:241,pid:70,title:'demo',process:'notepad',fg:true,x:0,y:0,w:160,h:96 };
const key = { action:'key', hwnd:w.hwnd, text:'pagedown' };
const scroll = { action:'scroll', hwnd:w.hwnd, amount:6, direction:'down' };
function newRig() {
    const task = new AbortController();
    const t = { now:500, target:{...w}, state:'old', log:[], sent:[], pauses:[], disposed:0, task };
    const ctx = t.ctx = { signal:task.signal, turnSignal:task.signal,
        ui:{ toolProgress:s => t.log.push(s) } };
    const loop = t.loop = createFreefallLoop({
        now:() => t.now, sleep:async n => { t.now += n; }, focus:async () => { t.target.fg = true; },
        isSelf:() => false, onTakeover:why => t.pauses.push(why), checkPixels:async () => {},
        watch:async callbacks => {
            t.watch = callbacks;
            return { refresh:() => true, dispose() { t.disposed++; } };
        },
        observe:async (_target, signal, opts) => {
            signal.throwIfAborted();
            if (t.fail) throw Error('private label');
            return { window:{...t.target}, signature:t.state, visual:true, controls:['保存'],
                time:t.stale ? 200 : t.now, frame:opts.frame && { display:0,data:'dummy',mediaType:'image/jpeg' } };
        },
    });
    loop.remember(w);
    t.run = action => loop.perform(action, ctx, async (arg, signal) => {
        t.sent.push(arg);
        t.now += 10;
        await t.dispatch?.(signal);
        return { content:'sent once' };
    });
    return t;
}
test('wait for a newer observation and stop the third identical no-progress input without blocking a changed view', async () => {
    const t = newRig();
    assert.equal((await t.run(key)).display, 'Freefall · 未检测到变化');
    assert.equal(t.now, 2010);
    assert.match((await t.run(key)).content, /停止重复/);
    await assert.rejects(t.run(key), /拦截第三次/);
    assert.equal(t.sent.length,2);
    t.state = 'different';
    t.dispatch = () => { t.state = 'done'; };
    assert.match((await t.run(key)).content, /界面变化不等于任务完成/);
    assert.equal(t.sent.length,3);
    assert.ok(t.log.some(s => s.includes('正在等待界面反馈')));
});
test('late, missing or switched feedback retains the action receipt and never replays input', async () => {
    for (const change of ['stale','fail','switch']) {
        const t = newRig();
        t.dispatch = () => {
            if (change === 'switch') t.target.fg = false;
            else t[change] = true;
        };
        const result = await t.run(key);
        assert.match(result.content,/sent once/);
        assert.match(result.content,/需要重新观察|窗口已切换/);
        assert.doesNotMatch(result.content,/private label/);
        assert.equal(t.sent.length,1);
        assert.equal(t.loop.instant('下一页'),null);
    }
});
test('a changed crop needs a matching prior visual scope, a fresh frame and a verified foreground target', async () => {
    for (const mode of ['changed','text','background','screen','same','instant']) {
        const t = newRig();
        if (mode !== 'text') t.ctx.feedback = { ...w,display:mode === 'screen' ? 1 : 0 };
        t.dispatch = () => {
            if (mode !== 'same') t.state = 'changed';
            if (mode === 'background') t.target.fg = false;
        };
        const result = await t.run(mode === 'instant' ? t.loop.instant('下一页') : key);
        assert.equal(Array.isArray(result.content),mode === 'changed');
        if (mode === 'changed') assert.equal(result.content[1].source.data,'dummy');
    }
});
test('a guarded wait must still match its window and lifetime, including after a delayed confirmation', async () => {
    const t = newRig();
    const wait = t.loop.instant('等待保存完成');
    assert.equal(wait.action,'wait_for');
    t.target.title = 'different';
    await assert.rejects(t.run(wait),/过期/);
    t.target = {...w};
    const wait2 = t.loop.instant('等待保存完成');
    t.now += 60000;
    await assert.rejects(t.run(wait2),/过期/);
    assert.equal(t.sent.length,0);
});
test('a follow-up scroll expires at dispatch, including the time spent waiting for approval', async () => {
    const t = newRig();
    await t.run(scroll);
    t.now += 14990;
    const follow = t.loop.instant('再来一点');
    assert.equal(follow.amount,3);
    t.now += 10;
    await assert.rejects(t.run(follow),/过期/);
    assert.equal(t.loop.instant('再来一点'),null);
    assert.equal(t.sent.length,1);
});
test('a takeover aborts execution, stale callbacks cannot stop another turn and the watcher is disposed', async () => {
    for (const [gesture, reason] of [['onStop','escape'],['onPause','pointer']]) {
        const t = newRig();
        t.dispatch = signal => {
            t.watch[gesture]();
            assert.equal(signal.aborted,true);
        };
        await assert.rejects(t.run(key));
        await assert.rejects(t.run(key),/接管/);
        assert.equal(t.sent.length,1);
        t.loop.endTurn(t.task.signal);
        t.watch[gesture]();
        assert.deepEqual(t.pauses,[reason]);
        assert.equal(t.disposed,1);
        assert.equal(t.loop.instant('下一页'),null);
    }
});
test('sequences need a named checkpoint for the same target before another input', () => {
    assert.throws(() => validateFreefallSteps([key,scroll]));
    const check = { action:'wait_for',hwnd:241,selector:{name:'完成'} };
    assert.throws(() => validateFreefallSteps([key,{...check,hwnd:75},scroll]));
    assert.throws(() => validateFreefallSteps([key,{...check,selector:null},scroll]));
    assert.doesNotThrow(() => validateFreefallSteps([key,check,scroll]));
});
test('raw pointer guard detects only relevant stale pixels, cropped bounds, drags and display changes', async () => {
    const size = { width:160, height:96 };
    const geometry = { outW:160,outH:96,id:'main',displayIndex:0 };
    const data = Buffer.alloc(160*96*4,100);
    const image = { getSize:() => size, toBitmap:() => data };
    let now = 10;
    const guard = createPixelGuard({ now:() => now, capture:async () => image });
    const check = (input={},g=geometry) => guard.check({ action:'left_click',x:40,y:32,...input },g,new AbortController().signal);
    await assert.rejects(check());
    guard.remember(image,geometry,{x:20,y:15,width:25,height:20});
    guard.bind(w);
    assert.equal(guard.scope(),undefined);
    await check();
    await assert.rejects(check({x:45}));
    await assert.rejects(check({},{ ...geometry,id:'other' }));
    guard.remember(image,geometry);
    guard.bind(w);
    assert.equal(guard.scope().hwnd,w.hwnd);
    data[4*(160*32+80)] = 255;
    await check();
    await assert.rejects(check({ action:'left_click_drag',to_x:130,to_y:32 }));
    guard.remember(image,geometry);
    data[4*(160*32+43)] = 20;
    await assert.rejects(check());
    guard.remember(image,geometry);
    now += 61000;
    await assert.rejects(check());
});
