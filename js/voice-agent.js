// LinguaPlay Live Voice Agent client helpers (shared by content script and tests).
(function (root) {
  'use strict';

  function clampText(value, maxLen) {
    if (typeof value !== 'string') return '';
    return value.replace(/\s+/g, ' ').trim().slice(0, maxLen);
  }

  function buildVoiceContextPayload(snapshot) {
    const src = snapshot && typeof snapshot === 'object' ? snapshot : {};
    const grammar = Array.isArray(src.grammarMatches)
      ? src.grammarMatches.slice(0, 4).map(item => ({
          level: clampText(item?.level, 12),
          pattern: clampText(item?.pattern, 64),
          meaning: clampText(item?.meaning, 120)
        })).filter(item => item.pattern)
      : [];
    const rawRate = Number(src.playbackRate);
    const playbackRate = Number.isFinite(rawRate) ? Math.max(0.25, Math.min(4.0, Math.round(rawRate * 100) / 100)) : 1;
    return {
      videoTitle: clampText(src.videoTitle, 160),
      sentence: clampText(src.sentence, 320),
      sentenceRomaji: clampText(src.sentenceRomaji, 360),
      sentenceEn: clampText(src.sentenceEn, 240),
      previousLine: clampText(src.previousLine, 200),
      nextLine: clampText(src.nextLine, 200),
      selectedPhrase: clampText(src.selectedPhrase, 320),
      activeWord: clampText(src.activeWord, 64),
      furigana: clampText(src.furigana, 64),
      romaji: clampText(src.romaji, 96),
      meaning: clampText(src.meaning, 160),
      grammarMatches: grammar,
      playbackRate
    };
  }

  async function executeVoiceToolCall(name, args, actions) {
    const safeArgs = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
    const handlers = actions && typeof actions === 'object' ? actions : {};
    if (name === 'pause_video') {
      if (typeof handlers.pauseVideo !== 'function') return { ok: false, result: 'Video unavailable', spoken: 'Video is unavailable.' };
      const ok = await handlers.pauseVideo();
      return { ok: ok !== false, result: ok !== false ? 'paused' : 'Video unavailable', spoken: ok !== false ? 'Paused.' : 'Could not pause video.' };
    }
    if (name === 'play_video') {
      if (typeof handlers.playVideo !== 'function') return { ok: false, result: 'Video unavailable', spoken: 'Video is unavailable.' };
      const ok = await handlers.playVideo();
      return { ok: ok !== false, result: ok !== false ? 'playing' : 'Playback blocked', spoken: ok !== false ? 'Playing.' : 'Could not resume playback.' };
    }
    if (name === 'replay_current_line') {
      if (typeof handlers.replayCurrentLine !== 'function') return { ok: false, result: 'No subtitle line active', spoken: 'No active subtitle line.' };
      const ok = await handlers.replayCurrentLine();
      return { ok: ok !== false, result: ok !== false ? 'replayed' : 'No subtitle line active', spoken: ok !== false ? 'Replaying.' : 'Could not replay that line.' };
    }
    if (name === 'seek_relative') {
      if (typeof handlers.seekRelative !== 'function') return { ok: false, result: 'Video unavailable', spoken: 'Video is unavailable.' };
      const sec = Number(safeArgs.seconds);
      if (!Number.isFinite(sec)) return { ok: false, result: 'Invalid seek seconds', spoken: 'Invalid seek amount.' };
      const clamped = Math.max(-60, Math.min(60, Math.round(sec)));
      const ok = await handlers.seekRelative(clamped);
      return {
        ok: ok !== false,
        result: ok !== false ? `seeked ${clamped}s` : 'Video unavailable',
        spoken: ok !== false ? (clamped < 0 ? `Back ${Math.abs(clamped)} seconds.` : `Forward ${clamped} seconds.`) : 'Could not seek video.'
      };
    }
    if (name === 'set_playback_rate') {
      if (typeof handlers.setPlaybackRate !== 'function') return { ok: false, result: 'Video unavailable', spoken: 'Video is unavailable.' };
      let val = Number(safeArgs.rate);
      if (!Number.isFinite(val)) return { ok: false, result: 'Invalid playback rate', spoken: 'Invalid playback speed.' };
      if (val > 10) val = val / 100;
      const rate = Math.max(0.5, Math.min(2.0, Math.round(val * 100) / 100));
      const ok = await handlers.setPlaybackRate(rate);
      return { ok: ok !== false, result: ok !== false ? `rate ${rate}` : 'Video unavailable', spoken: ok !== false ? `Speed set to ${rate}.` : 'Could not change speed.' };
    }
    if (name === 'save_anki_card') {
      if (typeof handlers.saveAnkiCard !== 'function') return { ok: false, result: 'Save card unavailable', spoken: 'Could not save card.' };
      const word = clampText(safeArgs.word, 64);
      if (!word) return { ok: false, result: 'Missing word', spoken: 'No word specified.' };
      const res = await handlers.saveAnkiCard(word);
      const ok = typeof res === 'object' ? res.ok !== false : res !== false;
      const label = typeof res === 'object' && typeof res.result === 'string' ? res.result : (ok ? `saved ${word}` : 'save failed');
      return { ok, result: label, spoken: ok ? `Saved ${word}.` : `Could not save ${word}.` };
    }
    if (name === 'mark_word_status') {
      if (typeof handlers.markWordStatus !== 'function') return { ok: false, result: 'Word status unavailable', spoken: 'Could not update word status.' };
      const word = clampText(safeArgs.word, 64);
      const status = safeArgs.status;
      if (!word || !['learning', 'known'].includes(status)) return { ok: false, result: 'Invalid word or status', spoken: 'Invalid word status.' };
      const ok = await handlers.markWordStatus(word, status);
      return { ok: ok !== false, result: ok !== false ? `${word}=${status}` : 'update failed', spoken: ok !== false ? `Marked ${word} as ${status}.` : `Could not mark ${word}.` };
    }
    return { ok: false, result: `Unsupported tool: ${String(name)}` };
  }

  const VOICE_TRIGGER_MODES = Object.freeze(['always', 'push_to_talk', 'toggle_key']);
  const DEFAULT_VOICE_TRIGGER_MODE = 'always';
  const DEFAULT_VOICE_TRIGGER_KEY = 'KeyV';

  const TRIGGER_KEY_LABELS = Object.freeze({
    Space: 'Space',
    Backquote: '`',
    Tab: 'Tab',
    CapsLock: 'Caps Lock',
    AltLeft: 'Left Alt',
    AltRight: 'Right Alt',
    ControlLeft: 'Left Ctrl',
    ControlRight: 'Right Ctrl',
    ShiftLeft: 'Left Shift',
    ShiftRight: 'Right Shift',
    Minus: '-',
    Equal: '=',
    BracketLeft: '[',
    BracketRight: ']',
    Backslash: '\\',
    Semicolon: ';',
    Quote: "'",
    Comma: ',',
    Period: '.',
    Slash: '/'
  });

  const MODIFIER_TRIGGER_CODES = new Set([
    'AltLeft', 'AltRight', 'ControlLeft', 'ControlRight', 'ShiftLeft', 'ShiftRight'
  ]);

  function normalizeVoiceTriggerMode(raw) {
    return VOICE_TRIGGER_MODES.includes(raw) ? raw : DEFAULT_VOICE_TRIGGER_MODE;
  }

  function normalizeVoiceTriggerKey(raw) {
    if (typeof raw !== 'string') return DEFAULT_VOICE_TRIGGER_KEY;
    const code = raw.trim();
    if (/^(?:Key[A-Z]|Digit[0-9]|F(?:[1-9]|1[0-2]))$/.test(code)) return code;
    if (Object.prototype.hasOwnProperty.call(TRIGGER_KEY_LABELS, code)) return code;
    return DEFAULT_VOICE_TRIGGER_KEY;
  }

  function formatVoiceTriggerKey(raw) {
    const code = normalizeVoiceTriggerKey(raw);
    if (code.startsWith('Key')) return code.slice(3);
    if (code.startsWith('Digit')) return code.slice(5);
    return TRIGGER_KEY_LABELS[code] || code;
  }

  function matchesVoiceTriggerEvent(event, triggerCode) {
    if (!event || typeof event.code !== 'string') return false;
    const target = normalizeVoiceTriggerKey(triggerCode);
    if (event.code !== target) return false;
    if (MODIFIER_TRIGGER_CODES.has(target)) return true;
    return !event.ctrlKey && !event.metaKey && !event.altKey;
  }

  function formatVoiceStateLabel(state, options = null) {
    if (state === 'paused' && options && options.triggerMode && options.triggerMode !== 'always') {
      const keyLabel = formatVoiceTriggerKey(options.triggerKey);
      return options.triggerMode === 'push_to_talk' ? `Hold ${keyLabel}` : `Press ${keyLabel}`;
    }
    switch (state) {
      case 'connecting': return 'Connecting…';
      case 'starting': return 'Starting…';
      case 'listening': return 'Live';
      case 'hearing': return 'Hearing…';
      case 'thinking': return 'Thinking…';
      case 'speaking': return 'Speaking';
      case 'paused': return 'Muted';
      case 'error': return 'Offline';
      default: return 'Live';
    }
  }

  const api = Object.freeze({
    VOICE_TRIGGER_MODES,
    DEFAULT_VOICE_TRIGGER_MODE,
    DEFAULT_VOICE_TRIGGER_KEY,
    normalizeVoiceTriggerMode,
    normalizeVoiceTriggerKey,
    formatVoiceTriggerKey,
    matchesVoiceTriggerEvent,
    buildVoiceContextPayload,
    executeVoiceToolCall,
    formatVoiceStateLabel
  });

  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.LinguaPlayVoiceAgent = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
