// 0.85：~/.solo/tmp 自动清理。这里放的是：
//   cmd-*.sh      Git Bash 跑命令用的一次性脚本，本该 60 秒后删，solo 提前退出就会留下
//   bg-*.log      后台命令的输出日志
//   solo-out-*.txt 太长的命令输出（工具结果里给了路径，模型需要时再读）
//   web-*         WebFetch 抓到的二进制内容（PDF、压缩包等，0.99.33）
// 之前没人清理，用户机器上攒到了 194MB / 400 多个文件。
// 规则：只清顶层文件（目录可能是别的功能的工作区，不碰）；脚本超过 1 小时、其余超过 7 天（和 tool-output 的保留期一致）才删；
// 正被占用的（例如还在跑的后台命令日志，Windows 上删不掉）跳过。
import fs from 'node:fs';
import path from 'node:path';
import { PATHS } from './config.js';
const HOUR = 3600_000;
export const SCRIPT_AGE = HOUR;
export const FILE_AGE = 7 * 24 * HOUR;
export function sweepTmp({ dir = PATHS.tmp, sessionsDir = dir === PATHS.tmp ? PATHS.sessions : undefined, now = Date.now(), scriptAge = SCRIPT_AGE, fileAge = FILE_AGE } = {}) {
    const out = { removed: 0, bytes: 0, kept: 0 };
    let names;
    try {
        names = fs.readdirSync(dir);
    }
    catch {
        names = [];
    }
    for (const name of names) {
        const p = path.join(dir, name);
        let st;
        try {
            st = fs.lstatSync(p);
        }
        catch {
            continue;
        }
        if (!st.isFile()) {
            out.kept++;
            continue;
        }
        const limit = /^cmd-.*\.sh$/i.test(name) ? scriptAge : fileAge;
        if (now - st.mtimeMs <= limit) {
            out.kept++;
            continue;
        }
        try {
            fs.rmSync(p, { force: true });
            out.removed++;
            out.bytes += st.size;
        }
        catch {
            out.kept++;
        }
    }
    // 2.2.0：顺手清理 ~/.solo/sessions 下因异常退出遗留超过 1 小时的原子写临时文件（*.json.*.tmp），避免占满几十 MB 磁盘
    if (sessionsDir) {
        let sNames = [];
        try { sNames = fs.readdirSync(sessionsDir); } catch { }
        for (const name of sNames) {
            if (!/\.json\.\d+\.tmp$/i.test(name)) continue;
            const p = path.join(sessionsDir, name);
            let st;
            try { st = fs.lstatSync(p); } catch { continue; }
            if (!st.isFile() || now - st.mtimeMs <= scriptAge) continue;
            try {
                fs.rmSync(p, { force: true });
                out.removed++;
                out.bytes += st.size;
            }
            catch { }
        }
    }
    return out;
}
