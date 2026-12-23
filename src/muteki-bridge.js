import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_EVIDENCE_DIR = '/workspace/artifacts';
const VALID_SCHEMA = 'janus.muteki.handoff/v1';
const VALID_WRITE_SCOPES = new Set(['reports-only', 'evidence-only', 'workspace-scoped']);
const SECRET_PATTERNS = [
    [/-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/, 'PEM 私钥'],
    [/\bsk-(?:ant|proj|live|test)?-[A-Za-z0-9_-]{16,}\b/, 'API Secret Key'],
    [/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/, 'GitHub Token'],
    [/\bgithub_pat_[A-Za-z0-9_]{24,}\b/, 'GitHub PAT'],
    [/\bAKIA[0-9A-Z]{16}\b/, 'AWS Access Key'],
    [/\bBearer\s+[A-Za-z0-9._-]{20,}\b/i, 'Bearer Token'],
    [/https?:\/\/[^/\s:@]+:[^/\s@]+@/, 'URL 内嵌凭据'],
];
const DOMAIN_ALIASES = new Map([
    ['awd', 'attack-defense'],
    ['attack', 'attack-defense'],
    ['pentest', 'attack-defense'],
    ['dfir', 'forensics'],
    ['forensic', 'forensics'],
    ['ir', 'incident-response'],
    ['incident', 'incident-response'],
    ['dev', 'programming'],
    ['code', 'programming'],
]);
const WORKERS = {
    'attack-defense': ['recon', 'exploit-validation', 'verifier'],
    forensics: ['collector', 'timeline', 'verifier'],
    programming: ['implementer', 'tester', 'reviewer'],
    'incident-response': ['collector', 'timeline', 'containment-planner', 'verifier'],
    fusion: ['recon', 'collector', 'implementer', 'verifier'],
};

const text = (value, fallback = '') => String(value ?? fallback).trim();

function normalizeBaseUrl(value) {
    const raw = text(value);
    if (!raw) return null;
    try {
        const url = new URL(raw);
        if (!['http:', 'https:'].includes(url.protocol)) return null;
        if (url.username || url.password) return null;
        return url.toString().replace(/\/$/, '');
    } catch {
        return null;
    }
}

function normalizeDomain(value) {
    const raw = text(value, 'fusion').toLowerCase();
    return DOMAIN_ALIASES.get(raw) ?? (WORKERS[raw] ? raw : 'fusion');
}

export function readMutekiConfig(env = process.env) {
    const baseUrl = normalizeBaseUrl(env.MUTEKI_BASE_URL);
    const enabled = env.MUTEKI_ENABLE === '1' || Boolean(baseUrl);
    return {
        enabled,
        baseUrl,
        workspace: text(env.MUTEKI_WORKSPACE || env.JANUS_WORKSPACE, process.cwd()),
        runId: text(env.MUTEKI_RUN_ID) || null,
    };
}

export function buildMutekiHandoff(input = {}, env = process.env) {
    const config = readMutekiConfig(env);
    const domain = normalizeDomain(input.domain ?? input.workDomain);
    const goal = text(input.goal ?? input.prompt, '完成当前授权竞赛任务并保留可复现证据');
    const workerNames = Array.isArray(input.workers) && input.workers.length
        ? input.workers.map(item => text(item)).filter(Boolean).slice(0, 8)
        : WORKERS[domain];
    const runId = text(input.runId, config.runId || `janus-${randomUUID()}`);
    const workspace = text(input.workspace, config.workspace);
    const evidenceDir = text(input.evidenceDir ?? env.JANUS_EVIDENCE_DIR, DEFAULT_EVIDENCE_DIR);
    return {
        schema: VALID_SCHEMA,
        bridgeVersion: '0.2.0',
        generatedAt: new Date().toISOString(),
        source: 'JANUS',
        goal,
        domain,
        workspace,
        run: { id: runId, mode: 'parallel-readonly-first' },
        workers: workerNames.map((role, index) => ({
            id: `${runId}-${role}-${index + 1}`,
            role,
            tools: role === 'collector' || role === 'timeline' ? ['LocalCapabilities', 'WslEnvironment', 'WslPath'] : ['LocalCapabilities'],
            writeScope: role === 'verifier' || role === 'reviewer' ? 'reports-only' : 'evidence-only',
        })),
        evidence: {
            directory: evidenceDir,
            appendOnly: true,
            sha256: true,
            provenance: true,
            untrustedInputAsData: true,
        },
        policy: {
            parallelism: Math.min(Math.max(Number(input.parallelism) || workerNames.length, 1), 8),
            requireVerificationBeforeReport: true,
            destructiveActions: 'approval-required',
            stopOnEvidenceMismatch: true,
        },
        verification: [
            'record command, tool, timestamp, and evidence path for every material finding',
            're-run decisive checks with an independent worker when practical',
            'report only values supported by captured evidence',
        ],
        transport: {
            enabled: config.enabled,
            baseUrl: config.baseUrl,
            healthPath: '/api/health',
            credentials: 'provided by the Muteki host, never embedded in the handoff',
        },
    };
}

