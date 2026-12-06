// 内置 MCP：知识图谱长期记忆。改写自 modelcontextprotocol/servers 的 memory（MIT / Apache-2.0，Copyright (c) 2024-2025 Model Context Protocol a Series of LF Projects, LLC.）
// 数据是 JSONL：每行一个 entity 或 relation。默认存在 ~/.solo/memory.jsonl（MEMORY_FILE_PATH 可改）。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { serve, need } from './_lib.mjs'

const FILE = process.env.MEMORY_FILE_PATH || path.join(process.env.SOLO_HOME || path.join(os.homedir(), '.solo'), 'memory.jsonl')

function load() {
  const g = { entities: [], relations: [] }
  let text = ''
  try {
    text = fs.readFileSync(FILE, 'utf8')
  } catch {
    return g
  }
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      const x = JSON.parse(line)
      if (x.type === 'entity') g.entities.push({ name: x.name, entityType: x.entityType, observations: x.observations ?? [] })
      else if (x.type === 'relation') g.relations.push({ from: x.from, to: x.to, relationType: x.relationType })
    } catch {}
  }
  return g
}

function save(g) {
  fs.mkdirSync(path.dirname(FILE), { recursive: true })
  const lines = [
    ...g.entities.map(e => JSON.stringify({ type: 'entity', ...e })),
    ...g.relations.map(r => JSON.stringify({ type: 'relation', ...r })),
  ]
  fs.writeFileSync(FILE, lines.join('\n') + (lines.length ? '\n' : ''))
}

const json = v => JSON.stringify(v, null, 2)
const sameRel = (a, b) => a.from === b.from && a.to === b.to && a.relationType === b.relationType
const arr = (v, name) => {
  if (!Array.isArray(v)) throw new Error(`${name} must be an array`)
  return v
}

/** 只保留和这些实体相关的部分 */
function subgraph(g, names) {
  const set = new Set(names)
  return { entities: g.entities.filter(e => set.has(e.name)), relations: g.relations.filter(r => set.has(r.from) || set.has(r.to)) }
}

const entitySchema = {
  type: 'object',
  properties: {
    name: { type: 'string', description: 'Unique name, e.g. "张三", "solo 项目", "用户偏好"' },
    entityType: { type: 'string', description: 'person / project / organization / preference / concept …' },
    observations: { type: 'array', items: { type: 'string' }, description: 'Atomic facts about it, one per item' },
  },
  required: ['name', 'entityType', 'observations'],
}
const relationSchema = {
  type: 'object',
  properties: {
    from: { type: 'string' },
    to: { type: 'string' },
    relationType: { type: 'string', description: 'Active voice, e.g. "works_on", "prefers", "depends_on"' },
  },
  required: ['from', 'to', 'relationType'],
}

