import { githubCard, importPlugins } from './mcp-market.js';
import { releaseHistory } from './release-history.js';
import { applyAppearance } from './appearance.js';
export { applyAppearance };
import { STUDIO_ACCENTS, STUDIO_CHAT_STYLES, STUDIO_DENSITIES, STUDIO_SURFACES } from './studio-theme-popover.js';
import { createSkillLibrary } from './skill-library.js';
import { readCustodyView } from './custody-view.js';
import { auditReviewPage } from './audit-review.js';
import { createMitmCenterView, createReportCenterView, createTrafficAuditView, createVulnHubView, createWorkLinkGoalView } from './sentinel-panel.js';
import { call, onEvent } from './api.js';
import { S, currentLoc, currentView, emit } from './state.js';
import { mountUtilityStatus } from './utility-status.js';
import { mountComputerStatus, remoteComputerSession } from './computer-status.js';
import { append, ago, clear, debounce, dismiss, enter, fmtTokens, h, icon, iconBtn, isRemote, locLabel, locName, logo, shortPath } from './dom.js';
import { confirmDialog, errorToast, openDialog, promptDialog, showMenu, toast } from './ui.js';
import { MODES } from './composer.js';
import { agentBrief } from './workflows.js';
import { openFormStorage } from './workflow-form-ui.js';
import { MCP_FILTERS, filterMcpEntries, mcpEntryKey, mcpReadiness, mcpSafeError, mcpViewEntries } from './mcp-view.js';
import { createLocalCheckPanel } from './local-provider-settings.js';
import { HOOK_PRESETS, mergeHookPreset, summarizeHooks } from './hook-presets.js';
import { openToolSetupWizard } from './tool-setup-wizard.js';
import { CHAT_MCP_LINKS, CHAT_SKILL_NAMES, CODING_ECOSYSTEM_LINKS, CODING_MCP_LINKS, CODING_SKILL_NAMES, DAILY_ECOSYSTEM_LINKS, FORENSICS_ECOSYSTEM_LINKS, FORENSICS_MCP_LINKS, FORENSICS_SKILL_NAMES, IR_ECOSYSTEM_LINKS, IR_MCP_LINKS, IR_SKILL_NAMES, SECURITY_ECOSYSTEM_LINKS, SECURITY_MCP_LINKS, SECURITY_SKILL_NAMES, mcpWorkspaceMode, skillWorkspaceMode } from './workspace-mode.js';
const GROUPS = [
    ['个人', [
            { id: 'general', label: '常规', icon: 'settings', keywords: '权限模式 发送 通知 关闭 托盘 后台 开机 联网 代理 快捷方式 文件夹 自动继续 验证 出错 自主' },
            { id: 'appearance', label: '外观', icon: 'palette', keywords: '主题 深色 浅色 Studio 极光 Aurora 纯黑 书房 材质 强调色 排版 卡片 杂志 密度 字体 字号 大小 宽度 动效 分组 对话视图 详细 精简 Alt+P' },
            { id: 'personal', label: '个性化', icon: 'user', keywords: '自定义指令 记忆 SOLO.md 项目说明 全局' },
            { id: 'shortcuts', label: '键盘快捷键', icon: 'keyboard', keywords: '快捷键' },
        ]],
    ['模型', [
            { id: 'providers', label: '模型服务', icon: 'spark', keywords: 'API Key 中转 DeepSeek 通义 Kimi Ollama Basalt Strata 本地 OpenAI Messages 思考 effort 子 Agent 团队 压缩' },
            { id: 'websearch', label: '联网搜索', icon: 'search', keywords: '搜索 web search 智谱 bing tavily brave 联网' },
            { id: 'usage', label: '用量', icon: 'chart', keywords: 'token 费用 KV 缓存 轨迹 诊断' },
        ]],
    ['Work 工作台', [
            { id: 'coding', label: '编程开发', icon: 'code', keywords: 'Work 编程 代码 Git Node Ripgrep rg fd ast-grep GitHub CLI gh Ruff uv Docker Biome Oxlint Semgrep Repomix Cargo Rust Serena Worktree 重构 审计 KV 轨迹 delta' },
            { id: 'security', label: '攻防安全', icon: 'target', keywords: 'Work 攻防 渗透 CTF AWD RoE scope Nuclei HTTPX FFUF Katana Gitleaks UPX Nmap Subfinder SQLMap Trivy Rizin Interactsh GhidraMCP HexStrike 逆向 Pwn 安全审计 CRS SARIF BinaryTriage checksec BloodHound ADCS' },
            { id: 'forensics', label: '电子取证', icon: 'shield', keywords: 'Work 取证 检材 只读 Write-Blocker 检索 火眼 弘连 MYOS 星睿 LovelyCarve StarMem Hayabusa Chainsaw EZTools MFTECmd PECmd EvtxECmd Velociraptor SleuthKit Plaso 镜像 挂载 手机 iOS Android DFIR' },
            { id: 'ir', label: '应急响应', icon: 'pulse', keywords: 'Work 应急 响应 SOC 蓝队 NIST 800-61 ATT&CK osquery Sysinternals Autoruns Sigma Zircolite Loki Suricata Zeek KAPE YARA 遏制 分诊 排查 溯源 HITL' },
            { id: 'audit', label: '行动复核', icon: 'history', keywords: '时间线 审计 流量 HTTP 账本 核验 哈希 拦截 出错 会话 工具 CSV 导出 交接' },
            { id: 'permissions', label: '权限', icon: 'shield', keywords: '允许 拒绝 规则 自动模式 auto 审核 信任范围 密钥 打码 撤销 隐私 工作流 项目预设 旧输入 表单' },
            { id: 'hooks', label: '钩子', icon: 'hook', keywords: 'hooks PreToolUse PostToolUse Stop' },
            { id: 'git', label: 'Git 与工作树', icon: 'branch', keywords: 'worktree 分支 提交' },
            { id: 'environment', label: '终端与编辑器', icon: 'terminal', keywords: 'shell bash powershell VS Code Cursor 编辑器' },
            { id: 'connections', label: '连接', icon: 'server', keywords: 'SSH 服务器 远程 云服务器 密钥 密码' },
        ]],
    ['全链哨兵', [
            { id: 'sentinel-traffic', label: '流量审计', icon: 'pulse', keywords: '全链哨兵 执行与审计 流量 HTTP 报文 检索 导出 traffic' },
            { id: 'sentinel-mitm', label: 'MITM 与下游代理', icon: 'link', keywords: '全链哨兵 MITM 代理 下游代理 downstream proxy replayd 证书 CA' },
            { id: 'sentinel-reports', label: '报告中心', icon: 'file', keywords: '全链哨兵 报告中心 HTML 模板 强制模板 沙箱预览 导出 tpl-pentest-html tpl-redteam-html' },
            { id: 'sentinel-vulns', label: '漏洞中枢', icon: 'shield-alert', keywords: '全链哨兵 漏洞中枢 PoC 一键复现脚本 评比 CVSS 通知条件' },
            { id: 'sentinel-worklink', label: '目标与工作链路', icon: 'branch', keywords: '全链哨兵 持续目标 工作链路 engineeringRunId workLinkId' },
        ]],
    ['Chat 日常助手', [
            { id: 'daily', label: '效率工具箱', icon: 'spark', keywords: 'Chat 日常 写作 Pandoc Marp yt-dlp FFmpeg DuckDB jq MarkItDown Typst Whisper Tesseract Obsidian Notion 音视频 文档 表格 MCP Skills' },
        ]],
    ['扩展', [
            { id: 'mcp', label: 'MCP 插件', icon: 'plug', keywords: 'mcp 插件市场 导入 registry github 服务器 工具 搜索 状态 time 时间 时区 context7 文档 记忆 sqlite 智谱 github deepwiki fetch filesystem' },
            { id: 'agents', label: '子 Agent', icon: 'bot', keywords: '子 Agent 自定义 agents 审查员 探索者 执行者 测试员 规划师' },
            { id: 'skills', label: 'Skills', icon: 'book', keywords: '技能 命令 已移出 插件 共享 启用 停用 批量 恢复 github 安装 调试 测试 设计 取证 攻防 日常 写作' },
            { id: 'browser', label: '浏览器', icon: 'globe', keywords: 'browser 网页 截图 点击 localhost 测试' },
            { id: 'utilities', label: '小工具', icon: 'cards', keywords: '小工具 下载 自动 安装 准备 命令 工具箱 jq yq shfmt dasel rg ripgrep SHA-256' },
            { id: 'computer', label: '电脑操作', icon: 'monitor', keywords: 'computer use 电脑 桌面 鼠标 键盘 截屏 截图 点击 窗口 控件 键鼠 输入 自检 UIA' },
        ]],
    ['其他', [
            { id: 'import', label: '导入', icon: 'import', keywords: 'DeepSeek Harness 迁移 导入 配置' },
            { id: 'archived', label: '已归档', icon: 'archive', keywords: '归档 会话' },
            { id: 'diag', label: '诊断', icon: 'pulse', keywords: '网络 日志' },
            { id: 'about', label: '关于与更新', icon: 'info', keywords: '版本 帮助 使用说明 自动更新 升级 检查更新 release latest.json' },
        ]],
];
const ALIASES = { memory: 'personal', help: 'about' };
let root = null;
let onKey = null;
let pageCleanup = null;
let navCleanup = null;
let pageGeneration = 0;
function disposeSettingsPage() {
    pageGeneration++;
    const cleanup = pageCleanup;
    pageCleanup = null;
    cleanup?.();
}
/** instant=true：换页重开时直接移除旧窗口，不播退场（避免两层遮罩叠在一起闪一下） */
export function closeSettings(instant) {
    disposeSettingsPage();
    navCleanup?.();
    navCleanup = null;
    const r = root;
    root = null;
    if (r) {
        if (instant === true)
            r.remove();
        else
            dismiss(r);
    }
    if (onKey)
        document.removeEventListener('keydown', onKey, true);
    emit('sessions');
}
export const settingsOpen = () => Boolean(root);
export function openSettings(page = 'general', banner) {
    closeSettings(true);
    page = ALIASES[page] ?? page;
    const navList = h('div', { class: 'scroll' });
    const search = h('input', { placeholder: '搜索设置', 'aria-label': '搜索设置分类' });
    const pageEl = h('div', { class: 'page' });
    const compact = globalThis.matchMedia?.('(max-width: 800px)');
    const currentTitle = h('span');
    const browse = h('button', { class: 'settings-browse', type: 'button', 'aria-expanded': 'false',
        onclick: () => sections(!panel.classList.contains('sections-open')) },
        icon('layers'), h('span', null, '设置分类'), icon('right'), currentTitle, icon('down'));
    function sections(open, focus = true) {
        panel.classList.toggle('sections-open', open);
        browse.setAttribute('aria-expanded', String(open));
        if (focus) (open ? search : browse).focus({ preventScroll: true });
        if (open) search.select();
    }
    let cur = page;
    const go = async (p) => {
        disposeSettingsPage();
        const generation = pageGeneration;
        cur = p;
        currentTitle.textContent = GROUPS.flatMap(([, pages]) => pages).find(x => x.id === p)?.label || '设置';
        if (compact?.matches) sections(false, panel.classList.contains('sections-open'));
        navList.querySelectorAll('.ni').forEach(n => n.classList.toggle('on', n.dataset.p === p));
        if (!compact?.matches) navList.querySelector('.ni.on')?.scrollIntoView({ block: 'nearest' });
        const inner = h('div', { class: 'page-inner' });
        pageEl.replaceChildren(inner);
        pageEl.scrollTop = 0;
        enter(inner);
        try {
            const cleanup = await PAGE_RENDER[p](inner, banner);
            if (generation !== pageGeneration || !inner.isConnected) {
                if (typeof cleanup === 'function') cleanup();
                return;
            }
            pageCleanup = typeof cleanup === 'function' ? cleanup : null;
        }
        catch (e) {
            inner.append(h('div', { class: 'notice error' }, icon('alert'), h('span', null, String(e.message))));
        }
        banner = undefined;
    };
    const drawNav = () => {
        const q = search.value.trim().toLowerCase();
        navList.replaceChildren(...GROUPS.flatMap(([g, pages]) => {
            const hit = pages.filter(p => !q || p.label.toLowerCase().includes(q) || (p.keywords ?? '').toLowerCase().includes(q));
            if (!hit.length)
                return [];
            return [h('div', { class: 'grp' }, g), ...hit.map(p => h('button', { class: `ni ${p.id === cur ? 'on' : ''}`, 'data-p': p.id, onclick: () => void go(p.id) }, icon(p.icon), p.label))];
        }));
    };
    search.addEventListener('input', drawNav);
    search.addEventListener('keydown', e => {
        if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229 && !e.repeat) {
            e.preventDefault();
            navList.querySelector('.ni')?.click();
        }
    });
    drawNav();
    const panel = h('div', { class: 'settings', role: 'dialog', 'aria-label': '设置' }, browse, h('nav', { 'aria-label': '设置分类' }, h('label', { class: 'nav-search' }, icon('search'), search), navList), pageEl, iconBtn('x', '关闭（Esc）', closeSettings, 'close'));
    // Chromium may focus the body as soon as a media query hides the
    // active input, before the matchMedia callback receives the change.
    let focusArea = '';
    panel.addEventListener('focusin', event => {
        focusArea = event.target === browse ? 'browse' : event.target.closest('nav') ? 'nav' : '';
    });
    const onWidth = () => {
        const movable = panel.contains(document.activeElement) || document.activeElement === document.body;
        const restore = movable && !document.querySelector('.overlay:not(.leaving), .menu');
        sections(false, restore && compact.matches && focusArea === 'nav');
        if (restore && !compact.matches && focusArea === 'browse') search.focus({ preventScroll: true });
    };
    compact?.addEventListener('change', onWidth);
    navCleanup = () => compact?.removeEventListener('change', onWidth);
    root = h('div', { class: 'settings-ov', onmousedown: (e) => e.target === root && closeSettings() }, panel);
    document.body.appendChild(root);
    onKey = (e) => {
        if (e.key === 'Escape' && !e.isComposing && e.keyCode !== 229 && !document.querySelector('.overlay, .menu')) {
            e.stopPropagation();
            if (e.repeat) return;
            if (compact?.matches && panel.classList.contains('sections-open')) return sections(false);
            closeSettings();
        }
    };
    document.addEventListener('keydown', onKey, true);
    void go(page);
}
// ───────────────────────── 小组件 ─────────────────────────
async function refreshConfig() {
    S.config = await call('config.get');
    emit('config');
    return S.config;
}
/** 一行设置：左边标题和说明，右边控件 */
function row(label, desc, ...ctl) {
    return h('div', { class: 'row2' }, h('div', { class: 'lbl' }, h('b', null, label), desc ? h('small', null, desc) : null), h('div', { class: 'ctl' }, ...ctl));
}
function stackRow(label, desc, ...ctl) {
    return h('div', { class: 'row2 stack' }, h('div', { class: 'lbl' }, h('b', null, label), desc ? h('small', null, desc) : null), h('div', { class: 'ctl' }, ...ctl));
}
const group = (...rows) => h('div', { class: 'group' }, ...rows);
const title = (t, lead) => [h('h1', null, t), lead ? h('p', { class: 'lead' }, lead) : null];
const section = (t, lead) => [h('h2', null, t), lead ? h('p', { class: 'lead' }, lead) : null];
function field(label, hint, ...ctl) {
    const body = h('div', { class: 'ctl' }, ...ctl);
    const controls = body.querySelectorAll('input:not([type="hidden"]), select, textarea');
    const control = controls.length === 1 ? controls[0] : null;
    const heading = h('label', null, label, hint ? h('small', null, hint) : null);
    if (control && !control.closest('label')) {
        if (!control.id) {
            field.nextId = (field.nextId ?? 0) + 1;
            control.id = 'solo-settings-field-' + field.nextId;
        }
        heading.htmlFor = control.id;
    }
    return h('div', { class: 'f' }, heading, body);
}
function seg(options, value, on, cls = '') {
    const el = h('div', { class: `seg ${cls}` });
    const draw = (v) => el.replaceChildren(...options.map(([id, label, ic]) => h('button', { class: id === v ? 'on' : '', title: label, 'data-v': id, onclick: () => {
            draw(id);
            on(id);
        } }, ic ? icon(ic) : null, cls.includes('icons') ? null : label)));
    draw(value);
    return el;
}
function toggle(on, set, disabled = false) {
    const b = h('button', { class: `toggle ${on ? 'on' : ''}`, role: 'switch', 'aria-checked': String(on), disabled });
    b.addEventListener('click', () => {
        if (disabled)
            return;
        on = !on;
        b.classList.toggle('on', on);
        b.setAttribute('aria-checked', String(on));
        set(on);
    });
    return b;
}

function textInput(value, placeholder, onchange, width = '220px') {
    const el = h('input', { class: 'input mono', placeholder, value: value ?? '', style: `width:${width}` });
    el.addEventListener('change', () => onchange(el.value.trim()));
    return el;
}

