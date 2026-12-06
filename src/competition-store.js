import fs from 'node:fs';
import path from 'node:path';
import { PATHS } from './config.js';
import { renameSyncRetry } from './fsretry.js';

const directory = path.join(PATHS.home, 'competitions');
const fileFor = id => {
    if (!/^[A-Za-z0-9_-]+$/.test(id))
        throw new Error('比赛会话 ID 无效');
    return path.join(directory, `${id}.json`);
};

export function loadCompetition(id) {
    try {
        return JSON.parse(fs.readFileSync(fileFor(id), 'utf8'));
    }
    catch (error) {
        if (error.code === 'ENOENT')
            return null;
        throw error;
    }
}

export function saveCompetition(id, state) {
    const file = fileFor(id);
    fs.mkdirSync(directory, { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state));
    renameSyncRetry(tmp, file); // Windows 上目标被别的进程开着读时 rename 覆盖会瞬时报 EPERM
}
