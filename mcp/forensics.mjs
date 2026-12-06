// 内置 MCP：磁盘 / 内存镜像取证。在本机直接读镜像，不需要挂载，也不需要把镜像传到服务器。
// 组合三个在维护的开源项目，都在本机运行：
//   - fox-it/dissect（Apache-2.0 / AGPL-3.0）：读 E01/raw/VMDK/VHD(X)/QCOW2/VDI 和 NTFS/FAT/ext 等文件系统，以及注册表、事件日志、浏览器记录等几百个取证插件
//   - volatilityfoundation/volatility3（VSL）：内存镜像分析
//   - sleuthkit/sleuthkit（IPL/CPL/GPL）：fls/icat/mmls 等，主要用来找和恢复已删除文件
// 依赖装在 ~/.solo/forensics 里（forensics_setup 工具一键安装），不影响系统里的 Python。
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import { spawn, spawnSync } from 'node:child_process'
import { serve, need } from './_lib.mjs'

const isWin = process.platform === 'win32'
const HOME = process.env.SOLO_HOME || path.join(os.homedir(), '.solo')
const BASE = path.join(HOME, 'forensics')
const VENV = path.join(BASE, 'venv')
const JOBS_DIR = path.join(BASE, 'jobs')
const EXPORTS = path.join(BASE, 'exports')
const HELPER = path.join(import.meta.dirname, 'forensics_helper.py')
const MAX_OUT = 30_000
const TSK_VERSION = '4.15.0'
const TSK_URL = `https://github.com/sleuthkit/sleuthkit/releases/download/sleuthkit-${TSK_VERSION}/sleuthkit-${TSK_VERSION}-win32.zip`
const PIP_PACKAGES = ['dissect', 'volatility3', 'pycryptodome', 'pefile', 'yara-python']
const PIP_MIRROR = 'https://pypi.tuna.tsinghua.edu.cn/simple'

// ───────────────────────── 找 Python / Sleuth Kit ─────────────────────────
const venvPython = () => path.join(VENV, isWin ? 'Scripts/python.exe' : 'bin/python')

function probePython(cmd, pre = []) {
  try {
    const r = spawnSync(cmd, [...pre, '-c', 'import sys;print(sys.executable);print("%d.%d"%sys.version_info[:2])'], { encoding: 'utf8', timeout: 20_000, windowsHide: true })
    if (r.status !== 0) return null
    const [exe, ver] = r.stdout.trim().split(/\r?\n/)
    const [maj, min] = ver.split('.').map(Number)
    // Windows 商店的 python.exe 占位程序会打开商店而不是运行，sys.executable 里带 WindowsApps 的跳过
    if (!exe || /WindowsApps/i.test(exe) && !fs.existsSync(exe)) return null
    return { exe, version: ver, ok: maj === 3 && min >= 10 }
  } catch {
    return null
  }
}

/** 系统里的 Python（用来建虚拟环境） */
function systemPython() {
  const cands = []
  if (process.env.SOLO_FORENSICS_PYTHON) cands.push([process.env.SOLO_FORENSICS_PYTHON])
  if (isWin) cands.push(['py', ['-3']], ['python'], ['python3'])
  else cands.push(['python3'], ['python'])
  let found = null
  for (const [cmd, pre] of cands) {
    const p = probePython(cmd, pre)
    if (p?.ok) return p
    found ??= p
  }
  return found
}

/** 跑取证脚本用的 Python：优先 solo 自己的虚拟环境 */
function analysisPython() {
  if (fs.existsSync(venvPython())) return venvPython()
  if (process.env.SOLO_FORENSICS_PYTHON) return process.env.SOLO_FORENSICS_PYTHON
  const p = systemPython()
  return p?.ok ? p.exe : null
}

