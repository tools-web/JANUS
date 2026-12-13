// 电子取证工具链与本机生态自动探测模块（跨机器通用：支持显式配置 → 环境变量 → PATH → 本机标准安装目录自动识别）。
// 所有外部工具与生态组件均附官方下载链接，安装到任意电脑时均可自动扫描并给出缺失环境安装指引。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { PATHS, readJSON, writeJSON } from './config.js';

export const FORENSICS_TOOLS = [
    {
        id: 'ges',
        label: '火眼 CLI（ges）',
        category: 'case',
        tier: 'pro',
        env: 'SOLO_TOOL_GES',
        cmd: 'ges',
        downloadUrl: 'https://www.hllj.com',
        downloadLabel: '弘连官网',
        hint: '火眼 GoldenEyes 命令行，用于案件状态查询、只读挂载发现与检材读取',
        installHint: '安装弘连火眼 GoldenEyes V4 后自动识别（默认位于 Program Files\\Honglian\\GoldenEyesV4）',
    },
    {
        id: 'lovelycarve',
        label: 'LovelyCarve CLI',
        category: 'disk',
        tier: 'pro',
        env: 'SOLO_TOOL_LOVELYCARVE',
        cmd: 'lovelycarve-cli',
        downloadUrl: 'https://github.com/LovelyTeams/LovelyCarve/releases',
        downloadLabel: 'LovelyCarve Releases',
        hint: '指定 lovelycarve-cli.exe（非 GUI），用于将 E01/DD/VMDK/VHDX/RAW 镜像挂为只读盘符',
        installHint: '需配合 Dokan 驱动使用；无此工具时也可直接用 JANUS 内置 Disk 工具免挂载读取镜像',
    },
    {
        id: 'starmem',
        label: 'StarMem（内存引擎）',
        category: 'memory',
        tier: 'pro',
        env: 'SOLO_TOOL_STARMEM',
        cmd: 'starmem',
        downloadUrl: 'https://github.com/Tokeii0/StarMem/releases',
        downloadLabel: 'StarMem Releases',
        hint: '高速内存镜像分析引擎（pslist / netscan / malfind / hashdump）',
        installHint: '下载后配置 starmem.exe 路径，或使用下方的 LovelyMem V3 / Volatility 3',
    },
    {
        id: 'lovelymem',
        label: 'LovelyMem V3',
        category: 'memory',
        tier: 'pro',
        env: 'SOLO_TOOL_LOVELYMEM',
        cmd: 'lovelymem.v3',
        downloadUrl: 'https://github.com/Tokeii0/LovelyMem/releases',
        downloadLabel: 'GitHub Releases',
        hint: '内存镜像可视化与命令行取证引擎（lovelymem.v3.exe）',
        installHint: '解压到 lovelyhouse 或 Program Files 后点击「一键自动探测」即可识别',
    },
    {
        id: 'lovelyspark',
        label: 'LovelySpark CLI',
        category: 'traffic',
        tier: 'pro',
        env: 'SOLO_TOOL_LOVELYSPARK',
        cmd: 'lovelyspark',
        downloadUrl: 'https://github.com/Tokeii0',
        downloadLabel: 'GitHub 主页',
        hint: '流量 / 日志批量取证分析 CLI（analyze / module_list）',
        installHint: '解压到 lovelyhouse 或 Program Files 后自动识别，无此工具可用 TShark',
    },
    {
        id: 'tshark',
        label: 'TShark（Wireshark）',
        category: 'traffic',
        tier: 'core',
        env: 'SOLO_TOOL_TSHARK',
        cmd: 'tshark',
        downloadUrl: 'https://www.wireshark.org/download.html',
        downloadLabel: 'Wireshark 官网',
        hint: 'PCAP/PCAPNG 流量深度过滤、流重组与 HTTP/文件对象导出',
        installHint: '安装 Wireshark 后自带 tshark.exe（位于 Wireshark 安装目录）',
    },
    {
        id: 'sqlite3',
        label: 'SQLite3 CLI',
        category: 'db',
        tier: 'core',
        env: 'SOLO_TOOL_SQLITE3',
        cmd: 'sqlite3',
        downloadUrl: 'https://www.sqlite.org/download.html',
        downloadLabel: 'SQLite 官网',
        hint: '命令行只读查询（JANUS 同时内置 node:sqlite 原生只读引擎）',
        installHint: '下载 sqlite-tools 压缩包解压，或由弘连 WebMatrix / Python 环境自动识别',
    },
    {
        id: 'sevenzip',
        label: '7-Zip（7z）',
        category: 'files',
        tier: 'core',
        env: 'SOLO_TOOL_SEVENZIP',
        cmd: '7z',
        downloadUrl: 'https://www.7-zip.org/download.html',
        downloadLabel: '7-Zip 官网',
        hint: '加密压缩包（含 AES-256 Zip）、镜像与固件解压检验',
        installHint: '选择 7z.exe 或 7zz.exe 命令行程序，图形界面 7zFM.exe 不适用',
    },
    {
        id: 'python',
        label: 'Python 3',
        category: 'general',
        tier: 'core',
        env: 'SOLO_TOOL_PYTHON',
        cmd: process.platform === 'win32' ? 'python' : 'python3',
        downloadUrl: 'https://www.python.org/downloads/',
        downloadLabel: 'Python 官网',
        hint: '脚本解析、pefile / capstone / yara / pyewf / pyzipper 等取证库',
        installHint: '安装 Python 3.10+ 并勾选 “Add Python to PATH”',
    },
    {
        id: 'jadx',
        label: 'JADX（APK 反编译）',
        category: 'mobile',
        tier: 'core',
        env: 'SOLO_TOOL_JADX',
        cmd: 'jadx',
        downloadUrl: 'https://github.com/skylot/jadx/releases',
        downloadLabel: 'JADX Releases',
        hint: 'Android APK / DEX 反编译为可读 Java 源码',
        installHint: '下载 jadx 发行版或由弘连 APPAnalysis 自动识别',
    },
    {
        id: 'apktool',
        label: 'Apktool',
        category: 'mobile',
        tier: 'pro',
        env: 'SOLO_TOOL_APKTOOL',
        cmd: 'apktool',
        downloadUrl: 'https://apktool.org/docs/install',
        downloadLabel: 'Apktool 官网',
        hint: 'AndroidManifest / 资源文件 / smali 解包与分析',
        installHint: '下载 apktool.bat 与 apktool.jar 放入 PATH 或手动指定路径',
    },
    {
        id: 'adb',
        label: 'ADB（Android 调试桥）',
        category: 'mobile',
        tier: 'core',
        env: 'SOLO_TOOL_ADB',
        cmd: 'adb',
        downloadUrl: 'https://developer.android.com/tools/releases/platform-tools',
        downloadLabel: 'Android 官网',
        hint: 'Android 检材与设备调试（动态分析需授权）',
        installHint: '下载 Android SDK Platform-Tools 或由弘连 APPAnalysis 自动识别',
    },
    {
        id: 'ghidra',
        label: 'Ghidra（analyzeHeadless）',
        category: 'reverse',
        tier: 'pro',
        env: 'SOLO_TOOL_GHIDRA',
        cmd: 'analyzeHeadless',
        downloadUrl: 'https://github.com/NationalSecurityAgency/ghidra/releases',
        downloadLabel: 'Ghidra Releases',
        hint: '无头静态反编译与批量脚本分析（免费开源）',
        installHint: '解压 Ghidra（12.x 需 JDK 25+），指定 support\\analyzeHeadless.bat',
    },
    {
        id: 'ida',
        label: 'IDA Pro / Free',
        category: 'reverse',
        tier: 'pro',
        env: 'SOLO_TOOL_IDA',
        cmd: 'idat64',
        downloadUrl: 'https://hex-rays.com/ida-free',
        downloadLabel: 'Hex-Rays 官网',
        hint: 'PE/ELF/SO 二进制逆向与批处理反汇编',
        installHint: '安装 IDA 后自动定位 Program Files\\IDA* 中的 idat64.exe / ida64.exe',
    },
    {
        id: 'volatility',
        label: 'Volatility 3',
        category: 'memory',
        tier: 'pro',
        env: 'SOLO_TOOL_VOLATILITY',
        cmd: 'vol',
        downloadUrl: 'https://github.com/volatilityfoundation/volatility3/releases',
        downloadLabel: 'Volatility 3 GitHub',
        hint: '跨平台内存镜像取证框架（Windows / Linux / macOS）',
        installHint: '可通过 pip install volatility3 安装，或由 LovelyMem 内置 Tools\\volatility3\\vol.py 自动识别',
    },
    {
        id: 'hayabusa',
        label: 'Hayabusa（EVTX 日志时间线）',
        category: 'logs',
        tier: 'pro',
        env: 'SOLO_TOOL_HAYABUSA',
        cmd: 'hayabusa',
        downloadUrl: 'https://github.com/Yamato-Security/hayabusa/releases',
        downloadLabel: 'Hayabusa Releases',
        hint: 'Windows EVTX 事件日志极速时间线与 Sigma 攻击狩猎（RDP/服务/PowerShell/清日志）',
        installHint: '下载 Windows x64 压缩包解压至 ForensicsTools\\hayabusa 或 Program Files\\hayabusa',
    },
    {
        id: 'chainsaw',
        label: 'Chainsaw（EVTX / MFT / SRUM 狩猎）',
        category: 'logs',
        tier: 'pro',
        env: 'SOLO_TOOL_CHAINSAW',
        cmd: 'chainsaw',
        downloadUrl: 'https://github.com/WithSecureLabs/chainsaw/releases',
        downloadLabel: 'Chainsaw Releases',
        hint: 'Windows EVTX、$MFT、SRUM、Shimcache 与注册表高速检索与 Sigma 规则狩猎',
        installHint: '下载 Windows zip 解压至 ForensicsTools\\chainsaw 或 Program Files\\chainsaw',
    },
    {
        id: 'floss',
        label: 'Mandiant FLOSS（混淆字符串提取）',
        category: 'reverse',
        tier: 'pro',
        env: 'SOLO_TOOL_FLOSS',
        cmd: 'floss',
        downloadUrl: 'https://github.com/mandiant/flare-floss/releases',
        downloadLabel: 'FLOSS Releases',
        hint: '自动提取 PE / ELF / APK SO 中的静态字符串、栈字符串与混淆解密字符串',
        installHint: '下载 floss Windows zip 解压至 ForensicsTools\\floss',
    },
    {
        id: 'capa',
        label: 'Mandiant CAPA（恶意行为识别）',
        category: 'reverse',
        tier: 'pro',
        env: 'SOLO_TOOL_CAPA',
        cmd: 'capa',
        downloadUrl: 'https://github.com/mandiant/capa/releases',
        downloadLabel: 'CAPA Releases',
        hint: '自动识别 PE / ELF / .NET / Shellcode 的 MITRE ATT&CK 恶意能力与加密算法特征',
        installHint: '下载 capa Windows zip 解压至 ForensicsTools\\capa',
    },
    {
        id: 'yarax',
        label: 'YARA-X（规则与 Webshell 扫描）',
        category: 'reverse',
        tier: 'pro',
        env: 'SOLO_TOOL_YARAX',
        cmd: 'yr',
        downloadUrl: 'https://github.com/VirusTotal/yara-x/releases',
        downloadLabel: 'YARA-X Releases',
        hint: 'VirusTotal Rust 引擎，用于 Webshell、内存转储、磁盘检材与恶意样本规则扫描',
        installHint: '下载 yara-x Windows zip 解压至 ForensicsTools\\yara-x（主程序 yr.exe）',
    },
    {
        id: 'diec',
        label: 'DIE CLI（查壳与编译器识别）',
        category: 'reverse',
        tier: 'pro',
        env: 'SOLO_TOOL_DIEC',
        cmd: 'diec',
        downloadUrl: 'https://github.com/horsicq/DIE-engine/releases',
        downloadLabel: 'DIE Releases',
        hint: 'PE / ELF / APK / Mach-O 文件格式、加壳（UPX/VMProtect/梆梆等）、编译器与熵值秒查',
        installHint: '下载 DIE portable zip 解压后自动定位 diec.exe',
    },
    {
        id: 'exiftool',
        label: 'ExifTool（媒体与文档元数据）',
        category: 'files',
        tier: 'pro',
        env: 'SOLO_TOOL_EXIFTOOL',
        cmd: 'exiftool',
        downloadUrl: 'https://exiftool.org/',
        downloadLabel: 'ExifTool 官网',
        hint: '提取照片 GPS / 拍摄设备 / EXIF、PDF / Office 作者与时间线元数据及隐写注释',
        installHint: '下载 exiftool.exe 或由弘连火眼安装目录自动识别',
    },
    {
        id: 'hashcat',
        label: 'Hashcat（GPU 高速密码恢复）',
        category: 'crypto',
        tier: 'pro',
        env: 'SOLO_TOOL_HASHCAT',
        cmd: 'hashcat',
        downloadUrl: 'https://hashcat.net/hashcat/',
        downloadLabel: 'Hashcat 官网',
        hint: 'BitLocker / VeraCrypt / Zip / Office / NTLM / WPA 等加密检材字典与掩码恢复',
        installHint: '解压 hashcat 至 Program Files\\hashcat* 或 ForensicsTools\\hashcat*',
    },
    {
        id: 'john',
        label: 'John the Ripper（含 *2john 哈希提取）',
        category: 'crypto',
        domain: 'forensics',
        workspace: 'work',
        tier: 'pro',
        env: 'SOLO_TOOL_JOHN',
        cmd: 'john',
        downloadUrl: 'https://www.openwall.com/john/',
        downloadLabel: 'Openwall 官网',
        hint: '配套 bitlocker2john / zip2john / office2john / keepass2john 提取哈希并离线破解',
        installHint: '解压 JtR jumbo 至 Program Files\\JtR 或 ForensicsTools\\JtR（定位 run\\john.exe）',
    },
    {
        id: 'mftecmd',
        label: 'EZTools MFTECmd（$MFT / USN 解析）',
        category: 'disk',
        domain: 'forensics',
        workspace: 'work',
        tier: 'core',
        env: 'SOLO_TOOL_MFTECMD',
        cmd: 'MFTECmd',
        downloadUrl: 'https://ericzimmerman.github.io/#!index.md',
        downloadLabel: 'Eric Zimmerman EZTools',
        hint: 'Windows NTFS $MFT / $J USN 日志结构化解析为 CSV/JSON 的行业金标准',
        installHint: '下载 EZTools（net6/net9）解压至 ForensicsTools\\EZTools 或加入 PATH',
    },
    {
        id: 'pecmd',
        label: 'EZTools PECmd（Prefetch 执行痕迹）',
        category: 'logs',
        domain: 'forensics',
        workspace: 'work',
        tier: 'pro',
        env: 'SOLO_TOOL_PECMD',
        cmd: 'PECmd',
        downloadUrl: 'https://ericzimmerman.github.io/#!index.md',
        downloadLabel: 'Eric Zimmerman EZTools',
        hint: '解析 Windows Prefetch (.pf) 文件，精准还原程序执行次数、最后运行时间与加载文件',
        installHint: '下载 EZTools 解压至 ForensicsTools\\EZTools（定位 PECmd.exe）',
    },
    {
        id: 'evtxecmd',
        label: 'EZTools EvtxECmd（EVTX 结构化导出）',
        category: 'logs',
        domain: 'forensics',
        workspace: 'work',
        tier: 'pro',
        env: 'SOLO_TOOL_EVTXECMD',
        cmd: 'EvtxECmd',
        downloadUrl: 'https://ericzimmerman.github.io/#!index.md',
        downloadLabel: 'Eric Zimmerman EZTools',
        hint: '将 Windows EVTX 日志高精度展开为结构化 JSON/CSV，便于与 DuckDB / SQLite 联合检索',
        installHint: '下载 EZTools 解压至 ForensicsTools\\EZTools\\EvtxeCmd（定位 EvtxECmd.exe）',
    },
    {
        id: 'velociraptor',
        label: 'Velociraptor CLI（VQL 终端狩猎）',
        category: 'case',
        domain: 'forensics',
        workspace: 'work',
        tier: 'pro',
        env: 'SOLO_TOOL_VELOCIRAPTOR',
        cmd: 'velociraptor',
        downloadUrl: 'https://github.com/Velocidex/velociraptor/releases',
        downloadLabel: 'Velociraptor Releases',
        hint: '离线/在线终端取证采集与 VQL 工件狩猎引擎，支持与 Velociraptor MCP 联动',
        installHint: '下载 windows-amd64.exe 放至 ForensicsTools\\velociraptor 或加入 PATH',
    },
    {
        id: 'tsk',
        label: 'The Sleuth Kit（fls / 磁盘文件系统）',
        category: 'disk',
        domain: 'forensics',
        workspace: 'work',
        tier: 'core',
        env: 'SOLO_TOOL_TSK',
        cmd: 'fls',
        downloadUrl: 'https://github.com/sleuthkit/sleuthkit/releases',
        downloadLabel: 'Sleuth Kit Releases',
        hint: '开源磁盘镜像分区枚举（mmls）、文件时间线（fls）与已删除文件恢复（icat）基石',
        installHint: '下载 sleuthkit Windows zip 解压至 ForensicsTools\\sleuthkit（定位 bin\\fls.exe）',
    },
    {
        id: 'plaso',
        label: 'Plaso / log2timeline（超级时间线）',
        category: 'logs',
        domain: 'forensics',
        workspace: 'work',
        tier: 'pro',
        env: 'SOLO_TOOL_PLASO',
        cmd: 'log2timeline',
        downloadUrl: 'https://github.com/log2timeline/plaso/releases',
        downloadLabel: 'Plaso Releases',
        hint: '跨磁盘、注册表、浏览器与系统日志的统一超级时间线生成与 psort 过滤引擎',
        installHint: '安装 Plaso 或通过 WSL/Docker 运行 log2timeline.py / psort.py',
    },
    // ── Work · 攻防与安全审计（12 项） ──
    {
        id: 'nuclei',
        label: 'Nuclei（漏洞扫描）',
        category: 'security',
        domain: 'security',
        workspace: 'work',
        tier: 'core',
        env: 'SOLO_TOOL_NUCLEI',
        cmd: 'nuclei',
        downloadUrl: 'https://github.com/projectdiscovery/nuclei/releases',
        downloadLabel: 'Nuclei Releases',
        hint: '授权目标 YAML 模板漏洞验证与配置审计引擎（仅限授权范围 / CTF）',
        installHint: '下载 Windows amd64 压缩包解压至 SecTools\\nuclei 或加入 PATH',
    },
    {
        id: 'httpx',
        label: 'HTTPX（资产指纹）',
        category: 'security',
        domain: 'security',
        workspace: 'work',
        tier: 'core',
        env: 'SOLO_TOOL_HTTPX',
        cmd: 'httpx',
        downloadUrl: 'https://github.com/projectdiscovery/httpx/releases',
        downloadLabel: 'HTTPX Releases',
        hint: '高速 Web 存活探测、状态码、标题、技术栈指纹与响应头采集',
        installHint: '下载 Windows amd64 压缩包解压至 SecTools\\httpx 或加入 PATH',
    },
    {
        id: 'ffuf',
        label: 'FFUF（Web Fuzz）',
        category: 'security',
        domain: 'security',
        workspace: 'work',
        tier: 'core',
        env: 'SOLO_TOOL_FFUF',
        cmd: 'ffuf',
        downloadUrl: 'https://github.com/ffuf/ffuf/releases',
        downloadLabel: 'FFUF Releases',
        hint: '极速 Web 目录、接口、参数与虚拟主机枚举（Go 单文件）',
        installHint: '下载 Windows amd64 压缩包解压至 SecTools\\ffuf 或加入 PATH',
    },
    {
        id: 'katana',
        label: 'Katana（JS 爬虫）',
        category: 'security',
        domain: 'security',
        workspace: 'work',
        tier: 'pro',
        env: 'SOLO_TOOL_KATANA',
        cmd: 'katana',
        downloadUrl: 'https://github.com/projectdiscovery/katana/releases',
        downloadLabel: 'Katana Releases',
        hint: '现代 Web 爬虫，自动发现路由、表单与前端 JS 隐藏 API 端点',
        installHint: '下载 Windows amd64 压缩包解压至 SecTools\\katana 或加入 PATH',
    },
    {
        id: 'gitleaks',
        label: 'Gitleaks（密钥审计）',
        category: 'security',
        domain: 'security',
        workspace: 'work',
        tier: 'core',
        env: 'SOLO_TOOL_GITLEAKS',
        cmd: 'gitleaks',
        downloadUrl: 'https://github.com/gitleaks/gitleaks/releases',
        downloadLabel: 'Gitleaks Releases',
        hint: '扫描 Git 仓库、目录或服务器检材中硬编码的 API Key / 私钥 / 密码',
        installHint: '下载 Windows x64 压缩包解压至 SecTools\\gitleaks 或加入 PATH',
    },
    {
        id: 'upx',
        label: 'UPX（加壳脱壳）',
        category: 'security',
        domain: 'security',
        workspace: 'work',
        tier: 'pro',
        env: 'SOLO_TOOL_UPX',
        cmd: 'upx',
        downloadUrl: 'https://github.com/upx/upx/releases',
        downloadLabel: 'UPX Releases',
        hint: 'CTF 逆向与恶意样本快速脱壳（upx -d 副本文件）',
        installHint: '下载 win64 压缩包解压至 SecTools\\upx 或加入 PATH',
    },
    {
        id: 'nmap',
        label: 'Nmap（端口与服务指纹）',
        category: 'security',
        domain: 'security',
        workspace: 'work',
        tier: 'core',
        env: 'SOLO_TOOL_NMAP',
        cmd: 'nmap',
        downloadUrl: 'https://nmap.org/download.html',
        downloadLabel: 'Nmap 官网',
        hint: '授权网络发现、开放端口扫描、服务版本识别与 NSE 漏洞脚本基石（受 RoE 护栏约束）',
        installHint: '安装 Nmap Windows 官方安装包（默认位于 Program Files (x86)\\Nmap\\nmap.exe）',
    },
    {
        id: 'subfinder',
        label: 'Subfinder（子域名攻击面枚举）',
        category: 'security',
        domain: 'security',
        workspace: 'work',
        tier: 'core',
        env: 'SOLO_TOOL_SUBFINDER',
        cmd: 'subfinder',
        downloadUrl: 'https://github.com/projectdiscovery/subfinder/releases',
        downloadLabel: 'Subfinder Releases',
        hint: 'ProjectDiscovery 被动子域名与资产攻击面极速发现（配合 HTTPX / Nuclei 形成侦察流水线）',
        installHint: '下载 Windows amd64 zip 解压至 SecTools\\subfinder 或加入 PATH',
    },
    {
        id: 'sqlmap',
        label: 'SQLMap（授权 SQL 注入验证）',
        category: 'security',
        domain: 'security',
        workspace: 'work',
        tier: 'core',
        env: 'SOLO_TOOL_SQLMAP',
        cmd: 'sqlmap',
        downloadUrl: 'https://github.com/sqlmapproject/sqlmap/releases',
        downloadLabel: 'SQLMap GitHub',
        hint: '自动化 SQL 注入点探测、数据库指纹与 PoC 验证（仅限授权靶标 / CTF）',
        installHint: '通过 pip/uv 安装 sqlmap 或解压至 SecTools\\sqlmap（定位 sqlmap.py / sqlmap.exe）',
    },
    {
        id: 'trivy',
        label: 'Trivy（容器 / SBOM / CVE 审计）',
        category: 'security',
        domain: 'security',
        workspace: 'work',
        tier: 'core',
        env: 'SOLO_TOOL_TRIVY',
        cmd: 'trivy',
        downloadUrl: 'https://github.com/aquasecurity/trivy/releases',
        downloadLabel: 'Trivy Releases',
        hint: '一站式扫描容器镜像、源码依赖 CVE、Dockerfile / IaC 错配与敏感密钥',
        installHint: '下载 Windows 64bit zip 解压至 SecTools\\trivy 或加入 PATH',
    },
    {
        id: 'rizin',
        label: 'Rizin（开源二进制逆向与补丁）',
        category: 'security',
        domain: 'security',
        workspace: 'work',
        tier: 'pro',
        env: 'SOLO_TOOL_RIZIN',
        cmd: 'rizin',
        downloadUrl: 'https://github.com/rizinorg/rizin/releases',
        downloadLabel: 'Rizin Releases',
        hint: '现代命令行反汇编、控制流图、脚本化 ELF/PE 分析与二进制热补丁引擎',
        installHint: '下载 Windows zip 解压至 SecTools\\rizin（定位 bin\\rizin.exe）',
    },
    {
        id: 'interactsh',
        label: 'Interactsh（OOB 带外盲打验证）',
        category: 'security',
        domain: 'security',
        workspace: 'work',
        tier: 'pro',
        env: 'SOLO_TOOL_INTERACTSH',
        cmd: 'interactsh-client',
        downloadUrl: 'https://github.com/projectdiscovery/interactsh/releases',
        downloadLabel: 'Interactsh Releases',
        hint: 'ProjectDiscovery 带外 DNS/HTTP 回调客户端，用于实证 Blind SSRF / XXE / RCE',
        installHint: '下载 Windows amd64 zip 解压至 SecTools\\interactsh（interactsh-client.exe）',
    },
    // ── Chat · 日常效率工具箱（10 项） ──
    {
        id: 'pandoc',
        label: 'Pandoc（文档转换）',
        category: 'daily',
        domain: 'daily',
        workspace: 'chat',
        tier: 'core',
        env: 'SOLO_TOOL_PANDOC',
        cmd: 'pandoc',
        downloadUrl: 'https://github.com/jgm/pandoc/releases',
        downloadLabel: 'Pandoc Releases',
        hint: 'Markdown ⇄ Word (.docx) / HTML / EPUB / PPTX 高质量互转',
        installHint: '下载 Windows x86_64 压缩包解压至 DailyTools\\pandoc 或安装官方 MSI',
    },
    {
        id: 'marp',
        label: 'Marp（转 PPT / PDF）',
        category: 'daily',
        domain: 'daily',
        workspace: 'chat',
        tier: 'pro',
        env: 'SOLO_TOOL_MARP',
        cmd: 'marp',
        downloadUrl: 'https://github.com/marp-team/marp-cli/releases',
        downloadLabel: 'Marp Releases',
        hint: '用 Markdown 快速生成精美 PPTX / PDF / HTML 演示文稿',
        installHint: '下载 marp-cli win zip 解压至 DailyTools\\marp 或加入 PATH',
    },
    {
        id: 'ytdlp',
        label: 'yt-dlp（视频与字幕）',
        category: 'daily',
        domain: 'daily',
        workspace: 'chat',
        tier: 'core',
        env: 'SOLO_TOOL_YTDLP',
        cmd: 'yt-dlp',
        downloadUrl: 'https://github.com/yt-dlp/yt-dlp/releases',
        downloadLabel: 'yt-dlp Releases',
        hint: '下载全网音视频与提取字幕文件，配合 AI 快速总结长视频内容',
        installHint: '下载 yt-dlp.exe 放至 DailyTools\\yt-dlp 或加入 PATH',
    },
    {
        id: 'ffmpeg',
        label: 'FFmpeg（音视频转码）',
        category: 'daily',
        domain: 'daily',
        workspace: 'chat',
        tier: 'core',
        env: 'SOLO_TOOL_FFMPEG',
        cmd: 'ffmpeg',
        downloadUrl: 'https://github.com/GyanD/codexffmpeg/releases',
        downloadLabel: 'FFmpeg Builds',
        hint: '音视频格式转换、压缩体积、提取音频、截帧与转 GIF',
        installHint: '下载 essentials_build zip 解压至 DailyTools\\ffmpeg（定位 bin\\ffmpeg.exe）',
    },
    {
        id: 'duckdb',
        label: 'DuckDB（大表格 SQL）',
        category: 'daily',
        domain: 'daily',
        workspace: 'chat',
        tier: 'core',
        env: 'SOLO_TOOL_DUCKDB',
        cmd: 'duckdb',
        downloadUrl: 'https://github.com/duckdb/duckdb/releases',
        downloadLabel: 'DuckDB Releases',
        hint: '单文件 SQL 引擎，零配置秒查 CSV / JSON / Parquet 大表格与日常账单',
        installHint: '下载 duckdb-cli-windows-amd64 解压至 DailyTools\\duckdb',
    },
    {
        id: 'jq',
        label: 'jq（JSON 速处理）',
        category: 'daily',
        domain: 'daily',
        workspace: 'chat',
        tier: 'pro',
        env: 'SOLO_TOOL_JQ',
        cmd: 'jq',
        downloadUrl: 'https://github.com/jqlang/jq/releases',
        downloadLabel: 'jq Releases',
        hint: '轻量命令行 JSON 过滤、聚合与转换工具',
        installHint: '下载 jq-windows-amd64.exe 放至 DailyTools\\jq\\jq.exe',
    },
    {
        id: 'markitdown',
        label: 'MarkItDown（全格式文档转 MD）',
        category: 'daily',
        domain: 'daily',
        workspace: 'chat',
        tier: 'core',
        env: 'SOLO_TOOL_MARKITDOWN',
        cmd: 'markitdown',
        downloadUrl: 'https://github.com/microsoft/markitdown',
        downloadLabel: 'Microsoft MarkItDown',
        hint: '微软开源工具，将 PDF / Word / Excel / PPT / 音频与压缩包一键转为干净 Markdown 供 AI 研读',
        installHint: '使用 pip install "markitdown[all]" 或 uv tool install markitdown 安装',
    },
    {
        id: 'typst',
        label: 'Typst（现代极速 PDF 排版）',
        category: 'daily',
        domain: 'daily',
        workspace: 'chat',
        tier: 'core',
        env: 'SOLO_TOOL_TYPST',
        cmd: 'typst',
        downloadUrl: 'https://github.com/typst/typst/releases',
        downloadLabel: 'Typst Releases',
        hint: 'Rust 新一代排版引擎，毫秒级将报告、论文与简历编译为出版级精美 PDF',
        installHint: '下载 typst-x86_64-pc-windows-msvc zip 解压至 DailyTools\\typst 或加入 PATH',
    },
    {
        id: 'whisper',
        label: 'Whisper（本地离线语音转文字）',
        category: 'daily',
        domain: 'daily',
        workspace: 'chat',
        tier: 'pro',
        env: 'SOLO_TOOL_WHISPER',
        cmd: 'whisper',
        downloadUrl: 'https://github.com/ggml-org/whisper.cpp/releases',
        downloadLabel: 'whisper.cpp Releases',
        hint: '100% 离线语音识别，把会议录音、访谈与课程视频转为可检索文字稿，隐私零外泄',
        installHint: '下载 whisper.cpp (whisper-cli.exe) 解压至 DailyTools\\whisper 或 pip install faster-whisper',
    },
    {
        id: 'tesseract',
        label: 'Tesseract OCR（多语言离线识字）',
        category: 'daily',
        domain: 'daily',
        workspace: 'chat',
        tier: 'pro',
        env: 'SOLO_TOOL_TESSERACT',
        cmd: 'tesseract',
        downloadUrl: 'https://github.com/UB-Mannheim/tesseract/wiki',
        downloadLabel: 'Tesseract Windows',
        hint: '离线高精度识别扫描件 PDF、票据截图与多语言图片中的文字内容',
        installHint: '安装 Tesseract Windows 安装包（默认位于 Program Files\\Tesseract-OCR\\tesseract.exe）',
    },
    // ── Work · 编程开发（14 项） ──
    {
        id: 'git',
        label: 'Git（版本控制）',
        category: 'coding',
        domain: 'coding',
        workspace: 'work',
        tier: 'core',
        env: 'SOLO_TOOL_GIT',
        cmd: 'git',
        downloadUrl: 'https://git-scm.com/downloads',
        downloadLabel: 'Git 官网',
        hint: '代码仓库版本管理、diff 审查、独立 Worktree 与历史 bisect 排错',
        installHint: '安装 Git for Windows（自动附带 Git Bash 与 git.exe）',
    },
    {
        id: 'node',
        label: 'Node.js（JS / TS 运行时）',
        category: 'coding',
        domain: 'coding',
        workspace: 'work',
        tier: 'core',
        env: 'SOLO_TOOL_NODE',
        cmd: 'node',
        downloadUrl: 'https://nodejs.org/',
        downloadLabel: 'Node.js 官网',
        hint: '前端、后端与桌面端构建、单测（node --test）及 MCP 脚本运行时',
        installHint: '安装 Node.js LTS 官方安装包并加入 PATH',
    },
    {
        id: 'rg',
        label: 'Ripgrep（极速代码检索）',
        category: 'coding',
        domain: 'coding',
        workspace: 'work',
        tier: 'core',
        env: 'SOLO_TOOL_RG',
        cmd: 'rg',
        downloadUrl: 'https://github.com/BurntSushi/ripgrep/releases',
        downloadLabel: 'Ripgrep Releases',
        hint: 'Rust 极速正则全文检索（自动跳过 .gitignore），大幅节省本地/联网模型定位耗时',
        installHint: '下载 x86_64-pc-windows-msvc zip 解压至 DevTools\\ripgrep 或加入 PATH',
    },
    {
        id: 'fd',
        label: 'fd（极速文件查找）',
        category: 'coding',
        domain: 'coding',
        workspace: 'work',
        tier: 'core',
        env: 'SOLO_TOOL_FD',
        cmd: 'fd',
        downloadUrl: 'https://github.com/sharkdp/fd/releases',
        downloadLabel: 'fd Releases',
        hint: '现代化 Rust 文件树定位工具，比 find/dir 快数倍且默认忽略构建产物',
        installHint: '下载 x86_64-pc-windows-msvc zip 解压至 DevTools\\fd 或加入 PATH',
    },
    {
        id: 'astgrep',
        label: 'ast-grep（语法树重构）',
        category: 'coding',
        domain: 'coding',
        workspace: 'work',
        tier: 'pro',
        env: 'SOLO_TOOL_ASTGREP',
        cmd: 'ast-grep',
        downloadUrl: 'https://github.com/ast-grep/ast-grep/releases',
        downloadLabel: 'ast-grep Releases',
        hint: '按 AST 结构精准检索调用点、做安全批量重构与危险函数代码审计',
        installHint: '下载 app-x86_64-pc-windows-msvc zip 解压至 DevTools\\ast-grep',
    },
    {
        id: 'gh',
        label: 'GitHub CLI（PR / Issue）',
        category: 'coding',
        domain: 'coding',
        workspace: 'work',
        tier: 'pro',
        env: 'SOLO_TOOL_GH',
        cmd: 'gh',
        downloadUrl: 'https://github.com/cli/cli/releases',
        downloadLabel: 'GitHub CLI Releases',
        hint: '直接查看/创建 PR、拉取 CI 日志、审阅 Issue 与管理仓库发布',
        installHint: '下载 windows_amd64 zip 解压至 DevTools\\gh 或安装官方 MSI',
    },
    {
        id: 'ruff',
        label: 'Ruff（Python 极速检查）',
        category: 'coding',
        domain: 'coding',
        workspace: 'work',
        tier: 'pro',
        env: 'SOLO_TOOL_RUFF',
        cmd: 'ruff',
        downloadUrl: 'https://github.com/astral-sh/ruff/releases',
        downloadLabel: 'Ruff Releases',
        hint: 'Rust 编写的 Python Linter & Formatter，毫秒级查出未定义变量、死代码与安全隐患',
        installHint: '下载 x86_64-pc-windows-msvc zip 解压至 DevTools\\ruff 或加入 PATH',
    },
    {
        id: 'uv',
        label: 'uv（Python 环境与包管理）',
        category: 'coding',
        domain: 'coding',
        workspace: 'work',
        tier: 'pro',
        env: 'SOLO_TOOL_UV',
        cmd: 'uv',
        downloadUrl: 'https://github.com/astral-sh/uv/releases',
        downloadLabel: 'uv Releases',
        hint: '超高速 Python 虚拟环境、依赖同步与独立工具执行（uv run / uvx）',
        installHint: '安装 Astral uv 或解压至 DevTools\\uv 并加入 PATH',
    },
    {
        id: 'docker',
        label: 'Docker（容器与复现环境）',
        category: 'coding',
        domain: 'coding',
        workspace: 'work',
        tier: 'pro',
        env: 'SOLO_TOOL_DOCKER',
        cmd: 'docker',
        downloadUrl: 'https://www.docker.com/products/docker-desktop/',
        downloadLabel: 'Docker 官网',
        hint: '本地构建/运行容器服务、隔离靶场复现与 CI 环境一致性检查',
        installHint: '安装 Docker Desktop for Windows 并确保 docker.exe 在 PATH 中',
    },
    {
        id: 'biome',
        label: 'Biome（Rust 极速 Lint / 格式化）',
        category: 'coding',
        domain: 'coding',
        workspace: 'work',
        tier: 'core',
        env: 'SOLO_TOOL_BIOME',
        cmd: 'biome',
        downloadUrl: 'https://github.com/biomejs/biome/releases',
        downloadLabel: 'Biome Releases',
        hint: '毫秒级 JS / TS / JSON / CSS 格式化与静态检查，适配 AI 写后自动修复闭环',
        installHint: '下载 biome-win32-x64.exe 放至 DevTools\\biome\\biome.exe 或 npm i -g @biomejs/biome',
    },
    {
        id: 'oxlint',
        label: 'Oxlint（Oxc Rust 极速代码检查）',
        category: 'coding',
        domain: 'coding',
        workspace: 'work',
        tier: 'pro',
        env: 'SOLO_TOOL_OXLINT',
        cmd: 'oxlint',
        downloadUrl: 'https://oxc.rs/docs/guide/usage/linter',
        downloadLabel: 'Oxc / Oxlint 官网',
        hint: '比传统 ESLint 快 50 倍的零配置 Rust JS/TS Linter，瞬间拦截 AI 引入的隐蔽缺陷',
        installHint: '使用 npm i -g oxlint 或放入 DevTools\\oxlint\\oxlint.exe',
    },
    {
        id: 'semgrep',
        label: 'Semgrep（语义级安全与反模式审计）',
        category: 'coding',
        domain: 'coding',
        workspace: 'work',
        tier: 'core',
        env: 'SOLO_TOOL_SEMGREP',
        cmd: 'semgrep',
        downloadUrl: 'https://semgrep.dev/docs/getting-started/',
        downloadLabel: 'Semgrep 官网',
        hint: '跨语言语义规则引擎，作为编程交付与代码安全审计的确定性静态门禁',
        installHint: '使用 uv tool install semgrep 或 pip install semgrep（或通过 WSL 运行）',
    },
    {
        id: 'repomix',
        label: 'Repomix（仓库 AI 结构摘要打包）',
        category: 'coding',
        domain: 'coding',
        workspace: 'work',
        tier: 'pro',
        env: 'SOLO_TOOL_REPOMIX',
        cmd: 'repomix',
        downloadUrl: 'https://github.com/yamadashy/repomix',
        downloadLabel: 'Repomix GitHub',
        hint: '将目标目录智能打包为高密度 AI 上下文视图，配合 RepoMap 做跨模块架构评审',
        installHint: '使用 npm i -g repomix 或 npx repomix 即装即用',
    },
    {
        id: 'cargo',
        label: 'Cargo / Rust（系统级与侧车编译）',
        category: 'coding',
        domain: 'coding',
        workspace: 'work',
        tier: 'pro',
        env: 'SOLO_TOOL_CARGO',
        cmd: 'cargo',
        downloadUrl: 'https://rustup.rs/',
        downloadLabel: 'Rustup 官网',
        hint: 'Rust 构建、单测（cargo test）与 Clippy 检查，支持定制编译 solo-accel 原生侧车',
        installHint: '安装 rustup 后默认位于 %USERPROFILE%\\.cargo\\bin\\cargo.exe',
    },
    // ── 应急响应（IR / SOC 蓝队实时分诊、持久化排查、Sigma/YARA 狩猎与流量检测） ──
    {
        id: 'osquery',
        label: 'osquery（主机 SQL 实时态势排查）',
        category: 'ir',
        domain: 'ir',
        workspace: 'work',
        tier: 'core',
        env: 'SOLO_TOOL_OSQUERY',
        cmd: 'osqueryi',
        downloadUrl: 'https://osquery.io/downloads',
        downloadLabel: 'osquery 官网',
        hint: '用标准 SQL 秒查运行进程、开放端口、自启动项、计划任务、证书与登录会话（只读零侵入）',
        installHint: '支持一键自动下载官方便携压缩包至 IRTools\\osquery，或从官网 MSI 安装至 Program Files\\osquery',
    },
    {
        id: 'sysinternals',
        label: 'Sysinternals Autoruns（持久化全景排查）',
        category: 'ir',
        domain: 'ir',
        workspace: 'work',
        tier: 'core',
        env: 'SOLO_TOOL_SYSINTERNALS',
        cmd: 'autorunsc',
        downloadUrl: 'https://learn.microsoft.com/sysinternals/downloads/autoruns',
        downloadLabel: '微软 Sysinternals',
        hint: '微软官方最全 Windows 持久化自启动审计 CLI（autorunsc -a * -c -h -s 校验数字签名与哈希）',
        installHint: '支持一键自动下载官方 Autoruns.zip 至 IRTools\\sysinternals',
    },
    {
        id: 'sigma',
        label: 'Sigma CLI（跨 SIEM 检测规则工程）',
        category: 'ir',
        domain: 'ir',
        workspace: 'work',
        tier: 'core',
        env: 'SOLO_TOOL_SIGMA',
        cmd: 'sigma',
        downloadUrl: 'https://github.com/SigmaHQ/sigma-cli',
        downloadLabel: 'SigmaHQ GitHub',
        hint: '校验 Sigma YAML 检测规则并一键转换为 Splunk / Elasticsearch / KQL / PowerShell 查询',
        installHint: '支持通过 uv tool install sigma-cli 一键安装至隔离环境',
    },
    {
        id: 'zircolite',
        label: 'Zircolite（EVTX / Sysmon Sigma 离线引擎）',
        category: 'ir',
        domain: 'ir',
        workspace: 'work',
        tier: 'core',
        env: 'SOLO_TOOL_ZIRCOLITE',
        cmd: 'zircolite',
        downloadUrl: 'https://github.com/wagga40/Zircolite/releases',
        downloadLabel: 'Zircolite Releases',
        hint: '高速独立 Sigma 规则扫描器，无需搭建 SIEM 即可直接对导出的 EVTX / JSON / Auditd 日志精准告警',
        installHint: '下载 Windows 发行包解压至 IRTools\\zircolite 或使用向导一键安装',
    },
    {
        id: 'loki',
        label: 'Loki（IOC & YARA 现场恶意快筛）',
        category: 'ir',
        domain: 'ir',
        workspace: 'work',
        tier: 'core',
        env: 'SOLO_TOOL_LOKI',
        cmd: 'loki',
        downloadUrl: 'https://github.com/Neo23x0/Loki/releases',
        downloadLabel: 'Loki Releases',
        hint: 'Neo23x0 开源应急快筛扫描器：聚合文件名/哈希/YARA/C2 特征快速定位失陷主机后门与 Webshell',
        installHint: '下载 Windows 发行包解压至 IRTools\\loki 或使用向导一键安装',
    },
    {
        id: 'suricata',
        label: 'Suricata（高速 IDS 规则与 PCAP 告警）',
        category: 'ir',
        domain: 'ir',
        workspace: 'work',
        tier: 'pro',
        env: 'SOLO_TOOL_SURICATA',
        cmd: 'suricata',
        downloadUrl: 'https://suricata.io/download/',
        downloadLabel: 'Suricata 官网',
        hint: 'OISF 开源网络入侵检测引擎，支持对离线 PCAP 批量回放 ET/自定义签名规则并输出 eve.json 告警',
        installHint: '支持一键自动下载官方 Windows 便携压缩包至 IRTools\\suricata，或从官网 MSI 安装',
    },
    {
        id: 'zeek',
        label: 'Zeek（深度网络协议元数据审计）',
        category: 'ir',
        domain: 'ir',
        workspace: 'work',
        tier: 'pro',
        env: 'SOLO_TOOL_ZEEK',
        cmd: 'zeek',
        downloadUrl: 'https://zeek.org/get-zeek/',
        downloadLabel: 'Zeek 官网',
        hint: '把原始 PCAP 拆解为 conn / dns / http / ssl / files 结构化审计日志，适合长周期 C2 信标与横向排查',
        installHint: '推荐通过 WSL / Linux 或官方发行包安装（Windows 亦可通过 WSL 调用）',
    },
    {
        id: 'kape',
        label: 'KAPE（应急三分钟极速采集框架）',
        category: 'ir',
        domain: 'ir',
        workspace: 'work',
        tier: 'pro',
        env: 'SOLO_TOOL_KAPE',
        cmd: 'kape',
        downloadUrl: 'https://www.kroll.com/en/services/cyber-risk/incident-response-litigation-support/kroll-artifact-parser-extractor-kape',
        downloadLabel: 'Kroll KAPE 官网',
        hint: 'Kroll 业界标准 Windows 现场高危痕迹极速采集与 EZTools 模块化编排工具',
        installHint: '需从 Kroll 官网申请下载后解压至 IRTools\\kape 或手动指定 kape.exe',
    },
    // ── v0.97.0 五方向权威工具链补全（AST Diff / Benchmark / SBOM AppSec / EZTools 全家桶 / 内存注入狩猎 / YAML CLI） ──
    {
        id: 'difftastic',
        label: 'Difftastic（Rust AST 语法树结构对比）',
        category: 'coding',
        domain: 'coding',
        workspace: 'work',
        tier: 'core',
        env: 'SOLO_TOOL_DIFFT',
        cmd: 'difft',
        downloadUrl: 'https://github.com/Wilfred/difftastic/releases',
        downloadLabel: 'Difftastic Releases',
        hint: '基于 Tree-sitter 的 50+ 语言语法树语义 Diff，过滤缩进/格式噪声精准识别真实逻辑改动',
        installHint: '支持一键自动下载官方 Windows x64 便携包至 DevTools\\difftastic',
    },
    {
        id: 'hyperfine',
        label: 'Hyperfine（Rust 统计学基准测速 CLI）',
        category: 'coding',
        domain: 'coding',
        workspace: 'work',
        tier: 'pro',
        env: 'SOLO_TOOL_HYPERFINE',
        cmd: 'hyperfine',
        downloadUrl: 'https://github.com/sharkdp/hyperfine/releases',
        downloadLabel: 'Hyperfine Releases',
        hint: '多轮预热、异常值剔除与均值/方差对比测速工具，用可量化数据验收性能优化效果',
        installHint: '支持一键自动下载官方 Windows x64 便携包至 DevTools\\hyperfine',
    },
    {
        id: 'syft',
        label: 'Syft（Anchore CycloneDX / SPDX SBOM 生成）',
        category: 'security',
        domain: 'security',
        workspace: 'work',
        tier: 'core',
        env: 'SOLO_TOOL_SYFT',
        cmd: 'syft',
        downloadUrl: 'https://github.com/anchore/syft/releases',
        downloadLabel: 'Syft Releases',
        hint: '2026 软件供应链安全标配：为代码仓库、依赖锁文件与容器镜像生成标准 CycloneDX / SPDX SBOM 清单',
        installHint: '支持一键自动下载官方 Windows amd64 便携包至 SecTools\\syft',
    },
    {
        id: 'grype',
        label: 'Grype（Anchore SBOM / 镜像漏洞扫描）',
        category: 'security',
        domain: 'security',
        workspace: 'work',
        tier: 'core',
        env: 'SOLO_TOOL_GRYPE',
        cmd: 'grype',
        downloadUrl: 'https://github.com/anchore/grype/releases',
        downloadLabel: 'Grype Releases',
        hint: '与 Syft 无缝联动的高精度 SCA 漏洞扫描器（syft . -o json | grype），低误报排查组件 CVE',
        installHint: '支持一键自动下载官方 Windows amd64 便携包至 SecTools\\grype',
    },
    {
        id: 'osvscanner',
        label: 'OSV-Scanner（Google 开源供应链精准漏洞审计）',
        category: 'security',
        domain: 'security',
        workspace: 'work',
        tier: 'core',
        env: 'SOLO_TOOL_OSVSCANNER',
        cmd: 'osv-scanner',
        downloadUrl: 'https://github.com/google/osv-scanner/releases',
        downloadLabel: 'OSV-Scanner Releases',
        hint: 'Google 官方基于 OSV.dev 数据库的依赖/SBOM 精准漏洞匹配引擎，精确到提交与调用链',
        installHint: '支持一键自动下载官方 Windows amd64 单文件至 SecTools\\osv-scanner',
    },
    {
        id: 'recmd',
        label: 'RECmd（EZTools Windows 注册表批解析）',
        category: 'logs',
        domain: 'forensics',
        workspace: 'work',
        tier: 'core',
        env: 'SOLO_TOOL_RECMD',
        cmd: 'RECmd',
        downloadUrl: 'https://ericzimmerman.github.io/#!index.md',
        downloadLabel: 'EZTools 官网',
        hint: 'Eric Zimmerman 命令行注册表 Hive（SYSTEM/SOFTWARE/SAM/NTUSER.DAT）批处理提取与持久化审计',
        installHint: '支持一键自动下载官方 RECmd.zip 至 ForensicsTools\\EZTools\\RECmd',
    },
    {
        id: 'lecmd',
        label: 'LECmd（EZTools LNK 快捷方式时间线解析）',
        category: 'logs',
        domain: 'forensics',
        workspace: 'work',
        tier: 'core',
        env: 'SOLO_TOOL_LECMD',
        cmd: 'LECmd',
        downloadUrl: 'https://ericzimmerman.github.io/#!index.md',
        downloadLabel: 'EZTools 官网',
        hint: 'Eric Zimmerman Windows LNK 快捷方式批量解析，还原用户访问痕迹、卷序列号与时间篡改证据',
        installHint: '支持一键自动下载官方 LECmd.zip 至 ForensicsTools\\EZTools\\LECmd',
    },
    {
        id: 'hollowshunter',
        label: 'HollowsHunter（实时内存注入与无文件载荷狩猎）',
        category: 'ir',
        domain: 'ir',
        workspace: 'work',
        tier: 'core',
        env: 'SOLO_TOOL_HOLLOWSHUNTER',
        cmd: 'hollows_hunter64',
        downloadUrl: 'https://github.com/hasherezade/hollows_hunter/releases',
        downloadLabel: 'HollowsHunter Releases',
        hint: '业界标杆 Windows 实时内存狩猎 CLI：秒检进程镂空、反射 DLL 注入、钩子篡改与未映射 Shellcode（T1055）',
        installHint: '支持一键自动下载官方 hollows_hunter64.exe 至 IRTools\\hollows-hunter',
    },
    {
        id: 'yq',
        label: 'yq（YAML / TOML / XML / Obsidian 元数据处理器）',
        category: 'daily',
        domain: 'daily',
        workspace: 'chat',
        tier: 'core',
        env: 'SOLO_TOOL_YQ',
        cmd: 'yq',
        downloadUrl: 'https://github.com/mikefarah/yq/releases',
        downloadLabel: 'yq Releases',
        hint: '便携单文件 YAML / JSON / XML / TOML / CSV 命令行查询转换神器，批处理 Obsidian Frontmatter 与配置文件',
        installHint: '支持一键自动下载官方 yq_windows_amd64.exe 至 DailyTools\\yq',
    },
    // ── v0.99.40 五方向现代 Rust / Go / EZTools 便携 CLI 扩容（83 → 90 项） ──
    {
        id: 'scc',
        label: 'scc（Go 极速代码规模与 COCOMO 复杂度审计）',
        category: 'coding',
        domain: 'coding',
        workspace: 'work',
        tier: 'core',
        env: 'SOLO_TOOL_SCC',
        cmd: 'scc',
        downloadUrl: 'https://github.com/boyter/scc/releases',
        downloadLabel: 'scc Releases',
        hint: '毫秒级统计 200+ 语言代码行数、注释比与圈复杂度热点，辅助 RepoMap 与 CRS 代码审计定界',
        installHint: '支持一键自动下载官方 scc_Windows_x86_64.zip 至 DevTools\\scc',
    },
    {
        id: 'just',
        label: 'just（Rust 现代跨平台项目任务运行器）',
        category: 'coding',
        domain: 'coding',
        workspace: 'work',
        tier: 'pro',
        env: 'SOLO_TOOL_JUST',
        cmd: 'just',
        downloadUrl: 'https://github.com/casey/just/releases',
        downloadLabel: 'just Releases',
        hint: '现代 Agentic 仓库标准命令编排工具（justfile），零依赖统一构建、检查与验证入口',
        installHint: '支持一键自动下载官方 just Windows MSVC 便携包至 DevTools\\just',
    },
    {
        id: 'feroxbuster',
        label: 'Feroxbuster（Rust 高并发递归目录与 API 发现）',
        category: 'security',
        domain: 'security',
        workspace: 'work',
        tier: 'core',
        env: 'SOLO_TOOL_FEROXBUSTER',
        cmd: 'feroxbuster',
        downloadUrl: 'https://github.com/epi052/feroxbuster/releases',
        downloadLabel: 'Feroxbuster Releases',
        hint: 'Rust 高速递归内容与隐藏 API 路由探测工具，支持自动过滤软 404 通配响应与限速控制',
        installHint: '支持一键自动下载官方 x86_64-windows-feroxbuster.exe.zip 至 SecTools\\feroxbuster',
    },
    {
        id: 'amcacheparser',
        label: 'AmcacheParser（EZTools 程序执行与 SHA-1 溯源）',
        category: 'logs',
        domain: 'forensics',
        workspace: 'work',
        tier: 'core',
        env: 'SOLO_TOOL_AMCACHEPARSER',
        cmd: 'AmcacheParser',
        downloadUrl: 'https://ericzimmerman.github.io/#!index.md',
        downloadLabel: 'EZTools 官网',
        hint: 'Eric Zimmerman 解析 Windows Amcache.hve，提取已删除恶意程序历史路径、编译时间与 SHA-1 铁证',
        installHint: '支持一键自动下载官方 AmcacheParser.zip 至 ForensicsTools\\EZTools\\AmcacheParser',
    },
    {
        id: 'appcompatcache',
        label: 'AppCompatCacheParser（EZTools Shimcache 执行痕迹）',
        category: 'logs',
        domain: 'forensics',
        workspace: 'work',
        tier: 'core',
        env: 'SOLO_TOOL_APPCOMPATCACHE',
        cmd: 'AppCompatCacheParser',
        downloadUrl: 'https://ericzimmerman.github.io/#!index.md',
        downloadLabel: 'EZTools 官网',
        hint: 'Eric Zimmerman 解析 SYSTEM 注册表 Shimcache（关闭 Prefetch 的 Windows Server 入侵溯源必备）',
        installHint: '支持一键自动下载官方 AppCompatCacheParser.zip 至 ForensicsTools\\EZTools\\AppCompatCacheParser',
    },
    {
        id: 'pesieve',
        label: 'PE-sieve（靶向进程内存马/反射注入提取器）',
        category: 'ir',
        domain: 'ir',
        workspace: 'work',
        tier: 'core',
        env: 'SOLO_TOOL_PESIEVE',
        cmd: 'pe-sieve',
        downloadUrl: 'https://github.com/hasherezade/pe-sieve/releases',
        downloadLabel: 'PE-sieve Releases',
        hint: '与 HollowsHunter 协同的精准单进程（-pid）内存补丁/IAT Hook/镂空载荷转储与 JSON 报告引擎',
        installHint: '支持一键自动下载官方 pe-sieve64.zip 至 IRTools\\pe-sieve',
    },
    {
        id: 'xan',
        label: 'xan（Rust 百万行 CSV / 表格流式统计与关联）',
        category: 'daily',
        domain: 'daily',
        workspace: 'chat',
        tier: 'core',
        env: 'SOLO_TOOL_XAN',
        cmd: 'xan',
        downloadUrl: 'https://github.com/medialab/xan/releases',
        downloadLabel: 'xan Releases',
        hint: '新一代 Rust 极速 CSV/TSV 命令行瑞士军刀（xsv 继任者），秒级完成百万行表格过滤、聚合、Join 与频次分布',
        installHint: '支持一键自动下载官方 xan-x86_64-pc-windows-msvc.zip 至 DailyTools\\xan',
    },
    // ── v0.99.41 五方向便携 CLI 再扩容（90 → 95 项） ──
    {
        id: 'typos',
        label: 'typos（Rust 源码标识符与文档拼写静态守卫）',
        category: 'coding',
        domain: 'coding',
        workspace: 'work',
        tier: 'core',
        env: 'SOLO_TOOL_TYPOS',
        cmd: 'typos',
        downloadUrl: 'https://github.com/crate-ci/typos/releases',
        downloadLabel: 'typos Releases',
        hint: 'Rust 低误报源码拼写检查器，毫秒级捕获 AI 生成代码中的变量名/配置键/API 拼写手误',
        installHint: '支持一键自动下载官方 typos Windows MSVC 便携包至 DevTools\\typos',
    },
    {
        id: 'dalfox',
        label: 'Dalfox（Go 参数语义分析与 XSS 验证引擎）',
        category: 'security',
        domain: 'security',
        workspace: 'work',
        tier: 'pro',
        env: 'SOLO_TOOL_DALFOX',
        cmd: 'dalfox',
        downloadUrl: 'https://github.com/hahwul/dalfox/releases',
        downloadLabel: 'Dalfox Releases',
        hint: '高速 DOM/反射参数上下文分析与授权 XSS / 原型链污染验证 CLI，支持管道化联动 Katana / HTTPX',
        installHint: '支持一键自动下载官方 dalfox Windows x64 便携包至 SecTools\\dalfox',
    },
    {
        id: 'bstrings',
        label: 'bstrings（EZTools 正则取证字符串猎手）',
        category: 'files',
        domain: 'forensics',
        workspace: 'work',
        tier: 'core',
        env: 'SOLO_TOOL_BSTRINGS',
        cmd: 'bstrings',
        downloadUrl: 'https://ericzimmerman.github.io/#!index.md',
        downloadLabel: 'EZTools 官网',
        hint: 'Eric Zimmerman 出品：内置 30+ 取证正则（钱包/IP/URL/邮箱/注册表路径/Base64）双编码秒扫内存与镜像碎片',
        installHint: '支持一键自动下载官方 bstrings.zip 至 ForensicsTools\\EZTools\\bstrings',
    },
    {
        id: 'sigcheck',
        label: 'Sysinternals Sigcheck（数字签名与证书链核验）',
        category: 'ir',
        domain: 'ir',
        workspace: 'work',
        tier: 'core',
        env: 'SOLO_TOOL_SIGCHECK',
        cmd: 'sigcheck64',
        downloadUrl: 'https://learn.microsoft.com/sysinternals/downloads/sigcheck',
        downloadLabel: '微软 Sysinternals',
        hint: '微软官方恶意伪装排查利器：批量核验 System32 / 启动项二进制的数字签名有效性、熵值与编译时间戳',
        installHint: '支持一键自动下载官方 Sigcheck.zip 至 IRTools\\sigcheck',
    },
    {
        id: 'glow',
        label: 'Glow（Charmbracelet 终端 Markdown 排版阅读器）',
        category: 'daily',
        domain: 'daily',
        workspace: 'chat',
        tier: 'pro',
        env: 'SOLO_TOOL_GLOW',
        cmd: 'glow',
        downloadUrl: 'https://github.com/charmbracelet/glow/releases',
        downloadLabel: 'Glow Releases',
        hint: '优雅的 Go 单文件终端 Markdown 渲染与本地知识库文档预览 CLI',
        installHint: '支持一键自动下载官方 glow_Windows_x86_64.zip 至 DailyTools\\glow',
    },
    // ── v0.99.42 百款权威 CLI 里程碑扩容（95 → 100 项，五大支柱全便携免管理员） ──
    {
        id: 'delta',
        label: 'Delta（Rust 语法级高亮 Git Diff 与补丁审查器）',
        category: 'coding',
        domain: 'coding',
        workspace: 'work',
        tier: 'core',
        env: 'SOLO_TOOL_DELTA',
        cmd: 'delta',
        downloadUrl: 'https://github.com/dandavison/delta/releases',
        downloadLabel: 'Delta Releases',
        hint: 'Rust 高可读性行内词级 Git Diff / 补丁对比引擎，配合 Difftastic 秒审大型重构与安全补丁',
        installHint: '支持一键自动下载官方 delta Windows MSVC 便携包至 DevTools\\delta',
    },
    {
        id: 'gowitness',
        label: 'Gowitness（SensePost Web 视觉侦察与指纹快照）',
        category: 'security',
        domain: 'security',
        workspace: 'work',
        tier: 'pro',
        env: 'SOLO_TOOL_GOWITNESS',
        cmd: 'gowitness',
        downloadUrl: 'https://github.com/sensepost/gowitness/releases',
        downloadLabel: 'Gowitness Releases',
        hint: 'SensePost 出品：对授权 Web 资产批量抓取视觉截图、响应头、证书与技术栈指纹，联动 Subfinder/HTTPX',
        installHint: '支持一键自动下载官方 gowitness Windows amd64 单文件至 SecTools\\gowitness',
    },
    {
        id: 'jlecmd',
        label: 'JLECmd（EZTools Windows Jump Lists 跳转列表解析）',
        category: 'logs',
        domain: 'forensics',
        workspace: 'work',
        tier: 'core',
        env: 'SOLO_TOOL_JLECMD',
        cmd: 'JLECmd',
        downloadUrl: 'https://ericzimmerman.github.io/#!index.md',
        downloadLabel: 'EZTools 官网',
        hint: 'Eric Zimmerman 解析 AutomaticDestinations / CustomDestinations，还原已删最近打开文档、U 盘与网络共享访问痕迹',
        installHint: '支持一键自动下载官方 JLECmd.zip 至 ForensicsTools\\EZTools\\JLECmd',
    },
    {
        id: 'listdlls',
        label: 'Sysinternals ListDLLs（进程加载模块与未签名注入排查）',
        category: 'ir',
        domain: 'ir',
        workspace: 'work',
        tier: 'core',
        env: 'SOLO_TOOL_LISTDLLS',
        cmd: 'Listdlls64',
        downloadUrl: 'https://learn.microsoft.com/sysinternals/downloads/listdlls',
        downloadLabel: '微软 Sysinternals',
        hint: '微软官方 DLL 侧加载（DLL Side-Loading / T1574.002）猎手：枚举全机进程已加载 DLL、基址重定位与无签名异常模块',
        installHint: '支持一键自动下载官方 ListDlls.zip 至 IRTools\\listdlls',
    },
    {
        id: 'miller',
        label: 'Miller / mlr（CSV/TSV/JSON/JSONL 多格式流式引擎）',
        category: 'daily',
        domain: 'daily',
        workspace: 'chat',
        tier: 'core',
        env: 'SOLO_TOOL_MILLER',
        cmd: 'mlr',
        downloadUrl: 'https://github.com/johnkerl/miller/releases',
        downloadLabel: 'Miller Releases',
        hint: '集 awk/sed/cut/join/sort 于一体的字段感知数据流水线（mlr），无缝互转与统计 CSV、TSV、JSON 及日志表',
        installHint: '支持一键自动下载官方 miller Windows amd64 便携包至 DailyTools\\miller',
    },
    // ── v1.0.0 GA 正式版五方向便携 CLI 扩容（100 → 105 项） ──
    {
        id: 'watchexec',
        label: 'Watchexec（Rust 原生跨平台文件变更热监听与自动测试）',
        category: 'coding',
        domain: 'coding',
        workspace: 'work',
        tier: 'pro',
        env: 'SOLO_TOOL_WATCHEXEC',
        cmd: 'watchexec',
        downloadUrl: 'https://github.com/watchexec/watchexec/releases',
        downloadLabel: 'Watchexec Releases',
        hint: 'Rust 高性能 .gitignore 感知文件监视器，改动代码毫秒级自动触发单测/构建/重启而无需轮询',
        installHint: '支持一键自动下载官方 watchexec Windows MSVC 便携包至 DevTools\\watchexec',
    },
    {
        id: 'tlsx',
        label: 'ProjectDiscovery tlsx（TLS/SSL 证书链、SAN 与密码套件侦察）',
        category: 'security',
        domain: 'security',
        workspace: 'work',
        tier: 'core',
        env: 'SOLO_TOOL_TLSX',
        cmd: 'tlsx',
        downloadUrl: 'https://github.com/projectdiscovery/tlsx/releases',
        downloadLabel: 'tlsx Releases',
        hint: '高速提取 HTTPS/TLS 靶标证书 SAN 子域名、JARM/JA3 指纹、过期自签证书与弱加密套件（仅限授权范围 / CTF）',
        installHint: '支持一键自动下载官方 tlsx Windows amd64 便携包至 SecTools\\tlsx',
    },
    {
        id: 'rbcmd',
        label: 'EZTools RBCmd（Windows $Recycle.Bin 回收站删除证据解析）',
        category: 'forensics',
        domain: 'forensics',
        workspace: 'work',
        tier: 'core',
        env: 'SOLO_TOOL_RBCMD',
        cmd: 'RBCmd',
        downloadUrl: 'https://ericzimmerman.github.io/#!index.md',
        downloadLabel: 'EZTools 官网',
        hint: 'Eric Zimmerman 解析 Windows 回收站 $I 元数据文件，精准还原被删文件原始完整路径、字节大小与精确删除 UTC 时间戳',
        installHint: '支持一键自动下载官方 RBCmd.zip 至 ForensicsTools\\EZTools\\RBCmd',
    },
    {
        id: 'handle',
        label: 'Sysinternals Handle（进程打开文件句柄、注册表与互斥体排查）',
        category: 'ir',
        domain: 'ir',
        workspace: 'work',
        tier: 'core',
        env: 'SOLO_TOOL_HANDLE',
        cmd: 'handle64',
        downloadUrl: 'https://learn.microsoft.com/sysinternals/downloads/handle',
        downloadLabel: '微软 Sysinternals',
        hint: '微软官方句柄猎手：定位占用敏感日志/落地木马的隐藏进程、枚举恶意软件单实例 Mutex 互斥体与命名管道',
        installHint: '支持一键自动下载官方 Handle.zip 至 IRTools\\handle',
    },
    {
        id: 'fzf',
        label: 'fzf（极速交互/管道模糊检索引擎）',
        category: 'daily',
        domain: 'daily',
        workspace: 'chat',
        tier: 'pro',
        env: 'SOLO_TOOL_FZF',
        cmd: 'fzf',
        downloadUrl: 'https://github.com/junegunn/fzf/releases',
        downloadLabel: 'fzf Releases',
        hint: 'Go 编写的毫秒级命令行模糊过滤器（支持 --filter 非交互打分筛选百万行清单、路径与笔记条目）',
        installHint: '支持一键自动下载官方 fzf Windows amd64 便携包至 DailyTools\\fzf',
    },
    // ── v1.1.0 五大支柱便携 CLI 扩容（105 → 110 项） ──
    {
        id: 'shellcheck',
        label: 'ShellCheck（Bash / sh 脚本静态缺陷与安全注入审计器）',
        category: 'coding',
        domain: 'coding',
        workspace: 'work',
        tier: 'core',
        env: 'SOLO_TOOL_SHELLCHECK',
        cmd: 'shellcheck',
        downloadUrl: 'https://github.com/koalaman/shellcheck/releases',
        downloadLabel: 'ShellCheck Releases',
        hint: '权威 Shell 脚本静态分析器，毫秒级定位未引用的变量注入、命令替换漏洞、POSIX 兼容缺陷与死分支',
        installHint: '支持一键自动下载官方 shellcheck Windows 便携包至 DevTools\\shellcheck',
    },
    {
        id: 'naabu',
        label: 'ProjectDiscovery Naabu（高速端口与存活服务侦察）',
        category: 'security',
        domain: 'security',
        workspace: 'work',
        tier: 'core',
        env: 'SOLO_TOOL_NAABU',
        cmd: 'naabu',
        downloadUrl: 'https://github.com/projectdiscovery/naabu/releases',
        downloadLabel: 'Naabu Releases',
        hint: 'Go 编写的高并发 SYN/CONNECT 端口快速枚举引擎，与 subfinder / httpx / nuclei 无缝串联（仅限授权靶标 / CTF）',
        installHint: '支持一键自动下载官方 naabu Windows amd64 便携包至 SecTools\\naabu',
    },
    {
        id: 'srumecmd',
        label: 'EZTools SrumECmd（Windows SRUDB.dat 历史流量与程序执行取证）',
        category: 'forensics',
        domain: 'forensics',
        workspace: 'work',
        tier: 'core',
        env: 'SOLO_TOOL_SRUMECMD',
        cmd: 'SrumECmd',
        downloadUrl: 'https://ericzimmerman.github.io/#!index.md',
        downloadLabel: 'EZTools 官网',
        hint: 'Eric Zimmerman 解析 System32\\sru\\SRUDB.dat，还原过去 30~60 天已删除木马/外传工具的精确进程路径、SID 与发送字节数',
        installHint: '支持一键自动下载官方 SrumECmd.zip 至 ForensicsTools\\EZTools\\SrumECmd',
    },
    {
        id: 'procdump',
        label: 'Sysinternals ProcDump（活体可疑进程按需内存转储）',
        category: 'ir',
        domain: 'ir',
        workspace: 'work',
        tier: 'core',
        env: 'SOLO_TOOL_PROCDUMP',
        cmd: 'procdump64',
        downloadUrl: 'https://learn.microsoft.com/sysinternals/downloads/procdump',
        downloadLabel: '微软 Sysinternals',
        hint: '微软官方活体进程内存快照工具（procdump64 -ma <pid>），在不终止业务或恶意样本的前提下保全完整进程内存供脱壳/取证',
        installHint: '支持一键自动下载官方 Procdump.zip 至 IRTools\\procdump',
    },
    {
        id: 'zoxide',
        label: 'zoxide（Rust 原生高频目录智能索引与快速定位）',
        category: 'daily',
        domain: 'daily',
        workspace: 'chat',
        tier: 'pro',
        env: 'SOLO_TOOL_ZOXIDE',
        cmd: 'zoxide',
        downloadUrl: 'https://github.com/ajeetdsouza/zoxide/releases',
        downloadLabel: 'zoxide Releases',
        hint: 'Rust 编写的 Frecency 权重目录索引与 query 检索器，秒级定位深层项目与常用工作目录',
        installHint: '支持一键自动下载官方 zoxide Windows MSVC 便携包至 DailyTools\\zoxide',
    },
    // ── v1.2.0 五大支柱便携 CLI 扩容（110 → 120 项） ──
    {
        id: 'xh',
        label: 'xh（Rust 极速 HTTP / REST API 协议调试客户端）',
        category: 'coding',
        domain: 'coding',
        workspace: 'work',
        tier: 'pro',
        env: 'SOLO_TOOL_XH',
        cmd: 'xh',
        downloadUrl: 'https://github.com/ducaale/xh/releases',
        downloadLabel: 'xh Releases',
        hint: 'Rust 编写的高性能 HTTPie 兼容接口探测工具，支持 JSON 体构造、原始请求/响应头审计与重定向跟踪',
        installHint: '支持一键自动下载官方 xh Windows MSVC 便携包至 DevTools\\xh',
    },
    {
        id: 'sd',
        label: 'sd（Rust 正则流式查找替换引擎）',
        category: 'coding',
        domain: 'coding',
        workspace: 'work',
        tier: 'pro',
        env: 'SOLO_TOOL_SD',
        cmd: 'sd',
        downloadUrl: 'https://github.com/chmln/sd/releases',
        downloadLabel: 'sd Releases',
        hint: 'Rust 编写的直观正则与字面量批量替换 CLI，消除跨平台 sed 转义陷阱并支持原地预览',
        installHint: '支持一键自动下载官方 sd Windows MSVC 便携包至 DevTools\\sd',
    },
    {
        id: 'hexyl',
        label: 'hexyl（Rust 语义化彩色十六进制字节审查器）',
        category: 'security',
        domain: 'security',
        workspace: 'work',
        tier: 'core',
        env: 'SOLO_TOOL_HEXYL',
        cmd: 'hexyl',
        downloadUrl: 'https://github.com/sharkdp/hexyl/releases',
        downloadLabel: 'hexyl Releases',
        hint: '按字节类别（NULL、可打印 ASCII、控制符、非 ASCII）分区高亮文件头、节表与加密填充块，适合逆向与二进制分诊',
        installHint: '支持一键自动下载官方 hexyl Windows MSVC 便携包至 SecTools\\hexyl',
    },
    {
        id: 'age',
        label: 'age（现代 X25519 / ChaCha20-Poly1305 与 SSH 密钥文件加解密）',
        category: 'security',
        domain: 'security',
        workspace: 'work',
        tier: 'core',
        env: 'SOLO_TOOL_AGE',
        cmd: 'age',
        downloadUrl: 'https://github.com/FiloSottile/age/releases',
        downloadLabel: 'age Releases',
        hint: '现代密码学标准文件加解密工具（原生支持 age 密钥与 ssh-ed25519 / ssh-rsa 公私钥加解密及备份检材还原）',
        installHint: '支持一键自动下载官方 age Windows amd64 便携包至 SecTools\\age',
    },
    {
        id: 'fq',
        label: 'fq（面向二进制格式的 jq 结构化解码查询器）',
        category: 'forensics',
        domain: 'forensics',
        workspace: 'work',
        tier: 'core',
        env: 'SOLO_TOOL_FQ',
        cmd: 'fq',
        downloadUrl: 'https://github.com/wader/fq/releases',
        downloadLabel: 'fq Releases',
        hint: '用 jq 语法直接拆解 100+ 种二进制容器：JPEG 8BIM、PNG、ZIP、MP4、PCAP、btsnoop 蓝牙流量、ASN.1、Protobuf 与 ELF/PE',
        installHint: '支持一键自动下载官方 fq Windows amd64 便携包至 ForensicsTools\\fq',
    },
    {
        id: 'qrtool',
        label: 'qrtool（Rust 原生二维码 / Micro-QR 高速解码与生成 CLI）',
        category: 'forensics',
        domain: 'forensics',
        workspace: 'work',
        tier: 'core',
        env: 'SOLO_TOOL_QRTOOL',
        cmd: 'qrtool',
        downloadUrl: 'https://github.com/sorairolake/qrtool/releases',
        downloadLabel: 'qrtool Releases',
        hint: '零 Python 依赖离线解码 PNG/SVG/BMP 二维码及 Micro-QR 原始字节载荷，秒解取证票据与 CTF 条码隐写题',
        installHint: '支持一键自动下载官方 qrtool Windows MSVC 便携包至 ForensicsTools\\qrtool',
    },
    {
        id: 'accesschk',
        label: 'Sysinternals AccessChk（Windows 服务 / 文件 / 注册表与令牌权限审计）',
        category: 'ir',
        domain: 'ir',
        workspace: 'work',
        tier: 'core',
        env: 'SOLO_TOOL_ACCESSCHK',
        cmd: 'accesschk64',
        downloadUrl: 'https://learn.microsoft.com/sysinternals/downloads/accesschk',
        downloadLabel: '微软 Sysinternals',
        hint: '微软官方权限审计利器：快速排查弱权限 Windows 服务、持久化注册表键 ACL 与高危特权令牌配置',
        installHint: '支持一键自动下载官方 AccessChk.zip 至 IRTools\\accesschk',
    },
    {
        id: 'gron',
        label: 'gron（深层嵌套云审计 / SIEM JSON 扁平化狩猎工具）',
        category: 'ir',
        domain: 'ir',
        workspace: 'work',
        tier: 'pro',
        env: 'SOLO_TOOL_GRON',
        cmd: 'gron',
        downloadUrl: 'https://github.com/tomnomnom/gron/releases',
        downloadLabel: 'gron Releases',
        hint: '将复杂嵌套的 CloudTrail、Entra ID、K8s Audit 等 JSON 日志展开为单行可 grep 路径赋值并支持反向还原 JSON',
        installHint: '支持一键自动下载官方 gron Windows amd64 便携包至 IRTools\\gron',
    },
    {
        id: 'dasel',
        label: 'dasel（JSON / YAML / TOML / XML / CSV 跨格式统一查询转换器）',
        category: 'daily',
        domain: 'daily',
        workspace: 'chat',
        tier: 'pro',
        env: 'SOLO_TOOL_DASEL',
        cmd: 'dasel',
        downloadUrl: 'https://github.com/TomWright/dasel/releases',
        downloadLabel: 'dasel Releases',
        hint: '用同一套选择器语法跨 JSON、YAML、TOML、XML 与 CSV 检索、修改并无损互转结构化配置与报表数据',
        installHint: '支持一键自动下载官方 dasel Windows amd64 便携可执行文件至 DailyTools\\dasel',
    },
    {
        id: 'pastel',
        label: 'pastel（Rust 色彩空间分析、色值互转与对比度审校 CLI）',
        category: 'daily',
        domain: 'daily',
        workspace: 'chat',
        tier: 'pro',
        env: 'SOLO_TOOL_PASTEL',
        cmd: 'pastel',
        downloadUrl: 'https://github.com/sharkdp/pastel/releases',
        downloadLabel: 'pastel Releases',
        hint: '支持 RGB / HSL / Lab / Hex 色值批量互转、WCAG 对比度校验与色板提取，兼顾前端设计与色彩编码分析',
        installHint: '支持一键自动下载官方 pastel Windows MSVC 便携包至 DailyTools\\pastel',
    },
];

