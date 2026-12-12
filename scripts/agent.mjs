// agent.mjs — Solana Fresh-Pool Due-Diligence Agent.
// Autonomous loop: poll CoinGecko new_pools -> screen each pool ->
// score it against transparent rules -> write a due-diligence memo ->
// re-check it next round and update the verdict.
// Every figure in a memo comes from the CoinGecko API; nothing is invented.
// State is saved incrementally after every pool, so an interrupted run
// loses at most one pool.
// Usage: COINGECKO_API_KEY=... node scripts/agent.mjs [--rounds N] [--gap-min N]
//        [--round N] [--pool-cap N] [--sleep-ms N]
import { writeFileSync, mkdirSync, readFileSync, existsSync } from "node:fs";

const ROOT = new URL("..", import.meta.url).pathname;
const RAW = ROOT + "data/raw/";
const DATA = ROOT + "data/";
mkdirSync(RAW, { recursive: true });

const API_KEY = process.env.COINGECKO_API_KEY || "";
const IS_PRO_KEY = API_KEY.startsWith("CG-");
const BASE = IS_PRO_KEY
  ? "https://pro-api.coingecko.com/api/v3"
  : "https://api.coingecko.com/api/v3";

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? Number(args[i + 1]) : def;
};
const ROUNDS = opt("--rounds", 2);
const GAP_MIN = opt("--gap-min", 20);
const POOL_CAP = opt("--pool-cap", 60);
const NEW_CAP = opt("--new-cap", 20);
const SLEEP_MS = opt("--sleep-ms", 600);
const ONLY_ROUND = opt("--round", 0); // 0 = run all rounds

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nowISO = () => new Date().toISOString();
const log = (...m) => {
  const line = `[${nowISO()}] ${m.join(" ")}`;
  console.log(line);
  try {
    const p = DATA + "agent.log";
    const prev = existsSync(p) ? readFileSync(p, "utf8") : "";
    writeFileSync(p, prev + line + "\n");
  } catch {}
};

async function fetchJSON(path, tries = 4) {
  const url = BASE + path;
  const headers = { "User-Agent": "solana-dd-agent/1.0" };
  if (API_KEY) headers[IS_PRO_KEY ? "x-cg-pro-api-key" : "x-cg-demo-api-key"] = API_KEY;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(30000) });
      const text = await res.text();
      if (res.status === 429 || res.status >= 500) {
        log(`  ${path} -> ${res.status}, retry ${i + 1} in ${(i + 1) * 10}s`);
        await sleep((i + 1) * 10000);
        continue;
      }
      if (!res.ok) {
        log(`  ${path} -> HTTP ${res.status} (no retry)`);
        return null;
      }
      return JSON.parse(text);
    } catch (e) {
      log(`  ${path} -> ${e.name}, retry ${i + 1}`);
      await sleep((i + 1) * 5000);
    }
  }
  return null;
}

const save = (name, obj) => {
  writeFileSync(RAW + name, JSON.stringify(obj, null, 2));
};

