// 2.6.26：模型在 WSL 里跑 Linux 工具，输出里是 Linux 路径（/mnt/c/Users/…、/tmp/extracted/…、/home/…），
// 再把这些路径交给 solo 的文件工具（Read / Glob / Grep / Edit / Write 在 Windows 这边运行）——以前一律变成 C:\mnt\c\… / C:\tmp\… 找不到。
// 这里把它们换成 Windows 上真正对应的位置。只用于本机 Windows（SSH 远程上的 /tmp 本来就是对的）。
// 规矩：① 字面路径（C:\tmp\…）存在就不动；② 绝不为了这个去启动 WSL——默认发行版没在运行就不碰 \\wsl.localhost 共享
// （resolve 是同步调用，碰一个停着的发行版会把它拉起来、卡住几秒）；③ 对不上就保持原样（报错信息和以前一样）。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseWslList } from './wsl-env.js';

let lastWslUse = 0;
/** Bash 工具跑了 wsl 命令时记一下：新建 /tmp/… 文件时两边都有 /tmp，最近用过 WSL 就认为指的是 WSL 里的 */
export function noteWslUse(now = Date.now()) {
    lastWslUse = now;
}
const RECENT_MS = 10 * 60_000;
let stateCache = null;
/** 默认发行版名字（只有在运行时才返回；结果缓存 15 秒） */
function runningDefaultDistro(now = Date.now()) {
    if (stateCache && now - stateCache.at < 15_000)
        return stateCache.name;
    let name = null;
    try {
        const r = spawnSync('wsl.exe', ['-l', '-v'], { encoding: 'utf8', timeout: 3000, windowsHide: true, env: { ...process.env, WSL_UTF8: '1' } });
        const def = parseWslList(r.stdout ?? '').find(d => d.isDefault);
        if (def && /^running$/i.test(def.state))
            name = def.name;
    }
    catch { }
    stateCache = { at: now, name };
    return name;
}
/** 显示给模型时：WSL 共享路径（\\wsl.localhost\<发行版>\… 或 //wsl$/…）写回 Linux 路径——模型拿去给 wsl 里的命令或文件工具都能用 */
export function wslFriendly(p) {
    const m = String(p ?? '').match(/^[\\/]{2}wsl(?:\.localhost|\$)[\\/][^\\/]+(?:[\\/](.*))?$/i);
    return m ? `/${(m[1] ?? '').replace(/\\/g, '/')}` : p;
}
/**
 * POSIX 风格的绝对路径 → Windows 上对应的路径；不需要 / 对不上时返回 null（调用方照旧处理）。
 * deps 用于测试：existsSync、wslDistro()（运行中的默认发行版或 null）、tmpdir、now
 */
export function wslAwarePath(p, cwd, deps = {}) {
    const exists = deps.existsSync ?? fs.existsSync;
    const s = String(p ?? '');
    const mnt = s.match(/^\/mnt\/([a-zA-Z])(?:\/(.*))?$/);
    if (mnt)
        return `${mnt[1].toUpperCase()}:\\${(mnt[2] ?? '').replace(/\//g, '\\')}`;
    if (!s.startsWith('/') || s.startsWith('//') || /^\/[a-zA-Z](?:\/|$)/.test(s))
        return null;
    if (exists(path.resolve(cwd, s)))
        return null;
    const rest = s.replace(/^\/+/, '').replace(/\/+$/, '');
    const parentExists = (q) => exists(path.dirname(q));
    const recentWsl = (deps.now ?? Date.now()) - (deps.lastWslUse ?? lastWslUse) < RECENT_MS;
    // Git Bash 里 /tmp 就是 Windows 的临时目录
    const gitTmp = s === '/tmp' || s.startsWith('/tmp/') ? path.join(deps.tmpdir ?? os.tmpdir(), rest.slice(3)) : null;
    // 两边都有同名文件时：最近用过 WSL 就先认 WSL 里的（路径多半是从 wsl 命令的输出里拿来的）
    if (gitTmp && !recentWsl && exists(gitTmp))
        return gitTmp;
    const distro = (deps.wslDistro ?? runningDefaultDistro)();
    const wslPath = distro ? `\\\\wsl.localhost\\${distro}\\${rest.replace(/\//g, '\\')}` : null;
    if (wslPath && exists(wslPath))
        return wslPath;
    if (gitTmp && exists(gitTmp))
        return gitTmp;
    // 还不存在的目标（Write 新文件）：看哪边有上级目录
    const wslParent = wslPath && parentExists(wslPath);
    const gitParent = gitTmp && parentExists(gitTmp);
    if (wslParent && (!gitParent || recentWsl))
        return wslPath;
    if (gitParent)
        return gitTmp;
    return null;
}
