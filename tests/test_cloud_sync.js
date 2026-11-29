'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const cloud = require('../js/cloud-sync.js');
const {randomUUID} = require('node:crypto');

function backend() {
  const users = new Map(), accounts = new Map(), tokens = new Map(), refresh = new Map();
  let online = true, loseResponse = false, afterRpc = null;
  const calls = [];
  const response = (data,status=200) => ({ok: status<400,status,json: async()=>structuredClone(data)});
  const issue = user => {
    const access_token = 'access-' + randomUUID(), refresh_token = 'refresh-' + randomUUID();
    tokens.set(access_token,user); refresh.set(refresh_token,user);
    return {access_token,refresh_token,expires_in:3600,user};
  };
  const fetcher = async (url, options) => {
    const path = new URL(url).pathname, body = JSON.parse(options.body);
    calls.push({path,body});
    if (!online) throw new TypeError('offline');
    if (path==='/auth/v1/otp') return response({});
    if (path==='/auth/v1/verify') {
      if (body.token!=='123456') return response({},403);
      if (!users.has(body.email)) users.set(body.email,{id:randomUUID(),email:body.email});
      return response(issue(users.get(body.email)));
    }
    if (path==='/auth/v1/token') {
      const user=refresh.get(body.refresh_token);
      if (!user) return response({error_code:'refresh_token_not_found'},400);
      return response(issue(user));
    }
    const user=tokens.get((options.headers.Authorization||'').replace('Bearer ',''));
    if (!user) return response({},401);
    if (path==='/auth/v1/logout') return response({});
    assert.equal(path,'/rest/v1/rpc/sync_learning_changes');
    if (!accounts.has(user.id)) accounts.set(user.id,{head:0,devices:new Map(),records:new Map()});
    const account=accounts.get(user.id), applied=account.devices.get(body.p_device_id)||0;
    if (body.p_sequence>applied) {
      assert.equal(body.p_sequence,applied+1);
      for (const change of body.p_changes) account.records.set(change.kind+':'+change.key,{...structuredClone(change),revision:++account.head});
      account.devices.set(body.p_device_id,body.p_sequence);
    }
    if (afterRpc) { const callback=afterRpc; afterRpc=null; await callback(); }
    if (loseResponse) { loseResponse=false; throw new TypeError('connection lost after commit'); }
    const remaining=[...account.records.values()].filter(r=>r.revision>body.p_cursor).sort((a,b)=>a.revision-b.revision);
    const records=remaining.slice(0,200);
    return response({records,cursor:records.at(-1)?.revision||account.head,more:remaining.length>200});
  };
  return {fetcher,calls,accounts,tokens,refresh,setOnline:v=>{online=v;},loseNextResponse:()=>{loseResponse=true;},afterNextRpc:fn=>{afterRpc=fn;}};
}
function device(server, seed={}) {
  const raw=structuredClone(seed), privateData=new Map();
  let queue=Promise.resolve(), failWrite=false, failVault=null;
  const vault={get:async k=>structuredClone(privateData.get(k)),set:async(k,v)=>{
    if(failVault?.(k,v)){failVault=null;throw new Error('private storage unavailable');}
    if(v===undefined)privateData.delete(k);else privateData.set(k,structuredClone(v));}};
  const storage={
    exclusive:fn=>{const p=queue.then(fn);queue=p.catch(()=>{});return p;},
    get:async keys=>Object.fromEntries(keys.filter(k=>Object.hasOwn(raw,k)).map(k=>[k,structuredClone(raw[k])])),
    set:async values=>{if(failWrite){failWrite=false;throw new Error('disk full');}Object.assign(raw,structuredClone(values));}
  };
  const options={config:{url:'https://fixture.supabase.co',publishableKey:'sb_publishable_fixture'},storage,vault,fetcher:server.fetcher};
  let client=cloud.create(options);
  return {raw,privateData,storage,get client(){return client;},restart:()=>{client=cloud.create(options);},
    failNextWrite:()=>{failWrite=true;},failVaultWhen:predicate=>{failVault=predicate;}};
}
const signIn=(d,email='learner@example.com')=>d.client.verify(email,'123456');

test('cloud snapshots exclude device settings, credentials, and lyric caches', async () => {
  const snapshot = await cloud.snapshot({
    linguaplay_cards: [{word: '猫', meaning: 'cat'}],
    linguaplay_word_status: {'猫': 'learning'},
    linguaplay_9router_key: 'must-not-sync',
    lp_lyrics_cache_video: {syncedLyrics: 'must-not-sync'}
  });
  assert.equal(Object.keys(snapshot).length, 2);
  assert.ok(!JSON.stringify(snapshot).includes('must-not-sync'));
});

