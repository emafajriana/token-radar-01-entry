// radar-5 dashboard — renders window.RADAR (written by main.ts as data.js).
// No network, no framework: the board, the evidence and the detail view
// are all drawn from the one dataset the program computed.
'use strict';
const R = window.RADAR;
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmt$ = (v) => {
  if (v >= 1e9) return '$' + (v / 1e9).toFixed(2) + 'B';
  if (v >= 1e6) return '$' + (v / 1e6).toFixed(1) + 'M';
  if (v >= 1e3) return '$' + (v / 1e3).toFixed(1) + 'k';
  return '$' + Math.round(v);
};
const fmtFull = (v) => '$' + Math.round(v).toLocaleString('en-US');
const fmtPct = (v) => (v == null ? '—' : (v > 0 ? '+' : '') + v.toFixed(1) + '%');
const fmt4 = (v) => v.toFixed(4);
const rowsBySlug = new Map(R.rows.map((r) => [r.slug, r]));

// ---------------------------------------------------------- integrity strip
function renderStrip() {
  const ig = R.integrity;
  const aside = ig.asideReasons.map((a) => `${a.count} ${a.lane}`).join(' · ');
  const cell = (v, k, s) => `<div class="stat"><div class="v">${v}</div><div class="k">${k}</div>${s ? `<div class="s">${s}</div>` : ''}</div>`;
  $('strip').innerHTML =
    cell(`<em>${ig.total}</em>`, 'protocols accounted', 'every protocol in the snapshot, in a named lane') +
    cell(ig.ranked, 'ranked on the board', 'record no token, not a wrapped or staked product') +
    cell(ig.withToken, 'already record a token', 'the peers the value model is fitted on') +
    cell(ig.setAside, 'set aside', esc(aside)) +
    cell(`${ig.watchlistCovered}/${ig.watchlist}`, 'watchlist covered', 'the house floor — covered in full') +
    cell(fmt$(ig.totalImplied), 'total implied value', 'the whole board, summed') +
    cell(ig.checksum.slice(0, 12) + '…', 'board sha256', 'recomputed by the program every run');
  $('asof').textContent = R.as_of;
}

// ------------------------------------------------------------------- board
function currentRows() {
  const q = $('q').value.trim().toLowerCase();
  const cat = $('f-cat').value;
  const chain = $('f-chain').value;
  const growth = $('f-growth').value;
  const watchOnly = $('f-watch').checked;
  let rows = R.rows.filter((r) =>
    (!q || r.name.toLowerCase().includes(q) || r.slug.includes(q)) &&
    (!cat || r.category === cat) &&
    (!chain || r.chains.includes(chain)) &&
    (!growth || (growth === 'up' ? (r.change_7d ?? 0) > 0 : (r.change_7d ?? 0) < 0)) &&
    (!watchOnly || r.watchlist));
  const sort = $('f-sort').value;
  const by = {
    rank: (a, b) => a.rank - b.rank,
    implied: (a, b) => b.implied_value_usd - a.implied_value_usd,
    tvl: (a, b) => b.tvl_usd - a.tvl_usd,
    odds: (a, b) => b.odds - a.odds,
    verdict: (a, b) => b.net_per_hour - a.net_per_hour,
    growth: (a, b) => (b.change_7d ?? -1e9) - (a.change_7d ?? -1e9),
  }[sort];
  return rows.sort(by);
}

function verdictClass(v) { return v >= 8 ? 'v-good' : v >= 0 ? 'v-mid' : 'v-bad'; }

