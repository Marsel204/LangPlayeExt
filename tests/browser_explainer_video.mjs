// Run with: node tests/browser_explainer_video.mjs (requires Chromium).
// Loads the unpacked extension on an intercepted YouTube watch page, opens
// Study on a Japanese sentence with N4 〜しか〜ない + a flagged Learning word,
// opens the vertical 9:16 Explainer Video modal, verifies true vertical layout
// and Canvas 2D rendering, exports a real vertical video blob via MediaRecorder,
// checks Escape cleanup, and optionally saves visual proof screenshots.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function makeWavBase64(durationSec = 0.45, freq = 340, sampleRate = 16000) {
  const numSamples = Math.round(durationSec * sampleRate);
  const dataSize = numSamples * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < numSamples; i++) {
    const env = Math.min(1, i / 400, (numSamples - 1 - i) / 400);
    const val = Math.round(Math.sin((2 * Math.PI * freq * i) / sampleRate) * 12000 * env);
    buf.writeInt16LE(val, 44 + i * 2);
  }
  return buf.toString('base64');
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const chromium = process.env.CHROMIUM_PATH || 'chromium';
const modalScreenshotPath = process.env.LP_EXPLAINER_SCREENSHOT || '';
const canvasScreenshotPath = process.env.LP_EXPLAINER_CANVAS_PNG || '';
const qaModalScreenshotPath = process.env.LP_EXPLAINER_QA_MODAL_PNG || '';
const qaCanvasScreenshotPath = process.env.LP_EXPLAINER_QA_CANVAS_PNG || '';
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

async function until(fn, label, timeout = 20000) {
  const start = Date.now();
  let last;
  do {
    try { last = await fn(); if (last) return last; } catch (error) { last = error; }
    await pause(100);
  } while (Date.now() - start < timeout);
  throw new Error(`Timed out waiting for ${label}${last instanceof Error ? ': ' + last.message : ''}`);
}

const fixtureHtml = `<!doctype html><html><head><meta charset="utf-8"><title>Explainer Video Study - YouTube</title>
<style>
  body { margin: 0; background: #0f0f0f; color: #f1f1f1; font-family: system-ui, sans-serif; }
  main { display: flex; gap: 20px; padding: 20px; align-items: flex-start; }
  #movie_player { position: relative; width: 900px; height: 510px; background: linear-gradient(135deg, #1b1e2c, #27213c); flex-shrink: 0; border-radius: 12px; overflow: hidden; }
  video { width: 100%; height: 100%; }
  #secondary { width: 390px; display: flex; flex-direction: column; }
  .ytp-caption-window-container { position: absolute; bottom: 90px; left: 0; right: 0; text-align: center; }
  .ytp-chrome-bottom { position: absolute; bottom: 8px; left: 12px; right: 12px; height: 40px; }
  .ytp-right-controls { float: right; height: 100%; display: flex; align-items: center; }
  .ytp-button { width: 40px; height: 40px; border: 0; background: transparent; color: white; }
</style></head><body>
<main>
  <div id="movie_player" class="html5-video-player">
    <video></video>
    <div class="ytp-caption-window-container"><div class="caption-window"><span class="ytp-caption-segment"></span></div></div>
    <div class="ytp-chrome-bottom"><div class="ytp-right-controls">
      <button class="ytp-button ytp-subtitles-button" aria-pressed="true">CC</button>
      <button class="ytp-button ytp-settings-button">Settings</button>
    </div></div>
  </div>
  <aside id="secondary"><div id="secondary-inner"><div id="related" style="padding:12px;color:#888;">Recommended videos</div></div></aside>
</main></body></html>`;

const profileBase = process.platform === 'linux' && tmpdir().length > 40 ? '/tmp' : tmpdir();
const profile = await mkdtemp(path.join(profileBase, 'lp-exp-'));
const downloadDir = path.join(profile, 'downloads');
const browser = spawn(chromium, [
  '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-background-networking',
  '--disable-dev-shm-usage', '--window-size=1380,920', '--remote-debugging-port=0',
  `--user-data-dir=${profile}`, `--load-extension=${root}`, 'about:blank'
], { stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, TMPDIR: profileBase } });

