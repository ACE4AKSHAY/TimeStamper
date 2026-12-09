# E0 baseline: current engines on the verified corpus

Generated: 2026-11-19T15:47:19.721Z by `scripts/report-e0-baseline.mjs`.
This is a real-song measurement of the deterministic engines. It replaces the synthetic fixture rows as the project's headline accuracy evidence.

Song names, audio and lyric text are not present in this report. Only aggregate metrics and abstract strata tags are published.

## Corpus

| Property | Value |
| --- | ---: |
| Unique verified songs | 17 |
| Duplicate folders detected | 3 |
| Verified lyric lines | 951 |
| Annotators | 1 |
| Human noise floor measured | no |

Script coverage: Telugu 5, Hangul 1, Latin 9, Kana 2.

3 duplicate folders were found during evaluation and are excluded from every number below, so each song is counted once.

The corpus has a single annotator, so the human noise floor is unmeasured and every threshold that depends on it is currently unactionable.

## Engine comparison

Primary tolerance is 0.30 s, matching the MIREX onset-tolerance convention. MedAE is macro-averaged per song; PCO is macro-averaged per song.

| Engine | Macro MedAE (s) | Macro PCO@0.30 | Pooled MedAE (s) | Pooled PCO@0.30 | Best song (s) | Worst song (s) | Runtime (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| text-weighted-boundary-dp | 7.98 | 3.99% | 5.66 | 3.79% | 2.58 | 16.22 | 140 |
| gap-aware-boundary-dp | 8.99 | 4.11% | 7.15 | 3.89% | 1.19 | 18.03 | 246 |
| ensemble-boundary | 9.09 | 3.02% | 6.74 | 2.94% | 3.77 | 32.30 | 269 |
| adaptive-boundary-dp | 9.13 | 2.93% | 6.74 | 2.63% | 3.87 | 33.02 | 145 |
| refined-boundary-dp | 9.21 | 3.21% | 6.85 | 3.26% | 3.59 | 32.70 | 72 |
| vocal-gated-boundary-dp | 9.61 | 2.10% | 7.10 | 2.00% | 2.32 | 33.65 | 34016 |
| adaptive-vocal-boundary-dp | 9.61 | 2.10% | 7.10 | 2.00% | 2.32 | 33.65 | 33989 |

## Strata breakdown (text-weighted-boundary-dp)

| Stratum | Songs | Macro MedAE (s) | Macro PCO@0.30 |
| --- | ---: | ---: | ---: |
| repeated-chorus | 17 | 7.98 | 3.99% |
| language-script | 8 | 9.10 | 4.02% |
| long-intro | 3 | 14.68 | 2.74% |

## Script breakdown

| Script | Songs | Macro MedAE (s) | Macro PCO@0.30 |
| --- | ---: | ---: | ---: |
| Latin | 9 | 6.98 | 3.96% |
| Telugu | 5 | 11.60 | 2.86% |
| Kana | 2 | 5.57 | 6.82% |
| Hangul | 1 | 3.71 | 4.23% |

## Language breakdown

| Language | Songs | Macro MedAE (s) | Macro PCO@0.30 |
| --- | ---: | ---: | ---: |
| und | 9 | 6.98 | 3.96% |
| tel | 5 | 11.60 | 2.86% |
| jpn | 2 | 5.57 | 6.82% |
| kor | 1 | 3.71 | 4.23% |

## Coverage and abstention

How much of the file each engine actually committed to, and how often it declined to answer.

| Engine | Songs | Refused | Lines skipped | Lines flagged for review | Lines timed | Lines untimed |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| text-weighted-boundary-dp | 17 | 0 | 0 | 0 | 951 | 0 |
| gap-aware-boundary-dp | 17 | 0 | 0 | 199 | 951 | 0 |
| ensemble-boundary | 17 | 0 | 0 | 0 | 951 | 0 |
| adaptive-boundary-dp | 17 | 0 | 0 | 0 | 951 | 0 |
| refined-boundary-dp | 17 | 0 | 0 | 0 | 951 | 0 |
| vocal-gated-boundary-dp | 17 | 0 | 0 | 0 | 951 | 0 |
| adaptive-vocal-boundary-dp | 17 | 0 | 0 | 0 | 951 | 0 |

## Confidence calibration

Lines are grouped by the confidence the engine itself reported, then scored against the reference. This is calibration evidence, not a probability estimate. Engines that report no per-line confidence cannot be calibrated at all.

| Engine | Confidence bucket | Lines | MAE (s) | Within 0.30 s |
| --- | --- | ---: | ---: | ---: |
| gap-aware-boundary-dp | high | 483 | 9.90 | 3.7% |
| gap-aware-boundary-dp | medium | 364 | 9.88 | 4.7% |
| gap-aware-boundary-dp | low | 104 | 10.86 | 1.9% |
| ensemble-boundary | high | 651 | 8.95 | 3.5% |
| ensemble-boundary | medium | 6 | 4.96 | 0.0% |
| ensemble-boundary | low | 294 | 9.15 | 1.7% |
| refined-boundary-dp | high | 382 | 8.43 | 3.7% |
| refined-boundary-dp | medium | 122 | 9.87 | 2.5% |
| refined-boundary-dp | low | 430 | 9.27 | 2.6% |

- gap-aware-boundary-dp: high-confidence lines are at least as accurate as low-confidence lines, so the value is usable for triage — a reviewer can work the low bucket first.
- ensemble-boundary: high-confidence lines are at least as accurate as low-confidence lines, so the value is usable for triage — a reviewer can work the low bucket first.
- refined-boundary-dp: high-confidence lines are at least as accurate as low-confidence lines, so the value is usable for triage — a reviewer can work the low bucket first.

## Why the error cannot be tuned away

Each song was re-scored after an oracle correction: the engine is handed the correct global shift, and separately the correct shift plus tempo scale, then re-measured.

| Oracle correction | Best residual MedAE (s) | Worst residual MedAE (s) | Highest PCO@0.30 reached |
| --- | ---: | ---: | ---: |
| Global shift | 1.09 | 14.99 | 13.0% |
| Shift plus tempo scale | 1.14 | 9.69 | 19.0% |

A correct global offset and a correct tempo do not recover the timestamps, so the residual error is local: the engine attaches each line to the wrong moment. The default engines use line count, text length, energy, onset and voicedness only, and never test whether the sung words match the supplied lyric. No reweighting of those features can supply the missing evidence.

## Published reference points

| Source | Reported error | Note |
| --- | ---: | --- |
| Mesaros & Virtanen, DAFx 2008 | 1.40 s MAE | Voice separation, singing-adapted speech HMM, phoneme/pause LM, 17 commercial recordings |
| Stoller et al., ICASSP 2019 | 0.35 s mean | Wave-U-Net to character probabilities, polyphonic |
| Durand, Stoller & Ewert, ICASSP 2023 | < 0.20 s | Contrastive cross-modal, multilingual, Jamendo |

These are published results on other datasets and are not directly comparable to this corpus, but they bracket the achievable range: the current default is well outside it.

## Limitations

- One annotator; the human noise floor is unmeasured.
- A single corpus of privately reviewed songs cannot establish language or genre generalization.
- Reference timing and lyric text come from the owner's own manual review; no independent annotation exists yet.
- Coverage and abstention are counted, but the engines do not abstain on a per-line basis, so a low-confidence line is still exported as a timestamp. Whether they could is measured in `benchmarks/ABSTENTION_TRIAGE_EXPERIMENT.md`, and on the current signals the answer is no.
- The 0.30 s tolerance is a community convention, not a psychology-validated constant.
