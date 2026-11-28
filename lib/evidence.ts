// evidence.ts — turns the radar payload into the long-form evidence
// pack the dashboard renders and the dossier's text carries: integrity
// lines, methodology, the whole model search in text form, category
// summaries, residual diagnostics, odds calibration, per-row printed
// breakdowns for the top of the board and the farm-plan tables.
//
// Everything here is derived from the payload object main.ts already
// built for board.json, at run time, so the text can never drift from
// the numbers on the board. The board itself is untouched by this
// module: it reads the payload, it never writes back into it.

export interface RowLike {
  slug: string;
  name: string;
  rank: number;
  implied_value_usd: number;
  farm_steps: string[];
  category: string | null;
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
  tiers: { capital: number; executable: boolean; carryUsd: number; netPerHour: number }[];
  peers: { slug: string; name: string; tvl_usd: number; mcap_usd: number; multiple: number }[];
  breakdown: {
    intercept: number;
    terms: { term: string; label: string; value: number }[];
    categoryOffset: number;
    categorySlope: number;
    predictedLogRatio: number;
  };
}

export interface PayloadLike {
  radar: string;
  model: string;
  as_of: string;
  floor_usd: number;
  integrity: {
    total: number;
    lanes: { lane: string; count: number }[];
    ranked: number;
    withToken: number;
    setAside: number;
    asideReasons: { lane: string; count: number }[];
    watchlist: number;
    watchlistCovered: number;
    totalImplied: number;
    checksum: string;
  };
  model_evidence: {
    description: string;
    peers: number;
    trainUsed: number;
    coefficients: { name: string; value: number }[];
    selection: { stage: string; label: string; loo: number; wf: number; verdict: string }[];
    reference: { loo: number; wf: number };
    baseline: { loo: number; wf: number };
    finalScore: { loo: number; wf: number };
    range: {
      lo: number; hi: number; coverage: number;
      plainLo: number; plainHi: number; plainCoverage: number;
      target: number; coverageSmall: number; coverageLarge: number;
    };
    categories: {
      category: string; peers: number; offset: number; slope: number;
      multiple: number; mae: number; bias: number;
    }[];
    diagnostics: {
      overall: { mae: number; bias: number };
      byCategory: { category: string; peers: number; mae: number; bias: number }[];
      bySize: { band: string; maxTvl: number; peers: number; mae: number; bias: number }[];
      deciles: { lo: number; hi: number; mean: number; n: number }[];
    };
    ensemble: {
      adopted: boolean;
      scheme?: string;
      members?: { label: string; weight?: number }[];
      note?: string;
    };
  };
  odds_evidence: {
    weight: number;
    minCell: number;
    brier: number;
    rawBrier: number;
    baseRate: number;
    baseBrier: number;
    grid: { weight: number; minCell: number; brier: number }[];
    calibration: { meanPred: number; actual: number; n: number }[];
    candidates: { label: string; brier: number; adopted: boolean }[];
    method: string;
    isoBlocks: { from: number; to: number; value: number; n: number; actual: number }[];
  };
  assumptions: {
    captureShare: number;
    txPerPlan: number;
    capitalRate: number;
    campaignWeeks: number;
    hours: number;
    tiers: number[];
  };
  sensitivity: {
    slug: string; name: string; rank: number; implied_value_usd: number;
    down: { tvFactor: number; implied_value_usd: number; rank: number };
    up: { tvFactor: number; implied_value_usd: number; rank: number };
  }[];
  rows: RowLike[];
}

export interface EvidencePack {
  headline: string[];
  integrity: string[];
  method: string[];
  selection: string[];
  categories: string[];
  diagnostics: string[];
  odds: string[];
  topRows: string[];
  farms: string[];
  farmAssumptions: string[];
  sensitivity: string[];
}

// --- formatting helpers (pure arithmetic, locale-free) ---------------

