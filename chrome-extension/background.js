// solo 浏览器控制 · 后台 service worker
// 用长轮询连 solo 的本地桥（默认 http://127.0.0.1:8777）：取命令 → 在当前标签页执行 → 回结果 → 再取。
// 点击/输入/按键走 chrome.debugger（CDP Input）发「可信事件」——真实网站才认，坐标用元素实际位置，天然对齐；
// debugger 不可用（比如该标签开着 DevTools）时退回合成事件。读页面/快照仍用 chrome.scripting。
const DEFAULT_BASE = 'http://127.0.0.1:8777';
// 公开版须手动配对，不提供共享令牌。
const DEFAULT_TOKEN = '';
let running = false;
const attached = new Set(); // 已附加 debugger 的 tabId

async function cfg() {
    const s = await chrome.storage.local.get(['base', 'token', 'enabled']);
    return { base: (s.base || DEFAULT_BASE).replace(/\/+$/, ''), token: s.token || DEFAULT_TOKEN, enabled: s.enabled === true };
}
async function ensureDefaults() {
    const s = await chrome.storage.local.get(['base', 'token', 'enabled']);
    const patch = {};
    if (!s.token) patch.token = DEFAULT_TOKEN;
    if (!s.base) patch.base = DEFAULT_BASE;
    if (s.enabled === undefined) patch.enabled = false;
    if (Object.keys(patch).length) await chrome.storage.local.set(patch);
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function setStatus(s) { try { await chrome.storage.local.set({ status: s, statusAt: Date.now() }); } catch { } }

async function activeTab() {
    let [t] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (!t)[t] = await chrome.tabs.query({ active: true, currentWindow: true });
    return t;
}
function waitComplete(tabId, timeout = 30000) {
    return new Promise(resolve => {
        const t0 = Date.now();
        const iv = setInterval(async () => {
            try {
                const tab = await chrome.tabs.get(tabId);
                if (tab.status === 'complete' || Date.now() - t0 > timeout) { clearInterval(iv); setTimeout(resolve, 300); }
            } catch { clearInterval(iv); resolve(); }
        }, 200);
    });
}
async function exec(tabId, func, args = []) {
    const [r] = await chrome.scripting.executeScript({ target: { tabId }, func, args });
    return r?.result;
}

// ───── chrome.debugger（CDP）：发可信输入 ─────
async function ensureDebugger(tabId) {
    if (attached.has(tabId)) return;
    await chrome.debugger.attach({ tabId }, '1.3');
    attached.add(tabId);
}
async function detach(tabId) {
    if (!attached.has(tabId)) return;
    attached.delete(tabId);
    try { await chrome.debugger.detach({ tabId }); } catch { }
}
async function detachAll() { for (const t of [...attached]) await detach(t); }
const cdp = (tabId, method, params = {}) => chrome.debugger.sendCommand({ tabId }, method, params);
chrome.debugger.onDetach.addListener((src) => { if (src.tabId) attached.delete(src.tabId); });
chrome.tabs.onRemoved.addListener((tabId) => { attached.delete(tabId); });

async function cdpClick(tabId, x, y) {
    await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, buttons: 0 });
    await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
    await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
}
const KEYMAP = { enter: ['Enter', 'Enter', 13], return: ['Enter', 'Enter', 13], escape: ['Escape', 'Escape', 27], esc: ['Escape', 'Escape', 27], tab: ['Tab', 'Tab', 9], backspace: ['Backspace', 'Backspace', 8], delete: ['Delete', 'Delete', 46], up: ['ArrowUp', 'ArrowUp', 38], down: ['ArrowDown', 'ArrowDown', 40], left: ['ArrowLeft', 'ArrowLeft', 37], right: ['ArrowRight', 'ArrowRight', 39], pageup: ['PageUp', 'PageUp', 33], pagedown: ['PageDown', 'PageDown', 34], home: ['Home', 'Home', 36], end: ['End', 'End', 35], space: [' ', 'Space', 32] };
async function cdpKey(tabId, key) {
    const m = KEYMAP[String(key).toLowerCase()] || [key, 'Key' + String(key).toUpperCase(), String(key).toUpperCase().charCodeAt(0)];
    const [k, code, vk] = m;
    await cdp(tabId, 'Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
    if (k.length === 1) await cdp(tabId, 'Input.dispatchKeyEvent', { type: 'char', text: k });
    await cdp(tabId, 'Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
}

// ───── 注入页面里执行的函数（必须自包含）─────
function snapFn() {
    const vis = el => { const r = el.getBoundingClientRect(); if (r.width < 1 || r.height < 1) return false; const s = getComputedStyle(el); return s.visibility !== 'hidden' && s.display !== 'none' && s.opacity !== '0'; };
    document.querySelectorAll('[data-solo-ref]').forEach(e => e.removeAttribute('data-solo-ref'));
    const sel = 'a[href],button,input:not([type=hidden]),textarea,select,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],[role=radio],[role=switch],[role=option],[contenteditable=""],[contenteditable=true],[onclick],[tabindex]:not([tabindex="-1"])';
    const els = []; let n = 0;
    for (const el of document.querySelectorAll(sel)) {
        if (n >= 200) break;
        if (!vis(el)) continue;
        const ref = ++n; el.setAttribute('data-solo-ref', String(ref));
        const tag = el.tagName.toLowerCase(); const type = el.getAttribute('type'); const role = el.getAttribute('role');
        let label = el.getAttribute('aria-label') || ((tag === 'input' || tag === 'textarea' || tag === 'select') ? '' : el.innerText) || el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('alt') || el.getAttribute('name') || '';
        if (!label && el.id) { const l = document.querySelector('label[for="' + CSS.escape(el.id) + '"]'); if (l) label = l.innerText; }
        label = label.replace(/\s+/g, ' ').trim().slice(0, 80);
        let extra = '';
        if (tag === 'a') extra = ' -> ' + (el.getAttribute('href') || '').slice(0, 100);
        else if (tag === 'input' || tag === 'textarea') extra = (type === 'checkbox' || type === 'radio') ? (el.checked ? ' (checked)' : ' (unchecked)') : ' value=' + JSON.stringify((el.value || '').slice(0, 60));
        else if (tag === 'select') extra = ' selected=' + JSON.stringify((el.options[el.selectedIndex] || {}).text || '');
        if (el.disabled) extra += ' (disabled)';
        els.push('[' + ref + '] ' + tag + (type ? '[' + type + ']' : '') + (role ? '{' + role + '}' : '') + ' ' + JSON.stringify(label) + extra);
    }
    const text = (document.body ? document.body.innerText : '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    return { title: document.title, url: location.href, text, elements: els, scroll: Math.round(scrollY), height: document.documentElement.scrollHeight, viewport: innerHeight };
}
// 返回元素中心的视口坐标（CSS 像素，和 CDP Input 坐标系一致）
function coordsFn(ref) {
    const el = document.querySelector('[data-solo-ref="' + ref + '"]');
    if (!el) return { ok: false };
    el.scrollIntoView({ block: 'center', inline: 'center' });
    const r = el.getBoundingClientRect();
    return { ok: true, x: r.left + r.width / 2, y: r.top + r.height / 2 };
}
function focusSelectFn(ref) {
    const el = document.querySelector('[data-solo-ref="' + ref + '"]');
    if (!el) return { ok: false };
    el.scrollIntoView({ block: 'center' });
    if (typeof el.focus === 'function') el.focus();
    try { if (el.select) el.select(); else if (el.isContentEditable) { const r = document.createRange(); r.selectNodeContents(el); const s = getSelection(); s.removeAllRanges(); s.addRange(r); } } catch { }
    return { ok: true };
}
// 合成事件兜底（debugger 不可用时）
function clickFn(ref) {
    const el = document.querySelector('[data-solo-ref="' + ref + '"]');
    if (!el) return false;
    el.scrollIntoView({ block: 'center', inline: 'center' });
    const r = el.getBoundingClientRect();
    const o = { bubbles: true, cancelable: true, composed: true, view: window, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, button: 0 };
    try { el.dispatchEvent(new PointerEvent('pointerdown', o)); } catch { }
    el.dispatchEvent(new MouseEvent('mousedown', o));
    try { el.dispatchEvent(new PointerEvent('pointerup', o)); } catch { }
    el.dispatchEvent(new MouseEvent('mouseup', o));
    if (typeof el.focus === 'function') el.focus();
    el.click();
    return true;
}
function typeFn(ref, text, submit) {
    const el = document.querySelector('[data-solo-ref="' + ref + '"]');
    if (!el) return false;
    el.scrollIntoView({ block: 'center' });
    el.focus();
    const tag = el.tagName.toLowerCase();
    if (tag === 'input' || tag === 'textarea') {
        const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')?.set;
        if (setter) setter.call(el, text); else el.value = text;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
    } else if (el.isContentEditable) {
        el.textContent = text;
        el.dispatchEvent(new InputEvent('input', { bubbles: true }));
    } else { return false; }
    if (submit) {
        const ke = { bubbles: true, cancelable: true, key: 'Enter', code: 'Enter', keyCode: 13, which: 13 };
        el.dispatchEvent(new KeyboardEvent('keydown', ke));
        el.dispatchEvent(new KeyboardEvent('keyup', ke));
        const form = el.form;
        if (form) { try { form.requestSubmit ? form.requestSubmit() : form.submit(); } catch { } }
    }
    return true;
}
function pressSynthFn(key) {
    const map = { enter: 'Enter', return: 'Enter', escape: 'Escape', esc: 'Escape', tab: 'Tab', backspace: 'Backspace', delete: 'Delete', up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight', space: ' ', home: 'Home', end: 'End', pageup: 'PageUp', pagedown: 'PageDown' };
    const k = map[String(key).toLowerCase()] || key;
    const el = document.activeElement || document.body;
    const ke = { bubbles: true, cancelable: true, key: k, code: k.length === 1 ? 'Key' + k.toUpperCase() : k };
    el.dispatchEvent(new KeyboardEvent('keydown', ke));
    el.dispatchEvent(new KeyboardEvent('keyup', ke));
    return true;
}
function scrollFn(dir) { window.scrollBy(0, (dir === 'up' ? -1 : 1) * Math.round(innerHeight * 0.85)); return true; }
function evalFn(code) {
    try {
        const v = (0, eval)(code);
        if (v === undefined) return null;
        const s = JSON.stringify(v);
        return s === undefined ? String(v) : JSON.parse(s);   // 函数等不可序列化的返回其字符串，别报错
    } catch (e) { return { __soloErr: String((e && e.message) || e) }; }
}

async function snapshot(tabId) {
    const s = await exec(tabId, snapFn);
    if (!s) throw new Error('读不到页面（可能是 chrome:// / Chrome 应用商店等受限页面，扩展无法注入脚本）');
    return s;
}

async function run(c) {
    const needTab = !['tabs', 'new_tab'].includes(c.cmd);
    const tab = await activeTab();
    if (needTab && !tab) throw new Error('没有活动标签页');
    const tabId = tab?.id;
    switch (c.cmd) {
        case 'navigate': await chrome.tabs.update(tabId, { url: c.url }); await sleep(400); await waitComplete(tabId); return { snapshot: await snapshot(tabId) };
        case 'snapshot': return { snapshot: await snapshot(tabId) };
        case 'click': {
            const pos = await exec(tabId, coordsFn, [c.ref]);
            if (!pos || !pos.ok) throw new Error('找不到元素 [' + c.ref + ']：页面可能变了，先 snapshot 重新取编号');
            try { await ensureDebugger(tabId); await cdpClick(tabId, pos.x, pos.y); }
            catch { await exec(tabId, clickFn, [c.ref]); } // debugger 不可用 → 合成点击
            await sleep(350); await waitComplete(tabId, 8000);
            return { snapshot: await snapshot(tabId) };
        }
        case 'type': {
            const f = await exec(tabId, focusSelectFn, [c.ref]);
            if (!f || !f.ok) throw new Error('找不到元素 [' + c.ref + ']，或它不是可输入的元素');
            let viaCdp = false;
            try { await ensureDebugger(tabId); await cdp(tabId, 'Input.insertText', { text: c.text || '' }); viaCdp = true; }
            catch { await exec(tabId, typeFn, [c.ref, c.text || '', false]); }
            if (c.submit) {
                try { viaCdp ? await cdpKey(tabId, 'Enter') : await exec(tabId, pressSynthFn, ['Enter']); } catch { }
                await sleep(350); await waitComplete(tabId, 8000);
            }
            return { snapshot: await snapshot(tabId) };
        }
        case 'press': {
            try { await ensureDebugger(tabId); await cdpKey(tabId, c.key); }
            catch { await exec(tabId, pressSynthFn, [c.key]); }
            await sleep(250); return { snapshot: await snapshot(tabId) };
        }
        case 'scroll': await exec(tabId, scrollFn, [c.direction]); await sleep(200); return { snapshot: await snapshot(tabId) };
        case 'back': await chrome.tabs.goBack(tabId); await sleep(300); await waitComplete(tabId); return { snapshot: await snapshot(tabId) };
        case 'forward': await chrome.tabs.goForward(tabId); await sleep(300); await waitComplete(tabId); return { snapshot: await snapshot(tabId) };
        case 'reload': await chrome.tabs.reload(tabId); await sleep(300); await waitComplete(tabId); return { snapshot: await snapshot(tabId) };
        case 'screenshot': { const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' }); return { image: (dataUrl || '').split(',')[1] || '', url: tab.url }; }
        case 'eval': { const v = await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func: evalFn, args: [String(c.script || '')] }).then(a => a[0]?.result); if (v && v.__soloErr) throw new Error(v.__soloErr); return { result: v }; }
        case 'tabs': { const ts = await chrome.tabs.query({}); return { tabs: ts.map(t => ({ id: t.id, title: t.title, url: t.url, active: t.active })) }; }
        case 'activate_tab': { await chrome.tabs.update(c.tabId, { active: true }); const t = await chrome.tabs.get(c.tabId); try { await chrome.windows.update(t.windowId, { focused: true }); } catch { } return { snapshot: await snapshot(c.tabId) }; }
        case 'new_tab': { const t = await chrome.tabs.create({ url: c.url || 'about:blank', active: true }); await waitComplete(t.id); return { snapshot: await snapshot(t.id) }; }
        case 'close_tab': await detach(c.tabId); await chrome.tabs.remove(c.tabId); return { closed: true };
        default: throw new Error('未知命令 ' + c.cmd);
    }
}

async function hello() {
    const { base, token, enabled } = await cfg();
    if (!enabled || !token) return;
    try { await fetch(base + '/hello', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }) }); } catch { }
}

