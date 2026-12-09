const SCRIPT_RANGES = [
  ["Telugu", 0x0c00, 0x0c7f],
  ["Devanagari", 0x0900, 0x097f],
  ["Bengali", 0x0980, 0x09ff],
  ["Tamil", 0x0b80, 0x0bff],
  ["Kannada", 0x0c80, 0x0cff],
  ["Malayalam", 0x0d00, 0x0d7f],
  ["Gujarati", 0x0a80, 0x0aff],
  ["Gurmukhi", 0x0a00, 0x0a7f],
  ["Kana", 0x3040, 0x30ff],
  ["Hangul", 0xac00, 0xd7af],
  ["Cyrillic", 0x0400, 0x04ff],
  ["Greek", 0x0370, 0x03ff],
  ["Arabic", 0x0600, 0x06ff],
  ["Thai", 0x0e00, 0x0e7f],
];

export const SCRIPT_LANGUAGE = {
  Telugu: "tel",
  Devanagari: "hin",
  Bengali: "ben",
  Tamil: "tam",
  Kannada: "kan",
  Malayalam: "mal",
  Gujarati: "guj",
  Gurmukhi: "pan",
  Kana: "jpn",
  Hangul: "kor",
  Cyrillic: "rus",
  Greek: "ell",
  Arabic: "ara",
  Thai: "tha",
};

/**
 * Classify the writing system of a lyric string.
 *
 * A non-Latin script only wins when it holds at least 10% of the letters, so a
 * handful of stray characters cannot flip a romanized song's script.
 */
export function detectScript(text) {
  const counts = {};
  let latin = 0;
  for (const character of String(text)) {
    const code = character.codePointAt(0);
    const range = SCRIPT_RANGES.find(([, low, high]) => code >= low && code <= high);
    if (range) counts[range[0]] = (counts[range[0]] || 0) + 1;
    else if (/[a-z]/i.test(character)) latin += 1;
  }
  const total = latin + Object.values(counts).reduce((sum, value) => sum + value, 0);
  if (!total) return { name: "Latin", latin };
  const ranked = Object.entries(counts).sort((left, right) => right[1] - left[1]);
  if (!ranked.length) return { name: "Latin", latin };
  const [name, count] = ranked[0];
  if (count / total < 0.1) return { name: "Latin", latin };
  return { name, latin };
}
