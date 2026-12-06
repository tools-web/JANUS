// 2.6.67：对话中一键导出某个题目的完整 Writeup（WP）弹窗与快捷导出器
// 支持：自动识别本会话所有题目（单题/多题/子 Agent/实时 Flag/自由对话兜底）、自定义关键词抽取、
// 极速直出与侧信道 AI 精修（均不中断正在运行的对话）、实时预览/源码微调、一键复制、一键落盘与多格式另存为（MD/HTML/Word/PDF）。
import { call } from './api.js';
import { h, icon } from './dom.js';
import { markdown as renderMarkdown } from './markdown.js';
import { copyText, errorToast, openDialog, toast } from './ui.js';

const STATUS_BADGE = {
    solved: ['已解', 'ok'],
    candidate: ['候选', 'warn'],
    approach: ['有思路', 'idea'],
    working: ['解题中', 'run'],
    noted: ['记录', ''],
};

const FORMATS = [
    ['md', 'Markdown (.md)'],
    ['html', 'HTML (.html)'],
    ['docx', 'Word (.docx)'],
    ['pdf', 'PDF (.pdf)'],
];

/** 不弹窗直接一键保存某道题的 WP 到当前工作区（或下载目录），用于 Shift+点击快捷导出 */
export async function quickExportChallengeWp(sid, topic, format = 'md') {
    if (!sid)
        return toast('请先打开一个会话');
    try {
        const built = await call('session.wp.build', sid, topic || '', {
            includeScripts: true,
            includeCommands: true,
            includePitfalls: true,
            includeExcerpts: false,
        });
        const saved = await call('session.wp.save', sid, {
            title: built.title,
            selector: topic || built.title,
            markdown: built.markdown,
            format,
            quickSave: true,
        });
        if (saved?.path)
            toast(`已一键保存「${built.title}」WP：${saved.path}`, 'info', 5000);
        return saved;
    }
    catch (err) {
        errorToast(err);
        return null;
    }
}

/**
 * 打开「导出题目 Writeup（WP）」弹窗。
 * @param {string} sid 当前会话 ID
 * @param {{ topic?: string }} opts 可选预选题名（来自看板/证据板/Flag播报条或 `/wp 题名`）
 */
