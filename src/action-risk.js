// 2.56.0：确定性动作风险分级与爆炸半径治理引擎（Blast-Radius Action Risk & Policy Engine）
// 纯零依赖、零 LLM 开销、零前缀缓存击穿：
// 1. 对每次工具调用按副作用与不可逆程度做确定性分级（T0_READ / T1_SCOPED_WRITE / T2_EXTERNAL_OR_EXEC / T3_HIGH_BLAST）；
// 2. 检测高爆炸半径操作：破坏性 Shell（rm -rf / git reset --hard / git push --force / DROP TABLE / curl|sh / sudo / 注册表修改）与越出当前工作区路径的写操作；
// 3. 累计会话爆炸半径评分、高危动作计数与触达文件集，输出不可变风险摘要与 T3 事前提醒，供 trajectory-doctor、/context 控制室与底部状态栏实时可视化。
import path from 'node:path';

const READ_TOOLS = new Set([
    'Read', 'LocalRead', 'Grep', 'Glob', 'RepoMap', 'TodoWrite', 'Notes', 'Recall',
    'ToolSearch', 'Skill', 'ForensicsIndex', 'MobileForensics',
]);
const WRITE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'LocalEdit', 'LocalWrite', 'NotebookEdit']);
const SHELL_TOOLS = new Set(['Bash', 'PowerShell', 'Shell']);
const NETWORK_TOOLS = new Set(['WebFetch', 'WebSearch', 'Browser']);

const HIGH_BLAST_PATTERNS = [
    { re: /(?:^|\s)rm\s+-(?:[a-z]*r[a-z]*f|[a-z]*f[a-z]*r)\b/i, code: 'DESTRUCTIVE_RM', reason: '递归强制删除文件（rm -rf）', score: 92 },
    { re: /\bRemove-Item\b[^\n]*-Recurse[^\n]*-Force|\bRemove-Item\b[^\n]*-Force[^\n]*-Recurse/i, code: 'DESTRUCTIVE_PS_RM', reason: 'PowerShell 递归强制删除', score: 90 },
    { re: /\bgit\s+(?:reset\s+--hard|clean\s+-[a-z]*f|push\s+(?:--force|-f)\b)/i, code: 'GIT_HISTORY_MUTATION', reason: '不可逆 Git 历史/工作区覆写', score: 86 },
    { re: /\b(?:DROP\s+(?:DATABASE|TABLE)|TRUNCATE\s+TABLE|DELETE\s+FROM\s+\w+\s*(?:;|$))/i, code: 'SQL_DESTRUCTIVE', reason: '破坏性 SQL 删除操作', score: 90 },
    { re: /\b(?:curl|wget|irm|iwr)\b[^\n|]*\|\s*(?:sh|bash|zsh|pwsh|powershell|iex)\b/i, code: 'REMOTE_PIPE_EXEC', reason: '远端脚本管道直执行（curl | sh）', score: 95 },
    { re: /\b(?:chmod\s+777|chown\s+-R|mkfs\.|dd\s+if=|format\s+[a-z]:|reg\s+delete)\b/i, code: 'SYSTEM_PRIV_MUTATION', reason: '系统权限/磁盘/注册表高危变更', score: 88 },
    { re: /(?:^|\s)sudo\s+/i, code: 'SUDO_ELEVATION', reason: '提权命令执行（sudo）', score: 80 },
];

function isOutsideWorkspace(targetPath, cwd) {
    if (!targetPath || !cwd)
        return false;
    try {
        const resolvedCwd = path.resolve(cwd);
        const resolvedTarget = path.isAbsolute(targetPath) ? path.resolve(targetPath) : path.resolve(resolvedCwd, targetPath);
        const rel = path.relative(resolvedCwd, resolvedTarget);
        return Boolean(rel && (rel.startsWith('..') || path.isAbsolute(rel)));
    }
    catch {
        return false;
    }
}

