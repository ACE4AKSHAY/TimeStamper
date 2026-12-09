import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { constrainedDtw } from "../src/dtw.js";
import { constrainedDtwBanded } from "../src/dtw-banded.js";
import { multiscaleDtw } from "../src/multiscale-dtw.js";

function smoothFrames(length, dimensions = 12, seed = 5) {
  const frames = new Array(length);
  for (let index = 0; index < length; index++) {
    const frame = new Array(dimensions);
    for (let dimension = 0; dimension < dimensions; dimension++) {
      frame[dimension] =
        0.5 +
        0.4 * Math.sin((index / length) * Math.PI * (1 + dimension * 0.35) + seed * 0.7 * dimension) +
        0.1 * Math.sin(index * 0.013 * (dimension + 1) + seed);
    }
    frames[index] = frame;
  }
  return frames;
}

function warpIndices(length) {
  // Piecewise tempo warp: first half plays 1.4x faster, second half 0.75x.
  // The cumulative drift (~430 frames) exceeds a 300-frame diagonal band,
  // unlike a gentle sinusoidal warp.
  const map = new Array(length);
  let cursor = 0;
  for (let index = 0; index < length; index++) {
    map[index] = Math.min(length - 1, Math.round(cursor));
    cursor += index < length / 2 ? 1 / 1.4 : 1 / 0.75;
  }
  return map;
}

const REFERENCE_LENGTH = Number(process.env.MULTISCALE_EXPERIMENT_LENGTH || 3000);
const reference = smoothFrames(REFERENCE_LENGTH);
const warpMap = warpIndices(REFERENCE_LENGTH);
const target = warpMap.map((index) => reference[index]);

const variants = {
  exactFullMatrix: () => constrainedDtw(reference, target),
  bandedWindow300: () => constrainedDtwBanded(reference, target, { window: 300 }),
  bandedWindow800: () => constrainedDtwBanded(reference, target, { window: 800 }),
  multiscaleDefault: () => multiscaleDtw(reference, target, { poolingFactor: 10, refineRadius: 10 }),
  multiscaleWide: () => multiscaleDtw(reference, target, { poolingFactor: 6, refineRadius: 24 }),
};

const results = {};
const exactPath = [];
for (const [name, run] of Object.entries(variants)) {
  const started = performance.now();
  let result;
  let failure = null;
  try {
    result = run();
  } catch (error) {
    failure = error.message;
  }
  const runtimeMs = performance.now() - started;
  results[name] = { runtimeMs: Number(runtimeMs.toFixed(1)), failure };
  if (!failure) {
    results[name].pathLength = result.path.length;
    results[name].normalizedCost = Number(result.normalizedCost.toFixed(6));
    if (result.diagnostics) {
      results[name].diagnostics = {
        poolingFactor: result.diagnostics.poolingFactor,
        refineRadius: result.diagnostics.refineRadius,
        corridorRatio: Number(result.diagnostics.corridorRatio.toFixed(4)),
        visitedCells: result.diagnostics.visitedCells,
        fullMatrixCells: result.diagnostics.fullMatrixCells,
      };
    }
    if (name === "exactFullMatrix") exactPath.push(...result.path);
  }
}

function columnByRow(path) {
  const map = new Map();
  for (const [row, column] of path) {
    const existing = map.get(row);
    if (existing === undefined || column < existing) map.set(row, column);
  }
  return map;
}

if (exactPath.length) {
  const exactMap = columnByRow(exactPath);
  for (const name of ["bandedWindow300", "bandedWindow800", "multiscaleDefault", "multiscaleWide"]) {
    if (results[name].failure) continue;
    const candidate = variants[name]();
    const candidateMap = columnByRow(candidate.path);
    let maxDeviation = 0;
    let deviationSum = 0;
    let compared = 0;
    for (const [row, column] of exactMap) {
      const mapped = candidateMap.get(row);
      if (mapped === undefined) continue;
      const deviation = Math.abs(mapped - column);
      maxDeviation = Math.max(maxDeviation, deviation);
      deviationSum += deviation;
      compared++;
    }
    results[name].pathDeviation = {
      comparedRows: compared,
      maxFrames: maxDeviation,
      meanFrames: Number((deviationSum / Math.max(1, compared)).toFixed(3)),
    };
  }
}

const output = {
  datasetVersion: "multiscale-dtw-synthetic-v1",
  description:
    "E4 comparison of full-matrix, Sakoe-Chiba banded, and multiscale coarse-to-fine DTW on a nonlinear tempo-warped synthetic MFCC-like sequence.",
  referenceLength: REFERENCE_LENGTH,
  targetLength: target.length,
  warp: {
    description:
      "piecewise tempo warp: first half at 1.4x, second half at 0.75x; cumulative drift exceeds a 300-frame diagonal band",
  },
  variants: results,
  generatedAt: new Date().toISOString(),
};

const outputPath = process.argv[2] || "benchmarks/results/multiscale-dtw-study.json";
await mkdir(dirname(resolve(outputPath)), { recursive: true });
await writeFile(resolve(outputPath), JSON.stringify(output, null, 2) + "\n", "utf8");
console.log(JSON.stringify(output, null, 2));
