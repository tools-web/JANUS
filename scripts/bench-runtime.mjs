// Offline CPU benchmark. No model calls, user profiles or host tools.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { registerHooks } from 'node:module';
import { execFileSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';

// Optional, explicit comparison with a trusted commit. Keep the benchmark
// driver, fixtures and installed dependencies identical. No checkout or writes.
function selectRevision(hash) {
    if (!hash) return 'working-tree';
    if (!/^[a-f0-9]{7,40}$/i.test(hash)) throw Error('Pass a trusted local commit hash to --from.');
    const root = fileURLToPath(new URL('../', import.meta.url));
    const git = (...args) => execFileSync('git', args, {
        cwd: root, encoding: 'utf8', timeout: 10000, maxBuffer: 4_000_000, windowsHide: true,
    });
    const id = git('rev-parse', '--verify', hash + '^{commit}').trim();
    const diff = git('diff', '--no-renames', '--name-only', id, '--', 'src', 'desktop/renderer/src');
    const changed = new Set(diff.split('\n').filter(f => f.endsWith('.js')));
    registerHooks({ load(url, context, next) {
        if (url.startsWith('file:')) {
            const file = relative(root, fileURLToPath(url)).replaceAll('\\', '/');
            if (changed.has(file)) return { format: 'module', source: git('show', id + ':' + file), shortCircuit: true };
        }
        return next(url, context);
    } });
    return id;
}

const revision = selectRevision(process.argv[2] === '--from' ? process.argv[3] ?? '-' : '');
const home = mkdtempSync(join(tmpdir(), 'janus-bench-'));
process.env.SOLO_HOME = home;
process.env.SOLO_NO_AUDIT = '1';

function timings(fn, repeat) {
    for (let i = 0; i < 8; i++) fn();
    const samples = [];
    for (let i = 0; i < 31; i++) {
        const start = performance.now();
        for (let j = 0; j < repeat; j++) fn();
        samples.push((performance.now() - start) / repeat);
    }
    samples.sort((a, b) => a - b);
    return { p50: +samples[15].toFixed(4), p95: +samples[29].toFixed(4) };
}

function fixture(messageCount, toolCount) {
    const tools = Array.from({ length: toolCount }, (_, i) => ({
        name: 'mcp__workspace__item_' + i, description: 'Read a project note ' + i,
        schema: { type: 'object', properties: Object.fromEntries(Array.from({ length: 8 }, (_, j) =>
            ['field' + j, { type: 'string', description: 'Document filter, optional.' }])) },
    }));
    const messages = Array.from({ length: messageCount }, (_, i) => i % 2 === 0
        ? { role: 'assistant', content: [{ type: 'tool_use', id: 'call' + i,
            name: tools[i % toolCount].name, input: { path: 'notes/' + i + '.md' } }] }
        : { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call' + (i - 1),
            content: 'Result ' + i + ' 项目记录 '.repeat(35) }] });
    return { systemBase: 'You are a project assistant.', tools, messages };
}

function homeTimings(start, inbox) {
    const history = Array.from({ length: 20000 }, (_, i) => ({
        id: String(i), updated: i * 7919 % 20000, cwd: 'D:/Projects/' + i % 6,
        archivedAt: i % 19 === 0 ? i : 0, running: i % 8 === 0, waiting: i % 31 === 0,
    }));
    const recent = start.recentSessions ?? ((...args) => start.sessionSummary(...args).rows.slice(0, 4));
    const filters = ['all', 'project', 'active'].map(filter => {
        const run = () => recent(history, 'D:/Projects/2', filter);
        assert.equal(run().length, 4);
        return { filter, rows: history.length, ...timings(run, 3) };
    });
    const extras = { now: 50000 };
    const expected = inbox.inboxResults(inbox.inboxEntries(history, extras)).counts;
    for (const scope of ['home', 'rail', 'all']) {
        const run = inbox.inboxSnapshot
            ? () => inbox.inboxSnapshot(history, extras, scope)
            : () => inbox.inboxResults(inbox.inboxEntries(history, extras));
        assert.deepEqual(run().counts, expected);
        filters.push({ filter: 'inbox-' + scope, rows: history.length, ...timings(run, 1) });
    }
    return filters;
}

