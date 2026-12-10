// Built-in MCP: JAR / WAR / EAR / CLASS Java decompiler & code reader (zero GUI, no jadx-gui needed).
// Uses pure-Node ZIP & JVM .class parsing plus automatic CFR / Vineflower / Procyon / javap cascade.
import path from 'node:path';
import { serve, need } from './_lib.mjs';
import {
    auditJarSinks,
    decompileClass,
    inspectJar,
    readJarResource,
    searchJar,
    setupDecompiler,
} from './java-decompiler-lib.mjs';
import { discoverJdks, indexJavaRepository, queryJavaCallTrace } from '../src/java-audit-index.js';
import { verifyEvidenceAnchor } from '../src/java-audit-ledger.js';

const INDEX_CACHE = new Map();
const INDEX_TTL_MS = 60_000;
function getCachedJavaIndex(rootDir, skills = [], force = false) {
    const abs = path.resolve(String(rootDir || ''));
    const key = `${abs}|${[...(skills || [])].sort().join(',')}`;
    const hit = INDEX_CACHE.get(key);
    if (!force && hit && Date.now() - hit.ts < INDEX_TTL_MS)
        return hit.index;
    const index = indexJavaRepository(abs, { skills });
    INDEX_CACHE.set(key, { ts: Date.now(), index });
    if (INDEX_CACHE.size > 3) {
        const oldest = INDEX_CACHE.keys().next().value;
        INDEX_CACHE.delete(oldest);
    }
    return index;
}

