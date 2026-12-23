// 2.34.0–2.36.0：本机融合环境驾驶舱（/env · /muteki）
// Windows 120+ 工具链 × WSL2 联合工具与路径互转 × 逆向/调试 MCP 一键桥接 × Muteki/Harness 编排与校验
import { call } from './api.js';
import { clear, h } from './dom.js';
import { copyText, errorToast, openDialog, toast } from './ui.js';

const TABS = [
    ['overview', '总览 · 硬件 · MCP'],
    ['windows', 'Windows 工具链'],
    ['wsl', 'WSL2 · 代理 · 路径'],
    ['muteki', '编排 · Muteki · Harness'],
];

const HANDOFF_DOMAINS = [
    ['fusion', '跨域融合（fusion）'],
    ['attack-defense', '攻防安全（attack-defense）'],
    ['forensics', '数字取证（forensics）'],
    ['incident-response', '应急响应（incident-response）'],
    ['programming', '工程编程（programming）'],
];

function badge(text, tone = '') {
    const palette = {
        ok: ['#3fb950', '#3fb950'],
        warn: ['#d29922', '#ffa657'],
        bad: ['#f85149', '#ff7b72'],
        info: ['#58a6ff', '#79c0ff'],
    };
    const [border, color] = palette[tone] || ['var(--border, #30363d)', 'var(--fg-muted, #8b949e)'];
    return h('span', {
        style: `display:inline-flex;align-items:center;padding:1px 7px;border-radius:999px;font-size:11px;border:1px solid ${border};color:${color};background:rgba(127,127,127,.08);white-space:nowrap`,
    }, text);
}

function kpi(label, value, sub = '') {
    return h('div', {
        style: 'padding:9px 11px;border-radius:8px;border:1px solid var(--border, #30363d);background:rgba(127,127,127,.05);min-width:110px;flex:1 1 130px',
    },
    h('div', { style: 'font-size:11px;color:var(--fg-muted, #8b949e)' }, label),
    h('div', { style: 'font-size:18px;font-weight:600;margin-top:2px' }, String(value)),
    sub ? h('div', { style: 'font-size:10.5px;color:var(--fg-muted, #8b949e);margin-top:1px' }, sub) : null);
}

