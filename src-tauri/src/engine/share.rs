//! Sharing strategies: a share code a friend can import, and an export
//! for a router running zapret2 (OpenWrt, nfqws2).
//!
//! # Share code
//!
//! `Z2GUI1:` + base64url(JSON {v, name, engine, description, args}).
//! The arguments are the strategy's effective engine arguments with
//! machine paths replaced by placeholders: `%LISTS%<file>` for list files,
//! `%BIN%<file>` for files in the engine bin directory. The importer
//! expands them to its own directories. The user's own lists are not
//! shared, only references to the standard list file names.
//!
//! # Import is untrusted input
//!
//! The engine runs elevated, and its arguments can do far more than
//! desync packets: `--lua-init` runs Lua code, `luaexec:code=` and
//! `cond_lua:cond_code=` run Lua from an argument, `pcap:file=` writes a
//! file, `--blob=x:@<path>` reads ANY file and sends it out as a fake
//! payload, `--debug=@<path>` writes a file. A share code is therefore
//! validated argument by argument against an allowlist
//! (`validate_shared_args`) before anything is saved, and an export is
//! validated the same way, so what can be shared is exactly what can be
//! imported.
//!
//! # Router export
//!
//! `router_export` turns the same portable arguments into an
//! `NFQWS2_OPT` block for /opt/zapret2/config: Windows-only switches
//! dropped (`--wf-*`), their ports moved to NFQWS2_PORTS_TCP/UDP, the
//! stock Lua libraries dropped (the zapret2 init script loads them
//! itself), and every file the strategy needs pointed at
//! /etc/zapret2-gui (outside /opt/zapret2, which the zapret2 installer
//! wipes on update).

use std::path::{Path, MAIN_SEPARATOR};

pub const SHARE_PREFIX: &str = "Z2GUI1:";
/// Upper bounds for an imported code: a real strategy is ~5 KB.
pub const SHARE_MAX_CODE_LEN: usize = 64 * 1024;
pub const SHARE_MAX_ARGS: usize = 400;
pub const SHARE_MAX_ARG_LEN: usize = 4096;
pub const SHARE_MAX_NAME_LEN: usize = 120;
/// Router-side directory for the strategy's files.
pub const ROUTER_DIR: &str = "/etc/zapret2-gui";

/// Lua desync functions a shared strategy may call: the techniques of
/// the stock libraries and Flowseal's scripts. Not here, on purpose:
/// `luaexec` (runs `code=`), `pcap` (writes `file=`).
pub const ALLOWED_LUA_FUNCS: &[&str] = &[
    "argdebug",
    "circular",
    "condition",
    "detect_payload_str",
    "dht_dn",
    "drop",
    "fake",
    "fake_plain",
    "fakeddisorder",
    "fakedsplit",
    "hostfakesplit",
    "http_domcase",
    "http_hostcase",
    "http_methodeol",
    "http_unixeol",
    "ippxor",
    "multidisorder",
    "multidisorder_legacy",
    "multisplit",
    "oob",
    "orchestrate",
    "pass",
    "per_instance_condition",
    "pktdebug",
    "pktmod",
    "posdebug",
    "quic_upgrade",
    "repeater",
    "rst",
    "send",
    "stopif",
    "synack",
    "synack_split",
    "syndata",
    "synhide",
    "tcpseg",
    "tls_client_hello_clone",
    "udp2icmp",
    "udplen",
    "wgobfs",
    "wsize",
    "wssize",
    "wssize_compensate",
    "wssize_first_retry",
];
/// Desync parameter keys that carry code or a file path.
const DENIED_LUA_KEYS: &[&str] = &["code", "cond_code", "file"];
/// Function names that must never appear as a parameter value (cond=,
/// fool=, ... resolve names to globals and call them).
const DENIED_LUA_VALUES: &[&str] = &[
    "luaexec",
    "cond_lua",
    "pcap",
    "load",
    "loadstring",
    "loadfile",
    "dofile",
    "require",
    "writefile",
    "gzip_file",
    "setfenv",
    "rawset",
    "os",
    "io",
    "debug",
];
/// Lua files a shared strategy may load (shipped in bin/).
pub const ALLOWED_LUA_FILES: &[&str] = &[
    "zapret-lib.lua",
    "zapret-antidpi.lua",
    "zapret-auto.lua",
    "zapret-obfs.lua",
    "zapret-ipfrag.lua",
    "zapret-syndata.lua",
    "zapret-extsplit.lua",
    "zapret-firstbyte.lua",
    "wssize-compensate.lua",
    "wssize-retry.lua",
    "quic-upgrade.lua",
];
/// Stock libraries the zapret2 init script loads itself (LUAOPT).
const ROUTER_STOCK_LUA: &[&str] = &["zapret-lib.lua", "zapret-antidpi.lua", "zapret-auto.lua"];

