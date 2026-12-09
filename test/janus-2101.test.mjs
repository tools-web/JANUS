// 2.10.1：CRLF/LF 混用文件只动改到的行（Edit / Write）、大文件里相隔很远的小改动 diff 不再整段全删全加（Myers）、
// FGS 默认精简快照（compactView，2.8.0 起默认开启）端到端跑通
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test, { after } from 'node:test';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tempParent = fs.realpathSync(os.tmpdir());
const scratch = fs.mkdtempSync(path.join(tempParent, 'janus-2101-'));
process.env.SOLO_HOME = path.join(scratch, 'home');
process.env.SOLO_NO_AUDIT = '1';
process.env.SOLO_PROVIDER = '';
process.env.SOLO_MODEL = '';
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const { eolCounts, eolStyle, lastEol, restoreLineEndings } = await import('../src/eol.js');
const { lineDiff, myersMatches } = await import('../src/diff.js');
const { makeFileTools } = await import('../src/tools/files.js');
const { LocalHost } = await import('../src/host.js');
const { Agent } = await import('../src/agent.js');
const { createFGS, applyFGSEvent, fgsView } = await import('../src/fgs.js');
const { runFGS } = await import('../src/fgs-runner.js');

const host = new LocalHost();
const fileTools = makeFileTools(host);
const ReadTool = fileTools.find(t => t.name === 'Read');
const EditTool = fileTools.find(t => t.name === 'Edit');
const WriteTool = fileTools.find(t => t.name === 'Write');

function makeCtx(cwd) {
    return {
        cwd,
        signal: new AbortController().signal,
        ui: { toolProgress() {}, diff() {} },
        readState: new Map(),
        readCache: new Map(),
        recordChange() {},
    };
}

/** 每行的换行：'CRLF' / 'LF' / '-'（最后一行没有换行） */
function eolMap(text) {
    return text.split(/(?<=\n)/).map(l => l.endsWith('\r\n') ? 'CRLF' : l.endsWith('\n') ? 'LF' : '-');
}

test('2.10.1 eol helpers: counts, style and the line ending at the tail', () => {
    assert.deepEqual(eolCounts('a\r\nb\nc\r\n'), { crlf: 2, lf: 1 });
    assert.equal(eolStyle('a\nb\n'), 'lf');
    assert.equal(eolStyle('no newline'), 'lf');
    assert.equal(eolStyle('a\r\nb\r\n'), 'crlf');
    assert.equal(eolStyle('a\r\nb\n'), 'mixed');
    assert.equal(lastEol('a\nb\r\n'), '\r\n');
    assert.equal(lastEol('a\r\nb\nc'), '\n');
    assert.equal(lastEol('abc'), null);
    // \r 不跟着 \n 时不算 CRLF（老式 Mac 换行原样留着）
    assert.deepEqual(eolCounts('a\rb\n'), { crlf: 0, lf: 1 });
});

