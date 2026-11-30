const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const wanakana = require('../lib/wanakana.min.js');
const YomitanDeinflector = require('../lib/yomitan-deinflector.js');

const root = path.join(__dirname, '..');
const content = fs.readFileSync(path.join(root, 'content.js'), 'utf8');

// Execute production functions. The DOM and network are test doubles; no API
// credentials, browser profile, local server, or external service is used.
function createContentHarness(config = {}, parser = undefined) {
  const elements = new Map();
  class Element {
    constructor() {
      this.style = { setProperty(name, value) { this[name] = value; } };
      this.children = [];
      this.listeners = {};
      this.value = '';
      this.dataset = {};
      this.attributes = {};
      this.offsetParent = {};
      const classes = new Set();
      this.classList = {
        add: (...names) => names.forEach(name => classes.add(name)),
        remove: (...names) => names.forEach(name => classes.delete(name)),
        contains: name => classes.has(name),
        toggle(name, force = !classes.has(name)) {
          if (force) classes.add(name); else classes.delete(name);
          return force;
        },
      };
      this._html = '';
      this._text = '';
    }
    set id(value) { this._id = value; elements.set(value, this); }
    get id() { return this._id; }
    set className(value) { this.classList.add(...value.split(/\s+/).filter(Boolean)); }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    getAttribute(name) { return this.attributes[name] ?? null; }
    set innerHTML(value) {
      this._html = value;
      this._text = value.replace(/<[^>]*>/g, '');
      this.children = [];
      for (const match of value.matchAll(/id="([^"]+)"/g)) {
        const child = new Element();
        child.id = match[1];
        this.appendChild(child);
      }
    }
    get innerHTML() { return this._html; }
    set textContent(value) { this._text = value; this._html = value; }
    get textContent() { return this._text; }
    get firstChild() { return this.children[0] || null; }
    get nextElementSibling() { return this.parentElement?.children[this.parentElement.children.indexOf(this) + 1] || null; }
    appendChild(child) { child.remove(); child.parentElement = this; this.children.push(child); return child; }
    insertBefore(child, anchor) {
      if (!anchor) return this.appendChild(child);
      child.remove();
      child.parentElement = this;
      this.children.splice(this.children.indexOf(anchor), 0, child);
      return child;
    }
    addEventListener(name, callback) { this.listeners[name] = callback; }
    querySelectorAll(selector) {
      const descendants = this.children.flatMap(child => [child, ...child.querySelectorAll('*')]);
      return descendants.filter(child => selector === '*' || (selector.startsWith('#') ? child.id === selector.slice(1) : selector.startsWith('.') && child.classList.contains(selector.slice(1))));
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    contains(element) { return this === element || this.children.some(child => child.contains(element)); }
    getBoundingClientRect() { return { top:470, bottom:510, left:0, right:900, width:40, height:40 }; }
    scrollIntoView() {}
    focus() {}
    remove() {
      if (this.parentElement) {
        this.parentElement.children = this.parentElement.children.filter(c => c !== this);
      }
      this.parentElement = null;
    }
  }
  const body = new Element();
  const player = new Element();
  player.getBoundingClientRect = () => ({ top:0, bottom:510, left:0, right:900, width:900, height:510 });
  const nativeBar = new Element();
  nativeBar.className = 'ytp-chrome-bottom';
  const nativeControls = new Element();
  nativeControls.className = 'ytp-right-controls';
  const nativeCC = new Element();
  nativeCC.className = 'ytp-button ytp-subtitles-button';
  nativeControls.appendChild(nativeCC);
  nativeBar.appendChild(nativeControls);
  player.appendChild(nativeBar);
  const secondary = new Element();
  const calls = [];
  const pending = [];
  const sandbox = {
    console,
    LinguaPlayParser: parser,
    window: { wanakana, location: { search: '', href: 'https://www.youtube.com/watch' }, addEventListener() {} },
    document: {
      body,
      documentElement: new Element(),
      getElementById: id => elements.get(id) || null,
      querySelector: selector => selector === '#movie_player' ? player : selector === '#secondary-inner' ? secondary : null,
      querySelectorAll: () => [],
      createElement: () => new Element(),
      addEventListener() {},
    },
    chrome: { runtime: { sendMessage(request, callback) {
      if (request.action === 'TRANSLATE_JAPANESE') { callback?.({success: true, translation: 'translation'}); return; }
      if (request.action === 'TRANSLATE_WORDS') { callback?.({success: true, meanings: {}}); return; }
      if (request.action === 'RECORD_STUDY_HISTORY') { callback?.({success: true}); return; }
      calls.push(JSON.parse(JSON.stringify(request))); pending.push(callback);
    } }, storage: { local: {
      get: (_keys, callback) => callback(config),
      set: () => {},
    } } },
    MutationObserver: class { observe() {} disconnect() {} },
    AbortSignal,
    URL,
    URLSearchParams,
    setInterval() {},
    setTimeout() {},
    clearTimeout() {},
    fetch(url, options) {
      calls.push({ url, options });
      if (url.includes('translate.googleapis.com')) {
        return Promise.resolve({ ok: true, json: async () => [[['translation']]] });
      }
      return new Promise(resolve => pending.push(resolve));
    },
  };
  // Expose functions from their real closure without changing the source file.
  const instrumented = content
    .replace('    setupLiveCaptionHooking();\n  }',
      '    globalThis.chatApi = { sendSenseiQuestion, callSenseiLlmApi };\n    setupLiveCaptionHooking();\n  }')
    .replace(/\}\)\(\);\s*$/, `globalThis.contentApi = {
      getWordReading, generateSentenceRomaji, handleTokenClick, injectUI, renderSentenceTokens, onTimeUpdate, checkAndInitVideo,
      setPlayback(video, cues) { activeVideoEl = video; subtitleTimeline = cues; currentSubIndex = -1; }
    };})();`);
  vm.runInNewContext(instrumented, sandbox, { filename: 'content.js' });
  sandbox.contentApi.injectUI();
  return { ...sandbox.contentApi, ...sandbox.chatApi, sandbox, elements, calls, pending };
}

function clickVisibility(h) {
  let stopped = false;
  h.elements.get('linguaplay-visibility-toggle').listeners.click({ stopPropagation() { stopped = true; } });
  assert.equal(stopped, true, 'Visibility clicks must not reach the video player');
}

function parsingHarness() {
  const requests = new Map();
  const h = createContentHarness({}, { create: options => require('../js/japanese-parser.js').create({
    ...options, transport: text => new Promise(resolve => requests.set(text, resolve)),
  }) });
  const token = (surface, reading, baseForm = surface, start = 0, pos = '名詞') => ({ surface, reading, baseForm, pos, start, end: start + surface.length });
  const tick = () => new Promise(resolve => setImmediate(resolve));
  return { h, requests, token, tick };
}

test('the production overlay and drawer use parsed readings, grouped inflections and lemmas', async () => {
  const { h, requests, token, tick } = parsingHarness();
  h.renderSentenceTokens('来ない');
  await tick();
  requests.get('来ない')({ tokens: [token('来ない', 'コナイ', '来る', 0, '動詞')] });
  await tick();
  const button = h.elements.get('linguaplay-yt-tokens').children[0];
  assert.equal(button.dataset.word, '来ない');
  assert.equal(button.dataset.baseform, '来る');
  assert.equal(button.querySelector('.linguaplay-token-reading').textContent, 'こない');
  button.listeners.click({ stopPropagation() {} });
  await tick();
  assert.equal(h.elements.get('lp-active-romaji').textContent, 'こない (konai)');
  assert.equal(h.elements.get('lp-active-pos').textContent, '(Base: 来る)');
  assert.ok(h.elements.get('lp-sentence-romaji').innerHTML.includes('konai'));
  assert.ok(h.elements.get('lp-chat-sentence-romaji').innerHTML.includes('konai'));
});

