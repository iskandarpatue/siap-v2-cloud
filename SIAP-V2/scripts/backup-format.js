'use strict';
const crypto=require('node:crypto'),fs=require('node:fs'),path=require('node:path'),zlib=require('node:zlib'),mfa=require('../lib/mfa');
const MAGIC=Buffer.from('SIAPV2B1');
const LEGACY_TABLES=['classes','settings','students','users','mfa_accounts','attendance_rules','attendance','attendance_absence','attendance_audit','library_books','library_loans','account_audit','security_audit','rate_events'];
const KBM1_TABLES=['kbm_config','kbm_rooms','kbm_sessions','kbm_events','kbm_reviews'];
const KBM_TABLES=[...KBM1_TABLES,'kbm_room_checks'];
const TABLES=[...LEGACY_TABLES,...KBM_TABLES];
const IDS=new Set(['students','users','attendance_audit','library_books','library_loans','account_audit','security_audit','rate_events']);
const MAX_RAW=250_000_000;
function passKey(pass,salt){if(typeof pass!=='string'||pass.length<20)throw Error('Frasa sandi backup minimal 20 karakter.');return crypto.scryptSync(pass,salt,32,{N:131072,r:8,p:1,maxmem:256*1024*1024});}
function privatePath(file,{existing=false}={}){
 const root=path.resolve(__dirname,'..'),f=path.resolve(file||'');
 if(!file||!path.isAbsolute(file)||f===root||f.startsWith(root+path.sep)||(existing?!fs.statSync(f).isFile():fs.existsSync(f)))throw Error('Gunakan path absolut di luar repo, file baru untuk ekspor.');
 return f;
}
function seal(payload,pass){
 const raw=Buffer.from(JSON.stringify(payload));if(raw.length>MAX_RAW)throw Error('Ukuran ekspor melebihi batas alat RC; gunakan prosedur pg_dump terenkripsi oleh pengelola.');
 const salt=crypto.randomBytes(16),iv=crypto.randomBytes(12),header=Buffer.concat([MAGIC,salt,iv]),key=passKey(pass,salt);
 try{const c=crypto.createCipheriv('aes-256-gcm',key,iv);c.setAAD(header);const zipped=zlib.gzipSync(raw);return Buffer.concat([header,c.update(zipped),c.final(),c.getAuthTag()]);}finally{key.fill(0);raw.fill(0);}
}
function open(blob,pass){
 if(blob.length<52||!blob.subarray(0,8).equals(MAGIC))throw Error('Format backup tidak sah.');
 const header=blob.subarray(0,36),salt=blob.subarray(8,24),iv=blob.subarray(24,36),key=passKey(pass,salt);
 try{const d=crypto.createDecipheriv('aes-256-gcm',key,iv);d.setAAD(header);d.setAuthTag(blob.subarray(-16));const raw=zlib.gunzipSync(Buffer.concat([d.update(blob.subarray(36,-16)),d.final()]),{maxOutputLength:MAX_RAW});const p=JSON.parse(raw.toString('utf8'));if(p?.format==='SIAP-V2-RC1'&&Object.keys(p.tables||{}).sort().join()===[...LEGACY_TABLES].sort().join()){for(const table of KBM_TABLES)p.tables[table]=[];p.format='SIAP-V2-KBM2';}else if(p?.format==='SIAP-V2-KBM1'&&Object.keys(p.tables||{}).sort().join()===[...LEGACY_TABLES,...KBM1_TABLES].sort().join()){p.tables.kbm_room_checks=[];p.format='SIAP-V2-KBM2';}return p;}
 finally{key.fill(0);}
}
function checkPayload(p){
 if(p?.format!=='SIAP-V2-KBM2'||Buffer.from(p.mfaKey||'','base64').length!==32||Object.keys(p.tables||{}).sort().join()!==[...TABLES].sort().join())throw Error('Backup tidak sesuai versi.');
 for(const table of TABLES)if(!Array.isArray(p.tables[table]))throw Error('Tabel backup tidak valid.');
 const admins=p.tables.users.filter(u=>u.id===0&&u.role==='admin'&&u.active===1);
 if(admins.length!==1||!p.tables.mfa_accounts.some(r=>r.user_id===0))throw Error('Backup tidak memiliki akun utama lengkap.');
 const key=Buffer.from(p.mfaKey,'base64');try{for(const r of p.tables.mfa_accounts)mfa.decrypt(key,r.user_id,r).fill(0);}finally{key.fill(0);}
}
async function snapshot(client,key){
 if(key.length!==32)throw Error('Kunci MFA tidak valid.');
 await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
 try{
  await client.query('SET LOCAL search_path = siap_v2, pg_catalog');
  const tables={};
  for(const table of TABLES)tables[table]=(await client.query('SELECT * FROM '+table)).rows;
  const p={format:'SIAP-V2-KBM2',created:new Date().toISOString(),mfaKey:key.toString('base64'),tables};
  checkPayload(p);await client.query('COMMIT');return p;
 }catch(e){await client.query('ROLLBACK');throw e;}
}
async function restoreFresh(client,p){
 checkPayload(p);
 await client.query('BEGIN');
 try{
  await client.query('SET LOCAL search_path = siap_v2, pg_catalog');
  await client.query('SELECT pg_advisory_xact_lock($1)',[203162402]);
  // Target must have only initial setup rows, no student/user transactions or audit history.
  for(const table of TABLES){if(['users','attendance_rules','mfa_accounts','rate_events','security_audit'].includes(table))continue;
   const r=await client.query('SELECT 1 FROM '+table+' LIMIT 1');if(r.rows.length)throw Error('Target tidak kosong: '+table);}
  if((await client.query('SELECT 1 FROM users WHERE id<>0 LIMIT 1')).rows.length||(await client.query('SELECT 1 FROM security_audit LIMIT 1')).rows.length)throw Error('Target sudah dipakai. Gunakan proyek pemulihan baru.');
  for(const table of ['sessions','activation_pending','activation_invites','mfa_accounts','users','attendance_rules','rate_events'])await client.query('DELETE FROM '+table);
  for(const table of TABLES){
   const cols=(await client.query("SELECT column_name FROM information_schema.columns WHERE table_schema='siap_v2' AND table_name=$1 ORDER BY ordinal_position",[table])).rows.map(r=>r.column_name);
   for(const row of p.tables[table]){
    if(Object.keys(row).sort().join()!==[...cols].sort().join())throw Error('Kolom backup tidak cocok: '+table);
    await client.query('INSERT INTO '+table+'('+cols.join(',')+') VALUES('+cols.map((_,i)=>'$'+(i+1)).join(',')+')',cols.map(c=>row[c]));
   }
   if(IDS.has(table))await client.query("SELECT setval(pg_get_serial_sequence($1,'id'),GREATEST(COALESCE(MAX(id),0),1),COALESCE(MAX(id),0)>=1) FROM "+table,['siap_v2.'+table]);
  }
  await client.query('COMMIT');
 }catch(e){await client.query('ROLLBACK');throw e;}
}
module.exports={seal,open,checkPayload,snapshot,restoreFresh,privatePath,TABLES};
