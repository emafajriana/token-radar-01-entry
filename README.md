# Token Launch Radar — radar-3

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/emafajriana/token-radar-01-entry/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/emafajriana/token-radar-01-entry/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token-launch radar built for the make.fun token-radar-01 bounty. The
program reads a sealed snapshot of the DefiLlama protocol index (758
protocols, 40 on the watchlist) and writes a dashboard that ranks the
protocols recording no token yet by what their launch would be worth,
each with token odds, a prediction range and a costed plan to farm it.

## The model

- **Fitted, not hand-tuned.** log(market cap / TVL) is fitted by least
  squares on the protocols whose token already trades, over a
  per-category base. Candidate terms (log TVL, 7-day growth, log age,
  log chain count) are kept only when each improves BOTH a
  leave-one-out test and a walk-forward test; the dashboard publishes
  the keep/drop table with both numbers for every term.
- **Token odds** come from the peers' record: the share of look-alike
  protocols (category × age band × TVL band, smoothed toward the wider
  group) that already record a token, validated with a leave-one-out
  Brier score against the flat base rate. Both scores are printed.
- **Ranges admit their error.** Each row carries a 90% prediction
  range from the model's own leave-one-out residuals, and the
  dashboard prints how often a live peer's actual market cap fell
  inside the range printed for it.
- **Farm verdicts** price each plan in net dollars per hour and name a
  minimum viable capital, from stated assumptions: a 0.15% expected
  capture of launch value for an early qualifying farmer, gas priced
  per chain, capital at 4% a year over an 8-week campaign.
- **Integrity.** All 758 protocols are accounted for in named lanes
  (ranked / already has a token / set aside, with reasons), and the
  board carries a sha256 checksum the program recomputes every run.

## How it runs

From the repository root, with Node 22:

```
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json>
```

The program reads the snapshot (by default `/input/snapshot.json`, or
the file or directory given with `--input`, or `$MAKEFUN_INPUT_DIR`)
and writes into the output directory (`/output` in the grader,
`$MAKEFUN_OUTPUT_DIR` outside it):

- `board.json` — the ranked board plus the evidence the page prints
- `data.js` — the dashboard dataset as `window.RADAR`, no fetch
- `dashboard/` — the static page (board, filters, detail view, evidence)
- `screenshots/` — the three screenshots of the page
- `dossier.json` — written last, from `buildDossier` in
  `vendor/makefun-board.ts`

## Layout

- `main.ts` — the program: input/output handling, self-checks, writes
- `lib/model.ts` — eligibility, the fitted model, odds, ranges, plans
- `dashboard/` — `index.html`, `app.css`, `app.js`
- `vendor/makefun-board.ts` — the kit's dossier library, unchanged
- `screenshots/` — board, detail view, evidence view at 1440×900

MIT licensed.
