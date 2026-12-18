import assert from 'node:assert/strict';
import test from 'node:test';
import { makeComputerTool } from '../desktop/main/computer.js';

const win = { hwnd:72, pid:process.pid + 1, process:'notepad', title:'文档', fg:true, minimized:false,
    x:100, y:100, w:400, h:200 };
const button = { type:'Button', name:'预览', id:'preview', runtimeId:'rid:1', enabled:true,
    x:120, y:125, w:80, h:30 };
const tree = { action:'ui_tree', hwnd:win.hwnd };
const click = { action:'click_element', ref:1 };
const named = { action:'click_element', hwnd:win.hwnd, selector:{name:button.name, role:'Button'} };
const wait = { ...named, action:'wait_for', delay_ms:0 };
const scroll = { action:'scroll', hwnd:win.hwnd, direction:'down', amount:3, delay_ms:0 };

// Use the production Computer entry point, including selector lookup, the
// shared desktop lock and sequence handling. All OS adapters are in memory.
function desktop(t) {
    const display = { id:8, scaleFactor:1, bounds:{x:0, y:0}, size:{width:800, height:600} };
    const env = {
        now:1000, version:1, change:true, seen:[], trace:[], progress:[], input:[], probes:[],
        monitors:[], takeover:[], elements:[{...button}], scans:0, captures:0, task:new AbortController(),
    };
    const image = ({width, height}) => ({
        getSize:() => ({width, height}), crop:image, resize:image,
        toPNG:() => Buffer.from([width, height, env.version].join(' ')),
        toBitmap:() => Buffer.alloc(width * height * 4, env.version),
    });
    const tool = makeComputerTool({
        platform:'win32', nut:null, freefall:true,
        screen:{getAllDisplays:() => [display], getPrimaryDisplay:() => display},
        desktopCapturer:{async getSources() {
            env.captures++;
            return [{display_id:'8', thumbnail:image(display.size)}];
        }},
        async recognizeLayout(bytes) {
            env.scans++;
            assert.equal(bytes.toString(), '800 400 1');
            return { width:800, height:400, truncated:false, lines:[{text:'预 览', words:[
                {text:'预', x:100, y:50, width:30, height:32},
                {text:'览', x:132, y:50, width:30, height:32},
            ]}] };
        },
        now:() => env.now,
        async sleep(ms, signal) {
            signal.throwIfAborted();
            env.now += ms;
            env.onSleep?.(signal);
        },
        async observe(target, signal, options) {
            signal.throwIfAborted();
            env.trace.push('observe');
            env.seen.push({target, options});
            env.onObserve?.(signal);
            return { window:{...win}, time:env.now, signature:String(env.version), visual:options.visual,
                controls:env.input.length ? ['返回'] : ['预览'],
                frame:options.frame && {display:0, mediaType:'image/jpeg', data:'AQID'} };
        },
        async watch(options) {
            const monitor = { ...options, disposed:false,
                dispose() { this.disposed = true; },
                refresh() { return !this.disposed && !this.signal.aborted; },
            };
            env.monitors.push(monitor);
            return monitor;
        },
        onTakeover:reason => env.takeover.push(reason),
        async runUia(req, signal) {
            signal.throwIfAborted();
            env.trace.push(req.action);
            env.probes.push(req);
            env.onProbe?.(req);
            switch (req.action) {
                case 'ui_tree': return {ok:true, window:{...win}, elements:env.elements.map(el => ({...el}))};
                case 'list_windows': return {ok:true, windows:[{...win}]};
                case 'resolve_element': return {ok:true, window:{...win},
                    element:env.elements.find(el => el.runtimeId === req.runtimeId)};
                case 'screen_target': return {ok:true, window:{...win}, client:{x:100, y:100, w:400, h:200},
                    point:{x:req.x, y:req.y}};
                default: assert.fail('Unexpected UIA probe ' + req.action);
            }
        },
        async windowsInput(req, signal) {
            signal.throwIfAborted();
            env.trace.push(req.action);
            env.input.push(req);
            if (env.change) env.version++;
            return {ok:true};
        },
    });
    env.tool = tool;
    env.run = (input, extra = {}) => tool.run(input, {
        vision:false, signal:env.task.signal, turnSignal:env.task.signal, batch:{},
        ui:{toolProgress:text => env.progress.push(text)}, ...extra,
    });
    t.after(() => tool.dispose());
    return env;
}

