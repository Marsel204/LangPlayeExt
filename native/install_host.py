#!/usr/bin/env python3
"""Register the LinguaPlay launcher for explicitly selected Chrome/Chromium extensions."""
import argparse
import json
import os
from pathlib import Path
import re
import shlex
import shutil
import sys

HOST_NAME = 'com.linguaplay.server'
WINDOWS_REGISTRY_KEYS = (
    rf'Software\Google\Chrome\NativeMessagingHosts\{HOST_NAME}',
    rf'Software\Chromium\NativeMessagingHosts\{HOST_NAME}',
    rf'Software\Microsoft\Edge\NativeMessagingHosts\{HOST_NAME}',
    rf'Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\{HOST_NAME}',
)


def _default_dirs(platform_name=None):
    if (platform_name or sys.platform) == 'win32':
        local_app_data = os.environ.get('LOCALAPPDATA')
        base = Path(local_app_data) if local_app_data else (Path.home() / 'AppData' / 'Local')
        return base / 'LinguaPlay' / 'native', base / 'LinguaPlay' / 'state'
    return Path.home() / '.local/share/linguaplay/native', Path.home() / '.local/state/linguaplay'


def _is_executable(path, platform_name=None):
    p = Path(path)
    return p.is_file() and ((platform_name or sys.platform) == 'win32' or os.access(p, os.X_OK))


def register_windows_native_host(manifest_path, *, reg_module=None):
    if reg_module is None:
        import winreg as reg_module
    manifest_str = str(manifest_path)
    for subkey in WINDOWS_REGISTRY_KEYS:
        with reg_module.CreateKeyEx(reg_module.HKEY_CURRENT_USER, subkey, 0, reg_module.KEY_SET_VALUE) as key:
            reg_module.SetValueEx(key, '', 0, reg_module.REG_SZ, manifest_str)


def write_windows_wrapper(install_dir, python_executable):
    wrapper = install_dir / 'launch-server.cmd'
    py_str = str(python_executable)
    wrapper.write_text(
        f'@echo off\r\nchcp 65001 >nul 2>&1\r\n"{py_str}" "%~dp0native_host.py" %*\r\n',
        encoding='utf-8',
    )
    return wrapper


