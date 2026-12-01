'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const grammar = require('../js/grammar-patterns.js');
const explainer = require('../js/explainer-video.js');
const { create, flush, storage } = require('./perf/lib/shipped');
const { background } = require('./perf/lib/worker-fixture');

const root = path.resolve(__dirname, '..');

test('explainer video engine enforces true 9:16 vertical portrait geometry', () => {
  assert.equal(explainer.WIDTH, 720);
  assert.equal(explainer.HEIGHT, 1280);
  assert.ok(explainer.HEIGHT > explainer.WIDTH, 'height must exceed width for vertical video');
  assert.ok(Math.abs(explainer.WIDTH / explainer.HEIGHT - 9 / 16) < 0.0001);
  assert.equal(explainer.ASPECT_RATIO, 9 / 16);
});

test('handles 〜しか〜ない split arc accurately with the shipped default tokenizer (multi-token predicate)', async () => {
  const h = await create();
  const sentence = 'ふたりにしか分からない告白を';
  const rawTokens = h.tokenize(sentence);
  const matches = grammar.detectGrammarPatterns(sentence);
  assert.ok(matches.some(m => m.id === 'n4-shika-nai'), 'expected N4 〜しか〜ない detection');

  let offset = 0;
  const tokens = rawTokens.map(tok => {
    const start = Number.isInteger(tok.start) ? tok.start : sentence.indexOf(tok.surface, offset);
    const end = Number.isInteger(tok.end) ? tok.end : start + tok.surface.length;
    offset = Math.max(offset, end);
    return {
      surface: tok.surface,
      baseForm: tok.baseForm || tok.surface,
      romaji: tok.romaji || '',
      furigana: tok.furigana || tok.reading || '',
      meaning: tok.surface === '告白' ? 'confession' : '',
      status: tok.surface === '告白' ? 'learning' : 'new',
      start,
      end,
    };
  });

  const script = explainer.buildExplainerScript({
    sentence,
    translation: 'A confession that only the two of us can understand',
    tokens,
    grammarMatches: matches,
    selectedWord: '告白',
    readingStyle: 'romaji',
  });

  // Must show the full negative predicate 分からない (never just 分) and highlight every token in its span
  assert.equal(script.focus.accent, 'coral');
  assert.equal(script.focus.jp, '分からない');
  const highlightedText = script.focus.highlightTokenIndices.map(i => script.tokens[i].surface).join('');
  assert.equal(highlightedText, '分からない');

  // Split arc must connect しか to ない
  assert.ok(script.grammar.arcPair, 'split pattern should produce arcPair');
  assert.equal(script.grammar.arcPair.partA, 'しか');
  assert.equal(script.grammar.arcPair.partB, 'ない');
  const endTok = script.tokens[script.grammar.arcPair.toTokenIdx];
  assert.ok(endTok.surface.includes('ない'), `expected arc target token to contain ない, got ${endTok.surface}`);

  // Flagged learning word 告白 must appear in vocab breakdown
  const flaggedCard = script.vocab.find(v => v.surface === '告白');
  assert.ok(flaggedCard && flaggedCard.isFlagged);
});

test('handles single-token 分からない with sub-token slice on ない', () => {
  const sentence = 'ふたりにしか分からない告白を';
  const matches = grammar.detectGrammarPatterns(sentence);
  const tokens = [
    { surface: 'ふたり', baseForm: 'ふたり', romaji: 'futari', furigana: 'ふたり', meaning: 'two people', status: 'new', start: 0, end: 3 },
    { surface: 'に', baseForm: 'に', romaji: 'ni', furigana: 'に', meaning: '', status: 'new', start: 3, end: 4 },
    { surface: 'しか', baseForm: 'しか', romaji: 'shika', furigana: 'しか', meaning: 'only', status: 'new', start: 4, end: 6 },
    { surface: '分からない', baseForm: '分かる', romaji: 'wakaranai', furigana: 'わからない', meaning: 'cannot understand', status: 'new', start: 6, end: 11 },
    { surface: '告白', baseForm: '告白', romaji: 'kokuhaku', furigana: 'こくはく', meaning: 'confession', status: 'learning', start: 11, end: 13 },
    { surface: 'を', baseForm: 'を', romaji: 'o', furigana: 'を', meaning: '', status: 'new', start: 13, end: 14 },
  ];

  const script = explainer.buildExplainerScript({
    sentence,
    translation: 'A confession that only the two of us can understand',
    tokens,
    grammarMatches: matches,
    readingStyle: 'romaji',
  });

  assert.equal(script.grammar.arcPair.fromTokenIdx, 2);
  assert.equal(script.grammar.arcPair.toTokenIdx, 3);
  assert.equal(script.grammar.arcPair.hasSubSlice, true);
  assert.equal(script.grammar.arcPair.toSubStart, 3);
  assert.equal(script.grammar.arcPair.toSubEnd, 5);
  assert.equal(script.grammar.arcPair.partB, 'ない');
});

test('furigana mode suppresses Latin romaji across grammar header, focus card, and kana-only vocab', () => {
  const sentence = 'ふたりにしか分からない告白を';
  const matches = grammar.detectGrammarPatterns(sentence);
  const tokens = [
    { surface: 'ふたり', baseForm: 'ふたり', romaji: 'futari', furigana: 'ふたり', meaning: 'two people', status: 'learning', start: 0, end: 3 },
    { surface: 'に', baseForm: 'に', romaji: 'ni', furigana: 'に', meaning: '', status: 'new', start: 3, end: 4 },
    { surface: 'しか', baseForm: 'しか', romaji: 'shika', furigana: 'しか', meaning: '', status: 'new', start: 4, end: 6 },
    { surface: '分からない', baseForm: '分かる', romaji: 'wakaranai', furigana: 'わからない', meaning: 'cannot understand', status: 'new', start: 6, end: 11 },
    { surface: '告白', baseForm: '告白', romaji: 'kokuhaku', furigana: 'こくはく', meaning: 'confession', status: 'new', start: 11, end: 13 },
    { surface: 'を', baseForm: 'を', romaji: 'o', furigana: 'を', meaning: '', status: 'new', start: 13, end: 14 },
  ];

  const script = explainer.buildExplainerScript({
    sentence,
    translation: 'A confession that only the two of us can understand',
    tokens,
    grammarMatches: matches,
    readingStyle: 'furigana',
  });

  assert.equal(script.grammar.reading, '', 'furigana mode must not display Latin grammar romaji');
  assert.equal(script.focus.reading, 'わからない', 'focus reading uses kana furigana');

  // Verify Canvas rendering in furigana mode never draws romaji for kana-only words
  const drawnTexts = [];
  const fakeCtx = {
    font: '', fillStyle: '', strokeStyle: '', lineWidth: 1, lineCap: '',
    textAlign: '', textBaseline: '', globalAlpha: 1, shadowColor: '', shadowBlur: 0, shadowOffsetY: 0,
    save() {}, restore() {}, translate() {}, scale() {}, beginPath() {}, closePath() {},
    moveTo() {}, lineTo() {}, arcTo() {}, arc() {}, fill() {}, stroke() {}, fillRect() {},
    createRadialGradient() { return { addColorStop() {} }; },
    createLinearGradient() { return { addColorStop() {} }; },
    measureText(s) { return { width: String(s).length * 14 }; },
    fillText(s) { drawnTexts.push(String(s)); },
  };
  // Render Scene 3 (grammar) and Scene 4 (vocab)
  explainer.renderExplainerFrame(fakeCtx, script, script.scenes[2].start + 1.5);
  explainer.renderExplainerFrame(fakeCtx, script, script.scenes[3].start + 1.0);
  assert.ok(!drawnTexts.includes('futari'), 'kana-only word must not fall back to romaji in furigana mode');
  assert.ok(!drawnTexts.includes('shika ... nai'), 'grammar Latin reading must not appear in furigana mode');
  assert.ok(drawnTexts.includes('こくはく'), 'kanji vocab still shows furigana reading');
});