/// Options a shared strategy may use (exact names; `--dpi-desync*`,
/// `--dup*`, `--orig*` and `--wf-*` by prefix, see `option_allowed`).
const ALLOWED_OPTIONS: &[&str] = &[
    "--filter-tcp",
    "--filter-udp",
    "--filter-l3",
    "--filter-l7",
    "--filter-icmp",
    "--filter-ipp",
    "--hostlist",
    "--hostlist-exclude",
    "--hostlist-domains",
    "--hostlist-exclude-domains",
    "--ipset",
    "--ipset-exclude",
    "--ipset-ip",
    "--ipset-exclude-ip",
    "--payload",
    "--lua-desync",
    "--in-range",
    "--out-range",
    "--name",
    "--new",
    "--skip",
    "--template",
    "--import",
    "--blob",
    "--lua-init",
    "--ipcache-hostname",
    "--ipcache-lifetime",
    "--ctrack-timeouts",
    "--ctrack-disable",
    "--ip-id",
    "--debug",
];
/// Options whose value is a list file.
const LIST_OPTIONS: &[&str] = &[
    "--hostlist",
    "--hostlist-exclude",
    "--ipset",
    "--ipset-exclude",
];

/* ------------------------------------------------------------------ */
/* base64url (RFC 4648 §5, no padding)                                 */
/* ------------------------------------------------------------------ */

const B64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

pub fn b64url_encode(data: &[u8]) -> String {
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for chunk in data.chunks(3) {
        let n = match chunk.len() {
            3 => (u32::from(chunk[0]) << 16) | (u32::from(chunk[1]) << 8) | u32::from(chunk[2]),
            2 => (u32::from(chunk[0]) << 16) | (u32::from(chunk[1]) << 8),
            _ => u32::from(chunk[0]) << 16,
        };
        let chars = chunk.len() + 1;
        for i in 0..chars {
            out.push(B64[((n >> (18 - 6 * i)) & 63) as usize] as char);
        }
    }
    out
}

pub fn b64url_decode(text: &str) -> Option<Vec<u8>> {
    let mut vals = Vec::with_capacity(text.len());
    for c in text.bytes() {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            // Accept the standard alphabet too (a code pasted through a
            // tool that "fixed" it), and ignore padding.
            b'-' | b'+' => 62,
            b'_' | b'/' => 63,
            b'=' => continue,
            _ => return None,
        };
        vals.push(v);
    }
    if vals.len() % 4 == 1 {
        return None;
    }
    let mut out = Vec::with_capacity(vals.len() * 3 / 4);
    for chunk in vals.chunks(4) {
        let mut n: u32 = 0;
        for (i, v) in chunk.iter().enumerate() {
            n |= u32::from(*v) << (18 - 6 * i);
        }
        out.push((n >> 16) as u8);
        if chunk.len() > 2 {
            out.push((n >> 8) as u8);
        }
        if chunk.len() > 3 {
            out.push(n as u8);
        }
    }
    Some(out)
}

/* ------------------------------------------------------------------ */
/* Portable arguments                                                  */
/* ------------------------------------------------------------------ */

/// Case-insensitive (ASCII) replace of every occurrence of `needle`.
fn replace_ci(haystack: &str, needle: &str, with: &str) -> String {
    if needle.is_empty() {
        return haystack.to_string();
    }
    let lower = haystack.to_ascii_lowercase();
    let n = needle.to_ascii_lowercase();
    let mut out = String::with_capacity(haystack.len());
    let mut i = 0;
    while let Some(pos) = lower[i..].find(&n) {
        out.push_str(&haystack[i..i + pos]);
        out.push_str(with);
        i += pos + n.len();
    }
    out.push_str(&haystack[i..]);
    out
}

/// Spellings of a directory as it may appear in an argument, each with
/// a trailing separator: as given, with `\` and with `/`, and without
/// Windows' verbatim `\\?\` prefix.
fn dir_spellings(dir: &Path) -> Vec<String> {
    let raw = dir.to_string_lossy().to_string();
    let raw = raw.trim_end_matches(['\\', '/']).to_string();
    let mut bases = vec![raw.clone()];
    if let Some(stripped) = raw.strip_prefix(r"\\?\") {
        bases.push(stripped.to_string());
    }
    let mut out = Vec::new();
    for b in bases {
        for v in [b.clone(), b.replace('/', "\\"), b.replace('\\', "/")] {
            for sep in ["\\", "/"] {
                let s = format!("{}{}", v, sep);
                if !out.contains(&s) {
                    out.push(s);
                }
            }
        }
    }
    // Longest first: a shorter spelling must not eat part of a longer one.
    out.sort_by_key(|s| std::cmp::Reverse(s.len()));
    out
}