test('email code authentication merges guest cards and progress across independent devices', async () => {
  const server=backend();
  const a=device(server,{linguaplay_cards:[{word:'猫',meaning:'cat'}],linguaplay_word_status:{'猫':'learning'}});
  await a.client.sendCode('learner@example.com');
  assert.equal((await a.client.status()).pendingEmail,'learner@example.com');
  assert.ok(!server.calls.some(c=>c.path.includes('/rpc/')));
  await assert.rejects(a.client.verify('learner@example.com','654321'),/invalid or expired/);
  await signIn(a);
  const b=device(server,{linguaplay_cards:[{meaning:'cat',word:'猫'},{word:'犬',meaning:'dog'}]});
  await signIn(b); await a.client.sync();
  assert.equal(a.raw.linguaplay_cards.length,2);
  assert.equal(b.raw.linguaplay_word_status['猫'],'learning');
  assert.equal((await a.client.status()).signedIn,true);
  assert.ok(!JSON.stringify(a.raw).includes('access-'));
  assert.ok(!JSON.stringify(a.raw).includes('refresh-'));
});

test('offline edits and clears survive a worker restart and do not resurrect on a stale device', async () => {
  const server=backend(), a=device(server,{linguaplay_cards:[{word:'猫'}],linguaplay_word_status:{'猫':'learning'}}), b=device(server);
  await signIn(a); await signIn(b);
  server.setOnline(false);
  a.raw.linguaplay_cards=[]; a.raw.linguaplay_word_status={};
  await assert.rejects(a.client.sync(),/saved on this device/);
  a.restart(); server.setOnline(true);
  await a.client.sync(); await b.client.sync();
  assert.deepEqual(b.raw.linguaplay_cards,[]);
  assert.deepEqual(b.raw.linguaplay_word_status,{});
  await b.client.sync(); await a.client.sync();
  assert.deepEqual(a.raw.linguaplay_cards,[]);
});

test('an edit made during a sync response is kept and uploaded in the next batch', async () => {
  const server=backend(), a=device(server,{linguaplay_word_status:{'猫':'learning'}}), b=device(server);
  await signIn(a); await signIn(b);
  a.raw.linguaplay_word_status['猫']='known';
  server.afterNextRpc(()=>{a.raw.linguaplay_word_status['猫']='none';});
  await a.client.sync(); await b.client.sync();
  assert.equal(a.raw.linguaplay_word_status['猫'],'none');
  assert.equal(b.raw.linguaplay_word_status['猫'],'none');
});

test('a lost-response retry does not overwrite another device that synced afterwards', async () => {
  const server=backend(), a=device(server,{linguaplay_word_status:{'猫':'learning'}}), b=device(server);
  await signIn(a); await signIn(b);
  a.raw.linguaplay_word_status['猫']='known'; server.loseNextResponse();
  await assert.rejects(a.client.sync());
  b.raw.linguaplay_word_status['猫']='none'; await b.client.sync();
  a.restart(); await a.client.sync();
  assert.equal(a.raw.linguaplay_word_status['猫'],'none');
});

test('switching accounts preserves separate local libraries and never uploads the previous account', async () => {
  const server=backend(), a=device(server,{linguaplay_cards:[{word:'猫'}]});
  await signIn(a,'a@example.com'); await a.client.signOut();
  a.raw.linguaplay_cards.push({word:'offline-private-a'});
  await signIn(a,'b@example.com');
  assert.deepEqual(a.raw.linguaplay_cards,[]);
  a.raw.linguaplay_cards.push({word:'private-b'}); await a.client.sync(); await a.client.signOut();
  await signIn(a,'a@example.com');
  assert.deepEqual(a.raw.linguaplay_cards.map(c=>c.word).sort(),['offline-private-a','猫'].sort());
  assert.ok(!JSON.stringify([...server.accounts.get([...server.accounts.keys()][1]).records.values()]).includes('offline-private-a'));
  await a.client.signOut(); server.setOnline(false);
  assert.equal((await a.client.status()).signedIn,false);
});

