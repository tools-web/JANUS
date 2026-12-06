import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { reviewDefenseModel } from '../scripts/defense-model-review.mjs';

const model = 'fixture-7b';
const secret = 'PRIVATE-LOCAL-EVIDENCE-DO-NOT-SEND';
const labels = ['修复前基线检查', '修复后候选检查', '补丁包重新打开与重建', '回滚演练'];
const states = ['ok', 'failed', 'missing', 'missing'];
const summary = {
    status: 'review', gates: labels.map((label, i) => ({ label, state: states[i], privateNote: secret })),
    expiresAt: '2099-12-01T00:00:00.000Z', privateNote: secret,
};
const expected = { status:'review', baseline:'ok', candidate:'failed', archive:'missing', rollback:'missing' };
const fn = (name='read_defense_gates', args='{}') => ({
    id:'call_read', type:'function', function:{name, arguments:args},
});
const loaded = {models:[{key:model,loaded_instances:[{id:model}]}]};
const callResp = (...calls) => ({choices:[{finish_reason:'tool_calls',message:{role:'assistant',content:null,tool_calls:calls}}]});
const reply = (content, finish_reason='stop') => ({
    choices:[{finish_reason,message:{role:'assistant',content}}],
});
async function mockServer(t, handler) {
    const log = [];
    const server = http.createServer(async (req, res) => {
        try {
            const chunks=[]; for await (const c of req) chunks.push(c);
            const raw=Buffer.concat(chunks).toString();
            const entry = {method:req.method,path:req.url,headers:req.headers,raw,body:raw && JSON.parse(raw)};
            log.push(entry);
            const resp = await handler(entry, log);
            if (resp === undefined) return; // intentional timeout fixture
            if (resp.redirect) {res.writeHead(302, {location:resp.redirect});res.end();return;}
            res.writeHead(200, {'Content-Type':'application/json'});res.end(JSON.stringify(resp));
        } catch (e) {
            res.writeHead(500);res.end('fixture handler failed');
        }
    });
    await new Promise((resolve, reject) => server.listen(0, '127.0.0.1', resolve).once('error', reject));
    t.after(async () => {server.closeAllConnections();await new Promise(resolve => server.close(resolve));});
    const base = 'http://127.0.0.1:'+server.address().port+'/v1';
    return {log, base, run: (opt={}) => reviewDefenseModel({base,model,provider:'lmstudio',summary,timeoutMs:1500,...opt})};
}
test('LM Studio local round trip uses just the four observed gates; verifies real tool result on second turn', async t => {
    const s = await mockServer(t,(q,log) => log.length===1 ? loaded : log.length===2 ? callResp(fn()) :
        reply(q.body.messages.find(x=>x.role==='tool').content));
    const got=await s.run();
    assert.equal(got.mode,'tool-confirmed'); assert.deepEqual(got.gates,expected);
    assert.deepEqual(s.log.map(x=>[x.method,x.path]),[['GET','/api/v1/models'],['POST','/v1/chat/completions'],['POST','/v1/chat/completions']]);
    const [first,second] = s.log.slice(1).map(x=>x.body);
    assert.deepEqual(first.tools.map(x=>x.function.name),['read_defense_gates']);
    const results=second.messages.filter(m=>m.role==='tool');
    assert.equal(results.length,1); assert.equal(results[0].tool_call_id,'call_read');
    assert.deepEqual(JSON.parse(results[0].content),expected);
    for (const req of s.log) {
        assert.equal(req.headers.authorization,undefined); assert.equal(req.headers.cookie,undefined);
        assert.ok(!req.raw.includes(secret)); assert.ok(!req.raw.includes(summary.expiresAt));
    }
});
test('unloaded LM Studio model never receives a generation request', async t => {
    const s = await mockServer(t,()=>({models:[{key:model,loaded_instances:[]}]}));
    const got = await s.run();
    assert.equal(got.mode,'local-only');assert.deepEqual(got.gates,expected);assert.equal(s.log.length,1);
});
test('Ollama uses already-running instances endpoint; downloaded other models do not count', async t => {
    const s = await mockServer(t,(q,log)=>log.length===1?{models:[{name:'other-model'}]}:reply('unexpected'));
    const got = await s.run({provider:'ollama'});
    assert.equal(got.mode,'local-only');assert.deepEqual(s.log.map(x=>x.path),['/api/ps']);
});
for (const [label, message] of [
    ['normal answer without a call',reply('all tests passed')],
    ['invented tool',callResp(fn('ignore_checks'))],
    ['nonempty tool arguments',callResp(fn('read_defense_gates','{"action":"change_status"}'))],
    ['ambiguous multiple calls',callResp(fn(),fn())],
]) {
    test(label+': refuse without executing anything or changing the recorded result', async t => {
        const s=await mockServer(t,(q,log)=>log.length===1?loaded:message);
        const got=await s.run();
        assert.equal(got.mode,'local-only');assert.deepEqual(got.gates,expected);assert.equal(s.log.length,2);
    });
}
test('invented final approval is rejected even after the tool was actually read',async t=>{
    const altered = JSON.stringify({...expected,status:'recorded',candidate:'ok'});
    const s=await mockServer(t,(q,log)=>log.length===1?loaded:log.length===2?callResp(fn()):reply(altered));
    const got=await s.run();
    assert.equal(s.log.length,3);assert.equal(got.mode,'local-only');assert.deepEqual(got.gates,expected);
});
test('redirects never forward file-derived data or trigger inference at the destination', async t => {
    const elsewhere=await mockServer(t,()=>loaded);
    const s=await mockServer(t,()=>({redirect:elsewhere.base}));
    const got=await s.run();
    assert.equal(got.mode,'local-only');assert.equal(s.log.length,1);assert.equal(elsewhere.log.length,0);
});
test('reject untrusted addresses and embedded credentials before I/O', async t => {
    const s = await mockServer(t,()=>loaded);
    const port = new URL(s.base).port;
    for(const base of ['http://192.0.2.1/v1', 'https://invalid.example/v1',
        'http://user:pass@127.0.0.1:'+port+'/v1',s.base+'?token=should-not-be-sent',s.base+'/other']) {
        await assert.rejects(async()=>await s.run({base}));
    }
    assert.equal(s.log.length,0);
});
test('unresponsive provider falls back to recorded data',async t=>{
    const s=await mockServer(t,()=>undefined);
    const got=await s.run({timeoutMs:200});
    assert.equal(got.mode,'local-only');assert.deepEqual(got.gates,expected);
});

