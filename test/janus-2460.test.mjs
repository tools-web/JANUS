import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

class MiniElement {
    constructor(tag) {
        this.tagName = String(tag).toUpperCase();
        this.attributes = new Map();
        this.children = [];
        this.listeners = new Map();
        this.style = { setProperty() {} };
        this.dataset = {};
        this.className = '';
        this.textContent = '';
        this.parentNode = null;
        this.isConnected = false;
    }
    getAttribute(k) { return this.attributes.get(k) ?? null; }
    setAttribute(k, v) { this.attributes.set(k, String(v)); if (k === 'class') this.className = String(v); }
    addEventListener(type, fn) {
        if (!this.listeners.has(type)) this.listeners.set(type, []);
        this.listeners.get(type).push(fn);
    }
    removeEventListener(type, fn) {
        const arr = this.listeners.get(type);
        if (!arr) return;
        const i = arr.indexOf(fn);
        if (i >= 0) arr.splice(i, 1);
    }
    appendChild(child) {
        child.parentNode = this;
        child.isConnected = this.isConnected;
        this.children.push(child);
        return child;
    }
    replaceChildren(...nodes) {
        this.children = [];
        for (const n of nodes) {
            if (n == null || n === false) continue;
            if (n instanceof MiniElement) this.appendChild(n);
            else this.appendChild(Object.assign(new MiniElement('#text'), { textContent: String(n) }));
        }
    }
    remove() {
        this.isConnected = false;
        if (this.parentNode) {
            const idx = this.parentNode.children.indexOf(this);
            if (idx >= 0) this.parentNode.children.splice(idx, 1);
            this.parentNode = null;
        }
    }
    contains(target) {
        if (target === this) return true;
        return this.children.some(c => c.contains?.(target));
    }
    querySelectorAll(pred) {
        const out = [];
        const walk = (n) => {
            if (pred(n)) out.push(n);
            for (const c of n.children) walk(c);
        };
        walk(this);
        return out;
    }
    click() {
        for (const fn of (this.listeners.get('click') ?? [])) fn({ currentTarget: this, target: this, preventDefault() {}, stopPropagation() {} });
    }
    focus() {}
    getBoundingClientRect() { return { left: 10, right: 44, top: 680, bottom: 714, width: 34, height: 34 }; }
}

test('v2.46.0 applyAppearance sets surfaceStyle, accent, density and chatStyle datasets cleanly', async (t) => {
    const htmlEl = new MiniElement('html');
    const prevDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
    t.after(() => { if (prevDoc) Object.defineProperty(globalThis, 'document', prevDoc); else delete globalThis.document; });
    globalThis.document = { documentElement: htmlEl };

    const { applyAppearance } = await import('../desktop/renderer/src/appearance.js');
    applyAppearance({ fontSize: 15, transcriptFont: 'sans', width: 'medium', motion: 'system' });
    assert.equal(htmlEl.dataset.accent, 'deepseek');
    assert.equal(htmlEl.dataset.surfaceStyle, 'studio');
    assert.equal(htmlEl.dataset.density, 'comfortable');
    assert.equal(htmlEl.dataset.chatStyle, 'cards');

    applyAppearance({ fontSize: 16.5, transcriptFont: 'serif', width: 'wide', motion: 'reduced', accent: 'cyan', surfaceStyle: 'aurora', density: 'compact', chatStyle: 'editorial' });
    assert.equal(htmlEl.dataset.accent, 'cyan');
    assert.equal(htmlEl.dataset.surfaceStyle, 'aurora');
    assert.equal(htmlEl.dataset.density, 'compact');
    assert.equal(htmlEl.dataset.chatStyle, 'editorial');
});

