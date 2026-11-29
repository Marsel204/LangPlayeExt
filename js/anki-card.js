/**
 * Shared Anki card settings, presets, furigana/romaji markup, and card HTML
 * builder for LinguaPlay Settings preview and content-script card saving.
 */
(function (root) {
  'use strict';

  const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

  const ANKI_CARD_PRESETS = Object.freeze({
    beginner: Object.freeze({ furigana: 'always', romaji: 'always', coverage: 'sentence' }),
    kana: Object.freeze({ furigana: 'always', romaji: 'tap', coverage: 'sentence' }),
    kanji: Object.freeze({ furigana: 'tap', romaji: 'answer', coverage: 'sentence' })
  });

  const ANKI_CARD_PRESET_DESCRIPTIONS = Object.freeze({
    beginner: 'Recommended for beginners: furigana above kanji and full-sentence romaji stay visible. English is revealed with the answer.',
    kana: 'Read kana with furigana over kanji. Reveal romaji whenever you need help.',
    kanji: 'Try the kanji first. Reveal furigana when needed; romaji waits until the answer.',
    custom: 'Your own mix of reading support. English meanings still wait until the answer.'
  });

  const DEFAULT_ANKI_CARD_SETTINGS = Object.freeze({
    furigana: 'always',
    romaji: 'always',
    coverage: 'sentence',
    jpSize: 28,
    furiganaScale: 58,
    romajiSize: 18,
    enSize: 16,
    lineHeight: 'comfortable',
    appearance: 'system',
    questionLayout: 'sentence',
    translation: 'answer',
    audioPosition: 'answer',
    grammarNote: true,
    sourceLink: true,
    updateExisting: true,
    customTags: ''
  });

  const LINE_HEIGHT_VALUES = Object.freeze({
    compact: 1.8,
    comfortable: 2.2,
    relaxed: 2.6
  });

  function escapeHtmlText(value) {
    return String(value ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  }

  function escapeHtmlAttr(value) {
    return escapeHtmlText(value).replace(/'/g, '&#39;');
  }

  function sanitizeHttpUrl(rawUrl) {
    if (typeof rawUrl !== 'string') return '';
    const trimmed = rawUrl.trim();
    if (!trimmed) return '';
    try {
      const parsed = new URL(trimmed);
      if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) return '';
      return parsed.href;
    } catch {
      return '';
    }
  }

  function clampInt(value, min, max, fallback) {
    const num = Number(value);
    if (!Number.isFinite(num)) return fallback;
    return Math.min(max, Math.max(min, Math.round(num)));
  }

  function normalizeCustomTags(raw) {
    if (typeof raw !== 'string') return '';
    const tokens = [];
    const seen = new Set(['linguaplay', 'youtube']);
    for (const part of raw.split(/[\s,]+/)) {
      const clean = part.replace(/["'<>\\]/g, '').trim();
      if (!clean || clean.length > 48 || seen.has(clean.toLowerCase())) continue;
      seen.add(clean.toLowerCase());
      tokens.push(clean);
      if (tokens.length >= 10) break;
    }
    return tokens.join(' ');
  }

  function parseAnkiTagList(raw) {
    const normalized = normalizeCustomTags(raw);
    return normalized ? normalized.split(' ') : [];
  }

  function normalizeAnkiCardSettings(raw) {
    const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const modes = ['always', 'tap', 'answer', 'off'];
    const translations = ['answer', 'tap', 'off'];
    return {
      furigana: modes.includes(src.furigana) ? src.furigana : DEFAULT_ANKI_CARD_SETTINGS.furigana,
      romaji: modes.includes(src.romaji) ? src.romaji : DEFAULT_ANKI_CARD_SETTINGS.romaji,
      coverage: ['sentence', 'word'].includes(src.coverage) ? src.coverage : DEFAULT_ANKI_CARD_SETTINGS.coverage,
      jpSize: clampInt(src.jpSize, 22, 40, DEFAULT_ANKI_CARD_SETTINGS.jpSize),
      furiganaScale: clampInt(src.furiganaScale, 45, 75, DEFAULT_ANKI_CARD_SETTINGS.furiganaScale),
      romajiSize: clampInt(src.romajiSize, 14, 24, DEFAULT_ANKI_CARD_SETTINGS.romajiSize),
      enSize: clampInt(src.enSize, 13, 22, DEFAULT_ANKI_CARD_SETTINGS.enSize),
      lineHeight: Object.prototype.hasOwnProperty.call(LINE_HEIGHT_VALUES, src.lineHeight) && !FORBIDDEN_KEYS.has(src.lineHeight)
        ? src.lineHeight : DEFAULT_ANKI_CARD_SETTINGS.lineHeight,
      appearance: ['system', 'light', 'dark'].includes(src.appearance) ? src.appearance : DEFAULT_ANKI_CARD_SETTINGS.appearance,
      questionLayout: ['sentence', 'word'].includes(src.questionLayout) ? src.questionLayout : DEFAULT_ANKI_CARD_SETTINGS.questionLayout,
      translation: translations.includes(src.translation) ? src.translation : DEFAULT_ANKI_CARD_SETTINGS.translation,
      audioPosition: ['answer', 'question'].includes(src.audioPosition) ? src.audioPosition : DEFAULT_ANKI_CARD_SETTINGS.audioPosition,
      grammarNote: src.grammarNote !== false,
      sourceLink: src.sourceLink !== false,
      updateExisting: src.updateExisting !== false,
      customTags: normalizeCustomTags(src.customTags)
    };
  }

  function detectAnkiCardPreset(settings) {
    const s = normalizeAnkiCardSettings(settings);
    for (const key of ['beginner', 'kana', 'kanji']) {
      const preset = ANKI_CARD_PRESETS[key];
      if (preset.furigana === s.furigana && preset.romaji === s.romaji && preset.coverage === s.coverage) {
        return key;
      }
    }
    return 'custom';
  }

  function toBasicHiragana(text) {
    return String(text || '').replace(/[\u30a1-\u30f6]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0x60));
  }

  function isKanaChar(ch) {
    return /[\u3041-\u3096\u30a1-\u30f6ー]/.test(ch);
  }

  function hasKanjiChar(text) {
    return /[\u4e00-\u9faf\u3400-\u4dbf]/.test(String(text || ''));
  }

  /**
   * Builds clean <ruby> markup for a surface token and its kana reading,
   * keeping leading/trailing okurigana outside <ruby> and omitting ruby
   * altogether on kana-only words.
   */
  function buildTokenRubyHtml(surface, reading, showFurigana) {
    const text = String(surface || '');
    if (!text) return '';
    if (!showFurigana || !hasKanjiChar(text)) return escapeHtmlText(text);
    const hiraReading = toBasicHiragana(String(reading || '').trim());
    if (!hiraReading || hiraReading === toBasicHiragana(text) || hasKanjiChar(hiraReading)) {
      return escapeHtmlText(text);
    }

    let lead = 0;
    while (
      lead < text.length - 1 &&
      lead < hiraReading.length - 1 &&
      isKanaChar(text[lead]) &&
      toBasicHiragana(text[lead]) === hiraReading[lead]
    ) {
      lead++;
    }

    let tail = 0;
    while (
      text.length - 1 - tail > lead &&
      hiraReading.length - 1 - tail > lead &&
      isKanaChar(text[text.length - 1 - tail]) &&
      toBasicHiragana(text[text.length - 1 - tail]) === hiraReading[hiraReading.length - 1 - tail]
    ) {
      tail++;
    }

    const prefix = text.slice(0, lead);
    const coreSurface = text.slice(lead, text.length - tail);
    const suffix = text.slice(text.length - tail);
    const coreReading = hiraReading.slice(lead, hiraReading.length - tail);
    if (!coreSurface || !coreReading || !hasKanjiChar(coreSurface)) {
      return escapeHtmlText(text);
    }

    return `${escapeHtmlText(prefix)}<ruby>${escapeHtmlText(coreSurface)}<rt>${escapeHtmlText(coreReading)}</rt></ruby>${escapeHtmlText(suffix)}`;
  }

  function formatDurationLabel(totalSeconds) {
    const n = Number(totalSeconds);
    if (!Number.isFinite(n) || n < 0) return '';
    const whole = Math.floor(n);
    const h = Math.floor(whole / 3600);
    const m = Math.floor((whole % 3600) / 60);
    const s = whole % 60;
    if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  function computeAnkiCardKey(word, sentence) {
    const raw = `${String(word || '').trim()}\u0000${String(sentence || '').trim()}`;
    let h1 = 0x811c9dc5;
    let h2 = 0x9e3779b9;
    for (let i = 0; i < raw.length; i++) {
      const code = raw.charCodeAt(i);
      h1 = Math.imul(h1 ^ code, 0x01000193) >>> 0;
      h2 = Math.imul(h2 ^ (code + i), 0x85ebca6b) >>> 0;
    }
    return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
  }

  function highlightSpanRange(sentence, targetWord, targetStart = null) {
    const cleanSent = String(sentence || '');
    const cleanWord = String(targetWord || '');
    if (!cleanSent || !cleanWord) return null;
    if (Number.isInteger(targetStart) && targetStart >= 0 && cleanSent.slice(targetStart, targetStart + cleanWord.length) === cleanWord) {
      return { start: targetStart, end: targetStart + cleanWord.length };
    }
    const idx = cleanSent.indexOf(cleanWord);
    if (idx < 0) return null;
    return { start: idx, end: idx + cleanWord.length };
  }

  function buildSentenceJapaneseHtml(sentence, targetWord, tokens, { showFurigana = true, coverage = 'sentence', getWordReading = null, targetStart = null, targetReading = '' } = {}) {
    const text = String(sentence || '');
    if (!text) return '';
    const targetSpan = highlightSpanRange(text, targetWord, targetStart);
    const list = Array.isArray(tokens) && tokens.length ? tokens : [{ surface: text, furigana: getWordReading ? getWordReading(text)?.furigana : '', start: 0, end: text.length }];

    let out = '';
    let offset = 0;
    for (const tk of list) {
      if (!tk || typeof tk.surface !== 'string' || !tk.surface) continue;
      const start = Number.isInteger(tk.start) && tk.start >= offset ? tk.start : text.indexOf(tk.surface, offset);
      if (start < 0) continue;
      const end = Number.isInteger(tk.end) && tk.end >= start ? tk.end : start + tk.surface.length;
      if (start > offset) {
        out += escapeHtmlText(text.slice(offset, start));
      }
      offset = end;

      const overlapsTarget = targetSpan
        ? (start < targetSpan.end && targetSpan.start < end)
        : (!!targetWord && tk.surface === targetWord);
      const tokenFurigana = tk.furigana || tk.reading || (getWordReading ? getWordReading(tk.surface)?.furigana : '');
      const allowFuri = showFurigana && (coverage === 'sentence' || overlapsTarget);

      if (targetSpan && overlapsTarget && (start < targetSpan.start || end > targetSpan.end)) {
        // Token straddles either boundary of the target span: isolate only the overlapping substring inside <mark>.
        const innerStart = Math.max(start, targetSpan.start) - start;
        const innerEnd = Math.min(end, targetSpan.end) - start;
        const pre = tk.surface.slice(0, innerStart);
        const mid = tk.surface.slice(innerStart, innerEnd);
        const post = tk.surface.slice(innerEnd);
        const allowOutsideFuri = showFurigana && coverage === 'sentence';
        const preFuri = pre && getWordReading ? getWordReading(pre)?.furigana : '';
        const midFuri = (mid && getWordReading ? getWordReading(mid)?.furigana : '') || (mid === targetWord ? targetReading : '');
        const postFuri = post && getWordReading ? getWordReading(post)?.furigana : '';
        if (pre) out += buildTokenRubyHtml(pre, preFuri, allowOutsideFuri);
        if (mid) out += `<mark class="lp-anki-mark">${buildTokenRubyHtml(mid, midFuri, showFurigana)}</mark>`;
        if (post) out += buildTokenRubyHtml(post, postFuri, allowOutsideFuri);
      } else {
        const piece = buildTokenRubyHtml(tk.surface, tokenFurigana, allowFuri);
        out += overlapsTarget ? `<mark class="lp-anki-mark">${piece}</mark>` : piece;
      }
    }
    if (offset < text.length) {
      out += escapeHtmlText(text.slice(offset));
    }
    return out;
  }

  function buildCardRomajiHtml(sentence, targetWord, cardRomaji, { coverage = 'sentence', romajiTokens = null, generateSentenceRomaji = null } = {}) {
    const cleanTargetRomaji = String(cardRomaji || '').trim();
    if (coverage === 'word' || !sentence) {
      return cleanTargetRomaji ? `<strong class="lp-anki-romaji-target">${escapeHtmlText(cleanTargetRomaji)}</strong>` : '';
    }
    if (Array.isArray(romajiTokens) && romajiTokens.length) {
      const parts = [];
      for (const item of romajiTokens) {
        if (!item || !item.text) continue;
        if (item.punct) {
          if (parts.length) parts[parts.length - 1] += escapeHtmlText(item.text);
          else parts.push(escapeHtmlText(item.text));
        } else {
          const escaped = escapeHtmlText(item.text);
          parts.push(item.isTarget ? `<strong class="lp-anki-romaji-target">${escaped}</strong>` : escaped);
        }
      }
      return parts.join(' ');
    }
    if (typeof generateSentenceRomaji === 'function') {
      const rawHtml = String(generateSentenceRomaji(sentence, targetWord) || '');
      // Convert player-panel pink highlight spans into Anki card semantic <strong>.
      return rawHtml.replace(/<span\b[^>]*>([\s\S]*?)<\/span>/gi, '<strong class="lp-anki-romaji-target">$1</strong>');
    }
    return cleanTargetRomaji ? `<strong class="lp-anki-romaji-target">${escapeHtmlText(cleanTargetRomaji)}</strong>` : '';
  }

  function buildCardStyleBlock(settings) {
    const s = normalizeAnkiCardSettings(settings);
    const lh = LINE_HEIGHT_VALUES[s.lineHeight] || 2.2;
    const furiEm = (s.furiganaScale / 100).toFixed(2);
    const themeLight = '--lp-bg:#ffffff;--lp-fg:#1e2b27;--lp-muted:#576a63;--lp-border:#d7e1db;--lp-accent:#865714;--lp-mark-bg:rgba(134,87,20,0.13);--lp-subbg:#f6f8f6;';
    const themeDark = '--lp-bg:#182226;--lp-fg:#e6efeb;--lp-muted:#a2b7b1;--lp-border:#2e4246;--lp-accent:#e8bd72;--lp-mark-bg:rgba(232,189,114,0.16);--lp-subbg:#131b1e;';
    let themeCss;
    if (s.appearance === 'light') {
      themeCss = `.lp-anki-card{${themeLight}}`;
    } else if (s.appearance === 'dark') {
      themeCss = `.lp-anki-card{${themeDark}}`;
    } else {
      themeCss = `.lp-anki-card{${themeLight}}@media (prefers-color-scheme:dark){.lp-anki-card{${themeDark}}}.nightMode .lp-anki-card,.night_mode .lp-anki-card{${themeDark}}`;
    }
    return `<style>` +
      themeCss +
      `.lp-anki-card{font-family:'Hiragino Sans','Yu Gothic','Noto Sans CJK JP','Noto Sans JP',system-ui,-apple-system,sans-serif;background:var(--lp-bg);color:var(--lp-fg);border:1px solid var(--lp-border);border-radius:10px;padding:18px;text-align:center;line-height:1.5;--lp-jp-size:${s.jpSize}px;--lp-furi-size:${furiEm}em;--lp-romaji-size:${s.romajiSize}px;--lp-en-size:${s.enSize}px;--lp-jp-lh:${lh};}` +
      `.lp-anki-back{margin-top:10px;}` +
      `.lp-anki-prompt{margin:0 0 14px;font-size:12px;color:var(--lp-muted);}` +
      `.lp-anki-jp{margin:0;font-size:var(--lp-jp-size);font-weight:500;line-height:var(--lp-jp-lh);line-break:strict;word-break:normal;}` +
      `.lp-anki-jp ruby{ruby-align:center;ruby-position:over;}` +
      `.lp-anki-jp rt{font-size:var(--lp-furi-size);font-weight:450;color:var(--lp-fg);line-height:1.3;}` +
      `.lp-anki-mark{background:var(--lp-mark-bg);color:var(--lp-fg);border-bottom:2px solid var(--lp-accent);border-radius:3px 3px 0 0;padding:0.04em 0.08em;}` +
      `.lp-anki-romaji{margin:10px 0 0;font-size:var(--lp-romaji-size);line-height:1.6;color:var(--lp-muted);overflow-wrap:anywhere;}` +
      `.lp-anki-romaji-target,.lp-anki-romaji strong{color:var(--lp-fg);font-weight:650;}` +
      `.lp-anki-headword{margin:0;font-size:calc(var(--lp-jp-size) + 4px);font-weight:600;}` +
      `.lp-anki-reading-line{margin:4px 0 0;font-size:14px;color:var(--lp-muted);}` +
      `.lp-anki-meaning{margin:8px 0 0;font-size:calc(var(--lp-en-size) + 6px);font-weight:650;line-height:1.35;color:var(--lp-fg);}` +
      `.lp-anki-context{margin-top:16px;padding-top:14px;border-top:1px solid var(--lp-border);}` +
      `.lp-anki-context .lp-anki-jp{font-size:calc(var(--lp-jp-size) - 3px);}` +
      `.lp-anki-translation{margin:8px 0 0;font-size:var(--lp-en-size);line-height:1.55;color:var(--lp-fg);}` +
      `.lp-anki-hint,.lp-anki-detail{margin-top:12px;border-top:1px solid var(--lp-border);padding-top:8px;font-size:13px;color:var(--lp-muted);text-align:left;}` +
      `.lp-anki-hint summary,.lp-anki-detail summary{cursor:pointer;font-weight:550;color:var(--lp-muted);text-align:center;list-style-position:inside;}` +
      `.lp-anki-detail-body{margin:8px 0 2px;color:var(--lp-fg);line-height:1.55;}` +
      `.lp-anki-source{margin-top:14px;padding-top:10px;border-top:1px solid var(--lp-border);font-size:12px;color:var(--lp-muted);display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;}` +
      `.lp-anki-source-link{color:var(--lp-accent);font-weight:600;text-decoration:none;}` +
      `.lp-anki-card img{max-width:100%;border-radius:8px;margin-top:10px;}` +
      `.lp-anki-card-key{display:none!important;}` +
      `</style>`;
  }

  /**
   * Builds { Front, Back } strings for AnkiConnect Basic notes.
   * All caller fields are HTML-escaped; meaningHtml must already be safe HTML
   * (or plain escaped text via escapeHtmlText).
   */
  function buildAnkiCardFields(card, meaningHtml, rawSettings, helpers = {}) {
    const s = normalizeAnkiCardSettings(rawSettings);
    const word = String(card?.word || '');
    const sentence = String(card?.sentence || '');
    const reading = String(card?.reading || '');
    const romaji = String(card?.romaji || '');
    const sentenceEn = String(card?.sentence_en || '').trim();
    const grammarNote = String(card?.grammar_note || '').trim();
    const videoTitle = String(card?.video_title || '').trim();
    const timestampLabel = String(card?.timestamp_label || '').trim();
    const sourceUrl = sanitizeHttpUrl(card?.source_url || '');
    const tokens = typeof helpers.tokenize === 'function' && sentence ? helpers.tokenize(sentence) : helpers.tokens || null;
    const getWordReading = typeof helpers.getWordReading === 'function' ? helpers.getWordReading : null;
    const targetStart = Number.isInteger(helpers.targetStart) && helpers.targetStart >= 0
      ? helpers.targetStart
      : (Number.isInteger(card?.targetStart) && card.targetStart >= 0 ? card.targetStart : null);
    const cardKey = computeAnkiCardKey(word, sentence);

    const style = buildCardStyleBlock(s);
    const useSentenceFront = s.questionLayout === 'sentence' && !!sentence;

    const frontJpAlways = useSentenceFront
      ? buildSentenceJapaneseHtml(sentence, word, tokens, { showFurigana: s.furigana === 'always', coverage: s.coverage, getWordReading, targetStart, targetReading: reading })
      : `<mark class="lp-anki-mark">${buildTokenRubyHtml(word, reading, s.furigana === 'always')}</mark>`;

    const frontJpWithFuri = useSentenceFront
      ? buildSentenceJapaneseHtml(sentence, word, tokens, { showFurigana: true, coverage: s.coverage, getWordReading, targetStart, targetReading: reading })
      : `<mark class="lp-anki-mark">${buildTokenRubyHtml(word, reading, true)}</mark>`;

    const frontRomajiHtml = buildCardRomajiHtml(
      useSentenceFront ? sentence : '',
      word,
      romaji,
      {
        coverage: useSentenceFront ? s.coverage : 'word',
        romajiTokens: helpers.romajiTokens,
        generateSentenceRomaji: helpers.generateSentenceRomaji
      }
    );

    const frontPrompt = useSentenceFront
      ? 'What does the highlighted word mean here?'
      : 'What does this word mean?';

    const frontMeta = `<span class="lp-anki-card-key" hidden aria-hidden="true">lpcard:${cardKey}</span>`;
    const backMeta = `<span class="lp-anki-card-key" hidden aria-hidden="true" data-lp-card-key="${cardKey}" data-lp-word="${escapeHtmlAttr(word.slice(0, 200))}" data-lp-sentence="${escapeHtmlAttr(sentence.slice(0, 1000))}"></span>`;

    let frontBody = `<div class="lp-anki-card lp-anki-front">` +
      `<p class="lp-anki-prompt">${frontPrompt}</p>` +
      `<p class="lp-anki-jp" lang="ja">${frontJpAlways}</p>`;

    if (s.romaji === 'always' && frontRomajiHtml) {
      frontBody += `<p class="lp-anki-romaji" lang="ja-Latn">${frontRomajiHtml}</p>`;
    }
    if (s.furigana === 'tap' && hasKanjiChar(useSentenceFront ? sentence : word)) {
      frontBody += `<details class="lp-anki-hint"><summary>Show furigana</summary><p class="lp-anki-jp" lang="ja">${frontJpWithFuri}</p></details>`;
    }
    if (s.romaji === 'tap' && frontRomajiHtml) {
      frontBody += `<details class="lp-anki-hint"><summary>Show romaji</summary><p class="lp-anki-romaji" lang="ja-Latn">${frontRomajiHtml}</p></details>`;
    }
    frontBody += frontMeta + `</div>`;

    // Answer side (note: Anki Basic displays {{FrontSide}} above <hr id=answer> and {{Back}} below).
    const headwordHtml = buildTokenRubyHtml(word, reading, s.furigana !== 'off');
    const readingPieces = [];
    if (s.furigana !== 'off' && reading && reading !== word) readingPieces.push(escapeHtmlText(reading));
    if (s.romaji !== 'off' && romaji) readingPieces.push(escapeHtmlText(romaji));

    let backBody = `<div class="lp-anki-card lp-anki-back">` +
      `<p class="lp-anki-jp lp-anki-headword" lang="ja">${headwordHtml}</p>` +
      (readingPieces.length ? `<p class="lp-anki-reading-line">${readingPieces.join(' · ')}</p>` : '') +
      `<div class="lp-anki-meaning">${meaningHtml}</div>`;

    if (sentence) {
      const backSentenceJp = buildSentenceJapaneseHtml(sentence, word, tokens, {
        showFurigana: s.furigana !== 'off',
        coverage: s.coverage,
        getWordReading,
        targetStart,
        targetReading: reading
      });
      const backRomajiHtml = s.romaji !== 'off'
        ? buildCardRomajiHtml(sentence, word, romaji, {
            coverage: s.coverage,
            romajiTokens: helpers.romajiTokens,
            generateSentenceRomaji: helpers.generateSentenceRomaji
          })
        : '';
      let translationHtml = '';
      if (sentenceEn && s.translation !== 'off') {
        translationHtml = s.translation === 'tap'
          ? `<details class="lp-anki-hint"><summary>Show English sentence</summary><p class="lp-anki-translation" lang="en">${escapeHtmlText(sentenceEn)}</p></details>`
          : `<p class="lp-anki-translation" lang="en">${escapeHtmlText(sentenceEn)}</p>`;
      }
      backBody += `<div class="lp-anki-context">` +
        `<p class="lp-anki-jp" lang="ja">${backSentenceJp}</p>` +
        (backRomajiHtml ? `<p class="lp-anki-romaji" lang="ja-Latn">${backRomajiHtml}</p>` : '') +
        translationHtml +
        `</div>`;
    }

    if (s.grammarNote && grammarNote) {
      backBody += `<details class="lp-anki-detail"><summary>Short grammar note</summary>` +
        `<div class="lp-anki-detail-body">${escapeHtmlText(grammarNote)}</div></details>`;
    }

    if (s.sourceLink && (sourceUrl || videoTitle || timestampLabel)) {
      const caption = [videoTitle || 'Original video', timestampLabel].filter(Boolean).map(escapeHtmlText).join(' · ');
      const action = sourceUrl
        ? `<a class="lp-anki-source-link" href="${escapeHtmlAttr(sourceUrl)}" target="_blank" rel="noopener noreferrer">${timestampLabel ? `Open at ${escapeHtmlText(timestampLabel)}` : 'Open video'} ↗</a>`
        : '';
      backBody += `<div class="lp-anki-source"><span>${caption}</span>${action}</div>`;
    }

    backBody += backMeta + `</div>`;

    return {
      Front: style + frontBody,
      Back: style + backBody
    };
  }

  const api = {
    ANKI_CARD_PRESETS,
    ANKI_CARD_PRESET_DESCRIPTIONS,
    DEFAULT_ANKI_CARD_SETTINGS,
    LINE_HEIGHT_VALUES,
    escapeHtmlText,
    escapeHtmlAttr,
    sanitizeHttpUrl,
    normalizeCustomTags,
    parseAnkiTagList,
    normalizeAnkiCardSettings,
    detectAnkiCardPreset,
    computeAnkiCardKey,
    buildTokenRubyHtml,
    buildSentenceJapaneseHtml,
    buildCardRomajiHtml,
    buildAnkiCardFields,
    formatDurationLabel
  };

  root.LinguaPlayAnkiCard = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(globalThis);
