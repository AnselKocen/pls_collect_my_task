const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net');
const {once}=require('node:events'),{spawn}=require('node:child_process');
const {Store}=require('../storage/store');
const {localDate}=require('../tasks/dates');

function fixture(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'memo-notification-'));
  const stores=[];
  t.after(()=>{for(const store of stores)try{store.close();}catch{}fs.rmSync(dir,{recursive:true,force:true});});
  const open=()=>{const store=new Store(dir,{automaticBackup:false});stores.push(store);return store;};
  return {dir,open,store:open()};
}
const created=(year,month,day,hour,minute)=>new Date(year,month-1,day,hour,minute,0).toISOString();

test('notification claim is durable, exclusive, retryable after expiry, and acknowledges only its current lease',t=>{
  const f=fixture(t),id=f.store.enqueueTestNotification(new Date(0));
  const [first]=f.store.claimNotifications({consumer:'macos',limit:1,now:1000,leaseMs:100});
  assert.equal(first.notificationId,id);
  assert.equal(f.store.read('scheduled').pending.length,1,'Claiming does not remove the durable reminder');
  assert.deepEqual(f.store.claimNotifications({consumer:'windows',now:1050}),[],'Another launcher cannot claim an active lease');
  assert.equal(f.store.ackNotification(id,'wrong',{now:1050}),false);
  assert.equal(f.store.releaseNotification(id,'wrong',{now:1050}),false);
  f.store.close();
  const reopened=f.open();
  assert.deepEqual(reopened.claimNotifications({consumer:'macos',now:1050}),[],'A process restart does not lose the lease');
  assert.equal(reopened.ackNotification(id,first.leaseToken,{now:1101}),false,'An expired lease cannot acknowledge before or after another claim');
  const [retry]=reopened.claimNotifications({consumer:'windows',now:1101});
  assert.equal(retry.notificationId,id,'OS notification ID remains stable across retries');
  assert.notEqual(retry.leaseToken,first.leaseToken);
  assert.equal(reopened.ackNotification(id,first.leaseToken,{now:1102}),false);
  assert.equal(reopened.releaseNotification(id,retry.leaseToken,{now:1102,error:'synthetic OS submission failure'}),true);
  const [again]=reopened.claimNotifications({consumer:'macos',now:1103});
  assert.equal(again.notificationId,id);
  assert.equal(reopened.ackNotification(id,again.leaseToken,{now:1104}),true);
  assert.equal(reopened.read('scheduled').pending.length,0);
  assert.equal(reopened.ackNotification(id,again.leaseToken,{now:1105}),true,'Lost acknowledgement responses can be retried');
  assert.equal(reopened.ackNotification(id,retry.leaseToken,{now:1105}),false);
});

test('notification acknowledgement history stays bounded and old duplicate public IDs gain distinct stable IDs',t=>{
  const {store}=fixture(t);
  store.update('scheduled',data=>{data.pending=[{id:'test',message:'one'},{id:'test',message:'two'}];});
  const legacy=store.claimNotifications({consumer:'macos',now:10});
  assert.equal(legacy.length,2);
  assert.notEqual(legacy[0].notificationId,legacy[1].notificationId);
  for(const item of legacy)assert.equal(store.ackNotification(item.notificationId,item.leaseToken,{now:11}),true);
  for(let i=0;i<270;i++) {
    store.enqueueTestNotification();
    const [item]=store.claimNotifications({consumer:'windows',now:100+i});
    assert.equal(store.ackNotification(item.notificationId,item.leaseToken,{now:100+i}),true);
  }
  assert.equal(JSON.parse(store.meta('notificationAcks')).length,256);
});

test('due reminders catch up once, handle additions in an already-scanned minute, and do not replay daily history',t=>{
  const {store}=fixture(t);
  const run=(date,time)=>store.fireReminders(date,time,created(...date.split('-').map(Number),...time.split(':').map(Number)));
  const daily={id:'daily',content:'daily',time:'10:00',date:null,createdAt:created(2026,1,1,9,0)};
  store.update('scheduled',data=>{data.tasks=[daily,{id:'once',content:'once',date:'2026-01-01',time:'10:00',createdAt:created(2026,1,1,9,0)}];});
  assert.equal(run('2026-01-01','09:59'),0);
  assert.equal(run('2026-01-01','10:15'),2,'Sleep across the target minute still queues due reminders');
  assert.equal(run('2026-01-01','10:16'),0);
  assert.equal(run('2026-01-01','10:00'),0,'A clock moving back cannot duplicate the occurrence');
  assert.equal(store.read('scheduled').tasks.length,1);
  assert.equal(run('2026-01-07','11:00'),1,'Only the most recent missed daily occurrence is emitted');
  assert.equal(store.read('scheduled').pending.at(-1).scheduledDate,'2026-01-07');
  assert.equal(run('2026-01-07','11:00'),0);

  assert.equal(run('2026-01-07','11:30'),0);
  store.update('scheduled',data=>data.tasks.push({id:'new-in-minute',content:'new',date:'2026-01-07',time:'11:30',createdAt:created(2026,1,7,11,30)}));
  assert.equal(run('2026-01-07','11:30'),1,'New tasks in an already checked minute are not skipped');

  store.update('scheduled',data=>data.tasks.push({id:'too-new',content:'created after last due',date:null,time:'09:00',createdAt:created(2026,1,7,11,30)}));
  assert.equal(run('2026-01-07','12:00'),0,'No daily occurrence before creation is replayed');
  assert.equal(run('2026-01-08','09:10'),1);
});

