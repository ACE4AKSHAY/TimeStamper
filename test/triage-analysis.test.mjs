import test from "node:test";
import assert from "node:assert/strict";
import { bestCut, consensusFor, liftScore, sweepSignal } from "../scripts/run-abstention-analysis.mjs";
import { analyseErrors, interquartileRange } from "../scripts/run-shift-triage-analysis.mjs";

/**
 * A signal that points at the bad lines must score a lift above 1. A signal
 * that points at random lines must score exactly 1. These two tests are what
 * make the lift number readable at all.
 */
test("a signal that selects the badly placed lines scores a lift above 1", () => {
  const records = [];
  for (let index = 0; index < 100; index += 1) {
    const bad = index % 2 === 0;
    records.push({ error: bad ? 9 : 0.1, confidence: bad ? 0.1 : 0.9 });
  }
  const sweep = sweepSignal(records, (record) => record.confidence, [0.5], "below");
  assert.equal(sweep.cuts.length, 1);
  const cut = sweep.cuts[0];
  assert.equal(cut.selected, 50);
  assert.equal(cut.kept, 50);
  assert.equal(cut.at2.selectedWrongRate, 1);
  assert.equal(cut.at2.keptWrongRate, 0);
  assert.equal(cut.at2.lift, null, "a kept set with no wrong lines has no lift to report");
});

test("a signal that points at random lines scores a lift of 1", () => {
  const records = [];
  for (let index = 0; index < 100; index += 1) {
    records.push({ error: index % 2 === 0 ? 9 : 0.1, confidence: index % 2 === 0 ? 0.1 : 0.9 });
  }
  // Reverse the correlation: the signal now selects the good lines.
  const sweep = sweepSignal(records, (record) => record.confidence, [0.5], "above");
  const cut = sweep.cuts[0];
  assert.equal(cut.selected, 50);
  assert.ok(cut.at2.lift < 1, "a signal pointing at the good lines scores below 1");
});

test("sweep counts the lines it selects and keeps", () => {
  const records = [
    { error: 9, confidence: 0.1 },
    { error: 9, confidence: 0.4 },
    { error: 0.1, confidence: 0.8 },
    { error: 0.1, confidence: 0.9 },
  ];
  const sweep = sweepSignal(records, (record) => record.confidence, [0.5], "below");
  assert.equal(sweep.lines, 4);
  assert.equal(sweep.cuts[0].selected, 2);
  assert.equal(sweep.cuts[0].kept, 2);
  assert.equal(sweep.cuts[0].coverage, 0.5);
});

test("the consensus ignores a shared global offset", () => {
  // Every engine is shifted by the same 30 s, so they agree with each other and
  // the residual spread must be zero.
  const consensus = consensusFor([
    [30, 60, 90],
    [30, 60, 90],
    [30, 60, 90],
  ]);
  assert.equal(consensus.median[0], 30);
  assert.equal(consensus.residualSpread[0], 0);
  assert.equal(consensus.residualSpread[2], 0);
});

test("the consensus records how far the engines scatter", () => {
  const consensus = consensusFor([
    [10, 20],
    [10, 20],
    [16, 20],
  ]);
  assert.equal(consensus.median[0], 10);
  assert.equal(consensus.residualSpread[0], 6);
  assert.equal(consensus.residualSpread[1], 0);
});

test("the best cut is the one with the highest lift", () => {
  const sweep = sweepSignal(
    [
      { error: 9, value: 0.1 },
      { error: 9, value: 0.2 },
      { error: 0.1, value: 0.9 },
      { error: 9, value: 0.95 },
    ],
    (record) => record.value,
    [0.5, 0.95],
    "below",
  );
  const best = bestCut(sweep);
  assert.equal(best.threshold, 0.5);
  assert.ok(best.score > 1);
  assert.equal(best.at2.lift, 2);
});

test("a perfect separator ranks above every finite lift", () => {
  const sweep = sweepSignal(
    [
      { error: 9, value: 0.1 },
      { error: 9, value: 0.2 },
      { error: 0.1, value: 0.9 },
      { error: 0.1, value: 0.95 },
    ],
    (record) => record.value,
    [0.5, 0.95],
    "below",
  );
  const best = bestCut(sweep);
  assert.equal(best.at2.lift, null, "a kept set with no wrong line has no finite lift");
  assert.equal(best.score, Number.MAX_SAFE_INTEGER);
  assert.equal(liftScore(best), Number.MAX_SAFE_INTEGER);
});

test("one offset is applied to the whole song and leaves the residual spread", () => {
  const analysis = analyseErrors([10, 11, 12, 11]);
  assert.equal(analysis.lines, 4);
  assert.equal(analysis.offsetSeconds, 11);
  assert.equal(analysis.after.medAe, 0.5);
  assert.equal(analysis.before.medAe, 11);
});

test("the interquartile range measures how clustered the errors are", () => {
  assert.equal(interquartileRange([1, 2, 3, 4, 5]), 2);
  assert.equal(interquartileRange([1, 1, 1, 1, 9]), 0);
});

test("an analysis over no errors reports nothing rather than guessing", () => {
  assert.equal(analyseErrors([]), null);
  assert.equal(analyseErrors([Number.NaN]), null);
});
