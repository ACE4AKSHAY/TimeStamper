import { normalizeProfile, resampleProfile } from "./profile-fusion.js";

export const GAP_AWARE_BOUNDARY_DP_VERSION = "0.1.0";

function onsetStrength(activity, index) {
  return index === 0 ? activity[0] : Math.max(0, activity[index] - activity[index - 1]);
}

function segmentCost(
  activity,
  start,
  end,
  expectedLength,
  durationWeight,
  boundaryWeight,
  mismatchWeight,
  evidencePrefix,
) {
  const lengthPenalty = Math.abs(end - start - expectedLength) / expectedLength;
  const frames = end - start;
  const meanEvidence = (evidencePrefix[end] - evidencePrefix[start]) / frames;
  const quietMismatch = frames * (1 - Math.min(1, meanEvidence));
  return (
    durationWeight * lengthPenalty - boundaryWeight * onsetStrength(activity, start) + mismatchWeight * quietMismatch
  );
}

/**
 * Boundary DP with explicit instrumental-gap and unsung-line states.
 * Gaps consume quiet/unvoiced frames without a lyric; skipped lines consume
 * no frames and are flagged for review. Deterministic, explainable, opt-in.
 */
export function alignByGapAwareBoundaryDp(lines, profile, duration, options = {}) {
  if (
    !Array.isArray(lines) ||
    !lines.length ||
    !Array.isArray(profile) ||
    !profile.length ||
    !Number.isFinite(duration) ||
    duration <= 0
  )
    throw new Error("Gap-aware Boundary DP requires lyric lines, a non-empty profile, and a positive duration.");

  const base = {
    method: "gap_aware_boundary_dynamic_programming",
    engineVersion: GAP_AWARE_BOUNDARY_DP_VERSION,
  };
  const frameCount = profile.length;
  const lineCount = lines.length;
  const activity = normalizeProfile(profile);
  if (standardDeviation(activity) < 1e-5)
    return refusal(base, lines, frameCount, duration, "audio profile is flat or silent");

  const vocalEvidence =
    Array.isArray(options.voicednessProfile) && options.voicednessProfile.length
      ? normalizeProfile(resampleProfile(options.voicednessProfile, frameCount))
      : activity;

  const minLengthFloor = Math.max(1, Math.floor(options.minLength || 1));
  const durationWeight = Number.isFinite(options.durationWeight) ? Math.max(0, options.durationWeight) : 1;
  const boundaryWeight = Number.isFinite(options.boundaryWeight) ? Math.max(0, options.boundaryWeight) : 0.8;
  const skipPenalty = Number.isFinite(options.skipPenalty) ? Math.max(0, options.skipPenalty) : 0.5;
  const passCount = Math.max(1, Math.min(2, options.refinementPasses ?? 2));

  // Expected sung-line length comes from active frames, not total duration,
  // so instrumental intros/breaks do not inflate the duration prior.
  const activityThreshold = median(activity);
  const activeFrames = activity.filter((value) => value > activityThreshold).length;
  let expectedLength = Math.max(minLengthFloor, Math.min(frameCount, Math.round(activeFrames / lineCount)));
  const minLength = Math.max(1, Math.floor(options.minLength || expectedLength * 0.2));
  const maxLength = Math.max(
    minLength,
    Math.ceil(options.maxLength || Math.max(expectedLength * 3, (frameCount / lineCount) * 1.5)),
  );

  // Gap costs are derived from the per-frame duration-penalty rate so a quiet
  // gap frame is always cheaper than stretching a sung line by one frame,
  // while covering sung frames stays expensive.
  const gapBaseCost = Number.isFinite(options.gapBaseCost) ? Math.max(0, options.gapBaseCost) : 0.2 / expectedLength;
  const gapVocalCost = Number.isFinite(options.gapVocalCost) ? Math.max(0, options.gapVocalCost) : 4 / expectedLength;
  const mismatchWeight = Number.isFinite(options.mismatchWeight)
    ? Math.max(0, options.mismatchWeight)
    : 1.5 / expectedLength;
  const evidencePrefix = new Float64Array(frameCount + 1);
  for (let index = 0; index < frameCount; index++)
    evidencePrefix[index + 1] = evidencePrefix[index] + vocalEvidence[index];

  const gapFrameCost = vocalEvidence.map((value) => gapBaseCost + gapVocalCost * value);
  const gapPrefix = new Float64Array(frameCount + 1);
  for (let index = 0; index < frameCount; index++) gapPrefix[index + 1] = gapPrefix[index] + gapFrameCost[index];

  const perFrame = duration / frameCount;
  let result = null;

  for (let pass = 0; pass < passCount; pass++) {
    result = runPass({
      activity,
      lineCount,
      frameCount,
      expectedLength,
      minLength,
      maxLength,
      durationWeight,
      boundaryWeight,
      skipPenalty,
      mismatchWeight,
      evidencePrefix,
      gapPrefix,
      passIndex: pass,
    });
    if (!result || result.totalCost === Infinity) break;
    const sungLengths = result.placements
      .filter((item) => item?.type === "segment")
      .map((item) => item.end - item.start);
    if (!sungLengths.length) break;
    const meanSungLength = sungLengths.reduce((sum, value) => sum + value, 0) / sungLengths.length;
    if (pass + 1 < passCount && Math.abs(meanSungLength - expectedLength) / expectedLength > 0.1) {
      expectedLength = Math.max(minLength, Math.min(maxLength, meanSungLength));
      continue;
    }
    break;
  }

  if (!result || result.totalCost === Infinity)
    return refusal(base, lines, frameCount, duration, "no gap-aware boundary path satisfies the duration constraints");

  const gapRegions = buildGapRegions(result.placements, frameCount);
  const segments = [];
  const placements = result.placements.map((placement, index) => {
    if (placement?.type !== "segment") return null;
    const segment = {
      lineIndex: index,
      startFrame: placement.start,
      endFrame: placement.end,
      startTime: (placement.start * duration) / frameCount,
      endTime: (placement.end * duration) / frameCount,
    };
    segments.push(segment);
    return segment;
  });

  const linePlacements = lines.map((line, index) => {
    const segment = placements[index];
    if (!segment)
      return {
        lineIndex: index,
        startTime: null,
        endTime: null,
        skipped: true,
        confidence: 0,
        reviewRequired: true,
        reasons: ["line not matched to audio evidence"],
      };
    const onsetMargin = onsetStrength(activity, segment.startFrame);
    const reasons = [];
    if (onsetMargin < 0.02) reasons.push("weak onset at line start");
    if (hasAdjacentLargeGap(gapRegions, segment, perFrame, 2.0)) reasons.push("adjacent instrumental gap");
    return {
      lineIndex: index,
      startTime: segment.startTime,
      endTime: segment.endTime,
      skipped: false,
      confidence: clamp01(0.35 + 0.65 * clamp01(onsetMargin * 2)),
      reviewRequired: reasons.length > 0,
      reasons,
    };
  });

  return {
    ...base,
    segments,
    linePlacements,
    gapRegions,
    skippedLineCount: linePlacements.filter((item) => item.skipped).length,
    cost: result.totalCost,
    expectedLength,
    minLength,
    maxLength,
    durationWeight,
    boundaryWeight,
    gapBaseCost,
    gapVocalCost,
    skipPenalty,
    frameRate: frameCount / duration,
    refinementPasses: passCount,
  };
}

