// Same synthetic project on both revisions. Stop immediately if any assignment is skipped.
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { Agent } from '../src/agent.js';
import { makeView } from '../desktop/renderer/src/state.js';
import * as index from '../desktop/renderer/src/task-index.js';
import { makeAgentTeamTool } from '../src/tools/agent-team.js';

function toolBytes({ name, description, schema }) {
    return Buffer.byteLength(JSON.stringify({ name, description, schema }));
}

const ids = Array.from({ length: 32 }, (_, i) => 'view-' + i);
const inputs = Array.from({ length: 64 }, (_, i) => 'api-' + i);
const tasks = [
    ...inputs.map(id => ({ id, title: 'Prepare ' + id })),
    ...ids.map((id, i) => ({ id, title: 'Implement ' + id, blockedBy: [inputs[i], inputs[i + 32]], files: [id + '.js'] })),
    { id: 'many', title: 'Read all API constraints', blockedBy: inputs },
    ...Array.from({ length: 415 }, (_, i) => ({ id: 'next-' + i, title: 'Documentation', blockedBy: [ids[i % ids.length]] })),
];

function setup(home) {
    let calls = 0, workerTool;
    const options = { cwd: home, system: 'Fixture', tools: [makeAgentTeamTool(() => parent.team)], persistMemory: false, workDomain: () => 'coding',
        ui: new Proxy({}, { get: () => () => {} }), provider: { r: { name: 'fixture', model: 'fixture', contextWindow: 128000 } } };
    const parent = new Agent({ ...options, maxParallelAgents: 4, makeSubagent() {
        const child = new Agent({ ...options, isSubagent: true });
        child.loop = async () => {
            const prompt = child.messages[0].content[0].text;
            const i = Number(/Implement view-(\d+)/.exec(prompt)?.[1]);
            for (const id of [inputs[i], inputs[i + 32]]) assert.ok(prompt.includes(id + '.json'));
            child.messages.push({ role: 'assistant', content: [{ type: 'text', text: 'Read both interfaces' }] });
            workerTool = child.tools[0];
            calls++;
            return 'done';
        };
        return child;
    } });
    const team = parent.team;
    team.createTeam({ tasks });
    for (const id of inputs) Object.assign(team.getTask(id), { status: 'completed',
        deliverables: [id + '.json'], resultSummary: id + ' ' + '接口说明 '.repeat(96) });
    assert.equal(team.snapshot().stats.ready, 33);
    return { parent, team, count: () => calls, worker: () => workerTool };
}

// One session, 100 Task cards with twelve child tools each. Include the initial index build.
function historyLookup(timings) {
    const items = Array.from({ length: 10000 }, (_, id) => {
        const pos = id % 100;
        if (!pos) return { id: 'p' + id, kind: 'tool', name: 'Task' };
        if (pos <= 12) return { id, kind: 'tool', name: 'Read', parentId: 'p' + (id - pos) };
        return { id, kind: 'assistant' };
    });
    const open = () => {
        const view = makeView('fixture', {}, items);
        const children = view.childrenByParent ?? index.indexChildrenByParent(items);
        assert.equal(children.size, 100);
        return view;
    };
    const view = open();
    const refresh = () => {
        const cards = view.taskItems ? [...view.taskItems.values()] : items.filter(t => t.kind === 'tool' && t.name === 'Task');
        const children = view.childrenByParent ?? index.indexChildrenByParent(items);
        assert.equal(cards.length, 100);
        assert.equal(cards.reduce((n, card) => n + children.get(card.id).size, 0), 1200);
    };
    return { unit: 'ms / index lookup without DOM', open: timings(open, 2), refresh: timings(refresh, 20) };
}

// Same bounds as the desktop: 96 archives, with the latest 24 still live.
function memberTimings(home, timings) {
    const { parent } = setup(home);
    for (let i = 0; i < 96; i++) {
        const id = 'member-' + i;
        const chatLog = Array.from({ length: 60 }, (_, n) => ({ kind: 'assistant', text: 'Result ' + i + '.' + n }));
        const row = { id, status: 'done', userTurns: 1, chatLog, started: i };
        parent.subArtifacts.set(id, row);
        if (i >= 72) parent.subagents.set(id, { ...row, userTurns: 2, pendingSync: true,
            status: i >= 92 ? 'running' : 'awaiting_user', chatLog: Array(4).fill(chatLog).flat() });
    }
    const expected = { total: 96, running: 4, awaitingUser: 20, pendingSync: 24, totalUserTurns: 120 };
    assert.deepEqual(parent.subagentsSummary(), expected);
    const summary = timings(() => parent.subagentsSummary(), 100);
    const roster = timings(() => parent.listSubagents(), 20);
    const list = parent.listSubagents();
    assert.equal(list.length, 96);
    assert.equal(list[0].messageCount, 240);
    assert.equal(list.at(-1).lastPreview, 'Result 0.59');
    return { summary, roster };
}

