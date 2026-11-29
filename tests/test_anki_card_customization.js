'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { create, response, flush, storage } = require('./perf/lib/shipped');
const { background } = require('./perf/lib/worker-fixture');
const { clone } = require('./perf/lib/fakes');
const ankiCard = require('../js/anki-card.js');

test('Anki card settings default to Beginner support and normalize invalid values', () => {
  const defaults = ankiCard.normalizeAnkiCardSettings();
  assert.equal(defaults.furigana, 'always');
  assert.equal(defaults.romaji, 'always');
  assert.equal(defaults.coverage, 'sentence');
  assert.equal(defaults.jpSize, 28);
  assert.equal(defaults.furiganaScale, 58);
  assert.equal(defaults.romajiSize, 18);
  assert.equal(defaults.enSize, 16);
  assert.equal(defaults.lineHeight, 'comfortable');
  assert.equal(defaults.appearance, 'system');
  assert.equal(defaults.questionLayout, 'sentence');
  assert.equal(defaults.translation, 'answer');
  assert.equal(defaults.audioPosition, 'answer');
  assert.equal(defaults.grammarNote, true);
  assert.equal(defaults.sourceLink, true);
  assert.equal(defaults.updateExisting, true);
  assert.equal(defaults.customTags, '');
  assert.equal(ankiCard.detectAnkiCardPreset(defaults), 'beginner');

  const clamped = ankiCard.normalizeAnkiCardSettings({
    furigana: 'invalid',
    jpSize: 999,
    furiganaScale: 10,
    romajiSize: 5,
    enSize: 99,
    lineHeight: '__proto__',
    appearance: 'neon',
    customTags: 'anime, jlpt-n5 "bad" linguaplay youtube jlpt-n5 anime extra'
  });
  assert.equal(clamped.furigana, 'always');
  assert.equal(clamped.jpSize, 40);
  assert.equal(clamped.furiganaScale, 45);
  assert.equal(clamped.romajiSize, 14);
  assert.equal(clamped.enSize, 22);
  assert.equal(clamped.lineHeight, 'comfortable');
  assert.equal(clamped.appearance, 'system');
  assert.equal(clamped.customTags, 'anime jlpt-n5 bad extra');
});

test('Anki card presets map cleanly to beginner, kana, kanji, and custom', () => {
  assert.equal(ankiCard.detectAnkiCardPreset(ankiCard.ANKI_CARD_PRESETS.beginner), 'beginner');
  assert.equal(ankiCard.detectAnkiCardPreset(ankiCard.ANKI_CARD_PRESETS.kana), 'kana');
  assert.equal(ankiCard.detectAnkiCardPreset(ankiCard.ANKI_CARD_PRESETS.kanji), 'kanji');
  assert.equal(ankiCard.detectAnkiCardPreset({ furigana: 'off', romaji: 'off', coverage: 'word' }), 'custom');
});

test('Furigana builder keeps okurigana outside ruby and skips kana-only tokens', () => {
  assert.equal(ankiCard.buildTokenRubyHtml('食べる', 'たべる', true), '<ruby>食<rt>た</rt></ruby>べる');
  assert.equal(ankiCard.buildTokenRubyHtml('お父さん', 'おとうさん', true), 'お<ruby>父<rt>とう</rt></ruby>さん');
  assert.equal(ankiCard.buildTokenRubyHtml('パン', 'ぱん', true), 'パン');
  assert.equal(ankiCard.buildTokenRubyHtml('食べる', 'たべる', false), '食べる');
});