export const ECOSYSTEM_DOWNLOADS = {
    goldeneyes: { label: '弘连火眼官网', url: 'https://www.hllj.com' },
    dokan: { label: 'Dokan 驱动下载', url: 'https://github.com/dokan-dev/dokany/releases' },
    lovelycarve: { label: 'LovelyCarve Releases', url: 'https://github.com/LovelyTeams/LovelyCarve/releases' },
    wsl: { label: '微软 WSL 安装文档', url: 'https://learn.microsoft.com/zh-cn/windows/wsl/install' },
    myos: { label: '美亚柏科 / 国投智能官网', url: 'https://www.300188.cn' },
    workbuddy: { label: 'WorkBuddy / MCP 文档', url: 'https://modelcontextprotocol.io/docs/getting-started/intro' },
};

export const forensicsConfigFile = () => path.join(PATHS.home, 'forensics-tools.json');
export const forensicsMountsFile = () => path.join(PATHS.home, 'mounts.json');
export const forensicsCrossDbFile = () => path.join(PATHS.home, 'forensics', 'crosscase.db');

export function loadForensicsConfig() {
    const raw = readJSON(forensicsConfigFile(), {});
    return {
        tools: raw && typeof raw.tools === 'object' && raw.tools ? raw.tools : {},
        indexDirs: Array.isArray(raw?.indexDirs) ? raw.indexDirs.filter(x => typeof x === 'string' && x.trim()) : [],
        ecosystem: raw && typeof raw.ecosystem === 'object' && raw.ecosystem ? raw.ecosystem : {},
        installRoot: typeof raw?.installRoot === 'string' ? raw.installRoot.trim() : '',
    };
}

