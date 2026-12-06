#![forbid(unsafe_code)]

use std::collections::{BTreeMap, HashMap, HashSet};
use std::env;
use std::fs::{self, File};
use std::io::{self, BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;
use std::thread;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

const VERSION: &str = "3.1.0";

// ───────────────────────── Minimal Zero-Dep JSON Escaper ─────────────────────────

fn json_str(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for ch in s.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => {
                out.push_str(&format!("\\u{:04x}", c as u32));
            }
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

fn cpu_threads() -> usize {
    thread::available_parallelism().map(|n| n.get()).unwrap_or(4).clamp(1, 32)
}

// ───────────────────────── Pure-Rust FIPS 180-4 SHA-256 ─────────────────────────

struct Sha256 {
    state: [u32; 8],
    buf: [u8; 64],
    buf_len: usize,
    total_len: u64,
}

const K256: [u32; 64] = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

impl Sha256 {
    fn new() -> Self {
        Self {
            state: [
                0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
                0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
            ],
            buf: [0u8; 64],
            buf_len: 0,
            total_len: 0,
        }
    }

    fn compress(state: &mut [u32; 8], block: &[u8; 64]) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([block[i * 4], block[i * 4 + 1], block[i * 4 + 2], block[i * 4 + 3]]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16].wrapping_add(s0).wrapping_add(w[i - 7]).wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = *state;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let t1 = h.wrapping_add(s1).wrapping_add(ch).wrapping_add(K256[i]).wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let t2 = s0.wrapping_add(maj);
            h = g;
            g = f;
            f = e;
            e = d.wrapping_add(t1);
            d = c;
            c = b;
            b = a;
            a = t1.wrapping_add(t2);
        }
        state[0] = state[0].wrapping_add(a);
        state[1] = state[1].wrapping_add(b);
        state[2] = state[2].wrapping_add(c);
        state[3] = state[3].wrapping_add(d);
        state[4] = state[4].wrapping_add(e);
        state[5] = state[5].wrapping_add(f);
        state[6] = state[6].wrapping_add(g);
        state[7] = state[7].wrapping_add(h);
    }

    fn update(&mut self, mut data: &[u8]) {
        self.total_len = self.total_len.wrapping_add(data.len() as u64);
        if self.buf_len > 0 {
            let need = 64 - self.buf_len;
            let take = data.len().min(need);
            self.buf[self.buf_len..self.buf_len + take].copy_from_slice(&data[..take]);
            self.buf_len += take;
            data = &data[take..];
            if self.buf_len == 64 {
                let blk = self.buf;
                Self::compress(&mut self.state, &blk);
                self.buf_len = 0;
            }
        }
        while data.len() >= 64 {
            let mut blk = [0u8; 64];
            blk.copy_from_slice(&data[..64]);
            Self::compress(&mut self.state, &blk);
            data = &data[64..];
        }
        if !data.is_empty() {
            self.buf[..data.len()].copy_from_slice(data);
            self.buf_len = data.len();
        }
    }

    fn finalize_hex(mut self) -> String {
        let bits = self.total_len.wrapping_mul(8);
        self.buf[self.buf_len] = 0x80;
        self.buf_len += 1;
        if self.buf_len > 56 {
            for b in &mut self.buf[self.buf_len..64] {
                *b = 0;
            }
            let blk = self.buf;
            Self::compress(&mut self.state, &blk);
            self.buf_len = 0;
        }
        for b in &mut self.buf[self.buf_len..56] {
            *b = 0;
        }
        self.buf[56..64].copy_from_slice(&bits.to_be_bytes());
        let blk = self.buf;
        Self::compress(&mut self.state, &blk);
        let mut out = String::with_capacity(64);
        for word in self.state {
            out.push_str(&format!("{:08x}", word));
        }
        out
    }
}

fn sha256_file(path: &Path) -> io::Result<(u64, String)> {
    let mut f = File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 256 * 1024];
    let mut total = 0u64;
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        total += n as u64;
        hasher.update(&buf[..n]);
    }
    Ok((total, hasher.finalize_hex()))
}

// ───────────────────────── Directory Walker & Glob Matcher ─────────────────────────

const IGNORE_DIRS: &[&str] = &[
    ".git", "node_modules", "target", "dist", "build", "__pycache__", ".venv", "venv",
    ".next", ".nuxt", ".cache", ".solo-index", ".idea", ".vs", "vendor",
];

fn walk_files(root: &Path, max_files: usize, ignore_common: bool) -> Vec<PathBuf> {
    let mut out = Vec::new();
    if root.is_file() {
        out.push(root.to_path_buf());
        return out;
    }
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        if out.len() >= max_files {
            break;
        }
        let entries = match fs::read_dir(&dir) {
            Ok(rd) => rd,
            Err(_) => continue,
        };
        let mut subdirs = Vec::new();
        for entry in entries.flatten() {
            let p = entry.path();
            let ft = match entry.file_type() {
                Ok(t) => t,
                Err(_) => continue,
            };
            if ft.is_symlink() {
                continue;
            }
            if ft.is_dir() {
                if ignore_common {
                    if let Some(name) = p.file_name().and_then(|s| s.to_str()) {
                        if IGNORE_DIRS.iter().any(|d| d.eq_ignore_ascii_case(name)) {
                            continue;
                        }
                    }
                }
                subdirs.push(p);
            } else if ft.is_file() {
                out.push(p);
                if out.len() >= max_files {
                    break;
                }
            }
        }
        subdirs.sort();
        for sd in subdirs.into_iter().rev() {
            stack.push(sd);
        }
    }
    out
}

fn rel_slash(root: &Path, p: &Path) -> String {
    let rel = p.strip_prefix(root).unwrap_or(p);
    rel.to_string_lossy().replace('\\', "/")
}

fn glob_match(pattern: &str, text: &str) -> bool {
    let pat = pattern.replace('\\', "/");
    let txt = text.replace('\\', "/");
    if !pat.contains('/') {
        let base = txt.rsplit('/').next().unwrap_or(&txt);
        return wildcard_match(pat.as_bytes(), base.as_bytes());
    }
    wildcard_match(pat.as_bytes(), txt.as_bytes())
}

fn wildcard_match(p: &[u8], s: &[u8]) -> bool {
    let (mut pi, mut si) = (0usize, 0usize);
    let (mut star_p, mut star_s) = (None, 0usize);
    while si < s.len() {
        if pi + 1 < p.len() && p[pi] == b'*' && p[pi + 1] == b'*' {
            pi += 2;
            if pi < p.len() && p[pi] == b'/' {
                pi += 1;
            }
            star_p = Some(pi);
            star_s = si;
        } else if pi < p.len() && p[pi] == b'*' {
            pi += 1;
            star_p = Some(pi);
            star_s = si;
        } else if pi < p.len() && (p[pi] == b'?' || p[pi].eq_ignore_ascii_case(&s[si])) {
            pi += 1;
            si += 1;
        } else if let Some(sp) = star_p {
            star_s += 1;
            si = star_s;
            pi = sp;
        } else {
            return false;
        }
    }
    while pi < p.len() && (p[pi] == b'*' || p[pi] == b'/') {
        if p[pi] == b'/' && (pi == 0 || p[pi - 1] != b'*') {
            break;
        }
        pi += 1;
    }
    pi == p.len()
}

// ───────────────────────── Subcommand 1: Multi-Core Parallel RepoMap ─────────────────────────

#[derive(Clone)]
struct SymbolItem {
    line: usize,
    indent: usize,
    name: String,
    signature: String,
}

struct FileOutline {
    rel: String,
    line_count: usize,
    symbols: Vec<SymbolItem>,
    tokens: HashSet<String>,
    score: f64,
}

fn is_code_ext(ext: &str) -> bool {
    matches!(
        ext,
        "js" | "mjs" | "cjs" | "jsx" | "ts" | "tsx" | "mts" | "cts"
            | "py" | "pyi" | "go" | "rs" | "cs" | "java" | "kt" | "kts" | "swift"
            | "c" | "h" | "cc" | "cpp" | "cxx" | "hpp" | "hh"
            | "sh" | "bash" | "zsh" | "ps1" | "psm1"
            | "vue" | "svelte" | "rb" | "php" | "lua" | "dart" | "sql" | "md"
    )
}

fn is_skip_file(rel: &str) -> bool {
    let lower = rel.to_ascii_lowercase();
    let base = lower.rsplit('/').next().unwrap_or(&lower);
    matches!(
        base,
        "package-lock.json" | "pnpm-lock.yaml" | "yarn.lock" | "cargo.lock" | "poetry.lock"
    ) || base.ends_with(".min.js")
        || base.ends_with(".min.css")
        || base.ends_with(".map")
}

fn is_ctrl_keyword(w: &str) -> bool {
    matches!(
        w,
        "if" | "else" | "for" | "foreach" | "while" | "switch" | "catch" | "try" | "finally"
            | "using" | "lock" | "return" | "throw" | "new" | "delete" | "typeof" | "void"
            | "case" | "do" | "with" | "synchronized" | "when" | "guard"
    )
}

fn trim_sig(s: &str, max_chars: usize) -> String {
    let mut compact = String::with_capacity(s.len().min(max_chars + 4));
    let mut prev_ws = false;
    for ch in s.trim().chars() {
        if ch.is_whitespace() {
            if !prev_ws {
                compact.push(' ');
                prev_ws = true;
            }
        } else {
            compact.push(ch);
            prev_ws = false;
        }
    }
    let clean = compact.trim_end().trim_end_matches('{').trim_end();
    let count = clean.chars().count();
    if count > max_chars {
        let mut cut: String = clean.chars().take(max_chars - 1).collect();
        cut.push('…');
        cut
    } else {
        clean.to_string()
    }
}

fn first_ident_after<'a>(s: &'a str, kw: &str) -> Option<&'a str> {
    let idx = s.find(kw)?;
    let rest = s[idx + kw.len()..].trim_start();
    let end = rest
        .find(|c: char| !(c.is_ascii_alphanumeric() || c == '_' || c == '$' || c == '-'))
        .unwrap_or(rest.len());
    if end > 0 {
        Some(&rest[..end])
    } else {
        None
    }
}

fn strip_prefix_word<'a>(s: &'a str, word: &str) -> Option<&'a str> {
    let rest = s.strip_prefix(word)?;
    let first = rest.chars().next()?;
    if first.is_whitespace() {
        Some(rest.trim_start())
    } else {
        None
    }
}

fn push_sym(out: &mut Vec<SymbolItem>, max_symbols: usize, line: usize, indent: usize, name: &str, sig: &str) {
    if out.len() >= max_symbols {
        return;
    }
    let clean = trim_sig(sig, 96);
    if !clean.is_empty() {
        out.push(SymbolItem {
            line,
            indent,
            name: name.to_string(),
            signature: clean,
        });
    }
}

