# Token Launch Radar — radar-5

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/emafajriana/token-radar-01-entry/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/emafajriana/token-radar-01-entry/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

An entry for the make.fun **token-radar-01** bounty. The program reads the sealed snapshot (758 DeFi protocols above the $50M TVL floor, as of 2026-11-14) and ranks the 198 protocols that record no token yet by the launch value a fitted model implies for each — with the model's whole evidence trail on the dashboard: every candidate tested and published, kept or dropped.

## What radar-5 changes

Radar-4 fitted log(market cap / TVL) on log TVL with a partial-pooling category offset layer, and published its search. This entry widens the search again — and keeps only what honestly wins under one stated adoption rule:

- **One adoption rule for the whole search.** A candidate replaces the current model only if it beats it on BOTH held-out tests (leave-one-out and walk-forward) by more than 0.0005, or beats leave-one-out by at least 0.004 while walk-forward slips by no more than 0.002. Fifty-five candidates were evaluated across seven stages; the full table ships in the dashboard's Evidence tab and in `board.json`.
- **A category slope layer.** Beside radar-4's category offsets, each category now also gets its own size slope, shrunk toward the global slope (shrinkage 64). It cleared the rule on both tests where radar-4's seven extra slope terms all failed.
- **An interaction that survived.** Chain count × size — a protocol spread over more chains prices differently at the same TVL — is the first extra term in three entries to clear both tests.
- **A least-absolute-deviation fit.** The tests score mean absolute error, so the final model is fitted to the median, not the mean: L1 (IRLS) beat the same model under least squares on both tests (in radar-4 the L1 twin of a simpler model lost walk-forward and was dropped; here it wins outright). Huber and ridge fits, the alternative log-market-cap target, board-categories-only training and target winsorisation were all tested and dropped on the numbers.
- **The adopted model scores 1.5436 / 1.4980** (leave-one-out / walk-forward, log-space MAE), against 1.5602 / 1.5062 for radar-4's model re-scored inside this program, 1.5959 / 1.5370 for the size-only model radar-3 shipped, and 1.7794 / 1.7601 for an intercept-only floor.
- **Recalibrated odds.** The cell model (category × age band × TVL band) is unchanged in form, but its raw probabilities are now passed through an isotonic recalibration fitted on the leave-one-out predictions. Six pipelines were scored by a second level of leave-one-out; isotonic won at **Brier 0.2092** against 0.2198 for the cell model alone and 0.2476 for the flat base rate. The adopted map is printed step by step — within each step, the recalibrated value is the step's own recorded token rate.
- **Peer comps in every detail view.** Each row names its three nearest live peers by size (same category preferred, set-aside categories excluded) with the multiples they actually trade at — recorded figures beside the fitted one.
- **A sensitivity panel.** The Evidence tab reprices the top 10 under a ±20% TVL shock with the same fitted model and recounts their ranks against the unshocked board.
- **Ranges that cover what they claim.** The printed range is a conformal 90% interval from the model's own leave-one-out residuals; its measured coverage is **91.4%** of the peers — and, printed this round, 90.6% among smaller peers and 92.2% among larger ones, so the claim holds at both sizes.
- **Farm plans with capital tiers.** Each row carries a seven-step plan priced from stated assumptions (0.15% expected capture × odds, 14 transactions on the first chain at per-chain gas, 4%/yr capital carry over 8 weeks, 9 hours), a net $/hour verdict, a minimum viable capital — and what the plan looks like at $500, $5,000 and $25,000 of capital.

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

The program checks its own invariants before writing (row count, rank sequence, monotone implied values, watchlist coverage, farm-step bounds, odds in (0, 1), ranges bracketing their implied values, peer comps referencing real peers at their recorded multiples, sensitivity ranks in range, integrity lanes summing to 758) and exits non-zero rather than hand in a board that fails them. Output: `board.json`, `data.js`, `dashboard/`, `screenshots/`, and `dossier.json` built with the kit's `buildDossier`.

## Layout

- `main.ts` — entry point: input/output resolution, self-checks, hand-in assembly.
- `lib/model.ts` — eligibility, the fitted value model and its selection protocol, the odds model with recalibration, conformal ranges, peer comps, the sensitivity panel, farm plans, board assembly.
- `dashboard/` — the board with its integrity strip, filters, sort, detail dialog, and the Evidence tab.
- `screenshots/` — the board, a protocol detail, and the evidence wall.
- `vendor/makefun-board.ts` — the kit's dossier builder, unmodified.

MIT — see `LICENSE`.
