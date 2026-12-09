#!/usr/bin/env python3
"""LinguaPlay native-messaging launcher. Browser input cannot select executables."""
from contextlib import contextmanager
import json
import os
from pathlib import Path
import socket
import struct
import subprocess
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


@contextmanager
def _exclusive_lock(path):
    with path.open('a+b') as lock:
        if fcntl is not None:
            fcntl.flock(lock, fcntl.LOCK_EX)
        elif msvcrt is not None:
            fd = lock.fileno()
            while True:
                lock.seek(0)
                try:
                    msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)
                    break
                except OSError:
                    time.sleep(0.05)
        try:
            yield lock
        finally:
            if fcntl is not None:
                try:
                    fcntl.flock(lock, fcntl.LOCK_UN)
                except OSError:
                    pass
            elif msvcrt is not None:
                try:
                    lock.seek(0)
                    msvcrt.locking(lock.fileno(), msvcrt.LK_UNLCK, 1)
                except OSError:
                    pass


def _detached_popen_kwargs():
    if sys.platform == 'win32':
        flags = (
            getattr(subprocess, 'CREATE_NEW_PROCESS_GROUP', 0)
            | getattr(subprocess, 'DETACHED_PROCESS', 0)
            | getattr(subprocess, 'CREATE_NO_WINDOW', 0)
        )
        return {'creationflags': flags, 'close_fds': True}
    return {'start_new_session': True, 'close_fds': True}


def _is_executable(path):
    p = Path(path)
    return p.is_file() and (sys.platform == 'win32' or os.access(p, os.X_OK))


def read_message(stream):
    header = stream.read(4)
    if not header:
        return None
    if len(header) != 4:
        raise ValueError('Incomplete message header')
    length = struct.unpack('=I', header)[0]
    if not 0 < length <= 65536:
        raise ValueError('Invalid message length')
    body = stream.read(length)
    if len(body) != length:
        raise ValueError('Incomplete message body')
    return json.loads(body)


def write_message(stream, message):
    body = json.dumps(message).encode('utf-8')
    stream.write(struct.pack('=I', len(body)) + body)
    stream.flush()


def is_ready(port):
    try:
        # Never route the loopback health check through a system HTTP proxy.
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        request = urllib.request.Request(f'http://127.0.0.1:{port}/api/parse',
                                         data=json.dumps({'text': '猫'}).encode('utf-8'),
                                         headers={'Content-Type': 'application/json'})
        with opener.open(request, timeout=2.5) as response:
            data = json.loads(response.read(65536))
            return data.get('status') == 'success' and isinstance(data.get('tokens'), list)
    except (OSError, ValueError, AttributeError):
        return False


def ensure_server(config):
    port = config['port']
    state = Path(config['state_dir'])
    state.mkdir(parents=True, exist_ok=True, mode=0o700)
    with _exclusive_lock(state / f'server-{port}.lock'):
        if is_ready(port):
            return {'success': True, 'started': False}
        # Server.py otherwise selects another port when occupied. The extension
        # needs this exact port, so do not launch against a conflicting listener.
        with socket.socket() as probe:
            probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                probe.bind(('127.0.0.1', port))
            except OSError as error:
                raise RuntimeError(f'Port {port} is occupied by a server that is not responding as LinguaPlay') from error
        if not config.get('server_path'):
            raise RuntimeError('The Japanese parser is not configured. Install native/install_host.py with --server to add it.')
        server = Path(config['server_path'])
        if not server.is_file():
            raise RuntimeError(f'Server.py not found: {server}. Reinstall the local launcher with the correct --server path.')
        env = os.environ.copy()
        env['PATH'] = config['runtime_path']
        # Parser dependencies live beside the selected backend, outside system
        # Python. Preserve the venv symlink path so Python activates the venv.
        server_python = server.parent / ('.venv/Scripts/python.exe' if sys.platform == 'win32' else '.venv/bin/python')
        python_path = str(server_python) if _is_executable(server_python) else config['python_path']
        with (state / 'server.log').open('ab') as log:
            process = subprocess.Popen(
                [python_path, '-u', str(server), '--host', '127.0.0.1', '--port', str(port)],
                cwd=server.parent, stdin=subprocess.DEVNULL, stdout=log, stderr=log,
                env=env, **_detached_popen_kwargs(),
            )
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline:
            if process.poll() is not None:
                raise RuntimeError(f'Server.py exited with status {process.returncode}; see {state / "server.log"}')
            if is_ready(port):
                return {'success': True, 'started': True, 'pid': process.pid}
            time.sleep(0.1)
        process.terminate()
        try:
            process.wait(timeout=2)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()
        raise RuntimeError(f'Server.py did not become ready; see {state / "server.log"}')


def is_agent_ready(port):
    try:
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with opener.open(f'http://127.0.0.1:{port}/health', timeout=2.0) as response:
            data = json.loads(response.read(65536))
            return data.get('ok') is True and data.get('service') == 'linguaplay-voice-agent'
    except (OSError, ValueError, AttributeError):
        return False


