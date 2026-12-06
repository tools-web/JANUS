// Unknown scores must survive storage, serialization and report export as null.
export function nullableScore(value) {
    if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
    const score = Number(value);
    return Number.isFinite(score) ? score : null;
}
