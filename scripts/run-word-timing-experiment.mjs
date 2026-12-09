#!/usr/bin/env node
/**
 * Measure the word-level timing interpolation on real songs.
 *
 * The JamendoLyrics corpus ships word-level reference timings, so the word
 * timings that `interpolateWordTimings` produces can finally be scored against
 * ground truth instead of only being checked on synthetic fixtures.
 *
 * The scenario is the one the app actually faces: a line is known to start and
 * to end, and the words inside it have to be spread out. Three allocations are
 * compared:
 *
 *   grapheme  the shipped behaviour, proportional to grapheme count
 *   equal     every token gets the same slice of the line
 *   syllable  proportional to an estimated syllable count
 *
 * Usage:
 *   node scripts/run-word-timing-experiment.mjs [corpusRoot] [output.json]
 */
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, extname, join, resolve } from "node:path";
import { interpolateWordTimings, tokenizeWords } from "../src/word-timing.js";
import { scoreTimestamps } from "../src/metrics.js";

const corpusRoot = resolve(process.argv[2] || "research/corpora/jamendolyrics");
const outputPath = resolve(process.argv[3] || "benchmarks/private/word-timing-experiment.json");

const METHODS = ["grapheme", "equal", "syllable"];
const TOLERANCE_SECONDS = 0.3;

const cases = [];
const warnings = [];
const folders = (await readdir(corpusRoot, { withFileTypes: true }))
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort((left, right) => left.localeCompare(right));

for (const folder of folders) {
  const caseDir = join(corpusRoot, folder);
  try {
    const built = await evaluateCase(caseDir, folder);
    if (built) cases.push(built);
  } catch (error) {
    warnings.push({ folder, reason: error.message });
  }
}

const aggregate = Object.fromEntries(
  METHODS.map((method) => [
    method,
    {
      wordCount: cases.reduce((sum, item) => sum + item.words[method].length, 0),
      metrics: scoreTimestamps(
        cases.flatMap((item) => item.words[method]),
        cases.flatMap((item) => item.words.reference),
      ),
    },
  ]),
);

const byLanguage = {};
for (const item of cases) {
  const bucket = (byLanguage[item.language] ||= { cases: 0, words: 0, methods: {} });
  bucket.cases += 1;
  bucket.words += item.words.reference.length;
  for (const method of METHODS) {
    const target = (bucket.methods[method] ||= { predicted: [], reference: [] });
    target.predicted.push(...item.words[method]);
    target.reference.push(...item.words.reference);
  }
}
for (const bucket of Object.values(byLanguage)) {
  for (const method of METHODS) {
    const target = bucket.methods[method];
    bucket.methods[method] = scoreTimestamps(target.predicted, target.reference);
  }
}

// Per-language corpus statistics. These explain how much information the
// token weighting carries in each language.
const languageStats = {};
for (const item of cases) {
  const bucket = (languageStats[item.language] ||= {
    songs: 0,
    songMedians: [],
    tokenLengthCoefficientOfVariation: [],
    meanSyllablesPerGrapheme: [],
    syllablesPerGraphemeStdDev: [],
  });
  bucket.songs += 1;
  bucket.songMedians.push(item.stats.medianAbsoluteErrorSeconds);
  bucket.tokenLengthCoefficientOfVariation.push(item.stats.tokenLengthCoefficientOfVariation);
  bucket.meanSyllablesPerGrapheme.push(item.stats.meanSyllablesPerGrapheme);
  bucket.syllablesPerGraphemeStdDev.push(item.stats.syllablesPerGraphemeStdDev);
}
for (const [language, bucket] of Object.entries(languageStats)) {
  const medians = [...bucket.songMedians].sort((left, right) => left - right);
  bucket.songMedian = median(medians);
  bucket.bestSongMedian = medians[0];
  bucket.worstSongMedian = medians[medians.length - 1];
  bucket.tokenLengthCoefficientOfVariation = mean(bucket.tokenLengthCoefficientOfVariation);
  bucket.meanSyllablesPerGrapheme = mean(bucket.meanSyllablesPerGrapheme);
  bucket.syllablesPerGraphemeStdDev = mean(bucket.syllablesPerGraphemeStdDev);
  bucket.syllablesPerGraphemeRelativeSpread =
    bucket.meanSyllablesPerGrapheme > 0 ? bucket.syllablesPerGraphemeStdDev / bucket.meanSyllablesPerGrapheme : null;
}

