// Renderer only. Pending cards come from host snapshots and host events, never from guesses
// about modes, button clicks or time. Track changes only while a snapshot request is in flight.
const lists={permission:['permissions','pid','req'],question:['questions','qid','q']};
const valid=id=>typeof id==='string'&&id.length>0;
function normalized(items,key){
    const seen=new Set(),out=[];
    for(const v of Array.isArray(items)?items:[]){
        const id=v?.[key];
        if(valid(id)){if(seen.has(id))continue;seen.add(id);}
        out.push(v);
    }
    return out;
}
function withEvents(items,key,events){
    let out=normalized(items,key);
    if(!events?.size)return out;
    const found=new Set();
    out=out.flatMap(v=>{
        const id=v?.[key];if(!events.has(id))return [v];
        found.add(id);const replacement=events.get(id);return replacement?[replacement]:[];
    });
    for(const [id,v] of events)if(v&&!found.has(id))out.push(v);
    return out;
}
export function addPendingCard(arr,card,key){
    const id=card?.[key];
    if(valid(id)&&arr.some(x=>x?.[key]===id))return false;
    arr.push(card);return true;
}
export class PromptSnapshotReads {
    constructor(){this.inflight=new Map();this.clock=0;}
    observe(ev){
        const reads=this.inflight.get(ev.sid);if(!reads?.size)return;
        const done=ev.type==='permission-done'||ev.type==='question-done';
        const type=done?ev.type.slice(0,-5):ev.type,spec=Object.hasOwn(lists,type)?lists[type]:null;
        if(!spec)return;
        const [field,key,prop]=spec,card=done?null:ev[prop],id=done?ev[key]:card?.[key];
        if(!valid(id))return;
        for(const ticket of reads)ticket[field].set(id,card);
    }
    async read(sid,load){
        const reads=this.inflight.get(sid)??new Set();
        this.inflight.set(sid,reads);
        const ticket={seq:++this.clock,permissions:new Map(),questions:new Map(),newer:null};
        reads.add(ticket);
        try{
            const raw=await load();if(!raw)return raw;
            // A newer-started read can finish before this one. Keep just its prompt fields;
            // every event since that read completed has already been overlaid on this ticket.
            const base=ticket.newer??raw;
            const result={...raw,permissions:withEvents(base.permissions,'pid',ticket.permissions),
                questions:withEvents(base.questions,'qid',ticket.questions)};
            for(const older of reads)if(older.seq<ticket.seq){
                older.newer={permissions:result.permissions,questions:result.questions};
                older.permissions.clear();older.questions.clear();
            }
            return result;
        }finally{
            reads.delete(ticket);if(!reads.size)this.inflight.delete(sid);
        }
    }
}
