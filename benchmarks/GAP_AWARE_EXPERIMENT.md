# Experiment 33 — Gap-aware Boundary-DP (E2)

## Question

Can explicit gap and skip states make Boundary-DP handle instrumental intros,
instrumental breaks, and unsung lyric lines that the baseline DP cannot
represent? The baseline forces every lyric line to occupy contiguous frames
from the first to the last frame, so a leading intro is absorbed into line one
and an unsung line must still be placed somewhere.

## Algorithm

`src/gap-aware-boundary-dp-aligner.js` extends boundary dynamic programming
with three explicit, deterministic states:

| State | Meaning | Cost model |
| --- | --- | --- |
| Sung segment | A lyric line occupies `[start, end)` frames | Duration fit against an active-frame estimate, onset reward, quiet-frame mismatch penalty |
| Gap | Frames consumed by no lyric line | Cheap on quiet/unvoiced frames, expensive on sung-looking frames |
| Skip | A lyric line is not sung | Fixed penalty; the line is reported with `skipped: true` and flagged for review |

Key design decisions:

- The expected sung-line length is estimated from **active frames** (activity
  above the profile median) divided by line count, not from total duration, so
  intros and breaks do not inflate the duration prior.
- Gap costs are derived from the per-frame duration-penalty rate, so a quiet
  gap frame is always cheaper than stretching a sung line, while covering
  sung-looking frames stays expensive.
- Sung segments that sit on quiet frames pay a mismatch penalty, which makes
  phantom lines in silence more expensive than an honest skip.
- Without text evidence the engine cannot know *which* lyric line is unsung;
  it skips exactly one and reports every skip for review rather than guessing.
- A second refinement pass re-estimates the expected line length from the
  first pass's mean sung length when they differ by more than 10 percent.

This remains an acoustic heuristic, not voice recognition. All parameters
(`gapBaseCost`, `gapVocalCost`, `skipPenalty`, `mismatchWeight`,
`skipPenalty`, `refinementPasses`) are exposed engine options with
deterministic defaults.

## Code and runner

| File | Role |
| --- | --- |
| `src/gap-aware-boundary-dp-aligner.js` | Gap/skip-aware dynamic-programming aligner. |
| `src/engine.js` | Selectable `engine: "gap-aware-boundary-dp"` entry point (experimental). |
| `scripts/run-gap-aware-experiment.mjs` | Baseline versus gap-aware comparison on three synthetic cases. |
| `test/gap-aware-boundary-dp.test.mjs` | Intro/break placement, skip behavior, refusal, determinism, engine route. |

Run it with:

```powershell
npm run experiment-gap-aware
```

## Synthetic result

Deterministic fixture (1200 frames, 60 s): 8 s intro + 15 s instrumental
break case, an unsung-line case (4 bursts, 5 lyric lines), and an ordinary
no-gap case.

| Method | Scored starts | MAE | Median error | Within 0.25 s |
| --- | --- | --- | --- | --- |
| Baseline Boundary-DP | 10 | 3.905 s | 2.000 s | 50% |
| Gap-aware Boundary-DP | 14 | 0.000 s | 0.000 s | 100% |

The baseline scores only 10 comparable starts because the unsung-line case
produces 5 predictions against 4 sung references — that length mismatch is
itself the failure this engine targets. The gap-aware run reported the intro,
inter-line, and trailing gap regions correctly and skipped exactly one line in
the unsung case.

## Limitations

- Synthetic evidence only. The fixture has clean burst boundaries; real
  recordings with dense backing vocals, reverb, and continuous instrumentation
  remain unmeasured (E0/E2 real-strata runs require verified songs).
- Skip identity is ambiguous without text evidence: the engine skips one line
  but cannot claim it skipped the *right* line.
- Gap regions near genuine quiet singing (breathy vocals, quiet verses) can
  be over-reported; `gapVocalCost` and voicedness input modulate this.
- Not promoted as the default engine; remains opt-in pending real-strata
  measurement per the pre-registered replacement rule.

## Real-corpus measurement

The engine was later measured on the owner's verified corpus of 17 unique
songs and 951 manually timed lines, using the same protocol as
`docs/e0-baseline.md`.

| Engine | Macro MedAE (s) | Macro PCO@0.30 | Best song (s) | Worst song (s) |
| --- | ---: | ---: | ---: | ---: |
| text-weighted-boundary-dp | 7.98 | 3.99% | 2.58 | 16.22 |
| gap-aware-boundary-dp | 8.99 | 4.11% | 1.19 | 18.03 |

The synthetic result did not transfer. On the fixture the gap-aware engine
scored 0.000 s MedAE and 100% within 0.25 s; on real songs it is 8.99 s MedAE
and 4.11% within 0.30 s. The gap model does produce the best single-song
result of any engine (1.19 s), which is consistent with its design intent:
it is the only engine that can leave an instrumental intro unassigned.

Its overall MedAE is worse than `text-weighted-boundary-dp`, and its PCO is
close to it, so it is not promoted to the default. The reason is now
measurable rather than assumed: explicit gap and skip states fix *where* the
unsung regions are, but they cannot decide *which words* were sung at each
onset. That missing evidence is the same limitation that bounds every other
engine in the table, and no rearrangement of acoustic features can supply it.

This is the clearest evidence in the project that synthetic fixtures
overstate real accuracy by more than an order of magnitude, and it is the
reason the published baseline is measured on real songs only.