test('legacy daily schedules begin observation now and latest missed occurrence can belong to yesterday',t=>{
  const {store}=fixture(t);
  store.update('scheduled',data=>{data.tasks=[{id:'legacy',content:'legacy',date:null,time:'10:00',createdAt:null}];});
  assert.equal(store.fireReminders('2026-02-01','18:00',created(2026,2,1,18,0)),0);
  assert.equal(store.fireReminders('2026-02-02','09:00',created(2026,2,2,9,0)),0);
  assert.equal(store.fireReminders('2026-02-03','09:00',created(2026,2,3,9,0)),1);
  assert.equal(store.read('scheduled').pending[0].scheduledDate,'2026-02-02');
  assert.equal(store.fireReminders('2026-02-03','09:00',created(2026,2,3,9,0)),0);
});

test('leases and occurrence markers survive SQLite and legacy JSON backup boundaries',async t=>{
  const {store,dir}=fixture(t);
  store.update('scheduled',data=>{data.tasks=[{id:'daily',content:'daily',date:null,time:'10:00',createdAt:created(2026,1,1,9,0)}];});
  store.fireReminders('2026-01-01','10:10',created(2026,1,1,10,10));
  const [claimed]=store.claimNotifications({consumer:'macos',now:100});
  const before=store.read('scheduled');
  const backup=await store.createBackup();
  store.ackNotification(claimed.notificationId,claimed.leaseToken,{now:101});
  await store.restore(store.backupPath(backup.name));
  assert.deepEqual(store.read('scheduled'),before,'SQLite restores keep the pending lease and task ledger');
  assert.deepEqual(store.claimNotifications({consumer:'windows',now:101}),[]);
  const exported=store.exportLegacy();
  const legacyDir=path.join(dir,'legacy-import');fs.mkdirSync(legacyDir);
  for(const [name,value]of Object.entries(exported))fs.writeFileSync(path.join(legacyDir,name),JSON.stringify(value));
  const imported=new Store(legacyDir,{automaticBackup:false});
  try {
    assert.deepEqual(imported.read('scheduled'),before);
    assert.equal(imported.fireReminders('2026-01-01','10:20',created(2026,1,1,10,20)),0);
    assert.equal(imported.claimNotifications({consumer:'windows',now:121000})[0].notificationId,claimed.notificationId);
  } finally { imported.close(); }
});

test('daily catch-up follows local calendar dates across DST transitions',async t=>{
  const script=`const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');const {Store}=require(${JSON.stringify(path.resolve(__dirname,'../storage/store'))});const dir=fs.mkdtempSync(path.join(os.tmpdir(),'memo-dst-'));const s=new Store(dir,{automaticBackup:false});try{s.update('scheduled',d=>{d.tasks=[{id:'spring',content:'spring',time:'02:30',date:null,createdAt:new Date(2026,2,7,9,0).toISOString()}]});assert.equal(s.fireReminders('2026-03-08','03:05',new Date(2026,2,8,3,5).toISOString()),1);assert.equal(s.read('scheduled').pending[0].scheduledDate,'2026-03-08');s.update('scheduled',d=>{d.tasks=[{id:'fall',content:'fall',time:'01:30',date:null,createdAt:new Date(2026,9,31,9,0).toISOString()}];d.pending=[]});assert.equal(s.fireReminders('2026-11-01','01:30',new Date(2026,10,1,1,30).toISOString()),1);assert.equal(s.fireReminders('2026-11-01','02:00',new Date(2026,10,1,2,0).toISOString()),0);assert.equal(s.fireReminders('2026-11-01','01:30',new Date(2026,10,1,1,30).toISOString()),0);}finally{s.close();fs.rmSync(dir,{recursive:true,force:true})}`;
  const child=spawn(process.execPath,['-e',script],{env:{...process.env,TZ:'America/New_York'},stdio:['ignore','pipe','pipe']});
  let errors='';child.stderr.on('data',chunk=>errors+=chunk);const [code]=await once(child,'close');assert.equal(code,0,errors);
});