test('parsing completed after hide and drawer close preserves visibility and current context', async () => {
  const { h, requests, token, tick } = parsingHarness();
  h.renderSentenceTokens('学校');
  h.handleTokenClick({ surface: '学校', baseForm: '学校', start: 2 }, '  学校  ');
  h.elements.get('lp-dismiss-btn').listeners.click();
  clickVisibility(h);
  await tick();
  requests.get('学校')({ tokens: [token('学校', 'ガッコウ')] });
  await tick();
  assert.equal(h.elements.get('lp-active-romaji').textContent, 'がっこう (gakkou)', 'Leading whitespace must not break clicked offsets');
  assert.equal(h.elements.get('linguaplay-yt-drawer').classList.contains('hidden'), true);
  assert.equal(h.sandbox.document.documentElement.classList.contains('linguaplay-subtitles-hidden'), true);
  clickVisibility(h);
  assert.equal(h.elements.get('linguaplay-yt-drawer').classList.contains('hidden'), true);
});

test('late parser results cannot replace a newer caption, cleared overlay or selected word', async () => {
  const { h, requests, token, tick } = parsingHarness();
  h.renderSentenceTokens('学校');
  h.handleTokenClick({ surface: '学校', baseForm: '学校' }, '学校');
  h.renderSentenceTokens('来ない');
  h.handleTokenClick({ surface: '来ない', baseForm: '来ない' }, '来ない');
  await tick();
  requests.get('学校')({ tokens: [token('学校', 'ガッコウ')] });
  await tick();
  assert.equal(h.elements.get('lp-active-word').textContent, '来ない');
  assert.ok(h.elements.get('linguaplay-yt-tokens').children.some(el => el.dataset.word === '来'));
  h.renderSentenceTokens('');
  requests.get('来ない')({ tokens: [token('来ない', 'コナイ', '来る', 0, '動詞')] });
  await tick();
  assert.equal(h.elements.get('linguaplay-yt-tokens').children.length, 0);
  assert.equal(h.elements.get('lp-active-romaji').textContent, 'こない (konai)');
});

test('YouTube startup follows playback, including already-playing and replacement videos', async () => {
  const h = createContentHarness();
  const messages = [];
  h.sandbox.chrome.runtime = { sendMessage(message, callback) {
    if (message.action === 'TRANSLATE_JAPANESE') { callback?.({success: true, translation: 'translation'}); return; }
    if (message.action === 'FETCH_BACKEND_CAPTIONS') {
      callback?.({ success: true, vtt: 'WEBVTT\n\n00:00:00.000 --> 00:00:02.000\n猫\n' });
      return;
    }
    messages.push(message); callback?.({ success: true });
  } };
  h.sandbox.window.location.search = '?v=playback-test';
  const originalSelector = h.sandbox.document.querySelector;
  const createVideo = paused => ({ paused, ended: false, currentTime: 0, listeners: {}, addEventListener(name, fn) { this.listeners[name] = fn; }, removeEventListener(name, fn) { if (this.listeners[name] === fn) delete this.listeners[name]; } });
  let video = createVideo(true);
  h.sandbox.document.querySelector = selector => selector === 'video' ? video : originalSelector(selector);
  await h.checkAndInitVideo();
  assert.equal(messages.length, 0, 'Opening a paused video does not start the server');
  video.paused = false;
  video.listeners.playing();
  assert.equal(messages.length, 1);
  await h.checkAndInitVideo();
  assert.equal(messages.length, 1, 'Periodic checks do not launch again for the same playing element');
  const previous = video;
  video = createVideo(false);
  await h.checkAndInitVideo();
  assert.equal(messages.length, 2, 'Playback already in progress is detected when binding');
  assert.equal(previous.listeners.playing, undefined);
  video.ended = true;
  video.listeners.playing();
  assert.equal(messages.length, 2);
});

test('visibility toggles independently of toolbar, readings and drawer state', () => {
  const h = createContentHarness({ linguaplay_reading_mode: 'romaji' });
  const button = h.elements.get('linguaplay-visibility-toggle');
  const drawer = h.elements.get('linguaplay-yt-drawer');
  const widget = h.elements.get('linguaplay-yt-widget');
  assert.equal(button.getAttribute('aria-pressed'), 'false');
  assert.equal(drawer.classList.contains('hidden'), true);
  clickVisibility(h);
  assert.equal(h.sandbox.document.documentElement.classList.contains('linguaplay-subtitles-hidden'), true);
  assert.equal(button.getAttribute('aria-pressed'), 'true');
  assert.equal(button.title, 'Show Japanese subtitles and translation');
  assert.equal(widget.classList.contains('collapsed'), true);
  h.elements.get('linguaplay-toggle-trigger').listeners.click({ stopPropagation() {} });
  assert.equal(widget.classList.contains('collapsed'), false);
  assert.equal(button.getAttribute('aria-pressed'), 'true');
  clickVisibility(h);
  assert.equal(button.title, 'Hide Japanese subtitles and translation');
  assert.equal(drawer.classList.contains('hidden'), true, 'An explicitly closed drawer stays closed');
  h.renderSentenceTokens('猫');
  assert.ok(h.elements.get('linguaplay-yt-tokens').children[0].querySelector('.linguaplay-token-reading').textContent.includes('neko'));
});

test('subtitle tracking continues while hidden and restoration uses the current time', () => {
  const h = createContentHarness();
  const video = { currentTime: 1 };
  h.setPlayback(video, [{ start: 0, end: 2, text: '猫' }, { start: 3, end: 5, text: '犬' }]);
  h.onTimeUpdate();
  clickVisibility(h);
  video.currentTime = 4;
  h.onTimeUpdate();
  assert.equal(h.elements.get('linguaplay-yt-tokens').children[0].querySelector('.linguaplay-jp-text').textContent, '犬');
  assert.equal(h.sandbox.document.documentElement.classList.contains('linguaplay-subtitles-hidden'), true);
  video.currentTime = 6; // Seek without a timeupdate before restoring.
  clickVisibility(h);
  assert.equal(h.elements.get('linguaplay-yt-tokens-overlay').classList.contains('active'), false);
  assert.equal(h.elements.get('linguaplay-yt-tokens').children.length, 0);
});

test('a completed translation while hidden is retained for the previously open drawer', async () => {
  const h = createContentHarness();
  h.handleTokenClick({ surface: '猫', baseForm: '猫' }, '猫がいる');
  clickVisibility(h);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.elements.get('lp-sentence-en').textContent, 'translation');
  assert.equal(h.sandbox.document.documentElement.classList.contains('linguaplay-subtitles-hidden'), true);
  assert.equal(h.elements.get('linguaplay-yt-drawer').classList.contains('hidden'), false);
  clickVisibility(h);
  assert.equal(h.elements.get('linguaplay-yt-drawer').classList.contains('hidden'), false);
  h.elements.get('lp-dismiss-btn').listeners.click();
  clickVisibility(h);
  clickVisibility(h);
  assert.equal(h.elements.get('linguaplay-yt-drawer').classList.contains('hidden'), true);
});

test('visibility controls isolate pointer and keyboard events without preventing button activation', () => {
  const h = createContentHarness();
  for (const name of ['keydown', 'keyup', 'pointerdown', 'pointerup']) {
    let stopped = false;
    h.elements.get('linguaplay-yt-controls').listeners[name]({ stopPropagation() { stopped = true; } });
    assert.equal(stopped, true, name);
  }
});

