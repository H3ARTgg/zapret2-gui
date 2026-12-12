#!/usr/bin/env python3
"""Translate the pinned imported .bat strategies into Rust data.

Two collections, each vendored byte for byte in its own folder:

- kinlay0/   — 26 community strategies (pin ce0cddc);
- flowseal2/ — the 24 official Flowseal zapret-discord-youtube 2.0.0
  strategies (tag 2.0.0, commit 7c8937d), native winws2.

Regenerates src-tauri/src/engine/imported_strategies.rs. The
translation is mechanical and total: every token of the engine
command tail is either carried over verbatim, substituted
(%LISTS% -> {L}, --import=X -> the template's tokens, the YouTube WS
variables -> their default-mode values from service.bat), or dropped
by an explicit rule below (service/wf/gamefilter/blobs.lua wrapping).
Run from this directory:

    python3 translate.py
"""
import os
import re
import shlex
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.normpath(
    os.path.join(HERE, "..", "..", "src-tauri", "src", "engine",
                 "imported_strategies.rs"))
# Engine bin/ of the repo: every extra Lua file a strategy loads must
# ship there (make_portable copies it next to winws2.exe).
REPO_BIN = os.path.normpath(os.path.join(HERE, "..", "..", "bin"))

KINLAY0_PIN = "ce0cddc399f1ed1aed892df9c55c90e264877395"
FLOWSEAL2_PIN = "7c8937de28e0cf6534e565f2ee3820450018e7f0"  # tag 2.0.0

