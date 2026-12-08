#!/usr/bin/env python3
"""All-in-one Linux setup for LinguaPlay's local v6 AI model and Live Voice Agent."""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import urllib.request
import zipfile

LLAMA_RELEASES_API = "https://api.github.com/repos/ggml-org/llama.cpp/releases?per_page=10"
SILERO_VAD_URL = "https://raw.githubusercontent.com/snakers4/silero-vad/master/src/silero_vad/data/silero_vad.onnx"
UV_RELEASE_URL_TEMPLATE = "https://github.com/astral-sh/uv/releases/latest/download/uv-{arch}-unknown-linux-gnu.tar.gz"
PIPER_VOICES = ("en_US-lessac-medium", "ja_JP-hi_fi_captain-medium")
AUDIO_PACKAGES = ("numpy", "onnxruntime", "faster-whisper", "piper-tts[ja]>=1.7.0")
USER_AGENT = "LinguaPlay-Setup/1.0 (+https://github.com/Marsel204/LangPlayeExt)"


def detect_linux_arch(machine: str | None = None) -> str:
    raw = (machine or platform.machine()).lower()
    if raw in {"x86_64", "amd64"}:
        return "x64"
    if raw in {"aarch64", "arm64"}:
        return "arm64"
    raise RuntimeError(f"Unsupported Linux CPU architecture for prebuilt llama-server: {raw}")


def pick_llama_asset(releases: object, arch: str, *, vulkan: bool = False) -> tuple[str, str]:
    items = releases if isinstance(releases, list) else [releases]
    variant = f"-bin-ubuntu-vulkan-{arch}" if vulkan else f"-bin-ubuntu-{arch}"
    for rel in items:
        if not isinstance(rel, dict):
            continue
        for asset in rel.get("assets") or ():
            name = str(asset.get("name") or "")
            url = str(asset.get("browser_download_url") or "")
            if not name.startswith("llama-") or not url.startswith(("https://", "http://127.0.0.1:", "http://localhost:")):
                continue
            if name.endswith(f"{variant}.tar.gz") or name.endswith(f"{variant}.zip"):
                return name, url
    raise RuntimeError(f"Could not find a prebuilt llama.cpp release matching *{variant}.tar.gz")


def _safe_target(dest_root: Path, member_name: str) -> Path:
    rel = Path(member_name)
    if rel.is_absolute() or ".." in rel.parts:
        raise ValueError(f"Unsafe archive path: {member_name}")
    target = (dest_root / rel).resolve()
    try:
        target.relative_to(dest_root)
    except ValueError as exc:
        raise ValueError(f"Archive path escapes destination: {member_name}") from exc
    return target


def safe_extract_archive(archive_path: Path, dest_dir: Path) -> None:
    dest_root = dest_dir.resolve()
    dest_root.mkdir(parents=True, exist_ok=True)
    name = archive_path.name.lower()
    if name.endswith(".zip"):
        with zipfile.ZipFile(archive_path) as zf:
            for info in zf.infolist():
                if not info.filename or info.is_dir():
                    continue
                target = _safe_target(dest_root, info.filename)
                target.parent.mkdir(parents=True, exist_ok=True)
                with zf.open(info, "r") as src, target.open("wb") as dst:
                    shutil.copyfileobj(src, dst)
        return

    with tarfile.open(archive_path, "r:*") as tf:
        members = tf.getmembers()
        for member in members:
            target = _safe_target(dest_root, member.name)
            if member.isdir():
                target.mkdir(parents=True, exist_ok=True)
            elif member.isreg():
                target.parent.mkdir(parents=True, exist_ok=True)
                src = tf.extractfile(member)
                if src is None:
                    continue
                with src, target.open("wb") as dst:
                    shutil.copyfileobj(src, dst)
                if member.mode & 0o111:
                    target.chmod(0o755)
            elif member.issym():
                link_target = (target.parent / member.linkname).resolve()
                try:
                    link_target.relative_to(dest_root)
                except ValueError as exc:
                    raise ValueError(f"Unsafe symlink in archive: {member.name} -> {member.linkname}") from exc
                target.parent.mkdir(parents=True, exist_ok=True)
                target.unlink(missing_ok=True)
                os.symlink(member.linkname, target)


