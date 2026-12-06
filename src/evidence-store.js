import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { renameSyncRetry, TRANSIENT_FS_ERRORS } from './fsretry.js';

const SCHEMA = 'solo-evidence-chain/v1';
const MAX_RECORD = 1024 * 1024;
const MAX_ENTRIES = 10000;
const MAX_CHAIN_BYTES = 32 * 1024 * 1024;
export const MAX_DERIVED_BYTES = 100 * 1024 * 1024;
export const HUMAN_OCR_TOOL = 'Solo OCR human correction';
const MAX_STORED_DERIVED_BYTES = 256 * 1024 * 1024;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const isHash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const isId = value => typeof value === 'string' && /^[a-f0-9-]{36}$/.test(value);

function canonical(value, depth = 0) {
    if (depth > 20) throw new Error('Evidence record is nested too deeply.');
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
    if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map(v => canonical(v, depth + 1)).join(',')}]`;
    if (value && Object.getPrototypeOf(value) === Object.prototype)
        return `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${canonical(value[k], depth + 1)}`).join(',')}}`;
    throw new Error('Evidence records must contain finite JSON values only.');
}
function clone(value) { return JSON.parse(canonical(value)); }
function requiredText(value, label, max = 32768) {
    if (typeof value !== 'string' || !value.trim() || value.length > max) throw new Error(`${label} must be non-empty text (max ${max}).`);
    return value;
}
function validTime(value) { return typeof value === 'string' && /(?:Z|[+-]\d\d:\d\d)$/.test(value) && Number.isFinite(Date.parse(value)); }
function assertRegular(file, max) {
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.isSymbolicLink() || st.size > max) throw new Error(`Invalid or oversized evidence file: ${file}`);
    return st;
}
function readJson(file) {
    assertRegular(file, MAX_RECORD);
    return JSON.parse(fs.readFileSync(file, 'utf8'));
}
function writeExclusive(file, bytes) {
    const fd = fs.openSync(file, 'wx', 0o600);
    try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
}
// 抢写锁时，这些错误都表示“锁正被占用或刚被释放”，等一下重试即可：EEXIST = 别人持有；
// EPERM/EACCES = Windows 上锁文件处于“删除挂起”（持有者刚 unlink，杀软/索引器还开着句柄），
// 这时独占创建报的是 EPERM 而不是 EEXIST——原来只认 EEXIST，并发写证据会直接失败（实测 6 次挂 3 次）。
const LOCK_BUSY = new Set(['EEXIST', 'EPERM', 'EACCES']);
// 检查锁文件时它已经不在（刚释放）或正删除挂起：不是异常，下一轮再抢
const LOCK_GONE = new Set(['ENOENT', 'EPERM', 'EACCES']);
// Windows 上杀软 / 索引器 / 别的读者偶尔短暂占着刚写的小文件，读、删、替换会瞬时报这些（与 fsretry 同一组）
const TRANSIENT = TRANSIENT_FS_ERRORS;
/**
 * 释放自己持有的写锁。瞬时错误要重试：释放失败会让锁带着本进程 PID 留下——之后这条会话每次写证据都
 * 等满超时报 busy，而 recover() 因为“持有者（就是 Solo 自己）还活着”拒绝清理，证据库会一直卡到重启。
 */
async function releaseLock(lock, token) {
    for (let attempt = 0; ; attempt++) {
        try {
            if (!fs.existsSync(lock) || fs.readFileSync(lock, 'utf8') !== token) return; // 不是自己的锁就不动
            fs.unlinkSync(lock);
            return;
        }
        catch (error) {
            if (error.code === 'ENOENT') return;
            if (!TRANSIENT.has(error.code) || attempt >= 40) throw error;
            await new Promise(resolve => setTimeout(resolve, 25));
        }
    }
}
function abort(signal) { signal?.throwIfAborted(); }
function processOwnerActive(pid) {
    if (!Number.isSafeInteger(pid) || pid <= 0) return null;
    try { process.kill(pid, 0); return true; }
    catch (error) {
        if (error.code === 'ESRCH') return false;
        // EPERM and all unexpected errors mean liveness cannot be disproved.
        return true;
    }
}
function inside(root, file) {
    const relative = path.relative(root, file);
    return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}
