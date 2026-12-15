import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomBytes } from 'node:crypto';
import { awaitProfileState, createQueueShelf } from '../desktop/main/queue-shelf.js';

// A fake keychain issues random handles. No machine key or network is needed.
async function fixture(t) {
    const home = await fs.mkdtemp(join(tmpdir(), 'janus-held-'));
    t.after(() => fs.rm(home, { recursive: true, force: true }));
    const keys = new Map(), sessions = new Set(['A', 'B']);
    const storage = {
        calls: 0,
        async isAsyncEncryptionAvailable() { return true; },
        async encryptStringAsync(value) {
            const handle = randomBytes(32);
            keys.set(handle.toString('hex'), value);
            return handle;
        },
        async decryptStringAsync(handle) {
            this.calls++;
            const result = keys.get(handle.toString('hex'));
            if (!result) throw new Error('key not found');
            return { result };
        },
    };
    const open = (extra = {}) => createQueueShelf({
        home, storage, sessionExists: id => sessions.has(id), platform: 'win32', ...extra,
    });
    const dir = join(home, 'held-queues');
    return { open, storage, dir, file: sid => join(dir, 'q-' + sid + '.bin'), sessions, keys };
}

test('reopening the shelf reads only counts, preserves order and never writes message text', async t => {
    const {open, storage, file, dir} = await fixture(t);
    const first = open();
    assert.deepEqual(await first.list(), []);
    await assert.rejects(fs.stat(dir), {code:'ENOENT'});
    const texts = ['  确认本周文档\n', '检查 <tag> & 表格  ', '检查 <tag> & 表格  '];
    const record = await first.save('A','',texts);
    assert.deepEqual(Object.keys(record).sort(), ['count','revision','sid']);
    const next = open();
    assert.deepEqual(await next.list(), [record]);
    assert.equal(storage.calls, 0);
    for (const name of await fs.readdir(dir)) {
        const bytes = await fs.readFile(join(dir,name));
        for (const value of texts) assert.equal(bytes.includes(Buffer.from(value)),false);
    }
    const items = await next.read('A',record.revision);
    assert.deepEqual(items.map(i => i.text),texts);
    assert.equal(new Set(items.map(i => i.id)).size,3);
    const changed = await next.discard('A',record.revision,items[1].id);
    assert.deepEqual(await first.read('A',changed.revision),[items[0],items[2]]);
    assert.equal((await first.discard('A',changed.revision,null)).count,0);
    await assert.rejects(fs.stat(file('A')),{code:'ENOENT'});
});

test('appending, duplicate clicks and stale removals cannot overwrite a more recent batch', async t => {
    const {open} = await fixture(t);
    const a = open(), b = open();
    const meta = await a.save('A','',['first']);
    const attempts = await Promise.allSettled([a.save('A',meta.revision,['x']), b.save('A',meta.revision,['y'])]);
    assert.equal(attempts.filter(x => x.status==='fulfilled').length,1);
    const latest = (await a.list())[0];
    assert.equal(latest.count,2);
    const rows = await a.read('A',latest.revision);
    assert.equal(rows[0].text,'first');
    await assert.rejects(b.read('A',meta.revision),/变化/);
    await assert.rejects(b.discard('A',meta.revision,null),/变化/);
    await assert.rejects(a.discard('A',latest.revision,'missing'),/变化/);
    await assert.rejects(a.discard('A',latest.revision,undefined),/变化/);
    assert.deepEqual(await b.list(),[latest]);
});

test('unavailable encryption, keychain errors and raw I/O errors leave prior data intact', async t => {
    const {open,storage,file} = await fixture(t);
    const shelf = open();
    const {revision} = await shelf.save('A','',['original']);
    const before = await fs.readFile(file('A'));
    storage.isAsyncEncryptionAvailable = async () => false;
    await assert.rejects(shelf.save('B','',['unavailable']),/不可用/);
    await assert.rejects(shelf.read('A',revision),/不可用/);
    storage.isAsyncEncryptionAvailable = async () => true;
    storage.encryptStringAsync = async text => { throw new Error(text); };
    await assert.rejects(shelf.save('A',revision,['must not leak']),e=>/不可用/.test(e.message) && !e.message.includes('must not leak'));
    assert.deepEqual(await fs.readFile(file('A')),before);
    const blocked = open({platform:'linux',storage:{...storage,getSelectedStorageBackend:()=> 'basic_text'}});
    await assert.rejects(blocked.read('A',revision),/不可用/);
    const saved = fs.readFile;
    const mock = t.mock.method(fs,'readFile',async (path,...args)=>{
        if(path === file('A')) throw Object.assign(new Error('I/O'),{code:'EIO'});
        return saved(path,...args);
    });
    assert.deepEqual(await shelf.list(),[{sid:'A',error:true}]);
    await assert.rejects(shelf.save('A',revision,['do not replace']),{code:'EIO'});
    mock.mock.restore();
    assert.deepEqual(await fs.readFile(file('A')),before);
});