def _download_file(url: str, destination: Path) -> None:
    if not url.startswith(("https://", "http://127.0.0.1:", "http://localhost:")):
        raise ValueError(f"Refusing non-HTTPS download URL: {url}")
    destination.parent.mkdir(parents=True, exist_ok=True)
    partial = destination.with_name(f".{destination.name}.partial")
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    try:
        with urllib.request.urlopen(req, timeout=120) as resp, partial.open("wb") as out:
            shutil.copyfileobj(resp, out, length=1024 * 1024)
        partial.replace(destination)
    finally:
        partial.unlink(missing_ok=True)


def _find_llama_binary(search_dir: Path) -> Path | None:
    if not search_dir.is_dir():
        return None
    for candidate in sorted(search_dir.rglob("llama-server")):
        if candidate.is_file() and os.access(candidate, os.X_OK):
            return candidate
    return None


def ensure_llama_server(
    llama_dir: Path,
    *,
    api_url: str = LLAMA_RELEASES_API,
    vulkan: bool = False,
    explicit_llama: Path | None = None,
) -> Path:
    if explicit_llama is not None:
        resolved = explicit_llama.expanduser().resolve()
        if not resolved.is_file() or not os.access(resolved, os.X_OK):
            raise RuntimeError(f"--llama-server is not an executable file: {resolved}")
        return resolved

    existing_local = _find_llama_binary(llama_dir)
    if existing_local is not None:
        print(f"  Using installed llama-server: {existing_local}", flush=True)
        return existing_local

    on_path = shutil.which("llama-server")
    if on_path:
        resolved = Path(on_path).expanduser().resolve()
        if resolved.is_file() and os.access(resolved, os.X_OK):
            print(f"  Using llama-server from PATH: {resolved}", flush=True)
            return resolved

    arch = detect_linux_arch()
    req = urllib.request.Request(api_url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=30) as resp:
        releases = json.loads(resp.read().decode("utf-8"))
    asset_name, asset_url = pick_llama_asset(releases, arch, vulkan=vulkan)
    print(f"  Downloading {asset_name}…", flush=True)

    with tempfile.TemporaryDirectory(prefix="linguaplay-llama-") as tmp:
        archive = Path(tmp) / asset_name
        _download_file(asset_url, archive)
        stage = llama_dir.parent / f".{llama_dir.name}.staging"
        shutil.rmtree(stage, ignore_errors=True)
        try:
            safe_extract_archive(archive, stage)
            binary = _find_llama_binary(stage)
            if binary is None:
                for p in stage.rglob("llama-server"):
                    if p.is_file():
                        p.chmod(0o755)
                        binary = p
                        break
            if binary is None:
                raise RuntimeError(f"Downloaded archive {asset_name} did not contain llama-server")
            shutil.rmtree(llama_dir, ignore_errors=True)
            llama_dir.parent.mkdir(parents=True, exist_ok=True)
            stage.replace(llama_dir)
        finally:
            shutil.rmtree(stage, ignore_errors=True)

    final_bin = _find_llama_binary(llama_dir)
    if final_bin is None:
        raise RuntimeError(f"llama-server missing after extraction into {llama_dir}")
    print(f"  Installed llama-server: {final_bin}", flush=True)
    return final_bin


def choose_venv_python(explicit: Path | None = None) -> str:
    if explicit is not None:
        resolved = explicit.expanduser().resolve()
        if not resolved.is_file() or not os.access(resolved, os.X_OK):
            raise RuntimeError(f"--python is not executable: {resolved}")
        return str(resolved)
    for name in ("python3.12", "python3.13", "python3.11"):
        found = shutil.which(name)
        if found:
            return found
    return sys.executable


