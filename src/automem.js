// 项目记忆（自动记忆）：solo 在工作中记下关于你和这个项目、但代码里看不出来的事（偏好、纠正过的做法、背景），
// 下次在同一个项目里开会话时自动带上。每个项目一个目录：~/.solo/memory/<项目名>-<hash>/
//   MEMORY.md   索引，每条记忆一行；会放进系统提示词
//   *.md        一条记忆一个文件，开头是 frontmatter（name / description / type）
// 参考 ZCode / Claude Code 的做法：由模型自己判断什么值得记、自己写文件（写这个目录不用确认）。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PATHS } from './config.js';
import { redactSecrets } from './redact.js';
const INDEX = 'MEMORY.md';
const RESERVED_FILES = new Set([INDEX, 'PROGRESS.md']);
const INDEX_MAX_LINES = 200;
const INDEX_MAX_CHARS = 20_000;
/**
 * 项目的记忆目录（不会自动创建），总在本机。
 * cwd 是本机目录，或者云服务器上的项目 ssh://服务器/目录（记忆仍存在这台电脑上，换个会话也带得上）。
 */
export function memoryDir(cwd) {
    const remote = /^ssh:\/\/([^/]+)(\/.*)?$/.exec(cwd);
    const abs = remote ? `ssh://${remote[1]}${(remote[2] || '/').replace(/\/+$/, '') || '/'}` : path.resolve(cwd);
    const key = process.platform === 'win32' && !remote ? abs.toLowerCase() : abs;
    const base = remote ? `${decodeURIComponent(remote[1])}-${path.posix.basename(remote[2] || '/') || 'root'}` : path.basename(abs);
    const name = base.replace(/[^\w.一-鿿-]+/g, '-').slice(0, 40) || 'root';
    const suffix = `-${crypto.createHash('sha1').update(key).digest('hex').slice(0, 8)}`;
    const root = path.join(PATHS.home, 'memory');
    // 同一个项目换了大小写写法（Windows）时沿用已有的目录
    try {
        const hit = fs.readdirSync(root).find(n => n.endsWith(suffix));
        if (hit)
            return path.join(root, hit);
    }
    catch { }
    return path.join(root, name + suffix);
}
/** MEMORY.md 的内容（太长截断）；没有返回空字符串 */
export function loadMemoryIndex(dir) {
    let text = '';
    try {
        text = fs.readFileSync(path.join(dir, INDEX), 'utf8');
    }
    catch {
        return '';
    }
    const lines = text.replace(/\r\n/g, '\n').split('\n');
    let out = lines.slice(0, INDEX_MAX_LINES).join('\n');
    if (out.length > INDEX_MAX_CHARS)
        out = out.slice(0, INDEX_MAX_CHARS);
    if (lines.length > INDEX_MAX_LINES || text.length > INDEX_MAX_CHARS)
        out += '\n…(index truncated — keep MEMORY.md short: one line per memory)';
    return out.trim();
}
/** 解析 frontmatter 里简单的 key: value（也认 metadata 下面缩进的 type） */
export function parseFrontmatter(text) {
    const lines = text.replace(/^﻿/, '').replace(/\r\n/g, '\n').split('\n');
    if (lines[0]?.trim() !== '---')
        return {};
    const out = {};
    for (let i = 1; i < lines.length && lines[i].trim() !== '---'; i++) {
        const m = lines[i].match(/^\s*([\w-]+):\s*(.*)$/);
        if (m && m[2])
            out[m[1]] = m[2].trim().replace(/^(['"])(.*)\1$/, '$2');
    }
    return out;
}
/** 目录里的记忆文件（不含 MEMORY.md 与 PROGRESS.md），按修改时间从新到旧 */
export function listMemories(dir) {
    let files = [];
    try {
        files = fs.readdirSync(dir).filter(f => f.endsWith('.md') && !RESERVED_FILES.has(f));
    }
    catch {
        return [];
    }
    const out = [];
    for (const f of files) {
        try {
            const p = path.join(dir, f);
            const st = fs.statSync(p);
            const fm = parseFrontmatter(fs.readFileSync(p, 'utf8').slice(0, 4000));
            out.push({ file: f, name: fm.name || f.replace(/\.md$/, ''), description: fm.description || '', type: fm.type, mtime: st.mtimeMs, size: st.size });
        }
        catch { }
    }
    return out.sort((a, b) => b.mtime - a.mtime);
}
/** 删掉一条记忆，同时去掉 MEMORY.md 里指向它的那一行 */
export function removeMemory(dir, file) {
    const p = path.join(dir, path.basename(file));
    fs.rmSync(p, { force: true });
    const idx = path.join(dir, INDEX);
    try {
        const text = fs.readFileSync(idx, 'utf8');
        const kept = text.split(/\r?\n/).filter(l => !l.includes(`(${path.basename(file)})`));
        fs.writeFileSync(idx, kept.join('\n'));
    }
    catch { }
}
/**
 * 2026 长期记忆自动体检与修复（零模型开销，参考 Anthropic "The components of agent memory"）：
 * 1. 移除 MEMORY.md 中的悬空死链与重复索引；
 * 2. 将孤儿记忆文件自动补录到 MEMORY.md；
 * 3. 扫描并脱敏误写入记忆文件中的密钥 / Token（防 ASI-06 持久化密钥泄漏）。
 */
export function auditAndHealMemory(dir) {
    const stats = { ok: true, dir, total: 0, brokenRemoved: 0, duplicatesRemoved: 0, orphansIndexed: 0, secretsRedacted: 0 };
    if (!dir || !fs.existsSync(dir))
        return stats;
    const files = listMemories(dir);
    const existing = new Set(files.map(f => f.file));
    stats.total = files.length;
    // 1. 扫描所有记忆文件与索引，脱敏误保存的密钥
    for (const f of files) {
        const p = path.join(dir, f.file);
        try {
            const raw = fs.readFileSync(p, 'utf8');
            const red = redactSecrets(raw);
            if (red.count > 0) {
                fs.writeFileSync(p, red.text, 'utf8');
                stats.secretsRedacted += red.count;
            }
        }
        catch { }
    }
    // 2. 清洗 MEMORY.md：删死链、去重、补录孤儿记忆
    const idxPath = path.join(dir, INDEX);
    const rawIdx = fs.existsSync(idxPath) ? fs.readFileSync(idxPath, 'utf8') : '';
    const redIdx = redactSecrets(rawIdx);
    if (redIdx.count > 0)
        stats.secretsRedacted += redIdx.count;
    const seen = new Set();
    const keptLines = [];
    for (const line of redIdx.text.replace(/\r\n/g, '\n').split('\n')) {
        const m = line.match(/\]\(([^)\s]+\.md)\)/);
        if (!m) {
            if (line.trim() || keptLines.length)
                keptLines.push(line);
            continue;
        }
        const target = path.basename(m[1]);
        if (!existing.has(target)) {
            stats.brokenRemoved++;
            continue;
        }
        if (seen.has(target)) {
            stats.duplicatesRemoved++;
            continue;
        }
        seen.add(target);
        keptLines.push(line);
    }
    for (const f of files) {
        if (seen.has(f.file))
            continue;
        seen.add(f.file);
        keptLines.push(`- [${f.name}](${f.file})${f.description ? ` — ${f.description}` : ''}`);
        stats.orphansIndexed++;
    }
    const nextIdx = keptLines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
    if (nextIdx !== rawIdx.trim() && (nextIdx || fs.existsSync(idxPath)))
        fs.writeFileSync(idxPath, nextIdx ? `${nextIdx}\n` : '', 'utf8');
    return stats;
}
/**
 * 2026 Sleep-Time Compute × HippoRAG-2 实体关联记忆图与过期引用扫描（零模型推理开销）：
 * 1. 从每条记忆文件提取代码路径、模块标识符、工具名与主题词构建「记忆 ↔ 实体」二部图；
 * 2. 识别实体高度重合的记忆对（consolidationPairs，供 /dream 睡眠整理合并去重）；
 * 3. 若传入 projectDir，自动检查记忆里引用的相对文件路径是否已在磁盘删除（staleFileRefs）；
 * 4. 支持按查询词做 2-hop 个性化激活传播（Associative Spreading Activation）召回多跳关联记忆。
 */
export function analyzeAssociativeMemory(dir, { projectDir = '', query = '' } = {}) {
    if (!dir || !fs.existsSync(dir)) {
        return { nodes: [], consolidationPairs: [], staleFileRefs: [], ranked: [] };
    }
    const memories = listMemories(dir);
    const STOP = new Set(['the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'when', 'only', 'user', 'project', 'feedback', 'reference', 'why', 'how', 'apply']);
    const extractEntities = (text) => {
        const set = new Set();
        const s = String(text ?? '');
        for (const m of s.matchAll(/`([^`\n]{2,80})`/g)) {
            set.add(m[1].trim().toLowerCase());
        }
        for (const m of s.matchAll(/\b(?:[\w.-]+\/)+[\w.-]+\.[A-Za-z0-9]{1,8}\b/g)) {
            set.add(m[0].replace(/\\/g, '/').toLowerCase());
        }
        for (const m of s.matchAll(/\b[A-Za-z_][A-Za-z0-9_-]{3,32}\b/g)) {
            const tok = m[0].toLowerCase();
            if (!STOP.has(tok)) set.add(tok);
        }
        for (const m of s.matchAll(/[\u4e00-\u9fa5]{2,8}/g)) {
            set.add(m[0]);
        }
        return [...set].slice(0, 60);
    };

    const nodes = [];
    const entityToFiles = new Map();
    const staleFileRefs = [];

    for (const mem of memories) {
        let raw = '';
        try { raw = fs.readFileSync(path.join(dir, mem.file), 'utf8'); } catch { continue; }
        const entities = extractEntities(`${mem.name} ${mem.description}\n${raw}`);
        nodes.push({ file: mem.file, name: mem.name, description: mem.description, type: mem.type, entities });
        for (const ent of entities) {
            let list = entityToFiles.get(ent);
            if (!list) {
                list = [];
                entityToFiles.set(ent, list);
            }
            list.push(mem.file);
        }
        if (projectDir && fs.existsSync(projectDir)) {
            for (const m of raw.matchAll(/\b((?:src|desktop|test|scripts|lib|app|pkg|cmd|internal)[\\/][\w./\\-]+\.[A-Za-z0-9]{1,8})\b/g)) {
                const rel = m[1].replace(/\\/g, '/');
                const full = path.resolve(projectDir, rel);
                if (!fs.existsSync(full)) {
                    staleFileRefs.push({ memoryFile: mem.file, missingPath: rel });
                }
            }
        }
    }

    // 计算实体 Jaccard 重合度高的记忆对，提示睡眠期合并
    const consolidationPairs = [];
    for (let i = 0; i < nodes.length; i++) {
        const setA = new Set(nodes[i].entities);
        if (setA.size < 2) continue;
        for (let j = i + 1; j < nodes.length; j++) {
            const setB = new Set(nodes[j].entities);
            if (setB.size < 2) continue;
            const shared = [...setA].filter(x => setB.has(x));
            const union = new Set([...setA, ...setB]).size;
            const jaccard = union > 0 ? shared.length / union : 0;
            if (shared.length >= 3 && jaccard >= 0.28) {
                consolidationPairs.push({
                    fileA: nodes[i].file,
                    fileB: nodes[j].file,
                    jaccard: Number(jaccard.toFixed(2)),
                    sharedEntities: shared.slice(0, 6),
                });
            }
        }
    }
    consolidationPairs.sort((a, b) => b.jaccard - a.jaccard);

    // HippoRAG-2 风格 2-hop 关联传播激活检索（Query → Seed Entities → Memory Hop 1 → Co-occurring Entities → Memory Hop 2）
    let ranked = [];
    if (query && String(query).trim()) {
        const qEntities = new Set(extractEntities(query));
        const scores = new Map();
        const hop1Entities = new Map();

        for (const n of nodes) {
            let direct = 0;
            for (const e of n.entities) {
                if (qEntities.has(e)) {
                    const idf = 1 / Math.max(1, (entityToFiles.get(e)?.length ?? 1));
                    direct += 1 + idf;
                }
            }
            if (direct > 0) {
                scores.set(n.file, direct);
                for (const e of n.entities) {
                    if (!qEntities.has(e)) {
                        hop1Entities.set(e, (hop1Entities.get(e) ?? 0) + direct * 0.25);
                    }
                }
            }
        }
        // 第 2 跳扩散激活（Damping = 0.25），召回通过共享实体桥接的多跳记忆
        for (const n of nodes) {
            let spread = 0;
            for (const e of n.entities) {
                if (hop1Entities.has(e)) {
                    const df = entityToFiles.get(e)?.length ?? 1;
                    if (df <= 4) spread += hop1Entities.get(e) / df;
                }
            }
            if (spread > 0) {
                scores.set(n.file, (scores.get(n.file) ?? 0) + spread);
            }
        }
        ranked = nodes
            .filter(n => (scores.get(n.file) ?? 0) > 0)
            .map(n => ({ file: n.file, name: n.name, description: n.description, score: Number((scores.get(n.file) ?? 0).toFixed(3)) }))
            .sort((a, b) => b.score - a.score);
    }

    return {
        nodes,
        consolidationPairs: consolidationPairs.slice(0, 10),
        staleFileRefs: staleFileRefs.slice(0, 15),
        ranked,
    };
}
/** Anthropic / Letta Sleep-Time Compute & HippoRAG-2 "Dreaming" 记忆巩固提示词 */
export function dreamPrompt(dir, report, projectDir = '') {
    const graph = analyzeAssociativeMemory(dir, { projectDir });
    const instincts = loadInstincts(dir);
    const promotedInstincts = instincts.filter(it => it.status === 'promoted');
    const demotedInstincts = instincts.filter(it => it.status === 'demoted');
    const summaryParts = [];
    if (report) {
        summaryParts.push(`自动体检已完成：共 ${report.total} 条记忆文件（已清理死链 ${report.brokenRemoved}、去重 ${report.duplicatesRemoved}、补录孤儿 ${report.orphansIndexed}、脱敏误存密钥 ${report.secretsRedacted}）。`);
    }
    if (graph.staleFileRefs.length) {
        summaryParts.push(`⚠️ Sleep-Time 扫描发现 ${graph.staleFileRefs.length} 处记忆引用的源码路径在当前磁盘已不存在：${graph.staleFileRefs.slice(0, 5).map(s => `${s.memoryFile} → \`${s.missingPath}\``).join('、')}（请优先核实并清理或更新）。`);
    }
    if (graph.consolidationPairs.length) {
        summaryParts.push(`🔗 HippoRAG 实体图发现 ${graph.consolidationPairs.length} 组高度重叠的候选合并记忆对：${graph.consolidationPairs.slice(0, 4).map(p => `${p.fileA} ↔ ${p.fileB}（共享：${p.sharedEntities.slice(0, 3).join('/')}）`).join('；')}。`);
    }
    if (promotedInstincts.length) {
        summaryParts.push(`⭐ 程序性本能记忆（\`${INSTINCTS_FILE}\`）中有 ${promotedInstincts.length} 条高置信度经验（≥${INSTINCT_PROMOTE_AT}）可晋升写入 \`MEMORY.md\`：${promotedInstincts.slice(0, 4).map(i => `[${i.domain}] ${i.trigger.slice(0, 40)} → ${i.action.slice(0, 50)} (${i.confidence})`).join('；')}。`);
    }
    if (demotedInstincts.length) {
        summaryParts.push(`🧹 程序性本能记忆中有 ${demotedInstincts.length} 条低置信度/已失效条目（<${INSTINCT_DEMOTE_AT}）建议清理。`);
    }
    const summary = summaryParts.join('\n');
    return `【/dream · 长期记忆整理与巩固（参考 Anthropic & Letta Sleep-Time Compute）】
${summary}
请对本项目的持久化记忆目录 \`${dir}\` 做一次轻量、精准的反思与整合：
1. 读取 \`${dir}/MEMORY.md\` 及相关记忆文件，同时结合本次会话里新学到的项目约定、用户偏好或已验证的避坑经验。
2. 优先处理上方标记的「高度重叠记忆对」与「失效源码路径引用」；用只读工具核实可能过期的文件路径、命令或结论，删掉已经失效或被推翻的旧记忆。
3. 严禁在记忆中保存任何密钥、Token、密码或临时一次性任务细节；保持 \`MEMORY.md\` 精炼（每条一行，控制在 120 行以内）。
4. 完成后用简洁的要点汇报：保留了什么、合并/更新了什么、清理了什么。`;
}
/** 系统提示词里的“记忆”一节。remote：云服务器会话（记忆在本机，用 LocalRead / LocalWrite / LocalEdit） */
export function memoryPrompt(dir, index, remote, opts = {}) {
    const instinctBlock = Array.isArray(opts?.instincts) && opts.instincts.length
        ? `\n${formatInstinctsPrompt(opts.instincts)}`
        : '';
    return `# Memory
You have a persistent, file-based memory for this project at \`${dir}\` (create it if missing). Writing and editing files in that directory never needs the user's approval.${remote ? `\nThis directory is on the user's own computer, not on the server: read and write it with LocalRead, LocalWrite and LocalEdit. Good things to remember in this kind of project: the server's layout and installed tools, what worked or failed in earlier sessions, and the user's preferences.` : ''}
Each memory is one Markdown file holding one fact, starting with frontmatter:
\`\`\`
---
name: short-kebab-case-name
description: one line used to decide relevance later
type: user | feedback | project | reference
---
the fact; for feedback/project add "Why:" and "How to apply:" lines
\`\`\`
- user: who the user is, their role, expertise and preferences (e.g. language, style). feedback: corrections or confirmed approaches about how you should work — include why. project: ongoing goals, decisions or constraints not visible in the code (convert relative dates to absolute). reference: pointers to external resources.
- After writing a file, add one line to \`MEMORY.md\` in the same directory: \`- [Title](file.md) — short hook\`. Check the index first and update an existing memory instead of duplicating it; delete memories that turn out to be wrong.
- Save when the user states a preference, corrects you, confirms a non-obvious approach, or tells you project background you could not infer. If they ask you to remember or forget something, do it right away.
- Do NOT save things the code, git history, SOLO.md or this conversation already records, or anything only relevant to the current task. Never save secrets.
- Memories reflect the past and may be stale: verify a remembered file, flag or command still exists before relying on it.
${index ? `\nCurrent index (\`${INDEX}\`):\n${index}` : '\nThe memory is empty so far.'}${instinctBlock}`;
}

// ───────────────────────── 2.6.79 程序性本能记忆（Instincts） ─────────────────────────
// 设计参考：affaan-m/ECC (MIT) Instincts 置信度学习 + arXiv:2512.13564 "Memory in the Age of AI Agents"
// + arXiv:2602.06052 "A Survey of Agent Memory in the Second Half" + ToolMem / Hindsight (retain-recall-reflect)。
// 100% 本地离线、零 LLM 推理开销、所有字段经 redactSecrets 脱敏后原子落盘至 <memoryDir>/instincts.json。
export const INSTINCTS_FILE = 'instincts.json';
export const INSTINCT_PROMOTE_AT = 0.8;
export const INSTINCT_DEMOTE_AT = 0.25;
const INSTINCT_GRACE_DAYS = 7;
const INSTINCT_HALF_LIFE_DAYS = 30;
const MAX_INSTINCTS = 200;
const DAY_MS = 24 * 3600_000;

const clampConf = (v) => Number(Math.max(0.1, Math.min(0.98, Number.isFinite(Number(v)) ? Number(v) : 0.5)).toFixed(3));
const instinctStatus = (conf) => (conf >= INSTINCT_PROMOTE_AT ? 'promoted' : conf < INSTINCT_DEMOTE_AT ? 'demoted' : 'active');
const normInstinctKey = (domain, trigger) => `${String(domain || 'general').trim().toLowerCase()}::${String(trigger || '').trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 160)}`;
const scrubText = (s, max = 320) => {
    const clean = redactSecrets(String(s ?? '').trim()).text.replace(/\s+/g, ' ').trim();
    return clean.slice(0, max);
};

function instinctTokens(text) {
    const s = String(text ?? '').toLowerCase();
    const out = new Set();
    for (const m of s.matchAll(/[a-z_][a-z0-9_.-]{1,32}/g))
        out.add(m[0]);
    for (const m of s.matchAll(/[\u4e00-\u9fa5]{2,6}/g))
        out.add(m[0]);
    return out;
}

/** 读取项目记忆目录下的 instincts.json；不存在或损坏时返回空数组 */
export function loadInstincts(dir) {
    if (!dir)
        return [];
    try {
        const raw = JSON.parse(fs.readFileSync(path.join(dir, INSTINCTS_FILE), 'utf8'));
        const list = Array.isArray(raw) ? raw : Array.isArray(raw?.items) ? raw.items : [];
        return list.filter(x => x && typeof x.id === 'string' && typeof x.trigger === 'string' && typeof x.action === 'string');
    }
    catch {
        return [];
    }
}

function saveInstincts(dir, items) {
    fs.mkdirSync(dir, { recursive: true });
    const sorted = items
        .slice()
        .sort((a, b) => (b.confidence - a.confidence) || ((b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0)))
        .slice(0, MAX_INSTINCTS);
    const dst = path.join(dir, INSTINCTS_FILE);
    const tmp = `${dst}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, items: sorted }, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, dst);
    return sorted;
}

