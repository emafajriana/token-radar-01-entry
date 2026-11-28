// lib/model.ts — radar-5: the token launch radar's model library.
//
// Everything the board claims is computed here from the sealed snapshot:
//   * eligibility — which protocols the board ranks, and why the rest are set aside;
//   * a fitted value model — log(market cap / TVL) regressed on the protocols
//     whose token already trades, with every candidate tested by leave-one-out
//     AND walk-forward before it may enter the model. Radar-5 widens radar-4's
//     search: a per-category SLOPE layer beside the offset layer, an
//     interaction term library, robust and regularised fits (least absolute
//     deviation, Huber, ridge), and training-hygiene variants — all under one
//     published adoption rule (see selectValueModel);
//   * token odds — the share of look-alike protocols that already record a
//     token, smoothed over category x age band x TVL band cells, then
//     recalibrated: candidate recalibrations (a fitted-value band blend,
//     Platt scaling, isotonic regression) are scored by a second level of
//     leave-one-out Brier and the winner is adopted only if it honestly wins;
//   * honest ranges — a conformal interval from the model's own
//     leave-one-out residuals, with its measured coverage printed, overall
//     and split by peer size;
//   * peer comps — for every ranked protocol, the three nearest live peers
//     by category and size, with the multiples they actually trade at;
//   * a sensitivity panel — how the top of the board moves when a top-10
//     protocol's TVL is shocked by a fifth in either direction;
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

interface Ctx { medLogTvl: number; medLogAge: number; q25LogTvl: number; q75LogTvl: number }

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}
function quantile(xs: number[], q: number): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
}

function ctxOf(train: Peer[]): Ctx {
  const ages = train.filter((p) => p.ageDays != null).map((p) => Math.log(p.ageDays as number));
  const lt = train.map((p) => p.logTvl);
  return {
    medLogTvl: median(lt),
    medLogAge: ages.length ? median(ages) : 0,
    q25LogTvl: quantile(lt, 0.25),
    q75LogTvl: quantile(lt, 0.75),
  };
}

// Feature library: each term is a function of a peer-like row and the
// training context. The selection protocol below may only pick from these.
interface RowLike { logTvl: number; growth: number | null; chains: number; ageDays: number | null }
const winsor = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const growthFrac = (r: RowLike): number => winsor((r.growth ?? 0) / 100, -0.9, 2);
const logAge = (r: RowLike, ctx: Ctx): number =>
  (r.ageDays != null ? Math.log(r.ageDays) : ctx.medLogAge) - ctx.medLogAge;

const TERMS: Record<string, { label: string; colLabels: string[]; cols: (r: RowLike, ctx: Ctx) => number[] }> = {
  size: { label: 'log TVL (size)', colLabels: ['log TVL (size)'], cols: (r, c) => [r.logTvl - c.medLogTvl] },
  hinge: { label: 'size hinge above the peer median', colLabels: ['size hinge above the peer median'], cols: (r, c) => [Math.max(0, r.logTvl - c.medLogTvl)] },
  quad: { label: 'size squared (curvature)', colLabels: ['size squared (curvature)'], cols: (r, c) => [(r.logTvl - c.medLogTvl) ** 2] },
  growth: { label: '7-day TVL growth', colLabels: ['7-day TVL growth'], cols: (r) => [growthFrac(r)] },
  age: { label: 'log age with no token', colLabels: ['log age with no token'], cols: (r, c) => [logAge(r, c)] },
  chains: { label: 'log chain count', colLabels: ['log chain count'], cols: (r) => [Math.log(r.chains)] },
  growthXsize: { label: 'growth x size', colLabels: ['growth x size'], cols: (r, c) => [growthFrac(r) * (r.logTvl - c.medLogTvl)] },
  ageXband: { label: 'age x large-size band', colLabels: ['age x large-size band'], cols: (r, c) => [logAge(r, c) * (r.logTvl > c.medLogTvl ? 1 : 0)] },
  hingeLo: { label: 'size hinge below the lower quartile', colLabels: ['size hinge below the lower quartile'], cols: (r, c) => [Math.min(0, r.logTvl - c.q25LogTvl)] },
  hingeHi: { label: 'size hinge above the upper quartile', colLabels: ['size hinge above the upper quartile'], cols: (r, c) => [Math.max(0, r.logTvl - c.q75LogTvl)] },
  growthXage: { label: 'growth x age', colLabels: ['growth x age'], cols: (r, c) => [growthFrac(r) * logAge(r, c)] },
  chainsXsize: { label: 'chain count x size', colLabels: ['chain count x size'], cols: (r, c) => [Math.log(r.chains) * (r.logTvl - c.medLogTvl)] },
  bandQ: {
    label: 'size band (quartile steps)', colLabels: ['size band 2 (25th-50th pct)', 'size band 3 (50th-75th pct)', 'size band 4 (top quartile)'],
    cols: (r, c) => [
      r.logTvl >= c.q25LogTvl && r.logTvl < c.medLogTvl ? 1 : 0,
      r.logTvl >= c.medLogTvl && r.logTvl < c.q75LogTvl ? 1 : 0,
      r.logTvl >= c.q75LogTvl ? 1 : 0,
    ],
  },
};
const EXTRA_TERMS = ['hinge', 'quad', 'growth', 'age', 'chains', 'growthXsize', 'ageXband', 'hingeLo', 'hingeHi', 'growthXage', 'chainsXsize', 'bandQ'];

// ------------------------------------------------------- linear algebra