function validateInspection(record) {
    const s = record?.source;
    requiredText(s?.path, 'Evidence source path');
    requiredText(s?.host, 'Evidence source host');
    if (!isHash(s.sha256) || !Number.isSafeInteger(s.size) || s.size < 0 || !validTime(s.modified))
        throw new Error('Evidence source requires SHA-256, size, and a timestamp with timezone.');
    const v = record.integrity?.verification;
    if (record.integrity?.verifiedUnchangedAfterAnalysis !== true || record.analysis?.readOnly !== true
        || !v || [v.before, v.after].some(x => x?.sha256 !== s.sha256 || x?.size !== s.size || x?.modified !== s.modified))
        throw new Error('Evidence requires matching before/after source verification.');
    requiredText(record.analysis?.tool, 'Evidence tool');
    requiredText(record.analysis?.toolVersion, 'Evidence tool version');
    if (!validTime(record.analysis?.analyzedAt)) throw new Error('Analysis timestamp requires timezone.');
    if (!record.analysis.parameters || typeof record.analysis.parameters !== 'object') throw new Error('Evidence tool parameters are required.');
}
function artifactSize(entry) { return entry.kind === 'inspection' ? entry.data.source.size : entry.data.size; }
function checkReferences(references, entries) {
    if (!Array.isArray(references) || references.length > 100) throw new Error('Evidence references must be a bounded array.');
    const byId = new Map(entries.map(e => [e.id, e]));
    for (const ref of references) {
        const target = byId.get(ref?.recordId);
        if (!target || !['inspection', 'derived'].includes(target.kind)) throw new Error('Evidence reference does not identify a saved source or derived artifact.');
        let located = false;
        if (ref.offset !== undefined || ref.length !== undefined) {
            const size = artifactSize(target);
            if (!Number.isSafeInteger(ref.offset) || ref.offset < 0 || !Number.isSafeInteger(ref.length)
                || ref.length < 0 || ref.offset > size || ref.length > size - ref.offset)
                throw new Error('Evidence byte range is outside the referenced artifact.');
            located = true;
        }
        if (ref.timestamp !== undefined) {
            if (!validTime(ref.timestamp)) throw new Error('Evidence timestamp must include timezone.');
            located = true;
        }
        if (ref.artifact !== undefined) { requiredText(ref.artifact, 'Evidence artifact locator', 1000); located = true; }
        if (!located) throw new Error('Evidence references require an offset/length, timestamp, or artifact locator.');
    }
}
function validateConclusion(data, entries) {
    if (!['observation', 'inference', 'hypothesis'].includes(data?.category)) throw new Error('Unknown evidence conclusion category.');
    requiredText(data.text, 'Conclusion text', 16000);
    checkReferences(data.references, entries);
    if (data.category !== 'hypothesis' && !data.references.length) throw new Error('Observations and inferences require saved evidence references.');
    if (data.status !== (data.category === 'hypothesis' ? 'unverified' : 'recorded-with-citations'))
        throw new Error('A conclusion cannot label itself independently confirmed.');
}
function validateParents(parents, entries) {
    if (!Array.isArray(parents) || !parents.length || parents.length > 100 || new Set(parents).size !== parents.length)
        throw new Error('Derived evidence requires unique saved parent record IDs.');
    const byId = new Map(entries.map(e => [e.id, e]));
    if (parents.some(id => !['inspection', 'derived'].includes(byId.get(id)?.kind))) throw new Error('Derived parent is not a saved source or artifact.');
}

