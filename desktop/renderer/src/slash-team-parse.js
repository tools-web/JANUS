// 2.44.0：纯零依赖浏览器/Node 共享斜杠命令解析器（/team 与 /ralph 智能直跑）

const KNOWN_TEAM_PRESETS = new Set(['fullstack-dev', 'deep-research', 'security-raid', 'dfir-squad']);

/** 根据当前工作域智能推荐最贴合的多智能体团队预设 */
export function inferTeamPresetForDomain(domain = '') {
    const d = String(domain || '').trim().toLowerCase();
    if (d === 'security' || d === 'ctf' || d === 'awdp' || d === 'pentest')
        return 'security-raid';
    if (d === 'forensics' || d === 'ir' || d === 'dfir')
        return 'dfir-squad';
    if (d === 'research' || d === 'writing' || d === 'daily')
        return 'deep-research';
    return 'fullstack-dev';
}

/** 解析 `/team ...` 参数（支持 open / dispatch / auto / report / dissolve / plan） */
export function parseSlashTeamCommand(rawArg = '', domain = '') {
    const trimmed = String(rawArg ?? '').trim();
    if (!trimmed || trimmed === 'status' || trimmed === 'board' || trimmed === 'open')
        return { action: 'open', tab: 'board' };
    const parts = trimmed.split(/\s+/).filter(Boolean);
    const head = parts[0].toLowerCase();
    if (parts.length === 1 && (head === 'map' || head === '协作图'))
        return { action: 'open', tab: 'map' };
    if (parts.length === 1 && (head === 'review' || head === '交接复核'))
        return { action: 'open', tab: 'deliveries' };
    if (head === 'roster' || head === 'mail' || head === 'mailbox')
        return { action: 'open', tab: 'roster' };
    if (head === 'dispatch' || head === 'run')
        return { action: 'dispatch', autoAdvance: parts.includes('--auto') };
    if (head === 'auto') {
        const flag = (parts[1] || '').toLowerCase();
        const enabled = flag === 'off' || flag === 'false' || flag === '0'
            ? false
            : flag === 'on' || flag === 'true' || flag === '1'
                ? true
                : null;
        return { action: 'auto', enabled };
    }
    if (head === 'report' || head === 'export')
        return { action: 'report' };
    if (head === 'dissolve' || head === 'stop')
        return { action: 'dissolve' };
    if (head === 'create' || head === 'plan') {
        const maybePreset = (parts[1] || '').toLowerCase();
        if (KNOWN_TEAM_PRESETS.has(maybePreset)) {
            const goal = parts.slice(2).join(' ').trim();
            return { action: 'plan', preset: maybePreset, goal };
        }
        const goal = parts.slice(1).join(' ').trim();
        return { action: 'plan', preset: inferTeamPresetForDomain(domain), goal };
    }
    if (KNOWN_TEAM_PRESETS.has(head)) {
        return { action: 'plan', preset: head, goal: parts.slice(1).join(' ').trim() };
    }
    return { action: 'plan', preset: inferTeamPresetForDomain(domain), goal: trimmed };
}

/** 解析 `/ralph <目标> [--check 命令] [--rounds N]` 参数 */
export function parseSlashRalphCommand(rawArg = '') {
    const trimmed = String(rawArg ?? '').trim();
    if (!trimmed || trimmed === 'status' || trimmed === 'open')
        return { action: 'open' };
    if (trimmed === 'stop' || trimmed === 'clear' || trimmed === 'cancel')
        return { action: 'stop' };
    let goal = trimmed;
    let checkCommand = '';
    let maxRounds = 5;
    const cm = goal.match(/--check\s+(?:"([^"]+)"|'([^']+)'|(\S+))/i);
    if (cm) {
        checkCommand = (cm[1] || cm[2] || cm[3] || '').trim();
        goal = goal.replace(cm[0], '').trim();
    }
    const rm = goal.match(/--rounds\s+(\d+)/i);
    if (rm) {
        maxRounds = Math.max(1, Math.min(15, Number(rm[1])));
        goal = goal.replace(rm[0], '').trim();
    }
    if (!goal)
        return { action: 'open' };
    return { action: 'start', goal, checkCommand, maxRounds };
}
