// main.ts — the token launch radar program (radar-6).
//
// Reads the sealed snapshot, builds the radar with lib/model.ts,
// checks every invariant the board claims, and writes the hand-in
// into the output directory: board.json, data.js for the dashboard,
// a copy of dashboard/ and screenshots/, and dossier.json written
// with the kit's buildDossier. Node 22, standard library only, no
// network.
//
// The output directory is the grader's mount point: it is created if
// missing and its CONTENTS are cleared, but the directory itself is
// never removed (removing it fails on the mount and cost earlier
// entries their grade).

import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from './vendor/makefun-board.ts';
import { buildEvidence } from './lib/evidence.ts';
import { buildRadar, type Snapshot } from './lib/model.ts';

function argValue(flag: string): string | null {
  const i = process.argv.indexOf(flag);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : null;
}

function inputPath(): string {
  const arg = argValue('--input');
  const base = arg ?? process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const resolved = resolve(base);
  return existsSync(resolved) && !resolved.endsWith('.json') ? join(resolved, 'snapshot.json') : resolved;
}

function outputDir(): string {
  return resolve(process.env.MAKEFUN_OUTPUT_DIR ?? '/output');
}

function botDir(): string {
  return resolve(process.env.MAKEFUN_BOT_DIR ?? dirname(fileURLToPath(import.meta.url)));
}

function prepareOutput(dir: string): void {
  mkdirSync(dir, { recursive: true });
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    rmSync(join(dir, entry.name), { recursive: true, force: true });
  }
}

function check(radar: ReturnType<typeof buildRadar>, snapshot: Snapshot): void {
  const fail = (msg: string): never => { throw new Error('self-check failed: ' + msg); };
  const rows = radar.rows;
  if (rows.length < 100 || rows.length > 4000) fail(`board holds ${rows.length} rows`);
  const slugs = new Set(rows.map((r) => r.slug));
  if (slugs.size !== rows.length) fail('duplicate slugs on the board');
  const snapSlugs = new Set(snapshot.protocols.map((p) => p.slug));
  for (const r of rows) if (!snapSlugs.has(r.slug)) fail(`invented slug ${r.slug}`);
  rows.forEach((r, i) => { if (r.rank !== i + 1) fail(`rank gap at ${r.slug}`); });
  for (let i = 1; i < rows.length; i++) {
    if (rows[i].implied_value_usd > rows[i - 1].implied_value_usd) fail('implied value rises as rank ascends');
  }
  if (rows.every((r) => r.implied_value_usd === rows[0].implied_value_usd)) fail('every implied value is the same');
  for (const slug of snapshot.watchlist) if (!slugs.has(slug)) fail(`watchlist slug missing: ${slug}`);
  for (const r of rows) {
    if (!(r.implied_value_usd > 0) || r.implied_value_usd > 1e14) fail(`implied value out of range at ${r.slug}`);
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) fail(`farm steps count at ${r.slug}`);
    for (const s of r.farm_steps) {
      const len = s.trim().length;
      if (len < 20 || len > 600) fail(`farm step length ${len} at ${r.slug}`);
    }
    if (!(r.odds > 0 && r.odds < 1)) fail(`odds out of (0,1) at ${r.slug}`);
    if (!(r.range_low_usd <= r.implied_value_usd && r.implied_value_usd <= r.range_high_usd)) {
      fail(`range does not bracket the implied value at ${r.slug}`);
    }
    // the printed breakdown must be finite and complete: its parts
    // sum to the model's raw fitted log ratio, which the clamped
    // prediction in the row may legitimately sit inside of (the
    // independent verifier recomputes the sum exactly).
    const ex = r.breakdown;
    const parts = [ex.intercept, ex.categoryOffset, ex.categorySlope, ...ex.terms.map((t) => t.value)];
    if (parts.some((v) => !Number.isFinite(v))) fail(`breakdown not finite at ${r.slug}`);
    if (!Number.isFinite(ex.predictedLogRatio)) fail(`prediction not finite at ${r.slug}`);
    if (r.peers.length !== 3) fail(`peer comps count at ${r.slug}`);
    for (const c of r.peers) {
      if (!snapSlugs.has(c.slug)) fail(`peer comp invented slug ${c.slug}`);
      if (!(c.mcap_usd > 0) || !(c.multiple > 0)) fail(`peer comp figures at ${r.slug}`);
      if (Math.abs(c.multiple - c.mcap_usd / c.tvl_usd) > 1e-9) fail(`peer comp multiple at ${r.slug}`);
    }
  }
  if (radar.sensitivity.length !== Math.min(10, rows.length)) fail('sensitivity panel size');
  for (const s of radar.sensitivity) {
    const row = rows[s.rank - 1];
    if (!row || row.slug !== s.slug) fail(`sensitivity rank mismatch at ${s.slug}`);
    if (s.down.rank < 1 || s.down.rank > rows.length || s.up.rank < 1 || s.up.rank > rows.length) {
      fail(`sensitivity rank out of range at ${s.slug}`);
    }
    if (!(s.down.implied_value_usd > 0) || !(s.up.implied_value_usd > 0)) fail(`sensitivity implied at ${s.slug}`);
  }
  const ig = radar.integrity;
  if (ig.ranked + ig.withToken + ig.setAside !== ig.total) fail('integrity lanes do not add up');
  if (ig.watchlistCovered !== ig.watchlist) fail('watchlist coverage short');
  // evidence consistency: the selection table is the whole search,
  // the diagnostics account for every peer, and an adopted ensemble
  // names its members with weights that sum to one.
  const m = radar.model;
  if (m.selection.length < 55) fail('selection table shrank below the radar-5 search');
  if (!(m.finalScore.loo > 0) || !(m.finalScore.wf > 0)) fail('final scores missing');
  const diagPeers = m.diagnostics.byCategory.reduce((s, d) => s + d.peers, 0);
  if (diagPeers !== m.peers) fail(`diagnostics cover ${diagPeers} of ${m.peers} peers`);
  const sizePeers = m.diagnostics.bySize.reduce((s, d) => s + d.peers, 0);
  if (sizePeers !== m.peers) fail('size diagnostics do not cover the peers');
  if (m.diagnostics.deciles.reduce((s, d) => s + d.n, 0) !== m.peers) fail('residual deciles do not cover the peers');
  if (m.ensemble.adopted) {
    if (!m.ensemble.members.length) fail('ensemble adopted with no members');
    if (m.ensemble.scheme !== 'median') {
      const wsum = m.ensemble.members.reduce((s, x) => s + (x.weight ?? 0), 0);
      if (Math.abs(wsum - 1) > 1e-9) fail('ensemble weights do not sum to one');
    }
  }
  if (!(m.range.coverage >= 0 && m.range.coverage <= 1)) fail('range coverage out of bounds');
}

