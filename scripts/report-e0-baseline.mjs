#!/usr/bin/env node
/**
 * Generate the published E0 baseline report from a real-case evaluation run.
 *
 * The report contains aggregate metrics, strata breakdowns and diagnostic
 * aggregates only. Song names, audio and lyric text are never emitted.
 *
 * Usage:
 *   node scripts/report-e0-baseline.mjs [evaluation.json] [manifest.json] [output.md] [--title TEXT] [--corpus-note TEXT] [--intro TEXT] [--reference-note TEXT] [--corpus-limitation TEXT] [--scope-limitation TEXT] [--annotator-limitation TEXT] [--limitations "A | B"]
 */
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";

const DEFAULT_EVALUATION = "benchmarks/private/real-case-evaluation-fresh.json";
const DEFAULT_MANIFEST = "benchmarks/private/verified-corpus-manifest.json";
const DEFAULT_OUTPUT = "docs/e0-baseline.md";
const TOLERANCE_SECONDS = 0.3;

const { positional, flags } = parseArgs(process.argv.slice(2));
const evaluationPath = resolve(positional[0] || DEFAULT_EVALUATION);
const manifestPath = resolve(positional[1] || DEFAULT_MANIFEST);
const outputPath = resolve(positional[2] || DEFAULT_OUTPUT);
const reportTitle = flags.title || "E0 baseline: current engines on the verified corpus";
const corpusNote =
  flags["corpus-note"] ||
  "The corpus has a single annotator, so the human noise floor is unmeasured and every threshold that depends on it is currently unactionable.";
const introNote =
  flags.intro ||
  "This is a real-song measurement of the deterministic engines. It replaces the synthetic fixture rows as the project's headline accuracy evidence.";
const referenceNote =
  flags["reference-note"] ||
  "These are published results on other datasets and are not directly comparable to this corpus, but they bracket the achievable range: the current default is well outside it.";
const corpusLimitation =
  flags["corpus-limitation"] ||
  "Reference timing and lyric text come from the owner's own manual review; no independent annotation exists yet.";
const scopeLimitation =
  flags["scope-limitation"] ||
  "A single corpus of privately reviewed songs cannot establish language or genre generalization.";
const annotatorLimitation = flags["annotator-limitation"] || "One annotator; the human noise floor is unmeasured.";
const extraLimitations = flags.limitations ? flags.limitations.split(" | ") : [];

const evaluation = JSON.parse(await readFile(evaluationPath, "utf8"));
const manifest = JSON.parse(await readFile(manifestPath, "utf8"));

const folderToCaseId = new Map(manifest.sources.map((source) => [source.folder, source.caseId]));
const uniqueCases = evaluation.cases.filter((item) => folderToCaseId.has(item.id));
const duplicateFolders = evaluation.cases.filter((item) => !folderToCaseId.has(item.id));
const strataByCaseId = new Map(manifest.cases.map((item) => [item.caseId, item.strata]));
const scriptByCaseId = new Map(manifest.cases.map((item) => [item.caseId, item.lyrics.script]));
const languageByCaseId = new Map(manifest.cases.map((item) => [item.caseId, item.lyrics.language || "unknown"]));
const referenceStartsByCaseId = new Map(
  manifest.cases.map((item) => [item.caseId, item.lyrics.lines.map((line) => line.startMs / 1000)]),
);

const median = (values) => {
  const sorted = [...values].sort((left, right) => left - right);
  if (!sorted.length) return null;
  return sorted.length % 2
    ? sorted[(sorted.length - 1) / 2]
    : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
};

