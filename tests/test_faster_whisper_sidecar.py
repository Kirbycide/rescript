"""[Muse] Tests for the faster-whisper sidecar protocol.

These tests use a fake model, so they do not download Whisper weights or
require faster-whisper to be installed.
"""

from __future__ import annotations

import importlib.util
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch


SIDECAR_PATH = (
    Path(__file__).resolve().parents[1]
    / "sidecar"
    / "faster_whisper_sidecar.py"
)
SPEC = importlib.util.spec_from_file_location("faster_whisper_sidecar", SIDECAR_PATH)
assert SPEC is not None and SPEC.loader is not None
sidecar = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = sidecar
SPEC.loader.exec_module(sidecar)


class FakeModel:
    def __init__(self) -> None:
        self.kwargs = None

    def transcribe(self, audio, **kwargs):
        self.audio = audio
        self.kwargs = kwargs
        segments = [
            SimpleNamespace(
                text=" Hello world ",
                start=0.1,
                end=1.0,
                words=[
                    SimpleNamespace(word=" Hello", start=0.1, end=0.5),
                    SimpleNamespace(word=" world", start=0.55, end=1.0),
                ],
            ),
            SimpleNamespace(
                text="fallback words",
                start=1.2,
                end=2.0,
                words=None,
            ),
        ]
        info = SimpleNamespace(
            language="en",
            language_probability=0.98,
            duration=2.0,
        )
        return iter(segments), info


class SidecarTests(unittest.TestCase):
    def test_transcribe_emits_progress_partial_and_complete(self) -> None:
        events = []
        fake = FakeModel()
        options = sidecar.TranscribeOptions(
            audio="audio.wav",
            model="small",
            duration=2.0,
        )

        result = sidecar.transcribe_audio(
            options,
            events.append,
            model_factory=lambda _options: fake,
        )

        self.assertEqual(result["type"], "complete")
        self.assertEqual(
            [word["text"] for word in result["words"]],
            ["Hello", "world", "fallback", "words"],
        )
        self.assertEqual([word["id"] for word in result["words"]], [1, 2, 3, 4])
        self.assertTrue(fake.kwargs["word_timestamps"])
        self.assertTrue(fake.kwargs["vad_filter"])
        self.assertFalse(fake.kwargs["condition_on_previous_text"])
        self.assertTrue(any(event["type"] == "partial" for event in events))
        self.assertTrue(any(event["type"] == "progress" for event in events))

    def test_main_outputs_json_lines(self) -> None:
        with tempfile.NamedTemporaryFile(suffix=".wav") as audio:
            audio.write(b"not a real wav; fake model does not read it")
            audio.flush()
            stdout = io.StringIO()
            stderr = io.StringIO()
            code = sidecar.main(
                ["--audio", audio.name, "--duration", "2"],
                stdout=stdout,
                stderr=stderr,
                model_factory=lambda _options: FakeModel(),
            )

        self.assertEqual(code, 0)
        events = [json.loads(line) for line in stdout.getvalue().splitlines()]
        self.assertEqual(events[-1]["type"], "complete")
        self.assertEqual(stderr.getvalue(), "")

    def test_check_reports_missing_dependency(self) -> None:
        with patch.object(
            sidecar.importlib,
            "import_module",
            side_effect=ImportError("missing"),
        ):
            status = sidecar.check_status()

        self.assertFalse(status["ok"])
        self.assertIn("not installed", status["message"])
        self.assertIn("RESCRIPT_WHISPER_PYTHON", status["message"])

    def test_missing_audio_is_json_error(self) -> None:
        stdout = io.StringIO()
        code = sidecar.main(
            ["--audio", "/definitely/missing/audio.wav"],
            stdout=stdout,
            stderr=io.StringIO(),
        )
        self.assertEqual(code, 2)
        event = json.loads(stdout.getvalue())
        self.assertEqual(event["type"], "error")
        self.assertEqual(event["code"], "missing_audio")


if __name__ == "__main__":
    unittest.main()
