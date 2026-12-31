// GitHub Skill 导入：先固定来源并暂存，再原子替换，失败时保留原版本。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PATHS } from './config.js';
import { workspaceAllowance, workspaceRoot } from './workspace-size.js';
import { readPublicTree } from '../mcp/github-client.mjs';
import { manualSkill, parseFrontmatter } from './prompt.js';

const DEFAULT_DEST = path.join(PATHS.home, 'skills');
const SAFE_NAME = /^[\w.-]+$/;
const MAX_SKILLS = 50;
const MAX_FILES = 300;
const MAX_BYTES = 20 * 1024 * 1024;
const SCRIPT_PATH = /\.(?:bat|cmd|cjs|js|mjs|ts|ps1|py|rb|sh|bash|zsh|exe|com|vbs)$/i;

export function parseGithubUrl(input) {
    let s = input.trim().replace(/\.git$/, '').replace(/\/+$/, '');
    s = s.replace(/^https?:\/\/(www\.)?github\.com\//, '').replace(/^github\.com\//, '');
    const raw = s.match(/^https?:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/([^/]+)\/(.*)$/);
    if (raw)
        return { owner: raw[1], repo: raw[2], ref: raw[3], dir: raw[4].replace(/\/?SKILL\.md$/i, '') };
    if (/^https?:/.test(s))
        throw new Error('只支持 GitHub 链接，例如 https://github.com/owner/repo/tree/main/skills/xxx');
    const parts = s.split('/').filter(Boolean);
    if (parts.length < 2)
        throw new Error('链接格式不对，例如 https://github.com/owner/repo 或 owner/repo/路径');
    const [owner, repo, kind, ref, ...rest] = parts;
    if (kind === 'tree' || kind === 'blob')
        return { owner, repo, ref, dir: rest.join('/').replace(/\/?SKILL\.md$/i, '') };
    return { owner, repo, dir: parts.slice(2).join('/').replace(/\/?SKILL\.md$/i, '') };
}

function assertSafeRepoPath(repoPath) {
    if (typeof repoPath !== 'string' || !repoPath || repoPath.startsWith('/') || repoPath.includes('\\') || repoPath.includes('\0') || repoPath.split('/').some(part => !part || part === '.' || part === '..'))
        throw new Error(`仓库包含不安全路径：${repoPath}`);
}

function assertNoSymlinks(root) {
    const st = fs.lstatSync(root);
    if (st.isSymbolicLink() || !st.isDirectory())
        throw new Error(`Skill 路径不是普通目录：${root}`);
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
        const abs = path.join(root, entry.name);
        const child = fs.lstatSync(abs);
        if (child.isSymbolicLink())
            throw new Error(`Skill 目录包含符号链接：${entry.name}`);
        if (child.isDirectory())
            assertNoSymlinks(abs);
    }
}

function normalizedName(raw, fallback) {
    let name = String(raw ?? fallback).trim();
    if (!SAFE_NAME.test(name))
        name = name.replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '');
    name = name.replace(/^\.+/, '');
    if (!name || !SAFE_NAME.test(name))
        name = fallback.replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '') || 'skill';
    return name;
}

function stateRootFor(dest, stateDir) {
    if (stateDir)
        return path.resolve(stateDir);
    return path.resolve(dest) === path.resolve(DEFAULT_DEST) ? PATHS.home : path.dirname(path.resolve(dest));
}

function directChild(root, name) {
    const resolvedRoot = path.resolve(root);
    const target = path.resolve(root, name);
    if (path.dirname(target) !== resolvedRoot)
        throw new Error(`Skill 名字不合法：${name}`);
    return target;
}

