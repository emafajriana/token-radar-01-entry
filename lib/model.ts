// lib/model.ts — radar-4: the token launch radar's model library.
//
// Everything the board claims is computed here from the sealed snapshot:
//   * eligibility — which protocols the board ranks, and why the rest are set aside;
//   * a fitted value model — log(market cap / TVL) regressed on the protocols
//     whose token already trades, with every candidate term tested by
//     leave-one-out AND walk-forward before it may enter the model;
//   * token odds — the share of look-alike protocols that already record a
//     token, smoothed over category x age band x TVL band cells, scored by a
//     leave-one-out Brier score and published with a calibration table;
//   * honest ranges — a conformal interval from the model's own
//     leave-one-out residuals, with its measured coverage printed;
//   * farm plans — concrete steps plus a verdict in net dollars per hour and
//     capital tiers, all from assumptions the dashboard states.
//
// No figure is hardcoded per protocol: change the snapshot and every number
// on the page moves.

import { createHash } from 'node:crypto';

// ---------------------------------------------------------------- snapshot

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

const catOf = (p: Protocol): string => p.category ?? 'Uncategorised';
const hasToken = (p: Protocol): boolean => p.gecko_id != null || p.symbol != null;
const ageDaysOf = (p: Protocol, asOfMs: number): number | null =>
  p.listed_at ? (asOfMs - Date.parse(p.listed_at + 'T00:00:00Z')) / 86_400_000 : null;

// ------------------------------------------------------------- eligibility

const EXCLUDED_CATEGORIES = new Set([
  'Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX',
]);
const EXCHANGE_PREFIXES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];

function setAsideReason(p: Protocol): string | null {
  if (EXCLUDED_CATEGORIES.has(catOf(p))) return 'excluded category';
  if (/\s(v\d+(\.\d+)?|\d+\.\d+)$/i.test(p.name)) return 'versioned name';
  if (/\b(wrapped|staked|staking)\b/i.test(p.name)) return 'wrapped or staked name';
  const lower = p.name.toLowerCase();
  if (EXCHANGE_PREFIXES.some((e) => lower.startsWith(e.toLowerCase()))) return 'exchange name';
  return null;
}

export interface Lane { lane: string; count: number }
export interface Integrity {
  total: number;
  lanes: Lane[];
  ranked: number;
  withToken: number;
  setAside: number;
  asideReasons: Lane[];
  watchlist: number;
  watchlistCovered: number;
  totalImplied: number;
  checksum: string;
}

// ------------------------------------------------------------------ peers

interface Peer {
  slug: string;
  cat: string;
  tvl: number;
  mcap: number;
  growth: number | null; // per cent, as the snapshot carries it
  chains: number;
  ageDays: number | null;
  listed: string | null;
  logTvl: number;
  yRatio: number; // log(mcap / tvl)
  yMcap: number; // log(mcap)
}

interface Ctx { medLogTvl: number; medLogAge: number }

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

function ctxOf(train: Peer[]): Ctx {
  const ages = train.filter((p) => p.ageDays != null).map((p) => Math.log(p.ageDays as number));
  return {
    medLogTvl: median(train.map((p) => p.logTvl)),
    medLogAge: ages.length ? median(ages) : 0,
  };
}

// Feature library: each term is a function of a peer-like row and the
// training context. The selection protocol below may only pick from these.
interface RowLike { logTvl: number; growth: number | null; chains: number; ageDays: number | null }
const winsor = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const growthFrac = (r: RowLike): number => winsor((r.growth ?? 0) / 100, -0.9, 2);
const logAge = (r: RowLike, ctx: Ctx): number =>
  (r.ageDays != null ? Math.log(r.ageDays) : ctx.medLogAge) - ctx.medLogAge;

const TERMS: Record<string, { label: string; cols: (r: RowLike, ctx: Ctx) => number[] }> = {
  size: { label: 'log TVL (size)', cols: (r, c) => [r.logTvl - c.medLogTvl] },
  hinge: { label: 'size hinge above the peer median', cols: (r, c) => [Math.max(0, r.logTvl - c.medLogTvl)] },
  quad: { label: 'size squared (curvature)', cols: (r, c) => [(r.logTvl - c.medLogTvl) ** 2] },
  growth: { label: '7-day TVL growth', cols: (r) => [growthFrac(r)] },
  age: { label: 'log age with no token', cols: (r, c) => [logAge(r, c)] },
  chains: { label: 'log chain count', cols: (r) => [Math.log(r.chains)] },
  growthXsize: { label: 'growth x size', cols: (r, c) => [growthFrac(r) * (r.logTvl - c.medLogTvl)] },
  ageXband: { label: 'age x large-size band', cols: (r, c) => [logAge(r, c) * (r.logTvl > c.medLogTvl ? 1 : 0)] },
};
const EXTRA_TERMS = ['hinge', 'quad', 'growth', 'age', 'chains', 'growthXsize', 'ageXband'];

// ------------------------------------------------------- linear algebra

function solve(A: number[][], b: number[]): number[] {
  const k = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0, row = 0; col < k && row < k; col++, row++) {
    let piv = row;
    for (let r = row + 1; r < k; r++) if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
    [M[row], M[piv]] = [M[piv], M[row]];
    const d = M[row][col] || 1e-12;
    for (let c = col; c <= k; c++) M[row][c] /= d;
    for (let r = 0; r < k; r++) {
      if (r === row) continue;
      const f = M[r][col];
      if (f !== 0) for (let c = col; c <= k; c++) M[r][c] -= f * M[row][c];
    }
  }
  return M.map((row) => row[k]);
}

