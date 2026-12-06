// User-selected labels only. Explicit assignment persists SHA-256 keys and the
// human title; raw flags never leave renderer memory through this preference.
const validTitle=s=>typeof s==='string'&&s.trim()&&s.length<=200&&!/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(s);
function local(){try{return globalThis.localStorage;}catch{return null;}}
async function fingerprint(sid,key){
    const bytes=new TextEncoder().encode(JSON.stringify([sid,key]));
    const digest=await globalThis.crypto.subtle.digest('SHA-256',bytes);
    return [...new Uint8Array(digest)].map(n=>n.toString(16).padStart(2,'0')).join('');
}
export class ResultTitleStore {
    constructor(sid,storage){
        this.sid=sid; this.storage=storage===undefined?local():storage;
        this.path='janus.result-title.v1:'+encodeURIComponent(sid??'');
        this.labels=new Map(); this.seen=new Set(); this.disk=this.read();
    }
    read(){
        try{
            const entries=JSON.parse(this.storage?.getItem(this.path)||'[]');
            return new Map(Array.isArray(entries)?entries.filter(v=>Array.isArray(v)&&typeof v[0]==='string'&&/^[0-9a-f]{64}$/.test(v[0])&&validTitle(v[1])):[]);
        }catch{return new Map();}
    }
    lookup(key){return this.labels.get(key);}
    async warm(keys,changed){
        if(!this.disk.size)return;
        let hit=false;
        const needed=[...new Set(keys)].filter(k=>!this.seen.has(k)&&!this.labels.has(k));
        await Promise.all(needed.map(async k=>{
            this.seen.add(k);
            try{const title=this.disk.get(await fingerprint(this.sid,k));
                if(title && !this.labels.has(k)){this.labels.set(k,title);hit=true;}
            }catch{/* insecure or restricted renderer: the current-window fallback still works */}
        }));
        if(hit) changed?.();
    }
    async assign(keys,title){
        if(!this.sid||!validTitle(title)||!Array.isArray(keys)||!keys.length)return false;
        const unique=[...new Set(keys)];
        for(const k of unique){this.seen.add(k);this.labels.set(k,title);}
        try{
            if(!this.storage)return false;
            const digests=await Promise.all(unique.map(k=>fingerprint(this.sid,k)));
            // Merge with current disk state, so another view's assignments are retained.
            const fresh=this.read();for(const k of digests)fresh.set(k,title);
            this.storage.setItem(this.path,JSON.stringify([...fresh]));this.disk=fresh;return true;
        }catch{return false;} // in-memory assignment remains visible, but do not claim persistence
    }
}
