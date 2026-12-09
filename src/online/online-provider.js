import { parseTimedLyrics, timedLinesToLrc, timingLevel } from "./lyric-normalizer.js";
import { parseTtml } from "./ttml-parser.js";

/**
 * Boundary for deliberately optional online integrations.
 *
 * Core editing, synchronization, export and project storage must never import
 * or require a provider. A future provider may query a user-selected source
 * only after an explicit user action and may return lyrics/LRC text for the
 * normal local parser to handle.
 */
export class OnlineLyricsProvider {
  constructor({ id, displayName }) {
    this.id = id;
    this.displayName = displayName;
  }

  /** Providers that need configuration report themselves as unavailable. */
  get isConfigured() {
    return true;
  }

  async search(_query) {
    throw new Error("Online lyric search is not configured.");
  }

  async fetchLyrics(_result) {
    throw new Error("Online lyric search is not configured.");
  }
}

export function canUseOnlineSearch(settings) {
  return Boolean(settings?.onlineSearchEnabled && (globalThis.navigator?.onLine ?? true));
}

/**
 * Optional LRCLIB adapter. It is intentionally not imported by the offline
 * alignment core; callers must explicitly enable online search first.
 */
export class LrcLibProvider extends OnlineLyricsProvider {
  constructor({
    fetchImpl = globalThis.fetch,
    baseUrl = "https://lrclib.net/api",
    appName = "LyricSync",
    appVersion = "0.3.0",
    appUrl = "https://github.com/ACE4AKSHAY/TimeStamper",
    timeoutMs = 12000,
  } = {}) {
    super({ id: "lrclib", displayName: "LRCLIB" });
    if (typeof fetchImpl !== "function") throw new Error("Online lyric search requires a fetch implementation.");
    this.fetchImpl = fetchImpl;
    this.baseUrl = baseUrl.replace(/\/$/u, "");
    this.clientId = `${String(appName || "LyricSync").trim()}/${String(appVersion || "0.3.0").trim()} (${String(appUrl || "").trim()})`;
    this.timeoutMs = normalizeTimeout(timeoutMs);
  }

  async search(query, _context = {}, options = {}) {
    const text = String(query || "").trim();
    if (!text) throw new Error("Enter a song title or artist before searching.");
    const response = await this.fetchJson(`${this.baseUrl}/search?q=${encodeURIComponent(text)}`, options);
    if (!Array.isArray(response)) return [];
    return response.map(normalizeResult).filter((item) => item.title || item.artist);
  }

  async fetchLyrics(result, options = {}) {
    const normalized = normalizeResult(result);
    if (normalized.syncedLyrics || normalized.plainLyrics) return normalized;
    if (!normalized.title) throw new Error("The selected online result has no song title.");
    const params = new URLSearchParams({ track_name: normalized.title });
    if (normalized.artist) params.set("artist_name", normalized.artist);
    if (normalized.album) params.set("album_name", normalized.album);
    if (Number.isFinite(normalized.duration)) params.set("duration", String(normalized.duration));
    return normalizeResult(await this.fetchJson(`${this.baseUrl}/get?${params}`, options));
  }

  async fetchJson(url, { signal } = {}) {
    const retryAfterMs = readRetryAfter("lrclib");
    if (retryAfterMs > 0) throw rateLimitError(this.displayName, retryAfterMs);
    const request = createRequestSignal(this.timeoutMs, signal);
    try {
      const response = await this.fetchImpl(url, {
        headers: { Accept: "application/json", "X-User-Agent": this.clientId },
        signal: request.signal,
      });
      if (!response?.ok) {
        if ([429, 503].includes(response?.status)) {
          const requestedDelay = parseRetryAfter(response?.headers?.get?.("Retry-After")) || 60000;
          const delayWithJitter = requestedDelay + Math.random() * requestedDelay * 0.3;
          const blockedUntil = Date.now() + delayWithJitter;
          saveRetryAfter("lrclib", blockedUntil);
          throw rateLimitError(this.displayName, delayWithJitter, response?.status);
        }
        throw httpError(response?.status);
      }
      clearRetryAfter("lrclib");
      return response.json();
    } finally {
      request.cleanup();
    }
  }
}

