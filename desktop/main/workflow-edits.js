import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { PATHS } from '../../src/config.js';
import { renameSyncRetry } from '../../src/fsretry.js';
import { loadWorkflows, normalize, workflowRevision } from '../../src/workflow.js';

const changed = '原模板已更改、移走或删除。当前内容还在，可以另存副本。';
const conflict = () => ({ conflict: true, message: changed });
const supported = id => /^[\w.-]{1,160}$/.test(id) && !/^[.]|[.]$|^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(id);

function directory(create) {
    const dir = path.resolve(PATHS.home, 'workflows');
    if (create) fs.mkdirSync(dir, { recursive: true });
    const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
    if (stat && (!stat.isDirectory() || stat.isSymbolicLink())) throw new Error('工作流目录不可用，请检查个人目录中的 workflows 文件夹');
    return dir;
}

// Resolve by identity in the main process. Neither a pasted path nor a stale
// catalog entry can direct a write to an arbitrary file.
function editable(dir, item, revision) {
    if (!revision || item?.scope !== 'user' || item.revision !== revision || path.dirname(path.resolve(item.path)) !== dir) return false;
    const stat = fs.lstatSync(item.path, { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) return false;
    return workflowRevision(item.path, fs.readFileSync(item.path, 'utf8')) === revision;
}

function availableId(raw, taken) {
    const slug = String(raw.name ?? '').trim().toLowerCase().replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '');
    const requested = String(raw.id ?? '').trim();
    const base = supported(requested) ? requested : supported(slug) ? slug : 'wf-' + randomUUID().slice(0, 10);
    let id = base;
    for (let suffix = 2; taken.has(id.toLowerCase()); suffix++) id = base.slice(0, 148) + '-' + suffix;
    return id;
}

export function saveWorkflowEdit(raw, intent = {}, projectDir = null) {
    const mode = intent.mode ?? 'create';
    if (!['edit', 'create', 'override'].includes(mode)) throw new Error('请重新选择保存方式');
    const dir = directory(true);
    const catalog = loadWorkflows(projectDir, true);
    const taken = new Set(catalog.map(w => w.id.toLowerCase()));
    const files = new Set(fs.readdirSync(dir).filter(f => /\.json$/i.test(f)).map(f => f.slice(0, -5).toLowerCase()));
    for (const stem of files) taken.add(stem); // even invalid or unreadable JSON occupies its filename
    const id = mode === 'create' ? availableId(raw, taken) : String(raw.id ?? '');
    const item = catalog.find(w => w.id === id);
    if (mode === 'edit' && !editable(dir, item, intent.revision)) return conflict();
    if (mode === 'override' && (item?.scope !== 'builtin' || !supported(id) || files.has(id.toLowerCase()))) return conflict();
    const data = normalize({ ...raw, id });
    const file = mode === 'edit' ? item.path : path.join(dir, id + '.json');
    const temp = path.join(dir, '.' + randomUUID() + '.tmp');
    if (mode === 'edit') fs.accessSync(file, fs.constants.W_OK);
    const permissions = mode === 'edit' ? fs.lstatSync(file).mode & 0o777 : 0o600;
    const fd = fs.openSync(temp, 'wx', permissions);
    let published = false;
    try {
        try {
            if (mode === 'edit' && process.platform !== 'win32') fs.fchmodSync(fd, permissions);
            fs.writeFileSync(fd, JSON.stringify(data, null, 2) + '\n');
            fs.fsyncSync(fd);
        } finally { fs.closeSync(fd); }
        if (mode === 'edit') {
            const stale = new Error(changed);
            try {
                renameSyncRetry(temp, file, {
                    beforeAttempt() {
                        if (directory(false) !== dir || !editable(dir, item, intent.revision)) throw stale;
                    },
                });
                published = true;
            } catch (error) {
                if (error === stale) return conflict();
                throw error;
            }
        } else {
            // An editor or a sync service may have created the name since
            // enumeration. Exclusive creation keeps that file intact.
            try { fs.copyFileSync(temp, file, fs.constants.COPYFILE_EXCL); }
            catch (e) { if (e.code === 'EEXIST') return conflict(); throw e; }
        }
    } finally {
        if (!published) fs.rmSync(temp, { force: true });
    }
    return { id, name: data.name, created: mode === 'create' };
}

export function removeWorkflowEdit(id, revision) {
    const dir = directory(false);
    const item = loadWorkflows(null, true).find(w => w.id === id);
    if (!editable(dir, item, revision)) throw new Error('原模板已变化，未删除。请刷新列表后重新检查。');
    fs.unlinkSync(item.path);
}