const engineRows = [];
for (const engine of Object.keys(evaluation.aggregate || {})) {
  const perCase = [];
  const pooled = [];
  let runtimeMs = 0;
  for (const item of uniqueCases) {
    const result = item.engines?.[engine];
    if (!result?.metrics?.errorsSeconds?.length) continue;
    const errors = result.metrics.errorsSeconds;
    const caseId = folderToCaseId.get(item.id);
    perCase.push({
      caseId,
      strata: strataByCaseId.get(caseId) || [],
      script: scriptByCaseId.get(caseId) || "unknown",
      language: languageByCaseId.get(caseId) || "unknown",
      errors,
      medAe: median(errors.map(Math.abs)),
      pco: errors.filter((value) => value <= TOLERANCE_SECONDS).length / errors.length,
      runtimeMs: result.runtimeMs || 0,
    });
    pooled.push(...errors);
    runtimeMs += result.runtimeMs || 0;
  }
  if (!perCase.length) continue;
  engineRows.push({
    engine,
    cases: perCase.length,
    lines: pooled.length,
    macroMedAe: mean(perCase.map((item) => item.medAe)),
    macroPco: mean(perCase.map((item) => item.pco)),
    pooledMedAe: median(pooled.map(Math.abs)),
    pooledPco: pooled.filter((value) => value <= TOLERANCE_SECONDS).length / pooled.length,
    bestCase: Math.min(...perCase.map((item) => item.medAe)),
    worstCase: Math.max(...perCase.map((item) => item.medAe)),
    runtimeMs,
    perCase,
  });
}
engineRows.sort((left, right) => left.macroMedAe - right.macroMedAe);
const best = engineRows[0];
if (!best) throw new Error("No engine produced usable metrics in the evaluation file.");

const predictedByCaseId = new Map(
  uniqueCases
    .filter((item) => item.engines?.[best.engine]?.metrics?.errorsSeconds?.length)
    .map((item) => [folderToCaseId.get(item.id), item.engines?.[best.engine]?.predicted || []]),
);

const coverageRows = engineRows.map((row) => {
  const cases = uniqueCases.map((item) => item.engines?.[row.engine]).filter(Boolean);
  return {
    engine: row.engine,
    cases: cases.length,
    refusedCases: cases.filter((item) => item.coverage?.refused).length,
    skippedLines: cases.reduce((sum, item) => sum + (item.coverage?.skippedLines || 0), 0),
    reviewRequiredLines: cases.reduce((sum, item) => sum + (item.coverage?.reviewRequiredLines || 0), 0),
    timedLines: cases.reduce((sum, item) => sum + (item.coverage?.timedLines || 0), 0),
    untimedLines: cases.reduce((sum, item) => sum + (item.coverage?.untimedLines || 0), 0),
    calibratedCases: cases.filter((item) => item.calibration).length,
  };
});

// Confidence calibration, per engine. Lines are grouped by the confidence the
// engine itself reported, then scored against the reference. This is
// calibration evidence, not a probability estimate.
const calibrationByEngine = new Map();
for (const row of engineRows) {
  const buckets = { high: [], medium: [], low: [] };
  for (const item of uniqueCases) {
    const caseId = folderToCaseId.get(item.id);
    const engineResult = item.engines?.[row.engine];
    const predicted = engineResult?.predicted || [];
    const confidences = engineResult?.confidences || [];
    const starts = referenceStartsByCaseId.get(caseId) || [];
    for (let index = 0; index < predicted.length; index += 1) {
      const confidence = confidences[index];
      if (typeof confidence !== "number" || !Number.isFinite(confidence)) continue;
      if (!Number.isFinite(predicted[index]) || !Number.isFinite(starts[index])) continue;
      const bucket = confidence >= 0.75 ? "high" : confidence >= 0.5 ? "medium" : "low";
      buckets[bucket].push(Math.abs(predicted[index] - starts[index]));
    }
  }
  const rows = ["high", "medium", "low"].map((name) => {
    const errors = buckets[name];
    return {
      name,
      count: errors.length,
      maeSeconds: errors.length ? mean(errors) : null,
      within030: errors.length ? errors.filter((value) => value <= TOLERANCE_SECONDS).length / errors.length : null,
    };
  });
  if (rows.some((entry) => entry.count)) calibrationByEngine.set(row.engine, rows);
}

const strataRows = [];
for (const stratum of new Set(best.perCase.flatMap((item) => item.strata))) {
  const subset = best.perCase.filter((item) => item.strata.includes(stratum));
  strataRows.push({
    stratum,
    cases: subset.length,
    macroMedAe: mean(subset.map((item) => item.medAe)),
    macroPco: mean(subset.map((item) => item.pco)),
  });
}
strataRows.sort((left, right) => left.macroMedAe - right.macroMedAe);

const scriptRows = [];
for (const script of new Set(best.perCase.map((item) => item.script))) {
  const subset = best.perCase.filter((item) => item.script === script);
  scriptRows.push({
    script,
    cases: subset.length,
    macroMedAe: mean(subset.map((item) => item.medAe)),
    macroPco: mean(subset.map((item) => item.pco)),
  });
}
scriptRows.sort((left, right) => right.cases - left.cases);

