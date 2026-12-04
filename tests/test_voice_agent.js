'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const voiceAgent = require('../js/voice-agent.js');

const ROOT = path.resolve(__dirname, '..');

test('buildVoiceContextPayload clamps strings, grammar list, and playbackRate', () => {
  const ctx = voiceAgent.buildVoiceContextPayload({
    videoTitle: '  Episode 1\n  ',
    sentence: '昨日ケーキを全部食べてしまった。',
    activeWord: '食べてしまった',
    furigana: 'たべてしまった',
    romaji: 'tabete shimatta',
    grammarMatches: [
      { level: 'N4', pattern: '〜てしまう', meaning: 'completion/regret' },
      { level: 'N5', pattern: '' },
      { level: 'N3', pattern: 'p2', meaning: 'm2' },
      { level: 'N2', pattern: 'p3', meaning: 'm3' },
      { level: 'N1', pattern: 'p4', meaning: 'm4' },
      { level: 'N1', pattern: 'p5', meaning: 'm5' }
    ],
    playbackRate: 9
  });
  assert.equal(ctx.videoTitle, 'Episode 1');
  assert.equal(ctx.playbackRate, 4);
  assert.equal(ctx.grammarMatches.length, 3);
  assert.equal(ctx.grammarMatches[0].pattern, '〜てしまう');
});

test('executeVoiceToolCall validates arguments and dispatches all supported tools', async () => {
  const calls = [];
  const actions = {
    pauseVideo: () => { calls.push('pause'); return true; },
    playVideo: () => { calls.push('play'); return true; },
    replayCurrentLine: () => { calls.push('replay'); return true; },
    seekRelative: (s) => { calls.push(['seek', s]); return true; },
    setPlaybackRate: (r) => { calls.push(['rate', r]); return true; },
    saveAnkiCard: async (w) => { calls.push(['anki', w]); return { ok: true, result: 'Added' }; },
    markWordStatus: (w, st) => { calls.push(['status', w, st]); return true; }
  };

  assert.equal((await voiceAgent.executeVoiceToolCall('pause_video', {}, actions)).ok, true);
  assert.equal((await voiceAgent.executeVoiceToolCall('play_video', {}, actions)).ok, true);
  assert.equal((await voiceAgent.executeVoiceToolCall('replay_current_line', {}, actions)).ok, true);
  assert.equal((await voiceAgent.executeVoiceToolCall('seek_relative', { seconds: -999 }, actions)).result, 'seeked -60s');
  assert.equal((await voiceAgent.executeVoiceToolCall('set_playback_rate', { rate: 75 }, actions)).result, 'rate 0.75');
  assert.equal((await voiceAgent.executeVoiceToolCall('save_anki_card', { word: '懐かしい' }, actions)).ok, true);
  assert.equal((await voiceAgent.executeVoiceToolCall('mark_word_status', { word: '諦める', status: 'known' }, actions)).ok, true);
  assert.equal((await voiceAgent.executeVoiceToolCall('mark_word_status', { word: '諦める', status: 'bogus' }, actions)).ok, false);
  assert.equal((await voiceAgent.executeVoiceToolCall('run_shell', { command: 'id' }, actions)).ok, false);

  // Failure-specific speech when a player action returns false
  const failPause = await voiceAgent.executeVoiceToolCall('pause_video', {}, { pauseVideo: () => false });
  assert.equal(failPause.ok, false);
  assert.ok(!/paused\./i.test(failPause.spoken));
  const failReplay = await voiceAgent.executeVoiceToolCall('replay_current_line', {}, { replayCurrentLine: async () => false });
  assert.equal(failReplay.ok, false);
  assert.ok(!/replaying/i.test(failReplay.spoken));

  assert.deepEqual(calls, [
    'pause', 'play', 'replay',
    ['seek', -60], ['rate', 0.75],
    ['anki', '懐かしい'], ['status', '諦める', 'known']
  ]);
});