function teamTimings(AgentTeam) {
    const tasks = Array.from({ length: 512 }, (_, i) => ({
        id: 'T' + i, title: 'Check component ' + i, files: ['ui/' + (i % 236) + '.js'],
        blockedBy: i % 4 ? ['T' + (i - 1)] : [],
    }));
    const team = new AgentTeam('bench', { persist: false });
    let events = 0;
    const stop = team.subscribe(() => events++);
    const create = () => team.createTeam({ tasks: tasks.slice(0, 48) });
    const build = timings(create, 1);
    events = 0;
    create();
    stop();
    const board = team.createTeam({ tasks });
    assert.equal(board.stats.ready, 128);
    assert.equal(board.dag.criticalPathDepth, 4);
    assert.equal(team.buildWaveDispatchPrompt().safeBatchIds.length, 59);
    return { build48: build, eventsPerBuild: events, tasks: tasks.length,
        snapshot: timings(() => team.snapshot(), 1), ready: timings(() => team.getReadyTasks(), 1),
        dispatch: timings(() => team.buildWaveDispatchPrompt(), 1),
        boardPrompt: timings(() => team.renderBoardPrompt(), 1) };
}

function trajectoryTimings(TrajectoryStore) {
    const store = new TrajectoryStore('bench');
    store.append({ type: 'test' });
    const lines = Array.from({ length: 8192 }, (_, i) => JSON.stringify({ seq: i + 1, type: 'tool.end',
        actor: 'worker-' + i % 5, status: i % 10 ? 'ok' : 'error', summary: 'Read component ' + i + ' · 数据行'.repeat(8) }));
    writeFileSync(store.filePath, lines.join('\n'), 'utf8');
    const open = () => new TrajectoryStore('bench');
    const recent = open();
    assert.equal(recent.events.length, 1200);
    assert.equal(recent.events[0].seq, 6993);
    assert.equal(recent.query({ status: 'error' }).total, 120);
    return { events: lines.length, open: timings(open, 1),
        query: timings(() => recent.query({ limit: 160 }), 8),
        errors: timings(() => recent.query({ status: 'error', limit: 160 }), 8) };
}

async function general() {
    const { TrajectoryStore } = await import('../src/deepseek-harness.js');
    const { Agent } = await import('../src/agent.js');
    const { AgentTeam } = await import('../src/agent-team.js');
    const start = await import('../desktop/renderer/src/start-model.js');
    const results = [];
    for (const [messages, tools, repeat] of [[32, 12, 40], [1024, 64, 3], [8192, 192, 1]]) {
        const data = fixture(messages, tools);
        const agent = new Agent({ provider: { r: { contextWindow: 128000, model: 'offline' } },
            tools: data.tools, system: data.systemBase, cwd: home, persistMemory: false, mode: 'plan' });
        agent.messages = data.messages;
        for (let i = 0; i < 120; i++) {
            const span = agent.spanTree.startSpan({ name: 'Read', now: i });
            agent.spanTree.finishSpan(span.id, { now: i * 2 });
        }
        const cache = agent.cacheTracker;
        const pending = cache.beforeRequest(data);
        cache.afterResponse({ cacheRead: 5000 }, pending);
        assert.deepEqual(cache.beforeRequest(data).changed, []);
        assert.equal(agent.agentOpsSnapshot().toolSurface.unusedMcpCount, tools / 2);
        const preflight = timings(() => cache.beforeRequest(data), repeat);
        const snapshot = timings(() => agent.agentOpsSnapshot(), repeat * 8);
        results.push({ messages, tools, preflight, snapshot });
    }
    // Allow the same benchmark to run on the previous version.
    const inbox = await import('../desktop/renderer/src/inbox-model.js');
    console.log(JSON.stringify({ revision, node: process.version, unit: 'ms/op', samples: 31, results,
        home: homeTimings(start, inbox), team: teamTimings(AgentTeam), trajectory: trajectoryTimings(TrajectoryStore) }, null, 2));
}