const languageRows = [];
for (const language of new Set(best.perCase.map((item) => item.language))) {
  const subset = best.perCase.filter((item) => item.language === language);
  languageRows.push({
    language,
    cases: subset.length,
    macroMedAe: mean(subset.map((item) => item.medAe)),
    macroPco: mean(subset.map((item) => item.pco)),
  });
}
languageRows.sort((left, right) => right.cases - left.cases);

const oracle = best.perCase.map((item) => {
  const starts = referenceStartsByCaseId.get(item.caseId) || [];
  const predicted = predictedByCaseId.get(item.caseId) || [];
  const pairs = [];
  for (let index = 0; index < Math.min(starts.length, predicted.length); index += 1) {
    if (!Number.isFinite(predicted[index]) || !Number.isFinite(starts[index])) continue;
    pairs.push({ start: starts[index], predicted: predicted[index] });
  }
  if (!pairs.length) {
    return { shiftResidualMedian: null, shiftPco: null, linearResidualMedian: null, linearPco: null };
  }
  const signed = pairs.map((pair) => pair.predicted - pair.start);
  const shift = median(signed);
  const shiftResidual = signed.map((value) => Math.abs(value - shift));
  const linear = fitLine(
    pairs.map((pair) => pair.start),
    pairs.map((pair) => pair.predicted),
  );
  const linearResidual = pairs.map((pair) => Math.abs(pair.predicted - (linear.offset + linear.slope * pair.start)));
  return {
    shiftResidualMedian: median(shiftResidual),
    shiftPco: shiftResidual.filter((value) => value <= TOLERANCE_SECONDS).length / shiftResidual.length,
    linearResidualMedian: median(linearResidual),
    linearPco: linearResidual.filter((value) => value <= TOLERANCE_SECONDS).length / linearResidual.length,
  };
});

const lines = [];
lines.push(`# ${reportTitle}`);
lines.push("");
lines.push(
  `Generated: ${new Date().toISOString()} by \`scripts/report-e0-baseline.mjs\`.`,
  introNote,
  "",
  "Song names, audio and lyric text are not present in this report. Only aggregate metrics and abstract strata tags are published.",
  "",
);
lines.push("## Corpus");
lines.push("");
lines.push("| Property | Value |");
lines.push("| --- | ---: |");
lines.push(`| Unique verified songs | ${manifest.summary.uniqueSongs} |`);
lines.push(`| Duplicate folders detected | ${manifest.summary.duplicateFolders} |`);
lines.push(`| Verified lyric lines | ${manifest.summary.totalLines} |`);
lines.push(`| Annotators | ${manifest.summary.annotators.length} |`);
lines.push(`| Human noise floor measured | ${manifest.summary.noiseFloorMeasured ? "yes" : "no"} |`);
lines.push("");
lines.push(
  "Script coverage: " +
    Object.entries(manifest.summary.scriptCounts)
      .map(([name, count]) => `${name} ${count}`)
      .join(", ") +
    ".",
);
lines.push("");
if (duplicateFolders.length) {
  lines.push(
    `${duplicateFolders.length} duplicate folders were found during evaluation and are excluded from every number below, so each song is counted once.`,
    "",
  );
}
lines.push(corpusNote, "");

