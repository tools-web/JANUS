// 模块一键化环境安装引擎（软件 CLI + 内置 MCP + 专属 Skills + 自定义盘符/文件夹 + 实时进度与取消）。
// 零个人路径、全官方上游源（GitHub Releases / PyPI / npm / 官网直链），支持在任意全新 Windows 电脑开箱安装。
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import zlib from 'node:zlib';
import {
    FORENSICS_TOOLS,
    autoDetectAndSaveForensics,
    autoDetectToolPath,
    clearToolPathCache,
    loadForensicsConfig,
    resolveForensicsTool,
    resolveForensicsTools,
    saveForensicsConfig,
} from './forensics-env.js';
import { BUILTIN_MCP } from './mcp.js';

/** 精选免 API Key 外置推荐 MCP（可随模块向导一键写入 mcpServers 并生效） */
export const RECOMMENDED_EXTERNAL_MCPS = [
    {
        name: 'playwright',
        label: 'Playwright MCP（浏览器实测与自动化）',
        desc: '自动驱动真实浏览器页面点击、截图、控制台抓错与前端/Web 漏洞实证（免 Key，需 Node/npx）',
        domains: ['coding', 'security'],
        cfg: { command: 'npx', args: ['-y', '@playwright/mcp@latest'] },
    },
    {
        name: 'serena',
        label: 'Serena LSP MCP（跨文件符号级精准重构）',
        desc: '依托 Language Server 精确跳转定义/引用并按符号编辑大型代码库（免 Key，经 uvx）',
        domains: ['coding'],
        cfg: { command: 'uvx', args: ['--from', 'git+https://github.com/oraios/serena', 'serena', 'start-mcp-server', '--context', 'ide-assistant', '--open-web-dashboard', 'False'] },
    },
    {
        name: 'markitdown',
        label: 'MarkItDown MCP（全格式办公文档转 Markdown）',
        desc: '微软开源：把 PDF / Word / Excel / PPT / Outlook 邮件转为结构化 Markdown（免 Key，经 uvx）',
        domains: ['forensics', 'ir', 'daily'],
        cfg: { command: 'uvx', args: ['markitdown-mcp'] },
    },
    {
        name: 'fetch',
        label: 'Fetch MCP（高质量网页正文提取）',
        desc: '官方 MCP：抓取网页并转为干净 Markdown 供大模型深度研读与归纳（免 Key，经 uvx）',
        domains: ['daily'],
        cfg: { command: 'uvx', args: ['mcp-server-fetch'] },
    },
];

export const DOMAIN_BUNDLES = {
    coding: {
        id: 'coding',
        label: '编程开发',
        folder: 'DevTools',
        builtinMcps: ['context7', 'sqlite'],
        skills: [
            'coding-cli-workbench', 'brainstorming', 'dispatching-parallel-agents', 'frontend-design',
            'receiving-code-review', 'requesting-code-review', 'skill-creator', 'systematic-debugging',
            'test-driven-development', 'verification-before-completion', 'webapp-testing', 'writing-plans',
        ],
    },
    security: {
        id: 'security',
        label: '攻防安全',
        folder: 'SecTools',
        builtinMcps: [],
        skills: [
            'agentic-security-audit', 'web-pentest-ctf', 'binary-pwn-reverse', 'awd-ctf-ops', 'ctf', 'ctf-web', 'ctf-pwn',
            'ctf-reverse', 'ctf-crypto', 'ctf-misc', 'ctf-blockchain', 'ctf-ai', 'ctf-osint',
            'ctf-platform', 'ctf-playbook', 'ctf-writeup',
        ],
    },
    forensics: {
        id: 'forensics',
        label: '电子取证',
        folder: 'ForensicsTools',
        builtinMcps: ['forensics', 'sqlite'],
        skills: [
            'dfir-competition', 'server-forensics', 'disk-forensics', 'memory-forensics',
            'traffic-analysis', 'mobile-forensics', 'apk-malware-reverse', 'data-crypto-forensics',
            'ctf-forensics', 'file-triage', 'encoding-toolbox',
        ],
    },
    ir: {
        id: 'ir',
        label: '应急响应',
        folder: 'IRTools',
        builtinMcps: ['forensics', 'sqlite', 'time'],
        skills: [
            'incident-response', 'ir-triage-containment', 'sigma-yara-hunting',
            'server-forensics', 'traffic-analysis', 'memory-forensics',
        ],
    },
    daily: {
        id: 'daily',
        label: 'Chat 效率工具箱',
        folder: 'DailyTools',
        builtinMcps: ['time', 'memory'],
        skills: ['daily-writing', 'doc-media-workbench', 'daily-research-plan'],
    },
};

