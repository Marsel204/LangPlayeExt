'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { create, flush, response, root } = require('./perf/lib/shipped');

function runBridge(options = {}) {
  const source = fs.readFileSync(path.join(root, 'js/youtube-bridge.js'), 'utf8');
  const listeners = new Map();
  const dispatched = [];
  const polls = [];
  const calls = [];
  let tracklist = options.tracklist || [];
  let selected = options.selected || null;
  let audioTrack = options.audioTrack ?? null;
  let playerResponse = options.playerResponse ?? null;
  let videoId = options.videoId ?? 'vid_test';
  let ccEnabled = options.ccEnabled ?? false;

  const player = {
    loadModule(name) { calls.push(['load', name]); },
    getOption(_module, key) { return key === 'tracklist' ? tracklist : selected; },
    setOption(_module, _key, track) { calls.push(['track', track]); selected = track; },
    getAudioTrack() { return audioTrack; },
    getPlayerResponse() { return playerResponse; },
    getVideoData() { return { video_id: videoId }; },
  };
  const cc = {
    getAttribute(attr) { return attr === 'aria-pressed' ? String(ccEnabled) : null; },
    click() { calls.push(['CC']); ccEnabled = !ccEnabled; },
  };
  const sandbox = {
    console: { log() {}, warn() {}, error() {} },
    URLSearchParams,
    window: {
      location: { search: `?v=${videoId}`, href: `https://www.youtube.com/watch?v=${videoId}` },
      ytInitialPlayerResponse: options.initialPlayerResponse ?? null,
      addEventListener(name, callback) {
        if (!listeners.has(name)) listeners.set(name, []);
        listeners.get(name).push(callback);
      },
      dispatchEvent(event) {
        dispatched.push(event);
        for (const fn of listeners.get(event.type) || []) fn(event);
      },
    },
    document: {
      getElementById(id) { return id === 'movie_player' ? player : null; },
      querySelector(selector) { return selector === '.ytp-subtitles-button' ? cc : null; },
      addEventListener() {},
    },
    CustomEvent: class {
      constructor(type, opts = {}) { this.type = type; this.detail = opts.detail; }
    },
    setInterval(callback) { polls.push(callback); },
    setTimeout() {},
  };

  vm.runInNewContext(source, sandbox);
  return {
    sandbox,
    calls,
    dispatched,
    poll: () => polls.forEach(fn => fn()),
    requestSwitch: (detail = { languageCode: 'ja' }) =>
      sandbox.window.dispatchEvent({ type: 'LINGUAPLAY_REQUEST_TRACK_SWITCH', detail }),
    queryAudioState: () =>
      sandbox.window.dispatchEvent({ type: 'LINGUAPLAY_QUERY_AUDIO_STATE', detail: {} }),
    get selected() { return selected; },
    set selected(v) { selected = v; },
    get ccEnabled() { return ccEnabled; },
    set ccEnabled(v) { ccEnabled = v; },
    set audioTrack(v) { audioTrack = v; },
    set tracklist(v) { tracklist = v; },
    set playerResponse(v) { playerResponse = v; },
    set videoId(v) {
      videoId = v;
      sandbox.window.location = { search: `?v=${v}`, href: `https://www.youtube.com/watch?v=${v}` };
    },
  };
}

test('bridge does not switch to translated Japanese captions when video audio is English (a.en ASR)', () => {
  const englishManual = { languageCode: 'en', vssId: '.en', name: { simpleText: 'English' } };
  const englishAsr = { languageCode: 'en', vssId: 'a.en', kind: 'asr', name: { simpleText: 'English (auto-generated)' } };
  const japaneseTranslated = { languageCode: 'ja', vssId: '.ja', name: { simpleText: 'Japanese' } };
  const b = runBridge({
    videoId: 'dQw4w9WgXcQ',
    tracklist: [englishManual, englishAsr, japaneseTranslated],
    selected: englishManual,
    ccEnabled: false,
  });

  b.poll();
  b.requestSwitch({ languageCode: 'ja' });

  assert.equal(b.selected, englishManual, 'English captions must remain untouched on English-audio video');
  assert.equal(b.ccEnabled, false, 'CC button must not be forced on for English-audio video');
  assert.equal(b.calls.some(c => c[0] === 'track'), false, 'setOption must not be called for English-audio video');
  const audioEvents = b.dispatched.filter(e => e.type === 'LINGUAPLAY_AUDIO_STATE');
  assert.ok(audioEvents.length >= 1, 'Bridge must publish audio language state');
  assert.equal(audioEvents.at(-1).detail.status, 'non-ja');
  assert.equal(audioEvents.at(-1).detail.lang, 'en');
});

