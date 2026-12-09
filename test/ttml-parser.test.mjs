import test from "node:test";
import assert from "node:assert/strict";
import { parseTtml, toSeconds } from "../src/online/ttml-parser.js";

test("parses Apple-style TTML into line and word timing", () => {
  const ttml =
    '<tt xmlns="http://www.w3.org/ns/ttml"><body><div>' +
    '<p begin="00:00:12.300" end="00:00:15.800">' +
    '<span begin="00:00:12.300" end="00:00:13.500">First</span> <span begin="00:00:13.500" end="00:00:15.800">line</span>' +
    "</p></div></body></tt>";
  const parsed = parseTtml(ttml);
  assert.equal(parsed.timedLines.length, 1);
  assert.equal(parsed.timedLines[0].text, "First line");
  assert.equal(parsed.timedLines[0].startTime, 12.3);
  assert.equal(parsed.timedLines[0].endTime, 15.8);
  assert.equal(parsed.timedWords.length, 2);
  assert.equal(parsed.timedWords[0].text, "First");
  assert.equal(parsed.timedWords[1].startTime, 13.5);
});

test("accepts the bare decimal seconds that lrc.red publishes", () => {
  const ttml =
    '<tt xmlns="http://www.w3.org/ns/ttml"><body><div><p begin="0.000" end="2.906">' +
    '<span begin="0.000" end="0.458">Is</span> <span begin="0.458" end="0.806">this</span>' +
    "</p></div></body></tt>";
  const parsed = parseTtml(ttml);
  assert.equal(parsed.timedLines[0].startTime, 0);
  assert.equal(parsed.timedLines[0].text, "Is this");
  assert.equal(parsed.timedWords[1].startTime, 0.458);
});

test("splits a paragraph on line breaks and keeps Unicode text intact", () => {
  const ttml =
    '<tt xmlns="http://www.w3.org/ns/ttml"><body><div>' +
    '<p begin="1.0" end="4.0">ఊహలు<br/>పాట</p>' +
    "</div></body></tt>";
  const parsed = parseTtml(ttml);
  assert.equal(parsed.timedLines.length, 2);
  assert.equal(parsed.timedLines[0].text, "ఊహలు");
  assert.equal(parsed.timedLines[1].text, "పాట");
  assert.equal(parsed.timedLines[1].startTime, 1);
});

test("decodes entities and ignores doctype and entity declarations", () => {
  const ttml =
    '<!DOCTYPE tt [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>' +
    '<tt xmlns="http://www.w3.org/ns/ttml"><body><div>' +
    '<p begin="2.0" end="3.0">Tom &amp; Jerry</p>' +
    "</div></body></tt>";
  const parsed = parseTtml(ttml);
  assert.equal(parsed.timedLines[0].text, "Tom & Jerry");
});

test("reads clock, decimal and seconds time formats", () => {
  assert.equal(toSeconds("00:00:12.300"), 12.3);
  assert.equal(toSeconds("01:02.50"), 62.5);
  assert.equal(toSeconds("12.3s"), 12.3);
  assert.equal(toSeconds("0.000"), 0);
  assert.equal(toSeconds("5:54.320"), 354.32);
  assert.equal(toSeconds("not-a-time"), null);
});