function tskDir() {
  const cands = []
  if (process.env.SOLO_TSK_DIR) cands.push(process.env.SOLO_TSK_DIR)
  const local = path.join(BASE, 'sleuthkit')
  if (fs.existsSync(local)) {
    for (const d of fs.readdirSync(local)) cands.push(path.join(local, d, 'bin'))
    cands.push(path.join(local, 'bin'))
  }
  for (const d of cands) if (fs.existsSync(path.join(d, isWin ? 'fls.exe' : 'fls'))) return d
  // PATH 里有的话直接用
  const r = spawnSync(isWin ? 'where' : 'which', ['fls'], { encoding: 'utf8', windowsHide: true })
  if (r.status === 0 && r.stdout.trim()) return path.dirname(r.stdout.trim().split(/\r?\n/)[0])
  return null
}

const NO_PYTHON = `No Python 3.10+ found on this computer, so the image tools cannot run yet.
Install Python first (e.g. run in the local shell: winget install -e --id Python.Python.3.12 --silent --accept-package-agreements --accept-source-agreements), then call forensics_setup.`
const NO_DISSECT = 'The forensic Python packages are not installed yet. Call forensics_setup first (one time; it installs dissect, volatility3 and The Sleuth Kit into ~/.solo/forensics).'

// ───────────────────────── 后台任务 ─────────────────────────
const jobs = new Map()
let seq = 0

function clip(text, file) {
  if (text.length <= MAX_OUT) return text
  const head = text.slice(0, MAX_OUT * 0.8)
  const tail = text.slice(-MAX_OUT * 0.2)
  return `${head}\n\n… [${text.length - MAX_OUT} characters omitted — full output: ${file}] …\n\n${tail}`
}

/**
 * 启动一个进程并等它最多 waitSec 秒。超时的不杀，转成后台任务，输出写到文件里，用 forensics_job 查看。
 * 镜像大的时候（几十 GB）扫描、导出、内存插件都可能跑很久。
 */
function runJob(cmd, args, { waitSec = 300, label, env } = {}) {
  fs.mkdirSync(JOBS_DIR, { recursive: true })
  const id = `${Date.now().toString(36)}-${++seq}`
  const file = path.join(JOBS_DIR, `${id}.log`)
  const out = fs.createWriteStream(file)
  const job = { id, label: label ?? `${path.basename(cmd)} ${args.join(' ')}`.slice(0, 200), file, start: Date.now(), done: false, code: null, proc: null, text: '', err: '' }
  jobs.set(id, job)
  const proc = spawn(cmd, args, {
    windowsHide: true,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1', ...env },
  })
  job.proc = proc
  proc.stdout.on('data', d => {
    out.write(d)
    if (job.text.length < 2_000_000) job.text += d.toString('utf8')
  })
  proc.stderr.on('data', d => {
    out.write(d)
    job.err = (job.err + d.toString('utf8')).slice(-8000)
  })
  const finished = new Promise(res => {
    proc.on('error', e => {
      job.err += `\n${e.message}`
      job.done = true
      job.code = -1
      out.end()
      res()
    })
    proc.on('close', code => {
      job.done = true
      job.code = code
      job.end = Date.now()
      out.end()
      res()
    })
  })
  const timer = new Promise(res => setTimeout(res, waitSec * 1000))
  return Promise.race([finished, timer]).then(() => report(job))
}

function report(job, tail = 0) {
  const secs = Math.round(((job.end ?? Date.now()) - job.start) / 1000)
  if (!job.done) {
    const sofar = job.text.split('\n').slice(-15).join('\n')
    return {
      text: `Still running in the background (job ${job.id}, ${secs}s so far): ${job.label}
Output is being written to ${job.file}. Check later with forensics_job {"job_id":"${job.id}"} — do other work meanwhile instead of waiting idle. Background jobs stop if solo exits.${sofar.trim() ? `\n\nLatest output:\n${sofar}` : ''}`,
    }
  }
  let text = job.text
  if (tail > 0) text = text.split('\n').slice(-tail).join('\n')
  const err = job.err.trim().split('\n').filter(l => !/^\s*(WARNING|DEBUG|Progress:)/.test(l)).slice(-30).join('\n')
  if (job.code !== 0) {
    return { text: `Failed (exit ${job.code}) after ${secs}s.\n${err || ''}\n${text ? `\nOutput:\n${clip(text, job.file)}` : ''}`.trim(), isError: true }
  }
  return { text: (clip(text, job.file) || '(no output)') + (secs > 30 ? `\n\n(${secs}s; full log: ${job.file})` : '') }
}

