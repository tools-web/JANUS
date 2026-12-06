import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { renameSyncRetry } from './fsretry.js';

const HASH = /^[a-f0-9]{64}$/;
const UUID = /^[a-f0-9-]{36}$/;
const MAX_TREE = 256 * 1024 * 1024;
const MAX_ENTRIES = 10000;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const canonical = value => JSON.stringify(value);
const inside = (root, target) => { const r = path.relative(root, target); return r !== '' && !r.startsWith('..' + path.sep) && r !== '..' && !path.isAbsolute(r); };
function safeRelative(name) {
    if (typeof name !== 'string' || !name || name.includes('\\') || name.includes('\0') || name.includes(':')
        || name.startsWith('/') || name.split('/').some(p => !p || p === '.' || p === '..')) throw new Error('Unsafe patch path');
    return name;
}
function at(root, relative) {
    safeRelative(relative);
    const result = path.resolve(root, ...relative.split('/'));
    if (!inside(root, result)) throw new Error('Path is outside the transaction copy');
    return result;
}
function plainDir(dir) {
    const stat = fs.lstatSync(dir);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Directories must be real directories, not links: ' + dir);
}
function regular(file) {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Only regular files are supported: ' + file);
    return stat;
}
export function awdpTree(directory) {
    const root = path.resolve(directory);
    plainDir(root);
    const entries = [];
    let bytes = 0;
    function walk(dir, prefix = '') {
        for (const name of fs.readdirSync(dir).sort()) {
            const rel = safeRelative(prefix ? prefix + '/' + name : name);
            const abs = at(root, rel);
            const stat = fs.lstatSync(abs);
            if (++walk.count > MAX_ENTRIES) throw new Error('Project exceeds 10000 entries');
            if (stat.isSymbolicLink()) throw new Error('Project links are not accepted: ' + rel);
            if (stat.isDirectory()) {
                entries.push({ path: rel, type: 'directory', mode: stat.mode & 0o777 });
                walk(abs, rel);
            } else if (stat.isFile()) {
                bytes += stat.size;
                if (bytes > MAX_TREE) throw new Error('Project exceeds 256 MiB');
                const data = fs.readFileSync(abs);
                const after = regular(abs);
                if (after.size !== data.length || stat.size !== data.length || after.mtimeMs !== stat.mtimeMs || after.ino !== stat.ino)
                    throw new Error('Project changed while being read: ' + rel);
                entries.push({ path: rel, type: 'file', mode: stat.mode & 0o777, size: data.length, sha256: hash(data) });
            } else throw new Error('Special files are not accepted: ' + rel);
        }
    }
    walk.count = 0;
    walk(root);
    entries.sort((a, b) => a.path.localeCompare(b.path, 'en'));
    return { entries, bytes, sha256: hash(canonical(entries)) };
}
function copyTree(source, destination, expected = awdpTree(source)) {
    if (fs.existsSync(destination)) throw new Error('Copy destination already exists');
    fs.mkdirSync(destination, { recursive: false });
    for (const item of [...expected.entries].sort((a,b) => a.path.length - b.path.length)) {
        const out = at(destination, item.path);
        if (item.type === 'directory') fs.mkdirSync(out);
        else {
            fs.mkdirSync(path.dirname(out), { recursive: true });
            fs.copyFileSync(at(source, item.path), out, fs.constants.COPYFILE_EXCL);
        }
        fs.chmodSync(out, item.mode);
    }
    const result = awdpTree(destination);
    if (result.sha256 !== expected.sha256 || awdpTree(source).sha256 !== expected.sha256) throw new Error('Copy hash mismatch or source changed');
    return result;
}
function restoreTree(target, baseline) {
    const current = awdpTree(target);
    const original = awdpTree(baseline);
    const want = new Map(original.entries.map(e => [e.path, e]));
    for (const item of [...current.entries].sort((a,b) => b.path.length - a.path.length)) {
        const kept = want.get(item.path);
        if (kept?.type === item.type) continue;
        const file = at(target, item.path);
        if (item.type === 'directory') fs.rmdirSync(file);
        else fs.unlinkSync(file);
    }
    for (const item of [...original.entries].sort((a,b) => a.path.length - b.path.length)) {
        const file = at(target, item.path);
        if (item.type === 'directory') fs.mkdirSync(file, { recursive: true });
        else {
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.copyFileSync(at(baseline, item.path), file);
        }
        fs.chmodSync(file, item.mode);
    }
    if (awdpTree(target).sha256 !== original.sha256) throw new Error('Rollback copy hash mismatch');
    return original;
}
function validateChecks(checks) {
    if (!Array.isArray(checks) || !checks.length || checks.length > 8) throw new Error('Provide 1–8 explicit local functional checks');
    return checks.map((c, index) => {
        if (!c || !Array.isArray(c.argv) || !c.argv.length || c.argv.length > 64
            || c.argv.some(a => typeof a !== 'string' || a.length > 8192 || a.includes('\0'))
            || !path.isAbsolute(c.argv[0])) throw new Error('Each check needs an absolute executable and an argv array');
        if (/^(?:cmd|powershell|pwsh|bash|sh|zsh|fish)(?:\.exe)?$/i.test(path.basename(c.argv[0])))
            throw new Error('Shell interpreters are not accepted; provide the actual checker executable and arguments');
        regular(c.argv[0]);
        if (c.protectedFiles != null && (!Array.isArray(c.protectedFiles) || c.protectedFiles.length > 64)) throw new Error('protectedFiles must be a bounded list');
        for (const file of c.protectedFiles ?? []) safeRelative(file);
        return { name: String(c.name || 'check-' + (index + 1)).slice(0, 100), argv: [...c.argv], protectedFiles: c.protectedFiles ?? [],
            timeoutMs: Math.max(20, Math.min(120000, Number(c.timeoutMs) || 60000)),
            maxOutputBytes: Math.max(256, Math.min(1024 * 1024, Number(c.maxOutputBytes) || 1024 * 1024)) };
    });
}
function bindChecks(checks, source) {
    return checks.map(check => {
        const protectedFiles = new Set(check.protectedFiles);
        const externalFiles = [];
        for (const arg of check.argv.slice(1)) {
            const value = /^--[^=]+=/.test(arg) ? arg.slice(arg.indexOf('=') + 1) : arg;
            const file = path.resolve(source, value);
            let stat; try { stat = fs.lstatSync(file); } catch { continue; }
            if (!stat.isFile()) continue;
            regular(file);
            if (inside(source, file)) {
                if (path.isAbsolute(value)) throw new Error('Checker inputs inside source must use relative paths so checks run on the copy');
                protectedFiles.add(path.relative(source, file).split(path.sep).join('/'));
            } else externalFiles.push({ path: fs.realpathSync(file), sha256: hash(fs.readFileSync(file)) });
        }
        return { executable: { path: check.argv[0], sha256: hash(fs.readFileSync(check.argv[0])) },
            localFiles: [...protectedFiles].map(relative => { const file = at(source, relative); regular(file); return { path: relative, sha256: hash(fs.readFileSync(file)) }; }), externalFiles };
    });
}
function verifyCheckBindings(bindings, cwd) {
    if (!Array.isArray(bindings)) throw new Error('Checker identities are missing; prepare a new transaction');
    for (const binding of bindings) for (const item of [binding.executable, ...binding.externalFiles,
        ...binding.localFiles.map(file => ({ ...file, path: at(cwd, file.path) }))]) {
        regular(item.path);
        if (hash(fs.readFileSync(item.path)) !== item.sha256) throw new Error('Checker executable or protected input changed: ' + item.path);
    }
}
async function command(check, cwd, signal) {
    signal?.throwIfAborted();
    const startedAt = new Date().toISOString();
    return new Promise(resolve => {
        let child, timer, cause = null, size = 0, out = [], err = [], settled = false, streamError;
        const finish = (code, exitSignal, error) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            signal?.removeEventListener('abort', onAbort);
            const stdout = Buffer.concat(out), stderr = Buffer.concat(err);
            resolve({ name: check.name, argv: check.argv, cwd, startedAt, finishedAt: new Date().toISOString(),
                code, signal: exitSignal, reason: cause, error: error?.message ?? streamError?.message ?? null,
                stdout: stdout.toString('utf8'), stderr: stderr.toString('utf8'),
                stdoutBase64: stdout.toString('base64'), stderrBase64: stderr.toString('base64'),
                passed: code === 0 && !cause && !error && !streamError });
        };
        const stop = reason => {
            if (cause) return;
            cause = reason;
            if (!child?.pid) return;
            if (process.platform === 'win32') {
                const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, shell: false, stdio: 'ignore' });
                killer.on('error', () => child.kill());
                killer.on('exit', code => { if (code !== 0) child.kill(); });
                const fallback = setTimeout(() => child.kill(), 1000);
                fallback.unref();
                child.once('close', () => clearTimeout(fallback));
            } else {
                try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
            }
        };
        const onAbort = () => stop('cancelled');
        const collect = (list, chunk) => {
            const data = Buffer.from(chunk);
            const remaining = Math.max(0, check.maxOutputBytes - size);
            list.push(data.subarray(0, remaining));
            size += data.length;
            if (size > check.maxOutputBytes) stop('output_limit');
        };
        try {
            if (process.platform === 'win32' && cwd.length >= 260) {
                cause = 'working_directory_too_long';
                finish(null, null, new Error('The checker working directory exceeds the Windows process limit. Use a shorter Solo data directory; no check was started.'));
                return;
            }
            child = spawn(check.argv[0], check.argv.slice(1), { cwd, shell: false, windowsHide: true,
                detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
            child.stdout.on('data', b => collect(out, b));
            child.stderr.on('data', b => collect(err, b));
            for (const stream of [child.stdout, child.stderr]) stream.on('error', error => {
                streamError = error; stop('pipe_error');
            });
            child.on('error', e => finish(null, null, e));
            child.on('close', (code, sig) => finish(code, sig));
            timer = setTimeout(() => stop('timeout'), check.timeoutMs);
            signal?.addEventListener('abort', onAbort, { once: true });
            if (signal?.aborted) onAbort();
        } catch (error) { finish(null, null, error); }
    });
}
function tarString(buffer, offset, length, value) {
    const bytes = Buffer.from(value);
    if (bytes.length > length) throw new Error('Patch path does not fit the USTAR format');
    bytes.copy(buffer, offset);
}
function tarOctal(buffer, offset, length, value) { tarString(buffer, offset, length, value.toString(8).padStart(length - 1, '0') + '\0'); }
function tarEntry(name, bytes) {
    let leaf = name, prefix = '';
    if (Buffer.byteLength(name) > 100) {
        const parts = name.split('/');
        for (let i = 1; i < parts.length; i++) {
            const p = parts.slice(0, i).join('/'), l = parts.slice(i).join('/');
            if (Buffer.byteLength(p) <= 155 && Buffer.byteLength(l) <= 100) { prefix = p; leaf = l; break; }
        }
        if (!prefix) throw new Error('Patch path exceeds the supported USTAR limit');
    }
    const header = Buffer.alloc(512);
    tarString(header, 0, 100, leaf); tarOctal(header, 100, 8, 0o644);
    tarOctal(header, 108, 8, 0); tarOctal(header, 116, 8, 0);
    tarOctal(header, 124, 12, bytes.length); tarOctal(header, 136, 12, 0);
    header.fill(32, 148, 156); header[156] = 48;
    tarString(header, 257, 6, 'ustar\0'); tarString(header, 263, 2, '00'); tarString(header, 345, 155, prefix);
    const sum = [...header].reduce((n,b) => n + b, 0);
    tarString(header, 148, 8, sum.toString(8).padStart(6, '0') + '\0 ');
    return Buffer.concat([header, bytes, Buffer.alloc((512 - bytes.length % 512) % 512)]);
}
export function buildAwdpArchive(baselineDir, candidateDir) {
    const baseline = awdpTree(baselineDir), candidate = awdpTree(candidateDir);
    const old = new Map(baseline.entries.map(e => [e.path, e]));
    const changes = candidate.entries.filter(e => canonical(old.get(e.path)) !== canonical(e));
    const kept = new Set(candidate.entries.map(e => e.path));
    const deletions = baseline.entries.filter(e => !kept.has(e.path)).map(e => e.path);
    if (!changes.length && !deletions.length) throw new Error('Candidate has no patch changes');
    const manifest = { schema: 'solo-awdp-patch/v1', baselineSha256: baseline.sha256, candidateSha256: candidate.sha256, changes, deletions };
    const chunks = [tarEntry('.solo-patch.json', Buffer.from(canonical(manifest)))];
    for (const change of changes) if (change.type === 'file') chunks.push(tarEntry('files/' + change.path, fs.readFileSync(at(candidateDir, change.path))));
    chunks.push(Buffer.alloc(1024));
    const bytes = zlib.gzipSync(Buffer.concat(chunks), { level: 9 });
    if (awdpTree(candidateDir).sha256 !== candidate.sha256 || awdpTree(baselineDir).sha256 !== baseline.sha256) throw new Error('Tree changed during packaging');
    return { bytes, manifest, sha256: hash(bytes) };
}
export function readAwdpArchive(bytes) {
    const raw = zlib.gunzipSync(bytes, { maxOutputLength: MAX_TREE + 16 * 1024 * 1024 });
    const files = new Map();
    for (let offset = 0; offset + 512 <= raw.length;) {
        const header = raw.subarray(offset, offset + 512);
        if (header.every(b => b === 0)) break;
        const string = (at, length) => header.subarray(at, at + length).toString('utf8').replace(/\0.*$/s, '');
        const sum = Number.parseInt(string(148, 8).trim(), 8);
        const check = Buffer.from(header); check.fill(32, 148, 156);
        if ([...check].reduce((n,b) => n+b, 0) !== sum || header[156] !== 48 || string(257, 6) !== 'ustar') throw new Error('Invalid patch archive header');
        const name = safeRelative([string(345, 155), string(0, 100)].filter(Boolean).join('/'));
        const size = Number.parseInt(string(124, 12).trim(), 8);
        if (!Number.isSafeInteger(size) || size < 0 || offset + 512 + size > raw.length || files.has(name)) throw new Error('Invalid or duplicate patch archive entry');
        files.set(name, raw.subarray(offset + 512, offset + 512 + size));
        offset += 512 + Math.ceil(size / 512) * 512;
        if (files.size > MAX_ENTRIES + 1) throw new Error('Too many patch archive entries');
    }
    const manifest = JSON.parse(files.get('.solo-patch.json')?.toString('utf8') ?? 'null');
    if (manifest?.schema !== 'solo-awdp-patch/v1' || !HASH.test(manifest.baselineSha256) || !HASH.test(manifest.candidateSha256)
        || !Array.isArray(manifest.changes) || !Array.isArray(manifest.deletions)) throw new Error('Invalid patch manifest');
    const seen = new Set();
    for (const e of manifest.changes) {
        safeRelative(e.path);
        if (seen.has(e.path) || !['file','directory'].includes(e.type) || !Number.isInteger(e.mode) || e.mode < 0 || e.mode > 0o777) throw new Error('Invalid patch change');
        seen.add(e.path);
        if (e.type === 'file') {
            const data = files.get('files/' + e.path);
            if (!data || data.length !== e.size || hash(data) !== e.sha256) throw new Error('Patch file hash mismatch');
        }
    }
    for (const name of manifest.deletions) { safeRelative(name); if (seen.has(name)) throw new Error('Ambiguous patch deletion'); seen.add(name); }
    if (files.size !== 1 + manifest.changes.filter(e => e.type === 'file').length) throw new Error('Unlisted files in patch archive');
    return { manifest, files };
}
export function applyAwdpArchive(bytes, targetCopy) {
    const { manifest, files } = readAwdpArchive(bytes);
    const before = awdpTree(targetCopy);
    if (before.sha256 !== manifest.baselineSha256) throw new Error('Patch target is not the recorded baseline copy');
    const changed = new Map(manifest.changes.map(e => [e.path, e]));
    const removed = new Set(manifest.deletions);
    for (const e of [...before.entries].sort((a,b) => b.path.length - a.path.length)) {
        if (!removed.has(e.path) && (!changed.has(e.path) || changed.get(e.path).type === e.type)) continue;
        if (e.type === 'directory') fs.rmdirSync(at(targetCopy,e.path)); else fs.unlinkSync(at(targetCopy,e.path));
    }
    for (const e of [...manifest.changes].sort((a,b) => a.path.length-b.path.length)) {
        const target = at(targetCopy,e.path);
        if (e.type === 'directory') fs.mkdirSync(target,{recursive:true});
        else { fs.mkdirSync(path.dirname(target),{recursive:true}); fs.writeFileSync(target, files.get('files/'+e.path)); }
        fs.chmodSync(target,e.mode);
    }
    const after = awdpTree(targetCopy);
    if (after.sha256 !== manifest.candidateSha256) throw new Error('Reopened patch does not reconstruct candidate');
    return after;
}

