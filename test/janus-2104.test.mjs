// 2.10.4 丝滑（按实测改，见 CHANGELOG）
//   · 工具在跑时界面不再空转：运行中的装饰动画只走合成器、窗口不在前台时循环动画暂停
//   · 流程图视口尺寸缓存（以前每次刷新都强制整页重排）、Flag 播报逐条缓存扫描结果、工作台刷新间隔随耗时自适应
//   · 联网搜索有总时限（以前最长一次 260 秒）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'janus-2104-'));
process.env.SOLO_HOME = path.join(scratch, 'home');
test.after(() => fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 2 }));
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const { webSearch, resetSearchBackends, SEARCH_BUDGET_MS } = await import('../src/tools/websearch.js');
const { resetNetState } = await import('../src/netstate.js');
const { extractLiveSessionFlags } = await import('../desktop/renderer/src/chat-flag-ticker.js');
const { FlowView } = await import('../desktop/renderer/src/flow.js');
const { installMotionPause } = await import('../desktop/renderer/src/motion-pause.js');

// ───────── 联网搜索总时限 ─────────
const realFetch = globalThis.fetch;
test.afterEach(() => { globalThis.fetch = realFetch; resetSearchBackends(); resetNetState(); });
/** 请求一直不回，直到调用方的 signal 中止（模拟某个搜索入口卡住） */
const hang = (init) => new Promise((_, reject) => {
    const s = init?.signal;
    if (s?.aborted)
        return reject(s.reason);
    s?.addEventListener('abort', () => reject(s.reason), { once: true });
});

test('WebSearch: a stuck engine only gets its slice, the next engine still answers', async () => {
    const calls = [];
    globalThis.fetch = async (url, init) => {
        const u = String(url);
        calls.push(u.replace(/\?.*/, ''));
        if (u.includes('wikipedia.org/w/api.php'))
            return new Response(JSON.stringify({ query: { search: [{ title: 'RFC 8439', snippet: 'ChaCha20 and <b>Poly1305</b>' }] } }), { status: 200, headers: { 'content-type': 'application/json' } });
        return hang(init); // Bing / DuckDuckGo 卡住
    };
    const t0 = Date.now();
    const r = await webSearch({ webSearch: { provider: 'auto' }, providers: {} }, 'rfc 8439 wikipedia', { count: 3, signal: AbortSignal.timeout(30_000), budgetMs: 8_000, sliceMs: 600 });
    const ms = Date.now() - t0;
    assert.equal(r.engine, 'Wikipedia');
    assert.equal(r.hits[0].title, 'RFC 8439 - Wikipedia');
    assert.ok(ms < 4_000, `stuck engines are cut at their slice (took ${ms} ms)`);
    assert.ok(calls.some(u => u.includes('bing.com')) && calls.some(u => u.includes('duckduckgo.com')), 'the earlier engines were tried first');
});

test('WebSearch: when everything hangs the whole search ends at the budget with a clear reason (no relaxed retry past it)', async () => {
    globalThis.fetch = async (url, init) => hang(init);
    const t0 = Date.now();
    const err = await webSearch({ webSearch: { provider: 'auto' }, providers: {} }, 'nodejs "release notes" 2026 changelog', { count: 3, signal: AbortSignal.timeout(30_000), budgetMs: 2_500 }).catch(e => e);
    const ms = Date.now() - t0;
    assert.ok(err instanceof Error);
    assert.ok(ms < 4_500, `the search stops at the budget (took ${ms} ms)`);
    assert.match(err.message, /Bing: \d+ 秒内没有返回/);
    assert.match(err.message, /DuckDuckGo: 已跳过（这次搜索的总时限 3 秒已用完）/);
    assert.ok(SEARCH_BUDGET_MS <= 60_000, 'the default budget stays well under the 190 s p99 seen in the audit ledger');
});

test('WebSearch: the caller\'s own abort still wins over the budget bookkeeping', async () => {
    globalThis.fetch = async (url, init) => hang(init);
    const ac = new AbortController();
    setTimeout(() => ac.abort(new Error('stopped by user')), 200);
    const err = await webSearch({ webSearch: { provider: 'auto' }, providers: {} }, 'anything at all', { signal: ac.signal }).catch(e => e);
    assert.equal(err.message, 'stopped by user');
});