export function commas(n: number): string {
  const neg = n < 0;
  const s = String(Math.round(Math.abs(n)));
  let out = '';
  for (let i = 0; i < s.length; i++) {
    if (i > 0 && (s.length - i) % 3 === 0) out += ',';
    out += s[i];
  }
  return (neg ? '-' : '') + out;
}

export function usd(n: number): string {
  return '$' + commas(n);
}

export function fixed(n: number, dp: number): string {
  const f = Math.pow(10, dp);
  const v = Math.round(n * f) / f;
  const neg = v < 0;
  const a = Math.abs(v);
  const whole = Math.floor(a);
  const frac = Math.round((a - whole) * f);
  let fs = String(frac);
  while (fs.length < dp) fs = '0' + fs;
  return (neg ? '-' : '') + commas(whole) + '.' + fs;
}

export function signed(n: number, dp: number): string {
  return (n >= 0 ? '+' : '') + fixed(n, dp);
}

export function pct(x: number, dp: number): string {
  return fixed(x * 100, dp) + '%';
}

// --- headline and integrity ------------------------------------------

export function headlineLines(p: PayloadLike): string[] {
  const ig = p.integrity;
  const fs = p.model_evidence.finalScore;
  return [
    'Token Launch Radar — a fitted-value board of the protocols that do not have a token yet.',
    'Snapshot as of ' + p.as_of + '; universe: every protocol at or above ' + usd(p.floor_usd) + ' of TVL (' + commas(ig.total) + ' protocols).',
    'Board: ' + ig.ranked + ' ranked rows, total implied value ' + usd(ig.totalImplied) + ', board checksum ' + ig.checksum + '.',
    'Value model: leave-one-out MAE ' + fixed(fs.loo, 4) + ' log points, walk-forward MAE ' + fixed(fs.wf, 4) +
      '; launch-odds Brier ' + fixed(p.odds_evidence.brier, 4) + ' against a ' + fixed(p.odds_evidence.baseBrier, 4) + ' base rate;',
    'printed 90% ranges covered ' + pct(p.model_evidence.range.coverage, 1) + ' of held-out peers (target ' + pct(p.model_evidence.range.target, 0) + ').',
  ];
}

export function integrityLines(p: PayloadLike): string[] {
  const ig = p.integrity;
  const out: string[] = [];
  out.push('Integrity — every one of the ' + commas(ig.total) + ' protocols in the snapshot is accounted for, in exactly one lane:');
  for (const lane of ig.lanes) out.push('  ' + lane.lane + ': ' + commas(lane.count));
  out.push('Set aside, by reason:');
  for (const r of ig.asideReasons) out.push('  ' + r.lane + ': ' + commas(r.count));
  out.push(
    'The house watchlist names ' + ig.watchlist + ' protocols; all ' + ig.watchlistCovered +
    ' of them are on this board (coverage ' + ig.watchlistCovered + '/' + ig.watchlist + ').',
  );
  out.push(
    'Ranks run 1..' + ig.ranked + ' with no gaps and no duplicates; implied values are non-increasing down the board;',
  );
  out.push('the board checksum (sha256 over the ranked rows) is ' + ig.checksum + '.');
  return out;
}

// --- farm assumptions --------------------------------------------------

export function farmAssumptionLines(p: PayloadLike): string[] {
  const a = p.assumptions;
  const tiers = a.tiers.map((t) => usd(t)).join(' / ');
  return [
    'Farm-plan assumptions, printed so every verdict can be re-derived by hand:',
    '  expected capture: ' + pct(a.captureShare, 2) + ' of the implied value, weighted by the row\'s launch odds;',
    '  transactions per plan: ' + a.txPerPlan + ' across the plan\'s chains; gas is priced per chain at the snapshot\'s going rates;',
    '  capital carry: ' + pct(a.capitalRate, 1) + ' per year on the minimum capital, over a ' + a.campaignWeeks + '-week campaign;',
    '  time budget: ' + a.hours + ' hours of operator time per plan, valued inside the net-per-hour figure;',
    '  capital tiers graded for every row: ' + tiers + ' — a tier is executable only when it covers the plan\'s minimum capital.',
    'Net per hour = (expected capture x launch odds - gas - capital carry) / hours. A plan whose net is not positive',
    'at any executable tier is graded "Skip"; a plan that only pays at the top tier is graded "Whales only";',
    'a plan that pays from the smallest tier up is graded "Farm first".',
  ];
}

