'use strict';
// Modul tanpa ketergantungan eksternal; waktu dapat diinjeksi hanya untuk tes unit.
const crypto = require('node:crypto');
const IDLE_MS = 30 * 60 * 1000;
const ABSOLUTE_MS = 8 * 60 * 60 * 1000;
class Sessions {
  constructor({now=Date.now, idle=IDLE_MS, absolute=ABSOLUTE_MS, max=256, perAccount=5}={}) {
    this.now=now; this.idle=idle; this.absolute=absolute; this.max=max; this.perAccount=perAccount; this.map=new Map();
  }
  prune() { const n=this.now(); for(const [k,v] of this.map) if(n>=v.idleUntil||n>=v.absoluteUntil)this.map.delete(k); }
  create(id) {
    this.prune();
    const same=[...this.map].filter(([,v])=>v.id===id);
    while(same.length>=this.perAccount)this.map.delete(same.shift()[0]);
    while(this.map.size>=this.max)this.map.delete(this.map.keys().next().value);
    const sid=crypto.randomBytes(32).toString('hex'), n=this.now();
    this.map.set(sid,{id,idleUntil:n+this.idle,absoluteUntil:n+this.absolute});
    return sid;
  }
  get(sid) { this.prune(); const s=this.map.get(sid); if(!s)return null; s.idleUntil=Math.min(this.now()+this.idle,s.absoluteUntil); return s; }
  remaining(s) { return Math.max(0,Math.floor((Math.min(s.idleUntil,s.absoluteUntil)-this.now())/1000)); }
  delete(sid) { this.map.delete(sid); }
  revoke(id) { for(const [k,v] of this.map)if(v.id===id)this.map.delete(k); }
}
class Throttle {
  constructor({now=Date.now,window=5*60*1000,limit=5,globalWindow=60*1000,globalLimit=60}={}) {
    this.now=now;this.window=window;this.limit=limit;this.globalWindow=globalWindow;this.globalLimit=globalLimit;this.global=[];this.failures=new Map();
  }
  prune() {const n=this.now();this.global=this.global.filter(t=>n-t<this.globalWindow);for(const [k,v] of this.failures){const recent=v.filter(t=>n-t<this.window);if(recent.length)this.failures.set(k,recent);else this.failures.delete(k);}}
  check(key) {
    this.prune(); const n=this.now();
    if(this.global.length>=this.globalLimit)return Math.max(1,Math.ceil((this.global[0]+this.globalWindow-n)/1000));
    this.global.push(n);
    const recent=this.failures.get(key)||[];
    if(recent.length>=this.limit)return Math.max(1,Math.ceil((recent[0]+this.window-n)/1000));
    return 0;
  }
  fail(key) {this.prune();const list=this.failures.get(key)||[];if(list.length<this.limit)list.push(this.now());this.failures.set(key,list);}
  clear(key) {this.failures.delete(key);}
}
function configuredOrigins(appOrigin,port){
  const origins=[new URL(appOrigin),new URL('http://localhost:'+port),new URL('http://127.0.0.1:'+port)];
  return new Map(origins.map(u=>[u.host,u.origin]));
}
function validateRequest(headers,method,origins){
  const host=String(headers.host||'').toLowerCase();
  const trusted=origins.get(host);
  if(!trusted)return false;
  if(method==='GET'||method==='HEAD')return true;
  if(headers['sec-fetch-site']&&!['same-origin','none'].includes(headers['sec-fetch-site']))return false;
  return headers.origin===trusted;
}
module.exports={Sessions,Throttle,configuredOrigins,validateRequest,IDLE_MS,ABSOLUTE_MS};
