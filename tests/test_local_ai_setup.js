'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync} = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const os = require('node:os');
const {spawn, spawnSync} = require('node:child_process');
const {dom, flush} = require('./perf/lib/fakes');
const {
  LOCAL_AI_SETUP_FILES,
  RUN_COMMAND,
  WINDOWS_RUN_COMMAND,
  buildLocalAiLinuxSetup,
  buildLocalAiWindowsSetup,
  mountLocalAiSetup,
} = require('../js/local-ai-setup');

const root = path.resolve(__dirname, '..');
const extensionId = 'abcdefghijklmnopabcdefghijklmnop';

function fixture(config = {}) {
  const d = dom();
  const ids = [
    'voice-model-setup-download',
    'voice-model-refresh',
    'voice-model-setup-instruction',
    'voice-model-setup-lead',
    'voice-model-setup-cmd',
    'voice-model-setup-note',
    'voice-model-copy-cmd',
    'voice-model-status',
  ];
  for (const id of ids) {
    const el = d.document.createElement('div');
    el.id = id;
    el.hidden = id !== 'voice-model-status';
    d.document.body.appendChild(el);
  }
  const blobs = [];
  const copied = [];
  let refreshed = 0;
  d.document.addEventListener('linguaplay:refresh-voice-model', () => { refreshed++; });
  const env = {
    ...d,
    ...d.clock,
    chrome: {
      runtime: {
        id: extensionId,
        getURL: name => 'chrome-extension://fixture/' + name,
        getPlatformInfo: async () => ({os: config.os || 'linux'}),
      },
    },
    URL: class extends URL {
      static createObjectURL(blob) { blobs.push(blob); return 'blob:local-ai-setup'; }
      static revokeObjectURL() {}
    },
    Blob,
    navigator: {
      clipboard: {
        writeText: async text => { copied.push(text); },
      },
    },
    fetch: async url => ({
      ok: true,
      text: async () => readFileSync(path.join(root, 'native', url.split('/native/')[1]), 'utf8'),
    }),
  };
  return {
    ...d,
    env,
    blobs,
    copied,
    get refreshed() { return refreshed; },
    click: async id => { d.elements.get(id).click(); await flush(); },
  };
}

test('Settings exposes 1-click Linux local AI setup download, copy command, and status refresh', async () => {
  const h = fixture({os: 'linux'});
  await mountLocalAiSetup(h.env);
  assert.equal(h.elements.get('voice-model-setup-download').hidden, false);
  assert.equal(h.elements.get('voice-model-refresh').hidden, false);

  await h.click('voice-model-setup-download');
  assert.equal(h.blobs.length, 1);
  const script = await h.blobs[0].text();
  assert.ok(script.startsWith('#!/usr/bin/env bash'));
  assert.match(script, /setup_local_ai\.py/);
  assert.equal(h.elements.get('voice-model-setup-instruction').hidden, false);
  assert.match(h.elements.get('voice-model-status').textContent, /1-click setup script downloaded/);

  await h.click('voice-model-copy-cmd');
  assert.deepEqual(h.copied, [RUN_COMMAND]);
  assert.equal(h.elements.get('voice-model-copy-cmd').textContent, 'Copied!');

  await h.click('voice-model-refresh');
  assert.equal(h.refreshed, 1);
});

test('1-click setup controls stay hidden on unsupported platforms like macOS', async () => {
  const h = fixture({os: 'mac'});
  await mountLocalAiSetup(h.env);
  assert.equal(h.elements.get('voice-model-setup-download').hidden, true);
  assert.equal(h.elements.get('voice-model-refresh').hidden, true);
});

