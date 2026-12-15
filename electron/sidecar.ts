/**
 * [Muse] Electron-side manager for the optional faster-whisper sidecar.
 *
 * The renderer sends the mono 16 kHz audio Rescript already extracted, encoded
 * as a WAV.  Main writes it to a private temporary file, launches the Python
 * sidecar without a shell, validates its JSON Lines events, and forwards only
 * those events back to the requesting window.  Model/device choices come from
 * the desktop environment, not from renderer input.
 */

import { app, ipcMain, type IpcMainInvokeEvent, type WebContents } from "electron";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  parseSidecarEventLine,
  parseSidecarStatusLine,
  type SidecarEvent,
  type SidecarStatus,
} from "./sidecarProtocol";

interface PythonCandidate {
  command: string;
  args: string[];
  label: string;
}

interface ActiveJob {
  id: string;
  sender: WebContents;
  child: ChildProcessWithoutNullStreams;
  tempDir: string;
  cancelled: boolean;
  finished: boolean;
  sawTerminalEvent: boolean;
  stderrTail: string;
  killTimer: NodeJS.Timeout | null;
}

interface SidecarRequest {
  jobId: string;
  wav: Buffer;
  duration: number;
  sampleRate: number;
}

const JOB_ID_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;
const MAX_WAV_BYTES = 2 * 1024 * 1024 * 1024;
const STATUS_TIMEOUT_MS = 15_000;

let cachedPython: PythonCandidate | null = null;
let cachedStatus: SidecarStatus | null = null;
let activeJob: ActiveJob | null = null;
let ipcRegistered = false;

function sidecarScriptPath(): string {
  const candidates = app.isPackaged
    ? [
        join(process.resourcesPath, "sidecar", "faster_whisper_sidecar.py"),
        join(app.getAppPath(), "sidecar", "faster_whisper_sidecar.py"),
      ]
    : [
        join(__dirname, "..", "sidecar", "faster_whisper_sidecar.py"),
        join(app.getAppPath(), "sidecar", "faster_whisper_sidecar.py"),
        join(process.cwd(), "sidecar", "faster_whisper_sidecar.py"),
      ];
  return candidates.find((candidate) => existsSync(candidate)) ?? candidates[0];
}

function pythonCandidates(): PythonCandidate[] {
  const configured = process.env.RESCRIPT_WHISPER_PYTHON?.trim();
  if (configured) {
    return [{ command: configured, args: [], label: configured }];
  }
  if (process.platform === "win32") {
    return [
      { command: "py", args: ["-3"], label: "py -3" },
      { command: "python", args: [], label: "python" },
      { command: "python3", args: [], label: "python3" },
    ];
  }
  return [
    { command: "python3", args: [], label: "python3" },
    { command: "python", args: [], label: "python" },
  ];
}

function sidecarEnvironment(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    PYTHONUNBUFFERED: "1",
    HF_HUB_DISABLE_TELEMETRY: "1",
  };
}

function runStatusCheck(
  candidate: PythonCandidate,
  scriptPath: string
): Promise<SidecarStatus | null> {
  return new Promise((resolve) => {
    let settled = false;
    let stdout = "";
    let stderr = "";
    const child = spawn(candidate.command, [...candidate.args, scriptPath, "--check"], {
      env: sidecarEnvironment(),
      shell: false,
      windowsHide: true,
    });

    const finish = (status: SidecarStatus | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(status);
    };

    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      finish({
        available: false,
        message: `Checking the faster-whisper sidecar with ${candidate.label} timed out.`,
        pythonCommand: candidate.label,
        pythonVersion: null,
        fasterWhisperVersion: null,
      });
    }, STATUS_TIMEOUT_MS);

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr = `${stderr}${chunk}`.slice(-4096);
    });
    child.on("error", () => finish(null));
    child.on("close", () => {
      const lines = stdout.split(/\r?\n/).filter((line) => line.trim().length > 0);
      for (const line of lines.reverse()) {
        const status = parseSidecarStatusLine(line, candidate.label);
        if (status) {
          finish(status);
          return;
        }
      }
      finish(
        stderr.trim()
          ? {
              available: false,
              message: `The faster-whisper sidecar check failed: ${stderr.trim().split(/\r?\n/).at(-1)}`,
              pythonCommand: candidate.label,
              pythonVersion: null,
              fasterWhisperVersion: null,
            }
          : null
      );
    });
  });
}

