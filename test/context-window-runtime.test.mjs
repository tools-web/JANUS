import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveProfile } from '../src/config.js';
import { contextWindowStatus as view, refreshContextWindow as refresh, learnRuntimeLimit as learn } from '../src/context-window-status.js';

const profile = extra => resolveProfile({providers:{fixture:{type:'openai', model:'test', baseURL:'http://127.0.0.1:1234/v1', maxTokens:32000, ...extra}}}, 'fixture');
const read = (r, info) => refresh(r,{force:true,read:()=>info});
const limits = r => [view(r).configured, view(r).loaded, view(r).effective, r.contextWindow, r.maxTokens];

test('saved ceiling wins over capability metadata; short then long restores output allowance', async () => {
    const r=profile({contextWindow:98304,capabilities:{contextWindow:65536}});
    assert.equal(view(r).probed,false);
    await read(r,{loaded:8192});
    assert.deepEqual(limits(r),[98304,8192,8192,8192,2048]);
    await read(r,{loaded:131072});
    assert.deepEqual(limits(r),[98304,131072,98304,98304,32000]);
    const c=profile({capabilities:{contextWindow:32768},maxTokens:512});
    await read(c,{loaded:98304});
    assert.deepEqual(limits(c),[32768,98304,32768,32768,512]);
});

test('automatic estimate can grow; model maximum still bounds the budget', async () => {
    const r={contextWindow:8192,maxTokens:512};
    await read(r,{loaded:131072,max:98304});
    assert.deepEqual(limits(r),[null,131072,98304,98304,512]);
    assert.match(view(r).reason,/最大窗口/);
});

test('ambiguous and idle reads retry next turn, confirmed reads coalesce and cache', async () => {
    const r=profile({contextWindow:98304});
    let calls=0;
    const run=()=>refresh(r,{read:()=>[{loaded:null},{ambiguous:true,candidateLimit:8192},{loaded:98304}][calls++]});
    await run();await run();
    assert.deepEqual(limits(r),[98304,null,8192,8192,2048]);
    await Promise.all([run(),run()]);await run();
    assert.equal(calls,3);
    assert.deepEqual(limits(r),[98304,98304,98304,98304,32000]);
});

test('metadata loss removes measured labels and inferred vision, not a smaller safe budget', async () => {
    const r=profile({contextWindow:98304}), initial=r.vision;
    await read(r,{loaded:8192,vision:!initial});
    assert.equal(r.vision,!initial);
    await refresh(r,{force:true,read:()=>{throw Error('offline')}});
    assert.deepEqual(limits(r),[98304,null,8192,8192,2048]);
    assert.equal(r.vision,initial);
    await read(r,{loaded:null,max:131072});
    assert.deepEqual(limits(r),[98304,null,8192,8192,2048]);
    await read(r,{loaded:98304});
    assert.equal(r.maxTokens,32000);
    const v=profile({vision:false});
    await read(v,{vision:true,loaded:8192});
    assert.equal(v.vision,false);
});

test('server-reported ceiling survives unchanged and failed probes until a different loaded size is observed', async () => {
    const r=profile({contextWindow:98304});
    await read(r,{loaded:32768});learn(r,8192);
    for(const info of [null,{loaded:32768}]){
        await read(r,info);
        assert.equal(view(r).effective,8192);
        assert.equal(r.maxTokens,2048);
    }
    await read(r,{loaded:98304});
    assert.equal(view(r).effective,98304);
    assert.equal(r.maxTokens,32000);
});

test('one shared read still serves a child if the parent switches provider', async () => {
    const r=profile({contextWindow:98304});
    let calls=0,active=true;
    const reader=()=>{calls++;return {loaded:8192}};
    const parent=refresh(r,{read:reader,current:()=>active});
    const child=refresh(r,{read:reader});
    active=false;
    await Promise.all([parent,child]);
    assert.equal(calls,1);assert.equal(r.contextWindow,8192);
});

test('late responses cannot cross endpoint, model, credential, or provider switches', async () => {
    for(const key of ['baseURL','model','apiKey','authToken','headers']){
        const r=profile({contextWindow:98304});
        let finish;
        const pending=new Promise(resolve=>{finish=resolve});
        const first=refresh(r,{read:()=>pending});
        await Promise.resolve();
        r[key]=key==='headers'?{Authorization:'private'}:'changed';
        assert.equal(view(r).probed,false);
        await read(r,{loaded:98304});
        finish({loaded:8192});await first;
        assert.equal(view(r).loaded,98304);
        assert.equal(r.maxTokens,32000);
    }
    const r=profile({contextWindow:98304});
    await refresh(r,{read:()=>({loaded:8192}),current:()=>false});
    assert.equal(view(r).probed,false);
    assert.equal(r.contextWindow,98304);
});

test('status is a scalar allowlist, never raw metadata or credentials', async () => {
    const r=profile({apiKey:'private-key',headers:{Authorization:'private-header'}});
    await read(r,{loaded:8192,api:'private-api',reason:'private-reason'});
    const v=view(r);
    assert.deepEqual(Object.keys(v).sort(),['ambiguous','candidateLimit','configured','effective','loaded','modelMax','probed','reason']);
    assert.doesNotMatch(JSON.stringify(v),/private|127\.0\.0\.1/);
});


test('offline explicit ceilings still fit output; a derived smaller output request is never raised', async () => {
    const r=profile({contextWindow:8192});
    const derived={...r,maxTokens:1};
    await read(r,null);
    assert.deepEqual(limits(r),[8192,null,8192,8192,2048]);
    await read(derived,{loaded:98304});
    assert.equal(derived.maxTokens,1);
});