test('2.10.1 restoreLineEndings: pure files keep the old behaviour, mixed files only touch changed lines', () => {
    // 全 LF：原样；全 CRLF：全部 CRLF（与以前一致）
    assert.equal(restoreLineEndings('a\nb\n', 'a\nB\n'), 'a\nB\n');
    assert.equal(restoreLineEndings('a\r\nb\r\n', 'a\nB\nc\n'), 'a\r\nB\r\nc\r\n');
    // 混用：改第 3 行（LF）——其余各行原样，改写的那行跟随它原来的 LF
    const raw = '#!/bin/sh\nset -e\necho old\r\necho keep\n';
    assert.equal(restoreLineEndings(raw, '#!/bin/sh\nset -e\necho NEW\necho keep\n'), '#!/bin/sh\nset -e\necho NEW\r\necho keep\n');
    const raw2 = 'l1\r\nl2\nl3\r\nl4\nl5\r\n';
    // 改 l4（LF）→ 仍是 LF；别的行一个不变
    assert.equal(restoreLineEndings(raw2, 'l1\nl2\nl3\nL4\nl5\n'), 'l1\r\nl2\nl3\r\nL4\nl5\r\n');
    // 纯插入、前后两行风格不同（l2 LF / l3 CRLF）：用全文多数的那种（3 个 CRLF 对 2 个 LF）
    assert.equal(restoreLineEndings(raw2, 'l1\nl2\nnew\nl3\nl4\nl5\n'), 'l1\r\nl2\nnew\r\nl3\r\nl4\nl5\r\n');
    // 纯插入、前后两行一致：跟着它们（哪怕全文多数是另一种）
    assert.equal(restoreLineEndings('a\nb\nc\r\nd\r\ne\n', 'a\nb\nc\nx\nd\ne\n'), 'a\nb\nc\r\nx\r\nd\r\ne\n');
    // 在文件开头插入：没有前一行，跟随后一行（l1 是 CRLF）
    assert.equal(restoreLineEndings(raw2, 'top\nl1\nl2\nl3\nl4\nl5\n'), 'top\r\nl1\r\nl2\nl3\r\nl4\nl5\r\n');
    // 一段多行改写（l2..l4 = LF, CRLF, LF → x, y, z, w）：改写的行按位置继承各自原来的换行，多出来的 w 跟随这段的多数（LF）
    assert.equal(restoreLineEndings(raw2, 'l1\nx\ny\nz\nw\nl5\n'), 'l1\r\nx\ny\r\nz\nw\nl5\r\n');
    // 删除行：剩下的行原样
    assert.equal(restoreLineEndings(raw2, 'l1\nl3\nl5\n'), 'l1\r\nl3\r\nl5\r\n');
    // 原来最后一行没有换行、后面又追加了内容：最后那行接上前一行的风格，新行跟随它
    assert.equal(restoreLineEndings('a\r\nb\nc', 'a\nb\nc\nd\n'), 'a\r\nb\nc\nd\n');
    // 改完以后最后一行没有换行：保持没有
    assert.equal(restoreLineEndings('a\r\nb\n', 'a\nB'), 'a\r\nB');
    // 传进来的 edited 里带了 CRLF 也先按 LF 看
    assert.equal(restoreLineEndings('a\r\nb\n', 'a\r\nb\nc\r\n'), 'a\r\nb\nc\n');
});

test('2.10.1 Edit on a mixed CRLF/LF patch.sh changes only the edited line (was: every LF line became CRLF)', async () => {
    const dir = fs.mkdtempSync(path.join(scratch, 'edit-mixed-'));
    const file = path.join(dir, 'patch.sh');
    // 典型场景：LF 脚本里有一行是从 Windows 粘进来的（CRLF）
    const lines = ['#!/bin/bash\n', 'set -e\n', 'cp /tmp/fix.php /var/www/html/index.php\r\n', 'chmod 644 /var/www/html/index.php\n', 'echo done\n'];
    fs.writeFileSync(file, lines.join(''));
    const ctx = makeCtx(dir);
    await ReadTool.run({ file_path: file }, ctx);
    await EditTool.run({ file_path: file, old_string: 'echo done', new_string: 'echo patched' }, ctx);
    const after1 = fs.readFileSync(file, 'utf8');
    assert.equal(after1, lines.slice(0, 4).join('') + 'echo patched\n');
    assert.deepEqual(eolMap(after1), ['LF', 'LF', 'CRLF', 'LF', 'LF']);
    // 多处编辑 + replace_all：只有改到的行变
    await ReadTool.run({ file_path: file }, ctx);
    await EditTool.run({ file_path: file, edits: [
        { old_string: '/var/www/html', new_string: '/srv/www', replace_all: true },
        { old_string: 'set -e', new_string: 'set -eu' },
    ] }, ctx);
    const after2 = fs.readFileSync(file, 'utf8');
    assert.equal(after2, '#!/bin/bash\nset -eu\ncp /tmp/fix.php /srv/www/index.php\r\nchmod 644 /srv/www/index.php\necho patched\n');
    // 在 CRLF 行与 LF 行之间插入新行：前后风格不同，用全文多数（LF），不把粘进来的那个 CRLF 传染开
    await ReadTool.run({ file_path: file }, ctx);
    await EditTool.run({ file_path: file, old_string: 'cp /tmp/fix.php /srv/www/index.php\nchmod', new_string: 'cp /tmp/fix.php /srv/www/index.php\nchown www-data /srv/www/index.php\nchmod' }, ctx);
    assert.deepEqual(eolMap(fs.readFileSync(file, 'utf8')), ['LF', 'LF', 'CRLF', 'LF', 'LF', 'LF']);
});