function fitWeighted(X: number[][], y: number[], w: number[], ridge = 1e-8): number[] {
  const k = X[0].length;
  const A = Array.from({ length: k }, () => new Array(k).fill(0));
  const b = new Array(k).fill(0);
  for (let i = 0; i < X.length; i++) {
    for (let a = 0; a < k; a++) {
      b[a] += w[i] * X[i][a] * y[i];
      for (let c = 0; c < k; c++) A[a][c] += w[i] * X[i][a] * X[i][c];
    }
  }
  for (let a = 1; a < k; a++) A[a][a] += ridge;
  return solve(A, b);
}

const fitOLS = (X: number[][], y: number[]): number[] => fitWeighted(X, y, X.map(() => 1));

// Least-absolute-deviation fit by iteratively reweighted least squares:
// the tests score mean absolute error, so a fit that minimises squared
// error is answering a different question than the tests ask.
function fitL1(X: number[][], y: number[]): number[] {
  let beta = fitOLS(X, y);
  for (let it = 0; it < 40; it++) {
    const w = X.map((xi, i) => 1 / Math.max(Math.abs(y[i] - xi.reduce((s, v, j) => s + v * beta[j], 0)), 0.05));
    beta = fitWeighted(X, y, w);
  }
  return beta;
}

// ------------------------------------------------------------ model specs

export interface ModelSpec {
  terms: string[];
  poolLambda: number | null; // category offsets, shrunk: sum of residuals / (n + lambda)
  minMcap: number; // training hygiene: peers below this recorded cap carry no pricing signal
  fit: 'ols' | 'l1';
  target: 'ratio' | 'mcap';
}

interface Fitted {
  predict: (r: RowLike & { cat: string }) => number; // predicted log(mcap / TVL), unclamped
  beta: number[];
  catOffsets: Map<string, { offset: number; n: number }>;
  ctx: Ctx;
  trainUsed: number;
}

function fitModel(spec: ModelSpec, peers: Peer[], trainIdx: number[]): Fitted {
  let train = trainIdx.map((i) => peers[i]).filter((p) => p.mcap >= spec.minMcap);
  if (train.length < 8) train = trainIdx.map((i) => peers[i]);
  const ctx = ctxOf(train);
  const X = train.map((p) => [1, ...spec.terms.flatMap((t) => TERMS[t].cols(p, ctx))]);
  const y = train.map((p) => (spec.target === 'ratio' ? p.yRatio : p.yMcap));
  const beta = spec.fit === 'l1' ? fitL1(X, y) : fitOLS(X, y);
  const catOffsets = new Map<string, { offset: number; n: number }>();
  if (spec.poolLambda != null) {
    const sums = new Map<string, { sum: number; n: number }>();
    train.forEach((p, k) => {
      const pred = X[k].reduce((s, v, j) => s + v * beta[j], 0);
      const resid = (spec.target === 'ratio' ? p.yRatio : p.yMcap) - pred;
      const cur = sums.get(p.cat) ?? { sum: 0, n: 0 };
      cur.sum += resid;
      cur.n += 1;
      sums.set(p.cat, cur);
    });
    for (const [cat, { sum, n }] of sums) catOffsets.set(cat, { offset: sum / (n + spec.poolLambda), n });
  }
  return {
    beta,
    catOffsets,
    ctx,
    trainUsed: train.length,
    predict: (r) => {
      const x = [1, ...spec.terms.flatMap((t) => TERMS[t].cols(r, ctx))];
      let pred = x.reduce((s, v, j) => s + v * beta[j], 0);
      pred += catOffsets.get(r.cat)?.offset ?? 0;
      return spec.target === 'ratio' ? pred : pred - r.logTvl;
    },
  };
}

// ------------------------------------------------------- the two held-out tests

const WF_MIN_TRAIN = 20;

function evaluate(spec: ModelSpec, peers: Peer[], ratioMin: number, ratioMax: number): { loo: number; wf: number } {
  const clamp = (v: number): number => Math.min(ratioMax, Math.max(ratioMin, v));
  let sum = 0;
  for (let i = 0; i < peers.length; i++) {
    const trainIdx = peers.map((_, j) => j).filter((j) => j !== i);
    sum += Math.abs(clamp(fitModel(spec, peers, trainIdx).predict(peers[i])) - peers[i].yRatio);
  }
  const loo = sum / peers.length;
  const dated = peers.map((p, i) => i).filter((i) => peers[i].listed != null)
    .sort((a, b) => (peers[a].listed! < peers[b].listed! ? -1 : 1));
  let wSum = 0;
  let wCount = 0;
  for (let t = WF_MIN_TRAIN; t < dated.length; t++) {
    const fitted = fitModel(spec, peers, dated.slice(0, t));
    wSum += Math.abs(clamp(fitted.predict(peers[dated[t]])) - peers[dated[t]].yRatio);
    wCount++;
  }
  return { loo, wf: wCount ? wSum / wCount : NaN };
}

// ------------------------------------------------------------- selection

export interface SelectionRow {
  stage: string;
  label: string;
  loo: number;
  wf: number;
  verdict: string;
}