/** Local copies and explicitly approved checker argv. This is not a process/network sandbox. */
export class AwdpTransactions {
    constructor({ baseDir, sessionId = 'local' } = {}) {
        if (!path.isAbsolute(baseDir ?? '')) throw new Error('A trusted absolute application baseDir is required');
        // 128-bit session key leaves room for Windows checker working directories.
        this.root = path.join(path.resolve(baseDir),'awdp',hash(String(sessionId)).slice(0,32));
    }
    dir(id) { if (!UUID.test(id ?? '')) throw new Error('Invalid AWDP transaction ID'); return path.join(this.root,id); }
    initialize() {
        fs.mkdirSync(this.root,{recursive:true});
        for (let p=this.root; p!==path.dirname(p); p=path.dirname(p)) plainDir(p);
    }
    load(id) {
        for (let p=this.root; p!==path.dirname(p); p=path.dirname(p)) plainDir(p);
        const dir=this.dir(id); plainDir(dir);
        const file=path.join(dir,'state.json'); const st=regular(file);
        if (st.size>16*1024*1024) throw new Error('Oversized AWDP state');
        const s=JSON.parse(fs.readFileSync(file,'utf8'));
        if (s.schema!=='solo-awdp-transaction/v1'||s.id!==id||!HASH.test(s.originalSha256)||!path.isAbsolute(s.sourceDir)) throw new Error('Invalid AWDP transaction state');
        s.baselineDir=path.join(dir,'baseline');
        s.candidateDir=fs.existsSync(path.join(dir,'candidate')) ? path.join(dir,'candidate') : null;
        return s;
    }
    save(s) {
        const dir=this.dir(s.id), temp=path.join(dir,'state-'+randomUUID()+'.tmp');
        fs.writeFileSync(temp, JSON.stringify(s,null,2),{flag:'wx'});
        renameSyncRetry(temp,path.join(dir,'state.json')); // Windows 上 state.json 被别的进程开着读时会瞬时 EPERM
    }
    async locked(id, action) {
        this.initialize();
        plainDir(this.dir(id));
        const lock=path.join(this.dir(id),'.operation.lock');
        const fd=fs.openSync(lock,'wx');
        try { fs.writeFileSync(fd,String(process.pid)); return await action(); }
        finally { fs.closeSync(fd); fs.unlinkSync(lock); }
    }
    assertCurrent(s) {
        if (!Number.isFinite(Date.parse(s.expiresAt)) || Date.now()>=Date.parse(s.expiresAt)) throw new Error('Local task authorization expired; create a new explicitly authorized transaction');
        if (awdpTree(s.sourceDir).sha256!==s.originalSha256 || awdpTree(s.baselineDir).sha256!==s.originalSha256)
            throw new Error('Original project or preserved baseline changed; refusing this operation');
    }
    assertArchiveCurrent(s) {
        if (!s.archive) throw new Error('No verified archive exists');
        const expectedPath = path.join(this.dir(s.id), 'patch-' + s.archive.sha256 + '.tar.gz');
        if (!HASH.test(s.archive.sha256) || s.archive.path !== expectedPath) throw new Error('Invalid archive identity');
        regular(expectedPath);
        const bytes = fs.readFileSync(expectedPath);
        if (hash(bytes) !== s.archive.sha256) throw new Error('Archive changed after verification');
        const reopened = readAwdpArchive(bytes);
        if (canonical(reopened.manifest) !== canonical(s.archive.manifest)) throw new Error('Archive manifest changed after verification');
        return s.archive.sha256;
    }
    async checks(s, cwd, phase, signal) {
        const before=awdpTree(cwd).sha256;
        verifyCheckBindings(s.checkBindings, cwd);
        const records=[];
        for (const check of validateChecks(s.checks)) {
            const result=await command(check,cwd,signal);
            records.push(result);
            if (!result.passed) break;
        }
        const after=awdpTree(cwd).sha256;
        verifyCheckBindings(s.checkBindings, cwd);
        const report={phase, treeSha256:before, treeUnchanged:before===after, passed:records.length===s.checks.length && records.every(r=>r.passed) && before===after, commands:records};
        const file=path.join(this.dir(s.id),phase+'-'+randomUUID()+'.json');
        fs.writeFileSync(file,JSON.stringify(report,null,2),{flag:'wx'});
        const reopened=JSON.parse(fs.readFileSync(file,'utf8'));
        if (canonical(reopened)!==canonical(report)) throw new Error('Check log failed to reopen');
        return {...report,reportPath:file};
    }
    async prepare({sourceDir,checks,scope,expiresAt,signal}={}) {
        signal?.throwIfAborted();
        if (typeof sourceDir !== 'string' || !path.isAbsolute(sourceDir)) throw new Error('An explicit absolute sourceDir is required');
        if (typeof scope!=='string'||!scope.trim()||scope.length>2000) throw new Error('Describe the explicit local authorized task scope');
        if (!Number.isFinite(Date.parse(expiresAt)) || Date.parse(expiresAt)<=Date.now() || Date.parse(expiresAt)>Date.now()+7*24*3600*1000)
            throw new Error('Local scope expiresAt must be within the next seven days');
        const source=fs.realpathSync(path.resolve(sourceDir ?? ''));
        plainDir(source);
        this.initialize();
        if (source===this.root || inside(source,this.root) || inside(this.root,source)) throw new Error('Source and transaction storage must be separate');
        const fixed=validateChecks(checks);
        const original=awdpTree(source), id=randomUUID(), dir=this.dir(id);
        fs.mkdirSync(dir);
        const s={schema:'solo-awdp-transaction/v1',id,sourceDir:source,scope,expiresAt:new Date(expiresAt).toISOString(),
            originalSha256:original.sha256,checks:fixed,checkBindings:bindChecks(fixed,source),status:'initializing',baselineDir:path.join(dir,'baseline'),candidateDir:null,createdAt:new Date().toISOString()};
        copyTree(source,s.baselineDir,original);
        const checker=path.join(dir,'baseline-check');
        copyTree(s.baselineDir,checker,original);
        this.save(s);
        return this.locked(id,async()=>{
            s.baseline=await this.checks(s,checker,'baseline',signal);
            this.assertCurrent(s);
            if (!s.baseline.passed) { s.status='baseline_failed'; this.save(s); return s; }
            s.candidateDir=path.join(dir,'candidate');
            copyTree(s.baselineDir,s.candidateDir,original);
            s.status='prepared'; this.save(s); return s;
        });
    }
    status(id) {
        const s = this.load(id);
        // Saved success is not current success after files have changed.
        try {
            this.assertCurrent(s);
            const candidate = s.candidateDir ? awdpTree(s.candidateDir).sha256 : null;
            const archive = s.archive ? this.assertArchiveCurrent(s) : null;
            if (s.verification?.passed && candidate !== s.verification.treeSha256)
                throw new Error('Candidate changed after verification');
            if (s.archive && archive !== s.archive.sha256) throw new Error('Archive changed after verification');
            return { ...s, current: { originalUnchanged: true, candidateSha256: candidate, archiveSha256: archive } };
        } catch (error) {
            return { ...s, recordedStatus: s.status, status: 'stale', current: { error: error.message } };
        }
    }
    async verify(id,{signal}={}) {
        return this.locked(id,async()=>{
            const s=this.load(id); this.assertCurrent(s);
            if (!s.baseline?.passed || !s.candidateDir) throw new Error('Healthy baseline is required before candidate verification');
            s.verification=await this.checks(s,s.candidateDir,'modified',signal);
            this.assertCurrent(s);
            s.archive=null; s.rollback=null;
            s.status=s.verification.passed?'verified':'verification_failed'; this.save(s); return s;
        });
    }
    async package(id,{signal}={}) {
        signal?.throwIfAborted();
        return this.locked(id,async()=>{
            const s=this.load(id); this.assertCurrent(s);
            if (!s.verification?.passed || !s.verification.treeUnchanged || awdpTree(s.candidateDir).sha256!==s.verification.treeSha256)
                throw new Error('A successful check on the unchanged candidate is required before packaging');
            const made=buildAwdpArchive(s.baselineDir,s.candidateDir);
            const file=path.join(this.dir(id),'patch-'+made.sha256+'.tar.gz');
            if (!fs.existsSync(file)) fs.writeFileSync(file,made.bytes,{flag:'wx'});
            regular(file);
            const reopened=fs.readFileSync(file);
            if (hash(reopened)!==made.sha256) throw new Error('Published archive bytes changed');
            const copy=path.join(this.dir(id),'archive-check-'+randomUUID());
            copyTree(s.baselineDir,copy);
            const applied=applyAwdpArchive(reopened,copy);
            this.assertCurrent(s);
            if (awdpTree(s.candidateDir).sha256!==made.manifest.candidateSha256) throw new Error('Candidate changed during archive verification');
            s.archive={path:file,sha256:made.sha256,size:reopened.length,manifest:made.manifest,reopened:true,reconstructedSha256:applied.sha256};
            s.status=s.rollback?.passed&&s.rollback.candidateSha256===made.manifest.candidateSha256?'ready':'packaged_pending_rollback';
            this.save(s); return s;
        });
    }
    async rollback(id,{signal}={}) {
        signal?.throwIfAborted();
        return this.locked(id,async()=>{
            const s=this.load(id); this.assertCurrent(s);
            if (!s.candidateDir) throw new Error('No candidate exists for a rollback rehearsal');
            if (s.archive) this.assertArchiveCurrent(s);
            const candidate=awdpTree(s.candidateDir), copy=path.join(this.dir(id),'rollback-check-'+randomUUID());
            copyTree(s.candidateDir,copy,candidate);
            restoreTree(copy,s.baselineDir);
            const checks=await this.checks(s,copy,'rollback',signal);
            this.assertCurrent(s);
            const restored=awdpTree(copy).sha256;
            if (awdpTree(s.candidateDir).sha256!==candidate.sha256) throw new Error('Candidate changed during rollback rehearsal');
            s.rollback={...checks,candidateSha256:candidate.sha256,restoredSha256:restored,copyDir:copy,
                passed:checks.passed&&restored===s.originalSha256};
            if (s.archive) this.assertArchiveCurrent(s);
            s.status=s.rollback.passed?(s.archive?.manifest.candidateSha256===candidate.sha256&&s.verification?.passed?'ready':'rollback_verified'):'rollback_failed';
            this.save(s); return s;
        });
    }
}

