import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { PATHS } from '../config.js';

/**
 * 按 manifest.json 核对便携知识库：缺了哪些、和随包基线不一样的有哪些。
 * 2.6.77：单独拿出来，测试用夹具目录核对逻辑——以前测试直接拿安装目录里真实的知识库断言「一项都没变」，
 * 而 Agent 解完题往 ctf-kb/SKILL.md 追加套路本来就是设计内的，用户用一阵子测试就挂。
 */
export function checkPortableKb(root) {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
    const missing = [];
    const changed = [];
    for (const entry of manifest.files) {
        const file = path.resolve(root, entry.path);
        if (!file.startsWith(root + path.sep))
            throw new Error('便携清单路径越界');
        if (!fs.existsSync(file)) {
            missing.push(entry.path);
            continue;
        }
        const hash = createHash('sha256').update(fs.readFileSync(file)).digest('hex');
        if (hash !== entry.sha256)
            changed.push(entry.path);
    }
    return { manifest, missing, changed };
}

/** 安装器升级时另存随包新版的目录（相对便携根目录），与 scripts/installer-transaction.cs 的 PortableUpdates 一致 */
export const SHIPPED_COPIES_DIR = 'kb-updates';

/**
 * 覆盖升级不再替换 Agent / 用户改过的知识库文件：保留个人版本，随包新版另存到 kb-updates/<版本>/<原相对路径>。
 * 列出这些待合并的随包新版；merged = 原位置的文件已经以随包新版的全文开头（合并完了，副本可以删）。
 */
export function listShippedCopies(root) {
    const base = path.join(root, SHIPPED_COPIES_DIR);
    let versions;
    try {
        versions = fs.readdirSync(base, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name).sort();
    }
    catch {
        return [];
    }
    const found = [];
    for (const version of versions) {
        const top = path.join(base, version);
        const walk = (dir) => {
            for (const d of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
                const full = path.join(dir, d.name);
                if (d.isDirectory())
                    walk(full);
                else if (d.isFile()) {
                    const rel = path.relative(top, full).split(path.sep).join('/');
                    const yours = path.join(root, ...rel.split('/'));
                    let merged = false;
                    try {
                        const copy = fs.readFileSync(full);
                        const mine = fs.readFileSync(yours);
                        merged = mine.length >= copy.length && mine.subarray(0, copy.length).equals(copy);
                    }
                    catch { /* 原位置的文件被删了：照常列出，让 Agent 决定 */ }
                    found.push({ version, path: rel, copy: `${SHIPPED_COPIES_DIR}/${version}/${rel}`, merged });
                }
            }
        };
        walk(top);
    }
    return found;
}

export const PortableCheckTool = {
    name: 'PortableCheck',
    description: 'Check the portable CTF knowledge base included with the Solo folder. Reports the actual path, missing or changed baseline files, newer shipped versions an upgrade saved beside files you edited (kb-updates/, to merge), and where dependency instructions live.',
    schema: { type: 'object', properties: {} },
    readOnly: true,
    label: () => '检查便携知识库',
    async run() {
        if (!PATHS.portableSkills)
            return { content: '此安装目录尚未启用便携知识库', display: '未启用' };
        const root = path.resolve(path.dirname(PATHS.portableSkills));
        const { manifest, missing, changed } = checkPortableKb(root);
        const shipped = listShippedCopies(root);
        const pending = shipped.filter(s => !s.merged).length;
        const status = missing.length ? `缺 ${missing.length} 项` : changed.length ? `已更新 ${changed.length} 项` : '完整';
        return {
            content: JSON.stringify({
                path: path.join(PATHS.portableSkills, manifest.skill),
                checked: manifest.files.length, missing, changed,
                ...(changed.length ? { changedNote: 'changed = differs from the shipped baseline; expected after knowledge was appended to the knowledge base, not corruption' } : {}),
                ...(shipped.length ? {
                    shippedUpdates: shipped.map(s => ({ file: s.path, yours: path.join(root, ...s.path.split('/')), shippedCopy: path.join(root, ...s.copy.split('/')), version: s.version, merged: s.merged })),
                    shippedUpdatesNote: 'An upgrade never overwrites knowledge files you or the Agent edited: it kept your file and saved the newer shipped version as shippedCopy. Compare them, merge what is useful into your file (for example re-append your additions to the shipped text), then delete shippedCopy. merged=true: your file already starts with the whole shipped text, so shippedCopy can simply be deleted.',
                } : {}),
                dependencies: path.join(PATHS.portableSkills, manifest.skill, 'references', 'tools-setup.md'),
            }),
            display: pending ? `${status} · 随包新版 ${pending} 份待合并` : status,
        };
    },
};