test('native controls are placed before CC and reattached without duplicate buttons', () => {
  const h = createContentHarness();
  const player = h.sandbox.document.querySelector('#movie_player');
  const group = h.elements.get('linguaplay-yt-controls');
  const right = player.querySelector('.ytp-right-controls');
  assert.equal(right.firstChild, group);
  assert.equal(group.children[0].id, 'linguaplay-visibility-toggle');
  assert.equal(group.children[1].id, 'linguaplay-sub-status');
  assert.equal(group.children[2].id, 'linguaplay-toggle-trigger');
  h.injectUI();
  h.injectUI();
  assert.equal(right.children.filter(child => child === group).length, 1);
  right.remove();
  h.injectUI();
  assert.equal(group.parentElement, null);
  const replacement = h.sandbox.document.createElement('div');
  replacement.className = 'ytp-right-controls';
  const gear = h.sandbox.document.createElement('button');
  gear.className = 'ytp-button';
  replacement.appendChild(gear);
  player.appendChild(replacement);
  h.injectUI();
  assert.equal(replacement.firstChild, group, 'Without CC, use the first native control');
  assert.equal(group.nextElementSibling, gear);
});

test('the settings control toggles the toolbar and its accessible expanded state', () => {
  const h = createContentHarness();
  const settings = h.elements.get('linguaplay-toggle-trigger');
  const widget = h.elements.get('linguaplay-yt-widget');
  for (const expanded of [true, false, true]) {
    settings.listeners.click({ stopPropagation() {} });
    assert.equal(settings.getAttribute('aria-expanded'), String(expanded));
    assert.equal(widget.classList.contains('collapsed'), !expanded);
  }
  h.elements.get('linguaplay-collapse-btn').listeners.click({ stopPropagation() {} });
  assert.equal(settings.getAttribute('aria-expanded'), 'false');
});

test('a fresh page session resets subtitle visibility', () => {
  const h = createContentHarness();
  clickVisibility(h);
  const nextPage = createContentHarness();
  assert.equal(nextPage.elements.get('linguaplay-visibility-toggle').getAttribute('aria-pressed'), 'false');
  assert.equal(nextPage.sandbox.document.documentElement.classList.contains('linguaplay-subtitles-hidden'), false);
});

test('the toolbar logo disables learning and restores original captions', () => {
  const h = createContentHarness();
  const player = h.sandbox.document.querySelector('#movie_player');
  h.renderSentenceTokens('猫');
  h.handleTokenClick({ surface: '猫', baseForm: '猫' }, '猫');
  assert.equal(player.classList.contains('linguaplay-has-japanese'), true);
  const logo = h.elements.get('linguaplay-bar-logo');
  assert.ok(logo, 'The current toolbar must retain the PR logo control');
  logo.listeners.click({ stopPropagation() {} });
  assert.equal(player.classList.contains('linguaplay-has-japanese'), false);
  assert.equal(h.elements.get('linguaplay-yt-tokens-overlay').classList.contains('active'), false);
  assert.equal(h.elements.get('linguaplay-yt-drawer').classList.contains('hidden'), true);
  assert.equal(h.elements.get('linguaplay-toggle-trigger').classList.contains('app-disabled'), true);
  assert.equal(h.elements.get('linguaplay-toggle-trigger').getAttribute('aria-expanded'), 'false');
  h.renderSentenceTokens('犬');
  assert.equal(player.classList.contains('linguaplay-has-japanese'), false);
  assert.equal(h.elements.get('linguaplay-yt-tokens').children.length, 0);
});

test('re-enabling the app renders the current cue after playback advances while off', () => {
  const h = createContentHarness();
  const video = { currentTime: 1 };
  h.setPlayback(video, [{ start: 0, end: 2, text: '猫' }, { start: 3, end: 5, text: '犬' }]);
  h.onTimeUpdate();
  const logo = h.elements.get('linguaplay-bar-logo');
  assert.ok(logo);
  logo.listeners.click({ stopPropagation() {} });
  video.currentTime = 4;
  h.onTimeUpdate();
  h.elements.get('linguaplay-toggle-trigger').listeners.click({ stopPropagation() {} });
  assert.equal(h.elements.get('linguaplay-yt-tokens').children[0].querySelector('.linguaplay-jp-text').textContent, '犬');
  assert.equal(h.elements.get('linguaplay-toggle-trigger').classList.contains('app-disabled'), false);
  assert.equal(h.elements.get('linguaplay-toggle-trigger').getAttribute('aria-expanded'), 'true');
});

test('a saved disabled app keeps original captions available after UI injection', () => {
  const h = createContentHarness({ linguaplay_app_enabled: false });
  h.renderSentenceTokens('猫');
  assert.equal(h.sandbox.document.querySelector('#movie_player').classList.contains('linguaplay-has-japanese'), false);
  assert.equal(h.elements.get('linguaplay-toggle-trigger').classList.contains('app-disabled'), true);
  assert.equal(h.elements.get('linguaplay-yt-widget').classList.contains('collapsed'), true);
  assert.equal(h.elements.get('linguaplay-yt-tokens').children.length, 0);
});

test('live subtitle readings retain the irregular 来る stem', () => {
  const h = createContentHarness();
  for (const [word, expected] of [['来た', 'きた'], ['来て', 'きて'], ['来ない', 'こない'], ['来ます', 'きます']]) {
    assert.equal(h.getWordReading(word).furigana, expected, word);
  }
});

test('control: ordinary subtitle words still use the production reading engine', () => {
  const h = createContentHarness();
  assert.equal(h.getWordReading('食べました').furigana, 'たべました');
  assert.equal(h.generateSentenceRomaji('僕を走らせる魔法だ', ''), 'boku o hashiraseru mahou da');
});

test('行った retains its previously supported 行く reading', () => {
  const h = createContentHarness();
  assert.equal(h.getWordReading('行った').furigana, 'いった');
  assert.equal(h.generateSentenceRomaji('東京へ行った', ''), 'toukyou e itta');
});

for (const [surface, base] of [['飲んだ', '飲む'], ['泳ぎました', '泳ぐ'], ['遊ぼう', '遊ぶ']]) {
  test(`deinflection resolves ${surface} to ${base}`, () => {
    const terms = new YomitanDeinflector().deinflect(surface).map(result => result.term);
    assert.ok(terms.includes(base), `Expected ${base}; actual candidates: ${terms.join(', ')}`);
    assert.ok(terms.every(term => !term.includes('\ufffd')), 'Candidates must not contain replacement characters');
  });
}

test('9Router is used by default even when a legacy provider preference is saved', async () => {
  const h = createContentHarness({ linguaplay_ai_provider: 'removed-provider' });
  h.elements.get('lp-active-word').textContent = '猫';
  await h.elements.get('lp-ai-btn').listeners.click();
  assert.equal(h.calls.at(-1).action, 'CALL_9ROUTER_AI');
  assert.equal(h.calls.at(-1).isJson, true);
});

