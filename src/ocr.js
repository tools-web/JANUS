import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const OCR_LIMITS = Object.freeze({ inputBytes: 50 * 1024 * 1024, imageBytes: 24 * 1024 * 1024, pixels: 16_000_000, dimension: 10_000, pages: 10, defaultPages: 3, chars: 80_000, words: 15_000, processBytes: 4 * 1024 * 1024, timeoutMs: 120_000, parallel: 2 });
const externalHelper = name => fileURLToPath(new URL(`../desktop/main/${name}`, import.meta.url)).replace(/([\\/])app\.asar([\\/])/i, '$1app.asar.unpacked$2');
const windowsHelper = externalHelper('ocr-helper-windows.ps1');
const windowsPdfHelper = externalHelper('ocr-helper-windows-pdf.ps1');
const imageHelper = fileURLToPath(new URL('../desktop/main/ocr-helper-image.mjs', import.meta.url));
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const abortError = () => Object.assign(new Error('OCR cancelled'), { name: 'AbortError', code: 'OCR_CANCELLED' });
const checkAbort = signal => { if (signal?.aborted) throw abortError(); };

/** Fixed helpers only. No shell, interactive window, inherited stdin, or unbounded output. */
export function runOcrCommand(command, args, { signal, timeoutMs = 20_000, maxBytes = OCR_LIMITS.processBytes, env = process.env } = {}) {
    checkAbort(signal);
    return new Promise((resolve, reject) => {
        const child = spawn(command, args, { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env });
        let settled = false, terminalError, size = 0, timer;
        const out = [], err = [];
        const finish = error => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            signal?.removeEventListener('abort', cancel);
            const result = { stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8'), exitCode: child.exitCode };
            if (error) {
                Object.assign(error, result);
                if (child.signalCode) error.signal = child.signalCode;
                reject(error);
            }
            else resolve(result);
        };
        const stop = error => {
            if (settled || terminalError) return;
            terminalError = error;
            clearTimeout(timer);
            // Wait for close before releasing the backend's concurrency slot.
            // SIGKILL is non-ignorable on Unix and terminates the direct process on Windows.
            child.kill('SIGKILL');
        };
        const cancel = () => stop(abortError());
        const capture = target => data => {
            if (terminalError) return;
            size += data.length;
            if (size > maxBytes) return stop(Object.assign(new Error('OCR process output exceeded its byte limit'), { code: 'OCR_OUTPUT_LIMIT' }));
            target.push(data);
        };
        child.stdout.on('data', capture(out));
        child.stderr.on('data', capture(err));
        child.on('error', error => { terminalError ??= error; });
        child.on('close', code => finish(terminalError ?? (code === 0 ? null : Object.assign(new Error(`OCR helper exited ${code}`), { code: 'OCR_PROCESS_FAILED' }))));
        signal?.addEventListener('abort', cancel, { once: true });
        timer = setTimeout(() => stop(Object.assign(new Error('OCR timed out'), { code: 'OCR_TIMEOUT' })), timeoutMs);
        if (signal?.aborted) cancel();
    });
}

