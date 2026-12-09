import test from "node:test";
import assert from "node:assert/strict";
import { parseTimedLyrics, timedLinesToEnhancedLrc, timingLevel } from "../src/online/lyric-normalizer.js";

test("parses multiple line timestamps in chronological order", () => {
  const result = parseTimedLyrics("[00:03.00]later\n[00:01.25]first");
  assert.deepEqual(
    result.timedLines.map((line) => line.text),
    ["first", "later"],
  );
  assert.deepEqual(
    result.timedLines.map((line) => line.startTime),
    [1.25, 3],
  );
  assert.deepEqual(
    result.timedLines.map((line) => line.endTime),
    [3, null],
  );
  assert.equal(result.timedWords.length, 0);
});

test("parses enhanced LRC words and keeps native text unchanged", () => {
  const result = parseTimedLyrics("[00:01.00]<00:01.00>ప్రే<00:01.50>మ");
  assert.equal(timingLevel(result), "word");
  assert.deepEqual(result.timedLines[0].words, [
    { text: "ప్రే", startTime: 1, endTime: 1.5 },
    { text: "మ", startTime: 1.5, endTime: null },
  ]);
  assert.deepEqual(result.timedWords, result.timedLines[0].words);
});

test("converts provider word timing to enhanced LRC without changing multilingual line text", () => {
  const text = timedLinesToEnhancedLrc([
    {
      text: "నమస్కారం दुनिया",
      startTime: 1.2,
      words: [
        { text: "నమస్కారం", startTime: 1.2 },
        { text: "दुनिया", startTime: 2.1 },
      ],
    },
  ]);
  assert.equal(text, "[00:01.200]<00:01.200>నమస్కారం <00:02.100>दुनिया");
  const parsed = parseTimedLyrics(text);
  assert.equal(parsed.timedLines[0].text, "నమస్కారం दुनिया");
  assert.deepEqual(
    parsed.timedLines[0].words.map((word) => word.startTime),
    [1.2, 2.1],
  );
});

test("falls back to line timing if provider word text does not match the displayed lyric", () => {
  assert.equal(
    timedLinesToEnhancedLrc([
      { text: "displayed lyric", startTime: 1, words: [{ text: "different lyric", startTime: 1 }] },
    ]),
    "[00:01.000]displayed lyric",
  );
});

test("returns an empty normalized result for plain or empty text", () => {
  assert.deepEqual(parseTimedLyrics("plain lyrics"), { timedLines: [], timedWords: [] });
  assert.equal(timingLevel({ plainLyrics: "plain" }), "plain");
  assert.equal(timingLevel({}), "unknown");
});