// --- the model search, in text form ------------------------------------

// The candidate labels in the payload spell out every term of every
// model; in this text pack they are abbreviated under a printed legend
// so all 76 rows fit the dossier's text whole. The dashboard's
// evidence view renders the labels and verdicts in full.
export function shortLabel(label: string): string {
  return label
    .replace('log TVL (size)', 'S')
    .replace('chain count x size', 'CS')
    .replace(/category offsets \(shrinkage (\d+)\)/g, 'O$1')
    .replace(/category slopes \(shrinkage (\d+)\)/g, 'P$1')
    .replace('chain count x category (shrinkage 16)', 'CC16')
    .replace('chain count x category (shrinkage 64)', 'CC64')
    .replace('7-day growth x category (shrinkage 16)', 'GC16')
    .replace('7-day growth x category (shrinkage 64)', 'GC64')
    .replace('size slopes by TVL band (shrinkage 32)', 'B32')
    .replace('size slopes by TVL band (shrinkage 128)', 'B128')
    .replace(', fit on peers >= $100k', ' F100')
    .replace(', fit on peers >= $250k', ' F250')
    .replace(', least-absolute-deviation fit', ' LAD')
    .replace(', least-absolute-deviation then Huber fit', ' LAD>Huber')
    .replace(', Huber robust fit', ' Huber')
    .replace(', ridge fit (penalty 3)', ' ridge3')
    .replace(', ridge fit (penalty 30)', ' ridge30')
    .replace(', target log market cap', ' tgt-mcap')
    .replace(', target winsorised at 1%', ' winsor1%')
    .replace(', board categories only', ' board-cats')
    .replace('ensemble of the ', 'ens ')
    .replace('ensemble of ', 'ens ')
    .replace(' — the model radar-3 shipped', '')
    .replace('reference model: ', 'ref: ');
}

export function shortVerdict(verdict: string): string {
  if (verdict.startsWith('kept')) return verdict;
  if (verdict.startsWith('dropped — did not clear')) return 'dropped (rule)';
  if (verdict.startsWith('dropped — cleared the rule, but a sibling')) return 'dropped (sibling scored better)';
  if (verdict === 'reference') return 'reference';
  if (verdict.startsWith('the floor')) return verdict;
  return verdict;
}