test('Settings exposes 1-click Windows .cmd setup download, copy command, and valid embedded payload', async () => {
  const h = fixture({os: 'win'});
  await mountLocalAiSetup(h.env);
  assert.equal(h.elements.get('voice-model-setup-download').hidden, false);
  assert.equal(h.elements.get('voice-model-refresh').hidden, false);
  assert.equal(h.elements.get('voice-model-setup-cmd').textContent, WINDOWS_RUN_COMMAND);
  assert.match(h.elements.get('voice-model-setup-lead').textContent, /langplay-local-ai-setup\.cmd/);
  assert.match(h.elements.get('voice-model-setup-note').textContent, /%LOCALAPPDATA%\\LinguaPlay/);

  await h.click('voice-model-setup-download');
  assert.equal(h.blobs.length, 1);
  const script = await h.blobs[0].text();
  assert.ok(script.startsWith('@echo off\r\n'));
  assert.ok(script.includes('\r\n# LANGPLAY_PS_START\r\n'));
  assert.ok(script.includes('Ensure-UvPython'));
  assert.ok(script.includes("PYTHONUTF8 = '1'"));

  // Every line in the .cmd must stay well under cmd.exe's 8191-char limit
  for (const line of script.split('\r\n')) {
    assert.ok(line.length < 512, `Line too long for cmd.exe (${line.length} chars)`);
  }

  // Round-trip both extraction steps exactly as the .cmd wrapper and PowerShell do
  const psMarker = '\n# LANGPLAY_PS_START';
  const psIdx = script.indexOf(psMarker);
  assert.ok(psIdx > 0);
  const psBody = script.slice(psIdx + 1);
  assert.ok(psBody.startsWith('# LANGPLAY_PS_START\r\n$ErrorActionPreference'));
  assert.equal(psBody.indexOf('\n# LANGPLAY_PS_START'), -1, 'PS marker must occur only once');

  const bTag = '\n# LANGPLAY_PAYLOAD_BEGIN';
  const eTag = '\n# LANGPLAY_PAYLOAD_END';
  const bIdx = psBody.indexOf(bTag);
  const eIdx = psBody.indexOf(eTag);
  assert.ok(bIdx > 0 && eIdx > bIdx);
  const b64 = psBody.slice(bIdx + bTag.length, eIdx).replace(/\s+/g, '');
  const decoded = JSON.parse(Buffer.from(b64, 'base64').toString('utf8'));
  assert.equal(decoded.extensionId, extensionId);
  assert.deepEqual(Object.keys(decoded.files).sort(), [...LOCAL_AI_SETUP_FILES].sort());
  for (const name of LOCAL_AI_SETUP_FILES) {
    assert.equal(decoded.files[name], readFileSync(path.join(root, 'native', name), 'utf8'));
  }

  assert.equal(h.elements.get('voice-model-setup-instruction').hidden, false);
  assert.match(h.elements.get('voice-model-status').textContent, /langplay-local-ai-setup\.cmd/);

  await h.click('voice-model-copy-cmd');
  assert.deepEqual(h.copied, [WINDOWS_RUN_COMMAND]);
  assert.equal(h.elements.get('voice-model-copy-cmd').textContent, 'Copied!');

  await h.click('voice-model-refresh');
  assert.equal(h.refreshed, 1);
});