/** 计算带 7 天宽限期 + 30 天半衰期的有效置信度（已多次验证的条目保留更高下限） */
export function effectiveInstinctConfidence(instinct, now = Date.now()) {
    const base = clampConf(instinct?.confidence ?? 0.5);
    const last = Number(instinct?.lastUsedAt ?? instinct?.createdAt ?? now);
    const idleDays = Math.max(0, (now - last) / DAY_MS);
    if (idleDays <= INSTINCT_GRACE_DAYS)
        return base;
    const decayDays = idleDays - INSTINCT_GRACE_DAYS;
    const factor = Math.pow(0.5, decayDays / INSTINCT_HALF_LIFE_DAYS);
    const floor = (Number(instinct?.helped) || 0) >= 2 ? base * 0.35 : base * 0.2;
    return Number(Math.max(0.1, floor + (base - floor) * factor).toFixed(3));
}

/** 写入或合并一条程序性本能记忆（重复命中按边际递减规则提升置信度，自动脱敏密钥） */
export function recordInstinct(dir, { trigger, action, domain = 'general', evidence = '', confidence = 0.5, now = Date.now() } = {}) {
    if (!dir)
        throw new Error('memory dir is required');
    const cleanTrigger = scrubText(trigger, 200);
    const cleanAction = scrubText(action, 360);
    if (!cleanTrigger || !cleanAction)
        throw new Error('trigger and action are required');
    const cleanDomain = scrubText(domain || 'general', 40).toLowerCase() || 'general';
    const cleanEvidence = scrubText(evidence, 240);
    const key = normInstinctKey(cleanDomain, cleanTrigger);
    const items = loadInstincts(dir);
    const existing = items.find(it => normInstinctKey(it.domain, it.trigger) === key);

    let saved;
    if (existing) {
        existing.action = cleanAction;
        existing.seen = (Number(existing.seen) || 1) + 1;
        existing.confidence = clampConf(existing.confidence + (1 - existing.confidence) * 0.2);
        existing.status = instinctStatus(existing.confidence);
        existing.lastUsedAt = now;
        if (cleanEvidence)
            existing.evidence = cleanEvidence;
        saved = existing;
    }
    else {
        const initConf = clampConf(confidence);
        saved = {
            id: `ins_${crypto.createHash('sha1').update(`${key}:${now}`).digest('hex').slice(0, 10)}`,
            domain: cleanDomain,
            trigger: cleanTrigger,
            action: cleanAction,
            evidence: cleanEvidence,
            confidence: initConf,
            status: instinctStatus(initConf),
            seen: 1,
            helped: 0,
            failed: 0,
            createdAt: now,
            lastUsedAt: now,
        };
        items.push(saved);
    }
    saveInstincts(dir, items);
    return { ...saved };
}

