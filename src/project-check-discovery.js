// Original read-only project metadata discovery. No Host, shell, model or package-manager process.
import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

const MAX_PACKAGE_BYTES = 256 * 1024;
const MAX_SCRIPTS = 1000;
const MAX_CHECKS = 40;
const MAX_PATH_DEPTH = 64;
const MAX_DIRECTORY_ENTRIES = 4096;
const MANAGERS = ['npm', 'pnpm', 'yarn', 'bun'];
const CHECK_ORDER = ['test', 'lint', 'typecheck', 'check', 'build'];
const LOCKS = [
    ['package-lock.json', 'npm'], ['npm-shrinkwrap.json', 'npm'],
    ['pnpm-lock.yaml', 'pnpm'], ['yarn.lock', 'yarn'], ['bun.lock', 'bun'], ['bun.lockb', 'bun'],
];
const SNAPSHOT_WARNING = '这是当前 package.json 与锁文件存在性的只读快照；运行前请复核，文件变化后重新发现。';
const EXECUTION_WARNING = '发现不会执行命令；脚本及其生命周期钩子仍可能修改文件或联网，执行不是沙箱。';
class DiscoveryUnavailable extends Error {}
function reject(message) { throw new DiscoveryUnavailable(message); }
function pathKey(value) { return process.platform === 'win32' ? path.normalize(value).toLowerCase() : path.normalize(value); }
function validateLocation(loc) {
    if (typeof loc !== 'string' || !loc || loc.length > 32768 || /[\x00-\x1f\x7f]/.test(loc)) reject('请选择有效的本地绝对项目路径。');
    if (/^(?:[\\/]{2}|[a-z][a-z\d+.-]*:\/\/|(?:ssh|wsl|file):)/i.test(loc)) reject('暂不支持远程、UNC、设备或 WSL 路径，请手动填写检查命令。');
    if (process.platform === 'win32') {
        if (!/^[a-z]:[\\/]/i.test(loc)) reject('请选择本地盘符下的绝对项目路径；WSL 路径请手动填写。');
        if (loc.slice(3).split(/[\\/]/).some(part => /[:]/.test(part) || (part !== '.' && part !== '..' && /[. ]$/.test(part)))) reject('不支持含尾随点、空格或数据流的路径别名，请手动填写。');
    } else if (!path.isAbsolute(loc)) reject('请选择本地绝对项目路径。');
    const project = path.resolve(loc);
    const relativeParts = project.slice(path.parse(project).root.length).split(path.sep).filter(Boolean);
    if (relativeParts.length > MAX_PATH_DEPTH) reject(`路径超过 ${MAX_PATH_DEPTH} 层，请手动填写检查命令。`);
    return project;
}
function sameIdentity(a, b, content = true) {
    return a.dev === b.dev && a.ino === b.ino && a.mode === b.mode &&
        (!content || (a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs));
}

