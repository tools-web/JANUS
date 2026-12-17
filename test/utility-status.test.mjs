import test from 'node:test';
import assert from 'node:assert/strict';
import { mountUtilityStatus, utilityRows } from '../desktop/renderer/src/utility-status.js';

const tool = (id, status) => ({ id, label: id, summary: '处理文件', status, source: 'publisher/' + id, version: '1.8', size: 1536 });
const report = (enabled = true) => ({
    enabled,
    tools: [tool('jq', 'missing'), tool('yq', 'ready'), tool('rg', 'bundled'), tool('dasel', 'damaged'), tool('shfmt', 'system')],
});

test('utility inventory limits prepare actions to missing or damaged tools', () => {
    const response = report();
    response.tools.push({ id: 'new', status: 'unknown', error: 'private', size: -100 });
    const rows = utilityRows(response);
    assert.deepEqual(rows.filter(t => t.action).map(t => t.id), ['jq', 'dasel']);
    assert.deepEqual(rows.filter(t => t.ready).map(t => t.id), ['yq', 'rg', 'shfmt']);
    assert.equal(rows[0].meta, 'publisher/jq · 1.8 · 2 KB');
    assert.equal(rows.at(-1).status, 'unsupported');
    assert.equal(rows.at(-1).meta, '');
    assert.doesNotMatch(JSON.stringify(rows), /private/);
    for (const bad of [null, {}, { enabled: 'true', tools: [] }, { enabled: true, tools: [null] },
        { enabled: false, tools: [tool('../jq', 'missing')] },
        { enabled: true, tools: [tool('jq', 'system'), tool('jq', 'missing')] }])
        assert.equal(utilityRows(bad), null);
});

// Test the actual handlers without Electron, network access or process launches.
function page(t, hooks) {
    class Element {
        constructor(tag) { this.tag = tag; }
        children = [];
        classList = { toggle: () => {} };
        attrs = {};
        setAttribute(k, v) { this.attrs[k] = v; }
        addEventListener(name, run) { this[name] = run; }
        append(...children) { this.children.push(...children); }
        appendChild(child) { this.append(child); }
        set textContent(text) { this.text = text; this.children = []; }
        get textContent() { return (this.text ?? '') + this.children.map(c => c.textContent).join(''); }
        focus() { document.activeElement = this; }
        all() { return [this, ...this.children.flatMap(c => c.all())]; }
        querySelectorAll(tag) { return this.all().filter(c => c.tag === tag); }
    }
    const before = { document: globalThis.document, Node: globalThis.Node };
    t.after(() => {
        for (const [k, value] of Object.entries(before)) {
            if (value === undefined) delete globalThis[k];
            else globalThis[k] = value;
        }
    });
    globalThis.Node = Element;
    globalThis.document = {
        createElement: tag => new Element(tag),
        createElementNS: (_, tag) => new Element(tag),
        createTextNode: text => Object.assign(new Element('#text'), { textContent: text }),
    };
    const el = new Element('main');
    const dispose = mountUtilityStatus(el, { windows: true, check: async () => report(), ...hooks });
    const find = name => el.all().find(n => n.className?.split(' ').includes('utility-' + name));
    const filter = status => el.all().find(n => n.attrs['data-filter'] === status);
    const visible = () => find('list').children.map(c => c.attrs['data-tool']);
    const search = text => {
        find('search').value = text;
        find('search').input();
    };
    return { el, find, dispose, filter, visible, search };
}

test('opening and refreshing only probe status, manual download and repair verify readiness even with automatic downloads off', async t => {
    const r = report(false);
    const calls = [];
    const { find } = page(t, {
        check: async () => { calls.push('check'); return r; },
        prepare: async id => { calls.push(id); r.tools.find(item => item.id === id).status = 'ready'; },
    });
    await Promise.resolve();
    assert.equal(find('toggle').attrs['aria-checked'], 'false');
    assert.equal(find('summary').textContent, '3 / 5 可用');
    await find('refresh').click();
    assert.deepEqual(calls, ['check', 'check']);
    const download = find('prepare');
    download.focus();
    await download.click();
    assert.equal(document.activeElement.attrs['data-tool'], 'jq');
    assert.equal(find('prepare').textContent, '修复');
    await download.click(); // detached, stale button
    await find('prepare').click();
    assert.equal(find('list').querySelectorAll('button').length, 0);
    assert.equal(find('batch').hidden, true);
    assert.equal(find('summary').textContent, '5 / 5 可用');
    assert.deepEqual(calls, ['check', 'check', 'jq', 'check', 'dasel', 'check']);
});