test('2.10.1 Edit keeps pure CRLF files pure CRLF and pure LF files pure LF', async () => {
    const dir = fs.mkdtempSync(path.join(scratch, 'edit-pure-'));
    const crlf = path.join(dir, 'win.bat');
    const lf = path.join(dir, 'unix.sh');
    fs.writeFileSync(crlf, '@echo off\r\nset A=1\r\necho %A%\r\n');
    fs.writeFileSync(lf, '#!/bin/sh\nA=1\necho $A\n');
    const ctx = makeCtx(dir);
    await ReadTool.run({ file_path: crlf }, ctx);
    await EditTool.run({ file_path: crlf, old_string: 'set A=1', new_string: 'set A=2\nset B=3' }, ctx);
    assert.equal(fs.readFileSync(crlf, 'utf8'), '@echo off\r\nset A=2\r\nset B=3\r\necho %A%\r\n');
    await ReadTool.run({ file_path: lf }, ctx);
    await EditTool.run({ file_path: lf, old_string: 'A=1', new_string: 'A=2\nB=3' }, ctx);
    assert.equal(fs.readFileSync(lf, 'utf8'), '#!/bin/sh\nA=2\nB=3\necho $A\n');
});

test('2.10.1 Write on a mixed file: overwrite keeps untouched lines, append follows the tail line', async () => {
    const dir = fs.mkdtempSync(path.join(scratch, 'write-mixed-'));
    const file = path.join(dir, 'notes.txt');
    fs.writeFileSync(file, 'head\r\nbody\nkeep\r\ntail\n');
    const ctx = makeCtx(dir);
    await ReadTool.run({ file_path: file }, ctx);
    await WriteTool.run({ file_path: file, content: 'head\nBODY\nkeep\ntail\nextra\n' }, ctx);
    assert.equal(fs.readFileSync(file, 'utf8'), 'head\r\nBODY\nkeep\r\ntail\nextra\n');
    await WriteTool.run({ file_path: file, content: 'more 1\nmore 2\n', append: true }, ctx);
    assert.equal(fs.readFileSync(file, 'utf8'), 'head\r\nBODY\nkeep\r\ntail\nextra\nmore 1\nmore 2\n');
    // 全 CRLF 文件：写入内容照旧全部转成 CRLF；全 LF 文件照旧不动
    const win = path.join(dir, 'win.txt');
    fs.writeFileSync(win, 'a\r\nb\r\n');
    await ReadTool.run({ file_path: win }, ctx);
    await WriteTool.run({ file_path: win, content: 'x\ny\n' }, ctx);
    assert.equal(fs.readFileSync(win, 'utf8'), 'x\r\ny\r\n');
    await WriteTool.run({ file_path: win, content: 'z', append: true }, ctx);
    assert.equal(fs.readFileSync(win, 'utf8'), 'x\r\ny\r\nz');
});

