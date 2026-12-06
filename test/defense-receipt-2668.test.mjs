import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AwdpTransactions } from '../src/awdp.js';
import { summarizeDefenseReceipt as summarize, readDefenseReceipt, MAX_RECEIPT_BYTES } from '../desktop/renderer/src/defense-receipt.js';

test('a real offline producer snapshot passes only after baseline, candidate, archive and rollback agree',async t=>{
    const dir = fs.mkdtempSync(path.join(os.tmpdir(),'janus-receipt-'));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    const project=path.join(dir,'source'); fs.mkdirSync(project);
    fs.writeFileSync(path.join(project,'healthy.txt'),'yes');
    const tx=new AwdpTransactions({baseDir:path.join(dir,'transactions')});
    let s=await tx.prepare({sourceDir:project,scope:'offline receipt test',expiresAt:new Date(Date.now()+3600000).toISOString(),
        checks:[{name:'health',argv:[process.execPath,'-e',"if (require('fs').readFileSync('healthy.txt','utf8')!=='yes') process.exit(1)"]}]});
    assert.equal(summarize(s).status,'incomplete');
    fs.writeFileSync(path.join(s.candidateDir,'repair.txt'),'new version');
    s=await tx.verify(s.id); assert.equal(summarize(s).status,'incomplete');
    s=await tx.package(s.id); assert.equal(summarize(s).status,'incomplete');
    s=await tx.rollback(s.id);
    const v=summarize(s); assert.equal(v.status,'recorded'); assert.deepEqual(v.gates.map(g=>g.state),Array(4).fill('ok'));
    assert.equal(summarize(s,Date.parse(s.expiresAt)).status,'expired');
    for (const change of [
        x=>x.baseline.commands[0].code=1, x=>x.verification.commands=[], x=>x.archive.manifest.candidateSha256='a'.repeat(64),
        x=>x.rollback.restoredSha256='b'.repeat(64), x=>x.status='stale', x=>x.current={candidateSha256:null},
        x=>x.current={originalUnchanged:false},x=>x.current={archiveSha256:'c'.repeat(64)},x=>x.rollback=null,x=>x.expiresAt=null
    ]){const copy=structuredClone(s);change(copy);assert.equal(summarize(copy).status,'review');}
    const text=JSON.stringify(v);for(const leak of [project,'healthy.txt','offline receipt test','argv','stdout',s.id])assert.ok(!text.includes(leak));
    assert.equal((await readDefenseReceipt(new Blob(['\ufeff',JSON.stringify(s)]))).status,'recorded');
});
test('reject unsupported, empty, malformed or oversized local records before showing any result',async ()=>{
    for(const input of [new Blob([]),new Blob(['{']),new Blob(['null']),new Blob(['{"schema":"other"}'])])await assert.rejects(readDefenseReceipt(input));
    let read=false;await assert.rejects(readDefenseReceipt({size:MAX_RECEIPT_BYTES+1,text(){read=true;}}));assert.equal(read,false);
});
