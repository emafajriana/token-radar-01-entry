// radar-6 dashboard — renders window.RADAR (written by main.ts as
// data.js). No network, no framework: the board, the evidence and the
// detail view are all drawn from the one dataset the program computed.
// URL parameters exist for the entry's own screenshots and for shared
// links: ?view=evidence opens the evidence tab, ?detail=<slug> opens
// a protocol's detail view.
'use strict';
const R = window.RADAR;
const M = R.model_evidence;
const O = R.odds_evidence;
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (v) => (v >= 1e9 ? '$' + (v / 1e9).toFixed(2) + 'B' : v >= 1e6 ? '$' + (v / 1e6).toFixed(1) + 'M' : v >= 1e3 ? '$' + (v / 1e3).toFixed(1) + 'k' : '$' + Math.round(v));
const moneyFull = (v) => '$' + Math.round(v).toLocaleString('en-US');
const pct = (v, d = 0) => (v * 100).toFixed(d) + '%';
const f4 = (v) => (typeof v === 'number' && isFinite(v) ? v.toFixed(4) : '—');
const f3 = (v) => (typeof v === 'number' && isFinite(v) ? v.toFixed(3) : '—');
const signed = (v) => (typeof v === 'number' && isFinite(v) ? (v >= 0 ? '+' : '') + v.toFixed(3) : '—');
const growth = (v) => (v == null ? '—' : (v >= 0 ? '+' : '') + v.toFixed(1) + '%');
const growthCls = (v) => (v == null ? '' : v >= 0 ? 'pos' : 'neg');

// ---------------------------------------------------------- integrity strip
{
  const ig = R.integrity;
  const reasons = ig.asideReasons.map((r) => `${r.count} ${esc(r.lane)}`).join(' · ');
  $('strip').innerHTML =
    ig.lanes.map((l) => `<span class="lane"><b>${l.count}</b> <span>${esc(l.lane)}</span></span>`).join('') +
    `<span class="lane"><b>${ig.total}</b> <span>protocols in the snapshot, all accounted for</span></span>` +
    `<span class="lane"><span>set aside:</span> ${esc(reasons)}</span>` +
    `<span class="lane"><span>watchlist covered</span> <b class="ok">${ig.watchlistCovered}/${ig.watchlist}</b></span>` +
    `<span class="lane"><span>total implied</span> <b>${moneyFull(ig.totalImplied)}</b></span>` +
    `<span class="mono">board sha256 ${esc(ig.checksum.slice(0, 16))}…</span>`;
  $('asof').textContent = R.as_of;
}

// ---------------------------------------------------------- board table
const rowsEl = $('rows');
const allRows = R.rows;
const catSet = [...new Set(allRows.map((r) => r.category))].sort();
const chainSet = [...new Set(allRows.flatMap((r) => r.chains))].sort();
for (const c of catSet) $('f-cat').insertAdjacentHTML('beforeend', `<option value="${esc(c)}">${esc(c)}</option>`);
for (const c of chainSet) $('f-chain').insertAdjacentHTML('beforeend', `<option value="${esc(c)}">${esc(c)}</option>`);

function rowHtml(r) {
  return `<tr data-slug="${esc(r.slug)}">
    <td class="num">${r.rank}</td>
    <td><span class="name">${esc(r.name)}</span>${r.watchlist ? '<span class="watch">watchlist</span>' : ''}<br><span class="slug">${esc(r.slug)}</span></td>
    <td>${esc(r.category)}</td>
    <td>${esc(r.chains.slice(0, 3).join(', '))}${r.chains.length > 3 ? ' +' + (r.chains.length - 3) : ''}</td>
    <td class="num">${money(r.tvl_usd)}</td>
    <td class="num ${growthCls(r.change_7d)}">${growth(r.change_7d)}</td>
    <td class="num">${r.multiple.toFixed(3)}×</td>
    <td class="num"><b>${moneyFull(r.implied_value_usd)}</b></td>
    <td class="num">${money(r.range_low_usd)} – ${money(r.range_high_usd)}</td>
    <td class="num">${pct(r.odds, 0)}</td>
    <td class="verdict">${esc(r.verdict)}</td>
    <td class="num">${r.net_per_hour >= 100 ? Math.round(r.net_per_hour).toLocaleString('en-US') : r.net_per_hour.toFixed(1)}</td>
  </tr>`;
}

