import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'janus-2500-'));
process.env.SOLO_HOME = path.join(scratch, 'home');
process.env.SOLO_NO_AUDIT = '1';
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const { applyAnchorEdit, applyEdit, lineHash } = await import('../src/tools/editmatch.js');
const { extractTextToolCalls, parseToolArgs, toolMarkerIndex, endsWithMarkerPrefix } = await import('../src/providers/toolparse.js');
const { DeadEndBuffer, buildDeadEndKey } = await import('../src/dead-end-memory.js');
const { PromptCacheTracker } = await import('../src/prompt-cache-guard.js');
const { classifyToolResultEpistemic, extractPinnedConstraints } = await import('../src/compaction-guard.js');
const { Agent } = await import('../src/agent.js');

const noopUi = new Proxy({}, { get: () => () => {} });

test('2.50.0 Hashline anchor auto-relocates bounded line drift uniquely, rejects ambiguous drift, and Edit combines Read-prefix + indent tolerance', () => {
    const originalLines = [
        'const header = true;',
        'function computeTotal(items) {',
        '  let sum = 0;',
        '  for (const item of items) {',
        '    sum += item.price;',
        '  }',
        '  return sum;',
        '}',
    ];
    // Suppose the LLM recorded anchors from originalLines (lines 2..7), then 3 lines were inserted at top
    const aStart = `2#${lineHash(originalLines[1])}`;
    const aEnd = `7#${lineHash(originalLines[6])}`;
    const driftedText = [
        '// license line 1',
        '// license line 2',
        '// license line 3',
        ...originalLines,
    ].join('\n') + '\n';

    const res = applyAnchorEdit(driftedText, aStart, aEnd, 'function computeTotal(items) {\n  return items.reduce((a, b) => a + b.price, 0);', 'calc.js');
    assert.equal(res.relocated?.delta, 3);
    assert.equal(res.relocated?.toStart, 5);
    assert.equal(res.relocated?.toEnd, 10);
    assert.match(res.how, /\+3 lines/);
    assert.match(res.result, /items\.reduce/);
    assert.match(res.result, /^\/\/ license line 1/);

    // Single-line non-trivial line drift relocates uniquely
    const singleAnchor = `5#${lineHash('    sum += item.price;')}`;
    const resSingle = applyAnchorEdit(driftedText, singleAnchor, undefined, '    sum += item.price * item.qty;', 'calc.js');
    assert.equal(resSingle.relocated?.delta, 3);
    assert.match(resSingle.result, /item\.price \* item\.qty/);

    // Ambiguous duplicate lines must STILL reject (zero silent mis-edit)
    const dupText = [
        '// inserted line',
        'const duplicateTargetValue = computeSomethingUnique();',
        'const middle = 1;',
        'const duplicateTargetValue = computeSomethingUnique();',
    ].join('\n') + '\n';
    const dupAnchor = `1#${lineHash('const duplicateTargetValue = computeSomethingUnique();')}`;
    assert.throws(
        () => applyAnchorEdit(dupText, dupAnchor, undefined, 'const replaced = 1;', 'dup.js'),
        /Hashline mismatch/,
    );

    // Trivial short line ("}") must NEVER be auto-relocated on single-line anchor
    const braceAnchor = `3#${lineHash('}')}`;
    assert.throws(
        () => applyAnchorEdit('function a() {\n  const x = 1;\n  const y = 2;\n}\n', braceAnchor, undefined, '};', 'brace.js'),
        /Hashline mismatch/,
    );

    // Classic Edit: Read prefix + indentation mismatch combined recovery
    const code = 'function demo() {\n    const alpha = 1;\n    return alpha + 1;\n}\n';
    const prefixedIndentedOld = ` 2#${lineHash('const alpha = 1;')}\t  const alpha = 1;\n 3#${lineHash('return alpha + 1;')}\t  return alpha + 1;`;
    const prefixedNew = '  const alpha = 2;\n  return alpha + 2;';
    const editRes = applyEdit(code, prefixedIndentedOld, prefixedNew, false, 'demo.js');
    assert.match(editRes.how, /stripping Read prefixes/);
    assert.match(editRes.result, /    const alpha = 2;\n    return alpha \+ 2;/);
});

