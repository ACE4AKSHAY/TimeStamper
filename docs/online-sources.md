# Online lyric sources and matching

LyricSync treats online lookup as an optional convenience layer. The editor,
alignment engine and LRC export continue to work without network access.

## What was incorporated from the LastWave discussion

The useful architectural ideas were reproduced independently rather than copied
from the GPL-licensed LastWave source:

- several source classes can be queried concurrently;
- every result is normalized to one internal provider-neutral shape;
- word-timed results rank above line-timed results, which rank above plain text;
- artist, title, duration and recording-version clues affect ranking;
- provider failures are isolated and slow requests can be cancelled;
- metadata-only matches can be fetched after the user chooses them;
- TTML word/syllable timings become editable line-timed LRC before import;
- source identity, attribution and match reasoning are visible before import;
- unsupported sites remain manual browser links instead of being scraped.

This is deliberately not a streaming player, account system, downloader, EQ,
social feature, or cloud library. Those features do not improve timestamp
alignment and would make the project heavier.

The source repository was identified as `Clash-Projects/LastWave-Native`
(GPL-3.0, Kotlin). Reading it confirmed the boundary this project occupies:
LastWave fetches pre-timed lyrics and never aligns audio to text itself — there
is no forced alignment, DTW or speech model anywhere in its lyric code. Every
timestamp it shows was supplied by a provider. LyricSync owns the opposite
half of the problem, which is why an online source is a complement to the
alignment engine rather than a replacement for it.

## Module map

| Module | Responsibility |
| --- | --- |
| `src/online/online-provider.js` | LRCLIB, lrc.red, Better Lyrics, Lastwave Lyrics, lyrics.ovh and safe manual search-link providers; common result normalization and source-specific fetches. |
| `src/online/ttml-parser.js` | Parses TTML into `timedLines` and `timedWords`, including the bare-decimal seconds that lrc.red publishes. |
| `src/online/lyric-normalizer.js` | Parses line-timed and enhanced/word-timed LRC into `timedLines` and `timedWords`, and converts provider timings to editable standard or enhanced LRC. |
| `src/online/lyric-matcher.js` | Scores exact metadata, timing level, duration and version markers such as live, remix, piano or instrumental. |
| `src/online/online-search.js` | Concurrent provider fan-out, per-provider cache reuse, failure isolation and ranked output. |
| `src/online/online-cache.js` | Seven-day local cache; no audio or project data is sent. |
| `src/ui/app.js` | Opt-in search UI, ranked result display, on-demand provider fetch, import/copy actions and visible source credit. |
| `src/domain.js` | Project provenance, source attribution and the per-track lyric offset field. |
| `src/lrc.js` | Applies the non-destructive offset and preserves provider credit tags when exporting LRC. |

## Result shape

Providers are normalized to fields including:

```text
title, artist, album, duration
plainLyrics, syncedLyrics
timedLines, timedWords
providerId, providerName, sourceUrl
attribution.label, attribution.url
timingLevel, score, matchReason
```

The current editor is line-oriented and does not render karaoke highlighting.
When a source has word or syllable timings, LyricSync preserves them in the
project and offers an **Export enhanced LRC** action. The regular **Export LRC**
action remains line-timed for broad player compatibility.

## Recording-version safety

Names containing `Live`, `Remix`, `Instrumental`, `Piano`, `Karaoke`, `Cover`,
`Acoustic`, `Slowed`, `Reverb`, or `Demo` are treated as clues, not proof. A
result with a conflicting version receives a lower score and the user still
must review it. An instrumental file is not considered matched merely because
the title is identical.

## Offset behavior

The **Lyric offset** field is measured in milliseconds. It changes the displayed
line positions and exported LRC timestamps without changing the imported source
line values. This is useful when a provider's timing is globally early or late.
It is not a substitute for line-by-line correction or a recording mismatch.

## Legal and reliability boundary

Only public adapters with an explicit integration are queried automatically. Browser links
for Genius, Musixmatch, Lyrics.com, Better Lyrics, lrc.red, Apple Music and
YouTube are provided for user inspection and copy/paste. LyricSync does not
bypass access controls, scrape private endpoints, or copy LastWave code. Online
results are convenience candidates, not ground truth; review them before export.

## Provider catalogue and terms

The sources below were identified by reading LastWave's provider layer and
checking each service's published terms. The right-hand column is what this
project does with them.

