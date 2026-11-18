# Experiment 34 — Multiscale coarse-to-fine DTW (E4)

## Question

Can a coarse-to-fine DTW deliver the exact full-matrix alignment for
alternate-recording synchronization at a fraction of the cost, without the
silent accuracy loss a fixed diagonal (Sakoe-Chiba) band suffers under
nonlinear tempo drift? Full-matrix DTW is quadratic in frame count; that is
the measured bottleneck of real-song reference-template runs.

## Algorithm

`src/multiscale-dtw.js` implements two deterministic stages:

1. **Coarse pass** — mean-pool both feature sequences by `poolingFactor`
   (default 8) and run a full constrained DTW at pooled resolution. This
   costs `(F/k)²` cells.
2. **Fine refinement** — map the coarse path back to fine resolution and run
   a fine DTW restricted to a corridor around it: each fine row is allowed
   only the columns covered by its coarse row, expanded by `refineRadius`
   (default = pooling factor). Work drops to roughly `F × corridorWidth`.

The result shape matches `constrainedDtw` (`path`, `cost`, `normalizedCost`)
and adds diagnostics: `corridorRatio`, `visitedCells`, `maxCorridorWidth`,
`coarseCost`. The corridor follows the data instead of assuming the diagonal,
so tempo drift and section edits do not silently exit the constraint.

Integration: `alignMfccSequences` now dispatches `implementation:
"multiscale"` alongside `"banded"`, and the template aligner, boundary
refiner, and diagnostics modules accept `dtwImplementation: "multiscale"`
through a shared implementation registry.

## Code and runner

| File | Role |
| --- | --- |
| `src/multiscale-dtw.js` | Coarse-to-fine corridor DTW. |
| `src/mfcc-dtw.js` | `implementation: "multiscale"` dispatch. |
| `src/template-aligner.js` | Shared `normalizeDtwImplementation` / `resolveDtwImplementation` registry used by refiner and diagnostics. |
| `scripts/run-multiscale-dtw-experiment.mjs` | Exact versus banded versus multiscale under a piecewise tempo warp. |
| `test/multiscale-dtw.test.mjs` | Path equivalence, corridor economy, determinism, dispatch, template-boundary parity. |

Run it with:

```powershell
npm run experiment-multiscale-dtw
```

## Synthetic result

3000-frame MFCC-like sequences with a piecewise tempo warp (first half at
1.4x, second half at 0.75x — cumulative drift exceeds a 300-frame diagonal
band):

| Variant | Runtime | Normalized cost | Max path deviation from exact | Matrix cells visited |
| --- | --- | --- | --- | --- |
| Exact full matrix | ~1366 ms | 0.003184 | 0 (reference) | 9,000,000 (100%) |
| Banded window 300 | ~38 ms | 0.102004 | 128 frames | band, silently wrong |
| Banded window 800 | ~73 ms | 0.003184 | 0 | wide band |
| Multiscale (k=10, r=10) | ~66 ms | 0.003184 | 0 | 94,600 (1.05%) |
| Multiscale (k=6, r=24) | ~120 ms | 0.003184 | 0 | 164,412 (1.83%) |

Key findings:

- Multiscale reproduced the exact full-matrix path **frame-for-frame** on the
  warped fixture while visiting ~1% of the matrix — roughly 20x less work.
- A too-narrow fixed band does not fail loudly: it returns a plausible but
  degraded path (32x worse normalized cost, up to 128 frames of drift). The
  multiscale corridor reports its own width, so this failure mode is visible
  in diagnostics instead of silent.
- The coarse pass itself is a full DTW, but at pooled resolution, so its
  quadratic cost is on k-times-smaller sequences.

## Limitations

- Synthetic features only. Real alternate-recording pairs (covers, live,
  remixes) still need verified timestamps for honest boundary-error
  measurement per the E4 protocol.
- The corridor assumes the coarse path is approximately correct; extremely
  noisy features or wrong-pooled alignments could strand the fine pass, which
  currently surfaces as a thrown error rather than a degraded path.
- Not promoted as the default DTW implementation; `full-matrix` remains the
  reference and `banded` remains selectable. Multiscale is opt-in per run.
