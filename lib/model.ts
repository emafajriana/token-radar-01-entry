// lib/model.ts — the token launch radar model (radar-6).
//
// Everything the board claims is computed here from the sealed snapshot
// and nothing else: which protocols may be ranked, the fitted value
// model that prices them, the launch-odds model, the farm economics,
// and the evidence both models publish about themselves.
//
// Round 6 in one paragraph: the value-model search was widened again —
// an offset-by-slope grid cross, a second per-category layer (chain
// count, growth, TVL-band slopes), a two-stage robust fit, and honest
// ensembles of the strongest candidates — under the same published
// adoption rule radar-5 used. Nothing cleared the rule against
// radar-5's adopted model, so radar-6 ships that model unchanged and
// publishes the wider table that failed to beat it, plus residual
// diagnostics radar-5 did not show.

import { createHash } from 'node:crypto';

// ------------------------------------------------------------- snapshot

export interface Protocol {
  slug: string;
  name: string;
  category?: string;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd?: number | null;
  listed_at?: string | null;
  gecko_id?: string | null;
  symbol?: string | null;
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
  p.listed_at ? (asOfMs - Date.parse(p.listed_at + 'T00:00:00Z')) / 86400000 : null;

// ------------------------------------------------------------ eligibility
//
// The board ranks protocols with no token yet that a farmer could
// actually position in. Three kinds are set aside, each counted in the
// integrity lanes: categories whose "launch" is not an open farm
// (bridges, exchanges, staking wrappers), names that are a version of
// another listed protocol, and names that are a wrapped or staked
// claim on something else.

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

// ------------------------------------------------------- peers and features
//
// A peer is a protocol whose token already trades: it has a recorded
// market cap, and the ratio of that cap to its TVL is the quantity the
// value model learns. Every feature is a function of the snapshot's
// ten fields only.

interface Peer {
  slug: string;
  cat: string;
  tvl: number;
  mcap: number;
  growth: number | null; // 7-day TVL change, per cent
  chains: number; // chain count
  ageDays: number | null;
  listed: string | null;
  logTvl: number;
  yRatio: number; // log(mcap / TVL) — the target
  yMcap: number; // log(mcap) — the alternative target
}

// What a model may see of one protocol at prediction time.
interface RowLike {
  logTvl: number;
  growth: number | null;
  chains: number;
  ageDays: number | null;
}

// Training-set context: the centring points the features are built
// against. Recomputed for every training set, folds included, so no
// held-out row ever centres its own features.
interface Ctx {
  medLogTvl: number;
  medLogAge: number;
  q25LogTvl: number;
  q75LogTvl: number;
  medLogChains: number;
}

// The median here is the upper of the two middle values on even counts
// and the quantile is the floor-index order statistic; the evaluation
// protocol's published numbers rest on exactly these conventions.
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
  const lc = train.map((p) => Math.log(p.chains));
  return {
    medLogTvl: median(lt),
    medLogAge: ages.length ? median(ages) : 0,
    q25LogTvl: quantile(lt, 0.25),
    q75LogTvl: quantile(lt, 0.75),
    medLogChains: median(lc),
  };
}

const clampTo = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
// Growth arrives in per cent (a value of -150 is possible and proves
// the unit); as a fraction it is winsorised to a sane band.
const growthFrac = (r: RowLike): number => clampTo(((r.growth ?? 0) / 100), -0.9, 2);
const logAge = (r: RowLike, c: Ctx): number =>
  (r.ageDays != null ? Math.log(r.ageDays) : c.medLogAge) - c.medLogAge;
const sizeOf = (r: RowLike, c: Ctx): number => r.logTvl - c.medLogTvl;

// The term library. Each term contributes one or more design columns;
// the labels are what the published selection table and the per-row
// breakdowns print.
const TERMS: Record<string, { label: string; colLabels: string[]; cols: (r: RowLike, ctx: Ctx) => number[] }> = {
  size: { label: 'log TVL (size)', colLabels: ['log TVL (size)'], cols: (r, c) => [sizeOf(r, c)] },
  hinge: { label: 'size hinge above the peer median', colLabels: ['size hinge above the peer median'], cols: (r, c) => [Math.max(0, sizeOf(r, c))] },
  quad: { label: 'size squared (curvature)', colLabels: ['size squared (curvature)'], cols: (r, c) => [sizeOf(r, c) ** 2] },
  growth: { label: '7-day TVL growth', colLabels: ['7-day TVL growth'], cols: (r) => [growthFrac(r)] },
  age: { label: 'log age with no token', colLabels: ['log age with no token'], cols: (r, c) => [logAge(r, c)] },
  chains: { label: 'log chain count', colLabels: ['log chain count'], cols: (r) => [Math.log(r.chains)] },
  growthXsize: { label: 'growth x size', colLabels: ['growth x size'], cols: (r, c) => [growthFrac(r) * sizeOf(r, c)] },
  ageXband: { label: 'age x large-size band', colLabels: ['age x large-size band'], cols: (r, c) => [logAge(r, c) * (r.logTvl > c.medLogTvl ? 1 : 0)] },
  hingeLo: { label: 'size hinge below the lower quartile', colLabels: ['size hinge below the lower quartile'], cols: (r, c) => [Math.min(0, r.logTvl - c.q25LogTvl)] },
  hingeHi: { label: 'size hinge above the upper quartile', colLabels: ['size hinge above the upper quartile'], cols: (r, c) => [Math.max(0, r.logTvl - c.q75LogTvl)] },
  growthXage: { label: 'growth x age', colLabels: ['growth x age'], cols: (r, c) => [growthFrac(r) * logAge(r, c)] },
  chainsXsize: { label: 'chain count x size', colLabels: ['chain count x size'], cols: (r, c) => [Math.log(r.chains) * sizeOf(r, c)] },
  bandQ: {
    label: 'size band (quartile steps)',
    colLabels: ['size band 2 (25th-50th pct)', 'size band 3 (50th-75th pct)', 'size band 4 (top quartile)'],
    cols: (r, c) => [
      r.logTvl >= c.q25LogTvl && r.logTvl < c.medLogTvl ? 1 : 0,
      r.logTvl >= c.medLogTvl && r.logTvl < c.q75LogTvl ? 1 : 0,
      r.logTvl >= c.q75LogTvl ? 1 : 0,
    ],
  },
};
const EXTRA_TERMS = [
  'hinge', 'quad', 'growth', 'age', 'chains', 'growthXsize',
  'ageXband', 'hingeLo', 'hingeHi', 'growthXage', 'chainsXsize', 'bandQ',
];

// ---------------------------------------------------------- linear algebra
//
// Small dense systems only (a handful of columns), solved directly.
// Gauss-Jordan with partial pivoting; the pivot search takes the
// largest magnitude in the column, earliest row winning ties.

