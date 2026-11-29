// Run with: TMPDIR=/tmp node tests/browser_non_japanese_audio.mjs (requires Chromium).
// Verifies the shipped extension in real Chromium across MAIN world (youtube-bridge.js),
// ISOLATED world (content.js), and service worker (background.js) for English-audio and
// multi-audio YouTube watch pages.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const chromium = process.env.CHROMIUM_PATH || 'chromium';
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

async function until(fn, label, timeout = 15000) {
  const start = Date.now();
  let last;
  do {
    try { last = await fn(); if (last) return last; } catch (error) { last = error; }
    await pause(100);
  } while (Date.now() - start < timeout);
  throw new Error(`Timed out waiting for ${label}${last instanceof Error ? ': ' + last.message : ''}`);
}

const vttJa = 'WEBVTT\n\n00:00:00.000 --> 00:00:05.000\n決して諦めない\n';
const englishVideoId = 'dQw4w9WgXcQ';
const multiVideoId = '0e3GPea1Tyg';

const englishPlayerResponse = {
  videoDetails: { videoId: englishVideoId, title: 'Rick Astley - Never Gonna Give You Up' },
  captions: {
    playerCaptionsTracklistRenderer: {
      audioTracks: [{ captionTrackIndices: [0, 1, 2], defaultCaptionTrackIndex: 0 }],
      defaultAudioTrackIndex: 0,
      captionTracks: [
        { baseUrl: `https://www.youtube.com/api/timedtext?v=${englishVideoId}&lang=en`, languageCode: 'en', vssId: '.en', name: { simpleText: 'English' } },
        { baseUrl: `https://www.youtube.com/api/timedtext?v=${englishVideoId}&lang=en&kind=asr`, languageCode: 'en', vssId: 'a.en', kind: 'asr', name: { simpleText: 'English (auto-generated)' } },
        { baseUrl: `https://www.youtube.com/api/timedtext?v=${englishVideoId}&lang=ja`, languageCode: 'ja', vssId: '.ja', name: { simpleText: 'Japanese' } },
      ],
    },
  },
};

const multiPlayerResponse = {
  videoDetails: { videoId: multiVideoId, title: 'Multi-Audio Challenge' },
  captions: {
    playerCaptionsTracklistRenderer: {
      audioTracks: [
        { captionTrackIndices: [0, 1, 2], audioTrackId: 'en-US.4' },
        { captionTrackIndices: [0, 1, 2], audioTrackId: 'ja.3' },
      ],
      defaultAudioTrackIndex: 0,
      captionTracks: [
        { baseUrl: `https://www.youtube.com/api/timedtext?v=${multiVideoId}&lang=en`, languageCode: 'en', vssId: '.en', name: { simpleText: 'English' } },
        { baseUrl: `https://www.youtube.com/api/timedtext?v=${multiVideoId}&lang=en&kind=asr`, languageCode: 'en', vssId: 'a.en', kind: 'asr', name: { simpleText: 'English (auto-generated)' } },
        { baseUrl: `https://www.youtube.com/api/timedtext?v=${multiVideoId}&lang=ja`, languageCode: 'ja', vssId: '.ja', name: { simpleText: 'Japanese' } },
      ],
    },
  },
};

function buildWatchHtml(videoId, pr, initialAudioTrack) {
  const tracksJson = JSON.stringify(pr.captions.playerCaptionsTracklistRenderer.captionTracks);
  return `<!doctype html><html><head><meta charset="utf-8"><title>${pr.videoDetails.title} - YouTube</title></head><body>
<main><div id="movie_player" class="html5-video-player"><video></video>
<div class="ytp-caption-window-container"><div class="caption-window"><span class="ytp-caption-segment"></span></div></div>
<div class="ytp-chrome-bottom"><div class="ytp-right-controls">
<button class="ytp-button ytp-subtitles-button" aria-pressed="false">CC</button>
<button class="ytp-button ytp-settings-button">Settings</button>
<button class="ytp-button ytp-fullscreen-button">Fullscreen</button>
</div></div></div><aside id="secondary"><div id="secondary-inner"><div id="related">Recommended</div></div></aside></main>
<script>
window.ytInitialPlayerResponse = ${JSON.stringify(pr)};
(function() {
  const player = document.getElementById('movie_player');
  const tracks = ${tracksJson};
  window.__lpTest = {
    selected: tracks[0],
    audioTrack: ${JSON.stringify(initialAudioTrack)},
    setCalls: [],
    ccClicks: 0,
  };
  document.querySelector('.ytp-subtitles-button').addEventListener('click', function() {
    window.__lpTest.ccClicks++;
    this.setAttribute('aria-pressed', this.getAttribute('aria-pressed') === 'true' ? 'false' : 'true');
  });
  player.loadModule = function() {};
  player.getVideoData = function() { return { video_id: ${JSON.stringify(videoId)} }; };
  player.getPlayerResponse = function() { return window.ytInitialPlayerResponse; };
  player.getAudioTrack = function() { return window.__lpTest.audioTrack; };
  player.getOption = function(_mod, key) {
    if (key === 'tracklist') return tracks;
    if (key === 'track') return window.__lpTest.selected;
    return null;
  };
  player.setOption = function(_mod, key, val) {
    if (key === 'track') {
      window.__lpTest.setCalls.push(val);
      window.__lpTest.selected = val;
    }
  };
})();
</script></body></html>`;
}

