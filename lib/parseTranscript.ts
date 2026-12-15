import type { Word } from "./types";

/**
 * [Muse] Transcript import for the unstable MIT fork.
 *
 * The MIT release already imported SRT, WebVTT, and a simple JSON word list.
 * This version keeps those paths and adds the shapes produced by external
 * transcription tools, especially faster-whisper / OpenAI Whisper JSON:
 *
 * - { segments: [{ start, end, text, words: [{ word, start, end }] }] }
 * - segment-only JSON (word times are estimated inside each segment)
 * - WhisperX { segments, word_segments } with speaker labels
 * - whisper.cpp { transcription: [{ offsets, timestamps, text, tokens }] }
 * - JSON Lines / NDJSON segment or word records
 * - timestamped TXT, Whisper TSV, CSV, Audacity labels, and ASS/SSA
 *
 * Exact word timestamps are preserved when present.  Segment/cue-only files
 * distribute each segment's span across its words by character length.
 */

/** Caption / transcript files we can turn into timed words. */
export const TRANSCRIPT_ACCEPT =
  ".srt,.vtt,.json,.jsonl,.ndjson,.txt,.tsv,.csv,.ass,.ssa,.aud,application/json,text/vtt,text/plain,text/csv,text/tab-separated-values";
export const TRANSCRIPT_FILE_ERROR =
  "Choose an SRT, VTT, Whisper JSON/JSONL, timestamped TXT, TSV/CSV, or ASS file.";
export const TRANSCRIPT_FORMAT_LABEL = "SRT / VTT / Whisper JSON / TXT";

const TRANSCRIPT_EXT =
  /\.(srt|vtt|json|jsonl|ndjson|txt|tsv|csv|ass|ssa|aud)$/i;

export function isTranscriptFile(file: File): boolean {
  return (
    TRANSCRIPT_EXT.test(file.name) ||
    file.type === "application/json" ||
    file.type === "text/vtt" ||
    file.type === "text/csv" ||
    file.type === "text/tab-separated-values"
  );
}

export type TranscriptTiming = "word" | "segment" | "mixed";

export interface ParsedTranscript {
  words: Word[];
  /** Human-readable source format, such as "Whisper JSON". */
  format: string;
  /** Whether word times were exact, estimated from segments, or both. */
  timing: TranscriptTiming;
  /** Short UI summary, such as "Whisper JSON · exact word timings". */
  detail: string;
}

type SpeakerValue = string | number | undefined;

interface RawWord {
  text: string;
  start: number | null;
  end: number | null;
  speaker?: SpeakerValue;
  deleted?: boolean;
}

interface Cue {
  start: number;
  end: number;
  text: string;
  speaker?: SpeakerValue;
  exactWords?: RawWord[];
}

interface CueParseResult {
  cues: Cue[];
  format: string;
}

/**
 * Parse a transcript file into editor words plus format/timing metadata.
 */
export function parseTranscriptDetailed(
  text: string,
  filename = ""
): ParsedTranscript {
  const trimmed = text.replace(/^\uFEFF/, "").trim();
  if (!trimmed) throw new Error("That transcript file is empty.");

  const lower = filename.toLowerCase();
  let parsed: CueParseResult;

  if (lower.endsWith(".jsonl") || lower.endsWith(".ndjson")) {
    parsed = parseJsonLines(trimmed);
  } else if (lower.endsWith(".json") || looksLikeJson(trimmed)) {
    // A .json file can still contain JSON Lines from a streaming tool.
    try {
      parsed = parseJsonTranscript(trimmed);
    } catch (err) {
      if (looksLikeJsonLines(trimmed)) {
        parsed = parseJsonLines(trimmed);
      } else {
        throw err;
      }
    }
  } else if (lower.endsWith(".vtt") || /^WEBVTT/i.test(trimmed)) {
    parsed = { cues: parseVtt(trimmed), format: "WebVTT" };
  } else if (lower.endsWith(".ass") || lower.endsWith(".ssa") || looksLikeAss(trimmed)) {
    parsed = { cues: parseAss(trimmed), format: "ASS subtitles" };
  } else if (lower.endsWith(".srt") || looksLikeSrt(trimmed)) {
    parsed = { cues: parseSrt(trimmed), format: "SRT" };
  } else if (
    lower.endsWith(".tsv") ||
    lower.endsWith(".csv") ||
    lower.endsWith(".aud")
  ) {
    parsed = parseDelimited(trimmed, lower);
  } else if (lower.endsWith(".txt") || looksLikeTimestampedText(trimmed)) {
    // Timestamped TXT is common from Whisper scripts.  Also accept SRT/VTT
    // content saved with a .txt extension.
    if (/^WEBVTT/i.test(trimmed)) {
      parsed = { cues: parseVtt(trimmed), format: "WebVTT" };
    } else if (looksLikeSrt(trimmed)) {
      parsed = { cues: parseSrt(trimmed), format: "SRT" };
    } else if (looksLikeDelimited(trimmed)) {
      parsed = parseDelimited(trimmed, lower);
    } else {
      parsed = {
        cues: parseTimestampedText(trimmed),
        format: "timestamped text",
      };
    }
  } else {
    parsed = parseUnknownTranscript(trimmed);
  }

  const { words, timing } = wordsFromCues(parsed.cues);
  if (words.length === 0) {
    throw new Error("No timed words found in that transcript.");
  }

  const timingLabel =
    timing === "word"
      ? "exact word timings"
      : timing === "mixed"
        ? "mixed exact and estimated word timings"
        : "segment timings spread across words";

  return {
    words,
    format: parsed.format,
    timing,
    detail: `${parsed.format} · ${timingLabel}`,
  };
}

