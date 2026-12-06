// CyberDecode 工具封装：零依赖离线多层编码/压缩/古典密码/异或/JWT 自动破解器。
import { cyberDecode } from '../cyber-decode.js';

function formatCyberReport(res, sourceLabel) {
    const lines = [`### CyberDecode Analysis: \`${sourceLabel}\` (${res.inputBytes} bytes, ${res.exploredStates} states searched in ${res.elapsedMs}ms)`];

    const cls = res.classification;
    if (cls.hashes.length)
        lines.push(`- **Hash Fingerprint**: ${cls.hashes.join(' | ')}`);
    if (cls.hashLookups?.length) {
        lines.push('', `#### Reversed Small-Domain Hash Lookup (${cls.hashLookups.length})`);
        for (const hl of cls.hashLookups.slice(0, 32)) {
            lines.push(`- \`${hl.hash}\` (${hl.alg}) → \`${JSON.stringify(hl.plaintext)}\``);
        }
        if (cls.hashLookups.length >= 2) {
            lines.push(`- **Ordered Preimages**: \`[${cls.hashLookups.map(h => JSON.stringify(h.plaintext)).join(', ')}]\``);
        }
    }
    if (cls.timestamps.length) {
        for (const ts of cls.timestamps)
            lines.push(`- **Timestamp (${ts.kind})**: \`${ts.utc}\``);
    }
    if (cls.jwt) {
        lines.push('', '#### Decoded JWT Token');
        lines.push(`- **Header**: \`${JSON.stringify(cls.jwt.header)}\``);
        lines.push(`- **Payload**: \`${JSON.stringify(cls.jwt.payload)}\``);
        if (cls.jwt.verifiedSecret !== undefined)
            lines.push(`- **✅ Verified HMAC Secret**: \`${cls.jwt.verifiedSecret}\``);
        if (cls.jwt.forgedHmacToken)
            lines.push(`- **🔑 Forged Signed JWT**: \`${cls.jwt.forgedHmacToken}\``);
        if (cls.jwt.forgedNoneToken)
            lines.push(`- **🔓 Forged alg:none JWT**: \`${cls.jwt.forgedNoneToken}\``);
        if (cls.jwt.forgedFlaskCookie)
            lines.push(`- **🍪 Forged Flask Session Cookie**: \`${cls.jwt.forgedFlaskCookie}\``);
        if (cls.jwt.warnings.length) {
            for (const w of cls.jwt.warnings)
                lines.push(`- **Security Warning**: ${w}`);
        }
    }
    if (cls.flaskSession) {
        lines.push('', '#### Decoded Flask `itsdangerous` Session Cookie');
        lines.push(`- **Payload${cls.flaskSession.compressed ? ' (zlib-decompressed)' : ''}**: \`${JSON.stringify(cls.flaskSession.payload)}\``);
        if (cls.flaskSession.issuedUtc)
            lines.push(`- **Issued UTC**: \`${cls.flaskSession.issuedUtc}\``);
        if (cls.flaskSession.verifiedSecret)
            lines.push(`- **✅ Verified Flask SECRET_KEY**: \`${cls.flaskSession.verifiedSecret}\``);
        if (cls.flaskSession.forgedCookie)
            lines.push(`- **🍪 Forged Signed Flask Session Cookie**: \`${cls.flaskSession.forgedCookie}\``);
    }
    if (cls.phpSerialized) {
        lines.push('', '#### PHP `serialize()` Structure');
        if (cls.phpSerialized.classes.length)
            lines.push(`- **Classes**: ${cls.phpSerialized.classes.map(c => `\`${c}\``).join(', ')}`);
        if (cls.phpSerialized.stringsSample.length)
            lines.push(`- **Properties / Strings**: ${cls.phpSerialized.stringsSample.map(s => `\`${s}\``).join(', ')}`);
    }

    if (res.flags.length) {
        lines.push('', `#### Flag Candidates (${res.flags.length})`);
        for (const f of res.flags)
            lines.push(`- \`${f}\``);
    }

    if (res.best) {
        lines.push('', `#### Best Recipe Chain (${res.best.recipe.length} step${res.best.recipe.length > 1 ? 's' : ''}, score=${res.best.score})`);
        lines.push(`- **Recipe**: \`${res.best.recipeText}\``);
        lines.push(`- **Plaintext (${res.best.byteLength} bytes)**:`);
        lines.push('```text');
        lines.push(res.best.plaintext);
        lines.push('```');
        if (res.alternatives.length) {
            lines.push('', '#### Alternative Decodings');
            for (const alt of res.alternatives.slice(0, 3)) {
                const oneLine = alt.plaintext.replace(/\r?\n/g, ' ⏎ ').slice(0, 180);
                lines.push(`- \`${alt.recipeText}\` (score=${alt.score}): \`${oneLine}\``);
            }
        }
    }
    else if (!cls.jwt && !cls.flaskSession && !cls.phpSerialized && !cls.hashes.length && !cls.hashLookups?.length && !cls.timestamps.length) {
        lines.push('', '(No multi-layer encoding, classical cipher, compression, or single/multi-byte XOR plaintext matched.)');
    }

    return lines.join('\n');
}

