import { createHash } from 'node:crypto';

/** The runtime picks the last same-name file. Observe that very scan so the
 * settings view cannot drift away from the actual precedence rules. */
export function describeSkills(load, disabled, origin) {
    const off = new Set(disabled);
    const copies = new Map();
    function metadata(s) {
        return { source: s.source, origin: s.source === 'user' ? origin(s.path) : undefined,
            path: s.path, enabled: s.source !== 'builtin' || !off.has(s.name) };
    }
    const visible = load(s => {
        let chain = copies.get(s.name);
        if (!chain) copies.set(s.name, chain = []);
        chain.push(metadata(s));
    });
    return visible.map(s => {
        const rest = (copies.get(s.name) || []).slice(0, -1).reverse();
        const seen = new Set([s.path]);
        const others = rest.filter(copy => {
            if (seen.has(copy.path)) return false;
            seen.add(copy.path);
            return true;
        });
        return { name: s.name, label: s.label, description: s.description, manualOnly: s.manualOnly, ...metadata(s), others };
    });
}

/** Reject an operation if the file lost precedence, or the fallback choice
 * changed between displaying the confirmation and actually moving it. */
export function archiveImpact(item, file, catalog) {
    const current = catalog.find(s => s.path === file && s.name === item.name);
    if (!current || current.source !== 'user' || current.origin !== item.source)
        throw new Error('技能来源已变化，请刷新列表后再试。');
    const fallback = current.others.find(s => s.enabled);
    const scope = createHash('sha256').update(JSON.stringify(current.others)).digest('hex');
    return { ...item, scope, fallback };
}
