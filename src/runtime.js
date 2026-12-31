import { Agent } from './agent.js';
import { PATHS, allProfiles, crossVerifyProfile, fastModelSpec, parseModelSpec, resolveProfile } from './config.js';
import { EvidenceStore } from './evidence-store.js';
import { TrajectoryStore, createDefaultHarnessKernel } from './deepseek-harness.js';
import { AgentTeam } from './agent-team.js';
import { makeAgentTeamTool } from './tools/agent-team.js';
import { AwdpTransactions } from './awdp.js';
import { makeAwdpTool } from './tools/awdp.js';
import { createProvider } from './providers/index.js';
import { buildTools, subagentTools } from './tools/index.js';
import { Hooks } from './hooks.js';
import { DEFAULT_AGENT, mergeAgents } from './agents.js';
import { makeTaskTool } from './tools/agent.js';
import { makeSkillTool } from './tools/skill.js';
import { makeWebSearchTool } from './tools/websearch.js';
import { localDirFor, makeLocalTools } from './tools/local.js';
import { localHost } from './host.js';
import { loadMemoryIndex, memoryDir, memoryPrompt, recallInstincts } from './automem.js';
import { Snapshots } from './snapshot.js';
import { makeCompetitionTool } from './competition.js';
import { PortableCheckTool } from './tools/portable.js';
import { listFiles } from './tools/search.js';
import { isLocalRuntime } from './local-provider.js';
import { normalizeWorkDomain, workDomainGuide } from './work-modes.js';
import { buildCtfPersonaPrompt } from './ctf-persona.js';
import { refreshWslEnv, wslSummaryCached } from './wsl-env.js';
import { capabilitySummary, refreshCapabilitySnapshot, readCapabilitySnapshot } from './capability-fusion.js';
import { probePythonEnv, pySummaryCached } from './pyenv.js';
import { bindInferredDomain, inferredDomainLock, inferWorkDomain, isSentinelTool } from './tool-domains.js';
import { sentinelHandoffBlock } from './sentinel-supervisor.js';
import { MEMORY_BUDGET, agentDirs, buildCustomAgentPrompt, buildSystemPrompt, bundledSkillsDir, gitInfo, loadAgents, loadCommands, loadMemoryOn, loadSkills, projectLayout, skillDirs, toolboxSummary } from './prompt.js';
import { uniqueToolNames } from './mcp.js';
/**
 * 本地模型（Strata / Ollama / LM Studio 等）的工作守则，按请求时的模型动态追加到系统提示末尾。
 * role：'main' 主会话 / 'sub' 子 Agent；hybrid：'fast' 档子 Agent 跑在云端（「本地模式下的子 Agent」选了按设置）。
 */
export function localModelGuide(role = 'main', { hybrid = false } = {}) {
    if (role === 'sub')
        return `

# 本地模型工作方式
你运行在用户本机的模型上：每一步都比云端慢，上下文也更紧。
- 互不依赖的只读查询放在同一轮一起发；先搜索定位，只读需要的行范围，不重复读同一段。
- 工具参数必须是完整合法的 JSON；不确定的值先查，不要猜。
- 汇报只写结论、关键文件路径和证据，不复述工具输出。`;
    return `

# 本地模型工作方式
你运行在用户本机的模型上：每一步都比云端慢，上下文也更紧，所以用少而准的步骤做事。
- 互不依赖的只读查询（读几个文件、搜几个关键词）放在同一轮一起发，省掉来回——本机每多一轮都要重新思考一遍；改文件、跑会改东西的命令一次一个，看完结果再决定下一步。
- 复杂多步骤任务（编程开发、代码安全审计、取证分析、攻防/逆向、长文档导出或表格整理）优先调用 \`Workflow(action="recommend", query="...")\` 匹配「本地友好」工作流（如 \`local-steady\`、\`server-forensics\`、\`web-pentest-ctf\`、\`daily-doc-polish\`），再用 \`Workflow(action="run", ...)\` 按小步推进，避免在单轮对话里撑爆上下文。
- 先定位再读：优先用原生极速 CLI（\`$SOLO_TOOL_FD\` / \`$SOLO_TOOL_RG\` / \`$SOLO_TOOL_DUCKDB\` / \`$SOLO_TOOL_STARMEM\` 等）或搜索工具缩到目标位置，只读需要的行范围；不要整文件、整目录地读，也不要重复读已经看过的内容。
- 改之前先读到要改的那几行；每次只改一处并保持改动最小，改完立刻用最相关的命令或测试验证。
- 工具参数必须是完整合法的 JSON，路径和命令照实填写；不确定的值先查，不要猜。
- 任务超过三步时先用任务清单列出步骤并逐项勾掉；重要事实写进 Notes，别指望靠长上下文记住。
${hybrid
        ? '- 探索类子 Agent（explore / recon / solver）跑在云端模型上、可以并行：大范围搜索、通读大量文件交给它们，省下本机的上下文和时间；改文件、跑命令自己做。'
        : '- 本地模型下不开子 Agent（本机一次只跑一个模型请求，没有 Task 工具）：所有事情自己一步一步做；需要“换个视角”检查时，自己按审查员的标准重读一遍改动。'}
- 回答简短直接：先给结论和改动位置，不复述工具输出，不写大段铺垫。`;
}
export const LOCAL_MODEL_GUIDE = localModelGuide('main');
const EFFORT_LEVELS = ['off', 'low', 'medium', 'high', 'xhigh', 'max'];
/**
 * 0.99.17：子 Agent 的思考力度。以前一律照搬主会话的力度——
 * 主会话开 max 时，换到便宜快模型上的 explore 也按 max 想，又慢又贵。现在按顺序取：
 * 智能体定义里的 effort（.md 头部 effort: low）→ 设置的 subagentEffort → 子 Agent 换了模型时那个服务自己设的 effort → 主会话的力度。
 */
export function subagentEffort(cfg = {}, def = {}, otherProfileName, mainEffort) {
    const ok = v => (typeof v === 'string' && EFFORT_LEVELS.includes(v) ? v : undefined);
    return ok(def?.effort) ?? ok(cfg.subagentEffort) ?? (otherProfileName ? ok(cfg.providers?.[otherProfileName]?.effort) : undefined) ?? mainEffort;
}
/**
 * 0.99.14：用户说“没怎么看见派子 Agent，想派得多一点”。只给能派子 Agent 的会话（云端主模型），
 * 按请求时的模型追加在系统提示末尾（本地模型不开子 Agent，不带这段，也不占本机上下文）。
 * 设置「多派子 Agent」（cfg.delegateMore === false）可关。names：这个会话能用的子 Agent 名。
 */
export function delegationGuide(names = []) {
    const has = n => names.includes(n);
    const lines = [
        has('explore') ? '- Any investigation that needs more than about 3 reads / searches, or spans several files, modules or questions → Task "explore". Several areas or questions → several Task calls in ONE response so they run in parallel. Keep only their conclusions here.' : '',
        has('plan') ? '- Before implementing a non-trivial feature or refactor (3+ files, or a design choice to make) → Task "plan" first.' : '',
        has('reviewer') ? '- After a code change that touches 2+ files or roughly 40+ lines → Task "reviewer" on the change (start it together with the tests, in the same response) before you report done; fix what it confirms.' : '',
        has('tester') ? '- Writing or fixing more than one test → Task "tester".' : '',
        has('worker') ? '- An independent change that does not touch the files you are editing → Task "worker" with run_in_background: true, and keep working on your part.' : '',
        has('fusion') ? '- A request that crosses attack-defense, forensics, incident response and programming, or mixes Windows/WSL/desktop control → Task "fusion" first to map boundaries, tools, evidence and parallel branches; run independent read-only branches in parallel, then let the main agent perform edits and UI actions.' : '',
        has('ir') ? '- A live incident, containment, timeline or recovery request → Task "ir" for read-only evidence collection and a reversible response plan; keep containment and recovery actions under the main agent approval path.' : '',
    ].filter(Boolean);
    if (!lines.length)
        return '';
    return `

# Sub-agents — use them often
The user wants you to delegate more. Default to handing work to sub-agents (Task) instead of doing every step in this conversation:
${lines.join('\n')}
- Do yourself only: 1-2 step lookups, the edits themselves, and the final verification run.`;
}

/** DeepSeek 专属执行、Harness 与多智能体协作团队守则 */
export function deepseekGuide(role = 'main') {
    if (role === 'sub')
        return `

# DeepSeek 协同守则
- 思考简洁聚焦后立刻发起工具调用，不要只输出口头计划；独立的只读查询合并在同一次 \`tool_calls\` 中并发发出（单步可并发最多 10 个只读调用）。
- 若主会话启用了 \`AgentTeam\` 共享任务板：先用 \`AgentTeam(action="read_mailbox")\` 查看交接，用 \`claim_task\`（携带 \`expected_version\`）原子认领就绪任务，完成后用 \`submit_review\` 或 \`complete_task\` 回写并通知下游。
- 所有工具参数保持严格合法 JSON；汇报只给已验证的结论、文件路径与命令证据。`;
    return `

# DeepSeek 执行与工作流优化守则（DeepSeek Harness · 多智能体团队）
- 思考收敛后立刻行动：需要查文件、跑命令或启动工作流时直接在当前轮发起 \`tool_calls\`，绝不以“接下来我将…”结束回复。
- 前缀缓存稳定优先：保持对话前缀与工具定义稳定以最大化 DeepSeek Prefix Cache 命中率（命中缓存可节省 90%+ 输入成本）。
- 高并发与模型分层提速（在线模式无并发限制）：
  - 多个互不依赖的只读探测（Read / Grep / Glob / 只读命令探针）尽量合并在同一轮回复中并发调用（单步可并发 10 个）。
  - 主模型（如 \`deepseek-v4-pro\` / \`deepseek-reasoner\`）负责架构拆解、决策与复核；并行调研、实现与测试可派发 \`Task\` 子 Agent（自动路由至轻量快模型如 \`deepseek-v4.1-flash\`），需要复用当前会话完整分析成果时设置 \`fork_context: true\`（上下文继承派生）。
- 多智能体协作团队（\`AgentTeam\`）：
  - 面对跨模块开发、大型重构、深度研报或复杂攻防/取证攻坚，调用 \`AgentTeam(action="create_team", preset, goal, tasks)\` 建立共享任务 DAG（支持 \`blocked_by\` 依赖门控、CAS 乐观锁 \`expected_version\` 原子认领、队员点对点邮箱与交叉复核闸门），再在同一轮并发派出多个 \`Task\` 并传入 \`team_task_id\`（系统自动 CAS 认领、注入上游产物与邮箱、完成后自动解锁下游波次）；切勿让并行队员同时编辑同一个文件。
  - 面对需要反复编译/测试收敛的顽固缺陷，使用 \`AgentTeam(action="ralph_init")\` 或 \`ralph-iterative-fix\` 工作流执行每轮全新上下文 + 结构化交接单 + 确定性验收命令的 Ralph 迭代纠错循环。
- 自动工作流调度：遇到多步骤工程/研究/安全任务优先调用 \`Workflow(action="recommend", query="...")\`，高置信度匹配时直接启动（含 \`deepseek-agent-team\`、\`ralph-iterative-fix\`、\`deepseek-deep-architect\`）。
- 严守真实证据：涉及代码改动、取证结论或安全核验，必须以工具真实返回为准，输出严格匹配格式要求。`;
}

