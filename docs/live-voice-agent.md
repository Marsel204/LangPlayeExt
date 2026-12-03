# Live Voice Agent (Local Service)

[← Back to the README](../README.md)

LinguaPlay includes an optional lean local Live Voice Agent (`native/voice_agent_service.py`) so you can talk hands-free with Sensei while watching Japanese video.

## Architecture

- **Zero heavy server dependencies**: runs on Python 3.12 stdlib `asyncio` (`GET /health` and WebSocket `GET /ws` on `127.0.0.1:8787`) and stdlib OpenAI-compatible SSE streaming.
- **Extension relay**: `background.js` opens the WebSocket on behalf of the active watch tab (avoiding site CSP issues and enforcing loopback/extension origin checks).
- **Grounded context**: LinguaPlay sends the active subtitle, previous/next lines, kana/romaji readings, dictionary gloss, and matched JLPT grammar patterns so even small local models stay accurate.
- **0 ms playback fast-path**: Unambiguous commands (`pause`, `play`, `replay`, `back 5 seconds`, `speed 0.75`, `save card`) execute immediately without an LLM round-trip.
- **8 GB no-GPU laptop friendly**: Lazy-loads direct ONNX `silero_vad.onnx`, Piper CPU ONNX TTS, and `faster-whisper tiny.en` (~242 MB PSS combined) with dedicated PipeWire WebRTC AEC3 (`linguaplay_aec_source` / `linguaplay_aec_sink`).

## Quick Start

### 1. Run with an existing local `llama-server` (CPU or GPU) or 9Router

Using an environment with `onnxruntime`, `faster-whisper`, `piper-tts`, and `numpy` (such as `/home/marsel/voice-agent-bench/.venv/bin/python`):

```bash
# With local llama-server on 127.0.0.1:8080 (CPU or GPU):
/path/to/.venv/bin/python native/voice_agent_service.py \
  --port 8787 \
  --llm-url http://127.0.0.1:8080/v1 \
  --llm-model local-llm \
  --stt-model tiny.en \
  --cpu-threads 4

# Or routed through 9Router on 127.0.0.1:20128:
/path/to/.venv/bin/python native/voice_agent_service.py \
  --port 8787 \
  --llm-url http://127.0.0.1:20128/v1 \
  --llm-model YOUR_9ROUTER_MODEL \
  --llm-key YOUR_9ROUTER_KEY
```

### 2. Enable Japanese pronunciation

Install Piper's Japanese support in the voice agent's Python environment and download the Japanese voice into the same models directory as the English voice.

```bash
/path/to/.venv/bin/python -m pip install 'piper-tts[ja]>=1.7.0'
/path/to/.venv/bin/python -m piper.download_voices --data-dir /path/to/models/piper ja_JP-hi_fi_captain-medium
```

Start the service with `--models-dir /path/to/models`, or use that directory in the launcher setup below. The agent switches voices within mixed English and Japanese replies. With only the English voice installed, Japanese text still appears in Sensei Chat.

### 3. Optional: bridge-only mode (no PipeWire / audio dependencies)

```bash
python3 native/voice_agent_service.py --port 8787 --no-audio --llm-url http://127.0.0.1:8080/v1
```

### 4. Optional: Linux on-demand launcher

```bash
python3 native/install_host.py \
  --voice-agent \
  --agent-python /path/to/.venv/bin/python \
  --agent-models-dir /path/to/models \
  --extension-id YOUR_EXTENSION_ID
```

Then open **LinguaPlay Settings → AI tutor → Live voice agent**, click **Test Agent**, and toggle **Live** in the video player control bar.
