import { call } from './api.js';
import { h, icon, dismiss } from './dom.js';
import { currentView } from './state.js';
import { toast } from './ui.js';

/** A review form lives outside the updating activity panel so refreshes keep its draft. */
export class OcrReviewSection {
    constructor(sid) {
        this.sid = sid; this.lastRefresh = 0; this.pending = false;
        this.list = h('div', { class: 'ocr-records' });
        this.message = h('p', { class: 'ocr-hint', role: 'status' }, '读取本会话已保存的 OCR…');
        this.refreshButton = h('button', { class: 'btn ghost sm', type: 'button', onclick: () => void this.refresh(true) }, icon('refresh'), '刷新');
        // 0.80 UI：没有 OCR 结果时整块不显示，不占「证据」页的位置；有结果或读取失败才出现
        this.el = h('section', { class: 'panel-section ocr-section', 'aria-label': 'OCR 校对', hidden: true },
            h('h4', null, icon('file'), 'OCR 校对', h('span', { class: 'grow' }), this.refreshButton), this.message, this.list);
    }
    isCurrent() { return currentView()?.sid === this.sid; }
    async refresh(force = false) {
        if (this.pending || (!force && Date.now() - this.lastRefresh < 3000)) return;
        this.pending = true; this.refreshButton.disabled = true;
        try {
            const result = await call('ocr.review.list', this.sid);
            if (!this.isCurrent()) return;
            this.lastRefresh = Date.now();
            this.el.hidden = !result.items.length;
            this.message.textContent = result.items.length ? `原始识别结果与校订分开保存${result.truncated ? ' · 显示最近 100 个文件' : ''}` : '运行 OCR 后，已保存的识别结果会出现在这里。';
            this.list.replaceChildren(...result.items.map(item => h('div', { class: 'ocr-record' },
                h('div', { class: 'ocr-record-label' }, h('strong', { title: item.filename }, item.filename),
                    h('small', null, item.revisionCount ? `${item.revisionCount} 次校订 · 原结果保留` : '待人工校对')),
                h('button', { class: 'btn ghost sm', type: 'button', onclick: () => void this.open(item) }, '查看并校对'))));
        } catch (error) {
            if (this.isCurrent()) { this.el.hidden = false; this.message.textContent = `读取失败：${error.message}`; this.list.replaceChildren(); }
        } finally { this.pending = false; this.refreshButton.disabled = false; }
    }
    async open(item) {
        if (!this.isCurrent() || this.opening) return;
        this.opening = true;
        try {
            const view = await call('ocr.review.read', this.sid, { recordId: item.id, expectedHash: item.hash });
            if (this.isCurrent()) openOcrEditor(this.sid, view, () => void this.refresh(true));
        } catch (error) { if (this.isCurrent()) toast(error.message, 'error'); }
        finally { this.opening = false; }
    }
}