test('an expected control is checked after the only input and the final observation is pinned', async t => {
    const e = desktop(t);
    const r = await e.run({ ...scroll, expect:{name:button.name,role:'Button'} });
    assert.equal(r.computerFeedback.reason, 'verified');
    assert.equal(e.input.length, 1);
    assert.deepEqual(e.trace, ['observe','scroll','list_windows','ui_tree','observe']);
    assert.equal(e.probes.at(-1).pid, win.pid);
    assert.equal(e.probes.at(-1).hwnd, win.hwnd);
    assert.ok(e.progress.some(line => line.includes('验证预期')));
    assert.match(r.content, /仍请核对任务结果/);
    assert.equal(e.captures, 0);
});

test('verification tolerates delayed native state without replay, but never switches targets', async t => {
    const e = desktop(t);
    e.elements = [];
    const later = setTimeout(() => e.elements.push(button), 45);
    t.after(() => clearTimeout(later));
    const first = { ...scroll, expect: {name:button.name}, expect_timeout_ms:2000, screen_fallback:false };
    const r = await e.run({action:'sequence', steps:[first, scroll]});
    assert.ok(!r.isError);
    assert.equal(e.input.length, 2);
    assert.ok(e.probes.filter(p => p.action === 'ui_tree').length >= 2);
    await assert.rejects(e.run({action:'sequence', steps:[first, {...scroll,hwnd:73}]}), /同一个窗口/);
    assert.equal(e.input.length, 2);
});

test('a missing or ambiguous result stops the sequence, suppresses screenshots and preserves the receipt', async t => {
    for (const duplicate of [false, true]) {
        const e = desktop(t);
        e.elements = duplicate ? [button, button] : [];
        const first = { ...scroll, expect:{name:button.name}, expect_timeout_ms:70, screen_fallback:false };
        const result = await e.run({action:'sequence', steps:[first, scroll], screenshot_after:true}, {vision:true});
        assert.equal(result.isError, true);
        assert.equal(result.computerFeedback.reason, 'mismatch');
        assert.match(result.content, /原动作已发出/);
        assert.match(result.content, /剩余 1 步未执行/);
        assert.equal(e.input.length, 1);
        assert.equal(e.captures + e.scans, 0);
        assert.equal(e.tool.instant('下一页'), null);
    }
});

test('invalid postconditions in a batch are rejected before any input, including outer options', async t => {
    const e = desktop(t);
    for (const bad of [{expect:{}}, {expect:{role:'Button'}}, {expect_timeout_ms:100},
            {expect:{id:'x'},expect_timeout_ms:0}, {expect:{name:'x', value:'x'}}]) {
        await assert.rejects(e.run({action:'sequence',steps:[scroll,wait,{...scroll,...bad}]}));
    }
    await assert.rejects(e.run({action:'sequence',steps:[scroll],expect:{id:'x'}}));
    assert.equal(e.input.length + e.trace.length, 0);
});

test('if focus moves while locating a selector, do not refocus during resolution', async t => {
    const e = desktop(t);
    await e.run(named);
    assert.equal(e.probes.find(p => p.action === 'resolve_element')?.focus, undefined);
    const focus = win.fg;
    try {
        e.onObserve = () => { win.fg = true; };
        e.onProbe = req => { if (req.action === 'ui_tree') win.fg = false; };
        await assert.rejects(e.run(named), /前台/);
    } finally { win.fg = focus; }
    assert.equal(e.input.length, 1);
    assert.equal(e.scans, 0);
});

test('Computer re-resolves the UIA ref before clicking and reports fresh feedback to text models', async t => {
    const e = desktop(t);
    const listing = await e.run(tree);
    assert.match(listing.content, /\[1\] Button.*预览/);
    assert.equal(e.monitors.length, 0);
    const result = await e.run(click);
    assert.deepEqual(e.trace, ['ui_tree', 'observe', 'resolve_element', 'left_click', 'observe']);
    assert.equal(e.probes[1].runtimeId, button.runtimeId);
    assert.equal(e.probes[1].hwnd, win.hwnd);
    assert.equal(e.probes[1].pid, win.pid);
    assert.deepEqual(e.input, [{action:'left_click', keys:[], x:160, y:140, hwnd:win.hwnd, pid:win.pid}]);
    assert.deepEqual(e.seen[1].target, {hwnd:win.hwnd, pid:win.pid});
    assert.match(result.display, /Freefall.*界面已变化/);
    assert.match(result.content, /返回/);
    assert.match(e.progress.join(''), /确认目标窗口[\s\S]*执行单步操作[\s\S]*等待界面反馈/);
    assert.equal(e.captures, 0);
});

