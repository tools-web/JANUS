import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'janus-2510-'));
process.env.SOLO_HOME = path.join(scratch, 'home');
process.env.SOLO_NO_AUDIT = '1';
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const { AgentFlowMachine, classifyFlowTool, VERIFY_DEBT_THRESHOLD, EXPLORE_STALL_THRESHOLD } = await import('../src/execution-flow.js');
const { summaryMessageText } = await import('../src/context.js');
const { analyzeSessionTrajectory } = await import('../src/trajectory-doctor.js');
const { Agent } = await import('../src/agent.js');

const noopUi = new Proxy({}, { get: () => () => {} });

test('2.51.0 AgentFlowMachine tracks explicit 6-phase transitions, fires VERIFY_DEBT & EXPLORE_STALL guards, and renders shift handoff', () => {
    assert.equal(classifyFlowTool('Read', { file_path: 'a.js' }).phase, 'explore');
    assert.equal(classifyFlowTool('TodoWrite', {}).phase, 'plan');
    assert.equal(classifyFlowTool('Edit', { file_path: 'a.js' }).phase, 'execute');
    assert.equal(classifyFlowTool('Bash', { command: 'npm test' }).phase, 'verify');
    assert.equal(classifyFlowTool('Bash', { command: 'git status' }).phase, 'explore');
    assert.equal(classifyFlowTool('Task', { subagent_type: 'reviewer' }).isIndependentVerifier, true);

    // 1. Explore stall guard after EXPLORE_STALL_THRESHOLD consecutive reads
    const exploreFlow = new AgentFlowMachine();
    exploreFlow.beginTurn();
    let stallNudge = '';
    for (let i = 0; i < EXPLORE_STALL_THRESHOLD; i++) {
        const r = exploreFlow.observeTool({ toolName: 'Read', input: { file_path: `src/f${i}.js` }, domain: 'coding' });
        if (r.nudge) stallNudge = r.nudge;
    }
    assert.match(stallNudge, /EXPLORE_STALL/);
    assert.ok(exploreFlow.snapshot().alerts.some(a => a.code === 'EXPLORE_STALL'));

    // 2. Full lifecycle: explore -> plan -> execute (6 edits trigger VERIFY_DEBT) -> verify fail (recovery) -> verify pass + independent reviewer -> complete
    const flow = new AgentFlowMachine();
    flow.beginTurn();
    flow.observeTool({ toolName: 'RepoMap', input: {} });
    assert.equal(flow.phase, 'explore');
    flow.observeTool({ toolName: 'TodoWrite', input: {} });
    assert.equal(flow.phase, 'plan');

    let debtNudge = '';
    for (let i = 0; i < VERIFY_DEBT_THRESHOLD; i++) {
        const r = flow.observeTool({ toolName: 'Edit', input: { file_path: `src/m${i % 3}.js` }, domain: 'coding' });
        if (r.nudge) debtNudge = r.nudge;
    }
    assert.equal(flow.phase, 'execute');
    assert.equal(flow.verificationGate, 'unverified');
    assert.match(debtNudge, /VERIFY_DEBT/);
    assert.equal(flow.needsIndependentReview, true);

    // Failing check -> recovery phase & verificationGate='failed'
    flow.observeTool({ toolName: 'Bash', input: { command: 'npm test' }, isError: true });
    assert.equal(flow.phase, 'recovery');
    assert.equal(flow.verificationGate, 'failed');

    // Shift handoff text embeds cleanly into summaryMessageText
    const handoff = flow.buildShiftHandoffText();
    assert.match(handoff, /<execution-flow>/);
    assert.match(handoff, /verifyGate=failed/);
    const rendered = summaryMessageText({ summary: 'S', flowHandoff: handoff });
    assert.match(rendered, /<execution-flow>[\s\S]*Current Phase: recovery[\s\S]*<\/execution-flow>/);

    // Passing check + independent reviewer clears debt and satisfies review
    flow.observeTool({ toolName: 'Bash', input: { command: 'npm test' }, isError: false });
    assert.equal(flow.phase, 'verify');
    assert.equal(flow.verificationGate, 'passed');
    flow.observeTool({ toolName: 'Task', input: { subagent_type: 'verifier' }, isError: false });
    assert.equal(flow.independentReviewDone, true);
    assert.equal(flow.needsIndependentReview, false);
    flow.markComplete();
    assert.equal(flow.phase, 'complete');
    assert.equal(flow.snapshot().stageIndex, 4);
});