function currentFilters() {
  return {
    q: $('q').value.trim().toLowerCase(),
    cat: $('f-cat').value,
    chain: $('f-chain').value,
    growth: $('f-growth').value,
    watch: $('f-watch').checked,
    sort: $('f-sort').value,
  };
}
function applyFilters() {
  const f = currentFilters();
  let list = allRows.filter((r) => {
    if (f.q && !(r.name.toLowerCase().includes(f.q) || r.slug.includes(f.q))) return false;
    if (f.cat && r.category !== f.cat) return false;
    if (f.chain && !r.chains.includes(f.chain)) return false;
    if (f.watch && !r.watchlist) return false;
    if (f.growth === 'up' && !(r.change_7d != null && r.change_7d >= 0)) return false;
    if (f.growth === 'down' && !(r.change_7d != null && r.change_7d < 0)) return false;
    if (f.growth === 'hot' && !(r.change_7d != null && r.change_7d >= 20)) return false;
    return true;
  });
  const by = {
    rank: (a, b) => a.rank - b.rank,
    implied: (a, b) => b.implied_value_usd - a.implied_value_usd,
    tvl: (a, b) => b.tvl_usd - a.tvl_usd,
    odds: (a, b) => b.odds - a.odds,
    net: (a, b) => b.net_per_hour - a.net_per_hour,
    growth: (a, b) => (b.change_7d ?? -1e9) - (a.change_7d ?? -1e9),
  }[f.sort];
  list = [...list].sort(by);
  rowsEl.innerHTML = list.map(rowHtml).join('');
  $('count').textContent = `${list.length} of ${allRows.length} protocols`;
  for (const tr of rowsEl.querySelectorAll('tr')) {
    tr.addEventListener('click', () => openDetail(tr.getAttribute('data-slug')));
  }
}
for (const id of ['q', 'f-cat', 'f-chain', 'f-growth', 'f-watch', 'f-sort']) {
  $(id).addEventListener('input', applyFilters);
  $(id).addEventListener('change', applyFilters);
}
applyFilters();

// ---------------------------------------------------------- board rail
{
  const top = allRows.slice(0, 10);
  const max = top[0].implied_value_usd;
  $('top10').innerHTML = top.map((r) =>
    `<div class="bar-row"><span class="bar-name">${r.rank}. ${esc(r.name)}</span><span class="bar-track"><span class="bar-fill" style="display:block;width:${Math.max(2, (r.implied_value_usd / max) * 100).toFixed(1)}%"></span></span><span class="bar-val">${money(r.implied_value_usd)}</span></div>`
  ).join('');
  $('model-line').textContent = M.description + '.';
  $('model-scores').innerHTML = `<div class="chips">
    <span class="chip win">shipped <b>${f4(M.finalScore.loo)} / ${f4(M.finalScore.wf)}</b></span>
    <span class="chip">size only (radar-3) <b>${f4(M.reference.loo)} / ${f4(M.reference.wf)}</b></span>
    <span class="chip">intercept floor <b>${f4(M.baseline.loo)} / ${f4(M.baseline.wf)}</b></span>
    <span class="chip">peers <b>${M.peers}</b> · trained on <b>${M.trainUsed}</b></span>
    <span class="chip">range coverage <b>${pct(M.range.coverage, 1)}</b> of a 90% claim</span>
    <span class="chip">odds Brier <b>${f4(O.brier)}</b> vs base ${f4(O.baseBrier)}</span>
  </div>`;
  $('ensemble-line').textContent = M.ensemble.adopted
    ? `The shipped predictor is an ensemble of ${M.ensemble.members.length} models (${M.ensemble.scheme} weights) — the only challenger family that cleared the adoption rule this round.`
    : 'Round 6 also scored ensembles of the strongest candidates under the same adoption rule; none cleared it, so the shipped predictor is the single fitted model above. The ensemble rows are in the evidence table.';
  $('catlayer').innerHTML = M.categories.map((c) =>
    `<tr><td>${esc(c.category)}</td><td class="num">${c.peers}</td><td class="num">${c.multiple.toFixed(2)}×</td><td class="num">${signed(c.slope)}</td><td class="num">${f3(c.mae)}</td><td class="num">${signed(c.bias)}</td></tr>`
  ).join('');
}