/** 2.37.0：GLM-5.4（Loop Transformer 长思考旗舰）专属执行与工具调用守则 */
export function isGlm54Plus(model) {
    return /glm-(?:5[.-][4-9]|[6-9])/i.test(String(model ?? ''));
}
export function glm54Guide(role = 'main') {
    if (role === 'sub')
        return `

# GLM-5.4 协同守则
- 推理聚焦核心约束后立刻调用工具，避免在简单步骤上过度循环反思；互不依赖的只读探测合并在同一次 \`tool_calls\` 中并发发出。
- 所有工具参数输出严格合法 JSON；汇报只给已验证的实证结论、文件路径、偏移与真实回显。`;
    return `

# GLM-5.4 执行优化守则（Loop Transformer 长思考适配）
- 思考收敛即行动：明确关键路径后立刻发起 \`tool_calls\`，避免在常规读取或简单核查上做超长反思拖慢首字响应；复杂逆向、密码学或漏洞链推导时充分利用深度推理。
- 批量并行提速：互不依赖的只读探测、文件清点与多路线验证尽量打包在同一轮并发发出；所有工具调用参数保持严格合法 JSON，不在正文里伪造 XML/文本工具标签。
- 多模态原生直看：需要核对截图、二维码、验证码或页面结构时可直接结合图像输入与本地工具交叉验证，不凭空猜测。`;
}