const pending = new Map();
let ws;
try {
  const debuggerUrl = await new Promise((resolve, reject) => {
    let stderr = '';
    const timer = setTimeout(() => reject(new Error('Browser did not start: ' + stderr.slice(-1500))), 15000);
    browser.stderr.on('data', chunk => {
      stderr += chunk;
      const match = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) { clearTimeout(timer); resolve(match[1]); }
    });
    browser.on('error', error => { clearTimeout(timer); reject(error); });
  });

  ws = new WebSocket(debuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });

  let nextId = 0;
  const listeners = [];
  ws.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (message.id) {
      const entry = pending.get(message.id);
      if (!entry) return;
      pending.delete(message.id);
      clearTimeout(entry.timer);
      message.error ? entry.reject(new Error(JSON.stringify(message.error))) : entry.resolve(message.result);
    } else listeners.forEach(listener => listener(message));
  });

  function rpc(method, params = {}, sessionId) {
    return new Promise((resolve, reject) => {
      const id = ++nextId;
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 20000);
      pending.set(id, { resolve, reject, timer });
      ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }

  async function evaluate(sessionId, expression) {
    const result = await rpc('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true }, sessionId);
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  }

  const worker = await until(async () => (await rpc('Target.getTargets')).targetInfos.find(target =>
    target.type === 'service_worker' && target.url.endsWith('/background.js')), 'extension worker');
  const { sessionId: workerSession } = await rpc('Target.attachToTarget', { targetId: worker.targetId, flatten: true });

  const { targetId } = await rpc('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await rpc('Target.attachToTarget', { targetId, flatten: true });
  await rpc('Page.enable', {}, sessionId);
  await rpc('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir });
  await rpc('Fetch.enable', { patterns: [{ urlPattern: '*://www.youtube.com/watch*' }, { urlPattern: '*://translate.googleapis.com/*' }] }, sessionId);
  await rpc('Fetch.enable', { patterns: [{ urlPattern: '*://translate.googleapis.com/*' }, { urlPattern: 'http://127.0.0.1:20128/*' }] }, workerSession);

  await evaluate(workerSession, `chrome.storage.local.set({ linguaplay_9router_url: 'http://127.0.0.1:20128/v1', linguaplay_9router_model: 'test-sensei' })`);

  const ttsRequests = [];
  const senseiCalls = [];
  const sampleWavB64 = makeWavBase64(0.45, 340);

  listeners.push(message => {
    if (![sessionId, workerSession].includes(message.sessionId) || message.method !== 'Fetch.requestPaused') return;
    const { requestId, request } = message.params;
    if (request.url.startsWith('http://127.0.0.1:20128/')) {
      const postData = request.postData || '';
      if (postData.includes('Why is を at the end of this sentence?')) {
        senseiCalls.push(request.url);
      }
      const replyBody = JSON.stringify({
        choices: [{
          message: {
            content: postData.includes('Why is を at the end of this sentence?')
              ? '**を (o)** at the end leaves the final verb unspoken — a poetic, open ending common in lyrics and dramatic dialogue.\n- Literally sets up "a confession only the two of us can understand..." as the object of an implied verb.'
              : JSON.stringify({ isJapaneseSong: false, trackName: '', artistName: '', animeName: '' }),
          },
        }],
      });
      rpc('Fetch.fulfillRequest', {
        requestId, responseCode: 200,
        responseHeaders: [{ name: 'content-type', value: 'application/json; charset=utf-8' }],
        body: Buffer.from(replyBody).toString('base64'),
      }, message.sessionId).catch(() => {});
      return;
    }
    if (request.url.includes('translate.googleapis.com/translate_tts')) {
      ttsRequests.push(request.url);
      rpc('Fetch.fulfillRequest', {
        requestId, responseCode: 200,
        responseHeaders: [{ name: 'content-type', value: 'audio/wav' }],
        body: sampleWavB64,
      }, message.sessionId).catch(() => {});
      return;
    }
    if (request.url.includes('translate.googleapis.com')) {
      const body = JSON.stringify([[['A confession that only the two of us can understand', 'ふたりにしか分からない告白を']]]);
      rpc('Fetch.fulfillRequest', {
        requestId, responseCode: 200,
        responseHeaders: [{ name: 'content-type', value: 'application/json; charset=utf-8' }],
        body: Buffer.from(body).toString('base64'),
      }, message.sessionId).catch(() => {});
      return;
    }
    rpc('Fetch.fulfillRequest', {
      requestId, responseCode: 200,
      responseHeaders: [{ name: 'content-type', value: 'text/html; charset=utf-8' }],
      body: Buffer.from(fixtureHtml).toString('base64'),
    }, message.sessionId).catch(() => {});
  });

  await rpc('Page.navigate', { url: 'https://www.youtube.com/watch?v=explainer01' }, sessionId);
  await until(() => evaluate(sessionId, `Boolean(document.getElementById('linguaplay-yt-tokens-overlay') && document.getElementById('lp-explainer-video-btn'))`), 'extension UI');

  // Inject the exact Japanese sentence from the user's screenshot
  await evaluate(sessionId, `(() => {
    const seg = document.querySelector('.ytp-caption-segment');
    seg.textContent = 'ふたりにしか分からない告白を';
  })()`);

  await until(() => evaluate(sessionId, `document.querySelectorAll('#linguaplay-yt-tokens-overlay .linguaplay-yt-token').length >= 4`), 'caption tokens rendered');

  // Click 告白 to open Study and flag it as Learning
  await evaluate(sessionId, `(() => {
    const tokens = [...document.querySelectorAll('#linguaplay-yt-tokens-overlay .linguaplay-yt-token')];
    const target = tokens.find(el => (el.textContent || '').includes('告白')) || tokens[0];
    target.click();
  })()`);

  await until(() => evaluate(sessionId, `(() => {
    const drawer = document.getElementById('linguaplay-yt-drawer');
    const en = document.getElementById('lp-sentence-en')?.textContent || '';
    const cards = document.querySelectorAll('#lp-grammar-list .lp-grammar-card').length;
    return drawer && !drawer.classList.contains('hidden') && cards >= 1 && en.includes('confession');
  })()`), 'Study drawer with grammar and English meaning');

  // Flag 告白 as Learning
  await evaluate(sessionId, `document.getElementById('lp-status-learning').click()`);
  await until(() => evaluate(sessionId, `document.getElementById('lp-status-learning').getAttribute('aria-pressed') === 'true'`), 'learning status flagged');

  // Click "Explainer video" in Study panel
  await evaluate(sessionId, `document.getElementById('lp-explainer-video-btn').click()`);
  await until(() => evaluate(sessionId, `!document.getElementById('lp-explainer-modal').classList.contains('hidden')`), 'explainer modal opened');
  await until(() => evaluate(sessionId, `document.getElementById('lp-explainer-status')?.textContent?.includes('TTS voiceover & synthesized sound ready')`), 'TTS voiceover ready');
  assert.ok(ttsRequests.some(u => u.includes('tl=ja')), 'expected Japanese TTS request');
  assert.ok(ttsRequests.some(u => u.includes('tl=en')), 'expected English TTS request');

  // Jump to Scene 3 (Grammar — N4 〜しか〜ない arc reveal) and pause for deterministic check
  await evaluate(sessionId, `(() => {
    const playBtn = document.getElementById('lp-explainer-play-btn');
    if (playBtn.textContent === 'Pause') playBtn.click();
    const scenes = document.querySelectorAll('#lp-explainer-scenes button');
    if (scenes[2]) scenes[2].click();
    // Advance scrub slightly into Scene 3 so arc & card are fully revealed
    const scrub = document.getElementById('lp-explainer-scrub');
    scrub.value = '480';
    scrub.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await pause(120);

  // Verify TRUE VERTICAL 9:16 portrait layout & real rendered non-blank canvas pixels
  const metrics = await evaluate(sessionId, `(() => {
    const phone = document.querySelector('.lp-explainer-phone');
    const canvas = document.getElementById('lp-explainer-canvas');
    const pRect = phone.getBoundingClientRect();
    const cRect = canvas.getBoundingClientRect();
    const ctx = canvas.getContext('2d');
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let brightPixels = 0;
    for (let i = 0; i < data.length; i += 40) {
      if (data[i] + data[i + 1] + data[i + 2] > 280) brightPixels++;
    }
    return {
      orientation: phone.dataset.orientation,
      aspectAttr: phone.dataset.aspect,
      phoneW: pRect.width,
      phoneH: pRect.height,
      canvasW: canvas.width,
      canvasH: canvas.height,
      canvasDisplayW: cRect.width,
      canvasDisplayH: cRect.height,
      brightPixels,
      sceneCount: document.querySelectorAll('#lp-explainer-scenes button').length,
      metaText: document.getElementById('lp-explainer-meta').textContent,
      canvasDataUrl: canvas.toDataURL('image/png'),
    };
  })()`);

  assert.equal(metrics.orientation, 'vertical');
  assert.equal(metrics.aspectAttr, '9:16');
  assert.equal(metrics.canvasW, 720, 'canvas backing width must be 720');
  assert.equal(metrics.canvasH, 1280, 'canvas backing height must be 1280');
  assert.ok(metrics.phoneH > metrics.phoneW, `player frame must be vertical (got ${metrics.phoneW}x${metrics.phoneH})`);
  assert.ok(Math.abs(metrics.phoneW / metrics.phoneH - 9 / 16) < 0.03, `phone aspect should be 9:16 (got ${(metrics.phoneW / metrics.phoneH).toFixed(3)})`);
  assert.ok(metrics.canvasDisplayH > metrics.canvasDisplayW, 'rendered canvas must be vertical');
  assert.ok(metrics.brightPixels > 500, `canvas should render visible text/graphics (brightPixels=${metrics.brightPixels})`);
  assert.equal(metrics.sceneCount, 5);
  assert.ok(metrics.metaText.includes('9:16 Vertical'));

  if (modalScreenshotPath) {
    const shot = await rpc('Page.captureScreenshot', { format: 'png' }, sessionId);
    await writeFile(modalScreenshotPath, Buffer.from(shot.data, 'base64'));
  }
  if (canvasScreenshotPath) {
    const b64 = metrics.canvasDataUrl.replace(/^data:image\/png;base64,/, '');
    await writeFile(canvasScreenshotPath, Buffer.from(b64, 'base64'));
  }

  // Test Furigana toggle & live re-render
  await evaluate(sessionId, `document.getElementById('lp-explainer-reading-furigana').click()`);
  const furiganaState = await evaluate(sessionId, `({
    romaji: document.getElementById('lp-explainer-reading-romaji').getAttribute('aria-pressed'),
    furigana: document.getElementById('lp-explainer-reading-furigana').getAttribute('aria-pressed'),
  })`);
  assert.equal(furiganaState.romaji, 'false');
  assert.equal(furiganaState.furigana, 'true');

  // Test dragging the scrubber to the end while playing lands on the final frame (does not jump to 0)
  const endScrub = await evaluate(sessionId, `(() => {
    const playBtn = document.getElementById('lp-explainer-play-btn');
    if (playBtn.textContent === 'Play') playBtn.click();
    const scrub = document.getElementById('lp-explainer-scrub');
    scrub.value = '1000';
    scrub.dispatchEvent(new Event('input', { bubbles: true }));
    return {
      scrubVal: Number(scrub.value),
      playLabel: playBtn.textContent,
      timeText: document.getElementById('lp-explainer-time').textContent,
    };
  })()`);
  assert.equal(endScrub.scrubVal, 1000, 'scrubbing to end must stay on final frame');
  assert.equal(endScrub.playLabel, 'Play', 'scrubbing to end must stop playback cleanly');

  // Test real Download button -> Cancel moves focus cleanly and restores Download focus without losing focus to body
  const cancelCheck = await evaluate(sessionId, `(async () => {
    const exportBtn = document.getElementById('lp-explainer-export-btn');
    const cancelBtn = document.getElementById('lp-explainer-cancel-export-btn');
    exportBtn.focus();
    exportBtn.click();
    await new Promise(r => setTimeout(r, 250));
    const wasRendering = exportBtn.disabled && !cancelBtn.hidden;
    const focusedCancel = document.activeElement === cancelBtn;
    cancelBtn.click();
    await new Promise(r => setTimeout(r, 250));
    return {
      wasRendering,
      focusedCancel,
      restored: !exportBtn.disabled && cancelBtn.hidden,
      restoredFocusToExport: document.activeElement === exportBtn,
      status: document.getElementById('lp-explainer-status').textContent,
    };
  })()`);
  assert.equal(cancelCheck.wasRendering, true, 'Download button must enter rendering state');
  assert.equal(cancelCheck.focusedCancel, true, 'Export start must focus Cancel button');
  assert.equal(cancelCheck.restored, true, 'Cancel must settle export and restore controls');
  assert.equal(cancelCheck.restoredFocusToExport, true, 'Cancel must restore focus to Download button');
  assert.ok(cancelCheck.status.includes('Export cancelled'), `unexpected cancel status: ${cancelCheck.status}`);

  // Drive the real production Download button end-to-end and verify the downloaded vertical video file
  await evaluate(sessionId, `document.getElementById('lp-explainer-export-btn').click()`);
  const exportStatus = await until(() => evaluate(sessionId, `(() => {
    const status = document.getElementById('lp-explainer-status')?.textContent || '';
    return status.startsWith('Saved ') ? status : '';
  })()`), 'production vertical video download', 35000);
  assert.ok(exportStatus.includes('720×1280'), `expected 720×1280 in export status: ${exportStatus}`);

  const downloadedFile = await until(async () => {
    try {
      const files = await readdir(downloadDir);
      const video = files.find(f => /^langplay-explainer-.*\.(mp4|webm)$/i.test(f));
      if (!video) return null;
      const fullPath = path.join(downloadDir, video);
      const info = await stat(fullPath);
      return info.size > 1000 ? { name: video, size: info.size, fullPath } : null;
    } catch { return null; }
  }, 'downloaded vertical video file on disk', 10000);

  // Verify the exported container embeds a non-silent audio track containing the 340Hz fixture TTS tone
  const videoBytes = await readFile(downloadedFile.fullPath);
  const hasAudioTrack = downloadedFile.name.endsWith('.mp4')
    ? (videoBytes.includes(Buffer.from('soun')) && (videoBytes.includes(Buffer.from('Opus')) || videoBytes.includes(Buffer.from('mp4a'))))
    : (videoBytes.includes(Buffer.from('A_OPUS')) || videoBytes.includes(Buffer.from('A_VORBIS')));
  assert.equal(hasAudioTrack, true, `exported ${downloadedFile.name} must contain an audio track`);

  const decodedAudio = await evaluate(sessionId, `(async () => {
    const bin = atob(${JSON.stringify(videoBytes.toString('base64'))});
    const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    const ctx = new AudioContext();
    try {
      const ab = await ctx.decodeAudioData(u8.buffer);
      const data = ab.getChannelData(0);
      let sum = 0;
      let peak = 0;
      for (let i = 0; i < data.length; i++) {
        const a = Math.abs(data[i]);
        sum += a * a;
        if (a > peak) peak = a;
      }
      // Measure 340 Hz fixture tone energy across 0.4s windows
      const sr = ab.sampleRate;
      const win = Math.min(data.length, Math.round(sr * 0.35));
      let maxTone340 = 0;
      for (let off = 0; off + win <= data.length; off += Math.round(sr * 0.25)) {
        let re = 0;
        let im = 0;
        const step = (2 * Math.PI * 340) / sr;
        for (let k = 0; k < win; k++) {
          const v = data[off + k];
          re += v * Math.cos(step * k);
          im -= v * Math.sin(step * k);
        }
        const mag = Math.hypot(re, im) / win;
        if (mag > maxTone340) maxTone340 = mag;
      }
      return { duration: ab.duration, rms: Math.sqrt(sum / Math.max(1, data.length)), peak, maxTone340 };
    } finally {
      await ctx.close();
    }
  })()`);
  assert.ok(decodedAudio.rms > 0.02, `exported audio RMS too low (silent?): ${decodedAudio.rms}`);
  assert.ok(decodedAudio.peak > 0.1, `exported audio peak too low: ${decodedAudio.peak}`);
  assert.ok(decodedAudio.maxTone340 > 0.05, `exported audio missing 340 Hz fixture TTS tone: ${decodedAudio.maxTone340}`);

  // Verify native Tab and Shift+Tab keep focus trapped inside the dialog even after clicking canvas or blurring to body
  const sendKey = async (key, shift = false) => {
    const modifiers = shift ? 8 : 0;
    const code = key === 'Tab' ? 'Tab' : 'Escape';
    const windowsVirtualKeyCode = key === 'Tab' ? 9 : 27;
    await rpc('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, windowsVirtualKeyCode, modifiers }, sessionId);
    await rpc('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode, modifiers }, sessionId);
  };

  // Click preview canvas (moves focus to body) then press Shift+Tab -> must stay trapped inside modal
  await evaluate(sessionId, `(() => {
    const c = document.getElementById('lp-explainer-canvas');
    const r = c.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`).then(async ({ x, y }) => {
    await rpc('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 }, sessionId);
    await rpc('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 }, sessionId);
  });
  await sendKey('Tab', true);
  const afterCanvasShiftTab = await evaluate(sessionId, `document.getElementById('lp-explainer-modal').contains(document.activeElement)`);
  assert.equal(afterCanvasShiftTab, true, 'Shift+Tab after clicking canvas must stay inside modal');

  // Press native Tab repeatedly across every control + wraparound -> must never escape modal
  for (let i = 0; i < 16; i++) {
    await sendKey('Tab', false);
    const inside = await evaluate(sessionId, `document.getElementById('lp-explainer-modal').contains(document.activeElement)`);
    assert.equal(inside, true, `Native Tab #${i + 1} escaped the modal`);
  }

  // Native Escape closes ONLY the explainer modal and keeps the Study drawer open
  await sendKey('Escape', false);
  const afterEscape = await evaluate(sessionId, `({
    modalHidden: document.getElementById('lp-explainer-modal').classList.contains('hidden'),
    drawerHidden: document.getElementById('linguaplay-yt-drawer').classList.contains('hidden'),
  })`);
  assert.equal(afterEscape.modalHidden, true, 'Escape must close explainer modal');
  assert.equal(afterEscape.drawerHidden, false, 'Escape must keep Study drawer open');

  // Type a question into "Ask about this sentence" WITHOUT pressing Ask, then click "Explainer video"
  const ttsCountBeforeQa = ttsRequests.length;
  await evaluate(sessionId, `(() => {
    const input = document.getElementById('lp-chat-input');
    input.value = 'Why is を at the end of this sentence?';
    document.getElementById('lp-explainer-video-btn').click();
  })()`);
  await until(() => evaluate(sessionId, `!document.getElementById('lp-explainer-modal').classList.contains('hidden')`), 'Q&A explainer modal opened');
  await until(() => evaluate(sessionId, `(() => {
    const scenes = [...document.querySelectorAll('#lp-explainer-scenes button')].map(b => b.textContent);
    const status = document.getElementById('lp-explainer-status')?.textContent || '';
    const chatHasAnswer = (document.getElementById('lp-chat-messages')?.textContent || '').includes('open ending');
    return scenes.length === 6 && scenes[4].includes('Q&A') && chatHasAnswer && status.includes('TTS voiceover & synthesized sound ready');
  })()`), 'Q&A scene synced with Sensei answer and TTS');
  assert.equal(senseiCalls.length, 1, 'expected 1 Sensei LLM call for draft question');
  assert.ok(ttsRequests.length > ttsCountBeforeQa, 'expected Q&A TTS cues to be fetched');

  // Jump to Scene 5 (Q&A) and pause slightly inside the scene so both Question & Sensei Answer are fully revealed
  await evaluate(sessionId, `(() => {
    const playBtn = document.getElementById('lp-explainer-play-btn');
    if (playBtn.textContent === 'Pause') playBtn.click();
    const scenes = document.querySelectorAll('#lp-explainer-scenes button');
    if (scenes[4]) scenes[4].click();
    const scrub = document.getElementById('lp-explainer-scrub');
    scrub.value = '740';
    scrub.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await pause(120);

  const qaMetrics = await evaluate(sessionId, `(() => {
    const canvas = document.getElementById('lp-explainer-canvas');
    const ctx = canvas.getContext('2d');
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let brightPixels = 0;
    for (let i = 0; i < data.length; i += 40) {
      if (data[i] + data[i + 1] + data[i + 2] > 280) brightPixels++;
    }
    return {
      inputAfterOpen: document.getElementById('lp-chat-input').value,
      sceneLabels: [...document.querySelectorAll('#lp-explainer-scenes button')].map(b => b.textContent),
      brightPixels,
      canvasDataUrl: canvas.toDataURL('image/png'),
    };
  })()`);
  assert.equal(qaMetrics.inputAfterOpen, '', 'draft question input must be cleared after auto-submit');
  assert.equal(qaMetrics.sceneLabels.length, 6);
  assert.ok(qaMetrics.sceneLabels[4].includes('Q&A'), `expected scene 5 to be Q&A, got ${qaMetrics.sceneLabels[4]}`);
  assert.ok(qaMetrics.brightPixels > 500, `Q&A canvas should render visible graphics (brightPixels=${qaMetrics.brightPixels})`);

  if (qaModalScreenshotPath) {
    const shot = await rpc('Page.captureScreenshot', { format: 'png' }, sessionId);
    await writeFile(qaModalScreenshotPath, Buffer.from(shot.data, 'base64'));
  }
  if (qaCanvasScreenshotPath) {
    const b64 = qaMetrics.canvasDataUrl.replace(/^data:image\/png;base64,/, '');
    await writeFile(qaCanvasScreenshotPath, Buffer.from(b64, 'base64'));
  }

  console.log(`PASS: Vertical 9:16 Explainer Video + Q&A verified (${Math.round(metrics.phoneW)}x${Math.round(metrics.phoneH)} preview, ${metrics.canvasW}x${metrics.canvasH} canvas, ${qaMetrics.sceneLabels.length} Q&A scenes, downloaded ${downloadedFile.name} ${downloadedFile.size}B)`);
} finally {
  ws?.close();
  browser.kill('SIGTERM');
  await rm(profile, { recursive: true, force: true }).catch(() => {});
}