async function fetchFile(owner, repo, sha, repoPath) {
    const encoded = repoPath.split('/').map(encodeURIComponent).join('/');
    const res = await fetch(`https://raw.githubusercontent.com/${owner}/${repo}/${sha}/${encoded}`, { signal: AbortSignal.timeout(60_000) });
    if (!res.ok)
        throw new Error(`下载 ${repoPath} 失败：HTTP ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
}

// Build one index from the pinned tree. A catalog never downloads skill contents.
async function scan(input, options) {
    const g = parseGithubUrl(input);
    if (g.dir) assertSafeRepoPath(g.dir);
    const { ref, sha, tree } = await readPublicTree(g.owner + '/' + g.repo, g.ref, options);
    const files = [], groups = new Map();
    for (const file of tree) {
        if (g.dir && file.path !== g.dir && !file.path?.startsWith(g.dir + '/')) continue;
        assertSafeRepoPath(file.path);
        if (file.mode === '120000') throw new Error('Skill 包含符号链接：' + file.path);
        if (file.type !== 'blob') continue;
        files.push(file);
        if (/(^|\/)SKILL\.md$/i.test(file.path)) {
            const dir = path.posix.dirname(file.path);
            groups.set(dir, { dir, base: dir === '.' ? '' : dir + '/', skillFile: file.path, own: [], total: 0, scriptPaths: [] });
        }
    }
    // A nested example with another SKILL.md belongs to the outer skill.
    for (const file of files) {
        let group = groups.get('.');
        for (let i = file.path.indexOf('/'); i !== -1; i = file.path.indexOf('/', i + 1)) {
            const parent = groups.get(file.path.slice(0, i));
            if (parent) { group = parent; break; }
        }
        if (!group) continue;
        const rel = file.path.slice(group.base.length);
        if (rel.split('/').some(p => p.startsWith('.'))) continue;
        group.own.push(file);
        group.total += file.size ?? 0;
        if (file.mode === '100755' || SCRIPT_PATH.test(rel)) group.scriptPaths.push(rel);
    }
    const entries = [];
    for (const [dir, group] of groups) {
        const { own, total, scriptPaths } = group;
        if (!own.length) { groups.delete(dir); continue; }
        const blocked = own.length > MAX_FILES ? `超过 ${MAX_FILES} 个文件`
            : total > MAX_BYTES ? '超过 20 MiB' : '';
        entries.push({ dir, files: own.length, bytes: total, scripts: scriptPaths.length, blocked });
    }
    if (!entries.length)
        throw new Error(`这个位置没有找到 SKILL.md：${g.owner}/${g.repo}/${g.dir || ''}`);
    const catalog = { id: crypto.randomUUID(), repository: g.owner + '/' + g.repo, ref, commitSha: sha, limit: MAX_SKILLS, entries };
    return { g, ref, sha, groups, catalog };
}

// Limit outstanding reads and finish in-flight writes before rollback can remove the stage.
async function inBatches(items, fn) {
    const out = [];
    for (let i = 0; i < items.length; i += 4) {
        const chunk = await Promise.allSettled(items.slice(i, i + 4).map(fn));
        for (const result of chunk) {
            if (result.status === 'rejected') throw result.reason;
            out.push(result.value);
        }
    }
    return out;
}

function targetRevision(target) {
    const stat = fs.lstatSync(target, { throwIfNoEntry: false });
    if (!stat) return null;
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('目标技能目录已变化，请重新检查');
    const md = fs.lstatSync(path.join(target, 'SKILL.md'), { throwIfNoEntry: false });
    return [stat.ino, stat.ctimeMs, md?.ino, md?.ctimeMs, md?.size].join('/');
}

async function prepare(source, dest, dirs = [...source.groups.keys()]) {
    const { g, sha, groups, catalog } = source;
    if (!Array.isArray(dirs) || !dirs.length || dirs.length > MAX_SKILLS || new Set(dirs).size !== dirs.length)
        throw new Error(`一次请选择 1 至 ${MAX_SKILLS} 个不同的技能。也可以提供具体的目录链接。`);
    const selected = dirs.map(dir => groups.get(dir));
    if (selected.some(item => !item)) throw new Error('所选技能不在当前目录，请重新浏览');
    const blocked = catalog.entries.find(item => item.blocked && dirs.includes(item.dir));
    if (blocked) throw new Error(blocked.dir + ' ' + blocked.blocked);
    const names = new Set();
    const plans = await inBatches(selected, async group => {
        const skillBytes = await fetchFile(g.owner, g.repo, sha, group.skillFile);
        const { meta } = parseFrontmatter(skillBytes.toString('utf8'));
        const name = normalizedName(meta.name, path.posix.basename(group.dir === '.' ? g.repo : group.dir));
        if (names.has(name.toLowerCase())) throw new Error('所选技能有相同的安装名称：' + name);
        names.add(name.toLowerCase());
        const target = directChild(dest, name);
        return { ...group, skillBytes, name, target, before: targetRevision(target),
            manualOnly: manualSkill(meta), description: meta.description?.slice(0, 255) };
    });
    const skills = plans.map(p => ({
        name: p.name, dir: p.dir, files: p.own.length, bytes: p.total, overwrite: p.before !== null,
        scriptPaths: p.scriptPaths, manualOnly: p.manualOnly, description: p.description,
    }));
    return { source, plans, preview: { repository: catalog.repository, ref: source.ref, commitSha: sha, skills, id: crypto.randomUUID() } };
}

// Keep plans and bytes in the main process. The renderer can only redeem one reviewed selection.
export function createSkillImporter(dest = DEFAULT_DEST) {
    let source, review, revision = 0;
    function ensure(valid) {
        if (!valid) throw new Error('技能清单已更新，请重新浏览并预览');
    }
    return {
        async browse(input, useCli = false) {
            const version = ++revision;
            source = review = null;
            const repo = await scan(input, { useCli: useCli === true });
            ensure(version === revision);
            source = repo;
            return repo.catalog;
        },
        async preview(id, dirs) {
            ensure(source && source.catalog.id === id && Array.isArray(dirs));
            const version = ++revision;
            review = null;
            const plan = await prepare(source, dest, dirs);
            ensure(version === revision);
            review = plan;
            return plan.preview;
        },
        async install(id) {
            ensure(review && review.preview.id === id);
            const plan = review;
            review = null;
            return commitSkills(plan, dest);
        },
    };
}

export async function inspectSkillsFromGithub(input, dest = DEFAULT_DEST) {
    return (await prepare(await scan(input), dest)).preview;
}

function backupRootFor(dest, stateDir) {
    return path.join(stateRootFor(dest, stateDir), 'skill-backups');
}

function latestBackup(name, dest, stateDir) {
    if (!SAFE_NAME.test(name))
        throw new Error(`Skill 名字不合法：${name}`);
    const root = backupRootFor(dest, stateDir);
    const skillRoot = path.join(root, name);
    if (!fs.existsSync(skillRoot))
        return null;
    const rootStat = fs.lstatSync(root);
    const nameStat = fs.lstatSync(skillRoot);
    if (rootStat.isSymbolicLink() || nameStat.isSymbolicLink() || !nameStat.isDirectory())
        throw new Error('备份目录不安全');
    const versions = fs.readdirSync(skillRoot, { withFileTypes: true })
        .filter(entry => entry.isDirectory() && !entry.isSymbolicLink())
        .map(entry => ({ path: path.join(skillRoot, entry.name), stat: fs.statSync(path.join(skillRoot, entry.name)) }))
        .sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs || b.path.localeCompare(a.path));
    return versions[0]?.path ?? null;
}

export function listSkillBackups(dest = DEFAULT_DEST, stateDir) {
    const root = backupRootFor(dest, stateDir);
    if (!fs.existsSync(root))
        return [];
    const rootStat = fs.lstatSync(root);
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory())
        throw new Error('备份目录不安全');
    return fs.readdirSync(root, { withFileTypes: true })
        .filter(entry => entry.isDirectory() && !entry.isSymbolicLink() && SAFE_NAME.test(entry.name))
        .map(entry => {
            const backup = latestBackup(entry.name, dest, stateDir);
            if (!backup)
                return null;
            let source = {};
            try {
                source = JSON.parse(fs.readFileSync(path.join(backup, '.solo-source.json'), 'utf8'));
            } catch { }
            return { name: entry.name, path: backup, targetPath: directChild(dest, entry.name), commit: source.commit ?? '', ref: source.ref ?? '' };
        })
        .filter(Boolean);
}

function assertSafeInstalledTarget(target) {
    if (!fs.existsSync(target))
        return false;
    assertNoSymlinks(target);
    return true;
}

function backupName(sha) {
    return `${new Date().toISOString().replace(/[:.]/g, '-')}-${sha.slice(0, 8)}-${crypto.randomBytes(4).toString('hex')}`;
}

/** 下载固定提交并安装；成功覆盖时保留上一版，失败时恢复原目录。 */
export async function installSkillsFromGithub(input, dest = DEFAULT_DEST, options = {}) {
    const source = await scan(input, { pinnedSha: options.commitSha });
    return commitSkills(await prepare(source, dest, options.dirs), dest, options);
}

async function commitSkills({ source: { g, ref, sha }, plans }, dest, options = {}) {
    fs.mkdirSync(dest, { recursive: true });
    const destStat = fs.lstatSync(dest);
    if (destStat.isSymbolicLink() || !destStat.isDirectory())
        throw new Error('Skill 安装目录不安全');
    const charge = await workspaceAllowance(workspaceRoot(path.resolve(import.meta.dirname, '..')), dest);
    const write = (file, data) => {
        charge(Buffer.byteLength(data));
        fs.writeFileSync(file, data, { flag: 'wx' });
    };
    const stageRoot = fs.mkdtempSync(path.join(dest, '.solo-skill-install-'));
    const backupRoot = backupRootFor(dest, options.stateDir);
    const committed = [];
    try {
        for (const plan of plans) {
            const stage = path.join(stageRoot, plan.name);
            fs.mkdirSync(stage);
            let stored = 0;
            const hashes = await inBatches(plan.own, async file => {
                const rel = file.path.slice(plan.base.length);
                assertSafeRepoPath(rel);
                const output = path.resolve(stage, ...rel.split('/'));
                const relative = path.relative(stage, output);
                if (!relative || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative))
                    throw new Error(`Skill 文件超出暂存目录：${rel}`);
                const bytes = file.path === plan.skillFile ? plan.skillBytes : await fetchFile(g.owner, g.repo, sha, file.path);
                stored += bytes.length;
                if (stored > MAX_BYTES) throw new Error(plan.name + ' 超过 20 MiB');
                fs.mkdirSync(path.dirname(output), { recursive: true });
                write(output, bytes);
                return { path: rel, size: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') };
            });
            write(path.join(stage, '.solo-source.json'), JSON.stringify({
                repository: `${g.owner}/${g.repo}`,
                ref,
                commit: sha,
                installedAt: new Date().toISOString(),
                files: hashes,
            }, null, 2) + '\n');
        }

        for (const plan of plans) {
            const stage = path.join(stageRoot, plan.name);
            if (plan.before !== targetRevision(plan.target)) throw new Error(plan.name + ' 的本地目录已变化，请重新预览');
            const hadPrevious = assertSafeInstalledTarget(plan.target);
            let saved = null;
            if (hadPrevious) {
                const skillBackupRoot = path.join(backupRoot, plan.name);
                fs.mkdirSync(skillBackupRoot, { recursive: true });
                if (fs.lstatSync(backupRoot).isSymbolicLink() || fs.lstatSync(skillBackupRoot).isSymbolicLink())
                    throw new Error('备份目录不安全');
                saved = path.join(skillBackupRoot, backupName(sha));
                fs.renameSync(plan.target, saved);
            }
            try {
                fs.renameSync(stage, plan.target);
            } catch (error) {
                if (saved) {
                    try {
                        fs.renameSync(saved, plan.target);
                    } catch (restoreError) {
                        throw new AggregateError([error, restoreError], `安装失败，旧版仍保存在：${saved}`);
                    }
                }
                throw error;
            }
            committed.push({ target: plan.target, saved });
        }
        return plans.map(plan => ({
            name: plan.name,
            files: plan.own.length,
            path: plan.target,
            commit: sha,
            backup: plan.before ? latestBackup(plan.name, dest, options.stateDir) : null,
        }));
    } catch (error) {
        const rollbackErrors = [];
        for (const item of committed.reverse()) {
            try {
                fs.rmSync(item.target, { recursive: true, force: true });
                if (item.saved)
                    fs.renameSync(item.saved, item.target);
            } catch (rollbackError) {
                rollbackErrors.push(rollbackError);
            }
        }
        if (rollbackErrors.length)
            throw new AggregateError([error, ...rollbackErrors], 'Skill 批量安装失败，至少一个目录回滚失败');
        throw error;
    } finally {
        fs.rmSync(stageRoot, { recursive: true, force: true });
    }
}

/** 将最近一次更新前的目录恢复到用户 Skill 目录，备份本身保持不变。 */
export async function restorePreviousSkill(name, dest = DEFAULT_DEST, options = {}) {
    const target = directChild(dest, name);
    const backup = latestBackup(name, dest, options.stateDir);
    if (!backup)
        throw new Error(`Skill「${name}」没有可恢复的上一版`);
    assertNoSymlinks(backup);
    fs.mkdirSync(dest, { recursive: true });
    const restoreRoot = fs.mkdtempSync(path.join(dest, '.solo-skill-restore-'));
    const staged = path.join(restoreRoot, 'staged', name);
    const displaced = path.join(restoreRoot, 'displaced');
    let movedCurrent = false;
    let preserveRecovery = false;
    try {
        fs.mkdirSync(path.dirname(staged));
        fs.cpSync(backup, staged, { recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true });
        if (assertSafeInstalledTarget(target)) {
            fs.renameSync(target, displaced);
            movedCurrent = true;
        }
        try {
            fs.renameSync(staged, target);
        } catch (error) {
            if (movedCurrent) {
                try {
                    fs.renameSync(displaced, target);
                } catch (restoreError) {
                    preserveRecovery = true;
                    throw new AggregateError([error, restoreError], `恢复失败，当前版本仍保存在：${displaced}`);
                }
            }
            throw error;
        }
        let source = {};
        try {
            source = JSON.parse(fs.readFileSync(path.join(target, '.solo-source.json'), 'utf8'));
        } catch { }
        return { name, path: target, commit: source.commit ?? '' };
    } finally {
        if (!preserveRecovery)
            fs.rmSync(restoreRoot, { recursive: true, force: true });
    }
}
