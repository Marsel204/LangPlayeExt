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

  function buildLocalAiLinuxSetup(extensionId, files) {
    if (!/^[a-p]{32}$/.test(extensionId)) {
      throw new Error('Could not identify this extension. Reload Settings and try again.');
    }
    if (!LOCAL_AI_SETUP_FILES.every(name => typeof files?.[name] === 'string' && files[name])) {
      throw new Error('The Linux local AI setup files are incomplete. Reload or update the extension.');
    }
    const bytes = new TextEncoder().encode(JSON.stringify({
      extensionId,
      files: Object.fromEntries(LOCAL_AI_SETUP_FILES.map(name => [name, files[name]])),
    }));
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    const payload = btoa(binary);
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

  async function mountLocalAiSetup({document, chrome, fetch, URL, Blob, navigator, setTimeout, clearTimeout}) {
    const download = document.getElementById('voice-model-setup-download');
    const refresh = document.getElementById('voice-model-refresh');
    const instruction = document.getElementById('voice-model-setup-instruction');
    const copyBtn = document.getElementById('voice-model-copy-cmd');
    const status = document.getElementById('voice-model-status');
    if (!download) return;
    const platform = await chrome.runtime.getPlatformInfo();
    if (platform?.os !== 'linux') return;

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
            throw new Error('Could not load the Linux local AI setup files. Reload the extension and try again.');
          }
          return [name, await response.text()];
        }));
        const script = buildLocalAiLinuxSetup(chrome.runtime.id, Object.fromEntries(entries));
        const blobUrl = URL.createObjectURL(new Blob([script], {type: 'text/x-shellscript'}));
        const link = document.createElement('a');
        link.href = blobUrl;
        link.download = 'langplay-local-ai-setup.sh';
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
        if (instruction) instruction.hidden = false;
        if (status) {
          status.textContent = '1-click setup script downloaded. Run it once in a terminal, then click Refresh status.';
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
            await navigator.clipboard.writeText(RUN_COMMAND);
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
    module.exports = {LOCAL_AI_SETUP_FILES, RUN_COMMAND, buildLocalAiLinuxSetup, mountLocalAiSetup};
  } else {
    document.addEventListener('DOMContentLoaded', () => mountLocalAiSetup(globalThis).catch(error => {
      const status = document.getElementById('voice-model-status');
      if (status) status.textContent = error.message;
    }));
  }
})();