test('consumes shipped phrase_breakdown AI response shape and main_takeaway', () => {
  const script = explainer.buildExplainerScript({
    sentence: 'また明日ね',
    tokens: [
      { surface: 'また', baseForm: 'また', romaji: 'mata', furigana: 'また', start: 0, end: 2 },
      { surface: '明日', baseForm: '明日', romaji: 'ashita', furigana: 'あした', start: 2, end: 4 },
      { surface: 'ね', baseForm: 'ね', romaji: 'ne', furigana: 'ね', start: 4, end: 5 },
    ],
    grammarMatches: [],
    aiData: {
      sentence_translation: { jp: 'また明日ね', en: 'See you tomorrow, okay?' },
      phrase_breakdown: [
        { phrase: 'また明日', reading: 'またあした', romaji: 'mata ashita', explanation: 'Casual farewell meaning see you tomorrow.' },
        { phrase: 'ね', reading: 'ね', romaji: 'ne', explanation: 'Adds warmth and gentle agreement.' },
      ],
      main_takeaway: 'ね softens a casual goodbye into something warm.',
    },
  });

  assert.equal(script.grammar.kind, 'ai_phrases');
  assert.equal(script.grammar.phrases.length, 2);
  assert.equal(script.grammar.phrases[0].phrase, 'また明日');
  assert.equal(script.finale.translation, 'See you tomorrow, okay?');
  assert.equal(script.finale.takeaway, 'ね softens a casual goodbye into something warm.');
});

test('aborting exportExplainerVideo settles immediately instead of hanging', async () => {
  const origDoc = globalThis.document;
  const origMR = globalThis.MediaRecorder;
  const origMS = globalThis.MediaStream;
  const origRaf = globalThis.requestAnimationFrame;
  const origCaf = globalThis.cancelAnimationFrame;

  const fakeCtx = {
    font: '', fillStyle: '', strokeStyle: '', lineWidth: 1, lineCap: '',
    textAlign: '', textBaseline: '', globalAlpha: 1, shadowColor: '', shadowBlur: 0, shadowOffsetY: 0,
    save() {}, restore() {}, translate() {}, scale() {}, beginPath() {}, closePath() {},
    moveTo() {}, lineTo() {}, arcTo() {}, arc() {}, fill() {}, stroke() {}, fillRect() {},
    createRadialGradient() { return { addColorStop() {} }; },
    createLinearGradient() { return { addColorStop() {} }; },
    measureText(s) { return { width: String(s).length * 10 }; },
    fillText() {},
  };

  let tracksStopped = 0;
  const scheduled = new Map();
  let nextRaf = 1;

  globalThis.document = {
    createElement() {
      return {
        width: 720, height: 1280,
        getContext() { return fakeCtx; },
        captureStream() {
          return {
            getVideoTracks() { return [{ stop() { tracksStopped++; } }]; },
            getTracks() { return [{ stop() { tracksStopped++; } }]; },
          };
        },
      };
    },
  };
  globalThis.MediaStream = class { constructor(tracks) { this.tracks = tracks; } };
  globalThis.MediaRecorder = class {
    static isTypeSupported(t) { return t === 'video/webm'; }
    constructor() { this.state = 'inactive'; }
    start() { this.state = 'recording'; }
    stop() { this.state = 'inactive'; queueMicrotask(() => this.onstop && this.onstop()); }
  };
  globalThis.requestAnimationFrame = fn => { const id = nextRaf++; scheduled.set(id, fn); return id; };
  globalThis.cancelAnimationFrame = id => { scheduled.delete(id); };

  try {
    const script = explainer.buildExplainerScript({ sentence: '猫がいる', translation: 'There is a cat.' });
    const controller = new AbortController();
    const pending = explainer.exportExplainerVideo(script, { withAudio: false, signal: controller.signal });
    // Trigger abort while a rAF frame is scheduled and not yet invoked
    controller.abort();
    await assert.rejects(pending, /Export cancelled/);
    assert.ok(tracksStopped > 0, 'abort must stop stream tracks');
    assert.equal(scheduled.size, 0, 'abort must cancel pending animation frame');
  } finally {
    globalThis.document = origDoc;
    globalThis.MediaRecorder = origMR;
    globalThis.MediaStream = origMS;
    globalThis.requestAnimationFrame = origRaf;
    globalThis.cancelAnimationFrame = origCaf;
  }
});

test('MediaRecorder constructor failure and audio setup failure release canvas tracks and AudioContext', async () => {
  const origDoc = globalThis.document;
  const origMR = globalThis.MediaRecorder;
  const origMS = globalThis.MediaStream;
  const origAC = globalThis.AudioContext;

  const fakeCtx = {
    font: '', fillStyle: '', strokeStyle: '', lineWidth: 1, lineCap: '',
    textAlign: '', textBaseline: '', globalAlpha: 1, shadowColor: '', shadowBlur: 0, shadowOffsetY: 0,
    save() {}, restore() {}, translate() {}, scale() {}, beginPath() {}, closePath() {},
    moveTo() {}, lineTo() {}, arcTo() {}, arc() {}, fill() {}, stroke() {}, fillRect() {},
    createRadialGradient() { return { addColorStop() {} }; },
    createLinearGradient() { return { addColorStop() {} }; },
    measureText(s) { return { width: String(s).length * 10 }; },
    fillText() {},
  };

  let videoTracksStopped = 0;
  let audioTracksStopped = 0;
  let audioClosed = 0;
  let failCreateGain = false;
  let failConnectDest = false;

  globalThis.document = {
    createElement() {
      return {
        width: 720, height: 1280,
        getContext() { return fakeCtx; },
        captureStream() {
          return {
            getVideoTracks() { return [{ stop() { videoTracksStopped++; } }]; },
            getTracks() { return [{ stop() { videoTracksStopped++; } }]; },
          };
        },
      };
    },
  };
  globalThis.MediaStream = class { constructor(tracks) { this.tracks = tracks; } };
  globalThis.AudioContext = class {
    constructor() { this.currentTime = 0; this.destination = {}; }
    createGain() {
      if (failCreateGain) throw new Error('Simulated audio gain failure');
      return {
        gain: { value: 1, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} },
        connect(target) { if (failConnectDest && target && target.stream) throw new Error('Simulated dest connect failure'); },
      };
    }
    createOscillator() {
      return { type: 'sine', frequency: { setValueAtTime() {} }, connect() {}, start() {}, stop() {} };
    }
    createMediaStreamDestination() {
      const track = { stop() { audioTracksStopped++; } };
      return { stream: { getAudioTracks() { return [track]; }, getTracks() { return [track]; } } };
    }
    close() { audioClosed++; }
  };
  globalThis.MediaRecorder = class {
    static isTypeSupported(t) { return t === 'video/webm'; }
    constructor() { throw new Error('Simulated codec init failure'); }
  };

  try {
    const script = explainer.buildExplainerScript({ sentence: '猫がいる', translation: 'There is a cat.' });

    // 1. MediaRecorder constructor failure with audio enabled cleans up video track, audio track, and AudioContext
    await assert.rejects(
      explainer.exportExplainerVideo(script, { withAudio: true }),
      /Simulated codec init failure/
    );
    assert.ok(videoTracksStopped > 0, 'constructor failure must release acquired canvas tracks');
    assert.ok(audioTracksStopped > 0, 'constructor failure must release acquired audio tracks');
    assert.equal(audioClosed, 1, 'constructor failure must close AudioContext');

    // 2. AudioContext.createGain() failure cleans up acquired canvas track and closes AudioContext
    videoTracksStopped = 0;
    audioClosed = 0;
    failCreateGain = true;
    await assert.rejects(
      explainer.exportExplainerVideo(script, { withAudio: true }),
      /Simulated audio gain failure/
    );
    assert.ok(videoTracksStopped > 0, 'audio setup failure must release acquired canvas tracks');
    assert.equal(audioClosed, 1, 'audio setup failure must close AudioContext');

    // 3. Failure after destination track creation stops destination audio track, canvas track, and closes AudioContext
    videoTracksStopped = 0;
    audioTracksStopped = 0;
    audioClosed = 0;
    failCreateGain = false;
    failConnectDest = true;
    await assert.rejects(
      explainer.exportExplainerVideo(script, { withAudio: true }),
      /Simulated dest connect failure/
    );
    assert.ok(videoTracksStopped > 0, 'dest connect failure must release canvas tracks');
    assert.ok(audioTracksStopped > 0, 'dest connect failure must release destination audio track');
    assert.equal(audioClosed, 1, 'dest connect failure must close AudioContext');
  } finally {
    globalThis.document = origDoc;
    globalThis.MediaRecorder = origMR;
    globalThis.MediaStream = origMS;
    globalThis.AudioContext = origAC;
  }
});

