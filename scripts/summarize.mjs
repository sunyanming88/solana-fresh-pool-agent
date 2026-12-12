// summarize.mjs — aggregate the agent's memos + raw context into
// data/dataset.json and data/summary.json. Pure aggregation, no new API calls.
import { readFileSync, writeFileSync, existsSync } from "node:fs";

const ROOT = new URL("..", import.meta.url).pathname;
const DATA = ROOT + "data/";
const read = (p, def) => (existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : def);

const memos = read(DATA + "memos.json", []);
const state = read(DATA + "state.json", { seen: {}, runs: [] });
const sol = read(DATA + "raw/sol-chart-30d.json", null);
const trending = read(DATA + "raw/trending-round-1.json", { pools: [] });
const global = read(DATA + "raw/global.json", null);

const median = (xs) => {
  const s = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!s.length) return null;
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const pct = (n, d) => (d ? Math.round((n / d) * 1000) / 10 : null);

const n = memos.length;
const byVerdict = { WATCH: 0, CAUTION: 0, AVOID: 0 };
for (const m of memos) byVerdict[m.verdict] = (byVerdict[m.verdict] ?? 0) + 1;
const reserves = memos.map((m) => m.evidence.reserve_usd);
const fdvs = memos.map((m) => m.evidence.fdv_usd);
const below1k = memos.filter((m) => m.evidence.reserve_usd != null && m.evidence.reserve_usd < 1000).length;
const down50 = memos.filter((m) => m.evidence.price_change_30m_pct != null && m.evidence.price_change_30m_pct <= -50).length;
const down25 = memos.filter((m) => m.evidence.price_change_30m_pct != null && m.evidence.price_change_30m_pct <= -25).length;
const dead = memos.filter((m) => m.flags.some((f) => f.includes("likely dead"))).length;
const noOhlcv = memos.filter((m) => m.flags.some((f) => f.includes("no OHLCV"))).length;
const pumpfun = memos.filter((m) => /pump/i.test(m.dex)).length;
const flagCounts = {};
for (const m of memos) for (const f of m.flags) flagCounts[f] = (flagCounts[f] ?? 0) + 1;

let deteriorated = 0, improved = 0;
for (const m of memos) {
  const h = m.verdict_history ?? [];
  if (h.length >= 2) {
    const rank = { WATCH: 2, CAUTION: 1, AVOID: 0 };
    if (rank[h[h.length - 1].verdict] < rank[h[0].verdict]) deteriorated++;
    if (rank[h[h.length - 1].verdict] > rank[h[0].verdict]) improved++;
  }
}

let sol30d = null;
if (sol?.prices?.length >= 2) {
  const first = sol.prices[0][1], last = sol.prices[sol.prices.length - 1][1];
  if (first > 0) sol30d = Math.round(((last - first) / first) * 1000) / 10;
}

const summary = {
  generated_at: new Date().toISOString(),
  agent: {
    name: "Solana Fresh-Pool Due-Diligence Agent",
    rounds: state.runs.length,
    runs: state.runs,
    pools_seen: Object.keys(state.seen).length,
  },
  pools_screened: n,
  verdicts: byVerdict,
  verdict_pct: { WATCH: pct(byVerdict.WATCH, n), CAUTION: pct(byVerdict.CAUTION, n), AVOID: pct(byVerdict.AVOID, n) },
  reserve: {
    median_usd: median(reserves) != null ? Math.round(median(reserves)) : null,
    below_1k: below1k, below_1k_pct: pct(below1k, n),
  },
  fdv: { median_usd: median(fdvs) != null ? Math.round(median(fdvs)) : null },
  price_action: {
    down_50_pct_plus: down50, down_50_pct_plus_pct: pct(down50, n),
    down_25_pct_plus: down25, down_25_pct_plus_pct: pct(down25, n),
  },
  dead_pools: { count: dead, pct: pct(dead, n) },
  no_ohlcv: { count: noOhlcv, pct: pct(noOhlcv, n) },
  pump_fun: { count: pumpfun, pct: pct(pumpfun, n) },
  flag_counts: flagCounts,
  round_to_round: { deteriorated, improved },
  market_context: {
    sol_30d_change_pct: sol30d,
    trending_pools_count: trending.pools?.length ?? 0,
    total_market_cap_usd: global?.data?.total_market_cap?.usd ?? null,
  },
  top_watch: memos.filter((m) => m.verdict === "WATCH").slice(0, 10),
  top_avoid: memos.filter((m) => m.verdict === "AVOID").slice(0, 10),
  top_caution: memos.filter((m) => m.verdict === "CAUTION").slice(0, 10),
};

const dataset = {
  generated_at: summary.generated_at,
  source: "CoinGecko API (onchain new_pools, pools, OHLCV, trending_pools, market_chart, global)",
  network: "solana",
  memos,
  summary,
};

writeFileSync(DATA + "dataset.json", JSON.stringify(dataset, null, 2));
writeFileSync(DATA + "summary.json", JSON.stringify(summary, null, 2));
console.log(`summarize done: ${n} memos — WATCH ${byVerdict.WATCH}, CAUTION ${byVerdict.CAUTION}, AVOID ${byVerdict.AVOID}`);
console.log(`  below $1k reserve: ${below1k} (${pct(below1k, n)}%), down 50%+: ${down50} (${pct(down50, n)}%), dead: ${dead} (${pct(dead, n)}%), pump.fun: ${pumpfun} (${pct(pumpfun, n)}%)`);
console.log(`  median reserve $${summary.reserve.median_usd}, median FDV $${summary.fdv.median_usd}, SOL 30d ${sol30d}%`);
console.log(`  round-to-round: deteriorated ${deteriorated}, improved ${improved}`);
