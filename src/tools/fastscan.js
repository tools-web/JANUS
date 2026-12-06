// FastScan：Solo Desktop 原生 Rust 热点加速工具（依托 solo-accel.exe + ast-grep）。
// 一个精简只读工具覆盖 5 类高耗时场景：
//   - scan / magic / entropy：流式 4MB 扫描大文件/取证镜像/CTF 附件（魔数偏移、PNG IEND/JPEG EOI 尾随隐藏数据、香农熵异常区、ASCII+UTF16LE Flag/实体）
//   - hash：多核并行 SHA-256 证据清单与重复文件碰撞分组
//   - ast：优先调用 Rust 原生 ast-grep 结构化语法树检索，未安装时无缝回退到 solo-accel 引用加权 RepoMap
import path from 'node:path';
import { spawn } from 'node:child_process';
import { localHasAccel, runAccel } from '../native-accel.js';
import { resolveForensicsTools } from '../forensics-env.js';

function findAstGrepBin() {
    try {
        const hit = resolveForensicsTools().find(t => t.id === 'astgrep' && t.found && (t.path || t.resolvedPath));
        if (hit)
            return hit.path || hit.resolvedPath;
    }
    catch { }
    return null;
}

function runAstGrep(bin, { pattern, lang, target, cwd, signal, maxHits = 60 }) {
    return new Promise((resolve, reject) => {
        const args = ['run', '--pattern', pattern];
        if (lang)
            args.push('--lang', lang);
        args.push('--heading=never', '--color=never', target);
        const child = spawn(bin, args, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
        const out = [];
        const err = [];
        let bytes = 0;
        const onAbort = () => { try { child.kill(); } catch { } };
        signal?.addEventListener('abort', onAbort, { once: true });
        const timer = setTimeout(() => { try { child.kill(); } catch { } }, 20_000);
        child.stdout.on('data', d => { if (bytes + d.length < 2_000_000) { out.push(d); bytes += d.length; } });
        child.stderr.on('data', d => { if (err.length < 16) err.push(d); });
        child.on('error', e => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); reject(e); });
        child.on('close', code => {
            clearTimeout(timer);
            signal?.removeEventListener('abort', onAbort);
            const stdout = Buffer.concat(out).toString('utf8').trim();
            const stderr = Buffer.concat(err).toString('utf8').trim();
            if (code !== 0 && code !== 1)
                return reject(new Error(stderr || `ast-grep exited with code ${code}`));
            const lines = stdout ? stdout.split(/\r?\n/) : [];
            resolve({ lines: lines.slice(0, maxHits), total: lines.length });
        });
    });
}

function formatScanResult(data, cwd, host) {
    const blocks = [];
    for (const r of data.results ?? []) {
        const shown = host.display(cwd, r.path);
        const lines = [`### ${shown} (${r.size} bytes${r.overall_entropy ? `, entropy=${r.overall_entropy}` : ''})`];
        if (r.trailing?.length) {
            for (const t of r.trailing)
                lines.push(`- **TRAILING DATA**: ${t}`);
        }
        if (r.flags?.length) {
            lines.push(`- **Flag candidates (${r.flags.length})**:`);
            for (const f of r.flags.slice(0, 30))
                lines.push(`  - ${f.hex}: \`${f.value}\``);
        }
        if (r.magic?.length) {
            lines.push(`- **Embedded magic signatures (${r.magic.length})**: ${r.magic.slice(0, 30).map(m => `${m.kind}@${m.hex}`).join(', ')}`);
        }
        if (r.high_entropy_regions?.length) {
            lines.push(`- **High-entropy regions (H ≥ 7.55, ${r.high_entropy_regions.length})**: ${r.high_entropy_regions.slice(0, 15).map(e => `${e.hex}+${e.length}B(H=${e.max_entropy})`).join(', ')}`);
        }
        if (r.entities?.length) {
            lines.push(`- **Extracted entities (${r.entities.length})**:`);
            for (const e of r.entities.slice(0, 30))
                lines.push(`  - [${e.kind}] ${e.hex}: ${e.value}`);
        }
        if (lines.length === 1)
            lines.push('- (No anomalies, embedded signatures, flags, or entities matched.)');
        blocks.push(lines.join('\n'));
    }
    const head = `Rust FastScan completed: ${data.scanned_files} file(s) in ${data.elapsed_ms}ms (${data.threads} threads).`;
    return `${head}\n\n${blocks.join('\n\n')}`;
}

