import { redactSecrets } from '../../src/redact.js';
import { locateTurn } from '../renderer/src/turn-marks.js';

// A preview never activates a runtime or returns an entire session to the
// renderer. Check the locator before reading, and again after the async hash.
export async function turnPreview(mark, read) {
    if (typeof mark?.sid !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$/.test(mark.sid) ||
        !Number.isSafeInteger(mark.ts) || mark.ts <= 0 || typeof mark.digest !== 'string' ||
        !/^[a-f0-9]{64}$/.test(mark.digest)) return null;
    const source = read(mark.sid);
    if (!source) return null;
    const match = await locateTurn(mark, mark.sid, source.items);
    if (!match || !source.current(match.item)) return null;
    const { text = '', images, files } = match.item;
    const safe = redactSecrets(text).text;
    const s = safe.slice(0, 480).replace(/[\uD800-\uDBFF]$/, '');
    return { turn: match.turn, text: s, truncated: s.length !== safe.length,
        attachments: (images?.length || 0) + (files?.length || 0) };
}
