// User-initiated diagnostic only. No agent, provider configuration, real tools, or files.
import http from 'node:http';
import https from 'node:https';
import {randomBytes} from 'node:crypto';
import {pathToFileURL} from 'node:url';

const MAX_BYTES = 64 * 1024;
const NAME = 'probe_receipt';
const tool = {type:'function', function:{name:NAME,description:'读取这次合成测试的回执编号，无输入参数。',parameters:{type:'object',properties:{},required:[],additionalProperties:false}}};
const initial = [{role:'user',content:'本次试验的回执编号是什么？请只回复准确的编号，不知道就不要猜。'}];
const failure = kind => Object.assign(new Error(kind),{kind});
const plain = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const record = (outcome,httpStatus,ms) => ({outcome,httpStatus,ms});

export function endpointOf(raw) {
    // Match the original spelling: no DNS/alternate IP notations, credentials, proxy,
    // backslashes, dot segments, query or arbitrary path/port discovery.
    if (typeof raw !== 'string' || !/^http:\/\/(?:127\.0\.0\.1|\[::1\]):[1-9]\d{0,4}\/v1\/chat\/completions$/.test(raw))
        throw new Error('只接受显式 HTTP 环回地址和端口，路径必须是 /v1/chat/completions。');
    let endpoint;
    try { endpoint = new URL(raw); } catch { throw new Error('无效的端口或环回地址。'); }
    return endpoint;
}