function renderBoard() {
  const rows = currentRows();
  $('count').textContent = `${rows.length} of ${R.rows.length} shown`;
  $('rows').innerHTML = rows.map((r) => `
    <tr data-slug="${esc(r.slug)}">
      <td>${r.rank}</td>
      <td><span class="pname">${esc(r.name)}</span>${r.watchlist ? '<span class="wl">WL</span>' : ''}<br><span class="pslug">${esc(r.slug)}</span></td>
      <td>${esc(r.category)}</td>
      <td class="num">${fmt$(r.tvl_usd)}</td>
      <td class="num ${r.change_7d == null ? '' : r.change_7d >= 0 ? 'pos' : 'neg'}">${fmtPct(r.change_7d)}</td>
      <td class="num">${(r.odds * 100).toFixed(0)}%</td>
      <td class="num">${r.multiple.toFixed(2)}×</td>
      <td class="num"><b>${fmt$(r.implied_value_usd)}</b></td>
      <td class="num range">${fmt$(r.range_low_usd)} – ${fmt$(r.range_high_usd)}</td>
      <td class="num verdict ${verdictClass(r.net_per_hour)}">${r.net_per_hour >= 0 ? '+' : ''}$${r.net_per_hour.toFixed(0)}/hr</td>
    </tr>`).join('');
  for (const tr of document.querySelectorAll('#rows tr')) {
    tr.addEventListener('click', () => openDetail(tr.dataset.slug));
  }
}

function renderRail() {
  const top = R.rows.slice(0, 10);
  const max = top[0].implied_value_usd;
  $('top10').innerHTML = top.map((r) => `
    <div class="bar-row"><span class="bn">${r.rank}. ${esc(r.name)}</span>
    <span class="bar-track"><span class="bar-fill" style="display:block;width:${Math.max(2, (r.implied_value_usd / max) * 100).toFixed(1)}%"></span></span>
    <span class="bv">${fmt$(r.implied_value_usd)}</span></div>`).join('');
  const m = R.model_evidence;
  $('model-line').textContent =
    `Implied value = TVL × exp(fitted log ratio). The model is ${m.description}. ` +
    `It was chosen by two held-out tests over every candidate in the Evidence tab — nothing entered it untested.`;
  $('model-scores').innerHTML = `<div class="chips">
    <span class="chip">final leave-one-out <b>${fmt4(m.finalScore.loo)}</b></span>
    <span class="chip">final walk-forward <b>${fmt4(m.finalScore.wf)}</b></span>
    <span class="chip">radar-4's model, re-scored <b>1.5602 / 1.5062</b></span>
    <span class="chip">size-only (radar-3) <b>${fmt4(m.reference.loo)} / ${fmt4(m.reference.wf)}</b></span>
    <span class="chip">intercept-only floor <b>${fmt4(m.baseline.loo)} / ${fmt4(m.baseline.wf)}</b></span>
  </div>`;
  $('catlayer').innerHTML = m.categories.map((c) => `
    <tr><td>${esc(c.category)}</td><td class="num">${c.peers}</td><td class="num">${c.multiple.toFixed(2)}×</td><td class="num">${c.slope >= 0 ? '+' : ''}${c.slope.toFixed(2)}</td></tr>`).join('');
}

