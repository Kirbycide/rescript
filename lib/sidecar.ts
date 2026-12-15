/**
 * [Muse] Renderer helpers for the optional faster-whisper desktop sidecar.
 */

import type { Word } from "./types";

export const SIDECAR_SAMPLE_RATE = 16000;

/**
 * Encode Rescript's mono Float32 PCM as a 16-bit WAV for the sidecar.
 * Samples are clipped rather than wrapped when they exceed [-1, 1].
 */
export function encodeWavPcm16(
  audio: Float32Array,
  sampleRate = SIDECAR_SAMPLE_RATE
): ArrayBuffer {
  const bytesPerSample = 2;
  const dataBytes = audio.length * bytesPerSample;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);

  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) {
      view.setUint8(offset + i, text.charCodeAt(i));
    }
  };

  writeAscii(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true); // PCM fmt chunk size
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * bytesPerSample, true);
  view.setUint16(32, bytesPerSample, true);
  view.setUint16(34, 16, true);
  writeAscii(36, "data");
  view.setUint32(40, dataBytes, true);

  for (let i = 0; i < audio.length; i++) {
    const sample = Math.max(-1, Math.min(1, audio[i] || 0));
    const pcm = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
    view.setInt16(44 + i * bytesPerSample, Math.round(pcm), true);
  }

  return buffer;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/**
 * Validate and normalize words returned through the desktop bridge.  Electron
 * already validates sidecar output; this is a second boundary before the
 * words enter editor state.
 */
export function normalizeSidecarWords(
  value: unknown,
  duration: number
): Word[] {
  if (!Array.isArray(value)) return [];
  const maxTime = duration > 0 ? duration : Number.POSITIVE_INFINITY;

  return value
    .flatMap((raw, index) => {
      if (!isRecord(raw)) return [];
      const text = typeof raw.text === "string" ? raw.text.trim() : "";
      if (!text || !finiteNumber(raw.start) || !finiteNumber(raw.end)) {
        return [];
      }
      const start = Math.min(maxTime, Math.max(0, raw.start));
      let end = Math.min(maxTime, Math.max(start, raw.end));
      if (end <= start) end = start + 0.02;
      return [
        {
          id: index + 1,
          text,
          start,
          end,
          speaker:
            finiteNumber(raw.speaker) && raw.speaker >= 0
              ? Math.floor(raw.speaker)
              : 0,
          deleted: raw.deleted === true,
        } satisfies Word,
      ];
    })
    .sort((a, b) => a.start - b.start || a.end - b.end || a.id - b.id)
    .map((word, index) => ({ ...word, id: index + 1 }));
}