// ---- scoring: transparent, rule-based, every input traceable to API data ----
function scorePool(detail, ohlcvList, nowMs) {
  const a = detail?.attributes ?? {};
  const reserve = Number(a.reserve_in_usd ?? NaN);
  const fdv = Number(a.fdv_usd ?? NaN);
  const mcap = Number(a.market_cap_usd ?? NaN);
  const tx24 = a.transactions?.h24 ?? {};
  const buys = Number(tx24.buys ?? 0);
  const sells = Number(tx24.sells ?? 0);
  const vol24 = Number(a.volume_usd?.h24 ?? tx24.volume_usd ?? NaN);
  const createdAt = a.pool_created_at ? Date.parse(a.pool_created_at) : NaN;
  const ageMin = Number.isFinite(createdAt) ? Math.max(0, (nowMs - createdAt) / 60000) : NaN;

  // OHLCV rows: [timestamp(sec), open, high, low, close, volume]
  const rows = Array.isArray(ohlcvList) ? ohlcvList : [];
  let change30m = NaN, maxDD = NaN, lastTradeMinAgo = NaN;
  if (rows.length >= 2) {
    const first = rows[0], last = rows[rows.length - 1];
    const open0 = Number(first[1]), closeN = Number(last[4]);
    if (open0 > 0) change30m = ((closeN - open0) / open0) * 100;
    let peak = -Infinity, dd = 0;
    for (const r of rows) {
      const c = Number(r[4]);
      if (c > peak) peak = c;
      if (peak > 0) dd = Math.min(dd, (c - peak) / peak);
    }
    maxDD = dd * 100;
    const lastTs = Number(last[0]) * 1000;
    if (Number.isFinite(lastTs)) lastTradeMinAgo = (nowMs - lastTs) / 60000;
  }

  const flags = [];
  if (Number.isFinite(reserve) && reserve < 1000) flags.push("reserve under $1k");
  else if (Number.isFinite(reserve) && reserve < 5000) flags.push("thin reserve $1k-$5k");
  if (Number.isFinite(change30m) && change30m <= -50) flags.push("down 50%+ in 30m");
  else if (Number.isFinite(change30m) && change30m <= -25) flags.push("down 25%+ in 30m");
  if (Number.isFinite(lastTradeMinAgo) && lastTradeMinAgo > 15) flags.push("no trade for 15m+ (likely dead)");
  if (sells > 10 && sells > buys * 3) flags.push("heavy selling (sells >> buys)");
  if (Number.isFinite(vol24) && vol24 < 100) flags.push("almost no 24h volume");
  if (Number.isFinite(ageMin) && ageMin < 5) flags.push("minutes old");
  if (!rows.length) flags.push("no OHLCV returned (price action unverified)");

  let score = 60;
  if (Number.isFinite(reserve)) {
    if (reserve >= 50000) score += 20;
    else if (reserve >= 10000) score += 15;
    else if (reserve >= 5000) score += 10;
    else if (reserve < 1000) score -= 20;
  }
  if (Number.isFinite(change30m)) {
    if (change30m >= 0) score += 10;
    else if (change30m <= -50) score -= 30;
    else if (change30m <= -25) score -= 15;
  }
  if (Number.isFinite(lastTradeMinAgo)) {
    if (lastTradeMinAgo <= 5) score += 5;
    else if (lastTradeMinAgo > 15) score -= 15;
  }
  if (sells > 10 && sells > buys * 3) score -= 10;
  if (Number.isFinite(vol24)) {
    if (vol24 >= 10000) score += 5;
    else if (vol24 < 100) score -= 10;
  }
  if (!rows.length) score = Math.min(score, 69); // unverified price action caps at CAUTION
  score = Math.max(0, Math.min(100, Math.round(score)));
  const verdict = score >= 70 ? "WATCH" : score >= 40 ? "CAUTION" : "AVOID";

  return {
    score, verdict, flags,
    evidence: {
      reserve_usd: Number.isFinite(reserve) ? reserve : null,
      fdv_usd: Number.isFinite(fdv) ? fdv : null,
      market_cap_usd: Number.isFinite(mcap) ? mcap : null,
      price_change_30m_pct: Number.isFinite(change30m) ? Math.round(change30m * 10) / 10 : null,
      max_drawdown_30m_pct: Number.isFinite(maxDD) ? Math.round(maxDD * 10) / 10 : null,
      last_trade_min_ago: Number.isFinite(lastTradeMinAgo) ? Math.round(lastTradeMinAgo * 10) / 10 : null,
      buys_24h: buys, sells_24h: sells,
      volume_24h_usd: Number.isFinite(vol24) ? vol24 : null,
      pool_age_min: Number.isFinite(ageMin) ? Math.round(ageMin * 10) / 10 : null,
      ohlcv_points: rows.length,
    },
  };
}

