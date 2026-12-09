import { createLine, normalizeText } from "./domain.js";

const TIMESTAMP = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/gu;
const WORD_TIMESTAMP = /<(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?>/gu;
const METADATA = /^\[([a-zA-Z]+):(.*)\]$/u;

export function parseLyrics(text, source = "pasted") {
  const metadata = {};
  const lines = [];
  for (const raw of String(text)
    .replace(/^\uFEFF/u, "")
    .split(/\r?\n/u)) {
    const meta = raw.match(METADATA);
    if (meta && !/\[\d/u.test(raw)) {
      const key = meta[1].toLowerCase();
      if (["ar", "ti", "al", "la"].includes(key)) metadata[key] = meta[2].trim();
      continue;
    }
    const times = [...raw.matchAll(TIMESTAMP)].map(toSeconds);
    const wordMatches = [...raw.matchAll(WORD_TIMESTAMP)];
    const words = wordMatches
      .map((match, index) => {
        const next = wordMatches[index + 1];
        const wordText = raw
          .slice(match.index + match[0].length, next?.index ?? raw.length)
          .replace(TIMESTAMP, "")
          .replace(WORD_TIMESTAMP, "")
          .trim();
        return {
          text: wordText,
          startTime: toSeconds(match),
          endTime: next ? toSeconds(next) : null,
        };
      })
      .filter((word) => word.text);
    const lyric = normalizeText(raw.replace(TIMESTAMP, "").replace(WORD_TIMESTAMP, ""));
    if (!lyric) continue;
    const lineStarts = times.length ? times : words.length ? [words[0].startTime] : [];
    if (lineStarts.length) {
      const sourceStart = lineStarts[0];
      lineStarts.forEach((startTime) => {
        const line = createLine(lyric, lines.length);
        line.startTime = startTime;
        line.alignmentMethod = "imported_lrc";
        if (words.length) {
          const offset = startTime - sourceStart;
          line.words = words.map((word) => ({
            ...word,
            startTime: word.startTime + offset,
            endTime: Number.isFinite(word.endTime) ? word.endTime + offset : null,
          }));
        }
        lines.push(line);
      });
    } else {
      lines.push(createLine(lyric, lines.length));
    }
  }
  return { metadata, lines, source };
}

function toSeconds(match) {
  const fraction = (match[3] || "0").padEnd(3, "0").slice(0, 3);
  return Number(match[1]) * 60 + Number(match[2]) + Number(fraction) / 1000;
}

export function linesToText(lines) {
  return lines.map((line) => line.originalText).join("\n");
}

/** Move a line's anchor and keep its imported word timings aligned with it. */
export function shiftLineWordsToStart(line, nextStartTime, previousStartTime = line?.startTime) {
  if (!line || !Number.isFinite(nextStartTime)) return line;
  const words = Array.isArray(line.words) ? line.words : [];
  const earliestWord = words.reduce(
    (minimum, word) => (Number.isFinite(word.startTime) ? Math.min(minimum, word.startTime) : minimum),
    Number.POSITIVE_INFINITY,
  );
  const oldStart = Number.isFinite(previousStartTime) ? previousStartTime : earliestWord;
  const delta = Number.isFinite(oldStart) ? nextStartTime - oldStart : 0;
  return {
    ...line,
    startTime: nextStartTime,
    ...(words.length
      ? {
          words: words.map((word) => ({
            ...word,
            startTime: Number.isFinite(word.startTime) ? word.startTime + delta : word.startTime,
            endTime: Number.isFinite(word.endTime) ? word.endTime + delta : word.endTime,
          })),
        }
      : {}),
  };
}
