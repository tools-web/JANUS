// 2.6.65：赛题投放与平台自动爬题中心（支持中途加新题到当前会话/新会话、CTFd/GZCTF/通用平台登录爬题、内置浏览器共享登录态、自动盯新题）
import { call, pathForFile } from './api.js';
import { attachmentLabel } from './attachment-display.js';
import { S, currentLoc, currentView } from './state.js';
import { h, icon, isRemote } from './dom.js';
import { errorToast, openDialog, toast } from './ui.js';

const CATEGORIES = ['Auto', 'Web', 'Pwn', 'Reverse', 'Crypto', 'Misc', 'Forensics', 'Blockchain', 'AI'];

// 会话期持久内存状态（关闭弹窗后仍保留待投放队列、已爬取题单、上次平台配置和自动盯新题轮询；不含磁盘明文密码）
const hubState = {
    activeTab: 'drop', // 'drop' | 'crawl'
    queued: [], // 手动待投放新题列表
    url: '',
    platform: 'auto',
    authMode: 'credentials', // 'credentials' | 'browser' | 'cookie' | 'token'
    username: '',
    password: '',
    cookie: '',
    token: '',
    onlyUnsolved: true,
    autoDownload: true,
    autoSubmit: false,
    extraNote: '',
    authId: '',
    detectedPlatform: '',
    challenges: [],
    selectedIds: new Set(),
    seenIds: new Set(),
    newIds: new Set(),
    lastCrawlAt: 0,
    lastStatus: '',
    captchaRequired: false,
    spaHint: false,
    watchEnabled: false,
    watchAutoDispatch: false,
    watchIntervalMin: 3,
    watchTimer: 0,
    watchHooks: null,
    listeners: new Set(),
};

function notifyHubListeners() {
    for (const fn of hubState.listeners) {
        try { fn(getChallengeHubStatus()); } catch { }
    }
}

export function onChallengeHubStatus(fn) {
    hubState.listeners.add(fn);
    return () => hubState.listeners.delete(fn);
}

export function getChallengeHubStatus() {
    return {
        queuedCount: hubState.queued.length,
        newCount: hubState.newIds.size,
        watchEnabled: hubState.watchEnabled,
        watchAutoDispatch: hubState.watchAutoDispatch,
    };
}

export function stopChallengeWatch() {
    if (hubState.watchTimer) {
        clearInterval(hubState.watchTimer);
        hubState.watchTimer = 0;
    }
    hubState.watchEnabled = false;
    notifyHubListeners();
}

async function runCrawlCore({ silent = false } = {}) {
    if (!hubState.url.trim())
        throw new Error('请先输入 CTF 平台网址');
    const res = await call('ctf.crawl', {
        url: hubState.url.trim(),
        platform: hubState.platform,
        authMode: hubState.authMode,
        username: hubState.username,
        password: hubState.password,
        cookie: hubState.cookie,
        token: hubState.token,
    });
    hubState.captchaRequired = Boolean(res?.captchaRequired);
    hubState.spaHint = Boolean(res?.spaHint);
    if (!res?.ok) {
        hubState.lastStatus = res?.message || '未能读取题单';
        notifyHubListeners();
        return res;
    }
    const list = Array.isArray(res.challenges) ? res.challenges : [];
    const hadBaseline = hubState.seenIds.size > 0;
    const freshlyDiscovered = [];
    for (const ch of list) {
        const key = `${res.origin || hubState.url}::${ch.id}`;
        if (!hubState.seenIds.has(key)) {
            hubState.seenIds.add(key);
            if (hadBaseline && !ch.solved) {
                hubState.newIds.add(ch.id);
                freshlyDiscovered.push(ch);
            }
        }
    }
    hubState.authId = res.authId || hubState.authId;
    hubState.detectedPlatform = res.platform || hubState.platform;
    hubState.challenges = list;
    hubState.lastCrawlAt = Date.now();
    // 默认勾选全部未解题（或者本次新发现的题）
    if (!hadBaseline || !hubState.selectedIds.size) {
        hubState.selectedIds = new Set(list.filter(c => !hubState.onlyUnsolved || !c.solved).map(c => c.id));
    }
    else {
        for (const ch of freshlyDiscovered)
            hubState.selectedIds.add(ch.id);
    }
    hubState.lastStatus = res.message || `已同步 ${list.length} 道题目（未解 ${list.filter(c => !c.solved).length} 道 · ${hubState.detectedPlatform}）`;
    notifyHubListeners();

    if (freshlyDiscovered.length && silent) {
        toast(`CTF 平台发现 ${freshlyDiscovered.length} 道新题：${freshlyDiscovered.slice(0, 3).map(c => c.name).join('、')}`, 'info', 6000);
        if (hubState.watchAutoDispatch && hubState.watchHooks?.dispatchToCurrent) {
            void dispatchCrawledChallenges(freshlyDiscovered, 'current', hubState.watchHooks).catch(errorToast);
        }
    }
    return { ...res, freshlyDiscovered };
}

