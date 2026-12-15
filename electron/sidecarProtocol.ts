/**
 * [Muse] Validation for messages crossing the faster-whisper sidecar boundary.
 *
 * The Python process is local, but its stdout is still an external input to
 * Electron.  Keep the accepted shapes narrow so a broken or mismatched
 * sidecar cannot inject arbitrary objects into the renderer.
 */

export interface SidecarWord {
  id: number;
  text: string;
  start: number;
  end: number;
  speaker: number;
  deleted: boolean;
}

export type SidecarEvent =
  | { type: "progress"; message: string; value: number | null }
  | { type: "partial"; text: string }
  | {
      type: "complete";
      words: SidecarWord[];
      text?: string;
      language?: string | null;
      languageProbability?: number;
      duration?: number;
      model?: string;
      device?: string;
    }
  | { type: "error"; message: string; code?: string };

export interface SidecarStatus {
  available: boolean;
  message: string;
  pythonCommand: string | null;
  pythonVersion: string | null;
  fasterWhisperVersion: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

export function parseSidecarWord(value: unknown, index: number): SidecarWord | null {
  if (!isRecord(value)) return null;
  const text = typeof value.text === "string" ? value.text.trim() : "";
  if (!text || !finiteNumber(value.start) || !finiteNumber(value.end)) return null;
  const start = Math.max(0, value.start);
  const end = Math.max(start + 0.02, value.end);
  return {
    id: index + 1,
    text,
    start,
    end,
    speaker:
      finiteNumber(value.speaker) && value.speaker >= 0
        ? Math.floor(value.speaker)
        : 0,
    deleted: value.deleted === true,
  };
}

export function parseSidecarEvent(value: unknown): SidecarEvent | null {
  if (!isRecord(value) || typeof value.type !== "string") return null;

  switch (value.type) {
    case "progress": {
      if (typeof value.message !== "string") return null;
      const progress = finiteNumber(value.value)
        ? Math.min(1, Math.max(0, value.value))
        : null;
      return { type: "progress", message: value.message, value: progress };
    }
    case "partial":
      return typeof value.text === "string"
        ? { type: "partial", text: value.text }
        : null;
    case "complete": {
      if (!Array.isArray(value.words)) return null;
      const words = value.words
        .map((word, index) => parseSidecarWord(word, index))
        .filter((word): word is SidecarWord => word !== null)
        .sort((a, b) => a.start - b.start || a.end - b.end || a.id - b.id)
        .map((word, index) => ({ ...word, id: index + 1 }));
      return {
        type: "complete",
        words,
        text: optionalString(value.text),
        language:
          value.language === null ? null : optionalString(value.language),
        languageProbability: finiteNumber(value.languageProbability)
          ? value.languageProbability
          : undefined,
        duration: finiteNumber(value.duration) ? value.duration : undefined,
        model: optionalString(value.model),
        device: optionalString(value.device),
      };
    }
    case "error":
      return typeof value.message === "string" && value.message.length > 0
        ? {
            type: "error",
            message: value.message,
            code: optionalString(value.code),
          }
        : null;
    default:
      return null;
  }
}

export function parseSidecarEventLine(line: string): SidecarEvent | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  try {
    return parseSidecarEvent(JSON.parse(trimmed) as unknown);
  } catch {
    return null;
  }
}

export function parseSidecarStatusLine(
  line: string,
  pythonCommand: string
): SidecarStatus | null {
  try {
    const value = JSON.parse(line) as unknown;
    if (!isRecord(value) || value.type !== "status") return null;
    return {
      available: value.ok === true,
      message:
        typeof value.message === "string" && value.message.length > 0
          ? value.message
          : value.ok === true
            ? "faster-whisper sidecar is ready."
            : "faster-whisper sidecar is not ready.",
      pythonCommand,
      pythonVersion: optionalString(value.pythonVersion) ?? null,
      fasterWhisperVersion:
        optionalString(value.fasterWhisperVersion) ?? null,
    };
  } catch {
    return null;
  }
}