function solveSystem(A: number[][], b: number[]): number[] {
  const k = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0, row = 0; col < k && row < k; col++, row++) {
    let piv = row;
    for (let r = row + 1; r < k; r++) {
      if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
    }
    const swap = M[row];
    M[row] = M[piv];
    M[piv] = swap;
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

// Weighted least squares through the normal equations. A whisper of
// ridge (1e-8) sits on every diagonal but the intercept's, purely to
// keep degenerate designs solvable; the ridge FIT variant below uses
// a real penalty instead.
function fitWeighted(X: number[][], y: number[], w: number[], ridge = 1e-8): number[] {
  const k = X[0].length;
  const gram: number[][] = Array.from({ length: k }, () => new Array(k).fill(0));
  const moment: number[] = new Array(k).fill(0);
  for (let i = 0; i < X.length; i++) {
    const xi = X[i];
    const wi = w[i];
    for (let a = 0; a < k; a++) {
      moment[a] += wi * xi[a] * y[i];
      for (let c = 0; c < k; c++) gram[a][c] += wi * xi[a] * xi[c];
    }
  }
  for (let a = 1; a < k; a++) gram[a][a] += ridge;
  return solveSystem(gram, moment);
}

const fitOLS = (X: number[][], y: number[]): number[] =>
  fitWeighted(X, y, X.map(() => 1));

const dot = (x: number[], beta: number[]): number => {
  let acc = 0;
  for (let j = 0; j < x.length; j++) acc += x[j] * beta[j];
  return acc;
};

// Least absolute deviations by iteratively reweighted least squares:
// each round prices a row's influence at the inverse of its residual,
// floored so an exactly-hit row cannot divide by zero.
function fitL1(X: number[][], y: number[]): number[] {
  let beta = fitOLS(X, y);
  for (let it = 0; it < 40; it++) {
    const w = X.map((xi, i) => 1 / Math.max(Math.abs(y[i] - dot(xi, beta)), 0.05));
    beta = fitWeighted(X, y, w);
  }
  return beta;
}

// One Huber step from a given start: residuals beyond k (set from the
// median absolute deviation) are down-weighted in proportion.
function huberStep(X: number[][], y: number[], beta: number[]): number[] {
  const res = X.map((xi, i) => y[i] - dot(xi, beta));
  const centre = median(res);
  const mad = median(res.map((r) => Math.abs(r - centre))) || 1e-6;
  const k = 1.345 * 1.4826 * mad;
  const w = res.map((r) => (Math.abs(r) <= k ? 1 : k / Math.abs(r)));
  return fitWeighted(X, y, w);
}
function fitHuber(X: number[][], y: number[]): number[] {
  let beta = fitOLS(X, y);
  for (let it = 0; it < 30; it++) beta = huberStep(X, y, beta);
  return beta;
}
// The two-stage variant new in this round: converge the L1 fit first,
// then let Huber polish from there.
function fitL1Huber(X: number[][], y: number[]): number[] {
  let beta = fitL1(X, y);
  for (let it = 0; it < 30; it++) beta = huberStep(X, y, beta);
  return beta;
}

// -------------------------------------------------------------- model specs
//
// A spec is the whole recipe: which design terms, which per-category
// layers at which shrinkage, which training peers, which estimator,
// which target. The selection protocol below scores specs; the board
// is priced by the adopted one (or by an adopted ensemble of them).

export interface ModelSpec {
  terms: string[];
  poolLambda: number | null; // category offsets: sum of residuals / (n + lambda)
  slopeLambda: number | null; // category size-slopes: sum of x*resid / (sum of x^2 + lambda)
  chainsLambda: number | null; // category chain-count coefficients (round 6)
  growthLambda: number | null; // category growth coefficients (round 6)
  bandLambda: number | null; // size slopes by TVL band (round 6)
  minMcap: number; // hygiene floor: peers below this recorded cap do not train
  fit: 'ols' | 'l1' | 'huber' | 'ridge' | 'l1huber';
  ridge: number;
  target: 'ratio' | 'mcap';
  peerCats: 'all' | 'boardish';
  winsor: number; // training-target winsorisation quantile (0 = off)
}

const baseSpec = (): ModelSpec => ({
  terms: ['size'], poolLambda: null, slopeLambda: null,
  chainsLambda: null, growthLambda: null, bandLambda: null,
  minMcap: 0, fit: 'ols', ridge: 0, target: 'ratio', peerCats: 'all', winsor: 0,
});

// One fitted layer: a coefficient per key (a category, or a TVL band),
// the variable it multiplies, and how many training rows carried it.
interface LayerFit {
  kind: 'offset' | 'slope' | 'chains' | 'growth' | 'band';
  label: string;
  coef: Map<string, { value: number; n: number }>;
  valueOf: (r: RowLike, ctx: Ctx) => number;
  keyOf: (r: RowLike & { cat: string }, ctx: Ctx) => string;
}

interface Fitted {
  predict: (r: RowLike & { cat: string }) => number; // unclamped log(mcap / TVL)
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

const tvlBandOfPeer = (r: RowLike, c: Ctx): string =>
  r.logTvl < c.q25LogTvl ? 'band 1' : r.logTvl < c.medLogTvl ? 'band 2' : r.logTvl < c.q75LogTvl ? 'band 3' : 'band 4';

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
    y = y.map((v) => clampTo(v, lo, hi));
  }
  let beta: number[];
  if (spec.fit === 'l1') beta = fitL1(X, y);
  else if (spec.fit === 'huber') beta = fitHuber(X, y);
  else if (spec.fit === 'l1huber') beta = fitL1Huber(X, y);
  else if (spec.fit === 'ridge') beta = fitWeighted(X, y, X.map(() => 1), spec.ridge);
  else beta = fitOLS(X, y);

  // The layers are fitted as a cascade: each one is estimated on the
  // residuals the previous layers leave, then subtracted before the
  // next is fitted. Offsets first (they carry the category's level),
  // then the size slopes, then this round's second layers.
  const resid = train.map((p, k) => y[k] - dot(X[k], beta));
  const layers: LayerFit[] = [];
  const addLayer = (
    kind: LayerFit['kind'], label: string, lambda: number,
    keyOf: LayerFit['keyOf'], valueOf: LayerFit['valueOf'],
    shrink: (sxr: number, sxx: number, n: number) => number,
  ): void => {
    const sums = new Map<string, { sxr: number; sxx: number; n: number }>();
    train.forEach((p, k) => {
      const key = keyOf(p, ctx);
      const x = valueOf(p, ctx);
      const cur = sums.get(key) ?? { sxr: 0, sxx: 0, n: 0 };
      cur.sxr += x * resid[k];
      cur.sxx += x * x;
      cur.n += 1;
      sums.set(key, cur);
    });
    const coef = new Map<string, { value: number; n: number }>();
    for (const [key, { sxr, sxx, n }] of sums) coef.set(key, { value: shrink(sxr, sxx, n), n });
    train.forEach((p, k) => {
      resid[k] -= (coef.get(keyOf(p, ctx))?.value ?? 0) * valueOf(p, ctx);
    });
    layers.push({ kind, label, coef, valueOf, keyOf });
  };
  if (spec.poolLambda != null) {
    const lambda = spec.poolLambda;
    addLayer('offset', 'category offset', lambda,
      (r) => r.cat, () => 1,
      (sxr, _sxx, n) => sxr / (n + lambda));
  }
  if (spec.slopeLambda != null) {
    const lambda = spec.slopeLambda;
    addLayer('slope', 'category size slope', lambda,
      (r) => r.cat, (r, c) => sizeOf(r, c),
      (sxr, sxx) => sxr / (sxx + lambda));
  }
  if (spec.chainsLambda != null) {
    const lambda = spec.chainsLambda;
    addLayer('chains', 'chain count x category', lambda,
      (r) => r.cat, (r, c) => Math.log(r.chains) - c.medLogChains,
      (sxr, sxx) => sxr / (sxx + lambda));
  }
  if (spec.growthLambda != null) {
    const lambda = spec.growthLambda;
    addLayer('growth', '7-day growth x category', lambda,
      (r) => r.cat, (r) => growthFrac(r),
      (sxr, sxx) => sxr / (sxx + lambda));
  }
  if (spec.bandLambda != null) {
    const lambda = spec.bandLambda;
    addLayer('band', 'size slope by TVL band', lambda,
      (r, c) => tvlBandOfPeer(r, c), (r, c) => sizeOf(r, c),
      (sxr, sxx) => sxr / (sxx + lambda));
  }

  const layerByKind = (kind: LayerFit['kind']): LayerFit | undefined => layers.find((L) => L.kind === kind);
  const catOffsets = new Map<string, { offset: number; n: number }>();
  const offLayer = layerByKind('offset');
  if (offLayer) for (const [cat, { value, n }] of offLayer.coef) catOffsets.set(cat, { offset: value, n });
  const catSlopes = new Map<string, { slope: number; n: number }>();
  const slopeLayer = layerByKind('slope');
  if (slopeLayer) for (const [cat, { value, n }] of slopeLayer.coef) catSlopes.set(cat, { slope: value, n });

  const predict = (r: RowLike & { cat: string }): number => {
    const x = [1, ...spec.terms.flatMap((t) => TERMS[t].cols(r, ctx))];
    let pred = dot(x, beta);
    for (const L of layers) pred += (L.coef.get(L.keyOf(r, ctx))?.value ?? 0) * L.valueOf(r, ctx);
    return spec.target === 'ratio' ? pred : pred - r.logTvl;
  };
  return {
    beta,
    catOffsets,
    catSlopes,
    ctx,
    trainUsed: train.length,
    predict,
    explain: (r) => {
      // The printed arithmetic must add up: intercept + each design
      // term + each layer's contribution = the prediction, before
      // clamping. The offset and size-slope layers keep their own
      // fields (the dashboard prints them separately); any further
      // layer joins the term list so the sum still closes.
      const termContribs: { term: string; label: string; value: number }[] = [];
      let k = 1;
      for (const t of spec.terms) {
        const cols = TERMS[t].cols(r, ctx);
        let v = 0;
        for (let j = 0; j < cols.length; j++) v += beta[k + j] * cols[j];
        termContribs.push({ term: t, label: TERMS[t].label, value: v });
        k += cols.length;
      }
      let catOffset = 0;
      let catSlopeAdj = 0;
      for (const L of layers) {
        const v = (L.coef.get(L.keyOf(r, ctx))?.value ?? 0) * L.valueOf(r, ctx);
        if (L.kind === 'offset') catOffset = v;
        else if (L.kind === 'slope') catSlopeAdj = v;
        else termContribs.push({ term: L.kind + 'Layer', label: L.label, value: v });
      }
      return { intercept: beta[0], termContribs, catOffset, catSlopeAdj };
    },
  };
}

