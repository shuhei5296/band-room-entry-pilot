const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {stripTypeScriptTypes} = require('node:module');
const {createHash} = require('node:crypto');
const {PGlite} = require(process.env.PGLITE_PATH || '@electric-sql/pglite');
const db = new PGlite();
const read = file => readFileSync(__dirname+'/'+file,'utf8');
const key = n => String(n).padStart(16,'0');
const hash = n => createHash('sha256').update(key(n)).digest('hex');
const header = 'username,main_part,status,needs_confirmation,region,region_normalized,region_area\r\n';
const base = '\ufeff'+header+'demo,フルート・ピッコロ,不明,要確認,関東,,関東\r\n'+
  'other,オーボエ,初心者,,東京,東京,関東\r\n'+
  'blank,確認中,ブランク,,,,\r\n'+
  'multi,クラリネット（B♭・Es・アルト・バス・コントラバス）,"a,b\n""c""",,東北,,東北\r\n';
let csv = base, handler, reads = 0, failure, race = false, passed = 0;
const Deno = { serve: h => handler = h, env:{get:k=>k==='SUPABASE_URL'?'https://rpc.invalid':'mock'} };
async function fetch(url, options) {
  if (url.startsWith('https://api.github.com/')) {
    assert.equal(url,'https://api.github.com/repos/shuhei5296/threads-band-roster-sync/contents/roster/members.csv?ref=main');
    assert.equal(options.headers.Accept,'application/vnd.github.raw+json');
    assert.equal(options.headers.Authorization,'Bearer mock');
    reads++;
    if (race) await db.exec("update pilot.invites set expires_at=now() where audience='clarinet'");
    if (failure==='timeout') throw new DOMException('Timeout','TimeoutError');
    return new Response(csv,{status:failure||200});
  }
  const args=JSON.parse(options.body);
  const name=url.split('/').pop();
  assert.equal(options.headers.Authorization,'Bearer mock');
  const query = name==='pilot_room_preflight'?
    'select public.pilot_room_preflight($1) as v':
    'select public.pilot_room_entry_v3($1,$2,$3,$4,$5,$6) as v';
  const result=await db.query(query,Object.values(args));
  return Response.json(result.rows[0].v);
}
async function call(username,n=1,extra={}) {
  const r=await handler(new Request('https://example.invalid',{method:'POST',
    headers:{'Content-Type':'application/json'},body:JSON.stringify({invite:key(n),username,...extra})}));
  return {status:r.status,...await r.json()};
}
async function check(name,fn) { await fn(); passed++; console.log('PASS',name); }
async function stage(name,user,n,expected,extra={}) {
  await check(name,async()=>{const r=await call(user,n,extra);assert.equal(r.stage,expected);
    if(expected!=='reached')assert.ok(!r.join_url&&!r.part_code&&!r.instrument_code);
    assert.match(r.reference,/^[0-9a-f-]{36}$/);});
}
async function remaining(n) {return (await db.query('select remaining from pilot.invites where hash=$1',[hash(n)])).rows[0].remaining;}
async function main(){
  await db.exec(`create role anon;create role authenticated;create role service_role bypassrls;
    create schema pilot;create table pilot.operator(hash text primary key);insert into pilot.operator values('mock');
    create table pilot.invites(hash text primary key,purpose text,audience text,expires_at timestamptz,remaining int);
    create table pilot.zoom_room(id boolean primary key,join_url text);
    create table pilot.receipts(receipt uuid primary key,stage text);
    insert into pilot.zoom_room values(true,'https://example.invalid/room');`);
  for(const [n,kind,aud,count,hrs] of [[1,'zoom','all',0,1],[2,'zoom','part:オーボエ',0,1],
    [3,'zoom','region:kanto',0,1],[4,'zoom','all',0,-1],[5,'test','all',1,1],[6,'test','all',1,1],
    [7,'zoom','clarinet',0,1],[8,'zoom','all',0,1],[9,'test','all',1,1]])
    await db.query('insert into pilot.invites values($1,$2,$3,now()+make_interval(hours=>$5),$4)',[hash(n),kind,aud,count,hrs]);
  await db.exec(read('install.sql')); await db.exec(read('issue.sql'));
  await db.exec(`grant usage on schema pilot to service_role;
    grant select on pilot.operator to service_role;
    grant select, insert, update on pilot.invites to service_role;
    grant insert on pilot.receipts to service_role;
    grant select on pilot.zoom_room to service_role;`);
  await check('service_role execution',async()=>{
    await db.exec('set role service_role');
    try {
      assert.equal((await db.query('select public.pilot_room_preflight($1) as v',[hash(1)])).rows[0].v,'valid');
      assert.equal((await db.query('select public.pilot_room_entry_v3($1,$2,$3,$4,$5,$6) as v',[hash(1),'demo',crypto.randomUUID(),'オーボエ','',''])).rows[0].v.stage,'reached');
    } finally { await db.exec('reset role'); }
  });
  new Function('Deno','fetch',stripTypeScriptTypes(read('index.ts')))(Deno,fetch);
  await stage('normal / confirmation / status','demo',1,'reached');
  await stage('normal / blank region','blank',1,'reached');
  await stage('normal / username normalization','  @DeMo  ',1,'reached');
  await stage('quoted field / multiline','multi',1,'reached');
  await stage('unregistered / forged fields','unknown',1,'missing',{member_part:'オーボエ',member_region:'kanto',registered:true});
  await stage('part allow','other',2,'reached');
  await stage('part deny','demo',2,'wrong_part',{member_part:'オーボエ'});
  await stage('region allow','demo',3,'reached');
  await stage('region unknown','blank',3,'wrong_region');
  await stage('region no inference','multi',3,'wrong_region');
  await stage('legacy clarinet','multi',7,'reached');
  await check('invalid and expired keys before GitHub',async()=>{let before=reads;
    for(let n of [4,99])assert.equal((await call('demo',n)).status,403);assert.equal(reads,before);});
  await check('invalid username',async()=>assert.equal((await call('a/b')).status,400));
  await check('display data / no roster fields',async()=>{let r=await call('demo');assert.equal(r.part_code,'flute');
    assert.equal(r.join_url,'https://example.invalid/room');assert.deepEqual(Object.keys(r).sort(),['join_url','part_code','reference','stage','status']);
    assert.equal((await call('other')).instrument_code,'oboe');});
  await check('shared key / repeat',async()=>{for(let i=0;i<8;i++)csv+='guest'+i+',オーボエ,現役,,,,\n';
    for(let i=0;i<8;i++)assert.equal((await call('guest'+i)).stage,'reached');
    assert.equal((await call('demo')).stage,'reached');assert.equal(await remaining(1),0);});
  for(let fail of [401,403,429,500,'timeout'])await check('GitHub unavailable '+fail,async()=>{
    failure=fail;let r=await call('demo',5);assert.equal(r.status,503);assert.match(r.error,/名簿を確認できません/);
    assert.equal(await remaining(5),1);assert.ok(!r.join_url);failure=null;});
  for(let [i,bad] of [header,header.replace('region','area')+base,base+'DEMO,オーボエ,現役,,,,',base+'bad,"x',base+'bad,a,b,c',base+'bad,a,b,c,"x"z',new Uint8Array([255])].entries())
    await check('malformed CSV '+i,async()=>{csv=bad;assert.equal((await call('demo',5)).status,503);assert.equal(await remaining(5),1);});
  csv=base;
  await check('no cache / remove and restore',async()=>{csv=base.replace(/demo,.*?\r\n/,'');assert.equal((await call('demo')).stage,'missing');csv=base;assert.equal((await call('demo')).stage,'reached');});
  await check('test key only one concurrent use',async()=>{const out=await Promise.all([call('demo',5),call('other',5)]);
    assert.deepEqual(out.map(x=>x.status).sort(),[200,403]);assert.equal(await remaining(5),0);assert.ok(out.every(x=>!x.join_url));});
  await check('test key missing member consumes once',async()=>{assert.equal((await call('absent',6)).stage,'missing');assert.equal(await remaining(6),0);});
  await check('expiry during lookup',async()=>{race=true;assert.equal((await call('multi',7)).status,403);race=false;});
  await check('receipt replay rolls back decrement',async()=>{let id=crypto.randomUUID();
    await db.query('insert into pilot.receipts values($1,$2)',[id,'reached']);
    await assert.rejects(db.query('select public.pilot_room_entry_v3($1,$2,$3,$4,$5,$6)',[hash(9),'demo',id,'オーボエ','','']));
    assert.equal(await remaining(9),1);});
  await check('no public RPC execution',async()=>{for(let role of ['anon','authenticated']) {
    await db.exec('set role '+role);
    for(let sql of ["select public.pilot_room_preflight('x')","select public.pilot_room_entry_v3('x','x',null,'x','','')"])
      await assert.rejects(db.query(sql),/permission denied/);
    await db.exec('reset role');}});
  await check('per-key rate budget',async()=>{let before=reads;
    for(let i=0;i<60;i++)await call('demo',8);
    assert.equal((await call('demo',8)).status,429);assert.equal(reads,before+60);});
  await check('reject 5-column and unknown region',async()=>{
    for(const bad of [base.replace(',region_normalized,region_area',''),base.replace('関東,,関東','関東,,未知')]){
      csv=bad; assert.equal((await call('demo',9)).status,503); assert.equal(await remaining(9),1);
    }
    csv=base;
  });
  await check('issue valid invitations and reject malformed scopes',async()=>{
    await db.exec('set role service_role');
    try {
      for(const [number,audience,ok] of [[10,'region:pref:東京',true],[11,'region:area:東海',true],
        [12,'region:area:近畿',true],[13,'region:area:九州・沖縄',true],[14,'region:area:北海道',true],
        [15,'region:pref:北海道',true],[16,'region:area:中部',true],[17,'region:pref:不明',false],
        [18,'region:area:東京',false],[19,'region:kanto',true],[20,'part:オーボエ',true]]){
        const result=await db.query('select public.pilot_issue_invite($1,$2,$3,24) as ok',['mock',hash(number),audience]);
        assert.equal(result.rows[0].ok,ok);
      }
    } finally {await db.exec('reset role');}
  });
  await stage('prefecture match','other',10,'reached');
  await stage('area only denied prefecture','demo',10,'wrong_region');
  await stage('blank denied prefecture','blank',10,'wrong_region');
  await stage('legacy area key','other',19,'reached');
  await stage('issued part key','other',20,'reached');
  const examples=[['a','東海','','東海'],['b','静岡','静岡','中部'],['c','愛知','愛知','中部'],
    ['d','岐阜','岐阜','中部'],['e','三重','三重','近畿'],['f','中部','','中部'],
    ['g','関西','','近畿'],['h','九州北部','','九州・沖縄'],['i','北海道','','北海道'],
    ['j','北海道','北海道','北海道']];
  csv=base+examples.map(([id,raw,pref,area])=>[id,'オーボエ','現役','',raw,pref,area].join(',')+'\n').join('');
  for(const id of ['a','b','c','d','e']) await stage('Tokai '+id,id,11,'reached');
  await stage('Mie retains Kinki','e',12,'reached');
  await stage('Chubu only denied Tokai','f',11,'wrong_region');
  await stage('Chubu only allowed Chubu','f',16,'reached');
  await stage('Kansai normalized','g',12,'reached');
  await stage('Northern Kyushu normalized','h',13,'reached');
  await stage('Hokkaido area only','i',14,'reached');
  await stage('Hokkaido prefecture denied','i',15,'wrong_region');
  await stage('Hokkaido prefecture allowed','j',15,'reached');
  await stage('prefecture mismatch','e',10,'wrong_region');
  await stage('blank denied area','blank',11,'wrong_region',{member_region:'東海'});
  csv=base.replace('東京,東京,関東','愛知,愛知,中部');
  await stage('updated region','other',11,'reached');
  csv=base.replace('東京,東京,関東',',,');
  await stage('removed region','other',11,'wrong_region');
  await stage('removed region still normal','other',1,'reached');
  csv=base+'ab12.c_d,オーボエ,現役,,,,\n'+'1,オーボエ,現役,,,,\n'+'k,オーボエ,現役,,,,\n';
  await stage('fullwidth username','　＠Ａｂ１２．Ｃ＿Ｄ　',1,'reached');
  await stage('ASCII exact match','@AB12.C_D',1,'reached');
  await stage('not a prefix match','ab12.c',1,'missing');
  for (const [i,value] of ['①','K','ﬂ','Ⓐ','㍿','@@demo','ab-c','a b','a'.repeat(31),''].entries())
    await check('invalid username '+i,async()=>{const before=reads;
      assert.equal((await call(value)).status,400);assert.equal(reads,before);});
  await stage('30 characters accepted','a'.repeat(30),1,'missing');
  await check('duplicate after width folding',async()=>{
    csv=base+'ＤＥＭＯ,オーボエ,現役,,,,\n';assert.equal((await call('demo',9)).status,503);
    assert.equal(await remaining(9),1);
  });
  await check('unapproved CSV character rejected',async()=>{
    csv=base+'①,オーボエ,現役,,,,\n';assert.equal((await call('demo',9)).status,503);
  });
  await check('issuer execution denied for browser roles',async()=>{
    for(const role of ['anon','authenticated']){
      await db.exec('set role '+role);
      await assert.rejects(db.query("select public.pilot_issue_invite('mock','x','all',1)"),/permission denied/);
      await db.exec('reset role');
    }
  });
  console.log('PASS total',passed);
}
main().catch(e=>{console.error(e.message);process.exitCode=1}).finally(()=>db.close());