test('chooseVideoMimeType matches audio presence and makeDownloadFilename stays clean', () => {
  const origMR = globalThis.MediaRecorder;
  try {
    globalThis.MediaRecorder = {
      isTypeSupported(type) {
        return type === 'video/mp4;codecs=avc1.42E01E,mp4a.40.2' || type === 'video/mp4;codecs=avc1.42E01E';
      },
    };
    const withAudio = explainer.chooseVideoMimeType(true);
    const silent = explainer.chooseVideoMimeType(false);
    assert.equal(withAudio.mimeType, 'video/mp4;codecs=avc1.42E01E,mp4a.40.2');
    assert.equal(withAudio.ext, 'mp4');
    assert.equal(silent.mimeType, 'video/mp4;codecs=avc1.42E01E');
    assert.equal(silent.ext, 'mp4');
  } finally {
    globalThis.MediaRecorder = origMR;
  }

  assert.equal(explainer.makeDownloadFilename('ふたりにしか分からない告白を', 'mp4'), 'langplay-explainer-ふたりにしか分からない告白を.mp4');
  assert.equal(explainer.makeDownloadFilename('   !!!   ', 'webm'), 'langplay-explainer-sentence.webm');
});

test('manifest registers js/explainer-video.js and Study drawer syncs delayed translation into open modal', async () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
  const mainContent = manifest.content_scripts.find(cs => cs.js.includes('content.js'));
  assert.ok(mainContent, 'main content script entry exists');
  const explainerIdx = mainContent.js.indexOf('js/explainer-video.js');
  const contentIdx = mainContent.js.indexOf('content.js');
  assert.ok(explainerIdx >= 0 && explainerIdx < contentIdx, 'js/explainer-video.js must load before content.js');

  const translateResolvers = [];
  const h = await create({}, {
    fetch: c => {
      if (c.category === 'translate') {
        return new Promise(resolve => { translateResolvers.push({ url: c.url, resolve }); });
      }
      return new Promise(() => {});
    },
  });
  let lastBuiltScript = null;
  h.window.LinguaPlayExplainerVideo = {
    ...explainer,
    buildExplainerScript(input) {
      lastBuiltScript = explainer.buildExplainerScript(input);
      return lastBuiltScript;
    },
    renderExplainerFrame() {},
    startExplainerAudio() { return { stream: null, stop() {} }; },
  };
  h.sandbox.LinguaPlayExplainerVideo = h.window.LinguaPlayExplainerVideo;
  h.sandbox.requestAnimationFrame = () => 1;
  h.sandbox.cancelAnimationFrame = () => {};

  h.select('告白', 'ふたりにしか分からない告白を');
  await flush();
  await h.click('lp-explainer-video-btn');
  assert.ok(!h.document.getElementById('lp-explainer-modal').classList.contains('hidden'));
  assert.equal(lastBuiltScript.finale.translation, 'Read the complete Japanese sentence in context.');

  // Now Study's pending translation resolves while modal is open
  assert.ok(translateResolvers.length > 0, 'expected pending translate request');
  for (const item of translateResolvers) {
    const isSentence = decodeURIComponent(item.url).includes('ふたりにしか分からない告白を');
    item.resolve({
      ok: true,
      status: 200,
      json: async () => [[[isSentence ? 'A confession only we understand' : 'confession']]],
    });
  }
  await h.worker.drain();
  await flush();
  assert.equal(lastBuiltScript.finale.translation, 'A confession only we understand');
});

test('stale cancelled export cannot overwrite a newer export, and deferred translation applies on settle', async () => {
  const translateResolvers = [];
  const h = await create({}, {
    fetch: c => {
      if (c.category === 'translate') {
        return new Promise(resolve => { translateResolvers.push({ url: c.url, resolve }); });
      }
      return new Promise(() => {});
    },
  });

  const exports = [];
  let lastBuiltScript = null;
  h.window.LinguaPlayExplainerVideo = {
    ...explainer,
    buildExplainerScript(input) {
      lastBuiltScript = explainer.buildExplainerScript(input);
      return lastBuiltScript;
    },
    renderExplainerFrame() {},
    startExplainerAudio() { return { stream: null, stop() {} }; },
    exportExplainerVideo(script, opts) {
      return new Promise((resolve, reject) => {
        exports.push({ script, opts, resolve, reject });
      });
    },
  };
  h.sandbox.LinguaPlayExplainerVideo = h.window.LinguaPlayExplainerVideo;
  h.sandbox.requestAnimationFrame = () => 1;
  h.sandbox.cancelAnimationFrame = () => {};

  h.select('告白', 'ふたりにしか分からない告白を');
  await flush();
  await h.click('lp-explainer-video-btn');

  const exportBtn = h.document.getElementById('lp-explainer-export-btn');
  const cancelBtn = h.document.getElementById('lp-explainer-cancel-export-btn');
  const statusEl = h.document.getElementById('lp-explainer-status');

  // Start export #1, close modal (aborting #1), reopen modal, start export #2
  await h.click('lp-explainer-export-btn');
  assert.equal(exports.length, 1);
  assert.equal(exportBtn.disabled, true);
  await h.click('lp-explainer-close-btn');
  assert.equal(exports[0].opts.signal.aborted, true);

  await h.click('lp-explainer-video-btn');
  await h.click('lp-explainer-export-btn');
  assert.equal(exports.length, 2);
  assert.equal(exportBtn.disabled, true);
  assert.equal(cancelBtn.hidden, false);

  // Stale export #1 now settles with cancellation — must NOT clobber export #2's controls or status
  exports[0].reject(new Error('Export cancelled.'));
  await flush();
  assert.equal(exportBtn.disabled, true, 'stale export must not re-enable Download while export #2 runs');
  assert.equal(cancelBtn.hidden, false, 'stale export must not hide Cancel while export #2 runs');
  assert.ok(!statusEl.textContent.includes('Export cancelled'), 'stale export must not overwrite active status');

  // Translation arrives while export #2 is still running (deferred until settle)
  for (const item of translateResolvers) {
    const isSentence = decodeURIComponent(item.url).includes('ふたりにしか分からない告白を');
    item.resolve({
      ok: true,
      status: 200,
      json: async () => [[[isSentence ? 'Deferred translation arrived' : 'confession']]],
    });
  }
  await h.worker.drain();
  await flush();
  assert.equal(lastBuiltScript.finale.translation, 'Read the complete Japanese sentence in context.', 'should not rebuild mid-export');

  // Export #2 cancels -> controls restore AND deferred translation rebuilds currentScript
  exports[1].reject(new Error('Export cancelled.'));
  await flush();
  assert.equal(exportBtn.disabled, false);
  assert.equal(cancelBtn.hidden, true);
  assert.equal(lastBuiltScript.finale.translation, 'Deferred translation arrived');
});

test('buildTtsCueSpecs keeps English TTS free of Japanese characters and prepares aligned narration', async () => {
  const script = explainer.buildExplainerScript({
    sentence: 'でもこの感情の止ませ方は',
    translation: 'But how to stop this feeling',
    tokens: [
      { surface: '感情', baseForm: '感情', romaji: 'kanjou', furigana: 'かんじょう', meaning: 'emotion; feeling', status: 'learning', start: 4, end: 6 },
      { surface: '止ませ', baseForm: '止ます', romaji: 'yamase', furigana: 'やませ', meaning: 'to cease', status: 'new', start: 7, end: 10 },
    ],
    grammarMatches: [],
  });

  const cues = explainer.buildTtsCueSpecs(script);
  assert.ok(cues.some(c => c.id === 'hook-sentence' && c.lang === 'ja' && c.text === 'でもこの感情の止ませ方は'));
  assert.ok(cues.some(c => c.id === 'recap-sentence' && c.lang === 'ja' && c.text === 'でもこの感情の止ませ方は'));
  assert.ok(cues.some(c => c.id === 'recap-en' && c.lang === 'en' && c.text.includes('But how to stop this feeling')));
  for (const cue of cues) {
    if (cue.lang === 'en') {
      assert.equal(/[\u3040-\u30ff\u3400-\u9fff]/.test(cue.text), false, `English cue should not contain Japanese text: ${cue.text}`);
    }
  }

  const fetched = [];
  const fakeAudioCtx = {
    async decodeAudioData(buf) {
      const len = Math.max(100, buf.byteLength);
      const samples = new Float32Array(len).fill(0.25);
      return {
        duration: 1.5,
        length: len,
        numberOfChannels: 1,
        sampleRate: 24000,
        getChannelData: () => samples,
      };
    },
    createBuffer(channels, length, sampleRate) {
      const chData = Array.from({ length: channels }, () => new Float32Array(length));
      return {
        duration: length / sampleRate,
        length,
        numberOfChannels: channels,
        sampleRate,
        getChannelData: ch => chData[ch],
      };
    },
    close() {},
  };

  const result = await explainer.prepareExplainerNarration(script, {
    audioContext: fakeAudioCtx,
    fetchTts: async ({ lang, text, speed }) => {
      fetched.push({ lang, text, speed });
      return { chunks: [Buffer.from('dummy-mp3-bytes').toString('base64')] };
    },
  });

  assert.equal(result.loadedCount, cues.length);
  // hook-sentence & recap-sentence share text/lang/speed so they must only be fetched once
  const sentenceFetches = fetched.filter(f => f.text === 'でもこの感情の止ませ方は');
  assert.equal(sentenceFetches.length, 1);
  assert.ok(Array.isArray(result.script.narration) && result.script.narration.length === cues.length);
  assert.ok(Array.isArray(result.script.vocabTimings) && result.script.vocabTimings.length === script.vocab.length);
  for (let i = 1; i < result.script.narration.length; i++) {
    const prev = result.script.narration[i - 1];
    const curr = result.script.narration[i];
    assert.ok(curr.start >= prev.start + prev.duration - 0.001, `narration cues must not overlap: ${prev.id} vs ${curr.id}`);
  }
});

