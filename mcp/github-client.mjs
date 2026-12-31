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

// The model can pick a view only. The repository comes exclusively from settings.
export async function readGitHub(repository, view = 'overview', exec = run) {
  const repo = githubRepo(repository)
  if (!githubViews.includes(view)) throw new Error('不支持此 GitHub 视图。')
  const [suffix, fields] = streams[view]
  try {
    const { stdout } = await exec(process.platform === 'win32' ? 'gh.exe' : 'gh',
      ['api', '--hostname', 'github.com', '--method', 'GET', 'repos/' + repo + suffix, '--jq', fields], {
        cwd: dirname(process.execPath), windowsHide: true, timeout: 12000, maxBuffer: 128 * 1024,
        env: { ...process.env, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', GH_DEBUG: '' },
      })
    const data = JSON.parse(stdout)
    if (view === 'overview' && typeof data?.private === 'boolean' && githubRepo(data.full_name).toLowerCase() === repo.toLowerCase())
      return data
    if (view !== 'overview' && Array.isArray(data)) return data.slice(0, 10)
  } catch (e) {
    if (e.code === 'ENOENT') throw new Error('请安装 GitHub CLI 并重启 JANUS。')
    if (e.killed) throw new Error('GitHub 连接超时，请稍后重试。')
    throw new Error('无法访问仓库。请检查网络、仓库权限和 gh auth login 登录状态。')
  }
  throw new Error('GitHub 返回的仓库或数据格式已变化，请重新连接。')
}

export async function githubReport(repository, args, exec) {
  if (!args || !githubViews.includes(args.view) || Object.keys(args).length !== 1) throw new Error('只接受一个视图名 view。')
  const result = await readGitHub(repository, args.view, exec)
  return redactSecrets(JSON.stringify({ repository: githubRepo(repository), [args.view]: result })).text
}
