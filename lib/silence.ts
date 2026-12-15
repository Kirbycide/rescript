/**
 * Range-limited silence detection for the unstable MIT fork.
 *
 * Transcript gaps alone are not treated as silence. A candidate must be:
 * 1. inside one of the selected ranges,
 * 2. outside every undeleted word (short kept words are protected anchors),
 * 3. outside existing cuts, and
 * 4. waveform-quiet when extracted audio is available.
 *
 * That combination is what lets a user clean narration pauses without
 * deleting quiet-looking transcript gaps that actually contain game audio,
 * music, stick clicks, or another important sound.
 */

import type { TimeRange, Word } from "./types";

export interface SilenceOptions {
  /** Minimum quiet span, in seconds, before it can become a candidate. */
  minSilence: number;
  /** Total pause to leave behind, split between the two sides when possible. */
  keepPause: number;
  /** Also trim quiet spans touching the selected range/media edges. */
  trimEnds: boolean;
  /**
   * 0..100. Higher is stricter: only quieter waveform spans qualify.
   * Lower trusts transcript gaps more and accepts louder spans.
   */
  strictness: number;
}

export interface SilenceCandidate {
  id: string;
  /** Proposed manual cut. */
  start: number;
  end: number;
  /** Full quiet span before keep-pause padding was left behind. */
  quietStart: number;
  quietEnd: number;
  /** Selected range that produced this candidate. */
  rangeStart: number;
  rangeEnd: number;
}

export const DEFAULT_SILENCE_OPTIONS: SilenceOptions = {
  minSilence: 0.7,
  keepPause: 0.3,
  trimEnds: true,
  strictness: 70,
};

const EPS = 1e-4;
const WORD_PROTECT_PAD = 0.03;
const WINDOW_S = 0.02;
const HOP_S = 0.01;

function clamp(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}

function normalizeRanges(ranges: TimeRange[], duration: number): TimeRange[] {
  const sorted = ranges
    .map((r) => ({
      start: clamp(Math.min(r.start, r.end), 0, duration),
      end: clamp(Math.max(r.start, r.end), 0, duration),
    }))
    .filter((r) => r.end - r.start > EPS)
    .sort((a, b) => a.start - b.start);

  const out: TimeRange[] = [];
  for (const range of sorted) {
    const last = out[out.length - 1];
    if (last && range.start <= last.end + EPS) {
      last.end = Math.max(last.end, range.end);
    } else {
      out.push({ ...range });
    }
  }
  return out;
}

function subtractRanges(base: TimeRange[], blockers: TimeRange[]): TimeRange[] {
  let out = base.map((r) => ({ ...r }));
  for (const blocker of blockers) {
    const next: TimeRange[] = [];
    for (const range of out) {
      if (blocker.end <= range.start + EPS || blocker.start >= range.end - EPS) {
        next.push(range);
        continue;
      }
      if (blocker.start > range.start + EPS) {
        next.push({ start: range.start, end: blocker.start });
      }
      if (blocker.end < range.end - EPS) {
        next.push({ start: blocker.end, end: range.end });
      }
    }
    out = next;
  }
  return out.filter((r) => r.end - r.start > EPS);
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const index = clamp(Math.floor(p * (sorted.length - 1)), 0, sorted.length - 1);
  return sorted[index];
}

interface EnergyTrack {
  rms: Float32Array;
  hopS: number;
  quietEnter: number;
  quietExit: number;
}

function buildEnergyTrack(
  audio: Float32Array,
  sampleRate: number,
  ranges: TimeRange[],
  strictness: number
): EnergyTrack {
  const windowSamples = Math.max(1, Math.round(WINDOW_S * sampleRate));
  const hopSamples = Math.max(1, Math.round(HOP_S * sampleRate));
  const frames = Math.max(0, Math.ceil(audio.length / hopSamples));
  const raw = new Float32Array(frames);

  for (let frame = 0; frame < frames; frame++) {
    const start = frame * hopSamples;
    const end = Math.min(audio.length, start + windowSamples);
    let sum = 0;
    for (let i = start; i < end; i++) sum += audio[i] * audio[i];
    raw[frame] = Math.sqrt(sum / Math.max(1, end - start));
  }

  // Light smoothing so a click or one hot sample does not look like speech,
  // while a real short word still forms a visible burst.
  const rms = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    const a = raw[Math.max(0, i - 1)];
    const b = raw[i];
    const c = raw[Math.min(frames - 1, i + 1)];
    rms[i] = (a + b * 2 + c) / 4;
  }

  const selected: number[] = [];
  for (const range of ranges) {
    const from = Math.max(0, Math.floor(range.start / HOP_S));
    const to = Math.min(frames, Math.ceil(range.end / HOP_S));
    for (let i = from; i < to; i++) selected.push(rms[i]);
  }
  selected.sort((a, b) => a - b);

  const noiseFloor = percentile(selected, 0.1);
  const speechLevel = percentile(selected, 0.9);
  const strict = clamp(strictness, 0, 100) / 100;

  // Strictness moves the quiet ceiling between a loose fraction of speech
  // level and a tighter multiple of the measured noise floor.
  const looseCeiling = Math.max(noiseFloor * 6, speechLevel * 0.18, 0.004);
  const strictCeiling = Math.max(noiseFloor * 2.2, speechLevel * 0.045, 0.0015);
  const quietEnter = looseCeiling + (strictCeiling - looseCeiling) * strict;
  const quietExit = quietEnter * 1.8;

  return { rms, hopS: HOP_S, quietEnter, quietExit };
}