test('startExplainerAudio resumes suspended AudioContext and schedules TTS buffers with seek offset', () => {
  const origAC = globalThis.AudioContext;
  const startedSources = [];
  let resumed = 0;

  globalThis.AudioContext = class {
    constructor() {
      this.currentTime = 10;
      this.state = 'suspended';
      this.destination = {};
    }
    resume() { resumed++; this.state = 'running'; return Promise.resolve(); }
    createGain() {
      return {
        gain: { value: 1, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} },
        connect() {},
      };
    }
    createOscillator() {
      return { type: 'sine', frequency: { setValueAtTime() {} }, connect() {}, start() {}, stop() {} };
    }
    createBufferSource() {
      const src = { buffer: null, connect() {}, start(when, offset = 0) { startedSources.push({ when, offset, buffer: src.buffer }); }, stop() {} };
      return src;
    }
    close() {}
  };

  try {
    const base = explainer.buildExplainerScript({ sentence: '猫がいる', translation: 'There is a cat.' });
    const fakeBufA = { duration: 2.0, length: 48000, numberOfChannels: 1, sampleRate: 24000 };
    const fakeBufB = { duration: 1.5, length: 36000, numberOfChannels: 1, sampleRate: 24000 };
    const script = {
      ...base,
      narration: [
        { id: 'cue-a', start: 0.25, duration: 2.0, buffer: fakeBufA },
        { id: 'cue-b', start: 3.5, duration: 1.5, buffer: fakeBufB },
      ],
    };

    // Seek to 1.0s (mid-cue-a and before cue-b)
    const handle = explainer.startExplainerAudio(script, { startOffset: 1.0, toSpeakers: true, toStream: false });
    assert.equal(resumed, 1, 'startExplainerAudio must resume a suspended AudioContext');
    assert.equal(startedSources.length, 2);
    assert.ok(Math.abs(startedSources[0].offset - 0.75) < 0.001, 'mid-cue seek must start at clip offset 0.75s');
    assert.ok(startedSources[1].when > startedSources[0].when, 'later cue must schedule after baseTime');
    handle.stop();
  } finally {
    globalThis.AudioContext = origAC;
  }
});

test('background FETCH_TTS_AUDIO validates sender, rotates 429 clients, chunks long text, and caches', async () => {
  const s = storage({});
  const worker = background(s);
  const fetchCalls = [];
  worker.sandbox.fetch = async (url) => {
    fetchCalls.push(String(url));
    const u = new URL(String(url));
    if (u.searchParams.get('client') === 'gtx') {
      return { ok: false, status: 429, headers: { get: () => '60' } };
    }
    return {
      ok: true,
      status: 200,
      headers: { get: () => 'audio/mpeg' },
      arrayBuffer: async () => new Uint8Array([0xff, 0xf3, 0x84, 0xc4]).buffer,
    };
  };

  // Untrusted sender rejected
  const untrusted = await worker.request(
    { action: 'FETCH_TTS_AUDIO', lang: 'ja', text: '猫' },
    { id: 'fixture-extension', url: 'https://evil.example.com/' }
  );
  assert.equal(untrusted.success, false);

  // Invalid language rejected
  const badLang = await worker.request({ action: 'FETCH_TTS_AUDIO', lang: 'fr', text: 'bonjour' });
  assert.equal(badLang.success, false);

  // Valid request rotates past 429 gtx -> tw-ob and returns base64 chunk
  const okRes = await worker.request({ action: 'FETCH_TTS_AUDIO', lang: 'ja', text: 'でもこの感情の止ませ方は', speed: 0.95 });
  assert.equal(okRes.success, true);
  assert.equal(okRes.mimeType, 'audio/mpeg');
  assert.deepEqual([...okRes.chunks], [Buffer.from([0xff, 0xf3, 0x84, 0xc4]).toString('base64')]);
  assert.equal(fetchCalls.length, 2);
  assert.ok(fetchCalls[0].includes('client=gtx') && fetchCalls[1].includes('client=tw-ob'));

  // Repeat identical request hits cache (zero additional fetch calls)
  const cachedRes = await worker.request({ action: 'FETCH_TTS_AUDIO', lang: 'ja', text: 'でもこの感情の止ませ方は', speed: 0.95 });
  assert.equal(cachedRes.success, true);
  assert.equal(fetchCalls.length, 2);

  // Long text >180 chars splits into multiple chunks
  const longText = 'This is a very long English explanation sentence. '.repeat(6).trim();
  const multi = await worker.request({ action: 'FETCH_TTS_AUDIO', lang: 'en', text: longText });
  assert.equal(multi.success, true);
  assert.ok(multi.chunks.length >= 2, `expected >= 2 TTS chunks, got ${multi.chunks.length}`);
});

test('content modal requests FETCH_TTS_AUDIO when AudioContext is available and exports narrated script', async () => {
  const ttsMessages = [];
  let exportedScript = null;
  const h = await create({}, {
    fetch: c => {
      if (c.category === 'translate') {
        return Promise.resolve({
          ok: true, status: 200,
          json: async () => [[['There is a cat.', '猫がいる']]],
        });
      }
      return new Promise(() => {});
    },
    message: req => {
      if (req.action === 'FETCH_TTS_AUDIO') {
        ttsMessages.push(req);
        return { success: true, mimeType: 'audio/mpeg', chunks: [Buffer.from('mock-audio').toString('base64')] };
      }
      return undefined;
    },
  });

  h.window.AudioContext = class {
    constructor() { this.currentTime = 0; this.state = 'running'; this.destination = {}; }
    resume() { return Promise.resolve(); }
    decodeAudioData() {
      return Promise.resolve({
        duration: 1.2,
        length: 28800,
        numberOfChannels: 1,
        sampleRate: 24000,
        getChannelData: () => new Float32Array(28800).fill(0.2),
      });
    }
    createGain() { return { gain: { value: 1, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} }; }
    createOscillator() { return { type: 'sine', frequency: { setValueAtTime() {} }, connect() {}, start() {}, stop() {} }; }
    createBufferSource() { return { buffer: null, connect() {}, start() {}, stop() {} }; }
    close() {}
  };
  h.sandbox.AudioContext = h.window.AudioContext;
  h.window.LinguaPlayExplainerVideo = {
    ...explainer,
    renderExplainerFrame() {},
    startExplainerAudio() { return { stream: null, stop() {} }; },
    async exportExplainerVideo(script) {
      exportedScript = script;
      return {
        blob: new Blob([new Uint8Array(2048)], { type: 'video/mp4' }),
        mimeType: 'video/mp4',
        extension: 'mp4',
        filename: 'langplay-explainer-test.mp4',
        width: 720,
        height: 1280,
        duration: script.duration,
      };
    },
  };
  h.sandbox.LinguaPlayExplainerVideo = h.window.LinguaPlayExplainerVideo;
  h.sandbox.requestAnimationFrame = () => 1;
  h.sandbox.cancelAnimationFrame = () => {};
  h.sandbox.URL.createObjectURL = () => 'blob:mock';
  h.sandbox.URL.revokeObjectURL = () => {};
  h.sandbox.Blob = Blob;
  const audioToggle = h.document.getElementById('lp-explainer-audio-toggle');
  if (audioToggle) audioToggle.checked = true;

  h.select('猫', '猫がいる');
  await flush();
  await h.click('lp-explainer-video-btn');
  await flush(16);

  assert.ok(ttsMessages.some(m => m.lang === 'ja' && m.text === '猫がいる'), 'expected Japanese TTS request on modal open');
  assert.ok(ttsMessages.some(m => m.lang === 'en'), 'expected English TTS request on modal open');

  await h.click('lp-explainer-export-btn');
  await flush(16);
  assert.ok(exportedScript && Array.isArray(exportedScript.narration) && exportedScript.narration.length >= 4, 'exported script must contain decoded TTS narration cues');
});

