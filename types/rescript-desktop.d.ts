import type { Word } from "@/lib/types";

/** Resting sizes the Electron shell switches between. */
export type WindowMode = "compact" | "expanded";

/** [Muse] Readiness of the optional faster-whisper desktop sidecar. */
export interface SidecarStatus {
  available: boolean;
  message: string;
  pythonCommand: string | null;
  pythonVersion: string | null;
  fasterWhisperVersion: string | null;
}

/** [Muse] Events streamed from the faster-whisper sidecar. */
export type SidecarEvent =
  | { type: "progress"; message: string; value: number | null }
  | { type: "partial"; text: string }
  | {
      type: "complete";
      words: Word[];
      text?: string;
      language?: string | null;
      languageProbability?: number;
      duration?: number;
      model?: string;
      device?: string;
    }
  | { type: "error"; message: string; code?: string };

export interface SidecarTranscribeRequest {
  /** Mono 16 kHz PCM WAV bytes created from Rescript's extracted audio. */
  wav: ArrayBuffer;
  duration: number;
  sampleRate: 16000;
}

/** Desktop bridge exposed by electron/preload.ts when running inside Electron. */
export interface RescriptDesktop {
  platform: NodeJS.Platform;
  versions: {
    electron: string;
    chrome: string;
    node: string;
  };
  /** Resize the shell: "compact" for the upload screen, "expanded" for the editor. */
  setWindowMode: (mode: WindowMode) => void;
  isFullScreen: () => Promise<boolean>;
  /** Subscribe to full-screen changes; returns an unsubscribe function. */
  onFullScreenChange: (callback: (value: boolean) => void) => () => void;
  /** Check whether Python + faster-whisper are available to the sidecar. */
  getSidecarStatus: (force?: boolean) => Promise<SidecarStatus>;
  /**
   * Transcribe with the local faster-whisper sidecar. Progress and partial
   * events are delivered to `onEvent`; the promise resolves with final words.
   */
  transcribeSidecar: (
    request: SidecarTranscribeRequest,
    onEvent: (event: SidecarEvent) => void
  ) => Promise<Word[]>;
  /** Cancel this window's active sidecar transcription, if any. */
  cancelSidecar: () => Promise<boolean>;
}

declare global {
  interface Window {
    rescriptDesktop?: RescriptDesktop;
  }
}

export {};
