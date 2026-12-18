import { clear, h, icon, isRemote } from './dom.js';

// Never present the saved, machine-wide switch as an effective SSH permission.
export function remoteComputerSession(state, loc) {
    return Boolean(state?.remote || isRemote(state?.cwd || loc || ''));
}

// Session snapshots can contain typed text, clipboard content, window
// titles and screenshots. Use only known operation names and status lines.
const actions = {
    screenshot: '截取屏幕', read_screen: '识别文字', list_displays: '查看显示器', cursor_position: '查看指针位置',
    mouse_move: '移动指针', left_click: '单击', right_click: '右击', middle_click: '中键单击', double_click: '双击',
    triple_click: '三击', mouse_down: '按下鼠标', mouse_up: '松开鼠标', left_click_drag: '拖动', scroll: '滚动',
    type: '输入文字', key: '键盘操作', wait: '等待', wait_for: '等待目标', clipboard_get: '读取剪贴板',
    clipboard_set: '写入剪贴板', list_windows: '查看窗口', focus_window: '切换窗口', window_action: '调整窗口',
    open_app: '打开应用', ui_tree: '查找控件', click_element: '点击控件', type_element: '在控件中输入',
    sequence: '连续操作',
};
const phases = new Set(['正在确认目标窗口', '正在执行单步操作', '正在等待界面反馈', '正在核对点击区域', '用户已接管']
    .map(text => 'Freefall · ' + text));
phases.add('未找到原生控件，正在本机识别窗口文字…');
const receipts = new Set(['界面已变化', '未检测到变化', '窗口已切换', '需要重新观察', '已确认目标窗口', '已核对步骤']
    .map(text => 'Freefall · ' + text));

export function computerAction(it) {
    const key = it?.input?.action;
    return typeof key === 'string' && Object.hasOwn(actions, key) ? actions[key] : '电脑操作';
}

export function computerFeedback(it) {
    if (it.status === 'running') {
        const text = typeof it.progress === 'string' ? it.progress.slice(-4096) : '';
        const lines = text.split(/\r?\n/).filter(line => phases.has(line));
        return lines.slice(-12).join('\n') || '正在准备电脑操作';
    }
    const value = typeof it.display === 'string' ? it.display : '';
    if (receipts.has(value) || /^(?:\d{1,5} (?:个窗口|个控件|块屏幕)|已中断|已拒绝|控件已就绪|窗口已就绪|已通过屏幕识别找到文字)$/.test(value))
        return value;
    return it.status === 'done' ? '步骤已结束' : it.status === 'denied' ? '已拒绝' : '步骤未完成';
}

export function activeComputer(view) {
    if (!Array.isArray(view?.items) || view.offline || view.connecting || !(view.state?.running || view.state?.workflow?.active))
        return null;
    for (let i = view.items.length - 1; i >= 0; i--) {
        const it = view.items[i];
        if (it.kind === 'user' && !it.step) break;
        if (it.kind === 'tool' && it.name === 'Computer' && it.status === 'running') return it;
    }
    return null;
}

function screenLabel(d) {
    if (!d || !Number.isSafeInteger(d.width) || !Number.isSafeInteger(d.height) ||
        d.width <= 0 || d.height <= 0) return '';
    const screen = d.primary ? '主屏' : Number.isSafeInteger(d.index) ? '屏幕 ' + d.index : '副屏';
    const scale = Number.isFinite(d.scaleFactor) && d.scaleFactor > 0 ? ' · ' + Math.round(d.scaleFactor * 100) + '%' : '';
    return screen + ' · ' + d.width + ' × ' + d.height + scale;
}

