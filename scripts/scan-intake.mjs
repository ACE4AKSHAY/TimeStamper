#!/usr/bin/env node
/**
 * Scan the resource intake area and report what is usable, what is missing and
 * what still has to be collected.
 *
 * The intake area is where the owner drops songs, alternate recordings and
 * second-annotator timings. Nothing here is written back into the corpus; this
 * script only reports, so it can be run at any time without risk.
 *
 * Usage:
 *   node scripts/scan-intake.mjs [intakeRoot] [output.json]
 */
import { createHash } from "node:crypto";
import { readFile, readdir, writeFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { parseLyrics } from "../src/lyrics.js";
import { detectScript } from "../src/script-detect.mjs";

const AUDIO_EXTENSIONS = [".mp3", ".m4a", ".wav", ".flac", ".ogg", ".opus", ".aac", ".wma"];
const LYRIC_EXTENSIONS = [".txt", ".lrc", ".md"];
const TIMING_EXTENSIONS = [".lrc", ".csv"];
const TOLERANCE_SECONDS = 0.3;

const DEFAULT_ROOT = "research/intake";
const DEFAULT_OUTPUT = "benchmarks/private/intake-report.json";
const DEFAULT_MANIFEST = "benchmarks/private/verified-corpus-manifest.json";

const BUCKETS = [
  {
    id: "new-songs",
    directory: "01-new-songs",
    title: "New songs",
    purpose: "Songs that are not in the verified corpus yet.",
  },
  {
    id: "alternate-versions",
    directory: "02-alternate-versions",
    title: "Alternate recordings",
    purpose: "Live, remix, slowed, acoustic or studio versions of songs already in the corpus.",
  },
  {
    id: "second-annotator",
    directory: "03-second-annotator",
    title: "Second annotator timings",
    purpose: "Independent line timings for songs already in the corpus, used to measure the human noise floor.",
  },
];

const root = resolve(process.argv[2] || DEFAULT_ROOT);
const outputPath = resolve(process.argv[3] || DEFAULT_OUTPUT);
const manifestPath = resolve(process.env.VERIFIED_MANIFEST || DEFAULT_MANIFEST);

if (!existsSync(root)) {
  console.error(`Intake area not found: ${root}`);
  process.exit(1);
}

const manifest = existsSync(manifestPath) ? JSON.parse(await readFile(manifestPath, "utf8")) : null;
const corpus = buildCorpusIndex(manifest);
const report = {
  schemaVersion: "1.0",
  generatedAt: new Date().toISOString(),
  root,
  buckets: [],
  noiseFloor: null,
  warnings: [],
};

for (const bucket of BUCKETS) {
  const bucketRoot = join(root, bucket.directory);
  const entries = existsSync(bucketRoot) ? await readdir(bucketRoot, { withFileTypes: true }) : [];
  const folders = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  const files = entries.filter((entry) => entry.isFile() && !/^readme/i.test(entry.name)).map((entry) => entry.name);
  const cases = [];
  for (const folder of folders) {
    const caseDir = join(bucketRoot, folder);
    const names = (await readdir(caseDir, { withFileTypes: true }))
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name);
    cases.push(await inspectCase(bucket, folder, caseDir, names));
  }
  report.buckets.push({
    id: bucket.id,
    title: bucket.title,
    purpose: bucket.purpose,
    directory: bucket.directory,
    caseCount: cases.length,
    readyCount: cases.filter((item) => item.status === "ready").length,
    cases,
  });
  if (files.length)
    report.warnings.push(
      `${bucket.directory}: ${files.length} loose file(s) ignored; put each song in its own folder.`,
    );
}

report.noiseFloor = buildNoiseFloor(report);
for (const item of report.buckets[2]?.cases || []) delete item.timings;
report.summary = summarize(report);
report.nextActions = nextActions(report);

await mkdir(dirname(outputPath), { recursive: true });
await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");

printReport(report);
console.log(`\nReport written to ${outputPath}`);

