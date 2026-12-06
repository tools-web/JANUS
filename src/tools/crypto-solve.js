// CryptoSolve 9.0 Tool：面向 CTF Crypto/Reverse 与数字取证的内置 RSA 数论分析（含 d_high/d_low 私钥部分位泄露恢复）、免 Sage 模多项式小根求解（Coppersmith）、素数幂模多项式求根（Hensel Lifting）、有限域乘法群离散对数（DLP）、AES-GCM Nonce 复用 GF(2^128) GHASH 密钥恢复与标签伪造、多时本/重用流密钥自动破译（MTP）、椭圆曲线密码分析（ECC）、对称分组/流密码、LLL 格约化、伪随机数破译与古典密码还原工具。
import { solveClassical, solveCoppersmith, solveDlog, solveEcc, solveGcmNonceReuse, solveHensel, solveLll, solveMultiTimePad, solvePrng, solveRsa, solveSymmetric } from '../crypto-solve.js';

export function makeCryptoSolveTool(host) {
    return {
        name: 'CryptoSolve',
        description: `Zero-dependency mathematical cryptanalysis (RSA incl. partial-d MSB/LSB leak, univariate Coppersmith, Prime-Power Hensel Lifting, Multiplicative Discrete Log, AES-GCM Nonce-Reuse GF(2^128) Forbidden Attack, Multi-Time-Pad stream keystream recovery & ECC), Symmetric Reverse Ciphers (ChaCha20/Salsa20/SM4/TEA/XTEA/XXTEA/RC4/AES/DES), LLL lattice reduction, PRNG/LFSR state recovery & classical cipher solver (native Node/BigInt; works offline without gmpy2/pycryptodome/fpylll/sage).
- action "rsa": automated multi-attack RSA solver (PEM ASN.1, common modulus, batch GCD, Hastad CRT, dp/dq leak, **partial \`d_high\` MSB & small-e \`d_low\` LSB leak**, small-e roots, Wiener, small-prime, Fermat, Rabin 4-roots, Pollard p-1 / Brent-rho, plus partial \`p_high\`/\`p_low\` & \`m_prefix\` Coppersmith!).
- action "coppersmith": zero-Sage Howgrave-Graham univariate modular small-root solver! Factors RSA \`n\` from partial prime leak (\`p_high\` or \`p_low\` + \`unknown_bits\`/\`known_bits\`), recovers stereotyped small-\`e\` messages (\`m_prefix\` / \`m_high\` + optional \`m_suffix\` + \`unknown_bytes\`), or solves general \`poly_coeffs\` f(x) = 0 (mod n^beta).
- action "hensel": exact Prime-Power Hensel Lifting univariate polynomial root solver for \`poly_coeffs\` f(x) = 0 (mod p^k) — solves 64-bit / 128-bit integer overflow Reverse/Crypto equations mod 2^64 / 2^128 (and arbitrary prime powers p^k via Cantor-Zassenhaus + singular-branch lifting) in <2ms, decoding both BE and LE ASCII flags!
- action "dlog": zero-Sage Multiplicative Discrete Logarithm solver for g^x = h (mod p / mod 2^k / smooth composite)! Combines 2^k 2-adic lifting, Pollard p-1 + Brent-rho order factoring, Pohlig-Hellman subgroup lifting, BSGS, and optional Diffie-Hellman peer public key \`B\` shared-secret derivation!
- action "gcm": zero-Sage AES-GCM Nonce-Reuse ("Forbidden Attack") solver & tag forger over GF(2^128)! Pass \`c1\`, \`tag1\`, \`c2\`, \`tag2\` (optional \`aad1\`, \`aad2\`, \`c3\`, \`tag3\`, \`known_plaintext1\`, \`forge_ciphertext\` / \`forge_plaintext\`, \`forge_aad\`) to recover GHASH authentication key \`H\`, \`E_K(J_0)\`, decrypt \`c2\` via keystream XOR, and forge valid 16-byte GCM authentication tags!
- action "mtp": automated Multi-Time-Pad / Reused Stream Cipher Keystream solver! Pass \`ciphertexts\` (or \`c_list\`, >=2 hex/b64 ciphertexts encrypted under a reused OTP / AES-CTR / ChaCha20 / RC4 keystream) + optional \`known_plaintexts\` / \`cribs\` — combines pairwise Space-XOR voting, English log-likelihood, bigram coordinate ascent, and crib-dragging to recover the keystream and all plaintexts in <10ms!
- action "ecc": zero-Sage Weierstrass Elliptic Curve (y^2 = x^3 + ax + b mod p) solver! Automatically breaks Anomalous Curves (#E(F_p)=p Smart's p-adic lift), Singular Curves (discriminant=0 Cusp & Split-Node), Pohlig-Hellman (pass \`order\` / \`order_factors\`), and BSGS discrete log Q = kG, plus scalar multiplication (\`k\`), point addition (\`ecc_op="add"\`), and x decompression (\`ecc_op="decompress"\`).
- action "symmetric": native Reverse & Crypto block/stream decryptor/encryptor! Supports \`cipher\` = \`"auto"\` | \`"chacha20"\` (RFC 8439 12B nonce & DJB 8B nonce, \`counter\`, \`rounds\`) | \`"salsa20"\` | \`"sm4"\` (GM/T 0002-2012 ECB/CBC/CTR) | \`"xxtea"\` | \`"xtea"\` | \`"tea"\` (custom \`delta\`, \`rounds\`, LE/BE \`endian\`) | \`"rc4"\` (incl. \`drop\`) | \`"aes"\` (128/192/256) | \`"des"\` / \`"3des"\` (works even on OpenSSL 3! Prefix \`key\`/\`iv\` with \`hex:\`, \`utf8:\`, \`utf16le:\`, or \`b64:\`).
- action "prng":
  - **LCG**: recovers unknown (m, a, c) + next/previous states (including initial seed!) from >=5 outputs.
  - **Truncated LCG (HNP)**: pass \`m\`, \`a\`, optional \`c\`/\`b\`, \`shift\` (truncated low bit count, e.g. 64 for \`state >> 64\`), and \`outputs\` — builds Kannan embedding lattice and recovers exact full states via BigInt LLL!
  - **MT19937**: untempers 32-bit outputs and clones full 624-word state to predict future outputs.
  - **LFSR**: pass \`mask\` + \`nbits\` + \`keystream_hex\` (or \`outputs\`) to recover exact GF(2) initial state across Fibonacci shift conventions, or omit \`mask\` to run Berlekamp-Massey!
- action "lll": exact BigInt rational Lenstra-Lenstra-Lovasz (LLL) lattice basis reduction on 2D integer \`basis\` (\`[[...], ...]\`, up to 48x48) — solves HNP, subset-sum/knapsack, and small-root lattices without Sage/fpylll!
- action "classical": Caesar/ROT13 (cipher "caesar" tries all 25 shifts; key = shift), Atbash, Affine (key "a,b", or omit to try all 312), Vigenere (incl. keyless auto-breaker), Playfair, Hill (2x2 & 3x3), Autokey, Polybius/Tap, Route (曲路螺旋/蛇形), and Keyboard (QWERTY/T9). cipher "auto" (default) tries them all and returns candidates ranked by English fit + flag-prefix hits (best first, with a score).`,
        schema: {
            type: 'object',
            properties: {
                action: { type: 'string', enum: ['rsa', 'coppersmith', 'hensel', 'dlog', 'gcm', 'mtp', 'ecc', 'symmetric', 'prng', 'lll', 'classical'], description: 'Cryptanalysis mode ("rsa", "coppersmith", "hensel", "dlog", "gcm", "mtp", "ecc", "symmetric", "prng", "lll", or "classical")' },
                ciphertexts: { type: 'array', items: { type: 'string' }, description: 'Array of >=2 ciphertexts (hex or b64:...) encrypted under a reused stream keystream for action "mtp"' },
                known_plaintexts: { type: 'object', description: 'Optional map {"0": "known prefix..."} of known plaintext segments by message index for action "mtp"' },
                d_high: { type: 'string', description: 'Leaked high bits of RSA private exponent d (for action "rsa" + unknown_bits/d_bits)' },
                d_low: { type: 'string', description: 'Leaked low bits of RSA private exponent d (for small-e action "rsa" + known_bits)' },
                d_bits: { type: 'integer', description: 'Total bit-length of RSA private exponent d when d_high is unshifted' },
                c1: { type: 'string', description: 'First AES-GCM ciphertext (hex or b64:...) for action "gcm"' },
                tag1: { type: 'string', description: 'First 16-byte AES-GCM authentication tag (hex or b64:...) for action "gcm"' },
                aad1: { type: 'string', description: 'Optional first AAD (hex or utf8:...) for action "gcm"' },
                c2: { type: 'string', description: 'Second AES-GCM ciphertext under reused nonce for action "gcm"' },
                tag2: { type: 'string', description: 'Second 16-byte AES-GCM authentication tag for action "gcm"' },
                aad2: { type: 'string', description: 'Optional second AAD for action "gcm"' },
                c3: { type: 'string', description: 'Optional third AES-GCM ciphertext to uniquely pin GHASH key H' },
                tag3: { type: 'string', description: 'Optional third 16-byte AES-GCM tag' },
                aad3: { type: 'string', description: 'Optional third AAD' },
                known_plaintext1: { type: 'string', description: 'Optional known plaintext corresponding to c1 (decrypts c2 & enables forge_plaintext)' },
                forge_ciphertext: { type: 'string', description: 'Target ciphertext (hex) to forge a valid 16B GCM tag for' },
                forge_plaintext: { type: 'string', description: 'Target plaintext to encrypt & forge a valid 16B GCM tag for (when known_plaintext1 is supplied)' },
                forge_aad: { type: 'string', description: 'Optional AAD for forged GCM message (defaults to aad1)' },
                g: { type: 'string', description: 'Multiplicative generator/base g for action "dlog" (g^x = h mod p)' },
                h: { type: 'string', description: 'Target residue h for action "dlog" (g^x = h mod p)' },
                B: { type: 'string', description: 'Optional Diffie-Hellman peer public key B to auto-derive shared secret B^x mod p in action "dlog"' },
                modulus: { type: 'string', description: 'Prime-power or ring modulus (e.g. "0x10000000000000000" for 2^64) for "hensel" or "dlog"' },
                n: { type: 'string', description: 'RSA modulus n (or Coppersmith modulus n / known LCG modulus m)' },
                e: { type: 'string', description: 'RSA public exponent e (decimal or 0x... hex)' },
                c: { type: 'string', description: 'RSA ciphertext c (or known LCG increment c)' },
                p_high: { type: 'string', description: 'Leaked high bits of RSA prime factor p (for "coppersmith" / "rsa")' },
                p_low: { type: 'string', description: 'Leaked low bits of RSA prime factor p (for "coppersmith" / "rsa")' },
                known_bits: { type: 'integer', description: 'Number of known low bits in p_low (for "coppersmith" / "rsa")' },
                unknown_bits: { type: 'integer', description: 'Number of unknown small-root bits (for "coppersmith" / "rsa")' },
                unknown_bytes: { type: 'integer', description: 'Number of unknown message bytes in stereotyped RSA (for "coppersmith" / "rsa")' },
                m_prefix: { type: 'string', description: 'Known plaintext prefix (e.g. "flag{") for stereotyped RSA small-e message' },
                m_suffix: { type: 'string', description: 'Optional known plaintext suffix (e.g. "}") for stereotyped RSA small-e message' },
                m_high: { type: 'string', description: 'Known high integer part of RSA message m0 (for "coppersmith" / "rsa")' },
                poly_coeffs: { type: 'array', items: { type: 'string' }, description: 'Ascending polynomial coefficients [c0, c1, ..., cd] for f(x) = 0 (mod n^beta)' },
                beta: { type: 'number', description: 'Divisor bound exponent beta in (0, 1] for Coppersmith (0.5 for prime factor, 1.0 for full modulus)' },
                bound: { type: 'string', description: 'Explicit upper bound X on |x0| for Coppersmith' },
                m: { type: 'string', description: 'Optional known LCG modulus m (for action "prng")' },
                a: { type: 'string', description: 'ECC curve parameter a (for "ecc") or LCG multiplier a (for "prng")' },
                b: { type: 'string', description: 'ECC curve parameter b (for "ecc") or LCG increment c (for "prng")' },
                G: { type: 'string', description: 'ECC base point G as "x,y" or "(x, y)" (for action "ecc")' },
                P: { type: 'string', description: 'Alias for ECC base/first point P as "x,y" (for action "ecc")' },
                Q: { type: 'string', description: 'ECC target public point Q = k*G as "x,y" (for action "ecc")' },
                k: { type: 'string', description: 'ECC scalar multiplier k for Q = k*P (for action "ecc")' },
                x: { type: 'string', description: 'ECC point x-coordinate for decompression (for action "ecc")' },
                order: { type: 'string', description: 'Optional ECC curve/generator order #E or ord(G) for Pohlig-Hellman (for action "ecc")' },
                order_factors: { type: 'array', items: { type: 'string' }, description: 'Optional prime factors of ECC order for Pohlig-Hellman' },
                ecc_op: { type: 'string', enum: ['dlog', 'mul', 'add', 'decompress'], description: 'ECC operation (default: "dlog" if G & Q given, "mul" if k given)' },
                shift: { type: 'integer', description: 'Number of truncated low bits for truncated-LCG HNP (e.g. 64 when outputs are state >> 64)' },
                mask: { type: 'string', description: 'LFSR feedback polynomial mask (decimal or 0x-hex) for action "prng"' },
                nbits: { type: 'integer', description: 'LFSR register width in bits (e.g. 32 or 64) for action "prng"' },
                keystream_hex: { type: 'string', description: 'Observed LFSR keystream bytes in hex for action "prng"' },
                outputs: { type: 'array', items: { type: 'string' }, description: 'Observed consecutive PRNG integers for action "prng"' },
                prng_mode: { type: 'string', enum: ['auto', 'lcg', 'truncated_lcg', 'mt19937', 'lfsr'], description: 'PRNG family for action "prng" (default: "auto")' },
                basis: { type: 'array', items: { type: 'array', items: { type: 'string' } }, description: '2D integer basis matrix [[r0c0, r0c1, ...], ...] for action "lll"' },
                p: { type: 'string', description: 'Optional prime factor p' },
                q: { type: 'string', description: 'Optional prime factor q' },
                d: { type: 'string', description: 'Optional private exponent d' },
                dp: { type: 'string', description: 'Optional CRT exponent dp = d mod (p-1)' },
                dq: { type: 'string', description: 'Optional CRT exponent dq = d mod (q-1)' },
                phi: { type: 'string', description: 'Optional Euler totient phi(n)' },
                pem_path: { type: 'string', description: 'Optional path to RSA .pem / .pub / .der key file' },
                n_list: { type: 'array', items: { type: 'string' }, description: 'Multiple moduli for batch-GCD or Hastad broadcast' },
                e_list: { type: 'array', items: { type: 'string' }, description: 'Multiple exponents for common-modulus RSA' },
                c_list: { type: 'array', items: { type: 'string' }, description: 'Multiple ciphertexts for common-modulus or Hastad broadcast' },
                cipher: { type: 'string', enum: ['auto', 'chacha20', 'salsa20', 'sm4', 'tea', 'xtea', 'xxtea', 'rc4', 'aes', 'des', '3des', 'vigenere', 'vigenere_auto', 'playfair', 'hill', 'autokey', 'polybius', 'tap', 'route', 'keyboard', 'qwerty', 'caesar', 'rot13', 'atbash', 'affine'], description: 'Symmetric or Classical cipher type' },
                ciphertext_hex: { type: 'string', description: 'Hex-encoded ciphertext for action "symmetric"' },
                iv: { type: 'string', description: 'Optional IV / ChaCha20·Salsa20 nonce (prefix with hex:, utf8:, utf16le:, or b64:) for action "symmetric"' },
                counter: { type: 'integer', description: 'Optional ChaCha20/Salsa20 initial block counter (default tests 0 and 1 in decrypt)' },
                block_mode: { type: 'string', enum: ['ecb', 'cbc', 'ctr', 'cfb', 'ofb'], description: 'Block cipher mode for SM4/AES/DES (default: cbc if iv given, else ecb)' },
                delta: { type: 'string', description: 'Optional custom TEA/XTEA/XXTEA delta (default: 0x9e3779b9)' },
                rounds: { type: 'integer', description: 'Optional custom TEA/XTEA/XXTEA round count (default: 32 for TEA/XTEA, 6+52/n for XXTEA)' },
                endian: { type: 'string', enum: ['auto', 'le', 'be'], description: 'Word endianness for TEA/XTEA/XXTEA (default: "auto" tests both LE and BE)' },
                drop: { type: 'integer', description: 'Optional RC4-dropN discarded keystream bytes (default: 0)' },
                op: { type: 'string', enum: ['decrypt', 'encrypt'], description: 'Operation for action "symmetric" (default: "decrypt")' },
                text: { type: 'string', description: 'Ciphertext string (for "symmetric" / "classical") or whitespace-separated PRNG numbers (for "prng")' },
                key: { type: 'string', description: 'Symmetric key (hex:/utf8:/utf16le:/b64:), classical keyword, Hill matrix ("a,b,c,d"), or Route grid ("rowsxcols")' },
                cribs: { type: 'string', description: 'Optional comma-separated flag prefixes/cribs (e.g. "DASCTF,QCTF")' },
            },
            required: ['action'],
        },
        readOnly: true,
        label: (i) => (i.action || i.mode) === 'rsa' ? `rsa${i.pem_path ? ` (${i.pem_path})` : ''}` : (i.action || i.mode) === 'coppersmith' ? 'coppersmith' : (i.action || i.mode) === 'hensel' ? 'hensel' : (i.action || i.mode) === 'dlog' ? 'dlog' : (i.action || i.mode) === 'gcm' ? 'aes-gcm-reuse' : (i.action || i.mode) === 'mtp' ? 'multi-time-pad' : (i.action || i.mode) === 'ecc' ? `ecc (${i.ecc_op || 'dlog'})` : (i.action || i.mode) === 'symmetric' ? `symmetric (${i.cipher || 'auto'})` : (i.action || i.mode) === 'prng' ? `prng (${i.prng_mode || 'auto'})` : `${i.cipher || 'classical'}`,
        paths: (i, cwd) => (i.pem_path && host ? [host.resolve(cwd, String(i.pem_path))] : []),
        async run(rawInput, ctx = {}) {
            const input = { ...rawInput };
            const act = input.action || input.mode;
            if (Array.isArray(input.multi) && input.multi.length) {
                input.n_list ??= input.multi.map(x => x.n).filter(v => v !== undefined);
                input.e_list ??= input.multi.map(x => x.e).filter(v => v !== undefined);
                input.c_list ??= input.multi.map(x => x.c).filter(v => v !== undefined);
            }
            if (Array.isArray(input.factors) && input.factors.length >= 2) {
                input.p ??= String(input.factors[0]);
                input.q ??= String(input.factors[1]);
            }
            if (input.text === undefined && typeof input.ciphertext === 'string')
                input.text = input.ciphertext;
            if (input.key === undefined && Array.isArray(input.matrix))
                input.key = input.matrix.join(',');

            if (act === 'rsa') {
                const pemPath = input.pem_path ? (host ? host.resolve(ctx.cwd, String(input.pem_path)) : String(input.pem_path)) : undefined;
                const res = solveRsa({ ...input, pem_path: pemPath });
                const badge = res.ok
                    ? (res.plaintext?.flags?.[0] ? `命中 ${res.plaintext.flags[0].slice(0, 28)}` : `已解 · ${res.method}`)
                    : '未命中初等分解';
                return {
                    content: JSON.stringify(res, null, 2),
                    display: `🔐 RSA · ${badge}`,
                };
            }
            if (act === 'coppersmith') {
                const res = solveCoppersmith(input);
                const topFlag = res.flags?.[0] || res.plaintext?.flags?.[0] || '';
                return {
                    content: JSON.stringify(res, null, 2),
                    display: `📐 Coppersmith · ${topFlag ? `命中 ${topFlag.slice(0, 28)}` : (res.ok ? res.method : '未收敛')}`,
                };
            }
            if (act === 'hensel') {
                const res = solveHensel(input);
                const topFlag = res.flags?.[0] || '';
                return {
                    content: JSON.stringify(res, null, 2),
                    display: `🔢 Hensel (mod ${res.p ?? 'p'}^${res.k ?? 'k'}) · ${topFlag ? `命中 ${topFlag.slice(0, 28)}` : (res.ok ? `${res.rootCount} 个根` : '无解')}`,
                };
            }
            if (act === 'dlog') {
                const res = solveDlog(input);
                const topFlag = res.flags?.[0] || '';
                return {
                    content: JSON.stringify(res, null, 2),
                    display: `🔑 DLP · ${topFlag ? `命中 ${topFlag.slice(0, 28)}` : (res.ok ? res.method : '未命中')}`,
                };
            }
            if (act === 'gcm') {
                const res = solveGcmNonceReuse(input);
                const topFlag = res.flags?.[0] || '';
                return {
                    content: JSON.stringify(res, null, 2),
                    display: `🛡️ GCM Forbidden · ${topFlag ? `命中 ${topFlag.slice(0, 28)}` : (res.forgedTagHex ? `已伪造 Tag (${res.hCandidateCount} H)` : `${res.hCandidateCount} 个 H 根`)}`,
                };
            }
            if (act === 'mtp') {
                const res = solveMultiTimePad(input);
                const topFlag = res.flags?.[0] || '';
                return {
                    content: JSON.stringify(res, null, 2),
                    display: `🔓 MTP (${res.messageCount ?? 0} 条) · ${topFlag ? `命中 ${topFlag.slice(0, 28)}` : (res.ok ? `置信度 ${Math.round((res.confidenceRatio ?? 0) * 100)}%` : '参数不足')}`,
                };
            }
            if (act === 'ecc') {
                const res = solveEcc(input);
                const topFlag = res.flags?.[0] || '';
                return {
                    content: JSON.stringify(res, null, 2),
                    display: `📈 ECC · ${topFlag ? `命中 ${topFlag.slice(0, 28)}` : (res.ok ? res.method : '未命中')}`,
                };
            }
            if (act === 'symmetric') {
                const res = solveSymmetric(input);
                const topFlag = res.flags?.[0] || '';
                return {
                    content: JSON.stringify(res, null, 2),
                    display: `🔑 对称密码 · ${topFlag ? `命中 ${topFlag.slice(0, 28)}` : (res.best?.scheme || '未命中')}`,
                };
            }
            if (act === 'lll') {
                const res = solveLll(input);
                const topFlag = res.flags?.[0] || '';
                return {
                    content: JSON.stringify(res, null, 2),
                    display: `📐 LLL (${res.rows}×${res.cols}) · ${topFlag ? `命中 ${topFlag.slice(0, 24)}` : `${res.iterations} 步约化`}`,
                };
            }
            if (act === 'prng') {
                const res = solvePrng(input);
                const topFlag = res.flags?.[0] || '';
                return {
                    content: JSON.stringify(res, null, 2),
                    display: `🎲 PRNG · ${topFlag ? `命中 ${topFlag.slice(0, 28)}` : (res.ok ? res.type : '未收敛')}`,
                };
            }
            if (act === 'classical') {
                const res = solveClassical(input);
                const topFlag = res.flags?.[0] || res.candidates?.flatMap(c => c.flags || [])[0] || '';
                return {
                    content: JSON.stringify(res, null, 2),
                    display: `🔐 古典密码 · ${topFlag ? `命中 ${topFlag.slice(0, 28)}` : (res.cipher || '完成')}`,
                };
            }
            throw new Error(`Unsupported CryptoSolve action: ${act}`);
        },
    };
}