test('bridge follows live multi-audio track switches between English and Japanese dubs', () => {
  const english = { languageCode: 'en', vssId: '.en' };
  const englishAsr = { languageCode: 'en', vssId: 'a.en', kind: 'asr' };
  const japanese = { languageCode: 'ja', vssId: '.ja' };
  const b = runBridge({
    videoId: '0e3GPea1Tyg',
    tracklist: [english, englishAsr, japanese],
    selected: english,
    audioTrack: { id: 'en-US.4', displayName: 'English original' },
    ccEnabled: false,
  });

  // Playing English audio track: must NOT switch to Japanese captions.
  b.poll();
  assert.equal(b.selected, english);
  assert.equal(b.ccEnabled, false);
  assert.equal(b.dispatched.filter(e => e.type === 'LINGUAPLAY_AUDIO_STATE').at(-1)?.detail?.status, 'non-ja');

  // User switches audio track to Japanese dub (wrapped in Closure-obfuscated property).
  b.audioTrack = { x: { id: 'ja.3', name: 'Japanese' } };
  b.poll();
  assert.equal(b.selected, japanese, 'Switching to Japanese audio dub should activate Japanese captions');
  assert.equal(b.ccEnabled, true);
  assert.equal(b.dispatched.filter(e => e.type === 'LINGUAPLAY_AUDIO_STATE').at(-1)?.detail?.status, 'ja');

  // User switches back to English audio track.
  b.audioTrack = { x: { id: 'en-US.4', name: 'English original' } };
  b.poll();
  assert.equal(b.dispatched.filter(e => e.type === 'LINGUAPLAY_AUDIO_STATE').at(-1)?.detail?.status, 'non-ja');
});

test('bridge never forces {languageCode: "ja"} or clicks CC when no Japanese track exists', () => {
  const englishAsr = { languageCode: 'en', vssId: 'a.en', kind: 'asr' };
  const b = runBridge({
    videoId: 'eng_only',
    tracklist: [englishAsr],
    selected: englishAsr,
    ccEnabled: false,
  });

  b.poll();
  b.requestSwitch({ languageCode: 'ja' });

  assert.equal(b.selected, englishAsr);
  assert.equal(b.ccEnabled, false);
  assert.equal(b.calls.some(c => c[0] === 'track'), false);
});

test('isJapaneseTrack / findJapaneseCaptionTrack rejects non-Japanese tracks with "ja" substrings or translations', async () => {
  const h = await create();
  const falsePositives = [
    { languageCode: 'en', vssId: '.en.javascript', name: { simpleText: 'English (JavaScript)' } },
    { languageCode: 'en', vssId: '.en', name: { simpleText: 'English (Japan)' } },
    { languageCode: 'en', vssId: '.en', translationLanguage: { languageCode: 'ja' } },
    { languageCode: 'ja', vssId: 't.en.ja' },
    { languageCode: 'ja', name: { simpleText: 'English >> Japanese' } },
    { vssId: 't.en.ja' },
    { vssId: '.pa.punjabi' },
    { vssId: '.en.ninja' },
    { languageCode: 'jam' },
    { languageCode: 'jav' },
    { name: { simpleText: 'English >> Japanese' } },
    { name: '英語 → 日本語' },
  ];

  for (const track of falsePositives) {
    assert.equal(
      h.findJapaneseCaptionTrack([track]),
      null,
      `Must not treat non-Japanese track as Japanese: ${JSON.stringify(track)}`
    );
  }

  // Positive controls
  for (const track of [
    { languageCode: 'ja', vssId: '.ja' },
    { languageCode: 'ja-JP', vssId: '.ja-JP' },
    { vssId: 'a.ja', kind: 'asr' },
    { name: { simpleText: '日本語' } },
  ]) {
    assert.ok(h.findJapaneseCaptionTrack([track]), `Valid Japanese track must match: ${JSON.stringify(track)}`);
  }
});

