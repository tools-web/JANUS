import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {streamText,validateTextRequest} from '../src/text-chat/transport.js';

const options = {id:'next',provider:'lmstudio',model:'fixture',baseURL:'http://127.0.0.1',text:'next'};
const pair = (content,reply='A') => [{role:'user',content},{role:'assistant',content:reply}];
const exact = '中'.repeat(262142)+'😀';
const bad = [
    {text:exact+'1'},
    {text:'bad\ud800'},
    {history:pair('ok','\udfff')},
    {history:pair('x'.repeat(65536))},
    {longHistory:false,history:pair('x'.repeat(65536))},
    {longHistory:true,history:pair(exact)},
    {longHistory:true,history:Array.from({length:13},()=>pair('q')).flat()},
    {longHistory:true,history:[{role:'user',content:'unpaired'}]},
    ...[null,'true',1,{},[]].map(longHistory=>({longHistory})),
];
async function collect(input) {
    let result='';
    for await (const text of streamText(input)) result+=text;
    return result;
}
test('exact UTF-16 caps and 12 complete pairs are inclusive',()=>{
    for (const valid of [
        {text:exact,history:pair('x'.repeat(65535))},
        {longHistory:true,history:pair('x'.repeat(262141),'😀')},
        {longHistory:true,history:Array.from({length:12},()=>pair('q')).flat()}
    ]) assert.doesNotThrow(()=>validateTextRequest({...options,...valid}));
});

test('invalid input never replaces the active IPC request',()=>{
    const main=readFileSync(new URL('../desktop/main/text-chat-window.js',import.meta.url),'utf8');
    const start=main.indexOf("ipcMain.handle('solo:text:start'");
    const end=main.indexOf("ipcMain.handle('solo:text:stop'",start);
    assert.ok(start>=0 && end>start);
    let handler,stopped=0,sent=[];
    const context={ipcMain:{handle(_,fn){handler=fn}},authorize(){},validateTextRequest,AbortController,
        active:{id:'old'},stop(){stopped++},generate(run,request){sent.push(request)}};
    vm.runInNewContext(main.slice(start,end),context);
    for(const invalid of [...bad,{baseURL:'http://invalid.example'}]) {
        assert.throws(()=>handler({}, {...options,...invalid}));
        assert.equal(context.active.id,'old');
        assert.equal(stopped,0);
        assert.equal(sent.length,0);
    }
    handler({}, {...options,text:exact,longHistory:true,history:pair('Q'.repeat(128491))});
    assert.equal(stopped,1);
    assert.equal(sent[0].text,exact);
    assert.equal(sent[0].longHistory,true);
});

test('two loopback requests preserve long material exactly; control flag stays local and rejected requests never post',async t=>{
    const bodies=[], answer='回复😀';
    const server=createServer(async (req,res)=>{
        const chunks=[];
        for await (const chunk of req) chunks.push(chunk);
        bodies.push({url:req.url,body:JSON.parse(Buffer.concat(chunks).toString('utf8'))});
        res.writeHead(200,{'content-type':'text/event-stream'});
        res.end('data: '+JSON.stringify({choices:[{delta:{content:answer},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n');
    });
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    t.after(()=>{server.close();server.closeAllConnections()});
    const params={...options,baseURL:'http://127.0.0.1:'+server.address().port};
    for(const invalid of bad) await assert.rejects(collect({...params,...invalid}),/UTF-16|Unicode|历史|布尔/);
    assert.equal(bodies.length,0);
    const text=' 首\n'+'文'.repeat(128483)+'😀\n尾 ';
    assert.equal(text.length,128491);
    const reply=await collect({...params,text,longHistory:true});
    assert.equal(reply,answer);
    const history=pair(text,reply);
    await assert.rejects(collect({...params,history}),/65536/);
    assert.equal(await collect({...params,history,longHistory:true}),answer);
    assert.equal(bodies.length,2);
    for (const [i,messages] of [[0,[history[0]]],[1,[...history,{role:'user',content:params.text}]]]) {
        assert.equal(bodies[i].url,'/v1/chat/completions');
        assert.deepEqual(bodies[i].body,{model:params.model,stream:true,messages});
    }
});