test('cleanEnglishTts preserves intra-word apostrophes in contractions like can\'t', () => {
  const script = explainer.buildExplainerScript({
    sentence: '行けない',
    translation: "I can't go today, it's too late",
    tokens: [{ surface: '行けない', baseForm: '行く', romaji: 'ikenai', furigana: 'いけない', meaning: "can't go", start: 0, end: 4 }],
  });
  const cues = explainer.buildTtsCueSpecs(script);
  const recap = cues.find(c => c.id === 'recap-en');
  assert.ok(recap && recap.text.includes("I can't go") && recap.text.includes("it's too late"), `unexpected recap text: ${recap?.text}`);
});

test('delayed TTS opening starts playback from zero once narration resolves, and partial export retries missing cues', async () => {
  const pendingTtsResolvers = [];
  let failEnglishFirst = true;
  let exportedScript = null;
  const startedOffsets = [];
  let unlockedCtxPassed = false;

  const h = await create({}, {
    fetch: c => {
      if (c.category === 'translate') {
        return Promise.resolve({
          ok: true, status: 200,
          json: async () => [[['There is a cat.', '猫がいる']]],
        });
      }
      return new Promise(() => {});
    },
    message: req => {
      if (req.action === 'FETCH_TTS_AUDIO') {
        if (req.lang === 'en' && failEnglishFirst) {
          return Promise.resolve({ success: false, error: 'transient English TTS failure' });
        }
        return new Promise(resolve => {
          pendingTtsResolvers.push({ req, resolve });
        });
      }
      return undefined;
    },
  });

  h.window.AudioContext = class {
    constructor() { this.currentTime = 0; this.state = 'suspended'; this.destination = {}; }
    resume() { this.state = 'running'; return Promise.resolve(); }
    decodeAudioData() {
      return Promise.resolve({
        duration: 1.4,
        length: 33600,
        numberOfChannels: 1,
        sampleRate: 24000,
        getChannelData: () => new Float32Array(33600).fill(0.2),
      });
    }
    createGain() { return { gain: { value: 1, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} }; }
    createOscillator() { return { type: 'sine', frequency: { setValueAtTime() {} }, connect() {}, start() {}, stop() {} }; }
    createBufferSource() { return { buffer: null, connect() {}, start() {}, stop() {} }; }
    close() {}
  };
  h.sandbox.AudioContext = h.window.AudioContext;
  h.window.LinguaPlayExplainerVideo = {
    ...explainer,
    renderExplainerFrame() {},
    startExplainerAudio(_script, opts = {}) {
      startedOffsets.push(opts.startOffset);
      if (opts.audioContext) unlockedCtxPassed = true;
      return { stream: null, stop() {} };
    },
    async exportExplainerVideo(script) {
      exportedScript = script;
      return {
        blob: new Blob([new Uint8Array(2048)], { type: 'video/mp4' }),
        mimeType: 'video/mp4',
        extension: 'mp4',
        filename: 'langplay-explainer-test.mp4',
        width: 720,
        height: 1280,
        duration: script.duration,
      };
    },
  };
  h.sandbox.LinguaPlayExplainerVideo = h.window.LinguaPlayExplainerVideo;
  h.sandbox.requestAnimationFrame = () => 1;
  h.sandbox.cancelAnimationFrame = () => {};
  h.sandbox.URL.createObjectURL = () => 'blob:mock';
  h.sandbox.URL.revokeObjectURL = () => {};
  h.sandbox.Blob = Blob;
  const audioToggle = h.document.getElementById('lp-explainer-audio-toggle');
  if (audioToggle) audioToggle.checked = true;

  h.select('猫', '猫がいる');
  await flush();
  await h.click('lp-explainer-video-btn');
  await flush();

  // Playback must wait at 0 while opening TTS is pending, not start at 0 without narration
  assert.equal(startedOffsets.length, 0, 'opening playback must wait for TTS narration rather than starting silent');

  // Resolve Japanese TTS cues across concurrency batches (English failed transiently on first pass)
  for (let round = 0; round < 6 && startedOffsets.length === 0; round++) {
    while (pendingTtsResolvers.length) {
      pendingTtsResolvers.shift().resolve({
        success: true,
        mimeType: 'audio/mpeg',
        chunks: [Buffer.from('ja-audio').toString('base64')],
      });
    }
    await flush(8);
  }

  assert.deepEqual(startedOffsets, [0], 'playback must start from 0 once narration settles');
  assert.equal(unlockedCtxPassed, true, 'playback must reuse the AudioContext unlocked on click');

  // Now export with English TTS recovered: must retry missing English cues instead of treating partial narration as complete
  failEnglishFirst = false;
  await h.click('lp-explainer-export-btn');
  await flush(8);
  for (let round = 0; round < 6 && !exportedScript; round++) {
    while (pendingTtsResolvers.length) {
      pendingTtsResolvers.shift().resolve({
        success: true,
        mimeType: 'audio/mpeg',
        chunks: [Buffer.from('en-audio').toString('base64')],
      });
    }
    await flush(8);
  }

  assert.ok(exportedScript, 'export must complete');
  assert.ok(exportedScript.narration.some(c => c.lang === 'ja'), 'export must include cached Japanese cues');
  assert.ok(exportedScript.narration.some(c => c.lang === 'en'), 'export must retry and include missing English cues');
  const statusText = h.document.getElementById('lp-explainer-status').textContent;
  assert.ok(statusText.startsWith('Saved ') && !statusText.includes('partial TTS'), `unexpected status: ${statusText}`);
});