test('2.10.1 myersMatches finds a longest common subsequence (random cross-check against the DP)', () => {
    const lcs = (a, b) => {
        const dp = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
        for (let i = a.length - 1; i >= 0; i--)
            for (let j = b.length - 1; j >= 0; j--)
                dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
        return dp[0][0];
    };
    let seed = 2101;
    const rnd = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
    for (let round = 0; round < 300; round++) {
        const a = Array.from({ length: rnd(40) }, () => String(rnd(6)));
        const b = Array.from({ length: rnd(40) }, () => String(rnd(6)));
        const pairs = myersMatches(a, b);
        assert.ok(pairs, 'within budget');
        let lastI = -1;
        let lastJ = -1;
        for (let q = 0; q < pairs.length; q += 2) {
            assert.equal(a[pairs[q]], b[pairs[q + 1]], 'matched lines are equal');
            assert.ok(pairs[q] > lastI && pairs[q + 1] > lastJ, 'strictly increasing on both sides');
            lastI = pairs[q];
            lastJ = pairs[q + 1];
        }
        assert.equal(pairs.length / 2, lcs(a, b), `round ${round}: matches = LCS length`);
    }
    // 超出预算：返回 null，调用方退回粗略做法
    const big = Array.from({ length: 3000 }, (_, i) => `a${i}`);
    const other = Array.from({ length: 3000 }, (_, i) => `b${i}`);
    assert.equal(myersMatches(big, other, { maxD: 100 }), null);
});

test('2.10.1 lineDiff: two small edits far apart in a large file are reported as 2 lines, not the whole middle', () => {
    const before = Array.from({ length: 60_000 }, (_, i) => `line ${i}`).join('\n') + '\n';
    const afterLines = before.split('\n');
    afterLines[100] = 'changed near the top';
    afterLines[59_000] = 'changed near the end';
    const after = afterLines.join('\n');
    const t0 = Date.now();
    const d = lineDiff(before, after);
    const ms = Date.now() - t0;
    assert.equal(d.added, 2);
    assert.equal(d.removed, 2);
    assert.ok(ms < 3000, `took ${ms}ms`);
    const changed = d.lines.filter(l => l.t === '+' || l.t === '-').map(l => `${l.t}${l.s}`);
    assert.deepEqual(changed, ['-line 100', '+changed near the top', '-line 59000', '+changed near the end']);
});

