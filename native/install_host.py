#!/usr/bin/env python3
"""Register the LinguaPlay launcher for explicitly selected Linux extensions."""
import argparse
import json
import os
from pathlib import Path
import re
import shlex
import shutil
import sys

HOST_NAME = 'com.linguaplay.server'


def main():
    parser = argparse.ArgumentParser(description='Install the LinguaPlay Linux helper for 9Router or the Japanese parser')
    purpose = parser.add_mutually_exclusive_group(required=True)
    purpose.add_argument('--server', type=Path, help='Absolute path to the existing LangPlay Server.py')
    purpose.add_argument('--router-only', action='store_true', help='Enable Settings control of 9Router without installing a parser')
    purpose.add_argument('--voice-agent', action='store_true', help='Enable on-demand startup for the local Live Voice Agent service')
    parser.add_argument('--extension-id', action='append', required=True, help='Extension ID from chrome://extensions; repeat to allow more than one checkout')
    parser.add_argument('--port', type=int, default=8000)
    parser.add_argument('--agent-port', type=int, default=8787)
    parser.add_argument('--agent-python', type=Path, help='Python interpreter (e.g. voice-agent-bench/.venv/bin/python) for the Live Voice Agent')
    parser.add_argument('--agent-models-dir', type=Path, help='Directory containing Piper/Silero ONNX models')
    parser.add_argument('--agent-llm-url', default=None, help='OpenAI-compatible LLM base URL for the Live Voice Agent')
    parser.add_argument('--agent-llm-model', default=None, help='LLM model ID for the Live Voice Agent')
    parser.add_argument('--agent-stt-model', default=None, help='faster-whisper model name (default tiny.en)')
    parser.add_argument('--agent-no-audio', action='store_true', help='Run the Live Voice Agent without local PipeWire mic/TTS')
    parser.add_argument('--install-dir', type=Path, default=Path.home() / '.local/share/linguaplay/native')
    parser.add_argument('--state-dir', type=Path, default=Path.home() / '.local/state/linguaplay')
    parser.add_argument('--user-data-dir', action='append', type=Path, help='Register only in these Chrome/Chromium data directories; defaults to both browsers')
    args = parser.parse_args()
    if not sys.platform.startswith('linux'):
        parser.error('This launcher installer currently supports Linux')
    if args.server is not None and not args.server.is_file():
        parser.error('Server.py must exist at --server')
    if not 1 <= args.port <= 65535 or not 1 <= args.agent_port <= 65535 or any(not re.fullmatch('[a-p]{32}', value) for value in args.extension_id):
        parser.error('Use a valid port and 32-letter Chrome extension IDs')
    if args.agent_python is not None and not args.agent_python.is_file():
        parser.error('Python runtime must exist at --agent-python')
    install_dir = args.install_dir.expanduser().resolve()
    install_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
    allowed = [f'chrome-extension://{value}/' for value in sorted(set(args.extension_id))]
    config_path = install_dir / 'config.json'
    existing = json.loads(config_path.read_text()) if config_path.exists() else {}
    previous = existing if (args.router_only or args.voice_agent) else {}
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
        'agent_models_dir': str(args.agent_models_dir.expanduser().resolve()) if args.agent_models_dir else existing.get('agent_models_dir'),
        'agent_llm_url': args.agent_llm_url or existing.get('agent_llm_url'),
        'agent_llm_model': args.agent_llm_model or existing.get('agent_llm_model'),
        'agent_stt_model': args.agent_stt_model or existing.get('agent_stt_model'),
        'agent_no_audio': True if args.agent_no_audio else existing.get('agent_no_audio', False),
    }
    config_path.write_text(json.dumps(config, indent=2) + '\n')
    config_path.chmod(0o600)
    shutil.copyfile(Path(__file__).with_name('native_host.py'), install_dir / 'native_host.py')
    shutil.copyfile(Path(__file__).with_name('router_autostart.py'), install_dir / 'router_autostart.py')
    agent_src = Path(__file__).with_name('voice_agent_service.py')
    if agent_src.is_file():
        shutil.copyfile(agent_src, install_dir / 'voice_agent_service.py')
    wrapper = install_dir / 'launch-server'
    wrapper.write_text(f'#!/bin/sh\nexec {shlex.quote(sys.executable)} {shlex.quote(str(install_dir / "native_host.py"))} "$@"\n')
    wrapper.chmod(0o700)
    manifest = {'name': HOST_NAME, 'description': 'Manage local LinguaPlay services', 'path': str(wrapper), 'type': 'stdio', 'allowed_origins': allowed}
    directories = args.user_data_dir or [Path.home() / '.config/google-chrome', Path.home() / '.config/chromium']
    for directory in directories:
        hosts = directory.expanduser().resolve() / 'NativeMessagingHosts'
        hosts.mkdir(parents=True, exist_ok=True)
        target = hosts / f'{HOST_NAME}.json'
        target.write_text(json.dumps(manifest, indent=2) + '\n')
        print(f'Registered: {target}')
    if config['server_path']:
        print(f'Server: {config["server_path"]} on 127.0.0.1:{config["port"]}')
    print('Reload the extension. The Linux helper is ready for 9Router Settings controls.')


if __name__ == '__main__':
    main()
