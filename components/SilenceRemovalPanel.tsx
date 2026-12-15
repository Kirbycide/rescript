"use client";

import { useEffect, useMemo, useState } from "react";
import { Scissors, VolumeX, X } from "lucide-react";
import { useEditorStore } from "@/lib/store";
import { useCutRanges } from "@/hooks/useCutRanges";
import { formatTime, getClipSegments, getKeepRanges } from "@/lib/edits";
import {
  DEFAULT_SILENCE_OPTIONS,
  findSilenceCandidates,
  invertRange,
  type SilenceCandidate,
} from "@/lib/silence";
import { VAD_SAMPLE_RATE } from "@/lib/vad";
import type { TimeRange } from "@/lib/types";

function SliderNumber({
  label,
  value,
  min,
  max,
  step,
  unit,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit: string;
  onChange: (value: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const shown = draft ?? String(value);

  const commitDraft = () => {
    if (draft === null) return;
    const parsed = Number(draft);
    if (Number.isFinite(parsed)) {
      onChange(Math.min(max, Math.max(min, parsed)));
    }
    setDraft(null);
  };

  return (
    <label className="block">
      <span className="mb-1 flex items-center justify-between gap-3 text-xs font-medium text-zinc-600 dark:text-zinc-300">
        {label}
        <span className="flex items-center gap-1">
          <input
            type="number"
            min={min}
            max={max}
            step={step}
            value={shown}
            onChange={(e) => {
              setDraft(e.target.value);
              const parsed = Number(e.target.value);
              if (Number.isFinite(parsed) && parsed >= min && parsed <= max) {
                onChange(parsed);
              }
            }}
            onBlur={commitDraft}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur();
            }}
            className="h-7 w-20 rounded-md border border-zinc-200 bg-white px-2 text-right text-xs tabular-nums text-zinc-800 outline-none focus:border-zinc-400 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
          />
          <span className="w-6 text-zinc-400">{unit}</span>
        </span>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => {
          setDraft(null);
          onChange(Number(e.target.value));
        }}
        className="w-full accent-zinc-900 dark:accent-zinc-100"
      />
    </label>
  );
}