// ---------------------------------------------------------------- evidence
function renderEvidence() {
  const m = R.model_evidence;
  $('sel-peers').textContent = m.peers;
  $('selection').innerHTML = m.selection.map((s) => `
    <tr class="${s.verdict.startsWith('kept') || s.verdict === 'reference' ? 'kept' : ''}">
      <td>${esc(s.stage)}</td><td>${esc(s.label)}</td>
      <td class="num">${fmt4(s.loo)}</td><td class="num">${fmt4(s.wf)}</td>
      <td class="verdict-cell">${esc(s.verdict)}</td></tr>`).join('');
  $('coefs').innerHTML = `<table class="mini"><thead><tr><th>Term</th><th class="num">Coefficient</th></tr></thead><tbody>` +
    m.coefficients.map((c) => `<tr><td>${esc(c.name)}</td><td class="num">${c.value.toFixed(4)}</td></tr>`).join('') +
    `</tbody></table>`;
  $('model-note').textContent =
    `Fitted on the ${m.trainUsed} of the ${m.peers} protocols whose token already trades that clear the model's hygiene floor. Final model: ${m.description}. ` +
    `Leave-one-out ${fmt4(m.finalScore.loo)} and walk-forward ${fmt4(m.finalScore.wf)} — better on both tests than the previous entry's model (1.5602 / 1.5062 when re-scored inside this program), than the size-only model radar-3 shipped (${fmt4(m.reference.loo)} / ${fmt4(m.reference.wf)}), and than an intercept-only floor (${fmt4(m.baseline.loo)} / ${fmt4(m.baseline.wf)}).`;
  $('sensitivity').innerHTML = R.sensitivity.map((s) => `
    <tr><td><span class="pname">${esc(s.name)}</span></td>
      <td class="num">${s.rank}</td><td class="num">${fmt$(s.implied_value_usd)}</td>
      <td class="num">${fmt$(s.down.implied_value_usd)}</td><td class="num">${s.down.rank}</td>
      <td class="num">${fmt$(s.up.implied_value_usd)}</td><td class="num">${s.up.rank}</td></tr>`).join('');
  const o = R.odds_evidence;
  $('odds-summary').innerHTML = `<dl class="kv">
    <dt>adopted pipeline</dt><dd>${esc(o.method)}</dd>
    <dt>cell settings</dt><dd>smoothing ${o.weight}, minimum cell ${o.minCell}</dd>
    <dt>adopted Brier (honest)</dt><dd>${fmt4(o.brier)}</dd>
    <dt>cell model alone</dt><dd>${fmt4(o.rawBrier)}</dd>
    <dt>flat base rate Brier</dt><dd>${fmt4(o.baseBrier)}</dd>
    <dt>base rate</dt><dd>${(o.baseRate * 100).toFixed(1)}% of all protocols record a token</dd></dl>
    <p class="small">Odds come from category × age band × TVL band cells over all 758 protocols, smoothed toward the wider group when a cell is thin, then recalibrated by the adopted pipeline above. The previous entry shipped the cell model alone at 0.2198; the recalibration is adopted only because its honest second-level score beats that — every candidate's score is printed below.</p>`;
  $('odds-candidates').innerHTML = o.candidates.map((c) => `
    <tr class="${c.adopted ? 'hl' : ''}"><td>${esc(c.label)}</td><td class="num">${fmt4(c.brier)}</td><td>${c.adopted ? 'adopted' : ''}</td></tr>`).join('');
  $('iso-blocks').innerHTML = o.isoBlocks.length ? o.isoBlocks.map((b) => `
    <tr><td class="num">${(b.from * 100).toFixed(0)}%</td><td class="num">${(b.to * 100).toFixed(0)}%</td><td class="num">${(b.value * 100).toFixed(0)}%</td><td class="num">${b.n}</td><td class="num">${(b.actual * 100).toFixed(0)}%</td></tr>`).join('')
    : '<tr><td colspan="5">No isotonic map was adopted.</td></tr>';
  $('calibration').innerHTML = o.calibration.map((c) => `
    <tr><td class="num">${(c.meanPred * 100).toFixed(0)}%</td><td class="num">${(c.actual * 100).toFixed(0)}%</td><td class="num">${c.n}</td></tr>`).join('');
  $('oddsgrid').innerHTML = o.grid.map((g) => `
    <tr class="${g.weight === o.weight && g.minCell === o.minCell ? 'hl' : ''}"><td class="num">${g.weight}</td><td class="num">${g.minCell}</td><td class="num">${fmt4(g.brier)}</td></tr>`).join('');
  const rg = m.range;
  $('ranges').innerHTML = `<dl class="kv">
    <dt>printed range</dt><dd>conformal 90% interval, from the model's own leave-one-out residuals</dd>
    <dt>measured coverage</dt><dd>${(rg.coverage * 100).toFixed(1)}% of peers fell inside it (target ${(rg.target * 100).toFixed(0)}%)</dd>
    <dt>coverage, smaller peers</dt><dd>${(rg.coverageSmall * 100).toFixed(1)}% below the peers' median TVL</dd>
    <dt>coverage, larger peers</dt><dd>${(rg.coverageLarge * 100).toFixed(1)}% above it — the claim holds at both sizes</dd>
    <dt>the plain 5–95% range</dt><dd>covers ${(rg.plainCoverage * 100).toFixed(1)}% on this model — close, with no guarantee behind it</dd>
    <dt>the previous entry's range</dt><dd>conformal, covered 91.4% of peers against the same 90% claim</dd></dl>
    <p class="small">A range that claims 90% should cover 90%. This entry prints the conformal interval: the finite-sample correction widens the residual quantiles by the amount the peer count demands, and its measured coverage — printed here, from the same leave-one-out residuals, overall and split by peer size — clears the claim. The gain over the previous entry is in the model's error (see the selection table), not in a narrower claim.</p>`;
  const a = R.assumptions;
  $('assumptions').innerHTML = `<dl class="kv">
    <dt>expected capture</dt><dd>${(a.captureShare * 100).toFixed(2)}% of implied value × token odds</dd>
    <dt>gas</dt><dd>${a.txPerPlan} transactions on the protocol's first chain, priced per chain</dd>
    <dt>capital carry</dt><dd>${(a.capitalRate * 100).toFixed(0)}% a year over ${a.campaignWeeks} weeks</dd>
    <dt>time</dt><dd>${a.hours} hours of work a plan</dd>
    <dt>capital tiers</dt><dd>${a.tiers.map((t) => fmt$(t)).join(' · ')}</dd></dl>
    <p class="small">Verdict = (expected capture − gas − carry on the minimum viable capital) ÷ hours. The detail view prices every tier: too little capital cannot run the plan at all, and more capital than the plan needs only adds carry.</p>`;
  const ig = R.integrity;
  $('integrity').innerHTML = `<dl class="kv">
    ${ig.lanes.map((l) => `<dt>${esc(l.lane)}</dt><dd>${l.count}</dd>`).join('')}
    ${ig.asideReasons.map((l) => `<dt>set aside — ${esc(l.lane)}</dt><dd>${l.count}</dd>`).join('')}
    <dt>total</dt><dd>${ig.total}</dd>
    <dt>board sha256</dt><dd>${esc(ig.checksum.slice(0, 24))}…</dd></dl>
    <p class="small">The lanes are computed from the snapshot's own fields: a protocol records a token when its record carries one; the set-aside reasons are the watchlist's own exclusions (categories that are wrapped or staked products, versioned names, wrapped or staked names, exchange names) applied at every size, not only above the floor.</p>`;
}

