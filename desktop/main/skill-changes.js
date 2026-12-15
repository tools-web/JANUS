/** Parse failures can contain excerpts of the configuration. Never surface
 * those excerpts in the IPC error or its log. */
export function readSkillSettings(read) {
    try {
        const raw = read();
        if (raw && typeof raw === 'object' && !Array.isArray(raw) &&
            (!Object.hasOwn(raw, 'disabledSkills') || (Array.isArray(raw.disabledSkills) &&
                raw.disabledSkills.every(n => typeof n === 'string')))) return raw;
    } catch { /* Fall through to a fixed diagnostic. */ }
    throw new Error('无法读取技能配置，已保留原文件。请检查配置后刷新。');
}

/** Merge only the built-in skill names the user actually reviewed. The
 * currently visible skill can change if another source shadows a built-in.
 * An old confirmation cannot toggle that new entry or lose unrelated changes. */
export function mergeSkillChanges(skills, disabled, changes) {
    if (!Array.isArray(disabled) || disabled.some(n => typeof n !== 'string'))
        throw new Error('无法读取停用列表，保留现有配置。');
    if (!Array.isArray(changes) || !changes.length || changes.length > skills.length)
        throw new Error('请选择当前列表中的内置技能。');
    const current = new Map(skills.map(s => [s.name, s]));
    const next = new Set(disabled), seen = new Set();
    for (const entry of changes) {
        const skill = current.get(entry?.name);
        if (!skill || seen.has(skill.name) || skill.source !== 'builtin' ||
            typeof entry.enabled !== 'boolean' || skill.enabled === entry.enabled ||
            next.has(skill.name) === skill.enabled) {
            throw new Error('技能的来源或开关已变化。请刷新后重新核对。');
        }
        seen.add(skill.name);
        if (entry.enabled) next.delete(skill.name);
        else next.add(skill.name);
    }
    return [...next];
}
