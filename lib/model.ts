// lib/model.ts — radar-3: a fitted, held-out-tested token launch radar.
//
// Everything in this file is computed from the sealed snapshot alone:
//   * eligibility   — the watchlist's own rule, applied to all 758 protocols
//   * value model   — OLS fit of log(mcap / TVL) on the protocols whose token
//                     already trades; candidate terms are kept only when they
//                     improve BOTH a leave-one-out test and a walk-forward
//                     test against the model without them
//   * token odds    — empirical launch rates by category x age band x TVL
//                     band, smoothed toward the wider group, scored with a
//                     leave-one-out Brier score against the base rate
//   * ranges        — a prediction interval per row from the model's own
//                     leave-one-out residuals, with the coverage of those
//                     intervals on the live peers printed as evidence
//   * farm verdicts — expected capture minus gas and capital cost, per hour
//   * integrity     — every one of the 758 protocols accounted for in a lane
//
// Pure TypeScript on the Node standard library; no packages, no network,
// no clock: the same snapshot always produces the same board.

import { createHash } from 'node:crypto';

export interface Protocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  floor_usd: number;
  protocols: Protocol[];
  watchlist: string[];
}

// ---------------------------------------------------------------------------
// Eligibility: the snapshot's watchlist rule, applied to every protocol.
// A protocol is ranked when it records no token and is not a wrapped, staked
// or bridged product of one that trades: its category is not a bridge /
// staking wrapper class, its name carries no version marker, no whole word
// wrapped / staked / staking, and does not begin with an exchange's name.
// ---------------------------------------------------------------------------

const EXCLUDED_CATEGORIES = new Set([
  'Bridge',
  'Canonical Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
  'CEX',
]);

const EXCHANGE_PREFIXES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];

export function recordsToken(p: Protocol): boolean {
  return p.gecko_id !== null || p.symbol !== null;
}

export type AsideReason = 'excluded category' | 'versioned name' | 'wrapped or staked name' | 'exchange product';

export function asideReason(p: Protocol): AsideReason | null {
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return 'excluded category';
  if (/\s(v\d+(\.\d+)?|\d+\.\d+)\s*$/i.test(p.name)) return 'versioned name';
  if (/\b(wrapped|staked|staking)\b/i.test(p.name)) return 'wrapped or staked name';
  const lower = p.name.toLowerCase();
  for (const ex of EXCHANGE_PREFIXES) {
    if (lower.startsWith(ex.toLowerCase())) return 'exchange product';
  }
  return null;
}

export function isRankable(p: Protocol): boolean {
  return !recordsToken(p) && asideReason(p) === null;
}

// ---------------------------------------------------------------------------
// Small linear algebra: OLS through the normal equations, solved with
// Gauss-Jordan inversion and partial pivoting. Deterministic by construction.
// ---------------------------------------------------------------------------

interface OlsFit {
  beta: number[];
  fitted: number[];
  residuals: number[];
  looResiduals: number[];
  rmse: number;
  looRmse: number;
}

function invertMatrix(a: number[][]): number[][] {
  const n = a.length;
  const m = a.map((row, i) => [...row, ...Array.from({ length: n }, (_, j) => (i === j ? 1 : 0))]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(m[r][col]) > Math.abs(m[pivot][col])) pivot = r;
    }
    if (pivot !== col) {
      const tmp = m[col];
      m[col] = m[pivot];
      m[pivot] = tmp;
    }
    let d = m[col][col];
    if (Math.abs(d) < 1e-12) {
      m[col][col] = d = d < 0 ? -1e-12 : 1e-12;
    }
    for (let j = 0; j < 2 * n; j++) m[col][j] /= d;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = m[r][col];
      if (f === 0) continue;
      for (let j = 0; j < 2 * n; j++) m[r][j] -= f * m[col][j];
    }
  }
  return m.map((row) => row.slice(n));
}

