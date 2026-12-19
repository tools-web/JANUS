import { clear, h, icon, isRemote } from './dom.js';

// Never present the saved, machine-wide switch as an effective SSH permission.
export function remoteComputerSession(state, loc) {
    return Boolean(state?.remote || isRemote(state?.cwd || loc || ''));
}

// Session snapshots can contain typed text, clipboard content, window
// titles and screenshots. Use only known operation names and status lines.
const actions = {
    screenshot: '截取屏幕', read_screen: '识别文字', read_window: '读取窗口文字', list_displays: '查看显示器', cursor_position: '查看指针位置',
    mouse_move: '移动指针', left_click: '单击', right_click: '右击', middle_click: '中键单击', double_click: '双击',
    triple_click: '三击', mouse_down: '按下鼠标', mouse_up: '松开鼠标', left_click_drag: '拖动', scroll: '滚动',
    type: '输入文字', key: '键盘操作', wait: '等待', wait_for: '等待目标', clipboard_get: '读取剪贴板',
    clipboard_set: '写入剪贴板', list_windows: '查看窗口', focus_window: '切换窗口', window_action: '调整窗口',
    open_app: '打开应用', ui_tree: '查找控件', click_element: '点击控件', type_element: '在控件中输入',
    sequence: '连续操作',
};
// An application category belongs to one step only. A window switch never
// identifies the next target. Avoid inferring it from paths, titles or hints.
const applications = {
    browser: { label: '浏览器', check: '请核对目标标签页和页面提示。' },
    editor: { label: '编辑器', check: '请核对文档内容和保存状态。' },
    calculator: { label: '计算器', check: '请核对输入的算式和计算结果。' },
    spreadsheet: { label: '电子表格', check: '请核对目标工作表、单元格和保存状态。' },
    files: { label: '文件管理器', check: '请核对目标文件夹和文件列表。' },
    presentation: { label: '演示文稿', check: '请核对幻灯片页码、所选对象和保存状态。' },
    other: { label: '其他应用', check: '请核对目标窗口中的实际结果。' },
};
function application(it) {
    const data = it?.computerFeedback;
    const key = data && Object.hasOwn(data, 'app') ? data.app : null;
    return typeof key === 'string' && Object.hasOwn(applications, key) ? applications[key] : null;
}
const phases = new Map([
    ['Freefall · 正在确认目标窗口', 'target'], ['Freefall · 正在核对点击区域', 'target'],
    ['Freefall · 正在执行单步操作', 'action'], ['未找到原生控件，正在本机识别窗口文字…', 'action'],
    ['Freefall · 正在等待界面反馈', 'review'], ['Freefall · 正在验证预期结果', 'review'],
    ['Freefall · 用户已接管', null],
]);
const steps = [['target', '确认目标'], ['action', '执行动作'], ['review', '回看界面']];
const outcomes = {
    verified: { text: '已核对预期控件', tone: 'verified', phase: 'review' },
    changed: { text: '界面已变化', tone: 'observed', phase: 'review',
        hint: '已看到界面变化。请核对目标状态，再决定下一步。' },
    unchanged: { text: '未检测到变化', phase: 'review',
        hint: '先等窗口响应，再检查目标控件。已经提交的操作请勿重复。' },
    switched: { text: '窗口已切换', phase: 'review',
        hint: '确认新窗口是否符合预期。若要继续原任务，请切回原窗口并重新定位。' },
    mismatch: { text: '未确认预期控件', phase: 'review',
        hint: '动作已发出。先检查目标控件和提示信息，确认结果后再继续。' },
    unavailable: { text: '需要重新观察', phase: 'review',
        hint: '请让目标窗口保持可见，重新读取控件或截取目标区域，核对上一步的结果。' },
    stalled: { text: '已阻止重复操作', phase: 'target',
        hint: '相同操作未取得进展。请检查是否有弹窗或禁用的控件，改用其他入口。' },
    stale: { text: '目标已变化', phase: 'target',
        hint: '先重新读取窗口。按坐标操作时，请根据新截图重新定位。' },
    blocked: { text: '操作已暂停', hint: '请先核对目标窗口和操作权限，再从当前状态继续。' },
    interrupted: { text: '已中断', hint: '继续前请先检查当前窗口，确认已完成的步骤。' },
};
const receipts = new Map(Object.entries(outcomes).map(([key, item]) => ['Freefall · ' + item.text, key]));

function resultCode(it) {
    if (it.status === 'denied') return undefined;
    if (it.display === '已中断') return 'interrupted';
    const code = it.computerFeedback?.reason;
    const result = typeof code === 'string' && Object.hasOwn(outcomes, code) ? code : receipts.get(it.display);
    if (it.status === 'error' && (result === 'verified' || result === 'changed')) return undefined;
    return result;
}