// Show only explicitly selected technical fields. A title, a raw system error
// or the foreground window returned by a previous build may contain user data.
export function computerCapabilities(report) {
    const screens = Array.isArray(report?.displays) ? report.displays.map(screenLabel).filter(Boolean) : [];
    const windows = report?.windowCount;
    const hasCount = Number.isSafeInteger(windows) && windows >= 0;
    const languages = Array.isArray(report?.ocr?.languages) ? report.ocr.languages
        .filter(tag => typeof tag === 'string' && /^[a-z]{2,8}(?:-[a-z0-9]{1,8})*$/i.test(tag) && tag.length <= 64)
        .slice(0, 4).map(tag => ({ zh: '中文', en: '英语', ja: '日语', ko: '韩语' }[tag.split('-')[0]] ?? tag)) : [];
    return [
        {
            id: 'controls', icon: 'keyboard', label: '鼠标和键盘', ready: report?.controls === true,
            hint: '检查点击、滚动和键盘输入所需的组件。',
            detail: report?.nut ? '已加载 nut.js 键鼠组件。' : '可使用 Windows 内置键鼠支持。',
            remedy: '退出并重新启动 JANUS。仍无法加载时，请重新安装完整的 Windows 版。',
        },
        {
            id: 'capture', icon: 'monitor', label: '屏幕截图', ready: report?.capture === true && screens.length > 0,
            hint: '检查截图接口、屏幕分辨率和缩放比例。',
            detail: screens.join('\n'),
            remedy: screens.length ? '截图接口未就绪。请重启 JANUS，再检测一次。' :
                '未检测到可用屏幕。请解锁 Windows，确认显示器已连接，再检测一次。',
        },
        {
            id: 'uia', icon: 'layers', label: '窗口和控件', ready: report?.uia === true,
            hint: '检查 Windows 能否识别窗口和原生控件。',
            detail: hasCount ? '可见窗口 ' + windows + ' 个。' + (windows === 0 ? '请先打开目标窗口。' : '') :
                'Windows UI 自动化接口可用。',
            remedy: '请确认本机可以运行 Windows PowerShell，再重新检测。' +
                (report?.capture === true && screens.length ? '也可以先按截图定位。' : ''),
        },
        {
            id: 'ocr', icon: 'file', label: '本地文字识别', ready: report?.ocr?.available === true && languages.length > 0,
            hint: '检查 Windows OCR 语言。支持图片附件和屏幕文字。',
            detail: '可用语言 · ' + [...new Set(languages)].join('、'),
            remedy: '请在 Windows 语言选项里检查文字识别组件。也可使用窗口控件读取文字。',
        },
    ];
}

