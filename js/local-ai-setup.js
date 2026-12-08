(function () {
  'use strict';

  const LOCAL_AI_SETUP_FILES = Object.freeze([
    'native_host.py',
    'install_host.py',
    'router_autostart.py',
    'voice_agent_service.py',
    'download_voice_model.py',
    'voice_model_setup.py',
    'setup_local_ai.py',
  ]);
  const RUN_COMMAND = 'bash ~/Downloads/langplay-local-ai-setup.sh';
  const WINDOWS_RUN_COMMAND = '& "$env:USERPROFILE\\Downloads\\langplay-local-ai-setup.cmd"';

  function encodePayload(extensionId, files, osLabel) {
    if (!/^[a-p]{32}$/.test(extensionId)) {
      throw new Error('Could not identify this extension. Reload Settings and try again.');
    }
    if (!LOCAL_AI_SETUP_FILES.every(name => typeof files?.[name] === 'string' && files[name])) {
      throw new Error(`The ${osLabel} local AI setup files are incomplete. Reload or update the extension.`);
    }
    const bytes = new TextEncoder().encode(JSON.stringify({
      extensionId,
      files: Object.fromEntries(LOCAL_AI_SETUP_FILES.map(name => [name, files[name]])),
    }));
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return btoa(binary);
  }

  function buildLocalAiLinuxSetup(extensionId, files) {
    const payload = encodePayload(extensionId, files, 'Linux');
    return `#!/usr/bin/env bash
# LinguaPlay: 1-click Linux setup for local v6 AI (llama-server + Voice Agent + v6 GGUF).
# Installs into ~/.local/share/linguaplay without administrator access.
# Pass --no-audio for local text AI only (skips mic/TTS packages and voice models).
set -euo pipefail
python3 - "$@" <<'LANGPLAY_LOCAL_SETUP'
import base64, json, pathlib, subprocess, sys, tempfile
payload = json.loads(base64.b64decode('${payload}'))
try:
    with tempfile.TemporaryDirectory(prefix='langplay-local-ai-') as directory:
        for name, source in payload['files'].items():
            pathlib.Path(directory, name).write_text(source, encoding='utf-8')
        cmd = [sys.executable, str(pathlib.Path(directory, 'setup_local_ai.py')), '--extension-id', payload['extensionId'], *sys.argv[1:]]
        subprocess.run(cmd, check=True)
except subprocess.CalledProcessError as error:
    sys.exit(error.returncode or 1)
except Exception as error:
    sys.exit('Setup could not finish: ' + str(error))
LANGPLAY_LOCAL_SETUP
`;
  }

  function buildLocalAiWindowsSetup(extensionId, files) {
    const payload = encodePayload(extensionId, files, 'Windows');
    const wrappedPayload = (payload.match(/.{1,76}/g) || []).join('\r\n');
    const script = [
      '@echo off',
      'setlocal',
      'chcp 65001 >nul 2>&1',
      'set "LANGPLAY_SCRIPT=%~f0"',
      'set "LP_PS1=%TEMP%\\langplay-local-ai-setup-%RANDOM%%RANDOM%.ps1"',
      'powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$s=[IO.File]::ReadAllText($env:LANGPLAY_SCRIPT,[Text.Encoding]::UTF8); $m=[char]10+\'# LANGPLAY_\'+\'PS_START\'; $i=$s.IndexOf($m); if($i -lt 0){Write-Error \'Corrupted LinguaPlay setup file.\'; exit 1}; [IO.File]::WriteAllText($env:LP_PS1,$s.Substring($i+1),(New-Object Text.UTF8Encoding($false)))"',
      'if errorlevel 1 (',
      '  echo Setup could not start PowerShell.',
      '  if not "%LANGPLAY_NO_PAUSE%"=="1" pause',
      '  exit /b 1',
      ')',
      'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%LP_PS1%" %*',
      'set "EC=%ERRORLEVEL%"',
      'del /f /q "%LP_PS1%" >nul 2>&1',
      'if not "%LANGPLAY_NO_PAUSE%"=="1" (',
      '  echo.',
      '  if "%EC%"=="0" (',
      '    echo Press any key to close this window...',
      '  ) else (',
      '    echo Setup failed ^(exit code %EC%^). Press any key to close this window...',
      '  )',
      '  pause >nul',
      ')',
      'exit /b %EC%',
      '# LANGPLAY_PS_START',
      "$ErrorActionPreference = 'Stop'",
      'try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor 3072 -bor 12288 } catch { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 }',
      'function Resolve-Python {',
      "  $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'",
      '  try {',
      '    $pyLauncher = Get-Command py.exe -ErrorAction SilentlyContinue',
      '    if ($pyLauncher) {',
      "      foreach ($ver in @('-3.12', '-3.13', '-3.11', '-3.10', '-3')) {",
      '        try {',
      '          $out = (& $pyLauncher.Source $ver -c "import sys; print(sys.executable) if sys.version_info >= (3, 10) else sys.exit(1)" 2>$null | Select-Object -First 1)',
      '          if ($LASTEXITCODE -eq 0 -and $out -and (Test-Path -LiteralPath $out.Trim())) { return $out.Trim() }',
      '        } catch {}',
      '      }',
      '    }',
      "    foreach ($name in @('python.exe', 'python3.exe')) {",
      '      foreach ($cmd in @(Get-Command $name -All -ErrorAction SilentlyContinue)) {',
      "        if ($cmd.Source -like '*\\WindowsApps\\*') { continue }",
      '        try {',
      '          $out = (& $cmd.Source -c "import sys; print(sys.executable) if sys.version_info >= (3, 10) else sys.exit(1)" 2>$null | Select-Object -First 1)',
      '          if ($LASTEXITCODE -eq 0 -and $out -and (Test-Path -LiteralPath $out.Trim())) { return $out.Trim() }',
      '        } catch {}',
      '      }',
      '    }',
      '    return $null',
      '  } finally { $ErrorActionPreference = $prev }',
      '}',
      'function Ensure-UvPython {',
      "  $localApp = if ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { Join-Path $env:USERPROFILE 'AppData\\Local' }",
      "  $uvDir = Join-Path $localApp 'LinguaPlay\\tools\\uv'",
      "  $uvExe = Get-ChildItem -Path $uvDir -Filter 'uv.exe' -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty FullName",
      '  if (-not $uvExe) {',
      '    $cmdUv = Get-Command uv.exe -ErrorAction SilentlyContinue',
      '    if ($cmdUv) { $uvExe = $cmdUv.Source }',
      '  }',
      '  if (-not $uvExe) {',
      "    $arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64' -or $env:PROCESSOR_ARCHITEW6432 -eq 'ARM64') { 'aarch64' } else { 'x86_64' }",
      '    $uvUrl = "https://github.com/astral-sh/uv/releases/latest/download/uv-$arch-pc-windows-msvc.zip"',
      "    Write-Host '[0/5] Python 3.10+ not found; bootstrapping user-local uv + Python 3.12 (no admin required)...'",
      '    New-Item -ItemType Directory -Force -Path $uvDir | Out-Null',
      "    $uvZip = Join-Path ([IO.Path]::GetTempPath()) ('linguaplay-uv-' + [guid]::NewGuid().ToString('N') + '.zip')",
      '    try {',
      '      Invoke-WebRequest -Uri $uvUrl -OutFile $uvZip -UseBasicParsing',
      '      Expand-Archive -Path $uvZip -DestinationPath $uvDir -Force',
      '    } finally {',
      '      Remove-Item -LiteralPath $uvZip -Force -ErrorAction SilentlyContinue',
      '    }',
      "    $uvExe = Get-ChildItem -Path $uvDir -Filter 'uv.exe' -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty FullName",
      "    if (-not $uvExe) { throw 'Downloaded uv archive did not contain uv.exe.' }",
      '  }',
      "  $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'",
      '  try {',
      '    $found = (& $uvExe python find 3.12 2>$null | Select-Object -First 1)',
      '    if ($LASTEXITCODE -ne 0 -or -not $found -or -not (Test-Path -LiteralPath $found.Trim())) {',
      '      & $uvExe python install 3.12',
      "      if ($LASTEXITCODE -ne 0) { throw 'uv failed to install Python 3.12.' }",
      '      $found = (& $uvExe python find 3.12 | Select-Object -First 1)',
      '    }',
      '  } finally { $ErrorActionPreference = $prev }',
      "  if (-not $found -or -not (Test-Path -LiteralPath $found.Trim())) { throw 'Could not locate uv-managed Python 3.12.' }",
      '  return $found.Trim()',
      '}',
      '$scriptText = [IO.File]::ReadAllText($MyInvocation.MyCommand.Path, [Text.Encoding]::UTF8)',
      "$bTag = [char]10 + '# LANGPLAY_' + 'PAYLOAD_BEGIN'",
      "$eTag = [char]10 + '# LANGPLAY_' + 'PAYLOAD_END'",
      '$bIdx = $scriptText.IndexOf($bTag)',
      '$eIdx = $scriptText.IndexOf($eTag)',
      "if ($bIdx -lt 0 -or $eIdx -le $bIdx) { throw 'Embedded LinguaPlay payload is missing or corrupted.' }",
      "$b64 = ($scriptText.Substring($bIdx + $bTag.Length, $eIdx - ($bIdx + $bTag.Length)) -replace '\\s+', '')",
      '$payload = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($b64)) | ConvertFrom-Json',
      "$tmpDir = Join-Path ([IO.Path]::GetTempPath()) ('langplay-local-ai-' + [guid]::NewGuid().ToString('N'))",
      'New-Item -ItemType Directory -Force -Path $tmpDir | Out-Null',
      'try {',
      '  $utf8 = New-Object Text.UTF8Encoding($false)',
      '  foreach ($prop in $payload.files.PSObject.Properties) {',
      '    [IO.File]::WriteAllText((Join-Path $tmpDir $prop.Name), [string]$prop.Value, $utf8)',
      '  }',
      '  $pythonExe = Resolve-Python',
      '  if (-not $pythonExe) { $pythonExe = Ensure-UvPython }',
      "  $env:PYTHONUTF8 = '1'",
      "  $env:PYTHONIOENCODING = 'utf-8'",
      "  $ErrorActionPreference = 'Continue'",
      "  & $pythonExe (Join-Path $tmpDir 'setup_local_ai.py') '--extension-id' ([string]$payload.extensionId) @args",
      '  exit $LASTEXITCODE',
      '} finally {',
      '  Remove-Item -LiteralPath $tmpDir -Recurse -Force -ErrorAction SilentlyContinue',
      '}',
      '# LANGPLAY_PAYLOAD_BEGIN',
      wrappedPayload,
      '# LANGPLAY_PAYLOAD_END',
      '',
    ];
    return script.join('\r\n');
  }

  async function mountLocalAiSetup({document, chrome, fetch, URL, Blob, navigator, setTimeout, clearTimeout}) {
    const download = document.getElementById('voice-model-setup-download');
    const refresh = document.getElementById('voice-model-refresh');
    const instruction = document.getElementById('voice-model-setup-instruction');
    const instructionLead = document.getElementById('voice-model-setup-lead');
    const instructionCmd = document.getElementById('voice-model-setup-cmd');
    const instructionNote = document.getElementById('voice-model-setup-note');
    const copyBtn = document.getElementById('voice-model-copy-cmd');
    const status = document.getElementById('voice-model-status');
    if (!download) return;
    const platform = await chrome.runtime.getPlatformInfo();
    const isWindows = platform?.os === 'win';
    const isLinux = platform?.os === 'linux';
    if (!isLinux && !isWindows) return;

    const runCommand = isWindows ? WINDOWS_RUN_COMMAND : RUN_COMMAND;
    const fileName = isWindows ? 'langplay-local-ai-setup.cmd' : 'langplay-local-ai-setup.sh';
    const mimeType = isWindows ? 'text/plain;charset=utf-8' : 'text/x-shellscript';
    if (instructionLead) {
      instructionLead.textContent = isWindows
        ? 'Double-click langplay-local-ai-setup.cmd in Downloads (or run it once in PowerShell — no administrator access needed):'
        : 'Run the downloaded script once in a terminal (no administrator access needed):';
    }
    if (instructionCmd) {
      instructionCmd.textContent = runCommand;
    }
    if (instructionNote) {
      instructionNote.textContent = isWindows
        ? 'Installs prebuilt llama-server, Python/voice runtime, and LinguaPlay v6 (2.50 GB) in %LOCALAPPDATA%\\LinguaPlay, then registers Chrome, Edge, and Brave automatically. Pass --no-audio for local text AI only (or --vulkan for Vulkan GPU). When finished, click Refresh status above.'
        : 'It installs prebuilt llama-server, the local voice runtime, and LinguaPlay v6 (2.50 GB) in ~/.local/share/linguaplay, then registers this extension automatically. Add --no-audio for local text AI only. When finished, click Refresh status above.';
    }

    download.hidden = false;
    if (refresh) refresh.hidden = false;

    let busy = false;
    let copyTimer;
    download.addEventListener('click', async () => {
      if (busy) return;
      busy = true;
      download.disabled = true;
      try {
        const entries = await Promise.all(LOCAL_AI_SETUP_FILES.map(async name => {
          const response = await fetch(chrome.runtime.getURL('native/' + name));
          if (!response.ok) {
            throw new Error(`Could not load the ${isWindows ? 'Windows' : 'Linux'} local AI setup files. Reload the extension and try again.`);
          }
          return [name, await response.text()];
        }));
        const filesMap = Object.fromEntries(entries);
        const script = isWindows
          ? buildLocalAiWindowsSetup(chrome.runtime.id, filesMap)
          : buildLocalAiLinuxSetup(chrome.runtime.id, filesMap);
        const blobUrl = URL.createObjectURL(new Blob([script], {type: mimeType}));
        const link = document.createElement('a');
        link.href = blobUrl;
        link.download = fileName;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
        if (instruction) instruction.hidden = false;
        if (status) {
          status.textContent = isWindows
            ? '1-click setup script downloaded. Double-click langplay-local-ai-setup.cmd in Downloads (or run it in PowerShell), then click Refresh status.'
            : '1-click setup script downloaded. Run it once in a terminal, then click Refresh status.';
        }
      } catch (error) {
        if (status) status.textContent = error.message;
      } finally {
        busy = false;
        download.disabled = false;
      }
    });

    if (copyBtn) {
      copyBtn.addEventListener('click', async () => {
        try {
          if (navigator?.clipboard?.writeText) {
            await navigator.clipboard.writeText(runCommand);
            copyBtn.textContent = 'Copied!';
            if (copyTimer !== undefined) clearTimeout(copyTimer);
            copyTimer = setTimeout(() => { copyBtn.textContent = 'Copy command'; }, 2000);
          }
        } catch {
          copyBtn.textContent = 'Select command above';
        }
      });
    }

    if (refresh) {
      refresh.addEventListener('click', () => {
        document.dispatchEvent(new CustomEvent('linguaplay:refresh-voice-model'));
      });
    }
  }

  if (typeof module === 'object' && module.exports) {
    module.exports = {
      LOCAL_AI_SETUP_FILES,
      RUN_COMMAND,
      WINDOWS_RUN_COMMAND,
      buildLocalAiLinuxSetup,
      buildLocalAiWindowsSetup,
      mountLocalAiSetup,
    };
  } else {
    document.addEventListener('DOMContentLoaded', () => mountLocalAiSetup(globalThis).catch(error => {
      const status = document.getElementById('voice-model-status');
      if (status) status.textContent = error.message;
    }));
  }
})();