function quietSegmentsInGap(
  gap: TimeRange,
  energy: EnergyTrack | null
): TimeRange[] {
  if (!energy || energy.rms.length === 0) return [{ ...gap }];

  const from = Math.max(0, Math.floor(gap.start / energy.hopS));
  const to = Math.min(energy.rms.length, Math.ceil(gap.end / energy.hopS));
  const segments: TimeRange[] = [];
  let quietStart: number | null = null;

  for (let i = from; i < to; i++) {
    const level = energy.rms[i];
    if (quietStart === null) {
      if (level <= energy.quietEnter) quietStart = i * energy.hopS;
    } else if (level > energy.quietExit) {
      segments.push({
        start: Math.max(gap.start, quietStart),
        end: Math.min(gap.end, i * energy.hopS),
      });
      quietStart = null;
    }
  }
  if (quietStart !== null) {
    segments.push({
      start: Math.max(gap.start, quietStart),
      end: gap.end,
    });
  }

  return segments.filter((s) => s.end - s.start > EPS);
}

function snapToValley(
  desired: number,
  lo: number,
  hi: number,
  energy: EnergyTrack | null
): number {
  if (!energy || energy.rms.length === 0) return clamp(desired, lo, hi);
  const radius = 0.08;
  const from = Math.max(lo, desired - radius);
  const to = Math.min(hi, desired + radius);
  const first = Math.max(0, Math.floor(from / energy.hopS));
  const last = Math.min(energy.rms.length - 1, Math.ceil(to / energy.hopS));
  let best = clamp(desired, lo, hi);
  let bestLevel = Number.POSITIVE_INFINITY;
  for (let i = first; i <= last; i++) {
    const t = i * energy.hopS;
    if (t < lo || t > hi) continue;
    // Prefer quiet borders, with a small penalty for moving far from the
    // requested keep-pause position.
    const score = energy.rms[i] + Math.abs(t - desired) * 0.01;
    if (score < bestLevel) {
      bestLevel = score;
      best = t;
    }
  }
  return best;
}

export function findSilenceCandidates(input: {
  words: Word[];
  duration: number;
  audio: Float32Array | null;
  sampleRate: number;
  existingCuts: TimeRange[];
  ranges: TimeRange[];
  options?: Partial<SilenceOptions>;
}): SilenceCandidate[] {
  const options = { ...DEFAULT_SILENCE_OPTIONS, ...input.options };
  const duration = Math.max(0, input.duration);
  const ranges = normalizeRanges(input.ranges, duration);
  if (duration <= 0 || ranges.length === 0) return [];

  const protectedWords = input.words
    .filter((w) => !w.deleted)
    .map((w) => ({
      start: Math.max(0, w.start - WORD_PROTECT_PAD),
      end: Math.min(duration, w.end + WORD_PROTECT_PAD),
    }));
  const blockers = normalizeRanges(
    [...protectedWords, ...input.existingCuts],
    duration
  );
  const gaps = subtractRanges(ranges, blockers);
  const energy =
    input.audio && input.audio.length > 0 && input.sampleRate > 0
      ? buildEnergyTrack(input.audio, input.sampleRate, ranges, options.strictness)
      : null;

  const candidates: SilenceCandidate[] = [];

  for (const range of ranges) {
    const rangeGaps = gaps.filter(
      (g) => g.end > range.start + EPS && g.start < range.end - EPS
    );
    for (const gap of rangeGaps) {
      const clippedGap = {
        start: Math.max(gap.start, range.start),
        end: Math.min(gap.end, range.end),
      };
      for (const quiet of quietSegmentsInGap(clippedGap, energy)) {
        const quietLength = quiet.end - quiet.start;
        if (quietLength < options.minSilence) continue;

        const touchesRangeStart = quiet.start <= range.start + 0.02;
        const touchesRangeEnd = quiet.end >= range.end - 0.02;
        if ((touchesRangeStart || touchesRangeEnd) && !options.trimEnds) {
          continue;
        }

        const keepTotal = clamp(options.keepPause, 0, Math.max(0, quietLength - 0.05));
        let keepBefore = keepTotal / 2;
        let keepAfter = keepTotal / 2;
        if (touchesRangeStart && !touchesRangeEnd) {
          keepBefore = 0;
          keepAfter = keepTotal / 2;
        } else if (touchesRangeEnd && !touchesRangeStart) {
          keepBefore = keepTotal / 2;
          keepAfter = 0;
        }

        let start = quiet.start + keepBefore;
        let end = quiet.end - keepAfter;
        start = snapToValley(start, quiet.start, Math.max(quiet.start, end - 0.05), energy);
        end = snapToValley(end, Math.min(quiet.end, start + 0.05), quiet.end, energy);

        if (end - start < 0.05) continue;
        candidates.push({
          id: `silence-${start.toFixed(3)}-${end.toFixed(3)}`,
          start,
          end,
          quietStart: quiet.start,
          quietEnd: quiet.end,
          rangeStart: range.start,
          rangeEnd: range.end,
        });
      }
    }
  }

  return candidates.sort((a, b) => a.start - b.start);
}

export function invertRange(range: TimeRange, duration: number): TimeRange[] {
  const normalized = normalizeRanges([range], duration);
  if (normalized.length === 0) return [{ start: 0, end: duration }];
  const r = normalized[0];
  const out: TimeRange[] = [];
  if (r.start > EPS) out.push({ start: 0, end: r.start });
  if (r.end < duration - EPS) out.push({ start: r.end, end: duration });
  return out;
}
