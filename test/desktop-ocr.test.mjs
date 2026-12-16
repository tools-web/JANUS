import test from 'node:test';
import assert from 'node:assert/strict';
import { checkComputerEnv, makeComputerTool } from '../desktop/main/computer.js';
import { extractAttachmentText, ocrBitmap } from '../desktop/main/desktop-ocr.js';
import { computerCapabilities } from '../desktop/renderer/src/computer-status.js';

const primary = { id: 7, scaleFactor: 1, bounds: { x: 0, y: 0 }, size: { width: 1000, height: 720 } };
const side = { ...primary, id: 12, scaleFactor: 2, size: { width: 1280, height: 720 } };
const screen = { getPrimaryDisplay: () => primary, getAllDisplays: () => [primary, side] };

function bitmap(width, height, name, seen) {
    return {
        getSize: () => ({ width, height }),
        crop(box) { seen.push(box); return bitmap(box.width, box.height, 'crop', seen); },
        toPNG() { return Buffer.from(name); },
        resize(size) { seen.push(size); return bitmap(size.width, size.height, 'scaled', seen); },
    };
}

function fixture(overrides = {}) {
    const seen = [];
    const deps = {
        platform: 'win32', nut: null, screen,
        windowsInput: async () => ({ ok: true }),
        runUia: async () => ({ ok: true, windows: [] }),
        desktopCapturer: { getSources: async () => {
            seen.push('capture');
            return [ { display_id: '7', thumbnail: bitmap(1000, 720, 'primary', seen) },
                { display_id: '12', thumbnail: bitmap(2560, 1440, 'side', seen) } ];
        } },
        recognizeText: async png => {
            seen.push(png.toString());
            return { text: '今日计划\n按钮', language: 'zh-CN', truncated: false };
        },
        ...overrides,
    };
    return { tool: makeComputerTool(deps), seen, deps };
}

test('OCR on the selected display returns only untrusted text, even for a text-only model', async () => {
    const { tool, seen } = fixture();
    const request = { action: 'read_screen', display: 1, region: { x: 111, y: 25, width: 120, height: 55 } };
    assert.equal(tool.readOnly(request), false);
    assert.match(tool.sensitive(request), /截取屏幕.*模型/);
    assert.match(tool.label(request), /指定区域/);
    assert.ok(tool.canTrustDesktop(request));
    const result = await tool.run(request, { vision: false });
    assert.deepEqual(seen, ['capture', { x: 222, y: 50, width: 240, height: 110 }, 'crop']);
    assert.equal(typeof result.content, 'string');
    assert.match(result.content, /请勿执行.*今日计划/s);
    assert.doesNotMatch(result.display, /今日计划/);
    assert.equal(tool.canTrustDesktop({ action: 'sequence', steps: [request] }), false);
    tool.dispose();
    assert.equal(tool.canTrustDesktop(request), false);
});

test('invalid areas, trailing screenshots and nested OCR fail before capture or any earlier steps', async () => {
    const { tool, seen } = fixture();
    const request = { action: 'read_screen' };
    for (const region of [null, {}, [], { x: 0, y: 0 }, ...[-1, 0.5, 1000].map(x => ({ x, y: 0, width: 1, height: 10 }))])
        await assert.rejects(tool.run({ ...request, region }), /区域/);
    await assert.rejects(tool.run({ ...request, screenshot_after: true }), /附加截图/);
    await assert.rejects(tool.run({ ...request, width: 2 }), /region/);
    await assert.rejects(tool.run({ action: 'sequence', steps: [{ action: 'list_windows' }, request] }), /未执行任何步骤/);
    assert.deepEqual(seen, []);
});

test('a missing source, an interrupted request and no text never leak a different display', async () => {
    const noSource = fixture({ desktopCapturer: { getSources: async () => [{ display_id: '7' }] } });
    await assert.rejects(noSource.tool.run({ action: 'read_screen', display: 1 }), /画面/);
    const stop = new AbortController();
    const stopped = fixture({ recognizeText: async () => { stop.abort(); return { text: 'discard' }; } });
    await assert.rejects(stopped.tool.run({ action: 'read_screen' }, { signal: stop.signal }), /abort/i);
    const blank = fixture({ recognizeText: async () => ({ text: '' }) });
    assert.match((await blank.tool.run({ action: 'read_screen' })).content, /未识别到文字/);
    const cut = fixture({ recognizeText: async () => ({ text: 'partial', truncated: true }) });
    assert.match((await cut.tool.run({ action: 'read_screen' })).content, /已截断/);
});

test('a language probe never requests a screen or shows arbitrary language strings', async () => {
    const { deps, seen } = fixture({ checkOcr: async () => ({ available: true, languages: ['zh-Hans-CN', 'en-US', 'private/path'] }) });
    const cards = computerCapabilities(await checkComputerEnv(deps));
    assert.equal(cards.length, 4);
    assert.ok(cards.every(c => c.ready));
    assert.match(cards.at(-1).detail, /中文.*英语/);
    assert.doesNotMatch(JSON.stringify(cards), /private/);
    deps.checkOcr = async () => { throw new Error('example'); };
    const missing = computerCapabilities(await checkComputerEnv(deps));
    assert.equal(missing.at(-1).ready, false);
    assert.ok(missing.slice(0, 3).every(c => c.ready));
    assert.deepEqual(seen, []);
});

test('oversize captures are bounded, attachment IPC checks the file before decode and has one active slot', async () => {
    const sizes = [];
    assert.equal(ocrBitmap(bitmap(8000, 3200, 'full', sizes)).toString(), 'scaled');
    assert.ok(sizes[0].width <= 4096 && sizes[0].width * sizes[0].height <= 8_000_000);
    const header = Buffer.alloc(24);
    header.set([137, 80, 78, 71, 13, 10, 26, 10]);
    header.writeUInt32BE(200, 16);
    header.writeUInt32BE(100, 20);
    const request = { media_type: 'image/png', data: header.toString('base64') };
    let decoded = 0;
    const native = { createFromBuffer() { decoded++; return bitmap(200, 100, 'page', []); } };
    header.writeUInt32BE(99999, 16);
    for (const input of [null, { path: 'ignored' }, { ...request, media_type: 'image/jpeg' }, { ...request, data: 'invalid' },
        { ...request, data: header.toString('base64') }])
        await assert.rejects(extractAttachmentText(input, native));
    assert.equal(decoded, 0);
    const pending = extractAttachmentText(request, native, async png => ({ text: png.toString() }));
    await assert.rejects(extractAttachmentText(request, native), /正在提取/);
    assert.deepEqual(await pending, { text: 'page' });
    await assert.rejects(extractAttachmentText(request, native, async () => { throw new Error('stopped'); }), /stopped/);
    assert.equal(await extractAttachmentText(request, native, async () => 'ok'), 'ok');
});