test('2.51.0 Agent.runTools integrates AgentFlowMachine backpressure and trajectory-doctor reports flow prescriptions', async () => {
    const cwd = fs.mkdtempSync(path.join(scratch, 'flow-agent-'));
    const editTool = {
        name: 'Edit',
        schema: { type: 'object', properties: { file_path: { type: 'string' }, old_string: { type: 'string' }, new_string: { type: 'string' } }, required: ['file_path', 'old_string', 'new_string'] },
        run: async ({ file_path }) => ({ content: `Edited ${file_path}`, isError: false }),
    };
    const agent = new Agent({
        provider: { r: { name: 'mock', type: 'openai', model: 'deepseek-chat', baseURL: 'https://api.deepseek.com/v1', contextWindow: 128_000 } },
        tools: [editTool],
        system: 'SYS',
        cwd,
        ui: noopUi,
        mode: 'yolo',
    });

    const ac = new AbortController();
    let sixthOutput = '';
    for (let i = 0; i < VERIFY_DEBT_THRESHOLD; i++) {
        const res = await agent.runTools([{ id: `e${i}`, name: 'Edit', input: { file_path: `src/mod${i}.js`, old_string: 'a', new_string: 'b' } }], ac.signal);
        if (i === VERIFY_DEBT_THRESHOLD - 1) sixthOutput = String(res[0].content);
    }
    assert.match(sixthOutput, /\[Flow Guard · VERIFY_DEBT\]/);
    const flowSnap = agent.flowReport();
    assert.equal(flowSnap.phase, 'execute');
    assert.equal(flowSnap.verificationGate, 'unverified');
    assert.equal(flowSnap.modifiedFileCount, VERIFY_DEBT_THRESHOLD);

    const doc = analyzeSessionTrajectory({ id: 's1', messages: [], flow: flowSnap });
    assert.ok(doc.prescriptions.some(p => p.code === 'FLOW_VERIFY_DEBT'));
    assert.ok(doc.prescriptions.some(p => p.code === 'FLOW_INDEPENDENT_REVIEW'));
    assert.equal(doc.flow?.phase, 'execute');
});

test('2.51.0 FlowStepper component renders 5 stages, verification gate & alerts, and Studio UI v3 assets are wired cleanly', async (t) => {
    class MiniEl {
        constructor(tag) {
            this.tagName = String(tag).toUpperCase();
            this.attributes = new Map();
            this.children = [];
            this.listeners = new Map();
            this.className = '';
            this.textContent = '';
            this.hidden = false;
            this.title = '';
            this.classList = {
                set: new Set(),
                toggle: (cls, force) => {
                    const has = this.classList.set.has(cls);
                    const next = force === undefined ? !has : Boolean(force);
                    if (next) this.classList.set.add(cls);
                    else this.classList.set.delete(cls);
                },
                contains: cls => this.classList.set.has(cls),
            };
        }
        setAttribute(k, v) { this.attributes.set(k, String(v)); if (k === 'class') this.className = String(v); }
        getAttribute(k) { return this.attributes.get(k) ?? null; }
        addEventListener(type, fn) { (this.listeners.get(type) ?? this.listeners.set(type, []).get(type)).push(fn); }
        append(...nodes) {
            for (const n of nodes) {
                if (n == null || n === false) continue;
                this.children.push(n instanceof MiniEl ? n : Object.assign(new MiniEl('#text'), { textContent: String(n) }));
            }
        }
        appendChild(n) { this.append(n); return n; }
        replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
        text() { return this.textContent + this.children.map(c => c.text()).join(' '); }
        findAll(pred) {
            const out = [];
            const walk = n => { if (pred(n)) out.push(n); for (const c of n.children) walk(c); };
            walk(this);
            return out;
        }
    }
    const prevDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
    const prevNode = Object.getOwnPropertyDescriptor(globalThis, 'Node');
    t.after(() => {
        if (prevDoc) Object.defineProperty(globalThis, 'document', prevDoc); else delete globalThis.document;
        if (prevNode) Object.defineProperty(globalThis, 'Node', prevNode); else delete globalThis.Node;
    });
    globalThis.Node = MiniEl;
    globalThis.document = {
        createElement: tag => new MiniEl(tag),
        createElementNS: (_, tag) => new MiniEl(tag),
        createTextNode: s => Object.assign(new MiniEl('#text'), { textContent: String(s) }),
    };

    const { createFlowStepper, FLOW_STAGES } = await import('../desktop/renderer/src/flow-stepper.js');
    assert.equal(FLOW_STAGES.length, 5);
    let inspected = 0;
    const stepper = createFlowStepper({ onInspect: () => inspected++ });
    assert.equal(stepper.el.hidden, true);

    stepper.update({ phase: 'execute', stageIndex: 2, visited: ['intake', 'explore', 'plan', 'execute'], totalSteps: 7, verificationGate: 'unverified', modifiedFileCount: 3, alerts: [{ code: 'VERIFY_DEBT', message: 'debt' }] }, { running: true });
    assert.equal(stepper.el.hidden, false);
    assert.equal(stepper.el.classList.contains('is-running'), true);
    const nodes = stepper.el.findAll(n => n.getAttribute('data-stage'));
    assert.equal(nodes.length, 5);
    assert.equal(nodes[2].getAttribute('data-state'), 'active');
    assert.match(stepper.el.text(), /待验收/);
    assert.match(stepper.el.text(), /3 文件/);
    assert.match(stepper.el.text(), /待跑检/);

    // Verify Studio UI v3 CSS & renderer/main wiring
    const css = fs.readFileSync(path.join(ROOT, 'desktop/renderer/janus-studio-ui.css'), 'utf8');
    assert.match(css, /\.janus-flow-stepper\s*\{/);
    assert.match(css, /\.activity\s*\{/);
    assert.match(css, /\.dock\.is-agent-running/);
    assert.match(css, /@keyframes janus-shimmer/);

    const rendererMain = fs.readFileSync(path.join(ROOT, 'desktop/renderer/src/main.js'), 'utf8');
    assert.match(rendererMain, /createFlowStepper/);
    assert.match(rendererMain, /is-agent-running/);
});