/** 全部 66 项工具的安装配方（官方上游源；大型商业/系统级软件透明标注 manual） */
export const TOOL_INSTALL_RECIPES = {
    // ── 编程开发（DevTools） ──
    rg: { strategy: 'github-zip', repo: 'BurntSushi/ripgrep', assetRe: /x86_64-pc-windows-msvc\.zip$/i, subdir: 'DevTools/ripgrep', exeRe: /^rg\.exe$/i, sizeHint: '~2 MB' },
    fd: { strategy: 'github-zip', repo: 'sharkdp/fd', assetRe: /x86_64-pc-windows-msvc\.zip$/i, subdir: 'DevTools/fd', exeRe: /^fd\.exe$/i, sizeHint: '~2 MB' },
    astgrep: { strategy: 'github-zip', repo: 'ast-grep/ast-grep', assetRe: /app-x86_64-pc-windows-msvc\.zip$/i, subdir: 'DevTools/ast-grep', exeRe: /^(?:ast-grep|sg)\.exe$/i, sizeHint: '~6 MB' },
    gh: { strategy: 'github-zip', repo: 'cli/cli', assetRe: /windows_amd64\.zip$/i, subdir: 'DevTools/gh', exeRe: /^gh\.exe$/i, sizeHint: '~14 MB' },
    ruff: { strategy: 'github-zip', repo: 'astral-sh/ruff', assetRe: /ruff-x86_64-pc-windows-msvc\.zip$/i, subdir: 'DevTools/ruff', exeRe: /^ruff\.exe$/i, sizeHint: '~12 MB' },
    uv: { strategy: 'github-zip', repo: 'astral-sh/uv', assetRe: /uv-x86_64-pc-windows-msvc\.zip$/i, subdir: 'DevTools/uv', exeRe: /^uv\.exe$/i, sizeHint: '~15 MB' },
    biome: { strategy: 'npm', pkg: '@biomejs/biome', binName: 'biome', fallbackGithubExe: { repo: 'biomejs/biome', assetRe: /^biome-win32-x64\.exe$/i }, subdir: 'DevTools/biome', exeRe: /^biome(?:\.cmd|\.exe)?$/i, sizeHint: '~30 MB' },
    oxlint: { strategy: 'npm', pkg: 'oxlint', binName: 'oxlint', subdir: 'DevTools/oxlint', exeRe: /^oxlint(?:\.cmd|\.exe)?$/i, sizeHint: '~12 MB' },
    repomix: { strategy: 'npm', pkg: 'repomix', binName: 'repomix', subdir: 'DevTools/repomix', exeRe: /^repomix(?:\.cmd|\.exe)?$/i, sizeHint: '~8 MB' },
    semgrep: { strategy: 'uv', pkg: 'semgrep', binName: 'semgrep', python: '3.12', sizeHint: '~60 MB' },
    git: { strategy: 'winget', wingetId: 'Git.Git', sizeHint: '~65 MB' },
    node: { strategy: 'winget', wingetId: 'OpenJS.NodeJS.LTS', sizeHint: '~30 MB' },
    docker: { strategy: 'manual', manualReason: '需系统级虚拟化/WSL2 权限，建议通过 Docker Desktop 官方安装' },
    cargo: { strategy: 'manual', manualReason: 'Rust 工具链，建议通过 rustup 官网一键安装脚本配置' },

    // ── 攻防安全（SecTools） ──
    nuclei: { strategy: 'github-zip', repo: 'projectdiscovery/nuclei', assetRe: /windows_amd64\.zip$/i, subdir: 'SecTools/nuclei', exeRe: /^nuclei\.exe$/i, sizeHint: '~25 MB' },
    httpx: { strategy: 'github-zip', repo: 'projectdiscovery/httpx', assetRe: /windows_amd64\.zip$/i, subdir: 'SecTools/httpx', exeRe: /^httpx\.exe$/i, sizeHint: '~12 MB' },
    ffuf: { strategy: 'github-zip', repo: 'ffuf/ffuf', assetRe: /windows_amd64\.zip$/i, subdir: 'SecTools/ffuf', exeRe: /^ffuf\.exe$/i, sizeHint: '~4 MB' },
    katana: { strategy: 'github-zip', repo: 'projectdiscovery/katana', assetRe: /windows_amd64\.zip$/i, subdir: 'SecTools/katana', exeRe: /^katana\.exe$/i, sizeHint: '~15 MB' },
    gitleaks: { strategy: 'github-zip', repo: 'gitleaks/gitleaks', assetRe: /windows_x64\.zip$/i, subdir: 'SecTools/gitleaks', exeRe: /^gitleaks\.exe$/i, sizeHint: '~5 MB' },
    upx: { strategy: 'github-zip', repo: 'upx/upx', assetRe: /win64\.zip$/i, subdir: 'SecTools/upx', exeRe: /^upx\.exe$/i, sizeHint: '~1 MB' },
    subfinder: { strategy: 'github-zip', repo: 'projectdiscovery/subfinder', assetRe: /windows_amd64\.zip$/i, subdir: 'SecTools/subfinder', exeRe: /^subfinder\.exe$/i, sizeHint: '~10 MB' },
    trivy: { strategy: 'github-zip', repo: 'aquasecurity/trivy', assetRe: /Windows-64bit\.zip$/i, subdir: 'SecTools/trivy', exeRe: /^trivy\.exe$/i, sizeHint: '~50 MB' },
    interactsh: { strategy: 'github-zip', repo: 'projectdiscovery/interactsh', assetRe: /interactsh-client_.*_windows_amd64\.zip$/i, subdir: 'SecTools/interactsh', exeRe: /^interactsh-client\.exe$/i, sizeHint: '~10 MB' },
    rizin: { strategy: 'github-zip', repo: 'rizinorg/rizin', assetRe: /rizin-windows-shared64.*\.zip$/i, subdir: 'SecTools/rizin', exeRe: /^rizin\.exe$/i, sizeHint: '~12 MB' },
    nmap: { strategy: 'direct-zip', url: 'https://nmap.org/dist/nmap-7.92-win32.zip', subdir: 'SecTools/nmap', exeRe: /^nmap\.exe$/i, sizeHint: '~22 MB' },
    sqlmap: { strategy: 'uv', pkg: 'sqlmap', binName: 'sqlmap', python: '3.12', sizeHint: '~9 MB' },

    // ── 电子取证（ForensicsTools） ──
    hayabusa: { strategy: 'github-zip', repo: 'Yamato-Security/hayabusa', assetRe: /win-x64\.zip$/i, subdir: 'ForensicsTools/hayabusa', exeRe: /^hayabusa.*\.exe$/i, sizeHint: '~25 MB' },
    chainsaw: { strategy: 'github-zip', repo: 'WithSecureLabs/chainsaw', assetRe: /x86_64-pc-windows-msvc\.zip$/i, subdir: 'ForensicsTools/chainsaw', exeRe: /^chainsaw.*\.exe$/i, sizeHint: '~10 MB' },
    floss: { strategy: 'github-zip', repo: 'mandiant/flare-floss', assetRe: /windows\.zip$/i, subdir: 'ForensicsTools/floss', exeRe: /^floss\.exe$/i, sizeHint: '~18 MB' },
    capa: { strategy: 'github-zip', repo: 'mandiant/capa', assetRe: /windows\.zip$/i, subdir: 'ForensicsTools/capa', exeRe: /^capa\.exe$/i, sizeHint: '~22 MB' },
    yarax: { strategy: 'github-zip', repo: 'VirusTotal/yara-x', assetRe: /x86_64-pc-windows-msvc\.zip$/i, subdir: 'ForensicsTools/yara-x', exeRe: /^yr\.exe$/i, sizeHint: '~8 MB' },
    diec: { strategy: 'github-zip', repo: 'horsicq/DIE-engine', assetRe: /die_win64_portable.*\.zip$/i, subdir: 'ForensicsTools/die', exeRe: /^diec\.exe$/i, sizeHint: '~35 MB' },
    jadx: { strategy: 'github-zip', repo: 'skylot/jadx', assetRe: /^jadx-[0-9.]+\.zip$/i, subdir: 'ForensicsTools/jadx', exeRe: /^jadx(?:\.bat)?$/i, sizeHint: '~22 MB' },
    adb: { strategy: 'direct-zip', url: 'https://dl.google.com/android/repository/platform-tools-latest-windows.zip', subdir: 'ForensicsTools/platform-tools', exeRe: /^adb\.exe$/i, sizeHint: '~7 MB' },
    mftecmd: { strategy: 'direct-zip', url: 'https://download.ericzimmermanstools.com/MFTECmd.zip', subdir: 'ForensicsTools/EZTools/MFTECmd', exeRe: /^MFTECmd\.exe$/i, sizeHint: '~2 MB' },
    pecmd: { strategy: 'direct-zip', url: 'https://download.ericzimmermanstools.com/PECmd.zip', subdir: 'ForensicsTools/EZTools/PECmd', exeRe: /^PECmd\.exe$/i, sizeHint: '~2 MB' },
    evtxecmd: { strategy: 'direct-zip', url: 'https://download.ericzimmermanstools.com/EvtxECmd.zip', subdir: 'ForensicsTools/EZTools/EvtxeCmd', exeRe: /^EvtxECmd\.exe$/i, sizeHint: '~3 MB' },
    velociraptor: { strategy: 'github-gz-exe', repo: 'Velocidex/velociraptor', assetRe: /windows-amd64\.exe\.gz$/i, subdir: 'ForensicsTools/velociraptor', exeName: 'velociraptor.exe', sizeHint: '~27 MB' },
    tsk: { strategy: 'github-zip', repo: 'sleuthkit/sleuthkit', assetRe: /sleuthkit-.*-win32\.zip$/i, subdir: 'ForensicsTools/sleuthkit', exeRe: /^fls\.exe$/i, sizeHint: '~17 MB' },
    plaso: { strategy: 'uv', pkg: 'plaso', binName: 'log2timeline', python: '3.12', sizeHint: '~35 MB' },
    volatility: { strategy: 'uv', pkg: 'volatility3', binName: 'vol', python: '3.12', sizeHint: '~12 MB' },
    ges: { strategy: 'manual', manualReason: '商业取证套件（弘连火眼），请从官网安装后自动识别' },
    lovelycarve: { strategy: 'manual', manualReason: '需配合 Dokan 驱动使用，请从 GitHub Releases 按需下载' },
    starmem: { strategy: 'manual', manualReason: '内存取证引擎，请从 GitHub Releases 下载并配置路径' },
    lovelymem: { strategy: 'manual', manualReason: '内存取证 GUI/CLI 套装，请从 GitHub Releases 下载解压' },
    lovelyspark: { strategy: 'manual', manualReason: '按需从 GitHub 主页下载解压' },
    tshark: { strategy: 'winget', wingetId: 'WiresharkFoundation.Wireshark', sizeHint: '~80 MB' },
    sqlite3: { strategy: 'winget', wingetId: 'SQLite.SQLite', sizeHint: '~2 MB' },
    sevenzip: { strategy: 'winget', wingetId: '7zip.7zip', sizeHint: '~2 MB' },
    python: { strategy: 'winget', wingetId: 'Python.Python.3.12', sizeHint: '~26 MB' },
    apktool: { strategy: 'github-jar-bat', repo: 'iBotPeaches/Apktool', assetRe: /^apktool_[0-9.]+\.jar$/i, subdir: 'ForensicsTools/apktool', batName: 'apktool.bat', jarName: 'apktool.jar', sizeHint: '~26 MB' },
    ghidra: { strategy: 'manual', manualReason: '体积较大（>400 MB）且需 JDK 25+，建议按需从官网下载' },
    ida: { strategy: 'manual', manualReason: '商业/免费桌面逆向软件，建议从 Hex-Rays 官网安装' },
    exiftool: { strategy: 'winget', wingetId: 'OliverBetz.ExifTool', sizeHint: '~14 MB' },
    hashcat: { strategy: 'manual', manualReason: 'GPU 密码恢复引擎体积较大，建议从官网按显卡架构下载' },
    john: { strategy: 'manual', manualReason: '请从 Openwall 官网下载 JtR Jumbo Windows 包' },

    // ── Chat 日常效率（DailyTools） ──
    pandoc: { strategy: 'github-zip', repo: 'jgm/pandoc', assetRe: /windows-x86_64\.zip$/i, subdir: 'DailyTools/pandoc', exeRe: /^pandoc\.exe$/i, sizeHint: '~38 MB' },
    marp: { strategy: 'github-zip', repo: 'marp-team/marp-cli', assetRe: /marp-cli-.*-win\.zip$/i, subdir: 'DailyTools/marp', exeRe: /^marp\.exe$/i, sizeHint: '~28 MB' },
    ytdlp: { strategy: 'github-exe', repo: 'yt-dlp/yt-dlp', assetRe: /^yt-dlp\.exe$/i, subdir: 'DailyTools/yt-dlp', exeName: 'yt-dlp.exe', sizeHint: '~17 MB' },
    ffmpeg: { strategy: 'github-zip', repo: 'GyanD/codexffmpeg', assetRe: /essentials_build\.zip$/i, subdir: 'DailyTools/ffmpeg', exeRe: /^ffmpeg\.exe$/i, sizeHint: '~85 MB' },
    duckdb: { strategy: 'github-zip', repo: 'duckdb/duckdb', assetRe: /duckdb_cli-windows-amd64\.zip$/i, subdir: 'DailyTools/duckdb', exeRe: /^duckdb\.exe$/i, sizeHint: '~18 MB' },
    jq: { strategy: 'github-exe', repo: 'jqlang/jq', assetRe: /^jq-windows-amd64\.exe$/i, subdir: 'DailyTools/jq', exeName: 'jq.exe', sizeHint: '~3 MB' },
    typst: { strategy: 'github-zip', repo: 'typst/typst', assetRe: /typst-x86_64-pc-windows-msvc\.zip$/i, subdir: 'DailyTools/typst', exeRe: /^typst\.exe$/i, sizeHint: '~21 MB' },
    markitdown: { strategy: 'uv', pkg: 'markitdown[pdf,docx,pptx,xlsx,xls,outlook]', binName: 'markitdown', python: '3.12', sizeHint: '~45 MB' },
    whisper: { strategy: 'uv', pkg: 'openai-whisper', binName: 'whisper', python: '3.12', sizeHint: '~180 MB' },
    tesseract: { strategy: 'winget', wingetId: 'UB-Mannheim.TesseractOCR', sizeHint: '~40 MB' },

    // ── 应急响应（IRTools · 蓝队 SOC 分诊 / 检测规则 / 狩猎） ──
    osquery: { strategy: 'github-zip', repo: 'osquery/osquery', assetRe: /windows_x86_64\.zip$/i, subdir: 'IRTools/osquery', exeRe: /^osqueryi\.exe$/i, sizeHint: '~30 MB' },
    sysinternals: { strategy: 'direct-zip', url: 'https://download.sysinternals.com/files/Autoruns.zip', subdir: 'IRTools/sysinternals', exeRe: /^autorunsc(?:64)?\.exe$/i, sizeHint: '~5 MB' },
    sigma: { strategy: 'uv', pkg: 'sigma-cli', binName: 'sigma', python: '3.12', sizeHint: '~12 MB' },
    zircolite: { strategy: 'github-zip', repo: 'wagga40/Zircolite', assetRe: /windows[-_.]?(?:x64|amd64|x86_64)\.zip$/i, subdir: 'IRTools/zircolite', exeRe: /^zircolite.*\.exe$/i, sizeHint: '~70 MB' },
    loki: { strategy: 'github-zip', repo: 'Neo23x0/Loki', assetRe: /loki.*\.zip$/i, subdir: 'IRTools/loki', exeRe: /^loki\.exe$/i, sizeHint: '~35 MB' },
    suricata: { strategy: 'direct-msi', url: 'https://www.openinfosecfoundation.org/download/windows/Suricata-8.0.8-1-64bit.msi', subdir: 'IRTools/suricata', exeRe: /^suricata\.exe$/i, sizeHint: '~35 MB' },
    zeek: { strategy: 'manual', manualReason: '原生面向 Linux/WSL 部署，建议在 WSL Ubuntu 中按官网源安装' },
    kape: { strategy: 'manual', manualReason: '需向 Kroll 官网填写许可表下载后解压至 IRTools\\kape' },

    // ── v0.97.0 五方向高价值便携 CLI（全部支持一键免管理员安装） ──
    difftastic: { strategy: 'github-zip', repo: 'Wilfred/difftastic', assetRe: /x86_64-pc-windows-msvc\.zip$/i, subdir: 'DevTools/difftastic', exeRe: /^difft\.exe$/i, sizeHint: '~14 MB' },
    hyperfine: { strategy: 'github-zip', repo: 'sharkdp/hyperfine', assetRe: /x86_64-pc-windows-msvc\.zip$/i, subdir: 'DevTools/hyperfine', exeRe: /^hyperfine\.exe$/i, sizeHint: '~1 MB' },
    syft: { strategy: 'github-zip', repo: 'anchore/syft', assetRe: /windows_amd64\.zip$/i, subdir: 'SecTools/syft', exeRe: /^syft\.exe$/i, sizeHint: '~22 MB' },
    grype: { strategy: 'github-zip', repo: 'anchore/grype', assetRe: /windows_amd64\.zip$/i, subdir: 'SecTools/grype', exeRe: /^grype\.exe$/i, sizeHint: '~22 MB' },
    osvscanner: { strategy: 'github-exe', repo: 'google/osv-scanner', assetRe: /^osv-scanner_windows_amd64\.exe$/i, subdir: 'SecTools/osv-scanner', exeName: 'osv-scanner.exe', sizeHint: '~20 MB' },
    recmd: { strategy: 'direct-zip', url: 'https://download.ericzimmermanstools.com/RECmd.zip', subdir: 'ForensicsTools/EZTools/RECmd', exeRe: /^RECmd\.exe$/i, sizeHint: '~5 MB' },
    lecmd: { strategy: 'direct-zip', url: 'https://download.ericzimmermanstools.com/LECmd.zip', subdir: 'ForensicsTools/EZTools/LECmd', exeRe: /^LECmd\.exe$/i, sizeHint: '~3 MB' },
    hollowshunter: { strategy: 'github-exe', repo: 'hasherezade/hollows_hunter', assetRe: /^hollows_hunter64\.exe$/i, subdir: 'IRTools/hollows-hunter', exeName: 'hollows_hunter64.exe', sizeHint: '~2 MB' },
    yq: { strategy: 'github-exe', repo: 'mikefarah/yq', assetRe: /^yq_windows_amd64\.exe$/i, subdir: 'DailyTools/yq', exeName: 'yq.exe', sizeHint: '~11 MB' },

    // ── v0.99.40 五方向现代便携 CLI 扩容（83 → 90 项，全部支持免管理员一键安装） ──
    scc: { strategy: 'github-zip', repo: 'boyter/scc', assetRe: /scc_Windows_x86_64\.zip$/i, subdir: 'DevTools/scc', exeRe: /^scc\.exe$/i, sizeHint: '~3 MB' },
    just: { strategy: 'github-zip', repo: 'casey/just', assetRe: /x86_64-pc-windows-msvc\.zip$/i, subdir: 'DevTools/just', exeRe: /^just\.exe$/i, sizeHint: '~2 MB' },
    feroxbuster: { strategy: 'github-zip', repo: 'epi052/feroxbuster', assetRe: /^x86_64-windows-feroxbuster\.exe\.zip$/i, subdir: 'SecTools/feroxbuster', exeRe: /^feroxbuster\.exe$/i, sizeHint: '~7 MB' },
    amcacheparser: { strategy: 'direct-zip', url: 'https://download.ericzimmermanstools.com/net6/AmcacheParser.zip', subdir: 'ForensicsTools/EZTools/AmcacheParser', exeRe: /^AmcacheParser\.exe$/i, sizeHint: '~2 MB' },
    appcompatcache: { strategy: 'direct-zip', url: 'https://download.ericzimmermanstools.com/AppCompatCacheParser.zip', subdir: 'ForensicsTools/EZTools/AppCompatCacheParser', exeRe: /^AppCompatCacheParser\.exe$/i, sizeHint: '~2 MB' },
    pesieve: { strategy: 'github-zip', repo: 'hasherezade/pe-sieve', assetRe: /^pe-sieve64\.zip$/i, subdir: 'IRTools/pe-sieve', exeRe: /^pe-sieve(?:64|32)?\.exe$/i, sizeHint: '~1 MB' },
    xan: { strategy: 'github-zip', repo: 'medialab/xan', assetRe: /^xan-x86_64-pc-windows-msvc\.zip$/i, subdir: 'DailyTools/xan', exeRe: /^xan\.exe$/i, sizeHint: '~5 MB' },

    // ── v0.99.41 五方向便携 CLI 扩容（90 → 95 项） ──
    typos: { strategy: 'github-zip', repo: 'crate-ci/typos', assetRe: /x86_64-pc-windows-msvc\.zip$/i, subdir: 'DevTools/typos', exeRe: /^typos\.exe$/i, sizeHint: '~3 MB' },
    dalfox: { strategy: 'github-zip', repo: 'hahwul/dalfox', assetRe: /windows-x86_64\.zip$/i, subdir: 'SecTools/dalfox', exeRe: /^dalfox\.exe$/i, sizeHint: '~6 MB' },
    bstrings: { strategy: 'direct-zip', url: 'https://download.ericzimmermanstools.com/net9/bstrings.zip', subdir: 'ForensicsTools/EZTools/bstrings', exeRe: /^bstrings\.exe$/i, sizeHint: '~2 MB' },
    sigcheck: { strategy: 'direct-zip', url: 'https://download.sysinternals.com/files/Sigcheck.zip', subdir: 'IRTools/sigcheck', exeRe: /^sigcheck(?:64)?\.exe$/i, sizeHint: '~2 MB' },
    glow: { strategy: 'github-zip', repo: 'charmbracelet/glow', assetRe: /Windows_x86_64\.zip$/i, subdir: 'DailyTools/glow', exeRe: /^glow\.exe$/i, sizeHint: '~6 MB' },

    // ── v0.99.42 百款权威 CLI 里程碑扩容（95 → 100 项） ──
    delta: { strategy: 'github-zip', repo: 'dandavison/delta', assetRe: /x86_64-pc-windows-msvc\.zip$/i, subdir: 'DevTools/delta', exeRe: /^delta\.exe$/i, sizeHint: '~4 MB' },
    gowitness: { strategy: 'github-exe', repo: 'sensepost/gowitness', assetRe: /windows-amd64\.exe$/i, subdir: 'SecTools/gowitness', exeName: 'gowitness.exe', sizeHint: '~22 MB' },
    jlecmd: { strategy: 'direct-zip', url: 'https://download.ericzimmermanstools.com/net9/JLECmd.zip', subdir: 'ForensicsTools/EZTools/JLECmd', exeRe: /^JLECmd\.exe$/i, sizeHint: '~3 MB' },
    listdlls: { strategy: 'direct-zip', url: 'https://download.sysinternals.com/files/ListDlls.zip', subdir: 'IRTools/listdlls', exeRe: /^Listdlls(?:64)?\.exe$/i, sizeHint: '~1 MB' },
    miller: { strategy: 'github-zip', repo: 'johnkerl/miller', assetRe: /windows-amd64\.zip$/i, subdir: 'DailyTools/miller', exeRe: /^mlr\.exe$/i, sizeHint: '~6 MB' },

    // ── v1.0.0 GA 正式版五方向便携 CLI 扩容（100 → 105 项） ──
    watchexec: { strategy: 'github-zip', repo: 'watchexec/watchexec', assetRe: /x86_64-pc-windows-msvc\.zip$/i, subdir: 'DevTools/watchexec', exeRe: /^watchexec\.exe$/i, sizeHint: '~4 MB' },
    tlsx: { strategy: 'github-zip', repo: 'projectdiscovery/tlsx', assetRe: /windows_amd64\.zip$/i, subdir: 'SecTools/tlsx', exeRe: /^tlsx\.exe$/i, sizeHint: '~10 MB' },
    rbcmd: { strategy: 'direct-zip', url: 'https://download.ericzimmermanstools.com/net9/RBCmd.zip', subdir: 'ForensicsTools/EZTools/RBCmd', exeRe: /^RBCmd\.exe$/i, sizeHint: '~2 MB' },
    handle: { strategy: 'direct-zip', url: 'https://download.sysinternals.com/files/Handle.zip', subdir: 'IRTools/handle', exeRe: /^handle(?:64)?\.exe$/i, sizeHint: '~1 MB' },
    fzf: { strategy: 'github-zip', repo: 'junegunn/fzf', assetRe: /windows_amd64\.zip$/i, subdir: 'DailyTools/fzf', exeRe: /^fzf\.exe$/i, sizeHint: '~2 MB' },

    // ── v1.1.0 五方向便携 CLI 扩容（105 → 110 项） ──
    shellcheck: { strategy: 'github-zip', repo: 'koalaman/shellcheck', assetRe: /^shellcheck-v[0-9.]+\.zip$/i, subdir: 'DevTools/shellcheck', exeRe: /^shellcheck\.exe$/i, sizeHint: '~3 MB' },
    naabu: { strategy: 'github-zip', repo: 'projectdiscovery/naabu', assetRe: /windows_amd64\.zip$/i, subdir: 'SecTools/naabu', exeRe: /^naabu\.exe$/i, sizeHint: '~14 MB' },
    srumecmd: { strategy: 'direct-zip', url: 'https://download.ericzimmermanstools.com/net9/SrumECmd.zip', subdir: 'ForensicsTools/EZTools/SrumECmd', exeRe: /^SrumECmd\.exe$/i, sizeHint: '~2 MB' },
    procdump: { strategy: 'direct-zip', url: 'https://download.sysinternals.com/files/Procdump.zip', subdir: 'IRTools/procdump', exeRe: /^procdump(?:64)?\.exe$/i, sizeHint: '~1 MB' },
    zoxide: { strategy: 'github-zip', repo: 'ajeetdsouza/zoxide', assetRe: /x86_64-pc-windows-msvc\.zip$/i, subdir: 'DailyTools/zoxide', exeRe: /^zoxide\.exe$/i, sizeHint: '~1 MB' },

    // ── v1.2.0 五方向便携 CLI 扩容（110 → 120 项） ──
    xh: { strategy: 'github-zip', repo: 'ducaale/xh', assetRe: /x86_64-pc-windows-msvc\.zip$/i, subdir: 'DevTools/xh', exeRe: /^xh\.exe$/i, sizeHint: '~3 MB' },
    sd: { strategy: 'github-zip', repo: 'chmln/sd', assetRe: /x86_64-pc-windows-msvc\.zip$/i, subdir: 'DevTools/sd', exeRe: /^sd\.exe$/i, sizeHint: '~1 MB' },
    hexyl: { strategy: 'github-zip', repo: 'sharkdp/hexyl', assetRe: /x86_64-pc-windows-msvc\.zip$/i, subdir: 'SecTools/hexyl', exeRe: /^hexyl\.exe$/i, sizeHint: '~1 MB' },
    age: { strategy: 'github-zip', repo: 'FiloSottile/age', assetRe: /windows-amd64\.zip$/i, subdir: 'SecTools/age', exeRe: /^age\.exe$/i, sizeHint: '~3 MB' },
    fq: { strategy: 'github-zip', repo: 'wader/fq', assetRe: /windows_amd64\.zip$/i, subdir: 'ForensicsTools/fq', exeRe: /^fq\.exe$/i, sizeHint: '~10 MB' },
    qrtool: { strategy: 'github-zip', repo: 'sorairolake/qrtool', assetRe: /x86_64-pc-windows-msvc\.zip$/i, subdir: 'ForensicsTools/qrtool', exeRe: /^qrtool\.exe$/i, sizeHint: '~2 MB' },
    accesschk: { strategy: 'direct-zip', url: 'https://download.sysinternals.com/files/AccessChk.zip', subdir: 'IRTools/accesschk', exeRe: /^accesschk(?:64)?\.exe$/i, sizeHint: '~1 MB' },
    gron: { strategy: 'github-zip', repo: 'tomnomnom/gron', assetRe: /windows-amd64.*\.zip$/i, subdir: 'IRTools/gron', exeRe: /^gron\.exe$/i, sizeHint: '~2 MB' },
    dasel: { strategy: 'github-gz-exe', repo: 'TomWright/dasel', assetRe: /^dasel_windows_amd64\.exe\.gz$/i, subdir: 'DailyTools/dasel', exeName: 'dasel.exe', sizeHint: '~5 MB' },
    pastel: { strategy: 'github-zip', repo: 'sharkdp/pastel', assetRe: /x86_64-pc-windows-msvc\.zip$/i, subdir: 'DailyTools/pastel', exeRe: /^pastel\.exe$/i, sizeHint: '~2 MB' },
};