export async function getSidecarStatus(force = false): Promise<SidecarStatus> {
  if (!force && cachedStatus?.available) return cachedStatus;

  const scriptPath = sidecarScriptPath();
  if (!existsSync(scriptPath)) {
    cachedPython = null;
    cachedStatus = {
      available: false,
      message: "The faster-whisper sidecar script is missing from this build.",
      pythonCommand: null,
      pythonVersion: null,
      fasterWhisperVersion: null,
    };
    return cachedStatus;
  }

  let lastStatus: SidecarStatus | null = null;
  for (const candidate of pythonCandidates()) {
    const status = await runStatusCheck(candidate, scriptPath);
    if (!status) continue;
    lastStatus = status;
    if (status.available) {
      cachedPython = candidate;
      cachedStatus = status;
      return status;
    }
    // If the user explicitly configured a Python executable, do not silently
    // fall through to a different environment.
    if (process.env.RESCRIPT_WHISPER_PYTHON?.trim()) break;
  }

  cachedPython = null;
  cachedStatus =
    lastStatus ??
    ({
      available: false,
      message:
        "Python was not found. Install Python 3.9 or newer, install faster-whisper, and set RESCRIPT_WHISPER_PYTHON if needed. See sidecar/README.md.",
      pythonCommand: null,
      pythonVersion: null,
      fasterWhisperVersion: null,
    } satisfies SidecarStatus);
  return cachedStatus;
}

function isTrustedSender(event: IpcMainInvokeEvent): boolean {
  const url = event.senderFrame?.url ?? event.sender.getURL();
  return (
    url.startsWith("app://") ||
    url.startsWith("http://localhost:") ||
    url.startsWith("http://127.0.0.1:")
  );
}

function wavBytes(value: unknown): Buffer | null {
  if (value instanceof ArrayBuffer) return Buffer.from(value);
  if (ArrayBuffer.isView(value)) {
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  }
  return null;
}

function parseRequest(value: unknown): SidecarRequest | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const request = value as Record<string, unknown>;
  if (
    typeof request.jobId !== "string" ||
    !JOB_ID_PATTERN.test(request.jobId) ||
    typeof request.duration !== "number" ||
    !Number.isFinite(request.duration) ||
    request.duration <= 0 ||
    request.sampleRate !== 16000
  ) {
    return null;
  }
  const wav = wavBytes(request.wav);
  if (!wav || wav.byteLength < 44 || wav.byteLength > MAX_WAV_BYTES) return null;
  if (wav.toString("ascii", 0, 4) !== "RIFF" || wav.toString("ascii", 8, 12) !== "WAVE") {
    return null;
  }
  return {
    jobId: request.jobId,
    wav,
    duration: request.duration,
    sampleRate: request.sampleRate,
  };
}

function sendEvent(job: ActiveJob, event: SidecarEvent): void {
  if (job.sender.isDestroyed()) return;
  job.sender.send("sidecar:event", { jobId: job.id, event });
}

async function cleanupJob(job: ActiveJob): Promise<void> {
  if (job.killTimer) clearTimeout(job.killTimer);
  if (activeJob === job) activeJob = null;
  await rm(job.tempDir, { recursive: true, force: true }).catch(() => undefined);
}

function stopJob(job: ActiveJob, notify: boolean): void {
  if (job.finished) return;
  job.cancelled = true;
  if (notify && !job.sawTerminalEvent) {
    job.sawTerminalEvent = true;
    sendEvent(job, {
      type: "error",
      code: "cancelled",
      message: "faster-whisper transcription was cancelled.",
    });
  }
  job.child.kill("SIGTERM");
  job.killTimer = setTimeout(() => {
    if (!job.finished) job.child.kill("SIGKILL");
  }, 3000);
  job.killTimer.unref();
}

