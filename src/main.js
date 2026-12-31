// solo 入口：参数解析、首次配置向导、组装 agent、交互循环与斜杠命令。
import path from 'node:path';
import { estimateCost, fmtTokens, wrapUI } from './agent.js';
import { createRuntime } from './runtime.js';
import { expandMentions } from './mentions.js';
import { PATHS, PRESETS, activeProviderName, allProfiles, isTrusted, loadConfig, needsSetup, readJSON, resolveSecret, resolveProfile, saveConfig, setTrusted, } from './config.js';
import { sshHost, closeAllSsh } from './ssh.js';
import { createProvider } from './providers/index.js';
import { supportsUltra } from './astra.js';
import { builtinMcpConfigs, connectMcp, isBuiltinMcp } from './mcp.js';
import { INIT_PROMPT, appendMemory, expandSkillInvocation, loadCommands } from './prompt.js';
import { installSkillsFromGithub } from './skillinstall.js';
import { listModels, probeModel } from './probe.js';
import { loadWorkflows, newRun, runWorkflow } from './workflow.js';
import { cleanOutput, createStreamDecoder, decodeOutput } from './shell.js';
import { listSessions, loadSession, newSessionId, saveSession } from './session.js';
import { newGoal, parseGoalArgs } from './goal.js';
import { learnSkill } from './skilllearn.js';
import { restoreReadStateFromMessages } from './tools/files.js';
import { makeAgentDoctorTool } from './tools/agent-doctor.js';
import { runEval, formatResults, TASKS } from './eval.js';
import { Input, makeCompleter } from './ui/input.js';
import { PrintUI, TerminalUI, c } from './ui/term.js';
import { diagnoseDeepSeekCache } from './deepseek-harness.js';
import { isLocalRuntime } from './local-provider.js';
const VERSION = '2.56.0';
/** /tries：让主 agent 并行试 N 条路再核验结果。 */
function triesPrompt(n, task) {
    return `请对下面的任务并行试解 ${n} 条不同的路，再核验结果，不要只走一条路：
1. 先想出 ${n} 种互不相同的思路（不同的切入点、工具或假设），一句话各写一条。
2. 用 Task 在同一条回复里并行派出 ${n} 个子 agent，每个只负责一条思路：CTF 题按思路选 recon / forensics / exploit / crypto，普通任务用 worker。要求每个在报告末尾给出“状态断言”（确认 / 推测 / 未完成）。
3. 收齐后挑出最像答案的结果，用 Task 再派一个 verifier（核验员）独立核验——它不投票，只找证据和反例；flag 必须能从原始数据重新得出或被校验器接受。
4. 把已确认的结论和证据记进 Notes 笔记本，然后把最终答案告诉我；核验没过就说明卡在哪、下一步怎么办。
任务：${task}`;
}
/** /retry：顺序重试，把上一次的失败日志带进下一次尝试。 */
function retryPrompt(n, task) {
    return `请对下面的任务最多顺序重试 ${n} 次（一次失败再开下一次，不要并行），关键是把每次失败的教训带进下一次：
1. 开始前，如果侦查笔记里已经有这题之前失败过的尝试，先读一遍，别重复。
2. 每次尝试：动手解；没成就把这次的失败日志记进 Notes —— 试了什么、确切的报错 / 泄露到的值 / 最后一个确定成立的状态。
3. 下一次开头先读上一次的失败日志，针对性地改，不要原样再来一遍。
4. pwn 这类分阶段的题，每次都标明推进到了哪个阶段（漏洞→PoC→泄露→原语→目标），确认成立再往下。
5. 成功就用核验员独立核验候选 flag，记进 Notes 再告诉我；${n} 次都没成就说清卡在哪个阶段、下一步需要什么。
任务：${task}`;
}
const MODES = ['ask', 'edits', 'plan', 'auto', 'yolo'];
const MODE_NAME = { ask: '询问模式', edits: '自动改文件', plan: '计划模式', auto: '自动模式', yolo: '全自动' };
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const HELP = `solo ${VERSION} — 简洁好用的终端编程 Agent

用法
  solo [提示词]              进入交互模式（可带一条初始提示词）
  solo -p "提示词"           非交互：执行完直接输出结果（可配合管道：cat log | solo -p "分析"）
  solo -c                    继续当前目录最近的会话
  solo -r [会话ID]           选择并恢复历史会话
  solo --ssh 服务器[:目录]   在 SSH 服务器上工作（sshServers 里配置的服务器，或写 user@host）

选项
  -m, --model <名称>         指定模型（默认 deepseek-v4-pro）
      --provider <名称>      指定 provider（deepseek / deepseek-openai / openai / 自定义名称）
      --mode <模式>          ask | edits | plan | auto | yolo；--yolo / --auto 是简写
      --effort <级别>        思考力度 low | medium | high | xhigh | max | ultra（仅支持的模型）
      --setup                重新运行配置向导

  子命令：
      eval [题目/类别]       跑本地评测集（无界面，用当前模型，--yolo），回归用
  -h, --help / -v, --version

配置文件：${PATHS.config}
环境变量：DEEPSEEK_API_KEY / DEEPSEEK_BASE_URL / DEEPSEEK_MODEL、OPENAI_API_KEY / OPENAI_BASE_URL / OPENAI_MODEL、SOLO_MODEL、HTTPS_PROXY`;
const SLASH_HELP = [
    ['/help', '显示帮助'],
    ['/clear', '开始新会话（清空上下文）'],
    ['/compact [重点]', '压缩上下文，释放空间'],
    ['/undo', '撤销上一轮对文件的修改'],
    ['/goal <条件> [--check 命令]', '设定目标：每轮结束检查，没达成就接着做（/goal 查看，/goal clear 取消）'],
    ['/team [status|create|waves|dispatch|auto|report|dissolve]', '多智能体协作团队 DAG（支持 --auto 全自动推进多波次与战报导出）'],
    ['/ralph <目标> [--check 命令] [--rounds N]', '启动 Ralph 全自主多轮收敛纠错闭环（/ralph status 查看，/ralph stop 停止）'],
    ['/trajectory [md|jsonl]', '查看 DeepSeek Harness 事件轨迹统计、前缀缓存诊断或导出报告'],
    ['/model [名称]', '查看或切换模型'],
    ['/provider [名称]', '查看或切换 provider'],
    ['/mode [ask|edits|plan|auto|yolo]', '切换权限模式（不带参数则循环切换）'],
    ['/effort [级别|off]', '调整当前模型的思考力度'],
    ['/thinking', '显示/隐藏思考过程'],
    ['/cost', 'token 用量与费用'],
    ['/resume', '恢复历史会话'],
    ['/init', '分析项目，生成 SOLO.md'],
    ['/mcp', '查看 MCP 服务器和工具'],
    ['/skills [install 链接]', '查看 Skills，或从 GitHub 安装'],
    ['/doctor', '测试当前模型的工具调用能力'],
    ['/agents', '查看子 Agent（内置 + 自定义）'],
    ['/agent <名字> <任务>', '把任务交给指定的子 Agent'],
    ['/tries [N] [任务]', '同一题并行试 N 条路（默认 3），再用核验员核实结果'],
    ['/retry [N] [任务]', '同一题顺序重试 N 次，把每次失败的教训带进下一次'],
    ['/learn [名字]', '把这次会话里有效的做法提炼成一个技能，下次自动带上'],
    ['/workflows', '查看工作流'],
    ['/workflow <id> [内容]', '运行工作流（多步骤：子 Agent、并行、命令检查、确认）'],
    ['/hooks', '查看已配置的 hooks'],
    ['/config', '查看配置和状态（也可用 /status）'],
    ['/exit', '退出'],
];
function die(msg) {
    process.stderr.write(c.red(`✗ ${msg}`) + '\n');
    process.exit(1);
}
/**
 * 正常结束：只设退出码，让事件循环自然结束，不直接 process.exit()。
 * fetch 的 HTTP 解析器（undici 的 llhttp）是 WebAssembly，V8 会在后台线程把热点函数重新编译，编完通过 uv_async 句柄通知主线程；
 * process.exit() 不等这些后台任务就关掉句柄，Windows 上会崩溃（0xC0000409，libuv 断言 !(handle->flags & UV_HANDLE_CLOSING)）。
 * 自然退出时 Node 会先等后台任务结束。调用前先 cleanup() 关掉 MCP / SSH；万一还有句柄没关，稍后强制退出，不会卡住。
 */
