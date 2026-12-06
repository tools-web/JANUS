import { listWorkLinks, resolveWorkLink } from '../../src/sentinel-worklink.js';
import { resolveSoloHome } from '../../src/solo-home.js';

export function listSentinelWorklinks(filter = {}) {
    return listWorkLinks(filter, { home: resolveSoloHome() });
}

export function resolveSentinelWorklink(ref) {
    if (typeof ref === 'string' && ref.length > 200) return null;
    return resolveWorkLink(ref, { home: resolveSoloHome() });
}