test('Windows setup helpers select win zip assets, deploy MSVC runtime DLLs, verify --version, and register HKCU native hosts', async () => {
  const work = mkdtempSync(path.join(os.tmpdir(), 'langplay-win-setup-test-'));
  let server;
  try {
    // Create a real Windows llama.cpp .zip fixture containing llama-server.exe (without MSVC DLLs)
    const zipPath = path.join(work, 'llama-b13071-bin-win-cpu-x64.zip');
    const wheelPath = path.join(work, 'msvc_runtime-14.51-cp312-cp312-win_amd64.whl');
    const makeZips = spawnSync('python3', [
      '-c',
      `import zipfile, sys
with zipfile.ZipFile(sys.argv[1], 'w') as zf:
    zf.writestr('llama-b13071/llama-server.exe', b'MZ-fake-pe')
    zf.writestr('llama-b13071/llama.dll', b'MZ-fake-dll')
with zipfile.ZipFile(sys.argv[2], 'w') as zf:
    zf.writestr('msvc_runtime-14.51.data/data/Scripts/vcruntime140.dll', b'MZ-vcruntime140')
    zf.writestr('msvc_runtime-14.51.data/data/Scripts/vcruntime140_1.dll', b'MZ-vcruntime140_1')
    zf.writestr('msvc_runtime-14.51.data/data/Scripts/msvcp140.dll', b'MZ-msvcp140')`,
      zipPath,
      wheelPath,
    ], {encoding: 'utf8'});
    assert.equal(makeZips.status, 0, makeZips.stderr);
    const zipBytes = readFileSync(zipPath);
    const wheelBytes = readFileSync(wheelPath);

    const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
    const assetName = `llama-b13071-bin-win-cpu-${arch}.zip`;
    const wheelName = arch === 'arm64'
      ? 'msvc_runtime-14.51-cp312-cp312-win_arm64.whl'
      : 'msvc_runtime-14.51-cp312-cp312-win_amd64.whl';
    server = http.createServer((req, res) => {
      if (req.url === '/releases') {
        res.writeHead(200, {'Content-Type': 'application/json'});
        res.end(JSON.stringify([
          {tag_name: 'v1.1.1', assets: []},
          {
            tag_name: 'b13071',
            assets: [
              {name: `cudart-llama-bin-win-cuda-13.5-${arch}.zip`, browser_download_url: `http://127.0.0.1:${server.address().port}/wrong.zip`},
              {name: assetName, browser_download_url: `http://127.0.0.1:${server.address().port}/${assetName}`},
              {name: `llama-b13071-bin-win-vulkan-${arch}.zip`, browser_download_url: `http://127.0.0.1:${server.address().port}/vulkan.zip`},
            ],
          },
        ]));
        return;
      }
      if (req.url === `/${assetName}`) {
        res.writeHead(200, {'Content-Type': 'application/zip'});
        res.end(zipBytes);
        return;
      }
      if (req.url === '/pypi/msvc-runtime/json') {
        res.writeHead(200, {'Content-Type': 'application/json'});
        res.end(JSON.stringify({
          urls: [{filename: wheelName, url: `http://127.0.0.1:${server.address().port}/${wheelName}`}],
        }));
        return;
      }
      if (req.url === `/${wheelName}`) {
        res.writeHead(200, {'Content-Type': 'application/zip'});
        res.end(wheelBytes);
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;

    const pyCheck = await new Promise((resolve, reject) => {
      const child = spawn('python3', [
        '-c',
        `import json, subprocess, sys, types
from pathlib import Path
from unittest.mock import patch

root = Path(sys.argv[1])
work = Path(sys.argv[2])
port = int(sys.argv[3])
ext_id = sys.argv[4]
sys.path.insert(0, str(root / 'native'))

import setup_local_ai
import install_host

# 1. Verify Windows asset selection (CPU + Vulkan + arm64) and packages
releases = [
    {'tag_name': 'v1.1.1', 'assets': []},
    {'tag_name': 'b13071', 'assets': [
        {'name': 'cudart-llama-bin-win-cuda-13.5-x64.zip', 'browser_download_url': 'https://example.test/cudart.zip'},
        {'name': 'llama-b13071-bin-win-cpu-x64.zip', 'browser_download_url': 'https://example.test/cpu-x64.zip'},
        {'name': 'llama-b13071-bin-win-vulkan-x64.zip', 'browser_download_url': 'https://example.test/vulkan-x64.zip'},
        {'name': 'llama-b13071-bin-win-cpu-arm64.zip', 'browser_download_url': 'https://example.test/cpu-arm64.zip'},
    ]},
]
assert setup_local_ai.pick_llama_asset(releases, 'x64', target_os='win32')[0] == 'llama-b13071-bin-win-cpu-x64.zip'
assert setup_local_ai.pick_llama_asset(releases, 'x64', vulkan=True, target_os='win32')[0] == 'llama-b13071-bin-win-vulkan-x64.zip'
assert setup_local_ai.pick_llama_asset(releases, 'arm64', target_os='win32')[0] == 'llama-b13071-bin-win-cpu-arm64.zip'
assert 'sounddevice' in setup_local_ai.audio_packages_for_os('win32')
assert 'sounddevice' not in setup_local_ai.audio_packages_for_os('linux')
assert setup_local_ai.uv_release_url('x86_64', target_os='win32').endswith('uv-x86_64-pc-windows-msvc.zip')
assert setup_local_ai._venv_python_path(work / 'venv', target_os='win32') == work / 'venv' / 'Scripts' / 'python.exe'

# 2. Verify Windows llama-server.exe zip download, app-local MSVC runtime DLLs, and --version probe
version_calls = []
def fake_run(cmd, **kwargs):
    version_calls.append((cmd, kwargs.get('env', {}).get('PATH', '')))
    return subprocess.CompletedProcess(cmd, 0, stdout='version: b13071\\n', stderr='')

with patch.object(setup_local_ai.subprocess, 'run', side_effect=fake_run):
    llama_bin = setup_local_ai.ensure_llama_server(
        work / 'llama-bin',
        api_url=f'http://127.0.0.1:{port}/releases',
        msvc_api_url=f'http://127.0.0.1:{port}/pypi/msvc-runtime/json',
        target_os='win32',
        verify=True,
    )
assert llama_bin.name == 'llama-server.exe', llama_bin
assert llama_bin.read_bytes() == b'MZ-fake-pe'
for dll in ('vcruntime140.dll', 'vcruntime140_1.dll', 'msvcp140.dll'):
    assert (llama_bin.parent / dll).is_file(), f'Missing app-local MSVC DLL: {dll}'
assert len(version_calls) == 1 and version_calls[0][0] == [str(llama_bin), '--version']
assert str(llama_bin.parent) in version_calls[0][1]

# 2b. Verify verify_llama_server fails loudly if llama-server.exe --version returns non-zero (e.g. missing DLL)
with patch.object(
    setup_local_ai.subprocess, 'run',
    return_value=subprocess.CompletedProcess([str(llama_bin), '--version'], 0xC0000135, stdout='', stderr=''),
):
    try:
        setup_local_ai.verify_llama_server(llama_bin, target_os='win32')
        raise AssertionError('verify_llama_server should fail on non-zero exit code')
    except RuntimeError as exc:
        assert 'MSVC runtime' in str(exc), str(exc)

# 3. Verify install_host.py Windows path with non-ASCII profile path: chcp 65001 + %~dp0 + manifest + 4 HKCU keys
reg_entries = {}
class _FakeKey:
    def __init__(self, subkey): self.subkey = subkey
    def __enter__(self): return self
    def __exit__(self, *_): pass
fake_winreg = types.SimpleNamespace(
    HKEY_CURRENT_USER='HKCU',
    KEY_SET_VALUE=2,
    REG_SZ=1,
    CreateKeyEx=lambda root_key, subkey, reserved, access: _FakeKey((root_key, subkey)),
    SetValueEx=lambda key, name, reserved, rtype, value: reg_entries.__setitem__(key.subkey, (name, rtype, value)),
)
install_dir = work / 'Users' / 'José 太郎' / 'native'
state_dir = work / 'Users' / 'José 太郎' / 'state'
fake_model = work / 'linguaplay-q4_k_m.gguf'
fake_model.write_bytes(b'gguf-fixture')

with patch.object(install_host.sys, 'platform', 'win32'), patch.dict(sys.modules, {'winreg': fake_winreg}):
    install_host.main([
        '--voice-agent',
        '--extension-id', ext_id,
        '--agent-local-model', str(fake_model),
        '--agent-llama-server', str(llama_bin),
        '--agent-no-audio',
        '--install-dir', str(install_dir),
        '--state-dir', str(state_dir),
    ])

cmd_wrapper = install_dir / 'launch-server.cmd'
assert cmd_wrapper.is_file()
cmd_bytes = cmd_wrapper.read_bytes()
assert cmd_bytes.startswith(b'@echo off\\r\\nchcp 65001 >nul 2>&1\\r\\n')
cmd_text = cmd_bytes.decode('utf-8')
assert '"%~dp0native_host.py" %*' in cmd_text

manifest_path = install_dir / 'com.linguaplay.server.json'
manifest = json.loads(manifest_path.read_text(encoding='utf-8'))
assert manifest['path'] == str(cmd_wrapper)
assert manifest['allowed_origins'] == [f'chrome-extension://{ext_id}/']
assert len(reg_entries) == 4
for subkey in install_host.WINDOWS_REGISTRY_KEYS:
    assert reg_entries[('HKCU', subkey)] == ('', 1, str(manifest_path))
print('WINDOWS_SETUP_OK')`,
        root,
        work,
        String(port),
        extensionId,
      ], {stdio: ['ignore', 'pipe', 'pipe']});
      let stdout = '', stderr = '';
      child.stdout.on('data', chunk => { stdout += chunk; });
      child.stderr.on('data', chunk => { stderr += chunk; });
      child.on('error', reject);
      child.on('close', status => resolve({status, stdout, stderr}));
    });
    assert.equal(pyCheck.status, 0, pyCheck.stdout + pyCheck.stderr);
    assert.match(pyCheck.stdout, /WINDOWS_SETUP_OK/);
  } finally {
    if (server) server.close();
    rmSync(work, {recursive: true, force: true});
  }
});

test('generated 1-click bash script downloads prebuilt llama-server archive and registers helper in isolated HOME', async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'langplay-local-ai-test-'));
  let server;
  try {
    // Build a tiny real .tar.gz containing a fake llama-server executable
    const staging = path.join(home, 'tar-src');
    mkdirSync(path.join(staging, 'llama-b9999'), {recursive: true});
    writeFileSync(path.join(staging, 'llama-b9999', 'llama-server'), '#!/bin/sh\necho "llama-server ok"\n', {mode: 0o755});
    const tarPath = path.join(home, 'llama-b9999-bin-ubuntu-x64.tar.gz');
    const tarBuild = spawnSync('tar', ['-czf', tarPath, '-C', staging, 'llama-b9999'], {encoding: 'utf8'});
    assert.equal(tarBuild.status, 0, tarBuild.stderr);
    const tarBytes = readFileSync(tarPath);

    const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
    const assetName = `llama-b9999-bin-ubuntu-${arch}.tar.gz`;
    server = http.createServer((req, res) => {
      if (req.url === '/releases') {
        res.writeHead(200, {'Content-Type': 'application/json'});
        res.end(JSON.stringify([
          {tag_name: 'v1.1.1', assets: []}, // source-only tag must be skipped
          {
            tag_name: 'b9999',
            assets: [
              {name: `cudart-llama-b9999-bin-ubuntu-cuda-12.8-${arch}.tar.gz`, browser_download_url: `http://127.0.0.1:${port}/wrong`},
              {name: assetName, browser_download_url: `http://127.0.0.1:${port}/asset.tar.gz`},
            ],
          },
        ]));
        return;
      }
      if (req.url === '/asset.tar.gz') {
        res.writeHead(200, {'Content-Type': 'application/gzip'});
        res.end(tarBytes);
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;

    const fakeModel = path.join(home, 'dummy-v6.gguf');
    writeFileSync(fakeModel, 'gguf-fixture');

    const sources = Object.fromEntries(LOCAL_AI_SETUP_FILES.map(name => [name, readFileSync(path.join(root, 'native', name), 'utf8')]));
    const scriptPath = path.join(home, 'langplay-local-ai-setup.sh');
    writeFileSync(scriptPath, buildLocalAiLinuxSetup(extensionId, sources), {mode: 0o700});

    const result = await new Promise((resolve, reject) => {
      const child = spawn(
        '/bin/bash',
        [
          scriptPath,
          '--no-audio',
          '--skip-model-download',
          '--local-model', fakeModel,
          '--llama-releases-api', `http://127.0.0.1:${port}/releases`,
        ],
        {
          env: {...process.env, HOME: home, PATH: '/usr/bin:/bin'},
          stdio: ['ignore', 'pipe', 'pipe'],
        }
      );
      let stdout = '', stderr = '';
      child.stdout.on('data', chunk => { stdout += chunk; });
      child.stderr.on('data', chunk => { stderr += chunk; });
      child.on('error', reject);
      child.on('close', status => resolve({status, stdout, stderr}));
    });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /LinguaPlay local AI \(v6\) setup is complete!/);

    const installedLlama = path.join(home, '.local/share/linguaplay/llama-bin/llama-b9999/llama-server');
    assert.ok(existsSync(installedLlama), 'Prebuilt llama-server must be extracted into ~/.local/share/linguaplay/llama-bin');

    const configPath = path.join(home, '.local/share/linguaplay/native/config.json');
    const config = JSON.parse(readFileSync(configPath, 'utf8'));
    assert.deepEqual(config.allowed_origins, [`chrome-extension://${extensionId}/`]);
    assert.equal(config.agent_no_audio, true);
    assert.equal(config.agent_local_llm.model, fakeModel);
    assert.equal(config.agent_local_llm.executable, installedLlama);

    const manifest = JSON.parse(readFileSync(path.join(home, '.config/chromium/NativeMessagingHosts/com.linguaplay.server.json'), 'utf8'));
    assert.deepEqual(manifest.allowed_origins, [`chrome-extension://${extensionId}/`]);

    // Verify native host responds cleanly to voice_model_status and finds the newly installed llama-server
    const reqBody = Buffer.from(JSON.stringify({action: 'voice_model_status'}));
    const header = Buffer.alloc(4);
    if (os.endianness() === 'LE') header.writeUInt32LE(reqBody.length); else header.writeUInt32BE(reqBody.length);
    const hostReply = spawnSync(manifest.path, [`chrome-extension://${extensionId}/`], {
      input: Buffer.concat([header, reqBody]),
      env: {...process.env, HOME: home, PATH: '/usr/bin:/bin'},
      timeout: 15000,
    });
    assert.equal(hostReply.status, 0, hostReply.stderr.toString());
    const status = JSON.parse(hostReply.stdout.subarray(4).toString());
    assert.equal(status.success, true);
    assert.equal(status.llamaAvailable, true);
  } finally {
    if (server) server.close();
    rmSync(home, {recursive: true, force: true});
  }
});

test('setup_local_ai rejects unsafe archive paths (ZipSlip)', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'langplay-zipslip-'));
  try {
    const check = spawnSync('python3', [
      '-c',
      `
import importlib.util, io, tarfile, pathlib, sys
spec = importlib.util.spec_from_file_location('setup_local_ai', sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
arc = pathlib.Path(sys.argv[2]) / 'evil.tar.gz'
with tarfile.open(arc, 'w:gz') as tf:
    info = tarfile.TarInfo('../escape.txt')
    data = b'nope'
    info.size = len(data)
    tf.addfile(info, io.BytesIO(data))
try:
    mod.safe_extract_archive(arc, pathlib.Path(sys.argv[2]) / 'out')
    sys.exit('Expected ValueError')
except ValueError as e:
    assert 'Unsafe archive path' in str(e), str(e)
`,
      path.join(root, 'native/setup_local_ai.py'),
      tmp,
    ], {encoding: 'utf8'});
    assert.equal(check.status, 0, check.stdout + check.stderr);
  } finally {
    rmSync(tmp, {recursive: true, force: true});
  }
});