test('export disables style toggles, isolates its script snapshot, and reports partial TTS gaps on save', async () => {
  const pendingTtsResolvers = [];
  let exportedScript = null;

  const h = await create({}, {
    fetch: c => {
      if (c.category === 'translate') {
        return Promise.resolve({
          ok: true, status: 200,
          json: async () => [[['There is a cat.', '猫がいる']]],
        });
      }
      return new Promise(() => {});
    },
    message: req => {
      if (req.action === 'FETCH_TTS_AUDIO') {
        if (req.lang === 'en') return Promise.resolve({ success: false, error: 'offline' });
        return new Promise(resolve => { pendingTtsResolvers.push({ req, resolve }); });
      }
      return undefined;
    },
  });

  h.window.AudioContext = class {
    constructor() { this.currentTime = 0; this.state = 'running'; this.destination = {}; }
    resume() { return Promise.resolve(); }
    decodeAudioData() {
      return Promise.resolve({
        duration: 1.2,
        length: 28800,
        numberOfChannels: 1,
        sampleRate: 24000,
        getChannelData: () => new Float32Array(28800).fill(0.2),
      });
    }
    createGain() { return { gain: { value: 1, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} }; }
    createOscillator() { return { type: 'sine', frequency: { setValueAtTime() {} }, connect() {}, start() {}, stop() {} }; }
    createBufferSource() { return { buffer: null, connect() {}, start() {}, stop() {} }; }
    close() {}
  };
  h.sandbox.AudioContext = h.window.AudioContext;
  h.window.LinguaPlayExplainerVideo = {
    ...explainer,
    renderExplainerFrame() {},
    startExplainerAudio() { return { stream: null, stop() {} }; },
    async exportExplainerVideo(script) {
      exportedScript = script;
      return {
        blob: new Blob([new Uint8Array(2048)], { type: 'video/mp4' }),
        mimeType: 'video/mp4',
        extension: 'mp4',
        filename: 'langplay-explainer-test.mp4',
        width: 720,
        height: 1280,
        duration: script.duration,
      };
    },
  };
  h.sandbox.LinguaPlayExplainerVideo = h.window.LinguaPlayExplainerVideo;
  h.sandbox.requestAnimationFrame = () => 1;
  h.sandbox.cancelAnimationFrame = () => {};
  h.sandbox.URL.createObjectURL = () => 'blob:mock';
  h.sandbox.URL.revokeObjectURL = () => {};
  h.sandbox.Blob = Blob;
  const audioToggle = h.document.getElementById('lp-explainer-audio-toggle');
  if (audioToggle) audioToggle.checked = true;

  h.select('猫', '猫がいる');
  await flush();
  await h.click('lp-explainer-video-btn');
  await flush();

  // Start export while TTS is still pending, and try switching to the opposite reading style mid-export
  const furiganaBtn = h.document.getElementById('lp-explainer-reading-furigana');
  const romajiBtn = h.document.getElementById('lp-explainer-reading-romaji');
  const initialStyle = furiganaBtn.getAttribute('aria-pressed') === 'true' ? 'furigana' : 'romaji';
  const otherBtn = initialStyle === 'furigana' ? romajiBtn : furiganaBtn;
  await h.click('lp-explainer-export-btn');
  assert.equal(otherBtn.disabled, true, 'reading style buttons must disable during export');
  await h.click(otherBtn.id);

  for (let round = 0; round < 6 && !exportedScript; round++) {
    while (pendingTtsResolvers.length) {
      pendingTtsResolvers.shift().resolve({
        success: true,
        mimeType: 'audio/mpeg',
        chunks: [Buffer.from('ja-audio').toString('base64')],
      });
    }
    await flush(8);
  }

  assert.ok(exportedScript && exportedScript.readingStyle === initialStyle, 'mid-export click must not mutate export script');
  assert.ok(exportedScript.narration.some(c => c.lang === 'ja'), 'export must preserve Japanese narration');
  assert.equal(otherBtn.disabled, false, 'reading style buttons must re-enable after export');
  const statusText = h.document.getElementById('lp-explainer-status').textContent;
  assert.ok(statusText.includes('partial TTS'), `expected partial TTS warning in save status, got: ${statusText}`);
});

test('S1/S6/S7: translation during pending opening preserves wait-at-zero, cancel keeps preview narration, and repeat exports keep identical duration', async () => {
  const translateResolvers = [];
  const pendingTts = [];
  let failEnglish = true;
  const startedOffsets = [];
  const startedScripts = [];
  let unlockedCount = 0;
  const exportedDurations = [];
  const exportedScripts = [];
  let exportRejectNext = false;

  const h = await create({}, {
    fetch: c => {
      if (c.category === 'translate') {
        return new Promise(resolve => { translateResolvers.push({ url: c.url, resolve }); });
      }
      return new Promise(() => {});
    },
    message: req => {
      if (req.action === 'FETCH_TTS_AUDIO') {
        if (req.lang === 'en' && failEnglish) return Promise.resolve({ success: false, error: 'offline' });
        return new Promise(resolve => { pendingTts.push({ req, resolve }); });
      }
      return undefined;
    },
  });

  h.window.AudioContext = class {
    constructor() { this.currentTime = 0; this.state = 'suspended'; this.destination = {}; }
    resume() { this.state = 'running'; return Promise.resolve(); }
    decodeAudioData() {
      return Promise.resolve({
        duration: 1.5,
        length: 36000,
        numberOfChannels: 1,
        sampleRate: 24000,
        getChannelData: () => new Float32Array(36000).fill(0.2),
      });
    }
    createGain() { return { gain: { value: 1, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} }; }
    createOscillator() { return { type: 'sine', frequency: { setValueAtTime() {} }, connect() {}, start() {}, stop() {} }; }
    createBufferSource() { return { buffer: null, connect() {}, start() {}, stop() {} }; }
    close() {}
  };
  h.sandbox.AudioContext = h.window.AudioContext;
  h.window.LinguaPlayExplainerVideo = {
    ...explainer,
    renderExplainerFrame() {},
    startExplainerAudio(script, opts = {}) {
      startedOffsets.push(opts.startOffset);
      startedScripts.push(script);
      if (opts.audioContext) unlockedCount++;
      return { stream: null, stop() {} };
    },
    async exportExplainerVideo(script, opts = {}) {
      if (exportRejectNext) {
        exportRejectNext = false;
        throw new Error('Export cancelled.');
      }
      if (opts.signal?.aborted) throw new Error('Export cancelled.');
      exportedDurations.push(script.duration);
      exportedScripts.push(script);
      return {
        blob: new Blob([new Uint8Array(2048)], { type: 'video/mp4' }),
        mimeType: 'video/mp4',
        extension: 'mp4',
        filename: 'langplay-explainer-test.mp4',
        width: 720,
        height: 1280,
        duration: script.duration,
      };
    },
  };
  h.sandbox.LinguaPlayExplainerVideo = h.window.LinguaPlayExplainerVideo;
  h.sandbox.requestAnimationFrame = () => 1;
  h.sandbox.cancelAnimationFrame = () => {};
  h.sandbox.URL.createObjectURL = () => 'blob:mock';
  h.sandbox.URL.revokeObjectURL = () => {};
  h.sandbox.Blob = Blob;
  const audioToggle = h.document.getElementById('lp-explainer-audio-toggle');
  if (audioToggle) audioToggle.checked = true;

  // Open modal while both sentence translation and opening TTS are pending
  h.select('猫', '猫がいる');
  await flush();
  await h.click('lp-explainer-video-btn');
  await flush();
  assert.equal(startedOffsets.length, 0, 'opening must wait at 0 before TTS resolves');

  // S1: translation arrives mid-open while TTS is still pending -> must stay at 0 with preserved unlocked context
  for (const item of translateResolvers) {
    const isSentence = decodeURIComponent(item.url).includes('猫がいる');
    item.resolve({
      ok: true, status: 200,
      json: async () => [[[isSentence ? 'A cat is here' : 'cat']]],
    });
  }
  await h.worker.drain();
  await flush();
  assert.equal(startedOffsets.length, 0, 'S1: translation refresh while opening TTS is pending must not start silent playback');

  // Resolve opening Japanese TTS cues (English fails) -> playback starts from 0 with unlocked context
  for (let r = 0; r < 6 && startedOffsets.length === 0; r++) {
    while (pendingTts.length) {
      pendingTts.shift().resolve({ success: true, mimeType: 'audio/mpeg', chunks: [Buffer.from('ja').toString('base64')] });
    }
    await flush(8);
  }
  assert.deepEqual(startedOffsets, [0], 'S1: playback must start from 0 once TTS resolves after translation refresh');
  assert.equal(unlockedCount, 1, 'S1: unlocked AudioContext must survive translation refresh');

  // Pause, start export retry (with English now available), then cancel during retry -> S6: preview must keep Japanese narration
  await h.click('lp-explainer-play-btn');
  failEnglish = false;
  await h.click('lp-explainer-export-btn');
  await flush(4);
  await h.click('lp-explainer-cancel-export-btn');
  pendingTts.length = 0;
  await flush(8);
  await h.click('lp-explainer-play-btn');
  assert.ok(startedScripts.at(-1).narration.some(c => c.lang === 'ja'), 'S6: cancelling export retry must preserve preview Japanese narration');
  await h.click('lp-explainer-play-btn'); // pause

  // S7: run two consecutive full exports -> durations must be identical (no timeline drift/padding growth)
  await h.click('lp-explainer-export-btn');
  for (let r = 0; r < 6 && exportedDurations.length < 1; r++) {
    while (pendingTts.length) {
      pendingTts.shift().resolve({ success: true, mimeType: 'audio/mpeg', chunks: [Buffer.from('en').toString('base64')] });
    }
    await flush(8);
  }
  await h.click('lp-explainer-export-btn');
  for (let r = 0; r < 6 && exportedDurations.length < 2; r++) {
    while (pendingTts.length) {
      pendingTts.shift().resolve({ success: true, mimeType: 'audio/mpeg', chunks: [Buffer.from('en').toString('base64')] });
    }
    await flush(8);
  }
  assert.equal(exportedDurations.length, 2);
  assert.equal(exportedDurations[0], exportedDurations[1], 'S7: repeated exports must not lengthen duration');
  assert.ok(exportedScripts[0].narration.some(c => c.lang === 'ja') && exportedScripts[0].narration.some(c => c.lang === 'en'));
  assert.equal(exportedScripts[0].narration.length, exportedScripts[1].narration.length);
});