test('Anki card HTML reflects reading presets, sizes, appearance, and safe metadata', () => {
  const card = {
    word: '食べる',
    reading: 'たべる',
    romaji: 'taberu',
    meaning: 'to eat <script>',
    sentence: '毎朝、パンを食べる。',
    sentence_en: 'I eat bread every morning.',
    grammar_note: 'Daily habit.',
    video_title: 'Morning routine',
    timestamp_label: '01:23',
    source_url: 'https://www.youtube.com/watch?v=abc123&t=83s'
  };
  const tokens = [
    { surface: '毎朝', furigana: 'まいあさ', start: 0, end: 2 },
    { surface: '、', furigana: '', start: 2, end: 3 },
    { surface: 'パン', furigana: 'ぱん', start: 3, end: 5 },
    { surface: 'を', furigana: 'を', start: 5, end: 6 },
    { surface: '食べる', furigana: 'たべる', start: 6, end: 9 },
    { surface: '。', furigana: '', start: 9, end: 10 }
  ];
  const romajiTokens = [
    { text: 'Maiasa', isTarget: false },
    { text: ',', punct: true },
    { text: 'pan', isTarget: false },
    { text: 'o', isTarget: false },
    { text: 'taberu', isTarget: true },
    { text: '.', punct: true }
  ];

  // 1. Beginner support: always furigana + full-sentence romaji on Front.
  const beginner = ankiCard.buildAnkiCardFields(card, ankiCard.escapeHtmlText(card.meaning), {
    ...ankiCard.DEFAULT_ANKI_CARD_SETTINGS,
    furiganaScale: 62
  }, { tokens, romajiTokens });
  assert.ok(beginner.Front.includes('<ruby>毎朝<rt>まいあさ</rt></ruby>'));
  assert.ok(beginner.Front.includes('<mark class="lp-anki-mark"><ruby>食<rt>た</rt></ruby>べる</mark>'));
  assert.ok(beginner.Front.includes('Maiasa, pan o <strong class="lp-anki-romaji-target">taberu</strong>.'));
  assert.ok(!beginner.Front.includes('I eat bread every morning.'));
  assert.ok(beginner.Front.includes('--lp-furi-size:0.62em;'));
  assert.ok(beginner.Back.includes('to eat &lt;script&gt;'));
  assert.ok(!beginner.Back.includes('<script>'));
  assert.ok(beginner.Back.includes('Daily habit.'));
  assert.ok(beginner.Back.includes('https://www.youtube.com/watch?v=abc123&amp;t=83s'));
  assert.ok(beginner.Back.includes('Open at 01:23'));

  // 2. Kanji practice + word-only layout + dark theme + tap translation.
  const kanjiWord = ankiCard.buildAnkiCardFields({ ...card, source_url: 'javascript:alert(1)' }, 'to eat', {
    ...ankiCard.ANKI_CARD_PRESETS.kanji,
    questionLayout: 'word',
    appearance: 'dark',
    translation: 'tap',
    coverage: 'word'
  }, { tokens, romajiTokens });
  assert.ok(!kanjiWord.Front.includes('毎朝'), 'Word-only front hides surrounding sentence');
  assert.ok(kanjiWord.Front.includes('<details class="lp-anki-hint"><summary>Show furigana</summary>'));
  assert.ok(!kanjiWord.Front.includes('taberu'), 'Answer-only romaji stays off Front');
  assert.ok(kanjiWord.Back.includes('毎朝、パンを<mark class="lp-anki-mark"><ruby>食<rt>た</rt></ruby>べる</mark>。'));
  assert.ok(!kanjiWord.Back.includes('<ruby>毎朝'), 'Word-only coverage omits furigana on non-target words');
  assert.ok(kanjiWord.Back.includes('<details class="lp-anki-hint"><summary>Show English sentence</summary>'));
  assert.ok(!kanjiWord.Back.includes('javascript:'));
  assert.ok(kanjiWord.Front.includes('--lp-bg:#182226;'));
});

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
  // Mirror Anki's search lexer: unescaped `:` searches a named field, while `\:` searches literal text.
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

function createAnkiMockHarness(initialNotes = []) {
  const notes = new Map();
  const cardToNote = new Map();
  let nextNoteId = 1001;
  let nextCardId = 5001;
  for (const seed of initialNotes) {
    const noteId = seed.noteId || nextNoteId++;
    const cardId = seed.cardId || nextCardId++;
    notes.set(noteId, {
      noteId,
      modelName: seed.modelName || 'Basic',
      deckName: seed.deckName || 'LinguaPlay',
      tags: [...(seed.tags || [])],
      fields: { ...seed.fields },
      cards: [cardId]
    });
    cardToNote.set(cardId, { cardId, deckName: seed.deckName || 'LinguaPlay', note: noteId });
  }

  function handle(body) {
    const action = body?.action;
    if (action === 'storeMediaFile') return { result: body.params.filename, error: null };
    if (action === 'deleteMediaFile') return { result: null, error: null };
    if (action === 'addNote') {
      const note = body.params.note;
      const incomingPlain = stripHtmlForAnkiCheck(note.fields.Front);
      const scope = note.options?.duplicateScope;
      const scopeDeck = note.options?.duplicateScopeOptions?.deckName || note.deckName;
      const checkChildren = note.options?.duplicateScopeOptions?.checkChildren !== false;
      const dup = [...notes.values()].find(n => {
        if (stripHtmlForAnkiCheck(n.fields.Front) !== incomingPlain) return false;
        if (scope === 'deck') {
          return checkChildren ? (n.deckName === scopeDeck || n.deckName.startsWith(scopeDeck + '::')) : n.deckName === scopeDeck;
        }
        return true;
      });
      if (dup) return { result: null, error: 'cannot create note because it is a duplicate' };
      const noteId = nextNoteId++;
      const cardId = nextCardId++;
      notes.set(noteId, {
        noteId,
        modelName: note.modelName || 'Basic',
        deckName: note.deckName,
        tags: [...(note.tags || [])],
        fields: { ...note.fields },
        cards: [cardId]
      });
      cardToNote.set(cardId, { cardId, deckName: note.deckName, note: noteId });
      return { result: noteId, error: null };
    }
    if (action === 'findNotes') {
      const q = String(body.params?.query || '');
      const deckMatch = q.match(/deck:"([^"]*)"/);
      const deckPrefix = deckMatch ? deckMatch[1] : '';
      const requireTag = /\btag:linguaplay\b/i.test(q);
      const rest = q.replace(/deck:"[^"]*"/g, '');
      const orMatch = rest.match(/\(([^)]+)\)/);
      const orTerms = orMatch ? [...orMatch[1].matchAll(/"((?:\\.|[^"])*)"/g)].map(m => m[1]) : [];
      const andTerms = [...rest.replace(/\([^)]+\)/g, '').matchAll(/"((?:\\.|[^"])*)"/g)].map(m => m[1]);
      const matched = [...notes.values()].filter(n => {
        if (deckPrefix && n.deckName !== deckPrefix && !n.deckName.startsWith(deckPrefix + '::')) return false;
        if (requireTag && !n.tags.some(t => t.toLowerCase() === 'linguaplay')) return false;
        if (orTerms.length && !orTerms.some(term => matchAnkiSearchTerm(n, term))) return false;
        return andTerms.every(term => matchAnkiSearchTerm(n, term));
      });
      return { result: matched.map(n => n.noteId), error: null };
    }
    if (action === 'findCards') {
      const q = String(body.params?.query || '');
      const nidMatch = q.match(/\bnid:(\d+)\b/);
      if (nidMatch) {
        const note = notes.get(Number(nidMatch[1]));
        return { result: note ? [...note.cards] : [], error: null };
      }
      return { result: [...cardToNote.keys()], error: null };
    }
    if (action === 'notesInfo') {
      const result = body.params.notes.map(id => {
        const n = notes.get(id);
        return n ? {
          noteId: id,
          modelName: n.modelName,
          tags: [...n.tags],
          cards: [...n.cards],
          fields: { Front: { value: n.fields.Front }, Back: { value: n.fields.Back } }
        } : null;
      }).filter(Boolean);
      return { result, error: null };
    }
    if (action === 'cardsInfo') {
      const result = body.params.cards.map(id => cardToNote.get(id)).filter(Boolean);
      return { result, error: null };
    }
    if (action === 'updateNoteFields') {
      const entry = notes.get(body.params.note.id);
      if (!entry) return { result: null, error: 'note was not found' };
      entry.fields = { ...entry.fields, ...body.params.note.fields };
      return { result: null, error: null };
    }
    if (action === 'addTags') {
      const extra = String(body.params.tags || '').split(/\s+/).filter(Boolean);
      for (const id of body.params.notes || []) {
        const entry = notes.get(id);
        if (entry) entry.tags = [...new Set([...entry.tags, ...extra])];
      }
      return { result: null, error: null };
    }
    return { result: null, error: 'unsupported' };
  }

  return { notes, cardToNote, handle };
}