fn extract_symbols(text: &str, ext: &str, max_symbols: usize) -> Vec<SymbolItem> {
    let mut out = Vec::new();
    macro_rules! push {
        ($line:expr, $indent:expr, $name:expr, $sig:expr) => {
            push_sym(&mut out, max_symbols, $line, $indent, $name, $sig)
        };
    }

    match ext {
        "js" | "mjs" | "cjs" | "jsx" | "ts" | "tsx" | "mts" | "cts" => {
            let mut in_block = false;
            for (idx, raw) in text.lines().enumerate() {
                if out.len() >= max_symbols {
                    break;
                }
                let t = raw.trim();
                if t.is_empty() {
                    continue;
                }
                if in_block {
                    if t.contains("*/") {
                        in_block = false;
                    }
                    continue;
                }
                if t.starts_with("/*") {
                    if !t.contains("*/") {
                        in_block = true;
                    }
                    continue;
                }
                if t.starts_with("//") {
                    continue;
                }
                let indent = raw.bytes().take_while(|b| *b == b' ' || *b == b'\t').count();
                let mut core = t;
                for kw in ["export", "default", "declare", "abstract", "async"] {
                    if let Some(r) = strip_prefix_word(core, kw) {
                        core = r;
                    }
                }
                if let Some(r) = strip_prefix_word(core, "class") {
                    let name = r.split(|c: char| !(c.is_ascii_alphanumeric() || c == '_' || c == '$')).next().unwrap_or("");
                    if !name.is_empty() {
                        push!(idx + 1, 0, name, t);
                        continue;
                    }
                }
                if let Some(r) = strip_prefix_word(core, "interface")
                    .or_else(|| strip_prefix_word(core, "type"))
                    .or_else(|| strip_prefix_word(core, "enum"))
                {
                    let name = r.split(|c: char| !(c.is_ascii_alphanumeric() || c == '_' || c == '$')).next().unwrap_or("");
                    if !name.is_empty() {
                        push!(idx + 1, 0, name, t);
                        continue;
                    }
                }
                if let Some(r) = core.strip_prefix("function") {
                    let r = r.trim_start_matches('*').trim_start();
                    let name = r.split(|c: char| !(c.is_ascii_alphanumeric() || c == '_' || c == '$')).next().unwrap_or("");
                    if !name.is_empty() && r[name.len()..].trim_start().starts_with(|c| c == '(' || c == '<') {
                        push!(idx + 1, if indent > 0 { 1 } else { 0 }, name, t);
                        continue;
                    }
                }
                if t.starts_with("export ") && (t.contains("=>") || t.starts_with("export const ") || t.starts_with("export let ") || t.starts_with("export var ")) {
                    if let Some(after) = strip_prefix_word(t.trim_start_matches("export ").trim_start(), "const")
                        .or_else(|| strip_prefix_word(t.trim_start_matches("export ").trim_start(), "let"))
                        .or_else(|| strip_prefix_word(t.trim_start_matches("export ").trim_start(), "var"))
                    {
                        let name = after.split(|c: char| !(c.is_ascii_alphanumeric() || c == '_' || c == '$')).next().unwrap_or("");
                        if !name.is_empty() {
                            if t.contains("=>") {
                                let head = t.split("=>").next().unwrap_or(t);
                                push!(idx + 1, 0, name, &format!("{}=> …", head));
                                continue;
                            } else if name.len() >= 3 && name.chars().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_') {
                                let head = t.split('=').next().unwrap_or(t).trim();
                                push!(idx + 1, 0, name, head);
                                continue;
                            }
                        }
                    }
                }
                if (2..=8).contains(&indent) && t.contains('(') && t.contains('{') {
                    let mut m = t;
                    loop {
                        let prev = m;
                        for kw in ["public", "private", "protected", "static", "readonly", "override", "abstract", "async", "get", "set"] {
                            if let Some(r) = strip_prefix_word(m, kw) {
                                m = r;
                            }
                        }
                        if m == prev {
                            break;
                        }
                    }
                    let m = m.trim_start_matches('*');
                    if let Some(lp) = m.find('(') {
                        if let Some(lb) = m.find('{') {
                            if lp < lb {
                                let name = m[..lp].trim();
                                if !name.is_empty()
                                    && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '$' || c == '#')
                                    && !is_ctrl_keyword(name)
                                {
                                    push!(idx + 1, 1, name, t);
                                }
                            }
                        }
                    }
                }
            }
        }
        "py" | "pyi" => {
            for (idx, raw) in text.lines().enumerate() {
                if out.len() >= max_symbols {
                    break;
                }
                let ind: usize = raw.chars().take_while(|c| *c == ' ' || *c == '\t').map(|c| if c == '\t' { 4 } else { 1 }).sum();
                if ind > 8 {
                    continue;
                }
                let t = raw.trim();
                let (is_cls, rest) = if let Some(r) = strip_prefix_word(t, "class") {
                    (true, Some(r))
                } else if let Some(r) = t.strip_prefix("async ").and_then(|x| strip_prefix_word(x.trim_start(), "def")) {
                    (false, Some(r))
                } else if let Some(r) = strip_prefix_word(t, "def") {
                    (false, Some(r))
                } else {
                    (false, None)
                };
                if let Some(r) = rest {
                    let name = r.split(|c: char| !(c.is_ascii_alphanumeric() || c == '_')).next().unwrap_or("");
                    if !name.is_empty() {
                        let lvl = if is_cls || ind == 0 { 0 } else { 1 };
                        push!(idx + 1, lvl, name, t.trim_end_matches(':'));
                    }
                }
            }
        }
        "go" => {
            for (idx, raw) in text.lines().enumerate() {
                if out.len() >= max_symbols {
                    break;
                }
                let t = raw.trim();
                if t.starts_with("type ") && (t.contains(" struct") || t.contains(" interface")) {
                    let name = first_ident_after(t, "type ").unwrap_or("");
                    push!(idx + 1, 0, name, t);
                } else if t.starts_with("func ") && t.contains('(') {
                    let rest = t.trim_start_matches("func ").trim_start();
                    let after_recv = if rest.starts_with('(') {
                        rest.find(')').map(|i| rest[i + 1..].trim_start()).unwrap_or(rest)
                    } else {
                        rest
                    };
                    let name = after_recv.split('(').next().unwrap_or("").trim();
                    push!(idx + 1, 0, name, t);
                }
            }
        }
        "rs" => {
            for (idx, raw) in text.lines().enumerate() {
                if out.len() >= max_symbols {
                    break;
                }
                let t = raw.trim();
                let ind = raw.bytes().take_while(|b| *b == b' ' || *b == b'\t').count();
                if ind > 8 || t.starts_with("//") {
                    continue;
                }
                let mut core = t;
                if core.starts_with("pub(") {
                    if let Some(i) = core.find(')') {
                        core = core[i + 1..].trim_start();
                    }
                } else if let Some(r) = strip_prefix_word(core, "pub") {
                    core = r;
                }
                for kw in ["async", "unsafe", "const"] {
                    if let Some(r) = strip_prefix_word(core, kw) {
                        core = r;
                    }
                }
                if let Some(r) = strip_prefix_word(core, "struct")
                    .or_else(|| strip_prefix_word(core, "enum"))
                    .or_else(|| strip_prefix_word(core, "trait"))
                    .or_else(|| strip_prefix_word(core, "mod"))
                {
                    let name = r.split(|c: char| !(c.is_ascii_alphanumeric() || c == '_')).next().unwrap_or("");
                    if !name.is_empty() {
                        push!(idx + 1, if ind > 0 { 1 } else { 0 }, name, t);
                    }
                } else if core.starts_with("impl") && (core.starts_with("impl ") || core.starts_with("impl<")) {
                    push!(idx + 1, 0, "", t);
                } else if let Some(r) = strip_prefix_word(core, "fn") {
                    let name = r.split(|c: char| !(c.is_ascii_alphanumeric() || c == '_')).next().unwrap_or("");
                    if !name.is_empty() {
                        push!(idx + 1, if ind > 0 { 1 } else { 0 }, name, t);
                    }
                }
            }
        }
        "cs" | "java" | "kt" | "kts" | "swift" => {
            for (idx, raw) in text.lines().enumerate() {
                if out.len() >= max_symbols {
                    break;
                }
                let t = raw.trim();
                if t.is_empty() || t.starts_with("//") || t.starts_with('*') || t.starts_with("/*") {
                    continue;
                }
                let ind = raw.bytes().take_while(|b| *b == b' ' || *b == b'\t').count();
                for kw in ["class ", "struct ", "interface ", "enum ", "record "] {
                    if let Some(name) = first_ident_after(t, kw) {
                        push!(idx + 1, if ind > 4 { 1 } else { 0 }, name, t);
                        break;
                    }
                }
                if (2..=8).contains(&ind) && t.contains('(') && !t.ends_with(';') {
                    if let Some(lp) = t.find('(') {
                        let before = t[..lp].trim();
                        if let Some(name) = before.split_whitespace().last() {
                            if !is_ctrl_keyword(name) && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
                                if before.contains("public ") || before.contains("private ") || before.contains("protected ")
                                    || before.contains("static ") || before.contains("override ") || before.contains("fun ") || before.contains("func ")
                                {
                                    push!(idx + 1, 1, name, t);
                                }
                            }
                        }
                    }
                }
            }
        }
        "c" | "h" | "cc" | "cpp" | "cxx" | "hpp" | "hh" => {
            for (idx, raw) in text.lines().enumerate() {
                if out.len() >= max_symbols {
                    break;
                }
                let t = raw.trim();
                if t.is_empty() || t.starts_with("//") || t.starts_with('*') || t.starts_with('#') {
                    continue;
                }
                let ind = raw.bytes().take_while(|b| *b == b' ' || *b == b'\t').count();
                if ind <= 4 {
                    let mut hit = false;
                    for kw in ["class ", "struct ", "enum ", "namespace "] {
                        if t.starts_with(kw) {
                            let name = first_ident_after(t, kw).unwrap_or("");
                            push!(idx + 1, 0, name, t);
                            hit = true;
                            break;
                        }
                    }
                    if hit {
                        continue;
                    }
                }
                if ind == 0 && t.contains('(') && !t.ends_with(';') {
                    if let Some(lp) = t.find('(') {
                        let before = t[..lp].trim();
                        if let Some(name) = before.split_whitespace().last() {
                            let clean_name = name.trim_start_matches('*').trim_start_matches('&');
                            if !clean_name.is_empty() && !is_ctrl_keyword(clean_name) {
                                push!(idx + 1, 0, clean_name, t);
                            }
                        }
                    }
                }
            }
        }
        "sh" | "bash" | "zsh" | "ps1" | "psm1" => {
            for (idx, raw) in text.lines().enumerate() {
                if out.len() >= max_symbols {
                    break;
                }
                let t = raw.trim();
                if let Some(name) = first_ident_after(t, "function ").or_else(|| first_ident_after(t, "Function ")) {
                    push!(idx + 1, 0, name, t);
                } else if t.contains("()") && !t.starts_with('#') {
                    let name = t.split("()").next().unwrap_or("").trim();
                    if !name.is_empty() && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-') {
                        push!(idx + 1, 0, name, t);
                    }
                }
            }
        }
        "md" => {
            let mut in_fence = false;
            for (idx, raw) in text.lines().enumerate() {
                if out.len() >= max_symbols {
                    break;
                }
                let t = raw.trim();
                if t.starts_with("```") {
                    in_fence = !in_fence;
                    continue;
                }
                if in_fence {
                    continue;
                }
                let hashes = t.bytes().take_while(|b| *b == b'#').count();
                if (1..=3).contains(&hashes) && t.as_bytes().get(hashes) == Some(&b' ') {
                    push!(idx + 1, hashes - 1, "", t);
                }
            }
        }
        _ => {}
    }
    out
}

fn extract_ident_tokens(text: &str) -> HashSet<String> {
    let mut set = HashSet::new();
    let mut cur = String::new();
    for ch in text.chars() {
        if ch.is_ascii_alphanumeric() || ch == '_' {
            cur.push(ch);
        } else {
            if cur.len() >= 4 && cur.len() <= 48 && !cur.bytes().all(|b| b.is_ascii_digit()) {
                set.insert(cur.clone());
                if set.len() >= 1500 {
                    break;
                }
            }
            cur.clear();
        }
    }
    if cur.len() >= 4 && cur.len() <= 48 && set.len() < 1500 {
        set.insert(cur);
    }
    set
}

fn is_likely_binary(buf: &[u8]) -> bool {
    let sample = &buf[..buf.len().min(8192)];
    sample.contains(&0)
}