async function inspectCase(bucket, folder, caseDir, names) {
  const audioName = names.find((name) => AUDIO_EXTENSIONS.includes(extname(name).toLowerCase()));
  const lyricName =
    names.find((name) => name.toLowerCase() === "lyrics.lrc") ||
    names.find((name) => name.toLowerCase() === "lyrics.txt") ||
    names.find((name) => LYRIC_EXTENSIONS.includes(extname(name).toLowerCase()) && !/^(readme|notes)/i.test(name));
  const timingName = names.find(
    (name) => TIMING_EXTENSIONS.includes(extname(name).toLowerCase()) && !/^(readme|notes)/i.test(name),
  );

  const base = {
    bucket: bucket.id,
    folder,
    audioFile: audioName || null,
    lyricFile: lyricName || null,
    timingFile: timingName || null,
  };

  if (!audioName && !timingName) {
    return { ...base, status: "incomplete", reason: "no audio file and no timing file found" };
  }

  let audioSha256 = null;
  if (audioName) audioSha256 = sha256Text(await readFile(join(caseDir, audioName)));

  let lineCount = 0;
  let script = "unknown";
  if (lyricName) {
    const parsed = parseLyrics(await readFile(join(caseDir, lyricName), "utf8"), "intake");
    lineCount = parsed.lines.length;
    script = detectScript(parsed.lines.map((line) => line.normalizedText).join(" ")).name;
  }

  const timings = timingName ? await readTimings(join(caseDir, timingName)) : null;
  const corpusMatch = findCorpusMatch({ folder, audioSha256 });
  const status =
    corpusMatch?.kind === "already-verified" ? "duplicate" : audioName && lyricName ? "ready" : "incomplete";

  return {
    ...base,
    status,
    reason: status === "incomplete" ? (audioName ? "no lyric file found" : "no audio file found") : null,
    audioSha256,
    lineCount,
    script,
    corpusMatch: corpusMatch
      ? {
          kind: corpusMatch.kind,
          caseId: corpusMatch.caseId,
          versionLabel: corpusMatch.versionLabel,
          isAlternateRecording: corpusMatch.kind === "alternate-version",
        }
      : null,
    timingCount: timings?.length ?? null,
    timings: timings || undefined,
  };
}

async function readTimings(filePath) {
  const text = await readFile(filePath, "utf8");
  if (extname(filePath).toLowerCase() === ".csv") {
    const values = [];
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line) continue;
      const parts = line.split(/[,;\t]/).map((part) => part.trim());
      const seconds = Number(parts[parts.length - 1]);
      if (Number.isFinite(seconds)) values.push(seconds);
    }
    return values;
  }
  return parseLyrics(text, "intake")
    .lines.map((line) => line.startTime)
    .filter((value) => Number.isFinite(value));
}

function buildCorpusIndex(manifest) {
  const index = {
    byAudioHash: new Map(),
    byTitleKey: new Map(),
    byFolder: new Map(),
    cases: [],
  };
  if (!manifest) return index;
  for (const item of manifest.cases) {
    const entry = {
      caseId: item.caseId,
      versionLabel: item.audio?.versionLabel || item.caseId,
      audioSha256: item.audio?.sha256 || null,
      starts: (item.lyrics?.lines || []).map((line) => line.startMs / 1000),
    };
    index.cases.push(entry);
    if (entry.audioSha256) index.byAudioHash.set(entry.audioSha256, entry);
    index.byTitleKey.set(songKey(entry.versionLabel), entry);
    index.byFolder.set(slugify(entry.versionLabel), entry);
  }
  return index;
}

function findCorpusMatch({ folder, audioSha256 }) {
  if (audioSha256 && corpus.byAudioHash.has(audioSha256)) {
    const entry = corpus.byAudioHash.get(audioSha256);
    return { kind: "already-verified", caseId: entry.caseId, versionLabel: entry.versionLabel };
  }
  const byFolder = corpus.byFolder.get(slugify(folder));
  if (byFolder) return { kind: "already-verified", caseId: byFolder.caseId, versionLabel: byFolder.versionLabel };
  const byTitle = corpus.byTitleKey.get(songKey(folder));
  if (byTitle) {
    return { kind: "alternate-version", caseId: byTitle.caseId, versionLabel: byTitle.versionLabel };
  }
  return null;
}

/**
 * Compare second-annotator timings against the owner's verified timings.
 *
 * The agreement between two humans is the noise floor of the whole evaluation:
 * an engine cannot be expected to land closer to the reference than two
 * annotators land to each other.
 */
function buildNoiseFloor(report) {
  const bucket = report.buckets.find((item) => item.id === "second-annotator");
  if (!bucket) return { measured: false, reason: "no second-annotator bucket" };
  const comparisons = [];
  for (const item of bucket.cases) {
    if (!item.timings?.length || !item.corpusMatch) continue;
    const entry = corpus.cases.find((candidate) => candidate.caseId === item.corpusMatch.caseId);
    if (!entry?.starts.length) continue;
    const count = Math.min(entry.starts.length, item.timings.length);
    const deltas = [];
    for (let index = 0; index < count; index += 1) {
      deltas.push(Math.abs(item.timings[index] - entry.starts[index]));
    }
    if (!deltas.length) continue;
    comparisons.push({
      folder: item.folder,
      caseId: entry.caseId,
      comparedLines: count,
      referenceLines: entry.starts.length,
      annotatorLines: item.timings.length,
      medianDeltaSeconds: median(deltas),
      maxDeltaSeconds: Math.max(...deltas),
      withinTolerance: deltas.filter((value) => value <= TOLERANCE_SECONDS).length / deltas.length,
      deltas,
    });
  }
  if (!comparisons.length) {
    return { measured: false, reason: "no second-annotator timings matched a verified corpus case" };
  }
  const allDeltas = comparisons.flatMap((item) => item.deltas);
  return {
    measured: true,
    toleranceSeconds: TOLERANCE_SECONDS,
    cases: comparisons.map(({ deltas, ...rest }) => rest),
    totalComparedLines: allDeltas.length,
    medianDeltaSeconds: median(allDeltas),
    meanDeltaSeconds: allDeltas.reduce((sum, value) => sum + value, 0) / allDeltas.length,
    withinTolerance: allDeltas.filter((value) => value <= TOLERANCE_SECONDS).length / allDeltas.length,
    maxDeltaSeconds: Math.max(...allDeltas),
  };
}