/** Plain-lyrics lookup. lyrics.ovh does not provide synchronized timestamps. */
export class LyricsOvhProvider extends OnlineLyricsProvider {
  constructor({ fetchImpl = globalThis.fetch, baseUrl = "https://api.lyrics.ovh", timeoutMs = 12000 } = {}) {
    super({ id: "lyrics-ovh", displayName: "lyrics.ovh" });
    if (typeof fetchImpl !== "function") throw new Error("Online lyric search requires a fetch implementation.");
    this.fetchImpl = fetchImpl;
    this.baseUrl = baseUrl.replace(/\/$/u, "");
    this.timeoutMs = normalizeTimeout(timeoutMs);
  }

  async search(query, context = {}, { signal } = {}) {
    const { artist, title } = parseArtistTitle(query, context);
    if (!artist || !title) return [];
    const request = createRequestSignal(this.timeoutMs, signal);
    let response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}/v1/${encodeURIComponent(artist)}/${encodeURIComponent(title)}`, {
        headers: { Accept: "application/json" },
        signal: request.signal,
      });
    } finally {
      request.cleanup();
    }
    if (!response?.ok) return [];
    const data = await response.json();
    const lyrics = typeof data?.lyrics === "string" ? data.lyrics.trim() : "";
    return lyrics
      ? [
          {
            id: `${artist}-${title}`,
            title,
            artist,
            album: "",
            duration: null,
            plainLyrics: lyrics,
            syncedLyrics: "",
            sourceUrl: "https://lyrics.ovh/",
            providerId: this.id,
            providerName: this.displayName,
            resultKind: "plain",
          },
        ]
      : [];
  }

  async fetchLyrics(result) {
    return normalizeResult(result);
  }
}

/**
 * lrc.red adapter.
 *
 * lrc.red publishes word-timed TTML and enhanced LRC keyed by ISRC. Its terms
 * require the client to identify itself with the app, a link and contact, and
 * to credit lrc.red wherever the data is
 * shown. Both requirements are enforced here: without a contact address the
 * provider reports itself as unconfigured instead of querying anonymously.
 */
export class LrcRedProvider extends OnlineLyricsProvider {
  constructor({
    fetchImpl = globalThis.fetch,
    baseUrl = "https://lrc.red",
    contact = "",
    appName = "LyricSync",
    appUrl = "https://github.com/ACE4AKSHAY/TimeStamper",
    timeoutMs = 12000,
  } = {}) {
    super({ id: "lrc-red", displayName: "lrc.red" });
    if (typeof fetchImpl !== "function") throw new Error("Online lyric search requires a fetch implementation.");
    this.fetchImpl = fetchImpl;
    this.baseUrl = baseUrl.replace(/\/$/u, "");
    this.contact = String(contact || "").trim();
    this.appName = String(appName || "LyricSync").trim();
    this.appUrl = String(appUrl || "").trim();
    this.timeoutMs = normalizeTimeout(timeoutMs);
  }

  get isConfigured() {
    return Boolean(this.contact && this.appUrl);
  }

  get userAgent() {
    return `${this.appName}/1.0 (${this.appUrl}; ${this.contact})`;
  }

  async search(query, _context = {}, options = {}) {
    this.assertConfigured();
    const text = String(query || "").trim();
    if (!text) throw new Error("Enter a song title or artist before searching.");
    const payload = await this.fetchJson(`${this.baseUrl}/search.json?q=${encodeURIComponent(text)}`, options);
    const hits = Array.isArray(payload) ? payload : Array.isArray(payload?.hits) ? payload.hits : [];
    return hits
      .map((hit) => ({
        id: hit.isrc || hit.id || null,
        title: String(hit.title || "").trim(),
        artist: String(hit.artist || "").trim(),
        album: String(hit.album || "").trim(),
        duration: hasDuration(hit.duration) ? Number(hit.duration) : null,
        year: hit.year ?? null,
        plainLyrics: "",
        syncedLyrics: "",
        sourceUrl: hit.isrc ? `${this.baseUrl}/s/${encodeURIComponent(hit.isrc)}` : this.baseUrl,
        providerId: this.id,
        providerName: this.displayName,
        attribution: { label: "Lyrics from lrc.red", url: "https://lrc.red" },
      }))
      .filter((item) => item.title || item.artist);
  }

  async fetchLyrics(result, options = {}) {
    this.assertConfigured();
    const normalized = normalizeResult(result);
    if (normalized.syncedLyrics || normalized.plainLyrics) return normalized;
    const isrc = normalized.id;
    if (!isrc) throw new Error("The selected lrc.red result has no ISRC.");
    let ttml = "";
    try {
      ttml = await this.fetchText(`${this.baseUrl}/s/${encodeURIComponent(isrc)}.ttml`, options);
    } catch (error) {
      if (error.status !== 404) throw error;
    }
    if (ttml.trim().startsWith("<")) {
      const parsed = parseTtml(ttml);
      if (parsed.timedLines.length) {
        return normalizeResult({
          ...normalized,
          syncedLyrics: ttml,
          timedLines: parsed.timedLines,
          timedWords: parsed.timedWords,
          providerId: this.id,
          providerName: this.displayName,
          attribution: { label: "Lyrics from lrc.red", url: "https://lrc.red" },
        });
      }
    }
    const lrc = await this.fetchText(`${this.baseUrl}/s/${encodeURIComponent(isrc)}.lrc`, options);
    return normalizeResult({
      ...normalized,
      syncedLyrics: lrc,
      providerId: this.id,
      providerName: this.displayName,
      attribution: { label: "Lyrics from lrc.red", url: "https://lrc.red" },
    });
  }

  assertConfigured() {
    if (!this.isConfigured) {
      throw new Error(
        "lrc.red requires a contact email address so the source can identify this client. Add it in Settings before searching.",
      );
    }
  }

  async fetchJson(url, { signal } = {}) {
    return JSON.parse(await this.fetchText(url, { signal }));
  }

  async fetchText(url, { signal } = {}) {
    const retryAfterMs = readRetryAfter(this.id);
    if (retryAfterMs > 0) throw rateLimitError(this.displayName, retryAfterMs);
    const request = createRequestSignal(this.timeoutMs, signal);
    try {
      const response = await this.fetchImpl(url, {
        headers: { Accept: "application/json, text/plain", "X-Client-ID": this.userAgent },
        signal: request.signal,
      });
      if (!response?.ok) {
        if (response?.status === 429 || response?.status === 503) {
          const requestedDelay = parseRetryAfter(response?.headers?.get?.("Retry-After")) || 60000;
          const delayWithJitter = requestedDelay + Math.random() * requestedDelay * 0.3;
          saveRetryAfter(this.id, Date.now() + delayWithJitter);
          throw rateLimitError(this.displayName, delayWithJitter, response?.status);
        }
        throw httpError(response?.status);
      }
      clearRetryAfter(this.id);
      return typeof response.text === "function" ? await response.text() : "";
    } finally {
      request.cleanup();
    }
  }
}

/**
 * Better Lyrics adapter.
 *
 * Cached responses need no key; uncached TTML requests may require an API key.
 * The endpoint returns TTML and has a line-synced Kugou fallback. Attribution
 * travels with every result.
 */
export class BetterLyricsProvider extends OnlineLyricsProvider {
  constructor({
    fetchImpl = globalThis.fetch,
    baseUrl = "https://api.betterlyrics.org",
    apiKey = "",
    timeoutMs = 12000,
  } = {}) {
    super({ id: "better-lyrics", displayName: "Better Lyrics" });
    if (typeof fetchImpl !== "function") throw new Error("Online lyric search requires a fetch implementation.");
    this.fetchImpl = fetchImpl;
    this.baseUrl = baseUrl.replace(/\/$/u, "");
    this.apiKey = String(apiKey || "").trim();
    this.timeoutMs = normalizeTimeout(timeoutMs);
  }

  async search(query, context = {}, options = {}) {
    const { artist, title } = parseArtistTitle(query, context);
    if (!title) return [];
    const result = await this.fetchLyrics(
      {
        id: `${artist}-${title}`,
        title,
        artist,
        album: context.album || "",
        duration: context.duration,
      },
      options,
    );
    return result.timedLines.length || result.plainLyrics ? [result] : [];
  }

  async fetchLyrics(result, options = {}) {
    const normalized = normalizeResult(result);
    if (normalized.timedLines.length || (normalized.syncedLyrics && !looksLikeTtml(normalized.syncedLyrics))) {
      return normalized;
    }
    const params = betterLyricsParams(normalized);
    let primaryPayload = null;
    let primaryError = null;
    try {
      primaryPayload = await this.fetchJson(`${this.baseUrl}/getLyrics?${params}`, options);
    } catch (error) {
      if (![401, 404].includes(error.status)) throw error;
      primaryError = error;
    }
    let payload = primaryPayload;
    let rawLyrics = String(primaryPayload?.ttml || primaryPayload?.lyrics || "").trim();
    const primaryPlainLyrics = String(primaryPayload?.plainLyrics || "").trim();
    let syncedLyrics = looksLikeTtml(rawLyrics) ? rawLyrics : "";
    let parsed = syncedLyrics ? parseTtml(syncedLyrics) : parseTimedLyrics(rawLyrics);

    // Better Lyrics documents Kugou as its broader-coverage, line-synced fallback.
    if (!parsed.timedLines.length) {
      try {
        payload = await this.fetchJson(`${this.baseUrl}/kugou/getLyrics?${params}`, options);
        rawLyrics = String(payload?.lyrics || "").trim();
        syncedLyrics = "";
        parsed = parseTimedLyrics(rawLyrics);
      } catch (error) {
        if (error.name === "AbortError") throw error;
        if (primaryError) throw primaryError;
        if (!rawLyrics && !primaryPlainLyrics) throw error;
      }
    }
    const lyrics =
      parsed.timedLines.map((line) => line.text).join("\n") ||
      String(payload?.plainLyrics || primaryPlainLyrics).trim();
    if (!parsed.timedLines.length && !lyrics) {
      if (primaryError) throw primaryError;
      throw new Error("Better Lyrics returned no usable lyrics for this track.");
    }
    return normalizeResult({
      ...normalized,
      plainLyrics: lyrics,
      syncedLyrics: syncedLyrics || rawLyrics,
      timedLines: parsed.timedLines,
      timedWords: parsed.timedWords,
      duration: hasDuration(payload?.duration) ? Number(payload.duration) : normalized.duration,
      sourceUrl: "https://betterlyrics.org/",
      providerId: this.id,
      providerName: this.displayName,
      attribution: { label: "Lyrics from Better Lyrics", url: "https://betterlyrics.org/" },
    });
  }

  async fetchJson(url, { signal } = {}) {
    const retryAfterMs = readRetryAfter(this.id);
    if (retryAfterMs > 0) throw rateLimitError(this.displayName, retryAfterMs);
    const request = createRequestSignal(this.timeoutMs, signal);
    try {
      const headers = { Accept: "application/json" };
      if (this.apiKey) headers["X-API-Key"] = this.apiKey;
      const response = await this.fetchImpl(url, { headers, signal: request.signal });
      if (!response?.ok) {
        const detail = await safeText(response);
        if (/api key/i.test(detail)) {
          const error = new Error(
            "Better Lyrics has no cached match for this metadata. Uncached requests need an API key; new keys are currently unavailable.",
          );
          error.status = response?.status;
          throw error;
        }
        if (response?.status === 429 || response?.status === 503) {
          const requestedDelay = parseRetryAfter(response?.headers?.get?.("Retry-After")) || 60000;
          const delayWithJitter = requestedDelay + Math.random() * requestedDelay * 0.3;
          saveRetryAfter(this.id, Date.now() + delayWithJitter);
          throw rateLimitError(this.displayName, delayWithJitter, response?.status);
        }
        throw httpError(response?.status);
      }
      clearRetryAfter(this.id);
      return await response.json();
    } finally {
      request.cleanup();
    }
  }
}

/** Read-only integration with Clash Projects' Lastwave Lyrics API. */
export class LastWaveLyricsProvider extends OnlineLyricsProvider {
  constructor({
    fetchImpl = globalThis.fetch,
    baseUrl = "https://clashgram.org",
    appName = "LyricSync",
    appVersion = "0.3.0",
    appUrl = "https://github.com/ACE4AKSHAY/TimeStamper",
    timeoutMs = 12000,
  } = {}) {
    super({ id: "lastwave-lyrics", displayName: "Lastwave Lyrics" });
    if (typeof fetchImpl !== "function") throw new Error("Online lyric search requires a fetch implementation.");
    this.fetchImpl = fetchImpl;
    this.baseUrl = baseUrl.replace(/\/$/u, "");
    this.clientId = `${String(appName || "LyricSync").trim()}/${String(appVersion || "0.3.0").trim()} (${String(appUrl || "").trim()})`;
    this.timeoutMs = normalizeTimeout(timeoutMs);
  }

  async search(query, _context = {}, options = {}) {
    const text = String(query || "").trim();
    if (!text) throw new Error("Enter a song title or artist before searching.");
    const params = new URLSearchParams({ q: text, limit: "20", offset: "0" });
    const payload = await this.fetchJson(`${this.baseUrl}/v1/search?${params}`, options);
    const matches = Array.isArray(payload?.results) ? payload.results : [];
    return matches
      .map((match) => {
        const duration = hasDuration(match.durationMs) ? Number(match.durationMs) / 1000 : null;
        return normalizeResult({
          id: match.id ?? null,
          title: match.title,
          artist: match.artist,
          album: match.album,
          duration,
          timingLevel: match.syncType === "word" ? "word" : "line",
          resultKind: "metadata",
          sourceUrl: `${this.baseUrl}/`,
          providerId: this.id,
          providerName: this.displayName,
          attribution: { label: "Lyrics from Lastwave Lyrics", url: this.baseUrl },
        });
      })
      .filter((result) => result.title || result.artist);
  }

  async fetchLyrics(result, options = {}) {
    const normalized = normalizeResult(result);
    if (normalized.timedLines.length) return normalized;
    if (!normalized.title || !normalized.artist) {
      throw new Error("Lastwave Lyrics needs both a song title and artist to fetch the selected match.");
    }
    const params = new URLSearchParams({ title: normalized.title, artist: normalized.artist });
    if (normalized.album) params.set("album", normalized.album);
    if (Number.isFinite(normalized.duration) && normalized.duration > 0) {
      params.set("duration", String(normalized.duration));
    }
    const payload = await this.fetchJson(`${this.baseUrl}/v1/lyrics?${params}`, options);
    const timedLines = Array.isArray(payload?.lines) ? payload.lines.map(normalizeLastWaveLine).filter(Boolean) : [];
    if (!timedLines.length) throw new Error("Lastwave Lyrics returned no usable timed lines for this track.");
    return normalizeResult({
      ...normalized,
      id: payload.id ?? normalized.id,
      title: payload.title || normalized.title,
      artist: payload.artist || normalized.artist,
      album: payload.album || normalized.album,
      duration: hasDuration(payload.durationMs) ? Number(payload.durationMs) / 1000 : normalized.duration,
      plainLyrics: timedLines.map((line) => line.text).join("\n"),
      syncedLyrics: timedLinesToLrc(timedLines),
      timedLines,
      timedWords: timedLines.flatMap((line) => line.words || []),
      timingLevel: payload.syncType === "word" ? "word" : "line",
      resultKind: "timed",
      sourceUrl: `${this.baseUrl}/`,
      providerId: this.id,
      providerName: this.displayName,
      attribution: { label: "Lyrics from Lastwave Lyrics", url: this.baseUrl },
    });
  }

  async fetchJson(url, { signal } = {}) {
    const retryAfterMs = readRetryAfter(this.id);
    if (retryAfterMs > 0) throw rateLimitError(this.displayName, retryAfterMs);
    const request = createRequestSignal(this.timeoutMs, signal);
    try {
      const response = await this.fetchImpl(url, {
        headers: { Accept: "application/json", "X-Client-ID": this.clientId },
        signal: request.signal,
      });
      if (!response?.ok) {
        if (response?.status === 429 || response?.status === 503) {
          const requestedDelay = parseRetryAfter(response?.headers?.get?.("Retry-After")) || 60000;
          const delayWithJitter = requestedDelay + Math.random() * requestedDelay * 0.3;
          saveRetryAfter(this.id, Date.now() + delayWithJitter);
          throw rateLimitError(this.displayName, delayWithJitter, response?.status);
        }
        throw httpError(response?.status);
      }
      clearRetryAfter(this.id);
      return await response.json();
    } finally {
      request.cleanup();
    }
  }
}

function normalizeLastWaveLine(line) {
  const startTime = millisecondsToSeconds(line?.start);
  if (startTime === null || !String(line?.text || "").trim()) return null;
  const words = Array.isArray(line.words)
    ? line.words
        .map((word) => ({
          text: String(word?.text || ""),
          startTime: millisecondsToSeconds(word?.start),
          endTime: millisecondsToSeconds(word?.end),
        }))
        .filter((word) => word.text && word.startTime !== null)
    : [];
  return {
    text: String(line.text).trim(),
    startTime,
    endTime: millisecondsToSeconds(line.end),
    words,
    isBg: line.isBg,
    vocalist: line.vocalist,
    romanized: line.romanized,
  };
}

function millisecondsToSeconds(value) {
  if (value === null || value === undefined || value === "") return null;
  const milliseconds = Number(value);
  return Number.isFinite(milliseconds) ? milliseconds / 1000 : null;
}

/** Search-link provider: opens sources that do not offer a safe public lyrics API. */
export class WebLyricsSearchProvider extends OnlineLyricsProvider {
  constructor() {
    super({ id: "web-search", displayName: "Web lyric sources" });
  }

  async search(query) {
    const text = String(query || "").trim();
    if (!text) return [];
    const encoded = encodeURIComponent(text);
    return [
      ["Genius", `https://genius.com/search?q=${encoded}`],
      ["Musixmatch", `https://www.musixmatch.com/search/${encoded}`],
      ["Lyrics.com", `https://www.lyrics.com/serp.php?st=${encoded}&qtype=2`],
      ["Google lyrics search", `https://www.google.com/search?q=${encoded}+lyrics`],
      ["lrc.red", `https://lrc.red/?q=${encoded}`],
      ["Apple Music", `https://music.apple.com/us/search?term=${encoded}`],
      ["YouTube captions", `https://www.youtube.com/results?search_query=${encoded}`],
    ].map(([name, sourceUrl]) => ({
      id: `${this.id}-${name.toLowerCase().replace(/\s+/gu, "-")}`,
      title: `Search ${name}`,
      artist: text,
      album: "",
      duration: null,
      plainLyrics: "",
      syncedLyrics: "",
      sourceUrl,
      providerId: this.id,
      providerName: name,
      resultKind: "link",
    }));
  }

  async fetchLyrics(result) {
    return normalizeResult(result);
  }
}

