"use client";

import { useCallback, useEffect, useRef } from "react";
import { isSidecarModel, isWhisperModel } from "@/lib/models";
import {
  encodeWavPcm16,
  normalizeSidecarWords,
  SIDECAR_SAMPLE_RATE,
} from "@/lib/sidecar";
import { useEditorStore } from "@/lib/store";
import type { WorkerResponse } from "@/lib/types";

let activeWorker: Worker | null = null;
let sidecarActive = false;
let transcriptionGeneration = 0;

/** Stop an in-flight transcription job (e.g. after importing a transcript). */
export function cancelTranscription() {
  transcriptionGeneration += 1;
  activeWorker?.terminate();
  activeWorker = null;
  if (sidecarActive && typeof window !== "undefined") {
    sidecarActive = false;
    void window.rescriptDesktop?.cancelSidecar().catch(() => undefined);
  }
}

/** Owns transcription workers/sidecar jobs and pipes results into the store. */
export function useTranscriber() {
  const workerRef = useRef<Worker | null>(null);

  useEffect(() => {
    return () => {
      cancelTranscription();
      workerRef.current = null;
    };
  }, []);

  const transcribe = useCallback((audio: Float32Array, duration: number) => {
    const store = useEditorStore.getState();

    // [Muse] Desktop faster-whisper sidecar path.  The browser worker below
    // remains the web path and the fallback source choices in Electron.
    if (isSidecarModel(store.model)) {
      cancelTranscription();
      sidecarActive = true;
      // cancelTranscription increments the generation; capture the new one.
      const activeGeneration = transcriptionGeneration;
      store.setStatus("transcribing");
      store.setProgress({
        message: "Checking faster-whisper sidecar…",
        value: null,
      });

      const desktop = window.rescriptDesktop;
      if (!desktop) {
        sidecarActive = false;
        store.setError(
          "The faster-whisper sidecar is only available in the desktop app."
        );
        return;
      }

      void (async () => {
        try {
          const status = await desktop.getSidecarStatus();
          if (activeGeneration !== transcriptionGeneration) return;
          if (!status.available) {
            throw new Error(status.message);
          }

          const s = useEditorStore.getState();
          if (s.skipTranscription) return;
          s.setProgress({
            message: "Starting faster-whisper sidecar…",
            value: null,
          });

          const rawWords = await desktop.transcribeSidecar(
            {
              wav: encodeWavPcm16(audio, SIDECAR_SAMPLE_RATE),
              duration,
              sampleRate: SIDECAR_SAMPLE_RATE,
            },
            (event) => {
              if (activeGeneration !== transcriptionGeneration) return;
              const current = useEditorStore.getState();
              if (current.skipTranscription) return;
              if (event.type === "progress") {
                current.setProgress({
                  message: event.message,
                  value: event.value,
                });
              } else if (event.type === "partial") {
                current.setPartialText(event.text);
              }
            }
          );

          if (activeGeneration !== transcriptionGeneration) return;
          const current = useEditorStore.getState();
          if (current.skipTranscription) return;
          const words = normalizeSidecarWords(rawWords, duration);
          if (words.length === 0) {
            throw new Error(
              "faster-whisper finished without finding any words."
            );
          }
          current.setWords(words);
          current.setStatus("ready");
          current.setPartialText("");
          current.setProgress({ message: "", value: null });
        } catch (err) {
          if (activeGeneration !== transcriptionGeneration) return;
          const current = useEditorStore.getState();
          if (current.skipTranscription) return;
          current.setError(
            err instanceof Error
              ? err.message
              : "faster-whisper transcription failed."
          );
        } finally {
          if (activeGeneration === transcriptionGeneration) {
            sidecarActive = false;
          }
        }
      })();
      return;
    }

    if (!isWhisperModel(store.model)) {
      store.setError("Select Whisper Base or Small to transcribe.");
      return;
    }
    const whisperModel = store.model;
    store.setStatus("transcribing");
    store.setProgress({ message: "Loading speech model…", value: null });

    // Always start a fresh worker so a prior cancel can't leave us without one.
    cancelTranscription();
    workerRef.current = new Worker(
      new URL("../workers/transcription.worker.ts", import.meta.url),
      { type: "module" }
    );
    activeWorker = workerRef.current;
    workerRef.current.onmessage = (event: MessageEvent<WorkerResponse>) => {
      const s = useEditorStore.getState();
      // An imported transcript sets skipTranscription; ignore late Whisper results.
      if (s.skipTranscription) return;
      const msg = event.data;
      switch (msg.type) {
        case "progress":
          s.setProgress({ message: msg.message, value: msg.value });
          break;
        case "partial":
          s.setPartialText(msg.text);
          break;
        case "complete":
          s.setWords(msg.words);
          s.setStatus("ready");
          s.setPartialText("");
          break;
        case "error":
          s.setError(msg.message);
          break;
      }
    };
    workerRef.current.onerror = (err) => {
      const s = useEditorStore.getState();
      if (s.skipTranscription) return;
      s.setError(err.message || "Transcription worker crashed.");
    };

    // Transfer a copy so the original stays available for the waveform.
    const copy = audio.slice();
    workerRef.current.postMessage(
      { audio: copy, duration, model: whisperModel },
      [copy.buffer]
    );
  }, []);

  return { transcribe, cancel: cancelTranscription };
}