function numInput(value, placeholder, onchange, width = '150px') {
    const el = h('input', { class: 'input', type: 'number', min: '0', placeholder, value: value != null ? String(value) : '', style: `width:${width}` });
    el.addEventListener('change', () => onchange(el.value.trim() === '' ? '' : Number(el.value)));
    return el;
}
async function save(input, quiet = false) {
    try {
        S.config = await call('config.save', input);
        emit('config');
        if (!quiet)
            toast('已保存');
        return true;
    }
    catch (e) {
        errorToast(e);
        return false;
    }
}
async function setPrefs(patch) {
    S.prefs = await call('prefs.set', patch);
    emit('prefs');
}
// ───────────────────────── 常规 ─────────────────────────
async function generalPage(el) {
    const cfg = await refreshConfig();
    const p = S.prefs;
    const proxyInput = h('input', { class: 'input mono', placeholder: 'http://127.0.0.1:7890', value: !['system', 'direct'].includes(p.proxy) ? p.proxy : '', style: 'width:220px' });
    proxyInput.hidden = ['system', 'direct'].includes(p.proxy);
    proxyInput.addEventListener('change', () => void setPrefs({ proxy: proxyInput.value.trim() || 'system' }));
    const homeLabel = h('span', { class: 'mono', style: 'color: var(--muted); font-size: 12px; max-width: 260px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap' }, p.homeDir ? shortPath(p.homeDir) : '用户主目录');
    append(el, [
        ...title('常规'),
        ...section('权限'),
        group(stackRow('默认权限模式', '新建本机会话默认「命令直行」。普通命令可直接写文件或联网，危险命令和敏感操作仍需确认。选「询问权限」可恢复逐次确认。已有会话可在输入框左下角切换（Shift+Tab）。', seg(MODES.map(m => [m.id, m.short]), cfg.permissionMode, async v => {
            await save({ permissionMode: v }, true);
            el.replaceChildren();
            void generalPage(el);
        }, 'command-modes')), row('完整访问权限', '开启后新会话使用「跳过权限」，普通命令和文件编辑等工具会直接执行。只在能随时恢复的环境里开启。', toggle(cfg.permissionMode === 'yolo', async (v) => {
            if (v && !(await confirmDialog({ title: '默认跳过权限？', message: '新会话会不经询问直接改文件、运行任何命令。', ok: '开启', danger: true }))) {
                el.replaceChildren();
                return void generalPage(el);
            }
            await save({ permissionMode: v ? 'yolo' : 'ask' }, true);
            el.replaceChildren();
            void generalPage(el);
        })), row('危险命令仍要确认', '只影响「跳过权限」。开启后还会询问重置工作区、强制推送等高风险命令。「命令直行」始终保留危险命令确认。', toggle(cfg.confirmDangerous === true, v => void save({ confirmDangerous: v }, true))), row('项目外写文件要确认', '默认关闭。打开后，写入 / 修改项目目录（和 ~/.solo）之外的文件在任何模式下都先问你，包括“跳过权限”。防止模型把文件写到系统目录或别的项目里', toggle(cfg.confirmOutsideWrites === true, v => void save({ confirmOutsideWrites: v }, true))),row('读到可疑外部内容后外发也要确认', '默认关闭。会话里读到疑似注入的网页 / 题目 / 命令输出后，接下来联网、外发（curl、nc 等）也要先问你一次。做 CTF 经常要联网打靶，默认不额外确认；把本机密钥 / 敏感文件发出去的命令始终会问，不受此开关影响。灾难性删除与管道远程执行脚本在读到可疑内容后也始终重新确认', toggle(cfg.confirmEgressAfterInjection === true, v => void save({ confirmEgressAfterInjection: v }, true))), row('提问自动继续', '“跳过权限”模式下直接由 JANUS 自主决策继续、不再弹窗打断；其他模式下提问 1 分钟后显示倒计时，5 分钟没人回答按最佳判断继续（夜里跑的定时任务也一样）。关掉后所有模式下提问都会一直等你回答', toggle(cfg.askAutoContinue !== false, v => void save({ askAutoContinue: v }, true)))),
        ...section('自主工作'),
        group(
            row('输入时智能推荐工作流', '在输入框描述多步骤任务（取证/攻防/编程/文档导出等）时，自动匹配对应工作流并提供一键预填启动；本地模型与 DeepSeek/GLM 等联网模型在对话中也会自动推荐并调用工作流', toggle(p.autoWorkflowHint !== false, v => void setPrefs({ autoWorkflowHint: v }))),
            row('后台任务结束后自动继续', 'JANUS 把耗时的命令（破解、扫描、镜像分析、长时间编译）放到后台后，如果这一轮先结束了，命令跑完时自动接着处理结果，不用你再发消息。你手动停掉的、开发服务器这类不会自己结束的不算', toggle(cfg.autoResumeBackground !== false, v => void save({ autoResumeBackground: v }, true))),
            row('多派子 Agent', '用云端模型时更积极地派子 Agent：大范围查找交给 explore（几个方向一起并行），一轮里自己连着查了 6 步还没派就提醒一次；改了 2 个以上代码文件收尾前先让审查员看一遍。本地模型不开子 Agent，不受影响', toggle(cfg.delegateMore !== false, v => void save({ delegateMore: v }, true))),
            row('收尾前先验证', '改了代码却没运行过任何命令就要结束时，提醒 JANUS 先跑一下脚本 / 测试 / 编译确认能用；做不到的会在回复里说明哪些没验证', toggle(cfg.verifyNudge !== false, v => void save({ verifyNudge: v }, true))),
            row('出错时先找原因', '命令不存在、路径不对、编辑没匹配上等常见错误附上具体处理建议；连续 3 次失败时提醒 JANUS 停下来找原因、换个思路，而不是反复试同样的东西', toggle(cfg.errorRecovery !== false, v => void save({ errorRecovery: v }, true))),
            row('攻防启用 JANUS CTF 专家人格', '进入 Work「攻防」模式（或自动模式识别为攻防/CTF/AWDP 场景）时，动态套用 JANUS 专属 CTF 攻防专家人格（v3.0）：原件只读、双环境分工、9 大题型策略、三轮止损、ECHO 复核并按标准 CTF 模板作答（输入 /persona 可预览全文）', toggle(cfg.ctfPersona !== false, v => void save({ ctfPersona: v }, true))),
            row('收尾前先核验 flag', '出现了 flag 样式的字符串、但一个都还没核验就要结束时，提醒 JANUS 先确认这个 flag 是不是真答案（格式对不对、来源对不对，能提交就提交），并把结果记进侦查笔记', toggle(cfg.flagVerify !== false, v => void save({ flagVerify: v }, true))),
        ),
        ...section('核验与识别'),
        group(
            row('交叉模型核验（配了多个服务时）', '核验候选 flag / 结果时，让“核验员”用另一个模型服务来独立核验（优先不同家族，如 GLM↔DeepSeek），避免“自己验自己”、把自己编的答案也一起认了。只配了一个服务时此项不起作用。可在下方“交叉核验服务”里指定用哪个，留空自动挑', toggle(cfg.crossVerify !== false, v => void save({ crossVerify: v }, true))),
            stackRow('交叉核验服务（可选）', '指定上面“交叉模型核验”用哪个模型服务（填你在“模型服务”里的服务名）。留空则自动挑一个和当前不同家族的服务', textInput(cfg.verifyProvider ?? '', '留空=自动', v => void save({ verifyProvider: v }, true), '240px')),
            stackRow('flag 格式', '内置已认 flag{...}、ctf{...}、CTF{...}。如果这个比赛用别的格式，在这里补上前缀（空格或逗号分隔，如 HTB, picoCTF），或写一条正则（/.../）。只影响界面上 flag 的识别和提醒', textInput(cfg.flagFormats ?? '', '例如 HTB, picoCTF', v => void save({ flagFormats: v }, true), '240px')),
        ),
        ...section('上下文与预算'),
        group(
            stackRow('上下文压缩档位', '长任务里保留多少历史、多早开始压缩。强档保留更多细节（适合 DeepSeek、GLM、Qwen、GPT 等大模型）；弱档压得更狠、更省、更稳（适合 flash / mini 这类小模型）。自动按模型名判断', seg([['auto', '自动'], ['strong', '强档'], ['standard', '标准'], ['weak', '弱档']], cfg.contextProfile ?? 'auto', v => void save({ contextProfile: v === 'auto' ? null : v }, true))),
            stackRow('采样档位', '控制模型的温度 / top-p。精确档略微降温，工具调用和拿 flag 更稳、少瞎编；均衡档更接近各家默认；发散档升温，适合头脑风暴 / 多路试解。思考模型不接受自定义温度，会自动忽略', seg([['precise', '精确'], ['balanced', '均衡'], ['diverse', '发散']], cfg.sampling ?? 'precise', v => void save({ sampling: v }, true))),
            stackRow('会话预算（可选）', '给单条会话设个总花费上限：模型自己看得到，用到约 8 成会提醒收尾、到顶就停下（子 Agent / 目标检查的花费也算在内）。两个都填按先到为准；留空不限制。JANUS 不限步数又免确认，长任务容易悄悄烧，这个兜底', h('div', { style: 'display:flex; gap:10px; align-items:center; flex-wrap:wrap' }, numInput(cfg.budgetTokens, 'token 上限', v => void save({ budgetTokens: v }, true), '160px'), h('span', { class: 'field-hint', style: 'margin:0' }, 'tokens'), numInput(cfg.budgetUSD, '花费上限', v => void save({ budgetUSD: v }, true), '120px'), h('span', { class: 'field-hint', style: 'margin:0' }, '美元'))),
        ),
        ...section('常规'),
        group(row('没有打开项目时的文件夹', '直接新建会话、没选项目时，JANUS 在这个文件夹里工作', homeLabel, h('button', { class: 'btn sm', onclick: async () => {
                const dir = await call('project.pick');
                if (dir) {
                    await setPrefs({ homeDir: dir });
                    homeLabel.textContent = shortPath(dir);
                }
            } }, '更改')), row('发送方式', null, seg([['enter', 'Enter 发送'], ['ctrl-enter', 'Ctrl+Enter 发送']], p.sendKey, v => void setPrefs({ sendKey: v }))), row('新会话默认联网', '允许模型联网搜索和抓取网页（输入栏的「联网」可以按会话切换）', toggle(p.web, v => void setPrefs({ web: v }))), row('完成通知', '窗口不在前台时，任务完成或需要你确认会弹系统通知', toggle(p.notify, v => void setPrefs({ notify: v }))), row('关闭前确认', '有会话在运行时，关闭窗口前先问你', toggle(p.confirmClose, v => void setPrefs({ confirmClose: v }))), row('关闭后留在后台', '关闭窗口时 JANUS 留在系统托盘继续运行（定时任务需要）', toggle(p.tray, v => void setPrefs({ tray: v }))), row('开机启动', '登录 Windows 后在后台启动 JANUS', toggle(p.launchAtLogin, v => void setPrefs({ launchAtLogin: v }))), row('网络代理', '默认跟随系统代理（Clash 等开了“系统代理”就能用）', seg([['system', '跟随系统'], ['direct', '不使用'], ['custom', '自定义']], ['system', 'direct'].includes(p.proxy) ? p.proxy : 'custom', v => {
            proxyInput.hidden = v !== 'custom';
            if (v !== 'custom')
                void setPrefs({ proxy: v });
            else
                proxyInput.focus();
        }), proxyInput), S.boot.platform === 'win32' ? row('桌面快捷方式', null, h('button', { class: 'btn sm', onclick: async () => {
                try {
                    await call('shell.desktopShortcut');
                    toast('已在桌面创建快捷方式');
                }
                catch (e) {
                    errorToast(e);
                }
            } }, '创建')) : null),
    ]);
}
// ───────────────────────── 外观 ─────────────────────────
async function appearancePage(el) {
    const p = S.prefs;
    const sizes = [['sm', '小号', 14], ['md', '中等', 15], ['lg', '大号', 16.5]];
    const size = sizes.reduce((a, b) => (Math.abs(b[2] - p.fontSize) < Math.abs(a[2] - p.fontSize) ? b : a))[0];
    const set = async (patch) => {
        await setPrefs(patch);
        applyAppearance(S.prefs);
    };
    const surfaceGrid = h('div', { class: 'studio-surface-grid', role: 'radiogroup', 'aria-label': '界面材质' });
    const drawSurfaces = (cur) => surfaceGrid.replaceChildren(...STUDIO_SURFACES.map(s => h('button', {
        type: 'button',
        class: `studio-surface-card${s.id === cur ? ' on' : ''}`,
        role: 'radio',
        'aria-checked': String(s.id === cur),
        'data-surface': s.id,
        onclick: () => {
            drawSurfaces(s.id);
            void set({ surfaceStyle: s.id });
        },
    },
        h('div', { class: `studio-surface-thumb is-${s.id}`, 'aria-hidden': 'true' },
            h('span', { class: 'st-side' }),
            h('span', { class: 'st-main' }, h('span', { class: 'st-bar' }), h('span', { class: 'st-card' }))),
        h('div', { class: 'studio-surface-meta' }, h('b', null, s.name), h('small', null, s.desc)))));
    drawSurfaces(p.surfaceStyle || 'studio');

    const accentRow = h('div', { class: 'studio-accent-row', role: 'radiogroup', 'aria-label': '强调色' });
    const drawAccents = (cur) => accentRow.replaceChildren(...STUDIO_ACCENTS.map(a => h('button', {
        type: 'button',
        class: `studio-swatch${a.id === cur ? ' on' : ''}`,
        role: 'radio',
        'aria-checked': String(a.id === cur),
        'data-accent': a.id,
        style: `--sw-color:${a.color}`,
        onclick: () => {
            drawAccents(a.id);
            void set({ accent: a.id });
        },
    }, h('span', { class: 'studio-swatch-dot', 'aria-hidden': 'true' }), a.label)));
    drawAccents(p.accent || 'deepseek');

    append(el, [
        ...title('外观', '4 套 Studio 表面材质、6 套强调色、对话排版与信息密度均即时生效免重启；在任意界面按 Alt+P 或右键点击最左栏主题图标，均可弹出实时浮层调色盘。'),
        group(
            row('主题', null, seg([['system', '跟随系统', 'monitor'], ['light', '浅色', 'sun'], ['dark', '深色', 'moon']], p.theme, v => void set({ theme: v }), 'icons')),
            stackRow('界面材质', 'Studio 曜石层感、极光深空 Aurora、极简纯黑或温润书房，即时切换免重启', surfaceGrid),
            stackRow('强调色', 'JANUS 全局焦点、主按钮与活跃指示条色彩（6 套 WCAG 校验色板）', accentRow),
            row('对话排版风格', '卡片层次带立体气泡与边框层次；杂志极简弱化边框，聚焦长文阅读体验', seg(STUDIO_CHAT_STYLES.map(c => [c.id, c.label]), p.chatStyle || 'cards', v => void set({ chatStyle: v }))),
            row('信息密度', '调整侧栏、首屏卡片、气泡与团队看板的排布紧凑度', seg(STUDIO_DENSITIES.map(d => [d.id, d.label]), p.density || 'comfortable', v => void set({ density: v }))),
            row('对话字体', '对话记录使用的字体', seg([['sans', '默认'], ['serif', '衬线']], p.transcriptFont, v => void set({ transcriptFont: v }))),
            row('对话文字大小', '对话记录文本的大小', seg(sizes.map(([id, l]) => [id, l]), size, v => void set({ fontSize: sizes.find(s => s[0] === v)[2] }))),
            row('对话记录宽度', '对话记录栏和输入栏的最大宽度', seg([['narrow', '窄版'], ['medium', '中等'], ['wide', '宽幅']], p.width, v => void set({ width: v }))),
            row('对话视图', '工具步骤显示多少。详细：全部展开；标准：步骤多时收起；精简：只看结论（Ctrl+O 轮换）', seg([['verbose', '详细'], ['normal', '标准'], ['summary', '精简']], p.view ?? 'normal', v => void set({ view: v }))),
            row('动效', '减少流式回复、磨砂层和其他界面元素中的动画效果', seg([['system', '系统'], ['reduced', '减弱']], p.motion, v => void set({ motion: v }))),
            row('侧边栏会话分组', null, seg([['date', '按时间'], ['project', '按项目']], p.groupBy, v => void set({ groupBy: v })))),
    ]);
}
// ───────────────────────── 个性化 ─────────────────────────
async function personalPage(el) {
    const loc = currentLoc();
    const m = await call('memory.get', loc);
    const g = h('textarea', { class: 'textarea', style: 'min-height:170px; font-family: var(--font); font-size: 13.5px', placeholder: '对所有项目都适用的偏好，例如：\n- 回答用中文，代码注释用英文\n- 提交信息遵循 Conventional Commits\n- 改完代码先跑测试再汇报' });
    g.value = m.global;
    const p = h('textarea', { class: 'textarea', style: 'min-height:220px', placeholder: '这个项目的构建 / 测试命令、架构、约定……（可以在会话里输入 /init 自动生成）' });
    p.value = m.project;
    append(el, [
        ...title('个性化', 'JANUS 每次开会话都会读这些说明。项目里已有的 AGENTS.md、DEEPSEEK.md 也会一起读取。'),
        group(stackRow('自定义指令', `对所有项目生效 · ${shortPath(m.globalPath)}`, g, h('button', { class: 'btn primary sm', onclick: async () => {
                await call('memory.save', 'global', loc, g.value).catch(errorToast);
                toast('已保存');
            } }, '保存')), loc ? stackRow(`项目说明：${locName(loc)}`, `${isRemote(loc) ? '在服务器上 · ' : ''}${isRemote(loc) ? m.projectPath : shortPath(m.projectPath)}`, p, h('button', { class: 'btn primary sm', onclick: async () => {
                await call('memory.save', 'project', loc, p.value).catch(errorToast);
                toast('已保存');
            } }, '保存')) : null),
    ]);
    await autoMemorySection(el, loc);
}
const MEM_TYPE = { user: '关于你', feedback: '做事方式', project: '项目背景', reference: '外部资料' };
/** 项目记忆：solo 自己记下的偏好和背景，可以查看、修改、删除 */
async function autoMemorySection(el, loc) {
    const cfg = S.config ?? (await refreshConfig());
    const list = h('div');
    const draw = async () => {
        const info = loc ? await call('automem.list', loc).catch(() => null) : null;
        if (!info) {
            list.replaceChildren(group(h('div', { class: 'empty', style: 'padding:14px 16px' }, loc ? '读取项目记忆失败。' : '先打开一个项目。')));
            return;
        }
        const rows = info.entries.map(e => h('div', { class: 'item-row mem-row' }, h('span', { class: 'skill-ic' }, icon(e.type === 'user' ? 'user' : e.type === 'feedback' ? 'check' : e.type === 'reference' ? 'link' : 'book')), h('div', { class: 'body' }, h('b', null, e.name, e.type ? h('span', { class: 'badge' }, MEM_TYPE[e.type] ?? e.type) : null), h('small', null, e.description || e.file)), iconBtn('edit', '查看 / 修改', () => void editMemory(loc, e.file, draw), 'sm'), iconBtn('trash', '删除这条记忆', async () => {
            if (!(await confirmDialog({ title: `删除记忆「${e.name}」？`, message: 'JANUS 以后不会再记得这件事（也会从索引 MEMORY.md 里去掉）。', ok: '删除', danger: true })))
                return;
            await call('automem.remove', loc, e.file).catch(errorToast);
            void draw();
        }, 'sm')));
        list.replaceChildren(group(...(rows.length ? rows : [h('div', { class: 'empty', style: 'padding:14px 16px' }, '还没有记忆。你说出偏好（比如“以后都用 pnpm”）、纠正它的做法，或者直接说“记住……”，JANUS 会自己记下来。')])), h('div', { class: 'field-hint', style: 'display:flex; gap:8px; align-items:center; flex-wrap:wrap' }, h('span', { class: 'mono' }, shortPath(info.dir)), h('button', { class: 'btn sm ghost', onclick: async () => {
                const r = await call('automem.heal', loc).catch(errorToast);
                if (!r)
                    return;
                const fixes = [];
                if (r.brokenRemoved) fixes.push(`清理 ${r.brokenRemoved} 条死链`);
                if (r.duplicatesRemoved) fixes.push(`去重 ${r.duplicatesRemoved} 条索引`);
                if (r.orphansIndexed) fixes.push(`补录 ${r.orphansIndexed} 个孤立文件`);
                if (r.secretsRedacted) fixes.push(`脱敏 ${r.secretsRedacted} 处密钥`);
                toast(fixes.length ? `记忆体检完成：${fixes.join('，')}` : `记忆健康（共 ${r.total} 条），无需清理`);
                void draw();
            } }, icon('spark'), '整理与体检'), h('button', { class: 'btn sm ghost', onclick: async () => {
                const p = await call('automem.progress', loc).catch(errorToast);
                if (!p?.content)
                    return toast('暂无进度账本，在会话中输入 /progress 或触发上下文压缩后会自动生成');
                void editMemory(loc, 'PROGRESS.md', draw);
            } }, icon('book'), '进度账本'), h('button', { class: 'btn sm ghost', onclick: () => void call('shell.open', info.dir) }, icon('folder'), '打开文件夹')));
    };
    append(el, [
        ...section('项目记忆', 'JANUS 在工作中记下关于你和这个项目、但代码里看不出来的事（偏好、纠正过的做法、背景），下次在这个项目里开会话时自动带上。常规写入自动保存，若当前会话读取过外部未信任内容或触发防注入检测则强制二次确认（OWASP ASI-06 防记忆投毒）。'),
        group(row('自动记忆', '关掉后 JANUS 不再读取和写入项目记忆（已有的记忆保留）', toggle(cfg.autoMemory, v => void save({ autoMemory: v }, true)))),
        list,
    ]);
    await draw();
}
async function editMemory(loc, file, done) {
    let text = '';
    try {
        text = await call('automem.read', loc, file);
    }
    catch (e) {
        return errorToast(e);
    }
    const ta = h('textarea', { class: 'textarea', style: 'min-height: 260px' });
    ta.value = text;
    const close = openDialog({
        title: file,
        message: '开头 --- 之间是这条记忆的名字、说明和类型，下面是内容。',
        wide: true,
        body: h('div', null, ta, h('div', { class: 'actions' }, h('button', { class: 'btn ghost', onclick: () => close() }, '取消'), h('button', { class: 'btn primary', onclick: async () => {
                try {
                    await call('automem.save', loc, file, ta.value);
                    toast('已保存');
                    close();
                    done();
                }
                catch (e) {
                    errorToast(e);
                }
            } }, '保存'))),
    });
    ta.focus();
}
// ───────────────────────── 电脑操作 ─────────────────────────
function utilitiesPage(el) {
    append(el, title('小工具', '本机命令需要工具时，优先使用已有程序。下载的工具只供 JANUS 使用。'));
    return mountUtilityStatus(el, {
        windows: S.boot.platform === 'win32',
        check: () => call('utilities.check'),
        prepare: id => call('utilities.prepare', id),
        save: autoUtilities => setPrefs({ autoUtilities }),
    });
}
function computerPage(el) {
    const state = currentView()?.state;
    append(el, title('电脑操作', '让 JANUS 查找 Windows 窗口、识别控件、点击和输入。'));
    return mountComputerStatus(el, {
        windows: S.boot.platform === 'win32',
        remote: remoteComputerSession(state, currentLoc()),
        plan: (state?.mode ?? S.homeOptions.mode ?? S.config?.permissionMode ?? S.prefs.defaultMode) === 'plan',
        enabled: () => Boolean(S.prefs.computer),
        save: computer => setPrefs({ computer }),
        screenEnabled: () => S.prefs.computerScreenFallback !== false,
        saveScreen: computerScreenFallback => setPrefs({ computerScreenFallback }),
        check: () => call('computer.check'),
    });
}
// ───────────────────────── 浏览器 ─────────────────────────
async function browserPage(el) {
    const p = S.prefs;
    append(el, [
        ...title('浏览器', 'JANUS 内置一个 Chromium 浏览器。agent 可以用它打开你正在做的网页（比如 localhost:3000），读取内容、点击、输入、截图、查看控制台报错，用来检查页面效果和调试。'),
        group(row('允许 agent 使用浏览器', '给 agent 提供 Browser 工具（新建或重新打开的会话生效）', toggle(p.browser, v => void setPrefs({ browser: v }))), row('显示浏览器窗口', '在旁边打开一个窗口，能看到 agent 在做什么（不抢焦点）；关闭则在后台运行', toggle(p.browserShow, v => void setPrefs({ browserShow: v }))), row('登录状态', 'Cookie 和登录状态单独保存，和你自己的 Chrome 互不影响', h('button', { class: 'btn sm', onclick: async () => {
                if (!(await confirmDialog({ title: '清除浏览器数据？', message: '内置浏览器里的 Cookie、缓存和登录状态都会被清除。', ok: '清除', danger: true })))
                    return;
                await call('browser.clearData').catch(errorToast);
                toast('已清除');
            } }, '清除数据'))),
        ...section('权限'),
        group(row('不用确认', '打开本机地址（localhost、127.0.0.1、file://）、读取页面、滚动、截图、看控制台'), row('需要确认', '打开外部网站、点击、输入、按键、执行脚本。确认时选「本次会话都允许」，同一个网站就不再询问；也可以在「权限」里加 Browser(localhost) 这样的规则')),
    ]);
    const ci = await call('chrome.info').catch(() => null);
    append(el, [
        ...section('Chrome 控制 · 操控你真实的 Chrome'),
        h('div', { class: 'tip-box' }, icon('alert'), h('span', null, '上面是 JANUS 自己的内置浏览器窗口。想让 agent 操控你平时用的 Chrome（带你现有的登录、扩展、标签页），装下面这个配套扩展再打开开关。')),
        group(row('允许操控我的 Chrome', '给 agent 一个 ChromeBrowser 工具，经配套扩展操控你的 Chrome（新建 / 重开会话生效）', toggle(Boolean(p.chromeControl), v => void setPrefs({ chromeControl: v }))), ci ? row('配对码', (ci.connected ? '扩展已连接 ✓。' : '扩展尚未连接。') + ' 复制后粘贴到 Chrome 扩展弹窗里', h('button', { class: 'btn sm', onclick: () => { void navigator.clipboard?.writeText(ci.token); toast('已复制配对码'); } }, '复制配对码')) : null, ci ? row('扩展文件夹', ci.extPath, h('button', { class: 'btn sm', onclick: () => { void navigator.clipboard?.writeText(ci.extPath); toast('已复制路径'); } }, '复制路径')) : null),
        h('div', { class: 'tip-box' }, icon('info'), h('span', null, '装法：Chrome 打开 chrome://extensions → 右上角开「开发者模式」→「加载已解压的扩展程序」选上面的文件夹 → 点扩展图标，地址填 ' + (ci ? 'http://127.0.0.1:' + ci.port : 'http://127.0.0.1:8777') + '、粘贴配对码、勾选启用。之后对 JANUS 说「用我的 Chrome 打开 X」。操控外部网站 / 点击 / 输入前会先征求你同意（跳过权限模式除外）。')),
    ]);
}
// ───────────────────────── 快捷键 ─────────────────────────
async function shortcutsPage(el) {
    const keys = [
        ['Ctrl+N', '新建会话'], ['Ctrl+K', '搜索会话'], ['Ctrl+Shift+O', '打开项目文件夹'], ['Ctrl+,', '设置'], ['Ctrl+F', '在对话里查找'],
        ['Ctrl+`', '终端'], ['Ctrl+J', '工作台面板'], ['Ctrl+B', '显示 / 隐藏侧边栏'], ['Ctrl+O', '切换对话视图（标准 / 详细 / 精简）'],
        ['Enter / Shift+Enter', '发送 / 换行（可在常规设置里改成 Ctrl+Enter 发送）'], ['↑ / ↓', '输入框为空时翻出这条会话里之前发过的消息'], ['Shift+Tab', '切换权限模式'], ['Ctrl+M', '切换模型'], ['Ctrl+Shift+E', '润色输入框里的草稿（Ctrl+Z 撤回）'], ['Ctrl+T', '切换思考强度'], ['Esc / Ctrl+.', '停止当前任务'],
        ['Y / N', '聚焦当前确认卡片：允许一次 / 拒绝。「本次会话都允许」须先核对匹配规则，再明确确认。'], ['@', '引用项目里的文件'], ['/', '命令（/init /review /commit /compact /undo /plan …）'],
        ['Ctrl+= / Ctrl+- / Ctrl+0', '放大 / 缩小 / 还原'], ['F12', '开发者工具'],
    ];
    append(el, [
        ...title('键盘快捷键'),
        group(h('table', { class: 'table' }, h('tbody', null, keys.map(([k, d]) => h('tr', null, h('td', { style: 'width:220px; padding-left:18px' }, h('code', null, k)), h('td', null, d)))))),
    ]);
}
// ───────────────────────── 模型服务 ─────────────────────────
const FAMILY_LABEL = { claude: 'Claude', deepseek: 'DeepSeek', glm: 'GLM', kimi: 'Kimi', qwen: '通义', openai: 'OpenAI', other: '' };
// These values describe saved settings only. A running session can have a
// different model, instance or cap. Never populate this label from another turn.
function capChips(p) {
    const configured = p.contextWindow ?? p.declaredContextWindow;
    const value = configured ?? p.effContext;
    const number = Number.isSafeInteger(value) && value > 0 ? value.toLocaleString('en-US') : '未知';
    const context = h('span', {
        class: 'cap' + (value >= 1_000_000 ? ' on' : ''),
        title: '上下文（tokens），不是已加载实例的实测值。点击会话输入栏的上下文圆环，查看实例窗口和采用原因。',
    }, number + (configured ? ' · 配置' : ' · 估计'));
    if (p.integration === 'strata' || p.integration === 'basalt') return [
        context,
        h('span', { class: 'cap', title: p.visionSource === 'user-configured' ? '用户配置，不代表实际推理已通过' : '尚未确认图片能力' }, icon('image'), p.vision === true ? '图片 · 已声明支持' : p.vision === false ? '图片 · 不支持' : '图片 · 未知'),
        p.integration === 'basalt' ? h('span', { class: 'cap', title: 'Basalt 作为纯本机主模型单流直跑，强制关闭子 Agent' }, '单模型 · 无子 Agent') : null,
    ];
    return [
        context,
        p.vision ? h('span', { class: 'cap', title: '能看图' }, icon('image'), '看图') : null,
        p.thinking === false ? h('span', { class: 'cap', title: '思考模式已关闭' }, '不思考') : null,
    ];
}
/** 工具调用自检：在弹窗里显示每一项的结果 */
export function probeDialog(input, label) {
    const managed = input.integration === 'strata' || input.integration === 'basalt';
    const body = h('div', { class: 'probe' }, h('div', { class: 'probe-wait' }, h('span', { class: 'spinner' }), managed ? '正在向所选服务发送固定测试内容（对话、工具协议和图片），会运行模型；不使用你的会话或文件。耗时取决于本地模型。' : '正在用你的 Key 实际测试（对话、调用工具、并行调用、派子 Agent、加载 Skill、看图），大约需要半分钟…'));
    const close = openDialog({ title: `工具调用自检 · ${label}`, wide: true, body });
    const ICON = { ok: 'check', warn: 'alert', fail: 'x', skip: 'dot' };
    call('config.probe', input).then(res => {
        const bad = res.filter(r => r.status === 'fail').length;
        const warn = res.filter(r => r.status === 'warn').length;
        body.replaceChildren(h('div', { class: `probe-sum ${bad ? 'bad' : warn ? 'warn' : 'ok'}` }, icon(bad ? 'alert' : warn ? 'info' : 'check'), bad ? `${bad} 项有问题，先按下面的提示处理` : warn ? `可以正常使用，${warn} 项不太理想` : '全部正常：工具调用、并行、子 Agent、Skill 都能自动用上'), h('div', { class: 'probe-list' }, res.map(r => h('div', { class: `probe-row s-${r.status}` }, h('span', { class: 'st' }, icon(ICON[r.status])), h('div', { class: 'b' }, h('b', null, r.name, r.ms ? h('small', null, `${(r.ms / 1000).toFixed(1)}s`) : null), h('div', { class: 'd' }, r.detail), r.advice ? h('div', { class: 'adv' }, r.advice) : null)))), h('div', { class: 'actions' }, h('button', { class: 'btn primary', onclick: () => close() }, '好的')));
    }, e => {
        body.replaceChildren(h('div', { class: 'notice error' }, icon('alert'), h('span', null, String(e.message))), h('div', { class: 'actions' }, h('button', { class: 'btn', onclick: () => close() }, '关闭')));
    });
}
function profileForm(cfg, p, done) {
    const isNew = !p;
    const isManagedLocal = v => v === 'strata' || v === 'basalt';
    const localLabel = () => (integration === 'basalt' ? 'Basalt' : 'Strata');
    let integration = isManagedLocal(p?.integration) ? p.integration : undefined;
    let apiMode = p?.apiMode;
    let disposed = false;
    let capsGeneration = 0;
    let localCheck;
    const name = h('input', { class: 'input', value: p?.name ?? '', placeholder: '例如 deepseek、glm', disabled: !isNew });
    const type = h('select', { class: 'select' }, h('option', { value: 'anthropic' }, 'Messages 协议（DeepSeek / GLM / 兼容）'), h('option', { value: 'openai' }, 'OpenAI 兼容'));
    type.value = p?.type ?? 'anthropic';
    const base = h('input', { class: 'input mono', 'data-k': 'baseURL', value: p?.baseURL ?? '', placeholder: 'https://api.deepseek.com' });
    const model = h('input', { class: 'input mono', 'data-k': 'model', value: p?.model ?? '', placeholder: 'deepseek-v4-pro' });
    const key = h('input', { class: 'input mono', type: 'password', placeholder: p?.hasKey ? `已设置 ${p.keyHint ?? ''}（留空不修改）` : '粘贴 API Key（多把用逗号分隔自动轮换），或写 env:变量名' });
    const keyLink = h('a', { class: 'key-link', hidden: true, onclick: (e) => {
            e.preventDefault();
            const href = e.currentTarget.dataset.href;
            if (href)
                void call('shell.external', href);
        } }, '去获取 Key', icon('external'));
    const auth = h('select', { class: 'select' }, h('option', { value: 'key' }, 'x-api-key（官方）'), h('option', { value: 'bearer' }, 'Authorization: Bearer'), h('option', { value: 'both' }, '两个都带（中转站推荐）'));
    auth.value = p?.auth ?? 'key';
    const authRow = field('认证方式', '中转站有的认 x-api-key，有的认 Bearer；拿不准就选“两个都带”', auth);
    const cacheTtl = h('select', { class: 'select', 'data-k': 'promptCacheTtl' }, h('option', { value: '' }, '默认（5 分钟 · 推荐日常连续对话）'), h('option', { value: '5m' }, '5 分钟（标准写入倍率）'), h('option', { value: '1h' }, '1 小时（长停顿会话；代理不支持时自动回退）'));
    cacheTtl.value = ['5m', '1h'].includes(p?.promptCacheTtl) ? p.promptCacheTtl : '';
    const cacheTtlRow = field('Prompt Cache TTL', '仅 Messages 协议生效；闲置超时后下轮会自动零开销清理旧工具输出再重建缓存', cacheTtl);
    const maxTokens = h('input', { class: 'input', 'data-k': 'maxTokens', inputmode: 'numeric', value: String(p?.maxTokens ?? ''), placeholder: p?.effMaxTokens ? `最大输出（默认 ${p.effMaxTokens}）` : '最大输出（默认）', style: 'width:190px' });
    // Keep the exact override separate from model estimates. A number input can
    // turn an incomplete value (e.g. "1e") into "", indistinguishable from reset.
    const ctxWin = h('input', { class: 'input', 'data-k': 'contextWindow', inputmode: 'numeric', value: String(p?.contextWindow ?? ''), placeholder: '上下文窗口（自动）', style: 'width:190px' });
    const positiveTokens = field => {
        const text = field.value.trim();
        if (!text) return undefined;
        const n = Number(text);
        return /^\d+$/.test(text) && Number.isSafeInteger(n) && n > 0 ? n : NaN;
    };
    const contextValue = () => positiveTokens(ctxWin);
    const outputHint = h('div', { class: 'field-hint', 'aria-live': 'polite' });
    const syncOutput = () => {
        const invalid = Number.isNaN(positiveTokens(maxTokens));
        maxTokens.setAttribute('aria-invalid', String(invalid));
        outputHint.textContent = invalid ? '最大输出须为正整数，或留空恢复自动。' : '';
    };
    maxTokens.addEventListener('input', syncOutput);
    const result = h('span', { class: 'test-result' });
    const priorityModels = h('input', { class: 'input mono', value: (p?.priorityModels ?? []).join(', '), placeholder: '仅在服务商明确支持时填写，多个模型用逗号分隔' });
    const note = h('div', { class: 'field-hint preset-note', hidden: true });
    // 模型能力只用于提示，异步刷新不能改写手动窗口。
    let caps;
    const ctxHint = h('div', { class: 'field-hint', 'aria-live': 'polite' });
    const setContext = value => {
        ctxWin.value = value;
        syncCaps();
    };
    const oneM = h('button', { type: 'button', class: 'btn sm', title: '填入 1,000,000 tokens，仍可修改', onclick: () => setContext('1000000') }, '填入 1M');
    const resetContext = h('button', { type: 'button', class: 'btn sm', onclick: () => setContext('') }, '恢复自动');
    let vision = !p || p.visionAuto ? 'auto' : p.vision ? 'on' : 'off';
    const visionSeg = seg([['auto', '自动'], ['on', '能看图'], ['off', '不能']], vision, v => (vision = v));
    const visionRow = field('看图', null, visionSeg);
    const visionHint = h('small');
    visionRow.querySelector('label').append(visionHint);
    const contextRow = field('上下文窗口', '填写精确 token 数，留空按自动规则处理。这里不改变模型加载参数。保存后，到会话输入栏点击上下文圆环，查看配置上限、实例窗口和实际采用原因。',
        h('div', { style: 'display:flex;flex-wrap:wrap;gap:8px;align-items:center' }, ctxWin, oneM, resetContext), ctxHint);
    let thinking = p?.thinking === undefined ? 'auto' : p.thinking ? 'on' : 'off';
    const thinkSeg = seg([['auto', '默认'], ['on', '开启'], ['off', '关闭']], thinking, v => (thinking = v));
    const thinkRow = field('思考模式', 'DeepSeek / GLM / 通义的深度思考。关掉回复更快、更省，但复杂任务效果会差一些（GLM-5.3 起不能关）', thinkSeg);
    const syncCaps = () => {
        syncOutput();
        const fam = caps?.family;
        thinkRow.hidden = !['deepseek', 'glm', 'qwen'].includes(fam);
        authRow.hidden = type.value !== 'anthropic';
        cacheTtlRow.hidden = type.value !== 'anthropic' || isManagedLocal(integration);
        oneM.hidden = isManagedLocal(integration);
        const value = contextValue();
        ctxWin.setAttribute('aria-invalid', String(Number.isNaN(value)));
        ctxHint.textContent = Number.isNaN(value) ? '上下文窗口须为正整数，或留空恢复自动。'
            : value !== undefined ? `手动设置 ${value} tokens；请与服务实际加载的窗口核对。`
            : p?.declaredContextWindow ? '未设手动窗口；此配置仍声明 ' + p.declaredContextWindow + ' tokens，不代表实际加载容量。'
            : isManagedLocal(integration) ? `上下文未配置：使用保守估计 32K，不代表服务实际容量。请按 ${localLabel()} 设置填写，或检查后手动采用报告。`
            : caps?.contextWindow ? `自动：模型默认估计 ${caps.contextWindow} tokens，不代表实际加载容量。`
            : '自动：不固定窗口，按模型与服务配置计算。此处不会修改模型加载参数。';
        if (isManagedLocal(integration)) {
            ctxWin.placeholder = '上下文窗口（保守估计 32768）';
            maxTokens.placeholder = '最大输出（保守默认 4096）';
            visionHint.textContent = '自动表示能力未知。选“不能”时图片会被明确拒绝，草稿和附件会保留；请换模型或开启视觉，不会静默删图。';
        }
        else {
            ctxWin.placeholder = '上下文窗口（自动）';
            maxTokens.placeholder = p?.effMaxTokens ? `最大输出（默认 ${p.effMaxTokens}）` : '最大输出（默认）';
            visionHint.textContent = '不能看图的模型收到图片会报错；选“不能”时图片会换成文字说明';
        }
    };
    // 模型候选用于展示；编辑已有服务时，不把后台刷新结果当作用户修改。
    // A catalogue displayed on opening may include siblings, cached or preset
    // models. Only a user-requested fetch may add suggestions to a saved list.
    let requestedModels = null;
    let currentModels = p?.models?.length ? [...p.models] : (p?.model ? [p.model] : []);
    const modelList = h('div', { class: 'model-chips' });
    // 0.99.13：芯片分三种——服务商返回的（普通）、只在同一家其他列表接口里的（alt）、手填但不在返回列表里的（custom）。
    // o.api 表示这批来自服务商；o.save === false 表示只是内置候选，保存时不写进这个 Key 的模型列表。
    const MAX_CHIPS = 60;
    let lastDraw = null;
    const drawModels = (list, src, o = {}) => {
        if (o.save !== false)
            currentModels = list;
        lastDraw = [list, src, o];
        const extra = new Set(o.extra ?? []);
        const cur = model.value.trim();
        const missing = Boolean(o.api && cur && !list.includes(cur));
        const shown = list.slice(0, MAX_CHIPS);
        const chip = (m, cls, title) => h('button', { class: ['mchip', cls, m === cur ? 'on' : ''].filter(Boolean).join(' '), title, onclick: () => {
            localCheck?.invalidate();
            model.value = m;
            drawModels(list, src, o);
            update();
        } }, m);
        clear(modelList,
            missing ? chip(cur, 'custom', '手动填写的，不在服务商返回的列表里') : null,
            ...shown.map(m => extra.has(m) ? chip(m, 'alt', '当前地址自己的列表里没有，只在同一家的其他列表接口里出现；能不能用先点「测试对话」') : chip(m)),
            src ? h('span', { class: 'field-hint', style: 'margin:0' }, src,
                missing ? `；你填的 ${cur} 不在返回的列表里，可以点「测试对话」看能不能调用` : '',
                list.length > shown.length ? `；只显示前 ${shown.length} 个，其余可以直接手填` : '') : null);
    };
    /** 「服务商提供 N 个模型」后面跟每个接口各返回多少 / 什么错，看得出列表是从哪来的 */
    const describeFetch = (r) => {
        const parts = (r.endpoints ?? []).map(e => `${e.label} ${e.count ? `${e.count} 个` : e.error ?? '0 个'}`);
        return r.source === 'api'
            ? `服务商提供 ${r.models.length} 个模型${parts.length > 1 ? `（${parts.join(' · ')}）` : ''}${r.extra?.length ? `；虚线框的只在其他接口里` : ''}`
            : `${r.error ? `${r.error}；` : ''}下面是 JANUS 内置的常用模型，不是服务商返回的`;
    };
    const fetchModels = async (o = {}) => {
        if (isManagedLocal(integration)) { await localCheck.check(); return; }
        const identity = JSON.stringify([type.value, base.value, key.value, integration]);
        fetchBtn.disabled = true;
        clear(fetchBtn, h('span', { class: 'spinner' }), '获取中…');
        try {
            const r = await call('models.list', input());
            if (disposed || identity !== JSON.stringify([type.value, base.value, key.value, integration])) return;
            if (r.source !== 'api' && o.quiet) {
                // 打开表单时的自动获取：拿不到就留着上次的，只在提示里说一声
                const hint = modelList.querySelector('.field-hint');
                if (hint) hint.textContent = `${hint.textContent}（刚才重新获取失败：${r.error ?? '没有返回'}）`;
                return;
            }
            if (!r.models.length)
                errorToast(r.error ?? '没有获取到模型');
            if (!o.quiet && r.source === 'api' && r.models.length) requestedModels = [...r.models];
            drawModels(r.models, describeFetch(r), { api: r.source === 'api', extra: r.extra, save: r.source === 'api' });
        }
        catch (e) {
            if (!o.quiet) errorToast(e);
        }
        finally {
            if (!disposed) {
                fetchBtn.disabled = false;
                clear(fetchBtn, icon('refresh'), '获取模型列表');
            }
        }
    };
    const fetchBtn = h('button', { class: 'btn sm', onclick: () => void fetchModels() }, icon('refresh'), '获取模型列表');
    const presetOf = () => cfg.presets.find(x => x.baseURL && base.value.replace(/\/+$/, '') === x.baseURL.replace(/\/+$/, ''));
    const pre = presetOf();
    // 打开已有的服务：先显示上次从服务商拿到的列表（以前这里画的是内置预设，看起来像写死的），
    // 有 Key 就在后台再拿一次最新的
    if (p?.modelsFetched && p.models?.length)
        drawModels(p.models, `服务商提供的模型（上次获取${p.modelsError ? `；最近一次失败：${p.modelsError}` : ''}）`, { api: true });
    else if (pre?.models?.length)
        drawModels(pre.models, 'JANUS 内置的常用模型；点「获取模型列表」拿服务商的', { save: false });
    if (!isNew && p?.hasKey && !isManagedLocal(integration))
        queueMicrotask(() => { if (!disposed) void fetchModels({ quiet: true }); });
    let lastAddress = base.value.trim().replace(/\/+$/, '');
    function changeAddress(address) {
        const next = address.trim().replace(/\/+$/, '');
        if (next !== lastAddress && key.value && key.value !== '-') {
            key.value = '';
            key.placeholder = '接收地址已改，已清空刚输入的 Key；请核对后重新填写';
        }
        lastAddress = next;
    }
    const applyPreset = (x) => {
        requestedModels = null;
        localCheck?.invalidate();
        changeAddress(x.baseURL ?? '');
        integration = isManagedLocal(x.integration) ? x.integration : undefined;
        apiMode = x.apiMode;
        if (isNew)
            name.value = x.name;
        type.value = x.type;
        base.value = x.baseURL ?? '';
        model.value = x.modelHint ?? '';
        if (isManagedLocal(integration)) {
            ctxWin.value = '';
            maxTokens.value = '';
            vision = 'auto';
            visionSeg.querySelectorAll('button').forEach(button => button.classList.toggle('on', button.dataset.v === 'auto'));
        }
        auth.value = x.name === 'deepseek-relay' ? 'both' : 'key';
        note.hidden = !x.note;
        note.textContent = x.note ?? '';
        keyLink.hidden = !x.keyUrl;
        keyLink.dataset.href = x.keyUrl ?? '';
        drawModels(x.models ?? [], x.models?.length ? 'JANUS 内置的常用模型；填好 Key 后点「获取模型列表」拿服务商的' : '', { save: false });
        presetEl.querySelectorAll('.pchip').forEach(b => b.classList.toggle('on', b.dataset.n === x.name));
        update();
        (x.baseURL ? key : base).focus();
    };
    const groups = [...new Set(cfg.presets.map(x => x.group))];
    const presetEl = h('div', { class: 'presets' }, groups.map(g => h('div', { class: 'pgroup' }, h('span', { class: 'pg' }, g), cfg.presets.filter(x => x.group === g).map(x => h('button', { class: 'pchip', 'data-n': x.name, title: x.note ?? x.baseURL ?? '', onclick: () => applyPreset(x) }, x.label)))));
    if (pre?.keyUrl) {
        keyLink.hidden = false;
        keyLink.dataset.href = pre.keyUrl;
    }
    const refreshCaps = debounce(async () => {
        if (disposed) return;
        const generation = capsGeneration;
        try {
            const value = await call('config.modelInfo', type.value, base.value.trim(), model.value.trim(), integration, p?.local);
            if (disposed || generation !== capsGeneration) return;
            caps = value;
            syncCaps();
        }
        catch { }
    }, 120);
    const update = () => {
        capsGeneration++;
        caps = undefined;
        if (localCheck) {
            localCheck.element.hidden = !isManagedLocal(integration);
            if (isManagedLocal(integration)) localCheck.syncEngine?.();
        }
        syncCaps();
        refreshCaps();
    };
    name.addEventListener('input', () => localCheck?.invalidate());
    for (const el of [base, model, key])
        el.addEventListener('input', () => {
            localCheck?.invalidate();
            if (el === base) changeAddress(base.value);
            if (el !== model) requestedModels = null;
            if (el !== model && isManagedLocal(integration)) drawModels([]);
            else if (el === model && lastDraw) drawModels(...lastDraw);
            update();
        });
    ctxWin.addEventListener('input', syncCaps);
    for (const el of [type, auth]) el.addEventListener('change', () => { requestedModels = null; localCheck?.invalidate(); if (isManagedLocal(integration)) drawModels([]); update(); });
    const input = () => ({
        name: name.value.trim(), type: type.value, baseURL: base.value.trim(), model: model.value.trim(),
        integration: integration ?? null, apiMode: apiMode ?? null,
        models: [...new Set([model.value.trim(), ...currentModels].filter(Boolean))],
        apiKey: key.value.trim() || undefined, auth: auth.value,
        maxTokens: positiveTokens(maxTokens),
        contextWindow: contextValue(),
        vision: vision === 'auto' ? null : vision === 'on',
        thinking: thinking === 'auto' ? null : thinking === 'on',
        promptCacheTtl: cacheTtl.value || null,
        priorityModels: priorityModels.value.split(',').map(x => x.trim()).filter(Boolean),
    });
    localCheck = createLocalCheckPanel({
        call, getInput: input,
        onModels: models => {
            if (models.length) requestedModels = [...models];
            drawModels(models, '服务返回 ' + models.length + ' 个模型；请点击精确 ID 选择', { api: true });
        },
        onApplyDetected: detectedCfg => {
            if (detectedCfg?.baseURL) {
                base.value = detectedCfg.baseURL;
                changeAddress(base.value);
            }
            if (detectedCfg?.model) model.value = detectedCfg.model;
            if (Number.isSafeInteger(detectedCfg?.contextWindow) && detectedCfg.contextWindow > 0) {
                ctxWin.value = String(detectedCfg.contextWindow);
            }
            if (typeof detectedCfg?.vision === 'boolean') {
                vision = detectedCfg.vision ? 'on' : 'off';
                visionSeg.querySelectorAll('button').forEach(button => button.classList.toggle('on', button.dataset.v === vision));
            }
            localCheck?.invalidate();
            update();
            toast('已填入检测到的 Basalt 配置（仍需点「保存」生效；如服务已在运行可点「检查本地服务」确认精确模型 ID）', 'info', 2800);
        },
        onCapabilities: capabilities => {
            if (typeof capabilities.vision?.value === 'boolean') {
                vision = capabilities.vision.value ? 'on' : 'off';
                visionSeg.querySelectorAll('button').forEach(button => button.classList.toggle('on', button.dataset.v === vision));
            }
            const context = capabilities.contextWindow?.value;
            let adjustment = '';
            if (Number.isSafeInteger(context) && context > 0) {
                ctxWin.value = String(context);
                const ceiling = Math.max(1, Math.floor(context / 4));
                if ((Number(maxTokens.value) || 4096) > ceiling) {
                    maxTokens.value = String(ceiling);
                    adjustment = ` 最大输出已相应下调到 ${ceiling} tokens，避免超过这个窗口。`;
                }
            }
            update();
            return '已填入手动能力配置，点击“保存”后生效；服务声明尚未经过推理验证。' + adjustment;
        },
    });
    // Compare editable values, not resolved defaults. The edit token is only
    // sent to the local save handler, never to a provider probe or model list.
    const initial = input();
    update();
    const saveButton = h('button', { class: 'btn primary', onclick: async () => {
        if (disposed || saveButton.disabled) return;
        const i = input();
        if (!i.name || !i.model) return errorToast('名称和模型不能为空');
        if (Number.isNaN(i.contextWindow)) {
            ctxWin.focus();
            return errorToast('上下文窗口须为正整数，或留空恢复自动。');
        }
        if (Number.isNaN(i.maxTokens)) {
            syncOutput(); maxTokens.focus();
            return errorToast('最大输出须为正整数，或留空恢复自动。');
        }
        if (isNew) i.createOnly = true;
        if (p?.editRevision) {
            const fields = Object.keys(initial).filter(k => k !== 'name' && k !== 'models' &&
                JSON.stringify(initial[k]) !== JSON.stringify(i[k]));
            if (requestedModels) { fields.push('models'); i.models = requestedModels; }
            i.editRevision = p.editRevision;
            i.editedFields = fields;
        }
        saveButton.disabled = true;
        try {
            const ok = await save({ profiles: [i], ...(isNew && !isManagedLocal(integration) && !cfg.profiles.some(x => x.hasKey) ? { provider: i.name } : {}) });
            if (ok && !disposed) await done();
        }
        finally { if (!disposed) saveButton.disabled = false; }
    } }, '保存');
    const sdkCard = h('div', { class: 'sn-sdk-result', hidden: true, 'data-testid': 'model-sdk-test-result' });
    const renderSdkFeedback = (ok, ms, channel, summary, detail = '') => {
        const msText = Number.isFinite(ms) ? (ms >= 1000 ? `${(ms / 1000).toFixed(2)}s (${Math.round(ms)} ms)` : `${Math.round(ms)} ms`) : '—';
        result.className = `test-result ${ok ? 'ok' : 'bad'}`;
        result.textContent = ok ? `对话测试成功（${msText}）${summary ? `：${summary}` : ''}` : (summary || '失败');
        sdkCard.hidden = false;
        sdkCard.className = `sn-sdk-result ${ok ? 'ok' : 'bad'}`;
        sdkCard.replaceChildren(
            h('div', { class: 'sn-sdk-meta' },
                h('span', { class: `sn-pill ${ok ? 'is-ok' : 'is-danger'}` }, ok ? '连接正常' : '测试失败'),
                h('span', { class: 'sn-pill is-info', 'data-testid': 'model-sdk-channel' }, `通道：${channel}`),
                h('span', { class: 'sn-mono', 'data-testid': 'model-sdk-latency' }, `耗时：${msText}`)),
            summary ? h('div', null, summary) : null,
            detail ? h('pre', { class: 'sn-sdk-detail', 'data-testid': 'model-sdk-detail' }, detail) : null);
    };
    const testButton = h('button', { class: 'btn', title: '优先通过全链哨兵通用 SDK（sentinel.model.test）验证连通性，不可用时兼容既有测试通道；不发送当前会话或附件。', onclick: async () => {
        const payload = input();
        const fingerprint = JSON.stringify(payload);
        const startedAt = Date.now();
        result.className = 'test-result';
        result.replaceChildren(h('span', { class: 'spinner' }));
        sdkCard.hidden = true;
        const callSdkOrLegacy = async () => {
            try {
                const r = await call('sentinel.model.test', { ...payload, useUniversalSdk: true });
                return { r, fallback: false };
            }
            catch (err) {
                const msg = String(err?.message ?? err ?? '');
                if (/(unknown method|no handler|not implemented|unsupported method|method not found|unexpected call|未知方法|不支持的方法|未注册|未实现)/i.test(msg)) {
                    const r = await call('config.test', payload);
                    return { r, fallback: true };
                }
                throw err;
            }
        };
        try {
            const { r, fallback } = await callSdkOrLegacy();
            if (disposed || fingerprint !== JSON.stringify(input())) return;
            const elapsed = Number.isFinite(Number(r?.ms ?? r?.latencyMs ?? r?.durationMs))
                ? Number(r.ms ?? r.latencyMs ?? r.durationMs)
                : Math.max(0, Date.now() - startedAt);
            const channel = String(r?.sdkChannel ?? r?.channel ?? r?.sdk ?? (fallback ? 'config.test（兼容通道）' : `通用 SDK (${payload.type || 'openai'})`));
            const summary = r?.ok
                ? String(r.message ?? r.reply ?? '模型连通性验证通过')
                : String(r?.message ?? r?.error ?? '连通性测试失败');
            const detail = [
                r?.status != null ? `HTTP ${r.status}` : '',
                r?.model ? `模型：${r.model}` : (payload.model ? `模型：${payload.model}` : ''),
                r?.detail ? String(r.detail) : (!r?.ok && r?.error && r.error !== summary ? String(r.error) : ''),
            ].filter(Boolean).join('\n');
            renderSdkFeedback(Boolean(r?.ok), elapsed, channel, summary, detail);
        }
        catch (e) {
            if (!disposed && fingerprint === JSON.stringify(input())) {
                const elapsed = Math.max(0, Date.now() - startedAt);
                const msg = isManagedLocal(integration) ? '对话测试未完成，请检查服务与模型配置。' : String(e?.message ?? e);
                renderSdkFeedback(false, elapsed, '通用 SDK（异常中断）', msg, isManagedLocal(integration) ? '' : String(e?.detail ?? ''));
            }
        }
    } }, '测试对话（运行模型）');
    const element = h('div', { class: 'form' },
        isNew ? field('选择服务', '选一个常用服务，自动填好地址和推荐模型', h('div', null, presetEl, note)) : null,
        field('名称', null, name), field('协议', 'DeepSeek / GLM 两种协议都支持；工具调用都能用', type),
        field('API 地址', 'Messages 协议一般填到 /anthropic（如 https://api.deepseek.com/anthropic）；OpenAI 兼容一般以 /v1 或 /v4 结尾', base),
        field('API Key', null, key, keyLink), authRow, cacheTtlRow,
        field('模型', '可以手动填写，也可以从服务商获取', h('div', { style: 'display:flex; flex-direction:column; gap:8px; width:100%' }, h('div', { class: 'profile-model-input' }, model, fetchBtn), modelList)),
        localCheck.element, contextRow, visionRow, thinkRow,
        field('Fast 能力声明', '仅为已确认支持 service_tier default/priority 的兼容服务填写明确模型名。此项不启用 Fast，也不验证账户资格；发送前在模型菜单显式选择并确认费用。官方已记录模型无需填写。', priorityModels),
        field('最大输出', '填写正整数，留空按服务配置或默认值处理。', maxTokens, outputHint),
        h('div', { class: 'actions' }, saveButton, testButton,
            h('button', { class: 'btn', title: '发送固定测试内容，会运行模型；检查对话、工具协议和图片，不执行模型返回的工具。', onclick: () => {
                const i = input();
                if (!i.model) return errorToast('先填写模型');
                probeDialog(i, i.model);
            } }, icon('pulse'), '工具调用自检'),
            h('button', { class: 'btn ghost', onclick: () => { void done(); } }, '取消'), result, sdkCard));
    return { element, dispose() {
        if (disposed) return;
        disposed = true;
        capsGeneration++;
        localCheck.dispose();
    } };
}
function ollamaLocationHint(p) {
    if (String(p.integration || p.name).trim().toLowerCase() !== 'ollama') return null;
    const cloud = /(?:[:-]cloud)$/i.test(String(p.model || '').trim());
    return h('small', null, cloud
        ? '此模型带有云端标记：即使通过本机 Ollama 连接，也会使用云端推理。请勿提交仅限本地处理的数据。'
        : 'Ollama 的连接地址不能证明推理在本地完成；处理敏感数据前请核实所选模型。');
}
async function providersPage(el, banner) {
    const cfg = await refreshConfig();
    if (!el.isConnected) return;
    let disposed = false;
    let activeForm = null;
    const disposeForm = () => {
        activeForm?.dispose();
        activeForm = null;
    };
    const list = h('div', { class: 'group' });
    const formHolder = h('div');
    const openForm = (c, p) => {
        if (disposed) return;
        disposeForm();
        const form = profileForm(c, p, async () => {
            if (disposed || activeForm !== form) return;
            disposeForm();
            formHolder.replaceChildren();
            const next = await refreshConfig();
            if (!disposed) draw(next);
        });
        activeForm = form;
        formHolder.replaceChildren(form.element);
        formHolder.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
    const draw = (c) => {
        list.replaceChildren(...c.profiles.map(p => h('div', { class: 'item-row prow' }, h('span', { class: `fam fam-${p.family}` }, (FAMILY_LABEL[p.family] || p.name).slice(0, 2)), h('div', { class: 'body' }, h('b', null, p.name, c.provider === p.name ? h('span', { class: 'badge accent' }, '默认') : null, h('span', { class: 'badge' }, p.type === 'anthropic' ? 'Messages 协议' : 'OpenAI 兼容'), !p.hasKey && !p.authOptional ? h('span', { class: 'badge amber' }, '缺少 Key') : p.fromEnv ? h('span', { class: 'badge' }, '环境变量') : null), h('small', null, h('span', { class: 'mono' }, p.model || '(未设置模型)'), ` · ${p.baseURL}`), ollamaLocationHint(p), h('div', { class: 'caps' }, capChips(p))), c.provider !== p.name ? h('button', { class: 'btn sm ghost', onclick: async () => {
                await save({ provider: p.name });
                draw(S.config);
            } }, '设为默认') : null, (p.hasKey || p.authOptional) ? h('button', { class: 'btn sm ghost', title: '测试这个模型能不能自动调用工具、子 Agent 和 Skill', onclick: () => probeDialog({ name: p.name, type: p.type, baseURL: p.baseURL, model: p.model, integration: p.integration, apiMode: p.apiMode }, `${p.name} · ${p.model}`) }, icon('pulse'), '自检') : null, h('button', { class: 'btn sm', onclick: () => openForm(c, p) }, '编辑'), !p.builtin ? iconBtn('trash', '删除', async () => {
            if (!(await confirmDialog({ title: `删除「${p.name}」？`, ok: '删除', danger: true })))
                return;
            await save({ removeProfiles: [p.name], ...(c.provider === p.name ? { provider: '' } : {}) });
            draw(S.config);
        }) : null)));
        if (!c.profiles.length)
            list.append(h('div', { class: 'empty', style: 'padding: 16px 18px' }, '还没有配置模型服务。点下面的「添加服务」开始。'));
    };
    draw(cfg);
    const sub = h('input', { class: 'input mono', value: cfg.subagentModel ?? '', placeholder: '和主会话相同', style: 'width:220px' });
    sub.addEventListener('change', () => void save({ subagentModel: sub.value.trim() || null }));
    const fallback = h('input', { class: 'input mono', value: cfg.fallbackModel ?? '', placeholder: '不使用（例如 GLM/glm-5.3）', style: 'width:220px' });
    fallback.addEventListener('change', () => void save({ fallbackModel: fallback.value.trim() || null }));
    const compact = h('input', { class: 'input', type: 'number', value: cfg.compactAt ? String(cfg.compactAt) : '', placeholder: '窗口的 80%', style: 'width:160px' });
    compact.addEventListener('change', () => void save({ compactAt: Number(compact.value) || null }));
    const dsProfile = cfg.profiles.find(p => p.name === 'deepseek' || p.family === 'deepseek');
    const dsQuickCard = h('div', { class: 'ds-quick-card' },
        h('div', { class: 'ds-quick-meta' },
            h('b', null, 'DeepSeek Harness 深度适配快捷配置'),
            h('small', null, '推荐「deepseek-v4-pro（主控 / 架构 / 审查）+ deepseek-v4.1-flash（并发子代理 / 团队队员）」分层组合，原生支持 Prefix Cache 90% 缓存复用与思考力度控制。'),
        ),
        h('div', { class: 'ds-quick-actions' },
            h('button', {
                type: 'button',
                class: 'btn sm primary',
                onclick: () => openForm(S.config || cfg, dsProfile || {
                    name: 'deepseek',
                    type: 'anthropic',
                    baseURL: 'https://api.deepseek.com/anthropic',
                    model: 'deepseek-v4-pro',
                    family: 'deepseek',
                }),
            }, icon('zap'), dsProfile?.hasKey ? '管理 DeepSeek' : '配置 DeepSeek（推荐）'),
            h('button', {
                type: 'button',
                class: 'btn sm',
                title: '将子 Agent 与多智能体团队快模型设为 deepseek-v4.1-flash',
                onclick: async () => {
                    const spec = dsProfile ? `${dsProfile.name}/deepseek-v4.1-flash` : 'deepseek-v4.1-flash';
                    sub.value = spec;
                    await save({ subagentModel: spec });
                    toast(`已开启 Pro + Flash 团队分层：子代理模型 = ${spec}`, 'ok', 2200);
                },
            }, icon('layers'), '一键启用 Pro + Flash 分层'),
        ),
    );
    append(el, [
        ...title('模型服务', '原生深度适配 DeepSeek（Messages / OpenAI 双协议、1M 上下文、思考力度、Prefix Cache 90% 复用与多智能体协作团队），同时支持智谱 GLM（含 Coding Plan）、OpenAI、xAI Grok、Google Gemini、Kimi、通义、Mistral、硅基流动、OpenRouter 以及 Ollama、LM Studio、Basalt、Strata 等本机引擎。Basalt 强制单模型直跑、不开子 Agent。'),
        banner ? h('div', { class: 'notice warn' }, icon('alert'), h('span', null, banner)) : null,
        dsQuickCard,
        list,
        h('div', { style: 'margin-top:10px' }, h('button', { class: 'btn', onclick: () => openForm(cfg, null) }, icon('plus'), '添加服务'),
            h('button', { class: 'btn', onclick: () => void call('textChat.open').catch(errorToast) }, '打开多模型文本对话')),
        formHolder,
        ...section('模型行为'),
        group(
            row('思考力度', 'DeepSeek（Messages 协议自动映射 low/high/max）/ OpenAI / Gemini / GLM / grok-3-mini 的推理深度控制；固定思考模型不受此项影响；默认由模型决定', seg([['', '默认'], ['low', '低'], ['medium', '中'], ['high', '高'], ['xhigh', '极高'], ['max', '最大']], cfg.effort ?? '', v => void save({ effort: v || null }, true))),
            row('显示思考过程', '显示模型的思考内容（DeepSeek / GLM 的思考总会返回，这里只控制显示）', toggle(cfg.showThinking, v => void save({ showThinking: v }, true))),
            row('子 Agent / 团队加速模型', '探索者、侦察兵和团队并行队员可以用更快更便宜的联网模型，例如 deepseek-v4.1-flash、deepseek-flash、deepseek-chat、glm-5.3-flash', sub),
            row('子 Agent 思考力度', '默认跟主会话一样；主会话开到高 / 最高时，查找类子 Agent 不必想那么久，设成「中」更快更省。智能体自己在 .md 头部写了 effort 的以它为准', seg([['', '跟主会话'], ['low', '低'], ['medium', '中'], ['high', '高']], cfg.subagentEffort ?? '', v => void save({ subagentEffort: v || null }))),
            row('在线模型子 Agent 并发上限', '联网模型（DeepSeek / GLM / OpenAI 等）可自由并发派出多个子 Agent 与团队队员并行探索、代码审查、多路取证攻防与并行工作流分支；本地模型始终严禁并发以保护显存与 KV 缓存', seg([['4', '4 个'], ['8', '8 个'], ['16', '16 个'], ['32', '32 个'], ['unlimited', '不限']], cfg.maxParallelAgents === 'unlimited' ? 'unlimited' : ([4, 8, 16, 32].includes(Number(cfg.maxParallelAgents)) ? String(cfg.maxParallelAgents) : '16'), v => void save({ maxParallelAgents: v === 'unlimited' ? 'unlimited' : Number(v) }, true))),
            row('本地模式下的子 Agent', '主模型是本机模型（Basalt / Strata / Ollama / LM Studio / llama.cpp 等）时：默认严禁开启子 Agent，全部由主模型单流顺序执行（本机一次只跑一个请求，不会抢占显存和冲掉 KV 缓存）。其中 Basalt 强制单模型直跑、始终关闭子 Agent；其他本机服务选「云端探索并行」时仅探索类子 Agent 可走云端并行', seg([['local', '不开子 Agent（推荐）'], ['configured', '云端探索并行']], cfg.localSubagents ?? 'local', v => void save({ localSubagents: v }, true))),
            row('备用模型', '主模型过载、限流或服务端出错（重试几次仍失败）时，这一轮自动换用它接着做；写成「服务/模型」可以换到另一家（例如 GLM/glm-5.4），这样主服务余额或额度用完时，这条会话也会自动改用它接着干。只写模型名就是同一个服务里的另一个模型，例如 deepseek-v4-pro', fallback),
            row('自动压缩', '上下文超过这个 token 数时：先清理较早的工具结果，还不够再写摘要（DeepSeek 联网模型优先复用前缀缓存压缩，省约 90% 缓存费并保留完整细节）。留空 = 按模型窗口自动计算', compact),
        ),
        h('p', { class: 'lead', style: 'margin-top:16px; font-size:12px' }, `配置保存在 ${cfg.path}`),
    ]);
    if (cfg.needsSetup && !cfg.profiles.some(p => p.hasKey || p.authOptional))
        openForm(cfg, null);
    return () => { disposed = true; disposeForm(); };
}
// ───────────────────────── 用量 ─────────────────────────
async function renderTrajectoryDoctorCard(el, { insertTop = false } = {}) {
    const wrap = h('div', { class: 'group' });
    const paint = async (notify = false) => {
        const res = await call('harness.trajectoryAudit', S.current || '').catch(() => null);
        if (!res) return;
        const gCls = res.grade === 'A' ? 'ok' : res.grade === 'B' ? 'warn' : 'bad';
        const hitStr = res.kvCache?.hitRatePct != null ? `${res.kvCache.hitRatePct}%` : '暂无记录';
        const canPrune = Boolean(res.id && (res.tools?.prunableTokensEst ?? 0) >= 1500);
        wrap.replaceChildren(
            h('div', { class: 'row', style: 'flex-direction:column;align-items:stretch;gap:8px;padding:12px 14px' },
                h('div', { style: 'display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap' },
                    h('div', null,
                        h('b', null, '🩺 会话轨迹与 KV 前缀缓存效率诊断（Trajectory Doctor）', h('span', { class: `dfir-pill ${gCls}` }, `评级 ${res.grade} · ${res.score}分`)),
                        h('div', { class: 'field-hint', style: 'margin:3px 0 0' },
                            res.empty
                                ? '尚未产生会话记录；发起对话后将零开销分析 KV 缓存命中率、重复通读文件与可释放的冗余工具输出。'
                                : `诊断对象：「${res.title}」· ${res.userTurns} 轮 · KV 缓存命中 ${hitStr} · 工具调用 ${res.tools?.totalCalls ?? 0} 次（报错 ${res.tools?.errorRatePct ?? 0}%）· 活跃上下文约 ${fmtTokens(res.activeTokensEst || 0)}（${res.activeWindowPct || 0}%）`)),
                    h('div', { style: 'display:flex;gap:6px;flex-wrap:wrap' },
                        canPrune ? h('button', { class: 'btn sm primary', onclick: async () => {
                            try {
                                await call('chat.pruneTools', res.id);
                                toast(`已无损裁剪早期超大工具回执，释放约 ${fmtTokens(res.tools.prunableTokensEst)} tokens`);
                                void paint(false);
                            } catch (e) { errorToast(e); }
                        } }, icon('zap'), `一键释放 ~${fmtTokens(res.tools.prunableTokensEst)}`) : null,
                        h('button', { class: 'btn sm', onclick: () => void paint(true) }, icon('refresh'), '重新诊断'))),
                h('div', { class: 'aud-list' }, ...(res.prescriptions || []).map(p => h('div', { class: 'aud-row' },
                    h('span', { class: `dfir-pill ${p.level === 'high' ? 'bad' : p.level === 'medium' ? 'warn' : 'ok'}` }, p.level === 'ok' ? '健康' : p.level === 'high' ? '重点优化' : '建议'),
                    h('span', { class: 'aud-sum', title: p.action }, `${p.title}：${p.action}`))))));
        if (notify)
            toast(`会话轨迹诊断完成：评级 ${res.grade}（${res.score}分）`);
    };
    await paint(false);
    const firstSection = insertTop ? el.querySelector('.sec-head, .group') : null;
    if (firstSection)
        el.insertBefore(wrap, firstSection);
    else
        el.appendChild(wrap);
}
async function usagePage(el) {
    const days = await call('usage.stats');
    const total = days.reduce((a, d) => ({ input: a.input + d.input + d.cacheRead + d.cacheWrite, output: a.output + d.output, cost: a.cost + d.cost, costUnknown: a.costUnknown + (d.costUnknown ?? 0), sessions: a.sessions + d.sessions }), { input: 0, output: 0, cost: 0, costUnknown: 0, sessions: 0 });
    append(el, [
        ...title('用量', `最近 30 天：${total.sessions} 条会话，输入 ${fmtTokens(total.input)}、输出 ${fmtTokens(total.output)} tokens${total.costUnknown ? '，费用未完整估算，以服务账单为准' : total.cost ? `，估算 $${total.cost.toFixed(2)}` : ''}。费用只覆盖已知价格的模型；Fast 和混合档位不会按 Standard 估算。`),
        days.length
            ? group(h('table', { class: 'table' }, h('thead', null, h('tr', null, h('th', { style: 'padding-left:18px' }, '日期'), h('th', { class: 'num' }, '会话'), h('th', { class: 'num' }, '输入'), h('th', { class: 'num' }, '缓存命中'), h('th', { class: 'num' }, '输出'), h('th', { class: 'num', style: 'padding-right:18px' }, '估算费用'))), h('tbody', null, days.map(d => {
                const inTotal = d.input + d.cacheRead + d.cacheWrite;
                return h('tr', null, h('td', { style: 'padding-left:18px' }, d.day), h('td', { class: 'num' }, String(d.sessions)), h('td', { class: 'num' }, fmtTokens(inTotal)), h('td', { class: 'num' }, inTotal ? `${Math.round((d.cacheRead / inTotal) * 100)}%` : '-'), h('td', { class: 'num' }, fmtTokens(d.output)), h('td', { class: 'num', style: 'padding-right:18px' }, d.costUnknown ? '未完整估算' : d.cost ? `$${d.cost.toFixed(3)}` : '-'));
            }))))
            : h('div', { class: 'empty' }, '还没有用量记录。'),
    ]);
    await renderTrajectoryDoctorCard(el);
}
// ───────────────────────── 权限 / 钩子 ─────────────────────────
/** 自动模式：信任范围、额外规则、审核用的模型 */
function autoModeSection(cfg) {
    const env = h('textarea', { class: 'textarea', style: 'font-family: var(--font); min-height: 70px', placeholder: '例如：github.com/my-org 下的仓库是我们自己的，可以 push 到个人分支\n内部 API https://api.example.internal 可以访问' });
    env.value = cfg.autoMode.environment;
    const rules = h('textarea', { class: 'textarea', style: 'font-family: var(--font); min-height: 70px', placeholder: '每行一条，例如：\n允许 运行 docker compose 管理本地开发数据库\n拦下 任何对 prod 数据库的连接' });
    rules.value = cfg.autoMode.rules;
    const model = h('input', { class: 'input mono', value: cfg.autoMode.model ?? '', placeholder: cfg.subagentModel ? `默认用子 Agent 模型（${cfg.subagentModel}）` : '默认用当前模型', style: 'width:260px' });
    return [
        ...section('自动模式', '权限模式选「自动模式」时：读文件、改项目里的文件直接做；会改东西的命令、联网、MCP 工具、项目外的文件、派子 Agent，先由 AI 审核再执行。审核只看你说过的话和 JANUS 要做的操作（不看它的解释和工具输出，免得被说服或被网页里注入的指令带偏）。拦下时让 JANUS 换个做法，连续拦下 3 次或一条会话累计 20 次就转为问你。危险命令和敏感文件仍然直接问你；上面「总是允许」里 Bash(*)、Bash(python *) 这类相当于随便执行代码的规则，在自动模式下不生效。'),
        group(stackRow('信任范围', '告诉审核者哪些仓库、域名、服务是你自己的（默认只信任当前项目目录）', env), stackRow('额外规则', '每行一条，写“允许 …”或“拦下 …”，优先于默认规则', rules), row('审核用的模型', '每次审核都会调用一次模型（第一段只回答一个词，被拦下时才多想一步）；可以换成更便宜、更快的模型', model)),
        h('div', { style: 'margin-top:12px' }, h('button', { class: 'btn', onclick: () => void save({ autoMode: { environment: env.value, rules: rules.value, model: model.value.trim() || null } }) }, '保存自动模式设置')),
    ];
}
async function permissionsPage(el) {
    const cfg = await refreshConfig();
    const allow = h('textarea', { class: 'textarea', placeholder: 'Bash(npm run *)\nBash(git add *)\nWebFetch(docs.python.org)' });
    allow.value = cfg.allow.join('\n');
    const deny = h('textarea', { class: 'textarea', placeholder: 'Bash(git push*)' });
    deny.value = cfg.deny.join('\n');
    append(el, [
        ...title('权限', '每行一条：工具名，或「工具名(参数通配)」，* 匹配任意内容。危险命令（rm -rf /、强制推送等）不受“允许”规则影响，始终会问你。'),
        group(stackRow('总是允许', '匹配的操作不再询问', allow), stackRow('总是拒绝', '匹配的操作直接拒绝，不会问你', deny)),
        h('div', { style: 'margin-top:12px' }, h('button', { class: 'btn primary', onclick: () => void save({ allow: allow.value.split('\n'), deny: deny.value.split('\n') }) }, '保存规则')),
        ...autoModeSection(cfg),
        ...section('隐私'),
        group(row('工作流表单数据', '查看本机项目预设和旧版输入的数量，按类别清理记录。',
            h('button', { class: 'btn sm wfp-manage', type: 'button', onclick: e => openFormStorage(e.currentTarget) }, '管理表单数据'))),
        group(row('发给模型前给密钥打码', '工具输出里的私钥、API Key / Token（sk-…、ghp_…、智谱 Key 等）以及 password=… 这类配置值，发给模型服务前换成「‹redacted›」；你在界面上看到的仍是原样', toggle(cfg.redactSecrets, v => void save({ redactSecrets: v }, true)))),
        ...section('撤销'),
        group(row('还原命令改过的文件', '运行会改文件的命令前，用一个独立的 git 快照（不碰项目自己的 .git）记下项目文件；撤销 / 回滚时连命令的改动一起还原。需要安装 git；node_modules、dist 这类依赖和构建目录不记录', toggle(cfg.snapshots, v => void save({ snapshots: v }, true)))),
        ...section('行动审计'),
        group(row('行动复核', '按会话、工具、日期与结果查看行动记录，核验账本并导出筛选结果。', h('button', { class: 'btn sm', onclick: () => openSettings('audit') }, '打开行动复核'))),
    ]);
}
const HOOKS_EXAMPLE = `{
  "PostToolUse": [
    { "matcher": "Edit|Write", "hooks": [{ "type": "command", "command": "npx prettier --write ." }] }
  ],
  "Stop": [
    { "hooks": [{ "type": "command", "command": "npm test --silent 1>&2 || exit 2", "timeout": 300 }] }
  ]
}`;
async function hooksPage(el) {
    const cfg = await refreshConfig();
    const hooks = h('textarea', { class: 'textarea mono', spellcheck: 'false', style: 'min-height:230px', placeholder: HOOKS_EXAMPLE });
    hooks.value = Object.keys(cfg.hooks).length ? JSON.stringify(cfg.hooks, null, 2) : '';
    const summaryBar = h('div', { class: 'hook-summary' });
    const parseHooksText = () => {
        const t = hooks.value.trim();
        if (!t)
            return { ok: true, value: {} };
        try {
            let v = JSON.parse(t);
            if (v && typeof v === 'object' && 'hooks' in v && Object.keys(v).length === 1)
                v = v.hooks;
            if (!v || typeof v !== 'object' || Array.isArray(v))
                return { ok: false, error: '根节点必须是 JSON 对象（以事件名为键）' };
            return { ok: true, value: v };
        }
        catch (e) {
            return { ok: false, error: e.message };
        }
    };
    const renderSummary = () => {
        const parsed = parseHooksText();
        if (!parsed.ok) {
            summaryBar.replaceChildren(h('span', { class: 'hook-badge err' }, `JSON 语法错误：${parsed.error}`));
            return;
        }
        const items = summarizeHooks(parsed.value);
        if (!items.length) {
            summaryBar.replaceChildren(h('span', { class: 'hook-badge muted' }, '当前未启用任何 Hook（可从下方预设一键添加）'));
            return;
        }
        summaryBar.replaceChildren(
            h('span', { class: 'hook-badge ok' }, `已配置 ${items.reduce((a, b) => a + b.count, 0)} 条规则`),
            ...items.map(x => h('span', { class: 'hook-badge' }, `${x.event} · ${x.count}`)),
        );
    };
    hooks.addEventListener('input', renderSummary);
    renderSummary();
    const presetGrid = h('div', { class: 'hook-presets' }, ...HOOK_PRESETS.map(p => h('div', { class: 'hook-preset', 'data-preset': p.id },
        h('div', { class: 'hp-top' },
            h('b', null, p.title),
            h('span', { class: 'badge' }, p.event),
            h('button', {
                class: 'btn sm',
                type: 'button',
                onclick: () => {
                    const parsed = parseHooksText();
                    if (!parsed.ok)
                        return errorToast(`当前配置 JSON 有误，请先修正：${parsed.error}`);
                    const merged = mergeHookPreset(parsed.value, p);
                    if (!merged.added)
                        return toast(`预设「${p.title}」已在配置中`);
                    hooks.value = JSON.stringify(merged.hooks, null, 2);
                    renderSummary();
                    toast(`已添加「${p.title}」，点击「保存 Hooks」立即生效`);
                },
            }, icon('plus'), '添加')),
        h('div', { class: 'hp-desc' }, p.description))));
    const events = [
        ['PreToolUse', '工具执行前（matcher 按工具名匹配）。退出码 2：不执行，stderr 告诉模型'],
        ['PostToolUse', '工具执行后。退出码 2：stderr 附在结果后交给模型'],
        ['UserPromptSubmit', '你发出消息时。stdout 作为补充上下文；退出码 2：撤回这条消息'],
        ['Stop', '回答结束时。退出码 2：让它接着做（比如测试没通过）'],
        ['SubagentStop', '子 Agent 交报告前（matcher 按子 Agent 类型匹配）。退出码 2：让子 Agent 接着做'],
        ['PreCompact', '压缩上下文前（matcher：manual 手动 / auto 自动）。stdout 作为写摘要时的额外要求；退出码 2：这次不压缩'],
        ['SessionStart', '会话第一条消息前。stdout 作为补充上下文'],
    ];
    append(el, [
        ...title('钩子', '在固定时机自动运行确定性命令（如敏感文件保护、自动格式化、结束前测试门禁）。命令从 stdin 收到 JSON；保存后立即生效。'),
        summaryBar,
        ...section('常用钩子预设（一键添加）'),
        presetGrid,
        ...section('配置 JSON'),
        hooks,
        h('div', { style: 'margin-top:12px; display:flex; gap:8px; flex-wrap:wrap' }, h('button', { class: 'btn primary', onclick: () => {
                const t = hooks.value.trim();
                let v = null;
                if (t) {
                    const parsed = parseHooksText();
                    if (!parsed.ok)
                        return errorToast(`JSON 格式不对：${parsed.error}`);
                    v = parsed.value;
                }
                void save({ hooks: v });
            } }, '保存 Hooks'), h('button', { class: 'btn', onclick: () => {
                const parsed = parseHooksText();
                if (!parsed.ok)
                    return errorToast(`JSON 格式不对：${parsed.error}`);
                hooks.value = Object.keys(parsed.value).length ? JSON.stringify(parsed.value, null, 2) : '';
                renderSummary();
                toast('JSON 校验通过并已格式化');
            } }, '校验并格式化'), h('button', { class: 'btn ghost', onclick: () => {
                if (!hooks.value.trim()) {
                    hooks.value = HOOKS_EXAMPLE;
                    renderSummary();
                }
            } }, '填入示例')),
        ...section('支持的生命周期事件'),
        group(...events.map(([e, d]) => row(e, d))),
    ]);
}
// ───────────────────────── Git / 终端与编辑器 ─────────────────────────
async function gitPage(el) {
    const prefix = h('input', { class: 'input mono', value: S.prefs.branchPrefix, placeholder: 'solo/', style: 'width:180px' });
    prefix.addEventListener('change', () => void setPrefs({ branchPrefix: prefix.value.trim() }));
    append(el, [
        ...title('Git 与工作树'),
        group(row('工作树分支前缀', '“在独立工作树中新建会话”时，分支名前面自动加上这个前缀（名字里已经有 / 时不加）', prefix), row('提交', '活动面板（Ctrl+J）→ 变更 里可以一键提交全部改动；点「生成」让当前模型根据 diff 写提交信息'), row('审查改动', '在输入框里输入 /review，JANUS 会审查未提交的改动，按严重程度列出问题'), row('让 JANUS 提交', '输入 /commit，JANUS 会自己看改动、写信息并提交（不会推送）')),
    ]);
}
/** Shell 选择：自动 / PowerShell / PowerShell 7 / 自定义路径 */
function shellPicker(value, autoLabel, onChange) {
    const win = S.boot.platform === 'win32';
    const presets = win
        ? [['', autoLabel], ['powershell.exe', 'Windows PowerShell'], ['pwsh.exe', 'PowerShell 7（pwsh）']]
        : [['', autoLabel], ['/bin/bash', 'bash'], ['/bin/zsh', 'zsh']];
    const isPreset = presets.some(([v]) => v === value);
    const sel = h('select', { class: 'select', style: 'width:220px' }, presets.map(([v, l]) => h('option', { value: v }, l)), h('option', { value: '__custom' }, '自定义路径…'));
    sel.value = isPreset ? value : '__custom';
    const input = h('input', { class: 'input mono', value: isPreset ? '' : value, placeholder: win ? 'C:\\Program Files\\Git\\bin\\bash.exe' : '/usr/bin/fish', style: 'width:220px' });
    input.hidden = isPreset;
    sel.addEventListener('change', () => {
        input.hidden = sel.value !== '__custom';
        if (sel.value !== '__custom')
            onChange(sel.value);
        else
            input.focus();
    });
    input.addEventListener('change', () => onChange(input.value.trim()));
    return h('div', { style: 'display:flex; flex-direction:column; gap:6px; align-items:flex-end' }, sel, input);
}
async function environmentPage(el) {
    const cfg = await refreshConfig();
    const shellIn = shellPicker(cfg.shell ?? '', S.boot.platform === 'win32' ? '自动（优先 Git Bash）' : '自动', v => void save({ shell: v || null }));
    const termIn = shellPicker(S.prefs.terminalShell, '和 agent 一样', v => void setPrefs({ terminalShell: v }));
    const editors = await call('shell.editors').catch(() => []);
    const ed = h('select', { class: 'select' }, h('option', { value: 'auto' }, '自动（VS Code > Cursor > …）'), editors.map(e => h('option', { value: e.id }, e.label)));
    ed.value = S.prefs.editor || 'auto';
    ed.addEventListener('change', () => void setPrefs({ editor: ed.value }));
    append(el, [
        ...title('终端与编辑器'),
        group(row('Agent 的 Shell', 'JANUS 运行命令用的 shell。Windows 上装了 Git for Windows 会自动用 Git Bash（模型最熟悉 bash）', shellIn), row('集成终端 Shell', '底部终端面板（Ctrl+`）用的 shell；SSH 项目总是用服务器上的 bash', termIn), row('默认编辑器', '“用编辑器打开”时使用；SSH 项目需要 VS Code / Cursor / Windsurf 的 Remote-SSH', ed)),
    ]);
}
// ───────────────────────── 连接（SSH） ─────────────────────────
function sshForm(s, done) {
    const name = h('input', { class: 'input', value: s?.name ?? '', placeholder: '例如 prod、my-vps' });
    const host = h('input', { class: 'input mono', value: s?.host ?? '', placeholder: '1.2.3.4 或 example.com' });
    const port = h('input', { class: 'input', type: 'number', value: String(s?.port ?? 22), style: 'width:100px' });
    const user = h('input', { class: 'input mono', value: s?.user ?? '', placeholder: 'root', style: 'width:200px' });
    let auth = s?.auth ?? 'key';
    const keyPath = h('input', { class: 'input mono', value: s?.keyPath ?? '', placeholder: '留空自动找 ~/.ssh/id_ed25519、id_rsa' });
    const passphrase = h('input', { class: 'input mono', type: 'password', placeholder: s?.hasPassphrase ? '已保存（留空不修改）' : '私钥没有口令就留空' });
    const password = h('input', { class: 'input mono', type: 'password', placeholder: s?.hasPassword ? '已保存（留空不修改）' : '登录密码' });
    const defPath = h('input', { class: 'input mono', value: s?.defaultPath ?? '', placeholder: '例如 /srv/app（留空 = 主目录）' });
    const keyRows = [field('私钥文件', null, keyPath, h('button', { class: 'btn sm', onclick: async () => {
                const f = await call('ssh.pickKey');
                if (f)
                    keyPath.value = f;
            } }, '选择…')), field('私钥口令', '加密存储在本机', passphrase)];
    const pwRow = field('密码', '用系统加密保存（只有当前 Windows 用户能解开）', password);
    const agentRow = field('SSH Agent', null, h('span', { style: 'color: var(--muted); font-size: 12.5px' }, '使用 Windows 的 OpenSSH Agent 服务（ssh-add 添加过的密钥）'));
    const sync = () => {
        keyRows.forEach(r => (r.hidden = auth !== 'key'));
        pwRow.hidden = auth !== 'password';
        agentRow.hidden = auth !== 'agent';
    };
    const authSeg = seg([['key', '密钥'], ['password', '密码'], ['agent', 'SSH Agent']], auth, v => {
        auth = v;
        sync();
    });
    sync();
    const result = h('span', { class: 'test-result' });
    const input = () => ({
        name: name.value.trim(), oldName: s?.name, host: host.value.trim(), port: Number(port.value) || 22, user: user.value.trim(), auth,
        keyPath: keyPath.value.trim() || undefined, passphrase: passphrase.value || undefined, password: password.value || undefined, defaultPath: defPath.value.trim() || undefined,
    });
    return h('div', { class: 'form' }, field('名称', '会话里显示的名字', name), field('主机', null, host, h('span', { style: 'color: var(--faint)' }, '端口'), port), field('用户名', null, user), field('登录方式', null, authSeg), ...keyRows, pwRow, agentRow, field('默认目录', '新建会话时先打开的目录', defPath), h('div', { class: 'actions' }, h('button', { class: 'btn primary', onclick: async () => {
            try {
                S.config = await call('ssh.save', input());
                emit('config');
                toast('已保存');
                done();
            }
            catch (e) {
                errorToast(e);
            }
        } }, '保存'), h('button', { class: 'btn', onclick: async () => {
            result.className = 'test-result';
            result.replaceChildren(h('span', { class: 'spinner' }), '连接中…');
            try {
                const r = await call('ssh.test', input());
                result.className = `test-result ${r.ok ? 'ok' : 'bad'}`;
                result.textContent = r.ok ? `连接成功（${r.ms}ms）· ${r.platform === 'darwin' ? 'macOS' : 'Linux'} · 主目录 ${r.home}${r.hasGit ? ' · 有 git' : ' · 没有 git'}${r.hasRg ? ' · 有 ripgrep' : ''}` : r.error ?? '失败';
            }
            catch (e) {
                result.className = 'test-result bad';
                result.textContent = String(e.message);
            }
        } }, '测试连接'), h('button', { class: 'btn ghost', onclick: done }, '取消'), result));
}
async function connectionsPage(el) {
    await refreshConfig();
    const list = h('div', { class: 'group' });
    const formHolder = h('div');
    const importHolder = h('div');
    const draw = () => {
        const servers = S.config?.sshServers ?? [];
        list.replaceChildren(...servers.map(s => h('div', { class: 'item-row', 'data-server': s.name }, icon('server'), h('div', { class: 'body' }, h('b', null, s.name, h('span', { class: 'badge' }, s.auth === 'key' ? '密钥' : s.auth === 'password' ? '密码' : 'SSH Agent')), h('small', null, `${s.user}@${s.host}${s.port !== 22 ? `:${s.port}` : ''}${s.defaultPath ? ` · ${s.defaultPath}` : ''}`), s.fingerprint ? h('div', { class: 'tools' }, `已信任 ${s.fingerprint}`) : null), h('button', { class: 'btn sm', onclick: () => formHolder.replaceChildren(sshForm(s, () => {
                formHolder.replaceChildren();
                draw();
            })) }, '编辑'), iconBtn('more', '更多', e => {
            const items = [
                ...(s.fingerprint ? [{ label: '忘记服务器指纹', icon: 'key', onClick: async () => {
                            S.config = await call('ssh.forget', s.name);
                            toast('下次连接会重新确认指纹');
                            draw();
                        } }] : []),
                { label: '删除', icon: 'trash', danger: true, onClick: async () => {
                        if (!(await confirmDialog({ title: `删除服务器「${s.name}」？`, message: '这台服务器上的会话记录会保留，但打不开了，直到你重新添加同名服务器。', ok: '删除', danger: true })))
                            return;
                        S.config = await call('ssh.remove', s.name);
                        emit('config');
                        draw();
                    } },
            ];
            showMenu(e.currentTarget, items, { width: 200 });
        }, 'sm'))));
        if (!servers.length)
            list.append(h('div', { class: 'empty', style: 'padding: 16px 18px' }, '还没有服务器。添加后，在首页或「项目」里选择“SSH 服务器”上的目录，就能让 JANUS 在服务器上工作。'));
    };
    draw();
    const importBtn = h('button', { class: 'btn ghost', onclick: async () => {
            const cands = await call('ssh.candidates').catch(() => []);
            if (!cands.length)
                return toast('~/.ssh/config 里没有可以导入的主机');
            const picked = new Set(cands.map(c => c.name));
            importHolder.replaceChildren(h('div', { class: 'form' }, h('p', { class: 'lead', style: 'margin: 12px 0 8px' }, '从 ~/.ssh/config 导入：'), ...cands.map(c => h('label', { class: 'choice on' }, h('input', { type: 'checkbox', checked: true, onchange: (e) => {
                    if (e.target.checked)
                        picked.add(c.name);
                    else
                        picked.delete(c.name);
                } }), h('div', null, c.name, h('small', null, `${c.user}@${c.host}${c.port && c.port !== 22 ? `:${c.port}` : ''}${c.keyPath ? ` · ${c.keyPath}` : ''}`)))), h('div', { class: 'actions' }, h('button', { class: 'btn primary', onclick: async () => {
                    S.config = await call('ssh.import', [...picked]);
                    emit('config');
                    importHolder.replaceChildren();
                    toast(`已导入 ${picked.size} 台服务器`);
                    draw();
                } }, '导入'), h('button', { class: 'btn ghost', onclick: () => importHolder.replaceChildren() }, '取消'))));
        } }, icon('import'), '从 ~/.ssh/config 导入');
    const localDirIn = h('input', { class: 'input mono', value: S.config?.localDir ?? '', placeholder: '例如 D:\\data（留空 = 主目录）', style: 'width:260px' });
    localDirIn.addEventListener('change', () => void save({ localDir: localDirIn.value.trim() || null }, true));
    append(el, [
        ...title('连接', '让 JANUS 在 SSH 云服务器上工作：读写文件、运行命令、搜索、Git、终端都在服务器上进行，你的电脑只负责界面和模型调用。'),
        list,
        h('div', { style: 'margin-top:10px; display:flex; gap:8px' }, h('button', { class: 'btn', onclick: () => formHolder.replaceChildren(sshForm(null, () => {
                formHolder.replaceChildren();
                draw();
            })) }, icon('plus'), '添加服务器'), importBtn),
        importHolder,
        formHolder,
        ...section('同时使用本机', '在服务器上工作时，agent 还能读写你电脑上的文件、在你电脑上运行命令。本机的大文件留在本机就地分析，不会传到服务器；超过 50MB 的文件只有你明确要求时才上传（可在 config.json 用 uploadLimitMB 调整）。'),
        group(row('允许使用本机', '开启后，SSH 会话多出 LocalRead / LocalEdit / LocalWrite、本机 Shell 和 Transfer（本机 ⇄ 服务器传文件）工具。新建或重新打开会话后生效', toggle(S.config?.localAccess !== false, v => void save({ localAccess: v }, true))), row('本机起始目录', '本机工具的相对路径从这里算起，下载的文件默认也放在这里。留空 = 用户主目录', localDirIn)),
        ...section('说明'),
        group(row('第一次连接', '会弹窗显示服务器指纹，确认后记住；以后指纹变了会拒绝连接，防止中间人攻击'), row('服务器要求', 'Linux 或 macOS，开启 SFTP（OpenSSH 默认开启），有 bash 和 base64；装了 ripgrep 搜索更快'), row('MCP 和 Skills', 'MCP 服务器、全局 Skills 和自定义 Agent 仍在本机；项目说明（SOLO.md / AGENTS.md / DEEPSEEK.md）从服务器上读取')),
    ]);
}
/** 推荐的 MCP 服务器：一键添加（带 Chat / Work 归属与官网链接） */
const MCP_CATALOG = [
    { name: 'ms-learn', label: 'Microsoft Learn', mode: 'work', desc: '查询微软官方文档、教程与代码示例，适合 .NET、Azure 和 Windows 开发。', cfg: { type: 'http', url: 'https://learn.microsoft.com/api/mcp' }, note: '免 Key', url: 'https://learn.microsoft.com/training/support/mcp' },
    { name: 'fetch', label: 'Fetch 网页正文抓取', mode: 'chat', desc: '官方 MCP：抓取任意网页并转成干净 Markdown，适合日常阅读、摘要与调研，免 Key。', cfg: { command: 'uvx', args: ['mcp-server-fetch'] }, note: '需要 uv · 免 Key', url: 'https://github.com/modelcontextprotocol/servers/tree/main/src/fetch' },
    { name: 'filesystem', label: 'Filesystem 本地文件整理', mode: 'chat', desc: '官方 MCP：在授权目录内安全读写、归类桌面/文档/下载文件夹，免 Key。', cfg: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', '.'] }, note: '需要 Node.js · 添加后可编辑授权目录', url: 'https://github.com/modelcontextprotocol/servers/tree/main/src/filesystem' },
    { name: 'zhipu-search', label: '智谱联网搜索', mode: 'both', desc: '智谱的联网搜索（web-search-prime），中文资料搜得好。GLM Coding Plan 套餐里带额度。', cfg: { type: 'http', url: 'https://open.bigmodel.cn/api/mcp/web_search_prime/mcp' }, key: { label: '智谱 API Key', header: 'Authorization', prefix: 'Bearer ', glm: true, url: 'https://open.bigmodel.cn/usercenter/apikeys' }, url: 'https://open.bigmodel.cn/usercenter/apikeys' },
    { name: 'zhipu-reader', label: '智谱网页读取', mode: 'chat', desc: '把网页转成干净的正文和结构化内容，适合读文档、文章。', cfg: { type: 'http', url: 'https://open.bigmodel.cn/api/mcp/web_reader/mcp' }, key: { label: '智谱 API Key', header: 'Authorization', prefix: 'Bearer ', glm: true }, url: 'https://open.bigmodel.cn/usercenter/apikeys' },
    { name: 'zread', label: '智谱 Zread 仓库阅读', mode: 'work', desc: '查询 GitHub 开源仓库的文档、目录结构和代码，适合学习别人的项目。', cfg: { type: 'http', url: 'https://open.bigmodel.cn/api/mcp/zread/mcp' }, key: { label: '智谱 API Key', header: 'Authorization', prefix: 'Bearer ', glm: true }, url: 'https://open.bigmodel.cn/usercenter/apikeys' },
    { name: 'zhipu-vision', label: '智谱视觉理解', mode: 'both', desc: '让不能看图的模型（GLM-5.3、DeepSeek V4 等）也能看懂截图、设计稿和报错图片。', cfg: { command: 'npx', args: ['-y', '@z_ai/mcp-server'], env: { Z_AI_MODE: 'ZHIPU' } }, key: { label: '智谱 API Key', env: 'Z_AI_API_KEY', glm: true }, note: '需要安装 Node.js', url: 'https://open.bigmodel.cn/usercenter/apikeys' },
    { name: 'deepwiki', label: 'DeepWiki', mode: 'work', desc: '问任何 GitHub 公开仓库的问题（架构、用法、原理），免费，不需要 Key。', cfg: { type: 'http', url: 'https://mcp.deepwiki.com/mcp' }, url: 'https://deepwiki.com' },
    { name: 'github', label: 'GitHub 官方 MCP', mode: 'work', desc: '读代码、查 PR，也可按令牌权限创建 Issue 和评论。只读单仓库可用上方的本机连接。', cfg: { type: 'http', url: 'https://api.githubcopilot.com/mcp/' }, key: { label: 'GitHub 个人访问令牌（PAT）', header: 'Authorization', prefix: 'Bearer ', url: 'https://github.com/settings/tokens' }, url: 'https://github.com/github/github-mcp-server' },
    { name: 'playwright', label: 'Playwright 浏览器', mode: 'work', desc: '微软的浏览器自动化。JANUS 已经内置了浏览器，一般不需要，除非要用 Chrome 扩展或多标签页。', cfg: { command: 'npx', args: ['-y', '@playwright/mcp@latest'] }, note: '需要安装 Node.js', url: 'https://github.com/microsoft/playwright-mcp' },
];
async function mcpPage(el) {
    const cfg = await refreshConfig();
    const loc = currentLoc();
    let status, refreshFailed = false, revision = 0, refreshSerial = 0, refreshing = false, trustPending = false;
    const trustSent = new Set(), failedTrust = new Map();
    try { status = await call('mcp.status', loc); }
    catch (err) { throw new Error(mcpSafeError(err?.message)); }
    const builtinList = h('div', { class: 'group' });
    const list = h('div', { class: 'group' });
    const formHolder = h('div');
    let servers = { ...cfg.mcpServers };
    const expandedTools = new Set();
    const search = h('input', { class: 'input mcp-workbench-search', type: 'search', placeholder: '搜索服务、内置说明或工具名', 'aria-label': '搜索 MCP 服务和工具', 'data-testid': 'mcp-search' });
    const filter = h('select', { class: 'input mcp-workbench-filter', 'aria-label': 'MCP 状态筛选', 'data-testid': 'mcp-filter' }, MCP_FILTERS.map(([value, label]) => h('option', { value }, label)));
    const count = h('span', { role: 'status', 'aria-live': 'polite', 'data-testid': 'mcp-count' });
    const readiness = h('p', { role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true', 'data-testid': 'mcp-readiness' });
    const reset = h('button', { class: 'btn ghost', 'data-testid': 'mcp-clear', onclick: () => {
        search.value = '';
        filter.value = 'all';
        draw(status);
        search.focus();
    } }, '清空筛选');
    const refresh = h('button', { class: 'btn ghost', 'data-testid': 'mcp-refresh', title: '只读取当前状态，不启动、测试或重连服务', onclick: async () => {
        refresh.disabled = true;
        try { await go(); }
        catch (e) { refreshFailed = true; draw(status); errorToast(new Error(mcpSafeError(e?.message))); }
        finally { refresh.disabled = false; }
    } }, icon('refresh'), '刷新状态');
    search.addEventListener('input', () => draw(status));
    filter.addEventListener('change', () => draw(status));
    const persist = async () => {
        await save({ mcpServers: servers });
        setTimeout(() => void go(), 1500);
    };
    const go = async () => {
        const serial = ++refreshSerial; ++revision; refreshing = true;
        try {
            const latest = await call('mcp.status', loc);
            if (serial === refreshSerial) {
                for (const [cwd, failedAt] of failedTrust) {
                    if (serial > failedAt && latest.some(r => r.scope === 'project' && r.cwd === cwd && r.status === 'untrusted')) {
                        failedTrust.delete(cwd); trustSent.delete(cwd);
                    }
                }
                refreshFailed = false; draw(latest);
            }
        } finally { if (serial === refreshSerial) refreshing = false; }
    };
    const testBtn = (get) => {
        const out = h('span', { class: 'test-result' });
        const b = h('button', { class: 'btn', onclick: async () => {
                const x = get();
                if (!x)
                    return;
                out.className = 'test-result';
                out.replaceChildren(h('span', { class: 'spinner' }));
                let r;
                try { r = await call('mcp.test', x.cfg, x.key); }
                catch (e) { r = { ok: false, error: e?.message }; }
                out.className = `test-result ${r.ok ? 'ok' : 'bad'}`;
                out.textContent = r.ok ? `连接成功：${r.tools.length} 个工具（${r.tools.slice(0, 6).join('、')}${r.tools.length > 6 ? '…' : ''}）` : mcpSafeError(r.error);
            } }, '测试连接');
        return [b, out];
    };
    /** 自己添加 / 编辑服务器：本机命令或远程地址 */
    const form = (name, preset) => {
        const s = name ? servers[name] : preset?.cfg;
        let kind = s?.url && !s?.command ? 'http' : 'stdio';
        const n = h('input', { class: 'input', value: name ?? preset?.name ?? '', disabled: Boolean(name), placeholder: 'github' });
        const cmd = h('input', { class: 'input mono', value: s?.command ?? '', placeholder: 'npx' });
        const args = h('textarea', { class: 'textarea', placeholder: '-y\n@modelcontextprotocol/server-filesystem\n.', style: 'min-height:70px' });
        args.value = (s?.args ?? []).join('\n');
        const env = h('textarea', { class: 'textarea', placeholder: 'NAME=value', style: 'min-height:60px' });
        env.value = Object.entries(s?.env ?? {}).map(([k, v]) => `${k}=${v}`).join('\n');
        const url = h('input', { class: 'input mono', value: s?.url ?? '', placeholder: 'https://example.com/mcp' });
        const headers = h('textarea', { class: 'textarea', placeholder: 'Authorization: Bearer xxx', style: 'min-height:60px' });
        headers.value = Object.entries(s?.headers ?? {}).map(([k, v]) => `${k}: ${v}`).join('\n');
        const stdioRows = [field('命令', null, cmd), field('参数', '每行一个', args), field('环境变量', '每行 KEY=VALUE', env)];
        const httpRows = [field('地址', 'Streamable HTTP（一般以 /mcp 结尾）或旧版 SSE（以 /sse 结尾）', url), field('请求头', '每行 名字: 值，例如认证用的 Key', headers)];
        const sync = () => {
            stdioRows.forEach(r => (r.hidden = kind !== 'stdio'));
            httpRows.forEach(r => (r.hidden = kind !== 'http'));
        };
        const kindSeg = seg([['stdio', '本机命令'], ['http', '远程地址']], kind, v => {
            kind = v;
            sync();
        });
        sync();
        const lines = (t, sep) => Object.fromEntries(t.split('\n').map(l => l.trim()).filter(l => l.includes(sep)).map(l => [l.slice(0, l.indexOf(sep)).trim(), l.slice(l.indexOf(sep) + sep.length).trim()]));
        const value = () => kind === 'http'
            ? { type: /\/sse\/?$/.test(url.value.trim()) ? 'sse' : 'http', url: url.value.trim(), headers: lines(headers.value, ':'), disabled: s?.disabled }
            : { command: cmd.value.trim(), args: args.value.split('\n').map(x => x.trim()).filter(Boolean), env: lines(env.value, '='), disabled: s?.disabled };
        const [tb, tr] = testBtn(() => (kind === 'http' ? url.value.trim() : cmd.value.trim()) ? { cfg: value() } : (errorToast('先填写命令或地址'), null));
        formHolder.replaceChildren(h('div', { class: 'form' }, field('名称', null, n), field('类型', null, kindSeg), ...stdioRows, ...httpRows, h('div', { class: 'actions' }, h('button', { class: 'btn primary', onclick: async () => {
                const key = (name ?? n.value).trim();
                const v = value();
                if (!key || !(v.command || v.url))
                    return errorToast('名称和命令 / 地址不能为空');
                servers[key] = v;
                formHolder.replaceChildren();
                await persist();
            } }, '保存'), tb, h('button', { class: 'btn ghost', onclick: () => formHolder.replaceChildren() }, '取消'), tr)));
        formHolder.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
    /** 推荐列表里一键添加：只需要填 Key */
    const addFromCatalog = (c) => {
        const k = h('input', { class: 'input mono', type: 'password', placeholder: c.key?.label ?? '' });
        const glmOk = Boolean(c.key?.glm && cfg.webSearch.zhipuAvailable);
        let useGlm = glmOk;
        const keyInput = () => (c.key ? (useGlm ? { glm: true, header: c.key.header, prefix: c.key.prefix, env: c.key.env } : { value: k.value.trim(), header: c.key.header, prefix: c.key.prefix, env: c.key.env }) : undefined);
        const keyRow = c.key ? field(c.key.label, glmOk ? '可以直接用模型服务里已经配置的智谱 Key' : null, h('div', { style: 'display:flex; flex-direction:column; gap:8px; width:100%' }, glmOk ? h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: true, onchange: (e) => {
                useGlm = e.target.checked;
                k.hidden = useGlm;
            } }), '使用模型服务里的智谱 Key') : null, k, c.key.url ? h('a', { class: 'key-link', onclick: (e) => {
                e.preventDefault();
                void call('shell.external', c.key.url);
            } }, '去获取 Key', icon('external')) : null)) : null;
        k.hidden = useGlm;
        const [tb, tr] = testBtn(() => ({ cfg: c.cfg, key: keyInput() }));
        const close = openDialog({
            title: `添加 ${c.label}`, message: `${c.desc}\n${c.cfg.url ?? [c.cfg.command, ...c.cfg.args].join(' ')}\n测试或添加会${c.cfg.url ? '连接以上服务' : '运行以上命令'}，请先确认来源。`, wide: true,
            body: h('div', { class: 'form', style: 'border:0; padding:0; margin:0' }, keyRow, h('div', { class: 'actions' }, h('button', { class: 'btn primary', onclick: async () => {
                    const key = keyInput();
                    if (c.key && !c.key.optional && key && !key.glm && !key.value)
                        return errorToast(`请填写${c.key.label}`);
                    try {
                        await call('mcp.add', c.name, c.cfg, key);
                        S.config = await call('config.get');
                        servers[c.name] = S.config.mcpServers[c.name];
                        close();
                        toast(`已添加 ${c.label}，新的对话轮次就能用`);
                        setTimeout(() => void go(), 2500);
                        drawCatalog();
                    }
                    catch (e) {
                        errorToast(e);
                    }
                } }, '添加'), tb, tr)),
        });
    };
    const catalogEl = h('div', { class: 'mcp-catalog' });
    const query = h('input', { class: 'input mcp-workbench-search', type: 'search', placeholder: '搜索插件或用途', 'aria-label': '搜索插件市场' });
    const kind = h('select', { class: 'input mcp-workbench-filter', 'aria-label': '插件接入方式' },
        ['全部插件', '免 Key', '远程', '本机'].map(value => h('option', { value }, value)));
    let online, requestId = 0;
    const lookup = h('button', { class: 'btn', disabled: true, title: '只把当前关键词发送到 MCP 官方注册表', onclick: async () => {
        const id = ++requestId;
        lookup.disabled = true;
        report.textContent = '正在查询 MCP 注册表…';
        try {
            const result = await call('mcp.registry', query.value.trim());
            if (id !== requestId || !el.isConnected) return;
            if (result.error) { report.textContent = result.error; return; }
            online = result.entries;
            report.textContent = `注册表 · ${online.length} 个可导入的远程服务。请核对发布者和地址。修改关键词可返回本地推荐。`;
            kind.disabled = true;
            kind.value = '远程';
            drawCatalog();
        } catch { if (id === requestId) report.textContent = '注册表连接失败，请稍后重试。'; }
        finally { if (id === requestId) lookup.disabled = false; }
    } }, icon('globe'), '联网查找');
    const hint = '输入时仅在本地筛选。点击「联网查找」会将关键词发送至 MCP 官方注册表。';
    const report = h('div', { class: 'mcp-market-info', role: 'status' }, hint);
    const drawCatalog = () => {
        const words = query.value.trim().toLowerCase().split(/\s+/);
        const matches = online ?? MCP_CATALOG.filter(c => words.every(w => [c.name, c.label, c.desc].join(' ').toLowerCase().includes(w))
            && (kind.value === '全部插件' || (kind.value === '免 Key' ? !c.key : Boolean(c.cfg.url) === (kind.value === '远程'))));
        catalogEl.replaceChildren(...matches.map(c => {
            const added = Boolean(servers[c.name]);
            const modeTag = online ? null : c.mode === 'chat' ? h('span', { class: 'badge mode-chat' }, 'Chat 日常') : c.mode === 'work' ? h('span', { class: 'badge mode-work' }, 'Work') : h('span', { class: 'badge' }, 'Work + Chat');
            return h('div', { class: 'mcard' },
                h('div', { class: 'top' }, h('b', null, c.label), modeTag, h('span', { class: 'badge' }, c.cfg.url ? '远程' : '本机')),
                h('div', { class: 'desc' }, c.desc),
                h('div', { class: 'foot' },
                    c.note ? h('span', { class: 'hint' }, c.note) : h('span', { class: 'grow' }),
                    c.url ? h('button', { class: 'btn sm ghost', title: '打开官网 / 项目主页', onclick: () => void call('shell.external', c.url) }, icon('external'), '官网') : null,
                    added ? h('span', { class: 'badge accent' }, icon('check'), '已添加') : h('button', { class: 'btn sm', onclick: () => online ? importConfig(c) : addFromCatalog(c) }, icon('plus'), online ? '预览导入' : '添加')));
        }));
        if (!matches.length) catalogEl.append(h('div', { class: 'mcp-workbench-empty' }, '没有匹配的插件，试试其他关键词。'));
    };
    query.addEventListener('input', () => {
        ++requestId;
        lookup.disabled = !query.value.trim();
        if (online) { kind.disabled = false; kind.value = '全部插件'; online = undefined; }
        report.textContent = hint;
        drawCatalog();
    });
    kind.addEventListener('change', drawCatalog);
    const statusBadge = (m) => m.status === 'connected' ? h('span', { class: 'badge accent' }, Array.isArray(m.tools) ? `已连接 · ${m.tools.length} 个工具` : '已连接 · 工具清单未知')
        : m.status === 'idle' ? h('span', { class: 'badge', title: '服务当前未连接，历史工具清单并非当前确认结果' }, '待命')
        : m.status === 'connecting' ? h('span', { class: 'badge' }, '连接中')
            : m.status === 'disabled' ? h('span', { class: 'badge' }, '已停用')
                : m.status === 'untrusted' ? h('span', { class: 'badge amber' }, '未信任')
                    : m.status === 'error' ? h('span', { class: 'badge red' }, '连接失败')
                        : h('span', { class: 'badge' }, '暂无状态');
    // 2.6.11：新式 HTTP 连不上、自动改用旧式 SSE 时说一声
    const transportHint = m => m.note ? h('div', { class: 'sub', 'data-testid': 'mcp-transport-note' }, m.note) : null;
    const errorHint = m => m.status === 'error'
        ? h('div', { class: 'err', 'data-testid': 'mcp-safe-error' }, mcpSafeError(m.error)) : null;
    const toolList = (m) => {
        if (!Array.isArray(m.tools) || !m.tools.length) return null;
        const key = mcpEntryKey(m);
        const details = h('details', { class: 'mcp-tools', open: expandedTools.has(key), 'data-testid': 'mcp-tools' },
            h('summary', null, m.status === 'connected' ? `已发现工具 · ${m.tools.length}` : `缓存工具 · ${m.tools.length}（当前未确认）`),
            h('ul', null, m.tools.map(name => h('li', null, h('code', null, name)))));
        details.addEventListener('toggle', () => {
            if (details.open) expandedTools.add(key);
            else expandedTools.delete(key);
        });
        return details;
    };
    const trustButton = m => {
        const cwd = m.cwd, name = m.name, ticket = revision;
        if (m.scope !== 'project' || m.status !== 'untrusted' || typeof cwd !== 'string' || !cwd.trim() || cwd !== loc
            || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(cwd)) return null;
        const valid = () => ticket === revision && !refreshing && !refreshFailed && !trustSent.has(cwd)
            && el.isConnected && button.isConnected && currentLoc() === loc
            && status.some(row => row.scope === 'project' && row.name === name && row.cwd === cwd && row.status === 'untrusted');
        const button = h('button', { type: 'button', class: 'btn sm primary', 'data-testid': 'mcp-project-trust',
            disabled: trustSent.has(cwd) || refreshFailed, onclick: async () => {
                if (trustPending || !valid()) return;
                trustPending = true; button.disabled = true;
                try {
                    const result = await confirmDialog({ title: '信任此项目的 MCP 配置？', defaultCancel: true, danger: true,
                        ok: '确认信任此项目', message: h('span', null,
                            '新会话可启动此项目配置的本地程序或连接服务。这是对项目配置的信任，不是单次工具授权。请核对项目路径：',
                            h('bdi', { dir: 'ltr', 'data-testid': 'mcp-trust-path', style: 'display:block;white-space:pre-wrap;overflow-wrap:anywhere' }, cwd)) });
                    if (result !== 'ok' || !valid()) return;
                    trustSent.add(cwd);
                    try { await call('mcp.trust', cwd); }
                    catch (err) {
                        failedTrust.set(cwd, refreshSerial);
                        if (el.isConnected) errorToast(new Error(mcpSafeError(err?.message) + ' 请刷新状态核对结果，再决定是否重试。'));
                        return;
                    }
                    if (el.isConnected && currentLoc() === loc) { toast('已信任此项目；新会话可使用其配置。'); await go(); }
                } catch (e) { if (el.isConnected) errorToast(new Error(mcpSafeError(e?.message))); }
                finally { trustPending = false; if (button.isConnected) { button.disabled = trustSent.has(cwd) || refreshFailed; if (!button.disabled) button.focus(); } }
            } }, '信任此项目');
        return button;
    };
    const draw = (st) => {
        ++revision; status = st;
        const all = mcpViewEntries(S.config.builtinMcp, st);
        const { connected, registrations, incomplete } = mcpReadiness(st);
        const summary = st.length
            ? `状态快照：已连接 ${connected} 个服务，发现工具登记 ${incomplete ? '至少 ' : ''}${registrations} 项${incomplete ? '（清单不完整）' : ''}。不代表当前模型可见或已成功调用。`
            : '快照中没有服务状态记录，无法确认连接或工具。';
        const message = refreshFailed ? '刷新失败，以下为上次快照。' + summary : summary;
        if (readiness.textContent !== message) readiness.textContent = message;
        const visible = filterMcpEntries(all, search.value, filter.value);
        count.textContent = `显示 ${visible.length} / ${all.length} 个服务`;
        reset.disabled = !search.value && filter.value === 'all';
        // 内置
        builtinList.replaceChildren(...visible.filter(m => m.scope === 'builtin').map(m => {
            const b = m.builtin;
            const envInputs = b.env.map(e => {
                const i = h('input', { class: 'input mono', type: e.secret ? 'password' : 'text', placeholder: e.hasValue ? '已设置（留空不修改）' : e.label, style: 'max-width:300px' });
                i.addEventListener('change', () => void save({ builtinMcp: { [b.name]: { env: { [e.key]: i.value.trim() } } } }));
                return h('div', { class: 'benv' }, h('small', null, e.label), i);
            });
            return h('div', { class: 'item-row mcp-row mcp-server-row' }, h('span', { class: 'mcp-ic' }, icon('plug')), h('div', { class: 'body' }, h('b', null, b.label, h('code', { class: 'aname' }, b.name), statusBadge(m)), h('small', { style: 'white-space:normal' }, b.description), b.enabled ? toolList(m) : null, b.enabled ? errorHint(m) : null, b.enabled ? envInputs : null, h('div', { class: 'src' }, `来源：${b.source ?? 'JANUS'}`)), b.name === 'github-local'
                ? h('button', { class: 'btn sm', onclick: () => github.querySelector('input').focus() }, '管理')
                : toggle(b.enabled, async (v) => {
                await save({ builtinMcp: { [b.name]: { enabled: v } } }, true);
                toast(v ? `已启用 ${b.label}` : `已停用 ${b.label}`);
                setTimeout(() => void mcpRedraw(), 1500);
            }));
        }));
        if (!builtinList.childElementCount)
            builtinList.append(h('div', { class: 'mcp-workbench-empty' }, '没有符合筛选的内置服务。'));
        // 自己添加的 + 项目的
        const own = visible.filter(m => m.scope !== 'builtin');
        list.replaceChildren(...own.map(m => h('div', { class: 'item-row mcp-server-row' }, h('span', { class: 'mcp-ic' }, icon(servers[m.name]?.url ? 'globe' : 'plug')), h('div', { class: 'body' }, h('b', null, m.name, h('span', { class: 'badge' }, m.scope === 'user' ? (servers[m.name]?.url ? '远程' : '本机') : '项目'), statusBadge(m)), toolList(m), errorHint(m), transportHint(m)), m.scope === 'user' ? h('button', { class: 'btn sm ghost', onclick: async () => {
                servers[m.name] = { ...servers[m.name], disabled: m.status !== 'disabled' };
                await persist();
            } }, m.status === 'disabled' ? '启用' : '停用') : null, m.scope === 'user' ? h('button', { class: 'btn sm', onclick: () => form(m.name) }, '编辑') : null, m.scope === 'user' ? iconBtn('trash', '删除', async () => {
            if (!(await confirmDialog({ title: `删除 MCP 服务器「${m.name}」？`, ok: '删除', danger: true })))
                return;
            delete servers[m.name];
            await persist();
            drawCatalog();
        }) : null, trustButton(m))));
        if (!own.length)
            list.append(h('div', { class: 'mcp-workbench-empty' }, all.some(m => m.scope !== 'builtin') ? '没有符合筛选的自定义或项目服务。可清空筛选重新查看。' : '还没有自定义服务。可以浏览插件市场，导入 JSON，或手动添加。'));
    };
    const mcpRedraw = async () => {
        servers = { ...(await refreshConfig()).mcpServers };
        await go();
    };
    const local = cfg.builtinMcp.find(b => b.name === 'github-local');
    const github = local && githubCard(local, save, mcpRedraw);
    const mine = h('div');
    const market = h('div', { hidden: true, class: 'mcp-market' },
        h('div', { class: 'mcp-workbench-controls' }, query, kind, lookup,
            h('button', { class: 'btn ghost', onclick: () => void call('shell.external', 'https://github.com/mcp') }, 'GitHub 目录', icon('external'))),
        report, catalogEl);
    const tabs = seg([['mine', '我的插件', 'plug'], ['market', '插件市场', 'layers']], 'mine', value => {
        mine.hidden = value === 'market';
        market.hidden = !mine.hidden;
        if (mine.hidden) drawCatalog();
    }, 'mcp-switch');
    const importConfig = entry => importPlugins(
        [...cfg.builtinMcp.map(b => b.name), ...Object.keys(servers), ...status.map(s => s.name)], async () => {
            search.value = '';
            filter.value = 'all';
            await mcpRedraw();
            tabs.querySelector('[data-v=mine]').click();
            list.scrollIntoView({ block: 'center' });
        }, entry);
    const importButton = h('button', { class: 'btn', onclick: () => importConfig() }, icon('import'), '导入 JSON');
    draw(status);
    append(el, [
        ...title('MCP 插件', '管理可用工具，或从市场接入新服务。项目里的 .mcp.json 需要先确认信任。'),
        h('div', { class: 'mcp-workbench-controls mcp-toolbar' }, tabs, importButton),
        github, mine, market,
    ]);
    append(mine, [
        h('div', { class: 'mcp-workbench', role: 'search', 'aria-label': 'MCP 服务筛选' },
            h('div', { class: 'mcp-workbench-controls' }, search, filter, reset, refresh),
            h('div', { class: 'mcp-workbench-info' }, count, h('span', null, '搜索包括缓存的工具名；刷新只读取状态，不连接服务。'))),
        readiness,
        ...section('内置'),
        builtinList,
        ...section('自定义与项目'),
        list,
        h('div', { class: 'mcp-workbench-actions' }, h('button', { class: 'btn', onclick: () => form() }, icon('plus'), '手动添加'), h('button', { class: 'btn ghost', onclick: async () => {
                await call('mcp.reconnect');
                toast('正在重新连接');
                setTimeout(() => void go(), 2500);
            } }, icon('refresh'), '重新连接')),
        formHolder,
        ...section('上下文'),
        group(row('按需加载 MCP 工具', 'MCP 工具很多时（比如 GitHub MCP 有几十个），每一轮都带上全部定义会占掉上万 token，模型也更容易选错。按需加载时只给模型工具名单，用到哪个再用 ToolSearch 取回它的完整定义。「自动」在工具定义超过约 1 万 token（或上下文窗口的 5%）时开启', seg([['auto', '自动'], ['on', '总是'], ['off', '关闭']], cfg.mcpToolSearch, v => void save({ mcpToolSearch: v }, true)))),
    ]);
}
// ───────────────────────── 联网搜索 ─────────────────────────
async function webSearchPage(el) {
    const cfg = await refreshConfig();
    const w = cfg.webSearch;
    let provider = w.provider;
    const key = h('input', { class: 'input mono', type: 'password', placeholder: w.hasKey ? `已设置 ${w.keyHint ?? ''}（留空不修改）` : 'API Key', style: 'width:320px' });
    const keyRow = row('Key', '智谱可以不填：自动使用模型服务里配置的智谱 Key', key);
    const sync = () => (keyRow.hidden = !['zhipu', 'tavily', 'brave'].includes(provider));
    key.addEventListener('change', () => void save({ webSearch: { apiKey: key.value.trim() } }));
    const result = h('span', { class: 'test-result' });
    append(el, [
        ...title('联网搜索', '会话里打开「联网」后，模型可以用 WebSearch 搜索网页、再用 WebFetch 读取内容——DeepSeek、GLM 等所有模型都能用。'),
        group(stackRow('搜索服务', w.zhipuAvailable ? '“自动”会优先用智谱搜索（已检测到智谱 Key），失败时换 Bing / DuckDuckGo' : '“自动”用 Bing，失败时换 DuckDuckGo；配置了智谱 Key 后会优先用智谱', seg([['auto', '自动'], ['zhipu', '智谱'], ['bing', 'Bing'], ['duckduckgo', 'DuckDuckGo'], ['tavily', 'Tavily'], ['brave', 'Brave']], provider, v => {
            provider = v;
            sync();
            void save({ webSearch: { provider: v } }, true);
        })), keyRow, row('测试', '用当前设置搜索一次', h('button', { class: 'btn sm', onclick: async () => {
                result.className = 'test-result';
                result.replaceChildren(h('span', { class: 'spinner' }));
                const r = await call('websearch.test');
                result.className = `test-result ${r.ok ? 'ok' : 'bad'}`;
                result.textContent = r.ok ? `${r.engine}：${r.count} 条结果（${(r.ms / 1000).toFixed(1)}s）· ${r.first ?? ''}` : r.error ?? '失败';
            } }, '测试搜索'), result)),
        h('p', { class: 'lead', style: 'margin-top:14px; font-size:12.5px' }, '搜索请求会把关键词发给所选的搜索服务。需要代理时在 常规 → 网络代理 里设置。'),
    ]);
    sync();
}
// ───────────────────────── Agents / Skills ─────────────────────────
async function agentsPage(el) {
    const loc = currentLoc();
    const builtinList = h('div', { class: 'group' });
    const list = h('div', { class: 'group' });
    const formHolder = h('div');
    const TOOLS = [['Read', '读文件'], ['Glob', '找文件'], ['Grep', '搜内容'], ['WebFetch', '抓网页'], ['Edit', '改文件'], ['Write', '写文件'], ['Bash', '运行命令'], ['Browser', '浏览器']];
    const COLORS = ['blue', 'purple', 'green', 'orange', 'teal', 'pink', 'gray'];
    const form = (a, note) => {
        const name = h('input', { class: 'input mono', value: a?.name ?? '', placeholder: 'code-reviewer', style: 'width:240px' });
        const label = h('input', { class: 'input', value: a?.label ?? '', placeholder: '审查员', style: 'width:160px' });
        const desc = h('input', { class: 'input', value: a?.description ?? '', placeholder: '什么时候派它：例如“审查代码改动，找 bug 和风险”' });
        let color = a?.color ?? 'blue';
        const colors = h('div', { class: 'swatches' });
        const drawColors = () => colors.replaceChildren(...COLORS.map(c => h('button', { class: `sw ag-${c} ${c === color ? 'on' : ''}`, title: c, onclick: () => {
                color = c;
                drawColors();
            } }, h('i'))));
        drawColors();
        const modelSel = h('select', { class: 'select', style: 'width:220px' }, h('option', { value: '' }, '和主会话相同'), h('option', { value: 'fast' }, '子 Agent 模型（更快更便宜）'), h('option', { value: 'custom' }, '指定模型…'));
        const modelIn = h('input', { class: 'input mono', placeholder: 'deepseek-v4.1-flash', style: 'width:220px' });
        const m = a?.model && a.model !== 'inherit' ? a.model : '';
        modelSel.value = !m ? '' : m === 'fast' ? 'fast' : 'custom';
        modelIn.value = modelSel.value === 'custom' ? m : '';
        modelIn.hidden = modelSel.value !== 'custom';
        modelSel.addEventListener('change', () => (modelIn.hidden = modelSel.value !== 'custom'));
        const prompt = h('textarea', { class: 'textarea', style: 'min-height:180px; font-family: var(--font)', placeholder: '你是一名严格的代码审查员……（说明它的角色、做法、限制和最后报告的格式）' });
        prompt.value = a?.prompt ?? '';
        const picked = new Set(a?.tools ?? []);
        const tools = h('div', { class: 'tool-chips' }, TOOLS.map(([t, zh]) => {
            const b = h('button', { class: `tchip ${picked.has(t) ? 'on' : ''}`, title: t, onclick: () => {
                    if (picked.has(t))
                        picked.delete(t);
                    else
                        picked.add(t);
                    b.classList.toggle('on', picked.has(t));
                } }, icon('check'), zh, h('small', null, t));
            return b;
        }));
        formHolder.replaceChildren(h('div', { class: 'form' }, note ? h('div', { class: 'field-hint', style: 'margin-bottom:10px' }, note) : null, field('名称', '英文 id：字母、数字、-（和内置同名会替换内置的）', name), field('显示名', '在界面里显示', h('div', { style: 'display:flex; gap:12px; align-items:center; flex-wrap:wrap' }, label, colors)), field('什么时候用', '主 Agent 根据这句话决定什么时候派它', desc), field('可用工具', '都不选 = 全部工具（子 Agent 不能再派子 Agent）', tools), field('模型', null, h('div', { style: 'display:flex; gap:8px; flex-wrap:wrap' }, modelSel, modelIn)), field('工作说明', '它的系统提示词', prompt), h('div', { class: 'actions' }, h('button', { class: 'btn primary', onclick: async () => {
                try {
                    const model = modelSel.value === 'custom' ? modelIn.value.trim() || undefined : modelSel.value || undefined;
                    await call('agents.save', { name: name.value, label: label.value.trim() || undefined, color, description: desc.value, tools: [...picked], model, prompt: prompt.value });
                    formHolder.replaceChildren();
                    toast('已保存，新的对话轮次就能使用');
                    void draw();
                }
                catch (e) {
                    errorToast(e);
                }
            } }, '保存'), h('button', { class: 'btn ghost', onclick: () => formHolder.replaceChildren() }, '取消'))));
        formHolder.scrollIntoView({ behavior: 'smooth', block: 'start' });
        name.focus();
    };
    const chip = (a) => h('span', { class: `achip ag-${a.color || 'gray'}` }, h('i'), a.label || a.name);
    const toolsText = (a) => a.tools?.length ? a.tools.join(' · ') : '全部工具';
    const modelText = (a) => !a.model || a.model === 'inherit' ? '' : a.model === 'fast' ? '子 Agent 模型' : a.model;
    const remove = async (a, restore = false) => {
        if (!(await confirmDialog({ title: restore ? `把「${a.label || a.name}」恢复为内置版本？` : `删除 Agent「${a.label || a.name}」？`, message: restore ? '你修改过的定义文件会被删除。' : undefined, ok: restore ? '恢复' : '删除', danger: !restore })))
            return;
        try {
            await call('agents.remove', a.path);
            void draw();
        }
        catch (e) {
            errorToast(e);
        }
    };
    const draw = async () => {
        const agents = await call('agents.list', loc);
        S.agents = agents;
        const builtin = agents.filter(a => a.builtin || a.overrides);
        const custom = agents.filter(a => !a.builtin && !a.overrides);
        builtinList.replaceChildren(...builtin.map(a => {
            const more = h('pre', { class: 'agent-prompt', hidden: true }, a.prompt);
            return h('div', { class: 'item-row agent-row' }, h('div', { class: 'body' }, h('b', null, chip(a), h('code', { class: 'aname' }, a.name), modelText(a) ? h('span', { class: 'badge' }, modelText(a)) : null, a.overrides ? h('span', { class: 'badge amber' }, '已修改') : null), h('small', null, agentBrief(a)), h('div', { class: 'tools' }, toolsText(a)), more), h('button', { class: 'btn sm ghost', onclick: () => (more.hidden = !more.hidden) }, '说明'), h('button', { class: 'btn sm', onclick: () => form(a, a.overrides ? undefined : '保存后会存到 ~/.solo/agents/，替换内置的版本；随时可以“恢复默认”。') }, a.overrides ? '编辑' : '自定义'), a.overrides ? h('button', { class: 'btn sm ghost', onclick: () => void remove(a, true) }, '恢复默认') : null);
        }));
        list.replaceChildren(...custom.map(a => h('div', { class: 'item-row agent-row' }, h('div', { class: 'body' }, h('b', null, chip(a), h('code', { class: 'aname' }, a.name), modelText(a) ? h('span', { class: 'badge' }, modelText(a)) : null), h('small', null, a.description), h('div', { class: 'tools' }, `${toolsText(a)} · ${shortPath(a.path)}`)), h('button', { class: 'btn sm', onclick: () => form(a) }, '编辑'), iconBtn('trash', '删除', () => void remove(a)))));
        if (!custom.length)
            list.append(h('div', { class: 'empty', style: 'padding: 16px 18px' }, '还没有自定义的子 Agent。可以按你的需要定义专门的角色，比如“接口文档写手”“安全审计员”“前端样式检查员”。'));
    };
    const gen = h('button', { class: 'btn', onclick: async () => {
            const d = await promptDialog({ title: '用 AI 生成子 Agent', message: '描述它要做什么，比如：“检查前端代码里的无障碍问题，给出具体修改建议”。', placeholder: '描述这个子 Agent…', ok: '生成', multiline: true });
            if (!d?.trim())
                return;
            gen.disabled = true;
            clear(gen, h('span', { class: 'spinner' }), '生成中…');
            try {
                const a = await call('agents.generate', d);
                form({ ...a, color: a.color ?? 'purple' }, 'AI 生成的定义，检查一下再保存。');
            }
            catch (e) {
                errorToast(e);
            }
            finally {
                gen.disabled = false;
                clear(gen, icon('wand'), '用 AI 生成');
            }
        } }, icon('wand'), '用 AI 生成');
    await draw();
    append(el, [
        ...title('子 Agent', '子 Agent 是主 Agent 的帮手：主 Agent 用 Task 工具把一件独立的事交给它，它用自己的上下文和工具做完，交回一份报告。几个子 Agent 可以并行。'),
        h('div', { class: 'tip-box' }, icon('info'), h('div', null, '用法：直接说“让审查员看看这次的改动”“用两个探索者分别查前端和后端”，或者输入 ', h('code', null, '/agent reviewer 审查最近的改动'), '。工作流的每一步也可以指定由哪个子 Agent 来做。')),
        h('h3', { class: 'sub-h' }, '内置'),
        builtinList,
        h('h3', { class: 'sub-h' }, '自定义'),
        list,
        h('div', { style: 'display:flex; gap:8px; margin-top:10px' }, h('button', { class: 'btn primary', onclick: () => form() }, icon('plus'), '新建子 Agent'), gen),
        h('p', { class: 'lead', style: 'margin-top:12px; font-size:12.5px' }, '定义文件保存在 ~/.solo/agents/，也会读取当前项目的 .solo/agents/ 目录。'),
        formHolder,
    ]);
}
async function skillsPage(el) {
    const loc = currentLoc();
    const redraw = () => void library.refresh();
    const url = h('input', { class: 'input mono', placeholder: 'https://github.com/owner/repo/tree/main/skills/xxx', style: 'flex:1; min-width:0' });
    const installBtn = h('button', { class: 'btn primary' }, icon('download'), '安装');
    const install = async (u = url.value.trim()) => {
        if (!el.isConnected || installBtn.disabled) return;
        if (!u)
            return errorToast('粘贴 GitHub 链接');
        const revision = url.value;
        installBtn.disabled = true;
        clear(installBtn, h('span', { class: 'spinner' }), '检查中…');
        try {
            const preview = await call('skills.preview', u);
            const rows = preview.skills.slice(0, 10).map(skill => `${skill.name} · ${skill.overwrite ? '覆盖' : '新增'} · ${skill.files} 个文件`);
            if (preview.skills.length > rows.length)
                rows.push(`另有 ${preview.skills.length - rows.length} 个 Skill`);
            const scripts = preview.skills.flatMap(skill => skill.scriptPaths.map(script => `${skill.name}/${script}`)).slice(0, 8);
            const message = [
                `来源：${preview.repository}`,
                `固定提交：${preview.commitSha}`,
                '',
                ...rows,
                scripts.length ? '' : null,
                scripts.length ? `包含脚本：${scripts.join('、')}` : null,
                '脚本不会自动运行。',
            ].filter(line => line !== null).join('\n');
            if (!el.isConnected || url.value !== revision) return;
            if (!(await confirmDialog({ title: '确认安装这些 Skill？', message, ok: '确认安装', defaultCancel: true })) || !el.isConnected || url.value !== revision)
                return;
            clear(installBtn, h('span', { class: 'spinner' }), '安装中…');
            const r = await call('skills.install', u, preview.commitSha);
            toast(`已安装 ${r.map(x => x.name).join('、')} · ${preview.commitSha.slice(0, 12)}`);
            redraw();
        }
        catch (e) {
            errorToast(e);
        }
        finally {
            installBtn.disabled = false;
            clear(installBtn, icon('download'), '安装');
        }
    };
    installBtn.addEventListener('click', () => void install());
    url.setAttribute('aria-label', 'GitHub 技能链接');
    url.addEventListener('keydown', e => {
        if (e.key === 'Enter' && !e.repeat && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); void install(); }
    });
    const installBox = h('div', { class: 'install-box' },
        h('div', { class: 'row' }, url, installBtn),
        h('div', { class: 'field-hint' }, '支持 GitHub 仓库、目录或 SKILL.md 链接。安装前请核对清单，同仓库可能包含多个技能。'),
        h('div', { class: 'field-hint' }, '示例',
            ...['anthropics/skills/tree/main/skills/mcp-builder', 'obra/superpowers/tree/main/skills/using-git-worktrees'].map(path =>
                h('button', { class: 'btn ghost sm', onclick: () => { url.value = 'https://github.com/' + path; url.focus(); } }, path.split('/').at(-1)))));
    const newSkill = h('button', { class: 'btn sm', onclick: async () => {
        const name = await promptDialog({ title: '新建 Skill', message: '名称（字母、数字、-）', placeholder: 'pdf-report' });
        if (!name || !el.isConnected) return;
        const desc = await promptDialog({ title: '什么时候用这个 Skill？', placeholder: '生成 PDF 报告时' });
        if (desc == null || !el.isConnected) return;
        try {
            const file = await call('skills.create', name, desc);
            toast('已创建，打开编辑');
            void call('shell.open', file).catch(errorToast);
            redraw();
        } catch (e) { errorToast(e); }
    } }, icon('plus'), '新建 Skill');
    const library = createSkillLibrary({ loc, installBox, newSkill });
    el.append(library.el);
    await library.refresh();
}
// ───────────────────────── 导入 / 已归档 ─────────────────────────
async function importPage(el) {
    const cands = await call('import.detect');
    const picked = new Set(cands.map(c => c.id));
    const list = h('div', { class: 'group' }, ...(cands.length
        ? cands.map(c => h('label', { class: 'item-row', style: 'cursor:pointer' }, h('input', { type: 'checkbox', checked: true, style: 'accent-color: var(--accent)', onchange: (e) => {
                if (e.target.checked)
                    picked.add(c.id);
                else
                    picked.delete(c.id);
            } }), h('div', { class: 'body' }, h('b', null, c.title, h('span', { class: 'badge' }, c.source)), h('small', null, c.detail))))
        : [h('div', { class: 'empty', style: 'padding: 16px 18px' }, '没有找到本机 DeepSeek Harness（~/.dsh）配置。')]));
    append(el, [
        ...title('导入', '从本机 DeepSeek Harness（~/.dsh）一键迁移已有配置：权限规则、Hooks、MCP 服务器、DeepSeek 模型服务与全局说明。已有的同名项不会被覆盖。'),
        list,
        cands.length ? h('div', { style: 'margin-top:12px' }, h('button', { class: 'btn primary', onclick: async () => {
                try {
                    const done = await call('import.apply', [...picked]);
                    await refreshConfig();
                    toast(done.length ? `已导入：${done.join('、')}` : '没有选择要导入的内容');
                }
                catch (e) {
                    errorToast(e);
                }
            } }, '导入选中的项')) : null,
        h('p', { class: 'lead', style: 'margin-top:16px; font-size:12.5px' }, 'Skills、自定义 Agent 和命令保存在 ~/.solo/ 与项目 .solo/ 目录，即放即用。'),
    ]);
}
let archiveActions;
export function setArchiveActions(actions) {
    archiveActions = actions;
}
async function archivedPage(el) {
    const list = h('div', { class: 'group' });
    let revision = 0;
    const draw = async () => {
        const request = ++revision;
        const all = await archiveActions.list();
        if (request !== revision) return;
        const arch = all.filter(s => s.archivedAt).sort((a, b) => (b.archivedAt ?? 0) - (a.archivedAt ?? 0));
        list.replaceChildren(...arch.map(s => {
            const held = archiveActions.summary(s.id);
            const label = held?.error ? ' · 暂存文件异常' : held?.count ? ' · 暂存 ' + held.count + ' 条' : '';
            const change = async action => {
                try { await action(); await draw(); }
                catch (e) { errorToast(e); }
            };
            return h('div', { class: 'item-row' }, icon(isRemote(s.cwd) ? 'server' : 'archive'),
                h('div', { class: 'body' }, h('b', null, s.title || '新会话'),
                    h('small', null, `${locLabel(s.cwd)} · ${s.turns} 轮 · 归档于 ${ago(s.archivedAt)}`, label)),
                h('button', { class: 'btn sm', onclick: () => change(async () => {
                    await call('session.archive', s.id, false);
                    toast('已恢复到侧边栏');
                }) }, '恢复'), iconBtn('trash', '删除', () => change(() => archiveActions.remove(s.id))));
        }));
        if (!arch.length)
            list.append(h('div', { class: 'empty', style: 'padding: 16px 18px' }, '没有归档的会话。在侧边栏会话的「…」菜单里可以归档。'));
    };
    await draw();
    append(el, [...title('已归档', '归档会保留本机暂存消息。恢复会话后，可按 F7 取回。'), list]);
}
// ───────────────────────── 诊断 / 关于 ─────────────────────────
async function diagPage(el) {
    const list = h('div', { class: 'group diag' }, h('div', { class: 'd' }, h('span', { class: 'spinner' })));
    const run = async () => {
        list.replaceChildren(h('div', { class: 'd' }, h('span', { class: 'spinner' })));
        const items = await call('diag.run');
        list.replaceChildren(...items.map(d => h('div', { class: 'd' }, h('span', { class: d.ok ? 'ok' : 'bad' }, icon(d.ok ? 'check' : 'alert')), h('span', { class: 'n' }, d.name), h('span', { class: 't' }, d.detail))));
    };
    append(el, [
        ...title('诊断', '遇到问题先看这里：模型服务、网络、Git、搜索工具、Shell 和 SSH 是否正常。'),
        list,
        h('div', { style: 'display:flex; gap:8px; margin-top:14px' }, h('button', { class: 'btn', onclick: () => void run() }, icon('refresh'), '重新检查'), h('button', { class: 'btn ghost', onclick: () => void call('shell.open', `${S.boot.dataDir}`) }, icon('folder'), '打开数据目录'), h('button', { class: 'btn ghost', onclick: () => void call('shell.open', `${S.boot.dataDir}${S.boot.platform === 'win32' ? '\\' : '/'}logs`) }, icon('file'), '打开日志')),
    ]);
    await run();
}
let prepareDraftExport;
export function setDraftExportPreparation(prepare) {
    prepareDraftExport = prepare;
}
function draftExportControls() {
    const result = h('p', {id:'draft-export-status',role:'status',style:'overflow-wrap:anywhere;white-space:pre-wrap'});
    const save = h('button', {type:'button',id:'export-saved-drafts',class:'btn sm',onclick:async () => {
        if (save.disabled) return;
        save.disabled = true;
        result.textContent = '正在检查草稿保存状态…';
        try {
            let ready = false;
            try { ready = await prepareDraftExport?.(); } catch { /* offer the disk snapshot only */ }
            if (!ready && !await confirmDialog({
                title:'部分内容尚未确认保存',
                message:'有草稿或旧版恢复记录未确认保存。继续只能导出已落盘的主稿和冲突副本。建议先返回另存未保存的输入。',
                ok:'只导出已保存部分',
            })) {
                result.textContent = '已取消。请先检查并另存未保存的内容。';
                return;
            }
            const receipt = await call('drafts.exportAll');
            result.textContent = !receipt ? '已取消导出。' :
                (ready ? '' : '注意：不包含未确认保存的内容。\n') +
                '已导出并回读校验：主稿 '+receipt.drafts+' 份，冲突副本 '+receipt.conflicts+' 份。\n'+
                receipt.path+'\nSHA-256：'+receipt.sha256;
        } catch (e) {
            result.textContent = '导出未完成：'+String(e?.message ?? e);
        } finally { save.disabled = false; }
    }}, '导出聊天草稿');
    return group(row('回退前保留聊天草稿',
        '将已保存的主稿与冲突副本导出为明文 JSON。请选择资料目录外的新文件，建议使用本地 NTFS。仅含聊天文字。工作流草稿、暂存队列、附件、未保存输入和模型配置均不导出。旧版不会自动导入，请勿用它覆盖草稿文件。',save),result);
}

async function aboutPage(el) {
    let failure = '';
    let updState = await call('update.status').catch(e => {
        failure = '读取更新状态失败：' + String(e?.message ?? e);
        return {
            version: S.boot.version,
            updateSource: S.prefs?.updateSource || '',
            autoCheckUpdate: S.prefs?.autoCheckUpdate !== false,
            lastCheck: null,
            downloaded: null,
        };
    });

    const statusBadge = h('span', { class: 'dfir-pill' }, '未检查');
    const statusDesc = h('div', { class: 'field-hint', style: 'margin:4px 0 0' }, '');
    const notesBox = h('pre', { class: 'upd-notes', hidden: true });
    const progWrap = h('div', { class: 'upd-prog-wrap', hidden: true });
    const progMsg = h('div', { class: 'sw-prog-msg' }, '');
    const progPct = h('b', { class: 'sw-prog-pct' }, '0%');
    const progFill = h('div', { class: 'sw-prog-fill', style: 'width:0%' });
    progWrap.append(h('div', { class: 'sw-prog-top' }, progMsg, progPct), h('div', { class: 'sw-prog-track' }, progFill));

    const srcInp = h('input', {
        class: 'input mono',
        value: updState.updateSource || '',
        placeholder: '默认官方源 tools-web/JANUS（也可填 yourname/janus 或自定义 latest.json 地址）',
        style: 'flex:1;min-width:240px',
    });

    const actBar = h('div', { style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:8px' });

    const versionInfo = h('p', { class: 'field-hint', role: 'status' });
    // Only the main process owns the selected release. Never merge a late IPC
    // result into a newer source, or let a detached button act on that source.
    let revision = 0, disposed = false, busy = '';
    const source = () => srcInp.value.trim();
    const saved = () => (updState.updateSource || '').trim();
    const current = id => !disposed && id === revision;
    const forget = () => { updState.lastCheck = updState.downloaded = null; };
    const saveBtn = h('button', { class: 'btn sm', onclick: () => run('保存') }, '保存更新源');
    const officialBtn = h('button', {
        class: 'btn sm ghost',
        title: '填入官方 GitHub Releases 更新源 tools-web/JANUS 并保存',
        onclick: () => {
            srcInp.value = 'tools-web/JANUS';
            return run('保存');
        },
    }, '官方源');

    async function run(action) {
        if (disposed) return;
        const id = ++revision, src = source(), lc = updState.lastCheck, dl = updState.downloaded;
        busy = action;
        failure = '';
        if (action === '下载') {
            updState.downloaded = null;
            progMsg.textContent = '正在准备下载更新包…';
            progPct.textContent = progFill.style.width = '0%';
        } else if (action !== '安装') forget();
        paintUpdater();
        try {
            if (action === '保存' || (action === '检查' && src !== saved())) {
                S.prefs = await call('prefs.set', { updateSource: src });
                if (!current(id)) return;
                updState.updateSource = src;
                if (action === '保存') toast(src ? '已保存更新源' : '已清空更新源');
            }
            if (action === '安装') {
                const result = await call('update.install', dl.selectionId);
                if (!result?.launched) throw new Error('未确认安装程序启动，请重新检查。');
                if (current(id)) {
                    busy = '等待退出';
                    toast('安装程序已启动。重启后请核对运行版本。');
                }
                return;
            }
            if (action === '检查') {
                // The preference write has settled; changing the field now
                // invalidates this check without waiting for the network.
                srcInp.disabled = false;
                await call('update.check', src);
            }
            if (action === '下载') await call('update.download', lc.selectionId);
            if (action === '取消') {
                await call('update.cancel', lc.selectionId);
                return;
            }
            if (!current(id)) return;
            const fresh = await call('update.status');
            if (!current(id)) return;
            updState = fresh;
            if (saved() !== src) {
                srcInp.value = saved();
                forget();
                failure = '更新源已改变，请重新检查。';
            }
        } catch (e) {
            if (!current(id)) return;
            forget();
            failure = action + '失败：' + String(e?.message ?? e);
            errorToast(e);
        } finally {
            if (current(id)) {
                if (busy !== '等待退出') busy = '';
                paintUpdater();
            }
        }
    }

    const paintUpdater = () => {
        const disk = updState.diskVersion || '未读到';
        const running = updState.version || S.boot.version || '未知';
        const host = updState.hostVersion;
        const windows = S.boot.platform === 'win32';
        const aligned = !!updState.diskVersion && disk === running && running === S.boot.version;
        const lc = updState.lastCheck, dl = updState.downloaded;
        versionInfo.textContent = [
            '运行中 ' + running, '磁盘业务包 ' + disk,
            '磁盘 EXE 的 Windows 宿主产品版本 ' + (host || '未知') +
                (host && host !== running ? '（与运行版本不同，宿主与业务包独立显示）' : '') +
                (host ? '，仅代表磁盘文件，不代表当前进程已加载该版本'
                    : windows ? '（无法读取。请检查 EXE 读取权限和 Windows 版本查询，重新打开本页。安装包版本仍须单独核验）' : ''),
            '更新源上次检查 ' + (lc?.latestVersion || '未知'),
            dl ? '已下载 ' + dl.version + (dl.verified === true ? '（下载时已校验）' : '（未校验）') : '未记录已下载的安装包',
            aligned ? '' : !updState.diskVersion ? '磁盘版本未知，暂停自动安装，请先核对程序目录'
                : updState.diskPending === disk ? '磁盘有新版，暂停自动安装，请保存工作并重启后核对'
                : '运行与磁盘版本不一致，暂停自动安装，请先核对目录，勿直接重启',
        ].filter(Boolean).join(' · ');

        const id = revision;
        const button = (label, action, primary = false) => h('button', {
            class: 'btn sm' + (primary ? ' primary' : ''),
            onclick: () => {
                if (!current(id)) return;
                if (action === '检查' && !source()) {
                    toast('请先填写更新源（GitHub owner/repo 或 latest.json URL）');
                    srcInp.focus();
                    return;
                }
                return run(action);
            },
        }, label);
        const status = (title, detail = '', tone = '') => {
            statusBadge.className = 'dfir-pill ' + tone;
            statusBadge.textContent = title;
            statusDesc.textContent = detail;
        };
        notesBox.textContent = lc?.notes || '';
        notesBox.hidden = !lc?.notes;
        progWrap.hidden = busy !== '下载';
        srcInp.disabled = !!busy && !(busy === '检查' && source() === saved()) && busy !== '下载';
        saveBtn.disabled = !!busy;
        officialBtn.disabled = !!busy;
        officialBtn.hidden = source() === 'tools-web/JANUS' && saved() === 'tools-web/JANUS';
        actBar.replaceChildren();
        if (busy) {
            status(busy === '等待退出' ? '安装程序已启动' : busy + '中…');
            if (busy === '下载') actBar.append(button('取消下载', '取消'));
            return;
        }
        actBar.append(button('立即检查更新', '检查'));
        if (failure) return status('请重新检查', failure, 'bad');
        if (source() !== saved()) return status('更新源已编辑', '检查时会保存新来源。原来源的安装操作已停用。');
        if (!lc) return status(saved() ? '待检查' : '未配置更新源', '填写可信的 GitHub 仓库或 latest.json 地址后检查更新。');
        if (!lc.latestVersion) return status('更新源版本未知', '请核对发布信息并重新检查。', 'warn');
        if (!lc.hasUpdate) {
            if (aligned && lc.latestVersion === running) {
                if (windows && host !== running)
                    return status(host ? '业务版本一致，宿主版本不同' : '业务版本一致，宿主版本未知', host
                        ? '磁盘 EXE 与业务包版本不同，请核对安装目录。'
                        : '未能读取磁盘 EXE 版本，不能确认整套程序的版本。', 'warn');
                return status('与更新源版本相同', '上次检查时，运行版本和磁盘业务包均与更新源一致。', 'ok');
            }
            return status('未发现更高版本', '请核对上方版本。更新源可能落后于运行版本，不自动降级。', 'warn');
        }
        if (!lc.selectionId || !lc.downloadUrl)
            return status('发布信息不完整', '请重新检查更新源。', 'warn');
        const hash = String(lc.sha256 || '').toLowerCase();
        const checked = dl?.verified === true && dl.selectionId === lc.selectionId && dl.version === lc.latestVersion
            && /^[a-f0-9]{64}$/.test(hash) && dl.sha256?.toLowerCase() === hash && (!lc.size || dl.size === lc.size);
        if (checked) {
            status('下载时已核对 SHA-256', aligned ? '尚未安装。安装前将再次核验文件，请先保存工作。' : '尚未安装。请先核对运行和磁盘版本。', aligned ? 'ok' : 'warn');
            if (aligned) actBar.append(button('立即升级到 v' + dl.version + ' 并重启', '安装', true));
            return;
        }
        if (dl) status(dl.verified ? '下载记录与发布信息不符' : '已下载，未校验', '不能自动安装。请核对来源和 SHA-256 后重新检查。', 'warn');
        else status('发现新版 v' + lc.latestVersion, '来源：' + (lc.sourceLabel || saved()) + (hash ? ' · SHA-256 ' + hash : ' · 未提供 SHA-256，不能自动安装。'), 'warn');
        actBar.append(button((hash ? '下载并校验 v' : '仅下载 v') + lc.latestVersion, '下载', true));
    };

    srcInp.addEventListener('input', () => {
        if (busy === '下载') void call('update.cancel', updState.lastCheck.selectionId).catch(errorToast);
        revision++;
        busy = failure = '';
        forget();
        paintUpdater();
    });
    const unsubUpd = onEvent(ev => {
        if (disposed) return;
        if (ev?.type === 'update-ready' || ev?.type === 'remote-update-available') {
            if ((!busy || busy === '刷新') && source() === saved()) void run('刷新');
            return;
        }
        if (ev?.type !== 'update-progress' || busy !== '下载' || ev.selectionId !== updState.lastCheck?.selectionId
            || ev.version !== updState.lastCheck?.latestVersion) return;
        const pct = Math.max(0, Math.min(100, Number(ev.percent) || 0));
        progPct.textContent = progFill.style.width = pct + '%';
        if (ev.message) progMsg.textContent = ev.message;
    });
    paintUpdater();

    const updaterCard = group(
        h('div', { class: 'row', style: 'flex-direction:column;align-items:stretch;gap:10px;padding:14px 16px' },
            h('div', { style: 'display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap' },
                h('div', null,
                    h('b', null, '自动在线更新中心', statusBadge),
                    statusDesc),
                h('label', { class: 'chk', style: 'font-size:12.5px' },
                    h('input', {
                        type: 'checkbox',
                        checked: updState.autoCheckUpdate !== false,
                        onchange: async (e) => {
                            S.prefs = await call('prefs.set', { autoCheckUpdate: e.target.checked });
                            toast(e.target.checked ? '已开启启动时自动检查更新' : '已关闭启动时自动检查更新');
                        },
                    }),
                    '启动时自动检查')),
            h('div', { style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap' },
                srcInp, saveBtn, officialBtn),
            notesBox,
            progWrap,
            actBar,
            h('details', { class: 'sw-manual-details', style: 'margin-top:2px' },
                h('summary', null, icon('info'), '给分发者：如何让所有下载过安装包的人自动收到更新？（3 步）'),
                h('div', { class: 'field-hint', style: 'padding:8px 2px 2px;line-height:1.65' },
                    '1. 官方安装包默认已内置更新源 ', h('code', null, 'tools-web/JANUS'), '（也可在构建时用 ', h('code', null, 'build-installer.ps1 -UpdateSource "owner/repo"'), ' 或自定义 ', h('code', null, 'latest.json'), ' 覆盖）。', h('br'),
                    '2. 构建完成后把生成的单一全量安装包 ', h('code', null, 'JANUS-Setup.exe'), '、', h('code', null, 'JANUS-Setup.exe.sha256'), ' 和 ', h('code', null, 'latest.json'), ' 上传到 GitHub Release 或任意静态对象存储（R2 / OSS / Nginx）。', h('br'),
                    '3. 启动 8 秒后自动静默检查（GitHub API 限流时自动降级直读 ', h('code', null, 'latest.json'), '），有新版将在左下角弹出提示；下载与安装前均做完整 SHA-256 与 Windows 版本双重核验。'))));

    append(el, [
        h('div', { style: 'display:flex; gap:12px; align-items:center; margin:4px 0 6px' }, logo(), h('h1', { style: 'margin:0' }, `JANUS ${S.boot.version}`)),
        h('p', { class: 'lead' }, '本地与联网模型的桌面工作台。'),
        versionInfo,
        updaterCard,
        draftExportControls(),
        ...section('版本记录与目录空间'),
        releaseHistory(),
        group(row('行动复核', '查看历史操作和验证记录。', h('button', { class: 'btn sm', onclick: () => openSettings('audit') }, '打开行动复核'))),
        ...section('小技巧'),
        group(row('@ 和 /', '输入 @ 引用文件，/ 打开命令（/team 组建多智能体团队，/ralph 迭代纠错，/trajectory 轨迹回放，/init 生成项目说明，/review 审查改动）'), row('截图和文件', '直接粘贴截图，或把文件拖进输入框'), row('回滚和分叉', '每条你发的消息上都有「编辑并重发」「回滚到这里」「分叉」「压缩到这里」'), row('目标模式', '输入 /goal 设定完成条件（可以带检查命令），JANUS 每轮结束检查，没达成就自动接着做'), row('计划模式', '复杂改动先切到「计划模式」让它出方案，满意了再批准执行'), row('检查网页', '做前端时可以说“打开 localhost:3000 看看效果”，JANUS 会用内置浏览器打开、点击、截图、看控制台报错'), row('项目说明', '在项目根目录放 SOLO.md（或 AGENTS.md / DEEPSEEK.md）写上构建命令和约定，JANUS 每次都会读'), row('命令行', '同一份会话数据和命令行版 solo 共用：命令行里 solo -c 可以接着聊；solo --ssh 服务器:目录 在服务器上工作')),
        ...section('数据'),
        group(row('数据目录', S.boot.dataDir, h('button', { class: 'btn sm', onclick: () => void call('shell.open', S.boot.dataDir) }, '打开'))),
    ]);
    return () => { disposed = true; unsubUpd?.(); };
}
// ───────────────────────── 电子取证与检材分析 ─────────────────────────
async function forensicsPage(el) {
    const loc = currentLoc();
    const localCwd = loc && !isRemote(loc) ? loc : '';
    let state = await call('forensics.status', localCwd);
    const chainBox = h('div', { class: 'group diag dfir-chain' });
    const missingBox = h('div', { class: 'dfir-missing-wrap' });
    const scanDirsBox = h('div', { class: 'dfir-dirs' });
    const indexListBox = h('div', { class: 'group' });
    const searchOut = h('div', { class: 'dfir-search-out' });
    const ecoBox = h('div', { class: 'group' });
    const mountsBox = h('div', { class: 'group' });
    const toolsBox = h('div', { class: 'group' });
    const toolInputs = new Map();

    const dirSourceLabel = (src) => src === 'config' ? '已保存' : src === 'goldeneyes-mount' ? '火眼挂载' : src === 'goldeneyes-db' ? '火眼案件' : '自动发现';

    const paintAll = (st) => {
        state = st;
        paintChain(st.chain);
        paintMissing(st.chain);
        paintScanDirs(st.chain?.scanDirs, st.config);
        paintIndexes(st.chain?.indexes);
        paintEcosystem(st.chain?.ecosystem);
        paintMounts(st.mounts);
        paintTools(st.tools);
    };

    const reloadAll = async () => {
        const st = await call('forensics.status', localCwd);
        paintAll(st);
        return st;
    };

    const paintChain = (chain) => {
        const list = chain?.checks ?? [];
        chainBox.replaceChildren(...list.map(c => h('div', { class: 'd' },
            h('span', { class: c.ok ? 'ok' : 'bad' }, icon(c.ok ? 'check' : 'alert')),
            h('span', { class: 'n' }, c.label),
            h('span', { class: 't' }, c.detail))));
    };

    const paintMissing = (chain) => {
        const missing = chain?.missingTools ?? [];
        if (!missing.length) {
            missingBox.replaceChildren();
            return;
        }
        const coreMissing = missing.filter(m => m.tier === 'core');
        missingBox.replaceChildren(
            h('div', { class: 'dfir-missing-card' },
                h('div', { class: 'dfir-missing-head' },
                    h('span', { class: 'dfir-missing-title' },
                        icon('info'),
                        h('b', null, `缺失环境检测与官方下载指引（${missing.length} 项未检测到${coreMissing.length ? `，含 ${coreMissing.length} 项推荐工具` : ''}）`)),
                    h('small', null, '安装到任意电脑时会自动检测缺失项；按需下载安装后点「一键自动探测并配置」即可识别')),
                h('div', { class: 'dfir-missing-grid' },
                    ...missing.map(mt => h('div', { class: 'dfir-missing-item' },
                        h('div', { class: 'dfir-mi-top' },
                            h('b', null, mt.label),
                            h('span', { class: `dfir-pill ${mt.tier === 'core' ? 'warn' : ''}` }, mt.tier === 'core' ? '推荐' : '按需')),
                        h('div', { class: 'dfir-mi-hint' }, mt.installHint || mt.hint),
                        h('div', { class: 'dfir-mi-foot' },
                            mt.downloadUrl ? h('button', { class: 'btn sm', onclick: () => void call('shell.external', mt.downloadUrl) }, icon('external'), mt.downloadLabel || '官网下载') : null))))));
    };

    const buildForDir = async (dir) => {
        if (!dir) return;
        try {
            toast(`正在为 ${shortPath(dir)} 构建检材检索库…`);
            const res = await call('forensics.buildIndex', dir);
            await reloadAll();
            toast(`建库完成：${res.manifest.counts.records} 条记录 · ${res.manifest.counts.entities} 个实体（已同步跨案库）`);
        }
        catch (e) { errorToast(e); }
    };

    const paintScanDirs = (scanDirs, cfg) => {
        const list = scanDirs ?? [];
        const savedSet = new Set((cfg?.indexDirs ?? []).map(d => d.toLowerCase()));
        const chips = list.map(d => {
            const isSaved = savedSet.has(d.path.toLowerCase());
            return h('div', { class: 'dfir-dir-chip' },
                h('span', { class: 'dfir-dir-path mono', title: d.path, onclick: () => void call('shell.open', d.path) }, d.path),
                h('span', { class: 'dfir-dir-tag' }, dirSourceLabel(d.source)),
                h('button', { class: 'dfir-dir-act', title: '为此目录建立或更新检材检索库', onclick: () => void buildForDir(d.path) }, '建库'),
                isSaved ? h('button', { class: 'dfir-dir-rm', title: '从默认扫描目录移除', onclick: async () => {
                    const nextDirs = (state.config?.indexDirs ?? []).filter(x => x.toLowerCase() !== d.path.toLowerCase());
                    await call('forensics.saveTools', { indexDirs: nextDirs });
                    await reloadAll();
                    toast('已移除扫描目录');
                } }, '×') : null);
        });
        const addBtn = h('button', { class: 'btn sm', onclick: async () => {
            const dir = await call('forensics.pickDir', '选择要加入扫描列表的检材 / 案件目录').catch(errorToast);
            if (!dir) return;
            const nextDirs = [...(state.config?.indexDirs ?? []), dir];
            await call('forensics.saveTools', { indexDirs: nextDirs });
            await reloadAll();
            toast(`已添加扫描目录：${shortPath(dir)}`);
        } }, icon('plus'), '添加扫描目录');
        scanDirsBox.replaceChildren(
            h('div', { class: 'dfir-dirs-head' },
                h('span', null, `默认扫描目录（${list.length} 个）· 点击路径可打开文件夹，点「建库」即可只读生成 .solo-index`),
                addBtn),
            h('div', { class: 'dfir-dirs-list' },
                ...(chips.length ? chips : [h('span', { class: 'dfir-dirs-empty' }, '暂无预设目录，可点右侧「添加扫描目录」指向你的检材总目录（如 E:\\forensic 或火眼案件目录）。')])));
    };

    const paintIndexes = (indexes) => {
        if (!indexes?.length) {
            indexListBox.replaceChildren(h('div', { class: 'empty', style: 'padding: 14px 16px' }, '尚未在扫描目录中发现已构建的检材检索库（.solo-index）。点击上方目录的「建库」或顶部「新建 / 更新检材库…」即可只读建库。'));
            return;
        }
        indexListBox.replaceChildren(...indexes.map(ix => {
            const qInput = h('input', { class: 'input', placeholder: '快速检索该检材库关键词…', style: 'width:180px; height:28px' });
            const runSearch = async () => {
                const q = qInput.value.trim();
                if (!q) return;
                try {
                    const r = await call('forensics.searchIndex', ix.dbPath, q);
                    searchOut.replaceChildren(h('div', { class: 'dfir-res-head' }, `${ix.caseName} · 引擎 ${r.engine} · 命中 ${r.count} 条`),
                        ...(r.rows.length ? r.rows.slice(0, 8).map(row => h('div', { class: 'dfir-res-row' },
                            h('b', null, `#${row.id} [${row.app}/${row.category}]`),
                            h('span', null, String(row.snippet || '').slice(0, 140)))) : [h('div', { class: 'dfir-res-row muted' }, '没有匹配的记录')]));
                }
                catch (e) { errorToast(e); }
            };
            qInput.addEventListener('keydown', e => { if (e.key === 'Enter') void runSearch(); });
            return h('div', { class: 'item-row' },
                icon('search'),
                h('div', { class: 'body' },
                    h('b', null, ix.caseName, ix.caseNumber ? h('span', { class: 'badge' }, ix.caseNumber) : null),
                    h('small', null, `记录 ${ix.records} · 实体 ${ix.entities} · 检材 ${ix.evidences} · ${ix.caseDir}`)),
                qInput,
                h('button', { class: 'btn sm', onclick: () => void runSearch() }, '检索'),
                h('button', { class: 'btn sm ghost', onclick: () => void call('shell.open', ix.caseDir) }, '打开'));
        }));
    };

    const paintEcosystem = (eco) => {
        const items = eco?.items ?? [];
        const statusMeta = (s) => s === 'ok' ? ['ok', '已就绪'] : s === 'partial' ? ['warn', '部分就绪'] : s === 'missing' ? ['bad', '未安装'] : ['', '按需可选'];
        ecoBox.replaceChildren(...items.map(it => {
            const [cls, txt] = statusMeta(it.status);
            return h('div', { class: 'item-row dfir-eco-row' },
                h('div', { class: 'body' },
                    h('b', null, it.label, h('span', { class: `dfir-pill ${cls}` }, txt)),
                    h('small', { class: 'dfir-eco-sum' }, it.summary),
                    h('div', { class: 'dfir-eco-guide' }, `配置说明：${it.guide}`)),
                h('div', { class: 'dfir-eco-acts' },
                    it.configurableKey ? h('button', { class: 'btn sm', onclick: async () => {
                        const p = await call('forensics.pickFile', `选择 ${it.label} 可执行文件`).catch(errorToast);
                        if (!p) return;
                        await call('forensics.saveTools', { ecosystem: { [it.configurableKey]: p } });
                        await reloadAll();
                        toast(`已配置 ${it.label}`);
                    } }, '指定路径…') : null,
                    it.downloadUrl ? h('button', { class: 'btn sm ghost', onclick: () => void call('shell.external', it.downloadUrl) }, icon('external'), it.downloadLabel || '官网') : null));
        }));
    };

    const paintMounts = (mStatus) => {
        const list = mStatus?.mounts ?? [];
        if (!list.length) {
            mountsBox.replaceChildren(h('div', { class: 'empty', style: 'padding: 14px 16px' }, mStatus?.cliReady
                ? `LovelyCarve CLI 就绪（默认空闲盘符 ${mStatus.defaultMountPoint}）。点击上方「挂载取证镜像…」选择 E01/DD/RAW/VMDK/VHDX。`
                : '当前无活跃镜像挂载。配置 lovelycarve-cli.exe 后可一键把 E01/RAW/VMDK 挂为只读盘符；未配置时 AI 仍可直接调用内置 Disk 工具免挂载读取镜像。'));
            return;
        }
        mountsBox.replaceChildren(...list.map(m => h('div', { class: 'item-row' },
            icon('folder'),
            h('div', { class: 'body' },
                h('b', null, `${m.mountPoint}  ·  ${m.imageName}`, h('span', { class: 'badge' }, `分区 #${m.partition}`)),
                h('small', null, m.imagePath)),
            h('button', { class: 'btn sm', onclick: () => void call('shell.open', `${m.mountPoint}\\`) }, '打开盘符'),
            h('button', { class: 'btn sm ghost', onclick: async () => {
                const res = await call('forensics.unmountImage', m.id).catch(errorToast);
                if (res?.status) paintMounts(res.status);
                toast(`已卸载 ${m.mountPoint}`);
            } }, '卸载'))));
    };

    const paintTools = (tools) => {
        toolInputs.clear();
        toolsBox.replaceChildren(...tools.map(t => {
            const inp = h('input', { class: 'input mono', value: t.configured || '', placeholder: t.found ? `自动识别：${t.path}` : `未检测到（$${t.env}）`, style: 'width:240px' });
            toolInputs.set(t.id, inp);
            const pillText = t.found
                ? (t.source === 'config' ? '已配置' : t.source === 'auto' ? '自动识别' : t.source === 'env' ? '环境变量' : 'PATH 就绪')
                : t.stale ? '路径失效' : '未安装';
            const pill = h('span', { class: `dfir-pill ${t.found ? 'ok' : t.stale ? 'bad' : ''}` }, pillText);
            return h('div', { class: 'item-row dfir-tool-row' },
                h('div', { class: 'body' },
                    h('b', null, t.label, pill),
                    h('small', null, `${t.hint}（$${t.env}）`)),
                inp,
                h('button', { class: 'btn sm ghost', onclick: async () => {
                    const p = await call('forensics.pickFile', `选择 ${t.label}`).catch(errorToast);
                    if (p) inp.value = p;
                } }, '选择…'),
                !t.found && t.downloadUrl ? h('button', { class: 'btn sm ghost', title: `打开 ${t.downloadLabel || '官网'} 下载`, onclick: () => void call('shell.external', t.downloadUrl) }, icon('external'), '官网') : null);
        }));
    };

    paintAll(state);

    const autoDetectBtn = h('button', { class: 'btn', onclick: async () => {
        autoDetectBtn.disabled = true;
        try {
            const res = await call('forensics.autoDetect', localCwd);
            paintAll({ tools: res.tools, config: res.config, chain: res.chain, mounts: res.mounts });
            const ready = res.chain.readyTools;
            const total = res.chain.totalTools;
            const miss = res.chain.missingTools?.length ?? 0;
            toast(`扫描完成：${ready}/${total} 项工具就绪（本次新增 ${res.addedTools.length} 项工具、${res.addedDirs.length} 个目录${miss ? `；另有 ${miss} 项可点「工具与环境」安装` : ''}）`);
        }
        catch (e) { errorToast(e); }
        finally { autoDetectBtn.disabled = false; }
    } }, icon('spark'), '一键自动探测');
    const oneClickInstallBtn = h('button', { class: 'btn primary', onclick: () => void openToolSetupWizard({ domain: 'forensics', onComplete: () => void reloadAll() }) }, icon('zap'), '工具与环境…');

    const buildIndexBtn = h('button', { class: 'btn', onclick: async () => {
        const dir = await call('forensics.pickDir', '选择要建库的检材 / 导出目录').catch(errorToast);
        if (!dir) return;
        buildIndexBtn.disabled = true;
        try { await buildForDir(dir); }
        finally { buildIndexBtn.disabled = false; }
    } }, icon('plus'), '新建 / 更新检材库…');

    const mountBtn = h('button', { class: 'btn', onclick: async () => {
        const img = await call('forensics.pickFile', '选择取证镜像（E01 / DD / RAW / VMDK / VHDX / ISO）', [{ name: '取证镜像', extensions: ['e01', 'dd', 'raw', 'img', 'bin', 'vmdk', 'vhdx', 'vhd', 'qcow2', 'iso'] }]).catch(errorToast);
        if (!img) return;
        try {
            toast('正在用 LovelyCarve 解析镜像分区表…');
            const info = await call('forensics.inspectImage', img);
            const partSummary = info.partitions.length
                ? info.partitions.map(p => `#${p.index}: ${p.label} ${p.fileSystem}`).join('\n')
                : '未解析出多分区（默认尝试分区 0）';
            const partStr = await promptDialog({
                title: `挂载镜像：${info.name}`,
                message: `可用分区：\n${partSummary}\n\n请输入要只读挂载的分区编号：`,
                value: String(info.partitions[0]?.index ?? 0),
                ok: '挂载为只读盘',
            });
            if (partStr == null) return;
            const rec = await call('forensics.mountImage', { imagePath: img, partition: Number(partStr) || 0 });
            await reloadAll();
            toast(`已只读挂载到 ${rec.mountPoint}`);
        }
        catch (e) { errorToast(e); }
    } }, icon('folder'), '挂载取证镜像…');

    let cfg = await refreshConfig();
    const dfirMcpBox = h('div', { class: 'group' });
    const paintDfirMcp = () => {
        dfirMcpBox.replaceChildren(...FORENSICS_MCP_LINKS.map(m => {
            const b = m.builtin ? cfg.builtinMcp?.find(x => x.name === m.name) : null;
            const added = m.builtin ? Boolean(b?.enabled) : Boolean(cfg.mcpServers?.[m.name]);
            return h('div', { class: 'item-row dfir-eco-row' },
                h('div', { class: 'body' },
                    h('b', null, m.label, h('span', { class: `dfir-pill ${added ? 'ok' : ''}` }, added ? '已启用' : m.builtin ? '未开启' : '未添加')),
                    h('small', { class: 'dfir-eco-sum' }, m.desc)),
                h('div', { class: 'dfir-eco-acts' },
                    m.url ? h('button', { class: 'btn sm ghost', onclick: () => void call('shell.external', m.url) }, icon('external'), '官网') : null,
                    m.builtin && b
                        ? toggle(b.enabled, async (v) => {
                            await save({ builtinMcp: { [b.name]: { enabled: v } } }, true);
                            cfg = await refreshConfig();
                            paintDfirMcp();
                            toast(v ? `已启用 ${b.label}` : `已停用 ${b.label}`);
                        })
                        : h('button', { class: 'btn sm', onclick: () => openSettings('mcp') }, added ? '去管理' : '去添加')));
        }));
    };
    paintDfirMcp();
    const dfirEcoLinksBox = h('div', { class: 'group' }, ...FORENSICS_ECOSYSTEM_LINKS.map(r => h('div', { class: 'item-row dfir-eco-row' },
        h('div', { class: 'body' },
            h('b', null, r.label),
            h('small', { class: 'dfir-eco-sum' }, r.desc)),
        h('div', { class: 'dfir-eco-acts' },
            h('button', { class: 'btn sm ghost', onclick: () => void call('shell.external', r.url) }, icon('external'), '官网')))));
    const isDfirMode = (S.prefs?.workspaceMode || 'work') !== 'chat' && S.prefs?.workDomain === 'forensics';
    const wbCard = group(
        h('div', { class: 'row', style: 'flex-direction:column;align-items:stretch;gap:8px;padding:12px 14px' },
            h('div', { style: 'display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap' },
                h('div', null,
                    h('b', null, '🛡️ 原始检材只读写保护护栏（Write-Blocker）', h('span', { class: `dfir-pill ${isDfirMode ? 'ok' : 'warn'}` }, isDfirMode ? '已生效' : '未切入取证模式')),
                    h('div', { class: 'field-hint', style: 'margin:3px 0 0' }, '切入「Work · 取证模式」后，即使在跳过权限模式下也会自动拦下对 .e01/.pcapng/.evtx/.sqlite/原始检材目录的直接覆写与破坏性 Shell 命令。')),
                !isDfirMode ? h('button', { class: 'btn sm primary', onclick: async () => {
                    S.prefs = await call('prefs.set', { workspaceMode: 'work', workDomain: 'forensics' });
                    document.documentElement.dataset.wmode = 'work';
                    document.documentElement.dataset.wdomain = 'forensics';
                    emit('prefs');
                    toast('已切换到 Work · 电子取证模式（只读写保护护栏已生效）');
                    openSettings('forensics');
                } }, icon('shield-check'), '启用取证模式') : null)));

    const cocWrap = h('div', { class: 'group' });
    const paintCoc = async (verifyNow = false) => {
        const view = await readCustodyView(call, localCwd, verifyNow);
        const { rows: exhibits, tone: badgeCls, label: badgeTxt } = view;
        cocWrap.replaceChildren(
            h('div', { class: 'row', style: 'flex-direction:column;align-items:stretch;gap:8px;padding:12px 14px' },
                h('div', { style: 'display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap' },
                    h('div', null,
                        h('b', null, '🔐 ISO/IEC 27037 证据保管链（Chain of Custody）', h('span', { class: `dfir-pill ${badgeCls}` }, badgeTxt)),
                        h('div', { class: 'field-hint', style: 'margin:3px 0 0' }, view.detail || '流式记录原始检材初始 SHA-256、UTC 获取时间与经手人角色（DEFR/DES），分析前后随时二次哈希复验防篡改；Agent 亦可通过 ForensicsIndex(coc_add/coc_verify/coc_report) 自动登记。')),
                    h('div', { style: 'display:flex;gap:6px;flex-wrap:wrap' },
                        h('button', { class: 'btn sm primary', disabled: !view.canRegister, onclick: async () => {
                            if (!view.canRegister) return;
                            const fp = await call('forensics.pickFile', '选择要登记 SHA-256 保管链的原始检材').catch(errorToast);
                            if (!fp) return;
                            try {
                                const r = await call('forensics.cocAdd', { caseDir: localCwd, filePath: fp });
                                toast(`已登记 ${r.exhibit.exhibitId}（SHA-256 ${r.exhibit.acquisitionSha256.slice(0, 12)}…）`);
                                await paintCoc(false);
                            }
                            catch (e) { errorToast(e); }
                        } }, icon('plus'), '登记原始检材'),
                        h('button', { class: 'btn sm', onclick: async () => {
                            const status = await paintCoc(true);
                            toast(status.label, status.tone === 'bad' ? 'error' : 'info');
                        } }, icon('shield-check'), '二次哈希复验'))),
                exhibits.length
                    ? h('div', { class: 'aud-list' }, ...exhibits.slice(-6).map(item => {
                        const sha = item.acquisitionSha256 || item.expectedSha256 || '';
                        const st = item.status || ((item.events || []).at(-1)?.intact === false ? '上次核验异常' : '已登记');
                        const stCls = st === 'VERIFIED' ? 'ok' : st === '已登记' ? '' : 'bad';
                        return h('div', { class: 'aud-row' },
                            h('span', { class: 'aud-tool mono' }, item.exhibitId || '-'),
                            h('span', { class: `dfir-pill ${stCls}` }, st),
                            h('span', { class: 'aud-sum mono', title: item.filePath }, `${item.name} · ${sha.slice(0, 16)}…`));
                    }))
                    : null));
        return view;
    };
    await paintCoc(false);

    append(el, [
        ...title('电子取证与检材分析', '遵循 ISO/IEC 27037 与 SANS DFIR 规范：内置原生 SQLite FTS5 检材检索库与跨案碰撞、加密证据保管链（Chain of Custody）、手机取证速查（MobileForensics）、EZTools / Velociraptor / TSK / Plaso 等 30 项工具自动探测、只读镜像挂载与 Write-Blocker 写保护护栏。'),
        wbCard,
        cocWrap,
        ...section('链路体检与环境自动检测', '启动或在任意新电脑安装后均可一键扫描本机已安装的取证软件与火眼案件目录，并提示缺失项及官网下载地址。'),
        chainBox,
        h('div', { style: 'margin-top:10px; display:flex; gap:8px; flex-wrap:wrap' },
            oneClickInstallBtn,
            autoDetectBtn,
            h('button', { class: 'btn', onclick: async () => {
                const st = await reloadAll();
                toast(`链路体检完成：${st.chain.readyTools}/${st.chain.totalTools} 项工具就绪`);
            } }, icon('refresh'), '重新体检'),
            buildIndexBtn,
            mountBtn),
        missingBox,
        ...section('检材检索库（.solo-index）', '一般指向存放检材的目录（火眼案件导出目录、手机/磁盘提取目录或取证比武题库总目录）。JANUS 只读扫描检材并在其中生成 .solo-index/case-index.db，供 AI 秒级检索与跨案实体碰撞。'),
        scanDirsBox,
        indexListBox,
        searchOut,
        ...section('生态对接与镜像挂载', '自动探测弘连火眼/取证大师、Dokan 驱动 + LovelyCarve 只读盘符挂载、WSL 子系统、美亚 MYOS 与 WorkBuddy / 星睿连接器；每项均附触发检测的配置条件与官网入口。'),
        ecoBox,
        mountsBox,
        ...section(`外部取证工具路径（${state.tools.length} 项）`, '解析顺序：此处显式路径 → 环境变量（$SOLO_TOOL_*）→ PATH → 本机标准目录自动识别；已就绪工具自动注入本机 Shell 会话，未安装项可点右侧「官网」下载。'),
        toolsBox,
        h('div', { style: 'margin-top:12px; display:flex; gap:8px' },
            h('button', { class: 'btn primary', onclick: async () => {
                const patch = {};
                for (const [id, inp] of toolInputs)
                    patch[id] = inp.value.trim();
                try {
                    await call('forensics.saveTools', { tools: patch });
                    await reloadAll();
                    toast('已保存取证工具路径（新命令立即生效）');
                }
                catch (e) { errorToast(e); }
            } }, '保存工具路径')),
        ...section('Work · 电子取证 MCP 映射与官网', '本地优先的 DFIR MCP 协作生态：内置取证与 SQLite 只读 MCP 可直接一键开关，外置 Winforensics / Velociraptor MCP 支持跳转添加。'),
        dfirMcpBox,
        ...section('2026 取证核心开源生态直链', 'Eric Zimmerman EZTools、Autopsy、Plaso 超级时间线与 CyberChef 官方网站直达。'),
        dfirEcoLinksBox,
    ]);
}
// ───────────────────────── Work · 攻防安全 & Chat · 效率工具箱 ─────────────────────────
async function renderToolboxModulePage(el, opts) {
    const loc = currentLoc();
    let status = await call('tools.domainStatus', opts.domain);
    let cfg = await refreshConfig();
    let skillsAll = await call('skills.list', loc).catch(() => []);
    const summaryBox = h('div', { class: 'group diag dfir-chain' });
    const missingBox = h('div', { class: 'dfir-missing-wrap' });
    const toolsBox = h('div', { class: 'group' });
    const mcpBox = h('div', { class: 'group' });
    const skillsBox = h('div', { class: 'group' });
    const extraBox = h('div', { class: 'group' });
    const toolInputs = new Map();

    const paintSummary = () => {
        const mappedSkills = skillsAll.filter(opts.skillFilter);
        const enabledSkills = mappedSkills.filter(s => s.enabled).length;
        const rows = [
            {
                ok: status.readyCount > 0,
                label: opts.toolMetricLabel,
                detail: `${status.readyCount}/${status.totalCount} 项就绪${status.readyCount ? `：${status.tools.filter(t => t.found).map(t => t.id).join(', ')}` : '（可点「一键自动探测并配置」或从下方官网下载）'}${status.missingTools.length ? ` · 缺 ${status.missingTools.length} 项` : ''}`,
            },
            {
                ok: enabledSkills > 0,
                label: '配套 Skills 映射',
                detail: `已启用 ${enabledSkills}/${mappedSkills.length} 个专属技能（${mappedSkills.slice(0, 5).map(s => s.label || s.name).join('、')}${mappedSkills.length > 5 ? '…' : ''}）`,
            },
        ];
        if (opts.mcpLinks?.length) {
            const readyMcp = opts.mcpLinks.filter(m => m.builtin ? (cfg.builtinMcp?.find(b => b.name === m.name)?.enabled) : Boolean(cfg.mcpServers?.[m.name])).length;
            rows.push({
                ok: readyMcp > 0,
                label: '配套 MCP 映射',
                detail: `已启用 / 添加 ${readyMcp}/${opts.mcpLinks.length} 项推荐 MCP（下方可一键开关内置项或跳转添加外置项）`,
            });
        }
        summaryBox.replaceChildren(...rows.map(r => h('div', { class: 'd' },
            h('span', { class: r.ok ? 'ok' : 'bad' }, icon(r.ok ? 'check' : 'alert')),
            h('span', { class: 'n' }, r.label),
            h('span', { class: 't' }, r.detail))));
    };

    const paintMissing = () => {
        const missing = status.missingTools ?? [];
        if (!missing.length) {
            missingBox.replaceChildren();
            return;
        }
        missingBox.replaceChildren(
            h('div', { class: 'dfir-missing-card' },
                h('div', { class: 'dfir-missing-head' },
                    h('span', { class: 'dfir-missing-title' },
                        icon('info'),
                        h('b', null, `缺失软件检测与官方下载指引（${missing.length} 项未检测到）`)),
                    h('small', null, '在新电脑上会自动扫描缺失项；通过官网下载解压后点「一键自动探测并配置」即可识别')),
                h('div', { class: 'dfir-missing-grid' },
                    ...missing.map(mt => h('div', { class: 'dfir-missing-item' },
                        h('div', { class: 'dfir-mi-top' },
                            h('b', null, mt.label),
                            h('span', { class: `dfir-pill ${mt.tier === 'core' ? 'warn' : ''}` }, mt.tier === 'core' ? '推荐' : '按需')),
                        h('div', { class: 'dfir-mi-hint' }, mt.installHint || mt.hint),
                        h('div', { class: 'dfir-mi-foot' },
                            mt.downloadUrl ? h('button', { class: 'btn sm', onclick: () => void call('shell.external', mt.downloadUrl) }, icon('external'), mt.downloadLabel || '官网下载') : null))))));
    };

    const paintTools = () => {
        toolInputs.clear();
        toolsBox.replaceChildren(...(status.tools ?? []).map(t => {
            const inp = h('input', { class: 'input mono', value: t.configured || '', placeholder: t.found ? `自动识别：${t.path}` : `未检测到（$${t.env}）`, style: 'width:240px' });
            toolInputs.set(t.id, inp);
            const pillText = t.found
                ? (t.source === 'config' ? '已配置' : t.source === 'auto' ? '自动识别' : t.source === 'env' ? '环境变量' : 'PATH 就绪')
                : t.stale ? '路径失效' : '未安装';
            const pill = h('span', { class: `dfir-pill ${t.found ? 'ok' : t.stale ? 'bad' : ''}` }, pillText);
            return h('div', { class: 'item-row dfir-tool-row' },
                h('div', { class: 'body' },
                    h('b', null, t.label, pill),
                    h('small', null, `${t.hint}（$${t.env}）`)),
                inp,
                h('button', { class: 'btn sm ghost', onclick: async () => {
                    const p = await call('forensics.pickFile', `选择 ${t.label}`).catch(errorToast);
                    if (p) inp.value = p;
                } }, '选择…'),
                t.downloadUrl ? h('button', { class: 'btn sm ghost', title: `打开 ${t.downloadLabel || '官网'}`, onclick: () => void call('shell.external', t.downloadUrl) }, icon('external'), '官网') : null);
        }));
    };

    const paintMcp = () => {
        if (!opts.mcpLinks?.length) return;
        mcpBox.replaceChildren(...opts.mcpLinks.map(m => {
            const b = m.builtin ? cfg.builtinMcp?.find(x => x.name === m.name) : null;
            const added = m.builtin ? Boolean(b?.enabled) : Boolean(cfg.mcpServers?.[m.name]);
            return h('div', { class: 'item-row dfir-eco-row' },
                h('div', { class: 'body' },
                    h('b', null, m.label, h('span', { class: `dfir-pill ${added ? 'ok' : ''}` }, added ? '已启用' : m.builtin ? '未开启' : '未添加')),
                    h('small', { class: 'dfir-eco-sum' }, m.desc)),
                h('div', { class: 'dfir-eco-acts' },
                    m.url ? h('button', { class: 'btn sm ghost', onclick: () => void call('shell.external', m.url) }, icon('external'), '官网') : null,
                    m.builtin && b
                        ? toggle(b.enabled, async (v) => {
                            await save({ builtinMcp: { [b.name]: { enabled: v } } }, true);
                            cfg = await refreshConfig();
                            paintSummary();
                            paintMcp();
                            toast(v ? `已启用 ${b.label}` : `已停用 ${b.label}`);
                        })
                        : h('button', { class: 'btn sm', onclick: () => openSettings('mcp') }, added ? '去管理' : '去添加')));
        }));
    };

    const paintSkills = () => {
        const mapped = skillsAll.filter(opts.skillFilter);
        const disabled = new Set(cfg.disabledSkills ?? []);
        skillsBox.replaceChildren(...(mapped.length ? mapped.map(s => h('div', { class: `item-row skill-row ${s.enabled ? '' : 'off'}` },
            h('span', { class: 'skill-ic' }, icon('book')),
            h('div', { class: 'body' },
                h('b', null, s.label ?? s.name, h('code', { class: 'aname' }, `/${s.name}`)),
                h('small', { style: 'white-space:normal' }, s.description || '')),
            h('button', { class: 'btn sm ghost', onclick: () => void call('shell.open', s.path) }, '查看'),
            s.source === 'builtin' ? toggle(s.enabled, async (v) => {
                if (v) disabled.delete(s.name); else disabled.add(s.name);
                await save({ disabledSkills: [...disabled] }, true);
                cfg = await refreshConfig();
                skillsAll = await call('skills.list', loc).catch(() => []);
                paintSummary();
                paintSkills();
                toast(v ? `已启用 ${s.label ?? s.name}` : `已停用 ${s.label ?? s.name}`);
            }) : null)) : [h('div', { class: 'empty', style: 'padding: 14px 16px' }, '暂无匹配技能')]));
    };

    const paintExtra = () => {
        if (!opts.extraLinks?.length) return;
        extraBox.replaceChildren(...opts.extraLinks.map(r => h('div', { class: 'item-row dfir-eco-row' },
            h('div', { class: 'body' },
                h('b', null, r.label),
                h('small', { class: 'dfir-eco-sum' }, r.desc)),
            h('div', { class: 'dfir-eco-acts' },
                h('button', { class: 'btn sm ghost', onclick: () => void call('shell.external', r.url) }, icon('external'), '官网')))));
    };

    const paintAll = () => {
        paintSummary();
        paintMissing();
        paintTools();
        paintMcp();
        paintSkills();
        paintExtra();
    };

    const reloadAll = async () => {
        status = await call('tools.domainStatus', opts.domain);
        cfg = await refreshConfig();
        skillsAll = await call('skills.list', loc).catch(() => []);
        paintAll();
    };

    paintAll();

    const detectBtn = h('button', { class: 'btn', onclick: async () => {
        detectBtn.disabled = true;
        try {
            const res = await call('tools.autoDetect', opts.domain);
            status = res;
            paintAll();
            toast(`扫描完成：${res.readyCount}/${res.totalCount} 项工具就绪${res.missingTools.length ? `（另有 ${res.missingTools.length} 项可点「工具与环境」安装）` : ''}`);
        }
        catch (e) { errorToast(e); }
        finally { detectBtn.disabled = false; }
    } }, icon('spark'), '一键自动探测');
    const oneClickBtn = h('button', { class: 'btn primary', onclick: () => void openToolSetupWizard({ domain: opts.domain, onComplete: () => void reloadAll() }) }, icon('zap'), '工具与环境…');

    append(el, [
        ...title(opts.title, opts.lead),
        ...section('环境体检与一键适配', opts.summaryDesc),
        summaryBox,
        h('div', { style: 'margin-top:10px; display:flex; gap:8px; flex-wrap:wrap' },
            oneClickBtn,
            detectBtn,
            h('button', { class: 'btn', onclick: async () => { await reloadAll(); toast(`状态已刷新：${status.readyCount}/${status.totalCount} 项就绪`); } }, icon('refresh'), '重新检测')),
        missingBox,
        ...section(`${opts.toolsSectionTitle}（${status.totalCount} 项）`, '已就绪工具自动以 $SOLO_TOOL_* 注入本机 Shell 会话，本地模型与联网模型均可直接调用；未安装项可直接点右侧「官网」获取。'),
        toolsBox,
        h('div', { style: 'margin-top:12px; display:flex; gap:8px' },
            h('button', { class: 'btn primary', onclick: async () => {
                const patch = {};
                for (const [id, inp] of toolInputs)
                    patch[id] = inp.value.trim();
                try {
                    await call('forensics.saveTools', { tools: patch });
                    await reloadAll();
                    toast('已保存工具路径（新命令立即生效）');
                }
                catch (e) { errorToast(e); }
            } }, '保存工具路径')),
        ...(opts.mcpLinks?.length ? [...section(opts.mcpSectionTitle || '配套 MCP 映射与官网', opts.mcpSectionDesc || '当前模块优先协作的 MCP 服务：内置项可直接在此一键开启，外置项支持跳转「MCP 插件」一键添加。'), mcpBox] : []),
        ...(opts.extraLinks?.length ? [...section(opts.extraSectionTitle || '配套开源资源与官网', opts.extraSectionDesc || '常用模板库、规则与文档直链，按需从官方仓库获取。'), extraBox] : []),
        ...section(opts.skillsSectionTitle, opts.skillsSectionDesc),
        skillsBox,
    ]);
}
async function renderRustAccelCard(el) {
    const st = await call('accel.status').catch(() => null);
    if (!st)
        return;
    const benchResult = h('div', { class: 'field-hint', style: 'margin-top:6px' }, st.accel?.found
        ? `内核：solo-accel v${st.accel.version}（Rust 原生多线程 · ${st.accel.threads} 线程 · ${st.accel.sizeKb} KB）· 支持 RepoMap / 魔数与尾随数据 / 香农熵 / 单·多字节 XOR 爆破 / 多核 SHA-256 / IOC 密钥情报 / DFIR 文件时间线`
        : 'solo-accel 原生侧车未就绪（将自动回退纯 JS 实现）');
    const pill = (label, ok, sub) => h('span', { class: `badge${ok ? ' ok' : ''}`, style: ok ? 'border-color:var(--accent);color:var(--accent)' : '' }, `${label} ${ok ? '✓' : '未安装'}${sub ? ` · ${sub}` : ''}`);
    const benchBtn = h('button', {
        class: 'btn sm ghost',
        onclick: async () => {
            benchBtn.disabled = true;
            benchResult.textContent = '正在用 Rust 多核侧车测速…';
            try {
                const r = await call('accel.bench', S.cwd || '');
                benchResult.textContent = `⚡ Rust 实测完成：${r.files} 个文件 / ${(r.total_bytes / (1024 * 1024)).toFixed(2)} MB / 提取 ${r.symbols} 个符号 · 耗时 ${r.compute_ms}ms（${r.threads} 线程，吞吐 ${r.throughput_mb_s} MB/s）`;
                toast(`Rust 侧车测速：${r.throughput_mb_s} MB/s（${r.compute_ms}ms）`);
            }
            catch (e) {
                benchResult.textContent = `测速失败：${e?.message ?? e}`;
                errorToast(e);
            }
            finally {
                benchBtn.disabled = false;
            }
        },
    }, icon('zap'), '实时测速');
    const card = group(
        h('div', { class: 'row', style: 'flex-direction:column;align-items:stretch;gap:8px;padding:12px 14px' },
            h('div', { style: 'display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap' },
                h('div', { style: 'flex:1;min-width:220px' },
                    h('b', null, '⚡ Rust 原生加速引擎（Hybrid 架构 · v3.0）'),
                    h('div', { class: 'field-hint', style: 'margin:2px 0 0' }, '保留 Electron + Node 编排核心（零功能舍弃），将 RepoMap、取证/二进制扫描、单·多字节 XOR 爆破、多核 SHA-256、IOC 密钥情报与 DFIR 时间线卸载到纯 Rust 侧车')
                ),
                st.accel?.found ? benchBtn : null
            ),
            h('div', { style: 'display:flex;gap:6px;flex-wrap:wrap' },
                pill('solo-accel (Rust)', Boolean(st.accel?.found), st.accel?.found ? `${st.accel.threads}T` : ''),
                pill('ripgrep (Rust)', Boolean(st.ripgrep?.found)),
                pill('fd (Rust)', Boolean(st.fd?.found)),
                pill('ast-grep (Rust)', Boolean(st.astGrep?.found))
            ),
            benchResult
        )
    );
    const firstSection = el.querySelector('.sec-head, .group');
    if (firstSection)
        el.insertBefore(card, firstSection);
    else
        el.appendChild(card);
}
async function renderHarnessContextCard(el) {
    const wrap = h('div', { class: 'group' });
    const paint = async (notify = false) => {
        const b = await call('harness.contextBudget', currentLoc()).catch(() => null);
        if (!b) return;
        const gCls = b.grade === 'A' ? 'ok' : b.grade === 'B' ? 'warn' : 'bad';
        wrap.replaceChildren(
            h('div', { class: 'row', style: 'flex-direction:column;align-items:stretch;gap:8px;padding:12px 14px' },
                h('div', { style: 'display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap' },
                    h('div', null,
                        h('b', null, '📊 Harness 上下文预算与 MCP Schema 开销审计', h('span', { class: `dfir-pill ${gCls}` }, `评级 ${b.grade} · 静态占用 ${b.usedPct}%`)),
                        h('div', { class: 'field-hint', style: 'margin:3px 0 0' }, `当前窗口 ${fmtTokens(b.contextWindow)} · 静态基座约 ${fmtTokens(b.staticOverheadTokens)}（内置/系统 ${fmtTokens(b.systemTokens)} · MCP Schema ${fmtTokens(b.mcpToolTokens)}）· 活跃外置 MCP ${b.activeExternalMcps} 个 · 已启用 Skills ${b.enabledSkills} 个。`)),
                    h('button', { class: 'btn sm', onclick: () => void paint(true) }, icon('refresh'), '重新评估')),
                h('div', { class: 'aud-list' }, ...(b.recommendations || []).map(r => h('div', { class: 'aud-row' },
                    h('span', { class: `dfir-pill ${r.level === 'high' ? 'bad' : r.level === 'medium' ? 'warn' : 'ok'}` }, r.level === 'ok' ? '健康' : r.level === 'high' ? '过载' : '注意'),
                    h('span', { class: 'aud-sum', title: r.action }, `${r.title}：${r.action}`))))));
        if (notify)
            toast(`Harness 上下文预算评估完成：评级 ${b.grade}（静态占用 ${b.usedPct}%）`);
    };
    await paint(false);
    const firstSection = el.querySelector('.sec-head, .group');
    if (firstSection)
        el.insertBefore(wrap, firstSection);
    else
        el.appendChild(wrap);
}
async function codingPage(el) {
    await renderToolboxModulePage(el, {
        domain: 'coding',
        title: '编程开发工具箱（Work 模块）',
        lead: '归属 Work 工作台：集成 Rust 原生加速侧车（solo-accel）、Difftastic（AST 语义 Diff）、Hyperfine（基准测速）、Git、Node.js、Ripgrep、fd、ast-grep、Biome、Oxlint、Semgrep、Repomix、Cargo、GitHub CLI、Ruff、uv 与 Docker，打通 2026 Harness 上下文预算审计与 Git Worktree 并行工程流。',
        summaryDesc: '安装到任意电脑均可一键探测本机开发工具链，并提示缺失项与官网/GitHub Releases 下载直链。',
        toolMetricLabel: '编程工具链',
        toolsSectionTitle: '开源编程、AST Diff、测速与静态门禁 CLI',
        mcpLinks: CODING_MCP_LINKS,
        mcpSectionTitle: 'Work · 编程开发 MCP 映射与官网',
        mcpSectionDesc: '在编程、重构与安全审计任务中优先协作的 MCP 服务（涵盖 Serena LSP 语义导航、Context7、GitHub 与 Playwright）。',
        extraLinks: CODING_ECOSYSTEM_LINKS,
        extraSectionTitle: '2026 开发工程生态与官方文档直链',
        extraSectionDesc: 'Anthropic 上下文工程 / Building Effective Agents / Biome / Oxc / Semgrep / ast-grep / Git Worktree 最佳实践入口。',
        skillsSectionTitle: 'Work · 编程开发 Skills',
        skillsSectionDesc: '与「软件开发」「本地模型稳步开发」「TDD」「代码安全审计」「重构」工作流联动的内置技能。',
        skillFilter: s => CODING_SKILL_NAMES.has(s.name),
    });
    await renderTrajectoryDoctorCard(el, { insertTop: true });
    await renderHarnessContextCard(el);
    await renderRustAccelCard(el);
}
async function renderSecurityRoeCard(el) {
    const scopeInp = h('input', {
        class: 'input mono',
        value: S.prefs?.securityScope || '',
        placeholder: '例如：10.10.0.0/16, *.ctf.local, target.example.com（留空不限制）',
        style: 'flex:1;min-width:240px',
    });
    const isSecMode = (S.prefs?.workspaceMode || 'work') !== 'chat' && S.prefs?.workDomain === 'security';
    const card = group(
        h('div', { class: 'row', style: 'flex-direction:column;align-items:stretch;gap:8px;padding:12px 14px' },
            h('div', { style: 'display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap' },
                h('div', null,
                    h('b', null, '🎯 攻防授权靶标范围护栏（RoE Scope Guard）', h('span', { class: `dfir-pill ${S.prefs?.securityScope ? 'ok' : isSecMode ? 'warn' : ''}` }, S.prefs?.securityScope ? '已锁定范围' : isSecMode ? '未限范围' : '未切入攻防模式')),
                    h('div', { class: 'field-hint', style: 'margin:3px 0 0' }, '在「Work · 攻防模式」下，任何越界访问范围外主机的 WebFetch、Nmap、Nuclei、SQLMap、Curl、SSH 均会被底层强制拦截确认（本机 127.0.0.1 / localhost 始终放行）。')),
                !isSecMode ? h('button', { class: 'btn sm', onclick: async () => {
                    S.prefs = await call('prefs.set', { workspaceMode: 'work', workDomain: 'security' });
                    document.documentElement.dataset.wmode = 'work';
                    document.documentElement.dataset.wdomain = 'security';
                    emit('prefs');
                    toast('已切换到 Work · 攻防安全模式');
                    openSettings('security');
                } }, icon('target'), '切入攻防模式') : null),
            h('div', { style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap' },
                scopeInp,
                h('button', { class: 'btn sm primary', onclick: async () => {
                    const next = scopeInp.value.trim();
                    S.prefs = await call('prefs.set', { securityScope: next });
                    emit('prefs');
                    toast(next ? `攻防授权范围（RoE）已保存：${next}` : '已清空攻防授权范围限制');
                    openSettings('security');
                } }, '保存 RoE 范围'),
                S.prefs?.securityScope ? h('button', { class: 'btn sm ghost', onclick: async () => {
                    S.prefs = await call('prefs.set', { securityScope: '' });
                    emit('prefs');
                    toast('已清空 RoE 范围限制');
                    openSettings('security');
                } }, '清空') : null)));
    const firstSection = el.querySelector('.sec-head, .group');
    if (firstSection)
        el.insertBefore(card, firstSection);
    else
        el.appendChild(card);
}
async function renderOwaspMcpAuditCard(el) {
    const wrap = h('div', { class: 'group' });
    const paint = async (notify = false) => {
        const res = await call('mcp.securityAudit').catch(() => null);
        if (!res) return;
        const cls = res.highCount ? 'bad' : res.medCount ? 'warn' : 'ok';
        const lbl = res.highCount ? `发现 ${res.highCount} 项高危` : res.medCount ? `发现 ${res.medCount} 项中危` : `已查 ${res.checkedServers} 项外置 MCP · 安全通过`;
        wrap.replaceChildren(
            h('div', { class: 'row', style: 'flex-direction:column;align-items:stretch;gap:8px;padding:12px 14px' },
                h('div', { style: 'display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap' },
                    h('div', null,
                        h('b', null, '🛡️ OWASP Agentic (2026) & MCP Top 10 安全体检', h('span', { class: `dfir-pill ${cls}` }, lbl)),
                        h('div', { class: 'field-hint', style: 'margin:3px 0 0' }, '运行时自动清洗外置 MCP 元数据中的隐形 Unicode 与 MCP03 Tool Poisoning 注入（命中强制人工审批并记入 SHA-256 账本）；同时静态审计明文 HTTP、根目录越权挂载、命令拼接与未锁版本供应链风险。')),
                    h('button', { class: 'btn sm', onclick: () => void paint(true) }, icon('refresh'), '重新审计')),
                res.findings?.length
                    ? h('div', { class: 'aud-list' }, ...res.findings.slice(0, 8).map(f => h('div', { class: 'aud-row' },
                        h('span', { class: `dfir-pill ${f.severity === 'high' ? 'bad' : f.severity === 'medium' ? 'warn' : ''}` }, f.owasp),
                        h('span', { class: 'aud-tool mono' }, f.server),
                        h('span', { class: 'aud-sum', title: f.detail }, `${f.title} — ${f.detail}`))))
                    : null));
        if (notify)
            toast(res.ok ? `OWASP MCP 审计通过（已查 ${res.checkedServers} 个外置 MCP，0 高危）` : `OWASP MCP 审计发现 ${res.highCount} 项高危配置风险`, res.ok ? 'info' : 'error');
    };
    await paint(false);
    const firstSection = el.querySelector('.sec-head, .group');
    if (firstSection)
        el.insertBefore(wrap, firstSection);
    else
        el.appendChild(wrap);
}
async function renderCrsPostureCard(el) {
    const wrap = h('div', { class: 'group' });
    const paint = async (notify = false) => {
        const res = await call('crs.status', currentLoc()).catch(() => null);
        if (!res) return;
        const c = res.counts || { total: 0, pov_verified: 0, regression_passed: 0, patched: 0, false_positive: 0 };
        const activeList = (res.candidates || []).filter(x => x.status !== 'false_positive');
        const pillCls = c.pov_verified > 0 ? 'bad' : c.regression_passed > 0 ? 'ok' : '';
        const pillTxt = !c.total
            ? '暂无候选'
            : `候选 ${c.total} · PoV已实证 ${c.pov_verified || 0} · 回归全绿 ${c.regression_passed || 0}`;
        wrap.replaceChildren(
            h('div', { class: 'row', style: 'flex-direction:column;align-items:stretch;gap:8px;padding:12px 14px' },
                h('div', { style: 'display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap' },
                    h('div', null,
                        h('b', null, '🧪 DARPA AIxCC 漏洞实证账本（CRS Funnel & SARIF 2.1.0）', h('span', { class: `dfir-pill ${pillCls}` }, pillTxt)),
                        h('div', { class: 'field-hint', style: 'margin:3px 0 0' },
                            res.workspace
                                ? `工作区 ${shortPath(res.workspace)} · 追踪「候选聚类 → PoV 触发实证 → 最小补丁 → 双门禁回归通过」，支持一键导出 GitHub Code Scanning / VS Code 兼容的 OASIS SARIF 2.1.0 报告。`
                                : '打开任意本地项目并运行 CrsLedger 工具或 aixcc-crs-loop 工作流后，此处实时展示漏洞实证闭环与一键 SARIF 导出。')),
                    h('div', { style: 'display:flex;gap:6px;flex-wrap:wrap' },
                        res.workspace ? h('button', { class: 'btn sm primary', onclick: async () => {
                            try {
                                const out = await call('crs.exportSarif', currentLoc(), false);
                                if (out?.path) toast(`已导出 SARIF 2.1.0 报告（${out.resultCount} 条记录）：${out.path}`);
                            } catch (e) { errorToast(e); }
                        } }, icon('download'), '导出 SARIF 2.1.0') : null,
                        h('button', { class: 'btn sm', onclick: () => void paint(true) }, icon('refresh'), '刷新账本'))),
                activeList.length
                    ? h('div', { class: 'aud-list' }, ...activeList.slice(0, 6).map(item => {
                        const stCls = item.status === 'regression_passed' ? 'ok' : item.status === 'pov_verified' ? 'bad' : 'warn';
                        return h('div', { class: 'aud-row' },
                            h('span', { class: `dfir-pill ${stCls}` }, item.status),
                            h('span', { class: 'aud-tool mono' }, `${item.id}${item.cwe ? ` · ${item.cwe}` : ''}`),
                            h('span', { class: 'aud-sum', title: item.title }, `${item.title}${item.file ? ` (${item.file}:${item.line || 1})` : ''}`));
                    }))
                    : null));
        if (notify)
            toast(`CRS 漏洞实证账本已刷新：共 ${c.total || 0} 条记录`);
    };
    await paint(false);
    const firstSection = el.querySelector('.sec-head, .group');
    if (firstSection)
        el.insertBefore(wrap, firstSection);
    else
        el.appendChild(wrap);
}
async function securityPage(el) {
    await renderToolboxModulePage(el, {
        domain: 'security',
        title: '攻防安全工具箱（Work 模块）',
        lead: '归属 Work 工作台：对齐 OWASP Top 10 for Agentic Applications (2026) 与 OWASP MCP Top 10，内置免 WSL 原生 BinaryTriage（checksec/PE/ATT&CK）、AdGraph（BloodHound/ADCS）与 CrsLedger（AIxCC SARIF），集成 Nmap、Subfinder、HTTPX、Katana、FFUF、Feroxbuster、Dalfox、Nuclei、SQLMap、Interactsh、Trivy、Gitleaks、Rizin 与 UPX。',
        summaryDesc: '仅限用户明确授权的靶场（CTF / AWD / 内部自查）与防御性安全审计使用；新电脑安装后自动检测缺失项并给出官方下载直链。',
        toolMetricLabel: '攻防工具链',
        toolsSectionTitle: '开源攻防、漏洞验证与二进制逆向 CLI',
        mcpLinks: SECURITY_MCP_LINKS,
        mcpSectionTitle: 'Work · 攻防安全 MCP 映射与官网',
        mcpSectionDesc: '2026 攻防 AI 常用 MCP 扩展：覆盖浏览器验证（Playwright）、二进制反编译（GhidraMCP）与安全 CLI 编排（HexStrike）。',
        extraLinks: SECURITY_ECOSYSTEM_LINKS,
        extraSectionTitle: '配套开源安全资源与 OWASP 2026 权威规范',
        extraSectionDesc: 'OWASP Agentic Top 10 (2026)、OWASP MCP Top 10、Nuclei 官方模板库、SecLists 与 HackTricks 手册。',
        skillsSectionTitle: 'Work · 攻防与安全审计 Skills',
        skillsSectionDesc: '与「Agent & MCP 防御安全审计」「Web 攻防」「二进制逆向」「CTF」「AWD 加固」工作流联动的内置技能。',
        skillFilter: s => SECURITY_SKILL_NAMES.has(s.name),
    });
    await renderCrsPostureCard(el);
    await renderOwaspMcpAuditCard(el);
    await renderSecurityRoeCard(el);
}
async function renderIrD3fendCard(el) {
    const qInp = h('input', {
        class: 'input mono',
        placeholder: '输入 ATT&CK 编号或现象，如 T1059.001 / Webshell / T1003 / 勒索 / 1102',
        style: 'flex:1;min-width:240px',
    });
    const outBox = h('div', { class: 'aud-list' });
    const lookup = async () => {
        const list = await call('ir.mapD3fend', qInp.value.trim()).catch(() => []);
        if (!list.length) {
            outBox.replaceChildren(h('div', { class: 'field-hint', style: 'padding:4px 0' }, '未匹配到预置条目，可尝试输入 T1059.001 / T1053.005 / T1505.003 / T1003 / T1071 / T1486 / PowerShell / Webshell / 勒索。'));
            return;
        }
        outBox.replaceChildren(...list.slice(0, 4).map(m => h('div', { class: 'aud-row', style: 'flex-direction:column;align-items:stretch;gap:4px;padding:7px 8px' },
            h('div', { style: 'display:flex;align-items:center;gap:6px;flex-wrap:wrap' },
                h('span', { class: 'dfir-pill bad' }, m.attack),
                h('b', { style: 'font-size:12.5px' }, m.name),
                ...m.d3fend.map(d => h('span', { class: 'dfir-pill ok', title: d.name }, d.id)),
                h('span', { class: 'dfir-pill' }, `CSF 2.0: ${m.csf2.join('/')}`)),
            h('div', { class: 'field-hint', style: 'margin:0' }, `CISA 遏制：${m.cisaContainment}`),
            h('div', { class: 'field-hint mono', style: 'margin:0;font-size:11px' }, `JANUS 验证：${m.soloCmd}`))));
    };
    qInp.addEventListener('input', debounce(() => void lookup(), 200));
    await lookup();
    const card = group(
        h('div', { class: 'row', style: 'flex-direction:column;align-items:stretch;gap:8px;padding:12px 14px' },
            h('div', null,
                h('b', null, '🧭 MITRE ATT&CK → D3FEND × NIST CSF 2.0 蓝队对策速查器', h('span', { class: 'dfir-pill ok' }, 'NIST 800-61r3')),
                h('div', { class: 'field-hint', style: 'margin:3px 0 0' }, '基于 NIST SP 800-61 Rev. 3（CSF 2.0 六大职能）、MITRE D3FEND 防御知识图谱与 CISA 响应手册，按攻击技术编号或现场现象即时映射蓝队遏制与 JANUS 排查命令。')),
            h('div', { style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap' },
                qInp,
                ...['T1059.001', 'Webshell', 'T1003', 'T1486'].map(tag => h('button', {
                    class: 'btn sm ghost',
                    onclick: () => { qInp.value = tag; void lookup(); },
                }, tag))),
            outBox));
    const firstSection = el.querySelector('.sec-head, .group');
    if (firstSection)
        el.insertBefore(card, firstSection);
    else
        el.appendChild(card);
}
async function renderIrGuardCard(el) {
    const isIrMode = (S.prefs?.workspaceMode || 'work') !== 'chat' && S.prefs?.workDomain === 'ir';
    const card = group(
        h('div', { class: 'row', style: 'flex-direction:column;align-items:stretch;gap:8px;padding:12px 14px' },
            h('div', { style: 'display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap' },
                h('div', null,
                    h('b', null, '🚨 应急遏制前人工审批护栏（NIST SP 800-61r3 HITL Guard）', h('span', { class: `dfir-pill ${isIrMode ? 'ok' : 'warn'}` }, isIrMode ? '已生效' : '未切入应急模式')),
                    h('div', { class: 'field-hint', style: 'margin:3px 0 0' }, '切入「Work · 应急模式」后，即使在跳过权限（yolo）下也会拦截清空事件日志 / 删证据命令，并对杀进程（taskkill / kill）、防火墙封禁（netsh / iptables）、禁用账号、停服务与主机重启隔离强制弹窗确认，所有操作写入 SHA-256 审计账本。')),
                !isIrMode ? h('button', { class: 'btn sm primary', onclick: async () => {
                    S.prefs = await call('prefs.set', { workspaceMode: 'work', workDomain: 'ir' });
                    document.documentElement.dataset.wmode = 'work';
                    document.documentElement.dataset.wdomain = 'ir';
                    emit('prefs');
                    toast('已切换到 Work · 应急响应模式（HITL 遏制护栏已生效）');
                    openSettings('ir');
                } }, icon('pulse'), '切入应急模式') : null)));
    const firstSection = el.querySelector('.sec-head, .group');
    if (firstSection)
        el.insertBefore(card, firstSection);
    else
        el.appendChild(card);
}
async function irPage(el) {
    await renderToolboxModulePage(el, {
        domain: 'ir',
        title: '应急响应工具箱（Work · IR / SOC 模块）',
        lead: '归属 Work 工作台蓝队防御方向：遵循 NIST SP 800-61 Rev. 3（CSF 2.0）、MITRE ATT&CK × D3FEND 与 CISA Playbooks，集成 osquery、Sysinternals、Sigma CLI、Zircolite、Loki、Suricata、Zeek 与 KAPE，配套 HITL 遏制审批护栏与威胁狩猎工作流。',
        summaryDesc: '在新电脑上一键自动扫描本机蓝队应急 CLI 工具，也可点「工具与环境…」自主选择盘符与目录自动配齐。',
        toolMetricLabel: '应急工具链',
        toolsSectionTitle: '开源蓝队应急排查、Sigma/YARA 狩猎与网络检测 CLI',
        mcpLinks: IR_MCP_LINKS,
        mcpSectionTitle: 'Work · 应急响应 MCP 映射与官网',
        mcpSectionDesc: '本地优先的 SOC / IR 协作 MCP：涵盖内置取证索引与 SQLite 只读库，以及 MarkItDown 与 Velociraptor 终端采集 MCP。',
        extraLinks: IR_ECOSYSTEM_LINKS,
        extraSectionTitle: 'NIST / MITRE D3FEND / CISA / Sigma 蓝队权威标准直链',
        extraSectionDesc: 'NIST SP 800-61r3（CSF 2.0）、MITRE D3FEND 防御图谱、CISA 响应手册、ATT&CK 矩阵与 SigmaHQ / YARA-X 规则库。',
        skillsSectionTitle: 'Work · 应急响应与威胁狩猎 Skills',
        skillsSectionDesc: '与「实时主机失陷分诊」「Sigma / YARA 威胁狩猎」「事件溯源与遏制闭环」工作流自动联动的内置蓝队技能。',
        skillFilter: s => IR_SKILL_NAMES.has(s.name),
    });
    await renderIrD3fendCard(el);
    await renderIrGuardCard(el);
}
async function dailyPage(el) {
    await renderToolboxModulePage(el, {
        domain: 'daily',
        title: 'Chat 效率工具箱（日常事务）',
        lead: '归属 Chat 日常助手：集成 MarkItDown、Typst、Pandoc、Marp、yt-dlp、FFmpeg、Whisper 离线语音转写、Tesseract OCR、DuckDB 与 jq，打通 Notion / Obsidian / MarkItDown 本地优先知识库与效率生态。',
        summaryDesc: '安装到任意电脑均可一键扫描本机已安装的日常开源效率软件，并提示缺失项与官方下载地址。',
        toolMetricLabel: '日常效率工具链',
        toolsSectionTitle: '开源日常效率、文档排版与离线媒体 CLI',
        mcpLinks: CHAT_MCP_LINKS,
        mcpSectionTitle: 'Chat · 日常与个人知识库 MCP 映射',
        mcpSectionDesc: '覆盖时间/长期记忆内置 MCP，以及 MarkItDown、Notion、Obsidian 本地知识库与网页抓取 MCP。',
        extraLinks: DAILY_ECOSYSTEM_LINKS,
        extraSectionTitle: '2026 本地优先效率生态与文档直链',
        extraSectionDesc: 'Obsidian 双链笔记、Typst 现代排版、MarkItDown 与 DuckDB 本地大表 SQL 官方资源。',
        skillsSectionTitle: 'Chat · 日常事务 Skills',
        skillsSectionDesc: '切换到顶部「Chat」模式后推荐搭配使用的日常写作、媒体/表格处理与信息研读技能。',
        skillFilter: s => CHAT_SKILL_NAMES.has(s.name),
    });
}
const PAGE_RENDER = {
    general: generalPage, appearance: appearancePage, personal: personalPage, shortcuts: shortcutsPage,
    providers: providersPage, usage: usagePage,
    audit: (el, context) => auditReviewPage(el, { sessionId: context?.sessionId || '', initialTab: context?.initialTab || 'timeline' }), permissions: permissionsPage, hooks: hooksPage, git: gitPage, environment: environmentPage, connections: connectionsPage,
    'sentinel-traffic': el => createTrafficAuditView(el, { projectId: currentLoc() || '' }),
    'sentinel-mitm': el => createMitmCenterView(el, { projectId: currentLoc() || '' }),
    'sentinel-reports': el => createReportCenterView(el, { projectId: currentLoc() || '' }),
    'sentinel-vulns': el => createVulnHubView(el, { projectId: currentLoc() || '' }),
    'sentinel-worklink': el => createWorkLinkGoalView(el, { projectId: currentLoc() || '' }),
    mcp: mcpPage, agents: agentsPage, skills: skillsPage, browser: browserPage, computer: computerPage, utilities: utilitiesPage, coding: codingPage, forensics: forensicsPage, security: securityPage, ir: irPage, daily: dailyPage, websearch: webSearchPage,
    import: importPage, archived: archivedPage, diag: diagPage, about: aboutPage,
};