/**
 * Parse an SRT, WebVTT, Whisper JSON, or other supported transcript into
 * editor `Word`s.  Kept as the simple API used by existing callers/tests.
 */
export function parseTranscript(text: string, filename = ""): Word[] {
  return parseTranscriptDetailed(text, filename).words;
}

export async function parseTranscriptFile(file: File): Promise<Word[]> {
  return (await parseTranscriptFileDetailed(file)).words;
}

export async function parseTranscriptFileDetailed(
  file: File
): Promise<ParsedTranscript> {
  const text = await file.text();
  return parseTranscriptDetailed(text, file.name);
}

function parseUnknownTranscript(text: string): CueParseResult {
  const attempts: Array<() => CueParseResult> = [
    () => parseJsonTranscript(text),
    () => parseJsonLines(text),
    () => ({ cues: parseVtt(text), format: "WebVTT" }),
    () => ({ cues: parseSrt(text), format: "SRT" }),
    () => ({ cues: parseAss(text), format: "ASS subtitles" }),
    () => parseDelimited(text, ""),
    () => ({
      cues: parseTimestampedText(text),
      format: "timestamped text",
    }),
  ];

  for (const attempt of attempts) {
    try {
      const result = attempt();
      if (result.cues.length > 0) return result;
    } catch {
      // Try the next shape.
    }
  }
  throw new Error(
    "Could not recognize that transcript. Use SRT, VTT, Whisper JSON/JSONL, timestamped TXT, TSV/CSV, or ASS with timestamps."
  );
}

function looksLikeJson(text: string): boolean {
  if (text[0] === "{") return true;
  if (text[0] !== "[") return false;
  // Avoid treating timestamped text ("[00:00:01 - ...]") or ASS
  // ("[Script Info]") as a JSON array.
  const next = text.slice(1).trimStart()[0];
  return next === "{" || next === '"' || next === "]";
}

function looksLikeJsonLines(text: string): boolean {
  const lines = text.split(/\r?\n/).filter((line) => line.trim().length > 0);
  return lines.length > 1 && lines.slice(0, 3).every((line) => looksLikeJson(line.trim()));
}

function looksLikeSrt(text: string): boolean {
  return /\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}\s*-->\s*\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}/.test(
    text
  );
}

function looksLikeAss(text: string): boolean {
  return /^\[Events\]/im.test(text) && /^Dialogue:/im.test(text);
}

function looksLikeTimestampedText(text: string): boolean {
  return (
    /^\s*\[?\d{1,2}:\d{2}(?::\d{2})?(?:[,.]\d{1,3})?\s*(?:-|-->|–|—)\s*\d{1,2}:\d{2}/m.test(
      text
    ) ||
    /^\s*\[\d{1,2}:\d{2}(?::\d{2})?(?:[,.]\d{1,3})?\]/m.test(text) ||
    /^\s*\d{1,2}:\d{2}:\d{2}(?:[,.]\d{1,3})?\s+\S/m.test(text)
  );
}

function looksLikeDelimited(text: string): boolean {
  const first = text.split(/\r?\n/).find((line) => line.trim().length > 0) ?? "";
  return (
    /^(start|begin|from|word|text|transcript)\b.*[\t,;]/i.test(first) ||
    /^\d+(?:\.\d+)?[\t,;]\d+(?:\.\d+)?[\t,;]\S/.test(first)
  );
}

/* ------------------------------------------------------------------ */
/* JSON shapes                                                         */
/* ------------------------------------------------------------------ */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseJsonTranscript(text: string): CueParseResult {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("Could not parse that JSON transcript.");
  }

  const result = cuesFromJsonValue(data);
  if (!result || result.cues.length === 0) {
    throw new Error(
      'JSON transcript must contain words, segments, word_segments, transcription, or utterances with timestamps.'
    );
  }
  return result;
}

function parseJsonLines(text: string): CueParseResult {
  const cues: Cue[] = [];
  let sawJson = false;

  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let data: unknown;
    try {
      data = JSON.parse(trimmed);
    } catch {
      continue;
    }
    sawJson = true;

    // Sidecar / streaming progress records are not transcript content.
    if (
      isRecord(data) &&
      (data.type === "progress" ||
        data.type === "partial" ||
        data.type === "status")
    ) {
      continue;
    }

    const result = cuesFromJsonValue(data);
    if (result) cues.push(...result.cues);
  }

  if (!sawJson || cues.length === 0) {
    throw new Error("No timed words found in that JSON Lines transcript.");
  }
  return { cues, format: "JSON Lines transcript" };
}

