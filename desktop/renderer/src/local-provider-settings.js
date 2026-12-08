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
export function createLocalCheckPanel({ call, getInput, onModels, onCapabilities, onApplyDetected, subscribe }) {
    let generation = 0;
    let probeGeneration = 0;
    let active = null;
    let disposed = false;
    let report = null;
    let reportIdentity = null;
    const result = h('div', { class: 'local-check-result', role: 'status', 'aria-live': 'polite' });
    const probeResult = h('div', { class: 'local-tool-probe', hidden: true, role: 'status', 'aria-live': 'polite' });
    const launcher = createLaunchControls({ call, getInput, subscribe, onApplyDetected, afterReady: () => { void check(); } });
    const checkButton = h('button', { type: 'button', class: 'btn sm', 'data-local-action': 'check' }, icon('pulse'), '检查本地服务');
    const toolProbeButton = h('button', { type: 'button', class: 'btn sm', 'data-local-action': 'tool-probe', title: '向本机环回地址发送 1–3 次无副作用合成工具探测，验证模型是否能自动调用工具并读回结果' }, icon('shield-check'), '测试工具调用');
    const cancelButton = h('button', { type: 'button', class: 'btn sm ghost', 'data-local-action': 'cancel', hidden: true }, '取消检查');
    const adoptButton = h('button', { type: 'button', class: 'btn sm', 'data-local-action': 'adopt', hidden: true }, '采用已报告能力');
    const el = h('div', { class: 'local-provider-check', 'data-local-state': 'idle' },
        launcher.element,
        h('div', { class: 'local-check-heading' }, h('b', null, '② 检查服务与模型'),
            h('span', { class: 'field-hint' }, '「检查本地服务」仅读取状态与模型清单；「测试工具调用」仅对本机环回发 1–3 次无副作用回执探测。')),
        h('div', { class: 'local-check-actions' }, checkButton, toolProbeButton, cancelButton, adoptButton), result, probeResult);

    const buttons = (running) => {
        checkButton.disabled = running;
        cancelButton.hidden = !running;
    };
    const clearProbe = () => {
        probeGeneration++;
        toolProbeButton.disabled = false;
        probeResult.hidden = true;
        clear(probeResult);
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
        clearProbe();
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
    const probeStageMeta = (stage) => {
        if (!stage) return ['未执行', ''];
        const ok = stage.outcome === 'valid_call' || stage.outcome === 'receipt_matched';
        const warn = stage.outcome === 'text_only' || stage.outcome === 'receipt_unconfirmed';
        const textMap = {
            valid_call: '已发起调用',
            receipt_matched: '已准确读回',
            text_only: '仅普通文本',
            receipt_unconfirmed: '未准确回显',
            http_error: stage.httpStatus ? `HTTP ${stage.httpStatus}` : '接口拒绝',
            timeout: '超时',
            transport_error: '无法连接',
            invalid_call: '调用格式不符',
            bad_envelope: '响应结构异常',
            interrupted: '输出截断',
            invalid_json: '无效 JSON',
            too_large: '响应超限',
            redirect_refused: '拒绝重定向',
        };
        const label = (textMap[stage.outcome] || stage.outcome) + (Number.isFinite(stage.ms) ? ` · ${stage.ms}ms` : '');
        return [label, ok ? 'ok' : warn ? 'warn' : 'bad'];
    };
    const runToolProbe = async () => {
        if (disposed) return;
        const current = ++probeGeneration;
        const input = getInput();
        const fingerprint = identity(input);
        toolProbeButton.disabled = true;
        probeResult.hidden = false;
        clear(probeResult, h('p', { class: 'field-hint' }, h('span', { class: 'spinner' }), '正在进行三段式工具调用体检（自动选工具 → 指定工具 → 回执读回）…'));
        try {
            const res = await call('config.localToolProbe', { baseURL: input.baseURL, model: input.model });
            if (disposed || current !== probeGeneration) return;
            if (fingerprint !== identity(getInput())) { clearProbe(); return; }
            toolProbeButton.disabled = false;
            const r = res?.report || {};
            const stages = [
                ['① 自动选工具', probeStageMeta(r.auto)],
                ['② 指定工具', r.named ? probeStageMeta(r.named) : (r.auto?.outcome === 'valid_call' ? ['无需回退', 'ok'] : ['未尝试', ''])],
                ['③ 回执读回', probeStageMeta(r.readback)],
            ];
            clear(probeResult,
                h('div', { class: 'ltp-head' },
                    h('span', { class: `dfir-pill ${res?.ok ? 'ok' : 'bad'}` }, res?.ok ? '工具调用链路可用 ✓' : '工具调用未完全通过'),
                    h('span', { class: 'field-hint mono' }, `${res?.model || ''} · ${r.requests ?? 0} 次本机请求`)),
                h('div', { class: 'ltp-grid' }, ...stages.map(([name, [txt, tone]]) =>
                    h('div', { class: `ltp-cell ${tone}` }, h('b', null, name), h('span', null, txt)))),
                res?.summary ? h('pre', { class: 'ltp-detail' }, res.summary) : null);
        }
        catch (err) {
            if (disposed || current !== probeGeneration) return;
            toolProbeButton.disabled = false;
            clear(probeResult,
                h('div', { class: 'ltp-head' }, h('span', { class: 'dfir-pill bad' }, '未执行体检')),
                h('p', { class: 'field-hint' }, err?.message || '工具调用体检失败，请检查本机服务地址与已加载模型 ID。'));
        }
    };
    checkButton.addEventListener('click', () => { void check(); });
    toolProbeButton.addEventListener('click', () => { void runToolProbe(); });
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
    return { element: el, check, cancel, invalidate, syncEngine: () => launcher.syncEngine(), dispose() {
        if (disposed) return;
        disposed = true;
        probeGeneration++;
        void abort(forget());
        launcher.dispose();
    } };
}

/** Parse the loopback port the form points at; default 8080. */
function portFromInput(getInput) {
    try { const u = new URL(getInput().baseURL); const p = Number(u.port); return p >= 1 && p <= 65535 ? p : 8080; }
    catch { return 8080; }
}

const engineKind = (getInput) => (getInput?.()?.integration === 'basalt' ? 'basalt' : 'strata');
const engineTitle = (kind) => (kind === 'basalt' ? 'Basalt' : 'Strata');

function launchStateLabel(kind, next) {
    const label = engineTitle(kind);
    return {
        detecting: '检测中…',
        missing: `未检测到 ${label}`,
        idle: '未运行',
        ready: '可启动',
        starting: '启动中…',
        running: '运行中',
        stopping: '停止中…',
        error: '启动失败',
    }[next] || next;
}

/**
 * "本地引擎"启动区：在 JANUS 内直接拉起 / 复用 / 停止 Strata 或 Basalt 本地模型。
 * 不下载权重、不改默认模型；Basalt 强制单模型直跑（不开子 Agent）。
 */
function createLaunchControls({ call, getInput, subscribe, onApplyDetected, afterReady }) {
    let disposed = false;
    let kind = engineKind(getInput);
    let state = 'detecting';
    let detected = null;
    let busy = false;
    let refreshSeq = 0;
    const headingTitle = h('b', null, `① ${engineTitle(kind)} 本地引擎`);
    const badge = h('span', { class: 'launch-badge' }, launchStateLabel(kind, 'detecting'));
    const singlePill = h('span', { class: 'cap', hidden: kind !== 'basalt', title: 'Basalt 作为纯本机主模型单流直跑，强制关闭 Task 子 Agent，避免抢占显存与冲刷 KV 缓存' }, '单模型直跑 · 不开子 Agent');
    const info = h('div', { class: 'field-hint launch-info' }, `正在检测本机的 ${engineTitle(kind)} 安装…`);
    const modelSelect = h('select', { class: 'select', hidden: true, style: 'max-width:340px' });
    const fillBtn = h('button', { type: 'button', class: 'btn sm', hidden: true, title: '将检测到的端口、模型 ID、上下文窗口与视觉设置填入上方表单（仍需点保存）' }, icon('spark'), '填入已检测配置');
    const startBtn = h('button', { type: 'button', class: 'btn sm primary', disabled: true }, icon('play'), '在 JANUS 内启动模型');
    const stopBtn = h('button', { type: 'button', class: 'btn sm ghost', hidden: true }, '停止模型');
    const log = h('pre', { class: 'launch-log', hidden: true });
    const element = h('div', { class: 'local-launch', 'data-launch-state': 'detecting', 'data-launch-engine': kind },
        h('div', { class: 'local-check-heading' }, headingTitle, badge, singlePill),
        info,
        h('div', { class: 'local-check-actions' }, modelSelect, fillBtn, startBtn, stopBtn),
        log);

    const setState = (next) => {
        state = next;
        if (disposed) return;
        element.setAttribute('data-launch-state', next);
        element.setAttribute('data-launch-engine', kind);
        headingTitle.textContent = `① ${engineTitle(kind)} 本地引擎`;
        singlePill.hidden = kind !== 'basalt';
        const externalRunning = kind === 'basalt' && next === 'running' && detected?.running?.[0]?.managed === false;
        badge.textContent = externalRunning ? '运行中（外部复用）' : launchStateLabel(kind, next);
        const canStart = detected?.found && (next === 'idle' || next === 'ready' || next === 'error');
        startBtn.disabled = busy || !canStart;
        stopBtn.hidden = !(next === 'running' || next === 'stopping') || externalRunning;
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
    const syncBasaltPicker = () => {
        if (kind !== 'basalt' || !Array.isArray(detected?.models) || !detected.models.length) {
            modelSelect.hidden = true;
            clear(modelSelect);
            fillBtn.hidden = true;
            return;
        }
        const prev = modelSelect.value;
        clear(modelSelect, ...detected.models.map(m => {
            const gb = m.size > 0 ? ` (${(m.size / 1073741824).toFixed(1)} GB)` : '';
            const ctx = m.maxContext ? ` · ${Math.round(m.maxContext / 1024)}K` : '';
            return h('option', { value: m.id }, `${m.alias || m.name}${gb}${ctx}`);
        }));
        const want = detected.models.some(m => m.id === prev) ? prev : (detected.defaults?.model || detected.models[0].id);
        modelSelect.value = want;
        modelSelect.hidden = false;
        fillBtn.hidden = typeof onApplyDetected !== 'function';
    };
    const describe = () => {
        if (!detected) return;
        const label = engineTitle(kind);
        if (!detected.found) {
            info.innerHTML = '';
            const cfgHint = kind === 'basalt'
                ? '"basalt":{"home":"…","config":"…"}'
                : '"strata":{"home":"…"}';
            info.append(`未检测到 ${label}。若已在外部启动，直接填好 API 地址点下方「检查本地服务」即可；也可在 ~/.solo/config.json 的 `, h('span', { class: 'mono' }, cfgHint), ' 指定目录。');
            syncBasaltPicker();
            return;
        }
        const d = detected.defaults || {};
        const name = d.modelName || d.model || '本地模型';
        const parts = [`已检测到 ${label} ${detected.version || ''}`.trim()];
        if (kind === 'basalt') {
            if (d.port) parts.push(`配置端口 ${d.port}`);
            if (detected.modelInstalled) parts.push(`${detected.models?.length || 1} 个模型（默认 ${name}）`);
            else parts.push('未发现 .basalt 模型文件（请先在 Basalt Launcher 下载）');
            if (d.context) parts.push(`窗口 ${d.context.toLocaleString()}`);
            info.textContent = parts.join(' · ') + '。本机直跑单 Agent（不派发子 Agent），启动时若该端口已在运行会自动复用。';
        }
        else {
            if (detected.modelInstalled) parts.push(`模型 ${name}`); else parts.push('未发现已安装模型（启动前请在 Strata 完成下载）');
            info.textContent = parts.join(' · ') + '。启动会调用 Strata 自带的启动方式，在后台加载模型，可能需要几分钟。';
        }
        syncBasaltPicker();
    };

    fillBtn.addEventListener('click', () => {
        if (kind !== 'basalt' || !detected || typeof onApplyDetected !== 'function') return;
        const d = detected.defaults || {};
        const picked = (detected.models || []).find(m => m.id === modelSelect.value) || null;
        const modelName = detected.running?.[0]?.model || picked?.alias || picked?.name || d.modelName || '';
        const ctx = picked?.maxContext || d.context || null;
        onApplyDetected({
            baseURL: d.baseURL || `http://127.0.0.1:${d.port || 8080}/v1`,
            model: modelName,
            contextWindow: ctx,
            vision: typeof d.vision === 'boolean' ? d.vision : null,
        });
    });

    const refresh = async () => {
        const seq = ++refreshSeq;
        const activeKind = kind;
        try {
            const st = activeKind === 'basalt'
                ? await call('basalt.status', { port: portFromInput(getInput) })
                : await call('strata.status');
            if (disposed || seq !== refreshSeq || activeKind !== kind) return;
            detected = st;
            describe();
            if (!st.found && !(Array.isArray(st.running) && st.running.length)) return setState('missing');
            if (Array.isArray(st.running) && st.running.length) return setState('running');
            if (st.state === 'running') return setState('running');
            setState(st.modelInstalled ? 'ready' : 'idle');
        } catch {
            if (!disposed && seq === refreshSeq && activeKind === kind) {
                info.textContent = `检测 ${engineTitle(activeKind)} 状态失败。`;
                setState('missing');
            }
        }
    };

    const syncEngine = () => {
        const nextKind = engineKind(getInput);
        if (nextKind === kind) return;
        kind = nextKind;
        detected = null;
        busy = false;
        log.replaceChildren();
        log.hidden = true;
        info.textContent = `正在检测本机的 ${engineTitle(kind)} 安装…`;
        syncBasaltPicker();
        setState('detecting');
        if (sub) void refresh();
    };

    const start = async () => {
        if (disposed || busy || state === 'running' || state === 'starting') return;
        const activeKind = kind;
        busy = true; setState('starting'); log.replaceChildren(); log.hidden = false;
        appendLog(`开始启动 ${engineTitle(activeKind)} 本地模型…`);
        try {
            const r = activeKind === 'basalt'
                ? await call('basalt.start', {
                    port: portFromInput(getInput),
                    ...(modelSelect.value ? { model: modelSelect.value } : {}),
                })
                : await call('strata.start', { port: portFromInput(getInput) });
            if (disposed || activeKind !== kind) return;
            busy = false;
            if (r?.ok) {
                if (activeKind === 'basalt' && r.reused) {
                    await refresh();
                }
                else {
                    setState('running');
                }
                appendLog(r.reused ? '已复用正在运行的本地服务。' : '本地模型已就绪。', 'info');
                afterReady?.();
            } else {
                setState('error');
                appendLog(r?.error ? `启动未成功：${r.error}` : '启动未成功，请查看上方日志。', 'error');
            }
        } catch (e) {
            if (disposed || activeKind !== kind) return;
            busy = false; setState('error');
            appendLog(`启动失败：${e?.message ?? e}`, 'error');
        }
    };
    const stop = async () => {
        if (disposed || busy) return;
        const activeKind = kind;
        busy = true; setState('stopping');
        try { await call(activeKind === 'basalt' ? 'basalt.stop' : 'strata.stop'); }
        catch (e) { appendLog(`停止出错：${e?.message ?? e}`, 'warn'); }
        if (disposed || activeKind !== kind) return;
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
                if (disposed || !ev) return;
                const wantType = kind === 'basalt' ? 'basalt.launch' : 'strata.launch';
                if (ev.type !== wantType) return;
                if (ev.line) appendLog(ev.line, ev.level);
                if (ev.state && ['starting', 'running', 'stopping', 'idle'].includes(ev.state) && !busy) setState(ev.state);
            });
        } catch { }
        void refresh();
    }

    return { element, refresh, syncEngine, dispose() {
        if (disposed) return;
        disposed = true;
        try { unsubscribe?.(); } catch { }
    } };
}