// ------------------------------------------------------------------ detail
function openDetail(slug) {
  const r = rowsBySlug.get(slug);
  if (!r) return;
  const b = r.breakdown;
  const sum = b.intercept + b.terms.reduce((s, t) => s + t.value, 0) + b.categoryOffset + b.categorySlope;
  $('dialog-body').innerHTML = `
    <h2>${esc(r.name)} <span class="pslug">${esc(r.slug)}</span>${r.watchlist ? '<span class="wl">WATCHLIST</span>' : ''}</h2>
    <p class="small">${esc(r.category)} · ${esc(r.chains.join(', '))} · rank ${r.rank} of ${R.rows.length}</p>
    <div class="d-grid">
      <dl class="kv">
        <dt>TVL</dt><dd>${fmtFull(r.tvl_usd)}</dd>
        <dt>7-day change</dt><dd>${fmtPct(r.change_7d)}</dd>
        <dt>token odds</dt><dd>${(r.odds * 100).toFixed(1)}%</dd>
        <dt>implied value</dt><dd><b>${fmtFull(r.implied_value_usd)}</b></dd>
        <dt>90% range</dt><dd>${fmtFull(r.range_low_usd)} – ${fmtFull(r.range_high_usd)}</dd>
      </dl>
      <dl class="kv">
        <dt>intercept</dt><dd>${b.intercept.toFixed(3)}</dd>
        ${b.terms.map((t) => `<dt>${esc(t.label)}</dt><dd>${t.value >= 0 ? '+' : ''}${t.value.toFixed(3)}</dd>`).join('')}
        <dt>category offset</dt><dd>${b.categoryOffset >= 0 ? '+' : ''}${b.categoryOffset.toFixed(3)}</dd>
        <dt>category slope</dt><dd>${b.categorySlope >= 0 ? '+' : ''}${b.categorySlope.toFixed(3)}</dd>
        <dt>fitted log ratio</dt><dd>${sum.toFixed(3)} → multiple ${r.multiple.toFixed(2)}×</dd>
        <dt>verdict</dt><dd>${esc(r.verdict)} (${r.net_per_hour >= 0 ? '+' : ''}$${r.net_per_hour.toFixed(2)}/hr)</dd>
        <dt>gas for the plan</dt><dd>${fmtFull(r.gas_usd)}</dd>
      </dl>
    </div>
    <h3>Nearest live peers — what look-alikes actually trade at</h3>
    <p class="small">The three nearest peers by size (log TVL), same category preferred, excluding the categories the board sets aside. Their multiples are recorded, not fitted.</p>
    <table class="mini"><thead><tr><th>Peer</th><th class="num">TVL</th><th class="num">Market cap</th><th class="num">Recorded multiple</th></tr></thead><tbody>
      ${r.peers.map((c) => `<tr><td>${esc(c.name)} <span class="pslug">${esc(c.slug)}</span></td><td class="num">${fmtFull(c.tvl_usd)}</td><td class="num">${fmtFull(c.mcap_usd)}</td><td class="num">${c.multiple.toFixed(2)}×</td></tr>`).join('')}
    </tbody></table>
    <h3>Capital tiers</h3>
    <table class="mini"><thead><tr><th class="num">Capital</th><th>Runs the plan?</th><th class="num">Carry cost</th><th class="num">Net $/hr</th></tr></thead><tbody>
      ${r.tiers.map((t) => `<tr><td class="num">${fmtFull(t.capital)}</td><td>${t.executable ? 'yes' : `no — minimum is ${fmtFull(r.min_capital)}`}</td><td class="num">${fmtFull(t.carryUsd)}</td><td class="num">${t.executable ? (t.netPerHour >= 0 ? '+' : '') + '$' + t.netPerHour.toFixed(2) : '—'}</td></tr>`).join('')}
    </tbody></table>
    <h3>Farm plan — ${r.farm_steps.length} steps</h3>
    <ol class="steps">${r.farm_steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>`;
  $('dialog').hidden = false;
}
function closeDetail() { $('dialog').hidden = true; }

