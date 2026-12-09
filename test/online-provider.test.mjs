import test from "node:test";
import assert from "node:assert/strict";
import {
  LrcLibProvider,
  LrcRedProvider,
  LastWaveLyricsProvider,
  LyricsOvhProvider,
  WebLyricsSearchProvider,
  canUseOnlineSearch,
  createOnlineProviders,
  normalizeResult,
  parseArtistTitle,
  selectOnlineProviders,
} from "../src/online/online-provider.js";

function fakeFetch(payload, options = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    if (options.error) throw new Error(options.error);
    return { ok: options.ok ?? true, status: options.status ?? 200, json: async () => payload };
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

test("normalizes LRCLIB result fields without changing Unicode lyrics", () => {
  const result = normalizeResult({ trackName: "ఊహలు", artistName: "Artist", syncedLyrics: "[00:01.00]పాట" });
  assert.equal(result.title, "ఊహలు");
  assert.equal(result.syncedLyrics, "[00:01.00]పాట");
  assert.equal(result.timingLevel, "line");
  assert.deepEqual(result.timedLines[0], { text: "పాట", startTime: 1, endTime: null, words: [] });
});

test("LRCLIB provider searches and fetches using injected transport", async () => {
  const fetchImpl = fakeFetch([{ id: 4, trackName: "Song", artistName: "Singer", syncedLyrics: "[00:01.00]line" }]);
  const provider = new LrcLibProvider({ fetchImpl, baseUrl: "https://example.test/api/" });
  const results = await provider.search("Song Singer");
  assert.equal(results[0].title, "Song");
  assert.match(fetchImpl.calls[0].url, /\/search\?q=Song%20Singer/u);
  assert.equal((await provider.fetchLyrics(results[0])).syncedLyrics, "[00:01.00]line");
});

test("LRCLIB provider reports HTTP failures and offline search stays opt-in", async () => {
  globalThis.localStorage?.removeItem("lyricsync.online.retry-after.lrclib");
  const provider = new LrcLibProvider({ fetchImpl: fakeFetch({}, { ok: false, status: 503 }) });
  await assert.rejects(
    () => provider.search("Song"),
    (error) => error.status === 503 && /wait about/u.test(error.message),
  );
  assert.equal(canUseOnlineSearch({ onlineSearchEnabled: false }), false);
  globalThis.localStorage?.removeItem("lyricsync.online.retry-after.lrclib");
});

test("lyrics.ovh provider returns plain copyable lyrics for artist-title context", async () => {
  const fetchImpl = fakeFetch({ lyrics: "line one\nline two" });
  const provider = new LyricsOvhProvider({ fetchImpl, baseUrl: "https://example.test" });
  const results = await provider.search("Singer - Song", { artist: "Singer", title: "Song" });
  assert.equal(results[0].resultKind, "plain");
  assert.equal(results[0].plainLyrics, "line one\nline two");
  assert.match(fetchImpl.calls[0].url, /\/v1\/Singer\/Song/u);
});

test("web source provider returns labeled manual-copy links without scraping", async () => {
  const results = await new WebLyricsSearchProvider().search("Singer - Song");
  assert.equal(results.length, 7);
  assert.ok(results.every((result) => result.resultKind === "link" && result.sourceUrl.startsWith("https://")));
});

test("online provider registry and artist-title parsing expose all source classes", () => {
  assert.deepEqual(parseArtistTitle("Singer - Song"), { artist: "Singer", title: "Song" });
  const providers = createOnlineProviders({
    fetchImpl: fakeFetch([]),
    lrcLib: { baseUrl: "https://lrc.test/api" },
    lyricsOvh: { baseUrl: "https://plain.test" },
    lrcRed: { contact: "me@example.test" },
  });
  assert.deepEqual(
    providers.map((provider) => provider.id),
    ["lrclib", "lyrics-ovh", "lrc-red", "better-lyrics", "lastwave-lyrics", "web-search"],
  );
  assert.equal(providers[0].baseUrl, "https://lrc.test/api");
  assert.equal(providers[1].baseUrl, "https://plain.test");
});

test("source selection disables only explicitly disabled providers", () => {
  const providers = createOnlineProviders({ fetchImpl: fakeFetch([]) });
  assert.deepEqual(
    selectOnlineProviders(providers, { "lyrics-ovh": false }).map((provider) => provider.id),
    ["lrclib", "better-lyrics", "lastwave-lyrics", "web-search"],
  );
  assert.deepEqual(
    selectOnlineProviders(providers, {}).map((provider) => provider.id),
    ["lrclib", "lyrics-ovh", "better-lyrics", "lastwave-lyrics", "web-search"],
  );
  assert.deepEqual(
    createOnlineProviders({ lastWave: false }).map((provider) => provider.id),
    ["lrclib", "lyrics-ovh", "lrc-red", "better-lyrics", "web-search"],
  );
});

test("lrc.red stays unavailable until the client identifies itself with a contact", async () => {
  const unconfigured = new LrcRedProvider({ fetchImpl: fakeFetch([]) });
  assert.equal(unconfigured.isConfigured, false);
  await assert.rejects(() => unconfigured.search("Song"), /contact email/u);

  const configured = new LrcRedProvider({ fetchImpl: fakeFetch([]), contact: "me@example.test" });
  assert.equal(configured.isConfigured, true);
  assert.match(configured.userAgent, /me@example\.test/u);
});

test("lrc.red search returns ISRC hits and fetching prefers word-timed TTML", async () => {
  const ttml =
    '<tt xmlns="http://www.w3.org/ns/ttml"><body><div><p begin="0.000" end="2.906">' +
    '<span begin="0.000" end="0.458">Is</span> <span begin="0.458" end="0.806">this</span>' +
    "</p></div></body></tt>";
  const fetchImpl = async (url) => {
    if (url.includes("search.json")) {
      const payload = { hits: [{ isrc: "GBUM71029604", title: "Song", artist: "Singer", duration: 356.52 }] };
      return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) };
    }
    return { ok: true, status: 200, json: async () => ({}), text: async () => ttml };
  };
  const provider = new LrcRedProvider({ fetchImpl, contact: "me@example.test" });
  const results = await provider.search("Song");
  assert.equal(results[0].id, "GBUM71029604");
  assert.equal(results[0].attribution.url, "https://lrc.red");

  const fetched = await provider.fetchLyrics(results[0]);
  assert.equal(fetched.timingLevel, "word");
  assert.equal(fetched.timedLines[0].text, "Is this");
  assert.equal(fetched.timedWords.length, 2);
  assert.equal(fetched.timedWords[1].startTime, 0.458);
});

