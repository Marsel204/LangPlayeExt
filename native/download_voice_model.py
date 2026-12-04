#!/usr/bin/env python3
"""Download and verify LinguaPlay's optional fine-tuned voice model."""
import argparse
import fcntl
import hashlib
import os
from pathlib import Path
import shutil
import sys
import urllib.request

RELEASE = "https://github.com/Marsel204/LangPlayeExt/releases/download/voice-model-qwen3-4b-v1"
MODEL_NAME = "linguaplay-q4_k_m.gguf"
MODEL_SHA256 = "6d2e4a1f30b5790ffcbdc65b28232528fd779d288777f8d9e9f257690c14a181"
PARTS = (
    ("part1", 1_250_000_000, "5f2426543121d9f4198dd487aaaebcf4833ce81ada9292a4db09d500a696f57a"),
    ("part2", 1_247_278_912, "cb6e9f848db4c0c88019a13101da268beda9ce64c28f388d337ab91caf456b04"),
)
CHUNK_SIZE = 1024 * 1024


def file_identity(info: os.stat_result) -> tuple[int, ...]:
    return (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns)


def download_model(destination: Path, *, replace_invalid: bool = False) -> tuple[int, ...]:
    destination.parent.mkdir(parents=True, exist_ok=True)
    lock_path = destination.with_name(f'.{destination.name}.download.lock')
    partial = destination.with_name(f'.{destination.name}.partial')
    with lock_path.open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        partial.unlink(missing_ok=True)
        return verify_or_download(destination, partial, replace_invalid=replace_invalid)


def verify_or_download(destination: Path, partial: Path, *, replace_invalid: bool) -> tuple[int, ...]:
    if destination.exists():
        with destination.open("rb") as existing:
            before = file_identity(os.fstat(existing.fileno()))
            if hashlib.file_digest(existing, "sha256").hexdigest() == MODEL_SHA256:
                if before == file_identity(os.fstat(existing.fileno())):
                    return before
        if not replace_invalid:
            raise ValueError(f"Existing file failed SHA-256 verification: {destination}")

    if shutil.disk_usage(destination.parent).free < sum(part[1] for part in PARTS):
        raise OSError("There is not enough free disk space for the voice model download.")
    full_hash = hashlib.sha256()
    with os.fdopen(os.open(partial, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'wb') as output:
        try:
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
            return file_identity(os.fstat(output.fileno()))
        finally:
            partial.unlink(missing_ok=True)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path,
                        default=Path.home() / ".local/share/linguaplay/models" / MODEL_NAME)
    args = parser.parse_args()
    destination = args.output.expanduser()
    try:
        download_model(destination)
    except (OSError, ValueError) as error:
        parser.exit(1, f"{error}\n")
    print(destination)


if __name__ == "__main__":
    main()
