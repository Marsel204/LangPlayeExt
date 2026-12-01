// Vertical (9:16) text-only Japanese sentence explainer video engine.
// Renders animated typography, flagged Learning words, JLPT grammar arcs,
// vocabulary spotlights, and synthesized ambient audio directly on Canvas 2D
// with zero source video or audio capture.
(function (root) {
  'use strict';

  const WIDTH = 720;
  const HEIGHT = 1280;
  const FPS = 30;
  const ASPECT_RATIO = 9 / 16;
  const FONT_JP = '"Noto Sans CJK JP", "Hiragino Sans", "Yu Gothic", "Meiryo", sans-serif';
  const FONT_UI = '"Onest", system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';

  const JLPT_ACCENT = Object.freeze({
    N5: { bg: 'rgba(16, 185, 129, 0.24)', border: 'rgba(52, 211, 153, 0.62)', text: '#6ee7b7' },
    N4: { bg: 'rgba(59, 130, 246, 0.24)', border: 'rgba(96, 165, 250, 0.62)', text: '#93c5fd' },
    N3: { bg: 'rgba(139, 92, 246, 0.26)', border: 'rgba(196, 181, 253, 0.62)', text: '#ddd6fe' },
    N2: { bg: 'rgba(245, 158, 11, 0.24)', border: 'rgba(251, 191, 36, 0.62)', text: '#fde68a' },
    N1: { bg: 'rgba(244, 63, 94, 0.24)', border: 'rgba(251, 113, 133, 0.62)', text: '#fda4af' },
  });

  const PUNCT_RE = /^[\s\u3000、。！？「」『』（）()【】・…―—,.!?~〜「」]+$/;
  const PARTICLE_RE = /^(は|が|を|に|へ|で|と|も|の|や|か|よ|ね|な|わ|ぞ|さ|から|まで|より|けど|けれど|のに|ので|って)$/;

  function clamp(v, min = 0, max = 1) {
    return Math.max(min, Math.min(max, v));
  }
  function lerp(a, b, t) {
    return a + (b - a) * t;
  }
  function easeOutCubic(x) {
    const t = clamp(x);
    return 1 - Math.pow(1 - t, 3);
  }
  function easeInOutCubic(x) {
    const t = clamp(x);
    return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  }
  function easeOutBack(x) {
    const c1 = 1.45;
    const c3 = c1 + 1;
    const t = clamp(x);
    return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
  }

  function cleanText(value) {
    return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  }

  function truncate(text, maxLen) {
    const s = cleanText(text);
    if (!s || s.length <= maxLen) return s;
    return s.slice(0, Math.max(1, maxLen - 1)).trimEnd() + '…';
  }

  function trimToSentenceBoundary(text, maxLen) {
    const s = cleanText(text);
    if (!s || s.length <= maxLen) return s;
    const slice = s.slice(0, maxLen + 1);
    const minCut = Math.floor(maxLen * 0.45);
    let best = -1;
    for (let i = slice.length - 1; i >= minCut; i--) {
      const ch = slice[i];
      if ((ch === '.' || ch === '!' || ch === '?') && (i + 1 >= slice.length || /\s/.test(slice[i + 1]))) {
        best = i + 1;
        break;
      }
      if (ch === '。' || ch === '！' || ch === '？') {
        best = i + 1;
        break;
      }
    }
    if (best > 0) return slice.slice(0, best).trim();
    const lastSpace = slice.lastIndexOf(' ', maxLen - 1);
    if (lastSpace >= minCut) return slice.slice(0, lastSpace).trimEnd() + '…';
    return truncate(s, maxLen);
  }

  function stripMarkdownForExplainer(raw) {
    if (typeof raw !== 'string') return { paragraphs: [], plainText: '' };
    const lines = raw.replace(/\r\n?/g, '\n').split('\n');
    const paragraphs = [];
    for (const rawLine of lines) {
      let line = rawLine.trim();
      if (!line) continue;
      // Drop Markdown horizontal rules (---, ***, ___) and table separator rows like | --- | --- |
      if (/^([-*_])(?:\s*\1){2,}$/.test(line)) continue;
      if (/^\|?[\s:-]+\|[\s|:-]*$/.test(line)) continue;
      // Convert table rows into readable key/value text
      if (line.startsWith('|') && line.endsWith('|')) {
        const cells = line.slice(1, -1).split('|').map(c => c.trim()).filter(Boolean);
        line = cells.join(': ');
      }
      // Strip headings, blockquotes, and normalize list bullets
      line = line.replace(/^#{1,6}\s+/, '').replace(/^>\s?/, '');
      const isBullet = /^[-*•]\s+/.test(line);
      if (isBullet) line = line.replace(/^[-*•]\s+/, '');
      // Remove inline Markdown syntax without disturbing plain underscores inside words
      line = line
        .replace(/\[([^\]]+)\]\((?:https?:\/\/|\/)[^)]+\)/g, '$1')
        .replace(/`([^`]+)`/g, '$1')
        .replace(/\*\*([^*]+)\*\*/g, '$1')
        .replace(/__([^_]+)__/g, '$1')
        .replace(/(^|[\s(「『"'])\*([^*\n]+)\*(?=$|[\s).,!?:;」』"'])/g, '$1$2')
        .replace(/\s+/g, ' ')
        .trim();
      if (!line) continue;
      paragraphs.push(isBullet ? `• ${line}` : line);
    }

    const spokenParts = paragraphs.map(p => {
      const bare = p.replace(/^•\s*/, '').trim();
      if (!bare) return '';
      return /[.!?。！？]$/.test(bare) ? bare : `${bare}.`;
    }).filter(Boolean);

    return {
      paragraphs,
      plainText: cleanText(spokenParts.join(' ')),
    };
  }

  const ENGLISH_ROMAJI_STOPWORDS = new Set([
    'are', 'and', 'but', 'can', 'for', 'has', 'her', 'his', 'how', 'its', 'may',
    'not', 'now', 'one', 'our', 'out', 'she', 'the', 'too', 'two', 'use', 'was',
    'way', 'who', 'why', 'you', 'all', 'any', 'did', 'had', 'let', 'man', 'men',
    'new', 'old', 'own', 'say', 'see', 'try', 'yes', 'yet', 'ago', 'end', 'far',
    'get', 'got', 'hit', 'key', 'lot', 'put', 'ran', 'run', 'set', 'ten', 'top',
    'make', 'made', 'more', 'most', 'much', 'must', 'name', 'near', 'need',
    'same', 'some', 'take', 'tell', 'than', 'that', 'them', 'then', 'they',
    'this', 'time', 'tone', 'very', 'want', 'well', 'were', 'what', 'when',
    'will', 'with', 'word', 'work', 'here', 'form', 'used', 'mean', 'case',
    'part', 'verb', 'noun', 'line', 'only', 'also', 'into', 'from', 'have',
    'like', 'just', 'over', 'such', 'your', 'about', 'after', 'could', 'sense',
  ]);

  function escapeRegExp(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function matchTokensInText(tokens, text) {
    if (!text) return [];
    const matched = [];
    for (const tok of tokens) {
      if (tok.isPunct) continue;
      const surface = tok.surface;
      const base = tok.baseForm;
      let hit = false;
      if (surface.length >= 2 && text.includes(surface)) {
        hit = true;
      } else if (base && base.length >= 2 && text.includes(base)) {
        hit = true;
      } else if (surface.length === 1) {
        if (/[\u4e00-\u9fff]/.test(surface) && text.includes(surface)) {
          hit = true;
        } else {
          // Single kana particle/token: match when bounded by spaces, punctuation, quotes, or Latin text
          const boundaryRe = new RegExp(`(?:^|[^\\u3040-\\u30ff\\u3400-\\u9fff])${escapeRegExp(surface)}(?:$|[^\\u3040-\\u30ff\\u3400-\\u9fff])`);
          if (boundaryRe.test(text)) hit = true;
        }
      }
      if (!hit && tok.romaji && tok.romaji.length >= 3) {
        const lowerRomaji = tok.romaji.toLowerCase();
        if (!ENGLISH_ROMAJI_STOPWORDS.has(lowerRomaji)) {
          const romajiRe = new RegExp(`\\b${escapeRegExp(lowerRomaji)}\\b`, 'i');
          if (romajiRe.test(text)) hit = true;
        }
      }
      if (hit) matched.push(tok.index);
    }
    return matched;
  }

  function findQaHighlightTokenIndices(tokens, sentence, question, answer) {
    const contentTokens = tokens.filter(t => !t.isPunct);
    if (!contentTokens.length) return [];
    const stripSentence = (txt) => (sentence && sentence.length >= 4 ? txt.split(sentence).join(' ') : txt);
    const qHits = matchTokensInText(tokens, stripSentence(question));
    if (qHits.length > 0 && qHits.length <= Math.max(2, Math.ceil(contentTokens.length * 0.65))) {
      return qHits;
    }
    const aHits = matchTokensInText(tokens, stripSentence(answer));
    if (aHits.length > 0 && aHits.length <= Math.max(2, Math.ceil(contentTokens.length * 0.65))) {
      return aHits;
    }
    return [];
  }

  function normalizeQaItems(rawInput, tokens, sentence) {
    if (!Array.isArray(rawInput) || !rawInput.length) return [];
    const pairs = [];
    for (const item of rawInput) {
      if (!item || typeof item !== 'object') continue;
      const q = cleanText(item.question);
      const a = typeof item.answer === 'string' ? item.answer.trim() : '';
      const pending = Boolean(item.pending && !a);
      if (!q || (!a && !pending)) continue;
      pairs.push({ question: q, answer: a, pending });
    }

    // Keep the most recent 3 Q&A exchanges so the newest question is always covered
    const recent = pairs.slice(-3);
    return recent.map(item => {
      const cleanedAnswer = item.pending ? { paragraphs: [], plainText: '' } : stripMarkdownForExplainer(item.answer);
      const plainAnswer = cleanedAnswer.plainText;
      const pending = item.pending || !plainAnswer;
      const questionDisplay = truncate(item.question, 140);
      return {
        question: questionDisplay,
        rawQuestion: item.question,
        answer: truncate(plainAnswer, 420),
        answerParagraphs: cleanedAnswer.paragraphs.slice(0, 6),
        ttsAnswer: trimToSentenceBoundary(plainAnswer, 260),
        pending,
        highlightTokenIndices: findQaHighlightTokenIndices(tokens, sentence, item.question, plainAnswer),
      };
    });
  }

  function normalizeTokens(sentence, rawTokens, aiWordMap, selectedWord) {
    const text = cleanText(sentence);
    const list = Array.isArray(rawTokens) && rawTokens.length
      ? rawTokens
      : (text ? [{ surface: text, reading: '', furigana: '', romaji: '', baseForm: text, start: 0, end: text.length }] : []);

    let cursor = 0;
    const result = [];
    for (let i = 0; i < list.length; i++) {
      const raw = list[i] || {};
      const surface = typeof raw.surface === 'string' ? raw.surface : (typeof raw.word === 'string' ? raw.word : '');
      if (!surface) continue;
      let start = Number.isInteger(raw.start) ? raw.start : text.indexOf(surface, cursor);
      if (start < 0) start = cursor;
      const end = Number.isInteger(raw.end) && raw.end > start ? raw.end : start + surface.length;
      cursor = Math.max(cursor, end);

      const baseForm = cleanText(raw.baseForm) || surface;
      const aiWord = aiWordMap.get(surface) || aiWordMap.get(baseForm) || null;
      const romaji = cleanText(raw.romaji) || cleanText(aiWord?.romaji);
      const furigana = cleanText(raw.furigana) || cleanText(raw.reading) || cleanText(aiWord?.reading);
      const meaning = cleanText(raw.meaning) || cleanText(aiWord?.meaning);
      const role = cleanText(raw.role) || cleanText(aiWord?.role);
      const status = raw.status === 'learning' || raw.status === 'known' ? raw.status : 'new';
      const isPunct = PUNCT_RE.test(surface);

      result.push({
        index: result.length,
        surface,
        baseForm,
        romaji,
        furigana,
        meaning,
        role,
        status,
        isFlagged: status === 'learning',
        isSelected: !isPunct && !!selectedWord && (surface === selectedWord || baseForm === selectedWord),
        isPunct,
        start,
        end,
      });
    }
    return result;
  }

  function tokenIndicesForSpans(tokens, spans) {
    if (!Array.isArray(spans) || !spans.length) return [];
    const indices = [];
    for (const tok of tokens) {
      for (const span of spans) {
        if (!span || !Number.isInteger(span.start) || !Number.isInteger(span.end)) continue;
        if (tok.start < span.end && tok.end > span.start) {
          indices.push(tok.index);
          break;
        }
      }
    }
    return indices;
  }

  function displayReading(surface, furigana, romaji, readingStyle) {
    if (readingStyle === 'furigana') {
      return furigana && furigana !== surface ? furigana : '';
    }
    return romaji || '';
  }

  function extractArcPair(tokens, sentence, match) {
    if (!match || !Array.isArray(match.spans) || match.spans.length < 2) return null;
    const first = match.spans[0];
    const last = match.spans[match.spans.length - 1];
    const fromTokens = tokens.filter(t => t.start < first.end && t.end > first.start);
    const toTokens = tokens.filter(t => t.start < last.end && t.end > last.start);
    if (!fromTokens.length || !toTokens.length) return null;

    const fromTok = fromTokens[0];
    const fullPartB = sentence.slice(last.start, last.end).trim();

    // Locate the exact character range of the target ending in `sentence`.
    // For split negative patterns whose span covers the whole predicate (e.g. 分からない),
    // isolate the trailing negative auxiliary (ない / なかった / ません / ずに) so the arc
    // and highlight box lock onto it regardless of whether the tokenizer kept it as one
    // token or split it into multiple tokens (e.g. 分 + から + ない).
    let endStart = last.start;
    let endEnd = last.end;
    if (/ない|ません|ず/.test(match.pattern || '') && fullPartB) {
      const negMatch = fullPartB.match(/(ませんでした|なかった|ません|ない|ずに|ず)$/);
      if (negMatch && negMatch.index > 0) {
        endStart = last.start + negMatch.index;
        endEnd = last.end;
      }
    }

    const toEndTok = toTokens.find(t => t.start < endEnd && t.end > endStart) || toTokens[toTokens.length - 1];
    if (!fromTok || !toEndTok || fromTok.index === toEndTok.index) return null;

    const toSubStart = Math.max(0, endStart - toEndTok.start);
    const toSubEnd = Math.min(toEndTok.surface.length, endEnd - toEndTok.start);
    const hasSubSlice = toSubStart > 0 && toSubEnd > toSubStart && toSubEnd <= toEndTok.surface.length;

    const fromSubStart = Math.max(0, first.start - fromTok.start);
    const fromSubEnd = Math.min(fromTok.surface.length, first.end - fromTok.start);
    const hasFromSlice = fromSubStart > 0 && fromSubEnd > fromSubStart && fromSubEnd <= fromTok.surface.length;

    const partA = sentence.slice(first.start, first.end).trim() || fromTok.surface;
    const partB = sentence.slice(endStart, endEnd).trim() || toEndTok.surface;
    return {
      fromTokenIdx: fromTok.index,
      toTokenIdx: toEndTok.index,
      fromTokenIndices: fromTokens.map(t => t.index),
      toTokenIndices: toTokens.map(t => t.index),
      fromSubStart: hasFromSlice ? fromSubStart : 0,
      fromSubEnd: hasFromSlice ? fromSubEnd : fromTok.surface.length,
      toSubStart: hasSubSlice ? toSubStart : 0,
      toSubEnd: hasSubSlice ? toSubEnd : toEndTok.surface.length,
      hasSubSlice,
      partA,
      partB,
      fullPartB: fullPartB || partB,
    };
  }

  function buildFormulaChips(match, arcPair) {
    if (!match) return [];
    const meaningShort = truncate(
      (match.meaning || '').split(/[;(]/)[0].trim().toUpperCase() || 'KEY PATTERN',
      18
    );
    if (arcPair) {
      return [
        { text: arcPair.partA, kind: 'primary' },
        { text: '+', kind: 'op' },
        { text: arcPair.partB.startsWith('〜') ? arcPair.partB : '〜' + arcPair.partB, kind: 'secondary' },
        { text: '=', kind: 'op' },
        { text: meaningShort, kind: 'result' },
      ];
    }
    const parts = (match.structure || match.pattern || '').split('+').map(s => s.trim()).filter(Boolean);
    if (parts.length >= 2) {
      return [
        { text: truncate(parts[0], 14), kind: 'primary' },
        { text: '+', kind: 'op' },
        { text: truncate(parts.slice(1).join(' + '), 16), kind: 'secondary' },
      ];
    }
    return [
      { text: truncate(match.pattern || match.matched || '', 16), kind: 'primary' },
      { text: '→', kind: 'op' },
      { text: meaningShort, kind: 'result' },
    ];
  }

  function selectVocabCards(tokens, primaryGrammar, aiPhrases, selectedWord) {
    const scored = [];
    const seen = new Set();

    for (const tok of tokens) {
      if (tok.isPunct) continue;
      const key = tok.baseForm || tok.surface;
      if (seen.has(key)) continue;

      let score = 0;
      if (tok.isFlagged) score += 100;
      if (tok.isSelected) score += 70;
      if (tok.meaning) score += 35;
      if (!PARTICLE_RE.test(tok.surface)) score += 25;
      if (/[\u4e00-\u9fff]/.test(tok.surface)) score += 15;
      if (tok.surface === 'を' && tok.index === tokens.length - 1) score += 28;

      // Skip tokens with neither meaning nor flagged/selected/special particle status
      const isTrailingObject = tok.surface === 'を' && tok.index === tokens.length - 1;
      if (!tok.meaning && !tok.isFlagged && !tok.isSelected && !isTrailingObject) continue;

      seen.add(key);
      let meaning = tok.meaning;
      let note = '';
      if (isTrailingObject && !meaning) {
        meaning = 'object marker (open ending)';
        note = 'Trailing を leaves the final verb poetic and implied.';
      } else if (isTrailingObject) {
        note = 'Trailing を leaves the final verb implied.';
      } else if (tok.isFlagged) {
        note = tok.role ? `Flagged Learning · ${tok.role}` : 'Flagged as a Learning word to remember';
      } else if (tok.role) {
        note = tok.role;
      } else if (tok.baseForm && tok.baseForm !== tok.surface) {
        note = `Dictionary form: ${tok.baseForm}`;
      } else {
        note = 'Key vocabulary in this sentence';
      }

      scored.push({
        score,
        order: tok.index,
        tokenIndices: [tok.index],
        surface: tok.surface,
        romaji: tok.romaji,
        furigana: tok.furigana,
        meaning: truncate(meaning || (tok.isFlagged ? 'Flagged Learning word' : 'Key word'), 42),
        note: truncate(note, 72),
        isFlagged: tok.isFlagged,
        isSelected: tok.isSelected,
      });
    }

    // Also blend AI phrase explanations when token meanings are sparse
    if (scored.length < 3 && Array.isArray(aiPhrases)) {
      for (const p of aiPhrases) {
        const phrase = cleanText(p?.phrase);
        const explanation = cleanText(p?.explanation);
        if (!phrase || !explanation || seen.has(phrase)) continue;
        const matchingIndices = tokens
          .filter(t => phrase.includes(t.surface) && !t.isPunct)
          .map(t => t.index);
        seen.add(phrase);
        scored.push({
          score: 40,
          order: matchingIndices[0] ?? 99,
          tokenIndices: matchingIndices,
          surface: truncate(phrase, 12),
          romaji: cleanText(p?.romaji),
          furigana: cleanText(p?.reading),
          meaning: truncate(explanation.split(/[.!?—]/)[0], 42),
          note: truncate(explanation, 76),
          isFlagged: false,
          isSelected: false,
        });
      }
    }

    // Fallback: pick top non-punctuation tokens so Scene 4 is never empty
    if (!scored.length) {
      for (const tok of tokens) {
        if (tok.isPunct) continue;
        scored.push({
          score: 10,
          order: tok.index,
          tokenIndices: [tok.index],
          surface: tok.surface,
          romaji: tok.romaji,
          furigana: tok.furigana,
          meaning: tok.surface === selectedWord ? 'Selected study word' : 'Sentence token',
          note: tok.baseForm !== tok.surface ? `Base: ${tok.baseForm}` : 'Listen & read in context',
          isFlagged: tok.isFlagged,
          isSelected: tok.isSelected,
        });
        if (scored.length >= 3) break;
      }
    }

    scored.sort((a, b) => b.score - a.score || a.order - b.order);
    return scored.slice(0, 3).sort((a, b) => a.order - b.order);
  }

  function buildExplainerScript(input = {}) {
    const sentence = cleanText(input.sentence);
    const readingStyle = input.readingStyle === 'furigana' ? 'furigana' : 'romaji';
    const ai = input.aiData && typeof input.aiData === 'object' ? (input.aiData.data || input.aiData) : null;
    const rawAiWords = ai?.word_by_word || ai?.sentence_breakdown;
    const aiWordList = Array.isArray(rawAiWords)
      ? rawAiWords.filter(w => w && typeof w === 'object' && !Array.isArray(w) && typeof w.word === 'string')
      : [];
    const aiWordMap = new Map();
    for (const w of aiWordList) {
      const key = cleanText(w?.word);
      if (key) aiWordMap.set(key, w);
    }
    const aiPhrases = Array.isArray(ai?.phrase_breakdown)
      ? ai.phrase_breakdown.slice(0, 12).filter(p => p && typeof p === 'object' && !Array.isArray(p) && cleanText(p.phrase) && cleanText(p.explanation))
      : [];
    const selectedWord = cleanText(input.selectedWord);
    const tokens = normalizeTokens(sentence, input.tokens, aiWordMap, selectedWord);

    const grammarMatches = Array.isArray(input.grammarMatches) ? input.grammarMatches.filter(Boolean) : [];
    const primaryGrammar = grammarMatches[0] || null;
    const flaggedTokens = tokens.filter(t => t.isFlagged);
    const selectedToken = tokens.find(t => t.isSelected) || flaggedTokens[0] || tokens.find(t => !t.isPunct) || tokens[0] || null;

    const translation = cleanText(
      (typeof ai?.sentence_translation === 'string' ? ai.sentence_translation : ai?.sentence_translation?.en)
      || input.translation
    );
    const meaningNote = cleanText(ai?.meaning_note);
    const arcPair = primaryGrammar ? extractArcPair(tokens, sentence, primaryGrammar) : null;
    const grammarTokenIndices = primaryGrammar ? tokenIndicesForSpans(tokens, primaryGrammar.spans) : [];

    // Header badges
    const badges = [{ label: '★ Sentence Explainer', kind: 'flag' }];
    if (primaryGrammar?.level) {
      badges.push({ label: `JLPT ${primaryGrammar.level}`, kind: 'jlpt', level: primaryGrammar.level });
    } else if (flaggedTokens.length) {
      badges.push({ label: 'Flagged Word', kind: 'learning' });
    } else {
      badges.push({ label: 'Study Clip', kind: 'learning' });
    }

    // Scene 2: Focus / Curiosity Hook
    let focus;
    if (primaryGrammar && arcPair && primaryGrammar.id === 'n4-shika-nai') {
      const negTokens = arcPair.toTokenIndices.map(idx => tokens[idx]).filter(Boolean);
      const negJp = arcPair.fullPartB || negTokens.map(t => t.surface).join('') || arcPair.partB;
      const joinedFurigana = negTokens.map(t => t.furigana || t.surface).join('');
      const joinedRomaji = negTokens.map(t => t.romaji).filter(Boolean).join('');
      const negMeaning = negTokens.length === 1 ? negTokens[0].meaning : '';
      focus = {
        eyebrow: 'WAIT A SECOND…',
        accent: 'coral',
        jp: negJp,
        reading: displayReading(negJp, joinedFurigana, joinedRomaji, readingStyle),
        literal: negMeaning ? truncate(negMeaning, 26) : 'negative verb form',
        sublabel: 'looks negative at first glance',
        question: 'Why does a negative verb turn into "ONLY" in this sentence?',
        highlightTokenIndices: arcPair.toTokenIndices,
      };
    } else if (flaggedTokens.length) {
      const fTok = flaggedTokens[0];
      focus = {
        eyebrow: 'FLAGGED LEARNING WORD',
        accent: 'blue',
        jp: fTok.surface,
        reading: displayReading(fTok.surface, fTok.furigana, fTok.romaji, readingStyle),
        literal: truncate(fTok.meaning || 'Word flagged to study', 32),
        sublabel: fTok.baseForm !== fTok.surface ? `base form: ${fTok.baseForm}` : 'spotlight in context',
        question: primaryGrammar
          ? `See how ${fTok.surface} works alongside ${primaryGrammar.level} ${primaryGrammar.pattern}.`
          : `Watch how ${fTok.surface} fits naturally into this sentence.`,
        highlightTokenIndices: flaggedTokens.map(t => t.index),
      };
    } else if (primaryGrammar) {
      const gToks = grammarTokenIndices.length ? grammarTokenIndices : (selectedToken ? [selectedToken.index] : []);
      focus = {
        eyebrow: 'KEY GRAMMAR SPOT',
        accent: 'coral',
        jp: primaryGrammar.matched || primaryGrammar.pattern,
        reading: readingStyle === 'romaji' ? (primaryGrammar.reading || '') : '',
        literal: truncate(primaryGrammar.meaning, 32),
        sublabel: `${primaryGrammar.level} pattern detected`,
        question: 'Look closely at how this pattern shapes the sentence meaning.',
        highlightTokenIndices: gToks,
      };
    } else {
      focus = {
        eyebrow: 'WORD SPOTLIGHT',
        accent: 'blue',
        jp: selectedToken ? selectedToken.surface : truncate(sentence, 10),
        reading: selectedToken ? displayReading(selectedToken.surface, selectedToken.furigana, selectedToken.romaji, readingStyle) : '',
        literal: truncate(selectedToken?.meaning || 'Selected expression', 32),
        sublabel: selectedToken && selectedToken.baseForm !== selectedToken.surface ? `base: ${selectedToken.baseForm}` : 'studied in context',
        question: 'Break this line down piece by piece to lock in the meaning.',
        highlightTokenIndices: selectedToken ? [selectedToken.index] : [],
      };
    }

    // Scene 3: Grammar / How It Works
    let grammar;
    if (primaryGrammar) {
      grammar = {
        kind: 'jlpt',
        eyebrow: arcPair ? 'SPLIT GRAMMAR PATTERN' : 'DETECTED GRAMMAR PATTERN',
        level: primaryGrammar.level || 'N4',
        pattern: primaryGrammar.pattern,
        reading: readingStyle === 'romaji' ? (primaryGrammar.reading || '') : '',
        meaning: truncate(primaryGrammar.meaning, 84),
        note: truncate(primaryGrammar.note || primaryGrammar.structure || '', 130),
        matched: primaryGrammar.matched || primaryGrammar.pattern,
        formulaChips: buildFormulaChips(primaryGrammar, arcPair),
        arcPair,
        highlightTokenIndices: grammarTokenIndices,
      };
    } else if (aiPhrases.length) {
      const phrases = aiPhrases.slice(0, 3).map(p => {
        const phrase = cleanText(p.phrase);
        return {
          phrase,
          reading: displayReading(phrase, cleanText(p.reading), cleanText(p.romaji), readingStyle),
          explanation: truncate(p.explanation, 86),
        };
      });
      grammar = {
        kind: 'ai_phrases',
        eyebrow: 'HOW THE SENTENCE WORKS',
        title: 'Phrase-by-phrase structure',
        phrases,
        arcPair: null,
        highlightTokenIndices: selectedToken ? [selectedToken.index] : [],
      };
    } else {
      grammar = {
        kind: 'word_focus',
        eyebrow: 'SENTENCE STRUCTURE',
        title: selectedToken ? selectedToken.surface : 'Line breakdown',
        reading: selectedToken ? displayReading(selectedToken.surface, selectedToken.furigana, selectedToken.romaji, readingStyle) : '',
        meaning: truncate(selectedToken?.meaning || translation || 'Study each word in order.', 110),
        note: truncate(meaningNote || 'Tip: Run "Explain this sentence" for a deeper AI phrase breakdown.', 110),
        arcPair: null,
        highlightTokenIndices: selectedToken ? [selectedToken.index] : [],
      };
    }

    // Scene 4: Vocabulary Spotlight Cards
    const vocab = selectVocabCards(tokens, primaryGrammar, aiPhrases, selectedWord);

    // Optional Scene 5: Sensei Q&A (from "Ask about this sentence")
    const qa = normalizeQaItems(input.qaItems, tokens, sentence);
    const qaBaseDurations = qa.map(item => (
      item.pending
        ? 4.2
        : Number(clamp(2.4 + (item.question.length + Math.min(260, item.answer.length)) * 0.02, 4.6, 7.6).toFixed(2))
    ));

    // Final Scene: Natural Meaning & Takeaway
    const takeaway = truncate(
      cleanText(ai?.main_takeaway)
      || (primaryGrammar ? `${primaryGrammar.pattern} = ${primaryGrammar.meaning.split(';')[0]}` : '')
      || (flaggedTokens.length ? `Remember ${flaggedTokens[0].surface}${flaggedTokens[0].meaning ? ' — ' + flaggedTokens[0].meaning : ''}` : '')
      || 'Read the full sentence smoothly once more.',
      64
    );

    const finale = {
      translation: truncate(translation || 'Read the complete Japanese sentence in context.', 110),
      meaningNote: truncate(meaningNote, 84),
      takeaway,
    };

    // Scene timeline (~18.5s base, expanded cleanly when Q&A items are present)
    const vocabDur = Math.max(3.6, vocab.length * 1.75);
    const s0Start = 0.0;
    const s0End = 3.1;
    const s1Start = s0End;
    const s1End = s1Start + 3.4;
    const s2Start = s1End;
    const s2End = s2Start + 4.8;
    const s3Start = s2End;
    const s3End = s3Start + vocabDur;

    const scenes = [
      { id: 'hook', label: 'Listen', start: s0Start, end: s0End },
      { id: 'focus', label: 'Spotlight', start: s1Start, end: s1End },
      { id: 'grammar', label: 'Grammar', start: s2Start, end: s2End },
      { id: 'vocab', label: 'Words', start: s3Start, end: s3End },
    ];

    let qaStart = s3End;
    let qaEnd = s3End;
    if (qa.length) {
      const qaDur = qaBaseDurations.reduce((sum, d) => sum + d, 0);
      qaStart = s3End;
      qaEnd = Number((qaStart + qaDur).toFixed(2));
      scenes.push({ id: 'qa', label: 'Q&A', start: qaStart, end: qaEnd });
    }

    const recapStart = qaEnd;
    const recapEnd = Number((recapStart + 3.8).toFixed(2));
    scenes.push({ id: 'recap', label: 'Meaning', start: recapStart, end: recapEnd });

    const chimes = [
      [0.20, 659.25, 0.075],
      [0.34, 880.00, 0.055],
      [s1Start + 0.08, 587.33, 0.065],
      [s2Start + 0.08, 659.25, 0.075],
      [s2Start + 0.28, 987.77, 0.065],
      [s2Start + 0.46, 1318.51, 0.05],
    ];
    for (let i = 0; i < vocab.length; i++) {
      const beatT = s3Start + (i * vocabDur) / Math.max(1, vocab.length);
      chimes.push([beatT + 0.08, [739.99, 880.0, 987.77][i % 3], 0.055]);
    }
    if (qa.length) {
      let qaCursor = qaStart;
      for (let i = 0; i < qa.length; i++) {
        chimes.push([qaCursor + 0.08, 659.25, 0.065]);
        chimes.push([qaCursor + 0.22, 987.77, 0.055]);
        qaCursor += qaBaseDurations[i];
      }
    }
    chimes.push(
      [recapStart + 0.10, 659.25, 0.065],
      [recapStart + 0.24, 880.00, 0.065],
      [recapStart + 0.38, 1108.73, 0.055]
    );

    const footerRight = primaryGrammar
      ? `${primaryGrammar.level} · ${primaryGrammar.pattern}`
      : (flaggedTokens.length ? `★ ${flaggedTokens[0].surface}` : 'LangPlay Study');

    return {
      width: WIDTH,
      height: HEIGHT,
      fps: FPS,
      aspectRatio: ASPECT_RATIO,
      duration: Number(recapEnd.toFixed(2)),
      readingStyle,
      sentence,
      badges,
      tokens,
      focus,
      grammar,
      vocab,
      qa,
      qaBaseDurations,
      finale,
      scenes,
      chimes,
      footerRight,
    };
  }

  // ── Canvas Drawing Helpers ──────────────────────────────────────────────

  function roundRectPath(ctx, x, y, w, h, r) {
    const radius = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.arcTo(x + w, y, x + w, y + h, radius);
    ctx.arcTo(x + w, y + h, x, y + h, radius);
    ctx.arcTo(x, y + h, x, y, radius);
    ctx.arcTo(x, y, x + w, y, radius);
    ctx.closePath();
  }

  function fillStrokeRoundRect(ctx, x, y, w, h, r, fill, stroke, lineWidth = 1) {
    roundRectPath(ctx, x, y, w, h, r);
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fill();
    }
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = lineWidth;
      ctx.stroke();
    }
  }

  function wrapCanvasText(ctx, text, maxWidth, maxLines = 4) {
    const s = cleanText(text);
    if (!s) return [];
    const lines = [];
    // Split keeping spaces so English wraps on words while CJK wraps cleanly on characters
    const units = s.match(/[^\s\u3040-\u30ff\u3400-\u9fff\uff00-\uffef]+|\s+|[\u3040-\u30ff\u3400-\u9fff\uff00-\uffef]/g) || [s];
    let current = '';
    for (let i = 0; i < units.length; i++) {
      const unit = units[i];
      if (!current && /^\s+$/.test(unit)) continue;
      const test = current + unit;
      if (ctx.measureText(test).width <= maxWidth || !current) {
        current = test;
      } else if (lines.length < maxLines - 1) {
        lines.push(current.trimEnd());
        current = /^\s+$/.test(unit) ? '' : unit;
      } else {
        // Final line reached and remaining text overflows: append ellipsis within maxWidth
        let last = current.trimEnd();
        while (last.length > 1 && ctx.measureText(last + '…').width > maxWidth) {
          last = last.slice(0, -1).trimEnd();
        }
        lines.push(last + '…');
        return lines;
      }
    }
    if (current.trimEnd()) {
      let last = current.trimEnd();
      if (ctx.measureText(last).width > maxWidth) {
        while (last.length > 1 && ctx.measureText(last + '…').width > maxWidth) {
          last = last.slice(0, -1).trimEnd();
        }
        last += '…';
      }
      lines.push(last);
    }
    return lines.slice(0, maxLines);
  }

  function tokenReadingText(tok, readingStyle) {
    if (!tok || tok.isPunct) return '';
    if (readingStyle === 'furigana') {
      // Show furigana only when different from surface (e.g. kanji words) or fall back cleanly
      if (tok.furigana && tok.furigana !== tok.surface) return tok.furigana;
      return '';
    }
    return tok.romaji || '';
  }

  function layoutSentenceLines(ctx, script, boxWidth) {
    const tokens = script.tokens;
    const totalChars = tokens.reduce((acc, t) => acc + t.surface.length, 0);
    const jpSize = totalChars <= 10 ? 44 : totalChars <= 16 ? 40 : totalChars <= 24 ? 34 : 29;
    const readingSize = Math.max(13, Math.round(jpSize * 0.39));
    const padX = jpSize >= 38 ? 9 : 7;
    const gapX = jpSize >= 38 ? 8 : 6;
    const maxLineW = boxWidth - 40;

    const measured = tokens.map(tok => {
      ctx.font = `700 ${jpSize}px ${FONT_JP}`;
      const jpW = ctx.measureText(tok.surface).width;
      const readingText = tokenReadingText(tok, script.readingStyle);
      ctx.font = `600 ${readingSize}px ${FONT_UI}`;
      const readW = readingText ? ctx.measureText(readingText).width : 0;
      const contentW = Math.max(jpW, readW);
      return {
        tok,
        readingText,
        jpW,
        readW,
        boxW: contentW + padX * 2,
        boxH: readingSize + 10 + jpSize + 16,
      };
    });

    // Greedy pack into lines, keeping split-arc pair tokens together when possible
    const lines = [];
    let currentLine = [];
    let currentW = 0;

    for (const item of measured) {
      const nextW = currentLine.length ? currentW + gapX + item.boxW : item.boxW;
      if (currentLine.length && nextW > maxLineW) {
        lines.push({ items: currentLine, width: currentW });
        currentLine = [item];
        currentW = item.boxW;
      } else {
        currentLine.push(item);
        currentW = nextW;
      }
    }
    if (currentLine.length) lines.push({ items: currentLine, width: currentW });

    // Balance 2-line split so line 2 isn't a lone 1-char orphan when comfortable
    if (lines.length === 2 && lines[1].items.length === 1 && lines[0].items.length >= 4) {
      const moved = lines[0].items.pop();
      lines[1].items.unshift(moved);
      lines[0].width = lines[0].items.reduce((s, it, idx) => s + it.boxW + (idx ? gapX : 0), 0);
      lines[1].width = lines[1].items.reduce((s, it, idx) => s + it.boxW + (idx ? gapX : 0), 0);
    }

    const rowHeight = readingSize + jpSize + 28;
    const rowGap = 16;
    const totalH = lines.length * rowHeight + Math.max(0, lines.length - 1) * rowGap;
    return { lines, jpSize, readingSize, padX, gapX, rowHeight, rowGap, totalH };
  }

  function drawBackground(ctx, t) {
    // Deep studio radial gradient
    const bg = ctx.createRadialGradient(WIDTH * 0.5, HEIGHT * 0.18, 20, WIDTH * 0.5, HEIGHT * 0.42, HEIGHT * 0.85);
    bg.addColorStop(0, '#181c2c');
    bg.addColorStop(0.55, '#0d0f16');
    bg.addColorStop(1, '#080a0f');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, WIDTH, HEIGHT);

    // Three gentle drifting soft glow orbs
    const orbs = [
      { x: 110 + Math.sin(t * 0.35) * 28, y: 120 + Math.cos(t * 0.28) * 22, r: 300, color: 'rgba(124, 106, 239, 0.20)' },
      { x: 640 + Math.cos(t * 0.32) * 26, y: 920 + Math.sin(t * 0.25) * 28, r: 280, color: 'rgba(56, 189, 248, 0.16)' },
      { x: 70 + Math.sin(t * 0.42 + 1) * 22, y: 600 + Math.cos(t * 0.36) * 22, r: 240, color: 'rgba(244, 114, 182, 0.12)' },
    ];
    for (const orb of orbs) {
      const grad = ctx.createRadialGradient(orb.x, orb.y, 10, orb.x, orb.y, orb.r);
      grad.addColorStop(0, orb.color);
      grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = grad;
      ctx.fillRect(orb.x - orb.r, orb.y - orb.r, orb.r * 2, orb.r * 2);
    }

    // Subtle architectural dot grid
    ctx.fillStyle = 'rgba(255, 255, 255, 0.045)';
    for (let y = 84; y < HEIGHT - 84; y += 30) {
      for (let x = 42; x < WIDTH - 42; x += 30) {
        ctx.fillRect(x, y, 1.5, 1.5);
      }
    }
  }

  function drawHeaderAndProgress(ctx, script, t) {
    // 5-scene segmented progress bar
    const barY = 34;
    const padX = 36;
    const gap = 8;
    const count = script.scenes.length;
    const segW = (WIDTH - padX * 2 - gap * (count - 1)) / count;

    for (let i = 0; i < count; i++) {
      const sc = script.scenes[i];
      const x = padX + i * (segW + gap);
      fillStrokeRoundRect(ctx, x, barY, segW, 4.5, 3, 'rgba(255, 255, 255, 0.14)', null);
      const p = clamp((t - sc.start) / Math.max(0.01, sc.end - sc.start));
      if (p > 0) {
        const grad = ctx.createLinearGradient(x, barY, x + segW, barY);
        grad.addColorStop(0, '#c4b5fd');
        grad.addColorStop(1, '#60a5fa');
        fillStrokeRoundRect(ctx, x, barY, Math.max(4, segW * p), 4.5, 3, grad, null);
      }
    }

    // Header pills + LangPlay brand
    const headP = easeOutCubic(t / 0.42);
    ctx.save();
    ctx.globalAlpha = headP;
    ctx.translate(0, lerp(-12, 0, headP));

    let curX = padX;
    const pillY = 58;
    const pillH = 34;
    ctx.font = `700 13px ${FONT_UI}`;
    for (const badge of script.badges) {
      const label = badge.label.toUpperCase();
      const tw = ctx.measureText(label).width;
      const pw = tw + 28;
      let colors = { bg: 'rgba(196, 181, 253, 0.14)', border: 'rgba(196, 181, 253, 0.36)', text: '#ddd6fe' };
      if (badge.kind === 'jlpt' && JLPT_ACCENT[badge.level]) {
        colors = JLPT_ACCENT[badge.level];
      } else if (badge.kind === 'learning') {
        colors = { bg: 'rgba(59, 130, 246, 0.22)', border: 'rgba(96, 165, 250, 0.52)', text: '#93c5fd' };
      }
      fillStrokeRoundRect(ctx, curX, pillY, pw, pillH, 17, colors.bg, colors.border, 1.2);
      ctx.fillStyle = colors.text;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, curX + pw / 2, pillY + pillH / 2 + 0.5);
      curX += pw + 10;
    }

    // Right brand mark
    ctx.font = `700 16px ${FONT_UI}`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    const brandText = 'LangPlay';
    const brandW = ctx.measureText(brandText).width;
    ctx.fillStyle = 'rgba(248, 250, 252, 0.78)';
    ctx.fillText(brandText, WIDTH - padX, pillY + pillH / 2 + 0.5);

    const dotX = WIDTH - padX - brandW - 14;
    const dotY = pillY + pillH / 2;
    ctx.save();
    ctx.shadowColor = 'rgba(196, 181, 253, 0.85)';
    ctx.shadowBlur = 12;
    ctx.fillStyle = '#c4b5fd';
    ctx.beginPath();
    ctx.arc(dotX, dotY, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    ctx.restore();
  }

  function drawFooter(ctx, script) {
    const y = HEIGHT - 42;
    ctx.save();
    ctx.font = `500 14px ${FONT_UI}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(148, 163, 184, 0.68)';
    ctx.fillText('Text-only explainer · Zero source footage', 36, y);

    const pillText = script.footerRight;
    ctx.font = `600 13px ${FONT_JP}`;
    const tw = ctx.measureText(pillText).width;
    const pw = tw + 26;
    const px = WIDTH - 36 - pw;
    fillStrokeRoundRect(ctx, px, y - 16, pw, 32, 16, 'rgba(255, 255, 255, 0.05)', 'rgba(255, 255, 255, 0.10)', 1);
    ctx.fillStyle = 'rgba(203, 213, 225, 0.78)';
    ctx.textAlign = 'center';
    ctx.fillText(pillText, px + pw / 2, y + 0.5);
    ctx.restore();
  }

  function getQaSlotBounds(script, sQa, idx) {
    if (!sQa || !Array.isArray(script.qa) || !script.qa.length) {
      return { start: 0, end: 0, answerStart: 0.45 };
    }
    if (Array.isArray(script.qaTimings) && script.qaTimings.length === script.qa.length) {
      const slot = script.qaTimings[idx] || script.qaTimings[0];
      return {
        start: slot.start,
        end: slot.end,
        answerStart: typeof slot.answerStart === 'number' ? slot.answerStart : (slot.start + 0.45),
      };
    }
    const baseDurs = Array.isArray(script.qaBaseDurations) && script.qaBaseDurations.length === script.qa.length
      ? script.qaBaseDurations
      : script.qa.map(() => 5.0);
    const totalWeight = baseDurs.reduce((sum, d) => sum + Math.max(0.5, d), 0) || 1;
    const totalDur = Math.max(0.1, sQa.end - sQa.start);
    let cursor = sQa.start;
    for (let i = 0; i < script.qa.length; i++) {
      const slotDur = (Math.max(0.5, baseDurs[i]) / totalWeight) * totalDur;
      const slotEnd = i === script.qa.length - 1 ? sQa.end : cursor + slotDur;
      if (i === idx) {
        return { start: cursor, end: slotEnd, answerStart: cursor + 0.48 };
      }
      cursor = slotEnd;
    }
    return { start: sQa.start, end: sQa.end, answerStart: sQa.start + 0.48 };
  }

  function renderExplainerFrame(ctx, script, timeSec) {
    if (!ctx || !script) return;
    const t = clamp(Number(timeSec) || 0, 0, script.duration);
    const findScene = (id, fallbackIdx) => script.scenes.find(sc => sc.id === id) || script.scenes[fallbackIdx] || null;
    const s0 = findScene('hook', 0);
    const s1 = findScene('focus', 1);
    const s2 = findScene('grammar', 2);
    const s3 = findScene('vocab', 3);
    const sQa = script.scenes.find(sc => sc.id === 'qa') || null;
    const s4 = script.scenes.find(sc => sc.id === 'recap') || script.scenes[script.scenes.length - 1];

    ctx.save();
    drawBackground(ctx, t);
    drawHeaderAndProgress(ctx, script, t);

    // Measure hero sentence layout
    const cardX = 32;
    const cardW = WIDTH - 64;
    const layout = layoutSentenceLines(ctx, script, cardW);
    const cardPadTop = 34;
    const cardPadBot = 28;
    const cardH = Math.max(176, layout.totalH + cardPadTop + cardPadBot);

    // Hero Y choreography across scenes
    const heroHookY = Math.round((HEIGHT - cardH) * 0.37);
    const heroUpY = 172;
    const heroFinaleY = 258;
    let heroY = heroHookY;
    if (t >= s1.start - 0.25 && t < s1.start + 0.45) {
      heroY = lerp(heroHookY, heroUpY, easeInOutCubic((t - (s1.start - 0.25)) / 0.70));
    } else if (t >= s1.start + 0.45 && t < s4.start - 0.25) {
      heroY = heroUpY;
    } else if (t >= s4.start - 0.25 && t < s4.start + 0.45) {
      heroY = lerp(heroUpY, heroFinaleY, easeInOutCubic((t - (s4.start - 0.25)) / 0.70));
    } else if (t >= s4.start + 0.45) {
      heroY = heroFinaleY;
    }

    const heroIntro = easeOutCubic(clamp((t - 0.06) / 0.46));

    // Determine active scene and token highlights for current time
    let activeScene = script.scenes[script.scenes.length - 1];
    for (let i = 0; i < script.scenes.length; i++) {
      if (t < script.scenes[i].end || i === script.scenes.length - 1) {
        activeScene = script.scenes[i];
        break;
      }
    }
    const activeMode = activeScene ? activeScene.id : 'recap';

    let sweepTokenIdx = -1;
    const hookNarration = Array.isArray(script.narration) ? script.narration.find(c => c.id === 'hook-sentence') : null;
    const recapNarration = Array.isArray(script.narration) ? script.narration.find(c => c.id === 'recap-sentence') : null;
    if (activeMode === 'hook' && script.tokens.length) {
      const sweepStart = hookNarration ? hookNarration.start : 0.35;
      const sweepEnd = hookNarration
        ? Math.min(s0.end - 0.12, hookNarration.start + Math.max(0.45, hookNarration.duration))
        : (s0.end - 0.2);
      const p = clamp((t - sweepStart) / Math.max(0.4, sweepEnd - sweepStart));
      if (t >= sweepStart && t <= sweepEnd) {
        sweepTokenIdx = Math.min(script.tokens.length - 1, Math.floor(p * script.tokens.length));
      }
    } else if (activeMode === 'recap' && script.tokens.length) {
      const sweepStart = recapNarration ? recapNarration.start : (s4.start + 0.35);
      const sweepEnd = recapNarration
        ? Math.min(s4.end - 0.2, recapNarration.start + Math.max(0.45, recapNarration.duration))
        : (s4.end - 0.85);
      const p = clamp((t - sweepStart) / Math.max(0.4, sweepEnd - sweepStart));
      if (t >= sweepStart && t <= sweepEnd) {
        sweepTokenIdx = Math.min(script.tokens.length - 1, Math.floor(p * script.tokens.length));
      }
    }

    let activeVocabIdx = 0;
    if (activeMode === 'vocab' && script.vocab.length) {
      if (Array.isArray(script.vocabTimings) && script.vocabTimings.length === script.vocab.length) {
        for (let i = 0; i < script.vocabTimings.length; i++) {
          if (t >= script.vocabTimings[i].start) activeVocabIdx = i;
        }
      } else {
        const rel = clamp((t - s3.start) / Math.max(0.1, s3.end - s3.start));
        activeVocabIdx = Math.min(script.vocab.length - 1, Math.floor(rel * script.vocab.length));
      }
    }

    let activeQaIdx = 0;
    if (activeMode === 'qa' && sQa && Array.isArray(script.qa) && script.qa.length) {
      for (let i = 0; i < script.qa.length; i++) {
        const bounds = getQaSlotBounds(script, sQa, i);
        if (t >= bounds.start) activeQaIdx = i;
      }
    }

    // Draw Hero Sentence Card
    ctx.save();
    ctx.globalAlpha = heroIntro;
    const scale = lerp(0.95, 1.0, heroIntro);
    ctx.translate(WIDTH / 2, heroY + cardH / 2);
    ctx.scale(scale, scale);
    ctx.translate(-WIDTH / 2, -(heroY + cardH / 2));

    // Card shadow + frosted glass fill
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.48)';
    ctx.shadowBlur = 44;
    ctx.shadowOffsetY = 18;
    fillStrokeRoundRect(ctx, cardX, heroY, cardW, cardH, 28, 'rgba(20, 23, 33, 0.78)', 'rgba(255, 255, 255, 0.12)', 1.2);
    ctx.restore();

    // Specular top hairline inside card
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cardX + 28, heroY + 1);
    ctx.lineTo(cardX + cardW - 28, heroY + 1);
    ctx.stroke();

    // Render sentence tokens & record coordinates for split grammar arc
    const tokenRects = new Map();
    const arcPair = script.grammar.arcPair;
    let arcFromCoord = null;
    let arcToCoord = null;

    let lineY = heroY + cardPadTop;
    for (const line of layout.lines) {
      let x = WIDTH / 2 - line.width / 2;
      for (const item of line.items) {
        const tok = item.tok;
        let alpha = 1;
        let boxFill = null;
        let boxStroke = null;
        let glowColor = null;
        let jpColor = '#f8fafc';
        let yOffset = 0;
        let tokScale = 1;
        let drawSubSlice = false;

        // Intro stagger during first 0.9s
        if (t < 0.95) {
          const stP = easeOutBack(clamp((t - 0.12 - tok.index * 0.06) / 0.38));
          alpha = clamp((t - 0.12 - tok.index * 0.06) / 0.24);
          yOffset = lerp(16, 0, stP);
        }

        if (activeMode === 'hook' || activeMode === 'recap') {
          if (tok.index === sweepTokenIdx) {
            boxFill = 'rgba(196, 181, 253, 0.18)';
            boxStroke = 'rgba(196, 181, 253, 0.48)';
            glowColor = 'rgba(196, 181, 253, 0.28)';
            yOffset -= 3;
            tokScale = 1.04;
          } else if (activeMode === 'recap' && t > s4.end - 0.85 && arcPair && (tok.index === arcPair.fromTokenIdx || tok.index === arcPair.toTokenIdx)) {
            if (tok.index === arcPair.fromTokenIdx) {
              boxFill = 'rgba(59, 130, 246, 0.24)';
              boxStroke = 'rgba(96, 165, 250, 0.78)';
            } else {
              drawSubSlice = arcPair.hasSubSlice;
              if (!drawSubSlice) {
                boxFill = 'rgba(59, 130, 246, 0.24)';
                boxStroke = 'rgba(96, 165, 250, 0.78)';
              }
            }
          }
        } else if (activeMode === 'focus') {
          const isHit = script.focus.highlightTokenIndices.includes(tok.index);
          if (isHit) {
            const isCoral = script.focus.accent === 'coral';
            boxFill = isCoral ? 'rgba(251, 113, 133, 0.20)' : 'rgba(59, 130, 246, 0.22)';
            boxStroke = isCoral ? 'rgba(251, 113, 133, 0.72)' : 'rgba(96, 165, 250, 0.78)';
            glowColor = isCoral ? 'rgba(251, 113, 133, 0.36)' : 'rgba(59, 130, 246, 0.36)';
            jpColor = isCoral ? '#ffe4e6' : '#dbeafe';
            yOffset -= 3;
            tokScale = 1.03 + 0.02 * Math.sin((t - s1.start) * 4.5);
          } else {
            alpha *= 0.30;
          }
        } else if (activeMode === 'grammar') {
          if (arcPair && tok.index === arcPair.fromTokenIdx) {
            boxFill = 'rgba(59, 130, 246, 0.24)';
            boxStroke = 'rgba(96, 165, 250, 0.82)';
            glowColor = 'rgba(59, 130, 246, 0.42)';
            jpColor = '#dbeafe';
            yOffset -= 3;
            tokScale = 1.03;
          } else if (arcPair && tok.index === arcPair.toTokenIdx) {
            yOffset -= 3;
            if (arcPair.hasSubSlice) {
              drawSubSlice = true;
            } else {
              boxFill = 'rgba(59, 130, 246, 0.24)';
              boxStroke = 'rgba(96, 165, 250, 0.82)';
              glowColor = 'rgba(59, 130, 246, 0.42)';
              jpColor = '#dbeafe';
            }
          } else if (arcPair && arcPair.toTokenIndices.includes(tok.index)) {
            // Keep stem tokens between しか and ない crisp & bright (e.g., 分 + から before ない)
            yOffset -= 2;
          } else if (script.grammar.highlightTokenIndices.includes(tok.index)) {
            boxFill = 'rgba(59, 130, 246, 0.22)';
            boxStroke = 'rgba(96, 165, 250, 0.74)';
            glowColor = 'rgba(59, 130, 246, 0.34)';
            jpColor = '#dbeafe';
            yOffset -= 2;
          } else {
            alpha *= 0.30;
          }
        } else if (activeMode === 'vocab') {
          const activeCard = script.vocab[activeVocabIdx];
          const isHit = activeCard && activeCard.tokenIndices.includes(tok.index);
          if (isHit) {
            boxFill = 'rgba(196, 181, 253, 0.22)';
            boxStroke = 'rgba(196, 181, 253, 0.80)';
            glowColor = 'rgba(167, 139, 250, 0.40)';
            yOffset -= 4;
            tokScale = 1.05;
          } else {
            alpha *= 0.30;
          }
        } else if (activeMode === 'qa') {
          const activeQa = Array.isArray(script.qa) ? script.qa[activeQaIdx] : null;
          const hits = activeQa?.highlightTokenIndices;
          if (Array.isArray(hits) && hits.length) {
            if (hits.includes(tok.index)) {
              boxFill = 'rgba(16, 185, 129, 0.22)';
              boxStroke = 'rgba(52, 211, 153, 0.82)';
              glowColor = 'rgba(16, 185, 129, 0.38)';
              jpColor = '#d1fae5';
              yOffset -= 3;
              tokScale = 1.04;
            } else {
              alpha *= 0.36;
            }
          }
        }

        const boxX = x;
        const boxY = lineY + yOffset;
        const cx = boxX + item.boxW / 2;
        const cy = boxY + item.boxH / 2;

        ctx.save();
        ctx.globalAlpha *= alpha;
        ctx.translate(cx, cy);
        ctx.scale(tokScale, tokScale);
        ctx.translate(-cx, -cy);

        if (boxFill || boxStroke) {
          ctx.save();
          if (glowColor) {
            ctx.shadowColor = glowColor;
            ctx.shadowBlur = 24;
          }
          fillStrokeRoundRect(ctx, boxX, boxY, item.boxW, item.boxH, 16, boxFill, boxStroke, 1.6);
          ctx.restore();
        }

        // Romaji or Furigana reading above
        if (item.readingText) {
          ctx.font = `600 ${layout.readingSize}px ${FONT_UI}`;
          ctx.fillStyle = '#f9a8d4';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'top';
          ctx.fillText(item.readingText, cx, boxY + 6);
        }

        // Japanese text
        const jpY = boxY + layout.readingSize + 13;
        ctx.font = `700 ${layout.jpSize}px ${FONT_JP}`;
        ctx.textBaseline = 'top';

        if (drawSubSlice && arcPair) {
          const prefix = tok.surface.slice(0, arcPair.toSubStart);
          const suffix = tok.surface.slice(arcPair.toSubStart, arcPair.toSubEnd);
          const after = tok.surface.slice(arcPair.toSubEnd);
          const prefW = ctx.measureText(prefix).width;
          const suffW = ctx.measureText(suffix).width;
          const startX = cx - item.jpW / 2;

          // Draw prefix
          ctx.textAlign = 'left';
          ctx.fillStyle = '#f8fafc';
          ctx.fillText(prefix, startX, jpY);

          // Highlight box around suffix (e.g., ない)
          const subX = startX + prefW - 4;
          const subW = suffW + 8;
          const subY = jpY - 4;
          const subH = layout.jpSize + 10;
          ctx.save();
          ctx.shadowColor = 'rgba(59, 130, 246, 0.58)';
          ctx.shadowBlur = 22;
          fillStrokeRoundRect(ctx, subX, subY, subW, subH, 10, 'rgba(59, 130, 246, 0.34)', 'rgba(96, 165, 250, 0.9)', 1.8);
          ctx.restore();

          ctx.fillStyle = '#ffffff';
          ctx.fillText(suffix, startX + prefW, jpY);
          if (after) {
            ctx.fillStyle = '#f8fafc';
            ctx.fillText(after, startX + prefW + suffW, jpY);
          }
          arcToCoord = { x: subX + subW / 2, y: boxY - 4, lineY };
        } else {
          ctx.textAlign = 'center';
          ctx.fillStyle = jpColor;
          ctx.fillText(tok.surface, cx, jpY);
        }

        // Flagged Learning word subtle solid blue underline in Hook & Recap
        if (tok.isFlagged && (activeMode === 'hook' || activeMode === 'recap')) {
          const ulY = jpY + layout.jpSize + 4;
          ctx.strokeStyle = '#60a5fa';
          ctx.lineWidth = 3;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(cx - item.jpW / 2 + 2, ulY);
          ctx.lineTo(cx + item.jpW / 2 - 2, ulY);
          ctx.stroke();
        }

        ctx.restore();

        const rect = { x: boxX, y: boxY, w: item.boxW, h: item.boxH, cx, lineY };
        tokenRects.set(tok.index, rect);
        if (arcPair && tok.index === arcPair.fromTokenIdx) {
          arcFromCoord = { x: cx, y: boxY - 4, lineY };
        }
        if (arcPair && tok.index === arcPair.toTokenIdx && !arcToCoord) {
          arcToCoord = { x: cx, y: boxY - 4, lineY };
        }

        x += item.boxW + layout.gapX;
      }
      lineY += layout.rowHeight + layout.rowGap;
    }

    // Draw animated glowing Bezier arc connecting split grammar pair in Scene 3
    if (activeMode === 'grammar' && arcFromCoord && arcToCoord && Math.abs(arcFromCoord.lineY - arcToCoord.lineY) < 6) {
      const drawP = easeOutCubic(clamp((t - (s2.start + 0.25)) / 0.80));
      const fadeOut = 1 - easeOutCubic(clamp((t - (s2.end - 0.35)) / 0.35));
      const arcAlpha = clamp((t - (s2.start + 0.15)) / 0.20) * fadeOut;

      if (arcAlpha > 0.01) {
        const x1 = arcFromCoord.x;
        const y1 = arcFromCoord.y;
        const x2 = arcToCoord.x;
        const y2 = arcToCoord.y;
        const mx = (x1 + x2) / 2;
        const ctrlY = Math.min(y1, y2) - 66;

        ctx.save();
        ctx.globalAlpha = arcAlpha;
        // Sample quadratic curve up to drawP
        const steps = 40;
        const grad = ctx.createLinearGradient(x1, y1, x2, y2);
        grad.addColorStop(0, '#60a5fa');
        grad.addColorStop(0.5, '#c4b5fd');
        grad.addColorStop(1, '#60a5fa');

        ctx.shadowColor = 'rgba(96, 165, 250, 0.78)';
        ctx.shadowBlur = 14;
        ctx.strokeStyle = grad;
        ctx.lineWidth = 4.5;
        ctx.lineCap = 'round';
        ctx.beginPath();
        for (let i = 0; i <= steps; i++) {
          const u = (i / steps) * drawP;
          const inv = 1 - u;
          const px = inv * inv * x1 + 2 * inv * u * mx + u * u * x2;
          const py = inv * inv * y1 + 2 * inv * u * ctrlY + u * u * y2;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();

        // Glowing endpoint dots
        ctx.fillStyle = '#93c5fd';
        ctx.beginPath();
        ctx.arc(x1, y1, 5.5, 0, Math.PI * 2);
        ctx.fill();
        if (drawP > 0.82) {
          ctx.fillStyle = '#c4b5fd';
          ctx.beginPath();
          ctx.arc(x2, y2, 5.5, 0, Math.PI * 2);
          ctx.fill();
        }

        // Floating pill above the arc peak
        const labelP = easeOutBack(clamp((t - (s2.start + 0.72)) / 0.42));
        if (labelP > 0.02) {
          const peakY = 0.25 * y1 + 0.5 * ctrlY + 0.25 * y2 - 22;
          const pillLabel = `SPLIT PAIR · ${script.grammar.level}`;
          ctx.font = `800 14px ${FONT_UI}`;
          const lw = ctx.measureText(pillLabel).width + 28;
          ctx.shadowBlur = 0;
          ctx.globalAlpha = arcAlpha * clamp(labelP);
          fillStrokeRoundRect(ctx, mx - lw / 2, peakY - 15, lw, 30, 15, '#172033', '#60a5fa', 1.6);
          ctx.fillStyle = '#dbeafe';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(pillLabel, mx, peakY + 0.5);
        }
        ctx.restore();
      }
    }

    ctx.restore(); // end hero card transform

    // ── Lower Stage Cards (Positioned dynamically below Hero Card) ────────
    const lowerTop = heroY + cardH + 34;
    const lowerX = 36;
    const lowerW = WIDTH - 72;

    if (activeMode === 'hook') {
      drawSceneHook(ctx, script, t, s0, lowerTop);
    } else if (activeMode === 'focus') {
      drawSceneFocus(ctx, script, t, s1, lowerX, lowerTop, lowerW);
    } else if (activeMode === 'grammar') {
      drawSceneGrammar(ctx, script, t, s2, lowerX, lowerTop, lowerW);
    } else if (activeMode === 'vocab') {
      drawSceneVocab(ctx, script, t, s3, lowerX, lowerTop, lowerW, activeVocabIdx);
    } else if (activeMode === 'qa' && sQa) {
      drawSceneQa(ctx, script, t, sQa, lowerX, lowerTop, lowerW, activeQaIdx);
    } else {
      drawSceneRecap(ctx, script, t, s4, lowerX, lowerTop, lowerW);
    }

    drawFooter(ctx, script);
    ctx.restore();
  }

  function drawSceneHook(ctx, script, t, s0, topY) {
    const fadeIn = easeOutCubic(clamp((t - 0.22) / 0.42));
    const fadeOut = 1 - easeOutCubic(clamp((t - (s0.end - 0.35)) / 0.35));
    const op = fadeIn * fadeOut;
    if (op <= 0.01) return;

    ctx.save();
    ctx.globalAlpha = op;
    const y = topY + 26 + lerp(16, 0, fadeIn);

    const pillW = 330;
    const pillH = 54;
    const px = WIDTH / 2 - pillW / 2;
    fillStrokeRoundRect(ctx, px, y, pillW, pillH, 27, 'rgba(255, 255, 255, 0.06)', 'rgba(255, 255, 255, 0.13)', 1.2);

    // Animated waveform bars
    const barBaseX = px + 28;
    for (let i = 0; i < 6; i++) {
      const h = 7 + Math.abs(Math.sin(t * 10 + i * 1.2)) * 16;
      const grad = ctx.createLinearGradient(0, y + pillH / 2 - h / 2, 0, y + pillH / 2 + h / 2);
      grad.addColorStop(0, '#f9a8d4');
      grad.addColorStop(1, '#c4b5fd');
      fillStrokeRoundRect(ctx, barBaseX + i * 8, y + pillH / 2 - h / 2, 4, h, 2, grad, null);
    }

    ctx.font = `600 19px ${FONT_UI}`;
    ctx.fillStyle = '#e2e8f0';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText('Listen & read the line', barBaseX + 64, y + pillH / 2 + 0.5);

    ctx.font = `500 17px ${FONT_UI}`;
    ctx.fillStyle = 'rgba(203, 213, 225, 0.65)';
    ctx.textAlign = 'center';
    const qaCount = Array.isArray(script.qa) ? script.qa.length : 0;
    const sub = qaCount > 0
      ? (qaCount > 1 ? 'Breaking down the line + answering your questions…' : 'Breaking down the line + answering your question…')
      : (script.grammar.kind === 'jlpt'
        ? `Spotting ${script.grammar.level} ${script.grammar.pattern}…`
        : 'Breaking down the key words…');
    ctx.fillText(sub, WIDTH / 2, y + pillH + 34);
    ctx.restore();
  }

  function drawSceneFocus(ctx, script, t, s1, x, topY, w) {
    const fadeIn = easeOutCubic(clamp((t - (s1.start + 0.08)) / 0.45));
    const fadeOut = 1 - easeOutCubic(clamp((t - (s1.end - 0.35)) / 0.35));
    const op = fadeIn * fadeOut;
    if (op <= 0.01) return;

    const f = script.focus;
    const isCoral = f.accent === 'coral';
    const borderCol = isCoral ? 'rgba(251, 113, 133, 0.38)' : 'rgba(96, 165, 250, 0.42)';
    const eyebrowCol = isCoral ? '#fda4af' : '#93c5fd';
    const rowBg = isCoral ? 'rgba(251, 113, 133, 0.11)' : 'rgba(59, 130, 246, 0.13)';
    const rowBorder = isCoral ? 'rgba(251, 113, 133, 0.30)' : 'rgba(96, 165, 250, 0.34)';

    ctx.save();
    ctx.globalAlpha = op;
    const y = topY + 12 + lerp(24, 0, fadeIn);

    ctx.font = `600 25px ${FONT_UI}`;
    const qLines = wrapCanvasText(ctx, f.question, w - 60, 3);
    const cardH = 196 + qLines.length * 36;

    fillStrokeRoundRect(ctx, x, y, w, cardH, 26, 'rgba(22, 25, 36, 0.86)', borderCol, 1.4);

    ctx.font = `800 13px ${FONT_UI}`;
    ctx.fillStyle = eyebrowCol;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(f.eyebrow, x + 30, y + 28);

    // Highlighted target box
    const rowY = y + 58;
    const rowH = 92;
    fillStrokeRoundRect(ctx, x + 28, rowY, w - 56, rowH, 18, rowBg, rowBorder, 1.2);

    ctx.font = `700 32px ${FONT_JP}`;
    ctx.fillStyle = isCoral ? '#ffe4e6' : '#dbeafe';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(truncate(f.jp, 10), x + 48, rowY + (f.reading ? 36 : 46));

    if (f.reading) {
      ctx.font = `600 15px ${FONT_UI}`;
      ctx.fillStyle = '#f9a8d4';
      ctx.fillText(truncate(f.reading, 20), x + 48, rowY + 68);
    }

    ctx.font = `700 22px ${FONT_UI}`;
    ctx.fillStyle = eyebrowCol;
    ctx.textAlign = 'right';
    ctx.fillText(f.literal, x + w - 48, rowY + 36);

    ctx.font = `500 15px ${FONT_UI}`;
    ctx.fillStyle = 'rgba(226, 232, 240, 0.68)';
    ctx.fillText(f.sublabel, x + w - 48, rowY + 64);

    // Question / prompt text
    ctx.font = `600 25px ${FONT_UI}`;
    ctx.fillStyle = '#e2e8f0';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    qLines.forEach((line, idx) => {
      ctx.fillText(line, x + 30, rowY + rowH + 26 + idx * 36);
    });

    ctx.restore();
  }

  function drawSceneGrammar(ctx, script, t, s2, x, topY, w) {
    const fadeIn = easeOutCubic(clamp((t - (s2.start + 0.10)) / 0.48));
    const fadeOut = 1 - easeOutCubic(clamp((t - (s2.end - 0.35)) / 0.35));
    const op = fadeIn * fadeOut;
    if (op <= 0.01) return;

    const g = script.grammar;
    ctx.save();
    ctx.globalAlpha = op;
    const y = topY + 12 + lerp(26, 0, fadeIn);

    if (g.kind === 'jlpt') {
      const accent = JLPT_ACCENT[g.level] || JLPT_ACCENT.N4;
      ctx.font = `500 20px ${FONT_UI}`;
      const explainText = g.note || g.meaning;
      const expLines = wrapCanvasText(ctx, explainText, w - 60, 4);
      const headOffset = 60;
      const formOffset = headOffset + 56;
      const formH = 82;
      const bodyOffset = formOffset + formH + 24;
      const miniOffset = bodyOffset + 46 + expLines.length * 31;
      const miniH = 56;
      const cardH = miniOffset + miniH + 26;

      fillStrokeRoundRect(ctx, x, y, w, cardH, 26, 'rgba(22, 25, 36, 0.88)', accent.border, 1.4);

      // Eyebrow
      ctx.font = `800 13px ${FONT_UI}`;
      ctx.fillStyle = accent.text;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(g.eyebrow, x + 30, y + 28);

      // Head row: [N4] 〜しか〜ない   shika ... nai
      const headY = y + headOffset;
      fillStrokeRoundRect(ctx, x + 30, headY, 54, 36, 10, accent.bg, accent.border, 1.4);
      ctx.font = `800 16px ${FONT_UI}`;
      ctx.fillStyle = accent.text;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(g.level, x + 57, headY + 18.5);

      ctx.font = `700 30px ${FONT_JP}`;
      ctx.fillStyle = '#f8fafc';
      ctx.textAlign = 'left';
      ctx.fillText(truncate(g.pattern, 14), x + 98, headY + 18);

      if (g.reading) {
        ctx.font = `600 17px ${FONT_UI}`;
        ctx.fillStyle = '#f9a8d4';
        ctx.textAlign = 'right';
        ctx.fillText(truncate(g.reading, 22), x + w - 30, headY + 18);
      }

      // Formula box
      const formY = y + formOffset;
      fillStrokeRoundRect(ctx, x + 28, formY, w - 56, formH, 18, 'rgba(15, 23, 42, 0.78)', 'rgba(96, 165, 250, 0.25)', 1.2);
      drawFormulaChips(ctx, g.formulaChips, x + 28, formY, w - 56, formH);

      // Meaning + Note
      const bodyY = y + bodyOffset;
      ctx.font = `700 22px ${FONT_UI}`;
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(truncate(g.meaning, 46), x + 30, bodyY);

      ctx.font = `500 20px ${FONT_UI}`;
      ctx.fillStyle = '#cbd5e1';
      expLines.forEach((line, idx) => {
        ctx.fillText(line, x + 30, bodyY + 38 + idx * 31);
      });

      // Mini matched pill at bottom
      const miniY = y + miniOffset;
      fillStrokeRoundRect(ctx, x + 28, miniY, w - 56, miniH, 14, 'rgba(59, 130, 246, 0.12)', null);
      fillStrokeRoundRect(ctx, x + 28, miniY, 4.5, miniH, 2, accent.text, null);
      ctx.font = `600 18px ${FONT_JP}`;
      ctx.fillStyle = '#e2e8f0';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(`In this line:  ${truncate(g.matched, 26)}`, x + 46, miniY + miniH / 2);
    } else if (g.kind === 'ai_phrases') {
      const cardH = 110 + g.phrases.length * 108;
      fillStrokeRoundRect(ctx, x, y, w, cardH, 26, 'rgba(22, 25, 36, 0.88)', 'rgba(196, 181, 253, 0.38)', 1.4);
      ctx.font = `800 13px ${FONT_UI}`;
      ctx.fillStyle = '#c4b5fd';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(g.eyebrow, x + 30, y + 28);

      let py = y + 66;
      for (const p of g.phrases) {
        fillStrokeRoundRect(ctx, x + 26, py, w - 52, 92, 16, 'rgba(255, 255, 255, 0.04)', 'rgba(255, 255, 255, 0.08)', 1);
        ctx.font = `700 22px ${FONT_JP}`;
        ctx.fillStyle = '#f8fafc';
        ctx.fillText(truncate(p.phrase, 16), x + 44, py + 14);
        if (p.reading) {
          ctx.font = `600 14px ${FONT_UI}`;
          ctx.fillStyle = '#f9a8d4';
          ctx.textAlign = 'right';
          ctx.fillText(truncate(p.reading, 24), x + w - 44, py + 19);
          ctx.textAlign = 'left';
        }
        ctx.font = `500 17px ${FONT_UI}`;
        ctx.fillStyle = '#cbd5e1';
        const lines = wrapCanvasText(ctx, p.explanation, w - 88, 2);
        lines.forEach((ln, idx) => ctx.fillText(ln, x + 44, py + 46 + idx * 22));
        py += 104;
      }
    } else {
      fillStrokeRoundRect(ctx, x, y, w, 280, 26, 'rgba(22, 25, 36, 0.88)', 'rgba(196, 181, 253, 0.36)', 1.4);
      ctx.font = `800 13px ${FONT_UI}`;
      ctx.fillStyle = '#c4b5fd';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(g.eyebrow, x + 30, y + 28);

      ctx.font = `700 32px ${FONT_JP}`;
      ctx.fillStyle = '#ffffff';
      ctx.fillText(truncate(g.title, 16), x + 30, y + 60);

      if (g.reading) {
        ctx.font = `600 18px ${FONT_UI}`;
        ctx.fillStyle = '#f9a8d4';
        ctx.fillText(g.reading, x + 30, y + 104);
      }

      ctx.font = `600 22px ${FONT_UI}`;
      ctx.fillStyle = '#e2e8f0';
      const mLines = wrapCanvasText(ctx, g.meaning, w - 60, 2);
      mLines.forEach((ln, idx) => ctx.fillText(ln, x + 30, y + 142 + idx * 30));

      ctx.font = `500 17px ${FONT_UI}`;
      ctx.fillStyle = '#94a3b8';
      const nLines = wrapCanvasText(ctx, g.note, w - 60, 2);
      nLines.forEach((ln, idx) => ctx.fillText(ln, x + 30, y + 212 + idx * 24));
    }

    ctx.restore();
  }

  function drawFormulaChips(ctx, chips, boxX, boxY, boxW, boxH) {
    if (!chips || !chips.length) return;
    const gap = 10;
    const items = chips.map(chip => {
      const isOp = chip.kind === 'op';
      ctx.font = isOp ? `800 22px ${FONT_UI}` : `700 20px ${FONT_JP}`;
      const tw = ctx.measureText(chip.text).width;
      return { chip, isOp, w: isOp ? tw + 8 : tw + 28 };
    });
    const totalW = items.reduce((sum, it, idx) => sum + it.w + (idx ? gap : 0), 0);
    const scale = totalW > boxW - 24 ? (boxW - 24) / totalW : 1;

    ctx.save();
    ctx.translate(boxX + boxW / 2, boxY + boxH / 2);
    ctx.scale(scale, scale);
    let curX = -totalW / 2;

    for (const it of items) {
      if (it.isOp) {
        ctx.font = `800 22px ${FONT_UI}`;
        ctx.fillStyle = 'rgba(255, 255, 255, 0.48)';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(it.chip.text, curX + it.w / 2, 1);
      } else {
        let fill = 'rgba(59, 130, 246, 0.26)';
        let stroke = 'rgba(96, 165, 250, 0.65)';
        let textCol = '#dbeafe';
        if (it.chip.kind === 'secondary') {
          fill = 'rgba(196, 181, 253, 0.22)';
          stroke = 'rgba(196, 181, 253, 0.58)';
          textCol = '#ede9fe';
        } else if (it.chip.kind === 'result') {
          fill = 'rgba(124, 106, 239, 0.36)';
          stroke = 'rgba(196, 181, 253, 0.72)';
          textCol = '#ffffff';
        }
        fillStrokeRoundRect(ctx, curX, -23, it.w, 46, 12, fill, stroke, 1.3);
        ctx.font = `700 20px ${FONT_JP}`;
        ctx.fillStyle = textCol;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(it.chip.text, curX + it.w / 2, 1);
      }
      curX += it.w + gap;
    }
    ctx.restore();
  }

  function drawSceneVocab(ctx, script, t, s3, x, topY, w, activeVocabIdx) {
    const fadeOut = 1 - easeOutCubic(clamp((t - (s3.end - 0.35)) / 0.35));
    if (fadeOut <= 0.01) return;

    const count = script.vocab.length;
    const dur = Math.max(0.1, s3.end - s3.start);
    const rowH = 122;
    const rowGap = 16;

    const hasTimings = Array.isArray(script.vocabTimings) && script.vocabTimings.length === count;
    ctx.save();
    for (let i = 0; i < count; i++) {
      const card = script.vocab[i];
      const appearAt = hasTimings
        ? Math.max(s3.start, script.vocabTimings[i].start - 0.12)
        : (s3.start + (i * dur) / Math.max(1, count) * 0.85);
      const p = easeOutCubic(clamp((t - appearAt) / 0.40));
      if (p <= 0.01) continue;

      const isActive = i === activeVocabIdx;
      const y = topY + 12 + i * (rowH + rowGap) + lerp(22, 0, p);
      const scale = isActive ? 1.02 : 0.985;

      ctx.save();
      ctx.globalAlpha = p * fadeOut * (isActive ? 1 : 0.72);
      ctx.translate(WIDTH / 2, y + rowH / 2);
      ctx.scale(scale, scale);
      ctx.translate(-WIDTH / 2, -(y + rowH / 2));

      if (isActive) {
        ctx.shadowColor = card.isFlagged ? 'rgba(59, 130, 246, 0.34)' : 'rgba(124, 106, 239, 0.32)';
        ctx.shadowBlur = 30;
      }
      const bg = isActive ? 'rgba(34, 38, 58, 0.94)' : 'rgba(22, 25, 36, 0.76)';
      const border = isActive
        ? (card.isFlagged ? 'rgba(96, 165, 250, 0.78)' : 'rgba(196, 181, 253, 0.76)')
        : 'rgba(255, 255, 255, 0.09)';
      fillStrokeRoundRect(ctx, x, y, w, rowH, 22, bg, border, 1.5);
      ctx.shadowBlur = 0;

      // Left Japanese badge box
      const leftW = 152;
      fillStrokeRoundRect(ctx, x + 18, y + 18, leftW, rowH - 36, 16, 'rgba(255, 255, 255, 0.05)', null);
      const reading = displayReading(card.surface, card.furigana, card.romaji, script.readingStyle);
      if (reading) {
        ctx.font = `600 14px ${FONT_UI}`;
        ctx.fillStyle = '#f9a8d4';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillText(truncate(reading, 14), x + 18 + leftW / 2, y + 28);
      }
      ctx.font = `700 ${card.surface.length > 4 ? 24 : 30}px ${FONT_JP}`;
      ctx.fillStyle = '#f8fafc';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(truncate(card.surface, 7), x + 18 + leftW / 2, y + (reading ? 72 : 61));

      // Right meaning & note
      const rx = x + leftW + 40;
      const rw = w - leftW - 60;
      ctx.font = `700 23px ${FONT_UI}`;
      ctx.fillStyle = '#f8fafc';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(truncate(card.meaning, 28), rx, y + 26);

      ctx.font = `500 17px ${FONT_UI}`;
      ctx.fillStyle = card.isFlagged ? '#93c5fd' : '#94a3b8';
      const nLines = wrapCanvasText(ctx, card.note, rw, 2);
      nLines.forEach((ln, idx) => ctx.fillText(ln, rx, y + 60 + idx * 23));

      ctx.restore();
    }
    ctx.restore();
  }

  function wrapAnswerParagraphs(ctx, paragraphs, fallbackText, maxWidth, maxLines) {
    const blocks = Array.isArray(paragraphs) && paragraphs.length ? paragraphs : (fallbackText ? [fallbackText] : []);
    const allLines = [];
    for (let b = 0; b < blocks.length; b++) {
      if (allLines.length >= maxLines) break;
      const remaining = maxLines - allLines.length;
      const blockText = cleanText(blocks[b]);
      if (!blockText) continue;
      const hasMoreBlocks = b < blocks.length - 1;
      const wrapped = wrapCanvasText(ctx, blockText, maxWidth, remaining);
      for (const ln of wrapped) {
        allLines.push(ln);
      }
      if (hasMoreBlocks && allLines.length >= maxLines) {
        let last = allLines[allLines.length - 1];
        if (!last.endsWith('…')) {
          while (last.length > 1 && ctx.measureText(last + '…').width > maxWidth) {
            last = last.slice(0, -1).trimEnd();
          }
          allLines[allLines.length - 1] = last + '…';
        }
        break;
      }
    }
    return allLines;
  }

  function drawSceneQa(ctx, script, t, sQa, x, topY, w, activeQaIdx) {
    const qaList = Array.isArray(script.qa) ? script.qa : [];
    const item = qaList[activeQaIdx] || qaList[0];
    if (!item) return;

    const bounds = getQaSlotBounds(script, sQa, activeQaIdx);
    const fadeIn = easeOutCubic(clamp((t - (bounds.start + 0.08)) / 0.42));
    const fadeOut = 1 - easeOutCubic(clamp((t - (bounds.end - 0.30)) / 0.30));
    const op = fadeIn * fadeOut;
    if (op <= 0.01) return;

    ctx.save();
    ctx.globalAlpha = op;
    const y = topY + 12 + lerp(22, 0, fadeIn);
    const maxBottom = HEIGHT - 84;
    const maxCardH = Math.max(280, maxBottom - y);

    // Measure question lines inside the top callout box
    const qBoxPadX = 28;
    const qBoxW = w - qBoxPadX * 2;
    const qBadgeW = 36;
    const qTextX = x + qBoxPadX + 16 + qBadgeW + 14;
    const qTextMaxW = qBoxW - (16 + qBadgeW + 14 + 18);
    ctx.font = `700 22px ${FONT_JP}`;
    const qLines = wrapCanvasText(ctx, item.question, qTextMaxW, 3);
    const qLineH = 30;
    const qBoxH = Math.max(66, qLines.length * qLineH + 26);

    // Measure answer lines within remaining vertical budget
    const headerH = 56;
    const answerHeaderH = 44;
    const bottomPad = 28;
    const fixedH = headerH + qBoxH + 22 + answerHeaderH + bottomPad;
    const answerLineH = 30;
    const availableAnswerH = Math.max(answerLineH * 2, maxCardH - fixedH);
    const maxAnswerLines = clamp(Math.floor(availableAnswerH / answerLineH), 2, 10);

    ctx.font = `500 20px ${FONT_JP}`;
    const answerLines = item.pending
      ? ['Sensei is answering your question…']
      : wrapAnswerParagraphs(ctx, item.answerParagraphs, item.answer, w - 74, maxAnswerLines);

    const answerBlockH = Math.max(answerLineH * 2, answerLines.length * answerLineH);
    const cardH = Math.min(maxCardH, fixedH + answerBlockH);

    // Outer frosted glass card with emerald Q&A accent
    fillStrokeRoundRect(ctx, x, y, w, cardH, 26, 'rgba(22, 25, 36, 0.90)', 'rgba(52, 211, 153, 0.44)', 1.5);

    // Top eyebrow + optional multi-question counter badge
    ctx.font = `800 13px ${FONT_UI}`;
    ctx.fillStyle = '#6ee7b7';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText('ASK ABOUT THIS SENTENCE · Q&A', x + 30, y + 26);

    if (qaList.length > 1) {
      const countText = `${activeQaIdx + 1} / ${qaList.length}`;
      ctx.font = `700 12px ${FONT_UI}`;
      const cw = ctx.measureText(countText).width + 22;
      const cx = x + w - 28 - cw;
      fillStrokeRoundRect(ctx, cx, y + 20, cw, 26, 13, 'rgba(16, 185, 129, 0.20)', 'rgba(52, 211, 153, 0.46)', 1.1);
      ctx.fillStyle = '#a7f3d0';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(countText, cx + cw / 2, y + 33.5);
    }

    // Question box
    const qBoxY = y + headerH;
    fillStrokeRoundRect(ctx, x + qBoxPadX, qBoxY, qBoxW, qBoxH, 18, 'rgba(16, 185, 129, 0.13)', 'rgba(52, 211, 153, 0.34)', 1.2);
    fillStrokeRoundRect(ctx, x + qBoxPadX + 16, qBoxY + 15, qBadgeW, 36, 10, 'rgba(16, 185, 129, 0.28)', 'rgba(110, 231, 183, 0.50)', 1.2);
    ctx.font = `800 17px ${FONT_UI}`;
    ctx.fillStyle = '#a7f3d0';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('Q', x + qBoxPadX + 16 + qBadgeW / 2, qBoxY + 33.5);

    ctx.font = `700 22px ${FONT_JP}`;
    ctx.fillStyle = '#f8fafc';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    const qTextStartY = qBoxY + Math.max(13, (qBoxH - qLines.length * qLineH) / 2);
    qLines.forEach((ln, idx) => {
      ctx.fillText(ln, qTextX, qTextStartY + idx * qLineH);
    });

    // Answer reveal (synced with narration when qaTimings exist, or smooth beat after question)
    const hasNarrationTiming = Array.isArray(script.qaTimings) && script.qaTimings.length === qaList.length;
    const answerRevealAt = hasNarrationTiming ? bounds.answerStart : Math.min(bounds.answerStart, bounds.start + 1.4);
    const ansIn = easeOutCubic(clamp((t - answerRevealAt) / 0.40));
    if (ansIn > 0.01) {
      const ansTopY = qBoxY + qBoxH + 22 + lerp(10, 0, ansIn);
      ctx.save();
      ctx.globalAlpha = op * ansIn;

      // Vertical accent bar alongside answer
      const barH = Math.max(46, answerHeaderH - 12 + answerLines.length * answerLineH);
      fillStrokeRoundRect(ctx, x + 30, ansTopY, 4.5, barH, 2.5, item.pending ? '#6ee7b7' : '#c4b5fd', null);

      ctx.font = `800 12px ${FONT_UI}`;
      ctx.fillStyle = item.pending ? '#6ee7b7' : '#c4b5fd';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(item.pending ? 'SENSEI IS THINKING' : 'SENSEI ANSWER', x + 46, ansTopY + 2);

      const ansBodyY = ansTopY + 28;
      if (item.pending) {
        ctx.font = `600 21px ${FONT_UI}`;
        ctx.fillStyle = '#cbd5e1';
        ctx.fillText('Sensei is answering your question…', x + 46, ansBodyY + 4);
        for (let d = 0; d < 3; d++) {
          const pulse = 0.35 + 0.65 * Math.abs(Math.sin(t * 4.2 + d * 0.9));
          ctx.fillStyle = `rgba(110, 231, 183, ${pulse.toFixed(2)})`;
          ctx.beginPath();
          ctx.arc(x + 54 + d * 18, ansBodyY + 48, 5, 0, Math.PI * 2);
          ctx.fill();
        }
      } else {
        ctx.font = `500 20px ${FONT_JP}`;
        ctx.fillStyle = '#e2e8f0';
        answerLines.forEach((ln, idx) => {
          ctx.fillText(ln, x + 46, ansBodyY + idx * answerLineH);
        });
      }

      ctx.restore();
    }

    ctx.restore();
  }

  function drawSceneRecap(ctx, script, t, s4, x, topY, w) {
    const fadeIn = easeOutCubic(clamp((t - (s4.start + 0.12)) / 0.50));
    if (fadeIn <= 0.01) return;

    ctx.save();
    ctx.globalAlpha = fadeIn;
    const y = topY + 28 + lerp(22, 0, fadeIn);

    ctx.font = `700 30px ${FONT_UI}`;
    const qLines = wrapCanvasText(ctx, `“${script.finale.translation}”`, w - 64, 3);
    const meanH = 98 + qLines.length * 42;
    fillStrokeRoundRect(ctx, x, y, w, meanH, 26, 'rgba(22, 25, 36, 0.88)', 'rgba(196, 181, 253, 0.38)', 1.4);

    ctx.font = `800 13px ${FONT_UI}`;
    ctx.fillStyle = '#c4b5fd';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText('NATURAL MEANING', WIDTH / 2, y + 28);

    ctx.font = `700 30px ${FONT_UI}`;
    ctx.fillStyle = '#ffffff';
    qLines.forEach((ln, idx) => {
      ctx.fillText(ln, WIDTH / 2, y + 62 + idx * 42);
    });

    // Takeaway pill below
    const tkIn = easeOutCubic(clamp((t - (s4.start + 0.85)) / 0.50));
    if (tkIn > 0.01) {
      const ty = y + meanH + 24 + lerp(14, 0, tkIn);
      ctx.save();
      ctx.globalAlpha = fadeIn * tkIn;
      const grad = ctx.createLinearGradient(x, ty, x + w, ty);
      grad.addColorStop(0, 'rgba(59, 130, 246, 0.22)');
      grad.addColorStop(1, 'rgba(167, 139, 250, 0.20)');
      fillStrokeRoundRect(ctx, x, ty, w, 68, 20, grad, 'rgba(147, 197, 253, 0.45)', 1.3);

      fillStrokeRoundRect(ctx, x + 18, ty + 18, 102, 32, 9, 'rgba(96, 165, 250, 0.26)', null);
      ctx.font = `800 12px ${FONT_UI}`;
      ctx.fillStyle = '#bfdbfe';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('TAKEAWAY', x + 69, ty + 34.5);

      ctx.font = `600 18px ${FONT_JP}`;
      ctx.fillStyle = '#f1f5f9';
      ctx.textAlign = 'left';
      ctx.fillText(truncate(script.finale.takeaway, 38), x + 136, ty + 34.5);
      ctx.restore();
    }

    ctx.restore();
  }

  // ── TTS Narration Cue Planning & Timeline Alignment ─────────────────────

  function cleanEnglishTts(text, fallback = '') {
    let s = cleanText(text)
      // Drop inline Japanese spans so English TTS does not stall or misread kanji/kana
      .replace(/[\u3000-\u30ff\u3400-\u9fff\uff00-\uffef]+/g, ' ')
      .replace(/[“”"`「」『』()（）【】]/g, ' ')
      .replace(/(^|[^A-Za-z0-9])['’]+|['’]+([^A-Za-z0-9]|$)/g, '$1 $2')
      .replace(/[→・…—–]+/g, ', ')
      .replace(/\s*,\s*(,\s*)+/g, ', ')
      .replace(/\s+/g, ' ')
      .replace(/^[,;:\s]+|[,;:\s]+$/g, '')
      .trim();
    return s || fallback;
  }

  function buildTtsCueSpecs(script) {
    if (!script || !script.sentence) return [];
    const specs = [];
    const pushCue = (cue) => {
      const text = cleanText(cue.text);
      if (!text) return;
      specs.push({ ...cue, text });
    };

    // Scene 0 (hook): read the full Japanese sentence clearly
    pushCue({
      id: 'hook-sentence',
      sceneId: 'hook',
      lang: 'ja',
      text: script.sentence,
      speed: 0.95,
      minOffset: 0.25,
    });

    // Scene 1 (focus): target Japanese expression + brief English spotlight
    const f = script.focus || {};
    if (f.jp) {
      pushCue({
        id: 'focus-jp',
        sceneId: 'focus',
        lang: 'ja',
        text: f.jp,
        speed: 0.90,
        minOffset: 0.16,
      });
    }
    const focusLiteral = cleanEnglishTts(f.literal);
    let focusEn = '';
    if (f.eyebrow === 'WAIT A SECOND…') {
      focusEn = 'Negative form, yet it means only.';
    } else if (f.eyebrow === 'FLAGGED LEARNING WORD') {
      focusEn = focusLiteral || 'Flagged learning word.';
    } else if (f.eyebrow === 'KEY GRAMMAR SPOT') {
      focusEn = focusLiteral || 'Key grammar pattern.';
    } else {
      focusEn = focusLiteral || 'Word spotlight.';
    }
    pushCue({
      id: 'focus-en',
      sceneId: 'focus',
      lang: 'en',
      text: focusEn,
      speed: 1.0,
      minOffset: 0.16,
    });

    // Scene 2 (grammar): pattern/phrase pronunciation + concise English explanation
    const g = script.grammar || {};
    if (g.kind === 'jlpt') {
      const jpPart = g.arcPair ? `${g.arcPair.partA}、${g.arcPair.partB}` : (g.matched || '');
      if (jpPart) {
        pushCue({
          id: 'grammar-jp',
          sceneId: 'grammar',
          lang: 'ja',
          text: jpPart,
          speed: 0.90,
          minOffset: 0.18,
        });
      }
      const shortMeaning = cleanEnglishTts((g.meaning || '').split(';')[0], 'key grammar pattern');
      pushCue({
        id: 'grammar-en',
        sceneId: 'grammar',
        lang: 'en',
        text: `${g.level || 'JLPT'}: ${shortMeaning}.`,
        speed: 1.0,
        minOffset: 0.18,
      });
    } else if (g.kind === 'ai_phrases' && Array.isArray(g.phrases) && g.phrases.length) {
      g.phrases.slice(0, 2).forEach((p, idx) => {
        pushCue({
          id: `grammar-phrase-${idx}-jp`,
          sceneId: 'grammar',
          lang: 'ja',
          text: p.phrase,
          speed: 0.92,
          minOffset: 0.16,
        });
        const exp = cleanEnglishTts(truncate(p.explanation, 76));
        if (exp) {
          pushCue({
            id: `grammar-phrase-${idx}-en`,
            sceneId: 'grammar',
            lang: 'en',
            text: exp,
            speed: 1.0,
            minOffset: 0.16,
          });
        }
      });
    } else {
      if (g.title && g.title !== f.jp && /[\u3040-\u30ff\u3400-\u9fff]/.test(g.title)) {
        pushCue({
          id: 'grammar-jp',
          sceneId: 'grammar',
          lang: 'ja',
          text: g.title,
          speed: 0.90,
          minOffset: 0.18,
        });
      }
      const meaning = cleanEnglishTts((g.meaning || '').split(';')[0], 'Study each word in order.');
      pushCue({
        id: 'grammar-en',
        sceneId: 'grammar',
        lang: 'en',
        text: meaning,
        speed: 1.0,
        minOffset: 0.18,
      });
    }

    // Scene 3 (vocab): speak each spotlight card's Japanese word and English meaning
    const vocabList = Array.isArray(script.vocab) ? script.vocab : [];
    vocabList.forEach((card, idx) => {
      pushCue({
        id: `vocab-${idx}-jp`,
        sceneId: 'vocab',
        vocabIndex: idx,
        lang: 'ja',
        text: card.surface,
        speed: 0.90,
        minOffset: 0.12,
      });
      const gloss = cleanEnglishTts((card.meaning || '').split(/[;,]/)[0], 'key word');
      pushCue({
        id: `vocab-${idx}-en`,
        sceneId: 'vocab',
        vocabIndex: idx,
        lang: 'en',
        text: gloss,
        speed: 1.0,
        minOffset: 0.12,
      });
    });

    // Optional Scene (qa): read each answered user question + Sensei's concise answer
    const qaList = Array.isArray(script.qa) ? script.qa : [];
    qaList.forEach((item, idx) => {
      if (!item || item.pending) return;
      const qEn = cleanEnglishTts(truncate(item.rawQuestion || item.question, 120));
      if (/[A-Za-z]/.test(qEn)) {
        pushCue({
          id: `qa-${idx}-q`,
          sceneId: 'qa',
          qaIndex: idx,
          qaRole: 'question',
          lang: 'en',
          text: qEn,
          speed: 1.0,
          minOffset: 0.16,
        });
      } else if (/[\u3040-\u30ff\u3400-\u9fff]/.test(item.rawQuestion || item.question || '')) {
        pushCue({
          id: `qa-${idx}-q`,
          sceneId: 'qa',
          qaIndex: idx,
          qaRole: 'question',
          lang: 'ja',
          text: truncate(item.rawQuestion || item.question, 90),
          speed: 0.95,
          minOffset: 0.16,
        });
      }

      const rawAns = item.ttsAnswer || item.answer || '';
      const aEn = cleanEnglishTts(rawAns);
      if (/[A-Za-z]/.test(aEn)) {
        pushCue({
          id: `qa-${idx}-a`,
          sceneId: 'qa',
          qaIndex: idx,
          qaRole: 'answer',
          lang: 'en',
          text: trimToSentenceBoundary(aEn, 260),
          speed: 1.02,
          minOffset: 0.18,
        });
      } else if (/[\u3040-\u30ff\u3400-\u9fff]/.test(rawAns)) {
        pushCue({
          id: `qa-${idx}-a`,
          sceneId: 'qa',
          qaIndex: idx,
          qaRole: 'answer',
          lang: 'ja',
          text: trimToSentenceBoundary(rawAns, 160),
          speed: 0.95,
          minOffset: 0.18,
        });
      }
    });

    // Final scene (recap): full Japanese sentence once more + natural English meaning
    pushCue({
      id: 'recap-sentence',
      sceneId: 'recap',
      lang: 'ja',
      text: script.sentence,
      speed: 0.95,
      minOffset: 0.25,
    });
    const finaleEn = cleanEnglishTts(script.finale?.translation, 'Read the complete sentence in context.');
    pushCue({
      id: 'recap-en',
      sceneId: 'recap',
      lang: 'en',
      text: finaleEn,
      speed: 1.0,
      minOffset: 0.18,
    });

    return specs;
  }

  function applyNarrationToScript(script, buffersByCueId) {
    if (!script || !Array.isArray(script.scenes) || script.scenes.length < 5) return script;
    const specs = buildTtsCueSpecs(script);
    const hasAnyBuffer = specs.some(s => buffersByCueId && buffersByCueId.get(s.id));
    if (!hasAnyBuffer) {
      return { ...script, narration: [], vocabTimings: null, qaTimings: null };
    }

    const baseScenes = Array.isArray(script._baseScenes) && script._baseScenes.length >= 5
      ? script._baseScenes
      : script.scenes;
    const newScenes = [];
    const narration = [];
    let vocabTimings = null;
    let qaTimings = null;
    let cursorSceneStart = 0;

    for (let sIdx = 0; sIdx < baseScenes.length; sIdx++) {
      const baseSc = baseScenes[sIdx];
      const baseDur = Math.max(2.0, baseSc.end - baseSc.start);
      const sceneSpecs = specs.filter(sp => sp.sceneId === baseSc.id);

      if (baseSc.id === 'vocab' && Array.isArray(script.vocab) && script.vocab.length) {
        const count = script.vocab.length;
        const minSlotDur = Math.max(1.75, baseDur / count);
        vocabTimings = [];
        let slotStart = cursorSceneStart;

        for (let vIdx = 0; vIdx < count; vIdx++) {
          const cardSpecs = sceneSpecs.filter(sp => sp.vocabIndex === vIdx);
          let tCur = slotStart + 0.14;
          for (const sp of cardSpecs) {
            const buf = buffersByCueId.get(sp.id);
            if (!buf || !(buf.duration > 0)) continue;
            narration.push({
              id: sp.id,
              sceneId: sp.sceneId,
              vocabIndex: vIdx,
              lang: sp.lang,
              text: sp.text,
              start: Number(tCur.toFixed(3)),
              duration: buf.duration,
              buffer: buf,
            });
            tCur += buf.duration + 0.14;
          }
          const slotEnd = Math.max(slotStart + minSlotDur, tCur + 0.18);
          vocabTimings.push({ start: Number(slotStart.toFixed(3)), end: Number(slotEnd.toFixed(3)) });
          slotStart = slotEnd;
        }
        const sceneEnd = Math.max(cursorSceneStart + baseDur, slotStart + 0.15);
        newScenes.push({ ...baseSc, start: Number(cursorSceneStart.toFixed(3)), end: Number(sceneEnd.toFixed(3)) });
        cursorSceneStart = sceneEnd;
        continue;
      }

      if (baseSc.id === 'qa' && Array.isArray(script.qa) && script.qa.length) {
        const count = script.qa.length;
        const baseDurs = Array.isArray(script.qaBaseDurations) && script.qaBaseDurations.length === count
          ? script.qaBaseDurations
          : script.qa.map(() => Math.max(4.2, baseDur / count));
        qaTimings = [];
        let slotStart = cursorSceneStart;

        for (let qIdx = 0; qIdx < count; qIdx++) {
          const itemSpecs = sceneSpecs.filter(sp => sp.qaIndex === qIdx);
          let tCur = slotStart + 0.18;
          let answerStart = slotStart + 0.48;
          for (const sp of itemSpecs) {
            const buf = buffersByCueId.get(sp.id);
            if (!buf || !(buf.duration > 0)) continue;
            if (sp.qaRole === 'answer') {
              answerStart = Math.max(slotStart + 0.35, tCur - 0.10);
            }
            narration.push({
              id: sp.id,
              sceneId: sp.sceneId,
              qaIndex: qIdx,
              lang: sp.lang,
              text: sp.text,
              start: Number(tCur.toFixed(3)),
              duration: buf.duration,
              buffer: buf,
            });
            tCur += buf.duration + 0.22;
          }
          const minSlotDur = Math.max(3.6, baseDurs[qIdx] || 4.6);
          const slotEnd = Math.max(slotStart + minSlotDur, tCur + 0.22);
          qaTimings.push({
            start: Number(slotStart.toFixed(3)),
            end: Number(slotEnd.toFixed(3)),
            answerStart: Number(answerStart.toFixed(3)),
          });
          slotStart = slotEnd;
        }
        const sceneEnd = Math.max(cursorSceneStart + baseDur, slotStart + 0.15);
        newScenes.push({ ...baseSc, start: Number(cursorSceneStart.toFixed(3)), end: Number(sceneEnd.toFixed(3)) });
        cursorSceneStart = sceneEnd;
        continue;
      }

      let tCur = cursorSceneStart + (sceneSpecs[0]?.minOffset ?? 0.22);
      let placedAny = false;
      for (const sp of sceneSpecs) {
        const buf = buffersByCueId.get(sp.id);
        if (!buf || !(buf.duration > 0)) continue;
        const cueStart = placedAny ? tCur : Math.max(cursorSceneStart + (sp.minOffset ?? 0.22), tCur);
        narration.push({
          id: sp.id,
          sceneId: sp.sceneId,
          lang: sp.lang,
          text: sp.text,
          start: Number(cueStart.toFixed(3)),
          duration: buf.duration,
          buffer: buf,
        });
        tCur = cueStart + buf.duration + 0.22;
        placedAny = true;
      }
      const sceneEnd = Math.max(cursorSceneStart + baseDur, placedAny ? tCur + 0.22 : cursorSceneStart + baseDur);
      newScenes.push({ ...baseSc, start: Number(cursorSceneStart.toFixed(3)), end: Number(sceneEnd.toFixed(3)) });
      cursorSceneStart = sceneEnd;
    }

    const findNew = (id, fallbackIdx) => newScenes.find(sc => sc.id === id) || newScenes[fallbackIdx];
    const nFocus = findNew('focus', 1);
    const nGrammar = findNew('grammar', 2);
    const nVocab = findNew('vocab', 3);
    const nQa = newScenes.find(sc => sc.id === 'qa') || null;
    const nRecap = newScenes.find(sc => sc.id === 'recap') || newScenes[newScenes.length - 1];

    const chimes = [
      [0.20, 659.25, 0.075],
      [0.34, 880.00, 0.055],
      [nFocus.start + 0.08, 587.33, 0.065],
      [nGrammar.start + 0.08, 659.25, 0.075],
      [nGrammar.start + 0.28, 987.77, 0.065],
      [nGrammar.start + 0.46, 1318.51, 0.05],
    ];
    if (vocabTimings) {
      for (let i = 0; i < vocabTimings.length; i++) {
        chimes.push([vocabTimings[i].start + 0.08, [739.99, 880.0, 987.77][i % 3], 0.055]);
      }
    } else if (nVocab) {
      const vocabDur = Math.max(0.1, nVocab.end - nVocab.start);
      for (let i = 0; i < (script.vocab?.length || 0); i++) {
        chimes.push([nVocab.start + (i * vocabDur) / Math.max(1, script.vocab.length) + 0.08, [739.99, 880.0, 987.77][i % 3], 0.055]);
      }
    }
    if (qaTimings) {
      for (let i = 0; i < qaTimings.length; i++) {
        chimes.push([qaTimings[i].start + 0.08, 659.25, 0.065]);
        chimes.push([qaTimings[i].start + 0.22, 987.77, 0.055]);
      }
    } else if (nQa) {
      chimes.push([nQa.start + 0.08, 659.25, 0.065]);
      chimes.push([nQa.start + 0.22, 987.77, 0.055]);
    }
    chimes.push(
      [nRecap.start + 0.10, 659.25, 0.065],
      [nRecap.start + 0.24, 880.00, 0.065],
      [nRecap.start + 0.38, 1108.73, 0.055]
    );

    return {
      ...script,
      _baseScenes: baseScenes,
      duration: Number(nRecap.end.toFixed(2)),
      scenes: newScenes,
      chimes,
      vocabTimings,
      qaTimings,
      narration,
    };
  }

  function base64ToArrayBuffer(base64) {
    if (typeof root.atob === 'function') {
      const bin = root.atob(base64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return bytes.buffer;
    }
    if (typeof Buffer !== 'undefined') {
      const buf = Buffer.from(base64, 'base64');
      return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    }
    throw new Error('Base64 decoding is unavailable.');
  }

  function decodeAudioDataCompat(audioCtx, arrayBuffer) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const onDone = (val) => { if (!settled) { settled = true; resolve(val); } };
      const onErr = (err) => { if (!settled) { settled = true; reject(err); } };
      const res = audioCtx.decodeAudioData(arrayBuffer, onDone, onErr);
      if (res && typeof res.then === 'function') res.then(onDone, onErr);
    });
  }

  function trimAudioBufferSilence(audioCtx, buffer) {
    if (!buffer || !buffer.length || typeof buffer.getChannelData !== 'function' || typeof audioCtx.createBuffer !== 'function') {
      return buffer;
    }
    const sr = buffer.sampleRate || 24000;
    const chCount = buffer.numberOfChannels || 1;
    const threshold = 0.008;
    let first = buffer.length;
    let last = -1;
    for (let ch = 0; ch < chCount; ch++) {
      const data = buffer.getChannelData(ch);
      for (let i = 0; i < first; i++) {
        if (Math.abs(data[i]) > threshold) { first = i; break; }
      }
      for (let i = buffer.length - 1; i > last; i--) {
        if (Math.abs(data[i]) > threshold) { last = i; break; }
      }
    }
    if (first > last) return buffer;
    const pad = Math.round(sr * 0.025);
    const start = Math.max(0, first - pad);
    const end = Math.min(buffer.length, last + pad + 1);
    const trimmedLen = end - start;
    if (trimmedLen <= 0 || trimmedLen >= buffer.length - Math.round(sr * 0.06)) return buffer;

    const outBuf = audioCtx.createBuffer(chCount, trimmedLen, sr);
    const fadeSamples = Math.min(Math.round(sr * 0.008), Math.floor(trimmedLen / 4));
    for (let ch = 0; ch < chCount; ch++) {
      const slice = buffer.getChannelData(ch).subarray(start, end);
      const dest = outBuf.getChannelData(ch);
      dest.set(slice);
      for (let i = 0; i < fadeSamples; i++) {
        const g = i / fadeSamples;
        dest[i] *= g;
        dest[trimmedLen - 1 - i] *= g;
      }
    }
    return outBuf;
  }

  function concatAudioBuffers(audioCtx, buffers) {
    const valid = buffers.filter(b => b && b.length > 0);
    if (!valid.length) return null;
    if (valid.length === 1) return trimAudioBufferSilence(audioCtx, valid[0]);
    const channels = valid[0].numberOfChannels || 1;
    const sampleRate = valid[0].sampleRate;
    const compatible = valid.every(b => b.numberOfChannels === channels && b.sampleRate === sampleRate);
    if (!compatible || typeof audioCtx.createBuffer !== 'function') return trimAudioBufferSilence(audioCtx, valid[0]);
    const totalLength = valid.reduce((sum, b) => sum + b.length, 0);
    const merged = audioCtx.createBuffer(channels, totalLength, sampleRate);
    for (let ch = 0; ch < channels; ch++) {
      const out = merged.getChannelData(ch);
      let offset = 0;
      for (const b of valid) {
        out.set(b.getChannelData(ch), offset);
        offset += b.length;
      }
    }
    return trimAudioBufferSilence(audioCtx, merged);
  }

  async function prepareExplainerNarration(script, options = {}) {
    const specs = buildTtsCueSpecs(script);
    if (!specs.length || typeof options.fetchTts !== 'function') {
      return { script: applyNarrationToScript(script, new Map()), loadedCount: 0, totalCount: specs.length };
    }

    const AudioCtx = root.AudioContext || root.webkitAudioContext;
    const ownsCtx = !options.audioContext;
    const audioCtx = options.audioContext || (AudioCtx ? new AudioCtx() : null);
    if (!audioCtx || typeof audioCtx.decodeAudioData !== 'function') {
      if (ownsCtx && audioCtx) {
        try { audioCtx.close?.(); } catch {}
      }
      return { script: applyNarrationToScript(script, new Map()), loadedCount: 0, totalCount: specs.length };
    }

    const cache = options.cache instanceof Map ? options.cache : new Map();
    const signal = options.signal || null;

    try {
      const uniqueByKey = new Map();
      for (const sp of specs) {
        const key = `${sp.lang}:${sp.speed}:${sp.text}`;
        if (!uniqueByKey.has(key)) uniqueByKey.set(key, sp);
      }

      const keys = [...uniqueByKey.keys()].filter(k => !cache.has(k));
      const concurrency = 4;
      let cursor = 0;
      const workers = Array.from({ length: Math.min(concurrency, keys.length) }, async () => {
        while (cursor < keys.length) {
          if (signal?.aborted) throw new Error('Export cancelled.');
          const key = keys[cursor++];
          const sp = uniqueByKey.get(key);
          try {
            const resp = await options.fetchTts({ lang: sp.lang, text: sp.text, speed: sp.speed, signal });
            if (signal?.aborted) throw new Error('Export cancelled.');
            const rawChunks = Array.isArray(resp?.chunks) ? resp.chunks : (resp?.audioBase64 ? [resp.audioBase64] : []);
            const decodedChunks = [];
            for (const b64 of rawChunks) {
              if (!b64 || typeof b64 !== 'string') continue;
              const decoded = await decodeAudioDataCompat(audioCtx, base64ToArrayBuffer(b64));
              if (decoded && decoded.duration > 0) decodedChunks.push(decoded);
            }
            const merged = concatAudioBuffers(audioCtx, decodedChunks);
            if (merged) cache.set(key, merged);
          } catch (err) {
            if (signal?.aborted || err?.message === 'Export cancelled.') throw err;
          }
        }
      });
      await Promise.all(workers);

      const buffersByCueId = new Map();
      let loadedCount = 0;
      for (const sp of specs) {
        const key = `${sp.lang}:${sp.speed}:${sp.text}`;
        const buf = cache.get(key);
        if (buf) {
          buffersByCueId.set(sp.id, buf);
          loadedCount++;
        }
      }
      return {
        script: applyNarrationToScript(script, buffersByCueId),
        loadedCount,
        totalCount: specs.length,
      };
    } finally {
      if (ownsCtx) {
        try { audioCtx.close?.(); } catch {}
      }
    }
  }

  // ── Web Audio API Soundtrack + TTS Voiceover (Zero Source Audio Capture)

  function mergeDuckingIntervals(cues, minTime, maxTime) {
    const raw = [];
    for (const cue of cues || []) {
      if (!cue?.buffer || !(cue.duration > 0)) continue;
      const s = Math.max(minTime, cue.start - 0.08);
      const e = Math.min(maxTime, cue.start + cue.duration + 0.14);
      if (e > s) raw.push([s, e]);
    }
    raw.sort((a, b) => a[0] - b[0]);
    const merged = [];
    for (const [s, e] of raw) {
      if (!merged.length || s > merged[merged.length - 1][1] + 0.16) {
        merged.push([s, e]);
      } else {
        merged[merged.length - 1][1] = Math.max(merged[merged.length - 1][1], e);
      }
    }
    return merged;
  }

  function startExplainerAudio(script, options = {}) {
    const AudioCtx = root.AudioContext || root.webkitAudioContext;
    if (!AudioCtx && !options.audioContext) return { stream: null, ready: Promise.resolve(), stop() {} };

    const audioCtx = options.audioContext || new AudioCtx();
    const nodes = [];
    let stream = null;
    let stopped = false;
    function stop() {
      if (stopped) return;
      stopped = true;
      for (const node of nodes) {
        try { node.stop(); } catch {}
      }
      if (stream) {
        for (const track of stream.getTracks()) {
          try { track.stop(); } catch {}
        }
      }
      try { audioCtx.close(); } catch {}
    }

    try {
      if (typeof audioCtx.resume === 'function' && audioCtx.state === 'suspended') {
        Promise.resolve(audioCtx.resume()).catch(() => {});
      }

      const masterGain = audioCtx.createGain();
      masterGain.gain.value = 0.92;

      let outputNode = masterGain;
      if (typeof audioCtx.createDynamicsCompressor === 'function') {
        const comp = audioCtx.createDynamicsCompressor();
        comp.threshold.value = -14;
        comp.knee.value = 14;
        comp.ratio.value = 3.5;
        comp.attack.value = 0.005;
        comp.release.value = 0.16;
        masterGain.connect(comp);
        outputNode = comp;
      }

      if (options.toStream && typeof audioCtx.createMediaStreamDestination === 'function') {
        const dest = audioCtx.createMediaStreamDestination();
        stream = dest.stream;
        outputNode.connect(dest);
      }
      if (options.toSpeakers !== false) {
        outputNode.connect(audioCtx.destination);
      }

      const startOffset = Math.max(0, Number(options.startOffset) || 0);
      const baseTime = audioCtx.currentTime + 0.03;
      const remaining = Math.max(0.1, script.duration - startOffset);
      const narrationCues = Array.isArray(script.narration) ? script.narration.filter(c => c?.buffer && c.duration > 0) : [];
      const hasNarration = narrationCues.length > 0 && typeof audioCtx.createBufferSource === 'function';

      // Warm ambient pad bus, ducked smoothly beneath TTS narration
      const padBus = audioCtx.createGain();
      const padNominal = hasNarration ? 0.055 : 0.095;
      const padDucked = 0.022;
      const duckWindows = hasNarration ? mergeDuckingIntervals(narrationCues, startOffset, script.duration) : [];

      if (duckWindows.length) {
        const startsDucked = duckWindows[0][0] <= startOffset + 0.02;
        padBus.gain.setValueAtTime(startsDucked ? padDucked : padNominal, baseTime);
        let lastTime = baseTime;
        for (const [ws, we] of duckWindows) {
          const ts = Math.max(lastTime, baseTime + Math.max(0, ws - startOffset));
          const te = Math.max(ts + 0.02, baseTime + Math.max(0.02, we - startOffset));
          if (ws > startOffset + 0.02) {
            const rampStart = Math.max(lastTime, ts - 0.06);
            padBus.gain.setValueAtTime(padNominal, rampStart);
            const rampEnd = Math.max(rampStart + 0.01, ts);
            padBus.gain.linearRampToValueAtTime(padDucked, rampEnd);
            lastTime = rampEnd;
          }
          const holdEnd = Math.max(lastTime, te - 0.08);
          padBus.gain.setValueAtTime(padDucked, holdEnd);
          const restoreEnd = Math.max(holdEnd + 0.01, te + 0.06);
          padBus.gain.linearRampToValueAtTime(padNominal, restoreEnd);
          lastTime = restoreEnd;
        }
      } else {
        padBus.gain.value = padNominal;
      }

      if (typeof audioCtx.createBiquadFilter === 'function') {
        const filter = audioCtx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.value = 1250;
        padBus.connect(filter);
        filter.connect(masterGain);
      } else {
        padBus.connect(masterGain);
      }

      // Subtle warm lo-fi ambient pad chords
      const chords = [
        [220.00, 277.18, 329.63, 415.30], // Amaj7
        [185.00, 220.00, 277.18, 329.63], // F#m7
        [146.83, 220.00, 277.18, 369.99], // Dmaj7
        [164.81, 246.94, 329.63, 415.30], // E6
      ];
      const segLen = script.duration / chords.length;

      chords.forEach((freqs, idx) => {
        const cStart = idx * segLen;
        const cEnd = (idx + 1) * segLen;
        if (cEnd <= startOffset) return;
        const relStart = Math.max(0, cStart - startOffset);
        const relEnd = Math.max(relStart + 0.1, cEnd - startOffset);
        const t0 = baseTime + relStart;
        const t1 = baseTime + relEnd;

        const chordGain = audioCtx.createGain();
        chordGain.gain.setValueAtTime(0.0001, t0);
        chordGain.gain.linearRampToValueAtTime(1.0, Math.min(t1, t0 + 0.65));
        chordGain.gain.setValueAtTime(1.0, Math.max(t0 + 0.05, t1 - 0.65));
        chordGain.gain.linearRampToValueAtTime(0.0001, t1);
        chordGain.connect(padBus);

        freqs.forEach((freq, fIdx) => {
          const osc = audioCtx.createOscillator();
          nodes.push(osc);
          osc.type = fIdx === 0 ? 'triangle' : 'sine';
          osc.frequency.setValueAtTime(freq, t0);
          osc.connect(chordGain);
          osc.start(t0);
          osc.stop(t1 + 0.05);
        });
      });

      // Soft glassy scene transition chimes
      for (const [chimeTime, freq, amp] of script.chimes || []) {
        if (chimeTime < startOffset - 0.02) continue;
        const t0 = baseTime + (chimeTime - startOffset);
        const underSpeech = duckWindows.some(([ws, we]) => chimeTime >= ws && chimeTime <= we);
        const peakAmp = Math.min(0.16, amp * (underSpeech ? 0.9 : 1.45));
        const gain = audioCtx.createGain();
        gain.gain.setValueAtTime(0.0001, t0);
        gain.gain.linearRampToValueAtTime(peakAmp, t0 + 0.018);
        gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.95);
        gain.connect(masterGain);

        const osc = audioCtx.createOscillator();
        nodes.push(osc);
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, t0);
        osc.connect(gain);
        osc.start(t0);
        osc.stop(t0 + 1.0);
      }

      // Spoken TTS narration cues
      if (hasNarration) {
        const voiceGain = audioCtx.createGain();
        voiceGain.gain.value = 1.05;
        voiceGain.connect(masterGain);

        for (const cue of narrationCues) {
          const cueEnd = cue.start + cue.duration;
          if (cueEnd <= startOffset + 0.12) continue;
          const src = audioCtx.createBufferSource();
          src.buffer = cue.buffer;
          src.connect(voiceGain);
          nodes.push(src);
          if (cue.start >= startOffset) {
            src.start(baseTime + (cue.start - startOffset));
          } else {
            src.start(baseTime, startOffset - cue.start);
          }
        }
      }

      const autoClose = setTimeout(stop, (remaining + 0.4) * 1000);
      return {
        stream,
        stop() {
          clearTimeout(autoClose);
          stop();
        },
      };
    } catch (err) {
      stop();
      throw err;
    }
  }

  // ── MediaRecorder Video Exporter (True Vertical 720×1280) ───────────────

  function chooseVideoMimeType(withAudio = true) {
    if (typeof root.MediaRecorder === 'undefined' || typeof root.MediaRecorder.isTypeSupported !== 'function') {
      return null;
    }
    const candidates = withAudio ? [
      { mimeType: 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', ext: 'mp4' },
      { mimeType: 'video/mp4;codecs=avc1,mp4a.40.2', ext: 'mp4' },
      { mimeType: 'video/mp4', ext: 'mp4' },
      { mimeType: 'video/webm;codecs=vp9,opus', ext: 'webm' },
      { mimeType: 'video/webm;codecs=vp8,opus', ext: 'webm' },
      { mimeType: 'video/webm', ext: 'webm' },
    ] : [
      { mimeType: 'video/mp4;codecs=avc1.42E01E', ext: 'mp4' },
      { mimeType: 'video/mp4;codecs=avc1', ext: 'mp4' },
      { mimeType: 'video/mp4', ext: 'mp4' },
      { mimeType: 'video/webm;codecs=vp9', ext: 'webm' },
      { mimeType: 'video/webm;codecs=vp8', ext: 'webm' },
      { mimeType: 'video/webm', ext: 'webm' },
    ];
    return candidates.find(c => {
      try { return root.MediaRecorder.isTypeSupported(c.mimeType); } catch { return false; }
    }) || null;
  }

  function makeDownloadFilename(sentence, ext) {
    const slug = cleanText(sentence).replace(/[^\p{L}\p{N}]+/gu, '').slice(0, 14) || 'sentence';
    return `langplay-explainer-${slug}.${ext}`;
  }

  async function exportExplainerVideo(script, options = {}) {
    const withAudio = options.withAudio !== false;
    if (typeof document === 'undefined') throw new Error('DOM canvas is unavailable.');

    const canvas = document.createElement('canvas');
    canvas.width = script.width || WIDTH;
    canvas.height = script.height || HEIGHT;
    const ctx = canvas.getContext('2d');
    if (!ctx || typeof canvas.captureStream !== 'function') {
      throw new Error('Canvas stream capture is unavailable in this browser.');
    }

    const signal = options.signal || null;
    const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;

    let videoStream = null;
    let audioHandle = null;
    let rafId = 0;
    let aborted = false;
    let settleRender = null;
    let recorder = null;
    const cleanup = () => {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      if (audioHandle) {
        try { audioHandle.stop(); } catch {}
      } else if (options.audioContext) {
        try { options.audioContext.close?.(); } catch {}
      }
      if (videoStream) {
        for (const track of videoStream.getTracks()) track.stop();
      }
      if (audioHandle?.stream) {
        for (const track of audioHandle.stream.getTracks()) track.stop();
      }
    };

    const onAbort = () => {
      aborted = true;
      if (settleRender) {
        const resolve = settleRender;
        settleRender = null;
        resolve();
      }
      if (recorder && recorder.state === 'recording') {
        try { recorder.stop(); } catch {}
      }
      cleanup();
    };

    let abortListenerAdded = false;
    try {
      if (signal) {
        if (signal.aborted) throw new Error('Export cancelled.');
        signal.addEventListener('abort', onAbort, { once: true });
        abortListenerAdded = true;
      }

      renderExplainerFrame(ctx, script, 0);
      videoStream = canvas.captureStream(script.fps || FPS);
      audioHandle = withAudio
        ? startExplainerAudio(script, { toStream: true, toSpeakers: false, startOffset: 0, audioContext: options.audioContext })
        : { stream: null, stop() {} };
      const audioTracks = audioHandle.stream ? audioHandle.stream.getAudioTracks() : [];
      const hasAudio = audioTracks.length > 0;

      const format = chooseVideoMimeType(hasAudio);
      if (!format) throw new Error('Video recording is not supported in this browser.');

      const tracks = [...videoStream.getVideoTracks(), ...audioTracks];
      const combinedStream = new root.MediaStream(tracks);
      recorder = new root.MediaRecorder(combinedStream, {
        mimeType: format.mimeType,
        videoBitsPerSecond: 3_600_000,
      });

      const chunks = [];
      recorder.ondataavailable = event => {
        if (event.data && event.data.size > 0) chunks.push(event.data);
      };

      const stopped = new Promise((resolve, reject) => {
        recorder.onstop = () => resolve();
        recorder.onerror = event => reject(event.error || new Error('Video encoding failed.'));
      });

      recorder.start(250);
      const startMs = performance.now();
      const totalMs = script.duration * 1000;

      await new Promise(resolve => {
        settleRender = resolve;
        function finish() {
          if (!settleRender) return;
          const done = settleRender;
          settleRender = null;
          done();
        }
        function step() {
          if (aborted) return finish();
          const elapsedMs = performance.now() - startMs;
          const t = Math.min(script.duration, elapsedMs / 1000);
          renderExplainerFrame(ctx, script, t);
          if (onProgress) onProgress(clamp(elapsedMs / totalMs));
          if (elapsedMs >= totalMs) {
            renderExplainerFrame(ctx, script, script.duration);
            return finish();
          }
          rafId = requestAnimationFrame(step);
        }
        rafId = requestAnimationFrame(step);
      });

      if (recorder.state === 'recording') recorder.stop();
      await stopped;
      if (aborted) throw new Error('Export cancelled.');

      const blob = new Blob(chunks, { type: format.mimeType });
      if (!blob.size) throw new Error('Recorded video was empty.');
      return {
        blob,
        mimeType: format.mimeType,
        extension: format.ext,
        filename: makeDownloadFilename(script.sentence, format.ext),
        width: canvas.width,
        height: canvas.height,
        duration: script.duration,
      };
    } finally {
      if (signal && abortListenerAdded) signal.removeEventListener('abort', onAbort);
      cleanup();
    }
  }

  const api = Object.freeze({
    WIDTH,
    HEIGHT,
    FPS,
    ASPECT_RATIO,
    buildExplainerScript,
    buildTtsCueSpecs,
    applyNarrationToScript,
    prepareExplainerNarration,
    renderExplainerFrame,
    startExplainerAudio,
    chooseVideoMimeType,
    makeDownloadFilename,
    exportExplainerVideo,
  });

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.LinguaPlayExplainerVideo = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