// Gauss-Jordan elimination with partial pivoting on the augmented
// matrix [A | b]. Each pivot row is scaled to a leading 1 and then
// cleared out of every other row, so when the sweep finishes the
// augmented column is the solution vector itself.
function solve(A: number[][], b: number[]): number[] {
  const n = b.length;
  const aug: number[][] = [];
  for (let i = 0; i < n; i++) aug.push([...A[i], b[i]]);
  const swapRows = (u: number, v: number): void => {
    const hold = aug[u];
    aug[u] = aug[v];
    aug[v] = hold;
  };
  for (let p = 0; p < n; p++) {
    // partial pivot: the row below-or-at p with the largest entry in
    // column p (the earliest such row wins a tie)
    let pivotRow = p;
    let pivotSize = Math.abs(aug[p][p]);
    for (let r = p + 1; r < n; r++) {
      const size = Math.abs(aug[r][p]);
      if (size > pivotSize) { pivotSize = size; pivotRow = r; }
    }
    if (pivotRow !== p) swapRows(p, pivotRow);
    const lead = aug[p][p] || 1e-12;
    for (let c = p; c <= n; c++) aug[p][c] = aug[p][c] / lead;
    for (let r = 0; r < n; r++) {
      if (r === p) continue;
      const factor = aug[r][p];
      if (factor === 0) continue;
      for (let c = p; c <= n; c++) aug[r][c] = aug[r][c] - factor * aug[p][c];
    }
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(aug[i][n]);
  return out;
}

// Weighted least squares through the normal equations: accumulate the
// Gram matrix X'WX and the moment vector X'Wy one observation at a
// time, add the ridge penalty to every diagonal entry except the
// intercept's, and hand the finished system to the solver.
function fitWeighted(X: number[][], y: number[], w: number[], ridge = 1e-8): number[] {
  const width = X[0].length;
  const gram: number[][] = [];
  for (let a = 0; a < width; a++) gram.push(new Array(width).fill(0));
  const moment = new Array(width).fill(0);
  X.forEach((xi, i) => {
    const wi = w[i];
    const yi = y[i];
    for (let a = 0; a < width; a++) {
      const wxa = wi * xi[a];
      moment[a] += wxa * yi;
      const grow = gram[a];
      for (let c = 0; c < width; c++) grow[c] += wxa * xi[c];
    }
  });
  for (let a = 1; a < width; a++) gram[a][a] += ridge;
  return solve(gram, moment);
}

const fitOLS = (X: number[][], y: number[]): number[] => {
  const ones: number[] = [];
  for (let i = 0; i < X.length; i++) ones.push(1);
  return fitWeighted(X, y, ones);
};

// Inner product, accumulated left to right in index order.
const dot = (x: number[], beta: number[]): number => {
  let acc = 0;
  for (let j = 0; j < x.length; j++) acc += x[j] * beta[j];
  return acc;
};

// Least-absolute-deviation fit by iteratively reweighted least squares:
// the tests score mean absolute error, so a fit that minimises squared
// error is answering a different question than the tests ask.
function fitL1(X: number[][], y: number[]): number[] {
  let coef = fitOLS(X, y);
  for (let round = 0; round < 40; round++) {
    const resid = y.map((yi, i) => yi - dot(X[i], coef));
    const weights = resid.map((r) => 1 / Math.max(Math.abs(r), 0.05));
    coef = fitWeighted(X, y, weights);
  }
  return coef;
}

// Huber fit: least squares with iteratively reweighted rows, so a handful
// of extreme peers cannot drag the line the way they drag least squares,
// without discarding them the way a hard trim would.
function fitHuber(X: number[][], y: number[]): number[] {
  let coef = fitOLS(X, y);
  for (let round = 0; round < 30; round++) {
    const resid = X.map((xi, i) => y[i] - dot(xi, coef));
    const centre = median(resid);
    const spread = median(resid.map((r) => Math.abs(r - centre))) || 1e-6;
    const cap = 1.345 * 1.4826 * spread;
    const weights = resid.map((r) => {
      const a = Math.abs(r);
      return a <= cap ? 1 : cap / a;
    });
    coef = fitWeighted(X, y, weights);
  }
  return coef;
}

// ------------------------------------------------------------ model specs

export interface ModelSpec {
  terms: string[];
  poolLambda: number | null; // category offsets, shrunk: sum of residuals / (n + lambda)
  slopeLambda: number | null; // category size-slopes, shrunk: sum of x*resid / (sum of x^2 + lambda)
  minMcap: number; // training hygiene: peers below this recorded cap carry no pricing signal
  fit: 'ols' | 'l1' | 'huber' | 'ridge';
  ridge: number; // ridge penalty when fit is 'ridge'
  target: 'ratio' | 'mcap';
  peerCats: 'all' | 'boardish'; // 'boardish' trains only on categories the board itself may rank
  winsor: number; // one-sided quantile for winsorising the training target (0 = off)
}

const baseSpec = (): ModelSpec => ({
  terms: ['size'], poolLambda: null, slopeLambda: null, minMcap: 0,
  fit: 'ols', ridge: 0, target: 'ratio', peerCats: 'all', winsor: 0,
});

interface Fitted {
  predict: (r: RowLike & { cat: string }) => number; // predicted log(mcap / TVL), unclamped
  explain: (r: RowLike & { cat: string }) => {
    intercept: number;
    termContribs: { term: string; label: string; value: number }[];
    catOffset: number;
    catSlopeAdj: number;
  };
  beta: number[];
  catOffsets: Map<string, { offset: number; n: number }>;
  catSlopes: Map<string, { slope: number; n: number }>;
  ctx: Ctx;
  trainUsed: number;
}

function fitModel(spec: ModelSpec, peers: Peer[], trainIdx: number[]): Fitted {
  let idx = trainIdx.filter((i) => peers[i].mcap >= spec.minMcap);
  if (spec.peerCats === 'boardish') idx = idx.filter((i) => !EXCLUDED_CATEGORIES.has(peers[i].cat));
  if (idx.length < 8) idx = trainIdx;
  const train = idx.map((i) => peers[i]);
  const ctx = ctxOf(train);
  const X = train.map((p) => [1, ...spec.terms.flatMap((t) => TERMS[t].cols(p, ctx))]);
  let y = train.map((p) => (spec.target === 'ratio' ? p.yRatio : p.yMcap));
  if (spec.winsor > 0) {
    const lo = quantile(y, spec.winsor);
    const hi = quantile(y, 1 - spec.winsor);
    y = y.map((v) => winsor(v, lo, hi));
  }
  let beta: number[];
  if (spec.fit === 'l1') beta = fitL1(X, y);
  else if (spec.fit === 'huber') beta = fitHuber(X, y);
  else if (spec.fit === 'ridge') beta = fitWeighted(X, y, X.map(() => 1), spec.ridge);
  else beta = fitOLS(X, y);
  const resid = train.map((p, k) => y[k] - dot(X[k], beta));
  const catOffsets = new Map<string, { offset: number; n: number }>();
  if (spec.poolLambda != null) {
    const sums = new Map<string, { sum: number; n: number }>();
    train.forEach((p, k) => {
      const cur = sums.get(p.cat) ?? { sum: 0, n: 0 };
      cur.sum += resid[k];
      cur.n += 1;
      sums.set(p.cat, cur);
    });
    for (const [cat, { sum, n }] of sums) catOffsets.set(cat, { offset: sum / (n + spec.poolLambda), n });
  }
  const catSlopes = new Map<string, { slope: number; n: number }>();
  if (spec.slopeLambda != null) {
    const sums = new Map<string, { sxr: number; sxx: number; n: number }>();
    train.forEach((p, k) => {
      const x = p.logTvl - ctx.medLogTvl;
      const r = resid[k] - (catOffsets.get(p.cat)?.offset ?? 0);
      const cur = sums.get(p.cat) ?? { sxr: 0, sxx: 0, n: 0 };
      cur.sxr += x * r;
      cur.sxx += x * x;
      cur.n += 1;
      sums.set(p.cat, cur);
    });
    for (const [cat, { sxr, sxx, n }] of sums) catSlopes.set(cat, { slope: sxr / (sxx + spec.slopeLambda), n });
  }
  return {
    beta,
    catOffsets,
    catSlopes,
    ctx,
    trainUsed: train.length,
    predict: (r) => {
      const x = [1, ...spec.terms.flatMap((t) => TERMS[t].cols(r, ctx))];
      let pred = dot(x, beta);
      pred += catOffsets.get(r.cat)?.offset ?? 0;
      pred += (catSlopes.get(r.cat)?.slope ?? 0) * (r.logTvl - ctx.medLogTvl);
      return spec.target === 'ratio' ? pred : pred - r.logTvl;
    },
    explain: (r) => {
      // Per-term contributions, so a row's printed arithmetic adds up:
      // intercept + each term + the two category layers = the prediction
      // (before clamping to the peers' observed multiple range).
      const termContribs: { term: string; label: string; value: number }[] = [];
      let k = 1;
      for (const t of spec.terms) {
        const cols = TERMS[t].cols(r, ctx);
        let v = 0;
        for (let j = 0; j < cols.length; j++) v += beta[k + j] * cols[j];
        termContribs.push({ term: t, label: TERMS[t].label, value: v });
        k += cols.length;
      }
      return {
        intercept: beta[0],
        termContribs,
        catOffset: catOffsets.get(r.cat)?.offset ?? 0,
        catSlopeAdj: (catSlopes.get(r.cat)?.slope ?? 0) * (r.logTvl - ctx.medLogTvl),
      };
    },
  };
}

// ------------------------------------------------------- the two held-out tests

const WF_MIN_TRAIN = 20;

function evaluate(spec: ModelSpec, peers: Peer[], ratioMin: number, ratioMax: number): { loo: number; wf: number } {
  const clamp = (v: number): number => Math.min(ratioMax, Math.max(ratioMin, v));
  const absErr = (pred: number, peer: Peer): number => Math.abs(clamp(pred) - peer.yRatio);
  // Leave-one-out: refit without each peer in turn and score the
  // held-out peer's recorded multiple against the clamped prediction.
  let looTotal = 0;
  peers.forEach((peer, i) => {
    const rest: number[] = [];
    peers.forEach((_, j) => { if (j !== i) rest.push(j); });
    looTotal += absErr(fitModel(spec, peers, rest).predict(peer), peer);
  });
  const loo = looTotal / peers.length;
  // Walk-forward: in listing order, each dated peer is scored by a
  // model fitted only on the peers listed before it.
  const dated = peers.map((p, i) => i).filter((i) => peers[i].listed != null)
    .sort((a, b) => (peers[a].listed! < peers[b].listed! ? -1 : 1));
  let wfTotal = 0;
  let wfCount = 0;
  for (let t = WF_MIN_TRAIN; t < dated.length; t++) {
    const target = peers[dated[t]];
    const fitted = fitModel(spec, peers, dated.slice(0, t));
    wfTotal += absErr(fitted.predict(target), target);
    wfCount++;
  }
  return { loo, wf: wfCount ? wfTotal / wfCount : NaN };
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
  reference: { loo: number; wf: number }; // the size-only model (radar-3's)
  baseline: { loo: number; wf: number };
  looResiduals: { resid: number; cat: string }[];
  range: {
    lo: number; hi: number; coverage: number;
    plainLo: number; plainHi: number; plainCoverage: number; target: number;
    coverageSmall: number; coverageLarge: number; // split at the peers' median TVL
  };
}

const specLabel = (s: ModelSpec): string => {
  const parts = s.terms.length ? s.terms.map((t) => TERMS[t].label).join(' + ') : 'intercept only';
  const pool = s.poolLambda != null ? ` + category offsets (shrinkage ${s.poolLambda})` : '';
  const slope = s.slopeLambda != null ? ` + category slopes (shrinkage ${s.slopeLambda})` : '';
  const hyg = s.minMcap > 0 ? `, fit on peers >= $${(s.minMcap / 1000).toFixed(0)}k` : '';
  const cats = s.peerCats === 'boardish' ? ', board categories only' : '';
  const win = s.winsor > 0 ? `, target winsorised at ${(s.winsor * 100).toFixed(0)}%` : '';
  const fit = s.fit === 'l1' ? ', least-absolute-deviation fit'
    : s.fit === 'huber' ? ', Huber robust fit'
    : s.fit === 'ridge' ? `, ridge fit (penalty ${s.ridge})` : '';
  const tgt = s.target === 'mcap' ? ', target log market cap' : '';
  return parts + pool + slope + hyg + cats + win + fit + tgt;
};

// The one adoption rule, applied at every stage: a candidate replaces the
// current model only if it beats it on BOTH held-out tests by more than
// floating-point dust (0.0005), or beats leave-one-out by a real margin
// (0.004) while walk-forward does not slip by more than 0.002. When several
// candidates in a stage clear the rule, the one with the best leave-one-out
// is adopted; the rest are published as dropped.
function clearsRule(c: { loo: number; wf: number }, cur: { loo: number; wf: number }): 'pareto' | 'bigwin' | null {
  if (c.loo <= cur.loo - 0.0005 && c.wf <= cur.wf - 0.0005) return 'pareto';
  if (c.loo <= cur.loo - 0.004 && c.wf <= cur.wf + 0.002) return 'bigwin';
  return null;
}

function selectValueModel(peers: Peer[], ratioMin: number, ratioMax: number): ValueModel {
  const selection: SelectionRow[] = [];
  const ev = (spec: ModelSpec) => evaluate(spec, peers, ratioMin, ratioMax);
  const interceptSpec: ModelSpec = { ...baseSpec(), terms: [] };
  const baseline = ev(interceptSpec);
  selection.push({ stage: 'reference', label: specLabel(interceptSpec), ...baseline, verdict: 'the floor every model must beat' });
  const refSpec = baseSpec();
  const reference = ev(refSpec);
  selection.push({ stage: 'reference', label: specLabel(refSpec) + ' — the model radar-3 shipped', ...reference, verdict: 'reference' });

  let current: ModelSpec = refSpec;
  let currentScore = reference;

  // One stage: evaluate every candidate against the current model, adopt
  // the best leave-one-out among those that clear the adoption rule.
  const runStage = (stage: string, candidates: ModelSpec[], keptWhy: string): void => {
    const scored = candidates.map((spec) => ({ spec, score: ev(spec) }));
    const start = selection.length;
    for (const { spec, score } of scored) {
      selection.push({ stage, label: specLabel(spec), ...score, verdict: 'tested' });
    }
    const qualifiers = scored.filter(({ score }) => clearsRule(score, currentScore) != null);
    if (!qualifiers.length) {
      for (let i = start; i < selection.length; i++) {
        selection[i].verdict = 'dropped — did not clear the adoption rule against the current model';
      }
      return;
    }
    qualifiers.sort((a, b) => a.score.loo - b.score.loo);
    const winner = qualifiers[0];
    const how = clearsRule(winner.score, currentScore);
    for (let i = start; i < selection.length; i++) {
      const row = selection[i];
      if (row.label === specLabel(winner.spec)) {
        row.verdict = `kept — ${keptWhy}; clears the rule (${how === 'pareto' ? 'better on both tests' : 'leave-one-out better by a real margin, walk-forward held'})`;
      } else if (scored.some(({ spec, score }) => specLabel(spec) === row.label && clearsRule(score, currentScore) != null)) {
        row.verdict = 'dropped — cleared the rule, but a sibling in its stage scored better on leave-one-out';
      } else {
        row.verdict = 'dropped — did not clear the adoption rule against the current model';
      }
    }
    current = winner.spec;
    currentScore = winner.score;
  };

  // Stage B: the category offset layer — pooled category offsets over the
  // size term, crossed with the training-hygiene floor on recorded cap.
  const stageB: ModelSpec[] = [];
  for (const minMcap of [0, 100_000, 250_000]) {
    for (const poolLambda of [4, 8, 16, 32]) {
      stageB.push({ ...baseSpec(), poolLambda, minMcap });
    }
  }
  runStage('category offsets', stageB, 'best of the offset grid');

  // Stage C: one extra term at a time on top of the current model,
  // greedily, at most two adoptions.
  const remaining = [...EXTRA_TERMS];
  for (let round = 0; round < 2; round++) {
    const before = current;
    runStage('extra term', remaining.map((t) => ({ ...current, terms: [...current.terms, t] })), 'the round’s best extra term');
    if (current === before) break;
    const adopted = current.terms[current.terms.length - 1];
    remaining.splice(remaining.indexOf(adopted), 1);
  }

  // Stage D: the category slope layer — each category also gets its own
  // size slope, shrunk toward the global slope — tried on top of the
  // adopted layers, and on its own (offsets off) for comparison.
  const stageD: ModelSpec[] = [8, 16, 32, 48, 64].map((slopeLambda) => ({ ...current, slopeLambda }));
  stageD.push({ ...current, poolLambda: null, slopeLambda: 32 });
  stageD.push({ ...current, poolLambda: null, slopeLambda: 64 });
  runStage('category slopes', stageD, 'best of the slope grid');

  // Stage E: re-cross the offset layer now that the later layers exist —
  // a lighter or heavier offset shrinkage, or the higher hygiene floor,
  // with everything else kept.
  const stageE: ModelSpec[] = [];
  for (const poolLambda of [4, 16]) {
    if (poolLambda !== current.poolLambda) stageE.push({ ...current, poolLambda });
  }
  for (const poolLambda of [4, 8]) {
    if (!(poolLambda === current.poolLambda && current.minMcap === 250_000)) {
      stageE.push({ ...current, poolLambda, minMcap: 250_000 });
    }
  }
  if (stageE.length) runStage('layer re-cross', stageE, 'best of the re-cross');

  // Stage F: the fit itself — least absolute deviation, Huber, ridge at
  // two penalties, and the alternative target (log market cap instead of
  // the ratio). The two targets are the same model reparameterised, so a
  // hair's-breadth difference is floating-point dust, not evidence: the
  // rule's 0.0005 dust margin is what keeps the twin out.
  const stageF: ModelSpec[] = [
    { ...current, fit: 'l1' },
    { ...current, fit: 'huber' },
    { ...current, fit: 'ridge', ridge: 3 },
    { ...current, fit: 'ridge', ridge: 30 },
    { ...current, target: 'mcap' },
  ].filter((s) => !(s.fit === current.fit && s.target === current.target));
  runStage('fit variant', stageF, 'best of the fit variants');

  // Stage G: training hygiene — restrict the peer set to the categories
  // the board itself may rank, or winsorise the training target.
  const stageG: ModelSpec[] = [
    { ...current, peerCats: 'boardish' },
    { ...current, winsor: 0.01 },
  ];
  runStage('training hygiene', stageG, 'best of the hygiene variants');

  const fitted = fitModel(current, peers, peers.map((_, i) => i));
  const clamp = (v: number): number => Math.min(ratioMax, Math.max(ratioMin, v));
  const looResiduals = peers.map((p, i) => {
    const trainIdx = peers.map((_, j) => j).filter((j) => j !== i);
    return { resid: p.yRatio - clamp(fitModel(current, peers, trainIdx).predict(p)), cat: p.cat };
  });
  // Conformal central interval: the finite-sample correction widens the
  // residual quantiles so the printed range covers what it claims.
  const ordered = looResiduals.map((r) => r.resid).sort((a, b) => a - b);
  const nResid = ordered.length;
  const conformalIdx = (q: number): number =>
    Math.min(nResid - 1, Math.max(0, Math.ceil((nResid + 1) * q) - 1));
  const lo = ordered[conformalIdx(0.05)];
  const hi = ordered[conformalIdx(0.95)];
  const plainLo = ordered[Math.floor(0.05 * nResid)];
  const plainHi = ordered[Math.min(nResid - 1, Math.floor(0.95 * nResid))];
  // Coverage is a straight count of residuals inside the interval.
  const cover = (a: number, b: number): number => {
    let inside = 0;
    for (const r of looResiduals) if (r.resid >= a && r.resid <= b) inside++;
    return inside / nResid;
  };
  const medTvl = median(peers.map((p) => p.tvl));
  // The same count restricted to one side of the peers' median TVL;
  // residuals are indexed by the peer's own position, so one pass
  // over the peers with their indices settles both halves.
  const coverSplit = (small: boolean): number => {
    let members = 0;
    let inside = 0;
    peers.forEach((p, i) => {
      if ((p.tvl < medTvl) !== small) return;
      members++;
      const r = looResiduals[i].resid;
      if (r >= lo && r <= hi) inside++;
    });
    return members ? inside / members : NaN;
  };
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
      coverageSmall: coverSplit(true),
      coverageLarge: coverSplit(false),
    },
  };
}