# bat filename -> (id, human name, description, size filled at runtime)
KINLAY0 = [
    ("general (DOUBLE FAKE).bat", "kinlay0-double-fake",
     "zapret2 Двойной фейк",
     "Два поддельных пакета подряд с разной обвязкой, затем разрезание: "
     "для DPI, которые не пробивает одиночный фейк. Из сборника стратегий "
     "сообщества kinlay0."),
    ("general (DOUBLE FAKE ALT).bat", "kinlay0-double-fake-alt",
     "zapret2 Двойной фейк ALT",
     "Вариант двойного фейка со сдвигами seq/ack: тот же приём, другая "
     "маскировка пакетов. Из сборника kinlay0."),
    ("general (DOUBLE FAKE ALT2).bat", "kinlay0-double-fake-alt2",
     "zapret2 Двойной фейк ALT2",
     "Вариант двойного фейка: вместо фейка Teamspeak в общих секциях "
     "фейк Steam Chat. Из сборника kinlay0."),
    ("general (SINGLE FAKE).bat", "kinlay0-single-fake",
     "zapret2 Одиночный фейк",
     "Один поддельный пакет плюс разрезание в облегчённой конфигурации. "
     "Из сборника kinlay0."),
    ("general (SINGLE FAKE ALT).bat", "kinlay0-single-fake-alt",
     "zapret2 Одиночный фейк ALT",
     "Вариант одиночного фейка: фейки Сферума вместо 5ka и Teamspeak. "
     "Из сборника kinlay0."),
    ("general (HOSTFAKESPLIT TS).bat", "kinlay0-hostfakesplit-ts",
     "zapret2 Хост-фейк с TS",
     "Основная техника — разрезание TLS по границе имени сайта "
     "с подменой временной метки TCP: DPI видит чужой сайт и теряет "
     "настоящий. Из сборника kinlay0."),
    ("general (HOSTFAKESPLIT TS ALT).bat", "kinlay0-hostfakesplit-ts-alt",
     "zapret2 Хост-фейк с TS ALT",
     "Вариант хост-фейка с TS: в секциях YouTube и общих вместо него "
     "фейк плюс разрезание с большим перекрытием. Из сборника kinlay0."),
    # Second group: EXP5 (the clone technique, no circular orchestrator),
    # EXP (a distinct hostfakesplit+multisplit mix) and the continuations
    # of known families. CIRCULAR/CIRCULAR1 are the third group, at the
    # end of this list: the circular orchestrator is a second controller
    # on top of our watchdog and auto-tune, it comes last as a separate
    # step.
    ("general (EXP5).bat", "kinlay0-exp5",
     "zapret2 Клон ClientHello",
     "Клон настоящего ClientHello в фейк, затем фейк и разрезание: "
     "DPI видит его же собственный пакет. Единственная стратегия "
     "с клоном без оркестратора circular. Из сборника kinlay0."),
    ("general (EXP).bat", "kinlay0-exp",
     "zapret2 EXP микс",
     "Микс: хост-фейк на YouTube, фейк Сферума плюс разрезание "
     "с перекрытием 480 на паттерне STUN2 в общих секциях. "
     "Из сборника kinlay0."),
    ("general (ALT14).bat", "kinlay0-alt14",
     "zapret2 ALT14",
     "Продолжение серии ALT: фейк плюс разрезание, фейк Сферума "
     "в секциях Discord Media и общих. Из сборника kinlay0."),
    ("general (ALT15).bat", "kinlay0-alt15",
     "zapret2 ALT15",
     "Продолжение серии ALT: тот же рецепт, что ALT14, но в секции "
     "Discord Media фейк Google вместо Сферума. Из сборника kinlay0."),
    ("general (ALT16).bat", "kinlay0-alt16",
     "zapret2 ALT16",
     "Продолжение серии ALT: в общих секциях первым идёт фейк STUN, "
     "меньше повторов на YouTube и IP-QUIC. Из сборника kinlay0."),
    ("general (SIMPLE FAKE ALT3).bat", "kinlay0-simple-fake-alt3",
     "zapret2 Простой фейк ALT3",
     "Простой фейк: STUN2 плюс фейк Сферума и разрезание. "
     "Из сборника kinlay0."),
    ("general (SIMPLE FAKE ALT4).bat", "kinlay0-simple-fake-alt4",
     "zapret2 Простой фейк ALT4",
     "Простой фейк: STUN2 плюс фейк Steam Chat и разрезание. "
     "Из сборника kinlay0."),
    ("general (FAKE TLS AUTO ALT4).bat", "kinlay0-fake-tls-auto-alt4",
     "zapret2 Авто TLS фейк ALT4",
     "Авто TLS фейк: разрезание только multisplit, без disorder "
     "и fakedsplit. Из сборника kinlay0."),
    ("general (FAKE TLS AUTO ALT5).bat", "kinlay0-fake-tls-auto-alt5",
     "zapret2 Авто TLS фейк ALT5",
     "Авто TLS фейк: разрезание только multidisorder, без multisplit "
     "и fakedsplit. Из сборника kinlay0."),
    ("general (FAKE TLS AUTO ALT6).bat", "kinlay0-fake-tls-auto-alt6",
     "zapret2 Авто TLS фейк ALT6",
     "Авто TLS фейк: разрезание только fakedsplit, без multisplit "
     "и multidisorder. Из сборника kinlay0."),
    ("general (LEGACY10).bat", "kinlay0-legacy10",
     "zapret2 LEGACY10",
     "Старая версия ALT-конфигов: фейк Teamspeak плюс разрезание. "
     "Резерв на случай, если новые не сработают. Из сборника kinlay0."),
    ("general (LEGACY11).bat", "kinlay0-legacy11",
     "zapret2 LEGACY11",
     "Старая версия ALT-конфигов: фейк Сферума плюс разрезание "
     "с перекрытием 661. Резерв на случай, если новые не сработают. "
     "Из сборника kinlay0."),
    ("general (EXP1).bat", "kinlay0-exp1",
     "zapret2 EXP1",
     "Эксперимент: disorder плюс fakedsplit, фейки Steam Chat "
     "с подменой SNI. Из сборника kinlay0."),
    ("general (EXP2).bat", "kinlay0-exp2",
     "zapret2 EXP2",
     "Эксперимент: disorder с экзотическими фейками, включая "
     "ClientHello retext.ai. Из сборника kinlay0."),
    ("general (EXP3).bat", "kinlay0-exp3",
     "zapret2 EXP3",
     "Эксперимент: disorder с фейками retext.ai, Сферума и 5ka. "
     "Из сборника kinlay0."),
    ("general (EXP4).bat", "kinlay0-exp4",
     "zapret2 EXP4",
     "Эксперимент: disorder с фейками retext.ai и Steam Chat. "
     "Из сборника kinlay0."),
    ("general (EXPERIMENTAL TS).bat", "kinlay0-experimental-ts",
     "zapret2 Эксперимент TS",
     "Вариация disorder с подменой временной метки TCP. "
     "Из сборника kinlay0."),
    # Third group, last: CIRCULAR/CIRCULAR1. These are not fixed
    # recipes — the circular orchestrator (stock zapret-auto.lua)
    # rotates between two strategy=N chains per section when the
    # current one fails (fails=2 within 120s, retrans=2). It is a
    # second controller on top of our watchdog and auto-tune, which
    # is why it comes last as its own step. The supervisor needs no
    # changes for it: conntrack is on by default, and winws2 always
    # redirects inbound SYN/RST/FIN plus HTTP 302/307 replies when
    # TCP filters exist (nfqws.c wf_make_filter), which is exactly
    # what the failure detector reads.
    ("general (CIRCULAR).bat", "kinlay0-circular",
     "zapret2 Циркуляр",
     "Оркестратор circular: в TLS-секциях два набора приёмов, "
     "движок сам переключается между ними, когда текущий перестаёт "
     "работать. Наборы — клон ClientHello плюс фейки и фейки "
     "с модификацией TLS и беспорядком пакетов. "
     "Из сборника kinlay0."),
    ("general (CIRCULAR1).bat", "kinlay0-circular1",
     "zapret2 Циркуляр 1",
     "Оркестратор circular, второй вариант: в TLS-секциях два "
     "набора приёмов, движок сам переключается между ними при "
     "неудачах. Наборы — клон ClientHello плюс фейки и фейки "
     "со сдвигом seq/ack. Из сборника kinlay0."),
]

