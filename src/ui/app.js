import { createLine, createLyricsProvenance, createProject } from "../domain.js";
import { parseLyrics, linesToText, shiftLineWordsToStart } from "../lyrics.js";
import { exportLrc, secondsToLrc } from "../lrc.js";
import { exportEnhancedLrc } from "../enhanced-lrc.js";
import { deserializeProject, downloadText, openText, saveText, serializeProject } from "../storage.js";
import { ProjectLogger } from "../logger.js";
import { DEFAULT_SETTINGS, applySettings, loadSettings, saveSettings } from "./settings.js";
import { createEnergyInitialTimeline } from "../energy-aligner.js";
import { parseEditorTime } from "../time-utils.js";
import {
  canUseOnlineSearch,
  createOnlineProviders,
  parseArtistTitle,
  selectOnlineProviders,
} from "../online/online-provider.js";
import { OnlineLyricsCache } from "../online/online-cache.js";
import { createOnlineSearchCacheKey, searchOnlineLyrics as searchOnlineSources } from "../online/online-search.js";
import { timedLinesToEnhancedLrc, timedLinesToLrc } from "../online/lyric-normalizer.js";
import { synchronize } from "../engine.js";
import { extractSpectralFluxProfile, extractVoicednessProfile } from "../audio-profiles.js";
import {
  createHistory,
  filterTimelineLines,
  formatConfidence,
  summarizeAlignmentResult,
  TIMELINE_FILTERS,
} from "./alignment-panel.js";

const $ = (id) => document.getElementById(id);
let project = createProject();
let audioUrl = null;
let audioFile = null;
let selectedId = null;
let peaks = [];
let energyProfile = [];
let spectralFluxProfile = [];
let voicednessProfile = [];
let waveformDragging = false;
let scanTimer = null;
let scanWasPlaying = false;
let toastTimer = null;
let settings = loadSettings();
let onlineResults = [];
let onlineSearchBusy = false;
let onlineSearchAbortController = null;
let onlineOperation = "search";
let onlineSearchContext = null;
let onlineProviderErrors = [];
let referenceAudio = null;
let referenceLyrics = null;
let alignmentWorker = null;
let alignmentRequestId = null;
let alignmentResult = null;
let timelineFilter = TIMELINE_FILTERS.all;
let history = createHistory(project);
const log = new ProjectLogger(renderLog);
const audio = $("audio");
const onlineCache = new OnlineLyricsCache();
const timelineLines = () => project.timeline.lines;
const timestamp = (time) => (Number.isFinite(time) ? secondsToLrc(time) : "—");
const lyricOffsetSeconds = () => (Number(project.lyrics?.offsetMs) || 0) / 1000;
const effectiveLineTime = (line) =>
  Number.isFinite(line?.startTime) ? Math.max(0, line.startTime + lyricOffsetSeconds()) : null;
