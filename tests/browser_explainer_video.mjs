// Run with: node tests/browser_explainer_video.mjs (requires Chromium).
// Loads the unpacked extension on an intercepted YouTube watch page, opens
// Study on a Japanese sentence with N4 〜しか〜ない + a flagged Learning word,
// opens the vertical 9:16 Explainer Video modal, verifies true vertical layout
// and Canvas 2D rendering, exports a real vertical video blob via MediaRecorder,
// checks Escape cleanup, and optionally saves visual proof screenshots.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const chromium = process.env.CHROMIUM_PATH || 'chromium';
const modalScreenshotPath = process.env.LP_EXPLAINER_SCREENSHOT || '';
const canvasScreenshotPath = process.env.LP_EXPLAINER_CANVAS_PNG || '';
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
    const result = await rpc('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  }

  await until(async () => (await rpc('Target.getTargets')).targetInfos.find(target =>
    target.type === 'service_worker' && target.url.endsWith('/background.js')), 'extension worker');

  const { targetId } = await rpc('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await rpc('Target.attachToTarget', { targetId, flatten: true });
  await rpc('Page.enable', {}, sessionId);
  await rpc('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir });
  await rpc('Fetch.enable', { patterns: [{ urlPattern: '*://www.youtube.com/watch*' }, { urlPattern: '*://translate.googleapis.com/*' }] }, sessionId);

  listeners.push(message => {
    if (message.sessionId !== sessionId || message.method !== 'Fetch.requestPaused') return;
    const { requestId, request } = message.params;
    if (request.url.includes('translate.googleapis.com')) {
      const body = JSON.stringify([[['A confession that only the two of us can understand', 'ふたりにしか分からない告白を']]]);
      rpc('Fetch.fulfillRequest', {
        requestId, responseCode: 200,
        responseHeaders: [{ name: 'content-type', value: 'application/json; charset=utf-8' }],
        body: Buffer.from(body).toString('base64'),
      }, sessionId).catch(() => {});
      return;
    }
    rpc('Fetch.fulfillRequest', {
      requestId, responseCode: 200,
      responseHeaders: [{ name: 'content-type', value: 'text/html; charset=utf-8' }],
      body: Buffer.from(fixtureHtml).toString('base64'),
    }, sessionId).catch(() => {});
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
      const info = await stat(path.join(downloadDir, video));
      return info.size > 1000 ? { name: video, size: info.size } : null;
    } catch { return null; }
  }, 'downloaded vertical video file on disk', 10000);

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

  console.log(`PASS: Vertical 9:16 Explainer Video verified (${Math.round(metrics.phoneW)}x${Math.round(metrics.phoneH)} preview, ${metrics.canvasW}x${metrics.canvasH} canvas, downloaded ${downloadedFile.name} ${downloadedFile.size}B)`);
} finally {
  ws?.close();
  browser.kill('SIGTERM');
  await rm(profile, { recursive: true, force: true }).catch(() => {});
}