# Blob name -> payload file, subset of the kinlay0 collection's blobs.lua
# that its 26 strategies use. Files ship in the engine bin/ (upstream
# zapret2/Flowseal bin folder); registration is ours (--blob=name:@file).
# tls_retext is the one file taken from the collection's own bin/
# (tls_clienthello_retext_ai.bin, same class of artifact as the other
# captured ClientHello payloads); tls_mail/tls_onetrust map to files
# we already ship (sochi_park/max_ru) — only tls_mail is used outside
# the dropped gamefilter sections, tls_onetrust is gamefilter-only.
KINLAY0_BLOB_FILES = {
    "active_discord": "ACTIVE_DISCORD_UDP.bin",
    "quic_google": "quic_initial_www_google_com.bin",
    "quic_rutube": "quic_initial_rutube_ru.bin",
    "stun": "stun.bin",
    "stun2": "stun2.bin",
    "tls_5ka": "tls_clienthello_5ka_ru.bin",
    "tls_google": "tls_clienthello_www_google_com.bin",
    "tls_mail": "tls_clienthello_sochi_park.bin",
    "tls_retext": "tls_clienthello_retext_ai.bin",
    "tls_sferum": "tls_clienthello_www_sferum_ru.bin",
    "tls_steamchat": "tls_clienthello_steam_chat_com.bin",
    "tls_teamspeak": "tls_clienthello_teamspeak_com.bin",
}

# Blob names that are NOT file-backed and must never be registered with
# --blob=name:@file:
# - ch_clone: tls_client_hello_clone (stock zapret-antidpi.lua) writes
#   the cloned ClientHello into the desync table under this name at
#   runtime, with the chain's fallback blob if the clone fails;
# - fake_default_tls: built into the engine itself (nfqws.c
#   load_const_blob_to_collection), the stock default TLS fake.
RUNTIME_BLOBS = {"ch_clone", "fake_default_tls"}

GAME_SECTIONS = {"gamefiltertcp", "gamefilterudp", "gamefilter_tcp", "gamefilter_udp"}
# Lua libraries the supervisor always loads itself (build_imported_args).
STOCK_INITS = {"zapret-lib.lua", "zapret-antidpi.lua", "zapret-auto.lua"}
KINLAY0_EXPECTED_INITS = STOCK_INITS
# Root capture filters: the supervisor builds its own. --wf-tcp-empty is
# NOT one of them — it changes what the capture delivers (empty ACKs,
# needed by the wssize window tricks) and is carried as a global arg.
DROPPED_WF = ("--wf-tcp-out", "--wf-udp-out", "--wf-tcp-in", "--wf-udp-in",
              "--wf-tcp=", "--wf-udp=", "--wf-raw")