// ───────── Flag 播报：逐条缓存 ─────────
function bigView() {
    const items = [];
    for (let i = 0; i < 400; i++) {
        items.push({ id: `a${i}`, kind: 'assistant', text: `第 ${i} 段分析 {not a flag} 继续` });
        items.push({ id: `t${i}`, kind: 'tool', name: 'Bash', output: i % 50 === 7 ? `| 题${i} | ✅ | flag{case_${i}_ok} |` : `{"exit": ${i}}`, progress: '' });
    }
    items.push({ id: 'last', kind: 'assistant', text: '夜递固件：flag{night_drop_9a1}' });
    return { state: { flags: [] }, items };
}
const fresh = (view) => extractLiveSessionFlags({ ...view, items: view.items.map(it => ({ ...it })) });

test('flag ticker: cached scan gives exactly the same list (values, topics, order) as a fresh scan', () => {
    const view = bigView();
    const first = extractLiveSessionFlags(view);
    assert.deepEqual(first.map(f => f.value), ['flag{night_drop_9a1}', 'flag{case_357_ok}', 'flag{case_307_ok}', 'flag{case_257_ok}', 'flag{case_207_ok}', 'flag{case_157_ok}', 'flag{case_107_ok}', 'flag{case_57_ok}', 'flag{case_7_ok}']);
    assert.equal(first[0].topic, '夜递固件');
    assert.equal(first.at(-1).topic, '题7');
    assert.deepEqual(extractLiveSessionFlags(view), first, 'second (cached) pass');
    assert.deepEqual(fresh(view), first, 'uncached objects');
});

test('flag ticker: an unchanged transcript is not re-scanned; a streamed delta is', () => {
    const view = bigView();
    extractLiveSessionFlags(view);
    const exec = RegExp.prototype.exec;
    let calls = 0;
    RegExp.prototype.exec = function (...a) { calls++; return exec.apply(this, a); };
    try {
        extractLiveSessionFlags(view);
        assert.equal(calls, 0, 'nothing changed → no regex work at all');
        view.items[10].text += ' 新结果 flag{streamed_in_42}';
        const list = extractLiveSessionFlags(view);
        assert.ok(calls > 0 && calls < 20, `only the changed item is scanned again (${calls} regex calls)`);
        assert.equal(list[0].value, 'flag{night_drop_9a1}', 'order still follows transcript position');
        assert.ok(list.some(f => f.value === 'flag{streamed_in_42}'));
        assert.deepEqual(list, fresh(view));
    }
    finally {
        RegExp.prototype.exec = exec;
    }
});

test('flag ticker: wrong/ruled-out flags stay excluded and Task topics still apply with the cache', () => {
    const view = {
        state: { flags: [{ value: 'flag{bad_one_77}', status: 'wrong' }] },
        items: [
            { id: 'task1', kind: 'tool', name: 'Task', input: { description: '门闩' }, output: '' },
            { id: 'sub1', kind: 'tool', name: 'Bash', parentId: 'task1', output: 'got flag{latch_ok_1} and flag{bad_one_77}' },
        ],
    };
    const a = extractLiveSessionFlags(view);
    assert.deepEqual(a.map(f => [f.value, f.topic]), [['flag{latch_ok_1}', '门闩']]);
    view.items[0].input.description = '门闩 2';
    assert.deepEqual(extractLiveSessionFlags(view).map(f => f.topic), ['门闩 2'], 'topic comes from the current Task label, not the cache');
});

// ───────── 流程图：视口尺寸缓存 ─────────
function fakeFlow(w, h) {
    const reads = { n: 0 };
    const el = { get clientWidth() { reads.n++; return w; }, get clientHeight() { reads.n++; return h; } };
    const f = Object.create(FlowView.prototype);
    Object.assign(f, { el, vp: null, size: { w: 1200, h: 900 }, t: { x: 0, y: 0, k: 1 }, nodes: [], cullOn: false });
    f.to = (t) => { f.t = { ...t }; };
    return { f, reads };
}

test('flow view: fit/focus/zoom use the cached viewport instead of forcing a layout each time', () => {
    const { f, reads } = fakeFlow(600, 400);
    f.fit(false);
    assert.equal(reads.n, 2, 'first call measures once (no ResizeObserver callback yet)');
    const k = f.t.k;
    for (let i = 0; i < 20; i++)
        f.fit(false);
    f.zoomBy(1.2);
    assert.equal(reads.n, 2, 'later calls reuse the cached size');
    assert.ok(k > 0.45 && k < 1);
    f.vp = { w: 1300, h: 1000 }; // ResizeObserver 回调记下的新尺寸
    f.fit(false);
    assert.equal(f.t.k, 1, 'a new size from the observer is used');
    assert.equal(reads.n, 2);
});