/** 列出本机可用磁盘与剩余空间，自动推荐空间充裕的非系统盘 */
export function listAvailableDrives() {
    if (process.platform !== 'win32') {
        let freeGb = 0;
        let totalGb = 0;
        try {
            const st = fs.statfsSync(os.homedir());
            freeGb = Math.round(((st.bavail * st.bsize) / (1024 ** 3)) * 10) / 10;
            totalGb = Math.round(((st.blocks * st.bsize) / (1024 ** 3)) * 10) / 10;
        }
        catch { }
        return [{ root: os.homedir(), letter: '~', freeGb, totalGb, recommended: true }];
    }
    const drives = [];
    for (let code = 67; code <= 90; code++) { // C..Z
        const letter = String.fromCharCode(code);
        const root = `${letter}:\\`;
        try {
            if (!fs.existsSync(root))
                continue;
            const st = fs.statfsSync(root);
            const totalGb = Math.round(((st.blocks * st.bsize) / (1024 ** 3)) * 10) / 10;
            const freeGb = Math.round(((st.bavail * st.bsize) / (1024 ** 3)) * 10) / 10;
            if (totalGb <= 0)
                continue;
            drives.push({ root, letter, freeGb, totalGb, recommended: false });
        }
        catch { }
    }
    if (!drives.length)
        drives.push({ root: 'C:\\', letter: 'C', freeGb: 0, totalGb: 0, recommended: true });
    else {
        const bestNonC = drives.filter(d => d.letter !== 'C' && d.freeGb >= 5).sort((a, b) => b.freeGb - a.freeGb)[0];
        const target = bestNonC || drives[0];
        target.recommended = true;
    }
    return drives;
}

