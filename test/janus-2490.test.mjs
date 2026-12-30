import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const { coerceInputToSchema, validateInput } = await import('../src/validate.js');
const { Agent } = await import('../src/agent.js');
const { AgentTeam } = await import('../src/agent-team.js');
const { formatTeamCompactionBlock, summaryMessageText } = await import('../src/context.js');
const { normalizeWslFramePath, parseStackFrames } = await import('../src/fault-localize.js');
const { extractOutline } = await import('../src/tools/repomap.js');

test('v2.49.0 coerceInputToSchema safely heals stringified ints/booleans/JSON arrays/objects & enum casing without losing invalid errors', async () => {
    const schema = {
        type: 'object',
        properties: {
            offset: { type: 'integer' },
            ratio: { type: 'number' },
            replace_all: { type: 'boolean' },
            blocked_by: { type: 'array', items: { type: 'string' } },
            ports: { type: 'array', items: { type: 'integer' } },
            meta: { type: 'object' },
            priority: { type: 'string', enum: ['high', 'normal', 'low'] },
        },
        required: ['offset'],
    };
    const input = {
        offset: '42',
        ratio: '0.75',
        replace_all: 'true',
        blocked_by: '["T1", "T2"]',
        ports: ['80', '443'],
        meta: '{"env":"prod"}',
        priority: 'HIGH',
    };
    const fixes = coerceInputToSchema(schema, input);
    assert.ok(fixes.length >= 6);
    assert.equal(input.offset, 42);
    assert.equal(input.ratio, 0.75);
    assert.equal(input.replace_all, true);
    assert.deepEqual(input.blocked_by, ['T1', 'T2']);
    assert.deepEqual(input.ports, [80, 443]);
    assert.deepEqual(input.meta, { env: 'prod' });
    assert.equal(input.priority, 'high');
    assert.deepEqual(validateInput(schema, input), []);

    // Garbage non-numeric string must NOT be silently coerced into NaN or 0
    const bad = { offset: 'forty-two', replace_all: 'maybe', blocked_by: 'not-json' };
    coerceInputToSchema(schema, bad);
    const errs = validateInput(schema, bad);
    assert.equal(errs.length, 3);

    // End-to-end inside Agent.runTools: stringified int/bool executes on first shot with zero retry
    let seen = null;
    const readTool = {
        name: 'Read',
        readOnly: true,
        schema: {
            type: 'object',
            properties: { file_path: { type: 'string' }, offset: { type: 'integer' }, limit: { type: 'integer' } },
            required: ['file_path'],
        },
        async run(inp) {
            seen = { ...inp };
            return { content: 'ok' };
        },
    };
    const agent = new Agent({
        provider: { r: { name: 'deepseek', model: 'deepseek-v4-pro', family: 'deepseek', contextWindow: 128_000, maxTokens: 8192, baseURL: 'https://api.deepseek.com' } },
        tools: [readTool],
        system: 'sys',
        cwd: ROOT,
        mode: 'auto',
        ui: { toolStart() {}, toolEnd() {}, warn() {}, info() {}, status() {} },
    });
    const [res] = await agent.runTools([
        { id: 'c1', name: 'Read', input: { file_path: 'src/a.js', offset: '10', limit: '25' } },
    ], new AbortController().signal);
    assert.equal(res.is_error, undefined);
    assert.deepEqual(seen, { file_path: 'src/a.js', offset: 10, limit: 25 });
    assert.match(res.content, /coerced offset: string → integer/);
});