function cuesFromJsonValue(data: unknown, depth = 0): CueParseResult | null {
  if (depth > 4) return null;

  if (Array.isArray(data)) {
    const cues = data.flatMap((row) => {
      const cue = cueFromJsonRow(row);
      return cue ? [cue] : [];
    });
    return cues.length > 0
      ? { cues, format: jsonArrayFormat(data) }
      : null;
  }

  if (!isRecord(data)) return null;

  // Rescript sidecar complete event, or any { words: [...] } object.
  const segments = arrayField(data, ["segments"]);
  const rootWords = arrayField(data, ["words"]);
  const wordSegments = arrayField(data, ["word_segments", "wordSegments"]);

  if (segments) {
    const segmentCues = segments.flatMap((row) => {
      const cue = cueFromJsonRow(row);
      return cue ? [cue] : [];
    });
    const segmentsHaveWords = segments.some(
      (row) => isRecord(row) && Array.isArray(row.words) && row.words.length > 0
    );

    // OpenAI verbose_json can carry exact root words while segments are
    // segment-only.  Prefer exact root words in that case.  WhisperX carries
    // exact words inside segments, so segment cues win there.
    if (!segmentsHaveWords && rootWords && rootWords.length > 0) {
      const cues = rootWords.flatMap((row) => {
        const cue = cueFromJsonRow(row);
        return cue ? [cue] : [];
      });
      if (cues.length > 0) return { cues, format: "Whisper JSON" };
    }
    if (segmentCues.length > 0) {
      return { cues: segmentCues, format: "Whisper JSON" };
    }
  }

  if (wordSegments) {
    const cues = wordSegments.flatMap((row) => {
      const cue = cueFromJsonRow(row);
      return cue ? [cue] : [];
    });
    if (cues.length > 0) return { cues, format: "WhisperX JSON" };
  }

  if (rootWords) {
    const cues = rootWords.flatMap((row) => {
      const cue = cueFromJsonRow(row);
      return cue ? [cue] : [];
    });
    if (cues.length > 0) {
      return {
        cues,
        format: data.type === "complete" ? "sidecar JSON" : "JSON word list",
      };
    }
  }

  const transcription = arrayField(data, ["transcription"]);
  if (transcription) {
    const cues = transcription.flatMap((row) => {
      const cue = cueFromJsonRow(row);
      return cue ? [cue] : [];
    });
    if (cues.length > 0) return { cues, format: "whisper.cpp JSON" };
  }

  const utterances = arrayField(data, ["utterances"]);
  if (utterances) {
    const cues = utterances.flatMap((row) => {
      const cue = cueFromJsonRow(row);
      return cue ? [cue] : [];
    });
    if (cues.length > 0) return { cues, format: "JSON utterances" };
  }

  // Vosk: { result: [{ word, start, end, conf }], text }
  const result = data.result;
  if (Array.isArray(result)) {
    const cues = result.flatMap((row) => {
      const cue = cueFromJsonRow(row);
      return cue ? [cue] : [];
    });
    if (cues.length > 0) return { cues, format: "JSON word list" };
  }

  // Deepgram: results.channels[].alternatives[].words[]
  const deepgramWords = deepgramWordRows(data);
  if (deepgramWords) {
    const cues = deepgramWords.flatMap((row) => {
      const cue = cueFromJsonRow(row);
      return cue ? [cue] : [];
    });
    if (cues.length > 0) return { cues, format: "Deepgram JSON" };
  }

  // Common wrappers: { data: {...} }, { result: {...} }, { transcript: {...} }
  for (const key of ["data", "result", "response", "transcript", "output"]) {
    const nested = data[key];
    if (isRecord(nested) || Array.isArray(nested)) {
      const found = cuesFromJsonValue(nested, depth + 1);
      if (found) return found;
    }
  }

  // A single segment/word object.
  const single = cueFromJsonRow(data);
  return single ? { cues: [single], format: "JSON transcript" } : null;
}

function jsonArrayFormat(rows: unknown[]): string {
  const hasSegments = rows.some(
    (row) =>
      isRecord(row) &&
      (Array.isArray(row.words) ||
        (typeof row.text === "string" && row.word === undefined))
  );
  return hasSegments ? "Whisper JSON" : "JSON word list";
}

function arrayField(
  data: Record<string, unknown>,
  keys: string[]
): unknown[] | null {
  for (const key of keys) {
    if (Array.isArray(data[key])) return data[key] as unknown[];
  }
  return null;
}

function deepgramWordRows(data: Record<string, unknown>): unknown[] | null {
  const results = isRecord(data.results) ? data.results : data;
  const channels = Array.isArray(results.channels) ? results.channels : null;
  if (!channels) return null;
  for (const channel of channels) {
    if (!isRecord(channel) || !Array.isArray(channel.alternatives)) continue;
    for (const alternative of channel.alternatives) {
      if (isRecord(alternative) && Array.isArray(alternative.words)) {
        return alternative.words;
      }
    }
  }
  return null;
}

function cueFromJsonRow(row: unknown): Cue | null {
  if (!isRecord(row)) return null;

  const start = rowStart(row);
  const end = rowEnd(row, start);
  const speaker = rowSpeaker(row);
  const rawWords = Array.isArray(row.words)
    ? row.words
    : Array.isArray(row.word_segments)
      ? row.word_segments
      : null;
  const tokens = Array.isArray(row.tokens) ? row.tokens : null;

  let exactWords: RawWord[] | undefined;
  if (rawWords && rawWords.length > 0) {
    exactWords = rawWords.flatMap((word) => {
      const parsed = rawWordFromJson(word, speaker);
      return parsed ? [parsed] : [];
    });
  } else if (tokens && tokens.length > 0 && tokens.some(isRecord)) {
    exactWords = rawWordsFromTokens(tokens, start, end, speaker);
  }

  const text = cleanText(
    stringField(row, [
      "text",
      "transcript",
      "content",
      "label",
      "speech",
      "word",
      "punctuated_word",
    ]) ??
      exactWords?.map((word) => word.text).join(" ") ??
      ""
  );

  if (!text && (!exactWords || exactWords.length === 0)) return null;

  // A flat word row has word/text plus its own exact span.
  const isWordRow =
    !rawWords &&
    !tokens &&
    (typeof row.word === "string" ||
      typeof row.punctuated_word === "string" ||
      (typeof row.text === "string" && text.split(/\s+/).length === 1));

  if (start === null || end === null) {
    // Exact words can define the cue span even when the segment omits it.
    const timed = exactWords?.filter(
      (word) => word.start !== null && word.end !== null
    );
    if (!timed || timed.length === 0) return null;
    return {
      start: Math.min(...timed.map((word) => word.start as number)),
      end: Math.max(...timed.map((word) => word.end as number)),
      text,
      speaker,
      exactWords,
    };
  }

  const cue: Cue = {
    start,
    end: Math.max(end, start + 0.02),
    text,
    speaker,
  };

  if (exactWords && exactWords.length > 0) {
    // Preserve exact timings unless the word list clearly omits much of the
    // segment text; then segment distribution preserves the missing words.
    if (!text || exactWordsCoverText(exactWords, text)) {
      cue.exactWords = exactWords;
    }
  } else if (isWordRow) {
    cue.exactWords = [
      {
        text,
        start,
        end: cue.end,
        speaker,
        deleted: rowDeleted(row),
      },
    ];
  }

  return cue;
}