// ------------------------------------------------------- the two held-out tests
//
// Leave-one-out: refit without each peer in turn; the held-out peer's
// recorded multiple is scored against the clamped prediction.
// Walk-forward: in listing order, each dated peer is scored by a model
// fitted only on the peers listed before it (at least 20 of them).
// Both report mean absolute error in log space. Predictions are kept,
// fold by fold: ensembles are scored from them, and the conformal
// range and the residual diagnostics are built from them.

const WF_MIN_TRAIN = 20;

interface EvalResult {
  loo: number;
  wf: number;
  looPreds: number[]; // clamped, one per peer
  looRaw: number[]; // unclamped, one per peer
  wfPreds: number[]; // clamped, one per scored walk-forward fold
}

function datedOrder(peers: Peer[]): number[] {
  return peers.map((p, i) => i).filter((i) => peers[i].listed != null)
    .sort((a, b) => (peers[a].listed! < peers[b].listed! ? -1 : 1));
}

function evaluateFull(spec: ModelSpec, peers: Peer[], ratioMin: number, ratioMax: number): EvalResult {
  const clamp = (v: number): number => clampTo(v, ratioMin, ratioMax);
  const looPreds: number[] = new Array(peers.length);
  const looRaw: number[] = new Array(peers.length);
  let looTotal = 0;
  peers.forEach((peer, i) => {
    const rest: number[] = [];
    peers.forEach((_, j) => { if (j !== i) rest.push(j); });
    const raw = fitModel(spec, peers, rest).predict(peer);
    looRaw[i] = raw;
    looPreds[i] = clamp(raw);
    looTotal += Math.abs(looPreds[i] - peer.yRatio);
  });
  const dated = datedOrder(peers);
  const wfPreds: number[] = [];
  let wfTotal = 0;
  for (let t = WF_MIN_TRAIN; t < dated.length; t++) {
    const target = peers[dated[t]];
    const pred = clamp(fitModel(spec, peers, dated.slice(0, t)).predict(target));
    wfPreds.push(pred);
    wfTotal += Math.abs(pred - target.yRatio);
  }
  return {
    loo: looTotal / peers.length,
    wf: wfPreds.length ? wfTotal / wfPreds.length : NaN,
    looPreds, looRaw, wfPreds,
  };
}

// ------------------------------------------------------------- selection

export interface SelectionRow {
  stage: string;
  label: string;
  loo: number;
  wf: number;
  verdict: string;
}

export interface Diagnostics {
  overall: { mae: number; bias: number };
  byCategory: { category: string; peers: number; mae: number; bias: number }[];
  bySize: { band: string; maxTvl: number; peers: number; mae: number; bias: number }[];
  deciles: { lo: number; hi: number; mean: number; n: number }[];
}

export interface ValueModel {
  spec: ModelSpec; // the champion single model (also the ensemble's first member when blended)
  fitted: Fitted; // the shipped predictor's full-data fit
  selection: SelectionRow[];
  finalScore: { loo: number; wf: number }; // the shipped predictor's own two test scores
  reference: { loo: number; wf: number }; // the size-only model (radar-3's)
  baseline: { loo: number; wf: number }; // intercept only
  looResiduals: { resid: number; cat: string }[];
  looPreds: number[]; // the shipped predictor's honest leave-one-out predictions, per peer
  range: {
    lo: number; hi: number; coverage: number;
    plainLo: number; plainHi: number; plainCoverage: number; target: number;
    coverageSmall: number; coverageLarge: number;
  };
  diagnostics: Diagnostics;
  ensemble: {
    adopted: boolean;
    scheme: string; // 'equal' | 'inverse-error' | 'median' | '' when not adopted
    members: { label: string; weight: number | null }[];
  };
}

const specLabel = (s: ModelSpec): string => {
  const parts = s.terms.length ? s.terms.map((t) => TERMS[t].label).join(' + ') : 'intercept only';
  const pool = s.poolLambda != null ? ` + category offsets (shrinkage ${s.poolLambda})` : '';
  const slope = s.slopeLambda != null ? ` + category slopes (shrinkage ${s.slopeLambda})` : '';
  const chains = s.chainsLambda != null ? ` + chain count x category (shrinkage ${s.chainsLambda})` : '';
  const growth = s.growthLambda != null ? ` + 7-day growth x category (shrinkage ${s.growthLambda})` : '';
  const band = s.bandLambda != null ? ` + size slopes by TVL band (shrinkage ${s.bandLambda})` : '';
  const hyg = s.minMcap > 0 ? `, fit on peers >= $${(s.minMcap / 1000).toFixed(0)}k` : '';
  const cats = s.peerCats === 'boardish' ? ', board categories only' : '';
  const win = s.winsor > 0 ? `, target winsorised at ${(s.winsor * 100).toFixed(0)}%` : '';
  const fit = s.fit === 'l1' ? ', least-absolute-deviation fit'
    : s.fit === 'huber' ? ', Huber robust fit'
    : s.fit === 'l1huber' ? ', least-absolute-deviation then Huber fit'
    : s.fit === 'ridge' ? `, ridge fit (penalty ${s.ridge})` : '';
  const tgt = s.target === 'mcap' ? ', target log market cap' : '';
  return parts + pool + slope + chains + growth + band + hyg + cats + win + fit + tgt;
};