const safeName = (value) =>
  (value || "lyricsync-project").replace(/[<>:"/\\|?*]+/gu, "-").trim() || "lyricsync-project";

function formatClock(seconds) {
  const safe = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  const hours = Math.floor(safe / 3600),
    minutes = Math.floor(safe / 60) % 60,
    wholeSeconds = Math.floor(safe) % 60,
    milliseconds = Math.floor((safe % 1) * 1000);
  return `${hours ? `${String(hours).padStart(2, "0")}:` : ""}${String(minutes).padStart(2, "0")}:${String(wholeSeconds).padStart(2, "0")}.${String(milliseconds).padStart(3, "0")}`;
}

function activeStampTime() {
  const typed = $("stamp-time").value.trim();
  return typed ? parseEditorTime(typed) : audio.currentTime;
}
function adjustmentSeconds() {
  return Math.max(0.001, Number($("adjust-ms").value) / 1000 || 0.1);
}
function updateMetadata() {
  ["title", "artist", "album", "language"].forEach((key) => {
    project.metadata[key] = $(key).value.trim();
  });
}
function showToast(message, level = "info") {
  const toast = $("toast");
  toast.textContent = message;
  toast.className = `toast visible ${level}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.className = "toast";
  }, 2600);
}
function commitHistory() {
  history.commit(project);
  updateHistoryControls();
}
function resetHistory() {
  history = createHistory(project);
  updateHistoryControls();
}
function updateHistoryControls() {
  $("undo-edit").disabled = !history.canUndo();
  $("redo-edit").disabled = !history.canRedo();
}
function renderAlignmentSummary() {
  const summary = summarizeAlignmentResult(alignmentResult);
  const panel = $("alignment-summary");
  panel.dataset.status = summary.status;
  panel.replaceChildren();
  const message = document.createElement("span");
  message.textContent = summary.message;
  panel.append(message);
  if (summary.total) {
    const detail = document.createElement("small");
    detail.textContent = `Engine: ${summary.engine} · ${summary.reviewed}/${summary.total} flagged`;
    panel.append(detail);
  }
  if (summary.reasons.length) {
    const reason = document.createElement("small");
    reason.textContent = `Why: ${summary.reasons.slice(0, 2).join("; ")}`;
    panel.append(reason);
  }
}
function restoreHistoryState(snapshot) {
  if (!snapshot) return false;
  project = snapshot;
  selectedId = project.timeline.lines[0]?.id || null;
  alignmentResult = null;
  render();
  return true;
}
function undoEdit() {
  if (!restoreHistoryState(history.undo(project))) showToast("Nothing to undo.", "warning");
}
function redoEdit() {
  if (!restoreHistoryState(history.redo(project))) showToast("Nothing to redo.", "warning");
}
function normalizedShortcut(key) {
  if (key === " ") return "Space";
  if (key.length === 1) return key.toUpperCase();
  return key;
}
function shortcutLabel(key) {
  return key === "ArrowLeft" ? "←" : key === "ArrowRight" ? "→" : key === "Escape" ? "Esc" : key;
}
function seekToTime(seconds) {
  if (!audio.duration || !Number.isFinite(seconds)) return;
  const bounded = Math.max(0, Math.min(audio.duration, seconds));
  audio.currentTime = bounded;
  updatePositionDisplays(bounded);
  renderWaveform();
  return bounded;
}
function selectLine(line, seek = true) {
  selectedId = line.id;
  if (seek && Number.isFinite(effectiveLineTime(line))) seekToTime(effectiveLineTime(line));
  renderTimeline();
}
function scrollSelectedLineIntoView() {
  requestAnimationFrame(() => {
    const selected = $("timeline").querySelector("tr.selected");
    selected?.scrollIntoView({ block: "nearest", behavior: settings.reduceMotion ? "auto" : "smooth" });
  });
}
function previousTimestamp(line) {
  const index = timelineLines().indexOf(line);
  return index > 0 ? effectiveLineTime(timelineLines()[index - 1]) : null;
}
function acceptsTimestamp(line, seconds) {
  const previous = previousTimestamp(line);
  if (Number.isFinite(previous) && seconds < previous) {
    showToast(`Line ${line.order + 1} must be at or after the previous line (${formatClock(previous)}).`, "warning");
    return false;
  }
  return true;
}

function render() {
  ["title", "artist", "album", "language"].forEach((key) => {
    $(key).value = project.metadata[key] || "";
  });
  $("lyric-offset").value = String(Number(project.lyrics?.offsetMs) || 0);
  $("lyrics-text").value = linesToText(project.lyrics.lines);
  $("lyrics-status").textContent = `${project.lyrics.lines.length} lyric line(s) loaded`;
  const provenance = project.lyrics.provenance;
  const provenanceElement = $("lyrics-provenance");
  provenanceElement.replaceChildren();
  provenanceElement.append(
    document.createTextNode(
      provenance
        ? `Source: ${provenance.providerName} · ${provenance.resultKind}${provenance.retrievedAt ? ` · ${new Date(provenance.retrievedAt).toLocaleString()}` : ""}`
        : "Source: local text or file",
    ),
  );
  const attributionUrl = safeExternalUrl(provenance?.attributionUrl);
  if (attributionUrl) {
    const creditLink = document.createElement("a");
    creditLink.href = attributionUrl;
    creditLink.target = "_blank";
    creditLink.rel = "noopener noreferrer";
    creditLink.textContent = ` · Credit: ${provenance.attributionLabel || provenance.providerName}`;
    provenanceElement.append(creditLink);
  }
  $("audio-status").textContent = project.audio.name
    ? `${project.audio.name}${project.audio.duration ? ` · ${formatClock(project.audio.duration)}` : ""}`
    : "No audio selected";
  const enabled = Boolean(project.audio.name);
  $("export-enhanced-lrc").disabled = !timelineLines().some(
    (line) => Number.isFinite(line.startTime) && line.words?.some((word) => Number.isFinite(word.startTime)),
  );
  $("remove-audio").disabled = !enabled;
  $("remove-lyrics").disabled = !timelineLines().length;
  [
    "reset-audio",
    "rewind",
    "play-toggle",
    "fast-forward",
    "seek",
    "jump-to-time",
    "stamp",
    "shift-earlier",
    "shift-later",
  ].forEach((id) => {
    $(id).disabled = !enabled;
  });
  $("auto-timestamp").disabled = !enabled || !timelineLines().length || !energyProfile.length;
  $("automatic-timestamp").disabled = !enabled || !timelineLines().length || !energyProfile.length;
  $("timeline-filter").value = timelineFilter;
  renderAlignmentSummary();
  updateHistoryControls();
  renderTimeline();
  renderWaveform();
  updatePositionDisplays();
  renderOnlineSearch();
  renderReferenceAlignment();
}

function renderReferenceAlignment() {
  const run = $("run-reference-alignment");
  const cancel = $("cancel-reference-alignment");
  const progress = $("alignment-progress");
  const status = $("alignment-status");
  if (!run || !cancel || !progress || !status) return;
  const ready = Boolean(
    audioFile &&
    referenceAudio &&
    referenceLyrics?.starts?.length &&
    timelineLines().length === referenceLyrics.starts.length,
  );
  run.disabled = alignmentRequestId !== null || !ready;
  cancel.disabled = alignmentRequestId === null;
  if (alignmentRequestId === null && !ready)
    status.textContent =
      referenceLyrics && timelineLines().length !== referenceLyrics.starts.length
        ? `Line count mismatch: target ${timelineLines().length}, reference ${referenceLyrics.starts.length}`
        : "Waiting for verified reference inputs";
  $("reference-audio-status").textContent = referenceAudio
    ? `${referenceAudio.name} · ${formatClock(referenceAudio.duration)}`
    : "No reference selected";
  $("reference-lyrics-status").textContent = referenceLyrics
    ? `${referenceLyrics.starts.length} timestamped line(s)`
    : "No reference timestamps selected";
}

async function decodeMono(file) {
  const context = new AudioContext();
  try {
    const buffer = await context.decodeAudioData(await file.arrayBuffer());
    const samples = new Float32Array(buffer.length);
    for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
      const data = buffer.getChannelData(channel);
      for (let index = 0; index < data.length; index++) samples[index] += data[index] / buffer.numberOfChannels;
    }
    return { samples, sampleRate: buffer.sampleRate, duration: buffer.duration, name: file.name };
  } finally {
    await context.close();
  }
}

async function loadReferenceAudio(file) {
  try {
    referenceAudio = await decodeMono(file);
    log.info(`Reference audio decoded: ${file.name}.`);
    renderReferenceAlignment();
  } catch (error) {
    referenceAudio = null;
    log.warning(`Reference audio could not be decoded: ${error.message}`);
    showToast(`Reference audio could not be decoded: ${error.message}`, "warning");
    renderReferenceAlignment();
  }
}

async function loadReferenceLyrics(file) {
  try {
    const parsed = parseLyrics(await file.text(), "reference-lrc");
    const starts = parsed.lines.map((line) => line.startTime);
    if (
      !starts.length ||
      starts.some((value, index) => !Number.isFinite(value) || (index > 0 && value < starts[index - 1]))
    )
      throw new Error("Reference lyrics must contain ordered timestamps on every line.");
    referenceLyrics = { name: file.name, starts };
    log.info(`Verified reference LRC loaded: ${file.name}.`);
    renderReferenceAlignment();
  } catch (error) {
    referenceLyrics = null;
    log.warning(`Reference LRC could not be loaded: ${error.message}`);
    showToast(`Reference LRC could not be loaded: ${error.message}`, "warning");
    renderReferenceAlignment();
  }
}

function clearReferenceAudio() {
  referenceAudio = null;
  $("reference-audio-file").value = "";
  log.info("Reference audio removed.");
  renderReferenceAlignment();
}
function clearReferenceLyrics() {
  referenceLyrics = null;
  $("reference-lyrics-file").value = "";
  log.info("Reference LRC removed.");
  renderReferenceAlignment();
}

function finishReferenceAlignment() {
  alignmentWorker?.terminate();
  alignmentWorker = null;
  alignmentRequestId = null;
  renderReferenceAlignment();
}

function cancelReferenceAlignment() {
  if (!alignmentWorker || !alignmentRequestId) return;
  alignmentWorker.terminate();
  alignmentWorker = null;
  alignmentRequestId = null;
  $("alignment-status").textContent = "Alignment cancelled";
  log.info("Reference-assisted alignment cancelled.");
  renderReferenceAlignment();
}

async function runReferenceAlignment() {
  if (!audioFile || !referenceAudio || !referenceLyrics?.starts?.length) {
    showToast("Choose target audio, reference audio and a fully timestamped reference LRC first.", "warning");
    return;
  }
  if (timelineLines().length !== referenceLyrics.starts.length) {
    showToast(
      `Reference and target must have the same line count (${referenceLyrics.starts.length} required).`,
      "warning",
    );
    return;
  }
  try {
    const target = await decodeMono(audioFile);
    const requestId = crypto.randomUUID();
    alignmentRequestId = requestId;
    $("alignment-progress").value = 0;
    $("alignment-status").textContent = "Preparing MFCC templates…";
    renderReferenceAlignment();
    alignmentWorker = new Worker(new URL("../alignment-worker.js", import.meta.url), { type: "module" });
    alignmentWorker.onmessage = (event) => {
      const message = event.data || {};
      if (message.requestId !== alignmentRequestId) return;
      if (message.type === "progress") {
        $("alignment-progress").value = Math.max(0, Math.min(1, Number(message.progress?.fraction) || 0));
        $("alignment-status").textContent =
          message.progress?.phase === "template-dtw"
            ? `Aligning line ${Math.min(message.progress.completedLines + 1, message.progress.totalLines)} of ${message.progress.totalLines}…`
            : "Aligning reference…";
        return;
      }
      if (message.type === "complete") {
        const current = timelineLines();
        project.timeline.lines = message.result.lines.map((line, index) => {
          const merged = { ...current[index], ...line, manuallyCorrected: false };
          updateLineStart(merged, line.startTime, current[index].startTime);
          return merged;
        });
        project.lyrics.lines = project.timeline.lines;
        selectedId = project.timeline.lines[0]?.id || null;
        $("alignment-progress").value = 1;
        $("alignment-status").textContent = "Reference-assisted alignment complete. Review before export.";
        log.info(`Reference-assisted MFCC/DTW alignment completed for ${project.timeline.lines.length} line(s).`);
        finishReferenceAlignment();
        render();
        return;
      }
      if (message.type === "error") {
        const cancelled = message.error?.name === "AbortError";
        $("alignment-status").textContent = cancelled ? "Alignment cancelled" : "Alignment failed";
        if (cancelled) log.info("Reference-assisted alignment cancelled.");
        else {
          log.warning(`Reference-assisted alignment failed: ${message.error?.message || "unknown error"}`);
          showToast(`Alignment failed: ${message.error?.message || "unknown error"}`, "warning");
        }
        finishReferenceAlignment();
      }
    };
    alignmentWorker.onerror = (event) => {
      log.warning(`Alignment worker failed: ${event.message || "unknown error"}`);
      showToast("Alignment worker failed. The manual workflow is still available.", "warning");
      finishReferenceAlignment();
    };
    const referenceBuffer = referenceAudio.samples.slice().buffer;
    const targetBuffer = target.samples.buffer;
    alignmentWorker.postMessage(
      {
        type: "align-reference",
        requestId,
        payload: {
          lyrics: timelineLines(),
          duration: target.duration,
          referenceSamples: referenceBuffer,
          targetSamples: targetBuffer,
          referenceSampleRate: referenceAudio.sampleRate,
          targetSampleRate: target.sampleRate,
          referenceStarts: referenceLyrics.starts,
          referenceDuration: referenceAudio.duration,
          parameters: { options: { dtwImplementation: "banded", useReferenceAnchors: true } },
        },
      },
      [referenceBuffer, targetBuffer],
    );
  } catch (error) {
    log.warning(`Reference alignment preparation failed: ${error.message}`);
    showToast(`Reference alignment preparation failed: ${error.message}`, "warning");
    finishReferenceAlignment();
  }
}

function onlineQuery() {
  return [project.metadata.artist, project.metadata.title].filter(Boolean).join(" - ");
}

function activeOnlineProviders() {
  return selectOnlineProviders(
    createOnlineProviders({
      lrcRed: { contact: settings.onlineContactEmail },
      betterLyrics: { apiKey: settings.betterLyricsApiKey },
      lastWave: {},
    }),
    settings.onlineSources,
  );
}

function renderOnlineSearch() {
  const status = $("online-status");
  const button = $("online-search");
  const query = $("online-query");
  const results = $("online-results");
  if (!status || !button || !query || !results) return;
  const enabled = canUseOnlineSearch(settings);
  if (!query.value.trim() && onlineQuery()) query.value = onlineQuery();
  button.disabled = !enabled || onlineSearchBusy;
  button.textContent = onlineSearchBusy
    ? onlineOperation === "fetch"
      ? "Fetching lyrics…"
      : "Searching…"
    : "Search lyrics online";
  const cancel = $("online-cancel");
  if (cancel) cancel.disabled = !onlineSearchBusy;
  const active = activeOnlineProviders();
  const baseStatus = !settings.onlineSearchEnabled
    ? "Disabled by default"
    : globalThis.navigator?.onLine === false
      ? "Offline"
      : active.length
        ? `Enabled · ${active.map((provider) => provider.displayName).join(" + ")}`
        : "No sources selected";
  const errorStatus = onlineProviderErrors.length
    ? ` · ${onlineProviderErrors.map(({ name, message }) => `${name}: ${message}`).join("; ")}`
    : "";
  status.textContent = `${baseStatus}${errorStatus}`;
  results.replaceChildren(
    ...onlineResults.map((result, index) => {
      const item = document.createElement("div");
      item.className = "online-result";
      const details = document.createElement("div");
      const title = document.createElement("strong");
      title.textContent = result.title || "Untitled";
      const meta = document.createElement("span");
      meta.textContent =
        [result.providerName, result.artist, result.album, result.timingLevel ? `${result.timingLevel}-timed` : ""]
          .filter(Boolean)
          .join(" · ") || "Unknown source";
      details.append(title, meta);
      const attributionUrl = safeExternalUrl(result.attribution?.url);
      if (attributionUrl) {
        const credit = document.createElement("a");
        credit.href = attributionUrl;
        credit.target = "_blank";
        credit.rel = "noopener noreferrer";
        credit.textContent = `${result.attribution.label} · ${result.attribution.url}`;
        details.append(credit);
      } else if (safeExternalUrl(result.sourceUrl) && result.resultKind !== "link") {
        const source = document.createElement("a");
        source.href = safeExternalUrl(result.sourceUrl);
        source.target = "_blank";
        source.rel = "noopener noreferrer";
        source.textContent = `View source · ${result.providerName}`;
        details.append(source);
      }
      if (Number.isFinite(result.score)) {
        const reason = document.createElement("small");
        reason.textContent = `Match ${result.score}/100 · ${result.matchReason}`;
        details.append(reason);
      }
      const actions = document.createElement("div");
      actions.className = "result-actions";
      const use = document.createElement("button");
      use.type = "button";
      const providerCanFetch = ["lrc-red", "better-lyrics", "lastwave-lyrics"].includes(result.providerId);
      const hasLyrics = Boolean(onlineLyricsText(result));
      if (result.resultKind === "link") use.textContent = "Open source";
      else if (!hasLyrics && providerCanFetch) use.textContent = "Fetch lyrics";
      else if (result.timingLevel === "word" || result.syncedLyrics)
        use.textContent = `Use timed lyrics · ${result.providerName}`;
      else use.textContent = "Use lyrics";
      use.disabled = onlineSearchBusy || (result.resultKind !== "link" && !hasLyrics && !providerCanFetch);
      use.addEventListener("click", () =>
        result.resultKind === "link"
          ? safeExternalUrl(result.sourceUrl) &&
            window.open(safeExternalUrl(result.sourceUrl), "_blank", "noopener,noreferrer")
          : useOnlineResult(result),
      );
      actions.append(use);
      if (hasLyrics) {
        const copy = document.createElement("button");
        copy.type = "button";
        copy.textContent = "Copy text";
        copy.addEventListener("click", () => copyOnlineResult(result));
        actions.append(copy);
      }
      item.append(details, actions);
      return item;
    }),
  );
}

async function copyOnlineResult(result) {
  const text = onlineLyricsText(result);
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    showToast(`Copied lyrics from ${result.providerName}.`);
  } catch {
    showToast("Clipboard access was unavailable. Use the import button instead.", "warning");
  }
}

async function searchOnlineLyrics() {
  if (!settings.onlineSearchEnabled) {
    showToast("Enable online lyrics search in Settings first.", "warning");
    return;
  }
  if (globalThis.navigator?.onLine === false) {
    showToast("No internet connection. Offline editing is still available.", "warning");
    return;
  }
  const providers = activeOnlineProviders();
  if (!providers.length) {
    showToast("Select at least one online source in Settings.", "warning");
    return;
  }
  const query = $("online-query").value.trim() || onlineQuery();
  if (!query) {
    showToast("Enter a song title or artist to search.", "warning");
    return;
  }
  onlineSearchBusy = true;
  onlineOperation = "search";
  onlineResults = [];
  onlineProviderErrors = [];
  renderOnlineSearch();
  onlineSearchAbortController = new AbortController();
  try {
    const context = {
      artist: project.metadata.artist,
      title: project.metadata.title,
      album: project.metadata.album,
      duration: project.audio.duration,
      audioName: project.audio.name,
    };
    const queryMatch = parseArtistTitle(query, context);
    const searchContext = { ...context, ...queryMatch };
    onlineSearchContext = { query, context: searchContext };
    const { results } = await searchOnlineSources({
      providers,
      cache: onlineCache,
      query,
      context: searchContext,
      signal: onlineSearchAbortController.signal,
      onProviderError: (provider, error) => {
        const message = error?.message || "request failed";
        onlineProviderErrors.push({ name: provider.displayName, message });
        log.warning(`${provider.displayName} search failed: ${message}`);
      },
    });
    if (onlineSearchAbortController.signal.aborted) {
      onlineResults = [];
      log.info("Online lyric search cancelled.");
      return;
    }
    onlineResults = results;
    if (!onlineResults.length) showToast("No online lyric matches found. Try Artist - Title.", "warning");
    else log.info(`Found ${onlineResults.length} optional result(s) across ${providers.length} selected sources.`);
  } catch (error) {
    if (error.name !== "AbortError") {
      log.warning(`Online lyric search failed: ${error.message}`);
      showToast(`Online search failed: ${error.message}`, "warning");
    }
  } finally {
    onlineSearchBusy = false;
    onlineSearchAbortController = null;
    renderOnlineSearch();
  }
}

function cancelOnlineSearch() {
  if (!onlineSearchAbortController) return;
  onlineSearchAbortController.abort();
  showToast("Cancelling online search…");
}

async function useOnlineResult(result) {
  if (timelineLines().length && !confirm("Replace the current lyrics and timeline with this online result?")) return;
  let selectedResult = result;
  if (!onlineLyricsText(selectedResult)) {
    const provider = activeOnlineProviders().find((candidate) => candidate.id === result.providerId);
    if (!provider?.fetchLyrics) {
      showToast("This result has no lyrics to import.", "warning");
      return;
    }
    onlineSearchBusy = true;
    onlineOperation = "fetch";
    onlineSearchAbortController = new AbortController();
    renderOnlineSearch();
    try {
      selectedResult = await provider.fetchLyrics(result, { signal: onlineSearchAbortController.signal });
      const resultIndex = onlineResults.findIndex(
        (item) => item.providerId === result.providerId && item.id === result.id,
      );
      if (resultIndex >= 0) onlineResults[resultIndex] = selectedResult;
      if (onlineSearchContext) {
        onlineCache.set(
          result.providerId,
          createOnlineSearchCacheKey(onlineSearchContext.query, onlineSearchContext.context),
          onlineResults.filter((item) => item.providerId === result.providerId),
        );
      }
    } catch (error) {
      if (error.name === "AbortError") showToast("Lyrics fetch cancelled.");
      else {
        showToast(`${result.providerName} could not fetch lyrics: ${error.message}`, "warning");
        log.warning(`${result.providerName} lyric fetch failed: ${error.message}`);
      }
      return;
    } finally {
      onlineSearchBusy = false;
      onlineOperation = "search";
      onlineSearchAbortController = null;
      renderOnlineSearch();
    }
  }
  const text = onlineLyricsText(selectedResult);
  if (!text) {
    showToast("This source returned no lyrics that LyricSync can import.", "warning");
    return;
  }
  if (selectedResult.title) project.metadata.title = selectedResult.title;
  if (selectedResult.artist) project.metadata.artist = selectedResult.artist;
  if (selectedResult.album) project.metadata.album = selectedResult.album;
  loadLyrics(
    text,
    selectedResult.syncedLyrics || selectedResult.timedLines?.length ? "online-lrc" : "online-txt",
    createLyricsProvenance({
      providerId: selectedResult.providerId,
      providerName: selectedResult.providerName,
      sourceUrl: selectedResult.sourceUrl || onlineSourceUrl(selectedResult.providerId),
      attributionLabel: selectedResult.attribution?.label,
      attributionUrl: selectedResult.attribution?.url,
      resultKind: selectedResult.resultKind,
      query: `${selectedResult.artist || ""} - ${selectedResult.title || ""}`.replace(/^ - | - $/gu, ""),
    }),
  );
  onlineResults = [];
  showToast(
    selectedResult.syncedLyrics || selectedResult.timedLines?.length
      ? `Timed lyrics imported from ${selectedResult.providerName || "the online source"}.`
      : `Plain lyrics imported from ${selectedResult.providerName || "the online source"}. Review and timestamp them.`,
  );
  log.info(`Imported optional online lyrics for ${selectedResult.title || "selected result"}.`);
  render();
}

function onlineLyricsText(result) {
  const synced = String(result?.syncedLyrics || "").trim();
  if (result?.timedLines?.some((line) => line.words?.length)) return timedLinesToEnhancedLrc(result.timedLines);
  if (synced.startsWith("<") && result?.timedLines?.length) return timedLinesToLrc(result.timedLines);
  if (synced && !synced.startsWith("<")) return synced;
  if (result?.timedLines?.length) return timedLinesToLrc(result.timedLines);
  return String(result?.plainLyrics || "").trim();
}

function safeExternalUrl(value) {
  try {
    const url = new URL(String(value || ""));
    return url.protocol === "https:" ? url.href : "";
  } catch {
    return "";
  }
}

function onlineSourceUrl(providerId) {
  return (
    {
      lrclib: "https://lrclib.net/",
      "lyrics-ovh": "https://lyrics.ovh/",
      "lrc-red": "https://lrc.red/",
      "better-lyrics": "https://betterlyrics.org/",
      "lastwave-lyrics": "https://clashgram.org/",
    }[providerId] || ""
  );
}

function renderTimeline() {
  const visibleLines = filterTimelineLines(timelineLines(), timelineFilter);
  $("timeline").replaceChildren(
    ...visibleLines.map((line) => {
      const index = timelineLines().indexOf(line);
      const tr = document.createElement("tr");
      tr.className = line.id === selectedId ? "selected" : "";
      const confidence = formatConfidence(line.confidence);
      const confidenceClass =
        confidence === "—" ? "confidence-none" : Number(line.confidence) >= 0.75 ? "confidence-high" : "confidence-low";
      tr.innerHTML = `<td>${index + 1}</td><td><input class="time-input" aria-label="Timestamp for line ${index + 1}" value="${Number.isFinite(effectiveLineTime(line)) ? formatClock(effectiveLineTime(line)) : ""}" placeholder="mm:ss.mmm" title="mm:ss.mmm or mm:ss:mmm" inputmode="numeric"></td><td class="${confidenceClass}" title="${line.reviewRequired ? (line.reasons || []).join("; ") || "Review this line" : "No review flag"}">${confidence}${line.reviewRequired ? " · review" : ""}</td><td class="line-text"></td><td class="row-actions"><button data-action="stamp" aria-label="Stamp chosen time" title="Stamp chosen time">⏱</button> <button data-action="clear" aria-label="Clear timestamp" title="Clear timestamp">⌫</button> <button data-action="insert" aria-label="Insert empty line after" title="Insert empty line after">＋</button> <button data-action="duplicate" aria-label="Duplicate line" title="Duplicate line">⧉</button> <button data-action="delete" aria-label="Delete lyric line" title="Delete lyric line">✕</button></td>`;
      tr.querySelector(".line-text").textContent = line.originalText;
      tr.addEventListener("click", (event) => {
        if (!event.target.matches("input,button")) selectLine(line);
      });
      tr.querySelector(".line-text").addEventListener("click", () => selectLine(line));
      tr.querySelector("input").addEventListener("click", () => {
        if (selectedId !== line.id) selectLine(line);
        else if (Number.isFinite(effectiveLineTime(line))) seekToTime(effectiveLineTime(line));
      });
      tr.querySelector("input").addEventListener("change", (event) => setTimestamp(line, event.target.value));
      tr.querySelector('[data-action="stamp"]').addEventListener("click", () => stamp(line));
      tr.querySelector('[data-action="clear"]').addEventListener("click", () => {
        line.startTime = null;
        line.manuallyCorrected = true;
        commitHistory();
        log.info(`Cleared timestamp for line ${index + 1}`);
        showToast(`Cleared timestamp for line ${index + 1}.`);
        render();
      });
      tr.querySelector('[data-action="insert"]').addEventListener("click", () => insertLineAfter(index, ""));
      tr.querySelector('[data-action="duplicate"]').addEventListener("click", () =>
        insertLineAfter(index, line.originalText, line.startTime),
      );
      tr.querySelector('[data-action="delete"]').addEventListener("click", () => deleteLine(index));
      return tr;
    }),
  );
  scrollSelectedLineIntoView();
}

function deleteLine(index) {
  const lines = timelineLines();
  const [removed] = lines.splice(index, 1);
  lines.forEach((item, order) => {
    item.order = order;
  });
  project.lyrics.lines = lines;
  selectedId = lines[index]?.id || lines[index - 1]?.id || null;
  log.info(`Deleted lyric line ${index + 1}: ${removed?.originalText || "(empty)"}`);
  showToast(`Deleted lyric line ${index + 1}.`);
  commitHistory();
  render();
}

function insertLineAfter(index, text, startTime = null) {
  const line = createLine(text, index + 1);
  line.startTime = startTime;
  line.source = "manual";
  line.manuallyCorrected = true;
  timelineLines().splice(index + 1, 0, line);
  timelineLines().forEach((item, order) => {
    item.order = order;
  });
  project.lyrics.lines = timelineLines();
  selectedId = line.id;
  log.info(text ? `Duplicated line ${index + 1}.` : `Inserted empty line after line ${index + 1}.`);
  commitHistory();
  render();
}

function setTimestamp(line, value) {
  const seconds = parseEditorTime(value);
  if (seconds === null) {
    const message = `Invalid timestamp “${value}”. Use mm:ss.mmm, mm:ss:mmm, hh:mm:ss.mmm, or seconds.`;
    log.warning(message);
    showToast(message, "warning");
    renderTimeline();
    return;
  }
  if (Number.isFinite(audio.duration) && seconds > audio.duration) {
    const message = `Timestamp ${formatClock(seconds)} is beyond the audio duration (${formatClock(audio.duration)}).`;
    log.warning(message);
    showToast(message, "warning");
    renderTimeline();
    return;
  }
  if (!acceptsTimestamp(line, seconds)) {
    renderTimeline();
    return;
  }
  updateLineStart(line, seconds - lyricOffsetSeconds());
  line.manuallyCorrected = true;
  commitHistory();
  selectedId = line.id;
  log.info(`Set timestamp for line ${line.order + 1} to ${formatClock(seconds)}`);
  render();
}

function stamp(line = timelineLines().find((item) => item.id === selectedId)) {
  if (!line) {
    log.warning("Select a lyric line before stamping.");
    return;
  }
  const time = activeStampTime();
  if (time === null) {
    const message = "The stamp time is invalid. Use mm:ss.mmm, mm:ss:mmm, hh:mm:ss.mmm, or seconds.";
    log.warning(message);
    showToast(message, "warning");
    return;
  }
  const currentIndex = timelineLines().indexOf(line);
  const boundedTime = Math.min(time, audio.duration || time);
  if (!acceptsTimestamp(line, boundedTime)) return;
  updateLineStart(line, boundedTime - lyricOffsetSeconds());
  line.manuallyCorrected = true;
  commitHistory();
  selectedId = timelineLines()[currentIndex + 1]?.id || line.id;
  log.info(
    `Stamped line ${line.order + 1} at ${formatClock(boundedTime)}${selectedId !== line.id ? "; selected the next line." : ""}`,
  );
  render();
}

function shiftSelected(direction) {
  const line = timelineLines().find((item) => item.id === selectedId);
  if (!line || !Number.isFinite(line.startTime)) {
    log.warning("Select a timestamped line to adjust it.");
    return;
  }
  const delta = direction * adjustmentSeconds();
  const nextTime = Math.max(0, effectiveLineTime(line) + delta);
  if (!acceptsTimestamp(line, nextTime)) return;
  updateLineStart(line, nextTime - lyricOffsetSeconds());
  line.manuallyCorrected = true;
  commitHistory();
  log.info(`Adjusted line ${line.order + 1} by ${Math.round(delta * 1000)} ms`);
  render();
}

function updateLineStart(line, nextStartTime, previousStartTime = line.startTime) {
  Object.assign(line, shiftLineWordsToStart(line, nextStartTime, previousStartTime));
}

function createInitialTiming() {
  if (!energyProfile.length) {
    log.warning("Wait for the waveform and energy profile to finish loading.");
    return;
  }
  const currentLines = timelineLines();
  project.timeline.lines = createEnergyInitialTimeline(currentLines, energyProfile, audio.duration).map(
    (line, index) => {
      updateLineStart(line, line.startTime, currentLines[index].startTime);
      return line;
    },
  );
  project.lyrics.lines = project.timeline.lines;
  alignmentResult = null;
  commitHistory();
  selectedId = timelineLines()[0]?.id || null;
  log.info("Generated editable energy-based initial timestamps. Review every line before export.");
  render();
}

function createAutomaticTiming() {
  if (!energyProfile.length) {
    log.warning("Wait for the waveform and energy profile to finish loading.");
    return;
  }
  try {
    const sourceLines = timelineLines().map((line) => ({ ...line, text: line.originalText }));
    const timedLines = sourceLines.filter((line) => Number.isFinite(line.startTime));
    const result = synchronize({
      engine: "auto-form",
      lyrics: sourceLines,
      duration: audio.duration,
      parameters: {
        profiles: { energy: energyProfile, spectralFlux: spectralFluxProfile, voicedness: voicednessProfile },
        timedLyrics: timedLines.length ? { timedLines, timedWords: [] } : undefined,
        structureAware: true,
      },
    });
    alignmentResult = result;
    const currentLines = timelineLines();
    project.timeline.lines = result.lines.map((line, index) => {
      const merged = {
        ...currentLines[index],
        startTime: line.startTime,
        endTime: line.endTime,
        confidence: line.confidence,
        reviewRequired: line.reviewRequired,
        reasons: line.reasons,
        alignmentMethod: line.alignmentMethod,
      };
      updateLineStart(merged, line.startTime, currentLines[index].startTime);
      return merged;
    });
    project.lyrics.lines = project.timeline.lines;
    commitHistory();
    selectedId = result.lines[0]?.id || null;
    log.info(
      `Automatic timing selected ${result.engine} with ${result.diagnostics?.fusion?.candidateCount || 0} candidate engine(s). Review flagged lines before export.`,
    );
    showToast(`Automatic timing used ${result.engine}. Review flagged lines before export.`);
    render();
  } catch (error) {
    log.warning(`Automatic timing failed: ${error.message}`);
    showToast(`Automatic timing failed: ${error.message}`, "warning");
  }
}

async function loadAudio(file) {
  if (audioUrl) URL.revokeObjectURL(audioUrl);
  audioFile = file;
  audioUrl = URL.createObjectURL(file);
  audio.src = audioUrl;
  peaks = [];
  energyProfile = [];
  spectralFluxProfile = [];
  voicednessProfile = [];
  project.audio = {
    name: file.name,
    type: file.type,
    duration: null,
    sourceHint: "Select this audio file again after reopening the project.",
  };
  log.info(`Audio selected: ${file.name}`);
  render();
}

function removeAudio() {
  if (alignmentWorker) cancelReferenceAlignment();
  if (audioUrl) URL.revokeObjectURL(audioUrl);
  audioUrl = null;
  audioFile = null;
  audio.pause();
  audio.removeAttribute("src");
  audio.load();
  project.audio = { name: "", type: "", duration: null, sourceHint: "" };
  peaks = [];
  energyProfile = [];
  spectralFluxProfile = [];
  voicednessProfile = [];
  $("audio-file").value = "";
  commitHistory();
  log.info("Audio removed from the project.");
  showToast("Audio removed.");
  render();
}

function removeLyrics() {
  project.lyrics = { source: "manual", provenance: null, offsetMs: 0, lines: [] };
  project.timeline.lines = [];
  selectedId = null;
  $("lyrics-file").value = "";
  $("lyrics-text").value = "";
  commitHistory();
  log.info("Lyrics removed from the project.");
  showToast("Lyrics removed.");
  render();
}

function loadLyrics(text, source = "pasted", provenance = null) {
  const parsed = parseLyrics(text, source);
  project.lyrics = { source, provenance, offsetMs: 0, lines: parsed.lines };
  project.timeline.lines = parsed.lines;
  project.metadata.artist ||= parsed.metadata.ar || "";
  project.metadata.title ||= parsed.metadata.ti || "";
  project.metadata.album ||= parsed.metadata.al || "";
  project.metadata.language ||= parsed.metadata.la || "";
  selectedId = parsed.lines[0]?.id || null;
  alignmentResult = null;
  commitHistory();
  log.info(`Loaded ${parsed.lines.length} lyric line(s) from ${source}.`);
  render();
}

function updateLyricOffset() {
  const value = Number($("lyric-offset").value);
  if (!Number.isFinite(value) || value < -60000 || value > 60000) {
    showToast("Lyric offset must be between -60000 and 60000 milliseconds.", "warning");
    render();
    return;
  }
  project.lyrics.offsetMs = Math.round(value);
  commitHistory();
  log.info(`Set lyric preview/export offset to ${project.lyrics.offsetMs} ms.`);
  renderTimeline();
}

function updatePositionDisplays(seconds = audio.currentTime || 0) {
  const text = formatClock(seconds);
  $("playback-time").textContent = `${text} / ${formatClock(audio.duration || project.audio.duration || 0)}`;
  $("seek").value = seconds;
  $("seek-preview").textContent = text;
  const waveform = $("waveform");
  waveform.setAttribute("aria-valuenow", String(Math.round(seconds * 1000) / 1000));
  waveform.setAttribute("aria-valuetext", text);
  waveform.setAttribute("aria-valuemax", String(audio.duration || project.audio.duration || 0));
  const percent = audio.duration ? Math.max(0, Math.min(100, (seconds / audio.duration) * 100)) : 0;
  $("seek-preview").style.left = `${percent}%`;
  if (document.activeElement !== $("stamp-time")) $("stamp-time").value = text;
}

function renderWaveform() {
  const canvas = $("waveform"),
    ctx = canvas.getContext("2d"),
    width = canvas.width,
    height = canvas.height,
    styles = getComputedStyle(document.documentElement);
  ctx.fillStyle = styles.getPropertyValue("--wave-bg");
  ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = styles.getPropertyValue("--border");
  ctx.beginPath();
  ctx.moveTo(0, height / 2);
  ctx.lineTo(width, height / 2);
  ctx.stroke();
  if (peaks.length) {
    ctx.strokeStyle = styles.getPropertyValue("--wave-color");
    ctx.beginPath();
    peaks.forEach((peak, index) => {
      const x = (index / (peaks.length - 1)) * width,
        y = peak * height * 0.42;
      ctx.moveTo(x, height / 2 - y);
      ctx.lineTo(x, height / 2 + y);
    });
    ctx.stroke();
  }
  if (audio.duration) {
    const x = (audio.currentTime / audio.duration) * width;
    ctx.strokeStyle = styles.getPropertyValue("--playhead-color");
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
    ctx.stroke();
  }
}

function seekFromWaveform(event, commit = true) {
  if (!audio.duration) return;
  const rect = $("waveform").getBoundingClientRect(),
    fraction = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)),
    seconds = fraction * audio.duration,
    tooltip = $("waveform-tooltip");
  tooltip.textContent = formatClock(seconds);
  tooltip.style.left = `${fraction * 100}%`;
  tooltip.classList.add("visible");
  if (commit) {
    audio.currentTime = seconds;
    updatePositionDisplays(seconds);
    renderWaveform();
  }
}

async function extractWaveform(file) {
  try {
    const context = new AudioContext(),
      buffer = await context.decodeAudioData(await file.arrayBuffer()),
      data = buffer.getChannelData(0),
      bins = 700,
      step = Math.max(1, Math.floor(data.length / bins));
    peaks = Array.from({ length: bins }, (_, bin) => {
      let max = 0;
      for (let i = bin * step; i < Math.min(data.length, (bin + 1) * step); i++) max = Math.max(max, Math.abs(data[i]));
      return max;
    });
    energyProfile = Array.from({ length: bins }, (_, bin) => {
      let sum = 0;
      for (let i = bin * step; i < Math.min(data.length, (bin + 1) * step); i++) sum += data[i] ** 2;
      return Math.sqrt(sum / step);
    });
    const profileOptions = { frameSize: 1024, hopSize: 512, bins };
    spectralFluxProfile = extractSpectralFluxProfile(data, profileOptions);
    voicednessProfile = extractVoicednessProfile(data, profileOptions);
    await context.close();
    log.info(`Waveform, RMS, spectral flux and vocalness profiles extracted (${buffer.duration.toFixed(1)} seconds).`);
    render();
  } catch (error) {
    peaks = [];
    energyProfile = [];
    spectralFluxProfile = [];
    voicednessProfile = [];
    log.warning(`Waveform preview unavailable: ${error.message}`);
    renderWaveform();
  }
}

function renderLog(entries) {
  $("log").textContent = entries
    .map((entry) => `[${entry.at.slice(11, 19)}] ${entry.level}: ${entry.message}`)
    .join("\n");
}
function togglePlayback() {
  if (audio.paused) audio.play();
  else audio.pause();
}
function setPlayButton(isPlaying) {
  $("play-toggle").innerHTML = `<span aria-hidden="true">${isPlaying ? "■" : "▶"}</span>`;
  $("play-toggle").setAttribute("aria-label", isPlaying ? "Stop" : "Play");
  $("play-toggle").title = isPlaying ? "Stop" : "Play";
}
function resetAudio() {
  audio.pause();
  audio.currentTime = 0;
  updatePositionDisplays(0);
  renderWaveform();
}
function startScan(direction) {
  if (scanTimer) return;
  scanWasPlaying = !audio.paused;
  if (direction > 0) {
    audio.playbackRate = 3;
    audio.play();
  } else {
    audio.pause();
    scanTimer = setInterval(() => {
      audio.currentTime = Math.max(0, audio.currentTime - 0.15);
    }, 50);
  }
}
function stopScan(direction) {
  if (direction > 0) {
    audio.playbackRate = 1;
    if (!scanWasPlaying) audio.pause();
  } else if (scanTimer) {
    clearInterval(scanTimer);
    scanTimer = null;
    if (scanWasPlaying) audio.play();
  }
}

$("audio-file").addEventListener("change", async (event) => {
  const file = event.target.files[0];
  if (file) {
    await loadAudio(file);
    extractWaveform(file);
  }
});
$("reference-audio-file").addEventListener("change", async (event) => {
  const file = event.target.files[0];
  if (file) await loadReferenceAudio(file);
});
$("reference-lyrics-file").addEventListener("change", async (event) => {
  const file = event.target.files[0];
  if (file) await loadReferenceLyrics(file);
});
$("remove-reference-audio").addEventListener("click", clearReferenceAudio);
$("remove-reference-lyrics").addEventListener("click", clearReferenceLyrics);
$("run-reference-alignment").addEventListener("click", runReferenceAlignment);
$("cancel-reference-alignment").addEventListener("click", cancelReferenceAlignment);
$("lyrics-file").addEventListener("change", async (event) => {
  const file = event.target.files[0];
  if (file) {
    const text = await file.text();
    $("lyrics-text").value = text;
    loadLyrics(text, file.name.toLowerCase().endsWith(".lrc") ? "lrc" : "txt");
  }
});
$("remove-audio").addEventListener("click", removeAudio);
$("remove-lyrics").addEventListener("click", removeLyrics);
$("online-search").addEventListener("click", searchOnlineLyrics);
$("online-query").addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    searchOnlineLyrics();
  }
});
$("online-cancel").addEventListener("click", cancelOnlineSearch);
$("clear-online-cache").addEventListener("click", () => {
  onlineCache.clear();
  showToast("Cached online lyric results cleared.");
  log.info("Cleared optional online lyric cache.");
});
$("lyric-offset").addEventListener("change", updateLyricOffset);
$("load-lyrics").addEventListener("click", () => loadLyrics($("lyrics-text").value));
$("clear-timestamps").addEventListener("click", () => {
  timelineLines().forEach((line) => {
    line.startTime = null;
  });
  alignmentResult = null;
  commitHistory();
  log.info("Cleared all timestamps.");
  render();
});
$("undo-edit").addEventListener("click", undoEdit);
$("redo-edit").addEventListener("click", redoEdit);
$("timeline-filter").addEventListener("change", (event) => {
  timelineFilter = event.target.value;
  renderTimeline();
});
$("play-toggle").addEventListener("click", togglePlayback);
$("seek").addEventListener("input", (event) => {
  const seconds = Number(event.target.value);
  audio.currentTime = seconds;
  updatePositionDisplays(seconds);
  renderWaveform();
});
$("reset-audio").addEventListener("click", resetAudio);
["pointerup", "pointerleave", "pointercancel"].forEach((eventName) =>
  $("rewind").addEventListener(eventName, () => stopScan(-1)),
);
$("rewind").addEventListener("pointerdown", () => startScan(-1));
["pointerup", "pointerleave", "pointercancel"].forEach((eventName) =>
  $("fast-forward").addEventListener(eventName, () => stopScan(1)),
);
$("fast-forward").addEventListener("pointerdown", () => startScan(1));
function jumpToTypedTime() {
  const value = $("jump-time").value;
  const seconds = parseEditorTime(value);
  if (seconds === null) {
    const message = `Invalid time “${value}”. Use mm:ss.mmm, mm:ss:mmm, hh:mm:ss.mmm, or seconds.`;
    log.warning(message);
    showToast(message, "warning");
    return;
  }
  const bounded = seekToTime(seconds);
  if (Number.isFinite(bounded) && bounded !== seconds)
    showToast(`Moved to the end of the audio (${formatClock(bounded)}).`);
}
$("jump-to-time").addEventListener("click", jumpToTypedTime);
$("jump-time").addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    jumpToTypedTime();
  }
});
$("stamp").addEventListener("click", () => stamp());
$("shift-earlier").addEventListener("click", () => shiftSelected(-1));
$("shift-later").addEventListener("click", () => shiftSelected(1));
$("auto-timestamp").addEventListener("click", createInitialTiming);
$("automatic-timestamp").addEventListener("click", createAutomaticTiming);
$("waveform").addEventListener("pointerdown", (event) => {
  waveformDragging = true;
  $("waveform").setPointerCapture(event.pointerId);
  seekFromWaveform(event);
});
$("waveform").addEventListener("pointermove", (event) => {
  seekFromWaveform(event, waveformDragging);
});
$("waveform").addEventListener("pointerup", (event) => {
  waveformDragging = false;
  $("waveform").releasePointerCapture(event.pointerId);
  $("waveform-tooltip").classList.remove("visible");
});
$("waveform").addEventListener("pointerleave", () => {
  if (!waveformDragging) $("waveform-tooltip").classList.remove("visible");
});
$("waveform").addEventListener("keydown", (event) => {
  if (!audio.duration) return;
  const step = event.shiftKey ? 0.1 : 1;
  if (event.key === "ArrowLeft") seekToTime(audio.currentTime - step);
  else if (event.key === "ArrowRight") seekToTime(audio.currentTime + step);
  else if (event.key === "Home") seekToTime(0);
  else if (event.key === "End") seekToTime(audio.duration);
  else if (event.key === " " || event.key === "Enter") togglePlayback();
  else return;
  event.preventDefault();
  event.stopPropagation();
});
$("new-project").addEventListener("click", () => {
  if (confirm("Start a new project? Unsaved changes will be lost.")) {
    if (alignmentWorker) cancelReferenceAlignment();
    if (audioUrl) URL.revokeObjectURL(audioUrl);
    audioUrl = null;
    audioFile = null;
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
    project = createProject();
    alignmentResult = null;
    timelineFilter = TIMELINE_FILTERS.all;
    resetHistory();
    selectedId = null;
    peaks = [];
    energyProfile = [];
    spectralFluxProfile = [];
    voicednessProfile = [];
    referenceAudio = null;
    referenceLyrics = null;
    $("audio-file").value = "";
    $("lyrics-file").value = "";
    $("reference-audio-file").value = "";
    $("reference-lyrics-file").value = "";
    log.info("New project created.");
    render();
  }
});
$("save-project").addEventListener("click", async () => {
  updateMetadata();
  const result = await saveText(
    serializeProject(project),
    `${safeName(project.metadata.title)}.lyricsync.json`,
    "application/json",
    [{ name: "LyricSync project", extensions: ["json"] }],
  );
  if (!result.canceled) log.info(result.path ? `Project saved: ${result.path}` : "Project file downloaded.");
});
$("export-lrc").addEventListener("click", async () => {
  updateMetadata();
  const count = timelineLines().filter((line) => Number.isFinite(line.startTime)).length;
  if (!count) {
    log.warning("No timestamps to export.");
    return;
  }
  const result = await saveText(
    exportLrc(project),
    `${safeName(project.metadata.title)}.lrc`,
    "text/plain;charset=utf-8",
    [{ name: "LRC lyrics", extensions: ["lrc"] }],
  );
  if (!result.canceled)
    log.info(result.path ? `LRC exported: ${result.path}` : `Exported ${count} timestamped line(s) as LRC.`);
});
$("export-enhanced-lrc").addEventListener("click", async () => {
  updateMetadata();
  const hasWordTiming = timelineLines().some(
    (line) => Number.isFinite(line.startTime) && line.words?.some((word) => Number.isFinite(word.startTime)),
  );
  if (!hasWordTiming) {
    showToast("This project has no imported word timings to export.", "warning");
    return;
  }
  const result = await saveText(
    exportEnhancedLrc(project),
    `${safeName(project.metadata.title)}.enhanced.lrc`,
    "text/plain;charset=utf-8",
    [{ name: "Enhanced LRC lyrics", extensions: ["lrc"] }],
  );
  if (!result.canceled)
    log.info(
      result.path ? `Enhanced LRC exported: ${result.path}` : "Exported word-synchronized lyrics as enhanced LRC.",
    );
});
$("open-project").addEventListener("click", async () => {
  const desktopFile = await openText([{ name: "LyricSync project", extensions: ["json"] }]);
  if (!desktopFile) {
    if (!window.lyricSyncDesktop) $("project-file").click();
    return;
  }
  try {
    project = deserializeProject(desktopFile.content);
    alignmentResult = null;
    timelineFilter = TIMELINE_FILTERS.all;
    resetHistory();
    selectedId = project.timeline.lines[0]?.id || null;
    peaks = [];
    energyProfile = [];
    spectralFluxProfile = [];
    voicednessProfile = [];
    log.info(`Opened project: ${desktopFile.path}. Re-select the audio file to play it.`);
    render();
  } catch (error) {
    log.error(error.message);
    alert(error.message);
  }
});
$("project-file").addEventListener("change", async (event) => {
  const file = event.target.files[0];
  if (!file) return;
  try {
    project = deserializeProject(await file.text());
    alignmentResult = null;
    timelineFilter = TIMELINE_FILTERS.all;
    resetHistory();
    selectedId = project.timeline.lines[0]?.id || null;
    peaks = [];
    energyProfile = [];
    spectralFluxProfile = [];
    voicednessProfile = [];
    log.info(`Opened project: ${file.name}. Re-select the audio file to play it.`);
    render();
  } catch (error) {
    log.error(error.message);
    alert(error.message);
  }
});
$("download-log").addEventListener("click", () =>
  downloadText(log.text(), "lyricsync.log", "text/plain;charset=utf-8"),
);
function setShortcutInput(id, value) {
  $(id).dataset.shortcut = value;
  $(id).value = shortcutLabel(value);
}
function populateShortcutInputs() {
  setShortcutInput("shortcut-play", settings.shortcuts.playToggle);
  setShortcutInput("shortcut-stamp", settings.shortcuts.stamp);
  setShortcutInput("shortcut-earlier", settings.shortcuts.playbackEarlier);
  setShortcutInput("shortcut-later", settings.shortcuts.playbackLater);
}
$("open-settings").addEventListener("click", () => {
  $("theme-setting").value = settings.theme;
  $("waveform-color-setting").value = settings.waveformColor;
  $("text-scale-setting").value = settings.textScale;
  $("reduce-motion-setting").checked = settings.reduceMotion === true;
  $("online-search-setting").checked = settings.onlineSearchEnabled === true;
  $("source-lrclib").checked = settings.onlineSources.lrclib !== false;
  $("source-lyrics-ovh").checked = settings.onlineSources["lyrics-ovh"] !== false;
  $("source-lrc-red").checked = settings.onlineSources["lrc-red"] !== false;
  $("source-better-lyrics").checked = settings.onlineSources["better-lyrics"] !== false;
  $("source-lastwave-lyrics").checked = settings.onlineSources["lastwave-lyrics"] !== false;
  $("source-web-search").checked = settings.onlineSources["web-search"] !== false;
  $("online-contact-email").value = settings.onlineContactEmail || "";
  $("better-lyrics-api-key").value = settings.betterLyricsApiKey || "";
  populateShortcutInputs();
  $("settings-dialog").showModal();
});
$("save-settings").addEventListener("click", (event) => {
  const readShortcut = (id) => $(id).dataset.shortcut || normalizedShortcut($(id).value);
  const shortcuts = {
    playToggle: readShortcut("shortcut-play"),
    stamp: readShortcut("shortcut-stamp"),
    playbackEarlier: readShortcut("shortcut-earlier"),
    playbackLater: readShortcut("shortcut-later"),
  };
  if (new Set(Object.values(shortcuts)).size !== Object.values(shortcuts).length) {
    event.preventDefault();
    showToast("Each keyboard shortcut must be different.", "warning");
    return;
  }
  settings = {
    theme: $("theme-setting").value,
    waveformColor: $("waveform-color-setting").value,
    textScale: $("text-scale-setting").value,
    reduceMotion: $("reduce-motion-setting").checked,
    onlineSearchEnabled: $("online-search-setting").checked,
    onlineContactEmail: $("online-contact-email").value.trim(),
    betterLyricsApiKey: $("better-lyrics-api-key").value.trim(),
    onlineSources: {
      lrclib: $("source-lrclib").checked,
      "lyrics-ovh": $("source-lyrics-ovh").checked,
      "lrc-red": $("source-lrc-red").checked,
      "better-lyrics": $("source-better-lyrics").checked,
      "lastwave-lyrics": $("source-lastwave-lyrics").checked,
      "web-search": $("source-web-search").checked,
    },
    shortcuts,
  };
  saveSettings(settings);
  applySettings(settings);
  renderWaveform();
  renderOnlineSearch();
  log.info("General settings and shortcuts saved locally.");
});
$("reset-settings").addEventListener("click", () => {
  settings = {
    ...DEFAULT_SETTINGS,
    onlineSources: { ...DEFAULT_SETTINGS.onlineSources },
    shortcuts: { ...DEFAULT_SETTINGS.shortcuts },
  };
  saveSettings(settings);
  $("theme-setting").value = settings.theme;
  $("waveform-color-setting").value = settings.waveformColor;
  $("text-scale-setting").value = settings.textScale;
  $("reduce-motion-setting").checked = false;
  $("online-search-setting").checked = false;
  $("source-lrclib").checked = settings.onlineSources.lrclib;
  $("source-lyrics-ovh").checked = settings.onlineSources["lyrics-ovh"];
  $("source-lrc-red").checked = settings.onlineSources["lrc-red"];
  $("source-better-lyrics").checked = settings.onlineSources["better-lyrics"];
  $("source-lastwave-lyrics").checked = settings.onlineSources["lastwave-lyrics"];
  $("source-web-search").checked = settings.onlineSources["web-search"];
  $("online-contact-email").value = settings.onlineContactEmail;
  $("better-lyrics-api-key").value = settings.betterLyricsApiKey;
  populateShortcutInputs();
  applySettings(settings);
  renderWaveform();
  renderOnlineSearch();
});
[
  ["shortcut-play", "playToggle"],
  ["shortcut-stamp", "stamp"],
  ["shortcut-earlier", "playbackEarlier"],
  ["shortcut-later", "playbackLater"],
].forEach(([id]) =>
  $(id).addEventListener("keydown", (event) => {
    if (["Tab", "Shift", "Control", "Alt", "Meta"].includes(event.key)) return;
    event.preventDefault();
    const value = normalizedShortcut(event.key);
    setShortcutInput(id, value);
  }),
);
audio.addEventListener("loadedmetadata", () => {
  project.audio.duration = audio.duration;
  $("seek").max = audio.duration;
  log.info(`Audio duration: ${audio.duration.toFixed(3)} seconds.`);
  render();
});
audio.addEventListener("timeupdate", () => {
  updatePositionDisplays();
  renderWaveform();
});
audio.addEventListener("play", () => setPlayButton(true));
audio.addEventListener("pause", () => setPlayButton(false));
audio.addEventListener("ended", () => {
  audio.currentTime = 0;
});
window.addEventListener("online", renderOnlineSearch);
window.addEventListener("offline", renderOnlineSearch);
window.addEventListener("keydown", (event) => {
  if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement.tagName) || $("settings-dialog").open) return;
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
    event.preventDefault();
    if (event.shiftKey) redoEdit();
    else undoEdit();
    return;
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "y") {
    event.preventDefault();
    redoEdit();
    return;
  }
  const key = normalizedShortcut(event.key);
  if (key === settings.shortcuts.playToggle) {
    event.preventDefault();
    togglePlayback();
  } else if (key === settings.shortcuts.stamp) {
    event.preventDefault();
    stamp();
  } else if (key === settings.shortcuts.playbackEarlier) {
    event.preventDefault();
    seekToTime((audio.currentTime || 0) - adjustmentSeconds());
  } else if (key === settings.shortcuts.playbackLater) {
    event.preventDefault();
    seekToTime((audio.currentTime || 0) + adjustmentSeconds());
  }
});
applySettings(settings);
log.info("LyricSync v0.3 initialized. Processing remains local on this device.");
render();
