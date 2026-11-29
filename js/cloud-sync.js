/* Optional Supabase sync. Loaded only in the trusted extension worker. */
(function (root) {
  'use strict';
  const KEYS = ['linguaplay_cards', 'linguaplay_word_status', 'linguaplay_word_status_order', 'linguaplay_grammar_seen', 'linguaplay_study_history'];
  const OWNER = 'linguaplay_cloud_owner';
  const APPLY_MARKER = 'linguaplay_cloud_apply_marker';
  const STATUS = 'linguaplay_cloud_status';
  const FIELDS = ['word', 'reading', 'romaji', 'meaning', 'sentence', 'sentence_en', 'date'];
  const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype']);
  const plain = value => !!value && typeof value === 'object' && !Array.isArray(value);
  const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const clone = value => structuredClone(value);
  const cleanWord = word => typeof word === 'string' && word.trim() === word && word.length > 0 && word.length <= 64 && !/[\r\n]/.test(word) && !FORBIDDEN.has(word);
  const safeTime = value => Number.isSafeInteger(value) && value >= 0;
  const statuses = ['none', 'new', 'learning', 'known'];
  const indexKey = key => /^(0|[1-9]\d*)$/.test(key) && Number(key) < 0xffffffff;

  function orderedWords(words, meta) {
    const normal = Object.keys(words).filter(key => !indexKey(key));
    const indexed = Object.keys(words).filter(indexKey).map((key, i) => ({key,
      pos: Number.isInteger(meta?.[key]?.pos) ? meta[key].pos : 0,
      seq: Number.isInteger(meta?.[key]?.seq) ? meta[key].seq : i
    })).sort((a,b) => a.pos-b.pos || a.seq-b.seq);
    const result = [];
    let cursor = 0;
    for (let i=0;i<normal.length;i++) {
      while (cursor<indexed.length && indexed[cursor].pos<=i) result.push(indexed[cursor++].key);
      result.push(normal[i]);
    }
    return [...result,...indexed.slice(cursor).map(item=>item.key)];
  }

  function configFor(config = {}) {
    if (!config.url && !config.publishableKey) return null;
    const url = new URL(config.url);
    if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname))) ||
        url.username || url.password || url.search || url.hash || !['', '/'].includes(url.pathname)) {
      throw new Error('Cloud setup needs an HTTPS Supabase project URL.');
    }
    const key = config.publishableKey;
    if (typeof key !== 'string' || !key || key.length > 4096 || /[\r\n]/.test(key) || key.startsWith('sb_secret_')) {
      throw new Error('Cloud setup needs a public publishable key, never a secret key.');
    }
    if (!key.startsWith('sb_publishable_')) {
      try {
        const payload = JSON.parse(atob(key.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
        if (payload.role !== 'anon') throw new Error();
      } catch { throw new Error('Use a publishable key or the legacy anon key, never service_role.'); }
    }
    return {url: url.origin, publishableKey: key};
  }

  async function digest(value) {
    const bytes = new TextEncoder().encode(JSON.stringify(value));
    return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), b => b.toString(16).padStart(2, '0')).join('');
  }
  function validate(kind, key, value) {
    if (typeof key !== 'string' || !key || key.length > 128 || FORBIDDEN.has(key) || !plain(value)) throw new Error('Invalid cloud record.');
    if (kind === 'word') {
      if (!cleanWord(key) || value.word !== key || !statuses.includes(value.status) || Object.keys(value).length !== 2) throw new Error('Invalid cloud vocabulary.');
      return {word: key, status: value.status};
    }
    if (kind === 'card') {
      if (!/^[a-f0-9]{64}$/.test(key) || typeof value.word !== 'string' || !value.word.trim() ||
          Object.keys(value).some(k => !FIELDS.includes(k) || typeof value[k] !== 'string' || value[k].length > 4000)) throw new Error('Invalid cloud flashcard.');
      return Object.fromEntries(FIELDS.filter(k => Object.hasOwn(value, k)).map(k => [k, value[k]]));
    }
    if (kind === 'grammar') {
      if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(key) || Object.keys(value).some(k => !['count','lastSeen','example'].includes(k)) ||
          !Number.isInteger(value.count) || value.count < 1 || value.count > 1000000 || !safeTime(value.lastSeen) ||
          typeof value.example !== 'string' || value.example.length > 200) throw new Error('Invalid cloud grammar progress.');
      return {count: value.count, lastSeen: value.lastSeen, example: value.example};
    }
    if (kind === 'history') {
      let url;
      try { url = new URL(value.url); } catch { throw new Error('Invalid cloud study URL.'); }
      if (!/^[a-f0-9]{64}$/.test(key) || url.protocol !== 'https:' || url.username || url.password || value.url.length > 1024 ||
          !['youtube.com','netflix.com','primevideo.com','disneyplus.com','hulu.com','crunchyroll.com','vimeo.com'].some(h => url.hostname === h || url.hostname.endsWith('.' + h)) ||
          Object.keys(value).some(k => !['url','title','word','sentence','position','lastStudied'].includes(k)) ||
          typeof value.title !== 'string' || value.title.length > 300 || typeof value.word !== 'string' || value.word.length > 64 ||
          typeof value.sentence !== 'string' || value.sentence.length > 4000 || !Number.isFinite(value.position) || value.position < 0 || value.position > 604800 ||
          !safeTime(value.lastStudied)) throw new Error('Invalid cloud study history.');
      return {url: value.url, title: value.title, word: value.word, sentence: value.sentence, position: value.position, lastStudied: value.lastStudied};
    }
    throw new Error('Unknown cloud record type.');
  }

  // PostgreSQL text cannot contain NUL or unpaired UTF-16 surrogates.
  // Normalize before identity/diff/outbox construction so retries stay valid.
  const text = value => typeof value === 'string' ? value.replace(/\0/g, '').toWellFormed() : value;
  const wordText = (value, valid) => {
    const normalized = text(value);
    return typeof value === 'string' && !valid(normalized)
      ? value.replace(/\0/g, '�').toWellFormed() : normalized;
  };
  const textFields = value => Object.fromEntries(Object.entries(value).map(([key, value]) => [key, text(value)]));

  async function snapshot(raw) {
    const result = {};
    if (raw.linguaplay_cards !== undefined && !Array.isArray(raw.linguaplay_cards)) throw new Error('Your local card collection is invalid; it was left unchanged.');
    for (const card of raw.linguaplay_cards || []) {
      if (!plain(card)) throw new Error('Your local card collection is invalid.');
      const normalized = textFields(card);
      if (Object.hasOwn(card, 'word')) normalized.word = wordText(card.word, word => !!word.trim());
      const ordered = Object.fromEntries(FIELDS.filter(k => Object.hasOwn(normalized, k)).map(k => [k, normalized[k]]));
      const key = await digest(ordered);
      result['card:' + key] = validate('card', key, normalized);
    }
    const words = raw.linguaplay_word_status || {};
    const grammar = raw.linguaplay_grammar_seen || {};
    if (!plain(words) || !plain(grammar)) throw new Error('Your local progress is invalid; it was left unchanged.');
    for (const original of orderedWords(words, raw.linguaplay_word_status_order)) {
      const word = wordText(original, cleanWord);
      result['word:' + word] = validate('word', word, {word, status: words[original]});
    }
    for (const [key, value] of Object.entries(grammar)) {
      result['grammar:' + key] = validate('grammar', key, {count: value.count, lastSeen: value.lastSeen ?? 0, example: text(value.example ?? '')});
    }
    if (raw.linguaplay_study_history !== undefined && !Array.isArray(raw.linguaplay_study_history)) throw new Error('Your local study history is invalid.');
    for (const item of raw.linguaplay_study_history || []) {
      if (!plain(item)) throw new Error('Your local study history is invalid.');
      const normalized = textFields(item);
      const key = await digest(normalized.url);
      result['history:' + key] = validate('history', key, normalized);
    }
    return result;
  }

  function materialize(records) {
    const cards = [], words = [], grammar = {}, history = [];
    for (const [id, value] of Object.entries(records)) {
      const split = id.indexOf(':'), kind = id.slice(0, split), key = id.slice(split + 1);
      if (kind === 'card') cards.push(value);
      if (kind === 'word') words.push([key, value.status]);
      if (kind === 'grammar') grammar[key] = value;
      if (kind === 'history') history.push(value);
    }
    const wordEntries = words.slice(-50000), orderMeta = {};
    let position = 0, sequence = 0;
    for (const [key] of wordEntries) {
      if (indexKey(key)) orderMeta[key] = {pos: position, seq: ++sequence};
      else position++;
    }
    const grammarEntries = Object.entries(grammar).sort((a,b) => b[1].lastSeen - a[1].lastSeen).slice(0,500);
    return {
      linguaplay_cards: cards,
      linguaplay_word_status: Object.fromEntries(wordEntries),
      linguaplay_word_status_order: orderMeta,
      linguaplay_grammar_seen: Object.fromEntries(grammarEntries),
      linguaplay_study_history: history.sort((a,b) => b.lastStudied - a.lastStudied).slice(0,200)
    };
  }
  function changesBetween(current, shadow) {
    const changes = [];
    for (const id of new Set([...Object.keys(current), ...Object.keys(shadow)])) {
      if (equal(current[id], shadow[id])) continue;
      const split = id.indexOf(':');
      changes.push({kind: id.slice(0, split), key: id.slice(split + 1), deleted: !Object.hasOwn(current, id),
        ...(Object.hasOwn(current, id) ? {value: current[id]} : {})});
    }
    return changes;
  }
  function apply(records, change) {
    const id = change.kind + ':' + change.key;
    if (change.deleted) delete records[id];
    else records[id] = validate(change.kind, change.key, change.value);
  }

  // IndexedDB belongs to the extension origin. Content scripts cannot read tokens
  // here, unlike chrome.storage.local, which the legacy player also uses.
  function credentialVault() {
    let opened;
    function db() {
      return opened ||= new Promise((resolve, reject) => {
        const request = indexedDB.open('linguaplay-cloud', 1);
        request.onupgradeneeded = () => request.result.createObjectStore('private');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(new Error('Could not open private account storage.'));
      });
    }
    async function access(key, value, write) {
      const database = await db();
      return new Promise((resolve, reject) => {
        const tx = database.transaction('private', write ? 'readwrite' : 'readonly');
        const store = tx.objectStore('private');
        const request = write ? (value === undefined ? store.delete(key) : store.put(value, key)) : store.get(key);
        tx.oncomplete = () => resolve(write ? undefined : request.result);
        tx.onabort = tx.onerror = () => reject(new Error('Could not save private account data.'));
      });
    }
    return {get: key => access(key), set: (key, value) => access(key, value, true)};
  }

  function create({config, storage, vault = credentialVault(), fetcher = fetch, now = Date.now, uuid = () => crypto.randomUUID()}) {
    let settings, configError = '';
    try { settings = configFor(config); } catch (e) { configError = e.message; }
    let operations = Promise.resolve(), lastError = '', lastSync = null;
    const serial = fn => { const job = operations.then(fn); operations = job.catch(() => {}); return job; };
    const privateKey = settings ? settings.url : 'unconfigured';
    const sessionKey = 'session:' + privateKey;
    const pendingEmailKey = 'pending-email:' + privateKey;
    const workspaceKey = owner => 'workspace:' + privateKey + ':' + owner;
    const stateKey = owner => 'state:' + privateKey + ':' + owner;
    const freshState = () => ({device: uuid(), sequence: 0, cursor: 0, shadow: {}, pending: null});

    async function request(path, body, token) {
      const response = await fetcher(settings.url + path, {
        method: 'POST', headers: {apikey: settings.publishableKey, 'Content-Type': 'application/json', ...(token ? {Authorization: 'Bearer ' + token} : {})},
        body: JSON.stringify(body), signal: AbortSignal.timeout(15000), redirect: 'error', credentials: 'omit'
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        // Never surface an echoed credential, response body, or raw bearer token.
        const code = data.error_code || data.code || data.error;
        const error = new Error(response.status === 429 ? 'Too many requests. Please wait and try again.' :
          path.includes('/verify') ? 'That code is invalid or expired. Request a new code.' :
          path.includes('/otp') ? 'Could not send a sign-in code. Try again or check email delivery setup.' :
          'Cloud sync could not complete. Your changes are still saved on this device.');
        error.expired = response.status === 401 || (path.includes('grant_type=refresh_token') && response.status === 400 && ['refresh_token_not_found','refresh_token_already_used','invalid_grant'].includes(code));
        throw error;
      }
      return data;
    }
    function requireConfig() { if (!settings) throw new Error(configError || 'Cloud sync is not configured for this extension yet.'); }
    async function publish() {
      const session = settings && await vault.get(sessionKey);
      const state = session && await vault.get(stateKey(session.user.id));
      const emailPending = settings && await vault.get(pendingEmailKey) || '';
      const status = {configured: !!settings, origin: settings?.url || '', email: session?.user.email || '', signedIn: !!session,
        pendingEmail: emailPending, syncPending: !!(state?.pending || state?.more), lastSync: lastSync || state?.lastSync || null, error: lastError || configError};
      await storage.exclusive(() => storage.set({[STATUS]: status}));
      return status;
    }
    async function activate(session) {
      await storage.exclusive(async () => {
        const raw = await storage.get([...KEYS, OWNER, APPLY_MARKER]);
        const owner = raw[OWNER] || 'guest';
        const nextOwner = privateKey + ':' + session.user.id;
        if (owner === nextOwner) return;
        await snapshot(raw); // Do not replace corrupt local data.
        await vault.set(workspaceKey(owner), Object.fromEntries([...KEYS, APPLY_MARKER].filter(k => Object.hasOwn(raw,k)).map(k => [k, raw[k]])));
        const saved = await vault.get(workspaceKey(nextOwner));
        const next = saved || (owner === 'guest' ? raw : {});
        const records = await snapshot(next);
        await storage.set({...materialize(records), [OWNER]: nextOwner, [APPLY_MARKER]: next[APPLY_MARKER] || ''});
      });
    }
    async function getSession(forceRefresh = false) {
      const session = await vault.get(sessionKey);
      if (!session) throw new Error('Sign in to sync your learning data.');
      if (forceRefresh || session.expires_at <= now() / 1000 + 60) {
        try {
          const refreshed = await request('/auth/v1/token?grant_type=refresh_token', {refresh_token: session.refresh_token});
          const next = validSession(refreshed);
          if (next.user.id !== session.user.id) throw new Error('Account refresh changed users. Sign in again.');
          await vault.set(sessionKey, next);
          return next;
        } catch (error) {
          if (error.expired) await vault.set(sessionKey, undefined);
          throw error;
        }
      }
      return session;
    }
    function validSession(data) {
      if (!data || typeof data.access_token !== 'string' || !data.access_token || typeof data.refresh_token !== 'string' || !data.refresh_token ||
          !/^[a-f0-9-]{36}$/i.test(data.user?.id || '') || typeof data.user?.email !== 'string' ||
          !Number.isFinite(data.expires_at ?? data.expires_in)) throw new Error('The sign-in service returned an invalid session.');
      return {access_token: data.access_token, refresh_token: data.refresh_token,
        expires_at: data.expires_at ?? Math.floor(now() / 1000) + data.expires_in, user: {id: data.user.id, email: data.user.email}};
    }
    async function syncInner() {
      requireConfig();
      let session = await getSession();
      await activate(session);
      const user = session.user.id;
      let state = await vault.get(stateKey(user)) || freshState();
      if (state.journal) {
        await storage.exclusive(async () => {
          const raw = await storage.get([OWNER, APPLY_MARKER]);
          if (raw[OWNER] !== privateKey + ':' + user) throw new Error('Account changed. Sign in again.');
          // The marker commits with the collection in the same storage.set.
          // Recover only the baseline: later local edits must remain untouched.
          if (raw[APPLY_MARKER] === state.journal.marker) state = state.journal.next;
          else { const {journal, ...previous} = state; state = previous; }
          await vault.set(stateKey(user), state);
        });
      }
      for (let pass = 0; pass < 20; pass++) {
        await storage.exclusive(async () => {
          const raw = await storage.get([...KEYS, OWNER]);
          if (raw[OWNER] !== privateKey + ':' + user) throw new Error('Account changed. Sign in again.');
          if (!state.pending) {
            const current = await snapshot(raw);
            const changes = changesBetween(current, state.shadow).slice(0,200);
            if (changes.length) {
              state.pending = {sequence: state.sequence + 1, changes};
              await vault.set(stateKey(user), state); // Durable BEFORE the network request.
            }
          }
        });
        const sendBatch = () => request('/rest/v1/rpc/sync_learning_changes', {
          p_device_id: state.device, p_sequence: state.pending?.sequence ?? state.sequence,
          p_cursor: state.cursor, p_changes: state.pending?.changes || []
        }, session.access_token);
        let result;
        try { result = await sendBatch(); }
        catch (error) {
          if (!error.expired) throw error;
          session = await getSession(true);
          try { result = await sendBatch(); }
          catch (retryError) {
            if (retryError.expired) await vault.set(sessionKey, undefined);
            throw retryError;
          }
        }
        if (!Array.isArray(result.records) || result.records.length > 200 || !Number.isSafeInteger(result.cursor) || result.cursor < state.cursor || typeof result.more !== 'boolean') {
          throw new Error('Invalid cloud sync response. Local changes were kept.');
        }
        // Validate the entire page before touching local data or acknowledging it.
        for (const row of result.records) {
          if (!Number.isSafeInteger(row.revision) || row.revision <= state.cursor || row.revision > result.cursor || typeof row.deleted !== 'boolean') throw new Error('Invalid cloud revision.');
          if (row.deleted) {
            if (!['word','card','grammar','history'].includes(row.kind) || typeof row.key !== 'string' || !row.key || row.key.length > 128 || FORBIDDEN.has(row.key)) throw new Error('Invalid cloud deletion.');
          } else validate(row.kind, row.key, row.value);
        }
        let hasLocalChanges = false;
        await storage.exclusive(async () => {
          const current = await snapshot(await storage.get(KEYS));
          const expected = clone(state.shadow);
          for (const change of state.pending?.changes || []) apply(expected, change);
          const protectedKeys = new Set(changesBetween(current, expected).map(c => c.kind + ':' + c.key));
          const desired = clone(current), shadow = clone(expected);
          for (const row of result.records) {
            apply(shadow, row);
            if (!protectedKeys.has(row.kind + ':' + row.key)) apply(desired, row);
          }
          const local = materialize(desired);
          hasLocalChanges = changesBetween(await snapshot(local), shadow).length > 0;
          const more = result.more || hasLocalChanges;
          const next = {...state, shadow, pending: null, cursor: result.cursor,
            sequence: state.pending?.sequence ?? state.sequence, more,
            lastSync: more ? state.lastSync || null : now()};
          // Journal BEFORE applying, then commit a marker WITH the collection.
          // Recovery can distinguish an applied download from an unapplied one
          // even if the final IndexedDB baseline write fails or the worker dies.
          const marker = uuid();
          await vault.set(stateKey(user), {...state, journal: {marker, next}});
          await storage.set({...local, [APPLY_MARKER]: marker});
          await vault.set(stateKey(user), next);
          state = next;
        });
        if (!result.more && !hasLocalChanges) break;
      }
      lastSync = state.lastSync;
    }
    async function performSync() {
      try { await syncInner(); lastError = ''; }
      catch (error) {
        lastError = error.name === 'TypeError' || error.name === 'TimeoutError' ? 'Cloud sync is unavailable. Changes are saved on this device; retry when connected.' : error.message;
        throw new Error(lastError);
      } finally { await publish(); }
    }
    return {
      status: () => serial(publish),
      sync: () => serial(performSync),
      sendCode: email => serial(async () => {
        requireConfig();
        if (typeof email !== 'string' || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Enter a valid email address.');
        await request('/auth/v1/otp', {email, create_user: true});
        await vault.set(pendingEmailKey, email); lastError = '';
        return publish();
      }),
      verify: (email, code) => serial(async () => {
        requireConfig();
        if (typeof email !== 'string' || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !/^\d{6,10}$/.test(code)) throw new Error('Enter your email and the code from your message.');
        const session = validSession(await request('/auth/v1/verify', {email, token: code, type: 'email'}));
        await vault.set(sessionKey, session);
        await activate(session);
        await vault.set(pendingEmailKey, undefined); lastError = '';
        // A successful sign-in stays signed in even if the first sync is offline.
        try { await performSync(); } catch { /* status describes the pending retry */ }
        return publish();
      }),
      signOut: () => serial(async () => {
        const session = settings && await vault.get(sessionKey);
        await vault.set(sessionKey, undefined); // Local sign-out always succeeds, even offline.
        await vault.set(pendingEmailKey, undefined); lastError = ''; lastSync = null;
        if (session) {
          try { await request('/auth/v1/logout?scope=local', {}, session.access_token); } catch { /* token is already removed locally */ }
        }
        return publish();
      })
    };
  }

  function install({storage, isOptions, config}) {
    const client = create({config, storage});
    const POLL = 'linguaplay-cloud-poll', DIRTY = 'linguaplay-cloud-dirty';
    const schedule = async () => {
      const state = await client.status();
      if (state.signedIn && state.configured) {
        if (!await chrome.alarms.get(POLL)) await chrome.alarms.create(POLL, {periodInMinutes: 2});
      } else {
        await chrome.alarms.clear(POLL); await chrome.alarms.clear(DIRTY);
      }
    };
    const sync = () => client.sync().catch(() => {}).finally(schedule);
    chrome.alarms.onAlarm.addListener(alarm => { if ([POLL, DIRTY].includes(alarm.name)) void sync(); });
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && KEYS.some(k => changes[k])) {
        // Alarm survives worker suspension; debounce changes without uploading on every click.
        void client.status().then(state => {
          if (state.signedIn) return chrome.alarms.create(DIRTY, {delayInMinutes: 0.5});
        }).catch(() => {});
      }
    });
    chrome.runtime.onMessage.addListener((request, sender, respond) => {
      if (!['CLOUD_STATUS','CLOUD_SEND_CODE','CLOUD_VERIFY','CLOUD_SYNC','CLOUD_SIGN_OUT'].includes(request?.action)) return false;
      if (!isOptions(sender)) { respond({success: false, error: 'Only extension Settings can manage your account.'}); return false; }
      const run = async () => {
        if (request.action === 'CLOUD_SEND_CODE') await client.sendCode(request.email);
        else if (request.action === 'CLOUD_VERIFY') await client.verify(request.email, request.code);
        else if (request.action === 'CLOUD_SYNC') await client.sync();
        else if (request.action === 'CLOUD_SIGN_OUT') await client.signOut();
        await schedule();
        return {success: true, status: await client.status()};
      };
      run().then(respond, async error => respond({success: false, error: error.message, status: await client.status()}));
      return true;
    });
    void schedule().then(async () => {
      if ((await client.status()).signedIn) await sync();
    }).catch(() => {});
    return client;
  }
  const api = {KEYS, OWNER, STATUS, snapshot, materialize, changesBetween, configFor, credentialVault, create, install};
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.LinguaPlayCloud = api;
})(globalThis);
