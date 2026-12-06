// Explicit local-only review of normalized AWDP metadata. No agent/tool registry is loaded.
import http from 'node:http';
import {open,lstat} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {summarizeDefenseReceipt,MAX_RECEIPT_BYTES} from '../desktop/renderer/src/defense-receipt.js';

const stages=['baseline','candidate','archive','rollback'];
const names=['修复前基线检查','修复后候选检查','补丁包重新打开与重建','回滚演练'];
const states={ok:'记录一致',failed:'未通过或不一致',missing:'没有记录'};
const statuses={recorded:'记录齐备，仍待人工核对',expired:'记录授权已过期',incomplete:'记录不完整',review:'需要人工复核'};
const tool='read_defense_gates', choice='/v1/chat/completions';
const schema={type:'function',function:{name:tool,description:'Return the five recorded defense status fields. No side effects.',
    parameters:{type:'object',properties:{},additionalProperties:false}}};
function facts(summary) {
    if (typeof summary?.status!=='string' || !Object.hasOwn(statuses,summary.status) || !Array.isArray(summary?.gates) || summary.gates.length!==4 ||
        !summary.gates.every(g=>typeof g?.state==='string' && Object.hasOwn(states,g.state))) throw Error('无效的防守复核摘要。');
    return Object.freeze(Object.fromEntries([['status',summary.status],...stages.map((k,i)=>[k,summary.gates[i].state])]));
}
function connection(base) {
    // Only canonical numeric loopback. Never consult DNS, proxy configuration, or saved credentials.
    if(typeof base!=='string' || !/^http:\/\/(?:127\.0\.0\.1|\[::1\])(?::[1-9][0-9]{0,4})?\/v1\/?$/.test(base))
        throw Error('地址仅接受 http://127.0.0.1:端口/v1 或 http://[::1]:端口/v1。');
    const u=new URL(base); return {hostname:u.hostname.replace(/^\[|\]$/g,''),port:u.port||80};
}
class TransportError extends Error {}
function request(conn,route,body,timeoutMs) {
    const bytes=body===null?null:Buffer.from(JSON.stringify(body));
    return new Promise((resolve,reject)=>{
        const ac=new AbortController();
        const timer=setTimeout(()=>ac.abort(),timeoutMs);
        let done=false;
        const end=(e,v)=>{ if(done)return;done=true;clearTimeout(timer);if(e)reject(e);else resolve(v); };
        const req=http.request({...conn,path:route,agent:false,method:bytes?'POST':'GET',signal:ac.signal,
            headers:bytes?{'Content-Type':'application/json','Content-Length':bytes.length}:{}},res=>{
            if(res.statusCode!==200){end(new TransportError('http-'+Number(res.statusCode)));res.destroy(); return;}
            const chunks=[];let n=0;
            res.on('data',c=>{n+=c.length;if(n>512*1024){end(new TransportError('oversize-response'));res.destroy();}else chunks.push(c);});
            res.on('end',()=>{try{end(null,JSON.parse(Buffer.concat(chunks).toString('utf8')));}catch{end(new TransportError('invalid-response'));}});
            res.on('error',()=>end(new TransportError('response-error')));
            res.on('aborted',()=>end(new TransportError('response-aborted')));
        });
        req.on('error',()=>end(new TransportError(ac.signal.aborted?'timeout':'unreachable')));
        req.end(bytes);
    });
}
const idOk=s=>typeof s==='string' && /^[A-Za-z0-9_][A-Za-z0-9_.:/@+-]{0,159}$/.test(s) && !s.includes('..');
function loaded(body,model,provider){
    const rows=Array.isArray(body?.models)?body.models:[];
    if(provider==='ollama')return rows.some(x=>x?.name===model || x?.model===model);
    return rows.some(x=>(x?.type==null || x.type==='llm') && Array.isArray(x?.loaded_instances) &&
        x.loaded_instances.some(i=>i?.id===model));
}
function callId(first){
    const ch=first?.choices?.[0]; const cs=ch?.message?.tool_calls;
    if (['length','content_filter'].includes(ch?.finish_reason)||!Array.isArray(cs)||cs.length!==1)return null;
    const c=cs[0];
    if(c?.type!=='function'||c.function?.name!==tool||!/^[-\w]{1,128}$/.test(typeof c.id==='string'?c.id:'')||
        typeof c.function.arguments!=='string'||c.function.arguments.length>128)return null;
    try{const a=JSON.parse(c.function.arguments);
        return a && !Array.isArray(a) && typeof a==='object' && Object.keys(a).length===0 ? c.id : null;
    }catch{return null;}
}
export async function reviewDefenseModel({summary,base,model,provider,timeoutMs=30000}) {
    const gates=facts(summary), conn=connection(base);
    if(!idOk(model)||!['lmstudio','ollama'].includes(provider))throw Error('需要明确指定提供方与已加载的模型实例 ID。');
    if(!Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>120000)throw Error('无效的请求时限。');
    const fallback=reason=>({mode:'local-only',reason,gates});
    try{
        const rows=await request(conn,provider==='lmstudio'?'/api/v1/models':'/api/ps',null,timeoutMs);
        if(!loaded(rows,model,provider))return fallback('not-loaded');
        const messages=[{role:'system',content:'Use the sole zero-argument tool once. After its result, return exactly its JSON object. Do not add any text, authorization or conclusions.'},
            {role:'user',content:'Read the saved defense review gates.'}];
        const common={model,stream:false,max_tokens:192};
        const first=await request(conn,choice,{...common,messages,tools:[schema],tool_choice:'auto'},timeoutMs);
        const id=callId(first); if(!id)return fallback('no-valid-tool-call');
        // Rebuild canonical messages. Never forward arbitrary model content or caller arguments.
        const record=JSON.stringify(gates);
        const second=await request(conn,choice,{...common,messages:[...messages,
            {role:'assistant',content:null,tool_calls:[{id,type:'function',function:{name:tool,arguments:'{}'}}]},
            {role:'tool',tool_call_id:id,content:record}]},timeoutMs);
        const ch=second?.choices?.[0], answer=ch?.message?.content;
        if((ch?.finish_reason!=null&&ch.finish_reason!=='stop')||ch?.message?.tool_calls?.length||typeof answer!=='string'||answer.length>1024)return fallback('invalid-readback');
        try{const v=JSON.parse(answer);
            if(!v||Array.isArray(v)||typeof v!=='object'||Object.keys(v).length!==5||
                !Object.entries(gates).every(([k,x])=>v[k]===x))return fallback('invalid-readback');
        }catch{return fallback('invalid-readback');}
        return {mode:'tool-confirmed',reason:'matched-gates',gates};
    }catch(e){if(e instanceof TransportError)return fallback(e.message); throw e;}
}
async function receipt(file){
    if(typeof file!=='string'||!file||/^[\\/]{2}/.test(file)||file.includes('\0'))throw Error('只接受本机普通状态文件。');
    const p=path.resolve(file);
    for(let q=p;;q=path.dirname(q)){const st=await lstat(q);if(st.isSymbolicLink())throw Error('不跟随链接。');if(q===p&&(!st.isFile()||st.size>MAX_RECEIPT_BYTES))throw Error('无效或过大的状态文件。');if(path.dirname(q)===q)break;}
    // Bound reads even if the file grows after lstat.
    const f=await open(p,'r');
    try{
        const chunks=[];let total=0;
        for await(const c of f.createReadStream({autoClose:false})){total+=c.length;if(total>MAX_RECEIPT_BYTES)throw Error('状态文件超限。');chunks.push(c);}
        return summarizeDefenseReceipt(JSON.parse(Buffer.concat(chunks).toString('utf8').replace(/^\uFEFF/,'')));
    }finally{await f.close();}
}
const help='node scripts/defense-model-review.mjs --receipt state.json --provider lmstudio|ollama --base http://127.0.0.1:1234/v1 --model 已加载实例ID';
export async function main(argv){
    if(argv.length===1&&argv[0]==='--help'){console.log(help);return;}
    const opts={};
    for(let i=0;i<argv.length;i+=2){const k=argv[i]?.slice(2);
        if(!['--receipt','--provider','--base','--model'].includes(argv[i])||!argv[i+1]||Object.hasOwn(opts,k))throw Error(help);
        opts[k]=argv[i+1];
    }
    if(Object.keys(opts).length!==4)throw Error(help);
    const summary=await receipt(opts.receipt);
    const {mode,reason,gates}=await reviewDefenseModel({...opts,summary});
    console.log((mode==='tool-confirmed'?'模型已调用只读工具，并正确复述记录':'仅本地规则；未确认模型读回结果')+' ['+reason+']');
    console.log('结论：'+statuses[gates.status]);
    for(let i=0;i<4;i++)console.log(names[i]+'：'+states[gates[stages[i]]]);
    const next=stages.findIndex(s=>gates[s]!=='ok');
    console.log('下一步：'+(gates.status==='expired'?'请负责人先复核授权有效期。':next>=0?'核对「'+names[next]+'」的原始检查记录。':'请人工核对来源、版本和真实服务状态。'));
    console.log('上述内容只描述所选文件；不会授予权限，不代表上线验收通过。');
}
if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url)
    main(process.argv.slice(2)).catch(()=>{console.error('未完成复核：请检查参数、文件格式、大小与路径。用 --help 查看用法。');process.exitCode=1;});
