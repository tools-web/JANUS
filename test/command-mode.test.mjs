import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const home = mkdtempSync(path.join(tmpdir(), 'janus-command-mode-'));
const prior = process.env.SOLO_HOME;
process.env.SOLO_HOME = home;
after(() => {
    if (prior === undefined) delete process.env.SOLO_HOME;
    else process.env.SOLO_HOME = prior;
    rmSync(home, { recursive: true, force: true });
});
const { Agent } = await import('../src/agent.js');
const { DesktopUI, Manager } = await import('../desktop/main/manager.js');

// Test the permission path only. No runtime, provider, shell or tool is launched.
const shell = {
    name: 'Bash', shell: true, readOnly: false, ruleArg: input => input.command,
    run: () => assert.fail('permission checks must not dispatch tools'),
};
const ps = { ...shell, name: 'PowerShell' };
const blocked = 'git reset --hard';
const direct = { ok: true, by: 'mode' };
function permit(agent, tool = shell, command = 'npm run docs', hook, signal) {
    return agent.permit(tool, { command }, command, hook, signal);
}
function fixture(options = {}) {
    const cards = [];
    const agent = new Agent({
        cwd: home, host: { kind: 'local', path }, tools: [], mode: 'direct',
        interactive: true, desktopCommands: true,
        ui: { askPermission(req) { cards.push(req); return Promise.resolve('no'); } },
        ...options,
    });
    return { agent, cards };
}

test('direct approves ordinary local Bash and PowerShell requests without remembering rules', async () => {
    const { agent, cards } = fixture();
    assert.deepEqual(await permit(agent, shell, 'npm run docs && npm run check'), direct);
    assert.deepEqual(await permit(agent, ps, 'npm run report'), direct);
    assert.deepEqual(cards, []);
    assert.deepEqual(agent.sessionRules, []);
});

test('explicit outside-write checks apply to direct commands with identified output paths', async () => {
    const { agent, cards } = fixture({
        host: { kind: 'local', path, inside: (root, file) => !path.relative(root, file).startsWith('..') },
        confirmOutsideWrites: () => true,
    });
    assert.deepEqual(await permit(agent, shell, 'echo check > result.txt'), direct);
    assert.equal((await permit(agent, shell, 'echo check > ../outside.txt')).ok, false);
    assert.equal(cards.length, 1);
    assert.match(cards[0].danger, /目录之外/);
    assert.equal(cards[0].canDirect, undefined);
});

test('deny rules and plan mode reject commands before any prompt or direct approval', async () => {
    for (const options of [{ deny: ['Bash(npm run docs)'] }, { mode: 'plan' }]) {
        const { agent, cards } = fixture(options);
        assert.equal((await permit(agent, shell, 'npm run docs', 'allow')).ok, false);
        assert.deepEqual(cards, []);
    }
});

test('danger, sensitive input and forced prompts cannot be approved by direct mode', async () => {
    for (const [tool, command, hook] of [
        [shell, blocked],
        [{ ...shell, sensitive: () => 'protected input' }, 'npm run docs'],
        [ps, 'npm run report', 'ask'],
    ]) {
        const { agent, cards } = fixture({ allow: [tool.name] });
        agent.sessionRules.push(tool.name);
        assert.equal((await permit(agent, tool, command, hook)).ok, false);
        assert.equal(cards.length, 1);
        if (hook !== 'ask') assert.ok(cards[0].danger);
        assert.notEqual(cards[0].canDirect?.(), true);
        assert.equal(cards[0].alreadyAllowed(), false);
    }
});

test('direct requires the interactive desktop context and a local host', async () => {
    for (const options of [
        { desktopCommands: undefined }, { desktopCommands: false },
        { interactive: undefined }, { interactive: false },
        { host: { kind: 'ssh', path: path.posix } },
    ]) {
        const { agent, cards } = fixture(options);
        assert.equal((await permit(agent)).ok, false);
        assert.equal(cards.length, options.interactive === false ? 0 : 1);
        assert.notEqual(cards[0]?.canDirect?.(), true);
    }
});

