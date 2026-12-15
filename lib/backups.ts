/**
 * Versioned edit-state backups for the unstable MIT fork.
 *
 * Backups deliberately do not contain media bytes. They store the transcript,
 * deleted-word flags, manual cuts, scene boundaries, and enough media
 * identification to warn when a backup belongs to a different file.
 */

import type { MediaKind } from "./media";
import type { ModelChoice } from "./models";
import { isModelChoice } from "./models";
import type { ManualCut, SceneBoundary, Word } from "./types";

export const BACKUP_FORMAT = "rescript-edit-backup";
export const BACKUP_VERSION = 1;
export const PERIODIC_BACKUP_INTERVAL_MS = 5 * 60 * 1000;
export const MAX_PERIODIC_BACKUPS_PER_PROJECT = 20;
export const MAX_BACKUPS_PER_PROJECT = 50;

export type BackupReason =
  | "session-start"
  | "periodic"
  | "pre-risky-operation"
  | "pre-restore"
  | "manual"
  | "imported";

export interface BackupMediaIdentity {
  name: string;
  size: number;
  type: string;
  lastModified: number;
  duration: number;
  mediaKind: MediaKind;
}

export interface ProjectBackup {
  format: typeof BACKUP_FORMAT;
  version: typeof BACKUP_VERSION;
  id: string;
  projectId: string | null;
  projectKey: string;
  sessionId: string;
  reason: BackupReason;
  label: string;
  createdAt: number;
  media: BackupMediaIdentity;
  model: ModelChoice;
  showDeleted: boolean;
  words: Word[];
  manualCuts: ManualCut[];
  sceneBoundaries: SceneBoundary[];
  /** Integrity check over the edit state; not a security signature. */
  checksum: string;
}

export interface BackupSourceState {
  projectId: string | null;
  videoFile: File | null;
  mediaKind: MediaKind | null;
  duration: number;
  model: ModelChoice;
  showDeleted: boolean;
  words: Word[];
  manualCuts: ManualCut[];
  sceneBoundaries: SceneBoundary[];
}

const DB_NAME = "rescript-project-backups";
const DB_VERSION = 1;
const STORE = "backups";

let dbPromise: Promise<IDBDatabase> | null = null;
let liveDb: IDBDatabase | null = null;

function forgetDb(db: IDBDatabase) {
  if (liveDb !== db) return;
  liveDb = null;
  dbPromise = null;
}

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB is not available."));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        const store = db.createObjectStore(STORE, { keyPath: "id" });
        store.createIndex("projectKey", "projectKey", { unique: false });
        store.createIndex("createdAt", "createdAt", { unique: false });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      liveDb = db;
      db.onversionchange = () => {
        db.close();
        forgetDb(db);
      };
      db.onclose = () => forgetDb(db);
      resolve(db);
    };
    req.onerror = () => {
      dbPromise = null;
      reject(req.error ?? new Error("Failed to open backups DB."));
    };
  });
  return dbPromise;
}

function idbReq<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB request failed."));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed."));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted."));
  });
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isWord(value: unknown): value is Word {
  return (
    isRecord(value) &&
    isFiniteNumber(value.id) &&
    typeof value.text === "string" &&
    isFiniteNumber(value.start) &&
    isFiniteNumber(value.end) &&
    value.end >= value.start &&
    isFiniteNumber(value.speaker) &&
    typeof value.deleted === "boolean"
  );
}

function isManualCut(value: unknown): value is ManualCut {
  return (
    isRecord(value) &&
    isFiniteNumber(value.id) &&
    isFiniteNumber(value.start) &&
    isFiniteNumber(value.end) &&
    value.end >= value.start
  );
}

function isSceneBoundary(value: unknown): value is SceneBoundary {
  return isRecord(value) && isFiniteNumber(value.id) && isFiniteNumber(value.time);
}

function isBackupReason(value: unknown): value is BackupReason {
  return (
    value === "session-start" ||
    value === "periodic" ||
    value === "pre-risky-operation" ||
    value === "pre-restore" ||
    value === "manual" ||
    value === "imported"
  );
}

