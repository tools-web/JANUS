// Built-in MCP: JAR / WAR / EAR / CLASS Java decompiler & code reader (zero GUI, no jadx-gui needed).
// Uses pure-Node ZIP & JVM .class parsing plus automatic CFR / Vineflower / Procyon / javap cascade.
import { serve, need } from './_lib.mjs';
import {
    auditJarSinks,
    decompileClass,
    inspectJar,
    readJarResource,
    searchJar,
    setupDecompiler,
} from './java-decompiler-lib.mjs';

serve({
    name: 'janus-java-decompiler',
    version: '1.0.0',
    instructions: 'Direct headless JAR/WAR/EAR/CLASS Java decompiler & code auditor. Always prefer these tools over launching jadx/jadx-gui when reading JAR/WAR/CLASS code: call jar_inspect -> jar_audit_sinks / jar_search -> jar_decompile & jar_read_resource.',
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
            description: 'Read-only decompilation of a class inside a .jar/.war or a standalone .class file directly to readable Java source / annotated JVM bytecode. Automatically uses CFR / Vineflower / Procyon / javap when available and falls back to the built-in pure-JS JVM decompiler (never opens jadx-gui).',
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
    ],
});
