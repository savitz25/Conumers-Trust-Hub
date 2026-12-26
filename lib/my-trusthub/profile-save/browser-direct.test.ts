import assert from 'node:assert/strict';
import test from 'node:test';
import {handleProfileConfirmation,PROFILE_CONFIRM_PATH} from './browser.ts';
import {SourceBusyError} from './source-read-retry.ts';
import {fixture} from './browser.fixture.ts';

const RETURN='https://www.movetrusthub.com/companies/fixture-mover';
const back=(r:Response)=>{assert.equal(r.status,303);assert.equal(r.headers.get('location'),RETURN);};

test('OC-A one-click Save with a verified parent session: one Saved row, no confirmation form, straight back to the profile',async()=>{
  const f=await fixture({environment:'production',intent:'save'});try{
    f.login();back(await f.get());
    assert.equal(f.backend.count('saves'),1);assert.equal(f.acks,1);
    // No Project is ever attached by a one-click Save.
    assert.equal(f.backend.count('memberships'),0);
  }finally{f.close();}
});

test('OC-B repeated Save is idempotent: reload and a second click never duplicate the Saved row',async()=>{
  const f=await fixture({environment:'production',intent:'save'});try{
    f.login();back(await f.get());back(await f.get());assert.equal(f.backend.count('saves'),1);
    const second=await f.again('save');back(await second.get());
    // Both arrivals really committed (first, its reload, second click) against one row.
    assert.equal(f.acks,3);
    assert.equal(f.backend.count('saves'),1);
  }finally{f.close();}
});

test('OC-C one-click Unsave with a verified parent session removes only that owner\'s Saved row',async()=>{
  const f=await fixture({environment:'production',intent:'save'});try{
    f.login();back(await f.get());assert.equal(f.backend.count('saves'),1);
    // Another account's Unsave cannot touch it.
    f.login('consumer-b','session-b');back(await (await f.again('unsave')).get());
    assert.equal(f.unsaves,1);assert.equal(f.backend.count('saves'),1);
    f.login();const unsave=await f.again('unsave');back(await unsave.get());
    assert.equal(f.unsaves,2);assert.equal(f.backend.count('saves'),0);
    // Each verified Unsave is acknowledged to the source as "not in this account";
    // account B held no row, account A's was removed.
    assert.equal(f.released.length,2);
    // The Unsave arrival never accepts a posted confirmation and never saves.
    assert.equal((await handleProfileConfirmation(f.post('csrf=x&confirm=yes',unsave.cookie),f.b)).status,503);
    assert.equal(f.backend.count('saves'),0);
    // Save is available again afterwards.
    back(await (await f.again('save')).get());assert.equal(f.backend.count('saves'),1);
  }finally{f.close();}
});

test('OC-C2 a refused or signed-out Unsave is never acknowledged: the source keeps treating the profile as saved here',async()=>{
  const f=await fixture({environment:'production',intent:'save'});try{
    f.login();back(await f.get());assert.equal(f.backend.count('saves'),1);
    // Removal failed in the account.
    f.refuseUnsave();back(await (await f.again('unsave')).get());
    assert.equal(f.backend.count('saves'),1);assert.equal(f.released.length,0);
    // Filed in a Project: the conflict is protected and the customer is told
    // exactly that, with the way back to the profile. Nothing is acknowledged.
    f.refuseUnsave(false);f.fileInProject();
    const filed=await (await f.again('unsave')).get();assert.equal(filed.status,200);
    const page=await filed.text();
    assert.match(page,/Still saved in My TrustHub/);assert.match(page,/filed in one of your Projects/);assert.match(page,/href="\/my\/saved"/);
    assert.ok(page.includes(`href="${RETURN}"`));
    assert.equal(f.backend.count('saves'),1);assert.equal(f.backend.count('memberships'),0);assert.equal(f.released.length,0);
    f.fileInProject(false);
    // Signed out: nothing is removed and nothing is acknowledged.
    f.refuseUnsave(false);f.logout();back(await (await f.again('unsave')).get());
    assert.equal(f.backend.count('saves'),1);assert.equal(f.released.length,0);
    // Arrival alone (the cross-site POST) removes nothing; only the follow-up GET does.
    f.login();const pending=await f.again('unsave');
    assert.equal(f.backend.count('saves'),1);assert.equal(f.released.length,0);
    back(await pending.get());assert.equal(f.backend.count('saves'),0);assert.equal(f.released.length,1);
    // Reload of the same Unsave: still acknowledged, nothing else changes.
    back(await pending.get());assert.equal(f.backend.count('saves'),0);assert.equal(f.released.length,2);
  }finally{f.close();}
});

test('OC-D parent Save failure returns to the profile with no acknowledgement (no false account success)',async()=>{
  const f=await fixture({environment:'production',intent:'save'});try{
    f.login();f.backend.failReceipt=true;back(await f.get());
    assert.equal(f.acks,0);
  }finally{f.close();}
});

