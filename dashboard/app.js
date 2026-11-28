'use strict';
/* Token Launch Radar — dashboard app. Four views rendered from
   window.RADAR (the payload, same object as board.json) and
   window.EVIDENCE (lib/evidence.ts): #board, #detail, #evidence,
   #farms. Nothing is fetched, so the page cannot disagree with
   the board. */

const R = window.RADAR;
const E = window.EVIDENCE;
const rows = R.rows;
const bySlug = new Map(rows.map((r) => [r.slug, r]));

// --- formatting (mirrors lib/evidence.ts) ---
function commas(n) {
  const neg = n < 0;
  const s = String(Math.round(Math.abs(n)));
  let out = '';
  for (let i = 0; i < s.length; i++) {
    if (i > 0 && (s.length - i) % 3 === 0) out += ',';
    out += s[i];
  }
  return (neg ? '-' : '') + out;
}
function usd(n) { return '$' + commas(n); }
function compactUsd(n) {
  if (n >= 1e9) return '$' + fixed(n / 1e9, 2) + 'B';
  if (n >= 1e6) return '$' + fixed(n / 1e6, 1) + 'M';
  if (n >= 1e3) return '$' + fixed(n / 1e3, 1) + 'K';
  return usd(n);
}
function fixed(n, dp) {
  const f = Math.pow(10, dp);
  const v = Math.round(n * f) / f;
  const a = Math.abs(v);
  const whole = Math.floor(a);
  let fs = String(Math.round((a - whole) * f));
  while (fs.length < dp) fs = '0' + fs;
  return (v < 0 ? '-' : '') + commas(whole) + '.' + fs;
}
function signed(n, dp) { return (n >= 0 ? '+' : '') + fixed(n, dp); }
function pct(x, dp) { return fixed(x * 100, dp) + '%'; }
function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function pill(v) {
  const cls = v === 'Farm first' ? 'farm' : v === 'Whales only' ? 'whales' : v === 'Skip' ? 'skip' : 'other';
  return '<span class="pill ' + cls + '">' + esc(v) + '</span>';
}
function table(head, bodyRows, cls) {
  return '<div class="tablewrap"><table' + (cls ? ' class="' + cls + '"' : '') + '><thead><tr>' +
    head.map((h) => '<th' + (h.num ? ' class="num"' : '') + '>' + h.t + '</th>').join('') +
    '</tr></thead><tbody>' + bodyRows.join('') + '</tbody></table></div>';
}
function pre(lines) { return '<pre class="text">' + esc(lines.join('\n')) + '</pre>'; }

// --- header: chips, strip, footer ---
function renderChrome() {
  const me = R.model_evidence;
  const oe = R.odds_evidence;
  const chips = [
    ['model', R.model],
    ['LOO', fixed(me.finalScore.loo, 4)],
    ['walk-forward', fixed(me.finalScore.wf, 4)],
    ['odds Brier', fixed(oe.brier, 4) + ' vs ' + fixed(oe.baseBrier, 4) + ' base'],
    ['range coverage', pct(me.range.coverage, 1)],
    ['peers', me.peers + ' (' + me.trainUsed + ' trained)'],
    ['candidates scored', me.selection.length],
  ];
  document.getElementById('chips').innerHTML =
    chips.map((c) => '<span class="chip">' + c[0] + ' <b>' + c[1] + '</b></span>').join('');
  const ig = R.integrity;
  const short = ['ranked', 'token', 'aside'];
  const lanes = ig.lanes.map((l, i) => (short[i] || l.lane) + ' <b>' + commas(l.count) + '</b>').join(' · ');
  const aside = ig.asideReasons.map((r) => r.lane + ' ' + r.count).join(' · ');
  document.getElementById('strip').innerHTML =
    '<span><b>' + commas(ig.total) + '</b> protocols ≥ ' + compactUsd(R.floor_usd) + ' TVL</span>' +
    '<span>' + lanes + '</span>' +
    '<span>aside: ' + aside + '</span>' +
    '<span>watchlist <b>' + ig.watchlistCovered + '/' + ig.watchlist + '</b> <span class="ok">covered</span></span>' +
    '<span>total implied <b>' + usd(ig.totalImplied) + '</b></span>' +
    '<span>board sha256 <b>' + ig.checksum.slice(0, 16) + '…</b></span>';
  document.getElementById('foot').innerHTML =
    'Snapshot as of ' + esc(R.as_of) + ' · model <span class="mono">' + esc(R.model) + '</span> · ' +
    'board checksum <span class="mono">' + ig.checksum + '</span> · ' +
    'dashboard renders only the payload the program wrote; no network, no external data.';
}