test('S6/S8: partial preview narration finishing during export retry is kept on cancel and preserves playhead', async () => {
  const pendingTts = [];
  const failedEnOnce = new Set();
  const startedOffsets = [];
  const startedScripts = [];

  const h = await create({}, {
    fetch: c => {
      if (c.category === 'translate') {
        return Promise.resolve({
          ok: true, status: 200,
          json: async () => [[['There is a cat.', '猫がいる']]],
        });
      }
      return new Promise(() => {});
    },
    message: req => {
      if (req.action === 'FETCH_TTS_AUDIO') {
        if (req.lang === 'en' && !failedEnOnce.has(req.text)) {
          failedEnOnce.add(req.text);
          return Promise.resolve({ success: false, error: 'offline' });
        }
        return new Promise(resolve => { pendingTts.push({ req, resolve }); });
      }
      return undefined;
    },
  });

  h.window.AudioContext = class {
    constructor() { this.currentTime = 0; this.state = 'running'; this.destination = {}; }
    resume() { return Promise.resolve(); }
    decodeAudioData() {
      return Promise.resolve({
        duration: 1.5,
        length: 36000,
        numberOfChannels: 1,
        sampleRate: 24000,
        getChannelData: () => new Float32Array(36000).fill(0.2),
      });
    }
    createGain() { return { gain: { value: 1, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} }; }
    createOscillator() { return { type: 'sine', frequency: { setValueAtTime() {} }, connect() {}, start() {}, stop() {} }; }
    createBufferSource() { return { buffer: null, connect() {}, start() {}, stop() {} }; }
    close() {}
  };
  h.sandbox.AudioContext = h.window.AudioContext;
  h.window.LinguaPlayExplainerVideo = {
    ...explainer,
    renderExplainerFrame() {},
    startExplainerAudio(script, opts = {}) {
      startedOffsets.push(opts.startOffset);
      startedScripts.push(script);
      return { stream: null, stop() {} };
    },
    async exportExplainerVideo() {
      throw new Error('exportExplainerVideo should not start when retry is cancelled');
    },
  };
  h.sandbox.LinguaPlayExplainerVideo = h.window.LinguaPlayExplainerVideo;
  h.sandbox.requestAnimationFrame = () => 1;
  h.sandbox.cancelAnimationFrame = () => {};
  const audioToggle = h.document.getElementById('lp-explainer-audio-toggle');
  if (audioToggle) audioToggle.checked = true;

  h.select('猫', '猫がいる');
  await h.worker.drain();
  await flush();
  await h.click('lp-explainer-video-btn');
  await flush();

  // Pause and scrub to ~50% while preview TTS is STILL pending
  await h.click('lp-explainer-play-btn');
  const scrub = h.document.getElementById('lp-explainer-scrub');
  scrub.value = '500';
  scrub.emit('input');
  await flush();

  // Start export while preview TTS is still pending, then resolve ONLY the pending Japanese preview cues
  await h.click('lp-explainer-export-btn');
  await flush(4);
  for (let r = 0; r < 6; r++) {
    const jaOnly = [];
    const enOnly = [];
    while (pendingTts.length) {
      const item = pendingTts.shift();
      if (item.req.lang === 'ja') jaOnly.push(item);
      else enOnly.push(item);
    }
    pendingTts.push(...enOnly);
    // Wait until English retry cue is queued (meaning preview ja load finished during export!)
    if (!jaOnly.length && pendingTts.some(x => x.req.lang === 'en')) break;
    for (const item of jaOnly) {
      item.resolve({ success: true, mimeType: 'audio/mpeg', chunks: [Buffer.from('ja').toString('base64')] });
    }
    await flush(8);
  }
  assert.ok(pendingTts.some(x => x.req.lang === 'en'), 'expected English retry request while preview ja finished during export');

  // Cancel during the English retry, then press Play
  await h.click('lp-explainer-cancel-export-btn');
  pendingTts.length = 0;
  await flush(8);
  await h.click('lp-explainer-play-btn');

  assert.ok(startedScripts.at(-1).narration.some(c => c.lang === 'ja'), 'S6: cancelling export retry must retain preview Japanese narration finished during export');
  assert.ok(startedOffsets.at(-1) > 5, `S8: playhead must stay near scrubbed ~50% position, got ${startedOffsets.at(-1)}`);
});

test('buildExplainerScript adds Q&A scene, strips Markdown, highlights referenced tokens, and aligns TTS cues', () => {
  const sentence = 'ふたりにしか分からない告白を';
  const matches = grammar.detectGrammarPatterns(sentence);
  const tokens = [
    { surface: 'ふたり', baseForm: 'ふたり', romaji: 'futari', furigana: 'ふたり', meaning: 'two people', status: 'new', start: 0, end: 3 },
    { surface: 'に', baseForm: 'に', romaji: 'ni', furigana: 'に', meaning: '', status: 'new', start: 3, end: 4 },
    { surface: 'しか', baseForm: 'しか', romaji: 'shika', furigana: 'しか', meaning: 'only', status: 'new', start: 4, end: 6 },
    { surface: '分からない', baseForm: '分かる', romaji: 'wakaranai', furigana: 'わからない', meaning: 'cannot understand', status: 'new', start: 6, end: 11 },
    { surface: '告白', baseForm: '告白', romaji: 'kokuhaku', furigana: 'こくはく', meaning: 'confession', status: 'learning', start: 11, end: 13 },
    { surface: 'を', baseForm: 'を', romaji: 'o', furigana: 'を', meaning: 'object marker', status: 'new', start: 13, end: 14 },
  ];

  // Without Q&A: stays 5 scenes
  const plainScript = explainer.buildExplainerScript({
    sentence,
    translation: 'A confession that only the two of us can understand',
    tokens,
    grammarMatches: matches,
  });
  assert.deepEqual(plainScript.scenes.map(s => s.id), ['hook', 'focus', 'grammar', 'vocab', 'recap']);
  assert.deepEqual(plainScript.qa, []);

  // With >3 Q&A items (including Markdown + horizontal rules): keeps latest 3, strips Markdown, highlights tokens
  const qaScript = explainer.buildExplainerScript({
    sentence,
    translation: 'A confession that only the two of us can understand',
    tokens,
    grammarMatches: matches,
    qaItems: [
      { question: 'Oldest question ignored', answer: 'Oldest answer ignored.' },
      { question: 'Why is を at the end?', answer: '**Trailing を (o)** leaves the verb unspoken.\n---\n- Creates a poetic, open ending.' },
      { question: 'Why is shika paired with a negative verb?', answer: '`しか` always requires a negative verb to mean *only*.' },
      { question: 'なぜ「が」?', answer: '強調するためです!' },
    ],
  });

  assert.deepEqual(qaScript.scenes.map(s => s.id), ['hook', 'focus', 'grammar', 'vocab', 'qa', 'recap']);
  assert.equal(qaScript.qa.length, 3, 'keeps only the latest 3 Q&A pairs');
  assert.equal(qaScript.qa[0].question, 'Why is を at the end?');
  assert.ok(!qaScript.qa[0].answer.includes('**') && !qaScript.qa[0].answer.includes('---'), 'must strip Markdown bold markers and horizontal rules');
  assert.ok(!qaScript.qa[1].answer.includes('`') && !qaScript.qa[1].answer.includes('*'), 'must strip inline code and italic markers');
  assert.deepEqual(qaScript.qa[0].highlightTokenIndices, [5], 'should highlight trailing を token');
  assert.deepEqual(qaScript.qa[1].highlightTokenIndices, [2], 'should highlight しか when question uses romaji shika');

  // Verify Canvas rendering draws Q&A text + multi-question counter without raw Markdown
  const drawnTexts = [];
  const fakeCtx = {
    font: '', fillStyle: '', strokeStyle: '', lineWidth: 1, lineCap: '',
    textAlign: '', textBaseline: '', globalAlpha: 1, shadowColor: '', shadowBlur: 0, shadowOffsetY: 0,
    save() {}, restore() {}, translate() {}, scale() {}, beginPath() {}, closePath() {},
    moveTo() {}, lineTo() {}, arcTo() {}, arc() {}, fill() {}, stroke() {}, fillRect() {},
    createRadialGradient() { return { addColorStop() {} }; },
    createLinearGradient() { return { addColorStop() {} }; },
    measureText(s) { return { width: String(s).length * 11 }; },
    fillText(s) { drawnTexts.push(String(s)); },
  };
  const qaScene = qaScript.scenes.find(s => s.id === 'qa');
  explainer.renderExplainerFrame(fakeCtx, qaScript, qaScene.start + 1.6);
  assert.ok(drawnTexts.some(t => t.includes('ASK ABOUT THIS SENTENCE')), 'must render Q&A header');
  assert.ok(drawnTexts.some(t => t.includes('1 / 3')), 'must render multi-Q&A counter badge');
  assert.ok(drawnTexts.some(t => t.includes('Why is を at the end?')), 'must render question text');
  assert.ok(drawnTexts.some(t => t.includes('SENSEI ANSWER')), 'must render Sensei answer eyebrow');
  assert.ok(drawnTexts.every(t => !t.includes('**') && !t.includes('`')), 'rendered canvas text must not contain raw Markdown');

  // Verify TTS cue specs include Q&A cues (English cleaned of kanji/kana, Japanese-only fallback to ja)
  const specs = explainer.buildTtsCueSpecs(qaScript);
  const qa0Q = specs.find(s => s.id === 'qa-0-q');
  const qa0A = specs.find(s => s.id === 'qa-0-a');
  const qa2Q = specs.find(s => s.id === 'qa-2-q');
  const qa2A = specs.find(s => s.id === 'qa-2-a');
  assert.ok(qa0Q && qa0Q.lang === 'en' && !/[\u3040-\u30ff\u3400-\u9fff]/.test(qa0Q.text));
  assert.ok(qa0A && qa0A.lang === 'en' && !/[\u3040-\u30ff\u3400-\u9fff]/.test(qa0A.text));
  assert.ok(qa2Q && qa2Q.lang === 'ja', 'Japanese-only question should fall back to ja TTS');
  assert.ok(qa2A && qa2A.lang === 'ja', 'Japanese-only answer should fall back to ja TTS');

  // Verify applyNarrationToScript aligns qaTimings and preserves final recap duration
  const fakeBuffers = new Map();
  for (const sp of specs) fakeBuffers.set(sp.id, { duration: 1.6 });
  const narrated = explainer.applyNarrationToScript(qaScript, fakeBuffers);
  assert.equal(narrated.scenes.length, 6);
  assert.equal(narrated.qaTimings.length, 3);
  const narratedRecap = narrated.scenes.find(s => s.id === 'recap');
  assert.equal(narrated.duration, Number(narratedRecap.end.toFixed(2)), 'total duration must end at recap, not qa');
  assert.ok(narrated.narration.some(c => c.id === 'qa-0-a'), 'narrated script must schedule Q&A answer audio');
});