function exactWordsCoverText(words: RawWord[], segmentText: string): boolean {
  const exactText = words.map((word) => word.text).join(" ");
  const normalize = (value: string) =>
    value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  const exact = normalize(exactText);
  const segment = normalize(segmentText);
  if (!segment) return true;
  return exact.length >= segment.length * 0.7;
}

function rawWordFromJson(
  row: unknown,
  inheritedSpeaker?: SpeakerValue
): RawWord | null {
  if (!isRecord(row)) return null;
  const text = cleanText(
    stringField(row, ["word", "text", "punctuated_word", "content", "label"]) ??
      ""
  );
  if (!text) return null;
  return {
    text,
    start: rowStart(row),
    end: rowEnd(row, rowStart(row)),
    speaker: rowSpeaker(row) ?? inheritedSpeaker,
    deleted: rowDeleted(row),
  };
}

/**
 * whisper.cpp full JSON tokens are subword pieces.  Group pieces into words:
 * a piece beginning with whitespace starts a new word; punctuation and
 * continuation pieces stay with the current word.
 */
function rawWordsFromTokens(
  tokens: unknown[],
  segmentStart: number | null,
  segmentEnd: number | null,
  speaker?: SpeakerValue
): RawWord[] {
  const pieces = tokens.flatMap((token) => {
    if (!isRecord(token)) return [];
    const text = typeof token.text === "string" ? token.text : "";
    if (!text || /^\[.*\]$/.test(text.trim())) return [];
    let start = rowStart(token);
    const end = rowEnd(token, start);
    if (start === null && typeof token.t_dtw === "number" && token.t_dtw >= 0) {
      // whisper.cpp DTW timestamps are in centiseconds.
      start = token.t_dtw / 100;
    }
    return [{ text, start, end }];
  });

  const words: RawWord[] = [];
  for (const piece of pieces) {
    const startsWord = /^\s/.test(piece.text) || words.length === 0;
    const clean = piece.text.trim();
    if (!clean) continue;
    if (startsWord || /^[\p{P}\p{S}]+$/u.test(clean)) {
      if (!startsWord && words.length > 0) {
        const last = words[words.length - 1];
        last.text += clean;
        last.end = piece.end ?? last.end;
      } else {
        words.push({
          text: clean,
          start: piece.start,
          end: piece.end,
          speaker,
        });
      }
    } else {
      const last = words[words.length - 1];
      last.text += clean;
      last.end = piece.end ?? last.end;
    }
  }

  // Fill ends from the next word / segment end when only starts are known.
  for (let i = 0; i < words.length; i++) {
    if (words[i].end === null) {
      words[i].end =
        words[i + 1]?.start ?? segmentEnd ?? (words[i].start ?? segmentStart ?? 0) + 0.2;
    }
    if (words[i].start === null) {
      words[i].start = i === 0 ? segmentStart : words[i - 1].end;
    }
  }
  return words;
}

function stringField(
  row: Record<string, unknown>,
  keys: string[]
): string | undefined {
  for (const key of keys) {
    if (typeof row[key] === "string" && row[key].trim()) return row[key];
  }
  return undefined;
}

