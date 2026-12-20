import { randomUUID } from 'node:crypto';

const DEFAULT_EVIDENCE_DIR = '/workspace/artifacts';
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
        schema: 'janus.muteki.handoff/v1',
        bridgeVersion: '0.1.0',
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
        const response = await fetch(`${baseUrl}/api/health`, { signal: controller.signal, headers: { accept: 'application/json' } });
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

\n