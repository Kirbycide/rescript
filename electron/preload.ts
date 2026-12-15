import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import { randomUUID } from "node:crypto";

type SidecarEvent =
  | { type: "progress"; message: string; value: number | null }
  | { type: "partial"; text: string }
  | { type: "complete"; words: unknown[]; [key: string]: unknown }
  | { type: "error"; message: string; code?: string };

interface SidecarEnvelope {
  jobId: string;
  event: SidecarEvent;
}

/**
 * Minimal bridge for the renderer. Rescript's UI is still a normal web
 * surface; we only expose host metadata so the page can adapt chrome / skip
 * the COI service worker (headers come from the app:// protocol instead),
 * plus the few window controls the page drives (sizing, title-bar state).
 *
 * [Muse] The faster-whisper sidecar is exposed as three narrow operations:
 * status, transcribe, and cancel.  The renderer cannot choose a command,
 * script path, model path, or arbitrary file for the sidecar to read.
 */
contextBridge.exposeInMainWorld("rescriptDesktop", {
  platform: process.platform as NodeJS.Platform,
  versions: {
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
  },
  /** Switch between the compact upload window and the full editor window. */
  setWindowMode: (mode: "compact" | "expanded") => {
    ipcRenderer.send("window:set-mode", mode);
  },
  isFullScreen: (): Promise<boolean> => ipcRenderer.invoke("window:is-full-screen"),
  onFullScreenChange: (callback: (value: boolean) => void) => {
    const listener = (_event: IpcRendererEvent, value: boolean) => callback(value);
    ipcRenderer.on("window:full-screen-changed", listener);
    return () => {
      ipcRenderer.off("window:full-screen-changed", listener);
    };
  },
  getSidecarStatus: (force = false): Promise<unknown> =>
    ipcRenderer.invoke("sidecar:status", force),
  transcribeSidecar: (
    request: { wav: ArrayBuffer; duration: number; sampleRate: 16000 },
    onEvent: (event: SidecarEvent) => void
  ): Promise<unknown[]> =>
    new Promise((resolve, reject) => {
      const jobId = randomUUID();
      let settled = false;

      const cleanup = () => {
        ipcRenderer.off("sidecar:event", listener);
      };
      const finish = (action: () => void) => {
        if (settled) return;
        settled = true;
        cleanup();
        action();
      };
      const listener = (_event: IpcRendererEvent, envelope: SidecarEnvelope) => {
        if (!envelope || envelope.jobId !== jobId || !envelope.event) return;
        const event = envelope.event;
        onEvent(event);
        if (event.type === "complete") {
          finish(() => resolve(event.words));
        } else if (event.type === "error") {
          const message = event.message;
          finish(() => reject(new Error(message)));
        }
      };

      ipcRenderer.on("sidecar:event", listener);
      ipcRenderer
        .invoke("sidecar:transcribe", { ...request, jobId })
        .catch((error: unknown) => {
          finish(() =>
            reject(error instanceof Error ? error : new Error(String(error)))
          );
        });
    }),
  cancelSidecar: (): Promise<boolean> => ipcRenderer.invoke("sidecar:cancel"),
});
