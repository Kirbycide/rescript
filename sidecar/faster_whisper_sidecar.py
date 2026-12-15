#!/usr/bin/env python3
"""[Muse] faster-whisper sidecar for the Rescript MIT fork.

Protocol
--------
The Electron main process launches this script as a child process.  Stdout is
reserved for one JSON object per line (JSON Lines); diagnostics go to stderr.

Events emitted on stdout:
  {"type": "progress", "message": "...", "value": 0.42 | null}
  {"type": "partial", "text": "..."}
  {"type": "complete", "words": [...], "language": "en", ...}
  {"type": "error", "message": "...", "code": "..."}
  {"type": "status", "ok": true, ...}          (--check only)

The sidecar receives a temporary mono WAV file created by Electron from the
audio Rescript already extracted.  It never receives the original media path
from the renderer, and it does not upload audio anywhere.  faster-whisper may
download model weights from Hugging Face on first use unless the model is
already cached or RESCRIPT_WHISPER_LOCAL_FILES_ONLY=1 is set.
"""

from __future__ import annotations

import argparse
import importlib
import json
import math
import os
import platform
import sys
from dataclasses import dataclass
from typing import Any, Callable, Iterable, Optional, TextIO


DEFAULT_MODEL = "small"
DEFAULT_DEVICE = "auto"
DEFAULT_COMPUTE_TYPE = "default"
SETUP_HINT = (
    "Install faster-whisper in a Python environment and point "
    "RESCRIPT_WHISPER_PYTHON at that environment's Python executable. "
    "See sidecar/README.md."
)


@dataclass
class TranscribeOptions:
    audio: str
    model: str = DEFAULT_MODEL
    device: str = DEFAULT_DEVICE
    compute_type: str = DEFAULT_COMPUTE_TYPE
    language: Optional[str] = None
    beam_size: int = 5
    vad_filter: bool = True
    duration: Optional[float] = None
    download_root: Optional[str] = None
    local_files_only: bool = False
    initial_prompt: Optional[str] = None


Emit = Callable[[dict[str, Any]], None]


def make_emitter(stream: TextIO) -> Emit:
    def emit(event: dict[str, Any]) -> None:
        stream.write(json.dumps(event, ensure_ascii=False, separators=(",", ":")))
        stream.write("\n")
        stream.flush()

    return emit


def _finite_float(value: Any, fallback: float = 0.0) -> float:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return fallback
    return number if math.isfinite(number) else fallback


def _clean_word_text(value: Any) -> str:
    return " ".join(str(value or "").split())


def _clamp_time(value: float, duration: Optional[float]) -> float:
    value = max(0.0, value)
    if duration is not None and duration > 0:
        value = min(value, duration)
    return value


