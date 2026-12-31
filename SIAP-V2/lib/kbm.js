'use strict';
const crypto=require('node:crypto'),QRCode=require('qrcode');
const teacher=a=>['teacher','subject_teacher'].includes(a.role);
const monitor=a=>['admin','piket','principal','attendance'].includes(a.role);
const review=a=>['admin','piket','attendance'].includes(a.role);
const roomIssuer=a=>['admin','piket'].includes(a.role);
const roomDigest=v=>crypto.createHash('sha256').update(v).digest('hex');
const ROOM_CHECK_LIMIT=3;
const uuid=()=>crypto.randomUUID();
const code=()=> 'SIAPKBM-'+crypto.randomBytes(18).toString('hex');
const dayOf=n=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Makassar',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(n));
const validDay=d=>typeof d==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(Date.parse(d))&&new Date(d+'T00:00:00Z').toISOString().slice(0,10)===d;
const validClock=s=>typeof s==='string'&&/^([01]\d|2[0-3]):[0-5]\d$/.test(s);
const at=(d,t)=>Date.parse(d+'T'+t+':00+08:00');
const MIN=60000;
const clockOf=n=>new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Makassar',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(n));
const txt=(s,max,min=1)=>typeof s==='string'&&s.trim().length>=min&&s.trim().length<=max?s.trim():null;
const num=(v,min,max)=>typeof v==='number'&&Number.isFinite(v)&&v>=min&&v<=max;
const integer=(v,min,max)=>Number.isInteger(v)&&num(v,min,max);
function locationResult(c,l){
 if(!c||!l||!num(l.lat,-90,90)||!num(l.lon,-180,180)||!num(l.accuracy,0,100000))return 'unavailable';
 if(l.accuracy>c.accuracy)return 'uncertain';
 const r=Math.PI/180,deltaLat=(l.lat-c.latitude)*r,deltaLon=(l.lon-c.longitude)*r;
 const h=Math.sin(deltaLat/2)**2+Math.cos(c.latitude*r)*Math.cos(l.lat*r)*Math.sin(deltaLon/2)**2;
 const d=6371000*2*Math.asin(Math.sqrt(Math.min(1,Math.max(0,h))));
 return d+l.accuracy<=c.radius?'within':d-l.accuracy>c.radius?'outside':'uncertain';
}
function timing(s){const start=at(s.day,s.starts),end=at(s.day,s.ends),len=end-start;return {start,end,midStart:start+len*.35,midEnd:start+len*.80};}
function roomCheckActive(s,events,now){
 const t=timing(s);return !s.cancelled&&now>=t.start&&now<t.end&&!events.some(e=>e.phase==='out');
}
function roomCheckState(c,now){
 return c.verified_at?(c.location_result==='within'?'verified':'review'):now<Date.parse(c.expires_at)?'pending':'expired';
}
function status(s,events,now){
 if(s.cancelled)return 'Dibatalkan';
 const t=timing(s),i=events.find(x=>x.phase==='in'),mid=events.find(x=>x.phase==='mid'),o=events.find(x=>x.phase==='out');
 const uncertain=events.some(e=>!e.qr_ok||e.location_result!=='within'||e.early||(e.phase==='in'&&Date.parse(e.recorded_at)>t.start+10*MIN));
 if(!i)return now<t.start?'Terjadwal':now<=t.start+10*MIN?'Menunggu check-in':'Belum check-in';
 if(uncertain||(!mid&&now>t.midEnd)||(!o&&now>t.end+30*MIN))return 'Perlu verifikasi';
 if(o)return mid?'Lengkap (tiga titik verifikasi)':'Perlu verifikasi';
 return 'Check-in tercatat';
}
function phaseAllowed(s,events,phase,now){
 const t=timing(s),has=p=>events.some(e=>e.phase===p);
 if(s.cancelled||has(phase))return false;
 if(phase==='in')return now>=t.start-10*MIN&&now<=t.midStart&&!has('out');
 if(phase==='mid')return has('in')&&!has('out')&&now>=t.midStart&&now>=Date.parse(events.find(e=>e.phase==='in').recorded_at)+5*MIN&&now<=t.midEnd;
 if(phase==='out')return has('in')&&now<=t.end+30*MIN;
 return false;
}
const scope=(a,s)=>teacher(a)?s.teacher_id===a.id:monitor(a);
async function kbm({db,actor,p,m,u,b,respond,siteRole,now=Date.now()}){
 const a=actor,admin=a.role==='admin';
 const json=(status,data)=>respond(status,data),err=(status,message)=>json(status,{message});
 if(!p.startsWith('/api/kbm/'))return false;
 if(a.must_change||(!teacher(a)&&!monitor(a)))return err(403,'Akses KBM ditolak.');
 if(siteRole!=='primary'&&(!admin||m!=='GET'))return err(423,'Standby hanya baca.');
 const one=(sql,...v)=>db.prepare(sql).get(...v),all=(sql,...v)=>db.prepare(sql).all(...v),run=(sql,...v)=>db.prepare(sql).run(...v);
 const events=id=>all('SELECT * FROM kbm_events WHERE session_id=? ORDER BY recorded_at',id);
 const audit=async(action,target)=>run('INSERT INTO account_audit(actor,action,target,at) VALUES(?,?,?,?)',a.login,action,target,new Date(now).toISOString());
 if(p==='/api/kbm/config'&&m==='GET'&&admin)return json(200,{config:await one('SELECT * FROM kbm_config WHERE id=1')||null,rooms:await all('SELECT id,name,active FROM kbm_rooms ORDER BY name'),teachers:await all("SELECT id,display_name FROM users WHERE active=1 AND role IN ('teacher','subject_teacher') ORDER BY display_name"),classes:await all('SELECT name FROM classes ORDER BY name')});
 if(p==='/api/kbm/config'&&m==='PUT'&&admin){
  if(!num(b.latitude,-90,90)||!num(b.longitude,-180,180)||!integer(b.radius,20,500)||!integer(b.accuracy,10,150))return err(400,'Isi koordinat sekolah, radius 20–500 m dan toleransi akurasi 10–150 m.');
  await run('INSERT INTO kbm_config(id,latitude,longitude,radius,accuracy) VALUES(1,?,?,?,?) ON CONFLICT(id) DO UPDATE SET latitude=EXCLUDED.latitude,longitude=EXCLUDED.longitude,radius=EXCLUDED.radius,accuracy=EXCLUDED.accuracy',b.latitude,b.longitude,b.radius,b.accuracy);
  await audit('Ubah area KBM','Sekolah');return json(200,{ok:true});
 }
 if(p==='/api/kbm/rooms'&&m==='POST'&&admin){
  const name=txt(b.name,80);if(!name)return err(400,'Isi nama ruang.');
  if(await one('SELECT id FROM kbm_rooms WHERE LOWER(name)=LOWER(?)',name))return err(409,'Nama ruang sudah ada (termasuk arsip).');
  const id=uuid();await run('INSERT INTO kbm_rooms(id,name,code) VALUES(?,?,?)',id,name,code());await audit('Tambah ruang KBM',name);return json(201,{id});
 }
 const roomById=p.match(/^\/api\/kbm\/rooms\/([a-f0-9-]{36})$/);
 // startTx holds the same transaction-scoped advisory lock as schedule creation,
 // so room changes and reference checks cannot race another SIAP request.
 if(roomById&&admin&&['PUT','DELETE'].includes(m)){
  const id=roomById[1],r=await one('SELECT id,name,active FROM kbm_rooms WHERE id=?',id);
  if(!r)return err(404,'Ruang tidak ditemukan.');
  if(m==='PUT'){
   const name=txt(b.name,80);if(!name)return err(400,'Isi nama ruang (maksimal 80 karakter).');
   if(await one('SELECT id FROM kbm_rooms WHERE LOWER(name)=LOWER(?) AND id<>?',name,id))return err(409,'Nama ruang sudah ada (termasuk arsip).');
   await run('UPDATE kbm_rooms SET name=? WHERE id=?',name,id);
   // Preserve historical labels and any session that already has a verification/review.
   // Update upcoming or still-running, unrecorded sessions; QR and room ID stay unchanged.
   const changed=await run(`UPDATE kbm_sessions s SET room_name=? WHERE room_id=? AND NOT cancelled
    AND (day>? OR (day=? AND ends>?))
    AND NOT EXISTS (SELECT 1 FROM kbm_events e WHERE e.session_id=s.id)
    AND NOT EXISTS (SELECT 1 FROM kbm_reviews v WHERE v.session_id=s.id)
    AND NOT EXISTS (SELECT 1 FROM kbm_room_checks c WHERE c.session_id=s.id)`,name,id,dayOf(now),dayOf(now),clockOf(now));
   await audit('Edit ruang KBM',r.name+' → '+name);return json(200,{ok:true,updatedSchedules:changed.changes});
  }
  // Historical sessions retain their FK. An unused room can be deleted, otherwise archive
  // only once no schedule can still receive check-in/check-out.
  if(!await one('SELECT id FROM kbm_sessions WHERE room_id=? LIMIT 1',id)){
   await run('DELETE FROM kbm_rooms WHERE id=?',id);await audit('Hapus ruang KBM',r.name);return json(200,{ok:true,archived:false});
  }
  const cutoff=now-30*MIN;
  if(await one('SELECT id FROM kbm_sessions WHERE room_id=? AND NOT cancelled AND (day>? OR (day=? AND ends>=?)) LIMIT 1',id,dayOf(cutoff),dayOf(cutoff),clockOf(cutoff)))return err(409,'Ruang masih memiliki jadwal aktif/mendatang. Selesaikan atau batalkan jadwal terlebih dahulu.');
  if(r.active){await run('UPDATE kbm_rooms SET active=FALSE WHERE id=?',id);await audit('Arsipkan ruang KBM',r.name);}
  return json(200,{ok:true,archived:true});
 }
 const restoreRoom=p.match(/^\/api\/kbm\/rooms\/([a-f0-9-]{36})\/activate$/);
 if(restoreRoom&&admin&&m==='POST'){
  const id=restoreRoom[1],r=await one('SELECT id,name,active FROM kbm_rooms WHERE id=?',id);
  if(!r)return err(404,'Ruang tidak ditemukan.');
  if(await one('SELECT id FROM kbm_rooms WHERE LOWER(name)=LOWER(?) AND id<>? AND active=TRUE',r.name,id))return err(409,'Ruang aktif dengan nama tersebut sudah ada. Edit nama arsip terlebih dahulu.');
  if(!r.active){
   await run('UPDATE kbm_rooms SET active=TRUE, code=? WHERE id=?',code(),id);
   await audit('Aktifkan ruang KBM (QR baru)',r.name);
  }
  return json(200,{ok:true});
 }
 const roomMatch=p.match(/^\/api\/kbm\/rooms\/([a-f0-9-]{36})\/qr$/);
 if(roomMatch&&admin&&m==='GET'){
  const r=await one('SELECT * FROM kbm_rooms WHERE id=? AND active=TRUE',roomMatch[1]);if(!r)return err(404,'Ruang tidak ditemukan.');
  return json(200,{name:r.name,code:r.code,qr:await QRCode.toDataURL(r.code,{margin:2,width:320})});
 }
 if(roomMatch&&admin&&m==='POST'){
  if(!await one('SELECT id FROM kbm_rooms WHERE id=? AND active=TRUE',roomMatch[1]))return err(404,'Ruang tidak ditemukan.');
  await run('UPDATE kbm_rooms SET code=? WHERE id=?',code(),roomMatch[1]);await audit('Rotasi QR kelas',roomMatch[1]);return json(200,{ok:true});
 }
 if(p==='/api/kbm/sessions'&&m==='POST'&&admin){
  const name=txt(b.class_name,80),sub=txt(b.subject,100),period=txt(b.period,40),repeat=b.repeat??1;
  if(!name||!sub||!period||!validDay(b.day)||b.day<dayOf(now)||!validClock(b.starts)||!validClock(b.ends)||at(b.day,b.ends)-at(b.day,b.starts)<20*MIN||!integer(repeat,1,20)||!integer(b.teacher_id,1,2147483647)||typeof b.room_id!=='string')return err(400,'Isi jadwal hari ini atau mendatang, durasi minimal 20 menit, pengulangan 1–20 minggu.');
  const t=await one("SELECT id,display_name FROM users WHERE id=? AND active=1 AND role IN ('teacher','subject_teacher')",b.teacher_id),room=await one('SELECT * FROM kbm_rooms WHERE id=? AND active=TRUE',b.room_id);
  if(!t||!room||!await one('SELECT name FROM classes WHERE name=?',name))return err(400,'Guru, rombel atau ruang belum tersedia.');
  const days=Array.from({length:repeat},(_,i)=>new Date(Date.parse(b.day+'T00:00:00Z')+i*7*86400000).toISOString().slice(0,10));
  for(const d of days)if(await one('SELECT id FROM kbm_sessions WHERE day=? AND NOT cancelled AND starts<? AND ends>? AND (teacher_id=? OR room_id=? OR class_name=?) LIMIT 1',d,b.ends,b.starts,t.id,room.id,name))return err(409,'Jadwal bentrok pada '+d+'. Tidak ada jadwal dibuat.');
  for(const d of days)await run('INSERT INTO kbm_sessions(id,teacher_id,teacher_name,class_name,room_id,room_name,subject,period,day,starts,ends) VALUES(?,?,?,?,?,?,?,?,?,?,?)',uuid(),t.id,t.display_name,name,room.id,room.name,sub,period,d,b.starts,b.ends);
  await audit('Buat jadwal KBM',t.display_name+' / '+name+' / '+b.day);return json(201,{created:days.length});
 }
 if(p==='/api/kbm/sessions'&&m==='GET'){
  const day=u.searchParams.get('day')||dayOf(now),to=u.searchParams.get('to')||day;
  if(!validDay(day)||!validDay(to)||to<day||Date.parse(to)-Date.parse(day)>30*86400000)return err(400,'Rentang laporan maksimal 31 hari dan tanggal akhir tidak boleh mendahului awal.');
  const params=teacher(a)?[day,to,a.id]:[day,to];
  const where=' WHERE s.day>=? AND s.day<=?'+(teacher(a)?' AND s.teacher_id=?':'');
  const rows=await all('SELECT s.* FROM kbm_sessions s'+where+' ORDER BY s.day,s.starts,s.room_name,s.teacher_name LIMIT 1501',...params);
  if(rows.length>1500)return err(400,'Terlalu banyak sesi. Perpendek rentang tanggal.');
  const index=(items)=>{const map=new Map();for(const r of items){const list=map.get(r.session_id)||[];list.push(r);map.set(r.session_id,list);}return map;};
  const es=index(await all('SELECT e.* FROM kbm_events e JOIN kbm_sessions s ON s.id=e.session_id'+where+' ORDER BY e.recorded_at',...params));
  const rs=index(await all('SELECT r.session_id,r.reviewer_name,r.reviewed_at,r.outcome,r.note FROM kbm_reviews r JOIN kbm_sessions s ON s.id=r.session_id'+where+' ORDER BY r.reviewed_at DESC,r.id DESC',...params));
  const checks=index(await all('SELECT c.id,c.session_id,c.issuer_name,c.issued_at,c.expires_at,c.verified_at,c.location_result FROM kbm_room_checks c JOIN kbm_sessions s ON s.id=c.session_id'+where+' ORDER BY c.issued_at,c.id',...params));
  const out=[];for(const s of rows){const e=es.get(s.id)||[],rv=rs.get(s.id)||[];
   const active=roomCheckActive(s,e,now),cs=(checks.get(s.id)||[]).map(c=>({...c,state:roomCheckState(c,now)}));
   const pending=cs.find(c=>c.state==='pending');
   const t=timing(s);
   out.push({...s,events:e,reviews:rv,roomChecks:cs,canRequestRoomCheck:siteRole==='primary'&&roomIssuer(a)&&active&&!pending&&cs.length<ROOM_CHECK_LIMIT,
    canConfirmRoomCheck:teacher(a)&&siteRole==='primary'&&active&&pending?pending.id:null,
    windows:{checkInFrom:new Date(t.start-10*MIN).toISOString(),checkInUntil:new Date(t.midStart).toISOString(),midFrom:new Date(t.midStart).toISOString(),midUntil:new Date(t.midEnd).toISOString(),checkOutFrom:new Date(t.end-5*MIN).toISOString(),checkOutUntil:new Date(t.end+30*MIN).toISOString()},
    status:status(s,e,now),actions:teacher(a)&&siteRole==='primary'?['in','mid','out'].filter(ph=>phaseAllowed(s,e,ph,now)):[]});}
  return json(200,{day,to,now:new Date(now).toISOString(),configured:!!await one('SELECT id FROM kbm_config WHERE id=1'),rows:out});
 }
 // Temporary room confirmation: only an authorized in-person supervisor can issue.
 // No background GPS, raw position history, or location lookup endpoint.
 const rq=p.match(/^\/api\/kbm\/sessions\/([a-f0-9-]{36})\/room-check$/);
 if(rq&&m==='POST'&&roomIssuer(a)){
  const s=await one('SELECT * FROM kbm_sessions WHERE id=?',rq[1]);
  if(!s)return err(404,'Jadwal tidak ditemukan.');
  if(b.inRoom!==true)return err(400,'Piket harus mengonfirmasi berada langsung di ruang yang dijadwalkan.');
  if(!roomCheckActive(s,await events(s.id),now))return err(409,'Pemeriksaan ruang hanya saat pelajaran berlangsung, sebelum check-out.');
  const old=await all('SELECT id,expires_at,verified_at,location_result FROM kbm_room_checks WHERE session_id=?',s.id);
  if(old.length>=ROOM_CHECK_LIMIT)return err(409,'Batas tiga pemeriksaan tambahan per sesi tercapai. Gunakan catatan pemeriksaan manual jika diperlukan.');
  if(old.some(c=>roomCheckState(c,now)==='pending'))return err(409,'Masih ada kode aktif. Tunggu konfirmasi atau kedaluwarsa.');
  const id=uuid(),token='SIAPKBM-CHECK-'+crypto.randomBytes(20).toString('hex'),issued=new Date(now).toISOString(),expires=new Date(Math.min(timing(s).end,now+3*MIN)).toISOString();
  await run('INSERT INTO kbm_room_checks(id,session_id,issuer_id,issuer_name,issued_at,expires_at,token_hash) VALUES(?,?,?,?,?,?,?)',id,s.id,a.id,a.display_name,issued,expires,roomDigest(token));
  await audit('Terbitkan pemeriksaan ruang KBM',s.id);
  return json(201,{id,code:token,qr:await QRCode.toDataURL(token,{margin:2,width:320}),expires_at:expires,remainingMs:Date.parse(expires)-now});
 }
 const cf=p.match(/^\/api\/kbm\/sessions\/([a-f0-9-]{36})\/room-check\/([a-f0-9-]{36})$/);
 if(cf&&m==='POST'&&teacher(a)){
  const s=await one('SELECT * FROM kbm_sessions WHERE id=? AND teacher_id=?',cf[1],a.id);
  if(!s)return err(404,'Jadwal tidak ditemukan.');
  if(!roomCheckActive(s,await events(s.id),now))return err(409,'Sesi tidak sedang berlangsung.');
  const c=await one('SELECT * FROM kbm_room_checks WHERE id=? AND session_id=?',cf[2],s.id);
  if(!c||roomCheckState(c,now)!=='pending')return err(409,'Kode tidak aktif, sudah digunakan, atau kedaluwarsa.');
  if(b.confirmed!==true||typeof b.code!=='string'||!/^SIAPKBM-CHECK-[a-f0-9]{40}$/.test(b.code)||!(/^[a-f0-9]{64}$/.test(c.token_hash))||!crypto.timingSafeEqual(Buffer.from(c.token_hash,'hex'),Buffer.from(roomDigest(b.code),'hex')))return err(400,'Gunakan kode sementara dari piket di ruang yang dijadwalkan dan konfirmasi pemeriksaan.');
  const loc=locationResult(await one('SELECT * FROM kbm_config WHERE id=1'),b.location);
  if(loc!=='within'&&b.requestReview!==true)return err(409,'Area belum terverifikasi. Coba kembali atau ajukan pemeriksaan piket.');
  await run('UPDATE kbm_room_checks SET verified_at=?,location_result=? WHERE id=?',new Date(now).toISOString(),loc,c.id);
  return json(201,{ok:true,needsReview:loc!=='within'});
 }
 const sm=p.match(/^\/api\/kbm\/sessions\/([a-f0-9-]{36})\/(event|review|cancel)$/);
 if(sm&&m==='POST'){
  const s=await one('SELECT * FROM kbm_sessions WHERE id=?',sm[1]);if(!s||!scope(a,s))return err(404,'Jadwal tidak ditemukan.');
  const e=await events(s.id);
  if(sm[2]==='cancel'&&admin){
   if(e.length||s.cancelled||now>=timing(s).end||await one('SELECT id FROM kbm_room_checks WHERE session_id=? LIMIT 1',s.id))return err(409,'Jadwal sudah memiliki catatan, lewat, atau dibatalkan.');
   await run('UPDATE kbm_sessions SET cancelled=TRUE WHERE id=?',s.id);await audit('Batalkan jadwal KBM',s.id);return json(200,{ok:true});
  }
  if(sm[2]==='review'&&review(a)){
   const note=txt(b.note,1000,5);
   if(!['confirmed','excused','followup'].includes(b.outcome)||!note||now<timing(s).start||s.cancelled)return err(400,'Isi hasil dan alasan pemeriksaan pada sesi yang sudah berlangsung.');
   if(await one('SELECT id FROM kbm_reviews WHERE session_id=? AND reviewer_id=? AND reviewed_at>? LIMIT 1',s.id,a.id,new Date(now-60000).toISOString()))return err(429,'Pemeriksaan baru saja disimpan. Tunggu satu menit untuk menambahkan catatan lain.');
   await run('INSERT INTO kbm_reviews VALUES(?,?,?,?,?,?,?)',uuid(),s.id,a.id,a.display_name,new Date(now).toISOString(),b.outcome,note);return json(201,{ok:true});
  }
  if(sm[2]==='event'&&teacher(a)&&s.teacher_id===a.id){
   const phase=b.phase;if(!phaseAllowed(s,e,phase,now))return err(409,'Tahap tidak tersedia atau sudah tercatat. Muat ulang jadwal.');
   const note=txt(b.note,1500,phase==='in'?3:0);
   if(note===null||b.confirmed!==true)return err(400,'Isi tujuan/catatan dan konfirmasi pencatatan.');
   const r=await one('SELECT code FROM kbm_rooms WHERE id=? AND active=TRUE',s.room_id);
   const qr=!!r&&typeof b.code==='string'&&b.code===r.code;
   const cfg=await one('SELECT * FROM kbm_config WHERE id=1');
   const loc=locationResult(cfg,b.location);
   if((!qr||loc!=='within')&&b.requestReview!==true)return err(409,'QR atau lokasi belum terverifikasi. Coba lagi atau pilih ajukan pemeriksaan piket.');
   const early=phase==='out'&&now<timing(s).end-5*MIN;
   await run('INSERT INTO kbm_events VALUES(?,?,?,?,?,?,?)',s.id,phase,new Date(now).toISOString(),loc,qr,early,note);
   return json(201,{ok:true,needsReview:!qr||loc!=='within'||early});
  }
 }
 return err(403,'Akses atau operasi KBM tidak tersedia.');
}
module.exports={kbm,locationResult,phaseAllowed,status,dayOf};