test('Worker updates existing Anki notes on duplicate when enabled and respects audio side & tags', async () => {
  const mock = createAnkiMockHarness();
  const notes = mock.notes;
  const calls = [];
  const worker = background(storage({
    linguaplay_anki_deck: 'Japanese',
    linguaplay_anki_card_settings: {
      audioPosition: 'question',
      updateExisting: true,
      customTags: 'anime jlpt-n5'
    }
  }));
  worker.sandbox.fetch = async (_url, options) => {
    const body = JSON.parse(options.body);
    calls.push(body);
    return { ok: true, json: async () => mock.handle(body) };
  };

  const fields = { Front: '<div class="lp-anki-card"><p class="lp-anki-jp">猫</p></div>', Back: '<div>initial</div>' };
  const first = clone(await worker.request({ action: 'ADD_ANKI_NOTE', fields }));
  assert.deepEqual(first, { success: true });
  assert.deepEqual(notes.get(1001).tags, ['linguaplay', 'youtube', 'anime', 'jlpt-n5']);

  const audio = Buffer.from('webm').toString('base64');
  const second = clone(await worker.request({
    action: 'ADD_ANKI_NOTE',
    fields: { Front: fields.Front, Back: '<div>enriched</div>' },
    media: [{ kind: 'audio', data: audio }]
  }));
  assert.deepEqual(second, { success: true, updated: true, media: 1 });
  assert.match(notes.get(1001).fields.Front, /\[sound:linguaplay-.*\.webm\]$/);
  assert.equal(notes.get(1001).fields.Back, '<div>enriched</div>');
  assert.equal(calls.some(c => c.action === 'deleteMediaFile'), false, 'Updated note keeps its new media');
});

