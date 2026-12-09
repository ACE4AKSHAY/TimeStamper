/**
 * Stable, platform-neutral public API for the reusable synchronization core.
 * Desktop UI code lives under src/ui/ and is intentionally not exported here.
 */
export { synchronize, ENGINE_VERSION, ENGINE_REGISTRY, listEngines } from "./engine.js";
export { createProject, createLine, createLyricsProvenance, normalizeText } from "./domain.js";
export { parseLyrics, linesToText, shiftLineWordsToStart } from "./lyrics.js";
export { exportLrc, lrcToSeconds, secondsToLrc } from "./lrc.js";
export { alignAutomatically, selectAutomaticRoute } from "./automatic-aligner.js";
export { validateAlignmentRequest, validateAlignmentResult, validateFormDescriptor } from "./contracts/index.js";
export { detectForm, detectLineScript } from "./forms/index.js";
export { retimeLrc, RETIME_LRC_VERSION } from "./retime-lrc.js";
export { buildEnginePlan, runAutoForm } from "./router/index.js";
export { addWordTimings, interpolateWordTimings, tokenizeWords } from "./word-timing.js";
export { exportEnhancedLrc } from "./enhanced-lrc.js";
export { applyStructureAwareChecks } from "./structure-check.js";
export {
  BetterLyricsProvider,
  LastWaveLyricsProvider,
  LrcLibProvider,
  LrcRedProvider,
  LyricsOvhProvider,
  OnlineLyricsProvider,
  WebLyricsSearchProvider,
  canUseOnlineSearch,
  createOnlineProviders,
  normalizeResult,
  parseArtistTitle,
  selectOnlineProviders,
} from "./online/online-provider.js";
export { OnlineLyricsCache } from "./online/online-cache.js";
export { createOnlineSearchCacheKey, searchOnlineLyrics } from "./online/online-search.js";
export { parseTimedLyrics, timedLinesToEnhancedLrc, timedLinesToLrc, timingLevel } from "./online/lyric-normalizer.js";
export {
  alignCtcEmissions,
  createSeparatorFromPlugin,
  describePlugin,
  discoverPlugins,
  runPlugin,
  validatePlugin,
  verifyManifest,
} from "./plugins/index.js";
export {
  CORRECTION_SCHEMA_VERSION,
  createCorrectionJournal,
  createCorrectionRecord,
  deriveLearningHints,
  deserializeCorrections,
  serializeCorrections,
  summarizeCorrections,
  validateCorrectionRecord,
} from "./learning/correction-store.js";