| Source | Endpoint shape | Published terms | Use in LyricSync |
| --- | --- | --- | --- |
| LRCLIB | `lrclib.net/api/get`, `/api/search` | Free API; identifies this client with `X-User-Agent`. On `429`/`503`, honors `Retry-After` and stores a local retry deadline | Automatic provider. Returns line-synced or plain lyrics |
| lrc.red | `lrc.red/search.json`, `lrc.red/s/{ISRC}.ttml` and `.lrc` | Free with source identification (app, link and contact) and visible credit. Browser clients use the documented `X-Client-ID` equivalent because scripts cannot set `User-Agent` | Automatic provider. Requires a contact email in Settings, fetches lyrics after selection and attaches source credit |
| Better Lyrics | `api.betterlyrics.org/getLyrics` | Free and cache-first; cached responses work without a key. Fresh upstream requests may require a key, and the service currently says it is not issuing new keys. Attribution is requested | Automatic provider. Sends title, artist, album and duration to improve cache matching, imports returned TTML, and attaches attribution |
| Lastwave Lyrics API | `clashgram.org/v1/search`, `/v1/lyrics` | Its API README says reads are free, asks clients to identify with `User-Agent` or browser `X-Client-ID`, credit Lastwave Lyrics, and respect rate limits. It also says lyrics belong to their owners; it does not grant lyric redistribution rights | Optional automatic provider, enabled in Settings. Searches metadata, fetches the chosen match, preserves line and word timing, and credits the API |
| lyrics.ovh | `api.lyrics.ovh/v1/{artist}/{title}` | Open API, MIT client | Automatic provider (existing), plain text only |
| Unison | `unison.boidu.dev/lyrics` | AGPL code, community data licence. Companies are barred from use, and attribution to Unison and the submitter is required | Not used. The licence excludes a commercial product |
| Bini / AMLL, LyricsPlus mirrors, SimpMusic, paxsenix | various | No third-party-use terms published | Not used automatically. Listed as manual links only |
| Kugou, Musixmatch web client, Spotify color-lyrics, Genius, Megalobiz | reverse-engineered or scraped endpoints | No public third-party licence; use is at the service's discretion | Manual browser links only. No automated adapter |

Two consequences are deliberate. First, a provider without a clearly usable
public integration is not queried automatically just because an endpoint can
be found; a manual browser link remains available. Second, providers with
published identification or credit requirements enforce them in code. LyricSync
reimplements the provider behavior independently and does not copy LastWave's
GPL-licensed source code.

Lastwave Lyrics supplies an additional timed-lyrics catalog and complements
LRCLIB, lrc.red and Better Lyrics. Its API is opt-in. LyricSync identifies the
client, shows source credit, limits itself to user-selected lookups and does
not mirror the catalog or submit lyrics. The API's public README says lyric
rights remain with their respective owners; it does not grant permission to
redistribute their text. Check the provider's current terms before distributing
an application that uses this source.

## What the online layer can and cannot do

A provider that returns word-timed lyrics can supply timing for tracks already
annotated by someone else. LyricSync preserves those timings in an enhanced LRC
export, while its standard LRC export uses line starts for compatibility. This
only covers tracks present in provider catalogs. When no timed entry exists,
the local alignment engine still has to solve the recording, and
`docs/e0-baseline.md` shows the current measured limits.

The two halves therefore compose rather than compete: online timing where it
exists, local alignment everywhere else, with the user always able to correct
either by hand.

## Primary references checked

- [LastWave Native](https://github.com/Clash-Projects/LastWave-native) and
  [LastWave Desktop](https://github.com/Clash-Projects/LastWave-Desktop) for
  provider switching, source fan-out and their published project scope.
- [Lastwave Lyrics API docs](https://clashgram.org/docs) and its
  [API repository README](https://github.com/Clash-Projects/LastWaveLyricsAPI)
  for lookup, identification, attribution, rate limits and copyright notice.
- [LRCLIB API documentation](https://lrclib.net/docs) for search and lookup.
- [lrc.red API conditions](https://lrc.red/api) for browser identification and
  source attribution.
- [Better Lyrics API documentation](https://docs.betterlyrics.org/) and its
  [authentication guidance](https://docs.betterlyrics.org/docs/authentication)
  for the current endpoint, metadata requirements, cache behavior and API-key
  availability.
