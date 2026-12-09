#!/usr/bin/env python3
"""All-in-one Linux and Windows setup for LinguaPlay's local v6 AI model and Live Voice Agent."""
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
MSVC_RUNTIME_PYPI_API = "https://pypi.org/pypi/msvc-runtime/json"
MSVC_RUNTIME_DLLS = frozenset({
    "vcruntime140.dll",
    "vcruntime140_1.dll",
    "vcruntime140_threads.dll",
    "msvcp140.dll",
    "msvcp140_1.dll",
    "msvcp140_2.dll",
    "msvcp140_atomic_wait.dll",
    "msvcp140_codecvt_ids.dll",
    "concrt140.dll",
    "vcomp140.dll",
})
SILERO_VAD_URL = "https://raw.githubusercontent.com/snakers4/silero-vad/master/src/silero_vad/data/silero_vad.onnx"
UV_RELEASE_URL_TEMPLATE = "https://github.com/astral-sh/uv/releases/latest/download/uv-{arch}-unknown-linux-gnu.tar.gz"
UV_WINDOWS_URL_TEMPLATE = "https://github.com/astral-sh/uv/releases/latest/download/uv-{arch}-pc-windows-msvc.zip"
PIPER_VOICES = ("en_US-lessac-medium", "ja_JP-hi_fi_captain-medium")
AUDIO_PACKAGES = ("numpy", "onnxruntime", "faster-whisper", "piper-tts[ja]>=1.7.0")
WINDOWS_AUDIO_PACKAGES = AUDIO_PACKAGES + ("sounddevice",)
USER_AGENT = "LinguaPlay-Setup/1.0 (+https://github.com/Marsel204/LangPlayeExt)"


def _is_windows(target_os: str | None = None) -> bool:
    return (target_os or sys.platform) == "win32"


def _is_executable(path: Path, target_os: str | None = None) -> bool:
    return path.is_file() and (_is_windows(target_os) or os.access(path, os.X_OK))


def detect_arch(machine: str | None = None) -> str:
    raw = (machine or platform.machine()).lower()
    if raw in {"x86_64", "amd64"}:
        return "x64"
    if raw in {"aarch64", "arm64"}:
        return "arm64"
    raise RuntimeError(f"Unsupported CPU architecture for prebuilt llama-server: {raw}")


detect_linux_arch = detect_arch


def audio_packages_for_os(target_os: str | None = None) -> tuple[str, ...]:
    return WINDOWS_AUDIO_PACKAGES if _is_windows(target_os) else AUDIO_PACKAGES


def pick_llama_asset(
    releases: object,
    arch: str,
    *,
    vulkan: bool = False,
    target_os: str | None = None,
) -> tuple[str, str]:
    items = releases if isinstance(releases, list) else [releases]
    if _is_windows(target_os):
        variant = f"-bin-win-vulkan-{arch}" if vulkan else f"-bin-win-cpu-{arch}"
        expected = f"*{variant}.zip"
    else:
        variant = f"-bin-ubuntu-vulkan-{arch}" if vulkan else f"-bin-ubuntu-{arch}"
        expected = f"*{variant}.tar.gz"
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
    raise RuntimeError(f"Could not find a prebuilt llama.cpp release matching {expected}")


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


def _llama_binary_name(target_os: str | None = None) -> str:
    return "llama-server.exe" if _is_windows(target_os) else "llama-server"


def _uv_binary_name(target_os: str | None = None) -> str:
    return "uv.exe" if _is_windows(target_os) else "uv"


def _venv_python_path(venv_dir: Path, target_os: str | None = None) -> Path:
    if _is_windows(target_os):
        return venv_dir / "Scripts" / "python.exe"
    return venv_dir / "bin" / "python"


def _find_llama_binary(search_dir: Path, target_os: str | None = None) -> Path | None:
    if not search_dir.is_dir():
        return None
    binary_name = _llama_binary_name(target_os)
    for candidate in sorted(search_dir.rglob(binary_name)):
        if _is_executable(candidate, target_os):
            return candidate
    return None