export function saveForensicsConfig(patch = {}) {
    const cur = loadForensicsConfig();
    const next = {
        tools: { ...cur.tools },
        indexDirs: Array.isArray(patch.indexDirs) ? [...new Set(patch.indexDirs.map(x => String(x).trim()).filter(Boolean))] : cur.indexDirs,
        ecosystem: { ...cur.ecosystem },
        installRoot: typeof patch.installRoot === 'string' ? patch.installRoot.trim() : cur.installRoot,
    };
    if (patch.tools && typeof patch.tools === 'object') {
        for (const [k, v] of Object.entries(patch.tools)) {
            const s = typeof v === 'string' ? v.trim() : '';
            if (s)
                next.tools[k] = s;
            else
                delete next.tools[k];
        }
    }
    if (patch.ecosystem && typeof patch.ecosystem === 'object') {
        for (const [k, v] of Object.entries(patch.ecosystem)) {
            const s = typeof v === 'string' ? v.trim() : '';
            if (s)
                next.ecosystem[k] = s;
            else
                delete next.ecosystem[k];
        }
    }
    writeJSON(forensicsConfigFile(), next);
    return next;
}

const pathCache = new Map();
const autoCache = new Map();
let envCache = null;
let envCacheAt = 0;

/**
 * 0.99.18：PATH 目录的文件名索引（每个目录 readdir 一次）。以前每个工具 × 每个 PATH 目录 × 每种扩展名都 statSync 一次：
 * 用户机器 83 个工具 × 63 个目录 × ~10 个扩展名 ≈ 5 万次，solo 启动后第一条命令要多等 0.7 秒，而且卡在主进程里。
 * 现在只对“索引里有这个名字”的候选做一次 stat 确认。读不了的目录（不存在、没权限）记为 null，照旧逐个 stat 兜底。
 */