function narrative(m) {
  const e = m.evidence;
  const bits = [];
  bits.push(`reserve $${e.reserve_usd != null ? Math.round(e.reserve_usd).toLocaleString() : "n/a"}`);
  if (e.price_change_30m_pct != null) bits.push(`30m price ${e.price_change_30m_pct >= 0 ? "+" : ""}${e.price_change_30m_pct}%`);
  if (e.last_trade_min_ago != null) bits.push(`last trade ${e.last_trade_min_ago}m ago`);
  bits.push(`24h ${e.buys_24h} buys / ${e.sells_24h} sells`);
  const why = m.verdict === "WATCH"
    ? "Passes the screens: enough reserve, still trading, no red flags in the data."
    : m.verdict === "CAUTION"
      ? "Mixed signals: " + (m.flags.join("; ") || "borderline score") + "."
      : "Fails the screens: " + (m.flags.join("; ") || "low score") + ".";
  return `${m.token_symbol} (${m.dex}): ${bits.join(", ")}. ${why}`;
}

function tokenMeta(poolItem, included) {
  const baseId = poolItem?.relationships?.base_token?.data?.id ?? "";
  const found = (included ?? []).find((x) => x.id === baseId);
  // pool name is usually "SYMBOL / SOL" — parse the symbol from it as fallback
  const rawName = poolItem?.attributes?.name ?? "";
  const nameParts = rawName.split(" / ");
  return {
    name: found?.attributes?.name ?? rawName ?? "unknown",
    symbol: found?.attributes?.symbol ?? (nameParts.length > 1 ? nameParts[0] : "?"),
    address: found?.attributes?.address ?? baseId.replace(/^solana_/, "") ?? "",
  };
}

// ---- state (loaded, updated incrementally) ----
const statePath = DATA + "state.json";
let state = { seen: {}, runs: [] };
if (existsSync(statePath)) {
  try { state = JSON.parse(readFileSync(statePath, "utf8")); } catch {}
}
const memosPath = DATA + "memos.json";
let memos = [];
if (existsSync(memosPath)) {
  try { memos = JSON.parse(readFileSync(memosPath, "utf8")); } catch {}
}
const memoByAddr = new Map(memos.map((m) => [m.pool_address, m]));
const persist = () => {
  memos = [...memoByAddr.values()].sort((a, b) => b.score - a.score);
  writeFileSync(memosPath, JSON.stringify(memos, null, 2));
  writeFileSync(statePath, JSON.stringify(state, null, 2));
};

async function screenPool(poolItem, included, round, screened) {
  const addr = poolItem?.attributes?.address ?? poolItem?.id;
  const meta = tokenMeta(poolItem, included);
  const dex = poolItem?.relationships?.dex?.data?.id ?? "?";
  const nowMs = Date.now();
  const detail = await fetchJSON(`/onchain/networks/solana/pools/${addr}`);
  await sleep(SLEEP_MS);
  let ohlcvList = [];
  const ohlcv = await fetchJSON(`/onchain/networks/solana/pools/${addr}/ohlcv/minute?aggregate=1&limit=30`);
  await sleep(SLEEP_MS);
  const rawList = ohlcv?.data?.attributes?.ohlcv_list ?? ohlcv?.data ?? [];
  if (Array.isArray(rawList)) ohlcvList = rawList;
  const firstSeen = state.seen[addr] ?? nowISO();
  state.seen[addr] = firstSeen;
  const s = scorePool(detail?.data, ohlcvList, nowMs);
  const prev = memoByAddr.get(addr);
  const memo = {
    pool_address: addr,
    token_name: meta.name,
    token_symbol: meta.symbol,
    token_address: meta.address,
    dex,
    pool_created_at: detail?.data?.attributes?.pool_created_at ?? poolItem?.attributes?.pool_created_at ?? null,
    first_seen: firstSeen,
    last_checked: nowISO(),
    rounds_observed: (prev?.rounds_observed ?? 0) + 1,
    verdict: s.verdict,
    verdict_history: [...(prev?.verdict_history ?? []), { round, verdict: s.verdict, score: s.score, at: nowISO() }],
    score: s.score,
    flags: s.flags,
    evidence: s.evidence,
    narrative: "",
  };
  memo.narrative = narrative(memo);
  memoByAddr.set(addr, memo);
  persist(); // incremental: a kill loses at most one pool
  screened.push({ pool: addr, memo, detail: detail?.data ?? null, ohlcv: ohlcvList });
  save(`agent-round-${round}.json`, { fetched_at: screened[0]?.memo?.first_seen ?? nowISO(), round, pools: screened });
  return memo;
}

