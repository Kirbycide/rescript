"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { ArchiveRestore, Download, History, Upload } from "lucide-react";
import { useEditorStore } from "@/lib/store";
import {
  backupMatchesState,
  listProjectBackups,
  parseProjectBackup,
  projectKeyForState,
  putProjectBackup,
  serializeProjectBackup,
  type ProjectBackup,
} from "@/lib/backups";

function formatBackupTime(ts: number): string {
  return new Date(ts).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function downloadBackup(backup: ProjectBackup) {
  const blob = new Blob([serializeProjectBackup(backup)], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  const stamp = new Date(backup.createdAt)
    .toISOString()
    .replace(/[:.]/g, "-");
  a.href = url;
  a.download = `${backup.media.name}.rescript-backup-${stamp}.json`;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function BackupsMenu() {
  const status = useEditorStore((s) => s.status);
  const createBackup = useEditorStore((s) => s.createBackup);
  const restoreBackup = useEditorStore((s) => s.restoreBackup);

  const [open, setOpen] = useState(false);
  const [backups, setBackups] = useState<ProjectBackup[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const importRef = useRef<HTMLInputElement>(null);
  const panelId = useId();

  const refresh = useCallback(async () => {
    const state = useEditorStore.getState();
    const projectKey = projectKeyForState(state);
    if (!projectKey) {
      setBackups([]);
      return;
    }
    try {
      setBackups(await listProjectBackups(projectKey));
    } catch (err) {
      console.warn("Failed to list project backups.", err);
      setMessage("Could not read backups.");
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    const onPointer = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const restore = useCallback(
    async (backup: ProjectBackup) => {
      const state = useEditorStore.getState();
      const matches = backupMatchesState(backup, state);
      const warning = matches
        ? ""
        : "\n\nThis backup appears to belong to a different media file.";
      if (
        !window.confirm(
          `Restore “${backup.label}” from ${formatBackupTime(backup.createdAt)}?${warning}\n\nA backup of the current edit will be made first.`
        )
      ) {
        return;
      }
      setBusy(true);
      setMessage(null);
      try {
        await createBackup("pre-restore", "Before restoring a backup");
        restoreBackup(backup);
        setMessage("Backup restored.");
        await refresh();
      } catch (err) {
        console.warn("Failed to restore project backup.", err);
        setMessage("Could not restore that backup.");
      } finally {
        setBusy(false);
      }
    },
    [createBackup, refresh, restoreBackup]
  );

  const makeManualBackup = useCallback(async () => {
    setBusy(true);
    setMessage(null);
    try {
      const backup = await createBackup("manual", "Manual backup");
      setMessage(backup ? "Backup saved." : "Nothing to back up yet.");
      await refresh();
    } finally {
      setBusy(false);
    }
  }, [createBackup, refresh]);

  const importBackup = useCallback(
    async (file: File | undefined) => {
      if (!file) return;
      setBusy(true);
      setMessage(null);
      try {
        const backup = parseProjectBackup(JSON.parse(await file.text()));
        if (backupMatchesState(backup, useEditorStore.getState())) {
          await putProjectBackup({ ...backup, reason: "imported" });
        }
        await restore(backup);
      } catch (err) {
        setMessage(
          err instanceof Error ? err.message : "Could not import that backup."
        );
      } finally {
        setBusy(false);
        if (importRef.current) importRef.current.value = "";
      }
    },
    [restore]
  );

  if (status !== "ready" && status !== "exporting") return null;

  return (
    <div ref={rootRef} className="relative shrink-0">
      <button
        type="button"
        aria-label="Project backups"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={panelId}
        title="Project backups"
        onClick={() => {
          const next = !open;
          setOpen(next);
          if (next) void refresh();
        }}
        className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
      >
        <History size={16} />
      </button>

      <div
        id={panelId}
        role="dialog"
        aria-label="Project backups"
        hidden={!open}
        className="absolute right-0 top-[calc(100%+0.5rem)] z-30 w-[22rem] max-w-[calc(100vw-1rem)] overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-lg shadow-zinc-900/5 dark:border-zinc-700 dark:bg-zinc-900 dark:shadow-black/40"
        style={open ? undefined : { display: "none" }}
      >
        <div className="border-b border-zinc-100 px-3 py-2.5 dark:border-zinc-800">
          <p className="text-[13px] font-semibold text-zinc-800 dark:text-zinc-100">
            Edit backups
          </p>
          <p className="mt-0.5 text-xs leading-5 text-zinc-500 dark:text-zinc-400">
            Session-start, periodic, and safety backups store edit state only,
            not another copy of the media.
          </p>
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void makeManualBackup()}
              className="flex h-8 cursor-pointer items-center gap-1.5 rounded-lg bg-zinc-900 px-3 text-xs font-medium text-white transition hover:bg-zinc-700 disabled:cursor-not-allowed disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
            >
              <ArchiveRestore size={14} />
              Back up now
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => importRef.current?.click()}
              className="flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-zinc-200 px-3 text-xs font-medium text-zinc-700 transition hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-40 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
            >
              <Upload size={14} />
              Import JSON
            </button>
            <input
              ref={importRef}
              type="file"
              accept="application/json,.json"
              className="hidden"
              onChange={(e) => void importBackup(e.target.files?.[0])}
            />
          </div>
          {message && (
            <p className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">
              {message}
            </p>
          )}
        </div>

        <div className="max-h-80 overflow-y-auto py-1.5">
          {backups.length === 0 ? (
            <p className="px-3 py-3 text-[13px] text-zinc-500 dark:text-zinc-400">
              No backups for this project yet.
            </p>
          ) : (
            backups.map((backup) => (
              <div
                key={backup.id}
                className="flex items-center gap-2 px-3 py-2 hover:bg-zinc-50 dark:hover:bg-zinc-800/80"
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13px] font-medium text-zinc-700 dark:text-zinc-200">
                    {backup.label}
                  </p>
                  <p className="text-xs text-zinc-400 dark:text-zinc-500">
                    {formatBackupTime(backup.createdAt)} · {backup.words.length}{" "}
                    words · {backup.manualCuts.length} manual cuts
                  </p>
                </div>
                <button
                  type="button"
                  title="Download backup JSON"
                  aria-label={`Download ${backup.label}`}
                  onClick={() => downloadBackup(backup)}
                  className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
                >
                  <Download size={15} />
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void restore(backup)}
                  className="h-8 shrink-0 cursor-pointer rounded-lg border border-zinc-200 px-2.5 text-xs font-medium text-zinc-700 transition hover:bg-zinc-100 disabled:cursor-not-allowed disabled:opacity-40 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
                >
                  Restore
                </button>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