// ───────────────────────── 工具实现 ─────────────────────────
function needPython() {
  const py = analysisPython()
  if (!py) throw new Error(NO_PYTHON)
  return py
}

function checkImage(p) {
  if (!p) throw new Error('Missing required argument: image')
  const abs = path.resolve(String(p))
  if (!fs.existsSync(abs)) throw new Error(`Image file not found on this computer: ${abs}`)
  return abs
}

async function helper(sub, args, opts = {}) {
  const py = needPython()
  const r = await runJob(py, ['-I', '-X', 'utf8', HELPER, sub, ...args.map(String)], { label: `${sub} ${args.join(' ')}`, ...opts })
  if (r.isError && /No module named|dissect is not installed/.test(r.text)) return { text: NO_DISSECT, isError: true }
  return r
}

const imageProp = { image: { type: 'string', description: 'Absolute path to the image on this computer. For split images give the first segment (.E01 / .001 / .vmdk descriptor).' } }
const pathProp = { path: { type: 'string', description: 'Path inside the image. Run image_info first to see the mount names: Windows systems are "C:/Users/..." style; otherwise "/fs0/...", "/fs1/..." per volume. "/" lists all mounts.' } }
const waitProp = { wait_seconds: { type: 'number', description: 'How long to wait before returning and leaving it as a background job (default 300).' } }