def detect_uv_arch(machine: str | None = None) -> str:
    raw = (machine or platform.machine()).lower()
    if raw in {"x86_64", "amd64"}:
        return "x86_64"
    if raw in {"aarch64", "arm64"}:
        return "aarch64"
    raise RuntimeError(f"Unsupported Linux CPU architecture for user-local uv bootstrap: {raw}")


def _find_executable(search_dir: Path, filename: str) -> Path | None:
    if not search_dir.is_dir():
        return None
    for candidate in sorted(search_dir.rglob(filename)):
        if candidate.is_file() and os.access(candidate, os.X_OK):
            return candidate
    return None


def ensure_uv(tools_dir: Path, *, uv_url: str | None = None) -> Path:
    existing = _find_executable(tools_dir, "uv")
    if existing is not None:
        return existing
    on_path = shutil.which("uv")
    if on_path:
        resolved = Path(on_path).expanduser().resolve()
        if resolved.is_file() and os.access(resolved, os.X_OK):
            return resolved

    url = uv_url or UV_RELEASE_URL_TEMPLATE.format(arch=detect_uv_arch())
    print("  Bootstrapping user-local uv (no python3-venv or sudo required)…", flush=True)
    with tempfile.TemporaryDirectory(prefix="linguaplay-uv-") as tmp:
        archive = Path(tmp) / "uv.tar.gz"
        _download_file(url, archive)
        stage = tools_dir.parent / f".{tools_dir.name}.staging"
        shutil.rmtree(stage, ignore_errors=True)
        try:
            safe_extract_archive(archive, stage)
            binary = _find_executable(stage, "uv")
            if binary is None:
                for p in stage.rglob("uv"):
                    if p.is_file():
                        p.chmod(0o755)
                        binary = p
                        break
            if binary is None:
                raise RuntimeError("Downloaded uv archive did not contain a uv executable")
            shutil.rmtree(tools_dir, ignore_errors=True)
            tools_dir.parent.mkdir(parents=True, exist_ok=True)
            stage.replace(tools_dir)
        finally:
            shutil.rmtree(stage, ignore_errors=True)

    final_uv = _find_executable(tools_dir, "uv")
    if final_uv is None:
        raise RuntimeError(f"uv executable missing after extraction into {tools_dir}")
    return final_uv


