#!/usr/bin/env node
/**
 * Measure whether any per-line signal can identify the lines that need a human.
 *
 * The evidence gate still lacks per-line abstention: every engine exports a
 * timestamp for every line, so a reviewer cannot be handed only the lines that
 * need attention. Before building that, the question has to be answered with
 * data: given a signal, is the line it selects more likely to be badly placed
 * than the line it keeps?
 *
 * Three signals are measured on the same real-song corpus as the baseline:
 *
 *   confidence          the per-line confidence the engine itself reported
 *   consensusDeviation  how far this engine's answer sits from the answer the
 *                       other engines agree on
 *   residualSpread      how far the engines scatter around that agreement
 *
 * The last two are computed after removing the per-line median, so a shared
 * global offset cancels out. An engine that is wrong together with every
 * other engine is not a disagreement, and a global shift must not be allowed
 * to masquerade as one.
 *
 * A signal is only useful if the lines it selects are worse than the lines it
 * keeps. That ratio is the lift. A lift of 1.0 means the signal carries no
 * information, and abstaining on it would cost review time without saving any.
 *
 * Usage:
 *   node scripts/run-abstention-analysis.mjs [evaluation.json] [manifest.json] [output.json]
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const TOLERANCE_SECONDS = 0.3;
// The error levels a triage signal is scored against. 0.30 s is the MIREX
// onset tolerance; the larger levels matter because almost no line lands
// inside 0.30 s on this corpus, so a signal can only be useful if it separates
// the badly placed lines from the merely imprecise ones.
export const ERROR_LEVELS = [0.3, 1, 2, 5, 10];
// Confidence is bounded to [0, 1]; the spread signals are in seconds.
export const CONFIDENCE_THRESHOLDS = [0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.5, 0.6, 0.7, 0.75, 0.8, 0.9];
export const SPREAD_THRESHOLDS = [0.5, 1, 2, 3, 5, 8, 12, 20, 30, 60];

/**
 * Score one signal by sweeping its threshold. `direction` says which side of
 * the threshold is the suspect set: "below" for confidence, "above" for the
 * spread signals.
 */
export function sweepSignal(records, valueOf, thresholds, direction) {
  const usable = records.filter((record) => Number.isFinite(valueOf(record)));
  if (!usable.length) return null;
  const cuts = [];
  for (const threshold of thresholds) {
    const selected = usable.filter((record) =>
      direction === "below" ? valueOf(record) < threshold : valueOf(record) > threshold,
    );
    const kept = usable.filter((record) =>
      direction === "below" ? valueOf(record) >= threshold : valueOf(record) <= threshold,
    );
    if (!selected.length || !kept.length) continue;
    const cut = {
      threshold,
      direction,
      selected: selected.length,
      kept: kept.length,
      coverage: selected.length / usable.length,
    };
    for (const level of ERROR_LEVELS) {
      const selectedWrong = selected.filter((record) => record.error > level).length;
      const keptWrong = kept.filter((record) => record.error > level).length;
      const totalWrong = selectedWrong + keptWrong;
      const selectedWrongRate = selectedWrong / selected.length;
      const keptWrongRate = keptWrong / kept.length;
      cut[`at${level}`] = {
        selectedWrongRate,
        keptWrongRate,
        // A kept set with no wrong line at all means the signal separated the
        // lines perfectly, which is a stronger result than any finite ratio.
        // It is reported as null and handled by the ranking instead.
        lift: keptWrongRate === 0 ? null : selectedWrongRate / keptWrongRate,
        errorCapture: totalWrong ? selectedWrong / totalWrong : null,
        precision: selectedWrongRate,
      };
    }
    cuts.push(cut);
  }
  return { lines: usable.length, cuts };
}

/**
 * A cut's lift as a number that can be ranked. A perfect separator has no
 * finite lift, so it is given the highest finite score rather than the
 * lowest.
 */
export function liftScore(cut) {
  const level = cut?.at2;
  if (!level) return 0;
  if (level.lift === null) return level.selectedWrongRate > 0 ? Number.MAX_SAFE_INTEGER : 0;
  return level.lift;
}

/**
 * The best cut is the one that selects the most wrong lines per line it
 * selects. Reporting the best cut alone would flatter a signal that only
 * works at an extreme setting, so the widest cut that still holds a real lift
 * is reported next to it.
 */
export function bestCut(sweep) {
  if (!sweep) return null;
  let best = null;
  for (const cut of sweep.cuts) {
    const score = liftScore(cut);
    if (!best || score > best.score) best = { score, cut };
  }
  if (!best) return null;
  const holding = sweep.cuts.filter((cut) => liftScore(cut) > 1.05);
  const widest = holding.length ? holding[holding.length - 1] : null;
  return { ...best.cut, score: best.score, widestHolding: widest };
}

/**
 * Per line, the answer the engines agree on and how far they scatter around
 * it. The median is used rather than the mean so one runaway engine cannot
 * move the agreement.
 */
export function consensusFor(perEnginePredictions) {
  const length = Math.min(...perEnginePredictions.map((values) => values.length));
  const median = [];
  const residualSpread = [];
  for (let index = 0; index < length; index += 1) {
    const values = perEnginePredictions
      .map((predicted) => predicted[index])
      .filter((value) => Number.isFinite(value))
      .sort((left, right) => left - right);
    if (values.length < 2) {
      median.push(null);
      residualSpread.push(null);
      continue;
    }
    const middle = Math.floor(values.length / 2);
    const center = values.length % 2 ? values[middle] : (values[middle - 1] + values[middle]) / 2;
    median.push(center);
    const residuals = values.map((value) => value - center);
    residualSpread.push(Math.max(...residuals) - Math.min(...residuals));
  }
  return { median, residualSpread };
}

