// Context and trajectory reports share the same wire format and preserve rule order.
export function diagnosticList() {
    const items = [];
    const add = (level, code, title, action) => items.push({ level, code, title, action });
    return { items, add };
}