export function makeCyberDecodeTool(host) {
    return {
        name: 'CyberDecode',
        description: `Built-in zero-dependency offline CyberChef "Magic" v8 multi-layer auto-decoder, Custom-Alphabet Base64/62/58/32/Hex solver, Chinese CTF cipher solver, XOR cracker, and Web JWT / Flask Session / PHP Serialize inspector & forger.
- Automatically unwraps 1–6 nested layers in <25ms via Beam Search: Base64 (std, URL-safe, unaligned drop+1..3, or custom 64-char \`alphabet\`!), Base62 (0-9A-Za-z / 0-9a-zA-Z or custom 62-char), Base58 (std or custom 58-char), Base32 (std or custom 32-char), Base85/Ascii85, ZeroMQ Z85, Base91, UUencode, XXencode, Quoted-Printable, Punycode (\`xn--\`), Hex (std or custom 16-char), 8-bit Binary, 5-bit Baudot/ITA2 teleprinter tape, Decimal/Octal ASCII, URL %XX, HTML entities, \\x/\\u escapes, Gzip/Zlib decompression, ROT13, ROT47, Caesar(1..25), Affine(312 keys), Atbash, Morse, Baconian, Rail-Fence(2..6), Reverse, Nibble-Swap, 1-byte XOR(0x01..0xff), and keyless/crib-derived repeating XOR.
- Native Chinese CTF, OpenSSL & Invisible Unicode Stego decoders: CryptoJS / OpenSSL \`Salted__\` (\`U2FsdGVkX1...\` EVP_BytesToKey MD5/SHA256 & PBKDF2-SHA256 — pass \`cipher_key\` for custom passphrase!), KeyFC 与佛论禅 V1 & V2 (佛曰 / 如是我闻：128 & 256-char TudouCode AES-256-CBC), 新佛论禅 (佛又曰：OpenSSL AES), 社会主义核心价值观编码, 兽音译者 (~呜嗷啊), Unicode Zero-Width stego (\\u200b/\\u200c/\\u200d/\\ufeff), **Emoji Variation Selector 256B ("Emoji Smuggling" U+FE00..FE0F / U+E0100..E01EF) & Unicode Tag (U+E0001..E007F) invisible stego**, and Brainfuck / Ook! VM execution.
- Web Token & Serialization Accelerator: decodes & weak-secret checks **JWT** (\`HS256/384/512\` + \`alg:none\`) and **Flask \`itsdangerous\` session cookies** (incl. \`.eJ...\` zlib cookies!), inspects **PHP \`serialize()\`** (\`O:...\`/\`S:...\`), and when \`jwt_claims\` JSON is passed (e.g. \`'{"admin":true}'\`), signs ready-to-use forged JWT & Flask cookies!
- Pass \`input\` (ciphertext/token string), \`path\` (local file up to 512 KB), or \`jwt_claims\` + \`cipher_key\`.`,
        schema: {
            type: 'object',
            properties: {
                input: { type: 'string', description: 'Ciphertext, encoded string, 佛曰/核心价值观/兽音/Brainfuck text, JWT, Flask cookie, PHP serialized string, hash, or timestamp' },
                path: { type: 'string', description: 'Optional local file path to read and decode instead of inline input (max 512 KB)' },
                alphabet: { type: 'string', description: 'Optional custom alphabet for Reverse/Misc substitution (64-char Base64 [+ optional 65th pad], 32-char Base32, 58-char Base58, or 16-char Hex)' },
                xor_key: { type: 'string', description: 'Optional explicit XOR key (hex like "deadbeef" or "utf8:secret")' },
                cipher_key: { type: 'string', description: 'Optional passphrase / HMAC secret / Flask SECRET_KEY (for Salted__, 佛又曰, JWT HS256, or Flask cookie signing)' },
                jwt_claims: { type: 'string', description: 'Optional JSON claims string (e.g. \'{"role":"admin"}\') to forge alg:none / HS256 JWT or signed Flask session cookie' },
                cribs: { type: 'string', description: 'Optional comma-separated extra flag/plaintext cribs (e.g. "QCTF{,WMCTF{")' },
                max_depth: { type: 'integer', description: 'Maximum nested decoding layers (default 6, max 8)' },
            },
        },
        readOnly: true,
        label: (i, cwd) => i.path ? host.display(cwd, host.resolve(cwd, i.path)) : String(i.input ?? '').trim().slice(0, 36),
        paths: (i, cwd) => i.path ? [host.resolve(cwd, i.path)] : [],
        async run(input, ctx) {
            let payload;
            let label = 'inline';
            if (input.path) {
                const abs = host.resolve(ctx.cwd, String(input.path));
                const st = await host.stat(abs);
                if (!st || st.isDir)
                    throw new Error(`Not a regular file: ${abs}`);
                if (st.size > 512 * 1024)
                    throw new Error(`File exceeds 512 KB limit for CyberDecode (${st.size} bytes); use FastScan(action="xor"|"scan") for multi-MB files.`);
                payload = await host.readFile(abs);
                label = host.display(ctx.cwd, abs);
            }
            else if (typeof input.input === 'string' && input.input.trim()) {
                payload = input.input;
                label = input.input.trim().slice(0, 32) + (input.input.trim().length > 32 ? '…' : '');
            }
            else if (input.jwt_claims) {
                payload = '{}';
                label = 'token-forge';
            }
            else {
                throw new Error('Provide either a non-empty `input` string, a file `path`, or `jwt_claims`.');
            }

            const extraCribs = input.cribs ? String(input.cribs).split(',').map(s => s.trim()).filter(Boolean) : [];
            const res = cyberDecode(payload, {
                maxDepth: input.max_depth,
                xorKey: input.xor_key || '',
                cipherKey: input.cipher_key || '',
                alphabet: input.alphabet || '',
                jwtClaims: input.jwt_claims || null,
                cribs: extraCribs,
            });
            const badge = res.flags.length
                ? `${res.flags.length} flag · ${res.best?.recipeText || '直提'}`
                : res.best
                    ? res.best.recipeText
                    : res.classification.flaskSession
                        ? 'Flask Session 解码'
                        : res.classification.jwt
                            ? 'JWT 解码'
                            : res.classification.phpSerialized
                                ? 'PHP 反序列化分析'
                                : res.classification.hashLookups?.length
                                    ? `哈希反查 (${res.classification.hashLookups.length} 项)`
                                    : res.classification.hashes[0] || '未命中多层编码';
            return {
                content: formatCyberReport(res, label),
                display: `🔓 ${badge} (${res.elapsedMs}ms)`,
            };
        },
    };
}
