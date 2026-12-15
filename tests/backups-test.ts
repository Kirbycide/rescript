import {
  backupMatchesState,
  backupsToPrune,
  captureProjectBackup,
  MAX_BACKUPS_PER_PROJECT,
  MAX_PERIODIC_BACKUPS_PER_PROJECT,
  parseProjectBackup,
  serializeProjectBackup,
  type BackupSourceState,
  type ProjectBackup,
} from "../lib/backups";

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(msg);
}

const file = new File(["fake media"], "tutorial.mp4", {
  type: "video/mp4",
  lastModified: 123456,
});

const state: BackupSourceState = {
  projectId: "project-1",
  videoFile: file,
  mediaKind: "video",
  duration: 12.5,
  model: "small",
  showDeleted: true,
  words: [
    { id: 1, text: "hello", start: 0, end: 0.4, speaker: 0, deleted: false },
    { id: 2, text: "um", start: 0.5, end: 0.8, speaker: 0, deleted: true },
  ],
  manualCuts: [{ id: 1, start: 2, end: 3 }],
  sceneBoundaries: [{ id: 1, time: 4 }],
};

const backup = captureProjectBackup(state, {
  sessionId: "session-1",
  reason: "session-start",
  createdAt: 1000,
  id: "backup-1",
});
if (!backup) throw new Error("backup captured");
const capturedBackup: ProjectBackup = backup;
assert(backup.projectKey === "project:project-1", "project key");
assert(backup.words.length === 2, "words captured");
assert(backupMatchesState(backup, state), "backup matches media");

const roundTrip = parseProjectBackup(JSON.parse(serializeProjectBackup(backup)));
assert(roundTrip.id === backup.id, "round trip id");
assert(roundTrip.checksum === backup.checksum, "round trip checksum");

let rejected = false;
try {
  parseProjectBackup({ ...backup, words: [{ ...backup.words[0], text: "changed" }] });
} catch {
  rejected = true;
}
assert(rejected, "checksum mismatch rejected");

function makeBackup(
  id: string,
  createdAt: number,
  reason: ProjectBackup["reason"]
): ProjectBackup {
  return { ...capturedBackup, id, createdAt, reason };
}

const periodic = Array.from(
  { length: MAX_PERIODIC_BACKUPS_PER_PROJECT + 3 },
  (_, i) => makeBackup(`periodic-${i}`, i, "periodic")
);
const prunedPeriodic = backupsToPrune(periodic);
assert(prunedPeriodic.length === 3, "periodic retention cap");
assert(
  prunedPeriodic.every((b) => b.reason === "periodic"),
  "periodic pruning only removes periodic backups first"
);

const mixed = [
  ...Array.from({ length: MAX_BACKUPS_PER_PROJECT }, (_, i) =>
    makeBackup(`manual-${i}`, i + 100, "manual")
  ),
  makeBackup("session-start", 1, "session-start"),
];
const prunedMixed = backupsToPrune(mixed);
assert(prunedMixed.length === 1, "overall retention cap");
assert(prunedMixed[0].id === "session-start", "oldest removed at overall cap");

console.log("ALL BACKUP TESTS PASSED");
