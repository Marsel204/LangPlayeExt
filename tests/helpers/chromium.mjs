import {spawn} from 'node:child_process';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';

export async function until(fn, label, timeout = 20000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try { const value = await fn(); if (value) return value; } catch (error) { last = error; }
    await new Promise(resolve => setTimeout(resolve,100));
  }
  throw new Error('Timed out waiting for ' + label + (last ? ': ' + last.message : ''));
}

export async function launchBrowser(extension, profileDir) {
  const profile = profileDir || await mkdtemp(path.join(tmpdir(),'lp-cloud-browser-'));
  const browser = spawn(process.env.CHROMIUM_PATH || 'chromium', [
    '--headless=new','--no-sandbox','--disable-gpu','--disable-background-networking','--disable-dev-shm-usage',
    '--window-size=1360,1000','--remote-debugging-port=0',`--user-data-dir=${profile}`,`--load-extension=${extension}`,'about:blank'
  ], {stdio:['ignore','ignore','pipe']});
  let ws;
  const pending = new Map(), errors = [];
  const close = async () => {
    ws?.close(); browser.kill('SIGTERM');
    await new Promise(resolve => { if (browser.exitCode !== null) resolve(); else browser.once('exit',resolve); });
    if (!profileDir) await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  };
  try {
    const url = await new Promise((resolve,reject) => {
      let stderr='';
      const timer=setTimeout(()=>reject(new Error('Chromium startup timed out: '+stderr.slice(-1200))),15000);
      browser.stderr.on('data',chunk=>{
        stderr+=chunk;
        const match=stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if(match){clearTimeout(timer);resolve(match[1]);}
      });
      browser.once('error',error=>{clearTimeout(timer);reject(error);});
    });
    ws=new WebSocket(url);
    await new Promise((resolve,reject)=>{ws.addEventListener('open',resolve,{once:true});ws.addEventListener('error',reject,{once:true});});
    let nextId=0;
    ws.addEventListener('message',event=>{
      const message=JSON.parse(event.data);
      if(message.id && pending.has(message.id)){
        const request=pending.get(message.id);pending.delete(message.id);clearTimeout(request.timer);
        if(message.error)request.reject(new Error(message.error.message));else request.resolve(message.result);
      }
      if(message.method==='Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
    });
    const rpc=(method,params={},sessionId)=>new Promise((resolve,reject)=>{
      const id=++nextId;
      const timer=setTimeout(()=>{pending.delete(id);reject(new Error('CDP timeout: '+method));},25000);
      pending.set(id,{resolve,reject,timer});
      ws.send(JSON.stringify({id,method,params,...(sessionId?{sessionId}:{})}));
    });
    const evaluate=async(sessionId,expression)=>{
      const value=await rpc('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true},sessionId);
      if(value.exceptionDetails) throw new Error(value.exceptionDetails.exception?.description || value.exceptionDetails.text);
      return value.result.value;
    };
    const worker=await until(async()=>{
      const {targetInfos}=await rpc('Target.getTargets');
      return targetInfos.find(t=>t.type==='service_worker'&&t.url.endsWith('/background.js'));
    },'extension worker');
    // URL.origin for chrome-extension: is "null" in Node's URL implementation.
    const extensionOrigin='chrome-extension://'+new URL(worker.url).hostname;
    const {targetId}=await rpc('Target.createTarget',{url:extensionOrigin+'/options.html#account-settings'});
    const {sessionId}=await rpc('Target.attachToTarget',{targetId,flatten:true});
    await rpc('Page.enable',{},sessionId);await rpc('Runtime.enable',{},sessionId);
    await until(()=>evaluate(sessionId,"document.readyState === 'complete' && !!document.getElementById('cloud-status')"),'account settings');
    return {rpc,sessionId,evaluate:expression=>evaluate(sessionId,expression),extensionOrigin,errors,close};
  } catch(error){await close();throw error;}
}
