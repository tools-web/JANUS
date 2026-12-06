import test from 'node:test';
import assert from 'node:assert/strict';
import { formatContextHealthSummary, gradeTone } from '../desktop/renderer/src/context-hud-modal.js';
import { filterSidebarSessions } from '../desktop/renderer/src/sidebar.js';
import { markdown } from '../desktop/renderer/src/markdown.js';
import { extractTextToolCalls, parseToolArgs, toolMarkerIndex } from '../src/providers/toolparse.js';

test('context-hud-modal: formatContextHealthSummary summarizes audit metrics and empty state accurately', () => {
    assert.equal(gradeTone('A'), 'ok');
    assert.equal(gradeTone('B'), 'info');
    assert.equal(gradeTone('C'), 'warn');
    assert.equal(gradeTone('D'), 'bad');

    const empty = formatContextHealthSummary({ empty: true });
    assert.equal(empty.grade, 'A');
    assert.equal(empty.pct, 0);
    assert.equal(empty.cacheLabel, '暂无数据');

    const active = formatContextHealthSummary({
        grade: 'B',
        score: 78,
        activeWindowPct: 64,
        contextWindow: 128000,
        activeTokensEst: 81920,
        kvCache: { hitRatePct: 72, cacheReadTokens: 42000, totalInputTokens: 58000 },
        tools: { totalCalls: 19, errorRatePct: 11, retryLoops: 1, bloatedCount: 3, prunableTokensEst: 9500, duplicateReads: [{ file: 'a.js', count: 2 }], unverifiedEdits: [] },
    });
    assert.equal(active.grade, 'B');
    assert.equal(active.score, 78);
    assert.equal(active.tone, 'info');
    assert.equal(active.pct, 64);
    assert.equal(active.cacheLabel, '72%');
    assert.match(active.prunableLabel, /9\.5k|9500/i);
    assert.match(active.toolsSub, /错误率 11%/);
    assert.match(active.qualitySub, /重复全读 1/);
});

test('sidebar: filterSidebarSessions supports multi-keyword AND search across title, project, model, and case', () => {
    const sessions = [
        { id: '1', title: '2026 CTF Pwn heap', cwd: 'D:\\ctf\\heap-note', model: 'claude-sonnet-4-6', caseName: '' },
        { id: '2', customTitle: '工控流量取证', title: 'raw', cwd: 'D:\\cases\\ics-2026', model: 'qwen3-coder', caseName: 'ICS-01' },
        { id: '3', title: '重构前端样式', cwd: 'D:\\work\\janus-ui', model: 'gpt-5.4', caseName: '' },
    ];
    assert.equal(filterSidebarSessions(sessions, '').length, 3);
    assert.deepEqual(filterSidebarSessions(sessions, 'pwn claude').map(s => s.id), ['1']);
    assert.deepEqual(filterSidebarSessions(sessions, 'ics-01 取证').map(s => s.id), ['2']);
    assert.deepEqual(filterSidebarSessions(sessions, 'janus gpt').map(s => s.id), ['3']);
    assert.deepEqual(filterSidebarSessions(sessions, 'pwn gpt'), []);
});

test('markdown: code blocks emit data-lang, save button, line count, and fold toggle for long snippets', () => {
    const shortHtml = markdown('```python\nprint(1)\nprint(2)\n```');
    assert.match(shortHtml, /data-lang="python"/);
    assert.match(shortHtml, /data-save-code/);
    assert.match(shortHtml, /data-copy/);
    assert.match(shortHtml, /2 行/);
    assert.doesNotMatch(shortHtml, /data-fold/);

    const longBody = Array.from({ length: 28 }, (_, i) => `line_${i} = ${i}`).join('\n');
    const longHtml = markdown('```python\n' + longBody + '\n```');
    assert.match(longHtml, /28 行/);
    assert.match(longHtml, /data-fold/);
});

test('toolparse: handles nested function wrapper, JSON arrays, fenced JSON in <tool_call>, MiniMax invoke attributes, and trailing garbage with Windows paths', () => {
    const tools = [
        { name: 'Bash', schema: { properties: { command: { type: 'string' } } } },
        { name: 'Read', schema: { properties: { file_path: { type: 'string' } } } },
    ];

    // Nested function wrapper + code fence inside <tool_call>
    const nested = extractTextToolCalls(
        '<tool_call>\n```json\n{"function":{"name":"Bash","arguments":"{\\"command\\":\\"id\\"}"}}\n```\n</tool_call>',
        tools,
    );
    assert.deepEqual(nested, [{ name: 'Bash', input: { command: 'id' } }]);

    // JSON array of multiple tool calls inside <tool_call>
    const arr = extractTextToolCalls(
        '<tool_call>[{"name":"Read","arguments":{"file_path":"a.txt"}},{"name":"Bash","arguments":{"command":"ls"}}]</tool_call>',
        tools,
    );
    assert.deepEqual(arr, [
        { name: 'Read', input: { file_path: 'a.txt' } },
        { name: 'Bash', input: { command: 'ls' } },
    ]);

    // MiniMax tool_call marker and <invoke> with extra id attribute
    const mmText = '分析中…<minimax:tool_call><invoke id="c1" name="Bash"><parameter name="command">uname -a</parameter></invoke></minimax:tool_call>';
    assert.ok(toolMarkerIndex(mmText) >= 0);
    assert.deepEqual(extractTextToolCalls(mmText, tools), [{ name: 'Bash', input: { command: 'uname -a' } }]);

    // Windows path inside firstObject followed by trailing text
    const parsed = parseToolArgs('{"file_path":"C:\\Users\\demo\\tmp\\flag.txt"} // read target');
    assert.deepEqual(parsed, { file_path: 'C:\\Users\\demo\\tmp\\flag.txt' });
});