test('v2.46.0 openStudioThemePopover renders 4 surfaces, 6 accents, chatStyle/density/font controls & applies patches live', async (t) => {
    const body = new MiniElement('body');
    body.isConnected = true;
    const docListeners = new Map();
    const winListeners = new Map();
    const doc = {
        body,
        documentElement: new MiniElement('html'),
        createElement: tag => new MiniElement(tag),
        createElementNS: (_, tag) => new MiniElement(tag),
        createTextNode: text => Object.assign(new MiniElement('#text'), { textContent: String(text) }),
        addEventListener: (ev, fn) => docListeners.set(ev, fn),
        removeEventListener: (ev) => docListeners.delete(ev),
    };
    const win = {
        innerWidth: 1280,
        innerHeight: 800,
        addEventListener: (ev, fn) => winListeners.set(ev, fn),
        removeEventListener: (ev) => winListeners.delete(ev),
    };
    for (const [k, v] of Object.entries({ document: doc, window: win, Node: MiniElement })) {
        const prev = Object.getOwnPropertyDescriptor(globalThis, k);
        t.after(() => { if (prev) Object.defineProperty(globalThis, k, prev); else delete globalThis[k]; });
        globalThis[k] = v;
    }

    const mod = await import('../desktop/renderer/src/studio-theme-popover.js');
    assert.equal(mod.STUDIO_SURFACES.length, 4);
    assert.equal(mod.STUDIO_ACCENTS.length, 6);
    assert.equal(mod.STUDIO_CHAT_STYLES.length, 2);

    const patches = [];
    let openedSettings = 0;
    const anchor = new MiniElement('button');
    anchor.isConnected = true;
    const pop = mod.openStudioThemePopover(anchor, {
        getPrefs: () => ({ theme: 'dark', surfaceStyle: 'studio', accent: 'deepseek', chatStyle: 'cards', density: 'comfortable', fontSize: 15 }),
        onApply: p => patches.push(p),
        onOpenSettings: () => openedSettings++,
    });

    assert.equal(body.children.includes(pop), true);
    const auroraBtn = pop.querySelectorAll(n => n.getAttribute('data-surface') === 'aurora')[0];
    assert.ok(auroraBtn, 'aurora surface card rendered');
    auroraBtn.click();
    assert.deepEqual(patches.at(-1), { surfaceStyle: 'aurora' });

    const cyanBtn = pop.querySelectorAll(n => n.getAttribute('data-accent') === 'cyan')[0];
    assert.ok(cyanBtn, 'cyan accent swatch rendered');
    cyanBtn.click();
    assert.deepEqual(patches.at(-1), { accent: 'cyan' });

    // Escape closes popover and detaches cleanly
    docListeners.get('keydown')?.({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
    assert.equal(body.children.includes(pop), false);

    // Reopen and click "完整外观设置"
    const pop2 = mod.openStudioThemePopover(anchor, {
        getPrefs: () => ({}),
        onApply: p => patches.push(p),
        onOpenSettings: () => openedSettings++,
    });
    const settingsBtn = pop2.querySelectorAll(n => n.className.includes('btn sm primary'))[0];
    assert.ok(settingsBtn);
    settingsBtn.click();
    assert.equal(openedSettings, 1);
    assert.equal(body.children.includes(pop2), false);
});

test('v2.46.0 Studio UI v2 CSS tokens, Aurora material, Editorial layout & Alt+P / Start / Rail / Palette wiring', () => {
    const css = fs.readFileSync(path.join(ROOT, 'desktop/renderer/janus-studio-ui.css'), 'utf8');
    const mainRenderer = fs.readFileSync(path.join(ROOT, 'desktop/renderer/src/main.js'), 'utf8');
    const rail = fs.readFileSync(path.join(ROOT, 'desktop/renderer/src/rail.js'), 'utf8');
    const footer = fs.readFileSync(path.join(ROOT, 'desktop/renderer/src/studio-statusbar.js'), 'utf8');
    const sidebar = fs.readFileSync(path.join(ROOT, 'desktop/renderer/src/sidebar.js'), 'utf8');
    const settings = fs.readFileSync(path.join(ROOT, 'desktop/renderer/src/settings.js'), 'utf8');
    const shortcuts = fs.readFileSync(path.join(ROOT, 'desktop/renderer/src/shortcuts-modal.js'), 'utf8');
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

    assert.match(pkg.version, /^2\.(?:4[6-9]|[5-9]\d)\./);
    for (const token of [
        '[data-surface-style="aurora"]',
        '[data-accent="cyan"]',
        '[data-chat-style="editorial"]',
        '--studio-dot-grid',
        '.studio-popover',
        '.sp-surf-grid',
        '.sp-accent-row',
        '.studio-surface-thumb.is-aurora',
        '.status-line',
        '.cc-window',
        '.tw-progress-fill',
    ]) {
        assert.ok(css.includes(token), `janus-studio-ui.css missing ${token}`);
    }

    assert.ok(mainRenderer.includes('openStudioThemePopover'));
    assert.ok(mainRenderer.includes('openStudioAppearance('));
    assert.ok(mainRenderer.includes("e.key.toLowerCase() === 'p'"));
    assert.ok(mainRenderer.includes("keys: 'Alt+P'"));
    assert.ok(rail.includes('this.hk.openAppearance'));
    assert.ok(footer.includes('onAppearance(e.currentTarget)'));
    assert.ok(mainRenderer.includes('onAppearance: anchor => openStudioAppearance(anchor)'));
    assert.ok(sidebar.includes('Studio 外观工作室'));
    assert.ok(settings.includes('STUDIO_SURFACES'));
    assert.ok(settings.includes('STUDIO_CHAT_STYLES'));
    assert.ok(fs.readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf8').includes('## 2.46.0 · 2026-12-30'));
    assert.ok(shortcuts.includes("action: 'appearanceStudio'"));
});