def main(argv=None):
    default_install, default_state = _default_dirs()
    parser = argparse.ArgumentParser(description='Install the LinguaPlay local helper for 9Router, Live Voice Agent, or the Japanese parser')
    purpose = parser.add_mutually_exclusive_group(required=True)
    purpose.add_argument('--server', type=Path, help='Absolute path to the existing LangPlay Server.py')
    purpose.add_argument('--router-only', action='store_true', help='Enable Settings control of 9Router without installing a parser')
    purpose.add_argument('--voice-agent', action='store_true', help='Enable on-demand startup for the local Live Voice Agent service')
    parser.add_argument('--extension-id', action='append', required=True, help='Extension ID from chrome://extensions; repeat to allow more than one checkout')
    parser.add_argument('--port', type=int, default=8000)
    parser.add_argument('--agent-port', type=int, default=8787)
    parser.add_argument('--agent-python', type=Path, help='Python interpreter for the Live Voice Agent')
    parser.add_argument('--agent-models-dir', type=Path, help='Directory containing Piper/Silero ONNX models')
    parser.add_argument('--agent-llm-url', default=None, help='OpenAI-compatible LLM base URL for the Live Voice Agent')
    parser.add_argument('--agent-llm-model', default=None, help='LLM model ID for the Live Voice Agent')
    parser.add_argument('--agent-local-model', type=Path, help='GGUF to serve locally when the Live Voice Agent starts')
    parser.add_argument('--agent-llama-server', type=Path, help='Path to llama-server for the local GGUF (defaults to PATH)')
    parser.add_argument('--agent-llama-port', type=int, help='Loopback port for the local GGUF server (default 8081)')
    parser.add_argument('--agent-inference-profile', choices=('auto', 'cpu-fast', 'low-ram', 'balanced', 'gpu'), default=None,
                        help='Device-aware llama-server serving profile (default: auto)')
    parser.add_argument('--agent-ctx-size', type=int, default=None, help='Override llama-server context window')
    parser.add_argument('--agent-llama-threads', type=int, default=None, help='Override llama-server CPU threads')
    parser.add_argument('--agent-gpu-layers', type=int, default=None, help='Override llama-server -ngl layer offload')
    parser.add_argument('--agent-kv-quant', choices=('f16', 'q8_0'), default=None, help='Override llama-server KV cache precision')
    parser.add_argument('--agent-stt-model', default=None, help='faster-whisper model name (default tiny.en)')
    parser.add_argument('--agent-no-audio', action='store_true', help='Run the Live Voice Agent without local mic/TTS audio')
    parser.add_argument('--install-dir', type=Path, default=default_install)
    parser.add_argument('--state-dir', type=Path, default=default_state)
    parser.add_argument('--user-data-dir', action='append', type=Path, help='Register only in these Chrome/Chromium data directories on Linux')
    args = parser.parse_args(argv)
    windows = sys.platform == 'win32'
    if not (sys.platform.startswith('linux') or windows):
        parser.error('This launcher installer currently supports Linux and Windows')
    if args.server is not None and not args.server.is_file():
        parser.error('Server.py must exist at --server')
    if not 1 <= args.port <= 65535 or not 1 <= args.agent_port <= 65535 or any(not re.fullmatch('[a-p]{32}', value) for value in args.extension_id):
        parser.error('Use a valid port and 32-letter Chrome extension IDs')
    if args.agent_python is not None and not args.agent_python.is_file():
        parser.error('Python runtime must exist at --agent-python')
    if any(value is not None for value in (args.agent_local_model, args.agent_llama_server, args.agent_llama_port)):
        if not args.voice_agent or not args.agent_local_model:
            parser.error('Use local model options with --voice-agent --agent-local-model')
        if args.agent_llm_url is not None or args.agent_llm_model is not None:
            parser.error('Choose either --agent-local-model or an external LLM URL/model')
        args.agent_local_model = args.agent_local_model.expanduser().resolve()
        if not args.agent_local_model.is_file():
            parser.error('--agent-local-model must point to a GGUF file')
        llama_bin_name = 'llama-server.exe' if windows else 'llama-server'
        executable = args.agent_llama_server or shutil.which(llama_bin_name) or shutil.which('llama-server')
        args.agent_llama_server = Path(executable).expanduser().resolve() if executable else None
        if not args.agent_llama_server or not _is_executable(args.agent_llama_server):
            parser.error('Install llama-server or provide an executable with --agent-llama-server')
        llama_port = args.agent_llama_port if args.agent_llama_port is not None else 8081
        if llama_port == args.agent_port or not 1 <= llama_port <= 65535:
            parser.error('--agent-llama-port must be a valid port distinct from --agent-port')
    install_dir = args.install_dir.expanduser().resolve()
    install_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
    allowed = [f'chrome-extension://{value}/' for value in sorted(set(args.extension_id))]
    config_path = install_dir / 'config.json'
    existing = json.loads(config_path.read_text(encoding='utf-8')) if config_path.exists() else {}
    previous = existing if (args.router_only or args.voice_agent) else {}
    local_llm = existing.get('agent_local_llm')
    inference_overrides = (
        ('inference_profile', args.agent_inference_profile),
        ('ctx_size', args.agent_ctx_size),
        ('llama_threads', args.agent_llama_threads),
        ('gpu_layers', args.agent_gpu_layers),
        ('kv_quant', args.agent_kv_quant),
    )
    if args.agent_local_model:
        local_llm = {'model': str(args.agent_local_model), 'executable': str(args.agent_llama_server), 'port': llama_port}
        for opt_key, opt_val in inference_overrides:
            if opt_val is not None:
                local_llm[opt_key] = opt_val
        try:
            from download_voice_model import verify_existing
            from voice_model_setup import default_model, file_stamp
            if args.agent_local_model == default_model().resolve():
                identity = verify_existing(args.agent_local_model)
                if identity is not None:
                    state_path = Path(previous.get('state_dir', str(args.state_dir.expanduser().resolve())))
                    state_path.mkdir(parents=True, exist_ok=True, mode=0o700)
                    (state_path / 'voice-model-verified.txt').write_text(file_stamp(identity), encoding='utf-8')
                    local_llm['profile'] = 'tuned'
                    existing_local = existing.get('agent_local_llm') or {}
                    local_llm['previous'] = existing_local.get('previous') if existing_local.get('profile') == 'tuned' else (existing_local or None)
        except Exception:
            pass
    elif args.voice_agent and args.agent_llm_url:
        local_llm = None
    elif args.voice_agent and isinstance(local_llm, dict):
        local_llm = dict(local_llm)
        for opt_key, opt_val in inference_overrides:
            if opt_val is not None:
                local_llm[opt_key] = opt_val
    allowed = sorted(set(allowed + previous.get('allowed_origins', [])))
    config = {
        'server_path': str(args.server.resolve()) if args.server else previous.get('server_path'), 'python_path': previous.get('python_path', sys.executable),
        'port': previous.get('port', args.port), 'allowed_origins': allowed,
        'state_dir': previous.get('state_dir', str(args.state_dir.expanduser().resolve())),
        'runtime_path': previous.get('runtime_path', os.environ.get('PATH', os.defpath)),
        'router_runtime_path': os.environ.get('PATH', os.defpath),
        'agent_port': args.agent_port if args.voice_agent else existing.get('agent_port', 8787),
        'agent_service_path': str(install_dir / 'voice_agent_service.py') if args.voice_agent else existing.get('agent_service_path'),
        'agent_python_path': str(args.agent_python.expanduser()) if args.agent_python else existing.get('agent_python_path', sys.executable if args.voice_agent else None),
        'agent_runtime_path': os.environ.get('PATH', os.defpath) if args.voice_agent else existing.get('agent_runtime_path'),
        'agent_models_dir': str(args.agent_models_dir.expanduser().resolve()) if args.agent_models_dir else existing.get('agent_models_dir'),
        'agent_llm_url': args.agent_llm_url or existing.get('agent_llm_url'),
        'agent_llm_model': args.agent_llm_model or existing.get('agent_llm_model'),
        'agent_local_llm': local_llm,
        'agent_stt_model': args.agent_stt_model or existing.get('agent_stt_model'),
        'agent_no_audio': True if args.agent_no_audio else (False if (args.voice_agent and args.agent_models_dir) else existing.get('agent_no_audio', False)),
    }
    config_path.write_text(json.dumps(config, indent=2) + '\n', encoding='utf-8')
    if not windows:
        config_path.chmod(0o600)
    shutil.copyfile(Path(__file__).with_name('native_host.py'), install_dir / 'native_host.py')
    shutil.copyfile(Path(__file__).with_name('router_autostart.py'), install_dir / 'router_autostart.py')
    for filename in ('voice_agent_service.py', 'download_voice_model.py', 'voice_model_setup.py', 'setup_local_ai.py'):
        source = Path(__file__).with_name(filename)
        if source.is_file():
            shutil.copyfile(source, install_dir / filename)
    if windows:
        wrapper = write_windows_wrapper(install_dir, sys.executable)
        manifest = {'name': HOST_NAME, 'description': 'Manage local LinguaPlay services', 'path': str(wrapper), 'type': 'stdio', 'allowed_origins': allowed}
        manifest_path = install_dir / f'{HOST_NAME}.json'
        manifest_path.write_text(json.dumps(manifest, indent=2) + '\n', encoding='utf-8')
        if not args.user_data_dir:
            register_windows_native_host(manifest_path)
        else:
            for directory in args.user_data_dir:
                hosts = directory.expanduser().resolve() / 'NativeMessagingHosts'
                hosts.mkdir(parents=True, exist_ok=True)
                (hosts / f'{HOST_NAME}.json').write_text(json.dumps(manifest, indent=2) + '\n', encoding='utf-8')
        print(f'Registered: {manifest_path}')
    else:
        wrapper = install_dir / 'launch-server'
        wrapper.write_text(f'#!/bin/sh\nexec {shlex.quote(sys.executable)} {shlex.quote(str(install_dir / "native_host.py"))} "$@"\n', encoding='utf-8')
        wrapper.chmod(0o700)
        manifest = {'name': HOST_NAME, 'description': 'Manage local LinguaPlay services', 'path': str(wrapper), 'type': 'stdio', 'allowed_origins': allowed}
        directories = args.user_data_dir or [Path.home() / '.config/google-chrome', Path.home() / '.config/chromium']
        for directory in directories:
            hosts = directory.expanduser().resolve() / 'NativeMessagingHosts'
            hosts.mkdir(parents=True, exist_ok=True)
            target = hosts / f'{HOST_NAME}.json'
            target.write_text(json.dumps(manifest, indent=2) + '\n', encoding='utf-8')
            print(f'Registered: {target}')
    if config['server_path']:
        print(f'Server: {config["server_path"]} on 127.0.0.1:{config["port"]}')
    helper_os = 'Windows' if windows else 'Linux'
    print(f'Reload the extension to use the installed {helper_os} helper.')


if __name__ == '__main__':
    main()