async function loop() {
    if (running) return;
    running = true;
    try {
        for (;;) {
            const { base, token, enabled } = await cfg();
            if (!enabled || !token) { await setStatus('未启用'); await detachAll(); return; }
            let cmd;
            try {
                const res = await fetch(base + '/poll?token=' + encodeURIComponent(token), { method: 'GET' });
                if (res.status === 401) { await setStatus('配对码不对'); await sleep(3000); continue; }
                if (!res.ok) { await setStatus('solo 未就绪'); await sleep(2000); continue; }
                cmd = await res.json();
            } catch { await setStatus('未连上 solo（solo 开着并开启了 Chrome 控制吗？）'); await sleep(2000); continue; }
            await setStatus('已连接');
            if (!cmd || !cmd.id) continue;
            let out;
            try { out = { id: cmd.id, ok: true, result: await run(cmd) }; }
            catch (e) { out = { id: cmd.id, ok: false, error: String((e && e.message) || e) }; }
            const { base: b2, token: t2 } = await cfg();
            try { await fetch(b2 + '/result', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: t2, ...out }) }); } catch { }
        }
    } finally { running = false; }
}

chrome.runtime.onStartup.addListener(() => { hello(); loop(); });
chrome.runtime.onInstalled.addListener(() => { hello(); loop(); });
chrome.runtime.onMessage.addListener(() => { hello(); loop(); });
chrome.storage.onChanged.addListener((ch) => { if (ch.token || ch.enabled || ch.base) { hello(); loop(); } });
try { chrome.alarms.create('keepalive', { periodInMinutes: 1 }); } catch { }
chrome.alarms?.onAlarm.addListener(() => loop());
ensureDefaults().then(() => { hello(); loop(); });
