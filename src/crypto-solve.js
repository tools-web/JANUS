// CryptoSolve：Solo Desktop 1.2 零外部依赖数学数论（RSA）与古典密码自动分析引擎。
// 全部基于 Node.js 原生 BigInt 与确定性统计分析实现，无需安装 gmpy2 / pycryptodome / sage 即可秒解常见赛题。
import fs from 'node:fs';
import crypto from 'node:crypto';
import { extractFlags } from './cyber-decode.js';

// ───────────────────────── BigInt Number Theory Primitives ─────────────────────────

export function parseBigInt(val) {
    if (typeof val === 'bigint') return val;
    if (typeof val === 'number') return BigInt(Math.trunc(val));
    if (typeof val !== 'string') return null;
    const s = val.trim().replace(/[\s_]/g, '');
    if (!s) return null;
    try {
        if (/^0x[0-9a-f]+$/i.test(s)) return BigInt(s);
        if (/^[+-]?\d+$/.test(s)) return BigInt(s);
        if (/^[0-9a-f]+$/i.test(s) && /[a-f]/i.test(s)) return BigInt('0x' + s);
    }
    catch { }
    return null;
}

export function gcd(a, b) {
    let x = a < 0n ? -a : a;
    let y = b < 0n ? -b : b;
    while (y !== 0n) {
        const t = x % y;
        x = y;
        y = t;
    }
    return x;
}

export function egcd(a, b) {
    let oldR = a, r = b;
    let oldS = 1n, s = 0n;
    let oldT = 0n, t = 1n;
    while (r !== 0n) {
        const q = oldR / r;
        [oldR, r] = [r, oldR - q * r];
        [oldS, s] = [s, oldS - q * s];
        [oldT, t] = [t, oldT - q * t];
    }
    return { g: oldR, x: oldS, y: oldT };
}

export function modInv(a, m) {
    const { g, x } = egcd(((a % m) + m) % m, m);
    if (g !== 1n) return null;
    return ((x % m) + m) % m;
}

export function modPow(base, exp, mod) {
    if (mod === 1n) return 0n;
    let b = ((base % mod) + mod) % mod;
    let e = exp;
    if (e < 0n) {
        const inv = modInv(b, mod);
        if (inv === null) return null;
        b = inv;
        e = -e;
    }
    let res = 1n;
    while (e > 0n) {
        if (e & 1n) res = (res * b) % mod;
        b = (b * b) % mod;
        e >>= 1n;
    }
    return res;
}

export function isqrt(n) {
    if (n < 0n) return null;
    if (n < 2n) return n;
    const bitLen = n.toString(2).length;
    let x = 1n << BigInt(Math.ceil(bitLen / 2));
    for (;;) {
        const y = (x + n / x) >> 1n;
        if (y >= x) return x;
        x = y;
    }
}

/** Exact integer k-th root: returns { root, exact } */
export function iroot(n, kNumber) {
    const k = BigInt(kNumber);
    if (n < 0n || k < 1n) return { root: 0n, exact: false };
    if (n < 2n) return { root: n, exact: true };
    if (k === 1n) return { root: n, exact: true };
    if (k === 2n) {
        const r = isqrt(n);
        return { root: r, exact: r * r === n };
    }
    const bitLen = n.toString(2).length;
    let x = 1n << BigInt(Math.ceil(bitLen / Number(k)));
    const km1 = k - 1n;
    for (let iter = 0; iter < 4096; iter++) {
        const xk1 = x ** km1;
        if (xk1 === 0n) break;
        const y = (km1 * x + n / xk1) / k;
        if (y >= x) break;
        x = y;
    }
    while ((x + 1n) ** k <= n) x += 1n;
    while (x ** k > n) x -= 1n;
    return { root: x, exact: x ** k === n };
}

export function crt(remainders, moduli) {
    if (!remainders.length || remainders.length !== moduli.length) return null;
    let prod = 1n;
    for (const m of moduli) prod *= m;
    let sum = 0n;
    for (let i = 0; i < moduli.length; i++) {
        const p = prod / moduli[i];
        const inv = modInv(p, moduli[i]);
        if (inv === null) return null;
        sum = (sum + (((remainders[i] % moduli[i]) + moduli[i]) % moduli[i]) * inv * p) % prod;
    }
    return { value: sum, mod: prod };
}

function tonelliShanks(nRaw, p) {
    const n = ((nRaw % p) + p) % p;
    if (n === 0n) return 0n;
    if (p === 2n) return n;
    if (modPow(n, (p - 1n) / 2n, p) !== 1n) return null;
    if (p % 4n === 3n) return modPow(n, (p + 1n) / 4n, p);
    let q = p - 1n;
    let s = 0n;
    while ((q & 1n) === 0n) {
        q >>= 1n;
        s += 1n;
    }
    let z = 2n;
    while (modPow(z, (p - 1n) / 2n, p) !== p - 1n) z += 1n;
    let m = s;
    let c = modPow(z, q, p);
    let t = modPow(n, q, p);
    let r = modPow(n, (q + 1n) / 2n, p);
    while (t !== 1n) {
        let i = 1n;
        let temp = (t * t) % p;
        while (temp !== 1n && i < m) {
            temp = (temp * temp) % p;
            i += 1n;
        }
        if (i === m) return null;
        const b = modPow(c, 1n << (m - i - 1n), p);
        m = i;
        c = (b * b) % p;
        t = (t * c) % p;
        r = (r * b) % p;
    }
    return r;
}

export function bigIntToBytes(n) {
    if (n <= 0n) return Buffer.alloc(0);
    let hex = n.toString(16);
    if (hex.length % 2 === 1) hex = '0' + hex;
    return Buffer.from(hex, 'hex');
}

function decodePlaintextInt(m, extraCribs = []) {
    const be = bigIntToBytes(m);
    const le = Buffer.from(be).reverse();
    const candidates = [];
    for (const [endian, buf] of [['big-endian', be], ['little-endian', le]]) {
        if (!buf.length) continue;
        let printable = 0;
        for (const b of buf) {
            if ((b >= 0x20 && b <= 0x7e) || b === 0x0a || b === 0x0d || b === 0x09) printable++;
        }
        const ratio = printable / buf.length;
        const text = buf.toString('utf8');
        const flags = extractFlags(text, extraCribs);
        candidates.push({ endian, buf, hex: buf.toString('hex'), text, printableRatio: ratio, flags });
    }
    candidates.sort((a, b) => (b.flags.length - a.flags.length) || (b.printableRatio - a.printableRatio));
    const best = candidates[0] || { endian: 'big-endian', hex: '', text: '', printableRatio: 0, flags: [] };
    return {
        m_dec: m.toString(10),
        m_hex: '0x' + m.toString(16),
        endian: best.endian,
        printableRatio: Number(best.printableRatio.toFixed(3)),
        text: best.printableRatio >= 0.65 ? best.text : '',
        flags: [...new Set(candidates.flatMap(c => c.flags))],
    };
}

// ───────────────────────── Minimal ASN.1 DER RSA Public Key Parser ─────────────────────────

function readAsn1Length(buf, offset) {
    if (offset >= buf.length) return null;
    const first = buf[offset];
    if ((first & 0x80) === 0) return { len: first, next: offset + 1 };
    const count = first & 0x7f;
    if (count === 0 || count > 4 || offset + 1 + count > buf.length) return null;
    let len = 0;
    for (let i = 0; i < count; i++) len = (len << 8) | buf[offset + 1 + i];
    return { len, next: offset + 1 + count };
}

function collectAsn1Integers(buf, start = 0, end = buf.length, out = []) {
    let p = start;
    while (p < end) {
        const tag = buf[p];
        const l = readAsn1Length(buf, p + 1);
        if (!l || l.next + l.len > end) break;
        const bodyStart = l.next;
        const bodyEnd = l.next + l.len;
        if (tag === 0x02 && l.len >= 1) {
            const hex = buf.subarray(bodyStart, bodyEnd).toString('hex');
            if (hex) out.push(BigInt('0x' + hex));
        }
        else if (tag === 0x30 || tag === 0x31 || (tag & 0x20) !== 0) {
            collectAsn1Integers(buf, bodyStart, bodyEnd, out);
        }
        else if (tag === 0x03 && l.len >= 2 && buf[bodyStart] === 0x00) {
            // BIT STRING encapsulating RSAPublicKey SEQUENCE
            collectAsn1Integers(buf, bodyStart + 1, bodyEnd, out);
        }
        else if (tag === 0x04 && l.len >= 4) {
            collectAsn1Integers(buf, bodyStart, bodyEnd, out);
        }
        p = bodyEnd;
    }
    return out;
}

export function parseRsaPemOrDer(filePath) {
    const raw = fs.readFileSync(filePath);
    const txt = raw.toString('utf8');
    let der = raw;
    const pemMatch = /-----BEGIN [A-Z0-9 ]+-----([\s\S]+?)-----END [A-Z0-9 ]+-----/.exec(txt);
    if (pemMatch) {
        der = Buffer.from(pemMatch[1].replace(/\s+/g, ''), 'base64');
    }
    const ints = collectAsn1Integers(der).filter(x => x > 1n);
    // In RSAPublicKey: [n, e]. In RSAPrivateKey: [n, e, d, p, q, dp, dq, u] (version=0 filtered by >1n)
    if (ints.length >= 7) {
        return { n: ints[0], e: ints[1], d: ints[2], p: ints[3], q: ints[4], dp: ints[5], dq: ints[6] };
    }
    if (ints.length >= 2) {
        return { n: ints[0], e: ints[1] };
    }
    return null;
}

// ───────────────────────── Small Primes Cache & Factorization Attacks ─────────────────────────

const SMALL_PRIMES = (() => {
    const limit = 105000;
    const sieve = new Uint8Array(limit + 1);
    const out = [];
    for (let i = 2; i <= limit; i++) {
        if (!sieve[i]) {
            out.push(BigInt(i));
            for (let j = i * 2; j <= limit; j += i) sieve[j] = 1;
        }
    }
    return out;
})();

function trialFactorAll(nInput) {
    let rem = nInput;
    const factors = [];
    for (const p of SMALL_PRIMES) {
        if (p * p > rem) break;
        while (rem % p === 0n) {
            factors.push(p);
            rem /= p;
        }
    }
    if (rem > 1n && rem !== nInput) factors.push(rem);
    return { factors, cofactor: rem };
}

function fermatFactor(n, maxSteps = 60000) {
    if (n <= 2n || (n & 1n) === 0n) return null;
    let a = isqrt(n);
    if (a * a < n) a += 1n;
    for (let i = 0; i < maxSteps; i++) {
        const b2 = a * a - n;
        const b = isqrt(b2);
        if (b !== null && b * b === b2) {
            const p = a - b;
            const q = a + b;
            if (p > 1n && q > 1n && p * q === n) return [p, q];
        }
        a += 1n;
    }
    return null;
}

function wienerAttack(e, n) {
    // Continued fraction expansion of e / n
    let a = e, b = n;
    let pPrev2 = 0n, pPrev1 = 1n;
    let qPrev2 = 1n, qPrev1 = 0n;
    for (let step = 0; step < 4096 && b !== 0n; step++) {
        const q = a / b;
        const r = a % b;
        a = b;
        b = r;
        const k = q * pPrev1 + pPrev2;
        const d = q * qPrev1 + qPrev2;
        pPrev2 = pPrev1; pPrev1 = k;
        qPrev2 = qPrev1; qPrev1 = d;
        if (k === 0n || d <= 1n) continue;
        const ed1 = e * d - 1n;
        if (ed1 % k !== 0n) continue;
        const phi = ed1 / k;
        const s = n - phi + 1n;
        if (s <= 0n) continue;
        const disc = s * s - 4n * n;
        if (disc < 0n) continue;
        const root = isqrt(disc);
        if (root !== null && root * root === disc && ((s - root) & 1n) === 0n) {
            const pFactor = (s - root) / 2n;
            const qFactor = (s + root) / 2n;
            if (pFactor > 1n && qFactor > 1n && pFactor * qFactor === n) {
                return { d, p: pFactor, q: qFactor };
            }
        }
    }
    return null;
}

function pollardPm1(n, maxPrime = 20000) {
    if (n <= 3n) return null;
    let a = 2n;
    for (const p of SMALL_PRIMES) {
        if (p > BigInt(maxPrime)) break;
        let pk = p;
        while (pk * p <= BigInt(maxPrime)) pk *= p;
        a = modPow(a, pk, n);
        if (a <= 1n) return null;
    }
    const g = gcd(a - 1n, n);
    return (g > 1n && g < n) ? g : null;
}

function brentRho(n, maxIter = 50000) {
    if ((n & 1n) === 0n) return 2n;
    for (const c of [1n, 3n, 5n]) {
        let y = 2n, r = 1n, q = 1n, g = 1n, x = 2n, ys = 2n;
        let total = 0;
        while (g === 1n && total < maxIter) {
            x = y;
            for (let i = 0n; i < r; i++) y = (y * y + c) % n;
            let k = 0n;
            while (k < r && g === 1n && total < maxIter) {
                ys = y;
                const lim = r - k < 128n ? r - k : 128n;
                for (let i = 0n; i < lim; i++) {
                    y = (y * y + c) % n;
                    const diff = x > y ? x - y : y - x;
                    q = (q * diff) % n;
                    total++;
                }
                g = gcd(q, n);
                k += lim;
            }
            r <<= 1n;
        }
        if (g === n) {
            do {
                ys = (ys * ys + c) % n;
                const diff = x > ys ? x - ys : ys - x;
                g = gcd(diff, n);
            } while (g === 1n);
        }
        if (g > 1n && g < n) return g;
    }
    return null;
}

function recoverFromDp(n, e, dp) {
    if (!n || !dp) return null;
    if (e && e <= 131072n) {
        const exp = e * dp - 1n;
        for (const base of [2n, 3n, 5n]) {
            const v = modPow(base, exp, n);
            const g = gcd((v - 1n + n) % n, n);
            if (g > 1n && g < n) return g;
        }
    }
    if (e) {
        const num = e * dp - 1n;
        for (let k = 1n; k <= 65537n; k++) {
            if (num % k === 0n) {
                const pCand = num / k + 1n;
                if (pCand > 1n && pCand < n && n % pCand === 0n) return pCand;
            }
        }
    }
    return null;
}

function decryptWithFactors(c, e, factors, extraCribs = []) {
    // Compute Euler totient across prime factors (handles multi-prime & repeated factors)
    const counts = new Map();
    for (const f of factors) counts.set(f, (counts.get(f) || 0n) + 1n);
    let n = 1n;
    let phi = 1n;
    for (const [p, k] of counts) {
        n *= p ** k;
        phi *= (p - 1n) * (p ** (k - 1n));
    }
    const g = gcd(e, phi);
    if (g === 1n) {
        const d = modInv(e, phi);
        if (d === null) return null;
        const m = modPow(c, d, n);
        return { d, candidates: [decodePlaintextInt(m, extraCribs)] };
    }
    // Rabin / non-coprime e (e.g. e=2 or gcd(e, phi)=2 with distinct odd primes)
    if (g === 2n || e === 2n) {
        const oddE = e / 2n;
        let reducedC = c;
        if (oddE > 1n && gcd(oddE, phi) === 1n) {
            const dOdd = modInv(oddE, phi);
            if (dOdd !== null) reducedC = modPow(c, dOdd, n);
        }
        const primes = [...counts.keys()];
        if (primes.length === 2 && counts.get(primes[0]) === 1n && counts.get(primes[1]) === 1n) {
            const [p, q] = primes;
            const rp = tonelliShanks(reducedC, p);
            const rq = tonelliShanks(reducedC, q);
            if (rp !== null && rq !== null) {
                const roots = [];
                for (const sp of [rp, (p - rp) % p]) {
                    for (const sq of [rq, (q - rq) % q]) {
                        const combined = crt([sp, sq], [p, q]);
                        if (combined) roots.push(decodePlaintextInt(combined.value, extraCribs));
                    }
                }
                roots.sort((a, b) => (b.flags.length - a.flags.length) || (b.printableRatio - a.printableRatio));
                return { d: null, note: `Non-coprime gcd(e, phi)=${g} (Rabin 4-root CRT)`, candidates: roots };
            }
        }
    }
    return null;
}

export function solveRsa(input = {}) {
    const extraCribs = Array.isArray(input.cribs) ? input.cribs : String(input.cribs || '').split(',').map(s => s.trim()).filter(Boolean);
    let n = parseBigInt(input.n);
    let e = parseBigInt(input.e);
    const c = parseBigInt(input.c);
    let p = parseBigInt(input.p);
    let q = parseBigInt(input.q);
    let d = parseBigInt(input.d);
    let dp = parseBigInt(input.dp);
    let dq = parseBigInt(input.dq);
    const phi = parseBigInt(input.phi);

    let pemInfo = null;
    if (input.pem_path) {
        pemInfo = parseRsaPemOrDer(input.pem_path);
        if (pemInfo) {
            n ??= pemInfo.n;
            e ??= pemInfo.e;
            d ??= pemInfo.d ?? null;
            p ??= pemInfo.p ?? null;
            q ??= pemInfo.q ?? null;
            dp ??= pemInfo.dp ?? null;
            dq ??= pemInfo.dq ?? null;
        }
    }

    const nList = Array.isArray(input.n_list) ? input.n_list.map(parseBigInt).filter(Boolean) : [];
    const eList = Array.isArray(input.e_list) ? input.e_list.map(parseBigInt).filter(Boolean) : [];
    const cList = Array.isArray(input.c_list) ? input.c_list.map(parseBigInt).filter(Boolean) : [];
    if (!n && nList.length && nList.every(x => x === nList[0]))
        n = nList[0];

    // 1. Common Modulus (n, e_list=[e1, e2], c_list=[c1, c2])
    if (n && eList.length >= 2 && cList.length >= 2) {
        const [e1, e2] = eList;
        const [c1, c2] = cList;
        const { g, x: s1, y: s2 } = egcd(e1, e2);
        const part1 = modPow(c1, s1, n);
        const part2 = modPow(c2, s2, n);
        if (part1 !== null && part2 !== null) {
            const mPowG = (part1 * part2) % n;
            if (g === 1n) {
                return { ok: true, method: 'common_modulus', n_bits: n.toString(2).length, plaintext: decodePlaintextInt(mPowG, extraCribs) };
            }
            const r = iroot(mPowG, Number(g));
            if (r.exact) {
                return { ok: true, method: `common_modulus_root(g=${g})`, n_bits: n.toString(2).length, plaintext: decodePlaintextInt(r.root, extraCribs) };
            }
        }
    }

    // 2. Batch GCD across n_list
    if (nList.length >= 2) {
        for (let i = 0; i < nList.length; i++) {
            for (let j = i + 1; j < nList.length; j++) {
                if (nList[i] === nList[j]) continue;
                const g = gcd(nList[i], nList[j]);
                if (g > 1n && g < nList[i]) {
                    const targetIdx = cList[i] ? i : j;
                    const targetN = nList[targetIdx];
                    const targetC = cList[targetIdx] ?? c;
                    const targetE = eList[targetIdx] ?? e ?? 65537n;
                    const factors = [g, targetN / g];
                    if (targetC !== null && targetE !== null) {
                        const dec = decryptWithFactors(targetC, targetE, factors, extraCribs);
                        if (dec) {
                            return {
                                ok: true,
                                method: `batch_gcd(pair ${i},${j})`,
                                p: factors[0].toString(),
                                q: factors[1].toString(),
                                plaintext: dec.candidates[0],
                                allCandidates: dec.candidates,
                            };
                        }
                    }
                    return { ok: true, method: `batch_gcd(pair ${i},${j})`, p: factors[0].toString(), q: factors[1].toString() };
                }
            }
        }
    }

    // 3. Hastad Broadcast Attack (same small e, coprime n_list & c_list)
    const bcastE = e ?? (eList.length && eList.every(x => x === eList[0]) ? eList[0] : null);
    if (bcastE && bcastE <= 31n && nList.length >= Number(bcastE) && cList.length >= Number(bcastE)) {
        const k = Number(bcastE);
        const combined = crt(cList.slice(0, k), nList.slice(0, k));
        if (combined) {
            const r = iroot(combined.value, k);
            if (r.exact) {
                return { ok: true, method: `hastad_broadcast(e=${bcastE})`, plaintext: decodePlaintextInt(r.root, extraCribs) };
            }
        }
    }

    // 4. Direct d or phi provided
    if (n && c !== null && d) {
        const m = modPow(c, d, n);
        return { ok: true, method: 'direct_private_d', n_bits: n.toString(2).length, plaintext: decodePlaintextInt(m, extraCribs) };
    }
    if (n && c !== null && e && phi) {
        const dCalc = modInv(e, phi);
        if (dCalc !== null) {
            const m = modPow(c, dCalc, n);
            return { ok: true, method: 'given_phi', d: dCalc.toString(), plaintext: decodePlaintextInt(m, extraCribs) };
        }
    }

    // 5. Explicit p & q (including p without n => n = p*q)
    if (p && q) n ??= p * q;
    if (n && p && !q && n % p === 0n) q = n / p;
    if (n && q && !p && n % q === 0n) p = n / q;
    if (p && q && e && c !== null) {
        const dec = decryptWithFactors(c, e, [p, q], extraCribs);
        if (dec) {
            return {
                ok: true,
                method: dec.note || 'explicit_factors',
                p: p.toString(),
                q: q.toString(),
                ...(dec.d ? { d: dec.d.toString() } : {}),
                plaintext: dec.candidates[0],
                allCandidates: dec.candidates,
            };
        }
    }

    // 6. dp / dq partial leak
    if (n && (dp || dq)) {
        const leakedP = recoverFromDp(n, e, dp) ?? recoverFromDp(n, e, dq);
        if (leakedP) {
            p = leakedP;
            q = n / leakedP;
            if (c !== null && e) {
                const dec = decryptWithFactors(c, e, [p, q], extraCribs);
                if (dec) {
                    return { ok: true, method: 'dp_dq_leak_recovery', p: p.toString(), q: q.toString(), plaintext: dec.candidates[0] };
                }
            }
            return { ok: true, method: 'dp_dq_leak_recovery', p: p.toString(), q: q.toString() };
        }
    }

    // 6.5. 2.3.0：Univariate Modular Small-Root Coppersmith when partial prime or stereotyped prefix is explicitly supplied
    if (n && (input.p_high !== undefined || input.p_low !== undefined || input.m_high !== undefined || input.m_prefix !== undefined || input.known_prefix !== undefined)) {
        const copRes = solveCoppersmith({ ...input, n, ...(e ? { e } : {}), ...(c !== null ? { c } : {}) });
        if (copRes?.ok) {
            return copRes;
        }
    }

    // 6.6. 2.6.0：RSA Partial Private Exponent `d` Leak (MSB `d_high` + `unknown_bits` & small-e LSB `d_low` + `known_bits`)
    if (n && e && input.d_high !== undefined) {
        const dHighRaw = parseBigInt(input.d_high);
        if (dHighRaw !== null && dHighRaw > 0n) {
            const nBits = n.toString(2).length;
            let u = Number(input.unknown_bits ?? 0);
            let dBase = dHighRaw;
            if (u > 0) {
                if (dHighRaw.toString(2).length <= nBits - u + 3 && (dHighRaw << BigInt(u)) < n * 2n)
                    dBase = dHighRaw << BigInt(u);
            }
            else if (input.d_bits) {
                u = Math.max(0, Number(input.d_bits) - dHighRaw.toString(2).length);
                dBase = dHighRaw << BigInt(u);
            }
            else if (dHighRaw.toString(2).length < nBits - 8) {
                u = nBits - dHighRaw.toString(2).length;
                dBase = dHighRaw << BigInt(u);
            }
            const dMid = dBase + (u > 0 ? (1n << BigInt(u - 1)) : 0n);
            // Support both textbook d = e^-1 mod phi(n) (G = 1) AND OpenSSL PKCS#1 d = e^-1 mod lcm(p-1, q-1) (G = gcd(p-1,q-1)/gcd(...))
            // via continued-fraction convergents K/G of (e * dMid) / n!
            const kgPairs = [];
            const seenKg = new Set();
            const addKg = (K, G) => {
                if (K < 1n || G < 1n || K >= e * G) return;
                const key = `${K}/${G}`;
                if (seenKg.has(key)) return;
                const diff = K * n - G * e * dMid;
                const absDiff = diff < 0n ? -diff : diff;
                const tol = K * 6n * isqrt(n) + G * (e << BigInt(Math.max(0, u))) * 2n + 4096n;
                if (absDiff <= tol) {
                    seenKg.add(key);
                    kgPairs.push([K, G]);
                }
            };
            const k1 = (e * dMid + (n >> 1n)) / n;
            for (const dk of [0n, -1n, 1n]) addKg(k1 + dk, 1n);

            // Continued fraction expansion of (e * dMid) / n for Carmichael lambda(n) keys
            let cfA = e * dMid, cfB = n;
            let pPrev2 = 0n, pPrev1 = 1n, qPrev2 = 1n, qPrev1 = 0n;
            for (let step = 0; step < 64 && cfB > 0n; step++) {
                const qQuot = cfA / cfB;
                const rRem = cfA % cfB;
                const pCur = qQuot * pPrev1 + pPrev2;
                const qCur = qQuot * qPrev1 + qPrev2;
                if (qCur > 65536n) break;
                addKg(pCur, qCur);
                addKg(pCur + pPrev1, qCur + qPrev1);
                pPrev2 = pPrev1; pPrev1 = pCur;
                qPrev2 = qPrev1; qPrev1 = qCur;
                cfA = cfB; cfB = rRem;
            }

            for (const [kBig, gBig] of kgPairs.slice(0, 8)) {
                const phiApprox = (gBig * (e * dMid - 1n)) / kBig;
                const sApprox = n + 1n - phiApprox;
                const disc = sApprox * sApprox - 4n * n;
                const p0 = disc > 0n ? (sApprox + isqrt(disc)) / 2n : isqrt(n);
                for (let delta = -256n; delta <= 256n; delta++) {
                    const candP = p0 + delta;
                    if (candP > 1n && candP < n && n % candP === 0n) {
                        const qFac = n / candP;
                        const out = { ok: true, method: `partial_d_msb_direct(k=${kBig}${gBig > 1n ? `/${gBig}` : ''})`, p: candP.toString(), q: qFac.toString() };
                        if (c !== null) {
                            const dec = decryptWithFactors(c, e, [candP, qFac], extraCribs);
                            if (dec) { out.plaintext = dec.candidates[0]; if (dec.d) out.d = dec.d.toString(); }
                        }
                        return out;
                    }
                }
                // 2.6.19：p0 是 p 的估计；p、q 接近时二次判别式小、估计被放大，实测 |p−p0| 可达约 u+17 位，
                // 而旧 boundX（≈u+6 位）覆盖不到 —— 约 17% 的随机 1024 位密钥因此解不出来（partial_d_msb 偶发失败）。
                // Coppersmith（β=0.5，一次多项式）能恢复到约 n^0.25（1024 位 n 即 256 位），余量很大：
                // 按已知 u 给足 ~u+32 位余量（覆盖 p≈q 的放大，失败概率 < 2^-30），并安全地封顶在 n^0.25 之下。
                const n4 = isqrt(isqrt(n));
                const cap = n4 - (n4 >> 2n); // ≈ n^0.25 · 3/4，稳在 Coppersmith 能力内
                let boundX = (((gBig * (e << BigInt(Math.max(0, u)))) / kBig) + 64n) * 8n;
                const uFloor = 1n << BigInt(Math.max(0, u) + 32);
                if (boundX < uFloor) boundX = uFloor;
                if (boundX > cap) boundX = cap;
                if (boundX > 1n && boundX < isqrt(n)) {
                    const copRes = solveCoppersmith({
                        n,
                        poly_coeffs: [p0.toString(), '1'],
                        beta: 0.5,
                        bound: boundX.toString(),
                        e,
                        ...(c !== null ? { c } : {}),
                        cribs: extraCribs.join(','),
                    });
                    let facP = copRes?.p ? BigInt(copRes.p) : null;
                    if (!facP && Array.isArray(copRes?.roots)) {
                        for (const rItem of copRes.roots) {
                            const rv = BigInt(typeof rItem === 'object' ? rItem.root : rItem);
                            const g = gcd(p0 + rv < 0n ? -(p0 + rv) : (p0 + rv), n);
                            if (g > 1n && g < n) { facP = g; break; }
                        }
                    }
                    if (facP && facP > 1n && facP < n && n % facP === 0n) {
                        const qFac = n / facP;
                        const out = { ...copRes, ok: true, method: `partial_d_msb_coppersmith(k=${kBig}${gBig > 1n ? `/${gBig}` : ''})`, p: facP.toString(), q: qFac.toString() };
                        if (c !== null && !out.plaintext) {
                            const dec = decryptWithFactors(c, e, [facP, qFac], extraCribs);
                            if (dec) { out.plaintext = dec.candidates[0]; if (dec.d) out.d = dec.d.toString(); }
                        }
                        return out;
                    }
                }
            }
        }
    }
    if (n && e && e >= 3n && e <= 128n && input.d_low !== undefined && Number(input.known_bits) >= 16) {
        const dLow = parseBigInt(input.d_low);
        const w = Number(input.known_bits);
        if (dLow !== null) {
            const mod2w = 1n << BigInt(w);
            for (let kVal = 1; BigInt(kVal) < e; kVal++) {
                const kBig = BigInt(kVal);
                // k*p^2 - (k*(n + 1) - e*d_low + 1)*p + k*n ≡ 0 (mod 2^w)
                const c0 = kBig * n;
                const c1 = -(kBig * (n + 1n) - e * dLow + 1n);
                const c2 = kBig;
                const hRes = solveHensel({ modulus: mod2w.toString(), poly_coeffs: [c0.toString(), c1.toString(), c2.toString()] });
                for (const rObj of (hRes?.roots ?? []).slice(0, 16)) {
                    const copRes = solveCoppersmith({
                        n,
                        p_low: rObj.root,
                        known_bits: w,
                        e,
                        ...(c !== null ? { c } : {}),
                        cribs: extraCribs.join(','),
                    });
                    if (copRes?.ok && copRes.p) {
                        return { ...copRes, method: `partial_d_lsb_hensel_coppersmith(k=${kVal})` };
                    }
                }
            }
        }
    }

    // 7. Small e root (c + k*n)^(1/e)
    if (c !== null && e && e >= 2n && e <= 19n) {
        const maxK = n ? 4000 : 0;
        for (let k = 0; k <= maxK; k++) {
            const target = n ? c + BigInt(k) * n : c;
            const r = iroot(target, Number(e));
            if (r.exact) {
                return {
                    ok: true,
                    method: k === 0 ? `small_e_direct_root(e=${e})` : `small_e_k_multiple_root(e=${e}, k=${k})`,
                    plaintext: decodePlaintextInt(r.root, extraCribs),
                };
            }
        }
    }

    if (!n) {
        return { ok: false, error: 'Missing modulus n (or valid pem_path / (p,q) / n_list)' };
    }

    // 8. Wiener's Continued Fraction (large e, small d)
    if (e && e > isqrt(n)) {
        const w = wienerAttack(e, n);
        if (w) {
            const out = { ok: true, method: 'wiener_continued_fraction', p: w.p.toString(), q: w.q.toString(), d: w.d.toString() };
            if (c !== null) out.plaintext = decodePlaintextInt(modPow(c, w.d, n), extraCribs);
            return out;
        }
    }

    // 9. Small Prime / Multi-Prime Trial Division
    const trial = trialFactorAll(n);
    if (trial.factors.length >= 2 && trial.cofactor === trial.factors[trial.factors.length - 1] || (trial.factors.length >= 1 && trial.cofactor === 1n)) {
        const prod = trial.factors.reduce((acc, x) => acc * x, 1n);
        if (prod === n) {
            const out = { ok: true, method: `trial_division(${trial.factors.length}_factors)`, factors: trial.factors.map(x => x.toString()) };
            if (c !== null && e) {
                const dec = decryptWithFactors(c, e, trial.factors, extraCribs);
                if (dec) {
                    out.plaintext = dec.candidates[0];
                    out.allCandidates = dec.candidates;
                }
            }
            return out;
        }
    }

    // 10. Fermat Factorization (close p & q)
    const fermat = fermatFactor(n);
    if (fermat) {
        const out = { ok: true, method: 'fermat_close_primes', p: fermat[0].toString(), q: fermat[1].toString() };
        if (c !== null && e) {
            const dec = decryptWithFactors(c, e, fermat, extraCribs);
            if (dec) {
                out.plaintext = dec.candidates[0];
                out.allCandidates = dec.candidates;
            }
        }
        return out;
    }

    // 11. Pollard's p-1 & Brent-Pollard rho
    const factorCand = pollardPm1(n) ?? brentRho(n);
    if (factorCand && factorCand > 1n && factorCand < n) {
        const factors = [factorCand, n / factorCand];
        const out = { ok: true, method: 'pollard_factorization', p: factors[0].toString(), q: factors[1].toString() };
        if (c !== null && e) {
            const dec = decryptWithFactors(c, e, factors, extraCribs);
            if (dec) {
                out.plaintext = dec.candidates[0];
                out.allCandidates = dec.candidates;
            }
        }
        return out;
    }

    return {
        ok: false,
        n_bits: n.toString(2).length,
        n_dec: n.toString(10),
        ...(e ? { e_dec: e.toString(10) } : {}),
        ...(pemInfo ? { parsed_pem: true } : {}),
        error: 'Modulus resisted built-in polynomial/sub-exponential attacks (small-e, Fermat, Wiener, batch-GCD, dp-leak, trial, Pollard p-1/rho). Consider checking Factordb, Coppersmith small-roots (Sage/Python), or ROCA/LCG prime generation structure in challenge source.',
    };
}

