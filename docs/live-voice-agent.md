# Live Voice Agent (Local Service)

[← Back to the README](../README.md)

LinguaPlay includes an optional lean local Live Voice Agent (`native/voice_agent_service.py`) so you can talk hands-free with Sensei while watching Japanese video.

Requests such as “Explain this sentence,” “Explain the Japanese,” and “Break it down” ask the local tutor to quote Japanese parts and explain how they contribute to the meaning. Explanation requests use deterministic generation. You can also ask for a word definition or an English translation. The model can still make grammatical and reading errors.

## Architecture

- **Zero heavy server dependencies**: runs on Python 3.12 stdlib `asyncio` (`GET /health` and WebSocket `GET /ws` on `127.0.0.1:8787`) and stdlib OpenAI-compatible SSE streaming.
- **Extension relay**: `background.js` opens the WebSocket on behalf of the active watch tab (avoiding site CSP issues and enforcing loopback/extension origin checks).
- **Grounded context**: LinguaPlay sends the active subtitle, previous/next lines, kana/romaji readings, dictionary gloss, and matched JLPT grammar patterns so even small local models stay accurate.
- **0 ms playback fast-path**: Unambiguous commands (`pause`, `play`, `replay`, `back 5 seconds`, `speed 0.75`, `save card`) execute immediately without an LLM round-trip.
- **8 GB no-GPU laptop friendly**: Lazy-loads direct ONNX `silero_vad.onnx`, Piper CPU ONNX TTS, and `faster-whisper tiny.en` (~242 MB PSS combined) with dedicated PipeWire WebRTC AEC3 (`linguaplay_aec_source` / `linguaplay_aec_sink`).

## Quick Start

### 1-Click Setup (Linux and Windows)

The optional [LinguaPlay Qwen3 4B v6 local model](https://github.com/Marsel204/LangPlayeExt/releases/tag/voice-model-qwen3-4b-v6) serves Japanese tutoring, vocabulary commands, translations, glosses, song metadata, and offline study locally. It is a Q4_K_M GGUF based on [Qwen3-4B-Instruct-2507](https://huggingface.co/Qwen/Qwen3-4B-Instruct-2507). The download is 2.50 GB. Use a Linux or Windows host with at least 8 GB RAM or a supported GPU. CPU latency depends on available memory and compute.

**1-click setup (recommended on a fresh laptop — no administrator access needed):** open **Settings → AI tutor → Live voice agent → Fine-tuned local model**, click **Download 1-click setup**, and run the downloaded script once:

- **Linux:**
  ```bash
  bash ~/Downloads/langplay-local-ai-setup.sh
  ```
- **Windows:** double-click `langplay-local-ai-setup.cmd` in your Downloads folder (or run it once in PowerShell):
  ```powershell
  & "$env:USERPROFILE\Downloads\langplay-local-ai-setup.cmd"
  ```

The script automatically installs prebuilt `llama-server`, an isolated voice Python runtime (auto-bootstrapping user-local `uv` + Python 3.12 if Python or `venv` is missing, plus `sounddevice` on Windows), Silero VAD + Piper EN/JA voices, and the SHA-256 verified LinguaPlay v6 GGUF under `~/.local/share/linguaplay` (Linux) or `%LOCALAPPDATA%\LinguaPlay` (Windows), and registers your exact Chrome/Chromium/Edge/Brave extension ID. Add `--no-audio` if you only want local text AI (translations, glosses, song ID, breakdowns, and Study Chat) without mic/TTS packages, or `--vulkan` for a Vulkan GPU build of `llama-server`. Then click **Refresh status**, pick **Hybrid** or **All AI features locally**, click **Save Settings**, and click **Test Agent**.

### Use LinguaPlay's fine-tuned voice model manually

For manual installation, install a `llama-server` build with Jinja tool calling and make it available on your terminal's PATH. The export was tested with [llama.cpp b12966](https://github.com/ggml-org/llama.cpp/releases/tag/b12966). Install or update the [Linux on-demand launcher](#4-optional-linux-on-demand-launcher) once, then reload the extension.

Open **Settings → AI tutor → Live voice agent → Fine-tuned local model** and click **Download model**. The launcher verifies both release parts and the assembled GGUF with SHA-256. Once it finishes, click **Use local model**, choose **Use local model for** (`Live Voice only`, `Hybrid — Live Voice, Translation, Gloss & Song ID`, or `All AI features locally`), and **Save Settings**, then click **Test Agent** to start it and confirm the model name. Toggle **Live** in the video player to use it. **Restore launcher backend** brings back the previous native backend and keeps the downloaded model available.

When the Voice Agent runs locally (`http://127.0.0.1:8787`), it also exposes an origin-checked OpenAI-compatible relay (`GET /v1/models` and `POST /v1/chat/completions`) backed by the same private authenticated `llama-server` instance (`--ctx-size 4096`), so **Hybrid** and **All AI features locally** reuse the single loaded GGUF without loading a second copy into memory.

The launcher applies a changed backend on the next Voice Agent start. Restart a Voice Agent that is already running. Update the Linux helper after adding `llama-server` to your PATH so the launcher can find it.

For a manual setup, download the model and pass its path and the executable path directly to the launcher installer.

```bash
python3 native/download_voice_model.py

python3 native/install_host.py \
  --voice-agent \
  --agent-python /path/to/.venv/bin/python \
  --agent-models-dir /path/to/audio-models \
  --agent-local-model "$HOME/.local/share/linguaplay/models/linguaplay-q4_k_m.gguf" \
  --agent-llama-server /path/to/llama-server \
  --extension-id YOUR_EXTENSION_ID
```

Reload the extension. In **Settings → AI tutor → Live voice agent**, set the URL to `http://127.0.0.1:8787`, enable on-demand startup, and save Settings. Click **Test Agent**. The launcher starts the Voice Agent and its authenticated llama-server on loopback. The status should report `linguaplay-voice-q4-k-m`. Then toggle **Live** in the player.

If another Voice Agent is running on the same port, stop it before switching. You can also use a separate `--agent-port` and update the extension URL to match. Use `--agent-llama-port` if port 8081 is occupied. To return to a separately managed backend, rerun the installer with `--voice-agent --agent-llm-url YOUR_URL --agent-llm-model YOUR_MODEL` and the same extension ID, then restart the Voice Agent.

On the frozen evaluation, the adapter improved spoken rubric accuracy from 72/130 to 95/130 and exact vocabulary calls from 3/5 to 5/5. Those results used the NF4 adapter on Colab. The GGUF is opt-in because hardware latency and evaluation results can differ. The service asks which word to act on when a vocabulary command points only at a highlighted phrase.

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