fn cmd_repomap(args: &[String]) -> i32 {
    let t0 = Instant::now();
    let mut root = PathBuf::from(".");
    let mut glob_pat: Option<String> = None;
    let mut query: Option<String> = None;
    let mut max_files: usize = 40;
    let mut max_chars: usize = 8000;
    let mut stdin_files = false;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--root" if i + 1 < args.len() => { root = PathBuf::from(&args[i + 1]); i += 2; }
            "--glob" if i + 1 < args.len() => { glob_pat = Some(args[i + 1].clone()); i += 2; }
            "--query" if i + 1 < args.len() => { query = Some(args[i + 1].clone()); i += 2; }
            "--max-files" if i + 1 < args.len() => { max_files = args[i + 1].parse().unwrap_or(40).clamp(1, 200); i += 2; }
            "--max-chars" if i + 1 < args.len() => { max_chars = args[i + 1].parse().unwrap_or(8000).clamp(500, 32000); i += 2; }
            "--stdin-files" => { stdin_files = true; i += 1; }
            _ => { i += 1; }
        }
    }

    let raw_files: Vec<(String, PathBuf)> = if stdin_files {
        let stdin = io::stdin();
        stdin
            .lock()
            .lines()
            .flatten()
            .map(|l| l.trim().replace('\\', "/"))
            .filter(|l| !l.is_empty())
            .map(|rel| {
                let full = root.join(&rel);
                (rel, full)
            })
            .collect()
    } else {
        walk_files(&root, 20_000, true)
            .into_iter()
            .map(|p| (rel_slash(&root, &p), p))
            .collect()
    };

    let candidates: Vec<(String, PathBuf)> = raw_files
        .into_iter()
        .filter(|(rel, _)| {
            if is_skip_file(rel) {
                return false;
            }
            if let Some(ref g) = glob_pat {
                if !glob_match(g, rel) {
                    return false;
                }
            }
            let ext = Path::new(rel).extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
            is_code_ext(&ext)
        })
        .collect();

    let total_candidates = candidates.len();
    if total_candidates == 0 {
        let ms = t0.elapsed().as_millis();
        println!(
            "{{\"ok\":true,\"engine\":\"rust\",\"outlined\":0,\"total_candidates\":0,\"total_symbols\":0,\"truncated\":false,\"elapsed_ms\":{},\"content\":\"\"}}",
            ms
        );
        return 0;
    }

    // Read & outline up to 400 candidate files in parallel across CPU cores so cross-file reference ranking is accurate!
    let scan_cap = total_candidates.min(max_files.max(240));
    let work: Vec<(String, PathBuf)> = candidates.into_iter().take(scan_cap).collect();
    let per_file_symbols = if total_candidates > 25 { 16 } else { 28 };
    let cursor = AtomicUsize::new(0);
    let results: Mutex<Vec<(usize, FileOutline)>> = Mutex::new(Vec::new());
    let n_threads = cpu_threads().min(work.len().max(1));

    thread::scope(|s| {
        for _ in 0..n_threads {
            let work_ref = &work;
            let cursor_ref = &cursor;
            let res_ref = &results;
            s.spawn(move || {
                loop {
                    let idx = cursor_ref.fetch_add(1, Ordering::Relaxed);
                    if idx >= work_ref.len() {
                        break;
                    }
                    let (ref rel, ref full) = work_ref[idx];
                    let meta = match fs::metadata(full) {
                        Ok(m) if m.is_file() && m.len() <= 256 * 1024 => m,
                        _ => continue,
                    };
                    let _ = meta;
                    let bytes = match fs::read(full) {
                        Ok(b) => b,
                        Err(_) => continue,
                    };
                    if is_likely_binary(&bytes) {
                        continue;
                    }
                    let text = String::from_utf8_lossy(&bytes);
                    let line_count = if text.is_empty() { 0 } else { text.lines().count() };
                    let ext = Path::new(rel).extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
                    let symbols = extract_symbols(&text, &ext, per_file_symbols);
                    let tokens = extract_ident_tokens(&text);
                    res_ref.lock().unwrap().push((
                        idx,
                        FileOutline {
                            rel: rel.clone(),
                            line_count,
                            symbols,
                            tokens,
                            score: 0.0,
                        },
                    ));
                }
            });
        }
    });

    let mut outlines = results.into_inner().unwrap();
    outlines.sort_by_key(|(idx, _)| *idx);
    let mut items: Vec<FileOutline> = outlines.into_iter().map(|(_, o)| o).collect();

    // Cross-file reference importance + optional query focus scoring (Aider-style RepoMap ranking)
    let mut token_df: HashMap<String, usize> = HashMap::new();
    for item in &items {
        for tok in &item.tokens {
            *token_df.entry(tok.clone()).or_insert(0) += 1;
        }
    }
    let q_terms: Vec<String> = query
        .as_deref()
        .unwrap_or("")
        .to_ascii_lowercase()
        .split(|c: char| !c.is_ascii_alphanumeric() && c != '_' && !(c as u32 >= 0x4e00 && c as u32 <= 0x9fff))
        .filter(|s| s.len() >= 2)
        .map(|s| s.to_string())
        .collect();

    for (orig_pos, item) in items.iter_mut().enumerate() {
        let mut ref_score = 0.0f64;
        for sym in &item.symbols {
            if sym.name.len() >= 4 {
                let df = token_df.get(&sym.name).copied().unwrap_or(1);
                if df > 1 {
                    ref_score += (df - 1).min(15) as f64;
                }
            }
        }
        let mut q_score = 0.0f64;
        if !q_terms.is_empty() {
            let rel_low = item.rel.to_ascii_lowercase();
            for qt in &q_terms {
                if rel_low.contains(qt) {
                    q_score += 25.0;
                }
                for sym in &item.symbols {
                    if sym.signature.to_ascii_lowercase().contains(qt) {
                        q_score += 12.0;
                    }
                }
            }
        }
        // Keep slight preference for recent/original order when scores tie
        let order_bonus = 1.0 / (1.0 + orig_pos as f64 * 0.05);
        item.score = q_score + ref_score + order_bonus;
    }

    if !q_terms.is_empty() || items.len() > max_files {
        items.sort_by(|a, b| b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal));
    }

    let mut sections = Vec::new();
    let mut chars = 0usize;
    let mut outlined = 0usize;
    let mut total_symbols = 0usize;
    let mut truncated = false;

    for item in items.into_iter().take(max_files) {
        let mut block = format!("{} ({} lines)", item.rel, item.line_count);
        for sym in &item.symbols {
            block.push('\n');
            for _ in 0..=sym.indent {
                block.push_str("  ");
            }
            block.push_str(&format!("L{}: {}", sym.line, sym.signature));
        }
        let blen = block.chars().count();
        if chars + blen + 2 > max_chars && !sections.is_empty() {
            truncated = true;
            break;
        }
        chars += blen + 2;
        outlined += 1;
        total_symbols += item.symbols.len();
        sections.push(block);
    }

    let content = sections.join("\n\n");
    let ms = t0.elapsed().as_millis();
    println!(
        "{{\"ok\":true,\"engine\":\"rust\",\"threads\":{},\"outlined\":{},\"total_candidates\":{},\"total_symbols\":{},\"truncated\":{},\"elapsed_ms\":{},\"content\":{}}}",
        n_threads, outlined, total_candidates, total_symbols, truncated, ms, json_str(&content)
    );
    0
}

// ───────────────────────── Subcommand 2: Multi-Core Parallel SHA-256 Hash & Dedup ─────────────────────────

fn cmd_hash(args: &[String]) -> i32 {
    let t0 = Instant::now();
    let mut target = PathBuf::from(".");
    let mut max_files: usize = 4000;
    let mut dedup = true;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--path" if i + 1 < args.len() => { target = PathBuf::from(&args[i + 1]); i += 2; }
            "--max-files" if i + 1 < args.len() => { max_files = args[i + 1].parse().unwrap_or(4000).clamp(1, 50_000); i += 2; }
            "--no-dedup" => { dedup = false; i += 1; }
            _ => { i += 1; }
        }
    }

    if !target.exists() {
        println!("{{\"ok\":false,\"error\":{}}}", json_str(&format!("Path does not exist: {}", target.display())));
        return 1;
    }

    let is_single = target.is_file();
    let files = walk_files(&target, max_files, !is_single);
    let cursor = AtomicUsize::new(0);
    let out_rows: Mutex<Vec<(String, u64, String)>> = Mutex::new(Vec::new());
    let n_threads = cpu_threads().min(files.len().max(1));

    thread::scope(|s| {
        for _ in 0..n_threads {
            let files_ref = &files;
            let cursor_ref = &cursor;
            let rows_ref = &out_rows;
            let root_ref = &target;
            s.spawn(move || {
                loop {
                    let idx = cursor_ref.fetch_add(1, Ordering::Relaxed);
                    if idx >= files_ref.len() {
                        break;
                    }
                    let p = &files_ref[idx];
                    if let Ok((sz, hex)) = sha256_file(p) {
                        let label = if is_single {
                            p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| p.to_string_lossy().to_string())
                        } else {
                            rel_slash(root_ref, p)
                        };
                        rows_ref.lock().unwrap().push((label, sz, hex));
                    }
                }
            });
        }
    });

    let mut rows = out_rows.into_inner().unwrap();
    rows.sort_by(|a, b| a.0.cmp(&b.0));
    let total_bytes: u64 = rows.iter().map(|r| r.1).sum();

    let mut dup_map: BTreeMap<String, (u64, Vec<String>)> = BTreeMap::new();
    if dedup {
        for (p, sz, h) in &rows {
            let entry = dup_map.entry(h.clone()).or_insert_with(|| (*sz, Vec::new()));
            entry.1.push(p.clone());
        }
    }
    let dups: Vec<(String, u64, Vec<String>)> = dup_map
        .into_iter()
        .filter(|(_, (_, ps))| ps.len() > 1)
        .map(|(h, (sz, ps))| (h, sz, ps))
        .collect();

    let ms = t0.elapsed().as_millis();
    let mut json = format!(
        "{{\"ok\":true,\"engine\":\"rust\",\"threads\":{},\"count\":{},\"total_bytes\":{},\"elapsed_ms\":{},\"files\":[",
        n_threads, rows.len(), total_bytes, ms
    );
    for (idx, (p, sz, h)) in rows.iter().take(200).enumerate() {
        if idx > 0 { json.push(','); }
        json.push_str(&format!("{{\"path\":{},\"size\":{},\"sha256\":{}}}", json_str(p), sz, json_str(h)));
    }
    json.push_str("],\"duplicates\":[");
    for (idx, (h, sz, ps)) in dups.iter().take(50).enumerate() {
        if idx > 0 { json.push(','); }
        let pjson: Vec<String> = ps.iter().map(|x| json_str(x)).collect();
        json.push_str(&format!("{{\"sha256\":{},\"size\":{},\"paths\":[{}]}}", json_str(h), sz, pjson.join(",")));
    }
    json.push_str("]}");
    println!("{}", json);
    0
}

// ───────────────────────── Subcommand 3: Ultra-Fast Binary / Forensics / CTF Scanner ─────────────────────────

struct MagicSig {
    kind: &'static str,
    bytes: &'static [u8],
}

