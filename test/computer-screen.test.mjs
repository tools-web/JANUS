import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeComputerTool } from '../desktop/main/computer.js';
import { matchCaption, supportsScreen } from '../desktop/main/computer-screen.js';

const click = { action:'click_element', hwnd:72, selector:{ name:'预览', role:'Button' } };
const type = { ...click, action:'type_element', selector:{ name:'预览', role:'Edit' }, text:'示例' };
const wait = { ...click, action:'wait_for' };
const line = (x=100, y=50) => ({ text:'预 览', words:[
    {text:'预', x, y, width:30, height:32}, {text:'览', x:x+32, y, width:30, height:32}] });
const result = (...lines) => ({width:800,height:400,lines,truncated:false});

function harness() {
    const win = {hwnd:72,pid:81,fg:true,title:'Test'};
    const display = {id:8,scaleFactor:2,bounds:{x:-500,y:0},size:{width:500,height:300}};
    const client = {x:-800,y:100,w:400,h:200};
    const edit = {type:'Edit', id:'field',runtimeId:'rid:1',x:-796,y:113,w:200,h:40,
        clickX:-696, clickY:133,enabled:true,focused:true,password:false};
    const env = { win, client, display, edit, events:[], probes:[], captures:0, scans:0, enabled:true,
        layout:()=>result(line()), tree:()=>({ok:true,window:win,elements:[]}), pixels:()=>'safe' };
    const image = (width,height,pixels) => ({
        getSize:()=>({width,height}),crop:r=>image(r.width,r.height,pixels),resize:r=>image(r.width,r.height,pixels),
        toPNG:()=>Buffer.from([width,height,pixels].join(' ')),
    });
    env.tool = makeComputerTool({
        platform:'win32',nut:null,screen:{getPrimaryDisplay:()=>display,getAllDisplays:()=>[display]},
        desktopCapturer:{getSources:async()=>[{display_id:'8',thumbnail:image(1000,600,env.pixels(++env.captures))}]},
        recognizeLayout:async (bytes, signal)=>{
            assert.equal(bytes.toString(),'800 400 safe');
            return env.layout(++env.scans, signal);
        },
        screenEnabled:()=>env.enabled,
        runUia:async p=>{
            env.probes.push(p.action);
            if (p.action==='list_windows') return {ok:true,windows:[win]};
            if (p.action==='ui_tree') return env.tree(p);
            if (p.action==='resolve_element') {
                assert.equal(p.subAction,'edit');assert.equal(p.focus,undefined);
                return {ok:true,window:win,element:{ ...edit, focused:env.focus !== false }};
            }
            assert.equal(p.action,'screen_target');
            assert.equal(p.pid,81);assert.equal(p.hwnd,72);
            if (p.x != null && env.hit) return env.hit(p);
            return {ok:true,window:win,client:{...client},point:{x:p.x,y:p.y},
                element:p.subAction==='edit'?edit:undefined};
        },
        windowsInput:async e=>{env.events.push(e);return {ok:true}},
    });
    return env;
}

test('caption lookup preserves whole words and case, accepts Chinese word boundaries, refuses ambiguous and partial data',()=>{
    assert.deepEqual(matchCaption(result(line()),'预览'),{x:100,y:50,width:62,height:32});
    assert.equal(matchCaption(result(line()),'览'),undefined);
    assert.throws(()=>matchCaption(result(line(),line(300)),'预览'),/多处/);
    const phrase={text:'Save As',words:[{text:'Save',x:8,y:8,width:36,height:20},{text:'As',x:51,y:8,width:16,height:20}]};
    assert.equal(matchCaption(result(phrase),'Save'),undefined);
    assert.equal(matchCaption(result(phrase),'save as'),undefined);
    assert.ok(matchCaption(result(phrase),'Save As'));
    for (const layout of [result(line(-1)), result(line(760)),result(line(NaN)),{...result(),truncated:true}])
        assert.throws(()=>matchCaption(layout,'预览'),/不完整/);
});

test('a text-only model can wait and click once on a scaled negative-origin display with no screen content returned',async()=>{
    const e=harness();
    e.layout=()=>result(line(),{text:'unrelated',words:[{text:'unrelated',x:3,y:10,width:35,height:26}]});
    const r=await e.tool.run({action:'sequence',steps:[wait,click]},{vision:false});
    assert.match(r.content,/屏幕识别/);
    assert.doesNotMatch(JSON.stringify(r),/unrelated|预览|base64/);
    assert.equal(e.scans,4);
    assert.deepEqual(e.events,[{action:'left_click',x:-735,y:133,keys:[],hwnd:72,pid:81}]);
    assert.equal(e.captures,6);
});

test('an empty filtered tree checks the requested caption once, reports progress and never creates a clickable ref',async()=>{
    const e=harness(), messages=[];
    const res=await e.tool.run({action:'ui_tree',hwnd:72,query:'预览'},{ui:{toolProgress:s=>messages.push(s)}});
    assert.match(res.content,/selector.name/);
    assert.doesNotMatch(res.content,/预览|\[1\]/);
    assert.equal(messages.length,1);
    assert.equal(e.scans,2);
    assert.equal(e.events.length,0);
    await assert.rejects(e.tool.run({action:'click_element',ref:1}),/编号/);
    await e.tool.run({action:'ui_tree',hwnd:72});
    assert.equal(e.scans,2);
});