// Include the same status refresh used by the desktop. Check the disk copy after every batch.
async function durable() {
    const { AgentTeam } = await import('../src/agent-team.js');
    const tasks = Array.from({ length: 512 }, (_, i) => ({
        id: 'D' + i, title: 'Document component ' + i, files: ['docs/' + i + '.md'],
        blockedBy: i < 32 ? [] : ['D' + (i - 32)],
    }));
    const samples = [], reloads = [];
    for (let round = -2; round < 11; round++) {
        const team = new AgentTeam('disk', { home, preload: false });
        team.createTeam({ tasks });
        let events = 0;
        team.subscribe(() => { team.summary(); events++; }, { withSnapshot: false });
        const start = performance.now();
        for (let i = 0; i < 32; i += 4) {
            const leases = tasks.slice(i, i + 4).map(t =>
                team.beginAssignment(team.getTask(t.id), 1, 'builder-a', false));
            for (const lease of leases)
                team.finishAssignment(lease, { status: 'done', result: 'Documented ' + lease.task.id });
        }
        const end = performance.now();
        const loaded = AgentTeam.load('disk', { home });
        const read = performance.now() - end;
        assert.equal(events, 64);
        assert.deepEqual(loaded.snapshot(), team.snapshot());
        assert.equal(loaded.summary().completed, 32);
        assert.deepEqual(loaded.getReadyTasks().map(t => t.id), tasks.slice(32, 64).map(t => t.id));
        if (round >= 0) {
            samples.push(+(end - start).toFixed(3));
            reloads.push(+read.toFixed(3));
        }
    }
    const median = values => values.toSorted((a, b) => a - b)[5];
    console.log(JSON.stringify({ revision, node: process.version, unit: 'ms', tasks: 512, events: 64,
        p50: median(samples), loadP50: median(reloads), samples, reloads }));
}

async function graph() {
    const { checkGraph } = await import('../src/workflow.js');
    const { flowProblems } = await import('../desktop/renderer/src/flow.js');
    const measure = size => {
        const steps = Array.from({ length: size }, (_, i) => ({ id: 'T' + i, kind: 'agent', title: 'Step ' + i,
            next: i === size - 1 ? 'end' : 'T' + (i + 1) }));
        const validate = () => { assert.deepEqual(flowProblems(steps), []); assert.deepEqual(checkGraph({ steps }), []); };
        return { size, ...timings(validate, size < 100 ? 100 : 1) };
    };
    console.log(JSON.stringify({ revision, node: process.version, unit: 'ms', validations: [measure(32), measure(1024)] }));
}

async function payload() {
    const { wellFormedJSON } = await import('../src/providers/common.js');
    const input = fixture(800, 64);
    const measure = () => timings(() => wellFormedJSON(input), 3);
    const clean = JSON.stringify(input);
    assert.equal(wellFormedJSON(input), clean);
    const normal = measure();
    input.messages.at(-1).content[0].content += '\ud800';
    assert.equal(JSON.parse(wellFormedJSON(input)).messages.at(-1).content[0].content.at(-1), '�');
    console.log(JSON.stringify({ revision, node: process.version, unit: 'ms', bytes: Buffer.byteLength(clean), normal, truncated: measure() }));
}

try {
    if (process.argv.includes('--payload')) await payload();
    else if (process.argv.includes('--team')) {
        const { AgentTeam } = await import('../src/agent-team.js');
        console.log(JSON.stringify({ revision, node: process.version, unit: 'ms', ...teamTimings(AgentTeam) }));
    } else if (process.argv.includes('--graph')) await graph();
    else if (process.argv.includes('--durable')) await durable();
    else if (process.argv.includes('--handoff')) {
        const { measureHandoff } = await import('./bench-handoff.mjs');
        console.log(JSON.stringify({ revision, node: process.version, ...await measureHandoff(home, timings) }, null, 2));
    } else await general();
} finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 3 });
}