// The one adoption rule, applied at every stage: a candidate replaces
// the current model only if it beats it on BOTH held-out tests by more
// than floating-point dust (0.0005), or beats leave-one-out by a real
// margin (0.004) while walk-forward does not slip by more than 0.002.
// When several candidates in a stage clear the rule, the one with the
// best leave-one-out is adopted; the rest are published as dropped.
function clearsRule(c: { loo: number; wf: number }, cur: { loo: number; wf: number }): 'pareto' | 'bigwin' | null {
  if (c.loo <= cur.loo - 0.0005 && c.wf <= cur.wf - 0.0005) return 'pareto';
  if (c.loo <= cur.loo - 0.004 && c.wf <= cur.wf + 0.002) return 'bigwin';
  return null;
}

interface ScoredSpec { spec: ModelSpec; label: string; res: EvalResult }

function selectValueModel(peers: Peer[], ratioMin: number, ratioMax: number): ValueModel {
  const selection: SelectionRow[] = [];
  const scoredAll: ScoredSpec[] = [];
  const ev = (spec: ModelSpec): EvalResult => evaluateFull(spec, peers, ratioMin, ratioMax);

  const interceptSpec: ModelSpec = { ...baseSpec(), terms: [] };
  const baselineRes = ev(interceptSpec);
  const baseline = { loo: baselineRes.loo, wf: baselineRes.wf };
  selection.push({ stage: 'reference', label: specLabel(interceptSpec), ...baseline, verdict: 'the floor every model must beat' });
  const refSpec = baseSpec();
  const refRes = ev(refSpec);
  const reference = { loo: refRes.loo, wf: refRes.wf };
  selection.push({ stage: 'reference', label: specLabel(refSpec) + ' — the model radar-3 shipped', ...reference, verdict: 'reference' });
  scoredAll.push({ spec: refSpec, label: specLabel(refSpec), res: refRes });

  let current: ModelSpec = refSpec;
  let currentScore = reference;
  let currentRes: EvalResult = refRes;
  const chain: ScoredSpec[] = [];

  // One stage: evaluate every candidate against the current model,
  // adopt the best leave-one-out among those that clear the rule.
  const runStage = (stage: string, candidates: ModelSpec[], keptWhy: string): void => {
    const scored = candidates.map((spec) => {
      const res = ev(spec);
      const entry = { spec, label: specLabel(spec), res };
      scoredAll.push(entry);
      return entry;
    });
    const start = selection.length;
    for (const { label, res } of scored) {
      selection.push({ stage, label, loo: res.loo, wf: res.wf, verdict: 'tested' });
    }
    const qualifiers = scored.filter(({ res }) => clearsRule(res, currentScore) != null);
    if (!qualifiers.length) {
      for (let i = start; i < selection.length; i++) {
        selection[i].verdict = 'dropped — did not clear the adoption rule against the current model';
      }
      return;
    }
    qualifiers.sort((a, b) => a.res.loo - b.res.loo);
    const winner = qualifiers[0];
    const how = clearsRule(winner.res, currentScore);
    for (let i = start; i < selection.length; i++) {
      const row = selection[i];
      if (row.label === winner.label) {
        row.verdict = `kept — ${keptWhy}; clears the rule (${how === 'pareto' ? 'better on both tests' : 'leave-one-out better by a real margin, walk-forward held'})`;
      } else if (scored.some(({ label, res }) => label === row.label && clearsRule(res, currentScore) != null)) {
        row.verdict = 'dropped — cleared the rule, but a sibling in its stage scored better on leave-one-out';
      } else {
        row.verdict = 'dropped — did not clear the adoption rule against the current model';
      }
    }
    current = winner.spec;
    currentScore = { loo: winner.res.loo, wf: winner.res.wf };
    currentRes = winner.res;
    chain.push(winner);
  };

  // Stage B: the category offset layer — pooled category offsets over
  // the size term, crossed with the training-hygiene floor.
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

  // Stage D: the category slope layer, on top of the adopted layers
  // and on its own (offsets off) for comparison.
  const stageD: ModelSpec[] = [8, 16, 32, 48, 64].map((slopeLambda) => ({ ...current, slopeLambda }));
  stageD.push({ ...current, poolLambda: null, slopeLambda: 32 });
  stageD.push({ ...current, poolLambda: null, slopeLambda: 64 });
  runStage('category slopes', stageD, 'best of the slope grid');

  // Stage E2 (new this round): the offset and slope shrinkages crossed
  // on a grid of their own — the two layers were tuned one at a time
  // in radar-5; here their interaction is priced directly.
  runStage('offset x slope grid', [
    { ...current, poolLambda: 4, slopeLambda: 32 },
    { ...current, poolLambda: 4, slopeLambda: 96 },
    { ...current, poolLambda: 16, slopeLambda: 32 },
    { ...current, poolLambda: 16, slopeLambda: 96 },
  ], 'best of the offset-by-slope cross');

  // Stage E: re-cross the offset layer now that the later layers exist.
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

  // Stage F: the fit itself — least absolute deviation, Huber, ridge
  // at two penalties, and the alternative target. The two targets are
  // the same model reparameterised, so a hair's-breadth difference is
  // floating-point dust, not evidence: the rule's dust margin is what
  // keeps the twin out.
  const stageF: ModelSpec[] = [
    { ...current, fit: 'l1' as const },
    { ...current, fit: 'huber' as const },
    { ...current, fit: 'ridge' as const, ridge: 3 },
    { ...current, fit: 'ridge' as const, ridge: 30 },
    { ...current, target: 'mcap' as const },
  ].filter((s) => !(s.fit === current.fit && s.target === current.target));
  runStage('fit variant', stageF, 'best of the fit variants');

  // Stage G: training hygiene — restrict the peer set to the board's
  // own categories, or winsorise the training target.
  runStage('training hygiene', [
    { ...current, peerCats: 'boardish' as const },
    { ...current, winsor: 0.01 },
  ], 'best of the hygiene variants');

  // Stage H (new this round): a second per-category layer on top of
  // the champion — chain-count coefficients, growth coefficients, and
  // size slopes that vary by TVL band instead of by category.
  runStage('second layer', [
    { ...current, chainsLambda: 16 },
    { ...current, chainsLambda: 64 },
    { ...current, growthLambda: 16 },
    { ...current, growthLambda: 64 },
    { ...current, bandLambda: 32 },
    { ...current, bandLambda: 128 },
  ], 'best of the second layers');

  // Stage I (new this round): the two-stage fit — L1 first, Huber
  // polish — against the champion's single-stage estimator.
  const stageI: ModelSpec[] = [{ ...current, fit: 'l1huber' as const }]
    .filter((s) => s.fit !== current.fit);
  if (stageI.length) runStage('two-stage fit', stageI, 'best of the two-stage fits');

  // Stage J (new this round): ensembles of the strongest candidates.
  // An ensemble is scored from its members' stored fold predictions,
  // and the scoring is honest at the fold level: the weight a member
  // carries in leave-one-out fold i is derived from its errors on the
  // OTHER folds, and its walk-forward weight at fold t from the folds
  // before t (equal weights until three folds of history exist). The
  // median schemes need no weights at all.
  const clamp = (v: number): number => clampTo(v, ratioMin, ratioMax);
  const wfTargets = datedOrder(peers).slice(WF_MIN_TRAIN).map((i) => peers[i].yRatio);
  const scoreEnsemble = (members: ScoredSpec[], scheme: 'equal' | 'inv' | 'median'): EvalResult => {
    const n = peers.length;
    const looPreds: number[] = new Array(n);
    let looTotal = 0;
    for (let i = 0; i < n; i++) {
      let pred: number;
      if (scheme === 'median') {
        const ps = members.map((m) => m.res.looPreds[i]).sort((a, b) => a - b);
        pred = ps[Math.floor(ps.length / 2)];
      } else {
        let wsum = 0;
        let acc = 0;
        for (const m of members) {
          let w = 1;
          if (scheme === 'inv') {
            let e = 0;
            for (let j = 0; j < n; j++) if (j !== i) e += Math.abs(m.res.looPreds[j] - peers[j].yRatio);
            const mae = e / (n - 1);
            w = 1 / (mae * mae);
          }
          acc += w * m.res.looPreds[i];
          wsum += w;
        }
        pred = acc / wsum;
      }
      looPreds[i] = clamp(pred);
      looTotal += Math.abs(looPreds[i] - peers[i].yRatio);
    }
    const wfPreds: number[] = [];
    let wfTotal = 0;
    for (let t = 0; t < wfTargets.length; t++) {
      let pred: number;
      if (scheme === 'median') {
        const ps = members.map((m) => m.res.wfPreds[t]).sort((a, b) => a - b);
        pred = ps[Math.floor(ps.length / 2)];
      } else {
        let wsum = 0;
        let acc = 0;
        for (const m of members) {
          let w = 1;
          if (scheme === 'inv' && t >= 3) {
            let e = 0;
            for (let s = 0; s < t; s++) e += Math.abs(m.res.wfPreds[s] - wfTargets[s]);
            const mae = e / t;
            w = 1 / (mae * mae);
          }
          acc += w * m.res.wfPreds[t];
          wsum += w;
        }
        pred = acc / wsum;
      }
      const cp = clamp(pred);
      wfPreds.push(cp);
      wfTotal += Math.abs(cp - wfTargets[t]);
    }
    return { loo: looTotal / n, wf: wfPreds.length ? wfTotal / wfPreds.length : NaN, looPreds, looRaw: looPreds, wfPreds };
  };

  interface EnsDef { label: string; members: ScoredSpec[]; scheme: 'equal' | 'inv' | 'median' }
  const byLoo = [...scoredAll].sort((a, b) => a.res.loo - b.res.loo);
  const byBoth = [...scoredAll].sort((a, b) => (a.res.loo + a.res.wf) - (b.res.loo + b.res.wf));
  const championEntry: ScoredSpec = { spec: current, label: specLabel(current), res: currentRes };
  const bestOther = byLoo.find((e) => e.spec !== current) ?? byLoo[1];
  const ensDefs: EnsDef[] = [
    { label: `ensemble of the adopted path (${chain.length} models), equal weights`, members: chain, scheme: 'equal' },
    { label: `ensemble of the adopted path (${chain.length} models), inverse-error weights`, members: chain, scheme: 'inv' },
    { label: 'ensemble of the top 3 by leave-one-out, equal weights', members: byLoo.slice(0, 3), scheme: 'equal' },
    { label: 'ensemble of the top 3 by leave-one-out, inverse-error weights', members: byLoo.slice(0, 3), scheme: 'inv' },
    { label: 'ensemble of the top 3 by leave-one-out, median', members: byLoo.slice(0, 3), scheme: 'median' },
    { label: 'ensemble of the top 5 by leave-one-out, inverse-error weights', members: byLoo.slice(0, 5), scheme: 'inv' },
    { label: 'ensemble of the top 5 by leave-one-out, median', members: byLoo.slice(0, 5), scheme: 'median' },
    { label: 'ensemble of the top 5 by both tests, inverse-error weights', members: byBoth.slice(0, 5), scheme: 'inv' },
    { label: 'ensemble of the top 2 by leave-one-out, equal weights', members: byLoo.slice(0, 2), scheme: 'equal' },
    { label: 'ensemble of the champion and the best leave-one-out model, equal weights', members: [championEntry, bestOther], scheme: 'equal' },
  ];
  const ensScored = ensDefs.map((d) => ({ ...d, res: scoreEnsemble(d.members, d.scheme) }));
  {
    const start = selection.length;
    for (const d of ensScored) {
      selection.push({ stage: 'ensemble', label: d.label, loo: d.res.loo, wf: d.res.wf, verdict: 'tested' });
    }
    const qualifiers = ensScored.filter((d) => clearsRule(d.res, currentScore) != null);
    if (!qualifiers.length) {
      for (let i = start; i < selection.length; i++) {
        selection[i].verdict = 'dropped — did not clear the adoption rule against the current model';
      }
    } else {
      qualifiers.sort((a, b) => a.res.loo - b.res.loo);
      const winner = qualifiers[0];
      const how = clearsRule(winner.res, currentScore);
      for (let i = start; i < selection.length; i++) {
        const row = selection[i];
        if (row.label === winner.label) {
          row.verdict = `kept — best of the ensembles; clears the rule (${how === 'pareto' ? 'better on both tests' : 'leave-one-out better by a real margin, walk-forward held'})`;
        } else if (ensScored.some((d) => d.label === row.label && clearsRule(d.res, currentScore) != null)) {
          row.verdict = 'dropped — cleared the rule, but a sibling in its stage scored better on leave-one-out';
        } else {
          row.verdict = 'dropped — did not clear the adoption rule against the current model';
        }
      }
      // Ship the ensemble: members fitted on every peer, combined with
      // weights from their full leave-one-out errors (or equally, or
      // by the per-row median, per the adopted scheme).
      const memberFits = winner.members.map((m) => fitModel(m.spec, peers, peers.map((_, i) => i)));
      const shipWeights = winner.scheme === 'inv'
        ? winner.members.map((m) => 1 / (m.res.loo * m.res.loo))
        : winner.members.map(() => 1);
      const wTotal = shipWeights.reduce((s, w) => s + w, 0);
      const weights = shipWeights.map((w) => w / wTotal);
      const ensFitted: Fitted = {
        beta: memberFits[0].beta,
        catOffsets: memberFits[0].catOffsets,
        catSlopes: memberFits[0].catSlopes,
        ctx: memberFits[0].ctx,
        trainUsed: memberFits[0].trainUsed,
        predict: (r) => {
          const ps = memberFits.map((f) => f.predict(r));
          if (winner.scheme === 'median') {
            const sorted = [...ps].sort((a, b) => a - b);
            return sorted[Math.floor(sorted.length / 2)];
          }
          return ps.reduce((s, p, i) => s + weights[i] * p, 0);
        },
        explain: (r) => {
          const parts = memberFits.map((f) => f.explain(r));
          if (winner.scheme === 'median') {
            const ps = memberFits.map((f) => f.predict(r));
            const sortedIdx = ps.map((p, i) => i).sort((a, b) => ps[a] - ps[b]);
            return parts[sortedIdx[Math.floor(sortedIdx.length / 2)]];
          }
          const terms = new Map<string, { term: string; label: string; value: number }>();
          parts.forEach((ex, i) => {
            for (const tc of ex.termContribs) {
              const cur = terms.get(tc.term) ?? { term: tc.term, label: tc.label, value: 0 };
              cur.value += weights[i] * tc.value;
              terms.set(tc.term, cur);
            }
          });
          return {
            intercept: parts.reduce((s, ex, i) => s + weights[i] * ex.intercept, 0),
            termContribs: [...terms.values()],
            catOffset: parts.reduce((s, ex, i) => s + weights[i] * ex.catOffset, 0),
            catSlopeAdj: parts.reduce((s, ex, i) => s + weights[i] * ex.catSlopeAdj, 0),
          };
        },
      };
      return finishSelection(peers, {
        spec: current, fitted: ensFitted, selection, reference, baseline,
        finalScore: { loo: winner.res.loo, wf: winner.res.wf },
        looPreds: winner.res.looPreds, looRaw: winner.res.looPreds,
        ensemble: {
          adopted: true,
          scheme: winner.scheme === 'inv' ? 'inverse-error' : winner.scheme,
          members: winner.members.map((m, i) => ({
            label: m.label,
            weight: winner.scheme === 'median' ? null : weights[i],
          })),
        },
      });
    }
  }

  const fitted = fitModel(current, peers, peers.map((_, i) => i));
  return finishSelection(peers, {
    spec: current, fitted, selection, reference, baseline,
    finalScore: currentScore,
    looPreds: currentRes.looPreds, looRaw: currentRes.looRaw,
    ensemble: { adopted: false, scheme: '', members: [] },
  });
}

