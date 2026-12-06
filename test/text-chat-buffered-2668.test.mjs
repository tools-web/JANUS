import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import test from 'node:test';
import {streamText} from '../src/text-chat/transport.js';

// Real HTTP, no cloud credentials: the two wire formats and their failure paths.
// Exercise hosts which reject stream:true rather than ignoring the flag.
const history=[{role:'user',content:'旧问题'},{role:'assistant',content:'旧回答'}];
const input={model:'fixture',text:'新问题',history,outputTokenLimit:24};
async function fixture(t, reply) {
    const requests=[];
    const server=createServer(async (req,res)=>{
        const chunks=[]; for await(const chunk of req) chunks.push(chunk);
        const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));
        requests.push({path:req.url,accept:req.headers.accept,body,authenticated:!!req.headers.authorization});
        reply(body,res);
    });
    server.listen(0,'127.0.0.1'); await once(server,'listening');
    t.after(()=>{const done=once(server,'close');server.close();server.closeAllConnections();return done;});
    return {baseURL:'http://127.0.0.1:'+server.address().port,requests};
}
async function collect(input) { let text=''; for await(const part of streamText(input)) text+=part; return text; }
const message={role:'assistant',content:[{type:'reasoning',text:'private'},{type:'text',text:'公开 🐈'}]};
for (const [provider,route] of [['lmstudio','/v1/chat/completions'],['ollama','/api/chat'],['openai','/v1/chat/completions'],['openrouter','/api/v1/chat/completions']]) {
    test(provider+' JSON-only host: one explicit request, unchanged history and token budget',async t=>{
        const {baseURL,requests}=await fixture(t,(b,res)=>{
            if(b.stream!==false){res.writeHead(400).end();return;}
            res.setHeader('content-type','application/json');
            res.end(JSON.stringify(provider==='ollama'?{done:true,done_reason:'stop',message:{role:'assistant',content:'公开 🐈',thinking:'private'},eval_count:5}
                :{choices:[{index:0,message,finish_reason:'stop'}],usage:{completion_tokens:5}}));
        });
        const opts={...input,baseURL,provider,requestUsage:true};
        await assert.rejects(collect(opts),/400/);
        assert.equal(requests.length,1,'no automatic retry or protocol downgrade');
        const modes=[],usage=[];
        assert.equal(await collect({...opts,bufferedReply:true,onDelivery:x=>modes.push(x),onUsage:x=>usage.push(x)}),'公开 🐈');
        assert.deepEqual(modes,['json']);
        assert.equal(usage.at(-1)?.outputTokens,5);
        assert.equal(requests.length,2);
        const r=requests[1],b=r.body;
        assert.equal(r.accept,'application/json');assert.equal(r.path,route);assert.equal(r.authenticated,false);
        assert.equal(b.stream,false);
        assert.deepEqual(b.messages,[...history,{role:'user',content:input.text}]);
        assert.equal(b.options?.num_predict ?? b.max_completion_tokens ?? b.max_tokens,24);
        for(const key of ['tools','stream_options','bufferedReply']) assert.equal(key in b,false);
    });
}
test('reject unsupported or malformed buffered mode before HTTP, keep original streaming request shape',async t=>{
    const {baseURL,requests}=await fixture(t,(_b,res)=>{
        res.writeHead(200,{'content-type':'text/event-stream'}).end(
            'data: {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
    });
    for(const [provider,bufferedReply] of [['gemini',true],['anthropic',false],['responses',true],['ollama',1],['lmstudio','true']])
        await assert.rejects(collect({...input,baseURL,provider,bufferedReply}),/整包 JSON/);
    assert.equal(requests.length,0);
    assert.equal(await collect({...input,baseURL,provider:'openai',requestUsage:true}),'OK');
    assert.deepEqual(requests[0].body.stream_options,{include_usage:true});
    assert.equal(requests[0].body.stream,true);
    assert.equal(requests[0].accept,'text/event-stream');
});
test('truncated or refused buffered completion is not converted to a successful exchange',async t=>{
    let reason='length';
    const {baseURL,requests}=await fixture(t,(_b,res)=>{
        res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({
            choices:[{index:0,message:{role:'assistant',content:'private discarded fragment'},finish_reason:reason}]}));
    });
    const opts={...input,baseURL,provider:'openai',bufferedReply:true};
    for(const [r,pattern] of [['length',/长度限制/],['content_filter',/限制或拒绝/]]){
        reason=r; const it=streamText(opts); await assert.rejects(it.next(),e=>pattern.test(e.message)&&!e.message.includes('private'));
    }
    assert.equal(requests.length,2);
});