test('Quick Add followed by Enriched AI save updates the same Anki note and local card', async () => {
  const mock = createAnkiMockHarness();
  const ankiNotes = mock.notes;
  const h = await create({
    linguaplay_9router_model: 'fixture-study'
  }, {
    fetch: async call => {
      if (call.category === 'router') {
        return response({
          choices: [{
            message: {
              content: JSON.stringify({
                contextual_meaning: 'cat (feline)',
                reading: 'ねこ',
                romaji: 'neko',
                sentence_fit: { role_in_sentence: 'Subject of いる' },
                sentence_translation: { jp: '猫がいる', en: 'There is a cat.' },
                main_takeaway: 'が marks 猫 as what exists.'
              })
            }
          }]
        });
      }
      if (call.category === 'anki') {
        return response(mock.handle(JSON.parse(call.options.body)));
      }
      return response([[['There is a cat.']]]);
    }
  });

  h.navigate('vid123');
  h.setPlayback(h.video, [{ start: 82, end: 85, text: '猫がいる' }]);
  h.video.currentTime = 83;
  h.onTimeUpdate();
  h.select('猫', '猫がいる', { furigana: 'ねこ', romaji: 'neko' });
  await flush();

  await h.click('lp-quick-anki-btn');
  await h.worker.drain();
  await flush();
  assert.equal(h.elements.get('lp-quick-anki-btn').textContent, '✓ Added to Anki · stored locally');
  assert.equal(ankiNotes.size, 1);
  const createdId = [...ankiNotes.keys()][0];
  assert.ok(ankiNotes.get(createdId).fields.Back.includes('https://www.youtube.com/watch?v=vid123&amp;t=82s'));
  assert.ok(ankiNotes.get(createdId).fields.Back.includes('Open at 01:22'));

  await h.click('lp-ai-btn');
  await h.worker.drain();
  await flush();
  await h.click('lp-ai-anki-btn');
  await h.worker.drain();
  await flush();
  assert.equal(h.elements.get('lp-ai-anki-btn').textContent, '✓ Updated in Anki · stored locally');
  assert.equal(ankiNotes.size, 1, 'Same Anki note is updated in place without creating duplicates');
  assert.ok(ankiNotes.get(createdId).fields.Back.includes('cat (feline) [Role: Subject of いる]'));
  assert.ok(ankiNotes.get(createdId).fields.Back.includes('が marks 猫 as what exists.'));
  assert.equal(h.storage.state.linguaplay_cards.length, 1);
  assert.equal(h.storage.state.linguaplay_cards[0].meaning, 'cat (feline) [Role: Subject of いる]');
});

test('Saved Anki card settings customize exported cards independently of subtitle reading mode', async () => {
  const h = await create({
    linguaplay_reading_mode: 'hidden',
    linguaplay_anki_card_settings: {
      furigana: 'tap',
      romaji: 'answer',
      coverage: 'sentence',
      questionLayout: 'word'
    }
  }, {
    fetch: async c => c.category === 'anki' ? response({ result: 123, error: null }) : response([[['translation']]])
  });
  await flush();

  h.select('食べる', '毎朝、食べる', { furigana: 'たべる', romaji: 'taberu' });
  await h.click('lp-quick-anki-btn');
  await h.worker.drain();
  await flush();

  const note = JSON.parse(h.calls.find(c => c.category === 'anki' && JSON.parse(c.options.body).action === 'addNote').options.body).params.note;
  assert.ok(note.fields.Front.includes('<details class="lp-anki-hint"><summary>Show furigana</summary>'));
  assert.ok(!note.fields.Front.includes('毎朝'));
  assert.ok(!note.fields.Front.includes('taberu'));
  assert.ok(note.fields.Back.includes('taberu'));
});

test('S1/S3: stable (word, sentence) identity prevents collisions across word/sentence layouts and updates across layout & audio switches', async () => {
  const mock = createAnkiMockHarness();
  const worker = background(storage({
    linguaplay_anki_deck: 'Japanese',
    linguaplay_anki_card_settings: { updateExisting: true, audioPosition: 'question' }
  }));
  worker.sandbox.fetch = async (_url, options) => ({
    ok: true,
    json: async () => mock.handle(JSON.parse(options.body))
  });

  // Same word in two different sentences with word-only layout -> 2 distinct Anki notes.
  const wordCat1 = ankiCard.buildAnkiCardFields(
    { word: '猫', reading: 'ねこ', romaji: 'neko', sentence: '猫がいる。', sentence_en: 'There is a cat.' },
    'cat 1',
    { questionLayout: 'word' }
  );
  const wordCat2 = ankiCard.buildAnkiCardFields(
    { word: '猫', reading: 'ねこ', romaji: 'neko', sentence: '猫が魚を食べる。', sentence_en: 'The cat eats fish.' },
    'cat 2',
    { questionLayout: 'word' }
  );
  assert.deepEqual(clone(await worker.request({ action: 'ADD_ANKI_NOTE', fields: wordCat1 })), { success: true });
  assert.deepEqual(clone(await worker.request({ action: 'ADD_ANKI_NOTE', fields: wordCat2 })), { success: true });
  assert.equal(mock.notes.size, 2, 'Word-only cards for distinct sentences must not collide in Anki');

  // Different words in the same sentence with sentence layout -> separate distinct note.
  const sentFish = ankiCard.buildAnkiCardFields(
    { word: '魚', reading: 'さかな', romaji: 'sakana', sentence: '猫が魚を食べる。', sentence_en: 'The cat eats fish.' },
    'fish',
    { questionLayout: 'sentence', furigana: 'off', romaji: 'off' }
  );
  const sentCat = ankiCard.buildAnkiCardFields(
    { word: '猫', reading: 'ねこ', romaji: 'neko', sentence: '猫が魚を食べる。', sentence_en: 'The cat eats fish.' },
    'cat',
    { questionLayout: 'sentence', furigana: 'off', romaji: 'off' }
  );
  assert.deepEqual(clone(await worker.request({ action: 'ADD_ANKI_NOTE', fields: sentFish })), { success: true });
  assert.equal(mock.notes.size, 3, 'Distinct target words in the same sentence must not collide in Anki');

  // Re-save 猫 (猫が魚を食べる。) switching from word layout + question audio -> sentence layout + answer audio -> updates existing note 1002!
  const audio = Buffer.from('webm').toString('base64');
  await storage({
    linguaplay_anki_deck: 'Japanese',
    linguaplay_anki_card_settings: { updateExisting: true, audioPosition: 'answer' }
  });
  const upgraded = clone(await worker.request({
    action: 'ADD_ANKI_NOTE',
    fields: { Front: sentCat.Front, Back: '<div>updated cat</div>' },
    media: [{ kind: 'audio', data: audio }]
  }));
  assert.equal(upgraded.success, true);
  assert.equal(upgraded.updated, true, 'Switching layout updates the existing note in place');
  assert.equal(mock.notes.size, 3, 'Layout switch must not create a duplicate note');
  assert.equal(mock.notes.get(1002).fields.Back.includes('<div>updated cat</div>'), true);
});

