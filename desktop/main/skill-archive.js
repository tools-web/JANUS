import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

const key = p => process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p);
const equal = (a, b) => key(a) === key(b);
const hash = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const invalid = () => new Error('技能目录或来源无法核对。请刷新列表后重试。');
const changed = () => new Error('这个技能已变化。请刷新后重新确认。');
const slot = /^(user|shared)-([1-9]\d{11,14})-([a-f0-9]{24})-[a-f0-9-]{36}$/;

function stat(p) {
    try { return fs.lstatSync(p, { bigint: true }); }
    catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}
function child(base, leaf) {
    if (typeof leaf !== 'string' || !leaf || /[\\/:*?"<>|\u0000-\u001f]/.test(leaf) ||
        /[. ]$/.test(leaf) || leaf === '.' || leaf === '..') throw invalid();
    const p = path.join(base, leaf);
    if (!equal(path.dirname(p), base) || path.basename(p) !== leaf) throw invalid();
    return p;
}
function directory(dir) {
    const info = stat(dir);
    // Refuse junctions or redirects anywhere in the path. The user can
    // still inspect the folder in their file manager.
    if (!info?.isDirectory() || info.isSymbolicLink() || !equal(fs.realpathSync.native(dir), dir)) throw invalid();
    return info;
}
function createUnder(base, leaf) {
    directory(base);
    const dir = child(base, leaf);
    if (!stat(dir)) fs.mkdirSync(dir, { mode: 0o700 });
    directory(dir);
    return dir;
}
function removeEmpty(dir) {
    try { directory(dir); fs.rmdirSync(dir); }
    catch { /* An occupied or inaccessible folder must be left intact. */ }
}
function move(source, target) {
    if (stat(target)) throw new Error('原位置已被占用。保留两份，请先处理同名目录。');
    try { fs.renameSync(source, target); }
    catch (e) {
        if (e.code === 'EXDEV') throw new Error('技能和本机存档位于不同磁盘，无法直接移动。');
        throw new Error('移动未完成，请检查目录权限或文件占用情况。');
    }
}

/** A slot holds exactly one whole directory in its original form. Never
 * follow links, copy across drives, overwrite a destination or purge files.
 * The slot binds the original root and leaf so a different machine/profile
 * cannot silently restore a shared skill to the wrong place. */
export function createSkillArchive({ home, sharedHome, readSkill }) {
    const roots = { user: path.resolve(home, 'skills'), shared: path.resolve(sharedHome, 'skills') };
    const archive = path.resolve(home, 'skill-archive');
    const stamp = (source, leaf) => hash([key(roots[source]), leaf]).slice(0, 24);

    function origin(file) {
        if (typeof file !== 'string' || !path.isAbsolute(file) || file !== path.normalize(file) ||
            path.basename(file) !== 'SKILL.md') return '';
        const parent = path.dirname(path.dirname(file));
        if (equal(parent, roots.shared)) return 'shared';
        return equal(parent, roots.user) ? 'user' : '';
    }
    function inspect(base, leaf, source) {
        directory(base);
        const dir = child(base, leaf);
        const folder = directory(dir);
        const file = path.join(dir, 'SKILL.md');
        const info = stat(file);
        if (!info?.isFile() || info.isSymbolicLink() || !equal(fs.realpathSync.native(file), file)) throw invalid();
        const skill = readSkill(dir, 'user');
        if (!skill || typeof skill.name !== 'string' || !skill.name.trim()) throw invalid();
        const revision = hash([key(dir), skill.name, ...[folder, info].flatMap(s =>
            [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].map(String))]);
        return { name: skill.name, label: skill.label || '', source, dir, revision };
    }
    function preview(file) {
        const source = origin(file);
        if (!source) throw invalid();
        const item = inspect(roots[source], path.basename(path.dirname(file)), source);
        if (!equal(path.join(item.dir, 'SKILL.md'), file)) throw invalid();
        return item;
    }
    function archived(id) {
        const match = typeof id === 'string' && id.match(slot);
        if (!match) throw invalid();
        const [, source, time, expected] = match;
        directory(archive);
        const box = child(archive, id);
        directory(box);
        const files = fs.readdirSync(box);
        const leaf = files[0];
        if (files.length !== 1 || stamp(source, leaf) !== expected) throw invalid();
        const item = inspect(box, leaf, source);
        const target = child(roots[source], leaf);
        return { ...item, id, moved: Number(time), target, occupied: Boolean(stat(target)) };
    }
    function list() {
        const items = [];
        let unreadable = 0;
        if (stat(archive)) {
            directory(archive);
            for (const id of fs.readdirSync(archive)) {
                if (!slot.test(id)) continue;
                try { items.push(archived(id)); }
                catch { unreadable++; }
            }
        }
        return { items: items.sort((a, b) => b.moved - a.moved), unreadable };
    }
    function put(file, revision) {
        const item = preview(file);
        if (item.revision !== revision) throw changed();
        const leaf = path.basename(item.dir);
        const id = [item.source, Date.now(), stamp(item.source, leaf), randomUUID()].join('-');
        createUnder(home, 'skill-archive');
        const box = child(archive, id);
        fs.mkdirSync(box, { mode: 0o700 });
        try {
            directory(box);
            if (preview(file).revision !== revision) throw changed();
            move(item.dir, child(box, leaf));
        } catch (error) {
            removeEmpty(box);
            throw error;
        }
        return id;
    }
    function restore(id, revision) {
        const item = archived(id);
        if (item.revision !== revision) throw changed();
        const root = roots[item.source];
        createUnder(path.dirname(root), 'skills');
        move(item.dir, item.target);
        removeEmpty(path.dirname(item.dir));
    }
    return { origin, preview, list, put, restore };
}
