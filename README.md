# Solana Fresh-Pool Due-Diligence Agent

An autonomous agent for the CoinGecko Long Tail hackathon (AI Agents track).
It polls CoinGecko for brand-new Solana pools, screens each one against
transparent rules, and writes a due-diligence memo — then re-checks every
pool 20 minutes later and updates its verdict. Every number in every memo is
traceable to CoinGecko API data; nothing is invented.

Live demo: open `index.html` (self-contained dashboard, also the Pages link
in the submission). Video: `screenshots/demo.mp4`.

## Results (2026-12-10, 2 rounds, ~22 min apart)

- **90 pools screened, 90 memos written** (70 in round 1, +20 new arrivals in round 2; all 70 round-1 pools re-checked).
- **Verdicts:** WATCH 8 (8.9%), CAUTION 53 (58.9%), AVOID 29 (32.2%).
- **37.8% of pools (34/90) sit below $1k reserve**; median reserve is only $1,350.
- **48.9% (44/90) look dead** — no trade for 15+ minutes.
- **Only 1 pool (1.1%) fell 50%+ in 30 minutes**; 3 (3.3%) fell 25%+.
- **17.8% (16/90) are pump.fun pools.**
- **Round to round: 30 pools deteriorated, only 1 improved** — fresh pools decay fast.
- Market context: SOL −28.9% over 30 days.

Full numbers in `data/summary.json` and on the dashboard.

## How it works

```
poll new_pools -> screen (pool detail + 30m OHLCV) -> score -> memo -> re-check next round
```

- `scripts/agent.mjs` — the agent loop. Two rounds, 20 minutes apart by
  default (`--rounds N --gap-min N`). Keeps state in `data/state.json` so a
  pool seen in round 1 is re-scored in round 2 instead of being forgotten.
- `scripts/summarize.mjs` — aggregates memos into `data/dataset.json` and
  `data/summary.json`.
- `scripts/build.mjs` — renders `template.html` + dataset into `index.html`.
- `scripts/shots.py` / `scripts/video.py` — screenshots (1440×900) and the
  demo video via headless Chromium.

Scoring rules (all inputs from the API): start at 60. Reserve ≥ $50k +20,
≥ $10k +15, ≥ $5k +10, < $1k −20. 30-min price ≥ 0% +10, −25%…−50% −15,
≤ −50% −30. Last trade ≤ 5 min +5, > 15 min −15. Sells > 3× buys −10.
24h volume ≥ $10k +5, < $100 −10. No OHLCV returned caps the score at
CAUTION. Verdicts: ≥ 70 WATCH, 40–69 CAUTION, < 40 AVOID.

## Setup

```bash
cp .env.example .env   # then put your key in .env (never commit it)
# or export it directly:
export COINGECKO_API_KEY=CG-...
node scripts/agent.mjs            # 2 rounds, 20 min apart
node scripts/summarize.mjs
node scripts/build.mjs
# screenshots / video (needs the venv python + Chrome for Testing):
/tmp/shot-venv/bin/python scripts/shots.py
/tmp/shot-venv/bin/python scripts/video.py
```

Without a key the agent still runs against the free/demo tier
(`https://api.coingecko.com/api/v3`, `x-cg-demo-api-key`), with fewer
`new_pools` pages. With a pro key (`CG-…`) it uses
`https://pro-api.coingecko.com/api/v3` with `x-cg-pro-api-key`.

## How CoinGecko API is used

- `onchain/networks/solana/new_pools` — discovery of fresh Solana pools.
- `onchain/networks/solana/pools/{address}` — reserve, FDV, market cap,
  transactions (buys/sells), volume, pool creation time.
- `onchain/networks/solana/pools/{address}/ohlcv/minute` — 30 minutes of
  1-minute candles for price action, drawdown and trade recency.
- `onchain/networks/solana/trending_pools` and `coins/solana/market_chart`
  — market context for the dashboard.

Data: CoinGecko API.

## How Solana is used

Every pool the agent screens is an onchain Solana pool (CoinGecko network
id `solana`). Token mint addresses are Solana addresses; each memo links to
the pool on Solscan so a reader can verify the onchain state. The agent
researches and reports — it does not trade, hold a wallet, or move funds.

## Files

- `index.html` — self-contained dashboard (the demo)
- `template.html` — dashboard template
- `scripts/` — agent, summarize, build, shots, video
- `data/dataset.json`, `data/summary.json` — memos + aggregates
- `data/raw/` — raw API responses per round
- `data/memos.json`, `data/state.json` — memos + agent state
- `screenshots/` — 3 screenshots + `demo.mp4`

## Attribution

Data: CoinGecko API. Built 2026-12-10 for the CoinGecko Long Tail
hackathon, AI Agents track. Memos are research output, not investment
advice — fresh pools change fast and past price action does not predict
what happens next.