def words_from_segments(
    segments: Iterable[Any],
    duration: Optional[float] = None,
    emit: Optional[Emit] = None,
) -> tuple[list[dict[str, Any]], str]:
    """Convert faster-whisper segments to Rescript's word shape.

    Word timestamps are requested from faster-whisper.  If a segment somehow
    has no word list, its text is split across the segment span so the editor
    still receives usable, ordered words instead of losing the segment.
    """

    words: list[dict[str, Any]] = []
    partial_parts: list[str] = []

    for segment in segments:
        segment_text = _clean_word_text(getattr(segment, "text", ""))
        if segment_text:
            partial_parts.append(segment_text)
            if emit is not None:
                emit({"type": "partial", "text": " ".join(partial_parts)})

        segment_start = _clamp_time(_finite_float(getattr(segment, "start", 0.0)), duration)
        segment_end = _clamp_time(
            _finite_float(getattr(segment, "end", segment_start), segment_start),
            duration,
        )
        if segment_end < segment_start:
            segment_end = segment_start

        raw_words = getattr(segment, "words", None) or []
        segment_words: list[tuple[str, float, float]] = []

        for raw_word in raw_words:
            text = _clean_word_text(getattr(raw_word, "word", ""))
            if not text:
                continue
            start = _clamp_time(
                _finite_float(getattr(raw_word, "start", segment_start), segment_start),
                duration,
            )
            end = _clamp_time(
                _finite_float(getattr(raw_word, "end", start), start),
                duration,
            )
            if end < start:
                end = start
            segment_words.append((text, start, end))

        if not segment_words and segment_text:
            tokens = segment_text.split()
            span = max(0.02 * len(tokens), segment_end - segment_start)
            total_chars = sum(max(1, len(token)) for token in tokens)
            cursor = segment_start
            for index, token in enumerate(tokens):
                if index == len(tokens) - 1:
                    end = segment_start + span
                else:
                    end = cursor + span * max(1, len(token)) / total_chars
                segment_words.append((token, cursor, end))
                cursor = end

        for text, start, end in segment_words:
            start = _clamp_time(start, duration)
            end = _clamp_time(max(end, start + 0.02), duration)
            if end <= start:
                # At the exact end of the media there may be no room for the
                # nominal minimum duration; keep a tiny positive span.
                end = start + 0.02
            words.append(
                {
                    "id": len(words) + 1,
                    "text": text,
                    "start": round(start, 3),
                    "end": round(end, 3),
                    "speaker": 0,
                    "deleted": False,
                }
            )

        if emit is not None and duration and duration > 0:
            emit(
                {
                    "type": "progress",
                    "message": "Transcribing with faster-whisper…",
                    "value": min(1.0, max(0.0, segment_end / duration)),
                }
            )

    words.sort(key=lambda word: (word["start"], word["end"], word["id"]))
    for index, word in enumerate(words, start=1):
        word["id"] = index
    return words, " ".join(partial_parts)


def load_whisper_model(options: TranscribeOptions) -> Any:
    try:
        faster_whisper = importlib.import_module("faster_whisper")
    except ImportError as exc:
        raise RuntimeError(f"faster-whisper is not installed. {SETUP_HINT}") from exc

    model_kwargs: dict[str, Any] = {
        "device": options.device,
        "compute_type": options.compute_type,
        "local_files_only": options.local_files_only,
    }
    if options.download_root:
        model_kwargs["download_root"] = options.download_root
    return faster_whisper.WhisperModel(options.model, **model_kwargs)


def transcribe_audio(
    options: TranscribeOptions,
    emit: Emit,
    model_factory: Optional[Callable[[TranscribeOptions], Any]] = None,
) -> dict[str, Any]:
    emit(
        {
            "type": "progress",
            "message": f"Loading faster-whisper model {options.model}…",
            "value": None,
        }
    )
    model = (model_factory or load_whisper_model)(options)

    emit(
        {
            "type": "progress",
            "message": "Transcribing with faster-whisper…",
            "value": 0,
        }
    )
    transcribe_kwargs: dict[str, Any] = {
        "language": options.language,
        "beam_size": options.beam_size,
        "word_timestamps": True,
        "vad_filter": options.vad_filter,
        "condition_on_previous_text": False,
    }
    if options.initial_prompt:
        transcribe_kwargs["initial_prompt"] = options.initial_prompt

    segments, info = model.transcribe(options.audio, **transcribe_kwargs)
    words, text = words_from_segments(segments, duration=options.duration, emit=emit)

    event: dict[str, Any] = {
        "type": "complete",
        "words": words,
        "text": text,
        "language": getattr(info, "language", None),
        "languageProbability": _finite_float(
            getattr(info, "language_probability", 0.0)
        ),
        "duration": _finite_float(
            getattr(info, "duration", options.duration or 0.0),
            options.duration or 0.0,
        ),
        "model": options.model,
        "device": options.device,
    }
    emit(event)
    return event


def check_status() -> dict[str, Any]:
    status: dict[str, Any] = {
        "type": "status",
        "ok": False,
        "pythonVersion": platform.python_version(),
        "pythonExecutable": sys.executable,
        "fasterWhisperVersion": None,
        "message": "",
    }
    try:
        faster_whisper = importlib.import_module("faster_whisper")
    except ImportError:
        status["message"] = f"faster-whisper is not installed. {SETUP_HINT}"
        return status
    except Exception as exc:  # Import can fail on a broken native dependency.
        status["message"] = f"faster-whisper could not be imported: {exc}"
        return status

    status["ok"] = True
    status["fasterWhisperVersion"] = getattr(faster_whisper, "__version__", None)
    status["message"] = "faster-whisper sidecar is ready."
    return status


