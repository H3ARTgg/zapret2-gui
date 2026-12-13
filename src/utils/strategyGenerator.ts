/**
 * Strategy generator for the ping tune's «Придумать стратегии» mode.
 *
 * Builds complete engine command lines from scratch for either core:
 * zapret1 (winws.exe, --dpi-desync-* syntax) or zapret2 (winws2.exe,
 * Lua desync chains). The randomness is constrained on purpose: every
 * function, option and value comes from strategies the community has
 * already run (Flowseal 1.10.4 for zapret1; Flowseal 2.0 and the kinlay0
 * collection for zapret2), so a generated line is always something the
 * engine accepts — only the combination is new. The section layout
 * follows Flowseal (QUIC, Discord voice, Discord media, YouTube, the
 * general domain lists), and the first section opens the profile list
 * itself: no empty leading profile (see merge_leading_empty_profile in
 * supervisor.rs for why that matters).
 *
 * Short strategies: a fewer-argument variant of both cores — one chain
 * link (or a fake with 1-3 repeats), no overlap, and a compact layout
 * where YouTube and the general lists share one TCP section (no separate
 * Discord media section). Fewer packets per handshake usually means a
 * lower ping; whether the DPI still lets it through is what the probe
 * finds out. «mixed» draws ~40% short ones, «short» only short ones.
 *
 * Payload files are named relative to the engine bin directory, like the
 * built-in presets; list paths go through %LISTS%, which parse_args_string
 * expands to the real lists directory.
 *
 * Pure module: the caller passes the RNG, so tests can seed it.
 */

export type GenCore = "zapret1" | "zapret2";
/** Which lengths to draw: a mix, or only short strategies. */
export type GenLength = "mixed" | "short";

export interface GeneratedStrategy {
  /** Stable id derived from the signature (gen1-/gen2- + hash). */
  id: string;
  /** Short display name. */
  name: string;
  /** Human summary of the techniques, for the description. */
  summary: string;
  engine: "winws" | "winws2";
  core: GenCore;
  /** Full command line (no executable), with %LISTS% placeholders. */
  commandLine: string;
  /** Hash of the command line: the uniqueness key. */
  signature: string;
  /** Short variant (compact layout, minimal chains). */
  short: boolean;
  /** Number of engine arguments: the length shown to the user. */
  argCount: number;
}

type GeneratedBody = Omit<GeneratedStrategy, "id" | "name" | "signature" | "argCount">;

export type Rng = () => number;

