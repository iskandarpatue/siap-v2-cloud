'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{Client}=require('pg');
const {connectionOptions,Db}=require('../lib/db');
const mfa=require('../lib/mfa');
const schema=fs.readFileSync(path.join(__dirname,'../supabase/schema.sql'),'utf8');
const ROLE='siap_runtime';
function destination(p){
 const file=path.resolve(p||'');
 const root=path.resolve(__dirname,'..');
 if(!p||!path.isAbsolute(p)||file===root||file.startsWith(root+path.sep)||fs.existsSync(file))throw Error('Tentukan file BARU absolut di luar folder repo.');
 if(!fs.statSync(path.dirname(file)).isDirectory())throw Error('Folder privat belum dibuat.');
 return file;
}
async function seedAdmin(db,key,password,seed,now=Date.now()){
 const salt=crypto.randomBytes(16).toString('hex'),digest=crypto.scryptSync(password,salt,64).toString('hex');
 await db.prepare("INSERT INTO users(id,login,display_name,role,salt,digest,active,must_change) VALUES(0,?,'Administrator','admin',?,?,1,0)").run('admin-siap-v2',salt,digest);
 await mfa.enroll(db,key,0,seed,Math.floor(now/30000)-2);
 const day=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Makassar',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(now));
 await db.prepare('INSERT INTO attendance_rules VALUES(?,?,?)').run(day,'07:00','14:30');
}
async function main(){
 const file=destination(process.argv[2]),url=new URL(process.env.SIAP_OWNER_DATABASE_URL||'');
 const origin=new URL(process.env.SIAP_ORIGIN||'');
 if(origin.protocol!=='https:'||origin.pathname!=='/'||origin.search||origin.hash||origin.username||origin.password)throw Error('SIAP_ORIGIN harus origin HTTPS, tanpa path.');
 const user=decodeURIComponent(url.username);
 if(!/^postgres\.[a-z0-9]+$/.test(user)||!url.hostname.endsWith('.pooler.supabase.com')||url.port!=='5432')throw Error('Gunakan Session pooler Supabase port 5432 dari project khusus baru.');
 const ca=process.env.SIAP_DB_CA_BASE64;if(!ca)throw Error('Isi CA sertifikat Supabase dari dashboard.');
 const owner=new Client(connectionOptions(url.href,ca)),pw=crypto.randomBytes(30).toString('base64url'),adminPass=crypto.randomBytes(24).toString('base64url'),key=crypto.randomBytes(32),seed=crypto.randomBytes(20);
 const rt=new URL(url);rt.username=ROLE+user.slice('postgres'.length);rt.password=pw;rt.port='6543';rt.search='';
 const output={SIAP_DATABASE_URL:rt.href,SIAP_DB_CA_BASE64:ca,SIAP_MFA_KEY:key.toString('base64'),SIAP_ORIGIN:origin.origin,admin:{login:'admin-siap-v2',password:adminPass,authenticatorSetupKey:mfa.base32(seed)}};
 let committed=false,wrote=false;
 await owner.connect();
 try{
  await owner.query('BEGIN');
  if((await owner.query("SELECT 1 FROM pg_namespace WHERE nspname='siap_v2'")).rowCount||(await owner.query('SELECT 1 FROM pg_roles WHERE rolname=$1',[ROLE])).rowCount)throw Error('Schema/role sudah ada. Tidak akan menimpa.');
  await owner.query(schema);
  // pw is random base64url, not arbitrary interpolated input.
  await owner.query(`CREATE ROLE siap_runtime LOGIN PASSWORD '${pw}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`);
  await owner.query('GRANT USAGE ON SCHEMA siap_v2 TO siap_runtime; GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA siap_v2 TO siap_runtime; GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA siap_v2 TO siap_runtime;');
  for(const role of ['anon','authenticated','service_role']){if((await owner.query('SELECT 1 FROM pg_roles WHERE rolname=$1',[role])).rowCount)await owner.query('REVOKE ALL ON SCHEMA siap_v2 FROM '+role+'; REVOKE ALL ON ALL TABLES IN SCHEMA siap_v2 FROM '+role+'; REVOKE ALL ON ALL SEQUENCES IN SCHEMA siap_v2 FROM '+role);}
  await seedAdmin(new Db(owner),key,adminPass,seed);
  // Save secrets only to explicitly selected private file; don't print them in logs.
  fs.writeFileSync(file,JSON.stringify(output,null,2),{flag:'wx',mode:0o600});wrote=true;
  await owner.query('COMMIT');committed=true;
  console.log('SETUP BERHASIL. File privat berisi empat variabel runtime dan akses admin. Jangan unggah ke GitHub / chat.');
 }catch(e){try{await owner.query('ROLLBACK');}catch{}if(wrote&&!committed)console.error('File privat mungkin telah dibuat. Jangan gunakan sebelum memastikan status setup di Supabase.');throw e;}
 finally{key.fill(0);seed.fill(0);await owner.end();}
 // Check pooler login and verify restricted role privileges, without exposing any secret.
 const runtime=new Client(connectionOptions(rt.href,ca));
 try{await runtime.connect();const r=await runtime.query("SELECT current_user AS role, has_schema_privilege(current_user,'siap_v2','USAGE') AS usable, has_schema_privilege(current_user,'siap_v2','CREATE') AS create_allowed");if(r.rows[0].role!==ROLE||!r.rows[0].usable||r.rows[0].create_allowed)throw Error('Hak akses runtime tidak sesuai.');console.log('KONEKSI RUNTIME BERHASIL; role terbatas.');}
 catch(e){console.error('Koneksi runtime belum berhasil. Periksa pooler dan role; jangan ulang setup atau mengganti password sembarangan.');process.exitCode=1;}
 finally{await runtime.end().catch(()=>{});}
}
if(require.main===module)main().catch(e=>{console.error('SETUP GAGAL:',e.code||e.message);process.exitCode=1;});
module.exports={seedAdmin,schema};