export function openChallengeWriteupModal(sid, opts = {}) {
    if (!sid) {
        toast('请先进入一个会话后再导出题目 WP');
        return null;
    }

    const state = {
        disposed: false,
        loadingList: true,
        building: false,
        polishing: false,
        saving: false,
        batchSaving: false,
        buildSeq: 0,
        challenges: [],
        sessionCwd: '',
        remote: false,
        filter: '',
        selectedKey: String(opts.topic || '').trim(),
        selectedTitle: String(opts.topic || '').trim(),
        viewMode: 'preview', // 'preview' | 'source'
        format: 'md',
        includeScripts: true,
        includeCommands: true,
        includePitfalls: true,
        includeExcerpts: false,
        draftMarkdown: '',
        markdown: '',
        polished: false,
        stats: null,
        statusLabel: '',
        savedInfo: null,
        error: '',
    };

    const filterInput = h('input', {
        class: 'input wp-filter-inp',
        placeholder: '筛选本会话题目，或直接输入题名/关键词按回车生成 WP…',
        value: '',
    });
    const listWrap = h('div', { class: 'wp-chal-list' });
    const toolbarWrap = h('div', { class: 'wp-toolbar' });
    const metaBar = h('div', { class: 'wp-meta-bar' });
    const stageWrap = h('div', { class: 'wp-stage' });
    const savedBar = h('div', { class: 'wp-saved-bar', hidden: true });
    const footerWrap = h('div', { class: 'wp-footer' });

    const body = h('div', { class: 'wp-modal' },
        h('div', { class: 'wp-picker-box' },
            h('div', { class: 'wp-filter-row' },
                filterInput,
                h('button', {
                    type: 'button',
                    class: 'btn sm',
                    title: '以输入框里的题名或关键词直接抽取本题 WP',
                    onclick: () => {
                        const q = filterInput.value.trim();
                        if (!q)
                            return toast('请先输入题名或关键词');
                        selectChallenge(q, q);
                    },
                }, icon('search'), '按此题名生成')),
            listWrap),
        toolbarWrap,
        metaBar,
        stageWrap,
        savedBar,
        footerWrap);

    let closeDlg = null;

    function filteredChallenges() {
        const q = state.filter.trim().toLowerCase();
        if (!q)
            return state.challenges;
        return state.challenges.filter(c =>
            c.title.toLowerCase().includes(q)
            || c.topic.toLowerCase().includes(q)
            || (c.category && c.category.toLowerCase().includes(q))
            || (c.flags || []).some(f => f.value.toLowerCase().includes(q)));
    }

    function selectChallenge(key, title) {
        state.selectedKey = key;
        state.selectedTitle = title || key;
        state.polished = false;
        state.savedInfo = null;
        state.error = '';
        renderList();
        void rebuildDraft();
    }

    async function rebuildDraft() {
        const seq = ++state.buildSeq;
        state.building = true;
        state.error = '';
        renderAll();
        try {
            const res = await call('session.wp.build', sid, state.selectedKey, {
                includeScripts: state.includeScripts,
                includeCommands: state.includeCommands,
                includePitfalls: state.includePitfalls,
                includeExcerpts: state.includeExcerpts,
            });
            if (state.disposed || seq !== state.buildSeq)
                return;
            state.selectedTitle = res.title || state.selectedTitle || '未命名题目';
            state.draftMarkdown = res.markdown || '';
            state.markdown = state.draftMarkdown;
            state.polished = false;
            state.stats = res.stats || null;
            state.statusLabel = res.statusLabel || '';
        }
        catch (err) {
            if (state.disposed || seq !== state.buildSeq)
                return;
            state.error = String(err?.message || err || '生成 WP 失败');
        }
        finally {
            if (!state.disposed && seq === state.buildSeq) {
                state.building = false;
                renderAll();
            }
        }
    }

    async function runAiPolish() {
        if (state.polishing || state.building || !state.markdown.trim())
            return;
        state.polishing = true;
        state.error = '';
        renderToolbar();
        renderMeta();
        renderFooter();
        try {
            const res = await call('session.wp.polish', sid, state.selectedKey || state.selectedTitle, {
                draftMarkdown: state.markdown,
                includeScripts: state.includeScripts,
                includeCommands: state.includeCommands,
                includePitfalls: state.includePitfalls,
                includeExcerpts: true,
            });
            if (state.disposed)
                return;
            if (res?.markdown) {
                state.markdown = res.markdown;
                state.polished = true;
                state.savedInfo = null;
                toast(`「${state.selectedTitle}」WP 已完成 AI 精修（不打断当前对话）`);
            }
        }
        catch (err) {
            if (!state.disposed)
                errorToast(err);
        }
        finally {
            if (!state.disposed) {
                state.polishing = false;
                renderAll();
            }
        }
    }

    async function saveFile(quickSave) {
        if (state.saving || !state.markdown.trim())
            return;
        state.saving = true;
        renderFooter();
        try {
            const res = await call('session.wp.save', sid, {
                title: state.selectedTitle || state.selectedKey || '未命名题目',
                selector: state.selectedKey || state.selectedTitle,
                markdown: state.markdown,
                format: state.format,
                quickSave,
            });
            if (state.disposed)
                return;
            if (res?.path) {
                state.savedInfo = res;
                renderSaved();
                toast(`已导出「${state.selectedTitle}」WP：${res.path}`, 'info', 4800);
            }
        }
        catch (err) {
            if (!state.disposed)
                errorToast(err);
        }
        finally {
            if (!state.disposed) {
                state.saving = false;
                renderFooter();
            }
        }
    }

    function renderList() {
        if (state.loadingList) {
            listWrap.replaceChildren(h('div', { class: 'wp-empty' }, h('span', { class: 'spinner' }), ' 正在识别本会话题目…'));
            return;
        }
        const list = filteredChallenges();
        if (!list.length) {
            listWrap.replaceChildren(h('div', { class: 'wp-empty' }, state.challenges.length
                ? '没有匹配的题目，可点右上角「按此题名生成」直接按关键词抽取。'
                : '本会话暂未检测到结构化题目，已自动使用当前对话内容生成 WP。'));
            return;
        }
        listWrap.replaceChildren(...list.map(c => {
            const [stLabel, stCls] = STATUS_BADGE[c.status] || STATUS_BADGE.noted;
            const active = state.selectedKey === c.id || state.selectedKey === c.topic || state.selectedKey === c.title;
            const firstFlag = c.flags?.[0]?.value || '';
            return h('button', {
                type: 'button',
                class: `wp-chal-row${active ? ' on' : ''}${stCls ? ` ${stCls}` : ''}`,
                title: `${c.topic}${firstFlag ? `\n${firstFlag}` : ''}\n点击预览并导出本题 WP（Shift+点击 直接保存 .md）`,
                onclick: (e) => {
                    if (e.shiftKey) {
                        void quickExportChallengeWp(sid, c.id, state.format);
                        return;
                    }
                    selectChallenge(c.id, c.title);
                },
            },
                h('span', { class: `wp-st ${stCls}` }, stLabel),
                c.category ? h('span', { class: 'wp-cat' }, c.points != null ? `${c.category} ${c.points}` : c.category) : null,
                h('span', { class: 'wp-cname' }, c.title),
                firstFlag ? h('code', { class: 'wp-flag-mini', dir: 'auto' }, firstFlag) : null,
                c.stats?.evidenceCount ? h('span', { class: 'wp-chip' }, `${c.stats.evidenceCount} 证据`) : null,
                c.stats?.stepCount ? h('span', { class: 'wp-chip' }, `${c.stats.stepCount} 步`) : null);
        }));
    }

    function renderToolbar() {
        const chk = (label, checked, onChange) => h('label', { class: 'wp-chk' },
            h('input', {
                type: 'checkbox',
                checked,
                onchange: (e) => {
                    onChange(Boolean(e.target.checked));
                    void rebuildDraft();
                },
            }),
            h('span', null, label));

        toolbarWrap.replaceChildren(
            h('div', { class: 'wp-opts' },
                chk('含求解脚本', state.includeScripts, v => { state.includeScripts = v; }),
                chk('含命令步骤', state.includeCommands, v => { state.includeCommands = v; }),
                chk('含踩坑记录', state.includePitfalls, v => { state.includePitfalls = v; }),
                chk('附对话原文', state.includeExcerpts, v => { state.includeExcerpts = v; })),
            h('div', { class: 'wp-tools-right' },
                state.polished ? h('button', {
                    type: 'button',
                    class: 'btn sm ghost',
                    title: '恢复为确定性直出的原始草稿',
                    onclick: () => {
                        state.markdown = state.draftMarkdown;
                        state.polished = false;
                        renderAll();
                    },
                }, icon('undo'), '还原草稿') : null,
                h('button', {
                    type: 'button',
                    class: `btn sm${state.polished ? '' : ' accent-soft'}`,
                    disabled: state.polishing || state.building || !state.markdown.trim(),
                    title: '使用侧信道模型把当前素材润色成结构更紧凑的规范 Writeup，不打断正在进行的对话',
                    onclick: () => void runAiPolish(),
                }, state.polishing ? h('span', { class: 'spinner' }) : icon('spark'), state.polishing ? 'AI 精修中…' : 'AI 精修 WP'),
                h('div', { class: 'seg wp-mode-seg' },
                    h('button', {
                        type: 'button',
                        class: state.viewMode === 'preview' ? 'on' : '',
                        onclick: () => { state.viewMode = 'preview'; renderToolbar(); renderStage(); },
                    }, '预览'),
                    h('button', {
                        type: 'button',
                        class: state.viewMode === 'source' ? 'on' : '',
                        onclick: () => { state.viewMode = 'source'; renderToolbar(); renderStage(); },
                    }, '源码编辑'))));
    }

    function renderMeta() {
        const parts = [];
        if (state.selectedTitle)
            parts.push(h('b', { class: 'wp-meta-title' }, state.selectedTitle));
        if (state.statusLabel)
            parts.push(h('span', { class: 'wp-meta-seg' }, state.statusLabel));
        if (state.stats) {
            parts.push(h('span', { class: 'wp-meta-seg' },
                `${state.stats.flags} Flag · ${state.stats.facts} 证据 · ${state.stats.steps} 步骤 · ${state.stats.scripts} 脚本`));
        }
        if (state.markdown)
            parts.push(h('span', { class: 'wp-meta-seg mono' }, `${state.markdown.length} 字`));
        if (state.polished)
            parts.push(h('span', { class: 'wp-meta-badge' }, icon('spark'), '已 AI 精修'));
        metaBar.replaceChildren(...parts);
    }

    function renderStage() {
        if (state.error) {
            stageWrap.replaceChildren(h('div', { class: 'wp-empty err' }, icon('alert'), ' ', state.error));
            return;
        }
        if (state.building && !state.markdown) {
            stageWrap.replaceChildren(h('div', { class: 'wp-empty' }, h('span', { class: 'spinner' }), ' 正在整理本题 Writeup…'));
            return;
        }
        if (state.viewMode === 'source') {
            const ta = h('textarea', {
                class: 'textarea wp-editor',
                spellcheck: 'false',
                'aria-label': 'Writeup Markdown 源码',
            });
            ta.value = state.markdown;
            ta.addEventListener('input', () => {
                state.markdown = ta.value;
                state.savedInfo = null;
                renderMeta();
                renderSaved();
            });
            stageWrap.replaceChildren(ta);
        }
        else {
            stageWrap.replaceChildren(h('div', { class: 'wp-preview md', html: renderMarkdown(state.markdown || '（暂无内容）') }));
        }
    }

    function renderSaved() {
        const info = state.savedInfo;
        savedBar.hidden = !info?.path;
        if (!info?.path)
            return;
        savedBar.replaceChildren(
            icon('check'),
            h('span', { class: 'wp-saved-path', title: info.path }, `已保存：${info.path}`),
            h('button', {
                type: 'button',
                class: 'btn sm ghost',
                onclick: () => void call('shell.open', info.path).catch(errorToast),
            }, icon('external'), '打开文件'),
            info.dir ? h('button', {
                type: 'button',
                class: 'btn sm ghost',
                onclick: () => void call('shell.open', info.dir).catch(errorToast),
            }, icon('folder'), '打开目录') : null);
    }

    async function batchExport(scope) {
        if (state.batchSaving || state.saving)
            return;
        state.batchSaving = true;
        renderFooter();
        try {
            const res = await call('session.wp.batchSave', sid, {
                scope,
                quickSave: true,
                includeScripts: state.includeScripts,
                includeCommands: state.includeCommands,
                includePitfalls: state.includePitfalls,
                includeExcerpts: state.includeExcerpts,
            });
            if (state.disposed)
                return;
            if (res?.dir) {
                state.savedInfo = { path: res.indexPath || res.dir, dir: res.dir };
                renderSaved();
                toast(`已批量导出 ${res.count} 题 WP 及总览目录至：${res.dir}`, 'info', 5200);
            }
        }
        catch (err) {
            if (!state.disposed)
                errorToast(err);
        }
        finally {
            if (!state.disposed) {
                state.batchSaving = false;
                renderFooter();
            }
        }
    }

    function renderFooter() {
        const disabled = state.saving || state.batchSaving || state.building || state.polishing || !state.markdown.trim();
        const solvedCount = state.challenges.filter(c => c.status === 'solved').length;
        const batchScope = solvedCount > 0 ? 'solved' : 'all';
        const batchLabel = solvedCount > 0 ? `批量导出 ${solvedCount} 道已解` : `批量导出全部 (${state.challenges.length})`;
        const saveTargetHint = !state.remote && state.sessionCwd ? `直接保存到当前工作区（${state.sessionCwd}）` : '直接保存到系统下载目录';
        footerWrap.replaceChildren(
            h('div', { class: 'wp-fmt-group', role: 'group', 'aria-label': '导出格式' },
                ...FORMATS.map(([val, lbl]) => h('button', {
                    type: 'button',
                    class: `wp-fmt-chip${state.format === val ? ' on' : ''}`,
                    onclick: () => { state.format = val; renderFooter(); },
                }, lbl))),
            h('span', { class: 'grow' }),
            state.challenges.length >= 2 ? h('button', {
                type: 'button',
                class: 'btn',
                disabled: state.building || state.polishing || state.saving || state.batchSaving,
                title: '一键把本会话多道题目的 WP 分别保存为独立 .md，并自动生成 README.md 赛题总览目录到 writeups/ 目录',
                onclick: () => void batchExport(batchScope),
            }, state.batchSaving ? h('span', { class: 'spinner' }) : icon('book'), batchLabel) : null,
            h('button', {
                type: 'button',
                class: 'btn ghost',
                onclick: () => closeDlg?.(),
            }, '关闭'),
            h('button', {
                type: 'button',
                class: 'btn',
                disabled,
                title: '一键复制当前 Markdown 正文，直接粘贴到比赛平台 WP 提交框或文档工具',
                onclick: () => {
                    copyText(state.markdown);
                    toast(`已复制「${state.selectedTitle}」Writeup Markdown`);
                },
            }, icon('copy'), '复制 Markdown'),
            h('button', {
                type: 'button',
                class: 'btn',
                disabled,
                title: '自选保存目录和文件名导出',
                onclick: () => void saveFile(false),
            }, icon('folder'), '另存为…'),
            h('button', {
                type: 'button',
                class: 'btn primary',
                disabled,
                title: saveTargetHint,
                onclick: () => void saveFile(true),
            }, state.saving ? h('span', { class: 'spinner' }) : icon('download'), `一键保存 .${state.format}`));
    }

    function renderAll() {
        renderList();
        renderToolbar();
        renderMeta();
        renderStage();
        renderSaved();
        renderFooter();
    }

    filterInput.addEventListener('input', () => {
        state.filter = filterInput.value;
        renderList();
    });
    filterInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.isComposing) {
            e.preventDefault();
            const q = filterInput.value.trim();
            if (!q)
                return;
            const list = filteredChallenges();
            if (list.length === 1)
                selectChallenge(list[0].id, list[0].title);
            else
                selectChallenge(q, q);
        }
    });

    closeDlg = openDialog({
        title: '一键导出题目 Writeup（WP）',
        message: '对话过程中随时可用，不打断运行中的 Agent：自动汇总选定题目的思路、证据、关键命令、Exploit 脚本与 Flag。',
        wide: true,
        body,
        onClose: () => { state.disposed = true; },
    });

    renderAll();

    // 拉取本会话题目列表并自动选中目标题或第一道已解题
    void (async () => {
        try {
            const res = await call('session.wp.list', sid);
            if (state.disposed)
                return;
            state.loadingList = false;
            state.challenges = Array.isArray(res?.challenges) ? res.challenges : [];
            state.sessionCwd = res?.cwd || '';
            state.remote = Boolean(res?.remote);

            const wanted = String(opts.topic || '').trim();
            if (wanted) {
                const hit = state.challenges.find(c => c.id === wanted || c.topic === wanted || c.title === wanted)
                    || state.challenges.find(c => c.title.toLowerCase().includes(wanted.toLowerCase()) || c.topic.toLowerCase().includes(wanted.toLowerCase()));
                if (hit) {
                    state.selectedKey = hit.id;
                    state.selectedTitle = hit.title;
                }
                else {
                    state.selectedKey = wanted;
                    state.selectedTitle = wanted;
                }
            }
            else if (state.challenges.length) {
                state.selectedKey = state.challenges[0].id;
                state.selectedTitle = state.challenges[0].title;
            }
            else {
                state.selectedKey = '';
                state.selectedTitle = res?.title || '当前会话题目';
            }
            renderAll();
            await rebuildDraft();
        }
        catch (err) {
            if (!state.disposed) {
                state.loadingList = false;
                state.error = String(err?.message || err || '读取会话题目列表失败');
                renderAll();
            }
        }
    })();

    return closeDlg;
}