export function normalizeResult(result = {}) {
  const syncedLyrics =
    typeof result.syncedLyrics === "string" ? result.syncedLyrics : typeof result.lrc === "string" ? result.lrc : "";
  const plainLyrics =
    typeof result.plainLyrics === "string"
      ? result.plainLyrics
      : typeof result.lyrics === "string"
        ? result.lyrics
        : "";
  const hasExplicitTiming = Array.isArray(result.timedLines) || Array.isArray(result.timedWords);
  const parsedTiming = hasExplicitTiming
    ? { timedLines: result.timedLines || [], timedWords: result.timedWords || [] }
    : parseTimedLyrics(syncedLyrics);
  return {
    id: result.id ?? null,
    title: String(result.trackName ?? result.title ?? "").trim(),
    artist: String(result.artistName ?? result.artist ?? "").trim(),
    album: String(result.albumName ?? result.album ?? "").trim(),
    duration: hasDuration(result.duration) ? Number(result.duration) : null,
    plainLyrics,
    syncedLyrics,
    timedLines: parsedTiming.timedLines,
    timedWords: parsedTiming.timedWords,
    sourceUrl:
      typeof result.url === "string" ? result.url : typeof result.sourceUrl === "string" ? result.sourceUrl : "",
    providerId: result.providerId || "lrclib",
    providerName: result.providerName || "LRCLIB",
    attribution:
      result.attribution && typeof result.attribution.url === "string"
        ? { label: String(result.attribution.label || result.providerName || "Source"), url: result.attribution.url }
        : null,
    timingLevel: hasExplicitTiming
      ? timingLevel({ timedLines: parsedTiming.timedLines, timedWords: parsedTiming.timedWords })
      : result.timingLevel ||
        timingLevel({
          ...result,
          syncedLyrics,
          plainLyrics,
          timedLines: parsedTiming.timedLines,
          timedWords: parsedTiming.timedWords,
        }),
    resultKind: result.resultKind || (syncedLyrics ? "timed" : plainLyrics ? "plain" : "unknown"),
  };
}