async function setup({ components, index_url, tsk_url }) {
  const want = new Set(components?.length ? components : ['python', 'tsk'])
  const log = []
  fs.mkdirSync(BASE, { recursive: true })

  if (want.has('python')) {
    if (!fs.existsSync(venvPython())) {
      const sys = systemPython()
      if (!sys) return { text: NO_PYTHON, isError: true }
      if (!sys.ok) return { text: `Found Python ${sys.version} at ${sys.exe}, but 3.10 or newer is needed.\n${NO_PYTHON}`, isError: true }
      log.push(`Creating virtual environment with ${sys.exe} (Python ${sys.version}) at ${VENV}`)
      const r = spawnSync(sys.exe, ['-m', 'venv', VENV], { encoding: 'utf8', windowsHide: true, timeout: 300_000 })
      if (r.status !== 0) return { text: `${log.join('\n')}\nvenv failed: ${r.stderr || r.stdout}`, isError: true }
    }
    const py = venvPython()
    const pipArgs = ['-m', 'pip', 'install', '--upgrade', '--disable-pip-version-check', ...PIP_PACKAGES]
    const tryInstall = async (idx) => {
      const extra = idx ? ['-i', idx] : []
      return runJob(py, [...pipArgs, ...extra], { waitSec: 1500, label: `pip install ${PIP_PACKAGES.join(' ')}${idx ? ` (-i ${idx})` : ''}` })
    }
    let r = await tryInstall(index_url)
    // 国内直连 PyPI 经常很慢或失败，没指定镜像时自动换清华源再试一次
    if (r.isError && !index_url) {
      log.push('pip from the default index failed, retrying with the Tsinghua mirror')
      r = await tryInstall(PIP_MIRROR)
    }
    if (r.isError || /Still running/.test(r.text)) {
      // yara-python 在没有编译器的机器上可能装不上，它是可选的：去掉再试
      if (r.isError && /yara/i.test(r.text)) {
        const pkgs = PIP_PACKAGES.filter(p => p !== 'yara-python')
        r = await runJob(py, ['-m', 'pip', 'install', '--upgrade', '--disable-pip-version-check', ...pkgs, ...(index_url ? ['-i', index_url] : [])], { waitSec: 1500 })
      }
      if (r.isError || /Still running/.test(r.text)) return { text: `${log.join('\n')}\n${r.text}`, isError: r.isError }
    }
    log.push('Python packages installed: ' + PIP_PACKAGES.join(', '))
  }

  if (want.has('tsk')) {
    if (!isWin) log.push('The Sleuth Kit: not Windows — install it with the system package manager (e.g. apt install sleuthkit).')
    else if (tskDir()) log.push(`The Sleuth Kit already available: ${tskDir()}`)
    else {
      const dest = path.join(BASE, 'sleuthkit')
      const zip = path.join(BASE, 'sleuthkit.zip')
      const url = tsk_url || TSK_URL
      try {
        log.push(`Downloading The Sleuth Kit ${TSK_VERSION} from ${url}`)
        const res = await fetch(url, { redirect: 'follow' })
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        fs.writeFileSync(zip, Buffer.from(await res.arrayBuffer()))
        fs.mkdirSync(dest, { recursive: true })
        // Windows 10+ 自带 tar（bsdtar）能解 zip；不行再用 PowerShell
        let r = spawnSync('tar', ['-xf', zip, '-C', dest], { encoding: 'utf8', windowsHide: true })
        if (r.status !== 0) {
          r = spawnSync('powershell', ['-NoProfile', '-Command', `Expand-Archive -Force -LiteralPath '${zip}' -DestinationPath '${dest}'`], { encoding: 'utf8', windowsHide: true })
          if (r.status !== 0) throw new Error(`unzip failed: ${r.stderr}`)
        }
        fs.rmSync(zip, { force: true })
        log.push(tskDir() ? `The Sleuth Kit installed: ${tskDir()}` : 'Unpacked, but fls.exe was not found inside.')
      } catch (e) {
        log.push(`The Sleuth Kit download failed (${e.message}). It is optional (used for deleted files). Retry with tsk_url pointing to a mirror of ${path.basename(TSK_URL)}, or unzip it into ${dest} yourself.`)
      }
    }
  }
  const st = await status()
  return `${log.join('\n')}\n\n${st}`
}

async function status() {
  const lines = []
  const py = analysisPython()
  if (!py) lines.push(NO_PYTHON)
  else {
    const r = spawnSync(py, ['-I', '-X', 'utf8', HELPER, 'check'], { encoding: 'utf8', windowsHide: true, timeout: 60_000, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } })
    lines.push((r.stdout || r.stderr || '').trim())
    if (/dissect\.target: MISSING/.test(r.stdout)) lines.push(NO_DISSECT)
  }
  const t = tskDir()
  lines.push(t ? `sleuthkit: ${t}` : 'sleuthkit: MISSING (optional; forensics_setup downloads it)')
  lines.push(`work dir: ${BASE}`)
  return lines.join('\n')
}

const TSK_TOOLS = ['mmls', 'mmstat', 'mmcat', 'fsstat', 'fls', 'ils', 'istat', 'icat', 'ffind', 'ifind', 'blkcat', 'blkls', 'blkstat', 'blkcalc', 'img_stat', 'img_cat', 'jls', 'jcat', 'fcat', 'tsk_recover', 'tsk_gettimes', 'tsk_imageinfo']

