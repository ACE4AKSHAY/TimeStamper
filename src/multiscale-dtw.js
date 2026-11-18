import { constrainedDtw, euclideanDistance } from "./dtw.js";

export const MULTISCALE_DTW_VERSION = "0.1.0";

function poolLength(length, factor) {
  return Math.max(1, Math.ceil(length / factor));
}

function meanPool(sequence, factor) {
  const pooledLength = poolLength(sequence.length, factor);
  const pooled = new Array(pooledLength);
  for (let bucket = 0; bucket < pooledLength; bucket++) {
    const first = bucket * factor;
    const last = Math.min(sequence.length, first + factor);
    const count = last - first;
    if (Array.isArray(sequence[first])) {
      const dimensions = sequence[first].length;
      const mean = new Array(dimensions).fill(0);
      for (let index = first; index < last; index++)
        for (let dimension = 0; dimension < dimensions; dimension++) mean[dimension] += sequence[index][dimension];
      pooled[bucket] = mean.map((value) => value / count);
    } else {
      let sum = 0;
      for (let index = first; index < last; index++) sum += sequence[index];
      pooled[bucket] = sum / count;
    }
  }
  return pooled;
}

/**
 * Coarse-to-fine constrained DTW. A cheap full DTW at pooled resolution
 * defines a corridor that a fine-resolution DTW then follows, restricting
 * work to a narrow band around the coarse alignment instead of the full
 * quadratic matrix.
 */
export function multiscaleDtw(sequenceA, sequenceB, options = {}) {
  if (!Array.isArray(sequenceA) || !sequenceA.length || !Array.isArray(sequenceB) || !sequenceB.length)
    throw new Error("DTW requires two non-empty feature sequences.");
  const rows = sequenceA.length;
  const columns = sequenceB.length;
  const poolingFactor = Math.max(1, Math.floor(options.poolingFactor ?? 8));
  const refineRadius = Math.max(0, Math.floor(options.refineRadius ?? poolingFactor));
  const distance = options.distance || euclideanDistance;

  const coarse = constrainedDtw(meanPool(sequenceA, poolingFactor), meanPool(sequenceB, poolingFactor), {
    window: options.coarseWindow,
    distance,
  });

  const coarseColumnsByRow = new Map();
  for (const [coarseRow, coarseColumn] of coarse.path) {
    if (!coarseColumnsByRow.has(coarseRow)) coarseColumnsByRow.set(coarseRow, []);
    coarseColumnsByRow.get(coarseRow).push(coarseColumn);
  }

  let visitedCells = 0;
  const parents = new Array(rows);
  const rowRanges = new Array(rows);
  for (let row = 0; row < rows; row++) {
    const coarseRow = Math.min(poolLength(rows, poolingFactor) - 1, Math.floor(row / poolingFactor));
    const coarseColumns = coarseColumnsByRow.get(coarseRow) || [0];
    let first = Infinity;
    let last = -Infinity;
    for (const coarseColumn of coarseColumns) {
      first = Math.min(first, coarseColumn * poolingFactor - refineRadius);
      last = Math.max(last, (coarseColumn + 1) * poolingFactor - 1 + refineRadius);
    }
    first = Math.max(0, first);
    last = Math.min(columns - 1, last);
    rowRanges[row] = { first, last, width: last - first + 1 };
    visitedCells += rowRanges[row].width;
    parents[row] = new Int8Array(rowRanges[row].width);
  }

  const INF = Infinity;
  let previousCosts = new Float64Array(columns).fill(INF);
  let currentCosts = new Float64Array(columns).fill(INF);
  for (let row = 0; row < rows; row++) {
    const { first, last } = rowRanges[row];
    currentCosts = new Float64Array(columns).fill(INF);
    for (let column = first; column <= last; column++) {
      const index = column - first;
      const diagonal = row > 0 && column > 0 ? previousCosts[column - 1] : row === 0 && column === 0 ? 0 : INF;
      const up = row > 0 ? previousCosts[column] : INF;
      const left = index > 0 ? currentCosts[column - 1] : INF;
      let best = diagonal;
      let direction = 1;
      if (up < best) {
        best = up;
        direction = 2;
      }
      if (left < best) {
        best = left;
        direction = 3;
      }
      if (!Number.isFinite(best)) continue;
      currentCosts[column] = distance(sequenceA[row], sequenceB[column]) + best;
      parents[row][index] = direction;
    }
    previousCosts = currentCosts;
  }

  const finalCost = currentCosts[columns - 1];
  if (!Number.isFinite(finalCost)) throw new Error("No valid multiscale DTW path inside the coarse corridor.");

  const path = [];
  let row = rows - 1;
  let column = columns - 1;
  while (row >= 0 && column >= 0) {
    path.push([row, column]);
    const { first } = rowRanges[row];
    const direction = parents[row][column - first];
    if (direction === 1) {
      row--;
      column--;
    } else if (direction === 2) {
      row--;
    } else if (direction === 3) {
      column--;
    } else {
      throw new Error("Multiscale DTW path reconstruction failed.");
    }
  }
  path.reverse();

  return {
    path,
    cost: finalCost,
    normalizedCost: finalCost / path.length,
    implementation: "multiscale",
    diagnostics: {
      version: MULTISCALE_DTW_VERSION,
      poolingFactor,
      refineRadius,
      coarsePathLength: coarse.path.length,
      coarseCost: coarse.cost,
      visitedCells,
      fullMatrixCells: rows * columns,
      corridorRatio: visitedCells / (rows * columns),
      maxCorridorWidth: Math.max(...rowRanges.map((range) => range.width)),
    },
  };
}
