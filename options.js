/**
 * LinguaPlay Chrome Extension — Options Script (options.js)
 */

// Display labels from 9Router's public provider registry (0.5.112). These do not
// determine access or membership; new and custom prefixes still appear as-is.
// https://github.com/decolua/9router/blob/master/src/shared/constants/providers.js
const ROUTER_PROVIDER_NAMES = Object.freeze({
  "gc": "Gemini CLI",
  "kr": "Kiro AI",
  "mmf": "MiMo Code Free",
  "oc": "OpenCode Free",
  "bpm": "BytePlus ModelArk",
  "cf": "Cloudflare",
  "coqui": "Coqui TTS",
  "edge-tts": "Edge TTS",
  "gemini": "Gemini",
  "google-tts": "Google TTS",
  "kimchi": "Kimchi",
  "local-device": "Local Device",
  "nvidia": "NVIDIA NIM",
  "ollama": "Ollama Cloud",
  "openrouter": "OpenRouter",
  "searxng": "SearXNG",
  "tortoise": "Tortoise TTS",
  "vx": "Vertex AI",
  "af": "API.airforce",
  "bzl": "Bazaarlink",
  "kgw": "Kilo Gateway",
  "ps": "Poolside",
  "agnes": "Agnes AI",
  "nous": "Nous Research",
  "ag": "Antigravity",
  "cc": "Claude Code",
  "cl": "Cline",
  "clinepass": "ClinePass",
  "cbcn": "CodeBuddy CN",
  "cx": "OpenAI Codex",
  "cu": "Cursor IDE",
  "gh": "GitHub Copilot",
  "glm": "Zai GLM Coding",
  "gcli": "Grok CLI (Grok Build)",
  "if": "iFlow AI",
  "kc": "Kilo Code",
  "kimi": "Kimi",
  "qdcn": "Qoder CN",
  "qd": "Qoder",
  "xai": "xAI (Grok)",
  "mimo": "Xiaomi MiMo",
  "cbai": "CodeBuddy",
  "zd": "Zed",
  "muse": "Muse (Meta Model API)",
  "mm": "MiniMax Code",
  "mmg": "MiniMax Code (Global)",
  "alicode-intl": "Alibaba Coding",
  "alicode": "Alibaba",
  "anthropic": "Anthropic",
  "aai": "AssemblyAI",
  "polly": "AWS Polly",
  "azure": "Azure OpenAI",
  "bfl": "Black Forest Labs",
  "bb": "Blackbox AI",
  "brave": "Brave Search",
  "cartesia": "Cartesia",
  "cerebras": "Cerebras",
  "ch": "Chutes AI",
  "cohere": "Cohere",
  "comfyui": "ComfyUI",
  "cmc": "Command Code",
  "dg": "Deepgram",
  "ds": "DeepSeek",
  "el": "ElevenLabs",
  "exa": "Exa",
  "fal": "Fal.ai",
  "fl": "Featherless",
  "firecrawl": "Firecrawl",
  "fireworks": "Fireworks AI",
  "glm-cn": "GLM (China)",
  "gpse": "Google PSE",
  "groq": "Groq",
  "hf": "HuggingFace",
  "hyp": "Hyperbolic",
  "inworld": "Inworld TTS",
  "jina": "Jina AI",
  "jina-reader": "Jina Reader",
  "linkup": "Linkup",
  "minimax-cn": "Minimax (China)",
  "minimax": "Minimax Coding",
  "mistral": "Mistral",
  "nb": "NanoBanana API",
  "nebius": "Nebius AI",
  "ollama-local": "Ollama Local",
  "ollama-search": "Ollama Search",
  "openai": "OpenAI",
  "ocg": "OpenCode Go",
  "ocz": "OpenCode Zen",
  "pplx": "Perplexity",
  "pa": "Perplexity Agent",
  "playht": "PlayHT",
  "recraft": "Recraft",
  "runway": "Runway ML",
  "sdwebui": "SD WebUI",
  "searchapi": "SearchAPI",
  "serper": "Serper",
  "siliconflow": "SiliconFlow",
  "sensenova": "SenseNova",
  "stability": "Stability AI",
  "tavily": "Tavily",
  "together": "Together AI",
  "topaz": "Topaz",
  "venice": "Venice AI",
  "vercel": "Vercel AI Gateway",
  "vxp": "Vertex Partner",
  "ark": "Volcengine Ark",
  "voyage": "Voyage AI",
  "xmtp": "Xiaomi MiMo (Token Plan)",
  "youcom": "You.com Search",
  "alims-intl": "Alibaba Studio",
  "qianfan": "Baidu Qianfan",
  "bm": "BluesMinds",
  "llm7": "LLM7",
  "samba": "SambaNova",
  "hunyuan": "Tencent Hunyuan",
  "morph": "Morph",
  "tokenrouter": "TokenRouter",
  "selfhosted-stt": "Self-hosted STT",
  "selfhosted-tts": "Self-hosted TTS",
  "selfhosted-embedding": "Self-hosted Embedding",
  "fish": "Fish Audio",
  "alitp-intl": "Alibaba Token Plan",
  "xquik": "Xquik",
  "tokenharbor": "Token Harbor",
  "dahl": "Dahl Inference",
  "atria": "Atria Dawn",
  "bai": "B.AI",
  "tinyfish": "TinyFish",
  "v1m": "v1m (System One)",
  "br": "AWS Bedrock",
  "brx": "AWS Bedrock (xAI)",
  "veo-free": "Veo AI Free Web",
  "rc": "Runcrate",
  "nace": "Nace Drex",
  "gw": "Grok Web (Subscription)",
  "pw": "Perplexity Web (Pro/Max)",
  "deepseek-web": "DeepSeek Web",
  "gemini-web": "Gemini Web",
  "muse-web": "Muse Web",
  "chatgpt-web": "ChatGPT Web",
  "uc": "UC Web"
});

