// 内置 MCP：分步思考。改写自 modelcontextprotocol/servers 的 sequentialthinking（MIT / Apache-2.0，Copyright (c) 2024-2025 Model Context Protocol a Series of LF Projects, LLC.）
// 给没有思考模式的模型一个“草稿纸”：一步步记录思考，可以修正、分叉，最后给出答案。
import { serve, need } from './_lib.mjs'

const history = []
const branches = {}
const num = v => (v === undefined || v === null || v === '' ? undefined : Number(v))
const bool = v => v === true || v === 'true'

serve({
  name: 'sequential-thinking',
  version: '1.0.0',
  tools: [
    {
      name: 'sequentialthinking',
      description: `Think through a hard problem step by step before acting: one call per thought.
Use it for multi-step debugging, design decisions with trade-offs, or plans whose scope is unclear. Not needed for simple tasks.
- thought: the current step (analysis, a hypothesis, a check of a hypothesis, a revision, a change of approach)
- thoughtNumber / totalThoughts: where you are and your current estimate (adjust totalThoughts freely)
- nextThoughtNeeded: false only when you have a satisfactory answer
- isRevision + revisesThought: when correcting an earlier thought; branchFromThought + branchId: when exploring an alternative
Finish by giving the user one clear answer.`,
      inputSchema: {
        type: 'object',
        properties: {
          thought: { type: 'string', description: 'Your current thinking step' },
          nextThoughtNeeded: { type: 'boolean', description: 'Whether another thought step is needed' },
          thoughtNumber: { type: 'integer', minimum: 1, description: 'Current thought number (1, 2, 3…)' },
          totalThoughts: { type: 'integer', minimum: 1, description: 'Estimated total thoughts needed' },
          isRevision: { type: 'boolean', description: 'This revises an earlier thought' },
          revisesThought: { type: 'integer', minimum: 1, description: 'Which thought is being reconsidered' },
          branchFromThought: { type: 'integer', minimum: 1, description: 'Branching point thought number' },
          branchId: { type: 'string', description: 'Branch identifier' },
          needsMoreThoughts: { type: 'boolean', description: 'Reached the end but more thoughts are needed' },
        },
        required: ['thought', 'nextThoughtNeeded', 'thoughtNumber', 'totalThoughts'],
      },
      annotations: { readOnlyHint: true },
      async handler(args) {
        need(args, 'thought', 'thoughtNumber', 'totalThoughts')
        const t = {
          thought: String(args.thought),
          thoughtNumber: num(args.thoughtNumber),
          totalThoughts: num(args.totalThoughts),
          nextThoughtNeeded: bool(args.nextThoughtNeeded),
          isRevision: bool(args.isRevision),
          revisesThought: num(args.revisesThought),
          branchFromThought: num(args.branchFromThought),
          branchId: args.branchId ? String(args.branchId) : undefined,
        }
        if (t.thoughtNumber > t.totalThoughts) t.totalThoughts = t.thoughtNumber
        history.push(t)
        if (t.branchFromThought && t.branchId) (branches[t.branchId] ??= []).push(t)
        return JSON.stringify({
          thoughtNumber: t.thoughtNumber,
          totalThoughts: t.totalThoughts,
          nextThoughtNeeded: t.nextThoughtNeeded,
          branches: Object.keys(branches),
          thoughtHistoryLength: history.length,
        }, null, 2)
      },
    },
  ],
})
