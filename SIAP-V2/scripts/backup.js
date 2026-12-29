'use strict';
const fs=require('node:fs'),{Client}=require('pg'),{connectionOptions}=require('../lib/db'),b=require('./backup-format');
(async()=>{
 const file=b.privatePath(process.argv[2]),key=Buffer.from(process.env.SIAP_MFA_KEY||'','base64'),pass=process.env.SIAP_BACKUP_PASSPHRASE;
 if(!process.env.SIAP_DB_CA_BASE64)throw Error('CA diperlukan.');
 const client=new Client(connectionOptions(process.env.SIAP_OWNER_DATABASE_URL,process.env.SIAP_DB_CA_BASE64));
 await client.connect();
 try{const p=await b.snapshot(client,key),blob=b.seal(p,pass);b.checkPayload(b.open(blob,pass));fs.writeFileSync(file,blob,{flag:'wx',mode:0o600});console.log('BACKUP V2 TERENKRIPSI BERHASIL:',blob.length,'bytes');}
 finally{key.fill(0);await client.end();}
})().catch(e=>{console.error('BACKUP GAGAL:',e.code||e.message);process.exitCode=1;});