test('native notification API requires local identity, leases without destructive GET, and releases failed submissions',{timeout:20000},async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'memo-notification-api-'));
  const probe=net.createServer();probe.listen(0,'127.0.0.1');await once(probe,'listening');
  const port=probe.address().port;await new Promise(resolve=>probe.close(resolve));
  const child=spawn(process.execPath,[path.join(__dirname,'../server.js')],{env:{...process.env,MEMO_DATA_DIR:dir,MEMO_CONFIG_DIR:dir,MEMO_ELECTRON:'1',MEMO_BROWSER_LAUNCHER:'1',MEMO_INSTANCE_ID:'notification-api-fixture',PORT:String(port),CLAUDE_CLI:path.join(dir,'missing'),CODEX_CLI:path.join(dir,'missing'),CODEBUDDY_CLI:path.join(dir,'missing')},stdio:['ignore','pipe','pipe']});
  t.after(async()=>{if(child.exitCode===null&&child.signalCode===null){child.kill('SIGTERM');await once(child,'close');}fs.rmSync(dir,{recursive:true,force:true});});
  let logs='';child.stdout.on('data',chunk=>logs+=chunk);child.stderr.on('data',chunk=>logs+=chunk);
  for(let i=0;i<200&&!logs.includes('Memo server running');i++)await new Promise(resolve=>setTimeout(resolve,20));
  assert.match(logs,/Memo server running/);
  const base=`http://127.0.0.1:${port}`,headers={'Content-Type':'application/json','X-Memo-Notifications':'launcher'};
  const health=await (await fetch(base+'/api/health')).json();
  const expected={expectedInstanceId:health.instanceId,expectedDataId:health.dataId};
  async function request(route,body,{status=200,customHeaders=headers}={}){
    const response=await fetch(base+route,{method:'POST',headers:customHeaders,body:JSON.stringify(body)});
    const data=await response.json();assert.equal(response.status,status,JSON.stringify(data));return data;
  }
  const readiness=await(await fetch(base+'/api/ai/readiness')).json();assert.equal(readiness.backgroundDetection,false);assert.equal(readiness.installed,true);
  await request('/api/scheduled/claim',{consumer:'macos'},{status:403,customHeaders:{'Content-Type':'application/json'}});
  await request('/api/scheduled/test',{}, {status:403,customHeaders:{'Content-Type':'application/json'}});
  await request('/api/scheduled/claim',{consumer:'macos'},{status:403,customHeaders:{...headers,Origin:'https://example.invalid'}});
  await request('/api/scheduled/claim',{consumer:'macos',expectedInstanceId:'wrong'},{status:409});
  await request('/api/scheduled/claim',{consumer:'macos',limit:11},{status:400});
  const sample=await request('/api/scheduled/test',expected);assert.deepEqual(sample.identity,health);
  assert.deepEqual(await(await fetch(base+'/api/scheduled/pending',{headers})).json(),{pending:[],managed:true});
  const claimed=await request('/api/scheduled/claim',{consumer:'macos',limit:1,...expected});
  assert.deepEqual(claimed.identity,health);assert.equal(claimed.pending[0].notificationId,sample.notificationId);
  assert.equal((await request('/api/scheduled/claim',{consumer:'windows',...expected})).pending.length,0);
  const [entry]=claimed.pending;
  await request('/api/scheduled/ack',{notificationId:entry.notificationId,leaseToken:'wrong',...expected},{status:409});
  const publicState=await(await fetch(base+'/api/scheduled')).json();assert.equal(publicState.pending.length,1);assert.equal(publicState.pending[0]._delivery,undefined);
  await request('/api/scheduled/release',{notificationId:entry.notificationId,leaseToken:entry.leaseToken,...expected});
  const [retry]=(await request('/api/scheduled/claim',{consumer:'windows',...expected})).pending;
  assert.equal(retry.notificationId,entry.notificationId);assert.notEqual(retry.leaseToken,entry.leaseToken);
  const confirmation={notificationId:retry.notificationId,leaseToken:retry.leaseToken,...expected};
  await request('/api/scheduled/ack',confirmation);await request('/api/scheduled/ack',confirmation);
  assert.equal((await request('/api/scheduled/claim',{consumer:'macos',...expected})).pending.length,0);
});