test('other tools, aliases and empty commands do not inherit direct shell permission', async () => {
    for (const [tool, command] of [
        [{ ...shell, name: 'Write', shell: false }],
        [{ ...shell, name: 'OtherShell' }],
        [{ ...shell, shell: false }],
        [{ ...shell, ruleAlias: () => 'Example' }],
        [shell, '  '],
    ]) {
        const { agent, cards } = fixture();
        assert.equal((await permit(agent, tool, command)).ok, false);
        assert.equal(cards.length, 1);
        assert.notEqual(cards[0].canDirect?.(), true);
    }
});

function desktop() {
    const saved = [], events = [];
    const manager = Object.assign(Object.create(Manager.prototype), {
        live: new Map(), hooks: { emit: e => events.push(e), notify() {} },
        emitState() {}, save: l => saved.push([l.id, l.agent.mode]),
    });
    function session(id, mode) {
        const live = { id, interactive: true, host: { kind: 'local', path }, permissions: new Map() };
        const ui = new DesktopUI(live, manager);
        live.agent = fixture({ mode, ui, host: live.host }).agent;
        live.agent.messages.push({ role: 'user', content: [] });
        manager.live.set(id, live);
        function request(...args) {
            const count = live.permissions.size;
            const result = permit(live.agent, ...args);
            assert.equal(live.permissions.size, count + 1);
            const [pid, entry] = [...live.permissions].at(-1);
            return { pid, result, ...entry };
        }
        const answer = (card, value) => manager.answerPermission(id, card.pid, value);
        return { live, request, answer };
    }
    return { session, saved, events };
}

for (const mode of ['ask', 'edits']) {
    test(mode + ' switches only the chosen session and resolves only eligible cards', async () => {
        const { session, saved, events } = desktop();
        const a = session('a', mode), b = session('b', mode);
        const other = b.request();
        const first = a.request(), forced = a.request(shell, 'npm run check', 'ask');
        const danger = a.request(shell, blocked), second = a.request(ps, 'npm run report');
        assert.equal(first.req.canDirect(), true);
        assert.equal(first.view.canDirect, true);
        assert.notEqual(forced.view.canDirect, true);
        assert.notEqual(danger.view.canDirect, true);

        a.answer(danger, 'direct');
        a.answer(forced, 'direct');
        a.answer(other, 'direct');
        assert.equal(a.live.agent.mode, mode);
        assert.equal(a.live.permissions.size, 4);
        a.answer(first, 'direct');
        assert.equal(a.live.agent.mode, 'direct');
        assert.deepEqual([...a.live.permissions.keys()], [forced.pid, danger.pid]);
        assert.deepEqual([...b.live.permissions.keys()], [other.pid]);
        assert.equal(b.live.agent.mode, mode);
        for (const card of [first, second]) assert.deepEqual(await card.result, { ok: true, by: 'user' });
        assert.deepEqual(await permit(a.live.agent), direct);
        assert.deepEqual(a.live.agent.sessionRules, []);
        assert.deepEqual(saved, [['a', 'direct']]);
        assert.deepEqual(events.filter(e => e.type === 'permission-done').map(e => [e.sid, e.pid]),
            [['a', first.pid], ['a', second.pid]]);
        for (const card of [forced, danger]) a.answer(card, 'no');
        b.answer(other, 'no');
        for (const card of [forced, danger, other]) assert.equal((await card.result).ok, false);
    });
}

test('stale cards cannot change mode after cancellation or a change in session eligibility', async () => {
    const { session, saved } = desktop();
    const a = session('a', 'ask');
    const controller = new AbortController();
    const cancelled = a.request(shell, 'npm run docs', undefined, controller.signal);
    controller.abort();
    assert.equal((await cancelled.result).ok, false);
    assert.equal(cancelled.req.canDirect(), false);
    const pending = a.request();
    a.answer(cancelled, 'direct');
    a.live.interactive = false;
    a.answer(pending, 'direct');
    a.live.interactive = true;
    a.live.host.kind = 'ssh';
    a.answer(pending, 'direct');
    a.live.host.kind = 'local';
    assert.equal(a.live.agent.mode, 'ask');
    a.live.agent.mode = 'plan';
    a.answer(pending, 'direct');
    assert.equal(a.live.agent.mode, 'plan');
    assert.deepEqual([...a.live.permissions.keys()], [pending.pid]);
    assert.deepEqual(saved, []);
    a.answer(pending, 'no');
    assert.equal((await pending.result).ok, false);
});