export interface ValueModel {
  spec: ModelSpec;
  fitted: Fitted;
  selection: SelectionRow[];
  finalScore: { loo: number; wf: number }; // the adopted model's own two test scores
  reference: { loo: number; wf: number }; // the size-only model (the previous entry's)
  baseline: { loo: number; wf: number };
  looResiduals: { resid: number; cat: string }[];
  range: { lo: number; hi: number; coverage: number; plainLo: number; plainHi: number; plainCoverage: number; target: number };
}

const specLabel = (s: ModelSpec): string => {
  const parts = s.terms.length ? s.terms.map((t) => TERMS[t].label).join(' + ') : 'intercept only';
  const pool = s.poolLambda != null ? ` + category layer (shrinkage ${s.poolLambda})` : '';
  const hyg = s.minMcap > 0 ? `, fit on peers >= $${(s.minMcap / 1000).toFixed(0)}k` : '';
  const fit = s.fit === 'l1' ? ', least-absolute-deviation fit' : '';
  const tgt = s.target === 'mcap' ? ', target log market cap' : '';
  return parts + pool + hyg + fit + tgt;
};

function selectValueModel(peers: Peer[], ratioMin: number, ratioMax: number): ValueModel {
  const selection: SelectionRow[] = [];
  const ev = (spec: ModelSpec) => evaluate(spec, peers, ratioMin, ratioMax);
  const baseSpec: ModelSpec = { terms: [], poolLambda: null, minMcap: 0, fit: 'ols', target: 'ratio' };
  const baseline = ev(baseSpec);
  selection.push({ stage: 'reference', label: specLabel(baseSpec), ...baseline, verdict: 'the floor every model must beat' });
  const refSpec: ModelSpec = { terms: ['size'], poolLambda: null, minMcap: 0, fit: 'ols', target: 'ratio' };
  const reference = ev(refSpec);
  selection.push({ stage: 'reference', label: specLabel(refSpec) + ' — the previous entry’s model', ...reference, verdict: 'reference' });

  // A candidate is adopted only if it beats the current model on
  // leave-one-out by a real margin and does not lose walk-forward.
  const ADOPT_LOO = 0.004;
  const ADOPT_WF_SLACK = 0.002;
  let current: ModelSpec = refSpec;
  let currentScore = reference;

  // Stage B: the category layer — pooled category offsets over the size
  // term, crossed with the training-hygiene floor on recorded market cap.
  let bestB: { spec: ModelSpec; score: { loo: number; wf: number } } | null = null;
  for (const minMcap of [0, 100_000, 250_000]) {
    for (const poolLambda of [4, 8, 16, 32]) {
      const spec: ModelSpec = { terms: ['size'], poolLambda, minMcap, fit: 'ols', target: 'ratio' };
      const score = ev(spec);
      const isBest = bestB == null || score.loo < bestB.score.loo;
      if (isBest) bestB = { spec, score };
      selection.push({ stage: 'category layer', label: specLabel(spec), ...score, verdict: 'tested' });
    }
  }
  if (bestB && bestB.score.loo <= currentScore.loo - ADOPT_LOO && bestB.score.wf <= currentScore.wf + ADOPT_WF_SLACK) {
    for (const row of selection) if (row.stage === 'category layer' && row.label === specLabel(bestB.spec)) row.verdict = 'kept — best of its stage on leave-one-out, walk-forward holds';
    for (const row of selection) if (row.stage === 'category layer' && row.verdict === 'tested') row.verdict = 'dropped — a sibling setting scored better';
    current = bestB.spec;
    currentScore = bestB.score;
  } else {
    for (const row of selection) if (row.stage === 'category layer') row.verdict = 'dropped — no setting beat the reference on both tests';
  }

  // Stage C: one extra term at a time on top of the current model,
  // greedily, at most two adoptions.
  const remaining = [...EXTRA_TERMS];
  for (let round = 0; round < 2; round++) {
    let bestC: { term: string; spec: ModelSpec; score: { loo: number; wf: number } } | null = null;
    for (const term of remaining) {
      const spec: ModelSpec = { ...current, terms: [...current.terms, term] };
      const score = ev(spec);
      if (bestC == null || score.loo < bestC.score.loo) bestC = { term, spec, score };
      selection.push({ stage: 'extra term', label: specLabel(spec), ...score, verdict: 'tested' });
    }
    if (bestC && bestC.score.loo <= currentScore.loo - ADOPT_LOO && bestC.score.wf <= currentScore.wf + ADOPT_WF_SLACK) {
      for (const row of selection) if (row.stage === 'extra term' && row.label === specLabel(bestC.spec)) row.verdict = 'kept — improves leave-one-out, walk-forward holds';
      for (const row of selection) if (row.stage === 'extra term' && row.verdict === 'tested') row.verdict = 'dropped — leave-one-out did not improve enough';
      current = bestC.spec;
      currentScore = bestC.score;
      remaining.splice(remaining.indexOf(bestC.term), 1);
    } else {
      for (const row of selection) if (row.stage === 'extra term' && row.verdict === 'tested') row.verdict = 'dropped — leave-one-out did not improve enough, or walk-forward worsened';
      break;
    }
  }

  // Stage D: the same terms under a least-absolute-deviation fit, and
  // under the alternative target (log market cap instead of the ratio).
  // A variant must win by a real margin: the two targets are the same
  // model reparameterised, so their scores agree to rounding and a
  // hair's-breadth "win" would be floating-point noise, not evidence.
  for (const variant of [{ fit: 'l1' as const, target: current.target }, { fit: current.fit, target: 'mcap' as const }]) {
    const spec: ModelSpec = { ...current, ...variant };
    const score = ev(spec);
    const identical = Math.abs(score.loo - currentScore.loo) <= 0.0005 && Math.abs(score.wf - currentScore.wf) <= 0.0005;
    const better = !identical && score.loo <= currentScore.loo - 0.0005 && score.wf <= currentScore.wf + ADOPT_WF_SLACK;
    selection.push({
      stage: 'fit variant', label: specLabel(spec), ...score,
      verdict: better
        ? 'kept — better leave-one-out, walk-forward holds'
        : identical
          ? 'dropped — scores identical to the adopted model: the two targets are one model reparameterised'
          : 'dropped — walk-forward worsens or leave-one-out does not improve',
    });
    if (better) {
      current = spec;
      currentScore = score;
    }
  }

  const fitted = fitModel(current, peers, peers.map((_, i) => i));
  const clamp = (v: number): number => Math.min(ratioMax, Math.max(ratioMin, v));
  const looResiduals = peers.map((p, i) => {
    const trainIdx = peers.map((_, j) => j).filter((j) => j !== i);
    return { resid: p.yRatio - clamp(fitModel(current, peers, trainIdx).predict(p)), cat: p.cat };
  });
  // Conformal central interval: the finite-sample correction widens the
  // residual quantiles so the printed range covers what it claims.
  const sorted = looResiduals.map((r) => r.resid).sort((a, b) => a - b);
  const n = sorted.length;
  const conformalIdx = (q: number): number => Math.min(n - 1, Math.max(0, Math.ceil((n + 1) * q) - 1));
  const lo = sorted[conformalIdx(0.05)];
  const hi = sorted[conformalIdx(0.95)];
  const plainLo = sorted[Math.floor(0.05 * n)];
  const plainHi = sorted[Math.min(n - 1, Math.floor(0.95 * n))];
  const cover = (a: number, b: number): number =>
    looResiduals.filter((r) => r.resid >= a && r.resid <= b).length / n;
  return {
    spec: current,
    fitted,
    selection,
    finalScore: currentScore,
    reference,
    baseline,
    looResiduals,
    range: {
      lo, hi, coverage: cover(lo, hi),
      plainLo, plainHi, plainCoverage: cover(plainLo, plainHi),
      target: 0.9,
    },
  };
}