export function defaultInstallRoot(drives = listAvailableDrives(), savedRoot = '') {
    const clean = String(savedRoot || '').trim();
    if (clean)
        return clean;
    const rec = drives.find(d => d.recommended) || drives[0];
    if (!rec)
        return path.join(os.homedir(), 'SoloTools');
    return path.join(rec.root, 'SoloTools');
}

/** 为指定模块（coding / security / forensics / daily / all）生成一键安装计划 */
export function buildInstallPlan(domain = 'all', appCfg = {}, forensicsCfgOverride = null) {
    const fcfg = forensicsCfgOverride ?? loadForensicsConfig();
    const resolvedAll = resolveForensicsTools(fcfg);
    const domains = domain === 'all' ? ['coding', 'security', 'forensics', 'ir', 'daily'] : [DOMAIN_BUNDLES[domain] ? domain : 'coding'];
    const domainSet = new Set(domains);
    const drives = listAvailableDrives();
    const defaultRoot = defaultInstallRoot(drives, fcfg.installRoot);

    const items = resolvedAll
        .filter(t => domainSet.has(t.domain))
        .map(t => {
            const recipe = TOOL_INSTALL_RECIPES[t.id] || { strategy: 'manual', manualReason: '请从官网下载安装' };
            const autoInstallable = recipe.strategy !== 'manual';
            return {
                id: t.id,
                label: t.label,
                domain: t.domain,
                tier: t.tier,
                cmd: t.cmd,
                source: t.source,
                stale: t.stale,
                found: t.found,
                path: t.path,
                hint: t.hint,
                installHint: t.installHint,
                downloadUrl: t.downloadUrl,
                downloadLabel: t.downloadLabel,
                autoInstallable,
                strategy: recipe.strategy,
                sizeHint: recipe.sizeHint || '',
                subdir: recipe.subdir || '',
                manualReason: recipe.manualReason || '',
            };
        });

    const mcpNames = [...new Set(domains.flatMap(d => DOMAIN_BUNDLES[d]?.builtinMcps ?? []))];
    const builtinMcps = mcpNames
        .map(name => {
            const def = BUILTIN_MCP.find(x => x.name === name);
            if (!def) return null;
            const enabled = appCfg?.builtinMcp?.[name]?.enabled ?? Boolean(def.defaultEnabled);
            return { name: def.name, label: def.label, desc: def.desc, enabled };
        })
        .filter(Boolean);

    const externalMcps = RECOMMENDED_EXTERNAL_MCPS
        .filter(m => m.domains.some(d => domainSet.has(d)))
        .map(m => ({
            name: m.name,
            label: m.label,
            desc: m.desc,
            domains: m.domains,
            added: Boolean(appCfg?.mcpServers?.[m.name]),
        }));

    const skillNames = [...new Set(domains.flatMap(d => DOMAIN_BUNDLES[d]?.skills ?? []))];
    const disabledSet = new Set(appCfg?.disabledSkills ?? []);
    const disabledInDomain = skillNames.filter(n => disabledSet.has(n));

    const missingAuto = items.filter(x => !x.found && x.autoInstallable);
    const missingManual = items.filter(x => !x.found && !x.autoInstallable);

    return {
        domain: domain === 'all' ? 'all' : domains[0],
        domainLabel: domain === 'all' ? '全部五大模块（编程 / 攻防 / 取证 / 应急 / Chat）' : DOMAIN_BUNDLES[domains[0]].label,
        drives,
        defaultRoot,
        items,
        builtinMcps,
        externalMcps,
        skills: {
            total: skillNames.length,
            names: skillNames,
            disabledCount: disabledInDomain.length,
            disabledNames: disabledInDomain,
        },
        summary: {
            totalTools: items.length,
            readyTools: items.filter(x => x.found).length,
            missingAutoCount: missingAuto.length,
            missingManualCount: missingManual.length,
        },
    };
}