let pathIndex = null;
let pathIndexKey = '';
function pathDirIndex(dirs, isWin) {
    const key = dirs.join('\0');
    if (pathIndex && pathIndexKey === key)
        return pathIndex;
    pathIndex = new Map();
    pathIndexKey = key;
    for (const dir of dirs) {
        if (pathIndex.has(dir))
            continue;
        try {
            pathIndex.set(dir, new Set(fs.readdirSync(dir).map(n => (isWin ? n.toLowerCase() : n))));
        }
        catch {
            pathIndex.set(dir, null);
        }
    }
    return pathIndex;
}
export function findOnPath(cmd) {
    if (!cmd)
        return '';
    if (pathCache.has(cmd))
        return pathCache.get(cmd);
    let found = '';
    try {
        const rawPath = process.env.PATH || process.env.Path || '';
        const dirs = rawPath.split(path.delimiter).map(s => s.trim().replace(/^"+|"+$/g, '')).filter(Boolean);
        const isWin = process.platform === 'win32';
        const hasExt = isWin && /\.[a-z0-9]+$/i.test(cmd);
        const exts = isWin
            ? (hasExt ? [''] : ['.exe', '.cmd', '.bat', '.com', ...(process.env.PATHEXT || '').split(';').map(e => e.trim().toLowerCase()).filter(Boolean)])
            : [''];
        const uniqExts = [...new Set(exts)];
        const index = pathDirIndex(dirs, isWin);
        outer: for (const dir of dirs) {
            const names = index.get(dir);
            for (const ext of uniqExts) {
                const base = ext ? `${cmd}${ext}` : cmd;
                if (names && !names.has(isWin ? base.toLowerCase() : base))
                    continue;
                const candidate = path.join(dir, base);
                if (isWin && /WindowsApps\\python(?:3)?\.exe$/i.test(candidate))
                    continue;
                try {
                    const st = fs.statSync(candidate);
                    if (!st.isFile())
                        continue;
                    if (!isWin)
                        fs.accessSync(candidate, fs.constants.X_OK);
                    found = candidate;
                    break outer;
                }
                catch { }
            }
        }
    }
    catch { }
    pathCache.set(cmd, found);
    return found;
}