// On Windows lstat's symlink classification alone misses some reparse tags.
// libuv's Windows directory enumeration marks FILE_ATTRIBUTE_REPARSE_POINT as a link.
// Inspect only the selected component's type, never sibling contents or parent packages.
// The volume root is the platform boundary: this does not prove a drive is not mapped.
async function checkWindowsDirectoryEntry(file) {
    if (process.platform !== 'win32' || path.dirname(file) === file) return;
    const parent = await fs.opendir(path.dirname(file), { bufferSize: 32 });
    const basename = path.basename(file);
    let folded = null, foldedCount = 0;
    try {
        for (let n = 0; ; n++) {
            if (n >= MAX_DIRECTORY_ENTRIES) reject(`路径类型核对达到每目录 ${MAX_DIRECTORY_ENTRIES} 项上限，请手动填写检查命令。`);
            const entry = await parent.read();
            if (!entry) break;
            if (entry.name === basename) {
                if (entry.isSymbolicLink()) reject('不读取符号链接、junction 或可识别的重解析点，请使用普通项目目录。');
                return;
            }
            if (entry.name.toLowerCase() === basename.toLowerCase()) { folded = entry; foldedCount++; }
        }
        if (foldedCount !== 1) reject('路径拼写或目录身份无法唯一核对，请重新选择项目。');
        if (folded.isSymbolicLink()) reject('不读取符号链接、junction 或可识别的重解析点，请使用普通项目目录。');
    } finally { await parent.close(); }
}
async function inspectPath(file, type, optional = false) {
    let stat;
    try { stat = await fs.lstat(file, { bigint: true }); }
    catch (error) { if (optional && error.code === 'ENOENT') return null; throw error; }
    if (stat.isSymbolicLink() || (type === 'directory' ? !stat.isDirectory() : !stat.isFile())) reject('项目元数据包含链接或非普通文件/目录，请手动填写检查命令。');
    await checkWindowsDirectoryEntry(file);
    const real = await fs.realpath(file);
    if (pathKey(real) !== pathKey(file)) reject('项目路径发生重定向，请使用普通本地项目目录。');
    return stat;
}
function directoryChain(project) {
    const parts = [];
    let current = project;
    while (true) {
        parts.unshift(current);
        const parent = path.dirname(current);
        if (parent === current) return parts;
        current = parent;
    }
}
async function readPackage(file, expected) {
    if (expected.size > BigInt(MAX_PACKAGE_BYTES)) reject(`package.json 超过 ${MAX_PACKAGE_BYTES / 1024} KiB，请手动填写检查命令。`);
    const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    try {
        const opened = await handle.stat({ bigint: true });
        if (!opened.isFile() || !sameIdentity(expected, opened)) reject('package.json 在读取前发生变化，请重新发现。');
        const buffer = Buffer.alloc(MAX_PACKAGE_BYTES + 1);
        let used = 0;
        while (used < buffer.length) {
            const { bytesRead } = await handle.read(buffer, used, buffer.length - used, used);
            if (!bytesRead) break;
            used += bytesRead;
        }
        if (used > MAX_PACKAGE_BYTES) reject(`package.json 超过 ${MAX_PACKAGE_BYTES / 1024} KiB，请手动填写检查命令。`);
        const after = await handle.stat({ bigint: true });
        if (!sameIdentity(opened, after) || after.size !== BigInt(used)) reject('package.json 在读取时发生变化，请重新发现。');
        return buffer.subarray(0, used);
    } finally { await handle.close(); }
}
function managerEvidence(pkg, locks) {
    const evidence = [], warnings = [];
    let declared = null, invalid = false;
    if (Object.hasOwn(pkg, 'packageManager')) {
        const raw = pkg.packageManager;
        // Fixed SemVer, including Corepack's optional integrity/build suffix; never interpolate it into commands.
        const match = typeof raw === 'string' && raw.length <= 512 && /^(npm|pnpm|yarn|bun)@(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(raw);
        const fixedVersion = match && (!match[5] || match[5].split('.').every(part => !/^0\d+$/.test(part)));
        if (fixedVersion) { declared = match[1]; evidence.push(`package.json packageManager：${raw}`); }
        else { invalid = true; evidence.push('package.json packageManager：无法识别的固定版本声明'); warnings.push('packageManager 声明无效或不受支持，请明确选择管理器。'); }
    } else evidence.push('package.json 未声明 packageManager');
    const families = new Set();
    for (const [name, manager, info] of locks) if (info) { families.add(manager); evidence.push(`根目录锁文件：${name}（${manager}）`); }
    if (!families.size) evidence.push('根目录没有支持的锁文件');
    const unique = families.size === 1 ? [...families][0] : null;
    const conflict = families.size > 1 || (declared && unique && declared !== unique);
    if (conflict) warnings.push('包管理器证据冲突；不会取第一个锁文件，请核对项目后明确选择。');
    const manager = invalid || conflict ? null : declared || unique;
    if (!manager && !invalid && !conflict) warnings.push('没有足够的管理器依据，请明确选择；不会默认使用 npm。');
    return { manager, evidence, warnings };
}
function collectChecks(pkg) {
    if (Object.hasOwn(pkg, 'scripts') && (pkg.scripts === null || typeof pkg.scripts !== 'object' || Array.isArray(pkg.scripts))) reject('package.json 的 scripts 必须是对象，请核对后重试。');
    const entries = Object.entries(pkg.scripts ?? {});
    if (entries.length > MAX_SCRIPTS) reject(`scripts 超过 ${MAX_SCRIPTS} 项，请手动填写检查命令。`);
    const checks = [], warnings = [];
    let ignored = 0;
    for (const [name, script] of entries) {
        if (!/^(?:test|lint|typecheck|check|build)(?::|$)/.test(name)) continue;
        if (name.length > 96 || !/^[A-Za-z0-9][A-Za-z0-9_:-]*$/.test(name) || name.endsWith(':') || typeof script !== 'string' || !script.trim() || script.length > 16384) { ignored++; continue; }
        checks.push({ name, script, commands: Object.fromEntries(MANAGERS.map(manager => [manager, `${manager} run ${name}`])) });
    }
    checks.sort((a, b) => CHECK_ORDER.indexOf(a.name.split(':')[0]) - CHECK_ORDER.indexOf(b.name.split(':')[0]) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    if (ignored) warnings.push(`${ignored} 项检查脚本因名称、类型、空正文或长度限制未展示；可核对 package.json 后手动填写。`);
    if (checks.length > MAX_CHECKS) warnings.push(`仅展示前 ${MAX_CHECKS} 项检查脚本；其余请在 package.json 中核对。`);
    return { checks: checks.slice(0, MAX_CHECKS), warnings };
}

export async function discoverProjectChecks(loc) {
    let project = typeof loc === 'string' && loc.length <= 32768 && !/[\x00-\x1f\x7f]/.test(loc) ? loc : '';
    const unavailable = reason => ({ status: 'unavailable', project, packageSha256: null, manager: null, evidence: [], warnings: [], checks: [], reason });
    try {
        project = validateLocation(loc);
        const directories = [];
        for (const directory of directoryChain(project)) directories.push([directory, await inspectPath(directory, 'directory')]);
        const packageFile = path.join(project, 'package.json');
        const packageBefore = await inspectPath(packageFile, 'file');
        const locks = [];
        for (const [name, manager] of LOCKS) locks.push([name, manager, await inspectPath(path.join(project, name), 'file', true)]);
        const bytes = await readPackage(packageFile, packageBefore);
        let pkg;
        try { pkg = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
        catch { reject('package.json 不是有效的 UTF-8 JSON，请核对后重试。'); }
        if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) reject('package.json 根值必须是对象，请核对后重试。');
        const discovered = collectChecks(pkg);
        const manager = managerEvidence(pkg, locks);
        const packageAfter = await inspectPath(packageFile, 'file');
        if (!sameIdentity(packageBefore, packageAfter)) reject('package.json 在发现期间发生变化，请重新发现。');
        for (const [name, , before] of locks) {
            const after = await inspectPath(path.join(project, name), 'file', true);
            if (Boolean(before) !== Boolean(after) || (before && !sameIdentity(before, after))) reject('锁文件在发现期间发生变化，请重新发现。');
        }
        for (const [directory, before] of directories) if (!sameIdentity(before, await inspectPath(directory, 'directory'), false)) reject('项目路径在发现期间发生变化，请重新发现。');
        const status = !discovered.checks.length ? 'empty' : manager.manager ? 'ready' : 'needs-manager';
        return { status, project, packageSha256: createHash('sha256').update(bytes).digest('hex'), manager: manager.manager,
            evidence: manager.evidence, warnings: [SNAPSHOT_WARNING, EXECUTION_WARNING, ...manager.warnings, ...discovered.warnings], checks: discovered.checks,
            reason: status === 'empty' ? '未找到可展示的 test/lint/typecheck/check/build 脚本，请手动填写。' : status === 'needs-manager' ? '请选择脚本和包管理器；不会自动运行。' : `发现 ${discovered.checks.length} 个检查脚本；选择后仅填入，不执行。` };
    } catch (error) {
        if (error instanceof DiscoveryUnavailable) return unavailable(error.message);
        const code = typeof error?.code === 'string' && /^[A-Z0-9_]+$/.test(error.code) ? `（${error.code}）` : '';
        return unavailable(`无法读取当前项目元数据${code}；请检查路径/权限或手动填写检查命令。`);
    }
}