function runPass({
  activity,
  lineCount,
  frameCount,
  expectedLength,
  minLength,
  maxLength,
  durationWeight,
  boundaryWeight,
  skipPenalty,
  mismatchWeight,
  evidencePrefix,
  gapPrefix,
}) {
  const costs = Array.from({ length: lineCount + 1 }, () => new Float64Array(frameCount + 1).fill(Infinity));
  const parentG = Array.from({ length: lineCount + 1 }, () => new Int32Array(frameCount + 1).fill(-1));
  const parentS = Array.from({ length: lineCount + 1 }, () => new Int32Array(frameCount + 1).fill(-1));
  const parentType = Array.from({ length: lineCount + 1 }, () => new Int8Array(frameCount + 1).fill(0));
  costs[0][0] = 0;

  for (let line = 1; line <= lineCount; line++) {
    const weighted = new Float64Array(frameCount + 1).fill(Infinity);
    const weightedArgmin = new Int32Array(frameCount + 1).fill(-1);
    let runningMin = Infinity;
    let runningArgmin = -1;
    for (let frame = 0; frame <= frameCount; frame++) {
      const previous = costs[line - 1][frame];
      if (Number.isFinite(previous) && previous - gapPrefix[frame] < runningMin) {
        runningMin = previous - gapPrefix[frame];
        runningArgmin = frame;
      }
      weighted[frame] = runningMin;
      weightedArgmin[frame] = runningArgmin;
      if (Number.isFinite(costs[line - 1][frame]) && costs[line - 1][frame] + skipPenalty < costs[line][frame]) {
        costs[line][frame] = costs[line - 1][frame] + skipPenalty;
        parentType[line][frame] = 1;
      }
    }
    for (let end = minLength; end <= frameCount; end++) {
      const startFloor = Math.max(0, end - maxLength);
      let best = costs[line][end];
      let bestG = -1;
      let bestS = -1;
      for (let start = startFloor; start <= end - minLength; start++) {
        if (!Number.isFinite(weighted[start])) continue;
        const cost =
          weighted[start] +
          gapPrefix[start] +
          segmentCost(
            activity,
            start,
            end,
            expectedLength,
            durationWeight,
            boundaryWeight,
            mismatchWeight,
            evidencePrefix,
          );
        if (cost < best) {
          best = cost;
          bestG = start;
          bestS = weightedArgmin[start];
        }
      }
      if (best < costs[line][end]) {
        costs[line][end] = best;
        parentG[line][end] = bestG;
        parentS[line][end] = bestS;
        parentType[line][end] = 0;
      }
    }
  }

  let totalCost = Infinity;
  let finalEnd = -1;
  for (let end = minLength; end <= frameCount; end++) {
    const total = costs[lineCount][end] + (gapPrefix[frameCount] - gapPrefix[end]);
    if (total < totalCost) {
      totalCost = total;
      finalEnd = end;
    }
  }
  if (!Number.isFinite(totalCost) || finalEnd < 0) return null;

  const placements = new Array(lineCount).fill(null);
  let end = finalEnd;
  for (let line = lineCount; line >= 1; line--) {
    if (parentType[line][end] === 1) {
      placements[line - 1] = { type: "skip" };
      continue;
    }
    const g = parentG[line][end];
    const s = parentS[line][end];
    placements[line - 1] = { type: "segment", start: g, end };
    end = s;
  }
  return { totalCost, placements };
}

