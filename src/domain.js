export const APP_VERSION = "0.3.0";

export function createLine(text, index) {
  return {
    id: crypto.randomUUID(),
    originalText: text,
    normalizedText: normalizeText(text),
    startTime: null,
    endTime: null,
    confidence: null,
    source: "imported",
    alignmentMethod: "manual",
    manuallyCorrected: false,
    order: index,
  };
}

export function normalizeText(text) {
  return String(text).normalize("NFC").replace(/\s+/gu, " ").trim();
}

export function createProject() {
  return {
    schemaVersion: 1,
    appVersion: APP_VERSION,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    metadata: { title: "Untitled project", artist: "", album: "", language: "" },
    audio: { name: "", type: "", duration: null, sourceHint: "" },
    lyrics: { source: "manual", provenance: null, offsetMs: 0, lines: [] },
    timeline: { lines: [] },
  };
}

export function isProject(value) {
  return Boolean(value && value.schemaVersion === 1 && value.metadata && Array.isArray(value.timeline?.lines));
}

export function createLyricsProvenance({
  providerId,
  providerName,
  sourceUrl,
  attributionLabel,
  attributionUrl,
  resultKind,
  query,
  retrievedAt = new Date().toISOString(),
} = {}) {
  const creditLabel = String(attributionLabel || "");
  const creditUrl = String(attributionUrl || "");
  return {
    type: "online",
    providerId: String(providerId || "unknown"),
    providerName: String(providerName || providerId || "Online source"),
    sourceUrl: String(sourceUrl || ""),
    ...(creditLabel ? { attributionLabel: creditLabel } : {}),
    ...(creditUrl ? { attributionUrl: creditUrl } : {}),
    resultKind: String(resultKind || "unknown"),
    query: String(query || ""),
    retrievedAt: String(retrievedAt),
  };
}
