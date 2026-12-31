import { execFile } from 'node:child_process'
import { dirname } from 'node:path'
import { promisify } from 'node:util'
import { redactSecrets } from '../src/redact.js'

const run = promisify(execFile)
const streams = {
  overview: ['', '{full_name,private,default_branch,language,stargazers_count,pushed_at}'],
  issues: ['/issues?state=open&per_page=30', '[.[] | select(.pull_request == null) | {number,title,updated_at}]'],
  pulls: ['/pulls?state=open&per_page=10', '[.[] | {number,title,draft,updated_at}]'],
  commits: ['/commits?per_page=10', '[.[] | {sha,subject:(.commit.message | split("\n")[0]),date:.commit.committer.date}]'],
  releases: ['/releases?per_page=10', '[.[] | select(.draft == false) | {tag_name,name,prerelease,published_at}]'],
}
export const githubViews = Object.keys(streams)

export function githubRepo(value) {
  const slug = typeof value === 'string' && value.trim().replace(/^https:\/\/github\.com\//i, '').replace(/\/$/, '')
  if (!slug || !/^[a-z\d](?:[a-z\d-]{0,37}[a-z\d])?\/(?!\.{1,2}$)[a-z\d_.-]{1,100}$/i.test(slug))
    throw new Error('填写 GitHub 仓库名，例如 owner/repo 或仓库主页网址。')
  return slug
}

async function ghGet(repo, suffix, fields, exec, maxBuffer = 128 * 1024) {
  try {
    const { stdout } = await exec(process.platform === 'win32' ? 'gh.exe' : 'gh',
      ['api', '--hostname', 'github.com', '--method', 'GET', 'repos/' + repo + suffix, '--jq', fields], {
        cwd: dirname(process.execPath), windowsHide: true, timeout: 12000, maxBuffer,
        env: { ...process.env, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', GH_DEBUG: '' },
      })
    return JSON.parse(stdout)
  } catch (e) {
    if (e.code === 'ENOENT') throw new Error('请安装 GitHub CLI 并重启 JANUS。')
    if (e.killed) throw new Error('GitHub 连接超时，请稍后重试。')
    throw new Error('无法访问仓库。请检查网络、仓库权限和 gh auth login 登录状态。')
  }
}

// The model can pick a view only. The repository comes exclusively from settings.
export async function readGitHub(repository, view = 'overview', exec = run) {
  const repo = githubRepo(repository)
  if (!githubViews.includes(view)) throw new Error('不支持此 GitHub 视图。')
  const [suffix, fields] = streams[view]
  const data = await ghGet(repo, suffix, fields, exec)
  if (view === 'overview' && typeof data?.private === 'boolean' && githubRepo(data.full_name).toLowerCase() === repo.toLowerCase())
    return data
  if (view !== 'overview' && Array.isArray(data)) return data.slice(0, 10)
  throw new Error('GitHub 返回的仓库或数据格式已变化，请重新连接。')
}

export async function githubReport(repository, args, exec) {
  if (!args || !githubViews.includes(args.view) || Object.keys(args).length !== 1) throw new Error('只接受一个视图名 view。')
  const result = await readGitHub(repository, args.view, exec)
  return redactSecrets(JSON.stringify({ repository: githubRepo(repository), [args.view]: result })).text
}

// Separate UI action for public skill discovery. Never exposed as an MCP view.
export async function readPublicTree(repository, ref, { useCli = false, pinnedSha, exec = run } = {}) {
  const repo = githubRepo(repository)
  async function get(suffix, fields) {
    if (useCli) return ghGet(repo, suffix, fields, exec, 12 * 1024 * 1024)
    const res = await fetch('https://api.github.com/repos/' + repo + suffix, {
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'JANUS-desktop' }, signal: AbortSignal.timeout(30000),
    })
    if (res.status === 403 || res.status === 429) throw new Error('GitHub 匿名请求受限。可勾选「使用本机 gh」后重试，或稍后再试。')
    if (res.status === 404) throw new Error('找不到公开仓库或路径。')
    if (!res.ok) throw new Error('GitHub 返回 HTTP ' + res.status)
    return res.json()
  }
  if (useCli) {
    const info = await readGitHub(repo, 'overview', exec)
    if (info.private) throw new Error('只支持从公开仓库安装技能。')
    ref ??= info.default_branch
  }
  ref ??= pinnedSha ?? (await get('')).default_branch
  if (!ref || ref === '.' || ref === '..') throw new Error('无法确认 GitHub 分支。')
  const sha = String(pinnedSha ?? (await get('/commits/' + encodeURIComponent(ref), '{sha}')).sha).toLowerCase()
  if (!/^[a-f0-9]{40}$/.test(sha)) throw new Error('固定提交号无效。')
  const data = await get('/git/trees/' + sha + '?recursive=1', '{truncated, tree: [.tree[] | {path,type,mode,size}]}')
  if (data.truncated || !Array.isArray(data.tree)) throw new Error('仓库文件树不完整，暂不能安全导入。')
  return { ref, sha, tree: data.tree }
}