/// Machine-independent form of an argument list: directory paths become
/// `%LISTS%` / `%BIN%`, machine-local switches are dropped (`--debug`,
/// the auto-hostlist, whose file and thresholds belong to this install).
/// List directories are replaced before the bin directory (bin/lists is
/// inside bin).
pub fn portable_args(args: &[String], bin_dir: &Path, lists_dirs: &[&Path]) -> Vec<String> {
    let mut lists: Vec<String> = Vec::new();
    for d in lists_dirs {
        lists.extend(dir_spellings(d));
    }
    lists.sort_by_key(|s| std::cmp::Reverse(s.len()));
    let bins = dir_spellings(bin_dir);
    args.iter()
        .filter(|a| !a.starts_with("--debug") && !a.starts_with("--hostlist-auto"))
        .map(|a| {
            let mut s = a.clone();
            for l in &lists {
                s = replace_ci(&s, l, "%LISTS%");
            }
            for b in &bins {
                s = replace_ci(&s, b, "%BIN%");
            }
            // Stock-mode builders name bundled lists relative to the
            // engine's working directory (bin): `--hostlist=lists/x.txt`.
            if let Some((opt, val)) = s.split_once('=') {
                for rel in ["lists/", "lists\\"] {
                    if let Some(name) = val.strip_prefix(rel) {
                        s = format!("{}=%LISTS%{}", opt, name);
                        break;
                    }
                }
            }
            s
        })
        .collect()
}

/* ------------------------------------------------------------------ */
/* Validation                                                          */
/* ------------------------------------------------------------------ */

fn safe_file_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 128
        && !name.starts_with('.')
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '_' || c == '-')
}

fn is_identifier(s: &str) -> bool {
    let mut chars = s.chars();
    matches!(chars.next(), Some(c) if c.is_ascii_alphabetic() || c == '_')
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
        && s.len() <= 64
}

fn is_hex_blob(s: &str) -> bool {
    s.strip_prefix("0x")
        .map(|h| !h.is_empty() && h.len() % 2 == 0 && h.chars().all(|c| c.is_ascii_hexdigit()))
        .unwrap_or(false)
}

fn option_allowed(opt: &str) -> bool {
    ALLOWED_OPTIONS.contains(&opt)
        || opt.starts_with("--dpi-desync")
        || opt.starts_with("--dup")
        || opt.starts_with("--orig")
        || (opt.starts_with("--wf-") && opt != "--wf-raw")
}

/// `name=string.rep(string.char(N),M)`: the one inline Lua shape that
/// real strategies use (Flowseal 2.0 EXP's zero256), nothing else.
fn safe_inline_lua(code: &str) -> bool {
    let Some((name, expr)) = code.split_once('=') else {
        return false;
    };
    let digits = |s: &str, max: usize| {
        !s.is_empty() && s.len() <= max && s.chars().all(|c| c.is_ascii_digit())
    };
    let Some(inner) = expr
        .strip_prefix("string.rep(string.char(")
        .and_then(|r| r.strip_suffix(')'))
    else {
        return false;
    };
    let Some((n, m)) = inner.split_once("),") else {
        return false;
    };
    is_identifier(name) && digits(n, 3) && digits(m, 5)
}

/// No path separators, parent references or file sigils in a value.
fn plain_value(v: &str) -> bool {
    !v.contains('/') && !v.contains('\\') && !v.contains("..") && !v.contains('@')
}

fn check_arg(arg: &str) -> Result<(), String> {
    if arg.len() > SHARE_MAX_ARG_LEN {
        return Err("слишком длинный аргумент".into());
    }
    if !arg.starts_with("--") {
        return Err(format!("не опция движка: {}", arg));
    }
    let (opt, value) = match arg.split_once('=') {
        Some((o, v)) => (o, Some(v)),
        None => (arg, None),
    };
    if !option_allowed(opt) {
        return Err(format!("опция {} не разрешена в общих стратегиях", opt));
    }
    let v = value.unwrap_or("");
    match opt {
        "--debug" => {
            if !v.chars().all(|c| c.is_ascii_digit()) {
                return Err("--debug: только уровень (число), без файла".into());
            }
        }
        _ if LIST_OPTIONS.contains(&opt) => {
            let name = v
                .strip_prefix("%LISTS%")
                .ok_or_else(|| format!("{}: список должен быть из папки списков (%LISTS%)", opt))?;
            if !safe_file_name(name) {
                return Err(format!("{}: недопустимое имя списка {}", opt, name));
            }
        }
        "--blob" => {
            let (name, src) = v.split_once(':').ok_or("--blob: нет значения")?;
            if !is_identifier(name) {
                return Err(format!("--blob: недопустимое имя {}", name));
            }
            if let Some(file) = src.strip_prefix('@') {
                let file = file.strip_prefix("%BIN%").unwrap_or(file);
                if !safe_file_name(file) {
                    return Err(format!(
                        "--blob: файл должен быть из папки программы: {}",
                        file
                    ));
                }
            } else if !is_hex_blob(src) {
                return Err(format!("--blob: недопустимое значение {}", src));
            }
        }
        "--lua-init" => {
            if let Some(file) = v.strip_prefix('@') {
                let file = file.strip_prefix("%BIN%").unwrap_or(file);
                if !ALLOWED_LUA_FILES.contains(&file) {
                    return Err(format!("--lua-init: неизвестный Lua-файл {}", file));
                }
            } else if !safe_inline_lua(v) {
                return Err("--lua-init: встроенный Lua-код запрещён".into());
            }
        }
        "--lua-desync" => {
            let mut parts = v.split(':');
            let func = parts.next().unwrap_or("");
            if !ALLOWED_LUA_FUNCS.contains(&func) {
                return Err(format!("--lua-desync: функция {} не разрешена", func));
            }
            for p in parts {
                let (k, pv) = match p.split_once('=') {
                    Some((k, pv)) => (k, Some(pv)),
                    None => (p, None),
                };
                if DENIED_LUA_KEYS.contains(&k) {
                    return Err(format!("--lua-desync: параметр {} запрещён", k));
                }
                if let Some(pv) = pv {
                    if DENIED_LUA_VALUES.contains(&pv) || !plain_value(pv) {
                        return Err(format!("--lua-desync: недопустимое значение {}={}", k, pv));
                    }
                }
            }
        }
        _ => {
            // zapret1 file options (--dpi-desync-fake-tls=..., seqovl
            // patterns) may name a file from the bin directory.
            let rest = v.strip_prefix("%BIN%").unwrap_or(v);
            if !plain_value(rest) {
                return Err(format!("{}: значение похоже на путь к файлу: {}", opt, v));
            }
        }
    }
    Ok(())
}