test('duplicate requests are suppressed, raw errors are hidden and a failed switch leaves its original value', async t => {
    const gate = Promise.withResolvers();
    let calls = 0, saves = 0;
    const { find, el } = page(t, {
        prepare: async () => { calls++; return gate.promise; },
        save: async () => { if (!saves++) throw Error('private'); },
    });
    await Promise.resolve();
    const first = find('prepare').click();
    assert.equal(find('list').attrs['aria-busy'], 'true');
    await find('prepare').click();
    await find('toggle').click();
    assert.equal(calls, 1);
    assert.equal(saves, 0);
    gate.reject(Error('private'));
    await first;
    assert.equal(find('list').attrs['aria-busy'], 'false');
    assert.equal(find('error').hidden, false);
    assert.doesNotMatch(el.textContent, /private/);
    await find('toggle').click();
    assert.equal(find('toggle').attrs['aria-checked'], 'true');
    assert.doesNotMatch(el.textContent, /private/);
    await find('toggle').click();
    assert.equal(find('toggle').attrs['aria-checked'], 'false');
    assert.equal(find('error').hidden, true);
});

test('failed check leaves a retry path and a silent no-op preparation is never presented as success', async t => {
    let count = 0;
    const { find } = page(t, {
        check: async () => count++ ? report() : null,
        prepare: async () => {},
    });
    await Promise.resolve();
    assert.equal(find('toggle').attrs['aria-disabled'], 'true');
    assert.equal(find('prepare'), undefined);
    await find('refresh').click();
    assert.equal(find('error').hidden, true);
    await find('prepare').click();
    assert.equal(find('error').hidden, false);
    assert.match(find('error').textContent, /尚未确认/);
    assert.equal(find('item').attrs['data-state'], 'missing');
});

test('non-Windows pages never probe and a disposed page ignores late replies', async t => {
    let calls = 0;
    const { el } = page(t, { windows: false, check: () => calls++ });
    assert.equal(calls, 0);
    assert.equal(el.querySelectorAll('button').length, 0);
    const gate = Promise.withResolvers();
    const { find, dispose } = page(t, { check: () => gate.promise });
    dispose();
    gate.resolve(report());
    await Promise.resolve();
    assert.equal(find('prepare'), undefined);
});

test('catalog search narrows counts and actions by source, name and purpose, never starting a download', async t => {
    const r = report();
    r.tools.push({ ...tool('scc', 'missing'), summary: '统计代码' }, tool('x', 'unsupported'));
    const calls = [];
    const { filter, find, visible, search } = page(t, { check: async () => r, prepare: async id => calls.push(id) });
    await Promise.resolve();
    assert.deepEqual(visible(), ['jq', 'yq', 'rg', 'dasel', 'shfmt', 'scc', 'x']);
    const stale = find('prepare');
    search('  发布者  ');
    assert.deepEqual(visible(), []);
    assert.equal(find('batch').hidden, true);
    assert.equal(find('empty').hidden, false);
    await stale.click();
    search('  Publisher/   代码 ');
    assert.deepEqual(visible(), ['scc']);
    assert.equal(filter('missing').textContent, '待下载1');
    filter('damaged').click();
    assert.deepEqual(visible(), []);
    find('reset').click();
    assert.equal(document.activeElement, find('search'));
    assert.equal(filter('all').attrs['aria-pressed'], 'true');
    filter('ready').click();
    assert.deepEqual(visible(), ['yq', 'rg', 'shfmt']);
    filter('missing').click();
    assert.deepEqual(visible(), ['jq', 'scc']);
    filter('damaged').click();
    assert.deepEqual(visible(), ['dasel']);
    search('DAsel');
    assert.deepEqual(visible(), ['dasel']);
    assert.deepEqual(calls, []);
});

