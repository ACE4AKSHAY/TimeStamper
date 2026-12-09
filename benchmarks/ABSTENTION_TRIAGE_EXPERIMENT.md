# Experiment 36: can any per-line signal find the lines that need a human?

Generated: 2026-11-19 by `scripts/run-abstention-analysis.mjs` and
`scripts/run-shift-triage-analysis.mjs`.

The evidence gate lists per-line abstention as the one missing capability: the
engines report a confidence and a review flag, but they still export a
timestamp for every line, so a reviewer cannot be handed only the lines that
need attention. This experiment asks whether that capability can be built on
the signals the project already has. It can not, and the reason is specific
and measured.

**Scope.** This is a triage experiment, not an alignment accuracy claim. It
does not re-measure engine accuracy; it measures whether the error can be
*localised*. The corpora, the reference timings and the metric code are the
same as the baseline report.

## The question, stated as a number

Take any signal. Cut it at some threshold. The lines on one side are the
*selected* set, the lines on the other are the *kept* set. Compare the
fraction of badly placed lines in each:

```text
lift = (wrong rate of the selected set) / (wrong rate of the kept set)
```

A lift of 1.0 means the signal carries no information: cutting there would
cost the reviewer exactly as much time as it saves. A lift below 1.0 means
the signal is actively misleading. Only a lift that stays meaningfully above
1.0 across a range of thresholds is worth shipping.

Badly placed is scored at several levels, because at the 0.30 s tolerance
almost every line on these corpora is wrong and no signal can separate
"wrong" from "very wrong".

## Signals tested

| Signal | Where it comes from | Selects the suspect set when |
| --- | --- | --- |
| `confidence` | the per-line confidence the engine itself reported | confidence is low |
| `consensusDeviation` | distance from the answer the other engines agree on | distance is high |
| `residualSpread` | how far the engines scatter around that agreement | spread is high |

The last two are computed **after removing the per-line median**, so a shared
global offset cancels out. An engine that is wrong together with every other
engine is not a disagreement, and a global shift must not be allowed to
masquerade as one.

## Public corpus: 79 songs, 3,383 lines

Baseline: 96–98 % of all lines are wrong by more than 0.30 s, and 85–89 % are
wrong by more than 2 s. There is no rare event to detect.

| Engine | Signal | Best lift@2 s | Lines selected | Coverage | Error capture | Precision |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| refined-boundary-dp | confidence | 1.06 | 207 | 6.3 % | 6.6 % | 91.3 % |
| gap-aware-boundary-dp | confidence | 1.02 | 752 | 22.2 % | 22.5 % | 85.6 % |
| ensemble-boundary | confidence | **0.97** | 797 | 23.6 % | 23.0 % | 84.3 % |
| refined-boundary-dp | consensusDeviation | 1.16 | 17 | 0.5 % | 0.6 % | 100 % |
| gap-aware-boundary-dp | consensusDeviation | 1.15 | 198 | 5.9 % | 6.7 % | 96.5 % |
| ensemble-boundary | consensusDeviation | 1.16 | 17 | 0.5 % | 0.6 % | 100 % |
| adaptive-boundary-dp | residualSpread | 1.13 | 3,270 | 96.7 % | 97.0 % | 86.9 % |
| gap-aware-boundary-dp | residualSpread | 1.15 | 531 | 15.7 % | 17.7 % | 95.1 % |

The engine's own confidence is the worst signal available. On
`ensemble-boundary` it is **anti-correlated** with correctness: cutting on low
confidence sends the reviewer to lines that are slightly *more* likely to be
right than the ones kept. On `gap-aware-boundary-dp` it is 1.02, which is
indistinguishable from noise.

The disagreement signals reach 1.13–1.18, which is real but small, and they
only reach it in one of two unhelpful ways:

- at a very tight threshold they select a handful of lines (0.5 % coverage),
  which saves no reviewer time;
- at a wide threshold they select almost every line (96.7 % coverage), which
  is the same as not having a signal.

## Private corpus: 17 songs, 951 lines

The result replicates on the owner's own material, so it is not a property of
the public corpus.

| Engine | Best confidence lift | Best disagreement lift | Coverage at that cut |
| --- | ---: | ---: | ---: |
| refined-boundary-dp | 1.06 | 1.14 | 0.4 % |
| gap-aware-boundary-dp | 1.05 | 1.16 | 1.9 % |
| ensemble-boundary | 1.03 | 1.14 | 0.4 % |
| adaptive-boundary-dp | — | 1.14 | 2.0 % |
| adaptive-vocal-boundary-dp | — | 1.17 | 59.8 % |

## The pivot that also failed: one global offset