/** App-owned, per-session append-only evidence journal. No model-controlled output path. */
export class EvidenceStore {
    constructor({ baseDir, sessionId, lockTimeoutMs = 5000 } = {}) {
        if (!path.isAbsolute(baseDir ?? '')) throw new Error('Evidence baseDir must be an application-owned absolute directory.');
        requiredText(sessionId, 'Evidence sessionId', 512);
        this.baseDir = path.resolve(baseDir);
        this.sessionHash = sha256(sessionId);
        this.root = path.join(this.baseDir, 'evidence', this.sessionHash);
        this.lockTimeoutMs = Math.max(50, Math.min(30000, Number(lockTimeoutMs) || 5000));
    }
    prepare(create) {
        if (!fs.existsSync(this.baseDir)) {
            if (!create) return false;
            fs.mkdirSync(this.baseDir, { recursive: true });
        }
        const rootExisted = fs.existsSync(this.root);
        for (const dir of [path.join(this.baseDir, 'evidence'), this.root, path.join(this.root, 'records'), path.join(this.root, 'derived'), path.join(this.root, 'exports')]) {
            if (!fs.existsSync(dir)) {
                if (rootExisted && !create) throw new Error('Evidence storage directory is missing; possible deletion or interrupted initialization.');
                if (!create) return false;
                try { fs.mkdirSync(dir); }
                catch (error) { if (error.code !== 'EEXIST') throw error; }
            }
            const stat = fs.lstatSync(dir);
            if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Evidence storage directories must not be symbolic links or files.');
        }
        return true;
    }
    async locked(create, signal, action) {
        abort(signal);
        if (!this.prepare(create)) return action(false);
        const lock = path.join(this.root, '.writer.lock');
        const token = `${process.pid}:${randomUUID()}`;
        const deadline = Date.now() + this.lockTimeoutMs;
        for (;;) {
            abort(signal);
            let busy;
            try { writeExclusive(lock, token); break; }
            catch (error) {
                if (!LOCK_BUSY.has(error.code)) throw error;
                busy = error.code;
            }
            // 锁文件必须是普通文件（不是符号链接/目录）——这是安全检查，照做。但它可能就在我们看的这一瞬间
            // 被持有者释放（ENOENT），或正处于 Windows 的“删除挂起”（EPERM/EACCES）：都说明锁马上空出来，直接下一轮。
            try { assertRegular(lock, 1024); }
            catch (error) { if (!LOCK_GONE.has(error.code)) throw error; }
            if (Date.now() >= deadline) throw new Error(`Evidence store is busy or has an interrupted writer; existing records were not changed.${busy !== 'EEXIST' ? ` (last error: ${busy})` : ''}`);
            await new Promise(resolve => setTimeout(resolve, 15));
        }
        try { abort(signal); this.prepare(false); return await action(true); }
        finally { await releaseLock(lock, token); }
    }
    async recover({ signal } = {}) {
        abort(signal);
        if (!this.prepare(false)) return { recovered: false, reason: 'No evidence journal exists.' };
        const guard = path.join(this.root, '.recovery.lock');
        const token = `${process.pid}:${randomUUID()}`;
        try { writeExclusive(guard, token); }
        catch (error) { if (error.code === 'EEXIST') throw new Error('Another recovery is active; preserve all journal data.'); throw error; }
        try {
            const lock = path.join(this.root, '.writer.lock');
            if (!fs.existsSync(lock)) return { recovered: false, reason: 'No interrupted writer lock exists.' };
            const lockStat = assertRegular(lock, 1024);
            if (Date.now() - lockStat.mtimeMs < 1000) throw new Error('Evidence lock is too recent to distinguish an active writer; leave it untouched and retry later.');
            const owner = fs.readFileSync(lock, 'utf8');
            const match = owner.match(/^(\d+):([a-f0-9-]{36})$/);
            if (!match) throw new Error('Evidence lock owner is unknown; preserve it for manual inspection.');
            const active = processOwnerActive(Number(match[1]));
            if (active !== false) throw new Error('Evidence lock owner is alive or liveness cannot be determined; preserve the lock.');
            const again = fs.readFileSync(lock, 'utf8');
            if (again !== owner) throw new Error('Evidence lock changed during recovery; preserve all journal data.');
            const snapshot = this.readUnlocked();
            const finalOwner = processOwnerActive(Number(match[1]));
            if (finalOwner !== false) throw new Error('Evidence lock owner became alive or ambiguous; preserve the lock.');
            if (fs.readFileSync(lock, 'utf8') !== owner) throw new Error('Evidence lock changed during recovery; preserve all journal data.');
            fs.unlinkSync(lock);
            return { recovered: true, reason: 'Stale writer lock removed after proving owner exit and verifying complete chain, HEAD, and derived bytes.', count: snapshot.count, headHash: snapshot.headHash };
        }
        finally {
            if (fs.existsSync(guard) && fs.readFileSync(guard, 'utf8') === token) fs.unlinkSync(guard);
        }
    }
    readUnlocked() {
        const dir = path.join(this.root, 'records');
        const files = fs.readdirSync(dir).sort();
        if (files.length > MAX_ENTRIES || files.some(f => !/^\d{8}-[a-f0-9-]{36}\.json$/.test(f)))
            throw new Error('Evidence record directory is invalid or exceeds the journal limit.');
        const entries = [];
        let total = 0, derivedBytes = 0;
        for (const file of files) {
            const full = path.join(dir, file);
            total += assertRegular(full, MAX_RECORD).size;
            if (total > MAX_CHAIN_BYTES) throw new Error('Evidence journal exceeds its bounded read limit.');
            const record = readJson(full);
            const { hash, ...body } = record;
            if (record.schemaVersion !== SCHEMA || record.sessionHash !== this.sessionHash || !isId(record.id)
                || record.sequence !== entries.length + 1 || record.previousHash !== (entries.at(-1)?.hash ?? null)
                || !validTime(record.createdAt) || !isHash(hash) || sha256(canonical(body)) !== hash
                || file !== `${String(record.sequence).padStart(8, '0')}-${record.id}.json`)
                throw new Error('Evidence chain integrity verification failed; existing records were not changed.');
            if (record.kind === 'inspection') validateInspection(record.data);
            else if (record.kind === 'conclusion') validateConclusion(record.data, entries);
            else if (record.kind === 'derived') {
                validateParents(record.data.parents, entries);
                const blob = record.data.blob;
                if (typeof blob !== 'string' || !/^[a-f0-9-]{36}\.bin$/.test(blob) || !isHash(record.data.sha256)) throw new Error('Invalid derived artifact identity.');
                const blobFile = path.join(this.root, 'derived', blob);
                const st = assertRegular(blobFile, MAX_DERIVED_BYTES);
                derivedBytes += st.size;
                if (derivedBytes > MAX_STORED_DERIVED_BYTES) throw new Error('Stored derived artifacts exceed the bounded verification limit.');
                if (st.size !== record.data.size || sha256(fs.readFileSync(blobFile)) !== record.data.sha256)
                    throw new Error('Derived artifact integrity verification failed.');
            }
            else throw new Error('Unknown evidence record kind.');
            entries.push(record);
        }
        const headFile = path.join(this.root, 'head.json');
        const head = fs.existsSync(headFile) ? readJson(headFile) : null;
        if ((head === null && entries.length) || (head && (head.schemaVersion !== SCHEMA || head.sessionHash !== this.sessionHash
            || head.count !== entries.length || head.hash !== (entries.at(-1)?.hash ?? null))))
            throw new Error('Evidence commit marker differs from records: interrupted write or truncation; nothing was overwritten.');
        return { entries, count: entries.length, headHash: entries.at(-1)?.hash ?? null, verified: true };
    }
    async snapshot({ signal } = {}) {
        return this.locked(false, signal, exists => exists ? this.readUnlocked() : { entries: [], count: 0, headHash: null, verified: true });
    }
    /** Read only a journal-owned derivative, binding both its record and actual bytes. */
    async readDerived(id, { expectedHash, maxBytes = MAX_DERIVED_BYTES, signal } = {}) {
        if (!isId(id) || (expectedHash !== undefined && !isHash(expectedHash))) throw new Error('Invalid derived record identity.');
        if (!Number.isSafeInteger(maxBytes) || maxBytes < 0 || maxBytes > MAX_DERIVED_BYTES) throw new Error('Invalid derived read budget.');
        return this.locked(false, signal, exists => {
            if (!exists) throw new Error('Derived record is not in this session.');
            const snapshot = this.readUnlocked();
            const record = snapshot.entries.find(e => e.id === id && e.kind === 'derived');
            if (!record || (expectedHash !== undefined && record.hash !== expectedHash)) throw new Error('Derived record is missing or its identity changed.');
            const file = path.join(this.root, 'derived', record.data.blob);
            const st = assertRegular(file, maxBytes);
            const bytes = fs.readFileSync(file);
            if (st.size !== bytes.length || bytes.length !== record.data.size || sha256(bytes) !== record.data.sha256) throw new Error('Derived artifact integrity verification failed.');
            abort(signal);
            return { record, bytes, entries: snapshot.entries, headHash: snapshot.headHash };
        });
    }
    protectManagedSource(sourcePath) {
        if (typeof sourcePath !== 'string') return;
        // Local aliases/junctions must not turn the journal's own mutable head into an "original".
        const candidate = path.resolve(sourcePath);
        if (inside(this.root, candidate)) throw new Error('Managed evidence storage cannot be registered as an original or derivative input.');
        try {
            const realSource = fs.realpathSync.native(candidate);
            const realRoot = fs.realpathSync.native(this.root);
            if (inside(realRoot, realSource)) throw new Error('Managed evidence storage cannot be registered through a filesystem alias.');
        }
        catch (error) {
            if (!['ENOENT', 'ENOTDIR'].includes(error.code)) throw error;
        }
    }
    prepareCommit(kind, data, snapshot) {
        if (snapshot.count >= MAX_ENTRIES) throw new Error('Evidence journal entry limit reached; export before starting another session.');
        const body = { schemaVersion: SCHEMA, sessionHash: this.sessionHash, id: randomUUID(), sequence: snapshot.count + 1,
            previousHash: snapshot.headHash, createdAt: new Date().toISOString(), kind, data: clone(data) };
        const record = { ...body, hash: sha256(canonical(body)) };
        const bytes = `${canonical(record)}\n`;
        if (Buffer.byteLength(bytes) > MAX_RECORD) throw new Error('Evidence record exceeds the size limit.');
        const currentBytes = snapshot.entries.reduce((sum, e) => sum + Buffer.byteLength(canonical(e)) + 1, 0);
        if (currentBytes + Buffer.byteLength(bytes) > MAX_CHAIN_BYTES) throw new Error('Evidence journal size limit reached.');
        return { record, bytes, file: path.join(this.root, 'records', `${String(record.sequence).padStart(8, '0')}-${record.id}.json`) };
    }
    commitPrepared({ record, bytes, file }) {
        writeExclusive(file, bytes);
        const head = { schemaVersion: SCHEMA, sessionHash: this.sessionHash, count: record.sequence, hash: record.hash };
        const tmp = path.join(this.root, `.head-${randomUUID()}.tmp`);
        writeExclusive(tmp, canonical(head));
        // 替换 HEAD 瞬时失败时，记录文件已落盘而 HEAD 还是旧计数：下次任何读写都会判“HEAD 与记录不一致”而拒绝，
        // recover() 只处理残留锁、修不了。所以瞬时错误要重试；真·持续失败仍按原设计抛出、保留现场，不自动删任何东西。
        renameSyncRetry(tmp, path.join(this.root, 'head.json'));
        // Reopen every record and artifact before announcing a successful commit.
        const reopened = this.readUnlocked();
        if (reopened.headHash !== record.hash) throw new Error('Evidence commit could not be verified.');
        return record;
    }
    commit(kind, data, snapshot) { return this.commitPrepared(this.prepareCommit(kind, data, snapshot)); }
    async appendInspection(record, { signal } = {}) {
        const data = clone(record);
        validateInspection(data);
        this.protectManagedSource(data.source.path);
        return this.locked(true, signal, () => this.commit('inspection', data, this.readUnlocked()));
    }
    async appendConclusion({ category, text, references = [] }, { signal } = {}) {
        const data = clone({ category, text, references, status: category === 'hypothesis' ? 'unverified' : 'recorded-with-citations',
            limitation: 'Citation structure is checked; semantic interpretation is not independently confirmed by the journal.' });
        return this.locked(true, signal, () => {
            const snapshot = this.readUnlocked(); validateConclusion(data, snapshot.entries);
            return this.commit('conclusion', data, snapshot);
        });
    }
    async appendDerived(data, options = {}) {
        if (data?.tool?.name === HUMAN_OCR_TOOL) throw new Error('OCR human correction is reserved for the desktop review service.');
        return this.#appendDerived(data, options, false);
    }
    async appendOcrCorrection(data, options = {}) {
        if (data?.tool?.name !== HUMAN_OCR_TOOL) throw new Error('Invalid OCR human correction tool.');
        return this.#appendDerived(data, options, true);
    }
    async #appendDerived({ bytes, filename, parents, origin, tool }, { signal, expectedHeadHash } = {}, humanOcr) {
        if (!Buffer.isBuffer(bytes) || bytes.length > MAX_DERIVED_BYTES) throw new Error('Derived artifact must be a bounded byte buffer.');
        requiredText(filename, 'Derived filename', 1024);
        requiredText(tool?.name, 'Derivation tool name', 512);
        requiredText(tool?.version, 'Derivation tool version', 512);
        if (!tool.parameters || typeof tool.parameters !== 'object') throw new Error('Derivation parameters are required.');
        this.protectManagedSource(origin?.path);
        const copy = Buffer.from(bytes);
        return this.locked(true, signal, () => {
            const snapshot = this.readUnlocked(); validateParents(parents, snapshot.entries);
            if (expectedHeadHash !== undefined && expectedHeadHash !== snapshot.headHash) throw new Error('Evidence changed while this revision was being prepared; reload before saving.');
            const blob = `${randomUUID()}.bin`;
            const data = clone({ filename: path.basename(filename), parents, origin: origin ?? {}, tool, ...(humanOcr ? { reviewOrigin: 'desktop-user' } : {}), blob, size: copy.length,
                sha256: sha256(copy), original: false, timezone: 'UTC' });
            const storedSize = snapshot.entries.filter(e => e.kind === 'derived').reduce((total, e) => total + e.data.size, 0);
            if (storedSize + copy.length > MAX_STORED_DERIVED_BYTES) throw new Error('Stored derived artifact size limit reached.');
            const prepared = this.prepareCommit('derived', data, snapshot);
            // A caller supplies an already-produced derivative. Never write back to its origin path.
            const blobPath = path.join(this.root, 'derived', blob);
            try {
                writeExclusive(blobPath, copy);
                return this.commitPrepared(prepared);
            }
            catch (error) {
                // If a record exists, retain its blob for diagnosis/recovery. Otherwise it is only our uncommitted file.
                if (!fs.existsSync(prepared.file) && fs.existsSync(blobPath)) fs.unlinkSync(blobPath);
                throw error;
            }
        });
    }
    async exportVerified({ signal } = {}) {
        return this.locked(true, signal, () => {
            const snapshot = this.readUnlocked();
            const bundle = { schemaVersion: 'solo-evidence-export/v1', exportedAt: new Date().toISOString(), timezone: 'UTC',
                sessionHash: this.sessionHash, count: snapshot.count, headHash: snapshot.headHash, records: snapshot.entries,
                verification: { chainAndDerivedBytes: true, sourceBytesIncluded: false, derivedBytesIncluded: false,
                    originalFilesRechecked: false, limitation: 'Original-file integrity reflects recorded analysis time. This export contains metadata and citations, not original or derived bytes; it is not an external signature or proof of semantic conclusions.' } };
            const file = path.join(this.root, 'exports', `evidence-${randomUUID()}.json`);
            const bytes = Buffer.from(`${canonical(bundle)}\n`);
            writeExclusive(file, bytes);
            const actual = fs.readFileSync(file);
            if (!actual.equals(bytes) || JSON.parse(actual).headHash !== snapshot.headHash) throw new Error('Evidence export reopen verification failed.');
            return { path: file, sha256: sha256(actual), count: snapshot.count, headHash: snapshot.headHash, verified: true };
        });
    }
}
