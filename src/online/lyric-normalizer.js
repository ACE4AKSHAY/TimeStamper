const LINE_TAG = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/gu;
const WORD_TAG = /<(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?>/gu;

/**
 * Converts line-timed and enhanced/word-timed LRC into one provider-neutral
 * shape. The original text is still retained by the provider result so the
 * editor can import/export it without losing source fidelity.
 */
export function parseTimedLyrics(text) {
  const timedLines = [];
  for (const raw of String(text || "").split(/\r?\n/u)) {
    const lineMatches = [...raw.matchAll(LINE_TAG)];
    if (!lineMatches.length) continue;
    const lineText = raw.replace(LINE_TAG, "").replace(WORD_TAG, "").trim();
    if (!lineText) continue;
    const words = parseTimedWords(raw);
    for (const match of lineMatches) {
      timedLines.push({ text: lineText, startTime: tagToSeconds(match), endTime: null, words });
    }
  }
  timedLines.sort((left, right) => left.startTime - right.startTime);
  timedLines.forEach((line, index) => {
    line.endTime = timedLines[index + 1]?.startTime ?? null;
  });
  return {
    timedLines,
    timedWords: timedLines.flatMap((line) => line.words || []),
  };
}

/** Convert provider-neutral line timings to an editable millisecond LRC text. */
export function timedLinesToLrc(timedLines) {
  return (Array.isArray(timedLines) ? timedLines : [])
    .filter((line) => Number.isFinite(line?.startTime) && String(line?.text || "").trim())
    .slice()
    .sort((left, right) => left.startTime - right.startTime)
    .map((line) => `[${formatLrcTime(line.startTime)}]${String(line.text).trim()}`)
    .join("\n");
}

/** Convert provider word timings to enhanced LRC while preserving line text. */
export function timedLinesToEnhancedLrc(timedLines) {
  return (Array.isArray(timedLines) ? timedLines : [])
    .filter((line) => Number.isFinite(line?.startTime) && String(line?.text || "").trim())
    .slice()
    .sort((left, right) => left.startTime - right.startTime)
    .map((line) => {
      const lineTag = `[${formatLrcTime(line.startTime)}]`;
      const words = Array.isArray(line.words)
        ? line.words
            .filter((word) => Number.isFinite(word?.startTime) && String(word?.text || ""))
            .slice()
            .sort((left, right) => left.startTime - right.startTime)
        : [];
      return `${lineTag}${words.length ? addWordTags(line.text, words) : String(line.text).trim()}`;
    })
    .join("\n");
}

function addWordTags(lineText, words) {
  const text = String(lineText || "").trim();
  let cursor = 0;
  let output = "";
  for (const word of words) {
    const wordText = String(word.text || "").trim();
    if (!wordText) continue;
    const index = text.indexOf(wordText, cursor);
    // If provider tokenization differs from the displayed line, keep a safe
    // line-timed row instead of emitting enhanced LRC with altered lyrics.
    if (index < 0) return text;
    output += `${text.slice(cursor, index)}<${formatLrcTime(word.startTime)}>${text.slice(index, index + wordText.length)}`;
    cursor = index + wordText.length;
  }
  return output + text.slice(cursor);
}

function parseTimedWords(raw) {
  const tags = [...raw.matchAll(WORD_TAG)];
  if (!tags.length) return [];
  return tags
    .map((tag, index) => ({
      text: raw
        .slice(tag.index + tag[0].length, tags[index + 1]?.index ?? raw.length)
        .replace(LINE_TAG, "")
        .trim(),
      startTime: tagToSeconds(tag),
      endTime: tags[index + 1] ? tagToSeconds(tags[index + 1]) : null,
    }))
    .filter((word) => word.text);
}

function tagToSeconds(match) {
  const fraction = (match[3] || "0").padEnd(3, "0").slice(0, 3);
  return Number(match[1]) * 60 + Number(match[2]) + Number(fraction) / 1000;
}

function formatLrcTime(seconds) {
  const milliseconds = Math.max(0, Math.round(seconds * 1000));
  const minutes = Math.floor(milliseconds / 60000);
  const secondsWithinMinute = Math.floor((milliseconds % 60000) / 1000);
  const remainder = milliseconds % 1000;
  return `${String(minutes).padStart(2, "0")}:${String(secondsWithinMinute).padStart(2, "0")}.${String(remainder).padStart(3, "0")}`;
}

export function timingLevel(result) {
  if (result?.timedWords?.length) return "word";
  if (result?.timedLines?.length || result?.syncedLyrics) return "line";
  if (result?.plainLyrics) return "plain";
  return "unknown";
}