// ------------------------------------------------------------------- odds

interface OddsRow {
  cat: string;
  ageBand: string;
  tvlBand: string;
  has: number;
}

const ageBandOf = (ageDays: number | null): string =>
  ageDays == null ? 'unknown' : ageDays < 365 ? '<1y' : ageDays < 730 ? '1-2y' : ageDays < 1460 ? '2-4y' : '4y+';
const tvlBandOf = (tvl: number): string =>
  tvl < 1e7 ? '<$10M' : tvl < 5e7 ? '$10-50M' : tvl < 2e8 ? '$50-200M' : '$200M+';

export interface OddsModel {
  weight: number;
  minCell: number;
  brier: number;
  baseRate: number;
  baseBrier: number;
  grid: { weight: number; minCell: number; brier: number }[];
  calibration: { meanPred: number; actual: number; n: number }[];
  predict: (cat: string, ageBand: string, tvlBand: string) => number;
}

function buildOdds(rows: OddsRow[]): OddsModel {
  const baseRate = rows.reduce((s, r) => s + r.has, 0) / rows.length;
  const rate = (set: OddsRow[]): number => (set.length ? set.reduce((s, r) => s + r.has, 0) / set.length : baseRate);
  const predictFrom = (train: OddsRow[], t: OddsRow, weight: number, minCell: number): number => {
    const cell = train.filter((r) => r.cat === t.cat && r.ageBand === t.ageBand && r.tvlBand === t.tvlBand);
    const ca = train.filter((r) => r.cat === t.cat && r.ageBand === t.ageBand);
    const c = train.filter((r) => r.cat === t.cat);
    let p: number;
    if (cell.length >= minCell) p = (cell.reduce((s, r) => s + r.has, 0) + weight * rate(ca)) / (cell.length + weight);
    else if (ca.length) p = (ca.reduce((s, r) => s + r.has, 0) + weight * rate(c)) / (ca.length + weight);
    else p = (c.reduce((s, r) => s + r.has, 0) + weight * baseRate) / (c.length + weight);
    // A finite record never proves a probability of exactly 0 or 1: when
    // every look-alike in the fallback group sits on one side, the raw
    // smoothing formula returns the boundary itself. Bound it.
    return Math.min(0.99, Math.max(0.01, p));
  };
  const grid: OddsModel['grid'] = [];
  let best: { weight: number; minCell: number; brier: number } | null = null;
  for (const weight of [5, 10, 20]) {
    for (const minCell of [8, 12, 20]) {
      let s = 0;
      rows.forEach((t, i) => {
        const train = rows.filter((_, j) => j !== i);
        s += (predictFrom(train, t, weight, minCell) - t.has) ** 2;
      });
      const brier = s / rows.length;
      grid.push({ weight, minCell, brier });
      if (best == null || brier < best.brier) best = { weight, minCell, brier };
    }
  }
  const chosen = best!;
  const looPreds = rows.map((t, i) => ({
    p: predictFrom(rows.filter((_, j) => j !== i), t, chosen.weight, chosen.minCell),
    has: t.has,
  }));
  const sortedPreds = [...looPreds].sort((a, b) => a.p - b.p);
  const calibration: OddsModel['calibration'] = [];
  for (let d = 0; d < 10; d++) {
    const g = sortedPreds.slice(Math.floor((d * rows.length) / 10), Math.floor(((d + 1) * rows.length) / 10));
    calibration.push({
      meanPred: g.reduce((s, x) => s + x.p, 0) / g.length,
      actual: g.reduce((s, x) => s + x.has, 0) / g.length,
      n: g.length,
    });
  }
  return {
    weight: chosen.weight,
    minCell: chosen.minCell,
    brier: chosen.brier,
    baseRate,
    baseBrier: rows.reduce((s, r) => s + (baseRate - r.has) ** 2, 0) / rows.length,
    grid,
    calibration,
    predict: (cat, ageBand, tvlBand) => predictFrom(rows, { cat, ageBand, tvlBand, has: 0 }, chosen.weight, chosen.minCell),
  };
}

