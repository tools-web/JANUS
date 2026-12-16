import { call } from './api.js';
import { attachmentLabel } from './attachment-display.js';
import { h, imgSrc } from './dom.js';
import { S } from './state.js';
import { openDialog, toast } from './ui.js';

// Keep undo data out of the outgoing attachment, including any local path.
const originals = new WeakMap();
// Closing the dialog does not interrupt the Windows worker. Let the running
// request settle, then skip any preview that was closed while waiting.
let recognition = Promise.resolve();

export function ocrDraft(list, file, active) {
    const original = originals.get(file);
    if (!original && !['image/png', 'image/jpeg'].includes(file.image?.media_type)) return null;
    const current = () => active() && list.includes(file);
    return {
        current,
        restore: !!original,
        replace(text) {
            if (!current()) return -1;
            const i = list.indexOf(file);
            if (original) {
                list[i] = original;
                originals.delete(file);
            } else {
                if (typeof text !== 'string' || !text.trim()) return -1;
                const stem = attachmentLabel(file).replace(/\.[^.]+$/, '')
                    .replace(/[\x00-\x1f<>:"/\\|?*]/g, '_').trim() || '图片';
                list[i] = { name: stem + ' · 识别.txt', text };
                originals.set(list[i], file);
            }
            return i;
        },
    };
}

export function attachmentOcrButton(composer, file) {
    const list = composer.atts;
    const draft = ocrDraft(list, file, () => composer.atts === list && !composer.mismatchedAttachments());
    if (!draft) return null;
    const label = draft.restore ? '恢复图片' : '提取文字';
    const button = h('button', {
        type: 'button', class: draft.restore ? 'attachment-restore' : 'attachment-ocr',
        'aria-label': label + '，' + attachmentLabel(file),
        title: draft.restore ? '撤销文字替换，恢复原图' : '在本机识别文字，核对后可用文字替换这张图片',
        onclick() {
            if (composer.ocrPreview) return;
            if (!draft.current()) return toast('附件已变化，请回到原项目检查草稿。');
            if (draft.restore) return apply();
            showPreview(composer, file, button, draft, apply);
        },
    }, label);
    function apply(text) {
        const index = draft.replace(text);
        if (index < 0) return;
        composer.renderAtts();
        composer.updateSend();
        composer.attsEl.children[index]?.querySelector('.attachment-ocr, .attachment-restore')?.focus();
    }
    return button;
}

function showPreview(composer, file, opener, draft, apply) {
    const loc = composer.hk.cwd(), sid = S.current, screen = S.screen;
    const current = () => draft.current() && composer.hk.cwd() === loc && S.current === sid && S.screen === screen;
    const status = h('p', { role: 'status', class: 'ocr-status' }, '正在本机识别文字…');
    const editor = h('textarea', {
        class: 'textarea', 'aria-label': '识别结果，可编辑', spellcheck: 'false', disabled: true,
        placeholder: '核对识别结果，删去不想发送的内容', oninput: () => { use.disabled = !editor.value.trim(); },
    });
    const use = h('button', { type: 'button', class: 'btn primary ocr-apply', disabled: true, onclick() {
        if (!alive() || !editor.value.trim()) return;
        close();
        apply(editor.value);
    } }, '用文字替换图片');
    const cancel = h('button', { type: 'button', class: 'btn ghost', onclick: () => close() }, '取消');
    const body = h('div', { class: 'ocr-preview' },
        h('p', null, '替换后，这张图片将改为文字附件。发送前可以恢复原图。'),
        h('div', { class: 'ocr-review' },
            h('img', { src: imgSrc(file.image), alt: attachmentLabel(file) }), editor),
        status, h('div', { class: 'actions' }, cancel, use));
    const close = openDialog({ title: '从图片提取文字', wide: true, body, containKeys: true, onClose() {
        composer.ocrPreview = null;
        if (current() && opener.isConnected) opener.focus({ preventScroll: true });
    } });
    body.closest('.dialog')?.setAttribute('aria-label', '从图片提取文字');
    composer.ocrPreview = { current, close };
    cancel.focus();
    function alive() {
        if (composer.ocrPreview?.close !== close) return false;
        if (current()) return true;
        close();
        return false;
    }
    const request = recognition.then(() => alive() ? call('image.ocr', { image: file.image }) : null);
    recognition = request.then(() => {}, () => {});
    void request.then(result => {
        if (!alive()) return;
        const text = typeof result?.text === 'string' ? result.text : '';
        if (!text.trim()) {
            status.textContent = '没有识别到文字。请试试字号更大、对比更清晰的图片。';
            return;
        }
        editor.value = text;
        editor.disabled = use.disabled = false;
        status.textContent = result.truncated ? '文字较长，识别结果已截断。请核对后再替换。' : '请对照原图核对文字，尤其是数字和符号。';
        if (document.activeElement === cancel) editor.focus({ preventScroll: true });
    }, () => {
        if (alive()) status.textContent = '本机识别失败，原图已保留。请检查 Windows 语言包，或换一张较小的图片重试。';
    });
}
