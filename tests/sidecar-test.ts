import {
  parseSidecarEventLine,
  parseSidecarStatusLine,
} from "../electron/sidecarProtocol";
import { encodeWavPcm16, normalizeSidecarWords } from "../lib/sidecar";
import { isModelChoice, isSidecarModel } from "../lib/models";

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(msg);
}

// WAV encoding: header, clipping, and little-endian PCM samples.
const wav = encodeWavPcm16(new Float32Array([-2, -1, 0, 0.5, 1, 2]), 16000);
const view = new DataView(wav);
const ascii = (offset: number, length: number) =>
  String.fromCharCode(...new Uint8Array(wav, offset, length));
assert(ascii(0, 4) === "RIFF", "WAV RIFF header");
assert(ascii(8, 4) === "WAVE", "WAV WAVE header");
assert(view.getUint32(24, true) === 16000, "WAV sample rate");
assert(view.getUint16(22, true) === 1, "WAV mono");
assert(view.getUint32(40, true) === 12, "WAV data length");
assert(view.getInt16(44, true) === -32768, "negative samples clip");
assert(view.getInt16(54, true) === 32767, "positive samples clip");

// Renderer-side word normalization sorts, clamps, drops invalid rows, and
// reassigns sequential ids.
const words = normalizeSidecarWords(
  [
    { text: " world ", start: 1.2, end: 9, speaker: 2, deleted: false },
    { text: "hello", start: -1, end: 0.5, speaker: -4, deleted: true },
    { text: "", start: 0, end: 1 },
    { text: "bad", start: "nope", end: 1 },
    null,
  ],
  2
);
assert(words.length === 2, "invalid sidecar words dropped");
assert(words[0].id === 1 && words[0].text === "hello", "words sorted and renumbered");
assert(words[0].start === 0 && words[0].speaker === 0, "word start/speaker clamped");
assert(words[1].end === 2, "word end clamped to duration");

// Electron protocol validation accepts known events and rejects junk.
const progress = parseSidecarEventLine(
  JSON.stringify({ type: "progress", message: "Working", value: 2 })
);
assert(progress?.type === "progress" && progress.value === 1, "progress clamped");
assert(parseSidecarEventLine("not json") === null, "non-JSON sidecar line rejected");
assert(
  parseSidecarEventLine(JSON.stringify({ type: "shell", command: "rm" })) === null,
  "unknown sidecar event rejected"
);
const complete = parseSidecarEventLine(
  JSON.stringify({
    type: "complete",
    words: [{ text: " hi ", start: 0, end: 0.2, speaker: 0, deleted: false }],
  })
);
assert(
  complete?.type === "complete" && complete.words[0].text === "hi",
  "complete event words normalized"
);

const status = parseSidecarStatusLine(
  JSON.stringify({
    type: "status",
    ok: true,
    pythonVersion: "3.12.1",
    fasterWhisperVersion: "1.2.1",
    message: "ready",
  }),
  "python3"
);
assert(status?.available === true, "sidecar status available");
assert(status?.pythonCommand === "python3", "sidecar status command preserved");

assert(isSidecarModel("faster-whisper"), "sidecar model recognized");
assert(isModelChoice("faster-whisper"), "sidecar is a model choice");
assert(!isModelChoice("large-v3"), "arbitrary model names are not UI choices");

console.log("ALL SIDECAR TESTS PASSED");
