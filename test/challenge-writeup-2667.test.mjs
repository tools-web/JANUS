// 2.6.67 回归测试：对话中一键导出某个题目的完整 Writeup（WP）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    buildAiWriteupPrompt,
    buildChallengeWriteupMarkdown,
    collectChallengeMaterial,
    discoverSessionChallenges,
    isMetaTopic,
    parseTopicMeta,
    sanitizeWriteupFilename,
} from '../src/challenge-writeup.js';
import { createDocx, createHtmlReport } from '../src/document-export.js';
import { listCommands } from '../desktop/main/services.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeMultiChallengeSession() {
    return {
        id: 'sess-2667',
        title: '周末练习赛多题会话',
        cwd: 'C:\\workspace\\contest',
        model: 'test-model',
        ctfWorkflow: true,
        notes: {
            items: [
                { id: 'n1', kind: 'goal', topic: '总览', text: '全部题目进度总览', status: 'open' },
                { id: 'n2', kind: 'goal', topic: '[Crypto 200] 星图', text: '还原星图编码表并解出结果', status: 'open' },
                { id: 'n3', kind: 'fact', topic: '星图', text: '发现固定模数与线性偏移参数', status: 'confirmed', evidence: 'python solve_star.py -> offset=17' },
                { id: 'n4', kind: 'flag', topic: '[Crypto 200] 星图', text: 'DEMO{star_map_2026_ok}', status: 'confirmed', evidence: '校验脚本通过' },
                { id: 'n5', kind: 'hypothesis', topic: '星图', text: '尝试暴力枚举全部字母表', status: 'ruled_out', reason: '搜索空间过大，改用线性方程求解' },
                { id: 'n6', kind: 'goal', topic: '[Misc 150] 雨夜', text: '解析雨夜数据包中的隐藏文本', status: 'open' },
                { id: 'n7', kind: 'answer', topic: '雨夜', text: '《雨夜》未解出：无 flag，目前只定位到第 3 段分片索引。', status: 'confirmed', evidence: 'index=3' },
                { id: 'n8', kind: 'fact', topic: '雨夜', text: '音频头部包含自定义注释块', status: 'confirmed', evidence: 'offset 0x40' },
                { id: 'n9', kind: 'hypothesis', topic: '雨夜', text: '检查注释块末尾是否还有第二段编码', status: 'open' },
            ],
        },
        flags: [
            { topic: '星图', value: 'DEMO{star_map_2026_ok}', status: 'verified' },
            { topic: '星图', value: 'DEMO{wrong_candidate_0}', status: 'wrong' },
        ],
        activeTopics: [{ topic: '清风', agent: 'worker' }],
        items: [
            {
                kind: 'user',
                id: 'u1',
                text: '请帮我分析这两道题：星图（附件 star.txt）和 雨夜（附件 rain.dat）。',
                files: ['C:\\workspace\\contest\\star.txt', 'C:\\workspace\\contest\\rain.dat'],
            },
            {
                kind: 'tool',
                id: 'task-star',
                name: 'Task',
                label: '求解 星图',
                status: 'done',
                input: { description: '求解 星图', subagent_type: 'crypto', prompt: '分析 star.txt 并还原结果' },
                output: '星图已完成求解，脚本见 solve_star.py，结果 DEMO{star_map_2026_ok}',
            },
            {
                kind: 'tool',
                id: 'child-star-notes',
                parentId: 'task-star',
                name: 'Notes',
                status: 'done',
                input: { ops: [{ action: 'add', kind: 'fact', topic: '星图', text: '已确认模数' }] },
                output: 'ok',
            },
            {
                kind: 'tool',
                id: 'child-star-write',
                parentId: 'task-star',
                name: 'Write',
                label: 'C:\\workspace\\contest\\solve_star.py',
                status: 'done',
                input: { file_path: 'C:\\workspace\\contest\\solve_star.py', content: 'print("stub")…（共 120 字符）' },
                output: 'written',
            },
            {
                kind: 'tool',
                id: 'child-star-bash',
                parentId: 'task-star',
                name: 'Bash',
                label: 'python solve_star.py',
                status: 'done',
                input: { command: 'python solve_star.py' },
                output: 'offset=17\nDEMO{star_map_2026_ok}\n```fence-test```',
            },
            {
                kind: 'tool',
                id: 'task-rain',
                name: 'Task',
                label: '分析 雨夜',
                status: 'done',
                input: { description: '分析 雨夜', subagent_type: 'misc', prompt: '解析 rain.dat' },
                output: '雨夜暂未拿到最终结果，已找到注释块偏移 0x40。',
            },
            {
                kind: 'tool',
                id: 'child-rain-bash',
                parentId: 'task-rain',
                name: 'Bash',
                label: 'python parse_rain.py',
                status: 'done',
                input: { command: 'python parse_rain.py' },
                output: 'RAIN_ONLY_MARKER_999',
            },
            {
                kind: 'assistant',
                id: 'a1',
                text: '## 星图\n\n星图的关键突破口是线性同余偏移 17，直接逆推即可得到最终结果 `DEMO{star_map_2026_ok}`。\n\n## 雨夜\n\n雨夜目前只在 `0x40` 找到分片索引 3，尚未完成最终拼装。',
            },
        ],
    };
}

