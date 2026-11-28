// main.ts — token launch radar, radar-3.
//
// Reads the sealed snapshot (default /input/snapshot.json; --input <file|dir>
// or $MAKEFUN_INPUT_DIR say otherwise), builds the board with lib/model.ts,
// and writes into the output directory (default /output; --output or
// $MAKEFUN_OUTPUT_DIR say otherwise):
//   board.json    the ranked board plus the evidence the dashboard prints
//   data.js       the same dataset as window.RADAR, read by dashboard/app.js
//   dashboard/    the static page, copied from this repository
//   screenshots/  the three screenshots, copied from this repository
//   dossier.json  buildDossier from vendor/makefun-board.ts, written last
//
// The output directory is the grader's mount point: it is created if absent
// and emptied child by child, never removed itself.

import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from './vendor/makefun-board.ts';
import {
  buildBoard,
  CAPTURE_RATE,
  CAPITAL_APR,
  CAMPAIGN_WEEKS,
  type Snapshot,
} from './lib/model.ts';

function arg(name: string): string | null {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1];
  const eq = process.argv.find((a) => a.startsWith(`--${name}=`));
  return eq ? eq.slice(name.length + 3) : null;
}

function resolveInput(): string {
  const given = arg('input') ?? process.env.MAKEFUN_INPUT_DIR ?? process.env.MAKEFUN_INPUT ?? '/input';
  const file = given.endsWith('.json') ? given : join(given, 'snapshot.json');
  if (existsSync(file)) return file;
  const local = join(dirname(fileURLToPath(import.meta.url)), 'input', 'snapshot.json');
  if (existsSync(local)) return local;
  throw new Error(`token radar: no snapshot at ${file}: pass --input <snapshot.json|directory> or mount the sealed /input`);
}

function resolveOutput(): string {
  return arg('output') ?? process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
}

function prepareOutput(out: string): void {
  mkdirSync(out, { recursive: true });
  for (const entry of readdirSync(out, { withFileTypes: true })) {
    rmSync(join(out, entry.name), { recursive: true, force: true });
  }
}

function round(x: number, places: number): number {
  const f = 10 ** places;
  return Math.round(x * f) / f;
}

function main(): void {
  const inputFile = resolveInput();
  const out = resolveOutput();
  const repoDir = dirname(fileURLToPath(import.meta.url));

  const snapshot = JSON.parse(readFileSync(inputFile, 'utf8')) as Snapshot;
  const { board, model, oddsModel } = buildBoard(snapshot);

  // Self-checks: the gate's shape, verified before anything is written.
  const rows = board.rows;
  const problems: string[] = [];
  if (rows.length < 100 || rows.length > 4000) problems.push(`rows ${rows.length} outside 100..4000`);
  const slugs = new Set(rows.map((r) => r.slug));
  if (slugs.size !== rows.length) problems.push('duplicate slugs on the board');
  const known = new Set(snapshot.protocols.map((p) => p.slug));
  for (const r of rows) if (!known.has(r.slug)) problems.push(`invented slug ${r.slug}`);
  for (const slug of snapshot.watchlist) if (!slugs.has(slug)) problems.push(`watchlist slug missing: ${slug}`);
  rows.forEach((r, i) => {
    if (r.rank !== i + 1) problems.push(`rank sequence broken at row ${i}`);
    if (i > 0 && rows[i - 1].implied_value_usd < r.implied_value_usd) problems.push(`implied value rises at rank ${r.rank}`);
    if (!(r.implied_value_usd > 0)) problems.push(`non-positive implied at rank ${r.rank}`);
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) problems.push(`farm step count at rank ${r.rank}`);
    for (const step of r.farm_steps) {
      const len = step.trim().length;
      if (len < 20 || len > 600) problems.push(`farm step length ${len} at rank ${r.rank}`);
    }
  });
  const laneTotal = board.lanes.reduce((s, l) => s + l.count, 0);
  if (laneTotal !== snapshot.protocols.length) {
    problems.push(`integrity lanes total ${laneTotal}, snapshot holds ${snapshot.protocols.length}`);
  }
  if (problems.length > 0) {
    throw new Error(`token radar: self-check failed: ${problems.slice(0, 5).join('; ')}`);
  }

  const evidence = {
    peers: model.peers,
    terms: model.terms.map((t) => ({
      term: t.term,
      label: t.label,
      kept: t.kept,
      loo_before: round(t.loo_before, 4),
      loo_after: round(t.loo_after, 4),
      wf_before: round(t.wf_before, 4),
      wf_after: round(t.wf_after, 4),
    })),
    baseline_loo: round(model.baselineLoo, 4),
    baseline_wf: round(model.baselineWf, 4),
    final_loo: round(model.finalLoo, 4),
    final_wf: round(model.finalWf, 4),
    coefficients: Object.fromEntries(
      Object.entries(model.coefficients).map(([k, v]) => [k, round(v as number, 4)]),
    ),
    coverage_pct: round(model.coveragePct, 1),
    resid_q05: round(model.residQ.lo, 3),
    resid_q95: round(model.residQ.hi, 3),
    odds: {
      global_rate: round(oddsModel.globalRate, 4),
      model_brier: round(oddsModel.modelBrier, 4),
      base_brier: round(oddsModel.baseBrier, 4),
      cells: oddsModel.cells,
    },
    assumptions: {
      capture_rate: CAPTURE_RATE,
      campaign_weeks: CAMPAIGN_WEEKS,
      capital_apr: CAPITAL_APR,
    },
  };
  const meta = {
    title: 'Token Launch Radar — radar-3 fitted-value board',
    as_of: snapshot.as_of,
    floor_usd: snapshot.floor_usd,
    protocols: snapshot.protocols.length,
    row_count: rows.length,
    total_implied_usd: board.totalImpliedUsd,
    checksum: board.checksum,
    lanes: board.lanes,
    evidence,
  };

  prepareOutput(out);
  writeFileSync(join(out, 'board.json'), JSON.stringify({ ...meta, rows }, null, 2));
  writeFileSync(
    join(out, 'data.js'),
    `window.RADAR = ${JSON.stringify({ ...meta, rows })};\n`,
  );
  cpSync(join(repoDir, 'dashboard'), join(out, 'dashboard'), { recursive: true });
  cpSync(join(repoDir, 'screenshots'), join(out, 'screenshots'), { recursive: true });
  writeFileSync(
    join(out, 'dossier.json'),
    buildDossier(out, {
      text_max_bytes: 65_536,
      screenshots: { max: 4, max_bytes: 524_288 },
      dashboard: { max_files: 400, max_bytes: 4_194_304 },
    }),
  );
  process.stdout.write(
    `token radar: ${rows.length} rows, #1 ${rows[0].name} $${rows[0].implied_value_usd}, ` +
      `total implied $${board.totalImpliedUsd}, checksum ${board.checksum.slice(0, 16)}, ` +
      `coverage ${evidence.coverage_pct}%, odds Brier ${evidence.odds.model_brier} vs base ${evidence.odds.base_brier}\n`,
  );
}

main();
