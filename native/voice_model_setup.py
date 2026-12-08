"""Manage the installed voice model for the LinguaPlay native-messaging helper."""
from http.client import HTTPException
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import tempfile
import time

from download_voice_model import (
    MODEL_NAME,
    MODEL_SHA256,
    PARTS,
    acquire_file_lock,
    default_models_dir,
    download_model,
    file_identity,
    release_file_lock,
)


def default_model() -> Path:
    return default_models_dir() / MODEL_NAME


def file_stamp(identity):
    return f'{MODEL_SHA256} ' + ' '.join(map(str, identity))


def model_installed(model, receipt):
    try:
        info = model.stat()
        return (info.st_size == sum(part[1] for part in PARTS)
                and receipt.read_text(encoding='utf-8') == file_stamp(file_identity(info)))
    except FileNotFoundError:
        return False


def installed_llama(config):
    local = config.get('agent_local_llm') or {}
    binary_name = 'llama-server.exe' if sys.platform == 'win32' else 'llama-server'
    search_path = config.get('agent_runtime_path') or config.get('runtime_path')
    installed = shutil.which(binary_name, path=search_path) or shutil.which('llama-server', path=search_path)
    if local.get('profile') == 'tuned' and installed:
        return installed
    saved = local.get('executable')
    if saved and Path(saved).is_file() and (sys.platform == 'win32' or os.access(saved, os.X_OK)):
        return saved
    return installed


def available_model_port(preferred, agent_port):
    with socket.socket() as listener:
        listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        if preferred != agent_port:
            try:
                listener.bind(('127.0.0.1', preferred))
                return preferred
            except OSError:
                pass
        listener.bind(('127.0.0.1', 0))
        port = listener.getsockname()[1]
        if port == agent_port:
            raise RuntimeError('Could not choose a separate model port. Try selecting the model again.')
        return port


def install_worker(model, receipt, error, lock_path=None):
    lock_file = None
    try:
        if lock_path is not None:
            lock_file = lock_path.open('a+b')
            acquire_file_lock(lock_file, blocking=True)
        identity = download_model(model, replace_invalid=True)
        receipt.write_text(file_stamp(identity), encoding='utf-8')
    except (OSError, ValueError, HTTPException) as exc:
        error.write_text(str(exc)[:500], encoding='utf-8')
    finally:
        if lock_file is not None:
            release_file_lock(lock_file)
            lock_file.close()


def write_config(path, config):
    with tempfile.NamedTemporaryFile(mode='w', encoding='utf-8', dir=path.parent, prefix='.voice-config-', delete=False) as file:
        pending = Path(file.name)
        try:
            json.dump(config, file, indent=2)
            file.write('\n')
            file.close()
            pending.replace(path)
        finally:
            pending.unlink(missing_ok=True)


def manage_model(config_path, action, *, agent_running):
    config = json.loads(config_path.read_text(encoding='utf-8'))
    if not config.get('agent_service_path') or not Path(config['agent_service_path']).is_file():
        return {'success': False, 'setupRequired': True,
                'error': 'Install the local helper with voice-agent support first.'}

    state = Path(config['state_dir'])
    state.mkdir(mode=0o700, parents=True, exist_ok=True)
    model = default_model()
    receipt = state / 'voice-model-verified.txt'
    error = state / 'voice-model-download-error.txt'
    port = config.get('agent_port', 8787)
    download_lock_path = state / 'voice-model-download.lock'
    with (state / 'voice-model-menu.lock').open('a+b') as menu_lock, download_lock_path.open('a+b') as lock:
        # A brief status request cannot be mistaken for the detached download.
        acquire_file_lock(menu_lock, blocking=True)
        lock_held = False
        agent_lock_held = False
        try:
            downloading = False
            try:
                acquire_file_lock(lock, blocking=False)
                lock_held = True
            except BlockingIOError:
                downloading = True

            with (state / f'agent-{port}.lock').open('a+b') as agent_lock:
                if action in ('select_voice_model', 'restore_voice_model'):
                    try:
                        acquire_file_lock(agent_lock, blocking=False)
                        agent_lock_held = True
                    except BlockingIOError:
                        raise RuntimeError('The Voice Agent is starting. Retry when startup finishes.') from None
                try:
                    config = json.loads(config_path.read_text(encoding='utf-8'))
                    local = config.get('agent_local_llm') or {}
                    selected = local.get('profile') == 'tuned'
                    executable = installed_llama(config)
                    installed = model_installed(model, receipt)
                    changed = False

                    if action == 'install_voice_model' and not (downloading or installed):
                        error.unlink(missing_ok=True)
                        if sys.platform == 'win32':
                            if lock_held:
                                release_file_lock(lock)
                                lock_held = False
                            flags = (
                                getattr(subprocess, 'CREATE_NEW_PROCESS_GROUP', 0)
                                | getattr(subprocess, 'DETACHED_PROCESS', 0)
                                | getattr(subprocess, 'CREATE_NO_WINDOW', 0)
                            )
                            proc = subprocess.Popen(
                                [sys.executable, str(Path(__file__).resolve()), str(model), str(receipt), str(error), str(download_lock_path)],
                                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                creationflags=flags, close_fds=True,
                            )
                            deadline = time.monotonic() + 1.0
                            while time.monotonic() < deadline and proc.poll() is None:
                                try:
                                    acquire_file_lock(lock, blocking=False)
                                    release_file_lock(lock)
                                except BlockingIOError:
                                    break
                                time.sleep(0.02)
                        else:
                            # The detached worker inherits the lock and survives a closed Settings tab.
                            subprocess.Popen(
                                [sys.executable, str(Path(__file__).resolve()), str(model), str(receipt), str(error)],
                                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                start_new_session=True, pass_fds=(lock.fileno(),),
                            )
                            lock_held = False
                        downloading = True
                    elif action == 'select_voice_model' and not selected:
                        if not installed or not executable:
                            raise RuntimeError('A verified model and an executable llama-server are required.')
                        model_port = available_model_port(local.get('port', 8081), port)
                        config['agent_local_llm'] = {
                            'model': str(model), 'executable': executable, 'port': model_port,
                            'profile': 'tuned', 'previous': local or None,
                        }
                        write_config(config_path, config)
                        selected = changed = True
                    elif action == 'restore_voice_model' and selected:
                        config['agent_local_llm'] = local.get('previous')
                        write_config(config_path, config)
                        selected = False
                        changed = True
                    running = changed and agent_running(port)
                    return {
                        'success': True, 'installed': installed, 'selected': selected, 'downloading': downloading,
                        'llamaAvailable': bool(executable), 'port': port, 'restartRequired': running,
                        'unverified': model.exists() and not installed,
                        'downloadError': error.read_text(encoding='utf-8') if error.is_file() and not (downloading or installed) else '',
                    }
                finally:
                    if agent_lock_held:
                        release_file_lock(agent_lock)
        finally:
            if lock_held:
                release_file_lock(lock)
            release_file_lock(menu_lock)


if __name__ == '__main__':
    install_worker(*(Path(value) for value in sys.argv[1:]))