async function tsk({ tool, args, image, after, wait_seconds, output_file }) {
  need({ tool }, 'tool')
  if (!TSK_TOOLS.includes(tool)) throw new Error(`tool must be one of: ${TSK_TOOLS.join(', ')}`)
  const dir = tskDir()
  if (!dir) throw new Error(`The Sleuth Kit is not installed. ${isWin ? 'Call forensics_setup with components ["tsk"].' : 'Install it with the package manager (apt install sleuthkit).'}`)
  const exe = path.join(dir, isWin ? `${tool}.exe` : tool)
  const argv = [...(args ?? []).map(String)]
  if (image) argv.push(checkImage(image))
  for (const extra of after ?? []) argv.push(String(extra))
  if (output_file) {
    // icat / img_cat / blkls 输出的是二进制，直接写文件，不进上下文
    const outPath = path.resolve(String(output_file))
    fs.mkdirSync(path.dirname(outPath), { recursive: true })
    return new Promise(res => {
      const p = spawn(exe, argv, { windowsHide: true })
      const w = fs.createWriteStream(outPath)
      let err = ''
      p.stdout.pipe(w)
      p.stderr.on('data', d => (err = (err + d).slice(-4000)))
      p.on('error', e => res({ text: e.message, isError: true }))
      p.on('close', code => w.end(() => res(code === 0 ? `Wrote ${fs.statSync(outPath).size} bytes to ${outPath}` : { text: `exit ${code}: ${err}`, isError: true })))
    })
  }
  return runJob(exe, argv, { waitSec: wait_seconds ?? 300, label: `${tool} ${argv.join(' ')}` })
}