/** mulberry32: small, fast, seedable. */
export function createRng(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(rng: Rng, items: readonly T[]): T {
  return items[Math.floor(rng() * items.length)];
}

function chance(rng: Rng, p: number): boolean {
  return rng() < p;
}

/** FNV-1a 32-bit, hex. */
export function hashString(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

const L = (file: string) => `--hostlist="%LISTS%${file}"`;
const GENERAL_LISTS = [
  L("list-general.txt"),
  L("list-general-user.txt"),
  `--hostlist-exclude="%LISTS%list-exclude.txt"`,
  `--hostlist-exclude="%LISTS%list-exclude-user.txt"`,
  `--ipset-exclude="%LISTS%ipset-exclude.txt"`,
  `--ipset-exclude="%LISTS%ipset-exclude-user.txt"`,
];

/* ------------------------------------------------------------------ */
/* zapret2 (winws2, Lua)                                               */
/* ------------------------------------------------------------------ */

/** File-backed blobs (name -> bin file), all shipped in bin/. */
const Z2_BLOB_FILES: Record<string, string> = {
  tls_google: "tls_clienthello_www_google_com.bin",
  tls_google2: "tls_clienthello_www_google_com_2.bin",
  tls_google3: "tls_clienthello_www_google_com_3.bin",
  tls_sferum: "tls_clienthello_www_sferum_ru.bin",
  tls_4pda: "tls_clienthello_4pda_to.bin",
  tls_5ka: "tls_clienthello_5ka_ru.bin",
  tls_steam_chat: "tls_clienthello_steam_chat_com.bin",
  tls_teamspeak: "tls_clienthello_teamspeak_com.bin",
  stun: "stun.bin",
  stun2: "stun2.bin",
  quic_google: "quic_initial_www_google_com.bin",
  quic_google2: "quic_initial_www_google_com_2.bin",
  quic_google3: "quic_initial_www_google_com_3.bin",
  quic_4pda: "quic_initial_4pda_to.bin",
  ACTIVE_DISCORD: "ACTIVE_DISCORD_UDP.bin",
};
/** Inline blob, registered as --blob=zero4:0x00000000. */
const Z2_INLINE_BLOBS: Record<string, string> = { zero4: "0x00000000" };

const Z2_FAKE_BLOBS = [
  "tls_google",
  "tls_google2",
  "tls_google3",
  "tls_sferum",
  "tls_4pda",
  "tls_5ka",
  "tls_steam_chat",
  "tls_teamspeak",
  "stun",
  "stun2",
  "zero4",
  "fake_default_tls",
] as const;
const Z2_TLS_MODS = ["rnd,dupsid,sni=www.google.com", "rnd,dupsid", "rnd,padencap", "rnd,dupsid,sni=ya.ru"];
const Z2_SEQOVL_PATTERNS = ["tls_google", "tls_google2", "tls_google3", "tls_sferum", "tls_4pda", "stun2", "tls_teamspeak"];
const Z2_SEQOVL = ["1", "336", "480", "568", "600", "652", "661", "681", "717"];
const Z2_FOOLING = [
  "tcp_ts=-600000",
  "tcp_seq=-10000:tcp_ack=-66000",
  "tcp_seq=2:tcp_ack=-66000:tcp_ts_up:tcp_ts=-600000",
  "badsum",
  "tcp_md5",
];
const Z2_MULTISPLIT_POS = [
  "1",
  "2",
  "midsld",
  "1,midsld",
  "sniext+1",
  "sniext+1,midsld",
  "2,sld+2,midsld+2,endhost-3",
  "1,midsld-1,endhost-1",
  "host+1,endhost-1",
];
const Z2_MULTIDISORDER_POS = ["1,midsld", "2,midsld", "2", "sniext+1,midsld", "1,sld+2,midsld+2,endhost-3"];
const Z2_FAKEDSPLIT_POS = ["2", "1,sld+2,midsld-1", "1,sld+1,midsld+1"];
const Z2_HOSTS = ["www.google.com", "ya.ru", "max.ru", "mail.ru", "ozon.ru", "rutube.ru"];
const Z2_FAKE_REPEATS = ["4", "5", "6", "7", "8", "11"];
const Z2_QUIC_BLOBS = ["quic_google", "quic_google2", "quic_google3", "quic_4pda"];

interface Z2Chain {
  instances: string[];
  blobs: Set<string>;
  words: string[];
}

function z2Fake(rng: Rng, chain: Z2Chain, exclude?: string): void {
  let blob: string = pick(rng, Z2_FAKE_BLOBS);
  for (let i = 0; i < 4 && blob === exclude; i++) blob = pick(rng, Z2_FAKE_BLOBS);
  const parts = [`fake:blob=${blob}`];
  if (blob === "fake_default_tls") parts.push(`tls_mod=${pick(rng, Z2_TLS_MODS)}`);
  parts.push(pick(rng, Z2_FOOLING));
  parts.push(`repeats=${pick(rng, Z2_FAKE_REPEATS)}`);
  chain.instances.push(parts.join(":"));
  chain.blobs.add(blob);
  if (!chain.words.includes("фейк")) chain.words.push("фейк");
}

function z2Split(rng: Rng, chain: Z2Chain, kind: "multisplit" | "multidisorder"): void {
  const pos = pick(rng, kind === "multisplit" ? Z2_MULTISPLIT_POS : Z2_MULTIDISORDER_POS);
  const parts = [`${kind}:pos=${pos}`];
  // seqovl overlaps only make sense for multisplit in the pool.
  if (kind === "multisplit" && chance(rng, 0.6)) {
    const pattern = pick(rng, Z2_SEQOVL_PATTERNS);
    parts.push(`seqovl=${pick(rng, Z2_SEQOVL)}`, `seqovl_pattern=${pattern}`);
    chain.blobs.add(pattern);
  }
  chain.instances.push(parts.join(":"));
  chain.words.push(kind === "multisplit" ? "разрезание" : "беспорядок пакетов");
}

function z2HostFakeSplit(rng: Rng, chain: Z2Chain): void {
  const parts = [`hostfakesplit:host=${pick(rng, Z2_HOSTS)}`, "tcp_ts=-600000"];
  if (chance(rng, 0.5)) parts.push(`repeats=${pick(rng, ["4", "5", "8"])}`);
  if (chance(rng, 0.3)) parts.push("disorder_after");
  chain.instances.push(parts.join(":"));
  chain.words.push("хост-фейк");
}

function z2Chain(rng: Rng): Z2Chain {
  const chain: Z2Chain = { instances: [], blobs: new Set(), words: [] };
  const recipe = pick(rng, [
    "split",
    "fake+split",
    "fake+split",
    "fake+fake+split",
    "fake+disorder",
    "disorder",
    "hostfakesplit",
    "fake+hostfakesplit",
    "fakedsplit",
  ] as const);
  switch (recipe) {
    case "split":
      z2Split(rng, chain, "multisplit");
      break;
    case "fake+split":
      z2Fake(rng, chain);
      z2Split(rng, chain, "multisplit");
      break;
    case "fake+fake+split": {
      z2Fake(rng, chain);
      const first = [...chain.blobs][0];
      z2Fake(rng, chain, first);
      z2Split(rng, chain, "multisplit");
      break;
    }
    case "fake+disorder":
      z2Fake(rng, chain);
      z2Split(rng, chain, "multidisorder");
      break;
    case "disorder":
      z2Split(rng, chain, "multidisorder");
      break;
    case "fake+hostfakesplit":
      z2Fake(rng, chain);
      z2HostFakeSplit(rng, chain);
      break;
    case "hostfakesplit":
      z2HostFakeSplit(rng, chain);
      break;
    case "fakedsplit": {
      const parts = [
        `fakedsplit:pos=${pick(rng, Z2_FAKEDSPLIT_POS)}`,
        pick(rng, Z2_FOOLING),
        `repeats=${pick(rng, ["5", "6", "8"])}`,
      ];
      chain.instances.push(parts.join(":"));
      chain.words.push("разрезание с фейками");
      break;
    }
  }
  return chain;
}

/** Minimal chains: one link, or a fake with few repeats before a bare
 *  split. Same vocabulary as z2Chain, nothing optional added. */
function z2ShortChain(rng: Rng): Z2Chain {
  const chain: Z2Chain = { instances: [], blobs: new Set(), words: [] };
  const recipe = pick(rng, ["split", "split", "disorder", "fake", "fake+split", "hostfakesplit"] as const);
  const fake = () => {
    const blob = pick(rng, Z2_FAKE_BLOBS);
    const parts = [`fake:blob=${blob}`];
    if (blob === "fake_default_tls") parts.push(`tls_mod=${pick(rng, Z2_TLS_MODS)}`);
    parts.push(pick(rng, ["tcp_ts=-600000", "badsum", "tcp_md5"]), `repeats=${pick(rng, ["1", "2", "3"])}`);
    chain.instances.push(parts.join(":"));
    chain.blobs.add(blob);
    chain.words.push("фейк");
  };
  switch (recipe) {
    case "split":
      chain.instances.push(`multisplit:pos=${pick(rng, ["1", "2", "midsld", "sniext+1"])}`);
      chain.words.push("разрезание");
      break;
    case "disorder":
      chain.instances.push(`multidisorder:pos=${pick(rng, ["1,midsld", "2", "midsld"])}`);
      chain.words.push("беспорядок пакетов");
      break;
    case "fake":
      fake();
      break;
    case "fake+split":
      fake();
      chain.instances.push(`multisplit:pos=${pick(rng, ["1", "2", "midsld"])}`);
      chain.words.push("разрезание");
      break;
    case "hostfakesplit":
      chain.instances.push(`hostfakesplit:host=${pick(rng, Z2_HOSTS)}:tcp_ts=-600000`);
      chain.words.push("хост-фейк");
      break;
  }
  return chain;
}

function z2BlobArgs(blobs: Set<string>): string[] {
  const out: string[] = [];
  for (const b of [...blobs].sort()) {
    if (Z2_BLOB_FILES[b]) out.push(`--blob=${b}:@${Z2_BLOB_FILES[b]}`);
    else if (Z2_INLINE_BLOBS[b]) out.push(`--blob=${b}:${Z2_INLINE_BLOBS[b]}`);
    // fake_default_tls is built into the engine: nothing to register.
  }
  return out;
}

/** Compact zapret2 layout: one TCP section for YouTube + the general
 *  lists, QUIC, Discord voice. */
function generateZapret2Short(rng: Rng): GeneratedBody {
  const chain = z2ShortChain(rng);
  const quicBlob = pick(rng, Z2_QUIC_BLOBS);
  const args = [
    "--wf-tcp-out=80,443",
    "--wf-udp-out=443,19294-19344,50000-50100",
    "--lua-init=@zapret-lib.lua",
    "--lua-init=@zapret-antidpi.lua",
    ...z2BlobArgs(new Set([quicBlob, "ACTIVE_DISCORD", ...chain.blobs])),
    "--name=gen_tcp",
    "--filter-tcp=80,443",
    L("list-google.txt"),
    ...GENERAL_LISTS.slice(0, 4),
    "--payload=tls_client_hello,http_req",
    ...z2Desync(chain, false),
    "--new=gen_quic",
    "--filter-udp=443",
    L("list-google.txt"),
    ...GENERAL_LISTS.slice(0, 4),
    "--payload=quic_initial",
    `--lua-desync=fake:blob=${quicBlob}:repeats=${pick(rng, ["2", "4", "6"])}`,
    "--new=gen_discord_voice",
    "--filter-udp=19294-19344,50000-50100",
    "--filter-l7=discord,stun",
    "--payload=discord_ip_discovery,stun",
    "--lua-desync=fake:blob=ACTIVE_DISCORD:repeats=6",
  ];
  return {
    summary: `Короткая: ${chain.words.join(" + ")} для YouTube и сайтов одной секцией`,
    engine: "winws2",
    core: "zapret2",
    short: true,
    commandLine: args.join(" "),
  };
}

function z2Desync(chain: Z2Chain, ipIdZero: boolean): string[] {
  return chain.instances.map((i) => `--lua-desync=${i}${ipIdZero ? ":ip_id=zero" : ""}`);
}

function generateZapret2(rng: Rng): GeneratedBody {
  const yt = z2Chain(rng);
  const gen = z2Chain(rng);
  const ytIpId = chance(rng, 0.6);
  const quicBlob = pick(rng, Z2_QUIC_BLOBS);
  const quicRepeats = pick(rng, ["4", "6", "8", "11"]);

  const blobArgs = z2BlobArgs(new Set<string>([quicBlob, "ACTIVE_DISCORD", ...yt.blobs, ...gen.blobs]));

  const args = [
    "--wf-tcp-out=80,443,2053,2083,2087,2096,8443",
    "--wf-udp-out=443,19294-19344,50000-50100",
    "--lua-init=@zapret-lib.lua",
    "--lua-init=@zapret-antidpi.lua",
    ...blobArgs,
    "--name=gen_youtube",
    "--filter-tcp=443",
    L("list-google.txt"),
    "--payload=tls_client_hello",
    ...z2Desync(yt, ytIpId),
    "--new=gen_discord_media",
    "--filter-tcp=2053,2083,2087,2096,8443",
    "--hostlist-domains=discord.media",
    "--payload=tls_client_hello",
    ...z2Desync(gen, false),
    "--new=gen_domain_tls",
    "--filter-tcp=80,443",
    ...GENERAL_LISTS,
    "--payload=tls_client_hello,http_req",
    ...z2Desync(gen, false),
    "--new=gen_domain_quic",
    "--filter-udp=443",
    ...GENERAL_LISTS,
    "--payload=quic_initial",
    `--lua-desync=fake:blob=${quicBlob}:repeats=${quicRepeats}`,
    "--new=gen_discord_voice",
    "--filter-udp=19294-19344,50000-50100",
    "--filter-l7=discord,stun",
    "--payload=discord_ip_discovery,stun",
    "--lua-desync=fake:blob=ACTIVE_DISCORD:repeats=6",
  ];
  return {
    summary: `YouTube: ${yt.words.join(" + ")}; остальные сайты: ${gen.words.join(" + ")}`,
    engine: "winws2",
    core: "zapret2",
    short: false,
    commandLine: args.join(" "),
  };
}

/* ------------------------------------------------------------------ */
/* zapret1 (winws, --dpi-desync)                                       */
/* ------------------------------------------------------------------ */

const Z1_FAKE_TLS = [
  "tls_clienthello_www_google_com.bin",
  "tls_clienthello_www_google_com_2.bin",
  "tls_clienthello_www_sferum_ru.bin",
  "tls_clienthello_4pda_to.bin",
  "tls_clienthello_sochi_park.bin",
  "stun.bin",
  "stun2.bin",
  "0x00000000",
];
const Z1_TLS_MODS = ["rnd,dupsid,sni=www.google.com", "rnd,dupsid,sni=ya.ru", "none"];
const Z1_SEQOVL_PATTERNS = [
  "tls_clienthello_www_google_com.bin",
  "tls_clienthello_www_sferum_ru.bin",
  "tls_clienthello_4pda_to.bin",
  "stun2.bin",
];
const Z1_SEQOVL = ["480", "568", "652", "664", "679", "681"];
const Z1_SPLIT_POS = ["1", "2", "midsld", "1,midsld", "2,sniext+1", "sniext+1"];
const Z1_FOOLING = ["ts", "badseq", "md5sig", "ts,md5sig", "badsum"];
const Z1_REPEATS = ["4", "6", "8", "10", "11", "12"];
const Z1_MODES = [
  "multisplit",
  "multidisorder",
  "fake,multisplit",
  "fake,multisplit",
  "fake,multidisorder",
  "fake,fakedsplit",
  "fakedsplit",
  "hostfakesplit",
  "fake,hostfakesplit",
] as const;
const Z1_HOSTFAKE_MODS = [
  "host=www.google.com",
  "host=www.google.com,altorder=1",
  "host=ya.ru,altorder=1",
  "host=ozon.ru",
  "host=mail.ru,altorder=1",
];

interface Z1Chain {
  args: string[];
  words: string[];
}

function z1Chain(rng: Rng, http: boolean): Z1Chain {
  const mode = pick(rng, Z1_MODES);
  const args = [`--dpi-desync=${mode}`];
  const words: string[] = [];
  const hasFake = mode.startsWith("fake,") || mode === "fakedsplit" || mode === "hostfakesplit";
  if (mode.includes("multisplit") || mode.includes("multidisorder") || mode.includes("fakedsplit")) {
    args.push(`--dpi-desync-split-pos=${pick(rng, Z1_SPLIT_POS)}`);
  }
  if (mode.includes("multisplit") && chance(rng, 0.6)) {
    args.push(
      `--dpi-desync-split-seqovl=${pick(rng, Z1_SEQOVL)}`,
      `--dpi-desync-split-seqovl-pattern=${pick(rng, Z1_SEQOVL_PATTERNS)}`
    );
  }
  if (mode.includes("fakedsplit") && chance(rng, 0.5)) {
    args.push("--dpi-desync-fakedsplit-pattern=0x00");
  }
  if (mode.includes("hostfakesplit")) {
    args.push(`--dpi-desync-hostfakesplit-mod=${pick(rng, Z1_HOSTFAKE_MODS)}`);
  }
  if (hasFake) {
    const fooling = pick(rng, Z1_FOOLING);
    args.push(`--dpi-desync-fooling=${fooling}`);
    if (fooling.includes("badseq") && chance(rng, 0.5)) {
      args.push(`--dpi-desync-badseq-increment=${pick(rng, ["2", "1000", "10000000"])}`);
    }
    args.push(`--dpi-desync-repeats=${pick(rng, Z1_REPEATS)}`);
  }
  if (mode.startsWith("fake,")) {
    const tls = pick(rng, Z1_FAKE_TLS);
    args.push(`--dpi-desync-fake-tls=${tls}`);
    // tls-mod rewrites a real ClientHello: never on raw/STUN payloads.
    if (tls.startsWith("tls_clienthello") && chance(rng, 0.5)) {
      args.push(`--dpi-desync-fake-tls-mod=${pick(rng, Z1_TLS_MODS)}`);
    }
    if (http) args.push("--dpi-desync-fake-http=tls_clienthello_www_sferum_ru.bin");
    words.push("фейк");
  }
  if (mode.includes("multisplit")) words.push("разрезание");
  if (mode.includes("multidisorder")) words.push("беспорядок пакетов");
  if (mode.includes("fakedsplit")) words.push("разрезание с фейками");
  if (mode.includes("hostfakesplit")) words.push("хост-фейк");
  return { args, words };
}

/** Minimal zapret1 chain: one mode, no overlap, 1-3 fake repeats. */
function z1ShortChain(rng: Rng): Z1Chain {
  const mode = pick(rng, ["multisplit", "multisplit", "multidisorder", "fake", "fake,multisplit", "hostfakesplit"] as const);
  const args = [`--dpi-desync=${mode}`];
  const words: string[] = [];
  if (mode.includes("multisplit") || mode.includes("multidisorder")) {
    args.push(`--dpi-desync-split-pos=${pick(rng, ["1", "2", "midsld", "1,midsld"])}`);
  }
  if (mode.includes("hostfakesplit")) {
    args.push(`--dpi-desync-hostfakesplit-mod=${pick(rng, Z1_HOSTFAKE_MODS)}`);
  }
  if (mode.startsWith("fake") || mode === "hostfakesplit") {
    args.push(`--dpi-desync-fooling=${pick(rng, ["ts", "md5sig", "badsum"])}`);
    args.push(`--dpi-desync-repeats=${pick(rng, ["1", "2", "3"])}`);
  }
  if (mode.startsWith("fake")) {
    args.push(`--dpi-desync-fake-tls=${pick(rng, Z1_FAKE_TLS)}`);
    words.push("фейк");
  }
  if (mode.includes("multisplit")) words.push("разрезание");
  if (mode.includes("multidisorder")) words.push("беспорядок пакетов");
  if (mode.includes("hostfakesplit")) words.push("хост-фейк");
  return { args, words };
}

/** Compact zapret1 layout: one TCP section for YouTube + the general
 *  lists, QUIC, Discord voice. */
function generateZapret1Short(rng: Rng): GeneratedBody {
  const chain = z1ShortChain(rng);
  const lists = [L("list-google.txt"), ...GENERAL_LISTS.slice(0, 4)];
  const args = [
    "--wf-tcp=80,443",
    "--wf-udp=443,19294-19344,50000-50100",
    "--filter-tcp=80,443",
    ...lists,
    ...chain.args,
    "--new",
    "--filter-udp=443",
    ...lists,
    "--dpi-desync=fake",
    `--dpi-desync-repeats=${pick(rng, ["2", "4", "6"])}`,
    "--dpi-desync-fake-quic=quic_initial_www_google_com.bin",
    "--new",
    "--filter-udp=19294-19344,50000-50100",
    "--filter-l7=discord,stun",
    "--dpi-desync=fake",
    "--dpi-desync-fake-discord=ACTIVE_DISCORD_UDP.bin",
    "--dpi-desync-fake-stun=ACTIVE_DISCORD_UDP.bin",
    "--dpi-desync-repeats=6",
  ];
  return {
    summary: `Короткая: ${chain.words.join(" + ")} для YouTube и сайтов одной секцией`,
    engine: "winws",
    core: "zapret1",
    short: true,
    commandLine: args.join(" "),
  };
}

function generateZapret1(rng: Rng): GeneratedBody {
  const yt = z1Chain(rng, false);
  const gen = z1Chain(rng, true);
  const quicRepeats = pick(rng, ["6", "8", "11"]);
  const args = [
    "--wf-tcp=80,443,2053,2083,2087,2096,8443",
    "--wf-udp=443,19294-19344,50000-50100",
    "--filter-tcp=443",
    L("list-google.txt"),
    ...(chance(rng, 0.6) ? ["--ip-id=zero"] : []),
    ...yt.args,
    "--new",
    "--filter-tcp=2053,2083,2087,2096,8443",
    "--hostlist-domains=discord.media",
    ...gen.args.filter((a) => !a.startsWith("--dpi-desync-fake-http")),
    "--new",
    "--filter-tcp=80,443",
    ...GENERAL_LISTS,
    ...gen.args,
    "--new",
    "--filter-udp=443",
    ...GENERAL_LISTS,
    "--dpi-desync=fake",
    `--dpi-desync-repeats=${quicRepeats}`,
    "--dpi-desync-fake-quic=quic_initial_www_google_com.bin",
    "--new",
    "--filter-udp=19294-19344,50000-50100",
    "--filter-l7=discord,stun",
    "--dpi-desync=fake",
    "--dpi-desync-fake-discord=ACTIVE_DISCORD_UDP.bin",
    "--dpi-desync-fake-stun=ACTIVE_DISCORD_UDP.bin",
    "--dpi-desync-repeats=6",
  ];
  return {
    summary: `YouTube: ${yt.words.join(" + ")}; остальные сайты: ${gen.words.join(" + ")}`,
    engine: "winws",
    core: "zapret1",
    short: false,
    commandLine: args.join(" "),
  };
}

/* ------------------------------------------------------------------ */

/** Share of short strategies in «mixed» mode. */
const SHORT_SHARE = 0.4;

/** Engine argument count of a generated command line. Generated lines
 *  never put spaces inside an argument (list paths are %LISTS%
 *  placeholders until parse_args_string expands them). */
export function countArgs(commandLine: string): number {
  return commandLine.split(" ").filter(Boolean).length;
}

export function generateStrategy(
  core: GenCore,
  rng: Rng,
  length: GenLength = "mixed"
): GeneratedStrategy {
  const short = length === "short" || chance(rng, SHORT_SHARE);
  const body =
    core === "zapret2"
      ? short
        ? generateZapret2Short(rng)
        : generateZapret2(rng)
      : short
        ? generateZapret1Short(rng)
        : generateZapret1(rng);
  const signature = hashString(`${core}|${body.commandLine}`);
  const prefix = core === "zapret2" ? "gen2" : "gen1";
  return {
    ...body,
    id: `${prefix}-${signature}`,
    name: `Придуманная ${core} #${signature.slice(0, 6)}${short ? " · короткая" : ""}`,
    signature,
    argCount: countArgs(body.commandLine),
  };
}

/**
 * Next strategy whose signature is not in `seen` (which it then joins).
 * Null when `maxAttempts` draws in a row were all repeats — the space
 * is huge, so that only happens with a broken RNG.
 */
export function generateUnique(
  core: GenCore,
  rng: Rng,
  seen: Set<string>,
  length: GenLength = "mixed",
  maxAttempts = 500
): GeneratedStrategy | null {
  for (let i = 0; i < maxAttempts; i++) {
    const s = generateStrategy(core, rng, length);
    if (!seen.has(s.signature)) {
      seen.add(s.signature);
      return s;
    }
  }
  return null;
}

/* Persistent memory of every strategy already generated, so later runs
 * never offer the same line again. Best effort: storage can be missing
 * or full, and then only this run is deduplicated. */
const SEEN_KEY = "zapret2_generated_signatures";
const SEEN_CAP = 20000;

export function loadSeenSignatures(): Set<string> {
  try {
    const raw = localStorage.getItem(SEEN_KEY);
    const list = raw ? (JSON.parse(raw) as unknown) : [];
    return new Set(Array.isArray(list) ? list.filter((x): x is string => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}

export function saveSeenSignatures(seen: Set<string>): void {
  try {
    const list = [...seen];
    localStorage.setItem(SEEN_KEY, JSON.stringify(list.slice(Math.max(0, list.length - SEEN_CAP))));
  } catch {
    // Storage unavailable: dedupe stays per run.
  }
}
