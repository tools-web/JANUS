---
name: java-whitebox-audit
label: Java 白盒证据审计
description: Evidence-gated Java, Spring, Servlet, and MyBatis whitebox code audit workflow using zero-compilation indexing, SHA-256 line anchors, gap gates, and debiased challenge review.
---

# Java Whitebox Evidence Audit

Use this workflow when auditing Java, Spring Boot, Servlet, or MyBatis source repositories (not compiled JAR/WAR archives—for archives call `jar_inspect` / `jar_audit_sinks` / `jar_decompile` directly).

## Standard Pipeline

1. **Zero-Compilation Index**: Call `java_source_index` on the repository root (`path`, optional `skills` subset from the 15 built-in categories). Prefer its deduplicated `units`, collapsed Servlet `doGet -> doPost` delegations, unsafe MyBatis XML `${}` bindings, config exposures, and import-reachable risky dependencies over raw whole-repo grep.
2. **Trace Call Chains**: For each high-priority sink or entry unit, call `java_call_trace` to recover upstream callers, downstream callees, and matching MyBatis XML statements before opening full files.
3. **Read Verbatim Context**: Use file reading tools on the exact lines from entry annotation / parameter parsing through filters/interceptors, service logic, sanitizer helpers, and sink execution.
4. **Verify Code Anchors**: Before asserting any vulnerability hypothesis, validate every cited `(file, start_line, end_line, quote)` via `java_verify_anchor` to obtain a real SHA-256 digest and guarantee zero hallucinated line numbers or paraphrased quotes.
5. **Respect Verification Gaps**:
   - Explicitly inspect surrounding mitigations (e.g., global `SecurityFilterChain`, MyBatis-Plus `TenantLineInnerInterceptor`, XML `disallow-doctype-decl`, allowlists, prepared `#{}` parameters).
   - If a dependency, config, filter, or runtime guard cannot be confirmed directly from source, record it as an open gap (`partial`) instead of claiming a confirmed vulnerability.
6. **Debiased Review & Root-Cause Merge**:
   - For critical/high hypotheses, perform an independent second-pass challenge using only the anchor files/lines and digests (stripping prior prose bias and confidence scores) to attempt falsification.
   - Deduplicate multiple entry paths reaching the same `(category, sinkFile, sinkLine)` root cause, and keep output grounded in exact verified file-line citations.