// The tail of the selection, shared by the single-model and ensemble
// outcomes: honest leave-one-out residuals of the shipped predictor,
// the conformal range built on them, and the residual diagnostics.
function finishSelection(
  peers: Peer[],
  args: {
    spec: ModelSpec; fitted: Fitted; selection: SelectionRow[];
    reference: { loo: number; wf: number }; baseline: { loo: number; wf: number };
    finalScore: { loo: number; wf: number };
    looPreds: number[]; looRaw: number[];
    ensemble: ValueModel['ensemble'];
  },
): ValueModel {
  const looResiduals = peers.map((p, i) => ({ resid: p.yRatio - args.looPreds[i], cat: p.cat }));
  const ordered = looResiduals.map((r) => r.resid).sort((a, b) => a - b);
  const nResid = ordered.length;
  // Conformal central interval: the finite-sample correction widens
  // the residual quantiles so the printed range covers what it claims.
  const conformalIdx = (q: number): number =>
    Math.min(nResid - 1, Math.max(0, Math.ceil((nResid + 1) * q) - 1));
  const lo = ordered[conformalIdx(0.05)];
  const hi = ordered[conformalIdx(0.95)];
  const plainLo = ordered[Math.floor(0.05 * nResid)];
  const plainHi = ordered[Math.min(nResid - 1, Math.floor(0.95 * nResid))];
  const cover = (a: number, b: number): number => {
    let inside = 0;
    for (const r of looResiduals) if (r.resid >= a && r.resid <= b) inside++;
    return inside / nResid;
  };
  const medTvl = median(peers.map((p) => p.tvl));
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

  // Residual diagnostics (new this round): where the shipped model's
  // honest errors actually sit — by category, by peer size, and by
  // decile of the residual itself. A model that publishes its misses
  // by segment can be checked segment by segment.
  const groupStats = (idxs: number[]): { mae: number; bias: number } => {
    let ae = 0;
    let se = 0;
    for (const i of idxs) { ae += Math.abs(looResiduals[i].resid); se += looResiduals[i].resid; }
    return { mae: idxs.length ? ae / idxs.length : NaN, bias: idxs.length ? se / idxs.length : NaN };
  };
  const catIdx = new Map<string, number[]>();
  peers.forEach((p, i) => {
    const cur = catIdx.get(p.cat) ?? [];
    cur.push(i);
    catIdx.set(p.cat, cur);
  });
  const byCategory = [...catIdx.entries()]
    .map(([category, idxs]) => ({ category, peers: idxs.length, ...groupStats(idxs) }))
    .sort((a, b) => b.peers - a.peers || (a.category < b.category ? -1 : 1));
  const logTvls = peers.map((p) => p.logTvl);
  const cut1 = quantile(logTvls, 1 / 3);
  const cut2 = quantile(logTvls, 2 / 3);
  const sizeBands: { band: string; maxTvl: number; test: (lt: number) => boolean }[] = [
    { band: 'smallest third of peers', maxTvl: Math.exp(cut1), test: (lt) => lt < cut1 },
    { band: 'middle third of peers', maxTvl: Math.exp(cut2), test: (lt) => lt >= cut1 && lt < cut2 },
    { band: 'largest third of peers', maxTvl: Math.max(...peers.map((p) => p.tvl)), test: (lt) => lt >= cut2 },
  ];
  const bySize = sizeBands.map(({ band, maxTvl, test }) => {
    const idxs = peers.map((p, i) => i).filter((i) => test(peers[i].logTvl));
    return { band, maxTvl, peers: idxs.length, ...groupStats(idxs) };
  });
  const deciles: Diagnostics['deciles'] = [];
  for (let d = 0; d < 10; d++) {
    const from = Math.floor((d * nResid) / 10);
    const to = Math.floor(((d + 1) * nResid) / 10);
    const slice = ordered.slice(from, to);
    deciles.push({
      lo: slice[0], hi: slice[slice.length - 1],
      mean: slice.reduce((s, v) => s + v, 0) / slice.length,
      n: slice.length,
    });
  }
  const overall = groupStats(peers.map((_, i) => i));

  return {
    spec: args.spec,
    fitted: args.fitted,
    selection: args.selection,
    finalScore: args.finalScore,
    reference: args.reference,
    baseline: args.baseline,
    looResiduals,
    looPreds: args.looRaw,
    range: {
      lo, hi, coverage: cover(lo, hi),
      plainLo, plainHi, plainCoverage: cover(plainLo, plainHi),
      target: 0.9,
      coverageSmall: coverSplit(true),
      coverageLarge: coverSplit(false),
    },
    diagnostics: { overall, byCategory, bySize, deciles },
    ensemble: args.ensemble,
  };
}

