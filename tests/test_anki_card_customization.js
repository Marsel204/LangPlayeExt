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

test('Worker updates existing Anki notes on duplicate when enabled and respects audio side & tags', async () => {
  const notes = new Map();
  let nextId = 1001;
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
    if (body.action === 'storeMediaFile') return { ok: true, json: async () => ({ result: body.params.filename, error: null }) };
    if (body.action === 'addNote') {
      const existing = [...notes.values()].find(n => n.fields.Front === body.params.note.fields.Front);
      if (existing) return { ok: true, json: async () => ({ result: null, error: 'cannot create note because it is a duplicate' }) };
      const id = nextId++;
      notes.set(id, { noteId: id, ...body.params.note });
      return { ok: true, json: async () => ({ result: id, error: null }) };
    }
    if (body.action === 'findNotes') {
      return { ok: true, json: async () => ({ result: [...notes.keys()], error: null }) };
    }
    if (body.action === 'notesInfo') {
      const result = body.params.notes.map(id => {
        const n = notes.get(id);
        return { noteId: id, fields: { Front: { value: n.fields.Front }, Back: { value: n.fields.Back } } };
      });
      return { ok: true, json: async () => ({ result, error: null }) };
    }
    if (body.action === 'updateNoteFields') {
      const n = notes.get(body.params.note.id);
      n.fields = { ...n.fields, ...body.params.note.fields };
      return { ok: true, json: async () => ({ result: null, error: null }) };
    }
    if (body.action === 'addTags') return { ok: true, json: async () => ({ result: null, error: null }) };
    if (body.action === 'deleteMediaFile') return { ok: true, json: async () => ({ result: null, error: null }) };
    return { ok: true, json: async () => ({ result: null, error: 'unsupported' }) };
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
  const ankiNotes = new Map();
  let nextId = 500;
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
        const body = JSON.parse(call.options.body);
        if (body.action === 'addNote') {
          const dup = [...ankiNotes.values()].find(n => n.fields.Front === body.params.note.fields.Front);
          if (dup) return response({ result: null, error: 'cannot create note because it is a duplicate' });
          const id = nextId++;
          ankiNotes.set(id, { noteId: id, ...body.params.note });
          return response({ result: id, error: null });
        }
        if (body.action === 'findNotes') return response({ result: [...ankiNotes.keys()], error: null });
        if (body.action === 'notesInfo') {
          return response({
            result: body.params.notes.map(id => ({
              noteId: id,
              fields: { Front: { value: ankiNotes.get(id).fields.Front }, Back: { value: ankiNotes.get(id).fields.Back } }
            })),
            error: null
          });
        }
        if (body.action === 'updateNoteFields') {
          const entry = ankiNotes.get(body.params.note.id);
          entry.fields = { ...entry.fields, ...body.params.note.fields };
          return response({ result: null, error: null });
        }
        if (body.action === 'addTags') return response({ result: null, error: null });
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
  assert.ok(ankiNotes.get(500).fields.Back.includes('https://www.youtube.com/watch?v=vid123&amp;t=82s'));
  assert.ok(ankiNotes.get(500).fields.Back.includes('Open at 01:22'));

  await h.click('lp-ai-btn');
  await h.worker.drain();
  await flush();
  await h.click('lp-ai-anki-btn');
  await h.worker.drain();
  await flush();
  assert.equal(h.elements.get('lp-ai-anki-btn').textContent, '✓ Updated in Anki · stored locally');
  assert.equal(ankiNotes.size, 1, 'Same Anki note is updated in place without creating duplicates');
  assert.ok(ankiNotes.get(500).fields.Back.includes('cat (feline) [Role: Subject of いる]'));
  assert.ok(ankiNotes.get(500).fields.Back.includes('が marks 猫 as what exists.'));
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

  const note = JSON.parse(h.calls.find(c => c.category === 'anki').options.body).params.note;
  assert.ok(note.fields.Front.includes('<details class="lp-anki-hint"><summary>Show furigana</summary>'));
  assert.ok(!note.fields.Front.includes('毎朝'));
  assert.ok(!note.fields.Front.includes('taberu'));
  assert.ok(note.fields.Back.includes('taberu'));
});
