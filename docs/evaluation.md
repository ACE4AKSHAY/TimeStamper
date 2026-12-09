# Evaluation workflow

`npm run evaluate` runs a deterministic synthetic regression corpus and writes:

- `benchmarks/results/evaluation.json`
- `benchmarks/results/evaluation.md`

The synthetic corpus checks that registered engines produce finite line starts,
that `auto-form` is included, and that metrics/diagnostics are serializable. It
does not represent real-song accuracy and must not be used as an accuracy claim.

For real evaluation, use one directory per verified case:

```text
benchmarks/private/verified-cases/
  case-name/
    audio.wav
    lyrics.lrc
    reference.json
```

`reference.json` must contain `verified: true` (or an equivalent explicit
verification field) and a monotonic `startTimes` array with one entry per lyric
line. The audio and lyric files remain local; only metadata and metrics should
be written to generated output.

## Public corpus

One public dataset is selected and checked: **JamendoLyrics MultiLang**
(revision `de188c96`), fetched by `npm run fetch-jamendolyrics`. Each song
carries its own Creative Commons licence, the annotations are MIT licensed, and
the audio stays on the local disk and is excluded from Git. The licence
review and the rejected alternatives are recorded in `research/datasets.md`.

The corpus uses the same case layout as above, so the same harness scores it:

```powershell
npm run build-verified-manifest research/corpora/jamendolyrics benchmarks/private/jamendolyrics-manifest.json
npm run evaluate-real research/corpora/jamendolyrics benchmarks/private/jamendolyrics-evaluation.json
npm run report-e0-baseline benchmarks/private/jamendolyrics-evaluation.json benchmarks/private/jamendolyrics-manifest.json docs/jamendolyrics-baseline.md
```

The word-timing stage is measured separately, because it runs after an
alignment has already placed each line: `npm run experiment-word-timing`,
documented in `benchmarks/WORD_TIMING_EXPERIMENT.md`.

Triage is measured separately too, because it asks a different question — not
how accurate the placement is, but whether the error can be localised to the
lines that need a human:

```powershell
npm run experiment-abstention benchmarks/private/jamendolyrics-evaluation.json benchmarks/private/jamendolyrics-manifest.json benchmarks/private/abstention-analysis.json
npm run experiment-shift-triage benchmarks/private/jamendolyrics-evaluation.json benchmarks/private/jamendolyrics-manifest.json benchmarks/private/shift-triage-analysis.json
```

Both are documented in `benchmarks/ABSTENTION_TRIAGE_EXPERIMENT.md`. The
result is a negative one, and it is the reason per-line abstention is not
shipped on the current confidence values.

Any further dataset must be checked for licence and access terms before use,
and a published result must state the exact dataset version, split, unit,
metric and licence condition.
