// Count logical file bytes, including ignored files and user data. Never read
// file contents or walk a junction into another project.
import { existsSync } from 'node:fs';
import { lstat, readdir } from 'node:fs/promises';
import path from 'node:path';

export const WORKSPACE_LIMIT = 1_000_000_000;

export function workspaceRoot(appDir) {
    const base = path.resolve(appDir);
    const outer = path.resolve(base, '../..');
    return path.basename(base) === 'app' && path.basename(path.dirname(base)) === 'resources'
        && existsSync(path.join(outer, 'JANUS.exe')) ? outer : base;
}

export async function measureWorkspace(root, { signal } = {}) {
    const folders = [root];
    let files = 0, bytes = 0, links = 0;
    while (folders.length) {
        signal?.throwIfAborted();
        const dir = folders.pop();
        let names;
        try { names = await readdir(dir); }
        catch (error) {
            if (dir !== root && error.code === 'ENOENT') continue;
            throw error;
        }
        for (let i = 0; i < names.length; i += 32) {
            signal?.throwIfAborted();
            await Promise.all(names.slice(i, i + 32).map(async name => {
                const file = path.join(dir, name);
                let stat;
                try { stat = await lstat(file); }
                catch (error) {
                    // A browser cache entry can disappear between readdir and lstat.
                    if (error.code === 'ENOENT') return;
                    throw error;
                }
                if (stat.isSymbolicLink()) links++;
                else if (stat.isDirectory()) folders.push(file);
                else if (stat.isFile()) { bytes += stat.size; files++; }
            }));
        }
    }
    return workspaceUsage(bytes, files, links);
}

export function workspaceUsage(bytes, files = 0, links = 0) {
    return { bytes, files, links, limit: WORKSPACE_LIMIT, remaining: WORKSPACE_LIMIT - bytes,
        ok: bytes <= WORKSPACE_LIMIT };
}

// One scan per import. The caller charges staged bytes before writing, including metadata.
export async function workspaceAllowance(root, dest) {
    const relative = path.relative(root, dest);
    if (path.isAbsolute(relative) || relative === '..' || relative.startsWith('..' + path.sep))
        return () => {};
    let { remaining } = await measureWorkspace(root);
    return bytes => {
        if (bytes > remaining) throw new Error('安装将超过 JANUS 目录的 1 GB 上限，请先检查目录体积。');
        remaining -= bytes;
    };
}