export function openOcrEditor(sid, view, onSaved) {
    const trigger = document.activeElement;
    let index = 0, busy = false, closed = false, dirty = false, discardArmed = false;
    const draft = view.pages.map(p => p.correctedText);
    const current = () => currentView()?.sid === sid;
    const status = h('p', { class: 'ocr-save-status', role: 'status', 'aria-live': 'polite' });
    const meta = h('p', { class: 'ocr-hint' });
    const original = h('textarea', { class: 'textarea ocr-text', readOnly: true, rows: 7, 'aria-label': '原始识别文本' });
    const raw = h('pre', { class: 'ocr-raw', tabindex: 0 });
    const corrected = h('textarea', { class: 'textarea ocr-text', rows: 9, spellcheck: false, maxLength: 80000, 'aria-label': '校订文字' });
    const selector = h('select', { class: 'input ocr-page-select', 'aria-label': '选择 OCR 页', onchange: () => { index = Number(selector.value); discardArmed = false; cancel.textContent = '关闭'; showPage(); } },
        ...view.pages.map((p, i) => h('option', { value: i }, `第 ${p.page} 页 / 共 ${view.totalPages} 页`)));
    const cancel = h('button', { class: 'btn ghost', type: 'button', onclick: () => close(discardArmed) }, '关闭');
    const save = h('button', { class: 'btn primary', type: 'button', disabled: true, onclick: () => void submit() }, '保存为新校订');
    const showPage = () => {
        const p = view.pages[index]; original.value = p.recognizedText; raw.textContent = p.rawText; corrected.value = draft[index];
        meta.textContent = `${p.language} · 区域 (${p.region.x}, ${p.region.y}, ${p.region.width} × ${p.region.height}) · 旋转 ${p.rotation}° · 置信度${p.confidence === null ? '未知，请核对原件' : ` ${p.confidence.toFixed(1)}/100${p.requiresReview ? '，请人工校对' : ''}`}`;
    };
    corrected.addEventListener('input', () => {
        draft[index] = corrected.value;
        dirty = draft.some((text, i) => text !== view.pages[i].correctedText);
        discardArmed = false; cancel.textContent = '关闭';
        save.disabled = busy || !dirty;
        status.textContent = '未保存';
    });
    const overlay = h('div', { class: 'overlay ocr-overlay' });
    const dialog = h('div', { class: 'dialog wide ocr-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'OCR 校对' },
        h('h3', null, 'OCR 校对 · ', view.source.filename),
        h('p', { class: 'ocr-hint' }, view.notice),
        h('details', { class: 'ocr-origin' }, h('summary', null, '来源记录'), h('code', null, `SHA-256 ${view.source.sha256}`)),
        h('label', { class: 'fld' }, h('span', null, '页面'), selector), meta,
        h('div', { class: 'ocr-edit-grid' },
            h('label', { class: 'fld' }, h('span', null, '原始识别文本（只读）'), original),
            h('label', { class: 'fld' }, h('span', null, '校订文字'), corrected)),
        h('details', null, h('summary', null, '查看引擎原始文字'), raw), status,
        h('div', { class: 'actions' }, cancel, save));
    overlay.append(dialog);
    function close(discardConfirmed = false) {
        if (closed || busy) return;
        if (dirty && !discardConfirmed) { status.textContent = '有未保存校订。请保存，或点击“放弃校订并关闭”。'; cancel.textContent = '放弃校订并关闭'; discardArmed = true; return; }
        closed = true; document.removeEventListener('keydown', key, true); dismiss(overlay);
        if (trigger?.isConnected && current()) trigger.focus();
    }
    async function submit() {
        if (busy || closed) return;
        if (!current()) { status.textContent = '当前已切换会话。请回到原会话后保存；校订文字仍保留。'; return; }
        if (draft.reduce((n, text) => n + text.length, 0) > 80000) { status.textContent = '校订总文字超过 80,000 字符上限。'; return; }
        busy = true; save.disabled = true; cancel.disabled = true; corrected.disabled = true; selector.disabled = true; status.textContent = '正在保存并重新打开核验…';
        try {
            const result = await call('ocr.review.save', sid, { recordId: view.recordId, expectedHash: view.recordHash, revisionId: view.revisionId, revisionHash: view.revisionHash,
                pages: view.pages.map((p, i) => ({ page: p.page, text: draft[i] })) });
            if (!result?.verified) throw new Error('保存未返回已核验结果。');
            view.revisionId = result.recordId; view.revisionHash = result.recordHash;
            view.pages.forEach((p, i) => { p.correctedText = draft[i]; });
            dirty = false; discardArmed = false; status.textContent = '校订已保存并重开核验，原识别结果保留。'; cancel.textContent = '关闭'; onSaved?.();
        } catch (error) { status.textContent = `未确认保存成功：${error.message} 当前校订文字仍保留。`; }
        finally { busy = false; save.disabled = !dirty; cancel.disabled = false; corrected.disabled = false; selector.disabled = false; }
    }
    function key(event) {
        if (closed) return;
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
        else if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); if (dirty) void submit(); }
        // Keep main-window commands out of the modal while preserving native text editing.
        else if ((event.ctrlKey || event.metaKey) && ['n', 'k', ',', 'f', '`', 'j', 'b', 'o', '=', '+', '-', '0', '.'].includes(event.key.toLowerCase())) {
            event.preventDefault(); event.stopPropagation();
        }
        else if (event.key === 'Tab') {
            const focusable = [...dialog.querySelectorAll('button:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, [tabindex="0"]')].filter(el => el.getClientRects().length);
            const first = focusable[0], last = focusable.at(-1);
            if (event.shiftKey && (document.activeElement === first || !dialog.contains(document.activeElement))) { event.preventDefault(); last?.focus(); }
            else if (!event.shiftKey && (document.activeElement === last || !dialog.contains(document.activeElement))) { event.preventDefault(); first?.focus(); }
        }
    }
    overlay.addEventListener('mousedown', event => { if (event.target === overlay) close(); });
    document.body.append(overlay); document.addEventListener('keydown', key, true); showPage(); corrected.focus();
    return { close, element: overlay };
}
