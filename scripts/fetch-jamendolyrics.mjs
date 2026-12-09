#!/usr/bin/env node
/**
 * Fetch the JamendoLyrics MultiLang corpus into a local research folder.
 *
 * The dataset (Durand, Stoller & Ewert, ICASSP 2023) ships Creative Commons
 * licensed audio together with manual word-level annotations and line-level
 * annotations derived from them. Every song carries its own CC licence in the
 * dataset metadata, so the licence and the Jamendo attribution are recorded
 * per song and written into an attribution file.
 *
 * The audio and the lyric text stay on disk and out of Git. Only provenance
 * metadata is written to the tracked part of the folder.
 *
 * Usage:
 *   node scripts/fetch-jamendolyrics.mjs [--out DIR] [--languages en,de] [--limit N] [--force]
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseLyrics } from "../src/lyrics.js";

const DATASET = "jamendolyrics/jamendolyrics";
const DATASET_URL = `https://huggingface.co/datasets/${DATASET}`;
const GITHUB_FALLBACK = "https://raw.githubusercontent.com/f90/jamendolyrics/master";
const CONCURRENCY = 6;
const ATTEMPTS = 3;

const options = parseArgs(process.argv.slice(2));
const outputRoot = resolve(options.out || "research/corpora/jamendolyrics");

const revision = await fetchRevision();
const metadata = await fetchMetadata();
const selected = metadata
  .filter((song) => !options.languages?.length || options.languages.includes(song.language))
  .slice(0, options.limit || undefined);

console.log(
  `JamendoLyrics: revision ${revision.slice(0, 10)}, ${metadata.length} songs available, ${selected.length} selected.`,
);

await mkdir(outputRoot, { recursive: true });
const corpus = [];

for (let index = 0; index < selected.length; index += CONCURRENCY) {
  const batch = selected.slice(index, index + CONCURRENCY);
  const built = await Promise.all(batch.map((song) => buildCase(song)));
  for (const item of built) if (item) corpus.push(item);
  const done = Math.min(index + CONCURRENCY, selected.length);
  console.log(`  ${done}/${selected.length} songs processed`);
}

corpus.sort((left, right) => left.folder.localeCompare(right.folder));

await writeFile(
  join(outputRoot, "PROVENANCE.json"),
  `${JSON.stringify(
    {
      schemaVersion: "1.0",
      generatedAt: new Date().toISOString(),
      generator: "scripts/fetch-jamendolyrics.mjs",
      dataset: {
        id: DATASET,
        url: DATASET_URL,
        revision,
        citation:
          "Simon Durand, Daniel Stoller, Sebastian Ewert, Similarity-based Audio-Lyrics Alignment of Multiple Languages, ICASSP 2023. https://arxiv.org/abs/2306.07744",
        datasetLicense:
          "MIT for the code; the mp3 and lyrics folders are Creative Commons licensed per song, see the LicenseType column of JamendoLyrics.csv.",
      },
      usage:
        "Local research evaluation only. The audio is not redistributed and is excluded from Git. Song level licences are listed per case and in ATTRIBUTION.md.",
      songCount: corpus.length,
      songs: corpus,
    },
    null,
    2,
  )}\n`,
  "utf8",
);

await writeFile(join(outputRoot, "ATTRIBUTION.md"), buildAttribution(corpus), "utf8");

console.log(`\nWrote ${corpus.length} case(s) to ${outputRoot}`);
console.log("Provenance: PROVENANCE.json, ATTRIBUTION.md");

async function buildCase(song) {
  const folder = safeFolderName(`${song.title} - ${song.artist}`);
  const caseDir = join(outputRoot, folder);
  const audioPath = join(caseDir, "song.mp3");
  const lrcPath = join(caseDir, "lyrics.lrc");
  const linesPath = join(caseDir, "lyrics.txt");
  const wordsPath = join(caseDir, "words.json");

  try {
    const lineCsv = await fetchText(
      `${DATASET_URL}/resolve/${revision}/annotations/lines/${encodePath(song.name)}.csv`,
    );
    const rows = parseLineAnnotations(lineCsv);
    if (!rows.length) throw new Error("no line annotations");

    if (options.force || !existsSync(audioPath)) {
      await mkdir(caseDir, { recursive: true });
      await downloadAudio(song, audioPath);
    }

    const lyricsText = rows.map((row) => row.text).join("\n");
    const lrcText = rows.map((row) => `[${lrcTimestamp(row.start)}]${row.text}`).join("\n");
    const parsed = parseLyrics(lrcText, "jamendolyrics");
    if (parsed.lines.length !== rows.length) {
      throw new Error(`lyrics.lrc parses to ${parsed.lines.length} lines, expected ${rows.length}`);
    }

    await writeFile(linesPath, `${lyricsText}\n`, "utf8");
    await writeFile(lrcPath, `${lrcText}\n`, "utf8");
    await writeFile(wordsPath, `${JSON.stringify(song.words || [], null, 2)}\n`, "utf8");

    const audioSha256 = await sha256File(audioPath);
    const startTimes = rows.map((row) => row.start);
    const endTimes = rows.map((row) => row.end);

    await writeFile(
      join(caseDir, "reference.json"),
      `${JSON.stringify(
        {
          verified: true,
          timestampsVerified: true,
          source: "JamendoLyrics MultiLang line-level annotation (derived from manual word-level annotations)",
          sourceFile: "lyrics.lrc",
          language: song.language,
          note: "Reference timings are the published dataset annotations, not a human pass in this project, so line confidence is capped at medium.",
          startTimes,
          endTimes,
        },
        null,
        2,
      )}\n`,
      "utf8",
    );

    await writeFile(
      join(caseDir, "provenance.json"),
      `${JSON.stringify(
        {
          schemaVersion: "1.0",
          folder,
          dataset: { id: DATASET, url: DATASET_URL, revision, path: `mp3/${song.name}.mp3` },
          song: { title: song.title, artist: song.artist, genre: song.genre || null, language: song.language },
          jamendoUrl: song.url || null,
          license: song.license_type || null,
          licenseUrl: song.license_type
            ? `https://creativecommons.org/licenses/${song.license_type.toLowerCase()}/4.0/`
            : null,
          flags: {
            lyricOverlap: song.lyric_overlap ?? null,
            polyphonic: song.polyphonic ?? null,
            nonLexical: song.non_lexical ?? null,
          },
          audioSha256,
          lineCount: rows.length,
          wordCount: (song.words || []).length,
          retrievedAt: new Date().toISOString(),
          attribution: `${song.artist} - ${song.title}, Jamendo, licensed ${song.license_type || "see dataset"}. ${song.url || ""}`,
        },
        null,
        2,
      )}\n`,
      "utf8",
    );

    return {
      folder,
      title: song.title,
      artist: song.artist,
      language: song.language,
      license: song.license_type || null,
      jamendoUrl: song.url || null,
      lineCount: rows.length,
      wordCount: (song.words || []).length,
      audioSha256,
    };
  } catch (error) {
    console.error(`  ! ${song.title} - ${song.artist}: ${error.message}`);
    return null;
  }
}

async function downloadAudio(song, audioPath) {
  const name = encodePath(song.name);
  const urls = [`${DATASET_URL}/resolve/${revision}/mp3/${name}.mp3`, `${GITHUB_FALLBACK}/mp3/${name}.mp3`];
  let lastError = null;
  for (const url of urls) {
    try {
      const response = await fetchWithRetry(url, { redirect: "follow" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const buffer = Buffer.from(await response.arrayBuffer());
      if (buffer.length < 100000) throw new Error(`suspiciously small payload (${buffer.length} bytes)`);
      await writeFile(audioPath, buffer);
      return;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error("audio download failed");
}

async function fetchRevision() {
  const response = await fetchWithRetry(`https://huggingface.co/api/datasets/${DATASET}`);
  const document = await response.json();
  return document.sha || "main";
}

async function fetchMetadata() {
  const response = await fetchWithRetry(`${DATASET_URL}/resolve/main/metadata.jsonl`);
  const text = await response.text();
  const songs = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    try {
      songs.push(JSON.parse(line));
    } catch {
      /* skip malformed rows */
    }
  }
  return songs;
}