export function openEnvCockpitModal(initialTab = 'overview', { fillComposer } = {}) {
    let tab = TABS.some(([id]) => id === initialTab) ? initialTab : 'overview';
    let snap = null;
    let busy = false;
    let winDomain = 'all';
    let winOnlyMissing = false;
    let winQuery = '';
    let pathInput = '';
    let pathResult = null;
    let handoffDomain = 'fusion';
    let handoffGoal = '完成当前授权任务并保留 SHA-256 证据链与独立复核记录';
    let handoffParallelism = 4;
    let handoffJson = '';
    let handoffValidation = null;
    let closeModal = null;
    const urlDrafts = new Map();

    const tabBar = h('div', { style: 'display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin:6px 0 12px;border-bottom:1px solid var(--border, #30363d);padding-bottom:8px' });
    const panel = h('div', { style: 'max-height:66vh;overflow:auto;padding-right:2px;display:flex;flex-direction:column;gap:10px' });
    const root = h('div', { style: 'display:flex;flex-direction:column;gap:4px;min-width:min(840px, 88vw)' }, tabBar, panel);

    async function load(refreshWsl = false) {
        busy = true;
        render();
        try {
            snap = await call('envCockpit.snapshot', { refreshWsl });
            if (refreshWsl)
                toast(snap?.wsl?.tools?.length ? `WSL 探测已更新：发现 ${snap.wsl.tools.length} 个 Linux 工具` : '已刷新环境状态', 'ok');
        }
        catch (e) { errorToast(e); }
        finally {
            busy = false;
            render();
        }
    }

    async function wireMcp(entry) {
        if (!entry?.suggestedConfig)
            return toast('未检测到可用配置，请先点击「刷新 WSL 探测」或启动本地服务', 'warn');
        const cfg = entry.editableUrl
            ? { ...entry.suggestedConfig, url: (urlDrafts.get(entry.id) ?? entry.suggestedConfig.url).trim() }
            : entry.suggestedConfig;
        try {
            await call('envCockpit.wireMcp', { name: entry.id, config: cfg });
            toast(`已写入并重载 MCP：${entry.id}`, 'ok');
            await load(false);
        }
        catch (e) { errorToast(e); }
    }

    async function refreshCaps() {
        busy = true;
        render();
        try {
            await call('envCockpit.refreshCapabilities');
            toast('已刷新本机能力融合快照（local-capabilities.json）', 'ok');
            await load(false);
        }
        catch (e) {
            errorToast(e);
            busy = false;
            render();
        }
    }

    async function generateHandoff() {
        try {
            const res = await call('envCockpit.mutekiHandoff', {
                domain: handoffDomain,
                goal: handoffGoal,
                parallelism: Number(handoffParallelism) || 4,
            });
            handoffJson = JSON.stringify(res.manifest, null, 2);
            handoffValidation = res.validation;
            render();
        }
        catch (e) { errorToast(e); }
    }

    async function validateCurrentHandoff() {
        if (!handoffJson.trim())
            return toast('请先生成或粘贴 handoff JSON', 'warn');
        try {
            handoffValidation = await call('envCockpit.validateHandoff', { manifest: handoffJson });
            render();
        }
        catch (e) { errorToast(e); }
    }

    function renderOverview() {
        if (!snap) {
            clear(panel, h('div', { style: 'font-size:12px;color:var(--fg-muted, #8b949e)' }, '正在读取本机融合环境快照…'));
            return;
        }
        const win = snap.windows || { ready: 0, total: 0, domains: [] };
        const wsl = snap.wsl || {};
        const muteki = snap.muteki || {};
        const scoreTone = snap.readinessScore >= 80 ? 'ok' : snap.readinessScore >= 55 ? 'info' : 'warn';

        const topBar = h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;align-items:center' },
            kpi('环境就绪分', `${snap.readinessScore}/100`, `${snap.platform} · ${snap.arch} · Node ${snap.nodeVersion}`),
            kpi('Windows 工具链', `${win.ready}/${win.total}`, '已自动注入 Bash PATH'),
            kpi('WSL2 联合工具', wsl.available ? `${wsl.tools?.length || 0} 项` : '未检测到', wsl.available ? `${wsl.defaultDistro} (${wsl.state || 'cached'})${wsl.localBinCount != null ? ` · ~/.local/bin ${wsl.localBinCount}` : ''}` : '不主动冷启'),
            kpi('内置 MCP / 编排', `${(snap.builtinMcps || []).filter(m => m.enabled).length}/${(snap.builtinMcps || []).length}`, muteki.available ? 'Muteki 控制面在线' : muteki.configured ? 'Muteki 已配置（离线）' : '本机融合模式就绪'),
        );

        const actions = h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;align-items:center' },
            h('button', { class: 'btn primary sm', disabled: busy, onClick: () => void load(true) }, busy ? '探测中…' : '刷新 WSL 探测（含 ~/.local/bin）'),
            h('button', { class: 'btn sm', disabled: busy, onClick: () => void load(false) }, '刷新端口与工具'),
            h('button', { class: 'btn sm', disabled: busy, onClick: () => { tab = 'muteki'; render(); } }, '打开 Muteki / Harness 编排'),
            badge(`综合状态 ${snap.readinessScore >= 80 ? '高就绪' : '可增强'}`, scoreTone),
        );

        const mcpCards = (snap.reverseMcps || []).map(entry => {
            const stTone = entry.status === 'live' || entry.status === 'ready' ? 'ok'
                : entry.status === 'installed_idle' || entry.status === 'needs_refresh' ? 'warn' : '';
            const urlVal = urlDrafts.get(entry.id) ?? entry.suggestedConfig?.url ?? '';
            return h('div', {
                style: 'padding:10px;border-radius:8px;border:1px solid var(--border, #30363d);background:rgba(127,127,127,.04);display:flex;flex-direction:column;gap:6px;font-size:12px',
            },
            h('div', { style: 'display:flex;gap:6px;align-items:center;flex-wrap:wrap' },
                h('strong', null, entry.label),
                badge(entry.statusLabel, stTone),
                entry.configured ? badge('已在 JANUS 配置', 'info') : null,
                h('span', { style: 'margin-left:auto' }),
                h('button', {
                    class: `btn sm ${entry.status === 'live' || entry.status === 'ready' ? 'primary' : ''}`,
                    disabled: busy || !entry.suggestedConfig,
                    onClick: () => void wireMcp(entry),
                }, entry.configured ? '更新接入配置' : '一键接入 MCP'),
            ),
            h('div', { style: 'font-size:11px;color:var(--fg-muted, #8b949e)' }, entry.detail),
            h('div', { style: 'font-size:11px;color:var(--fg-muted, #8b949e)' }, entry.hint),
            entry.editableUrl ? h('div', { style: 'display:flex;gap:6px;align-items:center;flex-wrap:wrap' },
                h('span', { style: 'font-size:11px;color:var(--fg-muted, #8b949e)' }, '本机回环地址：'),
                h('input', {
                    class: 'input',
                    value: urlVal,
                    style: 'flex:1 1 240px;font-size:11.5px;padding:4px 8px',
                    onInput: (e) => { urlDrafts.set(entry.id, e.target.value); },
                })) : entry.suggestedConfig ? h('code', { style: 'font-size:11px;color:var(--fg-muted, #8b949e)' },
                `${entry.suggestedConfig.command} ${(entry.suggestedConfig.args || []).join(' ')}`) : null);
        });

        const domainSummary = h('div', { style: 'display:grid;grid-template-columns:repeat(auto-fill,minmax(175px,1fr));gap:6px' },
            ...(win.domains || []).map(d => h('button', {
                type: 'button',
                style: 'text-align:left;padding:8px 10px;border-radius:8px;border:1px solid var(--border, #30363d);background:rgba(127,127,127,.04);cursor:pointer;color:inherit',
                onClick: () => { winDomain = d.id; tab = 'windows'; render(); },
            },
            h('div', { style: 'font-size:11.5px;font-weight:600' }, d.label),
            h('div', { style: 'font-size:11px;color:var(--fg-muted, #8b949e);margin-top:2px' }, `就绪 ${d.ready} / ${d.total}`))));

        const gpu = snap.gpu || { available: false };
        const gpuCard = gpu.available && gpu.primary
            ? h('div', { style: 'padding:9px 11px;border-radius:8px;border:1px solid var(--border, #30363d);background:rgba(63,185,80,.06);display:flex;flex-direction:column;gap:4px;font-size:12px' },
                h('div', { style: 'display:flex;gap:6px;align-items:center;flex-wrap:wrap' },
                    h('strong', null, `GPU 硬件：${gpu.primary.name}`),
                    badge(`${(gpu.primary.totalMiB / 1024).toFixed(1)} GB 显存（空闲 ${(gpu.primary.freeMiB / 1024).toFixed(1)} GB）`, 'ok'),
                    gpu.primary.driver ? badge(`Driver ${gpu.primary.driver}`) : null,
                    gpu.recommendation?.hashcatGpu ? badge('hashcat GPU 就绪', 'info') : null,
                ),
                h('div', { style: 'font-size:11.5px;color:var(--fg-muted, #8b949e)' },
                    `本地模型建议（Basalt / Strata / Ollama）：${gpu.recommendation?.recommended || ''} — ${gpu.recommendation?.note || ''}`))
            : null;

        clear(panel,
            topBar,
            actions,
            gpuCard,
            h('strong', { style: 'font-size:12.5px' }, '本机逆向与调试 MCP 一键桥接（仅限 127.0.0.1 回环 / WSL stdio）'),
            ...mcpCards,
            h('strong', { style: 'font-size:12.5px;margin-top:2px' }, '四大场景工具就绪概览（点击直达明细）'),
            domainSummary,
        );
    }

    function renderWindows() {
        if (!snap) return;
        const domains = snap.windows?.domains || [];
        const listEl = h('div', { style: 'display:flex;flex-direction:column;gap:6px' });
        const countEl = h('span', { style: 'font-size:11px;color:var(--fg-muted, #8b949e)' });

        const renderList = () => {
            const allItems = domains.flatMap(d => d.items.map(it => ({ ...it, domainId: d.id, domainLabel: d.label })));
            const filtered = allItems.filter(it => {
                if (winDomain !== 'all' && it.domainId !== winDomain) return false;
                if (winOnlyMissing && it.found) return false;
                if (!winQuery) return true;
                return `${it.id} ${it.label} ${it.path} ${it.hint}`.toLowerCase().includes(winQuery);
            });
            countEl.textContent = `显示 ${Math.min(filtered.length, 100)} / ${filtered.length}`;
            const rows = filtered.slice(0, 100).map(it => h('div', {
                style: 'padding:7px 9px;border-radius:7px;border:1px solid var(--border, #30363d);background:rgba(127,127,127,.03);display:flex;flex-direction:column;gap:3px;font-size:12px',
            },
            h('div', { style: 'display:flex;gap:6px;align-items:center;flex-wrap:wrap' },
                badge(it.found ? '已就绪' : '未安装', it.found ? 'ok' : 'warn'),
                h('strong', null, it.label),
                badge(it.domainLabel),
                it.path ? h('button', { class: 'btn sm', style: 'margin-left:auto', onClick: () => void copyText(it.path) }, '复制路径') : null,
            ),
            h('div', { style: 'font-size:11px;color:var(--fg-muted, #8b949e);word-break:break-all' }, it.found ? it.path : (it.installHint || it.hint))));
            clear(listEl, ...(rows.length ? rows : [h('div', { style: 'font-size:12px;color:var(--fg-muted, #8b949e)' }, '当前筛选条件下无匹配工具。')]));
        };

        const select = h('select', {
            class: 'input',
            style: 'width:auto;min-width:170px',
            onChange: (e) => { winDomain = e.target.value; renderList(); },
        },
        h('option', { value: 'all', selected: winDomain === 'all' }, `全部分类 (${snap.windows?.total || 0})`),
        ...domains.map(d => h('option', { value: d.id, selected: winDomain === d.id }, `${d.label} (${d.ready}/${d.total})`)));

        const searchInput = h('input', {
            class: 'input',
            value: winQuery,
            placeholder: '搜索工具名 / 路径 / 用途…',
            style: 'flex:1 1 200px',
            onInput: (e) => { winQuery = e.target.value.trim().toLowerCase(); renderList(); },
        });
        const missToggle = h('label', { style: 'display:inline-flex;align-items:center;gap:5px;font-size:12px;cursor:pointer' },
            h('input', { type: 'checkbox', checked: winOnlyMissing, onChange: (e) => { winOnlyMissing = e.target.checked; renderList(); } }),
            '仅看未安装');

        renderList();
        clear(panel,
            h('div', { style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap' }, select, searchInput, missToggle, countEl),
            listEl,
        );
    }

    function renderWsl() {
        if (!snap) return;
        const wsl = snap.wsl || {};
        const convOut = h('div', { style: 'display:flex;flex-direction:column;gap:5px;font-size:12px' });
        const paintConv = () => {
            if (!pathResult || pathResult.kind === 'empty') {
                clear(convOut, h('div', { style: 'font-size:11px;color:var(--fg-muted, #8b949e)' }, '输入任意 Windows 盘符路径（如 D:\\tmp\\a.elf）、/mnt/d/... 或 \\\\wsl.localhost\\... 实时互转。'));
                return;
            }
            clear(convOut,
                h('div', { style: 'display:flex;gap:6px;align-items:center;flex-wrap:wrap;padding:6px 8px;border-radius:6px;border:1px solid var(--border, #30363d)' },
                    badge(pathResult.kind, 'info'),
                    h('code', { style: 'flex:1;word-break:break-all;font-size:11.5px' }, pathResult.converted),
                    h('button', { class: 'btn sm primary', onClick: () => void copyText(pathResult.converted) }, '复制转换结果'),
                    pathResult.wslPath && pathResult.wslPath !== pathResult.converted
                        ? h('button', { class: 'btn sm', onClick: () => void copyText(pathResult.wslPath) }, '复制 Linux 路径') : null,
                ));
        };

        const runConvert = async (val) => {
            pathInput = val;
            try {
                pathResult = await call('envCockpit.convertPath', { input: val, distro: wsl.defaultDistro || 'Ubuntu-24.04' });
            }
            catch { pathResult = null; }
            paintConv();
        };

        const converterBox = h('div', { style: 'padding:10px;border-radius:8px;border:1px solid var(--border, #30363d);background:rgba(127,127,127,.04);display:flex;flex-direction:column;gap:6px' },
            h('strong', { style: 'font-size:12px' }, 'Windows ↔ WSL 实时路径互转器'),
            h('input', {
                class: 'input',
                value: pathInput,
                placeholder: '粘贴 D:\\tmp\\chal.elf 或 /mnt/d/tmp/chal.elf 或 \\\\wsl.localhost\\Ubuntu-24.04\\...',
                onInput: (e) => { void runConvert(e.target.value); },
            }),
            convOut,
        );
        paintConv();

        const wslTools = Array.isArray(wsl.tools) ? wsl.tools : [];
        const toolChips = h('div', { style: 'display:flex;gap:5px;flex-wrap:wrap' },
            ...(wslTools.length
                ? wslTools.map(t => {
                    const p = wsl.toolPaths?.[t] || '';
                    const isLocal = /\/\.local\/bin\//.test(p);
                    return badge(isLocal ? `${t} (~/.local/bin)` : t, isLocal ? 'info' : 'ok');
                })
                : [h('span', { style: 'font-size:12px;color:var(--fg-muted, #8b949e)' }, '尚未探测到 WSL 工具，点击下方按钮立即刷新。')]));

        const pyInfo = wsl.wslPy?.version
            ? h('div', { style: 'font-size:12px;padding:8px 10px;border-radius:7px;border:1px solid var(--border, #30363d)' },
                h('strong', null, `WSL Python ${wsl.wslPy.version}`),
                '：',
                (wsl.wslPy.libs || []).length ? wsl.wslPy.libs.join(' · ') : '未检测到常用安全扩展库')
            : null;

        const proxy = snap.wslProxy || {};
        const proxyCard = proxy.applicable
            ? h('div', {
                style: `padding:10px;border-radius:8px;border:1px solid ${proxy.proxyMismatch ? '#d29922' : 'var(--border, #30363d)'};background:${proxy.proxyMismatch ? 'rgba(210,153,34,.08)' : 'rgba(127,127,127,.04)'};display:flex;flex-direction:column;gap:6px;font-size:12px`,
            },
            h('div', { style: 'display:flex;gap:6px;align-items:center;flex-wrap:wrap' },
                h('strong', null, 'WSL2 网络与 Windows 代理智诊'),
                badge(`网络模式：${proxy.networkingMode || 'nat'}`, proxy.networkingMode === 'mirrored' ? 'ok' : 'info'),
                proxy.proxyEnabled ? badge(`系统代理：${proxy.proxyDisplay || '已启用'}`, proxy.proxyMismatch ? 'warn' : 'ok') : badge('系统代理未开启'),
                proxy.proxyMismatch ? badge('NAT 未镜像 localhost 代理', 'warn') : null,
            ),
            proxy.proxyMismatch
                ? h('div', { style: 'font-size:11.5px;color:var(--fg-muted, #8b949e)' },
                    '检测到 Windows 启用了本机回环代理但 ~/.wslconfig 未设为 mirrored，WSL 内 curl / pip / uv 联网可能失败且每次 wsl 调用都会输出代理警告。以下提供两种只读复制方案（绝不私改你的系统配置）：')
                : h('div', { style: 'font-size:11.5px;color:var(--fg-muted, #8b949e)' },
                    proxy.networkingMode === 'mirrored' ? '已启用 WSL2 mirrored 镜像网络，与 Windows 代理兼容。' : '未发现回环代理冲突。'),
            proxy.proxyMismatch ? h('div', { style: 'display:flex;gap:6px;flex-wrap:wrap' },
                h('button', { class: 'btn sm primary', onClick: () => void copyText(proxy.mirroredSnippet).then(() => toast('已复制 .wslconfig mirrored 配置，粘贴到 %USERPROFILE%\\.wslconfig 后执行 wsl --shutdown 生效', 'ok')) }, '复制 .wslconfig mirrored 配置'),
                proxy.natExportCmd ? h('button', { class: 'btn sm', onClick: () => void copyText(proxy.natExportCmd).then(() => toast('已复制 WSL NAT 网关代理命令（需代理客户端开启「允许局域网连接」）', 'ok')) }, '复制 NAT 临时代理命令') : null,
            ) : null)
            : null;

        clear(panel,
            h('div', { style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap' },
                badge(wsl.available ? `默认发行版：${wsl.defaultDistro} (${wsl.state || 'cached'})` : '未检测到 WSL', wsl.available ? 'ok' : 'warn'),
                wsl.localBinCount != null ? badge(`~/.local/bin 共 ${wsl.localBinCount} 个程序`, 'info') : null,
                h('button', { class: 'btn primary sm', style: 'margin-left:auto', disabled: busy, onClick: () => void load(true) }, busy ? '刷新中…' : '刷新 WSL 工具与 Python 库'),
            ),
            proxyCard,
            pyInfo,
            h('strong', { style: 'font-size:12px' }, `已识别 Linux 工具（${wslTools.length}，Windows 缺命令时自动提示回退到 WSL）`),
            toolChips,
            converterBox,
        );
    }

    function renderMuteki() {
        if (!snap) {
            clear(panel, h('div', { style: 'font-size:12px;color:var(--fg-muted, #8b949e)' }, '正在读取 Muteki 与能力融合状态…'));
            return;
        }
        const muteki = snap.muteki || {};
        const caps = snap.capabilities || {};
        const harness = snap.harness || {};

        const statusCard = h('div', {
            style: 'padding:10px;border-radius:8px;border:1px solid var(--border, #30363d);background:rgba(127,127,127,.04);display:flex;flex-direction:column;gap:6px;font-size:12px',
        },
        h('div', { style: 'display:flex;gap:6px;align-items:center;flex-wrap:wrap' },
            h('strong', null, 'Muteki 控制面与本机能力融合状态'),
            badge(muteki.available ? 'Muteki 在线' : muteki.configured ? 'Muteki 未连通' : 'Muteki 未配置（纯本机模式）', muteki.available ? 'ok' : muteki.configured ? 'warn' : 'info'),
            badge(caps.cached ? (caps.stale ? '能力快照待刷新' : '能力快照有效') : '能力快照未生成', caps.cached && !caps.stale ? 'ok' : 'warn'),
            badge('子 Agent：fusion · ir 就绪', 'info'),
            h('button', { class: 'btn sm', style: 'margin-left:auto', disabled: busy, onClick: () => void refreshCaps() }, '刷新能力融合快照'),
        ),
        h('div', { style: 'font-size:11px;color:var(--fg-muted, #8b949e)' },
            muteki.baseUrl
                ? `控制面地址：${muteki.baseUrl}/api/health${muteki.status ? ` (HTTP ${muteki.status})` : ''}${muteki.reason ? ` · ${muteki.reason}` : ''}`
                : '通过环境变量 MUTEKI_ENABLE=1 与 MUTEKI_BASE_URL=http://127.0.0.1:8100 启用；未配置时 JANUS 仍完整独立运行。'),
        caps.cachedAt ? h('div', { style: 'font-size:11px;color:var(--fg-muted, #8b949e)' }, `最近能力融合快照：${caps.cachedAt}（v${caps.version ?? 1}）`) : null);

        const valBox = handoffValidation
            ? h('div', {
                style: `padding:8px 10px;border-radius:7px;border:1px solid ${handoffValidation.valid ? '#3fb950' : '#f85149'};background:${handoffValidation.valid ? 'rgba(63,185,80,.07)' : 'rgba(248,81,73,.08)'};font-size:11.5px;display:flex;flex-direction:column;gap:3px`,
            },
            h('div', { style: 'display:flex;gap:6px;align-items:center;flex-wrap:wrap' },
                badge(handoffValidation.valid ? '校验通过 · 零密钥泄露' : `校验失败（${handoffValidation.errors?.length || 0} 项）`, handoffValidation.valid ? 'ok' : 'bad'),
                handoffValidation.summary?.runId ? badge(`run: ${handoffValidation.summary.runId}`, 'info') : null,
                handoffValidation.summary?.workerCount ? badge(`${handoffValidation.summary.workerCount} workers`) : null,
            ),
            ...(handoffValidation.errors || []).map(err => h('div', { style: 'color:#ff7b72' }, `✗ ${err}`)),
            ...(handoffValidation.warnings || []).map(warn => h('div', { style: 'color:#ffa657' }, `⚠ ${warn}`)))
            : null;

        const jsonArea = h('textarea', {
            class: 'textarea',
            rows: 8,
            placeholder: '点击「生成 Handoff 清单」生成 janus.muteki.handoff/v1，或粘贴已有清单后点击「校验清单」检查不变量与密钥泄露…',
            style: 'width:100%;font-family:ui-monospace,Consolas,monospace;font-size:11.5px',
            onInput: (e) => { handoffJson = e.target.value; },
        });
        jsonArea.value = handoffJson;

        const handoffCard = h('div', {
            style: 'padding:10px;border-radius:8px;border:1px solid var(--border, #30363d);background:rgba(127,127,127,.04);display:flex;flex-direction:column;gap:7px;font-size:12px',
        },
        h('strong', null, 'Muteki Handoff 生成与合规审计（janus.muteki.handoff/v1）'),
        h('div', { style: 'display:flex;gap:6px;flex-wrap:wrap;align-items:center' },
            h('select', {
                class: 'input',
                style: 'width:auto;min-width:190px',
                onChange: (e) => { handoffDomain = e.target.value; },
            }, ...HANDOFF_DOMAINS.map(([id, label]) => h('option', { value: id, selected: handoffDomain === id }, label))),
            h('input', {
                class: 'input',
                value: handoffGoal,
                placeholder: '任务目标（写入 handoff.goal，不含敏感密钥）',
                style: 'flex:1 1 260px',
                onInput: (e) => { handoffGoal = e.target.value; },
            }),
            h('input', {
                class: 'input',
                type: 'number',
                min: 1,
                max: 8,
                value: String(handoffParallelism),
                title: '并行度（1–8）',
                style: 'width:68px',
                onInput: (e) => { handoffParallelism = Math.max(1, Math.min(8, Number(e.target.value) || 4)); },
            }),
        ),
        h('div', { style: 'display:flex;gap:6px;flex-wrap:wrap;align-items:center' },
            h('button', { class: 'btn primary sm', onClick: () => void generateHandoff() }, '生成 Handoff 清单'),
            h('button', { class: 'btn sm', onClick: () => void validateCurrentHandoff() }, '校验当前 JSON'),
            handoffJson ? h('button', { class: 'btn sm', onClick: () => void copyText(handoffJson).then(() => toast('已复制 Handoff JSON', 'ok')) }, '复制 JSON') : null,
            handoffJson && fillComposer ? h('button', {
                class: 'btn sm',
                onClick: () => {
                    fillComposer(`请按以下已核验的 Muteki handoff 契约启动融合编排，先确认环境与证据目录，严格遵守只追加证据链与独立复核：\n\`\`\`json\n${handoffJson}\n\`\`\``);
                    closeModal?.();
                    toast('已填入对话输入框', 'ok');
                },
            }, '填入对话') : null,
        ),
        valBox,
        jsonArea);

        const harnessCard = h('div', {
            style: 'padding:10px;border-radius:8px;border:1px solid var(--border, #30363d);background:rgba(127,127,127,.04);display:flex;flex-direction:column;gap:6px;font-size:12px',
        },
        h('div', { style: 'display:flex;gap:6px;align-items:center;flex-wrap:wrap' },
            h('strong', null, `JANUS Harness 竞赛镜像速查（${harness.imageTag || 'janus-harness:2.36.0'}）`),
            badge(`入口：${harness.entrypoint || '/opt/janus/harness/run-agent.sh'}`, 'info'),
        ),
        ...[
            ['构建镜像', harness.buildCmd],
            ['导出压缩包', harness.exportCmd],
            ['本地试跑', harness.runCmd],
        ].filter(([, cmd]) => Boolean(cmd)).map(([label, cmd]) => h('div', { style: 'display:flex;gap:6px;align-items:center;flex-wrap:wrap' },
            h('span', { style: 'min-width:74px;font-size:11px;color:var(--fg-muted, #8b949e)' }, label),
            h('code', { style: 'flex:1;font-size:11px;padding:4px 7px;border-radius:5px;background:rgba(0,0,0,.22);word-break:break-all' }, cmd),
            h('button', { class: 'btn sm', onClick: () => void copyText(cmd) }, '复制'))),
        h('div', { style: 'display:flex;gap:4px;flex-wrap:wrap;align-items:center' },
            h('span', { style: 'font-size:11px;color:var(--fg-muted, #8b949e)' }, '平台环境变量：'),
            ...(harness.envKeys || []).map(k => badge(k))));

        clear(panel, statusCard, handoffCard, harnessCard);
    }

    function render() {
        clear(tabBar, ...TABS.map(([id, label]) => h('button', {
            class: `btn sm ${tab === id ? 'primary' : ''}`,
            onClick: () => { tab = id; render(); },
        }, label)));
        if (tab === 'overview') renderOverview();
        else if (tab === 'windows') renderWindows();
        else if (tab === 'wsl') renderWsl();
        else renderMuteki();
    }

    closeModal = openDialog({
        title: '本机融合环境驾驶舱（/env · /muteki）',
        message: 'Windows 120+ 安全/取证/编程工具 × WSL2 联合工具链 × 逆向 MCP 一键桥接 × Muteki/Harness 编排审计（纯本地零 LLM）',
        wide: true,
        body: root,
    });
    render();
    void load(false);
}
