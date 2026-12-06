import { clear, h, icon } from './dom.js';

let sequence = 0;
const identity = (input) => JSON.stringify([
    input.integration, input.name, input.type, input.apiMode, input.baseURL,
    input.model, input.apiKey, input.auth,
]);
const sourceLabel = (source) => source === 'server-reported' ? '服务报告，未验证推理' : '未知';
const knownContext = (value) => Number.isSafeInteger(value) && value > 0;
const reported = (capability) => capability?.source === 'server-reported';

export function canAdoptLocalCapabilities(report) {
    return report?.selectedModel?.match === 'exact'
        && report.checks?.some(check => check.name === 'models' && check.status === 'ok')
        && ((reported(report.capabilities?.vision) && typeof report.capabilities.vision.value === 'boolean')
            || (reported(report.capabilities?.contextWindow) && knownContext(report.capabilities.contextWindow.value)));
}

/** A user-triggered, cancellable metadata check. It never sends inference input. */
export function createLocalCheckPanel({ call, getInput, onModels, onCapabilities, subscribe }) {
    let generation = 0;
    let active = null;
    let disposed = false;
    let report = null;
    let reportIdentity = null;
    const result = h('div', { class: 'local-check-result', role: 'status', 'aria-live': 'polite' });
    const launcher = createLaunchControls({ call, getInput, subscribe, afterReady: () => { void check(); } });
    const checkButton = h('button', { class: 'btn sm', 'data-local-action': 'check' }, icon('pulse'), '检查本地服务');
    const cancelButton = h('button', { class: 'btn sm ghost', 'data-local-action': 'cancel', hidden: true }, '取消检查');
    const adoptButton = h('button', { class: 'btn sm', 'data-local-action': 'adopt', hidden: true }, '采用已报告能力');
    const el = h('div', { class: 'local-provider-check', 'data-local-state': 'idle' },
        launcher.element,
        h('div', { class: 'local-check-heading' }, h('b', null, '② 检查服务与模型'),
            h('span', { class: 'field-hint' }, '只读取此地址的状态和模型信息，不发送会话、文件或测试提示词。')),
        h('div', { class: 'local-check-actions' }, checkButton, cancelButton, adoptButton), result,
        h('details', {class:'field-hint','data-local-tool-diagnostic':'help'},
            h('summary', null, '工具调用体检：区分模型没有选、服务不接受、回执没读到'),
            h('p', null, '这是单独的人工测试，不会在检查服务时运行。先确认已在服务端加载模型，再到源码根目录（便携版为 JANUS/resources/app）打开终端，用 Node.js 22+ 运行以下命令，把端口和模型 ID 换成实际值。'),
            h('code', null, 'node scripts/model-probe/receipt-check.mjs --url http://127.0.0.1:1234/v1/chat/completions --model "已加载模型ID"'),
            h('p', null, '最多 3 次本机请求，只用固定的虚拟回执，不挂载实际工具、不读取密钥。如果本机服务本身转发云端，它可能按自己的设置计费。')));

    const buttons = (running) => {
        checkButton.disabled = running;
        cancelButton.hidden = !running;
    };
    const idle = (message = '尚未检查。可先用上方「本地引擎」在 JANUS 内启动模型，再检查此服务；不会自动安装引擎或下载模型。') => {
        el.setAttribute('data-local-state', 'idle');
        buttons(false);
        adoptButton.hidden = true;
        clear(result, h('p', { class: 'field-hint' }, message));
    };
    const forget = () => {
        generation++;
        const request = active;
        active = null;
        report = null;
        reportIdentity = null;
        return request;
    };
    const abort = async (request) => {
        if (!request) return { cancelled: false };
        try { return await call('config.localCheck.cancel', request.id); }
        catch { return { cancelled: false, failed: true }; }
    };
    const invalidate = () => {
        const request = forget();
        void abort(request);
        if (!disposed) idle('连接或模型设置已改变，请重新检查。原检查结果不会应用到新设置。');
    };
    const cancel = async () => {
        const request = forget();
        const current = generation;
        buttons(false);
        adoptButton.hidden = true;
        el.setAttribute('data-local-state', 'cancelling');
        clear(result, h('p', { class: 'field-hint' }, '正在取消检查…'));
        const response = await abort(request);
        if (disposed || current !== generation) return;
        el.setAttribute('data-local-state', response.failed ? 'cancel-error' : 'cancelled');
        clear(result, h('p', { class: 'field-hint' }, response.failed
            ? '取消请求未获确认；已丢弃本次结果。服务检查会在短超时后结束。'
            : response.cancelled ? '检查已取消。' : '已停止接收本次结果；检查可能已经结束。'));
    };
    const showReport = (value) => {
        report = value;
        el.setAttribute('data-local-state', value.status || 'partial');
        buttons(false);
        const vision = value.capabilities?.vision;
        const context = value.capabilities?.contextWindow;
        const visionText = vision?.value === true ? '支持' : vision?.value === false ? '不支持' : '未知';
        const contextText = knownContext(context?.value) ? `${context.value.toLocaleString()} tokens` : '未知';
        const selected = value.selectedModel;
        const selection = selected?.match === 'exact' ? '模型 ID 精确匹配。'
            : selected?.match === 'missing' ? '当前模型 ID 不在服务返回的列表中；请从模型列表选择，或核对手动填写的 ID。'
                : '请从模型列表选择模型，再检查其能力。';
        clear(result,
            h('p', { class: 'local-check-status' }, value.message || '检查结束；请查看已报告信息。'),
            h('p', { class: 'field-hint' }, selection),
            h('div', { class: 'local-check-capabilities' },
                h('div', null, h('b', null, '图片'), h('span', null, visionText), h('small', null, sourceLabel(vision?.source))),
                h('div', null, h('b', null, '上下文'), h('span', null, contextText), h('small', null, sourceLabel(context?.source)))),
            h('p', { class: 'field-hint' }, `工具调用尚未测试。${Number.isFinite(value.ms) ? ` 本次状态检查 ${(Math.max(0, value.ms) / 1000).toFixed(1)}s。` : ''}`),
            value.endpoint?.local === false ? h('p', { class: 'field-hint' }, '此地址不在本机。建议设置 API Key，并只连接你信任的服务。') : null,
            vision?.value === false ? h('p', { class: 'field-hint' }, '若采用“不支持图片”，发送图片会保留草稿和附件并提示换模型或开启视觉，不会静默删图。') : null,
            h('p', { class: 'field-hint' }, '检查不会自动切换模型或修改能力。采用报告后仍需点击“保存”；服务报告不代表实际推理已通过。'));
        adoptButton.hidden = !canAdoptLocalCapabilities(value);
        adoptButton.disabled = false;
    };
    const check = async () => {
        if (disposed) return;
        const previous = forget();
        void abort(previous);
        const current = generation;
        const input = getInput();
        const fingerprint = identity(input);
        const id = `local-${Date.now().toString(36)}-${(++sequence).toString(36)}`;
        active = { id };
        el.setAttribute('data-local-state', 'checking');
        buttons(true);
        adoptButton.hidden = true;
        clear(result, h('p', { class: 'field-hint' }, h('span', { class: 'spinner' }), '正在读取服务状态与模型信息…'));
        try {
            const value = await call('config.localCheck', id, input);
            if (disposed || current !== generation) return;
            if (fingerprint !== identity(getInput())) {
                active = null;
                idle('连接或模型设置已改变，未采用旧结果。请重新检查。');
                return;
            }
            active = null;
            if (!value || value.requestId !== id) {
                idle('检查响应与当前请求不匹配，未采用任何结果。请重新检查。');
                return;
            }
            reportIdentity = fingerprint;
            if (Array.isArray(value.models) && value.checks?.some(item => item.name === 'models' && item.status === 'ok'))
                onModels?.(value.models.map(item => item.id).filter(id => typeof id === 'string'));
            showReport(value);
        }
        catch {
            if (disposed || current !== generation) return;
            active = null;
            el.setAttribute('data-local-state', 'error');
            buttons(false);
            clear(result, h('p', { class: 'field-hint' }, '服务检查未完成。请检查地址并重试；没有修改模型或能力设置。'));
        }
    };
    checkButton.addEventListener('click', () => { void check(); });
    cancelButton.addEventListener('click', () => { void cancel(); });
    adoptButton.addEventListener('click', () => {
        if (disposed || !canAdoptLocalCapabilities(report) || reportIdentity !== identity(getInput())) return;
        const note = onCapabilities?.({
            vision: reported(report.capabilities?.vision) ? report.capabilities.vision : { value: null, source: 'unknown' },
            contextWindow: reported(report.capabilities?.contextWindow) ? report.capabilities.contextWindow : { value: null, source: 'unknown' },
        });
        adoptButton.disabled = true;
        result.append(h('p', { class: 'field-hint' }, note || '已填入表单，点击“保存”后生效。'));
    });
    idle();
    return { element: el, check, cancel, invalidate, dispose() {
        if (disposed) return;
        disposed = true;
        void abort(forget());
        launcher.dispose();
    } };
}