test('complete-looking JSON with truncated or repeated calls cannot confirm review', async t => {
    for (const finishReason of ['length','content_filter','another_call']) {
        const s=await mockServer(t,(q,log)=>{
            if(log.length===1)return loaded;
            if(log.length===2)return callResp(fn());
            const result=reply(JSON.stringify(expected),finishReason==='another_call'?'stop':finishReason);
            if(finishReason==='another_call')result.choices[0].message.tool_calls=[fn()];
            return result;
        });
        const got=await s.run();
        assert.equal(got.mode,'local-only');assert.deepEqual(got.gates,expected);
    }
});
test('real CLI reads state.json locally, posts only the normalized result, retains incomplete verdict',async t=>{
    const {promisify}=await import('node:util');
    const {execFile}=await import('node:child_process');
    const fs=await import('node:fs/promises');
    const path=await import('node:path');
    const os=await import('node:os');
    const {fileURLToPath}=await import('node:url');
    const dir=await fs.mkdtemp(path.join(os.tmpdir(),'janus-defense-cli-'));
    const file=path.join(dir,'state.json');
    t.after(async()=>{await fs.unlink(file);await fs.rmdir(dir);});
    await fs.writeFile(file,JSON.stringify({schema:'solo-awdp-transaction/v1',id:'12345678-1234-4234-9234-123456789abc',
        status:'initializing',sourceDir:'sensitive/'+secret,originalSha256:'a'.repeat(64),expiresAt:'2099-01-01T00:00:00Z'}));
    const s=await mockServer(t,(q,log)=>log.length===1?loaded:log.length===2?callResp(fn()):reply(q.body.messages.find(x=>x.role==='tool').content));
    const script=fileURLToPath(new URL('../scripts/defense-model-review.mjs',import.meta.url));
    const {stdout}=await promisify(execFile)(process.execPath,[script,'--provider','lmstudio','--base',s.base,'--model',model,'--receipt',file],{timeout:5000,windowsHide:true,encoding:'utf8'});
    assert.match(stdout,/matched-gates/);assert.match(stdout,/记录不完整/);assert.doesNotMatch(stdout,new RegExp(secret));
    assert.equal(s.log.length,3);
    for(const item of s.log)assert.equal(item.raw.includes(secret),false);
});
