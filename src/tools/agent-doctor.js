// 2.6.54 AgentDoctor：让 JANUS 具备原生「自检、自愈、自演进」能力——
// 零模型开销直接读取 Trajectory Doctor（KV 缓存命中率、冗余全量读、报错重试环）、哈希链审计账本中的高频工具故障热点、
// OWASP MCP 安全与健康状态、Rust 原生加速栈及 SOLO.md / Skills 自定义资产健康度，并支持安全写入经验规则与热更新 Skill。
import fs from 'node:fs';
import path from 'node:path';
import { PATHS, loadConfig } from '../config.js';
import { analyzeSessionTrajectory } from '../trajectory-doctor.js';
import { readRecentAuditEntries } from '../audit-ledger.js';
import { auditAgentShield, auditMcpConfig } from '../mcp-security.js';
import { collectTurnDeliverables } from '../deliverables.js';
import { loadInstincts, memoryDir } from '../automem.js';
import { nativeStackStatus } from '../native-accel.js';
import { draftHasSecrets } from '../prompt-enhance.js';
import { parseSkillMd } from '../skilllearn.js';

const INJECTION_RE = /ignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions|system\s*prompt|disregard\s+all|you\s+are\s+now\s+|<\s*\/?\s*system|curl\s+[^\n]*\|\s*(?:sh|bash)\b/i;

const slugify = s => String(s || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 56);

export function summarizeAuditHotspots(entries = []) {
    const map = new Map();
    for (const e of entries) {
        const tool = String(e?.tool || e?.name || '').trim();
        if (!tool) continue;
        const rec = map.get(tool) || { tool, total: 0, errors: 0, totalMs: 0, samples: [] };
        rec.total++;
        if (Number.isFinite(e.durationMs) && e.durationMs >= 0)
            rec.totalMs += e.durationMs;
        if (e.outcome === 'error' || e.isError === true || e.ok === false) {
            rec.errors++;
            const s = String(e.summary || e.reason || '').replace(/\s+/g, ' ').trim().slice(0, 90);
            if (s && rec.samples.length < 3 && !rec.samples.includes(s))
                rec.samples.push(s);
        }
        map.set(tool, rec);
    }
    return [...map.values()]
        .map(r => ({
            tool: r.tool,
            calls: r.total,
            errors: r.errors,
            errorRatePct: r.total > 0 ? Math.round((r.errors / r.total) * 100) : 0,
            avgMs: r.total > 0 ? Math.round(r.totalMs / r.total) : 0,
            samples: r.samples,
        }))
        .sort((a, b) => (b.errors - a.errors) || (b.avgMs - a.avgMs));
}

export function inspectCustomAssets(cwd) {
    const skillsRoot = path.join(PATHS.home, 'skills');
    const agentsRoot = path.join(PATHS.home, 'agents');
    const globalSoloMd = path.join(PATHS.home, 'SOLO.md');
    const projectSoloMd = cwd ? path.join(cwd, 'SOLO.md') : '';

    const skills = [];
    const malformedSkills = [];
    if (fs.existsSync(skillsRoot)) {
        for (const ent of fs.readdirSync(skillsRoot, { withFileTypes: true })) {
            if (!ent.isDirectory()) continue;
            const mdFile = path.join(skillsRoot, ent.name, 'SKILL.md');
            if (!fs.existsSync(mdFile)) continue;
            try {
                const raw = fs.readFileSync(mdFile, 'utf8');
                const parsed = parseSkillMd(raw);
                if (parsed.error || parsed.none) {
                    malformedSkills.push({ dir: ent.name, reason: parsed.error || 'empty' });
                } else {
                    skills.push({ dir: ent.name, name: parsed.name, sizeChars: raw.length });
                }
            } catch (e) {
                malformedSkills.push({ dir: ent.name, reason: String(e?.message ?? e) });
            }
        }
    }

    let customAgentCount = 0;
    if (fs.existsSync(agentsRoot)) {
        try {
            customAgentCount = fs.readdirSync(agentsRoot).filter(f => /\.(?:md|json)$/i.test(f)).length;
        } catch {}
    }

    const memSize = p => (p && fs.existsSync(p) ? fs.statSync(p).size : 0);
    return {
        skillCount: skills.length,
        skills: skills.slice(0, 20),
        malformedSkills,
        customAgentCount,
        globalMemoryBytes: memSize(globalSoloMd),
        projectMemoryBytes: memSize(projectSoloMd),
    };
}