test('a missing UIA provider is distinct from access denial or a blocked control',async()=>{
    const e=harness();
    e.tree=()=>({ok:false,unavailable:true});
    await e.tool.run(wait);
    assert.equal(e.scans,2);
    assert.equal(e.events.length,0);
    for(const response of [{ok:false,error:'denied'},{ok:true,truncated:true},{ok:true,elements:[{type:'Button',name:'预览',password:true}]},
        {ok:true,elements:Array(2).fill({type:'Button',name:'预览'})}]) {
        const f=harness();
        f.tree=()=>({window:f.win,elements:[],...response});
        await assert.rejects(f.tool.run(click),/denied|不完整|密码|多个/);
        assert.equal(f.captures,0);
    }
});

test('a disabled control disappearing does not authorize visual fallback, and a changed native identity cannot trigger it',async()=>{
    const e=harness();
    let first=true;
    e.tree=()=>({ok:true,window:e.win,elements:first?(first=false,[{type:'Button',name:'预览',enabled:false}]):[]});
    await assert.rejects(e.tool.run({...click,timeout_ms:430}),/超时/);
    assert.equal(e.captures,0);
    e.tree=()=>({ok:true,window:e.win,elements:[{type:'Button',name:'预览',enabled:true}]});
    await assert.rejects(e.tool.run(click),/身份/);
    assert.equal(e.events.length+e.captures,0);
});

test('effective settings and explicit restrictions never allow screen matching for IDs, refs or modified clicks',async()=>{
    for(const extra of [{selector:{name:'预览',id:'field'}},{modifiers:['ctrl']},{ref:3},{screen_fallback:false},{click_type:'double'}])
        assert.equal(supportsScreen({...click,...extra}),false);
    const e=harness();
    e.enabled=false;
    await assert.rejects(e.tool.run({...click,timeout_ms:40}),/超时/);
    e.enabled=true;
    await assert.rejects(e.tool.run({action:'sequence',screen_fallback:false,steps:[{...click,screen_fallback:true,timeout_ms:40}]}),/超时/);
    assert.equal(e.captures,0);
    await assert.rejects(e.tool.run({...click,screen_fallback:'yes'}),/布尔值/);
});

test('screen matching stops if the label, geometry, foreground, display or hit changes', async()=>{
    for(const patch of [
        e=>{e.layout=n=>result(line(n===1?100:140))},
        e=>{e.pixels=n=>n===3?'changed':'safe'},
        e=>{e.layout=()=>{e.enabled=false;return result(line())}},
        e=>{e.layout=()=>{e.win.fg=false;return result(line())}},
        e=>{e.layout=()=>{e.client.x+=20;return result(line())}},
        e=>{e.layout=()=>{e.display.scaleFactor=1;return result(line())}},
        e=>{e.hit=()=>({ok:false,error:'遮挡'})},
        e=>{e.hit=()=>({ok:true,window:e.win,client:e.client,point:{x:1,y:2}})},
        e=>{e.client.w=1200},
        e=>{e.layout=()=>result(line(),line(250))},
    ]) {
        const e=harness();patch(e);
        await assert.rejects(e.tool.run(click),/已停止|改变|遮挡|同一块|多处/);
        assert.equal(e.events.length,0);
    }
});

test('OCR can locate a placeholder only inside an independently verified writable edit with matching focus',async()=>{
    const good=harness();
    await good.tool.run({...type,clear:true,submit:true});
    assert.deepEqual(good.events.map(e=>e.action),['left_click','type']);
    assert.deepEqual(good.events[1],{action:'type',hwnd:72,pid:81,text:'示例',clear:true,submit:true});
    assert.equal(good.probes.filter(p=>p==='resolve_element').length,2);
    const miss=harness();
    miss.focus=false;
    await assert.rejects(miss.tool.run(type),/焦点/);
    assert.deepEqual(miss.events.map(e=>e.action),['left_click']);
    for(const bad of [{x:0},{runtimeId:''},{enabled:false},{password:true},{type:'Custom'}]){
        const e=harness(); Object.assign(e.edit,bad);
        await assert.rejects(e.tool.run(type),/普通输入框/);
        assert.equal(e.events.length,0);
    }
});

test('deadline and cancellation contain late OCR results without replaying an earlier sequence step', async()=>{
    const e=harness();
    let finish;
    e.layout=n=>n<=2?result(line()):new Promise(resolve=>{finish=resolve});
    await assert.rejects(e.tool.run({action:'sequence',steps:[{...click,delay_ms:0},{...click,timeout_ms:100}]}),/已完成 1 步.*超时/);
    finish(result(line()));
    const abort=new AbortController();
    const pending=e.tool.run(click,{signal:abort.signal});
    const t=setTimeout(()=>abort.abort(),40);
    try { await assert.rejects(pending,/Interrupted/); } finally {clearTimeout(t)}
    finish(result(line()));
    await new Promise(r=>setTimeout(r,20));
    assert.equal(e.events.length,1);
});