/** Parse the loopback port the form points at; default 8080. */
function portFromInput(getInput) {
    try { const u = new URL(getInput().baseURL); const p = Number(u.port); return p >= 1 && p <= 65535 ? p : 8080; }
    catch { return 8080; }
}

const LAUNCH_STATE_LABEL = {
    detecting: '检测中…', missing: '未检测到 Strata', idle: '未运行', ready: '可启动',
    starting: '启动中…', running: '运行中', stopping: '停止中…', error: '启动失败',
};

/**
 * "本地引擎"启动区：在 Solo 内直接拉起 / 停止 Strata 本地模型。
 * 复用 Strata 自己的 `strata launch` 后台服务；不下载权重、不改默认模型。
 */
function createLaunchControls({ call, getInput, subscribe, afterReady }) {
    let disposed = false;
    let state = 'detecting';
    let detected = null;        // { found, version, defaults, modelInstalled }
    let busy = false;
    const badge = h('span', { class: 'launch-badge' }, LAUNCH_STATE_LABEL.detecting);
    const info = h('div', { class: 'field-hint launch-info' }, '正在检测本机的 Strata 安装…');
    const startBtn = h('button', { class: 'btn sm primary', disabled: true }, icon('play'), '在 JANUS 内启动模型');
    const stopBtn = h('button', { class: 'btn sm ghost', hidden: true }, '停止模型');
    const log = h('pre', { class: 'launch-log', hidden: true });
    const element = h('div', { class: 'local-launch', 'data-launch-state': 'detecting' },
        h('div', { class: 'local-check-heading' }, h('b', null, '① 本地引擎'), badge),
        info,
        h('div', { class: 'local-check-actions' }, startBtn, stopBtn),
        log);

    const setState = (next) => {
        state = next;
        if (disposed) return;
        element.setAttribute('data-launch-state', next);
        badge.textContent = LAUNCH_STATE_LABEL[next] || next;
        const canStart = detected?.found && (next === 'idle' || next === 'ready' || next === 'error');
        startBtn.disabled = busy || !canStart;
        stopBtn.hidden = !(next === 'running' || next === 'stopping');
        stopBtn.disabled = busy && next !== 'running';
    };
    const appendLog = (line, level) => {
        if (disposed || !line) return;
        log.hidden = false;
        const row = h('div', { class: level === 'error' ? 'bad' : level === 'warn' ? 'warn' : '' }, line);
        log.append(row);
        while (log.childElementCount > 200) log.firstElementChild.remove();
        log.scrollTop = log.scrollHeight;
    };
    const describe = () => {
        if (!detected) return;
        if (!detected.found) {
            info.innerHTML = '';
            info.append('未检测到 Strata。请先安装 Strata 并下载本地模型；或在 ~/.solo/config.json 的 ', h('span', { class: 'mono' }, '"strata":{"home":"…"}'), ' 指定安装目录。');
            return;
        }
        const d = detected.defaults || {};
        const name = d.modelName || d.model || '本地模型';
        const parts = [`已检测到 Strata ${detected.version || ''}`.trim()];
        if (detected.modelInstalled) parts.push(`模型 ${name}`); else parts.push('未发现已安装模型（启动前请在 Strata 完成下载）');
        info.textContent = parts.join(' · ') + '。启动会调用 Strata 自带的启动方式，在后台加载模型，可能需要几分钟。';
    };

    const refresh = async () => {
        try {
            const st = await call('strata.status');
            if (disposed) return;
            detected = st;
            describe();
            if (!st.found) return setState('missing');
            if (Array.isArray(st.running) && st.running.length) return setState('running');
            if (st.state === 'running') return setState('running');
            setState(st.modelInstalled ? 'ready' : 'idle');
        } catch {
            if (!disposed) { info.textContent = '检测 Strata 状态失败。'; setState('missing'); }
        }
    };

    const start = async () => {
        if (disposed || busy || state === 'running' || state === 'starting') return;
        busy = true; setState('starting'); log.replaceChildren(); log.hidden = false;
        appendLog('开始启动本地模型…');
        try {
            const r = await call('strata.start', { port: portFromInput(getInput) });
            if (disposed) return;
            busy = false;
            if (r?.ok) {
                setState('running');
                appendLog(r.reused ? '已复用正在运行的本地服务。' : '本地模型已就绪。', 'info');
                afterReady?.();
            } else {
                setState('error');
                appendLog(r?.error ? `启动未成功：${r.error}` : '启动未成功，请查看上方日志。', 'error');
            }
        } catch (e) {
            if (disposed) return;
            busy = false; setState('error');
            appendLog(`启动失败：${e?.message ?? e}`, 'error');
        }
    };
    const stop = async () => {
        if (disposed || busy) return;
        busy = true; setState('stopping');
        try { await call('strata.stop'); } catch (e) { appendLog(`停止出错：${e?.message ?? e}`, 'warn'); }
        if (disposed) return;
        busy = false; await refresh();
    };

    startBtn.addEventListener('click', () => { void start(); });
    stopBtn.addEventListener('click', () => { void stop(); });

    // 订阅主进程推送的启动进度。无事件桥（如单元测试环境）时启动区保持惰性，不发任何 IPC。
    let unsubscribe = null;
    const sub = subscribe || (typeof window !== 'undefined' && window.solo?.on ? window.solo.on.bind(window.solo) : null);
    if (sub) {
        try {
            unsubscribe = sub((ev) => {
                if (disposed || !ev || ev.type !== 'strata.launch') return;
                if (ev.line) appendLog(ev.line, ev.level);
                if (ev.state && ['starting', 'running', 'stopping', 'idle'].includes(ev.state) && !busy) setState(ev.state);
            });
        } catch { }
        void refresh();
    }

    return { element, refresh, dispose() {
        if (disposed) return;
        disposed = true;
        try { unsubscribe?.(); } catch { }
    } };
}
