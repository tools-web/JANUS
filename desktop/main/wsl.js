import { spawn as nodeSpawn } from 'node:child_process';

export const WSL_ANALYZERS = Object.freeze(['auto', 'inspect', 'file', 'strings', 'archive']);

// This reviewed helper never evaluates file contents, extracts members, installs tools,
// or opens a shell. Its only external commands are fixed file/strings argument arrays.
export const WSL_HELPER_SCRIPT = String.raw`import hashlib, json, mimetypes, os, shutil, signal, stat, struct, subprocess, sys, tarfile, threading, time, zipfile
MAX_FILE = 2147483648
MAX_ARCHIVE = 134217728
MAX_OUTPUT = 16384
MAX_MEMBERS = 200
deadline = time.monotonic() + 50
running = set()
def stop_child(child):
    if child.poll() is None:
        try: child.kill()
        except ProcessLookupError: pass
    try: child.wait(timeout=2)
    except subprocess.TimeoutExpired: pass
def cancel(signum, frame):
    for child in list(running): stop_child(child)
    raise InterruptedError("WSL analysis cancelled")
signal.signal(signal.SIGTERM, cancel)
signal.signal(signal.SIGINT, cancel)
def budget():
    if time.monotonic() > deadline: raise TimeoutError("WSL helper deadline exceeded")
def command(argv, timeout=8):
    budget()
    child = subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, shell=False, cwd="/" if os.name == "posix" else None)
    running.add(child)
    chunks = []
    size = [0]
    overflow = threading.Event()
    def drain():
        while True:
            block = child.stdout.read(4096)
            if not block: return
            room = MAX_OUTPUT - size[0]
            if room > 0:
                chunks.append(block[:room])
                size[0] += min(room, len(block))
            if len(block) > room:
                overflow.set()
                return
    reader = threading.Thread(target=drain, daemon=True)
    reader.start()
    expires = min(deadline, time.monotonic() + timeout)
    timed_out = False
    try:
        while child.poll() is None:
            if overflow.is_set(): break
            if time.monotonic() > expires:
                timed_out = True
                break
            time.sleep(.01)
        if overflow.is_set() or timed_out: stop_child(child)
        reader.join(timeout=2)
        if overflow.is_set(): stop_child(child)
        return {"argv": argv, "exitCode": child.poll(), "stdout": b"".join(chunks).decode("utf-8", "replace"), "truncated": overflow.is_set(), "timedOut": timed_out}
    finally:
        stop_child(child)
        running.discard(child)
        reader.join(timeout=2)
        child.stdout.close()
def tool_info(name):
    executable = shutil.which(name)
    if not executable: return {"available": False, "tool": name, "reason": "Missing Ubuntu tool: " + name + "; no package was installed"}
    try:
        probe = command([executable, "--version"], 3)
        ok = probe["exitCode"] == 0 and not probe["timedOut"]
        return {"available": ok, "tool": name, "executable": executable, "version": probe["stdout"].splitlines()[0][:256] if probe["stdout"] else "", "reason": "" if ok else "Tool version probe failed", "probe": probe}
    except OSError as error:
        return {"available": False, "tool": name, "executable": executable, "reason": str(error)}
def snapshot(p):
    budget()
    s = os.stat(p)
    if not stat.S_ISREG(s.st_mode): raise ValueError("Only regular files support read-only analysis")
    if s.st_size > MAX_FILE: raise ValueError("File exceeds the 2 GiB analysis limit")
    digest = hashlib.sha256()
    sample = b""
    with open(p, "rb") as f:
        while True:
            budget()
            block = f.read(1048576)
            if not block: break
            if not sample: sample = block[:65536]
            digest.update(block)
    end = os.stat(p)
    identity = lambda item: (item.st_dev, item.st_ino, item.st_size, item.st_mtime_ns, item.st_ctime_ns)
    if identity(s) != identity(end): raise ValueError("Source changed while hashing; analysis discarded")
    return {"sha256": digest.hexdigest(), "size": s.st_size, "modifiedNs": str(s.st_mtime_ns), "changedNs": str(s.st_ctime_ns), "device": s.st_dev, "inode": s.st_ino}, sample
def classify(sample):
    for magic, kind in [(b"%PDF-", "pdf"), (b"PK\x03\x04", "zip-based"), (b"PK\x05\x06", "zip-based"), (b"MZ", "windows-executable"), (b"\x7fELF", "elf"), (b"SQLite format 3\0", "sqlite"), (b"\x89PNG\r\n\x1a\n", "png"), (b"\xff\xd8\xff", "jpeg"), (b"\x1f\x8b", "gzip"), (b"BZh", "bzip2"), (b"\xfd7zXZ\0", "xz"), (b"7z\xbc\xaf\x27\x1c", "7z"), (b"Rar!", "rar"), (b"\xd4\xc3\xb2\xa1", "pcap"), (b"\xa1\xb2\xc3\xd4", "pcap")]:
        if sample.startswith(magic): return kind
    if sample[257:262] == b"ustar": return "tar"
    return "text" if b"\0" not in sample else "binary"
def archive_members(p, kind):
    if os.stat(p).st_size > MAX_ARCHIVE: raise ValueError("Archive listing is limited to 128 MiB input")
    members = []
    truncated = False
    if kind == "zip-based":
        # Bound the central directory before zipfile allocates its member table.
        with open(p, "rb") as f:
            f.seek(max(0, os.stat(p).st_size - 65557))
            tail = f.read(65557)
        pos = tail.rfind(b"PK\x05\x06")
        if pos < 0 or len(tail) - pos < 22: raise ValueError("Invalid ZIP directory")
        count = struct.unpack_from("<H", tail, pos + 10)[0]
        central_size = struct.unpack_from("<I", tail, pos + 12)[0]
        if count > 10000 or central_size > 4194304: raise ValueError("ZIP directory exceeds listing limits (ZIP64 is not supported)")
        with zipfile.ZipFile(p) as archive:
            for entry in archive.infolist():
                budget()
                if len(members) >= MAX_MEMBERS:
                    truncated = True
                    break
                members.append({"name": entry.filename[:1024], "size": entry.file_size, "compressedSize": entry.compress_size, "directory": entry.is_dir(), "encrypted": bool(entry.flag_bits & 1)})
    elif kind in ("tar", "gzip", "bzip2", "xz"):
        with tarfile.open(p, "r|*") as archive:
            for entry in archive:
                budget()
                if len(members) >= MAX_MEMBERS:
                    truncated = True
                    break
                members.append({"name": entry.name[:1024], "size": entry.size, "directory": entry.isdir(), "link": entry.issym() or entry.islnk()})
    else:
        return {"available": False, "status": "unsupported", "reason": "Built-in archive listing supports ZIP and TAR variants only; no extraction was attempted"}
    return {"available": True, "status": "ok", "tool": "python3.zipfile/tarfile", "version": sys.version.split()[0], "members": members, "truncated": truncated}
mode = sys.argv[1]
if mode == "discover":
    print(json.dumps({"available": True, "python": {"executable": sys.executable, "version": sys.version.split()[0]}, "analyzers": {"inspect": {"available": True, "tool": "python3.hashlib", "version": sys.version.split()[0]}, "file": tool_info("file"), "strings": tool_info("strings"), "archive": {"available": True, "tool": "python3.zipfile/tarfile", "version": sys.version.split()[0], "formats": ["zip", "tar", "tar.gz", "tar.bz2", "tar.xz"]}}, "limits": {"maxFileBytes": MAX_FILE, "maxArchiveBytes": MAX_ARCHIVE, "maxToolOutputBytes": MAX_OUTPUT, "maxArchiveMembers": MAX_MEMBERS}}, ensure_ascii=True))
else:
    if mode not in ("auto", "inspect", "file", "strings", "archive"): raise ValueError("Unsupported analyzer")
    p = sys.argv[2]
    before, sample = snapshot(p)
    kind = classify(sample)
    result = {"name": os.path.basename(p), "size": before["size"], "modified": int(before["modifiedNs"]) / 1000000000, "sha256": before["sha256"], "kind": kind, "mime": mimetypes.guess_type(p)[0], "preview": sample[:4096].decode("utf-8", "replace") if kind == "text" else "", "analyzer": mode, "analyses": []}
    selected = ["file"] if mode == "auto" else ([] if mode == "inspect" else [mode])
    if mode == "auto":
        if kind in ("zip-based", "tar", "gzip", "bzip2", "xz", "7z", "rar"): selected.append("archive")
        elif kind not in ("text", "png", "jpeg"): selected.append("strings")
    for analyzer in selected:
        budget()
        if analyzer == "archive":
            try: details = archive_members(p, kind)
            except (ValueError, OSError, tarfile.TarError, zipfile.BadZipFile) as error: details = {"available": True, "status": "error", "reason": str(error)}
        else:
            details = tool_info(analyzer)
            if details["available"]:
                argv = [details["executable"], "-b", "--", p] if analyzer == "file" else [details["executable"], "-a", "-n", "4", "--", p]
                details.update(command(argv))
                details["status"] = "timeout" if details["timedOut"] else ("truncated" if details["truncated"] else ("ok" if details["exitCode"] == 0 else "error"))
            else: details["status"] = "unavailable"
        result["analyses"].append(dict(details, analyzer=analyzer))
    after, ignored_sample = snapshot(p)
    if before != after: raise ValueError("Source changed during analysis; results discarded")
    result["integrity"] = {"unchanged": True, "before": before, "after": after}
    print(json.dumps(result, ensure_ascii=True))`;