serve({
  name: 'memory',
  version: '1.0.0',
  instructions: 'Long-term memory as a knowledge graph. At the start of a task that may depend on remembered context, search_nodes for relevant names. Save durable facts the user tells you (preferences, people, projects, decisions) with create_entities / add_observations.',
  tools: [
    {
      name: 'create_entities',
      description: 'Create new entities in the long-term memory graph (existing names are skipped). Use for durable facts worth remembering across sessions.',
      inputSchema: { type: 'object', properties: { entities: { type: 'array', items: entitySchema } }, required: ['entities'] },
      async handler(args) {
        const g = load()
        const added = arr(args.entities, 'entities').filter(e => e?.name && !g.entities.some(x => x.name === e.name))
          .map(e => ({ name: String(e.name), entityType: String(e.entityType ?? 'thing'), observations: (e.observations ?? []).map(String) }))
        g.entities.push(...added)
        save(g)
        return json(added)
      },
    },
    {
      name: 'create_relations',
      description: 'Create relations between entities (active voice). Duplicates are skipped.',
      inputSchema: { type: 'object', properties: { relations: { type: 'array', items: relationSchema } }, required: ['relations'] },
      async handler(args) {
        const g = load()
        const added = arr(args.relations, 'relations').filter(r => r?.from && r?.to && r?.relationType && !g.relations.some(x => sameRel(x, r)))
          .map(r => ({ from: String(r.from), to: String(r.to), relationType: String(r.relationType) }))
        g.relations.push(...added)
        save(g)
        return json(added)
      },
    },
    {
      name: 'add_observations',
      description: 'Add new facts to existing entities. Fails for unknown entity names (create them first).',
      inputSchema: {
        type: 'object',
        properties: { observations: { type: 'array', items: { type: 'object', properties: { entityName: { type: 'string' }, contents: { type: 'array', items: { type: 'string' } } }, required: ['entityName', 'contents'] } } },
        required: ['observations'],
      },
      async handler(args) {
        const g = load()
        const out = arr(args.observations, 'observations').map(o => {
          const e = g.entities.find(x => x.name === o.entityName)
          if (!e) throw new Error(`Entity "${o.entityName}" not found — create it first with create_entities`)
          const fresh = (o.contents ?? []).map(String).filter(c => !e.observations.includes(c))
          e.observations.push(...fresh)
          return { entityName: e.name, addedObservations: fresh }
        })
        save(g)
        return json(out)
      },
    },
    {
      name: 'delete_entities',
      description: 'Delete entities and all their relations.',
      inputSchema: { type: 'object', properties: { entityNames: { type: 'array', items: { type: 'string' } } }, required: ['entityNames'] },
      async handler(args) {
        const g = load()
        const names = new Set(arr(args.entityNames, 'entityNames'))
        g.entities = g.entities.filter(e => !names.has(e.name))
        g.relations = g.relations.filter(r => !names.has(r.from) && !names.has(r.to))
        save(g)
        return `Deleted ${names.size} entit${names.size === 1 ? 'y' : 'ies'}.`
      },
    },
    {
      name: 'delete_observations',
      description: 'Delete specific facts from entities.',
      inputSchema: {
        type: 'object',
        properties: { deletions: { type: 'array', items: { type: 'object', properties: { entityName: { type: 'string' }, observations: { type: 'array', items: { type: 'string' } } }, required: ['entityName', 'observations'] } } },
        required: ['deletions'],
      },
      async handler(args) {
        const g = load()
        for (const d of arr(args.deletions, 'deletions')) {
          const e = g.entities.find(x => x.name === d.entityName)
          if (e) e.observations = e.observations.filter(o => !(d.observations ?? []).includes(o))
        }
        save(g)
        return 'Observations deleted.'
      },
    },
    {
      name: 'delete_relations',
      description: 'Delete specific relations.',
      inputSchema: { type: 'object', properties: { relations: { type: 'array', items: relationSchema } }, required: ['relations'] },
      async handler(args) {
        const g = load()
        const del = arr(args.relations, 'relations')
        g.relations = g.relations.filter(r => !del.some(d => sameRel(r, d)))
        save(g)
        return 'Relations deleted.'
      },
    },
    {
      name: 'search_nodes',
      description: 'Search the memory graph: matches entity names, types and facts (case-insensitive, any of the space-separated words). Returns matching entities and their relations.',
      inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
      annotations: { readOnlyHint: true },
      async handler(args) {
        need(args, 'query')
        const g = load()
        const words = String(args.query).toLowerCase().split(/\s+/).filter(Boolean)
        const hit = e => words.some(w => e.name.toLowerCase().includes(w) || e.entityType.toLowerCase().includes(w) || e.observations.some(o => o.toLowerCase().includes(w)))
        const r = subgraph(g, g.entities.filter(hit).map(e => e.name))
        return r.entities.length ? json(r) : `Nothing found for "${args.query}".`
      },
    },
    {
      name: 'open_nodes',
      description: 'Get specific entities by name, with the relations between them and others.',
      inputSchema: { type: 'object', properties: { names: { type: 'array', items: { type: 'string' } } }, required: ['names'] },
      annotations: { readOnlyHint: true },
      async handler(args) {
        return json(subgraph(load(), arr(args.names, 'names')))
      },
    },
    {
      name: 'read_graph',
      description: 'Read the whole memory graph (can be large; prefer search_nodes).',
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true },
      async handler() {
        const g = load()
        return g.entities.length ? json(g) : 'The memory is empty.'
      },
    },
  ],
})
