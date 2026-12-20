import { capabilitySummary, readCapabilitySnapshot } from '../capability-fusion.js';

/** Read-only view of the cached local Windows/WSL/desktop capability snapshot. */
export function makeLocalCapabilitiesTool() {
    return {
        name: 'LocalCapabilities',
        description: 'Show the cached local capability snapshot for Windows tools, WSL, Python and computer control. Read-only and credential-free. The snapshot may be stale, so verify a selected tool with ToolCheck, WslEnvironment, or the Computer tool and /env before acting.',
        schema: {
            type: 'object',
            properties: {},
            additionalProperties: false,
        },
        readOnly: true,
        label: () => '查看本机能力融合快照',
        async run(input = {}) {
            if (Object.keys(input).length)
                throw new Error('LocalCapabilities accepts no parameters');
            const snapshot = readCapabilitySnapshot();
            return {
                content: JSON.stringify({
                    snapshot,
                    summary: capabilitySummary(snapshot),
                }, null, 2),
                display: snapshot ? '本机能力 · 已缓存' : '本机能力 · 尚未探测',
            };
        },
    };
}
