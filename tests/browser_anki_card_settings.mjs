// Run with: node tests/browser_anki_card_settings.mjs (requires Chromium).
// Verifies the Settings -> Anki cards panel, presets, live preview,
// persistence across reload, responsive light/dark layouts, and in-place Anki
// note updates in a real unpacked Chromium extension session.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const chromium = process.env.CHROMIUM_PATH || 'chromium';
const shotDir = process.env.ANKI_SETTINGS_SHOT_DIR || '';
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

const ankiNotes = new Map();
const ankiCards = new Map();
let nextNoteId = 700;
let nextCardId = 1700;
const ankiActions = [];

function stripHtmlForAnkiCheck(html) {
  return String(html || '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\[sound:[^\]]+\]/gi, '')
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function matchAnkiSearchTerm(note, rawTerm) {
  // Model Anki search field syntax: unescaped colons denote field filters (e.g. lpcard:foo),
  // while backslash-escaped colons (lpcard\:foo) search literal text across all fields.
  const fieldMatch = rawTerm.match(/^([^:\\]+):([\s\S]*)$/);
  if (fieldMatch) {
    const [, fieldName, val] = fieldMatch;
    const field = Object.entries(note.fields).find(([k]) => k.toLowerCase() === fieldName.toLowerCase());
    return field ? String(field[1]).includes(val.replace(/\\([:\\"])/g, '$1')) : false;
  }
  const literal = rawTerm.replace(/\\([:\\"])/g, '$1');
  const haystack = `${note.fields.Front}\n${note.fields.Back}`;
  return haystack.includes(literal);
}

const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', chunk => { body += chunk; });
  req.on('end', () => {
    const cors = { 'Access-Control-Allow-Origin': 'http://localhost' };
    if (req.method === 'OPTIONS') {
      res.writeHead(200, { ...cors, 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'POST' });
      res.end();
      return;
    }
    let payload = {};
    try { payload = JSON.parse(body); } catch {}
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'study-combo', owned_by: 'combo' }] }));
      return;
    }
    if (req.url === '/v1/chat/completions') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        choices: [{
          message: {
            content: JSON.stringify({
              contextual_meaning: 'house cat',
              reading: 'ねこ',
              romaji: 'neko',
              sentence_fit: { role_in_sentence: 'subject of いる' },
              sentence_translation: { jp: '猫がいる', en: 'There is a cat.' },
              main_takeaway: 'が marks 猫 as the subject.'
            })
          }
        }]
      }));
      return;
    }
    if (payload.action) ankiActions.push(payload.action);
    let result = null;
    let error = null;
    if (payload.action === 'version') {
      result = 6;
    } else if (payload.action === 'addNote') {
      const note = payload.params.note;
      const incomingPlain = stripHtmlForAnkiCheck(note.fields.Front);
      const scope = note.options?.duplicateScope;
      const scopeDeck = note.options?.duplicateScopeOptions?.deckName || note.deckName;
      const checkChildren = note.options?.duplicateScopeOptions?.checkChildren !== false;
      const existing = [...ankiNotes.values()].find(n => {
        if (stripHtmlForAnkiCheck(n.fields.Front) !== incomingPlain) return false;
        if (scope === 'deck') {
          return checkChildren ? (n.deckName === scopeDeck || n.deckName.startsWith(scopeDeck + '::')) : n.deckName === scopeDeck;
        }
        return true;
      });
      if (existing) {
        error = 'cannot create note because it is a duplicate';
      } else {
        result = nextNoteId++;
        const cardId = nextCardId++;
        ankiNotes.set(result, { noteId: result, cards: [cardId], modelName: note.modelName || 'Basic', ...note });
        ankiCards.set(cardId, { cardId, deckName: note.deckName, note: result });
      }
    } else if (payload.action === 'findNotes') {
      const q = String(payload.params?.query || '');
      const deckMatch = q.match(/deck:"([^"]*)"/);
      const deckPrefix = deckMatch ? deckMatch[1] : '';
      const requireTag = /\btag:linguaplay\b/i.test(q);
      const rest = q.replace(/deck:"[^"]*"/g, '');
      const orMatch = rest.match(/\(([^)]+)\)/);
      const orTerms = orMatch ? [...orMatch[1].matchAll(/"((?:\\.|[^"])*)"/g)].map(m => m[1]) : [];
      const andTerms = [...rest.replace(/\([^)]+\)/g, '').matchAll(/"((?:\\.|[^"])*)"/g)].map(m => m[1]);
      result = [...ankiNotes.values()].filter(n => {
        if (deckPrefix && n.deckName !== deckPrefix && !n.deckName.startsWith(deckPrefix + '::')) return false;
        if (requireTag && !(n.tags || []).some(t => t.toLowerCase() === 'linguaplay')) return false;
        if (orTerms.length && !orTerms.some(term => matchAnkiSearchTerm(n, term))) return false;
        return andTerms.every(term => matchAnkiSearchTerm(n, term));
      }).map(n => n.noteId);
    } else if (payload.action === 'notesInfo') {
      result = payload.params.notes.map(id => {
        const n = ankiNotes.get(id);
        return n ? {
          noteId: id,
          modelName: n.modelName || 'Basic',
          tags: [...(n.tags || [])],
          cards: [...(n.cards || [])],
          fields: { Front: { value: n.fields.Front }, Back: { value: n.fields.Back } }
        } : null;
      }).filter(Boolean);
    } else if (payload.action === 'cardsInfo') {
      result = payload.params.cards.map(id => ankiCards.get(id)).filter(Boolean);
    } else if (payload.action === 'updateNoteFields') {
      const n = ankiNotes.get(payload.params.note.id);
      n.fields = { ...n.fields, ...payload.params.note.fields };
      result = null;
    } else if (payload.action === 'addTags') {
      result = null;
    } else {
      error = 'unsupported action';
    }
    res.writeHead(200, { ...cors, 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ result, error }));
  });
});