test('Study drawer includes existing Q&A, auto-submits typed draft question, waits during export, and handles Sensei errors', async () => {
  const senseiRequests = [];
  const exportedScripts = [];

  const h = await create({}, {
    fetch: c => {
      if (c.category === 'translate') {
        return Promise.resolve({
          ok: true, status: 200,
          json: async () => [[['A confession only the two of us can understand', 'ふたりにしか分からない告白を']]],
        });
      }
      return new Promise(() => {});
    },
    message: req => {
      if (req.action === 'CALL_9ROUTER_AI') {
        return new Promise(resolve => { senseiRequests.push({ req, resolve }); });
      }
      if (req.action === 'FETCH_TTS_AUDIO') {
        return Promise.resolve({ success: true, mimeType: 'audio/mpeg', chunks: [Buffer.from('tts').toString('base64')] });
      }
      return undefined;
    },
  });

  h.window.AudioContext = class {
    constructor() { this.currentTime = 0; this.state = 'running'; this.destination = {}; }
    resume() { return Promise.resolve(); }
    decodeAudioData() {
      return Promise.resolve({
        duration: 1.0,
        length: 24000,
        numberOfChannels: 1,
        sampleRate: 24000,
        getChannelData: () => new Float32Array(24000).fill(0.2),
      });
    }
    createGain() { return { gain: { value: 1, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} }; }
    createOscillator() { return { type: 'sine', frequency: { setValueAtTime() {} }, connect() {}, start() {}, stop() {} }; }
    createBufferSource() { return { buffer: null, connect() {}, start() {}, stop() {} }; }
    close() {}
  };
  h.sandbox.AudioContext = h.window.AudioContext;
  h.window.LinguaPlayExplainerVideo = {
    ...explainer,
    renderExplainerFrame() {},
    startExplainerAudio() { return { stream: null, stop() {} }; },
    async exportExplainerVideo(script) {
      exportedScripts.push(script);
      return {
        blob: new Blob(['webm'], { type: 'video/webm' }),
        mimeType: 'video/webm',
        extension: 'webm',
        filename: 'langplay-explainer-qa.webm',
        width: 720,
        height: 1280,
        duration: script.duration,
      };
    },
  };
  h.sandbox.LinguaPlayExplainerVideo = h.window.LinguaPlayExplainerVideo;
  h.sandbox.requestAnimationFrame = () => 1;
  h.sandbox.cancelAnimationFrame = () => {};
  const audioToggle = h.document.getElementById('lp-explainer-audio-toggle');
  if (audioToggle) audioToggle.checked = true;

  h.select('告白', 'ふたりにしか分からない告白を');
  await h.worker.drain();
  await flush();

  // 1. Type a question in "Ask about this sentence" WITHOUT clicking Ask, then click Explainer video
  const chatInput = h.document.getElementById('lp-chat-input');
  chatInput.value = 'Why is を at the end?';
  await h.click('lp-explainer-video-btn');
  await flush(4);

  assert.equal(chatInput.value, '', 'opening explainer video must submit and clear draft question');
  assert.equal(senseiRequests.length, 1, 'must automatically ask Sensei the draft question');
  const scenesPending = h.document.getElementById('lp-explainer-scenes').children;
  assert.equal(scenesPending.length, 6, 'modal must include Q&A scene while Sensei is answering');
  assert.ok(scenesPending[4].textContent.includes('Q&A'));

  // 2. Click Download while Sensei is STILL answering -> export waits for Sensei, then exports answered Q&A + TTS
  await h.click('lp-explainer-export-btn');
  await flush(4);
  assert.equal(exportedScripts.length, 0, 'export must wait for in-flight Sensei answer before recording');
  assert.ok(h.document.getElementById('lp-explainer-status').textContent.includes('Waiting for Sensei answer'));

  senseiRequests[0].resolve({
    success: true,
    content: '**を (o)** at the end leaves the final verb implied for a poetic open ending.',
  });
  await flush(12);

  assert.equal(exportedScripts.length, 1, 'export must finish once Sensei answers');
  assert.equal(exportedScripts[0].qa.length, 1);
  assert.equal(exportedScripts[0].qa[0].pending, false);
  assert.ok(exportedScripts[0].qa[0].answer.includes('poetic open ending'));
  assert.ok(exportedScripts[0].narration.some(c => c.id === 'qa-0-a'), 'exported video must narrate Sensei answer');

  // 3. Reopen explainer video on the same sentence -> existing answered Q&A is preserved without re-querying Sensei
  await h.click('lp-explainer-close-btn');
  await flush();
  await h.click('lp-explainer-video-btn');
  await flush(6);
  assert.equal(senseiRequests.length, 1, 'reopening must reuse existing Sensei Q&A');
  assert.equal(h.document.getElementById('lp-explainer-scenes').children.length, 6);

  // 4. Select a new sentence, type a question, and simulate a Sensei error -> pending Q&A scene is cleanly removed
  await h.click('lp-explainer-close-btn');
  h.select('猫', '猫がいる');
  await h.worker.drain();
  await flush();
  chatInput.value = 'Why is が used here?';
  await h.click('lp-explainer-video-btn');
  await flush(4);
  assert.equal(senseiRequests.length, 2);
  assert.equal(h.document.getElementById('lp-explainer-scenes').children.length, 6);

  senseiRequests[1].resolve({ success: false, error: 'Router unavailable' });
  await flush(8);
  assert.equal(h.document.getElementById('lp-explainer-scenes').children.length, 5, 'failed Sensei answer must remove pending Q&A scene');
});