test('2.6.67 parseTopicMeta & isMetaTopic normalize prefixed topics and filter overview entries', () => {
    const p = parseTopicMeta('[Crypto 200] 星图');
    assert.equal(p.category, 'Crypto');
    assert.equal(p.points, 200);
    assert.equal(p.title, '星图');
    assert.equal(parseTopicMeta('求解：Misc - 雨夜题', { stripAction: true }).title, '雨夜');
    assert.equal(isMetaTopic('总览'), true);
    assert.equal(isMetaTopic('[Meta] 汇总'), true);
    assert.equal(isMetaTopic('星图'), false);
});

test('2.6.67 discoverSessionChallenges merges prefixed/unprefixed topics and preserves approach vs solved status', () => {
    const list = discoverSessionChallenges(makeMultiChallengeSession());
    const titles = list.map(c => c.title);
    assert.ok(!titles.includes('总览'), 'meta overview topic should be filtered out');
    assert.deepEqual(titles, ['星图', '雨夜', '清风']);

    const star = list.find(c => c.title === '星图');
    assert.equal(star.status, 'solved');
    assert.equal(star.category, 'Crypto');
    assert.equal(star.points, 200);
    assert.deepEqual(star.flags.map(f => f.value), ['DEMO{star_map_2026_ok}']);
    assert.deepEqual(star.ruledOutFlags, ['DEMO{wrong_candidate_0}']);
    assert.deepEqual(star.taskIds, ['task-star']);

    const rain = list.find(c => c.title === '雨夜');
    assert.equal(rain.status, 'approach');
    assert.equal(rain.flags.length, 0);

    const breeze = list.find(c => c.title === '清风');
    assert.equal(breeze.status, 'working');
});

