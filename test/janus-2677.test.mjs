// 2.6.77：点停止时被一起停下的前台子 Agent 保留进度，用户说「继续」时从断点续跑而不是从头重派。
// 来源：真实使用记录——一场比赛里 4 次「派 8~10 个子 Agent → 6~12 分钟后点停止 → 说继续」，
// 35 个子 Agent 的结果只有一句 "Interrupted by user."，没有 agent_id，主 Agent 只能整批重派。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Agent, interruptedSubagentText, resumableSubagentsNote, stopSummary, newStepTally } from '../src/agent.js';
import { makeTaskTool } from '../src/tools/agent.js';
import { serializeTranscript } from '../src/context.js';

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'janus-2677-'));
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const usage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 };
const R = { contextWindow: 128_000, model: 'glm-5.4', family: 'glm', name: 'GLM', type: 'anthropic' };
const SUB_R = { contextWindow: 128_000, model: 'deepseek-flash', family: 'deepseek', name: 'Deepseek', type: 'anthropic' };
const quietUi = () => new Proxy({}, { get: () => () => { } });
const textOf = m => (Array.isArray(m?.content) ? m.content : []).map(b => b?.type === 'text' ? b.text : typeof b?.content === 'string' ? b.content : '').join('\n');

/**
 * 主 Agent：第一轮派两个前台子 Agent；子 Agent 各读一次文件，然后卡在第二次请求上（模拟长时间做题），
 * 两个都卡住时用户点停止。第二轮用户说「继续」，主 Agent 按打断记录里的 agent_id 续跑。
 */
function harness() {
    const read = { name: 'Read', description: 'read', schema: { type: 'object', properties: {} }, readOnly: true, run: async () => ({ content: '题目附件内容' }) };
    const task = makeTaskTool([{ name: 'explore', label: '探索员', description: 'Explore' }], 'explore');
    const seen = { resumedMessages: [], hangs: 0, parentCalls: 0, freshStarts: 0 };
    let parent;
    const parentProvider = {
        r: R,
        call: async (req) => {
            seen.parentCalls++;
            if (seen.parentCalls === 1)
                return { stopReason: 'tool_use', usage, content: [
                    { type: 'tool_use', id: 'p1', name: 'Task', input: { description: '题A', prompt: '解题A', subagent_type: 'explore' } },
                    { type: 'tool_use', id: 'p2', name: 'Task', input: { description: '题B', prompt: '解题B', subagent_type: 'explore' } },
                ] };
            if (seen.parentCalls === 2) {
                // 像模型那样照提醒做：从打断记录里取 agent_id 续跑
                const interrupt = req.messages.filter(m => m.kind === 'interrupt').pop();
                const ids = [...new Set([...textOf(interrupt).matchAll(/agent_id "([^"]+)"/g)].map(m => m[1]))];
                seen.idsFromReminder = ids;
                return { stopReason: 'tool_use', usage, content: ids.map((id, i) => ({ type: 'tool_use', id: `r${i}`, name: 'Task', input: { description: `续跑 ${id}`, prompt: '继续', resume: id } })) };
            }
            return { stopReason: 'end_turn', usage, content: [{ type: 'text', text: '两题都续跑完了' }] };
        },
    };
    parent = new Agent({
        provider: parentProvider, tools: [task, read], system: 'SYS', cwd: scratch, ui: quietUi(), mode: 'ask',
        makeSubagent: (req) => {
            const resumed = /^续跑/.test(req.description);
            if (!resumed)
                seen.freshStarts++;
            let calls = 0;
            const provider = {
                r: SUB_R,
                async call(callReq) {
                    calls++;
                    if (resumed) {
                        seen.resumedMessages.push(callReq.messages.map(textOf).join('\n'));
                        return { stopReason: 'end_turn', usage, content: [{ type: 'text', text: `子任务完成：${req.description}` }] };
                    }
                    if (calls === 1)
                        return { stopReason: 'tool_use', usage, content: [{ type: 'text', text: '先读附件。' }, { type: 'tool_use', id: `s${seen.freshStarts}-${calls}`, name: 'Read', input: {} }] };
                    // 卡住：两个都卡住时用户点停止
                    if (++seen.hangs === 2)
                        setTimeout(() => parent.abort.abort(), 10);
                    await new Promise((_r, rej) => callReq.signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true }));
                    return { stopReason: 'aborted', usage, content: [] };
                },
            };
            return new Agent({ provider, tools: [read], system: 'SUB', cwd: scratch, ui: quietUi(), mode: 'ask', isSubagent: true });
        },
    });
    return { parent, seen };
}

