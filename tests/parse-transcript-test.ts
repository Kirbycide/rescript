/**
 * [Muse] Unit tests for transcript import.
 * Run: npx tsx tests/parse-transcript-test.ts
 */
import {
  isTranscriptFile,
  parseTranscript,
  parseTranscriptDetailed,
} from "../lib/parseTranscript";

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(msg);
}

function close(actual: number, expected: number, msg: string) {
  assert(Math.abs(actual - expected) < 1e-6, `${msg}: ${actual} !== ${expected}`);
}

{
  const words = parseTranscript(
    `1
00:00:01,000 --> 00:00:03,000
Hello world

2
00:00:04,500 --> 00:00:06,000
Alice: How are you?
`,
    "sample.srt"
  );
  assert(words.length === 5, `srt expected 5 words, got ${words.length}`);
  assert(words[0].text === "Hello", "srt first word");
  assert(words[0].start === 1, `srt start ${words[0].start}`);
  assert(words[1].text === "world", "srt second word");
  assert(Math.abs(words[1].end - 3) < 1e-6, "srt cue end on last token");
  assert(words[2].text === "How", "srt speaker label stripped");
  assert(words[2].speaker === 0, "srt Name: maps to speaker 0");
  console.log("srt: ok");
}

{
  const words = parseTranscript(
    `WEBVTT

00:00:00.000 --> 00:00:02.000
<v Ned>Winter is coming

00:00:02.500 --> 00:00:04.000
<v Catelyn>You know nothing
`,
    "sample.vtt"
  );
  assert(words.length === 6, `vtt expected 6 words, got ${words.length}`);
  assert(words[0].speaker === 0 && words[0].text === "Winter", "vtt voice 0");
  assert(words[3].speaker === 1 && words[3].text === "You", "vtt voice 1");
  console.log("vtt: ok");
}

{
  const parsed = parseTranscriptDetailed(
    `WEBVTT

00:00:00.000 --> 00:00:02.000
<v Alice><00:00:00.000>Hello <00:00:00.750>there</v>
`,
    "karaoke.vtt"
  );
  assert(parsed.timing === "word", "vtt inline timing should be exact");
  assert(parsed.words.length === 2, "vtt inline word count");
  close(parsed.words[1].start, 0.75, "vtt inline second word start");
  close(parsed.words[1].end, 2, "vtt inline second word end");
  console.log("vtt inline word timestamps: ok");
}

{
  const words = parseTranscript(
    JSON.stringify({
      words: [
        { text: "One", start: 0, end: 0.4, speaker: "A" },
        { text: "Two", start: 0.4, end: 0.8, speaker: "B" },
      ],
    }),
    "sample.json"
  );
  assert(words.length === 2, "json length");
  assert(words[0].speaker === 0 && words[1].speaker === 1, "json speakers");
  console.log("json word list: ok");
}

{
  const parsed = parseTranscriptDetailed(
    JSON.stringify({
      language: "en",
      duration: 4.2,
      segments: [
        {
          start: 0.12,
          end: 2.4,
          text: " Hello from faster-whisper.",
          speaker: "SPEAKER_01",
          words: [
            { word: " Hello", start: 0.12, end: 0.55, probability: 0.98 },
            { word: " from", start: 0.56, end: 0.82, probability: 0.97 },
            {
              word: " faster-whisper.",
              start: 0.83,
              end: 2.4,
              probability: 0.95,
            },
          ],
        },
      ],
    }),
    "recording.transcript.json"
  );
  assert(parsed.format === "Whisper JSON", "faster-whisper format label");
  assert(parsed.timing === "word", "faster-whisper exact timing");
  assert(parsed.words.length === 3, "faster-whisper word count");
  assert(parsed.words[0].speaker === 1, "SPEAKER_01 maps to speaker 1");
  close(parsed.words[2].start, 0.83, "faster-whisper exact start preserved");
  close(parsed.words[2].end, 2.4, "faster-whisper exact end preserved");
  console.log("faster-whisper segments[].words[]: ok");
}

