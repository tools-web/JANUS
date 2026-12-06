import { createHash } from 'node:crypto';
import { MAX_DERIVED_BYTES } from '../evidence-store.js';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const hostId = host => host.id ?? host.kind ?? 'unknown';

async function readStable(host, file, signal) {
    signal?.throwIfAborted();
    const before = await host.stat(file);
    if (!before?.isFile || before.size > MAX_DERIVED_BYTES) throw new Error('Evidence input must be a regular file within the 100 MB read limit.');
    const bytes = await host.readFile(file);
    signal?.throwIfAborted();
    const second = await host.readFile(file);
    const after = await host.stat(file);
    signal?.throwIfAborted();
    const digest = hash(bytes);
    if (!after?.isFile || before.size !== bytes.length || after.size !== before.size || after.mtimeMs !== before.mtimeMs
        || second.length !== bytes.length || hash(second) !== digest)
        throw new Error('Evidence input changed during read-only verification; nothing was accepted.');
    return { bytes, sha256: digest, size: bytes.length, modified: new Date(before.mtimeMs).toISOString() };
}
function summary(entry) {
    return { id: entry.id, kind: entry.kind, createdAt: entry.createdAt, hash: entry.hash,
        ...(entry.kind === 'inspection' ? { filename: entry.data.source.filename, sha256: entry.data.source.sha256, source: entry.data.source.path } : {}),
        ...(entry.kind === 'derived' ? { filename: entry.data.filename, sha256: entry.data.sha256, parents: entry.data.parents } : {}),
        ...(entry.kind === 'conclusion' ? { category: entry.data.category, text: entry.data.text, references: entry.data.references, status: entry.data.status } : {}) };
}

export function makeEvidenceTool(host) {
    return {
        name: 'Evidence',
        description: `Reopen and maintain this session's durable forensic evidence journal.
- Read(mode="analyze") saves original-file hashes, source metadata, tool version/parameters and before/after checks.
- list/show reopens the journal and verifies its hash chain and retained derivative bytes. verify additionally rereads original files on the current host; unavailable other hosts are explicitly unverified.
- recover explicitly removes only a stale lock whose owning process is proven to have exited and whose full record chain, HEAD, and derived bytes all verify. Active/ambiguous owners or damaged data are not changed. Use after a reported interrupted writer; never as routine cleanup.
- conclusion records an observation, inference or unverified hypothesis. Observations/inferences require references to saved record IDs plus a concrete byte range, timestamp with timezone, or artifact locator. Citations do not independently prove a semantic conclusion.
- derive retains an already-generated file in the application-owned derived directory with parent evidence IDs and tool/version/parameters. It never executes the file or modifies its original path.
- export creates and reopens a JSON report under the application-owned session directory. It includes metadata/citations, not source bytes. No arbitrary output path is accepted.`,
        schema: {
            type: 'object',
            properties: {
                action: { type: 'string', enum: ['list', 'show', 'verify', 'recover', 'conclusion', 'derive', 'export'] },
                record_id: { type: 'string', description: 'Saved evidence ID for show.' },
                category: { type: 'string', enum: ['observation', 'inference', 'hypothesis'] },
                text: { type: 'string' },
                references: { type: 'array', items: { type: 'object', properties: {
                    recordId: { type: 'string' }, offset: { type: 'integer' }, length: { type: 'integer' },
                    timestamp: { type: 'string' }, artifact: { type: 'string' },
                }, required: ['recordId'] } },
                file_path: { type: 'string', description: 'Existing derivative to retain, on the current host.' },
                parents: { type: 'array', items: { type: 'string' }, description: 'Saved source/derivative IDs for derive.' },
                tool: { type: 'object', properties: { name: { type: 'string' }, version: { type: 'string' }, parameters: { type: 'object' } }, required: ['name', 'version', 'parameters'] },
            },
            required: ['action'],
        },
        readOnly: input => ['list', 'show', 'verify'].includes(input.action),
        label: input => `证据记录 · ${input.action || 'list'}`,
        paths: (input, cwd) => input.action === 'derive' && input.file_path ? [host.resolve(cwd, input.file_path)] : [],
        async run(input, ctx = {}) {
            const store = ctx.evidenceStore;
            if (!store) throw new Error('Persistent evidence storage is unavailable in this session; no record was saved.');
            const options = { signal: ctx.signal };
            let result;
            if (input.action === 'conclusion') {
                result = summary(await store.appendConclusion({ category: input.category, text: input.text, references: input.references ?? [] }, options));
            }
            else if (input.action === 'recover') result = await store.recover(options);
            else if (input.action === 'derive') {
                if (typeof input.file_path !== 'string' || !input.file_path.trim()) throw new Error('file_path is required for derive.');
                const file = host.resolve(ctx.cwd, input.file_path);
                const verified = await readStable(host, file, ctx.signal);
                result = summary(await store.appendDerived({ bytes: verified.bytes, filename: host.path?.basename(file) ?? file,
                    parents: input.parents, tool: input.tool, origin: { path: file, host: host.label ?? host.kind, hostId: hostId(host),
                        sha256: verified.sha256, size: verified.size, modified: verified.modified, verifiedUnchangedAfterRead: true } }, options));
            }
            else if (input.action === 'export') result = await store.exportVerified(options);
            else if (['list', 'show', 'verify'].includes(input.action)) {
                const snapshot = await store.snapshot(options);
                if (input.action === 'show') {
                    result = snapshot.entries.find(entry => entry.id === input.record_id);
                    if (!result) throw new Error('Evidence record ID was not found in this session.');
                }
                else if (input.action === 'list') result = { count: snapshot.count, headHash: snapshot.headHash, chainAndDerivedBytesVerified: true,
                    originalsRechecked: false, entries: snapshot.entries.slice(-200).map(summary), truncated: snapshot.count > 200 };
                else {
                    const originals = [...new Map(snapshot.entries.filter(e => e.kind === 'inspection')
                        .map(e => [`${e.data.source.hostId ?? e.data.source.host}\0${e.data.source.path}\0${e.data.source.sha256}`, e])).values()];
                    if (originals.length > 200) throw new Error('Original verification exceeds 200 unique sources; journal is intact but this full recheck was not performed.');
                    const checked = [], unavailable = [];
                    for (const entry of originals) {
                        const source = entry.data.source;
                        if (source.hostId !== hostId(host)) { unavailable.push({ id: entry.id, host: source.host, reason: 'Source host is not the current tool host.' }); continue; }
                        const actual = await readStable(host, source.path, ctx.signal);
                        if (actual.sha256 !== source.sha256 || actual.size !== source.size || actual.modified !== source.modified)
                            throw new Error(`Original evidence no longer matches the saved analysis: ${entry.id}`);
                        checked.push(entry.id);
                    }
                    result = { count: snapshot.count, headHash: snapshot.headHash, chainAndDerivedBytesVerified: true,
                        originalFilesChecked: checked, unavailableOriginals: unavailable, allRecordedOriginalsRechecked: unavailable.length === 0 };
                }
            }
            else throw new Error('Unknown Evidence action.');
            return { content: JSON.stringify(result, null, 2), display: `证据 · ${input.action}` };
        },
    };
}