def pick_msvc_runtime_wheel(pypi_metadata: object, arch: str) -> tuple[str, str]:
    wheel_tag = "win_arm64.whl" if arch == "arm64" else "win_amd64.whl"
    urls = pypi_metadata.get("urls") if isinstance(pypi_metadata, dict) else None
    for entry in urls or ():
        if not isinstance(entry, dict):
            continue
        name = str(entry.get("filename") or "")
        url = str(entry.get("url") or "")
        if name.endswith(wheel_tag) and url.startswith(("https://", "http://127.0.0.1:", "http://localhost:")):
            return name, url
    raise RuntimeError(f"Could not find an msvc-runtime wheel matching *{wheel_tag}")


def ensure_windows_msvc_runtime(
    target_dir: Path,
    *,
    arch: str | None = None,
    pypi_api: str = MSVC_RUNTIME_PYPI_API,
) -> list[Path]:
    required = ("vcruntime140.dll", "vcruntime140_1.dll", "msvcp140.dll")
    if all((target_dir / dll).is_file() for dll in required):
        return [target_dir / dll for dll in required]

    resolved_arch = arch or detect_arch()
    req = urllib.request.Request(pypi_api, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=30) as resp:
        metadata = json.loads(resp.read().decode("utf-8"))
    wheel_name, wheel_url = pick_msvc_runtime_wheel(metadata, resolved_arch)
    print(f"  Installing app-local MSVC runtime DLLs ({wheel_name})…", flush=True)

    installed: dict[str, Path] = {}
    with tempfile.TemporaryDirectory(prefix="linguaplay-msvc-") as tmp:
        wheel_path = Path(tmp) / wheel_name
        _download_file(wheel_url, wheel_path)
        target_dir.mkdir(parents=True, exist_ok=True)
        with zipfile.ZipFile(wheel_path) as zf:
            # Prefer /Scripts/ entries which bundle the full CRT set including vcruntime140*.dll.
            members = sorted(
                (info for info in zf.infolist() if not info.is_dir()),
                key=lambda info: (0 if "/scripts/" in info.filename.lower() else 1, info.filename.lower()),
            )
            for info in members:
                base = Path(info.filename).name.lower()
                if base not in MSVC_RUNTIME_DLLS or base in installed:
                    continue
                dest = target_dir / base
                with zf.open(info, "r") as src, dest.open("wb") as dst:
                    shutil.copyfileobj(src, dst)
                installed[base] = dest

    missing = [dll for dll in ("vcruntime140.dll", "msvcp140.dll") if not (target_dir / dll).is_file()]
    if missing:
        raise RuntimeError(f"MSVC runtime wheel {wheel_name} did not provide required DLLs: {', '.join(missing)}")
    return sorted(installed.values())


def verify_llama_server(llama_bin: Path, *, target_os: str | None = None) -> None:
    env = os.environ.copy()
    if _is_windows(target_os):
        env["PATH"] = f"{llama_bin.parent}{os.pathsep}{env.get('PATH', os.defpath)}"
    else:
        existing_ld = env.get("LD_LIBRARY_PATH")
        env["LD_LIBRARY_PATH"] = f"{llama_bin.parent}{os.pathsep}{existing_ld}" if existing_ld else str(llama_bin.parent)
    try:
        probe = subprocess.run(
            [str(llama_bin), "--version"],
            capture_output=True,
            text=True,
            timeout=15,
            env=env,
        )
    except OSError as exc:
        raise RuntimeError(f"Could not launch {llama_bin.name} --version: {exc}") from exc
    if probe.returncode != 0:
        detail = (probe.stderr or probe.stdout or "").strip()
        hint = " (check app-local MSVC runtime DLLs or install the Visual C++ Redistributable)" if _is_windows(target_os) else ""
        msg = f"{llama_bin.name} --version failed with exit code {probe.returncode}{hint}"
        if detail:
            msg += f": {detail[:300]}"
        raise RuntimeError(msg)


