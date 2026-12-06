import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import {streamText} from '../src/text-chat/transport.js';
import {listTextModels} from '../src/text-chat/catalog.js';
import {ProviderHttpError} from '../src/text-chat/http-error.js';

const secret='fixture-sensitive-response';
const apiKey='fixture-request-key';
async function fixture(t,getResponse){
    let hits=0;
    const s=http.createServer((req,res)=>{hits++;getResponse(req,res);});
    s.listen(0,'127.0.0.1'); await once(s,'listening');
    t.after(()=>{const closed=once(s,'close');s.close();s.closeAllConnections();return closed;});
    return {url:'http://127.0.0.1:'+s.address().port+'/fixture-private-path/v1',get hits(){return hits;}};
}
function request(which,baseURL){
    const o={provider:'openai',baseURL,apiKey,model:'fixture',text:'hello'};
    if(which==='catalog')return listTextModels(o);
    return (async()=>{let text='';for await(const item of streamText(o))text+=item;return text;})();
}
for(const which of ['chat','catalog']){
    test(which+': safe, status-specific actionable HTTP errors; no retries',async t=>{
        let code, retry;
        const srv=await fixture(t,(_req,res)=>{
            res.writeHead(code,{'x-provider-secret':secret,...(retry?{'retry-after':retry}:{})});
            res.end(secret);
        });
        const hints=new Map();
        for(const status of [307,401,403,404,413,429,503,418]){
            code=status;retry='19';
            const before=srv.hits;
            await assert.rejects(()=>request(which,srv.url),e=>{
                assert.ok(e instanceof ProviderHttpError);assert.equal(e.status,status);
                assert.ok(e.message.includes(String(status)));
                assert.equal(e.retryAfterSeconds, [429,503].includes(status)?19:undefined);
                assert.ok(![secret,apiKey,'fixture-private-path','127.0.0.1'].some(x=>e.message.includes(x)));
                hints.set(status,e.message.replaceAll(String(status),'STATUS').replace(/\d+/g,'N').trim());
                return true;
            });
            assert.equal(srv.hits-before,1);
        }
        // Auth, bad route, context size and rate limit must not all say the same thing.
        assert.equal(new Set([401,404,413,429].map(s=>hints.get(s))).size,4);
    });
    test(which+': bounded Retry-After seconds and dates; malformed values never echoed',async t=>{
        let header;
        const srv=await fixture(t,(_req,res)=>{
            res.writeHead(429,header===undefined?{}:{'retry-after':header});res.end(secret);
        });
        for(const [value,expected] of [
            [undefined,undefined],['0',0],['86400',86400],['86401',undefined],['-1',undefined],
            ['2.5',undefined],['1e2',undefined],[secret,undefined],
            [new Date(Date.now()+3*86400000).toUTCString(),undefined],
        ]){
            header=value;
            await assert.rejects(()=>request(which,srv.url),e=>{
                assert.ok(e instanceof ProviderHttpError);
                assert.equal(e.retryAfterSeconds,expected);assert.ok(!e.message.includes(secret));return true;
            });
        }
        header=new Date(Date.now()+30000).toUTCString();
        await assert.rejects(()=>request(which,srv.url),e=>{
            assert.ok(Number.isInteger(e.retryAfterSeconds)&&e.retryAfterSeconds>=27&&e.retryAfterSeconds<=30);
            return true;
        });
    });
    test(which+': successful response still passes through',async t=>{
        const srv=await fixture(t,(_req,res)=>{
            if(which==='catalog'){res.setHeader('content-type','application/json');res.end('{"data":[{"id":"fixture"}]}');}
            else{res.setHeader('content-type','text/event-stream');res.end('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n');}
        });
        assert.deepEqual(await request(which,srv.url),which==='catalog'?{models:['fixture'],truncated:false}:'ok');
        assert.equal(srv.hits,1);
    });
}
for (const which of ['chat','catalog']) test(which+': millisecond fallback, priority and overload hints never cause a retry', async t=>{
    let code, headers;
    const srv=await fixture(t,(_req,res)=>{res.writeHead(code,headers);res.end(secret);});
    for(const [status,standard,ms,expected] of [
        [429,undefined,'0',0],[503,undefined,'1',1],[429,undefined,'1501',2],[503,undefined,'86400000',86400],
        [429,'7','99000',7],[503,'0','999',0],[503,'invalid','1001',2],[429,'86401','1300',2],
        [429,undefined,'86400001',undefined],[503,undefined,'1.5',undefined],[429,undefined,'-3',undefined],
        [429,undefined,'1e3',undefined],[429,undefined,secret,undefined],[429,undefined,'9'.repeat(80),undefined],
        [529,'3','5000',3],[529,undefined,'1000',undefined],[401,'2','1000',undefined]
    ]){
        code=status;headers={};if(standard!==undefined) headers['retry-after']=standard;
        headers['retry-after-ms']=ms;const before=srv.hits;
        await assert.rejects(()=>request(which,srv.url),e=>{
            assert.ok(e instanceof ProviderHttpError);assert.equal(e.status,status);assert.equal(e.retryAfterSeconds,expected);
            if(status===529)assert.match(e.message,/过载/);
            assert.ok(!e.message.includes(secret));return true;
        });
        assert.equal(srv.hits-before,1);
    }
});
