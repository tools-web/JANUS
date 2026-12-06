import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import {runProbe} from '../scripts/model-probe/receipt-check.mjs';

const model = 'synthetic-model';
const cfg = {model, cloud:'openai', allowPaidProbe:true};
const keys = {OPENAI_API_KEY:'fixture-openai-not-a-real-key', OPENROUTER_API_KEY:'fixture-openrouter-not-a-real-key'};
const urls = {openai:'https://api.openai.com/v1/chat/completions', openrouter:'https://openrouter.ai/api/v1/chat/completions'};
const answer = (content, finish_reason='stop', extra={}) => ({status:200, data:{choices:[
    {finish_reason, message:{role:'assistant', content, ...extra}}]}});
function offline(t) {
    // A transport-injection regression must never turn this suite into a live billable call.
    const block = () => { throw new Error('network disabled in this test'); };
    for (const o of [http, https]) t.mock.method(o, 'request', block);
    t.mock.method(net.Socket.prototype, 'connect', block);
    t.mock.method(globalThis, 'fetch', block);
}
function fakeEnv() {
    const reads=[];
    return {reads, env:new Proxy({...keys},{get(obj,k){reads.push(k);return obj[k];}})};
}

test('cloud: explicit billing consent, known provider, and exclusivity checked before env or transport', async t => {
    offline(t);
    const {reads,env}=fakeEnv();
    let attempts=0;
    const transport=async()=>{attempts++;return answer('unused');};
    for (const bad of [
        {cloud:'openai',model}, {...cfg,allowPaidProbe:false}, {...cfg,allowPaidProbe:'true'},
        {...cfg,cloud:'unknown'}, {...cfg,cloud:'constructor'},
        {...cfg,url:'http://127.0.0.1:1234/v1/chat/completions'},
        {url:'https://example.invalid/v1/chat/completions',model}
    ]) await assert.rejects(runProbe(bad,{transport,env}));
    assert.deepEqual(reads,[]);
    assert.equal(attempts,0);
});

test('cloud: each fixed origin receives only its own test bearer; complete an in-memory tool round trip', async t => {
    offline(t);
    for(const [cloud,url] of Object.entries(urls)){
        const keyName = cloud==='openai'?'OPENAI_API_KEY':'OPENROUTER_API_KEY';
        const {env,reads}=fakeEnv(), seen=[];
        const transport=async (to,body,timeout,opts) => {
            seen.push({url:String(to),body,timeout,auth:opts.authorization});
            if(seen.length===1)return answer('did not choose it voluntarily');
            if(seen.length===2)return answer(null,'tool_calls',{tool_calls:[{type:'function',id:'call_fixture_id',
                function:{name:'probe_receipt',arguments:'{}'}}]});
            return answer(JSON.parse(body.messages.at(-1).content).receipt);
        };
        const r=await runProbe({...cfg,cloud},{env,transport});
        assert.equal(r.auto.outcome,'text_only');assert.equal(r.named.outcome,'valid_call');
        assert.equal(r.readback.outcome,'receipt_matched');assert.equal(seen.length,3);
        assert.equal(seen[0].body.tool_choice,'auto');
        assert.equal(seen[1].body.tool_choice.function.name,'probe_receipt');
        assert.equal(seen[2].body.messages.at(-1).role,'tool');
        assert.equal(seen[2].body.messages.at(-1).tool_call_id,'call_fixture_id');
        assert.deepEqual([...new Set(reads)],[keyName]);
        for(const sent of seen){
            assert.equal(sent.url,url);assert.equal(sent.auth,'Bearer '+keys[keyName]);
            assert.equal(sent.body.model,model);
            assert.deepEqual(sent.body.tools.map(x=>x.function.name),['probe_receipt']);
            assert.doesNotMatch(JSON.stringify(sent.body),/fixture-.*-not-a-real-key/);
        }
        const output=JSON.stringify(r);
        for(const secret of [...Object.values(keys), JSON.parse(seen[2].body.messages.at(-1).content).receipt, 'call_fixture_id'])
            assert.ok(!output.includes(secret));
    }
});

test('cloud: local route never reads or forwards a provider credential, and a redirect never gets followed', async t => {
    offline(t);
    for (const cloud of [false,true]) {
        const {env,reads}=fakeEnv(), seen=[];
        const config=cloud?cfg:{model,url:'http://127.0.0.1:1234/v1/chat/completions'};
        const r=await runProbe(config,{env,transport:async (to,_body,_timeout,opts)=>{
            seen.push({url:String(to),auth:opts?.authorization});
            return {status:307,headers:{location:'https://not-a-provider.invalid/capture'},data:{sensitive:keys.OPENAI_API_KEY}};
        }});
        assert.equal(r.auto.outcome,'redirect_refused');assert.equal(r.requests,1);assert.equal(seen.length,1);
        assert.equal(seen[0].url,cloud?urls.openai:config.url);
        if(!cloud){assert.ok(!seen[0].auth);assert.deepEqual(reads,[]);}
        assert.doesNotMatch(JSON.stringify(r),/not-a-provider|fixture-openai/);
    }
});

test('cloud: missing key is not retried; sensitive transport details never escape the diagnostic', async t => {
    offline(t);
    let attempts=0;
    const transport=async()=>{
        attempts++;
        throw Object.assign(new Error('Bearer '+keys.OPENAI_API_KEY),{kind:keys.OPENAI_API_KEY});
    };
    await assert.rejects(runProbe(cfg,{env:{},transport}));assert.equal(attempts,0);
    const r=await runProbe(cfg,{env:{...keys},transport});
    assert.equal(attempts,1);assert.equal(r.auto.outcome,'transport_error');
    assert.doesNotMatch(JSON.stringify(r),/fixture-openai|Bearer|not-a-real-key/);
});