export function createDefaultOnlineProvider(options) {
  return new LrcLibProvider(options);
}

export function createOnlineProviders(options = {}) {
  const { lrcLib, lyricsOvh, lrcRed, betterLyrics, lastWave = {}, ...shared } = options;
  const providers = [
    new LrcLibProvider({ ...shared, ...(lrcLib || {}) }),
    new LyricsOvhProvider({ ...shared, ...(lyricsOvh || {}) }),
    new LrcRedProvider({ ...shared, ...(lrcRed || {}) }),
    new BetterLyricsProvider({ ...shared, ...(betterLyrics || {}) }),
  ];
  if (lastWave !== false) providers.push(new LastWaveLyricsProvider({ ...shared, ...lastWave }));
  providers.push(new WebLyricsSearchProvider());
  return providers;
}

export function selectOnlineProviders(providers, enabledSources = {}) {
  return providers.filter((provider) => enabledSources[provider.id] !== false && provider.isConfigured !== false);
}

export function parseArtistTitle(query, context = {}) {
  const text = String(query || "").trim();
  const parts = text
    .split(/\s+[-|]\s+/u)
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length >= 2) return { artist: parts[0], title: parts.slice(1).join(" - ") };
  const artist = String(context.artist || "").trim();
  const contextTitle = String(context.title || "").trim();
  const defaultQuery = [artist, contextTitle].filter(Boolean).join(" - ");
  return {
    artist,
    title: text && text !== defaultQuery ? text : contextTitle || text,
  };
}