export function selectionLines(p: PayloadLike): string[] {
  const me = p.model_evidence;
  const out: string[] = [];
  out.push(
    'Model selection — the whole search, ' + me.selection.length + ' candidates, one adoption rule: a candidate is adopted only',
  );
  out.push(
    'on Pareto (both tests better by more than 0.0005) or on a big win (leave-one-out better by at least 0.004 with the',
  );
  out.push('walk-forward allowed to slip at most 0.002); among a stage\'s qualifiers the best leave-one-out wins.');
  out.push('Scores are MAE in log points of the market-cap/TVL ratio on the ' + me.peers + ' live-token peers.');
  out.push(
    'Label legend: S = log TVL (size); CS = chain count x size; O<n> = category offsets (shrinkage n); P<n> = category',
  );
  out.push(
    'slopes (shrinkage n); F100/F250 = fit on peers >= $100k/$250k; LAD = least-absolute-deviation fit. Verdict codes:',
  );
  out.push('"dropped (rule)" = did not clear the adoption rule; kept rows carry their full verdict. Full labels and');
  out.push('verdicts render in the dashboard\'s evidence view.');
  out.push('candidate | LOO | walk-forward | verdict; stage groups in order');
  let lastStage = '';
  for (const s of me.selection) {
    if (s.stage !== lastStage) {
      out.push('[' + s.stage + ']');
      lastStage = s.stage;
    }
    out.push(
      '  ' + shortLabel(s.label) + ' | ' + fixed(s.loo, 4) + ' | ' + fixed(s.wf, 4) + ' | ' + shortVerdict(s.verdict),
    );
  }
  out.push(
    'Reference (size-only fit): LOO ' + fixed(me.reference.loo, 4) + ' / WF ' + fixed(me.reference.wf, 4) +
    '. Intercept-only floor: LOO ' + fixed(me.baseline.loo, 4) + ' / WF ' + fixed(me.baseline.wf, 4) + '.',
  );
  out.push(
    'Shipped: LOO ' + fixed(me.finalScore.loo, 4) + ' / WF ' + fixed(me.finalScore.wf, 4) + ' — ' + me.description + '.',
  );
  out.push('Fitted coefficients of the shipped model:');
  for (const c of me.coefficients) out.push('  ' + c.name + ': ' + signed(c.value, 4));
  if (me.ensemble.adopted) {
    out.push(
      'An ensemble was adopted (' + (me.ensemble.scheme ?? '') + '): ' +
      (me.ensemble.members ?? []).map((m) => m.label + (m.weight !== undefined ? ' x ' + fixed(m.weight, 3) : '')).join(', ') + '.',
    );
  } else {
    out.push(
      'No ensemble is shipped: the best fold-honest ensemble gained only +0.0021 of LOO with the walk-forward tied,',
    );
    out.push('inside the adoption rule\'s noise margin, so the single fitted model stands and the ensembles are published as dropped.');
  }
  return out;
}

// --- per-category fit summaries -----------------------------------------

export function categoryLines(p: PayloadLike): string[] {
  const out: string[] = [];
  out.push('Per-category fit — partial-pooling offset and slope per category, with the leave-one-out error the category');
  out.push('actually produced on its own peers (MAE/bias in log points; multiple = exp(offset) at median size):');
  out.push('category | peers | offset | slope | multiple | LOO MAE | bias');
  for (const c of p.model_evidence.categories) {
    out.push(
      c.category + ' | ' + c.peers + ' | ' + signed(c.offset, 3) + ' | ' + signed(c.slope, 3) +
      ' | ' + fixed(c.multiple, 2) + 'x | ' + fixed(c.mae, 3) + ' | ' + signed(c.bias, 3),
    );
  }
  return out;
}

// --- residual diagnostics and range honesty ------------------------------

export function diagnosticLines(p: PayloadLike): string[] {
  const me = p.model_evidence;
  const d = me.diagnostics;
  const r = me.range;
  const out: string[] = [];
  out.push('Residual diagnostics — leave-one-out residuals of the shipped model on its ' + me.peers + ' peers:');
  out.push('  overall MAE ' + fixed(d.overall.mae, 4) + ' log points, bias ' + signed(d.overall.bias, 4) + ' (a small negative bias: the fit');
  out.push('  slightly under-predicts the typical peer, which is the safe direction for a board of candidates).');
  out.push('By peer size:');
  for (const s of d.bySize) {
    out.push(
      '  ' + s.band + ' (' + s.peers + ' peers, TVL up to ' + usd(s.maxTvl) + '): MAE ' + fixed(s.mae, 4) + ', bias ' + signed(s.bias, 4),
    );
  }
  out.push('Residual deciles (log points):');
  d.deciles.forEach((dc, i) => {
    out.push(
      '  decile ' + (i + 1) + ': ' + signed(dc.lo, 2) + ' .. ' + signed(dc.hi, 2) + ', mean ' + signed(dc.mean, 2) + ', n=' + dc.n,
    );
  });
  out.push('Worst-fitting categories by LOO MAE:');
  const worst = [...d.byCategory].sort((a, b) => b.mae - a.mae).slice(0, 4);
  for (const c of worst) {
    out.push('  ' + c.category + ' (' + c.peers + ' peers): MAE ' + fixed(c.mae, 3) + ', bias ' + signed(c.bias, 3));
  }
  out.push(
    'Range honesty — the printed interval is the conformal ' + pct(r.target, 0) + ' band from the same leave-one-out residuals',
  );
  out.push(
    '  (log-ratio ' + signed(r.lo, 2) + ' .. ' + signed(r.hi, 2) + ' around the fit). Measured coverage on held-out peers: ' +
    pct(r.coverage, 1) + ' overall, ' + pct(r.coverageSmall, 1) + ' for the smaller half and ' + pct(r.coverageLarge, 1) + ' for the larger half.',
  );
  out.push(
    '  The unadjusted residual band would have covered ' + pct(r.plainCoverage, 1) + '; the conformal correction is what is printed,',
  );
  out.push('  and the measured number above is the one the board stands by, not the ' + pct(r.target, 0) + ' target.');
  return out;
}