export function computerAction(it) {
    const key = it?.input?.action;
    const action = typeof key === 'string' && Object.hasOwn(actions, key) ? actions[key] : '电脑操作';
    const app = application(it);
    return app ? app.label + ' · ' + action : action;
}

export function computerFeedback(it) {
    if (it.status === 'running') {
        const text = typeof it.progress === 'string' ? it.progress.slice(-4096) : '';
        const lines = text.split(/\r?\n/).filter(line => phases.has(line));
        return lines.slice(-12).join('\n') || '正在准备电脑操作';
    }
    const value = typeof it.display === 'string' ? it.display : '';
    const code = resultCode(it);
    if (code && value !== '已中断') return 'Freefall · ' + outcomes[code].text;
    if (/^(?:Freefall · (?:已确认目标窗口|已核对步骤)|\d{1,5} (?:个窗口|个控件|块屏幕)|已中断|已拒绝|控件已就绪|窗口已就绪|已通过屏幕识别找到文字)$/.test(value))
        return value;
    return it.status === 'done' ? '步骤已结束' : it.status === 'denied' ? '已拒绝' : '步骤未完成';
}

// Only the structured receipt may supply timings. The model's text and
// the native tool output can contain lookalike status lines and user data.
export function computerStep(it) {
    const live = it.status === 'running';
    const history = computerFeedback(it);
    const text = history.split('\n').at(-1);
    const data = live ? null : it.computerFeedback;
    const code = live ? null : resultCode(it);
    const result = outcomes[code];
    // Read-only searches can emit just the OCR notice without any action.
    const phase = live ? (history.includes('Freefall · ') ? phases.get(text) : null) : data?.phase ?? result?.phase;
    const index = steps.findIndex(([key]) => key === phase);
    const tone = live ? 'running' : result?.tone ?? (result || it.status === 'error' ? 'attention' : 'idle');
    const app = application(it);
    // Reaching review proves the action was dispatched. Neither a changed
    // window nor a matching control is proof of a save or submission.
    const sent = index === 2;
    const reviewed = app && sent && !live;
    let hint = result?.hint ?? (it.status === 'error' ? '请先检查窗口和控件状态，确认哪些操作已经生效。' : '');
    if (reviewed && (code === 'verified' || code === 'changed')) hint = app.check;
    if (reviewed && (code === 'unchanged' || code === 'mismatch')) hint = app.check + '先不要重复操作。';
    return { live, text, index, tone, hint, app: app?.label,
        steps: index < 0 ? [] : steps.map(([key, label], i) => {
            const ms = data?.[key + 'Ms'];
            const state = i < index ? 'done' : i > index ? 'pending' : tone;
            if (app && key === 'action') {
                if (sent) label = '动作已发出';
                else if (!live) label = index === 0 ? '尚未执行' : '执行待核对';
            }
            if (reviewed && key === 'review') label = code === 'verified' ? '已核对控件' : '结果待核对';
            return { key, label, state, duration: i <= index && Number.isSafeInteger(ms) && ms >= 0 && ms <= 3600000
                ? (ms < 10000 ? ms + ' ms' : (ms / 1000).toFixed(1) + ' s') : '' };
        }) };
}

export function computerStepDetail(it) {
    const step = computerStep(it);
    const labels = { running: '进行中', done: '已完成', pending: '未执行', attention: '需核对',
        verified: '已验证', observed: '已观察', idle: '已结束' };
    return h('div', { class: 'io computer-step', 'data-tone': step.tone },
        step.steps.length ? h('ol', { class: 'computer-track', 'aria-label': '电脑操作阶段' },
            step.steps.map(({ key, label, duration, state }, i) => h('li',
                { 'data-stage': key, 'data-state': state, 'aria-current': state === 'running' ? 'step' : null,
                    'aria-label': [key === 'target' && step.app, label, labels[state], duration].filter(Boolean).join('，') },
                h('span', { class: 'step-indicator' },
                    state === 'done' || state === 'verified' ? icon('check') : state === 'attention' ? icon('alert') : i + 1),
                h('span', { class: 'step-name' }, label),
                duration ? h('span', { class: 'step-duration' }, duration) : null))) : null,
        h('div', { class: 'computer-result' },
            h('span', { class: step.live ? 'live-out' : 'result-label' }, step.text),
            step.hint ? h('span', { class: 'recovery' }, step.hint) : null));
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
                h('p', null, '展开电脑步骤可查看各阶段耗时。看到「界面已变化」时，还需核对目标状态。「已核对预期控件」仅表示找到了指定控件。'),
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