// -------------------------------------------------------------- farm plans

// Stated assumptions (the dashboard prints these beside the verdicts):
// an early qualifying farmer captures CAPTURE_SHARE of the launch value in
// expectation; a campaign runs TX_PER_PLAN transactions on the protocol's
// first chain at the per-transaction gas price below; deployed capital is
// carried at CAPITAL_RATE a year over CAMPAIGN_WEEKS; a plan takes HOURS.
export const ASSUMPTIONS = {
  captureShare: 0.0015,
  txPerPlan: 14,
  capitalRate: 0.04,
  campaignWeeks: 8,
  hours: 9,
  tiers: [500, 5_000, 25_000],
};

const GAS_USD: Record<string, number> = {
  Ethereum: 4.2, BSC: 0.21, Arbitrum: 0.14, Base: 0.07, Optimism: 0.07, Polygon: 0.014,
  Avalanche: 0.09, Solana: 0.0035, 'zkSync Era': 0.05, Linea: 0.05, Scroll: 0.05,
  Mantle: 0.02, Fantom: 0.01, Gnosis: 0.001, Celo: 0.001, Tron: 0.35, Sui: 0.01, Aptos: 0.01,
};
const gasOf = (chain: string): number => GAS_USD[chain] ?? 0.25;

type Family = 'curator' | 'lending' | 'dex' | 'yield' | 'bridge' | 'rwa' | 'active';
const FAMILY_OF: Record<string, Family> = {
  'Risk Curators': 'curator',
  Lending: 'lending', CDP: 'lending', 'CDP Manager': 'lending',
  'Uncollateralized Lending': 'lending', 'Collateral Markets': 'lending', CeDeFi: 'lending',
  Dexs: 'dex', 'Liquidity Manager': 'dex',
  Yield: 'yield', 'Yield Aggregator': 'yield', Farm: 'yield',
  'Onchain Capital Allocator': 'yield', 'Basis Trading': 'yield',
  'Leveraged Farming': 'yield', Indexes: 'yield',
  'Cross Chain Bridge': 'bridge',
  RWA: 'rwa',
};
const MIN_CAPITAL: Record<Family, number> = {
  curator: 500, lending: 250, dex: 500, yield: 250, bridge: 200, rwa: 1000, active: 250,
};

