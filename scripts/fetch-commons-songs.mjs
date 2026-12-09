#!/usr/bin/env node
/**
 * Fetch Creative Commons licensed Indic vocal recordings from Wikimedia Commons.
 *
 * The public alignment benchmarks are English, German, Spanish and French. The
 * project's Indic coverage depends on material that is openly licensed, and
 * Wikimedia Commons is the one open source that carries Indic devotional and
 * folk song recordings with a clear per-file licence.
 *
 * The audio is usable straight away. The lyric text is not: these are field
 * and archival recordings whose words have to be transcribed from the audio,
 * because the published lyric of a song and the words actually sung in one
 * particular recording are not the same thing. Every folder therefore carries
 * a `lyrics-needed.md` note and stays out of the corpus until a transcription
 * is added.
 *
 * Usage:
 *   node scripts/fetch-commons-songs.mjs [--out DIR] [--force]
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

const API = "https://commons.wikimedia.org/w/api.php";
const USER_AGENT = "LyricSync/0.3 (https://github.com/ACE4AKSHAY/TimeStamper; alignment research)";
const ATTEMPTS = 3;

/**
 * Curated list. Each entry is a Commons file that holds a sung recording with
 * an open licence. The `folder` is the case name used in the intake area.
 */
const SONGS = [
  {
    folder: "Aan Ban Jiya Mein Lage - Gauhar Jaan",
    file: "File:Aan Baan Jiya Mein Lago.ogg",
    script: "Devanagari",
    language: "Hindustani",
    note: "Kabir doha recorded by Gauhar Jaan. The recording is public domain; the words sung still have to be transcribed from the audio.",
  },
  {
    folder: "Prabhu Yishu Ji Khulal Darbar - Balone21",
    file: "File:प्रभु यिशु जी खुलल दरबार बायं - Puranchali-Bhojpuri-Awadhi Folk Bhajan.ogg",
    script: "Devanagari",
    language: "Bhojpuri",
    note: "Puranchali folk bhajan with a newer lyric set by Ambika Prasad, sung in the Bhojpuri and Awadhi tradition. Narrowband field recording at 8 kHz, so it is only usable for energy-based alignment, not for spectral features.",
  },
  {
    folder: "Niraas Nahi Hone Dega - Balone21",
    file: "File:Niraas Nahi Hone Dega - Purvanchali-Bhojpuri-Awadhi Bhajan.ogg",
    script: "Devanagari",
    language: "Bhojpuri",
    note: "Traditional Puranchali folk tune. At least ten different lyric sets exist for this tune, so the words of this recording are specific to it. Narrowband field recording at 8 kHz, so it is only usable for energy-based alignment, not for spectral features.",
  },
  {
    folder: "Guru Tum Na Mile - The Open Draft",
    file: "File:Guru tum na mile.ogg",
    script: "Devanagari",
    language: "Hindi",
    note: "Jain bhajan. The description quotes the opening line, which is a Kabir couplet.",
  },
  {
    folder: "Languriya - Ekta Kala Manch",
    file: "File:Languriya.ogg",
    script: "Devanagari",
    language: "Garhwali",
    note: "Garhwali folk song. The group sings with a strong chorus, which is useful for testing how the engine handles repeated lines.",
  },
  {
    folder: "Kanudane Kahi Kahi Thaaki - Young India",
    file: "File:કાનુડાને કહી કહી થાકી. મેર કેશવ ભગત.ogg",
    script: "Gujarati",
    language: "Gujarati",
    note: "Morning devotional song by Kavi Pingalshi, published by Young India in Bombay in 1937.",
  },
  {
    folder: "Hari Haraye Namah Krsna - A C Bhaktivedanta Swami",
    file: "File:Hari Haraye Namah Krsna (Nama Sankirtana) by Narottama Dasa.ogg",
    script: "Devanagari",
    language: "Bengali",
    note: "Gaudiya Vaishnava nama sankirtana by Narottama Das. The longest recording in this set and a good test for long-form alignment.",
  },
];

const options = parseArgs(process.argv.slice(2));
const outputRoot = resolve(options.out || "research/intake/01-new-songs");

console.log(`Fetching ${SONGS.length} Commons recording(s) into ${outputRoot}`);

const built = [];
for (const song of SONGS) {
  try {
    built.push(await buildCase(song));
    console.log(`  ok   ${song.folder}`);
  } catch (error) {
    console.error(`  fail ${song.folder}: ${error.message}`);
  }
}

await writeFile(join(outputRoot, "README-commons-sources.md"), buildSourceList(built), "utf8");

console.log(`\n${built.length} of ${SONGS.length} recording(s) available in ${outputRoot}`);
console.log("Each folder still needs a lyrics.txt before it can join the corpus.");

