// 0.16.0 Notes 工具：维护侦查笔记本（见 src/notes.js）。只能增加条目、改状态，不能整份重写或删除。
import { NOTE_KINDS, NOTE_STATUS, applyNoteOps, renderNotes } from '../notes.js';
export const NotesTool = {
    name: 'Notes',
    description: `Keep a structured notebook of what you have learned in this task: the goal, confirmed facts with evidence, hypotheses to test, approaches ruled out (and why), and flag candidates. It survives context compaction verbatim, so it is how you remember across a long investigation (CTF challenges, forensics on big images, debugging).
- Use it for multi-step investigations. Add a note as soon as you learn something that matters later: an exact value, offset, path, credential format, a file type, what a tool showed. Put the proof in evidence (command, file, offset, hash).
- Record each idea you are about to test as a hypothesis; when it is settled, update its status to confirmed or ruled_out with the reason. Before trying something new, check "Ruled out" so you don't repeat a dead end.
- Add every candidate flag as kind "flag"; set it to confirmed only after verifying it (format, re-deriving it from the raw data, or the checker accepting it).
- When you finish a question, record its final answer as kind "answer" (set confirmed once you are sure); for a CTF a "flag" already counts as the answer.
- "answer" / "flag" are only for a real result. If you could not get the flag or the answer, do NOT write an "answer" saying it is unsolved: record what you established as facts (with evidence) and the next idea as a hypothesis. The board shows a CTF topic without a real flag as "approach" (how far you got), never as solved.
- When one session covers several questions or problems (e.g. the user pasted 10 tasks), set "topic" to a short name of the question on every note about it — goal, facts, evidence and the answer. The evidence board groups by topic, so each question gets its own block with its answer and the key evidence behind it.
- Several operations can go in one call. Notes are never deleted: correct a wrong note by updating its text or status.
- Record evidence the moment you find it — a key file, an extracted value, a decoded string, a confirmed fact — do NOT wait until the end. The user watches the evidence board fill in live.
- If you are a sub-agent, record what you find here too: your evidence and answers show up on the same board as the main agent's. When you were given a specific question or topic, set "topic" to it so your notes land in the right place.
- Use TodoWrite for what is left to do; Notes is for what you know.`,
    schema: {
        type: 'object',
        properties: {
            ops: {
                type: 'array',
                description: 'Operations to apply, in order',
                items: {
                    type: 'object',
                    properties: {
                        action: { type: 'string', enum: ['add', 'update'] },
                        kind: { type: 'string', enum: NOTE_KINDS, description: 'add only: goal | fact | hypothesis | flag | answer (answer = the final answer to a question)' },
                        topic: { type: 'string', description: 'short name of the question/problem this note belongs to, when the session has several; groups the evidence board' },
                        id: { type: 'string', description: 'update only: the note id shown in the notebook, e.g. "a7f2.1"' },
                        text: { type: 'string', description: 'The note itself (add), or corrected text (update)' },
                        evidence: { type: 'string', description: 'How you know: command, file, offset, output excerpt' },
                        status: { type: 'string', enum: NOTE_STATUS, description: 'open | confirmed | ruled_out (facts start confirmed, others open)' },
                        reason: { type: 'string', description: 'Why it was ruled out or confirmed' },
                    },
                    required: ['action'],
                },
            },
        },
        required: ['ops'],
    },
    readOnly: true,
    label: i => {
        const ops = Array.isArray(i.ops) ? i.ops : [];
        const add = ops.filter(o => (o?.action ?? 'add') === 'add').length;
        const upd = ops.length - add;
        return [add ? `新增 ${add} 条` : '', upd ? `更新 ${upd} 条` : ''].filter(Boolean).join('，');
    },
    async run(input, ctx) {
        if (!ctx.notes)
            throw new Error('Notes are not available here');
        if (!Array.isArray(input.ops) || !input.ops.length)
            throw new Error('ops must be a non-empty array of {action: "add" | "update", ...}');
        // 2.6.60：子 Agent 调用 Notes 新增记录若省略 topic，自动继承该子 Agent 绑定的赛题 topic
        const ops = ctx.defaultTopic
            ? input.ops.map(op => {
                if (!op || typeof op !== 'object')
                    return op;
                const act = op.action ?? (op.id ? 'update' : 'add');
                return act === 'add' && !String(op.topic ?? '').trim()
                    ? { ...op, topic: ctx.defaultTopic }
                    : op;
            })
            : input.ops;
        const r = applyNoteOps(ctx.notes(), ops, ctx.callId);
        if (r.errors.length && !r.added.length && r.errors.length === input.ops.length)
            throw new Error(`Nothing changed: ${r.errors.join('; ')}`);
        ctx.ui.notes?.(r.state);
        const msg = [`Notebook updated${r.added.length ? ` (new ids: ${r.added.join(', ')})` : ''}.`];
        if (r.errors.length)
            msg.push(`Skipped: ${r.errors.join('; ')}`);
        msg.push(`Current notebook:\n${renderNotes(r.state)}`);
        return { content: msg.join('\n'), display: `${r.state.items.length} 条笔记` };
    },
};
