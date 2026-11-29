(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const status = $('cloud-status');
  let current = {}, busy = false;
  const buttons = ['cloud-send-code','cloud-verify','cloud-sync-now','cloud-sign-out'];

  function message(action, fields = {}) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage({action, ...fields}, response => {
        const error = chrome.runtime.lastError;
        if (error || !response) reject(new Error('The extension did not respond. Reload Settings and try again.'));
        else if (!response.success) { if (response.status) render(response.status); reject(new Error(response.error || 'The account request failed.')); }
        else resolve(response);
      });
    });
  }
  function render(state) {
    current = state;
    $('cloud-sign-in').hidden = !state.configured || state.signedIn;
    $('cloud-signed-in').hidden = !state.signedIn;
    $('cloud-not-configured').hidden = state.configured;
    $('cloud-code-form').hidden = !state.pendingEmail;
    $('cloud-account-email').textContent = state.email || '';
    if (state.pendingEmail && !$('cloud-email').value) $('cloud-email').value = state.pendingEmail;
    const text = state.error || (!state.configured ? 'Cloud sync is not configured. Your learning data stays on this device.' :
      state.signedIn ? state.syncPending ? 'Sync pending. Your changes are saved on this device and will continue syncing.' :
        state.lastSync ? 'Last synced ' + new Date(state.lastSync).toLocaleString() + '.' : 'Signed in. Your first sync is pending.' :
      state.pendingEmail ? 'Code sent to ' + state.pendingEmail + '. Check your inbox.' : 'Saved on this device. Sign in to sync across devices.');
    status.textContent = text;
    status.dataset.state = state.error ? 'error' : state.signedIn && state.lastSync ? 'success' : 'info';
  }
  async function run(task, label) {
    if (busy) return;
    busy = true;
    buttons.forEach(id => { $(id).disabled = true; });
    status.textContent = label;
    status.dataset.state = 'busy';
    try { const result = await task(); render(result.status); }
    catch (error) { status.textContent = error.message; status.dataset.state = 'error'; }
    finally { busy = false; buttons.forEach(id => { $(id).disabled = false; }); }
  }
  $('cloud-email-form').addEventListener('submit', event => {
    event.preventDefault();
    const email = $('cloud-email').value.trim();
    void run(async () => {
      const origin = current.origin + '/*';
      if (!await chrome.permissions.contains({origins: [origin]}) && !await chrome.permissions.request({origins: [origin]})) {
        throw new Error('Allow access to the account server to sign in. Your local collection is unchanged.');
      }
      const result = await message('CLOUD_SEND_CODE', {email});
      $('cloud-code').value = '';
      $('cloud-code-form').hidden = false;
      $('cloud-code').focus();
      return result;
    }, 'Sending your sign-in code…');
  });
  $('cloud-code-form').addEventListener('submit', event => {
    event.preventDefault();
    void run(async () => {
      const result = await message('CLOUD_VERIFY', {email: $('cloud-email').value.trim(), code: $('cloud-code').value.trim()});
      $('cloud-code').value = '';
      return result;
    }, 'Signing in and syncing your collection…');
  });
  $('cloud-sync-now').addEventListener('click', () => void run(() => message('CLOUD_SYNC'), 'Syncing your collection…'));
  $('cloud-sign-out').addEventListener('click', () => void run(() => message('CLOUD_SIGN_OUT'), 'Signing out…'));

  function renderHistory(items) {
    const list = $('study-history');
    list.replaceChildren();
    const records = Array.isArray(items) ? items : [];
    $('clear-study-history').hidden = !records.length;
    $('history-status').textContent = records.length ? records.length + ' recently studied video' + (records.length === 1 ? '' : 's') + '.' : 'No study history yet. Select a subtitle word in a video to start.';
    for (const record of records) {
      let url;
      try { url = new URL(record.url); } catch { continue; }
      if (url.protocol !== 'https:' || !['youtube.com','netflix.com','primevideo.com','disneyplus.com','hulu.com','crunchyroll.com','vimeo.com'].some(h => url.hostname === h || url.hostname.endsWith('.' + h))) continue;
      const item = document.createElement('li');
      const link = document.createElement('a');
      if (/(^|\.)youtube\.com$/.test(url.hostname) && Number.isFinite(record.position)) url.searchParams.set('t', String(Math.floor(record.position)));
      link.href = url.href; link.target = '_blank'; link.rel = 'noopener noreferrer';
      link.textContent = record.title || url.hostname;
      const sentence = document.createElement('p'); sentence.lang = 'ja'; sentence.textContent = record.sentence || '';
      const detail = document.createElement('p'); detail.className = 'help-text';
      detail.textContent = [record.word, Number.isFinite(record.lastStudied) ? new Date(record.lastStudied).toLocaleString() : ''].filter(Boolean).join(' · ');
      item.append(link, sentence, detail); list.append(item);
    }
  }
  $('clear-study-history').addEventListener('click', async () => {
    if (!confirm('Clear recent study? This also clears these entries on your other devices after syncing.')) return;
    try { await message('CLEAR_STUDY_HISTORY'); }
    catch (error) { $('history-status').textContent = error.message; }
  });
  chrome.storage.local.get(['linguaplay_study_history'], values => renderHistory(values.linguaplay_study_history));
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.linguaplay_cloud_status && !busy) render(changes.linguaplay_cloud_status.newValue || {});
    if (changes.linguaplay_study_history) renderHistory(changes.linguaplay_study_history.newValue);
  });
  void message('CLOUD_STATUS').then(result => render(result.status)).catch(error => { status.textContent = error.message; });
})();
