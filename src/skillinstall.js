// GitHub Skill 导入：先固定来源并暂存，再原子替换，失败时保留原版本。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PATHS } from './config.js';
import { parseFrontmatter } from './prompt.js';

const DEFAULT_DEST = path.join(PATHS.home, 'skills');
const SAFE_NAME = /^[\w.-]+$/;
const MAX_SKILLS = 50;
const MAX_FILES = 300;
const MAX_BYTES = 20 * 1024 * 1024;
const SCRIPT_PATH = /\.(?:bat|cmd|cjs|js|mjs|ps1|py|rb|sh|bash|zsh)$/i;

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

async function getJson(url) {
    const res = await fetch(url, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'solo-agent' }, signal: AbortSignal.timeout(30_000) });
    if (res.status === 403 || res.status === 429)
        throw new Error('GitHub 接口访问太频繁，稍后再试');
    if (res.status === 404)
        throw new Error('找不到这个仓库或路径（私有仓库暂不支持）');
    if (!res.ok)
        throw new Error(`GitHub 返回 HTTP ${res.status}`);
    return res.json();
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

async function resolveCommit(g, pinnedSha) {
    if (pinnedSha != null) {
        if (!/^[a-f0-9]{40}$/i.test(pinnedSha))
            throw new Error('固定提交号无效');
        return { ref: g.ref ?? pinnedSha, sha: pinnedSha.toLowerCase() };
    }
    const ref = g.ref ?? (await getJson(`https://api.github.com/repos/${g.owner}/${g.repo}`)).default_branch;
    if (!ref)
        throw new Error('无法确认 GitHub 仓库默认分支');
    const commit = await getJson(`https://api.github.com/repos/${g.owner}/${g.repo}/commits/${encodeURIComponent(ref)}`);
    const sha = String(commit.sha ?? '').toLowerCase();
    if (!/^[a-f0-9]{40}$/.test(sha))
        throw new Error(`GitHub 未返回有效提交号：${ref}`);
    return { ref, sha };
}

