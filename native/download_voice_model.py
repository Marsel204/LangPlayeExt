#!/usr/bin/env python3
"""Download and verify LinguaPlay's optional fine-tuned voice model."""
import argparse
import hashlib
import os
from pathlib import Path
import shutil
import sys
import time
import urllib.request

try:
    import fcntl
except ImportError:  # Windows
    fcntl = None
try:
    import msvcrt
except ImportError:
    msvcrt = None

RELEASE = "https://github.com/Marsel204/LangPlayeExt/releases/download/voice-model-qwen3-4b-v6"
MODEL_NAME = "linguaplay-q4_k_m.gguf"
MODEL_SHA256 = "537776802da9d1a01325aa6d25eb174744a0c90953b7721822c892d30b3e2c5f"
PARTS = (
    ("part1", 1_250_000_000, "9f5e64f2b1bacceb31300726b6a40445a0fee64a4f0ad929cc00c8aab64df950"),
    ("part2", 1_247_278_912, "9423c1dc19cc8a57556b810e3c1edcb67e9f15e9ed47301abe8ba54e92df3121"),
)
CHUNK_SIZE = 1024 * 1024


def default_data_dir() -> Path:
    if sys.platform == "win32":
        local_app_data = os.environ.get("LOCALAPPDATA")
        base = Path(local_app_data) if local_app_data else (Path.home() / "AppData" / "Local")
        return base / "LinguaPlay"
    return Path.home() / ".local" / "share" / "linguaplay"


def default_models_dir() -> Path:
    return default_data_dir() / "models"


def acquire_file_lock(file_obj, *, blocking: bool = True) -> None:
    if fcntl is not None:
        flags = fcntl.LOCK_EX if blocking else (fcntl.LOCK_EX | fcntl.LOCK_NB)
        fcntl.flock(file_obj, flags)
        return
    if msvcrt is not None:
        fd = file_obj.fileno()
        while True:
            file_obj.seek(0)
            try:
                msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)
                return
            except OSError as exc:
                if not blocking:
                    raise BlockingIOError("Lock is currently held") from exc
                time.sleep(0.05)


def release_file_lock(file_obj) -> None:
    if fcntl is not None:
        try:
            fcntl.flock(file_obj, fcntl.LOCK_UN)
        except OSError:
            pass
        return
    if msvcrt is not None:
        try:
            file_obj.seek(0)
            msvcrt.locking(file_obj.fileno(), msvcrt.LK_UNLCK, 1)
        except OSError:
            pass


def file_identity(info: os.stat_result) -> tuple[int, ...]:
    return (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns)


def verify_existing(destination: Path) -> tuple[int, ...] | None:
    if not destination.is_file():
        return None
    with destination.open("rb") as existing:
        before = file_identity(os.fstat(existing.fileno()))
        if hashlib.file_digest(existing, "sha256").hexdigest() == MODEL_SHA256:
            if before == file_identity(os.fstat(existing.fileno())):
                return before
    return None


def download_model(destination: Path, *, replace_invalid: bool = False) -> tuple[int, ...]:
    destination.parent.mkdir(parents=True, exist_ok=True)
    lock_path = destination.with_name(f'.{destination.name}.download.lock')
    partial = destination.with_name(f'.{destination.name}.partial')
    with lock_path.open('a+b') as lock:
        acquire_file_lock(lock, blocking=True)
        try:
            partial.unlink(missing_ok=True)
            return verify_or_download(destination, partial, replace_invalid=replace_invalid)
        finally:
            release_file_lock(lock)


def verify_or_download(destination: Path, partial: Path, *, replace_invalid: bool) -> tuple[int, ...]:
    if destination.exists():
        verified = verify_existing(destination)
        if verified is not None:
            return verified
        if not replace_invalid:
            raise ValueError(f"Existing file failed SHA-256 verification: {destination}")

    if shutil.disk_usage(destination.parent).free < sum(part[1] for part in PARTS):
        raise OSError("There is not enough free disk space for the voice model download.")
    full_hash = hashlib.sha256()
    try:
        with os.fdopen(os.open(partial, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'wb') as output:
            for suffix, expected_size, expected_hash in PARTS:
                filename = f"{MODEL_NAME}.{suffix}"
                print(f"Downloading {filename}", file=sys.stderr, flush=True)
                part_hash = hashlib.sha256()
                size = 0
                with urllib.request.urlopen(f"{RELEASE}/{filename}", timeout=60) as response:
                    while block := response.read(CHUNK_SIZE):
                        size += len(block)
                        if size > expected_size:
                            raise ValueError(f"{filename} exceeds its expected size")
                        part_hash.update(block)
                        full_hash.update(block)
                        output.write(block)
                if size != expected_size or part_hash.hexdigest() != expected_hash:
                    raise ValueError(f"Size or SHA-256 mismatch for {filename}")
            if full_hash.hexdigest() != MODEL_SHA256:
                raise ValueError("Assembled GGUF failed SHA-256 verification")
            output.flush()
        partial.replace(destination)
        return file_identity(destination.stat())
    finally:
        partial.unlink(missing_ok=True)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path,
                        default=default_models_dir() / MODEL_NAME)
    args = parser.parse_args()
    destination = args.output.expanduser()
    try:
        download_model(destination)
    except (OSError, ValueError) as error:
        parser.exit(1, f"{error}\n")
    print(destination)


if __name__ == "__main__":
    main()