BLOB_REF = re.compile(r"(?:blob|seqovl_pattern|fallback)=([A-Za-z0-9_]+)")


def init_basename(tok):
    """'--lua-init=@"%LUA%x.lua"' / '@..\\lua\\x.lua' -> 'x.lua'."""
    path = tok[len("--lua-init=@"):].replace("%LUA%", "")
    return re.split(r"[\\/]", path)[-1]


def expand_imports(tokens, templates, where):
    out = []
    for tok in tokens:
        if tok.startswith("--import="):
            name = tok[len("--import="):]
            if name not in templates:
                raise SystemExit(f"{where}: --import of unknown template {name!r}")
            out.extend(templates[name])
        else:
            out.append(tok)
    return out


def parse_bat(path, collection, substitutions=None):
    """Parses one .bat into (global_args, lua_inits, profiles, blobs).

    global_args: header args kept verbatim (inline --blob=name:0x..,
      --wf-tcp-empty, --ipcache-hostname);
    lua_inits: extra --lua-init args beyond the stock trio, in order
      (file inits as @basename — the file must ship in bin/ — and
      inline Lua code verbatim);
    profiles: [(slug, args)] in the .bat's order, game sections dropped,
      templates expanded;
    blobs: file-backed blob names referenced by desync chains.
    """
    text = open(path, encoding="utf-8").read()
    for var, value in (substitutions or {}).items():
        text = text.replace(var, value)
    lines = text.splitlines()
    start = next(i for i, l in enumerate(lines) if "winws2.exe" in l)
    tail_lines = []
    for line in lines[start:]:
        line = line.rstrip()
        if line.endswith("^"):
            line = line[:-1]
        tail_lines.append(line)
    tail = " ".join(tail_lines)
    # Cut everything up to and including the quoted exe path.
    tail = tail.split('winws2.exe"', 1)[1]
    tokens = shlex.split(tail, posix=True)

    # Split into header / templates / named segments.
    header, templates, segments = [], {}, []
    current, kind = None, None
    for tok in tokens:
        if tok == "--new":
            if kind == "template":
                templates[current[0]] = current[1:]
            elif kind == "segment":
                segments.append(current)
            current, kind = None, None
            continue
        if tok.startswith("--template="):
            if current is not None:
                raise SystemExit(f"{path}: --template inside a block")
            current, kind = [tok[len("--template="):]], "template"
            continue
        if tok.startswith("--name="):
            if current is not None:
                raise SystemExit(f"{path}: --name inside a block")
            current, kind = [tok], "segment"
            continue
        (current if current is not None else header).append(tok)
    if kind == "segment":
        segments.append(current)
    elif kind == "template":
        raise SystemExit(f"{path}: unterminated template")
    # Templates may import earlier templates.
    for name in list(templates):
        templates[name] = expand_imports(templates[name], templates, path)

    # Header: wrapping, lua-inits, inline blobs and global switches.
    inits, extra_inits, global_args, defined = set(), [], [], set()
    for tok in header:
        if tok.startswith("--lua-init=@"):
            base = init_basename(tok)
            if base == "blobs.lua":
                continue
            if base in STOCK_INITS:
                inits.add(base)
                continue
            if not os.path.isfile(os.path.join(REPO_BIN, base)):
                raise SystemExit(f"{path}: lua-init {base} is not shipped in bin/")
            extra_inits.append(f"--lua-init=@{base}")
        elif tok.startswith("--lua-init="):
            code = tok[len("--lua-init="):]
            m = re.match(r"([A-Za-z_][A-Za-z0-9_]*)\s*=", code)
            if not m:
                raise SystemExit(f"{path}: inline lua-init is not an assignment: {code!r}")
            defined.add(m.group(1))
            extra_inits.append(tok)
        elif tok.startswith("--blob="):
            name, _, value = tok[len("--blob="):].partition(":")
            if not value.startswith("0x"):
                raise SystemExit(f"{path}: file blob in header {tok!r}")
            defined.add(name)
            global_args.append(tok)
        elif tok in ("--wf-tcp-empty=0", "--ipcache-hostname=0"):
            pass  # the engine defaults: nothing to carry
        elif tok.startswith(("--wf-tcp-empty", "--ipcache-hostname", "--ipcache-lifetime")):
            global_args.append(tok)
        elif tok.startswith(DROPPED_WF) or tok.startswith("--ctrack-"):
            pass
        else:
            raise SystemExit(f"{path}: unexpected header token {tok!r}")
    # The same switch can come twice (a .bat's own --ipcache-hostname=1
    # plus the YouTube WS options): keep the first copy only.
    global_args = list(dict.fromkeys(global_args))
    if collection == "kinlay0":
        if inits != KINLAY0_EXPECTED_INITS or extra_inits or global_args:
            raise SystemExit(f"{path}: kinlay0 header changed shape")
    elif not {"zapret-lib.lua", "zapret-antidpi.lua"} <= inits:
        raise SystemExit(f"{path}: stock lua inits missing: {inits}")

    profiles, blobs = [], []
    for seg in segments:
        name = seg[0][len("--name="):]
        slug = name.lower().replace(" ", "_")
        if slug in GAME_SECTIONS:
            continue
        args = []
        for tok in expand_imports(seg[1:], templates, path):
            if "%GameFilter" in tok:
                raise SystemExit(f"{path}: game filter leaked into {slug}")
            tok = tok.replace("%LISTS%", "{L}")
            if "%" in tok:
                raise SystemExit(f"{path}: unresolved variable in {tok!r}")
            # Blob references in a desync chain: blob= (the fake
            # payload), seqovl_pattern= (the overlap pattern of
            # multisplit/multidisorder) and fallback= (the clone's
            # fallback payload). All three resolve through blob() in
            # the stock Lua, so file-backed ones must be registered.
            # 0x.. values are inline hex patterns; runtime/engine blobs
            # and the ones the header defines inline are not files.
            for m in BLOB_REF.finditer(tok):
                b = m.group(1)
                if b.startswith("0x") or b in RUNTIME_BLOBS or b in defined:
                    continue
                if b not in blobs:
                    blobs.append(b)
            args.append(tok)
        if any(s == slug for s, _ in profiles):
            raise SystemExit(f"{path}: duplicate profile {slug}")
        profiles.append((slug, args))
    return global_args, extra_inits, profiles, blobs


