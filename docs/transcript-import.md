# [Muse] Transcript import

Rescript can use a transcript made outside the editor instead of running
built-in Whisper or the faster-whisper sidecar. Choose **Import transcript**
before loading media, or use **Import** in the transcript panel to replace the
current transcript.

The import row reports what was detected:

- **exact word timings** — each word keeps its own start/end time.
- **segment timings spread across words** — only cue/segment times were
  present, so Rescript estimates word times inside each segment.
- **mixed exact and estimated word timings** — some records had word times
  and some did not.

## Supported files

| Format | Timing behaviour |
| --- | --- |
| faster-whisper / OpenAI Whisper JSON | Exact when `segments[].words[]` or root `words[]` is present; segment-estimated otherwise |
| WhisperX JSON | Exact from `segments[].words[]` or `word_segments[]`; speaker labels are kept |
| whisper.cpp JSON | Segment-estimated from `transcription[]`; exact-ish word grouping when token timestamps are present |
| JSON word list | Exact from `{ "words": [...] }` or a top-level word array |
| JSON Lines / NDJSON | One segment, word, or complete-transcript JSON object per line |
| SRT | Segment-estimated |
| WebVTT | Segment-estimated, or exact when inline `<00:00:01.000>` word timestamps are present |
| Timestamped TXT | Segment-estimated; see examples below |
| Whisper TSV | Segment-estimated; `start`/`end` are read as milliseconds |
| CSV | Segment-estimated, or exact when the text column is named `word` |
| Audacity labels (`.aud` / tab-separated TXT) | Segment-estimated, times in seconds |
| ASS/SSA | Segment-estimated; dialogue name is used as the speaker |

Plain text without timestamps cannot be imported because Rescript needs to
place every word on the media timeline.

## faster-whisper JSON

The preferred shape is the same segment/word structure used by OpenAI
Whisper's verbose JSON:

```json
{
  "language": "en",
  "duration": 4.2,
  "segments": [
    {
      "start": 0.12,
      "end": 2.4,
      "text": " Hello from faster-whisper.",
      "speaker": "SPEAKER_00",
      "words": [
        { "word": " Hello", "start": 0.12, "end": 0.55, "probability": 0.98 },
        { "word": " from", "start": 0.56, "end": 0.82, "probability": 0.97 },
        { "word": " faster-whisper.", "start": 0.83, "end": 2.4, "probability": 0.95 }
      ]
    }
  ]
}
```

`speaker` is optional. It may be a number, a name, or a diarization label such
as `SPEAKER_00`. A word-level speaker overrides the segment speaker.

If `words` is omitted, the segment still imports:

```json
{
  "segments": [
    { "start": 0.12, "end": 2.4, "text": "Hello from faster-whisper." }
  ]
}
```

Rescript spreads that segment's time across its words by character length.
That is useful for editing, but cuts are less precise than with exact word
timestamps.

### Exporting from faster-whisper

Enable `word_timestamps=True` and save the segments as JSON:

```python
import json
from faster_whisper import WhisperModel

model = WhisperModel("small", device="auto", compute_type="default")
segments, info = model.transcribe(
    "recording.m4a",
    beam_size=5,
    vad_filter=True,
    word_timestamps=True,
)

payload = {
    "language": info.language,
    "duration": info.duration,
    "segments": [
        {
            "start": segment.start,
            "end": segment.end,
            "text": segment.text,
            "words": [
                {
                    "word": word.word,
                    "start": word.start,
                    "end": word.end,
                    "probability": word.probability,
                }
                for word in (segment.words or [])
            ],
        }
        for segment in segments
    ],
}

with open("recording.transcript.json", "w", encoding="utf-8") as handle:
    json.dump(payload, handle, ensure_ascii=False, indent=2)
```

Then import `recording.transcript.json` into Rescript and load the same
recording as the media file.

## Timestamped text

These forms are accepted:

```text
[00:00:01 - 00:00:04] Alice: Hello there.
[00:00:04.500 --> 00:00:06.000] Bob: How are you?
[00:00:07] Alice: A start-only line uses the next timestamp as its limit.
00:00:10 Bob: This form works too.
```

Continuation lines are appended to the previous timestamped line.

## Delimited files

Whisper TSV uses millisecond start/end values:

```tsv
start	end	text
120	2400	Hello from faster-whisper.
```

CSV may use seconds and an optional speaker column:

```csv
start,end,speaker,text
0.12,2.4,Alice,"Hello, from a CSV."
```

For exact CSV word timings, name the text column `word` and provide one row
per word:

```csv
start,end,speaker,word
0.12,0.55,Alice,Hello
0.56,0.82,Alice,from
```