function rowSpeaker(row: Record<string, unknown>): SpeakerValue {
  for (const key of [
    "speaker",
    "speaker_id",
    "speakerId",
    "speaker_label",
    "speakerLabel",
    "channel",
    "channel_id",
  ]) {
    const value = row[key];
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

function rowDeleted(row: Record<string, unknown>): boolean {
  return row.deleted === true || row.is_deleted === true;
}

function rowStart(row: Record<string, unknown>): number | null {
  for (const key of ["start_ms", "startMs", "start_millis", "startMilliseconds"]) {
    const value = parseTimeValue(row[key]);
    if (value !== null) return value / 1000;
  }
  for (const key of ["start", "start_time", "startTime", "begin", "from"]) {
    const value = parseTimeValue(row[key]);
    if (value !== null) return value;
  }
  if (isRecord(row.offsets)) {
    const value = parseTimeValue(row.offsets.from);
    if (value !== null) return value / 1000;
  }
  if (isRecord(row.timestamps)) {
    const value = parseTimeValue(row.timestamps.from);
    if (value !== null) return value;
  }
  return null;
}

function rowEnd(
  row: Record<string, unknown>,
  start: number | null
): number | null {
  for (const key of ["end_ms", "endMs", "end_millis", "endMilliseconds"]) {
    const value = parseTimeValue(row[key]);
    if (value !== null) return value / 1000;
  }
  for (const key of ["end", "end_time", "endTime", "to"]) {
    const value = parseTimeValue(row[key]);
    if (value !== null) return value;
  }
  if (isRecord(row.offsets)) {
    const value = parseTimeValue(row.offsets.to);
    if (value !== null) return value / 1000;
  }
  if (isRecord(row.timestamps)) {
    const value = parseTimeValue(row.timestamps.to);
    if (value !== null) return value;
  }
  const duration = parseTimeValue(row.duration);
  if (start !== null && duration !== null) return start + duration;
  return null;
}

function parseTimeValue(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value !== "string") return null;
  const raw = value.trim();
  if (!raw) return null;
  if (/^-?\d+(?:\.\d+)?(?:s|sec|secs|seconds)?$/i.test(raw)) {
    const number = Number(raw.replace(/[a-z]+$/i, ""));
    return Number.isFinite(number) ? number : null;
  }
  return parseTimestamp(raw);
}

/* ------------------------------------------------------------------ */
/* SRT / WebVTT                                                        */
/* ------------------------------------------------------------------ */

function parseSrt(text: string): Cue[] {
  const blocks = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split(/\n\n+/);
  const cues: Cue[] = [];
  for (const block of blocks) {
    const lines = block
      .split("\n")
      .map((line) => line.trimEnd())
      .filter((line) => line.length > 0);
    if (lines.length < 2) continue;
    let idx = 0;
    if (/^\d+$/.test(lines[0].trim())) idx = 1;
    if (idx >= lines.length) continue;
    const times = parseTimeRange(lines[idx]);
    if (!times) continue;
    const body = lines.slice(idx + 1).join("\n");
    const { text: cueText, speaker } = stripCueMeta(body);
    if (!cueText) continue;
    cues.push({ ...times, text: cueText, speaker });
  }
  return cues;
}

function parseVtt(text: string): Cue[] {
  let body = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  body = body.replace(/^WEBVTT[^\n]*\n(?:.*\n)*?(?=\n)/i, "");
  const blocks = body.split(/\n\n+/);
  const cues: Cue[] = [];

  for (const block of blocks) {
    const lines = block
      .split("\n")
      .map((line) => line.trimEnd())
      .filter(
        (line) =>
          line.length > 0 &&
          !line.startsWith("NOTE") &&
          !line.startsWith("STYLE") &&
          !line.startsWith("REGION")
      );
    if (lines.length === 0) continue;

    let idx = 0;
    if (!parseTimeRange(lines[0])) {
      if (lines.length < 2 || !parseTimeRange(lines[1])) continue;
      idx = 1;
    }
    const times = parseTimeRange(lines[idx]);
    if (!times) continue;

    const raw = lines.slice(idx + 1).join("\n");
    const exact = parseVttInlineWords(raw, times.start, times.end);
    const { text: cueText, speaker } = stripCueMeta(raw);
    if (!cueText && (!exact || exact.length === 0)) continue;

    cues.push({
      ...times,
      text: cueText || exact?.map((word) => word.text).join(" ") || "",
      speaker,
      exactWords: exact?.map((word) => ({ ...word, speaker })),
    });
  }
  return cues;
}

/** WebVTT karaoke / YouTube inline word timestamps: <00:00:01.000>word */
function parseVttInlineWords(
  raw: string,
  cueStart: number,
  cueEnd: number
): RawWord[] | undefined {
  const timestampPattern =
    /<(\d{1,2}:\d{2}(?::\d{2})?[,.]\d{1,3})>/g;
  if (!timestampPattern.test(raw)) return undefined;
  timestampPattern.lastIndex = 0;

  const withoutVoice = raw
    .replace(/<v(?:\.[^\s>]*)?\s+[^>]+>/gi, "")
    .replace(/<\/v>/gi, "");
  const parts = withoutVoice.split(
    /<(\d{1,2}:\d{2}(?::\d{2})?[,.]\d{1,3})>/
  );
  // split with capture: [before, ts1, text1, ts2, text2, ...]
  const chunks: Array<{ start: number; text: string }> = [];
  const before = cleanCueText(parts[0] ?? "");
  if (before) chunks.push({ start: cueStart, text: before });
  for (let i = 1; i < parts.length; i += 2) {
    const start = parseTimestamp(parts[i]);
    const chunkText = cleanCueText(parts[i + 1] ?? "");
    if (start !== null && chunkText) chunks.push({ start, text: chunkText });
  }
  if (chunks.length === 0) return undefined;

  return chunks.map((chunk, index) => ({
    text: chunk.text,
    start: chunk.start,
    end: chunks[index + 1]?.start ?? cueEnd,
  }));
}

function parseTimeRange(line: string): { start: number; end: number } | null {
  const match = line.match(
    /(\d{1,2}:)?\d{1,2}:\d{2}[,.]\d{1,3}\s*-->\s*(\d{1,2}:)?\d{1,2}:\d{2}[,.]\d{1,3}/
  );
  if (!match) return null;
  const parts = line.split(/\s*-->\s*/);
  if (parts.length < 2) return null;
  const start = parseTimestamp(parts[0].trim().split(/\s+/).at(-1) ?? "");
  const endToken = parts[1].trim().split(/\s+/)[0];
  const end = parseTimestamp(endToken);
  if (start === null || end === null) return null;
  return { start, end: Math.max(end, start + 0.02) };
}

function parseTimestamp(raw: string): number | null {
  const text = raw.trim().replace(",", ".");
  const parts = text.split(":");
  if (parts.length < 1 || parts.length > 3) return null;
  const numbers = parts.map(Number);
  if (!numbers.every(Number.isFinite)) return null;
  if (parts.length === 1) return numbers[0];
  if (parts.length === 2) return numbers[0] * 60 + numbers[1];
  return numbers[0] * 3600 + numbers[1] * 60 + numbers[2];
}

function stripCueMeta(raw: string): { text: string; speaker?: string } {
  let text = raw
    .replace(/<\d{1,2}:\d{2}(?::\d{2})?[,.]\d{1,3}>/g, " ")
    .replace(/<\/?c[^>]*>/gi, "")
    .replace(/<\/?b>/gi, "")
    .replace(/<\/?i>/gi, "")
    .replace(/<\/?u>/gi, "");

  let speaker: string | undefined;
  const voiceOpen = text.match(/^<v(?:\.[^\s>]*)?\s+([^>]+)>([\s\S]*)$/i);
  if (voiceOpen) {
    speaker = voiceOpen[1].trim();
    text = voiceOpen[2].replace(/<\/v>\s*$/i, "");
  } else {
    text = text.replace(/<[^>]+>/g, "");
    const labeled = text.match(/^([A-Za-z][\w\s'-]{0,40}):\s+([\s\S]+)$/);
    if (labeled) {
      speaker = labeled[1].trim();
      text = labeled[2];
    }
  }

  return { text: cleanCueText(text), speaker };
}

function cleanCueText(raw: string): string {
  return raw
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/\s+/g, " ")
    .trim();
}

function cleanText(raw: string): string {
  return raw.replace(/\s+/g, " ").trim();
}

/* ------------------------------------------------------------------ */
/* Timestamped text, delimited files, ASS                              */
/* ------------------------------------------------------------------ */

function parseTimestampedText(text: string): Cue[] {
  const lines = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  const cues: Cue[] = [];
  let pending: Cue | null = null;

  const rangePattern =
    /^\s*\[?\s*(\d{1,2}:\d{2}(?::\d{2})?(?:[,.]\d{1,3})?)\s*(?:-|-->|–|—)\s*(\d{1,2}:\d{2}(?::\d{2})?(?:[,.]\d{1,3})?)\s*\]?\s*(.*)$/;
  const startPattern =
    /^\s*(?:\[\s*(\d{1,2}:\d{2}(?::\d{2})?(?:[,.]\d{1,3})?)\s*\]|(\d{1,2}:\d{2}:\d{2}(?:[,.]\d{1,3})?))\s+(.*)$/;

  for (const line of lines) {
    const range = line.match(rangePattern);
    const startOnly = range ? null : line.match(startPattern);

    if (range) {
      if (pending) cues.push(pending);
      const start = parseTimestamp(range[1]);
      const end = parseTimestamp(range[2]);
      if (start === null || end === null) {
        pending = null;
        continue;
      }
      const { text: cueText, speaker } = stripCueMeta(range[3]);
      pending = {
        start,
        end: Math.max(end, start + 0.02),
        text: cueText,
        speaker,
      };
    } else if (startOnly) {
      if (pending) cues.push(pending);
      const start = parseTimestamp(startOnly[1] ?? startOnly[2]);
      if (start === null) {
        pending = null;
        continue;
      }
      const { text: cueText, speaker } = stripCueMeta(startOnly[3]);
      pending = {
        start,
        // Filled from the next cue below; provisional estimate for the last.
        end: start + estimatedSpeechSeconds(cueText),
        text: cueText,
        speaker,
      };
    } else if (pending && line.trim()) {
      pending.text = cleanText(`${pending.text} ${line.trim()}`);
      if (pending.end - pending.start < estimatedSpeechSeconds(pending.text)) {
        pending.end = pending.start + estimatedSpeechSeconds(pending.text);
      }
    }
  }
  if (pending) cues.push(pending);

  const usable = cues.filter((cue) => cue.text.length > 0);
  // For start-only transcripts, cap each cue at the next start without
  // stretching short speech across a long silence.
  for (let i = 0; i < usable.length - 1; i++) {
    const nextStart = usable[i + 1].start;
    if (usable[i].end > nextStart) usable[i].end = Math.max(usable[i].start + 0.02, nextStart);
  }

  if (usable.length === 0) {
    throw new Error(
      "That text transcript has no timestamps. Export SRT, VTT, Whisper JSON, or timestamped TXT so words can be placed on the timeline."
    );
  }
  return usable;
}

function estimatedSpeechSeconds(text: string): number {
  return Math.min(30, Math.max(0.5, text.length / 14));
}

function parseDelimited(text: string, filename: string): CueParseResult {
  const lines = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  const first = lines.find((line) => line.trim().length > 0) ?? "";
  const delimiter = first.includes("\t") ? "\t" : first.includes(";") ? ";" : ",";
  const rows = lines
    .filter((line) => line.trim().length > 0)
    .map((line) => splitDelimitedLine(line, delimiter));
  if (rows.length === 0) throw new Error("That delimited transcript is empty.");

  const header = rows[0].map(normalizeHeader);
  const hasHeader = header.some((name) =>
    ["start", "begin", "from", "end", "to", "text", "word", "transcript"].includes(
      name
    )
  );

  let startIdx = 0;
  let endIdx = 1;
  let textIdx = 2;
  let speakerIdx = -1;
  let textIsWord = false;
  let timesInMilliseconds = filename.endsWith(".tsv");

  if (hasHeader) {
    startIdx = findHeader(header, [
      "start",
      "begin",
      "from",
      "starttime",
      "startms",
      "startseconds",
      "startsecond",
      "startsec",
    ]);
    endIdx = findHeader(header, [
      "end",
      "to",
      "endtime",
      "endms",
      "endseconds",
      "endsecond",
      "endsec",
    ]);
    textIdx = findHeader(header, ["text", "transcript", "content", "label", "speech", "word"]);
    speakerIdx = findHeader(header, ["speaker", "speakerid", "speakerlabel", "channel"]);
    textIsWord = header[textIdx] === "word";
    timesInMilliseconds =
      header[startIdx]?.includes("ms") ||
      header[endIdx]?.includes("ms") ||
      (filename.endsWith(".tsv") &&
        !header[startIdx]?.includes("sec") &&
        !header[endIdx]?.includes("sec"));
    if (startIdx < 0 || endIdx < 0 || textIdx < 0) {
      throw new Error("Delimited transcript needs start, end, and text/word columns.");
    }
  }

  const cues: Cue[] = [];
  for (const row of rows.slice(hasHeader ? 1 : 0)) {
    if (row.length <= Math.max(startIdx, endIdx, textIdx)) continue;
    let start = parseTimeValue(row[startIdx]);
    let end = parseTimeValue(row[endIdx]);
    if (start === null || end === null) continue;
    if (timesInMilliseconds) {
      start /= 1000;
      end /= 1000;
    }
    const rawText = row.slice(textIdx).join(delimiter === "," ? "," : " ").trim();
    const { text: cueText, speaker: labelSpeaker } = stripCueMeta(rawText);
    if (!cueText) continue;
    const speaker =
      speakerIdx >= 0 && row[speakerIdx]?.trim()
        ? row[speakerIdx].trim()
        : labelSpeaker;
    const cue: Cue = {
      start,
      end: Math.max(end, start + 0.02),
      text: cueText,
      speaker,
    };
    if (textIsWord) {
      cue.exactWords = [{ text: cueText, start, end: cue.end, speaker }];
    }
    cues.push(cue);
  }

  if (cues.length === 0) {
    throw new Error("No timed rows found in that delimited transcript.");
  }
  return {
    cues,
    format: filename.endsWith(".aud")
      ? "Audacity labels"
      : filename.endsWith(".csv")
        ? "CSV transcript"
        : "TSV transcript",
  };
}

function normalizeHeader(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9]/g, "");
}

function findHeader(header: string[], names: string[]): number {
  return header.findIndex((name) => names.includes(name));
}

function splitDelimitedLine(line: string, delimiter: string): string[] {
  if (delimiter !== ",") return line.split(delimiter).map((part) => part.trim());

  const fields: string[] = [];
  let current = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === '"') {
      if (quoted && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        quoted = !quoted;
      }
    } else if (char === delimiter && !quoted) {
      fields.push(current.trim());
      current = "";
    } else {
      current += char;
    }
  }
  fields.push(current.trim());
  return fields;
}