export function windowsPathToWsl(input) {
    const value = String(input ?? '');
    if (value.includes('\0')) throw new Error('文件路径无效');
    const match = /^([a-z]):[\\/](.*)$/i.exec(value);
    if (!match) throw new Error('WSL 只支持带盘符的 Windows 绝对路径');
    const parts = match[2].split(/[\\/]+/).filter(Boolean);
    if (parts.some(part => part === '.' || part === '..')) throw new Error('文件路径不能包含相对目录段');
    return `/mnt/${match[1].toLowerCase()}/${parts.join('/')}`;
}

function decodeWslOutput(buffer) {
    const text = buffer.toString('utf8');
    return (text.includes('\0') ? buffer.toString('utf16le') : text).replace(/^\uFEFF/, '');
}

function abortError() {
    const error = new Error('WSL 分析已取消');
    error.name = 'AbortError';
    return error;
}

export function createWslBackend({ platform = process.platform, spawnImpl = nodeSpawn, timeoutMs = 15000, analysisTimeoutMs = 60000, maxOutputBytes = 256 * 1024, maxConcurrent = 2, maxQueued = 16 } = {}) {
    if (!Number.isInteger(maxConcurrent) || maxConcurrent < 1 || maxConcurrent > 8) throw new Error('WSL 并发上限必须为 1–8');
    if (!Number.isInteger(maxQueued) || maxQueued < 0 || maxQueued > 100) throw new Error('WSL 队列上限必须为 0–100');
    const active = new Map();
    const queue = [];
    let runningCount = 0;

    function run(args, { signal, timeout = timeoutMs, maxBytes = maxOutputBytes } = {}) {
        if (platform !== 'win32') throw new Error('WSL 后端仅在 Windows 上可用');
        if (signal?.aborted) return Promise.reject(abortError());
        return new Promise((resolve, reject) => {
            const child = spawnImpl('wsl.exe', args, { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
            const stdout = [];
            const stderr = [];
            let total = 0;
            let settled = false;
            let timer;
            const finish = (error, result) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                signal?.removeEventListener('abort', abort);
                if (error) reject(error);
                else resolve(result);
            };
            const terminate = () => { try { child.kill(); } catch { } };
            const abort = () => { finish(abortError()); terminate(); };
            child.once('error', error => finish(error));
            child.once('close', (code, signalName) => {
                if (settled) return;
                const out = Buffer.concat(stdout);
                const err = decodeWslOutput(Buffer.concat(stderr)).trim();
                if (code !== 0) return finish(new Error(err || decodeWslOutput(out).trim() || `WSL 退出码 ${code ?? signalName ?? 'unknown'}`));
                finish(null, out);
            });
            const collect = target => chunk => {
                if (settled) return;
                const data = Buffer.from(chunk);
                total += data.length;
                if (total > maxBytes) { finish(new Error('WSL 返回内容超过大小限制')); terminate(); return; }
                target.push(data);
            };
            child.stdout?.on('data', collect(stdout));
            child.stderr?.on('data', collect(stderr));
            timer = setTimeout(() => { finish(new Error(`WSL 执行超时（${timeout} 毫秒）`)); terminate(); }, timeout);
            signal?.addEventListener('abort', abort, { once: true });
            if (signal?.aborted) abort();
        });
    }

    function acquire(signal) {
        if (signal.aborted) return Promise.reject(abortError());
        if (runningCount < maxConcurrent) { runningCount++; return Promise.resolve(release); }
        if (queue.length >= maxQueued) return Promise.reject(new Error('WSL 分析队列已满，请稍后重试'));
        return new Promise((resolve, reject) => {
            const waiter = { start: () => { clearTimeout(timer); signal.removeEventListener('abort', cancel); runningCount++; resolve(release); } };
            const remove = error => { const index = queue.indexOf(waiter); if (index !== -1) queue.splice(index, 1); clearTimeout(timer); signal.removeEventListener('abort', cancel); reject(error); };
            const cancel = () => remove(abortError());
            const timer = setTimeout(() => remove(new Error('WSL 分析排队超时')), analysisTimeoutMs);
            signal.addEventListener('abort', cancel, { once: true });
            queue.push(waiter);
        });
    }
    function release() { runningCount--; queue.shift()?.start(); }

    // Prefer Ubuntu for compatibility with the reviewed helper, then fall back
    // to the default non-internal distribution. WSL installations commonly use
    // Debian, Kali, or a renamed Ubuntu image, so hard-coding Ubuntu made a
    // healthy WSL installation appear unavailable.
    async function distribution(signal) {
        const output = await run(['--list', '--quiet'], { signal });
        const distributions = decodeWslOutput(output).split(/\r?\n/).map(s => s.trim()).filter(Boolean);
        const usable = distributions.filter(item => !/^docker-desktop(?:-data)?$/i.test(item));
        const name = usable.find(item => /^Ubuntu(?:[-\s].*)?$/i.test(item)) ?? usable[0];
        if (!name) throw new Error('未检测到可用的 WSL 发行版；仍可使用 Windows 分析');
        return name;
    }

    async function request({ requestId, signal } = {}, callback) {
        if (requestId != null && (typeof requestId !== 'string' || requestId.length > 100 || !requestId)) throw new Error('分析请求编号无效');
        if (requestId != null && active.has(requestId)) throw new Error('分析请求编号重复');
        const controller = new AbortController();
        const cancel = () => controller.abort();
        signal?.addEventListener('abort', cancel, { once: true });
        if (signal?.aborted) controller.abort();
        if (requestId != null) active.set(requestId, controller);
        let releaseSlot;
        try {
            releaseSlot = await acquire(controller.signal);
            const distro = await distribution(controller.signal);
            return await callback(distro, controller.signal);
        } finally {
            releaseSlot?.();
            signal?.removeEventListener('abort', cancel);
            if (requestId != null) active.delete(requestId);
        }
    }

    async function helper(distro, signal, args) {
        const output = await run(['--distribution', distro, '--exec', 'python3', '-I', '-c', WSL_HELPER_SCRIPT, ...args], { signal, timeout: analysisTimeoutMs });
        try { return JSON.parse(output.toString('utf8')); }
        catch { throw new Error('WSL 返回了无法识别的分析结果'); }
    }

    return {
        async status({ signal } = {}) {
            if (platform !== 'win32') return { available: false, distro: null, reason: 'WSL 后端仅在 Windows 上可用' };
            try { return { available: true, distro: await distribution(signal) }; }
            catch (error) { return { available: false, distro: null, reason: error?.message ?? String(error) }; }
        },
        async discoverTools(options = {}) {
            try {
                return await request(options, async (distro, signal) => {
                    const result = await helper(distro, signal, ['discover']);
                    if (result?.available !== true || !result.analyzers || typeof result.analyzers !== 'object') throw new Error('WSL 工具发现结果不完整');
                    return { ...result, distro, concurrency: { running: runningCount, queued: queue.length, maxConcurrent, maxQueued } };
                });
            } catch (error) {
                if (error?.name === 'AbortError') throw error;
                return { available: false, distro: null, reason: error?.message ?? String(error), analyzers: {} };
            }
        },
        async analyzeFile(filePath, { analyzer = 'auto', ...options } = {}) {
            if (!WSL_ANALYZERS.includes(analyzer)) throw new Error('不支持的 WSL 分析器');
            const posixPath = windowsPathToWsl(filePath);
            return request(options, async (distro, signal) => {
                const result = await helper(distro, signal, [analyzer, posixPath]);
                if (!/^[a-f0-9]{64}$/i.test(result?.sha256 ?? '') || result.integrity?.unchanged !== true || result.integrity.before?.sha256 !== result.sha256 || result.integrity.after?.sha256 !== result.sha256 || JSON.stringify(result.integrity.before) !== JSON.stringify(result.integrity.after))
                    throw new Error('WSL 原件前后哈希或元数据校验失败，分析结果已丢弃');
                return result;
            });
        },
        cancel(requestId) {
            const controller = active.get(requestId);
            if (!controller) return false;
            controller.abort();
            return true;
        },
    };
}

export const wslBackend = createWslBackend();