def ensure_voice_agent(config, config_path=None):
    port = config.get('agent_port', 8787)
    state = Path(config['state_dir'])
    state.mkdir(parents=True, exist_ok=True, mode=0o700)
    with _exclusive_lock(state / f'agent-{port}.lock'):
        if config_path is not None:
            config = json.loads(config_path.read_text(encoding='utf-8'))
        if is_agent_ready(port):
            return {'success': True, 'started': False}
        with socket.socket() as probe:
            probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                probe.bind(('127.0.0.1', port))
            except OSError as error:
                raise RuntimeError(f'Port {port} is occupied by a service that is not LinguaPlay Live Voice Agent') from error
        service_path = Path(config.get('agent_service_path') or Path(__file__).with_name('voice_agent_service.py'))
        if not service_path.is_file():
            raise RuntimeError('The Live Voice Agent service is not configured. Reinstall with native/install_host.py --voice-agent.')
        python_path = config.get('agent_python_path') or config['python_path']
        if not _is_executable(python_path):
            raise RuntimeError(f'Voice agent Python runtime not found: {python_path}')
        cmd = [python_path, '-u', str(service_path), '--host', '127.0.0.1', '--port', str(port)]
        local_llm = config.get('agent_local_llm')
        if local_llm:
            executable = local_llm['executable']
            model_port = local_llm['port']
            if local_llm.get('profile') == 'tuned':
                from voice_model_setup import available_model_port, installed_llama, model_installed
                if not model_installed(Path(local_llm['model']), state / 'voice-model-verified.txt'):
                    raise RuntimeError('The local model needs verification. Use Download model in Settings.')
                executable = installed_llama(config)
                if not executable:
                    raise RuntimeError('llama-server is unavailable. Install it and update the local helper.')
                model_port = available_model_port(model_port, port)
            cmd += ['--local-model', local_llm['model'], '--llama-server', executable,
                    '--llama-port', str(model_port)]
            for cfg_key, cli_flag in (
                ('inference_profile', '--inference-profile'),
                ('ctx_size', '--ctx-size'),
                ('llama_threads', '--llama-threads'),
                ('gpu_layers', '--gpu-layers'),
                ('kv_quant', '--kv-quant'),
            ):
                if local_llm.get(cfg_key) is not None:
                    cmd += [cli_flag, str(local_llm[cfg_key])]
        else:
            if config.get('agent_llm_url'):
                cmd += ['--llm-url', str(config['agent_llm_url'])]
            if config.get('agent_llm_model'):
                cmd += ['--llm-model', str(config['agent_llm_model'])]
        if config.get('agent_models_dir'):
            cmd += ['--models-dir', str(config['agent_models_dir'])]
        if config.get('agent_stt_model'):
            cmd += ['--stt-model', str(config['agent_stt_model'])]
        if config.get('agent_no_audio'):
            cmd.append('--no-audio')
        env = os.environ.copy()
        env['PATH'] = config.get('agent_runtime_path') or config.get('runtime_path', env.get('PATH', os.defpath))
        with (state / 'voice-agent.log').open('ab') as log:
            process = subprocess.Popen(
                cmd, cwd=service_path.parent, stdin=subprocess.DEVNULL, stdout=log, stderr=log,
                env=env, **_detached_popen_kwargs(),
            )
        deadline = time.monotonic() + (110 if local_llm else 25)
        while time.monotonic() < deadline:
            if process.poll() is not None:
                raise RuntimeError(f'Live Voice Agent exited with status {process.returncode}; see {state / "voice-agent.log"}')
            if is_agent_ready(port):
                return {'success': True, 'started': True, 'pid': process.pid}
            time.sleep(0.15)
        process.terminate()
        try:
            process.wait(timeout=5 if local_llm else 2)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()
        raise RuntimeError(f'Live Voice Agent did not become ready; see {state / "voice-agent.log"}')


def main():
    if sys.platform == 'win32' and msvcrt is not None:
        try:
            msvcrt.setmode(sys.stdin.fileno(), os.O_BINARY)
            msvcrt.setmode(sys.stdout.fileno(), os.O_BINARY)
        except OSError:
            pass
    try:
        config_path = Path(__file__).with_name('config.json')
        config = json.loads(config_path.read_text(encoding='utf-8'))
        origin = sys.argv[1].rstrip('/') + '/' if len(sys.argv) > 1 else ''
        if origin not in config['allowed_origins']:
            raise ValueError('This extension is not allowed to start the local server')
        message = read_message(sys.stdin.buffer)
        if message is None:
            return
        if isinstance(message, dict) and set(message) == {'action'} and message['action'] in {'router_startup_status', 'enable_router_startup', 'disable_router_startup', 'start_router'}:
            from router_autostart import startup_status, enable_autostart, disable_autostart, start_router
            result = {'router_startup_status': startup_status, 'enable_router_startup': lambda: enable_autostart(config.get('router_runtime_path', config.get('runtime_path'))), 'disable_router_startup': disable_autostart, 'start_router': start_router}[message['action']]()
        elif isinstance(message, dict) and set(message) == {'action'} and message['action'] in {
            'voice_model_status', 'install_voice_model', 'select_voice_model', 'restore_voice_model',
        }:
            from voice_model_setup import manage_model
            result = manage_model(config_path, message['action'], agent_running=is_agent_ready)
        elif isinstance(message, dict) and set(message) == {'action', 'port'} and message.get('action') == 'ensure_voice_agent' and type(message.get('port')) is int and message['port'] == config.get('agent_port', 8787):
            result = ensure_voice_agent(config, config_path)
        elif not isinstance(message, dict) or set(message) != {'action', 'port'} or message.get('action') != 'ensure_server' or type(message.get('port')) is not int or message['port'] != config['port']:
            raise ValueError('Invalid startup request or port does not match the installed launcher')
        else:
            result = ensure_server(config)
    except Exception as error:
        result = {'success': False, 'error': str(error)}
    write_message(sys.stdout.buffer, result)


if __name__ == '__main__':
    main()