function parseAss(text: string): Cue[] {
  const lines = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  let fields = [
    "layer",
    "start",
    "end",
    "style",
    "name",
    "marginl",
    "marginr",
    "marginoverride",
    "effect",
    "text",
  ];
  const cues: Cue[] = [];

  for (const line of lines) {
    if (/^Format:/i.test(line)) {
      fields = line
        .slice(line.indexOf(":") + 1)
        .split(",")
        .map(normalizeHeader);
      continue;
    }
    if (!/^Dialogue:/i.test(line)) continue;

    const payload = line.slice(line.indexOf(":") + 1).trimStart();
    const parts = splitAssDialogue(payload, fields.length);
    const get = (name: string) => {
      const index = fields.indexOf(name);
      return index >= 0 ? parts[index] ?? "" : "";
    };
    const start = parseTimestamp(get("start"));
    const end = parseTimestamp(get("end"));
    if (start === null || end === null) continue;

    const rawText = get("text")
      .replace(/\{[^}]*\}/g, "")
      .replace(/\\N/g, " ")
      .replace(/\\h/g, " ");
    const { text: cueText, speaker: labelSpeaker } = stripCueMeta(rawText);
    if (!cueText) continue;
    cues.push({
      start,
      end: Math.max(end, start + 0.02),
      text: cueText,
      speaker: get("name").trim() || labelSpeaker,
    });
  }
  return cues;
}