async function startTranscription(
  sender: WebContents,
  request: SidecarRequest
): Promise<{ jobId: string }> {
  const status = await getSidecarStatus();
  if (!status.available || !cachedPython) {
    throw new Error(status.message);
  }
  if (activeJob && !activeJob.finished) {
    stopJob(activeJob, true);
  }

  const tempDir = await mkdtemp(join(tmpdir(), "rescript-sidecar-"));
  const audioPath = join(tempDir, "audio.wav");
  await writeFile(audioPath, request.wav, { mode: 0o600 });

  const args = [
    ...cachedPython.args,
    sidecarScriptPath(),
    "--audio",
    audioPath,
    "--duration",
    String(request.duration),
  ];
  const child = spawn(cachedPython.command, args, {
    env: sidecarEnvironment(),
    shell: false,
    windowsHide: true,
  });

  const job: ActiveJob = {
    id: request.jobId,
    sender,
    child,
    tempDir,
    cancelled: false,
    finished: false,
    sawTerminalEvent: false,
    stderrTail: "",
    killTimer: null,
  };
  activeJob = job;

  let stdoutBuffer = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    stdoutBuffer += chunk;
    let newline = stdoutBuffer.indexOf("\n");
    while (newline >= 0) {
      const line = stdoutBuffer.slice(0, newline);
      stdoutBuffer = stdoutBuffer.slice(newline + 1);
      const event = parseSidecarEventLine(line);
      if (event) {
        if (event.type === "complete" || event.type === "error") {
          job.sawTerminalEvent = true;
        }
        if (!job.cancelled || event.type !== "complete") {
          sendEvent(job, event);
        }
      }
      newline = stdoutBuffer.indexOf("\n");
    }
  });
  child.stderr.on("data", (chunk: string) => {
    job.stderrTail = `${job.stderrTail}${chunk}`.slice(-8192);
  });
  child.on("error", (error) => {
    if (!job.sawTerminalEvent && !job.cancelled) {
      job.sawTerminalEvent = true;
      sendEvent(job, {
        type: "error",
        code: "spawn_failed",
        message: `Could not start the faster-whisper sidecar: ${error.message}`,
      });
    }
  });
  child.on("close", (code, signal) => {
    job.finished = true;
    const trailing = parseSidecarEventLine(stdoutBuffer);
    if (trailing && !job.sawTerminalEvent) {
      job.sawTerminalEvent =
        trailing.type === "complete" || trailing.type === "error";
      if (!job.cancelled || trailing.type !== "complete") {
        sendEvent(job, trailing);
      }
    }
    if (!job.sawTerminalEvent && !job.cancelled) {
      const detail = job.stderrTail.trim().split(/\r?\n/).at(-1);
      sendEvent(job, {
        type: "error",
        code: "sidecar_exited",
        message:
          detail ||
          `The faster-whisper sidecar exited before finishing (code ${code ?? "unknown"}${signal ? `, signal ${signal}` : ""}).`,
      });
    }
    void cleanupJob(job);
  });

  sender.once("destroyed", () => {
    if (activeJob === job && !job.finished) stopJob(job, false);
  });

  return { jobId: job.id };
}

export function registerSidecarIpc(): void {
  if (ipcRegistered) return;
  ipcRegistered = true;

  ipcMain.handle("sidecar:status", async (event, force: unknown) => {
    if (!isTrustedSender(event)) throw new Error("Untrusted sidecar status request.");
    return getSidecarStatus(force === true);
  });

  ipcMain.handle("sidecar:transcribe", async (event, value: unknown) => {
    if (!isTrustedSender(event)) throw new Error("Untrusted sidecar transcription request.");
    const request = parseRequest(value);
    if (!request) throw new Error("Invalid faster-whisper sidecar request.");
    return startTranscription(event.sender, request);
  });

  ipcMain.handle("sidecar:cancel", async (event) => {
    if (!isTrustedSender(event)) throw new Error("Untrusted sidecar cancel request.");
    if (activeJob && activeJob.sender === event.sender && !activeJob.finished) {
      stopJob(activeJob, true);
      return true;
    }
    return false;
  });
}

export function shutdownSidecar(): void {
  if (activeJob && !activeJob.finished) stopJob(activeJob, false);
}