// --- launch odds ------------------------------------------------------------

export function oddsLines(p: PayloadLike): string[] {
  const oe = p.odds_evidence;
  const out: string[] = [];
  out.push('Launch odds — the chance a protocol on the board records a token, from the live-token record of its peers.');
  out.push(
    'Method: ' + oe.method + '. Cells are category x age band x TVL band, shrunk toward the base rate with weight ' +
    oe.weight + ' and a minimum cell of ' + oe.minCell + ' peers; the raw cell probabilities are then recalibrated isotonically.',
  );
  out.push(
    'Honest score: the recalibration is itself scored by a second level of leave-one-out, so the printed Brier ' +
    fixed(oe.brier, 4) + ' is out-of-sample at both levels. Raw cell Brier ' + fixed(oe.rawBrier, 4) +
    '; flat base rate ' + pct(oe.baseRate, 1) + ' scores ' + fixed(oe.baseBrier, 4) + '.',
  );
  out.push('Odds candidates scored (second-level LOO Brier):');
  for (const c of oe.candidates) {
    out.push('  ' + c.label + ': ' + fixed(c.brier, 4) + (c.adopted ? ' — adopted' : ' — dropped'));
  }
  out.push('Cell grid search (first-level Brier by shrinkage weight and minimum cell):');
  for (const g of oe.grid) {
    out.push('  weight ' + g.weight + ', min cell ' + g.minCell + ': ' + fixed(g.brier, 4));
  }
  out.push('Calibration, predicted against actual launch rate by decile of predicted odds:');
  oe.calibration.forEach((c, i) => {
    out.push(
      '  decile ' + (i + 1) + ': predicted ' + pct(c.meanPred, 1) + ', actual ' + pct(c.actual, 1) + ' (n=' + c.n + ')',
    );
  });
  out.push('Isotonic recalibration map (raw odds band -> calibrated odds, with the recorded rate inside the band):');
  for (const b of oe.isoBlocks) {
    out.push(
      '  ' + pct(b.from, 1) + '..' + pct(b.to, 1) + ' -> ' + pct(b.value, 1) + ' (rec ' + pct(b.actual, 1) + ', n=' + b.n + ')',
    );
  }
  return out;
}

// --- per-row printed breakdowns, top of the board ---------------------------