function ols(x: number[][], y: number[], penalties: number[]): OlsFit {
  const n = x.length;
  const k = x[0].length;
  const xtx: number[][] = Array.from({ length: k }, () => new Array<number>(k).fill(0));
  const xty: number[] = new Array<number>(k).fill(0);
  for (let i = 0; i < n; i++) {
    for (let a = 0; a < k; a++) {
      xty[a] += x[i][a] * y[i];
      for (let b = 0; b < k; b++) xtx[a][b] += x[i][a] * x[i][b];
    }
  }
  // Per-column ridge penalties: the category dummies carry a real penalty
  // (partial pooling, below); the continuous terms carry only a whisper,
  // which keeps a collinear set solvable without moving a coefficient at
  // the precision this board prints.
  for (let a = 0; a < k; a++) xtx[a][a] += penalties[a];
  const inv = invertMatrix(xtx);
  const beta = inv.map((row) => row.reduce((sum, v, j) => sum + v * xty[j], 0));
  const fitted = x.map((row) => row.reduce((sum, v, j) => sum + v * beta[j], 0));
  const residuals = y.map((v, i) => v - fitted[i]);
  const looResiduals = residuals.map((e, i) => {
    let h = 0;
    for (let a = 0; a < k; a++) {
      let s = 0;
      for (let b = 0; b < k; b++) s += inv[a][b] * x[i][b];
      h += x[i][a] * s;
    }
    const denom = Math.max(0.01, 1 - h);
    return e / denom;
  });
  const rmse = Math.sqrt(residuals.reduce((s, e) => s + e * e, 0) / n);
  const looRmse = Math.sqrt(looResiduals.reduce((s, e) => s + e * e, 0) / n);
  return { beta, fitted, residuals, looResiduals, rmse, looRmse };
}

function predict(beta: number[], row: number[]): number {
  return row.reduce((sum, v, j) => sum + v * beta[j], 0);
}

// ---------------------------------------------------------------------------
// Features. Every feature comes from the snapshot's own fields.
// ---------------------------------------------------------------------------

const DAY_MS = 86_400_000;

export function ageDays(p: Protocol, asOfMs: number): number | null {
  if (p.listed_at === null) return null;
  const t = Date.parse(`${p.listed_at}T00:00:00Z`);
  if (Number.isNaN(t)) return null;
  return Math.max(0, Math.round((asOfMs - t) / DAY_MS));
}

export interface Features {
  logTvl: number;
  growth: number;
  logAge: number;
  logChains: number;
}

export function featuresOf(p: Protocol, asOfMs: number, medianAge: number): Features {
  const age = ageDays(p, asOfMs);
  return {
    logTvl: Math.log(Math.max(1, p.tvl_usd)),
    // The snapshot's change_7d is in per cent (it runs below -100/100
    // bounds a fraction could not cross); scale it to a fraction and
    // clamp the tails before it enters the fit.
    growth: Math.min(5, Math.max(-0.95, (p.change_7d ?? 0) / 100)),
    logAge: Math.log(1 + (age ?? medianAge)),
    logChains: Math.log(Math.max(1, p.chains.length)),
  };
}

const TERM_NAMES = ['logTvl', 'growth', 'logAge', 'logChains'] as const;
type TermName = (typeof TERM_NAMES)[number];

const TERM_LABELS: Record<TermName, string> = {
  logTvl: 'log TVL (size)',
  growth: '7-day TVL growth',
  logAge: 'log age with no token',
  logChains: 'log chain count',
};

// ---------------------------------------------------------------------------
// The value model: fit log(mcap / TVL) on the live-token peers.
// ---------------------------------------------------------------------------

export interface TermVerdict {
  term: string;
  label: string;
  kept: boolean;
  loo_before: number;
  loo_after: number;
  wf_before: number;
  wf_after: number;
}

export interface ValueModel {
  peers: number;
  groups: string[];
  categoryKept: boolean;
  featMeans: Record<TermName, number>;
  groupBase: Record<string, number>;
  fallbackBase: number;
  yMin: number;
  yMax: number;
  coefficients: Partial<Record<TermName, number>>;
  terms: TermVerdict[];
  baselineLoo: number;
  baselineWf: number;
  finalLoo: number;
  finalWf: number;
  residQ: { lo: number; hi: number };
  residQByGroup: Record<string, { lo: number; hi: number }>;
  coveragePct: number;
}

function categoryGroup(category: string | null, peerCounts: Map<string, number>): string {
  const name = category ?? 'Uncategorised';
  return (peerCounts.get(name) ?? 0) >= 5 ? name : 'Other';
}

// The model is fitted on the centred target (log ratio minus its peer
// mean). Category enters as one candidate term: a set of dummy offsets
// under a ridge penalty of CATEGORY_RIDGE, which is partial pooling — a
// category with n peers gets an offset as if it also carried CATEGORY_RIDGE
// extra peers sitting exactly on the global mean, so thin categories are
// shrunk toward the mean instead of being believed at face value.
const CATEGORY_RIDGE = 4;

interface ActiveSet {
  category: boolean;
  terms: TermName[];
}

function designRow(
  group: string,
  groups: string[],
  f: Features,
  active: ActiveSet,
  featMeans: Record<TermName, number>,
): number[] {
  const row: number[] = [];
  if (active.category) {
    for (const g of groups) row.push(g === group ? 1 : 0);
  }
  for (const t of active.terms) row.push(f[t] - featMeans[t]);
  return row;
}

