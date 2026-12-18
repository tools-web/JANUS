import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ensureHelper } from '../src/bundled-helper.js';
import { windowsInput } from '../desktop/main/computer-backend.js';
import { computerCapabilities, remoteComputerSession } from '../desktop/renderer/src/computer-status.js';

const input = readFileSync(new URL('../desktop/main/computer-input.ps1', import.meta.url));
const filename = 'input-' + createHash('sha256').update(input).digest('hex') + '.ps1';
function temporaryHome(t) {
    const parent = realpathSync(tmpdir());
    const home = mkdtempSync(path.join(parent, 'janus-computer-'));
    t.after(() => {
        assert.equal(path.dirname(home), parent);
        assert.equal(realpathSync(home), home);
        rmSync(home, { recursive: true, force: true, maxRetries: 3 });
    });
    return home;
}

test('a remote home or SSH session never inherits the local desktop switch', () => {
    assert.equal(remoteComputerSession(null, 'D:/work'), false);
    assert.equal(remoteComputerSession(null, 'ssh://example/work'), true);
    assert.equal(remoteComputerSession({ cwd: 'ssh://example/work' }, ''), true);
    assert.equal(remoteComputerSession({ remote: { name: 'example' } }, 'D:/work'), true);
    assert.equal(remoteComputerSession({ cwd: 'D:/work', remote: null }, 'D:/work'), false);
});

const report = {
    platform: 'win32', ok: true, nut: false, controls: true, capture: true, uia: true, windowCount: 3,
    note: 'excluded-note', foreground: 'excluded-window',
    displays: [
        { index: 0, primary: true, width: 1920, height: 1080, scaleFactor: 1.5, id: 'excluded-id' },
        { index: 1, width: 1600, height: 900, scaleFactor: 1 },
    ],
};
test('the native fallback, DPI and visible window count are independent of window names', () => {
    const cards = computerCapabilities(report);
    assert.deepEqual(cards.map(c => [c.id, c.ready]), [['controls', true], ['capture', true], ['uia', true], ['ocr', false]]);
    assert.match(cards[0].detail, /Windows/);
    assert.match(cards[1].detail, /主屏.*1920.*1080.*150%\n.*1600.*900.*100%/);
    assert.match(cards[2].detail, /3/);
    assert.doesNotMatch(JSON.stringify(cards), /excluded/);
});

test('a loaded package alone does not mark the mouse, screen or UIA as available', () => {
    const ready = changes => computerCapabilities({ ...report, ...changes }).map(c => c.ready);
    assert.deepEqual(ready({ nut: true, controls: false, uia: false }), [false, true, false, false]);
    assert.deepEqual(ready({ capture: false }), [true, false, true, false]);
    assert.deepEqual(ready({ displays: [] }), [true, false, true, false]);
    const bad = computerCapabilities({ ...report, windowCount: 'excluded-count',
        displays: [null, { width: 'excluded-width', height: 12, scaleFactor: 'excluded-scale' }] });
    assert.equal(bad[1].ready, false);
    assert.doesNotMatch(JSON.stringify(bad), /excluded/);
    assert.ok(computerCapabilities().every(c => !c.ready));
});

test('the input source remains a bounded UTF-8 resource with a BOM', () => {
    const text = input.toString('utf8');
    assert.equal(text.charCodeAt(0), 0xfeff);
    assert.ok(input.length <= 32768);
});

test('concurrent offline setup verifies content and repairs a same-length corrupted copy', async t => {
    const home = temporaryHome(t);
    const first = ensureHelper('input', home);
    const pending = Array.from({ length: 8 }, () => ensureHelper('input', home));
    assert.ok(pending.every(job => job === first));
    for (const result of await Promise.all(pending)) assert.deepEqual(result, input);
    const folder = path.join(home, 'helpers', 'v1');
    assert.deepEqual(readdirSync(folder), [filename]);
    const file = path.join(folder, filename);
    const corrupt = Buffer.from(input);
    corrupt[0] ^= 1;
    writeFileSync(file, corrupt);
    assert.deepEqual(await ensureHelper('input', home), input);
    assert.deepEqual(readFileSync(file), input);
    assert.deepEqual(readdirSync(folder), [filename]);
});

test('only bundled helper names are accepted', t => {
    const home = temporaryHome(t);
    for (const name of ['unknown', '../input', 'input.ps1', 'constructor'])
        assert.throws(() => ensureHelper(name, home), /未知本地组件/);
    assert.deepEqual(readdirSync(home), []);
});

// Compile the fixed Win32 bindings and check struct sizes only. No screen,
// clipboard, window or pointer queries, and no real keyboard/mouse events.
test('the installed Windows input helper accepts a check on stdin', { skip: process.platform !== 'win32' }, async t => {
    const previous = process.env.SOLO_HOME;
    const home = temporaryHome(t);
    process.env.SOLO_HOME = home;
    try {
        assert.deepEqual(await windowsInput({ action: 'check' }), { ok: true });
        assert.deepEqual(readFileSync(path.join(home, 'helpers', 'v1', filename)), input);
    } finally {
        if (previous === undefined) delete process.env.SOLO_HOME;
        else process.env.SOLO_HOME = previous;
    }
});

// The caller can cancel before Add-Type completes. An already closed pipe
// must stop the helper itself, even when the request is valid and read in full.
test('a closed input pipe cancels a queued check before dispatch', {skip:process.platform !== 'win32'}, async t => {
    const home = temporaryHome(t);
    await ensureHelper('input', home);
    const shell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const script = path.join(home, 'helpers', 'v1', filename);
    const child = spawnSync(shell, ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass',
        '-File', script, '-Cooperative'], {
        windowsHide:true, timeout:15000, encoding:'utf8',
        input:Buffer.from(JSON.stringify({action:'check'})).toString('base64') + '\n',
    });
    assert.equal(child.status, 0);
    assert.equal(JSON.parse(child.stdout).ok, false);
});
