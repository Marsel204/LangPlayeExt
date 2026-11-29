// Real extension + two independent Chromium profiles + the actual SQL migration.
// Email and token issuance are fixtures; no live user account is touched.
import assert from 'node:assert/strict';
import {cp,mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {startBackend} from './helpers/cloud-backend.mjs';
import {launchBrowser,until} from './helpers/chromium.mjs';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const temp=await mkdtemp(path.join(tmpdir(),'lp-cloud-proof-'));
const extension=path.join(temp,'extension');
let backend,a,b;
const request=(browser,action,fields={})=>browser.evaluate(`new Promise(resolve=>chrome.runtime.sendMessage(${JSON.stringify({action,...fields})},resolve))`);
const get=browser=>browser.evaluate('chrome.storage.local.get(null)');
const seed=(browser,values)=>browser.evaluate(`chrome.storage.local.set(${JSON.stringify(values)})`);
async function signIn(browser,email){
  await browser.evaluate(`document.getElementById('cloud-email').value=${JSON.stringify(email)};document.getElementById('cloud-email-form').requestSubmit()`);
  await until(()=>browser.evaluate("!document.getElementById('cloud-code-form').hidden && !document.getElementById('cloud-send-code').disabled"),'email code sent');
  await browser.evaluate("document.getElementById('cloud-code').value='123456';document.getElementById('cloud-code-form').requestSubmit()");
  await until(()=>browser.evaluate("!document.getElementById('cloud-signed-in').hidden && !document.getElementById('cloud-sync-now').disabled"),'signed in');
  assert.match(await browser.evaluate("document.getElementById('cloud-status').textContent"),/Last synced/);
}
async function clickSync(browser){
  await browser.evaluate("document.getElementById('cloud-sync-now').click()");
  await until(()=>browser.evaluate("!document.getElementById('cloud-sync-now').disabled"),'sync finished');
}
async function capture(browser,name,width=1360,height=1000,dark=false,anchor='account-settings'){
  const directory=process.env.LP_CLOUD_SHOTS;
  if(!directory)return;
  await mkdir(directory,{recursive:true});
  await browser.rpc('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false},browser.sessionId);
  await browser.rpc('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:dark?'dark':'light'}]},browser.sessionId);
  await browser.evaluate('document.fonts.ready');
  await browser.evaluate("document.documentElement.style.scrollBehavior='auto';document.body.style.scrollBehavior='auto'");
  await browser.evaluate(`document.getElementById(${JSON.stringify(anchor)}).scrollIntoView({block:'start',behavior:'instant'})`);
  await browser.rpc('Runtime.evaluate',{expression:'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))',awaitPromise:true},browser.sessionId);
  const {data}=await browser.rpc('Page.captureScreenshot',{format:'png'},browser.sessionId);
  await writeFile(path.join(directory,name+'.png'),Buffer.from(data,'base64'));
  assert.ok(await browser.evaluate('document.documentElement.scrollWidth <= innerWidth'),'no horizontal overflow');
}
async function captureFull(browser,name,width,dark){
  const directory=process.env.LP_CLOUD_SHOTS;if(!directory)return;
  await browser.rpc('Emulation.setDeviceMetricsOverride',{width,height:1000,deviceScaleFactor:1,mobile:false},browser.sessionId);
  await browser.rpc('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:dark?'dark':'light'}]},browser.sessionId);
  await browser.evaluate("scrollTo({top:0,behavior:'instant'});document.fonts.ready");
  const {cssContentSize}=await browser.rpc('Page.getLayoutMetrics',{},browser.sessionId);
  const {data}=await browser.rpc('Page.captureScreenshot',{format:'png',captureBeyondViewport:true,
    clip:{x:0,y:0,width:cssContentSize.width,height:cssContentSize.height,scale:1}},browser.sessionId);
  await writeFile(path.join(directory,name+'.png'),Buffer.from(data,'base64'));
}

try{
  await cp(root,extension,{recursive:true,filter:source=>{
    const relative=path.relative(root,source);
    return !['node_modules','.git','.impeccable','docs/reviews'].some(skip=>relative===skip||relative.startsWith(skip+path.sep));
  }});
  backend=await startBackend();
  await writeFile(path.join(extension,'js/supabase-config.js'),`globalThis.LINGUAPLAY_SUPABASE=Object.freeze(${JSON.stringify({url:backend.url,publishableKey:'sb_publishable_fixture'})});`);
  a=await launchBrowser(extension,path.join(temp,'device-a'));
  b=await launchBrowser(extension,path.join(temp,'device-b'));
  await until(()=>a.evaluate("!document.getElementById('cloud-sign-in').hidden"),'sign-in available');
  await capture(a,'signed-out-desktop-light');
  await capture(a,'signed-out-mobile-dark',390,844,true);
  await a.rpc('Emulation.setDeviceMetricsOverride',{width:1360,height:1000,deviceScaleFactor:1,mobile:false},a.sessionId);
  await a.evaluate("document.getElementById('cloud-email').value='learner@example.com';document.getElementById('cloud-email-form').requestSubmit()");
  await until(()=>a.evaluate("!document.getElementById('cloud-code-form').hidden && !document.getElementById('cloud-send-code').disabled"),'code entry');
  await capture(a,'email-code-desktop-dark',1360,1000,true);
  await a.evaluate("document.getElementById('cloud-code').value='654321';document.getElementById('cloud-code-form').requestSubmit()");
  await until(()=>a.evaluate("document.getElementById('cloud-status').textContent.includes('invalid or expired')"),'invalid code recovery');
  const history={url:'https://www.youtube.com/watch?v=example',title:'Japanese practice',word:'猫',sentence:'猫がいる。',position:42,lastStudied:Date.now()};
  await seed(a,{linguaplay_cards:[{word:'猫',reading:'ねこ',meaning:'cat',sentence:'猫がいる。'}],
    linguaplay_word_status:{'猫':'learning'},linguaplay_grammar_seen:{'n5-te-iru':{count:3,lastSeen:Date.now(),example:'勉強している。'}},
    linguaplay_study_history:[history],linguaplay_9router_key:'device-only-key',linguaplay_ankiconnect_url:'http://localhost:8765'});
  await signIn(a,'learner@example.com');
  await seed(b,{linguaplay_cards:[{word:'犬',meaning:'dog'}]});
  await signIn(b,'learner@example.com');await clickSync(a);
  const synced=await get(b);
  assert.equal(synced.linguaplay_cards.length,2);assert.equal(synced.linguaplay_word_status['猫'],'learning');
  assert.equal(synced.linguaplay_grammar_seen['n5-te-iru'].count,3);assert.equal(synced.linguaplay_study_history[0].sentence,'猫がいる。');
  // Replacing progress with an older backup must receive the server's correction.
  await seed(a,{linguaplay_grammar_seen:{'n5-te-iru':{count:1,lastSeen:1,example:'古い記録。'}}});
  await clickSync(a);
  assert.equal((await get(a)).linguaplay_grammar_seen['n5-te-iru'].count,3);
  // Settings accepts these backup words; normalization must not block unrelated edits.
  await a.evaluate(`(() => {
    const payload=JSON.stringify({version:1,app:'LinguaPlay',wordStatus:${JSON.stringify({'\u0000 猫':'learning','犬':'known'})},grammarSeen:{}});
    const transfer=new DataTransfer();transfer.items.add(new File([payload],'backup.json',{type:'application/json'}));
    const input=document.getElementById('progress-import-file');input.files=transfer.files;
    input.dispatchEvent(new Event('change',{bubbles:true}));
  })()`);
  await until(async()=>!!(await get(a)).linguaplay_word_status['\0 猫'],'imported NUL-prefixed word');
  await clickSync(a);await clickSync(b);
  assert.equal((await get(b)).linguaplay_word_status['� 猫'],'learning');
  assert.equal((await get(b)).linguaplay_word_status['犬'],'known');
  assert.equal(synced.linguaplay_9router_key,undefined);
  assert.ok(!JSON.stringify(synced).includes('access-'));assert.ok(!JSON.stringify(synced).includes('refresh-'));
  assert.ok(!JSON.stringify(backend.calls.filter(c=>c.path.includes('/rpc/'))).includes('device-only-key'));
  assert.match(await b.evaluate("document.querySelector('#study-history a').href"),/t=42/);
  assert.equal(await b.evaluate("document.getElementById('settings-save-state').textContent"),'No pending changes');
  await capture(a,'signed-in-desktop-light');await capture(a,'signed-in-mobile-dark',390,844,true);
  await captureFull(a,'full-desktop-light',1360,false);await captureFull(a,'full-mobile-dark',390,true);
  await capture(a,'history-desktop-light',1360,1000,false,'history-settings');
  await capture(a,'history-mobile-dark',390,844,true,'history-settings');
  // Offline edits are retained across a full browser restart, including the session.
  backend.setOnline(false);
  await request(a,'SET_WORD_STATUS',{word:'猫',status:'known'});await clickSync(a);
  assert.match(await a.evaluate("document.getElementById('cloud-status').textContent"),/saved on this device/);
  assert.equal((await get(a)).linguaplay_word_status['猫'],'known');
  await capture(a,'offline-mobile-dark',390,844,true);
  await a.close();a=null;backend.setOnline(true);
  a=await launchBrowser(extension,path.join(temp,'device-a'));
  await until(async()=>{
    const response=await request(a,'CLOUD_STATUS');
    return response.status.signedIn&&response.status.lastSync&&!response.status.error;
  },'session restored after browser restart');
  await clickSync(a);await clickSync(b);
  assert.equal((await get(b)).linguaplay_word_status['猫'],'known');
  // Clear in Settings propagates; unchanged data on device B cannot restore it.
  await request(a,'CLEAR_CARDS');await clickSync(a);await clickSync(b);
  assert.deepEqual((await get(b)).linguaplay_cards,[]);
  await a.evaluate("window.confirm=()=>true;document.getElementById('clear-study-history').click()");
  await until(async()=>!(await get(a)).linguaplay_study_history.length,'history cleared');
  await clickSync(a);await clickSync(b);
  assert.deepEqual((await get(b)).linguaplay_study_history,[]);
  await request(b,'CLOUD_SIGN_OUT');await signIn(b,'other@example.com');
  assert.deepEqual((await get(b)).linguaplay_word_status,{});
  await request(b,'CLOUD_SIGN_OUT');await signIn(b,'learner@example.com');
  assert.equal((await get(b)).linguaplay_word_status['猫'],'known');
  assert.deepEqual(a.errors,[]);assert.deepEqual(b.errors,[]);
  await a.close();a=null;await b.close();b=null;
  // The default shipped build remains usable without any cloud configuration.
  a=await launchBrowser(root);
  await until(()=>a.evaluate("!document.getElementById('cloud-not-configured').hidden"),'unconfigured build');
  assert.equal(await a.evaluate("document.getElementById('cloud-sign-in').hidden"),true);
  await capture(a,'unconfigured-desktop-light');
  console.log('PASS: real extension email-code UI, two-device sync, SQL/RLS, offline browser restart, clears, account isolation, private token storage, responsive light/dark settings. Email delivery is a fixture.');
}finally{
  await a?.close();await b?.close();await backend?.close();await rm(temp,{recursive:true,force:true});
}
