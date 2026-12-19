// 内置浏览器 v2（Browser 工具）：agent 可以打开网页、读取内容（含 Shadow DOM）、点击、悬停、下拉选择、
// 输入、组合键、等待元素/文本、四向滚动、截图、查看控制台报错与执行脚本。
// 每个会话一个浏览器窗口，共用持久化分区（登录状态保留）。
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

let _electron;
function loadElectron() {
    if (_electron !== undefined)
        return _electron;
    try {
        const require = createRequire(import.meta.url);
        const mod = require('electron');
        _electron = typeof mod === 'object' && mod ? mod : null;
    }
    catch {
        _electron = null;
    }
    return _electron;
}

export const BROWSER_ACTIONS = ['navigate', 'snapshot', 'click', 'hover', 'select', 'type', 'press', 'wait', 'scroll', 'screenshot', 'back', 'forward', 'reload', 'console', 'eval', 'close'];
const READ_ONLY = new Set(['snapshot', 'hover', 'wait', 'scroll', 'screenshot', 'back', 'forward', 'reload', 'console', 'close']);
const MAX_TEXT = 8000;
const isLocalUrl = (u) => /^(https?:\/\/)?(localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1\])(:\d+)?(\/|$)/i.test(u) || /^file:/i.test(u);
const hasUrlScheme = (s) => /^[a-z][a-z0-9+.-]*:\/\//i.test(s)
    || /^(?:about|file|javascript|data|blob|mailto|vbscript):/i.test(s)
    || (/^[a-z][a-z0-9+.-]*:/i.test(s) && !/^[a-z0-9.-]+:\d{1,5}(?:[/?#]|$)/i.test(s));
export function normalizeBrowserUrl(u) {
    const s = String(u ?? '').trim();
    if (!s)
        return '';
    if (hasUrlScheme(s))
        return s;
    if (/^(localhost|127\.|0\.0\.0\.0|\[::1\])/i.test(s))
        return `http://${s}`;
    return `https://${s}`;
}
const normalizeUrl = normalizeBrowserUrl;
/** 把 file:// URL 还原成本机文件系统路径（供 Agent.permit 做工作区外与敏感凭证路径校验） */
export function extractFileUrlPath(rawUrl, cwd = '') {
    const s = String(rawUrl ?? '').trim();
    if (!/^file:/i.test(s))
        return undefined;
    try {
        return fileURLToPath(s);
    }
    catch {
        try {
            const u = new URL(s);
            if (u.protocol !== 'file:')
                return undefined;
            const decoded = decodeURIComponent(u.pathname || '');
            if (/^\/[a-zA-Z]:/.test(decoded))
                return decoded.slice(1);
            if (u.hostname && u.hostname !== 'localhost')
                return `//${u.hostname}${decoded}`;
            return decoded || (cwd ? path.resolve(cwd) : '/');
        }
        catch {
            const rest = s.replace(/^file:(?:\/\/)?/i, '');
            try { return decodeURIComponent(rest) || '/'; }
            catch { return rest || '/'; }
        }
    }
}
const CLOUD_METADATA_HOSTS = new Set([
    '169.254.169.254',
    '100.100.100.200',
    'fd00:ec2::254',
    'metadata.google.internal',
    'metadata.goog',
]);
/** 浏览器 URL 高危检查：拦截内嵌账号密码外带、云实例元数据地址与非网页危险协议 */
export function browserUrlDanger(rawUrl) {
    const s = String(rawUrl ?? '').trim();
    if (!s)
        return undefined;
    const norm = normalizeBrowserUrl(s);
    if (!/^(?:https?|file):/i.test(norm) && norm.toLowerCase() !== 'about:blank')
        return '不支持的浏览器协议（仅允许 http / https / file）';
    try {
        const u = new URL(norm);
        if (u.username || u.password)
            return '网址里带着用户名 / 密码（会发给对方服务器）';
        const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
        if (CLOUD_METADATA_HOSTS.has(host))
            return '访问云实例元数据服务地址';
    }
    catch { }
    return undefined;
}
function isBlockedBrowserTransition(curUrl, targetUrl) {
    const target = String(targetUrl ?? '').trim();
    if (!target || target.toLowerCase() === 'about:blank')
        return false;
    if (browserUrlDanger(target))
        return true;
    const cur = String(curUrl ?? '').trim();
    const fromHttp = /^https?:/i.test(cur);
    if (fromHttp && !/^https?:/i.test(target))
        return true;
    if (!/^file:/i.test(cur) && /^file:/i.test(target))
        return true;
    return false;
}
function hostOf(u) {
    try {
        const url = new URL(u);
        return url.protocol === 'file:' ? 'file' : url.hostname;
    }
    catch {
        return '';
    }
}

// Only display URLs go through this helper. Navigation and permission
// checks still use the original destination.
function displayUrl(raw, base) {
    if (!raw || raw === 'about:blank') return raw || '';
    try {
        const u = new URL(raw, base);
        if (!['http:', 'https:', 'file:'].includes(u.protocol)) return '';
        u.username = u.password = u.search = u.hash = '';
        return u.href;
    } catch { return ''; }
}

function redactCodes(value) {
    return String(value ?? '')
        .replace(/(\b(?:https?|file):\/\/)(?:[^\s/?#@<>"]+@)?([^\s?#<>"]*)(?:[?#][^\s<>"]*)?/gi, '$1$2')
        .replace(/(密码|口令|动态码|验证码|校验码|\b(?:otp|totp|passcode|password|pin|(?:verification|authentication|sms|security|one[- ]?time)[- ]?code)\b)\s*(?:(?:[:：=]|为|是|\bis\b)\s*)?(\d(?:[ -]?\d){3,11})(?![\w-])/gi, '$1 [已隐藏]')
        .replace(/(密码|口令|动态码|验证码|校验码|\b(?:otp|totp|passcode|password|pin|(?:verification|authentication|sms|security|one[- ]?time)[- ]?code)\b)\s*(?:[:：=]|为|是|\bis\b)\s*\S+/gi, '$1 [已隐藏]');
}

// This function runs in the page. Prune editable subtrees before reading
// text nodes, including those nested in a label or an open shadow root.
// No form value, selection text or field length crosses the renderer boundary.
function collectSnapshot(urlForDisplay, redact, textOnly = false) {
    const editing = 'input,textarea,select,[contenteditable]:not([contenteditable=false i]),[role~=textbox i],[role~=searchbox i],[role~=combobox i],[role~=spinbutton i]';
    const interactive = editing + ',a[href],button,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],[role=radio],[role=switch],[role=option],[onclick],[tabindex]:not([tabindex="-1"])';
    const policies = new WeakMap();
    function policy(el) {
        if (policies.has(el)) return policies.get(el);
        const tag = el.localName;
        const field = el.matches(editing) || el.isContentEditable;
        const style = getComputedStyle(el);
        const hidden = el.hidden || el.type === 'hidden' || style.display === 'none' ||
            style.visibility === 'hidden' || style.opacity === '0' || el.getAttribute('aria-hidden') === 'true';
        const hints = ['id','class','name','autocomplete','aria-label','placeholder'].map(k => el.getAttribute(k) || '').join(' ');
        const password = el.type === 'password' || (style.webkitTextSecurity && style.webkitTextSecurity !== 'none') ||
            /password|passcode|passwd|密码|口令/i.test(hints);
        const otp = el.hasAttribute('data-otp') || /(?:^|[^a-z])(?:[mt]?otp|2fa|mfa|pin)(?:code|input|field|[^a-z]|$)|one[-_ ]?time[-_ ]?(?:code|pass)|(?:verify|verification|security|auth|sms)[-_ ]?code|验证码|动态码|校验码/i.test(hints);
        const secret = password ? '密码框' : otp ? '验证码' : '';
        const skip = hidden || field || secret || ['script','style','template','noscript','option'].includes(tag);
        const block = tag === 'br' || /^(block|flex|grid|table|list-item)/.test(style.display);
        const result = { field, hidden, secret, skip, block, pre:style.whiteSpace?.startsWith('pre') };
        policies.set(el, result);
        return result;
    }
    function visibleText(root, limit) {
        // Associated labels may be outside the field's DOM ancestry.
        for (let p = root?.parentElement; p; p = p.parentElement) {
            if (policy(p).skip) return '';
        }
        const parts = [], stack = root ? [root] : [];
        let used = 0;
        while (stack.length && used < limit) {
            const node = stack.pop();
            if (node === '\n') { parts.push(node); continue; }
            if (node.nodeType === 3) {
                const chunk = node.nodeValue.slice(0, limit - used);
                parts.push(node.parentElement && policy(node.parentElement).pre ? chunk : chunk.replace(/\s+/g, ' '));
                used += chunk.length;
                continue;
            }
            if (node.nodeType !== 1) continue;
            const { skip, block } = policy(node);
            if (skip) { parts.push(' '); continue; }
            if (block) { parts.push('\n'); stack.push('\n'); }
            const assigned = node.localName === 'slot' ? node.assignedNodes?.() : null;
            const children = assigned?.length ? assigned : (node.shadowRoot || node).childNodes;
            for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
        }
        return redact(parts.join('').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim());
    }
    const text = visibleText(document.body, 100000);
    if (textOnly) return text;
    const elements = [];
    const inherited = new WeakMap();
    function walk(root, outer = {}) {
        for (const el of root.querySelectorAll('*')) {
            if (el.hasAttribute('data-solo-ref')) el.removeAttribute('data-solo-ref');
            const { hidden, field, secret } = policy(el);
            const parent = inherited.get(el.parentElement) || outer;
            const shield = parent.shield;
            const state = { hidden:parent.hidden || hidden, shield:shield || secret || (field ? '编辑区' : '') };
            inherited.set(el, state);
            if (elements.length < 220 && !state.hidden && (!shield || field) && el.matches(interactive)) {
                const box = el.getBoundingClientRect();
                if (box.width >= 1 && box.height >= 1) {
                    const tag = el.localName;
                    const type = tag === 'input' || tag === 'button' ? el.type : '';
                    const role = el.getAttribute('role')?.match(/^[a-z]+$/i)?.[0];
                    const ref = elements.length + 1;
                    el.setAttribute('data-solo-ref', String(ref));
                    let label = secret || shield || el.getAttribute('aria-label') ||
                        (!field && visibleText(el, 256)) || el.getAttribute('placeholder') ||
                        el.getAttribute('title') || el.getAttribute('alt') || '';
                    if (!label && el.labels?.length) label = visibleText(el.labels[0], 256);
                    label = redact(label).replace(/\s+/g, ' ').trim().slice(0, 80);
                    let extra = '';
                    if (!secret && !shield) {
                        if (tag === 'a') {
                            const link = urlForDisplay(el.getAttribute('href'), document.baseURI);
                            if (link) extra = ' -> ' + link.slice(0, 100);
                        } else if (tag === 'input' && (type === 'checkbox' || type === 'radio')) {
                            extra = el.checked ? ' (checked)' : ' (unchecked)';
                        } else if (tag === 'select') {
                            extra = ' (' + el.options.length + ' options)';
                        }
                    }
                    if (el.disabled) extra += ' (disabled)';
                    elements.push('[' + ref + '] ' + tag + (type ? '[' + type + ']' : '') +
                        (role ? '{' + role + '}' : '') + ' ' + JSON.stringify(label) + extra);
                }
            }
            if (el.shadowRoot) walk(el.shadowRoot, state);
        }
    }
    walk(document);
    return { title:redact(document.title), url:urlForDisplay(location.href), text, elements,
        scroll:Math.round(scrollY), height:document.documentElement.scrollHeight, viewport:innerHeight };
}

const SNAPSHOT_JS = '(' + collectSnapshot + ')(' + displayUrl + ',' + redactCodes + ')';
const PUBLIC_TEXT_JS = '(' + collectSnapshot + ')(' + displayUrl + ',' + redactCodes + ',true)';

const FIND_REF_FN = `function __soloFindRef(ref, root = document) {
  const hit = root.querySelector('[data-solo-ref="' + ref + '"]')
  if (hit) return hit
  for (const el of root.querySelectorAll('*')) {
    if (el.shadowRoot) { const r = __soloFindRef(ref, el.shadowRoot); if (r) return r }
  }
  return null
}`;

const KEYS = {
    enter: 'Enter', return: 'Enter', escape: 'Escape', esc: 'Escape', tab: 'Tab', backspace: 'Backspace', delete: 'Delete', del: 'Delete',
    up: 'Up', down: 'Down', left: 'Left', right: 'Right', arrowup: 'Up', arrowdown: 'Down', arrowleft: 'Left', arrowright: 'Right',
    space: 'Space', home: 'Home', end: 'End', pageup: 'PageUp', pagedown: 'PageDown',
};
const MODS = {
    ctrl: 'control', control: 'control', shift: 'shift', alt: 'alt', option: 'alt', meta: 'meta', cmd: 'meta', win: 'meta',
};

/** 解析 "ctrl+a" / "shift+Tab" / "Enter" → { keyCode, modifiers } */
export function parseBrowserKey(spec) {
    const parts = String(spec ?? '').split('+').map(s => s.trim()).filter(Boolean);
    const modifiers = [];
    let main = '';
    for (const part of parts) {
        const low = part.toLowerCase();
        if (low in MODS) {
            if (!modifiers.includes(MODS[low]))
                modifiers.push(MODS[low]);
        }
        else {
            main = KEYS[low] ?? (part.length === 1 ? part : part);
        }
    }
    return { keyCode: main || (modifiers[0] ? '' : String(spec ?? '')), modifiers };
}

function abortableDelay(ms, signal) {
    if (signal?.aborted)
        return Promise.reject(new Error('Interrupted'));
    return new Promise((resolve, reject) => {
        const onAbort = () => { clearTimeout(t); reject(new Error('Interrupted')); };
        const t = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
        signal?.addEventListener('abort', onAbort, { once: true });
    });
}

export function makeBrowserTool(o) {
    let win = null;
    const logs = [];
    const downloads = [];
    const activeDownloadPromises = new Set();
    const liveDownloadItems = new Set();
    let activeDownloadDir = o?.downloadDir || '';
    let detachDownload = null;
    const allocDownloadPath = (rawName) => {
        const clean = path.basename(String(rawName || 'download.bin')).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim() || 'download.bin';
        const dir = activeDownloadDir || path.join(os.tmpdir(), 'solo-browser-downloads');
        fs.mkdirSync(dir, { recursive: true });
        const ext = path.extname(clean);
        const stem = ext ? clean.slice(0, -ext.length) : clean;
        let cand = path.join(dir, clean);
        let idx = 1;
        while (fs.existsSync(cand) && idx < 1000) {
            cand = path.join(dir, `${stem} (${idx++})${ext}`);
        }
        return cand;
    };
    const waitRecentDownloads = async (signal, maxWaitMs = 8_000) => {
        if (!activeDownloadPromises.size || signal?.aborted)
            return;
        let timer;
        let onAbort;
        await Promise.race([
            Promise.allSettled([...activeDownloadPromises]),
            new Promise(r => { timer = setTimeout(r, maxWaitMs); }),
            new Promise((_, rej) => {
                onAbort = () => rej(new Error('Interrupted'));
                signal?.addEventListener('abort', onAbort, { once: true });
            }),
        ]).finally(() => {
            clearTimeout(timer);
            if (onAbort)
                signal?.removeEventListener('abort', onAbort);
        });
    };
    const ensure = () => {
        if (win && !win.isDestroyed())
            return win;
        const BW = o.BrowserWindow ?? loadElectron()?.BrowserWindow;
        if (!BW)
            throw new Error('Electron BrowserWindow 不可用');
        const w = new BW({
            width: 1280, height: 860, show: false, title: `JANUS 浏览器 · ${o.title()}`, backgroundColor: '#ffffff', autoHideMenuBar: true,
            webPreferences: { partition: 'persist:solo-browser', sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
        });
        w.setMenuBarVisibility(false);
        w.webContents.setWindowOpenHandler(({ url }) => {
            const cur = typeof w.webContents.getURL === 'function' ? w.webContents.getURL() : '';
            if (isBlockedBrowserTransition(cur, url)) {
                logs.push(`[warn] 已拦截受限弹窗跳转: ${displayUrl(url)}`);
                return { action: 'deny' };
            }
            void w.loadURL(url).catch(() => { });
            return { action: 'deny' };
        });
        w.webContents.on?.('will-redirect', (e, targetUrl) => {
            const cur = typeof w.webContents.getURL === 'function' ? w.webContents.getURL() : '';
            if (isBlockedBrowserTransition(cur, targetUrl)) {
                try { e.preventDefault(); } catch { }
                logs.push(`[warn] 已拦截受限重定向: ${displayUrl(targetUrl)}`);
            }
        });
        w.webContents.on?.('will-navigate', (e, targetUrl) => {
            const cur = typeof w.webContents.getURL === 'function' ? w.webContents.getURL() : '';
            if (cur && cur !== 'about:blank' && isBlockedBrowserTransition(cur, targetUrl)) {
                try { e.preventDefault(); } catch { }
                logs.push(`[warn] 已拦截受限页面跳转: ${displayUrl(targetUrl)}`);
            }
        });
        // 2.4.0：拦截隐藏窗口触发的附件下载（如网盘/靶场附件），直接落盘到会话 downloads 目录，绝不弹出阻塞主进程的原生另存为对话框
        const sess = w.webContents.session;
        if (sess?.on) {
            const onWillDownload = (_ev, item, srcWc) => {
                if (srcWc && srcWc !== w.webContents)
                    return;
                let destPath;
                try {
                    destPath = allocDownloadPath(item.getFilename?.());
                    item.setSavePath?.(destPath);
                }
                catch (err) {
                    logs.push(`[error] 下载路径分配失败: ${err?.message ?? err}`);
                    return;
                }
                const rec = {
                    filename: path.basename(destPath),
                    path: destPath,
                    url: displayUrl(item.getURL?.()),
                    bytes: Number(item.getTotalBytes?.() || 0),
                    state: 'progressing',
                };
                downloads.push(rec);
                if (downloads.length > 50)
                    downloads.splice(0, downloads.length - 50);
                liveDownloadItems.add(item);
                logs.push(`[info] 开始下载附件: ${rec.filename} -> ${rec.path}`);
                const p = new Promise(resolve => {
                    item.on?.('updated', (_uEv, st) => {
                        rec.state = st || 'progressing';
                        const rx = Number(item.getReceivedBytes?.() || 0);
                        if (rx > 0)
                            rec.bytes = rx;
                    });
                    item.once?.('done', (_dEv, st) => {
                        liveDownloadItems.delete(item);
                        rec.state = st || 'completed';
                        const rx = Number(item.getReceivedBytes?.() || rec.bytes || 0);
                        if (rx > 0)
                            rec.bytes = rx;
                        logs.push(st === 'completed'
                            ? `[info] 下载完成: ${rec.path} (${rec.bytes} bytes)`
                            : `[warn] 下载结束 (${st}): ${rec.filename}`);
                        resolve();
                    });
                    if (!item.once) {
                        liveDownloadItems.delete(item);
                        rec.state = 'completed';
                        resolve();
                    }
                });
                activeDownloadPromises.add(p);
                p.finally(() => activeDownloadPromises.delete(p));
            };
            sess.on('will-download', onWillDownload);
            detachDownload = () => {
                try { sess.off?.('will-download', onWillDownload) ?? sess.removeListener?.('will-download', onWillDownload); } catch { }
            };
        }
        // 防止网盘/表单页注册 beforeunload 弹窗导致跳转、提交或关闭窗口无限挂起
        w.webContents.on?.('will-prevent-unload', e => {
            try { e.preventDefault(); } catch { }
        });
        w.webContents.on('console-message', e => {
            const lv = e.level === 'error' ? 'error' : e.level === 'warning' ? 'warn' : e.level;
            logs.push(`[${lv}] ${redactCodes(e.message)}${e.sourceId ? ` (${displayUrl(e.sourceId).split('/').pop()}:${e.lineNumber})` : ''}`);
            if (logs.length > 300)
                logs.splice(0, logs.length - 300);
        });
        w.webContents.on('did-fail-load', (_e, code, desc, url, isMain) => {
            if (isMain && code !== -3)
                logs.push(`[error] 加载失败 ${displayUrl(url)}: ${desc} (${code})`);
        });
        w.webContents.on('render-process-gone', (_e, d) => logs.push(`[error] 页面进程退出：${d.reason}`));
        w.on('page-title-updated', e => e.preventDefault());
        w.on('closed', () => {
            detachDownload?.();
            detachDownload = null;
            if (win === w)
                win = null;
        });
        if (o.visible())
            w.showInactive();
        win = w;
        return w;
    };
    const wc = () => ensure().webContents;
    /**
     * 2.3.0：统一给 executeJavaScript / insertText / capturePage 套上超时与 AbortSignal 竞速保护。
     * 解决百度网盘等 SPA 在后台隐藏窗口触发 IME/跳转/下载时 Electron IPC Promise 永久挂起（237 分钟停不下来）的根因。
     */
    const withBrowserGuard = (fn, timeoutMs, signal, timeoutMsg = '浏览器页面响应超时') => {
        if (signal?.aborted)
            return Promise.reject(new Error('Interrupted'));
        let timer;
        let onAbort;
        const p = Promise.resolve().then(fn);
        p.catch(() => { });
        return Promise.race([
            p,
            new Promise((_, rej) => {
                timer = setTimeout(() => {
                    try { if (win && !win.isDestroyed()) win.webContents.stop?.(); } catch { }
                    rej(new Error(timeoutMsg));
                }, timeoutMs);
            }),
            new Promise((_, rej) => {
                onAbort = () => {
                    try { if (win && !win.isDestroyed()) win.webContents.stop?.(); } catch { }
                    rej(new Error('Interrupted'));
                };
                signal?.addEventListener('abort', onAbort, { once: true });
            }),
        ]).finally(() => {
            clearTimeout(timer);
            if (onAbort)
                signal?.removeEventListener('abort', onAbort);
        });
    };
    const execJs = (code, signal, timeoutMs = 10_000, timeoutMsg = '页面脚本执行超时') =>
        withBrowserGuard(() => wc().executeJavaScript(code, true), timeoutMs, signal, timeoutMsg);
    const waitLoad = (timeout = 20_000, signal) => new Promise(resolve => {
        if (signal?.aborted)
            return resolve();
        const c = wc();
        let settled = false;
        let t;
        let settleTimer;
        let onAbort;
        const finish = () => {
            if (settled)
                return;
            settled = true;
            clearTimeout(t);
            clearTimeout(settleTimer);
            try { c.off('did-stop-loading', done); } catch { }
            if (onAbort)
                signal?.removeEventListener('abort', onAbort);
            resolve();
        };
        const settle = () => {
            clearTimeout(settleTimer);
            settleTimer = setTimeout(finish, 250);
        };
        const done = () => settle();
        onAbort = () => {
            try { c.stop(); } catch { }
            finish();
        };
        signal?.addEventListener('abort', onAbort, { once: true });
        if (!c.isLoading()) {
            return settle();
        }
        t = setTimeout(done, timeout);
        c.on('did-stop-loading', done);
    });
    const snapshot = async (signal) => {
        const c = wc();
        const curUrl = c.getURL();
        if (!curUrl || curUrl === 'about:blank') {
            if (downloads.length) {
                const latestDl = downloads.at(-1);
                return {
                    title: '文件下载',
                    url: latestDl?.url || 'about:blank',
                    text: `已自动拦截并保存浏览器附件下载：\n${downloads.slice(-5).map(d => `${d.path} (${d.state}${d.bytes ? `, ${d.bytes} bytes` : ''})`).join('\n')}`,
                    elements: [],
                    scroll: 0,
                    height: 0,
                    viewport: 0,
                };
            }
            throw new Error('浏览器还没有打开任何页面。先用 action "navigate" 打开一个网址。');
        }
        try {
            return await execJs(SNAPSHOT_JS, signal, 10_000, '读取页面快照超时');
        }
        catch (e) {
            if (signal?.aborted || String(e?.message ?? '') === 'Interrupted')
                throw e;
            try { c.stop?.(); } catch { }
            try {
                return await execJs(SNAPSHOT_JS, signal, 4_000, '读取页面快照超时');
            }
            catch (e2) {
                if (signal?.aborted || String(e2?.message ?? '') === 'Interrupted')
                    throw e2;
                return {
                    title: typeof c.getTitle === 'function' ? redactCodes(c.getTitle()) : '',
                    url: displayUrl(c.getURL() || curUrl),
                    text: '(页面正在重定向、弹窗或触发文件下载，脚本快照超时；可稍后 snapshot 或检查控制台)',
                    elements: [],
                    scroll: 0,
                    height: 0,
                    viewport: 0,
                };
            }
        }
    };
    const describe = (s, full = true) => {
        const rawText = String(s?.text ?? '');
        const els = Array.isArray(s?.elements) ? s.elements : [];
        const text = rawText.length > MAX_TEXT ? `${rawText.slice(0, MAX_TEXT)}\n… [页面文字还有 ${rawText.length - MAX_TEXT} 个字符没有显示；用 scroll 后再 snapshot，或用 eval 读取]` : rawText;
        const pos = s?.height > s?.viewport ? `\nScroll: ${s.scroll}/${Math.max(0, s.height - s.viewport)}px` : '';
        const dlSummary = downloads.length
            ? `\nDownloaded files:\n${downloads.slice(-5).map(d => `- ${d.path} (${d.state}${d.bytes ? `, ${d.bytes} bytes` : ''})`).join('\n')}`
            : '';
        return [
            `URL: ${displayUrl(s?.url)}`,
            `Title: ${s?.title || '(无标题)'}${pos}`,
            dlSummary,
            full ? `\nPage text:\n${text || '(空)'}` : '',
            `\nInteractive elements (use the [ref] number with click/hover/select/type):\n${els.join('\n') || '(无)'}`,
        ].filter(Boolean).join('\n');
    };
    const center = async (ref, signal) => {
        const r = await execJs(`(() => {
      ${FIND_REF_FN}
      const el = __soloFindRef(${Number(ref)})
      if (!el) return null
      el.scrollIntoView({ block: 'center', inline: 'center' })
      const b = el.getBoundingClientRect()
      return { x: b.left + b.width / 2, y: b.top + b.height / 2, tag: el.tagName.toLowerCase() }
    })()`, signal, 8_000);
        if (!r)
            throw new Error(`找不到元素 [${ref}]：页面可能已经变化，先用 snapshot 重新获取编号。`);
        return r;
    };
    const click = async (ref, signal) => {
        const p = await center(ref, signal);
        const c = wc();
        const x = Math.round(p.x);
        const y = Math.round(p.y);
        c.sendInputEvent({ type: 'mouseMove', x, y });
        c.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
        c.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
        await abortableDelay(300, signal);
        await waitLoad(20_000, signal);
    };
    const key = (k) => {
        const { keyCode, modifiers } = parseBrowserKey(k);
        if (!keyCode)
            throw new Error(`认不出按键：${k}`);
        const c = wc();
        const extra = modifiers.length ? { modifiers } : {};
        c.sendInputEvent({ type: 'keyDown', keyCode, ...extra });
        if (!modifiers.some(m => m === 'control' || m === 'alt' || m === 'meta') && (keyCode === 'Enter' || keyCode.length === 1))
            c.sendInputEvent({ type: 'char', keyCode: keyCode === 'Enter' ? '\r' : keyCode, ...extra });
        c.sendInputEvent({ type: 'keyUp', keyCode, ...extra });
    };
    const text = (s) => ({ content: s });
    const tool = {
        name: 'Browser',
        description: `Control a real Chromium browser window (built into solo) to check web pages — especially the app you are building (e.g. http://localhost:3000) — or to use sites that need clicking/typing.
Actions:
- navigate {url}: open a URL (http://, https://, file://; "localhost:3000" works). Returns the page text and numbered interactive elements (including open Shadow DOM).
- snapshot: page text and interactive element refs, excluding editable contents and URL parameters. Take a new snapshot before clicking after a page change.
- click {ref}: click an element by its [ref] number (real mouse click).
- hover {ref}: move mouse over [ref] to reveal hover menus or tooltips, then return updated elements.
- select {ref, value}: select an option in a <select> dropdown by value or visible label text.
- type {ref, text, submit?}: focus an input/textarea, replace its content with text; submit=true presses Enter afterwards.
- press {key}: press a key or combo ("Enter", "Escape", "Tab", "ctrl+a", "shift+Tab", ...).
- wait {duration?, selector?, text?}: wait up to 15s for a duration (seconds), CSS selector, or visible text to appear.
- scroll {direction: "down"|"up"|"left"|"right", amount?} · back · forward · reload
- screenshot: returns an image of the visible page (use it to check layout/visual bugs).
- console: recent console messages and load errors from the page (use it to debug).
- eval {script}: run JavaScript in the page and return its explicit result. Never use this to retrieve private fields or credentials.
- close: close the browser window.
Prefer WebFetch for simply reading documentation; use Browser when the page needs JavaScript, interaction, or visual checking.`,
        schema: {
            type: 'object',
            properties: {
                action: { type: 'string', enum: [...BROWSER_ACTIONS] },
                url: { type: 'string', description: 'URL for navigate (also accepted on snapshot / screenshot / eval / wait to auto-open first)' },
                ref: { type: 'integer', description: 'Element number from the latest snapshot (click / hover / select / type)' },
                value: { type: 'string', description: 'Option value or visible text for select' },
                text: { type: 'string', description: 'Text to type, or visible text to wait for' },
                selector: { type: 'string', description: 'CSS selector to wait for (wait action)' },
                duration: { type: 'number', description: 'Seconds to wait (max 15)' },
                submit: { type: 'boolean', description: 'Press Enter after typing' },
                key: { type: 'string', description: 'Key or combo to press (e.g. Enter, ctrl+a)' },
                direction: { type: 'string', enum: ['down', 'up', 'left', 'right'] },
                amount: { type: 'integer', description: 'Optional scroll pixels (default ~85% viewport)' },
                script: { type: 'string', description: 'JavaScript expression or IIFE for eval' },
            },
            required: ['action'],
        },
        readOnly: (i) => {
            if (i?.action === 'eval') return false;
            if (i?.url)
                return isLocalUrl(normalizeUrl(String(i.url)));
            return READ_ONLY.has(i?.action);
        },
        paths(i, cwd) {
            if (!i?.url)
                return [];
            const fp = extractFileUrlPath(normalizeUrl(String(i.url)), cwd);
            return fp ? [fp] : [];
        },
        danger(i) {
            return i?.url ? browserUrlDanger(String(i.url)) : undefined;
        },
        label(i) {
            const a = String(i?.action ?? '');
            if (a === 'navigate')
                return displayUrl(normalizeUrl(i.url));
            if (a === 'click')
                return `点击 [${i.ref}]`;
            if (a === 'hover')
                return `悬停 [${i.ref}]`;
            if (a === 'select')
                return `选择 [${i.ref}]`;
            if (a === 'type')
                return `在 [${i.ref}] 输入文字${i.submit ? ' ⏎' : ''}`;
            if (a === 'press')
                return `按键 ${i.key}`;
            if (a === 'wait')
                return i.selector ? '等待页面元素' : i.text ? '等待指定文字' : `等待 ${i.duration ?? 1}s`;
            if (a === 'eval')
                return '执行页面脚本';
            const base = { snapshot: '读取页面', scroll: `滚动 ${{ up: '向上', down: '向下', left: '向左', right: '向右' }[i.direction] ?? '向下'}`, screenshot: '截图', back: '后退', forward: '前进', reload: '刷新', console: '控制台', close: '关闭浏览器' }[a] ?? a;
            return i?.url ? `${base} ${displayUrl(normalizeUrl(i.url))}` : base;
        },
        ruleArg(i) {
            if (i?.url)
                return hostOf(normalizeUrl(String(i.url)));
            return win && !win.isDestroyed() ? hostOf(win.webContents.getURL()) : '';
        },
        async run(input, ctx = {}) {
            const a = String(input?.action ?? '');
            if (!BROWSER_ACTIONS.includes(a))
                throw new Error(`Unknown action "${a}". Use one of: ${BROWSER_ACTIONS.join(', ')}`);
            if (ctx.signal?.aborted)
                throw new Error('Interrupted');
            if (ctx.cwd && !o?.downloadDir && path.isAbsolute(String(ctx.cwd)))
                activeDownloadDir = path.join(String(ctx.cwd), 'downloads');
            const navigateTo = async (rawUrl) => {
                const url = normalizeUrl(String(rawUrl ?? ''));
                if (!rawUrl)
                    throw new Error('navigate 需要 url');
                if (!/^(?:https?|file):/i.test(url) && url.toLowerCase() !== 'about:blank')
                    throw new Error('不支持的网址协议（仅支持 http://、https://、file://）');
                const c = wc();
                logs.length = 0;
                const abortLoad = () => { try { c.stop(); } catch { } };
                let loadTimer;
                let onNavAbort;
                try {
                    await Promise.race([
                        c.loadURL(url),
                        new Promise((_, rej) => { loadTimer = setTimeout(() => rej(new Error('timeout')), 30_000); }),
                        new Promise((_, rej) => {
                            onNavAbort = () => {
                                abortLoad();
                                rej(new Error('Interrupted'));
                            };
                            if (ctx.signal?.aborted)
                                return onNavAbort();
                            ctx.signal?.addEventListener('abort', onNavAbort, { once: true });
                        }),
                    ]);
                }
                catch (e) {
                    if (ctx.signal?.aborted)
                        throw new Error('Interrupted');
                    const msg = String(e?.message ?? e);
                    if (/ERR_ABORTED/.test(msg))
                        await waitLoad(20_000, ctx.signal);
                    else if (msg === 'timeout')
                        logs.push('[warn] 页面 30 秒还没加载完，先返回当前内容');
                    else
                        throw new Error(`打不开 ${displayUrl(url)}：${msg.match(/ERR_[A-Z_]+/)?.[0] || '页面加载失败'}${/localhost|127\./.test(url) ? '（开发服务器启动了吗？）' : ''}`);
                }
                finally {
                    clearTimeout(loadTimer);
                    if (onNavAbort)
                        ctx.signal?.removeEventListener('abort', onNavAbort);
                }
                if (ctx.signal?.aborted)
                    throw new Error('Interrupted');
            };
            const ensureUrlIfProvided = async () => {
                if (!input?.url)
                    return;
                const want = normalizeUrl(String(input.url));
                const cur = win && !win.isDestroyed() ? win.webContents.getURL() : '';
                if (!cur || cur === 'about:blank' || cur !== want)
                    await navigateTo(input.url);
            };
            switch (a) {
                case 'navigate': {
                    await navigateTo(input.url);
                    await waitRecentDownloads(ctx.signal);
                    const s = await snapshot(ctx.signal);
                    const errs = logs.filter(l => l.startsWith('[error]'));
                    return { content: describe(s) + (errs.length ? `\n\nConsole errors: ${errs.length} (use console for details)` : ''), display: s.title || hostOf(s.url) };
                }
                case 'snapshot': {
                    await ensureUrlIfProvided();
                    await waitRecentDownloads(ctx.signal, 3_000);
                    const s = await snapshot(ctx.signal);
                    return { content: describe(s), display: `${s.elements.length} 个可操作元素` };
                }
                case 'click': {
                    const ref = Number(input.ref);
                    if (!ref)
                        throw new Error('click 需要 ref（先 snapshot 拿到元素编号）');
                    await click(ref, ctx.signal);
                    await waitRecentDownloads(ctx.signal);
                    const s = await snapshot(ctx.signal);
                    return { content: `Clicked [${ref}].\n\n${describe(s, false)}`, display: s.title || '已点击' };
                }
                case 'hover': {
                    const ref = Number(input.ref);
                    if (!ref)
                        throw new Error('hover 需要 ref');
                    const p = await center(ref, ctx.signal);
                    wc().sendInputEvent({ type: 'mouseMove', x: Math.round(p.x), y: Math.round(p.y) });
                    await abortableDelay(220, ctx.signal);
                    const s = await snapshot(ctx.signal);
                    return { content: `Hovered [${ref}].\n\n${describe(s, false)}`, display: `悬停 [${ref}]` };
                }
                case 'select': {
                    const ref = Number(input.ref);
                    if (!ref || input.value == null)
                        throw new Error('select 需要 ref 和 value');
                    const target = JSON.stringify(String(input.value));
                    const picked = await execJs(`(() => {
                      ${FIND_REF_FN}
                      const el = __soloFindRef(${ref})
                      if (!el || el.tagName.toLowerCase() !== 'select') return null
                      const want = ${target}
                      const opt = [...el.options].find(o => o.value === want || o.text.trim() === want || o.text.toLowerCase().includes(want.toLowerCase()))
                      if (!opt) return { error: '找不到指定选项，请核对下拉框。' }
                      el.value = opt.value
                      el.dispatchEvent(new Event('input', { bubbles: true }))
                      el.dispatchEvent(new Event('change', { bubbles: true }))
                      return { selected: true }
                    })()`, ctx.signal, 8_000);
                    if (!picked)
                        throw new Error(`找不到下拉框 [${ref}]`);
                    if (picked.error)
                        throw new Error(picked.error);
                    await abortableDelay(200, ctx.signal);
                    const s = await snapshot(ctx.signal);
                    return { content: `Selected an option in [${ref}].\n\n${describe(s, false)}`, display: '已选择' };
                }
                case 'type': {
                    const ref = Number(input.ref);
                    if (!ref)
                        throw new Error('type 需要 ref');
                    const c = wc();
                    const ok = await execJs(`(() => {
            ${FIND_REF_FN}
            const el = __soloFindRef(${ref})
            if (!el) return false
            el.scrollIntoView({ block: 'center' })
            el.focus()
            if ('select' in el && typeof el.select === 'function') el.select()
            else { const r = document.createRange(); r.selectNodeContents(el); const s = getSelection(); s.removeAllRanges(); s.addRange(r) }
            return true
          })()`, ctx.signal, 8_000);
                    if (!ok)
                        throw new Error(`找不到元素 [${ref}]：先用 snapshot 重新获取编号。`);
                    const t = String(input.text ?? '');
                    if (t) {
                        try { c.focus?.(); } catch { }
                        let inserted = false;
                        if (typeof c.insertText === 'function') {
                            try {
                                await withBrowserGuard(() => c.insertText(t), 3_000, ctx.signal, '输入文本响应超时');
                                inserted = true;
                            }
                            catch (ie) {
                                if (ctx.signal?.aborted || String(ie?.message ?? '') === 'Interrupted')
                                    throw ie;
                            }
                        }
                        // 对隐藏窗口下 insertText 超时，或百度网盘等 React/Vue 受控输入框未写入成功的情况，用原生原型 setter 兜底同步
                        await execJs(`(() => {
                          ${FIND_REF_FN}
                          const el = __soloFindRef(${ref})
                          if (!el) return false
                          const want = ${JSON.stringify(t)}
                          const tag = (el.tagName || '').toLowerCase()
                          if ((tag === 'input' || tag === 'textarea') && (${!inserted} || el.value !== want)) {
                            const proto = tag === 'textarea' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
                            const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
                            if (setter) setter.call(el, want); else el.value = want
                            el.dispatchEvent(new InputEvent('input', { bubbles: true, data: want, inputType: 'insertText' }))
                            el.dispatchEvent(new Event('change', { bubbles: true }))
                          } else if (!${inserted} && el.isContentEditable) {
                            el.textContent = want
                            el.dispatchEvent(new InputEvent('input', { bubbles: true, data: want, inputType: 'insertText' }))
                          }
                          return true
                        })()`, ctx.signal, 5_000).catch(e => {
                            if (ctx.signal?.aborted || String(e?.message ?? '') === 'Interrupted')
                                throw e;
                        });
                    }
                    else {
                        c.sendInputEvent({ type: 'keyDown', keyCode: 'Backspace' });
                        c.sendInputEvent({ type: 'keyUp', keyCode: 'Backspace' });
                    }
                    if (input.submit) {
                        key('Enter');
                        await abortableDelay(300, ctx.signal);
                        await waitLoad(15_000, ctx.signal);
                    }
                    const s = await snapshot(ctx.signal);
                    return { content: `Typed into [${ref}]${input.submit ? ' and pressed Enter' : ''}.\n\n${describe(s, Boolean(input.submit))}`, display: '已输入' };
                }
                case 'press': {
                    if (!input.key)
                        throw new Error('press 需要 key');
                    key(String(input.key));
                    await abortableDelay(280, ctx.signal);
                    await waitLoad(15_000, ctx.signal);
                    const s = await snapshot(ctx.signal);
                    return { content: `Pressed ${input.key}.\n\n${describe(s, false)}`, display: `按键 ${input.key}` };
                }
                case 'wait': {
                    await ensureUrlIfProvided();
                    const timeoutMs = Math.min(15_000, Math.max(200, Math.round((Number(input.duration) || (input.selector || input.text ? 10 : 1)) * 1000)));
                    if (!input.selector && !input.text) {
                        await abortableDelay(timeoutMs, ctx.signal);
                        const s = await snapshot(ctx.signal);
                        return { content: `Waited ${timeoutMs / 1000}s.\n\n${describe(s, false)}`, display: `等待 ${timeoutMs / 1000}s` };
                    }
                    const deadline = Date.now() + timeoutMs;
                    let matched = false;
                    while (Date.now() < deadline) {
                        if (ctx.signal?.aborted)
                            throw new Error('Interrupted');
                        matched = await execJs(`(() => {
                          const sel = ${JSON.stringify(input.selector ?? '')};
                          const txt = ${JSON.stringify(input.text ?? '')};
                          if (sel && document.querySelector(sel)) return true;
                          if (txt && (${PUBLIC_TEXT_JS}).includes(txt)) return true;
                          return false;
                        })()`, ctx.signal, 5_000);
                        if (matched)
                            break;
                        await abortableDelay(250, ctx.signal);
                    }
                    const s = await snapshot(ctx.signal);
                    return {
                        content: `${matched ? 'Wait condition matched.' : `Wait timed out after ${timeoutMs / 1000}s.`}\n\n${describe(s, false)}`,
                        display: matched ? '条件已满足' : '等待超时',
                    };
                }
                case 'scroll': {
                    const dir = String(input.direction ?? 'down');
                    const amt = Number(input.amount) || 0;
                    const js = dir === 'left' || dir === 'right'
                        ? `window.scrollBy(${dir === 'left' ? -1 : 1} * ${amt || 'Math.round(innerWidth * 0.7)'}, 0)`
                        : `window.scrollBy(0, ${dir === 'up' ? -1 : 1} * ${amt || 'Math.round(innerHeight * 0.85)'})`;
                    await execJs(js, ctx.signal, 5_000);
                    await abortableDelay(200, ctx.signal);
                    const s = await snapshot(ctx.signal);
                    return { content: describe(s), display: `滚动到 ${s.scroll}px` };
                }
                case 'back':
                case 'forward':
                case 'reload': {
                    const c = wc();
                    const h = c.navigationHistory;
                    if (a === 'back') {
                        if (!h.canGoBack())
                            throw new Error('没有可以后退的页面');
                        h.goBack();
                    }
                    else if (a === 'forward') {
                        if (!h.canGoForward())
                            throw new Error('没有可以前进的页面');
                        h.goForward();
                    }
                    else
                        c.reload();
                    await abortableDelay(300, ctx.signal);
                    await waitLoad(20_000, ctx.signal);
                    const s = await snapshot(ctx.signal);
                    return { content: describe(s), display: s.title || a };
                }
                case 'screenshot': {
                    await ensureUrlIfProvided();
                    const w = ensure();
                    if (!w.webContents.getURL() || w.webContents.getURL() === 'about:blank')
                        throw new Error('浏览器还没有打开任何页面。先用 action "navigate" 打开一个网址，或在本次调用直接传入 url。');
                    let img = await withBrowserGuard(() => w.webContents.capturePage(undefined, { stayHidden: !w.isVisible() }), 10_000, ctx.signal, '页面截图超时');
                    if (img.isEmpty())
                        throw new Error('截图失败（页面还没渲染出来）');
                    const sz = img.getSize();
                    if (sz.width > 1280)
                        img = img.resize({ width: 1280 });
                    const blocks = [
                        { type: 'text', text: `Screenshot of ${displayUrl(w.webContents.getURL())} (${img.getSize().width}×${img.getSize().height})` },
                        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: img.toPNG().toString('base64') } },
                    ];
                    return { content: blocks, display: `截图 ${img.getSize().width}×${img.getSize().height}` };
                }
                case 'console': {
                    const out = logs.slice(-80);
                    return text(out.length ? out.join('\n') : '(没有控制台消息)');
                }
                case 'eval': {
                    await ensureUrlIfProvided();
                    if (!input.script)
                        throw new Error('eval 需要 script');
                    const r = await execJs(String(input.script), ctx.signal, 15_000, '脚本 15 秒没有返回');
                    let s;
                    try {
                        s = typeof r === 'string' ? r : JSON.stringify(r, null, 2) ?? 'undefined';
                    }
                    catch {
                        s = String(r);
                    }
                    return { content: s.length > 20_000 ? `${s.slice(0, 20_000)}\n… [截断]` : s, display: '已执行' };
                }
                case 'close': {
                    if (win && !win.isDestroyed())
                        win.close();
                    win = null;
                    return text('Browser closed.');
                }
            }
        },
        onAbort() {
            for (const item of [...liveDownloadItems]) {
                try { item.cancel?.(); } catch { }
            }
            liveDownloadItems.clear();
            try {
                if (win && !win.isDestroyed())
                    win.webContents.stop?.();
            }
            catch { }
        },
        dispose() {
            for (const item of [...liveDownloadItems]) {
                try { item.cancel?.(); } catch { }
            }
            liveDownloadItems.clear();
            detachDownload?.();
            detachDownload = null;
            if (win && !win.isDestroyed())
                win.destroy();
            win = null;
        },
    };
    return tool;
}