export function clearToolPathCache() {
    pathCache.clear();
    pathIndex = null;
    autoCache.clear();
    envCache = null;
    envCacheAt = 0;
}

function existingWinDrives() {
    if (process.platform !== 'win32')
        return [];
    return ['C:', 'D:', 'E:', 'F:'].filter(d => {
        try { return fs.existsSync(`${d}\\`); }
        catch { return false; }
    });
}

function firstExisting(candidates) {
    for (const p of candidates) {
        if (!p)
            continue;
        try {
            if (fs.existsSync(p) && fs.statSync(p).isFile())
                return p;
        }
        catch { }
    }
    return '';
}

function matchSubdirFile(parentDir, dirPattern, relCandidates) {
    if (!parentDir)
        return '';
    try {
        if (!fs.existsSync(parentDir))
            return '';
        const entries = fs.readdirSync(parentDir, { withFileTypes: true })
            .filter(d => d.isDirectory() && dirPattern.test(d.name))
            .sort((a, b) => b.name.localeCompare(a.name));
        for (const d of entries) {
            for (const rel of relCandidates) {
                const full = path.join(parentDir, d.name, rel);
                if (fs.existsSync(full) && fs.statSync(full).isFile())
                    return full;
            }
        }
    }
    catch { }
    return '';
}

function findExeShallow(dir, fileRe, maxDepth = 2) {
    if (!dir)
        return '';
    const queue = [{ p: dir, depth: 0 }];
    while (queue.length) {
        const { p, depth } = queue.shift();
        let entries = [];
        try {
            if (!fs.existsSync(p))
                continue;
            entries = fs.readdirSync(p, { withFileTypes: true });
        }
        catch {
            continue;
        }
        for (const e of entries) {
            const full = path.join(p, e.name);
            if (e.isFile() && fileRe.test(e.name))
                return full;
            if (e.isDirectory() && depth < maxDepth)
                queue.push({ p: full, depth: depth + 1 });
        }
    }
    return '';
}

// WinGet 可能只创建链接，也可能把便携程序直接放在带源标识的包目录里。
// 不启动程序，不遍历整块磁盘，只进入对应包名下的一层子目录。
const windowsCli = {
    sevenzip: {
        files: ['7z.exe', '7zz.exe'],
        folders: ['7-Zip', '7zip', 'sevenzip', '7z'],
        packageName: /^7zip\.7zip(?:_|$)/i,
        fileName: /^7zz?\.exe$/i,
    },
    sqlite3: {
        files: ['sqlite3.exe'],
        folders: ['SQLite', 'sqlite3', 'sqlite-tools'],
        packageName: /^SQLite\.SQLite(?:_|$)/i,
        fileName: /^sqlite3\.exe$/i,
    },
};

function detectWindowsCli(id, customRoot, pfDirs, drives, localApp) {
    const { files, folders, packageName, fileName } = windowsCli[id];
    const programs = [...new Set([
        ...pfDirs,
        process.env.ProgramW6432,
        localApp && path.join(localApp, 'Programs'),
        ...(customRoot ? [path.join(path.parse(customRoot).root, 'Program Files'),
            path.join(path.parse(customRoot).root, 'Program Files (x86)')] : []),
    ].filter(Boolean))];
    const winget = [
        ...(localApp ? [path.join(localApp, 'Microsoft', 'WinGet')] : []),
        ...programs.map(dir => path.join(dir, 'WinGet')),
    ];
    const custom = customRoot ? [customRoot, path.join(customRoot, 'ForensicsTools')] : [];
    // Some Windows package managers update PATH only in newly opened shells.
    // Use exact installation/command paths. Never walk a user's home directory.
    const scoop = [process.env.SCOOP || path.join(os.homedir(), 'scoop'),
        process.env.SCOOP_GLOBAL || (process.env.ProgramData && path.join(process.env.ProgramData, 'scoop'))]
        .filter(root => root && path.isAbsolute(root));
    const chocolatey = process.env.ChocolateyInstall ||
        (process.env.ProgramData && path.join(process.env.ProgramData, 'chocolatey'));
    const dirs = [
        ...programs.map(dir => path.join(dir, folders[0])),
        ...winget.map(dir => path.join(dir, 'Links')),
        ...scoop.flatMap(dir => [path.join(dir, 'apps', id === 'sevenzip' ? '7zip' : 'sqlite', 'current'),
            path.join(dir, 'shims')]),
        ...(chocolatey && path.isAbsolute(chocolatey) ? [path.join(chocolatey, 'bin')] : []),
        ...custom.flatMap(dir => [dir, path.join(dir, 'bin'), ...folders.flatMap(folder =>
            [path.join(dir, folder), path.join(dir, folder, 'bin')])]),
        ...drives.map(drive => path.join(drive + '\\', folders[0])),
    ];
    const direct = firstExisting(dirs.flatMap(dir => files.map(file => path.join(dir, file))));
    if (direct) return direct;
    for (const base of winget) {
        const packages = path.join(base, 'Packages');
        try {
            for (const entry of fs.readdirSync(packages, { withFileTypes: true })) {
                if (!entry.isDirectory() || !packageName.test(entry.name)) continue;
                const hit = findExeShallow(path.join(packages, entry.name), fileName, 1);
                if (hit) return hit;
            }
        } catch { /* WinGet 目录不存在或无权限 */ }
    }
    // 兼容已有桌面工具附带的命令行程序，优先使用独立安装的版本。
    if (id === 'sevenzip')
        return firstExisting(pfDirs.map(pf => path.join(pf, 'Honglian', 'APPAnalysis', 'bin', '7z', '7z.exe')));
    return firstExisting(pfDirs.flatMap(pf => ['WebMatrixV5', 'WebMatrixV4'].map(version =>
        path.join(pf, 'Honglian', version, 'Python3', 'Library', 'bin', 'sqlite3.exe'))));
}

