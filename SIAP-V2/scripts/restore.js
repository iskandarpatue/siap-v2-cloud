'use strict';
const fs=require('node:fs'),{Client}=require('pg'),{connectionOptions}=require('../lib/db'),b=require('./backup-format');
(async()=>{
 if(process.argv[4]!=='--isolated-new-project')throw Error('Wajib --isolated-new-project; jangan gunakan database aktif.');
 const file=b.privatePath(process.argv[2],{existing:true}),keyfile=b.privatePath(process.argv[3]),p=b.open(fs.readFileSync(file),process.env.SIAP_BACKUP_PASSPHRASE);
 b.checkPayload(p);if(!process.env.SIAP_DB_CA_BASE64)throw Error('CA diperlukan.');
 const client=new Client(connectionOptions(process.env.SIAP_OWNER_DATABASE_URL,process.env.SIAP_DB_CA_BASE64));
 await client.connect();
 try{
  fs.writeFileSync(keyfile,JSON.stringify({SIAP_MFA_KEY:p.mfaKey},null,2),{flag:'wx',mode:0o600});
  await b.restoreFresh(client,p);console.log('PEMULIHAN TERISOLASI BERHASIL. Atur SIAP_MFA_KEY pada deployment pemulihan saja. Login ulang wajib.');
 }finally{await client.end();}
})().catch(e=>{console.error('PEMULIHAN GAGAL:',e.code||e.message);process.exitCode=1;});