{
  const parsed = parseTranscriptDetailed(
    JSON.stringify({
      segments: [
        { start: 1, end: 3, text: "Segment only words", speaker: "Alice" },
        { start: 4, end: 5, text: "Reply here", speaker: "Bob" },
      ],
    }),
    "segment-only.json"
  );
  assert(parsed.timing === "segment", "segment-only timing label");
  assert(parsed.words.length === 5, "segment-only word count");
  close(parsed.words[0].start, 1, "segment-only first start");
  close(parsed.words[2].end, 3, "segment-only last word reaches segment end");
  assert(parsed.words[0].speaker === 0, "segment speaker Alice");
  assert(parsed.words[3].speaker === 1, "segment speaker Bob");
  console.log("segment-only Whisper JSON: ok");
}

{
  const parsed = parseTranscriptDetailed(
    JSON.stringify({
      text: "Root words win",
      words: [
        { word: "Root", start: 0.1, end: 0.4 },
        { word: "words", start: 0.5, end: 0.9 },
        { word: "win", start: 1, end: 1.3 },
      ],
      segments: [{ start: 0, end: 2, text: "Root words win" }],
    }),
    "verbose.json"
  );
  assert(parsed.timing === "word", "root words should beat segment-only");
  close(parsed.words[1].start, 0.5, "root exact word start");
  console.log("OpenAI verbose_json root words: ok");
}

{
  const parsed = parseTranscriptDetailed(
    JSON.stringify({
      segments: [
        {
          start: 0,
          end: 2,
          text: "Room 101.",
          speaker: "SPEAKER_00",
          words: [
            { word: "Room", start: 0, end: 0.5, score: 0.9 },
            // WhisperX may omit times for numbers/symbols.
            { word: "101", score: 0.8 },
            { word: ".", start: 1.8, end: 2, score: 0.9 },
          ],
        },
      ],
      word_segments: [
        { word: "Room", start: 0, end: 0.5, speaker: "SPEAKER_00" },
      ],
    }),
    "whisperx.json"
  );
  assert(parsed.words.length === 2, "punctuation token merged");
  assert(parsed.words[1].text === "101.", "missing-time word kept with punctuation");
  assert(parsed.words[1].start >= 0.5, "missing word time filled after previous");
  close(parsed.words[1].end, 2, "punctuation extends word end");
  console.log("WhisperX missing word time: ok");
}

{
  const parsed = parseTranscriptDetailed(
    JSON.stringify({
      transcription: [
        {
          timestamps: { from: "00:00:01,000", to: "00:00:03,000" },
          offsets: { from: 1000, to: 3000 },
          text: " Hello whisper.cpp",
          tokens: [
            { text: " Hel", offsets: { from: 1000, to: 1400 } },
            { text: "lo", offsets: { from: 1400, to: 1800 } },
            { text: " whisper", offsets: { from: 1900, to: 2500 } },
            { text: ".cpp", offsets: { from: 2500, to: 3000 } },
          ],
        },
      ],
    }),
    "whisper-cpp.json"
  );
  assert(parsed.format === "whisper.cpp JSON", "whisper.cpp format label");
  assert(parsed.words.map((word) => word.text).join(" ") === "Hello whisper.cpp", "tokens grouped into words");
  close(parsed.words[0].start, 1, "whisper.cpp token start");
  close(parsed.words[1].end, 3, "whisper.cpp token end");
  console.log("whisper.cpp JSON: ok");
}