// ───────────────────────── Classical Cipher Suite ─────────────────────────

const EN_FREQ = [
    0.08167, 0.01492, 0.02782, 0.04253, 0.12702, 0.02228, 0.02015, 0.06094, 0.06966,
    0.00153, 0.00772, 0.04025, 0.02406, 0.06749, 0.07507, 0.01929, 0.00095, 0.05987,
    0.06327, 0.09056, 0.02758, 0.00978, 0.02360, 0.00150, 0.01974, 0.00074,
];

function vigenereDecryptWithKey(text, key) {
    const cleanKey = key.toUpperCase().replace(/[^A-Z]/g, '');
    if (!cleanKey) return text;
    let ki = 0;
    let out = '';
    for (const ch of text) {
        const code = ch.charCodeAt(0);
        if (code >= 65 && code <= 90) {
            const shift = cleanKey.charCodeAt(ki++ % cleanKey.length) - 65;
            out += String.fromCharCode(((code - 65 - shift + 26) % 26) + 65);
        }
        else if (code >= 97 && code <= 122) {
            const shift = cleanKey.charCodeAt(ki++ % cleanKey.length) - 65;
            out += String.fromCharCode(((code - 97 - shift + 26) % 26) + 97);
        }
        else {
            out += ch;
        }
    }
    return out;
}

function scoreEnglishLogProb(text) {
    let score = 0;
    let count = 0;
    for (let i = 0; i < text.length; i++) {
        const up = text.charCodeAt(i) & ~32;
        if (up >= 65 && up <= 90) {
            score += Math.log(EN_FREQ[up - 65] + 1e-5);
            count++;
        }
    }
    return count ? score / count : -10;
}

