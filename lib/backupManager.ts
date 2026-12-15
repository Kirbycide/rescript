/**
 * Session-level backup triggers.
 *
 * The store captures the pre-change state synchronously, then this module
 * writes it asynchronously. That ordering matters: a backup labelled
 * "before first change" must contain the state before the edit, even though
 * IndexedDB writes finish later.
 */

import {
  backupChecksum,
  captureProjectBackup,
  PERIODIC_BACKUP_INTERVAL_MS,
  projectKeyForState,
  putProjectBackup,
  type BackupReason,
  type BackupSourceState,
  type ProjectBackup,
} from "./backups";

const sessionId =
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `session-${Date.now()}`;

const sessionBackupKeys = new Set<string>();
let lastPeriodicAt = 0;
let lastPeriodicChecksum: string | null = null;
let lastPeriodicProjectKey: string | null = null;

export function currentBackupSessionId(): string {
  return sessionId;
}

function stateChecksum(state: BackupSourceState): string {
  return backupChecksum({
    words: state.words,
    manualCuts: state.manualCuts,
    sceneBoundaries: state.sceneBoundaries,
    showDeleted: state.showDeleted,
  });
}

async function writeBackup(backup: ProjectBackup | null): Promise<ProjectBackup | null> {
  if (!backup) return null;
  try {
    await putProjectBackup(backup);
    return backup;
  } catch (err) {
    console.warn("Failed to write project backup.", err);
    return null;
  }
}

export function captureBackupForState(
  state: BackupSourceState,
  reason: BackupReason,
  label?: string
): ProjectBackup | null {
  return captureProjectBackup(state, { sessionId, reason, label });
}

export async function createBackupForState(
  state: BackupSourceState,
  reason: BackupReason,
  label?: string
): Promise<ProjectBackup | null> {
  return writeBackup(captureBackupForState(state, reason, label));
}

/**
 * Capture and queue the session-start backup before the first edit to a
 * project in this app session. Returns immediately; the snapshot itself is
 * taken before the caller mutates editor state.
 */
export function ensureSessionStartBackup(state: BackupSourceState): void {
  const projectKey = projectKeyForState(state);
  if (!projectKey || sessionBackupKeys.has(projectKey)) return;
  const backup = captureBackupForState(state, "session-start");
  if (!backup) return;
  sessionBackupKeys.add(projectKey);
  void writeBackup(backup);
}

export async function createPeriodicBackupIfChanged(
  state: BackupSourceState,
  now = Date.now()
): Promise<ProjectBackup | null> {
  const projectKey = projectKeyForState(state);
  if (!projectKey) return null;
  if (now - lastPeriodicAt < PERIODIC_BACKUP_INTERVAL_MS) return null;

  const checksum = stateChecksum(state);
  if (
    lastPeriodicProjectKey === projectKey &&
    lastPeriodicChecksum === checksum
  ) {
    lastPeriodicAt = now;
    return null;
  }

  const backup = captureBackupForState(state, "periodic");
  if (!backup) return null;
  const written = await writeBackup(backup);
  if (written) {
    lastPeriodicAt = now;
    lastPeriodicChecksum = checksum;
    lastPeriodicProjectKey = projectKey;
  }
  return written;
}

/** Test hook for the module-level session state. */
export function resetBackupManagerForTests(): void {
  sessionBackupKeys.clear();
  lastPeriodicAt = 0;
  lastPeriodicChecksum = null;
  lastPeriodicProjectKey = null;
}