const document = {
  schemaVersion: "1.0",
  generatedAt: new Date().toISOString(),
  generator: "scripts/run-word-timing-experiment.mjs",
  corpus: {
    root: corpusRoot,
    source: "JamendoLyrics MultiLang word-level annotations",
    caseCount: cases.length,
    totalWords: cases.reduce((sum, item) => sum + item.words.reference.length, 0),
    totalLines: cases.reduce((sum, item) => sum + item.lineCount, 0),
    skippedLines: cases.reduce((sum, item) => sum + item.skippedLines, 0),
    skippedCases: warnings.length,
  },
  toleranceSeconds: TOLERANCE_SECONDS,
  aggregate,
  byLanguage,
  languageStats,
  cases,
  warnings,
};

await mkdir(dirname(outputPath), { recursive: true });
await writeFile(outputPath, `${JSON.stringify(document, null, 2)}\n`, "utf8");

printReport(document);

async function evaluateCase(caseDir, folder) {
  const wordsPath = join(caseDir, "words.json");
  const referencePath = join(caseDir, "reference.json");
  const words = JSON.parse(await readFile(wordsPath, "utf8"));
  const reference = JSON.parse(await readFile(referencePath, "utf8"));
  const starts = reference.startTimes;
  const ends = reference.endTimes;
  if (!Array.isArray(starts) || !Array.isArray(ends) || starts.length !== ends.length) {
    throw new Error("reference.json has no matching startTimes and endTimes");
  }

  const groups = groupWords(words);
  if (groups.length !== starts.length) {
    throw new Error(`${groups.length} word groups against ${starts.length} annotated lines`);
  }

  const predicted = { grapheme: [], equal: [], syllable: [] };
  const truth = [];
  let skippedLines = 0;
  const tokenRatios = [];
  const tokenLengths = [];

  for (let index = 0; index < groups.length; index += 1) {
    const group = groups[index];
    const lineText = group.map((word) => word.text).join(" ");
    const referenceTokens = flattenTokens(group);
    if (!referenceTokens.length) continue;

    const line = {
      text: lineText,
      originalText: lineText,
      startTime: starts[index],
      endTime: ends[index],
      confidence: 0.5,
    };

    const interpolated = interpolateWordTimings(line).words;
    const lineTokens = tokenizeWords(lineText);
    if (lineTokens.length !== referenceTokens.length) {
      skippedLines += 1;
      continue;
    }

    for (const token of lineTokens) {
      const graphemes = [...token].length;
      const syllables = estimateSyllables(token);
      tokenLengths.push(graphemes);
      if (graphemes && syllables) tokenRatios.push(syllables / graphemes);
    }

    const equal = allocate(
      lineTokens,
      line.startTime,
      line.endTime,
      lineTokens.map(() => 1),
    );
    const syllable = allocate(
      lineTokens,
      line.startTime,
      line.endTime,
      lineTokens.map((token) => estimateSyllables(token)),
    );

    predicted.grapheme.push(...interpolated.map((word) => word.startTime));
    predicted.equal.push(...equal.map((word) => word.startTime));
    predicted.syllable.push(...syllable.map((word) => word.startTime));
    truth.push(...referenceTokens.map((token) => token.start));
  }

  const graphemeErrors = predicted.grapheme.map((value, index) => Math.abs(value - truth[index]));
  const tokenLengthMean = mean(tokenLengths);
  const tokenLengthVariance = mean(tokenLengths.map((value) => (value - tokenLengthMean) ** 2));

  return {
    id: folder,
    language: reference.language || "unknown",
    lineCount: groups.length,
    skippedLines,
    stats: {
      wordCount: truth.length,
      medianAbsoluteErrorSeconds: median(graphemeErrors),
      meanTokenGraphemes: tokenLengthMean,
      tokenLengthCoefficientOfVariation: tokenLengthMean ? Math.sqrt(tokenLengthVariance) / tokenLengthMean : 0,
      meanSyllablesPerGrapheme: tokenRatios.length ? mean(tokenRatios) : null,
      syllablesPerGraphemeStdDev: tokenRatios.length ? standardDeviation(tokenRatios) : null,
    },
    words: {
      reference: truth,
      grapheme: predicted.grapheme,
      equal: predicted.equal,
      syllable: predicted.syllable,
    },
  };
}

/** Split the flat word list into lines, using the line_end flag. */
function groupWords(words) {
  const groups = [];
  let current = [];
  for (const word of words) {
    current.push(word);
    if (word.line_end) {
      groups.push(current);
      current = [];
    }
  }
  if (current.length) groups.push(current);
  return groups;
}