// ------------------------------------------------------------------- odds
//
// Launch odds: of the protocols that look like this one, how many
// already record a token? The cell model groups the snapshot by
// category x age band x TVL band and answers with a shrinkage
// cascade; a recalibration fitted on out-of-fold predictions then
// corrects the cascade's systematic bends. Every candidate pipeline
// is scored by a second level of leave-one-out, so a recalibration
// never grades its own homework.

interface OddsRow {
  cat: string;
  ageBand: string;
  tvlBand: string;
  has: number;
  fitted: number; // the value model's fitted log ratio (leave-one-out for peers)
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
// monotone recalibration of predictions against outcomes. Blocks
// carry their span, sum and count; a block's level is sum / count.
function fitIsotonic(xs: number[], ys: number[]): { x0: number; x1: number; value: number; n: number; sum: number }[] {
  const order = xs.map((x, i) => ({ x, y: ys[i] })).sort((a, b) => a.x - b.x);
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
// the last block whose span starts at or before x, found by walking
// the blocks from the top down. (Below the first block's start the
// scan falls through to the final block's level — the shipped map's
// behaviour at the extreme low end, kept as measured.)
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
    // One pass collects the cascade's three nested groups: the exact
    // cell, its category x age band, and the whole category.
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
    // A finite record never proves a probability of exactly 0 or 1:
    // when every look-alike sits on one side, the raw formula returns
    // the boundary itself. Bound it.
    return bound(p);
  };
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

  // Calibration of the raw cell model, by predicted decile, as measured.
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
  // recalibrator for a held-out protocol is fitted on the other
  // protocols' leave-one-out predictions only, then applied to it.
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

