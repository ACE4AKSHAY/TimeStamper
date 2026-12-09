#!/usr/bin/env node
/**
 * Build a schema-conformant manifest of privately verified alignment cases.
 *
 * Reads a review root where each case folder holds an audio file, an LRC file
 * and a `reference.json` whose `verified` flag is true. Emits case records that
 * satisfy `research/schemas/verified-case.schema.json`, plus corpus-level
 * counts and duplicate detection.
 *
 * Audio and lyric text stay on disk. Only hashes, abstract strata tags,
 * annotator ids and derived metadata are written.
 *
 * Usage:
 *   node scripts/build-verified-manifest.mjs [root] [output] [--annotator ID] [--split NAME]
 */
import { createHash } from "node:crypto";
import { readFile, readdir, writeFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { decodeAudioFile } from "../src/audio-decoder.mjs";
import { parseLyrics } from "../src/lyrics.js";
import { detectScript, SCRIPT_LANGUAGE } from "../src/script-detect.mjs";

const AUDIO_EXTENSIONS = [".mp3", ".m4a", ".wav", ".flac", ".ogg", ".opus", ".aac", ".wma"];
const DEFAULT_ROOT = "benchmarks/private/verified-cases";
const DEFAULT_OUTPUT = "benchmarks/private/verified-corpus-manifest.json";

const { positional, flags } = parseArgs(process.argv.slice(2));
const root = resolve(positional[0] || DEFAULT_ROOT);
const outputPath = resolve(positional[1] || DEFAULT_OUTPUT);
const annotatorId = flags.annotator || "owner-1";
const splitName = flags.split || "private-test";

if (!existsSync(root)) {
  console.error(`Review root not found: ${root}`);
  process.exit(1);
}

const cases = [];
const duplicates = [];
const sources = [];
const warnings = [];
const seenByFingerprint = new Map();

for (const folder of await readdir(root, { withFileTypes: true })) {
  if (!folder.isDirectory()) continue;
  const caseDir = join(root, folder.name);
  const referencePath = join(caseDir, "reference.json");
  if (!existsSync(referencePath)) continue;

  let reference;
  try {
    reference = JSON.parse(await readFile(referencePath, "utf8"));
  } catch (error) {
    warnings.push({ folder: folder.name, reason: `reference.json unreadable: ${error.message}` });
    continue;
  }
  if (reference.verified !== true) {
    warnings.push({ folder: folder.name, reason: "reference.json is not marked verified" });
    continue;
  }

  const files = await readdir(caseDir, { withFileTypes: true });
  const fileNames = files.filter((entry) => entry.isFile()).map((entry) => entry.name);
  const audioName = fileNames.find((name) => AUDIO_EXTENSIONS.includes(extname(name).toLowerCase()));
  const lyricName =
    (reference.sourceFile && fileNames.includes(reference.sourceFile) && reference.sourceFile) ||
    fileNames.find((name) => name.toLowerCase().endsWith(".lrc") && name !== reference.sourceFile) ||
    fileNames.find((name) => name.toLowerCase().endsWith(".lrc"));

  if (!audioName || !lyricName) {
    warnings.push({ folder: folder.name, reason: "missing audio or lyric file" });
    continue;
  }

  const audioPath = join(caseDir, audioName);
  const lyricPath = join(caseDir, lyricName);
  const audioSha256 = await sha256File(audioPath);
  const lyricsSha256 = await sha256File(lyricPath);
  const fingerprint = `${audioSha256}:${lyricsSha256}`;

  if (seenByFingerprint.has(fingerprint)) {
    duplicates.push({
      folder: folder.name,
      duplicateOf: seenByFingerprint.get(fingerprint),
      audioSha256,
      lyricsSha256,
    });
    continue;
  }
  seenByFingerprint.set(fingerprint, folder.name);

  const lyricText = await readFile(lyricPath, "utf8");
  const parsed = parseLyrics(lyricText, "verified_corpus");
  const verifiedStarts = Array.isArray(reference.startTimes) ? reference.startTimes : [];

  if (parsed.lines.length !== verifiedStarts.length) {
    warnings.push({
      folder: folder.name,
      reason: `lyric line count ${parsed.lines.length} does not match verified start count ${verifiedStarts.length}`,
    });
  }

  const script = detectScript(parsed.lines.map((line) => line.normalizedText).join(" "));
  const lines = buildLines(parsed.lines, verifiedStarts);
  const strata = detectStrata(lines, script);
  const caseId = slugify(folder.name);

  let durationMs = 0;
  let sampleRate = null;
  let channels = null;
  try {
    const decoded = await decodeAudioFile(audioPath);
    durationMs = Math.max(1, Math.round(decoded.duration * 1000));
    sampleRate = decoded.sampleRate;
    channels = decoded.channels;
  } catch (error) {
    warnings.push({ folder: folder.name, reason: `audio decode failed: ${error.message}` });
    durationMs = 1;
  }

  const groupKey = sha256Text(normalizeTitle(folder.name)).slice(0, 16);

  cases.push({
    schemaVersion: "1.0",
    caseId,
    audio: {
      sha256: audioSha256,
      durationMs,
      sampleRate,
      channels,
      versionLabel: folder.name,
    },
    lyrics: {
      sha256: lyricsSha256,
      language: reference.language || SCRIPT_LANGUAGE[script.name] || "und",
      script: script.name,
      lines,
    },
    annotatorId,
    strata,
    split: { name: splitName, groupKey },
    notes: [
      `Reference source: ${reference.source || "unknown"}.`,
      reference.note ||
        "Single annotator: the human noise floor is not yet measured, so line confidence is capped at medium.",
      script.name === "Latin"
        ? "Latin script text may be romanized; the spoken language is not established by this manifest."
        : `Script detected as ${script.name}.`,
    ].join(" "),
  });

  sources.push({ caseId, folder: folder.name, audioFile: audioName, lyricFile: lyricName });
}

const manifest = {
  schemaVersion: "1.0",
  generatedAt: new Date().toISOString(),
  generator: "scripts/build-verified-manifest.mjs",
  root,
  privacy:
    "Audio and lyric text stay outside this manifest. Only hashes, abstract strata tags, annotator ids and derived metadata are recorded.",
  summary: summarize(cases, duplicates),
  duplicates,
  warnings,
  sources,
  cases,
};

await mkdir(dirname(outputPath), { recursive: true });
await writeFile(outputPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

console.log(`Wrote ${outputPath}`);
console.log(`cases=${cases.length} duplicates=${duplicates.length} warnings=${warnings.length}`);
for (const [name, count] of Object.entries(manifest.summary.scriptCounts)) {
  console.log(`  script ${name}: ${count}`);
}
for (const [name, count] of Object.entries(manifest.summary.strataCounts)) {
  console.log(`  stratum ${name}: ${count}`);
}
if (warnings.length) {
  console.log("warnings:");
  for (const warning of warnings) console.log(`  ${warning.folder}: ${warning.reason}`);
}

function summarize(caseList, duplicateList) {
  const scriptCounts = {};
  const strataCounts = {};
  let totalLines = 0;
  for (const item of caseList) {
    const script = item.lyrics.script || "unknown";
    scriptCounts[script] = (scriptCounts[script] || 0) + 1;
    for (const stratum of item.strata) strataCounts[stratum] = (strataCounts[stratum] || 0) + 1;
    totalLines += item.lyrics.lines.length;
  }
  return {
    verifiedCases: caseList.length,
    uniqueSongs: new Set(caseList.map((item) => item.split.groupKey)).size,
    duplicateFolders: duplicateList.length,
    totalLines,
    scriptCounts,
    strataCounts,
    annotators: [...new Set(caseList.map((item) => item.annotatorId))],
    noiseFloorMeasured: false,
  };
}

function buildLines(parsedLines, verifiedStarts) {
  const occurrence = new Map();
  return parsedLines.map((line, index) => {
    const text = line.normalizedText.trim();
    const seen = occurrence.get(text) || 0;
    occurrence.set(text, seen + 1);
    const id =
      seen > 0
        ? `line-${String(index + 1).padStart(6, "0")}-occ-${String(seen + 1).padStart(4, "0")}`
        : `line-${String(index + 1).padStart(6, "0")}`;
    const start = verifiedStarts[index];
    return {
      id,
      text: text || `line-${index + 1}`,
      startMs: Number.isFinite(start) ? Math.round(start * 1000) : null,
      status: "sung",
      confidence: "medium",
    };
  });
}

function detectStrata(lines, script) {
  const strata = new Set();
  if (script.name !== "Latin" && script.name !== "unknown") strata.add("language-script");
  const texts = lines.map((line) => line.text);
  if (new Set(texts).size < texts.length) strata.add("repeated-chorus");
  const firstStart = lines.find((line) => Number.isFinite(line.startMs));
  if (firstStart && firstStart.startMs > 30000) strata.add("long-intro");
  if (!strata.size) strata.add("ordinary-vocal");
  return [...strata];
}

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--annotator") flags.annotator = argv[++index];
    else if (argument === "--split") flags.split = argv[++index];
    else if (argument.startsWith("--")) throw new Error(`Unknown argument: ${argument}`);
    else positional.push(argument);
  }
  return { positional, flags };
}

function slugify(value) {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 128) || "case"
  );
}

function normalizeTitle(value) {
  return value
    .replace(/\s*-\s*copy\s*$/i, "")
    .replace(/\s*copy\s*$/i, "")
    .trim()
    .toLowerCase();
}

async function sha256File(filePath) {
  return sha256Text(await readFile(filePath));
}

function sha256Text(value) {
  return createHash("sha256").update(value).digest("hex");
}