async function fetchFile(owner, repo, sha, repoPath) {
    const encoded = repoPath.split('/').map(encodeURIComponent).join('/');
    const res = await fetch(`https://raw.githubusercontent.com/${owner}/${repo}/${sha}/${encoded}`, { signal: AbortSignal.timeout(60_000) });
    if (!res.ok)
        throw new Error(`下载 ${repoPath} 失败：HTTP ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
}

async function collectPlans(input, dest, pinnedSha) {
    const g = parseGithubUrl(input);
    if (g.dir)
        assertSafeRepoPath(g.dir);
    const { ref, sha } = await resolveCommit(g, pinnedSha);
    const tree = await getJson(`https://api.github.com/repos/${g.owner}/${g.repo}/git/trees/${sha}?recursive=1`);
    if (tree.truncated)
        throw new Error('仓库文件树不完整，暂不能安全导入');
    const prefix = g.dir ? `${g.dir}/` : '';
    const inScope = (tree.tree ?? []).filter(entry => {
        const p = String(entry.path ?? '');
        return !prefix || p === prefix.slice(0, -1) || p.startsWith(prefix);
    });
    for (const entry of inScope) {
        assertSafeRepoPath(entry.path);
        if (entry.mode === '120000')
            throw new Error(`Skill 包含符号链接：${entry.path}`);
    }
    const files = inScope.filter(entry => entry.type === 'blob');
    const skillDirs = files
        .filter(file => /(^|\/)SKILL\.md$/i.test(file.path))
        .map(file => path.posix.dirname(file.path))
        .filter((dir, _i, all) => !all.some(other => other !== dir && other !== '.' && dir.startsWith(`${other}/`)));
    if (!skillDirs.length)
        throw new Error(`这个位置没有找到 SKILL.md：${g.owner}/${g.repo}/${g.dir || ''}`);
    if (skillDirs.length > MAX_SKILLS)
        throw new Error(`一次找到 ${skillDirs.length} 个 Skill，太多了：请给出具体的目录链接`);

    const plans = [];
    const resolvedDest = path.resolve(dest);
    for (const dir of skillDirs) {
        const base = dir === '.' ? '' : `${dir}/`;
        const own = files.filter(file => (base ? file.path.startsWith(base) : true) && !file.path.slice(base.length).split('/').some(part => part.startsWith('.')));
        if (own.length > MAX_FILES)
            throw new Error(`${dir} 里文件太多（${own.length} 个）`);
        for (const file of own)
            assertSafeRepoPath(file.path.slice(base.length));
        const total = own.reduce((sum, file) => sum + (file.size ?? 0), 0);
        if (total > MAX_BYTES)
            throw new Error(`${dir} 太大（${(total / 1024 / 1024).toFixed(1)} MB）`);
        const skillFile = own.find(file => file.path.slice(base.length).toLowerCase() === 'skill.md');
        if (!skillFile)
            throw new Error(`找不到 Skill 定义文件：${dir}`);
        const skillBytes = await fetchFile(g.owner, g.repo, sha, skillFile.path);
        const { meta } = parseFrontmatter(skillBytes.toString('utf8'));
        const fallback = path.posix.basename(dir === '.' ? g.repo : dir);
        const name = normalizedName(meta.name, fallback);
        const target = directChild(resolvedDest, name);
        const targetStat = fs.existsSync(target) ? fs.lstatSync(target) : null;
        plans.push({
            name,
            dir,
            base,
            own,
            total,
            target,
            overwrite: Boolean(targetStat),
            skillFile: skillFile.path,
            skillBytes,
            scriptPaths: own.filter(file => SCRIPT_PATH.test(file.path)).map(file => file.path.slice(base.length)).slice(0, 12),
        });
    }
    return { g, ref, sha, plans };
}

export async function inspectSkillsFromGithub(input, dest = DEFAULT_DEST) {
    const { g, ref, sha, plans } = await collectPlans(input, dest);
    return {
        repository: `${g.owner}/${g.repo}`,
        ref,
        commitSha: sha,
        skills: plans.map(plan => ({
            name: plan.name,
            files: plan.own.length,
            bytes: plan.total,
            overwrite: plan.overwrite,
            scriptPaths: plan.scriptPaths,
        })),
    };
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
    fs.mkdirSync(dest, { recursive: true });
    const destStat = fs.lstatSync(dest);
    if (destStat.isSymbolicLink() || !destStat.isDirectory())
        throw new Error('Skill 安装目录不安全');
    const { g, ref, sha, plans } = await collectPlans(input, dest, options.commitSha);
    const stageRoot = fs.mkdtempSync(path.join(dest, '.solo-skill-install-'));
    const backupRoot = backupRootFor(dest, options.stateDir);
    const committed = [];
    try {
        for (const plan of plans) {
            const stage = path.join(stageRoot, plan.name);
            fs.mkdirSync(stage);
            const hashes = [];
            for (const file of plan.own) {
                const rel = file.path.slice(plan.base.length);
                assertSafeRepoPath(rel);
                const output = path.resolve(stage, ...rel.split('/'));
                const relative = path.relative(stage, output);
                if (!relative || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative))
                    throw new Error(`Skill 文件超出暂存目录：${rel}`);
                const bytes = file.path === plan.skillFile ? plan.skillBytes : await fetchFile(g.owner, g.repo, sha, file.path);
                fs.mkdirSync(path.dirname(output), { recursive: true });
                fs.writeFileSync(output, bytes, { flag: 'wx' });
                hashes.push({ path: rel, size: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') });
            }
            fs.writeFileSync(path.join(stage, '.solo-source.json'), JSON.stringify({
                repository: `${g.owner}/${g.repo}`,
                ref,
                commit: sha,
                installedAt: new Date().toISOString(),
                files: hashes,
            }, null, 2) + '\n', { flag: 'wx' });
        }

        for (const plan of plans) {
            const stage = path.join(stageRoot, plan.name);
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
            backup: plan.overwrite ? latestBackup(plan.name, dest, options.stateDir) : null,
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
