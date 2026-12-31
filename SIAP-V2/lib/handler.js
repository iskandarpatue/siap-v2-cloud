'use strict';
const {Db,startTx,runtimePool}=require('./db');
const {route}=require('./routes');
const {validateRequest}=require('./security');
const MAX_BODY=2097152;
const common={'Cache-Control':'no-store','Strict-Transport-Security':'max-age=31536000','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','Referrer-Policy':'no-referrer','Permissions-Policy':'camera=(self), microphone=(), geolocation=(self)','Content-Security-Policy':"default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; media-src 'self' blob:; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"};
function send(res,status,message){res.writeHead(status,{...common,'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify({message}));}
async function parseBody(req){
 if(['GET','HEAD'].includes(req.method))return {};
 if(!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']||''))throw Object.assign(Error('Gunakan JSON.'),{status:415});
 if(Number(req.headers['content-length'])>MAX_BODY)throw Object.assign(Error('Data terlalu besar.'),{status:413});
 let b=req.body;
 if(b===undefined){const chunks=[];let n=0;for await(const c of req){n+=c.length;if(n>MAX_BODY)throw Object.assign(Error('Data terlalu besar.'),{status:413});chunks.push(c);}b=Buffer.concat(chunks).toString();}
 if(Buffer.isBuffer(b))b=b.toString();
 if(typeof b==='string'){try{b=JSON.parse(b||'{}');}catch{throw Object.assign(Error('JSON tidak valid.'),{status:400});}}
 if(!b||typeof b!=='object'||Array.isArray(b))throw Object.assign(Error('Isi objek JSON.'),{status:400});
 if(Buffer.byteLength(JSON.stringify(b))>MAX_BODY)throw Object.assign(Error('Data terlalu besar.'),{status:413});
 return b;
}
// Buffer response so no success or credential is returned before the DB commits.
class Response{
 constructor(){this.status=200;this.headers={...common};this.body='';this.headersSent=false;this.destroyed=false;}
 setHeader(k,v){this.headers[k]=v;return this;}
 writeHead(s,h={}){this.status=s;Object.assign(this.headers,h);this.headersSent=true;return this;}
 end(s=''){this.body=s;return this;}
 destroy(){this.status=500;this.headers={...common,'Content-Type':'application/json'};this.body=JSON.stringify({message:'Operasi gagal.'});this.destroyed=true;}
}
function routeUrl(raw){
 const u=new URL(raw,'https://siap.invalid');
 // Vercel rewrite may present the destination path. Never trust forwarded host or source.
 if(u.pathname==='/api/handler'){const path=u.searchParams.get('__siap_route');if(!path||!(/^[a-zA-Z0-9_\/-]+$/.test(path)))return null;u.pathname='/api/'+path.replace(/^\/+/, '');}
 u.searchParams.delete('__siap_route');return u.pathname+u.search;
}
function makeHandler({getClient,getOrigin,getKey,getExtraOrigin=()=>undefined,getSiteRole=()=>undefined,getMode=()=>undefined}){
 return async(req,res)=>{
  let client,tx=false;
  try{
   const origins=new Map();
   for(const raw of [getOrigin(),getExtraOrigin()].filter(Boolean)){
    const origin=new URL(raw);
    if(origin.protocol!=='https:'||origin.pathname!=='/'||origin.search||origin.hash||origin.username||origin.password)return send(res,503,'Konfigurasi origin belum valid.');
    origins.set(origin.host,origin.origin);
   }
   if(!getOrigin()||!validateRequest(req.headers,req.method,origins))return send(res,403,'Asal permintaan tidak sesuai.');
   const target=routeUrl(req.url);
   if(!target||!target.startsWith('/api/'))return send(res,404,'Tidak ditemukan.');
   if(!['GET','POST','PUT','DELETE'].includes(req.method))return send(res,405,'Metode tidak didukung.');
   const siteRole=getSiteRole()||'standby';
   if(!['primary','standby'].includes(siteRole))return send(res,503,'Konfigurasi SIAP_SITE_ROLE tidak valid.');
   // Explicit activation only. An omitted mode remains acceptance; invalid values fail closed.
   const configuredMode=getMode(),mode=configuredMode===undefined?'acceptance':configuredMode;
   if(!['acceptance','production'].includes(mode))return send(res,503,'Konfigurasi SIAP_MODE tidak valid.');
   if(siteRole!=='primary'&&mode==='production')return send(res,503,'Mode produksi hanya diizinkan pada situs utama.');
   req.siapUrl=target;req.siapBody=await parseBody(req);
   const key=getKey();if(!Buffer.isBuffer(key)||key.length!==32)return send(res,503,'Konfigurasi MFA belum valid.');
   client=await getClient();tx=true;await startTx(client);
   const db=new Db(client),buffer=new Response();
   await route(req,buffer,db,key,siteRole,mode);
   if(db.inner||buffer.status>=500){await client.query('ROLLBACK');tx=false;if(db.inner)return send(res,500,'Transaksi belum selesai.');}
   else{await client.query('COMMIT');tx=false;}
   res.writeHead(buffer.status,buffer.headers);res.end(buffer.body);
  }catch(e){if(tx&&client){try{await client.query('ROLLBACK');}catch{}}if(!res.headersSent){if(e.status&&e.status>=400&&e.status<500)return send(res,e.status,e.message);console.error('SIAP request error:',e.code||e.name);send(res,503,'Layanan database belum tersedia atau sedang sibuk. Coba kembali.');}}
  finally{if(client)client.release?.();}
 };
}
const handler=makeHandler({getClient:()=>runtimePool().connect(),getOrigin:()=>process.env.SIAP_ORIGIN,getExtraOrigin:()=>process.env.SIAP_EXTRA_ORIGIN,getKey:()=>Buffer.from(process.env.SIAP_MFA_KEY||'','base64'),getSiteRole:()=>process.env.SIAP_SITE_ROLE,getMode:()=>process.env.SIAP_MODE});
module.exports={makeHandler,handler,common};
