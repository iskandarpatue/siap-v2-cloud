'use strict';
const crypto=require('node:crypto'),mfa=require('./mfa');
const {IDLE_MS,ABSOLUTE_MS}=require('./security');
const sha=s=>crypto.createHash('sha256').update(String(s)).digest('hex');
const rnd=()=>crypto.randomBytes(24).toString('base64url');
const isToken=s=>typeof s==='string'&&/^[A-Za-z0-9_-]{32}$/.test(s);
const isSid=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const signature=u=>sha(JSON.stringify([u.id,u.login,u.salt,u.digest,u.active,u.must_change,u.role,u.class_name]));
class Sessions{
 constructor(db){this.db=db;}
 async prune(){const now=Date.now();await this.db.prepare('DELETE FROM sessions WHERE idle_until<=? OR absolute_until<=?').run(now,now);}
 async create(id){
  await this.prune();const now=Date.now(),sid=crypto.randomBytes(32).toString('hex'),d=this.db;
  await d.prepare('DELETE FROM sessions WHERE sid_hash IN (SELECT sid_hash FROM sessions WHERE user_id=? ORDER BY created DESC,sid_hash OFFSET 4)').run(id);
  await d.prepare('DELETE FROM sessions WHERE sid_hash IN (SELECT sid_hash FROM sessions ORDER BY created DESC,sid_hash OFFSET 255)').run();
  await d.prepare('INSERT INTO sessions(sid_hash,user_id,idle_until,absolute_until,created) VALUES(?,?,?,?,?)').run(sha(sid),id,now+IDLE_MS,now+ABSOLUTE_MS,now);
  return sid;
 }
 async get(sid){
  if(!isSid(sid))return null;
  const n=Date.now(),d=this.db,r=await d.prepare('SELECT user_id,idle_until,absolute_until FROM sessions WHERE sid_hash=? AND idle_until>? AND absolute_until>?').get(sha(sid),n,n);
  if(!r)return null;const idle=Math.min(n+IDLE_MS,r.absolute_until);
  await d.prepare('UPDATE sessions SET idle_until=? WHERE sid_hash=?').run(idle,sha(sid));return {id:r.user_id,idleUntil:idle,absoluteUntil:r.absolute_until};
 }
 remaining(s){return Math.max(0,Math.floor((Math.min(s.idleUntil,s.absoluteUntil)-Date.now())/1000));}
 async delete(sid){if(isSid(sid))await this.db.prepare('DELETE FROM sessions WHERE sid_hash=?').run(sha(sid));}
 async revoke(id){await this.db.prepare('DELETE FROM sessions WHERE user_id=?').run(id);}
}
class PersistentThrottle{
 constructor(db,scope){Object.assign(this,{db,scope});}
 subject(key){return sha(this.scope+'\0'+String(key));}
 async count(kind,subject,n){return this.db.prepare('SELECT COUNT(*) AS total,MIN(expires_at) AS earliest FROM rate_events WHERE scope=? AND kind=? AND subject=? AND expires_at>?').get(this.scope,kind,subject,n);}
 async check(key){
  const d=this.db,n=Date.now(),s=this.subject(key);await d.prepare('DELETE FROM rate_events WHERE expires_at<=?').run(n);
  const g=await this.count(0,'',n),a=await this.count(1,s,n),delay=r=>Math.max(1,Math.ceil((r.earliest-n)/1000));
  if(g.total>=60)return Math.max(delay(g),a.total>=5?delay(a):0);
  await d.prepare('INSERT INTO rate_events(scope,kind,subject,expires_at) VALUES(?,?,?,?)').run(this.scope,0,'',n+60000);
  return a.total>=5?delay(a):0;
 }
 async fail(key){const n=Date.now(),s=this.subject(key);if((await this.count(1,s,n)).total<5)await this.db.prepare('INSERT INTO rate_events(scope,kind,subject,expires_at) VALUES(?,?,?,?)').run(this.scope,1,s,n+300000);}
 async clear(key){await this.db.prepare('DELETE FROM rate_events WHERE scope=? AND kind=1 AND subject=?').run(this.scope,this.subject(key));}
}
class Activation{
 constructor(db,key){this.db=db;this.key=key;}
 async prune(){const n=Date.now();await this.db.prepare('DELETE FROM activation_invites WHERE expires<=?').run(n);await this.db.prepare('DELETE FROM activation_pending WHERE expires<=?').run(n);}
 async invalidate(id){await this.db.prepare('DELETE FROM activation_invites WHERE user_id=?').run(id);await this.db.prepare('DELETE FROM activation_pending WHERE user_id=?').run(id);}
 async issue(u){
  await this.prune();await this.invalidate(u.id);const d=this.db;
  const total=await d.prepare('SELECT (SELECT COUNT(*) FROM activation_invites)+(SELECT COUNT(*) FROM activation_pending) AS n').get();
  if(total.n>=64)throw Error('Isi ulang setelah kode aktivasi lama kedaluwarsa.');
  const code=rnd();await d.prepare('INSERT INTO activation_invites VALUES(?,?,?,?)').run(u.id,sha(code),Date.now()+1800000,signature(u));return {code,minutes:30};
 }
 async begin(u,code){
  await this.prune();if(!u||u.id<=0||!isToken(code))return null;
  const d=this.db,v=await d.prepare('SELECT * FROM activation_invites WHERE user_id=?').get(u.id);
  if(!v||v.signature!==signature(u)||!crypto.timingSafeEqual(Buffer.from(v.sha,'hex'),Buffer.from(sha(code),'hex')))return null;
  const ticket=rnd(),seed=crypto.randomBytes(20),e=mfa.encrypt(this.key,'pending:'+u.id,seed);
  await d.prepare('DELETE FROM activation_invites WHERE user_id=?').run(u.id);
  await d.prepare('INSERT INTO activation_pending(ticket_hash,user_id,signature,expires,iv,ciphertext,tag) VALUES(?,?,?,?,?,?,?)').run(sha(ticket),u.id,signature(u),Date.now()+600000,e.iv,e.ciphertext,e.tag);
  const setupKey=mfa.base32(seed);seed.fill(0);return {ticket,setupKey,minutes:10};
 }
 async get(ticket){if(!isToken(ticket))return null;const p=await this.db.prepare('SELECT * FROM activation_pending WHERE ticket_hash=? AND expires>?').get(sha(ticket),Date.now());return p?{userId:p.user_id,signature:p.signature,failures:p.failures,seed:mfa.decrypt(this.key,'pending:'+p.user_id,p)}:null;}
 valid(u,p){return !!u&&u.id>0&&p.signature===signature(u);}
 async fail(ticket){if(!isToken(ticket))return;await this.db.prepare('UPDATE activation_pending SET failures=failures+1 WHERE ticket_hash=?').run(sha(ticket));await this.db.prepare('DELETE FROM activation_pending WHERE ticket_hash=? AND failures>=5').run(sha(ticket));}
 async finish(ticket){if(isToken(ticket))await this.db.prepare('DELETE FROM activation_pending WHERE ticket_hash=?').run(sha(ticket));}
}
module.exports={Sessions,PersistentThrottle,Activation};