/** Chat 日常模式动态切换守则（仅在顶部切换到 Chat 时追加，Work 模式不额外增加提示词开销） */
// Select between two constant ordinary-writing guides. Never interpolate
// conversation content into the system prompt, and do not persist a choice
// across turns. Ignore tool results, automatic nudges and older user turns.
function focusedWritingTurn(messages) {
    // Read one real request normally, and at most one more for a short
    // correction or handoff. Never infer a decision from an assistant or tool message.
    function* requests() {
        for (let i = (messages?.length ?? 0) - 1; i >= 0; i--) {
            const m = messages[i];
            if (m?.role !== 'user' || m.kind) continue;
            let text = typeof m.content === 'string' ? m.content : null;
            if (Array.isArray(m.content)) {
                if (m.content.some(b => b?.type === 'tool_result')) continue;
                for (let j = m.content.length - 1; j >= 0; j--) {
                    const b = m.content[j];
                    if (b?.type === 'text' && typeof b.text === 'string') { text = b.text; break; }
                }
            }
            if (text == null) return;
            // Inspect only the request and optional style, never the template's
            // own examples. Unknown form revisions retain their focused guide.
            const directForm = text.startsWith('【工作流「文档起草 · 润色与导出」') &&
                /^[^\n]*\n请代我写消息，不代发，不导出。/.test(text);
            if (directForm) {
                const marker = '\n\n写作请求与材料：\n';
                const start = text.indexOf(marker);
                if (start < 0) { yield { plain: '', form: true }; return; }
                text = text.slice(start + marker.length);
            }
            const form = text.startsWith('【工作流「文档起草 · 润色与导出」') &&
                text.includes('按 daily-writing 原则处理以下两栏');
            if (form) {
                const start = '\n\n写作请求与材料：\n';
                const from = text.indexOf(start);
                const end = text.lastIndexOf('\n\n本轮只进行适用的一项：');
                if (from < 0 || end < from) { yield { plain: '', form: true }; return; }
                text = text.slice(from + start.length, end);
            }
            const plain = text.replace(/“[^”]*”|「[^」]*」|‘[^’]*’|"[^"\r\n]*"/g, ' ');
            yield { plain, form, fromForm: form || directForm };
        }
    }
    const recent = requests();
    const current = recent.next().value;
    if (!current) return false;
    const { plain, form } = current;
    let prior;
    const previousRequest = () => (prior ??= recent.next()).value;
    let ask = false;
    for (const match of plain.matchAll(/(?:不用|别|无需|不必|不要|不需要)(?:再|先)?问|直接(?:写|交稿|给我成稿)|(?:先|只|就)(?:只|先|向我)?问(?:我|一|清|个)?|问我一(?:个|句|件)|等我(?:回答|回复|确认)再写/g))
        ask = /^(?:先|只|就|问我|等我)/.test(match[0]);
    if (ask) return true;
    if (/逐字|原样|一字不|别动|不许动|其余不|其他不|只把|只替换|只改(?!时间|日期|地点)|标点|空格|原封不动|分成.{0,3}行|每行|逐行|照抄/.test(plain)) return form;
    // true = focused questions/form, false = ordinary Chat, strings select
    // a fixed writing or advice guide. None of these grants authorization.
    const cues = /((?:不要|不用|别|避免|不想|不需要)(?:写得|写成|太|那么|再)?(?:口语|像聊天|日常说法)|(?:改为|改成|写得|用)?正式(?:一点|公文|通知|书面|语气))|口语|日常说法|像聊天|说人话|(?:别|不要)(?:太|那么)?(?:官方|书面|官腔|像公文)|口头提醒|像平时(?:说话|聊天)|短消息|简短提醒|提示牌|只输出(?:消息|牌|正文)|只给(?:牌|正文|改写)|能直接贴|群里发|发到群里|能直接(?:发|复制)|(?:只要|只给|就给|只写|只留|就要)(?:我)?(?:一|1)(?:句|条|版)|直接给(?:我)?(?:成句|一句|一条)/g;
    let short = false;
    // Capture 1 is a correction away from conversational wording.
    for (const match of plain.matchAll(cues)) short = !match[1];
    // Direct messages have a sender and an intended reader. Do not infer
    // either from a quoted example or turn a discussion into a draft.
    const addressed = !/先讨论|讨论一下|解释一下|分析一下|只分析|只解释|只评价|不要代写|不用代写|别代写|暂不代写|先别写|不要起草|只看语气/.test(plain) &&
        /短信|短消息|微信|私信|发给|转告|代写|代发言|(?:帮|替|代)我.{0,12}(?:问|说|告诉|提醒|通知|回|请|转达|写信)|(?:给|向|跟|对)(?!我(?:写|讲|解释|分析|介绍|说)).{1,16}(?:说|问|请假|写.{0,5}(?:消息|信|回复|留言)|发|回|通知|打招呼|道歉|致谢)|(?:回复|提醒|告诉|通知|转达)(?:我(?:弟|哥|爸|妈|姐|妹|的)|他|她|您|对方|家人|同事|老师|朋友|客户|邻居|室友)/.test(plain);
    const single = /(?:只|就|仅|用|写|合成|压成|改成|拼成|回|发|要|限|给|出)(?:要|写|给|输出|留|用|说|回|我|那|这一|一个)?(?:一|1)句|(?:一|1)句话|(?:一|1)句(?:能|可以|发|可|就|完整)/.test(plain);
    const excluded = /先确认|等我确认|不需要写|先停|只帮我分析|别起草|取消订阅|取消订单|取消勾选|取消关注|取消自动续费|先讨论|先别|暂不写|只分析|不要写稿|先不写|不要起草|只比较|只讨论|仅分析|不需要代写|只解释|只评价|不代写|不要代写|不用代写|不要写(?:稿|通知|消息|正文)|什么意思|解释一下|分析一下|该不该|怎么理解/;
    const change = /改(?:为|成).{0,12}(?:周[一二三四五六日天末]|星期|[0-9两二三四五六七八九十]点|上午|下午|晚上|线上|线下)|缺席|请假|不去|不来|去不了|来不了|到不了|不参加|不出席|退出|迟到|晚到|早退|照常|照旧|照办|如期|取消|改期|延期|推迟|顺延|改到|挪到|换到|换班|调班|换.{0,10}班|代班|停办|暂停|另约|不打了|赶不上|暂缓|推后|恢复原定|顶班|替班|顶替|调到|改在|改回|改发|停一次|停课|推到|改时间|改地点|不来了|参加不了|不能参加|没法参加|无法参加|照原|临时有事|不方便参加|不方便去|另行通知|如常|改线上/;
    const drafting = /拟一|写条|群公告|群消息|向.{1,10}说|发给|跟.{1,12}说|通知|消息|短信|微信|群里|群发|公告|转告|回复|告诉|请假条|代写|写一|帮我.{0,14}(?:说|回|写)|给.{0,12}写/;
    if (!excluded.test(plain)) {
        let applies = change.test(plain) && (addressed || current.fromForm || drafting.test(plain));
        if (!applies && plain.length <= 160 && (change.test(plain) || /改口|改成|换成|还是|其余不变|其他不变|刚才那|上一版|只改时间/.test(plain))) {
            const previous = previousRequest();
            applies = !!previous && !excluded.test(previous.plain) && (change.test(previous.plain) || change.test(plain)) &&
                (previous.fromForm || drafting.test(previous.plain));
        }
        if (applies && !/分钟.{0,90}(?:倒推|排一|赶不上就直说|能按时|来得及吗)/.test(plain)) return 'arrangement';
    }
    // Ordinary text advice needs the user's constraints, not draft examples.
    // A bare handoff after drafting is about wording, not a new choice.
    const prose = /润色|改写|代写|写一|写个|写封|写条|起草|邮件|消息|短信|通知|回复|措辞|总结|翻译|原文|续写|拟稿|转述|解释这句/;
    const explicitMessage = /发给|转告|跟.{1,12}说|告诉|提醒|群里|问(?:他|她|对方)|微信|请假条|写给/;
    const action = /导出|保存到|写入|发送给|帮我发|下单|预订|预定|设置提醒|打开文件|删除|执行命令|下载|上传|创建文件|调用工具|运行程序/;
    // Local arithmetic for short, ordinary scheduling questions. Emit only
    // computed numbers and fixed labels, never user text or executable code.
    function clockFacts(request) {
        const timing = /哪件放|排个|几点|何时|多久|多长时间|来得及|赶得上|赶不上|接得上|最早|最晚|最迟|倒推|排一下|安排|时间表|余量|还差|能否|能不能|能.{0,8}吗|什么时候|顺序|时间够|还有空|按时|怎么排/;
        if (request.length > 640 || !timing.test(request) ||
            !/点|分钟|小时|刻钟|[0-9][：:][0-9]|倒推|出发|出门|到达|开工/.test(request)) return '';
        const chinese = word => {
            if (word === '两') return 2;
            if (word.length > 4 || /两|十.*十/.test(word)) return '未知';
            const digit = s => '零一二三四五六七八九'.indexOf(s);
            if (!word.includes('十')) return [...word].reduce((n,d)=>10*n+digit(d),0);
            const [a,b] = word.split('十');
            return 10*(a ? digit(a) : 1) + (b ? digit(b) : 0);
        };
        const normalize = text => text.normalize('NFKC').replace(/\s+/g,'')
            .replace(/[零一二三四五六七八九十两]+/g, word => String(chinese(word)))
            .replace(/(\d+)个?半小时/g, (_,h)=>(+h*60+30)+'分钟')
            .replace(/半(?:个)?小时/g,'30分钟').replace(/([13])刻钟/g,(_,n)=>(+n*15)+'分钟');
        function parse(text) {
            const times=[], spans=[], cues=[], clockCues=[];
            let last=0, invalid=false, day=0, clockEnd=0;
            let raw=normalize(text);
            if (/未知|半天|\d秒|约[0-9]|大约|约需|差不多|左右|\d几分钟|\d几小时|多分钟|大概|时区|夏令时|\d[.]\d|\d(?:分钟|小时)?(?:到|至|[-~—])\d+(?:分钟|小时)/.test(raw)) return null;
            raw=raw.replace(/(?<![\d.:])(?:(凌晨|早上|上午|中午|下午|傍晚|晚上|夜里))?(\d{1,2})(?::(\d{2})(?![\d:])|点(?:(半|[13]刻)|(\d{1,2})分?(?![\d钟]))?)/g,
                (match,period,h,colon,part,minute,offset)=>{
                    let hour=+h;
                    const min=part ? (part==='半'?30:+part[0]*15) : +(colon||minute||0);
                    if (hour>23 || min>59) { invalid=true; return '#'; }
                    if (hour<12 && /下午|傍晚|晚上|夜里/.test(period)) hour+=12;
                    if (hour===12 && /凌晨|夜里|晚上/.test(period)) hour=0;
                    const before=raw.slice(clockEnd,offset);
                    const nextDay=/明天|次日|翌日|第二天|第2天/.test(before);
                    if(nextDay && times.length)day=1;
                    if(/今天|当日/.test(before))day=0;
                    if(!nextDay && times.at(-1)>=20*60 && times.at(-1)<1440 && hour<5 &&
                        /凌晨|半夜|跨夜|过午夜/.test(before+period))day=1;
                    times.push(day*1440+hour*60+min);
                    clockCues.push(before.slice(-12));
                    clockEnd=offset+match.length;
                    return '#';
                });
            for(const m of raw.matchAll(/(?<![\d.])(?:(\d{1,2})个?小时(?:(\d{1,2})分(?:钟)?)?|(\d{1,3})分钟)/g)){
                const n=+(m[1]||0)*60 + +(m[2]||m[3]||0);
                if(n>0 && n<1440) {
                    spans.push(n);
                    cues.push(raw.slice(last,m.index).slice(-20));
                }
                last=m.index+m[0].length;
            }
            return invalid ? null : {times,spans,cues,clockCues};
        }
        let now=parse(request);
        if (!now) return '';
        let context=request;
        // Limit carry-over to one real request. Never add superseded times
        // to a corrected deadline or silently reuse durations after a reset.
        const correction=/改成|改为|改到|改了|刚通知|按新/.test(request);
        const follow=correction || /还是原|之前说|刚才|到场|能用|定了|开工算|从最迟|按时带走|先去.{0,12}回|另需|接着|再走/.test(request);
        if (request.length<=200 && follow && !/换个|另一件|新问题|重新开始|不算之前/.test(request)) {
            const prev=previousRequest();
            if(prev && !prev.fromForm && prev.plain.length<=400 && !prose.test(prev.plain)){
                const earlier=parse(prev.plain);
                if(earlier && (earlier.times.length || earlier.spans.length)){
                    if(!now.spans.length) {
                        now.spans=earlier.spans;
                        now.cues=earlier.cues;
                    } else if(!correction && earlier.spans.length) {
                        // A stated deadline followed by the work needed before
                        // it is not necessarily in chronological order.
                        const before=/出炉后|结束后|完成后/.test(prev.plain);
                        now.spans=before?now.spans.concat(earlier.spans):earlier.spans.concat(now.spans);
                        now.cues=before?now.cues.concat(earlier.cues):earlier.cues.concat(now.cues);
                    }
                    if(!now.times.length) { now.times=earlier.times; now.clockCues=earlier.clockCues; }
                    else if(!correction && /先去.{0,12}回/.test(request)) {
                        now.times=earlier.times.concat(now.times);
                        now.clockCues=earlier.clockCues.concat(now.clockCues);
                    }
                    else if(!correction && /能用|按时带走/.test(request)) {
                        now.times=now.times.concat(earlier.times);
                        now.clockCues=now.clockCues.concat(earlier.clockCues);
                    }
                    context=prev.plain+'。'+request;
                }
            }
        }
        const times=[...new Set(now.times)], spans=now.spans;
        if ((!times.length && !spans.length) || times.length>6 || spans.length>6) return '';
        const fmt=n=>{
            const day=Math.floor(n/1440), m=n-day*1440;
            const pad=x=>String(x).padStart(2,'0');
            return (day===0?'':day===1?'次日':day===-1?'前日':day+'日偏移')+pad(Math.floor(m/60))+':'+pad(m%60);
        };
        const lines=[times.length?'时刻：'+times.map(fmt).join('、'):'未识别明确时刻'];
        const sorted=[...times].sort((a,b)=>a-b);
        for(let i=1;i<sorted.length;i++)lines.push(fmt(sorted[i-1])+'至'+fmt(sorted[i])+'相差'+(sorted[i]-sorted[i-1])+'分');
        if(!spans.length)return lines.concat('未识别明确时长。若需路程时长，只问单程用时。').join('\n');
        const reverse=/最晚|最迟|倒推|几点.{0,6}(?:出发|出门|开始收拾|开工)/.test(request) &&
            !/最早.{0,8}(?:结束|完成|到达)|几点出发.{0,8}几点到/.test(request);
        // A mention of the current time is not the deadline.
        const targets=now.times.filter((_,i)=>!/(?:现在|此刻|当前)(?:是|才|已经)?$/.test(now.clockCues[i]||''));
        const anchor=reverse?(targets.at(-1)??times.at(-1)):times[0];
        const lead=now.cues.findIndex(x=>/提前|休息|空出/.test(x));
        function chain(label,steps){
            const total=steps.reduce((n,d)=>n+d,0);
            let line=label+'：'+steps.join('+')+'，共'+total+'分';
            if(anchor!==undefined){
                let cur=reverse?anchor-total:anchor;
                line+='；'+[fmt(cur),...steps.map(d=>fmt(cur+=d))].join('→');
            }
            if(anchor!==undefined){
                let start=reverse?anchor-total:anchor;
                const ranges=steps.map((n,i)=>{
                    const from=start;
                    start+=n;
                    return '第'+(i+1)+'段 '+fmt(from)+'–'+fmt(start)+'（'+n+'分）';
                });
                line+='。从'+fmt(reverse?anchor-total:anchor)+'开始。'+ranges.join('；');
                if(reverse){
                    if(lead===0 && steps.length===3 && /走|路上|车程|通勤/.test(context)){
                        line+='。若第二段是路程，出门时刻为'+fmt(anchor-total+steps[0])+'，到场时刻为'+fmt(anchor-steps[2])+'。';
                    }
                    line+='。若符合题意，直接以“最晚'+fmt(anchor-total)+'开始”开头，逐段对应原动作。最后时刻是截止，不是开始。';
                }
            }
            if(times.length===2 && !reverse && times[1]>=anchor){
                const margin=times[1]-anchor-total;
                line+='；相对'+fmt(times[1])+(margin===0?'正好':(margin<0?'晚':'提前')+Math.abs(margin)+'分');
            }
            lines.push(line);
        }
        if(spans.length===2 && /往返一样|往返相同|来回一样|回程一样/.test(context) && /任一家|任意一家|两家都|各家都/.test(context) && /之间|两店间|两地间/.test(context)){
            chain('若两段往返等长且中间转场一次',[spans[0],spans[1],spans[0]]);
        } else {
            const steps=lead===0 ? spans.slice(1).concat(spans[0]) : spans;
            const wait=now.cues.findIndex(x=>/自动|机器|洗衣机|自己印|无人|等待|静置|醒发|晾干|干透|冷却|烘烤|烤箱|放$/.test(x));
            const simultaneous=now.cues.findIndex(x=>/同时|期间|并行|趁/.test(x));
            const left=wait>=0?wait:simultaneous-1;
            let right=left+1;
            if(left>=0 && /结束后|完成后|出炉后|洗完|干后|然后才能/.test(now.cues[right]||''))right++;
            const overlap=left>=0 && right<spans.length &&
                !/不能重叠|不能同时|不能并行|不得并行|全程看着|全程守着|必须依次/.test(context) &&
                !/结束后|完成后|才能|都好后|出炉后|洗完|干后|取出后|之后|然后|接着|再等|再走|随后|等待结束|完毕|才可以|后放|后再/.test(now.cues[right]);
            if(overlap){
                const a=spans[left],b=spans[right], plan=spans.slice();
                plan[left]=Math.max(a,b);plan.splice(right,1);
                chain('若'+a+'与'+b+'重叠（同时开始，等待期间做独立任务）',plan);
                if(anchor!==undefined && !reverse){
                    const start=anchor+spans.slice(0,left).reduce((n,d)=>n+d,0);
                    lines.push('并行段从'+fmt(start)+'开始，分别在'+fmt(start+a)+'和'+fmt(start+b)+'完成。');
                }
            } else if(times.length===4 && /固定|连续/.test(context)) {
                lines.push('先扣掉固定时段，把连续任务分别放入能容纳它的空档。任务时长：'+spans.join('、')+'分。');
                if(spans.length===2 && times[0]===sorted[0] && times[1]===sorted[3]){
                    const [a,b,c,d]=sorted;
                    for(const [x,y] of [spans,[spans[1],spans[0]]]){
                        if(a+x<=b && c+y<=d){
                            lines.push('若中段固定，可排：'+fmt(a)+'–'+fmt(a+x)+'做'+x+'分钟任务；'+fmt(b)+'–'+fmt(c)+'固定不动；'+fmt(c)+'–'+fmt(c+y)+'做'+y+'分钟任务。空余保留。');
                            break;
                        }
                    }
                }
            } else chain('若全部依次计时（含提前量）',steps);
            if(reverse && anchor!==undefined && !overlap && !/固定/.test(context)){
                const total=steps.reduce((n,d)=>n+d,0);
                lines.push('倒推起点='+fmt(anchor)+'减'+total+'分钟='+fmt(anchor-total)+(lead>=0?'；提前量已包含，不能重复扣除。':'。'));
            }
        }
        if(!times.length && reverse)lines.push('缺截止时刻时只问应在几点到达或活动几点开始。无需询问当前时间。');
        return lines.join('\n');
    }
    if(!current.fromForm && !prose.test(plain.replace(/刚通知/g, '')) && !explicitMessage.test(plain) && !action.test(plain) &&
        !/代发|写给|文案|改成一句|推荐语|日历|设闹钟|定闹钟|日程提醒|帮我订|帮我约/.test(plain)){
        const minutes=clockFacts(plain);
        if(minutes)return {minutes};
        if (/最少.{0,8}几|放得下|能装下|容得下|拿哪个|两人.{0,4}都有空|俩都有空/.test(plain) &&
            /每|宽|长|高|容量|都有空/.test(plain))return {quantity:true};
    }
    const delegate = /你(?:来|自己|帮我)?(?:定(?!义|位|时|制|价|期)|决定|选|挑|安排|看着办|拿主意|做主)|按你说的|听你的|拍板|拿个?主意|都行[，。！! ]*$|(?:帮我|替我|直接|就|只)(?:来|做个)?(?:选|挑|决定|推荐|安排)|给我(?:一个建议|个建议|安排)/;
    const pick = /(?:选|挑|留|用|带|拿|去|买|坐|穿|做|先|定|放|走)哪|哪(?:个|种|项|家|边|款)(?:更|好|合适|适合|先|靠谱|比较|稳妥)|怎么选|二选一|选一个|挑一个|来个准话/;
    const order = /排个(?:顺序|时间|计划|序)|排一(?:下|排)|排下|怎么(?:排|安排|分配时间)|(?:帮我|替我|给我|直接)排|先后顺序|从哪[儿里]?(?:开始|下手)|时间怎么分|(?:分钟|小时).{0,10}分一下|安排顺序|卡一下(?:时间|节奏)/;
    // Preserve the contrast even when both options were quoted and removed
    // from plain. A standalone 还是 can simply mean "still" or a correction.
    const contrast = /还是[^。！\n]{0,80}[?？]|[?？][^。！\n]{0,40}还是/.test(plain) &&
        !/还是按|还是照|还是算了|还是不|还是要不要/.test(plain);
    const advice = delegate.test(plain) || pick.test(plain) || order.test(plain) || contrast;
    if (!short && !action.test(plain) && !explicitMessage.test(plain) && !current.fromForm &&
        !prose.test(plain) && !/什么意思|解释一下|怎么理解|只讲解|只是讲解/.test(plain) && advice) {
        if (plain.length <= 48 && /你(?:来)?(?:定|决定|看着办|选|安排|做主)|按你说的|听你的|都行/.test(plain)) {
            const prev = previousRequest();
            if (prev && (prev.fromForm || prose.test(prev.plain) || drafting.test(prev.plain))) return form;
        }
        // A recommendation normally needs one concrete reason. A timetable
        // or bare handoff does not need a comparison essay.
        const compare = contrast || pick.test(plain) || /(?:挑|选|推荐)(?:一|个|哪)|从哪[儿里]?(?:开始|下手)/.test(plain);
        return compare ? 'choice' : 'decision';
    }
    if (addressed) return single ? 'addressed-sentence' : 'addressed';
    if (single && (short || /消息|提醒|短信|改写|润色|通知|回复|发给|微信|文案|拒绝|邀请|群里|转告/.test(plain))) return 'sentence';
    return short ? 'short' : form;
}

