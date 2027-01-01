'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto'),fs=require('node:fs'),http=require('node:http');
const {PGlite}=require('@electric-sql/pglite');
const {schema,seedAdmin}=require('../scripts/setup');
const {Db}=require('../lib/db'),{makeHandler}=require('../lib/handler'),mfa=require('../lib/mfa');
const rand=()=>crypto.randomBytes(24).toString('base64url');
function decode32(s){let n=0,bits=0,bytes=[];for(const c of s){n=(n<<5)|'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c);bits+=5;if(bits>=8){bits-=8;bytes.push((n>>bits)&255);}}return Buffer.from(bytes);}
test('End-to-end SIAP V2 with real embedded PostgreSQL, stateless handler recreation and MFA',async t=>{
 const pg=new PGlite();await pg.waitReady;
 const key=crypto.randomBytes(32),seed=crypto.randomBytes(20),pass=rand(),host='siap-test.example',origin='https://'+host;
 await pg.exec('BEGIN;'+schema);
 const db=new Db(pg);await seedAdmin(db,key,pass,seed);await pg.exec('COMMIT');
 // PGlite supports one shared connection. Queue test requests like production transaction lock.
 let gate=Promise.resolve();
 async function getClient(){let release;const prior=gate;gate=new Promise(r=>release=r);await prior;return {query:(...a)=>pg.query(...a),release};}
 let siteRole='primary',mode,activeKey=key;
 const make=()=>makeHandler({getClient,getOrigin:()=>origin,getExtraOrigin:()=> 'https://custom.example',getKey:()=>activeKey,getSiteRole:()=>siteRole,getMode:()=>mode});
 // recreate handler for every request to prove state is not held in process memory.
 const server=http.createServer((req,res)=>make()(req,res));await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(async()=>{await new Promise(r=>server.close(r));await pg.close();});
 function req(method,url,b,c,reqHost=host,reqOrigin=origin){return new Promise((resolve,reject)=>{const headers={Host:reqHost};if(c)headers.Cookie=c;if(method!=='GET'){headers.Origin=reqOrigin;headers['Content-Type']='application/json';if(b!==undefined)headers['Content-Length']=Buffer.byteLength(JSON.stringify(b));}const q=http.request({host:'127.0.0.1',port:server.address().port,path:url,method,headers},r=>{const chunks=[];r.on('data',d=>chunks.push(d));r.on('end',()=>{const raw=Buffer.concat(chunks).toString();let json;try{json=JSON.parse(raw);}catch{}resolve({status:r.statusCode,headers:r.headers,raw,json});});});q.on('error',reject);q.end(b===undefined||method==='GET'?undefined:JSON.stringify(b));});}
 const ok=async(m,p,b,c,status=200)=>{const r=await req(m,p,b,c);assert.equal(r.status,status,p+' '+r.raw);return r.json;};
 const login=(u,p,o)=>req('POST','/api/login',{user:u,password:p,otp:o});
 const cookie=r=>{assert.equal(r.status,200,r.raw);return r.headers['set-cookie'][0].split(';')[0];};
 const step=()=>Math.floor(Date.now()/30000),s=step();
 assert.equal((await req('GET','/api/students')).status,401);
 const acceptanceHealth=await ok('GET','/api/health');
 assert.equal(acceptanceHealth.database,'ready');assert.equal(acceptanceHealth.mode,'acceptance');
 assert.equal(acceptanceHealth.edition,'acceptance');assert.equal(acceptanceHealth.siteRole,'primary');
 mode='typo';assert.equal((await req('GET','/api/health')).status,503);
 mode='';assert.equal((await req('GET','/api/health')).status,503);
 mode='production';
 const productionHealth=await ok('GET','/api/health');
 assert.equal(productionHealth.mode,'production');assert.equal(productionHealth.edition,'production');
 assert.equal(productionHealth.release,'2.1.2-production-edition');
 const customHealth=await req('GET','/api/health',null,undefined,'custom.example','https://custom.example');
 assert.equal(customHealth.status,200);assert.deepEqual(customHealth.json,productionHealth);
 assert.equal((await req('GET','/api/health',null,undefined,'untrusted.example','https://untrusted.example')).status,403);
 assert.equal(productionHealth.version,'2.0.0-rc.1');assert.equal(productionHealth.kbmVersion,'2.1.2-rc.1');
 activeKey=crypto.randomBytes(32);assert.equal((await req('GET','/api/health')).status,503);activeKey=key;
 mode=undefined;
 assert.equal((await req('POST','/api/login',{user:'admin-siap-v2',password:pass,otp:mfa.totp(seed,s-1)},undefined,host,'https://evil.example')).status,403);
 const ac=cookie(await login('admin-siap-v2',pass,mfa.totp(seed,s-1)));
 assert.equal((await login('admin-siap-v2',pass,mfa.totp(seed,s-1))).status,401);
 const meAcceptance=await ok('GET','/api/me',null,ac);
 assert.equal(meAcceptance.version,'2.0.0-rc.1');assert.equal(meAcceptance.mode,'acceptance');assert.equal(meAcceptance.demo,true);
 mode='production';
 const meProduction=await ok('GET','/api/me',null,ac);
 assert.equal(meProduction.stage,'production');assert.equal(meProduction.mode,'production');assert.equal(meProduction.demo,false);assert.equal(meProduction.edition,'production');
 // Run the full existing end-to-end suite in production mode.
 
 assert.equal((await ok('GET','/api/handler?__siap_route=me',null,ac)).role,'admin');
 assert.deepEqual(await ok('GET','/api/students',null,ac),[]);
 const rows=[{nis:'00001',name:'Fiktif A',class:'X A'},{nis:'00002',name:'Fiktif B',class:'X B'}];
 assert.equal((await ok('POST','/api/import',{rows},ac)).inserted,2);
 assert.equal((await ok('POST','/api/import',{rows},ac)).skipped,2);
 const students=await ok('GET','/api/students',null,ac),a=students.find(x=>x.nis==='00001');
 const card=await ok('GET','/api/students/'+a.id+'/card',null,ac);assert.match(card.token,/^SIAP2-/);assert.match(card.qr,/^data:image\/png/);
 const scans=await Promise.all([ok('POST','/api/scan',{mode:'arrival',code:card.token},ac),ok('POST','/api/scan',{mode:'arrival',code:card.token},ac)]);
 assert.deepEqual(scans.map(x=>x.status).sort(),['duplicate','saved']);
 await ok('POST','/api/scan',{mode:'departure',code:card.token},ac);
 const recap=await ok('GET','/api/recap',null,ac);assert.equal(recap.total.present,1);assert.equal(recap.total.departed,1);
 const b=await ok('POST','/api/library/books',{accession:'BK-1',title:'Buku Fiktif',category:'Teks'},ac,201);
 const book=await ok('GET','/api/library/books/'+b.id+'/qr',null,ac);assert.match(book.token,/^SIAPB2-/);
 await ok('POST','/api/library/borrow',{member:card.token,book:book.token},ac,201);
 assert.equal((await req('POST','/api/library/borrow',{member:card.token,book:book.token},ac)).status,409);
 await ok('POST','/api/library/return',{book:book.token},ac);
 const temp=rand(),pw=rand(),user='wali-fiktif';
 await ok('POST','/api/users',{login:user,display_name:'Wali Fiktif',role:'teacher',class_name:'X A',password:temp},ac,201);
 const id=(await ok('GET','/api/users',null,ac))[0].id;
 const inv=await ok('POST','/api/users/'+id+'/mfa-invite',{password:pass,otp:mfa.totp(seed,s)},ac);
 const act=await ok('POST','/api/mfa/activate/start',{user,password:temp,code:inv.code});
 const us=step(),userSeed=decode32(act.setupKey);
 await ok('POST','/api/mfa/activate/finish',{ticket:act.ticket,password:pw,otp:mfa.totp(userSeed,us-1)});
 const uc=cookie(await login(user,pw,mfa.totp(userSeed,us)));
 const scoped=await ok('GET','/api/students',null,uc);assert.equal(scoped.length,1);assert.equal(scoped[0].class,'X A');assert(!('token' in scoped[0]));
 assert.equal((await req('GET','/api/students/'+a.id+'/card',null,uc)).status,403);
 // Calendar is one class/month, read-only, actual recorded attendance only.
 await pg.query("INSERT INTO siap_v2.attendance(student_id,day,arrival,departure) VALUES($1,'2024-02-01','07:00:00',NULL)",[a.id]);
 await pg.query("INSERT INTO siap_v2.attendance_absence(student_id,day,status) VALUES($1,'2024-02-02','Sakit'),($1,'2024-02-03','Izin'),($1,'2024-02-05','Alpa')",[a.id]);
 const calendarPath='/api/attendance-calendar?month=2024-02&class=X%20A';
 assert.equal((await req('GET',calendarPath)).status,401);
 const beforeCalendar=(await pg.query('SELECT (SELECT count(*)::int FROM siap_v2.attendance) AS a,(SELECT count(*)::int FROM siap_v2.attendance_absence) AS b')).rows;
 const adminCalendar=await ok('GET',calendarPath,null,ac);
 assert.equal(adminCalendar.dates.length,29);assert.equal(adminCalendar.rows.length,1);assert.equal(adminCalendar.rows[0].nis,'00001');
 assert.deepEqual(adminCalendar.rows[0].cells.slice(0,6),['H','S','I','U','A','U']);
 assert.deepEqual(adminCalendar.rows[0].totals,{H:1,S:1,I:1,A:1,U:25});
 assert(!('token' in adminCalendar.rows[0]));assert(!('id' in adminCalendar.rows[0]));
 assert.deepEqual(await ok('GET',calendarPath,null,uc),adminCalendar);
 const teacherClasses=await ok('GET','/api/attendance-calendar?month=2024-02',null,uc);
 assert.deepEqual(teacherClasses.classes,['X A']);assert(!('rows' in teacherClasses));
 assert.equal((await req('GET','/api/attendance-calendar?month=2024-02&class=X%20B',null,uc)).status,403);
 assert.equal((await req('GET','/api/attendance-calendar?month=2099-12&class=X%20A',null,ac)).status,400);
 assert.equal((await req('GET','/api/attendance-calendar?month=2024-13&class=X%20A',null,ac)).status,400);
 assert.equal((await req('GET',calendarPath+'&days=invalid',null,ac)).status,400);
 const weekdays=await ok('GET',calendarPath+'&days=weekdays',null,uc);
 assert.equal(weekdays.dates[2].counted,false);assert.equal(weekdays.rows[0].cells[2],null);assert.equal(weekdays.rows[0].totals.I,0);
 const current=(await ok('GET','/api/me',null,ac)).day;
 const curCal=await ok('GET','/api/attendance-calendar?month='+current.slice(0,7)+'&class=X%20A',null,ac);
 for(let i=0;i<curCal.dates.length;i++)if(curCal.dates[i].day>current){assert.equal(curCal.dates[i].counted,false);assert.equal(curCal.rows[0].cells[i],null);}
 const recapCal=await ok('GET','/api/recap?start=2024-02-01&end=2024-02-29&class=X%20A',null,uc);
 assert.equal(recapCal.total.present,adminCalendar.rows[0].totals.H);assert.equal(recapCal.total.unrecorded,adminCalendar.rows[0].totals.U);
 assert.deepEqual((await pg.query('SELECT (SELECT count(*)::int FROM siap_v2.attendance) AS a,(SELECT count(*)::int FROM siap_v2.attendance_absence) AS b')).rows,beforeCalendar);

 // A new student can be removed, but only by an administrator with a valid same-origin session.
 const createStudent=async(n)=>ok('POST','/api/students',{nis:'DEL-'+n,name:'Fiktif Hapus '+n,class:'X B'},ac,201);
 const unused=await createStudent('unused'), unusedUrl='/api/students/'+unused.id;
 const unusedCard=await ok('GET',unusedUrl+'/card',null,ac);
 assert.equal((await req('DELETE',unusedUrl,{})).status,401);
 assert.equal((await req('DELETE',unusedUrl,{},uc)).status,403);
 assert.equal((await req('DELETE',unusedUrl,{},ac,host,'https://evil.example')).status,403);
 await ok('DELETE',unusedUrl,{},ac);
 assert.equal((await req('GET',unusedUrl+'/card',null,ac)).status,404);
 assert.equal((await req('DELETE',unusedUrl,{},ac)).status,404);
 assert(!(await ok('GET','/api/students',null,ac)).some(x=>x.id===unused.id));
 assert.equal((await req('POST','/api/scan',{mode:'arrival',code:unusedCard.token},ac)).status,404);
 const audit=(await pg.query("SELECT count(*)::int AS n FROM siap_v2.account_audit WHERE action='Hapus murid tanpa riwayat' AND target=$1",['ID murid '+unused.id])).rows[0];
 assert.equal(audit.n,1);
 // Check each history table independently (even a returned library loan prevents deletion).
 const day=(await ok('GET','/api/me',null,ac)).day;
 const attended=await createStudent('attendance');
 const attendedCard=await ok('GET','/api/students/'+attended.id+'/card',null,ac);
 await ok('POST','/api/scan',{mode:'arrival',code:attendedCard.token},ac);
 const absent=await createStudent('absence');
 await pg.query("INSERT INTO siap_v2.attendance_absence(student_id,day,status) VALUES($1,$2,'Izin')",[absent.id,day]);
 const corrected=await createStudent('audit');
 await pg.query("INSERT INTO siap_v2.attendance_audit(student_id,day,actor,changed_at,reason,before_json,after_json) VALUES($1,$2,'admin-siap-v2',$3,'Uji','{}','{}')",[corrected.id,day,new Date().toISOString()]);
 const borrower=await createStudent('library');
 const borrowerCard=await ok('GET','/api/students/'+borrower.id+'/card',null,ac);
 await ok('POST','/api/library/borrow',{member:borrowerCard.token,book:book.token},ac,201);
 assert.equal((await req('DELETE','/api/students/'+borrower.id,{},ac)).status,409);
 await ok('POST','/api/library/return',{book:book.token},ac);
 for(const protectedStudent of [a,attended,absent,corrected,borrower]){
   const path='/api/students/'+protectedStudent.id;
   assert.equal((await req('DELETE',path,{},ac)).status,409);
   assert.equal((await req('GET',path+'/card',null,ac)).status,200);
 }
 for(const [table,student] of [['attendance',attended],['attendance_absence',absent],['attendance_audit',corrected],['library_loans',borrower]]){
   assert.equal((await pg.query('SELECT count(*)::int AS n FROM siap_v2.'+table+' WHERE student_id=$1',[student.id])).rows[0].n,1);
 }
 // Inactive status remains available instead of deleting a historical record.
 await ok('PUT','/api/students/'+attended.id,{name:'Fiktif Hapus attendance',nis:'DEL-attendance',class:'X B',active:false},ac);
 assert.equal((await ok('GET','/api/students',null,ac)).find(x=>x.id===attended.id).active,0);
 assert.equal((await pg.query('SELECT count(*)::int AS n FROM siap_v2.attendance WHERE student_id=$1',[attended.id])).rows[0].n,1);
 const pastInactive=await ok('GET','/api/attendance-calendar?month='+day.slice(0,7)+'&class=X%20B',null,ac);
 const inactiveRow=pastInactive.rows.find(r=>r.nis==='DEL-attendance');
 assert.equal(inactiveRow.active,false);assert.equal(inactiveRow.totals.H,1);assert.equal(inactiveRow.totals.U,0);
 

 assert.equal((await req('GET','/api/recap?class=X%20B',null,uc)).status,403);
 for(const endpoint of ['/api/users','/api/library/books','/api/backup-status'])assert.equal((await req('GET',endpoint,null,uc)).status,403);
 for(let i=0;i<5;i++)assert.equal((await login('unknown-user','wrong','000000')).status,401);
 assert.equal((await login('unknown-user','wrong','000000')).status,429);
 await ok('POST','/api/logout',{},uc);assert.equal((await req('GET','/api/me',null,uc)).status,401);
 assert.equal((await req('PUT','/api/users/0',{login:'evil'},ac)).status,403);
 // Switch only the test deployment into standby. Verify business records do not change.
 siteRole='standby';
 assert.equal((await req('GET','/api/health')).status,503);
 assert.equal((await req('POST','/api/students',{},ac)).status,503);
 mode=undefined;
 const standbyHealth=await ok('GET','/api/health');
 assert.equal(standbyHealth.siteRole,'standby');assert.equal(standbyHealth.mode,'acceptance');assert.equal(standbyHealth.edition,'recovery');
 const readOnly=await ok('GET','/api/me',null,ac);
 assert.equal(readOnly.siteRole,'standby');assert.deepEqual(readOnly.tabs,['dashboard','report','recap','kbm','backup']);
 const original=await ok('GET','/api/students',null,ac);
 const protectedStates=await pg.query('SELECT (SELECT count(*)::int FROM siap_v2.attendance) AS attendance,(SELECT count(*)::int FROM siap_v2.library_loans) AS loans');
 const blocked=[['POST','/api/scan',{mode:'arrival',code:card.token}],['POST','/api/handler?__siap_route=scan',{mode:'arrival',code:card.token}],['POST','/api/students',{nis:'blocked',name:'Blocked',class:'X A'}],['DELETE','/api/students/'+a.id,{}],['PUT','/api/students/'+a.id,{name:'Blocked'}],['PUT','/api/attendance-correction',{}],['POST','/api/library/borrow',{member:card.token,book:book.token}],['POST','/api/library/return',{book:book.token}],['POST','/api/users',{}],['PUT','/api/settings',{}],['POST','/api/mfa/activate/start',{}]];
 for(const [method,path,body] of blocked)assert.equal((await req(method,path,body,ac)).status,423,path);
 assert.deepEqual(await ok('GET','/api/students',null,ac),original);
 assert.deepEqual((await pg.query('SELECT (SELECT count(*)::int FROM siap_v2.attendance) AS attendance,(SELECT count(*)::int FROM siap_v2.library_loans) AS loans')).rows,protectedStates.rows);
 assert.equal((await login(user,pw,mfa.totp(userSeed,step()))).status,401);
 await ok('POST','/api/logout',{},ac);
 const standbyAdmin=cookie(await login('admin-siap-v2',pass,mfa.totp(seed,step()+1)));
 assert.equal((await ok('GET','/api/me',null,standbyAdmin)).siteRole,'standby');
 await ok('POST','/api/logout',{},standbyAdmin);
 // Without an explicit configuration, fail safe in standby; a typo fails closed.
 siteRole=undefined;assert.equal((await ok('GET','/api/health')).siteRole,'standby');
 siteRole='typo';assert.equal((await req('GET','/api/health')).status,503);
 siteRole='primary';assert.equal((await ok('GET','/api/health')).siteRole,'primary');
});