# --------------------------------------------------------------------
# Flowseal 2.0: blob map from its blobs.lua, YouTube WS from service.bat
# --------------------------------------------------------------------

FLOWSEAL2_DIR = os.path.join(HERE, "flowseal2")


def flowseal2_blob_files():
    """blobs.lua's table, verbatim: name -> file. Every file must ship
    in the repo bin/ (or the strategy referencing it is rejected)."""
    text = open(os.path.join(FLOWSEAL2_DIR, "blobs.lua.ref"), encoding="utf-8").read()
    table = re.search(r"local blobs = \{(.*?)\n\}", text, re.S).group(1)
    return dict(re.findall(r'^\s*([A-Za-z0-9_]+)\s*=\s*"([^"]+)"', table, re.M))


def flowseal2_youtube_ws():
    """The default YouTube WS mode of service.bat as substitutions for
    %YoutubeWSOptions% / %YoutubeWSProfile%. Default = the mode used
    when utils/youtube_ws.enabled does not exist (a fresh install)."""
    text = open(os.path.join(FLOWSEAL2_DIR, "service.bat.ref"), encoding="utf-8").read()
    default = re.search(
        r'if not exist "%YoutubeWSFile%" set "YoutubeWSRequestedMode=([a-z0-9-]+)"', text
    ).group(1)
    modes = {
        m.group(1): (m.group(2) or "", m.group(3) or "")
        for m in re.finditer(
            r'^call :youtube_ws_mode ([a-z0-9-]+)(?: "([^"]*)")?(?: "([^"]*)")?\s*$', text, re.M
        )
    }
    if default not in modes:
        raise SystemExit(f"service.bat: default YouTube WS mode {default!r} not defined")
    actions, extra = modes[default]
    def assigned(var):
        # service.bat first resets each variable to "" and assigns the
        # real value later: exactly one non-empty assignment must exist.
        values = [v for v in re.findall(rf'^set "{var}=(.*)"\s*$', text, re.M) if v]
        if len(values) != 1:
            raise SystemExit(f"service.bat: expected one value for {var}, got {values}")
        return values[0]

    options = assigned("YoutubeWSOptions")
    if extra:
        options = f"{options} {extra}"
    profile = assigned("YoutubeWSProfile")
    profile = profile.replace("%YoutubeWSActions%", actions)
    if "%" in options or "%" in profile:
        raise SystemExit("service.bat: unresolved variable in YouTube WS values")
    return default, {"%YoutubeWSOptions%": options, "%YoutubeWSProfile%": profile}


