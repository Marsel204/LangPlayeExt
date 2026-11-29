import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import cloud from '../js/cloud-sync.js';
import {database} from './helpers/cloud-backend.mjs';

test('Supabase migration enforces ownership, atomic sync, retry ordering, deletion, and pagination', async t => {
  const {db, asUser, rpc} = await database();
  const a = randomUUID(), b = randomUUID(), d1 = randomUUID(), d2 = randomUUID();
  await db.query('insert into auth.users values ($1), ($2)', [a,b]);
  const word = (key, status) => ({kind: 'word', key, value: {word: key, status}, deleted: false});
  try {
    await t.test('each account sees only its own data; anonymous access and direct writes are denied', async () => {
      await rpc(a,d1,1,0,[word('猫','learning')]);
      assert.equal((await rpc(b,randomUUID(),0,0,[])).records.length,0);
      assert.equal((await asUser(b, tx => tx.query('select * from public.learning_records'))).rows.length,0);
      assert.equal((await asUser(a, tx => tx.query('select * from public.learning_records'))).rows.length,1);
      await assert.rejects(asUser(null, tx => tx.query('select * from public.learning_records'), 'anon'), /permission denied/);
      await assert.rejects(asUser(a, tx => tx.query('delete from public.learning_records')), /permission denied/);
      await assert.rejects(asUser(null, tx => tx.query('select public.sync_learning_changes($1,0,0,\'[]\')',[d1]), 'anon'), /permission denied/);
      await assert.rejects(rpc(null,d1,0,0,[]), /Sign in/);
    });
    await t.test('lost-response retries cannot overwrite a later device; tombstones remain readable', async () => {
      await rpc(a,d2,1,0,[word('猫','known')]);
      const retry = await rpc(a,d1,1,0,[word('猫','learning')]);
      assert.equal(retry.records[0].value.status,'known');
      const deleted = await rpc(a,d2,2,retry.cursor,[{kind:'word',key:'猫',deleted:true}]);
      assert.equal(deleted.records[0].deleted,true);
      const retryAgain = await rpc(a,d1,1,0,[word('猫','learning')]);
      assert.equal(retryAgain.records[0].deleted,true);
    });
    await t.test('invalid batches roll back all edits and do not advance the device sequence', async () => {
      await assert.rejects(rpc(a,d2,3,0,[word('犬','learning'),word('魚','invalid')]), /Invalid vocabulary/);
      const page = await rpc(a,d2,2,0,[]);
      assert.ok(!page.records.some(r=>r.key==='犬'));
      await assert.rejects(rpc(a,d2,5,0,[word('魚','learning')]), /device sequence/);
      await assert.rejects(rpc(a,d2,3,0,[{...word('魚','known'),user_id:b}]), /Invalid learning record/);
    });
    await t.test('grammar counts and newest examples merge without decreasing', async () => {
      const record = (count,lastSeen,example) => ({kind:'grammar',key:'n5-te-iru',deleted:false,value:{count,lastSeen,example}});
      await rpc(a,d2,3,0,[record(9,200,'new')]);
      const page = await rpc(a,d1,2,0,[record(3,100,'old')]);
      assert.deepEqual(page.records.find(r=>r.kind==='grammar').value,{count:9,lastSeen:200,example:'new'});
      const corrected=await rpc(a,d1,3,page.cursor,[record(2,50,'older backup')]);
      assert.equal(corrected.records.length,1);
      assert.deepEqual(corrected.records[0].value,{count:9,lastSeen:200,example:'new'});
    });
    await t.test('more than one page is delivered without skipped revisions', async () => {
      const d = randomUUID();
      await rpc(b,d,1,0,Array.from({length:200},(_,i)=>word('単語'+i,'learning')));
      const first = await rpc(b,d,2,0,Array.from({length:5},(_,i)=>word('追加'+i,'known')));
      assert.equal(first.records.length,200); assert.equal(first.more,true);
      const second = await rpc(b,d,2,first.cursor,[]);
      assert.equal(second.records.length,5); assert.equal(second.more,false);
      assert.ok(second.records.every(r=>r.revision>first.cursor));
      assert.equal(new Set([...first.records,...second.records].map(r=>r.key)).size,205);
      assert.equal((await rpc(b,d,2,second.cursor,[])).records.length,0);
    });
  } finally { await db.close(); }
});


test('normalized supplementary characters and NUL-containing local text reach PostgreSQL', async () => {
  const {db,rpc}=await database();
  const user=randomUUID();
  try {
    await db.query('insert into auth.users values ($1)',[user]);
    const records=await cloud.snapshot({linguaplay_cards:[{word:'猫\0',sentence:'𠀀🙂\ud840'}],
      linguaplay_word_status:{'猫\0':'learning'},linguaplay_grammar_seen:{'n5-test':{count:1,lastSeen:1,example:'🙂\0\ud840'}}});
    const changes=cloud.changesBetween(records,{});
    const result=await rpc(user,randomUUID(),1,0,changes);
    assert.equal(result.records.length,3);
    assert.equal(result.records.find(r=>r.kind==='card').value.sentence,'𠀀🙂�');
    assert.equal(result.records.find(r=>r.kind==='word').key,'猫');
    assert.equal(result.records.find(r=>r.kind==='grammar').value.example,'🙂�');
  } finally {await db.close();}
});


test('the SQL byte cap accepts the maximum escaped client-valid card', async () => {
  const {db,rpc}=await database();const user=randomUUID();
  try {
    await db.query('insert into auth.users values ($1)',[user]);
    const card=Object.fromEntries(['word','reading','romaji','meaning','sentence','sentence_en','date'].map(key=>[key,'\x01'.repeat(4000)]));
    const records=await cloud.snapshot({linguaplay_cards:[card]});
    const result=await rpc(user,randomUUID(),1,0,cloud.changesBetween(records,{}));
    assert.deepEqual(result.records[0].value,card);
  } finally {await db.close();}
});