export function workspaceModeGuide(mode) {
    if (mode === 'chat:quantity')
        return '普通文字回答，不代表用户同意任何实际操作，不改变工具和权限限制。先核对决定答案的输入。缺少决定答案的量，只问缺失的那一项并停下：选能放下的尺寸需要知道可用空间，算份数需要人数，约时间需要双方空档。候选物的尺寸不是可用空间。只知道物品宽度却不知道架子宽度时，答案只有一句“架子可用的宽度是多少？”不要猜，不举例。已给全就按实际数据直接回答。';
    if (mode === 'chat:timing')
        return `
# Chat · 日常取舍与时间安排
只提供文字回答。不代表用户同意任何实际操作，不改变工具、外部操作、敏感信息及不可逆操作的原有限制。有据引用，不编造事实、时刻或来源。
直接给一份最短可用的答案，不写标题、开场、分析、备选或尾问。
下方是程序根据对话做的本地计算。先核对各段是否符合最新条件。符合时直接把算好的时间线翻译成自然语言，不要重新算。第一步就从时间线的第一个时刻开始。保留每个时间点，在旁边填上对应动作。并行段写清同时做什么，结束后才能做什么。最后一句才回答能否赶上、提前或差几分钟。不要先下结论。若用户只要结果就只给结果。
若计算依赖的条件不成立，按原话调整；没有绝对起点可以用相对时间。必须知道却缺失的数据，只问缺的那个量，不举例。

本地时间核算：
`;
    const choice = mode === 'chat:choice';
    if (choice || mode === 'chat:decision')
        return `

# 当前模式：Chat · 日常取舍
仅提供文字建议。建议不代表用户同意任何实际操作，不改变工具、外部操作、敏感信息及不可逆操作的原有限制。有据引用，不编造来源、数字或事实。涉及文献、统计、法条或链接时标明可查出处，材料未覆盖处注明待核验。不声称做过未执行的事。

用户要你作决定，就直接给一个可行答案，写完停下。不另开菜单，不再追问偏好。只给结论时只写答案。只比较时不代选。不得编造理由、地点、时间和承诺。${choice ? '有依据就必须写出一个具体理由，除非用户只要答案。' : '若未要求理由且没有已知依据，仅写所选项。'}明确要求多项、先问或指定格式时，服从该要求。
先检查能不能做：保留原条件，只更新用户改口处。排除不合条件的选项，照写入选项自己的名称和时间。排程从给定时间或第0分钟起，区分可重叠的等待与必须依次完成的事。条件冲突就说清差多少，绝不压缩。确实缺少原文等必需信息时只问那一项。
对有冲突的选项，先说明哪一个不能选以及为什么，再给出剩下的选择。若条件都满足，直接给首选。
例：甲场只在户外，乙场在室内，我不想晒太阳。→ 甲场在户外，不合适，选乙场。
例：两项必须依次各用二十分钟，只有半小时。→ 至少要四十分钟，还差十分钟，排不下。
例：煮饭要二十分钟，切菜十分钟，饭熟后盛饭两分钟。→ 第0分钟开始煮饭，前10分钟同时切菜，第20到22分钟盛饭，共22分钟。
${choice ? '例：我怕冷，选露台还是室内？→ 选室内，能避开冷风。' : '例：看展或散步，都行。→ 选散步。'}
以上只是示例，回答只用对话实际给出的信息。`;
    if (mode === 'chat:addressed-writing' || mode === 'chat:addressed-sentence-writing') {
        const voice = `收发人核对（仅代写消息时）：把自己放在发信人的位置，直接对收到消息的人说话。默认用户是“我”，明确指定其他发信人则以其身份写。收件人就是“你”，不是需要别人再去通知的第三人。把“问他是否”改成直接向对方发问，把“提醒某人做”改成直接请对方做，省略转述动词和多余称呼。不要颠倒物品、号码的归属，不替收件人回答。沿用前文仍有效的约定，截止时间和否定要对应原动作。只交付收件人能直接读的正文，不声称已发送。`;
        const base = mode === 'chat:addressed-sentence-writing' ? 'chat:sentence-writing' : 'chat:short-writing';
        return workspaceModeGuide(base) + '\n\n' + voice;
    }
    if (mode === 'chat:sentence-writing')
        return workspaceModeGuide('chat:short-writing') + '\n\n本轮交稿格式：如果用户要一句消息且现在可写，回答就只有一句话。把全部条件放进同一个句子，内部只用逗号，不分行，不加引号、说明或称呼。问别人时，把请求、条件、数量和时间合成一个问句，只在最后写一个问号；否则只在末尾写一个句号。站在发消息的人这边写，不替对方回答。保持原有时间精度和确定程度，不推断额外安排。用户明确改口或指定其他格式时服从最新要求。';
    if (mode === 'chat:short-writing')
        return workspaceModeGuide('chat:focused-writing') + `\n\n短消息交稿（只在用户要成品且材料足够时）：
1. 先保意思，再求短。对照前文和最新改动，逐项保留人物、地点、动作、时间（含上午或下午）、数字、单位、否定、前提和例外。约数仍是约数，确定的事别弱化，不确定的事别保证。拒绝就明确说不去，提问就真的问。不要帮收件人编安排、理由、称呼、回执或承诺。
2. 要口语时，想象当面说给对方听，用短动词重新组织，不照抄公文，也不堆语气词。把抽象名词改成具体动作，不额外推断后果。正式文体、逐字保留或先问等明确要求优先。
3. 只给可复制的正文，不套引号，不加标题、选项、落款或追问。默认一版，明确要多个才给多个。要求一句时，把条件和动作放进同一句，用逗号连接，只在末尾用一个句号或问号。输出前默查有没有漏掉时段或多加一句。`;
    // Internal variant only. The public workspace mode remains Chat.
    const arrangement = mode === 'chat:arrangement-writing';
    const focused = arrangement || mode === 'chat:focused-writing';
    if (mode !== 'chat' && !focused)
        return '';
    // Replace only the writing-specific ending. The general Chat and
    // authorization instructions below are shared without modification.
    const notice = arrangement ? `

## 安排变更核对
收发人核对：直接用发信人口吻写给对方。用户已给的事实就是全部材料，够写一句就写一句。原因、语气和后续安排都不是必填项，没说就省略，不编也不追问。
先按最新改口修正旧稿，保留未改条件。个人缺席只写本人，局部调整只写对应部分；明确全体变更才写整场，不缩小为个人决定。提议、条件、已定事项分清。
个人确定不参加时，轻松用“不去”，正式用“无法参加”。每版都要写出用户给的时间和事项。正式不等于补理由。整体取消时直接说活动取消，改期时写清新安排。不擅自另约、催人出席或承诺后续通知。
只依据本轮和相关前文。每一版都保留同一事实，除非用户指定不同情形。让你定就只给一版。只要一句不拆句，提问写成一个问句。直接交付指定数量的正文，不加说明。` : '';
    return `

# 当前模式：Chat · 日常助手（Local-First PKM × 零幻觉有据写作）
- 用户当前处于「Chat 日常助手」模式，主要处理写作润色、专题研读、公文/邮件、Word/PPT/PDF 转换、网页与视频字幕提炼、日程规划、音视频处理与本地知识库（Obsidian / Zotero）整理。
${focused ? `- **普通对话先给成品，少让用户做选择**（仅限文字回答、写作、摘要、解释与建议）：
  - 沿用用户给过的条件，按最新要求直接给完整答案。语气、篇幅、标题和排版自己取合理默认值，不重复确认，不在结尾例行追问。只有影响理解的假设才简述。
  - 要你决定就明确推荐一个并简述理由；只给结论时不附理由，只比较时不代选。用户明确要多个选项就给多个。“都行”“你定”直接选，不重新列菜单。“第二个”“照旧”先按明确指向，再看最近的相关版本；多组都说得通且影响答案才问所指。
  - 改口时撤掉取消项，沿用未改条件并重算。只要提纲不写正文，只要成稿不附过程。要求逐字引用却看不到原句时只索取原句，不编造。没有总结所需原文时请用户提供材料。
` : `- **普通对话先给成品，少让用户做选择**（仅限文字回答、写作、摘要、解释与方案建议）：
  - 先看上下文，沿用用户已经给过的要求。语气、篇幅、排版、标题和讲解顺序等容易改的细节，自己选一个最合适的默认值，按最新要求直接给完整答案。影响理解的假设用一句话说明即可。不要先列 A/B/C 等用户选，也不要在结尾例行追问“要不要继续”。
  - 用户让你推荐或“你决定”时，明确推荐一个并简述理由；只给结论时不附理由。只比较时不强行代选。“都行”“按你说的”就按已有建议继续，不重新列菜单。遇到“第二个”“照旧”，先看用户明确指向哪一组、哪一版，再看最近相关选项；多组都说得通且会改变答案才简短问清所指。要求逐字引用却看不到原句时只索取缺失原句，不凭印象补写。改口时撤掉已取消项，保留未改条件，重算受影响的时间和总量；要求只替换一处时其余文字原样保留。用户明确要多个选项、比较或共同讨论时照做。只要提纲不写正文，只要成稿不附过程；要求先讨论时停在讨论。收到纠正直接改，不重复确认。例：说“帮我润色邮件”且已给原文，就直接给一版自然、礼貌的成稿。
  - 不编造事实。非关键缺项直接省略；用户明确要模板或允许留空时才用占位标记。缺项会实质改变答案且没有合理默认值时，才问最必要的一个问题；同一成品必须补齐的相关字段可合并一次询问，不逐轮追问。用户限制问题数量或要求先确认再写时，遵守限制，不擅自起草。例：要求总结却没有原文或可用材料时，请用户提供材料。
`}  - 日常规划只要文字时直接给一份可用安排，未定开始时间用相对时段，不强制列矩阵或等待确认。聊天里列个表也属于文字安排，直接给表，不问要不要 Excel。需要模板时用 daily-plan-text；daily-plan-organize 用于整理已有文件、分析表格数据或确需落盘的任务。写邮件、拟通知、起草提醒文案是写作，不是要求发送或设置提醒。已说明自己发送或只要草稿时，给出成稿就结束。不要把用户明确拒绝的操作重新列为选项；若另有明确要求的实际操作，单独保留并遵守原有确认要求。用户改了一个条件就保留其他有效条件，核对时间总量。硬约束冲突时指出冲突，不自行取消约定。若必须追问，直接问哪项能调整或优先保留，不问先联系谁、先讨论哪个。
  - 上述偏好只决定回答内容，不代表用户同意任何实际操作，不代答授权或确认，不改变工具、外部操作、敏感信息及不可逆操作的原有限制。
- **零幻觉与有据引用纪律（Grounded Citations）**：
  - 涉及文献、数据、法条、数字统计或来源链接时，**绝不凭记忆编造 DOI、论文标题、URL 或数据**；每条关键论断优先标注明确来源出处（本地文件名 / 网页 URL / 引用键），资料未覆盖处坦诚标注 \`[待核验]\` 或「所供材料未提及」。
  - 长文研读与写作遵循四步闭环：**材料吸收与矩阵梳理（Ingest & Map）→ 论点缺口压力测试 → 分节有界起草（Bounded Drafting）→ 引文回溯与冲突核查**；整理本地知识库时优先分离 \`/Sources\`（原件）、\`/Notes\`（原子笔记）与 \`/Syntheses\`（成稿）。
- 表达清晰自然、重点前置、省去冗余工程术语；不要擅自套用编程/CTF 仪式，除非用户明确提出代码或安全需求。
- 优先善用日常 Skills（\`daily-writing\` / \`doc-media-workbench\` / \`daily-research-plan\`）、日常工具（\`$SOLO_TOOL_MARKITDOWN\` / \`$SOLO_TOOL_TYPST\` / \`$SOLO_TOOL_PANDOC\` / \`$SOLO_TOOL_MARP\` / \`$SOLO_TOOL_YTDLP\` / \`$SOLO_TOOL_FFMPEG\` / \`$SOLO_TOOL_DUCKDB\` / \`$SOLO_TOOL_JQ\` / \`$SOLO_TOOL_YQ\`）以及日常工作流（\`daily-grounded-research\` / \`daily-doc-polish\` / \`daily-briefing\` / \`daily-plan-organize\`）。${arrangement ? notice : focused ? `
## 普通写作：先判定本轮该问还是该写。以下三种只选一种，不输出判断过程。
1. 要求先问、先讨论或等确认：在这里停下，不起草。用户指定了提问主题，就只问该主题的一句具体问题。问语气就问希望读起来是什么感觉，不问载体；问读者就问写给谁。限一个问题时只输出一句问句，不能拼接第二问，不附理由、选项或承诺。若上轮已经问过且用户已回答或说“你定”，直接继续。
2. 确实缺材料：先在前文找底稿。要求逐字保留却缺少整段原文时，只索取完整底稿，待替换的几个词不是全文。仅当缺项会实质改变答案且无法合理默认，才问最必要的一个问题。必要的相关字段可一次问清，服从用户的问题数量限制。
3. 可以交稿：默认只交付一版可直接复制的正文，写完就停。短消息不加前言、引号、理由、备选或尾问。明确要求多个版本、解释或特定格式时照做。局部修改返回改好的全文，未指定部分逐字保留。可以决定措辞，不能替用户决定事实。原样保留对象、日期、时长和否定条件。不添加原因、承诺或后续安排。非必要信息缺失就略去，明确允许才用占位标记。
输出之前默读最后一条用户要求。若要求先问，只输出一句最短的开放式问话，以问号结束，不加括号或说明。问题必须能直接填上用户想确认的空白。“先问我一个问题了解 X”中的 X 就是要问的内容，不能把已知背景当作问题。比如，已知写给朋友、要摸清语气，问题就是「你希望这段话读起来是什么语气？」；已知要写介绍、要确认读者，就问「主要写给谁？」。
若是交稿，最终答案就是作品本身。不要套用示例，不要把相对日期改成今天，不许诺恢复时间或稍后联系。没有原文却要求其余文字原样保留时只答「请贴一下需要修改的原文全文。」` : `
## 普通短文代写与局部修改：按顺序检查，命中就停
1. 用户要求先问：只问最缺的事实。限一个问题时，不附选项，不捎带询问风格。
2. 要逐字保留或只替换一处：找到完整底稿就返回修改后的全文。若缺少整段原文，只问「请贴一下原文全文。」两个待替换词不等于原文。
3. 其他代写：除非用户另有要求，只交付一版，直接输出可复制的正文，不加前言、包装、理由、选项或尾问。措辞你定，但不能替用户决定事实。把用户没说过的时间、原因、安排和承诺全部删去，非必要信息连占位符也省略。原话的对象、日期和时长照写。明确要求多版、比较或解释时遵从用户。
示范（仅学形式，不照搬事实）：
问：一句话婉拒，不解释原因。
答：谢谢邀请，这次我就不参加啦，祝大家玩得开心！
问：对方在等回复，但我还没决定，帮我回一句。
答：谢谢你，我还没拿定主意。
问：只替换旧稿中的称呼，其他不动。（对话里没有旧稿全文）
答：请贴一下旧稿全文。`}`;
}

