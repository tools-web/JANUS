// 内置 MCP：Context7 库文档查询。改写自 upstash/context7（MIT License, Copyright (c) 2021 Upstash, Inc.）
// 去掉了 SDK、遥测、OAuth，只保留两个工具；API Key 可选（CONTEXT7_API_KEY，提高额度）。
import { serve, need } from './_lib.mjs'

const API = (process.env.CONTEXT7_API_URL || 'https://context7.com/api').replace(/\/+$/, '')
const KEY = process.env.CONTEXT7_API_KEY || ''
const TIMEOUT = 30_000

function headers() {
  const h = { 'X-Context7-Source': 'mcp-server', 'X-Context7-Client-IDE': 'solo' }
  if (KEY) h.Authorization = `Bearer ${KEY}`
  return h
}

async function get(path, params) {
  const url = new URL(`${API}${path}`)
  for (const [k, v] of Object.entries(params)) if (v) url.searchParams.set(k, String(v))
  let res
  try {
    res = await fetch(url, { headers: headers(), signal: AbortSignal.timeout(TIMEOUT) })
  } catch (e) {
    throw new Error(`无法连接 Context7（${e?.cause?.code ?? e?.message ?? e}）。需要代理时在 solo 的 设置 → 常规 → 网络代理 里配置。`)
  }
  if (res.status === 429) throw new Error('Context7 请求太频繁（免费额度用完了）。稍后再试，或在 设置 → MCP 里给“库文档查询”填 Context7 API Key。')
  if (res.status === 401) throw new Error('Context7 API Key 无效。')
  if (!res.ok) throw new Error(`Context7 返回 HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`)
  return res
}

const reputation = s => (s == null ? 'Unknown' : s >= 7 ? 'High' : s >= 4 ? 'Medium' : 'Low')

serve({
  name: 'context7',
  version: '1.0.0',
  instructions: 'Use resolve-library-id first, then query-docs with the returned library ID. Use this whenever you need current documentation, API details or examples for a library or framework.',
  tools: [
    {
      name: 'resolve-library-id',
      description: `Find the Context7 library ID for a package / framework name (e.g. "Next.js", "FastAPI", "Vue", "Tailwind CSS"). Call this before query-docs unless the user already gave an ID like "/vercel/next.js".
Use it whenever you are about to write code against a library API you are not 100% sure about, the user mentions a specific version, or an error suggests the API changed. Don't call it more than 3 times per question.`,
      inputSchema: {
        type: 'object',
        properties: {
          libraryName: { type: 'string', description: 'Official library name, e.g. "Next.js", "React Router", "pandas"' },
          query: { type: 'string', description: 'What you want to do with it (used to rank results). Never include secrets or private code.' },
        },
        required: ['libraryName'],
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
      async handler(args) {
        need(args, 'libraryName')
        const res = await get('/v2/libs/search', { query: args.query || args.libraryName, libraryName: args.libraryName })
        const data = await res.json()
        const results = data?.results ?? []
        if (!results.length) return data?.error ? { text: String(data.error), isError: true } : `No libraries found for "${args.libraryName}". Try the official name or a shorter query.`
        const lines = results.slice(0, 8).map(r => [
          `- ${r.title} — ID: ${r.id}`,
          r.description ? `  ${String(r.description).slice(0, 200)}` : '',
          `  snippets: ${r.totalSnippets ?? '?'} · reputation: ${reputation(r.trustScore)}${r.benchmarkScore ? ` · score: ${r.benchmarkScore}` : ''}${r.versions?.length ? ` · versions: ${r.versions.slice(0, 6).join(', ')}` : ''}`,
        ].filter(Boolean).join('\n'))
        return `Matching libraries (pick the best match by name, reputation and snippet count; then call query-docs with its ID):\n\n${lines.join('\n')}`
      },
    },
    {
      name: 'query-docs',
      description: `Get up-to-date documentation and code examples for a library from Context7. Requires a library ID from resolve-library-id (format "/org/project" or "/org/project/version").
Ask one specific topic per call, e.g. "how to define a route with params", "useEffect cleanup". Don't call it more than 3 times per question.`,
      inputSchema: {
        type: 'object',
        properties: {
          libraryId: { type: 'string', description: 'Context7 library ID, e.g. "/vercel/next.js"' },
          query: { type: 'string', description: 'The specific topic or question. Never include secrets or private code.' },
        },
        required: ['libraryId', 'query'],
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
      async handler(args) {
        need(args, 'libraryId', 'query')
        const id = String(args.libraryId).startsWith('/') ? args.libraryId : `/${args.libraryId}`
        const res = await get('/v2/context', { query: args.query, libraryId: id })
        const text = await res.text()
        if (!text.trim()) return { text: `No documentation found for ${id}. Check the ID with resolve-library-id.`, isError: true }
        return text.length > 40_000 ? `${text.slice(0, 40_000)}\n\n…(truncated)` : text
      },
    },
  ],
})
