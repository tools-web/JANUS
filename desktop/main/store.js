// 桌面端本地存储：偏好设置、文件检查点（重启后仍能撤销）。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { PATHS, readJSON, writeJSON } from '../../src/config.js';
import { renameSyncRetry, sleepSync, TRANSIENT_FS_ERRORS } from '../../src/fsretry.js';
const PREFS_FILE = path.join(PATHS.home, 'desktop.json');
const CP_DIR = path.join(PATHS.home, 'checkpoints');
const DEFAULT_PREFS = {
    theme: 'system',
    fontSize: 15,
    transcriptFont: 'sans',
    width: 'medium',
    motion: 'system',
    view: 'normal',
    workspaceMode: 'work',
    workDomain: 'auto',
    securityScope: '',
    autoWorkflowHint: true,
    updateSource: 'tools-web/JANUS',
    autoCheckUpdate: true,
    groupBy: 'date',
    sendKey: 'enter',
    notify: true,
    confirmClose: true,
    tray: false,
    launchAtLogin: false,
    defaultMode: 'ask',
    web: true,
    browser: true,
    browserShow: true,
    computer: false,
    proxy: 'system',
    editor: 'auto',
    terminalShell: '',
    branchPrefix: 'solo/',
    recentProjects: [],
    panelOpen: true,
    panelWidth: 400,
    sidebarWidth: 232,
    chromeControl: false,
    chromeToken: '',
};
const MODES = ['plan', 'ask', 'edits', 'auto', 'yolo'];
/**
 * 0.84：发行版默认设置。安装包在程序目录放一个 distribution.json（例如 {"defaultMode":"ask"}），
 * 只改“没设置过的人”的默认值；自用的 solo 目录里没有这个文件，行为不变。只认白名单里的键。
 */
export function distributionDefaults(file = path.join(PATHS.bundled, 'distribution.json')) {
    let d = null;
    try {
        d = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
    }
    catch { } // 没有或坏了：当作没有，不能因为它起不来
    const out = {};
    if (d && MODES.includes(d.defaultMode))
        out.defaultMode = d.defaultMode;
    if (d && typeof d.updateSource === 'string' && d.updateSource.trim())
        out.updateSource = d.updateSource.trim();
    return out;
}
let recovery = null;
/** 2.6.2：这次启动时设置文件读不了 / 坏了的说明（没出事是 null），界面据此提示一次 */
export const prefsRecovery = () => recovery;
/** 读设置文件：杀毒软件 / 同步盘的瞬时锁（EBUSY / EPERM / EACCES）稍等重读，最多约半秒 */
function readPrefsText(file) {
    for (let i = 0; ; i++) {
        try {
            return fs.readFileSync(file, 'utf8');
        }
        catch (e) {
            if (!TRANSIENT_FS_ERRORS.has(e?.code) || i >= 10)
                throw e;
            sleepSync(50);
        }
    }
}
const stampNow = () => new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
/**
 * 2.6.2（参考 Claude Code 2.1.329“~/.claude.json 保存被打断后不再重置”）：以前 desktop.json 一坏（截断、手改出错），
 * main.js 顶层的 loadPrefs 直接抛错 —— 进程在、窗口永远不出来，用户只能自己找到这个文件删掉。
 * 现在：坏文件另存为 desktop.json.corrupt-时间（不删），尽量捞回 Chrome 扩展配对令牌，用默认设置把窗口开出来；
 * 读不了（被独占、权限）就不动原文件，这次先用默认值。
 */
