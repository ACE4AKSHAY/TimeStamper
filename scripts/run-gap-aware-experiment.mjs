import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { synchronize } from "../src/engine.js";
import { scoreTimestamps } from "../src/metrics.js";

const FRAME_COUNT = 1200;
const DURATION = 60;

function buildProfile(starts, frameCount = FRAME_COUNT, burstLength = 50, quiet = 0.04) {
  const profile = new Array(frameCount).fill(quiet);
  for (const start of starts) {
    for (let offset = 0; offset < burstLength; offset++) {
      const index = start + offset;
      if (index >= frameCount) break;
      profile[index] = offset === 0 ? 0.85 : offset < 3 ? 0.9 : 0.8 - (offset / burstLength) * 0.5;
    }
  }
  return profile;
}

const cases = [
  {
    id: "long-intro-and-break",
    description: "8 s intro, 5 sung lines, 15 s instrumental break between lines 3 and 4, long outro.",
    starts: [160, 240, 320, 620, 700],
    lineCount: 5,
    reference: [160, 240, 320, 620, 700].map((frame) => frame * (DURATION / FRAME_COUNT)),
  },
  {
    id: "unsung-line",
    description: "4 sung bursts for 5 lyric lines; one line is not sung.",
    starts: [160, 240, 620, 700],
    lineCount: 5,
    reference: [160, 240, 620, 700].map((frame) => frame * (DURATION / FRAME_COUNT)),
  },
  {
    id: "ordinary-vocals",
    description: "Evenly spaced bursts with short gaps; no long intro or break.",
    starts: [160, 330, 500, 670, 840],
    lineCount: 5,
    reference: [160, 330, 500, 670, 840].map((frame) => frame * (DURATION / FRAME_COUNT)),
  },
];

const methods = { boundaryDp: [], gapAwareBoundaryDp: [] };
const perCase = [];
const comparable = { boundaryDp: [], gapAwareBoundaryDp: [] };
for (const item of cases) {
  const lines = Array.from({ length: item.lineCount }, (_, order) => ({
    id: `${item.id}-${order}`,
    originalText: `line ${order + 1}`,
    order,
  }));
  const profile = buildProfile(item.starts);
  const common = { lyrics: lines, duration: DURATION, parameters: { profile, refinementPasses: 2 } };
  const started = performance.now();
  const baseResult = synchronize({ ...common, engine: "boundary-dp" });
  const baseMs = performance.now() - started;
  const startedGap = performance.now();
  const gapResult = synchronize({ ...common, engine: "gap-aware-boundary-dp" });
  const gapMs = performance.now() - startedGap;
  const casePredictions = {
    boundaryDp: baseResult.lines.map((line) => line.startTime),
    gapAwareBoundaryDp: gapResult.lines.filter((line) => !line.skipped).map((line) => line.startTime),
  };
  // A prediction count that differs from the reference count is itself the
  // failure being measured, so those cases are scored as incomparable.
  for (const name of Object.keys(casePredictions)) {
    if (casePredictions[name].length === item.reference.length) {
      methods[name].push(...casePredictions[name]);
      comparable[name].push(...item.reference);
    }
  }
  perCase.push({
    id: item.id,
    description: item.description,
    reference: item.reference,
    predictions: casePredictions,
    comparable: Object.fromEntries(
      Object.keys(casePredictions).map((name) => [name, casePredictions[name].length === item.reference.length]),
    ),
    gapRegions: gapResult.alignment.gapRegions.map((region) => ({
      startSeconds: Number(((region.startFrame * DURATION) / FRAME_COUNT).toFixed(2)),
      endSeconds: Number(((region.endFrame * DURATION) / FRAME_COUNT).toFixed(2)),
    })),
    skippedLineCount: gapResult.alignment.skippedLineCount,
    runtimeMs: { boundaryDp: Number(baseMs.toFixed(2)), gapAwareBoundaryDp: Number(gapMs.toFixed(2)) },
  });
}

const metrics = Object.fromEntries(
  Object.entries(methods).map(([name, predicted]) => [name, scoreTimestamps(predicted, comparable[name])]),
);

const output = {
  datasetVersion: "gap-aware-synthetic-v1",
  description:
    "E2 comparison: baseline Boundary-DP versus gap-aware Boundary-DP with explicit gap and skip states on deterministic synthetic cases.",
  caseCount: cases.length,
  methods: Object.fromEntries(
    Object.entries(methods).map(([name, predicted]) => [
      name,
      { predictedCount: predicted.length, metrics: metrics[name] },
    ]),
  ),
  cases: perCase,
  generatedAt: new Date().toISOString(),
};

const outputPath = process.argv[2] || "benchmarks/results/gap-aware-study.json";
await mkdir(dirname(resolve(outputPath)), { recursive: true });
await writeFile(resolve(outputPath), JSON.stringify(output, null, 2) + "\n", "utf8");
console.log(
  JSON.stringify(
    { output: outputPath, metrics, cases: perCase.map((c) => ({ id: c.id, skipped: c.skippedLineCount })) },
    null,
    2,
  ),
);
