// 常用 Hooks 一键预设（参考 Claude Code Hooks 最佳实践：用确定性脚本替代“靠提示词碰运气”）
export const HOOK_PRESETS = [
    {
        id: 'protect-secrets',
        title: '拦截敏感文件写入',
        event: 'PreToolUse',
        matcher: 'Edit|Write',
        description: '禁止修改 .env、私钥（.pem / .key / id_rsa）与凭据文件；已启用 Fail-Closed（onFailure: "block"），脚本异常也不放行。',
        entry: {
            matcher: 'Edit|Write',
            onFailure: 'block',
            hooks: [{
                type: 'command',
                command: 'node -e "const d=JSON.parse(require(\'fs\').readFileSync(0,\'utf8\'));const p=String(d.tool_input?.file_path||d.tool_input?.path||\'\');if(/(?:^|[\\\\/])(?:\\.env(?:\\..+)?|id_rsa|credentials\\.json)$|\\.(?:pem|key|p12|pfx)$/i.test(p)){console.error(\'Blocked: refusing to edit sensitive file: \'+p);process.exit(2);}"',
                timeout: 10,
                onFailure: 'block',
            }],
        },
    },
    {
        id: 'block-destructive-shell',
        title: '高危命令二次拦截',
        event: 'PreToolUse',
        matcher: 'Bash|PowerShell|Shell',
        description: '即使开启自动 / YOLO 模式，仍强制拦截 git push --force、git reset --hard 与 rm -rf /（Fail-Closed 门禁）。',
        entry: {
            matcher: 'Bash|PowerShell|Shell',
            onFailure: 'block',
            hooks: [{
                type: 'command',
                command: 'node -e "const d=JSON.parse(require(\'fs\').readFileSync(0,\'utf8\'));const c=String(d.tool_input?.command||\'\');if(/git\\s+push\\b[^\\n]*--force\\b|git\\s+reset\\s+--hard\\b|rm\\s+-rf\\s+\\/(?:\\s|$)/i.test(c)){console.error(\'Blocked dangerous command by hook: \'+c.slice(0,120));process.exit(2);}"',
                timeout: 10,
                onFailure: 'block',
            }],
        },
    },
    {
        id: 'auto-prettier',
        title: '改完自动格式化',
        event: 'PostToolUse',
        matcher: 'Edit|Write',
        description: '每次修改文件后自动对改动文件运行 Prettier 格式化（项目未装 Prettier 时静默跳过）。',
        entry: {
            matcher: 'Edit|Write',
            hooks: [{
                type: 'command',
                command: 'npx --no-install prettier --write .',
                timeout: 60,
            }],
        },
    },
    {
        id: 'stop-test-gate',
        title: '结束前自动测试门禁',
        event: 'Stop',
        matcher: '*',
        description: 'Agent 准备结束回答前自动运行 npm test；失败时将报错交回模型继续修复，防止“没测就说改好了”。',
        entry: {
            hooks: [{
                type: 'command',
                command: 'npm test --silent 1>&2 || exit 2',
                timeout: 300,
            }],
        },
    },
    {
        id: 'post-edit-lint',
        title: '改完自动 Lint 检查',
        event: 'PostToolUse',
        matcher: 'Edit|Write',
        description: '每次改完代码自动运行 npm run lint，把规范与静态检查报错实时喂给模型自修。',
        entry: {
            matcher: 'Edit|Write',
            hooks: [{
                type: 'command',
                command: 'npm run lint --silent 1>&2 || exit 2',
                timeout: 120,
            }],
        },
    },
    {
        id: 'mcp-supply-chain-guard',
        title: 'MCP 外置工具门禁',
        event: 'PreMcpUse',
        matcher: '*',
        description: '对标 2026 OWASP / Cursor MCP Hooks（Fail-Closed）：调用外部 MCP 前自动拦截高危删除/外发工具（delete / drop / wipe / send_email）。',
        entry: {
            matcher: '*',
            onFailure: 'block',
            hooks: [{
                type: 'command',
                command: 'node -e "const d=JSON.parse(require(\'fs\').readFileSync(0,\'utf8\'));const t=String(d.tool_name||\'\');if(/__(?:delete|drop|wipe|destroy|send_email|publish)/i.test(t)){console.error(\'Blocked high-risk MCP call: \'+t);process.exit(2);}"',
                timeout: 10,
                onFailure: 'block',
            }],
        },
    },
    {
        id: 'forensics-strict-readonly',
        title: '取证检材只读铁闸',
        event: 'PreToolUse',
        matcher: 'Edit|Write',
        description: '禁止任何写入/编辑工具触碰常见镜像、流量与日志证据（.e01 / .dd / .raw / .vmdk / .pcap / .evtx / .sqlite，Fail-Closed）。',
        entry: {
            matcher: 'Edit|Write',
            onFailure: 'block',
            hooks: [{
                type: 'command',
                command: 'node -e "const d=JSON.parse(require(\'fs\').readFileSync(0,\'utf8\'));const p=String(d.tool_input?.file_path||d.tool_input?.path||\'\');if(/\\.(?:e01|ex01|dd|raw|img|vmdk|vhdx|pcap|pcapng|evtx|sqlite|sqlite3|db)$/i.test(p)){console.error(\'Blocked: raw forensic artifact is read-only: \'+p);process.exit(2);}"',
                timeout: 10,
                onFailure: 'block',
            }],
        },
    },
];

/**
 * 把一条预设安全合并进现有 hooks 对象（自动去重相同 command），返回 { hooks, added }。
 */
export function mergeHookPreset(current, preset) {
    const base = current && typeof current === 'object' && !Array.isArray(current) ? structuredClone(current) : {};
    const ev = preset?.event;
    if (!ev || !preset?.entry)
        return { hooks: base, added: false };
    const list = Array.isArray(base[ev]) ? base[ev] : [];
    const wantCmd = preset.entry.hooks?.[0]?.command;
    const exists = list.some(g => Array.isArray(g?.hooks) && g.hooks.some(h => h?.command === wantCmd));
    if (exists)
        return { hooks: base, added: false };
    base[ev] = [...list, structuredClone(preset.entry)];
    return { hooks: base, added: true };
}

/**
 * 统计每个 Hook 事件下生效的命令条数，返回 [{ event, count }]。
 */
export function summarizeHooks(hooks) {
    if (!hooks || typeof hooks !== 'object' || Array.isArray(hooks))
        return [];
    const out = [];
    for (const [event, groups] of Object.entries(hooks)) {
        if (!Array.isArray(groups))
            continue;
        let count = 0;
        for (const g of groups)
            if (Array.isArray(g?.hooks))
                count += g.hooks.filter(c => typeof c?.command === 'string' && c.command.trim()).length;
        if (count > 0)
            out.push({ event, count });
    }
    return out;
}