test('content.js skips translated Japanese captions, auto-lyrics, and live captions on English-audio YouTube videos', async () => {
  const vttJa = 'WEBVTT\n\n00:00:00.000 --> 00:00:05.000\n決して諦めない\n';
  const innertubeEnglishWithJaSub = {
    videoDetails: { videoId: 'dQw4w9WgXcQ', title: 'Rick Astley - Never Gonna Give You Up' },
    captions: {
      playerCaptionsTracklistRenderer: {
        audioTracks: [{ captionTrackIndices: [0, 1, 2], defaultCaptionTrackIndex: 0 }],
        defaultAudioTrackIndex: 0,
        captionTracks: [
          { baseUrl: 'https://fixture.invalid/en?v=dQw4w9WgXcQ', languageCode: 'en', vssId: '.en' },
          { baseUrl: 'https://fixture.invalid/aen?v=dQw4w9WgXcQ', languageCode: 'en', vssId: 'a.en', kind: 'asr' },
          { baseUrl: 'https://fixture.invalid/ja?v=dQw4w9WgXcQ', languageCode: 'ja', vssId: '.ja' },
        ],
      },
    },
  };

  const h = await create({}, {
    fetch: async c => {
      if (c.category === 'captions') return response({}, vttJa);
      if (c.category === 'innertube') return response(innertubeEnglishWithJaSub);
      if (c.url.includes('/ja')) return response({}, vttJa);
      return response({}, '', false);
    },
    message: req => {
      if (req.action === 'FETCH_LRCLIB_LYRICS') {
        return { success: true, trackName: 'Bogus', syncedLyrics: '[00:00.00]関係ない歌詞' };
      }
      if (req.action === 'CALL_9ROUTER_AI') {
        return { success: true, content: JSON.stringify({ trackName: 'Bogus', artistName: 'Bogus' }) };
      }
      return undefined;
    },
  });

  h.document.title = 'Rick Astley - Never Gonna Give You Up - YouTube';
  h.document.scripts = [{
    textContent: `var ytInitialPlayerResponse = ${JSON.stringify(innertubeEnglishWithJaSub)};`
  }];
  h.navigate('dQw4w9WgXcQ');
  await h.checkAndInitVideo();
  await flush();

  assert.equal(h.timeline().length, 0, 'Must not load translated Japanese subtitles on an English-audio video');
  assert.equal(h.messages.some(m => m.action === 'FETCH_LRCLIB_LYRICS'), false, 'Must not auto-search lyrics on a confirmed non-Japanese video');
  assert.equal(h.messages.some(m => m.action === 'CALL_9ROUTER_AI'), false, 'Must not call AI song identification on a confirmed non-Japanese video');

  // Live caption observer must also ignore Japanese/CJK text on a confirmed English-audio video.
  h.segment.textContent = '決して諦めない';
  const observer = h.observers.findLast(o => o.connected);
  observer?.deliver([{ type: 'childList', target: h.caption, addedNodes: [h.segment] }]);
  await flush();
  assert.equal(h.snapshot().renderedSentence, '', 'Live captions must not render Japanese overlay on an English-audio video');
});

test('content.js skips translated Japanese captions when Innertube reports English defaultAudioTrackIndex', async () => {
  const vttJa = 'WEBVTT\n\n00:00:00.000 --> 00:00:05.000\nニューラルネットワークとは\n';
  const innertubeMultiAudio = {
    videoDetails: { videoId: 'aircAruvnKk', title: 'But what is a neural network?' },
    captions: {
      playerCaptionsTracklistRenderer: {
        audioTracks: [
          { captionTrackIndices: [0, 1], audioTrackId: 'fr.3' },
          { captionTrackIndices: [0, 1], audioTrackId: 'en-US.4' },
        ],
        defaultAudioTrackIndex: 1,
        captionTracks: [
          { baseUrl: 'https://fixture.invalid/en?v=aircAruvnKk', languageCode: 'en', vssId: '.en' },
          { baseUrl: 'https://fixture.invalid/ja?v=aircAruvnKk', languageCode: 'ja', vssId: '.ja' },
        ],
      },
    },
  };

  const h = await create({}, {
    fetch: async c => {
      if (c.category === 'innertube') return response(innertubeMultiAudio);
      if (c.url.includes('/ja')) return response({}, vttJa);
      return response({}, '', false);
    },
    message: req => req.action === 'FETCH_LRCLIB_LYRICS'
      ? { success: true, syncedLyrics: '[00:00.00]関係ない歌詞' }
      : undefined,
  });

  h.document.title = 'But what is a neural network? - YouTube';
  h.navigate('aircAruvnKk');
  await h.checkAndInitVideo();
  await flush();

  assert.equal(h.timeline().length, 0, 'Must not install Japanese captions when defaultAudioTrackIndex is en-US');
  assert.equal(h.messages.some(m => m.action === 'FETCH_LRCLIB_LYRICS'), false);
});

