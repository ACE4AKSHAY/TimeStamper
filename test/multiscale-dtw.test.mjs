import assert from "node:assert/strict";
import test from "node:test";
import { multiscaleDtw } from "../src/multiscale-dtw.js";
import { constrainedDtw } from "../src/dtw.js";
import { alignMfccSequences } from "../src/mfcc-dtw.js";
import { alignLineTemplates } from "../src/template-aligner.js";

function randomWalkFrames(length, dimensions = 6, seed = 7) {
  const frames = [];
  let state = Array.from({ length: dimensions }, (_, index) => (index + seed) / dimensions);
  for (let index = 0; index < length; index++) {
    state = state.map((value, dimension) => 0.5 + 0.5 * Math.sin(index * 0.05 + dimension + seed));
    frames.push([...state]);
  }
  return frames;
}

function pathColumnsByRow(path) {
  const map = new Map();
  for (const [row, column] of path) {
    if (!map.has(row)) map.set(row, column);
    else map.set(row, Math.min(map.get(row), column));
  }
  return map;
}

test("multiscale DTW recovers the diagonal alignment on identical sequences", () => {
  const frames = randomWalkFrames(240);
  const result = multiscaleDtw(frames, frames, { poolingFactor: 8 });
  assert.equal(result.path.length, 240);
  assert.ok(result.cost < 1e-6);
  for (const [row, column] of result.path) assert.equal(row, column);
});

test("multiscale DTW stays within one pooling window of the exact path", () => {
  const reference = randomWalkFrames(600, 6, 3);
  const target = [];
  for (const frame of reference) {
    target.push(frame, frame);
  }
  const exact = constrainedDtw(reference, target);
  const multiscale = multiscaleDtw(reference, target, { poolingFactor: 8, refineRadius: 8 });
  const exactMap = pathColumnsByRow(exact.path);
  const multiscaleMap = pathColumnsByRow(multiscale.path);
  let maxDeviation = 0;
  for (const [row, column] of exactMap) {
    const candidate = multiscaleMap.get(row);
    if (candidate !== undefined) maxDeviation = Math.max(maxDeviation, Math.abs(candidate - column));
  }
  assert.ok(maxDeviation <= 8, `path deviation ${maxDeviation} exceeds the pooling window`);
  assert.ok(
    multiscale.diagnostics.corridorRatio < 0.2,
    `corridor ratio ${multiscale.diagnostics.corridorRatio.toFixed(3)} too wide`,
  );
});

test("multiscale DTW visits far fewer cells than the full matrix on long sequences", () => {
  const a = randomWalkFrames(2400, 8, 11);
  const b = randomWalkFrames(2600, 8, 5);
  const result = multiscaleDtw(a, b, { poolingFactor: 10, refineRadius: 10 });
  assert.ok(result.diagnostics.visitedCells < result.diagnostics.fullMatrixCells * 0.15);
  assert.equal(result.path[0][0], 0);
  assert.equal(result.path[0][1], 0);
  assert.equal(result.path.at(-1)[0], 2399);
  assert.equal(result.path.at(-1)[1], 2599);
});

test("multiscale DTW is deterministic", () => {
  const a = randomWalkFrames(300, 6, 2);
  const b = randomWalkFrames(320, 6, 9);
  const first = multiscaleDtw(a, b, { poolingFactor: 6 });
  const second = multiscaleDtw(a, b, { poolingFactor: 6 });
  assert.deepEqual(first.path, second.path);
  assert.equal(first.cost, second.cost);
});

test("mfcc-dtw dispatches the multiscale implementation", () => {
  const frames = randomWalkFrames(120);
  const result = alignMfccSequences(
    { frames, frameRate: 100 },
    { frames, frameRate: 100 },
    { implementation: "multiscale" },
  );
  assert.equal(result.implementation, "multiscale");
  assert.equal(result.method, "mfcc_dtw");
  assert.ok(result.diagnostics.poolingFactor > 0);
});

test("template alignment with multiscale matches full-matrix boundaries", () => {
  const frameAt = (index, phase) => [
    Math.sin(index * 0.2 + phase),
    Math.cos(index * 0.2 + phase),
    0.5 * Math.sin(index * 0.05 + phase),
  ];
  const audioFrames = Array.from({ length: 300 }, (_, index) => frameAt(index, Math.floor(index / 100)));
  const templates = [0, 100, 200].map((start) => audioFrames.slice(start, start + 100));
  const runs = ["full-matrix", "multiscale"].map((implementation) =>
    alignLineTemplates(audioFrames, templates, { dtwImplementation: implementation }).segments.map(
      (segment) => segment.startFrame,
    ),
  );
  assert.deepEqual(runs[0], runs[1]);
  assert.deepEqual(runs[0], [0, 100, 200]);
});