function formatHashResult(data) {
    const mb = (data.total_bytes / (1024 * 1024)).toFixed(2);
    const lines = [`Rust multi-core SHA-256 completed: ${data.count} file(s), ${mb} MB in ${data.elapsed_ms}ms (${data.threads} threads).`];
    if (data.duplicates?.length) {
        lines.push('', `### Duplicate files (${data.duplicates.length} group(s))`);
        for (const d of data.duplicates.slice(0, 25))
            lines.push(`- \`${d.sha256.slice(0, 16)}…\` (${d.size}B): ${d.paths.join(' == ')}`);
    }
    lines.push('', '### File SHA-256 Manifest');
    for (const f of (data.files ?? []).slice(0, 120))
        lines.push(`- \`${f.sha256}\`  ${f.size}B  ${f.path}`);
    if (data.count > 120)
        lines.push(`… (${data.count - 120} more files hashed)`);
    return lines.join('\n');
}

function formatIocResult(data) {
    const mb = ((data.scanned_bytes || 0) / (1024 * 1024)).toFixed(2);
    const lines = [`Rust multi-core IOC & Secret scan completed: ${data.scanned_files} file(s), ${mb} MB, ${data.total_unique} unique indicators in ${data.elapsed_ms}ms (${data.threads} threads).`];
    const groups = data.groups || {};
    const order = [
        ['secret', 'Hardcoded Secrets / Tokens (redacted)'],
        ['ipv4_public', 'Public IPv4 Addresses'],
        ['ipv4_private', 'Private / Internal IPv4'],
        ['url', 'URLs & Endpoints'],
        ['email', 'Email Addresses'],
        ['hash', 'File / IOC Hashes (SHA-256 / MD5)'],
        ['wallet', 'Crypto Wallets'],
        ['wxid', 'WeChat IDs'],
    ];
    let any = false;
    for (const [key, title] of order) {
        const list = groups[key];
        if (!list?.length) continue;
        any = true;
        lines.push('', `### ${title} (${list.length})`);
        for (const it of list.slice(0, 40))
            lines.push(`- \`${it.value}\` (×${it.count}, e.g. \`${it.sample}\`)`);
        if (list.length > 40)
            lines.push(`… (${list.length - 40} more)`);
    }
    if (!any)
        lines.push('', '(No IOCs, network indicators, or secrets matched.)');
    return lines.join('\n');
}

function formatTimelineResult(data) {
    const mb = ((data.total_bytes || 0) / (1024 * 1024)).toFixed(2);
    const lines = [`Rust DFIR file timeline completed: ${data.total_files} file(s), ${mb} MB in ${data.elapsed_ms}ms (${data.threads} threads).`];
    const anom = data.anomalies || {};
    if (anom.future_mtime_count > 0 || anom.mtime_before_ctime_count > 0) {
        lines.push('', '### Timestamp Anomalies (Timestomping / Copy Signals)');
        if (anom.future_mtime_count > 0) {
            lines.push(`- **Future mtime (${anom.future_mtime_count} file(s))**:`);
            for (const f of (anom.future_mtime || []).slice(0, 15))
                lines.push(`  - \`${f.path}\` mtime=${f.mtime}`);
        }
        if (anom.mtime_before_ctime_count > 0) {
            lines.push(`- **mtime < ctime (${anom.mtime_before_ctime_count} file(s) — copied or backdated)**:`);
            for (const f of (anom.mtime_before_ctime || []).slice(0, 15))
                lines.push(`  - \`${f.path}\` mtime=${f.mtime} < ctime=${f.ctime}`);
        }
    }
    if (data.hot_hours?.length) {
        lines.push('', '### Top Burst Activity Windows (UTC hour)');
        for (const h of data.hot_hours.slice(0, 8))
            lines.push(`- \`${h.window}:00Z\`: ${h.count} file(s) (${(h.bytes / 1024).toFixed(1)} KB)`);
    }
    if (data.newest?.length) {
        lines.push('', `### Most Recently Modified Files (top ${Math.min(35, data.newest.length)})`);
        for (const f of data.newest.slice(0, 35))
            lines.push(`- ${f.mtime}  ${f.size}B  \`${f.path}\``);
    }
    if (data.largest?.length) {
        lines.push('', `### Largest Files (top ${Math.min(10, data.largest.length)})`);
        for (const f of data.largest.slice(0, 10))
            lines.push(`- ${(f.size / 1024).toFixed(1)} KB  ${f.mtime}  \`${f.path}\``);
    }
    return lines.join('\n');
}