async function buildCase(song) {
  const metadata = await fetchFileMetadata(song.file);
  const caseDir = join(outputRoot, song.folder);
  await mkdir(caseDir, { recursive: true });
  const audioName = song.file.replace(/^File:/u, "");
  const audioPath = join(caseDir, audioName);

  if (options.force || !existsSync(audioPath)) {
    const response = await fetchWithRetry(metadata.url);
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length < 10000) throw new Error(`suspiciously small payload (${buffer.length} bytes)`);
    await writeFile(audioPath, buffer);
  }

  const audioSha256 = await sha256File(audioPath);

  const record = {
    schemaVersion: "1.0",
    title: song.folder,
    commonsFile: song.file,
    commonsPage: `https://commons.wikimedia.org/wiki/${encodeURIComponent(song.file.replace(/ /gu, "_"))}`,
    audioUrl: metadata.url,
    audioFile: audioName,
    audioSha256,
    licence: metadata.license,
    licenceUrl: metadata.licenseUrl || null,
    author: metadata.author,
    date: metadata.date || null,
    durationSeconds: metadata.duration ? Number((metadata.duration / 1000).toFixed(3)) : null,
    description: metadata.description,
    script: song.script,
    language: song.language,
    note: song.note,
    retrievedAt: new Date().toISOString(),
    attribution: `${metadata.author || "Unknown"}, ${song.folder}, via Wikimedia Commons, ${metadata.license}. ${metadata.licenseUrl || ""}`,
  };

  await writeFile(join(caseDir, "source.json"), `${JSON.stringify(record, null, 2)}\n`, "utf8");
  await writeFile(join(caseDir, "notes-lyrics-needed.md"), buildLyricsNote(record), "utf8");

  return record;
}

async function fetchFileMetadata(fileTitle) {
  const url =
    `${API}?action=query&format=json&formatversion=2&prop=imageinfo` +
    `&iiprop=url|size|mime|extmetadata&titles=${encodeURIComponent(fileTitle)}`;
  const doc = await fetchWithRetry(url).then((response) => response.json());
  const page = doc.query?.pages?.[0];
  const info = page?.imageinfo?.[0];
  if (!info) throw new Error(`no file metadata for ${fileTitle}`);
  const meta = info.extmetadata || {};
  return {
    url: info.url,
    duration: info.duration,
    license: stripHtml(meta.LicenseShortName?.value) || "see Commons page",
    licenseUrl: stripHtml(meta.LicenseUrl?.value) || null,
    author: stripHtml(meta.Artist?.value) || null,
    date: stripHtml(meta.DateTimeOriginal?.value) || null,
    description: stripHtml(meta.ImageDescription?.value) || "",
  };
}

function buildLyricsNote(record) {
  return [
    `# ${record.title}`,
    "",
    `Lyrics still have to be transcribed for this recording.`,
    "",
    `- Source: ${record.commonsPage}`,
    `- Licence: ${record.licence}${record.licenceUrl ? ` (${record.licenceUrl})` : ""}`,
    `- Author: ${record.author || "unknown"}`,
    `- Script: ${record.script}, language: ${record.language}`,
    record.durationSeconds ? `- Duration: ${record.durationSeconds} s` : "",
    "",
    record.note,
    "",
    "## What to add",
    "",
    "Create `lyrics.txt` next to the audio with one sung line per line, in the",
    "order it is sung, and repeat chorus lines every time they occur. The",
    "scanner accepts the folder as soon as that file exists; timings are then",
    "produced by the alignment engine and checked by hand.",
    "",
    "A published lyric sheet is not enough on its own. Field and archival",
    "recordings here are performed versions, and the words sung can differ",
    "from the canonical text, so transcribe what is actually heard.",
    "",
  ]
    .filter(Boolean)
    .join("\n");
}

function buildSourceList(records) {
  const lines = [
    "# Commons sources",
    "",
    "These recordings were fetched by `scripts/fetch-commons-songs.mjs`. Each one",
    "is openly licensed, and the Creative Commons terms require crediting the",
    "author, so the attribution is listed here and repeated in the `source.json`",
    "of each folder.",
    "",
    "| Recording | Author | Licence | Script | Commons file |",
    "| --- | --- | --- | --- | --- |",
  ];
  for (const record of records) {
    lines.push(
      `| ${record.title} | ${record.author || "unknown"} | ${record.licence} | ${record.script} | ${record.commonsFile} |`,
    );
  }
  lines.push(
    "",
    "None of these can join the corpus yet: the lyric text has to be transcribed",
    "from the audio first. See `lyrics-needed.md` in each folder.",
    "",
  );
  return lines.join("\n");
}

function stripHtml(value) {
  return String(value || "")
    .replace(/<[^>]*>/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
}

async function fetchWithRetry(url) {
  let lastError = null;
  for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
    try {
      const response = await fetch(url, { headers: { "User-Agent": USER_AGENT } });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response;
    } catch (error) {
      lastError = error;
      if (attempt < ATTEMPTS) await delay(1500 * attempt);
    }
  }
  throw lastError;
}

function parseArgs(argv) {
  const parsed = { out: "", force: false };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--out") parsed.out = argv[++index];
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