def ensure_llama_server(
    llama_dir: Path,
    *,
    api_url: str = LLAMA_RELEASES_API,
    msvc_api_url: str = MSVC_RUNTIME_PYPI_API,
    vulkan: bool = False,
    explicit_llama: Path | None = None,
    target_os: str | None = None,
    verify: bool | None = None,
) -> Path:
    should_verify = (target_os is None or target_os == sys.platform) if verify is None else verify
    binary_name = _llama_binary_name(target_os)
    if explicit_llama is not None:
        resolved = explicit_llama.expanduser().resolve()
        if not _is_executable(resolved, target_os):
            raise RuntimeError(f"--llama-server is not an executable file: {resolved}")
        if should_verify:
            verify_llama_server(resolved, target_os=target_os)
        return resolved

    existing_local = _find_llama_binary(llama_dir, target_os)
    if existing_local is not None:
        print(f"  Using installed llama-server: {existing_local}", flush=True)
        if _is_windows(target_os):
            ensure_windows_msvc_runtime(existing_local.parent, pypi_api=msvc_api_url)
        if should_verify:
            verify_llama_server(existing_local, target_os=target_os)
        return existing_local

    on_path = shutil.which(binary_name) or shutil.which("llama-server")
    if on_path:
        resolved = Path(on_path).expanduser().resolve()
        if _is_executable(resolved, target_os):
            print(f"  Using llama-server from PATH: {resolved}", flush=True)
            if should_verify:
                verify_llama_server(resolved, target_os=target_os)
            return resolved

    arch = detect_arch()
    req = urllib.request.Request(api_url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=30) as resp:
        releases = json.loads(resp.read().decode("utf-8"))
    asset_name, asset_url = pick_llama_asset(releases, arch, vulkan=vulkan, target_os=target_os)
    print(f"  Downloading {asset_name}…", flush=True)

    with tempfile.TemporaryDirectory(prefix="linguaplay-llama-") as tmp:
        archive = Path(tmp) / asset_name
        _download_file(asset_url, archive)
        stage = llama_dir.parent / f".{llama_dir.name}.staging"
        shutil.rmtree(stage, ignore_errors=True)
        try:
            safe_extract_archive(archive, stage)
            binary = _find_llama_binary(stage, target_os)
            if binary is None:
                for p in stage.rglob(binary_name):
                    if p.is_file():
                        if not _is_windows(target_os):
                            p.chmod(0o755)
                        binary = p
                        break
            if binary is None:
                raise RuntimeError(f"Downloaded archive {asset_name} did not contain {binary_name}")
            if _is_windows(target_os):
                ensure_windows_msvc_runtime(binary.parent, arch=arch, pypi_api=msvc_api_url)
            shutil.rmtree(llama_dir, ignore_errors=True)
            llama_dir.parent.mkdir(parents=True, exist_ok=True)
            stage.replace(llama_dir)
        finally:
            shutil.rmtree(stage, ignore_errors=True)

    final_bin = _find_llama_binary(llama_dir, target_os)
    if final_bin is None:
        raise RuntimeError(f"{binary_name} missing after extraction into {llama_dir}")
    if should_verify:
        verify_llama_server(final_bin, target_os=target_os)
    print(f"  Installed llama-server: {final_bin}", flush=True)
    return final_bin


def choose_venv_python(explicit: Path | None = None, target_os: str | None = None) -> str:
    if explicit is not None:
        resolved = explicit.expanduser().resolve()
        if not _is_executable(resolved, target_os):
            raise RuntimeError(f"--python is not executable: {resolved}")
        return str(resolved)
    if not _is_windows(target_os):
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
    raise RuntimeError(f"Unsupported CPU architecture for user-local uv bootstrap: {raw}")


def uv_release_url(arch: str | None = None, target_os: str | None = None) -> str:
    resolved_arch = arch or detect_uv_arch()
    template = UV_WINDOWS_URL_TEMPLATE if _is_windows(target_os) else UV_RELEASE_URL_TEMPLATE
    return template.format(arch=resolved_arch)


def _find_executable(search_dir: Path, filename: str, target_os: str | None = None) -> Path | None:
    if not search_dir.is_dir():
        return None
    for candidate in sorted(search_dir.rglob(filename)):
        if _is_executable(candidate, target_os):
            return candidate
    return None


