import assert from "node:assert/strict";
import test from "node:test";
import { alignByGapAwareBoundaryDp } from "../src/gap-aware-boundary-dp-aligner.js";
import { synchronize } from "../src/engine.js";

const FRAME_COUNT = 1200;
const DURATION = 60;
const PER_FRAME = DURATION / FRAME_COUNT;

function buildProfile(burstStartFrames, burstLengthFrames = 50, frameCount = FRAME_COUNT) {
  const profile = new Array(frameCount).fill(0.04);
  for (const start of burstStartFrames) {
    for (let offset = 0; offset < burstLengthFrames; offset++) {
      const index = start + offset;
      if (index >= frameCount) break;
      profile[index] = offset === 0 ? 0.85 : offset < 3 ? 0.9 : 0.8 - (offset / burstLengthFrames) * 0.5;
    }
  }
  return profile;
}

function linesOf(count) {
  return Array.from({ length: count }, (_, index) => ({ id: `line-${index}`, originalText: `line ${index + 1}` }));
}

test("gap-aware DP places lines on bursts and reports an intro gap", () => {
  const starts = [160, 240, 320, 620, 700];
  const profile = buildProfile(starts);
  const result = alignByGapAwareBoundaryDp(linesOf(5), profile, DURATION, { refinementPasses: 1 });
  assert.equal(result.method, "gap_aware_boundary_dynamic_programming");
  assert.equal(result.skippedLineCount, 0);
  starts.forEach((frame, index) => {
    const predicted = result.segments[index].startTime;
    assert.ok(
      Math.abs(predicted - frame * PER_FRAME) <= 0.25,
      `line ${index} start ${predicted.toFixed(2)}s should match ${frame * PER_FRAME}s`,
    );
  });
  assert.ok(
    result.gapRegions.some((region) => region.startFrame === 0 && region.endFrame >= 150),
    "intro gap reported",
  );
});

test("gap-aware DP skips an unsung lyric line", () => {
  const starts = [160, 240, 620, 700];
  const profile = buildProfile(starts);
  const result = alignByGapAwareBoundaryDp(linesOf(5), profile, DURATION, { refinementPasses: 1 });
  assert.equal(result.segments.length, 4);
  assert.equal(result.skippedLineCount, 1);
  // Without text evidence any line could be the unsung one; the engine must
  // skip exactly one and align the rest to the four bursts.
  const sung = result.linePlacements.filter((item) => !item.skipped);
  assert.equal(sung.length, 4);
  starts.forEach((frame, index) => {
    assert.ok(Math.abs(sung[index].startTime - frame * PER_FRAME) <= 0.25);
  });
});

test("gap-aware DP matches the ordinary no-gap case within tolerance", () => {
  const starts = [160, 330, 500, 670, 840];
  const profile = buildProfile(starts);
  const result = alignByGapAwareBoundaryDp(linesOf(5), profile, DURATION, { refinementPasses: 1 });
  assert.equal(result.skippedLineCount, 0);
  starts.forEach((frame, index) => {
    assert.ok(Math.abs(result.segments[index].startTime - frame * PER_FRAME) <= 0.3);
  });
});

test("gap-aware DP refuses a flat profile", () => {
  const result = alignByGapAwareBoundaryDp(linesOf(3), new Array(FRAME_COUNT).fill(0.5), DURATION);
  assert.equal(result.refused, true);
  assert.equal(result.skippedLineCount, 3);
});

test("engine route gap-aware-boundary-dp returns aligned and flagged lines", () => {
  const starts = [160, 240, 320, 620, 700];
  const profile = buildProfile(starts);
  const result = synchronize({
    engine: "gap-aware-boundary-dp",
    lyrics: linesOf(5),
    duration: DURATION,
    energyProfile: profile,
    parameters: { profile, refinementPasses: 1 },
  });
  assert.equal(result.engine, "gap-aware-boundary-dp");
  assert.equal(result.lines.length, 5);
  assert.equal(result.alignment.skippedLineCount, 0);
  assert.ok(Number.isFinite(result.lines[0].startTime));
  assert.equal(result.parameters.profile, undefined);
});

test("gap-aware DP is deterministic across repeated runs", () => {
  const starts = [160, 240, 620, 700];
  const profile = buildProfile(starts);
  const first = alignByGapAwareBoundaryDp(linesOf(5), profile, DURATION, { refinementPasses: 2 });
  const second = alignByGapAwareBoundaryDp(linesOf(5), profile, DURATION, { refinementPasses: 2 });
  assert.deepEqual(
    first.linePlacements.map((item) => item.startTime),
    second.linePlacements.map((item) => item.startTime),
  );
});