test('batch prepares only visible pending tools, reports verified partial success and keeps failed tools retryable', async t => {
    const r = report(false);
    r.tools[0].downloadSize = 512;
    r.tools.push({ ...tool('outside', 'missing'), summary: '其他' }, tool('unavailable', 'unknown'));
    const calls = [];
    const { find, el, search } = page(t, {
        check: async () => { calls.push('check'); return r; },
        prepare: async id => {
            calls.push(id);
            if (id === 'jq') throw Error('private');
            r.tools.find(row => row.id === id).status = 'ready';
        },
    });
    await Promise.resolve();
    search('处理文件');
    assert.match(find('batch').textContent, /下载并修复 2 项 · 2 KB/);
    await find('batch').click();
    assert.deepEqual(calls, ['check', 'jq', 'dasel', 'check']);
    assert.equal(find('batch').hidden, true);
    assert.equal(find('toggle').attrs['aria-checked'], 'false');
    assert.equal(find('notice').textContent, '1 项已就绪 · 1 项未就绪');
    assert.match(find('error').textContent, /jq/);
    assert.doesNotMatch(el.textContent, /private/);
    assert.equal(find('prepare').attrs['aria-label'], '重试 jq');
    assert.equal(find('summary').textContent, '4 / 7 可用');
    assert.equal(find('search').value, '处理文件');
});

test('batch stop finishes the current item, rechecks status and leaves unstarted items alone', async t => {
    const r = report(), gate = Promise.withResolvers(), calls = [];
    const { find, filter } = page(t, {
        check: async () => { calls.push('check'); return r; },
        prepare: async id => {
            calls.push(id);
            await gate.promise;
            r.tools.find(row => row.id === id).status = 'ready';
        },
    });
    await Promise.resolve();
    const pending = find('batch').click();
    assert.equal(find('list').attrs['aria-busy'], 'true');
    assert.match(find('notice').textContent, /1 \/ 2 .*jq/);
    assert.equal(find('progress').max, 2);
    assert.deepEqual(find('list').querySelectorAll('button').map(b => b.textContent), ['准备中…', '排队中']);
    assert.equal(find('stop').hidden, false);
    await find('prepare').click();
    await find('batch').click();
    await find('refresh').click();
    filter('ready').click();
    assert.equal(filter('all').attrs['aria-pressed'], 'true');
    find('stop').click();
    assert.equal(find('stop').attrs['aria-disabled'], 'true');
    gate.resolve();
    await pending;
    assert.deepEqual(calls, ['check', 'jq', 'check']);
    assert.equal(find('stop').hidden, true);
    assert.equal(find('list').attrs['aria-busy'], 'false');
    assert.match(find('notice').textContent, /已停止 .*1 项已就绪 .*1 项未开始/);
    assert.equal(find('prepare').attrs['aria-label'], '修复 dasel');
});

test('leaving the page stops the queue, and an unverified batch cannot be started again until refreshed', async t => {
    const gate = Promise.withResolvers(), calls = [];
    const old = page(t, {
        check: async () => { calls.push('check'); return report(); },
        prepare: async id => { calls.push(id); await gate.promise; },
    });
    await Promise.resolve();
    const pending = old.find('batch').click();
    old.dispose();
    gate.resolve();
    await pending;
    assert.deepEqual(calls, ['check', 'jq']);
    let count = 0;
    const { find, filter } = page(t, {
        check: async () => ++count === 2 ? null : report(),
        prepare: async id => calls.push(id),
    });
    await Promise.resolve();
    await find('batch').click();
    assert.match(find('error').textContent, /状态尚未确认/);
    assert.equal(find('batch').attrs['aria-disabled'], 'true');
    await find('batch').click();
    filter('missing').click();
    assert.equal(find('prepare').attrs['aria-disabled'], 'true');
    await find('prepare').click();
    assert.deepEqual(calls, ['check', 'jq', 'jq', 'dasel']);
    await find('refresh').click();
    assert.equal(find('prepare').attrs['aria-disabled'], 'false');
});