def ensure_uv(tools_dir: Path, *, uv_url: str | None = None, target_os: str | None = None) -> Path:
    uv_name = _uv_binary_name(target_os)
    existing = _find_executable(tools_dir, uv_name, target_os)
    if existing is not None:
        return existing
    on_path = shutil.which(uv_name) or shutil.which("uv")
    if on_path:
        resolved = Path(on_path).expanduser().resolve()
        if _is_executable(resolved, target_os):
            return resolved

    url = uv_url or uv_release_url(target_os=target_os)
    print("  Bootstrapping user-local uv (no administrator access required)…", flush=True)
    with tempfile.TemporaryDirectory(prefix="linguaplay-uv-") as tmp:
        archive_name = "uv.zip" if url.lower().endswith(".zip") else "uv.tar.gz"
        archive = Path(tmp) / archive_name
        _download_file(url, archive)
        stage = tools_dir.parent / f".{tools_dir.name}.staging"
        shutil.rmtree(stage, ignore_errors=True)
        try:
            safe_extract_archive(archive, stage)
            binary = _find_executable(stage, uv_name, target_os)
            if binary is None:
                for p in stage.rglob(uv_name):
                    if p.is_file():
                        if not _is_windows(target_os):
                            p.chmod(0o755)
                        binary = p
                        break
            if binary is None:
                raise RuntimeError(f"Downloaded uv archive did not contain a {uv_name} executable")
            shutil.rmtree(tools_dir, ignore_errors=True)
            tools_dir.parent.mkdir(parents=True, exist_ok=True)
            stage.replace(tools_dir)
        finally:
            shutil.rmtree(stage, ignore_errors=True)

    final_uv = _find_executable(tools_dir, uv_name, target_os)
    if final_uv is None:
        raise RuntimeError(f"{uv_name} executable missing after extraction into {tools_dir}")
    return final_uv