export function mediaIdentityFromState(
  state: BackupSourceState
): BackupMediaIdentity | null {
  if (!state.videoFile || !state.mediaKind) return null;
  return {
    name: state.videoFile.name,
    size: state.videoFile.size,
    type: state.videoFile.type,
    lastModified: state.videoFile.lastModified,
    duration: state.duration,
    mediaKind: state.mediaKind,
  };
}

export function projectKeyForState(state: BackupSourceState): string | null {
  if (state.projectId) return `project:${state.projectId}`;
  const media = mediaIdentityFromState(state);
  if (!media) return null;
  return [
    "media",
    media.name,
    media.size,
    media.lastModified,
    Math.round(media.duration * 1000),
  ].join(":");
}

export function backupChecksum(input: {
  words: Word[];
  manualCuts: ManualCut[];
  sceneBoundaries: SceneBoundary[];
  showDeleted: boolean;
}): string {
  const text = JSON.stringify(input);
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function captureProjectBackup(
  state: BackupSourceState,
  options: {
    sessionId: string;
    reason: BackupReason;
    label?: string;
    createdAt?: number;
    id?: string;
  }
): ProjectBackup | null {
  const media = mediaIdentityFromState(state);
  const projectKey = projectKeyForState(state);
  if (!media || !projectKey) return null;
  if (
    state.words.length === 0 &&
    state.manualCuts.length === 0 &&
    state.sceneBoundaries.length === 0
  ) {
    return null;
  }

  const words = clone(state.words);
  const manualCuts = clone(state.manualCuts);
  const sceneBoundaries = clone(state.sceneBoundaries);
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    id: options.id ?? crypto.randomUUID(),
    projectId: state.projectId,
    projectKey,
    sessionId: options.sessionId,
    reason: options.reason,
    label: options.label ?? defaultBackupLabel(options.reason),
    createdAt: options.createdAt ?? Date.now(),
    media,
    model: state.model,
    showDeleted: state.showDeleted,
    words,
    manualCuts,
    sceneBoundaries,
    checksum: backupChecksum({
      words,
      manualCuts,
      sceneBoundaries,
      showDeleted: state.showDeleted,
    }),
  };
}

export function defaultBackupLabel(reason: BackupReason): string {
  switch (reason) {
    case "session-start":
      return "Before first change this session";
    case "periodic":
      return "Periodic backup";
    case "pre-risky-operation":
      return "Before risky operation";
    case "pre-restore":
      return "Before restoring a backup";
    case "manual":
      return "Manual backup";
    case "imported":
      return "Imported backup";
  }
}

export function parseProjectBackup(value: unknown): ProjectBackup {
  if (!isRecord(value)) throw new Error("Backup file is not a JSON object.");
  if (value.format !== BACKUP_FORMAT) {
    throw new Error("This is not a Rescript edit-state backup.");
  }
  if (value.version !== BACKUP_VERSION) {
    throw new Error(`Unsupported backup version: ${String(value.version)}`);
  }
  if (
    typeof value.id !== "string" ||
    (value.projectId !== null && typeof value.projectId !== "string") ||
    typeof value.projectKey !== "string" ||
    typeof value.sessionId !== "string" ||
    !isBackupReason(value.reason) ||
    typeof value.label !== "string" ||
    !isFiniteNumber(value.createdAt) ||
    !isModelChoice(value.model) ||
    typeof value.showDeleted !== "boolean" ||
    typeof value.checksum !== "string"
  ) {
    throw new Error("Backup metadata is incomplete or invalid.");
  }
  if (!isRecord(value.media)) throw new Error("Backup media identity is missing.");
  const media = value.media;
  if (
    typeof media.name !== "string" ||
    !isFiniteNumber(media.size) ||
    typeof media.type !== "string" ||
    !isFiniteNumber(media.lastModified) ||
    !isFiniteNumber(media.duration) ||
    (media.mediaKind !== "video" && media.mediaKind !== "audio")
  ) {
    throw new Error("Backup media identity is invalid.");
  }
  if (!Array.isArray(value.words) || !value.words.every(isWord)) {
    throw new Error("Backup transcript words are invalid.");
  }
  if (!Array.isArray(value.manualCuts) || !value.manualCuts.every(isManualCut)) {
    throw new Error("Backup manual cuts are invalid.");
  }
  if (
    !Array.isArray(value.sceneBoundaries) ||
    !value.sceneBoundaries.every(isSceneBoundary)
  ) {
    throw new Error("Backup scene boundaries are invalid.");
  }

  const backup = clone(value) as unknown as ProjectBackup;
  const expected = backupChecksum({
    words: backup.words,
    manualCuts: backup.manualCuts,
    sceneBoundaries: backup.sceneBoundaries,
    showDeleted: backup.showDeleted,
  });
  if (expected !== backup.checksum) {
    throw new Error("Backup checksum does not match its edit state.");
  }
  return backup;
}