DESYNC_WORDS = [
    ("hostfakesplit", "хост-фейк"),
    ("fakedsplit", "разрезание с фейками"),
    ("fakeddisorder", "беспорядок с фейками"),
    ("multidisorder", "беспорядок пакетов"),
    ("multisplit", "разрезание"),
    ("syndata", "данные в SYN"),
    ("fake", "фейк"),
]


def describe_section(args):
    """Short Russian summary of a section's TLS desync chain."""
    words = []
    payload = None
    for a in args:
        if a.startswith("--payload="):
            payload = a[len("--payload="):]
        if not a.startswith("--lua-desync=") or payload == "http_req":
            continue
        func = a[len("--lua-desync="):].split(":", 1)[0]
        for key, word in DESYNC_WORDS:
            if func == key:
                if word not in words:
                    words.append(word)
                break
    return " + ".join(words)


def flowseal2_strategies():
    files = sorted(f for f in os.listdir(FLOWSEAL2_DIR) if f.startswith("general") and f.endswith(".bat"))
    out = []
    for bat in files:
        m = re.fullmatch(r"general(?: \((.+)\))?\.bat", bat)
        label = m.group(1) or "General"
        slug = re.sub(r"[^a-z0-9]+", "-", label.lower()).strip("-")
        out.append((bat, f"flowseal2-{slug}", f"Flowseal 2.0 {label}"))
    # General first, then natural order (ALT, ALT2 ... ALT14, EXP, ...).
    def key(item):
        label = item[2][len("Flowseal 2.0 "):]
        if label == "General":
            return (0, "", 0)
        m = re.fullmatch(r"(.*?)(\d*)", label)
        return (1, m.group(1), int(m.group(2) or 0))
    return sorted(out, key=key)


def rust_str(s):
    return '"' + s.replace("\\", "\\\\").replace('"', '\\"') + '"'


def emit_strategy(out, collection, bat, sid, name, desc, parsed, size):
    global_args, lua_inits, profiles, blobs = parsed
    out.append("    ImportedStrategy {")
    out.append(f"        id: {rust_str(sid)},")
    out.append(f"        name: {rust_str(name)},")
    out.append(f"        collection: {rust_str(collection)},")
    out.append(f"        filename: {rust_str(bat)},")
    out.append(f"        description: {rust_str(desc)},")
    out.append(f"        size_bytes: {size},")
    for field, items in (("global_args", global_args), ("lua_inits", lua_inits), ("blobs", blobs)):
        if not items:
            out.append(f"        {field}: &[],")
            continue
        out.append(f"        {field}: &[")
        for b in items:
            out.append(f"            {rust_str(b)},")
        out.append("        ],")
    out.append("        profiles: &[")
    for slug, args in profiles:
        out.append(f"            ({rust_str(slug)}, &[")
        for a in args:
            out.append(f"                {rust_str(a)},")
        out.append("            ]),")
    out.append("        ],")
    out.append("    },")


