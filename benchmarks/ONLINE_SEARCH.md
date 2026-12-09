# Optional online lyrics search

The provider-neutral normalization, concurrent fan-out, result ranking,
recording-version checks, enhanced-LRC parsing and non-destructive offset are
documented in [`../docs/online-sources.md`](../docs/online-sources.md).

## User workflow

1. Work offline normally: import audio, paste/import TXT or LRC, edit the
   timeline, and export. No online code is needed for this path.
2. If a source lyric file is missing, open Settings and enable **optional
   online lyrics search**.
3. Enter `Artist - Song title` when possible. Search selected providers in
   parallel, compare their ranked result cards, then choose one to import.
   Metadata-only matches are fetched after selection. Timed LRC and TTML are
   converted to editable line-timed rows; plain lyrics become untimed rows and
   remain copyable.
4. Review the imported text and timestamps before export. A service result is
   a convenience source, not ground truth. Word/syllable detail is used to
   estimate line starts but is not currently displayed as karaoke highlighting.

The Settings dialog also exposes individual source switches. The main online
search switch must be enabled first; disabling a source prevents requests to
that source while leaving the others available.

## Privacy and failure behavior

- The default is disabled and remains offline-first.
- When enabled, track metadata is sent to selected public providers: the typed
  query and, where a provider uses them, artist, title, album and duration.
  lrc.red and Lastwave Lyrics also receive the app identification value
  required by their APIs. Lastwave Lyrics results include visible credit; the
  API README says the lyric text remains copyrighted by its owners.
  Audio, waveform data, project files and existing local lyrics are never
  uploaded.
- Offline mode, blocked requests, empty results and HTTP errors produce a
  visible warning while leaving the local project unchanged. Provider `429`/
  `503` deadlines are saved locally so the app will not retry before
  `Retry-After` expires. For sources that hide this header from browser code,
  LyricSync uses a conservative 60-second local cooldown.
- Automatic providers: LRCLIB, lrc.red, Better Lyrics, Lastwave Lyrics, and
  lyrics.ovh. Search
  links open Genius, Musixmatch, Lyrics.com, Google, Apple Music and YouTube
  for the user to inspect and copy manually; the app does not scrape those
  sites.
- Network requests have a bounded timeout and accept cancellation from the
  **Cancel search** button. A failed provider does not stop the other selected
  sources.
- Search results and fetched lyric payloads are cached locally for seven days
  per provider and track context. Use **Clear cached online results** in Settings to
  remove them; the cache contains no audio or waveform data.
- When a result is imported, the project records its provider, result type,
  source URL, attribution, query context and retrieval time beside the lyric
  source. Attribution is linked in the editor and written into exported LRC
  metadata when the provider requires it.
- If provider word timings are present, LyricSync keeps them with the project
  and offers an enhanced LRC export. The regular LRC export remains line-timed.
- The provider registry is isolated in `src/online/online-provider.js`; replacing a
  source or adding another service does not change parsing, editing, alignment,
  or LRC export.

## Verification

`test/online-provider.test.mjs` uses an injected fake transport, so provider
normalization and failure handling are tested without network access.