function penaltiesFor(groups: string[], active: ActiveSet): number[] {
  const p: number[] = [];
  if (active.category) {
    for (const _g of groups) p.push(CATEGORY_RIDGE);
  }
  for (const _t of active.terms) p.push(1e-9);
  return p;
}

function walkForwardError(
  peers: Protocol[],
  groups: string[],
  groupOf: (p: Protocol) => string,
  feats: Features[],
  y: number[],
  active: ActiveSet,
  yMin: number,
  yMax: number,
): number {
  const order = peers
    .map((p, i) => ({ key: p.listed_at ?? '0000-00-00', i }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : a.i - b.i));
  const colCount = (active.category ? groups.length : 0) + active.terms.length;
  const cut = Math.max(colCount + 2, Math.floor(order.length * 0.6));
  const trainIdx = order.slice(0, cut).map((o) => o.i);
  const testIdx = order.slice(cut).map((o) => o.i);
  const trainMean = trainIdx.reduce((s, i) => s + y[i], 0) / trainIdx.length;
  // Features are centred on the training slice's own means, as in the full
  // fit: a coefficient then reads as the effect against the average peer.
  const trainFeatMeans = {} as Record<TermName, number>;
  for (const t of TERM_NAMES) {
    trainFeatMeans[t] = trainIdx.reduce((s, i) => s + feats[i][t], 0) / trainIdx.length;
  }
  const xTrain = trainIdx.map((i) => designRow(groupOf(peers[i]), groups, feats[i], active, trainFeatMeans));
  const fit = ols(xTrain, trainIdx.map((i) => y[i] - trainMean), penaltiesFor(groups, active));
  // A category the training slice never saw has offset 0, which is the
  // training mean — the same fallback the deployed model uses — and every
  // prediction is clamped to the range the peers actually show.
  let ae = 0;
  for (const i of testIdx) {
    const raw = trainMean + predict(fit.beta, designRow(groupOf(peers[i]), groups, feats[i], active, trainFeatMeans));
    const pred = Math.min(yMax, Math.max(yMin, raw));
    ae += Math.abs(y[i] - pred);
  }
  return ae / testIdx.length;
}