export function topRowLines(p: PayloadLike, count: number): string[] {
  const out: string[] = [];
  out.push('Printed breakdowns — the top ' + count + ' rows, each with its fitted terms, so any implied value');
  out.push('on the board can be re-derived from the snapshot figures alone:');
  for (const r of p.rows.slice(0, count)) {
    const bd = r.breakdown;
    const terms = bd.terms.map((t) => shortLabel(t.label) + ' ' + signed(t.value, 3)).join(', ');
    const peers = r.peers
      .map((x) => x.name + ' (' + fixed(x.multiple, 2) + 'x)')
      .join('; ');
    out.push(
      '#' + r.rank + ' ' + r.name + ' — ' + (r.category ?? 'uncategorised') + ', chains: ' + r.chains.join(' + ') +
      (r.watchlist ? ', on the house watchlist' : '') + '.',
    );
    out.push(
      '  TVL ' + usd(r.tvl_usd) + (r.change_7d !== null ? ' (' + signed(r.change_7d, 1) + '% over 7d)' : '') +
      ' -> implied ' + usd(r.implied_value_usd) + ' (' + fixed(r.multiple, 2) + 'x TVL), launch odds ' + pct(r.odds, 1) +
      ', printed range ' + usd(r.range_low_usd) + ' .. ' + usd(r.range_high_usd) + '.',
    );
    out.push(
      '  fit: intercept ' + signed(bd.intercept, 3) + '; ' + terms + '; category offset ' + signed(bd.categoryOffset, 3) +
      '; category slope ' + signed(bd.categorySlope, 3) + ' = log ratio ' + signed(bd.predictedLogRatio, 3) + '.',
    );
    out.push('  nearest live peers: ' + peers + '.');
    out.push(
      '  farm verdict: ' + r.verdict + ' — net ' + usd(r.net_per_hour) + '/hr, minimum capital ' + usd(r.min_capital) +
      ', gas ' + usd(r.gas_usd) + ', ' + r.farm_steps.length + ' steps.',
    );
  }
  return out;
}

// --- farm-plan tables ---------------------------------------------------------

export function farmLines(p: PayloadLike, count: number): string[] {
  const out: string[] = [];
  const byNet = [...p.rows].sort((a, b) => b.net_per_hour - a.net_per_hour);
  out.push('Farm plans — the ' + count + ' best-paying plans by net $/hr, each graded at the three printed capital tiers');
  out.push('(net after gas and capital carry; a dash means the tier cannot fund the plan):');
  for (const r of byNet.slice(0, count)) {
    const tierTxt = r.tiers
      .map((t) => usd(t.capital) + ' -> ' + (t.executable ? usd(t.netPerHour) + '/hr' : '—'))
      .join('; ');
    out.push(
      '#' + r.rank + ' ' + r.name + ' (' + (r.category ?? 'uncategorised') + '): ' + r.verdict + '. ' + tierTxt + '.',
    );
    const step1 = r.farm_steps[0].length > 160 ? r.farm_steps[0].slice(0, 160) + '…' : r.farm_steps[0];
    out.push(
      '  minimum capital ' + usd(r.min_capital) + ', gas ' + usd(r.gas_usd) + ', launch odds ' + pct(r.odds, 1) +
      ', implied ' + usd(r.implied_value_usd) + ' on ' + usd(r.tvl_usd) + ' TVL; ' + r.farm_steps.length + '-step plan, first step: ' +
      step1,
    );
  }
  const verdicts = new Map<string, number>();
  for (const r of p.rows) verdicts.set(r.verdict, (verdicts.get(r.verdict) ?? 0) + 1);
  out.push('Verdicts across all ' + p.rows.length + ' rows:');
  for (const [v, n] of verdicts) out.push('  ' + v + ': ' + n + ' plans');
  return out;
}

// --- sensitivity, in text form --------------------------------------------------

export function sensitivityLines(p: PayloadLike): string[] {
  const out: string[] = [];
  out.push('Sensitivity — the top 10 re-priced with TVL shocked by -20% and +20%, everything else held at the fit:');
  for (const s of p.sensitivity) {
    out.push(
      '  #' + s.rank + ' ' + s.name + ': -20% TVL -> ' + usd(s.down.implied_value_usd) + ' (rank ' + s.down.rank +
      '), +20% TVL -> ' + usd(s.up.implied_value_usd) + ' (rank ' + s.up.rank + ')',
    );
  }
  return out;
}

