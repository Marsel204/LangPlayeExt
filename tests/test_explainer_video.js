'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const grammar = require('../js/grammar-patterns.js');
const explainer = require('../js/explainer-video.js');
const { create, flush } = require('./perf/lib/shipped');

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
