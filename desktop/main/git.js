// Git 小工具：分支、状态、单文件 diff、提交、工作树。都通过 Host 执行，本机和 SSH 服务器一样用。
import { decodeText } from '../../src/tools/files.js';
import { localHost } from '../../src/host.js';
import { gitSnapshot } from '../../src/prompt.js';
import { diffView } from './transcript.js';
async function runGit(host, cwd, args, timeout = 15_000) {
    try {
        const r = await host.exec('git', args, { cwd, timeout, maxBuffer: 32 * 1024 * 1024 });
        return { ok: r.code === 0, stdout: r.stdout, err: r.stderr.toString('utf8').trim() };
    }
    catch (e) {
        return { ok: false, stdout: Buffer.alloc(0), err: e?.message ?? String(e) };
    }
}
async function git(host, cwd, args, timeout) {
    const { ok, stdout, err } = await runGit(host, cwd, args, timeout);
    return { ok, out: stdout.toString('utf8'), err };
}
/** 当前分支（和系统提示词里的 git 信息共用一次查询） */
export async function branchOf(host, cwd) {
    return (await gitSnapshot(host, cwd)).branch;
}
export async function gitStatus(host, cwd) {
    const top = await git(host, cwd, ['rev-parse', '--show-toplevel'], 8000);
    if (!top.ok)
        return { isRepo: false, files: [] };
    const root = top.out.trim();
    const [b, s] = await Promise.all([
        git(host, cwd, ['rev-parse', '--abbrev-ref', 'HEAD']),
        git(host, cwd, ['status', '--porcelain=v1', '-uall', '--branch', '-z']),
    ]);
    const files = [];
    let ahead = 0;
    let behind = 0;
    const parts = s.out.split('\0').filter(Boolean);
    for (let i = 0; i < parts.length; i++) {
        const p = parts[i];
        if (p.startsWith('## ')) {
            ahead = Number(p.match(/ahead (\d+)/)?.[1] ?? 0);
            behind = Number(p.match(/behind (\d+)/)?.[1] ?? 0);
            continue;
        }
        const code = p.slice(0, 2);
        const file = p.slice(3);
        if (code[0] === 'R' || code[0] === 'C')
            i++; // 重命名后面跟着原路径
        files.push({ path: host.path.join(root, file), status: code.trim() || code });
    }
    return { isRepo: true, branch: b.out.trim(), files, ahead, behind };
}
/** 当前文件相对 HEAD 的 diff（未跟踪文件视为全新增） */
export async function gitFileDiff(host, cwd, abs) {
    const top = (await git(host, cwd, ['rev-parse', '--show-toplevel'])).out.trim();
    const rel = host.path.relative(top, abs).split(host.path.sep).join('/');
    const head = await runGit(host, top, ['show', `HEAD:${rel}`]);
    const before = head.ok ? (decodeText(head.stdout)?.text ?? head.stdout.toString('utf8')) : '';
    let after = '';
    try {
        after = decodeText(await host.readFile(abs))?.text ?? '(二进制文件)';
    }
    catch { }
    return diffView(rel, before, after);
}
/** 给提示词用的改动摘要：状态 + diff（截断） */
export async function diffForMessage(host, cwd) {
    const [st, staged, unstaged, log] = await Promise.all([
        git(host, cwd, ['status', '--short']),
        git(host, cwd, ['diff', '--cached', '--stat', '-p', '--no-color']),
        git(host, cwd, ['diff', '--stat', '-p', '--no-color']),
        git(host, cwd, ['log', '-8', '--pretty=format:%s']),
    ]);
    if (!st.ok)
        throw new Error(st.err || '这个项目不是 Git 仓库');
    const diff = (staged.out + '\n' + unstaged.out).trim();
    return { status: st.out.trim(), diff: diff.length > 40_000 ? diff.slice(0, 40_000) + '\n…(diff truncated)' : diff, log: log.out.trim() };
}
/** 提交全部改动（含未跟踪文件） */
export async function gitCommitAll(host, cwd, message) {
    if (!message.trim())
        throw new Error('提交信息不能为空');
    const add = await git(host, cwd, ['add', '-A']);
    if (!add.ok)
        throw new Error(add.err || 'git add 失败');
    const r = await git(host, cwd, ['commit', '-m', message.trim()], 60_000);
    if (!r.ok)
        throw new Error(r.err || r.out || 'git commit 失败');
    const sha = await git(host, cwd, ['rev-parse', '--short', 'HEAD']);
    return sha.out.trim();
}
/** 在仓库旁边新建一个工作树（新分支），返回它的目录 */
export async function createWorktree(host, cwd, branch) {
    const top = (await git(host, cwd, ['rev-parse', '--show-toplevel'])).out.trim();
    if (!top)
        throw new Error('当前目录不是 Git 仓库');
    const safe = branch.trim().replace(/[^\w./-]/g, '-');
    if (!safe)
        throw new Error('分支名不能为空');
    const P = host.path;
    const dir = P.join(P.dirname(top), `${P.basename(top)}-${safe.replace(/[/\\]/g, '-')}`);
    if (await host.stat(dir))
        throw new Error(`目录已存在：${dir}`);
    const r = await git(host, top, ['worktree', 'add', '-b', safe, dir]);
    if (!r.ok)
        throw new Error(r.err || '创建工作树失败');
    return dir;
}
export async function gitAvailable() {
    const r = await git(localHost(), process.cwd(), ['--version'], 5000);
    return r.ok ? r.out.trim() : null;
}