serve({
    name: 'janus-java-decompiler',
    version: '1.1.0',
    instructions: 'Direct headless JAR/WAR/EAR/CLASS/APK/DEX Java & Android decompiler plus zero-compilation Java/Spring/MyBatis source audit indexer. For archives prefer jar_inspect -> jar_audit_sinks / jar_search -> jar_decompile & jar_read_resource over jadx-gui. For source repos prefer java_source_index -> java_call_trace -> Read -> java_verify_anchor.',
    tools: [
        {
            name: 'jar_inspect',
            description: 'Inspect a .jar, .war, .ear, .apk, or .class file directly without GUI or extraction. Lists MANIFEST.MF, Spring Boot BOOT-INF/classes & dependencies, non-vendor app classes, and config resources.',
            inputSchema: {
                type: 'object',
                properties: {
                    path: { type: 'string', description: 'Absolute or relative path to the .jar / .war / .ear / .class / .apk file.' },
                    filter: { type: 'string', description: 'Optional substring filter for class or resource names.' },
                    include_vendor: { type: 'boolean', description: 'Include third-party vendor packages (default false).' },
                    limit: { type: 'number', description: 'Max classes to return (default 120, max 500).' },
                },
                required: ['path'],
                additionalProperties: false,
            },
            annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
            handler: async (args) => {
                need(args, 'path');
                return JSON.stringify(inspectJar(args.path, {
                    filter: args.filter,
                    includeVendor: Boolean(args.include_vendor),
                    limit: args.limit,
                }), null, 2);
            },
        },
        {
            name: 'jar_audit_sinks',
            description: 'Fast one-shot security & CTF hotspot scan over a .jar/.war/.class: finds Spring/Servlet routes, RCE/Deserialization/JNDI/SpEL/SSTI/XXE/SQLi/SSRF/ZipSlip sinks, hardcoded secrets/flags, and risky dependencies in BOOT-INF/lib.',
            inputSchema: {
                type: 'object',
                properties: {
                    path: { type: 'string', description: 'Path to the .jar / .war / .class file.' },
                    include_vendor: { type: 'boolean', description: 'Also scan third-party vendor classes (default false).' },
                    limit: { type: 'number', description: 'Max sink rows to return (default 80).' },
                },
                required: ['path'],
                additionalProperties: false,
            },
            annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
            handler: async (args) => {
                need(args, 'path');
                return JSON.stringify(auditJarSinks(args.path, {
                    includeVendor: Boolean(args.include_vendor),
                    limit: args.limit,
                }), null, 2);
            },
        },
        {
            name: 'jar_search',
            description: 'Search regex or substring across all .class constant pools (strings, method names, field names, method calls) and text resources inside a .jar/.war/.apk without decompressing to disk.',
            inputSchema: {
                type: 'object',
                properties: {
                    path: { type: 'string', description: 'Path to the .jar / .war / .apk / .class file.' },
                    query: { type: 'string', description: 'Case-insensitive substring or regex pattern to search (e.g. "flag", "Runtime.exec", "SECRET").' },
                    scope: { type: 'string', enum: ['all', 'classes', 'resources'], description: 'Search scope (default "all").' },
                    include_vendor: { type: 'boolean', description: 'Include vendor packages (default false).' },
                    limit: { type: 'number', description: 'Max matches to return (default 60, max 200).' },
                },
                required: ['path', 'query'],
                additionalProperties: false,
            },
            annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
            handler: async (args) => {
                need(args, 'path', 'query');
                return JSON.stringify(searchJar(args.path, args.query, {
                    scope: args.scope || 'all',
                    includeVendor: Boolean(args.include_vendor),
                    limit: args.limit,
                }), null, 2);
            },
        },
        {
            name: 'jar_decompile',
            description: 'Read-only decompilation of a class inside a .jar/.war/.apk or a standalone .class/.dex file directly to readable Java source / annotated JVM or Dalvik bytecode (highlights JNI native methods in APKs). Never opens jadx-gui.',
            inputSchema: {
                type: 'object',
                properties: {
                    path: { type: 'string', description: 'Path to the .jar / .war / .class file.' },
                    class_name: { type: 'string', description: 'Target class name (e.g. "com.example.FlagController", "FlagController", or "BOOT-INF/classes/com/example/App.class"). Omit to decompile Main-Class/Start-Class.' },
                    engine: { type: 'string', enum: ['auto', 'cfr', 'vineflower', 'procyon', 'fernflower', 'javap', 'builtin'], description: 'Decompiler backend (default "auto").' },
                    max_chars: { type: 'number', description: 'Max characters to return (default 48000).' },
                },
                required: ['path'],
                additionalProperties: false,
            },
            annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
            handler: async (args) => {
                need(args, 'path');
                const res = decompileClass(args.path, {
                    className: args.class_name || '',
                    engine: args.engine || 'auto',
                    maxChars: Number(args.max_chars) || 48_000,
                });
                const hdr = [
                    `// Class: ${res.className} (${res.javaVersion}) | Engine: ${res.engine}`,
                    res.entry ? `// Entry: ${res.entry}` : '',
                    res.note ? `// ${res.note}` : '',
                ].filter(Boolean).join('\n');
                return `${hdr}\n\n${res.source}`;
            },
        },
        {
            name: 'jar_read_resource',
            description: 'Read a text/config resource directly from inside a .jar/.war/.apk (e.g. "META-INF/MANIFEST.MF", "BOOT-INF/classes/application.yml", "WEB-INF/web.xml", "pom.xml", "*.jsp").',
            inputSchema: {
                type: 'object',
                properties: {
                    path: { type: 'string', description: 'Path to the .jar / .war / .apk file.' },
                    entry: { type: 'string', description: 'Entry path or suffix inside the archive (e.g. "application.yml" or "META-INF/MANIFEST.MF").' },
                    max_chars: { type: 'number', description: 'Max characters to return (default 40000).' },
                },
                required: ['path', 'entry'],
                additionalProperties: false,
            },
            annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
            handler: async (args) => {
                need(args, 'path', 'entry');
                const res = readJarResource(args.path, args.entry, Number(args.max_chars) || 40_000);
                return `// ${res.entry} (${res.size} bytes)\n\n${res.text}`;
            },
        },
        {
            name: 'jar_setup_decompiler',
            description: 'Check discovered local JDK (java/javap) and decompiler JARs (CFR/Vineflower/Procyon), or pass download=true to download standalone CFR (~2MB, MIT, SHA-256 verified) into ~/.solo/decompiler/ for full Java source syntax recovery.',
            inputSchema: {
                type: 'object',
                properties: {
                    download: { type: 'boolean', description: 'Download cfr-0.152.jar into ~/.solo/decompiler/ if not already installed (default false).' },
                },
                additionalProperties: false,
            },
            annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
            handler: async (args) => JSON.stringify(await setupDecompiler({ download: Boolean(args.download) }), null, 2),
        },
        {
            name: 'java_source_index',
            description: 'Zero-compilation source indexer & 15-category security prefilter for Java / Spring / Servlet / MyBatis repositories. Collapses thin Servlet doGet->doPost delegations, maps MyBatis XML ${} vs #{}, correlates risky pom.xml/build.gradle dependencies with imports, and returns deduplicated prioritized audit units.',
            inputSchema: {
                type: 'object',
                properties: {
                    path: { type: 'string', description: 'Absolute or relative path to the Java source repository root directory.' },
                    skills: { type: 'array', items: { type: 'string' }, description: 'Optional subset of the 15 category IDs to scan (defaults to all 15).' },
                    limit: { type: 'number', description: 'Max audit units to return (default 60, max 200).' },
                    refresh: { type: 'boolean', description: 'Bypass the 60-second in-memory index cache (default false).' },
                },
                required: ['path'],
                additionalProperties: false,
            },
            annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
            handler: async (args) => {
                need(args, 'path');
                const skills = Array.isArray(args.skills) ? args.skills : [];
                const limit = Math.max(1, Math.min(200, Number(args.limit) || 60));
                const idx = getCachedJavaIndex(args.path, skills, Boolean(args.refresh));
                return JSON.stringify({
                    rootDir: idx.rootDir,
                    indexedAt: idx.indexedAt,
                    stats: idx.stats,
                    collapsedDelegations: idx.collapsedDelegations.slice(0, 20),
                    hotMethods: idx.hotMethods,
                    mybatisUnsafe: idx.mybatisUnsafe.slice(0, 40),
                    dependencies: idx.dependencies.slice(0, 40),
                    units: idx.units.slice(0, limit),
                    truncatedUnits: Math.max(0, idx.units.length - limit),
                }, null, 2);
            },
        },
        {
            name: 'java_call_trace',
            description: 'Query callers, callees, and matching unsafe MyBatis XML statements for a Java method name or FQN using the cached zero-compilation source index.',
            inputSchema: {
                type: 'object',
                properties: {
                    path: { type: 'string', description: 'Path to the Java source repository root directory.' },
                    target: { type: 'string', description: 'Method name or class/FQN fragment to trace (e.g. "execCmd" or "OrderService#export").' },
                    depth: { type: 'number', description: 'Max upward caller hop depth (default 3, max 6).' },
                    limit: { type: 'number', description: 'Max callers/callees returned (default 40, max 100).' },
                },
                required: ['path', 'target'],
                additionalProperties: false,
            },
            annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
            handler: async (args) => {
                need(args, 'path', 'target');
                const idx = getCachedJavaIndex(args.path, [], false);
                const depth = Math.max(1, Math.min(6, Number(args.depth) || 3));
                const limit = Math.max(1, Math.min(100, Number(args.limit) || 40));
                return JSON.stringify(queryJavaCallTrace(idx, args.target, { depth, limit }), null, 2);
            },
        },
        {
            name: 'java_verify_anchor',
            description: 'Deterministically verify a line-range code evidence anchor inside a Java repository root (blocks path traversal, checks verbatim quote substring if provided, and computes/matches the normalized SHA-256 digest).',
            inputSchema: {
                type: 'object',
                properties: {
                    root: { type: 'string', description: 'Repository root directory.' },
                    file: { type: 'string', description: 'Relative file path under root.' },
                    start_line: { type: 'number', description: '1-based inclusive start line number.' },
                    end_line: { type: 'number', description: '1-based inclusive end line number (defaults to start_line).' },
                    quote: { type: 'string', description: 'Optional verbatim code substring that must appear inside the specified line range.' },
                    sha256: { type: 'string', description: 'Optional expected SHA-256 hex digest or prefix (>= 8 chars).' },
                },
                required: ['root', 'file', 'start_line'],
                additionalProperties: false,
            },
            annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
            handler: async (args) => {
                need(args, 'root', 'file', 'start_line');
                const startLine = Number(args.start_line);
                const endLine = args.end_line !== undefined ? Number(args.end_line) : startLine;
                return JSON.stringify(verifyEvidenceAnchor(args.root, {
                    file: args.file,
                    startLine,
                    endLine,
                    quote: args.quote || '',
                    sha256: args.sha256 || '',
                }), null, 2);
            },
        },
        {
            name: 'java_discover_jdks',
            description: 'Read-only discovery of locally installed JDK directories and JAVA_VERSION metadata (reads release files without spawning subprocesses or altering environment variables).',
            inputSchema: {
                type: 'object',
                properties: {},
                additionalProperties: false,
            },
            annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
            handler: async () => JSON.stringify({ jdks: discoverJdks() }, null, 2),
        },
    ],
});