function hasDuration(value) {
  return value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value));
}

function betterLyricsParams(result) {
  return new URLSearchParams({
    s: result.title,
    a: result.artist,
    al: result.album,
    d: String(Math.max(0, Math.round(result.duration || 0))),
  });
}

function httpError(status) {
  const error = new Error(`Online lyric service returned ${status || "an error"}.`);
  error.status = status;
  return error;
}

function rateLimitError(providerName, delayMs, status = 429) {
  const seconds = Math.max(1, Math.ceil(delayMs / 1000));
  const error = new Error(`${providerName} asked LyricSync to wait about ${seconds} second(s) before retrying.`);
  error.name = "RateLimitError";
  error.status = status;
  error.retryAfterMs = delayMs;
  return error;
}

function parseRetryAfter(value) {
  if (!value) return 0;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? Math.max(0, timestamp - Date.now()) : 0;
}

function retryAfterStorageKey(providerId) {
  return `lyricsync.online.retry-after.${providerId}`;
}

function readRetryAfter(providerId) {
  try {
    const deadline = Number(globalThis.localStorage?.getItem(retryAfterStorageKey(providerId)) || 0);
    if (deadline > Date.now()) return deadline - Date.now();
    clearRetryAfter(providerId);
  } catch {
    return 0;
  }
  return 0;
}

