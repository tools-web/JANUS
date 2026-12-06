// Skill 工具：模型按需加载一个 Skill 的完整说明（和 Claude Code 的 Skill 工具一样）。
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
        if (out.length >= 40 || e.name.startsWith('.') || e.name === 'node_modules')
            continue;
        const p = path.join(dir, e.name);
        if (e.isDirectory())
            listFiles(p, base, out);
        else if (e.name !== 'SKILL.md')
            out.push(path.relative(base, p).replace(/\\/g, '/'));
    }
    return out;
}
/** skills 是同一个数组：重新加载 Skills 时原地替换，工具描述随之更新 */
export function makeSkillTool(skills) {
    const tool = {
        name: 'Skill',
        get description() {
            // 主 Agent 的系统提示词里有完整的描述；这里只列名字（子 Agent 也能看到有哪些）
            return `Load a skill: tested, step-by-step instructions for a specific kind of task (see "Skills" in the system prompt for when to use each). When the user's request matches a skill, call this tool FIRST — before reading code or editing — then follow the instructions it returns for the rest of the task.
Available: ${skills.map(s => (s.label ? `${s.name} (${s.label})` : s.name)).join(', ')}`;
        },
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
                throw new Error(`Unknown skill "${want}". Available: ${skills.map(x => x.name).join(', ')}`);
            const { body } = parseFrontmatter(fs.readFileSync(s.path, 'utf8'));
            const dir = path.dirname(s.path);
            const files = listFiles(dir);
            return {
                content: `<skill name="${s.name}" dir="${dir}">\n${body.trim()}\n</skill>${files.length ? `\n\nOther files in this skill (Read them with the full path only when the instructions point to them):\n${files.map(f => `- ${path.join(dir, f)}`).join('\n')}` : ''}\n\nNow follow these instructions for the user's request.`,
                display: `已加载 ${s.label ?? s.name}`,
            };
        },
    };
    return tool;
}