function finish(code) {
    process.exitCode = code;
    setTimeout(() => process.exit(code), 2000).unref();
}
function parseArgs(argv) {
    const a = { positional: [], print: false, cont: false };
    for (let i = 0; i < argv.length; i++) {
        const x = argv[i];
        const val = () => argv[++i] ?? die(`${x} 需要一个值`);
        switch (x) {
            case '-p':
            case '--print':
                a.print = true;
                break;
            case '-c':
            case '--continue':
                a.cont = true;
                break;
            case '-r':
            case '--resume':
                a.resume = argv[i + 1] && !argv[i + 1].startsWith('-') ? argv[++i] : true;
                break;
            case '-m':
            case '--model':
                a.model = val();
                break;
            case '--provider':
                a.provider = val();
                break;
            case '--mode':
                a.mode = val();
                break;
            case '--yolo':
                a.mode = 'yolo';
                break;
            case '--auto':
                a.mode = 'auto';
                break;
            case '--effort':
                a.effort = val();
                break;
            case '--ssh':
                a.ssh = val();
                break;
            case '--setup':
                a.setup = true;
                break;
            case '-h':
            case '--help':
                a.help = true;
                break;
            case '-v':
            case '--version':
                a.version = true;
                break;
            default:
                if (x.startsWith('-') && x.length > 1)
                    die(`未知参数 ${x}（solo --help 查看用法）`);
                a.positional.push(x);
        }
    }
    return a;
}
/**
 * 读取管道输入。命令行已经给了提示词时，如果 stdin 迟迟没有数据（被其他程序启动、管道没关），
 * 就不再等待，避免卡死；没给提示词时一直等到 EOF。
 */
