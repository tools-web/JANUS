// 内部实现说明
// 系统提示词里只放名字和描述，正文在用到时才读，省上下文。
import fs from 'node:fs';
import path from 'node:path';
import { parseFrontmatter } from '../prompt.js';
function listFiles(dir, base = dir, out = []) {
    let entries = [];
    try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
    }
    catch {
        return out;
    }
    for (const e of entries) {
        if (out.length >= 40) break;
        if (e.name.startsWith('.') || e.name === 'node_modules') continue;
        const p = path.join(dir, e.name);
        if (e.isDirectory())
            listFiles(p, base, out);
        else if (e.name !== 'SKILL.md')
            out.push(path.relative(base, p).replace(/\\/g, '/'));
    }
    return out;
}
/** skills 是同一个数组：重新加载 Skills 时原地替换，工具参数随之更新 */
export function makeSkillTool(skills) {
    const tool = {
        name: 'Skill',
        description: 'Load one matching skill before acting. Use a name from the schema. Do not reload it in this conversation.',
        get schema() {
            return {
                type: 'object',
                properties: {
                    skill: { type: 'string', enum: skills.map(s => s.name), description: 'Skill name from the list' },
                },
                required: ['skill'],
            };
        },
        readOnly: true,
        label: i => String(i.skill ?? ''),
        async run(input) {
            const want = String(input.skill ?? '').trim().replace(/^[/$]/, '');
            const s = skills.find(x => x.name === want) ?? skills.find(x => x.name.toLowerCase() === want.toLowerCase() || x.label === want);
            if (!s)
                throw new Error(`Unknown skill "${want}". Choose an available name from the schema.`);
            const { body } = parseFrontmatter(fs.readFileSync(s.path, 'utf8'));
            const dir = path.dirname(s.path);
            const files = listFiles(dir);
            return {
                content: `<skill name="${s.name}" dir="${dir}">\n${body.trim()}\n</skill>${files.length ? `\n\nRelated files under the skill directory (read only when referenced):\n- ${files.join('\n- ')}` : ''}`,
                display: `已加载 ${s.label ?? s.name}`,
            };
        },
    };
    return tool;
}
