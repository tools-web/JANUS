// solo 内置 MCP 服务器共用的最小实现：stdio 上的 JSON-RPC（每行一条消息），只实现 tools。
// 不依赖任何 npm 包，用 solo 自带的运行时（solo.exe 以 Node 模式运行，或命令行的 node）启动。
import readline from 'node:readline'

const SUPPORTED = ['2025-06-18', '2025-03-26', '2024-11-05']

/**
 * @param {{ name: string, version?: string, instructions?: string,
 *   tools: Array<{ name: string, description: string, inputSchema: object, annotations?: object,
 *     handler: (args: any) => Promise<string | { text: string, isError?: boolean }> }> }} server
 */
export function serve(server) {
  const send = msg => process.stdout.write(JSON.stringify(msg) + '\n')
  const reply = (id, result) => send({ jsonrpc: '2.0', id, result })
  const fail = (id, code, message) => send({ jsonrpc: '2.0', id, error: { code, message } })

  const handle = async msg => {
    const { id, method, params } = msg
    if (id == null) return // 通知：不需要回复
    try {
      if (method === 'initialize') {
        const want = params?.protocolVersion
        return reply(id, {
          protocolVersion: SUPPORTED.includes(want) ? want : SUPPORTED[0],
          capabilities: { tools: {} },
          serverInfo: { name: server.name, version: server.version ?? '1.0.0' },
          ...(server.instructions ? { instructions: server.instructions } : {}),
        })
      }
      if (method === 'ping') return reply(id, {})
      if (method === 'tools/list') {
        return reply(id, { tools: server.tools.map(({ handler, ...t }) => t) })
      }
      if (method === 'tools/call') {
        const tool = server.tools.find(t => t.name === params?.name)
        if (!tool) return fail(id, -32602, `Unknown tool: ${params?.name}`)
        try {
          const out = await tool.handler(params?.arguments ?? {})
          const r = typeof out === 'string' ? { text: out } : out
          return reply(id, { content: [{ type: 'text', text: r.text }], ...(r.isError ? { isError: true } : {}) })
        } catch (e) {
          return reply(id, { content: [{ type: 'text', text: `Error: ${e?.message ?? e}` }], isError: true })
        }
      }
      fail(id, -32601, `Method not found: ${method}`)
    } catch (e) {
      fail(id, -32603, String(e?.message ?? e))
    }
  }

  const rl = readline.createInterface({ input: process.stdin })
  rl.on('line', line => {
    if (!line.trim()) return
    let msg
    try {
      msg = JSON.parse(line)
    } catch {
      return
    }
    for (const m of Array.isArray(msg) ? msg : [msg]) void handle(m)
  })
  rl.on('close', () => process.exit(0))
}

/** 参数校验：缺必填字段时给模型一个清楚的错误 */
export function need(args, ...keys) {
  for (const k of keys) {
    if (args[k] === undefined || args[k] === null || args[k] === '') throw new Error(`Missing required argument: ${k}`)
  }
}