export function imageDimensions(bytes) {
    let width, height, type;
    if (bytes.length >= 24 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
        width = bytes.readUInt32BE(16); height = bytes.readUInt32BE(20); type = 'png';
    }
    else if (bytes.length >= 26 && bytes.toString('ascii', 0, 2) === 'BM') {
        const dib = bytes.readUInt32LE(14);
        if (dib === 12) { width = bytes.readUInt16LE(18); height = bytes.readUInt16LE(20); }
        else if (dib >= 40 && bytes.length >= 30) { width = bytes.readInt32LE(18); height = Math.abs(bytes.readInt32LE(22)); }
        type = 'bmp';
    }
    else if (bytes.length >= 4 && bytes[0] === 255 && bytes[1] === 216) {
        type = 'jpeg';
        for (let i = 2; i + 3 < bytes.length;) {
            if (bytes[i++] !== 255) continue;
            while (bytes[i] === 255) i++;
            const marker = bytes[i++];
            if (marker === 0xda || marker === 0xd9) break;
            if (marker === 1 || (marker >= 0xd0 && marker <= 0xd8)) continue;
            if (i + 2 > bytes.length) break;
            const length = bytes.readUInt16BE(i);
            if (length < 2 || i + length > bytes.length) break;
            if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker) && length >= 7) {
                height = bytes.readUInt16BE(i + 3); width = bytes.readUInt16BE(i + 5); break;
            }
            i += length;
        }
    }
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) throw new Error('OCR supports valid PNG, JPEG, BMP images and PDF files only');
    if (width > OCR_LIMITS.dimension || height > OCR_LIMITS.dimension || width * height > OCR_LIMITS.pixels) throw new Error('OCR image dimensions exceed the pixel limit');
    return { width, height, type };
}

function optionsOf(options = {}) {
    const rotation = options.rotation ?? 0;
    if (![0, 90, 180, 270].includes(rotation)) throw new Error('rotation must be 0, 90, 180, or 270 clockwise degrees');
    const pages = options.pages;
    if (pages !== undefined && (!Array.isArray(pages) || !pages.length || pages.length > OCR_LIMITS.pages || pages.some(p => !Number.isSafeInteger(p) || p < 1) || new Set(pages).size !== pages.length)) throw new Error('pages must contain 1 to 10 unique positive page numbers');
    const languages = options.languages;
    if (languages !== undefined && (!Array.isArray(languages) || !languages.length || languages.length > 3 || languages.some(l => typeof l !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_-]{1,30}$/.test(l)))) throw new Error('languages must contain 1 to 3 installed language identifiers');
    const region = options.region;
    if (region !== undefined && (!region || ['x', 'y', 'width', 'height'].some(k => !Number.isSafeInteger(region[k])) || region.x < 0 || region.y < 0 || region.width < 1 || region.height < 1 || Object.keys(region).some(k => !['x', 'y', 'width', 'height'].includes(k)))) throw new Error('region requires non-negative x/y and positive integer width/height');
    return { rotation, pages, languages, region };
}

async function executable(name, { platform, env }) {
    const suffix = platform === 'win32' ? '.exe' : '';
    const dirs = String(env.PATH ?? env.Path ?? '').split(platform === 'win32' ? ';' : ':').map(p => p.replace(/^"|"$/g, '')).filter(p => path.isAbsolute(p));
    if (platform === 'win32' && name === 'tesseract') for (const base of [env.ProgramFiles, env['ProgramFiles(x86)']]) if (base) dirs.push(path.join(base, 'Tesseract-OCR'));
    for (const dir of dirs) {
        const candidate = path.join(dir, name + suffix);
        try { if ((await fs.stat(candidate)).isFile()) return await fs.realpath(candidate); } catch { /* not installed here */ }
    }
    return null;
}

export function parseTesseractTsv(tsv) {
    const words = [], lines = new Map();
    for (const line of tsv.split(/\r?\n/).slice(1)) {
        const cols = line.split('\t');
        if (cols.length < 12 || cols[0] !== '5') continue;
        const text = cols.slice(11).join('\t').trim();
        if (!text) continue;
        const [x, y, width, height, confidence] = cols.slice(6, 11).map(Number);
        if (![x, y, width, height].every(n => Number.isFinite(n) && n >= 0)) throw new Error('OCR returned an invalid word bounding box');
        const word = { text, x, y, width, height, confidence: Number.isFinite(confidence) && confidence >= 0 && confidence <= 100 ? confidence : null };
        words.push(word);
        if (words.length > OCR_LIMITS.words) throw new Error('OCR word limit exceeded');
        const key = cols.slice(1, 5).join(':');
        if (!lines.has(key)) lines.set(key, []);
        lines.get(key).push(text);
    }
    const scores = words.map(w => w.confidence).filter(c => c !== null);
    return { text: [...lines.values()].map(line => line.join(' ')).join('\n'), words, confidence: scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : null };
}

