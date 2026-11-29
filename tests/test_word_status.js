'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {create, flush} = require('./perf/lib/shipped');
const {storage} = require('./perf/lib/fakes');
const {background} = require('./perf/lib/worker-fixture');

const tokens = h => h.elements.get('linguaplay-yt-tokens').children.filter(child => child.dataset?.word);
const statusOf = (h, word) => {
  const token = tokens(h).find(child => child.dataset.word === word);
  assert.ok(token, 'token ' + word);
  return ['learning', 'known'].find(status => token.className.split(' ').includes('lp-word-' + status)) || 'none';
};
const pressed = h => ['learning', 'known'].filter(status => h.elements.get('lp-status-' + status).getAttribute('aria-pressed') === 'true');
const choose = (h, status) => h.elements.get('lp-status-' + status).click();

test('unmarked words stay plain, while saved cards count as learning', async () => {
  const h = await create({linguaplay_cards: [{word: '世界'}]});
  await flush();
  h.renderSentenceTokens('世界は綺麗');
  assert.equal(statusOf(h, '世界'), 'learning');
  assert.equal(statusOf(h, '綺麗'), 'none');
  assert.equal(statusOf(h, 'は'), 'none');
});

test('flagging a word in Study saves it through the worker, updates the subtitle at once, and can be toggled off', async () => {
  const h = await create();
  await flush();
  h.renderSentenceTokens('世界は綺麗');
  h.select('綺麗', '世界は綺麗');
  assert.equal(h.elements.get('lp-word-status').hidden, false);
  assert.deepEqual(pressed(h), []);
  assert.equal(statusOf(h, '綺麗'), 'none');

  choose(h, 'learning');
  assert.deepEqual(pressed(h), ['learning']);
  assert.equal(statusOf(h, '綺麗'), 'learning');
  await h.worker.drain();
  await flush();
  assert.deepEqual(h.storage.state.linguaplay_word_status, {'綺麗': 'learning'});

  // Clicking the active status again unflags it and cleans up storage.
  choose(h, 'learning');
  assert.deepEqual(pressed(h), []);
  assert.equal(statusOf(h, '綺麗'), 'none');
  await h.worker.drain();
  await flush();
  assert.deepEqual(h.storage.state.linguaplay_word_status, {});
});

test('unflagging or marking Known overrides a saved card, and statuses use the dictionary form', async () => {
  const h = await create({linguaplay_cards: [{word: '食べる'}]});
  await flush();
  h.select('食べた', '食べた', {baseForm: '食べる'});
  assert.deepEqual(pressed(h), ['learning']);

  // Clicking Learning toggles off even when a card exists, storing an explicit none override.
  choose(h, 'learning');
  assert.deepEqual(pressed(h), []);
  await h.worker.drain();
  await flush();
  assert.deepEqual(h.storage.state.linguaplay_word_status, {'食べる': 'none'});

  choose(h, 'known');
  assert.deepEqual(pressed(h), ['known']);
  await h.worker.drain();
  await flush();
  assert.deepEqual(h.storage.state.linguaplay_word_status, {'食べる': 'known'});
});

test('legacy stored "new" entries are treated as unmarked and override saved cards', async () => {
  const h = await create({linguaplay_cards: [{word: '食べる'}], linguaplay_word_status: {'食べる': 'new', '綺麗': 'new'}});
  await flush();
  h.renderSentenceTokens('食べる綺麗');
  assert.equal(statusOf(h, '食べる'), 'none');
  assert.equal(statusOf(h, '綺麗'), 'none');
  h.select('食べた', '食べた', {baseForm: '食べる'});
  assert.deepEqual(pressed(h), []);
});

test('a failed save restores the previous status', async () => {
  const h = await create({}, {message: request => request.action === 'SET_WORD_STATUS' ? {success: false, error: 'quota'} : undefined});
  await flush();
  h.renderSentenceTokens('世界は綺麗');
  h.select('綺麗', '世界は綺麗');
  choose(h, 'learning');
  await flush();
  assert.deepEqual(pressed(h), []);
  assert.equal(statusOf(h, '綺麗'), 'none');
});