test('v2.49.0 formatTeamCompactionBlock & summaryMessageText preserve active AgentTeam DAG and Ralph state across compaction', () => {
    const team = new AgentTeam('test-2490', { persist: false });
    team.createTeam({ name: 'Refactor Squad', preset: 'fullstack-dev', goal: 'Migrate auth to JWT v2', autoAdvance: true });
    team.addTask({ id: 'T1', title: 'Update token signer', role: 'builder-a', targetFiles: ['src/auth.js'] });
    team.addTask({ id: 'T2', title: 'Run auth regression suite', role: 'tester', blockedBy: ['T1'] });
    team.initRalph({ goal: 'All auth tests pass', checkCommand: 'npm test', maxRounds: 6 });
    team.advanceRalph({ summary: 'Fixed expiry parse', passed: false, checkOutput: '1 fail', deadEnd: 'jwt.decode without secret', progress: 'signer updated' });

    const snap = team.snapshot();
    const block = formatTeamCompactionBlock(snap);
    assert.match(block, /<team-ledger>/);
    assert.match(block, /Refactor Squad/);
    assert.match(block, /\[T1 v1 READY\]/);
    assert.match(block, /blockedBy=\[T1\]/);
    assert.match(block, /Active Ralph Loop: round 1\/6/);
    assert.match(block, /jwt\.decode without secret/);

    const text = summaryMessageText({ summary: 'Earlier work.', teamDigest: snap });
    assert.match(text, /<team-ledger>/);
    assert.match(text, /Migrate auth to JWT v2/);
});

test('v2.49.0 fault-localize strips ANSI codes, parses Java/Kotlin frames (filtering JDK/Spring noise) & converts WSL /mnt paths', () => {
    const coloredJava = [
        '\x1b[31mjava.lang.IllegalStateException: Order locked\x1b[0m',
        '\tat com.acme.shop.OrderService.checkout(OrderService.java:142)',
        '\tat org.springframework.web.servlet.FrameworkServlet.service(FrameworkServlet.java:897)',
        '\tat java.base/java.lang.Thread.run(Thread.java:1583)',
        '\tat com.acme.shop.CheckoutControllerKt.submit(CheckoutController.kt:55)',
    ].join('\n');
    const frames = parseStackFrames(coloredJava);
    assert.equal(frames.length, 2);
    assert.equal(frames[0].rawFile, 'OrderService.java');
    assert.equal(frames[0].line, 142);
    assert.equal(frames[0].symbol, 'com.acme.shop.OrderService.checkout');
    assert.equal(frames[1].rawFile, 'CheckoutController.kt');
    assert.equal(frames[1].line, 55);

    assert.equal(normalizeWslFramePath('/mnt/c/Users/demo/app.py', true), 'C:\\Users\\demo\\app.py');
    assert.equal(normalizeWslFramePath('/mnt/d/work/main.go', true), 'D:\\work\\main.go');
    assert.equal(normalizeWslFramePath('/mnt/c/Users/demo/app.py', false), '/mnt/c/Users/demo/app.py');
});

test('v2.49.0 RepoMap extractOutline supports Vue/Svelte SFC scripts, top-level JS/TS arrow functions & Python decorators', () => {
    const vue = [
        '<template><div>Hello</div></template>',
        '<script setup lang="ts">',
        'const computeTotal = (items: number[]) => items.reduce((a, b) => a + b, 0);',
        'export function submitOrder(id: string) {',
        '  return id;',
        '}',
        '</script>',
    ].join('\n');
    const vueSyms = extractOutline(vue, '.vue');
    assert.ok(vueSyms.some(s => s.line === 3 && s.signature.includes('computeTotal')));
    assert.ok(vueSyms.some(s => s.line === 4 && s.signature.includes('submitOrder')));

    const py = [
        '@app.route("/api/login", methods=["POST"])',
        'def login_handler(req):',
        '    return 200',
        '',
        '@dataclass',
        'class UserRecord:',
        '    id: int',
    ].join('\n');
    const pySyms = extractOutline(py, '.py');
    assert.ok(pySyms.some(s => s.line === 2 && s.signature.includes('@app.route("/api/login"') && s.signature.includes('def login_handler')));
    assert.ok(pySyms.some(s => s.line === 6 && s.signature.includes('@dataclass class UserRecord')));
});
