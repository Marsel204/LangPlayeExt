/**
 * LinguaPlay — YouTube Main World Bridge (youtube-bridge.js)
 * Executes in the MAIN execution world (page context) to directly interact
 * with movie_player and window.ytInitialPlayerResponse without CSP violations.
 */

(function () {
  'use strict';

  function normalizeLangCode(raw) {
    if (!raw || typeof raw !== 'string') return '';
    const cleaned = raw.trim().toLowerCase().replace(/^(?:a\.|\.)/, '').replace(/\..*$/, '').replace(/_/g, '-');
    if (!cleaned || ['default', 'und', 'zxx', 'mul', 'unknown', 'auto'].includes(cleaned)) return '';
    return /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/.test(cleaned) ? cleaned : '';
  }

  function isJapaneseLangCode(raw) {
    const code = normalizeLangCode(raw);
    return code === 'ja' || code.startsWith('ja-');
  }

  function isAsrTrack(t) {
    if (!t || typeof t !== 'object') return false;
    if (t.kind === 'asr') return true;
    const vss = String(t.vssId || t.vss_id || '').trim().toLowerCase();
    return vss.startsWith('a.');
  }

  function getTrackNameText(t) {
    if (!t || typeof t !== 'object') return '';
    return String(
      (t.name?.runs?.[0]?.text) ||
      (t.name?.simpleText) ||
      t.displayName ||
      t.languageName ||
      (typeof t.name === 'string' ? t.name : '')
    ).trim();
  }

  function isJapaneseTrack(t) {
    if (!t || typeof t !== 'object') return false;
    if (t.translationLanguage || t.isTranslation) return false;
    const vss = String(t.vssId || t.vss_id || '').trim().toLowerCase();
    if (vss.startsWith('t.')) return false;
    const name = getTrackNameText(t).toLowerCase();
    if (/>>|->|→/.test(name)) return false;
    const rawCode = String(t.languageCode || t.lang || '').trim().toLowerCase();
    if (rawCode) return isJapaneseLangCode(rawCode);
    if (vss) return /^(?:a\.)?\.?ja(?:$|[-_.])/.test(vss);
    if (!name) return false;
    return name.includes('japan') || name.includes('jepang') || name.includes('日本語') || name.includes('にほんご');
  }

  function extractLangFromAudioTrack(track) {
    if (!track || typeof track !== 'object') return '';
    const checkObj = (obj) => {
      if (!obj || typeof obj !== 'object') return '';
      for (const field of [obj.audioTrackId, obj.id, obj.languageCode, obj.lang]) {
        const code = normalizeLangCode(field);
        if (code) return code;
      }
      const label = String(obj.displayName || obj.name || '').trim().toLowerCase();
      if (label && label !== 'default' && !/^track\s*\d*$/i.test(label)) {
        if (/\b(?:japanese|jepang)\b|日本語|にほんご/.test(label)) return 'ja';
        if (/\b(?:english|spanish|french|german|korean|chinese|mandarin|cantonese|indonesian|hindi|arabic|russian|portuguese|italian|vietnamese|thai|turkish|polish|dutch|filipino|tagalog|malay|bengali|bangla|tamil|telugu|urdu|persian|ukrainian|czech|swedish|norwegian|danish|finnish|greek|hebrew|romanian|hungarian)\b|英語|韓国語|中国語|スペイン語|フランス語|ドイツ語|インドネシア語|ヒンディー語|ロシア語|ポルトガル語/.test(label)) {
          return 'non-ja';
        }
      }
      return '';
    };
    const direct = checkObj(track);
    if (direct) return direct;
    const keys = Object.keys(track);
    for (let i = 0; i < Math.min(keys.length, 16); i++) {
      const val = track[keys[i]];
      if (val && typeof val === 'object' && !Array.isArray(val)) {
        const nested = checkObj(val);
        if (nested) return nested;
      }
    }
    return '';
  }

  function detectAudioLanguageFromData({ activeAudioTrack, playerResponse, captionTracks } = {}) {
    const activeLang = extractLangFromAudioTrack(activeAudioTrack);
    if (activeLang) {
      return {
        status: isJapaneseLangCode(activeLang) ? 'ja' : 'non-ja',
        lang: activeLang,
        source: 'player-audio-track',
      };
    }

    const renderer = playerResponse?.captions?.playerCaptionsTracklistRenderer;
    if (renderer && Array.isArray(renderer.audioTracks) && Number.isInteger(renderer.defaultAudioTrackIndex)) {
      const defAudio = renderer.audioTracks[renderer.defaultAudioTrackIndex];
      const defLang = normalizeLangCode(defAudio?.audioTrackId);
      if (defLang) {
        return {
          status: isJapaneseLangCode(defLang) ? 'ja' : 'non-ja',
          lang: defLang,
          source: 'caption-audio-tracks',
        };
      }
    }

    const adaptiveFormats = playerResponse?.streamingData?.adaptiveFormats;
    if (Array.isArray(adaptiveFormats)) {
      const defaultAudio = adaptiveFormats.find(f => f?.audioTrack?.audioIsDefault === true);
      const streamLang = extractLangFromAudioTrack(defaultAudio?.audioTrack);
      if (streamLang) {
        return {
          status: isJapaneseLangCode(streamLang) ? 'ja' : 'non-ja',
          lang: streamLang,
          source: 'streaming-audio-track',
        };
      }
    }

    const tracks = Array.isArray(captionTracks) && captionTracks.length
      ? captionTracks
      : (Array.isArray(renderer?.captionTracks) ? renderer.captionTracks : []);
    const asrTracks = tracks.filter(isAsrTrack);
    if (asrTracks.length > 0) {
      if (asrTracks.some(isJapaneseTrack)) {
        return { status: 'ja', lang: 'ja', source: 'asr-track' };
      }
      for (const t of asrTracks) {
        const code = normalizeLangCode(t.languageCode || t.lang || t.vssId || t.vss_id);
        if (code) {
          return { status: 'non-ja', lang: code, source: 'asr-track' };
        }
      }
      return { status: 'non-ja', lang: 'non-ja', source: 'asr-track' };
    }

    return { status: 'unknown', lang: '', source: '' };
  }

  function getPlayer() {
    return document.getElementById('movie_player') || document.querySelector('.html5-video-player');
  }

  function getCurrentUrlVideoId() {
    try {
      return new URLSearchParams(window.location?.search || '').get('v') || '';
    } catch (e) {
      return '';
    }
  }

  function audioSourcePriority(source) {
    if (source === 'player-audio-track') return 4;
    if (source === 'caption-audio-tracks') return 3;
    if (source === 'streaming-audio-track') return 2;
    if (source === 'asr-track') return 1;
    return 0;
  }

  let externalAudioState = { videoId: '', status: 'unknown', lang: '', source: '' };

  function readPlayerAudioState(player, tracklist) {
    const urlVideoId = getCurrentUrlVideoId();
    let playerVideoId = '';
    try {
      playerVideoId = typeof player?.getVideoData === 'function' ? String(player.getVideoData()?.video_id || '') : '';
    } catch (e) {}

    if (urlVideoId && playerVideoId && urlVideoId !== playerVideoId) {
      return { videoId: urlVideoId, status: 'unknown', lang: '', source: '', stale: true };
    }

    const videoId = playerVideoId || urlVideoId;
    let activeAudioTrack = null;
    try {
      if (typeof player?.getAudioTrack === 'function') {
        activeAudioTrack = player.getAudioTrack();
      }
    } catch (e) {}

    let playerResponse = null;
    try {
      const pr = typeof player?.getPlayerResponse === 'function' ? player.getPlayerResponse() : null;
      if (pr && (!videoId || !pr.videoDetails?.videoId || pr.videoDetails.videoId === videoId)) {
        playerResponse = pr;
      }
    } catch (e) {}
    if (!playerResponse) {
      try {
        const initPr = window.ytInitialPlayerResponse;
        if (initPr && (!videoId || !initPr.videoDetails?.videoId || initPr.videoDetails.videoId === videoId)) {
          playerResponse = initPr;
        }
      } catch (e) {}
    }

    const detected = detectAudioLanguageFromData({
      activeAudioTrack,
      playerResponse,
      captionTracks: tracklist,
    });
    if (
      videoId &&
      externalAudioState.videoId === videoId &&
      externalAudioState.status !== 'unknown' &&
      (detected.status === 'unknown' || audioSourcePriority(externalAudioState.source) > audioSourcePriority(detected.source))
    ) {
      return {
        videoId,
        status: externalAudioState.status,
        lang: externalAudioState.lang,
        source: externalAudioState.source,
        stale: false,
      };
    }
    return { videoId, ...detected, stale: false };
  }

  let lastPublishedAudioKey = '';
  function publishAudioState(state, force = false) {
    if (!state || state.stale) return;
    const key = `${state.videoId}|${state.status}|${state.lang}|${state.source}`;
    if (!force && key === lastPublishedAudioKey) return;
    lastPublishedAudioKey = key;
    try {
      window.dispatchEvent(new CustomEvent('LINGUAPLAY_AUDIO_STATE', {
        detail: {
          videoId: state.videoId,
          status: state.status,
          lang: state.lang,
          source: state.source,
        }
      }));
    } catch (e) {}
  }

  function findBestJapaneseTrack(tracklist) {
    if (!Array.isArray(tracklist) || tracklist.length === 0) return null;
    const manualJa = tracklist.find(t => isJapaneseTrack(t) && !isAsrTrack(t));
    if (manualJa) return manualJa;
    return tracklist.find(t => isJapaneseTrack(t)) || null;
  }

  let lastAutoSwitch = null;

  function ensureSubtitlesVisible() {
    try {
      const ccBtn = document.querySelector('.ytp-subtitles-button');
      if (ccBtn && ccBtn.getAttribute('aria-pressed') === 'false') {
        ccBtn.click();
        return true;
      }
    } catch (e) {}
    return false;
  }

  function sameCaptionTrack(a, b) {
    if (!a || !b) return false;
    if (a === b) return true;
    const vssA = String(a.vssId || a.vss_id || '');
    const vssB = String(b.vssId || b.vss_id || '');
    if (vssA && vssB) return vssA === vssB;
    const codeA = String(a.languageCode || a.lang || '').toLowerCase();
    const codeB = String(b.languageCode || b.lang || '').toLowerCase();
    return Boolean(codeA && codeA === codeB);
  }

  function revertAutoSwitchForVideo(player, videoId) {
    if (!lastAutoSwitch || !videoId || lastAutoSwitch.videoId !== videoId) return;
    const saved = lastAutoSwitch;
    lastAutoSwitch = null;
    const currentTrack = typeof player?.getOption === 'function' ? player.getOption('captions', 'track') : null;
    const stillOnAppliedTrack = saved.appliedTrack ? sameCaptionTrack(currentTrack, saved.appliedTrack) : isJapaneseTrack(currentTrack);
    if (!stillOnAppliedTrack) return;
    try {
      if (saved.switchedTrack && player && typeof player.setOption === 'function') {
        if (saved.prevTrack && !isJapaneseTrack(saved.prevTrack)) {
          player.setOption('captions', 'track', saved.prevTrack);
        } else {
          player.setOption('captions', 'track', {});
        }
      }
    } catch (e) {}
    try {
      if (saved.enabledCC) {
        const ccBtn = document.querySelector('.ytp-subtitles-button');
        if (ccBtn && ccBtn.getAttribute('aria-pressed') === 'true') {
          ccBtn.click();
        }
      }
    } catch (e) {}
  }

  let isAppEnabled = true;
  let overlayHidden = false;
  window.addEventListener('LINGUAPLAY_SET_OVERLAY_HIDDEN', e => {
    if (typeof e.detail?.hidden !== 'boolean') return;
    overlayHidden = e.detail.hidden;
    if (!overlayHidden && isAppEnabled) ensureJapaneseTrackActive();
  });

  window.addEventListener('LINGUAPLAY_SET_APP_STATE', (e) => {
    if (e.detail && typeof e.detail.enabled === 'boolean') {
      isAppEnabled = e.detail.enabled;
    }
  });

  function ensureJapaneseTrackActive() {
    if (!isAppEnabled || overlayHidden) return false;
    const player = getPlayer();
    if (!player) return false;

    if (typeof player.loadModule === 'function') {
      try { player.loadModule('captions'); } catch (e) {}
    }

    if (typeof player.getOption !== 'function') return false;

    const tracklist = player.getOption('captions', 'tracklist');
    const currentTrack = player.getOption('captions', 'track');
    const audioState = readPlayerAudioState(player, tracklist);
    publishAudioState(audioState);
    if (audioState.stale) return false;
    if (audioState.status === 'non-ja') {
      revertAutoSwitchForVideo(player, audioState.videoId);
      return false;
    }

    if (Array.isArray(tracklist) && tracklist.length > 0) {
      const jaTrack = findBestJapaneseTrack(tracklist);
      if (jaTrack) {
        const isAlreadyJapanese = currentTrack && isJapaneseTrack(currentTrack);
        if (!isAlreadyJapanese || (!isAsrTrack(jaTrack) && currentTrack && isAsrTrack(currentTrack))) {
          if (typeof player.setOption === 'function') {
            const prevTrack = currentTrack || null;
            player.setOption('captions', 'track', jaTrack);
            console.log('[LinguaPlay-Bridge] Switched captions to Japanese track:', jaTrack);
            window.dispatchEvent(new CustomEvent('LINGUAPLAY_TRACK_SWITCHED', {
              detail: { track: jaTrack, tracklist }
            }));
            const enabledCC = ensureSubtitlesVisible();
            if (audioState.videoId) {
              const prior = lastAutoSwitch?.videoId === audioState.videoId ? lastAutoSwitch : null;
              const viewerChangedTrack = Boolean(prior && prevTrack && !isJapaneseTrack(prevTrack) && !sameCaptionTrack(prevTrack, prior.prevTrack));
              lastAutoSwitch = {
                videoId: audioState.videoId,
                switchedTrack: true,
                appliedTrack: jaTrack,
                prevTrack: (prevTrack && !isJapaneseTrack(prevTrack)) ? prevTrack : (prior ? prior.prevTrack : prevTrack),
                enabledCC: viewerChangedTrack ? enabledCC : Boolean(prior?.enabledCC || enabledCC),
              };
            }
            return true;
          }
        } else if (isAlreadyJapanese) {
          const enabledCC = ensureSubtitlesVisible();
          if (enabledCC && audioState.videoId) {
            const prior = lastAutoSwitch?.videoId === audioState.videoId ? lastAutoSwitch : null;
            lastAutoSwitch = {
              videoId: audioState.videoId,
              switchedTrack: Boolean(prior?.switchedTrack),
              appliedTrack: currentTrack,
              prevTrack: prior ? prior.prevTrack : currentTrack,
              enabledCC: true,
            };
          }
        }
      }
    }

    return false;
  }

  // Listen for resolved audio state from Isolated World (content.js, e.g. Innertube/HTML)
  window.addEventListener('LINGUAPLAY_SET_EXTERNAL_AUDIO_STATE', (e) => {
    const detail = e?.detail;
    if (!detail || typeof detail !== 'object') return;
    if (!['ja', 'non-ja', 'unknown'].includes(detail.status)) return;
    const videoId = String(detail.videoId || '');
    if (!videoId) return;
    externalAudioState = {
      videoId,
      status: detail.status,
      lang: String(detail.lang || ''),
      source: String(detail.source || ''),
    };
    if (detail.status === 'non-ja') {
      const player = getPlayer();
      if (player) {
        const tracklist = typeof player.getOption === 'function' ? player.getOption('captions', 'tracklist') : null;
        const audioState = readPlayerAudioState(player, tracklist);
        if (!audioState.stale && audioState.status === 'non-ja') {
          revertAutoSwitchForVideo(player, videoId);
        }
      }
    }
  });

  // Listen for audio state queries from Isolated World (content.js)
  window.addEventListener('LINGUAPLAY_QUERY_AUDIO_STATE', () => {
    if (!isAppEnabled) return;
    const player = getPlayer();
    if (!player) return;
    if (typeof player.loadModule === 'function') {
      try { player.loadModule('captions'); } catch (err) {}
    }
    const tracklist = typeof player.getOption === 'function' ? player.getOption('captions', 'tracklist') : null;
    const audioState = readPlayerAudioState(player, tracklist);
    publishAudioState(audioState, true);
  });

  // Listen for requests from Isolated World (content.js)
  window.addEventListener('LINGUAPLAY_REQUEST_TRACK_SWITCH', (e) => {
    if (!isAppEnabled || overlayHidden) return;
    const player = getPlayer();
    if (!player) return;
    if (typeof player.loadModule === 'function') {
      try { player.loadModule('captions'); } catch (err) {}
    }
    const tracklist = typeof player.getOption === 'function' ? player.getOption('captions', 'tracklist') : null;
    const currentTrack = typeof player.getOption === 'function' ? player.getOption('captions', 'track') : null;
    const audioState = readPlayerAudioState(player, tracklist);
    publishAudioState(audioState, true);
    if (audioState.stale) return;
    if (audioState.status === 'non-ja') {
      revertAutoSwitchForVideo(player, audioState.videoId);
      return;
    }

    const target = (Array.isArray(tracklist) && e.detail?.vssId)
      ? tracklist.find(t => (t.vssId || t.vss_id) === e.detail.vssId && isJapaneseTrack(t))
      : findBestJapaneseTrack(tracklist);

    if (target && typeof player.setOption === 'function') {
      const prevTrack = currentTrack || null;
      player.setOption('captions', 'track', target);
      console.log('[LinguaPlay-Bridge] Custom switch to Japanese track:', target);
      window.dispatchEvent(new CustomEvent('LINGUAPLAY_TRACK_SWITCHED', {
        detail: { track: target, tracklist }
      }));
      const enabledCC = ensureSubtitlesVisible();
      if (audioState.videoId) {
        const prior = lastAutoSwitch?.videoId === audioState.videoId ? lastAutoSwitch : null;
        const viewerChangedTrack = Boolean(prior && prevTrack && !isJapaneseTrack(prevTrack) && !sameCaptionTrack(prevTrack, prior.prevTrack));
        lastAutoSwitch = {
          videoId: audioState.videoId,
          switchedTrack: true,
          appliedTrack: target,
          prevTrack: (prevTrack && !isJapaneseTrack(prevTrack)) ? prevTrack : (prior ? prior.prevTrack : prevTrack),
          enabledCC: viewerChangedTrack ? enabledCC : Boolean(prior?.enabledCC || enabledCC),
        };
      }
    }
  });

  // Check on video load, SPA navigation, and periodical polling
  window.addEventListener('yt-navigate-finish', () => {
    lastPublishedAudioKey = '';
    const urlVid = getCurrentUrlVideoId();
    if (!urlVid || externalAudioState.videoId !== urlVid) {
      externalAudioState = { videoId: '', status: 'unknown', lang: '', source: '' };
    }
    if (!urlVid || lastAutoSwitch?.videoId !== urlVid) {
      lastAutoSwitch = null;
    }
    setTimeout(ensureJapaneseTrackActive, 300);
    setTimeout(ensureJapaneseTrackActive, 1000);
    setTimeout(ensureJapaneseTrackActive, 2500);
  });

  document.addEventListener('DOMContentLoaded', () => {
    setTimeout(ensureJapaneseTrackActive, 500);
    setTimeout(ensureJapaneseTrackActive, 1500);
  });

  setInterval(ensureJapaneseTrackActive, 1000);

})();
