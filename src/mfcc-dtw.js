import { constrainedDtw } from "./dtw.js";
import { constrainedDtwBanded } from "./dtw-banded.js";
import { multiscaleDtw } from "./multiscale-dtw.js";

const IMPLEMENTATIONS = {
  banded: { run: constrainedDtwBanded, label: "banded" },
  multiscale: { run: multiscaleDtw, label: "multiscale" },
};

export function alignMfccSequences(audioMfcc, lyricMfcc, options = {}) {
  const audioFrames = audioMfcc?.frames || audioMfcc;
  const lyricFrames = lyricMfcc?.frames || lyricMfcc;
  const selected = IMPLEMENTATIONS[options.implementation];
  const result = selected
    ? selected.run(audioFrames, lyricFrames, options)
    : constrainedDtw(audioFrames, lyricFrames, options);
  return {
    ...result,
    implementation: selected ? selected.label : "full-matrix",
    audioFrameRate: audioMfcc?.frameRate || null,
    lyricFrameRate: lyricMfcc?.frameRate || null,
    method: "mfcc_dtw",
  };
}