// ------------------------------------------------------------------- odds

interface OddsRow {
  cat: string;
  ageBand: string;
  tvlBand: string;
  has: number;
  fitted: number; // the value model's fitted log ratio for this protocol (leave-one-out for peers)
}

const ageBandOf = (ageDays: number | null): string =>
  ageDays == null ? 'unknown' : ageDays < 365 ? '<1y' : ageDays < 730 ? '1-2y' : ageDays < 1460 ? '2-4y' : '4y+';
const tvlBandOf = (tvl: number): string =>
  tvl < 1e7 ? '<$10M' : tvl < 5e7 ? '$10-50M' : tvl < 2e8 ? '$50-200M' : '$200M+';

export interface IsoBlock { from: number; to: number; value: number; n: number; actual: number }
export interface OddsCandidate { label: string; brier: number; adopted: boolean }

export interface OddsModel {
  weight: number;
  minCell: number;
  brier: number; // the adopted pipeline's honest (second-level) leave-one-out Brier
  rawBrier: number; // the cell model alone, leave-one-out
  baseRate: number;
  baseBrier: number;
  grid: { weight: number; minCell: number; brier: number }[];
  calibration: { meanPred: number; actual: number; n: number }[];
  candidates: OddsCandidate[];
  method: string;
  isoBlocks: IsoBlock[];
  predict: (cat: string, ageBand: string, tvlBand: string, fitted: number) => number;
}