/**
 * Re-tokenize the reference words with the same tokenizer the interpolation
 * uses, so both sides are measured on the same tokens.
 */
function flattenTokens(group) {
  const tokens = [];
  for (const word of group) {
    const parts = tokenizeWords(word.text);
    if (!parts.length) parts.push(word.text);
    for (const part of parts) tokens.push({ text: part, start: word.start, end: word.end });
  }
  return tokens;
}

function allocate(tokens, startTime, endTime, weights) {
  const total = weights.reduce((sum, value) => sum + value, 0) || tokens.length;
  let cursor = startTime;
  const span = endTime - startTime;
  return tokens.map((token, index) => {
    const wordStart = cursor;
    cursor += (span * weights[index]) / total;
    return { text: token, startTime: wordStart, endTime: index === tokens.length - 1 ? endTime : cursor };
  });
}

/**
 * Count vowel groups in a token. The accented vowels are included because the
 * corpus is French, German and Spanish, where a Latin-only vowel set would
 * badly undercount.
 */
function estimateSyllables(token) {
  const letters = token.toLowerCase().replace(/[^a-zäöüëéèáàíìóòúùâêîôûñ]/gu, "");
  if (!letters) return 1;
  const groups = letters.match(/[aeiouyäöüëéèáàíìóòúùâêîôûñ]+/gu);
  return Math.max(1, groups ? groups.length : 1);
}

function mean(values) {
  const usable = values.filter((value) => Number.isFinite(value));
  return usable.length ? usable.reduce((sum, value) => sum + value, 0) / usable.length : 0;
}

function standardDeviation(values) {
  const usable = values.filter((value) => Number.isFinite(value));
  if (usable.length < 2) return 0;
  const average = mean(usable);
  return Math.sqrt(mean(usable.map((value) => (value - average) ** 2)));
}

function median(values) {
  const sorted = values.filter((value) => Number.isFinite(value)).sort((left, right) => left - right);
  if (!sorted.length) return null;
  return sorted.length % 2
    ? sorted[(sorted.length - 1) / 2]
    : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
}

function printReport(report) {
  console.log("Word timing interpolation on real songs");
  console.log("=========================================");
  console.log(
    `cases=${report.corpus.caseCount} lines=${report.corpus.totalLines} words=${report.corpus.totalWords} skippedLines=${report.corpus.skippedLines}`,
  );
  console.log("");
  console.log(`| Method | MedAE (s) | MAE (s) | within ${TOLERANCE_SECONDS.toFixed(2)} s | within 0.50 s |`);
  console.log("| --- | ---: | ---: | ---: | ---: |");
  for (const method of METHODS) {
    const metrics = report.aggregate[method].metrics;
    console.log(
      `| ${method} | ${metrics.medianAbsoluteErrorSeconds.toFixed(3)} | ${metrics.maeSeconds.toFixed(3)} | ${(metrics.within030 * 100).toFixed(1)}% | ${(metrics.within050 * 100).toFixed(1)}% |`,
    );
  }
  console.log("");
  console.log("Per language (grapheme allocation):");
  console.log("");
  console.log("| Language | Songs | Words | MedAE (s) | MAE (s) | within 0.30 s |");
  console.log("| --- | ---: | ---: | ---: | ---: | ---: |");
  for (const [language, bucket] of Object.entries(report.byLanguage).sort()) {
    const metrics = bucket.methods.grapheme;
    console.log(
      `| ${language} | ${bucket.cases} | ${bucket.words} | ${metrics.medianAbsoluteErrorSeconds.toFixed(3)} | ${metrics.maeSeconds.toFixed(3)} | ${(metrics.within030 * 100).toFixed(1)}% |`,
    );
  }
  console.log("");
  console.log("Corpus statistics per language:");
  console.log("");
  console.log(
    "| Language | Median song MedAE (s) | Best (s) | Worst (s) | Token length CV | Syllables per grapheme | Relative spread |",
  );
  console.log("| --- | ---: | ---: | ---: | ---: | ---: | ---: |");
  for (const [language, stats] of Object.entries(report.languageStats).sort()) {
    console.log(
      `| ${language} | ${stats.songMedian.toFixed(3)} | ${stats.bestSongMedian.toFixed(3)} | ${stats.worstSongMedian.toFixed(3)} | ${stats.tokenLengthCoefficientOfVariation.toFixed(3)} | ${stats.meanSyllablesPerGrapheme.toFixed(3)} | ${stats.syllablesPerGraphemeRelativeSpread.toFixed(3)} |`,
    );
  }
  console.log(`\nWritten to ${outputPath}`);
}
