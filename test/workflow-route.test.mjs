import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { destinationResolver, previewRoute, workflowEdges } from '../desktop/renderer/src/workflow-graph.js';

const home = mkdtempSync(join(tmpdir(), 'janus-route-'));
process.env.SOLO_HOME = home;
after(() => rmSync(home, { recursive: true, force: true }));
const { newRun, runWorkflow, edgesOf, checkGraph, prepareWorkflowResume } = await import('../src/workflow.js');
const item = (id, next) => ({ id, title: id, kind: 'agent', prompt: 'private-instruction', next });
const wf = {
    id: 'edits', scope: 'user', name: 'Document check', inputs: [],
    steps: [
        item('start'),
        { id: 'choice', title: 'Select', kind: 'route', prompt: '', routes: [
            { label: 'Revise', when: 'private-condition', to: 'correct' },
            { label: 'Accept', when: '', to: 'approve' },
            { label: 'Archive', when: '', to: 'end' },
        ] },
        item('correct', 'choice'),
        { id: 'approve', title: 'Approve', kind: 'approval', message: 'private-question' },
        item('finish'),
    ],
};
const path = preview => preview.path.map(row => row.index);

test('the preview pauses on an undecided route and never chooses a default', () => {
    const untouched = structuredClone(wf);
    const before = previewRoute(wf, [], [1, 3, 3, -2, 7]);
    assert.equal(before.state, 'choice');
    assert.deepEqual(path(before), [0,1]);
    assert.deepEqual(before.unvisitedStops, [3]);
    assert.equal(before.reviews, 1);
    assert.equal(before.approvals, 0);
    assert.equal(before.path.at(-1).next, undefined);
    for (const choice of [3,-1,'1',NaN,{},null]) assert.deepEqual(previewRoute(wf,[choice],[1,3]), before);
    assert.doesNotMatch(JSON.stringify(before), /private-|prompt|condition|note/);
    assert.deepEqual(wf, untouched);
});

