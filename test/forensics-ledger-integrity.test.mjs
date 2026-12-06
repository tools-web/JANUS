import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cocFilePath, formatCocMarkdown, loadCocLedger, registerCocExhibit, verifyCocLedger } from '../src/forensics-coc.js';
import { makeForensicsIndexTool } from '../src/tools/forensics-index.js';

function fixture(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'janus-coc-fixture-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = cocFilePath(dir);
    const sample = path.join(dir, 'fixture.txt');
    fs.writeFileSync(sample, 'offline synthetic evidence\n');
    const put = raw => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, raw); };
    const add = () => registerCocExhibit({ caseDir: dir, filePath: sample, handler: 'test' });
    return {dir, file, sample, put, add};
}
for (const [label, raw] of [['truncated','{"exhibits":['], ['badshape','{"exhibits":"not a list"}'], ['invalid row','{"exhibits":[{}]}']]) {
    test('invalid custody ledger fails closed: ' + label, async t => {
        const {dir, file, put, add} = fixture(t);
        put(raw);
        const v = verifyCocLedger(dir, { handler: 'test' });
        assert.equal(v.ok, false);
        assert.equal(v.ledgerState, 'invalid');
        assert.equal(loadCocLedger(dir).ledgerState, 'invalid');
        assert.match(formatCocMarkdown(dir), /损坏/);
        assert.throws(add, /损坏/);
        assert.equal(fs.readFileSync(file, 'utf8'), raw);
        const tool = makeForensicsIndexTool({resolve:path.resolve});
        const result = await tool.run({action:'coc_verify'}, {cwd:dir});
        assert.equal(result.isError, true);
        assert.match(result.content, /损坏/);
    });
}
test('missing case ledger and existing empty ledger are not verified', t => {
    const {dir, file, put} = fixture(t);
    assert.equal(verifyCocLedger(dir).ok, false);
    assert.equal(loadCocLedger(dir).ledgerState, 'missing');
    assert.equal(fs.existsSync(file), false);
    put('{"exhibits":[]}');
    assert.equal(verifyCocLedger(dir).ok, false);
    assert.equal(verifyCocLedger(dir).ledgerState, 'empty');
    assert.equal(fs.readFileSync(file,'utf8'), '{"exhibits":[]}');
});
test('an unreadable ledger is not empty and cannot be replaced', t => {
    const {dir, file, add} = fixture(t);
    fs.mkdirSync(file, { recursive: true }); // EISDIR on supported desktop platforms
    assert.equal(verifyCocLedger(dir).ledgerState,'unreadable');
    assert.throws(add, /读取/);
    assert.ok(fs.statSync(file).isDirectory());
});
test('same evidence controls: intact, modified and missing', t => {
    const {dir, sample, add} = fixture(t);
    add();
    const v = () => verifyCocLedger(dir, { recordEvent: false, handler:'test' });
    assert.deepEqual([v().ok, v().verifiedCount, v().total], [true,1,1]);
    fs.appendFileSync(sample, 'extra\n');
    assert.deepEqual([v().ok,v().tamperedCount], [false,1]);
    fs.unlinkSync(sample);
    assert.deepEqual([v().ok,v().missingCount], [false,1]);
});
test('a failed ledger replacement preserves previous bytes and leaves no temporary files', t => {
    const {dir, file, add} = fixture(t);
    add();
    const oldBytes = fs.readFileSync(file);
    const rename = fs.renameSync;
    fs.renameSync = (a,b) => { if (b === file) throw Object.assign(new Error('synthetic failed rename'), {code:'EIO'});return rename(a,b); };
    try { assert.throws(() => verifyCocLedger(dir), /synthetic failed rename/); }
    finally { fs.renameSync = rename; }
    assert.deepEqual(fs.readFileSync(file), oldBytes);
    assert.deepEqual(fs.readdirSync(path.dirname(file)),[path.basename(file)]);
});