import {app, BrowserWindow, ipcMain} from 'electron';
import {fileURLToPath} from 'node:url';
import {NvidiaAcceptedError,streamText,validateTextRequest} from '../../src/text-chat/transport.js';
import {CatalogError,listTextModels,inspectOllamaCapabilities,inspectOllamaResidency} from '../../src/text-chat/catalog.js';
import {ProviderHttpError} from '../../src/text-chat/http-error.js';
import {resolveTextSelection,textProfiles} from '../../src/text-chat/handoff.js';

const page = new URL('../renderer/text-chat.html', import.meta.url);
let win, opening, offer;
export async function openTextChat(getProfiles = () => [], requested) {
    const selection = requested == null ? null : resolveTextSelection(getProfiles(),requested);
    if (requested != null && !selection) throw Error('未找到可传入的模型配置，请重新打开模型菜单。');
    if (opening) await opening;
    if (win && !win.isDestroyed()) {
        if (selection) offer(selection);
        win.show(); win.focus(); return;
    }
    opening = create(getProfiles,selection);
    try { await opening; } finally { opening = undefined; }
}

async function create(getProfiles, initial) {
    await app.whenReady();
    const w = new BrowserWindow({title:'JANUS · 模型直聊', width:930, height:760,
        minWidth:440, minHeight:420, show:false, autoHideMenuBar:true, icon: fileURLToPath(new URL(process.platform === 'win32' ? '../assets/icon.ico' : '../assets/icon.png', import.meta.url)),
        webPreferences:{sandbox:true, contextIsolation:true, nodeIntegration:false,
            partition:'solo-text-chat', preload:fileURLToPath(new URL('../text-chat-preload.cjs', import.meta.url))}});
    win = w;
    const wc = w.webContents;
    let subscribed=false, pending=null;
    offer = value => {
        if (!subscribed) pending=value;
        else wc.send('solo:text:selection',value);
    };
    wc.setWindowOpenHandler(() => ({action:'deny'}));
    wc.on('will-navigate', e => e.preventDefault());
    wc.session.setPermissionRequestHandler((_wc, _perm, callback) => callback(false));
    let active, lookup;
    const inspections = new Map();
    function authorize(e) {
        if (wc.isDestroyed() || e.sender !== wc || e.senderFrame !== wc.mainFrame || e.senderFrame?.url !== page.href)
            throw new Error('只接受模型对话窗口请求。');
    }
    function stop() { const old = active; active = undefined; old?.controller.abort(); }
    function stopLookup() { const old = lookup; lookup = undefined; old?.controller.abort(); }
    function stopInspection(kind) { const old = inspections.get(kind); inspections.delete(kind); old?.controller.abort(); }
    function stopInspections() { for (const kind of inspections.keys()) stopInspection(kind); }
    function metadataError(err) {
        if (err instanceof ProviderHttpError && Number.isInteger(err.status) && err.status >= 300 && err.status <= 599) {
            const error = {status:err.status};
            if ([429,503,529].includes(err.status) && Number.isSafeInteger(err.retryAfterSeconds) &&
                err.retryAfterSeconds >= 0 && err.retryAfterSeconds <= 86400) error.retryAfterSeconds = err.retryAfterSeconds;
            return {error};
        }
        if (err instanceof CatalogError && ['CATALOG_CONNECTION','CATALOG_TIMEOUT','CATALOG_FORMAT','CATALOG_TOO_LARGE'].includes(err.code))
            return {error:{code:err.code}};
        throw new Error('模型元数据查询未完成。');
    }
    function send(run, type, text) {
        if (active === run && !wc.isDestroyed()) wc.send('solo:text:event', {id:run.id, type, text});
    }
    async function generate(run, input) {
        let total = 0, buffer = '', flushTimer;
        let delivery;
        const onDelivery = mode => {
            if (delivery || (mode !== 'json' && mode !== 'stream') || active !== run || wc.isDestroyed()) return;
            delivery = mode;
            wc.send('solo:text:event', {id:run.id, type:'delivery', mode});
        };
        const usage = {};
        let lastUsage = {}, lastUsageAt = -Infinity, usageTimer;
        const hasNewUsage = () => usage.inputTokens !== lastUsage.inputTokens || usage.outputTokens !== lastUsage.outputTokens;
        const flushUsage = () => {
            clearTimeout(usageTimer); usageTimer = undefined;
            if (active !== run || wc.isDestroyed() || !hasNewUsage()) return;
            lastUsage = {...usage}; lastUsageAt = performance.now();
            wc.send('solo:text:event', {id:run.id,type:'usage',usage:lastUsage});
        };
        // Usage is a request snapshot, not a delta. Publish the first reported
        // count (including zero) immediately, then coalesce bursts for IPC.
        const onUsage = report => {
            if (active !== run || wc.isDestroyed()) return;
            for (const field of ['inputTokens','outputTokens']) {
                const n = report?.[field];
                if (Number.isSafeInteger(n) && n >= 0) usage[field] = n;
            }
            if (!hasNewUsage()) return;
            const remaining = 400 - (performance.now() - lastUsageAt);
            if (remaining <= 0) flushUsage();
            else if (!usageTimer) usageTimer = setTimeout(flushUsage, remaining);
        };
        const clearTimers = () => { clearTimeout(usageTimer); clearTimeout(flushTimer); };
        const onPerformance = report => {
            if (active !== run || wc.isDestroyed()) return;
            const performance = {};
            for (const field of ['outputTokensPerSecond','loadMs']) {
                const n=report?.[field];
                if (Number.isFinite(n) && n>=0 && n<=Number.MAX_SAFE_INTEGER) performance[field]=n;
            }
            if (Object.keys(performance).length) wc.send('solo:text:event',{id:run.id,type:'performance',performance});
        };
        run.controller.signal.addEventListener('abort', clearTimers, {once:true});
        const flush = () => { clearTimeout(flushTimer); flushTimer = undefined;
            if (buffer) send(run, 'delta', buffer); buffer = ''; };
        try {
            for await (const part of streamText({...input, requestUsage:input.requestUsage === true,
                signal:run.controller.signal, onUsage, onDelivery, onPerformance})) {
                if (active !== run) return;
                if ((total += part.length) > 2_000_000) throw new Error('回复超过显示上限，请缩短问题。');
                buffer += part;
                if (!flushTimer) flushTimer = setTimeout(flush, 16);
            }
            flush(); flushUsage(); send(run, 'done');
        } catch (err) {
            flush(); flushUsage();
            if (err instanceof NvidiaAcceptedError) send(run, 'accepted');
            else send(run, 'error', err.message || '模型连接失败。');
        } finally {
            clearTimers(); run.controller.signal.removeEventListener('abort', clearTimers);
            if (active === run) active = undefined;
        }
    }
    ipcMain.handle('solo:text:profiles', e => {
        authorize(e);
        return textProfiles(getProfiles());
    });
    ipcMain.handle('solo:text:initial-selection', e => {
        authorize(e); subscribed=true;
        const value=initial; initial=null;
        if (pending) { offer(pending); pending=null; }
        return value;
    });
    ipcMain.handle('solo:text:models', async (e, input) => {
        authorize(e);
        if (!input || typeof input.id !== 'string' || !/^[\w-]{1,100}$/.test(input.id) ||
            !['openai','openrouter','huggingface','responses','anthropic','ollama','gemini','cohere','mistral','groq','xai','nvidia','lmstudio'].includes(input.provider) ||
            typeof input.baseURL !== 'string' || !input.baseURL.trim() || input.baseURL.length > 4096 ||
            typeof (input.apiKey ?? '') !== 'string' || (input.apiKey || '').length > 8192)
            throw new Error('模型目录配置无效。');
        stopLookup();
        const request = lookup = {id:input.id,controller:new AbortController()};
        try {
            const result = await listTextModels({provider:input.provider,baseURL:input.baseURL,apiKey:input.apiKey,signal:request.controller.signal});
            if (lookup !== request || request.controller.signal.aborted) throw new Error('模型列表查询未完成。');
            return result;
        }
        catch (err) {
            if (lookup !== request || request.controller.signal.aborted) throw new Error('模型列表查询未完成。');
            return metadataError(err);
        }
        finally { if (lookup === request) lookup = undefined; }
    });
    ipcMain.handle('solo:text:models:cancel', (e,id) => { authorize(e); if (lookup && lookup.id === id) stopLookup(); });
    for (const [kind,inspect] of [['capabilities',inspectOllamaCapabilities],['residency',inspectOllamaResidency]]) {
      ipcMain.handle('solo:text:'+kind, async (e,input) => {
        authorize(e);
        if (!input || input.provider !== 'ollama' || typeof input.id !== 'string' || !/^[\w-]{1,100}$/.test(input.id) ||
            typeof input.model !== 'string' || !input.model || input.model.trim()!==input.model ||
            input.model.length > 512 || /[\u0000-\u001f\u007f]/.test(input.model) ||
            typeof input.baseURL !== 'string' || !input.baseURL.trim() || input.baseURL.length > 4096 ||
            typeof (input.apiKey ?? '') !== 'string' || (input.apiKey || '').length > 8192) throw Error('模型查询配置无效。');
        stopInspection(kind);
        const request = {id:input.id,controller:new AbortController()}; inspections.set(kind,request);
        try {
            const result = await inspect({provider:'ollama', model:input.model,
                baseURL:input.baseURL,apiKey:input.apiKey,signal:request.controller.signal});
            if (inspections.get(kind)!==request || request.controller.signal.aborted) throw Error('模型查询未完成。');
            return result;
        } catch (err) {
            if (inspections.get(kind)!==request || request.controller.signal.aborted) throw Error('模型查询未完成。');
            return metadataError(err);
        } finally { if (inspections.get(kind)===request) inspections.delete(kind); }
      });
      ipcMain.handle('solo:text:'+kind+':cancel',(e,id)=>{ authorize(e); if (inspections.get(kind)?.id===id) stopInspection(kind); });
    }
    ipcMain.handle('solo:text:start', (e, input) => {
        authorize(e);
        if (input?.ollamaUnloadAfter !== undefined && (input.provider !== 'ollama' || typeof input.ollamaUnloadAfter !== 'boolean'))
            throw new Error('仅 Ollama 原生协议支持布尔型卸载选项。');
        if (input?.outputTokenLimit !== undefined && (!Number.isSafeInteger(input.outputTokenLimit) ||
            input.outputTokenLimit < 1 || input.outputTokenLimit > 65536))
            throw new Error('输出上限须为 1 到 65536 的整数。');
        if (input?.chatLimitField !== undefined && (!['openai','openrouter'].includes(input.provider) || input.outputTokenLimit === undefined ||
            !['max_completion_tokens','max_tokens'].includes(input.chatLimitField)))
            throw new Error('当前协议不接受此输出上限字段。');
        if (!input || !/^[A-Za-z0-9_-]{1,100}$/.test(String(input.id)) || typeof input.id !== 'string' ||
            !['openai','openrouter','huggingface','responses','anthropic','ollama','gemini','cohere','mistral','groq','xai','nvidia','lmstudio'].includes(input.provider) ||
            !['model','text','baseURL'].every(k => typeof input[k] === 'string' && input[k].trim()) ||
            input.model.length > 512 || input.baseURL.length > 4096 ||
            typeof (input.apiKey ?? '') !== 'string' || (input.apiKey || '').length > 8192) throw new Error('模型配置或输入无效。');
        validateTextRequest(input);
        stop(); active = {id:input.id, controller:new AbortController()};
        void generate(active, input);
    });
    ipcMain.handle('solo:text:stop', (e, id) => { authorize(e); if (!active || active.id !== id) return 'inactive'; stop(); return 'aborted'; });
    wc.on('render-process-gone', () => { stop(); stopLookup(); stopInspections(); });
    w.on('closed', () => { stop(); stopLookup(); stopInspections(); win = undefined; offer=undefined;
        ipcMain.removeHandler('solo:text:initial-selection');
        ipcMain.removeHandler('solo:text:models'); ipcMain.removeHandler('solo:text:models:cancel');
        ipcMain.removeHandler('solo:text:capabilities'); ipcMain.removeHandler('solo:text:capabilities:cancel');
        ipcMain.removeHandler('solo:text:residency'); ipcMain.removeHandler('solo:text:residency:cancel');
        ipcMain.removeHandler('solo:text:start'); ipcMain.removeHandler('solo:text:stop'); ipcMain.removeHandler('solo:text:profiles'); });
    try { await w.loadURL(page.href); if (!process.argv.includes('--hidden')) w.show(); }
    catch (err) { if (!w.isDestroyed()) w.destroy(); throw err; }
}