test("Lastwave search fetch preserves word timing and identifies the client", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    const payload = String(url).includes("/v1/search?")
      ? {
          results: [
            {
              id: "track-7",
              title: "Song",
              artist: "Singer",
              album: "Album",
              durationMs: 5000,
              syncType: "word",
              source: "catalog",
            },
          ],
        }
      : {
          id: "track-7",
          title: "Song",
          artist: "Singer",
          album: "Album",
          durationMs: 5000,
          syncType: "word",
          lines: [
            {
              start: 1200,
              end: 2800,
              text: "నమస్కారం दुनिया",
              words: [
                { start: 1200, end: 1900, text: "నమస్కారం" },
                { start: 2050, end: 2800, text: "दुनिया" },
              ],
            },
          ],
        };
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => payload };
  };
  const provider = new LastWaveLyricsProvider({ fetchImpl });
  const [match] = await provider.search("Singer - Song");
  const result = await provider.fetchLyrics(match);

  assert.equal(match.resultKind, "metadata");
  assert.equal(result.timingLevel, "word");
  assert.equal(result.duration, 5);
  assert.equal(result.timedLines[0].text, "నమస్కారం दुनिया");
  assert.equal(result.timedLines[0].words[1].startTime, 2.05);
  assert.equal(result.syncedLyrics, "[00:01.200]నమస్కారం दुनिया");
  assert.match(calls[0].url, /\/v1\/search\?q=Singer\+-\+Song/u);
  assert.match(calls[1].url, /\/v1\/lyrics\?/u);
  assert.match(calls[0].init.headers["X-Client-ID"], /LyricSync\/0\.3\.0/u);
  assert.equal(result.attribution.url, "https://clashgram.org");
});

test("LRCLIB forwards cancellation and enforces a bounded request timeout", async () => {
  let observedSignal;
  const fetchImpl = async (_url, init) => {
    observedSignal = init.signal;
    return new Promise((resolve, reject) => {
      init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true });
    });
  };
  const provider = new LrcLibProvider({ fetchImpl, timeoutMs: 100 });
  await assert.rejects(
    () => provider.search("Song"),
    (error) => error.name === "TimeoutError",
  );
  assert.equal(observedSignal.aborted, true);

  const parent = new AbortController();
  const cancelProvider = new LrcLibProvider({ fetchImpl, timeoutMs: 1000 });
  const pending = cancelProvider.search("Song", {}, { signal: parent.signal });
  parent.abort();
  await assert.rejects(
    () => pending,
    (error) => error.name === "AbortError",
  );
});