function execFileAsync(cmd, args, opts = {}) {
    return new Promise((resolve, reject) => {
        const child = execFile(cmd, args, { maxBuffer: 16 * 1024 * 1024, windowsHide: true, ...opts }, (err, stdout, stderr) => {
            if (err) {
                err.stdout = stdout;
                err.stderr = stderr;
                reject(err);
            }
            else {
                resolve({ stdout, stderr });
            }
        });
        if (opts.signal) {
            const onAbort = () => {
                try { child.kill(); } catch { }
            };
            if (opts.signal.aborted)
                onAbort();
            else
                opts.signal.addEventListener('abort', onAbort, { once: true });
        }
    });
}

function findMatchingExe(dir, re, maxDepth = 3) {
    if (!dir || !fs.existsSync(dir))
        return '';
    const queue = [{ p: dir, depth: 0 }];
    while (queue.length) {
        const { p, depth } = queue.shift();
        let entries = [];
        try { entries = fs.readdirSync(p, { withFileTypes: true }); }
        catch { continue; }
        for (const e of entries) {
            const full = path.join(p, e.name);
            if (e.isFile() && re.test(e.name))
                return full;
            if (e.isDirectory() && depth < maxDepth)
                queue.push({ p: full, depth: depth + 1 });
        }
    }
    return '';
}

async function streamDownload(url, destFile, { fetchImpl = fetch, signal, onChunk } = {}) {
    fs.mkdirSync(path.dirname(destFile), { recursive: true });
    let lastErr;
    for (let attempt = 1; attempt <= 3; attempt++) {
        if (signal?.aborted)
            throw new Error('安装已取消');
        const part = `${destFile}.part`;
        try {
            const reqSignal = fetchImpl === fetch
                ? (signal ? AbortSignal.any([signal, AbortSignal.timeout(20_000)]) : AbortSignal.timeout(20_000))
                : signal;
            const res = await fetchImpl(url, {
                headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) solo-installer/1.2' },
                redirect: 'follow',
                signal: reqSignal,
            });
            if (!res.ok)
                throw new Error(`HTTP ${res.status} (${url})`);
            const totalBytes = Number(res.headers?.get?.('content-length') || 0);
            const ws = fs.createWriteStream(part);
            let downloadedBytes = 0;
            let lastEmit = 0;
            try {
                if (res.body?.getReader) {
                    const reader = res.body.getReader();
                    while (true) {
                        if (signal?.aborted) {
                            await reader.cancel().catch(() => { });
                            throw new Error('安装已取消');
                        }
                        const { done, value } = await reader.read();
                        if (done) break;
                        const buf = Buffer.from(value);
                        if (!ws.write(buf))
                            await new Promise(r => ws.once('drain', r));
                        downloadedBytes += buf.length;
                        const now = Date.now();
                        if (onChunk && (now - lastEmit >= 120 || (totalBytes > 0 && downloadedBytes >= totalBytes))) {
                            lastEmit = now;
                            onChunk(downloadedBytes, totalBytes);
                        }
                    }
                }
                else {
                    const ab = await res.arrayBuffer();
                    const buf = Buffer.from(ab);
                    ws.write(buf);
                    downloadedBytes = buf.length;
                    onChunk?.(downloadedBytes, totalBytes || buf.length);
                }
            }
            finally {
                await new Promise(r => ws.end(r));
            }
            if (downloadedBytes < 512)
                throw new Error(`下载内容过小（${downloadedBytes} B），可能被网络中断`);
            fs.renameSync(part, destFile);
            return downloadedBytes;
        }
        catch (e) {
            try { fs.rmSync(part, { force: true }); } catch { }
            if (signal?.aborted || /取消/.test(String(e?.message)))
                throw new Error('安装已取消');
            if (fetchImpl === fetch && process.platform === 'win32') {
                try {
                    await execFileAsync('curl.exe', ['-fsSL', '--retry', '2', '--connect-timeout', '15', '--max-time', '120', '-A', 'solo-installer/1.2', '-o', part, url], { signal });
                    const st = fs.statSync(part);
                    if (st.size >= 512) {
                        onChunk?.(st.size, st.size);
                        fs.renameSync(part, destFile);
                        return st.size;
                    }
                }
                catch {
                    try { fs.rmSync(part, { force: true }); } catch { }
                }
            }
            lastErr = e;
            if (attempt < 3)
                await new Promise(r => setTimeout(r, 1200 * attempt));
        }
    }
    throw lastErr;
}