async function fetchText(url) {
  const response = await fetchWithRetry(url);
  return response.text();
}

async function fetchWithRetry(url, init = {}) {
  let lastError = null;
  for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
    try {
      const response = await fetch(url, init);
      if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
      return response;
    } catch (error) {
      lastError = error;
      if (attempt < ATTEMPTS) await delay(500 * 2 ** (attempt - 1));
    }
  }
  throw lastError;
}

/**
 * Parse the published line annotation rows: start_time,end_time,lyrics_line.
 * The lyric text may itself contain commas, so only the first two separators
 * are structural.
 */
function parseLineAnnotations(csv) {
  const rows = [];
  for (const raw of csv.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const parts = splitCsvRow(line);
    if (parts.length < 3) continue;
    const start = Number(parts[0]);
    const end = Number(parts[1]);
    const text = parts.slice(2).join(",").trim();
    if (!Number.isFinite(start) || !Number.isFinite(end) || !text) continue;
    rows.push({ start, end, text });
  }
  rows.sort((left, right) => left.start - right.start);
  return rows.filter((row, index) => index === 0 || row.start >= rows[index - 1].start);
}

function splitCsvRow(line) {
  const parts = [];
  let current = "";
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (quoted) {
      if (character === '"' && line[index + 1] === '"') {
        current += '"';
        index += 1;
      } else if (character === '"') quoted = false;
      else current += character;
    } else if (character === '"') quoted = true;
    else if (character === ",") {
      parts.push(current.trim());
      current = "";
    } else current += character;
  }
  parts.push(current.trim());
  return parts;
}