function splitAssDialogue(payload: string, fieldCount: number): string[] {
  const parts: string[] = [];
  let rest = payload;
  for (let i = 0; i < fieldCount - 1; i++) {
    const comma = rest.indexOf(",");
    if (comma < 0) break;
    parts.push(rest.slice(0, comma).trim());
    rest = rest.slice(comma + 1);
  }
  parts.push(rest.trim());
  return parts;
}

/* ------------------------------------------------------------------ */
/* Cue -> words                                                        */
/* ------------------------------------------------------------------ */

function wordsFromCues(cues: Cue[]): {
  words: Word[];
  timing: TranscriptTiming;
} {
  const speakerIds = new Map<string, number>();
  const usedSpeakers = new Set<number>();
  let nextSpeaker = 0;

  const speakerIndex = (value: SpeakerValue): number => {
    if (value === undefined || value === "") return 0;
    if (typeof value === "number" && Number.isFinite(value)) {
      const index = Math.max(0, Math.floor(value));
      usedSpeakers.add(index);
      return index;
    }

    const name = String(value).trim();
    const speakerNumber = name.match(/^SPEAKER[_ -]?(\d+)$/i);
    if (speakerNumber) {
      const index = Number(speakerNumber[1]);
      usedSpeakers.add(index);
      return index;
    }
    if (/^\d+$/.test(name)) {
      const index = Number(name);
      usedSpeakers.add(index);
      return index;
    }
    if (!speakerIds.has(name)) {
      while (usedSpeakers.has(nextSpeaker)) nextSpeaker++;
      speakerIds.set(name, nextSpeaker);
      usedSpeakers.add(nextSpeaker);
      nextSpeaker++;
    }
    return speakerIds.get(name) as number;
  };

  const sortedCues = [...cues].sort(
    (a, b) => a.start - b.start || a.end - b.end
  );
  const words: Word[] = [];
  let exactCues = 0;
  let segmentCues = 0;

  for (const cue of sortedCues) {
    if (cue.exactWords && cue.exactWords.length > 0) {
      exactCues++;
      words.push(...wordsFromExact(cue, speakerIndex));
    } else {
      segmentCues++;
      words.push(...wordsFromSegmentText(cue, speakerIndex));
    }
  }

  words.sort((a, b) => a.start - b.start || a.end - b.end || a.id - b.id);
  words.forEach((word, index) => {
    word.id = index;
  });

  return {
    words,
    timing:
      exactCues > 0 && segmentCues > 0
        ? "mixed"
        : exactCues > 0
          ? "word"
          : "segment",
  };
}