// ---------------------------------------------------------- evidence view
{
  $('sel-peers').textContent = M.peers;
  $('selection').innerHTML = M.selection.map((s) =>
    `<tr class="${s.verdict.startsWith('kept') ? 'kept' : ''}"><td class="stage">${esc(s.stage)}</td><td class="cand">${esc(s.label)}</td><td class="num">${f4(s.loo)}</td><td class="num">${f4(s.wf)}</td><td>${esc(s.verdict)}</td></tr>`
  ).join('');
  $('coefs').innerHTML = `<div class="chips">${M.coefficients.map((c) =>
    `<span class="chip">${esc(c.name)} <b>${c.value.toFixed(4)}</b></span>`).join('')}</div>`;
  $('model-note').textContent =
    `Fitted on the ${M.trainUsed} peers with a recorded market cap of at least $100k, out of ${M.peers} peers in the snapshot. ` +
    `Predictions are clamped to the peers' observed multiple range, so no board row is priced outside what a live token has actually recorded.`;
  $('ensemble-detail').innerHTML = M.ensemble.adopted
    ? `<h3>The adopted ensemble</h3><table class="mini"><thead><tr><th>Member</th><th class="num">Weight</th></tr></thead><tbody>${
        M.ensemble.members.map((m) => `<tr><td>${esc(m.label)}</td><td class="num">${m.weight == null ? 'median' : pct(m.weight, 1)}</td></tr>`).join('')
      }</tbody></table>`
    : `<p class="small">No ensemble was adopted: the best ensemble row in the table above reaches leave-one-out ${f4(Math.min(...M.selection.filter((s) => s.stage === 'ensemble').map((s) => s.loo)))} against the shipped model's ${f4(M.finalScore.loo)} — a real gain, but short of the adoption rule's 0.004 margin, and its walk-forward score is level rather than better. The rule, not preference, kept the single model.</p>`;
  $('sensitivity').innerHTML = R.sensitivity.map((s) =>
    `<tr><td>${esc(s.name)}</td><td class="num">${s.rank}</td><td class="num">${moneyFull(s.implied_value_usd)}</td><td class="num">${moneyFull(s.down.implied_value_usd)}</td><td class="num">${s.down.rank}</td><td class="num">${moneyFull(s.up.implied_value_usd)}</td><td class="num">${s.up.rank}</td></tr>`
  ).join('');

  // residual diagnostics
  const D = M.diagnostics;
  $('diag-mae').textContent = f4(D.overall.mae);
  $('diag-bias').textContent = signed(D.overall.bias);
  $('diag-size').innerHTML = D.bySize.map((d) =>
    `<tr><td>${esc(d.band)} (≤ ${money(d.maxTvl)})</td><td class="num">${d.peers}</td><td class="num">${f3(d.mae)}</td><td class="num">${signed(d.bias)}</td></tr>`
  ).join('');
  $('diag-deciles').innerHTML = D.deciles.map((d, i) =>
    `<tr><td class="num">${i + 1}</td><td class="num">${f3(d.lo)}</td><td class="num">${f3(d.hi)}</td><td class="num">${signed(d.mean)}</td></tr>`
  ).join('');
  $('diag-worst').innerHTML = [...D.byCategory].sort((a, b) => b.mae - a.mae).slice(0, 8).map((d) =>
    `<tr><td>${esc(d.category)}</td><td class="num">${d.peers}</td><td class="num">${f3(d.mae)}</td><td class="num">${signed(d.bias)}</td></tr>`
  ).join('');

  const rg = M.range;
  $('ranges').innerHTML = `<dl class="kv">
    <dt>Claimed</dt><dd>central 90% interval</dd>
    <dt>Measured coverage</dt><dd>${pct(rg.coverage, 1)} of peers</dd>
    <dt>Small peers</dt><dd>${pct(rg.coverageSmall, 1)}</dd>
    <dt>Large peers</dt><dd>${pct(rg.coverageLarge, 1)}</dd>
    <dt>Conformal interval</dt><dd>${signed(rg.lo)} … ${signed(rg.hi)} log</dd>
    <dt>Plain 5–95 percentiles</dt><dd>${signed(rg.plainLo)} … ${signed(rg.plainHi)} log (${pct(rg.plainCoverage, 1)})</dd>
  </dl>
  <p class="small">The printed range on every board row is the conformal interval: the finite-sample correction widens the raw residual percentiles until the claim and the measurement agree. Both are shown; the wider one is what ships.</p>`;

  $('odds-summary').innerHTML = `<dl class="kv">
    <dt>Method</dt><dd>${esc(O.method)}</dd>
    <dt>Brier (honest)</dt><dd>${f4(O.brier)}</dd>
    <dt>Cell model alone</dt><dd>${f4(O.rawBrier)}</dd>
    <dt>Base rate</dt><dd>${pct(O.baseRate, 1)} (Brier ${f4(O.baseBrier)})</dd>
    <dt>Smoothing / min cell</dt><dd>${O.weight} / ${O.minCell}</dd>
  </dl>
  <p class="small">Odds are the recorded token rate among look-alikes (category × age band × TVL band), recalibrated by a map fitted only on out-of-fold predictions. Recalibration candidates were scored by a second level of leave-one-out, so the map never grades its own homework.</p>`;
  $('odds-candidates').innerHTML = O.candidates.map((c) =>
    `<tr class="${c.adopted ? 'adopted' : ''}"><td>${esc(c.label)}</td><td class="num">${f4(c.brier)}</td><td>${c.adopted ? 'adopted' : ''}</td></tr>`
  ).join('');
  $('iso-blocks').innerHTML = O.isoBlocks.map((b) =>
    `<tr><td class="num">${pct(b.from, 1)}</td><td class="num">${pct(b.to, 1)}</td><td class="num">${pct(b.value, 1)}</td><td class="num">${b.n}</td><td class="num">${pct(b.actual, 1)}</td></tr>`
  ).join('');
  $('calibration').innerHTML = O.calibration.map((c) =>
    `<tr><td class="num">${pct(c.meanPred, 0)}</td><td class="num">${pct(c.actual, 0)}</td><td class="num">${c.n}</td></tr>`
  ).join('');
  $('oddsgrid').innerHTML = O.grid.map((g) =>
    `<tr><td class="num">${g.weight}</td><td class="num">${g.minCell}</td><td class="num">${f4(g.brier)}</td></tr>`
  ).join('');

  const A = R.assumptions;
  $('assumptions').innerHTML = `<dl class="kv">
    <dt>Expected capture share</dt><dd>${pct(A.captureShare, 2)} of the launch value</dd>
    <dt>Transactions per plan</dt><dd>${A.txPerPlan} on the protocol's first chain</dd>
    <dt>Capital carry</dt><dd>${pct(A.capitalRate, 0)} a year over ${A.campaignWeeks} weeks</dd>
    <dt>Work per plan</dt><dd>${A.hours} hours</dd>
    <dt>Capital tiers printed</dt><dd>${A.tiers.map((t) => moneyFull(t)).join(' · ')}</dd>
  </dl>
  <p class="small">Net $/hour on every row is (implied value × capture share × launch odds − gas − capital carry at the plan's minimum capital) ÷ hours. The verdicts follow from it: Farm first ≥ $25/h, Worth farming ≥ $8/h, Marginal ≥ $0/h, otherwise Skip unless early.</p>`;

  const ig = R.integrity;
  $('integrity').innerHTML = `<dl class="kv">
    <dt>Snapshot</dt><dd>${esc(R.as_of)} · floor ${moneyFull(R.floor_usd)}</dd>
    <dt>Protocols</dt><dd>${ig.total}</dd>
    ${ig.lanes.map((l) => `<dt>${esc(l.lane)}</dt><dd>${l.count}</dd>`).join('')}
    ${ig.asideReasons.map((l) => `<dt>set aside — ${esc(l.lane)}</dt><dd>${l.count}</dd>`).join('')}
    <dt>Watchlist covered</dt><dd>${ig.watchlistCovered} of ${ig.watchlist}</dd>
    <dt>Total implied value</dt><dd>${moneyFull(ig.totalImplied)}</dd>
    <dt>Board checksum (sha256)</dt><dd class="slug">${esc(ig.checksum)}</dd>
  </dl>`;
}