async function resolveGithubReleaseAsset(repo, assetRe, { fetchImpl = fetch, signal } = {}) {
    const res = await fetchImpl(`https://api.github.com/repos/${repo}/releases/latest`, {
        headers: { 'User-Agent': 'solo-installer/0.92' },
        signal,
    });
    if (!res.ok)
        throw new Error(`查询 GitHub Releases 失败（${repo}: HTTP ${res.status}）`);
    const data = await res.json();
    const asset = (data.assets || []).find(a => assetRe.test(a.name));
    if (!asset)
        throw new Error(`未在 ${repo}（${data.tag_name || 'latest'}）找到匹配 Windows 的安装包`);
    return { tag: data.tag_name || '', name: asset.name, url: asset.browser_download_url };
}

async function extractZip(zipFile, destDir, { sevenZipPath = '', execImpl = execFileAsync, signal } = {}) {
    fs.mkdirSync(destDir, { recursive: true });
    if (sevenZipPath && fs.existsSync(sevenZipPath)) {
        await execImpl(sevenZipPath, ['x', '-y', `-o${destDir}`, zipFile], { signal });
        return;
    }
    if (process.platform === 'win32') {
        // 使用 Windows 内置 PowerShell Expand-Archive，全新裸机无 7-Zip 也能正常解压
        const ps = 'Expand-Archive -LiteralPath $args[0] -DestinationPath $args[1] -Force';
        await execImpl('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', ps, zipFile, destDir], { signal });
        return;
    }
    await execImpl('unzip', ['-o', zipFile, '-d', destDir], { signal });
}

function findExecutableForInstall(id, existingResolved, installRoot) {
    const fromResolved = existingResolved.find(t => t.id === id && t.found)?.path;
    if (fromResolved && fs.existsSync(fromResolved))
        return fromResolved;
    if (id === 'uv') {
        const localUv = findMatchingExe(path.join(installRoot, 'DevTools', 'uv'), /^uv\.exe$/i, 2);
        if (localUv) return localUv;
    }
    return '';
}

// WinGet 不一定把程序装到所选目录，也不会刷新当前 Electron 进程的 PATH。
// 每次复查只看这一个工具，并重新读取本轮中可能刚由用户指定的配置。
function refreshWindowsCli(spec) {
    clearToolPathCache();
    const current = resolveForensicsTool(spec);
    return current.found ? current.path : '';
}

async function installWingetTool(spec, recipe, { reinstall, execImpl, signal, emitProg }) {
    if (process.platform !== 'win32')
        throw new Error('WinGet 静默安装仅适用于 Windows 10/11');
    const { id, label } = spec;
    const cli = id === 'sevenzip' || id === 'sqlite3';
    if (cli && !reinstall) {
        const existing = refreshWindowsCli(spec);
        if (existing) return { finalBin: existing, reused: true };
    }
    emitProg({
        stage: 'installing', itemId: id, itemLabel: label, itemStatus: 'installing', itemPercent: 35,
        message: `正在通过 Windows WinGet 静默安装 ${recipe.wingetId}…`,
    });
    const args = ['install', '--id', recipe.wingetId, '--exact', '--silent', '--accept-package-agreements', '--accept-source-agreements'];
    let alreadyInstalled = false;
    try {
        await execImpl('winget.exe', args, { signal });
    }
    catch (err) {
        if (signal?.aborted) throw new Error('安装已取消');
        const out = [err?.stdout, err?.stderr, err?.message].join('\n');
        alreadyInstalled = /already installed|no (?:applicable|available) upgrade|已安装|没有可用的升级/i.test(out);
        if (!alreadyInstalled) {
            // WinGet 的提示语言不固定。非重装时，文件确已就绪即可使用。
            const existing = cli && !reinstall && refreshWindowsCli(spec);
            if (existing) return { finalBin: existing, reused: true };
            throw new Error(`WinGet 安装失败：${String(err?.message || err).split(/\r?\n/)[0].slice(0, 120)}`);
        }
    }
    if (signal?.aborted) throw new Error('安装已取消');
    if (cli) {
        const finalBin = refreshWindowsCli(spec);
        if (!finalBin)
            throw new Error(`WinGet 已结束，尚未找到 ${id === 'sevenzip' ? '7z.exe 或 7zz.exe' : 'sqlite3.exe'}。可选择已有工具指定路径。`);
        return { finalBin, reused: alreadyInstalled };
    }

    clearToolPathCache();
    let finalBin = autoDetectToolPath(spec) || '';
    if (!finalBin && process.env.LOCALAPPDATA) {
        const link = path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links', `${spec.cmd}.exe`);
        if (fs.existsSync(link)) finalBin = link;
    }
    return { finalBin, reused: false };
}

/**
 * 执行模块一键安装任务：按序安装勾选的 CLI 软件（落到用户选定的盘符/目录）、启用内置 MCP、启用模块 Skills，全程回调实时进度。
 */