function sharedNotes(home, timings) {
    const { parent } = setup(home);
    const note = i => ({ id: 'note-' + i, kind: 'fact', text: 'Component ' + i, status: 'open' });
    const items = Array.from({ length: 48 }, (_, i) => note(i));
    parent.messages = [{ kind: 'summary', meta: { compact: { notes: { items } } } }];
    for (let i = 0; i < 16; i++) parent._subNotes.set('view-' + i, { added: [note(48 + i)], overrides: {} });
    for (let i = 0; i < 32; i++) {
        const id = 'step-' + i, ops = [{ action: 'update', id: items[i].id, status: 'confirmed' }];
        parent.messages.push({ role: 'assistant', content: [{ type: 'tool_use', name: 'Notes', id, input: { ops } }] },
            { role: 'user', content: [{ type: 'tool_result', tool_use_id: id }] });
    }
    return timings(() => {
        const notes = parent.notesState().items;
        assert.equal(notes.length, 64);
        assert.equal(notes.filter(n => n.status === 'confirmed').length, 32);
    }, 2);
}

function fanOut(home) {
    const { team } = setup(home);
    const downstream = Array.from({ length: 400 }, (_, i) => ({
        id: 'D' + i, blockedBy: ['root'], files: [`src/${i}/` + 'a'.repeat(140)],
        title: 'Presentation '.repeat(12), description: 'Check screen reader output. '.repeat(180),
    }));
    team.createTeam({ tasks: [{ id: 'root', title: 'Build root' }, ...downstream] });
    const lease = team.beginAssignment(team.getTask('root'), 1, 'builder-a');
    const notice = team.finishAssignment(lease, { status: 'done', result: 'approved interface' });
    assert.equal(team.snapshot().stats.ready, 400);
    const wave = team.buildWaveDispatchPrompt();
    return { ready: downstream.length, noticeChars: notice.length, firstWave: wave.dispatchIds.length, waveChars: wave.prompt.length };
}

export async function measureHandoff(home, timings) {
    const { team } = setup(home);
    const long = team.renderTaskAssignmentBrief('many');
    assert.match(long, /api-0.json/);
    const batchBriefs = timings(() => {
        for (const id of ids) assert.ok(team.renderTaskAssignmentBrief(id).includes(id + '.js'));
    }, 1);
    const samples = [];
    let captainBytes, workerBytes;
    for (let round = -3; round < 15; round++) {
        const batch = setup(home);
        const signal = AbortSignal.timeout(30000);
        const begin = performance.now();
        for (let i = 0; i < ids.length; i += 4) {
            const results = await Promise.all(ids.slice(i, i + 4).map(id => batch.parent.runSubagent(
                { prompt: 'Inspect both interfaces', description: 'Fixture', teamTaskId: id, expectedVersion: 1 },
                signal, { id: 'call-' + id, input: {} })));
            assert.ok(results.every(r => r.status === 'done'));
        }
        const elapsed = performance.now() - begin;
        assert.equal(batch.count(), ids.length);
        captainBytes = toolBytes(batch.parent.tools[0]);
        workerBytes = toolBytes(batch.worker());
        const after = batch.team.snapshot();
        assert.equal(after.stats.completed, 96);
        assert.equal(after.stats.ready, 416);
        assert.equal(after.stats.review + after.stats.failed, 0);
        if (round >= 0) samples.push(elapsed);
    }
    samples.sort((a, b) => a - b);
    return { unit: 'ms / 32 workers', workers: 32, concurrency: 4, samples: samples.length, errors: 0,
        history: historyLookup(timings), members: memberTimings(home, timings), notesMs: sharedNotes(home, timings), down400: fanOut(home), up64Chars: long.length, captainBytes, workerBytes, batchBriefs, dispatchToWriteback: { p50: +samples[7].toFixed(3), p95: +samples[14].toFixed(3) } };
}
