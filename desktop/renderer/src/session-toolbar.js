import { h, icon } from './dom.js';
import { showMenu } from './ui.js';

// The same controls serve the wide bar and the overflow menu. Only CSS decides
// what fits. Read the layout once on menu open, never during streaming or ticks.
export function createSessionToolbar({
    leadBtns, wsBtn, crumbSep, titleBtn, domainPill, runPill, statusBar,
    teamPill, cachePill, subagentsPill, stepsPill, challengeBtn, kbBtn, wpBtn, viewBtn,
    focusBtn, topSep, wsOpenSplit, wsOpenMain, wsOpenDrop, topDock, shareBtn, termBtn,
}) {
    let popup;
    const more = h('button', {
        type: 'button', class: 'st-more icon-btn no-drag',
        title: '更多会话操作', 'aria-label': '更多会话操作',
        'aria-haspopup': 'menu', 'aria-expanded': 'false',
        onclick: () => popup?.el.isConnected ? popup.close(true) : openOverflow('first'),
        onkeydown: e => {
            if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return;
            e.preventDefault();
            openOverflow(e.key === 'ArrowUp' ? 'last' : 'first');
        },
    }, icon('more'));
    const el = h('header', { class: 'topbar session-toolbar drag' },
        leadBtns, wsBtn, crumbSep, titleBtn, domainPill, runPill, statusBar,
        h('div', { class: 'grow', 'aria-hidden': 'true' }),
        teamPill, cachePill, subagentsPill, stepsPill, challengeBtn, kbBtn, wpBtn, viewBtn,
        focusBtn, topSep, wsOpenSplit, topDock, more);

    // A control explicitly hidden by the current mode must stay unavailable.
    // A control hidden by a container query can still open a nested menu.
    const visible = button => button.getClientRects().length > 0;
    const anchor = button => visible(button) ? button : more;
    function openOverflow(start) {
        const items = [];
        let modifiers;
        function add(button, label, glyph, desc) {
            if (button.closest('[hidden]') || visible(button)) return;
            items.push({
                label, icon: glyph, desc, disabled: button.disabled,
                onClick: () => {
                    if (button.disabled || button.closest('[hidden]')) return;
                    // Keep Alt/Shift shortcuts for the knowledge and export actions.
                    if (modifiers?.shiftKey || modifiers?.altKey)
                        button.dispatchEvent(new MouseEvent('click', modifiers));
                    else button.click();
                },
            });
        }
        add(domainPill, domainPill.textContent || '切换模式', 'layers');
        if (teamPill) add(teamPill, teamPill.textContent || '多智能体团队', 'layers', 'Alt+T');
        if (cachePill) add(cachePill, cachePill.textContent || '执行轨迹与缓存', 'pulse', 'Alt+J');
        add(stepsPill, stepsPill.querySelector('.short')?.textContent || '会话计划', 'list');
        add(subagentsPill, subagentsPill.textContent || '子 Agent', 'message');
        const badge = challengeBtn.querySelector('.chal-badge:not([hidden])');
        add(challengeBtn, badge ? `加题/爬题 · ${badge.textContent}` : '加题/爬题', 'target', '/ctf');
        add(kbBtn, '知识库', 'shield', 'Ctrl+Shift+K');
        add(wpBtn, '导出 WP', 'book', '/wp');
        add(viewBtn, '对话视图', 'list', 'Ctrl+O');
        add(wsBtn, '项目菜单', 'folder');
        add(wsOpenMain, wsOpenMain.title.split('\n')[0] || '打开工作区', 'folder');
        add(wsOpenDrop, '更多工作区打开方式', 'down');
        add(shareBtn, '分享或导出会话', 'share');
        add(termBtn, '终端', 'terminal', 'Ctrl+`');
        if (!items.length) return;
        // Use the shared focus-managed picker for arrows, Home/End and Escape.
        popup = showMenu(more, items, { width: 264, alignRight: true, formPicker: start });
        popup.el.classList.remove('daily-project-menu');
        popup.el.setAttribute('aria-label', more.title);
        popup.el.addEventListener('click', e => {
            modifiers = { altKey: e.altKey, shiftKey: e.shiftKey };
        }, true);
    }
    return { el, anchor };
}
