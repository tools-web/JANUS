// 内置 MCP：SQLite 数据库。思路改写自 modelcontextprotocol/servers-archived 的 sqlite（MIT License，Copyright (c) 2024-2025 Model Context Protocol a Series of LF Projects, LLC.）
// 用运行时自带的 node:sqlite，不需要安装任何东西。每个工具都带 db_path，可以操作任意项目里的数据库文件。
import path from 'node:path'
import fs from 'node:fs'
import { serve, need } from './_lib.mjs'

process.removeAllListeners('warning') // node:sqlite 的“实验特性”提示会写到 stderr，没必要
const { DatabaseSync } = await import('node:sqlite')

const MAX_ROWS = 500

function open(dbPath, { create = false, readOnly = false } = {}) {
  if (!dbPath) throw new Error('Missing required argument: db_path')
  const p = path.resolve(String(dbPath))
  if (!create && !fs.existsSync(p)) throw new Error(`Database file not found: ${p}`)
  return new DatabaseSync(p, readOnly ? { readOnly: true } : {})
}

function table(rows) {
  if (!rows.length) return '(no rows)'
  const cols = Object.keys(rows[0])
  const cell = v => (v === null ? 'NULL' : v instanceof Uint8Array ? `<blob ${v.length} bytes>` : String(v).replace(/\n/g, '\\n').slice(0, 300))
  const lines = [`| ${cols.join(' | ')} |`, `| ${cols.map(() => '---').join(' | ')} |`, ...rows.slice(0, MAX_ROWS).map(r => `| ${cols.map(c => cell(r[c])).join(' | ')} |`)]
  if (rows.length > MAX_ROWS) lines.push(`… ${rows.length - MAX_ROWS} more rows (add LIMIT)`)
  return lines.join('\n')
}

const isRead = q => /^\s*(select|with|pragma|explain)\b/i.test(q) && !/;\s*\S/.test(String(q).trim().replace(/;\s*$/, ''))
const dbProp = { db_path: { type: 'string', description: 'Absolute path to the .db / .sqlite file (join the project directory with the relative path)' } }

serve({
  name: 'sqlite',
  version: '1.0.0',
  tools: [
    {
      name: 'list_tables',
      description: 'List tables and views in a SQLite database file.',
      inputSchema: { type: 'object', properties: { ...dbProp }, required: ['db_path'] },
      annotations: { readOnlyHint: true },
      async handler(args) {
        const db = open(args.db_path, { readOnly: true })
        try {
          return table(db.prepare("SELECT name, type FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY name").all())
        } finally {
          db.close()
        }
      },
    },
    {
      name: 'describe_table',
      description: 'Show the columns (name, type, nullability, default, primary key), indexes and row count of a table.',
      inputSchema: { type: 'object', properties: { ...dbProp, table: { type: 'string' } }, required: ['db_path', 'table'] },
      annotations: { readOnlyHint: true },
      async handler(args) {
        need(args, 'table')
        const db = open(args.db_path, { readOnly: true })
        try {
          const t = String(args.table).replace(/"/g, '""')
          const cols = db.prepare(`PRAGMA table_info("${t}")`).all()
          if (!cols.length) return { text: `Table not found: ${args.table}`, isError: true }
          const idx = db.prepare(`PRAGMA index_list("${t}")`).all()
          const count = db.prepare(`SELECT COUNT(*) AS n FROM "${t}"`).get().n
          return `${table(cols)}\n\nIndexes: ${idx.map(i => i.name).join(', ') || '(none)'}\nRows: ${count}`
        } finally {
          db.close()
        }
      },
    },
    {
      name: 'read_query',
      description: 'Run a read-only query (SELECT / WITH / PRAGMA / EXPLAIN) and return the rows as a table (max 500 rows).',
      inputSchema: { type: 'object', properties: { ...dbProp, query: { type: 'string' } }, required: ['db_path', 'query'] },
      annotations: { readOnlyHint: true },
      async handler(args) {
        need(args, 'query')
        if (!isRead(args.query)) return { text: 'read_query only runs a single SELECT / WITH / PRAGMA / EXPLAIN statement. Use write_query for changes.', isError: true }
        const db = open(args.db_path, { readOnly: true })
        try {
          return table(db.prepare(args.query).all())
        } finally {
          db.close()
        }
      },
    },
    {
      name: 'write_query',
      description: 'Run statements that change data or schema (INSERT / UPDATE / DELETE / CREATE / ALTER / DROP). Creates the database file if it does not exist. Several statements separated by ";" are allowed.',
      inputSchema: { type: 'object', properties: { ...dbProp, query: { type: 'string' } }, required: ['db_path', 'query'] },
      annotations: { readOnlyHint: false, destructiveHint: true },
      async handler(args) {
        need(args, 'query')
        const db = open(args.db_path, { create: true })
        try {
          const before = db.prepare('SELECT total_changes() AS n').get().n
          db.exec(args.query)
          const after = db.prepare('SELECT total_changes() AS n').get().n
          return `OK. Rows changed: ${after - before}`
        } finally {
          db.close()
        }
      },
    },
  ],
})