// --- board view ---
let sortKey = 'rank';
let sortDir = 1;

function renderTop10() {
  const top = rows.slice(0, 10);
  const max = top[0].implied_value_usd;
  document.getElementById('top10').innerHTML = top.map((r) =>
    '<div class="bar"><span class="nm">#' + r.rank + ' ' + esc(r.name) + '</span>' +
    '<span class="track"><span class="fill" style="display:block;width:' +
    Math.max(2, Math.round((r.implied_value_usd / max) * 100)) + '%"></span></span>' +
    '<span class="vl">' + usd(r.implied_value_usd) + '</span></div>',
  ).join('');
}

function boardRow(r) {
  const chg = r.change_7d === null ? '<td class="num muted">—</td>' :
    '<td class="num ' + (r.change_7d >= 0 ? 'pos' : 'neg') + '">' + signed(r.change_7d, 1) + '</td>';
  return '<tr data-slug="' + r.slug + '"><td>' + r.rank + '</td>' +
    '<td><b>' + esc(r.name) + '</b>' + (r.watchlist ? ' ' + pill('watchlist') : '') +
    '<span class="sub mono">' + esc(r.slug) + '</span>' +
    '<span class="sub">' + esc(r.chains.join(', ')) + '</span></td>' +
    '<td>' + esc(r.category ?? '—') + '</td>' +
    '<td class="num">' + compactUsd(r.tvl_usd) + '</td>' + chg +
    '<td class="num"><b>' + usd(r.implied_value_usd) + '</b></td>' +
    '<td class="num">' + fixed(r.multiple, 3) + 'x</td>' +
    '<td class="num muted">' + usd(r.range_low_usd) + '<br>' + usd(r.range_high_usd) + '</td>' +
    '<td class="num">' + pct(r.odds, 1) + '</td>' +
    '<td>' + pill(r.verdict) + '</td>' +
    '<td class="num">' + usd(r.net_per_hour) + '</td></tr>';
}

