// app.js — token launch radar dashboard. Reads window.RADAR from ../data.js,
// which main.ts writes beside this page's folder. No network, no storage:
// every render is a pure function of that one dataset.

const R = window.RADAR;
const rows = R.rows;
const ev = R.evidence;

const TERM_LABEL = {
  logTvl: 'log TVL (size)',
  growth: '7-day TVL growth',
  logAge: 'log age with no token',
  logChains: 'log chain count',
};

const $ = (id) => document.getElementById(id);

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function fmtUsd(n) {
  return '$' + Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function fmtShort(n) {
  if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
  if (n >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
  if (n >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K';
  return '$' + Math.round(n);
}

function fmtPct(x, digits) {
  return (x * 100).toFixed(digits) + '%';
}

function verdictClass(v) {
  if (v === 'Farm first' || v === 'Worth farming') return 'v-good';
  if (v.startsWith('Skip')) return 'v-bad';
  return 'v-mid';
}

// --- header strip -----------------------------------------------------------

function renderStrip() {
  const watch = rows.filter((r) => r.watchlist).length;
  const stats = [
    [String(R.protocols), 'protocols accounted'],
    [String(rows.length), 'ranked pre-token'],
    [String(watch), 'watchlist covered'],
    [fmtShort(R.total_implied_usd), 'total implied'],
    [ev.coverage_pct.toFixed(1) + '%', 'interval coverage'],
  ];
  $('strip').innerHTML = stats
    .map(([b, s]) => `<div class="stat"><b>${esc(b)}</b><span>${esc(s)}</span></div>`)
    .join('');
  $('asof').textContent = R.as_of;
  $('proto-total').textContent = R.protocols;
  $('checksum').textContent = R.checksum;
}

// --- board ------------------------------------------------------------------

function fillFilters() {
  const cats = [...new Set(rows.map((r) => r.category).filter(Boolean))].sort();
  $('f-category').innerHTML = '<option value="">All categories</option>' +
    cats.map((c) => `<option>${esc(c)}</option>`).join('');
  const chains = [...new Set(rows.flatMap((r) => r.chains))].sort();
  $('f-chain').innerHTML = '<option value="">All chains</option>' +
    chains.map((c) => `<option>${esc(c)}</option>`).join('');
}

function visibleRows() {
  const q = $('q').value.trim().toLowerCase();
  const cat = $('f-category').value;
  const chain = $('f-chain').value;
  const growth = $('f-growth').value;
  const watchOnly = $('f-watch').checked;
  const sort = $('f-sort').value;
  let out = rows.filter((r) => {
    if (q && !r.name.toLowerCase().includes(q) && !r.slug.includes(q)) return false;
    if (cat && r.category !== cat) return false;
    if (chain && !r.chains.includes(chain)) return false;
    if (watchOnly && !r.watchlist) return false;
    if (growth === 'up' && !(r.change_7d !== null && r.change_7d > 0)) return false;
    if (growth === 'down' && !(r.change_7d !== null && r.change_7d < 0)) return false;
    return true;
  });
  const by = {
    rank: (a, b) => a.rank - b.rank,
    implied: (a, b) => b.implied_value_usd - a.implied_value_usd,
    tvl: (a, b) => b.tvl_usd - a.tvl_usd,
    odds: (a, b) => b.odds - a.odds,
    net: (a, b) => b.net_per_hour_usd - a.net_per_hour_usd,
    growth: (a, b) => (b.change_7d ?? -Infinity) - (a.change_7d ?? -Infinity),
  }[sort];
  out = out.slice().sort(by);
  return out;
}

function renderBoard() {
  const out = visibleRows();
  $('count').textContent = `Showing ${out.length} of ${rows.length} ranked protocols`;
  $('rows').innerHTML = out.map((r) => {
    const g = r.change_7d === null
      ? '<span class="range">—</span>'
      : `<span class="${r.change_7d >= 0 ? 'up' : 'down'}">${r.change_7d >= 0 ? '+' : ''}${r.change_7d.toFixed(1)}%</span>`;
    return `<tr data-slug="${esc(r.slug)}">
      <td>${r.rank}</td>
      <td><span class="name">${esc(r.name)}</span>${r.watchlist ? '<span class="watch">watchlist</span>' : ''}<span class="slug">${esc(r.slug)}</span></td>
      <td>${esc(r.category ?? '—')}</td>
      <td class="num">${fmtShort(r.tvl_usd)}</td>
      <td class="num">${g}</td>
      <td class="num"><b>${fmtShort(r.implied_value_usd)}</b></td>
      <td class="num range">${fmtShort(r.interval_lo_usd)} – ${fmtShort(r.interval_hi_usd)}</td>
      <td class="num">${fmtPct(r.odds, 0)}</td>
      <td class="num">${r.net_per_hour_usd >= 0 ? '$' + r.net_per_hour_usd.toFixed(2) : '−$' + Math.abs(r.net_per_hour_usd).toFixed(2)}</td>
      <td class="verdict ${verdictClass(r.verdict)}">${esc(r.verdict)}</td>
    </tr>`;
  }).join('');
  for (const tr of document.querySelectorAll('#rows tr')) {
    tr.addEventListener('click', () => openDetail(tr.getAttribute('data-slug')));
  }
}

// --- detail dialog ----------------------------------------------------------

function openDetail(slug) {
  const r = rows.find((x) => x.slug === slug);
  if (!r) return;
  const parts = Object.entries(r.contributions)
    .map(([t, v]) => (t === 'clamp'
      ? `<dt>Clamp to the range peers show</dt><dd>${v >= 0 ? '+' : ''}${v.toFixed(4)} in log space</dd>`
      : `<dt>${esc(TERM_LABEL[t] ?? t)} (coef ${ev.coefficients[t]})</dt><dd>${v >= 0 ? '+' : ''}${v.toFixed(4)} in log space</dd>`))
    .join('');
  const sum = r.base_log_ratio + Object.values(r.contributions).reduce((s, v) => s + v, 0);
  const recomputed = r.tvl_usd * Math.exp(sum);
  const drift = Math.abs(recomputed - r.implied_value_usd) / r.implied_value_usd;
  const age = r.age_days === null ? 'unlisted' : r.age_days >= 365 ? (r.age_days / 365).toFixed(1) + ' years' : r.age_days + ' days';
  $('detail').innerHTML = `<div class="dlg">
    <button class="close" type="button" id="dlg-close">Close</button>
    <h2>#${r.rank} ${esc(r.name)}</h2>
    <p class="meta">${esc(r.slug)} · ${esc(r.category ?? 'Uncategorised')} · ${esc(r.chains.join(', ') || 'no chain listed')}${r.watchlist ? ' · on the snapshot watchlist' : ''}</p>
    <dl class="kv">
      <dt>TVL</dt><dd>${fmtUsd(r.tvl_usd)}</dd>
      <dt>7-day TVL change</dt><dd>${r.change_7d === null ? 'unreported' : r.change_7d.toFixed(2) + '%'}</dd>
      <dt>Age with no token</dt><dd>${age}</dd>
      <dt>Implied launch value</dt><dd><b>${fmtUsd(r.implied_value_usd)}</b></dd>
      <dt>Prediction range (90%)</dt><dd>${fmtUsd(r.interval_lo_usd)} – ${fmtUsd(r.interval_hi_usd)}</dd>
      <dt>Token odds</dt><dd>${fmtPct(r.odds, 1)} — from ${esc(r.odds_cell)}</dd>
      <dt>Farm verdict</dt><dd><span class="verdict ${verdictClass(r.verdict)}">${esc(r.verdict)}</span> at ${r.net_per_hour_usd >= 0 ? '$' + r.net_per_hour_usd.toFixed(2) : '−$' + Math.abs(r.net_per_hour_usd).toFixed(2)} net per hour</dd>
      <dt>Minimum viable capital</dt><dd>${fmtUsd(r.min_capital_usd)}</dd>
    </dl>
    <h3>Model breakdown</h3>
    <dl class="kv">
      <dt>Base (log mcap/TVL)</dt><dd>${r.base_log_ratio.toFixed(4)}</dd>
      ${parts}
      <dt>Sum in log space</dt><dd>${sum.toFixed(4)} → multiple ${Math.exp(sum).toFixed(3)}× TVL</dd>
      <dt>Recomputed here</dt><dd>${fmtUsd(recomputed)} — the same number board.json carries (drift ${(drift * 100).toFixed(3)}%, from printed rounding)</dd>
    </dl>
    <h3>Farm plan</h3>
    <ol class="steps">${r.farm_steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>
  </div>`;
  $('dlg-close').addEventListener('click', () => $('detail').close());
  $('detail').showModal();
}

// --- evidence view ----------------------------------------------------------

function renderEvidence() {
  const termRows = ev.terms.map((t) => `<tr>
      <td>${esc(t.label)}</td>
      <td>${t.loo_before.toFixed(3)} → ${t.loo_after.toFixed(3)}</td>
      <td>${t.wf_before.toFixed(3)} → ${t.wf_after.toFixed(3)}</td>
      <td class="${t.kept ? 'kept' : 'dropped'}">${t.kept ? 'KEPT' : 'DROPPED'}</td>
    </tr>`).join('');
  $('evidence').innerHTML = `<div class="cards">
    <div class="card">
      <h3>The value model, tested twice</h3>
      <p>log(market cap / TVL) fitted by least squares on the ${ev.peers} protocols whose token already trades. Every candidate term — a per-category base shrunk toward the peer mean by partial pooling, log TVL, 7-day growth, log age, log chain count — is kept only when it lowers BOTH held-out errors: leave-one-out cross-validation and a walk-forward split (fit on the earliest 60% of peers by listing date, scored on the rest). Predictions are clamped to the range of multiples the live peers actually show.</p>
      <table class="mini">
        <thead><tr><th>Term</th><th>Leave-one-out MAE</th><th>Walk-forward MAE</th><th>Verdict</th></tr></thead>
        <tbody>${termRows}</tbody>
      </table>
      <p class="dim">Global-mean baseline: LOO ${ev.baseline_loo.toFixed(3)}, walk-forward ${ev.baseline_wf.toFixed(3)}. Final model: LOO ${ev.final_loo.toFixed(3)}, walk-forward ${ev.final_wf.toFixed(3)}. Errors are mean absolute error in log space — the peer multiples are heavy-tailed, so a squared metric would let two or three extreme peers decide every term.</p>
    </div>
    <div class="card">
      <h3>Ranges that admit their error</h3>
      <p>Each row's range is its fitted value shifted by the 5th and 95th percentiles of the model's own leave-one-out residuals (per category where at least 8 peers allow it, else the global percentiles, ${ev.resid_q05.toFixed(2)} to +${ev.resid_q95.toFixed(2)} in log space) — a conformal-style range that follows the residuals' real shape.</p>
      <p>Checked against the live peers: <b>${ev.coverage_pct.toFixed(1)}%</b> of them have an actual market cap inside the range the model prints for them, against a 90% target.</p>
      <h3>Token odds, scored</h3>
      <p>Odds are the share of look-alike protocols (same category, age band and TVL band, ${ev.odds.cells} cells) that already record a token, smoothed toward the wider group. Leave-one-out Brier score: <b>${ev.odds.model_brier.toFixed(3)}</b> for the cell model against <b>${ev.odds.base_brier.toFixed(3)}</b> for the flat base rate of ${fmtPct(ev.odds.global_rate, 1)} — lower is better.</p>
    </div>
    <div class="card">
      <h3>Farm verdict assumptions</h3>
      <p>Expected capture: an early qualifying farmer takes ${(ev.assumptions.capture_rate * 100).toFixed(2)}% of the launch value in expectation, weighted by the protocol's token odds.</p>
      <p>Costs: gas priced per transaction from each plan's own chain table (14 transactions over the campaign) plus working capital charged ${(ev.assumptions.capital_apr * 100).toFixed(0)}% a year over ${ev.assumptions.campaign_weeks} weeks. Net $/hour divides the remainder by the plan's 9 hours of work.</p>
      <p class="dim">Verdicts: Farm first ≥ $25/hr · Worth farming ≥ $8/hr · Only if early ≥ $2/hr · Marginal ≥ $0 · Skip below that. Minimum viable capital is the smallest working balance that makes a plan's positions register as genuine use, by category.</p>
    </div>
  </div>`;
  $('lanes').innerHTML = R.lanes.map((l) => `<div class="lane">
      <b>${l.count}</b>
      <span class="lname">${esc(l.lane)}</span>
      <span>${fmtShort(l.tvl_usd)} TVL</span>
      <span class="ldetail">${esc(l.detail)}</span>
    </div>`).join('');
}

// --- tabs and wiring ----------------------------------------------------------

function show(view) {
  $('view-board').hidden = view !== 'board';
  $('view-evidence').hidden = view !== 'evidence';
  $('tab-board').classList.toggle('active', view === 'board');
  $('tab-evidence').classList.toggle('active', view === 'evidence');
}

$('tab-board').addEventListener('click', () => show('board'));
$('tab-evidence').addEventListener('click', () => show('evidence'));
for (const id of ['q', 'f-category', 'f-chain', 'f-growth', 'f-watch', 'f-sort']) {
  $(id).addEventListener('input', renderBoard);
  $(id).addEventListener('change', renderBoard);
}

renderStrip();
fillFilters();
renderBoard();
renderEvidence();
