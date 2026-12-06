// Exercise the actual renderer search functions with deterministic task scheduling.
// JANUS_TEST_RENDERER may name a baseline/candidate renderer for the same test.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
const base=process.env.JANUS_TEST_RENDERER||fileURLToPath(new URL('../desktop/renderer/',import.meta.url));
const src=readFileSync(path.join(base,'src/text-chat.js'),'utf8');
const begin=src.indexOf('const findOpen='),end=src.indexOf('let codeEpoch=',begin);
assert.ok(begin>=0&&end>begin);
function fixture(text){
    const nodes=new Map(),timers=new Map(),turns=[];let serial=0,time=0;
    function el(id){
        if(!nodes.has(id)){const listeners=new Map();nodes.set(id,{id,hidden:id==='reply-find-panel',disabled:false,focused:false,textContent:'',value:'',setAttribute(){},focus(){this.focused=true;},
            addEventListener(k,cb){const arr=listeners.get(k)||[];arr.push(cb);listeners.set(k,arr);},
            fire(k,e={}){for(const f of listeners.get(k)||[]) f({preventDefault(){},...e});}});}
        return nodes.get(id);
    }
    const node={data:text,length:text.length};
    const output={firstChild:node,scrollTop:0,clientHeight:100,getBoundingClientRect:()=>({top:0,bottom:100})};
    const stats={indexOf:0,ranges:0,maxWindow:0}, highlights=new Map();
    class Range{setStart(n,s){this.start=s;}setEnd(n,s){this.end=s;}getBoundingClientRect(){stats.ranges++;return {top:2,bottom:5};}}
    class Highlight{constructor(r){this.range=r;}}
    const c={stats,byId:el,Range,Highlight,CSS:{highlights},output,disposed:false,run:null,draft:()=>({findReady:true}),provider:{value:'fixture'},selected:'fixture',changedIdentity:()=>false,syncReplyScroll(){},
        setTimeout(fn,delay){const id=++serial;timers.set(id,{fn,when:time+delay});return id;},clearTimeout(id){timers.delete(id);}};
    vm.createContext(c);vm.runInContext("const nativeIndex=String.prototype.indexOf;String.prototype.indexOf=function(...a){stats.indexOf++;stats.maxWindow=Math.max(stats.maxWindow,this.length);return nativeIndex.apply(this,a);};\n"+src.slice(begin,end),c);
    const key='reply-find-'; const e=s=>el(key+s);
    function task(fn){const n=stats.indexOf;fn();turns.push(stats.indexOf-n);}
    function one(){if(!timers.size)return false;const [id,entry]=[...timers].sort((a,b)=>a[1].when-b[1].when||a[0]-b[0])[0];timers.delete(id);time=entry.when;task(entry.fn);return true;}
    function drain(){let steps=0;while(one()&&++steps<20000);assert.ok(steps<20000);}
    e('open').fire('click');
    return {c,stats,turns,e,one,drain,timers,output,
        input(x){e('input').value=x;task(()=>e('input').fire('input'));},
        press(step=1){task(()=>e('input').fire('keydown',{key:'Enter',shiftKey:step<0}));},
        hit:()=>highlights.get('reply-find-current')?.range,
        count:()=>e('status').textContent};
}
test('rapid large-reply queries only scan the settled literal, not all typed prefixes',()=>{
    const unit='re react rest respect response\n',copies=16384, f=fixture(unit.repeat(copies));
    for(const q of ['r','re','res','resp','response'])f.input(q);
    const before=f.stats.indexOf; f.drain();
    console.log(JSON.stringify({case:'rapid',chars:unit.length*copies,preSettleQueries:before,totalIndexOf:f.stats.indexOf,maxPerTurn:Math.max(...f.turns),result:f.count()}));
    assert.equal(f.count(),'1 / '+copies);assert.equal(f.hit().start,unit.indexOf('response'));
    assert.equal(before,0);assert.ok(f.stats.indexOf<=copies+64);
});
test('dense single-character query is interruptible and bounded even when there are no more keystrokes',()=>{
    const f=fixture('x'.repeat(1024*1024));f.input('x');const canInterleave=f.one()&&f.timers.size>0;
    f.drain();const max=Math.max(...f.turns);
    console.log(JSON.stringify({case:'dense',maxPerTurn:max,turns:f.turns.length,canInterleave,result:f.count()}));
    assert.equal(f.count(),'1 / 1048576');assert.equal(canInterleave,true);assert.ok(max<=8193);
});
test('sparse and cross-boundary non-overlapping literals use the same matches as an ordinary search',()=>{
    const q='aa🙂aa', data='.'.repeat(32766)+q+q+'-'.repeat(90000)+q;
    const f=fixture(data);f.input(q);f.press(-1);f.drain();
    assert.equal(f.count(),'3 / 3');assert.equal(f.hit().start,data.lastIndexOf(q));
    f.press(1);assert.equal(f.count(),'1 / 3');assert.equal(f.hit().start,32766);
    f.input('not-here');f.drain();assert.equal(f.count(),'0 / 0');assert.equal(f.hit(),undefined);
});
test('composition, cancelled jobs and a new source never publish stale results',()=>{
    const f=fixture('xy'.repeat(70000));
    f.e('input').fire('compositionstart');f.input('x');f.drain();const intermediate=f.stats.indexOf;
    f.input('xy');f.e('input').fire('compositionend');f.one();
    f.input('absent');f.drain();assert.equal(f.count(),'0 / 0');assert.equal(intermediate,0);
    f.input('x');f.one();f.e('close').fire('click');f.drain();
    assert.equal(f.e('panel').hidden,true);assert.equal(f.hit(),undefined);assert.equal(f.count(),'');
    f.e('open').fire('click');f.input('x');f.output.firstChild={data:'new output',length:10};f.drain();
    assert.equal(f.e('panel').hidden,true);assert.equal(f.hit(),undefined);
});
test('short-reply typing still searches immediately; literal case and non-overlap are unchanged',()=>{
    const f=fixture('aaaAAaaa');f.input('aa');assert.equal(f.count(),'1 / 2');assert.equal(f.timers.size,0);
    f.press(1);assert.equal(f.hit().start,5);f.press(1);assert.equal(f.hit().start,0);
    f.input('');assert.equal(f.hit(),undefined);assert.equal(f.count(),'0 / 0');
});