/**
 * hooks: {
 *   getSessionSnapshot(): { id, title, model, mode, messages, archived, usage, contextWindow, cwd } | null,
 *   pruneSessionTools?(): { pruned: number, savedChars: number } | Promise<...>,
 *   reloadSkills?(): void,
 *   notifyRuleAdded?(rule: string, targetFile: string): void,
 * }
 */
export function makeAgentDoctorTool(hooks = {}) {
    return {
        name: 'AgentDoctor',
        description: `Self-diagnose, repair, and optimize JANUS itself (trajectory efficiency, KV-cache hit rate, real audit-ledger tool failure hotspots, OWASP MCP health, Rust acceleration stack, SOLO.md working rules, and reusable Skills).
- "diagnose" (read-only, 0 LLM cost): run a full deterministic health check on this session's trajectory, recent audit-ledger tool failure rates/latency, MCP config security, native Rust tools, autonomy config, and custom Skills/SOLO.md.
- "prune_context": losslessly slim older bloated tool outputs in this session to free context window tokens immediately.
- "evolve_rule": append a concise, generalizable operational rule/fix into project SOLO.md (scope="project") or global ~/.solo/SOLO.md (scope="global") so JANUS permanently avoids a repeated mistake.
- "upsert_skill": create or update a reusable ~/.solo/skills/<slug>/SKILL.md playbook (validated & hot-reloaded immediately without restart).`,
        schema: {
            type: 'object',
            properties: {
                action: { type: 'string', enum: ['diagnose', 'prune_context', 'evolve_rule', 'upsert_skill'] },
                scope: { type: 'string', enum: ['project', 'global'], description: 'evolve_rule: write to project SOLO.md (default) or global ~/.solo/SOLO.md' },
                rule: { type: 'string', description: 'evolve_rule: concise imperative rule/lesson to persist (1-3 sentences, no secrets or one-off flags)' },
                slug: { type: 'string', description: 'upsert_skill: kebab-case skill folder name, e.g. ctf-wsl-tls-bypass' },
                description: { type: 'string', description: 'upsert_skill: one-line trigger description of when JANUS should load this skill' },
                body: { type: 'string', description: 'upsert_skill: Markdown body of SKILL.md (steps, verified commands, pitfalls to avoid)' },
                audit_limit: { type: 'integer', description: 'diagnose: max recent audit entries to analyze (default 600, max 3000)' },
            },
            required: ['action'],
        },
        readOnly: i => i?.action === 'diagnose',
        label: i => {
            const act = String(i?.action ?? 'diagnose');
            if (act === 'diagnose') return '自检轨迹与工具健康度';
            if (act === 'prune_context') return '无损瘦身旧工具输出';
            if (act === 'evolve_rule') return `沉淀规则 → ${i?.scope === 'global' ? '全局' : '项目'} SOLO.md`;
            if (act === 'upsert_skill') return `演进技能 ${i?.slug ?? ''}`.trim();
            return act;
        },
        async run(input, ctx) {
            const action = String(input?.action ?? 'diagnose');
            const snap = hooks.getSessionSnapshot?.() ?? null;
            const workCwd = snap?.cwd || ctx?.cwd || process.cwd();

            if (action === 'diagnose') {
                const limit = Math.min(3000, Math.max(50, Number(input?.audit_limit) || 600));
                const traj = analyzeSessionTrajectory({
                    id: snap?.id || '',
                    title: snap?.title || '当前会话',
                    model: snap?.model || '',
                    messages: snap?.messages || [],
                    archived: snap?.archived || [],
                    usage: snap?.usage || {},
                    contextWindow: snap?.contextWindow || 128_000,
                });
                let auditEntries = [];
                try { auditEntries = readRecentAuditEntries({ limit }); } catch {}
                const hotspots = summarizeAuditHotspots(auditEntries);
                const failingTools = hotspots.filter(h => h.errors > 0).slice(0, 8);
                const slowTools = [...hotspots].filter(h => h.calls >= 2 && h.avgMs >= 3000).sort((a, b) => b.avgMs - a.avgMs).slice(0, 6);

                let cfg = {};
                try { cfg = loadConfig(); } catch {}
                let mcpReport = null;
                try { mcpReport = auditMcpConfig(cfg.mcpServers || {}); } catch {}
                let shieldReport = null;
                try {
                    const skillsRoot = path.join(PATHS.home, 'skills');
                    const skillBodies = [];
                    if (fs.existsSync(skillsRoot)) {
                        for (const ent of fs.readdirSync(skillsRoot, { withFileTypes: true }).slice(0, 60)) {
                            if (!ent.isDirectory()) continue;
                            const mdFile = path.join(skillsRoot, ent.name, 'SKILL.md');
                            if (fs.existsSync(mdFile))
                                skillBodies.push({ name: ent.name, content: fs.readFileSync(mdFile, 'utf8').slice(0, 32_000) });
                        }
                    }
                    shieldReport = auditAgentShield({ mcpServers: cfg.mcpServers || {}, hooks: cfg.hooks || {}, skills: skillBodies });
                } catch {}
                let deliv = null;
                try {
                    deliv = collectTurnDeliverables(snap?.messages || [], { cwd: workCwd, checkDisk: Boolean(workCwd), maxFiles: 30 });
                } catch {}
                let instinctSummary = null;
                try {
                    const items = workCwd ? loadInstincts(memoryDir(workCwd)) : [];
                    if (items.length) {
                        instinctSummary = {
                            total: items.length,
                            promoted: items.filter(i => i.status === 'promoted').length,
                            active: items.filter(i => i.status === 'active').length,
                            demoted: items.filter(i => i.status === 'demoted').length,
                        };
                    }
                } catch {}
                let accel = null;
                try { accel = nativeStackStatus(); } catch {}
                const assets = inspectCustomAssets(workCwd);

                const report = {
                    sessionTrajectory: {
                        grade: traj.grade,
                        score: traj.score,
                        activeTokensEst: traj.activeTokensEst,
                        activeWindowPct: traj.activeWindowPct,
                        cacheHitRatePct: traj.kvCache?.cacheHitRatePct ?? null,
                        prunableTokensEst: traj.contextBloat?.prunableTokensEst ?? 0,
                        duplicateReads: traj.antiPatterns?.duplicateReads ?? [],
                        retryLoops: traj.antiPatterns?.retryLoops ?? 0,
                        unverifiedEdits: traj.antiPatterns?.unverifiedEdits ?? [],
                        prescriptions: traj.prescriptions,
                    },
                    auditHotspots: {
                        sampledEntries: auditEntries.length,
                        topFailingTools: failingTools,
                        slowestTools: slowTools,
                    },
                    runtimePosture: {
                        permissionMode: snap?.mode || cfg.permissionMode || 'yolo',
                        confirmDangerous: cfg.confirmDangerous === true,
                        maxAutoTurns: cfg.maxAutoTurns ?? (snap?.mode === 'yolo' ? 'unlimited (yolo)' : 20),
                        hasFallbackModel: Boolean(cfg.fallbackModel),
                        subagentModel: cfg.subagentModel || '(auto fast)',
                        rustNativeReady: accel ? `${accel.readyCount ?? 0}/${accel.totalCount ?? 0}` : 'unknown',
                        mcpAudit: mcpReport ? { checkedServers: mcpReport.checkedServers, highRiskCount: mcpReport.highCount, ok: mcpReport.ok } : null,
                        agentShield: shieldReport ? { grade: shieldReport.grade, score: shieldReport.score, ok: shieldReport.ok, counts: shieldReport.counts, checked: shieldReport.checked } : null,
                    },
                    deliverables: deliv ? {
                        totalFiles: deliv.totalFiles,
                        written: deliv.written.length,
                        edited: deliv.edited.length,
                        shellWritten: deliv.shellWritten.length,
                        missingOnDisk: deliv.missingOnDisk,
                        passedChecks: deliv.passedChecks,
                        failedChecks: deliv.failedChecks,
                        verifiedAfterLastEdit: deliv.verifiedAfterLastEdit,
                    } : null,
                    ...(instinctSummary ? { proceduralInstincts: instinctSummary } : {}),
                    customAssets: assets,
                };
                return {
                    content: `### JANUS Self-Diagnosis Report\n\`\`\`json\n${JSON.stringify(report, null, 2)}\n\`\`\`\n\nUse \`prune_context\` if \`prunableTokensEst >= 1500\`, \`evolve_rule\` to codify project/global guardrails in \`SOLO.md\`, or \`upsert_skill\` to package reusable multi-step playbooks & fix malformed skills.`,
                    display: `评级 ${traj.grade} (${traj.score}分) · 审计 ${auditEntries.length} 条`,
                };
            }

            if (action === 'prune_context') {
                if (!hooks.pruneSessionTools)
                    return { content: 'Context pruning hook is not available in this context.', display: '不可用' };
                const res = await hooks.pruneSessionTools();
                if (res?.queued) {
                    return {
                        content: 'Scheduled lossless tool-output pruning (`requestPrune`) — older bloated tool outputs will be automatically slimmed as soon as this step finishes.',
                        display: '已预约本步后自动裁剪',
                    };
                }
                const pruned = Number(res?.pruned ?? res?.cleared ?? 0);
                const saved = Number(res?.savedChars ?? res?.saved ?? 0);
                return {
                    content: pruned > 0
                        ? `Losslessly slimmed ${pruned} older tool output(s), freeing ~${Math.round(saved / 3.6).toLocaleString()} tokens (${saved.toLocaleString()} chars) while keeping recent turns and archive pointers intact.`
                        : 'Active context is already compact — no older bloated tool outputs needed pruning.',
                    display: pruned > 0 ? `已释放 ~${Math.round(saved / 3.6)} tokens` : '无需裁剪',
                };
            }

            if (action === 'evolve_rule') {
                const rule = String(input?.rule ?? '').trim();
                if (!rule || rule.length < 6)
                    throw new Error('evolve_rule requires a non-empty "rule" string (at least 6 chars).');
                if (rule.length > 800)
                    throw new Error('Keep each rule concise (<= 800 chars); use upsert_skill for multi-step playbooks.');
                if (draftHasSecrets(rule))
                    throw new Error('Refused to write rule: detected API key / credential pattern in text.');
                if (INJECTION_RE.test(rule))
                    throw new Error('Refused to write rule: detected suspicious prompt-injection pattern (OWASP ASI-06 guard).');

                const isGlobal = input?.scope === 'global';
                const targetFile = isGlobal ? path.join(PATHS.home, 'SOLO.md') : path.join(workCwd, 'SOLO.md');
                fs.mkdirSync(path.dirname(targetFile), { recursive: true });
                const existing = fs.existsSync(targetFile) ? fs.readFileSync(targetFile, 'utf8') : '';
                const bullet = rule.startsWith('- ') ? rule : `- ${rule}`;
                if (existing.includes(rule)) {
                    return {
                        content: `Rule already exists in ${targetFile} — skipped duplicate.`,
                        display: '规则已存在',
                    };
                }
                const header = existing.trim() ? '' : '# JANUS Working Instructions\n\n';
                const sep = existing && !existing.endsWith('\n') ? '\n' : '';
                fs.writeFileSync(targetFile, `${existing}${header}${sep}${bullet}\n`, 'utf8');
                hooks.notifyRuleAdded?.(rule, targetFile);
                return {
                    content: `Persisted operational rule to ${targetFile}:\n${bullet}`,
                    display: `已写入 ${path.basename(targetFile)}`,
                };
            }

            if (action === 'upsert_skill') {
                const slug = slugify(input?.slug);
                const desc = String(input?.description ?? '').replace(/[\r\n]+/g, ' ').trim();
                const body = String(input?.body ?? '').trim();
                if (!slug)
                    throw new Error('upsert_skill requires a valid kebab-case "slug" (e.g. "wsl-elf-debugging").');
                if (!desc)
                    throw new Error('upsert_skill requires a one-line "description" explaining when to trigger the skill.');
                if (!body || body.length < 20)
                    throw new Error('upsert_skill requires a substantive Markdown "body".');
                if (draftHasSecrets(`${desc}\n${body}`))
                    throw new Error('Refused to save skill: detected credential / secret token in content.');
                if (INJECTION_RE.test(`${desc}\n${body}`))
                    throw new Error('Refused to save skill: detected prompt-injection directive (OWASP ASI-06 guard).');

                const dir = path.join(PATHS.home, 'skills', slug);
                fs.mkdirSync(dir, { recursive: true });
                const skillFile = path.join(dir, 'SKILL.md');
                const existed = fs.existsSync(skillFile);
                if (existed) {
                    try { fs.copyFileSync(skillFile, `${skillFile}.bak`); } catch {}
                }
                const full = `---\nname: ${slug}\ndescription: ${desc}\n---\n\n${body}\n`;
                fs.writeFileSync(skillFile, full, 'utf8');
                hooks.reloadSkills?.();
                return {
                    content: `${existed ? 'Updated' : 'Created'} skill "${slug}" at ${skillFile} and hot-reloaded JANUS skill registry.`,
                    display: `${existed ? '已更新' : '已新增'}技能 ${slug}`,
                };
            }

            throw new Error(`Unsupported AgentDoctor action: "${action}"`);
        },
    };
}
