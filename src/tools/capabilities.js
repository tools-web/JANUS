import {
    buildCapabilitySnapshot,
    capabilitySummary,
    filterCapabilitiesByDomain,
    isSnapshotStale,
    readCapabilitySnapshot,
    refreshCapabilitySnapshot,
} from '../capability-fusion.js';

const ALLOWED_KEYS = new Set(['refresh', 'domain', 'includeMissing']);
const ALLOWED_DOMAINS = new Set(['attack-defense', 'forensics', 'programming', 'incident-response', 'fusion']);

/** Read-only view of the local Windows/WSL/desktop capability snapshot with optional domain filtering. */
export function makeLocalCapabilitiesTool({ platform = process.platform } = {}) {
    return {
        name: 'LocalCapabilities',
        description: 'Show the local capability fusion snapshot for Windows tools, WSL, Python and computer control. Read-only and credential-free. Supports optional domain filtering (attack-defense, forensics, programming, incident-response, fusion) and refresh=true. Always verify a critical tool with ToolCheck, WslEnvironment, or /env before acting.',
        schema: {
            type: 'object',
            properties: {
                refresh: { type: 'boolean', description: 'Optional. When true, refreshes cached WSL/local tool discovery without cold-starting stopped distros unless already running.' },
                domain: { type: 'string', enum: ['attack-defense', 'forensics', 'programming', 'incident-response', 'fusion'], description: 'Optional work domain filter for tool readiness view.' },
                includeMissing: { type: 'boolean', description: 'Optional. Include missing tools in the domainView list (default false).' },
            },
            additionalProperties: false,
        },
        readOnly: true,
        label: input => input?.domain ? `查看本机能力快照（${input.domain}）` : '查看本机能力融合快照',
        async run(input = {}) {
            if (input && typeof input === 'object' && Object.keys(input).some(k => !ALLOWED_KEYS.has(k)))
                throw new Error('Unexpected LocalCapabilities parameter');
            const domain = input?.domain ? String(input.domain).trim().toLowerCase() : null;
            if (domain && !ALLOWED_DOMAINS.has(domain))
                throw new Error(`Unsupported capability domain: ${domain}`);

            let source = 'cache';
            let snapshot = readCapabilitySnapshot();
            if (input?.refresh === true) {
                snapshot = await refreshCapabilitySnapshot({ force: false }).catch(() => snapshot);
                source = 'refreshed';
            }
            if (!snapshot) {
                snapshot = buildCapabilitySnapshot({ platform });
                source = 'live-fallback';
            }
            const stale = isSnapshotStale(snapshot);
            const domainView = domain ? filterCapabilitiesByDomain(snapshot, domain, { includeMissing: Boolean(input?.includeMissing) }) : null;
            return {
                content: JSON.stringify({
                    source,
                    stale,
                    snapshot,
                    ...(domainView ? { domainView } : {}),
                    summary: capabilitySummary(snapshot),
                }, null, 2),
                display: domainView
                    ? `本机能力 · ${domainView.domain} (${domainView.ready}/${domainView.total})`
                    : source === 'refreshed'
                        ? '本机能力 · 已刷新'
                        : source === 'live-fallback'
                            ? '本机能力 · 即时快照'
                            : stale
                                ? '本机能力 · 缓存待更新'
                                : '本机能力 · 已缓存',
            };
        },
    };
}