test('2.50.0 toolparse handles DeepSeek DSML (fullwidth & ASCII), ASCII <|tool_call_begin|> with <|tool_sep|>, and single-quoted braces', () => {
    const tools = [
        { name: 'Read', schema: { type: 'object', properties: { file_path: { type: 'string' }, limit: { type: 'integer' } } } },
        { name: 'Grep', schema: { type: 'object', properties: { pattern: { type: 'string' }, path: { type: 'string' } } } },
        { name: 'Bash', schema: { type: 'object', properties: { command: { type: 'string' } } } },
    ];

    // 1. DeepSeek V3.2 fullwidth DSML (with string="true" preserving numeric string and string="false" coercing integer)
    const dsmlFw = '分析完成。\n<｜DSML｜function_calls>\n<｜DSML｜invoke name="Read">\n<｜DSML｜parameter name="file_path" string="true">0042</｜DSML｜parameter>\n<｜DSML｜parameter name="limit" string="false">50</｜DSML｜parameter>\n</｜DSML｜invoke>\n</｜DSML｜function_calls>';
    assert.ok(toolMarkerIndex(dsmlFw) > 0);
    assert.ok(endsWithMarkerPrefix('hello <｜DSML｜inv') > 0);
    const parsedFw = extractTextToolCalls(dsmlFw, tools);
    assert.deepEqual(parsedFw, [{ name: 'Read', input: { file_path: '0042', limit: 50 } }]);

    // 2. DeepSeek ASCII DSML variant
    const dsmlAscii = '<|DSML|function_calls><|DSML|invoke name="Bash"><|DSML|parameter name="command" string="true">npm test</|DSML|parameter></|DSML|invoke></|DSML|function_calls>';
    assert.equal(toolMarkerIndex(dsmlAscii), 0);
    assert.deepEqual(extractTextToolCalls(dsmlAscii, tools), [{ name: 'Bash', input: { command: 'npm test' } }]);

    // 3. Gateway ASCII <|tool_call_begin|> with <|tool_sep|> (previously dropped as empty by Kimi branch!)
    const asciiDs = '<|tool_call_begin|>function<|tool_sep|>Read\n```json\n{"file_path":"src/index.js","limit":20}\n```<|tool_call_end|>';
    assert.deepEqual(extractTextToolCalls(asciiDs, tools), [{ name: 'Read', input: { file_path: 'src/index.js', limit: 20 } }]);

    // 4. Python dict containing braces inside single-quoted string
    const pyWithBrace = parseToolArgs("{'pattern': 'foo}bar{baz', 'path': 'src'} // trailing comment");
    assert.deepEqual(pyWithBrace, { pattern: 'foo}bar{baz', path: 'src' });
});

test('2.50.0 DeadEndBuffer distinguishes Edit targets, normalizes Windows/PowerShell probes, and auto-clears local dead ends after code edits', async () => {
    // Different Edit old_string targets in same file must NOT collide
    const kEdit1 = buildDeadEndKey('Edit', { file_path: 'src/app.js', old_string: 'const a = 1;' });
    const kEdit2 = buildDeadEndKey('Edit', { file_path: 'src/app.js', old_string: 'const b = 2;' });
    assert.notEqual(kEdit1.key, kEdit2.key);

    // PowerShell Invoke-RestMethod / UUID / Windows Temp normalization
    const kPs1 = buildDeadEndKey('Bash', { command: 'Invoke-RestMethod -Method POST -Headers @{Authorization="Bearer x"} https://api.local/v1/run -Body "{}"' });
    assert.equal(kPs1.scope, 'POST:auth');
    const kWin1 = buildDeadEndKey('Bash', { command: 'node C:\\Users\\demo\\AppData\\Local\\Temp\\run-11111111-2222-3333-4444-555555555555.js' });
    const kWin2 = buildDeadEndKey('Bash', { command: 'node C:\\Users\\demo\\AppData\\Local\\Temp\\run-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.js' });
    assert.equal(kWin1.key, kWin2.key);

    // End-to-end Agent.runTools: failing `npm test` -> successful `Edit` -> re-running `npm test` must NOT fire false [Dead-End ×2]
    const cwd = fs.mkdtempSync(path.join(scratch, 'deadend-agent-'));
    const bashTool = {
        name: 'Bash',
        shell: true,
        schema: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] },
        run: async ({ command }) => {
            if (command.includes('curl')) return { content: 'HTTP/1.1 403 Forbidden', isError: false };
            return { content: 'AssertionError: expected 1 to equal 2\nExit code: 1', isError: true };
        },
    };
    const editTool = {
        name: 'Edit',
        schema: { type: 'object', properties: { file_path: { type: 'string' }, old_string: { type: 'string' }, new_string: { type: 'string' } }, required: ['file_path', 'old_string', 'new_string'] },
        run: async () => ({ content: 'Edited src/app.js', isError: false }),
    };
    const agent = new Agent({
        provider: { r: { name: 'mock', type: 'openai', model: 'deepseek-chat', baseURL: 'https://api.deepseek.com/v1', contextWindow: 128_000 } },
        tools: [bashTool, editTool],
        system: 'SYS',
        cwd,
        ui: noopUi,
        mode: 'yolo',
    });

    const ac = new AbortController();
    // Fail npm test + fail curl 403 once
    await agent.runTools([
        { id: 'c1', name: 'Bash', input: { command: 'npm test' } },
        { id: 'c2', name: 'Bash', input: { command: 'curl -i http://127.0.0.1:9000/admin' } },
    ], ac.signal);
    assert.equal(agent.deadEndReport().count, 2);

    // Edit workspace file -> clears local `npm test` dead end, keeps HTTP 403 dead end
    await agent.runTools([
        { id: 'c3', name: 'Edit', input: { file_path: 'src/app.js', old_string: '1', new_string: '2' } },
    ], ac.signal);
    assert.equal(agent.deadEndReport().count, 1);

    // Re-running npm test after edit must NOT carry [Dead-End ×2], whereas repeating curl 403 MUST
    const retest = await agent.runTools([
        { id: 'c4', name: 'Bash', input: { command: 'npm test' } },
        { id: 'c5', name: 'Bash', input: { command: 'curl -i http://127.0.0.1:9000/admin' } },
    ], ac.signal);
    const npmOut = String(retest[0].content);
    const curlOut = String(retest[1].content);
    assert.doesNotMatch(npmOut, /\[Dead-End ×2/);
    assert.match(curlOut, /\[Dead-End ×2 \[GET:no-auth\]\]/);
});

