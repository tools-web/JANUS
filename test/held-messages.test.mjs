import test from 'node:test';
import assert from 'node:assert/strict';
import { createHeldMessages } from '../desktop/renderer/src/held-messages.js';
import { inboxEntries, inboxResults } from '../desktop/renderer/src/inbox-model.js';

const row = (text, atts = []) => ({ text, atts });
function deferred() {
    let resolve;
    const promise = new Promise(r=>{resolve=r});
    return {resolve,promise};
}
function fixture(items, options={}) {
    const v = {sid:'A',queue:items}, calls=[], notices=[], flushing = new Set(), paused = new Set();
    let current = v;
    const held = createHeldMessages({
        current:()=>current, flushing, paused,
        confirm:options.confirm ?? (async()=>true), notify:msg=>notices.push(msg), changed(){},
        call:async(method,...args)=>{
            calls.push([method,...args]);
            assert.ok(method.startsWith('drafts.held.'));
            if(options.call) return options.call(method,...args);
            return {sid:'A',revision:'a',count:args.at(-1).length};
        },
    });
    return {v,held,calls,notices,flushing,paused,switchView(next){current=next}};
}

test('holding a mixed queue only moves plain text after confirmation and preserves attachment identity',async()=>{
    const file=row('see file',[{name:'sample'}]);
    const f=fixture([row('first'),file,row('last')]);
    await f.held.save(f.v);
    assert.deepEqual(f.calls,[['drafts.held.save','A','',['first','last']]]);
    assert.deepEqual(f.v.queue,[file]);
    assert.equal(f.v.queue[0],file);
    assert.equal(f.held.counts().get('A'),2);
    assert.equal(f.paused.has('A'),true);
    assert.equal(f.flushing.size,0);
    assert.equal(f.held.saving('A'),false);
    await f.held.save(f.v);
    assert.equal(f.calls.length,1);
    assert.match(f.notices.at(-1),/附件/);
});

test('a late write never consumes a newly queued duplicate or a different session',async()=>{
    const start=deferred(), finish=deferred();
    const f=fixture([row('same')],{call(){start.resolve();return finish.promise}});
    const pending=f.held.save(f.v);
    await start.promise;
    assert.equal(f.held.saving('A'),true);
    assert.equal(f.flushing.has('A'),true);
    await f.held.save(f.v);
    assert.equal(f.calls.length,1);
    const extra=row('same'), other={sid:'B',queue:[row('next')]};
    f.v.queue.push(extra);
    f.switchView(other);
    finish.resolve({sid:'A',revision:'new',count:1});
    await pending;
    assert.equal(f.v.queue.length,1);
    assert.equal(f.v.queue[0],extra);
    assert.equal(other.queue.length,1);
    assert.equal(f.held.summary('B'),undefined);
    assert.equal(f.flushing.size,0);
});

test('cancellation, reordering and switching views during confirmation keep messages in the original queue',async()=>{
    for(const action of ['cancel','order','session','contents','attachment']){
        const gate=deferred();
        const f=fixture([row('first'),row('second')],{confirm:()=>gate.promise});
        const op=f.held.save(f.v);
        if(action==='order')f.v.queue.reverse();
        if(action==='session')f.switchView({sid:'B',queue:[]});
        if(action==='contents')f.v.queue[0].text='updated';
        if(action==='attachment')f.v.queue[0].atts.push({name:'file'});
        gate.resolve(action!=='cancel');
        if(action==='cancel')await op;else await assert.rejects(op,/切换|变化/);
        assert.equal(f.v.queue.length,2);
        assert.deepEqual(f.calls,[]);
        assert.equal(f.flushing.size,0);
    }
});

test('a rejected write leaves every original message paused, visible and retryable',async()=>{
    const item=row('retain me');
    const f=fixture([item],{call(){throw new Error('device unavailable')}});
    await assert.rejects(f.held.save(f.v),/unavailable/);
    assert.equal(f.v.queue[0],item);
    assert.equal(f.paused.has('A'),true);
    assert.equal(f.flushing.size,0);
    assert.equal(f.held.summary('A'),undefined);
});

test('slow metadata does not roll back a successful save, read or removal',async()=>{
    const list=deferred(), contents=deferred();
    const f=fixture([row('item')],{call(method){
        if(method==='drafts.held.list')return list.promise;
        if(method==='drafts.held.read')return contents.promise;
        return {sid:'A',revision:'new',count:1};
    }});
    const old=f.held.refresh();
    await f.held.save(f.v);
    list.resolve([]);
    await old;
    assert.equal(f.held.summary('A').count,1);
    const read=f.held.read('A','new');
    f.held.forget('A');
    contents.resolve([row('retired')]);
    await assert.rejects(read,/变化/);
    assert.equal(f.held.summary('A'),undefined);
    await assert.rejects(f.held.discard('B','new',null),/切换/);
});

test('the inbox counts held text once and keeps higher-priority requests and checkpoints ahead of it',()=>{
    const sessions=[
        {id:'A',title:'Draft'},
        {id:'B',activity:{questions:1}},
        {id:'C',activity:{outcome:'paused'}},
        {id:'D',archivedAt:1},
        {id:'E',running:true},
    ];
    const held=new Map(sessions.map(s=>[s.id,2]));
    const all=inboxEntries(sessions,{held});
    assert.deepEqual(all.map(s=>s.type),['request','checkpoint','held','running']);
    assert.equal(inboxResults(all,{query:'暂存'}).counts.waiting,3);
    const withQueue=inboxEntries(sessions,{held,queued:new Map([['A',1]])});
    assert.equal(withQueue.length,all.length);
    assert.equal(withQueue[2].type,'queue');
    assert.match(withQueue[2].detail,/1 条排队.*2 条暂存/);
    assert.notEqual(withQueue[2].stamp,all[2].stamp);
});