const MAGIC_SIGS: &[MagicSig] = &[
    MagicSig { kind: "PNG", bytes: b"\x89PNG\r\n\x1a\n" },
    MagicSig { kind: "JPEG", bytes: b"\xff\xd8\xff" },
    MagicSig { kind: "GIF89a", bytes: b"GIF89a" },
    MagicSig { kind: "ZIP/PK", bytes: b"PK\x03\x04" },
    MagicSig { kind: "GZIP", bytes: b"\x1f\x8b\x08" },
    MagicSig { kind: "7z", bytes: b"7z\xbc\xaf\x27\x1c" },
    MagicSig { kind: "RAR5", bytes: b"Rar!\x1a\x07\x01\x00" },
    MagicSig { kind: "RAR4", bytes: b"Rar!\x1a\x07\x00" },
    MagicSig { kind: "PDF", bytes: b"%PDF-" },
    MagicSig { kind: "ELF", bytes: b"\x7fELF" },
    MagicSig { kind: "SQLite3", bytes: b"SQLite format 3\x00" },
    MagicSig { kind: "OLE2/DOC", bytes: b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1" },
    MagicSig { kind: "XZ", bytes: b"\xfd7zXZ\x00" },
    MagicSig { kind: "ZSTD", bytes: b"\x28\xb5\x2f\xfd" },
    MagicSig { kind: "BZIP2", bytes: b"BZh" },
    MagicSig { kind: "PCAPNG", bytes: b"\x0a\x0d\x0d\x0a" },
];

fn block_entropy(data: &[u8]) -> f64 {
    if data.is_empty() {
        return 0.0;
    }
    let mut freq = [0u32; 256];
    for &b in data {
        freq[b as usize] += 1;
    }
    let len = data.len() as f64;
    let mut h = 0.0f64;
    for &c in &freq {
        if c > 0 {
            let p = (c as f64) / len;
            h -= p * p.log2();
        }
    }
    h
}

fn find_bytes(haystack: &[u8], needle: &[u8], start: usize) -> Option<usize> {
    if needle.is_empty() || start + needle.len() > haystack.len() {
        return None;
    }
    let first = needle[0];
    let mut i = start;
    let end = haystack.len() - needle.len();
    while i <= end {
        if haystack[i] == first && &haystack[i..i + needle.len()] == needle {
            return Some(i);
        }
        i += 1;
    }
    None
}

fn check_flag_hit(s: &str, prefixes: &[String]) -> Option<String> {
    let low = s.to_ascii_lowercase();
    for pref in prefixes {
        let needle = format!("{}{{", pref);
        if let Some(pos) = low.find(&needle) {
            let sub = &s[pos..];
            if let Some(end) = sub.find('}') {
                if end >= pref.len() + 3 && end <= 200 {
                    let cand = &sub[..=end];
                    if !cand.chars().any(|c| c.is_whitespace()) {
                        return Some(cand.to_string());
                    }
                }
            }
        }
    }
    None
}

fn classify_entities(s: &str) -> Vec<(&'static str, String)> {
    let mut out = Vec::new();
    if let Some(pos) = s.find("http://").or_else(|| s.find("https://")) {
        let tail = &s[pos..];
        let end = tail.find(|c: char| c.is_whitespace() || "\"'<>()".contains(c)).unwrap_or(tail.len());
        if end >= 10 {
            out.push(("url", tail[..end.min(180)].to_string()));
        }
    }
    if let Some(pos) = s.find("wxid_") {
        let tail = &s[pos..];
        let end = tail.find(|c: char| !(c.is_ascii_alphanumeric() || c == '_' || c == '-')).unwrap_or(tail.len());
        if (10..=40).contains(&end) {
            out.push(("wxid", tail[..end].to_string()));
        }
    }
    if let Some(pos) = s.find("0x") {
        let tail = &s[pos..];
        if tail.len() >= 42 && tail[2..42].bytes().all(|b| b.is_ascii_hexdigit()) {
            out.push(("wallet_eth", tail[..42].to_string()));
        }
    }
    if s.contains('@') {
        for tok in s.split(|c: char| c.is_whitespace() || "\"'<>(),".contains(c)) {
            if let Some((u, d)) = tok.split_once('@') {
                if !u.is_empty() && d.contains('.') && d.len() >= 4 && tok.len() <= 80
                    && u.bytes().all(|b| b.is_ascii_alphanumeric() || b"._%+-".contains(&b))
                    && d.bytes().all(|b| b.is_ascii_alphanumeric() || b".-".contains(&b))
                {
                    out.push(("email", tok.to_string()));
                    break;
                }
            }
        }
    }
    out
}

fn scan_one_file(
    path: &Path,
    mode: &str,
    min_len: usize,
    prefixes: &[String],
    max_hits: usize,
) -> io::Result<String> {
    let meta = fs::metadata(path)?;
    let size = meta.len();
    let f = File::open(path)?;
    let mut reader = BufReader::with_capacity(256 * 1024, f);

    let want_magic = mode == "all" || mode == "magic";
    let want_entropy = mode == "all" || mode == "entropy";
    let want_strings = mode == "all" || mode == "strings" || mode == "flags" || mode == "entities";

    let mut magic_hits: Vec<(String, u64)> = Vec::new();
    let mut trailing_notes: Vec<String> = Vec::new();
    let mut high_ent_regions: Vec<(u64, u64, f64)> = Vec::new();
    let mut flag_hits: Vec<(u64, String)> = Vec::new();
    let mut flag_seen: HashSet<String> = HashSet::new();
    let mut entity_hits: Vec<(&'static str, u64, String)> = Vec::new();
    let mut entity_seen: HashSet<String> = HashSet::new();
    let mut global_freq = [0u64; 256];

    let chunk_size = 4 * 1024 * 1024usize;
    let mut buf = vec![0u8; chunk_size];
    let mut offset: u64 = 0;
    let mut first_magic_is_png = false;
    let mut first_magic_is_jpg = false;
    let mut png_iend_end: Option<u64> = None;
    let mut last_jpg_eoi_end: Option<u64> = None;

    loop {
        let n = reader.read(&mut buf)?;
        if n == 0 {
            break;
        }
        let slice = &buf[..n];
        if offset == 0 && n >= 8 {
            first_magic_is_png = slice.starts_with(b"\x89PNG\r\n\x1a\n");
            first_magic_is_jpg = slice.starts_with(b"\xff\xd8\xff");
        }

        if want_entropy {
            for &b in slice {
                global_freq[b as usize] += 1;
            }
            const BLK: usize = 4096;
            let mut pos = 0usize;
            while pos < n {
                let end = (pos + BLK).min(n);
                if end - pos >= 512 {
                    let h = block_entropy(&slice[pos..end]);
                    if h >= 7.55 {
                        let abs_off = offset + pos as u64;
                        let blen = (end - pos) as u64;
                        if let Some(last) = high_ent_regions.last_mut() {
                            if last.0 + last.1 == abs_off {
                                last.1 += blen;
                                if h > last.2 { last.2 = h; }
                            } else if high_ent_regions.len() < 40 {
                                high_ent_regions.push((abs_off, blen, h));
                            }
                        } else {
                            high_ent_regions.push((abs_off, blen, h));
                        }
                    }
                }
                pos = end;
            }
        }

        if want_magic {
            if first_magic_is_png && png_iend_end.is_none() {
                if let Some(pos) = find_bytes(slice, b"IEND\xae\x42\x60\x82", 0) {
                    png_iend_end = Some(offset + pos as u64 + 8);
                }
            }
            if first_magic_is_jpg {
                let mut p = 0;
                while let Some(pos) = find_bytes(slice, b"\xff\xd9", p) {
                    last_jpg_eoi_end = Some(offset + pos as u64 + 2);
                    p = pos + 2;
                }
            }
            for sig in MAGIC_SIGS {
                if magic_hits.len() >= max_hits {
                    break;
                }
                let mut p = 0;
                let mut per_sig = 0;
                while let Some(pos) = find_bytes(slice, sig.bytes, p) {
                    // For short 3-byte signatures (JPEG/GZIP/BZIP2), avoid noise by capping per-signature hits
                    if sig.bytes.len() <= 3 && per_sig >= 6 {
                        break;
                    }
                    magic_hits.push((sig.kind.to_string(), offset + pos as u64));
                    per_sig += 1;
                    p = pos + sig.bytes.len();
                    if magic_hits.len() >= max_hits {
                        break;
                    }
                }
            }
        }

        if want_strings && (flag_hits.len() < max_hits || entity_hits.len() < max_hits) {
            // Fast single-pass ASCII printable string scan
            let mut start = None;
            for (idx, &b) in slice.iter().enumerate() {
                if (0x20..=0x7e).contains(&b) {
                    if start.is_none() {
                        start = Some(idx);
                    }
                } else if let Some(st) = start.take() {
                    if idx - st >= min_len {
                        let s = std::str::from_utf8(&slice[st..idx]).unwrap_or("");
                        if flag_hits.len() < max_hits {
                            if let Some(fl) = check_flag_hit(s, prefixes) {
                                if flag_seen.insert(fl.clone()) {
                                    flag_hits.push((offset + st as u64, fl));
                                }
                            }
                        }
                        if entity_hits.len() < max_hits {
                            for (kind, val) in classify_entities(s) {
                                if entity_hits.len() >= max_hits {
                                    break;
                                }
                                if entity_seen.insert(format!("{}:{}", kind, val)) {
                                    entity_hits.push((kind, offset + st as u64, val));
                                }
                            }
                        }
                    }
                }
            }
            // Fast UTF-16LE printable ASCII string scan (catches Windows memory/PE/doc strings)
            let mut u16_cur = String::new();
            let mut u16_start: usize = 0;
            let mut j = 0usize;
            while j + 1 < n {
                let lo = slice[j];
                let hi = slice[j + 1];
                if hi == 0 && (0x20..=0x7e).contains(&lo) {
                    if u16_cur.is_empty() {
                        u16_start = j;
                    }
                    u16_cur.push(lo as char);
                    j += 2;
                } else {
                    if u16_cur.len() >= min_len {
                        if flag_hits.len() < max_hits {
                            if let Some(fl) = check_flag_hit(&u16_cur, prefixes) {
                                if flag_seen.insert(fl.clone()) {
                                    flag_hits.push((offset + u16_start as u64, fl));
                                }
                            }
                        }
                        if entity_hits.len() < max_hits {
                            for (kind, val) in classify_entities(&u16_cur) {
                                if entity_hits.len() >= max_hits {
                                    break;
                                }
                                if entity_seen.insert(format!("{}:{}", kind, val)) {
                                    entity_hits.push((kind, offset + u16_start as u64, val));
                                }
                            }
                        }
                    }
                    u16_cur.clear();
                    j += 2;
                }
            }
        }

        offset += n as u64;
    }

    if let Some(iend_end) = png_iend_end {
        if size > iend_end {
            trailing_notes.push(format!(
                "PNG trailing data detected after IEND: {} bytes starting at 0x{:x}",
                size - iend_end, iend_end
            ));
        }
    }
    if let Some(eoi_end) = last_jpg_eoi_end {
        if size > eoi_end + 16 {
            trailing_notes.push(format!(
                "JPEG trailing data detected after EOI: {} bytes starting at 0x{:x}",
                size - eoi_end, eoi_end
            ));
        }
    }

    // Overall Shannon entropy
    let overall_entropy = if want_entropy && size > 0 {
        let len = size as f64;
        let mut h = 0.0f64;
        for &c in &global_freq {
            if c > 0 {
                let p = (c as f64) / len;
                h -= p * p.log2();
            }
        }
        (h * 1000.0).round() / 1000.0
    } else {
        0.0
    };

    magic_hits.sort_by_key(|(_, o)| *o);

    let mut out = format!(
        "{{\"path\":{},\"size\":{},\"overall_entropy\":{},\"trailing\":[",
        json_str(&path.to_string_lossy()), size, overall_entropy
    );
    for (idx, note) in trailing_notes.iter().enumerate() {
        if idx > 0 { out.push(','); }
        out.push_str(&json_str(note));
    }
    out.push_str("],\"magic\":[");
    for (idx, (k, o)) in magic_hits.iter().take(max_hits).enumerate() {
        if idx > 0 { out.push(','); }
        out.push_str(&format!("{{\"kind\":{},\"offset\":{},\"hex\":\"0x{:x}\"}}", json_str(k), o, o));
    }
    out.push_str("],\"high_entropy_regions\":[");
    for (idx, (o, l, h)) in high_ent_regions.iter().enumerate() {
        if idx > 0 { out.push(','); }
        out.push_str(&format!("{{\"offset\":{},\"hex\":\"0x{:x}\",\"length\":{},\"max_entropy\":{:.3}}}", o, o, l, h));
    }
    out.push_str("],\"flags\":[");
    for (idx, (o, v)) in flag_hits.iter().enumerate() {
        if idx > 0 { out.push(','); }
        out.push_str(&format!("{{\"offset\":{},\"hex\":\"0x{:x}\",\"value\":{}}}", o, o, json_str(v)));
    }
    out.push_str("],\"entities\":[");
    for (idx, (k, o, v)) in entity_hits.iter().enumerate() {
        if idx > 0 { out.push(','); }
        out.push_str(&format!("{{\"kind\":{},\"offset\":{},\"hex\":\"0x{:x}\",\"value\":{}}}", json_str(k), o, o, json_str(v)));
    }
    out.push_str("]}");
    Ok(out)
}

fn cmd_scan(args: &[String]) -> i32 {
    let t0 = Instant::now();
    let mut target = PathBuf::from(".");
    let mut mode = String::from("all");
    let mut min_len: usize = 6;
    let mut max_hits: usize = 120;
    let mut prefixes: Vec<String> = vec!["flag".into(), "ctf".into(), "dasctf".into(), "htb".into(), "picoctf".into()];

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--path" if i + 1 < args.len() => { target = PathBuf::from(&args[i + 1]); i += 2; }
            "--mode" if i + 1 < args.len() => { mode = args[i + 1].to_ascii_lowercase(); i += 2; }
            "--min-len" if i + 1 < args.len() => { min_len = args[i + 1].parse().unwrap_or(6).clamp(4, 64); i += 2; }
            "--max-hits" if i + 1 < args.len() => { max_hits = args[i + 1].parse().unwrap_or(120).clamp(1, 500); i += 2; }
            "--flag-prefix" if i + 1 < args.len() => {
                for tok in args[i + 1].split(|c| c == ',' || c == ' ') {
                    let t = tok.trim().to_ascii_lowercase();
                    if !t.is_empty() && !prefixes.contains(&t) {
                        prefixes.push(t);
                    }
                }
                i += 2;
            }
            _ => { i += 1; }
        }
    }

    if !target.exists() {
        println!("{{\"ok\":false,\"error\":{}}}", json_str(&format!("Path does not exist: {}", target.display())));
        return 1;
    }

    let is_single = target.is_file();
    let files = walk_files(&target, 200, !is_single);
    let cursor = AtomicUsize::new(0);
    let results: Mutex<Vec<String>> = Mutex::new(Vec::new());
    let n_threads = cpu_threads().min(files.len().max(1));

    thread::scope(|s| {
        for _ in 0..n_threads {
            let files_ref = &files;
            let cursor_ref = &cursor;
            let res_ref = &results;
            let mode_ref = &mode;
            let pref_ref = &prefixes;
            s.spawn(move || {
                loop {
                    let idx = cursor_ref.fetch_add(1, Ordering::Relaxed);
                    if idx >= files_ref.len() {
                        break;
                    }
                    if let Ok(item_json) = scan_one_file(&files_ref[idx], mode_ref, min_len, pref_ref, max_hits) {
                        res_ref.lock().unwrap().push(item_json);
                    }
                }
            });
        }
    });

    let items = results.into_inner().unwrap();
    let ms = t0.elapsed().as_millis();
    println!(
        "{{\"ok\":true,\"engine\":\"rust\",\"threads\":{},\"scanned_files\":{},\"elapsed_ms\":{},\"results\":[{}]}}",
        n_threads, items.len(), ms, items.join(",")
    );
    0
}

// ───────────────────────── Subcommand 4: Live Micro-Benchmark ─────────────────────────