def _env_bool(name: str, default: bool = False) -> bool:
    raw = os.environ.get(name)
    if raw is None:
        return default
    return raw.strip().lower() in {"1", "true", "yes", "on"}


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Rescript faster-whisper sidecar")
    parser.add_argument("--check", action="store_true", help="Report sidecar readiness as JSON")
    parser.add_argument("--audio", help="Path to the temporary WAV file to transcribe")
    parser.add_argument(
        "--model",
        default=os.environ.get("RESCRIPT_WHISPER_MODEL", DEFAULT_MODEL),
        help="faster-whisper model name, Hugging Face repo id, or local model path",
    )
    parser.add_argument(
        "--device",
        default=os.environ.get("RESCRIPT_WHISPER_DEVICE", DEFAULT_DEVICE),
        help="auto, cpu, cuda, or another CTranslate2 device",
    )
    parser.add_argument(
        "--compute-type",
        default=os.environ.get("RESCRIPT_WHISPER_COMPUTE_TYPE", DEFAULT_COMPUTE_TYPE),
        help="CTranslate2 compute type, such as default, float16, or int8",
    )
    parser.add_argument(
        "--language",
        default=os.environ.get("RESCRIPT_WHISPER_LANGUAGE") or None,
        help="Language code, or omit to auto-detect",
    )
    parser.add_argument("--beam-size", type=int, default=5)
    parser.add_argument("--duration", type=float, default=None)
    parser.add_argument(
        "--download-root",
        default=os.environ.get("RESCRIPT_WHISPER_DOWNLOAD_ROOT") or None,
    )
    parser.add_argument(
        "--local-files-only",
        action="store_true",
        default=_env_bool("RESCRIPT_WHISPER_LOCAL_FILES_ONLY"),
    )
    parser.add_argument(
        "--initial-prompt",
        default=os.environ.get("RESCRIPT_WHISPER_INITIAL_PROMPT") or None,
    )
    parser.add_argument("--no-vad", action="store_true", help="Disable Silero VAD filtering")
    return parser


def main(
    argv: Optional[list[str]] = None,
    stdout: TextIO = sys.stdout,
    stderr: TextIO = sys.stderr,
    model_factory: Optional[Callable[[TranscribeOptions], Any]] = None,
) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    emit = make_emitter(stdout)

    if args.check:
        status = check_status()
        emit(status)
        return 0 if status["ok"] else 2

    if not args.audio:
        emit(
            {
                "type": "error",
                "code": "missing_audio",
                "message": "The sidecar was not given an audio file.",
            }
        )
        return 2
    if not os.path.isfile(args.audio):
        emit(
            {
                "type": "error",
                "code": "missing_audio",
                "message": "The temporary audio file for transcription is missing.",
            }
        )
        return 2
    if args.beam_size < 1:
        emit(
            {
                "type": "error",
                "code": "invalid_options",
                "message": "Beam size must be at least 1.",
            }
        )
        return 2

    options = TranscribeOptions(
        audio=args.audio,
        model=args.model,
        device=args.device,
        compute_type=args.compute_type,
        language=args.language,
        beam_size=args.beam_size,
        vad_filter=not args.no_vad,
        duration=args.duration,
        download_root=args.download_root,
        local_files_only=args.local_files_only,
        initial_prompt=args.initial_prompt,
    )

    try:
        transcribe_audio(options, emit, model_factory=model_factory)
    except KeyboardInterrupt:
        print("faster-whisper sidecar cancelled", file=stderr)
        return 130
    except Exception as exc:
        print(f"faster-whisper sidecar failed: {exc}", file=stderr)
        code = "missing_dependency" if "not installed" in str(exc) else "transcription_failed"
        emit({"type": "error", "code": code, "message": str(exc)})
        return 3
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