export function fitValueModel(snapshot: Snapshot): { model: ValueModel; medianAge: number } {
  const asOfMs = Date.parse(`${snapshot.as_of}T00:00:00Z`);
  const peers = snapshot.protocols.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0);
  const ages = peers
    .map((p) => ageDays(p, asOfMs))
    .filter((a): a is number => a !== null)
    .sort((a, b) => a - b);
  const medianAge = ages.length > 0 ? ages[Math.floor(ages.length / 2)] : 0;

  const peerCounts = new Map<string, number>();
  for (const p of peers) {
    const name = p.category ?? 'Uncategorised';
    peerCounts.set(name, (peerCounts.get(name) ?? 0) + 1);
  }
  const groups = [...peerCounts.keys()]
    .map((name) => ((peerCounts.get(name) ?? 0) >= 5 ? name : 'Other'))
    .filter((v, i, arr) => arr.indexOf(v) === i)
    .sort();
  const groupOf = (p: Protocol): string => categoryGroup(p.category, peerCounts);

  const feats = peers.map((p) => featuresOf(p, asOfMs, medianAge));
  const y = peers.map((p) => Math.log((p.mcap_usd as number) / p.tvl_usd));
  const yMin = Math.min(...y);
  const yMax = Math.max(...y);
  const clampY = (v: number): number => Math.min(yMax, Math.max(yMin, v));

  const yMean = y.reduce((s, v) => s + v, 0) / y.length;
  const featMeans = {} as Record<TermName, number>;
  for (const t of TERM_NAMES) {
    featMeans[t] = feats.reduce((s, f) => s + f[t], 0) / feats.length;
  }

  const evaluate = (active: ActiveSet): { loo: number; wf: number } => {
    const x = peers.map((p, i) => designRow(groupOf(p), groups, feats[i], active, featMeans));
    const fit = ols(x, y.map((v) => v - yMean), penaltiesFor(groups, active));
    // Both held-out errors are mean absolute error in log space: the peer
    // multiples are heavy-tailed, and a squared metric would let two or
    // three extreme peers decide every term on their own. The leave-one-out
    // error is taken on the clamped predictions, matching deployment.
    const looAe = fit.looResiduals.reduce((s, e, i) => {
      const pred = clampY(y[i] - e);
      return s + Math.abs(y[i] - pred);
    }, 0);
    return {
      loo: looAe / y.length,
      wf: walkForwardError(peers, groups, groupOf, feats, y, active, yMin, yMax),
    };
  };

  // Greedy forward selection over the candidate terms — the category base
  // is a candidate like any other: a term joins only when it improves
  // BOTH held-out tests against the model without it.
  type Candidate = 'category' | TermName;
  const CANDIDATES: Candidate[] = ['category', ...TERM_NAMES];
  const LABELS: Record<string, string> = {
    category: 'category base (partial pooling)',
    ...TERM_LABELS,
  };
  const withCandidate = (active: ActiveSet, c: Candidate): ActiveSet =>
    c === 'category'
      ? { category: true, terms: active.terms }
      : { category: active.category, terms: [...active.terms, c] };

  const baseline = evaluate({ category: false, terms: [] });
  const verdicts: TermVerdict[] = [];
  let active: ActiveSet = { category: false, terms: [] };
  let current = baseline;
  for (;;) {
    let best: { cand: Candidate; loo: number; wf: number } | null = null;
    for (const cand of CANDIDATES) {
      if (cand === 'category' ? active.category : active.terms.includes(cand)) continue;
      const trial = evaluate(withCandidate(active, cand));
      if (trial.loo < current.loo && trial.wf < current.wf) {
        if (best === null || trial.loo < best.loo) best = { cand, loo: trial.loo, wf: trial.wf };
      }
    }
    if (best === null) break;
    verdicts.push({
      term: best.cand,
      label: LABELS[best.cand],
      kept: true,
      loo_before: current.loo,
      loo_after: best.loo,
      wf_before: current.wf,
      wf_after: best.wf,
    });
    active = withCandidate(active, best.cand);
    current = { loo: best.loo, wf: best.wf };
  }
  // Every dropped term is re-tested once against the final model, so the
  // published table shows the numbers that kept it out.
  const finalEval = evaluate(active);
  for (const cand of CANDIDATES) {
    if (cand === 'category' ? active.category : active.terms.includes(cand)) continue;
    const trial = evaluate(withCandidate(active, cand));
    verdicts.push({
      term: cand,
      label: LABELS[cand],
      kept: false,
      loo_before: finalEval.loo,
      loo_after: trial.loo,
      wf_before: finalEval.wf,
      wf_after: trial.wf,
    });
  }
  const terms = CANDIDATES.map((c) => verdicts.find((a) => a.term === c) as TermVerdict);
  const kept = active.terms;

  const xFinal = peers.map((p, i) => designRow(groupOf(p), groups, feats[i], active, featMeans));
  const fit = ols(xFinal, y.map((v) => v - yMean), penaltiesFor(groups, active));
  const groupBase: Record<string, number> = {};
  if (active.category) {
    groups.forEach((g, i) => {
      groupBase[g] = yMean + fit.beta[i];
    });
  }
  const coefficients: Partial<Record<TermName, number>> = {};
  const coefStart = active.category ? groups.length : 0;
  kept.forEach((t, j) => {
    coefficients[t] = fit.beta[coefStart + j];
  });
  const fallbackBase = yMean;

  // Prediction intervals from the empirical quantiles of the model's own
  // leave-one-out residuals — a conformal-style range that follows the
  // residuals' actual shape instead of a normal assumption. Per category
  // where at least 8 peers allow it, else the global quantiles.
  const quantile = (sorted: number[], q: number): number => sorted[Math.floor(q * (sorted.length - 1))];
  const quantilesOf = (rs: number[]): { lo: number; hi: number } => {
    const sorted = [...rs].sort((a, b) => a - b);
    return { lo: quantile(sorted, 0.05), hi: quantile(sorted, 0.95) };
  };
  const residQ = quantilesOf(fit.looResiduals);
  const residQByGroup: Record<string, { lo: number; hi: number }> = {};
  for (const g of groups) {
    const rs = fit.looResiduals.filter((_, i) => groupOf(peers[i]) === g);
    if (rs.length >= 8) residQByGroup[g] = quantilesOf(rs);
  }
  // Coverage: how often a live peer's actual market cap lands inside the
  // interval the model prints for it, from its leave-one-out prediction.
  let inside = 0;
  peers.forEach((p, i) => {
    const g = groupOf(p);
    const q = residQByGroup[g] ?? residQ;
    const looPred = clampY(y[i] - fit.looResiduals[i]);
    const lo = p.tvl_usd * Math.exp(looPred + q.lo);
    const hi = p.tvl_usd * Math.exp(looPred + q.hi);
    if ((p.mcap_usd as number) >= lo && (p.mcap_usd as number) <= hi) inside++;
  });

  const model: ValueModel = {
    peers: peers.length,
    groups,
    categoryKept: active.category,
    featMeans,
    groupBase,
    fallbackBase,
    yMin,
    yMax,
    coefficients,
    terms,
    baselineLoo: baseline.loo,
    baselineWf: baseline.wf,
    finalLoo: finalEval.loo,
    finalWf: finalEval.wf,
    residQ,
    residQByGroup,
    coveragePct: (inside / peers.length) * 100,
  };
  return { model, medianAge };
}