fn cmd_bench(args: &[String]) -> i32 {
    let mut root = PathBuf::from(".");
    let mut i = 0;
    while i < args.len() {
        if args[i] == "--root" && i + 1 < args.len() {
            root = PathBuf::from(&args[i + 1]);
            i += 2;
        } else {
            i += 1;
        }
    }
    let t0 = Instant::now();
    let files = walk_files(&root, 800, true);
    let walk_ms = t0.elapsed().as_millis();

    let t1 = Instant::now();
    let cursor = AtomicUsize::new(0);
    let totals: Mutex<(usize, u64, usize)> = Mutex::new((0, 0, 0));
    let n_threads = cpu_threads().min(files.len().max(1));

    thread::scope(|s| {
        for _ in 0..n_threads {
            let files_ref = &files;
            let cursor_ref = &cursor;
            let totals_ref = &totals;
            s.spawn(move || {
                let mut local_files = 0usize;
                let mut local_bytes = 0u64;
                let mut local_syms = 0usize;
                loop {
                    let idx = cursor_ref.fetch_add(1, Ordering::Relaxed);
                    if idx >= files_ref.len() {
                        break;
                    }
                    let p = &files_ref[idx];
                    if let Ok(bytes) = fs::read(p) {
                        local_files += 1;
                        local_bytes += bytes.len() as u64;
                        let mut h = Sha256::new();
                        h.update(&bytes);
                        let _ = h.finalize_hex();
                        let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
                        if is_code_ext(&ext) && bytes.len() <= 256 * 1024 && !is_likely_binary(&bytes) {
                            let text = String::from_utf8_lossy(&bytes);
                            local_syms += extract_symbols(&text, &ext, 40).len();
                        }
                    }
                }
                let mut g = totals_ref.lock().unwrap();
                g.0 += local_files;
                g.1 += local_bytes;
                g.2 += local_syms;
            });
        }
    });

    let compute_ms = t1.elapsed().as_millis().max(1);
    let (hashed_files, total_bytes, total_symbols) = totals.into_inner().unwrap();
    let mb_per_sec = ((total_bytes as f64) / (1024.0 * 1024.0)) / ((compute_ms as f64) / 1000.0);
    println!(
        "{{\"ok\":true,\"engine\":\"rust\",\"version\":{},\"threads\":{},\"files\":{},\"total_bytes\":{},\"symbols\":{},\"walk_ms\":{},\"compute_ms\":{},\"throughput_mb_s\":{:.1}}}",
        json_str(VERSION), n_threads, hashed_files, total_bytes, total_symbols, walk_ms, compute_ms, mb_per_sec
    );
    0
}

// ───────────────────────── v2.0.0: Multi-Core IOC & Secret Scanner ─────────────────────────

fn redact_secret(raw: &str) -> String {
    let chars: Vec<char> = raw.chars().collect();
    if chars.len() <= 14 {
        return format!("{}***", chars.iter().take(4).collect::<String>());
    }
    let head: String = chars.iter().take(8).collect();
    let tail: String = chars.iter().skip(chars.len() - 4).collect();
    format!("{}...{}", head, tail)
}

fn is_valid_ipv4(tok: &str) -> Option<bool> {
    let parts: Vec<&str> = tok.split('.').collect();
    if parts.len() != 4 {
        return None;
    }
    let mut octs = [0u8; 4];
    for (i, p) in parts.iter().enumerate() {
        if p.is_empty() || p.len() > 3 || (p.len() > 1 && p.starts_with('0')) {
            return None;
        }
        if !p.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        let v: u16 = p.parse().ok()?;
        if v > 255 {
            return None;
        }
        octs[i] = v as u8;
    }
    if octs[0] == 0 || octs == [255, 255, 255, 255] {
        return None;
    }
    let is_private = octs[0] == 10
        || octs[0] == 127
        || (octs[0] == 172 && (16..=31).contains(&octs[1]))
        || (octs[0] == 192 && octs[1] == 168)
        || (octs[0] == 169 && octs[1] == 254);
    Some(is_private)
}

fn has_diverse_hex(s: &str) -> bool {
    let mut mask = 0u32;
    for b in s.bytes() {
        let idx = match b {
            b'0'..=b'9' => (b - b'0') as u32,
            b'a'..=b'f' => (b - b'a' + 10) as u32,
            b'A'..=b'F' => (b - b'A' + 10) as u32,
            _ => return false,
        };
        mask |= 1u32 << idx;
    }
    mask.count_ones() >= 5
}

fn extract_iocs_from_line(line: &str, out: &mut Vec<(&'static str, String)>) {
    // 1. PEM Private Key header
    if line.contains("-----BEGIN ") && line.contains("PRIVATE KEY-----") {
        if let Some(pos) = line.find("-----BEGIN ") {
            let end = line[pos..].find("-----").map(|_| (pos + 48).min(line.len())).unwrap_or(line.len());
            out.push(("secret", line[pos..end].trim().to_string()));
        }
    }

    // 2. Token-based fast single-pass scan (supports both standalone tokens and key=value log/env pairs)
    for raw_tok in line.split(|c: char| c.is_whitespace() || "\"'`<>()[]{}|,;".contains(c)) {
        let base_tok = raw_tok.trim_matches(|c: char| c == '.' || c == ':' || c == '=');
        if base_tok.len() < 6 {
            continue;
        }
        // Strip leading "key=" prefix when present before value (while preserving "?a=b" in URLs)
        let tok = if let Some(scheme_pos) = base_tok.find("://") {
            if let Some(eq_pos) = base_tok[..scheme_pos].rfind('=') {
                &base_tok[eq_pos + 1..]
            } else {
                base_tok
            }
        } else if let Some(eq_pos) = base_tok.find('=') {
            let rhs = base_tok[eq_pos + 1..].trim_matches(|c: char| c == '.' || c == ':' || c == '=');
            if rhs.len() >= 6 { rhs } else { base_tok }
        } else {
            base_tok
        };
        if tok.len() < 6 {
            continue;
        }

        // URLs
        if tok.starts_with("http://") || tok.starts_with("https://") || tok.starts_with("ws://") || tok.starts_with("wss://") {
            if tok.len() >= 10 {
                out.push(("url", tok.chars().take(180).collect()));
            }
            continue;
        }

        // Secrets (AWS / GitHub / OpenAI-DeepSeek / JWT)
        if tok.len() == 20 && tok.starts_with("AKIA") && tok.bytes().all(|b| b.is_ascii_uppercase() || b.is_ascii_digit()) {
            out.push(("secret", format!("AWS:{}", redact_secret(tok))));
            continue;
        }
        if (tok.starts_with("ghp_") || tok.starts_with("gho_") || tok.starts_with("github_pat_")) && tok.len() >= 24 {
            out.push(("secret", format!("GitHub:{}", redact_secret(tok))));
            continue;
        }
        if (tok.starts_with("sk-") || tok.starts_with("sk_live_")) && tok.len() >= 24 && tok.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') {
            out.push(("secret", format!("APIKey:{}", redact_secret(tok))));
            continue;
        }
        if tok.starts_with("eyJ") && tok.len() >= 40 {
            let dot_count = tok.bytes().filter(|&b| b == b'.').count();
            if dot_count == 2 && tok.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_' || b == b'.') {
                out.push(("secret", format!("JWT:{}", redact_secret(tok))));
                continue;
            }
        }

        // WeChat ID & ETH wallet
        if tok.starts_with("wxid_") && (10..=40).contains(&tok.len()) && tok.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-') {
            out.push(("wxid", tok.to_string()));
            continue;
        }
        if tok.starts_with("0x") && tok.len() == 42 && tok[2..].bytes().all(|b| b.is_ascii_hexdigit()) {
            out.push(("wallet", tok.to_string()));
            continue;
        }

        // Standalone SHA-256 (64 hex) / MD5 (32 hex)
        if (tok.len() == 64 || tok.len() == 32) && has_diverse_hex(tok) {
            let label = if tok.len() == 64 { "sha256" } else { "md5" };
            out.push(("hash", format!("{}:{}", label, tok.to_ascii_lowercase())));
            continue;
        }

        // Email
        if let Some((u, d)) = tok.split_once('@') {
            if !u.is_empty() && d.contains('.') && d.len() >= 4 && tok.len() <= 80
                && !d.starts_with('.') && !d.ends_with('.')
                && u.bytes().all(|b| b.is_ascii_alphanumeric() || b"._%+-".contains(&b))
                && d.bytes().all(|b| b.is_ascii_alphanumeric() || b".-".contains(&b))
            {
                out.push(("email", tok.to_string()));
                continue;
            }
        }

        // IPv4 (optionally strip :port)
        let ip_cand = tok.split(':').next().unwrap_or(tok);
        if ip_cand.len() >= 7 && ip_cand.len() <= 15 && ip_cand.bytes().filter(|&b| b == b'.').count() == 3 {
            if let Some(is_priv) = is_valid_ipv4(ip_cand) {
                let tag = if is_priv { "ipv4_private" } else { "ipv4_public" };
                out.push((tag, ip_cand.to_string()));
            }
        }
    }
}