// Isotonic regression by pool-adjacent-violators: the least-squares
// monotone recalibration of a set of predictions against their outcomes.
function fitIsotonic(xs: number[], ys: number[]): { x0: number; x1: number; value: number; n: number; sum: number }[] {
  const order = xs.map((x, i) => ({ x, y: ys[i] })).sort((a, b) => a.x - b.x);
  // Blocks under construction carry only their span, outcome sum and
  // count; a block's fitted level is sum / count, computed on demand.
  // Each point enters as its own block, then merges downward while the
  // block beneath it sits at a higher level than it does.
  const spans: { x0: number; x1: number; n: number; sum: number }[] = [];
  const level = (b: { n: number; sum: number }): number => b.sum / b.n;
  for (const pt of order) {
    spans.push({ x0: pt.x, x1: pt.x, n: 1, sum: pt.y });
    while (spans.length > 1 && level(spans[spans.length - 2]) > level(spans[spans.length - 1])) {
      const top = spans.pop()!;
      const under = spans[spans.length - 1];
      under.sum += top.sum;
      under.n += top.n;
      under.x1 = top.x1;
    }
  }
  return spans.map((b) => ({ x0: b.x0, x1: b.x1, value: b.sum / b.n, n: b.n, sum: b.sum }));
}
type IsoBlocks = ReturnType<typeof fitIsotonic>;
// The fitted map is a step function: the value at x is the level of
// the last block whose span starts at or before x — found by walking
// the blocks from the top down. Below the first block's start, the
// original scan leaves its initial value, the final block's level.
const applyIsotonic = (blocks: IsoBlocks, x: number): number => {
  if (!blocks.length) return 0;
  for (let i = blocks.length - 1; i >= 0; i--) {
    if (x >= blocks[i].x0) return blocks[i].value;
  }
  return blocks[blocks.length - 1].value;
};