test('refreshes expired sessions privately and clears an invalid refresh without deleting learning data', async () => {
  const server=backend(), a=device(server,{linguaplay_cards:[{word:'猫'}]});
  await signIn(a);
  const sessionKey=[...a.privateData.keys()].find(k=>k.startsWith('session:'));
  a.privateData.get(sessionKey).expires_at=0;
  await a.client.sync();
  assert.ok(server.calls.some(c=>c.path==='/auth/v1/token'));
  a.privateData.get(sessionKey).expires_at=0; server.refresh.clear();
  await assert.rejects(a.client.sync());
  assert.equal((await a.client.status()).signedIn,false);
  assert.equal(a.raw.linguaplay_cards[0].word,'猫');
});

test('an early access-token rejection refreshes once and retries the same durable batch', async () => {
  const server=backend(), a=device(server,{linguaplay_word_status:{'猫':'learning'}});
  await signIn(a);server.tokens.clear();
  a.raw.linguaplay_word_status['猫']='known';
  await a.client.sync();
  assert.ok(server.calls.some(c=>c.path==='/auth/v1/token'));
  assert.equal((await a.client.status()).signedIn,true);
});

test('the email-code step survives an idle worker restart', async () => {
  const a=device(backend());
  await a.client.sendCode('learner@example.com');a.restart();
  assert.equal((await a.client.status()).pendingEmail,'learner@example.com');
});

test('pulls every page and uploads more than one batch without replacing unrelated remote entries', async () => {
  const server=backend(), statuses=Object.fromEntries(Array.from({length:450},(_,i)=>['単語'+i,'learning']));
  const a=device(server,{linguaplay_word_status:statuses}), b=device(server);
  await signIn(a); await signIn(b);
  assert.equal(Object.keys(b.raw.linguaplay_word_status).length,450);
  assert.ok(server.calls.filter(c=>c.path.includes('/rpc/')).every(c=>c.body.p_changes.length<=200));
});

test('rejects secret project keys and non-local insecure endpoints', () => {
  assert.equal(cloud.configFor({url:'',publishableKey:''}),null);
  assert.throws(()=>cloud.configFor({url:'http://example.com',publishableKey:'sb_publishable_x'}),/HTTPS/);
  assert.throws(()=>cloud.configFor({url:'https://x.supabase.co',publishableKey:'sb_secret_x'}),/never a secret/);
  const legacy='x.'+Buffer.from(JSON.stringify({role:'service_role'})).toString('base64url')+'.x';
  assert.throws(()=>cloud.configFor({url:'https://x.supabase.co',publishableKey:legacy}),/never service_role/);
});

test('sync preserves numeric vocabulary order in the existing worker storage format', async () => {
  const raw={linguaplay_word_status:{'日本語':'known','123':'learning','猫':'known'},
    linguaplay_word_status_order:{'123':{pos:1,seq:1}}};
  const records=await cloud.snapshot(raw);
  assert.deepEqual(Object.keys(records),['word:日本語','word:123','word:猫']);
  const restored=cloud.materialize(records);
  assert.deepEqual(restored.linguaplay_word_status_order,{'123':{pos:1,seq:1}});
});

test('PostgreSQL-incompatible strings are normalized before card identity and outbox creation', async () => {
  const server=backend(),a=device(server,{linguaplay_cards:[{word:'猫\0',sentence:'𠀀🙂\ud840'}],linguaplay_word_status:{'猫\0':'learning'}});
  await signIn(a);
  const batches=server.calls.filter(c=>c.path.includes('/rpc/')).flatMap(c=>c.body.p_changes);
  const card=batches.find(c=>c.kind==='card');
  assert.equal(card.value.word,'猫');assert.equal(card.value.sentence,'𠀀🙂�');
  assert.equal(batches.find(c=>c.kind==='word').key,'猫');
  const b=device(server,{linguaplay_cards:[{word:'猫',sentence:'𠀀🙂�'}]});await signIn(b);
  assert.equal(b.raw.linguaplay_cards.length,1);
});

test('normalization preserves importable words when stripping NUL would invalidate them', async () => {
  const server=backend(),a=device(server,{linguaplay_cards:[{word:'\0'}],
    linguaplay_word_status:{'\0 猫':'learning','犬':'known','__proto__\0':'known'}});
  await signIn(a);
  assert.equal(a.raw.linguaplay_cards[0].word,'�');
  assert.deepEqual(a.raw.linguaplay_word_status,{'� 猫':'learning','犬':'known','__proto__�':'known'});
});

