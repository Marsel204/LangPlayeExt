/**
 * Interactive Anki card customization panel and live preview for LinguaPlay Settings.
 */
(function (root) {
  'use strict';

  const SAMPLE_CARD = Object.freeze({
    word: '食べる',
    reading: 'たべる',
    romaji: 'taberu',
    meaning: 'to eat',
    sentence: '毎朝、パンを食べる。',
    sentence_en: 'I eat bread every morning.',
    grammar_note: '食べる is the dictionary form of “to eat.” Here it describes a daily habit; を marks パン (bread) as what is eaten.',
    video_title: 'Morning routine · example',
    timestamp_label: '01:23'
  });

  const SAMPLE_TOKENS = Object.freeze([
    { surface: '毎朝', furigana: 'まいあさ', start: 0, end: 2 },
    { surface: '、', furigana: '', start: 2, end: 3 },
    { surface: 'パン', furigana: 'ぱん', start: 3, end: 5 },
    { surface: 'を', furigana: 'を', start: 5, end: 6 },
    { surface: '食べる', furigana: 'たべる', start: 6, end: 9 },
    { surface: '。', furigana: '', start: 9, end: 10 }
  ]);

  const SAMPLE_ROMAJI_TOKENS = Object.freeze([
    { text: 'Maiasa', isTarget: false },
    { text: ',', punct: true },
    { text: 'pan', isTarget: false },
    { text: 'o', isTarget: false },
    { text: 'taberu', isTarget: true },
    { text: '.', punct: true }
  ]);

  function mountAnkiCardSettings({ document } = globalThis) {
    const api = root.LinguaPlayAnkiCard;
    const previewEl = document.getElementById('anki-preview-card');
    if (!api || !previewEl) return null;

    const field = id => document.getElementById(id);
    const controls = {
      furigana: field('anki-card-furigana'),
      romaji: field('anki-card-romaji'),
      coverage: field('anki-card-coverage'),
      jpSize: field('anki-card-jp-size'),
      furiganaScale: field('anki-card-furi-scale'),
      romajiSize: field('anki-card-romaji-size'),
      enSize: field('anki-card-en-size'),
      lineHeight: field('anki-card-line-height'),
      appearance: field('anki-card-appearance'),
      questionLayout: field('anki-card-layout'),
      translation: field('anki-card-translation'),
      screenshot: field('card-screenshot'),
      audio: field('card-audio'),
      audioPosition: field('anki-card-audio-position'),
      grammarNote: field('anki-card-grammar-note'),
      sourceLink: field('anki-card-source-link'),
      updateExisting: field('anki-card-update-existing'),
      customTags: field('anki-card-tags')
    };

    const flipBtn = field('anki-preview-flip-btn');
    const resetBtn = field('reset-anki-card-settings-btn');
    const presetCopy = field('anki-card-preset-copy');
    const previewStatus = field('anki-preview-status');
    const presetButtons = Array.from(document.querySelectorAll('[data-anki-preset]'));

    let showingAnswer = false;
    let hints = { furigana: false, romaji: false, translation: false };

    function readSettings() {
      return api.normalizeAnkiCardSettings({
        furigana: controls.furigana?.value,
        romaji: controls.romaji?.value,
        coverage: controls.coverage?.value,
        jpSize: controls.jpSize?.value,
        furiganaScale: controls.furiganaScale?.value,
        romajiSize: controls.romajiSize?.value,
        enSize: controls.enSize?.value,
        lineHeight: controls.lineHeight?.value,
        appearance: controls.appearance?.value,
        questionLayout: controls.questionLayout?.value,
        translation: controls.translation?.value,
        audioPosition: controls.audioPosition?.value,
        grammarNote: controls.grammarNote ? controls.grammarNote.checked : true,
        sourceLink: controls.sourceLink ? controls.sourceLink.checked : true,
        updateExisting: controls.updateExisting ? controls.updateExisting.checked : true,
        customTags: controls.customTags?.value || ''
      });
    }

    function writeSettings(s, includeMedia = false) {
      const normalized = api.normalizeAnkiCardSettings(s);
      if (controls.furigana) controls.furigana.value = normalized.furigana;
      if (controls.romaji) controls.romaji.value = normalized.romaji;
      if (controls.coverage) controls.coverage.value = normalized.coverage;
      if (controls.jpSize) controls.jpSize.value = String(normalized.jpSize);
      if (controls.furiganaScale) controls.furiganaScale.value = String(normalized.furiganaScale);
      if (controls.romajiSize) controls.romajiSize.value = String(normalized.romajiSize);
      if (controls.enSize) controls.enSize.value = String(normalized.enSize);
      if (controls.lineHeight) controls.lineHeight.value = normalized.lineHeight;
      if (controls.appearance) controls.appearance.value = normalized.appearance;
      if (controls.questionLayout) controls.questionLayout.value = normalized.questionLayout;
      if (controls.translation) controls.translation.value = normalized.translation;
      if (controls.audioPosition) controls.audioPosition.value = normalized.audioPosition;
      if (controls.grammarNote) controls.grammarNote.checked = normalized.grammarNote;
      if (controls.sourceLink) controls.sourceLink.checked = normalized.sourceLink;
      if (controls.updateExisting) controls.updateExisting.checked = normalized.updateExisting;
      if (controls.customTags) controls.customTags.value = normalized.customTags;
      if (includeMedia) {
        if (controls.screenshot) controls.screenshot.checked = true;
        if (controls.audio) controls.audio.checked = true;
      }
    }

    function clearHints() {
      hints = { furigana: false, romaji: false, translation: false };
    }

    function notifyFormChange() {
      if (controls.furigana && typeof Event === 'function') {
        controls.furigana.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }

    function isHintVisible(mode, hintKey) {
      return mode === 'always' || (mode !== 'off' && showingAnswer) || (mode === 'tap' && hints[hintKey]);
    }

    function renderAudioMarkup(audioEnabled, audioPosition) {
      if (!audioEnabled) return '';
      const copy = audioPosition === 'question'
        ? 'Plays on the question side when a recording is attached.'
        : 'Plays on the answer side when a recording is attached.';
      return `<div class="anki-pv-audio-wrap">` +
        `<button type="button" class="anki-pv-audio-btn" disabled>Sentence audio · sample unavailable</button>` +
        `<p class="anki-pv-audio-copy">${copy}</p>` +
        `</div>`;
    }

    function render() {
      const s = readSettings();
      const audioEnabled = controls.audio ? controls.audio.checked : true;
      const screenshotEnabled = controls.screenshot ? controls.screenshot.checked : true;

      if (controls.audioPosition) {
        controls.audioPosition.disabled = !audioEnabled;
      }

      const matched = api.detectAnkiCardPreset(s);
      for (const button of presetButtons) {
        button.setAttribute('aria-pressed', String(button.dataset.ankiPreset === matched));
      }
      if (presetCopy) {
        presetCopy.textContent = api.ANKI_CARD_PRESET_DESCRIPTIONS[matched] || api.ANKI_CARD_PRESET_DESCRIPTIONS.custom;
      }

      const outJp = field('anki-card-jp-size-out');
      const outFuri = field('anki-card-furi-scale-out');
      const outRomaji = field('anki-card-romaji-size-out');
      const outEn = field('anki-card-en-size-out');
      if (outJp) outJp.textContent = `${s.jpSize} px`;
      if (outFuri) outFuri.textContent = `${s.furiganaScale}%`;
      if (outRomaji) outRomaji.textContent = `${s.romajiSize} px`;
      if (outEn) outEn.textContent = `${s.enSize} px`;

      previewEl.dataset.cardTheme = s.appearance;
      previewEl.style.setProperty('--anki-jp-size', `${s.jpSize}px`);
      previewEl.style.setProperty('--anki-furi-size', `${(s.furiganaScale / 100).toFixed(2)}em`);
      previewEl.style.setProperty('--anki-romaji-size', `${s.romajiSize}px`);
      previewEl.style.setProperty('--anki-en-size', `${s.enSize}px`);
      previewEl.style.setProperty('--anki-jp-lh', String(api.LINE_HEIGHT_VALUES[s.lineHeight] || 2.2));
      previewEl.setAttribute('aria-label', `Example ${showingAnswer ? 'answer' : 'question'} side`);

      const showFuri = isHintVisible(s.furigana, 'furigana');
      const showRomaji = isHintVisible(s.romaji, 'romaji');
      const useSentence = s.questionLayout === 'sentence';

      const active = document.activeElement;
      let restoreFocusSelector = '';
      if (active && previewEl.contains?.(active)) {
        const hintKey = active.dataset?.pvHint;
        if (hintKey && ['furigana', 'romaji', 'translation'].includes(hintKey)) {
          restoreFocusSelector = `[data-pv-hint="${hintKey}"]`;
        } else if (active.dataset?.pvSource) {
          restoreFocusSelector = '[data-pv-source="true"]';
        }
      }

      if (!showingAnswer) {
        const jpMarkup = useSentence
          ? api.buildSentenceJapaneseHtml(SAMPLE_CARD.sentence, SAMPLE_CARD.word, SAMPLE_TOKENS, { showFurigana: showFuri, coverage: s.coverage })
          : `<mark>${api.buildTokenRubyHtml(SAMPLE_CARD.word, SAMPLE_CARD.reading, showFuri)}</mark>`;
        const romaMarkup = showRomaji
          ? api.buildCardRomajiHtml(useSentence ? SAMPLE_CARD.sentence : '', SAMPLE_CARD.word, SAMPLE_CARD.romaji, {
              coverage: useSentence ? s.coverage : 'word',
              romajiTokens: SAMPLE_ROMAJI_TOKENS
            })
          : '';
        const hintButtons = [
          s.furigana === 'tap' ? `<button type="button" class="anki-pv-hint-btn" data-pv-hint="furigana" aria-pressed="${String(hints.furigana)}">${hints.furigana ? 'Hide furigana' : 'Show furigana'}</button>` : '',
          s.romaji === 'tap' ? `<button type="button" class="anki-pv-hint-btn" data-pv-hint="romaji" aria-pressed="${String(hints.romaji)}">${hints.romaji ? 'Hide romaji' : 'Show romaji'}</button>` : ''
        ].filter(Boolean).join('');

        previewEl.innerHTML = `<div class="anki-pv-question">` +
          `<p class="anki-pv-prompt">${useSentence ? 'What does the highlighted word mean here?' : 'What does this word mean?'}</p>` +
          `<p class="anki-pv-jp" lang="ja">${jpMarkup}</p>` +
          (romaMarkup ? `<p class="anki-pv-romaji" lang="ja-Latn">${romaMarkup}</p>` : '') +
          (hintButtons ? `<div class="anki-pv-hints">${hintButtons}</div>` : '') +
          (s.audioPosition === 'question' ? renderAudioMarkup(audioEnabled, s.audioPosition) : '') +
          `</div>`;
      } else {
        const headword = api.buildTokenRubyHtml(SAMPLE_CARD.word, SAMPLE_CARD.reading, showFuri);
        const readingParts = [
          s.furigana !== 'off' ? SAMPLE_CARD.reading : '',
          s.romaji !== 'off' ? SAMPLE_CARD.romaji : ''
        ].filter(Boolean);
        const sentJp = api.buildSentenceJapaneseHtml(SAMPLE_CARD.sentence, SAMPLE_CARD.word, SAMPLE_TOKENS, {
          showFurigana: showFuri,
          coverage: s.coverage
        });
        const sentRoma = showRomaji
          ? api.buildCardRomajiHtml(SAMPLE_CARD.sentence, SAMPLE_CARD.word, SAMPLE_CARD.romaji, {
              coverage: s.coverage,
              romajiTokens: SAMPLE_ROMAJI_TOKENS
            })
          : '';
        const translationMarkup = s.translation === 'off'
          ? ''
          : s.translation === 'answer'
            ? `<p class="anki-pv-translation" lang="en">${api.escapeHtmlText(SAMPLE_CARD.sentence_en)}</p>`
            : `<div class="anki-pv-hints"><button type="button" class="anki-pv-hint-btn" data-pv-hint="translation" aria-pressed="${String(hints.translation)}">${hints.translation ? 'Hide English sentence' : 'Show English sentence'}</button></div>` +
              (hints.translation ? `<p class="anki-pv-translation" lang="en">${api.escapeHtmlText(SAMPLE_CARD.sentence_en)}</p>` : '');

        previewEl.innerHTML =
          `<p class="anki-pv-jp anki-pv-headword" lang="ja">${headword}</p>` +
          (readingParts.length ? `<p class="anki-pv-reading-line">${readingParts.join(' · ')}</p>` : '') +
          `<p class="anki-pv-meaning">${api.escapeHtmlText(SAMPLE_CARD.meaning)}</p>` +
          `<div class="anki-pv-context">` +
            `<p class="anki-pv-jp" lang="ja">${sentJp}</p>` +
            (sentRoma ? `<p class="anki-pv-romaji" lang="ja-Latn">${sentRoma}</p>` : '') +
            translationMarkup +
          `</div>` +
          (s.audioPosition === 'answer' ? renderAudioMarkup(audioEnabled, s.audioPosition) : '') +
          (s.grammarNote ? `<details class="anki-pv-detail"><summary>Short grammar note</summary><p>${api.escapeHtmlText(SAMPLE_CARD.grammar_note)}</p></details>` : '') +
          (screenshotEnabled ? `<details class="anki-pv-detail"><summary>Scene image · optional</summary><p>A captured video frame appears here when available. This preview uses example text.</p></details>` : '') +
          (s.sourceLink ? `<button type="button" class="anki-pv-source-btn" data-pv-source="true">Original video · ${SAMPLE_CARD.timestamp_label} ↗</button>` : '');
      }

      if (restoreFocusSelector) {
        previewEl.querySelector?.(restoreFocusSelector)?.focus?.({ preventScroll: true });
      }

      if (flipBtn) {
        flipBtn.textContent = showingAnswer ? 'Show question' : 'Show answer';
        flipBtn.setAttribute('aria-pressed', String(showingAnswer));
      }
      if (previewStatus) {
        previewStatus.textContent = showingAnswer
          ? 'Answer side · meaning and reading support'
          : (showFuri || showRomaji)
            ? 'Question side · pronunciation support enabled'
            : 'Question side · pronunciation help hidden';
      }
    }

    for (const button of presetButtons) {
      button.addEventListener('click', () => {
        const key = button.dataset.ankiPreset;
        const preset = api.ANKI_CARD_PRESETS[key];
        if (!preset) return;
        writeSettings({ ...readSettings(), ...preset });
        clearHints();
        render();
        notifyFormChange();
      });
    }

    for (const [key, control] of Object.entries(controls)) {
      if (!control) continue;
      const evt = ['jpSize', 'furiganaScale', 'romajiSize', 'enSize', 'customTags'].includes(key) ? 'input' : 'change';
      control.addEventListener(evt, () => {
        clearHints();
        render();
      });
      if (evt === 'input') {
        control.addEventListener('change', () => {
          clearHints();
          render();
        });
      }
    }

    flipBtn?.addEventListener('click', () => {
      showingAnswer = !showingAnswer;
      clearHints();
      render();
    });

    previewEl.addEventListener('click', event => {
      const btn = event.target?.closest?.('button');
      if (!btn) return;
      if (btn.dataset.pvHint) {
        const key = btn.dataset.pvHint;
        hints[key] = !hints[key];
        render();
      } else if (btn.dataset.pvSource && previewStatus) {
        previewStatus.textContent = `On a saved card, this opens the original video at ${SAMPLE_CARD.timestamp_label}.`;
      }
    });

    resetBtn?.addEventListener('click', () => {
      writeSettings(api.DEFAULT_ANKI_CARD_SETTINGS, true);
      showingAnswer = false;
      clearHints();
      render();
      notifyFormChange();
    });

    render();
    return {
      syncFromForm() {
        clearHints();
        render();
      },
      render,
      readSettings
    };
  }

  let controller = null;
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('DOMContentLoaded', () => {
      controller = mountAnkiCardSettings({ document });
    });
  }

  root.LinguaPlayAnkiCardSettings = {
    mount: mountAnkiCardSettings,
    syncFromForm() {
      controller?.syncFromForm();
    }
  };
})(globalThis);
