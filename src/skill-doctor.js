// 内部实现说明
// 静态扫描所有已发现的 SKILL.md（builtin / portable / user / project），只读不改文件：
//   1. YAML frontmatter 缺失或缺少 name / description；
//   2. 跨目录重名遮蔽（报告生效路径与被覆盖路径）；
//   3. description 过长（>350 字符，每轮白占静态系统提示前缀）或正文过长（>12,000 字符）；
//   4. 正文中引用的相对伴生文件（references/、scripts/、kit/、assets/）断链检测；
//   5. 外部 / 用户自定义技能中的疑似提示词注入或反 AI 改字模式告警（跳过内置防御文档类技能）。
import fs from 'node:fs';
import path from 'node:path';
import { bundledSkillsDir, skillDirs } from './prompt.js';
import { detectCtfTrap, detectInjection } from './injection.js';

const MAX_DESC_CHARS = 350;
const MAX_BODY_CHARS = 12_000;
const REL_REF_RE = /(?:^|[\s`('"(])((?:references|scripts|kit|assets)\/[A-Za-z0-9._/-]+\.[A-Za-z0-9]{1,10})(?=$|[\s`)'",:;])/g;

function parseFrontmatter(raw) {
    const s = String(raw ?? '').replace(/^\uFEFF/, '');
    const m = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(s);
    if (!m)
        return { ok: false, fields: {}, body: s };
    const fields = {};
    for (const line of m[1].split(/\r?\n/)) {
        const kv = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
        if (kv)
            fields[kv[1].trim().toLowerCase()] = kv[2].trim().replace(/^['"]|['"]$/g, '');
    }
    return { ok: true, fields, body: s.slice(m[0].length) };
}

function findBrokenRefs(body, skillFile) {
    if (!body || !skillFile)
        return [];
    const baseDir = path.dirname(skillFile);
    const broken = [];
    const seen = new Set();
    // 跳过 fenced code block 里的示例命令，减少误报
    const stripped = body.replace(/```[\s\S]*?```/g, '');
    REL_REF_RE.lastIndex = 0;
    let m;
    while ((m = REL_REF_RE.exec(stripped)) !== null) {
        const rel = m[1];
        if (!rel || seen.has(rel) || rel.includes('..') || /[*<>${}]/.test(rel))
            continue;
        seen.add(rel);
        const abs = path.resolve(baseDir, rel);
        if (!abs.startsWith(baseDir + path.sep))
            continue;
        if (!fs.existsSync(abs))
            broken.push(rel);
        if (broken.length >= 8)
            break;
    }
    return broken;
}

/** 扫描 cwd 对应的全部技能目录（含被重名覆盖的副本），供 auditSkills 检测遮蔽冲突 */
export function scanSkillEntries(cwd = '', disabledNames = []) {
    const disabled = new Set(Array.isArray(disabledNames) ? disabledNames : []);
    const dirs = [
        { dir: bundledSkillsDir(), source: 'builtin' },
        ...skillDirs(cwd || process.cwd()),
    ];
    const out = [];
    const seenFiles = new Set();
    for (const d of dirs) {
        const root = typeof d === 'string' ? d : d?.dir;
        const source = typeof d === 'string' ? 'user' : (d?.source || 'user');
        if (!root || !fs.existsSync(root))
            continue;
        let kids = [];
        try {
            kids = fs.readdirSync(root, { withFileTypes: true });
        }
        catch {
            continue;
        }
        for (const k of kids) {
            if (!k.isDirectory() && !k.isSymbolicLink())
                continue;
            const file = path.join(root, k.name, 'SKILL.md');
            const norm = path.resolve(file).toLowerCase();
            if (seenFiles.has(norm) || !fs.existsSync(file))
                continue;
            seenFiles.add(norm);
            let raw = '';
            try {
                raw = fs.readFileSync(file, 'utf8');
            }
            catch {
                continue;
            }
            const fm = parseFrontmatter(raw);
            const name = fm.fields.name || k.name;
            out.push({
                name,
                description: fm.fields.description || '',
                source,
                path: file,
                enabled: !(source === 'builtin' && disabled.has(name)),
                raw,
            });
        }
    }
    return out;
}

/** 对技能条目数组执行纯静态健康体检（支持直接传入内存条目用于单测） */
export function auditSkills(entries = []) {
    const issues = [];
    const winners = new Map();
    let enabledCount = 0;
    let totalDescChars = 0;
    let totalBodyChars = 0;

    for (const s of entries ?? []) {
        const raw = typeof s.raw === 'string'
            ? s.raw
            : (s.path && fs.existsSync(s.path) ? (() => { try { return fs.readFileSync(s.path, 'utf8'); } catch { return ''; } })() : '');
        const fm = raw ? parseFrontmatter(raw) : { ok: Boolean(s.name && s.description), fields: { name: s.name || '', description: s.description || '' }, body: '' };
        const name = String(s.name || fm.fields.name || path.basename(path.dirname(s.path || 'unknown'))).trim();
        const desc = String(s.description ?? fm.fields.description ?? '').trim();
        const source = String(s.source || 'user');
        const enabled = s.enabled !== false;
        const filePath = String(s.path || '');

        if (enabled) {
            enabledCount++;
            totalDescChars += name.length + desc.length + 6;
        }
        totalBodyChars += fm.body.length;

        if (raw && !fm.ok) {
            issues.push({
                level: 'error',
                code: 'MISSING_FRONTMATTER',
                skill: name,
                source,
                path: filePath,
                message: '缺少合法 YAML frontmatter（--- name / description ---）',
                hint: '在 SKILL.md 顶部补充包含 name 与 description 的 YAML 头，否则自动触发路由会失效。',
            });
        }
        else {
            if (!fm.fields.name && !s.name) {
                issues.push({
                    level: 'error',
                    code: 'MISSING_NAME',
                    skill: name,
                    source,
                    path: filePath,
                    message: 'frontmatter 缺少 name 字段',
                    hint: '补充简短英文 kebab-case name 字段。',
                });
            }
            if (!desc) {
                issues.push({
                    level: 'warn',
                    code: 'MISSING_DESCRIPTION',
                    skill: name,
                    source,
                    path: filePath,
                    message: '缺少 description，模型无法判断何时加载此技能',
                    hint: '用 1~2 句写明适用场景与触发信号。',
                });
            }
        }

        const key = name.toLowerCase();
        if (winners.has(key)) {
            const first = winners.get(key);
            issues.push({
                level: 'info',
                code: 'SHADOWED_DUPLICATE',
                skill: name,
                source,
                path: filePath,
                message: `与更高优先级技能重名（当前生效：${first.source} · ${first.path || name}）`,
                hint: '若非有意覆盖内置技能，建议重命名或清理重复目录。',
            });
        }
        else {
            winners.set(key, { source, path: filePath });
        }

        if (desc.length > MAX_DESC_CHARS) {
            issues.push({
                level: 'warn',
                code: 'LONG_DESCRIPTION',
                skill: name,
                source,
                path: filePath,
                message: `description 过长（${desc.length} 字符 > ${MAX_DESC_CHARS}），每轮都会常驻系统提示前缀`,
                hint: '压缩为 1~2 句触发条件，把操作细则移入正文或 references/ 子文件。',
            });
        }

        if (fm.body.length > MAX_BODY_CHARS) {
            issues.push({
                level: 'info',
                code: 'LARGE_BODY',
                skill: name,
                source,
                path: filePath,
                message: `SKILL.md 正文较大（${fm.body.length} 字符 > ${MAX_BODY_CHARS}）`,
                hint: '建议按渐进式披露拆出 references/ 速查表，避免单次调用占用过多上下文。',
            });
        }

        if (filePath && fm.body) {
            const broken = findBrokenRefs(fm.body, filePath);
            if (broken.length) {
                issues.push({
                    level: 'warn',
                    code: 'BROKEN_REFERENCE',
                    skill: name,
                    source,
                    path: filePath,
                    message: `检测到 ${broken.length} 处找不到的相对引用：${broken.join(', ')}`,
                    hint: '补齐缺失文件或修正相对路径，避免 Agent 调用 Read 时空转报错。',
                });
            }
        }

        // 仅对外部 / 用户 / 项目技能扫描疑似提示词注入或反 AI 改字陷阱
        if (source !== 'builtin' && source !== 'portable' && raw) {
            const inj = detectInjection(raw);
            const traps = detectCtfTrap(raw);
            const flags = [...new Set([...inj, ...traps])];
            if (flags.length) {
                issues.push({
                    level: 'warn',
                    code: 'SUSPICIOUS_DIRECTIVE',
                    skill: name,
                    source,
                    path: filePath,
                    message: `外部技能包含可疑指令特征：${flags.slice(0, 4).join('、')}`,
                    hint: '人工复核该 SKILL.md 内容，确认不是第三方投毒或越权指令后再启用。',
                });
            }
        }
    }

    const errors = issues.filter(i => i.level === 'error').length;
    const warnings = issues.filter(i => i.level === 'warn').length;
    const infos = issues.filter(i => i.level === 'info').length;
    const score = Math.max(0, Math.min(100, 100 - errors * 18 - warnings * 5 - infos));
    const grade = score >= 90 ? 'A' : score >= 75 ? 'B' : score >= 60 ? 'C' : score >= 45 ? 'D' : 'F';

    return {
        total: (entries ?? []).length,
        uniqueCount: winners.size,
        enabledCount,
        prefixTokensEst: Math.round(totalDescChars / 3),
        totalBodyChars,
        score,
        grade,
        counts: { errors, warnings, infos },
        issues,
    };
}