test('a failed atomic rename leaves the original batch and removes the temporary file', async t => {
    const {open,file,dir} = await fixture(t);
    const shelf=open();
    const {revision}=await shelf.save('A','',['prior']);
    const before=await fs.readFile(file('A'));
    const rename=fs.rename;
    t.mock.method(fs,'rename',async (from,to)=>{
        if(to===file('A')) throw Object.assign(new Error('No space'),{code:'ENOSPC'});
        return rename(from,to);
    });
    await assert.rejects(shelf.save('A',revision,['new']),{code:'ENOSPC'});
    assert.deepEqual(await fs.readFile(file('A')),before);
    assert.equal((await fs.readdir(dir)).some(n=>n.endsWith('.tmp')),false);
});

test('wrong session, count mismatch and unreadable content are never returned or silently replaced', async t => {
    const {open,file,keys} = await fixture(t);
    const shelf = open();
    const {revision} = await shelf.save('A','',['private']);
    await fs.copyFile(file('A'),file('B'));
    await assert.rejects(shelf.read('B',revision),/异常/);
    await assert.rejects(shelf.save('B',revision,['new']),/异常/);
    const bytes=await fs.readFile(file('B'));
    bytes[0]=3;
    await fs.writeFile(file('A'),bytes);
    const latest=(await shelf.list()).find(r=>r.sid==='A');
    await assert.rejects(shelf.read('A',latest.revision),/异常/);
    keys.clear();
    await assert.rejects(shelf.read('B',revision),/解密/);
    assert.equal((await shelf.discard('B',revision,null)).count,0);
});

test('removal is tied to the confirmed count and revision, with no deletion before the session is removed', async t => {
    const {open,sessions} = await fixture(t);
    const shelf = open();
    const record = await shelf.save('A','',['first']);
    let removed = 0;
    await assert.rejects(shelf.removeSession('A','',()=>removed++),/变化/);
    assert.equal(removed,0);
    await assert.rejects(shelf.removeSession('A',record.revision,async()=>{throw new Error('busy')}),/busy/);
    assert.deepEqual(await shelf.list(),[record]);
    const deletion=shelf.removeSession('A',record.revision,async()=>{removed++;sessions.delete('A')});
    const save=shelf.save('A',record.revision,['too late']);
    await deletion;
    await assert.rejects(save,/会话/);
    assert.equal(removed,1);
    assert.deepEqual(await shelf.list(),[]);
});

test('bad inputs and size limits fail before modifying the shelf', async t => {
    const {open} = await fixture(t);
    const shelf=open();
    for(const sid of [null,1,'', 'x/y', '../A', 'A.json','x\\y','x\0y','x'.repeat(97)])
        await assert.rejects(shelf.save(sid,'',['a']),/无效/);
    for(const data of [null,{},'x',[{}],[' '],new Array(1),[],Array(31).fill('x'),['你'.repeat(100000)]])
        await assert.rejects(shelf.save('A','',data),/最多/);
    await assert.rejects(shelf.save('C','',['unknown']),/会话/);
    assert.deepEqual(await shelf.list(),[]);
    const current=await shelf.save('A','',Array(30).fill('ok'));
    await assert.rejects(shelf.save('A',current.revision,['one more']),/最多/);
    assert.deepEqual(await shelf.list(),[current]);
});

test('a fresh Windows profile does not acknowledge the first save before local state exists', async t=>{
    const {open,dir,file,storage}=await fixture(t);
    const userData=join(dir,'test-profile');
    await fs.mkdir(userData,{recursive:true});
    const marker=join(userData,'Local State');
    await fs.writeFile(marker,'');
    await assert.rejects(awaitProfileState(userData,0),/首次加密/);
    const shelf=open({userData});
    const {promise,resolve}=Promise.withResolvers();
    const encrypt=storage.encryptStringAsync;
    storage.encryptStringAsync=async text=>{const out=await encrypt(text);resolve();return out};
    const saving=shelf.save('A','',['first run']);
    await promise;
    await assert.rejects(fs.stat(file('A')),{code:'ENOENT'});
    await fs.writeFile(marker,'{}');
    const saved=await saving;
    assert.equal(saved.count,1);
    assert.equal((await shelf.read('A',saved.revision))[0].text,'first run');
});