document.addEventListener('DOMContentLoaded', () => {
  const routerUrl = document.getElementById('9router-url');
  const routerKey = document.getElementById('9router-key');
  const routerModel = document.getElementById('9router-model');
  const routerEffort = document.getElementById('9router-effort');
  const routerTokenBudget = document.getElementById('9router-token-budget');
  const effortLevels = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
  const routerModels = document.getElementById('9router-models');
  const routerProviderSearch = document.getElementById('9router-provider-search');
  const routerProvider = document.getElementById('9router-provider');
  const routerProviderHelp = document.getElementById('9router-provider-help');
  const loadRouterModelsBtn = document.getElementById('load-9router-models-btn');
  const testRouterBtn = document.getElementById('test-9router-btn');
  const routerStatusText = document.getElementById('9router-status-text');
  const serverUrl = document.getElementById('server-url');
  const autoStartServer = document.getElementById('auto-start-server');
  const voiceAgentUrl = document.getElementById('voice-agent-url');
  const voiceAgentAutoPause = document.getElementById('voice-agent-autopause');
  const voiceAgentTriggerMode = document.getElementById('voice-agent-trigger-mode');
  const voiceAgentTriggerKeyField = document.getElementById('voice-agent-trigger-key-field');
  const voiceAgentTriggerKeyInput = document.getElementById('voice-agent-trigger-key');
  const voiceAgentTriggerKeyBtn = document.getElementById('voice-agent-trigger-key-btn');
  const voiceAgentTriggerKeyReset = document.getElementById('voice-agent-trigger-key-reset');
  const voiceAgentTriggerKeyHelp = document.getElementById('voice-agent-trigger-key-help');
  const voiceAgentAutoStart = document.getElementById('voice-agent-autostart');
  const voiceAgentHelper = globalThis.LinguaPlayVoiceAgent || {};
  const normalizeTriggerMode = voiceAgentHelper.normalizeVoiceTriggerMode || (v => ['always', 'push_to_talk', 'toggle_key'].includes(v) ? v : 'always');
  const normalizeTriggerKey = voiceAgentHelper.normalizeVoiceTriggerKey || (v => (typeof v === 'string' && v.trim()) ? v.trim() : 'KeyV');
  const formatTriggerKey = voiceAgentHelper.formatVoiceTriggerKey || (v => String(v || 'KeyV').replace(/^Key/, ''));
  let voiceAgentTriggerKeyCode = 'KeyV';
  let capturingVoiceTriggerKey = false;
  const localAiMode = document.getElementById('local-ai-mode');
  const localAiModes = ['voice_only', 'hybrid', 'all'];
  const testVoiceAgentBtn = document.getElementById('test-voice-agent-btn');
  const voiceAgentStatusText = document.getElementById('voice-agent-status-text');
  const ankiDeck = document.getElementById('anki-deck');
  const ankiConnectUrl = document.getElementById('ankiconnect-url');
  const readingMode = document.getElementById('reading-mode');
  const jimakuKey = document.getElementById('jimaku-key');
  const sentenceMeaning = document.getElementById('sentence-meaning');
  const captionFields = {
    horizontal: document.getElementById('caption-horizontal'),
    vertical: document.getElementById('caption-vertical'),
    opacity: document.getElementById('caption-opacity')
  };
  const cardScreenshot = document.getElementById('card-screenshot');
  const cardAudio = document.getElementById('card-audio');
  const ankiCardFields = {
    furigana: document.getElementById('anki-card-furigana'),
    romaji: document.getElementById('anki-card-romaji'),
    coverage: document.getElementById('anki-card-coverage'),
    jpSize: document.getElementById('anki-card-jp-size'),
    furiganaScale: document.getElementById('anki-card-furi-scale'),
    romajiSize: document.getElementById('anki-card-romaji-size'),
    enSize: document.getElementById('anki-card-en-size'),
    lineHeight: document.getElementById('anki-card-line-height'),
    appearance: document.getElementById('anki-card-appearance'),
    questionLayout: document.getElementById('anki-card-layout'),
    translation: document.getElementById('anki-card-translation'),
    audioPosition: document.getElementById('anki-card-audio-position'),
    grammarNote: document.getElementById('anki-card-grammar-note'),
    sourceLink: document.getElementById('anki-card-source-link'),
    updateExisting: document.getElementById('anki-card-update-existing'),
    customTags: document.getElementById('anki-card-tags')
  };
  const savedCardCounter = document.getElementById('saved-card-counter');
  
  const testServerBtn = document.getElementById('test-server-btn');
  const serverStatusText = document.getElementById('server-status-text');
  const testAnkiBtn = document.getElementById('test-anki-btn');
  const ankiStatusText = document.getElementById('anki-status-text');
  
  const exportTsvBtn = document.getElementById('export-tsv-btn');
  const clearCardsBtn = document.getElementById('clear-cards-btn');
  const saveSettingsBtn = document.getElementById('save-settings-btn');
  const saveToast = document.getElementById('save-toast');
  const saveState = document.getElementById('settings-save-state');
  let savedFormState = null;
  let savedCaptionAppearance;
  const captionEditsDuringSave = new Set();
  let isSaving = false;
  let saveError = null;
  let routerModelIds = new Set();
  let routerProviders = new Map();
  let modelProviders = new Map();
  let selectedProvider = '';
  let catalogPlaceholder = 'Load models to choose a provider';
  let activeRouterCheck = null;

  function normalizeCardSettings(raw) {
    if (globalThis.LinguaPlayAnkiCard?.normalizeAnkiCardSettings) {
      return globalThis.LinguaPlayAnkiCard.normalizeAnkiCardSettings(raw);
    }
    const src = raw && typeof raw === 'object' ? raw : {};
    return {
      furigana: src.furigana || 'always',
      romaji: src.romaji || 'always',
      coverage: src.coverage || 'sentence',
      jpSize: Number(src.jpSize) || 28,
      furiganaScale: Number(src.furiganaScale) || 58,
      romajiSize: Number(src.romajiSize) || 18,
      enSize: Number(src.enSize) || 16,
      lineHeight: src.lineHeight || 'comfortable',
      appearance: src.appearance || 'system',
      questionLayout: src.questionLayout || 'sentence',
      translation: src.translation || 'answer',
      audioPosition: src.audioPosition || 'answer',
      grammarNote: src.grammarNote !== false,
      sourceLink: src.sourceLink !== false,
      updateExisting: src.updateExisting !== false,
      customTags: typeof src.customTags === 'string' ? src.customTags.trim() : ''
    };
  }

  function applyCardSettingsToForm(raw) {
    const s = normalizeCardSettings(raw);
    if (ankiCardFields.furigana) ankiCardFields.furigana.value = s.furigana;
    if (ankiCardFields.romaji) ankiCardFields.romaji.value = s.romaji;
    if (ankiCardFields.coverage) ankiCardFields.coverage.value = s.coverage;
    if (ankiCardFields.jpSize) ankiCardFields.jpSize.value = String(s.jpSize);
    if (ankiCardFields.furiganaScale) ankiCardFields.furiganaScale.value = String(s.furiganaScale);
    if (ankiCardFields.romajiSize) ankiCardFields.romajiSize.value = String(s.romajiSize);
    if (ankiCardFields.enSize) ankiCardFields.enSize.value = String(s.enSize);
    if (ankiCardFields.lineHeight) ankiCardFields.lineHeight.value = s.lineHeight;
    if (ankiCardFields.appearance) ankiCardFields.appearance.value = s.appearance;
    if (ankiCardFields.questionLayout) ankiCardFields.questionLayout.value = s.questionLayout;
    if (ankiCardFields.translation) ankiCardFields.translation.value = s.translation;
    if (ankiCardFields.audioPosition) ankiCardFields.audioPosition.value = s.audioPosition;
    if (ankiCardFields.grammarNote) ankiCardFields.grammarNote.checked = s.grammarNote;
    if (ankiCardFields.sourceLink) ankiCardFields.sourceLink.checked = s.sourceLink;
    if (ankiCardFields.updateExisting) ankiCardFields.updateExisting.checked = s.updateExisting;
    if (ankiCardFields.customTags) ankiCardFields.customTags.value = s.customTags;
  }

  function readCardSettingsFromForm() {
    return normalizeCardSettings({
      furigana: ankiCardFields.furigana?.value,
      romaji: ankiCardFields.romaji?.value,
      coverage: ankiCardFields.coverage?.value,
      jpSize: ankiCardFields.jpSize?.value,
      furiganaScale: ankiCardFields.furiganaScale?.value,
      romajiSize: ankiCardFields.romajiSize?.value,
      enSize: ankiCardFields.enSize?.value,
      lineHeight: ankiCardFields.lineHeight?.value,
      appearance: ankiCardFields.appearance?.value,
      questionLayout: ankiCardFields.questionLayout?.value,
      translation: ankiCardFields.translation?.value,
      audioPosition: ankiCardFields.audioPosition?.value,
      grammarNote: ankiCardFields.grammarNote ? ankiCardFields.grammarNote.checked !== false : true,
      sourceLink: ankiCardFields.sourceLink ? ankiCardFields.sourceLink.checked !== false : true,
      updateExisting: ankiCardFields.updateExisting ? ankiCardFields.updateExisting.checked !== false : true,
      customTags: ankiCardFields.customTags?.value || ''
    });
  }

  // 1. Load saved settings
  chrome.storage.local.get([
    'linguaplay_9router_url',
    'linguaplay_9router_key',
    'linguaplay_9router_model',
    'linguaplay_9router_effort',
    'linguaplay_9router_token_budget',
    'linguaplay_server_url',
    'linguaplay_auto_start_server',
    'linguaplay_voice_agent_url',
    'linguaplay_voice_agent_autopause',
    'linguaplay_voice_agent_trigger_mode',
    'linguaplay_voice_agent_trigger_key',
    'linguaplay_voice_agent_autostart',
    'linguaplay_local_ai_mode',
    'linguaplay_anki_deck',
    'linguaplay_ankiconnect_url',
    'linguaplay_reading_mode',
    'linguaplay_jimaku_key',
    'linguaplay_sentence_meaning',
    'linguaplay_caption_position',
    'linguaplay_caption_opacity',
    'linguaplay_card_screenshot',
    'linguaplay_card_audio',
    'linguaplay_anki_card_settings',
    'linguaplay_cards'
  ], (res) => {
    if (res.linguaplay_9router_url) routerUrl.value = res.linguaplay_9router_url;
    if (res.linguaplay_9router_key) routerKey.value = res.linguaplay_9router_key;
    if (res.linguaplay_9router_model) routerModel.value = res.linguaplay_9router_model;
    routerEffort.value = effortLevels.includes(res.linguaplay_9router_effort) ? res.linguaplay_9router_effort : '';
    routerTokenBudget.value = Number.isInteger(res.linguaplay_9router_token_budget) && res.linguaplay_9router_token_budget >= 512 && res.linguaplay_9router_token_budget <= 16384 ? String(res.linguaplay_9router_token_budget) : '';
    if (res.linguaplay_server_url) serverUrl.value = res.linguaplay_server_url;
    autoStartServer.checked = res.linguaplay_auto_start_server !== false;
    if (voiceAgentUrl && res.linguaplay_voice_agent_url) voiceAgentUrl.value = res.linguaplay_voice_agent_url;
    if (voiceAgentAutoPause) voiceAgentAutoPause.checked = res.linguaplay_voice_agent_autopause !== false;
    if (voiceAgentTriggerMode) voiceAgentTriggerMode.value = normalizeTriggerMode(res.linguaplay_voice_agent_trigger_mode);
    voiceAgentTriggerKeyCode = normalizeTriggerKey(res.linguaplay_voice_agent_trigger_key);
    syncVoiceTriggerUi();
    if (voiceAgentAutoStart) voiceAgentAutoStart.checked = res.linguaplay_voice_agent_autostart === true;
    if (localAiMode) localAiMode.value = localAiModes.includes(res.linguaplay_local_ai_mode) ? res.linguaplay_local_ai_mode : 'voice_only';
    if (res.linguaplay_anki_deck) ankiDeck.value = res.linguaplay_anki_deck;
    if (res.linguaplay_ankiconnect_url) ankiConnectUrl.value = res.linguaplay_ankiconnect_url;
    if (res.linguaplay_reading_mode) readingMode.value = res.linguaplay_reading_mode;
    if (res.linguaplay_jimaku_key) jimakuKey.value = res.linguaplay_jimaku_key;
    sentenceMeaning.checked = res.linguaplay_sentence_meaning !== false;
    applySavedCaptionAppearance({
      ...normalizeCaptionPosition(res.linguaplay_caption_position),
      opacity: normalizeCaptionOpacity(res.linguaplay_caption_opacity)
    });
    cardScreenshot.checked = res.linguaplay_card_screenshot !== false;
    cardAudio.checked = res.linguaplay_card_audio !== false;
    applyCardSettingsToForm(res.linguaplay_anki_card_settings);

    const cards = res.linguaplay_cards || [];
    savedCardCounter.textContent = `${cards.length} card${cards.length === 1 ? '' : 's'} in storage`;
    savedFormState = formState();
    updateSaveState();
    updateReadingPreview();
    globalThis.LinguaPlayAnkiCardSettings?.syncFromForm?.();
    // Discovery is read-only and never opens a host-permission prompt on page load.
    void checkRouter(true, false);
  });

  function isCaptionPercent(value) {
    return Number.isInteger(value) && value >= 0 && value <= 100;
  }

  function normalizeCaptionPosition(value) {
    return isCaptionPercent(value?.horizontal) && isCaptionPercent(value?.vertical)
      ? { horizontal: value.horizontal, vertical: value.vertical }
      : { horizontal: 50, vertical: 0 };
  }

  function normalizeCaptionOpacity(value) {
    return isCaptionPercent(value) ? value : 18;
  }

  function applySavedCaptionAppearance(values) {
    for (const [name, value] of Object.entries(values)) {
      const field = captionFields[name];
      if (!savedCaptionAppearance || (
        !captionEditsDuringSave.has(name) && Number(field.value) === savedCaptionAppearance[name]
      )) field.value = value;
    }
    savedCaptionAppearance = { ...savedCaptionAppearance, ...values };
    updateCaptionOutputs();
  }

  function readCaptionAppearance() {
    return {
      horizontal: Number(captionFields.horizontal.value),
      vertical: Number(captionFields.vertical.value),
      opacity: Number(captionFields.opacity.value)
    };
  }

  function updateCaptionOutputs() {
    const suffixes = { horizontal: '% from left', vertical: '% from bottom', opacity: '%' };
    for (const [name, field] of Object.entries(captionFields)) {
      document.getElementById(`caption-${name}-value`).textContent = field.value + suffixes[name];
    }
  }

  function formState() {
    return JSON.stringify([routerUrl.value.trim(), routerKey.value.trim(), routerModel.value.trim(), routerEffort.value, routerTokenBudget.value.trim(),
      serverUrl.value.trim(), autoStartServer.checked,
      voiceAgentUrl?.value.trim() || 'http://127.0.0.1:8787', voiceAgentAutoPause ? voiceAgentAutoPause.checked : true,
      voiceAgentTriggerMode ? voiceAgentTriggerMode.value : 'always', voiceAgentTriggerKeyCode,
      voiceAgentAutoStart ? voiceAgentAutoStart.checked : false,
      localAiMode ? localAiMode.value : 'voice_only',
      ankiDeck.value.trim(), ankiConnectUrl.value.trim(), readingMode.value,
      jimakuKey.value.trim(), sentenceMeaning.checked, cardScreenshot.checked, cardAudio.checked, readCardSettingsFromForm()]);
  }

  function pendingCaptionEdits() {
    return Object.entries(readCaptionAppearance()).filter(([name, value]) => value !== savedCaptionAppearance?.[name]);
  }

  chrome.storage.onChanged?.addListener((changes, area) => {
    if (area !== 'local' || !savedCaptionAppearance) return;
    const position = changes.linguaplay_caption_position;
    const opacity = changes.linguaplay_caption_opacity;
    if (!position && !opacity) return;
    applySavedCaptionAppearance({
      ...(position && normalizeCaptionPosition(position.newValue)),
      ...(opacity && { opacity: normalizeCaptionOpacity(opacity.newValue) })
    });
    updateSaveState();
  });

  function updateSaveState() {
    const dirty = savedFormState !== null && (formState() !== savedFormState || pendingCaptionEdits().length > 0);
    const text = isSaving ? 'Saving settings…' : saveError ? 'Could not save changes' : dirty ? 'Unsaved changes' : 'No pending changes';
    if (saveState.textContent !== text) saveState.textContent = text;
    saveState.style.color = saveError ? 'var(--status-error)' : dirty ? 'var(--status-busy)' : 'var(--muted)';
    saveSettingsBtn.disabled = isSaving;
  }

  function formChanged() {
    saveError = null;
    updateSaveState();
  }

  function updateReadingPreview() {
    const mode = ['furigana', 'romaji', 'hidden'].includes(readingMode.value) ? readingMode.value : 'furigana';
    for (const name of ['furigana', 'romaji', 'hidden']) {
      document.getElementById(`preview-${name}`).hidden = name !== mode;
      document.getElementById(`reading-example-${name}`).hidden = name !== mode;
    }
    document.getElementById('reading-preview-label').textContent = { furigana: 'Furigana', romaji: 'Romaji', hidden: 'Japanese only' }[mode];
  }

  readingMode.addEventListener('change', () => { updateReadingPreview(); formChanged(); });
  autoStartServer.addEventListener('change', formChanged);
  jimakuKey.addEventListener('input', formChanged);
  sentenceMeaning.addEventListener('change', formChanged);
  for (const [name, field] of Object.entries(captionFields)) {
    field.addEventListener('input', () => {
      if (isSaving) captionEditsDuringSave.add(name);
      updateCaptionOutputs();
      formChanged();
    });
  }
  cardScreenshot.addEventListener('change', formChanged);
  cardAudio.addEventListener('change', formChanged);
  for (const field of [serverUrl, voiceAgentUrl, ankiDeck, ankiConnectUrl]) {
    if (field) field.addEventListener('input', formChanged);
  }
  function syncVoiceTriggerUi() {
    const mode = voiceAgentTriggerMode ? normalizeTriggerMode(voiceAgentTriggerMode.value) : 'always';
    const keyEnabled = mode !== 'always';
    if (voiceAgentTriggerKeyInput) {
      voiceAgentTriggerKeyInput.value = capturingVoiceTriggerKey ? 'Press a key…' : formatTriggerKey(voiceAgentTriggerKeyCode);
      voiceAgentTriggerKeyInput.disabled = !keyEnabled;
    }
    if (voiceAgentTriggerKeyBtn) {
      voiceAgentTriggerKeyBtn.disabled = !keyEnabled;
      voiceAgentTriggerKeyBtn.textContent = capturingVoiceTriggerKey ? 'Cancel' : 'Change key';
    }
    if (voiceAgentTriggerKeyReset) {
      voiceAgentTriggerKeyReset.disabled = !keyEnabled || voiceAgentTriggerKeyCode === 'KeyV';
    }
    if (voiceAgentTriggerKeyField?.classList) {
      if (keyEnabled) voiceAgentTriggerKeyField.classList.remove('is-muted');
      else voiceAgentTriggerKeyField.classList.add('is-muted');
    }
    if (voiceAgentTriggerKeyHelp && !capturingVoiceTriggerKey) {
      voiceAgentTriggerKeyHelp.textContent = keyEnabled
        ? 'Click Change key, then press any key (Esc cancels). Ignored while typing in inputs.'
        : 'Switch Voice trigger mode above to push-to-talk or key toggle to use a trigger key.';
    }
  }

  function stopCapturingVoiceTriggerKey() {
    if (!capturingVoiceTriggerKey) return;
    capturingVoiceTriggerKey = false;
    syncVoiceTriggerUi();
  }

  if (voiceAgentTriggerMode) {
    voiceAgentTriggerMode.addEventListener('change', () => {
      stopCapturingVoiceTriggerKey();
      syncVoiceTriggerUi();
      formChanged();
    });
  }
  if (voiceAgentTriggerKeyBtn) {
    voiceAgentTriggerKeyBtn.addEventListener('click', () => {
      capturingVoiceTriggerKey = !capturingVoiceTriggerKey;
      syncVoiceTriggerUi();
      if (capturingVoiceTriggerKey && voiceAgentTriggerKeyHelp) {
        voiceAgentTriggerKeyHelp.textContent = 'Press the key you want to trigger Live Voice (Esc cancels)…';
      }
    });
  }
  if (voiceAgentTriggerKeyReset) {
    voiceAgentTriggerKeyReset.addEventListener('click', () => {
      stopCapturingVoiceTriggerKey();
      if (voiceAgentTriggerKeyCode !== 'KeyV') {
        voiceAgentTriggerKeyCode = 'KeyV';
        syncVoiceTriggerUi();
        formChanged();
      }
    });
  }
  document.addEventListener('keydown', (e) => {
    if (!capturingVoiceTriggerKey) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === 'Escape') {
      stopCapturingVoiceTriggerKey();
      return;
    }
    const normalized = normalizeTriggerKey(e.code);
    if (normalized !== e.code) {
      if (voiceAgentTriggerKeyHelp) voiceAgentTriggerKeyHelp.textContent = 'Unsupported key. Pick a letter, digit, Space, Backquote, F1–F12, or modifier key.';
      return;
    }
    voiceAgentTriggerKeyCode = normalized;
    capturingVoiceTriggerKey = false;
    syncVoiceTriggerUi();
    formChanged();
  }, true);

  if (voiceAgentAutoPause) voiceAgentAutoPause.addEventListener('change', formChanged);
  if (voiceAgentAutoStart) voiceAgentAutoStart.addEventListener('change', formChanged);
  if (localAiMode) localAiMode.addEventListener('change', formChanged);
  for (const [key, field] of Object.entries(ankiCardFields)) {
    if (!field) continue;
    const evt = ['jpSize', 'furiganaScale', 'romajiSize', 'enSize', 'customTags'].includes(key) ? 'input' : 'change';
    field.addEventListener(evt, formChanged);
    if (evt === 'input') field.addEventListener('change', formChanged);
  }
  for (const id of ['open-setup-guide', 'nav-setup-guide']) {
    document.getElementById(id).addEventListener('click', () => { document.getElementById('setup-guide').open = true; });
  }

  async function allowEndpointAccess(urls) {
    const origins = new Set();
    for (const value of urls) {
      const endpoint = new URL(value);
      if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password) {
        throw new Error('Use an HTTP or HTTPS endpoint URL without embedded credentials');
      }
      // HTTP loopback access is declared in the manifest, on every port.
      if (endpoint.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(endpoint.hostname)) continue;
      origins.add(`${endpoint.protocol}//${endpoint.hostname}/*`);
    }
    const missing = [];
    for (const origin of origins) {
      if (!await chrome.permissions.contains({origins: [origin]})) missing.push(origin);
    }
    if (missing.length && !await chrome.permissions.request({origins: missing})) {
      throw new Error('Endpoint access was not allowed. Settings were not saved.');
    }
  }

  async function allowEndpoint(endpoint) {
    return allowEndpointAccess([endpoint.href]);
  }

  function getRouterEndpoint() {
    const endpoint = new URL(routerUrl.value.trim() || 'http://127.0.0.1:20128/v1');
    if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password) {
      throw new Error('Use an HTTP or HTTPS endpoint URL without embedded credentials');
    }
    endpoint.pathname = endpoint.pathname.replace(/\/+$/, '').replace(/\/chat\/completions$/, '') || '/v1';
    endpoint.search = ''; endpoint.hash = '';
    return endpoint;
  }

  // 2. Save settings
  function getTokenBudget() {
    if (!routerTokenBudget.value.trim()) return null;
    const value = Number(routerTokenBudget.value);
    if (!Number.isInteger(value) || value < 512 || value > 16384) throw new Error('Response token budget must be a whole number from 512 to 16384.');
    return value;
  }

  saveSettingsBtn.addEventListener('click', async () => {
    if (isSaving || !savedCaptionAppearance) return;
    isSaving = true;
    saveError = null;
    updateSaveState();
    const submittedFormState = formState();
    const captionEdits = Object.fromEntries(pendingCaptionEdits());
    let submittedValues;
    try {
      const endpoint = getRouterEndpoint();
      submittedValues = {
        linguaplay_9router_url: endpoint.href,
        linguaplay_9router_key: routerKey.value.trim(),
        linguaplay_9router_model: routerModel.value.trim(),
        linguaplay_9router_effort: effortLevels.includes(routerEffort.value) ? routerEffort.value : '',
        linguaplay_9router_token_budget: getTokenBudget(),
        linguaplay_server_url: serverUrl.value.trim() || 'http://127.0.0.1:8000',
        linguaplay_auto_start_server: autoStartServer.checked,
        linguaplay_voice_agent_url: voiceAgentUrl?.value.trim() || 'http://127.0.0.1:8787',
        linguaplay_voice_agent_autopause: voiceAgentAutoPause ? voiceAgentAutoPause.checked : true,
        linguaplay_voice_agent_trigger_mode: voiceAgentTriggerMode ? normalizeTriggerMode(voiceAgentTriggerMode.value) : 'always',
        linguaplay_voice_agent_trigger_key: normalizeTriggerKey(voiceAgentTriggerKeyCode),
        linguaplay_voice_agent_autostart: voiceAgentAutoStart ? voiceAgentAutoStart.checked : false,
        linguaplay_local_ai_mode: localAiMode && localAiModes.includes(localAiMode.value) ? localAiMode.value : 'voice_only',
        linguaplay_anki_deck: ankiDeck.value.trim() || 'LinguaPlay',
        linguaplay_ankiconnect_url: ankiConnectUrl.value.trim() || 'http://127.0.0.1:8765',
        linguaplay_reading_mode: readingMode.value,
        linguaplay_jimaku_key: jimakuKey.value.trim(),
        linguaplay_sentence_meaning: sentenceMeaning.checked,
        linguaplay_card_screenshot: cardScreenshot.checked,
        linguaplay_card_audio: cardAudio.checked,
        linguaplay_anki_card_settings: readCardSettingsFromForm()
      };
      await allowEndpointAccess([endpoint.href, submittedValues.linguaplay_server_url, submittedValues.linguaplay_voice_agent_url, submittedValues.linguaplay_ankiconnect_url]);
    } catch (error) {
      routerStatusText.textContent = error.message;
      routerStatusText.style.color = 'var(--status-error)';
      saveToast.textContent = `${error.message}`;
      saveToast.classList.add('show');
      isSaving = false;
      captionEditsDuringSave.clear();
      saveError = error.message;
      updateSaveState();
      return;
    }
    if ('horizontal' in captionEdits || 'vertical' in captionEdits) {
      submittedValues.linguaplay_caption_position = {
        horizontal: captionEdits.horizontal ?? savedCaptionAppearance.horizontal,
        vertical: captionEdits.vertical ?? savedCaptionAppearance.vertical
      };
    }
    if ('opacity' in captionEdits) submittedValues.linguaplay_caption_opacity = captionEdits.opacity;
    chrome.storage.local.set(submittedValues, () => {
      const error = chrome.runtime?.lastError;
      isSaving = false;
      saveError = error ? error.message : null;
      if (!error) {
        savedFormState = submittedFormState;
        applySavedCaptionAppearance({
          ...submittedValues.linguaplay_caption_position,
          ...('opacity' in captionEdits && { opacity: captionEdits.opacity })
        });
      }
      captionEditsDuringSave.clear();
      updateSaveState();
      saveToast.textContent = error ? `Settings write failed: ${error.message}` : 'Settings saved successfully.';
      saveToast.classList.add('show');
      setTimeout(() => saveToast.classList.remove('show'), 2500);
    });
  });

  function cancelRouterCheck() {
    const previous = activeRouterCheck;
    activeRouterCheck = null;
    previous?.controller.abort();
    loadRouterModelsBtn.disabled = false;
    testRouterBtn.disabled = false;
  }

  function syncModelPicker() {
    const model = routerModel.value.trim();
    routerModels.value = routerModelIds.has(model) ? model : '';
  }

  function renderModelPicker(ids, placeholderText) {
    routerModelIds = new Set(ids);
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = placeholderText;
    placeholder.disabled = true;
    routerModels.replaceChildren(placeholder);
    for (const id of ids) {
      const option = document.createElement('option');
      option.value = id;
      option.textContent = id;
      routerModels.appendChild(option);
    }
    routerModels.disabled = ids.length === 0;
    syncModelPicker();
  }

  function currentModelProvider() {
    const model = routerModel.value.trim();
    const exact = modelProviders.get(model);
    if (exact) return exact;
    const prefix = model.includes('/') ? `provider:${model.slice(0, model.indexOf('/'))}` : '';
    return routerProviders.has(prefix) ? prefix : '';
  }

  function renderProviderModels() {
    const provider = routerProviders.get(selectedProvider);
    renderModelPicker(provider?.models || [], provider
      ? `Choose from ${provider.models.length} model${provider.models.length === 1 ? '' : 's'}`
      : routerProviders.size ? 'Choose a provider above' : catalogPlaceholder);
  }

  function renderProviderMenu() {
    const normalize = value => value.toLowerCase().replace(/[\s_-]+/g, '');
    const query = normalize(routerProviderSearch.value.trim());
    const providers = [...routerProviders.entries()]
      .filter(([, provider]) => normalize(`${provider.name} ${provider.prefix}`).includes(query))
      .sort((a, b) => a[1].name.localeCompare(b[1].name) || a[0].localeCompare(b[0]));
    if (routerProviders.size && !providers.some(([key]) => key === selectedProvider)) selectedProvider = '';
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.disabled = true;
    placeholder.textContent = providers.length ? 'Choose your provider' : routerProviders.size ? 'No matching providers' : catalogPlaceholder;
    routerProvider.replaceChildren(placeholder);
    for (const [key, provider] of providers) {
      const option = document.createElement('option');
      option.value = key;
      option.textContent = `${provider.name}${provider.prefix ? ` (${provider.prefix})` : ''} — ${provider.models.length} model${provider.models.length === 1 ? '' : 's'}`;
      routerProvider.appendChild(option);
    }
    routerProvider.value = providers.some(([key]) => key === selectedProvider) ? selectedProvider : '';
    routerProvider.disabled = providers.length === 0;
    routerProviderSearch.disabled = routerProviders.size === 0;
    routerProviderHelp.textContent = !routerProviders.size
      ? 'Load models, then choose your provider to narrow the list below.'
      : !providers.length
        ? 'No providers match. Try a different name or prefix, or clear the search.'
        : `${providers.length}${query ? ' matching' : ''} provider${providers.length === 1 ? '' : 's'}${query ? '' : ' listed by 9Router'}. Choose one to see its models.`;
    renderProviderModels();
  }

  function clearModelCatalog(message, resetProvider = false) {
    routerProviders = new Map();
    modelProviders = new Map();
    catalogPlaceholder = message;
    if (resetProvider) {
      selectedProvider = '';
      routerProviderSearch.value = '';
    }
    renderProviderMenu();
  }

  function loadModelCatalog(items) {
    const models = new Map();
    for (const item of items) {
      if ((item?.kind && item.kind !== 'llm') || typeof item?.id !== 'string' || !item.id.trim()) continue;
      if (!models.has(item.id) || item.owned_by === 'combo') models.set(item.id, item);
    }
    routerProviders = new Map();
    modelProviders = new Map();
    for (const [id, item] of [...models].sort((a, b) => a[0].localeCompare(b[0]))) {
      const prefix = item.owned_by === 'combo' || !id.includes('/') ? '' : id.slice(0, id.indexOf('/'));
      const key = prefix ? `provider:${prefix}` : 'combos';
      if (!routerProviders.has(key)) routerProviders.set(key, {
        prefix,
        name: prefix ? Object.hasOwn(ROUTER_PROVIDER_NAMES, prefix) ? ROUTER_PROVIDER_NAMES[prefix] : prefix : 'Combos & unprefixed models',
        models: []
      });
      routerProviders.get(key).models.push(id);
      modelProviders.set(id, key);
    }
    if (!routerProviders.has(selectedProvider)) selectedProvider = currentModelProvider()
      || (routerProviders.size === 1 ? routerProviders.keys().next().value : '');
    catalogPlaceholder = 'No models available';
    renderProviderMenu();
  }

  function updateCatalogStatus() {
    if (activeRouterCheck && !activeRouterCheck.loadModels) return;
    const provider = routerProviders.get(selectedProvider);
    routerStatusText.textContent = !modelProviders.size
      ? 'No models available. Connect a provider in the 9Router dashboard, then load models again, or enter your combo name.'
      : provider
        ? `Showing ${provider.models.length} model${provider.models.length === 1 ? '' : 's'} for ${provider.name}. Select a model, click Test 9Router, then save.`
        : `Loaded ${modelProviders.size} models. Search for your provider above, then choose a model. You can also enter a model ID or combo manually.`;
    routerStatusText.style.color = 'var(--status-info)';
  }

  routerProviderSearch.addEventListener('input', () => {
    renderProviderMenu();
    updateCatalogStatus();
  });
  routerProvider.addEventListener('change', () => {
    selectedProvider = routerProviders.has(routerProvider.value) ? routerProvider.value : '';
    renderProviderModels();
    updateCatalogStatus();
  });

  function modelChanged() {
    const provider = currentModelProvider();
    if (provider && provider !== selectedProvider) {
      selectedProvider = provider;
      routerProviderSearch.value = '';
      renderProviderMenu();
    }
    syncModelPicker();
    formChanged();
    if (activeRouterCheck && !activeRouterCheck.loadModels) cancelRouterCheck();
    if (!activeRouterCheck) {
      routerStatusText.textContent = routerModel.value.trim()
        ? 'Model selected. Test 9Router, then click Save Settings.'
        : 'Choose an available model or enter your combo name.';
      routerStatusText.style.color = 'var(--muted)';
    }
  }

  routerModels.addEventListener('change', () => {
    if (!routerModels.value) return;
    routerModel.value = routerModels.value;
    modelChanged();
  });
  routerModel.addEventListener('input', modelChanged);
  function aiPreferenceChanged() {
    if (activeRouterCheck && !activeRouterCheck.loadModels) cancelRouterCheck();
    routerStatusText.textContent = 'AI preferences changed. Test 9Router, then click Save Settings.';
    routerStatusText.style.color = 'var(--muted)';
    formChanged();
  }
  routerEffort.addEventListener('change', aiPreferenceChanged);
  routerTokenBudget.addEventListener('input', aiPreferenceChanged);
  for (const field of [routerUrl, routerKey]) {
    field.addEventListener('input', () => {
      cancelRouterCheck();
      clearModelCatalog('Click Load Models to refresh', true);
      routerStatusText.textContent = 'Connection settings changed. Click Load Models to refresh the list.';
      routerStatusText.style.color = 'var(--muted)';
      formChanged();
    });
  }

  async function checkRouter(loadModels, interactive = true) {
    cancelRouterCheck();
    const request = { controller: new AbortController(), loadModels };
    activeRouterCheck = request;
    loadRouterModelsBtn.disabled = true;
    testRouterBtn.disabled = true;
    if (loadModels) clearModelCatalog('Loading models…');
    routerStatusText.textContent = loadModels ? 'Loading models from 9Router…' : 'Testing 9Router…';
    routerStatusText.style.color = 'var(--status-info)';
    try {
      const endpoint = getRouterEndpoint();
      const model = routerModel.value.trim();
      const effort = effortLevels.includes(routerEffort.value) ? routerEffort.value : undefined;
      const tokenBudget = loadModels ? undefined : getTokenBudget();
      if (!loadModels && !model) throw new Error('Choose a model or enter your combo name first. Click Load Models to see available IDs.');
      if (interactive) {
        await allowEndpoint(endpoint);
      } else if (!(endpoint.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(endpoint.hostname))) {
        const origin = `${endpoint.protocol}//${endpoint.hostname}/*`;
        if (!await chrome.permissions.contains({ origins: [origin] })) {
          if (activeRouterCheck !== request) return;
          clearModelCatalog('Click Load Models to connect');
          routerStatusText.textContent = 'Click Load Models to allow access to this router and discover its models.';
          routerStatusText.style.color = 'var(--muted)';
          return;
        }
      }
      if (activeRouterCheck !== request) return;
      const headers = { 'Content-Type': 'application/json' };
      const key = routerKey.value.trim();
      if (key) headers.Authorization = `Bearer ${key}`;
      endpoint.pathname += loadModels ? '/models' : '/chat/completions';
      const response = await fetch(endpoint.href, {
        method: loadModels ? 'GET' : 'POST',
        headers,
        ...(loadModels ? {} : { body: JSON.stringify({ model, messages: [{ role: 'user', content: 'Respond with the word OK' }], stream: false, reasoning_effort: effort, max_completion_tokens: tokenBudget || undefined }) }),
        signal: AbortSignal.any([request.controller.signal, AbortSignal.timeout(30000)])
      });
      const data = await response.json().catch(() => ({}));
      if (activeRouterCheck !== request) return;
      if (!response.ok) throw new Error(data.error?.message || `9Router returned HTTP ${response.status}. Check the router key and provider configuration.`);
      if (loadModels) {
        if (!Array.isArray(data.data)) throw new Error('9Router did not return a model list. Check that the base URL points to its /v1 API.');
        loadModelCatalog(data.data);
        updateCatalogStatus();
      } else {
        if (data.choices?.[0]?.finish_reason === 'length') throw new Error('AI reached the response token budget. Raise the budget or lower reasoning effort, then retry.');
        const content = data.choices?.[0]?.message?.content;
        if (typeof content !== 'string' || !content.trim()) throw new Error('9Router returned an empty reply. Check the model or combo in its dashboard.');
        routerStatusText.textContent = `9Router is working with ${model}. Click Save Settings to use it for Sensei.`;
        routerStatusText.style.color = 'var(--status-success)';
      }
    } catch (error) {
      if (activeRouterCheck !== request) return;
      if (loadModels) clearModelCatalog('Could not load models. Click Load Models to retry.');
      routerStatusText.textContent = `${error.message} Ensure 9Router is running and the URL is reachable.`;
      routerStatusText.style.color = 'var(--status-error)';
    } finally {
      if (activeRouterCheck === request) {
        activeRouterCheck = null;
        loadRouterModelsBtn.disabled = false;
        testRouterBtn.disabled = false;
      }
    }
  }

  loadRouterModelsBtn.addEventListener('click', () => checkRouter(true));
  testRouterBtn.addEventListener('click', () => checkRouter(false));

  // Test the optional Live Voice Agent
  if (testVoiceAgentBtn && voiceAgentStatusText) {
    testVoiceAgentBtn.addEventListener('click', async () => {
      testVoiceAgentBtn.disabled = true;
      voiceAgentStatusText.textContent = 'Testing Live Voice Agent…';
      voiceAgentStatusText.style.color = 'var(--status-info)';
      const url = voiceAgentUrl?.value.trim() || 'http://127.0.0.1:8787';
      try {
        await allowEndpointAccess([url]);
        const result = await new Promise(resolve => {
          chrome.runtime.sendMessage({ action: 'TEST_VOICE_AGENT', url }, res => {
            const err = chrome.runtime?.lastError;
            resolve(err ? { success: false, error: err.message } : (res || { success: false, error: 'No response from extension worker' }));
          });
        });
        if (!result.success) throw new Error(result.error || 'Live Voice Agent is unreachable');
        const mode = result.audio ? 'PipeWire audio ready' : 'bridge mode (no audio)';
        const modelInfo = result.llmModel ? ` · ${result.llmModel}` : '';
        voiceAgentStatusText.textContent = `Live Voice Agent is online (${mode}${modelInfo}).`;
        voiceAgentStatusText.style.color = 'var(--status-success)';
      } catch (error) {
        voiceAgentStatusText.textContent = error.message;
        voiceAgentStatusText.style.color = 'var(--status-error)';
      } finally {
        testVoiceAgentBtn.disabled = false;
      }
    });
  }

  const voiceModelStatus = document.getElementById('voice-model-status');
  if (voiceModelStatus) {
    const install = document.getElementById('voice-model-install');
    const select = document.getElementById('voice-model-select');
    const restore = document.getElementById('voice-model-restore');
    const buttons = [install, select, restore];
    let timer;
    let downloading = false;

    async function updateVoiceModel(action = 'GET_VOICE_MODEL_STATUS') {
      if (timer !== undefined) clearTimeout(timer);
      for (const button of buttons) button.disabled = true;
      try {
        const result = await new Promise((resolve, reject) => {
          chrome.runtime.sendMessage({ action }, reply => {
            const error = chrome.runtime.lastError;
            if (error) reject(new Error(error.message));
            else resolve(reply);
          });
        });
        if (!result?.success) {
          if (result?.setupRequired) for (const button of buttons) button.hidden = true;
          throw new Error(result?.error || 'The local helper did not respond.');
        }
        downloading = result.downloading;
        install.hidden = result.installed || result.downloading;
        install.textContent = result.unverified ? 'Verify or replace model' : 'Download model';
        const endpoint = `http://127.0.0.1:${result.port}`;
        const configured = voiceAgentUrl.value.trim() === endpoint && voiceAgentAutoStart.checked;
        select.hidden = !result.installed || (result.selected && configured);
        restore.hidden = !result.selected;
        if (action === 'SELECT_VOICE_MODEL') {
          select.hidden = true;
          voiceAgentUrl.value = endpoint;
          voiceAgentAutoStart.checked = true;
          formChanged();
          voiceModelStatus.textContent = result.restartRequired
            ? 'Local model selected. Save Settings, stop the running agent, then click Test Agent.'
            : 'Local model selected. Save Settings, then click Test Agent or toggle Live in the player.';
        } else if (action === 'RESTORE_VOICE_MODEL') {
          voiceModelStatus.textContent = result.restartRequired
            ? 'Launcher backend restored. Restart the running Voice Agent to apply it.'
            : 'Launcher backend restored.';
        } else if (result.downloading) {
          voiceModelStatus.textContent = 'Downloading and verifying the model…';
        } else if (result.downloadError) {
          voiceModelStatus.textContent = result.downloadError;
        } else if (!result.installed) {
          voiceModelStatus.textContent = 'Model ready to download.';
        } else if (!result.llamaAvailable) {
          voiceModelStatus.textContent = 'Model verified. Install llama-server and update the local helper to use it.';
        } else {
          voiceModelStatus.textContent = result.selected
            ? (configured
                ? 'Local model selected for the next launcher start.'
                : 'Local model installed. Click Use local model, then Save Settings and Test Agent.')
            : 'Model verified and ready to use.';
        }
        select.disabled = !result.llamaAvailable;
      } catch (error) {
        voiceModelStatus.textContent = error.message;
        select.disabled = false;
      } finally {
        install.disabled = restore.disabled = false;
        if (downloading) timer = setTimeout(updateVoiceModel, 2500);
      }
    }

    install.addEventListener('click', () => updateVoiceModel('INSTALL_VOICE_MODEL'));
    select.addEventListener('click', () => updateVoiceModel('SELECT_VOICE_MODEL'));
    restore.addEventListener('click', () => updateVoiceModel('RESTORE_VOICE_MODEL'));
    document.addEventListener('linguaplay:refresh-voice-model', () => updateVoiceModel('GET_VOICE_MODEL_STATUS'));
    updateVoiceModel();
  }

  // Test the optional Sudachi parser
  testServerBtn.addEventListener('click', async () => {
    serverStatusText.textContent = 'Testing connection…';
    serverStatusText.style.color = 'var(--status-info)';
    const url = serverUrl.value.trim() || 'http://127.0.0.1:8000';
    try {
      await allowEndpointAccess([url]);
      const res = await fetch(`${url.replace(/\/+$/, '')}/api/parse`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '猫' }), signal: AbortSignal.timeout(5000)
      });
      if (res.ok) {
        const data = await res.json();
        if (data.status !== 'success' || !Array.isArray(data.tokens)) throw new Error('Invalid parser response');
        serverStatusText.textContent = 'Sudachi parser is online.';
        serverStatusText.style.color = 'var(--status-success)';
      } else {
        serverStatusText.textContent = `Server replied with HTTP ${res.status}`;
        serverStatusText.style.color = 'var(--status-error)';
      }
    } catch (e) {
      serverStatusText.textContent = `${e.message}. Check the Sudachi parser at ${url}.`;
      serverStatusText.style.color = 'var(--status-error)';
    }
  });

  // 8. Test AnkiConnect
  testAnkiBtn.addEventListener('click', async () => {
    ankiStatusText.textContent = 'Testing AnkiConnect…';
    ankiStatusText.style.color = 'var(--status-info)';
    const url = ankiConnectUrl.value.trim() || 'http://127.0.0.1:8765';
    try {
      await allowEndpointAccess([url]);
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'version', version: 6 }),
        signal: AbortSignal.timeout(2000)
      });
      if (res.ok) {
        const data = await res.json().catch(() => null);
        if (data?.error) throw new Error(typeof data.error === 'string' ? data.error : 'AnkiConnect returned an API error');
        if (!Number.isInteger(data?.result) || data.result < 6) {
          throw new Error('Invalid AnkiConnect response: expected API version 6 or newer');
        }
        ankiStatusText.textContent = `AnkiConnect is active (API version ${data.result}).`;
        ankiStatusText.style.color = 'var(--status-success)';
      } else {
        ankiStatusText.textContent = `HTTP error ${res.status}`;
        ankiStatusText.style.color = 'var(--status-error)';
      }
    } catch (e) {
      ankiStatusText.textContent = `${e.message}. Check the URL and that Anki is open with AnkiConnect.`;
      ankiStatusText.style.color = 'var(--status-error)';
    }
  });

  // 9. Export TSV
  exportTsvBtn.addEventListener('click', () => {
    chrome.storage.local.get(['linguaplay_cards'], (res) => {
      const cards = res.linguaplay_cards || [];
      if (cards.length === 0) {
        alert('No cards in collection yet.');
        return;
      }

      const tsv = buildAnkiTsv(cards);

      const blob = new Blob([tsv], { type: 'text/tab-separated-values;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'lingua_anki_cards.txt';
      a.click();
      URL.revokeObjectURL(url);
    });
  });

  // 10. Clear cards
  clearCardsBtn.addEventListener('click', () => {
    if (confirm('Are you sure you want to clear all locally saved cards in extension storage?')) {
      const timeout = setTimeout(() => { savedCardCounter.textContent = 'Could not confirm clear; please retry'; }, 8000);
      chrome.runtime.sendMessage({action:'CLEAR_CARDS'}, result => {
        clearTimeout(timeout);
        const error = chrome.runtime?.lastError;
        savedCardCounter.textContent = !error && result?.success ? '0 cards in storage' : `Clear failed: ${error?.message || result?.error || 'No acknowledgement'}`;
      });
    }
  });
});