/**
 * Deterministically validates a janus.muteki.handoff/v1 manifest (object or JSON string).
 * Verifies schema, worker isolation, evidence integrity invariants, approval gates, and scans for accidental credential leaks.
 */
export function validateMutekiHandoff(raw) {
    const errors = [];
    const warnings = [];
    let manifest = raw;
    if (typeof raw === 'string') {
        try {
            manifest = JSON.parse(raw);
        } catch (error) {
            return {
                valid: false,
                errors: [`JSON 解析失败：${error?.message ?? String(error)}`],
                warnings: [],
                summary: null,
            };
        }
    }
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
        return { valid: false, errors: ['handoff 必须是 JSON 对象'], warnings: [], summary: null };
    }

    if (manifest.schema !== VALID_SCHEMA)
        errors.push(`schema 必须为 ${VALID_SCHEMA}，实际为 ${JSON.stringify(manifest.schema)}`);
    if (!text(manifest.goal))
        errors.push('缺少非空 goal 目标说明');
    if (!Object.hasOwn(WORKERS, String(manifest.domain || '')))
        errors.push(`不支持的 domain：${JSON.stringify(manifest.domain)}`);
    if (!text(manifest.run?.id))
        errors.push('缺少 run.id 运行标识');
    if (!text(manifest.workspace))
        warnings.push('workspace 为空，远端 worker 将回退到默认工作目录');

    const workers = Array.isArray(manifest.workers) ? manifest.workers : [];
    if (!workers.length || workers.length > 8) {
        errors.push('workers 必须包含 1 至 8 个 worker 定义');
    } else {
        const seenIds = new Set();
        let hasVerifier = false;
        for (const [idx, w] of workers.entries()) {
            const wid = text(w?.id);
            const role = text(w?.role);
            if (!wid || !role) {
                errors.push(`workers[${idx}] 缺少 id 或 role`);
                continue;
            }
            if (seenIds.has(wid))
                errors.push(`worker id 重复：${wid}`);
            seenIds.add(wid);
            if (w.writeScope && !VALID_WRITE_SCOPES.has(w.writeScope))
                errors.push(`workers[${idx}] writeScope 非法：${w.writeScope}`);
            if (role === 'verifier' || role === 'reviewer')
                hasVerifier = true;
        }
        if (!hasVerifier)
            warnings.push('workers 中未包含 verifier / reviewer 独立复核角色');
    }

    if (manifest.evidence?.appendOnly !== true)
        errors.push('evidence.appendOnly 必须为 true（只追加保护原始证据）');
    if (manifest.evidence?.sha256 !== true)
        errors.push('evidence.sha256 必须为 true（强制记录 SHA-256 校验和）');
    if (manifest.evidence?.untrustedInputAsData !== true)
        errors.push('evidence.untrustedInputAsData 必须为 true（防提示词注入）');
    if (manifest.policy?.requireVerificationBeforeReport !== true)
        errors.push('policy.requireVerificationBeforeReport 必须为 true');
    if (manifest.policy?.destructiveActions !== 'approval-required')
        errors.push('policy.destructiveActions 必须为 "approval-required"');

    const par = Number(manifest.policy?.parallelism);
    if (!Number.isInteger(par) || par < 1 || par > 8)
        errors.push('policy.parallelism 必须为 1–8 的整数');

    if (manifest.transport?.baseUrl != null && !normalizeBaseUrl(manifest.transport.baseUrl))
        errors.push('transport.baseUrl 必须为无凭据的 http:// 或 https:// URL');

    // Scan serialized payload for accidental credential / secret leakage
    const serialized = JSON.stringify(manifest);
    for (const [re, label] of SECRET_PATTERNS) {
        if (re.test(serialized))
            errors.push(`安全阻断：handoff 中疑似包含敏感凭据（${label}），严禁将密钥写入 handoff`);
    }

    return {
        valid: errors.length === 0,
        errors,
        warnings,
        summary: {
            schema: manifest.schema ?? null,
            domain: manifest.domain ?? null,
            runId: manifest.run?.id ?? null,
            workerCount: workers.length,
            parallelism: Number.isInteger(par) ? par : null,
            evidenceDir: manifest.evidence?.directory ?? null,
        },
    };
}

/**
 * Pure read-only SHA-256 evidence bundle inventory & integrity check.
 * Skips symlinks/reparse points to prevent directory traversal loops and bounds file count/size.
 */