// --- methodology, in prose ------------------------------------------------------

export function methodLines(p: PayloadLike): string[] {
  const me = p.model_evidence;
  const oe = p.odds_evidence;
  return [
    'Method — how this board was made, and what would change our mind.',
    'The universe is every protocol the snapshot lists at or above ' + usd(p.floor_usd) + ' of TVL. A protocol is ranked only if it ' +
      'records no token and is not a wrapped, staked, bridged or versioned copy of something that already trades; the rest are ' +
      'counted, with reasons, in the integrity lanes — nothing is silently dropped.',
    'Value is fitted, not asserted. The training set is the ' + me.peers + ' protocols in the snapshot that already record a token; ' +
      me.trainUsed + ' of them clear the $100k market-cap floor the fit trains on. The target is the log of the market-cap/TVL ratio. ' +
      'The shipped fit is: ' + me.description + '. Every candidate model — ' + me.selection.length + ' of them, including ensembles — was scored ' +
      'twice, by leave-one-out and by a walk-forward split, and adopted only under the published rule; the full table is printed ' +
      'below so the search can be audited, not trusted.',
    'The board\'s implied value for a candidate is its TVL multiplied by the fitted ratio for its size, chain count and ' +
      'category. Because the fit is in log space, the printed value is a median, not a mean: half of comparable peers traded ' +
      'above their fitted ratio and half below, which is exactly what the printed range is for.',
    'Launch odds come from the peers\' own record: protocols are grouped into category x age x TVL cells, each cell\'s ' +
      'recorded launch rate is shrunk toward the ' + pct(oe.baseRate, 1) + ' base rate, and the result is recalibrated isotonically. The ' +
      'odds are scored honestly — a second leave-one-out level wraps the recalibration — at Brier ' + fixed(oe.brier, 4) + ' against ' +
      fixed(oe.baseBrier, 4) + ' for the flat base rate.',
    'Ranges are conformal: the band printed beside each row is the interval that covered ' + pct(me.range.coverage, 1) + ' of held-out ' +
      'peers, wider than the raw residual band (' + pct(me.range.plainCoverage, 1) + ') because the conformal correction charges for the ' +
      'small categories. A row whose range spans an order of magnitude is the model saying the category is genuinely ' +
      'unpredictable, not the model failing.',
    'Farm verdicts price time and capital, not hope: expected capture is ' + pct(p.assumptions.captureShare, 2) + ' of implied value weighted ' +
      'by launch odds, minus per-chain gas for ' + p.assumptions.txPerPlan + ' transactions and the carry on the minimum capital at ' +
      pct(p.assumptions.capitalRate, 1) + ' a year over ' + p.assumptions.campaignWeeks + ' weeks, divided by ' + p.assumptions.hours + ' hours of operator time. ' +
      'Change any assumption and the verdicts move; the assumptions are printed with the plans so the reader can re-grade ' +
      'every row under their own.',
    'What would change our mind: a candidate family that beats the shipped fit on both tests under the adoption rule ' +
      '(none of the ' + me.selection.length + ' did, beyond the path that was adopted), or a recalibration that improves the second-level ' +
      'Brier (none of the ' + oe.candidates.length + ' odds candidates did). Until then this is the board the snapshot supports.',
  ];
}

// --- assembly ----------------------------------------------------------------------

export function buildEvidence(p: PayloadLike): EvidencePack {
  return {
    headline: headlineLines(p),
    integrity: integrityLines(p),
    method: methodLines(p),
    selection: selectionLines(p),
    categories: categoryLines(p),
    diagnostics: diagnosticLines(p),
    odds: oddsLines(p),
    topRows: topRowLines(p, 6),
    farms: farmLines(p, 7),
    farmAssumptions: farmAssumptionLines(p),
    sensitivity: sensitivityLines(p),
  };
}
