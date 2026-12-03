// Real Chromium end-to-end verification of Live Voice Agent (Settings + Watch page + WebSocket relay).
// Run with: node tests/browser_voice_agent.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const videoData = (await readFile(path.join(root, 'tests/fixtures/video.webm'))).toString('base64');
const profile = await mkdtemp(path.join(tmpdir(), 'langplay-voice-agent-'));
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
    s.on('error', reject);
  });
}

// 1. Mock OpenAI SSE LLM server
const llmRequests = [];
const mockLlm = http.createServer((req, res) => {
  let body = '';
  req.on('data', chunk => { body += chunk; });
  req.on('end', () => {
    const parsed = JSON.parse(body || '{}');
    llmRequests.push(parsed);
    if (!parsed.stream) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: 'Those words work together as a phrase.' } }] }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'It adds regret, ' } }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'showing they ate all of it by mistake.' } }] })}\n\n`);
    res.write('data: [DONE]\n\n');
    res.end();
  });
});
await new Promise(resolve => mockLlm.listen(0, '127.0.0.1', resolve));
const llmPort = mockLlm.address().port;

// 2. Real local VoiceAgentServer (--no-audio) wrapped with a test-only stdin utterance injector
const agentPort = await freePort();
const agentRunner = `
import asyncio, importlib.util, sys
from pathlib import Path
spec = importlib.util.spec_from_file_location('voice_agent_service', Path(sys.argv[1]))
svc = importlib.util.module_from_spec(spec)
sys.modules['voice_agent_service'] = svc
spec.loader.exec_module(svc)
async def main():
    srv = svc.VoiceAgentServer(host='127.0.0.1', port=int(sys.argv[2]), llm_url=sys.argv[3], llm_model='test-cpu-sensei', enable_audio=False)
    await srv.start_async()
    loop = asyncio.get_running_loop()
    def read_stdin():
        for line in sys.stdin:
            text = line.strip()
            if text:
                srv._handle_utterance_async(text, srv._get_epoch())
    await asyncio.to_thread(read_stdin)
    await srv.stop_async()
asyncio.run(main())
`;
const agentProc = spawn('python3', [
  '-u', '-c', agentRunner,
  path.join(root, 'native/voice_agent_service.py'),
  String(agentPort),
  `http://127.0.0.1:${llmPort}/v1`
], { stdio: ['pipe', 'pipe', 'pipe'] });

