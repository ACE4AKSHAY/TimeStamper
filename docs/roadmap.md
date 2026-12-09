# LyricSync implementation plan

This is the practical build order for recreating and extending the project.
It separates code that already exists from work that still needs evidence or
user-provided recordings.

## 1. Stable foundation — implemented

**Goal:** make a useful offline desktop editor before adding research code.

Files and responsibilities:

- `index.html` — accessible application structure.
- `src/ui/app.js` — playback, waveform, timeline editing, export actions.
- `src/ui/settings.js` — local themes, shortcuts, source switches and motion preference.
- `src/domain.js` — project and lyric-line data model.
- `src/lyrics.js` — TXT/LRC parsing with Unicode preservation.
- `src/lrc.js` — centisecond LRC export.
- `src/storage.js` — human-readable project save/open.

Acceptance checks:

```powershell
npm test
npm run smoke-test
npm run check-runtime
npm run check-compatibility
```

## 2. Explainable automatic timing — implemented, still experimental

**Goal:** produce editable estimates without AI or language recognition.

The reusable entry point is `src/engine.js:synchronize()`. The `automatic`
route in `src/automatic-aligner.js` chooses:

1. adaptive vocal-gated Boundary-DP when voicedness is available;
2. combined energy/spectral-flux timing when spectral flux is available;
3. adaptive Boundary-DP as an energy-only fallback.

Supporting methods remain separate under `src/*-aligner.js` so each experiment
can be measured independently. The desktop Automatic timing action now supplies
RMS energy, spectral flux and heuristic voicedness to the form-aware `auto-form`
route. It shows confidence and review flags; generated times remain editable.

## 3. Reference-assisted high-accuracy path — implemented, evidence pending

**Goal:** align a target recording using a separately verified recording and LRC.

```text
verified reference audio + reference starts
  → MFCC line templates
  → target MFCC frames
  → constrained DTW
  → optional duration scaling/refinement/consensus
  → confidence diagnostics + editable timeline
```

Main files:

- `src/reference-template-aligner.js`
- `src/template-builder.js`
- `src/template-aligner.js`
- `src/dtw.js` and `src/dtw-banded.js`
- `src/alignment-worker.js`

The implementation is ready. Independent cover/live/remix pairs are required
before selecting production parameters or claiming accuracy.

## 4. Desktop routing and review — implemented

**Goal:** make the desktop Automatic timing action use the same richer route
that the reusable API already supports.

Planned work:

1. Extract RMS energy, spectral flux and voicedness in the browser decode pass.
2. Pass the profiles to `synchronize({ engine: "auto-form" })`.
3. Display route, confidence, reasons and a needs-review filter.
4. Keep Initial timing unchanged as a baseline comparison.
5. Provide bounded undo/redo for timeline edits.

Acceptance criteria:

- Offline operation remains unchanged.
- No new runtime dependency is required.
- Long reference alignment remains in a worker; lightweight profile extraction
  stays asynchronous around the browser decode step.
- Existing 72+ tests and smoke checks continue to pass.

## 5. Evidence and calibration — requires verified recordings

Use 5–10 manually checked normal vocal songs first, then add:

- a long-intro song;
- an instrumental-heavy song;
- a cover or live version;
- a slowed/remix or alternate mix;
- at least two lyric scripts.

For each case, keep the audio and verified reference outside Git. Record line
starts, recording type, language, duration difference and whether vocals are
present. Run the pair evaluator and compare MAE, median error, 250/500 ms
coverage, confidence buckets and runtime.

Do not promote a default based only on synthetic fixtures or identical
reference/target self-tests.

## 6. Optional quality improvements — after evidence

Only add these if measurements justify their cost:

- local vocal separation adapter (optional model, never required for offline editing);
- automatic low-confidence review queue;
- better MFCC normalization/tempo scaling based on alternate-pair results;
- worker-based extraction and progress reporting for long files;
- packaging and release automation.

Result deduplication for online lyric providers is intentionally not part of the
current plan.

## 7. Local correction calibration — implemented, optional

`src/learning/correction-store.js` records only numeric prediction-versus-edit
differences. After a minimum sample count it can produce bounded per-engine
offset hints. The router consumes these only when a caller explicitly passes
`parameters.learningHints`; it never uploads data or silently changes defaults.
See [`phases.md`](phases.md) and [`correction-learning.md`](correction-learning.md).

## 8. Recreate the engine from scratch

Start with the stable facade:

```js
import { parseLyrics, synchronize, exportLrc } from "./src/index.js";

const lyrics = parseLyrics("first line\nsecond line").lines;
const result = synchronize({
  engine: "automatic",
  lyrics,
  duration: 30,
  parameters: { profiles: { energy: [0.1, 0.8, 0.2, 0.9] } },
});

const output = exportLrc({
  metadata: { title: "Demo", artist: "", album: "", language: "" },
  timeline: { lines: result.lines },
});
```

The complete data-flow diagram and module map are in
[`architecture.md`](architecture.md).

## 9. Evidence gate — current results and next work

Real-data evaluation is now available for both a local verified corpus and the
public JamendoLyrics corpus. The results below show what is measured and where
the alignment objective still falls short. Synthetic tests prove deterministic
code behavior only; they do not prove song accuracy.

What the gate now has:

- **A licensed public corpus.** JamendoLyrics MultiLang, 79 songs, 3,383
  lines, revision `de188c96`, downloaded to `research/corpora/jamendolyrics`.
  Every song carries its own Creative Commons licence, the audio is excluded
  from Git, and the licence review is recorded in `research/datasets.md`. It is
  scored with the same harness and metric code as the private corpus, so the
  two are directly comparable.
- **A measured word-timing stage.** The intra-line word split is scored
  against 21,580 real annotated word timings in
  [`benchmarks/WORD_TIMING_EXPERIMENT.md`](../benchmarks/WORD_TIMING_EXPERIMENT.md).
  The shipped grapheme-weighted allocation stays: it is tied-best against a
  syllable-count allocation and beats an equal split by nine points.
- **Coverage and abstention counted.** The evaluator now records refusals,
  skipped lines, lines flagged for review and per-line confidence, so the
  confidence value can be checked for calibration instead of being asserted.
- **A measured answer on triage.** Experiment 36 measures whether the error can
  be localised to the lines that need a human, and shows that the current
  signals cannot do it. That closes a question rather than a feature, and it
  is the reason the honest product statement stays "estimates you must
  review".

What the gate still lacks:

- **The human noise floor.** The private corpus has a single annotator and the
  public corpus's line timings are generated from its own word annotations.
  Until a second annotator exists, no threshold that depends on the noise
  floor is actionable.
- **Indic coverage.** Every open source checked publishes no Indic singing
  alignment benchmark, so the owner's own material is the only source of it.
- **Per-line abstention.** The engines still export a timestamp for every line,
  so a reviewer cannot be handed only the lines that need attention. This one
  has now been measured rather than assumed, and the measurement is negative:
  the engine-reported confidence separates the badly placed lines from the
  correctly placed ones at a lift of 0.97–1.06 on both corpora, and
  cross-engine disagreement reaches only 1.09–1.18 at coverage levels that
  make it useless. The engines share one text-agnostic feature set, so they
  fail together. Abstention has to be built on the reference-assisted path,
  where the per-line DTW cost is a real signal. See
  [`benchmarks/ABSTENTION_TRIAGE_EXPERIMENT.md`](../benchmarks/ABSTENTION_TRIAGE_EXPERIMENT.md).
