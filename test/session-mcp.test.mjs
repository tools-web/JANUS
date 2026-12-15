import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFavorite, sessionPatch } from '../desktop/renderer/src/run-policy.js';
import { mergeHomeOptions, effectiveHomeOptions, pendingSessionOptions } from '../desktop/renderer/src/home-options.js';

const home = mkdtempSync(join(tmpdir(), 'janus-session-tools-'));
const prior = process.env.SOLO_HOME;
process.env.SOLO_HOME = home;
after(() => {
    if (prior === undefined) delete process.env.SOLO_HOME; else process.env.SOLO_HOME = prior;
    rmSync(home, { recursive: true, force: true });
});
const { Manager } = await import('../desktop/main/manager.js');
const { loadSession } = await import('../src/session.js');
const tick = () => new Promise(resolve => setImmediate(resolve));
const mockClient = label => ({ name: label, asTools: () => [{ name: 'mcp__' + label + '__list',
    description: 'fixture', schema: { type: 'object', properties: {} }, run: () => assert.fail('no tool dispatch') }] });

function sandbox() {
    const cfg = { provider: 'fixture', providers: { fixture: { type: 'openai', model: 'sample',
        baseURL: 'http://127.0.0.1:1/v1' } }, autoResumeBackground: false };
    return Object.assign(Object.create(Manager.prototype), {
        cfg, hooks: { emit() {}, defaultWeb: () => false, defaultMode: () => 'ask' },
        live: new Map(), pendingSaves: new Map(), lastUsed: new Map(), parked: new Map(), loading: new Map(),
        ensure: async function (id) { return this.live.get(id); }, emitState() {}, saveSoon() {},
        mcpFor: async () => [mockClient('demo')],
    });
}
function fixture(manager, id) {
    const tools = ['initial'];
    const l = { id, data: {}, cwd: home, rt: { setMcpTools(next) { tools.splice(0, tools.length, ...next.map(t => t.name)); } },
        agent: { messages: [], provider: { r: { model: 'sample' } }, backgroundAgents: [], bgWatch: new Map() },
        questions: new Map(), permissions: new Map() };
    manager.live.set(id, l);
    return { l, tools };
}

test('home settings only forward a deliberate pause, and stored favorites cannot silently restore tools', () => {
    const original = { mode: 'plan' };
    const next = mergeHomeOptions(original, { mcpPaused: true });
    assert.deepEqual(original, { mode: 'plan' });
    assert.equal(effectiveHomeOptions(next).mcpPaused, true);
    assert.deepEqual(pendingSessionOptions(next), { mode: 'plan', mcpPaused: true });
    assert.deepEqual(pendingSessionOptions(mergeHomeOptions(next, { mcpPaused: false })), original);
    assert.equal(pendingSessionOptions({ mcpPaused: 'false' }), null);
    const base = { id: 'read', noWeb: false, manual: true };
    const stored = readFavorite({ ...base, mcpPaused: false, mode: 'yolo', provider: 'unexpected', web: true });
    assert.deepEqual(stored, base);
    assert.ok(!Object.hasOwn(sessionPatch({ mcpPaused: true }, stored), 'mcpPaused'));
    assert.equal(sessionPatch({}, readFavorite({ ...base, mcpPaused: true })).mcpPaused, true);
    assert.deepEqual(sessionPatch({ mcpPaused: true }, { ...base, id: '', mcpPaused: false }), { mcpPaused: false });
});