function syncWatchTimer(hooks) {
    if (hubState.watchTimer) {
        clearInterval(hubState.watchTimer);
        hubState.watchTimer = 0;
    }
    hubState.watchHooks = hooks || hubState.watchHooks;
    if (!hubState.watchEnabled) {
        notifyHubListeners();
        return;
    }
    const ms = Math.max(1, Math.min(60, Number(hubState.watchIntervalMin) || 3)) * 60_000;
    hubState.watchTimer = setInterval(() => {
        if (!hubState.url.trim())
            return;
        void runCrawlCore({ silent: true }).catch(() => { });
    }, ms);
    notifyHubListeners();
}

async function dispatchCrawledChallenges(selected, mode, hooks) {
    if (!selected.length)
        throw new Error('请至少勾选一道题目');
    const loc = currentLoc();
    const enriched = selected.map(ch => ({ ...ch, localFiles: [] }));
    const atts = [];
    let downloadErrors = [];
    if (hubState.autoDownload && loc && !isRemote(loc)) {
        const withFiles = enriched.filter(ch => Array.isArray(ch.files) && ch.files.length);
        if (withFiles.length) {
            toast(`正在下载 ${withFiles.length} 道题目的附件到工作区…`, 'info', 20000, 'ctf-dl');
            const dl = await call('ctf.download', loc, withFiles, hubState.authId);
            downloadErrors = dl?.errors ?? [];
            const byId = new Map();
            for (const item of dl?.downloaded ?? []) {
                const arr = byId.get(item.challengeId) ?? [];
                arr.push(item.filePath);
                byId.set(item.challengeId, arr);
            }
            const paths = [];
            for (const ch of enriched) {
                const lf = byId.get(String(ch.id)) ?? [];
                ch.localFiles = lf;
                paths.push(...lf);
            }
            if (paths.length) {
                const loaded = await call('files.fromPaths', loc, paths).catch(() => []);
                for (const a of loaded) {
                    if (a && !a.error)
                        atts.push(a);
                }
            }
            toast(downloadErrors.length ? `附件下载完成（${paths.length} 成功，${downloadErrors.length} 失败）` : `已下载 ${paths.length} 个附件到 ctf_challenges/`, 'info', 3000, 'ctf-dl');
        }
    }
    const midSession = mode === 'current' && Boolean(currentView()?.items?.length);
    const { prompt } = await call('ctf.buildDispatch', enriched, {
        midSession,
        sourceLabel: hubState.url.trim() || hubState.detectedPlatform || 'CTF 平台',
        extraNote: hubState.extraNote.trim(),
    });
    for (const ch of selected)
        hubState.newIds.delete(ch.id);
    notifyHubListeners();
    if (mode === 'new')
        await hooks.dispatchToNewSession(prompt, atts, selected.length === 1 ? selected[0].name : `CTF ${selected.length} 题`);
    else
        await hooks.dispatchToCurrent(prompt, atts);
}

/**
 * 打开「赛题投放与平台自动爬题」弹窗。
 * @param {object} hooks
 * @param {(prompt: string, atts: any[]) => Promise<void>} hooks.dispatchToCurrent
 * @param {(prompt: string, atts: any[], title?: string) => Promise<void>} hooks.dispatchToNewSession
 * @param {'drop'|'crawl'} [initialTab]
 */