const cloudEndpoints = Object.freeze({
    openai: {url:'https://api.openai.com/v1/chat/completions',env:'OPENAI_API_KEY'},
    openrouter: {url:'https://openrouter.ai/api/v1/chat/completions',env:'OPENROUTER_API_KEY'}
});
function post(endpoint, body, timeout, {authorization}) {
    const payload = Buffer.from(JSON.stringify(body));
    return new Promise((resolve,reject) => {
        // A dedicated, non-proxy Agent, independent of HTTP_PROXY/NODE_USE_ENV_PROXY.
        const client=endpoint.protocol==='https:'?https:http;
        const agent = new client.Agent({keepAlive:false,proxyEnv:{},rejectUnauthorized:true});
        let deadline;
        const finish = (fn,value) => { clearTimeout(deadline); agent.destroy(); fn(value); };
        const req = client.request(endpoint, {method:'POST',agent,maxHeaderSize:16_384,rejectUnauthorized:true,
            headers:{...(authorization?{authorization}:{}),'content-type':'application/json','accept':'application/json','accept-encoding':'identity','content-length':payload.length}}, res => {
            const status=res.statusCode;
            if(status!==200){finish(resolve,{status});res.destroy();return;}
            let n=0;const chunks=[];
            res.on('error',()=>finish(reject,failure('transport_error')));
            res.on('data', data=> {
                n+=data.length;
                if(n>MAX_BYTES){finish(reject,failure('too_large'));res.destroy();return;}
                chunks.push(data);
            });
            res.on('end',()=> {
                let data;try{data=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{finish(reject,failure('invalid_json'));return;}
                finish(resolve,{status,data});
            });
        });
        deadline=setTimeout(()=>{finish(reject,failure('timeout'));req.destroy();}, timeout);
        req.on('error',()=>finish(reject,failure('transport_error')));
        req.end(payload);
    });
}
function envelope(data) {
    if(!Array.isArray(data?.choices)||data.choices.length!==1) return null;
    const ch=data.choices[0];
    return ch?.message?.role==='assistant' && plain(ch.message)?ch:null;
}
function inspectCall(data) {
    const ch=envelope(data);
    if(!ch)return {outcome:'bad_envelope'};
    const calls=ch.message.tool_calls;
    if(ch.finish_reason==='length'||ch.finish_reason==='content_filter')return {outcome:'interrupted'};
    if(calls==null || Array.isArray(calls)&&!calls.length)
        return {outcome:ch.finish_reason==='stop' && typeof ch.message.content==='string' && ch.message.content.trim()?'text_only':'bad_envelope'};
    if(!Array.isArray(calls)||calls.length!==1||!['stop','tool_calls'].includes(ch.finish_reason))return {outcome:'invalid_call'};
    const c=calls[0];
    if(c?.type!=='function'||c.function?.name!==NAME||typeof c.id!=='string'||!/^[\w.:-]{1,128}$/.test(c.id)
      ||typeof c.function.arguments!=='string'||c.function.arguments.length>256)return {outcome:'invalid_call'};
    let args;try{args=JSON.parse(c.function.arguments);}catch{return {outcome:'invalid_call'};}
    if(!plain(args)||Object.keys(args).length!==0)return {outcome:'invalid_call'};
    return {outcome:'valid_call',id:c.id};
}

export async function runProbe({url,model,timeoutMs=20000,cloud,allowPaidProbe=false},{env=process.env,transport=post}={}) {
    let endpoint,authorization;
    if(cloud!==undefined){
        if(typeof cloud!=='string'||!Object.hasOwn(cloudEndpoints,cloud)||url!==undefined)
            throw new Error('云端只可选 openai 或 openrouter，不能同时指定 URL。');
        if(allowPaidProbe!==true)throw new Error('云端可能产生费用，必须显式提供 --allow-paid-probe。');
        endpoint=new URL(cloudEndpoints[cloud].url);
    }else{
        if(allowPaidProbe!==false)throw new Error('--allow-paid-probe 仅能用于已选择的云服务。');
        endpoint=endpointOf(url);
    }
    if(typeof model!=='string'||!model.trim()||model!==model.trim()||model.length>256||/[\u0000-\u001f\u007f]/u.test(model))throw new Error('请提供已加载的确切模型 ID。');
    if(!Number.isInteger(timeoutMs)||timeoutMs<100||timeoutMs>60000)throw new Error('每轮超时须在 100–60000 毫秒之间。');
    if(cloud){
        const key=env[cloudEndpoints[cloud].env];
        if(typeof key!=='string'||!/^[!-~]{1,4096}$/.test(key))throw new Error('所选服务的环境变量未设置或格式无效：'+cloudEndpoints[cloud].env);
        authorization='Bearer '+key;
    }
    const limit=cloud==='openai'?{max_completion_tokens:128}:{max_tokens:96};
    let requests=0;
    async function exchange(rest, inspect){
        requests++;const start=performance.now(),elapsed=()=>Math.round(performance.now()-start);
        try {
            const {status,data}=await transport(endpoint,{model,stream:false,...limit,tools:[tool],...rest},timeoutMs,{authorization});
            if(status!==200) return {info:record(status>=300&&status<400?'redirect_refused':'http_error',status,elapsed())};
            const checked=inspect(data);return {info:record(checked.outcome,status,elapsed()),id:checked.id};
        } catch(e){return {info:record(['invalid_json','too_large','timeout'].includes(e?.kind)?e.kind:'transport_error',null,elapsed())};}
    }
    const auto=await exchange({messages:initial,tool_choice:'auto'},inspectCall);
    let attempt=auto,named=null,readback=null;
    if(!attempt.id && (['text_only','invalid_call','bad_envelope','interrupted'].includes(auto.info.outcome)||
        auto.info.outcome==='http_error'&&[400,422].includes(auto.info.httpStatus))){
        attempt=await exchange({messages:initial,tool_choice:{type:'function',function:{name:NAME}}},inspectCall);
        named=attempt.info;
    }
    if(attempt.id){
        // The value is generated only AFTER a valid call, and is never logged.
        const receipt=randomBytes(12).toString('hex');
        const msgs=[...initial,{role:'assistant',content:null,tool_calls:[{id:attempt.id,type:'function',function:{name:NAME,arguments:'{}'}}]},
            {role:'tool',tool_call_id:attempt.id,content:JSON.stringify({receipt})}];
        readback=(await exchange({messages:msgs},data=>{
            const ch=envelope(data);
            if(!ch)return {outcome:'bad_envelope'};
            if(ch.finish_reason==='length'||ch.finish_reason==='content_filter')return {outcome:'interrupted'};
            const clean=ch.finish_reason==='stop' && (ch.message.tool_calls==null||Array.isArray(ch.message.tool_calls)&&ch.message.tool_calls.length===0) && ch.message.function_call==null;
            return {outcome:clean && typeof ch.message.content==='string'&&ch.message.content.trim()===receipt?'receipt_matched':'receipt_unconfirmed'};
        })).info;
    }
    return {schema:'janus.tool-receipt/v1',provider:cloud??'loopback',auto:auto.info,named,readback,requests};
}
const label={text_only:'仅普通文本，本次没有选择工具',valid_call:'返回有效的固定工具调用',receipt_matched:'仅凭工具结果准确回显随机回执',receipt_unconfirmed:'没有准确回显；不能确认读到了结果',http_error:'端点拒绝请求',redirect_refused:'已拒绝重定向',timeout:'超时',invalid_json:'无效 JSON 响应',transport_error:'无法连接或连接中断',invalid_call:'调用名、参数或 ID 不符合固定协议',bad_envelope:'响应结构不符合 Chat Completions',too_large:'响应超出限额',interrupted:'回答被截断或过滤'};
export function explain(report) {
    const rows=[['自动选择',report.auto],['指定工具',report.named],['工具回执读回',report.readback]].map(([name,x])=>name+'：'+(x?label[x.outcome]+(x.httpStatus?' · HTTP '+x.httpStatus:'')+' · '+x.ms+' ms':'未尝试'));
    if(report.auto.outcome==='text_only' && report.named?.outcome==='valid_call')rows.push('指定时可调用，自动时此次未选：先检查模型的工具模板和任务描述；不要因此全局强制调用。');
    if(report.readback?.outcome==='receipt_unconfirmed')rows.push('检查网关是否保留 tool_call_id 和 role=tool；也可能只是模型没有按要求仅输出编号。');
    if(report.auto.httpStatus===404)rows.push('核对完整 API 路径和已加载的模型 ID；仅凭 404 不能断定缺少工具能力。');
    if([report.auto,report.named].some(x=>x&&[400,422].includes(x.httpStatus)))rows.push('核对此端点是否接受 tools、tool_choice、max_tokens 与模型 ID，不要把服务拒绝当作模型选择。');
    if(report.auto.outcome==='transport_error')rows.push(report.provider==='loopback'?'检查已启动的本地服务、端口和监听地址；本工具不会启动模型。':'检查到所选云服务的直连 HTTPS 和证书；体检不使用代理或自定义中转地址。');
    rows.push('本次共 '+report.requests+' 次 HTTP 请求。仅测试合成函数往返，不是任务性能排名，也不代表其他真实工具可用。');
    return rows.join('\n');
}
const help='用法：node scripts/model-probe/receipt-check.mjs --url http://127.0.0.1:1234/v1/chat/completions --model 已加载模型ID [--timeout-ms 20000] [--json]\n云端（可能计费）：node scripts/model-probe/receipt-check.mjs --cloud openai|openrouter --allow-paid-probe --model 模型ID [--json]';
if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url){
    try{
        const args=process.argv.slice(2);
        if(!args.length||args.includes('--help'))console.log(help);
        else {
            const o={};let json=false;
            for(let i=0;i<args.length;i++){
                const k=args[i];if(k==='--json'){json=true;continue;}
                if(k==='--allow-paid-probe'){o.allowPaidProbe=true;continue;}
                if(!['--url','--model','--timeout-ms','--cloud'].includes(k)||i+1>=args.length)throw new Error(help);
                const key=k==='--timeout-ms'?'timeoutMs':k.slice(2);
                if(Object.hasOwn(o,key))throw new Error(help);
                o[key]=key==='timeoutMs'?Number(args[++i]):args[++i];
            }
            const r=await runProbe(o); console.log(json?JSON.stringify(r,null,2):explain(r));
            process.exitCode=r.readback?.outcome==='receipt_matched'?0:2;
        }
    }catch(e){console.error(e.message);process.exitCode=1;}
}