test('2.50.0 PromptCacheTracker diagnoses tool reordering & exact firstDivergedIndex, and compaction-guard handles English sentence splitting & OOM epistemic capture', () => {
    const tracker = new PromptCacheTracker();
    const tA = { name: 'Read', description: 'read', schema: { type: 'object' } };
    const tB = { name: 'Bash', description: 'bash', schema: { type: 'object' } };
    const msgs = [
        { role: 'user', content: [{ type: 'text', text: 'turn 0' }] },
        { role: 'assistant', content: [{ type: 'text', text: 'reply 1' }] },
        { role: 'user', content: [{ type: 'text', text: 'turn 2' }] },
    ];

    const p1 = tracker.beforeRequest({ model: 'deepseek-chat', systemBase: 'SYS', tools: [tA, tB], messages: msgs, now: 0 });
    tracker.afterResponse({ input: 500, cacheRead: 9000, cacheWrite: 0 }, p1, 1000);

    // Same tools, swapped order + message #1 mutated -> exact causes & firstDivergedIndex=1
    const mutatedMsgs = [
        msgs[0],
        { role: 'assistant', content: [{ type: 'text', text: 'reply 1 MUTATED' }] },
        msgs[2],
    ];
    const p2 = tracker.beforeRequest({ model: 'deepseek-chat', systemBase: 'SYS', tools: [tB, tA], messages: mutatedMsgs, now: 5000 });
    assert.ok(p2.changed.includes('tool_order_changed'));
    assert.ok(p2.changed.includes('history_rewritten'));
    assert.equal(p2.firstDivergedIndex, 1);
    const brk = tracker.afterResponse({ input: 9500, cacheRead: 0, cacheWrite: 9500 }, p2, 6000);
    assert.ok(brk);
    assert.equal(brk.firstDivergedIndex, 1);
    assert.match(brk.diagnosis, /工具定义顺序变动/);
    assert.match(brk.diagnosis, /最早变动消息 #1\/3/);
    const sum = tracker.summary(7000);
    assert.equal(sum.totalLostTokens, 9000);
    assert.equal(sum.topCause, 'tool_order_changed');
    assert.equal(sum.health, 'degraded');

    // Compaction guard: English sentence splitting preserves mid-paragraph constraint beyond char 260 without splitting filenames
    const longEn = 'A'.repeat(280) + ' please refactor src/auth.js for v2.50.0 cleanly. Never touch config/prod.yaml or database migrations. Keep all existing tests passing.';
    const pinned = extractPinnedConstraints([longEn]);
    assert.ok(pinned.some(p => p.includes('Never touch config/prod.yaml or database migrations.')), `expected English constraint extracted cleanly, got: ${JSON.stringify(pinned)}`);
    assert.ok(pinned.every(p => p.length <= 120), 'English sentence boundary split must not drag the 280-char prefix into the constraint');

    // OOM & ETIMEDOUT epistemic classification
    const epOom = classifyToolResultEpistemic('Bash', { command: 'node heavy.js' }, 'FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory', false);
    assert.equal(epOom.status, 'killed_or_aborted');
    const epTimeout = classifyToolResultEpistemic('Bash', { command: 'curl https://slow.test' }, 'Error: connect ETIMEDOUT 10.0.0.1:443', false);
    assert.equal(epTimeout.status, 'timed_out');
});