test('S3: upgrades a matching pre-feature LinguaPlay note without overwriting distinct-sentence legacy notes', async () => {
  const mock = createAnkiMockHarness([
    {
      noteId: 301,
      modelName: 'Basic',
      deckName: 'Japanese',
      tags: ['LinguaPlay', 'youtube'],
      fields: {
        Front: '食べる <span style="font-size:0.8em;color:#94a3b8;">taberu</span>',
        Back: '<div><strong>Meaning:</strong> old</div><br><div><strong>Sentence:</strong> 毎朝、パンを<b>食べる</b>。</div>'
      }
    },
    {
      noteId: 302,
      modelName: 'Basic',
      deckName: 'Japanese',
      tags: ['LinguaPlay', 'youtube'],
      fields: {
        Front: '食べる <span style="font-size:0.8em;color:#94a3b8;">taberu</span>',
        Back: '<div><strong>Meaning:</strong> other</div><br><div><strong>Sentence:</strong> 夜に寿司を<b>食べる</b>。</div>'
      }
    }
  ]);
  const worker = background(storage({
    linguaplay_anki_deck: 'Japanese',
    linguaplay_anki_card_settings: { updateExisting: true, audioPosition: 'answer' }
  }));
  worker.sandbox.fetch = async (_url, options) => ({
    ok: true,
    json: async () => mock.handle(JSON.parse(options.body))
  });

  const newFields = ankiCard.buildAnkiCardFields(
    { word: '食べる', reading: 'たべる', romaji: 'taberu', sentence: '毎朝、パンを食べる。', meaning: 'to eat' },
    'to eat (updated)',
    { questionLayout: 'word' }
  );
  const res = clone(await worker.request({ action: 'ADD_ANKI_NOTE', fields: newFields }));
  assert.deepEqual(res, { success: true, updated: true });
  assert.equal(mock.notes.size, 2);
  assert.ok(mock.notes.get(301).fields.Back.includes('to eat (updated)'));
  assert.ok(mock.notes.get(302).fields.Back.includes('old') === false && mock.notes.get(302).fields.Back.includes('other'));
});

test('S2/S8: rejects non-LinguaPlay or Cloze duplicates, allows child-deck isolation, and rejects ambiguity', async () => {
  const card = { word: '犬', reading: 'いぬ', romaji: 'inu', sentence: '犬が走る。', meaning: 'dog' };
  const fields = ankiCard.buildAnkiCardFields(card, 'dog', { questionLayout: 'word' });
  const audio = Buffer.from('webm').toString('base64');

  // 1. Child-deck note alone must not block creation in the parent target deck (`duplicateScope: 'deck'`, `checkChildren: false`).
  const childDeckMock = createAnkiMockHarness([
    { noteId: 403, modelName: 'Basic', deckName: 'Japanese::Subdeck', tags: ['linguaplay'], fields }
  ]);
  const workerChild = background(storage({
    linguaplay_anki_deck: 'Japanese',
    linguaplay_anki_card_settings: { audioPosition: 'question', updateExisting: true }
  }));
  workerChild.sandbox.fetch = async (_url, options) => ({
    ok: true,
    json: async () => childDeckMock.handle(JSON.parse(options.body))
  });
  const childRes = clone(await workerChild.request({ action: 'ADD_ANKI_NOTE', fields, media: [{ kind: 'audio', data: audio }] }));
  assert.equal(childRes.success, true);
  assert.equal(childRes.duplicate, undefined, 'Creation in Japanese proceeds instead of colliding with Japanese::Subdeck');
  assert.equal(childDeckMock.notes.size, 2);

  // 2. Untagged manual note or Cloze note in the target deck must NEVER be overwritten or reported as Already in Anki.
  const conflictMock = createAnkiMockHarness([
    { noteId: 401, modelName: 'Basic', deckName: 'Japanese', tags: [], fields },
    { noteId: 402, modelName: 'Cloze', deckName: 'Japanese', tags: ['linguaplay'], fields }
  ]);
  const calls1 = [];
  const worker1 = background(storage({
    linguaplay_anki_deck: 'Japanese',
    linguaplay_anki_card_settings: { audioPosition: 'question', updateExisting: true }
  }));
  worker1.sandbox.fetch = async (_url, options) => {
    const body = JSON.parse(options.body);
    calls1.push(body);
    return { ok: true, json: async () => conflictMock.handle(body) };
  };
  const res1 = clone(await worker1.request({ action: 'ADD_ANKI_NOTE', fields, media: [{ kind: 'audio', data: audio }] }));
  assert.equal(res1.success, false, 'Unverified duplicate conflict must not be reported as Already in Anki');
  assert.match(res1.error, /unverified or external-deck/);
  assert.equal(conflictMock.notes.size, 2);
  assert.equal(calls1.some(c => c.action === 'updateNoteFields'), false);
  assert.equal(calls1.some(c => c.action === 'deleteMediaFile'), true);

  // 3. Ambiguous matches in exact target deck must fail explicitly and clean up media.
  const ambiguousMock = createAnkiMockHarness([
    { noteId: 411, modelName: 'Basic', deckName: 'Japanese', tags: ['linguaplay'], fields },
    { noteId: 412, modelName: 'Basic', deckName: 'Japanese', tags: ['linguaplay'], fields }
  ]);
  const calls2 = [];
  const worker2 = background(storage({
    linguaplay_anki_deck: 'Japanese',
    linguaplay_anki_card_settings: { updateExisting: true }
  }));
  worker2.sandbox.fetch = async (_url, options) => {
    const body = JSON.parse(options.body);
    calls2.push(body);
    return { ok: true, json: async () => ambiguousMock.handle(body) };
  };
  const res2 = clone(await worker2.request({ action: 'ADD_ANKI_NOTE', fields, media: [{ kind: 'audio', data: audio }] }));
  assert.equal(res2.success, false);
  assert.match(res2.error, /Multiple matching LinguaPlay notes/);
  assert.equal(calls2.some(c => c.action === 'updateNoteFields'), false);
  assert.equal(calls2.some(c => c.action === 'deleteMediaFile'), true);
});

