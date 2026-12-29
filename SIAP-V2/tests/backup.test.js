'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {PGlite}=require('@electric-sql/pglite');
const {seedAdmin,schema}=require('../scripts/setup'),{Db}=require('../lib/db');
const b=require('../scripts/backup-format'),mfa=require('../lib/mfa');
test('Encrypted cloud backup, tamper detection, isolated restore and no overwrite',async t=>{
 const src=new PGlite(),dst=new PGlite();t.after(async()=>{await src.close();await dst.close();});
 const key=crypto.randomBytes(32),seed=crypto.randomBytes(20),pw=crypto.randomBytes(24).toString('base64url');
 for(const pg of [src,dst]){await pg.exec('BEGIN;'+schema);await seedAdmin(new Db(pg),pg===src?key:crypto.randomBytes(32),pw,pg===src?seed:crypto.randomBytes(20));await pg.exec('COMMIT');}
 await src.exec("INSERT INTO siap_v2.classes VALUES('X A');INSERT INTO siap_v2.students(nis,name,class,token) VALUES('001','FIKTIF','X A','SIAP2-000000000000000000000000000000000000');");
 const snap=await b.snapshot(src,key),blob=b.seal(snap,pw);assert(!blob.includes(Buffer.from('FIKTIF')));
 assert.throws(()=>b.open(blob,pw+'wrong'));
 const tampered=Buffer.from(blob);tampered[tampered.length-20]^=1;assert.throws(()=>b.open(tampered,pw));
 await b.restoreFresh(dst,b.open(blob,pw));assert.equal((await dst.query('SELECT name FROM siap_v2.students')).rows[0].name,'FIKTIF');
 assert.equal((await dst.query('SELECT COUNT(*) AS n FROM siap_v2.sessions')).rows[0].n,0);
 const fresh=(await dst.query("INSERT INTO siap_v2.students(nis,name,class,token) VALUES('002','FIKTIF 2','X A','token2') RETURNING id")).rows[0];assert.equal(fresh.id,2);
 assert.deepEqual(mfa.decrypt(key,0,(await dst.query('SELECT * FROM siap_v2.mfa_accounts WHERE user_id=0')).rows[0]),seed);
 await assert.rejects(()=>b.restoreFresh(dst,snap),/Target tidak kosong/);
});
test('Private schema rejects public roles',async t=>{
 const pg=new PGlite();t.after(()=>pg.close());await pg.exec('BEGIN;'+schema+';COMMIT');
 await pg.exec('CREATE ROLE anon; SET ROLE anon;');
 await assert.rejects(()=>pg.query('SELECT * FROM siap_v2.students'),/permission denied/);
 await pg.exec('RESET ROLE; CREATE ROLE siap_runtime; GRANT USAGE ON SCHEMA siap_v2 TO siap_runtime; GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA siap_v2 TO siap_runtime; SET ROLE siap_runtime;');
 await pg.query('SELECT * FROM siap_v2.students');
 await assert.rejects(()=>pg.exec('CREATE TABLE siap_v2.nope(id int);'),/permission denied/);
});
