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

test('local AI mode routes hybrid and all-local tasks through the local voice agent /v1 relay', async () => {
  let onMessageCb = null;
  const calls = [];
  const storageState = {
    linguaplay_9router_url: 'http://127.0.0.1:20128/v1',
    linguaplay_9router_model: 'ds/deepseek-chat',
    linguaplay_voice_agent_url: 'http://127.0.0.1:8787',
    linguaplay_voice_agent_autostart: false,
    linguaplay_local_ai_mode: 'hybrid'
  };

  let healthCtxSize = null;
  const sandbox = {
    URL,
    AbortSignal,
    TextEncoder,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    fetch: async (url, opts) => {
      calls.push({ url: String(url), method: opts?.method || 'GET', body: opts?.body ? JSON.parse(opts.body) : null });
      if (String(url).endsWith('/health')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true, service: 'linguaplay-voice-agent', state: 'idle', audio: false,
            llmModel: 'linguaplay-voice-q4-k-m', localChat: true,
            ...(healthCtxSize ? { ctxSize: healthCtxSize } : {})
          })
        };
      }
      if (String(url).startsWith('http://127.0.0.1:8787/v1/chat/completions')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ choices: [{ message: { content: '{"ok":true,"from":"local"}' } }] })
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ choices: [{ message: { content: '{"ok":true,"from":"9router"}' } }] })
      };
    },
    chrome: {
      action: { onClicked: { addListener() {} } },
      permissions: { contains: async () => true },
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
        getPlatformInfo() {},
        onInstalled: { addListener() {} },
        onMessage: { addListener(cb) { onMessageCb = cb; } },
        onConnect: { addListener() {} }
      }
    }
  };

  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'background.js'), 'utf8'), sandbox);
  const sender = { id: sandbox.chrome.runtime.id, url: 'https://www.youtube.com/watch?v=abc' };
  const callAi = (req) => new Promise(resolve => onMessageCb({ action: 'CALL_9ROUTER_AI', ...req }, sender, resolve));

  // Hybrid: music goes local
  const musicRes = await callAi({ messages: [{ role: 'user', content: 'song?' }], isJson: true, task: 'music' });
  assert.equal(musicRes.success, true);
  assert.equal(musicRes.backend, 'local');
  assert.equal(musicRes.content, '{"ok":true,"from":"local"}');

  // Hybrid: breakdown stays on 9Router when a model is configured
  const breakdownCloud = await callAi({ messages: [{ role: 'user', content: 'explain' }], isJson: true, sentenceExplanation: true, task: 'breakdown' });
  assert.equal(breakdownCloud.success, true);
  assert.equal(breakdownCloud.backend, undefined);
  assert.equal(breakdownCloud.content, '{"ok":true,"from":"9router"}');

  // Hybrid: breakdown falls back to local when no 9Router model is configured
  storageState.linguaplay_9router_model = '';
  const breakdownFallback = await callAi({ messages: [{ role: 'user', content: 'explain' }], isJson: true, sentenceExplanation: true, task: 'breakdown' });
  assert.equal(breakdownFallback.success, true);
  assert.equal(breakdownFallback.backend, 'local');

  // All-local: study_chat goes local even when a 9Router model is set
  storageState.linguaplay_9router_model = 'ds/deepseek-chat';
  storageState.linguaplay_local_ai_mode = 'all';
  const studyLocal = await callAi({ messages: [{ role: 'user', content: 'why?' }], isJson: false, task: 'study_chat' });
  assert.equal(studyLocal.success, true);
  assert.equal(studyLocal.backend, 'local');

  // Local context budgeting: retains system + newest turns and drops oldest history + orphaned assistant reply
  const longHistory = [
    { role: 'system', content: 'You are Sensei. Context Sentence: "昨日ケーキを食べた。"' },
  ];
  for (let i = 1; i <= 16; i++) {
    longHistory.push({ role: 'user', content: `Turn ${i} question: ${'日本語の文法について詳しく教えてください。'.repeat(12)}` });
    longHistory.push({ role: 'assistant', content: `Turn ${i} answer: ${'This explains the particle nuance in detail. '.repeat(24)}` });
  }
  longHistory.push({ role: 'user', content: 'Latest follow-up question?' });
  const budgetedRes = await callAi({ messages: longHistory, isJson: false, task: 'study_chat' });
  assert.equal(budgetedRes.success, true);
  const lastLocalReq = calls.filter(c => c.url.includes('/v1/chat/completions')).at(-1);
  assert.equal(lastLocalReq.body.max_tokens, 768);
  assert.equal(lastLocalReq.body.messages[0].role, 'system');
  assert.equal(lastLocalReq.body.messages.at(-1).content, 'Latest follow-up question?');
  assert.equal(lastLocalReq.body.messages[1].role, 'user');
  assert.ok(lastLocalReq.body.messages.length < longHistory.length, 'Oldest history turns must be trimmed');
  assert.ok(!lastLocalReq.body.messages.some(m => m.content.startsWith('Turn 1 ')), 'Oldest turn must be dropped');

  // Smaller server ctxSize (2048) budgets tighter than default 4096
  healthCtxSize = 2048;
  const compactRes = await callAi({ messages: longHistory, isJson: false, task: 'study_chat' });
  assert.equal(compactRes.success, true);
  const compactReq = calls.filter(c => c.url.includes('/v1/chat/completions')).at(-1);
  assert.ok(compactReq.body.messages.length < lastLocalReq.body.messages.length, '2048 ctxSize must keep fewer history turns than 4096');
});

test('voice trigger helpers normalize modes/keys, format labels, and match events', () => {
  assert.equal(voiceAgent.normalizeVoiceTriggerMode('push_to_talk'), 'push_to_talk');
  assert.equal(voiceAgent.normalizeVoiceTriggerMode('toggle_key'), 'toggle_key');
  assert.equal(voiceAgent.normalizeVoiceTriggerMode('invalid'), 'always');

  assert.equal(voiceAgent.normalizeVoiceTriggerKey('Space'), 'Space');
  assert.equal(voiceAgent.normalizeVoiceTriggerKey('AltRight'), 'AltRight');
  assert.equal(voiceAgent.normalizeVoiceTriggerKey('Escape'), 'KeyV');
  assert.equal(voiceAgent.formatVoiceTriggerKey('KeyV'), 'V');
  assert.equal(voiceAgent.formatVoiceTriggerKey('Backquote'), '`');
  assert.equal(voiceAgent.formatVoiceTriggerKey('AltRight'), 'Right Alt');

  assert.equal(voiceAgent.matchesVoiceTriggerEvent({ code: 'KeyV', ctrlKey: false, metaKey: false, altKey: false }, 'KeyV'), true);
  assert.equal(voiceAgent.matchesVoiceTriggerEvent({ code: 'KeyV', ctrlKey: true, metaKey: false, altKey: false }, 'KeyV'), false);
  assert.equal(voiceAgent.matchesVoiceTriggerEvent({ code: 'AltRight', ctrlKey: false, metaKey: false, altKey: true }, 'AltRight'), true);

  assert.equal(voiceAgent.formatVoiceStateLabel('paused', { triggerMode: 'push_to_talk', triggerKey: 'KeyV' }), 'Hold V');
  assert.equal(voiceAgent.formatVoiceStateLabel('paused', { triggerMode: 'toggle_key', triggerKey: 'Space' }), 'Press Space');
  assert.equal(voiceAgent.formatVoiceStateLabel('paused', { triggerMode: 'always', triggerKey: 'KeyV' }), 'Muted');
});