test('default audio setup falls back to user-local uv bootstrap when system python3-venv is missing', async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'langplay-uv-fallback-'));
  let server;
  try {
    // 1. Fake system python that fails `-m venv` like fresh Ubuntu without python3-venv
    const brokenPy = path.join(home, 'broken-python3');
    writeFileSync(brokenPy, `#!/bin/sh
echo "The virtual environment was not created successfully because ensurepip is not available." >&2
exit 1
`, {mode: 0o755});

    // 2. Fake llama-server executable
    const fakeLlama = path.join(home, 'llama-server');
    writeFileSync(fakeLlama, '#!/bin/sh\necho ok\n', {mode: 0o755});

    // 3. Fake uv binary packaged as a real .tar.gz
    const uvStage = path.join(home, 'uv-src');
    mkdirSync(path.join(uvStage, 'uv-pkg'), {recursive: true});
    writeFileSync(path.join(uvStage, 'uv-pkg', 'uv'), `#!/usr/bin/env python3
import pathlib, sys
args = sys.argv[1:]
if args[:1] == ['venv']:
    venv_dir = pathlib.Path(args[-1])
    bin_dir = venv_dir / 'bin'
    bin_dir.mkdir(parents=True, exist_ok=True)
    py = bin_dir / 'python'
    py.write_text("""#!/usr/bin/env python3
import pathlib, sys
args = sys.argv[1:]
if args[:2] == ['-m', 'piper.download_voices']:
    out = pathlib.Path(args[args.index('--data-dir') + 1])
    voice = args[-1]
    out.mkdir(parents=True, exist_ok=True)
    (out / f'{voice}.onnx').write_bytes(b'onnx')
    (out / f'{voice}.onnx.json').write_text('{}')
    sys.exit(0)
if args[:1] == ['-c']:
    sys.exit(0)
sys.exit(0)
""", encoding='utf-8')
    py.chmod(0o755)
    sys.exit(0)
if args[:2] == ['pip', 'install']:
    marker = pathlib.Path(args[args.index('--python') + 1]).parent.parent / 'uv-installed.txt'
    marker.write_text(' '.join(args), encoding='utf-8')
    sys.exit(0)
sys.exit(1)
`, {mode: 0o755});
    const uvTarPath = path.join(home, 'uv.tar.gz');
    const uvTarBuild = spawnSync('tar', ['-czf', uvTarPath, '-C', uvStage, 'uv-pkg'], {encoding: 'utf8'});
    assert.equal(uvTarBuild.status, 0, uvTarBuild.stderr);
    const uvTarBytes = readFileSync(uvTarPath);

    // 4. Local HTTP server serving uv.tar.gz and silero_vad.onnx (>100KB)
    const fakeSilero = Buffer.alloc(120_000, 0x42);
    server = http.createServer((req, res) => {
      if (req.url === '/uv.tar.gz') {
        res.writeHead(200, {'Content-Type': 'application/gzip'});
        res.end(uvTarBytes);
        return;
      }
      if (req.url === '/silero_vad.onnx') {
        res.writeHead(200, {'Content-Type': 'application/octet-stream'});
        res.end(fakeSilero);
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;

    const fakeModel = path.join(home, 'dummy-v6.gguf');
    writeFileSync(fakeModel, 'gguf-fixture');
    const sources = Object.fromEntries(LOCAL_AI_SETUP_FILES.map(name => [name, readFileSync(path.join(root, 'native', name), 'utf8')]));
    const scriptPath = path.join(home, 'langplay-local-ai-setup.sh');
    writeFileSync(scriptPath, buildLocalAiLinuxSetup(extensionId, sources), {mode: 0o700});

    const result = await new Promise((resolve, reject) => {
      const child = spawn(
        '/bin/bash',
        [
          scriptPath,
          '--python', brokenPy,
          '--llama-server', fakeLlama,
          '--skip-model-download',
          '--local-model', fakeModel,
          '--uv-url', `http://127.0.0.1:${port}/uv.tar.gz`,
          '--silero-url', `http://127.0.0.1:${port}/silero_vad.onnx`,
        ],
        {
          env: {...process.env, HOME: home, PATH: '/usr/bin:/bin'},
          stdio: ['ignore', 'pipe', 'pipe'],
        }
      );
      let stdout = '', stderr = '';
      child.stdout.on('data', chunk => { stdout += chunk; });
      child.stderr.on('data', chunk => { stderr += chunk; });
      child.on('error', reject);
      child.on('close', status => resolve({status, stdout, stderr}));
    });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /falling back to user-local uv bootstrap/);
    assert.ok(existsSync(path.join(home, '.local/share/linguaplay/tools/uv/uv-pkg/uv')));
    assert.ok(existsSync(path.join(home, '.local/share/linguaplay/agent/venv/uv-installed.txt')));
    assert.ok(existsSync(path.join(home, '.local/share/linguaplay/agent/models/silero_vad.onnx')));
    assert.ok(existsSync(path.join(home, '.local/share/linguaplay/agent/models/piper/en_US-lessac-medium.onnx')));
    assert.ok(existsSync(path.join(home, '.local/share/linguaplay/agent/models/piper/ja_JP-hi_fi_captain-medium.onnx')));

    const config = JSON.parse(readFileSync(path.join(home, '.local/share/linguaplay/native/config.json'), 'utf8'));
    assert.equal(config.agent_no_audio, false);
    assert.equal(config.agent_python_path, path.join(home, '.local/share/linguaplay/agent/venv/bin/python'));
    assert.equal(config.agent_models_dir, path.join(home, '.local/share/linguaplay/agent/models'));
  } finally {
    if (server) server.close();
    rmSync(home, {recursive: true, force: true});
  }
});