test('S2/S10: legacy matching checks exact Sentence field with shared whitespace normalization and safe entity bounds', async () => {
  const longerMock = createAnkiMockHarness([
    {
      noteId: 701,
      modelName: 'Basic',
      deckName: 'LinguaPlay',
      tags: ['linguaplay'],
      fields: {
        Front: '猫 neko',
        Back: '<div><strong>Meaning:</strong> cat</div><br><div><strong>Sentence:</strong> <b>猫</b>がいるから帰る。 &#1114112; &#x110000;</div>'
      }
    },
    {
      noteId: 702,
      modelName: 'Basic',
      deckName: 'LinguaPlay',
      tags: ['linguaplay'],
      fields: {
        Front: '猫 neko',
        Back: '<div><strong>Meaning:</strong> cat</div><br><div><strong>Sentence:</strong> 犬が走る。</div><div style="color:#94a3b8;">猫がいる example only in translation</div>'
      }
    },
    {
      noteId: 703,
      modelName: 'Basic',
      deckName: 'LinguaPlay',
      tags: ['linguaplay'],
      fields: {
        Front: '猫 neko',
        Back: '<div><strong>Meaning:</strong> cat</div><br><div><strong>Sentence:</strong> <b>猫</b>\u3000がいる。</div>'
      }
    }
  ]);
  const worker = background(storage({ linguaplay_anki_card_settings: { updateExisting: true } }));
  worker.sandbox.fetch = async (_url, options) => ({
    ok: true,
    json: async () => longerMock.handle(JSON.parse(options.body))
  });

  const shorterFields = ankiCard.buildAnkiCardFields(
    { word: '猫', reading: 'ねこ', romaji: 'neko', sentence: '猫がいる', meaning: 'cat' },
    'cat (short)',
    { questionLayout: 'word' }
  );
  const res = clone(await worker.request({ action: 'ADD_ANKI_NOTE', fields: shorterFields }));
  assert.deepEqual(res, { success: true }, 'Distinct longer/translation-only legacy sentences must not be overwritten');
  assert.equal(longerMock.notes.size, 4);
  assert.ok(longerMock.notes.get(701).fields.Back.includes('猫</b>がいるから帰る。'));
  assert.ok(longerMock.notes.get(702).fields.Back.includes('犬が走る。'));

  // Re-saving legacy note 703 whose sentence uses ideographic space (U+3000) matches cleanly after shared normalization.
  const spaceFields = ankiCard.buildAnkiCardFields(
    { word: '猫', reading: 'ねこ', romaji: 'neko', sentence: '猫\u3000がいる。', meaning: 'cat' },
    'cat (ideographic space updated)',
    { questionLayout: 'word' }
  );
  const spaceRes = clone(await worker.request({ action: 'ADD_ANKI_NOTE', fields: spaceFields }));
  assert.deepEqual(spaceRes, { success: true, updated: true });
  assert.equal(longerMock.notes.size, 4);
  assert.ok(longerMock.notes.get(703).fields.Back.includes('cat (ideographic space updated)'));
});