def _venv_has_audio_deps(venv_python: Path) -> bool:
    if not venv_python.is_file() or not os.access(venv_python, os.X_OK):
        return False
    probe = subprocess.run(
        [str(venv_python), "-c", "import numpy, onnxruntime, faster_whisper, piper"],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    return probe.returncode == 0


def ensure_agent_venv(
    venv_dir: Path,
    *,
    skip_audio: bool = False,
    base_python: Path | None = None,
    tools_dir: Path | None = None,
    uv_url: str | None = None,
) -> Path:
    if skip_audio:
        return Path(sys.executable)

    venv_python = venv_dir / "bin" / "python"
    if _venv_has_audio_deps(venv_python):
        print(f"  Voice Python runtime already ready: {venv_python}", flush=True)
        return venv_python

    # Try stdlib venv + pip first when available on the host.
    stdlib_ok = False
    if not venv_python.is_file():
        py = choose_venv_python(base_python)
        print(f"  Creating Python environment ({py}) at {venv_dir}…", flush=True)
        venv_dir.parent.mkdir(parents=True, exist_ok=True)
        created = subprocess.run([py, "-m", "venv", str(venv_dir)], capture_output=True, text=True)
        if created.returncode == 0 and venv_python.is_file():
            pip_ok = subprocess.run([str(venv_python), "-m", "pip", "--version"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            stdlib_ok = pip_ok.returncode == 0
        if not stdlib_ok:
            shutil.rmtree(venv_dir, ignore_errors=True)
            print("  System python3-venv/ensurepip is unavailable; falling back to user-local uv bootstrap…", flush=True)
    else:
        pip_ok = subprocess.run([str(venv_python), "-m", "pip", "--version"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        stdlib_ok = pip_ok.returncode == 0

    if stdlib_ok:
        print("  Installing voice runtime packages (numpy, onnxruntime, faster-whisper, piper-tts[ja])…", flush=True)
        try:
            subprocess.run([str(venv_python), "-m", "pip", "install", "--upgrade", "pip"], check=True)
            subprocess.run([str(venv_python), "-m", "pip", "install", *AUDIO_PACKAGES], check=True)
            if _venv_has_audio_deps(venv_python):
                return venv_python
        except subprocess.CalledProcessError:
            print("  pip install failed in host venv; retrying with user-local uv (Python 3.12)…", flush=True)
            shutil.rmtree(venv_dir, ignore_errors=True)

    uv_dir = tools_dir or (venv_dir.parent.parent / "tools" / "uv")
    uv_bin = ensure_uv(uv_dir, uv_url=uv_url)
    try:
        if not venv_python.is_file():
            venv_dir.parent.mkdir(parents=True, exist_ok=True)
            subprocess.run([str(uv_bin), "venv", "--python", "3.12", str(venv_dir)], check=True)
        print("  Installing voice runtime packages via uv…", flush=True)
        subprocess.run([str(uv_bin), "pip", "install", "--python", str(venv_python), *AUDIO_PACKAGES], check=True)
    except subprocess.CalledProcessError as exc:
        raise RuntimeError(
            "Could not bootstrap the local voice Python environment. "
            "Re-run with --no-audio for local text AI only."
        ) from exc
    return venv_python


def ensure_audio_models(models_dir: Path, venv_python: Path, *, silero_url: str = SILERO_VAD_URL) -> None:
    models_dir.mkdir(parents=True, exist_ok=True)
    vad_path = models_dir / "silero_vad.onnx"
    if vad_path.is_file() and vad_path.stat().st_size > 100_000:
        print(f"  Silero VAD already present: {vad_path}", flush=True)
    else:
        print("  Downloading Silero VAD (silero_vad.onnx)…", flush=True)
        _download_file(silero_url, vad_path)

    piper_dir = models_dir / "piper"
    piper_dir.mkdir(parents=True, exist_ok=True)
    for voice in PIPER_VOICES:
        onnx = piper_dir / f"{voice}.onnx"
        cfg = piper_dir / f"{voice}.onnx.json"
        if onnx.is_file() and cfg.is_file():
            print(f"  Piper voice already present: {voice}", flush=True)
            continue
        print(f"  Downloading Piper voice: {voice}…", flush=True)
        subprocess.run(
            [str(venv_python), "-m", "piper.download_voices", "--data-dir", str(piper_dir), voice],
            check=True,
        )


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--extension-id", action="append", required=True, help="32-letter Chrome/Chromium extension ID")
    parser.add_argument("--no-audio", action="store_true", help="Skip PipeWire mic/TTS packages and audio models (local text AI only)")
    parser.add_argument("--vulkan", action="store_true", help="Download the Vulkan-enabled llama-server binary instead of generic CPU")
    parser.add_argument("--skip-model-download", action="store_true", help="Skip downloading the 2.50 GB v6 GGUF (use an existing model path)")
    parser.add_argument("--local-model", type=Path, default=None, help="Override GGUF destination/path (defaults to ~/.local/share/linguaplay/models/linguaplay-q4_k_m.gguf)")
    parser.add_argument("--llama-server", type=Path, default=None, help="Use an existing llama-server executable instead of downloading one")
    parser.add_argument("--llama-releases-api", default=LLAMA_RELEASES_API, help=argparse.SUPPRESS)
    parser.add_argument("--silero-url", default=SILERO_VAD_URL, help=argparse.SUPPRESS)
    parser.add_argument("--uv-url", default=None, help=argparse.SUPPRESS)
    parser.add_argument("--python", type=Path, default=None, help="Python interpreter used to create the voice venv")
    parser.add_argument("--agent-port", type=int, default=8787)
    parser.add_argument("--llama-port", type=int, default=8081)
    parser.add_argument("--install-dir", type=Path, default=None)
    parser.add_argument("--state-dir", type=Path, default=None)
    parser.add_argument("--user-data-dir", action="append", type=Path, default=None)
    args = parser.parse_args(argv)

    if not sys.platform.startswith("linux"):
        parser.error("LinguaPlay 1-click local setup currently supports Linux.")
    if any(not re.fullmatch(r"[a-p]{32}", eid) for eid in args.extension_id):
        parser.error("Use valid 32-letter Chrome extension IDs.")

    base_dir = Path.home() / ".local" / "share" / "linguaplay"
    native_dir = Path(__file__).resolve().parent
    sys.path.insert(0, str(native_dir))
    import download_voice_model

    model_path = (args.local_model or (base_dir / "models" / download_voice_model.MODEL_NAME)).expanduser().resolve()
    llama_dir = base_dir / "llama-bin"
    agent_dir = base_dir / "agent"
    venv_dir = agent_dir / "venv"
    models_dir = agent_dir / "models"

    print("[1/5] Checking llama-server…", flush=True)
    llama_bin = ensure_llama_server(
        llama_dir,
        api_url=args.llama_releases_api,
        vulkan=args.vulkan,
        explicit_llama=args.llama_server,
    )

    print("[2/5] Setting up local Python runtime…", flush=True)
    agent_python = ensure_agent_venv(
        venv_dir,
        skip_audio=args.no_audio,
        base_python=args.python,
        tools_dir=base_dir / "tools" / "uv",
        uv_url=args.uv_url,
    )

    if args.no_audio:
        print("[3/5] Skipping audio models (--no-audio).", flush=True)
    else:
        print("[3/5] Checking Silero VAD and Piper EN/JA voices…", flush=True)
        ensure_audio_models(models_dir, agent_python, silero_url=args.silero_url)

    if args.skip_model_download:
        print(f"[4/5] Skipping GGUF download; using {model_path}", flush=True)
        if not model_path.is_file():
            raise RuntimeError(f"Model file not found: {model_path}")
    else:
        print(f"[4/5] Downloading and verifying LinguaPlay v6 model ({model_path})…", flush=True)
        download_voice_model.download_model(model_path, replace_invalid=True)

    print("[5/5] Registering LinguaPlay Linux native helper…", flush=True)
    install_cmd = [
        sys.executable,
        str(native_dir / "install_host.py"),
        "--voice-agent",
        "--agent-port", str(args.agent_port),
        "--agent-python", str(agent_python),
        "--agent-local-model", str(model_path),
        "--agent-llama-server", str(llama_bin),
        "--agent-llama-port", str(args.llama_port),
    ]
    if args.no_audio:
        install_cmd.append("--agent-no-audio")
    else:
        install_cmd += ["--agent-models-dir", str(models_dir)]
    for eid in args.extension_id:
        install_cmd += ["--extension-id", eid]
    if args.install_dir is not None:
        install_cmd += ["--install-dir", str(args.install_dir)]
    if args.state_dir is not None:
        install_cmd += ["--state-dir", str(args.state_dir)]
    if args.user_data_dir:
        for udd in args.user_data_dir:
            install_cmd += ["--user-data-dir", str(udd)]

    env = os.environ.copy()
    env["PATH"] = f"{llama_bin.parent}:{env.get('PATH', os.defpath)}"
    subprocess.run(install_cmd, check=True, env=env)

    print("\nLinguaPlay local AI (v6) setup is complete!", flush=True)
    print("Return to LinguaPlay Settings → AI tutor → Live voice agent:", flush=True)
    print("  1. Click Refresh status", flush=True)
    print("  2. Click Use local model (if shown) and choose your Local AI mode (Hybrid or All AI locally)", flush=True)
    print("  3. Click Save Settings, then Test Agent", flush=True)
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:
        print(f"Setup failed: {exc}", file=sys.stderr)
        raise SystemExit(1)