{
  const parsed = parseTranscriptDetailed(
    [
      JSON.stringify({ type: "progress", value: 0.5 }),
      JSON.stringify({
        start: 0,
        end: 1,
        text: "First segment",
        words: [
          { word: "First", start: 0, end: 0.4 },
          { word: "segment", start: 0.5, end: 1 },
        ],
      }),
      JSON.stringify({ start: 2, end: 3, text: "Second segment" }),
    ].join("\n"),
    "stream.ndjson"
  );
  assert(parsed.format === "JSON Lines transcript", "jsonl format label");
  assert(parsed.timing === "mixed", "jsonl mixed timing");
  assert(parsed.words.length === 4, "jsonl word count");
  console.log("JSON Lines: ok");
}

{
  const parsed = parseTranscriptDetailed(
    `[00:00:01 - 00:00:04] Alice: Hello there.
[00:00:05] Bob: Start only line
00:00:09 Alice: Another form here.`,
    "appointment.transcript.txt"
  );
  assert(parsed.format === "timestamped text", "timestamped txt format");
  assert(parsed.words.length === 8, `timestamped txt words ${parsed.words.length}`);
  assert(parsed.words[0].speaker === 0, "timestamped txt Alice");
  assert(parsed.words[2].speaker === 1, "timestamped txt Bob");
  assert(parsed.words[2].start === 5, "timestamped txt start-only start");
  assert(parsed.words[4].end <= 9, "start-only cue capped by next cue");
  console.log("timestamped TXT: ok");
}

{
  const parsed = parseTranscriptDetailed(
    "start\tend\ttext\n120\t2400\tHello from TSV.\n",
    "whisper.tsv"
  );
  assert(parsed.timing === "segment", "tsv segment timing");
  close(parsed.words[0].start, 0.12, "Whisper TSV milliseconds converted");
  close(parsed.words.at(-1)?.end ?? 0, 2.4, "Whisper TSV end converted");
  console.log("Whisper TSV: ok");
}

{
  const parsed = parseTranscriptDetailed(
    'start,end,speaker,word\n0.12,0.55,Alice,Hello\n0.56,0.82,Alice,"from, CSV"\n',
    "words.csv"
  );
  assert(parsed.timing === "word", "csv word timing");
  assert(parsed.words.length === 3, "csv quoted phrase split into words");
  close(parsed.words[1].start, 0.56, "csv exact start");
  console.log("CSV word rows: ok");
}

{
  const parsed = parseTranscriptDetailed(
    `[Script Info]
Title: Sample

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:01.00,0:00:03.00,Default,Alice,0,0,0,,{\\pos(10,10)}Hello\\Nthere
Dialogue: 0,0:00:04.00,0:00:05.00,Default,Bob,0,0,0,,Reply here
`,
    "sample.ass"
  );
  assert(parsed.format === "ASS subtitles", "ass format label");
  assert(parsed.words.length === 4, "ass word count");
  assert(parsed.words[0].speaker === 0 && parsed.words[2].speaker === 1, "ass speakers");
  console.log("ASS: ok");
}

{
  let message = "";
  try {
    parseTranscript("This transcript has no timestamps.", "plain.txt");
  } catch (err) {
    message = err instanceof Error ? err.message : String(err);
  }
  assert(/no timestamps/i.test(message), `untimed txt error: ${message}`);
  console.log("untimed TXT error: ok");
}

{
  for (const name of [
    "a.srt",
    "a.vtt",
    "a.json",
    "a.jsonl",
    "a.ndjson",
    "a.txt",
    "a.tsv",
    "a.csv",
    "a.ass",
    "a.ssa",
    "a.aud",
  ]) {
    assert(isTranscriptFile(new File(["x"], name)), `${name} accepted`);
  }
  assert(!isTranscriptFile(new File(["x"], "a.mp4")), "mp4 rejected as transcript");
  console.log("transcript file extensions: ok");
}

{
  let threw = false;
  try {
    parseTranscript("   ", "empty.srt");
  } catch {
    threw = true;
  }
  assert(threw, "empty should throw");
  console.log("empty: ok");
}

console.log("ALL PARSE TRANSCRIPT TESTS PASSED");
