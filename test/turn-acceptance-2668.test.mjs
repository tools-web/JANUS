import test from 'node:test';
import assert from 'node:assert/strict';
import { buildItems } from '../desktop/main/transcript.js';
import { renderTurnAcceptance, turnAcceptance } from '../desktop/renderer/src/turn-acceptance.js';

const user = (id, more) => ({kind:'user',id,text:'private material',files:[],...more});
const tool = (id,name,input,more) => ({id,kind:'tool',name,input,status:'done',...more});
const view = (id,items) => ({sid:'session',state:{workflow:id && {id}},items});
const text = v => v.rows.map(r=>r.text).join('\n');

test('real persisted conversation rebuild separates diff cards from test claims and earlier turns', () => {
  const question = t => ({role:'user',content:[{type:'text',text:t}]});
  const use = (id,name,input) => ({role:'assistant',content:[{type:'tool_use',id,name,input}]});
  const result = id => ({role:'user',content:[{type:'tool_result',tool_use_id:id,content:'DO_NOT_SHARE'}]});
  const items = buildItems([], [question('earlier'), use('old','PowerShell',{command:'npm test'}),result('old'),
    question('new'), use('edit','Edit',{file_path:'private.js',old_string:'1',new_string:'2'}),result('edit'),
    use('test','Bash',{command:'node --test'}),result('test')], [], '.');
  const summary = turnAcceptance(view('bugfix',items),{});
  assert.match(text(summary),/编辑调用 1 次，其中 1 张/);
  assert.match(text(summary),/可识别的测试命令 1 次；完成 1/);
  assert.match(text(summary),/不代表测试通过/);
  assert.equal(summary.rows[0].source,'edit'); assert.equal(summary.rows[1].source,'test');
  assert.doesNotMatch(JSON.stringify(summary),/DO_NOT_SHARE|private\.js|npm test/);
});

test('forensic evidence: observations, inferences, hypotheses, unavailable originals and attachment entries are distinct', () => {
  const receipt = {count:7,headHash:'a'.repeat(64),chainAndDerivedBytesVerified:true,
    originalFilesChecked:['r1'],unavailableOriginals:[{id:'r2',host:'PRIVATE'}],allRecordedOriginalsRechecked:false};
  const items = [user('u',{files:['SECRET']}),tool('r','Read',{mode:'analyze'}),
    ...['observation','inference','hypothesis'].map(c=>tool(c,'Evidence',{action:'conclusion',category:c})),
    tool('v','Evidence',{action:'verify'},{output:JSON.stringify(receipt)}),
    tool('bad','Evidence',{action:'conclusion',category:'observation'},{status:'error'})];
  const report = turnAcceptance(view('dfir-competition',items),{});
  assert.match(text(report),/1 个文件附件条目；已完成 1 次/);
  assert.match(text(report),/观察 1，推断 1，待证假设 1/);
  assert.match(text(report),/复核 1 个原件，不可用 1 个/);
  assert.doesNotMatch(JSON.stringify(report),/SECRET|PRIVATE|r2/);
  items.push(tool('v2','Evidence',{action:'verify'},{output:'{"truncated":'}));
  assert.match(text(turnAcceptance(view('forensics',items),{})),/未见可解读的完整回执/);
});

test('response distinguishes tool permissions, rejection and recovery; untrusted text cannot manufacture a result', () => {
  const items = [user('u'),tool('n','Notes',{ops:[{}]}),
    tool('a','Read',{}, {approval:{by:'user'}}),tool('auto','Read',{}, {approval:{by:'auto'}}),
    tool('d','Bash',{}, {approval:{by:'auto',denied:true},status:'denied'}),
    {kind:'assistant',text:'已恢复，无需审批。'}];
  const report = turnAcceptance(view('ir-live-triage',items),{});
  assert.match(text(report),/可见人工许可 1 次，被拒工具调用 1 次/);
  assert.match(text(report),/许可不等于业务处置审批/);
  assert.doesNotMatch(text(report),/已恢复/); assert.equal(report.rows[1].source,'d');
});

test('session and turn boundaries: steering stays in turn, subagent work and step markers cannot claim ownership', () => {
  const items = [user('root'),tool('c','PowerShell',{command:'npm test'}),
    user('steer',{steer:true}),user('child',{parentId:'agent'}),user('step',{step:{index:1}}),
    tool('x','Bash',{command:'npm test'},{parentId:'agent'}),tool('d','PowerShell',{command:'echo npm test'})];
  assert.match(text(turnAcceptance(view('',items),{workDomain:'coding'})),/可识别的测试命令 1 次/);
  assert.deepEqual(turnAcceptance(view('bugfix',items.slice(1).filter(i=>i.id!=='steer')),{}).rows,[]);
  for (const [v,p] of [[view('ctf',items),{workDomain:'coding'}],[view('tests',items),{workspaceMode:'chat'}],[view('',items),{workDomain:'auto'}]]) {
    assert.equal(turnAcceptance(v,p),null);
  }
});

test('rendered button asks the transcript to reveal only the matching record and handles a missing source', t => {
  const node = globalThis.Node, doc = globalThis.document;
  t.after(()=>{if(node===undefined) delete globalThis.Node; else globalThis.Node=node;
    if(doc===undefined) delete globalThis.document; else globalThis.document=doc;});
  class N { constructor(tag){this.tag=tag; this.kids=[]; this.attrs={}; this.listeners={};}
    appendChild(n){this.kids.push(n);} setAttribute(k,v){this.attrs[k]=v;} addEventListener(k,v){this.listeners[k]=v;} }
  globalThis.Node=N; globalThis.document={createElement:t=>new N(t),createTextNode:text=>Object.assign(new N('text'),{text})};
  let received;
  const section = renderTurnAcceptance(view('incident-response',[user('u'),tool('p','Read',{},{approval:{by:'user'}})]),{},
    id=>{received=id; return false;});
  assert.equal(section.attrs['data-turn-acceptance'],'ir');
  const button = section.kids.flatMap(n=>n.kids).find(n=>n.tag==='button');
  assert.match(button.attrs['aria-label'],/权限记录/);
  button.listeners.click(); assert.equal(received,'p'); assert.match(section.kids.at(-1).textContent,/未能定位/);
});
