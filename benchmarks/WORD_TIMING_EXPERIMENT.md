# Experiment 35 — Word-timing interpolation on real songs (E0)

## Question

`src/word-timing.js` spreads the words of a lyric line across the line's time
span so an exported file can carry per-word timestamps. Until now that
allocation had only ever been checked on synthetic fixtures. Is the shipped
grapheme-weighted split actually the right way to spend a line's duration
across its words, and does it hold across languages?

## What this does and does not measure

This experiment measures **only the intra-line word split**. The line's start
and end are taken from the reference annotation and handed to the allocator
unchanged, so the line-level alignment quality is *not* measured here — the
alignment engines are not involved at all.

That is deliberate. The word timings are a second-stage feature that runs
after an alignment has already decided where each line sits. Scoring it
against perfect line boundaries isolates the part of the problem this
experiment is about, and keeps the two stages from hiding each other's
errors.

Consequence: the numbers below are **not** an alignment accuracy claim. A
user's exported file is only as good as the line timings the alignment
produced, which `docs/e0-baseline.md` measures separately.

## Method

Three allocations of a line's span `[start, end]` across its tokens are
compared:

| Allocation | Rule | Rationale |
| --- | --- | --- |
| `grapheme` | Each token gets a share proportional to its grapheme count. | The shipped behaviour in `interpolateWordTimings`. |
| `equal` | Every token gets the same share of the line. | The naive baseline: assumes words are sung at the same rate. |
| `syllable` | Each token gets a share proportional to an estimated syllable count. | Sings closer to the quantity that actually occupies time. |

Tokens come from `tokenizeWords` (`Intl.Segmenter` word granularity, Unicode
safe). The reference word list is re-tokenized with the same tokenizer, so
both sides are measured on identical tokens and no line is dropped for a
mismatch.

The syllable estimator counts vowel groups and includes the accented vowels of
French, German and Spanish (`ä ö ü ë é è á à í ì ó ò ú ù â ê î ô û ñ`). A
Latin-only vowel set undercounts German and French badly and would have made
the syllable baseline look weaker than it is.

## Corpus

JamendoLyrics MultiLang, revision `de188c96`, fetched by
`scripts/fetch-jamendolyrics.mjs`:

| Property | Value |
| --- | ---: |
| Songs | 79 |
| Lyric lines | 3,383 |
| Annotated word timings | 21,580 |
| Lines skipped for token mismatch | 0 |
| Languages | English 20, German 20, Spanish 20, French 19 |

The reference timings are the dataset's own manual word-level annotations.
Every song carries its own Creative Commons licence; the audio stays on the
local disk and is not redistributed.

## Result

Pooled over all 21,580 words. Tolerance is 0.30 s, the same convention used
by the MIREX onset tolerance and by `docs/e0-baseline.md`.

| Allocation | MedAE (s) | MAE (s) | RMSE (s) | Within 0.25 s | Within 0.30 s | Within 0.50 s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `grapheme` (shipped) | 0.129 | 0.234 | 0.399 | 69.2% | 74.8% | 87.0% |
| `equal` | 0.185 | 0.290 | 0.465 | 59.5% | 65.7% | 82.3% |
| `syllable` | 0.131 | 0.233 | 0.394 | 69.4% | 74.9% | 86.9% |

### Per language

| Language | Songs | Words | `grapheme` MedAE | `grapheme` within 0.30 s | `equal` within 0.30 s | `syllable` within 0.30 s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| German | 20 | 5,157 | 0.109 | 77.4% | 65.6% | 76.8% |
| English | 20 | 5,693 | 0.162 | 68.7% | 65.0% | 69.0% |
| Spanish | 20 | 5,269 | 0.122 | 76.8% | 63.5% | 76.7% |
| French | 19 | 5,461 | 0.133 | 76.7% | 68.7% | 77.5% |

### Where the error sits inside a line

| Word position in line | Words measured | Mean error (s) |
| --- | ---: | ---: |
| 1st | 3,383 | 0.000 |
| 2nd | 3,332 | 0.176 |
| 3rd | 3,206 | 0.258 |
| 4th | 2,938 | 0.296 |
| 5th | 2,427 | 0.322 |
| 6th | 1,888 | 0.334 |
| 7th | 1,408 | 0.328 |
| 8th | 974 | 0.323 |
| 9th | 653 | 0.307 |
| 10th and later | 1,371 | 0.278 |

