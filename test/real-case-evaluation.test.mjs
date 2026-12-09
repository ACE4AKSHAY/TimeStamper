import test from "node:test";
import assert from "node:assert/strict";
import { summarizeEngineResult } from "../scripts/evaluate-real-cases.mjs";

test("a refused line is counted as untimed, not scored as if it sat at zero", () => {
  const result = {
    refused: true,
    lines: [
      { startTime: null, confidence: 0, skipped: true, reviewRequired: true },
      { startTime: 5, confidence: 0.9, skipped: false, reviewRequired: false },
    ],
  };
  const summary = summarizeEngineResult(result, [1, 2]);
  assert.equal(summary.coverage.refused, true);
  assert.equal(summary.coverage.timedLines, 1);
  assert.equal(summary.coverage.untimedLines, 1);
  assert.equal(summary.coverage.skippedLines, 1);
  assert.equal(summary.coverage.reviewRequiredLines, 1);
  assert.equal(summary.metrics.count, 1);
  assert.equal(summary.metrics.errorsSeconds[0], 3);
});

test("coverage counts every timed line when nothing is refused", () => {
  const result = {
    lines: [
      { startTime: 0, confidence: 0.8 },
      { startTime: 2, confidence: 0.4 },
      { startTime: 4, confidence: 0.6 },
    ],
  };
  const summary = summarizeEngineResult(result, [0.1, 2.1, 3.9]);
  assert.equal(summary.coverage.refused, false);
  assert.equal(summary.coverage.timedLines, 3);
  assert.equal(summary.coverage.untimedLines, 0);
  assert.equal(summary.metrics.count, 3);
  assert.equal(summary.metrics.within030, 1);
});

test("calibration is produced only when every line carries a usable confidence", () => {
  const withConfidence = summarizeEngineResult(
    {
      lines: [
        { startTime: 0, confidence: 0.9 },
        { startTime: 2, confidence: 0.2 },
      ],
    },
    [0, 2],
  );
  assert.ok(withConfidence.calibration);
  assert.equal(withConfidence.calibration.buckets.high.count, 1);
  assert.equal(withConfidence.calibration.buckets.low.count, 1);

  const withoutConfidence = summarizeEngineResult(
    {
      lines: [
        { startTime: 0, confidence: null },
        { startTime: 2, confidence: 0.2 },
      ],
    },
    [0, 2],
  );
  assert.equal(withoutConfidence.calibration, null);
});