// ---------------------------------------------------------- detail dialog
const dialog = $('dialog');
function openDetail(slug) {
  const r = allRows.find((x) => x.slug === slug);
  if (!r) return;
  const b = r.breakdown;
  const rawSum = b.intercept + b.terms.reduce((s, t) => s + t.value, 0) + b.categoryOffset + b.categorySlope;
  const tierRows = r.tiers.map((t) =>
    `<tr><td class="num">${moneyFull(t.capital)}</td><td>${t.executable ? 'executable' : 'below minimum'}</td><td class="num">${moneyFull(t.carryUsd)}</td><td class="num">${t.netPerHour >= 100 ? Math.round(t.netPerHour).toLocaleString('en-US') : t.netPerHour.toFixed(1)}</td></tr>`
  ).join('');
  const catInfo = M.categories.find((c) => c.category === r.category);
  const catRows = allRows.filter((x) => x.category === r.category);
  const neighbours = allRows.filter((x) => Math.abs(x.rank - r.rank) <= 2 && x.slug !== r.slug)
    .sort((a, b) => a.rank - b.rank);
  $('dialog-body').innerHTML = `
    <h2>${esc(r.name)} <span class="slug">${esc(r.slug)}</span>${r.watchlist ? '<span class="watch">watchlist</span>' : ''}</h2>
    <p class="small">Rank ${r.rank} of ${allRows.length} · ${esc(r.category)} · ${esc(r.chains.join(', '))}</p>
    <div class="detail-grid"><div>
    <dl class="kv">
      <dt>Implied launch value</dt><dd><b>${moneyFull(r.implied_value_usd)}</b></dd>
      <dt>TVL</dt><dd>${moneyFull(r.tvl_usd)}</dd>
      <dt>7-day TVL change</dt><dd>${growth(r.change_7d)}</dd>
      <dt>Fitted multiple</dt><dd>${r.multiple.toFixed(3)}× TVL</dd>
      <dt>Range (conformal 90%)</dt><dd>${moneyFull(r.range_low_usd)} – ${moneyFull(r.range_high_usd)}</dd>
      <dt>Launch odds</dt><dd>${pct(r.odds, 1)}</dd>
      <dt>Verdict</dt><dd>${esc(r.verdict)}</dd>
      <dt>Net per hour</dt><dd>$${r.net_per_hour >= 100 ? Math.round(r.net_per_hour).toLocaleString('en-US') : r.net_per_hour.toFixed(2)}</dd>
      <dt>Minimum capital</dt><dd>${moneyFull(r.min_capital)}</dd>
      <dt>Campaign gas</dt><dd>$${r.gas_usd.toFixed(2)}</dd>
    </dl>
    <h3>How the model prices it — the arithmetic adds up</h3>
    <table class="mini"><tbody>
      <tr><td>intercept (log ratio at the median peer TVL)</td><td class="num">${b.intercept.toFixed(4)}</td></tr>
      ${b.terms.map((t) => `<tr><td>${esc(t.label)}</td><td class="num">${signed(t.value)}</td></tr>`).join('')}
      <tr><td>category offset (${esc(r.category)})</td><td class="num">${signed(b.categoryOffset)}</td></tr>
      <tr><td>category slope adjustment</td><td class="num">${signed(b.categorySlope)}</td></tr>
      <tr><td><b>fitted log ratio</b></td><td class="num"><b>${rawSum.toFixed(4)}</b></td></tr>
      <tr><td>clamped to the peers' observed range → used</td><td class="num">${b.predictedLogRatio.toFixed(4)}</td></tr>
    </tbody></table>
    <h3>Its category in the model — ${esc(r.category)}</h3>
    <table class="mini"><tbody>
      <tr><td>live peers carrying the layer</td><td class="num">${catInfo ? catInfo.peers : '—'}</td></tr>
      <tr><td>category offset</td><td class="num">${catInfo ? catInfo.multiple.toFixed(2) + '×' : '—'}</td></tr>
      <tr><td>category slope</td><td class="num">${catInfo ? signed(catInfo.slope) : '—'}</td></tr>
      <tr><td>model error inside the category (MAE / bias)</td><td class="num">${catInfo ? f3(catInfo.mae) + ' / ' + signed(catInfo.bias) : '—'}</td></tr>
      <tr><td>board rows in this category</td><td class="num">${catRows.length} · ${money(catRows.reduce((s, x) => s + x.implied_value_usd, 0))} combined</td></tr>
      <tr><td>this row's share of the board's implied total</td><td class="num">${pct(r.implied_value_usd / R.integrity.totalImplied, 1)}</td></tr>
    </tbody></table>
    <h3>Neighbours on the board</h3>
    <table class="mini"><tbody>
      ${neighbours.map((n) => `<tr><td>${n.rank}. ${esc(n.name)}</td><td class="num">${moneyFull(n.implied_value_usd)}</td></tr>`).join('')}
    </tbody></table>
    </div><div>
    <h3>Priced against — its three nearest live peers</h3>
    <table class="mini"><thead><tr><th>Peer</th><th class="num">TVL</th><th class="num">Market cap</th><th class="num">Recorded multiple</th></tr></thead><tbody>
      ${r.peers.map((c) => `<tr><td>${esc(c.name)} <span class="slug">${esc(c.slug)}</span></td><td class="num">${money(c.tvl_usd)}</td><td class="num">${money(c.mcap_usd)}</td><td class="num">${c.multiple.toFixed(3)}×</td></tr>`).join('')}
    </tbody></table>
    <h3>Capital tiers</h3>
    <table class="mini"><thead><tr><th class="num">Capital</th><th>Status</th><th class="num">Carry cost</th><th class="num">Net $/hour</th></tr></thead><tbody>${tierRows}</tbody></table>
    <h3>The farm plan — ${r.farm_steps.length} steps</h3>
    <ol class="steps">${r.farm_steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>
    </div></div>`;
  dialog.hidden = false;
}
function closeDetail() { dialog.hidden = true; }
$('dialog-close').addEventListener('click', closeDetail);
dialog.addEventListener('click', (e) => { if (e.target === dialog) closeDetail(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeDetail(); });

// ---------------------------------------------------------- tabs and links
function showView(which) {
  const board = which === 'board';
  $('view-board').hidden = !board;
  $('view-evidence').hidden = board;
  $('tab-board').classList.toggle('active', board);
  $('tab-evidence').classList.toggle('active', !board);
}
$('tab-board').addEventListener('click', () => showView('board'));
$('tab-evidence').addEventListener('click', () => showView('evidence'));
{
  const params = new URLSearchParams(location.search);
  if (params.get('view') === 'evidence') showView('evidence');
  const detail = params.get('detail');
  if (detail) openDetail(detail);
}