/** 按实际验证结果强化或惩罚某条本能记忆（outcome: 'helped' | 'failed'） */
export function reinforceInstinct(dir, id, outcome, { evidence = '', now = Date.now() } = {}) {
    const items = loadInstincts(dir);
    const target = items.find(it => it.id === id);
    if (!target)
        return null;
    if (outcome === 'helped') {
        target.helped = (Number(target.helped) || 0) + 1;
        target.confidence = clampConf(target.confidence + (1 - target.confidence) * 0.25);
    }
    else if (outcome === 'failed') {
        target.failed = (Number(target.failed) || 0) + 1;
        target.confidence = clampConf(target.confidence * 0.65);
    }
    else {
        throw new Error(`Invalid instinct outcome: ${outcome}`);
    }
    target.status = instinctStatus(target.confidence);
    target.lastUsedAt = now;
    if (evidence)
        target.evidence = scrubText(evidence, 240);
    saveInstincts(dir, items);
    return { ...target };
}

/** 按有效置信度与词元重合度召回最相关的程序性本能记忆 */
export function recallInstincts(dir, query = '', { domain, limit = 6, minConfidence = 0.4, now = Date.now() } = {}) {
    const items = loadInstincts(dir);
    const wantDomain = domain ? String(domain).trim().toLowerCase() : '';
    const qTokens = instinctTokens(query);
    const scored = [];
    for (const it of items) {
        if (it.status === 'demoted')
            continue;
        if (wantDomain && it.domain !== wantDomain)
            continue;
        const eff = effectiveInstinctConfidence(it, now);
        if (eff < minConfidence)
            continue;
        if (qTokens.size === 0) {
            scored.push({ ...it, effectiveConfidence: eff, score: eff });
            continue;
        }
        const hayTokens = instinctTokens(`${it.domain} ${it.trigger} ${it.action}`);
        let overlap = 0;
        for (const t of qTokens)
            if (hayTokens.has(t))
                overlap++;
        if (overlap > 0) {
            const score = Number(((overlap / Math.sqrt(qTokens.size)) * eff).toFixed(4));
            scored.push({ ...it, effectiveConfidence: eff, score });
        }
    }
    return scored
        .sort((a, b) => (b.score - a.score) || (b.effectiveConfidence - a.effectiveConfidence))
        .slice(0, Math.max(1, limit));
}