The first word of every line is exact by construction, because the allocator
anchors it at the line start. The error then grows with position and
**saturates around 0.30 s** from the fourth word onward; the mean error of the
last word in a line is 0.297 s.

### Why English behaves differently

The English gap is systematic, not a few bad songs: the median song's MedAE is
0.188 s for English against 0.126 s for Spanish, 0.137 s for German and 0.142 s
for French, and the English distribution is shifted rather than skewed by
outliers.

| Language | Median song MedAE (s) | Best (s) | Worst (s) | Mean syllables per grapheme | Relative spread of that ratio |
| --- | ---: | ---: | ---: | ---: | ---: |
| German | 0.137 | 0.035 | 0.542 | 0.324 | 0.280 |
| English | 0.188 | 0.051 | 0.511 | 0.394 | 0.445 |
| Spanish | 0.126 | 0.053 | 0.366 | 0.455 | 0.322 |
| French | 0.142 | 0.066 | 0.354 | 0.382 | 0.335 |

The "relative spread" column is the coefficient of variation of
syllables-per-grapheme: how inconsistently a token's written length predicts
how many syllables it has. English has the least consistent orthography of the
four by a wide margin (0.445 against 0.280 for German), and it is the language
where weighting by grapheme count buys the least over an equal split (+3.7
points against +11.8 in German, +13.3 in Spanish and +8.0 in French).

That is the mechanism. Written length is a usable proxy for sung length only
when the two are in a consistent ratio, and English — with its short function
words alongside long polysyllabic ones — breaks that consistency. It also
explains the one place where the syllable estimator overtakes grapheme:
English (69.0% against 68.7%) and French (77.5% against 76.7%), the two
languages where counting syllables tracks sung duration more closely.

## Findings

**1. The shipped grapheme split stays, and no change to `src/word-timing.js`
is justified.** Grapheme counting wins on MedAE (0.129 s) and within 0.50 s
(87.0%); syllable counting edges it on MAE (0.233 against 0.234), RMSE (0.394
against 0.399), within 0.25 s (69.4% against 69.2%) and within 0.30 s (74.9%
against 74.8%). Those margins are 0.001 s and 0.2 percentage points, so the two
are tied. Both beat the equal split by a wide margin (74.8% against 65.7%
within 0.30 s).

**2. Weighting at all matters far more than which weighting is used.** Grapheme
counting and syllable counting are effectively tied (74.8% and 74.9% within
0.30 s; MedAE 0.129 s and 0.131 s), while splitting a line into equal slices
loses nine points. The project should spend effort on *whether* a line is
weighted, not on tuning the weight function — and the syllable estimator buys
nothing for that, because it only works on Latin script.

**3. The error saturates instead of growing without bound.** If the
allocation were simply wrong in shape, the error would keep accumulating with
position. It stops at roughly 0.30 s. The line's total span is correct by
construction here, so what is imperfect is the *per-word weighting* inside a
correctly placed span: the split is broadly right and locally imprecise, by
around a third of a second. That is a much more tractable problem than the
line-level misalignment documented in `docs/e0-baseline.md`, and it is the
stage where the remaining headroom lives.

**4. The language sensitivity is a warning, not a refutation.** The corpus
contains no Indic material, so it can neither confirm nor refute the grapheme
approach where the project actually needs it. For Devanagari, Telugu and Tamil
the meaningful unit is the *akshara*, and grapheme count is already an
approximation of akshara count; the vowel-group heuristic used here does not
transfer at all. Keeping grapheme weighting is the safer default for the
project's stated priority, and this experiment gives no evidence to change it.

## Limitations

- The line boundaries are given, so nothing here measures the alignment
  engines. The two stages have separate, additive errors.
- The reference word timings come from one annotator per song, and the
  dataset's line timings are generated from those word annotations. The
  human noise floor is unmeasured.
- Only four Latin-script European languages are covered. No Indic, Chinese,
  Korean, Arabic or Japanese material is included.
- The syllable estimator is a vowel-group count on Latin text. It is a
  comparison point, not a candidate implementation.
- The within-line error saturates at ~0.30 s partly because the span is
  anchored at both ends. A future allocator that had to predict the span too
  would be measured differently.

## Running it

```powershell
npm run experiment-word-timing
```

Requires the fetched corpus at `research/corpora/jamendolyrics`. The script
reads only the JSON annotations — no audio is decoded — and writes
`benchmarks/private/word-timing-experiment.json`.