export function openChallengeHub(hooks, initialTab) {
    if (initialTab === 'drop' || initialTab === 'crawl')
        hubState.activeTab = initialTab;
    hubState.watchHooks = hooks;

    let closeDlg = () => { };
    let busy = false;
    let draftAtts = [];
    let crawlFilter = '';

    const tabDropBtn = h('button', { type: 'button', class: 'chub-tab' }, icon('plus'), h('span', null, '投放新题'));
    const tabCrawlBtn = h('button', { type: 'button', class: 'chub-tab' }, icon('globe'), h('span', null, '平台自动爬题'));
    const tabBar = h('div', { class: 'chub-tabs', role: 'tablist' }, tabDropBtn, tabCrawlBtn);
    const contentEl = h('div', { class: 'chub-body' });

    // ───────── Tab 1: 手动投放新题（支持拖拽压缩包/附件 + 批量排队 + 直接注入当前会话） ─────────
    const nameInp = h('input', { class: 'input', placeholder: '例如：FogLamp / BabyHeap / EzWeb' });
    const catSel = h('select', { class: 'select', style: 'width:128px;flex:none' }, CATEGORIES.map(c => h('option', { value: c }, c === 'Auto' ? '自动识别题型' : c)));
    const ptsInp = h('input', { class: 'input', type: 'number', min: '0', placeholder: '分值(选填)', style: 'width:110px;flex:none' });
    const connInp = h('input', { class: 'input', placeholder: '可选：靶机地址或 nc 命令，如 http://1.2.3.4:8080 或 nc 1.2.3.4 9999' });
    const descTa = h('textarea', { class: 'textarea', style: 'min-height:110px;font-family:var(--font)', placeholder: '粘贴新题题面描述、提示或补充要求…' });
    const attChipsEl = h('div', { class: 'chub-atts' });
    const queueBoxEl = h('div', { class: 'chub-queue' });

    const renderDraftAtts = () => {
        if (!draftAtts.length) {
            attChipsEl.replaceChildren(h('span', { class: 'chub-drop-hint' }, '可直接拖拽题目压缩包 / 二进制 / 流量包到这里，或点击右侧「选择附件」'));
            return;
        }
        attChipsEl.replaceChildren(...draftAtts.map((a, idx) => h('span', { class: 'chub-att-chip' },
            icon('file'),
            h('span', { class: 'chub-att-name', title: attachmentLabel(a) }, attachmentLabel(a)),
            h('button', { type: 'button', class: 'chub-att-x', title: '移除', onclick: () => { draftAtts.splice(idx, 1); renderDraftAtts(); } }, icon('x')))));
    };

    const addLocalFiles = async (paths) => {
        const loc = currentLoc();
        if (!loc)
            return toast('请先选择一个项目文件夹');
        try {
            const list = await call('files.fromPaths', loc, paths);
            let added = 0;
            for (const a of list) {
                if (a && !a.error) {
                    draftAtts.push(a);
                    added++;
                }
            }
            if (added)
                renderDraftAtts();
        }
        catch (e) {
            errorToast(e);
        }
    };

    const pickDropFiles = async () => {
        const loc = currentLoc();
        if (!loc)
            return toast('请先选择一个项目文件夹');
        try {
            const list = await call('files.pick', loc);
            let added = 0;
            for (const a of list) {
                if (a && !a.error) {
                    draftAtts.push(a);
                    added++;
                }
            }
            if (added)
                renderDraftAtts();
        }
        catch (e) {
            errorToast(e);
        }
    };

    const dropZone = h('div', { class: 'chub-dropzone' },
        attChipsEl,
        h('button', { type: 'button', class: 'btn sm', onclick: () => void pickDropFiles() }, icon('clip'), '选择附件'));
    dropZone.addEventListener('dragover', e => {
        e.preventDefault();
        dropZone.classList.add('over');
    });
    dropZone.addEventListener('dragleave', () => dropZone.classList.remove('over'));
    dropZone.addEventListener('drop', e => {
        e.preventDefault();
        dropZone.classList.remove('over');
        const files = [...(e.dataTransfer?.files ?? [])];
        const paths = files.map(f => pathForFile(f)).filter(Boolean);
        if (paths.length)
            void addLocalFiles(paths);
        else
            toast('未能读取拖入文件路径，请点击「选择附件」添加');
    });

    const collectFormEntry = () => {
        const name = nameInp.value.trim();
        const desc = descTa.value.trim();
        const conn = connInp.value.trim();
        if (!name && !desc && !conn && !draftAtts.length)
            return null;
        const autoName = name
            || (draftAtts[0] ? attachmentLabel(draftAtts[0]).replace(/\.[^.]+$/, '') : '')
            || (desc.split('\n')[0] || '').slice(0, 28)
            || `新题 ${hubState.queued.length + 1}`;
        return {
            id: `manual-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
            name: autoName,
            category: catSel.value,
            points: Number(ptsInp.value) || 0,
            connectionInfo: conn,
            description: desc,
            atts: draftAtts.slice(),
            localFiles: draftAtts.map(a => a.path || a.name).filter(Boolean),
        };
    };

    const clearDropForm = () => {
        nameInp.value = '';
        ptsInp.value = '';
        connInp.value = '';
        descTa.value = '';
        catSel.value = 'Auto';
        draftAtts = [];
        renderDraftAtts();
    };

    const renderQueueBox = () => {
        if (!hubState.queued.length) {
            queueBoxEl.hidden = true;
            queueBoxEl.replaceChildren();
            return;
        }
        queueBoxEl.hidden = false;
        queueBoxEl.replaceChildren(
            h('div', { class: 'chub-q-head' },
                h('b', null, `待投放新题队列（${hubState.queued.length} 道）`),
                h('button', { type: 'button', class: 'btn sm ghost', onclick: () => { hubState.queued = []; renderQueueBox(); notifyHubListeners(); } }, '清空')),
            ...hubState.queued.map((item, idx) => h('div', { class: 'chub-q-row' },
                h('span', { class: 'badge' }, item.category === 'Auto' ? '自动' : item.category),
                h('b', { class: 'chub-q-name' }, item.name),
                item.atts?.length ? h('span', { class: 'chub-q-meta' }, `${item.atts.length} 附件`) : null,
                item.connectionInfo ? h('span', { class: 'chub-q-meta mono' }, item.connectionInfo.slice(0, 32)) : null,
                h('span', { class: 'grow' }),
                h('button', { type: 'button', class: 'icon-btn sm', title: '移除', onclick: () => { hubState.queued.splice(idx, 1); renderQueueBox(); notifyHubListeners(); } }, icon('x')))));
    };

    const submitDrop = async (mode) => {
        if (busy) return;
        const cur = collectFormEntry();
        const batch = [...hubState.queued, ...(cur ? [cur] : [])];
        if (!batch.length)
            return toast('请先填写题目名称、描述或拖入题目附件');
        busy = true;
        try {
            const atts = batch.flatMap(b => b.atts || []);
            const midSession = mode === 'current' && Boolean(currentView()?.items?.length);
            const { prompt } = await call('ctf.buildDispatch', batch, { midSession, sourceLabel: '手动投放' });
            hubState.queued = [];
            clearDropForm();
            notifyHubListeners();
            closeDlg();
            if (mode === 'new')
                await hooks.dispatchToNewSession(prompt, atts, batch.length === 1 ? batch[0].name : `新题 ${batch.length} 道`);
            else
                await hooks.dispatchToCurrent(prompt, atts);
        }
        catch (e) {
            errorToast(e);
        }
        finally {
            busy = false;
        }
    };

    const renderDropTab = () => {
        const hasSession = Boolean(currentView());
        const isRunning = Boolean(currentView()?.state?.running);
        renderDraftAtts();
        renderQueueBox();
        contentEl.replaceChildren(
            h('div', { class: 'chub-tip' }, icon('info'), h('span', null,
                hasSession
                    ? (isRunning ? '当前会话正在做题中：投放新题会实时插入当前会话（或自动排入队列），不会打断或丢失已有题目进度；也可以点「新开会话并行做」。' : '当前会话已打开：投放的新题会直接发进本会话并登记进比赛看板，保留前面已解出的 Flag。')
                    : '尚未打开会话：投放新题会在当前工作区自动开启做题会话。')),
            queueBoxEl,
            h('div', { class: 'chub-row' },
                h('label', { class: 'chub-fld grow' }, h('span', null, '题目名称'), nameInp),
                h('label', { class: 'chub-fld' }, h('span', null, '题型分类'), catSel),
                h('label', { class: 'chub-fld' }, h('span', null, '分值'), ptsInp)),
            h('label', { class: 'chub-fld' }, h('span', null, '靶机地址 / 连接命令（可选）'), connInp),
            h('label', { class: 'chub-fld' }, h('span', null, '题面说明 / 提示'), descTa),
            h('div', { class: 'chub-fld' }, h('span', null, '题目附件（支持多选 / 直接拖入）'), dropZone),
            h('div', { class: 'chub-actions' },
                h('button', { type: 'button', class: 'btn ghost', onclick: () => {
                    const entry = collectFormEntry();
                    if (!entry) return toast('请先填写一道题的信息或添加附件');
                    hubState.queued.push(entry);
                    clearDropForm();
                    renderQueueBox();
                    notifyHubListeners();
                    toast(`已加入待投放队列（共 ${hubState.queued.length} 道），可继续添加下一题`);
                } }, icon('plus'), '加入队列继续加题'),
                h('span', { class: 'grow' }),
                hasSession ? h('button', { type: 'button', class: 'btn', onclick: () => void submitDrop('new') }, icon('compose'), '新开会话并行做') : null,
                h('button', { type: 'button', class: 'btn primary', onclick: () => void submitDrop('current') }, icon('send'), hasSession ? '立即投入当前会话做题' : '开始做题')));
    };

    // ───────── Tab 2: 平台自动登录爬题 + 交给 Agent 自主登录做题 + 自动盯新题 ─────────
    const urlInp = h('input', { class: 'input', value: hubState.url, placeholder: 'https://ctf.example.com（支持 CTFd / GZCTF / 常见比赛平台）' });
    urlInp.addEventListener('input', () => { hubState.url = urlInp.value; });
    const platSel = h('select', { class: 'select', style: 'width:136px;flex:none' },
        [['auto', '自动识别平台'], ['ctfd', 'CTFd'], ['gzctf', 'GZCTF'], ['generic', '通用 / 自定义']].map(([v, l]) => h('option', { value: v }, l)));
    platSel.value = hubState.platform;
    platSel.addEventListener('change', () => { hubState.platform = platSel.value; });

    const userInp = h('input', { class: 'input', value: hubState.username, placeholder: '用户名 / 邮箱 / 战队账号', autocomplete: 'off' });
    userInp.addEventListener('input', () => { hubState.username = userInp.value; });
    const passInp = h('input', { class: 'input', type: 'password', value: hubState.password, placeholder: '登录密码（不写入聊天记录）', autocomplete: 'off' });
    passInp.addEventListener('input', () => { hubState.password = passInp.value; });
    let showPass = false;
    const togglePassBtn = h('button', { type: 'button', class: 'btn sm ghost', title: '显示/隐藏密码', onclick: () => {
        showPass = !showPass;
        passInp.type = showPass ? 'text' : 'password';
        togglePassBtn.textContent = showPass ? '隐藏' : '显示';
    } }, '显示');

    const cookieInp = h('input', { class: 'input', value: hubState.cookie, placeholder: '粘贴浏览器 Cookie（如 session=...）', autocomplete: 'off' });
    cookieInp.addEventListener('input', () => { hubState.cookie = cookieInp.value; });
    const tokenInp = h('input', { class: 'input', value: hubState.token, placeholder: '粘贴 CTFd Access Token 或 Bearer Token', autocomplete: 'off' });
    tokenInp.addEventListener('input', () => { hubState.token = tokenInp.value; });

    const noteInp = h('input', { class: 'input', value: hubState.extraNote, placeholder: '可选补充要求，例如：优先做 Web 和 Crypto，或只做 300 分以上题目' });
    noteInp.addEventListener('input', () => { hubState.extraNote = noteInp.value; });

    const authBodyEl = h('div', { class: 'chub-auth-body' });
    const statusBarEl = h('div', { class: 'chub-status', hidden: true });
    const listWrapEl = h('div', { class: 'chub-list-wrap' });

    const openBrowserLogin = async () => {
        if (!hubState.url.trim())
            return toast('请先输入 CTF 平台网址');
        try {
            await call('ctf.openBrowserLogin', hubState.url.trim());
            hubState.authMode = 'browser';
            renderAuthSection();
            toast('已打开内置浏览器：登录并过完验证码后，回到这里点「同步题单」即可自动复用登录态', 'info', 6000);
        }
        catch (e) {
            errorToast(e);
        }
    };

    const renderAuthSection = () => {
        if (hubState.authMode === 'credentials') {
            authBodyEl.replaceChildren(
                h('div', { class: 'chub-row' },
                    h('label', { class: 'chub-fld grow' }, h('span', null, '账号 / 邮箱'), userInp),
                    h('label', { class: 'chub-fld grow' }, h('span', null, '密码'), h('div', { class: 'chub-pass-row' }, passInp, togglePassBtn))),
                h('div', { class: 'field-hint' }, '账号密码仅在本地完成登录认证；若选择「让 Agent 自主登录做题」，凭据会写入本机临时受限文件供 Agent 读取后立即删除，不会把明文密码留在对话中。'));
        }
        else if (hubState.authMode === 'browser') {
            authBodyEl.replaceChildren(
                h('div', { class: 'chub-browser-box' },
                    h('span', null, '适合带图形验证码 / Turnstile / 第三方登录的平台：在内置浏览器手动登录后，JANUS 自动复用其登录 Cookie 爬题和下载附件。'),
                    h('button', { type: 'button', class: 'btn sm primary', onclick: () => void openBrowserLogin() }, icon('external'), '打开内置浏览器登录')));
        }
        else if (hubState.authMode === 'cookie') {
            authBodyEl.replaceChildren(h('label', { class: 'chub-fld' }, h('span', null, '浏览器 Cookie'), cookieInp));
        }
        else {
            authBodyEl.replaceChildren(h('label', { class: 'chub-fld' }, h('span', null, 'API Token'), tokenInp));
        }
    };

    const renderCrawlList = () => {
        if (hubState.lastStatus) {
            statusBarEl.hidden = false;
            statusBarEl.className = `chub-status${hubState.captchaRequired ? ' warn' : ''}`;
            statusBarEl.replaceChildren(
                icon(hubState.captchaRequired ? 'alert' : 'info'),
                h('span', { class: 'grow' }, hubState.lastStatus),
                hubState.captchaRequired || hubState.spaHint
                    ? h('button', { type: 'button', class: 'btn sm', onclick: () => void openBrowserLogin() }, icon('external'), '内置浏览器登录')
                    : null);
        }
        else {
            statusBarEl.hidden = true;
        }

        const all = hubState.challenges;
        if (!all.length) {
            listWrapEl.replaceChildren(h('div', { class: 'chub-empty' }, '填入平台网址与账密后，可点击「爬取题单预览」，或直接点「让 Agent 自主登录并做题」。'));
            return;
        }
        const q = crawlFilter.trim().toLowerCase();
        const filtered = all.filter(ch => {
            if (hubState.onlyUnsolved && ch.solved)
                return false;
            if (!q)
                return true;
            return `${ch.name} ${ch.category} ${ch.description}`.toLowerCase().includes(q);
        });
        const selectedArr = all.filter(c => hubState.selectedIds.has(c.id));
        const searchInp = h('input', { class: 'input sm', value: crawlFilter, placeholder: '搜索题名或类别…', style: 'max-width:200px' });
        searchInp.addEventListener('input', () => { crawlFilter = searchInp.value; renderCrawlList(); });

        const rows = filtered.map(ch => {
            const checked = hubState.selectedIds.has(ch.id);
            const isNew = hubState.newIds.has(ch.id);
            const cb = h('input', { type: 'checkbox', checked });
            cb.addEventListener('change', () => {
                if (cb.checked) hubState.selectedIds.add(ch.id);
                else hubState.selectedIds.delete(ch.id);
                renderCrawlList();
            });
            return h('label', { class: `chub-chal-row${checked ? ' on' : ''}${ch.solved ? ' solved' : ''}`, title: ch.description || ch.name },
                cb,
                isNew ? h('span', { class: 'badge accent' }, 'NEW') : null,
                h('span', { class: `badge${ch.solved ? ' green' : ''}` }, ch.solved ? '已解' : '未解'),
                h('span', { class: 'chub-cat' }, ch.category || 'Misc'),
                h('span', { class: 'chub-cname' }, ch.name),
                ch.points ? h('span', { class: 'chub-pts' }, `${ch.points} pts`) : null,
                ch.files?.length ? h('span', { class: 'chub-att-cnt' }, icon('clip'), String(ch.files.length)) : null);
        });

        const hasSession = Boolean(currentView());
        listWrapEl.replaceChildren(
            h('div', { class: 'chub-list-head' },
                searchInp,
                h('span', { class: 'chub-count' }, `显示 ${filtered.length} / ${all.length} 道 · 已选 ${selectedArr.length} 道`),
                h('span', { class: 'grow' }),
                h('button', { type: 'button', class: 'btn sm ghost', onclick: () => {
                    for (const c of filtered) hubState.selectedIds.add(c.id);
                    renderCrawlList();
                } }, '全选当前'),
                h('button', { type: 'button', class: 'btn sm ghost', onclick: () => {
                    hubState.selectedIds.clear();
                    renderCrawlList();
                } }, '清空选择')),
            h('div', { class: 'chub-chal-list' }, ...(rows.length ? rows : [h('div', { class: 'chub-empty' }, '当前筛选条件下没有题目')])),
            h('div', { class: 'chub-actions' },
                h('span', { class: 'grow' }),
                hasSession ? h('button', { type: 'button', class: 'btn', disabled: !selectedArr.length || busy, onclick: () => void launchSelected('new') }, icon('compose'), `新开会话做 (${selectedArr.length})`) : null,
                h('button', { type: 'button', class: 'btn primary', disabled: !selectedArr.length || busy, onclick: () => void launchSelected('current') }, icon('play'), hasSession ? `下载附件并投入当前会话 (${selectedArr.length})` : `下载附件并开始做 (${selectedArr.length})`)));
    };

    const launchSelected = async (mode) => {
        if (busy) return;
        const selected = hubState.challenges.filter(c => hubState.selectedIds.has(c.id));
        if (!selected.length)
            return toast('请先勾选至少一道题目');
        busy = true;
        try {
            closeDlg();
            await dispatchCrawledChallenges(selected, mode, hooks);
        }
        catch (e) {
            errorToast(e);
        }
        finally {
            busy = false;
        }
    };

    const triggerCrawl = async (btn) => {
        if (busy) return;
        busy = true;
        if (btn) btn.disabled = true;
        try {
            const res = await runCrawlCore({ silent: false });
            renderCrawlList();
            if (res?.ok && res.challenges?.length)
                toast(`已同步 ${res.challenges.length} 道题目`, 'info', 2500);
        }
        catch (e) {
            hubState.lastStatus = String(e?.message ?? e);
            renderCrawlList();
            errorToast(e);
        }
        finally {
            busy = false;
            if (btn) btn.disabled = false;
        }
    };

    const launchAutonomous = async (mode) => {
        if (busy) return;
        if (!hubState.url.trim())
            return toast('请先输入 CTF 平台网址');
        if (hubState.authMode === 'credentials' && (!hubState.username.trim() || !hubState.password))
            return toast('请填写平台登录账号与密码，或切换到「内置浏览器登录」');
        busy = true;
        try {
            const midSession = mode === 'current' && Boolean(currentView()?.items?.length);
            const { prompt } = await call('ctf.prepareAutonomous', {
                url: hubState.url.trim(),
                platform: hubState.platform,
                authMode: hubState.authMode,
                username: hubState.username,
                password: hubState.password,
                cookie: hubState.cookie,
                token: hubState.token,
                onlyUnsolved: hubState.onlyUnsolved,
                autoSubmit: hubState.autoSubmit,
                extraNote: hubState.extraNote,
                midSession,
            });
            closeDlg();
            if (mode === 'new')
                await hooks.dispatchToNewSession(prompt, [], `平台爬题 · ${new URL(hubState.url.trim().startsWith('http') ? hubState.url.trim() : `https://${hubState.url.trim()}`).hostname}`);
            else
                await hooks.dispatchToCurrent(prompt, []);
        }
        catch (e) {
            errorToast(e);
        }
        finally {
            busy = false;
        }
    };

    const renderCrawlTab = () => {
        const authModes = [
            ['credentials', '账号密码'],
            ['browser', '内置浏览器登录'],
            ['cookie', 'Cookie'],
            ['token', 'Token'],
        ];
        const authSeg = h('div', { class: 'seg' }, ...authModes.map(([id, label]) => h('button', {
            type: 'button',
            class: hubState.authMode === id ? 'on' : '',
            onclick: () => {
                hubState.authMode = id;
                renderCrawlTab();
            },
        }, label)));

        const chkUnsolved = h('input', { type: 'checkbox', checked: hubState.onlyUnsolved });
        chkUnsolved.addEventListener('change', () => { hubState.onlyUnsolved = chkUnsolved.checked; renderCrawlList(); });
        const chkDownload = h('input', { type: 'checkbox', checked: hubState.autoDownload });
        chkDownload.addEventListener('change', () => { hubState.autoDownload = chkDownload.checked; });
        const chkSubmit = h('input', { type: 'checkbox', checked: hubState.autoSubmit });
        chkSubmit.addEventListener('change', () => { hubState.autoSubmit = chkSubmit.checked; });
        const chkWatch = h('input', { type: 'checkbox', checked: hubState.watchEnabled });
        const chkAutoDispatch = h('input', { type: 'checkbox', checked: hubState.watchAutoDispatch });
        const intervalInp = h('input', { class: 'input', type: 'number', min: '1', max: '60', value: String(hubState.watchIntervalMin), style: 'width:58px;height:26px;padding:0 6px' });
        chkWatch.addEventListener('change', () => {
            hubState.watchEnabled = chkWatch.checked;
            syncWatchTimer(hooks);
            toast(hubState.watchEnabled ? `已开启定时盯新题（每 ${hubState.watchIntervalMin} 分钟检查一次）` : '已关闭定时盯新题');
        });
        chkAutoDispatch.addEventListener('change', () => {
            hubState.watchAutoDispatch = chkAutoDispatch.checked;
            notifyHubListeners();
        });
        intervalInp.addEventListener('change', () => {
            hubState.watchIntervalMin = Math.max(1, Math.min(60, Number(intervalInp.value) || 3));
            intervalInp.value = String(hubState.watchIntervalMin);
            if (hubState.watchEnabled)
                syncWatchTimer(hooks);
        });

        const crawlBtn = h('button', { type: 'button', class: 'btn primary', onclick: () => void triggerCrawl(crawlBtn) }, icon('refresh'), '登录并爬取题单');
        const autoBtn = h('button', { type: 'button', class: 'btn', title: '让 Agent 带着账密（受限临时文件）或内置浏览器登录态，自己登上去爬题、下附件并并行开解', onclick: () => void launchAutonomous('current') }, icon('bot'), '直接交给 Agent 自主登录并做题');

        renderAuthSection();
        renderCrawlList();

        contentEl.replaceChildren(
            h('div', { class: 'chub-row' },
                h('label', { class: 'chub-fld grow' }, h('span', null, 'CTF 平台地址'), urlInp),
                h('label', { class: 'chub-fld' }, h('span', null, '平台类型'), platSel)),
            h('div', { class: 'chub-auth-head' }, h('span', { class: 'chub-lbl' }, '认证方式'), authSeg),
            authBodyEl,
            h('label', { class: 'chub-fld' }, h('span', null, '给 Agent 的补充指令（可选）'), noteInp),
            h('div', { class: 'chub-opts' },
                h('label', { class: 'chub-chk' }, chkUnsolved, h('span', null, '只看未解题')),
                h('label', { class: 'chub-chk' }, chkDownload, h('span', null, '自动下载附件到工作区')),
                h('label', { class: 'chub-chk', title: '仅在“Agent 自主登录做题”模式下生效' }, chkSubmit, h('span', null, '核验后自动提交 Flag'))),
            h('div', { class: 'chub-watch-bar' },
                h('label', { class: 'chub-chk' }, chkWatch, h('span', null, '比赛盯新题：每')),
                intervalInp,
                h('span', { class: 'chub-watch-unit' }, '分钟自动拉取'),
                h('label', { class: 'chub-chk', style: 'margin-left:10px' }, chkAutoDispatch, h('span', null, '发现新题自动投入当前会话'))),
            h('div', { class: 'chub-crawl-btns' },
                crawlBtn,
                autoBtn,
                h('button', { type: 'button', class: 'btn ghost', onclick: () => void openBrowserLogin() }, icon('external'), '内置浏览器登录')),
            statusBarEl,
            listWrapEl);
    };

    const drawTab = () => {
        tabDropBtn.classList.toggle('on', hubState.activeTab === 'drop');
        tabCrawlBtn.classList.toggle('on', hubState.activeTab === 'crawl');
        tabDropBtn.setAttribute('aria-selected', String(hubState.activeTab === 'drop'));
        tabCrawlBtn.setAttribute('aria-selected', String(hubState.activeTab === 'crawl'));
        if (hubState.activeTab === 'drop')
            renderDropTab();
        else
            renderCrawlTab();
    };
    tabDropBtn.addEventListener('click', () => { hubState.activeTab = 'drop'; drawTab(); });
    tabCrawlBtn.addEventListener('click', () => { hubState.activeTab = 'crawl'; drawTab(); });

    const root = h('div', { class: 'chub-root' }, tabBar, contentEl);
    drawTab();
    closeDlg = openDialog({
        title: '赛题投放 · 平台自动爬题',
        message: '中途上了新题可直接投入当前会话并行攻克；也可配置 CTF 平台账密 / 内置浏览器登录态自动爬题做题。',
        wide: true,
        body: root,
    });
}
