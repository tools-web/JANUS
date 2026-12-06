import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { PATHS } from '../config.js';

export const PortableCheckTool = {
    name: 'PortableCheck',
    description: 'Check the portable CTF knowledge base included with the Solo folder. Reports the actual path, missing or changed baseline files, and where dependency instructions live.',
    schema: { type: 'object', properties: {} },
    readOnly: true,
    label: () => '检查便携知识库',
    async run() {
        if (!PATHS.portableSkills)
            return { content: '此安装目录尚未启用便携知识库', display: '未启用' };
        const root = path.dirname(PATHS.portableSkills);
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
        return {
            content: JSON.stringify({
                path: path.join(PATHS.portableSkills, manifest.skill),
                checked: manifest.files.length, missing, changed,
                dependencies: path.join(PATHS.portableSkills, manifest.skill, 'references', 'tools-setup.md'),
            }),
            display: missing.length ? `缺 ${missing.length} 项` : changed.length ? `已更新 ${changed.length} 项` : '完整',
        };
    },
};