await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const endpoint = `http://127.0.0.1:${server.address().port}`;
const profileBase = process.platform === 'linux' && tmpdir().length > 40 ? '/tmp' : tmpdir();
const profile = await mkdtemp(path.join(profileBase, 'lp-anki-custom-'));
const browser = spawn(chromium, [
  '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-background-networking',
  '--disable-dev-shm-usage', '--window-size=1440,960', '--remote-debugging-port=0',
  `--user-data-dir=${profile}`, `--load-extension=${root}`, 'about:blank'
], { stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, TMPDIR: profileBase } });

let ws;
const pending = new Map();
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
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message)); else resolve(msg.result);
    } else {
      listeners.forEach(fn => fn(msg));
    }
  });
  const rpc = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
  });
  const evaluate = async (sessionId, expression) => {
    const res = await rpc('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
    if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
    return res.result.value;
  };

  const worker = await until(async () => (await rpc('Target.getTargets')).targetInfos.find(t => t.type === 'service_worker' && t.url.endsWith('/background.js')), 'service worker');
  const extensionOrigin = `chrome-extension://${new URL(worker.url).hostname}`;

  const { targetId: optionsTarget } = await rpc('Target.createTarget', { url: `${extensionOrigin}/options.html#anki-card-settings` });
  const { sessionId: options } = await rpc('Target.attachToTarget', { targetId: optionsTarget, flatten: true });
  await rpc('Page.enable', {}, options);
  await until(() => evaluate(options, 'document.readyState === "complete" && !!document.getElementById("anki-preview-card")?.innerHTML'), 'Anki cards panel');

  // 1. Default Beginner support state and live preview.
  const initialState = await evaluate(options, `(() => ({
    beginnerPressed: document.getElementById('anki-preset-beginner').getAttribute('aria-pressed'),
    furigana: document.getElementById('anki-card-furigana').value,
    romaji: document.getElementById('anki-card-romaji').value,
    coverage: document.getElementById('anki-card-coverage').value,
    saveState: document.getElementById('settings-save-state').textContent,
    previewText: document.getElementById('anki-preview-card').textContent,
    previewHtml: document.getElementById('anki-preview-card').innerHTML
  }))()`);
  assert.equal(initialState.beginnerPressed, 'true');
  assert.equal(initialState.furigana, 'always');
  assert.equal(initialState.romaji, 'always');
  assert.equal(initialState.coverage, 'sentence');
  assert.equal(initialState.saveState, 'No pending changes');
  assert.ok(initialState.previewHtml.includes('<ruby>'), 'Default preview shows furigana');
  assert.ok(initialState.previewText.includes('Maiasa, pan o taberu.'), 'Default preview shows full-sentence romaji');
  assert.ok(!initialState.previewText.includes('to eat'), 'English meaning stays hidden on question side');

  // Capture light & dark responsive screenshots if requested.
  if (shotDir) {
    await mkdir(shotDir, { recursive: true });
    for (const theme of ['light', 'dark']) {
      await rpc('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] }, options);
      for (const width of [1440, 900, 420]) {
        await rpc('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: false }, options);
        await evaluate(options, `(() => { const el = document.getElementById('anki-card-settings'); window.scrollTo({ top: el.offsetTop - 12, behavior: 'instant' }); })()`);
        await pause(150);
        assert.ok(await evaluate(options, 'document.documentElement.scrollWidth <= innerWidth'), `No overflow at ${width}px (${theme})`);
        const { data } = await rpc('Page.captureScreenshot', { format: 'png' }, options);
        await writeFile(path.join(shotDir, `anki-card-settings-${width}-${theme}.png`), Buffer.from(data, 'base64'));
      }
    }
    await rpc('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false }, options);
    await evaluate(options, `(() => { document.getElementById('anki-preview-flip-btn').click(); const el = document.getElementById('anki-card-settings'); window.scrollTo({ top: el.offsetTop - 12, behavior: 'instant' }); })()`);
    await pause(150);
    const { data: answerShot } = await rpc('Page.captureScreenshot', { format: 'png' }, options);
    await writeFile(path.join(shotDir, 'anki-card-settings-1440-answer-dark.png'), Buffer.from(answerShot, 'base64'));
    await evaluate(options, `document.getElementById('anki-preview-flip-btn').click();`);
    await rpc('Emulation.clearDeviceMetricsOverride', {}, options);
    await rpc('Emulation.setEmulatedMedia', { features: [] }, options);
  }

  // 2. Flip preview to Answer side & test interactive source button.
  await evaluate(options, `document.getElementById('anki-preview-flip-btn').click();`);
  const answerState = await evaluate(options, `(() => ({
    pressed: document.getElementById('anki-preview-flip-btn').getAttribute('aria-pressed'),
    text: document.getElementById('anki-preview-card').textContent
  }))()`);
  assert.equal(answerState.pressed, 'true');
  assert.ok(answerState.text.includes('to eat'));
  assert.ok(answerState.text.includes('I eat bread every morning.'));
  assert.ok(answerState.text.includes('Original video · 01:23'));
  await evaluate(options, `document.querySelector('[data-pv-source]').click();`);
  assert.match(await evaluate(options, `document.getElementById('anki-preview-status').textContent`), /01:23/);

  // 3. Switch to Kana practice preset -> romaji moves behind tap hint.
  await evaluate(options, `document.getElementById('anki-preview-flip-btn').click(); document.getElementById('anki-preset-kana').click();`);
  const kanaState = await evaluate(options, `(() => ({
    kanaPressed: document.getElementById('anki-preset-kana').getAttribute('aria-pressed'),
    romaji: document.getElementById('anki-card-romaji').value,
    saveState: document.getElementById('settings-save-state').textContent,
    hasHintBtn: !!document.querySelector('[data-pv-hint="romaji"]')
  }))()`);
  assert.equal(kanaState.kanaPressed, 'true');
  assert.equal(kanaState.romaji, 'tap');
  assert.equal(kanaState.saveState, 'Unsaved changes');
  assert.equal(kanaState.hasHintBtn, true);
  const hintCheck = await evaluate(options, `(() => {
    const btn = document.querySelector('[data-pv-hint="romaji"]');
    btn.focus();
    btn.click();
    return {
      revealed: document.getElementById('anki-preview-card').textContent.includes('Maiasa, pan o taberu.'),
      focusedHint: document.activeElement?.dataset?.pvHint || ''
    };
  })()`);
  assert.equal(hintCheck.revealed, true);
  assert.equal(hintCheck.focusedHint, 'romaji');

  // 4. Customize sizes, advanced options, and save settings; verify persistence across reload.
  await evaluate(options, `(() => {
    const setVal = (id, val, evt = 'input') => {
      const el = document.getElementById(id);
      el.value = val;
      el.dispatchEvent(new Event(evt, { bubbles: true }));
    };
    document.getElementById('anki-card-advanced').open = true;
    setVal('anki-card-jp-size', '34', 'input');
    setVal('anki-card-furi-scale', '66', 'input');
    setVal('anki-card-appearance', 'dark', 'change');
    setVal('anki-card-layout', 'word', 'change');
    setVal('anki-card-tags', 'anime jlpt-n5', 'input');
    setVal('9router-url', '${endpoint}/v1', 'input');
    setVal('9router-model', 'study-combo', 'input');
    setVal('ankiconnect-url', '${endpoint}', 'input');
    document.getElementById('auto-start-server').checked = false;
    document.getElementById('auto-start-server').dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  assert.equal(await evaluate(options, `document.getElementById('anki-card-jp-size-out').textContent`), '34 px');
  assert.equal(await evaluate(options, `document.getElementById('anki-card-furi-scale-out').textContent`), '66%');
  assert.equal(await evaluate(options, `document.getElementById('anki-preview-card').dataset.cardTheme`), 'dark');

  await evaluate(options, `new Promise(resolve => {
    const done = changes => {
      if (!changes.linguaplay_anki_card_settings) return;
      chrome.storage.onChanged.removeListener(done);
      resolve(true);
    };
    chrome.storage.onChanged.addListener(done);
    document.getElementById('save-settings-btn').click();
  })`);
  await until(async () => (await evaluate(options, `document.getElementById('settings-save-state').textContent`)) === 'No pending changes', 'saved state');

  await rpc('Page.reload', {}, options);
  await until(() => evaluate(options, 'document.readyState === "complete" && !!document.getElementById("anki-preview-card")?.innerHTML'), 'reload ready');
  const reloaded = await evaluate(options, `(() => ({
    kanaPressed: document.getElementById('anki-preset-kana').getAttribute('aria-pressed'),
    jpSize: document.getElementById('anki-card-jp-size').value,
    furiScale: document.getElementById('anki-card-furi-scale').value,
    appearance: document.getElementById('anki-card-appearance').value,
    layout: document.getElementById('anki-card-layout').value,
    tags: document.getElementById('anki-card-tags').value,
    saveState: document.getElementById('settings-save-state').textContent
  }))()`);
  assert.deepEqual(reloaded, {
    kanaPressed: 'true',
    jpSize: '34',
    furiScale: '66',
    appearance: 'dark',
    layout: 'word',
    tags: 'anime jlpt-n5',
    saveState: 'No pending changes'
  });

  // Switch back to Beginner support for the YouTube save test & save.
  await evaluate(options, `document.getElementById('reset-anki-card-settings-btn').click();`);
  assert.equal(await evaluate(options, `document.getElementById('anki-preset-beginner').getAttribute('aria-pressed')`), 'true');
  assert.equal(await evaluate(options, `document.getElementById('settings-save-state').textContent`), 'Unsaved changes');
  await evaluate(options, `new Promise(resolve => {
    const done = changes => {
      if (!changes.linguaplay_anki_card_settings) return;
      chrome.storage.onChanged.removeListener(done);
      resolve(true);
    };
    chrome.storage.onChanged.addListener(done);
    document.getElementById('save-settings-btn').click();
  })`);

  // 5. Verify Quick Add followed by Enriched Save on YouTube updates the same Anki note.
  const fixture = `<!doctype html><html><head><meta charset="utf-8"><title>Cat Video - YouTube</title></head><body>
  <main><div id="movie_player" class="html5-video-player"><video></video>
  <div class="ytp-caption-window-container"><div class="caption-window"><span class="ytp-caption-segment"></span></div></div></div>
  <aside id="secondary"><div id="secondary-inner"><div id="related">Recommended</div></div></aside></main></body></html>`;
  const { targetId: ytTarget } = await rpc('Target.createTarget', { url: 'about:blank' });
  const { sessionId: youtube } = await rpc('Target.attachToTarget', { targetId: ytTarget, flatten: true });
  listeners.push(msg => {
    if (msg.sessionId !== youtube || msg.method !== 'Fetch.requestPaused') return;
    const { requestId, request, resourceType } = msg.params;
    const watch = request.url.startsWith('https://www.youtube.com/watch') && resourceType === 'Document';
    const translation = request.url.startsWith('https://translate.googleapis.com/');
    const body = watch ? fixture : translation ? JSON.stringify([[['There is a cat.']]]) : '';
    rpc('Fetch.fulfillRequest', {
      requestId,
      responseCode: watch || translation ? 200 : 404,
      responseHeaders: [
        { name: 'Content-Type', value: watch ? 'text/html; charset=utf-8' : 'application/json' },
        { name: 'Access-Control-Allow-Origin', value: '*' }
      ],
      body: Buffer.from(body).toString('base64')
    }, youtube).catch(() => {});
  });
  await rpc('Fetch.enable', { patterns: [{ urlPattern: 'https://*/*' }] }, youtube);
  await rpc('Page.enable', {}, youtube);
  await rpc('Page.navigate', { url: 'https://www.youtube.com/watch?v=lpcustom01' }, youtube);
  await until(() => evaluate(youtube, '!!document.getElementById("linguaplay-yt-tokens")'), 'YouTube tokens container');
  await evaluate(youtube, 'document.querySelector(".ytp-caption-segment").textContent = "猫がいる"');
  await until(() => evaluate(youtube, '!!document.querySelector(".linguaplay-yt-token")'), 'subtitle tokens');
  await evaluate(youtube, 'document.querySelector(".linguaplay-yt-token").click()');
  await until(() => evaluate(youtube, 'document.getElementById("lp-active-word").textContent === "猫"'), 'selected word');

  await evaluate(youtube, 'document.getElementById("lp-quick-anki-btn").click()');
  const quickStatus = await until(async () => {
    const t = (await evaluate(youtube, 'document.getElementById("lp-quick-anki-btn").textContent')).trim();
    return /^[✓⚠✗]/.test(t) ? t : '';
  }, 'quick add status');
  assert.equal(quickStatus, '✓ Added to Anki · stored locally');

  await evaluate(youtube, 'document.getElementById("lp-ai-btn").click()');
  await until(() => evaluate(youtube, 'document.getElementById("lp-ai-anki-btn").style.display === "block"'), 'AI finished');
  await evaluate(youtube, 'document.getElementById("lp-ai-anki-btn").click()');
  const aiStatus = await until(async () => {
    const t = (await evaluate(youtube, 'document.getElementById("lp-ai-anki-btn").textContent')).trim();
    return /^[✓⚠✗]/.test(t) ? t : '';
  }, 'enriched save status');
  assert.equal(aiStatus, '✓ Updated in Anki · stored locally');
  assert.equal(ankiNotes.size, 1);
  assert.ok(ankiNotes.get(700).fields.Back.includes('house cat [Role: subject of いる]'));
  assert.ok(ankiNotes.get(700).fields.Back.includes('https://www.youtube.com/watch?v=lpcustom01'));

  // Saving a second word from the same sentence ("いる") creates a second distinct note instead of colliding.
  await evaluate(youtube, 'document.querySelectorAll(".linguaplay-yt-token")[2].click()');
  await until(() => evaluate(youtube, 'document.getElementById("lp-active-word").textContent === "いる"'), 'second word selected');
  await evaluate(youtube, 'document.getElementById("lp-quick-anki-btn").click()');
  const secondWordStatus = await until(async () => {
    const t = (await evaluate(youtube, 'document.getElementById("lp-quick-anki-btn").textContent')).trim();
    return /^[✓⚠✗]/.test(t) ? t : '';
  }, 'second word save status');
  assert.equal(secondWordStatus, '✓ Added to Anki · stored locally');
  assert.equal(ankiNotes.size, 2);

  console.log(JSON.stringify({
    browser: (await rpc('Browser.getVersion')).product,
    presetsAndPersistence: true,
    quickStatus,
    aiStatus,
    ankiNotes: ankiNotes.size,
    ankiActions
  }));
} finally {
  ws?.close();
  browser.kill('SIGTERM');
  await new Promise(resolve => {
    if (browser.exitCode !== null || browser.signalCode !== null || !browser.pid) resolve();
    else browser.once('exit', resolve);
  });
  await new Promise(resolve => server.close(resolve));
  await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