test('flow view: a zero size (just re-attached, observer not called yet) is measured again', () => {
    const { f, reads } = fakeFlow(800, 500);
    f.vp = { w: 0, h: 0 };
    f.fit(false);
    assert.equal(reads.n, 2);
    assert.deepEqual(f.vp, { w: 800, h: 500 });
});

test('flow view: no layout reads remain outside the observer callback and viewport()', () => {
    const src = read('desktop/renderer/src/flow.js').replace(/\/\/.*$/gm, '');
    const hits = src.split('\n').filter(l => /\.clientWidth|\.clientHeight/.test(l));
    assert.equal(hits.length, 2, hits.join('\n'));
});

// ───────── 工作台刷新间隔 ─────────
test('panel refresh gap grows with render cost (≤ ~20% of the UI thread), clamped to 180 ms … 1 s', () => {
    const src = read('desktop/renderer/src/panel.js').replace(/\r\n/g, '\n');
    const a = src.indexOf('    static refreshGap(');
    const b = src.indexOf('\n    update(immediate', a);
    assert.ok(a > 0 && b > a);
    const P = Function(`return class P {\n${src.slice(a, b)}\n}`)();
    assert.equal(P.refreshGap(undefined), 180);
    assert.equal(P.refreshGap(0), 180);
    assert.equal(P.refreshGap(10), 180);
    assert.equal(P.refreshGap(60), 300);
    assert.equal(P.refreshGap(150), 750);
    assert.equal(P.refreshGap(900), 1000);
    assert.equal(P.smoothCost(undefined, 50), 50);
    assert.equal(P.smoothCost(50, 10), 34);
    assert.equal(P.smoothCost(50, NaN), 50);
    assert.match(src, /const gap = Panel\.refreshGap\(this\.renderCost\);/);
});

// ───────── 窗口不在前台时暂停循环动画 ─────────
function fakeEnv() {
    const timers = new Map();
    let id = 0;
    const handlers = new Map();
    const classes = new Set();
    const env = {
        focused: true,
        hidden: false,
        anims: [],
        win: {
            addEventListener: (n, fn) => handlers.set(n, fn),
            removeEventListener: (n) => handlers.delete(n),
            setTimeout: (fn) => { timers.set(++id, { fn, every: false }); return id; },
            setInterval: (fn) => { timers.set(++id, { fn, every: true }); return id; },
            clearTimeout: (t) => timers.delete(t),
            clearInterval: (t) => timers.delete(t),
        },
        doc: {
            get hidden() { return env.hidden; },
            hasFocus: () => env.focused,
            getAnimations: () => env.anims.filter(a => a.playState !== 'idle'),
            addEventListener: (n, fn) => handlers.set(`doc:${n}`, fn),
            removeEventListener: (n) => handlers.delete(`doc:${n}`),
            documentElement: { classList: { toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)), remove: (c) => classes.delete(c) } },
        },
        fire: (n) => handlers.get(n)?.(),
        /** 跑完到期的一次性计时器；every=true 时把循环计时器也跑一遍 */
        tick: (every = false) => { for (const [k, t] of [...timers]) if (t.every === every) { if (!every) timers.delete(k); t.fn(); } },
        handlers,
        classes,
        timers,
    };
    return env;
}
const anim = (iterations, connected = true) => ({
    playState: 'running', pauses: 0, plays: 0,
    effect: { getTiming: () => ({ iterations }), target: { isConnected: connected } },
    pause() { this.playState = 'paused'; this.pauses++; },
    play() { this.playState = 'running'; this.plays++; },
});

test('motion pause: only infinite running animations pause in the background and resume on return', () => {
    const env = fakeEnv();
    const spinner = anim(Infinity), dot = anim(Infinity), toast = anim(1);
    env.anims.push(spinner, dot, toast);
    const off = installMotionPause({ win: env.win, doc: env.doc });
    env.tick();
    assert.equal(spinner.pauses + dot.pauses + toast.pauses, 0, 'focused: nothing paused');

    env.focused = false;
    env.fire('blur');
    env.tick();
    assert.equal(spinner.playState, 'paused');
    assert.equal(dot.playState, 'paused');
    assert.equal(toast.playState, 'running', 'one-shot (entrance / toast) animations keep playing');
    assert.ok(env.classes.has('motion-paused'));

    const late = anim(Infinity); // 后台期间新出现的转圈
    env.anims.push(late);
    env.tick(true);
    assert.equal(late.playState, 'paused', 'new loops are caught by the rescan');

    dot.effect.target.isConnected = false; // 期间被移除
    env.focused = true;
    env.fire('focus');
    env.tick();
    assert.equal(spinner.playState, 'running');
    assert.equal(late.playState, 'running');
    assert.equal(dot.plays, 0, 'a removed element\'s animation is not restarted');
    assert.ok(!env.classes.has('motion-paused'));
    assert.equal(env.timers.size, 0, 'no rescan timer left while focused');
    off();
    assert.equal(env.handlers.size, 0, 'uninstall removes every listener');
});

