import test from 'node:test';
import assert from 'node:assert/strict';
import { applyInventory, campaignSummary } from '../src/competition.js';

const empty = () => ({ complete: true, challenges: {}, submissions: {} });
const challenge = (id, fields = {}) => ({ id, name: '同名题', practice_ground_id: 'G', ...fields });
const ingest = (state, ...items) => applyInventory(state, 'G', [{ items, total: items.length }]);
const put = (s, answer) => ingest(s, challenge('A', answer));
const summary = (s) => campaignSummary(s);

test('平台先报已解后报未解：保留确认过的历史，单题赛事与冲突均不可标为已完成', () => {
    const s = empty();
    put(s, { is_solved: true }); assert.equal(summary(s).complete, true);
    put(s, { is_solved: false });
    const snap = summary(s);
    assert.equal(snap.solved, 0); assert.equal(snap.complete, false); assert.equal(snap.conflictCount, 1);
    assert.equal(snap.actionableRemaining, 0);
    assert.equal(s.challenges['G/A'].solved, true, '历史确认保留，不重新开启原已完成的操作');
    assert.equal(s.challenges['G/A'].platformSolved, false);
    assert.equal(snap.next[0].status, 'result_conflict');
    const reopened = JSON.parse(JSON.stringify(s));
    put(reopened, {}); assert.deepEqual(summary(reopened), snap, '未提供新状态不撤销或解决冲突');
    put(reopened, { is_solved: true }); assert.equal(summary(reopened).complete, true);
    assert.equal(summary(reopened).conflictCount, 0);
});
test('缺失状态及无效状态不是否定；旧的已解记录可读，不强制立即升级', () => {
    const s = empty();
    s.challenges['G/A'] = { groundId:'G', id:'A', name:'prior', solved:true };
    for (const v of [{}, {is_solved:null}, {is_solved:'false'}, {is_solved:0}]) {
        put(s, v); assert.equal(summary(s).complete, true);
    }
    put(s, { is_solved:false }); assert.equal(summary(s).complete, false);
    const fresh = empty(); put(fresh, {is_solved:'false'});
    assert.equal(summary(fresh).solved, 0); assert.equal(summary(fresh).conflictCount, 0);
});
test('有正式接受回执时也不删除历史，后来的明确否定显示待核对', () => {
    const s = empty(); put(s, {is_solved:false});
    // Product stores an accepted receipt and its historical solved marker together.
    s.submissions.x = {status:'accepted', groundId:'G', challengeId:'A', receipt:{accepted:true}};
    Object.assign(s.challenges['G/A'], {solved:true,status:'solved'});
    assert.equal(summary(s).solved, 1, '新结果不能与比它更早的快照误报冲突');
    put(s, {is_solved:false}); put(s, {is_solved:false});
    assert.equal(summary(s).conflictCount, 1); assert.equal(summary(s).complete, false);
    assert.equal(s.submissions.x.status, 'accepted'); assert.deepEqual(s.submissions.x.receipt,{accepted:true});
});
test('50、0 和无分值各自保留；同名题按 ID 区分；重复导入或重开不会重计', () => {
    const s=empty(), data=[challenge('fifty',{points:50}),challenge('zero',{points:0}),challenge('missing')];
    ingest(s, ...data);
    const initial=summary(s);
    assert.deepEqual(Object.fromEntries(initial.next.map(i=>[i.id,i.points])), {fifty:50, zero:0, missing:null});
    ingest(s, ...data); assert.deepEqual(summary(s), initial);
    assert.equal(initial.discovered,3); assert.deepEqual(summary(JSON.parse(JSON.stringify(s))), initial);
});
test('非数值或空分值均为未知，数字字符串零保留为零；未知排在已知分值后', () => {
    const s=empty(); ingest(s,challenge('missing'),challenge('blank',{points:' '}),challenge('bad',{points:false}),
        challenge('notNumeric',{points:'abc'}),challenge('zero',{points:'0'}));
    const rows=summary(s).next; assert.equal(rows[0].id,'zero');
    for(const r of rows) assert.equal(r.points, r.id==='zero'?0:null);
});