function saveRetryAfter(providerId, deadline) {
  try {
    globalThis.localStorage?.setItem(retryAfterStorageKey(providerId), String(deadline));
  } catch {
    /* Local storage can be unavailable in private browsing. */
  }
}

function clearRetryAfter(providerId) {
  try {
    globalThis.localStorage?.removeItem(retryAfterStorageKey(providerId));
  } catch {
    /* Local storage can be unavailable in private browsing. */
  }
}

function looksLikeTtml(value) {
  return /^\s*(?:<\?xml[\s\S]*?\?>\s*)?<tt\b/iu.test(String(value || ""));
}

function normalizeTimeout(value) {
  return Math.max(100, Number.isFinite(Number(value)) ? Number(value) : 12000);
}

function createRequestSignal(timeoutMs, parentSignal) {
  const controller = new AbortController();
  const onParentAbort = () => controller.abort(parentSignal.reason || abortError("Online search cancelled."));
  if (parentSignal?.aborted) onParentAbort();
  else parentSignal?.addEventListener("abort", onParentAbort, { once: true });
  const timer = setTimeout(
    () => controller.abort(abortError(`Online search timed out after ${timeoutMs} ms.`, "TimeoutError")),
    timeoutMs,
  );
  return {
    signal: controller.signal,
    cleanup() {
      clearTimeout(timer);
      parentSignal?.removeEventListener("abort", onParentAbort);
    },
  };
}

function abortError(message, name = "AbortError") {
  const error = new Error(message);
  error.name = name;
  return error;
}

async function safeText(response) {
  try {
    return typeof response?.text === "function" ? await response.text() : "";
  } catch {
    return "";
  }
}
