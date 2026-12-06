// Workflow 工具：模型认出"这正是某个工作流该干的活"时，自动推荐并发起对应工作流——在新会话里按步骤跑，
// 带核验门、案件和报告。本地模型（Strata/Ollama/LM Studio）与联网模型（DeepSeek/GLM/Claude/OpenAI）均可丝滑调用。
// list / recommend 是只读；run 不是只读，照常走权限（默认模式会请用户确认）。真正的启动和防护在 manager.runWorkflowFrom。
import { isLocalWorkflowFriendly, recommendWorkflows, workflowCategoryOf } from '../workflow-router.js';

const clip = (s, n) => {
    const t = String(s ?? '').replace(/\s+/g, ' ').trim();
    return t.length > n ? `${t.slice(0, n)}…` : t;
};

const CAT_TAG = {
    coding: 'Work 编程',
    security: 'Work 攻防',
    forensics: 'Work 取证',
    ir: 'Work 应急',
    daily: 'Chat 日常',
};

/** launcher: { list(): workflow[] | Promise<workflow[]>, run(id, inputs): Promise<{ sid, title }>, context?(): { workspaceMode?, isLocal? } } */
export function makeWorkflowTool(launcher) {
    return {
        name: 'Workflow',
        description: `Automatically match and launch one of Solo's multi-step workflows (Work: 编程 / 攻防 / 取证 / 应急; Chat: 写作导出 / 研读简报 / 规划整理) in a dedicated session with review gates, case tracking, and structured reports.
- "recommend" (read-only, FASTEST): pass query="<user request>" to get the top matching workflow id(s), exact required input names, and pre-filled input drafts tailored to the current Work/Chat mode and local/online model.
- "list" (read-only): browse workflows (optional category: coding | security | forensics | ir | daily).
- "run": launch workflow with exact id and inputs (fill every required input using the exact input names from recommend/list, preserving the user's wording and file paths).
Use this proactively when a task is clearly a multi-step engineering, forensics, security/CTF/AWD, incident-response, or doc/briefing/planning workflow. Do NOT launch a workflow for quick single questions or trivial 1-step edits; never launch a workflow from inside a workflow.`,
        schema: {
            type: 'object',
            properties: {
                action: { type: 'string', enum: ['recommend', 'list', 'run'] },
                query: { type: 'string', description: 'recommend: user request / prompt text to match against available workflows' },
                category: { type: 'string', enum: ['coding', 'security', 'forensics', 'ir', 'daily'], description: 'list: optional category filter' },
                id: { type: 'string', description: 'run: workflow id from recommend/list, e.g. ir-live-triage, ir-detection-rules, memory-forensics, web-pentest-ctf, code-security-audit, local-steady, daily-doc-polish' },
                inputs: { type: 'object', additionalProperties: { type: 'string' }, description: 'run: input name → value, using the exact input names shown by recommend/list' },
            },
            required: ['action'],
        },
        readOnly: i => i?.action === 'list' || i?.action === 'recommend',
        // 权限规则可以按工作流 id 写，例如 Workflow(memory-forensics)
        ruleArg: i => (i?.action === 'run' ? String(i.id ?? '') : ''),
        label: i => (i?.action === 'run' ? `启动工作流 ${i.id ?? ''}` : i?.action === 'recommend' ? '匹配推荐工作流' : '列出工作流'),
        async run(input, ctx) {
            const action = String(input.action ?? '');
            if (action !== 'list' && action !== 'run' && action !== 'recommend')
                throw new Error('action 只能是 recommend、list 或 run');
            const all = (await launcher.list()) ?? [];
            const meta = launcher.context?.() ?? {};
            if (action === 'recommend') {
                const q = String(input.query ?? '').trim();
                if (!q)
                    throw new Error('recommend 需要提供 query（用户的核心诉求或检材描述）');
                const hits = recommendWorkflows(q, all, {
                    workspaceMode: meta.workspaceMode || 'work',
                    workDomain: meta.workDomain || 'auto',
                    isLocal: Boolean(meta.isLocal),
                    limit: 3,
                });
                if (!hits.length) {
                    return {
                        content: '没有高置信度匹配的多步骤工作流：这更适合直接在当前会话中完成，或调用 Workflow(action="list") 查看全部工作流。',
                        display: '无强制匹配工作流',
                    };
                }
                const lines = hits.map((h, idx) => {
                    const wf = all.find(w => w.id === h.id);
                    const ins = (wf?.inputs ?? []).map(x => `${x.name}${x.required ? '（必填）' : ''}`).join('、') || '无';
                    const draft = JSON.stringify(h.inputs);
                    return `${idx + 1}. ${h.id}：${h.name} [${CAT_TAG[h.category] || 'Work'}${h.localFriendly ? ' · 本地友好' : ''}]（匹配度：${h.confidence === 'high' ? '高' : '中'}）\n   理由：${h.reason}\n   输入字段：${ins}\n   建议参数：${draft}`;
                });
                return {
                    content: `推荐工作流（按匹配度排序）：\n${lines.join('\n')}\n\n若确认任务需要多步骤推进，可直接调用 Workflow(action="run", id="...", inputs={...}) 启动。`,
                    display: `推荐 ${hits.map(h => h.name).join(' / ')}`,
                };
            }
            if (action === 'list') {
                const catFilter = typeof input.category === 'string' && CAT_TAG[input.category] ? input.category : '';
                const filtered = catFilter ? all.filter(w => workflowCategoryOf(w) === catFilter) : all;
                const lines = filtered.map(w => {
                    const cat = CAT_TAG[workflowCategoryOf(w)] || 'Work';
                    const localTag = isLocalWorkflowFriendly(w) ? ' · 本地友好' : '';
                    const ins = (w.inputs ?? []).map(x => `${x.name}${x.required ? '（必填）' : ''}`).join('、') || '无';
                    return `- ${w.id}：${w.name} [${cat}${localTag}] — ${clip(w.description, 90)}\n    输入：${ins}`;
                });
                return { content: lines.join('\n') || '(没有工作流)', display: `${filtered.length} 个工作流` };
            }
            const wf = all.find(w => w.id === input.id);
            if (!wf)
                throw new Error(`没有 id 为 "${input.id ?? ''}" 的工作流；先用 recommend 或 list 看可用的 id`);
            const inputs = {};
            for (const [k, v] of Object.entries(input.inputs ?? {}))
                inputs[k] = typeof v === 'string' ? v : JSON.stringify(v);
            const names = (wf.inputs ?? []).map(x => x.name);
            const unknown = Object.keys(inputs).filter(k => !names.includes(k));
            if (unknown.length)
                throw new Error(`「${wf.name}」没有这些输入：${unknown.join('、')}；可用的是 ${names.join('、') || '（无）'}`);
            const missing = (wf.inputs ?? []).filter(x => x.required && !String(inputs[x.name] ?? '').trim()).map(x => x.name);
            if (missing.length)
                throw new Error(`「${wf.name}」还缺必填输入：${missing.join('、')}`);
            const { sid, title } = await launcher.run(wf.id, inputs);
            return {
                content: `✓ 已在新会话启动工作流「${wf.name}」：${title}（会话 ${sid}）。它会按 ${wf.steps?.length ?? '若干'} 个步骤自己跑完（含核验和报告），左侧会话列表里能打开看进度。这里不用再重复那些步骤——告诉用户去哪看即可。`,
                display: `已启动 ${wf.name}`,
            };
        },
    };
}