function formatXorResult(data, cwd, host) {
    const lines = [`Rust multi-core XOR crib & magic brute-force completed: ${data.scanned_files} file(s), ${data.hit_count} hit(s) in ${data.elapsed_ms}ms (${data.threads} threads).`];
    if (data.hits?.length) {
        lines.push('', '### Recovered XOR Hits');
        for (const h of data.hits.slice(0, 80)) {
            const shown = host.display(cwd, h.path);
            lines.push(`- **${shown}** @ \`${h.hex_offset}\` [${h.label}, key=\`0x${h.key_hex}\`]: \`${h.preview}\``);
        }
    }
    else {
        lines.push('', '(No single-byte or 2–4 byte repeating-key XOR flags or obfuscated headers matched.)');
    }
    return lines.join('\n');
}

function scoreCrcCandidate(text, idx, total) {
    let s = 0;
    for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i);
        if ((c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 45)
            s += 3;
        else if (c === 123 || c === 125)
            s += 2;
        else
            s -= 2;
    }
    if (idx === 0 && /^(?:flag|ctf|dasctf|bjd|qctf)\{?/i.test(text))
        s += 25;
    if (idx === total - 1 && text.endsWith('}'))
        s += 15;
    return s;
}

function formatCrc32Result(data) {
    const lines = [`Rust O(1)-rewind multi-core CRC32 preimage solver completed: ${data.solved_count}/${data.target_count} target(s) solved in ${data.elapsed_ms}ms (${data.threads} threads, charset=${data.charset}).`];
    if (data.concatenated) {
        lines.push('', `### Concatenated Archive Preimage`, `\`${data.concatenated}\``);
    }
    else if (Array.isArray(data.targets) && data.targets.length >= 2 && data.targets.every(t => t.matches?.length)) {
        const picked = data.targets.map((t, i) =>
            [...t.matches].sort((a, b) => scoreCrcCandidate(b.text, i, data.targets.length) - scoreCrcCandidate(a.text, i, data.targets.length))[0].text
        ).join('');
        lines.push('', '### Best Identifier-Scored Concatenation', `\`${picked}\``);
    }
    lines.push('', '### Per-Target CRC32 Preimages');
    for (const t of data.targets ?? []) {
        const lenHint = t.exact_len ? ` (len=${t.exact_len})` : '';
        if (t.matches?.length) {
            const items = t.matches.map(m => `\`${m.text}\` (hex=\`${m.hex}\`, len=${m.len})`).join(', ');
            lines.push(`- **${t.label}** [\`${t.crc}\`${lenHint}]: ${items}`);
        }
        else {
            lines.push(`- **${t.label}** [\`${t.crc}\`${lenHint}]: (no ${data.charset} match; unconstrained 4-byte preimage hex=\`${t.raw_4byte_hex}\`)`);
        }
    }
    return lines.join('\n');
}