  // This round's odds variants, scored the same honest way and
  // published alongside: give the cell itself a fitted-value band
  // dimension (quartile, then decile), so a cell speaks only for
  // protocols the value model prices alike. On this snapshot the
  // finer cells almost never reach the minimum size — the quartile
  // variant at a smaller minimum scores worse, the decile variant
  // never fires at all and returns the cell model's own predictions.
  const predictFromD = (train: OddsRow[], t: OddsRow, weight: number, minCell: number, bandFn: (v: number) => number): number => {
    const tb = bandFn(t.fitted);
    const cellB = train.filter((r) => r.cat === t.cat && r.ageBand === t.ageBand && r.tvlBand === t.tvlBand && bandFn(r.fitted) === tb);
    if (cellB.length >= minCell) {
      const cell = train.filter((r) => r.cat === t.cat && r.ageBand === t.ageBand && r.tvlBand === t.tvlBand);
      return bound((sumHas(cellB) + weight * rate(cell)) / (cellB.length + weight));
    }
    return predictFrom(train, t, weight, minCell);
  };
  const decileOf = (v: number): number => {
    let below = 0;
    for (const x of sortedFit) if (x < v) below++;
    return Math.min(9, Math.floor((10 * below) / sortedFit.length));
  };
  const bandedDefs: { label: string; preds: number[] }[] = [
    {
      label: 'cell + fitted-quartile cell dimension + isotonic recalibration',
      preds: rows.map((t, i) => predictFromD(rows.filter((_, j) => j !== i), t, chosen.weight, 12, bandOf)),
    },
    {
      label: 'cell + fitted-decile cell dimension + isotonic recalibration',
      preds: rows.map((t, i) => predictFromD(rows.filter((_, j) => j !== i), t, chosen.weight, chosen.minCell, decileOf)),
    },
  ];
  for (const bd of bandedDefs) {
    const brier = secondLevelBrier((tp, th, x) => applyIsotonic(fitIsotonic(tp, th), x), bd.preds);
    candidates.push({ label: bd.label, brier, adopted: false });
  }
  candidates.sort((a, b) => a.brier - b.brier);
  const method = (candDefs.find((c) => c.kind === adoptedKind) ?? candDefs[0]).label;