export function loadPrefs(file = PREFS_FILE) {
    recovery = null;
    const base = { ...DEFAULT_PREFS, ...distributionDefaults() };
    if (!fs.existsSync(file)) {
        // 新装：Chrome 扩展配对令牌每台机器随机生成。公开版不内置通用配对码
        const chromeToken = crypto.randomBytes(16).toString('hex');
        try {
            writeJSON(file, { chromeToken });
        }
        catch { }
        return { ...base, chromeToken };
    }
    let text;
    try {
        text = readPrefsText(file);
    }
    catch (e) {
        recovery = { reason: `读不了（${e?.code ?? e?.message ?? e}）`, file, aside: '' };
        return base;
    }
    let parsed;
    try {
        parsed = JSON.parse(text.replace(/^﻿/, ''));
    }
    catch (e) {
        parsed = e;
    }
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && !(parsed instanceof Error)) {
        const merged = { ...base, ...parsed };
        // 2.6.64：旧版本曾把默认的空字符串 "" 存进 desktop.json；若用户未显式清空过更新源，自动接入默认官方源
        if (parsed.updateSource === '' && parsed.updateSourceCleared !== true && base.updateSource)
            merged.updateSource = base.updateSource;
        return merged;
    }
    const aside = `${file}.corrupt-${stampNow()}`;
    let moved = false;
    try {
        renameSyncRetry(file, aside);
        moved = true;
    }
    catch { }
    const chromeToken = text.match(/"chromeToken"\s*:\s*"([0-9a-fA-F]{16,128})"/)?.[1] ?? crypto.randomBytes(16).toString('hex');
    if (moved) {
        try {
            writeJSON(file, { chromeToken });
        }
        catch { }
    }
    recovery = {
        reason: parsed instanceof Error ? `内容坏了（${parsed.message.slice(0, 120)}）` : '内容不是设置对象',
        file,
        aside: moved ? aside : '',
    };
    return { ...base, chromeToken };
}
export function savePrefs(p) {
    writeJSON(PREFS_FILE, p);
}
export function rememberProject(p, dir) {
    const recent = [dir, ...p.recentProjects.filter(x => x !== dir)].slice(0, 12);
    return { ...p, recentProjects: recent, lastProject: dir };
}
/** 文件内容 → blob 文件名（同一个 Buffer 只算一次哈希） */
const blobNames = new WeakMap();
/** 每条会话上次写入的 meta.json 内容 */
const lastMeta = new Map();
function blobName(buf) {
    let n = blobNames.get(buf);
    if (!n) {
        n = `${crypto.createHash('sha1').update(buf).digest('hex').slice(0, 24)}.bin`;
        blobNames.set(buf, n);
    }
    return n;
}
export function saveCheckpoints(sid, cps) {
    const dir = path.join(CP_DIR, sid);
    if (!cps.length) {
        if (lastMeta.get(sid) !== '')
            fs.rmSync(dir, { recursive: true, force: true });
        lastMeta.set(sid, '');
        return;
    }
    // 0.99.7：after = 这一轮改完后的指纹（还原前安全检查用）；老检查点没有这个字段
    const meta = cps.map(c => ({ ts: c.ts, files: [...c.changes].map(([p, buf]) => ({ path: p, blob: buf === null ? null : blobName(buf), ...(c.after?.has(p) ? { after: c.after.get(p) } : {}) })) }));
    const json = JSON.stringify(meta);
    const metaFile = path.join(dir, 'meta.json');
    if (lastMeta.get(sid) === json && fs.existsSync(metaFile))
        return;
    fs.mkdirSync(dir, { recursive: true });
    // 先写新的 blob 和 meta.json，最后再删不再引用的旧 blob（中途中断也不会丢检查点）
    const keep = new Set(['meta.json']);
    for (const c of cps) {
        for (const buf of c.changes.values()) {
            if (!buf)
                continue;
            const name = blobName(buf);
            if (keep.has(name))
                continue;
            keep.add(name);
            const f = path.join(dir, name);
            if (!fs.existsSync(f))
                fs.writeFileSync(f, buf);
        }
    }
    fs.writeFileSync(`${metaFile}.tmp`, json);
    // 检查点元数据（撤销 / 回滚用）：Windows 上目标被别的进程开着读时 rename 覆盖会瞬时报 EPERM，重试
    renameSyncRetry(`${metaFile}.tmp`, metaFile);
    for (const f of fs.readdirSync(dir))
        if (!keep.has(f))
            fs.rmSync(path.join(dir, f), { force: true });
    lastMeta.set(sid, json);
}
/** turnOf：根据时间戳找回这一轮在当前消息里的下标（找不到返回 -1） */
export function loadCheckpoints(sid, turnOf) {
    const dir = path.join(CP_DIR, sid);
    const meta = readJSON(path.join(dir, 'meta.json'), []);
    const out = [];
    for (const m of meta) {
        const changes = new Map();
        const after = new Map();
        try {
            for (const f of m.files) {
                if ('after' in f)
                    after.set(f.path, f.after);
                if (!f.blob) {
                    changes.set(f.path, null);
                    continue;
                }
                const buf = fs.readFileSync(path.join(dir, f.blob));
                blobNames.set(buf, f.blob); // 已经在磁盘上的不用再算哈希、也不用重写
                changes.set(f.path, buf);
            }
        }
        catch {
            continue; // 残缺的检查点直接丢弃
        }
        out.push({ ts: m.ts, turn: turnOf(m.ts), changes, ...(after.size ? { after } : {}) });
    }
    return out;
}
export function deleteCheckpoints(sid) {
    fs.rmSync(path.join(CP_DIR, sid), { recursive: true, force: true });
    lastMeta.delete(sid);
}