interface PlanSlots { name: string; chain: string; gas: string; cat: string }
const STEP_TEMPLATES: Record<Family, ((s: PlanSlots) => string)[]> = {
  curator: [
    (s) => `Open ${s.name}'s vault list on ${s.chain} and read each vault's curator, strategy and current APY before depositing anything; note which vaults a points or rewards page names. Cost: none. Time: 30 minutes.`,
    (s) => `Connect a fresh wallet on ${s.chain} and deposit a first tranche into the vault whose strategy you can explain; keep the share balance and deposit receipt as your activity record. Gas about $${s.gas}.`,
    (s) => `Repeat a smaller deposit each week for eight weeks so your balance history spans the whole campaign, not one day; vary the amount slightly. Gas about $${s.gas} a deposit. Time: 10 minutes a week.`,
    (s) => `Restake or loop the vault shares only if ${s.name} itself offers the route in its own interface; third-party wrappers add risk the plan does not price. Cost: none to check. Time: 15 minutes.`,
    (s) => `Withdraw a small slice once and redeposit it, so your history shows a full round trip a snapshot can credit. Gas about $${s.gas} each way. Time: 10 minutes.`,
    (s) => `Join ${s.name}'s official Discord and forum, link the same wallet, and complete any intake or allowlist form the team itself publishes. Cost: none. Time: 20 minutes.`,
    (s) => `Hold the position until the campaign ends; check the vault's APY and the curator's reports monthly and exit only if the strategy changes, not on price noise. Time: 10 minutes a month.`,
  ],
  lending: [
    (s) => `Open ${s.name} on ${s.chain}, read the market list and pick the market with the deepest liquidity in an asset you already hold. Cost: none. Time: 20 minutes.`,
    (s) => `Supply a first tranche as collateral from a fresh wallet; note the supply APY, the loan-to-value and the liquidation threshold in the plan. Gas about $${s.gas}.`,
    (s) => `Borrow a small amount against the collateral and repay it within the week, so the wallet shows both sides of the market. Gas about $${s.gas} a transaction. Time: 15 minutes.`,
    (s) => `Repeat the supply top-up weekly for eight weeks, keeping utilisation under half the liquidation threshold at all times. Gas about $${s.gas} a top-up. Time: 10 minutes a week.`,
    (s) => `Vote in any governance or rewards programme ${s.name} runs from the same wallet, and claim every reward it issues rather than leaving it unclaimed. Cost: none. Time: 15 minutes.`,
    (s) => `Withdraw part of the collateral once and supply it again, completing a round trip a snapshot can credit. Gas about $${s.gas} each way. Time: 10 minutes.`,
    (s) => `Hold to the campaign's end; check your health factor weekly and top up collateral first if it drifts toward liquidation. Time: 10 minutes a week.`,
  ],
  dex: [
    (s) => `Open ${s.name} on ${s.chain}, read the pool list and pick the pair with the deepest liquidity you can take both sides of. Cost: none. Time: 20 minutes.`,
    (s) => `Make a first swap from a fresh wallet, then add liquidity to that pair in the same session so the wallet shows both a trade and a position. Gas about $${s.gas} a transaction.`,
    (s) => `Trade a small amount each week for eight weeks rather than one large trade; a steady cadence is what activity snapshots reward. Gas about $${s.gas} a swap. Time: 10 minutes a week.`,
    (s) => `Stake the LP position in ${s.name}'s own farm or gauge if it offers one, and claim rewards as they accrue instead of leaving them idle. Gas about $${s.gas}. Time: 10 minutes.`,
    (s) => `Remove a slice of liquidity once and add it back, so the wallet's history shows a full round trip. Gas about $${s.gas} each way. Time: 10 minutes.`,
    (s) => `Try each route ${s.name} ships — aggregator, limit orders, perps — once each with small size, so no product line is missing from your history. Gas about $${s.gas} a route. Time: 30 minutes.`,
    (s) => `Hold the position to the campaign's end; rebalance only if the pair's range or the pool's rewards change materially. Time: 10 minutes a month.`,
  ],
  yield: [
    (s) => `Open ${s.name} on ${s.chain} and read the vault or strategy list; pick the strategy whose assets and risks you can explain in one sentence. Cost: none. Time: 20 minutes.`,
    (s) => `Deposit a first tranche from a fresh wallet and record the share price you entered at, so later yield is separable from price moves. Gas about $${s.gas}.`,
    (s) => `Top up weekly for eight weeks in slightly varying amounts, building a balance history that spans the campaign. Gas about $${s.gas} a top-up. Time: 10 minutes a week.`,
    (s) => `Claim and restake every reward ${s.name} issues from inside its own interface; unclaimed rewards do not compound. Gas about $${s.gas} a claim. Time: 10 minutes.`,
    (s) => `Withdraw a small slice once and redeposit it, completing a round trip a snapshot can credit. Gas about $${s.gas} each way. Time: 10 minutes.`,
    (s) => `Use any second product ${s.name} ships — a second vault, a lock, a boost — once with small size so the wallet touches the whole surface. Gas about $${s.gas}. Time: 20 minutes.`,
    (s) => `Hold to the campaign's end; review the strategy's reported APY monthly and exit only if the strategy itself changes. Time: 10 minutes a month.`,
  ],
  bridge: [
    (s) => `Open ${s.name} and read its supported routes into ${s.chain}; pick the route with the deepest liquidity in an asset you hold. Cost: none. Time: 20 minutes.`,
    (s) => `Bridge a first tranche from a fresh wallet and keep the message or transaction IDs from both chains as your activity record. Gas about $${s.gas} plus the destination chain's fee.`,
    (s) => `Bridge a smaller amount each week for eight weeks, alternating direction, so the wallet shows a route history, not a single hop. Gas about $${s.gas} a hop. Time: 15 minutes a week.`,
    (s) => `Use the bridged funds in one ${s.chain} protocol the bridge itself partners with, so the activity continues past the bridge. Gas about $${s.gas}. Time: 20 minutes.`,
    (s) => `Complete one full round trip back to the origin chain and out again. Gas about $${s.gas} each way. Time: 15 minutes.`,
    (s) => `Join ${s.name}'s official channels with the same wallet and complete any route-testing or feedback form the team itself publishes. Cost: none. Time: 20 minutes.`,
    (s) => `Hold a working balance on ${s.chain} until the campaign ends; check route fees monthly and switch routes only if the spread widens. Time: 10 minutes a month.`,
  ],
  rwa: [
    (s) => `Open ${s.name} and read its onboarding: which jurisdictions and accreditations it accepts, and what minimum ticket each asset carries. Cost: none. Time: 30 minutes.`,
    (s) => `Complete the identity checks ${s.name} itself requires from your own documents; a plan that cannot pass onboarding cannot farm the protocol. Cost: none. Time: 45 minutes.`,
    (s) => `Allocate a first tranche on ${s.chain} into the asset with the shortest stated maturity, and record the instrument's terms in the plan. Gas about $${s.gas}.`,
    (s) => `Add a smaller allocation monthly for the campaign's length, so the account shows a funding history, not one deposit. Gas about $${s.gas} an allocation. Time: 15 minutes a month.`,
    (s) => `Claim each distribution or coupon the asset pays from inside ${s.name}'s own interface rather than letting it sit unclaimed. Gas about $${s.gas}. Time: 10 minutes.`,
    (s) => `Redeem a small slice once at a maturity date and reallocate it, completing a round trip the record can credit. Gas about $${s.gas}. Time: 15 minutes.`,
    (s) => `Hold to the campaign's end; review the issuer's reports as they publish and exit only at a stated maturity, not mid-term. Time: 15 minutes a report.`,
  ],
  active: [
    (s) => `Open ${s.name} on ${s.chain} and map its main product surface: what a user deposits, trades or stakes, and where rewards would attach. Cost: none. Time: 25 minutes.`,
    (s) => `Make a first real transaction from a fresh wallet — the smallest size the product allows — and keep the transaction hash as your activity record. Gas about $${s.gas}.`,
    (s) => `Repeat a small transaction weekly for eight weeks in slightly varying amounts, so the history spans the campaign. Gas about $${s.gas} a transaction. Time: 10 minutes a week.`,
    (s) => `Use a second feature of ${s.name} once — a different market, vault or route — so the wallet touches more than one product line. Gas about $${s.gas}. Time: 20 minutes.`,
    (s) => `Reverse one transaction (withdraw, close or redeem) and redo it, completing a round trip a snapshot can credit. Gas about $${s.gas} each way. Time: 10 minutes.`,
    (s) => `Join ${s.name}'s official Discord and forum with the same wallet and complete any intake form the team itself publishes. Cost: none. Time: 20 minutes.`,
    (s) => `Hold the position to the campaign's end; check in monthly and act only if the product's terms change. Time: 10 minutes a month.`,
  ],
};