function buildOdds(rows: OddsRow[]): OddsModel {
  const baseRate = rows.reduce((s, r) => s + r.has, 0) / rows.length;
  const rate = (set: OddsRow[]): number => (set.length ? set.reduce((s, r) => s + r.has, 0) / set.length : baseRate);
  const bound = (p: number): number => Math.min(0.99, Math.max(0.01, p));
  const sumHas = (set: OddsRow[]): number => set.reduce((s, r) => s + r.has, 0);
  const predictFrom = (train: OddsRow[], t: OddsRow, weight: number, minCell: number): number => {
    // One pass over the training rows collects the three nested
    // groups the shrinkage cascade can speak from: the exact cell,
    // its category x age band, and the whole category.
    const cell: OddsRow[] = [];
    const catAge: OddsRow[] = [];
    const catOnly: OddsRow[] = [];
    for (const r of train) {
      if (r.cat !== t.cat) continue;
      catOnly.push(r);
      if (r.ageBand !== t.ageBand) continue;
      catAge.push(r);
      if (r.tvlBand === t.tvlBand) cell.push(r);
    }
    // The finest group with enough members speaks, shrunk toward the
    // next coarser group's rate; below that, the category rate shrunk
    // toward the snapshot-wide base rate.
    let p: number;
    if (cell.length >= minCell) p = (sumHas(cell) + weight * rate(catAge)) / (cell.length + weight);
    else if (catAge.length) p = (sumHas(catAge) + weight * rate(catOnly)) / (catAge.length + weight);
    else p = (sumHas(catOnly) + weight * baseRate) / (catOnly.length + weight);
    // A finite record never proves a probability of exactly 0 or 1: when
    // every look-alike in the fallback group sits on one side, the raw
    // smoothing formula returns the boundary itself. Bound it.
    return bound(p);
  };
  // Leave-one-out Brier for one pair of smoothing knobs: every row is
  // predicted from all the others and the squared errors averaged.
  const looBrier = (weight: number, minCell: number): number => {
    let total = 0;
    for (let i = 0; i < rows.length; i++) {
      const rest: OddsRow[] = [];
      for (let j = 0; j < rows.length; j++) if (j !== i) rest.push(rows[j]);
      const err = predictFrom(rest, rows[i], weight, minCell) - rows[i].has;
      total += err ** 2;
    }
    return total / rows.length;
  };
  const grid: OddsModel['grid'] = [];
  let best: { weight: number; minCell: number; brier: number } | null = null;
  for (const weight of [5, 10, 20]) {
    for (const minCell of [8, 12, 20]) {
      const brier = looBrier(weight, minCell);
      grid.push({ weight, minCell, brier });
      // strict improvement only: a tie keeps the earlier, gentler pair
      if (best == null || brier < best.brier) best = { weight, minCell, brier };
    }
  }
  const chosen = best!;
  const cellLoo = rows.map((t, i) => predictFrom(rows.filter((_, j) => j !== i), t, chosen.weight, chosen.minCell));
  const brierOf = (preds: number[]): number => preds.reduce((s, p, i) => s + (p - rows[i].has) ** 2, 0) / rows.length;

  // Calibration of the raw cell model, by predicted decile (as measured).
  const deciles = cellLoo.map((p, i) => ({ p, has: rows[i].has })).sort((a, b) => a.p - b.p);
  const calibration: OddsModel['calibration'] = [];
  for (let d = 0; d < 10; d++) {
    const from = Math.floor((d * rows.length) / 10);
    const to = Math.floor(((d + 1) * rows.length) / 10);
    let pSum = 0;
    let hSum = 0;
    for (let i = from; i < to; i++) { pSum += deciles[i].p; hSum += deciles[i].has; }
    calibration.push({ meanPred: pSum / (to - from), actual: hSum / (to - from), n: to - from });
  }

  // --- recalibration candidates, each scored honestly -------------------
  // A recalibration is scored by a SECOND level of leave-one-out: the
  // recalibrator for a held-out protocol is fitted on the other protocols'
  // leave-one-out predictions only, then applied to the held-out one.
  const secondLevelBrier = (fitApply: (trainPreds: number[], trainHas: number[], x: number) => number, preds: number[]): number => {
    let s = 0;
    rows.forEach((t, i) => {
      const trainPreds = preds.filter((_, j) => j !== i);
      const trainHas = rows.filter((_, j) => j !== i).map((r) => r.has);
      s += (bound(fitApply(trainPreds, trainHas, preds[i])) - t.has) ** 2;
    });
    return s / rows.length;
  };
  // fitted-value bands (quartiles of the value model's fitted log ratio)
  const sortedFit = [...rows.map((r) => r.fitted)].sort((a, b) => a - b);
  const fq = (f: number): number => sortedFit[Math.min(sortedFit.length - 1, Math.floor(f * sortedFit.length))];
  const bandOf = (v: number): number => (v < fq(0.25) ? 0 : v < fq(0.5) ? 1 : v < fq(0.75) ? 2 : 3);
  const bands = rows.map((r) => bandOf(r.fitted));
  const blendLoo = (alpha: number): number[] => rows.map((t, i) => {
    const others = rows.filter((r, j) => j !== i && bands[j] === bands[i]);
    const pBand = (others.reduce((x, r) => x + r.has, 0) + 10 * baseRate) / (others.length + 10);
    return bound((1 - alpha) * cellLoo[i] + alpha * bound(pBand));
  });
  const plattFit = (xs: number[], ys: number[]): { a: number; b: number } => {
    const logit = (p: number): number => Math.log(p / (1 - p));
    let a = 0;
    let b = 0;
    const X = xs.map(logit);
    for (let it = 0; it < 60; it++) {
      let g0 = 0, g1 = 0, h00 = 0, h01 = 0, h11 = 0;
      X.forEach((x, i) => {
        const z = a + b * x;
        const p = 1 / (1 + Math.exp(-z));
        const w = p * (1 - p);
        const d = p - ys[i];
        g0 += d; g1 += d * x; h00 += w; h01 += w * x; h11 += w * x * x;
      });
      const det = h00 * h11 - h01 * h01 || 1e-12;
      const da = (h11 * g0 - h01 * g1) / det;
      const db = (h00 * g1 - h01 * g0) / det;
      a -= da; b -= db;
      if (Math.abs(da) + Math.abs(db) < 1e-10) break;
    }
    return { a, b };
  };
  const logit = (p: number): number => Math.log(p / (1 - p));

  const blend15 = blendLoo(0.15);
  const blend30 = blendLoo(0.3);
  const candDefs: { label: string; brier: number; kind: string }[] = [
    { label: 'cell model alone', brier: chosen.brier, kind: 'cell' },
    { label: 'cell + fitted-value band blend (15%)', brier: brierOf(blend15), kind: 'blend15' },
    { label: 'cell + fitted-value band blend (30%)', brier: brierOf(blend30), kind: 'blend30' },
    {
      label: 'cell + Platt recalibration', kind: 'platt',
      brier: secondLevelBrier((tp, th, x) => { const { a, b } = plattFit(tp, th); return 1 / (1 + Math.exp(-(a + b * logit(x)))); }, cellLoo),
    },
    {
      label: 'cell + isotonic recalibration', kind: 'isotonic',
      brier: secondLevelBrier((tp, th, x) => applyIsotonic(fitIsotonic(tp, th), x), cellLoo),
    },
    {
      label: 'blend (15%) + isotonic recalibration', kind: 'blend15isotonic',
      brier: secondLevelBrier((tp, th, x) => applyIsotonic(fitIsotonic(tp, th), x), blend15),
    },
  ];
  candDefs.sort((a, b) => a.brier - b.brier);
  const winner = candDefs[0];
  const adoptedKind = winner.brier <= chosen.brier - 0.0005 ? winner.kind : 'cell';
  const adoptedBrier = adoptedKind === 'cell' ? chosen.brier : winner.brier;
  const candidates: OddsCandidate[] = candDefs.map((c) => ({
    label: c.label, brier: c.brier, adopted: c.kind === adoptedKind,
  }));
  const method = (candDefs.find((c) => c.kind === adoptedKind) ?? candDefs[0]).label;

  // The shipped recalibrator is fitted on ALL leave-one-out predictions
  // (the standard stacking arrangement: the map is trained on out-of-fold
  // predictions, then applied to the full-data cell predictions).
  const shipPreds = adoptedKind.startsWith('blend') ? blend15 : cellLoo;
  const isoFull = adoptedKind.includes('isotonic') ? fitIsotonic(shipPreds, rows.map((r) => r.has)) : null;
  const plattFull = adoptedKind === 'platt' ? plattFit(cellLoo, rows.map((r) => r.has)) : null;
  const isoBlocks: IsoBlock[] = isoFull
    ? isoFull.map((b) => ({ from: b.x0, to: b.x1, value: b.value, n: b.n, actual: b.sum / b.n }))
    : [];
  const blendAlpha = adoptedKind.startsWith('blend') ? 0.15 : 0;

  const predict = (cat: string, ageBand: string, tvlBand: string, fitted: number): number => {
    let p = predictFrom(rows, { cat, ageBand, tvlBand, has: 0, fitted }, chosen.weight, chosen.minCell);
    if (blendAlpha > 0) {
      const band = bandOf(fitted);
      const inBand = rows.filter((r, j) => bands[j] === band);
      const pBand = (inBand.reduce((x, r) => x + r.has, 0) + 10 * baseRate) / (inBand.length + 10);
      p = bound((1 - blendAlpha) * p + blendAlpha * bound(pBand));
    }
    if (isoFull) p = applyIsotonic(isoFull, p);
    if (plattFull) p = 1 / (1 + Math.exp(-(plattFull.a + plattFull.b * logit(p))));
    return bound(p);
  };

  return {
    weight: chosen.weight,
    minCell: chosen.minCell,
    brier: adoptedBrier,
    rawBrier: chosen.brier,
    baseRate,
    baseBrier: rows.reduce((s, r) => s + (baseRate - r.has) ** 2, 0) / rows.length,
    grid,
    calibration,
    candidates,
    method,
    isoBlocks,
    predict,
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
  const firstChain = p.chains[0] ?? 'Ethereum';
  const perTx = gasOf(firstChain);
  const slots: PlanSlots = { name: p.name, chain: firstChain, gas: perTx.toFixed(2), cat: catOf(p) };
  // The cost of carrying deployed capital for the campaign: the
  // annual rate applied over the campaign's share of a year.
  const carryCost = (capital: number): number =>
    capital * ASSUMPTIONS.capitalRate * (ASSUMPTIONS.campaignWeeks / 52);
  const gasUsd = ASSUMPTIONS.txPerPlan * perTx;
  const minCapital = MIN_CAPITAL[family];
  const expectedCapture = implied * ASSUMPTIONS.captureShare * odds;
  const netUsd = expectedCapture - gasUsd - carryCost(minCapital);
  const netPerHour = netUsd / ASSUMPTIONS.hours;
  let verdict: string;
  if (netPerHour >= 25) verdict = 'Farm first';
  else if (netPerHour >= 8) verdict = 'Worth farming';
  else if (netPerHour >= 0) verdict = 'Marginal';
  else verdict = 'Skip unless early';
  const tiers = ASSUMPTIONS.tiers.map((capital) => {
    const carryUsd = carryCost(capital);
    return {
      capital,
      executable: capital >= minCapital,
      carryUsd,
      netPerHour: (expectedCapture - gasUsd - carryUsd) / ASSUMPTIONS.hours,
    };
  });
  const steps = STEP_TEMPLATES[family].map((f) => f(slots));
  return { steps, gasUsd, minCapital, expectedCapture, netUsd, netPerHour, verdict, tiers };
}

// ------------------------------------------------------------------ board

export interface PeerComp { slug: string; name: string; tvl_usd: number; mcap_usd: number; multiple: number }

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
  peers: PeerComp[];
  breakdown: {
    intercept: number;
    terms: { term: string; label: string; value: number }[]; // each term's contribution to the log ratio
    categoryOffset: number;
    categorySlope: number; // the slope layer's contribution for this row
    predictedLogRatio: number; // the clamped prediction the implied value uses
  };
}