async function main() {
  const evaluationPath = resolve(process.argv[2] || "benchmarks/private/jamendolyrics-evaluation.json");
  const manifestPath = resolve(process.argv[3] || "benchmarks/private/jamendolyrics-manifest.json");
  const outputPath = resolve(process.argv[4] || "benchmarks/private/abstention-analysis.json");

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

  const consensusByCase = new Map(
    cases.map((item) => [item.id, consensusFor(engineNames.map((engine) => item.engines[engine]?.predicted || []))]),
  );

  /** Every timed line of one engine, with the error and every candidate signal. */
  const collectRecords = (engine) => {
    const records = [];
    for (const item of cases) {
      const engineResult = item.engines[engine];
      if (!engineResult) continue;
      const predicted = engineResult.predicted || [];
      const confidences = engineResult.confidences || [];
      const consensus = consensusByCase.get(item.id);
      for (let index = 0; index < predicted.length; index += 1) {
        if (!Number.isFinite(predicted[index]) || !Number.isFinite(item.starts[index])) continue;
        const center = consensus.median[index];
        records.push({
          error: Math.abs(predicted[index] - item.starts[index]),
          confidence:
            typeof confidences[index] === "number" && Number.isFinite(confidences[index]) ? confidences[index] : null,
          consensusDeviation: Number.isFinite(center) ? Math.abs(predicted[index] - center) : null,
          residualSpread: consensus.residualSpread[index],
        });
      }
    }
    return records;
  };

  const perEngine = {};
  for (const engine of engineNames) {
    const records = collectRecords(engine);
    const errors = records.map((record) => record.error);
    const signals = {
      confidence: sweepSignal(records, (record) => record.confidence, CONFIDENCE_THRESHOLDS, "below"),
      consensusDeviation: sweepSignal(records, (record) => record.consensusDeviation, SPREAD_THRESHOLDS, "above"),
      residualSpread: sweepSignal(records, (record) => record.residualSpread, SPREAD_THRESHOLDS, "above"),
    };
    if (!Object.values(signals).some(Boolean)) continue;
    perEngine[engine] = {
      timedLines: records.length,
      maeSeconds: mean(errors),
      wrongRate: Object.fromEntries(
        ERROR_LEVELS.map((level) => [level, errors.filter((error) => error > level).length / errors.length]),
      ),
      signals: Object.fromEntries(
        Object.entries(signals).map(([name, sweep]) => [
          name,
          sweep ? { lines: sweep.lines, bestCut: bestCut(sweep), cuts: sweep.cuts } : null,
        ]),
      ),
    };
  }

  const document = {
    schemaVersion: "1.0",
    generatedAt: new Date().toISOString(),
    generator: "scripts/run-abstention-analysis.mjs",
    corpus: {
      evaluation: evaluationPath,
      manifest: manifestPath,
      caseCount: cases.length,
      lineCount: cases.reduce((sum, item) => sum + item.starts.length, 0),
    },
    toleranceSeconds: TOLERANCE_SECONDS,
    errorLevels: ERROR_LEVELS,
    confidenceThresholds: CONFIDENCE_THRESHOLDS,
    spreadThresholds: SPREAD_THRESHOLDS,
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

function formatLift(cut) {
  const lift = cut?.at2?.lift;
  if (lift === null) return "perfect";
  if (!Number.isFinite(lift)) return "none";
  return lift.toFixed(2);
}

function printReport(report, outputPath) {
  console.log("Per-line abstention analysis");
  console.log("==============================");
  console.log(`cases=${report.corpus.caseCount} lines=${report.corpus.lineCount}`);
  console.log("");
  for (const [engine, data] of Object.entries(report.engines)) {
    const wrong = data.wrongRate;
    console.log(
      `${engine}: ${data.timedLines} timed lines, MAE ${data.maeSeconds.toFixed(2)} s, ` +
        `wrong@0.30 ${(wrong[0.3] * 100).toFixed(1)}%, wrong@2s ${(wrong[2] * 100).toFixed(1)}%`,
    );
    for (const [name, signal] of Object.entries(data.signals)) {
      if (!signal) continue;
      const best = signal.bestCut;
      if (!best) continue;
      const wide = best.widestHolding;
      console.log(
        `  ${name}: best cut ${best.direction} ${best.threshold} selects ${best.selected} lines ` +
          `(${(best.coverage * 100).toFixed(1)}% of lines), lift@2s ${formatLift(best)}, ` +
          `error capture ${(best.at2.errorCapture * 100).toFixed(1)}%, precision ${(best.at2.precision * 100).toFixed(1)}%`,
      );
      if (wide && wide.threshold !== best.threshold) {
        console.log(
          `    widest cut holding lift>1.05: ${wide.direction} ${wide.threshold}, ` +
            `selects ${wide.selected} lines (${(wide.coverage * 100).toFixed(1)}%), lift@2s ${formatLift(wide)}`,
        );
      }
    }
  }
  console.log("");
  console.log(`Written to ${outputPath}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