fn cmd_ioc(args: &[String]) -> i32 {
    let mut target = PathBuf::from(".");
    let mut max_hits: usize = 80;
    let mut max_files: usize = 2000;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--path" if i + 1 < args.len() => { target = PathBuf::from(&args[i + 1]); i += 2; }
            "--max-hits" if i + 1 < args.len() => { max_hits = args[i + 1].parse().unwrap_or(80).clamp(10, 500); i += 2; }
            "--max-files" if i + 1 < args.len() => { max_files = args[i + 1].parse().unwrap_or(2000).clamp(1, 20000); i += 2; }
            _ => { i += 1; }
        }
    }
    if !target.exists() {
        println!("{{\"ok\":false,\"error\":{}}}", json_str(&format!("path not found: {}", target.display())));
        return 1;
    }

    let t0 = Instant::now();
    let files = walk_files(&target, max_files, true);
    let root_for_rel = if target.is_file() { target.parent().unwrap_or(&target).to_path_buf() } else { target.clone() };
    let cursor = AtomicUsize::new(0);
    // (kind, value) -> (count, sample_loc)
    let agg: Mutex<HashMap<(&'static str, String), (usize, String)>> = Mutex::new(HashMap::new());
    let scanned_files = AtomicUsize::new(0);
    let scanned_bytes = Mutex::new(0u64);
    let n_threads = cpu_threads().min(files.len().max(1));

    thread::scope(|s| {
        for _ in 0..n_threads {
            let files_ref = &files;
            let cursor_ref = &cursor;
            let agg_ref = &agg;
            let sf_ref = &scanned_files;
            let sb_ref = &scanned_bytes;
            let root_ref = &root_for_rel;
            s.spawn(move || {
                let mut local_map: HashMap<(&'static str, String), (usize, String)> = HashMap::new();
                let mut local_bytes = 0u64;
                let mut line_hits: Vec<(&'static str, String)> = Vec::new();
                loop {
                    let idx = cursor_ref.fetch_add(1, Ordering::Relaxed);
                    if idx >= files_ref.len() {
                        break;
                    }
                    let p = &files_ref[idx];
                    let meta = match fs::metadata(p) {
                        Ok(m) => m,
                        Err(_) => continue,
                    };
                    if meta.len() == 0 || meta.len() > 8 * 1024 * 1024 {
                        continue;
                    }
                    let mut f = match File::open(p) {
                        Ok(f) => f,
                        Err(_) => continue,
                    };
                    let mut probe = [0u8; 512];
                    let pn = f.read(&mut probe).unwrap_or(0);
                    if pn > 0 && probe[..pn].iter().filter(|&&b| b == 0).count() > pn / 8 {
                        continue;
                    }
                    drop(f);
                    let f2 = match File::open(p) {
                        Ok(f) => f,
                        Err(_) => continue,
                    };
                    sf_ref.fetch_add(1, Ordering::Relaxed);
                    local_bytes += meta.len();
                    let rel = rel_slash(root_ref, p);
                    let reader = BufReader::new(f2);
                    for (ln, line_res) in reader.lines().enumerate() {
                        let line = match line_res {
                            Ok(l) => l,
                            Err(_) => break,
                        };
                        if line.len() > 16_384 || line.trim().is_empty() {
                            continue;
                        }
                        line_hits.clear();
                        extract_iocs_from_line(&line, &mut line_hits);
                        for (kind, val) in line_hits.drain(..) {
                            let entry = local_map.entry((kind, val)).or_insert_with(|| (0, format!("{}:{}", rel, ln + 1)));
                            entry.0 += 1;
                        }
                    }
                }
                {
                    let mut g = agg_ref.lock().unwrap();
                    for (k, (cnt, loc)) in local_map {
                        let e = g.entry(k).or_insert((0, loc));
                        e.0 += cnt;
                    }
                }
                *sb_ref.lock().unwrap() += local_bytes;
            });
        }
    });

    let elapsed_ms = t0.elapsed().as_millis();
    let total_bytes = *scanned_bytes.lock().unwrap();
    let map = agg.into_inner().unwrap();

    let mut by_kind: BTreeMap<&'static str, Vec<(String, usize, String)>> = BTreeMap::new();
    for ((kind, val), (cnt, loc)) in map {
        by_kind.entry(kind).or_default().push((val, cnt, loc));
    }

    let mut groups_json = String::new();
    let mut first_g = true;
    let mut total_unique = 0usize;
    for (kind, mut list) in by_kind {
        list.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
        total_unique += list.len();
        if !first_g {
            groups_json.push(',');
        }
        first_g = false;
        groups_json.push_str(&format!("{}:[", json_str(kind)));
        for (idx, (val, cnt, loc)) in list.into_iter().take(max_hits).enumerate() {
            if idx > 0 {
                groups_json.push(',');
            }
            groups_json.push_str(&format!(
                "{{\"value\":{},\"count\":{},\"sample\":{}}}",
                json_str(&val), cnt, json_str(&loc)
            ));
        }
        groups_json.push(']');
    }

    println!(
        "{{\"ok\":true,\"engine\":\"rust\",\"version\":{},\"threads\":{},\"scanned_files\":{},\"scanned_bytes\":{},\"total_unique\":{},\"elapsed_ms\":{},\"groups\":{{{}}}}}",
        json_str(VERSION), n_threads, scanned_files.load(Ordering::Relaxed), total_bytes, total_unique, elapsed_ms, groups_json
    );
    0
}

// ───────────────────────── v2.0.0: Multi-Core DFIR File Timeline & Timestomping ─────────────────────────

fn epoch_to_iso_utc(secs: u64) -> String {
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    let hh = rem / 3600;
    let mm = (rem % 3600) / 60;
    let ss = rem % 60;
    // Howard Hinnant civil_from_days
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + if m <= 2 { 1 } else { 0 };
    format!("{:04}-{:02}-{:02}T{:02}:{:02}:{:02}Z", year, m, d, hh, mm, ss)
}

fn sys_time_epoch(st: io::Result<SystemTime>) -> u64 {
    st.ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

struct TimelineRow {
    rel: String,
    size: u64,
    mtime: u64,
    ctime: u64,
}

fn cmd_timeline(args: &[String]) -> i32 {
    let mut target = PathBuf::from(".");
    let mut limit: usize = 60;
    let mut max_files: usize = 10_000;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--path" if i + 1 < args.len() => { target = PathBuf::from(&args[i + 1]); i += 2; }
            "--limit" if i + 1 < args.len() => { limit = args[i + 1].parse().unwrap_or(60).clamp(5, 300); i += 2; }
            "--max-files" if i + 1 < args.len() => { max_files = args[i + 1].parse().unwrap_or(10_000).clamp(1, 100_000); i += 2; }
            _ => { i += 1; }
        }
    }
    if !target.exists() {
        println!("{{\"ok\":false,\"error\":{}}}", json_str(&format!("path not found: {}", target.display())));
        return 1;
    }

    let t0 = Instant::now();
    let now_epoch = sys_time_epoch(Ok(SystemTime::now()));
    let files = walk_files(&target, max_files, false);
    let root_for_rel = if target.is_file() { target.parent().unwrap_or(&target).to_path_buf() } else { target.clone() };
    let cursor = AtomicUsize::new(0);
    let rows_lock: Mutex<Vec<TimelineRow>> = Mutex::new(Vec::with_capacity(files.len()));
    let n_threads = cpu_threads().min(files.len().max(1));

    thread::scope(|s| {
        for _ in 0..n_threads {
            let files_ref = &files;
            let cursor_ref = &cursor;
            let rows_ref = &rows_lock;
            let root_ref = &root_for_rel;
            s.spawn(move || {
                let mut local = Vec::new();
                loop {
                    let idx = cursor_ref.fetch_add(1, Ordering::Relaxed);
                    if idx >= files_ref.len() {
                        break;
                    }
                    let p = &files_ref[idx];
                    if let Ok(m) = fs::metadata(p) {
                        local.push(TimelineRow {
                            rel: rel_slash(root_ref, p),
                            size: m.len(),
                            mtime: sys_time_epoch(m.modified()),
                            ctime: sys_time_epoch(m.created()),
                        });
                    }
                }
                rows_ref.lock().unwrap().extend(local);
            });
        }
    });

    let mut rows = rows_lock.into_inner().unwrap();
    let total_files = rows.len();
    let total_bytes: u64 = rows.iter().map(|r| r.size).sum();

    // Hour-bucket burst heatmap & timestomping anomaly detection
    let mut hour_buckets: HashMap<u64, (usize, u64)> = HashMap::new();
    let mut future_mtime: Vec<(String, u64)> = Vec::new();
    let mut mtime_before_ctime: Vec<(String, u64, u64)> = Vec::new();

    for r in &rows {
        if r.mtime > 0 {
            let h = r.mtime / 3600;
            let e = hour_buckets.entry(h).or_insert((0, 0));
            e.0 += 1;
            e.1 += r.size;
            if now_epoch > 0 && r.mtime > now_epoch + 120 {
                future_mtime.push((r.rel.clone(), r.mtime));
            }
            if r.ctime > 0 && r.mtime + 2 < r.ctime {
                mtime_before_ctime.push((r.rel.clone(), r.mtime, r.ctime));
            }
        }
    }

    let mut hot_hours: Vec<(u64, usize, u64)> = hour_buckets.into_iter().map(|(h, (c, b))| (h, c, b)).collect();
    hot_hours.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| b.0.cmp(&a.0)));
    hot_hours.truncate(12);

    rows.sort_by(|a, b| b.mtime.cmp(&a.mtime));
    let newest_json: Vec<String> = rows.iter().take(limit).map(|r| {
        format!(
            "{{\"path\":{},\"size\":{},\"mtime\":{},\"ctime\":{}}}",
            json_str(&r.rel), r.size, json_str(&epoch_to_iso_utc(r.mtime)), json_str(&epoch_to_iso_utc(r.ctime))
        )
    }).collect();

    rows.sort_by(|a, b| b.size.cmp(&a.size));
    let largest_json: Vec<String> = rows.iter().take(limit.min(20)).map(|r| {
        format!(
            "{{\"path\":{},\"size\":{},\"mtime\":{}}}",
            json_str(&r.rel), r.size, json_str(&epoch_to_iso_utc(r.mtime))
        )
    }).collect();

    let hot_json: Vec<String> = hot_hours.iter().map(|(h, c, b)| {
        let iso = epoch_to_iso_utc(h * 3600);
        format!("{{\"window\":{},\"count\":{},\"bytes\":{}}}", json_str(&iso[..13]), c, b)
    }).collect();

    let fut_json: Vec<String> = future_mtime.iter().take(30).map(|(p, m)| {
        format!("{{\"path\":{},\"mtime\":{}}}", json_str(p), json_str(&epoch_to_iso_utc(*m)))
    }).collect();

    let back_json: Vec<String> = mtime_before_ctime.iter().take(30).map(|(p, m, c)| {
        format!("{{\"path\":{},\"mtime\":{},\"ctime\":{}}}", json_str(p), json_str(&epoch_to_iso_utc(*m)), json_str(&epoch_to_iso_utc(*c)))
    }).collect();

    let elapsed_ms = t0.elapsed().as_millis();
    println!(
        "{{\"ok\":true,\"engine\":\"rust\",\"version\":{},\"threads\":{},\"total_files\":{},\"total_bytes\":{},\"elapsed_ms\":{},\"newest\":[{}],\"largest\":[{}],\"hot_hours\":[{}],\"anomalies\":{{\"future_mtime_count\":{},\"future_mtime\":[{}],\"mtime_before_ctime_count\":{},\"mtime_before_ctime\":[{}]}}}}",
        json_str(VERSION), n_threads, total_files, total_bytes, elapsed_ms,
        newest_json.join(","), largest_json.join(","), hot_json.join(","),
        future_mtime.len(), fut_json.join(","), mtime_before_ctime.len(), back_json.join(",")
    );
    0
}

// ───────────────────────── Subcommand 6: Multi-Core XOR Crib & Magic Brute-Forcer ─────────────────────────

struct XorHit {
    path: String,
    offset: u64,
    key_hex: String,
    key_len: usize,
    kind: String,
    label: String,
    preview: String,
}

fn hex_bytes(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        s.push_str(&format!("{:02x}", b));
    }
    s
}

fn scan_xor_buffer(rel: &str, buf: &[u8], cribs_lower: &[Vec<u8>], max_hits: usize) -> Vec<XorHit> {
    let mut hits: Vec<XorHit> = Vec::new();
    let mut seen: HashSet<(u64, String)> = HashSet::new();
    if buf.len() < 6 {
        return hits;
    }

    // 1. Single-byte XOR obfuscated file header check at offset 0 (and common aligned offsets up to 4KB)
    let magic_specs: &[(&str, &[u8])] = &[
        ("PNG", b"\x89PNG\r\n\x1a\n"),
        ("PDF", b"%PDF-1."),
        ("7z", b"7z\xbc\xaf\x27\x1c"),
        ("SQLite3", b"SQLite format 3\0"),
        ("ELF", b"\x7fELF"),
        ("ZIP", b"PK\x03\x04"),
    ];
    let header_offsets: &[usize] = &[0, 4, 8, 16, 32, 64, 128, 256, 512];
    for &off in header_offsets {
        if off >= buf.len() || hits.len() >= max_hits {
            break;
        }
        let rem = &buf[off..];
        for &(m_name, sig) in magic_specs {
            if rem.len() < sig.len() + 2 {
                continue;
            }
            let k = rem[0] ^ sig[0];
            if k == 0 {
                continue;
            }
            if !sig[1..].iter().enumerate().all(|(idx, &sb)| (rem[idx + 1] ^ k) == sb) {
                continue;
            }
            // Extra structural sanity checks for short 4-byte magics to suppress random collisions
            if m_name == "ELF" {
                let cls = rem[4] ^ k;
                let end = rem[5] ^ k;
                if !(matches!(cls, 1 | 2) && matches!(end, 1 | 2)) {
                    continue;
                }
            } else if m_name == "ZIP" {
                let ver_lo = rem[4] ^ k;
                let ver_hi = rem[5] ^ k;
                let comp_lo = rem[8] ^ k;
                let comp_hi = rem[9] ^ k;
                if ver_hi != 0 || ver_lo == 0 || ver_lo > 63 || comp_hi != 0 || !matches!(comp_lo, 0 | 8 | 9 | 12 | 14 | 99) {
                    continue;
                }
            }
            let key_hex = format!("{:02x}", k);
            if seen.insert((off as u64, key_hex.clone())) {
                hits.push(XorHit {
                    path: rel.to_string(),
                    offset: off as u64,
                    key_hex,
                    key_len: 1,
                    kind: "magic".to_string(),
                    label: format!("XOR-obfuscated {} header", m_name),
                    preview: format!("{} signature recovered with 1-byte XOR", m_name),
                });
            }
        }
    }

    // 2. O(N) Single-byte XOR crib scan across entire buffer
    for crib in cribs_lower {
        let clen = crib.len();
        if clen < 3 || buf.len() < clen + 4 || hits.len() >= max_hits {
            continue;
        }
        let last_lo = crib[clen - 1];
        let last_hi = last_lo.to_ascii_uppercase();
        let limit = buf.len() - clen;
        let mut i = 0usize;
        while i <= limit && hits.len() < max_hits {
            let b_end = buf[i + clen - 1];
            let cand_keys: [u8; 2] = [b_end ^ last_lo, if last_hi != last_lo { b_end ^ last_hi } else { 0 }];
            for k in cand_keys {
                if k == 0 {
                    continue;
                }
                let mut ok = true;
                for j in 0..(clen - 1) {
                    let dec = (buf[i + j] ^ k).to_ascii_lowercase();
                    if dec != crib[j] {
                        ok = false;
                        break;
                    }
                }
                if !ok {
                    continue;
                }
                let expects_brace = last_lo == b'{';
                let max_span = (buf.len() - i).min(112);
                let mut decoded = String::with_capacity(max_span);
                let mut closed = false;
                for &raw_b in &buf[i..i + max_span] {
                    let db = raw_b ^ k;
                    if expects_brace {
                        if !(0x21..=0x7e).contains(&db) {
                            break;
                        }
                        decoded.push(db as char);
                        if db == b'}' && decoded.len() >= clen + 4 {
                            closed = true;
                            break;
                        }
                    } else if (0x20..=0x7e).contains(&db) {
                        decoded.push(db as char);
                    } else {
                        break;
                    }
                }
                if (expects_brace && closed) || (!expects_brace && decoded.len() >= clen + 4) {
                    let key_hex = format!("{:02x}", k);
                    if seen.insert((i as u64, key_hex.clone())) {
                        hits.push(XorHit {
                            path: rel.to_string(),
                            offset: i as u64,
                            key_hex,
                            key_len: 1,
                            kind: "flag".to_string(),
                            label: "1-byte XOR".to_string(),
                            preview: decoded,
                        });
                    }
                }
            }
            i += 1;
        }
    }

    // 3. O(N) Multi-byte Repeating-Key XOR (2, 3, 4-byte) crib-dragging for `{`-ending cribs with len >= 5
    for crib in cribs_lower {
        if crib.len() < 5 || crib[crib.len() - 1] != b'{' || hits.len() >= max_hits {
            continue;
        }
        let crib_upper: Vec<u8> = crib.iter().map(|b| b.to_ascii_uppercase()).collect();
        for tpl in [crib.as_slice(), crib_upper.as_slice()] {
            let tlen = tpl.len();
            if buf.len() < tlen + 5 {
                continue;
            }
            for period in [2usize, 3usize, 4usize] {
                if tlen <= period || hits.len() >= max_hits {
                    continue;
                }
                let xor_inv = tpl[0] ^ tpl[period];
                let limit = buf.len() - (tlen + 4);
                for i in 0..=limit {
                    if (buf[i] ^ buf[i + period]) != xor_inv {
                        continue;
                    }
                    let mut key = [0u8; 4];
                    let mut valid = true;
                    for j in 0..period {
                        key[(i + j) % period] = buf[i + j] ^ tpl[j];
                    }
                    for j in period..tlen {
                        if (buf[i + j] ^ key[(i + j) % period]) != tpl[j] {
                            valid = false;
                            break;
                        }
                    }
                    if !valid {
                        continue;
                    }
                    // Skip all-zero or 1-byte uniform keys (already handled above)
                    let k0 = key[0];
                    if (0..period).all(| idx | key[idx] == 0) || (1..period).all(| idx | key[idx] == k0) {
                        continue;
                    }
                    let max_span = (buf.len() - i).min(112);
                    let mut decoded = String::with_capacity(max_span);
                    let mut closed = false;
                    for off in 0..max_span {
                        let db = buf[i + off] ^ key[(i + off) % period];
                        if !(0x21..=0x7e).contains(&db) {
                            break;
                        }
                        decoded.push(db as char);
                        if db == b'}' && off >= tlen + 4 {
                            closed = true;
                            break;
                        }
                    }
                    if closed {
                        let key_hex = hex_bytes(&key[..period]);
                        if seen.insert((i as u64, key_hex.clone())) {
                            hits.push(XorHit {
                                path: rel.to_string(),
                                offset: i as u64,
                                key_hex,
                                key_len: period,
                                kind: "flag".to_string(),
                                label: format!("{}-byte repeating XOR", period),
                                preview: decoded,
                            });
                            if hits.len() >= max_hits {
                                break;
                            }
                        }
                    }
                }
            }
        }
    }

    hits
}

