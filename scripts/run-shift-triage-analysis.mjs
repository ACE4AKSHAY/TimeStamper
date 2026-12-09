#!/usr/bin/env node
/**
 * Measure how much of the remaining error a single global offset would fix.
 *
 * The per-line abstention analysis found that no per-line signal separates the
 * badly placed lines from the merely imprecise ones: the engines agree with
 * each other and agree on the wrong answer. But that is a statement about
 * per-line triage. A reviewer works on a song at a time, and the cheapest
 * possible edit to a song is one offset applied to every line.
 *
 * So the question here is per song: if the reviewer nudges the whole song
 * once, how much of the error goes away?
 *
 * The offset is chosen with an oracle (the median error), because the point
 * is to measure how much is recoverable, not to build an offset estimator. A
 * reviewer finds the offset by ear in a second; the engine cannot, which is
 * exactly why this is an upper bound on what a one-edit fix can achieve.
 *
 * Usage:
 *   node scripts/run-shift-triage-analysis.mjs [evaluation.json] [manifest.json] [output.json]
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const TOLERANCE_SECONDS = 0.3;

/**
 * The error of one engine on one song, before and after the best single
 * offset. The offset is the median error, which is the offset that minimises
 * the median absolute residual.
 */
export function analyseErrors(errors) {
  const usable = errors.filter((value) => Number.isFinite(value));
  if (!usable.length) return null;
  const offset = median(usable);
  const residual = usable.map((error) => Math.abs(error - offset));
  const before = usable.map((error) => Math.abs(error));
  return {
    lines: usable.length,
    offsetSeconds: offset,
    spreadSeconds: interquartileRange(usable),
    before: {
      medAe: median(before),
      mae: mean(before),
      within030: before.filter((value) => value <= TOLERANCE_SECONDS).length / before.length,
      within200: before.filter((value) => value <= 2).length / before.length,
    },
    after: {
      medAe: median(residual),
      mae: mean(residual),
      within030: residual.filter((value) => value <= TOLERANCE_SECONDS).length / residual.length,
      within200: residual.filter((value) => value <= 2).length / residual.length,
    },
  };
}

/** How tightly the errors cluster. A tight cluster is one offset away from fixed. */
export function interquartileRange(values) {
  const sorted = [...values].sort((left, right) => left - right);
  const quartile = (fraction) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))];
  return quartile(0.75) - quartile(0.25);
}

async function main() {
  const evaluationPath = resolve(process.argv[2] || "benchmarks/private/jamendolyrics-evaluation.json");
  const manifestPath = resolve(process.argv[3] || "benchmarks/private/jamendolyrics-manifest.json");
  const outputPath = resolve(process.argv[4] || "benchmarks/private/shift-triage-analysis.json");

  const evaluation = JSON.parse(await readFile(evaluationPath, "utf8"));
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));

  const folderToCaseId = new Map(manifest.sources.map((source) => [source.folder, source.caseId]));
  const referenceStartsByCaseId = new Map(
    manifest.cases.map((item) => [item.caseId, item.lyrics.lines.map((line) => line.startMs / 1000)]),
  );

  const cases = evaluation.cases
    .filter((item) => folderToCaseId.has(item.id))
    .map((item) => {
      const caseId = folderToCaseId.get(item.id);
      return { id: item.id, caseId, starts: referenceStartsByCaseId.get(caseId) || [], engines: item.engines || {} };
    })
    .filter((item) => item.starts.length);

  const engineNames = Object.keys(evaluation.aggregate || {}).filter((engine) =>
    cases.some((item) => item.engines[engine]?.predicted?.length),
  );

  const perEngine = {};
  for (const engine of engineNames) {
    const songs = [];
    for (const item of cases) {
      const predicted = item.engines[engine]?.predicted || [];
      const errors = [];
      for (let index = 0; index < predicted.length; index += 1) {
        if (!Number.isFinite(predicted[index]) || !Number.isFinite(item.starts[index])) continue;
        errors.push(predicted[index] - item.starts[index]);
      }
      const analysis = analyseErrors(errors);
      if (!analysis) continue;
      songs.push({ id: item.id, ...analysis });
    }
    if (!songs.length) continue;

    // A song is "one offset away from fixed" when that offset leaves almost every
    // line inside the tolerance. The stricter the residual tolerance, the more
    // of the song a reviewer would still have to touch by hand.
    const residualClean = (level) => songs.filter((song) => song.after.within030 >= level).length;
    const beforeClean = (level) => songs.filter((song) => song.before.within030 >= level).length;

    perEngine[engine] = {
      songCount: songs.length,
      macroMedAeBefore: mean(songs.map((song) => song.before.medAe)),
      macroMedAeAfter: mean(songs.map((song) => song.after.medAe)),
      macroPcoBefore: mean(songs.map((song) => song.before.within030)),
      macroPcoAfter: mean(songs.map((song) => song.after.within030)),
      songsFullyRecovered: residualClean(0.99),
      songsHalfRecovered: residualClean(0.5),
      songsBeforeHalf: beforeClean(0.5),
      songs: songs.map((song) => ({
        id: song.id,
        lines: song.lines,
        offsetSeconds: song.offsetSeconds,
        spreadSeconds: song.spreadSeconds,
        beforeMedAe: song.before.medAe,
        afterMedAe: song.after.medAe,
        beforeWithin030: song.before.within030,
        afterWithin030: song.after.within030,
        beforeWithin200: song.before.within200,
        afterWithin200: song.after.within200,
      })),
    };
  }

  const document = {
    schemaVersion: "1.0",
    generatedAt: new Date().toISOString(),
    generator: "scripts/run-shift-triage-analysis.mjs",
    corpus: {
      evaluation: evaluationPath,
      manifest: manifestPath,
      caseCount: cases.length,
      lineCount: cases.reduce((sum, item) => sum + item.starts.length, 0),
    },
    toleranceSeconds: TOLERANCE_SECONDS,
    engines: perEngine,
  };

  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, `${JSON.stringify(document, null, 2)}\n`, "utf8");
  printReport(document, outputPath);
}

function mean(values) {
  const usable = values.filter((value) => Number.isFinite(value));
  return usable.length ? usable.reduce((sum, value) => sum + value, 0) / usable.length : 0;
}

function median(values) {
  const sorted = values.filter((value) => Number.isFinite(value)).sort((left, right) => left - right);
  if (!sorted.length) return null;
  return sorted.length % 2
    ? sorted[(sorted.length - 1) / 2]
    : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
}

function printReport(report, outputPath) {
  console.log("One-offset triage analysis");
  console.log("===========================");
  console.log(`cases=${report.corpus.caseCount} lines=${report.corpus.lineCount}`);
  console.log("");
  for (const [engine, data] of Object.entries(report.engines)) {
    console.log(`${engine}: ${data.songCount} songs`);
    console.log(
      `  macro MedAE ${data.macroMedAeBefore.toFixed(2)} s -> ${data.macroMedAeAfter.toFixed(2)} s after one offset`,
    );
    console.log(
      `  macro PCO@0.30 ${(data.macroPcoBefore * 100).toFixed(1)}% -> ${(data.macroPcoAfter * 100).toFixed(1)}%`,
    );
    console.log(
      `  songs fully recovered by one offset: ${data.songsFullyRecovered}/${data.songCount}; ` +
        `at least half the lines recovered: ${data.songsHalfRecovered}/${data.songCount} ` +
        `(before the offset: ${data.songsBeforeHalf}/${data.songCount})`,
    );
  }
  console.log("");
  console.log(`Written to ${outputPath}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