test('Computer does not click or fall back to pixels when the same ref moves or resizes', async t => {
    for (const change of [{x:180}, {h:60}]) {
        const e = desktop(t);
        await e.run(tree);
        Object.assign(e.elements[0], change);
        await assert.rejects(e.run(click), /控件.*变化/);
        assert.equal(e.probes.at(-1).action, 'resolve_element');
        assert.equal(e.input.length + e.captures, 0);
    }
});

test('Freefall preserves native-miss OCR verification and dispatches one window-bound click', async t => {
    const e = desktop(t);
    e.elements = [];
    const result = await e.run(named);
    assert.match(e.progress.join(''), /本机识别窗口文字/);
    assert.equal(e.scans, 2);
    assert.equal(e.captures, 3);
    assert.deepEqual(e.input, [{action:'left_click', keys:[], hwnd:win.hwnd, pid:win.pid, x:165, y:133}]);
    assert.equal(e.seen.length, 2);
    assert.match(result.content, /本机文字识别/);
    assert.match(result.display, /界面已变化/);
    assert.doesNotMatch(result.content, /base64/);
});

test('a read shares a batch with one input, but a second Computer input needs a fresh decision', async t => {
    const e = desktop(t);
    const batch = {};
    await e.run(tree, {batch});
    await e.run(click, {batch});
    await assert.rejects(e.run(scroll, {batch}), /本批已有电脑操作/);
    assert.equal(e.input.length, 1);
    assert.equal(e.seen.length, 2);
    await e.run(scroll);
    assert.deepEqual(e.input.map(v => v.action), ['left_click', 'scroll']);
    assert.equal(e.monitors.length, 1);
});

test('a sequence must verify a concrete control on the same window before another input', async t => {
    const e = desktop(t);
    for (const middle of [[], [tree], [{action:'wait', duration:0}], [{...wait, hwnd:99}],
        [{action:'wait_for', hwnd:win.hwnd}]]) {
        await assert.rejects(e.run({action:'sequence', steps:[scroll, ...middle, named]}), /wait_for/);
    }
    assert.deepEqual(e.trace, []);
    const batch = {};
    const result = await e.run({action:'sequence', steps:[scroll, wait, named]}, {batch});
    assert.deepEqual(e.input.map(v => v.action), ['scroll', 'left_click']);
    assert.deepEqual(e.trace, ['observe', 'scroll', 'observe', 'list_windows', 'ui_tree',
        'observe', 'list_windows', 'ui_tree', 'resolve_element', 'left_click', 'observe']);
    assert.equal(result.content.match(/界面已变化/g)?.length, 2);
    await assert.rejects(e.run(scroll, {batch}), /本批已有电脑操作/);
    assert.equal(e.input.length, 2);
});

test('an unsuccessful sequence postcondition stops before the next action without replay', async t => {
    const e = desktop(t);
    e.elements.push({...button, id:'duplicate', runtimeId:'rid:2'});
    await assert.rejects(e.run({action:'sequence', steps:[scroll, wait, named]}), /已完成 1 步.*多个匹配控件/);
    assert.deepEqual(e.input.map(v => v.action), ['scroll']);
    assert.equal(e.scans, 0);
    assert.equal(e.seen.length, 2);
});

test('no progress blocks a third identical input, and new evidence clears the block', async t => {
    const e = desktop(t);
    e.change = false;
    assert.match((await e.run(scroll)).display, /未检测到变化/);
    assert.match((await e.run(scroll)).content, /停止重复/);
    await assert.rejects(e.run(scroll), /已拦截第三次/);
    assert.equal(e.input.length, 2);
    e.version++;
    e.change = true;
    assert.match((await e.run(scroll)).display, /界面已变化/);
    assert.equal(e.input.length, 3);
});