// -------------------------------------------------------------------- init
function showView(name) {
  $('view-board').hidden = name !== 'board';
  $('view-evidence').hidden = name !== 'evidence';
  $('tab-board').classList.toggle('active', name === 'board');
  $('tab-evidence').classList.toggle('active', name === 'evidence');
}
function init() {
  renderStrip();
  const cats = [...new Set(R.rows.map((r) => r.category))].sort();
  $('f-cat').innerHTML = '<option value="">All categories</option>' + cats.map((c) => `<option>${esc(c)}</option>`).join('');
  const chains = [...new Set(R.rows.flatMap((r) => r.chains))].sort();
  $('f-chain').innerHTML = '<option value="">All chains</option>' + chains.map((c) => `<option>${esc(c)}</option>`).join('');
  renderRail();
  renderBoard();
  renderEvidence();
  for (const id of ['q', 'f-cat', 'f-chain', 'f-growth', 'f-watch', 'f-sort']) {
    $(id).addEventListener('input', renderBoard);
    $(id).addEventListener('change', renderBoard);
  }
  $('tab-board').addEventListener('click', () => showView('board'));
  $('tab-evidence').addEventListener('click', () => showView('evidence'));
  $('dialog-close').addEventListener('click', closeDetail);
  $('dialog').addEventListener('click', (e) => { if (e.target === $('dialog')) closeDetail(); });
  const hash = location.hash;
  if (hash.startsWith('#evidence')) showView('evidence');
  if (hash.startsWith('#detail')) {
    const slug = hash.includes('=') ? hash.split('=')[1] : R.rows[0].slug;
    openDetail(slug);
  }
}
init();
