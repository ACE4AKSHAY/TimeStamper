const TIME_PATTERN = /^(?:(\d+):)?(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?$|^(?:(\d+(?:\.\d+)?))(?:s)?$/u;

const ENTITIES = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

/**
 * Parse TTML lyrics into the same provider-neutral shape as `parseTimedLyrics`.
 *
 * Apple Music, lrc.red and BetterLyrics all publish TTML, which carries line and
 * syllable timing that plain LRC cannot express. The parser is deliberately
 * narrow: it reads `<p>` and `<span>` timing attributes and never resolves
 * external entities.
 */
export function parseTtml(text) {
  const source = stripUnsafeMarkup(String(text || ""));
  const timedLines = [];
  const paragraphPattern = /<p\b([^>]*?)(?:\/\s*>|>([\s\S]*?)<\/p\s*>)/giu;

  for (const match of source.matchAll(paragraphPattern)) {
    const attributes = readAttributes(match[1]);
    const inner = match[2] || "";
    const paragraphStart = toSeconds(attributes.begin);
    const paragraphEnd = toSeconds(attributes.end);
    for (const line of parseParagraph(inner, paragraphStart, paragraphEnd)) {
      if (line.text.trim()) timedLines.push(line);
    }
  }

  timedLines.sort((left, right) => (left.startTime ?? 0) - (right.startTime ?? 0));
  timedLines.forEach((line, index) => {
    if (line.endTime === null) line.endTime = timedLines[index + 1]?.startTime ?? null;
  });
  return {
    timedLines,
    timedWords: timedLines.flatMap((line) => line.words || []),
  };
}

function parseParagraph(inner, paragraphStart, paragraphEnd) {
  const lines = [];
  let words = [];
  let text = "";
  let wordStart = null;

  const pushLine = () => {
    lines.push({
      text: text.trim(),
      startTime: wordStart ?? paragraphStart,
      endTime: null,
      words: words.filter((word) => word.text),
    });
    words = [];
    text = "";
    wordStart = null;
  };

  const tokenPattern = /<span\b([^>]*?)(?:\/\s*>|>([\s\S]*?)<\/span\s*>)|<br\s*\/?\s*>|([^<]+)/giu;
  for (const token of inner.matchAll(tokenPattern)) {
    if (token[3] !== undefined) {
      text += decodeEntities(token[3]);
      continue;
    }
    if (token[0].toLowerCase().startsWith("<br")) {
      pushLine();
      continue;
    }
    const attributes = readAttributes(token[1]);
    const content = decodeEntities(stripTags(token[2] || ""));
    if (!content.trim()) {
      if (token[2] !== undefined && token[2].trim()) text += content;
      continue;
    }
    const begin = toSeconds(attributes.begin);
    const end = toSeconds(attributes.end);
    if (begin !== null && wordStart === null) wordStart = begin;
    text += content;
    if (begin !== null) {
      words.push({ text: content.trim(), startTime: begin, endTime: end });
    }
  }
  pushLine();

  return lines
    .filter((line) => line.text)
    .map((line) => ({
      text: line.text,
      startTime: line.startTime ?? paragraphStart,
      endTime: line.endTime ?? paragraphEnd,
      words: line.words,
    }));
}

function readAttributes(source) {
  const attributes = {};
  for (const match of String(source || "").matchAll(/([\w:.-]+)\s*=\s*"([^"]*)"/gu)) {
    attributes[match[1].toLowerCase()] = match[2];
  }
  return attributes;
}

/** Remove doctypes, entity declarations and comments before parsing. */
function stripUnsafeMarkup(value) {
  return value
    .replace(/<!DOCTYPE[^>]*>/giu, "")
    .replace(/<!ENTITY[^>]*>/giu, "")
    .replace(/<!--[\s\S]*?-->/gu, "")
    .replace(/<\?[\s\S]*?\?>/gu, "");
}

function stripTags(value) {
  return String(value || "").replace(/<[^>]*>/gu, "");
}

function decodeEntities(value) {
  return String(value || "").replace(/&(#x?[0-9a-f]+|\w+);/giu, (whole, entity) => {
    if (entity[0] === "#") {
      const code =
        entity[1] === "x" || entity[1] === "X" ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    return Object.prototype.hasOwnProperty.call(ENTITIES, entity.toLowerCase())
      ? ENTITIES[entity.toLowerCase()]
      : whole;
  });
}

/**
 * Accepts `hh:mm:ss.mmm`, `mm:ss.mmm`, `hh:mm:ss:ff`, `12.3s` and the bare
 * decimal seconds that lrc.red publishes.
 */
export function toSeconds(value) {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  if (!text) return null;
  const match = text.match(TIME_PATTERN);
  if (!match) return null;
  if (match[5] !== undefined) return Number(match[5]);
  const hours = match[1] ? Number(match[1]) : 0;
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  const fraction = (match[4] || "0").padEnd(3, "0").slice(0, 3);
  return hours * 3600 + minutes * 60 + seconds + Number(fraction) / 1000;
}