// 2.6.22 检修：古典密码候选统一打分。以前 auto 不试 Caesar / ROT13 / Atbash / Affine（实测 6 个基础样例全漏），候选按加入顺序返回
// （键盘置换永远排第一）；而 Vigenère crib 锚定对多出来的列按单字母频率选位移——每列只有 1~2 个字母时全变成 'e'，
// "flag{eeeee_eeeo}" 的一元对数概率反而最高（过拟合），把真正的 L=1（就是 ROT13）挤出前 4。
// 改用卡方拟合：字母分布像英文才高分，全 'e' 这类退化输出会被重罚（≈7N）；再加标准 flag 前缀与常见英文单词命中。
const STD_FLAG_PREFIXES = ['flag', 'ctf', 'dasctf', 'bjd', 'actf', 'sctf', 'wmctf', 'ciscn', 'qctf', 'nssctf', 'moectf', 'hgame', 'xctf', 'buuctf', 'isctf', 'geek'];
const COMMON_WORDS = new Set(['the', 'and', 'flag', 'is', 'of', 'to', 'in', 'you', 'that', 'it', 'for', 'this', 'with', 'are', 'be', 'was', 'on', 'as', 'have', 'not', 'key', 'secret', 'password', 'hello', 'world', 'answer', 'here', 'your', 'we', 'can', 'will', 'from', 'by', 'or', 'but', 'all', 'what', 'so', 'if', 'its', 'my', 'an', 'at', 'one', 'do', 'get', 'well', 'done', 'congratulations', 'welcome', 'cipher', 'text', 'message', 'easy', 'simple', 'find', 'me', 'try', 'again', 'there', 'they', 'has', 'had']);
function englishFit(text) {
    const counts = new Array(26).fill(0);
    let n = 0;
    for (let i = 0; i < text.length; i++) {
        const up = text.charCodeAt(i) & ~32;
        if (up >= 65 && up <= 90) {
            counts[up - 65]++;
            n++;
        }
    }
    if (!n) return -40;
    let chi = 0;
    for (let i = 0; i < 26; i++) {
        const exp = n * EN_FREQ[i];
        chi += (counts[i] - exp) ** 2 / exp;
    }
    return -10 * Math.log1p(chi / n) + bigramFit(text);
}
// 英文最常见的 50 个双字母组合（占比 %，Norvig 语料统计）。Vigenère 的列是各自独立求解的，单字母统计（对数概率 / 卡方）
// 正是列求解器在优化的东西，所以总能被"拟合"出来；跨列的双字母结构求解器碰不到，是诚实的信号。
const EN_BIGRAMS = { th: 3.56, he: 3.07, in: 2.43, er: 2.05, an: 1.99, re: 1.85, on: 1.76, at: 1.49, en: 1.45, nd: 1.35, ti: 1.34, es: 1.34, or: 1.28, te: 1.2, of: 1.17, ed: 1.17, is: 1.13, it: 1.12, al: 1.09, ar: 1.07, st: 1.05, to: 1.04, nt: 1.04, ng: 0.95, se: 0.93, ha: 0.93, as: 0.87, ou: 0.87, io: 0.83, le: 0.83, ve: 0.83, co: 0.79, me: 0.79, de: 0.76, hi: 0.76, ri: 0.73, ro: 0.73, ic: 0.7, ne: 0.69, ea: 0.69, ra: 0.69, ce: 0.65, li: 0.62, ch: 0.6, ll: 0.58, be: 0.58, ma: 0.57, si: 0.55, om: 0.55, ur: 0.54 };
function bigramFit(text) {
    let sum = 0, m = 0;
    const s = String(text).toLowerCase();
    for (let i = 0; i + 1 < s.length; i++) {
        const a = s.charCodeAt(i), b = s.charCodeAt(i + 1);
        if (a < 97 || a > 122 || b < 97 || b > 122) continue; // 只算词内相邻字母
        sum += Math.log((EN_BIGRAMS[s[i] + s[i + 1]] ?? 0.04) / 100);
        m++;
    }
    if (!m) return 0;
    // 英文词内平均 ≈ ln(1%) ≈ −4.6，乱码 ≈ ln(0.04%) ≈ −7.8；映射到约 0（像英文）… −13（乱码）
    return 4 * (sum / m + 4.6);
}
function scoreClassicalCandidate(text, extraCribs = []) {
    const extra = extraCribs.map(s => String(s).replace(/[^A-Za-z0-9_]/g, '')).filter(Boolean);
    const lower = String(text).toLowerCase();
    let stdFlag = false;
    for (const p of [...STD_FLAG_PREFIXES, ...extra.map(s => s.toLowerCase())]) {
        let i = lower.indexOf(`${p}{`);
        while (i >= 0 && !stdFlag) {
            if (i === 0 || !/[a-z0-9]/.test(lower[i - 1])) stdFlag = true;
            i = lower.indexOf(`${p}{`, i + 1);
        }
        if (stdFlag) break;
    }
    if (!stdFlag && /(?:^|[^a-z0-9])[a-z]{0,8}ctf\{/.test(lower)) stdFlag = true;
    // flag{ 远比其他赛事前缀常见；312 个仿射密钥里偶尔会有一个把 4 个字母恰好映成 sctf{ 之类，给 flag{ 一点优先
    const plainFlag = stdFlag && /(?:^|[^a-z0-9])flag\{/.test(lower);
    const words = (lower.match(/[a-z]+/g) ?? []).filter(w => COMMON_WORDS.has(w)).length;
    const fit = englishFit(text);
    return { score: Number(((stdFlag ? 50 : 0) + (plainFlag ? 6 : 0) + Math.min(words, 10) * 3 + fit).toFixed(3)), stdFlag, fit: Number(fit.toFixed(3)) };
}
function shiftLetters(text, fn) {
    let out = '';
    for (const ch of text) {
        const code = ch.charCodeAt(0);
        if (code >= 65 && code <= 90) out += String.fromCharCode(65 + fn(code - 65));
        else if (code >= 97 && code <= 122) out += String.fromCharCode(97 + fn(code - 97));
        else out += ch;
    }
    return out;
}
/** 解密：明文 = 密文 − shift（ROT13 即 shift=13） */
function caesarDecrypt(text, shift) {
    const s = mod26(Number(shift) || 0);
    return shiftLetters(text, x => mod26(x - s));
}
function atbashDecrypt(text) {
    return shiftLetters(text, x => 25 - x);
}
const AFFINE_A = [1, 3, 5, 7, 9, 11, 15, 17, 19, 21, 23, 25];
/** 加密 c = a·p + b；解密 p = a⁻¹·(c − b) */
function affineDecrypt(text, a, b) {
    const inv = invMod26(a);
    if (inv === null) throw new Error(`affine a=${a} has no inverse mod 26 (a must be coprime with 26: ${AFFINE_A.join(', ')})`);
    return shiftLetters(text, x => mod26(inv * (x - b)));
}
function caesarFamilyCandidates(text, extraCribs = [], { caesar = true, atbash = true, affine = true } = {}) {
    const out = [];
    if (caesar) for (let s = 1; s < 26; s++) {
        const t = caesarDecrypt(text, s);
        out.push({ method: s === 13 ? 'rot13' : `caesar(shift=${s})`, key: String(s), text: t, flags: extractFlags(t, extraCribs) });
    }
    if (atbash) {
        const t = atbashDecrypt(text);
        out.push({ method: 'atbash', text: t, flags: extractFlags(t, extraCribs) });
    }
    if (affine) for (const a of AFFINE_A) {
        if (a === 1) continue; // a=1 就是 Caesar
        for (let b = 0; b < 26; b++) {
            if (a === 25 && b === 25) continue; // 就是 Atbash
            const t = affineDecrypt(text, a, b);
            out.push({ method: `affine(a=${a}, b=${b})`, key: `${a},${b}`, text: t, flags: extractFlags(t, extraCribs) });
        }
    }
    return out;
}
/**
 * Occam / MDL：同样解释得通时，参数少的更可信。①统计求解出来的密钥列（不是 crib 定死的）样本太少就是在"拟合噪声"：每列不到 6 个字母重罚、
 * 不到 12 个轻罚；②每个密钥参数一点代价（Atbash 0、Caesar 1、Affine 2、Vigenère L）——4 位 Vigenère 专门凑出 sctf{ 前缀，
 * 不该赢过 1 个位移就解释整段的 Caesar
 */
function overfitPenalty(c) {
    const free = Number(c?.freeCols) || 0;
    const per = Number(c?.perCol) || 0;
    const fitted = free ? free * (per < 6 ? 4 : per < 12 ? 1 : 0) : 0;
    const m = String(c?.method ?? '');
    const params = /^vigenere/.test(m) ? String(c?.key ?? '').length || 1 : /^affine/.test(m) ? 2 : /^(?:caesar|rot13)/.test(m) ? 1 : 0;
    return fitted + 1.5 * params;
}
/** 比最高分低这么多以上的候选不返回：答案明确时（flag 前缀 + 像英文，领先 ~30 分）剩下的都是噪声 */
const CLASSICAL_MARGIN = 20;
/**
 * 给候选打分、按明文去重（先加入的方法名优先——Caesar 先于等价的 Vigenère L=1）、按分数排序。
 * 2.6.22：只留与最高分相差 CLASSICAL_MARGIN 以内的（至少 1 个）。以前 10 个全给——312 个仿射密钥里总有一个碰巧把 4 个字母映成
 * qctf{ 之类，排第二，被「找到的 flag」显示和 flag 核验提醒当成候选 flag（实测 live：qctf{cjwb_slv}）。答案不明确时分数挤在一起，候选照样都在。
 */
function rankClassical(cands, extraCribs = [], limit = 10) {
    const seen = new Map();
    for (const c of cands) {
        const k = c.text;
        if (!k || seen.has(k)) continue;
        const sc = scoreClassicalCandidate(k, extraCribs);
        const pen = overfitPenalty(c);
        seen.set(k, { ...c, ...sc, ...(pen ? { score: Number((sc.score - pen).toFixed(3)), overfitPenalty: pen } : {}) });
    }
    const sorted = [...seen.values()].sort((a, b) => b.score - a.score);
    const floor = (sorted[0]?.score ?? 0) - CLASSICAL_MARGIN;
    return sorted.filter((c, i) => i === 0 || c.score >= floor).slice(0, limit);
}

function solveColBestShift(letters, kLen, col) {
    let bestShift = 0;
    let bestScore = -Infinity;
    for (let s = 0; s < 26; s++) {
        let lp = 0;
        for (let i = col; i < letters.length; i += kLen) {
            lp += Math.log(EN_FREQ[(letters[i] - s + 26) % 26] + 1e-5);
        }
        if (lp > bestScore) {
            bestScore = lp;
            bestShift = s;
        }
    }
    return bestShift;
}

function breakVigenereKeyless(text, extraCribs = []) {
    const letters = [];
    for (const ch of text) {
        const up = ch.toUpperCase().charCodeAt(0);
        if (up >= 65 && up <= 90) letters.push(up - 65);
    }
    const results = [];
    const seenKeys = new Set();
    const cribPrefixes = ['FLAG', 'DASCTF', 'CTF', 'BJD', 'ACTF', 'SCTF', 'WMCTF', 'CISCN', 'QCTF', ...extraCribs.map(s => s.replace(/[^A-Za-z]/g, '').toUpperCase()).filter(Boolean)];

    // Strategy A: Crib-assisted recovery anchored on any "<word>{" occurrence in ciphertext
    for (const m of text.matchAll(/([A-Za-z]{3,12})\{/g)) {
        const token = m[1].toUpperCase();
        const alphaBeforeToken = text.slice(0, m.index).replace(/[^A-Za-z]/g, '').length;
        for (const cp of cribPrefixes) {
            if (cp.length !== token.length) continue;
            for (let kLen = 1; kLen <= 12; kLen++) {
                const fixed = new Int8Array(kLen).fill(-1);
                let conflict = false;
                for (let j = 0; j < cp.length; j++) {
                    const col = (alphaBeforeToken + j) % kLen;
                    const shift = (token.charCodeAt(j) - cp.charCodeAt(j) + 26) % 26;
                    if (fixed[col] !== -1 && fixed[col] !== shift) {
                        conflict = true;
                        break;
                    }
                    fixed[col] = shift;
                }
                if (conflict) continue;
                let key = '';
                for (let col = 0; col < kLen; col++) {
                    const s = fixed[col] !== -1 ? fixed[col] : solveColBestShift(letters, kLen, col);
                    key += String.fromCharCode(65 + s);
                }
                if (seenKeys.has(key)) continue;
                seenKeys.add(key);
                const dec = vigenereDecryptWithKey(text, key);
                const logProb = Number(scoreEnglishLogProb(dec).toFixed(4));
                results.push({ method: `vigenere_crib_anchor(${cp}, L=${kLen})`, key, logProb, text: dec, flags: extractFlags(dec, extraCribs), freeCols: fixed.filter(x => x === -1).length, perCol: Number((letters.length / kLen).toFixed(1)) });
            }
        }
    }

    // Strategy B: Statistical IoC + Log-Likelihood column solver (keyLen 2..20)
    if (letters.length >= 16) {
        const maxK = Math.min(20, Math.floor(letters.length / 3));
        const scoredLengths = [];
        for (let kLen = 2; kLen <= maxK; kLen++) {
            let iocSum = 0;
            let validCols = 0;
            for (let col = 0; col < kLen; col++) {
                const counts = new Array(26).fill(0);
                let n = 0;
                for (let i = col; i < letters.length; i += kLen) {
                    counts[letters[i]]++;
                    n++;
                }
                if (n >= 2) {
                    let num = 0;
                    for (const c of counts) num += c * (c - 1);
                    iocSum += num / (n * (n - 1));
                    validCols++;
                }
            }
            if (validCols) scoredLengths.push({ kLen, ioc: iocSum / validCols });
        }
        scoredLengths.sort((a, b) => Math.abs(a.ioc - 0.0667) - Math.abs(b.ioc - 0.0667));
        for (const { kLen, ioc } of scoredLengths.slice(0, 6)) {
            let key = '';
            for (let col = 0; col < kLen; col++) {
                key += String.fromCharCode(65 + solveColBestShift(letters, kLen, col));
            }
            if (seenKeys.has(key)) continue;
            seenKeys.add(key);
            const dec = vigenereDecryptWithKey(text, key);
            const logProb = Number(scoreEnglishLogProb(dec).toFixed(4));
            results.push({ method: `vigenere_ioc(L=${kLen}, IoC=${ioc.toFixed(4)})`, key, logProb, text: dec, flags: extractFlags(dec, extraCribs), freeCols: kLen, perCol: Number((letters.length / kLen).toFixed(1)) });
        }
    }
    const stdFlagRe = /^(?:flag|ctf|dasctf|bjd|actf|sctf|wmctf|ciscn|qctf)\{/i;
    // 2.6.22：同为标准 flag 时以前按一元对数概率比——多余列被单字母频率"拟合"成全 'e' 的长密钥反而赢（过拟合）。改按卡方拟合。
    // 2.6.22：统计求解的列（不是 crib 定死的）每列不到 5 个字母时，那几位密钥纯属猜测，解出来的是噪声——直接不给，免得当成答案
    for (let i = results.length - 1; i >= 0; i--)
        if (results[i].freeCols > 0 && results[i].perCol < 5) results.splice(i, 1);
    for (const r of results) r.fit = Number((englishFit(r.text) - overfitPenalty(r)).toFixed(3));
    results.sort((a, b) => {
        const aStd = a.flags.some(f => stdFlagRe.test(f)) ? 1 : 0;
        const bStd = b.flags.some(f => stdFlagRe.test(f)) ? 1 : 0;
        if (bStd !== aStd) return bStd - aStd;
        return b.fit - a.fit;
    });
    return results.slice(0, 8);
}

function playfairDecrypt(ciphertext, keyword = '') {
    const seen = new Set();
    const grid = [];
    const seed = (keyword.toUpperCase() + 'ABCDEFGHIKLMNOPQRSTUVWXYZ').replace(/J/g, 'I').replace(/[^A-Z]/g, '');
    for (const ch of seed) {
        if (!seen.has(ch)) {
            seen.add(ch);
            grid.push(ch);
        }
    }
    const pos = new Map();
    grid.forEach((ch, idx) => pos.set(ch, [Math.floor(idx / 5), idx % 5]));
    const clean = ciphertext.toUpperCase().replace(/J/g, 'I').replace(/[^A-Z]/g, '');
    let out = '';
    for (let i = 0; i + 1 < clean.length; i += 2) {
        const [r1, c1] = pos.get(clean[i]);
        const [r2, c2] = pos.get(clean[i + 1]);
        if (r1 === r2) {
            out += grid[r1 * 5 + ((c1 + 4) % 5)] + grid[r2 * 5 + ((c2 + 4) % 5)];
        }
        else if (c1 === c2) {
            out += grid[((r1 + 4) % 5) * 5 + c1] + grid[((r2 + 4) % 5) * 5 + c2];
        }
        else {
            out += grid[r1 * 5 + c2] + grid[r2 * 5 + c1];
        }
    }
    return out;
}

function mod26(n) {
    return ((n % 26) + 26) % 26;
}

function invMod26(a) {
    const v = mod26(a);
    for (let x = 1; x < 26; x++) {
        if ((v * x) % 26 === 1) return x;
    }
    return null;
}

function hillDecrypt(ciphertext, keySpec) {
    let mat = [];
    if (Array.isArray(keySpec)) {
        mat = keySpec.map(Number);
    }
    else if (typeof keySpec === 'string') {
        const nums = keySpec.trim().split(/[\s,;]+/).filter(Boolean);
        if (nums.length === 4 || nums.length === 9) {
            if (nums.every(t => /^-?\d+$/.test(t))) mat = nums.map(Number);
        }
        if (!mat.length) {
            const alpha = keySpec.toUpperCase().replace(/[^A-Z]/g, '');
            if (alpha.length === 4 || alpha.length === 9) {
                mat = [...alpha].map(ch => ch.charCodeAt(0) - 65);
            }
        }
    }
    const dim = mat.length === 4 ? 2 : mat.length === 9 ? 3 : 0;
    if (!dim) throw new Error('Hill cipher requires a 2x2 (4 values/letters) or 3x3 (9 values/letters) key matrix');

    let inv = null;
    if (dim === 2) {
        const [a, b, c, d] = mat;
        const detInv = invMod26(a * d - b * c);
        if (detInv === null) throw new Error('Hill 2x2 key matrix determinant is not coprime with 26');
        inv = [d, -b, -c, a].map(v => mod26(v * detInv));
    }
    else {
        const [a, b, c, d, e, f, g, h, k] = mat;
        const det = a * (e * k - f * h) - b * (d * k - f * g) + c * (d * h - e * g);
        const detInv = invMod26(det);
        if (detInv === null) throw new Error('Hill 3x3 key matrix determinant is not coprime with 26');
        const adj = [
            e * k - f * h, -(b * k - c * h), b * f - c * e,
            -(d * k - f * g), a * k - c * g, -(a * f - c * d),
            d * h - e * g, -(a * h - b * g), a * e - b * d,
        ];
        inv = adj.map(v => mod26(v * detInv));
    }

    const letters = [];
    for (const ch of ciphertext) {
        const u = ch.toUpperCase().charCodeAt(0);
        if (u >= 65 && u <= 90) letters.push(u - 65);
    }
    while (letters.length % dim !== 0) letters.push(23); // pad 'X'

    const decodeMode = (rowVector) => {
        const out = [];
        for (let i = 0; i < letters.length; i += dim) {
            const vec = letters.slice(i, i + dim);
            for (let r = 0; r < dim; r++) {
                let sum = 0;
                for (let col = 0; col < dim; col++) {
                    sum += rowVector ? vec[col] * inv[col * dim + r] : inv[r * dim + col] * vec[col];
                }
                out.push(String.fromCharCode(65 + mod26(sum)));
            }
        }
        return out.join('');
    };

    return {
        columnVectorPlaintext: decodeMode(false),
        rowVectorPlaintext: decodeMode(true),
        inverseMatrix: inv,
    };
}

function autokeyDecrypt(ciphertext, key) {
    const cleanKey = String(key || '').toUpperCase().replace(/[^A-Z]/g, '');
    if (!cleanKey) throw new Error('Autokey cipher requires a non-empty alphabetic key');
    const stream = [...cleanKey].map(c => c.charCodeAt(0) - 65);
    let idx = 0;
    let out = '';
    for (const ch of ciphertext) {
        const code = ch.charCodeAt(0);
        if (code >= 65 && code <= 90) {
            const p = mod26((code - 65) - stream[idx++]);
            stream.push(p);
            out += String.fromCharCode(65 + p);
        }
        else if (code >= 97 && code <= 122) {
            const p = mod26((code - 97) - stream[idx++]);
            stream.push(p);
            out += String.fromCharCode(97 + p);
        }
        else {
            out += ch;
        }
    }
    return out;
}

function polybiusDecrypt(ciphertext, keyword = '') {
    const seen = new Set();
    const grid = [];
    const seed = (keyword.toUpperCase() + 'ABCDEFGHIKLMNOPQRSTUVWXYZ').replace(/J/g, 'I').replace(/[^A-Z]/g, '');
    for (const ch of seed) {
        if (!seen.has(ch)) {
            seen.add(ch);
            grid.push(ch);
        }
    }
    // Support tap code ("... .. / . ....") or digit pairs ("23 15 31 31 34" or "2315313134")
    let digits = '';
    if (/^[.\s/|-]+$/.test(ciphertext.trim()) && ciphertext.includes('.')) {
        const groups = ciphertext.trim().match(/\.+/g) || [];
        digits = groups.map(g => String(g.length)).join('');
    }
    else {
        digits = ciphertext.replace(/[^1-5]/g, '');
    }
    let out = '';
    for (let i = 0; i + 1 < digits.length; i += 2) {
        const r = Number(digits[i]) - 1;
        const c = Number(digits[i + 1]) - 1;
        if (r >= 0 && r < 5 && c >= 0 && c < 5) out += grid[r * 5 + c];
    }
    return out;
}

export function solveClassical(input = {}) {
    const cipher = String(input.cipher || 'auto').toLowerCase();
    const text = String(input.text || '');
    const key = input.key ?? '';
    const extraCribs = Array.isArray(input.cribs) ? input.cribs : String(input.cribs || '').split(',').map(s => s.trim()).filter(Boolean);
    if (!text.trim()) throw new Error('Classical cipher decoding requires non-empty "text"');

    if (cipher === 'vigenere' && key) {
        const pt = vigenereDecryptWithKey(text, String(key));
        return { ok: true, cipher: 'vigenere', key: String(key), plaintext: pt, flags: extractFlags(pt, extraCribs) };
    }
    if (cipher === 'vigenere' || cipher === 'vigenere_auto') {
        const cands = breakVigenereKeyless(text, extraCribs);
        return { ok: cands.length > 0, cipher: 'vigenere_auto', candidates: cands.slice(0, 6) };
    }
    if (cipher === 'playfair') {
        const pt = playfairDecrypt(text, String(key));
        return { ok: true, cipher: 'playfair', key: String(key), plaintext: pt, flags: extractFlags(pt, extraCribs) };
    }
    if (cipher === 'hill') {
        const h = hillDecrypt(text, key);
        return {
            ok: true,
            cipher: 'hill',
            inverseMatrix: h.inverseMatrix,
            columnVectorPlaintext: h.columnVectorPlaintext,
            rowVectorPlaintext: h.rowVectorPlaintext,
            flags: [...new Set([...extractFlags(h.columnVectorPlaintext, extraCribs), ...extractFlags(h.rowVectorPlaintext, extraCribs)])],
        };
    }
    if (cipher === 'autokey') {
        const pt = autokeyDecrypt(text, String(key));
        return { ok: true, cipher: 'autokey', key: String(key), plaintext: pt, flags: extractFlags(pt, extraCribs) };
    }
    if (cipher === 'polybius' || cipher === 'tap') {
        const pt = polybiusDecrypt(text, String(key));
        return { ok: true, cipher: 'polybius', plaintext: pt, flags: extractFlags(pt, extraCribs) };
    }
    if (cipher === 'route') {
        const cands = routeCipherDecrypt(text, String(key), extraCribs);
        return { ok: cands.length > 0, cipher: 'route', candidates: cands.slice(0, 10), flags: [...new Set(cands.flatMap(c => c.flags || []))] };
    }
    if (cipher === 'keyboard' || cipher === 'qwerty') {
        const cands = keyboardCipherDecrypt(text, extraCribs);
        return { ok: cands.length > 0, cipher: 'keyboard', candidates: cands, flags: [...new Set(cands.flatMap(c => c.flags || []))] };
    }
    // 2.6.22：Caesar / ROT13 / Atbash / Affine 以前没有专门入口（传了也悄悄落到 auto）
    if (cipher === 'rot13' || ((cipher === 'caesar' || cipher === 'shift') && String(key).trim() !== '')) {
        const shift = cipher === 'rot13' ? 13 : Number(String(key).trim());
        if (!Number.isInteger(shift)) throw new Error('caesar key must be an integer shift (plaintext = ciphertext − shift); omit key to try all 25');
        const pt = caesarDecrypt(text, shift);
        return { ok: true, cipher: cipher === 'rot13' ? 'rot13' : 'caesar', key: String(mod26(shift)), plaintext: pt, flags: extractFlags(pt, extraCribs) };
    }
    if (cipher === 'caesar' || cipher === 'shift') {
        const cands = rankClassical(caesarFamilyCandidates(text, extraCribs, { atbash: false, affine: false }), extraCribs, 8);
        return { ok: true, cipher: 'caesar', best: cands[0], candidates: cands };
    }
    if (cipher === 'atbash') {
        const pt = atbashDecrypt(text);
        return { ok: true, cipher: 'atbash', plaintext: pt, flags: extractFlags(pt, extraCribs) };
    }
    if (cipher === 'affine') {
        const m = String(key).match(/^\s*(\d+)\s*[,; ]\s*(\d+)\s*$/);
        if (m) {
            const pt = affineDecrypt(text, Number(m[1]), Number(m[2]));
            return { ok: true, cipher: 'affine', key: `${m[1]},${m[2]}`, plaintext: pt, flags: extractFlags(pt, extraCribs) };
        }
        if (String(key).trim()) throw new Error('affine key must be "a,b" (encryption c = a·p + b; a coprime with 26); omit key to try all 312');
        const cands = rankClassical(caesarFamilyCandidates(text, extraCribs), extraCribs, 8);
        return { ok: true, cipher: 'affine', best: cands[0], candidates: cands };
    }

    // auto mode: Caesar/ROT13/Atbash/Affine sweep, Polybius/Keyboard if digits/dots, Route grid, keyless Vigenere,
    // Playfair/Autokey when a key is given —— 2.6.22 起统一打分排序（卡方英文拟合 + 标准 flag 前缀 + 常见单词），不再按加入顺序
    const candidates = [...caesarFamilyCandidates(text, extraCribs)];
    if (/^[1-5\s,/|-]+$/.test(text.trim()) || (/^[.\s/|-]+$/.test(text.trim()) && text.includes('.'))) {
        const pb = polybiusDecrypt(text, String(key));
        if (pb.length >= 3) candidates.push({ method: 'polybius', text: pb, flags: extractFlags(pb, extraCribs) });
    }
    for (const kb of keyboardCipherDecrypt(text, extraCribs).slice(0, 3)) {
        candidates.push(kb);
    }
    for (const rt of routeCipherDecrypt(text, String(key), extraCribs).slice(0, 3)) {
        candidates.push(rt);
    }
    for (const v of breakVigenereKeyless(text, extraCribs).slice(0, 4)) {
        candidates.push(v);
    }
    if (key) {
        try {
            const pf = playfairDecrypt(text, String(key));
            candidates.push({ method: 'playfair', key: String(key), text: pf, flags: extractFlags(pf, extraCribs) });
        } catch { }
        try {
            const ak = autokeyDecrypt(text, String(key));
            candidates.push({ method: 'autokey', key: String(key), text: ak, flags: extractFlags(ak, extraCribs) });
        } catch { }
    }
    const ranked = rankClassical(candidates, extraCribs, 10);
    return { ok: ranked.length > 0, cipher: 'auto', best: ranked[0], candidates: ranked };
}

// ───────────────────────── 3. Route (曲路密码) & Keyboard (键盘密码) Solvers ─────────────────────────

function generateSpiralOrder(rows, cols, clockwise = true) {
    const order = [];
    let top = 0, bottom = rows - 1, left = 0, right = cols - 1;
    while (top <= bottom && left <= right) {
        if (clockwise) {
            for (let c = left; c <= right; c++) order.push(top * cols + c);
            top++;
            for (let r = top; r <= bottom; r++) order.push(r * cols + right);
            right--;
            if (top <= bottom) { for (let c = right; c >= left; c--) order.push(bottom * cols + c); bottom--; }
            if (left <= right) { for (let r = bottom; r >= top; r--) order.push(r * cols + left); left++; }
        }
        else {
            for (let r = top; r <= bottom; r++) order.push(r * cols + left);
            left++;
            for (let c = left; c <= right; c++) order.push(bottom * cols + c);
            bottom--;
            if (left <= right) { for (let r = bottom; r >= top; r--) order.push(r * cols + right); right--; }
            if (top <= bottom) { for (let c = right; c >= left; c--) order.push(top * cols + c); top++; }
        }
    }
    return order;
}

function generateSnakeOrder(rows, cols, byRow = true, altStart = false) {
    const order = [];
    if (byRow) {
        for (let r = 0; r < rows; r++) {
            const rev = ((r & 1) === 1) !== altStart;
            for (let k = 0; k < cols; k++) order.push(r * cols + (rev ? cols - 1 - k : k));
        }
    }
    else {
        for (let c = 0; c < cols; c++) {
            const rev = ((c & 1) === 1) !== altStart;
            for (let k = 0; k < rows; k++) order.push((rev ? rows - 1 - k : k) * cols + c);
        }
    }
    return order;
}

function applyPermutationReadAndInverse(chars, order) {
    const n = chars.length;
    const direct = new Array(n);
    const inv = new Array(n);
    for (let i = 0; i < n; i++) {
        direct[i] = chars[order[i]];
        inv[order[i]] = chars[i];
    }
    return [direct.join(''), inv.join('')];
}

function routeCipherDecrypt(text, keySpec = '', extraCribs = []) {
    const clean = text.replace(/\r?\n/g, '');
    const n = clean.length;
    if (n < 6 || n > 4096) return [];
    const dims = [];
    const mDim = /^(\d+)\s*[xX*,]\s*(\d+)$/.exec(String(keySpec || '').trim());
    if (mDim && Number(mDim[1]) * Number(mDim[2]) === n) {
        dims.push([Number(mDim[1]), Number(mDim[2])]);
    }
    else {
        for (let r = 2; r <= Math.min(n - 1, 128); r++) {
            if (n % r === 0) dims.push([r, n / r]);
        }
    }

    const seen = new Set();
    const out = [];
    const chars = [...clean];
    for (const [rows, cols] of dims) {
        const paths = [
            [`spiral_cw(${rows}x${cols})`, generateSpiralOrder(rows, cols, true)],
            [`spiral_ccw(${rows}x${cols})`, generateSpiralOrder(rows, cols, false)],
            [`snake_row(${rows}x${cols})`, generateSnakeOrder(rows, cols, true, false)],
            [`snake_row_alt(${rows}x${cols})`, generateSnakeOrder(rows, cols, true, true)],
            [`snake_col(${rows}x${cols})`, generateSnakeOrder(rows, cols, false, false)],
            [`transpose(${rows}x${cols})`, Array.from({ length: n }, (_, i) => (i % rows) * cols + Math.floor(i / rows))],
        ];
        for (const [name, order] of paths) {
            const [readPt, writeInvPt] = applyPermutationReadAndInverse(chars, order);
            for (const [tag, cand] of [[`${name}:read`, readPt], [`${name}:unwrite`, writeInvPt]]) {
                for (const s of [cand, [...cand].reverse().join('')]) {
                    const label = s === cand ? tag : `${tag}:rev`;
                    if (seen.has(s)) continue;
                    seen.add(s);
                    const flags = extractFlags(s, extraCribs);
                    const logProb = Number(scoreEnglishLogProb(s).toFixed(4));
                    out.push({ method: label, text: s, logProb, flags });
                }
            }
        }
    }
    out.sort((a, b) => (b.flags.length - a.flags.length) || (b.logProb - a.logProb));
    return out.slice(0, 12);
}

function keyboardCipherDecrypt(text, extraCribs = []) {
    const qwerty = 'qwertyuiopasdfghjklzxcvbnm';
    const abc = 'abcdefghijklmnopqrstuvwxyz';
    const rows = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'];
    const t9 = { '2': 'ABC', '3': 'DEF', '4': 'GHI', '5': 'JKL', '6': 'MNO', '7': 'PQRS', '8': 'TUV', '9': 'WXYZ' };
    const out = [];

    // 1. QWE -> ABC & ABC -> QWE substitution
    const mapSub = (src, dst) => {
        let res = '';
        for (const ch of text) {
            const lo = ch.toLowerCase();
            const idx = src.indexOf(lo);
            if (idx >= 0) res += ch === lo ? dst[idx] : dst[idx].toUpperCase();
            else res += ch;
        }
        return res;
    };
    const qweToAbc = mapSub(qwerty, abc);
    const abcToQwe = mapSub(abc, qwerty);
    if (qweToAbc !== text) out.push({ method: 'qwerty_to_abc', text: qweToAbc, flags: extractFlags(qweToAbc, extraCribs) });
    if (abcToQwe !== text) out.push({ method: 'abc_to_qwerty', text: abcToQwe, flags: extractFlags(abcToQwe, extraCribs) });

    // 2. Phone T9 multi-tap (`22 666 999` or `7777-33-222`) & two-digit (`21 22 23`)
    if (/^[0-9\s,/|-]+$/.test(text.trim())) {
        const groups = text.trim().split(/[\s,/|-]+/).filter(Boolean);
        if (groups.length >= 3 && groups.every(g => /^([2-9])\1{0,3}$/.test(g))) {
            const pt = groups.map(g => {
                const letters = t9[g[0]];
                return letters ? letters[(g.length - 1) % letters.length] : '?';
            }).join('');
            out.push({ method: 'phone_t9_multitap', text: pt, flags: extractFlags(pt, extraCribs) });
        }
        const pairs = text.replace(/[^0-9]/g, '');
        if (pairs.length >= 6 && pairs.length % 2 === 0) {
            let t9Pair = '', qwCoord = '';
            for (let i = 0; i < pairs.length; i += 2) {
                const a = Number(pairs[i]), b = Number(pairs[i + 1]);
                if (t9[String(a)] && b >= 1 && b <= t9[String(a)].length) t9Pair += t9[String(a)][b - 1];
                if (a >= 1 && a <= 3 && b >= 0) {
                    const col = b === 0 ? 9 : b - 1;
                    if (col < rows[a - 1].length) qwCoord += rows[a - 1][col].toUpperCase();
                }
            }
            if (t9Pair.length >= 3) out.push({ method: 'phone_t9_pair', text: t9Pair, flags: extractFlags(t9Pair, extraCribs) });
            if (qwCoord.length >= 3) out.push({ method: 'qwerty_row_col', text: qwCoord, flags: extractFlags(qwCoord, extraCribs) });
        }
    }
    out.sort((a, b) => b.flags.length - a.flags.length);
    return out;
}

// ───────────────────────── 4. PRNG Cryptanalysis (LCG Unknown m/a/c + MT19937 Untemper & State Clone) ─────────────────────────

function modPos(x, m) {
    return ((x % m) + m) % m;
}

function solveLinearCongruenceAll(a, b, m) {
    // Solve a * x ≡ b (mod m), returning up to 64 solutions modulo m
    const g = gcd(modPos(a, m), m);
    if (modPos(b, m) % g !== 0n) return [];
    if (g > 64n) return [];
    const m1 = m / g;
    const a1 = modPos(a / g, m1);
    const b1 = modPos(b / g, m1);
    const inv = modInv(a1, m1);
    if (inv === null) return [];
    const x0 = modPos(b1 * inv, m1);
    const sols = [];
    for (let k = 0n; k < g; k++) sols.push(x0 + k * m1);
    return sols;
}

function solveLcgStates(states, { mKnown = null, aKnown = null, cKnown = null, extraCribs = [] } = {}) {
    if (states.length < 3) return null;
    let m = mKnown;
    if (!m) {
        if (states.length < 5 && cKnown === null) return null;
        if (cKnown === 0n && states.length >= 3) {
            let g = 0n;
            for (let i = 1; i + 1 < states.length; i++) {
                const det = states[i + 1] * states[i - 1] - states[i] * states[i];
                if (det !== 0n) g = gcd(g, det < 0n ? -det : det);
            }
            m = g;
        }
        else {
            const diffs = [];
            for (let i = 0; i + 1 < states.length; i++) diffs.push(states[i + 1] - states[i]);
            let g = 0n;
            for (let i = 1; i + 1 < diffs.length; i++) {
                const det = diffs[i + 1] * diffs[i - 1] - diffs[i] * diffs[i];
                if (det !== 0n) g = gcd(g, det < 0n ? -det : det);
            }
            m = g;
        }
    }
    if (!m || m <= 1n) return null;

    // The determinant GCD is m times gcd(random quotients). Strip any small multiplier,
    // not only 2/3/5/7: a factor such as 11 otherwise makes recovery randomly fail.
    const maxS = states.reduce((acc, v) => (v > acc ? v : acc), 0n);
    if (!mKnown) {
        // 2.6.11：以前从 2 往上逐个试除、失败就跳过且不回头——gcd = 2·3·m 时，除 2 得 3m 校验不过被跳过，
        // 除 3 得 2m 却因模 2 的线性关系碰巧成立而通过，结果停在 2m（实测 300 次里 5 次恢复错模数）。
        // 现在把 ≤1000 的小因子部分完整分解，按“候选模数从小到大”逐个校验，取第一个能复现整段序列的
        const fits = (candM) => {
            const d0 = states[1] - states[0];
            const d1 = states[2] - states[1];
            return solveLinearCongruenceAll(d0, d1, candM).some(aCand => {
                const cCand = modPos(states[1] - aCand * states[0], candM);
                return states.every((s, idx) => idx === 0 || modPos(aCand * states[idx - 1] + cCand, candM) === s);
            });
        };
        const smooth = [];
        let rest = m;
        for (let p = 2n; p <= 1000n; p++) {
            if (rest % p !== 0n)
                continue;
            let e = 0;
            while (rest % p === 0n) {
                rest /= p;
                e++;
            }
            smooth.push([p, e]);
        }
        let divisors = [1n];
        for (const [p, e] of smooth) {
            const next = [];
            for (const d of divisors) {
                let pk = 1n;
                for (let i = 0; i <= e; i++, pk *= p)
                    next.push(d * pk);
            }
            divisors = next;
            if (divisors.length > 4096)
                break;
        }
        divisors.sort((x, y) => (x > y ? -1 : x < y ? 1 : 0)); // 约数越大 → 候选模数越小，先试
        for (const d of divisors) {
            if (d === 1n)
                break;
            const candM = m / d;
            if (candM > maxS && fits(candM)) {
                m = candM;
                break;
            }
        }
    }

    let a = aKnown;
    let c = cKnown;
    if (a === null) {
        const d0 = states[1] - states[0];
        const d1 = states[2] - states[1];
        const aCands = c === 0n ? solveLinearCongruenceAll(states[0], states[1], m) : solveLinearCongruenceAll(d0, d1, m);
        for (const candA of aCands) {
            const candC = c !== null ? modPos(c, m) : modPos(states[1] - candA * states[0], m);
            if (states.every((s, idx) => idx === 0 || modPos(candA * states[idx - 1] + candC, m) === s)) {
                a = candA;
                c = candC;
                break;
            }
        }
    }
    else if (c === null) {
        c = modPos(states[1] - a * states[0], m);
    }
    if (a === null || c === null) return null;
    if (!states.every((s, idx) => idx === 0 || modPos(a * states[idx - 1] + c, m) === s)) return null;

    const nextOutputs = [];
    let cur = states[states.length - 1];
    for (let i = 0; i < 8; i++) {
        cur = modPos(a * cur + c, m);
        nextOutputs.push(cur.toString());
    }

    const prevOutputs = [];
    const aInv = modInv(a, m);
    if (aInv !== null) {
        let p = states[0];
        for (let i = 0; i < 8; i++) {
            p = modPos((p - c) * aInv, m);
            prevOutputs.push(p.toString());
        }
    }

    const flags = new Set();
    for (const bigVal of [m, a, c, states[0], ...prevOutputs.map(BigInt), ...nextOutputs.map(BigInt)]) {
        if (bigVal > 256n) {
            for (const f of decodePlaintextInt(bigVal, extraCribs).flags) flags.add(f);
        }
    }

    return {
        ok: true,
        type: 'LCG',
        m: m.toString(),
        a: a.toString(),
        c: c.toString(),
        nextOutputs,
        previousStates: prevOutputs,
        flags: [...flags],
    };
}

const MTP_COMMON_BIGRAMS = new Set([
    'th', 'he', 'in', 'er', 'an', 're', 'on', 'at', 'en', 'nd', 'ti', 'es', 'or', 'te', 'of',
    'ed', 'is', 'it', 'al', 'ar', 'st', 'to', 'nt', 'ng', 'se', 'ha', 'as', 'ou', 'io', 'le',
    've', 'co', 'me', 'de', 'hi', 'ri', 'ro', 'ic', 'ne', 'ea', 'ra', 'ce', 'fl', 'la', 'ag', 'ct', 'tf',
]);

function mtpCharWeight(b) {
    if (b === 0x20) return 5.2;
    if (b === 0x65 || b === 0x74 || b === 0x61 || b === 0x6f || b === 0x69 || b === 0x6e || b === 0x73 || b === 0x68 || b === 0x72) return 4.5;
    if (b >= 0x61 && b <= 0x7a) return 3.6;
    if (b >= 0x41 && b <= 0x5a) return 2.5;
    if (b >= 0x30 && b <= 0x39) return 2.3;
    if (b === 0x2c || b === 0x2e || b === 0x27 || b === 0x2d || b === 0x5f || b === 0x7b || b === 0x7d || b === 0x3a || b === 0x3f || b === 0x21 || b === 0x0a) return 2.0;
    if (b >= 0x21 && b <= 0x7e) return 0.7;
    if (b === 0x09 || b === 0x0d) return 0.3;
    return -60.0;
}

function mtpBigramBonus(prev, cur) {
    if (prev < 0x20 || prev > 0x7e || cur < 0x20 || cur > 0x7e) return 0;
    if (prev === 0x20 && ((cur >= 0x41 && cur <= 0x5a) || (cur >= 0x61 && cur <= 0x7a))) return 1.8;
    if (((prev >= 0x61 && prev <= 0x7a) || prev === 0x2c || prev === 0x2e || prev === 0x3a) && cur === 0x20) return 1.8;
    if ((prev === 0x2e || prev === 0x21 || prev === 0x3f) && (cur >= 0x61 && cur <= 0x7a)) return -1.5;
    if (prev >= 0x61 && prev <= 0x7a && cur >= 0x41 && cur <= 0x5a) return -1.2;
    const pLow = prev >= 0x41 && prev <= 0x5a ? prev + 32 : prev;
    const cLow = cur >= 0x41 && cur <= 0x5a ? cur + 32 : cur;
    if (pLow >= 0x61 && pLow <= 0x7a && cLow >= 0x61 && cLow <= 0x7a) {
        const bg = String.fromCharCode(pLow, cLow);
        if (MTP_COMMON_BIGRAMS.has(bg)) return 2.4;
        return 0.4;
    }
    if (prev === 0x67 && cur === 0x7b) return 3.5; // g{
    if (prev === 0x66 && cur === 0x7b) return 3.0; // f{
    return 0;
}

/**
 * 2.6.0：多时本 / 流密码密钥流重用自动破译器（Multi-Time-Pad / Reused Stream Keystream Solver，action="mtp"）：
 * 融合列可打印对数似然 + 0x20 空格成对异或投票（Space-XOR）+ 横向双字母马尔可夫迭代优化 + Crib-Dragging 拖词固定。
 */
export function solveMultiTimePad(input = {}) {
    const rawList = input.ciphertexts ?? input.c_list ?? [];
    if (!Array.isArray(rawList) || rawList.length < 2) {
        return { ok: false, error: 'Multi-Time-Pad requires `ciphertexts` (or `c_list`) array with at least 2 hex/b64 ciphertexts encrypted under a reused stream keystream.' };
    }
    const cts = rawList.map(item => parseGcmBytes(item)).filter(b => b.length > 0);
    if (cts.length < 2) {
        return { ok: false, error: 'At least 2 non-empty ciphertexts are required for action="mtp".' };
    }
    const extraCribs = Array.isArray(input.cribs)
        ? input.cribs.map(s => String(s).trim()).filter(Boolean)
        : String(input.cribs || '').split(',').map(s => s.trim()).filter(Boolean);

    const maxLen = Math.max(...cts.map(b => b.length));
    const keystream = Buffer.alloc(maxLen, 0);
    const pinned = new Uint8Array(maxLen);
    const colTopCands = Array.from({ length: maxLen }, () => []);
    const colSpaceVotes = Array.from({ length: maxLen }, () => new Float64Array(256));

    // Apply any explicitly supplied known_plaintexts ({ "0": "Dear ...", ... } or array)
    const kpSrc = input.known_plaintexts ?? input.known_plaintext;
    if (kpSrc && typeof kpSrc === 'object') {
        const entries = Array.isArray(kpSrc) ? kpSrc.map((v, i) => [i, v]) : Object.entries(kpSrc);
        for (const [idxStr, val] of entries) {
            const idx = Number(idxStr);
            if (!Number.isInteger(idx) || idx < 0 || idx >= cts.length || val === undefined || val === null) continue;
            const pBuf = Buffer.isBuffer(val) ? val : parseGcmBytes(/^(?:hex:|0x|b64:|base64:|utf8:)/i.test(String(val)) ? val : `utf8:${val}`);
            const lim = Math.min(cts[idx].length, pBuf.length);
            for (let j = 0; j < lim; j++) {
                keystream[j] = cts[idx][j] ^ pBuf[j];
                pinned[j] = 1;
            }
        }
    }

    // Pass 1: Per-column Space-XOR voting + character log-likelihood
    let confidentColumns = 0;
    for (let j = 0; j < maxLen; j++) {
        if (pinned[j]) {
            confidentColumns++;
            colTopCands[j] = [keystream[j]];
            continue;
        }
        const active = [];
        for (let i = 0; i < cts.length; i++) {
            if (j < cts[i].length) active.push(cts[i][j]);
        }
        // Pairwise Space-XOR votes: if c_a ^ c_b is in [A-Za-z] (or 0x00 for two aligned spaces), p_a is likely 0x20!
        const spaceVotes = colSpaceVotes[j];
        if (active.length >= 3) {
            for (let a = 0; a < active.length; a++) {
                let alphaHits = 0;
                let zeroHits = 0;
                for (let b = 0; b < active.length; b++) {
                    if (a === b) continue;
                    const x = active[a] ^ active[b];
                    if ((x >= 0x41 && x <= 0x5a) || (x >= 0x61 && x <= 0x7a)) alphaHits++;
                    else if (x === 0) zeroHits++;
                }
                const totalHits = alphaHits + zeroHits;
                if (alphaHits >= 2 && totalHits >= Math.ceil((active.length - 1) * 0.6)) {
                    // Gentle tie-breaker (mtpCharWeight already awards +5.2 for 0x20; excessive weight lets '!' 0x21 masquerade as 0x20!)
                    spaceVotes[active[a] ^ 0x20] += alphaHits * 0.75 + zeroHits * 0.5;
                }
            }
        }

        const scored = [];
        for (let k = 0; k < 256; k++) {
            let sc = spaceVotes[k];
            let allPrintable = true;
            for (let a = 0; a < active.length; a++) {
                const p = active[a] ^ k;
                const w = mtpCharWeight(p) + (j === 0 && p >= 0x41 && p <= 0x5a ? 2.2 : 0);
                if (w < -10) allPrintable = false;
                sc += w;
            }
            scored.push({ k, sc, allPrintable });
        }
        scored.sort((a, b) => b.sc - a.sc);
        keystream[j] = scored[0].k;
        const printablePool = scored.filter(x => x.allPrintable).slice(0, 12).map(x => x.k);
        colTopCands[j] = printablePool.length ? printablePool : [scored[0].k];
        if (scored[0].allPrintable && (scored.length < 2 || scored[0].sc - scored[1].sc >= 2.5)) {
            confidentColumns++;
        }
    }

    // Pass 2: Crib-dragging across all messages & offsets for default + user cribs
    const dragCribs = [...new Set(['flag{', 'FLAG{', 'ctf{', 'CTF{', 'DASCTF{', ...extraCribs.filter(c => c.length >= 4)])];
    const cribMatches = [];
    for (const cribStr of dragCribs) {
        const cribBuf = Buffer.from(cribStr, 'utf8');
        if (cribBuf.length < 4 || cribBuf.length > maxLen) continue;
        for (let mIdx = 0; mIdx < cts.length; mIdx++) {
            const ct = cts[mIdx];
            for (let pos = 0; pos + cribBuf.length <= ct.length; pos++) {
                let valid = true;
                const ksSlice = Buffer.allocUnsafe(cribBuf.length);
                for (let t = 0; t < cribBuf.length; t++) {
                    const ksByte = ct[pos + t] ^ cribBuf[t];
                    if (pinned[pos + t] && keystream[pos + t] !== ksByte) { valid = false; break; }
                    ksSlice[t] = ksByte;
                    for (let other = 0; other < cts.length; other++) {
                        if (other === mIdx || pos + t >= cts[other].length) continue;
                        const pByte = cts[other][pos + t] ^ ksByte;
                        if (mtpCharWeight(pByte) < -10) { valid = false; break; }
                    }
                    if (!valid) break;
                }
                if (!valid) continue;
                // Compare total column score (including Space-XOR votes!) of ksSlice vs Pass-1 keystream
                let candColScore = 0;
                let baseColScore = 0;
                for (let t = 0; t < cribBuf.length; t++) {
                    const col = pos + t;
                    candColScore += colSpaceVotes[col][ksSlice[t]];
                    baseColScore += colSpaceVotes[col][keystream[col]];
                    for (let msgI = 0; msgI < cts.length; msgI++) {
                        if (col >= cts[msgI].length) continue;
                        candColScore += mtpCharWeight(cts[msgI][col] ^ ksSlice[t]);
                        baseColScore += mtpCharWeight(cts[msgI][col] ^ keystream[col]);
                    }
                }
                // Only record plausible crib placements that don't degrade Pass-1 + Space-XOR likelihood
                if (candColScore >= baseColScore - cribBuf.length * 1.5) {
                    cribMatches.push({
                        crib: cribStr,
                        messageIndex: mIdx,
                        offset: pos,
                        scoreDelta: Math.round((candColScore - baseColScore) * 100) / 100,
                        ksSlice,
                    });
                }
            }
        }
    }
    cribMatches.sort((a, b) => b.scoreDelta - a.scoreDelta);
    const pinnedFlagStarts = [];
    for (const cm of cribMatches) {
        // Only pin if this crib placement genuinely improves (or ties within 0.2/byte on user cribs) joint likelihood and doesn't conflict
        const minDelta = extraCribs.includes(cm.crib) ? -cm.crib.length * 0.3 : 0.5;
        if (cm.scoreDelta < minDelta) continue;
        let conflict = false;
        for (let t = 0; t < cm.ksSlice.length; t++) {
            if (pinned[cm.offset + t] && keystream[cm.offset + t] !== cm.ksSlice[t]) { conflict = true; break; }
        }
        if (conflict) continue;
        for (let t = 0; t < cm.ksSlice.length; t++) {
            keystream[cm.offset + t] = cm.ksSlice[t];
            pinned[cm.offset + t] = 1;
        }
        if (cm.crib.endsWith('{')) pinnedFlagStarts.push(cm);
    }
    // Also detect flag{ starts that Pass 1 already solved natively!
    for (let mIdx = 0; mIdx < cts.length; mIdx++) {
        const preview = Buffer.from(cts[mIdx].map((b, j) => b ^ keystream[j])).toString('latin1');
        for (const fm of preview.matchAll(/\b(?:flag|ctf|dasctf)\{/gi)) {
            pinnedFlagStarts.push({ crib: fm[0], messageIndex: mIdx, offset: fm.index });
        }
    }

    // Pass 3: 3-round horizontal bigram + Space-XOR coordinate-ascent refinement on unpinned columns
    for (let iter = 0; iter < 3; iter++) {
        for (let j = 0; j < maxLen; j++) {
            if (pinned[j] || colTopCands[j].length <= 1) continue;
            let bestK = keystream[j];
            let bestTotal = -1e12;
            const sv = colSpaceVotes[j];
            for (const candK of colTopCands[j]) {
                let sc = sv[candK];
                for (let i = 0; i < cts.length; i++) {
                    if (j >= cts[i].length) continue;
                    const curP = cts[i][j] ^ candK;
                    sc += mtpCharWeight(curP) + (j === 0 && curP >= 0x41 && curP <= 0x5a ? 2.2 : 0);
                    if (j > 0) sc += mtpBigramBonus(cts[i][j - 1] ^ keystream[j - 1], curP);
                    if (j + 1 < cts[i].length) sc += mtpBigramBonus(curP, cts[i][j + 1] ^ keystream[j + 1]);
                }
                for (const fs of pinnedFlagStarts) {
                    if (j >= fs.offset + fs.crib.length && j < Math.min(cts[fs.messageIndex].length, fs.offset + 56)) {
                        // Check if brace already closed before j
                        let closed = false;
                        for (let p = fs.offset + fs.crib.length; p < j; p++) {
                            if ((cts[fs.messageIndex][p] ^ keystream[p]) === 0x7d) { closed = true; break; }
                        }
                        if (!closed) {
                            const fp = cts[fs.messageIndex][j] ^ candK;
                            if ((fp >= 0x61 && fp <= 0x7a) || (fp >= 0x30 && fp <= 0x39) || fp === 0x5f || fp === 0x2d) sc += 3.0;
                            else if (fp === 0x7d || (fp >= 0x41 && fp <= 0x5a)) sc += 2.2;
                            else sc -= 8.0;
                        }
                    }
                }
                if (sc > bestTotal) {
                    bestTotal = sc;
                    bestK = candK;
                }
            }
            keystream[j] = bestK;
        }
    }

    // Pass 4: Printable-verified closing '}' recovery when an open `flag{[A-Za-z0-9_-]{4,}` hits a non-flag boundary byte
    for (let mIdx = 0; mIdx < cts.length; mIdx++) {
        const curStr = Buffer.from(cts[mIdx].map((b, j) => b ^ keystream[j])).toString('latin1');
        for (const mOpen of curStr.matchAll(/\b(?:flag|ctf|dasctf)\{[A-Za-z0-9_-]{4,64}/gi)) {
            const closeCol = mOpen.index + mOpen[0].length;
            if (closeCol >= cts[mIdx].length || pinned[closeCol]) continue;
            if ((cts[mIdx][closeCol] ^ keystream[closeCol]) === 0x7d) continue;
            const candCloseK = cts[mIdx][closeCol] ^ 0x7d;
            let allPeersPrintable = true;
            for (let i = 0; i < cts.length; i++) {
                if (closeCol >= cts[i].length) continue;
                const pb = cts[i][closeCol] ^ candCloseK;
                if (pb < 0x20 || pb > 0x7e) { allPeersPrintable = false; break; }
            }
            if (allPeersPrintable) {
                keystream[closeCol] = candCloseK;
            }
        }
    }

    const flags = new Set();
    const plaintexts = cts.map((ct, idx) => {
        const pt = Buffer.allocUnsafe(ct.length);
        for (let j = 0; j < ct.length; j++) pt[j] = ct[j] ^ keystream[j];
        const text = pt.toString('utf8');
        for (const f of extractFlags(text, extraCribs)) flags.add(f);
        return {
            index: idx,
            length: ct.length,
            text,
            hex: pt.toString('hex'),
        };
    });

    return {
        ok: true,
        method: 'mtp_space_xor_bigram_crib_solver',
        messageCount: cts.length,
        maxLen,
        confidentColumns,
        confidenceRatio: Math.round((confidentColumns / Math.max(1, maxLen)) * 1000) / 1000,
        keystreamHex: keystream.toString('hex'),
        plaintexts,
        ...(cribMatches.length ? { cribMatches: cribMatches.slice(0, 12).map(({ crib, messageIndex, offset, scoreDelta }) => ({ crib, messageIndex, offset, scoreDelta })) } : {}),
        flags: [...flags],
    };
}

function untemperRight(y, shift) {
    let x = y >>> 0;
    for (let i = shift; i < 32; i += shift) x = (y ^ (x >>> shift)) >>> 0;
    return x >>> 0;
}

function untemperLeftMask(y, shift, mask) {
    let x = y >>> 0;
    let curMask = ((1 << shift) - 1) >>> 0;
    for (let pos = 0; pos < 32; pos += shift) {
        const part = ((x << shift) & mask & (curMask << shift)) >>> 0;
        x = (x ^ part) >>> 0;
    }
    // Exact bit-by-bit verification pass for 32 bits
    let exact = 0;
    for (let bit = 0; bit < 32; bit++) {
        const yBit = (y >>> bit) & 1;
        const shifted = bit >= shift ? (((exact >>> (bit - shift)) & 1) & ((mask >>> bit) & 1)) : 0;
        exact |= ((yBit ^ shifted) & 1) << bit;
    }
    return exact >>> 0;
}

export function untemperMt19937(val) {
    let y = Number(BigInt(val) & 0xffffffffn) >>> 0;
    y = untemperRight(y, 18);
    y = untemperLeftMask(y, 15, 0xefc60000);
    y = untemperLeftMask(y, 7, 0x9d2c5680);
    y = untemperRight(y, 11);
    return y >>> 0;
}

function temperMt19937(val) {
    let y = val >>> 0;
    y ^= y >>> 11;
    y ^= (y << 7) & 0x9d2c5680;
    y ^= (y << 15) & 0xefc60000;
    y ^= y >>> 18;
    return y >>> 0;
}

function solveMt19937Outputs(nums, extraCribs = []) {
    if (!nums.length || nums.some(v => v < 0n || v > 0xffffffffn)) return null;
    const untempered = nums.map(v => untemperMt19937(v));
    const flags = new Set();

    // Check if untempered state words directly pack ASCII flag bytes (big-endian & little-endian 4B chunks)
    const beBuf = Buffer.allocUnsafe(untempered.length * 4);
    const leBuf = Buffer.allocUnsafe(untempered.length * 4);
    for (let i = 0; i < untempered.length; i++) {
        beBuf.writeUInt32BE(untempered[i], i * 4);
        leBuf.writeUInt32LE(untempered[i], i * 4);
    }
    for (const f of extractFlags(beBuf.toString('latin1'), extraCribs)) flags.add(f);
    for (const f of extractFlags(leBuf.toString('latin1'), extraCribs)) flags.add(f);

    let nextOutputs = [];
    if (untempered.length >= 624) {
        const mt = Uint32Array.from(untempered.slice(untempered.length - 624));
        // Twist once to generate next 624 state words
        const nextMt = new Uint32Array(624);
        for (let i = 0; i < 624; i++) {
            const y = ((mt[i] & 0x80000000) | (mt[(i + 1) % 624] & 0x7fffffff)) >>> 0;
            nextMt[i] = (mt[(i + 397) % 624] ^ (y >>> 1) ^ ((y & 1) ? 0x9908b0df : 0)) >>> 0;
        }
        nextOutputs = Array.from(nextMt.slice(0, 16), v => temperMt19937(v));
    }

    return {
        ok: true,
        type: 'MT19937',
        observedCount: untempered.length,
        fullStateCloned: untempered.length >= 624,
        untemperedPreview: untempered.slice(0, 16),
        untemperedAsciiBE: beBuf.subarray(0, 128).toString('latin1').replace(/[^\x20-\x7e]/g, '.'),
        untemperedAsciiLE: leBuf.subarray(0, 128).toString('latin1').replace(/[^\x20-\x7e]/g, '.'),
        nextOutputs,
        flags: [...flags],
    };
}


export function solvePrng(input = {}) {
    const mode = String(input.prng_mode || input.cipher || 'auto').toLowerCase();
    const extraCribs = Array.isArray(input.cribs) ? input.cribs : String(input.cribs || '').split(',').map(s => s.trim()).filter(Boolean);

    // LFSR mode (can accept hex/base64 keystream even without integer array `outputs`)
    if (mode === 'lfsr' || input.keystream_hex || (input.mask !== undefined && mode !== 'lcg')) {
        const lfsr = solveLfsrStream(input, extraCribs);
        if (lfsr?.ok || mode === 'lfsr') return lfsr || { ok: false, type: 'LFSR', error: 'Could not recover consistent GF(2) LFSR state' };
    }

    const rawList = Array.isArray(input.outputs)
        ? input.outputs
        : String(input.outputs ?? input.text ?? '').match(/(?:0x[0-9a-fA-F]+|-?\d+)/g) || [];
    const states = rawList.map(parseBigInt).filter(v => v !== null);
    if (!states.length) throw new Error('PRNG solver requires "outputs" (array or text list of observed integers) or "keystream_hex" (for LFSR)');

    const mKnown = parseBigInt(input.m ?? input.n);
    const aKnown = parseBigInt(input.a);
    const cKnown = parseBigInt(input.c ?? input.b);
    const shiftBits = Number(input.shift ?? input.trunc_bits ?? 0);

    // Truncated LCG (Hidden Number Problem via exact BigInt LLL!)
    if (mode === 'truncated_lcg' || (shiftBits > 0 && mKnown && aKnown)) {
        const tlcg = solveTruncatedLcgHnp(states, { m: mKnown, a: aKnown, c: cKnown ?? 0n, shift: shiftBits, extraCribs });
        if (tlcg?.ok || mode === 'truncated_lcg') {
            return tlcg || { ok: false, type: 'TRUNCATED_LCG', error: 'LLL HNP lattice did not yield a state matching all truncated outputs (verify shift bits, m, a, c)' };
        }
    }

    if (mode === 'lcg') {
        const lcg = solveLcgStates(states, { mKnown, aKnown, cKnown, extraCribs });
        return lcg || { ok: false, type: 'LCG', error: 'Could not recover consistent LCG (m, a, c) — provide >=5 consecutive outputs (or known m)' };
    }
    if (mode === 'mt19937' || mode === 'mt') {
        const mt = solveMt19937Outputs(states, extraCribs);
        return mt || { ok: false, type: 'MT19937', error: 'Outputs exceed 32-bit unsigned MT19937 range' };
    }

    const lcg = solveLcgStates(states, { mKnown, aKnown, cKnown, extraCribs });
    if (lcg?.ok) return lcg;
    const mt = solveMt19937Outputs(states, extraCribs);
    if (mt?.ok) return mt;
    return { ok: false, error: 'Neither LCG congruence nor 32-bit MT19937 matched the provided outputs' };
}

// ───────────────────────── 5. Exact BigInt LLL Lattice Reduction, Truncated-LCG HNP & GF(2) LFSR ─────────────────────────

function ratNorm([n, d]) {
    if (n === 0n) return [0n, 1n];
    if (d < 0n) { n = -n; d = -d; }
    const g = gcd(n < 0n ? -n : n, d);
    return [n / g, d / g];
}
const ratAdd = ([a, b], [c, d]) => ratNorm([a * d + c * b, b * d]);
const ratSub = ([a, b], [c, d]) => ratNorm([a * d - c * b, b * d]);
const ratMul = ([a, b], [c, d]) => ratNorm([a * c, b * d]);
const ratDiv = ([a, b], [c, d]) => ratNorm([a * d, b * c]);
const ratGeq = ([a, b], [c, d]) => a * d >= c * b;
function ratRoundNearest([n, d]) {
    // Round n/d to nearest BigInt (ties towards +inf)
    if (n >= 0n) return (2n * n + d) / (2n * d);
    return -((2n * (-n) + d - 1n) / (2n * d));
}

function bigBitLen(x) {
    const a = x < 0n ? -x : x;
    return a === 0n ? 0 : a.toString(2).length;
}

// Arbitrary-exponent 53-bit mantissa floating-point ({ m, e } = m * 2^e) for fast overflow-free GSO on 512..8192-bit lattices
function bfNorm(m, e) {
    if (m === 0 || !Number.isFinite(m)) return { m: 0, e: 0 };
    const lg = Math.floor(Math.log2(Math.abs(m)));
    return { m: m * Math.pow(2, -lg), e: e + lg };
}
function bfFromBig(x) {
    if (x === 0n) return { m: 0, e: 0 };
    const neg = x < 0n;
    const a = neg ? -x : x;
    const bl = a.toString(2).length;
    if (bl <= 53) return bfNorm(neg ? -Number(a) : Number(a), 0);
    const sh = bl - 53;
    const top = Number(a >> BigInt(sh));
    return bfNorm(neg ? -top : top, sh);
}
function bfAdd(a, b) {
    if (a.m === 0) return b;
    if (b.m === 0) return a;
    if (a.e < b.e) { const t = a; a = b; b = t; }
    const diff = a.e - b.e;
    if (diff > 60) return a;
    return bfNorm(a.m + b.m * Math.pow(2, -diff), a.e);
}
function bfSub(a, b) { return bfAdd(a, { m: -b.m, e: b.e }); }
function bfMul(a, b) {
    if (a.m === 0 || b.m === 0) return { m: 0, e: 0 };
    return bfNorm(a.m * b.m, a.e + b.e);
}
function bfDiv(a, b) {
    if (a.m === 0 || b.m === 0) return { m: 0, e: 0 };
    return bfNorm(a.m / b.m, a.e - b.e);
}
function bfGeq(a, b) { return bfSub(a, b).m >= 0; }
function bfRoundBig(a) {
    if (a.m === 0) return 0n;
    if (a.e < -1) return 0n;
    if (a.e <= 51) return BigInt(Math.round(a.m * Math.pow(2, a.e)));
    const sh = a.e - 51;
    return BigInt(Math.round(a.m * Math.pow(2, 51))) << BigInt(sh);
}

function lllReduceBigFast(B, { delta = 0.99, maxIters = 25000 } = {}) {
    const n = B.length;
    const m = B[0].length;
    const computeFastGso = () => {
        const Bf = B.map(row => row.map(bfFromBig));
        const Bstar = [];
        const mu = Array.from({ length: n }, () => Array.from({ length: n }, () => ({ m: 0, e: 0 })));
        const Bnorm = new Array(n).fill({ m: 0, e: 0 });
        for (let i = 0; i < n; i++) {
            const v = Bf[i].slice();
            for (let j = 0; j < i; j++) {
                if (Bnorm[j].m <= 0) continue;
                let dot = { m: 0, e: 0 };
                for (let c = 0; c < m; c++) dot = bfAdd(dot, bfMul(Bf[i][c], Bstar[j][c]));
                mu[i][j] = bfDiv(dot, Bnorm[j]);
                for (let c = 0; c < m; c++) v[c] = bfSub(v[c], bfMul(mu[i][j], Bstar[j][c]));
            }
            Bstar.push(v);
            let ns = { m: 0, e: 0 };
            for (let c = 0; c < m; c++) ns = bfAdd(ns, bfMul(v[c], v[c]));
            Bnorm[i] = ns;
        }
        return { mu, Bnorm };
    };

    let { mu, Bnorm } = computeFastGso();
    let k = 1;
    let iters = 0;
    const bfDelta = bfNorm(delta, 0);
    while (k < n && iters < maxIters) {
        iters++;
        let hugeStep = false;
        for (let j = k - 1; j >= 0; j--) {
            if (Bnorm[j].m <= 0) continue;
            const r = bfRoundBig(mu[k][j]);
            if (r !== 0n) {
                if (mu[k][j].e > 48) hugeStep = true;
                for (let c = 0; c < m; c++) B[k][c] -= r * B[j][c];
                const rBf = bfFromBig(r);
                mu[k][j] = bfSub(mu[k][j], rBf);
                for (let i = 0; i < j; i++) mu[k][i] = bfSub(mu[k][i], bfMul(rBf, mu[j][i]));
            }
        }
        if (hugeStep) {
            // Re-orthogonalize when >48 bits were cancelled so precision stays sharp
            ({ mu, Bnorm } = computeFastGso());
            continue;
        }
        const muSq = bfMul(mu[k][k - 1], mu[k][k - 1]);
        const rhs = bfMul(bfSub(bfDelta, muSq), Bnorm[k - 1]);
        if (bfGeq(Bnorm[k], rhs)) {
            k++;
        }
        else {
            const tmp = B[k]; B[k] = B[k - 1]; B[k - 1] = tmp;
            ({ mu, Bnorm } = computeFastGso());
            k = Math.max(1, k - 1);
        }
    }
    return { basis: B, iterations: iters };
}

export function lllReduceBasis(rawBasis, { deltaNum = 99n, deltaDen = 100n, maxIters = 25000 } = {}) {
    if (!Array.isArray(rawBasis) || rawBasis.length < 2) {
        throw new Error('LLL requires a 2D basis matrix with at least 2 rows');
    }
    const n = rawBasis.length;
    const m = rawBasis[0]?.length || 0;
    if (n > 48 || m < 2 || m > 48) {
        throw new Error(`LLL matrix dimension (${n}x${m}) outside safe pure-BigInt bounds (2..48)`);
    }
    let maxBits = 0;
    const B = rawBasis.map(row => {
        if (!Array.isArray(row) || row.length !== m) throw new Error('All LLL basis rows must have identical column count');
        return row.map(v => {
            const bi = parseBigInt(v);
            if (bi === null) throw new Error(`Invalid integer entry in LLL basis: ${v}`);
            const bl = bigBitLen(bi);
            if (bl > maxBits) maxBits = bl;
            return bi;
        });
    });
    if (maxBits > 180) {
        return lllReduceBigFast(B, { delta: Number(deltaNum) / Number(deltaDen), maxIters });
    }

    const computeGso = () => {
        const Bstar = [];
        const mu = Array.from({ length: n }, () => Array.from({ length: n }, () => [0n, 1n]));
        const Bnorm = new Array(n).fill([0n, 1n]);
        for (let i = 0; i < n; i++) {
            const v = B[i].map(x => [x, 1n]);
            for (let j = 0; j < i; j++) {
                if (Bnorm[j][0] === 0n) continue;
                let dot = [0n, 1n];
                for (let c = 0; c < m; c++) {
                    dot = ratAdd(dot, [B[i][c] * Bstar[j][c][0], Bstar[j][c][1]]);
                }
                mu[i][j] = ratDiv(dot, Bnorm[j]);
                for (let c = 0; c < m; c++) {
                    v[c] = ratSub(v[c], ratMul(mu[i][j], Bstar[j][c]));
                }
            }
            Bstar.push(v);
            let normSq = [0n, 1n];
            for (let c = 0; c < m; c++) normSq = ratAdd(normSq, ratMul(v[c], v[c]));
            Bnorm[i] = normSq;
        }
        return { Bstar, mu, Bnorm };
    };

    let { mu, Bnorm } = computeGso();
    let k = 1;
    let iters = 0;
    const delta = [BigInt(deltaNum), BigInt(deltaDen)];

    while (k < n && iters < maxIters) {
        iters++;
        for (let j = k - 1; j >= 0; j--) {
            if (Bnorm[j][0] === 0n) continue;
            const r = ratRoundNearest(mu[k][j]);
            if (r !== 0n) {
                for (let c = 0; c < m; c++) B[k][c] -= r * B[j][c];
                mu[k][j] = ratSub(mu[k][j], [r, 1n]);
                for (let i = 0; i < j; i++) {
                    mu[k][i] = ratSub(mu[k][i], ratMul([r, 1n], mu[j][i]));
                }
            }
        }
        const muSq = ratMul(mu[k][k - 1], mu[k][k - 1]);
        const rhs = ratMul(ratSub(delta, muSq), Bnorm[k - 1]);
        if (ratGeq(Bnorm[k], rhs)) {
            k++;
        }
        else {
            const tmp = B[k];
            B[k] = B[k - 1];
            B[k - 1] = tmp;
            ({ mu, Bnorm } = computeGso());
            k = Math.max(1, k - 1);
        }
    }
    return { basis: B, iterations: iters };
}

// ───────────────────────── 2.3.0: Univariate Modular Small-Root Coppersmith (Howgrave-Graham + LLL) ─────────────────────────

function polyMulMod(a, b, mod) {
    const out = new Array(a.length + b.length - 1).fill(0n);
    for (let i = 0; i < a.length; i++) {
        if (a[i] === 0n) continue;
        for (let j = 0; j < b.length; j++) {
            if (b[j] === 0n) continue;
            const prod = a[i] * b[j];
            out[i + j] = mod ? ((out[i + j] + prod) % mod + mod) % mod : (out[i + j] + prod);
        }
    }
    return out;
}

function polyPowMod(poly, exp, mod) {
    let res = [1n];
    let base = poly.map(v => (mod ? ((v % mod) + mod) % mod : v));
    let e = Number(exp);
    while (e > 0) {
        if (e & 1) res = polyMulMod(res, base, mod);
        e >>= 1;
        if (e > 0) base = polyMulMod(base, base, mod);
    }
    return res;
}

function polyEvalBig(coeffs, x) {
    let acc = 0n;
    for (let i = coeffs.length - 1; i >= 0; i--) {
        acc = acc * x + coeffs[i];
    }
    return acc;
}

function polyDerivBig(coeffs) {
    if (coeffs.length <= 1) return [0n];
    const d = [];
    for (let i = 1; i < coeffs.length; i++) d.push(coeffs[i] * BigInt(i));
    return d;
}

/**
 * Find exact integer roots |x0| <= X of integer polynomial h(x) = sum_{c=0}^D h_c x^c,
 * given the LLL-scaled vector v_c = h_c * X^c (so P(u) = sum v_c u^c has well-conditioned coefficients on u = x/X in [-1, 1]).
 */
function findSmallIntegerRootsFromScaledRow(scaledRow, X) {
    let end = scaledRow.length - 1;
    while (end >= 0 && scaledRow[end] === 0n) end--;
    if (end <= 0) return end === 0 ? [] : [0n];

    const h = [];
    let xPow = 1n;
    for (let c = 0; c <= end; c++) {
        if (scaledRow[c] % xPow !== 0n) return [];
        h.push(scaledRow[c] / xPow);
        xPow *= X;
    }

    const roots = new Set();
    let shiftZero = 0;
    while (shiftZero < h.length && h[shiftZero] === 0n) shiftZero++;
    if (shiftZero > 0) roots.add(0n);
    const poly = h.slice(shiftZero);
    if (poly.length <= 1) return [...roots];
    if (poly.length === 2) {
        if ((-poly[0]) % poly[1] === 0n) {
            const r = (-poly[0]) / poly[1];
            if (r >= -X && r <= X) roots.add(r);
        }
        return [...roots];
    }

    const scaled = scaledRow.slice(shiftZero, end + 1);
    let maxAbs = 0n;
    for (const v of scaled) {
        const av = v < 0n ? -v : v;
        if (av > maxAbs) maxAbs = av;
    }
    if (maxAbs === 0n) return [...roots];

    const SCALE_PREC = 1_000_000_000_000_000n; // 10^15
    const normCoeffs = scaled.map(v => Number((v * SCALE_PREC) / maxAbs) / 1e15);
    const deg = normCoeffs.length - 1;
    const lead = normCoeffs[deg];

    // Aberth-Ehrlich simultaneous root finder on normalized P(u) for u in C (catches simple & near-multiple roots on [-1, 1])
    const approxU = [];
    if (Math.abs(lead) > 1e-14) {
        const pMonic = normCoeffs.map(v => v / lead);
        const zRe = new Float64Array(deg);
        const zIm = new Float64Array(deg);
        for (let k = 0; k < deg; k++) {
            const ang = (2 * Math.PI * k) / deg + 0.314159;
            const rad = 0.45 + 0.4 * ((k % 3) / 2);
            zRe[k] = rad * Math.cos(ang);
            zIm[k] = rad * Math.sin(ang);
        }
        for (let it = 0; it < 60; it++) {
            for (let k = 0; k < deg; k++) {
                const xr = zRe[k], xi = zIm[k];
                let pr = pMonic[deg], pi = 0;
                let dr = 0, di = 0;
                for (let j = deg - 1; j >= 0; j--) {
                    const ndr = dr * xr - di * xi + pr;
                    const ndi = dr * xi + di * xr + pi;
                    dr = ndr; di = ndi;
                    const npr = pr * xr - pi * xi + pMonic[j];
                    const npi = pr * xi + pi * xr;
                    pr = npr; pi = npi;
                }
                const dNorm = dr * dr + di * di;
                if (dNorm < 1e-30) continue;
                // w = P(z_k) / P'(z_k)
                const wr = (pr * dr + pi * di) / dNorm;
                const wi = (pi * dr - pr * di) / dNorm;
                let sr = 0, si = 0;
                for (let j = 0; j < deg; j++) {
                    if (j === k) continue;
                    const dx = xr - zRe[j], dy = xi - zIm[j];
                    const dn = dx * dx + dy * dy;
                    if (dn < 1e-30) continue;
                    sr += dx / dn;
                    si -= dy / dn;
                }
                // denom = 1 - w * s
                const denR = 1 - (wr * sr - wi * si);
                const denI = -(wr * si + wi * sr);
                const denN = denR * denR + denI * denI;
                if (denN < 1e-30) continue;
                zRe[k] -= (wr * denR + wi * denI) / denN;
                zIm[k] -= (wi * denR - wr * denI) / denN;
            }
        }
        for (let k = 0; k < deg; k++) {
            if (Math.abs(zIm[k]) < 0.08 && Math.abs(zRe[k]) <= 1.2) {
                approxU.push(zRe[k]);
            }
        }
    }

    // Also dense real-grid sign-change & local-minimum scan on [-1.02, 1.02]
    const evalNorm = u => {
        let a = 0;
        for (let i = deg; i >= 0; i--) a = a * u + normCoeffs[i];
        return a;
    };
    const STEPS = 256;
    let prevU = -1.02, prevV = evalNorm(prevU);
    for (let s = 1; s <= STEPS; s++) {
        const curU = -1.02 + (2.04 * s) / STEPS;
        const curV = evalNorm(curU);
        if ((prevV <= 0 && curV >= 0) || (prevV >= 0 && curV <= 0)) {
            approxU.push((prevU + curU) * 0.5);
        }
        prevU = curU;
        prevV = curV;
    }

    const uToBigX = u => {
        const clamped = Math.max(-1.2, Math.min(1.2, u));
        const num = BigInt(Math.round(clamped * 1_000_000_000_000));
        return (X * num) / 1_000_000_000_000n;
    };

    const refineNewton = (targetPoly, targetDeriv, startX) => {
        let x = startX;
        for (let it = 0; it < 48; it++) {
            let fx = polyEvalBig(targetPoly, x);
            if (fx === 0n) return x;
            let dfx = polyEvalBig(targetDeriv, x);
            if (dfx === 0n) break;
            if (dfx < 0n) { fx = -fx; dfx = -dfx; }
            const step = ratRoundNearest([fx, dfx]);
            if (step === 0n) break;
            x -= step;
        }
        for (const d of [-3n, -2n, -1n, 0n, 1n, 2n, 3n]) {
            if (polyEvalBig(targetPoly, x + d) === 0n) return x + d;
        }
        return null;
    };

    const bisectBigInt = (targetPoly, loInit, hiInit) => {
        let lo = loInit < hiInit ? loInit : hiInit;
        let hi = loInit < hiInit ? hiInit : loInit;
        let flo = polyEvalBig(targetPoly, lo);
        if (flo === 0n) return lo;
        let fhi = polyEvalBig(targetPoly, hi);
        if (fhi === 0n) return hi;
        if ((flo > 0n && fhi > 0n) || (flo < 0n && fhi < 0n)) return null;
        while (hi - lo > 1n) {
            const mid = (lo + hi) >> 1n;
            const fm = polyEvalBig(targetPoly, mid);
            if (fm === 0n) return mid;
            if ((flo < 0n && fm < 0n) || (flo > 0n && fm > 0n)) { lo = mid; flo = fm; }
            else { hi = mid; fhi = fm; }
        }
        if (polyEvalBig(targetPoly, lo) === 0n) return lo;
        if (polyEvalBig(targetPoly, hi) === 0n) return hi;
        return null;
    };

    // Exact BigInt sign-change bracket scan across [-X, X] + derivative cascade
    const GRID = 128n;
    let curP = poly;
    while (curP.length >= 2) {
        if (curP.length === 2) {
            if ((-curP[0]) % curP[1] === 0n) {
                const rLin = (-curP[0]) / curP[1];
                if (rLin >= -X && rLin <= X && polyEvalBig(poly, rLin) === 0n) {
                    roots.add(rLin);
                }
            }
            break;
        }
        let prevX = -X;
        let prevF = polyEvalBig(curP, prevX);
        if (prevF === 0n && polyEvalBig(poly, prevX) === 0n) roots.add(prevX);
        for (let g = 1n; g <= GRID; g++) {
            const curX = -X + (2n * X * g) / GRID;
            const curF = polyEvalBig(curP, curX);
            if (curF === 0n && polyEvalBig(poly, curX) === 0n) roots.add(curX);
            else if ((prevF < 0n && curF > 0n) || (prevF > 0n && curF < 0n)) {
                const bHit = bisectBigInt(curP, prevX, curX);
                if (bHit !== null && bHit >= -X && bHit <= X && polyEvalBig(poly, bHit) === 0n) {
                    roots.add(bHit);
                }
            }
            prevX = curX;
            prevF = curF;
        }
        const nextD = polyDerivBig(curP);
        for (const u of approxU) {
            const xStart = uToBigX(u);
            const rHit = refineNewton(curP, nextD, xStart);
            if (rHit !== null && rHit >= -X && rHit <= X && polyEvalBig(poly, rHit) === 0n) {
                roots.add(rHit);
            }
        }
        curP = nextD;
    }
    return [...roots];
}

export function solveCoppersmith(input = {}) {
    const N = parseBigInt(input.n ?? input.modulus);
    if (!N || N <= 3n) {
        throw new Error('Coppersmith solver requires modulus "n" > 3');
    }
    const e = parseBigInt(input.e);
    const c = parseBigInt(input.c);
    const extraCribs = Array.isArray(input.cribs) ? input.cribs : String(input.cribs || '').split(',').map(s => s.trim()).filter(Boolean);

    const tasks = [];
    const nBits = N.toString(2).length;
    const halfBits = Math.floor(nBits / 2);

    // 1. RSA Partial Factor Exposure: p_high or p_low
    if (input.p_high !== undefined) {
        const rawPh = parseBigInt(input.p_high);
        if (rawPh !== null && rawPh > 0n) {
            const unkBits = Number(input.unknown_bits ?? input.x_bits ?? Math.max(8, halfBits - rawPh.toString(2).length));
            const X = parseBigInt(input.bound ?? input.X) ?? (1n << BigInt(Math.max(1, unkBits)));
            const cands = new Set([rawPh]);
            if (unkBits > 0 && rawPh.toString(2).length <= halfBits - unkBits + 4) {
                const shifted = rawPh << BigInt(unkBits);
                if (shifted < N) cands.add(shifted);
            }
            for (const p0 of cands) {
                tasks.push({ mode: 'partial_p_high', poly: [((p0 % N) + N) % N, 1n], beta: 0.5, X, p0 });
            }
        }
    }
    if (input.p_low !== undefined) {
        const pLow = parseBigInt(input.p_low);
        const knownBits = Number(input.known_bits ?? input.low_bits ?? 0);
        if (pLow !== null && knownBits > 0) {
            const unkBits = Number(input.unknown_bits ?? input.x_bits ?? Math.max(8, halfBits - knownBits + 2));
            const X = parseBigInt(input.bound ?? input.X) ?? (1n << BigInt(Math.max(1, unkBits)));
            const shiftMod = modPow(2n, BigInt(knownBits), N);
            const invShift = modInv(shiftMod, N);
            if (invShift !== null) {
                const a0 = (((pLow % N) + N) % N * invShift) % N;
                tasks.push({ mode: 'partial_p_low', poly: [a0, 1n], beta: 0.5, X, pLow, knownBits });
            }
        }
    }

    // 2. RSA Stereotyped Message: m = prefix || unknown_bytes || suffix (small e <= 7)
    const rawPrefix = input.m_prefix ?? input.known_prefix;
    const rawMHigh = input.m_high !== undefined ? parseBigInt(input.m_high) : null;
    if ((rawPrefix !== undefined || rawMHigh !== null) && e && e >= 2n && e <= 7n && c !== null) {
        const deg = Number(e);
        const suffixStr = typeof input.m_suffix === 'string' ? input.m_suffix : '';
        const sufBuf = suffixStr ? Buffer.from(suffixStr, 'utf8') : Buffer.alloc(0);
        const sufInt = sufBuf.length ? BigInt(`0x${sufBuf.toString('hex')}`) : 0n;
        const shiftS = 1n << BigInt(sufBuf.length * 8);

        let unkBits = Number(input.unknown_bits ?? (input.unknown_bytes ? Number(input.unknown_bytes) * 8 : 0));
        if (!unkBits) unkBits = Math.max(8, Math.floor(nBits / deg) - 16);
        const X = parseBigInt(input.bound ?? input.X) ?? (1n << BigInt(unkBits));

        let baseM0 = 0n;
        if (rawMHigh !== null) {
            baseM0 = rawMHigh;
            if (baseM0 < X && (baseM0 << BigInt(unkBits)) < N) {
                baseM0 = (baseM0 << BigInt(unkBits)) + sufInt;
            }
        }
        else {
            const prefBuf = typeof rawPrefix === 'string' && /^hex:/i.test(rawPrefix)
                ? Buffer.from(rawPrefix.slice(4).trim(), 'hex')
                : Buffer.from(String(rawPrefix), 'utf8');
            const prefInt = prefBuf.length ? BigInt(`0x${prefBuf.toString('hex')}`) : 0n;
            baseM0 = (prefInt << BigInt(unkBits + sufBuf.length * 8)) + sufInt;
        }

        // Expand (baseM0 + shiftS * x)^e - c mod N and normalize by (shiftS^e)^(-1) mod N
        const rawPoly = polyPowMod([((baseM0 % N) + N) % N, shiftS % N], deg, N);
        rawPoly[0] = ((rawPoly[0] - (c % N)) % N + N) % N;
        const leadInv = modInv(rawPoly[deg], N);
        if (leadInv !== null) {
            const monic = rawPoly.map(cf => (cf * leadInv) % N);
            tasks.push({ mode: `stereotyped_message(e=${e})`, poly: monic, beta: 1.0, X, baseM0, shiftS });
        }
    }

    // 3. Explicit univariate polynomial f(x) = coeffs[0] + coeffs[1]*x + ... + coeffs[d]*x^d ≡ 0 (mod N^beta)
    if (input.poly_coeffs !== undefined) {
        let rawCoeffs = input.poly_coeffs;
        if (typeof rawCoeffs === 'string') {
            rawCoeffs = rawCoeffs.trim().startsWith('[') ? JSON.parse(rawCoeffs) : rawCoeffs.split(',').map(s => s.trim());
        }
        if (Array.isArray(rawCoeffs) && rawCoeffs.length >= 2) {
            const parsed = rawCoeffs.map(v => {
                const bi = parseBigInt(v);
                if (bi === null) throw new Error(`Invalid polynomial coefficient: ${v}`);
                return ((bi % N) + N) % N;
            });
            while (parsed.length > 1 && parsed[parsed.length - 1] === 0n) parsed.pop();
            const d = parsed.length - 1;
            const leadInv = parsed[d] === 1n ? 1n : modInv(parsed[d], N);
            if (leadInv === null) {
                const g = gcd(parsed[d], N);
                if (g > 1n && g < N) {
                    const factors = [g, N / g];
                    const dec = c !== null && e ? decryptWithFactors(c, e, factors, extraCribs) : null;
                    return { ok: true, method: 'coppersmith_leading_gcd', p: g.toString(), q: (N / g).toString(), ...(dec ? { plaintext: dec.candidates[0] } : {}) };
                }
                throw new Error('Leading coefficient of poly_coeffs is not invertible mod n');
            }
            const monic = parsed.map(cf => (cf * leadInv) % N);
            const beta = Number(input.beta ?? 1.0);
            const defBits = Math.max(8, Math.floor((nBits * beta * beta) / d) - 8);
            const X = parseBigInt(input.bound ?? input.X) ?? (1n << BigInt(Number(input.unknown_bits ?? defBits)));
            tasks.push({ mode: `univariate_coppersmith(d=${d}, beta=${beta})`, poly: monic, beta, X });
        }
    }

    if (!tasks.length) {
        throw new Error('Coppersmith requires one of: p_high / p_low (partial prime), m_prefix / m_high + e + c (stereotyped RSA), or poly_coeffs');
    }

    for (const task of tasks) {
        const d = task.poly.length - 1;
        const beta = task.beta;
        const X = task.X > 1n ? task.X : 2n;
        const paramTiers = [];
        if (input.lattice_m) {
            const mExp = Number(input.lattice_m);
            const tExp = Number(input.lattice_t ?? Math.max(0, Math.min(4, Math.floor(mExp * d * Math.max(0, 1 / beta - 1)))));
            paramTiers.push([mExp, tExp]);
        }
        else if (beta >= 0.99) {
            paramTiers.push([1, 0]);
            if (d <= 5) paramTiers.push([2, Math.min(2, d)]);
        }
        else {
            const m1 = d === 1 ? 2 : Math.max(2, Math.min(3, Math.floor(6 / d)));
            const t1 = d === 1 ? 2 : Math.max(1, Math.min(3, Math.floor(d * m1 * (1 / beta - 1)) - d * m1 + 2));
            paramTiers.push([m1, t1]);
            if (d === 1) paramTiers.push([4, 3]);
        }

        for (const [mRaw, tRaw] of paramTiers) {
            let m = mRaw, t = tRaw;
            const totalCols = d * m + t + 1;
            if (totalCols > 32) {
                m = Math.max(1, Math.floor(24 / d));
                t = Math.min(t, Math.max(0, 30 - d * m));
            }
            const cols = d * m + t + 1;
            const basis = [];
            const xPows = [1n];
            for (let cIdx = 1; cIdx < cols; cIdx++) xPows.push(xPows[cIdx - 1] * X);

            // Shift polynomials modulo p^m | N^m:
            // g_{i, j}(x) = N^(m - i) * x^j * (f(x)^i mod N^i) for 0 <= i < m, 0 <= j < d
            for (let i = 0; i < m; i++) {
                const nPow = N ** BigInt(m - i);
                const fPow = i === 0 ? [1n] : polyPowMod(task.poly, i, N ** BigInt(i));
                for (let j = 0; j < d; j++) {
                    const row = new Array(cols).fill(0n);
                    for (let k = 0; k < fPow.length; k++) {
                        row[j + k] = fPow[k] * nPow * xPows[j + k];
                    }
                    basis.push(row);
                }
            }
            // Extra shifts: g_{m, j}(x) = x^j * (f(x)^m mod N^m) for 0 <= j <= t
            const fPowM = polyPowMod(task.poly, m, N ** BigInt(m));
            for (let j = 0; j <= t; j++) {
                const row = new Array(cols).fill(0n);
                for (let k = 0; k < fPowM.length; k++) {
                    row[j + k] = fPowM[k] * xPows[j + k];
                }
                basis.push(row);
            }

            const { basis: reduced, iterations } = lllReduceBasis(basis, { maxIters: 30000 });
            const foundRoots = new Set();
            for (let rIdx = 0; rIdx < Math.min(reduced.length, 4); rIdx++) {
                for (const candX of findSmallIntegerRootsFromScaledRow(reduced[rIdx], X)) {
                    foundRoots.add(candX);
                }
            }

            const validRoots = [];
            let factorFound = null;
            for (const x0 of foundRoots) {
                const fx = polyEvalBig(task.poly, x0);
                const fxMod = ((fx % N) + N) % N;
                if (beta >= 0.99 && fxMod === 0n) {
                    validRoots.push(x0);
                }
                else {
                    const g = gcd(fxMod, N);
                    if (g > 1n && g < N) {
                        validRoots.push(x0);
                        factorFound = g;
                    }
                }
            }

            if (factorFound) {
                const p = factorFound;
                const q = N / factorFound;
                const out = {
                    ok: true,
                    method: `coppersmith_${task.mode}`,
                    latticeDim: `${basis.length}x${cols}`,
                    lllIterations: iterations,
                    smallRoots: validRoots.map(r => r.toString()),
                    p: p.toString(),
                    q: q.toString(),
                };
                if (c !== null && e) {
                    const dec = decryptWithFactors(c, e, [p, q], extraCribs);
                    if (dec) {
                        out.plaintext = dec.candidates[0];
                        out.allCandidates = dec.candidates;
                        out.flags = dec.candidates.flatMap(x => x.flags || []);
                    }
                }
                return out;
            }
            if (validRoots.length) {
                const x0 = validRoots[0];
                const out = {
                    ok: true,
                    method: `coppersmith_${task.mode}`,
                    latticeDim: `${basis.length}x${cols}`,
                    lllIterations: iterations,
                    smallRoots: validRoots.map(r => r.toString()),
                };
                if (task.baseM0 !== undefined) {
                    const fullM = task.baseM0 + (task.shiftS ?? 1n) * x0;
                    const pt = decodePlaintextInt(fullM >= 0n ? fullM : -fullM, extraCribs);
                    out.plaintext = pt;
                    out.flags = pt.flags || [];
                }
                else {
                    const pt = decodePlaintextInt(x0 >= 0n ? x0 : -x0, extraCribs);
                    out.plaintext = pt;
                    out.flags = pt.flags || [];
                }
                return out;
            }
        }
    }

    return {
        ok: false,
        error: 'No small modular root found within specified bound X (verify unknown_bits / bound / polynomial construction)',
    };
}

export function solveLll(input = {}) {
    let rawBasis = input.basis ?? input.matrix;
    if (typeof rawBasis === 'string') rawBasis = JSON.parse(rawBasis);
    const extraCribs = Array.isArray(input.cribs) ? input.cribs : String(input.cribs || '').split(',').map(s => s.trim()).filter(Boolean);
    const { basis, iterations } = lllReduceBasis(rawBasis);
    // Sort non-zero vectors by Euclidean norm ascending for convenience while keeping full reduced basis
    const withNorm = basis.map(row => ({
        row: row.map(x => x.toString()),
        normSq: row.reduce((acc, x) => acc + x * x, 0n),
        bigRow: row,
    }));
    const nonZero = withNorm.filter(r => r.normSq > 0n).sort((a, b) => (a.normSq < b.normSq ? -1 : a.normSq > b.normSq ? 1 : 0));
    const flags = new Set();
    for (const r of withNorm) {
        for (const coord of r.bigRow) {
            const absC = coord < 0n ? -coord : coord;
            if (absC > 256n) {
                for (const f of decodePlaintextInt(absC, extraCribs).flags) flags.add(f);
            }
        }
        if (r.bigRow.every(x => x >= 0n && x <= 255n) && r.bigRow.length >= 5) {
            const s = Buffer.from(r.bigRow.map(Number)).toString('latin1');
            for (const f of extractFlags(s, extraCribs)) flags.add(f);
        }
    }
    return {
        ok: true,
        rows: basis.length,
        cols: basis[0].length,
        iterations,
        shortestVector: nonZero[0]?.row ?? basis[0].map(String),
        reducedBasis: basis.map(r => r.map(String)),
        flags: [...flags],
    };
}


function solveTruncatedLcgHnp(highParts, { m, a, c = 0n, shift, extraCribs = [] }) {
    if (!m || !a || shift <= 0 || highParts.length < 3) return null;
    const k = Math.min(highParts.length, 18);
    const B = 1n << BigInt(shift);
    const halfB = B >> 1n;
    const y = highParts.slice(0, k);

    // Compute a^i mod m and cumulative c_i = a*c_{i-1} + c mod m
    const aPow = [1n];
    const cCum = [0n];
    for (let i = 1; i < k; i++) {
        aPow.push(modPos(aPow[i - 1] * a, m));
        cCum.push(modPos(cCum[i - 1] * a + c, m));
    }

    // Centered Kannan embedding: e_i = halfB + u_i with |u_i| <= halfB
    // u_i - a^i * u_0 ≡ (a^i * (y_0 * B + halfB) + c_i - (y_i * B + halfB)) (mod m)
    const C = [0n];
    for (let i = 1; i < k; i++) {
        const rhs = aPow[i] * (y[0] * B + halfB) + cCum[i] - (y[i] * B + halfB);
        C.push(modPos(rhs, m));
    }

    const dim = k + 1;
    const mat = Array.from({ length: dim }, () => new Array(dim).fill(0n));
    // Row 0: [1, a^1, a^2, ..., a^{k-1}, 0]
    mat[0][0] = 1n;
    for (let i = 1; i < k; i++) mat[0][i] = aPow[i];
    // Rows 1..k-1: [0, ..., m (at col i), ..., 0]
    for (let i = 1; i < k; i++) mat[i][i] = m;
    // Row k: [0, C_1, C_2, ..., C_{k-1}, halfB]
    for (let i = 1; i < k; i++) mat[k][i] = C[i];
    mat[k][k] = halfB;

    const { basis } = lllReduceBasis(mat);
    for (const row of basis) {
        if (row[k] !== halfB && row[k] !== -halfB) continue;
        const sign = row[k] === halfB ? 1n : -1n;
        const u0 = sign * row[0];
        const e0 = halfB + u0;
        if (e0 < 0n || e0 >= B) continue;
        const s0 = y[0] * B + e0;
        // Verify against ALL provided truncated outputs!
        let cur = s0;
        let allMatch = true;
        const recoveredStates = [s0];
        for (let i = 1; i < highParts.length; i++) {
            cur = modPos(a * cur + c, m);
            if ((cur >> BigInt(shift)) !== highParts[i]) { allMatch = false; break; }
            recoveredStates.push(cur);
        }
        if (!allMatch) continue;

        const nextStates = [];
        for (let i = 0; i < 8; i++) {
            cur = modPos(a * cur + c, m);
            nextStates.push(cur);
        }
        const prevStates = [];
        const aInv = modInv(a, m);
        if (aInv !== null) {
            let p = s0;
            for (let i = 0; i < 4; i++) {
                p = modPos((p - c) * aInv, m);
                prevStates.push(p);
            }
        }
        const flags = new Set();
        for (const st of [...prevStates, ...recoveredStates.slice(0, 4), ...nextStates.slice(0, 4)]) {
            if (st > 256n) {
                for (const f of decodePlaintextInt(st, extraCribs).flags) flags.add(f);
            }
        }
        return {
            ok: true,
            type: 'TRUNCATED_LCG',
            shiftBits: shift,
            recoveredInitialState: s0.toString(),
            recoveredStates: recoveredStates.map(String),
            nextStates: nextStates.map(String),
            nextTruncatedOutputs: nextStates.map(x => (x >> BigInt(shift)).toString()),
            previousStates: prevStates.map(String),
            flags: [...flags],
        };
    }
    return null;
}

function parityBig(x) {
    let v = x;
    let p = 0;
    while (v > 0n) {
        p ^= Number(v & 1n);
        v >>= 1n;
    }
    return p;
}

function solveGf2LinearSystem(rowsBitMask, rhsBits, nVars) {
    // rowsBitMask[r] is a BigInt of nVars bits; rhsBits[r] is 0 or 1
    const m = rowsBitMask.length;
    const mat = rowsBitMask.map((mask, idx) => (mask << 1n) | BigInt(rhsBits[idx] & 1));
    const pivotRowForCol = new Int32Array(nVars).fill(-1);
    let rank = 0;
    for (let col = 0; col < nVars && rank < m; col++) {
        const colBit = 1n << BigInt(col + 1);
        let sel = -1;
        for (let r = rank; r < m; r++) {
            if ((mat[r] & colBit) !== 0n) { sel = r; break; }
        }
        if (sel < 0) continue;
        [mat[rank], mat[sel]] = [mat[sel], mat[rank]];
        pivotRowForCol[col] = rank;
        for (let r = 0; r < m; r++) {
            if (r !== rank && (mat[r] & colBit) !== 0n) mat[r] ^= mat[rank];
        }
        rank++;
    }
    // Check consistency (0 == 1)
    for (let r = rank; r < m; r++) {
        if ((mat[r] & 1n) !== 0n) return null;
    }
    let sol = 0n;
    for (let col = 0; col < nVars; col++) {
        const pr = pivotRowForCol[col];
        if (pr >= 0 && (mat[pr] & 1n) !== 0n) sol |= (1n << BigInt(col));
    }
    return { state: sol, rank };
}

function berlekampMasseyGf2(bits) {
    const n = bits.length;
    const C = new Uint8Array(n + 1);
    const B = new Uint8Array(n + 1);
    C[0] = 1; B[0] = 1;
    let L = 0, m = 1;
    for (let i = 0; i < n; i++) {
        let d = bits[i];
        for (let j = 1; j <= L; j++) d ^= C[j] & bits[i - j];
        if (d === 0) {
            m++;
        }
        else {
            const T = Uint8Array.from(C);
            for (let j = 0; j + m <= n; j++) C[j + m] ^= B[j];
            if (2 * L <= i) {
                L = i + 1 - L;
                B.set(T);
                m = 1;
            }
            else {
                m++;
            }
        }
    }
    // Predict next 64 bits from recurrence s[t] = sum_{j=1..L} C[j]*s[t-j]
    const seq = [...bits];
    const nextBits = [];
    for (let k = 0; k < 64 && L > 0 && L <= seq.length; k++) {
        let nb = 0;
        for (let j = 1; j <= L; j++) nb ^= C[j] & seq[seq.length - j];
        seq.push(nb);
        nextBits.push(nb);
    }
    let tapMask = 0n;
    for (let j = 1; j <= Math.min(L, 128); j++) {
        if (C[j]) tapMask |= (1n << BigInt(L - j));
    }
    return { linearComplexity: L, connectionMaskHex: '0x' + tapMask.toString(16), nextBits };
}

function solveLfsrStream(input, extraCribs = []) {
    let rawBytes = null;
    if (input.keystream_hex) {
        const cleanHex = String(input.keystream_hex).replace(/^0x/i, '').replace(/\s+/g, '');
        rawBytes = Buffer.from(cleanHex, 'hex');
    }
    else if (typeof input.text === 'string' && /^[01\s]+$/.test(input.text.trim()) && input.text.trim().length >= 16) {
        const bStr = input.text.replace(/\s+/g, '');
        const bits = [...bStr].map(c => (c === '1' ? 1 : 0));
        return solveLfsrFromBitVariants([['raw_bits', bits]], input, extraCribs);
    }
    else if (Array.isArray(input.outputs) && input.outputs.every(x => Number(x) >= 0 && Number(x) <= 255)) {
        rawBytes = Buffer.from(input.outputs.map(Number));
    }
    if (!rawBytes || rawBytes.length < 4) return null;

    const msbBits = [];
    const lsbBits = [];
    for (const byte of rawBytes) {
        for (let j = 7; j >= 0; j--) msbBits.push((byte >> j) & 1);
        for (let j = 0; j < 8; j++) lsbBits.push((byte >> j) & 1);
    }
    return solveLfsrFromBitVariants([['msb_first', msbBits], ['lsb_first', lsbBits]], input, extraCribs);
}

function solveLfsrFromBitVariants(bitVariants, input, extraCribs = []) {
    const maskBig = parseBigInt(input.mask);
    if (maskBig !== null && maskBig > 0n) {
        const inferredBits = Number(input.nbits || Math.max(32, maskBig.toString(2).length));
        const n = Math.min(128, Math.max(4, inferredBits));
        const fullMask = (1n << BigInt(n)) - 1n;

        // Test 3 common CTF LFSR step conventions:
        // 1) Left-shift feedback-out: out = parity(R & mask); R = ((R << 1) | out) & fullMask  (CISCN2018 oldstreamgame!)
        // 2) Left-shift MSB-out:      out = (R >> (n-1)) & 1; fb = parity(R & mask); R = ((R << 1) | fb) & fullMask
        // 3) Right-shift LSB-out:     out = R & 1; fb = parity(R & mask); R = (R >> 1) | (fb << (n-1))
        const stepModes = [
            ['left_shift_feedback_out', (R) => { const out = BigInt(parityBig(R & maskBig)); return [((R << 1n) | out) & fullMask, Number(out)]; }],
            ['left_shift_msb_out', (R) => { const out = Number((R >> BigInt(n - 1)) & 1n); const fb = BigInt(parityBig(R & maskBig)); return [((R << 1n) | fb) & fullMask, out]; }],
            ['right_shift_lsb_out', (R) => { const out = Number(R & 1n); const fb = BigInt(parityBig(R & maskBig)); return [(R >> 1n) | (fb << BigInt(n - 1)), out]; }],
        ];

        for (const [bitOrder, bits] of bitVariants) {
            if (bits.length < n + 8) continue;
            const eqCount = Math.min(bits.length, n * 3);
            for (const [schemeName, stepFn] of stepModes) {
                // Build GF(2) basis response matrix: col j = output trajectory for basis state (1 << j)
                const basisTraj = [];
                for (let j = 0; j < n; j++) {
                    let R = 1n << BigInt(j);
                    const outs = new Uint8Array(eqCount);
                    for (let t = 0; t < eqCount; t++) {
                        const [nextR, o] = stepFn(R);
                        R = nextR;
                        outs[t] = o;
                    }
                    basisTraj.push(outs);
                }
                const rows = [];
                for (let t = 0; t < eqCount; t++) {
                    let rowMask = 0n;
                    for (let j = 0; j < n; j++) {
                        if (basisTraj[j][t]) rowMask |= (1n << BigInt(j));
                    }
                    rows.push(rowMask);
                }
                const solved = solveGf2LinearSystem(rows, bits.slice(0, eqCount), n);
                if (!solved) continue;

                // Verify recovered initial state reproduces ALL observed bits!
                let R = solved.state;
                let exact = true;
                for (let t = 0; t < bits.length; t++) {
                    const [nextR, o] = stepFn(R);
                    if (o !== bits[t]) { exact = false; break; }
                    R = nextR;
                }
                if (!exact) continue;

                const hexPad = Math.ceil(n / 4);
                const stateHex = solved.state.toString(16).padStart(hexPad, '0');
                const flags = new Set([`flag{${stateHex}}`, ...decodePlaintextInt(solved.state, extraCribs).flags]);
                return {
                    ok: true,
                    type: 'LFSR',
                    scheme: `${schemeName}:${bitOrder}`,
                    nbits: n,
                    mask: '0x' + maskBig.toString(16),
                    recoveredInitialState: solved.state.toString(),
                    recoveredStateHex: '0x' + stateHex,
                    flagHexCandidate: `flag{${stateHex}}`,
                    flags: [...flags],
                };
            }
        }
    }

    // Unknown mask: Berlekamp-Massey linear complexity recovery
    const [bitOrder, bits] = bitVariants[0];
    const bm = berlekampMasseyGf2(bits.slice(0, 2048));
    return {
        ok: bm.linearComplexity > 0 && bm.linearComplexity < Math.floor(bits.length / 2),
        type: 'LFSR_BERLEKAMP_MASSEY',
        bitOrder,
        ...bm,
        flags: [],
    };
}

// ───────────────────────── 6. Symmetric & Reverse Block/Stream Ciphers (TEA / XTEA / XXTEA / RC4 / SM4 / AES / DES) ─────────────────────────

const SM4_SBOX = Uint8Array.from([
    0xd6, 0x90, 0xe9, 0xfe, 0xcc, 0xe1, 0x3d, 0xb7, 0x16, 0xb6, 0x14, 0xc2, 0x28, 0xfb, 0x2c, 0x05,
    0x2b, 0x67, 0x9a, 0x76, 0x2a, 0xbe, 0x04, 0xc3, 0xaa, 0x44, 0x13, 0x26, 0x49, 0x86, 0x06, 0x99,
    0x9c, 0x42, 0x50, 0xf4, 0x91, 0xef, 0x98, 0x7a, 0x33, 0x54, 0x0b, 0x43, 0xed, 0xcf, 0xac, 0x62,
    0xe4, 0xb3, 0x1c, 0xa9, 0xc9, 0x08, 0xe8, 0x95, 0x80, 0xdf, 0x94, 0xfa, 0x75, 0x8f, 0x3f, 0xa6,
    0x47, 0x07, 0xa7, 0xfc, 0xf3, 0x73, 0x17, 0xba, 0x83, 0x59, 0x3c, 0x19, 0xe6, 0x85, 0x4f, 0xa8,
    0x68, 0x6b, 0x81, 0xb2, 0x71, 0x64, 0xda, 0x8b, 0xf8, 0xeb, 0x0f, 0x4b, 0x70, 0x56, 0x9d, 0x35,
    0x1e, 0x24, 0x0e, 0x5e, 0x63, 0x58, 0xd1, 0xa2, 0x25, 0x22, 0x7c, 0x3b, 0x01, 0x21, 0x78, 0x87,
    0xd4, 0x00, 0x46, 0x57, 0x9f, 0xd3, 0x27, 0x52, 0x4c, 0x36, 0x02, 0xe7, 0xa0, 0xc4, 0xc8, 0x9e,
    0xea, 0xbf, 0x8a, 0xd2, 0x40, 0xc7, 0x38, 0xb5, 0xa3, 0xf7, 0xf2, 0xce, 0xf9, 0x61, 0x15, 0xa1,
    0xe0, 0xae, 0x5d, 0xa4, 0x9b, 0x34, 0x1a, 0x55, 0xad, 0x93, 0x32, 0x30, 0xf5, 0x8c, 0xb1, 0xe3,
    0x1d, 0xf6, 0xe2, 0x2e, 0x82, 0x66, 0xca, 0x60, 0xc0, 0x29, 0x23, 0xab, 0x0d, 0x53, 0x4e, 0x6f,
    0xd5, 0xdb, 0x37, 0x45, 0xde, 0xfd, 0x8e, 0x2f, 0x03, 0xff, 0x6a, 0x72, 0x6d, 0x6c, 0x5b, 0x51,
    0x8d, 0x1b, 0xaf, 0x92, 0xbb, 0xdd, 0xbc, 0x7f, 0x11, 0xd9, 0x5c, 0x41, 0x1f, 0x10, 0x5a, 0xd8,
    0x0a, 0xc1, 0x31, 0x88, 0xa5, 0xcd, 0x7b, 0xbd, 0x2d, 0x74, 0xd0, 0x12, 0xb8, 0xe5, 0xb4, 0xb0,
    0x89, 0x69, 0x97, 0x4a, 0x0c, 0x96, 0x77, 0x7e, 0x65, 0xb9, 0xf1, 0x09, 0xc5, 0x6e, 0xc6, 0x84,
    0x18, 0xf0, 0x7d, 0xec, 0x3a, 0xdc, 0x4d, 0x20, 0x79, 0xee, 0x5f, 0x3e, 0xd7, 0xcb, 0x39, 0x48,
]);
const SM4_FK = [0xa3b1bac6, 0x56aa3350, 0x677d9197, 0xb27022dc];
const SM4_CK = Array.from({ length: 32 }, (_, i) => (
    ((((4 * i) * 7) & 0xff) << 24) |
    ((((4 * i + 1) * 7) & 0xff) << 16) |
    ((((4 * i + 2) * 7) & 0xff) << 8) |
    (((4 * i + 3) * 7) & 0xff)
) >>> 0);

const rotl32 = (x, n) => (((x << n) | (x >>> (32 - n))) >>> 0);
function sm4Tau(a) {
    return (
        (SM4_SBOX[(a >>> 24) & 0xff] << 24) |
        (SM4_SBOX[(a >>> 16) & 0xff] << 16) |
        (SM4_SBOX[(a >>> 8) & 0xff] << 8) |
        SM4_SBOX[a & 0xff]
    ) >>> 0;
}
function sm4KeySchedule(key16) {
    const MK = [key16.readUInt32BE(0), key16.readUInt32BE(4), key16.readUInt32BE(8), key16.readUInt32BE(12)];
    const K = new Uint32Array(36);
    for (let i = 0; i < 4; i++) K[i] = (MK[i] ^ SM4_FK[i]) >>> 0;
    const rk = new Uint32Array(32);
    for (let i = 0; i < 32; i++) {
        const b = sm4Tau((K[i + 1] ^ K[i + 2] ^ K[i + 3] ^ SM4_CK[i]) >>> 0);
        const lPrime = (b ^ rotl32(b, 13) ^ rotl32(b, 23)) >>> 0;
        K[i + 4] = (K[i] ^ lPrime) >>> 0;
        rk[i] = K[i + 4];
    }
    return rk;
}
function sm4CryptBlock(block16, rk, decrypt = true) {
    const X = new Uint32Array(36);
    for (let i = 0; i < 4; i++) X[i] = block16.readUInt32BE(i * 4);
    for (let i = 0; i < 32; i++) {
        const rki = decrypt ? rk[31 - i] : rk[i];
        const b = sm4Tau((X[i + 1] ^ X[i + 2] ^ X[i + 3] ^ rki) >>> 0);
        const l = (b ^ rotl32(b, 2) ^ rotl32(b, 10) ^ rotl32(b, 18) ^ rotl32(b, 24)) >>> 0;
        X[i + 4] = (X[i] ^ l) >>> 0;
    }
    const out = Buffer.allocUnsafe(16);
    out.writeUInt32BE(X[35], 0);
    out.writeUInt32BE(X[34], 4);
    out.writeUInt32BE(X[33], 8);
    out.writeUInt32BE(X[32], 12);
    return out;
}

function sm4Run(data, key16, { mode = 'ecb', iv = null, decrypt = true } = {}) {
    const rk = sm4KeySchedule(key16);
    const m = mode.toLowerCase();
    if (m === 'ctr') {
        if (!iv || iv.length < 16) throw new Error('SM4-CTR requires a 16-byte IV/nonce');
        const counter = Buffer.from(iv.subarray(0, 16));
        const out = Buffer.allocUnsafe(data.length);
        for (let off = 0; off < data.length; off += 16) {
            const ks = sm4CryptBlock(counter, rk, false);
            const take = Math.min(16, data.length - off);
            for (let j = 0; j < take; j++) out[off + j] = data[off + j] ^ ks[j];
            for (let c = 15; c >= 0; c--) { counter[c] = (counter[c] + 1) & 0xff; if (counter[c] !== 0) break; }
        }
        return out;
    }
    let src = data;
    if (!decrypt) {
        const pad = 16 - (src.length % 16);
        src = Buffer.concat([src, Buffer.alloc(pad, pad)]);
    }
    if (src.length === 0 || src.length % 16 !== 0) throw new Error(`SM4-${m.toUpperCase()} input length (${src.length}) must be a multiple of 16 bytes`);
    const out = Buffer.allocUnsafe(src.length);
    let prev = iv && iv.length >= 16 ? Buffer.from(iv.subarray(0, 16)) : Buffer.alloc(16, 0);
    for (let off = 0; off < src.length; off += 16) {
        const blk = src.subarray(off, off + 16);
        if (m === 'cbc') {
            if (decrypt) {
                const dec = sm4CryptBlock(blk, rk, true);
                for (let j = 0; j < 16; j++) out[off + j] = dec[j] ^ prev[j];
                prev = Buffer.from(blk);
            }
            else {
                const x = Buffer.allocUnsafe(16);
                for (let j = 0; j < 16; j++) x[j] = blk[j] ^ prev[j];
                const enc = sm4CryptBlock(x, rk, false);
                enc.copy(out, off);
                prev = enc;
            }
        }
        else {
            sm4CryptBlock(blk, rk, decrypt).copy(out, off);
        }
    }
    return decrypt ? stripBlockPadding(out, 16) : out;
}

function stripBlockPadding(buf, blockSize) {
    if (!buf.length) return buf;
    const last = buf[buf.length - 1];
    if (last >= 1 && last <= blockSize && buf.length >= last) {
        let validPkcs7 = true;
        for (let i = buf.length - last; i < buf.length; i++) {
            if (buf[i] !== last) { validPkcs7 = false; break; }
        }
        if (validPkcs7) return buf.subarray(0, buf.length - last);
    }
    // Strip trailing null-padding if remaining prefix is non-empty printable
    let end = buf.length;
    while (end > 0 && buf[end - 1] === 0) end--;
    if (end > 0 && end < buf.length) return buf.subarray(0, end);
    return buf;
}

function parseFlexibleBytes(raw, { endian = 'le', asCiphertext = false } = {}) {
    if (Buffer.isBuffer(raw)) return [raw];
    if (Array.isArray(raw)) {
        const nums = raw.map(v => parseBigInt(v)).filter(v => v !== null);
        if (!nums.length) return [];
        if (nums.every(v => v >= 0n && v <= 255n)) return [Buffer.from(nums.map(Number))];
        const b = Buffer.allocUnsafe(nums.length * 4);
        for (let i = 0; i < nums.length; i++) {
            const u = Number(nums[i] & 0xffffffffn) >>> 0;
            if (endian === 'be') b.writeUInt32BE(u, i * 4);
            else b.writeUInt32LE(u, i * 4);
        }
        return [b];
    }
    const s = String(raw ?? '').trim();
    if (!s) return [];
    if (/^hex:/i.test(s)) return [Buffer.from(s.slice(4).replace(/[\s_:-]/g, ''), 'hex')];
    if (/^(?:b64|base64):/i.test(s)) return [Buffer.from(s.replace(/^(?:b64|base64):/i, '').trim(), 'base64')];
    if (/^utf16le:/i.test(s)) return [Buffer.from(s.slice(8), 'utf16le')];
    if (/^utf8:/i.test(s)) return [Buffer.from(s.slice(5), 'utf8')];
    if (/^latin1:/i.test(s)) return [Buffer.from(s.slice(7), 'latin1')];

    const hexClean = s.replace(/^0x/i, '').replace(/[\s,:-]/g, '');
    const isHex = hexClean.length >= 4 && hexClean.length % 2 === 0 && /^[0-9a-fA-F]+$/.test(hexClean);
    if (asCiphertext) {
        if (/^0x[0-9a-fA-F]+$/i.test(s) || (isHex && (!/[G-Zg-z+/=]/.test(s)))) {
            return [Buffer.from(hexClean, 'hex')];
        }
        const b64Clean = s.replace(/\s+/g, '');
        if (b64Clean.length >= 8 && b64Clean.length % 4 === 0 && /^[A-Za-z0-9+/=_-]+$/.test(b64Clean)) {
            const norm = b64Clean.replace(/-/g, '+').replace(/_/g, '/');
            return [Buffer.from(norm, 'base64')];
        }
        return [Buffer.from(s, 'latin1')];
    }

    // For key / iv without prefix: support both hex and utf8 when ambiguous (e.g. 16-char hex string)
    const out = [];
    if (/^0x[0-9a-fA-F]+$/i.test(s)) {
        out.push(Buffer.from(hexClean, 'hex'));
    }
    else if (isHex && [16, 32, 48, 64].includes(hexClean.length)) {
        out.push(Buffer.from(hexClean, 'hex'));
        if ([8, 16, 24, 32].includes(Buffer.byteLength(s, 'utf8')))
            out.push(Buffer.from(s, 'utf8'));
    }
    else {
        out.push(Buffer.from(s, 'utf8'));
        if (isHex) out.push(Buffer.from(hexClean, 'hex'));
    }
    return out;
}

function bufToWords32(buf, endian = 'le') {
    const padded = buf.length % 4 === 0 ? buf : Buffer.concat([buf, Buffer.alloc(4 - (buf.length % 4), 0)]);
    const n = padded.length / 4;
    const w = new Uint32Array(n);
    for (let i = 0; i < n; i++) w[i] = endian === 'be' ? padded.readUInt32BE(i * 4) : padded.readUInt32LE(i * 4);
    return w;
}

function words32ToBuf(words, endian = 'le') {
    const b = Buffer.allocUnsafe(words.length * 4);
    for (let i = 0; i < words.length; i++) {
        if (endian === 'be') b.writeUInt32BE(words[i] >>> 0, i * 4);
        else b.writeUInt32LE(words[i] >>> 0, i * 4);
    }
    return b;
}

function teaFamilyRun(ctBuf, key16, { variant = 'tea', endian = 'le', delta = 0x9e3779b9, rounds = 0, decrypt = true } = {}) {
    if (key16.length < 16) throw new Error(`${variant.toUpperCase()} requires a 16-byte (128-bit) key`);
    const k = bufToWords32(key16.subarray(0, 16), endian);
    let srcBuf = ctBuf;
    if (!decrypt && variant !== 'xxtea') {
        const pad = 8 - (srcBuf.length % 8);
        srcBuf = Buffer.concat([srcBuf, Buffer.alloc(pad, pad)]);
    }
    else if (!decrypt && variant === 'xxtea' && srcBuf.length < 8) {
        const pad = 8 - srcBuf.length;
        srcBuf = Buffer.concat([srcBuf, Buffer.alloc(pad, pad)]);
    }
    const v = bufToWords32(srcBuf, endian);
    const d = delta >>> 0;
    if (v.length < 2) throw new Error(`${variant.toUpperCase()} requires at least 8 bytes of data`);

    if (variant === 'xxtea') {
        const n = v.length;
        const q = rounds > 0 ? rounds : (6 + Math.floor(52 / n));
        const mx = (z, y, sum, p, e) => ((((z >>> 5) ^ (y << 2)) + ((y >>> 3) ^ (z << 4))) ^ ((sum ^ y) + (k[(p & 3) ^ e] ^ z))) >>> 0;
        if (decrypt) {
            let sum = Math.imul(q, d) >>> 0;
            let y = v[0];
            for (let r = 0; r < q; r++) {
                const e = (sum >>> 2) & 3;
                for (let p = n - 1; p > 0; p--) {
                    const z = v[p - 1];
                    y = v[p] = (v[p] - mx(z, y, sum, p, e)) >>> 0;
                }
                const z = v[n - 1];
                y = v[0] = (v[0] - mx(z, y, sum, 0, e)) >>> 0;
                sum = (sum - d) >>> 0;
            }
        }
        else {
            let sum = 0;
            let z = v[n - 1];
            for (let r = 0; r < q; r++) {
                sum = (sum + d) >>> 0;
                const e = (sum >>> 2) & 3;
                for (let p = 0; p < n - 1; p++) {
                    const y = v[p + 1];
                    z = v[p] = (v[p] + mx(z, y, sum, p, e)) >>> 0;
                }
                const y = v[0];
                z = v[n - 1] = (v[n - 1] + mx(z, y, sum, n - 1, e)) >>> 0;
            }
        }
        const raw = words32ToBuf(v, endian);
        return decrypt ? stripBlockPadding(raw, 4) : raw;
    }

    if (v.length % 2 !== 0) throw new Error(`${variant.toUpperCase()} requires a multiple of 8 bytes`);
    const rCount = rounds > 0 ? rounds : 32;
    for (let i = 0; i < v.length; i += 2) {
        let v0 = v[i], v1 = v[i + 1];
        if (variant === 'xtea') {
            if (decrypt) {
                let sum = Math.imul(d, rCount) >>> 0;
                for (let r = 0; r < rCount; r++) {
                    v1 = (v1 - (((((v0 << 4) ^ (v0 >>> 5)) + v0) >>> 0) ^ ((sum + k[(sum >>> 11) & 3]) >>> 0))) >>> 0;
                    sum = (sum - d) >>> 0;
                    v0 = (v0 - (((((v1 << 4) ^ (v1 >>> 5)) + v1) >>> 0) ^ ((sum + k[sum & 3]) >>> 0))) >>> 0;
                }
            }
            else {
                let sum = 0;
                for (let r = 0; r < rCount; r++) {
                    v0 = (v0 + (((((v1 << 4) ^ (v1 >>> 5)) + v1) >>> 0) ^ ((sum + k[sum & 3]) >>> 0))) >>> 0;
                    sum = (sum + d) >>> 0;
                    v1 = (v1 + (((((v0 << 4) ^ (v0 >>> 5)) + v0) >>> 0) ^ ((sum + k[(sum >>> 11) & 3]) >>> 0))) >>> 0;
                }
            }
        }
        else { // classic TEA
            if (decrypt) {
                let sum = Math.imul(d, rCount) >>> 0;
                for (let r = 0; r < rCount; r++) {
                    v1 = (v1 - ((((v0 << 4) + k[2]) >>> 0) ^ ((v0 + sum) >>> 0) ^ (((v0 >>> 5) + k[3]) >>> 0))) >>> 0;
                    v0 = (v0 - ((((v1 << 4) + k[0]) >>> 0) ^ ((v1 + sum) >>> 0) ^ (((v1 >>> 5) + k[1]) >>> 0))) >>> 0;
                    sum = (sum - d) >>> 0;
                }
            }
            else {
                let sum = 0;
                for (let r = 0; r < rCount; r++) {
                    sum = (sum + d) >>> 0;
                    v0 = (v0 + ((((v1 << 4) + k[0]) >>> 0) ^ ((v1 + sum) >>> 0) ^ (((v1 >>> 5) + k[1]) >>> 0))) >>> 0;
                    v1 = (v1 + ((((v0 << 4) + k[2]) >>> 0) ^ ((v0 + sum) >>> 0) ^ (((v0 >>> 5) + k[3]) >>> 0))) >>> 0;
                }
            }
        }
        v[i] = v0; v[i + 1] = v1;
    }
    const raw = words32ToBuf(v, endian);
    return decrypt ? stripBlockPadding(raw, 8) : raw;
}

function chachaQuarter(s, a, b, c, d) {
    s[a] = (s[a] + s[b]) >>> 0; s[d] = rotl32(s[d] ^ s[a], 16);
    s[c] = (s[c] + s[d]) >>> 0; s[b] = rotl32(s[b] ^ s[c], 12);
    s[a] = (s[a] + s[b]) >>> 0; s[d] = rotl32(s[d] ^ s[a], 8);
    s[c] = (s[c] + s[d]) >>> 0; s[b] = rotl32(s[b] ^ s[c], 7);
}

function chacha20Run(data, keyBuf, { nonce = null, counter = 0, rounds = 20 } = {}) {
    if (keyBuf.length !== 32 && keyBuf.length !== 16) {
        throw new Error(`ChaCha20 requires a 16 or 32-byte key (got ${keyBuf.length} bytes)`);
    }
    const rCount = rounds > 0 && rounds % 2 === 0 ? rounds : 20;
    const expKey = keyBuf.length === 32 ? keyBuf : Buffer.concat([keyBuf, keyBuf]);
    const cWords = keyBuf.length === 32
        ? [0x61707865, 0x3320646e, 0x79622d32, 0x6b206574]
        : [0x61707865, 0x3120646e, 0x79622d36, 0x6b206574];
    const nBuf = nonce && nonce.length ? nonce : Buffer.alloc(12, 0);
    const isIetf = nBuf.length >= 12;
    const effNonce = isIetf ? nBuf.subarray(0, 12) : Buffer.concat([nBuf, Buffer.alloc(Math.max(0, 8 - nBuf.length), 0)]).subarray(0, 8);

    const base = new Uint32Array(16);
    base[0] = cWords[0]; base[1] = cWords[1]; base[2] = cWords[2]; base[3] = cWords[3];
    for (let i = 0; i < 8; i++) base[4 + i] = expKey.readUInt32LE(i * 4);
    let blkCounter = BigInt(Math.max(0, Number(counter) || 0));
    if (isIetf) {
        base[13] = effNonce.readUInt32LE(0);
        base[14] = effNonce.readUInt32LE(4);
        base[15] = effNonce.readUInt32LE(8);
    }
    else {
        base[14] = effNonce.readUInt32LE(0);
        base[15] = effNonce.readUInt32LE(4);
    }

    const out = Buffer.allocUnsafe(data.length);
    const work = new Uint32Array(16);
    const ksBlock = Buffer.allocUnsafe(64);
    for (let off = 0; off < data.length; off += 64) {
        if (isIetf) {
            base[12] = Number(blkCounter & 0xffffffffn) >>> 0;
        }
        else {
            base[12] = Number(blkCounter & 0xffffffffn) >>> 0;
            base[13] = Number((blkCounter >> 32n) & 0xffffffffn) >>> 0;
        }
        work.set(base);
        for (let r = 0; r < rCount; r += 2) {
            chachaQuarter(work, 0, 4, 8, 12);
            chachaQuarter(work, 1, 5, 9, 13);
            chachaQuarter(work, 2, 6, 10, 14);
            chachaQuarter(work, 3, 7, 11, 15);
            chachaQuarter(work, 0, 5, 10, 15);
            chachaQuarter(work, 1, 6, 11, 12);
            chachaQuarter(work, 2, 7, 8, 13);
            chachaQuarter(work, 3, 4, 9, 14);
        }
        for (let i = 0; i < 16; i++) ksBlock.writeUInt32LE((work[i] + base[i]) >>> 0, i * 4);
        const take = Math.min(64, data.length - off);
        for (let j = 0; j < take; j++) out[off + j] = data[off + j] ^ ksBlock[j];
        blkCounter++;
    }
    return out;
}

function salsaQuarter(s, a, b, c, d) {
    s[b] = (s[b] ^ rotl32((s[a] + s[d]) >>> 0, 7)) >>> 0;
    s[c] = (s[c] ^ rotl32((s[b] + s[a]) >>> 0, 9)) >>> 0;
    s[d] = (s[d] ^ rotl32((s[c] + s[b]) >>> 0, 13)) >>> 0;
    s[a] = (s[a] ^ rotl32((s[d] + s[c]) >>> 0, 18)) >>> 0;
}

function salsa20Run(data, keyBuf, { nonce = null, counter = 0, rounds = 20 } = {}) {
    if (keyBuf.length !== 32 && keyBuf.length !== 16) {
        throw new Error(`Salsa20 requires a 16 or 32-byte key (got ${keyBuf.length} bytes)`);
    }
    const rCount = rounds > 0 && rounds % 2 === 0 ? rounds : 20;
    const expKey = keyBuf.length === 32 ? keyBuf : Buffer.concat([keyBuf, keyBuf]);
    const cWords = keyBuf.length === 32
        ? [0x61707865, 0x3320646e, 0x79622d32, 0x6b206574]
        : [0x61707865, 0x3120646e, 0x79622d36, 0x6b206574];
    const effNonce = nonce && nonce.length >= 8
        ? nonce.subarray(0, 8)
        : Buffer.concat([nonce || Buffer.alloc(0), Buffer.alloc(8, 0)]).subarray(0, 8);

    const base = new Uint32Array(16);
    base[0] = cWords[0];
    for (let i = 0; i < 4; i++) base[1 + i] = expKey.readUInt32LE(i * 4);
    base[5] = cWords[1];
    base[6] = effNonce.readUInt32LE(0);
    base[7] = effNonce.readUInt32LE(4);
    base[10] = cWords[2];
    for (let i = 0; i < 4; i++) base[11 + i] = expKey.readUInt32LE(16 + i * 4);
    base[15] = cWords[3];

    let blkCounter = BigInt(Math.max(0, Number(counter) || 0));
    const out = Buffer.allocUnsafe(data.length);
    const work = new Uint32Array(16);
    const ksBlock = Buffer.allocUnsafe(64);
    for (let off = 0; off < data.length; off += 64) {
        base[8] = Number(blkCounter & 0xffffffffn) >>> 0;
        base[9] = Number((blkCounter >> 32n) & 0xffffffffn) >>> 0;
        work.set(base);
        for (let r = 0; r < rCount; r += 2) {
            salsaQuarter(work, 0, 4, 8, 12);
            salsaQuarter(work, 5, 9, 13, 1);
            salsaQuarter(work, 10, 14, 2, 6);
            salsaQuarter(work, 15, 3, 7, 11);
            salsaQuarter(work, 0, 1, 2, 3);
            salsaQuarter(work, 5, 6, 7, 4);
            salsaQuarter(work, 10, 11, 8, 9);
            salsaQuarter(work, 15, 12, 13, 14);
        }
        for (let i = 0; i < 16; i++) ksBlock.writeUInt32LE((work[i] + base[i]) >>> 0, i * 4);
        const take = Math.min(64, data.length - off);
        for (let j = 0; j < take; j++) out[off + j] = data[off + j] ^ ksBlock[j];
        blkCounter++;
    }
    return out;
}

function rc4Run(data, keyBuf, { drop = 0, postXor = 0 } = {}) {
    if (!keyBuf.length) throw new Error('RC4 requires a non-empty key');
    const S = new Uint8Array(256);
    for (let i = 0; i < 256; i++) S[i] = i;
    let j = 0;
    for (let i = 0; i < 256; i++) {
        j = (j + S[i] + keyBuf[i % keyBuf.length]) & 0xff;
        const t = S[i]; S[i] = S[j]; S[j] = t;
    }
    let x = 0, y = 0;
    const step = () => {
        x = (x + 1) & 0xff;
        y = (y + S[x]) & 0xff;
        const t = S[x]; S[x] = S[y]; S[y] = t;
        return S[(S[x] + S[y]) & 0xff];
    };
    for (let d = 0; d < drop; d++) step();
    const out = Buffer.allocUnsafe(data.length);
    for (let k = 0; k < data.length; k++) out[k] = (data[k] ^ step() ^ postXor) & 0xff;
    return out;
}

function aesOrDesRun(data, keyBuf, { family = 'aes', mode = 'ecb', iv = null, decrypt = true } = {}) {
    const m = mode.toLowerCase();
    let alg = '';
    let effKey = keyBuf;
    let blockSize = 16;

    if (family === 'des' || family === '3des') {
        blockSize = 8;
        // OpenSSL 3 / BoringSSL trick: 3DES EDE3 with K1=K2=K3=K (24B) is mathematically identical to single-DES!
        if (keyBuf.length === 8) effKey = Buffer.concat([keyBuf, keyBuf, keyBuf]);
        else if (keyBuf.length === 16) effKey = Buffer.concat([keyBuf, keyBuf.subarray(0, 8)]);
        else if (keyBuf.length === 24) effKey = keyBuf;
        else throw new Error(`DES/3DES requires an 8, 16, or 24-byte key (got ${keyBuf.length} bytes)`);
        alg = m === 'ecb' ? 'des-ede3' : `des-ede3-${m}`;
    }
    else {
        if (![16, 24, 32].includes(keyBuf.length)) {
            throw new Error(`AES requires a 16, 24, or 32-byte key (got ${keyBuf.length} bytes)`);
        }
        alg = `aes-${keyBuf.length * 8}-${m}`;
    }

    const effIv = m === 'ecb' ? null : (iv && iv.length >= blockSize ? iv.subarray(0, blockSize) : Buffer.alloc(blockSize, 0));
    if (decrypt) {
        try {
            const dec = crypto.createDecipheriv(alg, effKey, effIv);
            return Buffer.concat([dec.update(data), dec.final()]);
        }
        catch {
            const decRaw = crypto.createDecipheriv(alg, effKey, effIv);
            decRaw.setAutoPadding(false);
            return stripBlockPadding(Buffer.concat([decRaw.update(data), decRaw.final()]), blockSize);
        }
    }
    const enc = crypto.createCipheriv(alg, effKey, effIv);
    return Buffer.concat([enc.update(data), enc.final()]);
}

function scorePlaintextBuf(buf, extraCribs = []) {
    if (!buf?.length) return { score: -999, text: '', flags: [] };
    const text = (() => {
        try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); }
        catch { return buf.toString('latin1'); }
    })();
    const flags = extractFlags(text, extraCribs);
    let printable = 0;
    for (let i = 0; i < buf.length; i++) {
        const b = buf[i];
        if ((b >= 0x20 && b <= 0x7e) || b === 0x09 || b === 0x0a || b === 0x0d) printable++;
    }
    const ratio = printable / buf.length;
    const score = (flags.length ? 1000 : 0) + Math.round(ratio * 100);
    return { score, printableRatio: Number(ratio.toFixed(3)), text, flags };
}

export function solveSymmetric(input = {}) {
    const cipherSpec = String(input.cipher || input.algorithm || 'auto').toLowerCase();
    const blockMode = String(input.block_mode || input.iv_mode || (input.iv ? 'cbc' : 'ecb')).toLowerCase();
    const decrypt = String(input.op || 'decrypt').toLowerCase() !== 'encrypt';
    const endianOpt = String(input.endian || 'auto').toLowerCase();
    const deltaBig = parseBigInt(input.delta);
    const delta = deltaBig !== null ? (Number(deltaBig & 0xffffffffn) >>> 0) : 0x9e3779b9;
    const rounds = Number(input.rounds || 0);
    const drop = Number(input.drop || 0);
    const extraCribs = Array.isArray(input.cribs) ? input.cribs : String(input.cribs || '').split(',').map(s => s.trim()).filter(Boolean);

    const rawCt = input.ciphertext_hex ? `hex:${input.ciphertext_hex}` : (input.ciphertext ?? input.data ?? input.text);
    const treatAsPlain = !decrypt && !input.ciphertext_hex && typeof rawCt === 'string' && !/^(?:hex|b64|base64|utf8|utf16le|latin1|0x):?/i.test(rawCt);
    const ctCands = treatAsPlain ? [Buffer.from(rawCt, 'utf8')] : parseFlexibleBytes(rawCt, { endian: endianOpt === 'be' ? 'be' : 'le', asCiphertext: true });
    if (!ctCands.length || !ctCands[0].length) {
        throw new Error('Symmetric solver requires non-empty "ciphertext" / "ciphertext_hex" / "text"');
    }
    const ctBuf = ctCands[0];
    const keyCands = parseFlexibleBytes(input.key, { endian: endianOpt === 'be' ? 'be' : 'le', asCiphertext: false });
    if (!keyCands.length || !keyCands[0].length) {
        throw new Error('Symmetric solver requires a non-empty "key" (prefix with hex:, utf8:, utf16le:, or b64: if needed)');
    }
    const ivCands = input.iv ? parseFlexibleBytes(input.iv, { asCiphertext: false }) : [null];

    const attempts = [];
    const pushAttempt = (label, fn) => {
        try {
            const outBuf = fn();
            if (!outBuf) return;
            const evalRes = scorePlaintextBuf(outBuf, extraCribs);
            attempts.push({
                scheme: label,
                byteLength: outBuf.length,
                hex: outBuf.toString('hex'),
                base64: outBuf.toString('base64'),
                plaintext: evalRes.text.slice(0, 2000),
                printableRatio: evalRes.printableRatio,
                score: evalRes.score,
                flags: evalRes.flags,
            });
        }
        catch { }
    };

    const endians = endianOpt === 'auto' ? ['le', 'be'] : [endianOpt];
    for (const kBuf of keyCands) {
        const ivBuf = ivCands[0];
        if (cipherSpec === 'tea' || cipherSpec === 'xtea' || cipherSpec === 'xxtea') {
            for (const end of endians) {
                const ctForEnd = Array.isArray(rawCt) ? parseFlexibleBytes(rawCt, { endian: end, asCiphertext: true })[0] : ctBuf;
                const kForEnd = Array.isArray(input.key) ? parseFlexibleBytes(input.key, { endian: end, asCiphertext: false })[0] : kBuf;
                pushAttempt(`${cipherSpec.toUpperCase()}-${end.toUpperCase()}(delta=0x${delta.toString(16)})`, () => teaFamilyRun(ctForEnd, kForEnd, { variant: cipherSpec, endian: end, delta, rounds, decrypt }));
            }
        }
        else if (cipherSpec === 'rc4') {
            pushAttempt(`RC4${drop ? `-drop${drop}` : ''}`, () => rc4Run(ctBuf, kBuf, { drop }));
        }
        else if (cipherSpec === 'chacha20') {
            const ctrs = input.counter !== undefined || !decrypt ? [Number(input.counter || 0)] : [0, 1];
            for (const ctr of ctrs) {
                const tag = ivBuf?.length === 8 ? 'ChaCha20-DJB64' : 'ChaCha20-IETF96';
                pushAttempt(`${tag}(ctr=${ctr}${rounds ? `,r=${rounds}` : ''})`, () => chacha20Run(ctBuf, kBuf, { nonce: ivBuf, counter: ctr, rounds }));
            }
        }
        else if (cipherSpec === 'salsa20') {
            const ctrs = input.counter !== undefined || !decrypt ? [Number(input.counter || 0)] : [0, 1];
            for (const ctr of ctrs) {
                pushAttempt(`Salsa20(ctr=${ctr}${rounds ? `,r=${rounds}` : ''})`, () => salsa20Run(ctBuf, kBuf, { nonce: ivBuf, counter: ctr, rounds }));
            }
        }
        else if (cipherSpec === 'sm4') {
            if (kBuf.length === 16) {
                const modes = input.block_mode ? [blockMode] : (ivBuf ? ['cbc', 'ctr', 'ecb'] : ['ecb', 'cbc']);
                for (const m of modes) pushAttempt(`SM4-${m.toUpperCase()}`, () => sm4Run(ctBuf, kBuf, { mode: m, iv: ivBuf, decrypt }));
            }
        }
        else if (cipherSpec === 'aes') {
            const modes = input.block_mode ? [blockMode] : (ivBuf ? ['cbc', 'ctr', 'ecb'] : ['ecb', 'cbc']);
            for (const m of modes) pushAttempt(`AES-${kBuf.length * 8}-${m.toUpperCase()}`, () => aesOrDesRun(ctBuf, kBuf, { family: 'aes', mode: m, iv: ivBuf, decrypt }));
        }
        else if (cipherSpec === 'des' || cipherSpec === '3des') {
            const modes = input.block_mode ? [blockMode] : (ivBuf ? ['cbc', 'ecb'] : ['ecb', 'cbc']);
            for (const m of modes) pushAttempt(`${cipherSpec.toUpperCase()}-${m.toUpperCase()}`, () => aesOrDesRun(ctBuf, kBuf, { family: cipherSpec, mode: m, iv: ivBuf, decrypt }));
        }
        else { // cipherSpec === 'auto'
            if (kBuf.length === 16) {
                for (const m of (ivBuf ? ['cbc', 'ecb', 'ctr'] : ['ecb', 'cbc'])) {
                    pushAttempt(`SM4-${m.toUpperCase()}`, () => sm4Run(ctBuf, kBuf, { mode: m, iv: ivBuf, decrypt }));
                    pushAttempt(`AES-128-${m.toUpperCase()}`, () => aesOrDesRun(ctBuf, kBuf, { family: 'aes', mode: m, iv: ivBuf, decrypt }));
                }
                for (const v of ['xxtea', 'xtea', 'tea']) {
                    for (const end of endians) {
                        pushAttempt(`${v.toUpperCase()}-${end.toUpperCase()}`, () => teaFamilyRun(ctBuf, kBuf, { variant: v, endian: end, delta, rounds, decrypt }));
                    }
                }
                if (!ivBuf || ivBuf.length === 8 || ivBuf.length === 12) {
                    pushAttempt('ChaCha20-128(ctr=0)', () => chacha20Run(ctBuf, kBuf, { nonce: ivBuf, counter: 0, rounds }));
                    pushAttempt('Salsa20-128(ctr=0)', () => salsa20Run(ctBuf, kBuf, { nonce: ivBuf, counter: 0, rounds }));
                }
            }
            else if ([24, 32].includes(kBuf.length)) {
                for (const m of (ivBuf ? ['cbc', 'ecb', 'ctr'] : ['ecb', 'cbc'])) {
                    pushAttempt(`AES-${kBuf.length * 8}-${m.toUpperCase()}`, () => aesOrDesRun(ctBuf, kBuf, { family: 'aes', mode: m, iv: ivBuf, decrypt }));
                }
                if (kBuf.length === 32) {
                    for (const ctr of [0, 1]) {
                        pushAttempt(`ChaCha20(ctr=${ctr})`, () => chacha20Run(ctBuf, kBuf, { nonce: ivBuf, counter: ctr, rounds }));
                    }
                    pushAttempt('Salsa20(ctr=0)', () => salsa20Run(ctBuf, kBuf, { nonce: ivBuf, counter: 0, rounds }));
                }
                if (kBuf.length === 24) {
                    for (const m of (ivBuf ? ['cbc', 'ecb'] : ['ecb', 'cbc'])) {
                        pushAttempt(`3DES-${m.toUpperCase()}`, () => aesOrDesRun(ctBuf, kBuf, { family: '3des', mode: m, iv: ivBuf, decrypt }));
                    }
                }
            }
            else if (kBuf.length === 8) {
                for (const m of (ivBuf ? ['cbc', 'ecb'] : ['ecb', 'cbc'])) {
                    pushAttempt(`DES-${m.toUpperCase()}`, () => aesOrDesRun(ctBuf, kBuf, { family: 'des', mode: m, iv: ivBuf, decrypt }));
                }
            }
            pushAttempt(`RC4${drop ? `-drop${drop}` : ''}`, () => rc4Run(ctBuf, kBuf, { drop }));
        }
    }

    attempts.sort((a, b) => b.score - a.score);
    const flags = [...new Set(attempts.flatMap(a => a.flags))];
    return {
        ok: attempts.length > 0,
        operation: decrypt ? 'decrypt' : 'encrypt',
        best: attempts[0] ?? null,
        candidates: attempts.slice(0, 8),
        flags,
    };
}

// ───────────────────────── 5. Zero-Dependency Elliptic Curve Cryptanalysis (ECC) ─────────────────────────

function eccMod(v, p) {
    const r = v % p;
    return r < 0n ? r + p : r;
}

function parsePointInput(pt, p) {
    if (!pt) return null;
    if (Array.isArray(pt) && pt.length >= 2) {
        return { x: eccMod(parseBigInt(pt[0]), p), y: eccMod(parseBigInt(pt[1]), p) };
    }
    if (typeof pt === 'object' && pt.x !== undefined && pt.y !== undefined) {
        return { x: eccMod(parseBigInt(pt.x), p), y: eccMod(parseBigInt(pt.y), p) };
    }
    if (typeof pt === 'string') {
        const s = pt.trim().replace(/^[(\[]|[)\]]$/g, '');
        if (!s || /^(?:inf|infinity|0|O)$/i.test(s)) return null;
        const parts = s.split(/[\s,;:]+/).filter(Boolean);
        if (parts.length >= 2) {
            return { x: eccMod(parseBigInt(parts[0]), p), y: eccMod(parseBigInt(parts[1]), p) };
        }
    }
    return null;
}

export function eccAdd(P, Q, a, mod) {
    if (!P) return Q ? { x: Q.x, y: Q.y } : null;
    if (!Q) return { x: P.x, y: P.y };
    const x1 = eccMod(P.x, mod);
    const y1 = eccMod(P.y, mod);
    const x2 = eccMod(Q.x, mod);
    const y2 = eccMod(Q.y, mod);
    let num;
    let den;
    if (x1 === x2) {
        if (eccMod(y1 + y2, mod) === 0n) return null;
        num = eccMod(3n * x1 * x1 + a, mod);
        den = eccMod(2n * y1, mod);
    }
    else {
        num = eccMod(y2 - y1, mod);
        den = eccMod(x2 - x1, mod);
    }
    const inv = modInv(den, mod);
    if (inv === null) {
        const g = gcd(den, mod);
        const err = new Error(`Non-invertible denominator mod ${mod}`);
        if (g > 1n && g < mod) err.factor = g;
        throw err;
    }
    const lam = eccMod(num * inv, mod);
    const x3 = eccMod(lam * lam - x1 - x2, mod);
    const y3 = eccMod(lam * (x1 - x3) - y1, mod);
    return { x: x3, y: y3 };
}

export function eccMul(kRaw, P, a, mod) {
    if (!P || kRaw === 0n) return null;
    let k = BigInt(kRaw);
    let base = { x: eccMod(P.x, mod), y: eccMod(P.y, mod) };
    if (k < 0n) {
        k = -k;
        base = { x: base.x, y: eccMod(-base.y, mod) };
    }
    let res = null;
    let cur = base;
    while (k > 0n) {
        if (k & 1n) res = eccAdd(res, cur, a, mod);
        k >>= 1n;
        if (k > 0n) cur = eccAdd(cur, cur, a, mod);
    }
    return res;
}

function eccEq(P, Q) {
    if (!P && !Q) return true;
    if (!P || !Q) return false;
    return P.x === Q.x && P.y === Q.y;
}

function eccBsgs(P, Q, a, p, bound) {
    if (!Q) return 0n;
    if (eccEq(P, Q)) return 1n;
    const maxBound = bound > 0n ? bound : p + 1n + 2n * isqrt(p);
    const mBig = isqrt(maxBound) + 1n;
    if (mBig > 550_000n) return null; // Cap memory/time (~80ms max)
    const m = Number(mBig);
    const table = new Map();
    let cur = null;
    for (let j = 0; j < m; j++) {
        const key = cur ? `${cur.x},${cur.y}` : 'O';
        if (!table.has(key)) table.set(key, BigInt(j));
        cur = eccAdd(cur, P, a, p);
    }
    const step = eccMul(-mBig, P, a, p);
    let gamma = Q;
    for (let i = 0; i <= m; i++) {
        const key = gamma ? `${gamma.x},${gamma.y}` : 'O';
        const j = table.get(key);
        if (j !== undefined) {
            const cand = BigInt(i) * mBig + j;
            if (eccEq(eccMul(cand, P, a, p), Q)) return cand;
        }
        gamma = eccAdd(gamma, step, a, p);
    }
    return null;
}

function fpBsgs(g, h, p, orderBound) {
    const mBig = isqrt(orderBound) + 1n;
    if (mBig > 600_000n) return null;
    const m = Number(mBig);
    const table = new Map();
    let cur = 1n;
    for (let j = 0; j < m; j++) {
        if (!table.has(cur)) table.set(cur, BigInt(j));
        cur = (cur * g) % p;
    }
    const gInvM = modInv(modPow(g, mBig, p), p);
    if (gInvM === null) return null;
    let gamma = h % p;
    for (let i = 0; i <= m; i++) {
        const j = table.get(gamma);
        if (j !== undefined) return BigInt(i) * mBig + j;
        gamma = (gamma * gInvM) % p;
    }
    return null;
}

function factorSmallAndMedium(nVal) {
    let rem = nVal < 0n ? -nVal : nVal;
    const factors = new Map();
    const add = (f, c = 1n) => factors.set(f, (factors.get(f) ?? 0n) + c);
    for (const sp of [2n, 3n, 5n, 7n, 11n, 13n]) {
        while (rem % sp === 0n) { add(sp); rem /= sp; }
    }
    for (let d = 17n; d <= 200_000n && d * d <= rem; d += 2n) {
        while (rem % d === 0n) { add(d); rem /= d; }
    }
    // Try Brent-rho once or twice for medium composite factors <= 2^52
    for (let round = 0; round < 3 && rem > 1n && rem < (1n << 52n); round++) {
        if (isProbablePrime(rem)) { add(rem); rem = 1n; break; }
        const f = eccBrentRho(rem, 40_000, BigInt(round + 1));
        if (!f || f <= 1n || f >= rem) break;
        let sub = f;
        if (!isProbablePrime(sub)) {
            const subMap = factorSmallAndMedium(sub);
            for (const [pf, cnt] of subMap) {
                while (rem % pf === 0n) { add(pf); rem /= pf; }
            }
        }
        else {
            while (rem % sub === 0n) { add(sub); rem /= sub; }
        }
    }
    if (rem > 1n) add(rem);
    return factors;
}

function isProbablePrime(n) {
    if (n < 2n) return false;
    for (const p of [2n, 3n, 5n, 7n, 11n, 13n, 17n, 19n, 23n, 29n, 31n, 37n]) {
        if (n === p) return true;
        if (n % p === 0n) return false;
    }
    let d = n - 1n;
    let s = 0n;
    while ((d & 1n) === 0n) { d >>= 1n; s += 1n; }
    for (const a of [2n, 3n, 5n, 7n, 11n, 13n, 17n]) {
        if (a >= n) continue;
        let x = modPow(a, d, n);
        if (x === 1n || x === n - 1n) continue;
        let comp = true;
        for (let r = 1n; r < s; r++) {
            x = (x * x) % n;
            if (x === n - 1n) { comp = false; break; }
        }
        if (comp) return false;
    }
    return true;
}

function eccBrentRho(n, maxSteps = 40000, c = 1n) {
    if (n % 2n === 0n) return 2n;
    let y = 2n;
    let r = 1n;
    let q = 1n;
    let g = 1n;
    let ys = 2n;
    let x = 2n;
    const m = 128n;
    let steps = 0;
    while (g === 1n && steps < maxSteps) {
        x = y;
        for (let i = 0n; i < r; i++) y = ((y * y) + c) % n;
        let k = 0n;
        while (k < r && g === 1n && steps < maxSteps) {
            ys = y;
            const lim = m < (r - k) ? m : (r - k);
            for (let i = 0n; i < lim; i++) {
                y = ((y * y) + c) % n;
                const diff = x > y ? x - y : y - x;
                q = (q * diff) % n;
                steps++;
            }
            g = gcd(q, n);
            k += m;
        }
        r <<= 1n;
    }
    if (g === n) {
        do {
            ys = ((ys * ys) + c) % n;
            const diff = x > ys ? x - ys : ys - x;
            g = gcd(diff, n);
        } while (g === 1n && ++steps < maxSteps + 4096);
    }
    return g > 1n && g < n ? g : null;
}

/**
 * 1.9.0：零依赖椭圆曲线密码分析引擎（Weierstrass E(F_p): y^2 = x^3 + a*x + b mod p）：
 * - 点压缩还原（给定 x 求 y）、标量乘 Q = k*P、点加 P + Q；
 * - Smart's Attack（异常曲线 #E(F_p) = p，Hensel 提升到 E(Z/p^2Z) 毫秒级求解 ECDLP）；
 * - 奇异曲线攻击（Δ = 4a^3 + 27b^2 ≡ 0 mod p：尖点 Cusp 加法同构 + 结点 Split-Node 乘法同构）；
 * - Pohlig-Hellman 子群分解 + Baby-Step Giant-Step（支持光滑阶与中小素域直接求离散对数 k）。
 */
export function solveEcc(input = {}) {
    const extraCribs = String(input.cribs || '').split(',').map(s => s.trim()).filter(Boolean);
    const p = input.p !== undefined ? parseBigInt(input.p) : (input.n !== undefined ? parseBigInt(input.n) : null);
    if (!p || p <= 3n) {
        return { ok: false, error: 'ECC requires prime/modulus p > 3' };
    }
    const a = input.a !== undefined ? eccMod(parseBigInt(input.a), p) : 0n;
    let b = input.b !== undefined ? eccMod(parseBigInt(input.b), p) : null;
    const P = parsePointInput(input.G ?? input.P, p);
    const Q = parsePointInput(input.Q, p);

    // Invalid-curve / missing-b recovery: if b is omitted and P is given, derive b = y_P^2 - x_P^3 - a*x_P mod p!
    if (b === null && P) {
        b = eccMod(P.y * P.y - (P.x * P.x * P.x + a * P.x), p);
    }
    b ??= 0n;

    // 1. Decompress x -> (x, ±y) if requested or only x is supplied
    if (input.ecc_op === 'decompress' || (input.x !== undefined && !P && !Q)) {
        const x = eccMod(parseBigInt(input.x), p);
        const rhs = eccMod(x * x * x + a * x + b, p);
        const y1 = tonelliShanks(rhs, p);
        if (y1 === null) return { ok: false, method: 'decompress', error: 'x does not correspond to a valid point on the curve (quadratic non-residue)' };
        const y2 = eccMod(-y1, p);
        return {
            ok: true,
            method: 'decompress',
            x: x.toString(10),
            y_candidates: [y1.toString(10), ...(y2 !== y1 ? [y2.toString(10)] : [])],
        };
    }

    // 2. Explicit scalar multiplication k * P or point addition P + Q
    if (input.k !== undefined && P && (!Q || input.ecc_op === 'mul')) {
        const k = parseBigInt(input.k);
        try {
            const R = eccMul(k, P, a, p);
            const shared = R ? decodePlaintextInt(R.x, extraCribs) : null;
            return {
                ok: true,
                method: 'scalar_mul',
                result: R ? { x: R.x.toString(10), y: R.y.toString(10) } : 'infinity',
                ...(shared ? { x_decoded: shared, flags: shared.flags } : { flags: [] }),
            };
        }
        catch (err) {
            if (err?.factor) {
                return { ok: true, method: 'ecm_factor_found', factor: err.factor.toString(10), cofactor: (p / err.factor).toString(10), flags: [] };
            }
            throw err;
        }
    }
    if (input.ecc_op === 'add' && P && Q) {
        const R = eccAdd(P, Q, a, p);
        return { ok: true, method: 'point_add', result: R ? { x: R.x.toString(10), y: R.y.toString(10) } : 'infinity', flags: [] };
    }

    if (!P || !Q) {
        return { ok: false, error: 'ECC discrete log requires base point G (or P) and target point Q' };
    }

    const discriminant = eccMod(4n * a * a * a + 27n * b * b, p);
    const finishSecret = (kVal, method, extra = {}) => {
        const dec = decodePlaintextInt(kVal, extraCribs);
        const flags = [...dec.flags];
        // Also check flag{k_decimal} and flag{k_hex} hints
        return {
            ok: true,
            method,
            k: kVal.toString(10),
            k_hex: '0x' + kVal.toString(16),
            plaintext: dec,
            flags,
            ...extra,
        };
    };

    // 3. Singular Curve Attack (Δ = 4a^3 + 27b^2 ≡ 0 mod p)
    if (discriminant === 0n) {
        let r = 0n;
        if (a !== 0n) {
            const inv2a = modInv(eccMod(2n * a, p), p);
            if (inv2a !== null) r = eccMod(-3n * b * inv2a, p);
        }
        const s = eccMod(-2n * r, p);
        if (r === s) {
            // Cusp: (x - r)^3 = y^2 -> additive map u(P) = (x - r) / y mod p
            const invYp = modInv(P.y, p);
            const invYq = modInv(Q.y, p);
            if (invYp !== null && invYq !== null) {
                const uP = eccMod((P.x - r) * invYp, p);
                const uQ = eccMod((Q.x - r) * invYq, p);
                const invUp = modInv(uP, p);
                if (invUp !== null) {
                    const kCand = eccMod(uQ * invUp, p);
                    return finishSecret(kCand, 'singular_cusp', { singularPoint: { x: r.toString(10), y: '0' } });
                }
            }
        }
        else {
            // Node: y^2 = (x - r)^2 * (x - s)
            const diff = eccMod(r - s, p);
            const u = tonelliShanks(diff, p);
            if (u !== null) {
                const mapNode = pt => {
                    const dx = eccMod(pt.x - r, p);
                    const num = eccMod(pt.y + u * dx, p);
                    const den = eccMod(pt.y - u * dx, p);
                    const inv = modInv(den, p);
                    return inv === null ? null : eccMod(num * inv, p);
                };
                const g = mapNode(P);
                const h = mapNode(Q);
                if (g !== null && h !== null && g !== 0n && h !== 0n) {
                    // Pohlig-Hellman in F_p^* of order p - 1 for smooth prime factors
                    const grpOrder = p - 1n;
                    const fac = factorSmallAndMedium(grpOrder);
                    const rems = [];
                    const mods = [];
                    for (const [qPrime, exp] of fac) {
                        const qPow = qPrime ** exp;
                        if (qPrime > (1n << 36n)) continue;
                        const cof = grpOrder / qPow;
                        const gi = modPow(g, cof, p);
                        const hi = modPow(h, cof, p);
                        const ki = fpBsgs(gi, hi, p, qPow);
                        if (ki !== null) {
                            rems.push(ki);
                            mods.push(qPow);
                        }
                    }
                    const combined = crt(rems, mods);
                    if (combined) {
                        return finishSecret(combined.value, 'singular_split_node', { singularPoint: { x: r.toString(10), y: '0' }, modulusSolved: combined.mod.toString(10) });
                    }
                }
            }
        }
    }

    // 4. Smart's Attack on Anomalous Curve (#E(F_p) == p, i.e., p * P == O and p * Q == O)
    try {
        if (eccMul(p, P, a, p) === null && eccMul(p, Q, a, p) === null) {
            const p2 = p * p;
            for (const tweak of [0n, 1n, 2n]) {
                const bLift = (b + tweak * p) % p2;
                const liftPoint = pt => {
                    const rhs = eccMod(pt.x * pt.x * pt.x + a * pt.x + bLift, p2);
                    const resid = eccMod(pt.y * pt.y - rhs, p2);
                    const inv2y = modInv(eccMod(2n * pt.y, p2), p2);
                    if (inv2y === null) return null;
                    const yLift = eccMod(pt.y - resid * inv2y, p2);
                    return { x: pt.x, y: yLift };
                };
                const pTilde = liftPoint(P);
                const qTilde = liftPoint(Q);
                if (!pTilde || !qTilde) continue;
                const pm1P = eccMul(p - 1n, pTilde, a, p2);
                const pm1Q = eccMul(p - 1n, qTilde, a, p2);
                if (!pm1P || !pm1Q) continue;
                const pAdicLog = (R, orig) => {
                    const dx = eccMod(R.x - orig.x, p2);
                    if (dx % p !== 0n) return null;
                    const dy = eccMod(R.y - orig.y, p);
                    const invDy = modInv(dy, p);
                    if (invDy === null) return null;
                    return eccMod((dx / p) * invDy, p);
                };
                const logP = pAdicLog(pm1P, pTilde);
                const logQ = pAdicLog(pm1Q, qTilde);
                if (logP === null || logQ === null || logP === 0n) continue;
                const invLogP = modInv(logP, p);
                if (invLogP === null) continue;
                const kRaw = eccMod(logQ * invLogP, p);
                for (const kCand of [kRaw, eccMod(-kRaw, p)]) {
                    if (eccEq(eccMul(kCand, P, a, p), Q)) {
                        return finishSecret(kCand, 'smarts_anomalous_curve');
                    }
                }
            }
        }
    }
    catch (err) {
        if (err?.factor) {
            return { ok: true, method: 'ecm_factor_found', factor: err.factor.toString(10), cofactor: (p / err.factor).toString(10), flags: [] };
        }
    }

    // 5. Pohlig-Hellman (when curve/point `order` or `order_factors` is supplied) + Direct BSGS
    const explicitOrder = input.order !== undefined ? parseBigInt(input.order) : null;
    if (explicitOrder && explicitOrder > 1n) {
        const facMap = Array.isArray(input.order_factors) && input.order_factors.length
            ? (() => {
                const m = new Map();
                let rem = explicitOrder;
                for (const rawF of input.order_factors) {
                    const f = parseBigInt(rawF);
                    if (f > 1n) {
                        let cnt = 0n;
                        while (rem % f === 0n) { cnt += 1n; rem /= f; }
                        if (cnt > 0n) m.set(f, cnt);
                    }
                }
                if (rem > 1n) {
                    for (const [k, v] of factorSmallAndMedium(rem)) m.set(k, (m.get(k) ?? 0n) + v);
                }
                return m;
            })()
            : factorSmallAndMedium(explicitOrder);

        const rems = [];
        const mods = [];
        for (const [qPrime, exp] of facMap) {
            if (qPrime > (1n << 38n)) continue;
            // Prime-power Pohlig-Hellman lifting for qPrime^exp
            const qPow = qPrime ** exp;
            const P0 = eccMul(explicitOrder / qPow, P, a, p);
            const Q0 = eccMul(explicitOrder / qPow, Q, a, p);
            const gamma = eccMul(qPrime ** (exp - 1n), P0, a, p);
            let kPart = 0n;
            let qk = 1n;
            let okSub = true;
            for (let idx = 0n; idx < exp; idx++) {
                const shifted = eccAdd(Q0, eccMul(-kPart, P0, a, p), a, p);
                const target = eccMul(qPrime ** (exp - 1n - idx), shifted, a, p);
                const digit = eccBsgs(gamma, target, a, p, qPrime);
                if (digit === null) { okSub = false; break; }
                kPart += digit * qk;
                qk *= qPrime;
            }
            if (okSub) {
                rems.push(kPart);
                mods.push(qPow);
            }
        }
        const crtRes = crt(rems, mods);
        if (crtRes) {
            if (eccEq(eccMul(crtRes.value, P, a, p), Q)) {
                return finishSecret(crtRes.value, 'pohlig_hellman_ecdlp', { orderSolved: crtRes.mod.toString(10) });
            }
            // Partial subgroup recovery (Invalid-Curve / Small-Subgroup leak): still return exact residue k mod M!
            if (crtRes.mod > 1n) {
                return {
                    ok: true,
                    partial: true,
                    method: 'pohlig_hellman_partial_subgroup',
                    k_mod: crtRes.value.toString(10),
                    modulus: crtRes.mod.toString(10),
                    flags: [],
                };
            }
        }
    }

    // Direct BSGS for small curves / small discrete logs (up to ~2.5e11 search range)
    const bsgsBound = p <= (1n << 38n) ? (p + 1n + 2n * isqrt(p)) : 100_000_000_000n;
    const directK = eccBsgs(P, Q, a, p, bsgsBound);
    if (directK !== null) {
        return finishSecret(directK, 'bsgs_ecdlp');
    }

    return {
        ok: false,
        discriminant: discriminant.toString(10),
        error: 'ECDLP did not match singular, anomalous (#E=p), small-order BSGS, or provided smooth-order Pohlig-Hellman',
    };
}

// ───────────────────────── 6. Multiplicative Discrete Log (F_p^* / Z_{2^k}^*) & Prime-Power Hensel Lifting ─────────────────────────

function detectPrimePower(nVal) {
    if (!nVal || nVal <= 1n) return null;
    if ((nVal & (nVal - 1n)) === 0n) {
        return { p: 2n, k: BigInt(nVal.toString(2).length - 1) };
    }
    for (const sp of [3n, 5n, 7n, 11n, 13n, 17n, 19n, 23n, 29n, 31n, 37n, 41n, 43n, 47n, 53n, 59n, 61n, 67n, 71n, 73n, 79n, 83n, 89n, 97n, 101n, 127n, 251n, 257n]) {
        if (nVal % sp === 0n) {
            let rem = nVal;
            let k = 0n;
            while (rem % sp === 0n) { rem /= sp; k += 1n; }
            if (rem === 1n) return { p: sp, k };
            return null;
        }
    }
    if (isProbablePrime(nVal)) return { p: nVal, k: 1n };
    const maxK = Math.min(64, nVal.toString(2).length);
    for (let k = maxK; k >= 2; k--) {
        const rt = iroot(nVal, k);
        if (rt.exact && isProbablePrime(rt.root)) {
            return { p: rt.root, k: BigInt(k) };
        }
    }
    return null;
}

function factorOrderRich(nVal, explicitFactors = []) {
    let rem = nVal < 0n ? -nVal : nVal;
    const out = new Map();
    const add = (p, e = 1n) => out.set(p, (out.get(p) ?? 0n) + e);

    for (const rawF of explicitFactors) {
        const f = parseBigInt(rawF);
        if (f && f > 1n) {
            while (rem % f === 0n) { add(f); rem /= f; }
        }
    }

    const splitIntoMap = (m) => {
        if (m <= 1n) return;
        const base = factorSmallAndMedium(m);
        for (const [f, cnt] of base) {
            if (isProbablePrime(f) || f < 40_000_000_000n) {
                add(f, cnt);
                continue;
            }
            let sub = f;
            // Pollard p-1 stage for medium smooth factors
            if (sub < (1n << 96n)) {
                let a = 2n;
                let found = null;
                for (let b = 2n; b <= 12_000n; b++) {
                    a = modPow(a, b, sub);
                    if ((b & 63n) === 0n) {
                        const g = gcd(a > 1n ? a - 1n : 0n, sub);
                        if (g > 1n && g < sub) { found = g; break; }
                    }
                }
                if (!found && sub < (1n << 66n)) {
                    for (let seed = 1n; seed <= 6n && !found; seed++) {
                        found = eccBrentRho(sub, 90_000, seed);
                    }
                }
                if (found && found > 1n && found < sub) {
                    for (let c = 0n; c < cnt; c++) {
                        splitIntoMap(found);
                        splitIntoMap(sub / found);
                    }
                    continue;
                }
            }
            add(sub, cnt);
        }
    };

    splitIntoMap(rem);
    return out;
}

function solveDlogModPow2(gRaw, hRaw, kBits) {
    const mod = 1n << kBits;
    const g = eccMod(gRaw, mod);
    const h = eccMod(hRaw, mod);
    if (h === 1n) return 0n;
    if (g === h) return 1n;
    if ((g & 1n) === 0n || (h & 1n) === 0n) {
        for (let x = 0n; x <= kBits + 2n; x++) {
            if (modPow(g, x, mod) === h) return x;
        }
        return null;
    }
    if (kBits <= 4n) {
        for (let x = 0n; x < mod; x++) {
            if (modPow(g, x, mod) === h) return x;
        }
        return null;
    }
    let cands = [];
    for (let x = 0n; x < 4n; x++) {
        if (modPow(g, x, 8n) === (h & 7n)) cands.push(x);
    }
    if (!cands.length) return null;

    for (let e = 3n; e < kBits; e++) {
        const nextMask = (1n << (e + 1n)) - 1n;
        const target = h & nextMask;
        const step = 1n << (e - 2n);
        const expMod = 1n << (e - 1n);
        const nextSet = new Set();
        for (const x0 of cands) {
            for (const cand of [x0, (x0 + step) % expMod, (x0 + 2n * step) % expMod]) {
                if (modPow(g, cand, 1n << (e + 1n)) === target) {
                    nextSet.add(cand % expMod);
                }
            }
        }
        cands = [...nextSet].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
        if (!cands.length) return null;
    }
    return cands.find(x => modPow(g, x, mod) === h) ?? null;
}

/**
 * 2.4.0：零依赖乘法群离散对数求解器（g^x ≡ h mod p / mod 2^k / 光滑合数模）：
 * - 支持 2^k（如 mod 2^64 / 2^128）O(k) 逐比特提升；
 * - 支持光滑阶 p-1（或子群阶 ord(g)）的 Pohlig-Hellman + Pollard p-1/Brent-rho 自动分解 + BSGS + CRT；
 * - 支持传入 Diffie-Hellman 对端公钥 B（peer_public）一键派生共享密钥 S = B^x mod p 并自动解码 Flag。
 */
export function solveDlog(input = {}) {
    const extraCribs = String(input.cribs || '').split(',').map(s => s.trim()).filter(Boolean);
    const modRaw = input.p ?? input.modulus ?? input.n ?? input.m;
    const gRaw = input.g ?? input.base ?? input.a;
    const hRaw = input.h ?? input.y ?? input.target ?? input.c;
    const m = modRaw !== undefined ? parseBigInt(modRaw) : null;
    const gIn = gRaw !== undefined ? parseBigInt(gRaw) : null;
    const hIn = hRaw !== undefined ? parseBigInt(hRaw) : null;
    if (!m || m <= 2n || gIn === null || hIn === null) {
        return { ok: false, error: 'Discrete log requires modulus p (or n/m) > 2, base g, and target h (for g^x = h mod p)' };
    }
    const g = eccMod(gIn, m);
    const h = eccMod(hIn, m);
    const peerPub = (input.B ?? input.peer_public ?? input.pub) !== undefined
        ? parseBigInt(input.B ?? input.peer_public ?? input.pub)
        : null;

    const finishX = (xVal, method, extra = {}) => {
        const dec = decodePlaintextInt(xVal, extraCribs);
        const flags = new Set(dec.flags);
        let dhShared = null;
        if (peerPub !== null) {
            const sVal = modPow(eccMod(peerPub, m), xVal, m);
            const sDec = decodePlaintextInt(sVal, extraCribs);
            for (const f of sDec.flags) flags.add(f);
            dhShared = {
                value: sVal.toString(10),
                hex: '0x' + sVal.toString(16),
                decoded: sDec,
            };
        }
        return {
            ok: true,
            method,
            x: xVal.toString(10),
            x_hex: '0x' + xVal.toString(16),
            plaintext: dec,
            ...(dhShared ? { sharedSecret: dhShared } : {}),
            flags: [...flags],
            ...extra,
        };
    };

    if (h === 1n) return finishX(0n, 'trivial_identity');
    if (g === h) return finishX(1n, 'trivial_base');

    // 1. Power-of-two modulus 2^k (exact O(k) 2-adic lift!)
    const pp = detectPrimePower(m);
    if (pp && pp.p === 2n) {
        const x2 = solveDlogModPow2(g, h, pp.k);
        if (x2 !== null) {
            return finishX(x2, `dlog_mod_2_pow_${pp.k}`);
        }
        return { ok: false, error: `No discrete logarithm solution modulo 2^${pp.k}` };
    }

    // 2. Pohlig-Hellman over F_p^* (or prime-power p^k Euler totient p^(k-1)*(p-1))
    const explicitOrder = input.order !== undefined ? parseBigInt(input.order) : null;
    let baseOrder = explicitOrder;
    if (!baseOrder) {
        if (pp) {
            baseOrder = (pp.p ** (pp.k - 1n)) * (pp.p - 1n);
        }
        else if (isProbablePrime(m)) {
            baseOrder = m - 1n;
        }
    }

    if (baseOrder && baseOrder > 1n) {
        const facMap = factorOrderRich(baseOrder, Array.isArray(input.order_factors) ? input.order_factors : []);
        // Refine to exact generator order ord(g) over factored primes (handles smooth subgroups inside huge primes!)
        let ordG = baseOrder;
        const ordFactors = new Map();
        for (const [qPrime, exp] of facMap) {
            let curExp = exp;
            while (curExp > 0n && modPow(g, ordG / qPrime, m) === 1n) {
                ordG /= qPrime;
                curExp -= 1n;
            }
            if (curExp > 0n) ordFactors.set(qPrime, curExp);
        }

        if (modPow(g, ordG, m) === 1n && modPow(h, ordG, m) !== 1n) {
            return { ok: false, error: 'No solution: target h is outside the multiplicative subgroup generated by g' };
        }

        const rems = [];
        const mods = [];
        for (const [qPrime, exp] of ordFactors) {
            if (qPrime > (1n << 38n)) continue;
            const qPow = qPrime ** exp;
            const gSub = modPow(g, ordG / qPow, m);
            const hSub = modPow(h, ordG / qPow, m);
            const gamma = modPow(gSub, qPrime ** (exp - 1n), m);
            const gSubInv = modInv(gSub, m);
            if (gSubInv === null) continue;
            let xPart = 0n;
            let qk = 1n;
            let okSub = true;
            for (let idx = 0n; idx < exp; idx++) {
                const shifted = (hSub * modPow(gSubInv, xPart, m)) % m;
                const target = modPow(shifted, qPrime ** (exp - 1n - idx), m);
                const digit = fpBsgs(gamma, target, m, qPrime);
                if (digit === null) { okSub = false; break; }
                xPart += digit * qk;
                qk *= qPrime;
            }
            if (okSub) {
                rems.push(xPart);
                mods.push(qPow);
            }
        }

        const crtRes = crt(rems, mods);
        if (crtRes) {
            if (modPow(g, crtRes.value, m) === h) {
                return finishX(crtRes.value, 'pohlig_hellman_dlog', { subgroupOrderSolved: crtRes.mod.toString(10) });
            }
            // If x = r + t * M with bounded t, solve g^(M * t) = h * g^(-r) via BSGS!
            const gInvR = modInv(modPow(g, crtRes.value, m), m);
            if (gInvR !== null) {
                const gStep = modPow(g, crtRes.mod, m);
                const hRem = (h * gInvR) % m;
                const maxBound = input.bound ? parseBigInt(input.bound) : 200_000_000_000n;
                const tBound = maxBound > crtRes.mod ? (maxBound / crtRes.mod) + 2n : 1_000_000n;
                const tVal = fpBsgs(gStep, hRem, m, tBound <= 250_000_000_000n ? tBound : 250_000_000_000n);
                if (tVal !== null) {
                    const fullX = crtRes.value + tVal * crtRes.mod;
                    if (modPow(g, fullX, m) === h) {
                        return finishX(fullX, 'pohlig_hellman_plus_bsgs', { subgroupModulus: crtRes.mod.toString(10) });
                    }
                }
            }
            if (crtRes.mod > 1n) {
                return {
                    ok: true,
                    partial: true,
                    method: 'pohlig_hellman_partial_subgroup',
                    x_mod: crtRes.value.toString(10),
                    modulus: crtRes.mod.toString(10),
                    flags: [],
                };
            }
        }
    }

    // 3. Composite smooth modulus CRT fallback (m = prod p_i^e_i)
    if (!pp && !isProbablePrime(m) && m < (1n << 96n)) {
        const mFactors = factorOrderRich(m);
        if (mFactors.size >= 2) {
            const cRems = [];
            const cMods = [];
            for (const [pf, pe] of mFactors) {
                const pk = pf ** pe;
                const sub = solveDlog({ g: (g % pk).toString(), h: (h % pk).toString(), p: pk.toString() });
                if (sub.ok && sub.x !== undefined) {
                    const subOrd = sub.subgroupOrderSolved ? BigInt(sub.subgroupOrderSolved) : (pf === 2n ? (pe >= 3n ? (1n << (pe - 2n)) : 2n) : (pf ** (pe - 1n)) * (pf - 1n));
                    cRems.push(BigInt(sub.x) % subOrd);
                    cMods.push(subOrd);
                }
            }
            // Pairwise non-coprime CRT via generalized congruence merge
            if (cRems.length >= 2) {
                let curR = cRems[0];
                let curM = cMods[0];
                let okMerge = true;
                for (let i = 1; i < cRems.length; i++) {
                    const r2 = cRems[i], m2 = cMods[i];
                    const gDiv = gcd(curM, m2);
                    if ((r2 - curR) % gDiv !== 0n) { okMerge = false; break; }
                    const m2Red = m2 / gDiv;
                    const inv = modInv(eccMod(curM / gDiv, m2Red), m2Red);
                    if (inv === null) { okMerge = false; break; }
                    const stepK = eccMod(((r2 - curR) / gDiv) * inv, m2Red);
                    curR = curR + curM * stepK;
                    curM = curM * m2Red;
                }
                if (okMerge && modPow(g, curR, m) === h) {
                    return finishX(curR, 'composite_crt_dlog', { exponentModulus: curM.toString(10) });
                }
            }
        }
    }

    // 4. Direct BSGS for bounded discrete log x <= bound (default up to 2.5e11)
    const directBound = input.bound ? parseBigInt(input.bound) : (m < 250_000_000_000n ? m : 250_000_000_000n);
    const directX = fpBsgs(g, h, m, directBound);
    if (directX !== null && modPow(g, directX, m) === h) {
        return finishX(directX, 'bsgs_dlog');
    }

    return {
        ok: false,
        error: 'Discrete log did not match 2^k lift, smooth-order Pohlig-Hellman, or bounded BSGS',
    };
}

function fpTrimPoly(poly, p) {
    const out = poly.map(c => eccMod(c, p));
    while (out.length > 1 && out[out.length - 1] === 0n) out.pop();
    return out;
}

function fpPolyAddSub(A, B, p, sub = false) {
    const len = Math.max(A.length, B.length);
    const out = new Array(len).fill(0n);
    for (let i = 0; i < len; i++) {
        const av = i < A.length ? A[i] : 0n;
        const bv = i < B.length ? B[i] : 0n;
        out[i] = eccMod(sub ? av - bv : av + bv, p);
    }
    return fpTrimPoly(out, p);
}

function fpPolyMulMod(A, B, modPoly, p) {
    if ((A.length === 1 && A[0] === 0n) || (B.length === 1 && B[0] === 0n)) return [0n];
    const prod = new Array(A.length + B.length - 1).fill(0n);
    for (let i = 0; i < A.length; i++) {
        if (A[i] === 0n) continue;
        for (let j = 0; j < B.length; j++) {
            prod[i + j] = (prod[i + j] + A[i] * B[j]) % p;
        }
    }
    return fpPolyRem(fpTrimPoly(prod, p), modPoly, p);
}

function fpPolyRem(A, B, p) {
    const r = [...A];
    const degB = B.length - 1;
    if (degB < 0 || (degB === 0 && B[0] === 0n)) return r;
    if (degB === 0) return [0n];
    const invLead = modInv(B[degB], p);
    if (invLead === null) return r;
    while (r.length - 1 >= degB && !(r.length === 1 && r[0] === 0n)) {
        const shift = (r.length - 1) - degB;
        const factor = (r[r.length - 1] * invLead) % p;
        for (let i = 0; i <= degB; i++) {
            r[shift + i] = eccMod(r[shift + i] - factor * B[i], p);
        }
        while (r.length > 1 && r[r.length - 1] === 0n) r.pop();
    }
    return r;
}

function fpPolyDivExact(A, B, p) {
    const r = [...A];
    const degB = B.length - 1;
    if (r.length - 1 < degB) return [0n];
    const q = new Array(r.length - degB).fill(0n);
    const invLead = modInv(B[degB], p);
    while (r.length - 1 >= degB && !(r.length === 1 && r[0] === 0n)) {
        const shift = (r.length - 1) - degB;
        const factor = (r[r.length - 1] * invLead) % p;
        q[shift] = factor;
        for (let i = 0; i <= degB; i++) {
            r[shift + i] = eccMod(r[shift + i] - factor * B[i], p);
        }
        while (r.length > 1 && r[r.length - 1] === 0n) r.pop();
    }
    return fpTrimPoly(q, p);
}

function fpPolyMonic(A, p) {
    const t = fpTrimPoly(A, p);
    if (t.length === 1 && t[0] === 0n) return t;
    const inv = modInv(t[t.length - 1], p);
    return inv === null ? t : t.map(c => (c * inv) % p);
}

function fpPolyGcd(A, B, p) {
    let a = fpTrimPoly(A, p);
    let b = fpTrimPoly(B, p);
    while (!(b.length === 1 && b[0] === 0n)) {
        const rem = fpPolyRem(a, b, p);
        a = b;
        b = rem;
    }
    return fpPolyMonic(a, p);
}

function fpPolyPowMod(base, exp, modPoly, p) {
    let res = [1n];
    let cur = fpPolyRem(fpTrimPoly(base, p), modPoly, p);
    let e = exp;
    while (e > 0n) {
        if (e & 1n) res = fpPolyMulMod(res, cur, modPoly, p);
        e >>= 1n;
        if (e > 0n) cur = fpPolyMulMod(cur, cur, modPoly, p);
    }
    return res;
}

function fpRootsCantorZassenhaus(rawCoeffs, p) {
    let f = fpTrimPoly(rawCoeffs, p);
    if (f.length <= 1) return [];
    const roots = new Set();
    if (f[0] === 0n) {
        roots.add(0n);
        while (f.length > 1 && f[0] === 0n) f = f.slice(1);
    }
    if (f.length <= 1) return [...roots];
    f = fpPolyMonic(f, p);

    // Distinct-degree 1 isolation: g(x) = gcd(f(x), x^p - x)
    const xp = fpPolyPowMod([0n, 1n], p, f, p);
    const g = fpPolyGcd(f, fpPolyAddSub(xp, [0n, 1n], p, true), p);
    if (g.length <= 1) return [...roots];

    let seed = 1n;
    const split = (poly) => {
        const deg = poly.length - 1;
        if (deg <= 0) return;
        if (deg === 1) {
            const r = eccMod(-poly[0] * modInv(poly[1], p), p);
            roots.add(r);
            return;
        }
        for (let tries = 0; tries < 64; tries++) {
            seed = (seed * 6364136223846793005n + 1442695040888963407n) % p;
            const h = fpPolyPowMod([seed, 1n], (p - 1n) / 2n, poly, p);
            const d = fpPolyGcd(poly, fpPolyAddSub(h, [1n], p, true), p);
            const dd = d.length - 1;
            if (dd >= 1 && dd < deg) {
                split(d);
                split(fpPolyDivExact(poly, d, p));
                return;
            }
        }
    };
    split(g);
    return [...roots].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function evalPolyHornerMod(coeffs, x, mod) {
    let acc = 0n;
    for (let i = coeffs.length - 1; i >= 0; i--) {
        acc = eccMod(acc * x + coeffs[i], mod);
    }
    return acc;
}

function evalDerivHornerMod(coeffs, x, mod) {
    if (coeffs.length <= 1) return 0n;
    let acc = 0n;
    for (let i = coeffs.length - 1; i >= 1; i--) {
        acc = eccMod(acc * x + BigInt(i) * coeffs[i], mod);
    }
    return acc;
}

/**
 * 2.4.0：素数幂模单变量多项式求根器（Hensel Lifting，f(x) ≡ 0 mod p^k）：
 * - 尤其针对逆向与密码赛题高频的 64/128 位无符号整数溢出方程 f(x) ≡ 0 (mod 2^64 / 2^128)，<2ms 精确还原全部根（含奇异根 f'(r) ≡ 0 mod p 分支）！
 * - 对任意素数 p（含 256-bit 大素数）采用 Cantor-Zassenhaus 求 F_p 基根后逐阶 p-adic 提升到 p^k。
 */
export function solveHensel(input = {}) {
    const extraCribs = String(input.cribs || '').split(',').map(s => s.trim()).filter(Boolean);
    if (!Array.isArray(input.poly_coeffs) || input.poly_coeffs.length < 2) {
        return { ok: false, error: 'Hensel solver requires ascending poly_coeffs = [c0, c1, ..., cd] (degree >= 1)' };
    }
    const coeffs = input.poly_coeffs.map(parseBigInt);
    if (coeffs.some(c => c === null)) {
        return { ok: false, error: 'Invalid integer in poly_coeffs' };
    }

    let p = input.p !== undefined ? parseBigInt(input.p) : null;
    let k = (input.k ?? input.exp ?? input.bits) !== undefined ? parseBigInt(input.k ?? input.exp ?? input.bits) : null;
    const modRaw = input.modulus ?? input.n ?? input.m;
    if ((!p || !k) && modRaw !== undefined) {
        const modVal = parseBigInt(modRaw);
        const pp = detectPrimePower(modVal);
        if (!pp) {
            return { ok: false, error: `Modulus ${modVal} is not a prime power p^k; supply p and k explicitly or use action="coppersmith"` };
        }
        p = pp.p;
        k = pp.k;
    }
    if (!p || p < 2n || !isProbablePrime(p) || !k || k < 1n || k > 512n) {
        return { ok: false, error: 'Hensel solver requires prime p >= 2 and exponent 1 <= k <= 512' };
    }

    const fullMod = p ** k;
    let curRoots = [];
    if (p <= 131_072n) {
        for (let r = 0n; r < p; r++) {
            if (evalPolyHornerMod(coeffs, r, p) === 0n) curRoots.push(r);
        }
    }
    else {
        curRoots = fpRootsCantorZassenhaus(coeffs, p);
    }

    let curMod = p;
    const MAX_BRANCHES = 4096;
    for (let step = 1n; step < k && curRoots.length > 0; step++) {
        const nextMod = curMod * p;
        const nextRoots = [];
        for (const r of curRoots) {
            const val = evalPolyHornerMod(coeffs, r, nextMod);
            const q0 = eccMod(val / curMod, p);
            const deriv = evalDerivHornerMod(coeffs, r, p);
            if (deriv !== 0n) {
                const invD = modInv(deriv, p);
                if (invD !== null) {
                    const t = eccMod(-q0 * invD, p);
                    nextRoots.push(r + t * curMod);
                }
            }
            else if (q0 === 0n) {
                // Singular root: f(r) ≡ 0 (mod p^(step+1)) and f'(r) ≡ 0 (mod p) -> all p lifts survive!
                if (p <= 2048n && nextRoots.length + Number(p) <= MAX_BRANCHES) {
                    for (let t = 0n; t < p; t++) nextRoots.push(r + t * curMod);
                }
                else {
                    nextRoots.push(r);
                }
            }
        }
        curRoots = nextRoots;
        curMod = nextMod;
    }

    const verified = [...new Set(curRoots.map(r => eccMod(r, fullMod)))]
        .filter(r => evalPolyHornerMod(coeffs, r, fullMod) === 0n)
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

    const flags = new Set();
    const decodedRoots = verified.slice(0, 32).map(r => {
        const dec = decodePlaintextInt(r, extraCribs);
        for (const f of dec.flags) flags.add(f);
        // Also check little-endian 8B/16B ASCII packing (ubiquitous in C uint64_t / uint128_t reverse checks!)
        const hexEven = r.toString(16).padStart(Math.max(2, Math.ceil(r.toString(16).length / 2) * 2), '0');
        const leText = Buffer.from(hexEven, 'hex').reverse().toString('latin1');
        for (const f of extractFlags(leText, extraCribs)) flags.add(f);
        return {
            root: r.toString(10),
            hex: '0x' + r.toString(16),
            asciiBE: dec.utf8,
            ...(/^[ -~]{4,}$/.test(leText) ? { asciiLE: leText } : {}),
            flags: [...new Set([...dec.flags, ...extractFlags(leText, extraCribs)])],
        };
    });

    return {
        ok: verified.length > 0,
        method: 'hensel_prime_power_lift',
        p: p.toString(10),
        k: Number(k),
        modulus: fullMod.toString(10),
        rootCount: verified.length,
        roots: verified.slice(0, 64).map(r => r.toString(10)),
        decodedRoots,
        flags: [...flags],
    };
}


// ───────────────────────── 7. AES-GCM Nonce-Reuse (Forbidden Attack: GF(2^128) GHASH Key Recovery & Tag Forgery) ─────────────────────────

const GF128_POLY_MOD = (1n << 128n) | 0x87n; // x^128 + x^7 + x^2 + x + 1 (NIST SP 800-38D bit-reflected)

function bytes16ToGf128(buf) {
    let elem = 0n;
    for (let i = 0; i < 16; i++) {
        const b = i < buf.length ? buf[i] : 0;
        for (let bit = 0; bit < 8; bit++) {
            if ((b >> (7 - bit)) & 1) {
                elem |= 1n << BigInt(i * 8 + bit);
            }
        }
    }
    return elem;
}

function gf128ToBytes16(elem) {
    const out = Buffer.alloc(16, 0);
    for (let i = 0; i < 16; i++) {
        let byteVal = 0;
        for (let bit = 0; bit < 8; bit++) {
            if ((elem >> BigInt(i * 8 + bit)) & 1n) {
                byteVal |= 1 << (7 - bit);
            }
        }
        out[i] = byteVal;
    }
    return out;
}

function gf128Mul(a, b) {
    let res = 0n;
    let cur = a;
    let y = b;
    while (y > 0n) {
        if (y & 1n) res ^= cur;
        y >>= 1n;
        cur <<= 1n;
        if (cur & (1n << 128n)) cur ^= GF128_POLY_MOD;
    }
    return res;
}

function gf128Sq(a) {
    return gf128Mul(a, a);
}

function gf128Pow(base, exp) {
    let res = 1n;
    let cur = base;
    let e = exp;
    while (e > 0n) {
        if (e & 1n) res = gf128Mul(res, cur);
        e >>= 1n;
        if (e > 0n) cur = gf128Sq(cur);
    }
    return res;
}

function gf128Inv(a) {
    if (a === 0n) return 0n;
    // a^(2^128 - 2) in GF(2^128)
    return gf128Pow(a, (1n << 128n) - 2n);
}

function buildGhashBlocks(aadBuf, ctBuf) {
    const blocks = [];
    const pushPadded = (b) => {
        for (let off = 0; off < b.length; off += 16) {
            const blk = Buffer.alloc(16, 0);
            b.copy(blk, 0, off, Math.min(b.length, off + 16));
            blocks.push(bytes16ToGf128(blk));
        }
    };
    if (aadBuf && aadBuf.length > 0) pushPadded(aadBuf);
    if (ctBuf && ctBuf.length > 0) pushPadded(ctBuf);
    const lenBlk = Buffer.alloc(16, 0);
    lenBlk.writeBigUInt64BE(BigInt((aadBuf?.length ?? 0) * 8), 0);
    lenBlk.writeBigUInt64BE(BigInt((ctBuf?.length ?? 0) * 8), 8);
    blocks.push(bytes16ToGf128(lenBlk));
    return blocks;
}

export function evalGhash(H, aadBuf, ctBuf) {
    const blocks = buildGhashBlocks(aadBuf, ctBuf);
    let y = 0n;
    for (const blk of blocks) {
        y = gf128Mul(y ^ blk, H);
    }
    return y;
}

function gf128TrimPoly(P) {
    const out = [...P];
    while (out.length > 1 && out[out.length - 1] === 0n) out.pop();
    return out;
}

function gf128PolyAdd(A, B) {
    const n = Math.max(A.length, B.length);
    const out = new Array(n).fill(0n);
    for (let i = 0; i < n; i++) {
        out[i] = (i < A.length ? A[i] : 0n) ^ (i < B.length ? B[i] : 0n);
    }
    return gf128TrimPoly(out);
}

function gf128PolyMonic(A) {
    const t = gf128TrimPoly(A);
    if (t.length === 1 && t[0] === 0n) return t;
    const inv = gf128Inv(t[t.length - 1]);
    return t.map(c => gf128Mul(c, inv));
}

function gf128PolyDivMod(A, B) {
    const r = [...gf128TrimPoly(A)];
    const b = gf128TrimPoly(B);
    const degB = b.length - 1;
    if (r.length - 1 < degB) return { q: [0n], r };
    const q = new Array(r.length - degB).fill(0n);
    const invLead = gf128Inv(b[degB]);
    while (r.length - 1 >= degB && !(r.length === 1 && r[0] === 0n)) {
        const shift = (r.length - 1) - degB;
        const factor = gf128Mul(r[r.length - 1], invLead);
        q[shift] = factor;
        for (let i = 0; i <= degB; i++) {
            r[shift + i] ^= gf128Mul(factor, b[i]);
        }
        while (r.length > 1 && r[r.length - 1] === 0n) r.pop();
    }
    return { q: gf128TrimPoly(q), r: gf128TrimPoly(r) };
}

function gf128PolyMulMod(A, B, modP) {
    if ((A.length === 1 && A[0] === 0n) || (B.length === 1 && B[0] === 0n)) return [0n];
    const prod = new Array(A.length + B.length - 1).fill(0n);
    for (let i = 0; i < A.length; i++) {
        if (A[i] === 0n) continue;
        for (let j = 0; j < B.length; j++) {
            prod[i + j] ^= gf128Mul(A[i], B[j]);
        }
    }
    return gf128PolyDivMod(prod, modP).r;
}

function gf128PolyGcd(A, B) {
    let a = gf128TrimPoly(A);
    let b = gf128TrimPoly(B);
    while (!(b.length === 1 && b[0] === 0n)) {
        const rem = gf128PolyDivMod(a, b).r;
        a = b;
        b = rem;
    }
    return gf128PolyMonic(a);
}

function gf128RootsCantorZassenhaus(rawPoly) {
    let f = gf128TrimPoly(rawPoly);
    if (f.length <= 1) return [];
    const roots = new Set();
    if (f[0] === 0n) {
        roots.add(0n);
        while (f.length > 1 && f[0] === 0n) f = f.slice(1);
    }
    if (f.length <= 1) return [...roots];
    f = gf128PolyMonic(f);

    // Compute Y^(2^128) mod f(Y) via 128 polynomial squarings in GF(2^128)[Y]
    let yPow = gf128PolyDivMod([0n, 1n], f).r;
    for (let i = 0; i < 128; i++) {
        yPow = gf128PolyMulMod(yPow, yPow, f);
    }
    // Distinct linear factors: g(Y) = gcd(f(Y), Y^(2^128) + Y)
    const g = gf128PolyGcd(f, gf128PolyAdd(yPow, [0n, 1n]));
    if (g.length <= 1) return [...roots];

    let prng = 0x5eed123456789abcn;
    const split = (poly) => {
        const deg = poly.length - 1;
        if (deg <= 0) return;
        if (deg === 1) {
            roots.add(gf128Mul(poly[0], gf128Inv(poly[1])));
            return;
        }
        // Characteristic-2 equal-degree splitting via Trace(r * Y) = sum_{j=0..127} (r * Y)^(2^j) mod poly
        for (let attempt = 0; attempt < 64; attempt++) {
            prng ^= (prng << 13n) & ((1n << 128n) - 1n);
            prng ^= prng >> 7n;
            prng = gf128Mul(prng ^ BigInt(attempt + 3), 0x9e3779b97f4a7c15f39cc0605cedc835n);
            const rElem = prng || BigInt(attempt + 2);
            let term = gf128PolyDivMod([0n, rElem], poly).r;
            let trace = [0n];
            for (let j = 0; j < 128; j++) {
                trace = gf128PolyAdd(trace, term);
                if (j < 127) term = gf128PolyMulMod(term, term, poly);
            }
            const d = gf128PolyGcd(poly, trace);
            const dd = d.length - 1;
            if (dd >= 1 && dd < deg) {
                split(d);
                split(gf128PolyDivMod(poly, d).q);
                return;
            }
        }
    };
    split(g);
    return [...roots];
}

function parseGcmBytes(val) {
    if (val === undefined || val === null || val === '') return Buffer.alloc(0);
    if (Buffer.isBuffer(val)) return val;
    const s = String(val).trim();
    if (/^utf8:/i.test(s)) return Buffer.from(s.slice(5), 'utf8');
    if (/^(?:b64|base64):/i.test(s)) return Buffer.from(s.replace(/^(?:b64|base64):/i, ''), 'base64');
    const cleanHex = s.replace(/^0x|^hex:/i, '').replace(/\s+/g, '');
    if (/^[0-9a-fA-F]*$/.test(cleanHex) && cleanHex.length % 2 === 0) {
        return Buffer.from(cleanHex, 'hex');
    }
    return Buffer.from(s, 'utf8');
}

/**
 * 2.5.0：免 Sage AES-GCM Nonce 复用攻击（Forbidden Attack）与流密钥重用恢复引擎（action="gcm"）：
 * - 输入同 Key + Nonce 下的两条密文与认证标签 (c1, tag1, aad1?)、(c2, tag2, aad2?)（可选第 3 条 (c3, tag3, aad3?) 消歧）：
 *   1) 若提供 known_plaintext1（p1），立即异或恢复密钥流 KS = c1 ⊕ p1，解密 c2/c3 并提取 Flag；
 *   2) 在有限域 GF(2^128) = F_2[x]/(x^128 + x^7 + x^2 + x + 1) 上构造 GHASH 多项式并用 Cantor-Zassenhaus + Trace 分裂毫秒级求得全部认证子密钥 H 及掩码 E_K(J_0)；
 *   3) 若提供 forge_ciphertext（或 forge_plaintext + p1），直接伪造通过 NIST SP 800-38D 校验的 16 字节认证标签 forgedTagHex！
 */
export function solveGcmNonceReuse(input = {}) {
    const extraCribs = String(input.cribs || '').split(',').map(s => s.trim()).filter(Boolean);
    const c1 = parseGcmBytes(input.c1 ?? input.ciphertext1);
    const c2 = parseGcmBytes(input.c2 ?? input.ciphertext2);
    const t1 = parseGcmBytes(input.tag1 ?? input.t1);
    const t2 = parseGcmBytes(input.tag2 ?? input.t2);
    const aad1 = parseGcmBytes(input.aad1 ?? input.aad ?? '');
    const aad2 = parseGcmBytes(input.aad2 ?? input.aad ?? '');

    if (t1.length !== 16 || t2.length !== 16) {
        return { ok: false, error: 'AES-GCM Forbidden Attack requires 16-byte authentication tags tag1 and tag2 (hex or b64:...)' };
    }

    const flags = new Set();
    const xorStreamLen = Math.min(c1.length, c2.length);
    const p1XorP2 = Buffer.allocUnsafe(xorStreamLen);
    for (let i = 0; i < xorStreamLen; i++) p1XorP2[i] = c1[i] ^ c2[i];

    let recoveredP2 = null;
    let recoveredKeystream = null;
    if (input.known_plaintext1 !== undefined || input.p1 !== undefined) {
        const p1 = parseGcmBytes(input.known_plaintext1 !== undefined && !/^(?:hex:|0x|b64:|base64:|utf8:)/i.test(String(input.known_plaintext1))
            ? `utf8:${input.known_plaintext1}`
            : (input.known_plaintext1 ?? input.p1));
        const ksLen = Math.min(c1.length, p1.length);
        recoveredKeystream = Buffer.allocUnsafe(ksLen);
        for (let i = 0; i < ksLen; i++) recoveredKeystream[i] = c1[i] ^ p1[i];
        const decLen = Math.min(c2.length, recoveredKeystream.length);
        const p2Buf = Buffer.allocUnsafe(decLen);
        for (let i = 0; i < decLen; i++) p2Buf[i] = c2[i] ^ recoveredKeystream[i];
        const p2Txt = p2Buf.toString('utf8');
        for (const f of extractFlags(p2Txt, extraCribs)) flags.add(f);
        recoveredP2 = {
            hex: p2Buf.toString('hex'),
            utf8: p2Txt,
        };
    }

    // Build GHASH difference polynomial over GF(2^128)[H]:
    // revBlocks[i] multiplies H^(i+1), constant term is T1 ^ T2!
    const rev1 = buildGhashBlocks(aad1, c1).reverse();
    const rev2 = buildGhashBlocks(aad2, c2).reverse();
    const maxDeg = Math.max(rev1.length, rev2.length);
    const poly = new Array(maxDeg + 1).fill(0n);
    poly[0] = bytes16ToGf128(t1) ^ bytes16ToGf128(t2);
    for (let i = 0; i < maxDeg; i++) {
        poly[i + 1] = (i < rev1.length ? rev1[i] : 0n) ^ (i < rev2.length ? rev2[i] : 0n);
    }

    let hRoots = gf128RootsCantorZassenhaus(poly).filter(h => h !== 0n);

    // Optional 3rd message (c3, tag3, aad3) disambiguates H uniquely!
    if (hRoots.length > 1 && (input.tag3 || input.t3)) {
        const c3 = parseGcmBytes(input.c3 ?? input.ciphertext3);
        const t3 = parseGcmBytes(input.tag3 ?? input.t3);
        const aad3 = parseGcmBytes(input.aad3 ?? input.aad ?? '');
        if (t3.length === 16) {
            const t1Elem = bytes16ToGf128(t1);
            const t3Elem = bytes16ToGf128(t3);
            const filtered = hRoots.filter(h => (t1Elem ^ evalGhash(h, aad1, c1)) === (t3Elem ^ evalGhash(h, aad3, c3)));
            if (filtered.length > 0) hRoots = filtered;
        }
    }

    const forgeAad = parseGcmBytes(input.forge_aad ?? input.aad1 ?? input.aad ?? '');
    let forgeCt = input.forge_ciphertext !== undefined ? parseGcmBytes(input.forge_ciphertext) : null;
    if (!forgeCt && input.forge_plaintext !== undefined && recoveredKeystream) {
        const fp = parseGcmBytes(!/^(?:hex:|0x|b64:|base64:|utf8:)/i.test(String(input.forge_plaintext))
            ? `utf8:${input.forge_plaintext}`
            : input.forge_plaintext);
        if (fp.length <= recoveredKeystream.length) {
            forgeCt = Buffer.allocUnsafe(fp.length);
            for (let i = 0; i < fp.length; i++) forgeCt[i] = fp[i] ^ recoveredKeystream[i];
        }
    }

    const t1Elem = bytes16ToGf128(t1);
    const candidates = hRoots.map(h => {
        const ej0 = t1Elem ^ evalGhash(h, aad1, c1);
        const entry = {
            hHex: gf128ToBytes16(h).toString('hex'),
            ej0Hex: gf128ToBytes16(ej0).toString('hex'),
        };
        if (forgeCt !== null) {
            const forgedTag = evalGhash(h, forgeAad, forgeCt) ^ ej0;
            entry.forgedCiphertextHex = forgeCt.toString('hex');
            entry.forgedAadHex = forgeAad.toString('hex');
            entry.forgedTagHex = gf128ToBytes16(forgedTag).toString('hex');
        }
        return entry;
    });

    return {
        ok: candidates.length > 0 || recoveredP2 !== null,
        method: 'aes_gcm_forbidden_attack_gf2_128',
        polynomialDegree: gf128TrimPoly(poly).length - 1,
        p1XorP2Hex: p1XorP2.toString('hex'),
        ...(recoveredKeystream ? { keystreamHex: recoveredKeystream.toString('hex') } : {}),
        ...(recoveredP2 ? { decryptedPlaintext2: recoveredP2 } : {}),
        hCandidateCount: candidates.length,
        candidates,
        ...(candidates[0]?.forgedTagHex ? {
            forgedCiphertextHex: candidates[0].forgedCiphertextHex,
            forgedTagHex: candidates[0].forgedTagHex,
        } : {}),
        flags: [...flags],
    };
}



