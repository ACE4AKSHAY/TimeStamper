/** Export enhanced LRC word tags; line-only output remains the default export. */
export function exportEnhancedLrc(project) {
  const { metadata, timeline } = project;
  const offsetSeconds = Number(project.lyrics?.offsetMs || 0) / 1000;
  const header = [
    metadata.artist && `[ar:${metadata.artist}]`,
    metadata.title && `[ti:${metadata.title}]`,
    metadata.album && `[al:${metadata.album}]`,
    metadata.language && `[la:${metadata.language}]`,
  ].filter(Boolean);
  const provenance = project.lyrics?.provenance;
  if (provenance?.attributionLabel) header.push(`[by:${provenance.attributionLabel}]`);
  if (provenance?.attributionUrl) header.push(`[re:${provenance.attributionUrl}]`);
  const lines = [...(timeline?.lines || [])]
    .filter((line) => Number.isFinite(line.startTime))
    .sort((a, b) => a.startTime - b.startTime || a.order - b.order)
    .map((line) => {
      const lineTag = formatLrcTime(Math.max(0, line.startTime + offsetSeconds), "[", "]");
      const words = Array.isArray(line.words)
        ? line.words
            .filter((word) => Number.isFinite(word.startTime) && word.text)
            .map((word) => {
              const tag = formatLrcTime(Math.max(0, word.startTime + offsetSeconds), "<", ">");
              return `${tag}${word.text}`;
            })
        : [];
      return `${lineTag}${words.length ? words.join(" ") : (line.originalText ?? line.text ?? "")}`;
    });
  return [...header, "", ...lines].join("\n") + "\n";
}

function formatLrcTime(seconds, open, close) {
  const milliseconds = Math.max(0, Math.round(seconds * 1000));
  const minutes = Math.floor(milliseconds / 60000);
  const secondsWithinMinute = Math.floor((milliseconds % 60000) / 1000);
  const remainder = milliseconds % 1000;
  return `${open}${String(minutes).padStart(2, "0")}:${String(secondsWithinMinute).padStart(2, "0")}.${String(remainder).padStart(3, "0")}${close}`;
}