// ---- main loop ----
const roundsToRun = ONLY_ROUND ? [ONLY_ROUND] : Array.from({ length: ROUNDS }, (_, i) => i + 1);
for (const round of roundsToRun) {
  log(`\n=== agent round ${round}/${ROUNDS} ===`);
  const roundStart = nowISO();
  const fresh = [];
  let included = [];
  const pages = round === 1 ? [1, 2, 3, 4] : [1, 2];
  for (const page of pages) {
    const d = await fetchJSON(`/onchain/networks/solana/new_pools?page=${page}`);
    if (d?.data) fresh.push(...d.data);
    if (d?.included) included.push(...d.included);
    log(`  new_pools p${page}: ${d?.data?.length ?? "null"}`);
    await sleep(SLEEP_MS);
  }
  const uniq = [];
  const seenAddr = new Set();
  for (const p of fresh) {
    const addr = p?.attributes?.address ?? p?.id;
    if (addr && !seenAddr.has(addr)) { seenAddr.add(addr); uniq.push(p); }
  }
  let targets = [];
  if (round === 1) {
    targets = uniq.slice(0, POOL_CAP);
    log(`  screening ${targets.length} fresh pools (cap ${POOL_CAP})`);
  } else {
    const prevAddrs = [...memoByAddr.keys()];
    const newOnes = uniq.filter((p) => !memoByAddr.has(p?.attributes?.address ?? p?.id)).slice(0, NEW_CAP);
    log(`  re-checking ${prevAddrs.length} pools from round 1 + ${newOnes.length} new arrivals`);
    targets = [
      ...prevAddrs.map((addr) => ({ __recheck: addr })),
      ...newOnes,
    ];
  }

  const screened = [];
  for (const t of targets) {
    let item = t;
    if (t.__recheck) item = { attributes: { address: t.__recheck }, relationships: {} };
    try {
      const memo = await screenPool(item, included, round, screened);
      log(`  [${memo.verdict} ${memo.score}] ${memo.token_symbol} ${memo.pool_address.slice(0, 8)}… reserve $${memo.evidence.reserve_usd != null ? Math.round(memo.evidence.reserve_usd) : "n/a"} flags: ${memo.flags.join("; ") || "none"}`);
    } catch (e) {
      log(`  screen failed for ${item?.attributes?.address}: ${e.message}`);
    }
  }
  save(`agent-round-${round}.json`, { fetched_at: roundStart, round, pools: screened });

  if (round === 1) {
    const trend = await fetchJSON("/onchain/networks/solana/trending_pools");
    log(`  trending_pools: ${trend?.data?.length ?? "null"}`);
    save("trending-round-1.json", { fetched_at: nowISO(), pools: trend?.data ?? [] });
    await sleep(SLEEP_MS);
    const sol = await fetchJSON("/coins/solana/market_chart?vs_currency=usd&days=30");
    log(`  SOL market_chart 30d: ${sol?.prices?.length ?? "null"} points`);
    save("sol-chart-30d.json", { fetched_at: nowISO(), ...(sol ?? {}) });
    await sleep(SLEEP_MS);
    const g = await fetchJSON("/global");
    log(`  global: ${g ? "ok" : "null"}`);
    if (g) save("global.json", { fetched_at: nowISO(), ...g });
  }

  state.runs.push({ round, started_at: roundStart, finished_at: nowISO(), pools_screened: screened.length, memos_total: memoByAddr.size });
  persist();
  log(`  round ${round} done: ${screened.length} screened, ${memoByAddr.size} memos total`);

  if (!ONLY_ROUND && round < ROUNDS) {
    log(`  agent sleeping ${GAP_MIN} min until round ${round + 1} (autonomous loop)...`);
    await sleep(GAP_MIN * 60 * 1000);
  }
}

log("\nAgent run complete. Memos in data/memos.json. Run: node scripts/summarize.mjs");
