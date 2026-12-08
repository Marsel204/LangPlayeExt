"""Real process/protocol tests, isolated from user profiles and server files."""
from concurrent.futures import ThreadPoolExecutor
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import shutil
import signal
import socket
import struct
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('native_host', ROOT / 'native/native_host.py')
host = importlib.util.module_from_spec(spec)
spec.loader.exec_module(host)
EXTENSION = 'abcdefghijklmnopabcdefghijklmnop'


class NativeHostTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.directory = Path(self.temp.name)
        self.server = self.directory / 'Server.py'
        shutil.copyfile(ROOT / 'tests/fixture_server.py', self.server)
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0))
            self.port = sock.getsockname()[1]
        subprocess.run([sys.executable, str(ROOT / 'native/install_host.py'), '--server', str(self.server), '--extension-id', EXTENSION, '--port', str(self.port), '--install-dir', str(self.directory / 'native'), '--state-dir', str(self.directory / 'state'), '--user-data-dir', str(self.directory / 'browser')], check=True, stdout=subprocess.DEVNULL)

    def tearDown(self):
        starts = self.directory / 'starts.log'
        if starts.exists():
            for pid in starts.read_text().splitlines():
                try:
                    os.kill(int(pid), signal.SIGTERM)
                except ProcessLookupError:
                    pass
        self.temp.cleanup()

    def request(self, message=None, origin=f'chrome-extension://{EXTENSION}/', *, home=None):
        data = io.BytesIO()
        host.write_message(data, message or {'action': 'ensure_server', 'port': self.port})
        env = {**os.environ, 'HOME': str(home)} if home else None
        result = subprocess.run([str(self.directory / 'native/launch-server'), origin], input=data.getvalue(), stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=15, check=True, env=env)
        self.assertEqual(result.stderr, b'')
        return host.read_message(io.BytesIO(result.stdout))

    def test_simultaneous_launches_and_reuse(self):
        with ThreadPoolExecutor(max_workers=4) as pool:
            answers = list(pool.map(lambda _: self.request(), range(4)))
        self.assertTrue(all(answer['success'] for answer in answers))
        self.assertEqual(sum(answer['started'] for answer in answers), 1)
        self.assertEqual(len((self.directory / 'starts.log').read_text().splitlines()), 1)
        self.assertFalse(self.request()['started'])

    def test_origin_port_and_command_validation(self):
        self.assertFalse(self.request(origin='chrome-extension://other/')['success'])
        for message in [{'action': 'ensure_server', 'port': self.port + 1}, {'action': 'ensure_server', 'port': self.port, 'command': 'other'}, {'action': 'ensure_server', 'port': True}, {'action': 'enable_router_startup', 'command': 'other'}, {'action': 'disable_router_startup', 'port': self.port}]:
            self.assertFalse(self.request(message)['success'])
        self.assertFalse((self.directory / 'starts.log').exists())

    def test_start_router_action_dispatches_only_the_exact_message(self):
        # Replace the installed systemd module so the test never touches the real user session.
        (self.directory / 'native/router_autostart.py').write_text(
            "def startup_status(): return {'success': True, 'called': 'status'}\n"
            "def enable_autostart(path=None): return {'success': True, 'called': 'enable'}\n"
            "def disable_autostart(): return {'success': True, 'called': 'disable'}\n"
            "def start_router(): return {'success': True, 'called': 'start'}\n")
        self.assertEqual(self.request({'action': 'start_router'}), {'success': True, 'called': 'start'})
        for message in [{'action': 'start_router', 'port': self.port}, {'action': 'start_router', 'command': 'other'}]:
            self.assertFalse(self.request(message)['success'])
        self.assertFalse(self.request({'action': 'start_router'}, origin='chrome-extension://other/')['success'])

    def test_installs_verified_voice_model_and_restores_previous_launcher_backend(self):
        with socket.socket() as service, socket.socket() as agent:
            service.bind(('127.0.0.1', 0))
            service.listen()
            agent.bind(('127.0.0.1', 0))
            agent_port = agent.getsockname()[1]
            agent.close()
            self.check_voice_model_setup(service.getsockname()[1], agent_port)

    def check_voice_model_setup(self, occupied, agent_port):
        base = self.directory
        config_path = base / 'native/config.json'
        config = json.loads(config_path.read_text())
        previous = {'model': '/another.gguf', 'executable': sys.executable, 'port': occupied}
        config.update(agent_service_path=str(base / 'native/voice_agent_service.py'), agent_local_llm=previous,
                      agent_port=agent_port)
        config_path.write_text(json.dumps(config))
        payload = b'GGUF synthetic download fixture'
        (base / 'linguaplay-q4_k_m.gguf.part1').write_bytes(payload)
        digest = hashlib.sha256(payload).hexdigest()
        downloader = base / 'native/download_voice_model.py'
        source = downloader.read_text() + (
            f'\nRELEASE = {base.as_uri()!r}\n'
            f"PARTS = (('part1', {len(payload)}, {digest!r}),)\n"
            f'MODEL_SHA256 = {digest!r}\n'
        )
        downloader.write_text(source)

        def send(action, **fields):
            return self.request({'action': action, **fields}, home=base)

        self.assertFalse(send('install_voice_model', path='/arbitrary')['success'])
        self.assertFalse(send('select_voice_model')['success'])
        model = base / '.local/share/linguaplay/models/linguaplay-q4_k_m.gguf'
        model.parent.mkdir(parents=True)
        abandoned = model.with_name(f'.{model.name}.partial')
        abandoned.write_bytes(b'partial data from an interrupted download')

        def install():
            self.assertTrue(send('install_voice_model')['downloading'])
            for _ in range(100):
                status = send('voice_model_status')
                if not status['downloading']:
                    break
                time.sleep(0.02)
            self.assertTrue(status['installed'], status)

        install()
        self.assertEqual(model.read_bytes(), payload)
        self.assertFalse(abandoned.exists())
        self.assertTrue(send('select_voice_model')['selected'])
        chosen = json.loads(config_path.read_text())['agent_local_llm']
        self.assertEqual(chosen['profile'], 'tuned')
        self.assertEqual(chosen['previous'], previous)
        self.assertNotEqual(chosen['port'], occupied)
        old_stat = model.stat()
        replacement = model.with_suffix('.replacement')
        replacement.write_bytes(b'x' * len(payload))
        os.utime(replacement, ns=(old_stat.st_atime_ns, old_stat.st_mtime_ns))
        replacement.replace(model)
        self.assertIn('needs verification', send('ensure_voice_agent', port=agent_port)['error'])
        self.assertTrue(send('voice_model_status')['unverified'])
        install()
        self.assertEqual(model.read_bytes(), payload)
        bin_dir = base / 'bin'
        bin_dir.mkdir()
        executable = bin_dir / 'llama-server'
        marker = base / 'used-new-llama-path'
        executable.write_text(f'#!/bin/sh\nprintf "%s\\n" "$@" > "{marker}"\nexit 7\n')
        executable.chmod(0o700)
        current = json.loads(config_path.read_text())
        current['agent_runtime_path'] = str(bin_dir)
        config_path.write_text(json.dumps(current))
        self.assertTrue(send('voice_model_status')['llamaAvailable'])
        self.assertFalse(send('ensure_voice_agent', port=agent_port)['success'])
        args = marker.read_text().splitlines()
        self.assertEqual(int(args[args.index('--port') + 1]), chosen['port'])
        marker.unlink()
        with socket.socket() as late_occupant:
            late_occupant.bind(('127.0.0.1', chosen['port']))
            late_occupant.listen()
            self.assertFalse(send('ensure_voice_agent', port=agent_port)['success'])
            args = marker.read_text().splitlines()
            self.assertNotIn(int(args[args.index('--port') + 1]), (chosen['port'], agent_port))
        self.assertFalse(send('restore_voice_model')['selected'])
        self.assertEqual(json.loads(config_path.read_text())['agent_local_llm'], previous)

    def test_voice_helper_update_refreshes_llama_search_path(self):
        config_path = self.directory / 'native/config.json'
        previous = json.loads(config_path.read_text())
        bin_dir = self.directory / 'new-bin'
        bin_dir.mkdir()
        llama = bin_dir / 'llama-server'
        llama.touch(mode=0o700)
        subprocess.run([sys.executable, str(ROOT / 'native/install_host.py'), '--voice-agent', '--extension-id', EXTENSION,
                        '--install-dir', str(self.directory / 'native'), '--user-data-dir', str(self.directory / 'browser')],
                       env={**os.environ, 'PATH': str(bin_dir)}, check=True, stdout=subprocess.DEVNULL)
        current = json.loads(config_path.read_text())
        self.assertEqual(current['runtime_path'], previous['runtime_path'])
        status = self.request({'action': 'voice_model_status'}, home=self.directory)
        self.assertTrue(status['llamaAvailable'], status)

    def test_download_does_not_certify_a_path_replaced_during_hashing(self):
        spec = importlib.util.spec_from_file_location('download', ROOT / 'native/download_voice_model.py')
        downloader = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(downloader)
        model = self.directory / 'model.gguf'
        model.write_bytes(b'valid')
        replacement = self.directory / 'replacement'
        replacement.write_bytes(b'other')
        info = model.stat()
        os.utime(replacement, ns=(info.st_atime_ns, info.st_mtime_ns))
        original_digest = hashlib.file_digest

        def swap_after_hash(stream, algorithm):
            digest = original_digest(stream, algorithm)
            replacement.replace(model)
            return digest

        with patch.object(downloader, 'MODEL_SHA256', hashlib.sha256(b'valid').hexdigest()):
            with patch.object(hashlib, 'file_digest', swap_after_hash):
                with self.assertRaisesRegex(ValueError, 'failed SHA-256'):
                    downloader.download_model(model)

    def test_router_only_install_preserves_parser_and_adds_this_extension(self):
        config_path = self.directory / 'native/config.json'
        previous = json.loads(config_path.read_text())
        previous['python_path'] = '/custom/parser/python'
        previous['runtime_path'] = '/custom/parser/bin'
        config_path.write_text(json.dumps(previous))
        another = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
        subprocess.run([sys.executable, str(ROOT / 'native/install_host.py'), '--router-only', '--extension-id', another,
                        '--install-dir', str(self.directory / 'native'), '--user-data-dir', str(self.directory / 'browser')], check=True, stdout=subprocess.DEVNULL)
        current = json.loads(config_path.read_text())
        for key in ['server_path', 'port', 'python_path', 'runtime_path', 'state_dir']:
            self.assertEqual(current[key], previous[key], key)
        self.assertEqual(set(current['allowed_origins']), {f'chrome-extension://{EXTENSION}/', f'chrome-extension://{another}/'})
        self.assertTrue((self.directory / 'native/router_autostart.py').is_file())

    def test_prefers_server_virtual_environment(self):
        venv = self.directory / '.venv'
        subprocess.run([sys.executable, '-m', 'venv', '--without-pip', str(venv)], check=True)
        self.server.write_text('import sys\nfrom pathlib import Path\nPath(__file__).with_name("prefix.txt").write_text(sys.prefix)\n' + self.server.read_text())
        answer = self.request()
        self.assertTrue(answer['success'], answer)
        self.assertEqual((self.directory / 'prefix.txt').read_text(), str(venv))

    def test_restart_after_server_stops(self):
        first = self.request()
        os.kill(first['pid'], signal.SIGTERM)
        deadline = time.monotonic() + 2
        while host.is_ready(self.port) and time.monotonic() < deadline:
            time.sleep(0.05)
        second = self.request()
        self.assertTrue(second['success'], second)
        self.assertTrue(second['started'])
        self.assertNotEqual(first['pid'], second['pid'])

    def test_occupied_port_does_not_start_another_server(self):
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', self.port))
            sock.listen()
            result = self.request()
        self.assertFalse(result['success'])
        self.assertIn('occupied', result['error'])
        self.assertFalse((self.directory / 'starts.log').exists())

    def test_missing_or_crashing_server_reports_log(self):
        self.server.unlink()
        self.assertIn('not found', self.request()['error'])
        self.server.write_text('raise RuntimeError("test startup failure")\n')
        self.assertIn('exited', self.request()['error'])
        self.assertIn('test startup failure', (self.directory / 'state/server.log').read_text())

    def test_protocol_rejects_bad_frames_and_handles_unicode(self):
        for frame in [b'x', struct.pack('=I', 65537), struct.pack('=I', 5) + b'{}', struct.pack('=I', 1) + b'x']:
            with self.assertRaises(ValueError):
                host.read_message(io.BytesIO(frame))
        data = io.BytesIO()
        host.write_message(data, {'error': '日本語'})
        self.assertEqual(host.read_message(io.BytesIO(data.getvalue())), {'error': '日本語'})

    def test_windows_msvcrt_file_lock_and_close_before_replace(self):
        import types
        spec = importlib.util.spec_from_file_location('download_win', ROOT / 'native/download_voice_model.py')
        downloader = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(downloader)

        calls = []
        attempts = {'count': 0}

        def fake_locking(fd, mode, nbytes):
            calls.append((mode, nbytes))
            if mode == 1:  # LK_NBLCK
                attempts['count'] += 1
                if attempts['count'] == 1:
                    raise OSError('busy')

        fake_msvcrt = types.SimpleNamespace(LK_NBLCK=1, LK_UNLCK=2, locking=fake_locking)
        lock_file = self.directory / 'win.lock'
        with patch.object(downloader, 'fcntl', None), patch.object(downloader, 'msvcrt', fake_msvcrt):
            with lock_file.open('a+b') as fh:
                with self.assertRaises(BlockingIOError):
                    downloader.acquire_file_lock(fh, blocking=False)
                downloader.acquire_file_lock(fh, blocking=True)
                downloader.release_file_lock(fh)
        self.assertEqual(calls, [(1, 1), (1, 1), (2, 1)])

        # Verify verify_or_download closes partial file before calling replace (required on Windows)
        payload = b'win-gguf-payload'
        digest = hashlib.sha256(payload).hexdigest()
        (self.directory / 'linguaplay-q4_k_m.gguf.part1').write_bytes(payload)
        dest = self.directory / 'final.gguf'
        partial = self.directory / '.final.gguf.partial'
        open_handles = []
        real_fdopen = os.fdopen

        def tracking_fdopen(*args, **kwargs):
            fh = real_fdopen(*args, **kwargs)
            open_handles.append(fh)
            return fh

        replace_closed_state = []
        real_replace = Path.replace

        def checked_replace(path_self, target):
            replace_closed_state.append(all(h.closed for h in open_handles))
            return real_replace(path_self, target)

        with patch.object(downloader, 'RELEASE', self.directory.as_uri()), \
             patch.object(downloader, 'PARTS', (('part1', len(payload), digest),)), \
             patch.object(downloader, 'MODEL_SHA256', digest), \
             patch.object(os, 'fdopen', tracking_fdopen), \
             patch.object(Path, 'replace', checked_replace):
            identity = downloader.verify_or_download(dest, partial, replace_invalid=True)
        self.assertEqual(replace_closed_state, [True], 'Partial file must be closed before replace() for Windows')
        self.assertEqual(dest.read_bytes(), payload)
        self.assertEqual(identity, downloader.file_identity(dest.stat()))


if __name__ == '__main__':
    unittest.main()