export interface FarmPlan {
  steps: string[];
  gasUsd: number;
  minCapital: number;
  expectedCapture: number;
  netUsd: number;
  netPerHour: number;
  verdict: string;
  tiers: { capital: number; executable: boolean; carryUsd: number; netPerHour: number }[];
}

function farmPlan(p: Protocol, implied: number, odds: number): FarmPlan {
  const family = FAMILY_OF[catOf(p)] ?? 'active';
  const chain = p.chains[0] ?? 'Ethereum';
  const perTx = gasOf(chain);
  const slots: PlanSlots = { name: p.name, chain, gas: perTx.toFixed(2), cat: catOf(p) };
  const steps = STEP_TEMPLATES[family].map((f) => f(slots));
  const gasUsd = ASSUMPTIONS.txPerPlan * perTx;
  const minCapital = MIN_CAPITAL[family];
  const expectedCapture = implied * ASSUMPTIONS.captureShare * odds;
  const carry = (capital: number): number => capital * ASSUMPTIONS.capitalRate * (ASSUMPTIONS.campaignWeeks / 52);
  const netUsd = expectedCapture - gasUsd - carry(minCapital);
  const netPerHour = netUsd / ASSUMPTIONS.hours;
  const verdict = netPerHour >= 25 ? 'Farm first' : netPerHour >= 8 ? 'Worth farming' : netPerHour >= 0 ? 'Marginal' : 'Skip unless early';
  const tiers = ASSUMPTIONS.tiers.map((capital) => ({
    capital,
    executable: capital >= minCapital,
    carryUsd: carry(capital),
    netPerHour: (expectedCapture - gasUsd - carry(capital)) / ASSUMPTIONS.hours,
  }));
  return { steps, gasUsd, minCapital, expectedCapture, netUsd, netPerHour, verdict, tiers };
}

// ------------------------------------------------------------------ board

export interface BoardRow {
  slug: string;
  name: string;
  rank: number;
  implied_value_usd: number;
  farm_steps: string[];
  category: string;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  watchlist: boolean;
  multiple: number;
  range_low_usd: number;
  range_high_usd: number;
  odds: number;
  verdict: string;
  net_per_hour: number;
  min_capital: number;
  gas_usd: number;
  tiers: FarmPlan['tiers'];
  breakdown: { base: number; categoryOffset: number; predictedLogRatio: number };
}

export interface Radar {
  asOf: string;
  floorUsd: number;
  integrity: Integrity;
  rows: BoardRow[];
  model: {
    description: string;
    coefficients: { name: string; value: number }[];
    selection: SelectionRow[];
    reference: { loo: number; wf: number };
    baseline: { loo: number; wf: number };
    finalScore: { loo: number; wf: number };
    range: ValueModel['range'];
    categories: { category: string; peers: number; offset: number; multiple: number }[];
  };
  odds: {
    weight: number; minCell: number; brier: number; baseRate: number; baseBrier: number;
    grid: OddsModel['grid']; calibration: OddsModel['calibration'];
  };
  assumptions: typeof ASSUMPTIONS;
}

