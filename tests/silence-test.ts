import { getCutRanges } from "../lib/edits";
import { findSilenceCandidates, invertRange } from "../lib/silence";
import type { Word } from "../lib/types";

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(msg);
}

function word(id: number, text: string, start: number, end: number): Word {
  return { id, text, start, end, speaker: 0, deleted: false };
}

const sampleRate = 16000;
function audioWithBursts(duration: number, bursts: Array<[number, number, number]>) {
  const audio = new Float32Array(Math.round(duration * sampleRate));
  for (const [start, end, amp] of bursts) {
    const from = Math.floor(start * sampleRate);
    const to = Math.min(audio.length, Math.floor(end * sampleRate));
    for (let i = from; i < to; i++) {
      audio[i] = Math.sin((i / sampleRate) * Math.PI * 2 * 220) * amp;
    }
  }
  return audio;
}

const words = [word(1, "hello", 0, 0.5), word(2, "world", 2.5, 3)];
const quietAudio = audioWithBursts(3, [
  [0, 0.5, 0.5],
  [2.5, 3, 0.5],
]);
let candidates = findSilenceCandidates({
  words,
  duration: 3,
  audio: quietAudio,
  sampleRate,
  existingCuts: [],
  ranges: [{ start: 0, end: 3 }],
});
assert(candidates.length === 1, "one quiet gap candidate");
assert(candidates[0].start > 0.5 && candidates[0].start < 0.9, "keeps pause after hello");
assert(candidates[0].end > 2.1 && candidates[0].end < 2.5, "keeps pause before world");

// Loud game audio in a transcript gap is not silence.
const gameAudio = audioWithBursts(3, [
  [0, 0.5, 0.5],
  [0.7, 2.3, 0.45],
  [2.5, 3, 0.5],
]);
candidates = findSilenceCandidates({
  words,
  duration: 3,
  audio: gameAudio,
  sampleRate,
  existingCuts: [],
  ranges: [{ start: 0, end: 3 }],
});
assert(candidates.length === 0, "loud non-speech gap protected by waveform");

// Range limit: the same silence outside the selected range is untouched.
candidates = findSilenceCandidates({
  words,
  duration: 3,
  audio: quietAudio,
  sampleRate,
  existingCuts: [],
  ranges: [{ start: 0, end: 0.6 }],
});
assert(candidates.length === 0, "outside selected range untouched");

// A short kept word splits the silence and is never merged across.
const shortWords = [
  word(1, "hello", 0, 0.5),
  word(2, "a", 1.45, 1.55),
  word(3, "world", 2.5, 3),
];
const shortAudio = audioWithBursts(3, [
  [0, 0.5, 0.5],
  [1.45, 1.55, 0.5],
  [2.5, 3, 0.5],
]);
candidates = findSilenceCandidates({
  words: shortWords,
  duration: 3,
  audio: shortAudio,
  sampleRate,
  existingCuts: [],
  ranges: [{ start: 0, end: 3 }],
  options: { minSilence: 0.5, keepPause: 0.2 },
});
assert(candidates.length === 2, "short word splits silence candidates");
assert(candidates[0].end < 1.45, "first candidate stops before short word");
assert(candidates[1].start > 1.55, "second candidate starts after short word");

const merged = getCutRanges(shortWords, 3, candidates);
assert(merged.length === 2, "cut merge does not swallow short kept word");

// Existing cuts are excluded.
candidates = findSilenceCandidates({
  words,
  duration: 3,
  audio: quietAudio,
  sampleRate,
  existingCuts: [{ start: 0.5, end: 2.5 }],
  ranges: [{ start: 0, end: 3 }],
});
assert(candidates.length === 0, "existing cut excluded");

// Invert range leaves the protected middle alone.
const inverted = invertRange({ start: 1, end: 2 }, 3);
assert(inverted.length === 2, "invert produces two ranges");
assert(inverted[0].end === 1 && inverted[1].start === 2, "invert bounds");

console.log("ALL SILENCE TESTS PASSED");