export function mountComputerStatus(el, { windows, remote, plan, enabled, save, check, screenEnabled, saveScreen }) {
    let disposed = false, saving = false, checking = false;
    const scope = h('span', { class: 'computer-scope', role: 'status' });
    const error = h('p', { role: 'alert', class: 'computer-error', hidden: true });
    const toggle = h('button', {
        type: 'button', role: 'switch', class: 'toggle computer-toggle', disabled: !windows,
        'aria-label': '允许 JANUS 操作本机电脑', onclick: () => updateSwitch(),
    });
    const autoScope = h('span', { class: 'computer-scope', role: 'status' });
    const auto = h('button', {
        type:'button', role:'switch', class:'toggle computer-auto-screen', disabled:!windows,
        'aria-label':'找不到控件时自动识别屏幕文字', onclick: () => updateSwitch(true),
    });
    function paintSwitch() {
        const allow = screenEnabled?.() !== false;
        auto.classList.toggle('on', allow);
        auto.setAttribute('aria-checked', String(allow));
        auto.setAttribute('aria-disabled', String(!windows || saving));
        autoScope.textContent = allow ? '已开启' : '已关闭';
        const on = windows && enabled();
        toggle.classList.toggle('on', on);
        toggle.setAttribute('aria-checked', String(on));
        toggle.setAttribute('aria-disabled', String(!windows || saving));
        scope.textContent = !windows ? '不支持' : saving ? '保存中…' : on ? '已开启' : '已关闭';
    }
    async function updateSwitch(screen = false) {
        if (!windows || disposed || saving) return;
        saving = true;
        error.hidden = true;
        paintSwitch();
        try {
            if (screen) await saveScreen(!screenEnabled());
            else await save(!enabled());
        }
        catch {
            if (disposed) return;
            error.textContent = '开关未保存。请检查本机设置目录是否可写，再试一次。';
            error.hidden = false;
        } finally {
            saving = false;
            if (!disposed) paintSwitch();
        }
    }
    paintSwitch();

    const summary = h('span', { class: 'computer-summary', role: 'status', 'aria-atomic': 'true' }, '尚未检测');
    const button = h('button', { type: 'button', class: 'btn sm computer-check', onclick: inspect },
        icon('pulse'), '检测操控环境');
    const health = h('ul', { class: 'computer-health', 'aria-label': '本机检测结果' });
    function paintHealth(report) {
        const capabilities = computerCapabilities(report);
        clear(health, capabilities.map(c => {
            const state = checking ? 'pending' : !report ? 'idle' : c.ready ? 'ready' : 'unavailable';
            const status = { pending: '检测中', idle: '待检测', ready: '已就绪', unavailable: '不可用' }[state];
            return h('li', { 'data-capability': c.id, 'data-state': state },
                h('span', { class: 'computer-symbol' }, icon(c.icon)),
                h('b', null, c.label),
                h('span', { class: 'computer-badge' },
                    report ? icon(c.ready ? 'check' : 'alert') : null, status),
                h('span', { class: 'computer-detail' }, !report ? c.hint : c.ready ? c.detail : c.remedy));
        }));
        return capabilities.filter(c => c.ready).length + ' / ' + capabilities.length;
    }
    async function inspect() {
        if (!windows || disposed || checking) return;
        checking = true;
        health.setAttribute('aria-busy', 'true');
        button.setAttribute('aria-disabled', 'true');
        clear(button, h('span', { class: 'spinner' }), '正在检测…');
        summary.textContent = '正在检查本机组件';
        paintHealth();
        let result;
        try { result = await check(); }
        catch { /* The inline retry message must not include raw IPC errors. */ }
        if (disposed) return;
        checking = false;
        health.removeAttribute('aria-busy');
        button.removeAttribute('aria-disabled');
        clear(button, icon('refresh'), '重新检测');
        if (result?.platform !== 'win32') {
            paintHealth();
            summary.textContent = '未取得检测结果，请重试。';
            return;
        }
        const ready = paintHealth(result);
        summary.textContent = ready + ' 项就绪 · ' + new Date().toLocaleTimeString('zh-CN', { hour12: false });
    }
    paintHealth();

    const reason = !windows ? '电脑操作目前仅支持 Windows。' :
        remote ? '当前是 SSH 项目。请切换到本机项目，远程会话无法操作本机桌面。' :
        plan ? '当前处于计划模式。要点击或输入，请先在输入框左下角切换权限模式。' : '';
    el.append(h('div', { class: 'computer-status' },
        h('div', { class: 'group computer-access' },
            h('div', { class: 'computer-line' }, h('b', null, '允许操作本机电脑'), scope, toggle),
            h('p', null, '所有本机 Windows 会话共用此开关。SSH 会话无法使用此工具。'),
            windows ? h('div', { class: 'computer-steps' },
                h('b', null, 'Freefall 逐步操作'),
                h('p', null, '操作前核对窗口，执行一步后等待界面反馈。目标变化时重新观察，连续没有进展时会阻止重复操作。'),
                h('p', null, '操作期间，快速连按两次 Esc，或直接点击、滚动、明显移动鼠标即可接管。部分触控板可能无法触发。'),
                h('p', null, '点输入框上方的「接管」或在 JANUS 中按 ', h('kbd', null, 'Ctrl+.'), '，可中断本轮并暂停消息队列。')) : null,
            windows && screenEnabled && saveScreen ? h('div', { class:'computer-fallback' },
                h('div', { class:'computer-line' }, h('b', null, '找不到控件时自动识别屏幕文字'), autoScope, auto),
                h('p', null, '开启电脑操作后生效。先查找原生控件，再用本机文字识别定位前台窗口。两次识别都找到唯一目标才会继续，输入前还会核对真实输入框。'),
                h('p', null, '自动定位只在本机处理画面。单独请求截图或读取文字时，内容可能发送给当前模型。')) : null,
            error,
            reason ? h('div', { class: 'computer-reason' }, icon(remote ? 'server' : 'info'), h('span', null, reason)) : null),
        windows ? h('section', { class: 'computer-inspection', 'aria-label': '环境自检' },
            h('div', { class: 'computer-line' }, h('h2', null, '环境自检'), summary, button),
            h('p', null, '自检按需准备随包组件，不会截屏、输入或开启电脑操作。'),
            health) : null,
        windows ? h('section', { class: 'computer-help', 'aria-label': '操作说明' },
            h('h2', null, '开始使用'),
            h('p', null, '说清窗口标题、控件名称和停止位置。例如「等到项目周报窗口的预览按钮可用，点一次，然后停下」。同名控件可用自动化 ID 区分。'),
            h('p', null, '目标窗口应完整显示在同一块屏幕上。若有同名按钮、遮挡或位置变化，JANUS 会停止。请避开密码和验证码。'),
            h('p', null, '只需提取图片文字时，把图片添加到输入框，点「提取文字」校对。此操作无需开启电脑权限。'),
            h('p', null, '普通点击、输入和截图可在确认卡片中授权本次会话。读取剪贴板、关闭窗口或打开应用仍需单独确认。'),
            h('p', null, '在 JANUS 中按 Esc 或点「停止」可中断运行。关闭电脑操作开关会清除会话授权。')) : null));
    return () => { disposed = true; };
}
