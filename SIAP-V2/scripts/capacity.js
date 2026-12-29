'use strict';
const {PGlite}=require('@electric-sql/pglite');
const {schema}=require('./setup');
(async()=>{
 const pg=new PGlite();try{
 await pg.exec('BEGIN;'+schema+';COMMIT');
 await pg.exec("INSERT INTO siap_v2.classes SELECT 'KELAS-'||c FROM generate_series(1,30) c; INSERT INTO siap_v2.students(nis,nisn,name,class,token) SELECT lpad(s::text,5,'0'),lpad(s::text,10,'0'),'MURID FIKTIF '||s,'KELAS-'||(1+(s%30)),'SIAP2-'||md5(s::text)||'0000' FROM generate_series(1,1000) s;");
 await pg.exec("INSERT INTO siap_v2.attendance(student_id,day,arrival,departure) SELECT s.id,to_char(date '2026-01-01'+d,'YYYY-MM-DD'),'06:50:00','14:35:00' FROM siap_v2.students s CROSS JOIN generate_series(0,219) d;");
 const r=await pg.query("SELECT relname AS table_name,pg_total_relation_size(c.oid)::bigint AS bytes FROM pg_class c JOIN pg_namespace n ON c.relnamespace=n.oid WHERE n.nspname='siap_v2' AND c.relkind='r' ORDER BY bytes DESC");
 console.log(JSON.stringify({students:1000,attendanceRows:220000,photo:'none',tableTotalBytes:r.rows.reduce((n,r)=>n+Number(r.bytes),0),tables:r.rows},null,2));
 }finally{await pg.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