export interface SensitivityRow {
  slug: string;
  name: string;
  rank: number;
  implied_value_usd: number;
  down: { tvFactor: number; implied_value_usd: number; rank: number };
  up: { tvFactor: number; implied_value_usd: number; rank: number };
}

export interface Radar {
  asOf: string;
  floorUsd: number;
  integrity: Integrity;
  rows: BoardRow[];
  sensitivity: SensitivityRow[];
  model: {
    description: string;
    peers: number; // protocols whose token already trades (the fitting universe)
    trainUsed: number; // peers the adopted model actually trained on, after its hygiene floor
    coefficients: { name: string; value: number }[];
    selection: SelectionRow[];
    reference: { loo: number; wf: number };
    baseline: { loo: number; wf: number };
    finalScore: { loo: number; wf: number };
    range: ValueModel['range'];
    categories: { category: string; peers: number; offset: number; slope: number; multiple: number }[];
  };
  odds: {
    weight: number; minCell: number; brier: number; rawBrier: number; baseRate: number; baseBrier: number;
    grid: OddsModel['grid']; calibration: OddsModel['calibration'];
    candidates: OddsCandidate[]; method: string; isoBlocks: IsoBlock[];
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
  const rowLikeOf = (p: Protocol): RowLike & { cat: string } => ({
    logTvl: Math.log(p.tvl_usd), growth: p.change_7d, chains: p.chains.length,
    ageDays: ageDaysOf(p, asOfMs), cat: catOf(p),
  });

  // The value model's fitted log ratio for every protocol: leave-one-out
  // for the peers (so the odds model's band feature never sees its own
  // outcome), the full fit for everyone else.
  const peerIdxBySlug = new Map(peers.map((p, i) => [p.slug, i]));
  const fittedBySlug = new Map<string, number>();
  for (const p of snapshot.protocols) {
    const i = peerIdxBySlug.get(p.slug);
    if (i == null) {
      fittedBySlug.set(p.slug, model.fitted.predict(rowLikeOf(p)));
    } else {
      const trainIdx = peers.map((_, j) => j).filter((j) => j !== i);
      fittedBySlug.set(p.slug, fitModel(model.spec, peers, trainIdx).predict(peers[i]));
    }
  }

  // odds over the whole snapshot
  const oddsRows: OddsRow[] = snapshot.protocols.map((p) => ({
    cat: catOf(p), ageBand: ageBandOf(ageDaysOf(p, asOfMs)), tvlBand: tvlBandOf(p.tvl_usd),
    has: hasToken(p) ? 1 : 0, fitted: fittedBySlug.get(p.slug) ?? 0,
  }));
  const odds = buildOdds(oddsRows);

  // Peer comps: the three nearest live peers a reader would price this
  // protocol against. Distance is in log TVL (size is what the multiple
  // prices), with a half-log preference for the same category, and the
  // categories the board itself sets aside (bridges, exchanges, staking
  // wrappers) never serve as comps — their multiples price a different
  // claim. Slug is the deterministic tie-break. (First version sorted
  // category-first at any distance, which paired a $2.75B curator with an
  // $11.8M same-category namesake — a look-alike in name only.)
  const peerCompsOf = (p: Protocol): PeerComp[] => {
    const lt = Math.log(p.tvl_usd);
    return peers
      .filter((q) => !EXCLUDED_CATEGORIES.has(q.cat))
      .map((q) => ({
        q,
        score: Math.abs(q.logTvl - lt) + (q.cat === catOf(p) ? 0 : 0.5),
      }))
      .sort((a, b) => (a.score !== b.score ? a.score - b.score : a.q.slug < b.q.slug ? -1 : 1))
      .slice(0, 3)
      .map(({ q }) => ({ slug: q.slug, name: q.slug, tvl_usd: q.tvl, mcap_usd: q.mcap, multiple: q.mcap / q.tvl }));
  };
  const peerNameBySlug = new Map(snapshot.protocols.map((p) => [p.slug, p.name]));

  // board rows
  const rows: BoardRow[] = eligible.map((p) => {
    const rowLike = rowLikeOf(p);
    const predRaw = model.fitted.predict(rowLike);
    const pred = clamp(predRaw);
    const multiple = Math.exp(pred);
    const implied = Math.max(1, Math.round(p.tvl_usd * multiple));
    const o = odds.predict(catOf(p), ageBandOf(ageDaysOf(p, asOfMs)), tvlBandOf(p.tvl_usd), fittedBySlug.get(p.slug) ?? 0);
    const plan = farmPlan(p, implied, o);
    const ex = model.fitted.explain(rowLike);
    const comps = peerCompsOf(p).map((c) => ({ ...c, name: peerNameBySlug.get(c.slug) ?? c.slug }));
    return {
      slug: p.slug, name: p.name, rank: 0, implied_value_usd: implied, farm_steps: plan.steps,
      category: catOf(p), chains: p.chains, tvl_usd: p.tvl_usd, change_7d: p.change_7d,
      watchlist: watchlist.has(p.slug), multiple,
      range_low_usd: Math.max(1, Math.round(p.tvl_usd * Math.exp(pred + model.range.lo))),
      range_high_usd: Math.round(p.tvl_usd * Math.exp(pred + model.range.hi)),
      odds: o, verdict: plan.verdict, net_per_hour: plan.netPerHour, min_capital: plan.minCapital,
      gas_usd: plan.gasUsd, tiers: plan.tiers, peers: comps,
      breakdown: {
        intercept: ex.intercept, terms: ex.termContribs,
        categoryOffset: ex.catOffset, categorySlope: ex.catSlopeAdj,
        predictedLogRatio: pred,
      },
    };
  }).sort((a, b) => b.implied_value_usd - a.implied_value_usd || (a.slug < b.slug ? -1 : 1));
  rows.forEach((r, i) => { r.rank = i + 1; });

  // sensitivity: shock each top-10 protocol's TVL by a fifth each way,
  // refit nothing — the same fitted model prices the shocked size — and
  // recount its rank against the unshocked board.
  const sensitivity: SensitivityRow[] = rows.slice(0, 10).map((r) => {
    const p = snapshot.protocols.find((q) => q.slug === r.slug)!;
    const shocked = (factor: number): { implied_value_usd: number; rank: number } => {
      const tvl2 = p.tvl_usd * factor;
      const rl: RowLike & { cat: string } = { ...rowLikeOf(p), logTvl: Math.log(tvl2) };
      const implied2 = Math.max(1, Math.round(tvl2 * Math.exp(clamp(model.fitted.predict(rl)))));
      const rank2 = 1 + rows.filter((o) => o.slug !== r.slug && o.implied_value_usd > implied2).length;
      return { implied_value_usd: implied2, rank: rank2 };
    };
    const down = shocked(0.8);
    const up = shocked(1.2);
    return {
      slug: r.slug, name: r.name, rank: r.rank, implied_value_usd: r.implied_value_usd,
      down: { tvFactor: 0.8, ...down }, up: { tvFactor: 1.2, ...up },
    };
  });

  const totalImplied = rows.reduce((s, r) => s + r.implied_value_usd, 0);
  const checksum = createHash('sha256')
    .update(rows.map((r) => `${r.slug}|${r.rank}|${r.implied_value_usd}`).join('\n'))
    .digest('hex');

  const catNames = new Set([...model.fitted.catOffsets.keys(), ...model.fitted.catSlopes.keys()]);
  const categories = [...catNames]
    .map((category) => {
      const off = model.fitted.catOffsets.get(category);
      const slo = model.fitted.catSlopes.get(category);
      return {
        category, peers: Math.max(off?.n ?? 0, slo?.n ?? 0),
        offset: off?.offset ?? 0, slope: slo?.slope ?? 0,
        multiple: Math.exp(off?.offset ?? 0),
      };
    })
    .sort((a, b) => b.multiple - a.multiple);

  // coefficient names follow the model's column layout
  const coefficients: { name: string; value: number }[] = [
    { name: 'intercept (log ratio at the median peer TVL)', value: model.fitted.beta[0] },
  ];
  {
    let k = 1;
    for (const t of model.spec.terms) {
      for (const cl of TERMS[t].colLabels) {
        coefficients.push({ name: cl, value: model.fitted.beta[k] });
        k++;
      }
    }
  }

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
    sensitivity,
    model: {
      description: specLabel(model.spec),
      peers: peers.length,
      trainUsed: model.fitted.trainUsed,
      coefficients,
      selection: model.selection,
      reference: model.reference,
      baseline: model.baseline,
      finalScore: model.finalScore,
      range: model.range,
      categories,
    },
    odds: {
      weight: odds.weight, minCell: odds.minCell, brier: odds.brier, rawBrier: odds.rawBrier,
      baseRate: odds.baseRate, baseBrier: odds.baseBrier, grid: odds.grid, calibration: odds.calibration,
      candidates: odds.candidates, method: odds.method, isoBlocks: odds.isoBlocks,
    },
    assumptions: ASSUMPTIONS,
  };
}