export function buildRadar(snapshot: Snapshot): Radar {
  const asOfMs = Date.parse(snapshot.as_of + 'T00:00:00Z');
  const watchlist = new Set(snapshot.watchlist);

  // lanes
  let withToken = 0;
  const asideReasons = new Map<string, number>();
  const eligible: Protocol[] = [];
  for (const p of snapshot.protocols) {
    if (hasToken(p)) { withToken++; continue; }
    const reason = setAsideReason(p);
    if (reason) asideReasons.set(reason, (asideReasons.get(reason) ?? 0) + 1);
    else eligible.push(p);
  }

  // peers and the value model
  const peers: Peer[] = snapshot.protocols
    .filter((p) => p.mcap_usd != null && p.mcap_usd > 0 && p.tvl_usd > 0)
    .map((p) => ({
      slug: p.slug, cat: catOf(p), tvl: p.tvl_usd, mcap: p.mcap_usd as number,
      growth: p.change_7d, chains: p.chains.length, ageDays: ageDaysOf(p, asOfMs),
      listed: p.listed_at, logTvl: Math.log(p.tvl_usd),
      yRatio: Math.log((p.mcap_usd as number) / p.tvl_usd), yMcap: Math.log(p.mcap_usd as number),
    }));
  const ratioMin = Math.min(...peers.map((p) => p.yRatio));
  const ratioMax = Math.max(...peers.map((p) => p.yRatio));
  const model = selectValueModel(peers, ratioMin, ratioMax);
  const clamp = (v: number): number => Math.min(ratioMax, Math.max(ratioMin, v));

  // odds over the whole snapshot
  const oddsRows: OddsRow[] = snapshot.protocols.map((p) => ({
    cat: catOf(p), ageBand: ageBandOf(ageDaysOf(p, asOfMs)), tvlBand: tvlBandOf(p.tvl_usd),
    has: hasToken(p) ? 1 : 0,
  }));
  const odds = buildOdds(oddsRows);

  // board rows
  const rows: BoardRow[] = eligible.map((p) => {
    const rowLike: RowLike & { cat: string } = {
      logTvl: Math.log(p.tvl_usd), growth: p.change_7d, chains: p.chains.length,
      ageDays: ageDaysOf(p, asOfMs), cat: catOf(p),
    };
    const predRaw = model.fitted.predict(rowLike);
    const pred = clamp(predRaw);
    const multiple = Math.exp(pred);
    const implied = Math.max(1, Math.round(p.tvl_usd * multiple));
    const o = odds.predict(catOf(p), ageBandOf(ageDaysOf(p, asOfMs)), tvlBandOf(p.tvl_usd));
    const plan = farmPlan(p, implied, o);
    const base = pred - (model.fitted.catOffsets.get(catOf(p))?.offset ?? 0);
    return {
      slug: p.slug, name: p.name, rank: 0, implied_value_usd: implied, farm_steps: plan.steps,
      category: catOf(p), chains: p.chains, tvl_usd: p.tvl_usd, change_7d: p.change_7d,
      watchlist: watchlist.has(p.slug), multiple,
      range_low_usd: Math.max(1, Math.round(p.tvl_usd * Math.exp(pred + model.range.lo))),
      range_high_usd: Math.round(p.tvl_usd * Math.exp(pred + model.range.hi)),
      odds: o, verdict: plan.verdict, net_per_hour: plan.netPerHour, min_capital: plan.minCapital,
      gas_usd: plan.gasUsd, tiers: plan.tiers,
      breakdown: { base, categoryOffset: model.fitted.catOffsets.get(catOf(p))?.offset ?? 0, predictedLogRatio: pred },
    };
  }).sort((a, b) => b.implied_value_usd - a.implied_value_usd || (a.slug < b.slug ? -1 : 1));
  rows.forEach((r, i) => { r.rank = i + 1; });

  const totalImplied = rows.reduce((s, r) => s + r.implied_value_usd, 0);
  const checksum = createHash('sha256')
    .update(rows.map((r) => `${r.slug}|${r.rank}|${r.implied_value_usd}`).join('\n'))
    .digest('hex');

  const categories = [...model.fitted.catOffsets.entries()]
    .map(([category, { offset, n }]) => ({ category, peers: n, offset, multiple: Math.exp(offset) }))
    .sort((a, b) => b.multiple - a.multiple);

  return {
    asOf: snapshot.as_of,
    floorUsd: snapshot.floor_usd,
    integrity: {
      total: snapshot.protocols.length,
      lanes: [
        { lane: 'ranked on the board', count: rows.length },
        { lane: 'already record a token', count: withToken },
        { lane: 'set aside', count: [...asideReasons.values()].reduce((s, v) => s + v, 0) },
      ],
      ranked: rows.length,
      withToken,
      setAside: [...asideReasons.values()].reduce((s, v) => s + v, 0),
      asideReasons: [...asideReasons.entries()].map(([lane, count]) => ({ lane, count })),
      watchlist: watchlist.size,
      watchlistCovered: rows.filter((r) => r.watchlist).length,
      totalImplied,
      checksum,
    },
    rows,
    model: {
      description: specLabel(model.spec),
      coefficients: [
        { name: 'intercept (log ratio at the median peer TVL)', value: model.fitted.beta[0] },
        ...model.spec.terms.map((t, i) => ({ name: TERMS[t].label, value: model.fitted.beta[i + 1] })),
      ],
      selection: model.selection,
      reference: model.reference,
      baseline: model.baseline,
      finalScore: model.finalScore,
      range: model.range,
      categories,
    },
    odds: {
      weight: odds.weight, minCell: odds.minCell, brier: odds.brier,
      baseRate: odds.baseRate, baseBrier: odds.baseBrier, grid: odds.grid, calibration: odds.calibration,
    },
    assumptions: ASSUMPTIONS,
  };
}