fn cmd_xor(args: &[String]) -> i32 {
    let mut target = PathBuf::from(".");
    let mut max_hits: usize = 80;
    let mut max_files: usize = 500;
    let mut extra_cribs = String::new();
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--path" if i + 1 < args.len() => { target = PathBuf::from(&args[i + 1]); i += 2; }
            "--cribs" if i + 1 < args.len() => { extra_cribs = args[i + 1].clone(); i += 2; }
            "--max-hits" if i + 1 < args.len() => { max_hits = args[i + 1].parse().unwrap_or(80).clamp(5, 300); i += 2; }
            "--max-files" if i + 1 < args.len() => { max_files = args[i + 1].parse().unwrap_or(500).clamp(1, 5000); i += 2; }
            _ => { i += 1; }
        }
    }
    if !target.exists() {
        println!("{{\"ok\":false,\"error\":{}}}", json_str(&format!("path not found: {}", target.display())));
        return 1;
    }

    let mut crib_set: Vec<Vec<u8>> = vec![
        b"flag{".to_vec(), b"ctf{".to_vec(), b"ctf2{".to_vec(), b"dasctf{".to_vec(),
        b"bjd{".to_vec(), b"gxy{".to_vec(), b"syc{".to_vec(), b"actf{".to_vec(),
        b"sctf{".to_vec(), b"hctf{".to_vec(), b"0ctf{".to_vec(), b"n1ctf{".to_vec(),
    ];
    for raw in extra_cribs.split(',') {
        let s = raw.trim().to_ascii_lowercase();
        if s.len() >= 3 {
            let b = s.into_bytes();
            if !crib_set.contains(&b) {
                crib_set.push(b);
            }
        }
    }

    let t0 = Instant::now();
    let is_single_file = target.is_file();
    let files = walk_files(&target, max_files, true);
    let root_for_rel = if is_single_file { target.parent().unwrap_or(&target).to_path_buf() } else { target.clone() };
    let cursor = AtomicUsize::new(0);
    let scanned_count = AtomicUsize::new(0);
    let hits_lock: Mutex<Vec<XorHit>> = Mutex::new(Vec::new());
    let n_threads = cpu_threads().min(files.len().max(1));

    thread::scope(|s| {
        for _ in 0..n_threads {
            let files_ref = &files;
            let cursor_ref = &cursor;
            let scanned_ref = &scanned_count;
            let hits_ref = &hits_lock;
            let root_ref = &root_for_rel;
            let cribs_ref = &crib_set;
            s.spawn(move || {
                let mut local_hits = Vec::new();
                loop {
                    let idx = cursor_ref.fetch_add(1, Ordering::Relaxed);
                    if idx >= files_ref.len() {
                        break;
                    }
                    let p = &files_ref[idx];
                    let mut f = match File::open(p) {
                        Ok(fh) => fh,
                        Err(_) => continue,
                    };
                    let mut buf = Vec::new();
                    if f.by_ref().take(4 * 1024 * 1024).read_to_end(&mut buf).is_err() || buf.is_empty() {
                        continue;
                    }
                    scanned_ref.fetch_add(1, Ordering::Relaxed);
                    let rel = if is_single_file {
                        p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| rel_slash(root_ref, p))
                    } else {
                        rel_slash(root_ref, p)
                    };
                    let found = scan_xor_buffer(&rel, &buf, cribs_ref, max_hits);
                    if !found.is_empty() {
                        local_hits.extend(found);
                        if local_hits.len() >= max_hits {
                            break;
                        }
                    }
                }
                if !local_hits.is_empty() {
                    let mut guard = hits_ref.lock().unwrap();
                    for h in local_hits {
                        if guard.len() >= max_hits {
                            break;
                        }
                        guard.push(h);
                    }
                }
            });
        }
    });

    let hits = hits_lock.into_inner().unwrap();
    let hits_json: Vec<String> = hits.iter().map(|h| {
        format!(
            "{{\"path\":{},\"offset\":{},\"hex_offset\":{},\"key_hex\":{},\"key_len\":{},\"kind\":{},\"label\":{},\"preview\":{}}}",
            json_str(&h.path),
            h.offset,
            json_str(&format!("0x{:x}", h.offset)),
            json_str(&h.key_hex),
            h.key_len,
            json_str(&h.kind),
            json_str(&h.label),
            json_str(&h.preview)
        )
    }).collect();

    let elapsed_ms = t0.elapsed().as_millis();
    println!(
        "{{\"ok\":true,\"engine\":\"rust\",\"version\":{},\"threads\":{},\"scanned_files\":{},\"hit_count\":{},\"elapsed_ms\":{},\"hits\":[{}]}}",
        json_str(VERSION),
        n_threads,
        scanned_count.load(Ordering::Relaxed),
        hits.len(),
        elapsed_ms,
        hits_json.join(",")
    );
    0
}

// ───────────────────────── CRC32 1..7-Byte Algebraic Rewind Solver ─────────────────────────

fn build_crc32_tables() -> ([u32; 256], [u8; 256]) {
    let mut fwd = [0u32; 256];
    let mut inv_top = [0u8; 256];
    for i in 0..256usize {
        let mut c = i as u32;
        for _ in 0..8 {
            c = if (c & 1) != 0 { 0xedb88320 ^ (c >> 1) } else { c >> 1 };
        }
        fwd[i] = c;
        inv_top[(c >> 24) as usize] = i as u8;
    }
    (fwd, inv_top)
}

#[inline]
fn crc32_step_slice(fwd: &[u32; 256], bytes: &[u8], mut state: u32) -> u32 {
    for &b in bytes {
        state = fwd[((state as u8) ^ b) as usize] ^ (state >> 8);
    }
    state
}

fn parse_crc32_token(raw: &str) -> Option<u32> {
    let s = raw.trim();
    if s.is_empty() {
        return None;
    }
    if let Some(hex) = s.strip_prefix("0x").or_else(|| s.strip_prefix("0X")) {
        return u32::from_str_radix(hex.trim(), 16).ok();
    }
    if let Some(dec) = s.strip_prefix("dec:") {
        return dec.trim().parse::<u32>().ok();
    }
    let has_hex_alpha = s.bytes().any(|b| b.is_ascii_hexdigit() && !b.is_ascii_digit());
    if has_hex_alpha || s.len() == 8 {
        if let Ok(v) = u32::from_str_radix(s, 16) {
            return Some(v);
        }
    }
    s.parse::<u32>().ok().or_else(|| u32::from_str_radix(s, 16).ok())
}

fn charset_bytes(name: &str) -> Vec<u8> {
    match name {
        "digits" => (b'0'..=b'9').collect(),
        "lower" => (b'a'..=b'z').collect(),
        "upper" => (b'A'..=b'Z').collect(),
        "hex" => (b'0'..=b'9').chain(b'a'..=b'f').collect(),
        "alnum" => (b'0'..=b'9').chain(b'A'..=b'Z').chain(b'a'..=b'z').collect(),
        "ident" => (b'0'..=b'9')
            .chain(b'A'..=b'Z')
            .chain(b'a'..=b'z')
            .chain([b'_', b'-', b'{', b'}'])
            .collect(),
        _ => (0x20u8..=0x7eu8).collect(),
    }
}

#[derive(Clone)]
struct CrcTargetSpec {
    label: String,
    crc: u32,
    exact_len: Option<usize>,
    indices4: [usize; 4],
}

fn prepare_crc_spec(label: String, crc: u32, exact_len: Option<usize>, fwd: &[u32; 256], inv_top: &[u8; 256]) -> CrcTargetSpec {
    let end_state = crc ^ 0xffffffff;
    let idx3 = inv_top[(end_state >> 24) as usize] as usize;
    let s3_shr8 = end_state ^ fwd[idx3];
    let idx2 = inv_top[((s3_shr8 >> 16) & 0xff) as usize] as usize;
    let s2_shr16 = s3_shr8 ^ (fwd[idx2] >> 8);
    let idx1 = inv_top[((s2_shr16 >> 8) & 0xff) as usize] as usize;
    let s1_shr24 = s2_shr16 ^ (fwd[idx1] >> 16);
    let idx0 = inv_top[(s1_shr24 & 0xff) as usize] as usize;
    CrcTargetSpec {
        label,
        crc,
        exact_len,
        indices4: [idx0, idx1, idx2, idx3],
    }
}

#[inline]
fn solve_tail4(start_state: u32, indices4: &[usize; 4], fwd: &[u32; 256], allowed: &[bool; 256]) -> Option<[u8; 4]> {
    let b0 = (start_state as u8) ^ (indices4[0] as u8);
    if !allowed[b0 as usize] {
        return None;
    }
    let s1 = fwd[indices4[0]] ^ (start_state >> 8);
    let b1 = (s1 as u8) ^ (indices4[1] as u8);
    if !allowed[b1 as usize] {
        return None;
    }
    let s2 = fwd[indices4[1]] ^ (s1 >> 8);
    let b2 = (s2 as u8) ^ (indices4[2] as u8);
    if !allowed[b2 as usize] {
        return None;
    }
    let s3 = fwd[indices4[2]] ^ (s2 >> 8);
    let b3 = (s3 as u8) ^ (indices4[3] as u8);
    if !allowed[b3 as usize] {
        return None;
    }
    Some([b0, b1, b2, b3])
}

fn extract_zip_small_crc_specs(zip_path: &Path, max_len: usize, fwd: &[u32; 256], inv_top: &[u8; 256]) -> Vec<CrcTargetSpec> {
    let mut specs = Vec::new();
    let buf = match fs::read(zip_path) {
        Ok(b) => b,
        Err(_) => return specs,
    };
    if buf.len() < 22 {
        return specs;
    }
    // Locate EOCD (0x06054b50) from tail
    let min_off = buf.len().saturating_sub(65557);
    let mut eocd = None;
    for pos in (min_off..=buf.len() - 22).rev() {
        if buf[pos..pos + 4] == [0x50, 0x4b, 0x05, 0x06] {
            eocd = Some(pos);
            break;
        }
    }
    if let Some(ep) = eocd {
        let cd_size = u32::from_le_bytes([buf[ep + 12], buf[ep + 13], buf[ep + 14], buf[ep + 15]]) as usize;
        let cd_off = u32::from_le_bytes([buf[ep + 16], buf[ep + 17], buf[ep + 18], buf[ep + 19]]) as usize;
        let mut p = cd_off;
        let end = cd_off.saturating_add(cd_size).min(buf.len());
        while p + 46 <= end && buf[p..p + 4] == [0x50, 0x4b, 0x01, 0x02] {
            let crc = u32::from_le_bytes([buf[p + 16], buf[p + 17], buf[p + 18], buf[p + 19]]);
            let uncomp = u32::from_le_bytes([buf[p + 24], buf[p + 25], buf[p + 26], buf[p + 27]]) as usize;
            let nlen = u16::from_le_bytes([buf[p + 28], buf[p + 29]]) as usize;
            let elen = u16::from_le_bytes([buf[p + 30], buf[p + 31]]) as usize;
            let clen = u16::from_le_bytes([buf[p + 32], buf[p + 33]]) as usize;
            if p + 46 + nlen <= end {
                let name = String::from_utf8_lossy(&buf[p + 46..p + 46 + nlen]).into_owned();
                if !name.ends_with('/') && (1..=max_len).contains(&uncomp) {
                    specs.push(prepare_crc_spec(name, crc, Some(uncomp), fwd, inv_top));
                }
            }
            p = p.saturating_add(46 + nlen + elen + clen);
        }
    }
    specs
}