const buildScript = path.join(appRoot, 'scripts', 'build-public-installer.ps1');
// 公开仓库不带打包脚本：那里跳过这一项
test('2.10.1 build-public-installer runs the full local test suite before packaging (and keeps its UTF-8 BOM)', { skip: !fs.existsSync(buildScript) && 'build scripts are not in this checkout' }, () => {
    const buf = fs.readFileSync(buildScript);
    assert.deepEqual([...buf.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'Windows PowerShell 5.1 needs the BOM to read the Chinese messages');
    const src = buf.toString('utf8');
    assert.match(src, /\[switch\]\$SkipTests/);
    assert.match(src, /& node --test --test-reporter=spec "--test-reporter-destination=\$testLog" 'test\/\*\.test\.mjs'/);
    assert.match(src, /throw "全量测试没有全部通过（退出码 \$testExit），停止打包。/);
    assert.ok(src.indexOf('--test-reporter-destination') < src.indexOf('[public 1/3]'), 'the gate runs before staging / packaging');
});

// ───────────── FGS 精简快照（compactView 默认开启）端到端 ─────────────

const usage = () => ({ input: 10, output: 4, cacheRead: 0, cacheWrite: 0 });
const response = content => ({ content, stopReason: content.some(b => b.type === 'tool_use') ? 'tool_use' : 'end_turn', usage: usage() });
const use = (name, input) => ({ type: 'tool_use', id: `${name}-${Math.random().toString(36).slice(2, 8)}`, name, input });
const done = text => response([{ type: 'text', text }]);
const phaseOf = req => /FGS_PHASE=(decide|execute)/.exec(req.system)?.[1] ?? 'other';
const turnIndex = req => req.messages.filter(m => m.role === 'assistant').length;
/** 请求里最新的一份 FGS 状态（FGS_STATE 精简视图或 FGSRead 结果），认 scopedView 与完整快照两种 */
function stateIn(req) {
    for (const msg of [...req.messages].reverse()) {
        for (const block of [...msg.content].reverse()) {
            const text = block.type === 'text' ? block.text : block.type === 'tool_result' && typeof block.content === 'string' ? block.content : '';
            const start = text.indexOf('{');
            if (start < 0) continue;
            try {
                const obj = JSON.parse(text.slice(start, text.lastIndexOf('}') + 1));
                if (Number.isInteger(obj.revision) && (obj.scopedView === true || obj.schemaVersion === 1)) return obj;
            } catch {}
        }
    }
    throw new Error('no FGS state in request');
}

test('2.10.1 FGS with the default compact view runs decide → execute → decide to a proposed completion', async () => {
    const cwd = fs.mkdtempSync(path.join(scratch, 'fgs-compact-'));
    let state = createFGS({
        sessionId: 'compact-e2e',
        loc: { cwd },
        goal: '确认目标服务指纹',
        orchestration: { enabled: true, scenario: 'external-pentest', workerConcurrency: 1 },
    });
    assert.equal(fgsView(state).orchestration.compactView, true, 'compact view is the default');
    const firstViews = [];
    const provider = {
        r: { model: 'fixture', name: 'fixture', contextWindow: 100000, maxTokens: 8000 },
        async call(req) {
            const phase = phaseOf(req);
            const idx = turnIndex(req);
            const g = stateIn(req);
            if (idx === 0)
                firstViews.push({ phase, scoped: g.scopedView === true, viewPhase: g.phase, claimed: g.claimedStep?.text ?? null, facts: g.counts?.facts });
            if (phase === 'execute') {
                if (idx === 0) return response([use('Read', { file_path: 'banner.txt' })]);
                if (idx === 1) return response([use('FGSRead', {})]);
                if (idx === 2) return response([use('submit_fact', { text: '服务指纹：nginx/1.24', receiptIds: [g.receipts[0].id], revision: g.revision })]);
                return done('execute done');
            }
            if (phase === 'decide') {
                if (idx > 0) return done('decide done');
                if (g.counts.facts === 0)
                    return response([use('FGSPlan', { action: 'step.add', payload: { text: '采集服务指纹', goalId: 'goal-root', priority: 5 }, revision: g.revision })]);
                return response([use('FGSPlan', { action: 'run.propose', payload: { reason: '指纹已确认' }, revision: g.revision })]);
            }
            return done('noop');
        },
    };
    const readTool = { name: 'Read', description: 'Read fixture', schema: { type: 'object', properties: { file_path: { type: 'string' } }, required: ['file_path'] }, readOnly: true, run: async () => ({ content: 'Server: nginx/1.24' }) };
    const ui = new Proxy({}, { get: (o, k) => o[k] ?? (() => {}) });
    const root = new Agent({ provider, tools: [readTool], system: 'base', cwd, host, ui, mode: 'ask' });
    root.messages = [{ role: 'user', content: [{ type: 'text', text: 'origin' }], ts: 1 }];
    const result = await runFGS({
        rootAgent: root,
        runId: 'run-compact-e2e',
        getState: () => state,
        commit: ev => { state = applyFGSEvent(state, ev); return state; },
        signal: new AbortController().signal,
        isCurrent: () => true,
        getContext: () => [{ type: 'text', text: 'origin' }],
        getAgents: () => [],
    });
    assert.equal(result.status, 'awaiting_confirmation', JSON.stringify({ result, reason: fgsView(state).reason }));
    // 每个阶段拿到的第一份状态都是精简视图，执行阶段只带当前认领的那一步
    assert.deepEqual(firstViews.map(v => [v.phase, v.scoped, v.viewPhase]), [['decide', true, 'decide'], ['execute', true, 'execute'], ['decide', true, 'decide']]);
    assert.equal(firstViews[1].claimed, '采集服务指纹');
    assert.equal(firstViews[2].facts, 1);
    const view = fgsView(state);
    assert.equal(view.steps.length, 1);
    assert.equal(view.steps[0].status, 'succeeded');
    assert.equal(view.facts.length, 1);
});