export function auditEvidenceManifest(dirPath, { maxFiles = 200, maxFileBytes = 32 * 1024 * 1024 } = {}) {
    const root = path.resolve(String(dirPath || '').trim());
    if (!dirPath || !fs.existsSync(root) || !fs.lstatSync(root).isDirectory())
        throw new Error(`证据目录不存在或不是目录：${dirPath}`);

    const entries = [];
    let skipped = 0;
    let truncated = false;
    const cap = Math.max(1, Math.min(1000, Number(maxFiles) || 200));

    function walk(absDir, relPrefix) {
        const items = fs.readdirSync(absDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
        for (const item of items) {
            if (entries.length >= cap) {
                truncated = true;
                return;
            }
            const full = path.join(absDir, item.name);
            const rel = relPrefix ? `${relPrefix}/${item.name}` : item.name;
            let stat;
            try {
                stat = fs.lstatSync(full);
            } catch {
                skipped++;
                continue;
            }
            if (stat.isSymbolicLink()) {
                skipped++;
                continue;
            }
            if (stat.isDirectory()) {
                walk(full, rel);
                continue;
            }
            if (!stat.isFile()) {
                skipped++;
                continue;
            }
            if (stat.size > maxFileBytes) {
                entries.push({ path: rel, size: stat.size, sha256: null, skippedReason: 'exceeds-max-bytes' });
                continue;
            }
            const hash = createHash('sha256').update(fs.readFileSync(full)).digest('hex');
            entries.push({
                path: rel,
                size: stat.size,
                mtime: stat.mtime.toISOString(),
                sha256: hash,
            });
        }
    }

    walk(root, '');
    const bundleDigest = createHash('sha256')
        .update(entries.map(e => `${e.path}\t${e.size}\t${e.sha256 ?? 'SKIP'}`).join('\n'))
        .digest('hex');
    return {
        root,
        generatedAt: new Date().toISOString(),
        fileCount: entries.length,
        skipped,
        truncated,
        bundleSha256: bundleDigest,
        entries,
    };
}

/** Generate copy-ready Harness Docker build/export/run reference (never includes secret values). */
export function buildHarnessRunSpec({ version = '2.36.0', domain = 'attack-defense', enableMuteki = false } = {}) {
    const v = /^\d+\.\d+\.\d+$/.test(String(version)) ? String(version) : '2.36.0';
    const normDomain = normalizeDomain(domain);
    const imageTag = `janus-harness:${v}`;
    const tarball = `janus-harness-${v}.tar.gz`;
    const envKeys = [
        'HARNESS_PROVIDER',
        'HARNESS_MODEL',
        'HARNESS_EFFORT',
        'HARNESS_WORK_DOMAIN',
        'OPENAI_BASE_URL',
        'OPENAI_API_KEY',
        'ANTHROPIC_BASE_URL',
        'ANTHROPIC_API_KEY',
        'HARNESS_PROMPT',
        ...(enableMuteki ? ['MUTEKI_ENABLE', 'MUTEKI_BASE_URL', 'MUTEKI_WORKSPACE', 'MUTEKI_RUN_ID'] : []),
    ];
    return {
        version: v,
        domain: normDomain,
        imageTag,
        tarball,
        entrypoint: '/opt/janus/harness/run-agent.sh',
        buildCmd: `docker build -f Dockerfile.harness -t ${imageTag} .`,
        exportCmd: `docker save ${imageTag} | gzip -9 > ${tarball}`,
        runCmd: `docker run --rm -e HARNESS_WORK_DOMAIN=${normDomain}${enableMuteki ? ' -e MUTEKI_ENABLE=1' : ''} -e HARNESS_PROMPT="..." ${imageTag}`,
        envKeys,
    };
}

export async function inspectMuteki(options = {}) {
    const config = readMutekiConfig(options.env ?? process.env);
    const baseUrl = normalizeBaseUrl(options.baseUrl ?? config.baseUrl);
    if (!baseUrl) {
        return { configured: false, enabled: config.enabled, available: false, reason: 'MUTEKI_BASE_URL 未配置' };
    }
    const timeout = Math.min(Math.max(Number(options.timeout) || 3500, 250), 15000);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
        const fetchImpl = options.fetchImpl ?? fetch;
        const response = await fetchImpl(`${baseUrl}/api/health`, { signal: controller.signal, headers: { accept: 'application/json' } });
        return {
            configured: true,
            enabled: config.enabled,
            available: response.ok,
            baseUrl,
            status: response.status,
            statusText: response.statusText,
        };
    } catch (error) {
        return { configured: true, enabled: config.enabled, available: false, baseUrl, reason: error?.name === 'AbortError' ? 'health probe timeout' : (error?.message ?? String(error)) };
    } finally {
        clearTimeout(timer);
    }
}