/** 跨机器自动探测标准安装目录下的常见取证工具（仅扫描通用系统/厂商安装目录，不含任何个人路径） */
export function autoDetectToolPath(spec, installRoot) {
    const id = typeof spec === 'string' ? spec : spec?.id;
    if (!id)
        return '';
    const winCli = process.platform === 'win32' && Object.hasOwn(windowsCli, id);
    const root = winCli ? String(installRoot ?? loadForensicsConfig().installRoot) : '';
    const cacheKey = winCli ? id + '\0' + root : id;
    if (autoCache.has(cacheKey)) {
        const cached = autoCache.get(cacheKey);
        if (!winCli || !cached || firstExisting([cached])) return cached;
    }

    let hit = '';
    if (process.platform === 'win32') {
        const drives = existingWinDrives();
        const pfDirs = [...new Set([
            process.env.ProgramFiles,
            process.env['ProgramFiles(x86)'],
            ...drives.map(d => `${d}\\Program Files`),
            ...drives.map(d => `${d}\\Program Files (x86)`),
        ].filter(Boolean))];
        const localApp = process.env.LOCALAPPDATA || '';
        if (winCli) {
            hit = detectWindowsCli(id, path.isAbsolute(root) ? root : '', pfDirs, drives, localApp);
            autoCache.set(cacheKey, hit);
            return hit;
        }
        const lovelyDirs = [...new Set([
            ...drives.map(d => `${d}\\lovelyhouse`),
            ...drives.map(d => `${d}\\LovelyHouse`),
            ...drives.map(d => `${d}\\ForensicsTools`),
            ...drives.map(d => `${d}\\Programs`),
            ...pfDirs,
        ])];
        const customRoot = loadForensicsConfig().installRoot;
        const customDirs = customRoot ? [
            customRoot,
            path.join(customRoot, 'ForensicsTools'),
            path.join(customRoot, 'IRTools'),
            path.join(customRoot, 'SecTools'),
            path.join(customRoot, 'DevTools'),
            path.join(customRoot, 'DailyTools'),
            path.join(customRoot, 'uv-tools'),
            path.join(customRoot, 'npm-tools'),
        ] : [];
        const uvBinDirs = [...new Set([
            ...(customRoot ? [path.join(customRoot, 'uv-tools', 'bin')] : []),
            ...drives.map(d => `${d}\\SoloTools\\uv-tools\\bin`),
            path.join(os.homedir(), '.local', 'bin'),
        ])];
        const npmBinDirs = [...new Set([
            ...(customRoot ? [path.join(customRoot, 'npm-tools', 'node_modules', '.bin')] : []),
            ...drives.map(d => `${d}\\SoloTools\\npm-tools\\node_modules\\.bin`),
            ...(process.env.APPDATA ? [path.join(process.env.APPDATA, 'npm')] : []),
        ])];
        const toolRoots = [...new Set([
            ...customDirs,
            ...drives.map(d => `${d}\\SoloTools`),
            ...drives.map(d => `${d}\\SoloTools\\ForensicsTools`),
            ...drives.map(d => `${d}\\SoloTools\\IRTools`),
            ...drives.map(d => `${d}\\SoloTools\\SecTools`),
            ...drives.map(d => `${d}\\SoloTools\\DevTools`),
            ...drives.map(d => `${d}\\SoloTools\\DailyTools`),
            ...drives.map(d => `${d}\\ForensicsTools`),
            ...drives.map(d => `${d}\\IRTools`),
            ...drives.map(d => `${d}\\SecTools`),
            ...drives.map(d => `${d}\\DevTools`),
            ...drives.map(d => `${d}\\DailyTools`),
            ...drives.map(d => `${d}\\Programs`),
            ...pfDirs,
            ...drives.map(d => `${d}\\`),
        ])];

        switch (id) {
            case 'ges':
                hit = firstExisting(pfDirs.flatMap(pf => [
                    path.join(pf, 'Honglian', 'GoldenEyesV4', 'pyplugin', 'pygesclient', 'ges_cli', 'bin', 'windows-x64', 'ges.exe'),
                    path.join(pf, 'Honglian', 'GoldenEyesV4', 'skills', 'ges-case-analysis', 'bin', 'ges.exe'),
                ]));
                if (!hit) {
                    for (const pf of pfDirs) {
                        hit = matchSubdirFile(path.join(pf, 'Honglian'), /^GoldenEyes/i, [
                            path.join('pyplugin', 'pygesclient', 'ges_cli', 'bin', 'windows-x64', 'ges.exe'),
                            path.join('skills', 'ges-case-analysis', 'bin', 'ges.exe'),
                            'ges.exe',
                        ]);
                        if (hit) break;
                    }
                }
                break;
            case 'tshark':
                hit = firstExisting(pfDirs.map(pf => path.join(pf, 'Wireshark', 'tshark.exe')));
                break;
            case 'python':
                hit = findOnPath('python') || findOnPath('python3') || '';
                if (!hit && localApp)
                    hit = matchSubdirFile(path.join(localApp, 'Programs', 'Python'), /^Python3/i, ['python.exe']);
                if (!hit) {
                    for (const d of drives) {
                        hit = matchSubdirFile(`${d}\\`, /^Python3/i, ['python.exe']);
                        if (hit) break;
                    }
                }
                break;
            case 'jadx':
                hit = firstExisting(pfDirs.map(pf => path.join(pf, 'Honglian', 'APPAnalysis', 'bin', 'jadx', 'bin', 'jadx.exe')));
                if (!hit) {
                    for (const base of toolRoots) {
                        hit = matchSubdirFile(base, /^jadx/i, [path.join('bin', 'jadx.exe'), path.join('bin', 'jadx.bat')]);
                        if (hit) break;
                    }
                }
                break;
            case 'adb':
                hit = firstExisting([
                    ...pfDirs.map(pf => path.join(pf, 'Honglian', 'APPAnalysis', 'bin', 'adb', 'adb.exe')),
                    ...toolRoots.map(r => path.join(r, 'platform-tools', 'adb.exe')),
                    localApp ? path.join(localApp, 'Android', 'Sdk', 'platform-tools', 'adb.exe') : '',
                ]);
                break;
            case 'apktool':
                hit = firstExisting([
                    ...toolRoots.map(r => path.join(r, 'apktool', 'apktool.bat')),
                    ...pfDirs.map(pf => path.join(pf, 'Honglian', 'APPAnalysis', 'bin', 'android', 'apktool.bat')),
                ]);
                break;
            case 'ida':
                for (const pf of pfDirs) {
                    hit = matchSubdirFile(pf, /^IDA/i, ['idat64.exe', 'idat.exe', 'ida64.exe', 'ida.exe']);
                    if (hit) break;
                }
                break;
            case 'ghidra':
                for (const base of toolRoots) {
                    hit = matchSubdirFile(base, /^ghidra/i, [path.join('support', 'analyzeHeadless.bat')]);
                    if (hit) break;
                }
                break;
            case 'lovelymem':
                for (const base of lovelyDirs) {
                    hit = matchSubdirFile(base, /^Lovelymem/i, [path.join('LovelymemLuxe', 'lovelymem.v3.exe'), 'lovelymem.v3.exe']);
                    if (hit) break;
                }
                break;
            case 'lovelyspark':
                hit = firstExisting(lovelyDirs.map(base => path.join(base, 'lovelyspark', 'lovelyspark.exe')));
                if (!hit) {
                    for (const base of lovelyDirs) {
                        hit = matchSubdirFile(base, /^lovelyspark/i, ['lovelyspark.exe']);
                        if (hit) break;
                    }
                }
                break;
            case 'lovelycarve':
                for (const base of lovelyDirs) {
                    hit = matchSubdirFile(base, /^lovelycarve/i, ['lovelycarve-cli.exe', path.join('cli', 'lovelycarve-cli.exe')]);
                    if (!hit) {
                        const lcDir = path.join(base, 'LovelyCarve');
                        hit = matchSubdirFile(lcDir, /^lovelycarve/i, ['lovelycarve-cli.exe']);
                    }
                    if (hit) break;
                }
                break;
            case 'starmem':
                for (const base of lovelyDirs) {
                    hit = matchSubdirFile(base, /^starmem/i, ['starmem.exe']);
                    if (!hit) {
                        const smDir = path.join(base, 'StarMem');
                        hit = matchSubdirFile(smDir, /^starmem/i, ['starmem.exe']);
                    }
                    if (hit) break;
                }
                break;
            case 'volatility':
                hit = findOnPath('vol') || findOnPath('vol.py') || firstExisting(uvBinDirs.map(d => path.join(d, 'vol.exe')));
                if (!hit) {
                    for (const base of lovelyDirs) {
                        hit = matchSubdirFile(base, /^Lovelymem/i, [path.join('Tools', 'volatility3', 'vol.py')]);
                        if (hit) break;
                    }
                }
                if (!hit) {
                    hit = firstExisting([
                        ...pfDirs.map(pf => path.join(pf, 'volatility3', 'vol.py')),
                        ...drives.map(d => `${d}\\volatility3\\vol.py`),
                    ]);
                }
                break;
            case 'hayabusa':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'hayabusa'), /^hayabusa.*\.exe$/i, 2);
                    if (hit) break;
                }
                break;
            case 'chainsaw':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'chainsaw'), /^chainsaw\.exe$/i, 2);
                    if (hit) break;
                }
                break;
            case 'floss':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'floss'), /^floss\.exe$/i, 2);
                    if (hit) break;
                }
                break;
            case 'capa':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'capa'), /^capa\.exe$/i, 2);
                    if (hit) break;
                }
                break;
            case 'yarax':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'yara-x'), /^yr\.exe$/i, 2)
                        || findExeShallow(path.join(base, 'yara'), /^(?:yr|yara64|yara)\.exe$/i, 2);
                    if (hit) break;
                }
                break;
            case 'diec':
                for (const base of toolRoots) {
                    hit = matchSubdirFile(base, /^DIE/i, ['diec.exe', path.join('bin', 'diec.exe')])
                        || findExeShallow(path.join(base, 'die'), /^diec\.exe$/i, 3);
                    if (hit) break;
                }
                break;
            case 'exiftool':
                hit = firstExisting([
                    ...(localApp ? [path.join(localApp, 'Microsoft', 'WinGet', 'Links', 'exiftool.exe')] : []),
                    ...pfDirs.map(pf => path.join(pf, 'Honglian', 'GoldenEyesV4', 'exiftool.exe')),
                    ...toolRoots.map(r => path.join(r, 'exiftool', 'exiftool.exe')),
                ]);
                if (!hit) {
                    for (const base of toolRoots) {
                        hit = matchSubdirFile(base, /^exiftool/i, ['exiftool.exe', 'exiftool(-k).exe']);
                        if (hit) break;
                    }
                }
                break;
            case 'hashcat':
                for (const base of toolRoots) {
                    hit = matchSubdirFile(base, /^hashcat/i, ['hashcat.exe']);
                    if (hit) break;
                }
                break;
            case 'john':
                for (const base of toolRoots) {
                    hit = matchSubdirFile(base, /^(?:JtR|john)/i, [path.join('run', 'john.exe'), 'john.exe']);
                    if (hit) break;
                }
                break;
            case 'nuclei':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'nuclei'), /^nuclei\.exe$/i, 2);
                    if (hit) break;
                }
                break;
            case 'httpx':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'httpx'), /^httpx\.exe$/i, 2);
                    if (hit) break;
                }
                break;
            case 'ffuf':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'ffuf'), /^ffuf\.exe$/i, 2);
                    if (hit) break;
                }
                break;
            case 'katana':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'katana'), /^katana\.exe$/i, 2);
                    if (hit) break;
                }
                break;
            case 'gitleaks':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'gitleaks'), /^gitleaks\.exe$/i, 2);
                    if (hit) break;
                }
                break;
            case 'upx':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'upx'), /^upx\.exe$/i, 2);
                    if (hit) break;
                }
                break;
            case 'pandoc':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'pandoc'), /^pandoc\.exe$/i, 2);
                    if (hit) break;
                }
                if (!hit && localApp)
                    hit = firstExisting([path.join(localApp, 'Pandoc', 'pandoc.exe')]);
                break;
            case 'marp':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'marp'), /^marp\.exe$/i, 2);
                    if (hit) break;
                }
                break;
            case 'ytdlp':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'yt-dlp'), /^yt-dlp\.exe$/i, 2);
                    if (hit) break;
                }
                break;
            case 'ffmpeg':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'ffmpeg'), /^ffmpeg\.exe$/i, 3);
                    if (hit) break;
                }
                break;
            case 'duckdb':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'duckdb'), /^duckdb\.exe$/i, 2);
                    if (hit) break;
                }
                break;
            case 'jq':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'jq'), /^jq.*\.exe$/i, 2);
                    if (hit) break;
                }
                break;
            case 'git':
                hit = firstExisting(pfDirs.map(pf => path.join(pf, 'Git', 'cmd', 'git.exe')));
                break;
            case 'node':
                hit = firstExisting(pfDirs.map(pf => path.join(pf, 'nodejs', 'node.exe')));
                break;
            case 'rg':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'ripgrep'), /^rg\.exe$/i, 2);
                    if (hit) break;
                }
                if (!hit) {
                    const bundledRg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'vendor', 'rg', process.platform === 'win32' ? 'rg.exe' : 'rg');
                    if (fs.existsSync(bundledRg))
                        hit = bundledRg;
                }
                break;
            case 'fd':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'fd'), /^fd\.exe$/i, 2);
                    if (hit) break;
                }
                break;
            case 'astgrep':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'ast-grep'), /^ast-grep\.exe$/i, 2)
                        || findExeShallow(path.join(base, 'ast-grep'), /^sg\.exe$/i, 2);
                    if (hit) break;
                }
                break;
            case 'gh':
                hit = firstExisting(pfDirs.map(pf => path.join(pf, 'GitHub CLI', 'gh.exe')));
                if (!hit) {
                    for (const base of toolRoots) {
                        hit = findExeShallow(path.join(base, 'gh'), /^gh\.exe$/i, 3);
                        if (hit) break;
                    }
                }
                break;
            case 'ruff':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'ruff'), /^ruff\.exe$/i, 2);
                    if (hit) break;
                }
                break;
            case 'uv':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'uv'), /^uv\.exe$/i, 2);
                    if (hit) break;
                }
                break;
            case 'docker':
                hit = firstExisting(pfDirs.map(pf => path.join(pf, 'Docker', 'Docker', 'resources', 'bin', 'docker.exe')));
                break;
            case 'mftecmd':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'EZTools'), /^MFTECmd\.exe$/i, 3)
                        || findExeShallow(path.join(base, 'MFTECmd'), /^MFTECmd\.exe$/i, 2);
                    if (hit) break;
                }
                break;
            case 'pecmd':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'EZTools'), /^PECmd\.exe$/i, 3)
                        || findExeShallow(path.join(base, 'PECmd'), /^PECmd\.exe$/i, 2);
                    if (hit) break;
                }
                break;
            case 'evtxecmd':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'EZTools'), /^EvtxECmd\.exe$/i, 3)
                        || findExeShallow(path.join(base, 'EvtxeCmd'), /^EvtxECmd\.exe$/i, 2);
                    if (hit) break;
                }
                break;
            case 'velociraptor':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'velociraptor'), /^velociraptor.*\.exe$/i, 2);
                    if (hit) break;
                }
                break;
            case 'tsk':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'sleuthkit'), /^fls\.exe$/i, 3);
                    if (hit) break;
                }
                break;
            case 'plaso':
                hit = findOnPath('log2timeline')
                    || firstExisting(uvBinDirs.map(d => path.join(d, 'log2timeline.exe')));
                if (!hit) {
                    for (const base of toolRoots) {
                        hit = findExeShallow(path.join(base, 'plaso'), /^log2timeline\.(?:exe|cmd|bat|py)$/i, 2);
                        if (hit) break;
                    }
                }
                break;
            case 'nmap':
                hit = firstExisting(pfDirs.map(pf => path.join(pf, 'Nmap', 'nmap.exe')));
                if (!hit) {
                    for (const base of toolRoots) {
                        hit = findExeShallow(path.join(base, 'nmap'), /^nmap\.exe$/i, 2);
                        if (hit) break;
                    }
                }
                break;
            case 'subfinder':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'subfinder'), /^subfinder\.exe$/i, 2);
                    if (hit) break;
                }
                break;
            case 'sqlmap':
                hit = findOnPath('sqlmap')
                    || firstExisting(uvBinDirs.map(d => path.join(d, 'sqlmap.exe')));
                if (!hit) {
                    for (const base of toolRoots) {
                        hit = findExeShallow(path.join(base, 'sqlmap'), /^sqlmap\.(?:exe|py)$/i, 2);
                        if (hit) break;
                    }
                }
                break;
            case 'trivy':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'trivy'), /^trivy\.exe$/i, 2);
                    if (hit) break;
                }
                break;
            case 'rizin':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'rizin'), /^rizin\.exe$/i, 3);
                    if (hit) break;
                }
                break;
            case 'interactsh':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'interactsh'), /^interactsh-client\.exe$/i, 2);
                    if (hit) break;
                }
                break;
            case 'markitdown':
                hit = findOnPath('markitdown')
                    || firstExisting(uvBinDirs.map(d => path.join(d, 'markitdown.exe')));
                break;
            case 'typst':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'typst'), /^typst\.exe$/i, 2);
                    if (hit) break;
                }
                break;
            case 'whisper':
                hit = findOnPath('whisper')
                    || firstExisting(uvBinDirs.map(d => path.join(d, 'whisper.exe')));
                if (!hit) {
                    for (const base of toolRoots) {
                        hit = findExeShallow(path.join(base, 'whisper'), /^whisper(?:-cli)?\.exe$/i, 3);
                        if (hit) break;
                    }
                }
                break;
            case 'tesseract':
                hit = firstExisting(pfDirs.map(pf => path.join(pf, 'Tesseract-OCR', 'tesseract.exe')));
                if (!hit) {
                    for (const base of toolRoots) {
                        hit = findExeShallow(path.join(base, 'tesseract'), /^tesseract\.exe$/i, 2);
                        if (hit) break;
                    }
                }
                break;
            case 'biome':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'biome'), /^biome.*\.exe$/i, 2);
                    if (hit) break;
                }
                if (!hit)
                    hit = firstExisting(npmBinDirs.map(d => path.join(d, 'biome.cmd')));
                break;
            case 'oxlint':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'oxlint'), /^oxlint\.exe$/i, 2);
                    if (hit) break;
                }
                if (!hit)
                    hit = firstExisting(npmBinDirs.map(d => path.join(d, 'oxlint.cmd')));
                break;
            case 'semgrep':
                hit = findOnPath('semgrep')
                    || firstExisting(uvBinDirs.map(d => path.join(d, 'semgrep.exe')));
                if (!hit) {
                    for (const base of toolRoots) {
                        hit = findExeShallow(path.join(base, 'semgrep'), /^semgrep\.(?:exe|cmd|bat)$/i, 2);
                        if (hit) break;
                    }
                }
                break;
            case 'repomix':
                hit = findOnPath('repomix')
                    || firstExisting(npmBinDirs.map(d => path.join(d, 'repomix.cmd')));
                break;
            case 'cargo':
                hit = firstExisting([
                    path.join(os.homedir(), '.cargo', 'bin', 'cargo.exe'),
                    ...(process.env.CARGO_HOME ? [path.join(process.env.CARGO_HOME, 'bin', 'cargo.exe')] : []),
                ]);
                break;
            case 'osquery':
                hit = firstExisting([
                    ...pfDirs.map(pf => path.join(pf, 'osquery', 'osqueryi.exe')),
                    ...toolRoots.map(r => path.join(r, 'osquery', 'osqueryi.exe')),
                ]);
                if (!hit) {
                    for (const base of toolRoots) {
                        hit = findExeShallow(path.join(base, 'osquery'), /^osqueryi\.exe$/i, 4);
                        if (hit) break;
                    }
                }
                break;
            case 'sysinternals':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'sysinternals'), /^autorunsc(?:64)?\.exe$/i, 2)
                        || findExeShallow(path.join(base, 'Autoruns'), /^autorunsc(?:64)?\.exe$/i, 2);
                    if (hit) break;
                }
                break;
            case 'sigma':
                hit = findOnPath('sigma') || firstExisting(uvBinDirs.map(d => path.join(d, 'sigma.exe')));
                break;
            case 'zircolite':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'zircolite'), /^zircolite.*\.exe$/i, 2);
                    if (hit) break;
                }
                break;
            case 'loki':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'loki'), /^loki\.exe$/i, 2);
                    if (hit) break;
                }
                break;
            case 'suricata':
                hit = firstExisting([
                    ...pfDirs.map(pf => path.join(pf, 'Suricata', 'suricata.exe')),
                    ...toolRoots.map(r => path.join(r, 'suricata', 'suricata.exe')),
                ]);
                if (!hit) {
                    for (const base of toolRoots) {
                        hit = findExeShallow(path.join(base, 'suricata'), /^suricata\.exe$/i, 3);
                        if (hit) break;
                    }
                }
                break;
            case 'zeek':
                hit = findOnPath('zeek') || '';
                if (!hit) {
                    for (const base of toolRoots) {
                        hit = findExeShallow(path.join(base, 'zeek'), /^zeek\.(?:exe|bat|cmd)$/i, 2);
                        if (hit) break;
                    }
                }
                break;
            case 'kape':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'kape'), /^kape\.exe$/i, 2);
                    if (hit) break;
                }
                break;
            case 'difftastic':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'difftastic'), /^difft\.exe$/i, 3);
                    if (hit) break;
                }
                break;
            case 'hyperfine':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'hyperfine'), /^hyperfine\.exe$/i, 3);
                    if (hit) break;
                }
                break;
            case 'syft':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'syft'), /^syft\.exe$/i, 2);
                    if (hit) break;
                }
                break;
            case 'grype':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'grype'), /^grype\.exe$/i, 2);
                    if (hit) break;
                }
                break;
            case 'osvscanner':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'osv-scanner'), /^osv-scanner.*\.exe$/i, 2);
                    if (hit) break;
                }
                break;
            case 'recmd':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'EZTools', 'RECmd'), /^RECmd\.exe$/i, 3)
                        || findExeShallow(path.join(base, 'RECmd'), /^RECmd\.exe$/i, 3)
                        || findExeShallow(path.join(base, 'EZTools'), /^RECmd\.exe$/i, 3);
                    if (hit) break;
                }
                break;
            case 'lecmd':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'EZTools', 'LECmd'), /^LECmd\.exe$/i, 3)
                        || findExeShallow(path.join(base, 'LECmd'), /^LECmd\.exe$/i, 3)
                        || findExeShallow(path.join(base, 'EZTools'), /^LECmd\.exe$/i, 3);
                    if (hit) break;
                }
                break;
            case 'hollowshunter':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'hollows-hunter'), /^hollows_hunter(?:64|32)?\.exe$/i, 2);
                    if (hit) break;
                }
                break;
            case 'yq':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'yq'), /^yq.*\.exe$/i, 2);
                    if (hit) break;
                }
                break;
            case 'scc':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'scc'), /^scc\.exe$/i, 2);
                    if (hit) break;
                }
                break;
            case 'just':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'just'), /^just\.exe$/i, 2);
                    if (hit) break;
                }
                break;
            case 'feroxbuster':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'feroxbuster'), /^feroxbuster\.exe$/i, 2);
                    if (hit) break;
                }
                break;
            case 'amcacheparser':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'EZTools', 'AmcacheParser'), /^AmcacheParser\.exe$/i, 3)
                        || findExeShallow(path.join(base, 'AmcacheParser'), /^AmcacheParser\.exe$/i, 3)
                        || findExeShallow(path.join(base, 'EZTools'), /^AmcacheParser\.exe$/i, 3);
                    if (hit) break;
                }
                break;
            case 'appcompatcache':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'EZTools', 'AppCompatCacheParser'), /^AppCompatCacheParser\.exe$/i, 3)
                        || findExeShallow(path.join(base, 'AppCompatCacheParser'), /^AppCompatCacheParser\.exe$/i, 3)
                        || findExeShallow(path.join(base, 'EZTools'), /^AppCompatCacheParser\.exe$/i, 3);
                    if (hit) break;
                }
                break;
            case 'pesieve':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'pe-sieve'), /^pe-sieve(?:64|32)?\.exe$/i, 2);
                    if (hit) break;
                }
                break;
            case 'xan':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'xan'), /^xan\.exe$/i, 2);
                    if (hit) break;
                }
                break;
            case 'typos':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'typos'), /^typos\.exe$/i, 2);
                    if (hit) break;
                }
                break;
            case 'dalfox':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'dalfox'), /^dalfox\.exe$/i, 2);
                    if (hit) break;
                }
                break;
            case 'bstrings':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'EZTools', 'bstrings'), /^bstrings\.exe$/i, 3)
                        || findExeShallow(path.join(base, 'bstrings'), /^bstrings\.exe$/i, 3)
                        || findExeShallow(path.join(base, 'EZTools'), /^bstrings\.exe$/i, 3);
                    if (hit) break;
                }
                break;
            case 'sigcheck':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'sigcheck'), /^sigcheck(?:64)?\.exe$/i, 2);
                    if (hit) break;
                }
                break;
            case 'glow':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'glow'), /^glow\.exe$/i, 3);
                    if (hit) break;
                }
                break;
            case 'delta':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'delta'), /^delta\.exe$/i, 3);
                    if (hit) break;
                }
                break;
            case 'gowitness':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'gowitness'), /^gowitness.*\.exe$/i, 2);
                    if (hit) break;
                }
                break;
            case 'jlecmd':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'EZTools', 'JLECmd'), /^JLECmd\.exe$/i, 3)
                        || findExeShallow(path.join(base, 'JLECmd'), /^JLECmd\.exe$/i, 3)
                        || findExeShallow(path.join(base, 'EZTools'), /^JLECmd\.exe$/i, 3);
                    if (hit) break;
                }
                break;
            case 'listdlls':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'listdlls'), /^Listdlls(?:64)?\.exe$/i, 2)
                        || findExeShallow(path.join(base, 'sysinternals'), /^Listdlls(?:64)?\.exe$/i, 2);
                    if (hit) break;
                }
                break;
            case 'miller':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'miller'), /^mlr\.exe$/i, 3);
                    if (hit) break;
                }
                break;
            case 'watchexec':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'watchexec'), /^watchexec\.exe$/i, 3);
                    if (hit) break;
                }
                break;
            case 'tlsx':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'tlsx'), /^tlsx\.exe$/i, 2);
                    if (hit) break;
                }
                break;
            case 'rbcmd':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'EZTools', 'RBCmd'), /^RBCmd\.exe$/i, 3)
                        || findExeShallow(path.join(base, 'RBCmd'), /^RBCmd\.exe$/i, 3)
                        || findExeShallow(path.join(base, 'EZTools'), /^RBCmd\.exe$/i, 3);
                    if (hit) break;
                }
                break;
            case 'handle':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'handle'), /^handle(?:64)?\.exe$/i, 2)
                        || findExeShallow(path.join(base, 'sysinternals'), /^handle(?:64)?\.exe$/i, 2);
                    if (hit) break;
                }
                break;
            case 'fzf':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'fzf'), /^fzf\.exe$/i, 2);
                    if (hit) break;
                }
                break;
            case 'shellcheck':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'shellcheck'), /^shellcheck\.exe$/i, 3);
                    if (hit) break;
                }
                break;
            case 'naabu':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'naabu'), /^naabu\.exe$/i, 2);
                    if (hit) break;
                }
                break;
            case 'srumecmd':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'EZTools', 'SrumECmd'), /^SrumECmd\.exe$/i, 3)
                        || findExeShallow(path.join(base, 'SrumECmd'), /^SrumECmd\.exe$/i, 3)
                        || findExeShallow(path.join(base, 'EZTools'), /^SrumECmd\.exe$/i, 3);
                    if (hit) break;
                }
                break;
            case 'procdump':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'procdump'), /^procdump(?:64)?\.exe$/i, 2)
                        || findExeShallow(path.join(base, 'sysinternals'), /^procdump(?:64)?\.exe$/i, 2);
                    if (hit) break;
                }
                break;
            case 'zoxide':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'zoxide'), /^zoxide\.exe$/i, 2);
                    if (hit) break;
                }
                break;
            case 'xh':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'xh'), /^xh\.exe$/i, 3);
                    if (hit) break;
                }
                break;
            case 'sd':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'sd'), /^sd\.exe$/i, 3);
                    if (hit) break;
                }
                break;
            case 'hexyl':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'hexyl'), /^hexyl\.exe$/i, 3);
                    if (hit) break;
                }
                break;
            case 'age':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'age'), /^age\.exe$/i, 3);
                    if (hit) break;
                }
                break;
            case 'fq':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'fq'), /^fq\.exe$/i, 2);
                    if (hit) break;
                }
                break;
            case 'qrtool':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'qrtool'), /^qrtool\.exe$/i, 3);
                    if (hit) break;
                }
                break;
            case 'accesschk':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'accesschk'), /^accesschk(?:64)?\.exe$/i, 2)
                        || findExeShallow(path.join(base, 'sysinternals'), /^accesschk(?:64)?\.exe$/i, 2);
                    if (hit) break;
                }
                break;
            case 'gron':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'gron'), /^gron\.exe$/i, 2);
                    if (hit) break;
                }
                break;
            case 'dasel':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'dasel'), /^dasel.*\.exe$/i, 2);
                    if (hit) break;
                }
                break;
            case 'pastel':
                for (const base of toolRoots) {
                    hit = findExeShallow(path.join(base, 'pastel'), /^pastel\.exe$/i, 3);
                    if (hit) break;
                }
                break;
            default:
                break;
        }
    }
    else {
        const altCmds = {
            python: ['python3', 'python'],
            sevenzip: ['7z', '7zz'],
            volatility: ['vol', 'vol.py', 'vol3'],
            ghidra: ['analyzeHeadless'],
            ida: ['idat64', 'idat'],
            whisper: ['whisper-cli', 'whisper'],
            plaso: ['log2timeline.py', 'log2timeline'],
            rizin: ['rizin', 'r2'],
        }[id] || [typeof spec === 'object' ? spec.cmd : id];
        for (const c of altCmds) {
            hit = findOnPath(c);
            if (hit) break;
        }
    }

    autoCache.set(id, hit);
    return hit;
}