test('OC-E signed out: Save and Unsave return without asking; the staged continuation finishes after sign-in',async()=>{
  const f=await fixture({environment:'production',intent:'save'});try{
    back(await f.get());assert.equal(f.backend.count('saves'),0);assert.equal(f.acks,0);
    back(await (await f.again('unsave')).get());assert.equal(f.unsaves,0);
    // Same staged continuation, now authenticated: completes with no further step.
    f.login();back(await f.get());assert.equal(f.backend.count('saves'),1);assert.equal(f.acks,1);
  }finally{f.close();}
  const g=await fixture({environment:'production',intent:'save_signin'});try{
    const gate=await g.get();assert.equal(gate.status,200);assert.match(await gate.text(),/Sign in to continue/);
    assert.equal(g.backend.count('saves'),0);
    g.login();back(await g.get());assert.equal(g.backend.count('saves'),1);
  }finally{g.close();}
});

test('OC-F/G Save and Unsave write Saved rows only: no Watch store exists on this path',async()=>{
  const f=await fixture({environment:'production',intent:'save'});try{
    f.login();back(await f.get());back(await (await f.again('unsave')).get());
    const tables=f.backend.db.prepare("SELECT group_concat(name) AS names FROM (SELECT name FROM sqlite_master WHERE type='table' ORDER BY name)").get() as {names:string};
    assert.equal(tables.names,'consumed,memberships,objects,quota,saves');
    assert.equal(Object.keys(f.b).some(k=>/watch/i.test(k)),false);
  }finally{f.close();}
});

test('OC-H arrival accepts only the three intents from the Move origin; the explicit form is unchanged without one',async()=>{
  const f=await fixture({environment:'production'});try{
    const arrive=(body:string,from=f.sourceOrigin)=>handleProfileConfirmation(f.post(body,'',from),f.b);
    const ref=f.continuation.continuationRef;
    assert.equal((await arrive(f.arrivalBody(ref,'watch'))).status,503);
    assert.equal((await arrive(`continuationRef=${ref}&intent=save&intent=unsave`)).status,503);
    assert.equal((await arrive(f.arrivalBody(ref,'save'),'https://movetrusthub.com')).status,503);
    assert.equal((await arrive(f.arrivalBody(ref,'save'),f.origin)).status,503);
    // No intent: sign-in gate then the existing confirmation form; nothing is saved by a GET.
    f.login();assert.match(await(await f.get()).text(),/Save these selected profiles/);
    assert.equal(f.backend.count('saves'),0);
  }finally{f.close();}
});

test('OC-I a busy continuation read is retried and the account commit runs once',async()=>{
  const f=await fixture({environment:'production',intent:'save',sourceScript:['busy','busy','ok'],sleep:async()=>{}});try{
    assert.equal(f.sourceCalls,3);
    f.login();back(await f.get());
    assert.equal(f.backend.count('saves'),1);assert.equal(f.acks,1);
    back(await f.get());
    assert.equal(f.backend.count('saves'),1);
  }finally{f.close();}
});

test('OC-J three busy reads stay unavailable and Try again reuses the same continuation once',async()=>{
  const lines:string[]=[];const warn=console.warn;
  console.warn=(line?:unknown)=>{lines.push(String(line));};
  try{
    const f=await fixture({environment:'production',intent:'save',sourceScript:['busy','busy','busy'],arrivalStatus:503,sleep:async()=>{}});try{
      assert.equal(f.sourceCalls,3);assert.equal(f.backend.count('saves'),0);assert.equal(f.acks,0);
      const page=await f.arrival.text();
      assert.match(page,/Save is unavailable right now/);assert.match(page,/>Try again</);
      assert.match(page,new RegExp(`name="continuationRef" value="${f.continuation.continuationRef}"`));
      assert.match(page,/name="intent" value="save"/);
      const logged=lines.filter(line=>line.includes('my_trusthub_v23_profile_save_unavailable')).at(-1)!;
      const row=JSON.parse(logged);
      assert.deepEqual(Object.keys(row).sort(),['action','code','event','requestId']);
      assert.equal(row.code,'busy');assert.equal(row.action,'source');
      assert.doesNotMatch(logged,/@/);assert.doesNotMatch(logged,new RegExp(f.continuation.continuationRef));
      f.login();
      const again=await handleProfileConfirmation(f.post(f.arrivalBody(f.continuation.continuationRef,'save'),'',f.sourceOrigin),f.b);
      assert.equal(again.status,303);
      const cookie=again.headers.get('set-cookie')!.split(';')[0];
      const read=()=>handleProfileConfirmation(new Request(f.origin+PROFILE_CONFIRM_PATH,{headers:{cookie}}),f.b);
      back(await read());assert.equal(f.backend.count('saves'),1);
      back(await read());assert.equal(f.backend.count('saves'),1);
    }finally{f.close();}
  }finally{console.warn=warn;}
});

test('OC-K a refused source read is not retried and commits nothing',async()=>{
  const f=await fixture({environment:'production',intent:'save',sourceScript:['deny','ok','ok'],arrivalStatus:503,sleep:async()=>{}});try{
    assert.equal(f.sourceCalls,1);assert.equal(f.backend.count('saves'),0);assert.equal(f.acks,0);
  }finally{f.close();}
});

test('OC-L a busy acknowledgement is not retried and does not duplicate the saved row',async()=>{
  const f=await fixture({environment:'production',intent:'save',sleep:async()=>{}});try{
    f.login();let calls=0;
    f.b.acknowledge=async()=>{calls++;throw new SourceBusyError();};
    back(await f.get());
    assert.equal(calls,1);assert.equal(f.backend.count('saves'),1);
  }finally{f.close();}
});