export default function SilenceRemovalPanel() {
  const open = useEditorStore((s) => s.silencePanelOpen);
  const setOpen = useEditorStore((s) => s.setSilencePanelOpen);
  const ranges = useEditorStore((s) => s.silenceRanges);
  const setRanges = useEditorStore((s) => s.setSilenceRanges);
  const setPreview = useEditorStore((s) => s.setSilencePreview);
  const words = useEditorStore((s) => s.words);
  const audio = useEditorStore((s) => s.audio);
  const duration = useEditorStore((s) => s.duration);
  const selectedWordIds = useEditorStore((s) => s.selectedWordIds);
  const selectedClipIndex = useEditorStore((s) => s.selectedClipIndex);
  const sceneBoundaries = useEditorStore((s) => s.sceneBoundaries);
  const applySilenceCuts = useEditorStore((s) => s.applySilenceCuts);
  const seekTo = useEditorStore((s) => s.seekTo);
  const cuts = useCutRanges();

  const [minSilence, setMinSilence] = useState(DEFAULT_SILENCE_OPTIONS.minSilence);
  const [keepPause, setKeepPause] = useState(DEFAULT_SILENCE_OPTIONS.keepPause);
  const [strictness, setStrictness] = useState(DEFAULT_SILENCE_OPTIONS.strictness);
  const [trimEnds, setTrimEnds] = useState(DEFAULT_SILENCE_OPTIONS.trimEnds);
  const [disabledIds, setDisabledIds] = useState<Set<string>>(new Set());

  const selectedWordsRange = useMemo<TimeRange | null>(() => {
    const selected = words.filter((w) => selectedWordIds.includes(w.id));
    if (selected.length === 0) return null;
    return {
      start: Math.min(...selected.map((w) => w.start)),
      end: Math.max(...selected.map((w) => w.end)),
    };
  }, [selectedWordIds, words]);

  const selectedClipRange = useMemo<TimeRange | null>(() => {
    if (selectedClipIndex === null) return null;
    const clips = getClipSegments(getKeepRanges(cuts, duration), sceneBoundaries);
    const clip = clips.find((c) => c.index === selectedClipIndex);
    return clip ? { start: clip.start, end: clip.end } : null;
  }, [cuts, duration, sceneBoundaries, selectedClipIndex]);

  const candidates = useMemo<SilenceCandidate[]>(() => {
    if (!open || ranges.length === 0 || duration <= 0) return [];
    return findSilenceCandidates({
      words,
      duration,
      audio,
      sampleRate: VAD_SAMPLE_RATE,
      existingCuts: cuts,
      ranges,
      options: { minSilence, keepPause, strictness, trimEnds },
    });
  }, [
    audio,
    cuts,
    duration,
    keepPause,
    minSilence,
    open,
    ranges,
    strictness,
    trimEnds,
    words,
  ]);

  const enabledCandidates = candidates.filter((c) => !disabledIds.has(c.id));
  const savedSeconds = enabledCandidates.reduce(
    (sum, c) => sum + (c.end - c.start),
    0
  );

  useEffect(() => {
    if (open) setPreview(enabledCandidates);
    // enabledCandidates is derived from candidates + disabledIds; preview is
    // the timeline overlay for exactly the enabled set.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [candidates, disabledIds, open, setPreview]);

  if (!open) return null;

  const rangeLabel =
    ranges.length === 0
      ? "No range chosen yet"
      : ranges
          .map((r) => `${formatTime(r.start)}–${formatTime(r.end)}`)
          .join(", ");

  const chooseRanges = (next: TimeRange[]) => {
    setDisabledIds(new Set());
    setRanges(next);
  };

  return (
    <aside className="absolute right-3 top-14 z-40 flex max-h-[calc(100%-4rem)] w-[24rem] max-w-[calc(100vw-1.5rem)] flex-col overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-xl shadow-zinc-900/10 dark:border-zinc-700 dark:bg-zinc-900 dark:shadow-black/40">
      <div className="flex items-start gap-3 border-b border-zinc-100 px-4 py-3 dark:border-zinc-800">
        <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
          <VolumeX size={16} />
        </div>
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">
            Remove silences in range
          </h2>
          <p className="mt-0.5 text-xs leading-5 text-zinc-500 dark:text-zinc-400">
            Only the chosen range is touched. Loud game audio inside a
            transcript gap is protected by the waveform check.
          </p>
        </div>
        <button
          type="button"
          aria-label="Close silence removal"
          onClick={() => setOpen(false)}
          className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
        >
          <X size={16} />
        </button>
      </div>

      <div className="min-h-0 overflow-y-auto px-4 py-3">
        <p className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
          Range
        </p>
        <p className="mt-1 rounded-lg bg-zinc-50 px-2.5 py-2 text-xs tabular-nums text-zinc-700 dark:bg-zinc-800 dark:text-zinc-200">
          {rangeLabel}
        </p>
        <div className="mt-2 flex flex-wrap gap-1.5">
          <button
            type="button"
            disabled={!selectedWordsRange}
            onClick={() => selectedWordsRange && chooseRanges([selectedWordsRange])}
            className="h-8 cursor-pointer rounded-lg border border-zinc-200 px-2.5 text-xs font-medium text-zinc-700 transition hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-40 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            Selected words
          </button>
          <button
            type="button"
            disabled={!selectedClipRange}
            onClick={() => selectedClipRange && chooseRanges([selectedClipRange])}
            className="h-8 cursor-pointer rounded-lg border border-zinc-200 px-2.5 text-xs font-medium text-zinc-700 transition hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-40 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            Selected clip
          </button>
          <button
            type="button"
            onClick={() => chooseRanges([{ start: 0, end: duration }])}
            className="h-8 cursor-pointer rounded-lg border border-zinc-200 px-2.5 text-xs font-medium text-zinc-700 transition hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            Select all
          </button>
          <button
            type="button"
            disabled={ranges.length !== 1}
            onClick={() => ranges[0] && chooseRanges(invertRange(ranges[0], duration))}
            className="h-8 cursor-pointer rounded-lg border border-zinc-200 px-2.5 text-xs font-medium text-zinc-700 transition hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-40 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            Invert
          </button>
        </div>
        <p className="mt-2 text-xs leading-5 text-zinc-400 dark:text-zinc-500">
          Tip: Shift-drag on the timeline to choose an exact range.
        </p>

        <div className="mt-4 space-y-3">
          <SliderNumber
            label="Minimum silence"
            value={minSilence}
            min={0.3}
            max={3}
            step={0.05}
            unit="sec"
            onChange={setMinSilence}
          />
          <SliderNumber
            label="Pause left behind"
            value={keepPause}
            min={0}
            max={1}
            step={0.05}
            unit="sec"
            onChange={setKeepPause}
          />
          <SliderNumber
            label="Waveform strictness"
            value={strictness}
            min={0}
            max={100}
            step={1}
            unit="%"
            onChange={setStrictness}
          />
          <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-zinc-600 dark:text-zinc-300">
            <input
              type="checkbox"
              checked={trimEnds}
              onChange={(e) => setTrimEnds(e.target.checked)}
              className="h-4 w-4 accent-zinc-900 dark:accent-zinc-100"
            />
            Trim silence at range edges
          </label>
        </div>

        <div className="mt-4 border-t border-zinc-100 pt-3 dark:border-zinc-800">
          <p className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
            Preview
          </p>
          <p className="mt-1 text-sm text-zinc-800 dark:text-zinc-100">
            {enabledCandidates.length} of {candidates.length} silences · saves{" "}
            {savedSeconds.toFixed(1)} sec
          </p>

          <div className="mt-2 max-h-56 space-y-1 overflow-y-auto">
            {candidates.length === 0 ? (
              <p className="rounded-lg bg-zinc-50 px-2.5 py-2 text-xs text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400">
                No waveform-quiet silences match these settings in the range.
              </p>
            ) : (
              candidates.map((candidate) => {
                const enabled = !disabledIds.has(candidate.id);
                return (
                  <div
                    key={candidate.id}
                    className="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-zinc-50 dark:hover:bg-zinc-800"
                  >
                    <input
                      type="checkbox"
                      checked={enabled}
                      aria-label={`Include silence at ${formatTime(candidate.start)}`}
                      onChange={(e) => {
                        setDisabledIds((prev) => {
                          const next = new Set(prev);
                          if (e.target.checked) next.delete(candidate.id);
                          else next.add(candidate.id);
                          return next;
                        });
                      }}
                      className="h-4 w-4 shrink-0 accent-zinc-900 dark:accent-zinc-100"
                    />
                    <button
                      type="button"
                      onClick={() => seekTo(candidate.quietStart)}
                      className="min-w-0 flex-1 cursor-pointer text-left text-xs tabular-nums text-zinc-700 dark:text-zinc-200"
                    >
                      {formatTime(candidate.start)}–{formatTime(candidate.end)}
                      <span className="text-zinc-400">
                        {" "}
                        · removes {(candidate.end - candidate.start).toFixed(1)} sec
                      </span>
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>

      <div className="flex items-center justify-end gap-2 border-t border-zinc-100 px-4 py-3 dark:border-zinc-800">
        <button
          type="button"
          onClick={() => setOpen(false)}
          className="h-9 cursor-pointer rounded-full px-4 text-[13px] font-medium text-zinc-600 transition hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800"
        >
          Cancel
        </button>
        <button
          type="button"
          disabled={enabledCandidates.length === 0}
          onClick={() => applySilenceCuts(enabledCandidates)}
          className="flex h-9 cursor-pointer items-center gap-1.5 rounded-full bg-zinc-900 px-4 text-[13px] font-medium text-white transition hover:bg-zinc-700 disabled:cursor-not-allowed disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
        >
          <Scissors size={14} />
          Remove silences
        </button>
      </div>
    </aside>
  );
}
