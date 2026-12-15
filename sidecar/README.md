# [Muse] faster-whisper sidecar

This optional desktop transcription source runs
[faster-whisper](https://github.com/SYSTRAN/faster-whisper) in a separate
Python process beside Rescript's Electron app.

The web version cannot use the sidecar. In the desktop app, choose
**faster-whisper sidecar** from the transcript-source menu.

## What is bundled, and what is not

Desktop packages include this sidecar script, `requirements.txt`, and this
README. They do **not** yet bundle Python, faster-whisper, CTranslate2, CUDA
libraries, or Whisper model weights. You provide a Python environment with
faster-whisper installed.

Rescript sends the sidecar a temporary mono 16 kHz WAV made from audio it
already extracted. The temporary file is deleted when the job ends. Audio is
not uploaded. On first use, faster-whisper may download the selected model
weights from Hugging Face unless they are already cached or local-files-only
mode is enabled.

## Setup

Use Python 3.9 or newer. A dedicated virtual environment is recommended.

Linux / macOS example:

```bash
python3 -m venv ~/.local/share/rescript/whisper-venv
~/.local/share/rescript/whisper-venv/bin/python -m pip install -r sidecar/requirements.txt
RESCRIPT_WHISPER_PYTHON=~/.local/share/rescript/whisper-venv/bin/python npm run electron:dev
```

Windows PowerShell example:

```powershell
py -3 -m venv "$env:LOCALAPPDATA\Rescript\whisper-venv"
& "$env:LOCALAPPDATA\Rescript\whisper-venv\Scripts\python.exe" -m pip install -r sidecar\requirements.txt
$env:RESCRIPT_WHISPER_PYTHON = "$env:LOCALAPPDATA\Rescript\whisper-venv\Scripts\python.exe"
npm run electron:dev
```

If `RESCRIPT_WHISPER_PYTHON` is not set, Rescript tries `python3`, then
`python` (`py -3`, then `python`, then `python3` on Windows). The source menu
shows whether the sidecar is ready or setup is still needed.

Check an environment manually with:

```bash
/path/to/python sidecar/faster_whisper_sidecar.py --check
```

It prints one JSON status line and exits with status 0 only when
faster-whisper can be imported.

## Configuration

Configuration is read by the Electron main process from its environment. The
renderer cannot choose a command, script, model path, or arbitrary input file.

| Variable | Default | Purpose |
| --- | --- | --- |
| `RESCRIPT_WHISPER_PYTHON` | auto-detect | Python executable with faster-whisper installed |
| `RESCRIPT_WHISPER_MODEL` | `small` | Model name, Hugging Face repo id, or local model path |
| `RESCRIPT_WHISPER_DEVICE` | `auto` | CTranslate2 device, such as `cpu` or `cuda` |
| `RESCRIPT_WHISPER_COMPUTE_TYPE` | `default` | Compute type, such as `float16` or `int8` |
| `RESCRIPT_WHISPER_LANGUAGE` | auto-detect | Language code, such as `en` |
| `RESCRIPT_WHISPER_DOWNLOAD_ROOT` | faster-whisper default | Model cache/download directory |
| `RESCRIPT_WHISPER_LOCAL_FILES_ONLY` | `0` | Set to `1` to forbid model downloads |
| `RESCRIPT_WHISPER_INITIAL_PROMPT` | unset | Optional Whisper initial prompt |

Examples:

```bash
# Larger model on an NVIDIA GPU
RESCRIPT_WHISPER_MODEL=large-v3-turbo \
RESCRIPT_WHISPER_DEVICE=cuda \
RESCRIPT_WHISPER_COMPUTE_TYPE=float16 \
RESCRIPT_WHISPER_PYTHON=~/.local/share/rescript/whisper-venv/bin/python \
npm run electron:dev
```

```bash
# CPU-only, quantized, no model downloads
RESCRIPT_WHISPER_DEVICE=cpu \
RESCRIPT_WHISPER_COMPUTE_TYPE=int8 \
RESCRIPT_WHISPER_LOCAL_FILES_ONLY=1 \
RESCRIPT_WHISPER_PYTHON=~/.local/share/rescript/whisper-venv/bin/python \
npm run electron:dev
```

## Protocol

Electron launches the script without a shell. Stdout is JSON Lines only;
diagnostics go to stderr.

Events:

```json
{"type":"progress","message":"Transcribing with faster-whisper…","value":0.42}
{"type":"partial","text":"Hello world"}
{"type":"complete","words":[{"id":1,"text":"Hello","start":0.1,"end":0.5,"speaker":0,"deleted":false}]}
{"type":"error","code":"missing_dependency","message":"..."}
```

Electron validates every event before forwarding it to the renderer. Only one
sidecar transcription runs at a time. Starting another transcription,
importing a transcript, closing the window, or quitting the app cancels the
active sidecar process.

Speaker diarization is not part of this first sidecar version; sidecar words
are assigned speaker `0`.

## Tests

The protocol tests use a fake model and do not download weights:

```bash
npm run test:sidecar
python3 -m unittest tests.test_faster_whisper_sidecar
```