const requests = [];
const server = http.createServer((req, res) => {
  requests.push({ method: req.method, url: req.url });
  if (req.url.startsWith('/api/captions')) {
    res.writeHead(200, { 'Content-Type': 'text/vtt; charset=utf-8' });
    res.end(vttJa);
    return;
  }
  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end('{}');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const endpoint = `http://127.0.0.1:${port}`;

let profile, browser, ws;
const pending = new Map();
try {
  profile = await mkdtemp(path.join(tmpdir(), 'lp-nonja-'));
  browser = spawn(chromium, [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-background-networking',
    '--disable-dev-shm-usage', '--window-size=1440,900', '--remote-debugging-port=0',
    `--user-data-dir=${profile}`, `--load-extension=${root}`, 'about:blank'
  ], { stdio: ['ignore', 'ignore', 'pipe'] });

  const debuggerUrl = await new Promise((resolve, reject) => {
    let stderr = '';
    const timer = setTimeout(() => reject(new Error('Browser did not start: ' + stderr.slice(-1500))), 15000);
    browser.stderr.on('data', chunk => {
      stderr += chunk;
      const match = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) { clearTimeout(timer); resolve(match[1]); }
    });
    browser.on('error', error => { clearTimeout(timer); reject(error); });
    browser.on('exit', code => { clearTimeout(timer); reject(new Error('Browser exited ' + code + ': ' + stderr.slice(-1000))); });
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
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 10000);
      pending.set(id, { resolve, reject, timer });
      ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }
  async function evaluate(sessionId, expression) {
    const result = await rpc('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  }

  const worker = await until(async () => (await rpc('Target.getTargets')).targetInfos.find(t =>
    t.type === 'service_worker' && t.url.endsWith('/background.js')), 'extension worker');
  const extensionOrigin = `chrome-extension://${new URL(worker.url).hostname}`;
  const { targetId: optionsTarget } = await rpc('Target.createTarget', { url: `${extensionOrigin}/options.html` });
  const { sessionId: options } = await rpc('Target.attachToTarget', { targetId: optionsTarget, flatten: true });
  await until(() => evaluate(options, 'typeof chrome.storage !== "undefined" && document.readyState === "complete"'), 'Settings');
  await evaluate(options, `chrome.storage.local.set(${JSON.stringify({
    linguaplay_server_url: endpoint, linguaplay_auto_start_server: false
  })})`);

  const { sessionId: workerSession } = await rpc('Target.attachToTarget', { targetId: worker.targetId, flatten: true });
  const { targetId: ytTarget } = await rpc('Target.createTarget', { url: 'about:blank' });
  const { sessionId: yt } = await rpc('Target.attachToTarget', { targetId: ytTarget, flatten: true });

  const workerExternalRequests = [];
  listeners.push(message => {
    if (![yt, workerSession].includes(message.sessionId) || message.method !== 'Fetch.requestPaused') return;
    const { requestId, request, resourceType } = message.params;
    if (message.sessionId === workerSession) workerExternalRequests.push(request.url);
    let body = '{}', code = 404, ctype = 'application/json';
    if (message.sessionId === yt && resourceType === 'Document' && request.url === `https://www.youtube.com/watch?v=${englishVideoId}`) {
      code = 200; ctype = 'text/html; charset=utf-8';
      body = buildWatchHtml(englishVideoId, englishPlayerResponse, { name: 'Default' });
    } else if (message.sessionId === yt && resourceType === 'Document' && request.url === `https://www.youtube.com/watch?v=${multiVideoId}`) {
      code = 200; ctype = 'text/html; charset=utf-8';
      body = buildWatchHtml(multiVideoId, multiPlayerResponse, { x: { id: 'en-US.4', name: 'English original' } });
    } else if (request.url.includes('/youtubei/v1/player')) {
      code = 200; ctype = 'application/json';
      body = JSON.stringify(request.postData?.includes(multiVideoId) ? multiPlayerResponse : englishPlayerResponse);
    } else if (request.url.includes('api/timedtext') && request.url.includes('lang=ja')) {
      code = 200; ctype = 'text/vtt; charset=utf-8';
      body = vttJa;
    }
    rpc('Fetch.fulfillRequest', {
      requestId, responseCode: code,
      responseHeaders: [{ name: 'Content-Type', value: ctype }, { name: 'Access-Control-Allow-Origin', value: '*' }],
      body: Buffer.from(body).toString('base64')
    }, message.sessionId).catch(() => {});
  });

  await rpc('Fetch.enable', { patterns: [{ urlPattern: 'https://*/*' }, { urlPattern: 'http://lyrics.kugou.com/*' }] }, workerSession);
  await rpc('Fetch.enable', { patterns: [{ urlPattern: 'https://*/*' }] }, yt);
  await rpc('Page.enable', {}, yt);

  // 1. English-audio video with a.en ASR + .ja translated subtitle track
  await rpc('Page.navigate', { url: `https://www.youtube.com/watch?v=${englishVideoId}` }, yt);
  await until(() => evaluate(yt, '!!document.getElementById("linguaplay-sub-status")'), 'LinguaPlay UI on English video');
  await pause(1500);

  // Simulate live caption segment mutating to Japanese text while English audio is playing
  await evaluate(yt, 'document.querySelector(".ytp-caption-segment").textContent = "決して諦めない";');
  await pause(400);

  const engState = await evaluate(yt, `({
    selectedLang: window.__lpTest.selected?.languageCode,
    setCalls: window.__lpTest.setCalls.length,
    ccClicks: window.__lpTest.ccClicks,
    badge: document.getElementById("linguaplay-sub-status")?.textContent,
    tokens: document.getElementById("linguaplay-yt-tokens")?.textContent?.trim() || "",
  })`);
  assert.equal(engState.selectedLang, 'en', 'Bridge must keep English captions on English-audio video');
  assert.equal(engState.setCalls, 0, 'Bridge must not call setOption on English-audio video');
  assert.equal(engState.ccClicks, 0, 'Bridge must not force CC on for English-audio video');
  assert.equal(engState.tokens, '', 'Overlay must stay empty on English-audio video');
  assert.equal(engState.badge, 'Subtitles', 'Badge must stay Subtitles (no auto sub or lyrics)');
  assert.equal(requests.filter(r => r.url.startsWith('/api/captions')).length, 0, 'Backend /api/captions must not be fetched for English-audio video');
  assert.equal(workerExternalRequests.length, 0, 'LRCLIB/Kugou must not be fetched for English-audio video');

  // 2. Multi-audio video: starts on English audio (en-US.4), switches to Japanese dub (ja.3), then back to English
  await rpc('Page.navigate', { url: `https://www.youtube.com/watch?v=${multiVideoId}` }, yt);
  await until(() => evaluate(yt, 'document.title.includes("Multi-Audio") && !!document.getElementById("linguaplay-sub-status")'), 'LinguaPlay UI on multi-audio video');
  await pause(1500);

  const multiEn = await evaluate(yt, `({
    selectedLang: window.__lpTest.selected?.languageCode,
    tokens: document.getElementById("linguaplay-yt-tokens")?.textContent?.trim() || "",
    badge: document.getElementById("linguaplay-sub-status")?.textContent,
  })`);
  assert.equal(multiEn.selectedLang, 'en', 'Multi-audio video must stay on English while en-US.4 audio is active');
  assert.equal(multiEn.tokens, '', 'Overlay must stay empty while en-US.4 audio is active');

  // Switch active audio track to Japanese dub (ja.3) in MAIN world
  await evaluate(yt, `window.__lpTest.audioTrack = { x: { id: "ja.3", name: "Japanese" } };`);
  await until(() => evaluate(yt, `window.__lpTest.selected?.languageCode === "ja" && document.getElementById("linguaplay-sub-status")?.textContent?.startsWith("Auto Sub")`), 'Japanese dub switches captions and loads overlay');
  await evaluate(yt, 'const v = document.querySelector("video"); v.currentTime = 1; v.dispatchEvent(new Event("timeupdate"));');
  await until(() => evaluate(yt, 'document.getElementById("linguaplay-yt-tokens")?.textContent?.includes("諦め")'), 'Japanese dub renders Japanese subtitle');

  // Switch active audio track back to English (en-US.4) -> overlay must clear!
  await evaluate(yt, `window.__lpTest.audioTrack = { x: { id: "en-US.4", name: "English original" } };`);
  await until(() => evaluate(yt, '(document.getElementById("linguaplay-yt-tokens")?.textContent?.trim() || "") === "" && document.getElementById("linguaplay-sub-status")?.textContent === "Subtitles"'), 'Switching back to English clears auto Japanese overlay');

  console.log(JSON.stringify({
    browser: (await rpc('Browser.getVersion')).product,
    englishVideo: engState,
    multiAudioEnglish: multiEn,
    multiAudioJapaneseLoadedAndClearedOnSwitchBack: true,
    backendCaptionRequestsForEnglish: 0,
    lyricsRequestsForEnglish: workerExternalRequests.length,
  }));
} finally {
  ws?.close();
  for (const entry of pending.values()) clearTimeout(entry.timer);
  browser?.kill('SIGTERM');
  if (browser?.pid && browser.exitCode === null && browser.signalCode === null) {
    await new Promise(resolve => browser.once('exit', resolve));
  }
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  if (profile) await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
