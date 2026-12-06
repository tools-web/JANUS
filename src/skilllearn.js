// 0.16.0 经验沉淀：把当前会话里行之有效的做法提炼成一个可复用的 Skill，写到 ~/.solo/skills/learned-<slug>/SKILL.md，
// 下次同类任务自动带上。参考 SkillOS / MUSE-Autoskill（从轨迹里提炼技能、同名合并）。
// 由 /learn 手动触发（用户发起 = 用户认可）；提炼用一次模型调用，默认用子 Agent 模型（便宜）。
import fs from 'node:fs';
import path from 'node:path';
import { PATHS } from './config.js';
import { serializeTranscript, fitTranscript } from './context.js';
import { draftHasSecrets } from './prompt-enhance.js';
const LEARN_DIR = path.join(PATHS.home, 'skills');
export const LEARN_SYSTEM = `You turn one agent session into a reusable SKILL.md: a short, general playbook for the KIND of task that was just solved, so a future agent facing a similar task does it faster.
Write a general method, not a transcript. Keep what transfers (the approach, the order of steps, the tools/commands that worked, the pitfalls and how they were avoided) and DROP everything specific to this one instance: this challenge's flag, file names, paths, hosts, values, and any secrets. Never put a flag or a credential in a skill.
If the session did not actually establish a reusable method (it failed, or it was trivial or one-off), reply with exactly NO_SKILL and nothing else.
Otherwise reply with a complete SKILL.md and nothing else, in this exact shape:
---
name: <short-kebab-case-slug>
description: <one line: when a future agent should use this skill — the kind of task it fits>
---
# <Title>

<2-6 short sections or bullet lists: the method, the commands/tools that worked, the pitfalls to avoid. Imperative voice. No reference to "this session". Under ~250 lines.>`;
const slugify = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'skill';
/** 从模型回复里取出 SKILL.md 的 name / description / 正文（兼容 CRLF 与前导说明文字，并拦截密钥泄漏） */
export function parseSkillMd(text) {
    let t = String(text || '').replace(/\r\n/g, '\n').trim();
    t = t.replace(/^```(?:markdown|md|yaml)?\n?/, '').replace(/\n?```$/, '').trim();
    if (/^NO_SKILL\b/.test(t))
        return { none: true };
    const fmStart = t.indexOf('---\n');
    if (fmStart > 0 && fmStart < 200)
        t = t.slice(fmStart);
    const fm = t.match(/^---\s*\n([\s\S]*?)\n---\s*\n([\s\S]*)$/);
    if (!fm)
        return { error: 'no frontmatter' };
    const meta = {};
    for (const line of fm[1].split('\n')) {
        const m = line.match(/^(\w+):\s*(.*)$/);
        if (m)
            meta[m[1]] = m[2].trim().replace(/^["']|["']$/g, '');
    }
    const body = fm[2].trim();
    if (!meta.name || !body)
        return { error: 'missing name or body' };
    if (draftHasSecrets(`${meta.description || ''}\n${body}`))
        return { error: 'detected secret/credential in generated skill' };
    return { name: meta.name, description: meta.description || '', body, full: `---\nname: ${meta.name}\ndescription: ${meta.description || ''}\n---\n\n${body}\n` };
}
/**
 * 提炼并写入一个 learned skill。name 可选（覆盖模型给的名字 / 指定合并到哪个）。
 * 返回 { skipped } | { name, path, merged }。
 */
export async function learnSkill(provider, messages, name, signal) {
    const transcript = fitTranscript(serializeTranscript(messages), 60_000);
    const want = name ? `The user suggests naming it "${name}".` : '';
    const res = await provider.call({ oneShot: true,
        system: LEARN_SYSTEM,
        messages: [{ role: 'user', content: [{ type: 'text', text: `${want}\n\nSession transcript:\n<transcript>\n${transcript}\n</transcript>\n\nWrite the SKILL.md, or NO_SKILL.` }] }],
        tools: [],
        signal: signal ?? new AbortController().signal,
        noServerTools: true,
    }, { onText() { }, onThinking() { }, onRetry() { } });
    const text = res.content.filter(b => b.type === 'text').map(b => b.text).join('\n');
    const parsed = parseSkillMd(text);
    if (parsed.none)
        return { skipped: 'no reusable method', usage: res.usage };
    if (parsed.error)
        return { skipped: parsed.error, usage: res.usage };
    const slug = slugify(name || parsed.name);
    const dir = path.join(LEARN_DIR, `learned-${slug}`);
    const merged = fs.existsSync(path.join(dir, 'SKILL.md'));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'SKILL.md'), parsed.full);
    return { name: parsed.name, description: parsed.description, path: path.join(dir, 'SKILL.md'), merged, usage: res.usage };
}