/// Validates a shared argument list. The error names the first
/// offending argument.
pub fn validate_shared_args(args: &[String]) -> Result<(), String> {
    if args.is_empty() {
        return Err("Стратегия без аргументов".into());
    }
    if args.len() > SHARE_MAX_ARGS {
        return Err("Слишком много аргументов".into());
    }
    for a in args {
        check_arg(a).map_err(|e| format!("Небезопасный или неподдерживаемый аргумент: {}", e))?;
    }
    Ok(())
}

/// Expands `%BIN%` / `%LISTS%` for this machine. A list resolves like
/// the built-in presets do: the bundled bin/lists copy when it exists,
/// else the user lists directory.
pub fn expand_shared_args(args: &[String], bin_dir: &Path, lists_dir: &Path) -> Vec<String> {
    let bin_lists = bin_dir.join("lists");
    args.iter()
        .map(|a| {
            let mut s = a.clone();
            while let Some(pos) = s.find("%LISTS%") {
                let tail = &s[pos + "%LISTS%".len()..];
                let name_len = tail
                    .find(|c: char| {
                        !(c.is_ascii_alphanumeric() || c == '.' || c == '_' || c == '-')
                    })
                    .unwrap_or(tail.len());
                let name = &tail[..name_len];
                let dir = if bin_lists.join(name).is_file() {
                    &bin_lists
                } else {
                    lists_dir
                };
                let full = dir.join(name).to_string_lossy().to_string();
                s = format!("{}{}{}", &s[..pos], full, &tail[name_len..]);
            }
            s.replace("%BIN%", &format!("{}{}", bin_dir.display(), MAIN_SEPARATOR))
        })
        .collect()
}

/* ------------------------------------------------------------------ */
/* Share code                                                          */
/* ------------------------------------------------------------------ */

/// What a share code carries. `args` are portable (placeholders).
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct SharePayload {
    pub v: u32,
    pub name: String,
    /// "winws" (zapret 1) or "winws2" (zapret 2).
    pub engine: String,
    #[serde(default)]
    pub description: String,
    pub args: Vec<String>,
}

pub fn encode_share(payload: &SharePayload) -> Result<String, String> {
    let json = serde_json::to_vec(payload).map_err(|e| e.to_string())?;
    Ok(format!("{}{}", SHARE_PREFIX, b64url_encode(&json)))
}

/// Parses and fully validates a pasted share code. Whitespace and line
/// breaks a messenger may insert are ignored.
pub fn decode_share(code: &str) -> Result<SharePayload, String> {
    let compact: String = code.chars().filter(|c| !c.is_whitespace()).collect();
    if compact.len() > SHARE_MAX_CODE_LEN {
        return Err("Код слишком длинный".into());
    }
    let body = compact
        .strip_prefix(SHARE_PREFIX)
        .ok_or("Это не код стратегии zapret2-gui (должен начинаться с Z2GUI1:)")?;
    let bytes = b64url_decode(body).ok_or("Код повреждён: не удалось раскодировать")?;
    let p: SharePayload =
        serde_json::from_slice(&bytes).map_err(|_| "Код повреждён: неверный формат".to_string())?;
    if p.v != 1 {
        return Err(format!(
            "Код из более новой версии программы (формат {})",
            p.v
        ));
    }
    if p.engine != "winws" && p.engine != "winws2" {
        return Err(format!("Неизвестное ядро: {}", p.engine));
    }
    let name = p.name.trim();
    if name.is_empty() || name.chars().count() > SHARE_MAX_NAME_LEN {
        return Err("Некорректное название стратегии".into());
    }
    validate_shared_args(&p.args)?;
    Ok(SharePayload {
        name: name.to_string(),
        description: p.description.chars().take(1000).collect(),
        ..p
    })
}