test('content.js clears auto-loaded captions when multi-audio switches from Japanese to English, but keeps manual subs', async () => {
  const vttJa = 'WEBVTT\n\n00:00:00.000 --> 00:00:05.000\n日本語の吹き替え\n';
  const h = await create({}, {
    fetch: async c => c.category === 'captions' ? response({}, vttJa) : response({}, '', false),
  });

  h.navigate('multi01');
  h.window.dispatchEvent({ type: 'LINGUAPLAY_AUDIO_STATE', detail: { videoId: 'multi01', status: 'ja', lang: 'ja', source: 'player-audio-track' } });
  await h.checkAndInitVideo();
  await flush();
  assert.equal(h.timeline().length, 1);

  // Switch audio track to English -> auto captions must clear.
  h.window.dispatchEvent({ type: 'LINGUAPLAY_AUDIO_STATE', detail: { videoId: 'multi01', status: 'non-ja', lang: 'en', source: 'player-audio-track' } });
  await flush();
  assert.equal(h.timeline().length, 0, 'Auto captions should clear when audio switches to English');
  assert.equal(h.snapshot().renderedSentence, '');

  // Manual file upload must survive non-Japanese audio state.
  const input = h.elements.get('linguaplay-manual-sub-input');
  input.files = [{ name: 'manual.vtt', text: async () => vttJa }];
  input.emit('change', { target: input });
  await flush();
  assert.equal(h.timeline().length, 1, 'Manual subtitle upload must stay active even on non-Japanese audio');
});

