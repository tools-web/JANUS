import { ASTRA_6, isOfficialOpenAI, officialAstra } from './astra.js';
export { isOfficialOpenAI };
export const OFFICIAL_CAPABILITY_SOURCE = ASTRA_6.source;
export function isOfficialAstra(r) {
    return Boolean(officialAstra(r));
}
export function validateServiceTier(value) {
    const tier = value ?? 'default';
    if (!['default', 'priority'].includes(tier))
        throw Object.assign(new Error('处理档位只能为 Standard（default）或 Fast（priority）'), {code:'INVALID_SERVICE_TIER'});
    return tier;
}
export function serviceTierInfo(r) {
    const official = isOfficialOpenAI(r);
    const declared = r?.capabilities?.serviceTiers;
    const models = r?.capabilities?.priorityModels;
    const knownOfficialModel = official && (officialAstra(r) === ASTRA_6 || /^gpt-6\.1-sol(?:$|-)/i.test(r?.model ?? ''));
    const explicitFast = Array.isArray(declared) && declared.includes('default') && declared.includes('priority') && Array.isArray(models) && models.includes(r?.model);
    return {
        parameterSupported: r?.type !== 'anthropic' && (official || Array.isArray(declared) && declared.includes('default')),
        fastSupported: r?.type !== 'anthropic' && (Array.isArray(declared) ? explicitFast : knownOfficialModel),
        source: Array.isArray(declared) ? 'user-configured' : knownOfficialModel ? OFFICIAL_CAPABILITY_SOURCE : 'unverified',
        eligibility: 'unverified',
        priceNote: official ? 'Fast 按适用标准费率的 2 倍计费；长上下文等倍率仍适用。账户资格、额度和数据驻留需向服务方确认。' : 'Fast 费用、资格和数据驻留以此服务商报价为准；当前未做付费验证。',
    };
}
export function requestedServiceTier(r, req = {}) {
    const tier = validateServiceTier(req.serviceTier);
    const info = serviceTierInfo(r);
    if (tier === 'priority' && !info.fastSupported)
        throw Object.assign(new Error('当前模型/服务没有已声明的 Fast 能力；请使用 Standard，或在模型服务中明确配置支持的模型。'), {code:'FAST_UNSUPPORTED'});
    return {tier, applied:info.parameterSupported};
}
export function serviceTierResult(selection, actual) {
    const reported = typeof actual === 'string' && actual.trim() ? actual.trim() : null;
    const normalized = reported === 'fast' ? 'priority' : reported;
    return {requested:selection.tier, actual:normalized, reported, applied:selection.applied,
        fallback:selection.tier === 'priority' && normalized === 'default'};
}