/** Preserve recognized characters; reconstruct only spacing using adjacent word boxes. */
export function reconstructOcrLines(lines) {
    const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
    const punctuation = /^\p{P}+$/u;
    return lines.map(line => {
        if (!Array.isArray(line.words) || !line.words.length) return line.text ?? '';
        return line.words.map((word, i) => {
            if (!i) return word.text;
            const previous = line.words[i - 1];
            const gap = word.x - previous.x - previous.width;
            const tight = gap >= -2 && gap < Math.max(previous.height, word.height) * 0.25;
            const contiguous = cjk.test(previous.text.at(-1)) && cjk.test(word.text[0]);
            return `${tight && (contiguous || punctuation.test(previous.text) || punctuation.test(word.text)) ? '' : ' '}${word.text}`;
        }).join('');
    }).join('\n');
}

/** A local backend: never downloads an engine or transmits source bytes. Output root is application-owned. */
export function createOcrBackend({ platform = process.platform, env = process.env, derivedRoot = path.join(os.tmpdir(), 'solo-ocr'), runner = runOcrCommand, discover, clock = Date.now } = {}) {
    let active = 0, cached;
    async function status({ signal } = {}) {
        checkAbort(signal);
        if (discover) return discover({ signal });
        if (cached && clock() - cached.at < 30_000) return cached.result;
        const errors = [], engines = [];
        const tesseract = await executable('tesseract', { platform, env });
        if (tesseract) {
            try {
                const r = await runner(tesseract, ['--list-langs'], { signal, timeoutMs: 10_000, env });
                const languages = r.stdout.split(/\r?\n/).map(s => s.trim()).filter(s => /^[A-Za-z][A-Za-z0-9_]{1,30}$/.test(s) && s !== 'osd');
                let version = 'unknown';
                try { version = (await runner(tesseract, ['--version'], { signal, timeoutMs: 10_000, env })).stdout.split(/\r?\n/, 1)[0].trim() || version; }
                catch (error) { if (error.name === 'AbortError') throw error; }
                if (languages.length) engines.push({ id: 'tesseract', version, command: tesseract, languages, numericalConfidence: true });
                else errors.push('Tesseract has no installed recognition language');
            } catch (error) { if (error.name === 'AbortError') throw error; errors.push(`Tesseract unavailable: ${error.message}`); }
        }
        if (platform === 'win32') {
            const ps = path.join(env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
            try {
                const r = await runner(ps, ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', windowsHelper, '-Mode', 'status'], { signal, timeoutMs: 15_000, env });
                const result = JSON.parse(r.stdout.replace(/^\uFEFF/, '').trim());
                if (result.available && Array.isArray(result.languages) && result.languages.length) engines.push({ id: 'windows', version: result.version ?? 'Windows.Media.Ocr/unknown', command: ps, languages: result.languages, numericalConfidence: false, maxImageDimension: result.maxImageDimension });
                else errors.push('Windows OCR has no installed recognition language');
            } catch (error) { if (error.name === 'AbortError') throw error; errors.push(`Windows OCR unavailable: ${error.message}`); }
        }
        const [pdftoppm, pdfinfo] = await Promise.all([executable('pdftoppm', { platform, env }), executable('pdfinfo', { platform, env })]);
        const pdf = { available: Boolean(pdftoppm && pdfinfo), kind: 'poppler', pdftoppm, pdfinfo };
        if (!pdf.available && platform === 'win32') {
            const ps = path.join(env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
            try {
                const r = await runner(ps, ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', windowsPdfHelper, '-Mode', 'status'], { signal, timeoutMs: 15_000, env });
                const native = JSON.parse(r.stdout.replace(/^\uFEFF/, '').trim());
                if (native.available) Object.assign(pdf, { available: true, kind: 'windows', command: ps, version: native.version ?? 'Windows.Data.Pdf/unknown' });
            } catch (error) { if (error.name === 'AbortError') throw error; errors.push(`Windows PDF renderer unavailable: ${error.message}`); }
        }
        const result = { available: engines.length > 0, engines, pdf, reasons: errors };
        cached = { at: clock(), result };
        return result;
    }
    async function recognize(filePath, options = {}) {
        const validated = optionsOf(options);
        checkAbort(options.signal);
        if (active >= OCR_LIMITS.parallel) throw Object.assign(new Error('OCR is busy; at most two jobs may run at once'), { code: 'OCR_BUSY' });
        active++;
        const started = clock(), controller = new AbortController();
        const externalAbort = () => controller.abort();
        options.signal?.addEventListener('abort', externalAbort, { once: true });
        if (options.signal?.aborted) externalAbort();
        let timedOut = false;
        const timer = setTimeout(() => { timedOut = true; controller.abort(); }, OCR_LIMITS.timeoutMs);
        let original, originalSha256, originalSize, originalMtimeMs, artifactDir, failure;
        const diagnostics = [];
        const run = async (command, args, more = {}) => {
            checkAbort(controller.signal);
            const remaining = Math.max(1, OCR_LIMITS.timeoutMs - (clock() - started));
            try {
                const r = await runner(command, args, { signal: controller.signal, timeoutMs: Math.min(remaining, 30_000), env, ...more });
                diagnostics.push({ command: path.basename(command), args, exitCode: r.exitCode, stdout: r.stdout, stderr: r.stderr });
                return r;
            } catch (error) {
                diagnostics.push({ command: path.basename(command), args, exitCode: error.exitCode ?? null, stdout: error.stdout ?? '', stderr: error.stderr ?? '', error: error.code ?? error.message });
                throw error;
            }
        };
        try {
            if (typeof filePath !== 'string' || !path.isAbsolute(filePath) || /^\\\\|^\/\//.test(filePath)) throw new Error('OCR requires an absolute local file path; network paths are not supported');
            original = await fs.realpath(filePath);
            if (/^\\\\|^\/\//.test(original)) throw new Error('OCR does not read network paths');
            const st = await fs.stat(original);
            if (!st.isFile() || st.size > OCR_LIMITS.inputBytes) throw new Error('OCR source must be a regular file no larger than 50 MiB');
            const bytes = await fs.readFile(original);
            const loadedStat = await fs.stat(original);
            if (bytes.length > OCR_LIMITS.inputBytes) throw new Error('OCR source exceeds the size limit');
            if (loadedStat.size !== st.size || loadedStat.mtimeMs !== st.mtimeMs) throw Object.assign(new Error('OCR source changed while it was being read; no result accepted'), { code: 'OCR_SOURCE_CHANGED' });
            originalSize = st.size; originalMtimeMs = st.mtimeMs;
            originalSha256 = hash(bytes);
            const pdf = bytes.subarray(0, 1024).includes(Buffer.from('%PDF-'));
            const image = pdf ? null : imageDimensions(bytes);
            if (!pdf && bytes.length > OCR_LIMITS.imageBytes) throw new Error('OCR image exceeds the 24 MiB limit');
            const capability = await status({ signal: controller.signal });
            if (!capability.available) throw Object.assign(new Error(`No usable installed local OCR engine. ${capability.reasons?.join('; ') || 'Install/configure a local engine explicitly before retrying.'}`), { code: 'OCR_UNAVAILABLE', capability });
            if (pdf && !capability.pdf?.available) throw Object.assign(new Error('Scanned PDF OCR requires Windows native PDF support or installed pdftoppm/pdfinfo; no renderer was downloaded'), { code: 'OCR_PDF_RENDERER_UNAVAILABLE' });
            const aliasesFor = id => id === 'windows' ? { eng: 'en-US', chi_sim: 'zh-Hans-CN', 'zh-CN': 'zh-Hans-CN' } : { 'en-US': 'eng', 'zh-Hans-CN': 'chi_sim', 'zh-CN': 'chi_sim' };
            const engine = validated.languages
                ? capability.engines.find(candidate => validated.languages.every(l => candidate.languages.includes(aliasesFor(candidate.id)[l] || l)))
                : capability.engines.find(candidate => candidate.languages.some(l => ['chi_sim', 'zh-Hans-CN'].includes(l))) ?? capability.engines[0];
            if (!engine) throw new Error(`OCR requested languages are not installed: ${validated.languages.join(', ')}`);
            const warnings = [], aliases = aliasesFor(engine.id);
            let languages = validated.languages?.map(l => aliases[l] || l);
            if (!languages) languages = engine.id === 'windows'
                ? [engine.languages.includes('zh-Hans-CN') ? 'zh-Hans-CN' : engine.languages[0]]
                : engine.languages.includes('chi_sim') ? ['chi_sim', ...(engine.languages.includes('eng') ? ['eng'] : [])] : [engine.languages.includes('eng') ? 'eng' : engine.languages[0]];
            for (const language of languages) if (!engine.languages.includes(language)) throw new Error(`OCR language ${language} is not installed for ${engine.id}`);
            if (engine.id === 'windows' && languages.length > 1) {
                warnings.push('Windows OCR accepts one recognition language per pass; the first requested language was used.');
                languages = languages.slice(0, 1);
            }
            await fs.mkdir(derivedRoot, { recursive: true });
            artifactDir = await fs.mkdtemp(path.join(derivedRoot, 'job-'));
            const snapshot = path.join(artifactDir, `source-copy.${pdf ? 'pdf' : image.type}`);
            await fs.writeFile(snapshot, bytes, { flag: 'wx' });
            let pageCount = 1;
            if (pdf) {
                if (capability.pdf.kind === 'windows') {
                    const info = await run(capability.pdf.command, ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', windowsPdfHelper, '-Mode', 'info', '-InputPath', snapshot]);
                    pageCount = JSON.parse(info.stdout.replace(/^\uFEFF/, '').trim()).pageCount;
                } else {
                    const info = await run(capability.pdf.pdfinfo, ['-enc', 'UTF-8', snapshot]);
                    pageCount = Number(info.stdout.match(/^Pages:\s+(\d+)\s*$/m)?.[1]);
                }
                if (!Number.isSafeInteger(pageCount) || pageCount < 1 || pageCount > 100_000) throw new Error('PDF renderer did not return a valid page count');
            }
            const selectedPages = validated.pages ?? Array.from({ length: Math.min(pageCount, OCR_LIMITS.defaultPages) }, (_, i) => i + 1);
            if (selectedPages.some(p => p > pageCount)) throw new Error(`OCR requested a page beyond the document (${pageCount} pages)`);
            if (selectedPages.length < pageCount) warnings.push(`Partial document: OCR processed pages ${selectedPages.join(', ')} of ${pageCount}; request remaining pages explicitly.`);
            const pages = [];
            let chars = 0, wordCount = 0;
            for (const page of selectedPages) {
                let imagePath = snapshot;
                if (pdf) {
                    const prefix = path.join(artifactDir, `page-${page}`);
                    imagePath = `${prefix}.png`;
                    if (capability.pdf.kind === 'windows') await run(capability.pdf.command, ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', windowsPdfHelper, '-Mode', 'render', '-InputPath', snapshot, '-OutputPath', imagePath, '-Page', String(page)]);
                    else await run(capability.pdf.pdftoppm, ['-f', String(page), '-l', String(page), '-singlefile', '-scale-to', '2400', '-r', '200', '-png', snapshot, prefix]);
                    const renderedStat = await fs.stat(imagePath);
                    if (!renderedStat.isFile() || renderedStat.size > OCR_LIMITS.imageBytes) throw new Error('Rendered PDF page exceeds the image byte limit');
                    imageDimensions(await fs.readFile(imagePath));
                }
                const prepared = path.join(artifactDir, `ocr-page-${page}.png`);
                const prep = await run(process.execPath, ['--max-old-space-size=256', imageHelper, imagePath, prepared, JSON.stringify({ region: validated.region, rotation: validated.rotation })], { env: { ...env, ELECTRON_RUN_AS_NODE: '1' } });
                const geometry = JSON.parse(prep.stdout.trim());
                if (!['sourceWidth', 'sourceHeight', 'width', 'height'].every(k => Number.isInteger(geometry[k]) && geometry[k] > 0 && geometry[k] <= OCR_LIMITS.dimension) || geometry.width * geometry.height > OCR_LIMITS.pixels) throw new Error('OCR preprocessing returned invalid geometry');
                let result;
                if (engine.id === 'tesseract') {
                    const response = await run(engine.command, [prepared, 'stdout', '-l', languages.join('+'), '--psm', '3', 'tsv']);
                    result = parseTesseractTsv(response.stdout);
                }
                else if (engine.id === 'windows') {
                    const response = await run(engine.command, ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', windowsHelper, '-Mode', 'recognize', '-InputPath', prepared, '-Language', languages[0]]);
                    result = JSON.parse(response.stdout.replace(/^\uFEFF/, '').trim());
                    result.confidence = null; // WinRT exposes no numeric confidence; never infer one.
                    result.words = (result.words ?? []).map(word => ({ ...word, confidence: null }));
                }
                else throw new Error('Unsupported OCR engine');
                if (typeof result.text !== 'string' || !Array.isArray(result.words) || result.words.length > OCR_LIMITS.words) throw new Error('OCR returned an invalid or oversized result');
                if (result.text.length > OCR_LIMITS.chars) throw new Error('OCR text output exceeds the character limit');
                if (result.words.some(w => typeof w.text !== 'string' || !['x', 'y', 'width', 'height'].every(k => Number.isFinite(w[k]) && w[k] >= 0))) throw new Error('OCR returned an invalid word bounding box');
                const rawText = result.text;
                if (engine.id === 'windows' && Array.isArray(result.lines)) {
                    // Match line words to already validated flat words; never trust a separate unbounded list.
                    if (result.lines.length > OCR_LIMITS.words || result.lines.reduce((n, l) => n + (l.words?.length ?? 0), 0) !== result.words.length) throw new Error('OCR returned invalid line metadata');
                    let offset = 0;
                    const lines = result.lines.map(l => { const words = result.words.slice(offset, offset + l.words.length); offset += l.words.length; return { text: l.text, words }; });
                    result.text = reconstructOcrLines(lines);
                }
                chars += result.text.length;
                if (chars > OCR_LIMITS.chars) throw new Error('OCR text output exceeds the character limit');
                wordCount += result.words.length;
                if (wordCount > OCR_LIMITS.words) throw new Error('OCR total word limit exceeded');
                const requiresReview = result.confidence === null || result.confidence < 60 || result.words.some(w => w.confidence !== null && w.confidence < 60);
                pages.push({ page, text: result.text, rawText, textTransform: rawText === result.text ? 'none' : 'bounding_box_spacing', words: result.words, confidence: result.confidence, confidenceSource: engine.id === 'tesseract' ? 'tesseract_word_mean' : 'not_provided_by_engine', requiresReview, language: languages.join('+'), region: validated.region ?? { x: 0, y: 0, width: geometry.sourceWidth, height: geometry.sourceHeight }, rotation: validated.rotation, geometry, image: prepared });
            }
            checkAbort(controller.signal);
            const verifiedSha256 = await sourceHash(original), finalStat = await fs.stat(original);
            if (verifiedSha256 !== originalSha256 || finalStat.size !== originalSize || finalStat.mtimeMs !== originalMtimeMs) throw Object.assign(new Error('OCR result discarded: original file or metadata changed during analysis'), { code: 'OCR_SOURCE_CHANGED' });
            if (pages.some(p => p.confidence === null)) warnings.push('The installed OCR engine does not expose numerical confidence. Confidence is unknown; manually verify the text and source regions.');
            if (pages.some(p => p.textTransform !== 'none')) warnings.push('Word-box spacing was reconstructed for readability; recognized characters were preserved. Exact engine text remains in each page rawText field.');
            if (pages.some(p => p.confidence !== null && p.requiresReview)) warnings.push('Low-confidence text (below 60/100) requires manual correction against the source image.');
            const result = { status: pages.some(p => p.text.trim()) ? 'ok' : 'no_text', engine: engine.id, engineVersion: engine.version ?? `${engine.id}/unknown`, source: original,
                sourceStat: { size: originalSize, modified: new Date(originalMtimeMs).toISOString(), mtimeMs: originalMtimeMs }, originalSha256, verifiedSha256, unchanged: true,
                totalPages: pageCount, pages, warnings, artifactDir, derived: true, diagnostics };
            if (result.status === 'no_text') warnings.push('The OCR engine ran but found no readable text. This is not a successful transcription.');
            await fs.writeFile(path.join(artifactDir, 'ocr-result.json'), JSON.stringify(result, null, 2), { flag: 'wx' });
            await fs.writeFile(path.join(artifactDir, 'ocr-text.txt'), pages.map(p => `--- Page ${p.page} ---\n${p.text}`).join('\n\n'), { flag: 'wx' });
            return result;
        }
        catch (error) {
            failure = timedOut ? Object.assign(new Error('OCR timed out'), { code: 'OCR_TIMEOUT', cause: error }) : error;
            if (originalSha256) {
                try { const st = await fs.stat(original); if (await sourceHash(original) !== originalSha256 || st.size !== originalSize || st.mtimeMs !== originalMtimeMs) failure = Object.assign(new Error('OCR result discarded: original file changed during analysis'), { code: 'OCR_SOURCE_CHANGED', cause: error }); }
                catch (hashError) { failure = Object.assign(new Error('OCR original could not be re-verified; no result accepted'), { code: 'OCR_SOURCE_UNVERIFIED', cause: hashError }); }
            }
            if (artifactDir) {
                await fs.writeFile(path.join(artifactDir, 'ocr-failure.json'), JSON.stringify({ status: 'failed', code: failure.code ?? 'OCR_FAILED', message: failure.message, originalSha256, diagnostics }, null, 2)).catch(() => {});
                failure.artifactDir = artifactDir;
            }
            throw failure;
        }
        finally {
            clearTimeout(timer);
            options.signal?.removeEventListener('abort', externalAbort);
            active--;
        }
    }
    return { status, recognize };
}

async function sourceHash(file) {
    const st = await fs.stat(file);
    if (!st.isFile() || st.size > OCR_LIMITS.inputBytes) throw new Error('Original file no longer matches the accepted source limits');
    const bytes = await fs.readFile(file);
    if (bytes.length > OCR_LIMITS.inputBytes) throw new Error('Original file exceeded accepted source limits');
    return hash(bytes);
}

export function formatOcrResult(result) {
    const lines = [`Local OCR: ${result.engine}; status: ${result.status}`, `Original SHA-256: ${result.originalSha256}`, `Verified SHA-256: ${result.verifiedSha256}`, `Original unchanged: ${result.unchanged}`, `Derived results: ${result.artifactDir}`];
    for (const page of result.pages) {
        lines.push(`\n--- Page ${page.page} / ${result.totalPages} ---`, `Language: ${page.language}; rotation: ${page.rotation} clockwise; source region: ${JSON.stringify(page.region)}`, `Confidence: ${page.confidence === null ? 'unknown (not provided by engine)' : page.confidence.toFixed(1) + '/100'}${page.requiresReview ? '; manual verification required' : ''}`, page.text || '[No text recognized]');
    }
    if (result.warnings.length) lines.push('\nWarnings:', ...result.warnings);
    return lines.join('\n');
}