test('background.js rejects non-Japanese LRCLIB exact matches and Chinese-only Kugou lyrics', async () => {
  const bgCode = fs.readFileSync(path.join(root, 'background.js'), 'utf8');
  let messageListener = null;
  const mockChrome = {
    action: { onClicked: { addListener() {} } },
    runtime: {
      onInstalled: { addListener: () => {} },
      onMessage: { addListener: cb => { messageListener = cb; } },
      getURL: p => `chrome-extension://mock/${p}`,
    },
    tabs: { create: () => {} },
    storage: { local: { get: async () => ({}) } },
    permissions: { contains: async () => true },
  };
  new Function('chrome', bgCode)(mockChrome);

  const originalFetch = globalThis.fetch;
  try {
    // Case 1: Exact LRCLIB match is an English song -> must stop and NOT fall through to Kugou.
    const urls1 = [];
    globalThis.fetch = async url => {
      urls1.push(url);
      if (url.includes('lrclib.net/api/get')) {
        return {
          ok: true,
          json: async () => ({
            trackName: 'Shape of You',
            artistName: 'Ed Sheeran',
            syncedLyrics: '[00:10.00]The club isn\'t the best place to find a lover',
          }),
        };
      }
      return { ok: false, status: 404 };
    };
    const res1 = await new Promise(resolve => {
      messageListener({
        action: 'FETCH_LRCLIB_LYRICS',
        trackName: 'Shape of You',
        artistName: 'Ed Sheeran',
        query: 'Ed Sheeran Shape of You',
      }, { id: 'mock-id' }, resolve);
    });
    assert.equal(res1.success, false, 'English exact match must not be returned as Japanese lyrics');
    assert.equal(urls1.some(u => u.includes('kugou.com')), false, 'Must not fall back to Kugou after exact English match');

    // Case 2: LRCLIB has no match and Kugou returns pure Chinese Hanzi lyrics (zero kana) -> must reject.
    globalThis.fetch = async url => {
      if (url.includes('lrclib.net')) return { ok: false, status: 404, json: async () => ({}) };
      if (url.includes('lyrics.kugou.com/search')) {
        return {
          ok: true,
          json: async () => ({
            candidates: [{ id: '1', accesskey: 'abc', singer: 'Chinese Artist', song: 'Test', duration: 200 }],
          }),
        };
      }
      if (url.includes('lyrics.kugou.com/download')) {
        const chineseLrc = '[00:05.00]这是一首中文歌曲\n[00:10.00]完全没有日文假名\n';
        return {
          ok: true,
          json: async () => ({ content: Buffer.from(chineseLrc, 'utf8').toString('base64') }),
        };
      }
      return { ok: false, status: 404 };
    };
    const res2 = await new Promise(resolve => {
      messageListener({
        action: 'FETCH_LRCLIB_LYRICS',
        trackName: 'Random English Video',
        artistName: 'English Channel',
        query: 'English Channel Random English Video',
      }, { id: 'mock-id' }, resolve);
    });
    assert.equal(res2.success, false, 'Chinese-only Kugou lyrics without Japanese kana must be rejected');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('identifySongWithSensei recognizes non-Japanese videos and prevents bogus lyrics lookup', async () => {
  let seenPrompt = '';
  const h = await create({}, {
    fetch: async () => response({}, '', false),
    message: req => {
      if (req.action === 'FETCH_LRCLIB_LYRICS') return { success: false, error: 'Not found' };
      if (req.action === 'CALL_9ROUTER_AI') {
        seenPrompt = req.messages?.[0]?.content || '';
        return {
          success: true,
          content: JSON.stringify({ isJapaneseSong: false, trackName: 'How to Build a Gaming PC', artistName: 'Tech', animeName: '' }),
        };
      }
      return undefined;
    },
  });

  h.document.title = 'How to Build a Gaming PC in 2026 - YouTube';
  h.navigate('pc_build');
  await h.checkAndInitVideo();
  await flush();

  assert.match(seenPrompt, /isJapaneseSong/, 'Sensei prompt must allow rejecting non-Japanese videos');
  const lyricsCalls = h.messages.filter(m => m.action === 'FETCH_LRCLIB_LYRICS');
  assert.equal(lyricsCalls.length, 1, 'Must not run a second LRCLIB search after Sensei marks video as non-Japanese');
  assert.equal(h.timeline().length, 0);
});

test('positive control: Japanese-audio video (a.ja ASR + .ja manual) still loads Japanese captions', async () => {
  const vttJa = 'WEBVTT\n\n00:00:00.000 --> 00:00:05.000\n無敵の笑顔で荒らすメディア\n';
  const innertubeJa = {
    videoDetails: { videoId: 'ZRtdQ81jPUQ', title: 'YOASOBI「アイドル」 Official Music Video' },
    captions: {
      playerCaptionsTracklistRenderer: {
        audioTracks: [{ captionTrackIndices: [0, 1] }],
        defaultAudioTrackIndex: 0,
        captionTracks: [
          { baseUrl: 'https://fixture.invalid/aja?v=ZRtdQ81jPUQ', languageCode: 'ja', vssId: 'a.ja', kind: 'asr' },
          { baseUrl: 'https://fixture.invalid/ja?v=ZRtdQ81jPUQ', languageCode: 'ja', vssId: '.ja' },
        ],
      },
    },
  };

  const h = await create({}, {
    fetch: async c => {
      if (c.category === 'innertube') return response(innertubeJa);
      if (c.url.includes('/ja?')) return response({}, vttJa);
      return response({}, '', false);
    },
  });
  h.navigate('ZRtdQ81jPUQ');
  await h.checkAndInitVideo();
  await flush();

  assert.equal(h.timeline().length, 1);
  assert.equal(h.timeline()[0].text, '無敵の笑顔で荒らすメディア');
});

test('S2: bridge respects external non-Japanese audio state shared by content.js after Innertube resolves', () => {
  const english = { languageCode: 'en', vssId: '.en' };
  const japanese = { languageCode: 'ja', vssId: '.ja' };
  const b = runBridge({
    videoId: 'eng_no_asr',
    tracklist: [english, japanese],
    selected: english,
    ccEnabled: false,
  });

  // Content script resolved non-Japanese audio via Innertube and shared it with the bridge.
  b.sandbox.window.dispatchEvent({
    type: 'LINGUAPLAY_SET_EXTERNAL_AUDIO_STATE',
    detail: { videoId: 'eng_no_asr', status: 'non-ja', lang: 'en', source: 'caption-audio-tracks' },
  });

  b.poll();
  b.requestSwitch({ languageCode: 'ja' });

  assert.equal(b.selected, english, 'Bridge must not switch to .ja once content.js confirmed English audio');
  assert.equal(b.ccEnabled, false, 'Bridge must not click CC once content.js confirmed English audio');
});

test('S2 (precedence): bridge lets higher-priority external audio-track metadata outrank a Japanese ASR track', () => {
  const english = { languageCode: 'en', vssId: '.en' };
  const japaneseAsr = { languageCode: 'ja', vssId: 'a.ja', kind: 'asr' };
  const b = runBridge({
    videoId: 'asr_conflict',
    tracklist: [english, japaneseAsr],
    selected: english,
    ccEnabled: false,
  });

  b.sandbox.window.dispatchEvent({
    type: 'LINGUAPLAY_SET_EXTERNAL_AUDIO_STATE',
    detail: { videoId: 'asr_conflict', status: 'non-ja', lang: 'en', source: 'caption-audio-tracks' },
  });

  b.poll();
  b.requestSwitch({ languageCode: 'ja' });

  assert.equal(b.selected, english, 'Audio-track metadata from content must outrank ASR track in bridge');
  assert.equal(b.ccEnabled, false);
});

test('S1: backend VTT waits for delayed Innertube verification before installing captions or enabling CC, and overrides Japanese ASR fallback', async () => {
  const vttJa = 'WEBVTT\n\n00:00:00.000 --> 00:00:05.000\n翻訳された日本語字幕\n';
  const innertubeEn = {
    videoDetails: { videoId: 'backend_en', title: 'English video with backend subs' },
    captions: {
      playerCaptionsTracklistRenderer: {
        audioTracks: [{ captionTrackIndices: [0, 1], audioTrackId: 'en-US.4' }],
        defaultAudioTrackIndex: 0,
        captionTracks: [
          { baseUrl: 'https://fixture.invalid/aen?v=backend_en', languageCode: 'en', vssId: 'a.en', kind: 'asr' },
          { baseUrl: 'https://fixture.invalid/ja?v=backend_en', languageCode: 'ja', vssId: '.ja' },
        ],
      },
    },
  };

  let resolveInnertube;
  const h = await create({}, {
    fetch: async c => {
      if (c.category === 'captions') return response({}, vttJa);
      if (c.category === 'innertube') return new Promise(r => { resolveInnertube = r; });
      return response({}, '', false);
    },
  });

  const externalEvents = [];
  h.window.addEventListener('LINGUAPLAY_SET_EXTERNAL_AUDIO_STATE', e => externalEvents.push(e.detail));
  h.cc.setAttribute('aria-pressed', 'false');

  // Even if a lower-priority Japanese ASR track was seen first, Innertube must still verify audio-track metadata.
  h.navigate('backend_en');
  h.window.dispatchEvent({
    type: 'LINGUAPLAY_AUDIO_STATE',
    detail: { videoId: 'backend_en', status: 'ja', lang: 'ja', source: 'asr-track' },
  });
  const initPromise = h.checkAndInitVideo();
  await flush();

  assert.equal(typeof resolveInnertube, 'function', 'Innertube verification must run even after a lower-priority Japanese ASR track');
  assert.equal(h.cc.getAttribute('aria-pressed'), 'false', 'CC must not be enabled while Innertube audio verification is pending');

  resolveInnertube(response(innertubeEn));
  await initPromise;
  await flush();

  assert.equal(h.timeline().length, 0, 'Backend captions must be cleared once Innertube confirms English audio');
  assert.equal(h.cc.getAttribute('aria-pressed'), 'false', 'CC must remain off when Innertube confirms English audio');
  assert.equal(h.elements.get('linguaplay-sub-status').textContent, 'Subtitles');
  assert.equal(externalEvents.at(-1)?.status, 'non-ja', 'Bridge must be notified of Innertube English audio');
});

test('S1 (bridge revert): bridge restores prior non-Japanese track and CC state when external English audio arrives after an auto-switch', () => {
  const english = { languageCode: 'en', vssId: '.en' };
  const japanese = { languageCode: 'ja', vssId: '.ja' };
  const b = runBridge({
    videoId: 'revert_vid',
    tracklist: [english, japanese],
    selected: english,
    ccEnabled: false,
  });

  // Before Innertube responds, bridge sees unknown audio and auto-switches to .ja + enables CC.
  b.poll();
  assert.equal(b.selected, japanese);
  assert.equal(b.ccEnabled, true);

  // Content script confirms English audio via Innertube and notifies the bridge.
  b.sandbox.window.dispatchEvent({
    type: 'LINGUAPLAY_SET_EXTERNAL_AUDIO_STATE',
    detail: { videoId: 'revert_vid', status: 'non-ja', lang: 'en', source: 'caption-audio-tracks' },
  });

  assert.equal(b.selected, english, 'Bridge must restore previous non-Japanese caption track');
  assert.equal(b.ccEnabled, false, 'Bridge must restore CC off state after reverting its auto-switch');
});

test('S11 (bridge revert): rollback does not overwrite a newer caption track chosen by the viewer', () => {
  const english = { languageCode: 'en', vssId: '.en' };
  const japanese = { languageCode: 'ja', vssId: '.ja' };
  const french = { languageCode: 'fr', vssId: '.fr' };
  const b = runBridge({
    videoId: 'viewer_choice',
    tracklist: [english, japanese, french],
    selected: english,
    ccEnabled: false,
  });

  // Bridge auto-switches to Japanese while audio is unknown.
  b.poll();
  assert.equal(b.selected, japanese);
  assert.equal(b.ccEnabled, true);

  // Viewer manually chooses French captions, and an intervening bridge poll switches back to Japanese.
  b.selected = french;
  b.poll();
  assert.equal(b.selected, japanese);

  // English audio confirmation arrives later -> must restore viewer's French choice and keep CC enabled.
  b.sandbox.window.dispatchEvent({
    type: 'LINGUAPLAY_SET_EXTERNAL_AUDIO_STATE',
    detail: { videoId: 'viewer_choice', status: 'non-ja', lang: 'en', source: 'caption-audio-tracks' },
  });

  assert.equal(b.selected, french, 'Rollback must preserve the viewer-selected French track even after an intervening poll');
  assert.equal(b.ccEnabled, true, 'Rollback must preserve CC state when the viewer switched tracks');
});

test('S3 & S10: pending auto-lyrics lookup is discarded and badge resets when audio switches to non-Japanese before resolution', async () => {
  let resolveLyrics;
  const h = await create({}, {
    fetch: async () => response({}, '', false),
    message: req => req.action === 'FETCH_LRCLIB_LYRICS' ? new Promise(r => { resolveLyrics = r; }) : undefined,
  });

  h.document.title = 'Unknown Video - YouTube';
  h.navigate('race_vid');
  h.checkAndInitVideo();
  await flush();
  assert.equal(typeof resolveLyrics, 'function', 'Auto-lyrics lookup must be pending');
  assert.equal(h.elements.get('linguaplay-sub-status').textContent, '🎵 Searching lyrics...');

  // Audio state resolves to English while lyrics lookup is still in flight.
  h.window.dispatchEvent({
    type: 'LINGUAPLAY_AUDIO_STATE',
    detail: { videoId: 'race_vid', status: 'non-ja', lang: 'en', source: 'player-audio-track' },
  });
  await flush();
  assert.equal(h.elements.get('linguaplay-sub-status').textContent, 'Subtitles', 'Badge must reset immediately when audio becomes non-Japanese');

  resolveLyrics({ success: true, trackName: 'Stale', syncedLyrics: '[00:00.00]関係ない歌詞' });
  await flush();

  assert.equal(h.timeline().length, 0, 'Late auto-lyrics must not install after audio becomes non-Japanese');
  assert.equal(h.storage.state.lp_lyrics_cache_race_vid, undefined, 'Late auto-lyrics must not be cached after audio becomes non-Japanese');
  assert.equal(h.elements.get('linguaplay-sub-status').textContent, 'Subtitles', 'Badge must stay Subtitles after discarded lookup settles');
});

test('S4: live Japanese dub overrides non-Japanese Innertube default audio track', async () => {
  const vttJa = 'WEBVTT\n\n00:00:00.000 --> 00:00:05.000\n日本語吹き替えの字幕\n';
  const innertubeDefaultEn = {
    videoDetails: { videoId: 'dub_vid', title: 'Multi-audio video' },
    captions: {
      playerCaptionsTracklistRenderer: {
        audioTracks: [
          { captionTrackIndices: [0, 1], audioTrackId: 'en-US.4' },
          { captionTrackIndices: [0, 1], audioTrackId: 'ja.3' },
        ],
        defaultAudioTrackIndex: 0,
        captionTracks: [
          { baseUrl: 'https://fixture.invalid/aen?v=dub_vid', languageCode: 'en', vssId: 'a.en', kind: 'asr' },
          { baseUrl: 'https://fixture.invalid/ja?v=dub_vid', languageCode: 'ja', vssId: '.ja' },
        ],
      },
    },
  };

  const h = await create({}, {
    fetch: async c => {
      if (c.category === 'innertube') return response(innertubeDefaultEn);
      if (c.url.includes('/ja?')) return response({}, vttJa);
      return response({}, '', false);
    },
  });

  h.navigate('dub_vid');
  h.window.dispatchEvent({
    type: 'LINGUAPLAY_AUDIO_STATE',
    detail: { videoId: 'dub_vid', status: 'ja', lang: 'ja', source: 'player-audio-track' },
  });
  await h.checkAndInitVideo();
  await flush();

  assert.equal(h.timeline().length, 1, 'Live Japanese dub must not be vetoed by English Innertube default');
  assert.equal(h.timeline()[0].text, '日本語吹き替えの字幕');
});

test('S5: clearing auto captions on English switch resets rank so lyrics can load when switching back to Japanese', async () => {
  const vttJa = 'WEBVTT\n\n00:00:00.000 --> 00:00:05.000\n最初の字幕\n';
  let captionsAvailable = true;
  const h = await create({}, {
    fetch: async c => (captionsAvailable && c.category === 'captions') ? response({}, vttJa) : response({}, '', false),
    message: req => req.action === 'FETCH_LRCLIB_LYRICS'
      ? { success: true, trackName: 'Dub Song', syncedLyrics: '[00:00.00]戻った歌詞' }
      : undefined,
  });

  h.navigate('rank_vid');
  h.window.dispatchEvent({ type: 'LINGUAPLAY_AUDIO_STATE', detail: { videoId: 'rank_vid', status: 'ja', lang: 'ja', source: 'player-audio-track' } });
  await h.checkAndInitVideo();
  await flush();
  assert.equal(h.timeline()[0]?.text, '最初の字幕');

  // Switch to English -> clears auto captions and resets automatic rank.
  h.window.dispatchEvent({ type: 'LINGUAPLAY_AUDIO_STATE', detail: { videoId: 'rank_vid', status: 'non-ja', lang: 'en', source: 'player-audio-track' } });
  await flush();
  assert.equal(h.timeline().length, 0);

  // Switch back to Japanese when captions fail -> rank-1 lyrics must be allowed to install.
  captionsAvailable = false;
  h.window.dispatchEvent({ type: 'LINGUAPLAY_AUDIO_STATE', detail: { videoId: 'rank_vid', status: 'ja', lang: 'ja', source: 'player-audio-track' } });
  await flush();
  assert.equal(h.timeline()[0]?.text, '戻った歌詞', 'Rank-1 lyrics must install after automatic captions were cleared');
});

test('S6 & S7: background.js keeps searching after Japanese plain-only exact match and rejects Chinese lyrics with katakana middle dot', async () => {
  const bgCode = fs.readFileSync(path.join(root, 'background.js'), 'utf8');
  let messageListener = null;
  const mockChrome = {
    action: { onClicked: { addListener() {} } },
    runtime: {
      onInstalled: { addListener: () => {} },
      onMessage: { addListener: cb => { messageListener = cb; } },
      getURL: p => `chrome-extension://mock/${p}`,
    },
    tabs: { create: () => {} },
    storage: { local: { get: async () => ({}) } },
    permissions: { contains: async () => true },
  };
  new Function('chrome', bgCode)(mockChrome);

  const originalFetch = globalThis.fetch;
  try {
    // S6: /api/get returns Japanese plainLyrics only -> must continue to /api/search for syncedLyrics.
    globalThis.fetch = async url => {
      if (url.includes('lrclib.net/api/get')) {
        return {
          ok: true,
          json: async () => ({
            trackName: '夜に駆ける',
            artistName: 'YOASOBI',
            syncedLyrics: null,
            plainLyrics: '沈むように溶けてゆくように',
          }),
        };
      }
      if (url.includes('lrclib.net/api/search')) {
        return {
          ok: true,
          json: async () => ([{
            trackName: '夜に駆ける',
            artistName: 'YOASOBI',
            syncedLyrics: '[00:01.00]沈むように溶けてゆくように',
          }]),
        };
      }
      return { ok: false, status: 404 };
    };
    const resPlain = await new Promise(resolve => {
      messageListener({
        action: 'FETCH_LRCLIB_LYRICS',
        trackName: '夜に駆ける',
        artistName: 'YOASOBI',
        query: 'YOASOBI 夜に駆ける',
      }, { id: 'mock-id' }, resolve);
    });
    assert.equal(resPlain.success, true, 'Japanese plain-only exact match must fall through to search for synced lyrics');
    assert.ok(resPlain.syncedLyrics.includes('沈むように'));

    // S7: Chinese-only Kugou lyrics containing katakana middle dot "・" (\u30FB) must be rejected.
    globalThis.fetch = async url => {
      if (url.includes('lrclib.net')) return { ok: false, status: 404, json: async () => ({}) };
      if (url.includes('lyrics.kugou.com/search')) {
        return { ok: true, json: async () => ({ candidates: [{ id: '2', accesskey: 'xyz', singer: '中文', song: '歌', duration: 180 }] }) };
      }
      if (url.includes('lyrics.kugou.com/download')) {
        const lrcWithDot = '[ar:アーティスト]\n[00:05.00]约翰・列侬的中文歌词\n[00:10.00]没有日文假名\n';
        return { ok: true, json: async () => ({ content: Buffer.from(lrcWithDot, 'utf8').toString('base64') }) };
      }
      return { ok: false, status: 404 };
    };
    const resDot = await new Promise(resolve => {
      messageListener({
        action: 'FETCH_LRCLIB_LYRICS',
        trackName: 'Test',
        artistName: 'Artist',
        query: 'Artist Test',
      }, { id: 'mock-id' }, resolve);
    });
    assert.equal(resDot.success, false, 'Chinese-only lyrics with middle dot ・ or kana header tag must be rejected');
  } finally {
    globalThis.fetch = originalFetch;
  }
});
