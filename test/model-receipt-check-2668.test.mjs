import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {endpointOf,runProbe,explain} from '../scripts/model-probe/receipt-check.mjs';
const resp=(msg,why)=>({choices:[{message:{role:'assistant',...msg},finish_reason:why}]});
const call=(opts={})=>({type:'function',id:'call_123',function:{name:'probe_receipt',arguments:'{}'},...opts});
const called=(c=call())=>resp({content:null,tool_calls:[c]},'tool_calls');
const text=s=>resp({content:s},'stop');
async function fixture(t,fn,options={}) {
    const seen=[];const server=http.createServer(async(req,res)=>{
        const chunks=[];for await(const b of req)chunks.push(b);
        const body=JSON.parse(Buffer.concat(chunks));
        seen.push({url:req.url,headers:req.headers,body});
        const spec=fn(body,seen.length);
        if(spec.hang)return;
        if(spec.redirect)res.setHeader('location', spec.redirect);
        res.writeHead(spec.status||200);res.end(spec.raw??JSON.stringify(spec));
    });
    await new Promise(r=>server.listen(0,'127.0.0.1',r));
    t.after(()=>{server.closeAllConnections();return new Promise(r=>server.close(r));});
    const url='http://127.0.0.1:'+server.address().port+'/v1/chat/completions';
    const result=await runProbe({url,model:'local-already-loaded',...options});return {seen,result};
}
test('only an explicit numeric loopback + port and exact route is accepted',()=>{
    for(const s of ['http://localhost:1234/v1/chat/completions','http://169.254.169.254:1234/v1/chat/completions','http://2130706433:1234/v1/chat/completions','http://127.0.0.1:65536/v1/chat/completions','http://u:p@127.0.0.1:1234/v1/chat/completions','https://127.0.0.1:1234/v1/chat/completions','http://127.0.0.1:1234/v1/chat/completions?secret=1','http://127.0.0.1:1234/v1/not/chat/completions'])
        assert.throws(()=>endpointOf(s));
    assert.equal(endpointOf('http://[::1]:11434/v1/chat/completions').hostname,'[::1]');
});
test('auto call and actual tool-result round trip; sanitize assistant transcript, no secret in report',async t=>{
    const {seen,result}=await fixture(t,(b,n)=>{
        if(n===1)return resp({content:'discard secret-string',tool_calls:[call()]},'tool_calls');
        return text(JSON.parse(b.messages.at(-1).content).receipt);
    });
    assert.equal(result.auto.outcome,'valid_call');assert.equal(result.named,null);
    assert.equal(result.readback.outcome,'receipt_matched');assert.equal(result.requests,2);
    for(const s of seen){assert.equal(s.url,'/v1/chat/completions');assert.equal(s.headers.authorization,undefined);assert.equal(s.body.stream,false);assert.deepEqual(s.body.tools.map(x=>x.function.name),['probe_receipt']);}
    assert.equal(seen[1].body.messages.at(-1).tool_call_id,seen[1].body.messages.at(-2).tool_calls[0].id);
    assert.doesNotMatch(JSON.stringify(seen[1].body),/secret-string/);
    assert.doesNotMatch(JSON.stringify(result),/[a-f0-9]{24}|call_123|secret-string/);
});
test('text-only auto, valid named call, incorrect readback is not counted',async t=>{
    const {result,seen}=await fixture(t,(_,i)=>i===1?text('no tool'):i===2?called():text('I think it is xyz'));
    assert.equal(result.auto.outcome,'text_only');assert.equal(seen[1].body.tool_choice.function.name,'probe_receipt');
    assert.equal(result.named.outcome,'valid_call');assert.equal(result.readback.outcome,'receipt_unconfirmed');assert.equal(result.requests,3);
    assert.match(explain(result),/指定时可调用/);
});
test('HTTP 400 allows one diagnostic fallback; mismatched function, args or shape never run',async t=>{
    for(const c of [call({function:{name:'different',arguments:'{}'}}), call({function:{name:'probe_receipt',arguments:'{"path":"private"}'}}),call({id:''})]){
        const {result}=await fixture(t,(_,i)=>i===1?{status:400}:called(c));
        assert.equal(result.auto.httpStatus,400);assert.equal(result.named.outcome,'invalid_call');assert.equal(result.readback,null);assert.equal(result.requests,2);
    }
});
test('no redirects, repeated HTTP authorization requests, leaked bodies, oversized JSON or unbounded timeouts',async t=>{
    for(const [spec,why] of [[{status:307,redirect:'http://127.0.0.1:1/private'},'redirect_refused'],[{status:401,raw:'token_private'},'http_error'],[{raw:'garbage'},'invalid_json'],[{raw:'x'.repeat(65537)},'too_large'],[{hang:true},'timeout']]){
        const {result,seen}=await fixture(t,()=>spec,{timeoutMs:350});assert.equal(seen.length,1);assert.equal(result.auto.outcome,why);assert.equal(result.named,null);
        assert.doesNotMatch(JSON.stringify(result),/private/);
    }
});
test('a truncated reply never passes the final receipt check even if text happens to match',async t=>{
    const {result}=await fixture(t,(b,i)=>i===1?called():resp({content:JSON.parse(b.messages.at(-1).content).receipt},'length'));
    assert.equal(result.readback.outcome,'interrupted');
});
