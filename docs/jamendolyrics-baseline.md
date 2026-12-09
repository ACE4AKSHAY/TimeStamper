# E0 baseline: current engines on the JamendoLyrics public corpus

Generated: 2026-11-19T15:47:19.815Z by `scripts/report-e0-baseline.mjs`.
This is a real-song measurement of the deterministic engines on a licensed public corpus. It is scored with the same harness and metric code as the private corpus, so the two are directly comparable.

Song names, audio and lyric text are not present in this report. Only aggregate metrics and abstract strata tags are published.

## Corpus

| Property | Value |
| --- | ---: |
| Unique verified songs | 79 |
| Duplicate folders detected | 0 |
| Verified lyric lines | 3383 |
| Annotators | 1 |
| Human noise floor measured | no |

Script coverage: Latin 79.

The reference timings are the JamendoLyrics MultiLang annotations, derived from manual word-level annotations rather than a second independent pass, so the human noise floor is still unmeasured and no threshold that depends on it is actionable.

## Engine comparison

Primary tolerance is 0.30 s, matching the MIREX onset-tolerance convention. MedAE is macro-averaged per song; PCO is macro-averaged per song.

| Engine | Macro MedAE (s) | Macro PCO@0.30 | Pooled MedAE (s) | Pooled PCO@0.30 | Best song (s) | Worst song (s) | Runtime (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| adaptive-boundary-dp | 11.99 | 2.74% | 9.11 | 2.84% | 1.09 | 37.48 | 419 |
| adaptive-vocal-boundary-dp | 12.00 | 2.51% | 8.84 | 2.63% | 1.92 | 39.27 | 106814 |
| refined-boundary-dp | 12.03 | 2.88% | 9.18 | 3.02% | 1.65 | 37.48 | 412 |
| ensemble-boundary | 12.03 | 2.74% | 9.15 | 2.87% | 1.27 | 37.48 | 803 |
| vocal-gated-boundary-dp | 12.03 | 2.54% | 8.78 | 2.66% | 1.92 | 39.27 | 132036 |
| text-weighted-boundary-dp | 12.05 | 2.37% | 9.83 | 2.22% | 1.59 | 37.18 | 481 |
| gap-aware-boundary-dp | 12.50 | 3.83% | 8.89 | 3.69% | 0.09 | 48.21 | 1161 |

## Strata breakdown (adaptive-boundary-dp)

| Stratum | Songs | Macro MedAE (s) | Macro PCO@0.30 |
| --- | ---: | ---: | ---: |
| ordinary-vocal | 3 | 9.26 | 3.33% |
| repeated-chorus | 75 | 12.02 | 2.76% |
| long-intro | 11 | 19.92 | 1.67% |

## Script breakdown

| Script | Songs | Macro MedAE (s) | Macro PCO@0.30 |
| --- | ---: | ---: | ---: |
| Latin | 79 | 11.99 | 2.74% |

## Language breakdown

| Language | Songs | Macro MedAE (s) | Macro PCO@0.30 |
| --- | ---: | ---: | ---: |
| es | 20 | 12.62 | 3.37% |
| de | 20 | 12.13 | 2.90% |
| en | 20 | 11.89 | 1.95% |
| fr | 19 | 11.27 | 2.76% |

## Coverage and abstention

How much of the file each engine actually committed to, and how often it declined to answer.

| Engine | Songs | Refused | Lines skipped | Lines flagged for review | Lines timed | Lines untimed |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| adaptive-boundary-dp | 79 | 0 | 0 | 0 | 3383 | 0 |
| adaptive-vocal-boundary-dp | 79 | 0 | 0 | 0 | 3383 | 0 |
| refined-boundary-dp | 79 | 0 | 0 | 0 | 3383 | 0 |
| ensemble-boundary | 79 | 0 | 0 | 0 | 3383 | 0 |
| vocal-gated-boundary-dp | 79 | 0 | 0 | 0 | 3383 | 0 |
| text-weighted-boundary-dp | 79 | 0 | 0 | 0 | 3383 | 0 |
| gap-aware-boundary-dp | 79 | 0 | 0 | 813 | 3383 | 0 |

## Confidence calibration

Lines are grouped by the confidence the engine itself reported, then scored against the reference. This is calibration evidence, not a probability estimate. Engines that report no per-line confidence cannot be calibrated at all.

| Engine | Confidence bucket | Lines | MAE (s) | Within 0.30 s |
| --- | --- | ---: | ---: | ---: |
| refined-boundary-dp | high | 1338 | 11.77 | 3.7% |
| refined-boundary-dp | medium | 461 | 11.56 | 2.6% |
| refined-boundary-dp | low | 1505 | 12.22 | 2.7% |
| ensemble-boundary | high | 2502 | 12.15 | 2.8% |
| ensemble-boundary | medium | 14 | 9.64 | 7.1% |
| ensemble-boundary | low | 867 | 11.99 | 2.9% |
| gap-aware-boundary-dp | high | 1768 | 12.54 | 4.3% |
| gap-aware-boundary-dp | medium | 1297 | 12.23 | 3.1% |
| gap-aware-boundary-dp | low | 318 | 11.11 | 2.8% |

- refined-boundary-dp: high-confidence lines are at least as accurate as low-confidence lines, so the value is usable for triage — a reviewer can work the low bucket first.
- ensemble-boundary: high-confidence lines are not more accurate than low-confidence lines, so the value cannot currently be used to prioritise review.
- gap-aware-boundary-dp: high-confidence lines are not more accurate than low-confidence lines, so the value cannot currently be used to prioritise review.

## Why the error cannot be tuned away

Each song was re-scored after an oracle correction: the engine is handed the correct global shift, and separately the correct shift plus tempo scale, then re-measured.

| Oracle correction | Best residual MedAE (s) | Worst residual MedAE (s) | Highest PCO@0.30 reached |
| --- | ---: | ---: | ---: |
| Global shift | 0.93 | 34.38 | 25.0% |
| Shift plus tempo scale | 0.95 | 15.92 | 23.5% |

A correct global offset and a correct tempo do not recover the timestamps, so the residual error is local: the engine attaches each line to the wrong moment. The default engines use line count, text length, energy, onset and voicedness only, and never test whether the sung words match the supplied lyric. No reweighting of those features can supply the missing evidence.

## Published reference points

| Source | Reported error | Note |
| --- | ---: | --- |
| Mesaros & Virtanen, DAFx 2008 | 1.40 s MAE | Voice separation, singing-adapted speech HMM, phoneme/pause LM, 17 commercial recordings |
| Stoller et al., ICASSP 2019 | 0.35 s mean | Wave-U-Net to character probabilities, polyphonic |
| Durand, Stoller & Ewert, ICASSP 2023 | < 0.20 s | Contrastive cross-modal, multilingual, Jamendo |

Durand, Stoller & Ewert (2023) is reported on this same corpus, so it is the closest published comparison; the other two are measured on other datasets. All three bracket the achievable range, and the current default sits well outside it.

## Limitations

- One annotation pass; the human noise floor is unmeasured.
- A single public corpus of European-language songs cannot establish genre generalization, and it adds no Indic coverage.
- The line timings are derived from the corpus's own word annotations rather than an independent second annotation pass, so the human noise floor is unmeasured.
- Coverage and abstention are counted, but the engines do not abstain on a per-line basis, so a low-confidence line is still exported as a timestamp. Whether they could is measured in `benchmarks/ABSTENTION_TRIAGE_EXPERIMENT.md`, and on the current signals the answer is no.
- The 0.30 s tolerance is a community convention, not a psychology-validated constant.