/** 安装前后只复查当前工具，避免重复枚举全部模块。 */
export function resolveForensicsTool(spec, cfg = loadForensicsConfig()) {
    const configured = typeof cfg.tools?.[spec.id] === 'string' ? cfg.tools[spec.id].trim() : '';
    const envVal = typeof process.env[spec.env] === 'string' ? process.env[spec.env].trim() : '';
    const cli = process.platform === 'win32' && Object.hasOwn(windowsCli, spec.id) ? windowsCli[spec.id] : null;
    // 已迁移或误选图形版的路径不能挡住后续识别。其他工具保持原有优先级。
    const candidate = value => {
        if (!cli) return value;
        const file = value.replace(/^"(.+)"$/, '$1');
        if (!path.isAbsolute(file)) return '';
        if (cli.fileName.test(path.basename(file))) return firstExisting([file]);
        // Explicit directory settings are common after migrating a portable install.
        // Only accept the known console executables in that directory or its bin/.
        if (/\.(?:exe|bat|cmd|msi)$/i.test(file)) return '';
        return firstExisting([file, path.join(file, 'bin')].flatMap(dir => cli.files.map(name => path.join(dir, name))));
    };
    let source = 'config';
    let resolved = candidate(configured);
    if (!resolved) {
        source = 'env';
        resolved = candidate(envVal);
    }
    if (!resolved) {
        source = 'path';
        for (const file of cli ? cli.files : [spec.cmd]) {
            resolved = candidate(findOnPath(file));
            if (resolved) break;
        }
    }
    if (!resolved) {
        resolved = candidate(autoDetectToolPath(spec, cfg.installRoot));
        source = resolved ? 'auto' : 'unset';
    }
    const found = Boolean(resolved && fs.existsSync(resolved));
    return {
        id: spec.id,
        label: spec.label,
        category: spec.category,
        domain: spec.domain || 'forensics',
        workspace: spec.workspace || (spec.domain === 'daily' ? 'chat' : 'work'),
        tier: spec.tier,
        env: spec.env,
        cmd: spec.cmd,
        hint: spec.hint,
        installHint: spec.installHint,
        downloadUrl: spec.downloadUrl,
        downloadLabel: spec.downloadLabel,
        configured,
        path: resolved,
        source,
        found,
        stale: Boolean(configured && (source !== 'config' || !found)),
    };
}

export function resolveForensicsTools(cfgOverride) {
    const cfg = cfgOverride ?? loadForensicsConfig();
    return FORENSICS_TOOLS.map(spec => resolveForensicsTool(spec, cfg));
}

/** 按业务域（forensics / security / daily）获取工具状态与缺失项官方下载清单 */
export function resolveDomainTools(domain, cfgOverride) {
    const all = resolveForensicsTools(cfgOverride);
    const list = domain ? all.filter(t => t.domain === domain) : all;
    const ready = list.filter(t => t.found);
    const missing = list
        .filter(t => !t.found)
        .sort((a, b) => (a.tier === 'core' ? 0 : 1) - (b.tier === 'core' ? 0 : 1));
    return {
        domain: domain || 'all',
        tools: list,
        readyCount: ready.length,
        totalCount: list.length,
        missingTools: missing.map(t => ({
            id: t.id,
            label: t.label,
            category: t.category,
            domain: t.domain,
            workspace: t.workspace,
            tier: t.tier,
            hint: t.hint,
            installHint: t.installHint,
            downloadUrl: t.downloadUrl,
            downloadLabel: t.downloadLabel,
        })),
    };
}

const STRINGS_PY = `import sys, re

def main():
    args = sys.argv[1:]
    min_len = 4
    enc = 'ascii'
    show_off = False
    files = []
    i = 0
    while i < len(args):
        a = args[i]
        if a in ('-a', '-', '--all'):
            i += 1
        elif a == '-n' and i + 1 < len(args):
            try: min_len = max(1, int(args[i + 1]))
            except Exception: pass
            i += 2
        elif a.startswith('-n') and a[2:].isdigit():
            min_len = max(1, int(a[2:]))
            i += 1
        elif len(a) > 1 and a[0] == '-' and a[1:].isdigit():
            min_len = max(1, int(a[1:]))
            i += 1
        elif a == '-t' and i + 1 < len(args):
            show_off = True
            i += 2
        elif a.startswith('-t'):
            show_off = True
            i += 1
        elif a == '-e' and i + 1 < len(args):
            if args[i + 1] in ('l', 'L'): enc = 'utf16le'
            i += 2
        elif a in ('-el', '-eL'):
            enc = 'utf16le'
            i += 1
        elif a.startswith('-'):
            i += 1
        else:
            files.append(a)
            i += 1

    pat = re.compile((b'(?:[\\\\x20-\\\\x7e\\\\t]\\\\x00){%d,}' if enc == 'utf16le' else b'[\\\\x20-\\\\x7e\\\\t]{%d,}') % min_len)
    out = sys.stdout

    def scan_bytes(data):
        for m in pat.finditer(data):
            s = m.group(0).decode('utf-16le' if enc == 'utf16le' else 'latin1', 'ignore')
            if show_off:
                out.write(f'{m.start():7x} {s}\\n')
            else:
                out.write(s + '\\n')

    try:
        if not files:
            scan_bytes(sys.stdin.buffer.read())
        else:
            for fp in files:
                try:
                    with open(fp, 'rb') as f:
                        scan_bytes(f.read())
                except OSError as e:
                    sys.stderr.write(f'strings: {fp}: {e}\\n')
    except BrokenPipeError:
        pass

if __name__ == '__main__':
    main()
`;

let shimsReadyDir = '';
function ensureWinCliShims() {
    if (process.platform !== 'win32')
        return '';
    if (shimsReadyDir && fs.existsSync(shimsReadyDir))
        return shimsReadyDir;
    try {
        const dir = path.join(PATHS.home, 'shims');
        fs.mkdirSync(dir, { recursive: true });
        const pyScript = path.join(dir, '_solo_strings.py');
        const bashShim = path.join(dir, 'strings');
        const cmdShim = path.join(dir, 'strings.cmd');
        if (!fs.existsSync(pyScript))
            fs.writeFileSync(pyScript, STRINGS_PY, 'utf8');
        const pyPosix = pyScript.split(path.sep).join('/');
        if (!fs.existsSync(bashShim))
            fs.writeFileSync(bashShim, `#!/usr/bin/env bash\nexec python "${pyPosix}" "$@"\n`, 'utf8');
        if (!fs.existsSync(cmdShim))
            fs.writeFileSync(cmdShim, `@echo off\r\npython "%~dp0_solo_strings.py" %*\r\n`, 'utf8');
        shimsReadyDir = dir;
        return dir;
    }
    catch {
        return '';
    }
}