async function waitAgentHealth() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${agentPort}/health`);
      if (r.ok) {
        const j = await r.json();
        if (j.ok && j.service === 'linguaplay-voice-agent') return;
      }
    } catch {}
    await delay(100);
  }
  throw new Error('voice_agent_service.py did not become healthy');
}

const fixtureHtml = `<!doctype html><html><meta charset="utf-8"><title>Fixture Episode - Netflix</title>
<style>*{box-sizing:border-box}body{margin:0;background:#10151c;color:#ddd;font-family:system-ui}.watch-video{position:relative;width:100vw;height:100vh;background:#253640}.watch-video video{display:block;width:100%;height:100%;object-fit:contain}</style>
<div class="watch-video"><video muted loop src="data:video/webm;base64,${videoData}"></video></div></html>`;
const assSub = '[Script Info]\nTitle: Fixture\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:00.00,0:00:10.00,Default,,0,0,0,,昨日ケーキを全部食べてしまった。\n';

let browser;
let ws;
try {
  await waitAgentHealth();
  browser = spawn(process.env.CHROMIUM_PATH || 'chromium', [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-background-networking',
    '--disable-dev-shm-usage', '--window-size=1440,900', '--remote-debugging-port=0',
    `--user-data-dir=${profile}`, `--load-extension=${root}`, 'about:blank'
  ], { stdio: ['ignore', 'ignore', 'pipe'] });

  const debuggerUrl = await new Promise((resolve, reject) => {
    let stderr = '';
    const timer = setTimeout(() => reject(new Error(`Chromium startup timeout: ${stderr.slice(-1000)}`)), 15000);
    browser.stderr.on('data', chunk => {
      stderr += chunk;
      const m = stderr.match(/DevTools listening on (ws:\/\/\S+)/);
      if (m) { clearTimeout(timer); resolve(m[1]); }
    });
    browser.once('error', reject);
  });

  ws = new WebSocket(debuggerUrl);
  await new Promise((resolve, reject) => { ws.addEventListener('open', resolve, { once: true }); ws.addEventListener('error', reject, { once: true }); });

  let nextId = 0;
  const pending = new Map();
  const rpc = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = ++nextId;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('CDP timeout: ' + method)); }, 12000);
    pending.set(id, { resolve, reject, timer });
    ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });

  ws.addEventListener('message', event => {
    const msg = JSON.parse(event.data);
    if (msg.id) {
      const p = pending.get(msg.id);
      if (!p) return;
      pending.delete(msg.id);
      clearTimeout(p.timer);
      msg.error ? p.reject(new Error(JSON.stringify(msg.error))) : p.resolve(msg.result);
      return;
    }
    if (msg.method === 'Fetch.requestPaused') {
      const { requestId, request, resourceType } = msg.params;
      const url = new URL(request.url);
      let body = '{}', type = 'application/json';
      if (resourceType === 'Document') { body = fixtureHtml; type = 'text/html; charset=utf-8'; }
      else if (url.hostname === 'translate.googleapis.com') { body = JSON.stringify([[['I ended up eating all the cake yesterday.', '昨日ケーキを全部食べてしまった。']]]); }
      rpc('Fetch.fulfillRequest', {
        requestId, responseCode: 200,
        responseHeaders: [{ name: 'Content-Type', value: type }],
        body: Buffer.from(body).toString('base64')
      }, msg.sessionId).catch(() => {});
    }
  });

  const evaluate = async (sessionId, expression) => {
    const r = await rpc('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails));
    return r.result.value;
  };
  const until = async (fn, label) => {
    const end = Date.now() + 15000;
    let last;
    while (Date.now() < end) {
      last = await fn();
      if (last) return last;
      await delay(50);
    }
    throw new Error(`Timed out waiting for ${label}: ${JSON.stringify(last)}`);
  };

  // Discover extension ID from service worker
  const worker = await until(async () => {
    const { targetInfos } = await rpc('Target.getTargets');
    return targetInfos.find(t => t.type === 'service_worker' && t.url.endsWith('/background.js'));
  }, 'extension service worker');
  const extId = new URL(worker.url).host;

  // 3. Test Options UI: Test Agent + Save Settings + responsive layout check
  const { targetId: optTarget } = await rpc('Target.createTarget', { url: `chrome-extension://${extId}/options.html` });
  const { sessionId: optSession } = await rpc('Target.attachToTarget', { targetId: optTarget, flatten: true });
  await rpc('Runtime.enable', {}, optSession);
  await until(() => evaluate(optSession, 'document.readyState === "complete" && document.getElementById("settings-save-state")?.textContent === "No pending changes" && !!document.getElementById("voice-agent-url")'), 'options ready');

  await evaluate(optSession, `(() => {
    const url = document.getElementById('voice-agent-url');
    url.value = 'http://127.0.0.1:${agentPort}';
    url.dispatchEvent(new Event('input'));
    document.getElementById('test-voice-agent-btn').click();
  })()`);
  let lastStatusText = '';
  try {
    await until(async () => {
      lastStatusText = await evaluate(optSession, 'document.getElementById("voice-agent-status-text").textContent');
      return lastStatusText.includes('Live Voice Agent is online');
    }, 'Test Agent online status');
  } catch (e) {
    throw new Error(`${e.message} (statusText=${JSON.stringify(lastStatusText)})`);
  }

  for (const width of [1440, 420]) {
    await rpc('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false }, optSession);
    assert.equal(await evaluate(optSession, 'document.documentElement.scrollWidth <= innerWidth'), true, `Options must not overflow at ${width}px`);
  }
  await rpc('Emulation.clearDeviceMetricsOverride', {}, optSession);

  await evaluate(optSession, 'document.getElementById("save-settings-btn").click()');
  await until(() => evaluate(optSession, 'document.getElementById("settings-save-state").textContent.includes("No pending changes")'), 'Settings saved');

  // 4. Test Live Voice Agent on intercepted watch page
  const { targetId: watchTarget } = await rpc('Target.createTarget', { url: 'about:blank' });
  const { sessionId: watchSession } = await rpc('Target.attachToTarget', { targetId: watchTarget, flatten: true });
  await rpc('Page.enable', {}, watchSession);
  await rpc('Runtime.enable', {}, watchSession);
  await rpc('Fetch.enable', { patterns: [{ urlPattern: 'https://www.netflix.com/*' }, { urlPattern: 'https://translate.googleapis.com/*' }] }, watchSession);
  await rpc('Page.navigate', { url: 'https://www.netflix.com/watch/80000001' }, watchSession);

  await until(() => evaluate(watchSession, '!!document.getElementById("linguaplay-voice-btn")'), 'Live button injected in player bar');

  // Load Japanese subtitle cue via local file input + start video playback
  await evaluate(watchSession, `(() => {
    const input = document.getElementById('linguaplay-manual-sub-input');
    const file = new File([${JSON.stringify(assSub)}], 'fixture.ass', { type: 'text/plain' });
    const dt = new DataTransfer();
    dt.items.add(file);
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    const v = document.querySelector('video');
    v.currentTime = 1.0;
    v.play().catch(() => {});
  })()`);
  await until(() => evaluate(watchSession, 'document.querySelectorAll(".linguaplay-yt-token").length > 0'), 'Japanese tokens rendered');

  // Click Live button -> connects through background.js WebSocket relay to native/voice_agent_service.py
  await evaluate(watchSession, 'document.getElementById("linguaplay-voice-btn").click()');
  await until(() => evaluate(watchSession, 'document.getElementById("linguaplay-voice-btn").getAttribute("data-voice-state") === "listening"'), 'Live button connected & listening');
  await delay(150);

  // Fast-path voice command injected via test harness stdin: set playback speed to 0.75x
  agentProc.stdin.write('Slow down to 0.75x\n');
  await until(() => evaluate(watchSession, 'Math.abs(document.querySelector("video").playbackRate - 0.75) < 0.01'), 'voice fast-path updated video playbackRate');
  assert.equal(llmRequests.length, 0, 'Fast-path command must skip LLM round-trip');

  // Ask after the subtitle has disappeared without moving back to it.
  await evaluate(watchSession, `(() => {
    const video = document.querySelector('video');
    video.pause();
    video.currentTime = 10.75;
  })()`);
  await until(() => evaluate(watchSession, 'document.querySelectorAll(".linguaplay-yt-token").length === 0'), 'Subtitle gap reached');
  agentProc.stdin.write('Can you explain the whole sentence?\n');
  await until(() => evaluate(watchSession, 'document.getElementById("lp-chat-messages")?.textContent?.includes("adds regret")'), 'Sensei chat received live voice reply');
  assert.equal(llmRequests.length, 1);
  assert.ok(llmRequests[0].messages.at(-1).content.includes('昨日ケーキを全部食べてしまった。'), 'Grounded subtitle must reach LLM');
  assert.ok(Math.abs(await evaluate(watchSession, 'document.querySelector("video").currentTime') - 10.75) < 0.05, 'Explanation must not seek');

  // Select multiple words using the same two-click path available to mouse, keyboard and touch.
  await evaluate(optSession, `chrome.storage.local.set({
    linguaplay_9router_url: 'http://127.0.0.1:${llmPort}/v1', linguaplay_9router_model: 'test-sensei'
  })`);
  await evaluate(watchSession, 'document.querySelector("video").currentTime = 1');
  await until(() => evaluate(watchSession, 'document.querySelectorAll(".linguaplay-yt-token").length >= 3'), 'Subtitle returns');
  const phrase = await evaluate(watchSession, `(() => {
    const words = () => document.querySelectorAll('.linguaplay-yt-token');
    words()[2].click();
    document.getElementById('lp-select-phrase').click();
    words()[0].click();
    return Array.from(document.querySelectorAll('.linguaplay-yt-token[aria-pressed="true"]'), word => word.dataset.word).join('');
  })()`);
  assert.ok(phrase.length >= 3);
  assert.equal(await evaluate(watchSession, 'document.querySelectorAll(".linguaplay-yt-token[aria-pressed=true]").length'), 3);
  assert.equal(await evaluate(watchSession, 'document.getElementById("lp-active-word").textContent'), phrase);
  assert.equal(await evaluate(watchSession, 'document.activeElement.id'), 'lp-chat-input');
  assert.equal(await evaluate(watchSession, 'document.getElementById("lp-quick-anki-btn").getClientRects().length'), 0);

  await evaluate(watchSession, `(() => {
    document.getElementById('lp-chat-input').value = 'Why?';
    document.getElementById('lp-chat-send-btn').click();
  })()`);
  await until(() => evaluate(watchSession, 'document.getElementById("lp-chat-messages").textContent.includes("work together")'), 'Phrase answer from typed chat');
  const typedPrompt = llmRequests.at(-1);
  assert.ok(typedPrompt.messages[0].content.includes(`Selected Phrase: "${phrase}"`));
  assert.ok(typedPrompt.messages[0].content.includes('昨日ケーキを全部食べてしまった。'));
  assert.equal(typedPrompt.messages.at(-1).content, 'Why?');

  agentProc.stdin.write('Is this casual?\n');
  await until(() => llmRequests.length === 3, 'Selected phrase sent to live tutor');
  assert.ok(llmRequests.at(-1).messages.at(-1).content.includes(`Selected phrase: "${phrase}"`));
  await until(() => evaluate(watchSession, 'document.getElementById("lp-chat-messages").textContent.includes("Is this casual?")'), 'Phrase answer from live tutor');
  await evaluate(watchSession, 'document.getElementById("lp-dismiss-btn").click()');
  assert.equal(await evaluate(watchSession, 'document.querySelectorAll(".linguaplay-yt-token[aria-pressed=true]").length'), 0);

  await rpc('Emulation.setDeviceMetricsOverride', { width: 420, height: 900, deviceScaleFactor: 1, mobile: false }, watchSession);
  await evaluate(watchSession, `(() => {
    const words = document.querySelectorAll('.linguaplay-yt-token');
    words[0].click();
    words[2].focus();
    words[2].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true }));
  })()`);
  assert.equal(await evaluate(watchSession, 'document.getElementById("lp-active-word").textContent'), phrase);
  assert.equal(await evaluate(watchSession, 'document.activeElement.id'), 'lp-chat-input');
  assert.equal(await evaluate(watchSession, 'document.documentElement.scrollWidth <= innerWidth'), true);
  await evaluate(watchSession, 'document.getElementById("lp-dismiss-btn").click()');
  await rpc('Emulation.clearDeviceMetricsOverride', {}, watchSession);

  // Click Live again -> disconnects cleanly
  await evaluate(watchSession, 'document.getElementById("linguaplay-voice-btn").click()');
  await until(() => evaluate(watchSession, 'document.getElementById("linguaplay-voice-btn").getAttribute("data-voice-state") === "off"'), 'Live button disconnected');

  console.log(JSON.stringify({
    ok: true,
    optionsTestAgent: true,
    watchLiveConnect: true,
    fastPathSpeedControl: true,
    groundedTutorTurnInDrawer: true,
    phraseSelectionForChatAndVoice: true,
    cleanDisconnect: true
  }, null, 2));
} finally {
  try { agentProc?.stdin?.end(); } catch {}
  try { ws?.close(); } catch {}
  try { browser?.kill('SIGTERM'); } catch {}
  try { agentProc?.kill('SIGTERM'); } catch {}
  try { mockLlm.close(); } catch {}
  await rm(profile, { recursive: true, force: true }).catch(() => {});
}
