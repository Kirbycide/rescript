"use client";

/**
 * [Muse] Transcript-source option for the desktop faster-whisper sidecar.
 * It checks readiness when mounted, but remains selectable when setup is
 * missing so the user can install the dependency and retry without hunting
 * for a disabled control.  Transcription checks status again before starting.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { Cpu, Loader2 } from "lucide-react";
import type { SidecarStatus } from "@/types/rescript-desktop";
import { ModelOption, useModelOption, useOptionTrigger } from "./ModelSelector";

export default function SidecarOption() {
  const [status, setStatus] = useState<SidecarStatus | null>(null);
  const [checking, setChecking] = useState(true);
  const statusRef = useRef<SidecarStatus | null>(null);
  const checkingRef = useRef(false);

  const checkStatus = useCallback(async () => {
    if (checkingRef.current) return;
    checkingRef.current = true;
    try {
      const desktop = window.rescriptDesktop;
      const next = desktop
        ? await desktop.getSidecarStatus()
        : {
            available: false,
            message: "Desktop app only.",
            pythonCommand: null,
            pythonVersion: null,
            fasterWhisperVersion: null,
          };
      statusRef.current = next;
      setStatus(next);
    } catch (err) {
      const next = {
        available: false,
        message:
          err instanceof Error
            ? err.message
            : "Could not check the faster-whisper sidecar.",
        pythonCommand: null,
        pythonVersion: null,
        fasterWhisperVersion: null,
      };
      statusRef.current = next;
      setStatus(next);
    } finally {
      checkingRef.current = false;
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    queueMicrotask(() => void checkStatus());
    // If setup was missing, recheck when the user returns to Rescript after
    // installing it in a terminal.  Available status is cached by Electron.
    const onFocus = () => {
      if (!statusRef.current?.available && !checkingRef.current) {
        setChecking(true);
        void checkStatus();
      }
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [checkStatus]);

  return (
    <ModelOption
      id="faster-whisper"
      label="faster-whisper sidecar"
      meta="desktop"
      icon={Cpu}
      autoTrigger={false}
      onSelect={(ctx) => {
        ctx.select();
        ctx.closeMenu();
        if (!statusRef.current?.available && !checkingRef.current) {
          setChecking(true);
          void checkStatus();
        }
      }}
    >
      <SidecarTrigger checking={checking} status={status} />
      <SidecarStatusText checking={checking} status={status} />
    </ModelOption>
  );
}

function SidecarTrigger({
  checking,
  status,
}: {
  checking: boolean;
  status: SidecarStatus | null;
}) {
  useOptionTrigger("faster-whisper", {
    label: checking
      ? "faster-whisper…"
      : status?.available
        ? "faster-whisper sidecar"
        : "faster-whisper setup needed",
    icon: Cpu,
    iconClassName:
      status && !status.available
        ? "text-amber-500"
        : "text-zinc-500 dark:text-zinc-400",
    busy: checking,
  });
  return null;
}

function SidecarStatusText({
  checking,
  status,
}: {
  checking: boolean;
  status: SidecarStatus | null;
}) {
  const { selected } = useModelOption();
  if (!selected && !checking && status?.available) return null;

  let text: string;
  if (checking) {
    text = "Checking Python and faster-whisper…";
  } else if (status?.available) {
    const versions = [
      status.pythonVersion ? `Python ${status.pythonVersion}` : null,
      status.fasterWhisperVersion
        ? `faster-whisper ${status.fasterWhisperVersion}`
        : "faster-whisper",
    ]
      .filter(Boolean)
      .join(" · ");
    text = `Ready · ${versions}. First use may download the model.`;
  } else {
    text = status?.message ?? "Sidecar setup is needed. See sidecar/README.md.";
  }

  return (
    <span
      className={`pl-[1.625rem] text-[11px] leading-snug ${
        status && !status.available
          ? "text-amber-600 dark:text-amber-400"
          : "text-zinc-500 dark:text-zinc-400"
      }`}
    >
      {checking ? (
        <span className="inline-flex items-center gap-1">
          <Loader2 size={11} className="animate-spin" />
          {text}
        </span>
      ) : (
        text
      )}
    </span>
  );
}