function buildGapRegions(placements, frameCount) {
  const regions = [];
  let cursor = 0;
  for (const placement of placements) {
    if (placement?.type !== "segment") continue;
    if (placement.start > cursor) regions.push({ startFrame: cursor, endFrame: placement.start });
    cursor = placement.end;
  }
  if (cursor < frameCount) regions.push({ startFrame: cursor, endFrame: frameCount });
  return regions;
}

function hasAdjacentLargeGap(gapRegions, segment, perFrame, minimumSeconds) {
  return gapRegions.some((region) => {
    const adjacent = region.endFrame === segment.startFrame || region.startFrame === segment.endFrame;
    return adjacent && (region.endFrame - region.startFrame) * perFrame >= minimumSeconds;
  });
}

function refusal(base, lines, frameCount, duration, reason) {
  return {
    ...base,
    segments: [],
    linePlacements: lines.map((line, index) => ({
      lineIndex: index,
      startTime: null,
      endTime: null,
      skipped: true,
      confidence: 0,
      reviewRequired: true,
      reasons: [reason],
    })),
    gapRegions: [],
    skippedLineCount: lines.length,
    cost: Infinity,
    frameRate: frameCount / duration,
    refused: true,
    reason,
  };
}

function standardDeviation(values) {
  const mean = values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length);
  return Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / Math.max(1, values.length));
}

function median(values) {
  if (!values.length) return 0;
  const ordered = [...values].sort((left, right) => left - right);
  const middle = Math.floor(ordered.length / 2);
  return ordered.length % 2 ? ordered[middle] : (ordered[middle - 1] + ordered[middle]) / 2;
}

function clamp01(value) {
  return Math.max(0, Math.min(1, value));
}