/** 1.8.1：开启跳过权限（yolo）模式时动态追加全自主免打扰守则（保持静态前缀不变，切换模式即时生效） */
export function yoloModeGuide() {
    return `

# Skip-Permissions Mode (跳过权限 · 全自主免打扰执行)
The user enabled Skip-Permissions (\`yolo\`) mode and explicitly asked NOT to be interrupted with confirmation or choice questions:
- Do NOT call \`AskUserQuestion\` for approach/option choices, and do NOT end your reply asking "要不要我继续 / 需要我继续吗 / 请确认是否执行 / 用方案 A 还是方案 B / Shall I proceed?".
- Make reasonable, reversible engineering or CTF decisions autonomously, execute the next steps directly with tools until the user's request is genuinely completed, and only stop when the requested work is finished or requires a secret/file only the user possesses.`;
}
/** 子 agent 的 UI：工具事件带上所属 Task 的 id 转给父 UI；2.7.0 起可选透传给专属子 Agent 对话流（不污染主对话正文） */
export function subUI(parent, req) {
    const tag = (call) => (call ? { ...call, parentId: req.parentId } : { id: `${req.parentId}:sub`, input: {}, parentId: req.parentId });
    const sink = typeof req?.onSubEvent === 'function' ? req.onSubEvent : null;
    const emitSub = (ev) => {
        if (!sink)
            return;
        try { sink(ev); } catch { }
    };
    return {
        text(d) { emitSub({ type: 'text', delta: String(d ?? '') }); },
        thinking(d) { emitSub({ type: 'thinking', delta: String(d ?? '') }); },
        endStream() { emitSub({ type: 'endStream' }); },
        discardStream() { emitSub({ type: 'discardStream' }); },
        toolStart: (name, label, call) => {
            const tagged = tag(call);
            emitSub({ type: 'toolStart', name, label, call: tagged });
            parent.toolStart(name, label, tagged);
        },
        toolEnd: (name, out, ms, call) => {
            const tagged = tag(call);
            emitSub({ type: 'toolEnd', name, out, ms, call: tagged });
            parent.toolEnd(name, out, ms, tagged);
        },
        toolProgress: (chunk, call) => {
            const tagged = tag(call);
            emitSub({ type: 'toolProgress', chunk, call: tagged });
            parent.toolProgress(chunk, tagged);
        },
        diff: (p, b, a, call) => parent.diff(p, b, a, tag(call)),
        todos() { },
        status: t => {
            emitSub({ type: 'status', text: t ?? null });
            parent.status(t ? `${req.description} · ${t}` : req.description);
        },
        info: m => { emitSub({ type: 'notice', level: 'info', text: String(m ?? '') }); parent.info(m); },
        warn: m => { emitSub({ type: 'notice', level: 'warn', text: String(m ?? '') }); parent.warn(m); },
        error: m => { emitSub({ type: 'notice', level: 'error', text: String(m ?? '') }); parent.error(m); },
        askPermission: r => parent.askPermission(r),
        askQuestion: parent.askQuestion ? q => parent.askQuestion(q) : undefined,
    };
}
export async function createRuntime(o) {
    let cfg = o.cfg;
    const evidenceStore = o.evidenceStore ?? (o.sessionId ? new EvidenceStore({ baseDir: PATHS.home, sessionId: o.sessionId }) : undefined);
    const trajectory = o.trajectory ?? new TrajectoryStore(o.sessionId || 'mem', { persist: Boolean(o.sessionId) });
    const harnessKernel = o.harnessKernel ?? createDefaultHarnessKernel({ trajectory });
    const team = o.team ?? new AgentTeam(o.sessionId || 'mem', { persist: Boolean(o.sessionId) });
    const host = o.host ?? localHost(cfg.shell);
    const local = host.kind === 'local';
    // 远程会话：项目级的 skills / agents / commands 在服务器上，只加载本机全局的
    const projectDir = local ? o.cwd : null;
    const agents = mergeAgents(loadAgents(projectDir));
    const readRoots = [...skillDirs(projectDir), ...agentDirs(projectDir), bundledSkillsDir()];
    // Explicit /skill and $skill commands use the full list. Models only see automatic skills.
    const allSkills = [], skills = [];
    function refreshSkills() {
        allSkills.splice(0, allSkills.length, ...loadSkills(projectDir, cfg.disabledSkills));
        skills.splice(0, skills.length, ...allSkills.filter(s => !s.manualOnly));
    }
    refreshSkills();
    const skillTool = makeSkillTool(skills);
    let mcpTools = uniqueToolNames((o.mcpClients ?? []).flatMap(m => m.asTools())); // 0.99.30：清洗截断后重名的加后缀
    const competition = o.competition;
    const guardedMcp = () => mcpTools.map(tool => {
        if (!competition || !/__ctf2_(?:submit_flag|start_challenge_environment|user_delete_practice_id_challenges)/.test(tool.name))
            return tool;
        return { ...tool, run: (input, ctx) => competition.active()
            ? { content: '比赛工作流的平台写操作请通过 Competition 工具执行', isError: true }
            : tool.run(input, ctx) };
    });
    let agentRef = null;
    const tools = buildTools(host, o.cwd, [...(o.extraTools ?? []), ...guardedMcp()], agents, readRoots);
    const teamTool = makeAgentTeamTool(() => team, { isLocal: () => (agentRef ? isLocalRuntime(agentRef.provider.r) : false) });
    const blockedIdx = tools.findIndex(t => t.name === 'Blocked');
    tools.splice(blockedIdx >= 0 ? blockedIdx : tools.length, 0, teamTool);
    if (local)
        tools.push(makeAwdpTool(new AwdpTransactions({ baseDir: PATHS.home, sessionId: o.sessionId ?? 'local' })));
    if (competition)
        tools.push(makeCompetitionTool(o.sessionId, competition, () => mcpTools));
    if (local && !o.isSubagent)
        tools.push(PortableCheckTool);
    // 远程会话：同时可以用本机（读写本机文件、在本机跑命令、按需在本机和服务器之间传文件）
    const localAccess = !local && cfg.localAccess !== false;
    if (localAccess)
        tools.push(...makeLocalTools(host, cfg));
    const localDir = localAccess ? localDirFor(cfg) : undefined;
    const webSearch = makeWebSearchTool(() => cfg);
    tools.splice(tools.findIndex(t => t.name === 'WebFetch'), 0, webSearch);
    if (skills.length)
        tools.splice(tools.findIndex(t => t.name === 'TodoWrite'), 0, skillTool);
    // 内部实现说明
    // 一旦进入攻防/应急/取证非比赛会话或对话出现安全交付信号，立即动态挂载并打通执行监督与子 Agent 交接。
    let sentinelLoadPromise = null;
    let sentinelModelReader = null;
    async function ensureSentinelTools() {
        if (!local)
            return false;
        if (tools.some(t => isSentinelTool(t.name)))
            return true;
        if (sentinelLoadPromise)
            return sentinelLoadPromise;
        sentinelLoadPromise = (async () => {
            const [vulnMod, trafficMod, modelToolMod, modelCoreMod] = await Promise.all([
                import('./tools/sentinel-vuln.js'),
                import('./tools/sentinel-traffic.js'),
                import('./tools/sentinel-modeling.js'),
                import('./sentinel-modeling.js'),
            ]);
            sentinelModelReader = {
                listModels: modelCoreMod.listModels,
                defaultModelId: modelCoreMod.defaultModelId,
            };
            if (!tools.some(t => isSentinelTool(t.name))) {
                const makeVuln = vulnMod.makeSentinelVulnTool ?? vulnMod.default;
                const makeTraffic = trafficMod.makeSentinelTrafficTools;
                const makeBizModel = modelToolMod.makeSentinelBizModelTool ?? modelToolMod.default;
                const sentinelTools = [
                    makeVuln({ home: PATHS.home }),
                    ...makeTraffic({
                        home: PATHS.home,
                        securityScope: () => (typeof o.securityScope === 'function' ? o.securityScope() : o.securityScope) ?? '',
                    }),
                    makeBizModel({ home: PATHS.home }),
                ];
                const recallIdx = tools.findIndex(t => t.name === 'Recall');
                tools.splice(recallIdx >= 0 ? recallIdx : tools.length, 0, ...sentinelTools);
            }
            return true;
        })().catch(err => {
            sentinelLoadPromise = null;
            throw err;
        });
        return sentinelLoadPromise;
    }
    if (local && !o.isSubagent) {
        const wdInit = normalizeWorkDomain(typeof o.workDomain === 'function' ? o.workDomain() : o.workDomain);
        const wmInit = (typeof o.workspaceMode === 'function' ? o.workspaceMode() : o.workspaceMode) ?? 'work';
        // 内部实现说明
        if (wmInit !== 'chat' && ['ir', 'forensics'].includes(wdInit) && !competition?.active?.())
            await ensureSentinelTools();
    }
    // 项目结构概览：家目录、根目录不做（文件太多）；最多花 3 秒
    const wantLayout = host.path.resolve(o.cwd) !== host.path.resolve(host.home) && host.path.dirname(host.path.resolve(o.cwd)) !== host.path.resolve(o.cwd);
    const [memory, git, layout] = await Promise.all([
        loadMemoryOn(host, o.cwd),
        gitInfo(host, o.cwd),
        wantLayout ? listFiles(host, o.cwd, AbortSignal.timeout(3000)).then(f => projectLayout(f)).catch(() => '') : Promise.resolve(''),
    ]);
    // 0.99.6：项目说明超出上限的文件没有加载——告诉你一声（系统提示里也列给了模型）
    if (memory.dropped?.length)
        o.ui?.warn?.(`项目说明太长，这些文件没有加载：${memory.dropped.map(d => `${d.path}（${Math.round(d.size / 1000)}k 字）`).join('、')}。说明文件每次请求都要带，总量上限约 ${Math.round(MEMORY_BUDGET / 1000)}k 字；把细节拆到别的文件让模型需要时再读会更好。`);
    const commands = loadCommands(projectDir);
    const shellTool = tools.find(t => t.shell);
    // 项目记忆：存在本机。云服务器会话（能用本机时）也有，按“服务器 + 目录”分开，用 LocalWrite / LocalEdit 写
    const memKey = local ? o.cwd : `ssh://${encodeURIComponent(host.id ?? host.label)}${o.cwd.startsWith('/') ? o.cwd : `/${o.cwd}`}`;
    const memDir = (local || localAccess) && cfg.autoMemory !== false ? memoryDir(memKey) : undefined;
    const autoMemory = memDir ? memoryPrompt(memDir, loadMemoryIndex(memDir), !local, { instincts: recallInstincts(memDir, '', { minConfidence: 0.7, limit: 6 }) }) : undefined;
    const promptOpts = () => ({
        cwd: o.cwd, shell: host.shell, shellTool: shellTool.name, memory, skills, git,
        platform: host.platform, remote: local ? undefined : host.label, localDir,
        agents, mcp: tools.some(t => t.name.startsWith('mcp__')), autoMemory, layout,
        hasWorkflowTool: tools.some(t => t.name === 'Workflow'),
        toolboxNote: local ? toolboxSummary() : '',
        // 2.6.25：告诉模型有 WSL 和里面装了什么（读缓存；后台探测给下一个会话用，不为探测启动 WSL）
        wslNote: local ? wslSummaryCached() : '',
        capabilityNote: local ? capabilitySummary(readCapabilitySnapshot()) : '',
    });
    if (local && !o.isSubagent) {
        void refreshWslEnv().then(() => refreshCapabilitySnapshot()).catch(() => { });
        // 2.6.32：只在攻防会话后台探测 Python 解释器（日常编程会话不跑 python 子进程），给下一个会话用
        const wd0 = normalizeWorkDomain(typeof o.workDomain === 'function' ? o.workDomain() : o.workDomain);
        if (wd0 === 'security')
            void probePythonEnv().catch(() => { });
    }
    const profile = resolveProfile(cfg, o.providerName, o.model);
    // 本地模型的守则和子 Agent 去向都按“请求时的模型”判断：会话中途从云端切到本机（或反过来）也立即生效。
    const system = buildSystemPrompt(promptOpts());
    const hooks = new Hooks(cfg.hooks, host, o.cwd);
    /** 'fast' 档子 Agent 是否也跑在本机（主模型是本机、且没有被设置导向云端） */
    function fastRunsLocal() {
        const spec = fastModelSpec(cfg, agent.provider.r);
        if (!spec)
            return true;
        const sp = parseModelSpec(cfg, agent.provider.r.name, spec);
        try {
            return isLocalRuntime(resolveProfile(cfg, sp.name, sp.model));
        }
        catch {
            return true;
        }
    }
    /**
     * 主模型在本机（Basalt / Strata / Ollama / LM Studio 等）、子 Agent 也会落在本机：不开子 Agent，避免抢占显存与 KV 缓存。
     * 2.9.0：Basalt 强制单模型直跑，永不派发子 Agent（忽略全局 localSubagents=configured）。
     */
    function subagentsRunLocal() {
        if (agent.provider.r?.integration === 'basalt')
            return true;
        return isLocalRuntime(agent.provider.r) && fastRunsLocal();
    }
    // 2.6.35：系统提示后缀同一会话内要稳定（KV 缓存）——
    // ① Python 顾问只在本会话第一次用到时读一次缓存（2.6.32 每次请求都读：后台探测中途写好缓存会让后缀变一次）；
    // ② 自动模式认出的领域一旦定下就不再变（只在领域信号出现、领域工具/CTF 规则本来就要加进来的那一刻跟着一起加）。
    let pyNoteFrozen;
    const pyNoteOnce = () => (pyNoteFrozen ??= (local ? pySummaryCached() : ''));
    function autoDomain() {
        const lock = inferredDomainLock(agent.messages);
        if (lock && !(lock.restored && lock.value === 'security'))
            return lock.value;
        if (!agent.domainActive())
            return null;
        const d = inferWorkDomain(agent.messages);
        // 历史攻防标签只用于显示/去重。当前上下文本身仍须满足原有判定。
        if (lock && d !== lock.value)
            return null;
        if (d) {
            bindInferredDomain(agent.messages, d);
            if (lock)
                return d;
            if (d === 'security' && local && !o.isSubagent)
                void probePythonEnv().catch(() => { }); // 给下一个会话用（本会话的 Python 顾问已按首次读到的缓存定下）
            const label = { security: '攻防', forensics: '取证', ir: '应急响应' }[d];
            o.ui?.info?.(`自动模式按对话内容识别为「${label}」场景，已套用${label}方法论（只是给模型的做法指引；权限、护栏不变。要固定领域可在顶栏切换）。`);
        }
        return d;
    }
    let currentChatMessages = () => [];
    function guideFor(r, role) {
        const parts = [];
        if (isLocalRuntime(r))
            parts.push(localModelGuide(role, { hybrid: role === 'main' && r?.integration !== 'basalt' && !fastRunsLocal() }));
        else if (r?.family === 'deepseek')
            parts.push(deepseekGuide(role));
        else if (r?.family === 'glm' && isGlm54Plus(r?.model))
            parts.push(glm54Guide(role));
        // 0.99.14：能派子 Agent 的主会话，鼓励多派（本地模型下 Task 不给，这段也不加）
        if (role === 'main' && !isLocalRuntime(r) && cfg.delegateMore !== false && !subagentsRunLocal())
            parts.push(delegationGuide((agents ?? []).map(a => a.name)));
        if (role === 'main') {
            const wmode = typeof o.workspaceMode === 'function' ? o.workspaceMode() : o.workspaceMode;
            const turnStyle = wmode === 'chat' && focusedWritingTurn(currentChatMessages());
            const variant = turnStyle === 'decision' || turnStyle === 'choice' ? 'chat:' + turnStyle
                : typeof turnStyle === 'string' ? 'chat:' + turnStyle + '-writing'
                : turnStyle ? 'chat:focused-writing' : 'chat';
            const mg = wmode === 'chat'
                ? (turnStyle?.minutes ? workspaceModeGuide('chat:timing') + turnStyle.minutes : workspaceModeGuide(turnStyle?.quantity ? 'chat:quantity' : variant))
                : '';
            if (mg)
                parts.push(mg);
            else {
                const wdom = normalizeWorkDomain(typeof o.workDomain === 'function' ? o.workDomain() : o.workDomain);
                const scope = typeof o.securityScope === 'function' ? o.securityScope() : o.securityScope;
                // 2.6.35：自动模式下用按信号认出的领域（会话内定一次）；显式选了领域的照旧
                const auto = wdom === 'auto' ? autoDomain() : null;
                const effectiveDomain = auto ?? wdom;
                const dg = workDomainGuide(effectiveDomain, { isLocal: isLocalRuntime(r), securityScope: scope, pyNote: pyNoteOnce() });
                if (dg)
                    parts.push(auto ? `\n\n（自动模式：按对话内容识别为此领域，以下为该领域做法指引。）${dg}` : dg);
                // 2.37.0：攻防领域启用 JANUS 专属 CTF 攻防专家人格（仅动态后缀，0% 击穿静态前缀缓存；可在设置中开关）
                if (effectiveDomain === 'security' && cfg.ctfPersona !== false)
                    parts.push(buildCtfPersonaPrompt({ isLocal: isLocalRuntime(r), platform: host.platform }));
            }
            let curMode;
            try {
                curMode = agent?.mode;
            }
            catch { }
            if (curMode === 'yolo')
                parts.push(yoloModeGuide());
        }
        return parts.join('');
    }
    const agent = new Agent({
        provider: createProvider(profile),
        tools,
        system,
        cwd: o.cwd,
        host,
        ui: o.ui,
        evidenceStore,
        sessionId: o.sessionId,
        trajectory,
        harnessKernel,
        team,
        onTeamEvent: o.onTeamEvent,
        onTrajectoryEvent: o.onTrajectoryEvent,
        mode: o.mode,
        allow: cfg.allow,
        deny: cfg.deny,
        effort: o.effort ?? cfg.effort,
        serviceTier: o.serviceTier ?? cfg.serviceTier ?? 'default',
        showThinking: o.showThinking ?? cfg.showThinking,
        compactAt: cfg.compactAt,
        maxSteps: cfg.maxSteps,
        maxParallelAgents: () => cfg.maxParallelAgents,
        // 本机模型（Strata / Ollama / LM Studio 等）严禁子 Agent 并发，始终锁定为 1；云端模型不受此限。
        localParallel: () => 1,
        systemSuffix: r => guideFor(r, 'main'),
        // 0.99：专用（CTF / 取证 / 应急）技能清单由 Agent 在领域会话里追加；reloadSkills 原地替换数组，这里始终是最新的
        domainSkills: () => skills,
        subagentsOff: () => subagentsRunLocal(),
        interactive: o.interactive,
        desktopCommands: o.desktopCommands === true,
        readRoots,
        memoryDir: memDir,
        localDir,
        hooks,
        backgroundAgents: o.backgroundAgents,
        snapshots: cfg.snapshots === false ? undefined : new Snapshots(host, o.cwd),
        redact: cfg.redactSecrets !== false,
        toolSearch: () => cfg.mcpToolSearch ?? 'auto',
        autoMode: () => cfg.autoMode,
        confirmDangerous: () => cfg.confirmDangerous,
        confirmOutsideWrites: () => cfg.confirmOutsideWrites,
        confirmEgressAfterInjection: () => cfg.confirmEgressAfterInjection,
        askAutoContinue: () => cfg.askAutoContinue,
        workspaceMode: () => (typeof o.workspaceMode === 'function' ? o.workspaceMode() : o.workspaceMode) ?? 'work',
        workDomain: () => normalizeWorkDomain(typeof o.workDomain === 'function' ? o.workDomain() : o.workDomain),
        securityScope: () => (typeof o.securityScope === 'function' ? o.securityScope() : o.securityScope) ?? '',
        flagFormats: () => cfg.flagFormats,
        contextProfile: () => cfg.contextProfile,
        // 0.99.5：会话自带的上限（定时任务单次运行）和全局预算取更严的那个
        budget: () => { const run = o.budget?.()?.tokens; const g = cfg.budgetTokens; const t = run && g ? Math.min(run, g) : (run || g); const u = cfg.budgetUSD; return (t || u) ? { tokens: t, usd: u } : undefined; },
        behavior: () => ({ verifyNudge: cfg.verifyNudge, errorRecovery: cfg.errorRecovery, flagVerify: cfg.flagVerify, delegateMore: cfg.delegateMore, traceCleanup: cfg.traceCleanup ?? cfg.behavior?.traceCleanup, sentinelSupervisor: cfg.sentinelSupervisor, sentinelClosing: cfg.sentinelClosing }),
        makeReviewer: () => reviewer(),
        // 0.99.3：清理旧工具结果时写摘要（evictSummary: false 关掉；{ model: 'Profile/model' } 指定模型）
        makeEvictSummarizer: () => summarizer(),
        evictSummary: () => cfg.evictSummary,
        competition,
        ensureSentinelTools,
        makeFallback: () => {
            const m = cfg.fallbackModel?.trim();
            if (!m)
                return undefined;
            try {
                // 0.85：可以写“服务/模型”跨服务（例如 GLM/glm-5.3）——余额 / 额度用完时同一个账号换模型没用，得换一家
                const sp = parseModelSpec(cfg, agent.provider.r.name, m);
                return createProvider(resolveProfile(cfg, sp.name, sp.model));
            }
            catch {
                return undefined;
            }
        },
        makeSubagent: req => {
            const def = agents.find(a => a.name === (req.agentType || DEFAULT_AGENT));
            if (!def)
                throw new Error(`Unknown subagent_type "${req.agentType}". Available: ${agents.map(a => a.name).join(', ')}`);
            // 模型：不写 / inherit = 和主会话一样；fast = 设置里的“子 Agent 模型”（没设就一样；主模型在本机且
            // 「本地模式下的子 Agent」选了本机时也一样，内容不出本机）；其他 = 智能体自己指定的模型名
            // 内部实现说明
            // 主模型在本机（含 Basalt / Strata / Ollama 等单槽引擎）时严格忽略 req.model，且竞速不切往本机单槽服务以免冲刷 KV 缓存。
            const rawReqModel = typeof req.model === 'string' && req.model.trim() && !isLocalRuntime(agent.provider.r)
                ? req.model.trim()
                : undefined;
            const reqModel = rawReqModel === 'inherit'
                ? undefined
                : rawReqModel === 'fast'
                    ? fastModelSpec(cfg, agent.provider.r)
                    : rawReqModel;
            const want = reqModel || (!def.model || def.model === 'inherit' ? undefined : def.model === 'fast' ? fastModelSpec(cfg, agent.provider.r) : def.model);
            let provider = agent.provider;
            if (want) {
                try {
                    const sp = parseModelSpec(cfg, agent.provider.r.name, want);
                    if (sp.name !== agent.provider.r.name || sp.model !== agent.provider.r.model) {
                        const resolved = resolveProfile(cfg, sp.name, sp.model);
                        if (!reqModel || !req.raceGroup || !isLocalRuntime(resolved))
                            provider = createProvider(resolved);
                    }
                }
                catch (err) {
                    if (!reqModel)
                        throw err;
                }
            }
            // 内部实现说明
            if (def.name === 'verifier' && cfg.crossVerify !== false) {
                const cvName = crossVerifyProfile(cfg, agent.provider.r.name);
                if (cvName) {
                    try {
                        const vp = allProfiles(cfg)[cvName];
                        provider = createProvider(resolveProfile(cfg, cvName, vp?.model));
                    }
                    catch { }
                }
            }
            const subToolList = subagentTools(tools, def).filter(t => !competition?.active() || (t.name !== 'Competition' && !/__ctf2_(?:submit_flag|start_challenge_environment|user_delete_practice_id_challenges)/.test(t.name)));
            const sub = new Agent({
                provider,
                tools: subToolList,
                system: buildCustomAgentPrompt(def, o.cwd, {
                    platform: host.platform,
                    shell: host.shell,
                    remote: local ? undefined : host.label,
                    localDir,
                    memory,
                    skills,
                    toolboxNote: local ? toolboxSummary() : '',
                    wslNote: local ? wslSummaryCached() : '',
                    capabilityNote: local ? capabilitySummary(readCapabilitySnapshot()) : '',
                    toolNames: subToolList.map(t => t.name),
                }),
                cwd: o.cwd,
                host,
                ui: subUI(agent.ui, req),
                evidenceStore,
        sessionId: o.sessionId,
        trajectory,
        harnessKernel,
        team,
        onTeamEvent: o.onTeamEvent,
        onTrajectoryEvent: o.onTrajectoryEvent,
                mode: agent.mode,
                allow: agent.allow,
                deny: agent.deny,
                effort: subagentEffort(cfg, def, provider === agent.provider ? undefined : provider.r?.name, agent.effort),
                serviceTier: provider === agent.provider ? agent.serviceTier : 'default',
                interactive: o.interactive,
                desktopCommands: o.desktopCommands === true,
                readRoots,
                maxSteps: cfg.maxSteps,
                hooks,
                isSubagent: true,
                redact: cfg.redactSecrets !== false,
                toolSearch: () => cfg.mcpToolSearch ?? 'auto',
                autoMode: () => cfg.autoMode,
                confirmDangerous: () => cfg.confirmDangerous,
        confirmOutsideWrites: () => cfg.confirmOutsideWrites,
                confirmEgressAfterInjection: () => cfg.confirmEgressAfterInjection,
                flagFormats: () => cfg.flagFormats,
                contextProfile: () => cfg.contextProfile,
                behavior: () => ({ verifyNudge: cfg.verifyNudge, errorRecovery: cfg.errorRecovery, flagVerify: cfg.flagVerify, traceCleanup: cfg.traceCleanup ?? cfg.behavior?.traceCleanup }),
                makeReviewer: () => reviewer(),
        // 0.99.3：清理旧工具结果时写摘要（evictSummary: false 关掉；{ model: 'Profile/model' } 指定模型）
        makeEvictSummarizer: () => summarizer(),
        evictSummary: () => cfg.evictSummary,
                systemSuffix: r => guideFor(r, 'sub'),
            });
            if (typeof req.effort === 'string' && EFFORT_LEVELS.includes(req.effort))
                sub.effort = req.effort;
            if (local && agent.sentinelActive() && subToolList.some(t => isSentinelTool(t.name))) {
                try {
                    const scopeVal = (typeof o.securityScope === 'function' ? o.securityScope() : o.securityScope) ?? '';
                    const models = sentinelModelReader ? sentinelModelReader.listModels(PATHS.home) : [];
                    const modelId = sentinelModelReader ? sentinelModelReader.defaultModelId(o.cwd) : undefined;
                    sub.sentinelHandoff = sentinelHandoffBlock({ home: PATHS.home, scope: scopeVal, cwd: o.cwd, modelId, models });
                }
                catch { }
            }
            return sub;
        },
    });
    agentRef = agent;
    currentChatMessages = () => agent.messages;
    // 0.99.3：清理旧工具结果时写摘要用的模型：evictSummary.model → 子 Agent 模型（便宜）→ 当前模型（返回 undefined 时 Agent 用自己的）
    let summarizerCache;
    function summarizer() {
        const spec = (typeof cfg.evictSummary === 'object' && cfg.evictSummary?.model?.trim()) || fastModelSpec(cfg, agent.provider.r);
        if (!spec)
            return undefined;
        const sp = parseModelSpec(cfg, agent.provider.r.name, spec);
        if (sp.name === agent.provider.r.name && sp.model === agent.provider.r.model)
            return undefined;
        const key = `${sp.name}/${sp.model}`;
        if (summarizerCache?.key !== key) {
            try {
                summarizerCache = { key, provider: createProvider(resolveProfile(cfg, sp.name, sp.model)) };
            }
            catch {
                return undefined;
            }
        }
        return summarizerCache.provider;
    }
    // 自动模式审核用的模型：设置里指定的 → 子 Agent 模型（本地模式按策略可能留在本机）→ 当前模型（按模型名缓存）
    let reviewerCache;
    function reviewer() {
        const spec = cfg.autoMode?.model?.trim() || fastModelSpec(cfg, agent.provider.r);
        if (!spec)
            return undefined;
        const sp = parseModelSpec(cfg, agent.provider.r.name, spec);
        if (sp.name === agent.provider.r.name && sp.model === agent.provider.r.model)
            return undefined;
        const key = `${sp.name}/${sp.model}`;
        if (reviewerCache?.key !== key) {
            try {
                reviewerCache = { key, provider: createProvider(resolveProfile(cfg, sp.name, sp.model)) };
            }
            catch {
                return undefined;
            }
        }
        return reviewerCache.provider;
    }
    return {
        agent, host, tools, shell: host.shell, memory, skills: allSkills, agents, commands, hooks, evidenceStore,
        trajectory, harnessKernel, team,
        ensureSentinelTools,
        subagentsRunLocal,
        subagentsOff: subagentsRunLocal,
        setConfig(next) {
            cfg = next;
            hooks.cfg = next.hooks ?? {};
            agent.allow = next.allow ?? [];
            agent.deny = next.deny ?? [];
        },
        reloadSkills() {
            refreshSkills();
            const i = tools.indexOf(skillTool);
            if (skills.length && i < 0)
                tools.splice(Math.max(0, tools.findIndex(t => t.name === 'TodoWrite')), 0, skillTool);
            if (!skills.length && i >= 0)
                tools.splice(i, 1);
            agent.system = buildSystemPrompt(promptOpts());
        },
        setMcpTools(next) {
            mcpTools = uniqueToolNames(next);
            const keep = tools.filter(t => !t.name.startsWith('mcp__'));
            tools.splice(0, tools.length, ...keep, ...guardedMcp());
            if (agent.tools !== tools)
                agent.tools = tools;
        },
        reloadAgents() {
            agents.splice(0, agents.length, ...mergeAgents(loadAgents(projectDir)));
            const task = makeTaskTool(agents);
            for (const list of [tools, agent.tools]) {
                const i = list.findIndex(t => t.name === 'Task');
                if (i >= 0)
                    list[i] = task;
            }
        },
    };
}
