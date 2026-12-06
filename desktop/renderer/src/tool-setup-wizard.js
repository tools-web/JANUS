// 模块一键化环境安装向导弹窗：
// 让用户自主选择「一键自动安装」或「自己手动安装」，自由选盘符与安装目录，勾选软件 CLI / 内置 MCP / 专属 Skills，并提供实时进度条与取消能力。
import { call, onEvent } from './api.js';
import { dismiss, h, icon } from './dom.js';
import { errorToast, toast } from './ui.js';

const DOMAIN_TABS = [
    { id: 'coding', label: '编程开发', icon: 'code' },
    { id: 'security', label: '攻防安全', icon: 'target' },
    { id: 'forensics', label: '电子取证', icon: 'shield' },
    { id: 'ir', label: '应急响应', icon: 'pulse' },
    { id: 'daily', label: 'Chat 日常', icon: 'spark' },
    { id: 'all', label: '全部模块', icon: 'layers' },
];

function joinRoot(driveRoot, folder = 'SoloTools') {
    const base = String(driveRoot || '').replace(/[\\/]+$/, '');
    if (!base) return folder;
    return base.includes(':') ? `${base}\\${folder}` : `${base}/${folder}`;
}

export async function openToolSetupWizard({ domain = 'all', onComplete } = {}) {
    let activeDomain = DOMAIN_TABS.some(t => t.id === domain) ? domain : 'all';
    let mode = 'auto'; // 'auto' | 'manual'
    let stage = 'setup'; // 'setup' | 'installing' | 'done'
    let plan = null;
    let installRoot = '';
    let selectedTools = new Set();
    let selectedMcps = new Set();
    let selectedExtMcps = new Set();
    let enableSkillsChecked = true;
    let activeJobId = '';
    let unsub = null;
    let finalResults = null;

    // 实时进度项状态映射
    const itemStates = new Map();

    const ov = h('div', { class: 'overlay setup-wiz-ov' });
    const dlg = h('div', { class: 'dialog setup-wiz', role: 'dialog', 'aria-modal': 'true', 'aria-label': '一键化环境安装向导' });
    ov.appendChild(dlg);
    document.body.appendChild(ov);

    const close = () => {
        if (stage === 'installing')
            return;
        document.removeEventListener('keydown', onKey, true);
        unsub?.();
        unsub = null;
        dismiss(ov);
    };
    const onKey = (e) => {
        if (e.key === 'Escape' && stage !== 'installing') {
            e.stopPropagation();
            close();
        }
    };
    ov.addEventListener('click', (e) => {
        if (e.target === ov && stage !== 'installing')
            close();
    });
    document.addEventListener('keydown', onKey, true);

    async function loadPlan(dom) {
        activeDomain = dom;
        dlg.replaceChildren(
            h('div', { class: 'sw-loading' }, icon('spark'), h('span', null, '正在扫描本机磁盘与模块环境…')),
        );
        try {
            plan = await call('tools.installPlan', activeDomain);
            if (!installRoot)
                installRoot = plan.defaultRoot || 'D:\\SoloTools';
            // 默认勾选所有尚未安装且支持一键安装的开源 CLI（若全装好则不默认勾，但允许用户手动勾选重装）
            selectedTools = new Set(plan.items.filter(i => !i.found && i.autoInstallable).map(i => i.id));
            selectedMcps = new Set(plan.builtinMcps.filter(m => !m.enabled).map(m => m.name));
            selectedExtMcps = new Set((plan.externalMcps || []).filter(m => !m.added).map(m => m.name));
            enableSkillsChecked = (plan.skills?.disabledCount ?? 0) > 0;
            render();
        }
        catch (e) {
            errorToast(e);
            close();
        }
    }

    function totalSelectedCount() {
        return selectedTools.size + selectedMcps.size + selectedExtMcps.size + (enableSkillsChecked && plan?.skills?.total ? 1 : 0);
    }

    function renderSetup() {
        const autoItems = plan.items.filter(x => x.autoInstallable);
        const manualItems = plan.items.filter(x => !x.autoInstallable);
        const missingManual = manualItems.filter(x => !x.found);
        const missingAll = plan.items.filter(x => !x.found);

        const header = h('div', { class: 'sw-head' },
            h('div', { class: 'sw-title-wrap' },
                h('h3', null, icon('spark'), '模块环境一键化安装向导'),
                h('p', { class: 'sw-lead' }, '把软件 CLI、内置 MCP 与专属 Skills 一次性配齐；可自由选择安装盘符，也可切换为自己手动安装。')),
            h('button', { type: 'button', class: 'icon-btn sm', title: '关闭', 'aria-label': '关闭', onclick: close }, icon('x')));

        // 1. 顶部模式选择：一键自动安装 vs 自己手动安装
        const modeCards = h('div', { class: 'sw-mode-grid', role: 'radiogroup', 'aria-label': '安装方式选择' },
            h('button', {
                type: 'button',
                class: `sw-mode-card${mode === 'auto' ? ' on' : ''}`,
                'aria-pressed': String(mode === 'auto'),
                onclick: () => { mode = 'auto'; render(); },
            },
            h('span', { class: 'sw-mc-ic' }, icon('zap')),
            h('span', { class: 'sw-mc-copy' },
                h('b', null, '一键自动安装', h('span', { class: 'sw-tag-rec' }, '推荐')),
                h('small', null, '选好盘符和目录，自动从官方源下载解压 CLI、启用内置 MCP 与 Skills，全程带进度条'))),
            h('button', {
                type: 'button',
                class: `sw-mode-card${mode === 'manual' ? ' on' : ''}`,
                'aria-pressed': String(mode === 'manual'),
                onclick: () => { mode = 'manual'; render(); },
            },
            h('span', { class: 'sw-mc-ic' }, icon('external')),
            h('span', { class: 'sw-mc-copy' },
                h('b', null, '自己手动安装'),
                h('small', null, '只看当前模块缺失软件清单与官方下载直链，自己安装好后一键重新探测识别'))));

        // 2. 模块切换条
        const domTabs = h('div', { class: 'sw-dom-tabs', role: 'tablist' },
            ...DOMAIN_TABS.map(t => h('button', {
                type: 'button',
                role: 'tab',
                class: `sw-dom-tab${activeDomain === t.id ? ' on' : ''}`,
                'aria-selected': String(activeDomain === t.id),
                onclick: () => void loadPlan(t.id),
            }, icon(t.icon), h('span', null, t.label))));

        if (mode === 'manual') {
            const manualList = missingAll.length
                ? h('div', { class: 'sw-manual-list' },
                    ...missingAll.map(it => h('div', { class: 'sw-man-row' },
                        h('div', { class: 'sw-man-copy' },
                            h('b', null, it.label, h('span', { class: `dfir-pill ${it.tier === 'core' ? 'warn' : ''}` }, it.tier === 'core' ? '推荐' : '可选')),
                            h('small', null, it.installHint || it.hint)),
                        it.downloadUrl ? h('button', { type: 'button', class: 'btn sm', onclick: () => void call('shell.external', it.downloadUrl) }, icon('external'), it.downloadLabel || '官网下载') : null)))
                : h('div', { class: 'sw-all-ready' }, icon('check'), h('span', null, `当前「${plan.domainLabel}」所有 ${plan.summary.totalTools} 项软件均已就绪，无需额外手动安装！`));

            dlg.replaceChildren(
                header,
                modeCards,
                domTabs,
                h('div', { class: 'sw-body' },
                    h('div', { class: 'sw-sec-h' }, h('b', null, `缺失软件官方下载清单（${missingAll.length} 项未安装 / 共 ${plan.summary.totalTools} 项）`)),
                    manualList),
                h('div', { class: 'sw-foot' },
                    h('button', { type: 'button', class: 'btn ghost', onclick: close }, '关闭'),
                    h('button', { type: 'button', class: 'btn primary', onclick: async () => {
                        const res = await call('tools.autoDetect', activeDomain === 'all' ? undefined : activeDomain).catch(errorToast);
                        if (res) {
                            toast(`探测完成：已就绪 ${res.readyCount}/${res.totalCount} 项`);
                            await loadPlan(activeDomain);
                            onComplete?.();
                        }
                    } }, icon('refresh'), '我装好了，重新自动探测')));
            return;
        }

        // 3. 一键自动安装：盘符 + 路径选择器
        const pathInput = h('input', {
            class: 'input mono sw-path-inp',
            value: installRoot,
            placeholder: '例如：D:\\SoloTools',
            oninput: (e) => { installRoot = e.target.value; },
        });
        const driveRow = h('div', { class: 'sw-drives' },
            ...(plan.drives || []).map(d => {
                const active = installRoot.toUpperCase().startsWith(d.root.toUpperCase());
                return h('button', {
                    type: 'button',
                    class: `sw-drive-chip${active ? ' on' : ''}`,
                    onclick: () => {
                        installRoot = joinRoot(d.root, 'SoloTools');
                        render();
                    },
                },
                h('b', null, d.letter === '~' ? '用户目录' : `${d.letter} 盘`),
                h('small', null, d.freeGb ? `剩 ${d.freeGb} GB` : ''),
                d.recommended ? h('em', null, '推荐') : null);
            }));

        const pathSection = h('div', { class: 'sw-card' },
            h('div', { class: 'sw-sec-h' },
                h('b', null, '选择安装位置（盘符与文件夹）'),
                h('span', { class: 'sw-hint' }, '所有软件与 uv/npm 隔离环境均安装到该目录下，不污染系统盘')),
            driveRow,
            h('div', { class: 'sw-path-row' },
                pathInput,
                h('button', {
                    type: 'button',
                    class: 'btn',
                    onclick: async () => {
                        const dir = await call('forensics.pickDir', '选择 JANUS 工具安装文件夹').catch(errorToast);
                        if (dir) {
                            installRoot = dir;
                            render();
                        }
                    },
                }, icon('folder'), '浏览文件夹…')));

        // 4. 安装内容勾选区（CLI 软件 + 内置 MCP + Skills）
        const quickSel = h('div', { class: 'sw-qsel' },
            h('button', { type: 'button', class: 'btn sm ghost', onclick: () => {
                selectedTools = new Set(autoItems.filter(i => !i.found && i.tier === 'core').map(i => i.id));
                render();
            } }, '只选缺失推荐'),
            h('button', { type: 'button', class: 'btn sm ghost', onclick: () => {
                selectedTools = new Set(autoItems.filter(i => !i.found).map(i => i.id));
                selectedMcps = new Set(plan.builtinMcps.map(m => m.name));
                selectedExtMcps = new Set((plan.externalMcps || []).filter(m => !m.added).map(m => m.name));
                enableSkillsChecked = true;
                render();
            } }, '全选缺失项'),
            h('button', { type: 'button', class: 'btn sm ghost', onclick: () => {
                selectedTools = new Set(autoItems.map(i => i.id));
                selectedMcps = new Set(plan.builtinMcps.map(m => m.name));
                selectedExtMcps = new Set((plan.externalMcps || []).map(m => m.name));
                enableSkillsChecked = true;
                render();
            } }, '全选（含重装）'),
            h('button', { type: 'button', class: 'btn sm ghost', onclick: () => {
                selectedTools.clear();
                selectedMcps.clear();
                selectedExtMcps.clear();
                enableSkillsChecked = false;
                render();
            } }, '清空'));

        const toolChecklist = h('div', { class: 'sw-checklist' },
            ...autoItems.map(it => {
                const checked = selectedTools.has(it.id);
                return h('label', { class: `sw-chk-row${it.found ? ' installed' : ''}${checked ? ' picked' : ''}` },
                    h('input', {
                        type: 'checkbox',
                        checked,
                        onchange: (e) => {
                            if (e.target.checked) selectedTools.add(it.id);
                            else selectedTools.delete(it.id);
                            render();
                        },
                    }),
                    h('span', { class: 'sw-chk-main' },
                        h('b', null,
                            it.label,
                            it.found
                                ? h('span', { class: 'dfir-pill ok' }, '已就绪')
                                : h('span', { class: `dfir-pill ${it.tier === 'core' ? 'warn' : ''}` }, it.tier === 'core' ? '推荐' : '可选'),
                            it.strategy === 'winget' ? h('span', { class: 'dfir-pill' }, 'Winget') : null),
                        h('small', null, it.hint)),
                    it.sizeHint ? h('span', { class: 'sw-size' }, it.sizeHint) : null);
            }));

        const extrasList = [];
        for (const m of plan.builtinMcps) {
            const checked = selectedMcps.has(m.name);
            extrasList.push(h('label', { class: `sw-chk-row${m.enabled ? ' installed' : ''}${checked ? ' picked' : ''}` },
                h('input', {
                    type: 'checkbox',
                    checked,
                    onchange: (e) => {
                        if (e.target.checked) selectedMcps.add(m.name);
                        else selectedMcps.delete(m.name);
                        render();
                    },
                }),
                h('span', { class: 'sw-chk-main' },
                    h('b', null, `内置 MCP · ${m.label}`, m.enabled ? h('span', { class: 'dfir-pill ok' }, '已启用') : h('span', { class: 'dfir-pill warn' }, '待开启')),
                    h('small', null, m.desc))));
        }
        for (const m of (plan.externalMcps || [])) {
            const checked = selectedExtMcps.has(m.name);
            extrasList.push(h('label', { class: `sw-chk-row${m.added ? ' installed' : ''}${checked ? ' picked' : ''}` },
                h('input', {
                    type: 'checkbox',
                    checked,
                    onchange: (e) => {
                        if (e.target.checked) selectedExtMcps.add(m.name);
                        else selectedExtMcps.delete(m.name);
                        render();
                    },
                }),
                h('span', { class: 'sw-chk-main' },
                    h('b', null, `精选外置 MCP · ${m.label}`, m.added ? h('span', { class: 'dfir-pill ok' }, '已配置') : h('span', { class: 'dfir-pill warn' }, '免 Key 一键装')),
                    h('small', null, m.desc))));
        }
        if (plan.skills?.total) {
            extrasList.push(h('label', { class: `sw-chk-row${!plan.skills.disabledCount ? ' installed' : ''}${enableSkillsChecked ? ' picked' : ''}` },
                h('input', {
                    type: 'checkbox',
                    checked: enableSkillsChecked,
                    onchange: (e) => {
                        enableSkillsChecked = e.target.checked;
                        render();
                    },
                }),
                h('span', { class: 'sw-chk-main' },
                    h('b', null, `模块专属 Skills（共 ${plan.skills.total} 个）`, !plan.skills.disabledCount ? h('span', { class: 'dfir-pill ok' }, '已全部启用') : h('span', { class: 'dfir-pill warn' }, `待启用 ${plan.skills.disabledCount} 个`)),
                    h('small', null, '确保当前模块所有配套内置技能处于开启状态，对话与工作流可随时自动调用'))));
        }

        const manualNote = missingManual.length
            ? h('details', { class: 'sw-manual-details' },
                h('summary', null, icon('info'), `另有 ${missingManual.length} 项需官网手动安装的大型 / 商业软件（点击展开下载链接）`),
                h('div', { class: 'sw-manual-mini' },
                    ...missingManual.map(it => h('div', { class: 'sw-man-row compact' },
                        h('div', { class: 'sw-man-copy' }, h('b', null, it.label), h('small', null, it.manualReason || it.installHint)),
                        it.downloadUrl ? h('button', { type: 'button', class: 'btn sm ghost', onclick: () => void call('shell.external', it.downloadUrl) }, icon('external'), '官网') : null))))
            : null;

        const selCount = totalSelectedCount();
        const selParts = [
            selectedTools.size ? `${selectedTools.size} 项软件` : '',
            (selectedMcps.size + selectedExtMcps.size) ? `${selectedMcps.size + selectedExtMcps.size} 项 MCP` : '',
            enableSkillsChecked && plan.skills?.total ? '专属 Skills' : '',
        ].filter(Boolean);
        dlg.replaceChildren(
            header,
            modeCards,
            domTabs,
            h('div', { class: 'sw-body' },
                pathSection,
                h('div', { class: 'sw-card' },
                    h('div', { class: 'sw-sec-h' },
                        h('b', null, `可一键自动安装的开源 CLI（已就绪 ${autoItems.filter(x => x.found).length}/${autoItems.length}）`),
                        quickSel),
                    toolChecklist),
                extrasList.length ? h('div', { class: 'sw-card' },
                    h('div', { class: 'sw-sec-h' }, h('b', null, '配套内置 MCP 与专属 Skills')),
                    h('div', { class: 'sw-checklist' }, ...extrasList)) : null,
                manualNote),
            h('div', { class: 'sw-foot' },
                h('span', { class: 'sw-foot-stat' }, selCount
                    ? `已勾选 ${selParts.join(' · ')}`
                    : (plan.summary.missingAutoCount === 0 && !plan.builtinMcps.some(m => !m.enabled) && !plan.skills?.disabledCount
                        ? '当前模块已全部就绪，可按需手动勾选重装'
                        : '请先勾选至少一项要安装的软件、MCP 或 Skills')),
                h('button', { type: 'button', class: 'btn ghost', onclick: close }, '取消'),
                h('button', {
                    type: 'button',
                    class: 'btn primary',
                    disabled: selCount === 0,
                    onclick: () => void startInstall(),
                }, icon('zap'), selCount ? `开始一键安装（${selCount} 项）` : '无可安装项')));
    }

    // ── 实时进度条界面（Installing & Done） ──
    const progFill = h('div', { class: 'sw-prog-fill', style: 'width:0%' });
    const progPct = h('b', { class: 'sw-prog-pct' }, '0%');
    const progMsg = h('div', { class: 'sw-prog-msg' }, '准备开始安装…');
    const progList = h('div', { class: 'sw-prog-list' });
    const progFoot = h('div', { class: 'sw-foot' });

    function paintProgressList() {
        const rows = [...itemStates.values()].map(st => {
            const badgeCls = st.status === 'done' ? 'ok' : st.status === 'error' ? 'bad' : st.status === 'cancelled' ? 'warn' : (st.status === 'pending' ? '' : 'warn');
            const badgeTxt = st.status === 'done' ? '已就绪'
                : st.status === 'error' ? '失败'
                : st.status === 'cancelled' ? '已取消'
                : st.status === 'downloading' ? `下载中 ${st.percent || 0}%`
                : st.status === 'extracting' ? '解压中…'
                : st.status === 'installing' ? '安装中…'
                : st.status === 'running' ? '准备中…'
                : '等待中';
            return h('div', { class: `sw-pr-row st-${st.status}` },
                h('span', { class: 'sw-pr-ic' }, icon(st.status === 'done' ? 'check' : st.status === 'error' ? 'x' : st.status === 'pending' ? 'clock' : 'zap')),
                h('div', { class: 'sw-pr-copy' },
                    h('b', null, st.label),
                    st.detail ? h('small', null, st.detail) : null),
                h('span', { class: `dfir-pill ${badgeCls}` }, badgeTxt),
                st.status === 'error' && st.downloadUrl
                    ? h('button', { type: 'button', class: 'btn sm ghost', onclick: () => void call('shell.external', st.downloadUrl) }, icon('external'), '官网')
                    : null);
        });
        progList.replaceChildren(...rows);
    }

    function renderProgressFrame() {
        const isDone = stage === 'done';
        const titleTxt = isDone
            ? (finalResults?.cancelled ? '安装已取消' : '一键安装完成')
            : '正在一键化安装模块环境…';
        dlg.replaceChildren(
            h('div', { class: 'sw-head' },
                h('div', { class: 'sw-title-wrap' },
                    h('h3', null, icon(isDone ? 'check' : 'zap'), titleTxt),
                    h('p', { class: 'sw-lead' }, `安装目标目录：${installRoot}`)),
                isDone ? h('button', { type: 'button', class: 'icon-btn sm', onclick: () => { close(); onComplete?.(); } }, icon('x')) : null),
            h('div', { class: 'sw-body' },
                h('div', { class: 'sw-prog-card' },
                    h('div', { class: 'sw-prog-top' }, progMsg, progPct),
                    h('div', { class: 'sw-prog-track' }, progFill)),
                progList),
            progFoot);
        paintProgressList();
        if (isDone) {
            const okN = finalResults?.installed?.length ?? 0;
            const failN = finalResults?.failed?.length ?? 0;
            const mcpTotal = (finalResults?.mcpsEnabled?.length ?? 0) + (finalResults?.externalMcpsAdded?.length ?? 0);
            const summaryParts = [
                okN ? `成功 ${okN} 项软件` : '',
                mcpTotal ? `配置 ${mcpTotal} 项 MCP` : '',
                finalResults?.skillsEnabled?.length ? `启用 ${finalResults.skillsEnabled.length} 个 Skills` : '',
                failN ? `${failN} 项失败` : '',
            ].filter(Boolean);
            progFoot.replaceChildren(
                h('span', { class: 'sw-foot-stat' }, summaryParts.join(' · ') || '已全部就绪'),
                h('button', { type: 'button', class: 'btn primary', onclick: () => { close(); onComplete?.(); } }, icon('check'), '完成并刷新'));
        }
        else {
            progFoot.replaceChildren(
                h('span', { class: 'sw-foot-stat' }, '请保持网络连接，安装过程中可随时安全取消'),
                h('button', {
                    type: 'button',
                    class: 'btn',
                    onclick: async (e) => {
                        e.currentTarget.disabled = true;
                        e.currentTarget.textContent = '正在取消…';
                        await call('tools.installCancel', activeJobId).catch(() => { });
                    },
                }, '取消安装'));
        }
    }

    async function startInstall() {
        const root = String(installRoot || '').trim();
        if (!root) {
            toast('请先填写或选择一个有效的安装文件夹路径');
            return;
        }
        stage = 'installing';
        activeJobId = `inst-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        itemStates.clear();
        for (const id of selectedTools) {
            const it = plan.items.find(x => x.id === id);
            if (it)
                itemStates.set(id, { id, label: it.label, status: 'pending', percent: 0, detail: it.subdir ? `${root}\\${it.subdir.replace(/\//g, '\\')}` : root, downloadUrl: it.downloadUrl });
        }
        if (selectedMcps.size)
            itemStates.set('__mcp__', { id: '__mcp__', label: `启用 ${selectedMcps.size} 项内置 MCP`, status: 'pending', percent: 0, detail: [...selectedMcps].join(', ') });
        if (selectedExtMcps.size)
            itemStates.set('__ext_mcp__', { id: '__ext_mcp__', label: `配置 ${selectedExtMcps.size} 项外置推荐 MCP`, status: 'pending', percent: 0, detail: [...selectedExtMcps].join(', ') });
        if (enableSkillsChecked && plan.skills?.total)
            itemStates.set('__skills__', { id: '__skills__', label: `启用 ${plan.skills.total} 个模块专属 Skills`, status: 'pending', percent: 0, detail: '确保全部配套内置技能已开启' });

        progFill.style.width = '2%';
        progPct.textContent = '2%';
        progMsg.textContent = '正在初始化安装队列…';
        renderProgressFrame();

        unsub?.();
        unsub = onEvent(ev => {
            if (ev?.type !== 'install-progress' || ev.jobId !== activeJobId)
                return;
            const pct = Math.max(0, Math.min(100, Number(ev.overallPercent) || 0));
            progFill.style.width = `${pct}%`;
            progPct.textContent = `${pct}%`;
            if (ev.message)
                progMsg.textContent = ev.message;
            if (ev.itemId) {
                const prev = itemStates.get(ev.itemId) || { id: ev.itemId, label: ev.itemLabel || ev.itemId, status: 'running', percent: 0 };
                prev.status = ev.itemStatus || prev.status;
                if (typeof ev.itemPercent === 'number')
                    prev.percent = ev.itemPercent;
                if (ev.path)
                    prev.detail = ev.path;
                else if (ev.error)
                    prev.detail = ev.error;
                else if (ev.downloadedBytes && ev.totalBytes)
                    prev.detail = `${(ev.downloadedBytes / 1048576).toFixed(1)} MB / ${(ev.totalBytes / 1048576).toFixed(1)} MB`;
                if (ev.downloadUrl)
                    prev.downloadUrl = ev.downloadUrl;
                itemStates.set(ev.itemId, prev);
                paintProgressList();
            }
        });

        try {
            finalResults = await call('tools.installStart', {
                jobId: activeJobId,
                domain: activeDomain,
                installRoot: root,
                toolIds: [...selectedTools],
                enableMcps: [...selectedMcps],
                enableExternalMcps: [...selectedExtMcps],
                enableSkills: enableSkillsChecked ? (plan.skills?.names ?? []) : [],
            });
            stage = 'done';
            progFill.style.width = '100%';
            progPct.textContent = '100%';
            renderProgressFrame();
            if (!finalResults.cancelled) {
                const mcpCount = (finalResults.mcpsEnabled?.length ?? 0) + (finalResults.externalMcpsAdded?.length ?? 0);
                const parts = [
                    finalResults.installed.length ? `成功 ${finalResults.installed.length} 项软件` : '',
                    mcpCount ? `配置 ${mcpCount} 项 MCP` : '',
                    finalResults.skillsEnabled.length ? `启用 ${finalResults.skillsEnabled.length} 个 Skills` : '',
                ].filter(Boolean);
                toast(`一键安装完成：${parts.join(' · ') || '已全部就绪'}`);
            }
        }
        catch (e) {
            stage = 'done';
            finalResults = { installed: [], failed: [{ id: 'err', label: '安装流程', error: String(e?.message ?? e) }], mcpsEnabled: [], skillsEnabled: [], cancelled: false };
            progMsg.textContent = `安装出错：${e?.message ?? e}`;
            renderProgressFrame();
            errorToast(e);
        }
        finally {
            unsub?.();
            unsub = null;
        }
    }

    function render() {
        if (!plan) return;
        if (stage === 'setup') renderSetup();
        else renderProgressFrame();
    }

    await loadPlan(activeDomain);
}