test('feedback failure preserves the input receipt and never resends it', async t => {
    const e = desktop(t);
    e.onObserve = () => { if (e.input.length) throw Error('fixture-probe-failure'); };
    const result = await e.run(scroll);
    assert.match(result.content, /滚动一次/);
    assert.match(result.display, /需要重新观察/);
    assert.doesNotMatch(result.content, /fixture-probe-failure/);
    assert.equal(e.input.length, 1);
    assert.equal(e.tool.instant('再来一点'), null);
});

test('takeover during a sequence aborts feedback and locks out further input for this turn', async t => {
    const e = desktop(t);
    e.onSleep = () => e.monitors[0].onPause();
    await assert.rejects(e.run({action:'sequence', steps:[scroll, wait, named]}));
    assert.deepEqual(e.takeover, ['pointer']);
    assert.equal(e.monitors[0].signal.aborted, true);
    assert.equal(e.tool.instant('再来一点'), null);
    await assert.rejects(e.run(scroll), /接管|暂停/);
    assert.equal(e.input.length, 1);
    assert.equal(e.probes.length, 0);
    e.tool.endTurn(e.task.signal);
    assert.equal(e.monitors[0].disposed, true);
    e.task = new AbortController();
    e.onSleep = null;
    await e.run(scroll);
    assert.equal(e.input.length, 2);
    assert.equal(e.monitors.length, 2);
});

test('watch survives model latency, suspends for prompts and stops on Escape or turn end', async t => {
    const e = desktop(t);
    await e.run(scroll);
    const [first] = e.monitors;
    assert.equal(first.disposed, false);
    e.tool.suspendWatch(e.task.signal);
    assert.equal(first.disposed, true);
    await e.run(scroll);
    const second = e.monitors[1];
    e.now += 5000;
    second.onStop();
    assert.deepEqual(e.takeover, ['escape']);
    await assert.rejects(e.run(scroll), /接管|暂停/);
    assert.equal(e.input.length, 2);
    e.tool.endTurn(e.task.signal);
    second.onPause();
    assert.deepEqual(e.takeover, ['escape']);
    assert.equal(second.disposed, true);
});

test('cancel or disposal while observing prevents a stale input from reaching the desktop', async t => {
    for (const cancel of [e => e.task.abort(), e => e.tool.dispose()]) {
        const e = desktop(t);
        e.onObserve = () => cancel(e);
        await assert.rejects(e.run(scroll));
        assert.equal(e.input.length, 0);
        e.tool.endTurn(e.task.signal);
        assert.equal(e.monitors[0].disposed, true);
        assert.equal(e.monitors[0].signal.aborted, true);
    }
});

test('only a recent full screenshot enables changed-window image feedback for a visual model', async t => {
    const e = desktop(t);
    const vision = {vision:true};
    const shot = {action:'screenshot', format:'png'};
    assert.equal(typeof (await e.run(scroll, vision)).content, 'string');
    await e.run({...shot, region:{x:100, y:100, width:200, height:120}}, vision);
    assert.equal(typeof (await e.run(scroll, vision)).content, 'string');
    await e.run(shot, vision);
    const reply = await e.run(scroll, vision);
    assert.equal(reply.content[0].type, 'text');
    assert.match(reply.content[0].text, /核对/);
    assert.deepEqual(reply.content[1], {type:'image', source:{type:'base64', media_type:'image/jpeg', data:'AQID'}});
    assert.equal(typeof (await e.run(scroll)).content, 'string');
    e.tool.endTurn(e.task.signal);
    e.task = new AbortController();
    assert.equal(typeof (await e.run(scroll, vision)).content, 'string');
});

test('raw coordinates require a current pixel match and a point inside the observed window', async t => {
    const e = desktop(t);
    const vision = {vision:true};
    const shot = {action:'screenshot', format:'png'};
    const point = {action:'left_click', hwnd:win.hwnd, x:160, y:140};
    await assert.rejects(e.run(point, vision), /画面|截取/);
    await e.run(shot, vision);
    await assert.rejects(e.run({...point, x:0}, vision), /超出目标窗口/);
    e.version++;
    await assert.rejects(e.run(point, vision), /画面|截取/);
    assert.equal(e.input.length, 0);
    await e.run(shot, vision);
    await e.run(point, vision);
    assert.deepEqual(e.input, [{...point, keys:[], pid:win.pid}]);
});