test('a failed local apply does not acknowledge remote data or discard its outbox', async () => {
  const server=backend(), a=device(server,{linguaplay_cards:[{word:'猫'}]}), b=device(server);
  await signIn(a); await signIn(b);
  a.raw.linguaplay_cards.push({word:'犬'});
  server.afterNextRpc(()=>a.failNextWrite());
  await assert.rejects(a.client.sync(),/disk full/);
  a.restart(); await a.client.sync(); await b.client.sync();
  assert.equal(a.raw.linguaplay_cards.length,2);
  assert.equal(b.raw.linguaplay_cards.length,2);
});

test('recovery after a failed baseline commit never reuploads a downloaded status over a later device edit', async () => {
  const server=backend(),a=device(server,{linguaplay_word_status:{'猫':'learning'}}),b=device(server);
  await signIn(a);await signIn(b);
  b.raw.linguaplay_word_status['猫']='known';await b.client.sync();
  a.failVaultWhen((key,value)=>key.startsWith('state:') && value?.shadow?.['word:猫']?.status==='known' && !value.journal);
  await assert.rejects(a.client.sync(),/private storage unavailable/);
  assert.equal(a.raw.linguaplay_word_status['猫'],'known');
  b.raw.linguaplay_word_status['猫']='none';await b.client.sync();
  a.restart();await a.client.sync();
  assert.equal(a.raw.linguaplay_word_status['猫'],'none');
  await b.client.sync();assert.equal(b.raw.linguaplay_word_status['猫'],'none');
});

test('a local edit after a journaled apply failure is retained during recovery', async () => {
  const server=backend(),a=device(server,{linguaplay_word_status:{'猫':'learning'}}),b=device(server);
  await signIn(a);await signIn(b);
  b.raw.linguaplay_word_status['猫']='known';await b.client.sync();
  a.failVaultWhen((key,value)=>key.startsWith('state:') && value?.shadow?.['word:猫']?.status==='known' && !value.journal);
  await assert.rejects(a.client.sync());
  a.raw.linguaplay_word_status['猫']='new';a.restart();await a.client.sync();await b.client.sync();
  assert.equal(b.raw.linguaplay_word_status['猫'],'new');
});

test('account switches retain the apply marker needed for journal recovery', async () => {
  const server=backend(),a=device(server,{linguaplay_word_status:{'猫':'learning'}}),b=device(server);
  await signIn(a);await signIn(b);
  b.raw.linguaplay_word_status['猫']='known';await b.client.sync();
  a.failVaultWhen((key,value)=>key.startsWith('state:') && value?.shadow?.['word:猫']?.status==='known' && !value.journal);
  await assert.rejects(a.client.sync());
  await a.client.signOut();await signIn(a,'other@example.com');
  await a.client.signOut();
  b.raw.linguaplay_word_status['猫']='none';await b.client.sync();
  await signIn(a);await b.client.sync();
  assert.equal(a.raw.linguaplay_word_status['猫'],'none');
  assert.equal(b.raw.linguaplay_word_status['猫'],'none');
});

test('history is recorded only by trusted study pages and can only be cleared in Settings', async () => {
  const {storage}=require('./perf/lib/fakes');
  const {background}=require('./perf/lib/worker-fixture');
  const s=storage(), worker=background(s);
  const record={action:'RECORD_STUDY_HISTORY',title:'A video',word:'猫',sentence:'猫です。',position:42};
  const sender={id:'fixture-extension',url:'https://www.youtube.com/watch?v=abc&tracking=private'};
  assert.equal((await worker.request(record,sender)).success,true);
  assert.equal(s.state.linguaplay_study_history[0].url,'https://www.youtube.com/watch?v=abc');
  await worker.request({...record,title:'a'.repeat(299)+'𠀀',sentence:'🙂\0\ud840',position:55},sender);
  assert.equal(s.state.linguaplay_study_history[0].title,'a'.repeat(299));
  assert.equal(s.state.linguaplay_study_history[0].sentence,'🙂�');
  assert.equal(s.state.linguaplay_study_history.length,1);
  assert.equal(s.state.linguaplay_study_history[0].position,55);
  assert.equal((await worker.request(record,{...sender,url:'https://evil.example/'})).success,false);
  assert.equal((await worker.request({action:'CLEAR_STUDY_HISTORY'},sender)).success,false);
  assert.equal((await worker.request({action:'CLEAR_STUDY_HISTORY'},{id:'fixture-extension',url:'chrome-extension://fixture-extension/options.html'})).success,true);
  assert.deepEqual(s.state.linguaplay_study_history,[]);
});