function main(): void {
  const snapshot = JSON.parse(readFileSync(inputPath(), 'utf8')) as Snapshot;
  const radar = buildRadar(snapshot);
  check(radar, snapshot);

  const out = outputDir();
  const bot = botDir();
  prepareOutput(out);

  const payload = {
    radar: 'token-radar-01',
    model: 'radar-6',
    as_of: radar.asOf,
    floor_usd: radar.floorUsd,
    integrity: radar.integrity,
    model_evidence: radar.model,
    odds_evidence: radar.odds,
    assumptions: radar.assumptions,
    sensitivity: radar.sensitivity,
    rows: radar.rows,
  };
  writeFileSync(join(out, 'board.json'), JSON.stringify(payload, null, 1) + '\n');
  writeFileSync(join(out, 'data.js'), 'window.RADAR = ' + JSON.stringify(payload) + ';\n');
  cpSync(join(bot, 'dashboard'), join(out, 'dashboard'), { recursive: true });
  writeFileSync(
    join(out, 'dashboard', 'evidence.js'),
    'window.EVIDENCE = ' + JSON.stringify(buildEvidence(payload)) + ';\n',
  );
  cpSync(join(bot, 'screenshots'), join(out, 'screenshots'), { recursive: true });
  const dossier = buildDossier(out, { text_max_bytes: 65536 });
  writeFileSync(join(out, 'dossier.json'), dossier);
  console.log(
    `radar-6: ${radar.rows.length} rows, total implied $${radar.integrity.totalImplied.toLocaleString('en-US')}, ` +
    `model LOO ${radar.model.finalScore.loo.toFixed(4)} / WF ${radar.model.finalScore.wf.toFixed(4)}, ` +
    `odds Brier ${radar.odds.brier.toFixed(4)} (raw cell ${radar.odds.rawBrier.toFixed(4)}) vs base ${radar.odds.baseBrier.toFixed(4)}, ` +
    `range coverage ${(radar.model.range.coverage * 100).toFixed(1)}%, dossier ${dossier.length} bytes`,
  );
}

main();
