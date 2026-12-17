// 远程（SSH）会话里也能用你的电脑：读写本机文件、在本机运行命令，需要时再把本机文件传到服务器（或从服务器取回）。
// 工作目录仍是服务器；这些工具名字都带 Local 前缀（传文件是 Transfer），模型不会和服务器上的 Read、Bash 搞混。
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PATHS } from '../config.js';
import { localHost } from '../host.js';
import { sensitivePath } from '../sensitive.js';
import { makeFileTools } from './files.js';
import { makeShellTool } from './bash.js';
const MAX_FILES = 5000;
/** 上传超过这个大小（MB，config.json 的 uploadLimitMB）要用户明确要求才传：大文件默认留在本机就地处理 */
const uploadLimit = (cfg) => (Number(cfg.uploadLimitMB) > 0 ? Number(cfg.uploadLimitMB) : 50) * 1024 * 1024;
export function fmtSize(n) {
    if (n >= 1024 ** 3)
        return `${(n / 1024 ** 3).toFixed(2)} GB`;
    if (n >= 1024 ** 2)
        return `${(n / 1024 ** 2).toFixed(1)} MB`;
    if (n >= 1024)
        return `${(n / 1024).toFixed(1)} KB`;
    return `${n} B`;
}
/** 本机这边的起始目录：config.json 里的 localDir（存在才用），否则是用户主目录 */
export function localDirFor(cfg) {
    const d = String(cfg.localDir ?? '').trim();
    if (d) {
        const abs = path.resolve(d.replace(/^~(?=$|[\\/])/, os.homedir()));
        try {
            if (fs.statSync(abs).isDirectory())
                return abs;
        }
        catch { }
    }
    return os.homedir();
}
const sensitiveLocal = (p) => sensitivePath(p, PATHS.home);
/** 把一个本机工具改名、固定本机目录；不记入撤销（撤销只还原服务器上的文件） */
function onLocal(tool, name, cwd, prefix) {
    const t = {
        ...tool,
        name,
        description: `${prefix}\n${tool.description.replace(/(?<!^)\b(Read|Edit|Write)\b/g, 'Local$1')}`,
        local: true,
        run: (input, ctx) => tool.run(input, { ...ctx, cwd, recordChange: () => { } }),
    };
    delete t.paths; // 路径是本机的，不能拿去和服务器上的项目目录比较、也不去服务器上找 SOLO.md
    if (tool.label)
        t.label = (i) => tool.label(i, cwd);
    if (tool.ruleArg)
        t.ruleArg = (i) => tool.ruleArg(i, cwd);
    return t;
}
/** 远程会话额外的本机工具：LocalRead / LocalEdit / LocalWrite / Local<Shell> / Transfer */
export function makeLocalTools(remote, cfg) {
    const L = localHost(cfg.shell);
    const cwd = localDirFor(cfg);
    const os_ = L.platform === 'win32' ? 'Windows' : L.platform === 'darwin' ? 'macOS' : 'Linux';
    const where = `Runs on the user's OWN computer (${os_}), not on the server ${remote.label}. Relative paths start from ${cwd}; absolute ${os_} paths work too.`;
    const [Read, Edit, Write] = makeFileTools(L, []);
    const fileSensitive = (i) => sensitiveLocal(L.resolve(cwd, String(i?.file_path ?? '')));
    const LocalRead = { ...onLocal(Read, 'LocalRead', cwd, where), sensitive: fileSensitive };
    const LocalEdit = { ...onLocal(Edit, 'LocalEdit', cwd, where), sensitive: fileSensitive };
    const LocalWrite = { ...onLocal(Write, 'LocalWrite', cwd, where), sensitive: fileSensitive };
    const shell = makeShellTool(L, cwd, { localUtilities: false });
    const LocalShell = onLocal(shell, `Local${shell.name}`, cwd, `${where} Use it to work on the user's local files IN PLACE with the programs installed on their computer — especially large files (disk images, captures, datasets, archives), which must be analyzed here rather than uploaded to the server. For disk and memory images prefer the mcp__forensics__ tools when available. Check what is installed first (e.g. where or which python, 7z, strings); for long analyses use run_in_background. Background processes started here stop when solo exits.`);
    return [LocalRead, LocalEdit, LocalWrite, LocalShell, makeTransferTool(remote, L, cwd, cfg)];
}
// ───────────────────────── Transfer ─────────────────────────
function makeTransferTool(remote, L, localCwd, cfg) {
    const limit = uploadLimit(cfg);
    const resolveLocal = (p) => L.resolve(localCwd, String(p));
    return {
        name: 'Transfer',
        description: `Copy files between the user's own computer and the server ${remote.label} over SFTP (streamed, fine for large files).
- Transfers are slow. Large local files stay on the user's computer: analyze them there with LocalRead and the Local shell tool, never upload them to process on the server. Upload only small things the server really needs (a script, an extracted result, a few small files).
- Uploads larger than ${Math.round(limit / 1024 / 1024)} MB are refused unless the user explicitly asked to upload that file to the server; only then set user_asked_upload to true.
- direction "upload": local_path on the user's computer → remote_path on the server.
- direction "download": remote_path on the server → local_path on the user's computer.
- local_path: absolute, or relative to ${localCwd}. remote_path: absolute, or relative to the server working directory.
- If remote_path is omitted on upload, the file goes to ~/solo-uploads/<name> on the server. If local_path is omitted on download, it goes to ${localCwd}/<name>. If the destination is an existing directory, the file is put inside it.
- Directories are copied recursively. A destination file with the same size and modification time is skipped (already transferred); set overwrite to copy anyway.`,
        schema: {
            type: 'object',
            properties: {
                direction: { type: 'string', enum: ['upload', 'download'] },
                local_path: { type: 'string', description: 'Path on the user\'s computer' },
                remote_path: { type: 'string', description: 'Path on the server' },
                overwrite: { type: 'boolean', description: 'Copy even if an identical-looking file is already there' },
                user_asked_upload: { type: 'boolean', description: 'Set only when the user explicitly asked to upload this large file/folder to the server' },
            },
            required: ['direction'],
        },
        local: true,
        label: (i) => i.direction === 'download' ? `下载 ${i.remote_path ?? ''} → 本机${i.local_path ? ` ${i.local_path}` : ''}` : `上传 ${i.local_path ?? ''} → 服务器${i.remote_path ? ` ${i.remote_path}` : ''}`,
        ruleArg: (i) => `${i.direction} ${i.local_path ?? ''} ${i.remote_path ?? ''}`.trim(),
        sensitive: (i) => (i?.local_path ? sensitiveLocal(resolveLocal(i.local_path)) : undefined),
        async run(input, ctx) {
            const up = input.direction === 'upload';
            if (!up && input.direction !== 'download')
                throw new Error('direction must be "upload" or "download"');
            const sftp = await remote.sftp();
            const rp = remote.path;
            const jobs = [];
            const add = (src, dst, size, mtimeMs) => {
                if (jobs.length >= MAX_FILES)
                    throw new Error(`More than ${MAX_FILES} files. Compress the folder first (LocalBash/server shell), then transfer the archive.`);
                jobs.push({ src, dst, size, mtimeMs });
            };
            let from, to;
            if (up) {
                if (!input.local_path)
                    throw new Error('local_path is required for upload');
                from = resolveLocal(input.local_path);
                const st = await fsp.stat(from).catch(() => null);
                if (!st)
                    throw new Error(`Local file does not exist: ${from}`);
                to = input.remote_path ? remote.resolve(ctx.cwd, String(input.remote_path)) : rp.join(remote.home, 'solo-uploads', path.basename(from));
                if (st.isFile() && (String(input.remote_path ?? '').endsWith('/') || (await remote.stat(to))?.isDir))
                    to = rp.join(to, path.basename(from));
                if (st.isDirectory()) {
                    const walk = async (dir, rel) => {
                        for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
                            const abs = path.join(dir, e.name);
                            const r = rel ? `${rel}/${e.name}` : e.name;
                            if (e.isDirectory())
                                await walk(abs, r);
                            else if (e.isFile()) {
                                const s = await fsp.stat(abs);
                                add(abs, rp.join(to, r), s.size, s.mtimeMs);
                            }
                        }
                    };
                    await walk(from, '');
                }
                else
                    add(from, to, st.size, st.mtimeMs);
            }
            else {
                if (!input.remote_path)
                    throw new Error('remote_path is required for download');
                from = remote.resolve(ctx.cwd, String(input.remote_path));
                const st = await remote.stat(from);
                if (!st)
                    throw new Error(`File does not exist on the server: ${from}`);
                to = input.local_path ? resolveLocal(input.local_path) : path.join(localCwd, rp.basename(from));
                if (st.isFile && (/[\\/]$/.test(String(input.local_path ?? '')) || (await L.stat(to))?.isDir))
                    to = path.join(to, rp.basename(from));
                if (st.isDir) {
                    const walk = async (dir, rel) => {
                        for (const e of await remote.readdir(dir)) {
                            const abs = rp.join(dir, e.name);
                            const local = rel ? path.join(rel, e.name) : e.name;
                            if (e.isDir)
                                await walk(abs, local);
                            else {
                                const s = await remote.stat(abs);
                                if (s?.isFile)
                                    add(abs, path.join(to, local), s.size, s.mtimeMs);
                            }
                        }
                    };
                    await walk(from, '');
                }
                else
                    add(from, to, st.size, st.mtimeMs);
            }
            const total = jobs.reduce((n, j) => n + j.size, 0);
            if (up && total > limit && input.user_asked_upload !== true)
                throw new Error(`Not uploaded: ${from} is ${fmtSize(total)}, too large to send to the server (limit ${fmtSize(limit)}; transfers are slow). Keep it on the user's computer and analyze it there in place with the Local shell tool and LocalRead (use the programs installed locally; run long jobs with run_in_background). Upload only small results the server needs. Upload this file only if the user explicitly asks — then retry with user_asked_upload: true.`);
            ctx.ui.toolProgress(`${up ? '上传' : '下载'} ${jobs.length} 个文件，共 ${fmtSize(total)}\n`);
            let done = 0, copied = 0, skipped = 0, bytes = 0;
            const lines = [];
            for (const j of jobs) {
                if (ctx.signal?.aborted)
                    throw new Error(`Interrupted after ${copied} file(s).`);
                const dst = up ? await remote.stat(j.dst) : await L.stat(j.dst);
                if (!input.overwrite && dst?.isFile && dst.size === j.size && Math.abs(dst.mtimeMs - j.mtimeMs) < 2000) {
                    skipped++;
                    done += j.size;
                    if (lines.length < 20)
                        lines.push(`= ${j.dst} (already there, ${fmtSize(j.size)})`);
                    continue;
                }
                if (up)
                    await remote.mkdirp(rp.dirname(j.dst));
                else
                    await fsp.mkdir(path.dirname(j.dst), { recursive: true });
                let shown = 0;
                const step = (sent) => {
                    const pct = Math.floor(((done + sent) / Math.max(total, 1)) * 100);
                    if (total > 20 * 1024 * 1024 && pct >= shown + 10) {
                        shown = pct - (pct % 10);
                        ctx.ui.toolProgress(`${shown}%  ${fmtSize(done + sent)} / ${fmtSize(total)}\n`);
                    }
                };
                shown = Math.floor((done / Math.max(total, 1)) * 100);
                await new Promise((resolve, reject) => {
                    const cb = (e) => (e ? reject(new Error(`${j.src}: ${e.message}`)) : resolve());
                    if (up)
                        sftp.fastPut(j.src, j.dst, { step }, cb);
                    else
                        sftp.fastGet(j.src, j.dst, { step }, cb);
                });
                // 目标文件的修改时间和源文件一致：下次再传同一个文件就能跳过
                const t = new Date(j.mtimeMs);
                if (up)
                    await new Promise(r => sftp.utimes(j.dst, t, t, () => r()));
                else
                    await fsp.utimes(j.dst, new Date(), t).catch(() => { });
                done += j.size;
                bytes += j.size;
                copied++;
                if (lines.length < 20)
                    lines.push(`${up ? '↑' : '↓'} ${j.dst} (${fmtSize(j.size)})`);
            }
            if (jobs.length > lines.length)
                lines.push(`… and ${jobs.length - lines.length} more`);
            const head = `${up ? `Uploaded to the server ${remote.label}` : 'Downloaded to the user\'s computer'}: ${copied} file(s), ${fmtSize(bytes)}${skipped ? `; ${skipped} skipped (already there)` : ''}.\n${up ? 'Server' : 'Local'} path: ${to}`;
            return {
                content: `${head}\n${lines.join('\n')}`,
                display: `${copied} 个文件 ${fmtSize(bytes)}${skipped ? `，${skipped} 个已存在跳过` : ''}`,
            };
        },
    };
}