test('stop → 继续: stopped sub-agents report their agent_id and are resumed with their own conversation', async () => {
    const { parent, seen } = harness();
    await parent.send('并行做两题').catch(() => { });
    assert.equal(seen.freshStarts, 2);
    // 1) 两个 Task 的结果：仍以 "Interrupted by user." 开头（步骤统计 / 压缩保护按前缀认），但带上 agent_id 和续跑方法
    const results = parent.messages.flatMap(m => Array.isArray(m.content) ? m.content : []).filter(b => b.type === 'tool_result' && ['p1', 'p2'].includes(b.tool_use_id));
    assert.equal(results.length, 2);
    for (const r of results) {
        const t = typeof r.content === 'string' ? r.content : JSON.stringify(r.content);
        assert.ok(t.startsWith('Interrupted by user.'), t);
        assert.match(t, /agent_id: "explore-[a-z0-9]+"/);
        assert.match(t, /Task with resume/);
        assert.match(t, /\[Its last message before the stop:\]\n先读附件。/);
        assert.equal(r.is_error, true);
    }
    // 2) 打断记录：给你看的说明里讲清进度保留；给模型的提醒里列出两个 agent_id
    const interrupt = parent.messages.filter(m => m.kind === 'interrupt').pop();
    assert.ok(interrupt);
    assert.match(interrupt.summary, /2 个子 Agent 的进度已保留，说「继续」会从断点接着做/);
    assert.equal(interrupt.content[0].text, '[Request interrupted by user]');
    assert.match(interrupt.content[1].text, /^<system-reminder>\nThe user's stop also stopped 2 sub-agent\(s\)/);
    const ids = [...interrupt.content[1].text.matchAll(/agent_id "([^"]+)"/g)].map(m => m[1]);
    assert.equal(new Set(ids).size, 2);
    // 3) 「继续」：续跑的是原来那两个子 Agent（对话里还有原题和读过的附件），不是从头重派
    await parent.send('继续');
    assert.deepEqual(seen.idsFromReminder.sort(), [...new Set(ids)].sort());
    assert.equal(seen.freshStarts, 2, 'no fresh re-dispatch');
    assert.equal(seen.resumedMessages.length, 2);
    for (const seenText of seen.resumedMessages) {
        assert.match(seenText, /解题[AB]/, 'resumed sub-agent still has its original task');
        assert.match(seenText, /题目附件内容/, 'and the file it already read');
        assert.match(seenText, /继续/);
    }
    const resumedResults = parent.messages.flatMap(m => Array.isArray(m.content) ? m.content : []).filter(b => b.type === 'tool_result' && /^r\d$/.test(b.tool_use_id));
    assert.equal(resumedResults.length, 2);
    for (const r of resumedResults) {
        assert.notEqual(r.is_error, true);
        assert.match(String(r.content), /子任务完成/);
    }
});

test('resuming a sub-agent that is still winding down after a stop waits for it instead of failing', async () => {
    const quiet = quietUi();
    const parent = new Agent({
        provider: { r: R, call: async () => ({ stopReason: 'end_turn', usage, content: [] }) },
        tools: [], system: 'S', cwd: scratch, ui: quiet, mode: 'ask',
        makeSubagent: () => new Agent({ provider: { r: SUB_R, call: async () => ({ stopReason: 'end_turn', usage, content: [{ type: 'text', text: '续上了' }] }) }, tools: [], system: 'SUB', cwd: scratch, ui: quiet, mode: 'ask', isSubagent: true }),
    });
    const ac = new AbortController();
    ac.abort();
    let settle;
    const entry = {
        id: 'explore-wind', callId: 'old', type: 'explore', description: '题C', background: false, status: 'running', started: Date.now() - 5000,
        abort: ac, settled: new Promise(r => { settle = r; }),
        agent: { messages: [{ role: 'user', content: [{ type: 'text', text: '解题C' }] }], archived: [] },
    };
    parent.subagents.set(entry.id, entry);
    setTimeout(() => { entry.status = 'stopped'; entry.abort = undefined; settle(); }, 60);
    const r = await parent.runSubagent({ prompt: '继续', description: '续跑', resume: 'explore-wind' }, new AbortController().signal, { id: 'c-new' });
    assert.equal(r.status, 'done');
    assert.match(r.text, /续上了/);
    // 真正还在后台跑（没有被停止）的子 Agent 仍然拒绝续跑
    parent.subagents.set('explore-live', { ...entry, id: 'explore-live', status: 'running', abort: new AbortController(), background: true });
    await assert.rejects(parent.runSubagent({ prompt: 'x', description: 'y', resume: 'explore-live' }, new AbortController().signal, { id: 'c2' }), /still running in the background/);
});

test('interruptedSubagentText keeps the "Interrupted by user." prefix and lists what was salvaged', () => {
    const now = 1_000_000;
    const t = interruptedSubagentText({
        id: 'reverse-ab12', type: 'reverse', description: 'BG group 5', started: now - 412_000, finished: now,
        salvagedFlags: ['flag{abc}'], salvagedNotes: ['[finding/open] key is 0x1337'], salvagedFiles: ['solve.py'], result: 'x'.repeat(900),
    }, now);
    assert.ok(t.startsWith('Interrupted by user. The sub-agent "BG group 5" (reverse) was stopped after ~412s.'));
    assert.match(t, /- flag\{abc\}/);
    assert.match(t, /key is 0x1337/);
    assert.match(t, /solve\.py/);
    assert.match(t, /x{600}…/, 'long last message is clipped');
    assert.match(t, /agent_id: "reverse-ab12".+resume: "reverse-ab12"/);
    assert.equal(interruptedSubagentText({ id: 'a-1', description: 'd' }, now).split('\n\n').length, 2, 'nothing salvaged → just the stop line and the resume hint');
});

test('resumableSubagentsNote lists every id and caps the detailed list', () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ id: `misc-${i}`, type: 'misc', description: `题 ${i}`, started: 0, finished: 1000 }));
    const note = resumableSubagentsNote(many, 1000);
    assert.match(note, /stopped 30 sub-agent\(s\)/);
    assert.equal((note.match(/^- agent_id "/gm) ?? []).length, 24);
    assert.match(note, /…and 6 more: misc-24, misc-25, misc-26, misc-27, misc-28, misc-29/);
    assert.match(note, /Task resume: "<agent_id>"/);
});

test('stop summary tells the user the sub-agents kept their progress', () => {
    const t = newStepTally();
    t.cut = 2;
    assert.equal(stopSummary(t, 0, 2), '已打断：这一轮还没有做完的步骤；没有改动文件；2 个进行中的步骤被中途停下；2 个子 Agent 的进度已保留，说「继续」会从断点接着做。');
    assert.equal(stopSummary(t, 0), '已打断：这一轮还没有做完的步骤；没有改动文件；2 个进行中的步骤被中途停下。', 'unchanged without sub-agents');
    assert.equal(stopSummary(undefined), '已打断');
});

test('compaction transcript keeps the resumable agent ids of an interrupt', () => {
    const msgs = [
        { role: 'user', content: [{ type: 'text', text: '并行做题' }] },
        { role: 'user', kind: 'interrupt', summary: '已打断', content: [{ type: 'text', text: '[Request interrupted by user]' }, { type: 'text', text: '<system-reminder>\n- agent_id "misc-aa11" — 题A\n- agent_id "reverse-bb22" — 题B\n</system-reminder>' }] },
        { role: 'user', kind: 'interrupt', summary: '已打断', content: [{ type: 'text', text: '[Request interrupted by user]' }] },
    ];
    const out = serializeTranscript(msgs);
    assert.match(out, /\[The user interrupted the response; stopped sub-agents that can be resumed with Task resume: misc-aa11, reverse-bb22\]/);
    assert.match(out, /\[The user interrupted the response\]/);
});

test('a background sub-agent stopped by the user tells the model it can be resumed', () => {
    const a = new Agent({ provider: { r: R, call: async () => ({}) }, tools: [], system: 'S', cwd: scratch, ui: quietUi(), mode: 'ask' });
    a.backgroundFinished({ id: 'web-cc33', description: '题D', status: 'stopped', started: 0, finished: 1000 }, { id: 'c', input: {} }, new Map());
    assert.match(a.pendingNotes.join('\n'), /agent_id: web-cc33\) was stopped by the user.+Task with resume: "web-cc33"/s);
});