If no per-line signal works, the next cheapest thing a reviewer can do is
nudge the whole song once and move on. So the analysis asked how much of the
error survives one optimally chosen offset. The offset is an oracle (the
median error), so this is an **upper bound** on what a one-edit fix can
achieve, not an estimator.

Public corpus, `adaptive-boundary-dp`:

| Measure | Before | After one offset |
| --- | ---: | ---: |
| Macro MedAE (s) | 11.99 | 7.96 |
| Macro PCO@0.30 | 2.74 % | 5.7 % |
| Songs fully recovered | — | **0 / 79** |
| Songs with at least half their lines recovered | — | **0 / 79** |
| Songs with residual MedAE under 5 s | 11 | 26 |
| Songs with residual MedAE under 10 s | 39 | 58 |

One offset removes about a third of the error and repairs no song at all. On
the private corpus the same holds: 9.13 s → 5.11 s macro MedAE, 0 of 17 songs
recovered.

## The error is local, and it is shared

Per-song MedAE on the public corpus (`adaptive-boundary-dp`): best 1.09 s,
first quartile 6.85 s, median 10.14 s, third quartile 15.83 s, worst
37.48 s. One song out of 79 lands under 2 s.

Combined with the oracle table in the baseline report — a correct global
offset plus a correct tempo scale still leaves a worst-case residual of
15.92 s — the shape of the problem is now clear:

1. The engines are not globally misaligned. They are attaching each line to
   the wrong *moment*.
2. All seven engines draw on the same text-agnostic feature set, so they
   fail in the same places. When they agree, they are frequently wrong
   together, and no disagreement signal can see it.
3. The missing evidence is the one thing the engines never look at: whether
   the words being sung match the words in the supplied lyric.

## Ruling out a data artifact

A systematic line-pairing error would produce exactly this pattern — every
engine wrong in the same way, on every song. It was checked directly rather
than assumed:

- `reference.json` `startTimes` were compared against the timestamps in the
  corpus's own published `lyrics.lrc`: 60 timestamps against 60 reference
  starts, maximum per-line difference **0.000479 s**, which is the
  centisecond rounding of the LRC format. The reference *is* the published
  annotation of the same file the engine reads.
- The evaluator refuses any case whose reference line count differs from the
  parsed lyric line count, so a length mismatch cannot silently pass.
- One song in the corpus is aligned to within 1.09 s, which no off-by-one
  pairing could produce.

The finding is about the engines, not about the data.

## Findings

1. **The engine-reported confidence cannot support per-line abstention.** Its
   lift is 0.97–1.06 on both corpora. Shipping a threshold on it would cost
   reviewer time without saving any, and on one engine it would point the
   reviewer the wrong way.
2. **Cross-engine disagreement cannot support it either.** Its lift is
   1.09–1.18, but only at coverage levels that make it useless, because the
   engines share a failure mode.
3. **One global offset is not a substitute.** It repairs no song on either
   corpus.
4. **The remaining lever is the lyric itself.** The baseline already showed
   that no reweighting of energy, onset, voicedness, line count or text length
   can recover the timestamps, because none of them carry the information
   about which words are being sung when.

## What this changes

- **Do not ship a per-line abstention threshold** on the current confidence
  values. The measurement says it would be theatre.
- **Build abstention on the reference-assisted path.** `template-aligner.js`
  already derives `reviewRequired` from a real per-line DTW cost, which is a
  genuine signal rather than a proxy. It needs measured cover/live/remix
  pairs before it can be calibrated, which is the same blocker the baseline
  report already names.
- **The honest product statement stays "estimates you must review".** Nothing
  measured here supports "estimates you can trust", and the report should
  keep saying so.

## Limitations

- The lift is measured against a single reference annotation per line, so it
  inherits that annotation's errors.
- `consensusDeviation` and `residualSpread` compare seven engines that share
  a feature set. They bound what acoustic disagreement can achieve; they say
  nothing about a signal that uses the lyrics.
- The thresholds are swept on the same corpus they are reported on, so they
  are an upper bound on what any threshold could achieve here.
- Neither corpus contains Indic material, so no claim is made about Indic
  songs.

## Reproducing

```powershell
node scripts/run-abstention-analysis.mjs `
  benchmarks/private/jamendolyrics-evaluation.json `
  benchmarks/private/jamendolyrics-manifest.json `
  benchmarks/private/abstention-analysis.json

node scripts/run-shift-triage-analysis.mjs `
  benchmarks/private/jamendolyrics-evaluation.json `
  benchmarks/private/jamendolyrics-manifest.json `
  benchmarks/private/shift-triage-analysis.json
```

The analysis logic is unit tested in `test/triage-analysis.test.mjs`, which
pins the lift arithmetic, the shared-offset cancellation and the ranking of a
perfect separator.