function lrcTimestamp(seconds) {
  const total = Math.max(0, seconds);
  const minutes = Math.floor(total / 60);
  const rest = total - minutes * 60;
  const whole = Math.floor(rest);
  const millis = Math.round((rest - whole) * 1000);
  return `${String(minutes).padStart(2, "0")}:${String(whole).padStart(2, "0")}.${String(millis).padStart(3, "0")}`;
}

function safeFolderName(value) {
  const cleaned = String(value)
    .replace(/[\\/:*?"<>|]/gu, "-")
    .replace(/\s+/gu, " ")
    .trim()
    // A trailing dot makes FFmpeg read the folder as a drive letter on Windows.
    .replace(/[.\s]+$/gu, "")
    .slice(0, 120);
  return cleaned || "case";
}

function encodePath(value) {
  return String(value)
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

function buildAttribution(corpus) {
  const lines = [
    "# Attribution",
    "",
    "The songs in this folder come from the JamendoLyrics MultiLang dataset and are",
    "Creative Commons licensed per song. The audio is used for local research",
    "evaluation and is not redistributed. Attribution to the artist is required by",
    "the CC terms and by the Jamendo licence, so it is listed here in full.",
    "",
    "Dataset: <https://huggingface.co/datasets/jamendolyrics/jamendolyrics>",
    "Paper: Durand, Stoller & Ewert, ICASSP 2023, <https://arxiv.org/abs/2306.07744>",
    "",
    "| Song | Artist | Language | Licence | Jamendo |",
    "| --- | --- | --- | --- | --- |",
  ];
  for (const song of corpus) {
    lines.push(
      `| ${song.title} | ${song.artist} | ${song.language} | ${song.license || "see dataset"} | ${song.jamendoUrl || ""} |`,
    );
  }
  return `${lines.join("\n")}\n`;
}

function parseArgs(argv) {
  const parsed = { out: "", languages: [], limit: 0, force: false };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--out") parsed.out = argv[++index];
    else if (argument === "--languages")
      parsed.languages = String(argv[++index])
        .split(",")
        .map((v) => v.trim())
        .filter(Boolean);
    else if (argument === "--limit") parsed.limit = Number(argv[++index]) || 0;
    else if (argument === "--force") parsed.force = true;
    else throw new Error(`Unknown argument: ${argument}`);
  }
  return parsed;
}

async function sha256File(filePath) {
  return createHash("sha256")
    .update(await readFile(filePath))
    .digest("hex");
}

function delay(ms) {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
}