test('S3/S7: key-only search escapes colon and exhausts more than 50 candidates without truncation', async () => {
  const targetCard = { word: '走る', reading: 'はしる', romaji: 'hashiru', sentence: '朝に走る。', meaning: 'to run' };
  const targetFields = ankiCard.buildAnkiCardFields(targetCard, 'to run', { questionLayout: 'sentence' });
  const targetKey = ankiCard.computeAnkiCardKey(targetCard.word, targetCard.sentence);

  // Build 60 dummy noise notes sharing the same word, plus an existing key-only match whose visible text doesn't even repeat `走る`.
  const seeds = [];
  for (let i = 0; i < 60; i++) {
    seeds.push({
      noteId: 800 + i,
      modelName: 'Basic',
      deckName: 'LinguaPlay',
      tags: ['linguaplay'],
      fields: ankiCard.buildAnkiCardFields(
        { word: '走る', reading: 'はしる', romaji: 'hashiru', sentence: `別の文${i}で走る。`, meaning: 'noise' },
        `noise ${i}`
      )
    });
  }
  seeds.push({
    noteId: 999,
    modelName: 'Basic',
    deckName: 'LinguaPlay',
    tags: ['linguaplay'],
    fields: {
      Front: `<div class="lp-anki-card"><span class="lp-anki-card-key" hidden>lpcard:${targetKey}</span></div>`,
      Back: '<div>original custom edited card without word surface</div>'
    }
  });

  const mock = createAnkiMockHarness(seeds);
  const queries = [];
  const worker = background(storage({ linguaplay_anki_card_settings: { updateExisting: true } }));
  worker.sandbox.fetch = async (_url, options) => {
    const body = JSON.parse(options.body);
    if (body.action === 'findNotes') queries.push(body.params.query);
    return { ok: true, json: async () => mock.handle(body) };
  };

  const wordFields = ankiCard.buildAnkiCardFields(targetCard, 'to run (updated)', { questionLayout: 'word' });
  const res = clone(await worker.request({ action: 'ADD_ANKI_NOTE', fields: wordFields }));
  assert.deepEqual(res, { success: true, updated: true });
  assert.ok(queries[0].includes(`"lpcard\\:${targetKey}"`), 'Search query must escape colon for Anki');
  assert.equal(queries.length, 1, 'Key-first lookup resolves existing note without needing fallback scan');
  assert.ok(mock.notes.get(999).fields.Back.includes('to run (updated)'));

  // Now simulate >50 legacy notes with the exact target legacy match at position 56 (beyond 50).
  const manyLegacy = [];
  for (let i = 0; i < 55; i++) {
    manyLegacy.push({
      noteId: 1200 + i,
      modelName: 'Basic',
      deckName: 'LinguaPlay',
      tags: ['linguaplay'],
      fields: {
        Front: '走る hashiru',
        Back: `<div><strong>Meaning:</strong> n${i}</div><br><div><strong>Sentence:</strong> 文${i}で<b>走る</b>。</div>`
      }
    });
  }
  manyLegacy.push({
    noteId: 1300,
    modelName: 'Basic',
    deckName: 'LinguaPlay',
    tags: ['linguaplay'],
    fields: {
      Front: '走る hashiru',
      Back: '<div><strong>Meaning:</strong> old match</div><br><div><strong>Sentence:</strong> 朝に<b>走る</b>。</div>'
    }
  });
  const bigMock = createAnkiMockHarness(manyLegacy);
  const workerBig = background(storage({ linguaplay_anki_card_settings: { updateExisting: true } }));
  workerBig.sandbox.fetch = async (_url, options) => ({
    ok: true,
    json: async () => bigMock.handle(JSON.parse(options.body))
  });
  const bigRes = clone(await workerBig.request({ action: 'ADD_ANKI_NOTE', fields: wordFields }));
  assert.deepEqual(bigRes, { success: true, updated: true }, 'Must inspect candidates past index 50 without truncating');
  assert.ok(bigMock.notes.get(1300).fields.Back.includes('to run (updated)'));
});

test('S9: findNotes errors abort safely and never fall through to addNote', async () => {
  const fields = ankiCard.buildAnkiCardFields(
    { word: '花', reading: 'はな', romaji: 'hana', sentence: '花が咲く。', meaning: 'flower' },
    'flower'
  );
  const audio = Buffer.from('webm').toString('base64');
  const calls = [];
  const worker = background(storage({ linguaplay_anki_card_settings: { updateExisting: true } }));
  worker.sandbox.fetch = async (_url, options) => {
    const body = JSON.parse(options.body);
    calls.push(body);
    if (body.action === 'storeMediaFile') return { ok: true, json: async () => ({ result: body.params.filename, error: null }) };
    if (body.action === 'deleteMediaFile') return { ok: true, json: async () => ({ result: null, error: null }) };
    if (body.action === 'findNotes') return { ok: true, json: async () => ({ result: null, error: 'unsupported action' }) };
    return { ok: true, json: async () => ({ result: 999, error: null }) };
  };
  const res = clone(await worker.request({ action: 'ADD_ANKI_NOTE', fields, media: [{ kind: 'audio', data: audio }] }));
  assert.deepEqual(res, { success: false, error: 'unsupported action' });
  assert.equal(calls.some(c => c.action === 'addNote'), false);
  assert.equal(calls.some(c => c.action === 'deleteMediaFile'), true);
});