test('highlighting can be turned off and the choice is remembered', async () => {
  const h = await create({linguaplay_word_status: {'綺麗': 'learning'}});
  await flush();
  h.renderSentenceTokens('世界は綺麗');
  assert.equal(statusOf(h, '綺麗'), 'learning');
  await h.click('linguaplay-highlight-btn');
  assert.equal(h.elements.get('linguaplay-highlight-btn').getAttribute('aria-pressed'), 'false');
  assert.equal(statusOf(h, '綺麗'), 'none');
  await flush();
  assert.equal(h.storage.state.linguaplay_word_highlight, false);
  const restored = await create({linguaplay_word_highlight: false, linguaplay_word_status: {'綺麗': 'learning'}});
  await flush();
  restored.renderSentenceTokens('世界は綺麗');
  assert.equal(statusOf(restored, '綺麗'), 'none');
});

test('the worker validates statuses, rejects other senders, cleans up unmarked non-cards and serializes writes', async () => {
  const s = storage({linguaplay_word_status: {'猫': 'known'}, linguaplay_cards: [{word: '魚'}]});
  const worker = background(s);
  const sender = {id: 'fixture-extension', url: 'https://www.youtube.com/watch?v=A'};
  for (const [word, status] of [['', 'known'], ['犬', 'mastered'], ['a\nb', 'learning'], ['x'.repeat(65), 'learning'], [42, 'learning']]) {
    assert.equal((await worker.request({action: 'SET_WORD_STATUS', word, status}, sender)).success, false);
  }
  assert.equal((await worker.request({action: 'SET_WORD_STATUS', word: '犬', status: 'known'}, {...sender, id: 'other'})).success, false);
  const results = await Promise.all(['犬', '鳥', '魚'].map(word => worker.request({action: 'SET_WORD_STATUS', word, status: 'learning'}, sender)));
  assert.ok(results.every(result => result.success));
  assert.deepEqual(s.state.linguaplay_word_status, {'猫': 'known', '犬': 'learning', '鳥': 'learning', '魚': 'learning'});

  // Clearing a non-card removes the key; clearing a saved card keeps an explicit "none" override.
  const clearNonCard = await worker.request({action: 'SET_WORD_STATUS', word: '犬', status: 'none'}, sender);
  assert.equal(clearNonCard.success, true);
  assert.equal(clearNonCard.stored, false);
  const clearCard = await worker.request({action: 'SET_WORD_STATUS', word: '魚', status: 'none'}, sender);
  assert.equal(clearCard.success, true);
  assert.equal(clearCard.stored, true);
  assert.deepEqual(s.state.linguaplay_word_status, {'猫': 'known', '鳥': 'learning', '魚': 'none'});

  const corrupt = storage({linguaplay_word_status: ['broken']});
  assert.equal((await background(corrupt).request({action: 'SET_WORD_STATUS', word: '犬', status: 'known'}, sender)).success, false);
  assert.deepEqual(corrupt.state.linguaplay_word_status, ['broken']);
});

test('two failed choices in a row fall back to the confirmed status, not the earlier failed choice', async () => {
  const replies = [];
  const h = await create({}, {message: request => request.action === 'SET_WORD_STATUS' ? new Promise(resolve => replies.push(resolve)) : undefined});
  await flush();
  h.renderSentenceTokens('世界は綺麗');
  h.select('綺麗', '世界は綺麗');
  choose(h, 'learning');
  choose(h, 'known');
  assert.deepEqual(pressed(h), ['known']);
  replies[0]({success: false, error: 'quota'});
  await flush();
  assert.deepEqual(pressed(h), ['known'], 'The newer pending choice stays visible');
  replies[1]({success: false, error: 'quota'});
  await flush();
  assert.deepEqual(pressed(h), []);
  assert.equal(statusOf(h, '綺麗'), 'none');
});

test('a confirmed earlier choice survives a later failed one', async () => {
  const replies = [];
  const h = await create({}, {message: request => request.action === 'SET_WORD_STATUS' ? new Promise(resolve => replies.push(resolve)) : undefined});
  await flush();
  h.select('綺麗', '世界は綺麗');
  choose(h, 'learning');
  choose(h, 'known');
  replies[0]({success: true});
  replies[1]({success: false, error: 'quota'});
  await flush();
  assert.deepEqual(pressed(h), ['learning']);
});