function readStdin(hasPrompt) {
    return new Promise(resolve => {
        const chunks = [];
        let idle;
        const done = () => {
            clearTimeout(idle);
            process.stdin.off('data', onData);
            process.stdin.pause();
            resolve(Buffer.concat(chunks).toString('utf8'));
        };
        const onData = (d) => {
            chunks.push(d);
            clearTimeout(idle);
        };
        process.stdin.on('data', onData);
        process.stdin.once('end', done);
        process.stdin.once('error', done);
        if (hasPrompt)
            idle = setTimeout(done, 300);
    });
}
const isLocalURL = (u) => !!u && /^https?:\/\/(localhost|127\.|0\.0\.0\.0|\[::1\])/.test(u);
// ───────────────────────── 首次配置向导 ─────────────────────────
async function setupWizard(input) {
    const say = (s = '') => process.stdout.write(s + '\n');
    say(`\n${c.bold('欢迎使用 solo！')} 先配置模型（保存在 ${c.dim(PATHS.config)}）\n`);
    PRESETS.forEach((p, i) => say(`  ${c.cyan(String(i + 1).padStart(2))}) ${p.label}`));
    const ask = async (q) => ((await input.readLine(q)) ?? die('已取消')).trim();
    const pick = Number(await ask(`\n选择 [1]: `)) || 1;
    const preset = PRESETS[pick - 1] ?? PRESETS[0];
    const p = { ...preset.profile };
    if (!p.baseURL || preset.name === 'custom' || preset.name === 'deepseek-relay') {
        for (;;) {
            const url = await ask(`API 地址${p.baseURL ? ` [${p.baseURL}]` : '（例如 https://xxx.com 或 https://xxx.com/v1）'}: `);
            p.baseURL = url || p.baseURL;
            if (p.baseURL)
                break;
        }
    }
    const local = isLocalURL(p.baseURL);
    for (;;) {
        const key = await input.secret(local ? 'API Key（本地服务不需要可直接回车）: ' : 'API Key（也可以写 env:变量名）: ');
        if (!key && !local)
            continue;
        if (key && preset.name === 'deepseek-relay') {
            p.apiKey = key;
            p.authToken = key;
        }
        else if (key)
            p.apiKey = key;
        break;
    }
    // 向服务商查询可用模型，列出来选
    process.stdout.write(c.dim('  获取模型列表…\r'));
    const found = await listModels({ type: p.type, baseURL: (p.baseURL ?? (p.type === 'anthropic' ? 'https://api.anthropic.com' : 'https://api.openai.com/v1')).replace(/\/+$/, ''), apiKey: resolveSecret(p.apiKey), authToken: resolveSecret(p.authToken), headers: {} });
    process.stdout.write('\x1b[2K');
    const models = found.models.slice(0, 20);
    if (models.length) {
        say(c.dim(found.source === 'api' ? `  服务商提供的模型：` : `  常用模型（${found.error ?? '没有获取到列表'}）：`));
        models.forEach((m, i) => say(`  ${c.cyan(String(i + 1).padStart(2))}) ${m}`));
    }
    const def = preset.modelHint && (!models.length || models.includes(preset.modelHint)) ? preset.modelHint : models[0] ?? preset.modelHint;
    for (;;) {
        const m = await ask(`模型名${def ? ` [${def}]` : ''}${models.length ? '（输入编号或名字）' : ''}: `);
        p.model = /^\d+$/.test(m) && models[Number(m) - 1] ? models[Number(m) - 1] : m || def;
        if (p.model)
            break;
    }
    saveConfig({ provider: preset.name, providers: { [preset.name]: p } });
    say(c.green(`✓ 已保存`) + c.dim(` → ${PATHS.config}`));
    process.stdout.write(c.dim('测试连接… '));
    try {
        const r = resolveProfile(loadConfig(), preset.name);
        const prov = createProvider({ ...r, maxTokens: r.type === 'anthropic' ? 4000 : r.maxTokens, webSearch: false });
        await prov.call({ oneShot: true, system: 'Reply with OK.', messages: [{ role: 'user', content: [{ type: 'text', text: 'ping' }] }], tools: [], signal: AbortSignal.timeout(90_000) }, { onText() { }, onThinking() { }, onRetry() { } });
        say(c.green('✓ 连接成功'));
    }
    catch (e) {
        say(c.red(`✗ ${e.message}`));
        say(c.dim('可以运行 solo --setup 重新配置，或直接编辑配置文件。'));
    }
}
// ───────────────────────── 主流程 ─────────────────────────
async function main() {
    const args = parseArgs(process.argv.slice(2));
    if (args.help)
        return void console.log(HELP);
    if (args.version)
        return void console.log(VERSION);
    if (args.mode && !MODES.includes(args.mode))
        die(`--mode 只能是 ${MODES.join(' / ')}`);
    let cwd = process.cwd();
    const pipedIn = !process.stdin.isTTY;
    const interactive = !args.print && !pipedIn && Boolean(process.stdout.isTTY);
    const stdinText = pipedIn ? await readStdin(args.positional.length > 0) : '';
    const input = interactive || args.setup ? new Input() : null;
    // ── 配置与 provider ──
    let cfg = loadConfig();
    let pname = args.provider ?? activeProviderName(cfg);
    const tryResolve = () => {
        try {
            return resolveProfile(cfg, pname, args.model);
        }
        catch (e) {
            return e.message;
        }
    };
    let r = tryResolve();
    if (args.setup || typeof r === 'string' || needsSetup(r)) {
        if (!interactive)
            die(typeof r === 'string' ? r : '还没有配置 API Key。运行 solo --setup，或设置 ANTHROPIC_API_KEY / OPENAI_API_KEY 环境变量。');
        await setupWizard(input);
        cfg = loadConfig();
        pname = args.provider ?? activeProviderName(cfg);
        r = tryResolve();
        if (typeof r === 'string')
            die(r);
    }
    let resolved = r;
    // 子命令：solo eval [题目/类别] —— 无界面跑本地评测集
    if (args.positional[0] === 'eval') {
        const only = args.positional.slice(1);
        console.log(c.dim(`评测集：${only.length ? only.join(' / ') : `全部 ${TASKS.length} 题`}（模型 ${resolved.model}，--yolo，在临时目录里跑）\n`));
        const results = await runEval({ cfg, providerName: pname, model: args.model, only }, p => {
            if (p.phase === 'start')
                process.stdout.write(c.dim(`  跑 ${p.id} …\r`));
            else
                console.log(`  ${p.solved ? c.green('✓') : c.red('✗')} ${p.id}`);
        });
        console.log('\n' + formatResults(results));
        return;
    }
    let mode = args.mode ?? cfg.permissionMode ?? 'ask';
    // ── SSH 远程（--ssh 服务器[:目录]） ──
    let host;
    if (args.ssh) {
        const m = args.ssh.match(/^([^:]+)(?::(.*))?$/);
        const name = m[1];
        let sc = cfg.sshServers?.[name];
        if (!sc) {
            const adhoc = name.match(/^([^@]+)@([^:]+)$/);
            if (!adhoc)
                die(`配置里没有 SSH 服务器「${name}」。在 ${PATHS.config} 的 "sshServers" 里添加，或写成 user@host`);
            sc = { user: adhoc[1], host: adhoc[2] };
        }
        const sh = sshHost(name, sc, {
            secret: v => {
                if (v?.startsWith('enc:'))
                    die('这个服务器的密码由桌面端加密保存，命令行无法读取。请改用密钥登录，或在配置里写 "password": "env:变量名"');
                return resolveSecret(v);
            },
            confirmHost: async (info) => {
                if (!interactive)
                    return false;
                process.stdout.write(`${c.yellow('?')} 第一次连接 ${info.host}:${info.port}\n  服务器指纹 ${info.fingerprint}\n  确认这是你的服务器并信任它？\n`);
                const ans = ((await input.readLine('  [y/N] ')) ?? '').trim().toLowerCase();
                return ans === 'y' || ans === 'yes';
            },
        });
        if (interactive)
            process.stdout.write(c.dim(`连接 ${sh.label} …\r`));
        try {
            await sh.connect();
        }
        catch (e) {
            die(e.message);
        }
        if (interactive)
            process.stdout.write('\x1b[2K');
        host = sh;
        cwd = m[2] ? sh.resolve(sh.home, m[2]) : sc.defaultPath ? sh.resolve(sh.home, sc.defaultPath) : sh.home;
        const st = await sh.stat(cwd);
        if (!st?.isDir)
            die(`服务器上没有这个目录：${cwd}`);
    }
    // ── MCP（用户配置 + 经确认信任的项目 .mcp.json；MCP 服务器总在本机运行） ──
    let servers = { ...builtinMcpConfigs(cfg), ...(cfg.mcpServers ?? {}) };
    const projectMcp = host ? {} : readJSON(path.join(cwd, '.mcp.json'), {}).mcpServers ?? {};
    if (Object.keys(projectMcp).length) {
        let trusted = isTrusted(cwd);
        if (!trusted && interactive) {
            process.stdout.write(`${c.yellow('?')} 项目 .mcp.json 定义了 MCP 服务器：${Object.keys(projectMcp).join(', ')}\n  它们会在本机运行命令。信任此项目并启动？\n`);
            const ans = ((await input.readLine('  [y/N] ')) ?? '').trim().toLowerCase();
            if (ans === 'y' || ans === 'yes') {
                setTrusted(cwd);
                trusted = true;
            }
        }
        if (trusted)
            servers = { ...projectMcp, ...servers };
    }
    let mcpClients = [];
    let mcpErrors = [];
    if (Object.keys(servers).length) {
        if (interactive)
            process.stdout.write(c.dim(`连接 MCP 服务器（${Object.keys(servers).length} 个）…\r`));
        ({ clients: mcpClients, errors: mcpErrors } = await connectMcp(servers, (_n, c) => isBuiltinMcp(c)));
        if (interactive)
            process.stdout.write('\x1b[2K');
    }
    // ── 工具、提示词、UI、agent ──
    const ui = interactive ? new TerminalUI(input) : new PrintUI();
    const doctorRef = { agent: null, session: null, rt: null };
    const cliDoctorTool = !host ? makeAgentDoctorTool({
        getSessionSnapshot: () => doctorRef.agent ? ({
            id: doctorRef.session?.id ?? 'cli',
            title: doctorRef.session?.title || 'CLI 当前会话',
            model: doctorRef.agent.provider?.r?.model || '',
            mode,
            messages: doctorRef.agent.messages ?? [],
            archived: doctorRef.agent.archived ?? [],
            usage: doctorRef.agent.usage ?? {},
            contextWindow: doctorRef.agent.provider?.r?.contextWindow || 128_000,
            cwd,
        }) : null,
        pruneSessionTools: async () => {
            if (!doctorRef.agent) return { cleared: 0, saved: 0 };
            if (doctorRef.agent.running) {
                doctorRef.agent.requestPrune?.();
                return { cleared: 0, saved: 0, queued: true };
            }
            await doctorRef.agent.runMicrocompact?.({ force: true });
            return doctorRef.agent.lastPruneStats ?? { cleared: 0, saved: 0 };
        },
        reloadSkills: () => doctorRef.rt?.reloadSkills?.(),
    }) : null;
    const rt = await createRuntime({
        cwd, cfg, providerName: pname, model: args.model, mode, ui, interactive, mcpClients, host,
        effort: args.effort ?? cfg.effort, showThinking: cfg.showThinking,
        extraTools: cliDoctorTool ? [cliDoctorTool] : [],
    });
    const { agent, shell, memory, skills } = rt;
    doctorRef.agent = agent;
    doctorRef.rt = rt;
    const shellTool = rt.tools.find(t => t.shell);
    let commands = rt.commands;
    // ── 会话 ──
    const fresh = () => ({
        id: newSessionId(), cwd, host: host?.id, created: Date.now(), updated: Date.now(), title: '', provider: pname, model: resolved.model,
        messages: [], usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    });
    let session = fresh();
    doctorRef.session = session;
    rt.hooks.getSessionId = () => session.id;
    const save = () => {
        try {
            saveSession({ ...session, provider: pname, model: agent.provider.r.model, messages: agent.messages, archived: agent.archived, usage: agent.usage, goal: agent.goal });
        }
        catch { }
    };
    const restore = (s) => {
        session = s;
        doctorRef.session = s;
        agent.messages = s.messages;
        agent.archived = s.archived ?? [];
        agent.usage = { ...s.usage };
        agent.readState.clear();
        if (!host) {
            restoreReadStateFromMessages(agent.readState, [...agent.archived, ...agent.messages], cwd, { maxFiles: 250 });
        }
        agent.checkpoints = [];
        agent.goal = s.goal;
    };
    agent.onTurnEnd = save;
    const cleanup = () => {
        save();
        for (const m of mcpClients)
            m.close();
        closeAllSsh();
    };
    // ── 非交互模式 ──
    if (!interactive) {
        if (args.cont) {
            const last = listSessions(cwd, 1, host?.id)[0];
            const s = last && loadSession(last.id);
            if (s)
                restore(s);
        }
        const prompt = [args.positional.join(' '), stdinText.trim() && `<stdin>\n${stdinText.trim()}\n</stdin>`].filter(Boolean).join('\n\n');
        if (!prompt)
            die('没有提示词。用法：solo -p "你的问题"');
        await agent.send(await expandMentions(prompt, rt.host, cwd, agent.readState));
        cleanup();
        return finish(ui.errors ? 1 : 0);
    }
    // ── 交互模式 ──
    const say = (s = '') => process.stdout.write(s + '\n');
    const modeTag = () => (mode === 'ask' ? '' : mode === 'edits' ? c.cyan('[自动改文件] ') : mode === 'plan' ? c.blue('[计划模式] ') : mode === 'auto' ? c.green('[自动模式] ') : c.red('[全自动] '));
    const promptStr = () => `\n${modeTag()}${c.bold(c.cyan('›'))} `;
    const allCommandNames = () => [...SLASH_HELP.map(([k]) => k.slice(1).split(' ')[0]), ...commands.map(x => x.name)];
    const completer = makeCompleter(cwd, allCommandNames);
    const banner = () => {
        const r = agent.provider.r;
        say(`\n${c.bold(c.magenta('◆ solo'))} ${c.dim(VERSION)}  ${c.bold(r.model)} ${c.dim(`(${r.name}) · ${MODE_NAME[mode]}`)}`);
        say(c.dim(`  ${host ? `${host.label}:` : ''}${cwd}`));
        const extras = [];
        if (memory.length)
            extras.push(`项目说明 ${memory.map(m => path.basename(m.path)).join(', ')}`);
        if (skills.length)
            extras.push(`${skills.length} 个 skill`);
        if (mcpClients.length)
            extras.push(`MCP ${mcpClients.map(m => `${m.name}(${m.tools.length})`).join(', ')}`);
        if (extras.length)
            say(c.dim(`  已加载：${extras.join(' · ')}`));
        for (const e of mcpErrors)
            say(c.yellow(`  ⚠ MCP ${e.split('\n')[0]}`));
        say(c.dim('  /help 帮助 · @文件 引用 · !命令 直接执行 · # 记到 SOLO.md · Esc 打断 · 行尾 \\ 换行'));
    };
    const statusLine = () => {
        const u = agent.usage;
        const totalIn = u.input + u.cacheRead + u.cacheWrite;
        const parts = [`↑${fmtTokens(totalIn)} ↓${fmtTokens(u.output)}`];
        if (u.cacheRead)
            parts.push(`缓存命中 ${Math.round((u.cacheRead / Math.max(1, totalIn)) * 100)}%`);
        const cost = estimateCost(agent.provider.r.model, u);
        if (cost !== undefined)
            parts.push(`$${cost.toFixed(cost < 1 ? 3 : 2)}`);
        parts.push(`上下文 ${fmtTokens(agent.lastContext)}/${fmtTokens(agent.provider.r.contextWindow)}`);
        say(c.dim(`  ${parts.join(' · ')}`));
        if (agent.goal)
            say(goalLine(agent.goal));
    };
    const goalLine = (g) => {
        const st = g.status === 'met' ? c.green('已达成') : g.status === 'stale' ? c.yellow('待重新验收') : g.status === 'blocked' ? c.yellow('等你处理') : g.status === 'exhausted' ? c.yellow(`续做 ${g.rounds} 轮仍未达成`) : c.cyan(`进行中${g.rounds ? ` · 已续做 ${g.rounds}${g.maxRounds ? `/${g.maxRounds}` : ''} 轮` : ''}`);
        return `  ${c.bold('◎ 目标')} ${g.text} ${c.dim(g.check ? `· 检查 ${g.check}` : '· AI 评估')} · ${st}`;
    };
    /** 运行一轮：期间 Esc / Ctrl+C 可打断 */
    const run = async (content) => {
        const stop = input.watch(() => agent.interrupt());
        try {
            await agent.send(typeof content === 'string' ? await expandMentions(content, rt.host, cwd, agent.readState) : content);
        }
        finally {
            stop();
        }
        statusLine();
    };
    const pickSession = async () => {
        const list = listSessions(cwd, 15, host?.id);
        if (!list.length) {
            say(c.dim('当前目录没有历史会话'));
            return null;
        }
        list.forEach((s, i) => say(`  ${c.cyan(String(i + 1).padStart(2))}) ${s.title} ${c.dim(`· ${s.turns} 轮 · ${new Date(s.updated).toLocaleString()}`)}`));
        const n = Number(((await input.readLine('选择编号（回车取消）: ')) ?? '').trim());
        const meta = list[n - 1];
        return meta ? loadSession(meta.id) : null;
    };
    const switchProvider = (name, model) => {
        const next = resolveProfile(cfg, name, model);
        if (needsSetup(next))
            throw new Error(`provider「${name}」没有配置 API Key（运行 solo --setup 或编辑 ${PATHS.config}）`);
        pname = name;
        resolved = next;
        agent.provider = createProvider(next);
    };
    /** 斜杠命令：返回 'exit' 退出，返回字符串则作为提示词发送 */
    const slash = async (line) => {
        const [cmd, ...rest] = line.slice(1).split(/\s+/);
        const arg = rest.join(' ').trim();
        switch (cmd) {
            case 'help':
            case '?': {
                for (const [k, v] of SLASH_HELP)
                    say(`  ${c.cyan(k.padEnd(24))} ${c.dim(v)}`);
                if (commands.length) {
                    say(c.bold('\n  自定义命令'));
                    for (const x of commands)
                        say(`  ${c.cyan(('/' + x.name).padEnd(24))} ${c.dim(x.description)}`);
                }
                say(c.dim('\n  @路径 附加文件/图片/目录 · !命令 直接运行 shell · # 内容 记到 SOLO.md · Esc 打断 · Tab 补全 · 行尾 \\ 续行'));
                return;
            }
            case 'exit':
            case 'quit':
            case 'q':
                return 'exit';
            case 'clear':
            case 'new': {
                save();
                session = fresh();
                agent.messages = [];
                agent.usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
                agent.lastContext = 0;
                agent.archived = [];
                agent.readState.clear();
                agent.checkpoints = [];
                agent.pendingNotes = [];
                agent.goal = undefined;
                process.stdout.write('\x1b[2J\x1b[H');
                banner();
                return;
            }
            case 'compact': {
                const stop = input.watch(() => agent.interrupt());
                try {
                    await agent.compact(arg || undefined);
                    save();
                }
                catch (e) {
                    ui.error(e.message);
                }
                finally {
                    stop();
                }
                return;
            }
            case 'goal': {
                const p = parseGoalArgs(arg);
                if (p.action === 'show') {
                    if (!agent.goal)
                        return void say(c.dim('没有设定目标。用法：/goal 所有测试通过 --check "npm test"（不写 --check 就由 AI 对照目标评估；--max 5 设定最多续做几轮）'));
                    say(goalLine(agent.goal));
                    if (agent.goal.last)
                        say(c.dim(`  上次检查：${agent.goal.last.summary}`));
                    return;
                }
                if (p.action === 'clear') {
                    agent.setGoal(undefined);
                    save();
                    return void say(c.green('✓ 已取消目标'));
                }
                if (!p.text)
                    return void say(c.red('目标不能为空'));
                agent.setGoal(newGoal(p.text, { check: p.check, maxRounds: p.maxRounds }));
                say(goalLine(agent.goal));
                return `请完成这个目标：${p.text}${p.check ? `（完成的标准：运行 ${p.check} 通过）` : ''}`;
            }
            case 'undo': {
                let files;
                try {
                    files = await agent.undo();
                }
                catch (e) {
                    // 0.99.7：文件在 solo 改完后又被动过——没有还原任何文件
                    say(c.red(String(e?.message ?? e)));
                    return;
                }
                if (!files)
                    say(c.dim('没有可撤销的修改（只记录 Edit / Write 的改动）'));
                else
                    say(c.green(`✓ 已撤销 ${files.length} 个文件：`) + c.dim(files.map(f => rt.host.display(cwd, f)).join(', ')));
                return;
            }
            case 'model': {
                if (!arg) {
                    say(`当前模型：${c.bold(agent.provider.r.model)} ${c.dim(`(${pname})`)}`);
                    say(c.dim('切换：/model <模型名>，例如 /model deepseek-v4-pro 或 /model deepseek-reasoner'));
                    return;
                }
                switchProvider(pname, arg);
                say(c.green(`✓ 模型已切换为 ${arg}`));
                return;
            }
            case 'provider': {
                const profiles = allProfiles(cfg);
                if (!arg) {
                    for (const [name, p] of Object.entries(profiles)) {
                        let ready = false;
                        let model = p.model ?? '';
                        try {
                            const x = resolveProfile(cfg, name);
                            ready = !needsSetup(x);
                            model = x.model;
                        }
                        catch { }
                        say(`  ${name === pname ? c.green('●') : ' '} ${c.bold(name.padEnd(14))} ${c.dim(`${p.type} · ${model || '(未设置模型)'} · ${p.baseURL ?? ''}`)}${ready ? '' : c.yellow(' 未配置 key')}`);
                    }
                    say(c.dim('切换：/provider <名称>；新增：solo --setup 或编辑配置文件'));
                    return;
                }
                switchProvider(arg);
                say(c.green(`✓ 已切换到 ${arg}（${agent.provider.r.model}）`));
                return;
            }
            case 'mode': {
                if (arg && !MODES.includes(arg))
                    return void say(c.red(`模式只能是 ${MODES.join(' / ')}`));
                mode = arg || MODES[(MODES.indexOf(mode) + 1) % MODES.length];
                agent.mode = mode;
                const desc = { ask: '只读操作自动执行，改文件和跑命令前询问', edits: '项目内改文件自动执行，跑命令前询问', plan: '只调研、出方案，不改任何东西；满意后 /mode edits 再让它动手', auto: '常规操作直接做；会改东西的命令、联网、项目外的文件先由 AI 审核，越界或有风险的拦下（危险命令和敏感文件仍会问你）', yolo: '全部自动执行（危险命令仍会询问）' }[mode];
                say(`${c.green('✓')} ${MODE_NAME[mode]}：${c.dim(desc)}`);
                return;
            }
            case 'effort': {
                const levels = supportsUltra(agent.provider.r) ? [...EFFORTS, 'ultra'] : EFFORTS;
                if (!arg)
                    return void say(`思考力度：${agent.effort ?? '默认'} ${c.dim(`（可选 ${levels.join(' / ')} / off）`)}`);
                if (arg !== 'off' && !levels.includes(arg))
                    return void say(c.red(`可选：${levels.join(' / ')} / off`));
                agent.effort = arg === 'off' ? undefined : arg;
                say(c.green(`✓ 思考力度：${agent.effort ?? '默认'}`));
                return;
            }
            case 'thinking': {
                agent.showThinking = !agent.showThinking;
                say(c.green(`✓ ${agent.showThinking ? '显示' : '隐藏'}思考过程`));
                return;
            }
            case 'cost':
            case 'usage': {
                const u = agent.usage;
                say(`  输入 ${fmtTokens(u.input)} · 缓存读取 ${fmtTokens(u.cacheRead)} · 缓存写入 ${fmtTokens(u.cacheWrite)} · 输出 ${fmtTokens(u.output)}`);
                const cost = estimateCost(agent.provider.r.model, u);
                if (cost !== undefined)
                    say(`  估算费用 $${cost.toFixed(4)}`);
                say(c.dim(`  当前上下文约 ${fmtTokens(agent.lastContext)} tokens，超过 ${fmtTokens(agent.compactAt)} 时自动压缩`));
                return;
            }
            case 'resume': {
                const s = await pickSession();
                if (s) {
                    save();
                    restore(s);
                    say(c.green(`✓ 已恢复：${s.title}`));
                }
                return;
            }
            case 'init':
                return INIT_PROMPT;
            case 'mcp': {
                if (!mcpClients.length && !mcpErrors.length) {
                    say(c.dim(`没有 MCP 服务器。在 ${PATHS.config} 的 "mcpServers" 或项目 .mcp.json 中添加。`));
                    return;
                }
                for (const m of mcpClients)
                    say(`  ${c.green('●')} ${c.bold(m.name)} ${c.dim(m.tools.map(t => t.name).join(', '))}`);
                for (const e of mcpErrors)
                    say(`  ${c.red('●')} ${e}`);
                return;
            }
            case 'agents': {
                for (const a of rt.agents) {
                    const tag = a.builtin ? c.dim('内置') : a.overrides ? c.yellow('已修改') : c.cyan('自定义');
                    say(`  ${c.bold(a.name.padEnd(12))} ${(a.label ?? '').padEnd(6)} ${tag}  ${c.dim(a.description.slice(0, 90))}`);
                }
                say(c.dim(`\n  用法：/agent reviewer 审查最近的改动；或者直接说“让审查员看看”。自定义：把 .md 放到 ~/.solo/agents/`));
                return;
            }
            case 'agent': {
                const m = arg.match(/^(\S+)\s+([\s\S]+)$/);
                if (!m)
                    return void say(c.red('用法：/agent <名字> <任务>，例如 /agent reviewer 审查最近的改动'));
                const a = rt.agents.find(x => x.name === m[1] || x.label === m[1]);
                if (!a)
                    return void say(c.red(`没有子 Agent「${m[1]}」`) + c.dim('（/agents 查看）'));
                return `请用 Task 工具把下面的任务交给子 Agent「${a.name}」完成，然后告诉我结果：\n\n${m[2]}`;
            }
            case 'tries': {
                const m = arg.match(/^(\d+)?\s*([\s\S]*)$/);
                const n = Math.min(Math.max(Number(m?.[1]) || 3, 2), 8);
                const task = (m?.[2] || '').trim() || '当前这道题（见上文）';
                return triesPrompt(n, task);
            }
            case 'retry': {
                const m = arg.match(/^(\d+)?\s*([\s\S]*)$/);
                const n = Math.min(Math.max(Number(m?.[1]) || 3, 2), 8);
                const task = (m?.[2] || '').trim() || '当前这道题（见上文）';
                return retryPrompt(n, task);
            }
            case 'learn': {
                const history = [...(agent.archived ?? []).slice(-60), ...agent.messages];
                if (history.length < 2)
                    return void say(c.dim('会话还太短，没什么可提炼的'));
                const stop = input.watch(() => agent.interrupt());
                say(c.dim('正在从这次会话提炼技能…'));
                try {
                    const r = await learnSkill(agent.provider, history, arg || undefined, agent.abort?.signal);
                    if (r.skipped)
                        say(c.dim(`没有提炼出可复用的技能：${r.skipped}`));
                    else {
                        rt.reloadSkills();
                        say(c.green(`✓ 已${r.merged ? '更新' : '学会'}技能「${r.name}」`) + c.dim(` → ${r.path}`));
                    }
                }
                catch (e) {
                    ui.error(e.message);
                }
                finally {
                    stop();
                }
                return;
            }
            case 'workflows': {
                const list = loadWorkflows(host ? null : cwd);
                for (const w of list)
                    say(`  ${c.bold(w.id.padEnd(12))} ${w.name} ${c.dim(`· ${w.steps.length} 步${w.scope === 'project' ? ' · 项目' : w.scope === 'user' ? ' · 我的' : ''} · ${w.description.slice(0, 60)}`)}`);
                say(c.dim('\n  运行：/workflow <id> [内容]，例如 /workflow bugfix 登录后头像不显示。在桌面版里可以可视化编辑工作流'));
                return;
            }
            case 'workflow': {
                await runWorkflowCli(arg);
                return;
            }
            case 'team': {
                const parts = arg.trim().split(/\s+/).filter(Boolean);
                const sub = (parts[0] || 'status').toLowerCase();
                if (sub === 'create') {
                    const preset = parts[1] || 'fullstack-dev';
                    const goalText = parts.slice(2).join(' ');
                    const snap = agent.team.createTeam({ preset, goal: goalText, captainModel: agent.provider.r.model });
                    say(c.green(`✓ 已组建团队「${snap.name}」（${snap.members.length} 名队员，预设 ${snap.preset}）`));
                    return;
                }
                if (sub === 'plan') {
                    const goalText = parts.slice(1).join(' ').trim();
                    if (!agent.team.active)
                        agent.team.createTeam({ preset: 'fullstack-dev', goal: goalText, autoAdvance: true, captainModel: agent.provider.r.model });
                    else
                        agent.team.setAutoAdvance(true, { resetCount: true });
                    const prompt = agent.team.buildPlanPrompt({ goal: goalText || agent.team.state.goal, isLocal: isLocalRuntime(agent.provider.r), autoAdvance: true });
                    say(c.green(`✓ 已进入自动 DAG 拆解与多波次启动模式（团队「${agent.team.state.name}」）`));
                    return prompt;
                }
                if (sub === 'waves' || sub === 'dag') {
                    say(agent.team.renderWaveTopologyText());
                    return;
                }
                if (sub === 'report' || sub === 'export') {
                    say(agent.team.exportReportMarkdown());
                    return;
                }
                if (sub === 'auto') {
                    const toggle = (parts[1] || '').toLowerCase();
                    const enable = toggle === 'off' || toggle === 'false' || toggle === '0'
                        ? false
                        : toggle === 'on' || toggle === 'true' || toggle === '1'
                            ? true
                            : !agent.team.state.autoAdvance;
                    const snap = agent.team.setAutoAdvance(enable, { resetCount: enable });
                    say(c.green(`✓ 全自动波次推进已${snap.autoAdvance ? '开启' : '关闭'}（上限 ${snap.maxAutoWaves} 波）`));
                    return;
                }
                if (sub === 'dispatch' || sub === 'run') {
                    const auto = parts.includes('--auto');
                    if (auto)
                        agent.team.setAutoAdvance(true, { resetCount: true });
                    const w = agent.team.buildWaveDispatchPrompt({ isLocal: isLocalRuntime(agent.provider.r) });
                    if (!w) {
                        say(c.dim('当前共享任务板没有处于就绪（READY）状态的待派发任务。'));
                        return;
                    }
                    say(c.green(`✓ 准备派发 ${w.ready.length} 项就绪任务（${w.ready.map(t => t.id).join(', ')}）${auto ? ' · 已开启全自动多波次推进' : ''}`));
                    return w.prompt;
                }
                if (sub === 'dissolve' || sub === 'stop') {
                    agent.team.dissolveTeam('CLI 手动解散');
                    say(c.dim('协作团队已解散。'));
                    return;
                }
                const brief = agent.team.renderBoardPrompt({ memberId: 'captain' });
                say(brief || c.dim('当前未组建多智能体团队。用法：/team create fullstack-dev <总目标> | /team waves | /team dispatch --auto | /team report'));
                return;
            }
            case 'ralph': {
                const trimmed = arg.trim();
                if (!trimmed || trimmed === 'status') {
                    const r = agent.team?.state?.ralph;
                    if (!r) return void say(c.dim('当前未启动 Ralph 迭代。用法：/ralph <修复目标> [--check "npm test"] [--rounds 5]'));
                    say(`Ralph [${r.status}] 第 ${r.round}/${r.maxRounds} 轮 · 目标：${r.goal}${r.checkCommand ? ` · 验收：${r.checkCommand}` : ''}`);
                    return;
                }
                if (trimmed === 'stop' || trimmed === 'clear') {
                    agent.team.stopRalph('CLI 手动停止');
                    say(c.dim('Ralph 迭代已停止。'));
                    return;
                }
                let checkCmd = '';
                let maxRounds = 5;
                let goalText = trimmed;
                const cm = goalText.match(/--check\s+(?:"([^"]+)"|'([^']+)'|(\S+))/);
                if (cm) { checkCmd = cm[1] || cm[2] || cm[3]; goalText = goalText.replace(cm[0], '').trim(); }
                const rm = goalText.match(/--rounds\s+(\d+)/);
                if (rm) { maxRounds = Math.max(1, Math.min(15, Number(rm[1]))); goalText = goalText.replace(rm[0], '').trim(); }
                const { ralph, nextPrompt } = agent.team.initRalph({ goal: goalText, checkCommand: checkCmd, maxRounds });
                say(c.green(`✓ 已启动 Ralph 迭代纠错（上限 ${ralph.maxRounds} 轮${checkCmd ? ` · 验收 ${checkCmd}` : ''}）`));
                return nextPrompt;
            }
            case 'trajectory': {
                const fmt = arg.trim().toLowerCase();
                if (fmt === 'md' || fmt === 'markdown') {
                    say(agent.trajectory.exportMarkdown(session.title));
                    return;
                }
                if (fmt === 'jsonl') {
                    say(agent.trajectory.exportJsonl());
                    return;
                }
                const st = agent.trajectory.stats();
                const cd = diagnoseDeepSeekCache(agent.trajectory.events, agent.provider.r.model);
                say(`轨迹事件 ${st.totalEvents} · 模型 ${st.llmCalls} · 工具 ${st.toolCalls}（错误 ${st.toolErrors}）· 子代理 ${st.subagents} · 团队 ${st.teamEvents}${st.avgCacheHitPct != null ? ` · 缓存命中 ${st.avgCacheHitPct}%` : ''}`);
                if (cd.overallHitPct != null)
                    say(`前缀缓存健康度 [${cd.grade}]：命中 ${cd.overallHitPct}% · 断层 ${cd.cacheDrops} 次 · 约省 $${cd.totalSavedUsd.toFixed(4)}`);
                if (cd.hints?.[0])
                    say(c.dim(`建议：${cd.hints[0]}`));
                say(c.dim('导出完整报告：/trajectory md 或 /trajectory jsonl'));
                return;
            }
            case 'skills': {
                const im = arg.match(/^install\s+(\S+)/);
                if (im) {
                    say(c.dim(`从 GitHub 下载 ${im[1]} …`));
                    const r = await installSkillsFromGithub(im[1]);
                    rt.reloadSkills();
                    for (const x of r)
                        say(c.green(`✓ 已安装 ${x.name}`) + c.dim(`（${x.files} 个文件，${x.path}）`));
                    return;
                }
                if (!skills.length)
                    return void say(c.dim('没有 Skill。把含 SKILL.md 的文件夹放到 ~/.solo/skills/ 或项目 .solo/skills/'));
                for (const s of skills)
                    say(`  ${c.bold(s.name.padEnd(30))} ${c.dim(`${s.source === 'builtin' ? '内置 · ' : ''}${s.label ?? ''} ${s.description.slice(0, 70)}`)}`);
                say(c.dim('\n  点名使用：/名字 要求（或 $名字 要求）；从 GitHub 安装：/skills install <链接>'));
                return;
            }
            case 'doctor': {
                if (arg === 'self' || arg === 'agent') {
                    return '请立即调用 AgentDoctor(action="diagnose") 对当前会话轨迹、真实审计台账报错热点、MCP 与自定义技能进行全面自检，并根据诊断建议执行自愈优化。';
                }
                if (cliDoctorTool) {
                    try {
                        const diag = await cliDoctorTool.run({ action: 'diagnose' }, { cwd });
                        say(c.dim(diag.content));
                    }
                    catch { }
                    if (arg === 'quick')
                        return;
                }
                const r = agent.provider.r;
                say(c.dim(`\n测试 ${r.name} · ${r.model}（${r.family}）的工具调用能力，大约需要半分钟…`));
                await probeModel(r, x => say(`  ${x.status === 'ok' ? c.green('✓') : x.status === 'warn' ? c.yellow('!') : x.status === 'skip' ? c.dim('-') : c.red('✗')} ${x.name.padEnd(10)} ${c.dim(`${x.detail}${x.ms ? ` · ${(x.ms / 1000).toFixed(1)}s` : ''}`)}${x.advice ? `\n      ${c.yellow(x.advice)}` : ''}`));
                return;
            }
            case 'hooks': {
                const list = Object.entries(rt.hooks.cfg).flatMap(([ev, groups]) => (groups ?? []).flatMap(g => (g.hooks ?? []).map(h => [ev, g.matcher, h.command])));
                if (!list.length)
                    return void say(c.dim(`没有 hooks。在 ${PATHS.config} 的 "hooks" 里添加，例如\n  "hooks": { "PostToolUse": [{ "matcher": "Edit|Write", "hooks": [{ "type": "command", "command": "npx prettier --write ." }] }] }`));
                for (const [ev, m, cmd] of list)
                    say(`  ${c.cyan(ev.padEnd(17))} ${c.dim((m || '*').padEnd(14))} ${cmd}`);
                return;
            }
            case 'config':
            case 'status': {
                say(`  配置文件 ${c.dim(PATHS.config)}`);
                say(`  provider ${pname} · 模型 ${agent.provider.r.model} · ${agent.provider.r.baseURL}`);
                say(`  模式 ${MODE_NAME[mode]} · shell ${shell.desc}${shell.kind === 'bash' ? '' : '（安装 Git for Windows 可改用 bash）'}`);
                if (agent.sessionRules.length)
                    say(`  本次会话允许 ${c.dim(agent.sessionRules.join(', '))}`);
                const nHooks = Object.values(rt.hooks.cfg).reduce((n, g) => n + (g ?? []).reduce((k, x) => k + (x.hooks?.length ?? 0), 0), 0);
                say(`  会话 ${c.dim(session.id)} · 上下文约 ${fmtTokens(agent.lastContext)} / ${fmtTokens(agent.provider.r.contextWindow)} tokens`);
                say(`  MCP ${mcpClients.length} 个 · Skills ${skills.length} 个 · hooks ${nHooks} 个 · 项目说明 ${memory.length ? memory.map(m => rt.host.display(cwd, m.path)).join(', ') : '无'}`);
                return;
            }
            default: {
                commands = loadCommands(cwd);
                const custom = commands.find(x => x.name === cmd);
                if (custom)
                    return custom.body.includes('$ARGUMENTS') ? custom.body.replaceAll('$ARGUMENTS', arg) : arg ? `${custom.body}\n\n${arg}` : custom.body;
                const sk = expandSkillInvocation(line, skills);
                if (sk) {
                    say(c.dim(`  使用 Skill：${cmd}`));
                    return sk.text;
                }
                say(c.red(`未知命令 /${cmd}`) + c.dim('（/help 查看全部命令）'));
            }
        }
    };
    /** /workflow：在当前会话里一步步运行工作流 */
    const runWorkflowCli = async (q) => {
        const [id, ...more] = q.split(/\s+/);
        const list = loadWorkflows(host ? null : cwd);
        const wf = id ? list.find(w => w.id === id) ?? list.find(w => w.name === id) : undefined;
        if (!wf) {
            if (id)
                say(c.red(`没有工作流「${id}」`));
            say(c.dim('可用：') + list.map(w => w.id).join(' · '));
            return;
        }
        const inputs = {};
        let rest = more.join(' ').trim();
        for (const inp of wf.inputs) {
            if (rest) {
                inputs[inp.name] = rest;
                rest = '';
                continue;
            }
            const v = ((await input.readLine(`${c.cyan('?')} ${inp.label || inp.name}${inp.required ? '' : c.dim('（可选）')}: `)) ?? '').trim();
            if (!v && inp.required)
                return void say(c.dim('已取消'));
            inputs[inp.name] = v;
        }
        const run = newRun(wf, inputs);
        say(`\n${c.bold(c.magenta('◆ 工作流'))} ${c.bold(wf.name)} ${c.dim(`· ${wf.steps.length} 步 · Esc 停止`)}`);
        let stopped = false;
        let lastError;
        const origError = ui.error.bind(ui);
        ui.error = (m) => {
            lastError = m;
            origError(m);
        };
        const trusted = new Set();
        const total = wf.steps.length;
        const driver = {
            send: async (text, meta) => {
                const sub = meta.kind === 'command' ? ' · 让 AI 修复' : meta.kind === 'approval' ? ' · 按意见调整' : '';
                say(`\n${c.magenta(`── ${meta.index + 1}/${meta.total} ${meta.title}${sub}`)}${meta.agent ? c.dim(` · ${rt.agents.find(a => a.name === meta.agent)?.label ?? meta.agent}`) : ''} ${c.magenta('──')}`);
                lastError = undefined;
                const t0 = Date.now();
                const stop = input.watch(() => {
                    stopped = true;
                    agent.interrupt();
                });
                try {
                    await agent.send(text, { step: meta });
                }
                finally {
                    stop();
                }
                save();
                const last = agent.messages[agent.messages.length - 1];
                const reply = [...agent.messages].reverse().find(m => m.role === 'assistant' && (m.ts ?? 0) >= t0 && m.content.some(b => b.type === 'text'));
                const replyText = reply?.content.filter(b => b.type === 'text').map(b => b.text).join('\n');
                return { aborted: last?.kind === 'interrupt' || stopped, error: lastError, text: replyText };
            },
            run: async (command, step, attempt) => {
                if (wf.scope === 'project' && !trusted.has(command)) {
                    say(c.yellow(`  这条命令来自项目里的工作流文件，确认后运行：`) + c.bold(command));
                    const ans = ((await input.readLine('  [y/N] ')) ?? '').trim().toLowerCase();
                    if (ans !== 'y' && ans !== 'yes')
                        return { code: null, output: '用户拒绝运行这条命令' };
                    trusted.add(command);
                }
                say(`\n${c.magenta(`── ${run.index + 1}/${total} ${step.title}`)} ${c.dim(`$ ${command}${attempt ? `（第 ${attempt + 1} 次）` : ''}`)} ${c.magenta('──')}`);
                const ac = new AbortController();
                const stop = input.watch(() => {
                    stopped = true;
                    ac.abort();
                });
                try {
                    const decs = { stdout: createStreamDecoder(), stderr: createStreamDecoder() }; // 2.6.34：分流流式解码
                    const r = await rt.host.run(command, { cwd, signal: ac.signal, timeout: (step.timeout ?? 600) * 1000, maxBuffer: 5_000_000, onData: (d, s) => { const str = (decs[s] ?? decs.stdout).push(d); if (str) process.stdout.write(c.dim(str)); } });
                    say(r.code === 0 ? c.green('  ✓ 通过') : c.red(`  ✗ 退出码 ${r.timedOut ? '超时' : r.code}`));
                    return { code: r.timedOut ? null : r.code, output: cleanOutput(decodeOutput(r.all)), aborted: r.aborted };
                }
                finally {
                    stop();
                }
            },
            approve: async (step, meta) => {
                say(`\n${c.yellow(`⏸ ${meta.index + 1}/${meta.total} ${step.title}`)}：${meta.display}`);
                const ans = ((await input.readLine(`  继续？${c.dim('[Y 继续 / n 停止 / 或者写修改意见]')} `)) ?? 'n').trim();
                if (!ans || /^y(es)?$/i.test(ans))
                    return 'continue';
                if (/^n(o)?$/i.test(ans))
                    return 'stop';
                return { feedback: ans };
            },
            update: () => { },
            setupTeam: (spec) => {
                const snap = agent.team.createTeam({ ...spec, captainModel: agent.provider.r.model });
                say(c.green(`✓ 已预初始化协作团队「${snap.name}」（${snap.members.length} 名队员 / ${snap.tasks.length} 项 DAG 任务${snap.autoAdvance ? ' / 全自动波次' : ''}）`));
            },
            notice: (level, text) => (level === 'error' ? origError(text) : level === 'warn' ? ui.warn(text) : ui.info(text)),
            agentLabel: n => rt.agents.find(a => a.name === n)?.label ?? n,
            stopped: () => stopped,
        };
        try {
            const result = await runWorkflow(run, driver);
            const done = run.statuses.filter(x => x === 'done').length;
            say(`\n${result === 'done' ? c.green(`✓ 工作流完成（${done}/${wf.steps.length} 步）`) : result === 'stopped' ? c.yellow(`■ 工作流已停止（完成 ${done}/${wf.steps.length} 步）`) : c.red(`✗ 工作流在第 ${run.index + 1} 步失败：${run.notes[run.index] || ''}`)}`);
        }
        finally {
            ui.error = origError;
            statusLine();
        }
    };
    /** # 内容：记到项目说明 SOLO.md */
    const remember = async (text) => {
        const file = await appendMemory(rt.host, cwd, text);
        agent.pendingNotes.push(`[The user added this to the project instructions (SOLO.md): ${text}]`);
        say(c.green(`✓ 已记到 ${rt.host.display(cwd, file)}`));
    };
    /** !命令：直接运行，输出加入下一条消息的上下文 */
    const bang = async (cmd) => {
        const ctrl = new AbortController();
        const stop = input.watch(() => ctrl.abort());
        const live = wrapUI(ui, { toolProgress: (d) => void process.stdout.write(c.dim(d)) });
        try {
            live.toolStart(shellTool.name, cmd);
            ui.status(null);
            const t0 = Date.now();
            const o = await shellTool.run({ command: cmd }, {
                cwd, signal: ctrl.signal, ui: live, readState: agent.readState, recordChange() { }, runSubagent: async () => ({ text: '', agentId: '' }),
            });
            if (!String(o.content).endsWith('\n'))
                process.stdout.write('\n');
            live.toolEnd(shellTool.name, { ...o, isError: o.isError, display: o.display }, Date.now() - t0);
            agent.pendingNotes.push(`[The user ran this shell command directly: ${cmd}]\nOutput:\n${String(o.content).slice(0, 10_000)}`);
        }
        catch (e) {
            ui.error(e.message);
        }
        finally {
            stop();
        }
    };
    // 恢复会话
    if (args.cont) {
        const last = listSessions(cwd, 1, host?.id)[0];
        const s = last && loadSession(last.id);
        if (s)
            restore(s);
    }
    else if (args.resume) {
        const s = args.resume === true ? await pickSession() : loadSession(args.resume);
        if (s)
            restore(s);
        else if (args.resume !== true)
            say(c.yellow(`找不到会话 ${args.resume}`));
    }
    banner();
    if (agent.messages.length)
        say(c.green(`  ↺ 已恢复会话：${session.title || '(无标题)'}`) + c.dim(`（${agent.messages.filter(m => m.role === 'user').length} 条消息）`));
    process.on('exit', () => {
        if (process.stdin.isTTY)
            process.stdin.setRawMode(false);
    });
    const first = args.positional.join(' ').trim();
    if (first)
        await run(first);
    for (;;) {
        const line = await input.readLine(promptStr(), completer);
        if (line === null)
            break;
        const text = line.trim();
        if (!text)
            continue;
        try {
            if (text.startsWith('/') && !text.startsWith('//') && !/^\/[\w.-]+\//.test(text)) {
                const res = await slash(text);
                if (res === 'exit')
                    break;
                if (typeof res === 'string')
                    await run(res);
                continue;
            }
            if (text.startsWith('!')) {
                await bang(text.slice(1).trim());
                continue;
            }
            if (/^\$[\w.-]+/.test(text)) {
                const sk = expandSkillInvocation(text, skills);
                if (sk) {
                    say(c.dim(`  使用 Skill：${text.slice(1).split(/\s/)[0]}`));
                    await run(sk.text);
                    continue;
                }
            }
            if (/^#\s+\S/.test(text) && !text.includes('\n')) {
                await remember(text.replace(/^#\s+/, ''));
                continue;
            }
            await run(text);
        }
        catch (e) {
            ui.error(e?.message ?? String(e));
        }
    }
    cleanup();
    say(c.dim(`\n会话已保存。继续这次对话：solo -c`));
    finish(0);
}
main().catch(e => {
    if (process.stdin.isTTY)
        process.stdin.setRawMode(false);
    process.stderr.write(c.red(`✗ ${e?.stack ?? e}`) + '\n');
    process.exit(1);
});