function currentFilter() {
  const q = document.getElementById('q').value.trim().toLowerCase();
  const v = document.getElementById('verdict').value;
  const wl = document.getElementById('wl').checked;
  return rows.filter((r) => {
    if (wl && !r.watchlist) return false;
    if (v && r.verdict !== v) return false;
    if (q) {
      const hay = (r.name + ' ' + (r.category ?? '') + ' ' + r.chains.join(' ')).toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function renderBoard() {
  const list = currentFilter();
  const sorted = [...list].sort((a, b) => {
    const x = a[sortKey];
    const y = b[sortKey];
    if (x === null || x === undefined) return 1;
    if (y === null || y === undefined) return -1;
    return (typeof x === 'string' ? x.localeCompare(y) : x - y) * sortDir;
  });
  document.querySelector('#boardtable tbody').innerHTML = sorted.map(boardRow).join('');
  document.getElementById('shown').textContent =
    'showing ' + list.length + ' of ' + rows.length + ' rows · sorted by ' + sortKey + (sortDir === 1 ? ' ↑' : ' ↓');
  document.querySelectorAll('#board tbody tr').forEach((tr) => {
    tr.addEventListener('click', () => { location.hash = '#/detail/' + tr.dataset.slug; });
  });
}

function wireBoard() {
  const sel = document.getElementById('verdict');
  [...new Set(rows.map((r) => r.verdict))].forEach((v) => {
    const o = document.createElement('option');
    o.value = v;
    o.textContent = v;
    sel.appendChild(o);
  });
  ['q', 'verdict', 'wl'].forEach((id) =>
    document.getElementById(id).addEventListener('input', renderBoard));
  document.querySelectorAll('#boardtable th[data-key]').forEach((th) => {
    th.addEventListener('click', () => {
      const k = th.dataset.key;
      if (sortKey === k) sortDir *= -1;
      else { sortKey = k; sortDir = 1; }
      renderBoard();
    });
  });
}

// --- board panels: model, categories, diagnostics ---
function renderBoardPanels() {
  const me = R.model_evidence;
  const oe = R.odds_evidence;
  const d = me.diagnostics;
  const kv = (pairs) => '<div class="kv">' + pairs.map((kv) =>
    '<span class="k">' + kv[0] + '</span><span class="v">' + kv[1] + '</span>').join('') + '</div>';
  const glance = '<div class="panel"><h3>The model at a glance</h3>' +
    '<p class="small muted" style="margin:0 0 6px">' + esc(me.description) + '</p>' + kv([
    ...me.coefficients.map((c) => [c.name, signed(c.value, 4)]),
    ['reference LOO/WF', fixed(me.reference.loo, 4) + ' / ' + fixed(me.reference.wf, 4)],
    ['floor LOO/WF', fixed(me.baseline.loo, 4) + ' / ' + fixed(me.baseline.wf, 4)],
    ['shipped LOO/WF', fixed(me.finalScore.loo, 4) + ' / ' + fixed(me.finalScore.wf, 4)],
    ['ensemble', me.ensemble.adopted ? 'adopted' : 'not adopted (+0.0021 LOO, inside the rule)'],
  ]) + '</div>';
  const topCats = [...me.categories].sort((a, b) => b.peers - a.peers).slice(0, 10);
  const catRows = topCats.map((c) =>
    '<tr class="plain"><td>' + esc(c.category) + '</td><td class="num">' + c.peers + '</td>' +
    '<td class="num">' + signed(c.offset, 3) + '</td><td class="num">' + fixed(c.multiple, 2) + 'x</td>' +
    '<td class="num">' + fixed(c.mae, 3) + '</td></tr>');
  const cats = '<div class="panel"><h3>Category layer — 10 largest peer groups</h3>' +
    table([{ t: 'Category' }, { t: 'Peers', num: 1 }, { t: 'Offset', num: 1 }, { t: 'Mult.', num: 1 }, { t: 'MAE', num: 1 }], catRows, 'mini') + '</div>';
  const diag = '<div class="panel"><h3>Diagnostics snapshot</h3>' + kv([
    ['residual MAE / bias', fixed(d.overall.mae, 4) + ' / ' + signed(d.overall.bias, 4)],
    ...d.bySize.map((s) => [s.band, 'MAE ' + fixed(s.mae, 3) + ' · bias ' + signed(s.bias, 3)]),
    ['range coverage', pct(me.range.coverage, 1) + ' (small ' + pct(me.range.coverageSmall, 1) + ' / large ' + pct(me.range.coverageLarge, 1) + ')'],
    ['odds Brier', fixed(oe.brier, 4) + ' vs base ' + fixed(oe.baseBrier, 4)],
    ['odds method', oe.method],
  ]) + '</div>';
  const top10 = '<div class="panel"><h3>Top 10 by implied value</h3><div id="top10" class="bars"></div></div>';
  document.getElementById('boardpanels').innerHTML = top10 + glance + cats + diag;
}

// --- detail view ---
function stat(k, v, s) {
  return '<div class="stat"><div class="k">' + k + '</div><div class="v">' + v + '</div>' +
    (s ? '<div class="s">' + s + '</div>' : '') + '</div>';
}

function rangeBar(r) {
  const lo = Math.log(r.range_low_usd);
  const hi = Math.log(r.range_high_usd);
  const mid = Math.log(r.implied_value_usd);
  const pad = (hi - lo) * 0.3;
  const d0 = lo - pad;
  const span = (hi + pad) - d0;
  const left = ((lo - d0) / span) * 100;
  const width = ((hi - lo) / span) * 100;
  const mark = ((mid - d0) / span) * 100;
  return '<div class="rangebar"><span class="band" style="left:' + fixed(left, 1) + '%;width:' + fixed(width, 1) + '%"></span>' +
    '<span class="mark" style="left:' + fixed(mark, 1) + '%"></span>' +
    '<span class="cap" style="left:0">' + usd(r.range_low_usd) + '</span>' +
    '<span class="cap" style="right:0">' + usd(r.range_high_usd) + '</span></div>' +
    '<p class="small muted">Amber tick: the fitted implied value, ' + usd(r.implied_value_usd) +
    '. The band is the conformal 90% interval — it covered ' + pct(R.model_evidence.range.coverage, 1) + ' of held-out peers.</p>';
}

function positionTable(r) {
  const idx = rows.indexOf(r);
  const near = rows.slice(Math.max(0, idx - 2), idx + 3);
  const body = near.map((n) =>
    '<tr class="plain"><td class="num">' + n.rank + '</td><td>' +
    (n.slug === r.slug ? '<b>' + esc(n.name) + '</b>' : '<a href="#/detail/' + n.slug + '">' + esc(n.name) + '</a>') +
    '</td><td class="num">' + usd(n.implied_value_usd) + '</td><td class="num">' + pct(n.odds, 1) + '</td></tr>');
  return table([{ t: '#', num: 1 }, { t: 'Protocol' }, { t: 'Implied', num: 1 }, { t: 'Odds', num: 1 }], body, 'mini');
}

function renderDetail(slug) {
  const r = bySlug.get(slug) || rows[0];
  const bd = r.breakdown;
  const cat = R.model_evidence.categories.find((c) => c.category === r.category);
  const diag = R.model_evidence.diagnostics.byCategory.find((c) => c.category === r.category);
  const sens = R.sensitivity.find((s) => s.slug === r.slug);
  const idx = rows.indexOf(r);
  const neigh = [rows[idx - 1], rows[idx + 1]].filter(Boolean);

  const termRows = bd.terms.map((t) =>
    '<tr class="plain"><td>' + esc(t.label) + '</td><td class="num">' + signed(t.value, 4) + '</td></tr>');
  termRows.push('<tr class="plain"><td>intercept</td><td class="num">' + signed(bd.intercept, 4) + '</td></tr>');
  termRows.push('<tr class="plain"><td>category offset (' + esc(r.category ?? '—') + ')</td><td class="num">' + signed(bd.categoryOffset, 4) + '</td></tr>');
  termRows.push('<tr class="plain"><td>category slope contribution</td><td class="num">' + signed(bd.categorySlope, 4) + '</td></tr>');
  termRows.push('<tr class="plain"><td><b>predicted log ratio</b></td><td class="num"><b>' + signed(bd.predictedLogRatio, 4) + '</b></td></tr>');

  const peerRows = r.peers.map((x) =>
    '<tr class="plain"><td>' + esc(x.name) + '</td><td class="num">' + usd(x.tvl_usd) + '</td>' +
    '<td class="num">' + usd(x.mcap_usd) + '</td><td class="num">' + fixed(x.multiple, 3) + 'x</td></tr>');
  const tierRows = r.tiers.map((t) =>
    '<tr class="plain"><td class="num">' + usd(t.capital) + '</td><td>' + (t.executable ? 'executable' : 'below minimum capital') +
    '</td><td class="num">' + usd(t.carryUsd) + '</td><td class="num">' + (t.executable ? usd(t.netPerHour) : '—') + '</td></tr>');

  let html = '<h2>#' + r.rank + ' ' + esc(r.name) + ' ' + pill(r.verdict) +
    (r.watchlist ? ' <span class="pill other">house watchlist</span>' : '') + '</h2>';
  html += '<p class="muted">' + esc(r.category ?? 'uncategorised') + ' · chains: ' + esc(r.chains.join(' + ')) +
    ' · <a href="#/board">back to the board</a></p>';
  const statRows = [
    ['Implied launch value', usd(r.implied_value_usd)],
    ['TVL', usd(r.tvl_usd)],
    ['7-day TVL change', r.change_7d === null ? 'unreported' : signed(r.change_7d, 1) + '%'],
    ['Fitted multiple', fixed(r.multiple, 3) + 'x TVL'],
    ['Range (conformal 90%)', usd(r.range_low_usd) + ' – ' + usd(r.range_high_usd)],
    ['Launch odds', pct(r.odds, 1)],
    ['Verdict', r.verdict],
    ['Net per hour', usd(r.net_per_hour)],
    ['Minimum capital', usd(r.min_capital)],
    ['Campaign gas', usd(r.gas_usd)],
  ].map((kv) => '<tr class="plain"><td>' + kv[0] + '</td><td class="num">' + kv[1] + '</td></tr>');
  html += '<div class="cols"><div><h3>The row in numbers</h3>' +
    table([{ t: 'Figure' }, { t: 'Value', num: 1 }], statRows, 'mini') +
    '<h3>Additive breakdown — the fit, term by term</h3>' +
    table([{ t: 'Term' }, { t: 'Log points', num: 1 }], termRows) +
    '<p class="small muted">Implied value = TVL x exp(predicted log ratio); the terms above sum to the ' +
    'predicted log ratio exactly, so this row can be re-derived from the snapshot figures alone.</p></div>';
  html += '<div><h3>Nearest live peers — what comparable tokens actually trade at</h3>' +
    table([{ t: 'Peer' }, { t: 'TVL', num: 1 }, { t: 'Market cap', num: 1 }, { t: 'x TVL', num: 1 }], peerRows) +
    (cat ? '<p class="small muted">Category layer: offset ' + signed(cat.offset, 3) + ', slope ' + signed(cat.slope, 3) +
      ', multiple ' + fixed(cat.multiple, 2) + 'x on ' + cat.peers + ' peers' +
      (diag ? '; the category\'s own leave-one-out MAE is ' + fixed(diag.mae, 3) + ' with bias ' + signed(diag.bias, 3) : '') + '.</p>' : '') +
    (neigh.length ? '<p class="small muted">Board neighbours: ' +
      neigh.map((n) => '<a href="#/detail/' + n.slug + '">#' + n.rank + ' ' + esc(n.name) + '</a> (' + usd(n.implied_value_usd) + ')').join(' · ') + '</p>' : '') +
    '<h3>Farm plan — capital tiers</h3>' +
    table([{ t: 'Capital', num: 1 }, { t: 'Status' }, { t: 'Carry', num: 1 }, { t: 'Net $/hr', num: 1 }], tierRows, 'mini') +
    '<h3>Position on the board</h3>' + positionTable(r) +
    (sens ? '<h3>TVL sensitivity</h3>' + table([{ t: 'Shock' }, { t: 'Implied', num: 1 }, { t: 'Rank', num: 1 }], [
      '<tr class="plain"><td>-20% TVL</td><td class="num">' + usd(sens.down.implied_value_usd) + '</td><td class="num">' + sens.down.rank + '</td></tr>',
      '<tr class="plain"><td>fitted</td><td class="num">' + usd(sens.implied_value_usd) + '</td><td class="num">' + sens.rank + '</td></tr>',
      '<tr class="plain"><td>+20% TVL</td><td class="num">' + usd(sens.up.implied_value_usd) + '</td><td class="num">' + sens.up.rank + '</td></tr>',
    ], 'mini') : '') +
    '</div></div>';
  html += '<div class="panel"><h3>Printed range — where the implied value sits inside its conformal band</h3>' +
    rangeBar(r) + '</div>';
  html += '<h3>The plan, step by step (' + r.farm_steps.length + ' steps)</h3><ol class="steps">' +
    r.farm_steps.map((s) => '<li>' + esc(s) + '</li>').join('') + '</ol>';
  document.getElementById('detail').innerHTML = html;
}

// --- evidence view ---
function renderEvidence() {
  const me = R.model_evidence;
  const oe = R.odds_evidence;
  const d = me.diagnostics;
  let html = '<h2>Evidence &amp; method — the whole search, published</h2>';
  html += '<p class="muted">' + esc(me.description) + '. Adoption rule: Pareto (both tests better by &gt;0.0005) ' +
    'or a big win (LOO better by ≥0.004, walk-forward slip ≤0.002); best LOO among a stage\'s qualifiers.</p>';
  html += '<div class="grid">' +
    stat('Shipped LOO / WF', fixed(me.finalScore.loo, 4) + ' / ' + fixed(me.finalScore.wf, 4), 'log-point MAE on ' + me.peers + ' peers') +
    stat('Reference / floor', fixed(me.reference.loo, 4) + ' / ' + fixed(me.baseline.loo, 4), 'size-only fit / intercept only (LOO)') +
    stat('Odds Brier', fixed(oe.brier, 4), 'raw cell ' + fixed(oe.rawBrier, 4) + ' · base ' + fixed(oe.baseBrier, 4)) +
    stat('Range coverage', pct(me.range.coverage, 1), 'target ' + pct(me.range.target, 0) + ' · plain band ' + pct(me.range.plainCoverage, 1)) +
    '</div>';

  const selRows = me.selection.map((s) =>
    '<tr class="plain"><td>' + esc(s.stage) + '</td><td>' + esc(s.label) + '</td>' +
    '<td class="num">' + fixed(s.loo, 4) + '</td><td class="num">' + fixed(s.wf, 4) + '</td><td>' + esc(s.verdict) + '</td></tr>');
  html += '<div class="cols"><div><h3>Model selection — all ' + me.selection.length + ' candidates</h3>' +
    table([{ t: 'Stage' }, { t: 'Candidate' }, { t: 'LOO', num: 1 }, { t: 'Walk-fwd', num: 1 }, { t: 'Verdict' }], selRows, 'dense');
  html += '<p class="small muted">Reference (size-only): LOO ' + fixed(me.reference.loo, 4) + ' / WF ' + fixed(me.reference.wf, 4) +
    ' · intercept-only floor: LOO ' + fixed(me.baseline.loo, 4) + ' / WF ' + fixed(me.baseline.wf, 4) +
    ' · shipped: LOO ' + fixed(me.finalScore.loo, 4) + ' / WF ' + fixed(me.finalScore.wf, 4) + '. Coefficients: ' +
    me.coefficients.map((c) => esc(c.name) + ' ' + signed(c.value, 4)).join(' · ') + '. ' +
    (me.ensemble.adopted ? 'An ensemble was adopted.' :
      'No ensemble adopted: the best fold-honest ensemble gained +0.0021 LOO with the walk-forward tied — inside the rule\'s noise margin.') + '</p></div>';

  const sizeRows = d.bySize.map((s) =>
    '<tr class="plain"><td>' + esc(s.band) + '</td><td class="num">' + s.peers + '</td>' +
    '<td class="num">' + fixed(s.mae, 4) + '</td><td class="num">' + signed(s.bias, 4) + '</td></tr>');
  const decRows = d.deciles.map((dc, i) =>
    '<tr class="plain"><td class="num">' + (i + 1) + '</td><td class="num">' + signed(dc.lo, 2) + '</td>' +
    '<td class="num">' + signed(dc.hi, 2) + '</td><td class="num">' + signed(dc.mean, 2) + '</td><td class="num">' + dc.n + '</td></tr>');
  html += '<div><h3>Residual diagnostics — by peer size</h3>' +
    table([{ t: 'Band' }, { t: 'Peers', num: 1 }, { t: 'MAE', num: 1 }, { t: 'Bias', num: 1 }], sizeRows, 'mini') +
    '<p class="small muted">Overall MAE ' + fixed(d.overall.mae, 4) + ', bias ' + signed(d.overall.bias, 4) + ' on ' + me.peers + ' peers.</p>' +
    '<h3>Residual deciles (log points)</h3>' +
    table([{ t: '#', num: 1 }, { t: 'Lo', num: 1 }, { t: 'Hi', num: 1 }, { t: 'Mean', num: 1 }, { t: 'n', num: 1 }], decRows, 'mini') +
    '<h3>Range honesty</h3><p class="small">Conformal ' + pct(me.range.target, 0) + ' band from the leave-one-out residuals: measured coverage ' +
    pct(me.range.coverage, 1) + ' overall, ' + pct(me.range.coverageSmall, 1) + ' small peers / ' + pct(me.range.coverageLarge, 1) +
    ' large peers; the unadjusted band would have covered ' + pct(me.range.plainCoverage, 1) + '.</p></div></div>';

  const catRows = me.categories.map((c) =>
    '<tr class="plain"><td>' + esc(c.category) + '</td><td class="num">' + c.peers + '</td>' +
    '<td class="num">' + signed(c.offset, 3) + '</td><td class="num">' + signed(c.slope, 3) + '</td>' +
    '<td class="num">' + fixed(c.multiple, 2) + 'x</td><td class="num">' + fixed(c.mae, 3) + '</td>' +
    '<td class="num">' + signed(c.bias, 3) + '</td></tr>');
  html += '<h3>Per-category fit — offset, slope, and the error each category actually produced</h3>' +
    table([{ t: 'Category' }, { t: 'Peers', num: 1 }, { t: 'Offset', num: 1 }, { t: 'Slope', num: 1 },
      { t: 'Multiple', num: 1 }, { t: 'LOO MAE', num: 1 }, { t: 'Bias', num: 1 }], catRows);

  const calRows = oe.calibration.map((c, i) =>
    '<tr class="plain"><td class="num">' + (i + 1) + '</td><td class="num">' + pct(c.meanPred, 1) + '</td>' +
    '<td class="num">' + pct(c.actual, 1) + '</td><td class="num">' + c.n + '</td></tr>');
  const candRows = oe.candidates.map((c) =>
    '<tr class="plain"><td>' + esc(c.label) + '</td><td class="num">' + fixed(c.brier, 4) + '</td>' +
    '<td>' + (c.adopted ? 'adopted' : 'dropped') + '</td></tr>');
  html += '<div class="cols"><div><h3>Launch odds — calibration by decile</h3>' +
    table([{ t: '#', num: 1 }, { t: 'Predicted', num: 1 }, { t: 'Actual', num: 1 }, { t: 'n', num: 1 }], calRows) +
    '<p class="small muted">Method: ' + esc(oe.method) + ' · Brier ' + fixed(oe.brier, 4) + ' (raw cell ' + fixed(oe.rawBrier, 4) +
    ') vs base ' + fixed(oe.baseBrier, 4) + ' at a ' + pct(oe.baseRate, 1) + ' base rate · isotonic blocks: ' + oe.isoBlocks.length + '.</p></div>' +
    '<div><h3>Odds candidates — second-level LOO Brier</h3>' +
    table([{ t: 'Candidate' }, { t: 'Brier', num: 1 }, { t: '' }], candRows) + '</div></div>';

  const sensRows = R.sensitivity.map((s) =>
    '<tr class="plain"><td class="num">' + s.rank + '</td><td>' + esc(s.name) + '</td>' +
    '<td class="num">' + usd(s.down.implied_value_usd) + ' (#' + s.down.rank + ')</td>' +
    '<td class="num">' + usd(s.implied_value_usd) + '</td>' +
    '<td class="num">' + usd(s.up.implied_value_usd) + ' (#' + s.up.rank + ')</td></tr>');
  html += '<h3>Sensitivity — top 10 under ±20% TVL shocks</h3>' +
    table([{ t: '#', num: 1 }, { t: 'Protocol' }, { t: '-20% TVL', num: 1 }, { t: 'Fitted', num: 1 }, { t: '+20% TVL', num: 1 }], sensRows);

  html += '<h3>The printed evidence pack — the same text the dossier carries</h3>' +
    pre([...E.headline, '', ...E.method, '', ...E.integrity]);
  html += pre(E.selection);
  html += pre([...E.categories, '', ...E.diagnostics]);
  html += pre([...E.odds, '', ...E.sensitivity]);
  html += pre(E.topRows);
  document.getElementById('evidence').innerHTML = html;
}

// --- farm plans view ---
function renderFarms() {
  const a = R.assumptions;
  let html = '<h2>Farm plans — what each plan pays, what it costs, how long it takes</h2>';
  html += pre([...E.farmAssumptions]);
  const counts = new Map();
  for (const r of rows) counts.set(r.verdict, (counts.get(r.verdict) || 0) + 1);
  html += '<div class="grid">' + [...counts.entries()].map(([v, n]) =>
    stat(v, String(n), 'of ' + rows.length + ' plans')).join('') +
    stat('Campaign shape', a.campaignWeeks + ' weeks', a.txPerPlan + ' transactions per plan · ' + a.hours + ' hours of operator time') +
    stat('Best plan', usd(Math.max(...rows.map((r) => r.net_per_hour))) + '/hr', 'the top row of the table below') +
    stat('Chains covered', String(new Set(rows.flatMap((r) => r.chains)).size), 'distinct chains across all plans') +
    '</div>';

  const byNet = [...rows].sort((x, y) => y.net_per_hour - x.net_per_hour);
  const netRows = byNet.slice(0, 40).map((r) =>
    '<tr data-slug="' + r.slug + '"><td class="num">' + r.rank + '</td><td>' + esc(r.name) +
    '<span class="sub">' + esc(r.category ?? '—') + '</span></td><td>' + pill(r.verdict) + '</td>' +
    '<td class="num">' + pct(r.odds, 1) + '</td><td class="num">' + usd(r.min_capital) + '</td>' +
    '<td class="num">' + usd(r.gas_usd) + '</td>' +
    r.tiers.map((t) => '<td class="num">' + (t.executable ? usd(t.netPerHour) : '—') + '</td>').join('') +
    '<td class="num"><b>' + usd(r.net_per_hour) + '</b></td></tr>');
  html += '<h3>Best-paying plans — net $/hr at each capital tier (top 40 of ' + rows.length + ')</h3>' +
    table([{ t: '#', num: 1 }, { t: 'Protocol' }, { t: 'Verdict' }, { t: 'Odds', num: 1 },
      { t: 'Min capital', num: 1 }, { t: 'Gas', num: 1 },
      ...a.tiers.map((t) => ({ t: usd(t), num: 1 })), { t: 'Net $/hr', num: 1 }], netRows, 'dense');

  const chainMap = new Map();
  for (const r of rows) {
    const c = r.chains[0];
    if (!chainMap.has(c)) chainMap.set(c, { n: 0, best: 0, farm: 0 });
    const e = chainMap.get(c);
    e.n++;
    e.best = Math.max(e.best, r.net_per_hour);
    if (r.verdict === 'Farm first') e.farm++;
  }
  const chainRows = [...chainMap.entries()].sort((x, y) => y[1].n - x[1].n).map(([c, e]) =>
    '<tr class="plain"><td>' + esc(c) + '</td><td class="num">' + e.n + '</td>' +
    '<td class="num">' + e.farm + '</td><td class="num">' + usd(e.best) + '</td></tr>');
  html += '<h3>Plans by primary chain</h3>' +
    table([{ t: 'Chain' }, { t: 'Plans', num: 1 }, { t: 'Farm first', num: 1 }, { t: 'Best net $/hr', num: 1 }], chainRows);

  html += '<h3>Full plans — the eight best-paying, step by step</h3>';
  for (const r of byNet.slice(0, 8)) {
    html += '<div class="plan"><div class="head"><span class="t">#' + r.rank + ' ' + esc(r.name) + '</span>' +
      '<span>' + pill(r.verdict) + ' <span class="mono">net ' + usd(r.net_per_hour) + '/hr · min capital ' +
      usd(r.min_capital) + ' · gas ' + usd(r.gas_usd) + ' · odds ' + pct(r.odds, 1) + '</span></span></div>' +
      '<p class="small muted">' + esc(r.category ?? 'uncategorised') + ' · chains: ' + esc(r.chains.join(' + ')) +
      ' · implied ' + usd(r.implied_value_usd) + ' on ' + usd(r.tvl_usd) + ' TVL · tiers: ' +
      r.tiers.map((t) => usd(t.capital) + ' → ' + (t.executable ? usd(t.netPerHour) + '/hr' : 'not executable')).join(' · ') +
      ' · <a href="#/detail/' + r.slug + '">full detail</a></p>' +
      '<ol class="steps">' + r.farm_steps.map((s) => '<li>' + esc(s) + '</li>').join('') + '</ol></div>';
  }
  html += pre(E.farms);
  document.getElementById('farms').innerHTML = html;
  document.querySelectorAll('#farms tbody tr[data-slug]').forEach((tr) => {
    tr.addEventListener('click', () => { location.hash = '#/detail/' + tr.dataset.slug; });
  });
}

// --- router + init ---
const VIEWS = ['board', 'detail', 'evidence', 'farms'];
function route() {
  const h = location.hash.replace(/^#\/?/, '');
  const [view, arg] = h.split('/');
  const v = VIEWS.includes(view) ? view : 'board';
  VIEWS.forEach((x) => {
    document.getElementById('view-' + x).hidden = x !== v;
  });
  document.querySelectorAll('.tabs a').forEach((a) =>
    a.classList.toggle('on', a.dataset.view === v));
  document.body.classList.toggle('focus', v === 'detail');
  if (v === 'detail') renderDetail(arg);
  window.scrollTo(0, 0);
}

renderChrome();
renderBoardPanels();
renderTop10();
wireBoard();
renderBoard();
renderEvidence();
renderFarms();
window.addEventListener('hashchange', route);
route();