test('2.6.67 collectChallengeMaterial isolates one challenge, recovers workspace scripts, and prevents cross-topic leakage', () => {
    const session = makeMultiChallengeSession();
    const fullScript = 'def solve():\n    # 线性偏移逆推\n    return "DEMO{star_map_2026_ok}"\n\nprint(solve())\n';
    const mat = collectChallengeMaterial(session, '星图', {
        exportedAt: '2026-12-06 15:00:00 UTC',
        readLocalFile: (p) => (String(p).includes('solve_star.py') ? fullScript : null),
    });

    assert.equal(mat.meta.title, '星图');
    assert.equal(mat.scripts.length, 1);
    assert.equal(mat.scripts[0].relPath, 'solve_star.py');
    assert.equal(mat.scripts[0].lang, 'python');
    assert.ok(mat.scripts[0].content.includes('def solve():'));

    const md = buildChallengeWriteupMarkdown(mat, {
        includeScripts: true,
        includeCommands: true,
        includePitfalls: true,
        includeExcerpts: true,
    });

    assert.match(md, /# 星图 Writeup/);
    assert.match(md, /\| 题目类别 \| Crypto \|/);
    assert.match(md, /\| 题目分值 \| 200 \|/);
    assert.match(md, /DEMO\{star_map_2026_ok\}/);
    assert.match(md, /def solve\(\):/);
    assert.match(md, /搜索空间过大/);
    assert.match(md, /DEMO\{wrong_candidate_0\}/);
    assert.match(md, /````text\n[\s\S]*```fence-test```[\s\S]*````/, 'output containing triple backticks should automatically use a 4-tick fence');

    // 隔离性检查：不得泄露「雨夜」的命令、输出或正文段落
    assert.doesNotMatch(md, /parse_rain\.py/);
    assert.doesNotMatch(md, /RAIN_ONLY_MARKER_999/);
    assert.doesNotMatch(md, /找到分片索引 3/);

    // 导出为 DOCX 与 HTML 均有效
    const docx = createDocx(md);
    assert.equal(docx.subarray(0, 4).toString('binary'), 'PK\x03\x04');
    const html = createHtmlReport(md, { domain: 'security', title: '星图 Writeup' });
    assert.match(html, /星图 Writeup/);
    assert.match(html, /DEMO\{star_map_2026_ok\}/);
});

test('2.6.67 approach (unsolved) challenge honestly renders progress banner without fabricating a solved flag', () => {
    const mat = collectChallengeMaterial(makeMultiChallengeSession(), '雨夜', {
        exportedAt: '2026-12-06 15:00:00 UTC',
    });
    const md = buildChallengeWriteupMarkdown(mat, { includeExcerpts: true });
    assert.equal(mat.meta.status, 'approach');
    assert.match(md, /进度说明.*有思路/);
    assert.match(md, /parse_rain\.py/);
    assert.match(md, /仍待验证的假设/);
    assert.doesNotMatch(md, /DEMO\{star_map_2026_ok\}/);
});

test('2.6.67 free-chat single-challenge session without Notes still discovers a default challenge and builds WP', () => {
    const simpleSession = {
        id: 'sess-simple',
        title: '单题快速分析',
        cwd: 'C:\\workspace\\single',
        model: 'test-model',
        notes: { items: [] },
        flags: [],
        items: [
            { kind: 'user', id: 'u1', text: '帮我分析 sample.bin 里的校验逻辑', files: ['C:\\workspace\\single\\sample.bin'] },
            { kind: 'tool', id: 't1', name: 'Bash', label: 'python decode.py', status: 'done', input: { command: 'python decode.py' }, output: 'flag{single_chat_works_42}' },
            { kind: 'assistant', id: 'a1', text: '逆向完成后得到最终结果：`flag{single_chat_works_42}`。' },
        ],
    };
    const list = discoverSessionChallenges(simpleSession);
    assert.equal(list.length, 1);
    assert.equal(list[0].isSessionFallback, true);
    assert.equal(list[0].flags[0].value, 'flag{single_chat_works_42}');

    const mat = collectChallengeMaterial(simpleSession, list[0].id);
    const md = buildChallengeWriteupMarkdown(mat, { includeExcerpts: true });
    assert.match(md, /flag\{single_chat_works_42\}/);
    assert.match(md, /python decode\.py/);
});

test('2.6.67 inline flag table/colon extraction and custom topic extraction work cleanly', () => {
    const sess = {
        id: 'sess-inline',
        title: '表格汇总测试',
        notes: { items: [] },
        flags: [],
        items: [
            {
                kind: 'assistant',
                id: 'a1',
                text: '| 题目 | 状态 | Flag |\n| --- | --- | --- |\n| 镜面迷宫 (Misc 100) | 已解出 | flag{mirror_maze_777} |\n\n暗流：flag{undercurrent_888}',
            },
        ],
    };
    const list = discoverSessionChallenges(sess);
    assert.deepEqual(list.map(c => c.title).sort(), ['暗流', '镜面迷宫']);
    const customMat = collectChallengeMaterial(sess, '暗流');
    const customMd = buildChallengeWriteupMarkdown(customMat);
    assert.match(customMd, /# 暗流 Writeup/);
    assert.match(customMd, /flag\{undercurrent_888\}/);
});

test('2.6.67 sanitizeWriteupFilename blocks unsafe Windows device names, traversal chars, and overly long stems', () => {
    for (const bad of ['CON', 'NUL.txt', 'COM1', '../../A:B?*<>|\\foo', '题'.repeat(120), '   ']) {
        const name = sanitizeWriteupFilename(bad, 'md');
        assert.match(name, /^WP-[^\\/:*?"<>|]+\.md$/u);
        assert.ok(name.length <= 70);
    }
    assert.equal(sanitizeWriteupFilename('星图', 'pdf'), 'WP-星图.pdf');
});

test('2.6.67 buildAiWriteupPrompt preserves challenge title and anti-fabrication rules', () => {
    const mat = collectChallengeMaterial(makeMultiChallengeSession(), '星图');
    const draft = buildChallengeWriteupMarkdown(mat);
    const { system, user } = buildAiWriteupPrompt(mat, draft);
    assert.match(system, /严禁编造/);
    assert.match(system, /Flag 零篡改/);
    assert.match(user, /星图/);
    assert.match(user, /DEMO\{star_map_2026_ok\}/);
});

test('2.6.67 /wp command, IPC endpoints, and conversation UI entry points are wired', () => {
    const cmds = listCommands('');
    assert.ok(cmds.some(c => c.name === 'wp' && c.builtin), '/wp should be registered in BUILTIN_COMMANDS');

    const mainProcess = fs.readFileSync(path.join(ROOT, 'desktop/main/main.js'), 'utf8');
    for (const ch of ['session.wp.list', 'session.wp.build', 'session.wp.polish', 'session.wp.save'])
        assert.ok(mainProcess.includes(`'${ch}'`), `main.js must expose IPC ${ch}`);

    const rendererMain = fs.readFileSync(path.join(ROOT, 'desktop/renderer/src/main.js'), 'utf8');
    assert.ok(rendererMain.includes('openChallengeWriteupModal'));
    assert.ok(rendererMain.includes('导出 WP'));
    assert.ok(rendererMain.includes("cmd[1] === 'wp'"));

    const ticker = fs.readFileSync(path.join(ROOT, 'desktop/renderer/src/chat-flag-ticker.js'), 'utf8');
    assert.ok(ticker.includes('this.hooks?.exportWp'));

    const panel = fs.readFileSync(path.join(ROOT, 'desktop/renderer/src/panel.js'), 'utf8');
    assert.ok(panel.includes('bd-wp-btn'));
    assert.ok(panel.includes('ev-wp-btn'));
});