function wordsFromSegmentText(
  cue: Cue,
  speakerIndex: (value: SpeakerValue) => number
): Word[] {
  const tokens = cue.text.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return [];

  const start = Math.max(0, cue.start);
  const end = Math.max(start + 0.02, cue.end);
  const span = end - start;
  const totalChars = tokens.reduce((sum, token) => sum + token.length, 0) || tokens.length;
  const speaker = speakerIndex(cue.speaker);
  let cursor = start;

  return tokens.map((token, index) => {
    const wordEnd =
      index === tokens.length - 1
        ? end
        : Math.min(end, cursor + (span * token.length) / totalChars);
    const word: Word = {
      id: 0,
      text: token,
      start: cursor,
      end: Math.max(cursor + 0.02, wordEnd),
      speaker,
      deleted: false,
    };
    cursor = wordEnd;
    return word;
  });
}

function wordsFromExact(
  cue: Cue,
  speakerIndex: (value: SpeakerValue) => number
): Word[] {
  const entries = fillMissingWordTimes(cue.exactWords ?? [], cue);
  const words: Word[] = [];

  for (const entry of entries) {
    const tokens = entry.text.split(/\s+/).filter(Boolean);
    if (tokens.length === 0) continue;

    // Merge punctuation-only exact tokens into the previous word.
    if (
      tokens.length === 1 &&
      /^[\p{P}\p{S}]+$/u.test(tokens[0]) &&
      words.length > 0
    ) {
      const last = words[words.length - 1];
      last.text += tokens[0];
      last.end = Math.max(last.end, entry.end);
      continue;
    }

    const span = Math.max(0.02, entry.end - entry.start);
    const totalChars =
      tokens.reduce((sum, token) => sum + token.length, 0) || tokens.length;
    let cursor = entry.start;

    tokens.forEach((token, index) => {
      const wordEnd =
        index === tokens.length - 1
          ? entry.end
          : Math.min(entry.end, cursor + (span * token.length) / totalChars);
      words.push({
        id: 0,
        text: token,
        start: Math.max(0, cursor),
        end: Math.max(cursor + 0.02, wordEnd),
        speaker: speakerIndex(entry.speaker ?? cue.speaker),
        deleted: Boolean(entry.deleted),
      });
      cursor = wordEnd;
    });
  }

  return words;
}

function fillMissingWordTimes(
  rawWords: RawWord[],
  cue: Cue
): Array<RawWord & { start: number; end: number }> {
  const entries = rawWords.map((word) => ({ ...word }));

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (entry.start !== null && entry.end !== null) continue;

    const previous = [...entries.slice(0, i)]
      .reverse()
      .find((word) => word.end !== null || word.start !== null);
    const next = entries
      .slice(i + 1)
      .find((word) => word.start !== null || word.end !== null);

    const lower = previous?.end ?? previous?.start ?? cue.start;
    const upper = next?.start ?? next?.end ?? cue.end;
    const spanStart = Math.min(lower, upper);
    const spanEnd = Math.max(lower, upper, spanStart + 0.02);

    // Split a run of untimed entries by character length.
    let runEnd = i;
    while (
      runEnd < entries.length &&
      (entries[runEnd].start === null || entries[runEnd].end === null)
    ) {
      runEnd++;
    }
    const run = entries.slice(i, runEnd);
    const totalChars =
      run.reduce((sum, word) => sum + Math.max(1, word.text.length), 0) ||
      run.length;
    let cursor = spanStart;
    for (const word of run) {
      const duration =
        ((spanEnd - spanStart) * Math.max(1, word.text.length)) / totalChars;
      if (word.start === null) word.start = cursor;
      if (word.end === null) word.end = Math.min(spanEnd, cursor + duration);
      if (word.end <= word.start) word.end = word.start + 0.02;
      cursor = word.end;
    }
    i = runEnd - 1;
  }

  return entries.map((word) => ({
    ...word,
    start: Math.max(0, word.start ?? cue.start),
    end: Math.max((word.start ?? cue.start) + 0.02, word.end ?? cue.end),
  }));
}