export function makeFastScanTool(host) {
    const target = (i, cwd) => host.resolve(cwd, i.path ?? '.');
    return {
        name: 'FastScan',
        description: `Native Rust multi-threaded acceleration tool (solo-accel v3.1 + ast-grep) for high-speed binary/forensics/security/coding analysis, multi-core SHA-256 hashing, IOC/secret hunting, XOR crib/header brute-forcing, O(1)-rewind 1-7B CRC32 preimage solving, DFIR file timeline generation, and AST structural code search.
- action "scan" (default): streaming 4MB-chunk scan for embedded file magics (ZIP/PNG/JPEG/PDF/ELF/SQLite/7z/RAR...), automatic PNG IEND / JPEG EOI trailing hidden-data detection, 4KB Shannon entropy anomaly regions (H ≥ 7.55), and ASCII + UTF-16LE flag/entity extraction with exact hex offsets.
- action "magic" | "entropy": focused magic-offset carving scout or entropy-only profiler.
- action "xor": multi-core O(N) brute-force of all 255 single-byte XOR keys AND 2/3/4-byte repeating XOR keys to recover XOR-encoded flags (flag{/ctf{/dasctf{/custom cribs) and XOR-obfuscated PNG/ZIP/ELF/PDF/7z headers.
- action "crc32": multi-core 4-byte algebraic rewind solver for 1–7 byte IEEE CRC32 preimages (<15ms!). Pass targets="0x1a2b3c4d,0xdeadbeef" and/or path="archive.zip" (automatically extracts and solves all <=7-byte ZIP entries and concatenates unique preimages).
- action "hash": parallel multi-core SHA-256 hashing for a file or directory + exact duplicate file detection.
- action "ioc": multi-core extraction & dedup of redacted secrets (AWS/GitHub/APIKey/JWT/PEM), public/private IPv4, URLs, emails, SHA-256/MD5 hashes, wallets, and WeChat IDs across logs, repos, or evidence folders.
- action "timeline": multi-core DFIR file timeline with newest/largest files, UTC hourly burst windows, and timestomping anomalies (future mtime or mtime < ctime).
- action "ast": structural AST code search powered by Rust ast-grep (falls back to Rust reference-ranked RepoMap when ast-grep is not installed).`,
        schema: {
            type: 'object',
            properties: {
                action: { type: 'string', enum: ['scan', 'magic', 'entropy', 'xor', 'crc32', 'hash', 'ioc', 'timeline', 'ast'], description: 'Operation mode (default: "scan")' },
                path: { type: 'string', description: 'Target file or directory path (default: working directory; for crc32, optional ZIP file with <=7B entries)' },
                flag_prefixes: { type: 'string', description: 'Comma-separated extra flag prefixes for scan mode (e.g. "QCTF,DASCTF,ACTF")' },
                cribs: { type: 'string', description: 'Comma-separated extra plaintext cribs for action "xor" (e.g. "QCTF{,WMCTF{,secret=")' },
                targets: { type: 'string', description: 'Comma-separated target CRC32 values for action "crc32" (hex like "0x1a2b3c4d,deadbeef" or "dec:12345")' },
                min_len: { type: 'integer', description: 'Minimum preimage byte length for action "crc32" (1..7, default 1)' },
                max_len: { type: 'integer', description: 'Maximum preimage byte length for action "crc32" (1..7, default 6)' },
                charset: { type: 'string', enum: ['printable', 'alnum', 'ident', 'lower', 'upper', 'digits', 'hex'], description: 'Character set for action "crc32" (default "printable")' },
                pattern: { type: 'string', description: 'AST pattern for action "ast" (e.g. "eval($ARG)") or focus query for fallback' },
                lang: { type: 'string', description: 'Optional language for action "ast" (e.g. js, ts, py, rs, go, c, cpp, java)' },
                max_hits: { type: 'integer', description: 'Maximum hits per category (default 80, max 300)' },
            },
        },
        readOnly: true,
        label: (i, cwd) => `${i.action || 'scan'} ${i.path ? host.display(cwd, target(i, cwd)) : '.'}`,
        paths: (i, cwd) => [target(i, cwd)],
        async run(input, ctx) {
            const action = String(input.action || 'scan').toLowerCase();
            const abs = target(input, ctx.cwd);
            const st = await host.stat(abs);
            if (!st)
                throw new Error(`Path does not exist: ${abs}`);
            const maxHits = Math.min(300, Math.max(10, Number(input.max_hits) || 80));

            if (action === 'ast') {
                const pattern = String(input.pattern ?? '').trim();
                if (!pattern)
                    throw new Error('action "ast" requires a non-empty pattern (e.g. "eval($ARG)" or "fetch($URL)").');
                const sgBin = findAstGrepBin();
                if (sgBin) {
                    const r = await runAstGrep(sgBin, { pattern, lang: input.lang ? String(input.lang).trim() : '', target: abs, cwd: ctx.cwd, signal: ctx.signal, maxHits });
                    const body = r.lines.length
                        ? `Rust ast-grep matched ${r.total} location(s) for \`${pattern}\`:\n\n${r.lines.join('\n')}${r.total > r.lines.length ? `\n… (${r.total - r.lines.length} more)` : ''}`
                        : `Rust ast-grep found 0 matches for \`${pattern}\` in ${host.display(ctx.cwd, abs)}.`;
                    return { content: body, display: `⚡ ast-grep · ${r.total} 处` };
                }
                if (localHasAccel()) {
                    const rootDir = st.isDir ? abs : path.dirname(abs);
                    const r = await runAccel(['repomap', '--root', rootDir, '--query', pattern, '--max-files', '25', '--max-chars', '8000'], { signal: ctx.signal });
                    return {
                        content: `[Note: ast-grep is not installed yet (install via 设置 → 编程开发 → ast-grep). Fell back to Rust solo-accel symbol search (${r.elapsed_ms}ms) for "${pattern}":]\n\n${r.content || '(No matching symbols found)'}`,
                        display: `⚡ Rust 符号回退 (${r.elapsed_ms}ms)`,
                    };
                }
                throw new Error('Neither ast-grep nor solo-accel is available on this host.');
            }

            if (!localHasAccel())
                throw new Error('solo-accel Rust sidecar binary is not available on this host.');

            if (action === 'hash') {
                const data = await runAccel(['hash', '--path', abs, '--max-files', '5000'], { signal: ctx.signal, timeout: 60_000 });
                return {
                    content: formatHashResult(data),
                    display: `⚡ Rust SHA-256 · ${data.count} 文件 (${data.elapsed_ms}ms)`,
                };
            }

            if (action === 'ioc') {
                const data = await runAccel(['ioc', '--path', abs, '--max-hits', String(maxHits)], { signal: ctx.signal, timeout: 60_000 });
                const secrets = data.groups?.secret?.length ?? 0;
                const badge = secrets ? `${secrets} 疑似密钥 · ${data.total_unique} IOC` : `${data.total_unique} IOC`;
                return {
                    content: formatIocResult(data),
                    display: `⚡ Rust IOC · ${badge} (${data.elapsed_ms}ms)`,
                };
            }

            if (action === 'timeline') {
                const data = await runAccel(['timeline', '--path', abs, '--limit', String(Math.min(maxHits, 120))], { signal: ctx.signal, timeout: 60_000 });
                const anomN = (data.anomalies?.future_mtime_count ?? 0) + (data.anomalies?.mtime_before_ctime_count ?? 0);
                return {
                    content: formatTimelineResult(data),
                    display: `⚡ Rust 时间线 · ${data.total_files} 文件${anomN ? ` · ${anomN} 异常` : ''} (${data.elapsed_ms}ms)`,
                };
            }

            if (action === 'crc32') {
                const args = ['crc32', '--max-hits', String(Math.min(maxHits, 50))];
                if (input.path && st.isFile)
                    args.push('--zip', abs);
                if (input.targets)
                    args.push('--targets', String(input.targets));
                if (input.min_len !== undefined)
                    args.push('--min-len', String(input.min_len));
                if (input.max_len !== undefined)
                    args.push('--max-len', String(input.max_len));
                if (input.charset)
                    args.push('--charset', String(input.charset));
                const data = await runAccel(args, { signal: ctx.signal, timeout: 60_000 });
                return {
                    content: formatCrc32Result(data),
                    display: `⚡ Rust CRC32 · ${data.solved_count}/${data.target_count} (${data.elapsed_ms}ms)`,
                };
            }

            if (action === 'xor') {
                const args = ['xor', '--path', abs, '--max-hits', String(maxHits)];
                const extraCribs = [input.cribs, input.flag_prefixes].filter(Boolean).join(',');
                if (extraCribs)
                    args.push('--cribs', extraCribs);
                const data = await runAccel(args, { signal: ctx.signal, timeout: 60_000 });
                return {
                    content: formatXorResult(data, ctx.cwd, host),
                    display: `⚡ Rust XOR · ${data.hit_count} 命中 (${data.elapsed_ms}ms)`,
                };
            }

            const mode = ['magic', 'entropy'].includes(action) ? action : 'all';
            const args = ['scan', '--path', abs, '--mode', mode, '--max-hits', String(maxHits)];
            if (input.flag_prefixes)
                args.push('--flag-prefix', String(input.flag_prefixes));
            const data = await runAccel(args, { signal: ctx.signal, timeout: 60_000 });
            const flagsTotal = (data.results ?? []).reduce((n, r) => n + (r.flags?.length ?? 0), 0);
            const trailTotal = (data.results ?? []).reduce((n, r) => n + (r.trailing?.length ?? 0), 0);
            const badge = flagsTotal ? `${flagsTotal} flag` : trailTotal ? `${trailTotal} 尾随数据` : `${data.scanned_files} 文件`;
            return {
                content: formatScanResult(data, ctx.cwd, host),
                display: `⚡ Rust · ${badge} (${data.elapsed_ms}ms)`,
            };
        },
    };
}
