'use strict';
const {Pool,types}=require('pg');
// int8 values here are bounded by dates, storage sizes and counts.
types.setTypeParser(20,s=>{const v=Number(s);if(!Number.isSafeInteger(v))throw Error('Integer outside safe range');return v;});
function connectionOptions(value,caBase64,requireTls=true){
 const u=new URL(value);
 if(!['postgresql:','postgres:'].includes(u.protocol)||!u.hostname||!u.username||!u.password)throw Error('Invalid database URL');
 // Never allow URL parameters to override TLS verification.
 return {host:u.hostname,port:Number(u.port||5432),database:decodeURIComponent(u.pathname.slice(1)),user:decodeURIComponent(u.username),password:decodeURIComponent(u.password),
  ssl:requireTls?{rejectUnauthorized:true,...(caBase64?{ca:Buffer.from(caBase64,'base64').toString('utf8')}:{} )}:false,connectionTimeoutMillis:10000, idleTimeoutMillis:10000,max:2};
}
const serialTables=new Set(['students','users','library_books','library_loans','account_audit','attendance_audit','security_audit','rate_events']);
class Db{
 constructor(client){this.client=client;this.inner=false;}
 prepare(sql){
  let s=sql.trim().replace(/;$/,'');let n=0;
  if(/^INSERT OR IGNORE INTO /i.test(s))s=s.replace(/^INSERT OR IGNORE INTO /i,'INSERT INTO ')+' ON CONFLICT DO NOTHING';
  s=s.replace(/\?/g,()=>'$'+(++n));
  const execute=(args,extra='')=>this.client.query(s+extra,args);
  return {
   all:async(...args)=>(await execute(args)).rows,
   get:async(...args)=>(await execute(args)).rows[0],
   run:async(...args)=>{const table=/^INSERT INTO ([a-z_]+)/i.exec(s)?.[1];const result=await execute(args,serialTables.has(table)?' RETURNING id':'');return {changes:result.rowCount??result.affectedRows??0,lastInsertRowid:result.rows[0]?.id};}
  };
 }
 // Each HTTP request is already a transaction; V1 nested writes use savepoints.
 async exec(sql){
  const cmd=sql.trim().replace(/;$/,'').toUpperCase();
  if(['BEGIN','BEGIN IMMEDIATE'].includes(cmd)){if(this.inner)throw Error('Nested savepoint');await this.client.query('SAVEPOINT siap_inner');this.inner=true;return;}
  if(cmd==='COMMIT'&&this.inner){await this.client.query('RELEASE SAVEPOINT siap_inner');this.inner=false;return;}
  if(cmd==='ROLLBACK'&&this.inner){await this.client.query('ROLLBACK TO SAVEPOINT siap_inner');await this.client.query('RELEASE SAVEPOINT siap_inner');this.inner=false;return;}
  if(['COMMIT','ROLLBACK'].includes(cmd))throw Error('Missing savepoint');
  return this.client.query(sql);
 }
}
const LOCK_ID=203162402;
async function startTx(client){
 await client.query('BEGIN');
 await client.query("SET LOCAL search_path = siap_v2, pg_catalog");
 await client.query("SET LOCAL statement_timeout='40s'");
 await client.query("SET LOCAL lock_timeout='8s'");
 // Serialize V1 multi-step business rules, rate limits and OTP replay prevention
 // across serverless invocations. No session-level lock state survives COMMIT.
 await client.query('SELECT pg_advisory_xact_lock($1)',[LOCK_ID]);
}
let pool;
function runtimePool(){
 if(!pool){
  const options=connectionOptions(process.env.SIAP_DATABASE_URL||'',process.env.SIAP_DB_CA_BASE64);
  if(!options.user.startsWith('siap_runtime.'))throw Error('Use the restricted runtime role, not the owner');
  pool=new Pool(options);
  pool.on('error',()=>console.error('SIAP database pool connection error'));
 }
 return pool;
}
module.exports={Db,startTx,runtimePool,connectionOptions};