/// Shell-style rendering of an argument list (quotes only where needed).
pub fn command_line(args: &[String]) -> String {
    args.iter()
        .map(|a| {
            if a.contains(' ') {
                match a.split_once('=') {
                    Some((k, v)) => format!("{}=\"{}\"", k, v),
                    None => format!("\"{}\"", a),
                }
            } else {
                a.clone()
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/* ------------------------------------------------------------------ */
/* Router export                                                       */
/* ------------------------------------------------------------------ */

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct RouterFile {
    /// Sub-directory under ROUTER_DIR: "files", "lua" or "lists".
    pub kind: String,
    pub name: String,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct RouterExport {
    pub nfqws2_opt: String,
    pub ports_tcp: String,
    pub ports_udp: String,
    /// The lines to put into /opt/zapret2/config.
    pub snippet: String,
    pub files: Vec<RouterFile>,
    pub warnings: Vec<String>,
}

fn merge_ports(into: &mut Vec<String>, spec: &str) {
    for p in spec.split(',') {
        let p = p.trim();
        if !p.is_empty()
            && p.chars().all(|c| c.is_ascii_digit() || c == '-')
            && !into.iter().any(|x| x == p)
        {
            into.push(p.to_string());
        }
    }
}

fn push_file(files: &mut Vec<RouterFile>, kind: &str, name: &str) {
    let f = RouterFile {
        kind: kind.into(),
        name: name.into(),
    };
    if !files.contains(&f) {
        files.push(f);
    }
}

/// Builds the zapret2 (nfqws2, Linux) configuration from portable
/// arguments of a zapret2 strategy. Errors for zapret1 strategies.
pub fn router_export(args: &[String]) -> Result<RouterExport, String> {
    validate_shared_args(args)?;
    if args.iter().any(|a| a.starts_with("--dpi-desync")) {
        return Err(
            "Это стратегия для ядра zapret 1 (winws). На роутере с zapret2 нужна стратегия zapret 2 (winws2, Lua).".into(),
        );
    }
    let mut tcp: Vec<String> = Vec::new();
    let mut udp: Vec<String> = Vec::new();
    let mut filter_tcp: Vec<String> = Vec::new();
    let mut filter_udp: Vec<String> = Vec::new();
    let mut files: Vec<RouterFile> = Vec::new();
    let mut warnings: Vec<String> = Vec::new();
    let mut out: Vec<String> = Vec::new();

    for a in args {
        let (opt, v) = a.split_once('=').unwrap_or((a.as_str(), ""));
        match opt {
            "--wf-tcp" | "--wf-tcp-out" => merge_ports(&mut tcp, v),
            "--wf-udp" | "--wf-udp-out" => merge_ports(&mut udp, v),
            "--wf-tcp-empty" => {
                if v != "0" {
                    warnings.push(
                        "--wf-tcp-empty убран: это опция Windows. На роутере входящие пакеты для приёмов с окном TCP перехватываются через NFQWS2_TCP_PKT_IN (по умолчанию 10).".into(),
                    );
                }
            }
            _ if opt.starts_with("--wf-") => {}
            "--lua-init" => {
                if let Some(file) = v.strip_prefix('@') {
                    let file = file.strip_prefix("%BIN%").unwrap_or(file);
                    if ROUTER_STOCK_LUA.contains(&file) {
                        continue; // the init script loads these (LUAOPT)
                    }
                    push_file(&mut files, "lua", file);
                    out.push(format!("--lua-init=@{}/lua/{}", ROUTER_DIR, file));
                } else {
                    out.push(a.clone());
                }
            }
            "--blob" => {
                let (name, src) = v.split_once(':').unwrap_or((v, ""));
                if let Some(file) = src.strip_prefix('@') {
                    let file = file.strip_prefix("%BIN%").unwrap_or(file);
                    push_file(&mut files, "files", file);
                    out.push(format!("--blob={}:@{}/files/{}", name, ROUTER_DIR, file));
                } else {
                    out.push(a.clone());
                }
            }
            _ if LIST_OPTIONS.contains(&opt) => {
                let name = v.trim_start_matches("%LISTS%");
                push_file(&mut files, "lists", name);
                out.push(format!("{}={}/lists/{}", opt, ROUTER_DIR, name));
            }
            "--filter-tcp" => {
                merge_ports(&mut filter_tcp, v);
                out.push(a.clone());
            }
            "--filter-udp" => {
                merge_ports(&mut filter_udp, v);
                out.push(a.clone());
            }
            _ => out.push(a.clone()),
        }
    }
    if tcp.is_empty() {
        tcp = filter_tcp;
    }
    if udp.is_empty() {
        udp = filter_udp;
    }
    if tcp.is_empty() && udp.is_empty() {
        return Err("В стратегии нет портов: нечего перехватывать на роутере".into());
    }

    // One profile per line, `--new` closing the line (config.default style).
    let mut lines: Vec<String> = Vec::new();
    let mut line: Vec<String> = Vec::new();
    for a in out {
        let is_new = a == "--new" || a.starts_with("--new=");
        line.push(a);
        if is_new {
            lines.push(line.join(" "));
            line.clear();
        }
    }
    if !line.is_empty() {
        lines.push(line.join(" "));
    }
    let nfqws2_opt = lines.join("\n");
    let ports_tcp = tcp.join(",");
    let ports_udp = udp.join(",");
    let snippet = format!(
        "NFQWS2_ENABLE=1\nNFQWS2_PORTS_TCP={}\nNFQWS2_PORTS_UDP={}\nMODE_FILTER=none\nNFQWS2_OPT=\"\n{}\n\"\n",
        ports_tcp, ports_udp, nfqws2_opt
    );
    Ok(RouterExport {
        nfqws2_opt,
        ports_tcp,
        ports_udp,
        snippet,
        files,
        warnings,
    })
}

/// `apply.sh` for the router bundle: copies the files to ROUTER_DIR,
/// backs up /opt/zapret2/config, replaces the NFQWS2_ENABLE /
/// NFQWS2_PORTS_TCP / NFQWS2_PORTS_UDP / MODE_FILTER lines and the
/// (multi-line) NFQWS2_OPT block with config.snippet, restarts zapret2.
/// Plain busybox sh + awk (OpenWrt).
pub fn router_apply_script(strategy_name: &str) -> String {
    let name = strategy_name.replace(['"', '`', '$', '\\', '\n', '\r'], "");
    format!(
        r#"#!/bin/sh
# zapret2-gui: применяет стратегию «{name}» к zapret2 на роутере.
# Запуск на роутере: sh apply.sh
set -e
HERE=$(cd "$(dirname "$0")" && pwd)
DEST={dest}
CONFIG=/opt/zapret2/config

if [ ! -f "$CONFIG" ]; then
  echo "zapret2 не установлен: нет $CONFIG. Сначала установите zapret2 (install_easy.sh)."
  exit 1
fi

mkdir -p "$DEST/files" "$DEST/lua" "$DEST/lists"
for d in files lua lists; do
  if [ -d "$HERE/$d" ] && [ -n "$(ls -A "$HERE/$d" 2>/dev/null)" ]; then
    cp -f "$HERE/$d/"* "$DEST/$d/"
  fi
done

cp -f "$CONFIG" "$CONFIG.bak-zapret2gui"
awk '
skip == 1 {{ if ($0 ~ /"[[:space:]]*$/) skip = 0; next }}
/^NFQWS2_OPT="/ {{ rest = substr($0, 13); if (rest ~ /"[[:space:]]*$/) next; skip = 1; next }}
/^(NFQWS2_ENABLE|NFQWS2_PORTS_TCP|NFQWS2_PORTS_UDP|MODE_FILTER)=/ {{ next }}
{{ print }}
' "$CONFIG.bak-zapret2gui" > "$CONFIG.new"
cat "$HERE/config.snippet" >> "$CONFIG.new"
mv -f "$CONFIG.new" "$CONFIG"

echo "Конфиг обновлён (копия старого: $CONFIG.bak-zapret2gui). Перезапускаю zapret2..."
/etc/init.d/zapret2 restart
sleep 2
if pgrep nfqws2 >/dev/null 2>&1; then
  echo "Готово: nfqws2 работает."
else
  echo "nfqws2 не запустился. Смотрите: logread | grep -i nfqws2"
  echo "Вернуть старый конфиг: cp $CONFIG.bak-zapret2gui $CONFIG && /etc/init.d/zapret2 restart"
  exit 1
fi
"#,
        name = name,
        dest = ROUTER_DIR
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn v(xs: &[&str]) -> Vec<String> {
        xs.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn test_b64url_roundtrip() {
        for s in [
            "",
            "a",
            "ab",
            "abc",
            "abcd",
            "Привет, zapret2!",
            "\u{0}\u{ff}x",
        ] {
            let enc = b64url_encode(s.as_bytes());
            assert!(!enc.contains('+') && !enc.contains('/') && !enc.contains('='));
            assert_eq!(b64url_decode(&enc).unwrap(), s.as_bytes(), "{}", s);
        }
        assert_eq!(b64url_encode(b"Man"), "TWFu");
        assert_eq!(b64url_decode("TWE=").unwrap(), b"Ma");
        assert!(b64url_decode("T").is_none());
        assert!(b64url_decode("TW!u").is_none());
    }

    #[test]
    fn test_portable_args_replaces_dirs_and_drops_local_switches() {
        let bin = PathBuf::from(r"C:\Apps\Zapret2\bin");
        let lists = PathBuf::from(r"C:\Users\Me\AppData\zapret2\lists");
        let bin_lists = bin.join("lists");
        let args = v(&[
            "--debug=0",
            r"--hostlist=C:\Apps\Zapret2\bin\lists\list-google.txt",
            r"--hostlist=c:\users\me\appdata\zapret2\lists\list-general-user.txt",
            "--hostlist-auto=C:/x/list-auto.txt",
            "--hostlist-auto-fail-threshold=3",
            r"--dpi-desync-fake-tls=C:\Apps\Zapret2\bin\tls_clienthello_www_google_com.bin",
            "--blob=tls_google:@tls_clienthello_www_google_com.bin",
            "--hostlist=lists/list-general.txt",
            r"--ipset-exclude=lists\ipset-exclude.txt",
        ]);
        let p = portable_args(&args, &bin, &[&bin_lists, &lists]);
        assert_eq!(
            p,
            v(&[
                "--hostlist=%LISTS%list-google.txt",
                "--hostlist=%LISTS%list-general-user.txt",
                "--dpi-desync-fake-tls=%BIN%tls_clienthello_www_google_com.bin",
                "--blob=tls_google:@tls_clienthello_www_google_com.bin",
                "--hostlist=%LISTS%list-general.txt",
                "--ipset-exclude=%LISTS%ipset-exclude.txt",
            ])
        );
        assert!(validate_shared_args(&p).is_ok());
    }

    #[test]
    fn test_validation_accepts_real_strategies() {
        let ok = v(&[
            "--wf-tcp-out=80,443",
            "--wf-tcp-empty=1",
            "--ipcache-hostname=1",
            "--lua-init=@zapret-lib.lua",
            "--lua-init=@wssize-retry.lua",
            "--lua-init=zero256=string.rep(string.char(0),256)",
            "--blob=zero4:0x00000000",
            "--blob=ACTIVE_DISCORD:@ACTIVE_DISCORD_UDP.bin",
            "--name=googlevideows",
            "--filter-tcp=443",
            "--hostlist-domains=googlevideo.com",
            "--payload=all",
            "--in-range=-s1",
            "--lua-desync=wssize_first_retry",
            "--lua-desync=wssize:wsize=1:scale=1",
            "--lua-desync=multisplit:pos=1,midsld:seqovl=681:seqovl_pattern=tls_google:ip_id=zero",
            "--lua-desync=fake:blob=fake_default_tls:tls_mod=rnd,dupsid,sni=www.google.com:tcp_seq=-10000:tcp_ack=-66000:repeats=6",
            "--lua-desync=tls_client_hello_clone:blob=tls_google:fallback=tls_google",
            "--new=domain_tls",
            "--filter-tcp=80,443",
            "--hostlist=%LISTS%list-general.txt",
            "--ipset-exclude=%LISTS%ipset-exclude.txt",
            "--filter-l7=discord,stun",
            "--new",
            "--dpi-desync=fake,multisplit",
            "--dpi-desync-fake-tls=%BIN%tls_clienthello_www_google_com.bin",
            "--dpi-desync-fake-tls=0x00000000",
            "--dpi-desync-fooling=ts",
            "--dpi-desync-hostfakesplit-mod=host=www.google.com,altorder=1",
        ]);
        validate_shared_args(&ok).unwrap();
    }

    #[test]
    fn test_validation_rejects_dangerous_arguments() {
        for bad in [
            "--lua-init=os.execute('calc')",
            "--lua-init=@C:\\evil.lua",
            "--lua-init=@../../evil.lua",
            "--lua-init=@evil.lua",
            "--lua-desync=luaexec:code=os.execute('x')",
            "--lua-desync=condition:cond=cond_lua:cond_code=os.exit()",
            "--lua-desync=fake:cond=luaexec",
            "--lua-desync=pcap:file=C:\\x.pcap",
            "--lua-desync=fake:blob=x:fool=dofile",
            "--blob=x:@C:\\Users\\Me\\secret.txt",
            "--blob=x:@%BIN%..\\..\\secret.txt",
            "--blob=x:@/etc/shadow",
            "--debug=@C:\\Windows\\win.ini",
            "--hostlist=C:\\Windows\\system32\\drivers\\etc\\hosts",
            "--hostlist=%LISTS%..\\..\\x.txt",
            "--dpi-desync-fake-tls=C:\\Users\\Me\\cookies.sqlite",
            "--dpi-desync-fake-tls=@x",
            "--wf-raw=@filter.txt",
            "--user=nobody",
            "--hostlist-auto=%LISTS%a.txt",
            "@config.txt",
            "plain",
        ] {
            assert!(
                validate_shared_args(&v(&[bad])).is_err(),
                "must reject: {}",
                bad
            );
        }
    }

    #[test]
    fn test_expand_shared_args() {
        let tmp = std::env::temp_dir().join(format!("z2share-{}", std::process::id()));
        let bin = tmp.join("bin");
        let lists = tmp.join("lists");
        std::fs::create_dir_all(bin.join("lists")).unwrap();
        std::fs::create_dir_all(&lists).unwrap();
        std::fs::write(bin.join("lists").join("list-google.txt"), "x").unwrap();
        let out = expand_shared_args(
            &v(&[
                "--hostlist=%LISTS%list-google.txt",
                "--hostlist=%LISTS%list-general-user.txt",
                "--dpi-desync-fake-tls=%BIN%a.bin",
            ]),
            &bin,
            &lists,
        );
        assert_eq!(
            out[0],
            format!(
                "--hostlist={}",
                bin.join("lists").join("list-google.txt").display()
            )
        );
        assert_eq!(
            out[1],
            format!(
                "--hostlist={}",
                lists.join("list-general-user.txt").display()
            )
        );
        assert_eq!(
            out[2],
            format!(
                "--dpi-desync-fake-tls={}{}a.bin",
                bin.display(),
                MAIN_SEPARATOR
            )
        );
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn test_share_code_roundtrip_and_rejects() {
        let p = SharePayload {
            v: 1,
            name: "  Моя стратегия ".into(),
            engine: "winws2".into(),
            description: "d".into(),
            args: v(&[
                "--filter-tcp=443",
                "--hostlist=%LISTS%list-google.txt",
                "--lua-desync=multisplit:pos=1",
            ]),
        };
        let code = encode_share(&p).unwrap();
        assert!(code.starts_with(SHARE_PREFIX));
        // A messenger may wrap the code: whitespace is ignored.
        let wrapped = format!("  {}\n{} ", &code[..20], &code[20..]);
        let back = decode_share(&wrapped).unwrap();
        assert_eq!(back.name, "Моя стратегия");
        assert_eq!(back.args, p.args);
        assert!(decode_share("hello").is_err());
        assert!(decode_share("Z2GUI1:@@@").is_err());
        let evil = SharePayload {
            args: v(&["--lua-init=os.execute('x')"]),
            ..p.clone()
        };
        assert!(decode_share(&encode_share(&evil).unwrap()).is_err());
        let bad_engine = SharePayload {
            engine: "cmd.exe".into(),
            ..p.clone()
        };
        assert!(decode_share(&encode_share(&bad_engine).unwrap()).is_err());
        assert_eq!(command_line(&v(&["--a=b c", "--d"])), "--a=\"b c\" --d");
    }

    #[test]
    fn test_router_export() {
        let args = v(&[
            "--wf-tcp-out=80,443,2053",
            "--wf-udp-out=443,19294-19344",
            "--wf-tcp-empty=1",
            "--ipcache-hostname=1",
            "--lua-init=@zapret-lib.lua",
            "--lua-init=@zapret-antidpi.lua",
            "--lua-init=@zapret-auto.lua",
            "--lua-init=@wssize-retry.lua",
            "--blob=tls_google:@tls_clienthello_www_google_com.bin",
            "--blob=zero4:0x00000000",
            "--name=youtube",
            "--filter-tcp=443",
            "--hostlist=%LISTS%list-google.txt",
            "--payload=tls_client_hello",
            "--lua-desync=fake:blob=tls_google:repeats=6",
            "--new=quic",
            "--filter-udp=443",
            "--hostlist=%LISTS%list-google.txt",
            "--lua-desync=fake:blob=quic_google",
        ]);
        let r = router_export(&args).unwrap();
        assert_eq!(r.ports_tcp, "80,443,2053");
        assert_eq!(r.ports_udp, "443,19294-19344");
        assert_eq!(
            r.nfqws2_opt,
            "--ipcache-hostname=1 --lua-init=@/etc/zapret2-gui/lua/wssize-retry.lua --blob=tls_google:@/etc/zapret2-gui/files/tls_clienthello_www_google_com.bin --blob=zero4:0x00000000 --name=youtube --filter-tcp=443 --hostlist=/etc/zapret2-gui/lists/list-google.txt --payload=tls_client_hello --lua-desync=fake:blob=tls_google:repeats=6 --new=quic\n--filter-udp=443 --hostlist=/etc/zapret2-gui/lists/list-google.txt --lua-desync=fake:blob=quic_google"
        );
        assert_eq!(
            r.files,
            vec![
                RouterFile {
                    kind: "lua".into(),
                    name: "wssize-retry.lua".into()
                },
                RouterFile {
                    kind: "files".into(),
                    name: "tls_clienthello_www_google_com.bin".into()
                },
                RouterFile {
                    kind: "lists".into(),
                    name: "list-google.txt".into()
                },
            ]
        );
        assert!(r
            .snippet
            .starts_with("NFQWS2_ENABLE=1\nNFQWS2_PORTS_TCP=80,443,2053\n"));
        assert!(r.snippet.ends_with("\n\"\n"));
        assert_eq!(r.warnings.len(), 1);
        // Ports fall back to the profile filters when there is no --wf-*.
        let r2 = router_export(&v(&["--filter-tcp=443", "--lua-desync=multisplit:pos=1"])).unwrap();
        assert_eq!(r2.ports_tcp, "443");
        // zapret1 strategies are refused with a clear message.
        assert!(
            router_export(&v(&["--filter-tcp=443", "--dpi-desync=fake"]))
                .unwrap_err()
                .contains("zapret 1")
        );
    }
}
