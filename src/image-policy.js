import { emptyUsage, isImageReject } from './providers/common.js';
import { isManagedLocalIntegration, localIntegrationLabel } from './local-provider.js';

/** Managed local engine profiles (Strata / Basalt) preserve images instead of silently replacing or dropping them. */
export const isStrictImageProfile = profile => isManagedLocalIntegration(profile);

/** Inspect only internal message/content shapes, not arbitrary text or archived data. */
export function containsInputImages(input) {
    const pending = [input], seen = new Set();
    while (pending.length) {
        const value = pending.pop();
        if (!value || typeof value !== 'object' || seen.has(value)) continue;
        seen.add(value);
        if (Array.isArray(value)) {
            for (const child of value) pending.push(child);
        }
        else if (value.type === 'image') return true;
        else if (Array.isArray(value.content)) pending.push(value.content);
    }
    return false;
}

export function assertImageCapability(profile, input) {
    if (!isStrictImageProfile(profile)) return;
    const label = localIntegrationLabel(profile);
    // These fields replace the complete conversation after image conversion.
    // Reject explicit overrides instead of accepting a different payload from
    // the one the user submitted. Sampling and other extra parameters still work.
    if (['messages', 'input'].some(key => Object.hasOwn(profile.extraBody ?? {}, key))) {
        const error = new Error(`${label} 不支持通过 extraBody.messages/input 覆盖会话字段。请删除这些字段；其他采样参数仍可设置。`);
        error.code = 'STRATA_REQUEST_OVERRIDE';
        error.usage = emptyUsage();
        throw error;
    }
    if (profile.vision !== false || !containsInputImages(input)) return;
    const error = new Error(`此 ${label} 模型已设置为不能看图。图片不会被自动省略；请改用支持图片的模型，或核对模型服务的看图设置后重试。`);
    error.code = 'STRATA_IMAGE_UNSUPPORTED';
    // This guard always runs before HTTP. FGS must not label this local rejection
    // as an unmetered provider request and make an otherwise resumable run unsafe.
    error.usage = emptyUsage();
    throw error;
}

export function assertImageFallbackAllowed(profile, error, input) {
    if (!isStrictImageProfile(profile) || !isImageReject(error, true) || !containsInputImages(input)) return;
    const label = localIntegrationLabel(profile);
    const failure = new Error(`${label} 服务拒绝了图片输入；已停止，未自动去掉图片重试。请核对服务的图片能力，或改用支持图片的模型。`, { cause: error });
    failure.code = 'STRATA_IMAGE_REJECTED';
    failure.status = error.status;
    failure.retryable = false;
    // A real request was made: retain measured usage when supplied, never invent zero.
    if (error.usage) failure.usage = error.usage;
    throw failure;
}