// ───────── 会话标题不露出密钥 ─────────
// 实际使用记录：第一条消息第一行贴了比赛平台令牌（后面是 MCP 配置 JSON 和「冲前十」），侧栏 / 窗口标题 / 会话索引显示的就是令牌。
const TOKEN = 'ctf2_' + 'a1b2c3d4e5f60718293a4b5c6d7e8f90'.repeat(2);
const FIRST_MESSAGE = `${TOKEN}\n\n\n{\n  "mcpServers": {\n    "ctf2-solo": {\n      "type": "http",\n      "url": "https://example.com/mcp"\n    }\n  }\n}\n\n\n冲前十`;

test('session titles skip a leading token / JSON config and mask secrets, ordinary titles are unchanged', async () => {
    const { titleText, titleOf } = await import('../src/session.js');
    assert.equal(titleOf([{ role: 'user', content: [{ type: 'text', text: FIRST_MESSAGE }] }]), '冲前十');
    assert.equal(titleText(`用这个令牌 ${TOKEN} 登录平台然后做题`), '用这个令牌 ‹密钥› 登录平台然后做题');
    assert.equal(titleText(`export CTF2_AGENT_TOKEN=${TOKEN}\n做题`), 'export CTF2_AGENT_TOKEN=‹密钥› 做题');
    assert.equal(titleText('打开 https://h.example.com/api?token=abcdef123456&x=1 看一下'), '打开 https://h.example.com/api?token=‹密钥›&x=1 看一下');
    assert.equal(titleText('sk-' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8 是我的 key，帮我配置'), '‹密钥› 是我的 key，帮我配置');
    assert.equal(titleText(TOKEN), '‹密钥›');
    // 普通消息：和以前一样（前 60 字、空白合成一个空格）
    for (const plain of [
        '帮我看看这个报错：\nTypeError: x is undefined\n  at foo (a.js:1:2)',
        '当前目录下是一个web-pwn的CTF题目现在需要你完成这个题目，他的地址是https://www.ctf-kfc.com/xx',
        'refactor the very_long_function_name_without_digits in utils',
        '修复 20261206-174059 那次构建，版本 2.6.77',
    ])
        assert.equal(titleText(plain), plain.replace(/\s+/g, ' ').slice(0, 60));
    // 一条很长的消息只看开头，不会每次存盘都把整段打码一遍
    const t0 = Date.now();
    for (let i = 0; i < 200; i++)
        titleText('数据 '.repeat(40_000));
    assert.ok(Date.now() - t0 < 2000, 'title extraction stays cheap on huge first messages');
});

test('old sessions whose saved / indexed title is a token show a cleaned title; custom titles stay', async () => {
    const { PATHS } = await import('../src/config.js');
    const { listSessions } = await import('../src/session.js');
    fs.mkdirSync(PATHS.sessions, { recursive: true });
    const write = (id, extra) => {
        const file = path.join(PATHS.sessions, `${id}.json`);
        fs.writeFileSync(file, JSON.stringify({ id, cwd: scratch, created: 1, updated: 2, messages: [{ role: 'user', ts: 1, content: [{ type: 'text', text: FIRST_MESSAGE }] }], ...extra }));
        const st = fs.statSync(file);
        return [`${id}.json`, { mtimeMs: st.mtimeMs, size: st.size, meta: { id, title: extra.title, updated: 2, cwd: scratch, turns: 1 } }];
    };
    const oldTitle = TOKEN.slice(0, 60);
    const index = Object.fromEntries([
        write('20261206-174059-tokn', { title: oldTitle }),
        write('20261206-180000-cust', { title: `我的会话 ${TOKEN.slice(0, 40)}`, customTitle: `我的会话 ${TOKEN.slice(0, 40)}` }),
    ]);
    fs.writeFileSync(path.join(PATHS.home, 'sessions-index.json'), JSON.stringify(index));
    const list = listSessions(scratch, 10);
    const byId = Object.fromEntries(list.map(m => [m.id, m.title]));
    assert.equal(byId['20261206-174059-tokn'], '冲前十', 'recomputed from the messages');
    assert.equal(byId['20261206-180000-cust'], `我的会话 ${TOKEN.slice(0, 40)}`, 'a title the user set is never rewritten');
    assert.ok(!JSON.stringify(list).includes(oldTitle));
});