test('motion pause: a hidden (minimised) window pauses too; uninstall resumes what it paused', () => {
    const env = fakeEnv();
    const spinner = anim(Infinity);
    env.anims.push(spinner);
    const off = installMotionPause({ win: env.win, doc: env.doc });
    env.tick();
    env.hidden = true;
    env.fire('doc:visibilitychange');
    env.tick();
    assert.equal(spinner.playState, 'paused');
    off();
    assert.equal(spinner.playState, 'running');
    assert.equal(env.timers.size, 0);
});

test('motion pause: does nothing where the Web Animations API is missing', () => {
    assert.equal(typeof installMotionPause({ win: {}, doc: {} }), 'function');
});

// ───────── 样式：运行中的动画只走合成器 ─────────
test('motion-lite.css: loaded after styles.css and before the ui-0912 layout layer', () => {
    const html = read('desktop/renderer/index.html');
    const links = [...html.matchAll(/<link rel="stylesheet" href="([^"]+)">/g)].map(m => m[1]);
    // Feature styles can follow the layout layer. The animation override must
    // still load exactly once, after the base CSS and immediately before it.
    for (const name of ['styles.css', 'motion-lite.css', 'ui-0912.css'])
        assert.equal(links.filter(link => link === name).length, 1, name);
    assert.ok(links.indexOf('motion-lite.css') > links.indexOf('styles.css'));
    assert.equal(links.indexOf('ui-0912.css'), links.indexOf('motion-lite.css') + 1);
    assert.match(read('desktop/renderer/src/main.js'), /^installMotionPause\(\);$/m);
});

test('motion-lite.css: switches off every per-frame repaint animation and only animates opacity/transform', () => {
    const css = read('desktop/renderer/motion-lite.css').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const sel of ['.status-line .txt', '.act-row.think.live > .act-line .verb', '.cpill.cring.running .fg', '.fe.cur:not(.fresh)', '.fn.s-running', '.fn.s-waiting']) {
        const re = new RegExp(`${sel.replace(/[.*+?^${}()|[\]\\>]/g, '\\$&')}\\s*(?:,[^{]*)?\\{[^}]*animation:\\s*none`);
        assert.match(css, re, sel);
    }
    for (const [, body] of css.matchAll(/@keyframes [\w-]+ \{([^@]*?\})\s*\}/g)) {
        const props = [...body.matchAll(/([a-z-]+)\s*:/g)].map(m => m[1]);
        assert.ok(props.every(p => p === 'opacity' || p === 'transform'), `keyframes animate only composited properties: ${props}`);
    }
    // 窗口在后台时，后来才新建的指示器也立刻停（不等 JS 下一轮扫描）
    assert.match(css, /html\.motion-paused :is\([^)]*\.run-pill \.rp-dot[^)]*\.status-line \.orb i[^)]*\)[^{]*\{ animation-play-state: paused; \}/);
    // 原来的流光 / 发光关键帧在 styles.css 里仍是 background-position / box-shadow，必须都被盖住
    const styles = read('desktop/renderer/styles.css');
    assert.match(styles, /@keyframes shimmer \{ from \{ background-position/);
    assert.match(styles, /@keyframes fnGlow \{/);
});

test('run pill: the breathing dot is built once and only its text changes every second', () => {
    const src = read('desktop/renderer/src/main.js');
    const paint = src.slice(src.indexOf('function paintRun(v) {'), src.indexOf('let runTimer = 0;'));
    assert.ok(paint.length > 200);
    assert.doesNotMatch(paint, /h\('i', \{ class: 'rp-dot' \}\)/, 'no new dot per tick (its animation restarted every second)');
    assert.match(paint, /paintRunPill\('run-pill no-drag wait'/);
    assert.match(paint, /paintRunPill\('run-pill no-drag', what,/);
    assert.match(src, /^const runPillDot = h\('i', \{ class: 'rp-dot' \}\)/m);
    // run-observation.test.mjs 把 paintRunObservation 到 paintRun 之间切出来单独跑：这段里不能多出依赖
    const slice = src.slice(src.indexOf('function paintRunObservation('), src.indexOf('function paintRun(v)'));
    assert.doesNotMatch(slice, /runPillDot|paintRunPill/);
});
