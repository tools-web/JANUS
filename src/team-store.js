import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export const MAX_MESSAGES = 300;
const LIMIT = 128 * 1024;

export function atomicWriteJson(file, data) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
    try {
        fs.writeFileSync(tmp, JSON.stringify(data), 'utf8');
        fs.renameSync(tmp, file);
    } catch (err) {
        try { fs.unlinkSync(tmp); } catch {}
        throw err;
    }
}

// One board writer per session. The checkpoint is replaced *before* retiring the old
// journal. A leftover generation cannot attach to a new team, even with the same task IDs.
export function checkpoint(file, state) {
    const generation = state.tasks.length >= 64 ? randomUUID() : '';
    atomicWriteJson(file, generation ? { ...state, generation } : state);
    const journal = file + '.changes';
    if (fs.existsSync(journal)) {
        try { fs.unlinkSync(journal); } catch { return; }
    }
    if (!generation) return;

    let bytes = 0, seq = 0;
    return (task, message) => {
        if (!task || seq >= 64) return false;
        if (seq && fs.statSync(journal, { throwIfNoEntry: false })?.size !== bytes) return false;
        const { members, updatedAt, autoAdvance } = state;
        const line = JSON.stringify({ generation, seq: ++seq, task, message, members, updatedAt, autoAdvance }) + '\n';
        bytes += Buffer.byteLength(line);
        if (bytes > LIMIT) return false;
        fs.appendFileSync(journal, line);
        return true;
    };
}

export function readBoard(file, warn) {
    const { generation, ...state } = JSON.parse(fs.readFileSync(file, 'utf8'));
    const journal = file + '.changes';
    if (!generation || !fs.existsSync(journal)) return state;
    if (fs.statSync(journal).size > LIMIT) {
        warn();
        return state;
    }
    const tasks = new Map(state.tasks.map(t => [t.id, t]));
    let seq = 0;
    // A newline commits a record. Ignore a torn final append. The next save of a
    // reloaded session always writes a fresh checkpoint before it can append again.
    const lines = fs.readFileSync(journal, 'utf8').split('\n');
    for (let i = 0; i < lines.length - 1; i++) {
        let row;
        try { row = JSON.parse(lines[i]); } catch { warn(); break; }
        if (row?.generation !== generation) continue;
        if (row.seq !== ++seq || !tasks.has(row.task?.id) || !Array.isArray(row.members)) {
            warn();
            break;
        }
        tasks.set(row.task.id, row.task);
        state.members = row.members;
        state.updatedAt = row.updatedAt;
        state.autoAdvance = row.autoAdvance;
        if (row.message) state.messages.push(row.message);
    }
    state.tasks = [...tasks.values()];
    state.messages = state.messages.slice(-MAX_MESSAGES);
    return state;
}