fn cmd_crc32(args: &[String]) -> i32 {
    let mut targets_raw = String::new();
    let mut zip_path: Option<PathBuf> = None;
    let mut min_len: usize = 1;
    let mut max_len: usize = 6;
    let mut charset_name = String::from("printable");
    let mut max_per_target: usize = 8;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--targets" if i + 1 < args.len() => { targets_raw = args[i + 1].clone(); i += 2; }
            "--path" | "--zip" if i + 1 < args.len() => { zip_path = Some(PathBuf::from(&args[i + 1])); i += 2; }
            "--min-len" if i + 1 < args.len() => { min_len = args[i + 1].parse().unwrap_or(1).clamp(1, 7); i += 2; }
            "--max-len" if i + 1 < args.len() => { max_len = args[i + 1].parse().unwrap_or(6).clamp(1, 7); i += 2; }
            "--charset" if i + 1 < args.len() => { charset_name = args[i + 1].to_ascii_lowercase(); i += 2; }
            "--max-hits" if i + 1 < args.len() => { max_per_target = args[i + 1].parse().unwrap_or(8).clamp(1, 50); i += 2; }
            _ => { i += 1; }
        }
    }
    if max_len < min_len {
        max_len = min_len;
    }

    let t0 = Instant::now();
    let (fwd, inv_top) = build_crc32_tables();
    let mut specs: Vec<CrcTargetSpec> = Vec::new();

    if let Some(ref zp) = zip_path {
        if zp.is_file() {
            specs.extend(extract_zip_small_crc_specs(zp, 7, &fwd, &inv_top));
        }
    }
    for tok in targets_raw.split(|c: char| c == ',' || c == ';' || c.is_whitespace()) {
        if let Some(crc) = parse_crc32_token(tok) {
            specs.push(prepare_crc_spec(format!("0x{:08x}", crc), crc, None, &fwd, &inv_top));
        }
    }
    if specs.is_empty() {
        println!("{{\"ok\":false,\"error\":\"No valid CRC32 targets or small-entry ZIP archive found\"}}");
        return 1;
    }

    let alphabet = charset_bytes(&charset_name);
    let mut allowed = [false; 256];
    for &b in &alphabet {
        allowed[b as usize] = true;
    }

    let results_per_spec: Vec<Mutex<Vec<Vec<u8>>>> = (0..specs.len()).map(|_| Mutex::new(Vec::new())).collect();

    // Lengths 1..=3: fast direct sweep
    for len in min_len..=max_len.min(3) {
        let want_specs: Vec<usize> = specs
            .iter()
            .enumerate()
            .filter(|(_, sp)| sp.exact_len.map(|el| el == len).unwrap_or(true))
            .map(|(idx, _)| idx)
            .collect();
        if want_specs.is_empty() {
            continue;
        }
        let mut target_map: HashMap<u32, Vec<usize>> = HashMap::new();
        for idx in want_specs {
            target_map.entry(specs[idx].crc).or_default().push(idx);
        }
        match len {
            1 => {
                for &b0 in &alphabet {
                    let crc = crc32_step_slice(&fwd, &[b0], 0xffffffff) ^ 0xffffffff;
                    if let Some(idxs) = target_map.get(&crc) {
                        for &si in idxs {
                            let mut g = results_per_spec[si].lock().unwrap();
                            if g.len() < max_per_target {
                                g.push(vec![b0]);
                            }
                        }
                    }
                }
            }
            2 => {
                for &b0 in &alphabet {
                    let s1 = fwd[(0xffu8 ^ b0) as usize] ^ 0x00ffffff;
                    for &b1 in &alphabet {
                        let crc = (fwd[((s1 as u8) ^ b1) as usize] ^ (s1 >> 8)) ^ 0xffffffff;
                        if let Some(idxs) = target_map.get(&crc) {
                            for &si in idxs {
                                let mut g = results_per_spec[si].lock().unwrap();
                                if g.len() < max_per_target {
                                    g.push(vec![b0, b1]);
                                }
                            }
                        }
                    }
                }
            }
            3 => {
                let n_threads = cpu_threads().min(alphabet.len().max(1));
                let cursor = AtomicUsize::new(0);
                thread::scope(|s| {
                    for _ in 0..n_threads {
                        let alpha_ref = &alphabet;
                        let fwd_ref = &fwd;
                        let map_ref = &target_map;
                        let res_ref = &results_per_spec;
                        let cur_ref = &cursor;
                        s.spawn(move || {
                            loop {
                                let i0 = cur_ref.fetch_add(1, Ordering::Relaxed);
                                if i0 >= alpha_ref.len() {
                                    break;
                                }
                                let b0 = alpha_ref[i0];
                                let s1 = fwd_ref[(0xffu8 ^ b0) as usize] ^ 0x00ffffff;
                                for &b1 in alpha_ref {
                                    let s2 = fwd_ref[((s1 as u8) ^ b1) as usize] ^ (s1 >> 8);
                                    for &b2 in alpha_ref {
                                        let crc = (fwd_ref[((s2 as u8) ^ b2) as usize] ^ (s2 >> 8)) ^ 0xffffffff;
                                        if let Some(idxs) = map_ref.get(&crc) {
                                            for &si in idxs {
                                                let mut g = res_ref[si].lock().unwrap();
                                                if g.len() < max_per_target {
                                                    g.push(vec![b0, b1, b2]);
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        });
                    }
                });
            }
            _ => {}
        }
    }

    // Lengths 4..=7: O(1) 4-byte algebraic rewind over 0..=3 prefix bytes!
    let hi_max = specs
        .iter()
        .filter_map(|sp| sp.exact_len)
        .max()
        .unwrap_or(0)
        .max(max_len)
        .min(7);
    for len in min_len.max(4)..=hi_max {
        let want_specs: Vec<usize> = specs
            .iter()
            .enumerate()
            .filter(|(_, sp)| match sp.exact_len {
                Some(el) => el == len,
                None => len <= max_len,
            })
            .map(|(idx, _)| idx)
            .collect();
        if want_specs.is_empty() {
            continue;
        }
        let prefix_len = len - 4;
        if prefix_len == 0 {
            for &si in &want_specs {
                if let Some(tail) = solve_tail4(0xffffffff, &specs[si].indices4, &fwd, &allowed) {
                    let mut g = results_per_spec[si].lock().unwrap();
                    if g.len() < max_per_target {
                        g.push(tail.to_vec());
                    }
                }
            }
        } else {
            let n_threads = cpu_threads().min(alphabet.len().max(1));
            let cursor = AtomicUsize::new(0);
            thread::scope(|s| {
                for _ in 0..n_threads {
                    let alpha_ref = &alphabet;
                    let fwd_ref = &fwd;
                    let allowed_ref = &allowed;
                    let specs_ref = &specs;
                    let want_ref = &want_specs;
                    let res_ref = &results_per_spec;
                    let cur_ref = &cursor;
                    s.spawn(move || {
                        loop {
                            let i0 = cur_ref.fetch_add(1, Ordering::Relaxed);
                            if i0 >= alpha_ref.len() {
                                break;
                            }
                            let b0 = alpha_ref[i0];
                            let s1 = fwd_ref[(0xffu8 ^ b0) as usize] ^ 0x00ffffff;
                            if prefix_len == 1 {
                                for &si in want_ref {
                                    if let Some(tail) = solve_tail4(s1, &specs_ref[si].indices4, fwd_ref, allowed_ref) {
                                        let mut g = res_ref[si].lock().unwrap();
                                        if g.len() < max_per_target {
                                            g.push(vec![b0, tail[0], tail[1], tail[2], tail[3]]);
                                        }
                                    }
                                }
                            } else if prefix_len == 2 {
                                for &b1 in alpha_ref {
                                    let s2 = fwd_ref[((s1 as u8) ^ b1) as usize] ^ (s1 >> 8);
                                    for &si in want_ref {
                                        if let Some(tail) = solve_tail4(s2, &specs_ref[si].indices4, fwd_ref, allowed_ref) {
                                            let mut g = res_ref[si].lock().unwrap();
                                            if g.len() < max_per_target {
                                                g.push(vec![b0, b1, tail[0], tail[1], tail[2], tail[3]]);
                                            }
                                        }
                                    }
                                }
                            } else if prefix_len == 3 {
                                for &b1 in alpha_ref {
                                    let s2 = fwd_ref[((s1 as u8) ^ b1) as usize] ^ (s1 >> 8);
                                    for &b2 in alpha_ref {
                                        let s3 = fwd_ref[((s2 as u8) ^ b2) as usize] ^ (s2 >> 8);
                                        for &si in want_ref {
                                            if let Some(tail) = solve_tail4(s3, &specs_ref[si].indices4, fwd_ref, allowed_ref) {
                                                let mut g = res_ref[si].lock().unwrap();
                                                if g.len() < max_per_target {
                                                    g.push(vec![b0, b1, b2, tail[0], tail[1], tail[2], tail[3]]);
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    });
                }
            });
        }
    }

    let mut target_jsons = Vec::with_capacity(specs.len());
    let mut joined_single = String::new();
    let mut all_unique_solved = !specs.is_empty();
    let mut solved_targets = 0usize;

    for (idx, sp) in specs.iter().enumerate() {
        let matches = results_per_spec[idx].lock().unwrap();
        if !matches.is_empty() {
            solved_targets += 1;
        }
        if matches.len() == 1 {
            joined_single.push_str(&String::from_utf8_lossy(&matches[0]));
        } else {
            all_unique_solved = false;
        }
        // Also compute raw unconstrained 4-byte preimage for reference when charset had 0 matches
        let raw4 = {
            let b0 = 0xffu8 ^ (sp.indices4[0] as u8);
            let s1 = fwd[sp.indices4[0]] ^ 0x00ffffff;
            let b1 = (s1 as u8) ^ (sp.indices4[1] as u8);
            let s2 = fwd[sp.indices4[1]] ^ (s1 >> 8);
            let b2 = (s2 as u8) ^ (sp.indices4[2] as u8);
            let s3 = fwd[sp.indices4[2]] ^ (s2 >> 8);
            let b3 = (s3 as u8) ^ (sp.indices4[3] as u8);
            hex_bytes(&[b0, b1, b2, b3])
        };
        let cands_json: Vec<String> = matches
            .iter()
            .map(|m| {
                format!(
                    "{{\"text\":{},\"hex\":{},\"len\":{}}}",
                    json_str(&String::from_utf8_lossy(m)),
                    json_str(&hex_bytes(m)),
                    m.len()
                )
            })
            .collect();
        target_jsons.push(format!(
            "{{\"label\":{},\"crc\":{},\"exact_len\":{},\"raw_4byte_hex\":{},\"matches\":[{}]}}",
            json_str(&sp.label),
            json_str(&format!("0x{:08x}", sp.crc)),
            match sp.exact_len {
                Some(n) => n.to_string(),
                None => "null".to_string(),
            },
            json_str(&raw4),
            cands_json.join(",")
        ));
    }

    let elapsed_ms = t0.elapsed().as_millis();
    println!(
        "{{\"ok\":true,\"engine\":\"rust\",\"version\":{},\"threads\":{},\"charset\":{},\"target_count\":{},\"solved_count\":{},\"elapsed_ms\":{},\"concatenated\":{},\"targets\":[{}]}}",
        json_str(VERSION),
        cpu_threads(),
        json_str(&charset_name),
        specs.len(),
        solved_targets,
        elapsed_ms,
        if all_unique_solved && specs.len() > 1 { json_str(&joined_single) } else { "null".to_string() },
        target_jsons.join(",")
    );
    0
}

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    let code = match args.first().map(|s| s.as_str()) {
        Some("version") | Some("--version") | Some("-V") => {
            println!(
                "{{\"ok\":true,\"name\":\"solo-accel\",\"version\":{},\"arch\":{},\"os\":{},\"threads\":{},\"capabilities\":[\"repomap\",\"scan\",\"magic\",\"entropy\",\"hash\",\"ioc\",\"timeline\",\"xor\",\"crc32\",\"bench\"]}}",
                json_str(VERSION),
                json_str(env::consts::ARCH),
                json_str(env::consts::OS),
                cpu_threads()
            );
            0
        }
        Some("repomap") => cmd_repomap(&args[1..]),
        Some("hash") => cmd_hash(&args[1..]),
        Some("scan") => cmd_scan(&args[1..]),
        Some("ioc") => cmd_ioc(&args[1..]),
        Some("timeline") => cmd_timeline(&args[1..]),
        Some("xor") => cmd_xor(&args[1..]),
        Some("crc32") => cmd_crc32(&args[1..]),
        Some("bench") => cmd_bench(&args[1..]),
        _ => {
            eprintln!("solo-accel {} — Solo Desktop Rust Native Sidecar\nUsage: solo-accel <version|repomap|scan|hash|ioc|timeline|xor|crc32|bench> [options]", VERSION);
            2
        }
    };
    std::process::exit(code);
}