/** 注入给本机 Shell 命令的环境变量（$SOLO_TOOL_* + 自动把已装 SoloTools 目录与兼容 shim 并入 PATH） */
export function forensicsToolEnv(cfgOverride) {
    const cfg = cfgOverride ?? loadForensicsConfig();
    const mountsFile = forensicsMountsFile();
    const env = {
        SOLO_MOUNTS_FILE: mountsFile,
        SOLO_FORENSICS_CROSS_DB: forensicsCrossDbFile(),
    };
    if (cfg.installRoot && !process.env.DOTNET_ROOT) {
        const portableDotnet = path.join(cfg.installRoot, 'dotnet');
        const dotnetExe = path.join(portableDotnet, process.platform === 'win32' ? 'dotnet.exe' : 'dotnet');
        try {
            if (fs.existsSync(dotnetExe)) env.DOTNET_ROOT = portableDotnet;
        } catch { }
    }
    const extraPathDirs = [];
    for (const t of resolveForensicsTools(cfg)) {
        if (t.found && t.path) {
            env[t.env] = t.path;
            const binDir = path.dirname(t.path);
            if (binDir)
                extraPathDirs.push(binDir);
            if (t.id === 'tesseract' && !process.env.TESSDATA_PREFIX && binDir) {
                const td = path.join(binDir, 'tessdata');
                try {
                    if (fs.existsSync(td)) {
                        const hasValidModel = fs.readdirSync(td).some(fn => fn.endsWith('.traineddata') && (fs.statSync(path.join(td, fn)).size > 65_536));
                        if (hasValidModel)
                            env.TESSDATA_PREFIX = td.replace(/\\/g, '/');
                    }
                }
                catch { }
            }
        }
    }
    if (process.platform === 'win32' && !findOnPath('strings')) {
        const shimDir = ensureWinCliShims();
        if (shimDir)
            extraPathDirs.push(shimDir);
    }
    if (extraPathDirs.length) {
        const isW = process.platform === 'win32';
        const pathKey = Object.keys(process.env).find(k => k.toLowerCase() === 'path') || 'PATH';
        const baseRaw = process.env[pathKey] || process.env.PATH || process.env.Path || '';
        const baseParts = baseRaw.split(path.delimiter).map(s => s.trim()).filter(Boolean);
        const seen = new Set(baseParts.map(p => (isW ? path.resolve(p).toLowerCase() : path.resolve(p))));
        for (const d of extraPathDirs) {
            try {
                const norm = isW ? path.resolve(d).toLowerCase() : path.resolve(d);
                if (!seen.has(norm)) {
                    seen.add(norm);
                    baseParts.push(d);
                }
            }
            catch { }
        }
        const mergedPath = baseParts.join(path.delimiter);
        env.PATH = mergedPath;
        if (pathKey !== 'PATH')
            env[pathKey] = mergedPath;
    }
    return env;
}

/** 带 10 秒缓存的本机工具环境变量快照（供 LocalHost 执行命令时零开销注入 $SOLO_TOOL_*） */
export function cachedToolEnv() {
    const now = Date.now();
    if (envCache && now - envCacheAt < 10_000)
        return envCache;
    try {
        envCache = forensicsToolEnv();
        envCacheAt = now;
        return envCache;
    }
    catch {
        return {};
    }
}

/** 从火眼 GoldenEyes 的 master.db 只读发现已有案件目录（跨机器通用，读取 %APPDATA%\GoldenEyes\master.db） */
export function discoverGoldenEyesCaseDirs() {
    const out = [];
    if (process.platform !== 'win32' || !process.env.APPDATA)
        return { masterDbPath: '', caseDirs: [] };
    const masterDbPath = path.join(process.env.APPDATA, 'GoldenEyes', 'master.db');
    if (!fs.existsSync(masterDbPath))
        return { masterDbPath: '', caseDirs: [] };
    try {
        const db = new DatabaseSync(masterDbPath, { readOnly: true });
        try {
            const rows = db.prepare('SELECT location FROM "case" WHERE location IS NOT NULL AND location != \'\' LIMIT 60').all();
            const seen = new Set();
            for (const r of rows) {
                const raw = String(r.location || '').trim();
                if (!raw) continue;
                // 如果 location 是 <root>\<case>\cache\<timestamp>，优先取实际存在的案件目录或非盘符根的上层目录
                const parent2 = path.dirname(path.dirname(raw));
                const candidates = [raw, parent2].filter(c => {
                    const norm = path.resolve(c);
                    return norm !== path.parse(norm).root;
                });
                for (const c of candidates) {
                    const norm = path.resolve(c);
                    const key = norm.toLowerCase();
                    if (!seen.has(key) && fs.existsSync(norm) && fs.statSync(norm).isDirectory()) {
                        seen.add(key);
                        out.push(norm);
                        break;
                    }
                }
            }
        }
        finally {
            db.close();
        }
    }
    catch { }
    return { masterDbPath, caseDirs: out };
}

/** 自动发现本机默认检材扫描目录（已配置目录 + 火眼挂载目录 + 火眼案件目录 + 通用取证目录） */
export function discoverDefaultCaseDirs(cfgOverride) {
    const cfg = cfgOverride ?? loadForensicsConfig();
    const out = [];
    const seen = new Set();
    const add = (dir, source) => {
        if (!dir) return;
        const abs = path.resolve(dir);
        const key = process.platform === 'win32' ? abs.toLowerCase() : abs;
        if (seen.has(key)) return;
        try {
            if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory())
                return;
        }
        catch { return; }
        seen.add(key);
        out.push({ path: abs, source });
    };

    for (const d of cfg.indexDirs)
        add(d, 'config');

    if (process.platform === 'win32') {
        add('C:\\hlnet', 'goldeneyes-mount');
        for (const d of existingWinDrives()) {
            add(`${d}\\forensic`, 'auto-dir');
            add(`${d}\\forensics`, 'auto-dir');
            add(`${d}\\DFIR`, 'auto-dir');
        }
        const ge = discoverGoldenEyesCaseDirs();
        for (const c of ge.caseDirs)
            add(c, 'goldeneyes-db');
    }
    else {
        add(path.join(os.homedir(), 'forensics'), 'auto-dir');
        add(path.join(os.homedir(), 'DFIR'), 'auto-dir');
    }
    return out;
}

/** 一键自动探测并写入本机 ~/.solo/forensics-tools.json（不覆盖用户已手动配置的有效路径） */
export function autoDetectAndSaveForensics() {
    clearToolPathCache();
    const cur = loadForensicsConfig();
    const resolved = resolveForensicsTools(cur);
    const nextTools = { ...cur.tools };
    const addedTools = [];
    for (const t of resolved) {
        const curValid = t.source === 'config' && t.found;
        if (!curValid && t.found && t.path) {
            nextTools[t.id] = t.path;
            addedTools.push({ id: t.id, label: t.label, path: t.path, source: t.source });
        }
    }
    const discoveredDirs = discoverDefaultCaseDirs(cur);
    const curDirSet = new Set(cur.indexDirs.map(d => (process.platform === 'win32' ? path.resolve(d).toLowerCase() : path.resolve(d))));
    const nextDirs = [...cur.indexDirs];
    const addedDirs = [];
    for (const item of discoveredDirs) {
        const key = process.platform === 'win32' ? item.path.toLowerCase() : item.path;
        if (!curDirSet.has(key)) {
            curDirSet.add(key);
            nextDirs.push(item.path);
            addedDirs.push(item);
        }
    }
    const saved = saveForensicsConfig({ tools: nextTools, indexDirs: nextDirs });
    clearToolPathCache();
    return {
        addedTools,
        addedDirs,
        config: saved,
        tools: resolveForensicsTools(saved),
    };
}

function detectDokanDrivers() {
    if (process.platform !== 'win32')
        return { ready: false, drivers: [] };
    const dir = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'drivers');
    try {
        const hits = fs.readdirSync(dir).filter(f => /^dokan\d*\.sys$/i.test(f)).map(f => path.join(dir, f));
        return { ready: hits.length > 0, drivers: hits };
    }
    catch {
        return { ready: false, drivers: [] };
    }
}

function detectForensicDesktop() {
    if (process.platform !== 'win32')
        return '';
    const drives = existingWinDrives();
    const pfDirs = [...new Set([process.env.ProgramFiles, ...drives.map(d => `${d}\\Program Files`)].filter(Boolean))];
    return firstExisting(pfDirs.map(pf => path.join(pf, 'Honglian', 'ForensicDesktop', 'HLForensicDesktop.exe')));
}

function detectMyosMcp(cfg) {
    const configured = typeof cfg?.ecosystem?.myosMcpPath === 'string' ? cfg.ecosystem.myosMcpPath.trim() : '';
    const envPath = process.env.SOLO_MYOS_MCP || '';
    let resolved = configured || envPath || findOnPath('myos_mcp_server.exe') || '';
    if (!resolved && process.platform === 'win32') {
        const drives = existingWinDrives();
        const pfDirs = [...new Set([process.env.ProgramFiles, process.env['ProgramFiles(x86)'], ...drives.map(d => `${d}\\Program Files`)].filter(Boolean))];
        for (const pf of pfDirs) {
            resolved = matchSubdirFile(pf, /^Meiya|^MYOS/i, ['myos_mcp_server.exe', path.join('mcp', 'myos_mcp_server.exe')]);
            if (resolved) break;
        }
    }
    return {
        configured,
        path: resolved,
        available: Boolean(resolved && fs.existsSync(resolved)),
    };
}

function detectWorkBuddyXingrui(cfg) {
    const customFile = typeof cfg?.ecosystem?.workbuddyMcpPath === 'string' ? cfg.ecosystem.workbuddyMcpPath.trim() : '';
    const candidates = [
        customFile,
        path.join(os.homedir(), '.workbuddy', '.mcp.json'),
        path.join(os.homedir(), '.workbuddy', 'connectors', 'default', 'mcp.json'),
    ].filter(Boolean);
    const existingFiles = candidates.filter(f => {
        try { return fs.existsSync(f) && fs.statSync(f).isFile(); }
        catch { return false; }
    });
    const connectors = [];
    const disabledForensics = [];
    let totalConnectors = 0;
    let enabledConnectors = 0;
    const forensicsRe = /xingrui|星睿|qzos|forensic|dfir|goldeneyes|myos/i;

    for (const file of existingFiles) {
        try {
            const j = JSON.parse(fs.readFileSync(file, 'utf8'));
            const servers = j?.mcpServers ?? j?.servers ?? j ?? {};
            if (!servers || typeof servers !== 'object')
                continue;
            for (const [name, entry] of Object.entries(servers)) {
                if (!entry || typeof entry !== 'object')
                    continue;
                totalConnectors++;
                const enabled = entry.disabled !== true && entry.enabled !== false;
                if (enabled)
                    enabledConnectors++;
                if (forensicsRe.test(name)) {
                    if (enabled)
                        connectors.push(name);
                    else
                        disabledForensics.push(name);
                }
            }
        }
        catch { }
    }
    return {
        installed: existingFiles.length > 0 || fs.existsSync(path.join(os.homedir(), '.workbuddy')),
        configFile: existingFiles[0] || '',
        totalConnectors,
        enabledConnectors,
        connectors: [...new Set(connectors)],
        disabledForensics: [...new Set(disabledForensics)],
    };
}

/** 探测本机外部取证生态（弘连火眼/取证大师、Dokan+LovelyCarve 镜像挂载、WSL、美亚 MYOS、WorkBuddy/星睿） */
export function detectForensicsEcosystem(cfgOverride) {
    const cfg = cfgOverride ?? loadForensicsConfig();
    const tools = resolveForensicsTools(cfg);
    const gesPath = tools.find(t => t.id === 'ges')?.path || '';
    const lovelyCarveTool = tools.find(t => t.id === 'lovelycarve');
    const hlnetDir = process.platform === 'win32' ? 'C:\\hlnet' : '';
    let hlnetMounts = [];
    if (hlnetDir && fs.existsSync(hlnetDir)) {
        try {
            hlnetMounts = fs.readdirSync(hlnetDir, { withFileTypes: true })
                .filter(d => d.isDirectory())
                .map(d => path.join(hlnetDir, d.name))
                .slice(0, 40);
        }
        catch { }
    }
    const geDb = discoverGoldenEyesCaseDirs();
    const forensicDesktopPath = detectForensicDesktop();
    const dokan = detectDokanDrivers();
    const wslPath = process.platform === 'win32' ? findOnPath('wsl.exe') : '/bin/sh';
    const myos = detectMyosMcp(cfg);
    const xingrui = detectWorkBuddyXingrui(cfg);
    const mounts = readJSON(forensicsMountsFile(), []);
    const activeMounts = Array.isArray(mounts) ? mounts.filter(m => m?.mountPoint && fs.existsSync(m.mountPoint)) : [];

    const items = [
        {
            id: 'goldeneyes',
            label: '弘连火眼 / 取证大师',
            status: (gesPath || hlnetMounts.length || forensicDesktopPath) ? 'ok' : 'optional',
            summary: [
                hlnetMounts.length ? `C:\\hlnet 只读挂载 ${hlnetMounts.length} 个` : null,
                gesPath ? 'ges CLI 就绪' : null,
                forensicDesktopPath ? '弘连取证大师已安装' : null,
                geDb.caseDirs.length ? `发现 ${geDb.caseDirs.length} 个火眼案件目录` : null,
            ].filter(Boolean).join(' · ') || '未检测到火眼/弘连软件（如不使用可忽略）',
            guide: '安装弘连火眼 GoldenEyes V4 或取证大师后自动识别 ges.exe、C:\\hlnet 只读挂载目录与 master.db 案件路径。',
            downloadUrl: ECOSYSTEM_DOWNLOADS.goldeneyes.url,
            downloadLabel: ECOSYSTEM_DOWNLOADS.goldeneyes.label,
        },
        {
            id: 'mount',
            label: '磁盘镜像只读挂载（Dokan + LovelyCarve）',
            status: (dokan.ready && lovelyCarveTool?.found) ? 'ok' : (dokan.ready || lovelyCarveTool?.found) ? 'partial' : 'optional',
            summary: [
                dokan.ready ? `Dokan 驱动就绪（${dokan.drivers.map(d => path.basename(d)).join(' / ')}）` : '未检测到 Dokan 虚拟盘驱动',
                lovelyCarveTool?.found ? 'LovelyCarve CLI 就绪' : '未配置 lovelycarve-cli.exe',
                `当前活跃盘符挂载 ${activeMounts.length} 个`,
            ].join(' · '),
            guide: '同时满足「安装 Dokan 驱动」+「在下方配置 lovelycarve-cli.exe」即可一键把 E01/DD/VMDK/VHDX 挂为只读盘符；未配置时仍可直接使用 JANUS 内置 Disk 工具免挂载读取。',
            downloadUrl: dokan.ready ? ECOSYSTEM_DOWNLOADS.lovelycarve.url : ECOSYSTEM_DOWNLOADS.dokan.url,
            downloadLabel: dokan.ready ? ECOSYSTEM_DOWNLOADS.lovelycarve.label : ECOSYSTEM_DOWNLOADS.dokan.label,
        },
        {
            id: 'wsl',
            label: 'WSL / Linux 取证子系统',
            status: wslPath ? 'ok' : 'missing',
            summary: wslPath ? (process.platform === 'win32' ? `已检测到 WSL（${wslPath}）` : '原生 POSIX 环境就绪') : '未检测到 WSL（部分 Linux 取证脚本与镜像工具受限）',
            guide: 'Windows 下建议启用 WSL（命令行运行 wsl --install）以获得 Sleuth Kit / binwalk / strings / yara 等完整 Linux 取证环境。',
            downloadUrl: ECOSYSTEM_DOWNLOADS.wsl.url,
            downloadLabel: ECOSYSTEM_DOWNLOADS.wsl.label,
        },
        {
            id: 'myos',
            label: '美亚 MYOS MCP（可选）',
            status: myos.available ? 'ok' : 'optional',
            summary: myos.available ? `已就绪：${myos.path}` : '未安装/未配置（仅使用美亚超级取证大师时需要）',
            guide: '若本机安装了美亚超级取证大师，点右侧「指定路径」选择 myos_mcp_server.exe（或设置环境变量 $SOLO_MYOS_MCP）即可检测。使用弘连火眼的用户无需配置。',
            downloadUrl: ECOSYSTEM_DOWNLOADS.myos.url,
            downloadLabel: ECOSYSTEM_DOWNLOADS.myos.label,
            configurableKey: 'myosMcpPath',
            configuredValue: myos.configured,
        },
        {
            id: 'xingrui',
            label: '星睿 / WorkBuddy MCP（可选）',
            status: xingrui.connectors.length ? 'ok' : xingrui.installed ? 'partial' : 'optional',
            summary: xingrui.connectors.length
                ? `已启用 ${xingrui.connectors.length} 个取证连接器：${xingrui.connectors.join('、')}`
                : xingrui.installed
                    ? `已检测到 WorkBuddy 配置（共 ${xingrui.totalConnectors} 个连接器，已启用 ${xingrui.enabledConnectors} 个，其中取证连接器 0 个）`
                    : '未检测到 ~/.workbuddy MCP 配置（如不使用星睿/WorkBuddy 可忽略）',
            guide: '需在 WorkBuddy 中启用星睿/取证类 MCP 连接器（或在 ~/.workbuddy/.mcp.json 配置 xingrui/qzos/forensic 服务），JANUS 会自动识别。',
            downloadUrl: ECOSYSTEM_DOWNLOADS.workbuddy.url,
            downloadLabel: ECOSYSTEM_DOWNLOADS.workbuddy.label,
        },
    ];

    return {
        goldenEyes: {
            gesPath,
            hlnetDir: hlnetMounts.length ? hlnetDir : '',
            mountCount: hlnetMounts.length,
            mounts: hlnetMounts,
            forensicDesktopPath,
            masterDbPath: geDb.masterDbPath,
            caseDirs: geDb.caseDirs,
        },
        dokan,
        lovelyCarve: {
            ready: Boolean(lovelyCarveTool?.found),
            path: lovelyCarveTool?.path || '',
        },
        wsl: {
            available: Boolean(wslPath),
            path: wslPath,
        },
        myos,
        xingrui,
        imageMounts: activeMounts,
        items,
    };
}