test('connection completions cannot remount a paused or replaced runtime, and other sessions keep their own tools', async () => {
    const manager = sandbox();
    const a = fixture(manager, 'a'), b = fixture(manager, 'b');
    let resolve;
    manager.mcpFor = () => new Promise(done => { resolve = done; });
    const slow = manager.refreshSessionMcp(a.l);
    await manager.setOptions('a', { mcpPaused: true });
    assert.deepEqual(a.tools, []);
    assert.deepEqual(b.tools, ['initial']);
    resolve([mockClient('stale')]);
    await slow;
    assert.deepEqual(a.tools, []);
    let connections = 0;
    manager.mcpFor = async () => { connections++; return [mockClient('fresh')]; };
    manager.refreshMcpTools();
    await tick();
    assert.equal(connections, 1);
    assert.deepEqual(b.tools, ['mcp__fresh__list']);
    assert.deepEqual(a.tools, []);
    await manager.setOptions('a', { mcpPaused: false });
    await tick();
    assert.deepEqual(a.tools, b.tools);
    const delayed = manager.refreshSessionMcp(b.l);
    b.l.rt = { setMcpTools: () => assert.fail('new runtime must not be changed') };
    await delayed;
    assert.equal(connections, 3);
});

test('an older refresh cannot overtake the latest connection or a closed session', async () => {
    const manager = sandbox();
    const { l, tools } = fixture(manager, 'a');
    const pending = [];
    manager.mcpFor = () => new Promise(done => pending.push(done));
    const a = manager.refreshSessionMcp(l);
    const b = manager.refreshSessionMcp(l);
    pending[1]([mockClient('new')]); await b;
    pending[0]([mockClient('old')]); await a;
    assert.deepEqual(tools, ['mcp__new__list']);
    const afterClose = manager.refreshSessionMcp(l);
    manager.live.delete(l.id);
    pending[2]([mockClient('closed')]); await afterClose;
    assert.deepEqual(tools, ['mcp__new__list']);
});

test('busy, invalid, unanswered or unwritable sessions cannot change MCP state', async () => {
    const manager = sandbox();
    const { l, tools } = fixture(manager, 'a');
    const pause = () => manager.setOptions('a', { mcpPaused: true });
    await assert.rejects(manager.setOptions('a', { mcpPaused: 1 }), /无效/);
    l.agent.running = true;
    await assert.rejects(pause(), /运行中/);
    l.agent.running = false;
    l.questions.set('one', {});
    await assert.rejects(pause(), /待回应/);
    l.questions.clear();
    l.agent.bgWatch.set('watch', {});
    await assert.rejects(pause(), /后台任务/);
    l.agent.bgWatch.clear();
    assert.deepEqual(tools, ['initial']);
    await pause();
    l.agent.messages.push({ role: 'user' });
    manager.sessionData = () => ({});
    manager.saveSessionData = () => { throw new Error('fixture storage'); };
    await assert.rejects(manager.setOptions('a', { mcpPaused: false, mode: 'plan' }), /storage/);
    assert.equal(l.data.mcpPaused, true);
    assert.equal(l.agent.mode, undefined);
    assert.deepEqual(tools, []);
});

test('a real runtime starts without consulting MCP, persists the choice, and restores only the demo tools on explicit request', async () => {
    const manager = sandbox();
    let connects = 0;
    manager.mcpFor = async () => { connects++; return [mockClient('fixture')]; };
    const id = await manager.create(home, { mcpPaused: true });
    const l = manager.live.get(id);
    try {
        const tools = () => l.agent.tools.map(tool => tool.name);
        const initial = tools();
        assert.equal(connects, 0);
        assert.ok(initial.length && !initial.some(name => name.startsWith('mcp__')));
        l.agent.messages.push({ role: 'user', content: [{ type: 'text', text: 'demo' }] });
        manager.save(l, { strict: true });
        assert.equal(loadSession(id).mcpPaused, true);
        await manager.setOptions(id, { mcpPaused: false });
        await tick();
        assert.equal(connects, 1);
        assert.ok(tools().includes('mcp__fixture__list'));
        assert.equal(loadSession(id).mcpPaused, false);
        await manager.setOptions(id, { mcpPaused: true });
        assert.deepEqual(tools(), initial);
        assert.equal(loadSession(id).mcpPaused, true);
    } finally { l.dispose(); }
});