/** 确定性评估单次工具调用的风险等级与爆炸半径分值（0-100） */
export function assessActionRisk({ toolName = '', input = {}, cwd = '' } = {}) {
    const name = String(toolName || '');
    const targetPath = String(input?.file_path || input?.path || '').trim();
    const cmd = String(input?.command || input?.cmd || '').trim();

    if (READ_TOOLS.has(name)) {
        return {
            tier: 'T0_READ',
            score: 8,
            code: 'SAFE_READ',
            reason: '只读检索与状态记录',
            outsideWorkspace: false,
            advisory: '',
        };
    }

    if (WRITE_TOOLS.has(name)) {
        const outside = isOutsideWorkspace(targetPath, cwd);
        if (outside) {
            return {
                tier: 'T3_HIGH_BLAST',
                score: 82,
                code: 'OUT_OF_WORKSPACE_WRITE',
                reason: `写入目标越出当前工作区边界（${path.basename(targetPath) || 'external'}）`,
                outsideWorkspace: true,
                advisory: `[Action Risk · T3_HIGH_BLAST] Write target "${path.basename(targetPath)}" resolves outside the current workspace root. Confirm scope before mutating external files.`,
            };
        }
        return {
            tier: 'T1_SCOPED_WRITE',
            score: 32,
            code: 'SCOPED_WORKSPACE_WRITE',
            reason: '工作区内受限文件修改',
            outsideWorkspace: false,
            advisory: '',
        };
    }

    if (SHELL_TOOLS.has(name)) {
        for (const pat of HIGH_BLAST_PATTERNS) {
            if (pat.re.test(cmd)) {
                return {
                    tier: 'T3_HIGH_BLAST',
                    score: pat.score,
                    code: pat.code,
                    reason: pat.reason,
                    outsideWorkspace: false,
                    advisory: `[Action Risk · T3_HIGH_BLAST] High blast-radius command detected (${pat.code}: ${pat.reason}). Prefer reversible/scoped alternatives or verify checkpoint safety before proceeding.`,
                };
            }
        }
        return {
            tier: 'T2_EXTERNAL_OR_EXEC',
            score: 54,
            code: 'SHELL_EXEC',
            reason: '本地命令执行',
            outsideWorkspace: false,
            advisory: '',
        };
    }

    if (NETWORK_TOOLS.has(name) || name.startsWith('mcp__')) {
        return {
            tier: 'T2_EXTERNAL_OR_EXEC',
            score: 58,
            code: name.startsWith('mcp__') ? 'MCP_EXTERNAL_CALL' : 'NETWORK_EGRESS',
            reason: name.startsWith('mcp__') ? '外部 MCP 服务调用' : '网络访问 / 浏览器交互',
            outsideWorkspace: false,
            advisory: '',
        };
    }

    return {
        tier: 'T1_SCOPED_WRITE',
        score: 36,
        code: 'GENERAL_ACTION',
        reason: '常规工具操作',
        outsideWorkspace: false,
        advisory: '',
    };
}

export class ActionRiskEngine {
    cwd;
    totalAssessed = 0;
    highRiskCount = 0;
    externalOpsCount = 0;
    maxScore = 0;
    tierCounts = { T0_READ: 0, T1_SCOPED_WRITE: 0, T2_EXTERNAL_OR_EXEC: 0, T3_HIGH_BLAST: 0 };
    filesTouched = new Set();
    recentHighRisk = [];

    constructor({ cwd = '' } = {}) {
        this.cwd = String(cwd || '');
    }

    evaluate({ toolName = '', input = {} } = {}) {
        const res = assessActionRisk({ toolName, input, cwd: this.cwd });
        this.totalAssessed++;
        this.tierCounts[res.tier] = (this.tierCounts[res.tier] || 0) + 1;
        if (res.score > this.maxScore)
            this.maxScore = res.score;

        const fp = String(input?.file_path || input?.path || '').trim();
        if (fp && WRITE_TOOLS.has(toolName))
            this.filesTouched.add(path.basename(fp));

        if (res.tier === 'T2_EXTERNAL_OR_EXEC')
            this.externalOpsCount++;
        if (res.tier === 'T3_HIGH_BLAST') {
            this.highRiskCount++;
            this.recentHighRisk.push({
                tool: String(toolName),
                code: res.code,
                reason: res.reason,
                score: res.score,
                at: Date.now(),
            });
            if (this.recentHighRisk.length > 8)
                this.recentHighRisk.splice(0, this.recentHighRisk.length - 8);
        }
        return res;
    }

    summary() {
        const grade = this.highRiskCount >= 2 || this.maxScore >= 90
            ? 'D_HIGH_BLAST'
            : this.highRiskCount === 1
                ? 'C_ELEVATED'
                : this.externalOpsCount >= 8 || this.filesTouched.size >= 8
                    ? 'B_MODERATE'
                    : 'A_SAFE';
        return {
            grade,
            totalAssessed: this.totalAssessed,
            highRiskCount: this.highRiskCount,
            externalOpsCount: this.externalOpsCount,
            maxScore: this.maxScore,
            filesTouchedCount: this.filesTouched.size,
            tierCounts: { ...this.tierCounts },
            recentHighRisk: this.recentHighRisk.slice(-3),
        };
    }
}