export function predictLogRatio(
  model: ValueModel,
  category: string | null,
  peerCounts: Map<string, number>,
  f: Features,
): { logRatio: number; base: number; contributions: Record<string, number> } {
  const group = categoryGroup(category, peerCounts);
  const base = model.groupBase[group] ?? model.fallbackBase;
  const contributions: Record<string, number> = {};
  let total = base;
  for (const t of TERM_NAMES) {
    const coef = model.coefficients[t];
    if (coef === undefined) continue;
    const c = coef * (f[t] - model.featMeans[t]);
    contributions[t] = c;
    total += c;
  }
  // The board never claims a multiple outside the range the live peers
  // actually show: predictions are clamped to [yMin, yMax], and the clamp
  // is carried as its own contribution so the printed terms still sum to
  // the printed value.
  const clamped = Math.min(model.yMax, Math.max(model.yMin, total));
  if (clamped !== total) contributions['clamp'] = clamped - total;
  return { logRatio: clamped, base, contributions };
}

export function peerCategoryCounts(snapshot: Snapshot): Map<string, number> {
  const counts = new Map<string, number>();
  for (const p of snapshot.protocols) {
    if (p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0) {
      const name = p.category ?? 'Uncategorised';
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  }
  return counts;
}

export function groupNameFor(model: ValueModel, category: string | null, peerCounts: Map<string, number>): string {
  return categoryGroup(category, peerCounts);
}

// ---------------------------------------------------------------------------
// Token odds: the share of look-alike protocols that already record a token.
// Cells are category x age band x TVL band over all 758 protocols; a thin
// cell falls back to category x age band, then category, then the whole
// snapshot, and every rate is smoothed toward its parent with weight 10.
// ---------------------------------------------------------------------------

export interface OddsModel {
  globalRate: number;
  modelBrier: number;
  baseBrier: number;
  cells: number;
}

export function ageBand(p: Protocol, asOfMs: number): string {
  const age = ageDays(p, asOfMs);
  if (age === null) return 'age unlisted';
  if (age < 365) return 'under 1y';
  if (age < 730) return '1-2y';
  if (age < 1460) return '2-4y';
  return '4y+';
}

export function tvlBand(p: Protocol): string {
  if (p.tvl_usd < 10_000_000) return 'under $10M';
  if (p.tvl_usd < 50_000_000) return '$10-50M';
  if (p.tvl_usd < 200_000_000) return '$50-200M';
  return 'over $200M';
}

interface CellStat {
  n: number;
  k: number;
}

function tally(protocols: Protocol[], keyOf: (p: Protocol) => string): Map<string, CellStat> {
  const map = new Map<string, CellStat>();
  for (const p of protocols) {
    const key = keyOf(p);
    const cell = map.get(key) ?? { n: 0, k: 0 };
    cell.n++;
    if (recordsToken(p)) cell.k++;
    map.set(key, cell);
  }
  return map;
}

const SMOOTH = 10;
const MIN_CELL = 12;

export function fitOdds(snapshot: Snapshot): { odds: OddsModel; rateFor: (p: Protocol) => { rate: number; cell: string } } {
  const asOfMs = Date.parse(`${snapshot.as_of}T00:00:00Z`);
  const all = snapshot.protocols;
  const totalK = all.filter(recordsToken).length;
  const globalRate = totalK / all.length;

  const byCell = tally(all, (p) => `${p.category ?? 'Uncategorised'}|${ageBand(p, asOfMs)}|${tvlBand(p)}`);
  const byCatAge = tally(all, (p) => `${p.category ?? 'Uncategorised'}|${ageBand(p, asOfMs)}`);
  const byCat = tally(all, (p) => `${p.category ?? 'Uncategorised'}`);

  const smoothed = (cell: CellStat | undefined, parent: number): number => {
    if (!cell || cell.n === 0) return parent;
    return (cell.k + SMOOTH * parent) / (cell.n + SMOOTH);
  };

  const pick = (p: Protocol): { cell: CellStat | undefined; parent: number; label: string } => {
    const cat = p.category ?? 'Uncategorised';
    const catRate = smoothed(byCat.get(cat), globalRate);
    const catAgeRate = smoothed(byCatAge.get(`${cat}|${ageBand(p, asOfMs)}`), catRate);
    const cell = byCell.get(`${cat}|${ageBand(p, asOfMs)}|${tvlBand(p)}`);
    if (cell && cell.n >= MIN_CELL) return { cell, parent: catAgeRate, label: `${cat} · ${ageBand(p, asOfMs)} · ${tvlBand(p)}` };
    const ca = byCatAge.get(`${cat}|${ageBand(p, asOfMs)}`);
    if (ca && ca.n >= MIN_CELL) return { cell: ca, parent: catRate, label: `${cat} · ${ageBand(p, asOfMs)}` };
    const c = byCat.get(cat);
    if (c && c.n >= MIN_CELL) return { cell: c, parent: globalRate, label: `${cat} · all ages` };
    return { cell: undefined, parent: globalRate, label: 'whole snapshot' };
  };

  const rateFor = (p: Protocol): { rate: number; cell: string } => {
    const { cell, parent, label } = pick(p);
    return { rate: smoothed(cell, parent), cell: label };
  };

  // Leave-one-out Brier: each protocol is scored by its own cell with itself
  // removed (the smoothing parent is held fixed), against the base rate with
  // itself removed.
  let modelSe = 0;
  let baseSe = 0;
  for (const p of all) {
    const yv = recordsToken(p) ? 1 : 0;
    const { cell, parent } = pick(p);
    let rate: number;
    if (!cell) {
      rate = (totalK - yv) / (all.length - 1);
    } else {
      rate = (cell.k - yv + SMOOTH * parent) / (cell.n - 1 + SMOOTH);
    }
    modelSe += (rate - yv) * (rate - yv);
    const base = (totalK - yv) / (all.length - 1);
    baseSe += (base - yv) * (base - yv);
  }

  const odds: OddsModel = {
    globalRate,
    modelBrier: modelSe / all.length,
    baseBrier: baseSe / all.length,
    cells: byCell.size,
  };
  return { odds, rateFor };
}

// ---------------------------------------------------------------------------
// Farm plans and verdicts. The assumptions are printed on the dashboard:
// an early qualifying farmer captures CAPTURE of the launch value in
// expectation; gas is priced per transaction from the plan's first chain;
// working capital is charged 4% a year over an 8-week campaign.
// ---------------------------------------------------------------------------

export const CAPTURE_RATE = 0.0015;
export const CAMPAIGN_WEEKS = 8;
export const CAPITAL_APR = 0.04;

const GAS_USD: Record<string, number> = {
  Ethereum: 14,
  Arbitrum: 0.5,
  Base: 0.3,
  BSC: 0.4,
  'BNB Chain': 0.4,
  Polygon: 0.05,
  Optimism: 0.4,
  Solana: 0.2,
  Avalanche: 0.6,
  Gnosis: 0.05,
  'zkSync Era': 0.3,
  Linea: 0.4,
  Scroll: 0.4,
  Mantle: 0.2,
  Fantom: 0.1,
  Cronos: 0.1,
  Celo: 0.05,
};

export function gasFor(chain: string): number {
  return GAS_USD[chain] ?? 1.5;
}

const MIN_CAPITAL: Record<string, number> = {
  Lending: 250,
  Dexs: 150,
  Yield: 200,
  'Yield Aggregator': 200,
  'Risk Curators': 500,
  RWA: 1000,
  Derivatives: 300,
  CDP: 250,
  Launchpad: 100,
  'Basis Trading': 400,
  'Leveraged Farming': 300,
  'Onchain Capital Allocator': 500,
};

export function minCapitalFor(category: string | null): number {
  if (category === null) return 200;
  return MIN_CAPITAL[category] ?? 200;
}

const CATEGORY_ACTIONS: Record<string, [string, string]> = {
  Lending: [
    'Supply the main asset the market lists and borrow a second asset against it, keeping health factor above 1.6',
    'Roll the supply-borrow loop weekly, repaying and re-supplying so the position history stays continuous',
  ],
  Dexs: [
    'Swap between the two deepest pairs in small clips, spreading volume across the week instead of one burst',
    'Add liquidity to the busiest pair inside a tight range and rebalance it twice a week',
  ],
  Yield: [
    'Deposit into the flagship vault and hold the receipt token in the same wallet for the whole campaign',
    'Compound the yield back into the vault every week so the deposit history shows steady growth',
  ],
  'Yield Aggregator': [
    'Deposit into the highest-volume vault and leave the position untouched between weekly compounds',
    'Rotate a small second deposit through the newer vaults so the wallet shows breadth, not one bet',
  ],
  'Risk Curators': [
    'Allocate to the curator vault with the longest track record and hold through two full reporting cycles',
    'Split a second, smaller allocation across one more curator to build history with the platform itself',
  ],
  RWA: [
    'Complete the onboarding the asset requires and make the minimum subscription the platform allows',
    'Hold the tokenised asset to term and take part in any holder vote or attestation the issuer runs',
  ],
  Derivatives: [
    'Open small hedged positions on the main market, sized so margin stays under a fifth of the capital',
    'Trade two sessions a week at modest size; consistency of activity matters more than volume',
  ],
  CDP: [
    'Open a vault with the main collateral type and mint a conservative amount, keeping the ratio well above liquidation',
    'Adjust the vault weekly: top up collateral or repay a slice so the position shows active management',
  ],
  Launchpad: [
    'Register for the next sale or allocation round and complete every task the round lists before it opens',
    'Take part at the minimum tier and hold any allocation rather than flipping it on day one',
  ],
  'Basis Trading': [
    'Open the base leg of the strategy with the minimum size and let the funding position run a full week',
    'Rebalance the hedge once a week and record the funding received; steady weeks count, spikes do not',
  ],
  'Leveraged Farming': [
    'Open the smallest leveraged position the farm allows and keep its health well clear of liquidation',
    'Harvest and re-deposit the farm rewards weekly so the loop, not a single deposit, is what the record shows',
  ],
  'Onchain Capital Allocator': [
    'Allocate to the strategy with the longest live record and hold it through a full reporting cycle',
    'Add a second smaller allocation in a different strategy so the wallet is not a single-position ghost',
  ],
};

function genericActions(category: string | null): [string, string] {
  const kind = category ?? 'the protocol';
  return [
    `Use the core ${kind} flow end to end with real funds, not a test amount, so the activity is indistinguishable from a genuine user's`,
    'Repeat the core action on a weekly cadence and keep every position open between sessions',
  ];
}

export interface FarmPlan {
  steps: string[];
  hours: number;
  gasUsd: number;
  minCapitalUsd: number;
  expectedGrossUsd: number;
  netUsd: number;
  netPerHourUsd: number;
  verdict: string;
}

export function verdictFor(netPerHour: number): string {
  if (netPerHour >= 25) return 'Farm first';
  if (netPerHour >= 8) return 'Worth farming';
  if (netPerHour >= 2) return 'Only if early';
  if (netPerHour >= 0) return 'Marginal';
  return 'Skip: costs beat the claim';
}

export function farmPlan(p: Protocol, impliedUsd: number, odds: number): FarmPlan {
  const chain = p.chains[0] ?? 'Ethereum';
  const gas = gasFor(chain);
  const capital = minCapitalFor(p.category);
  const [actA, actB] = CATEGORY_ACTIONS[p.category ?? ''] ?? genericActions(p.category);
  const txCount = 14;
  const gasUsd = Math.round(txCount * gas * 100) / 100;
  const hours = 9;
  const steps = [
    `Open ${p.name} on ${chain} and connect a wallet you control; the plan runs ${CAMPAIGN_WEEKS} weeks and about ${hours} hours of work in total.`,
    `Fund the wallet with at least $${capital} of working capital plus gas money; on ${chain} a transaction costs about $${gas}, so budget $${gasUsd} for the whole campaign.`,
    `${actA}; a first session takes about 1 hour including the wallet setup and approvals.`,
    `${actB}; keep each weekly session to about 30 minutes so the history reads as steady use, not a burst.`,
    `Write down balances, positions and gas spent every week in a simple log; if a points or eligibility programme appears, that log is your proof of early use.`,
    `Stay active until week ${CAMPAIGN_WEEKS}: one missed week is fine, three in a row makes the wallet look abandoned next to farmers who stayed.`,
    `If ${p.name} announces a token or a claim, act in the first days and keep the records; the claim this plan prices is ${Math.round(CAPTURE_RATE * 10000) / 100}% of the launch value for an early qualifying farmer.`,
  ];
  const expectedGross = impliedUsd * odds * CAPTURE_RATE;
  const capitalCost = capital * CAPITAL_APR * (CAMPAIGN_WEEKS / 52);
  const net = expectedGross - gasUsd - capitalCost;
  const netPerHour = net / hours;
  return {
    steps,
    hours,
    gasUsd,
    minCapitalUsd: capital,
    expectedGrossUsd: expectedGross,
    netUsd: net,
    netPerHourUsd: netPerHour,
    verdict: verdictFor(netPerHour),
  };
}

// ---------------------------------------------------------------------------
// The board: every rankable protocol, priced by the fitted model, with its
// interval, its odds and its farm verdict; plus the integrity accounting.
// ---------------------------------------------------------------------------

export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  age_days: number | null;
  watchlist: boolean;
  implied_value_usd: number;
  interval_lo_usd: number;
  interval_hi_usd: number;
  odds: number;
  odds_cell: string;
  base_log_ratio: number;
  contributions: Record<string, number>;
  net_per_hour_usd: number;
  min_capital_usd: number;
  verdict: string;
  farm_steps: string[];
}

