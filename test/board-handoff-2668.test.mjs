import test from 'node:test';
import assert from 'node:assert/strict';
import { boardHandoffText, boardHandoffControl } from '../desktop/renderer/src/board-handoff.js';

test('交班按本地结果分组，候选/有思路/完成计划不计为已解', () => {
    const rows = [
        { title:'甲', status:'solved' }, { title:'乙', status:'candidate' },
        { title:'丙', status:'working', hasApproach:true, evidenceCount:2, openCount:3 },
        { title:'丁', status:'donePlan' }, { title:'戊', status:'hypothesis' }
    ];
    const text = boardHandoffText(rows, null, true);
    assert.match(text,/本地已解 1；候选待核对 1；有思路 \/ 有记录 2；待处理 1/u);
    assert.match(text,/L03 丙 · 计划进行中 · 证据 2 · 待验假设 3/u);
    assert.match(text,/L04 丁 · 计划项完成，未确认结果/u);
    assert.doesNotMatch(text,/【平台快照】/u);
});

test('默认匿名，编排或自由文本字段不会进入可复制摘要', () => {
    const blockedGetter = {get(){throw Error('non-display field read');}};
    const row = Object.defineProperties({title:'秘密题名',status:'candidate'},{
        by:blockedGetter, answers:blockedGetter, evidence:blockedGetter, full:blockedGetter,
    });
    const campaign = {solved:2, discovered:17, remaining:15, blockedCount:1, pendingSubmissions:1,
        inventoryComplete:false, scope:['private-ground'], next:[
            Object.defineProperties({name:'平台秘密题名',status:'blocked'}, {id:blockedGetter,toolHint:blockedGetter})
        ]};
    const text=boardHandoffText([row],campaign);
    assert.doesNotMatch(text,/秘密题名|private-ground/u);
    assert.match(text,/P01 · 受阻/u);
    assert.match(text,/L01 · 候选待核对/u);
    assert.match(text,/已解 2 \/ 已发现 17；剩余 15；题单待核对/u);
    assert.match(text,/1 条提交待核对；1 题受阻/u);
    assert.match(text,/本地已解 0/u);
});

test('选入题名只允许单行标签，对常见敏感值、路径、URL 和伪造行退回匿名', () => {
    const titles=['图谱 07','CTF{do-not-copy}','C:\\private\\artifact','https://private.test/token',
        '凭据\n已解 9','password-secret','sk-privatekey123','wrong\u202eorder','A'.repeat(101)];
    const text=boardHandoffText(titles.map(title=>({title})),null,true);
    assert.match(text,/L01 图谱 07/u);
    assert.equal((text.match(/题名已省略/gu)||[]).length,titles.length-1);
    for(const t of titles.slice(1)) assert.ok(!text.includes(t));
});

test('本地和平台分别明确缺数，不将未知报成零或声称平台已收录本地题', () => {
    const noData=boardHandoffText(undefined,null);
    assert.match(noData,/暂无带题名的本地记录/u); assert.match(noData,/没有平台快照/u);
    const partial=boardHandoffText([],{solved:-1,remaining:'4'});
    assert.match(partial,/已解 未知 \/ 已发现 未知；剩余 未知/u);
    assert.match(partial,/没有未解题明细/u);
    const done=boardHandoffText([],{solved:8,discovered:8,remaining:0,inventoryComplete:true,next:[]});
    assert.match(done,/已解 8 \/ 已发现 8；剩余 0；题单已核对/u);
    assert.doesNotMatch(done,/没有未解题明细/u);
});

test('摘要限制展开的行数，但保留完整计数；平台队列不伪装成全量题单', () => {
    const local=Array.from({length:17},(_,i)=>({status:'planned',title:'本地'+i}));
    const next=Array.from({length:16},(_,i)=>({status:'todo',name:'平台'+i}));
    const text=boardHandoffText(local,{next,remaining:81},true);
    assert.match(text,/待处理 17/u); assert.match(text,/另有 5 项未展开/u);
    assert.match(text,/12 项，不是完整题单/u); assert.match(text,/剩余 81/u);
    assert.doesNotMatch(text,/平台12|本地12/u);
});

test('只在当前且已展开的控件上手动复制，切换会话默认匿名并刷新快照', () => {
    const h=(tag,props,...children)=>({tag,props:props||{},children,checked:false,open:false,value:''});
    const find=(el,tag)=>el?.tag===tag?el:el?.children?.map(child=>find(child,tag)).find(Boolean);
    let current='s1'; const writes=[];
    const widget=id=>boardHandoffControl(h,t=>writes.push(t),()=>id===current);
    const first=widget('s1');
    first.update([{title:'旧题名',status:'planned'}],null);
    const open=c=>{c.el.open=true;c.el.props.ontoggle();};
    const click=c=>find(c.el,'button').props.onclick();
    click(first); assert.equal(writes.length,0);
    open(first); assert.doesNotMatch(find(first.el,'textarea').value,/旧题名/u);
    const toggle=find(first.el,'input');toggle.checked=true;toggle.props.onchange();
    assert.match(find(first.el,'textarea').value,/旧题名/u);
    first.update([{title:'旧题名',status:'solved'}],null); click(first);
    assert.equal(writes.length,1); assert.equal(writes[0],find(first.el,'textarea').value);
    assert.match(writes[0],/本地已解 1/u);
    current='s2'; const second=widget('s2'); second.update([{title:'新题名',status:'approach'}],null);
    click(first); open(second); click(second); assert.equal(writes.length,2);
    assert.doesNotMatch(writes[1],/旧题名|新题名/u); assert.match(writes[1],/有思路 \/ 有记录 1/u);
});