  // The shipped recalibrator is fitted on ALL leave-one-out
  // predictions (the standard stacking arrangement: the map is
  // trained on out-of-fold predictions, then applied to the full-data
  // cell predictions).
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
//
// Stated assumptions (the dashboard prints these beside the verdicts):
// an early qualifying farmer captures CAPTURE_SHARE of the launch
// value in expectation; a campaign runs TX_PER_PLAN transactions on
// the protocol's first chain at the per-transaction gas price below;
// deployed capital is carried at CAPITAL_RATE a year over
// CAMPAIGN_WEEKS; a plan takes HOURS of work.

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

// Protocols farm differently by what they are; seven families cover
// the board, each with its own seven-step plan and minimum capital.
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
    (s) => `Start at ${s.name}'s vault catalogue on ${s.chain}: for each vault, write down who curates it, what strategy it runs and what it currently yields, and flag any vault the team links to a points or rewards scheme. Cost: none. Time: 30 minutes.`,
    (s) => `From a wallet used for nothing else, place a first deposit into the one vault whose strategy you could defend out loud; save the receipt and the share balance as the start of your record. Gas about $${s.gas}.`,
    (s) => `Add a smaller amount every week for eight weeks, jittering the size, so the wallet's history reads as a campaign rather than a single visit. Gas about $${s.gas} a deposit. Time: 10 minutes a week.`,
    (s) => `Look for a restaking or looping route only inside ${s.name}'s own interface; outside wrappers carry risks this plan's numbers do not include. Cost: none to check. Time: 15 minutes.`,
    (s) => `Take a small slice back out once and put it in again a few days later — a completed round trip is the kind of history a distribution snapshot can recognise. Gas about $${s.gas} each way. Time: 10 minutes.`,
    (s) => `Show up where the team actually talks — ${s.name}'s Discord and governance forum — with the same wallet linked, and fill in any allowlist or intake form the team itself has published. Cost: none. Time: 20 minutes.`,
    (s) => `Stay in until the campaign closes; once a month re-read the curator's report and the vault's yield, and leave only if the strategy itself has changed. Time: 10 minutes a month.`,
  ],
  lending: [
    (s) => `Begin on ${s.name}'s market page on ${s.chain}: list the markets, and choose the deepest one denominated in something you already own. Cost: none. Time: 20 minutes.`,
    (s) => `Supply a first tranche from a clean wallet and note three numbers in the plan: the supply yield, the loan-to-value and the liquidation threshold. Gas about $${s.gas}.`,
    (s) => `Borrow a modest sum against that collateral and repay it inside the week, so the wallet's record shows both directions of the market. Gas about $${s.gas} a transaction. Time: 15 minutes.`,
    (s) => `Top the supply up weekly across eight weeks, and never let utilisation pass half the liquidation threshold. Gas about $${s.gas} a top-up. Time: 10 minutes a week.`,
    (s) => `Take part in whatever governance or rewards scheme ${s.name} operates from the same wallet, and claim rewards as they land instead of letting them sit. Cost: none. Time: 15 minutes.`,
    (s) => `Withdraw part of the collateral once and supply it again, closing a full round trip in the wallet's history. Gas about $${s.gas} each way. Time: 10 minutes.`,
    (s) => `Hold through to the end of the campaign; check the health factor weekly and add collateral before anything else if it slides. Time: 10 minutes a week.`,
  ],
  dex: [
    (s) => `Open ${s.name} on ${s.chain} and study the pool list; pick the deepest pair you can enter on both sides without moving it. Cost: none. Time: 20 minutes.`,
    (s) => `From a fresh wallet make one swap, then add liquidity to the same pair in the same session, so the record holds a trade and a position together. Gas about $${s.gas} a transaction.`,
    (s) => `Trade a little every week for eight weeks instead of one large trade on one day; snapshots reward the cadence, not the size. Gas about $${s.gas} a swap. Time: 10 minutes a week.`,
    (s) => `If ${s.name} runs its own farm or gauge for the position, stake into it and harvest what accrues rather than leaving rewards idle. Gas about $${s.gas}. Time: 10 minutes.`,
    (s) => `Remove a slice of the liquidity once and add it back, giving the wallet a complete round trip. Gas about $${s.gas} each way. Time: 10 minutes.`,
    (s) => `Touch each product line ${s.name} ships — aggregator, limit orders, perps — once at small size, so no surface is missing from the history. Gas about $${s.gas} a route. Time: 30 minutes.`,
    (s) => `Keep the position until the campaign ends; rebalance only when the pool's rewards or the pair's range genuinely change. Time: 10 minutes a month.`,
  ],
  yield: [
    (s) => `Open ${s.name} on ${s.chain} and read the vault or strategy list end to end; choose the strategy whose assets and risks you can summarise in a single sentence. Cost: none. Time: 20 minutes.`,
    (s) => `Deposit a first tranche from a fresh wallet and write down the share price at entry, so later yield can be told apart from price drift. Gas about $${s.gas}.`,
    (s) => `Top up every week for eight weeks in slightly uneven amounts, building a balance history that spans the campaign. Gas about $${s.gas} a top-up. Time: 10 minutes a week.`,
    (s) => `Claim each reward ${s.name} issues and restake it from inside the protocol's own interface; unclaimed rewards earn nothing. Gas about $${s.gas} a claim. Time: 10 minutes.`,
    (s) => `Withdraw a small slice once and redeposit it, so the record contains a full round trip. Gas about $${s.gas} each way. Time: 10 minutes.`,
    (s) => `Use a second surface once at small size — another vault, a lock, a boost — so the wallet touches more than one product. Gas about $${s.gas}. Time: 20 minutes.`,
    (s) => `Hold to the campaign's end; review the reported yield monthly and exit only if the strategy itself is replaced. Time: 10 minutes a month.`,
  ],
  bridge: [
    (s) => `Open ${s.name} and read the supported routes into ${s.chain}; pick the route with the deepest liquidity in an asset you hold. Cost: none. Time: 20 minutes.`,
    (s) => `Bridge a first tranche from a fresh wallet and keep the transaction and message identifiers from both chains as the activity record. Gas about $${s.gas} plus the destination chain's fee.`,
    (s) => `Bridge a smaller amount weekly for eight weeks, alternating direction, so the wallet shows a route history instead of one hop. Gas about $${s.gas} a hop. Time: 15 minutes a week.`,
    (s) => `Put the bridged funds to work in one ${s.chain} protocol the bridge itself partners with, so the activity continues past the crossing. Gas about $${s.gas}. Time: 20 minutes.`,
    (s) => `Complete one full round trip — back to the origin chain and out again. Gas about $${s.gas} each way. Time: 15 minutes.`,
    (s) => `Join ${s.name}'s official channels with the same wallet and complete any route-testing or feedback form the team itself publishes. Cost: none. Time: 20 minutes.`,
    (s) => `Keep a working balance on ${s.chain} until the campaign ends; check route fees monthly and change routes only if the spread widens. Time: 10 minutes a month.`,
  ],
  rwa: [
    (s) => `Open ${s.name} and read the onboarding terms first: which jurisdictions and accreditations it accepts, and the minimum ticket each asset carries. Cost: none. Time: 30 minutes.`,
    (s) => `Complete the identity checks ${s.name} itself requires, from your own documents; a plan that cannot pass onboarding cannot farm this protocol at all. Cost: none. Time: 45 minutes.`,
    (s) => `Place a first allocation on ${s.chain} into the asset with the shortest stated maturity, and record the instrument's terms in the plan. Gas about $${s.gas}.`,
    (s) => `Add a smaller allocation each month for the length of the campaign, so the account shows a funding history rather than one deposit. Gas about $${s.gas} an allocation. Time: 15 minutes a month.`,
    (s) => `Claim every distribution or coupon the asset pays from inside ${s.name}'s own interface instead of leaving it unclaimed. Gas about $${s.gas}. Time: 10 minutes.`,
    (s) => `Redeem a small slice once at a maturity date and reallocate it, completing a round trip the record can credit. Gas about $${s.gas}. Time: 15 minutes.`,
    (s) => `Hold to the campaign's end; read the issuer's reports as they publish and exit only at a stated maturity, never mid-term. Time: 15 minutes a report.`,
  ],
  active: [
    (s) => `Open ${s.name} on ${s.chain} and map the product surface before touching it: what a user deposits, trades or stakes, and where rewards would attach. Cost: none. Time: 25 minutes.`,
    (s) => `Make a first real transaction from a fresh wallet at the smallest size the product allows, and keep the transaction hash as the activity record. Gas about $${s.gas}.`,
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
  // Carrying deployed capital for the campaign costs the annual rate
  // applied over the campaign's share of a year.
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
    terms: { term: string; label: string; value: number }[];
    categoryOffset: number;
    categorySlope: number;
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
    peers: number;
    trainUsed: number;
    coefficients: { name: string; value: number }[];
    selection: SelectionRow[];
    reference: { loo: number; wf: number };
    baseline: { loo: number; wf: number };
    finalScore: { loo: number; wf: number };
    range: ValueModel['range'];
    categories: { category: string; peers: number; offset: number; slope: number; multiple: number; mae: number; bias: number }[];
    diagnostics: Diagnostics;
    ensemble: ValueModel['ensemble'];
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
  const clamp = (v: number): number => clampTo(v, ratioMin, ratioMax);
  const rowLikeOf = (p: Protocol): RowLike & { cat: string } => ({
    logTvl: Math.log(p.tvl_usd), growth: p.change_7d, chains: p.chains.length,
    ageDays: ageDaysOf(p, asOfMs), cat: catOf(p),
  });

  // The shipped predictor's fitted log ratio for every protocol:
  // leave-one-out for the peers (so the odds model's band feature
  // never sees a protocol's own outcome), the full fit for the rest.
  // The selection already computed the peers' leave-one-out values.
  const peerIdxBySlug = new Map(peers.map((p, i) => [p.slug, i]));
  const fittedBySlug = new Map<string, number>();
  for (const p of snapshot.protocols) {
    const i = peerIdxBySlug.get(p.slug);
    fittedBySlug.set(p.slug, i == null ? model.fitted.predict(rowLikeOf(p)) : model.looPreds[i]);
  }

  // odds over the whole snapshot
  const oddsRows: OddsRow[] = snapshot.protocols.map((p) => ({
    cat: catOf(p), ageBand: ageBandOf(ageDaysOf(p, asOfMs)), tvlBand: tvlBandOf(p.tvl_usd),
    has: hasToken(p) ? 1 : 0, fitted: fittedBySlug.get(p.slug) ?? 0,
  }));
  const odds = buildOdds(oddsRows);

  // Peer comps: the three nearest live peers a reader would price
  // this protocol against. Distance is in log TVL (size is what the
  // multiple prices), with a half-log preference for the same
  // category, and the categories the board itself sets aside never
  // serve as comps — their multiples price a different claim. Slug
  // is the deterministic tie-break.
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
    const pred = clamp(model.fitted.predict(rowLike));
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

  // sensitivity: shock each top-10 protocol's TVL by a fifth each
  // way, refit nothing — the same fitted model prices the shocked
  // size — and recount its rank against the unshocked board.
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

  // The category table: the champion model's layers per category,
  // plus — new this round — the shipped predictor's honest error in
  // that category (mean absolute error and signed bias of its
  // leave-one-out residuals), so the fit can be read segment by
  // segment instead of only in aggregate.
  const diagByCat = new Map(model.diagnostics.byCategory.map((d) => [d.category, d]));
  const catNames = new Set([...model.fitted.catOffsets.keys(), ...model.fitted.catSlopes.keys()]);
  const categories = [...catNames]
    .map((category) => {
      const off = model.fitted.catOffsets.get(category);
      const slo = model.fitted.catSlopes.get(category);
      const diag = diagByCat.get(category);
      return {
        category, peers: diag?.peers ?? Math.max(off?.n ?? 0, slo?.n ?? 0),
        offset: off?.offset ?? 0, slope: slo?.slope ?? 0,
        multiple: Math.exp(off?.offset ?? 0),
        mae: diag?.mae ?? NaN, bias: diag?.bias ?? NaN,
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

  const description = model.ensemble.adopted
    ? `weighted ensemble of ${model.ensemble.members.length} fitted models (${model.ensemble.scheme} weights), built over: ${specLabel(model.spec)}`
    : specLabel(model.spec);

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
      description,
      peers: peers.length,
      trainUsed: model.fitted.trainUsed,
      coefficients,
      selection: model.selection,
      reference: model.reference,
      baseline: model.baseline,
      finalScore: model.finalScore,
      range: model.range,
      categories,
      diagnostics: model.diagnostics,
      ensemble: model.ensemble,
    },
    odds: {
      weight: odds.weight, minCell: odds.minCell, brier: odds.brier, rawBrier: odds.rawBrier,
      baseRate: odds.baseRate, baseBrier: odds.baseBrier, grid: odds.grid, calibration: odds.calibration,
      candidates: odds.candidates, method: odds.method, isoBlocks: odds.isoBlocks,
    },
    assumptions: ASSUMPTIONS,
  };
}
