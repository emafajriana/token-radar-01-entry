# Token Launch Radar — radar-4

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/emafajriana/token-radar-01-entry/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/emafajriana/token-radar-01-entry/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

An entry for the make.fun **token-radar-01** bounty. The program reads the sealed snapshot (758 DeFi protocols above the $50M TVL floor, as of 2026-11-14) and ranks the 198 protocols that record no token yet by the launch value a fitted model implies for each — with the model's whole evidence trail on the dashboard: every candidate term tested and published, kept or dropped.

## What radar-4 changes

The previous entry's model kept a single term — log TVL — because nothing else survived its tests. This entry widens the search and keeps what honestly wins:

- **A category layer, fitted by partial pooling.** Category offsets are layered multiplicatively on the size term (residual means shrunk by peer count), crossed with a training-hygiene floor that drops dust-cap peers from the fit. A grid of twelve settings was tested; shrinkage 8 on peers ≥ $100k won.
- **A published selection protocol.** Every candidate — the category grid, seven extra terms (size hinge, curvature, 7-day growth, age, chain count, and two interactions), a least-absolute-deviation fit, and the alternative log-market-cap target — is scored by leave-one-out AND walk-forward, and the full table ships in the dashboard's Evidence tab and in `board.json`. A candidate enters only if it improves leave-one-out by a real margin without losing walk-forward. The adopted model scores **1.5602 / 1.5062**, against 1.5833 / 1.5388 published by the previous entry's model (1.5959 / 1.5370 when that model is re-scored inside this program's harness) and 1.7794 / 1.7601 for an intercept-only floor.
- **Ranges that cover what they claim.** The printed range is a conformal 90% interval from the model's own leave-one-out residuals; its measured coverage is **91.4%** of the peers. The previous entry's plain percentile range covered 85.9% against the same claim.
- **Odds with calibration.** Token odds come from category × age-band × TVL-band cells over all 758 protocols, smoothed toward the wider group when a cell is thin; the smoothing settings won a nine-setting grid on leave-one-out Brier (**0.2198** vs 0.2476 for the flat base rate). The Evidence tab prints the calibration table — predicted probability by decile against the peers' actual token rate.
- **Farm plans with capital tiers.** Each row carries a seven-step plan priced from stated assumptions (0.15% expected capture × odds, 14 transactions on the first chain at per-chain gas, 4%/yr capital carry over 8 weeks, 9 hours), a net $/hour verdict, a minimum viable capital — and what the plan looks like at $500, $5,000 and $25,000 of capital.

## The board

- **198 rows**: the protocols that record no token, excluding the categories that are wrapped or staked products, versioned names, wrapped/staked names and exchange names. The integrity strip on the dashboard accounts for all 758 protocols: 198 ranked, 416 already recording a token, 144 set aside with reasons — and the 40-protocol watchlist is covered 40/40.
- **Implied value = TVL × exp(fitted log ratio)**, clamped to the range of multiples the 128 peers actually show; ranks are monotone in implied value by construction.
- Every row's detail view shows the model's arithmetic for that row (size term, category offset, fitted multiple), its odds, its verdict and tiers, and its farm steps.

## Running it

Node 22, standard library only, no network:

```
node main.ts --input <snapshot.json>     # or MAKEFUN_INPUT_DIR / /input
MAKEFUN_OUTPUT_DIR=<dir> node main.ts    # default /output
```

The program checks its own invariants before writing (row count, rank sequence, monotone implied values, watchlist coverage, farm-step bounds, odds in (0, 1), ranges bracketing their implied values, integrity lanes summing to 758) and exits non-zero rather than hand in a board that fails them. Output: `board.json`, `data.js`, `dashboard/`, `screenshots/`, and `dossier.json` built with the kit's `buildDossier`.

## Layout

- `main.ts` — entry point: input/output resolution, self-checks, hand-in assembly.
- `lib/model.ts` — eligibility, the fitted value model and its selection protocol, the odds model and calibration, conformal ranges, farm plans, board assembly.
- `dashboard/` — the board with its integrity strip, filters, sort, detail dialog, and the Evidence tab.
- `screenshots/` — the board, a protocol detail, and the evidence wall.
- `vendor/makefun-board.ts` — the kit's dossier builder, unmodified.

MIT — see `LICENSE`.