export interface Lane {
  lane: string;
  count: number;
  tvl_usd: number;
  detail: string;
}

export interface Board {
  rows: BoardRow[];
  lanes: Lane[];
  checksum: string;
  totalImpliedUsd: number;
}

export function buildBoard(snapshot: Snapshot): {
  board: Board;
  model: ValueModel;
  oddsModel: OddsModel;
} {
  const asOfMs = Date.parse(`${snapshot.as_of}T00:00:00Z`);
  const { model, medianAge } = fitValueModel(snapshot);
  const { odds: oddsModel, rateFor } = fitOdds(snapshot);
  const peerCounts = peerCategoryCounts(snapshot);
  const watchlist = new Set(snapshot.watchlist);

  const rankable = snapshot.protocols.filter(isRankable);
  const draft = rankable.map((p) => {
    const f = featuresOf(p, asOfMs, medianAge);
    const { logRatio, base, contributions } = predictLogRatio(model, p.category, peerCounts, f);
    const implied = Math.min(100_000_000_000_000, Math.max(1, Math.round(p.tvl_usd * Math.exp(logRatio))));
    const group = groupNameFor(model, p.category, peerCounts);
    const q = model.residQByGroup[group] ?? model.residQ;
    const lo = Math.max(1, Math.round(p.tvl_usd * Math.exp(logRatio + q.lo)));
    const hi = Math.min(100_000_000_000_000, Math.round(p.tvl_usd * Math.exp(logRatio + q.hi)));
    const { rate, cell } = rateFor(p);
    const plan = farmPlan(p, implied, rate);
    return { p, f, logRatio, base, contributions, implied, lo, hi, rate, cell, plan };
  });
  draft.sort((a, b) => {
    if (b.implied !== a.implied) return b.implied - a.implied;
    if (b.p.tvl_usd !== a.p.tvl_usd) return b.p.tvl_usd - a.p.tvl_usd;
    return a.p.slug < b.p.slug ? -1 : 1;
  });

  const rows: BoardRow[] = draft.map((d, i) => ({
    rank: i + 1,
    slug: d.p.slug,
    name: d.p.name,
    category: d.p.category,
    chains: d.p.chains,
    tvl_usd: d.p.tvl_usd,
    change_7d: d.p.change_7d,
    age_days: ageDays(d.p, asOfMs),
    watchlist: watchlist.has(d.p.slug),
    implied_value_usd: d.implied,
    interval_lo_usd: d.lo,
    interval_hi_usd: d.hi,
    odds: Math.round(d.rate * 10000) / 10000,
    odds_cell: d.cell,
    base_log_ratio: Math.round(d.base * 1e6) / 1e6,
    contributions: Object.fromEntries(
      Object.entries(d.contributions).map(([k, v]) => [k, Math.round(v * 1e6) / 1e6]),
    ),
    net_per_hour_usd: Math.round(d.plan.netPerHourUsd * 100) / 100,
    min_capital_usd: d.plan.minCapitalUsd,
    verdict: d.plan.verdict,
    farm_steps: d.plan.steps,
  }));

  // Integrity: every protocol in exactly one lane, totals recomputed here.
  const tokenLane = snapshot.protocols.filter(recordsToken);
  const aside = snapshot.protocols.filter((p) => !recordsToken(p) && !isRankable(p));
  const reasonCounts = new Map<string, number>();
  for (const p of aside) {
    const r = asideReason(p) as string;
    reasonCounts.set(r, (reasonCounts.get(r) ?? 0) + 1);
  }
  const tvlSum = (arr: Protocol[]): number => arr.reduce((s, p) => s + p.tvl_usd, 0);
  const lanes: Lane[] = [
    {
      lane: 'Ranked: records no token, passes the rule',
      count: rows.length,
      tvl_usd: tvlSum(rankable),
      detail: `${rows.filter((r) => r.watchlist).length} of them are on the snapshot's watchlist`,
    },
    {
      lane: 'Already records a token',
      count: tokenLane.length,
      tvl_usd: tvlSum(tokenLane),
      detail: 'the live peers the value model is fitted on are drawn from this lane',
    },
    {
      lane: 'Set aside by the rule',
      count: aside.length,
      tvl_usd: tvlSum(aside),
      detail: [...reasonCounts.entries()].map(([r, n]) => `${r}: ${n}`).join(' · '),
    },
  ];

  const checksum = createHash('sha256')
    .update(rows.map((r) => `${r.rank}:${r.slug}:${r.implied_value_usd}`).join('|'))
    .digest('hex');
  const totalImpliedUsd = rows.reduce((s, r) => s + r.implied_value_usd, 0);

  return { board: { rows, lanes, checksum, totalImpliedUsd }, model, oddsModel };
}