test('background worker enforces sender/permissions on TEST_VOICE_AGENT and relays WebSocket port', async () => {
  let onMessageCb = null;
  let onConnectCb = null;
  const storageState = {
    linguaplay_voice_agent_url: 'http://127.0.0.1:8787',
    linguaplay_voice_agent_autostart: false
  };
  const createdSockets = [];
  const modelRequests = [];
  const agentStarts = [];
  let agentOnline = true;
  let agentModel = 'qwen3-1.7b';

  class FakeWebSocket {
    static OPEN = 1;
    static CLOSED = 3;
    constructor(url) {
      this.url = url;
      this.readyState = 0;
      this.sent = [];
      this.listeners = new Map();
      createdSockets.push(this);
      queueMicrotask(() => {
        this.readyState = FakeWebSocket.OPEN;
        this._emit('open', {});
      });
    }
    addEventListener(type, fn) {
      const list = this.listeners.get(type) || [];
      list.push(fn);
      this.listeners.set(type, list);
    }
    _emit(type, ev) {
      for (const fn of this.listeners.get(type) || []) fn(ev);
    }
    send(data) { this.sent.push(data); }
    close() {
      this.readyState = FakeWebSocket.CLOSED;
      this._emit('close', {});
    }
  }

  const sandbox = {
    URL,
    AbortSignal,
    TextEncoder,
    WebSocket: FakeWebSocket,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    fetch: async () => {
      if (!agentOnline) throw new Error('Agent is offline');
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, service: 'linguaplay-voice-agent', state: 'listening', audio: true, llmModel: agentModel })
      };
    },
    chrome: {
      action: { onClicked: { addListener() {} } },
      permissions: { contains: async () => false },
      storage: {
        local: {
          get(keys, cb) {
            const out = {};
            for (const k of Array.isArray(keys) ? keys : Object.keys(storageState)) {
              if (k in storageState) out[k] = storageState[k];
            }
            if (cb) cb(out);
            return Promise.resolve(out);
          },
          set(obj, cb) { Object.assign(storageState, obj); if (cb) cb(); return Promise.resolve(); }
        }
      },
      runtime: {
        id: 'abcdefghijklmnopabcdefghijklmnop',
        getURL: p => `chrome-extension://abcdefghijklmnopabcdefghijklmnop/${p}`,
        onInstalled: { addListener() {} },
        onMessage: { addListener(cb) { onMessageCb = cb; } },
        onConnect: { addListener(cb) { onConnectCb = cb; } },
        sendNativeMessage(host, message, callback) {
          if (message.action === 'ensure_voice_agent') {
            agentStarts.push([host, message.port]);
            agentOnline = true;
            agentModel = 'linguaplay-voice-q4-k-m';
          } else {
            modelRequests.push([host, message.action]);
          }
          callback({ success: true });
        }
      }
    }
  };

  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'background.js'), 'utf8'), sandbox);
  assert.equal(typeof onMessageCb, 'function');
  assert.equal(typeof onConnectCb, 'function');

  const modelSender = { id: sandbox.chrome.runtime.id, url: sandbox.chrome.runtime.getURL('options.html'), frameId: 0 };
  const installModel = { action: 'INSTALL_VOICE_MODEL' };
  const sendModel = (request, sender) => new Promise(resolve => onMessageCb(request, sender, resolve));
  assert.equal((await sendModel(installModel, { ...modelSender, url: 'https://www.youtube.com/watch?v=abc' })).success, false);
  assert.equal((await sendModel(installModel, { ...modelSender, frameId: 1 })).success, false);
  assert.equal((await sendModel({ ...installModel, model: '/tmp/custom.gguf' }, modelSender)).success, false);
  assert.deepEqual(modelRequests, []);
  assert.equal((await sendModel(installModel, modelSender)).success, true);
  assert.deepEqual(modelRequests, [['com.linguaplay.server', 'install_voice_model']]);

  // 1. Untrusted sender rejected on TEST_VOICE_AGENT
  const untrusted = await new Promise(resolve => {
    onMessageCb({ action: 'TEST_VOICE_AGENT' }, { id: 'other-ext', url: 'https://evil.example/' }, resolve);
  });
  assert.equal(untrusted.success, false);

  // 2. Trusted YouTube watch sender passes loopback health check
  const healthy = await new Promise(resolve => {
    onMessageCb({ action: 'TEST_VOICE_AGENT' }, { id: 'abcdefghijklmnopabcdefghijklmnop', url: 'https://www.youtube.com/watch?v=abc' }, resolve);
  });
  assert.equal(healthy.success, true);
  assert.equal(healthy.audio, true);
  assert.equal(healthy.llmModel, 'qwen3-1.7b');

  // 2b. Options URL validation rejects non-HTTP schemes and embedded credentials
  for (const badUrl of ['ws://127.0.0.1:8787', 'ftp://127.0.0.1:8787', 'http://user:pass@127.0.0.1:8787']) {
    const res = await new Promise(resolve => {
      onMessageCb({ action: 'TEST_VOICE_AGENT', url: badUrl }, { id: 'abcdefghijklmnopabcdefghijklmnop', url: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/options.html' }, resolve);
    });
    assert.equal(res.success, false, badUrl);
  }

  agentOnline = false;
  const testAgent = (sender, url = storageState.linguaplay_voice_agent_url) =>
    new Promise(resolve => onMessageCb({ action: 'TEST_VOICE_AGENT', url }, sender, resolve));
  assert.equal((await testAgent(modelSender)).success, false);
  storageState.linguaplay_voice_agent_autostart = true;
  assert.equal((await testAgent(modelSender, 'http://127.0.0.1:8788')).success, false);
  assert.equal((await testAgent({ ...modelSender, frameId: 1 })).success, false);
  assert.equal((await testAgent({ ...modelSender, url: 'https://www.youtube.com/watch?v=abc' })).success, false);
  assert.deepEqual(agentStarts, []);
  const concurrentTests = await Promise.all([testAgent(modelSender), testAgent(modelSender)]);
  for (const startedAgent of concurrentTests) {
    assert.equal(startedAgent.success, true);
    assert.equal(startedAgent.llmModel, 'linguaplay-voice-q4-k-m');
  }
  assert.equal((await testAgent(modelSender)).success, true);
  assert.deepEqual(agentStarts, [['com.linguaplay.server', 8787]]);

  // 3. Untrusted port is immediately disconnected
  let badDisconnected = false;
  onConnectCb({
    name: 'linguaplay-voice-agent',
    sender: { id: 'other-ext', url: 'https://evil.example/' },
    disconnect() { badDisconnected = true; },
    postMessage() {},
    onMessage: { addListener() {} },
    onDisconnect: { addListener() {} }
  });
  assert.equal(badDisconnected, true);
  assert.equal(createdSockets.length, 0);

  // 4. Trusted port opens WS, relays outbound/inbound messages, and pauses + closes on disconnect
  const portMessages = [];
  let portMsgCb = null;
  let portDisconnectCb = null;
  onConnectCb({
    name: 'linguaplay-voice-agent',
    sender: { id: 'abcdefghijklmnopabcdefghijklmnop', url: 'https://www.youtube.com/watch?v=abc' },
    disconnect() {},
    postMessage(msg) { portMessages.push(msg); },
    onMessage: { addListener(cb) { portMsgCb = cb; } },
    onDisconnect: { addListener(cb) { portDisconnectCb = cb; } }
  });

  portMsgCb({ type: 'cmd', cmd: 'start' });
  await new Promise(r => setTimeout(r, 20));
  assert.equal(createdSockets.length, 1);
  assert.equal(createdSockets[0].url, 'ws://127.0.0.1:8787/ws');
  assert.ok(createdSockets[0].sent.includes(JSON.stringify({ type: 'cmd', cmd: 'start' })));

  createdSockets[0]._emit('message', { data: JSON.stringify({ type: 'state', state: 'listening', detail: 'Listening...' }) });
  assert.ok(portMessages.some(m => m.type === 'state' && m.state === 'listening'));

  portDisconnectCb();
  assert.ok(createdSockets[0].sent.includes(JSON.stringify({ type: 'cmd', cmd: 'pause' })));
  assert.equal(createdSockets[0].readyState, FakeWebSocket.CLOSED);
});