export async function runInstallPlan({
    jobId = `inst-${Date.now()}`,
    domain = 'all',
    installRoot,
    toolIds = [],
    reinstallIds = [],
    enableMcps = [],
    enableExternalMcps = [],
    enableSkills = [],
    signal,
    onProgress = () => { },
    applyConfigPatch = null,
    deps = {},
} = {}) {
    const fetchImpl = deps.fetchImpl ?? fetch;
    const execImpl = deps.execImpl ?? execFileAsync;
    const requestedRoot = String(installRoot || '').trim() || defaultInstallRoot();
    if (!path.isAbsolute(requestedRoot))
        throw new Error(`安装目录必须是绝对路径：${requestedRoot}`);
    const rootDir = path.resolve(requestedRoot);
    fs.mkdirSync(rootDir, { recursive: true });
    // 持久化用户的安装根目录，下次打开自动记忆并参与探测
    saveForensicsConfig({ installRoot: rootDir });

    const allSpecs = new Map(FORENSICS_TOOLS.map(s => [s.id, s]));
    const resolvedBefore = resolveForensicsTools();
    const sevenZipPath = resolvedBefore.find(t => t.id === 'sevenzip' && t.found)?.path || '';

    // 整理待安装的软件列表：若包含 uv 类工具且本机未装 uv，自动在队列最前面补上 uv 引导安装！
    const cleanToolIds = [...new Set((toolIds || []).filter(id => allSpecs.has(id) && TOOL_INSTALL_RECIPES[id]?.strategy !== 'manual'))];
    const needsUv = cleanToolIds.some(id => TOOL_INSTALL_RECIPES[id]?.strategy === 'uv');
    const hasUvAlready = Boolean(findExecutableForInstall('uv', resolvedBefore, rootDir));
    if (needsUv && !hasUvAlready && !cleanToolIds.includes('uv'))
        cleanToolIds.unshift('uv');
    else if (cleanToolIds.includes('uv')) {
        cleanToolIds.splice(cleanToolIds.indexOf('uv'), 1);
        cleanToolIds.unshift('uv');
    }

    const totalSteps = cleanToolIds.length + (enableMcps.length ? 1 : 0) + (enableExternalMcps.length ? 1 : 0) + (enableSkills.length ? 1 : 0) + 1; // +1 final verify
    let completedSteps = 0;

    const emitProg = (patch = {}) => {
        const itemFrac = typeof patch.itemPercent === 'number' ? Math.max(0, Math.min(100, patch.itemPercent)) / 100 : 0;
        const overallPercent = patch.done
            ? 100
            : Math.min(99, Math.round(((completedSteps + itemFrac) / Math.max(1, totalSteps)) * 100));
        onProgress({
            jobId,
            domain,
            installRoot: rootDir,
            totalSteps,
            completedSteps,
            overallPercent,
            ...patch,
        });
    };

    const results = {
        jobId,
        installRoot: rootDir,
        installed: [],
        failed: [],
        skipped: [],
        mcpsEnabled: [],
        externalMcpsAdded: [],
        skillsEnabled: [],
        cancelled: false,
    };

    const installedPaths = {};
    emitProg({ stage: 'start', message: `准备安装到 ${rootDir}（共 ${totalSteps} 步）…` });

    // ── Phase 1: CLI 软件安装 ──
    for (const id of cleanToolIds) {
        if (signal?.aborted) {
            results.cancelled = true;
            break;
        }
        const spec = allSpecs.get(id);
        const recipe = TOOL_INSTALL_RECIPES[id];
        emitProg({
            stage: 'tool',
            itemId: id,
            itemLabel: spec.label,
            itemStatus: 'running',
            itemPercent: 5,
            message: `正在准备 ${spec.label}…`,
        });

        try {
            let finalBin = '';
            let reused = false;
            const destDir = recipe.subdir ? path.join(rootDir, recipe.subdir) : path.join(rootDir, id);

            if (recipe.strategy === 'github-zip' || recipe.strategy === 'direct-zip') {
                const url = recipe.strategy === 'direct-zip'
                    ? recipe.url
                    : (await resolveGithubReleaseAsset(recipe.repo, recipe.assetRe, { fetchImpl, signal })).url;
                const tmpZip = path.join(os.tmpdir(), `solo-inst-${id}-${Date.now()}.zip`);
                try {
                    await streamDownload(url, tmpZip, {
                        fetchImpl,
                        signal,
                        onChunk: (got, total) => {
                            const pct = total > 0 ? Math.min(82, Math.round((got / total) * 80)) : 40;
                            const mbGot = (got / 1048576).toFixed(1);
                            const mbTot = total > 0 ? ` / ${(total / 1048576).toFixed(1)} MB` : ' MB';
                            emitProg({
                                stage: 'downloading',
                                itemId: id,
                                itemLabel: spec.label,
                                itemStatus: 'downloading',
                                itemPercent: pct,
                                downloadedBytes: got,
                                totalBytes: total,
                                message: `正在下载 ${spec.label}（${mbGot}${mbTot}）…`,
                            });
                        },
                    });
                    emitProg({
                        stage: 'extracting',
                        itemId: id,
                        itemLabel: spec.label,
                        itemStatus: 'extracting',
                        itemPercent: 88,
                        message: `正在解压 ${spec.label} 到 ${destDir}…`,
                    });
                    await extractZip(tmpZip, destDir, { sevenZipPath, execImpl, signal });
                }
                finally {
                    try { fs.rmSync(tmpZip, { force: true }); } catch { }
                }
                finalBin = findMatchingExe(destDir, recipe.exeRe || new RegExp(`^${spec.cmd}\\.exe$`, 'i'), 4);
            }
            else if (recipe.strategy === 'direct-msi') {
                if (process.platform !== 'win32')
                    throw new Error('MSI 便携解包仅支持 Windows 平台');
                const tmpMsi = path.join(os.tmpdir(), `solo-inst-${id}-${Date.now()}.msi`);
                try {
                    await streamDownload(recipe.url, tmpMsi, {
                        fetchImpl,
                        signal,
                        onChunk: (got, total) => {
                            const pct = total > 0 ? Math.min(82, Math.round((got / total) * 80)) : 40;
                            const mbGot = (got / 1048576).toFixed(1);
                            const mbTot = total > 0 ? ` / ${(total / 1048576).toFixed(1)} MB` : ' MB';
                            emitProg({
                                stage: 'downloading',
                                itemId: id,
                                itemLabel: spec.label,
                                itemStatus: 'downloading',
                                itemPercent: pct,
                                downloadedBytes: got,
                                totalBytes: total,
                                message: `正在下载 ${spec.label}（${mbGot}${mbTot}）…`,
                            });
                        },
                    });
                    emitProg({
                        stage: 'extracting',
                        itemId: id,
                        itemLabel: spec.label,
                        itemStatus: 'extracting',
                        itemPercent: 88,
                        message: `正在免管理员便携解包 ${spec.label} 到 ${destDir}…`,
                    });
                    fs.mkdirSync(destDir, { recursive: true });
                    await execImpl('msiexec.exe', ['/a', tmpMsi, '/qn', `TARGETDIR=${destDir}`], { signal });
                }
                finally {
                    try { fs.rmSync(tmpMsi, { force: true }); } catch { }
                }
                finalBin = findMatchingExe(destDir, recipe.exeRe || new RegExp(`^${spec.cmd}\\.exe$`, 'i'), 4);
            }
            else if (recipe.strategy === 'github-exe') {
                const asset = await resolveGithubReleaseAsset(recipe.repo, recipe.assetRe, { fetchImpl, signal });
                const outFile = path.join(destDir, recipe.exeName || `${spec.cmd}.exe`);
                await streamDownload(asset.url, outFile, {
                    fetchImpl,
                    signal,
                    onChunk: (got, total) => {
                        const pct = total > 0 ? Math.min(92, Math.round((got / total) * 90)) : 50;
                        emitProg({
                            stage: 'downloading',
                            itemId: id,
                            itemLabel: spec.label,
                            itemStatus: 'downloading',
                            itemPercent: pct,
                            downloadedBytes: got,
                            totalBytes: total,
                            message: `正在下载 ${spec.label}（${(got / 1048576).toFixed(1)}${total > 0 ? ` / ${(total / 1048576).toFixed(1)} MB` : ' MB'}）…`,
                        });
                    },
                });
                finalBin = outFile;
            }
            else if (recipe.strategy === 'github-gz-exe') {
                const asset = await resolveGithubReleaseAsset(recipe.repo, recipe.assetRe, { fetchImpl, signal });
                const tmpGz = path.join(os.tmpdir(), `solo-inst-${id}-${Date.now()}.gz`);
                const outFile = path.join(destDir, recipe.exeName || `${spec.cmd}.exe`);
                try {
                    await streamDownload(asset.url, tmpGz, {
                        fetchImpl,
                        signal,
                        onChunk: (got, total) => {
                            const pct = total > 0 ? Math.min(82, Math.round((got / total) * 80)) : 45;
                            emitProg({
                                stage: 'downloading',
                                itemId: id,
                                itemLabel: spec.label,
                                itemStatus: 'downloading',
                                itemPercent: pct,
                                downloadedBytes: got,
                                totalBytes: total,
                                message: `正在下载 ${spec.label}（${(got / 1048576).toFixed(1)}${total > 0 ? ` / ${(total / 1048576).toFixed(1)} MB` : ' MB'}）…`,
                            });
                        },
                    });
                    emitProg({ stage: 'extracting', itemId: id, itemLabel: spec.label, itemStatus: 'extracting', itemPercent: 88, message: `正在解压 ${spec.label}…` });
                    fs.mkdirSync(destDir, { recursive: true });
                    await pipeline(fs.createReadStream(tmpGz), zlib.createGunzip(), fs.createWriteStream(outFile));
                }
                finally {
                    try { fs.rmSync(tmpGz, { force: true }); } catch { }
                }
                finalBin = outFile;
            }
            else if (recipe.strategy === 'npm') {
                const npmPrefix = path.join(rootDir, 'npm-tools');
                fs.mkdirSync(npmPrefix, { recursive: true });
                emitProg({ stage: 'installing', itemId: id, itemLabel: spec.label, itemStatus: 'installing', itemPercent: 40, message: `正在通过 npm 安装 ${recipe.pkg} 到 ${npmPrefix}…` });
                const runNpm = async (extraArgs = []) => {
                    const args = ['install', '--prefix', npmPrefix, ...extraArgs, recipe.pkg];
                    if (process.platform === 'win32') {
                        // Node 20.12+/24 在 Windows 下禁止 execFile 直接执行 .cmd（会报 EINVAL），经 cmd.exe /d /c 调用既安全又兼容带空格路径
                        await execImpl('cmd.exe', ['/d', '/c', 'npm.cmd', ...args], { signal });
                    }
                    else {
                        await execImpl('npm', args, { signal });
                    }
                };
                try {
                    try {
                        await runNpm(['--registry=https://registry.npmmirror.com']);
                    }
                    catch {
                        if (signal?.aborted) throw new Error('安装已取消');
                        await runNpm();
                    }
                    const binDir = path.join(npmPrefix, 'node_modules', '.bin');
                    const ext = process.platform === 'win32' ? '.cmd' : '';
                    const cand = path.join(binDir, `${recipe.binName || spec.cmd}${ext}`);
                    if (fs.existsSync(cand))
                        finalBin = cand;
                }
                catch (npmErr) {
                    // 若本机未装 Node/npm 且有 GitHub 直链兜底（如 biome），自动回退下载原生 exe！
                    if (recipe.fallbackGithubExe) {
                        const asset = await resolveGithubReleaseAsset(recipe.fallbackGithubExe.repo, recipe.fallbackGithubExe.assetRe, { fetchImpl, signal });
                        const outFile = path.join(destDir, `${recipe.binName || spec.cmd}.exe`);
                        await streamDownload(asset.url, outFile, { fetchImpl, signal });
                        finalBin = outFile;
                    }
                    else {
                        throw new Error(`需要本机已安装 Node.js / npm：${npmErr?.message ?? npmErr}`);
                    }
                }
            }
            else if (recipe.strategy === 'uv') {
                const uvExe = installedPaths.uv || findExecutableForInstall('uv', resolvedBefore, rootDir);
                if (!uvExe)
                    throw new Error('未检测到 uv 运行环境，请先勾选安装 uv');
                const uvToolDir = path.join(rootDir, 'uv-tools', 'env');
                const uvBinDir = path.join(rootDir, 'uv-tools', 'bin');
                fs.mkdirSync(uvToolDir, { recursive: true });
                fs.mkdirSync(uvBinDir, { recursive: true });
                const uvEnv = {
                    ...process.env,
                    UV_TOOL_DIR: uvToolDir,
                    UV_TOOL_BIN_DIR: uvBinDir,
                    UV_PYTHON_INSTALL_DIR: path.join(rootDir, 'uv-tools', 'python'),
                    UV_CACHE_DIR: path.join(rootDir, 'uv-tools', 'cache'),
                };
                emitProg({ stage: 'installing', itemId: id, itemLabel: spec.label, itemStatus: 'installing', itemPercent: 35, message: `正在通过 uv 安装 ${recipe.pkg} 到 ${uvBinDir}…` });
                const baseArgs = ['tool', 'install', '--force'];
                if (recipe.python)
                    baseArgs.push('--python', recipe.python);
                try {
                    // 优先使用国内镜像以大幅提升成功率与速度，失败时自动回退官方 PyPI
                    await execImpl(uvExe, [...baseArgs, '-i', 'https://pypi.tuna.tsinghua.edu.cn/simple', recipe.pkg], { env: uvEnv, signal });
                }
                catch {
                    if (signal?.aborted) throw new Error('安装已取消');
                    await execImpl(uvExe, [...baseArgs, recipe.pkg], { env: uvEnv, signal });
                }
                const ext = process.platform === 'win32' ? '.exe' : '';
                const cand = path.join(uvBinDir, `${recipe.binName || spec.cmd}${ext}`);
                if (fs.existsSync(cand))
                    finalBin = cand;
            }
            else if (recipe.strategy === 'github-jar-bat') {
                const asset = await resolveGithubReleaseAsset(recipe.repo, recipe.assetRe, { fetchImpl, signal });
                const jarFile = path.join(destDir, recipe.jarName || `${id}.jar`);
                const batFile = path.join(destDir, recipe.batName || `${id}.bat`);
                await streamDownload(asset.url, jarFile, {
                    fetchImpl,
                    signal,
                    onChunk: (got, total) => {
                        const pct = total > 0 ? Math.min(90, Math.round((got / total) * 90)) : 50;
                        emitProg({
                            stage: 'downloading',
                            itemId: id,
                            itemLabel: spec.label,
                            itemStatus: 'downloading',
                            itemPercent: pct,
                            downloadedBytes: got,
                            totalBytes: total,
                            message: `正在下载 ${spec.label}（${(got / 1048576).toFixed(1)}${total > 0 ? ` / ${(total / 1048576).toFixed(1)} MB` : ' MB'}）…`,
                        });
                    },
                });
                fs.writeFileSync(batFile, `@echo off\r\nsetlocal\r\njava -jar "%~dp0${path.basename(jarFile)}" %*\r\n`, 'utf8');
                finalBin = batFile;
            }
            else if (recipe.strategy === 'winget') {
                const reinstall = Array.isArray(reinstallIds) && reinstallIds.includes(id);
                ({ finalBin, reused } = await installWingetTool(spec, recipe, { reinstall, execImpl, signal, emitProg }));
            }

            if (!finalBin || !fs.existsSync(finalBin))
                throw new Error(`安装完成但未在目标目录定位到可执行文件（${spec.cmd}）`);

            installedPaths[id] = finalBin;
            saveForensicsConfig({ tools: { [id]: finalBin } });
            results.installed.push({ id, label: spec.label, path: finalBin, ...(reused ? { reused: true } : {}) });
            completedSteps++;
            emitProg({
                stage: 'tool-done',
                itemId: id,
                itemLabel: spec.label,
                itemStatus: 'done',
                itemPercent: 0,
                path: finalBin,
                ...(reused ? { reused: true } : {}),
                message: reused ? `✓ 已使用现有 ${spec.label}` : `✓ ${spec.label} 已安装就绪`,
            });
        }
        catch (e) {
            if (signal?.aborted || /取消/.test(String(e?.message))) {
                results.cancelled = true;
                emitProg({ stage: 'cancelled', itemId: id, itemLabel: spec.label, itemStatus: 'cancelled', message: '安装已由用户取消' });
                break;
            }
            const errMsg = String(e?.message ?? e).split(/\r?\n/)[0].slice(0, 180);
            results.failed.push({ id, label: spec.label, error: errMsg, downloadUrl: spec.downloadUrl });
            completedSteps++;
            emitProg({
                stage: 'tool-error',
                itemId: id,
                itemLabel: spec.label,
                itemStatus: 'error',
                itemPercent: 0,
                error: errMsg,
                downloadUrl: spec.downloadUrl,
                message: `✕ ${spec.label} 安装失败：${errMsg}`,
            });
        }
    }

    function finishConfigStep(stage, itemId, itemLabel, message) {
        completedSteps++;
        const failure = results.failed.find(row => row.id === itemId);
        emitProg({ stage, itemId, itemLabel, itemStatus: failure ? 'error' : 'done',
            itemPercent: 0, message: failure?.error || message, error: failure?.error });
    }

    // ── Phase 2: 内置 MCP 一键启用 ──
    if (!results.cancelled && enableMcps.length && applyConfigPatch) {
        emitProg({ stage: 'mcp', itemId: '__mcp__', itemLabel: '内置 MCP 服务', itemStatus: 'running', itemPercent: 50, message: `正在启用 ${enableMcps.length} 项内置 MCP…` });
        const mcpPatch = {};
        for (const name of enableMcps)
            mcpPatch[name] = { enabled: true };
        try {
            await applyConfigPatch({ builtinMcp: mcpPatch });
            results.mcpsEnabled = [...enableMcps];
        }
        catch (e) {
            results.failed.push({ id: '__mcp__', label: '内置 MCP 启用', error: String(e?.message ?? e) });
        }
        finishConfigStep('mcp-done', '__mcp__', '内置 MCP 服务', `✓ 已启用 ${results.mcpsEnabled.length} 项内置 MCP`);
    }

    // ── Phase 2.5: 精选免 Key 外置推荐 MCP 一键配置 ──
    if (!results.cancelled && enableExternalMcps.length && applyConfigPatch) {
        emitProg({ stage: 'ext-mcp', itemId: '__ext_mcp__', itemLabel: '外置推荐 MCP', itemStatus: 'running', itemPercent: 50, message: `正在配置 ${enableExternalMcps.length} 项精选外置 MCP…` });
        const extMap = new Map(RECOMMENDED_EXTERNAL_MCPS.map(m => [m.name, m]));
        const serversPatch = {};
        const addedNames = [];
        for (const name of enableExternalMcps) {
            const def = extMap.get(name);
            if (def) {
                serversPatch[def.name] = { ...def.cfg };
                addedNames.push(def.name);
            }
        }
        try {
            if (addedNames.length) {
                await applyConfigPatch({ mcpServers: serversPatch });
                results.externalMcpsAdded = addedNames;
            }
        }
        catch (e) {
            results.failed.push({ id: '__ext_mcp__', label: '外置 MCP 配置', error: String(e?.message ?? e) });
        }
        finishConfigStep('ext-mcp-done', '__ext_mcp__', '外置推荐 MCP', `✓ 已配置 ${results.externalMcpsAdded.length} 项外置 MCP`);
    }

    // ── Phase 3: 模块专属 Skills 一键启用 ──
    if (!results.cancelled && enableSkills.length && applyConfigPatch) {
        emitProg({ stage: 'skills', itemId: '__skills__', itemLabel: '模块专属 Skills', itemStatus: 'running', itemPercent: 50, message: `正在启用 ${enableSkills.length} 个专属 Skills…` });
        try {
            await applyConfigPatch({ enableSkills: [...enableSkills] });
            results.skillsEnabled = [...enableSkills];
        }
        catch (e) {
            results.failed.push({ id: '__skills__', label: 'Skills 启用', error: String(e?.message ?? e) });
        }
        finishConfigStep('skills-done', '__skills__', '模块专属 Skills', `✓ 已启用 ${results.skillsEnabled.length} 个模块专属 Skills`);
    }

    // ── Phase 4: 刷新缓存与最终全盘探测 ──
    clearToolPathCache();
    autoDetectAndSaveForensics();
    completedSteps = totalSteps;
    const doneParts = [
        results.installed.length ? `成功 ${results.installed.length} 项软件` : '',
        (results.mcpsEnabled.length + results.externalMcpsAdded.length) ? `配置 ${results.mcpsEnabled.length + results.externalMcpsAdded.length} 项 MCP` : '',
        results.skillsEnabled.length ? `启用 ${results.skillsEnabled.length} 个 Skills` : '',
        results.failed.length ? `${results.failed.length} 项失败` : '',
    ].filter(Boolean);
    emitProg({
        stage: results.cancelled ? 'cancelled' : 'finished',
        done: true,
        results,
        message: results.cancelled
            ? `已取消安装（已完成 ${results.installed.length} 项）`
            : `一键安装完成：${doneParts.join(' · ') || '已全部就绪'}`,
    });
    return results;
}