/**
 * ToolMem 风格零开销规则提炼：从「失败工具调用 → 随后成功恢复调用」配对中提取候选本能记忆。
 * 只在命中明确可复用模式时返回候选（confidence=0.45），避免把一次性噪音写入长期记忆。
 */
export function extractInstinctFromRecovery(failedCall, errorText, succeededCall) {
    if (!failedCall?.name || !succeededCall?.name || !errorText)
        return null;
    const err = String(errorText);
    const failCmd = String(failedCall.input?.command ?? '');
    const okCmd = String(succeededCall.input?.command ?? '');
    const isShell = (n) => ['Bash', 'PowerShell', 'LocalBash', 'LocalPowerShell'].includes(n);

    const mod = /No module named ['"]?([\w.-]+)['"]?/i.exec(err);
    if (mod) {
        const pkg = mod[1];
        if (isShell(succeededCall.name) && /\bwsl(?:\.exe)?\b/i.test(okCmd) && !/\bwsl(?:\.exe)?\b/i.test(failCmd)) {
            return {
                domain: 'python-env',
                trigger: `Windows Python lacks module ${pkg}`,
                action: `Run via wsl python3 where ${pkg} is available instead of Windows Python`,
                evidence: `${failedCall.name} failed (${mod[0]}) -> succeeded with ${succeededCall.name} via wsl`,
                confidence: 0.45,
            };
        }
        if (!isShell(succeededCall.name) && succeededCall.name !== failedCall.name) {
            return {
                domain: 'tooling',
                trigger: `Missing Python module ${pkg}`,
                action: `Prefer built-in ${succeededCall.name} tool instead of installing ${pkg}`,
                evidence: `${failedCall.name} (${mod[0]}) -> ${succeededCall.name} succeeded`,
                confidence: 0.45,
            };
        }
    }
    if (isShell(failedCall.name) && isShell(succeededCall.name)) {
        if (/&&|\|\|/.test(failCmd) && /ParserError|token '&&'|token '\|\|'|不是有效的语句分隔符/i.test(err) && okCmd.includes(';')) {
            return {
                domain: 'powershell',
                trigger: 'PowerShell 5.1 rejects && / || command chaining',
                action: 'Chain statements with ";" and check $LASTEXITCODE in Windows PowerShell 5.1',
                evidence: 'ParserError recovered after switching chaining operator to ";"',
                confidence: 0.55,
            };
        }
        if (/SEC_E_MESSAGE_ALTERED|schannel|0x8009030f|curl:\s*\(35\)/i.test(err) && (/\bpython|\bwsl\s+curl|--ssl-no-revoke/i.test(okCmd))) {
            return {
                domain: 'network',
                trigger: 'Windows curl Schannel TLS handshake error',
                action: 'Switch to wsl curl, Python urllib/requests, or curl --http1.1 --ssl-no-revoke -k',
                evidence: 'TLS error recovered via alternative TLS stack',
                confidence: 0.5,
            };
        }
        const notFound = /['"]?([\w.-]+)['"]?:\s*command not found|['"]?([\w.-]+)['"]?\s+is not recognized/i.exec(err);
        const okBin = /^\s*(?:&\s*)?['"]?([\w./\\-]+)['"]?/.exec(okCmd)?.[1];
        const missBin = notFound?.[1] || notFound?.[2];
        if (missBin && okBin && path.basename(okBin).toLowerCase() !== missBin.toLowerCase()) {
            return {
                domain: 'shell',
                trigger: `Command "${missBin}" unavailable on PATH`,
                action: `Use "${path.basename(okBin)}" as replacement in this environment`,
                evidence: `${missBin} missing -> ${path.basename(okBin)} succeeded`,
                confidence: 0.45,
            };
        }
    }
    if (failedCall.name === 'Edit' && /not found|could not find|modified since/i.test(err) && succeededCall.name === 'Read') {
        return {
            domain: 'editing',
            trigger: 'Edit rejected due to stale or mismatched old_string',
            action: 'Re-read exact target lines before retrying Edit',
            evidence: 'Edit mismatch recovered by Read',
            confidence: 0.45,
        };
    }
    return null;
}

/** 2.7.1：列出所有已记录的程序性本能记忆并附带实时时间衰减后的有效置信度 */
export function listInstincts(dir, { now = Date.now(), includeDemoted = true } = {}) {
    return loadInstincts(dir)
        .map(it => {
            const effectiveConfidence = effectiveInstinctConfidence(it, now);
            return {
                ...it,
                effectiveConfidence,
                effectiveStatus: it.status === 'demoted' ? 'demoted' : instinctStatus(effectiveConfidence),
            };
        })
        .filter(it => includeDemoted || it.effectiveStatus !== 'demoted')
        .sort((a, b) => (b.effectiveConfidence - a.effectiveConfidence) || ((b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0)));
}

/** 2.7.1：按 id 删除一条程序性本能记忆（不存在返回 false） */
export function removeInstinct(dir, id) {
    const key = String(id ?? '').trim();
    if (!key)
        return false;
    const items = loadInstincts(dir);
    const next = items.filter(it => it.id !== key);
    if (next.length === items.length)
        return false;
    saveInstincts(dir, next);
    return true;
}

/** 格式化高置信度本能记忆供系统提示词轻量注入（防上下文膨胀） */
export function formatInstinctsPrompt(instincts = [], { maxItems = 8 } = {}) {
    const list = (Array.isArray(instincts) ? instincts : []).slice(0, maxItems);
    if (!list.length)
        return '';
    const rows = list.map(i => `- [${i.domain} · conf=${(i.effectiveConfidence ?? i.confidence ?? 0).toFixed(2)}] When: ${i.trigger} -> Do: ${i.action}`);
    return `\nHigh-confidence procedural instincts (verify still applies before relying on them):\n${rows.join('\n')}`;
}