test('S4: targets the clicked occurrence offset and handles partial token boundary overlaps', async () => {
  // Repeated word: target second 猫 at offset 2.
  const repeatTokens = [
    { surface: '猫', furigana: 'ねこ', start: 0, end: 1 },
    { surface: 'と', furigana: '', start: 1, end: 2 },
    { surface: '猫', furigana: 'ねこ', start: 2, end: 3 }
  ];
  const repeatHtml = ankiCard.buildSentenceJapaneseHtml('猫と猫', '猫', repeatTokens, {
    showFurigana: true,
    coverage: 'word',
    targetStart: 2
  });
  assert.equal(repeatHtml, '猫と<mark class="lp-anki-mark"><ruby>猫<rt>ねこ</rt></ruby></mark>');

  // Full content.js flow forwards clicked token offset (start = 2) into cardAnkiFields.
  const h = await create({}, {
    fetch: async c => c.category === 'anki' ? response({ result: 123, error: null }) : response([[['cats']]])
  });
  await flush();
  h.select('猫', '猫と猫', { start: 2, furigana: 'ねこ', romaji: 'neko' });
  await h.click('lp-quick-anki-btn');
  await h.worker.drain();
  await flush();
  const note = JSON.parse(h.calls.find(c => c.category === 'anki' && JSON.parse(c.options.body).action === 'addNote').options.body).params.note;
  assert.ok(note.fields.Front.includes('<ruby>猫<rt>ねこ</rt></ruby>と<mark class="lp-anki-mark"><ruby>猫<rt>ねこ</rt></ruby></mark>'), note.fields.Front);
  assert.equal((note.fields.Front.match(/class="lp-anki-mark"/g) || []).length, 1);

  // Target is prefix of a larger parser token: 日本 inside 日本語 (start=0, end=3).
  const prefixHtml = ankiCard.buildSentenceJapaneseHtml(
    '日本語',
    '日本',
    [{ surface: '日本語', furigana: 'にほんご', start: 0, end: 3 }],
    { showFurigana: true, coverage: 'word', targetStart: 0, targetReading: 'にほん' }
  );
  assert.equal(prefixHtml, '<mark class="lp-anki-mark"><ruby>日本<rt>にほん</rt></ruby></mark>語');
  assert.ok(!prefixHtml.includes('にほんご'), 'Word-only coverage must not place furigana on trailing sub-token');

  // Target is suffix of a larger parser token: 語 inside 日本語 (start=2).
  const suffixHtml = ankiCard.buildSentenceJapaneseHtml(
    '日本語',
    '語',
    [{ surface: '日本語', furigana: 'にほんご', start: 0, end: 3 }],
    { showFurigana: true, coverage: 'word', targetStart: 2, targetReading: 'ご' }
  );
  assert.equal(suffixHtml, '日本<mark class="lp-anki-mark"><ruby>語<rt>ご</rt></ruby></mark>');
});

test('S5: reports updateNoteFields errors explicitly and treats addTags failure as partial save retaining media', async () => {
  const fields = ankiCard.buildAnkiCardFields(
    { word: '鳥', reading: 'とり', romaji: 'tori', sentence: '鳥が飛ぶ。', meaning: 'bird' },
    'bird'
  );
  const audio = Buffer.from('webm').toString('base64');

  // 1. updateNoteFields error fails explicitly instead of reporting Already in Anki.
  const mock1 = createAnkiMockHarness([
    { noteId: 601, modelName: 'Basic', deckName: 'LinguaPlay', tags: ['linguaplay'], fields }
  ]);
  const calls1 = [];
  const worker1 = background(storage({ linguaplay_anki_card_settings: { updateExisting: true } }));
  worker1.sandbox.fetch = async (_url, options) => {
    const body = JSON.parse(options.body);
    calls1.push(body);
    if (body.action === 'updateNoteFields') return { ok: true, json: async () => ({ result: null, error: 'model field invalid' }) };
    return { ok: true, json: async () => mock1.handle(body) };
  };
  const errRes = clone(await worker1.request({ action: 'ADD_ANKI_NOTE', fields, media: [{ kind: 'audio', data: audio }] }));
  assert.equal(errRes.success, false);
  assert.match(errRes.error, /model field invalid/);
  assert.equal(calls1.some(c => c.action === 'addNote'), false);
  assert.equal(calls1.some(c => c.action === 'deleteMediaFile'), true, 'Rejected field update rolls back new media');

  // 2. addTags failure after confirmed updateNoteFields reports partial update and retains media.
  const mock2 = createAnkiMockHarness([
    { noteId: 602, modelName: 'Basic', deckName: 'LinguaPlay', tags: ['linguaplay'], fields }
  ]);
  const calls2 = [];
  const worker2 = background(storage({ linguaplay_anki_card_settings: { updateExisting: true, customTags: 'tag1' } }));
  worker2.sandbox.fetch = async (_url, options) => {
    const body = JSON.parse(options.body);
    calls2.push(body);
    if (body.action === 'addTags') throw new Error('tag write timed out');
    return { ok: true, json: async () => mock2.handle(body) };
  };
  const partialRes = clone(await worker2.request({ action: 'ADD_ANKI_NOTE', fields, media: [{ kind: 'audio', data: audio }] }));
  assert.deepEqual(partialRes, { success: true, updated: true, partial: true, warning: 'tag write timed out', media: 1 });
  assert.equal(calls2.some(c => c.action === 'deleteMediaFile'), false, 'Confirmed field update retains media even when addTags fails');
});