// ───────────────────────── MCP 定义 ─────────────────────────
serve({
  name: 'forensics',
  version: '1.0.0',
  tools: [
    {
      name: 'forensics_status',
      description: 'Check which forensic components are installed on this computer (Python, dissect, volatility3, The Sleuth Kit). Call this first when working with a disk or memory image.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true },
      handler: status,
    },
    {
      name: 'forensics_setup',
      description: 'One-time install of the forensic toolchain into ~/.solo/forensics (does not touch the system Python): a Python virtual environment with dissect, volatility3, pycryptodome, pefile, yara-python, and The Sleuth Kit Windows binaries. Needs Python 3.10+ already installed. pip falls back to the Tsinghua mirror automatically if PyPI fails.',
      inputSchema: {
        type: 'object',
        properties: {
          components: { type: 'array', items: { type: 'string', enum: ['python', 'tsk'] }, description: 'Default: both' },
          index_url: { type: 'string', description: 'Optional pip index mirror URL' },
          tsk_url: { type: 'string', description: 'Optional alternative download URL for the Sleuth Kit win32 zip' },
        },
      },
      handler: setup,
    },
    {
      name: 'image_info',
      description: 'Open a disk image read-only and show its container type, partitions/volumes, filesystems, mount names to use as paths, and detected OS details (hostname, version, users, timezone, IPs). Supports E01/Ex01/L01, raw/dd/img/001, VMDK, VHD/VHDX, QCOW2, VDI; NTFS, FAT, exFAT, ext2/3/4, XFS, Btrfs, APFS, HFS+ and more. Works directly on multi-GB images — no mounting, no copying, no upload.',
      inputSchema: { type: 'object', properties: { ...imageProp, ...waitProp }, required: ['image'] },
      annotations: { readOnlyHint: true },
      handler: a => helper('info', [checkImage(a.image)], { waitSec: a.wait_seconds ?? 300 }),
    },
    {
      name: 'image_ls',
      description: 'List a directory inside a disk image (type, size, mtime, path). depth > 1 lists recursively.',
      inputSchema: { type: 'object', properties: { ...imageProp, ...pathProp, depth: { type: 'number', description: 'Default 1' }, limit: { type: 'number', description: 'Max entries (default 3000)' }, ...waitProp }, required: ['image'] },
      annotations: { readOnlyHint: true },
      handler: a => helper('ls', [checkImage(a.image), a.path || '/', '--depth', a.depth ?? 1, '--limit', a.limit ?? 3000], { waitSec: a.wait_seconds ?? 300 }),
    },
    {
      name: 'image_stat',
      description: 'Show metadata of one file inside an image: size, inode/MFT number, all timestamps (modified/accessed/changed/created), symlink target, NTFS alternate data streams.',
      inputSchema: { type: 'object', properties: { ...imageProp, ...pathProp }, required: ['image', 'path'] },
      annotations: { readOnlyHint: true },
      handler: a => helper('stat', [checkImage(a.image), a.path]),
    },
    {
      name: 'image_read',
      description: 'Read part of a file inside an image. Text is shown decoded (UTF-8/UTF-16/GBK); binary is shown as a hexdump. Use offset/length to page through. For big or binary files that need other tools, use image_export instead.',
      inputSchema: { type: 'object', properties: { ...imageProp, ...pathProp, offset: { type: 'number' }, length: { type: 'number', description: 'Bytes to read (default 65536)' }, hex: { type: 'boolean', description: 'Force hexdump' } }, required: ['image', 'path'] },
      annotations: { readOnlyHint: true },
      handler: a => helper('cat', [checkImage(a.image), a.path, '--offset', a.offset ?? 0, '--length', Math.min(a.length ?? 65536, 1_000_000), ...(a.hex ? ['--hex'] : [])]),
    },
    {
      name: 'image_find',
      description: 'Search an image\'s file tree by name (comma-separated globs, case-insensitive, e.g. "*.evtx,*.pf"), full-path regex, type and size. Good for locating flags, documents, archives, keys, browser profiles.',
      inputSchema: {
        type: 'object',
        properties: {
          ...imageProp, ...pathProp,
          name: { type: 'string', description: 'Glob(s) on the file name, e.g. "flag*,*.zip"' },
          regex: { type: 'string', description: 'Regex on the full path' },
          type: { type: 'string', enum: ['f', 'd', 'any'] },
          min_size: { type: 'number' }, max_size: { type: 'number' },
          limit: { type: 'number', description: 'Default 500' }, ...waitProp,
        },
        required: ['image'],
      },
      annotations: { readOnlyHint: true },
      handler: a => helper('find', [checkImage(a.image), a.path || '/', '--name', a.name ?? '', '--regex', a.regex ?? '', '--type', a.type ?? 'any', '--min-size', a.min_size ?? 0, '--max-size', a.max_size ?? 0, '--limit', a.limit ?? 500], { waitSec: a.wait_seconds ?? 300 }),
    },
    {
      name: 'image_grep',
      description: 'Search file CONTENTS inside an image for a regex (e.g. "flag\\{[^}]+\\}"), under a directory or in one file, optionally only files matching name globs. utf16 also searches the UTF-16LE form (Windows strings). Prints path:offset: context. Narrow the path for big images.',
      inputSchema: {
        type: 'object',
        properties: {
          ...imageProp, ...pathProp,
          pattern: { type: 'string', description: 'Python regex (bytes)' },
          name: { type: 'string', description: 'Only files matching these globs' },
          ignore_case: { type: 'boolean' }, utf16: { type: 'boolean' },
          max_file_mb: { type: 'number', description: 'Skip files bigger than this (default 50)' },
          limit: { type: 'number', description: 'Max hits (default 200)' }, ...waitProp,
        },
        required: ['image', 'path', 'pattern'],
      },
      annotations: { readOnlyHint: true },
      handler: a => helper('grep', [checkImage(a.image), a.path, a.pattern, '--name', a.name ?? '', ...(a.ignore_case ? ['--ignore-case'] : []), ...(a.utf16 ? ['--utf16'] : []), '--max-file-mb', a.max_file_mb ?? 50, '--limit', a.limit ?? 200], { waitSec: a.wait_seconds ?? 300 }),
    },
    {
      name: 'image_export',
      description: `Copy a file or a whole directory out of an image to a folder on this computer, so other local tools (7z, strings, python, registry/evtx parsers, etc.) can work on it. Default destination: ${EXPORTS}\\<image name>. Only export what you need.`,
      inputSchema: { type: 'object', properties: { ...imageProp, ...pathProp, out_dir: { type: 'string', description: 'Destination folder on this computer' }, ...waitProp }, required: ['image', 'path'] },
      handler: a => {
        const img = checkImage(a.image)
        const out = a.out_dir ? path.resolve(a.out_dir) : path.join(EXPORTS, path.basename(img).replace(/\.[^.]+$/, ''))
        return helper('export', [img, a.path, out], { waitSec: a.wait_seconds ?? 300 })
      },
    },
    {
      name: 'image_hash',
      description: 'MD5/SHA1/SHA256 of a file inside an image.',
      inputSchema: { type: 'object', properties: { ...imageProp, ...pathProp, ...waitProp }, required: ['image', 'path'] },
      annotations: { readOnlyHint: true },
      handler: a => helper('hash', [checkImage(a.image), a.path], { waitSec: a.wait_seconds ?? 300 }),
    },
    {
      name: 'artifact_query',
      description: `Run dissect forensic plugins (target-query) against a disk image and get parsed records. Useful functions: users, hostname, os, version, ips, timezone, install_date, recyclebin, mft (all MFT entries incl. deleted), usnjrnl, evtx, evt, prefetch, amcache, shimcache, userassist, shellbags, runkeys, services, tasks, lnk, jumplist, mru, browser.history, browser.downloads, browser.cookies, browser.passwords, powershell_history, bash_history, wtmp, lastlog, syslog, walkfs, hashes, yara, sam (password hashes). Comma-separate several. Leave function empty to list plugins (use list_filter to narrow, e.g. "browser").`,
      inputSchema: {
        type: 'object',
        properties: {
          ...imageProp,
          function: { type: 'string', description: 'Plugin function(s), comma-separated' },
          list_filter: { type: 'string', description: 'When function is empty: only list plugins matching this text' },
          json: { type: 'boolean', description: 'JSON lines instead of readable records' },
          limit: { type: 'number', description: 'Max records (default 2000)' },
          args: { type: 'array', items: { type: 'string' }, description: 'Extra target-query arguments' },
          ...waitProp,
        },
        required: ['image'],
      },
      annotations: { readOnlyHint: true },
      handler: async a => {
        const py = needPython()
        const img = checkImage(a.image)
        if (!a.function) {
          const r = await runJob(py, ['-I', '-X', 'utf8', '-m', 'dissect.target.tools.query', '-q', '-l', ...(a.list_filter ? [a.list_filter] : [])], { waitSec: 120 })
          return r
        }
        const argv = ['-I', '-X', 'utf8', '-m', 'dissect.target.tools.query', '-q', '-f', a.function, a.json ? '-j' : '-s', '--limit', String(a.limit ?? 2000), ...(a.args ?? []).map(String), img]
        const r = await runJob(py, argv, { waitSec: a.wait_seconds ?? 300, label: `target-query -f ${a.function}` })
        if (r.isError && /No module named/.test(r.text)) return { text: NO_DISSECT, isError: true }
        return r
      },
    },
    {
      name: 'memory_analyze',
      description: 'Analyze a memory image (raw/.mem/.dmp/.vmem/.lime/hiberfil/crash dump) with Volatility 3. plugin examples — Windows: windows.info, windows.pslist, windows.pstree, windows.cmdline, windows.netscan, windows.filescan, windows.dumpfiles, windows.hashdump, windows.lsadump, windows.registry.hivelist, windows.registry.printkey, windows.malfind, windows.clipboard, windows.consoles; Linux: linux.pslist, linux.bash, linux.lsof; mac.*. Pass plugin options in args (e.g. ["--pid","1234"]). Plugins that dump files write into out_dir. Windows symbol tables download automatically the first time (needs internet). Long runs continue in the background.',
      inputSchema: {
        type: 'object',
        properties: {
          ...imageProp,
          plugin: { type: 'string', description: 'Volatility 3 plugin name; omit to list plugins' },
          args: { type: 'array', items: { type: 'string' } },
          renderer: { type: 'string', enum: ['quick', 'pretty', 'json', 'csv'], description: 'Default quick' },
          out_dir: { type: 'string', description: 'Where dumped files go (default ~/.solo/forensics/exports/<image>-vol)' },
          ...waitProp,
        },
        required: ['image'],
      },
      handler: async a => {
        const py = needPython()
        const img = checkImage(a.image)
        const out = a.out_dir ? path.resolve(a.out_dir) : path.join(EXPORTS, `${path.basename(img).replace(/\.[^.]+$/, '')}-vol`)
        fs.mkdirSync(out, { recursive: true })
        const cache = path.join(BASE, 'vol-cache')
        fs.mkdirSync(cache, { recursive: true })
        const argv = ['-I', '-X', 'utf8', '-c', 'import sys;sys.argv[0]="vol";from volatility3.cli import main;sys.exit(main())', '-q', '-r', a.renderer ?? 'quick', '--cache-path', cache, '-o', out, '-f', img]
        if (a.plugin) argv.push(a.plugin, ...(a.args ?? []).map(String))
        else argv.push('-h')
        const r = await runJob(py, argv, { waitSec: a.wait_seconds ?? 300, label: `vol ${a.plugin ?? '-h'} ${path.basename(img)}` })
        if (r.isError && /No module named/.test(r.text)) return { text: NO_DISSECT, isError: true }
        return r
      },
    },
    {
      name: 'sleuthkit',
      description: `Run a Sleuth Kit command on an image (E01/raw/VMDK/VHD supported). Best for deleted files and low-level work: mmls (partition table + offsets), fsstat, fls -r -d -p -o <sector offset> (list deleted entries recursively), istat / icat -o <offset> <inode> (metadata / contents of a file by inode, works for deleted files), tsk_recover -e -o <offset> <outdir> (recover all files), ils, blkls (unallocated space), img_stat. Put options in args; the image is appended after args, and "after" goes after the image (e.g. the inode for icat). For binary output (icat, blkls, img_cat) set output_file so the bytes go to a file instead of the context.`,
      inputSchema: {
        type: 'object',
        properties: {
          tool: { type: 'string', enum: TSK_TOOLS },
          args: { type: 'array', items: { type: 'string' }, description: 'Options before the image, e.g. ["-r","-d","-p","-o","2048"]' },
          ...imageProp,
          after: { type: 'array', items: { type: 'string' }, description: 'Arguments after the image, e.g. inode number for icat/istat, output dir for tsk_recover' },
          output_file: { type: 'string', description: 'Write stdout to this file (for binary output)' },
          ...waitProp,
        },
        required: ['tool'],
      },
      handler: tsk,
    },
    {
      name: 'forensics_job',
      description: 'Check, list or cancel background forensic jobs (long scans, exports, Volatility plugins, pip installs). Without job_id: list jobs.',
      inputSchema: { type: 'object', properties: { job_id: { type: 'string' }, cancel: { type: 'boolean' }, tail: { type: 'number', description: 'Only the last N lines of output' } } },
      annotations: { readOnlyHint: true },
      handler: ({ job_id, cancel, tail }) => {
        if (!job_id) {
          if (!jobs.size) return 'No jobs in this session.'
          return [...jobs.values()].map(j => `${j.id}  ${j.done ? `done (exit ${j.code})` : 'running'}  ${Math.round(((j.end ?? Date.now()) - j.start) / 1000)}s  ${j.label}  → ${j.file}`).join('\n')
        }
        const j = jobs.get(job_id)
        if (!j) return { text: `Unknown job ${job_id}`, isError: true }
        if (cancel && !j.done) {
          try {
            if (isWin) spawnSync('taskkill', ['/pid', String(j.proc.pid), '/T', '/F'], { windowsHide: true })
            else j.proc.kill()
          } catch {}
          return `Cancelled job ${job_id}.`
        }
        return report(j, tail ?? 0)
      },
    },
  ],
})