def _venv_has_audio_deps(venv_python: Path, target_os: str | None = None) -> bool:
    if not _is_executable(venv_python, target_os):
        return False
    check_imports = (
        "import numpy, onnxruntime, faster_whisper, piper, sounddevice"
        if _is_windows(target_os)
        else "import numpy, onnxruntime, faster_whisper, piper"
    )
    probe = subprocess.run(
        [str(venv_python), "-c", check_imports],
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
    target_os: str | None = None,
) -> Path:
    if skip_audio:
        return Path(sys.executable)

    packages = audio_packages_for_os(target_os)
    venv_python = _venv_python_path(venv_dir, target_os)
    if _venv_has_audio_deps(venv_python, target_os):
        print(f"  Voice Python runtime already ready: {venv_python}", flush=True)
        return venv_python

    # Try stdlib venv + pip first when available on the host.
    stdlib_ok = False
    if not venv_python.is_file():
        py = choose_venv_python(base_python, target_os)
        print(f"  Creating Python environment ({py}) at {venv_dir}…", flush=True)
        venv_dir.parent.mkdir(parents=True, exist_ok=True)
        created = subprocess.run([py, "-m", "venv", str(venv_dir)], capture_output=True, text=True)
        if created.returncode == 0 and venv_python.is_file():
            pip_ok = subprocess.run([str(venv_python), "-m", "pip", "--version"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            stdlib_ok = pip_ok.returncode == 0
        if not stdlib_ok:
            shutil.rmtree(venv_dir, ignore_errors=True)
            print("  System venv/ensurepip is unavailable; falling back to user-local uv bootstrap…", flush=True)
    else:
        pip_ok = subprocess.run([str(venv_python), "-m", "pip", "--version"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        stdlib_ok = pip_ok.returncode == 0

    if stdlib_ok:
        print(f"  Installing voice runtime packages ({', '.join(packages)})…", flush=True)
        try:
            subprocess.run([str(venv_python), "-m", "pip", "install", "--upgrade", "pip"], check=True)
            subprocess.run([str(venv_python), "-m", "pip", "install", *packages], check=True)
            if _venv_has_audio_deps(venv_python, target_os):
                return venv_python
        except subprocess.CalledProcessError:
            print("  pip install failed in host venv; retrying with user-local uv (Python 3.12)…", flush=True)
            shutil.rmtree(venv_dir, ignore_errors=True)

    uv_dir = tools_dir or (venv_dir.parent.parent / "tools" / "uv")
    uv_bin = ensure_uv(uv_dir, uv_url=uv_url, target_os=target_os)
    try:
        if not venv_python.is_file():
            venv_dir.parent.mkdir(parents=True, exist_ok=True)
            subprocess.run([str(uv_bin), "venv", "--python", "3.12", str(venv_dir)], check=True)
        print("  Installing voice runtime packages via uv…", flush=True)
        subprocess.run([str(uv_bin), "pip", "install", "--python", str(venv_python), *packages], check=True)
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
    if sys.platform == "win32":
        for stream in (sys.stdout, sys.stderr):
            reconfigure = getattr(stream, "reconfigure", None)
            if callable(reconfigure):
                try:
                    reconfigure(encoding="utf-8", errors="replace")
                except Exception:
                    pass
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--extension-id", action="append", required=True, help="32-letter Chrome/Chromium extension ID")
    parser.add_argument("--no-audio", action="store_true", help="Skip PipeWire mic/TTS packages and audio models (local text AI only)")
    parser.add_argument("--vulkan", action="store_true", help="Download the Vulkan-enabled llama-server binary instead of generic CPU")
    parser.add_argument("--skip-model-download", action="store_true", help="Skip downloading the 2.50 GB v6 GGUF (use an existing model path)")
    parser.add_argument("--local-model", type=Path, default=None, help="Override GGUF destination/path (defaults to ~/.local/share/linguaplay/models/linguaplay-q4_k_m.gguf)")
    parser.add_argument("--llama-server", type=Path, default=None, help="Use an existing llama-server executable instead of downloading one")
    parser.add_argument("--llama-releases-api", default=LLAMA_RELEASES_API, help=argparse.SUPPRESS)
    parser.add_argument("--msvc-pypi-api", default=MSVC_RUNTIME_PYPI_API, help=argparse.SUPPRESS)
    parser.add_argument("--silero-url", default=SILERO_VAD_URL, help=argparse.SUPPRESS)
    parser.add_argument("--uv-url", default=None, help=argparse.SUPPRESS)
    parser.add_argument("--python", type=Path, default=None, help="Python interpreter used to create the voice venv")
    parser.add_argument("--agent-port", type=int, default=8787)
    parser.add_argument("--llama-port", type=int, default=8081)
    parser.add_argument("--inference-profile", choices=("auto", "cpu-fast", "low-ram", "balanced", "gpu"), default="auto",
                        help="Device-aware llama-server serving profile (default: auto)")
    parser.add_argument("--install-dir", type=Path, default=None)
    parser.add_argument("--state-dir", type=Path, default=None)
    parser.add_argument("--user-data-dir", action="append", type=Path, default=None)
    args = parser.parse_args(argv)

    if not (sys.platform.startswith("linux") or sys.platform == "win32"):
        parser.error("LinguaPlay 1-click local setup currently supports Linux and Windows.")
    if any(not re.fullmatch(r"[a-p]{32}", eid) for eid in args.extension_id):
        parser.error("Use valid 32-letter Chrome extension IDs.")

    native_dir = Path(__file__).resolve().parent
    sys.path.insert(0, str(native_dir))
    import download_voice_model

    base_dir = download_voice_model.default_data_dir()
    model_path = (args.local_model or (base_dir / "models" / download_voice_model.MODEL_NAME)).expanduser().resolve()
    llama_dir = base_dir / "llama-bin"
    agent_dir = base_dir / "agent"
    venv_dir = agent_dir / "venv"
    models_dir = agent_dir / "models"

    print("[1/5] Checking llama-server…", flush=True)
    llama_bin = ensure_llama_server(
        llama_dir,
        api_url=args.llama_releases_api,
        msvc_api_url=args.msvc_pypi_api,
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

    os_label = "Windows" if _is_windows() else "Linux"
    print(f"[5/5] Registering LinguaPlay {os_label} native helper…", flush=True)
    install_cmd = [
        sys.executable,
        str(native_dir / "install_host.py"),
        "--voice-agent",
        "--agent-port", str(args.agent_port),
        "--agent-python", str(agent_python),
        "--agent-local-model", str(model_path),
        "--agent-llama-server", str(llama_bin),
        "--agent-llama-port", str(args.llama_port),
        "--agent-inference-profile", str(args.inference_profile),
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
    env["PATH"] = f"{llama_bin.parent}{os.pathsep}{env.get('PATH', os.defpath)}"
    subprocess.run(install_cmd, check=True, env=env)

    try:
        import voice_agent_service
        specs = voice_agent_service.detect_device_specs(llama_bin)
        plan = voice_agent_service.resolve_inference_plan(args.inference_profile, specs)
        print(
            f"  Device profile: cores={specs['physicalCores']}/{specs['logicalCpus']} "
            f"ram={specs['ramTotalGb']}GB gpu={plan['gpuBackend'] or 'cpu'} -> "
            f"profile={plan['profile']} ctx={plan['ctxSize']} threads={plan['threads']} "
            f"fa={plan['flashAttn']} kv={plan['kvQuant']} ngl={plan['gpuLayers']}",
            flush=True,
        )
    except Exception:
        pass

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