test('a router analysis error opens settings without falling back to another AI service', async () => {
  const h = createContentHarness({ linguaplay_ai_provider: 'removed-provider' });
  await h.elements.get('lp-ai-btn').listeners.click();
  h.pending[0]({ success: false, error: 'Router is offline <test>' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.calls.length, 1, 'A router error must not trigger a second AI request');
  assert.equal(h.elements.get('lp-ai-loading').style.display, 'none');
  assert.equal(h.elements.get('lp-ai-error-text').textContent, '9Router: Router is offline <test>');
  assert.equal(h.elements.has('lp-inline-provider'), false);
  assert.equal(typeof h.elements.get('lp-go-options-btn').listeners.click, 'function');
});

test('a chat response for a previous word cannot enter the new conversation', async () => {
  const h = createContentHarness();
  h.handleTokenClick({ surface: '猫', baseForm: '猫' }, '猫がいる');
  await h.sendSenseiQuestion('Explain 猫');
  assert.equal(h.pending.length, 1, 'The first production chat request must be in flight');

  h.handleTokenClick({ surface: '犬', baseForm: '犬' }, '犬がいる');
  h.pending.shift()({ success: true, content: 'Old answer about 猫' });
  await new Promise(resolve => setImmediate(resolve));

  const messages = h.elements.get('lp-chat-messages').children.map(child => child.textContent);
  await h.sendSenseiQuestion('Explain 犬');
  const nextBody = h.calls.filter(call => call.action === 'CALL_9ROUTER_AI').at(-1);
  assert.deepEqual({
    displayedMessages: messages,
    previousRepliesSentToApi: nextBody.messages.filter(message => message.content.includes('Old answer about 猫')),
  }, { displayedMessages: [], previousRepliesSentToApi: [] },
  'The new conversation must neither display nor send the previous word\'s late reply');
});

test('chat sends its sentence context through the 9Router worker', async () => {
  const h = createContentHarness();
  h.handleTokenClick({ surface: '猫', baseForm: '猫' }, '猫がいる');
  await h.sendSenseiQuestion('Explain 猫');
  const body = h.calls.find(call => call.action === 'CALL_9ROUTER_AI');
  assert.ok(body.messages[0].content.includes('猫がいる'));
  h.pending.shift()({ success: true, content: 'A current answer' });
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(h.elements.get('lp-chat-messages').children.some(child => child.textContent === 'A current answer'));
});

test('chat rejects overlapping sends without losing a draft and sends ordered history afterward', async () => {
  const h = createContentHarness();
  assert.equal(h.sendSenseiQuestion('Question one'), true);
  assert.equal(h.elements.get('lp-chat-send-btn').disabled, true);
  assert.equal(h.sendSenseiQuestion('Question two'), false);
  const input = h.elements.get('lp-chat-input');
  input.value = 'Question two';
  input.listeners.keydown({ key: 'Enter' });
  assert.equal(input.value, 'Question two');
  assert.equal(h.pending.length, 1);
  h.pending[0]({ success: true, content: 'Answer one' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.elements.get('lp-chat-send-btn').disabled, false);
  input.listeners.keydown({ key: 'Enter' });
  assert.equal(input.value, '');
  const request = h.calls.at(-1);
  assert.deepEqual(request.messages.slice(1), [
    { role: 'user', content: 'Question one' },
    { role: 'assistant', content: 'Answer one' },
    { role: 'user', content: 'Question two' },
  ]);
});

test('an old word response does not unlock a new word request', async () => {
  const h = createContentHarness();
  h.handleTokenClick({ surface: '猫', baseForm: '猫' }, '猫がいる');
  h.sendSenseiQuestion('Explain 猫');
  h.handleTokenClick({ surface: '犬', baseForm: '犬' }, '犬がいる');
  assert.equal(h.elements.get('lp-chat-send-btn').disabled, false);
  h.sendSenseiQuestion('Explain 犬');
  h.pending[0]({ success: true, content: 'Old cat answer' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.elements.get('lp-chat-send-btn').disabled, true);
  assert.equal(h.elements.get('lp-chat-messages').getAttribute('aria-busy'), 'true');
  h.pending[1]({ success: true, content: 'Dog answer' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.elements.get('lp-chat-send-btn').disabled, false);
});

test('chat failures unlock retry and do not send an unanswered duplicate in history', async () => {
  const h = createContentHarness();
  h.sendSenseiQuestion('Retry this question');
  h.pending[0]({ success: false, error: 'Model timed out' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.elements.get('lp-chat-send-btn').disabled, false);
  assert.ok(h.elements.get('lp-chat-messages').children.some(child => child.textContent.includes('Model timed out')));
  h.sendSenseiQuestion('Retry this question');
  const messages = h.calls.at(-1).messages;
  assert.equal(messages.filter(message => message.role === 'user').length, 1);
});

test('IME confirmation does not submit an unfinished Japanese question', () => {
  const h = createContentHarness();
  const input = h.elements.get('lp-chat-input');
  input.value = '日本語';
  input.listeners.keydown({ key: 'Enter', isComposing: true });
  assert.equal(input.value, '日本語');
  assert.equal(h.pending.length, 0);
});

function createBackgroundHarness({ allowed = true, router = {} } = {}) {
  const calls = [];
  const sandbox = {
    console, URL, AbortSignal,
    chrome: {
      action: { onClicked: { addListener() {} } },
      runtime: { id: 'test-extension', onInstalled: { addListener() {} }, onMessage: { addListener(callback) { sandbox.listener = callback; } } },
      storage: { local: { get: async () => router } },
      permissions: { contains: async () => allowed }
    },
    fetch: async (url, options) => {
      calls.push({ url, options });
      return { ok: true, json: async () => ({ choices: [{ message: { content: 'Worker answer' } }] }) };
    }
  };
  vm.runInNewContext(fs.readFileSync(path.join(root, 'background.js'), 'utf8'), sandbox);
  return {
    calls, sandbox,
    request(message, sender = { id: 'test-extension' }) {
      return new Promise(resolve => assert.equal(sandbox.listener({ action: 'CALL_9ROUTER_AI', ...message }, sender, resolve), true));
    }
  };
}

test('9Router rejects untrusted senders and malformed messages before fetching', async () => {
  for (const [message, sender] of [
    [{ messages: [{ role: 'user', content: 12 }] }, { id: 'test-extension' }],
    [{ messages: [{ role: 'user', content: 'Hi' }] }, { id: 'other-extension' }],
  ]) {
    const h = createBackgroundHarness({ router: { linguaplay_9router_model: 'study-combo' } });
    assert.equal((await h.request(message, sender)).success, false);
    assert.equal(h.calls.length, 0);
  }
});

test('the source rule table and browser deinflector remain identical', () => {
  const sourceRules = JSON.parse(fs.readFileSync(path.join(root, 'lib', 'deinflect-rules.json'), 'utf8'));
  assert.deepEqual(YomitanDeinflector.RULES, sourceRules);
  assert.ok(!JSON.stringify(sourceRules).includes('\ufffd'));
});

function createOptionsHarness(config = {}, { allowed = true, granted = true, fetch: fetchImpl, beforeSet } = {}) {
  const elements = new Map();
  for (const match of fs.readFileSync(path.join(root, 'options.html'), 'utf8').matchAll(/id="([^"]+)"/g)) {
    elements.set(match[1], {
      value: '', style: {}, children: [],
      get options() { return this.children; },
      replaceChildren(...children) { this.children = children; },
      appendChild(child) { this.children.push(child); },
      classList: { add() {}, remove() {} }, listeners: {},
      addEventListener(event, callback) { this.listeners[event] = callback; }
    });
  }
  const saved = [];
  const requested = [];
  let storageChanged;
  const sandbox = {
    URL, AbortController, AbortSignal, setTimeout() {},
    fetch: fetchImpl || (async () => ({ ok: true, json: async () => ({ data: [] }) })),
    document: { getElementById: id => elements.get(id), createElement: () => ({}), addEventListener(_event, callback) { sandbox.ready = callback; } },
    chrome: {
      storage: {
        onChanged: { addListener(listener) { storageChanged = listener; } },
        local: {
          get: (_keys, callback) => callback(config),
          set(values, callback) {
            beforeSet?.();
            saved.push(values);
            storageChanged?.(Object.fromEntries(Object.entries(values).map(([key, newValue]) => [key, { newValue }])), 'local');
            callback?.();
          }
        }
      },
      permissions: { contains: async () => allowed, request: async request => { requested.push(request); return granted; } }
    }
  };
  vm.runInNewContext(fs.readFileSync(path.join(root, 'options.js'), 'utf8'), sandbox);
  sandbox.ready();
  return { elements, saved, requested, sandbox };
}

test('an appearance edit made during a save remains pending even when it matches the previous saved value', async () => {
  const h = createOptionsHarness({}, { beforeSet: () => {
    horizontal.value = '50';
    horizontal.listeners.input();
  } });
  const horizontal = h.elements.get('caption-horizontal');
  horizontal.value = '35';
  horizontal.listeners.input();
  await h.elements.get('save-settings-btn').listeners.click();
  assert.equal(h.saved.at(-1).linguaplay_caption_position.horizontal, 35);
  assert.equal(horizontal.value, '50');
  assert.equal(h.elements.get('settings-save-state').textContent, 'Unsaved changes');
  await h.elements.get('save-settings-btn').listeners.click();
  assert.equal(h.saved.at(-1).linguaplay_caption_position.horizontal, 50);
  assert.equal(h.elements.get('settings-save-state').textContent, 'No pending changes');
});

test('9Router sends chat and JSON analysis through the worker without page-origin fetch', async () => {
  const config = {};
  const h = createContentHarness(config);
  const sent = [];
  h.sandbox.chrome.runtime = { sendMessage(request, callback) { sent.push(request); callback({ success: true, content: 'Router answer' }); } };
  for (const isJson of [true, false]) {
    assert.equal(await h.callSenseiLlmApi({ messages: [{ role: 'user', content: 'Explain 猫' }], isJson, config }), 'Router answer');
    assert.equal(sent.at(-1).action, 'CALL_9ROUTER_AI');
    assert.equal(sent.at(-1).isJson, isJson);
    assert.equal(sent.at(-1).url, undefined);
  }
  assert.equal(h.calls.length, 0);
});

test('9Router uses its saved combo and key instead of message-supplied settings', async () => {
  const h = createBackgroundHarness({ router: {
    linguaplay_9router_url: 'https://router.example/proxy/v1/chat/completions/',
    linguaplay_9router_key: 'router-test-key', linguaplay_9router_model: 'my-study-combo'
  } });
  const response = await h.request({ action: 'CALL_9ROUTER_AI', messages: [{ role: 'user', content: 'Explain 猫' }], isJson: true, url: 'https://ignored.invalid', apiKey: 'ignored', model: 'ignored' });
  assert.equal(response.success, true);
  assert.equal(h.calls[0].url, 'https://router.example/proxy/v1/chat/completions');
  assert.equal(h.calls[0].options.headers.Authorization, 'Bearer router-test-key');
  const body = JSON.parse(h.calls[0].options.body);
  assert.equal(body.model, 'my-study-combo');
  assert.equal(body.stream, false);
  assert.equal(body.response_format.type, 'json_object');
});

test('9Router uses the saved reasoning effort for chat and analysis and omits the model default', async () => {
  for (const effort of ['', 'low', 'medium', 'high', 'xhigh', 'max', 'none', 'minimal', 'invalid']) {
    const h = createBackgroundHarness({router: {linguaplay_9router_model:'study-combo', linguaplay_9router_effort:effort}});
    for (const isJson of [false, true]) {
      const result = await h.request({messages:[{role:'user',content:'Explain 猫'}],isJson,reasoning_effort:'ignored'});
      assert.equal(result.success,true);
      const body = JSON.parse(h.calls.at(-1).options.body);
      assert.equal(body.reasoning_effort, effort && effort !== 'invalid' ? effort : undefined);
    }
  }
});

test('AI replies obey the saved token budget and preserve the model default when no valid cap is set', async () => {
  for (const [saved, expected] of [[undefined,undefined],[null,undefined],[1024,1024],[4096,4096],[512,512],[16384,16384],[0,undefined],[999999,undefined],['1024',undefined]]) {
    const h = createBackgroundHarness({router:{linguaplay_9router_model:'study-combo',linguaplay_9router_token_budget:saved}});
    const result = await h.request({messages:[{role:'user',content:'Explain 猫'}],max_completion_tokens:999999});
    assert.equal(result.success,true);
    assert.equal(JSON.parse(h.calls[0].options.body).max_completion_tokens,expected);
  }
});

test('a reply cut off by the token budget explains how to recover instead of presenting broken analysis', async () => {
  const h=createBackgroundHarness({router:{linguaplay_9router_model:'study-combo',linguaplay_9router_token_budget:512}});
  h.sandbox.fetch=async()=>({ok:true,json:async()=>({choices:[{finish_reason:'length',message:{content:'{"sentence_translation":'}}]})});
  const result=await h.request({messages:[{role:'user',content:'Explain 猫'}],isJson:true});
  assert.equal(result.success,false);
  assert.match(result.error,/token budget.*lower reasoning effort/);
});

test('9Router normalizes a dashboard URL, allows keyless access, and uses its default port', async () => {
  for (const url of [undefined, 'http://127.0.0.1:20128/']) {
    const h = createBackgroundHarness({ router: { linguaplay_9router_url: url, linguaplay_9router_model: 'provider/model' } });
    assert.equal((await h.request({ action: 'CALL_9ROUTER_AI', messages: [{ role: 'user', content: 'Hi' }] })).success, true);
    assert.equal(h.calls[0].url, 'http://127.0.0.1:20128/v1/chat/completions');
    assert.equal(h.calls[0].options.headers.Authorization, undefined);
    assert.equal(JSON.parse(h.calls[0].options.body).response_format, undefined);
  }
});

test('9Router rejects missing models, unsafe URLs, and denied permissions without fetching', async () => {
  for (const options of [
    {},
    { router: { linguaplay_9router_url: 'file:///etc/passwd' } },
    { router: { linguaplay_9router_url: 'https://user:secret@router.example/v1' } },
    { allowed: false, router: { linguaplay_9router_model: 'combo' } },
  ]) {
    const h = createBackgroundHarness(options);
    const response = await h.request({ action: 'CALL_9ROUTER_AI', messages: [{ role: 'user', content: 'Hi' }] });
    assert.equal(response.success, false);
    assert.equal(h.calls.length, 0);
  }
});

test('9Router saves and restores normalized settings with host access', async () => {
  const h = createOptionsHarness({}, { allowed: false });
  h.elements.get('9router-url').value = 'https://router.example/gateway/v1/chat/completions/';
  h.elements.get('9router-key').value = ' router-test-key ';
  h.elements.get('9router-model').value = ' my-combo ';
  await h.elements.get('save-settings-btn').listeners.click();
  assert.equal(h.requested[0].origins[0], 'https://router.example/*');
  assert.equal(h.saved[0].linguaplay_9router_url, 'https://router.example/gateway/v1');
  assert.equal(h.saved[0].linguaplay_9router_key, 'router-test-key');
  assert.equal(h.saved[0].linguaplay_9router_model, 'my-combo');
  const restored = createOptionsHarness(h.saved[0]);
  assert.equal(restored.elements.get('9router-model').value, 'my-combo');
});

test('reasoning effort is an explicit unsaved preference that saves and restores with the AI settings', async () => {
  const h = createOptionsHarness();
  const field = h.elements.get('9router-effort');
  assert.ok(field, 'Settings exposes the effort selector');
  assert.equal(field.value, '');
  field.value = 'medium';
  field.listeners.change();
  assert.equal(h.elements.get('settings-save-state').textContent, 'Unsaved changes');
  assert.equal(h.saved.length, 0);
  await h.elements.get('save-settings-btn').listeners.click();
  assert.equal(h.saved[0].linguaplay_9router_effort, 'medium');
  assert.equal(createOptionsHarness(h.saved[0]).elements.get('9router-effort').value, 'medium');
  assert.equal(createOptionsHarness({linguaplay_9router_effort:'invalid'}).elements.get('9router-effort').value, '');
});

test('Test 9Router uses unsaved reasoning effort and Default omits the override', async () => {
  const calls = [];
  const h = createOptionsHarness({linguaplay_9router_model:'study-combo',linguaplay_9router_effort:'low'}, {
    fetch: async (url, options) => {
      if (options.method === 'POST') calls.push(JSON.parse(options.body));
      return {ok:true,json:async()=>options.method==='POST'?{choices:[{message:{content:'OK'}}]}:{data:[]}};
    }
  });
  await new Promise(resolve => setImmediate(resolve));
  for (const effort of ['high', '']) {
    h.elements.get('9router-effort').value = effort;
    h.elements.get('9router-effort').listeners.change();
    await h.elements.get('test-9router-btn').listeners.click();
    assert.equal(calls.at(-1).reasoning_effort, effort || undefined);
    assert.match(h.elements.get('9router-status-text').textContent,/is working/);
    assert.equal(h.saved.length,0);
  }
});

test('the response token budget saves, restores and is used by Test 9Router before saving', async () => {
  const calls = [];
  const h = createOptionsHarness({linguaplay_9router_model:'study-combo'}, {
    fetch:async(_url,options)=>{if(options.method==='POST')calls.push(JSON.parse(options.body));return {ok:true,json:async()=>options.method==='POST'?{choices:[{message:{content:'OK'}}]}:{data:[]}};}
  });
  await waitForOptionsRouter(h);
  const budget = h.elements.get('9router-token-budget');
  assert.ok(budget);
  assert.equal(budget.value,'');
  budget.value='1024'; budget.listeners.input();
  await h.elements.get('test-9router-btn').listeners.click();
  assert.equal(calls.at(-1).max_completion_tokens,1024);
  assert.equal(h.saved.length,0);
  await h.elements.get('save-settings-btn').listeners.click();
  assert.equal(h.saved[0].linguaplay_9router_token_budget,1024);
  assert.equal(createOptionsHarness(h.saved[0]).elements.get('9router-token-budget').value,'1024');
  budget.value='0'; budget.listeners.input();
  const count=h.saved.length;
  await h.elements.get('save-settings-btn').listeners.click();
  assert.equal(h.saved.length,count);
  assert.match(h.elements.get('9router-status-text').textContent,/512.*16384/);
});

test('9Router does not save settings when endpoint access is denied', async () => {
  for (const model of ['', 'my-combo']) {
    const h = createOptionsHarness({}, { allowed: false, granted: false });
    // Required loopback origins need no optional grant; exercise denial on a remote host.
    h.elements.get('9router-url').value = 'https://router.example/v1';
    h.elements.get('9router-model').value = model;
    await h.elements.get('save-settings-btn').listeners.click();
    assert.equal(h.saved.length, 0);
    assert.ok(h.elements.get('9router-status-text').textContent);
  }
});

test('9Router discovers prefixed models and combos without overwriting a manually entered model', async () => {
  const h = createOptionsHarness();
  const calls = [];
  h.elements.get('9router-model').value = 'manual-combo';
  h.elements.get('9router-key').value = 'router-test-key';
  h.sandbox.fetch = async (url, options) => {
    calls.push({ url, options });
    return { ok: true, json: async () => ({ data: [{ id: 'provider/model' }, { id: 'study-combo', kind: 'llm' }, { id: 'provider/model' }, { id: 'embedding', kind: 'embedding' }, {}] }) };
  };
  await h.elements.get('load-9router-models-btn').listeners.click();
  assert.equal(calls[0].url, 'http://127.0.0.1:20128/v1/models');
  assert.equal(calls[0].options.method, 'GET');
  assert.equal(calls[0].options.headers.Authorization, 'Bearer router-test-key');
  const provider = h.elements.get('9router-provider');
  assert.deepEqual(provider.options.filter(option => option.value).map(option => option.value).sort(), ['combos', 'provider:provider']);
  provider.value = 'provider:provider';
  provider.listeners.change();
  assert.deepEqual(h.elements.get('9router-models').options.map(option => option.value), ['', 'provider/model']);
  provider.value = 'combos';
  provider.listeners.change();
  assert.deepEqual(h.elements.get('9router-models').options.map(option => option.value), ['', 'study-combo']);
  assert.equal(h.elements.get('9router-model').value, 'manual-combo');
  assert.equal(h.saved.length, 0, 'Loading models does not save or switch providers');
  assert.equal(h.elements.get('load-9router-models-btn').disabled, false);
});

test('9Router keeps broad catalogs behind provider selection without guessing connection state', async () => {
  const h = createOptionsHarness();
  const respond = data => { h.sandbox.fetch = async () => ({ ok: true, json: async () => ({ data }) }); };
  const status = () => h.elements.get('9router-status-text');

  respond([{ id: 'oc/model' }, { id: 'cx/model' }, { id: 'study-combo' }]);
  await h.elements.get('load-9router-models-btn').listeners.click();
  assert.match(status().textContent, /^Loaded 3 models/);
  assert.equal(status().style.color, 'var(--status-info)');

  respond(Array.from({ length: 40 }, (_, i) => ({ id: `provider${i}/model` })));
  await h.elements.get('load-9router-models-btn').listeners.click();
  assert.match(status().textContent, /Loaded 40 models.*provider above/);
  assert.doesNotMatch(status().textContent, /no provider is saved as connected/);
  assert.equal(status().style.color, 'var(--status-info)');
  assert.equal(h.elements.get('9router-provider').options.length, 41);
  assert.equal(h.elements.get('9router-models').options.length, 1, 'Choose a provider before creating model options');
  assert.equal(h.elements.get('9router-models').disabled, true);
});

test('Provider search narrows a full catalog by name and prefix without changing the configured model', async () => {
  const catalog = [
    { id: 'oc/free-one' }, { id: 'oc/free-two' }, { id: 'cx/gpt-model' },
    ...Array.from({ length: 40 }, (_, i) => ({ id: `custom-${i}/model` }))
  ];
  const h = createOptionsHarness({ linguaplay_9router_model: 'my-manual-combo' }, {
    fetch: async () => ({ ok: true, json: async () => ({ data: catalog }) })
  });
  await waitForOptionsRouter(h);
  const search = h.elements.get('9router-provider-search');
  assert.ok(search, 'Settings must offer provider search above the model list');
  const provider = h.elements.get('9router-provider');
  const models = h.elements.get('9router-models');
  assert.equal(provider.options.filter(option => option.value).length, 42);
  assert.equal(models.disabled, true, 'A fresh multi-provider catalog must not expose hundreds of unrelated models');
  for (const query of ['opencode', 'OC']) {
    search.value = query;
    search.listeners.input();
    assert.deepEqual(provider.options.filter(option => option.value).map(option => option.value), ['provider:oc']);
    provider.value = 'provider:oc';
    provider.listeners.change();
    assert.deepEqual(models.options.filter(option => option.value).map(option => option.value), ['oc/free-one', 'oc/free-two']);
    assert.equal(h.elements.get('9router-model').value, 'my-manual-combo');
  }
  search.value = 'no-such-provider';
  search.listeners.input();
  assert.equal(provider.disabled, true);
  assert.equal(models.disabled, true);
  assert.match(h.elements.get('9router-provider-help').textContent, /No providers match.*clear/i);
  search.value = '';
  search.listeners.input();
  assert.equal(provider.options.filter(option => option.value).length, 42);
  assert.equal(provider.disabled, false);
  assert.equal(h.saved.length, 0);
  assert.equal(h.elements.get('settings-save-state').textContent, 'No pending changes');
  assert.doesNotMatch(h.elements.get('9router-status-text').textContent, /no provider is saved as connected/);
});

test('Provider filtering preserves custom prefixes, nested model IDs, and slash-containing combos', async () => {
  const h = createOptionsHarness({ linguaplay_9router_model: 'my-gateway/team/model' }, {
    fetch: async () => ({ ok: true, json: async () => ({ data: [
      { id: 'my-gateway/team/model' }, { id: 'my-gateway/team/model' },
      { id: 'oc/free-model' }, { id: 'study/fallback', owned_by: 'combo' }, { id: 'bare-combo' },
      { id: 'oc/image', kind: 'image' }
    ] }) })
  });
  await waitForOptionsRouter(h);
  const provider = h.elements.get('9router-provider');
  assert.ok(provider, 'Settings must offer a provider menu');
  const models = h.elements.get('9router-models');
  assert.equal(provider.value, 'provider:my-gateway');
  assert.deepEqual(models.options.filter(option => option.value).map(option => option.value), ['my-gateway/team/model']);
  assert.equal(models.value, 'my-gateway/team/model');
  provider.value = 'combos';
  provider.listeners.change();
  assert.deepEqual(models.options.filter(option => option.value).map(option => option.value), ['bare-combo', 'study/fallback']);
  models.value = 'study/fallback';
  models.listeners.change();
  assert.equal(h.elements.get('9router-model').value, 'study/fallback');
  assert.equal(h.elements.get('settings-save-state').textContent, 'Unsaved changes');
  h.elements.get('9router-model').value = 'oc/free-model';
  h.elements.get('9router-model').listeners.input();
  assert.equal(provider.value, 'provider:oc');
  assert.equal(models.value, 'oc/free-model');
});

test('Provider filters survive refresh and clear on credential edits, failed loads, and missing providers', async () => {
  let data = [{ id: 'cx/saved-model' }, { id: 'oc/free-model' }];
  let calls = 0;
  const h = createOptionsHarness({ linguaplay_9router_model: 'cx/saved-model' }, {
    fetch: async () => { calls++; return { ok: true, json: async () => ({ data }) }; }
  });
  await waitForOptionsRouter(h);
  const provider = h.elements.get('9router-provider');
  const search = h.elements.get('9router-provider-search');
  const models = h.elements.get('9router-models');
  assert.equal(provider.value, 'provider:cx');
  provider.value = 'provider:oc';
  provider.listeners.change();
  search.value = 'OpenCode';
  search.listeners.input();
  assert.equal(calls, 1, 'Searching or choosing a provider must reuse the loaded catalog');
  await h.elements.get('load-9router-models-btn').listeners.click();
  assert.equal(provider.value, 'provider:oc');
  assert.equal(search.value, 'OpenCode');
  assert.equal(h.elements.get('9router-model').value, 'cx/saved-model');
  search.value = '';
  search.listeners.input();
  data = [{ id: 'cx/saved-model' }];
  await h.elements.get('load-9router-models-btn').listeners.click();
  assert.equal(provider.value, 'provider:cx');
  assert.equal(models.value, 'cx/saved-model');
  h.elements.get('9router-key').value = 'different-key';
  h.elements.get('9router-key').listeners.input();
  assert.equal(provider.disabled, true);
  assert.equal(search.disabled, true);
  assert.equal(search.value, '');
  assert.equal(models.disabled, true);
  h.sandbox.fetch = async () => { throw new Error('Router is offline'); };
  await h.elements.get('load-9router-models-btn').listeners.click();
  assert.equal(provider.disabled, true);
  assert.equal(search.disabled, true);
  assert.equal(models.disabled, true);
  assert.equal(h.elements.get('9router-model').value, 'cx/saved-model');
  assert.match(h.elements.get('9router-status-text').textContent, /offline/);
});

async function waitForOptionsRouter(h) {
  for (let i = 0; i < 20; i++) {
    await new Promise(resolve => setImmediate(resolve));
    if (!h.elements.get('load-9router-models-btn').disabled) return;
  }
  assert.fail('The router controls remained busy');
}

test('Settings previews the selected reading mode and marks only pending edits', async () => {
  const h = createOptionsHarness({ linguaplay_reading_mode: 'romaji', linguaplay_9router_model: 'saved-model' });
  await waitForOptionsRouter(h);
  const state = h.elements.get('settings-save-state');
  assert.equal(state.textContent, 'No pending changes');
  assert.equal(h.elements.get('preview-romaji').hidden, false);
  assert.equal(h.elements.get('preview-furigana').hidden, true);
  h.elements.get('reading-mode').value = 'hidden';
  h.elements.get('reading-mode').listeners.change();
  assert.equal(h.elements.get('preview-hidden').hidden, false);
  assert.equal(h.elements.get('reading-preview-label').textContent, 'Japanese only');
  assert.equal(state.textContent, 'Unsaved changes');
  h.elements.get('reading-mode').value = 'romaji';
  h.elements.get('reading-mode').listeners.change();
  assert.equal(state.textContent, 'No pending changes');
  h.elements.get('9router-key').value = 'new-router-key';
  h.elements.get('9router-key').listeners.input();
  assert.equal(state.textContent, 'Unsaved changes');
  assert.equal(h.saved.length, 0);
});

test('Settings keeps edits made during a storage write visibly unsaved', async () => {
  const h = createOptionsHarness({ linguaplay_9router_model: 'saved-model' });
  await waitForOptionsRouter(h);
  let complete;
  h.sandbox.chrome.storage.local.set = (_values, callback) => { complete = callback; };
  h.elements.get('anki-deck').value = 'First deck';
  h.elements.get('anki-deck').listeners.input();
  await h.elements.get('save-settings-btn').listeners.click();
  assert.equal(h.elements.get('save-settings-btn').disabled, true);
  assert.equal(h.elements.get('settings-save-state').textContent, 'Saving settings…');
  h.elements.get('anki-deck').value = 'Later edit';
  h.elements.get('anki-deck').listeners.input();
  complete();
  assert.equal(h.elements.get('settings-save-state').textContent, 'Unsaved changes');
  assert.equal(h.elements.get('save-settings-btn').disabled, false);
});

test('Settings exposes failed saves and opens the setup guide from both help links', async () => {
  const h = createOptionsHarness();
  await waitForOptionsRouter(h);
  h.sandbox.chrome.runtime = { lastError: { message: 'Storage quota exceeded' } };
  await h.elements.get('save-settings-btn').listeners.click();
  assert.equal(h.elements.get('settings-save-state').textContent, 'Could not save changes');
  assert.match(h.elements.get('save-toast').textContent, /failed.*Storage quota exceeded/);
  assert.equal(h.elements.get('save-settings-btn').disabled, false);
  for (const id of ['open-setup-guide', 'nav-setup-guide']) {
    h.elements.get('setup-guide').open = false;
    h.elements.get(id).listeners.click();
    assert.equal(h.elements.get('setup-guide').open, true);
  }
});

test('Settings saves one consistent form snapshot while host access is pending', async () => {
  const h = createOptionsHarness();
  await waitForOptionsRouter(h);
  h.elements.get('9router-url').value = 'https://first.example/v1';
  h.elements.get('9router-key').value = 'first-key';
  h.elements.get('9router-url').listeners.input();
  let allow;
  h.sandbox.chrome.permissions.contains = () => new Promise(resolve => { allow = resolve; });
  const saving = h.elements.get('save-settings-btn').listeners.click();
  h.elements.get('9router-url').value = 'https://later.example/v1';
  h.elements.get('9router-key').value = 'later-key';
  h.elements.get('9router-url').listeners.input();
  allow(true);
  await saving;
  assert.equal(h.saved[0].linguaplay_9router_url, 'https://first.example/v1');
  assert.equal(h.saved[0].linguaplay_9router_key, 'first-key');
  assert.equal(h.elements.get('settings-save-state').textContent, 'Unsaved changes');
});

test('Settings validates AnkiConnect versions and API errors before reporting success', async () => {
  for (const [data, expected] of [
    [{ result: 6, error: null }, /AnkiConnect is active \(API version 6\)/],
    [{ result: 7, error: null }, /AnkiConnect is active \(API version 7\)/],
    [{}, /Invalid AnkiConnect response/],
    [null, /Invalid AnkiConnect response/],
    [{ result: null, error: null }, /Invalid AnkiConnect response/],
    [{ result: '6', error: null }, /Invalid AnkiConnect response/],
    [{ result: 5, error: null }, /Invalid AnkiConnect response/],
    [{ result: 6.5, error: null }, /Invalid AnkiConnect response/],
    [{ result: null, error: 'Invalid API key' }, /Invalid API key/],
    [{ result: 6, error: 'Access denied' }, /Access denied/],
  ]) {
    const h = createOptionsHarness();
    await waitForOptionsRouter(h);
    h.sandbox.fetch = async (_url, request) => {
      assert.equal(JSON.parse(request.body).action, 'version');
      return { ok: true, json: async () => data };
    };
    await h.elements.get('test-anki-btn').listeners.click();
    const status = h.elements.get('anki-status-text');
    assert.match(status.textContent, expected);
    const valid = expected.source.includes('is active');
    assert.equal(status.style.color, valid ? 'var(--status-success)' : 'var(--status-error)');
    if (!valid) assert.doesNotMatch(status.textContent, /is active/);
  }
});

test('Options automatically discovers the full model list without replacing the saved choice', async () => {
  const calls = [];
  const h = createOptionsHarness({
    linguaplay_9router_model: 'cx/gpt-6-luna',
    linguaplay_9router_key: 'router-test-key'
  }, { fetch: async (url, options) => {
    calls.push({ url, options });
    return { ok: true, json: async () => ({ data: [
      { id: 'oc/free-model' }, { id: 'cx/gpt-6-luna' }, { id: 'cx/another-model' }
    ] }) };
  } });
  await waitForOptionsRouter(h);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'http://127.0.0.1:20128/v1/models');
  assert.equal(calls[0].options.method, 'GET');
  assert.equal(calls[0].options.headers.Authorization, 'Bearer router-test-key');
  assert.equal(h.requested.length, 0, 'Opening Settings must not request host access');
  const picker = h.elements.get('9router-models');
  assert.deepEqual(picker.options.filter(option => option.value).map(option => option.value), ['cx/another-model', 'cx/gpt-6-luna']);
  assert.equal(picker.value, 'cx/gpt-6-luna');
  assert.equal(picker.disabled, false);
  const provider = h.elements.get('9router-provider');
  assert.equal(provider.value, 'provider:cx');
  provider.value = 'provider:oc';
  provider.listeners.change();
  picker.value = 'oc/free-model';
  picker.listeners.change();
  assert.equal(h.elements.get('9router-model').value, 'oc/free-model');
  h.elements.get('9router-model').value = 'my custom combo';
  h.elements.get('9router-model').listeners.input();
  assert.equal(picker.value, '');
  assert.equal(picker.options.length, 2, 'Typing a combo must leave the filtered model list available');
  assert.equal(h.saved.length, 0, 'Discovery and selection only change the form');
});

test('Options waits for a user action before granting a remote router access', async () => {
  let fetches = 0;
  const h = createOptionsHarness({ linguaplay_9router_url: 'https://router.example/v1' }, {
    allowed: false, granted: false,
    fetch: async () => { fetches++; throw new Error('Must not fetch without access'); }
  });
  await waitForOptionsRouter(h);
  assert.equal(fetches, 0);
  assert.equal(h.requested.length, 0);
  assert.match(h.elements.get('9router-status-text').textContent, /Click Load Models/);
  await h.elements.get('load-9router-models-btn').listeners.click();
  assert.equal(h.requested.length, 1);
  assert.equal(fetches, 0);
  assert.equal(h.elements.get('9router-models').disabled, true);
});

test('Options loads an already authorized remote router and preserves a manual combo on errors', async () => {
  for (const data of [{ data: [] }, { error: { message: 'Invalid router key' } }, { notAModelList: true }]) {
    let endpoint;
    const h = createOptionsHarness({
      linguaplay_9router_url: 'https://router.example/gateway/v1',
      linguaplay_9router_model: 'manual-combo'
    }, { fetch: async url => {
      endpoint = url;
      return { ok: !data.error, json: async () => data };
    } });
    await waitForOptionsRouter(h);
    assert.equal(endpoint, 'https://router.example/gateway/v1/models');
    assert.equal(h.requested.length, 0);
    assert.equal(h.elements.get('9router-models').disabled, true);
    assert.equal(h.elements.get('9router-provider').disabled, true);
    assert.equal(h.elements.get('9router-provider-search').disabled, true);
    assert.equal(h.elements.get('9router-model').value, 'manual-combo');
    assert.equal(h.elements.get('test-9router-btn').disabled, false);
    assert.equal(h.saved.length, 0);
  }
});

test('Options discards an older catalog after the router URL or key changes', async () => {
  for (const field of ['9router-url', '9router-key']) {
    let finishFirst;
    let firstSignal;
    let calls = 0;
    const h = createOptionsHarness({}, { fetch: async (_url, options) => {
      if (++calls === 1) {
        firstSignal = options.signal;
        return new Promise(resolve => { finishFirst = resolve; });
      }
      return { ok: true, json: async () => ({ data: [{ id: 'new/model' }] }) };
    } });
    h.elements.get(field).value = field === '9router-url' ? 'http://localhost:20200/v1' : 'new-key';
    h.elements.get(field).listeners.input();
    assert.equal(firstSignal.aborted, true);
    assert.equal(h.elements.get('9router-models').disabled, true);
    await h.elements.get('load-9router-models-btn').listeners.click();
    finishFirst({ ok: true, json: async () => ({ data: [{ id: 'old/model' }] }) });
    await waitForOptionsRouter(h);
    assert.deepEqual(h.elements.get('9router-models').options.filter(option => option.value).map(option => option.value), ['new/model']);
  }
});

test('9Router connection test uses unsaved settings and reports empty replies or API errors', async () => {
  for (const [ok, data, expected] of [
    [true, { choices: [{ message: { content: 'OK' } }] }, 'is working'],
    [true, { choices: [] }, 'empty reply'],
    [false, { error: { message: 'Invalid router key' } }, 'Invalid router key'],
  ]) {
    const h = createOptionsHarness();
    h.elements.get('9router-url').value = 'https://router.example/';
    h.elements.get('9router-model').value = 'study-combo';
    h.sandbox.fetch = async (url, options) => {
      assert.equal(url, 'https://router.example/v1/chat/completions');
      assert.equal(JSON.parse(options.body).model, 'study-combo');
      return { ok, json: async () => data };
    };
    await h.elements.get('test-9router-btn').listeners.click();
    assert.ok(h.elements.get('9router-status-text').textContent.includes(expected));
    assert.equal(h.elements.get('test-9router-btn').disabled, false);
    assert.equal(h.saved.length, 0);
  }
});

test('Options exposes router settings without a provider selector', () => {
  const h = createOptionsHarness();
  assert.equal(h.elements.has('ai-provider'), false);
  assert.equal(h.elements.has('9router-url'), true);
});

test('Options saves parser preferences without requiring AI configuration', async () => {
  const h = createOptionsHarness();
  assert.equal(h.elements.get('auto-start-server').checked, true);
  h.elements.get('auto-start-server').checked = false;
  await h.elements.get('save-settings-btn').listeners.click();
  assert.equal(h.saved[0].linguaplay_9router_model, '');
  assert.equal(h.saved[0].linguaplay_auto_start_server, false);
  assert.equal(createOptionsHarness({ linguaplay_auto_start_server: false }).elements.get('auto-start-server').checked, false);
});

test('the 9Router worker reports an empty HTTP error response', async () => {
  const h = createBackgroundHarness({ router: { linguaplay_9router_model: 'study-combo' } });
  h.sandbox.fetch = async () => ({ ok: false, status: 403, json: async () => { throw new SyntaxError('Empty response'); } });
  const answer = await h.request({ messages: [{ role: 'user', content: 'Explain 猫' }] });
  assert.equal(answer.success, false);
  assert.match(answer.error, /9Router returned status 403/);
});

test('a word status chosen before parsing finishes is saved under the parsed dictionary form', async () => {
  const { h, requests, token, tick } = parsingHarness();
  h.handleTokenClick({ surface: '始め', baseForm: '始め', start: 0, end: 2 }, '始めた');
  await tick();
  h.elements.get('lp-status-known').listeners.click({ stopPropagation() {} });
  requests.get('始めた')({ tokens: [token('始め', 'ハジメ', '始める', 0, '動詞'), token('た', 'タ', 'た', 2, '助動詞')] });
  await tick(); await tick();
  const writes = h.calls.filter(call => call.action === 'SET_WORD_STATUS').map(call => [call.word, call.status]);
  assert.deepEqual(writes.at(-1), ['始める', 'known']);
  h.elements.get('lp-status-learning').listeners.click({ stopPropagation() {} });
  assert.deepEqual(h.calls.filter(call => call.action === 'SET_WORD_STATUS').at(-1), { action: 'SET_WORD_STATUS', word: '始める', status: 'learning' });
});
