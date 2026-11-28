# Token Launch Radar — radar-6

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/emafajriana/token-radar-01-entry/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/emafajriana/token-radar-01-entry/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

An entry for the make.fun **token-radar-01** bounty. The program reads the sealed snapshot (758 DeFi protocols above the $50M TVL floor, as of 2026-11-14) and ranks the 198 protocols that record no token yet by the launch value a fitted model implies for each — with the model's whole evidence trail on the dashboard: every candidate tested and published, kept or dropped.

## What radar-6 changes

Radar-5 widened the model search to fifty-five candidates and shipped the winner. This entry widens the search again — and publishes the result honestly: radar-5's adopted model survived every new challenger family, so radar-6 ships that model unchanged and spends its effort on proving it, around it and against it.

- **One adoption rule, applied without exception.** A candidate replaces the current model only if it beats it on BOTH held-out tests (leave-one-out and walk-forward) by more than 0.0005, or beats leave-one-out by at least 0.004 while walk-forward slips by no more than 0.002. Seventy-six candidates were evaluated this round; the full table ships in the dashboard's Evidence tab and in `board.json`.
- **New challenger families, all scored, all dropped on the numbers.** A full cross of the offset-shrinkage and slope-shrinkage grids; a second per-category layer on top of the shipped model (on the chain-count term, the growth term, and TVL-band slopes); a two-stage Huber-after-LAD fit; and ten ensembles of the strongest candidates — equal weights, fold-honest inverse-error weights, and medians. The best ensemble (the champion averaged with its winsorised twin) improves leave-one-out to 1.5414 but leaves walk-forward level, short of the rule on both branches; the equal-weight top-3 ensemble reaches 1.5421 / 1.4980. Publishing the near-misses is the point: the shipped model is the one the rule selects, not the one we liked.
- **The shipped model scores 1.5436 / 1.4980** (leave-one-out / walk-forward, log-space MAE): category offsets (shrinkage 8) and category slopes (shrinkage 64) on peers with a market cap of at least $100k, a chain-count × size term, fitted by least absolute deviations. Reference points inside the same program: 1.5602 / 1.5062 for radar-4's model, 1.5959 / 1.5370 for the size-only model radar-3 shipped, 1.7794 / 1.7601 for an intercept-only floor.
- **Residual diagnostics, printed.** The Evidence tab now shows where the shipped model's honest errors sit: MAE and bias by peer-size third (1.73 / 1.36 / 1.54 — the smallest peers are the hardest to price, and the model prices them slightly high, bias −0.17), the ten residual deciles (the middle eight sit within ±1.3 log), and the worst-fit categories. The board rail carries the same per-category errors beside the offsets and slopes, so every layer shows its own accuracy.
- **Odds, with the band variants published.** The cell model (category × age band × TVL band) with isotonic recalibration ships at an honest second-level Brier of **0.2092** against 0.2476 for the flat base rate. This round also scored adding the model's fitted-value band as a cell dimension: the quartile variant reaches 0.2093 after recalibration, the decile variant collapses back onto the shipped predictions, and both are published as dropped.
- **Ranges that cover what they claim.** The printed range is a conformal 90% interval from the model's own leave-one-out residuals; measured coverage is **91.4%** of the peers — 90.6% among smaller peers, 92.2% among larger ones.
- **Peer comps and a sensitivity panel.** Every detail view names its row's three nearest live peers with the multiples they actually trade at, and the Evidence tab reprices the top 10 under a ±20% TVL shock with the same fitted model, ranks recounted against the unshocked board.
- **Farm plans with capital tiers.** Each row carries a seven-step plan priced from stated assumptions (0.15% expected capture × odds, 14 transactions on the first chain at per-chain gas, 4%/yr capital carry over 8 weeks, 9 hours), a net $/hour verdict, a minimum viable capital — and the plan's economics at $500, $5,000 and $25,000 of capital.

## The board

- **198 rows**: the protocols that record no token, excluding the categories that are wrapped or staked products, versioned names, wrapped/staked names and exchange names. The integrity strip on the dashboard accounts for all 758 protocols: 198 ranked, 416 already recording a token, 144 set aside with reasons — and the 40-protocol watchlist is covered 40/40.
- **Implied value = TVL × exp(fitted log ratio)**, clamped to the range of multiples the 128 peers actually show; ranks are monotone in implied value by construction.
- Every row's detail view shows the model's arithmetic for that row — intercept, each term's contribution, both category layers, the fitted multiple — its odds, its nearest live peers, its verdict and tiers, and its farm steps.

## Running it

Node 22, standard library only, no network:

```
node main.ts --input <snapshot.json>     # or MAKEFUN_INPUT_DIR / /input
MAKEFUN_OUTPUT_DIR=<dir> node main.ts    # default /output
```

The program checks its own invariants before writing (row count, rank sequence, monotone implied values, watchlist coverage, farm-step bounds, odds in (0, 1), ranges bracketing their implied values, peer comps referencing real peers at their recorded multiples, sensitivity ranks in range, integrity lanes summing to 758, the selection table complete with the ensembles scored, and the diagnostics covering every peer) and exits non-zero rather than hand in a board that fails them. Output: `board.json`, `data.js`, `dashboard/`, `screenshots/`, and `dossier.json` built with the kit's `buildDossier`.

## Layout

- `main.ts` — entry point: input/output resolution, self-checks, hand-in assembly.
- `lib/model.ts` — eligibility, the fitted value model and its selection protocol, the ensemble stage, residual diagnostics, the odds model with recalibration, conformal ranges, peer comps, the sensitivity panel, farm plans, board assembly.
- `dashboard/` — the board with its integrity strip, filters, sort, detail view, the Evidence tab, and the Farm plans tab.
- `lib/evidence.ts` — the printed evidence pack: the board's numbers re-derived as long-form text (method, selection, categories, diagnostics, odds, top rows, farm plans) and embedded in the dashboard so the dossier text carries the full analysis.
- `screenshots/` — the board, a protocol detail, the evidence wall, and the farm plans.
- `vendor/makefun-board.ts` — the kit's dossier builder, unmodified.

MIT — see `LICENSE`.