export function serializeProjectBackup(backup: ProjectBackup): string {
  return `${JSON.stringify(backup, null, 2)}\n`;
}

export function backupMatchesState(
  backup: ProjectBackup,
  state: BackupSourceState
): boolean {
  const media = mediaIdentityFromState(state);
  if (!media) return false;
  if (backup.projectId && state.projectId) {
    return backup.projectId === state.projectId;
  }
  return (
    backup.media.name === media.name &&
    backup.media.size === media.size &&
    backup.media.lastModified === media.lastModified &&
    Math.abs(backup.media.duration - media.duration) < 0.25
  );
}

/**
 * Decide which backups retention may remove. Periodic backups roll first;
 * session-start, manual, pre-restore, and pre-risky backups are preserved
 * until the much larger overall cap is reached.
 */
export function backupsToPrune(backups: ProjectBackup[]): ProjectBackup[] {
  const sorted = [...backups].sort((a, b) => b.createdAt - a.createdAt);
  const remove = new Map<string, ProjectBackup>();

  const periodic = sorted.filter((b) => b.reason === "periodic");
  for (const backup of periodic.slice(MAX_PERIODIC_BACKUPS_PER_PROJECT)) {
    remove.set(backup.id, backup);
  }

  const remaining = sorted.filter((b) => !remove.has(b.id));
  if (remaining.length > MAX_BACKUPS_PER_PROJECT) {
    const removable = remaining
      .filter((b) => b.reason === "periodic")
      .sort((a, b) => a.createdAt - b.createdAt);
    let excess = remaining.length - MAX_BACKUPS_PER_PROJECT;
    for (const backup of removable) {
      if (excess <= 0) break;
      remove.set(backup.id, backup);
      excess--;
    }
    if (excess > 0) {
      const oldest = remaining
        .filter((b) => !remove.has(b.id))
        .sort((a, b) => a.createdAt - b.createdAt);
      for (const backup of oldest) {
        if (excess <= 0) break;
        remove.set(backup.id, backup);
        excess--;
      }
    }
  }

  return [...remove.values()];
}

export async function putProjectBackup(backup: ProjectBackup): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORE, "readwrite");
  const store = tx.objectStore(STORE);
  store.put(clone(backup));

  const existing = await idbReq(
    store.index("projectKey").getAll(backup.projectKey) as IDBRequest<
      ProjectBackup[]
    >
  );
  const all = existing.some((b) => b.id === backup.id)
    ? existing
    : [...existing, backup];
  for (const old of backupsToPrune(all)) {
    if (old.id !== backup.id) store.delete(old.id);
  }
  await txDone(tx);
}

export async function listProjectBackups(
  projectKey: string
): Promise<ProjectBackup[]> {
  const db = await openDb();
  const tx = db.transaction(STORE, "readonly");
  const rows = await idbReq(
    tx.objectStore(STORE).index("projectKey").getAll(projectKey) as IDBRequest<
      ProjectBackup[]
    >
  );
  await txDone(tx);
  return rows
    .map((row) => parseProjectBackup(row))
    .sort((a, b) => b.createdAt - a.createdAt);
}

export async function getProjectBackup(
  id: string
): Promise<ProjectBackup | null> {
  const db = await openDb();
  const tx = db.transaction(STORE, "readonly");
  const row = await idbReq(
    tx.objectStore(STORE).get(id) as IDBRequest<ProjectBackup | undefined>
  );
  await txDone(tx);
  return row ? parseProjectBackup(row) : null;
}