test('a choice applies only to the current visit and changing an earlier one drops later visits', () => {
    const a = previewRoute(wf, [0], [1,2,3]);
    assert.deepEqual(path(a), [0,1,2,1]);
    assert.equal(a.state, 'choice');
    assert.equal(a.reviews, 3);
    assert.equal(a.path[3].visit, 2);
    assert.equal(a.path[1].choiceAt, 0);
    const b = previewRoute(wf, [0,1], [1,2,3]);
    assert.deepEqual(path(b), [0,1,2,1,3,4]);
    assert.deepEqual([b.state,b.distinct,b.approvals,b.reviews], ['end',5,1,4]);
    assert.equal(b.path[3].choiceAt, 1);
    assert.deepEqual(b.unvisitedStops, []);
    const c = previewRoute(wf, [2,1], [2,3]);
    assert.deepEqual(path(c), [0,1]);
    assert.equal(c.choices, 1);
    assert.equal(c.state, 'end');
    assert.deepEqual(c.unvisitedStops, [2,3]);
});
test('fixed loops and very long paths terminate locally without changing the real graph', () => {
    const loop = { steps: [item('a'), item('b','c'), item('c','b')] };
    const cyclic = previewRoute(loop);
    assert.equal(cyclic.state, 'cycle'); assert.equal(cyclic.cursor, 1);
    assert.deepEqual(path(cyclic), [0,1,2]);
    assert.equal(previewRoute({steps:[item('a','a')]}).state, 'cycle');
    assert.equal(previewRoute({steps:[]}).state, 'incomplete');
    assert.equal(previewRoute({steps:[{id:'a', kind:'route', routes:[]}]}).state, 'incomplete');
    const many = { steps: Array.from({length:260}, (_,i) => item('step-'+i)) };
    assert.equal(previewRoute(many).state,'limit');
    assert.equal(previewRoute(many).path.length,256);
    assert.equal(previewRoute({steps:many.steps.slice(0,256)}).state,'end');
    assert.equal(workflowEdges(many).length,260);
    assert.equal(checkGraph(wf).length, 0);
    assert(checkGraph(loop).length);
});
test('legacy ID resolution, completion and fallthrough remain compatible with graph validation', () => {
    const sample={ steps: [item('x','next'), item('dup','missing'),item('dup','end'),item('last')] };
    const index = destinationResolver(sample.steps);
    assert.equal(index('dup',0),1);
    assert.equal(index('end',2),4);
    assert.equal(index(undefined,3),4);
    assert.deepEqual(edgesOf(sample), [{from:0,to:1},{from:1,to:2},{from:2,to:-1},{from:3,to:-1}]);
    assert.deepEqual(edgesOf(wf).slice(1,4), [
        {from:1,to:2,label:'Revise'},{from:1,to:3,label:'Accept'},{from:1,to:-1,label:'Archive'},
    ]);
    const run = newRun({ ...wf, steps: [item('step','missing'), item('end-step')] }, {});
    prepareWorkflowResume(run,{ action:'skip' });
    assert.equal(run.index,1);
    assert.equal(run.path[0].to,1);
});
test('preview reads structure only, without reading executable content or private input', () => {
    const blocked=()=>assert.fail('preview touched runtime content');
    const steps=[{id:'run',kind:'command'}, ...structuredClone(wf.steps)];
    for(const node of steps)for(const field of ['command','prompt','message','when','inputs'])
        Object.defineProperty(node,field,{get:blocked});
    Object.defineProperty(steps[2].routes[1],'when',{get:blocked});
    const result=previewRoute({steps},[1]);
    assert.equal(result.state,'end');
    assert.equal(result.approvals,1);
    assert.equal(result.path.length,5);
});
test('preview order and checkpoints agree with an offline run for the same branch choices', async () => {
    const pauses = [1,2,3], choices = [0,1], decisions = choices.slice();
    const preview = previewRoute(wf, choices, pauses);
    const run = newRun(wf, {}, { pauseBefore:pauses });
    const driver = {
        stopped:()=>false, update(){}, send:async()=>({text:'route: Accept'}),
        chooseRoute:(_wf,step)=>step.routes[decisions.shift()], approve:async()=> 'continue',
    };
    const seen=[];
    let status = await runWorkflow(run,driver);
    while(status==='paused' && seen.length<10) {
        seen.push(run.index);
        status=await runWorkflow(run,{...driver,continueCheckpoint:true});
    }
    assert.equal(status,'done');
    assert.deepEqual(seen,preview.path.filter(v=>v.stop).map(v=>v.index));
    assert.deepEqual(run.path.map(e=>[e.from,e.to]),preview.path.map(v=>[v.index,v.next]));
    assert.equal(decisions.length,0);
});

test('the editor and runner share graph validation while keeping display branches local', async () => {
    const { flowEdges, flowProblems } = await import('../desktop/renderer/src/flow.js');
    const steps = [item('A', 'missing'), { ...item('B'), kind: 'route', routes: [
        { to: 'A', label: 'back' }, { to: 'end', label: 'finish' },
    ] }, item('no-route')];
    assert.deepEqual(flowEdges(steps), edgesOf({ steps }));
    assert.deepEqual(flowProblems(steps), checkGraph({ steps }));
    assert.deepEqual(flowProblems(steps), ['「no-route」从开头永远走不到']);
    steps[0].branch = { to: 'no-route', label: 'worker', color: 'teal' };
    assert.deepEqual(flowEdges(steps)[1], { from: 0, to: 2, side: true, label: 'worker', color: 'teal' });
    assert.deepEqual(flowProblems(steps), []);
    assert.equal(checkGraph({ steps }).length, 1);
    const cycle = [item('A', 'A'), item('B', 'end')];
    assert.deepEqual(checkGraph({ steps: cycle }), flowProblems(cycle));
    assert.match(flowProblems(cycle)[0], /循环/);
    const chain = Array.from({ length: 12000 }, (_, i) => item(String(i), String(i + 1)));
    assert.deepEqual(flowProblems(chain), []);
    assert.deepEqual(checkGraph({ steps: chain }), []);
});