def main():
    blob_files = dict(KINLAY0_BLOB_FILES)
    out_entries = []

    # 1. kinlay0
    for bat, sid, name, desc in KINLAY0:
        path = os.path.join(HERE, "kinlay0", bat)
        parsed = parse_bat(path, "kinlay0")
        unknown = [b for b in parsed[3] if b not in KINLAY0_BLOB_FILES]
        if unknown:
            raise SystemExit(f"{bat}: blobs without file mapping: {unknown}")
        out_entries.append(("kinlay0", bat, sid, name, desc, parsed, os.path.getsize(path)))

    # 2. Flowseal 2.0
    fs_blobs = flowseal2_blob_files()
    for bname, file in fs_blobs.items():
        if bname in blob_files and blob_files[bname] != file:
            raise SystemExit(f"blob {bname}: kinlay0 {blob_files[bname]} vs flowseal2 {file}")
    ws_mode, ws_subst = flowseal2_youtube_ws()
    for bat, sid, name in flowseal2_strategies():
        path = os.path.join(FLOWSEAL2_DIR, bat)
        parsed = parse_bat(path, "flowseal2", ws_subst)
        for b in parsed[3]:
            if b not in fs_blobs:
                raise SystemExit(f"{bat}: blob {b} not in Flowseal blobs.lua")
            if not os.path.isfile(os.path.join(REPO_BIN, fs_blobs[b])):
                raise SystemExit(f"{bat}: blob file {fs_blobs[b]} is not shipped in bin/")
            blob_files[b] = fs_blobs[b]
        profiles = dict(parsed[2])
        yt = describe_section(profiles.get("youtube", []))
        gen = describe_section(profiles.get("domain_tls", []))
        parts = []
        if yt:
            parts.append(f"YouTube: {yt}")
        if gen:
            parts.append(f"остальные сайты: {gen}")
        extras = []
        if "googlevideows" in profiles:
            extras.append(f"профиль YouTube WS ({ws_mode})")
        if "--lua-init=@quic-upgrade.lua" in parsed[1]:
            extras.append("подмену QUIC на v2")
        summary = "; ".join(parts)
        summary = summary[:1].upper() + summary[1:]
        desc = "Официальная стратегия Flowseal 2.0 под zapret2. " + summary + "."
        if extras:
            desc += " Включает " + " и ".join(extras) + "."
        out_entries.append(("flowseal2", bat, sid, name, desc, parsed, os.path.getsize(path)))

    # The pool's value is variety: two strategies with the same profile
    # set would be probed twice under different names.
    seen = {}
    for e in out_entries:
        key = repr((e[5][0], e[5][1], e[5][2]))
        if key in seen:
            raise SystemExit(f"{e[2]} duplicates {seen[key]}")
        seen[key] = e[2]

    ids = [e[2] for e in out_entries]
    if len(ids) != len(set(ids)):
        raise SystemExit("duplicate strategy ids")

    out = []
    out.append("//! Imported strategies, vendored as data. GENERATED by")
    out.append("//! strategies/imported/translate.py from the .bat files of")
    out.append(f"//! two pinned collections: kinlay0 (commit {KINLAY0_PIN})")
    out.append("//! and Flowseal zapret-discord-youtube 2.0.0 (commit")
    out.append(f"//! {FLOWSEAL2_PIN}); do not edit by hand — edit the")
    out.append("//! translator or the pins.")
    out.append("//!")
    out.append("//! The argument vectors below are the effective winws2")
    out.append("//! arguments of the collections' .bat files with their own")
    out.append("//! wrapping removed (service.bat calls, --wf-* root")
    out.append("//! filters, --ctrack-disable, the gamefilter sections and")
    out.append("//! blobs.lua), templates (--template/--import) expanded in")
    out.append("//! place, Flowseal's YouTube WS variables replaced by their")
    out.append(f"//! default mode ({ws_mode}) and list paths left as")
    out.append("//! `{L}<file>` placeholders: the supervisor substitutes")
    out.append("//! its own resolved list paths and registers the blobs")
    out.append("//! itself (--blob=name:@file). License: MIT, copyright")
    out.append("//! bol-van, Flowseal and kinlay0 — see the LICENSE files")
    out.append("//! next to the vendored .bat files.")
    out.append("")
    out.append("/// One imported strategy: metadata plus its translated")
    out.append("/// argument template, split into named profiles in the")
    out.append("/// .bat's own order.")
    out.append("#[derive(Debug, Clone, Copy)]")
    out.append("pub struct ImportedStrategy {")
    out.append("    pub id: &'static str,")
    out.append("    pub name: &'static str,")
    out.append("    /// Collection folder under strategies/imported/.")
    out.append("    pub collection: &'static str,")
    out.append("    /// Source .bat filename in strategies/imported/<collection>/.")
    out.append("    pub filename: &'static str,")
    out.append("    pub description: &'static str,")
    out.append("    pub size_bytes: u64,")
    out.append("    /// Global engine args kept from the .bat header, verbatim:")
    out.append("    /// inline blobs (--blob=name:0x..), --wf-tcp-empty,")
    out.append("    /// --ipcache-hostname.")
    out.append("    pub global_args: &'static [&'static str],")
    out.append("    /// Extra --lua-init args after the stock trio: files")
    out.append("    /// shipped in bin/ (@name.lua) or inline Lua code.")
    out.append("    pub lua_inits: &'static [&'static str],")
    out.append("    /// File-backed blob names this strategy's desync chains")
    out.append("    /// reference, in first-use order; files via `blob_file`.")
    out.append("    pub blobs: &'static [&'static str],")
    out.append("    /// (profile slug, argument template) pairs. `{L}` in an")
    out.append("    /// argument stands for the supervisor-resolved path of")
    out.append("    /// the list file named right after it.")
    out.append("    pub profiles: &'static [(&'static str, &'static [&'static str])],")
    out.append("}")
    out.append("")
    out.append("static STRATEGIES: &[ImportedStrategy] = &[")
    for collection, bat, sid, name, desc, parsed, size in out_entries:
        emit_strategy(out, collection, bat, sid, name, desc, parsed, size)
    out.append("];")
    out.append("")
    out.append("/// All imported strategies, in registration order.")
    out.append("pub fn all() -> &'static [ImportedStrategy] {")
    out.append("    STRATEGIES")
    out.append("}")
    out.append("")
    out.append("/// Looks an imported strategy up by its id.")
    out.append("pub fn find(id: &str) -> Option<&'static ImportedStrategy> {")
    out.append("    STRATEGIES.iter().find(|s| s.id == id)")
    out.append("}")
    out.append("")
    out.append("/// Whether `id` belongs to an imported strategy (the")
    out.append("/// supervisor reports the split-tunnel mode as not applied")
    out.append("/// for these, like for the flagship: their argument lists")
    out.append("/// are fixed data, the Lua tunnel modes do not reshape them).")
    out.append("pub fn is_imported(id: &str) -> bool {")
    out.append("    find(id).is_some()")
    out.append("}")
    out.append("")
    out.append("/// Payload file for a blob name, mirroring the subset of")
    out.append("/// the collections' blobs.lua that these strategies use.")
    out.append("/// The files ship in the engine bin/ (upstream zapret2 /")
    out.append("/// Flowseal bin folder); registration is ours.")
    out.append("pub fn blob_file(name: &str) -> Option<&'static str> {")
    out.append("    Some(match name {")
    for k in sorted(blob_files):
        out.append(f"        {rust_str(k)} => {rust_str(blob_files[k])},")
    out.append("        _ => return None,")
    out.append("    })")
    out.append("}")
    out.append("")
    out.append("/// Blob names that are NOT file-backed and never registered")
    out.append("/// with --blob=name:@file: `ch_clone` is written at runtime")
    out.append("/// by `tls_client_hello_clone` (stock zapret-antidpi.lua),")
    out.append("/// with the chain's fallback blob if the clone fails;")
    out.append("/// `fake_default_tls` is built into the engine itself.")
    out.append("/// Test-only: the shape test consults it when checking blob")
    out.append("/// registration completeness.")
    out.append("#[cfg(test)]")
    out.append("pub const RUNTIME_BLOBS: &[&str] = &[")
    for k in sorted(RUNTIME_BLOBS):
        out.append(f"    {rust_str(k)},")
    out.append("];")
    out.append("")
    out.append("/// Whether `name` is a runtime-filled blob (see RUNTIME_BLOBS).")
    out.append("#[cfg(test)]")
    out.append("pub fn is_runtime_blob(name: &str) -> bool {")
    out.append("    RUNTIME_BLOBS.contains(&name)")
    out.append("}")
    out.append("")
    out.append("")

    with open(OUT, "w", encoding="utf-8") as f:
        f.write("\n".join(out))
    counts = {}
    for e in out_entries:
        counts[e[0]] = counts.get(e[0], 0) + 1
    print(f"wrote {OUT}: {counts}")


if __name__ == "__main__":
    sys.exit(main())
