// Model defaults are independent of Fast eligibility and of any account's access.
const baseEfforts = Object.freeze(['low', 'medium', 'high', 'xhigh', 'max']);
export const ASTRA_6 = Object.freeze({
    id: 'gpt-6-astra', label: 'GPT-6 Astra', efforts: baseEfforts,
    contextWindow: 1_050_000, maxTokens: 128_000, vision: true,
    source: 'official-docs-2026-11-10',
});
// A client-side estimate from the Codex catalog. Do not assume the extended
// context, max output, service tiers or delegation modes of another client.
export const ASTRA_63 = Object.freeze({
    id: 'gpt-6.3-astra', label: 'GPT-6.3 Astra',
    efforts: Object.freeze([...baseEfforts, 'ultra']),
    contextWindow: 272_000, vision: true, source: 'codex-catalog-estimate',
});

export function isOfficialOpenAI(r) {
    try {
        const u = new URL(r?.baseURL);
        return r?.type !== 'anthropic' && u.protocol === 'https:' && u.hostname === 'api.openai.com'
            && !u.username && !u.password && (!u.port || u.port === '443');
    } catch { return false; }
}

// Versioned models need an exact ID and the standard API base. In particular,
// a gateway alias or a handoff with an explicit /chat/completions path stays put.
export function isStandardOpenAIBase(r) {
    return (r.type == null || r.type === 'openai')
        && !r.local && (!r.integration || r.integration === 'openai')
        && /^https:\/\/api\.openai\.com(?::443)?\/v1\/?$/i.test(r.baseURL);
}

export const isAstra63 = r => typeof r?.model === 'string' && r.model.toLowerCase() === ASTRA_63.id && isStandardOpenAIBase(r);

export function supportsUltra(r) {
    if (r?.capabilities?.reasoning === false) return false;
    const allowed = r?.capabilities?.reasoningEfforts;
    if (Array.isArray(allowed)) return allowed.includes('ultra') && officialAstra(r) !== ASTRA_6;
    return isAstra63(r);
}

export function officialAstra(r) {
    if (isAstra63(r)) return ASTRA_63;
    return /^gpt-6-astra(?:$|-)/i.test(r?.model ?? '') && isOfficialOpenAI(r) ? ASTRA_6 : undefined;
}

// Keep the original model's gateway and suffixed aliases working as before.
export const isLegacyAstra = model => /^gpt-6-astra(?:$|[-/])/i.test(model);
export const usesAstraResponses = r => isAstra63(r) || (r.family === 'openai' && isLegacyAstra(r.model));