function summarize(report) {
  const summary = {
    newSongs: 0,
    alternateVersions: 0,
    secondAnnotatorCases: 0,
    duplicates: 0,
    incomplete: 0,
    scripts: {},
  };
  for (const bucket of report.buckets) {
    for (const item of bucket.cases) {
      if (item.status === "duplicate") summary.duplicates += 1;
      else if (item.status === "incomplete") summary.incomplete += 1;
      if (item.script && item.script !== "unknown")
        summary.scripts[item.script] = (summary.scripts[item.script] || 0) + 1;
    }
  }
  summary.newSongs = report.buckets[0].readyCount;
  summary.alternateVersions = report.buckets[1].cases.filter((item) => item.corpusMatch?.isAlternateRecording).length;
  summary.secondAnnotatorCases = report.buckets[2].cases.filter((item) => item.corpusMatch).length;
  return summary;
}

function nextActions(report) {
  const actions = [];
  if (report.summary.newSongs < 20) {
    actions.push(`Add ${20 - report.summary.newSongs} more new song(s) to 01-new-songs (target 20).`);
  }
  if (!report.summary.scripts.Devanagari) {
    actions.push("Add at least 5 songs whose lyrics are written in native Devanagari script to 01-new-songs.");
  }
  if (report.summary.alternateVersions < 10) {
    actions.push(
      `Add ${10 - report.summary.alternateVersions} alternate recording(s) of existing songs to 02-alternate-versions (target 10).`,
    );
  }
  if (report.summary.secondAnnotatorCases < 5) {
    actions.push(
      `Add ${5 - report.summary.secondAnnotatorCases} second-annotator timing set(s) to 03-second-annotator (target 5).`,
    );
  }
  if (!actions.length)
    actions.push("Intake targets are met. Run the manifest build and evaluation to fold the new material in.");
  return actions;
}

function printReport(report) {
  console.log("Resource intake scan");
  console.log("====================");
  for (const bucket of report.buckets) {
    console.log(`\n${bucket.title} (${bucket.directory}) — ${bucket.caseCount} folder(s), ${bucket.readyCount} ready`);
    for (const item of bucket.cases) {
      const note = item.corpusMatch
        ? item.corpusMatch.isAlternateRecording
          ? `alternate recording of ${item.corpusMatch.versionLabel}`
          : `already in corpus as ${item.corpusMatch.caseId}`
        : item.reason || "new material";
      console.log(`  - ${item.folder}: ${item.status}; ${item.lineCount || 0} lines; ${item.script}; ${note}`);
    }
  }
  console.log("\nNext actions");
  console.log("-----------");
  for (const action of report.nextActions) console.log(`  - ${action}`);
  console.log("\nHuman noise floor");
  console.log("-----------------");
  if (report.noiseFloor?.measured) {
    console.log(
      `  Two annotators agree to ${report.noiseFloor.medianDeltaSeconds.toFixed(3)} s (median) and land within ${TOLERANCE_SECONDS.toFixed(2)} s on ${(report.noiseFloor.withinTolerance * 100).toFixed(1)}% of ${report.noiseFloor.totalComparedLines} lines.`,
    );
  } else {
    console.log(`  Not measured yet: ${report.noiseFloor?.reason || "no data"}.`);
  }
  if (report.warnings.length) {
    console.log("\nWarnings");
    console.log("--------");
    for (const warning of report.warnings) console.log(`  - ${warning}`);
  }
}

/** Strip numbering and version markers so one song matches its alternates. */
function songKey(value) {
  return String(value)
    .toLowerCase()
    .replace(/^\s*\d{1,3}\s*[-_.)\]]\s*/, "")
    .replace(/\b(live|remix|slowed|reverb|acoustic|instrumental|karaoke|cover|demo|mix|version|edit)\b/g, "")
    .replace(/[^a-z0-9\u0900-\u0dff\u3040-\u30ff\uac00-\ud7af]+/g, "");
}

function slugify(value) {
  return (
    String(value)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 128) || "case"
  );
}

function median(values) {
  const sorted = [...values].sort((left, right) => left - right);
  if (!sorted.length) return null;
  return sorted.length % 2
    ? sorted[(sorted.length - 1) / 2]
    : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
}

function sha256Text(value) {
  return createHash("sha256").update(value).digest("hex");
}