lines.push("## Engine comparison");
lines.push("");
lines.push(
  `Primary tolerance is ${TOLERANCE_SECONDS.toFixed(2)} s, matching the MIREX onset-tolerance convention. MedAE is macro-averaged per song; PCO is macro-averaged per song.`,
  "",
);
lines.push(
  "| Engine | Macro MedAE (s) | Macro PCO@0.30 | Pooled MedAE (s) | Pooled PCO@0.30 | Best song (s) | Worst song (s) | Runtime (ms) |",
);
lines.push("| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
for (const row of engineRows) {
  lines.push(
    `| ${row.engine} | ${row.macroMedAe.toFixed(2)} | ${(row.macroPco * 100).toFixed(2)}% | ${row.pooledMedAe.toFixed(2)} | ${(row.pooledPco * 100).toFixed(2)}% | ${row.bestCase.toFixed(2)} | ${row.worstCase.toFixed(2)} | ${row.runtimeMs.toFixed(0)} |`,
  );
}
lines.push("");

lines.push(`## Strata breakdown (${best.engine})`);
lines.push("");
lines.push("| Stratum | Songs | Macro MedAE (s) | Macro PCO@0.30 |");
lines.push("| --- | ---: | ---: | ---: |");
for (const row of strataRows) {
  lines.push(`| ${row.stratum} | ${row.cases} | ${row.macroMedAe.toFixed(2)} | ${(row.macroPco * 100).toFixed(2)}% |`);
}
lines.push("");

lines.push("## Script breakdown");
lines.push("");
lines.push("| Script | Songs | Macro MedAE (s) | Macro PCO@0.30 |");
lines.push("| --- | ---: | ---: | ---: |");
for (const row of scriptRows) {
  lines.push(`| ${row.script} | ${row.cases} | ${row.macroMedAe.toFixed(2)} | ${(row.macroPco * 100).toFixed(2)}% |`);
}
lines.push("");

if (languageRows.length > 1) {
  lines.push("## Language breakdown");
  lines.push("");
  lines.push("| Language | Songs | Macro MedAE (s) | Macro PCO@0.30 |");
  lines.push("| --- | ---: | ---: | ---: |");
  for (const row of languageRows) {
    lines.push(
      `| ${row.language} | ${row.cases} | ${row.macroMedAe.toFixed(2)} | ${(row.macroPco * 100).toFixed(2)}% |`,
    );
  }
  lines.push("");
}

lines.push("## Coverage and abstention");
lines.push("");
lines.push("How much of the file each engine actually committed to, and how often it declined to answer.", "");
lines.push("| Engine | Songs | Refused | Lines skipped | Lines flagged for review | Lines timed | Lines untimed |");
lines.push("| --- | ---: | ---: | ---: | ---: | ---: | ---: |");
for (const row of coverageRows) {
  lines.push(
    `| ${row.engine} | ${row.cases} | ${row.refusedCases} | ${row.skippedLines} | ${row.reviewRequiredLines} | ${row.timedLines} | ${row.untimedLines} |`,
  );
}
lines.push("");

lines.push("## Confidence calibration");
lines.push("");
if (calibrationByEngine.size) {
  lines.push(
    "Lines are grouped by the confidence the engine itself reported, then scored against the reference. This is calibration evidence, not a probability estimate. Engines that report no per-line confidence cannot be calibrated at all.",
    "",
  );
  lines.push("| Engine | Confidence bucket | Lines | MAE (s) | Within 0.30 s |");
  lines.push("| --- | --- | ---: | ---: | ---: |");
  for (const [engine, rows] of calibrationByEngine) {
    for (const row of rows) {
      if (!row.count) continue;
      lines.push(
        `| ${engine} | ${row.name} | ${row.count} | ${row.maeSeconds.toFixed(2)} | ${(row.within030 * 100).toFixed(1)}% |`,
      );
    }
  }
  lines.push("");
  for (const [engine, rows] of calibrationByEngine) {
    const high = rows.find((row) => row.name === "high");
    const low = rows.find((row) => row.name === "low");
    if (!high?.count || !low?.count) {
      lines.push(`- ${engine}: only one confidence bucket is populated, so the ordering cannot be checked.`);
      continue;
    }
    lines.push(
      high.maeSeconds <= low.maeSeconds
        ? `- ${engine}: high-confidence lines are at least as accurate as low-confidence lines, so the value is usable for triage — a reviewer can work the low bucket first.`
        : `- ${engine}: high-confidence lines are not more accurate than low-confidence lines, so the value cannot currently be used to prioritise review.`,
    );
  }
  lines.push("");
} else {
  lines.push("No engine in this run reported a per-line confidence, so no calibration can be computed.");
  lines.push("");
}

lines.push("## Why the error cannot be tuned away");
lines.push("");
lines.push(
  "Each song was re-scored after an oracle correction: the engine is handed the correct global shift, and separately the correct shift plus tempo scale, then re-measured.",
  "",
);
lines.push("| Oracle correction | Best residual MedAE (s) | Worst residual MedAE (s) | Highest PCO@0.30 reached |");
lines.push("| --- | ---: | ---: | ---: |");
const shiftMedians = oracle.map((item) => item.shiftResidualMedian).filter((value) => value !== null);
const shiftPcos = oracle.map((item) => item.shiftPco).filter((value) => value !== null);
const linearMedians = oracle.map((item) => item.linearResidualMedian).filter((value) => value !== null);
const linearPcos = oracle.map((item) => item.linearPco).filter((value) => value !== null);
lines.push(
  `| Global shift | ${Math.min(...shiftMedians).toFixed(2)} | ${Math.max(...shiftMedians).toFixed(2)} | ${(Math.max(...shiftPcos) * 100).toFixed(1)}% |`,
);
lines.push(
  `| Shift plus tempo scale | ${Math.min(...linearMedians).toFixed(2)} | ${Math.max(...linearMedians).toFixed(2)} | ${(Math.max(...linearPcos) * 100).toFixed(1)}% |`,
);
lines.push("");
lines.push(
  "A correct global offset and a correct tempo do not recover the timestamps, so the residual error is local: the engine attaches each line to the wrong moment. The default engines use line count, text length, energy, onset and voicedness only, and never test whether the sung words match the supplied lyric. No reweighting of those features can supply the missing evidence.",
  "",
);

lines.push("## Published reference points");
lines.push("");
lines.push("| Source | Reported error | Note |");
lines.push("| --- | ---: | --- |");
lines.push(
  "| Mesaros & Virtanen, DAFx 2008 | 1.40 s MAE | Voice separation, singing-adapted speech HMM, phoneme/pause LM, 17 commercial recordings |",
);
lines.push("| Stoller et al., ICASSP 2019 | 0.35 s mean | Wave-U-Net to character probabilities, polyphonic |");
lines.push("| Durand, Stoller & Ewert, ICASSP 2023 | < 0.20 s | Contrastive cross-modal, multilingual, Jamendo |");
lines.push("");
lines.push(referenceNote, "");

lines.push("## Limitations");
lines.push("");
lines.push(
  `- ${annotatorLimitation}`,
  `- ${scopeLimitation}`,
  `- ${corpusLimitation}`,
  "- Coverage and abstention are counted, but the engines do not abstain on a per-line basis, so a low-confidence line is still exported as a timestamp. Whether they could is measured in `benchmarks/ABSTENTION_TRIAGE_EXPERIMENT.md`, and on the current signals the answer is no.",
  "- The 0.30 s tolerance is a community convention, not a psychology-validated constant.",
  ...extraLimitations.map((item) => `- ${item}`),
  "",
);

await mkdir(dirname(outputPath), { recursive: true });
await writeFile(outputPath, `${lines.join("\n")}\n`, "utf8");
console.log(`Wrote ${outputPath}`);
console.log(
  `best engine: ${best.engine} macroMedAe=${best.macroMedAe.toFixed(2)}s macroPCO@0.30=${(best.macroPco * 100).toFixed(2)}%`,
);

function mean(values) {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
}

/** Least-squares fit of predicted = offset + slope * reference. */
function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--title") flags.title = argv[++index];
    else if (argument === "--corpus-note") flags["corpus-note"] = argv[++index];
    else if (argument === "--intro") flags.intro = argv[++index];
    else if (argument === "--reference-note") flags["reference-note"] = argv[++index];
    else if (argument === "--corpus-limitation") flags["corpus-limitation"] = argv[++index];
    else if (argument === "--scope-limitation") flags["scope-limitation"] = argv[++index];
    else if (argument === "--annotator-limitation") flags["annotator-limitation"] = argv[++index];
    else if (argument === "--limitations") flags.limitations = argv[++index];
    else if (argument.startsWith("--")) throw new Error(`Unknown argument: ${argument}`);
    else positional.push(argument);
  }
  return { positional, flags };
}

function fitLine(xs, ys) {
  const n = xs.length;
  if (n < 2) return { slope: 1, offset: n ? ys[0] - xs[0] : 0 };
  const sumX = xs.reduce((sum, value) => sum + value, 0);
  const sumY = ys.reduce((sum, value) => sum + value, 0);
  const sumXY = xs.reduce((sum, value, index) => sum + value * ys[index], 0);
  const sumXX = xs.reduce((sum, value) => sum + value * value, 0);
  const denominator = n * sumXX - sumX * sumX;
  if (!denominator) return { slope: 1, offset: (sumY - sumX) / n };
  const slope = (n * sumXY - sumX * sumY) / denominator;
  return { slope, offset: (sumY - slope * sumX) / n };
}
