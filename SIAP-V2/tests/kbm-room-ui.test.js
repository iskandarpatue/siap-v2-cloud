'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
// Exercise the actual KBM event handlers against lightweight DOM and API stubs.
// This is not a visual browser or physical GPS/camera test.
test('Room form and controls: edit, cancel, delete, archive, restore',async()=>{
 const html=fs.readFileSync(path.join(__dirname,'../public/index.html'),'utf8');
 const js=fs.readFileSync(path.join(__dirname,'../public/app.js'),'utf8');
 const ids=new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(m=>m[1]));
 class El{
  constructor(){this.children=[];this.textContent='';this.value='';this.hidden=false;this.classList={add(){}};}
  get options(){return this.children;}
  append(...x){this.children.push(...x);}
  replaceChildren(...x){this.children=x;}
  focus(){this.focused=true;}
 }
 const els=new Map(),$=id=>{assert(ids.has(id),'Missing HTML id '+id);if(!els.has(id))els.set(id,new El());return els.get(id);};
 const rooms=[{id:'a',name:'Ruang A',active:true},{id:'b',name:'Ruang B',active:true}];
 const calls=[];let confirmed=true;
 const api=async(url,method='GET',body)=>{
  calls.push({url,method,body});
  if(url==='/api/kbm/config')return {config:{latitude:0,longitude:0,radius:100,accuracy:60},rooms:rooms.map(r=>({...r})),teachers:[],classes:[]};
  if(url.startsWith('/api/kbm/sessions?'))return {day:'2026-12-31',now:'2026-12-31T00:00:00Z',configured:true,rows:[]};
  const r=rooms.find(r=>url==='/api/kbm/rooms/'+r.id||url==='/api/kbm/rooms/'+r.id+'/activate');
  if(method==='PUT'&&r){r.name=body.name;return {ok:true};}
  if(method==='DELETE'&&r){if(r.id==='b'){r.active=false;return {archived:true};}rooms.splice(rooms.indexOf(r),1);return {archived:false};}
  if(method==='POST'&&r){r.active=true;return {ok:true};}
  if(method==='POST'&&url==='/api/kbm/rooms'){rooms.push({id:'c',name:body.name,active:true});return {id:'c'};}
  throw Error('Unexpected route '+method+' '+url);
 };
 $('kbmRoomForm').querySelector=()=>$('kbmRoomSave');
 $('kbmRoomForm').reset=()=>{$('kbmRoomName').value='';};
 $('kbmDay').value='2026-12-31';
 const context=vm.createContext({$,api,tab:'kbm',document:{createElement:()=>new El()},Option:class{constructor(text,value){this.textContent=text;this.value=value;}},
  URLSearchParams,show:(id,on)=>{$(id).hidden=!on;},say:(id,s)=>{$(id).textContent=s;},
  cell:(r,v)=>{const e=new El();e.textContent=v;r.append(e);return e;},confirm:()=>confirmed});
 const start=js.indexOf('// E-jurnal KBM:'),end=js.indexOf("window.addEventListener('pagehide'",start);
 vm.runInContext(js.slice(start,end),context);
 await vm.runInContext('kbmLoadConfig()',context);
 const button=(name,label)=>{
  const row=$('kbmRoomRows').children.find(r=>r.children[0].textContent===name);
  assert(row,'No room '+name);const b=row.children[2].children[0].children.find(b=>b.textContent===label);assert(b,'No button '+label);return b;
 };
 const submit=()=>$('kbmRoomForm').onsubmit({preventDefault(){},currentTarget:$('kbmRoomForm')});
 await button('Ruang A','Edit').onclick();
 assert.equal($('kbmRoomName').value,'Ruang A');assert.equal($('kbmRoomSave').textContent,'Simpan perubahan');assert.equal($('kbmRoomCancel').hidden,false);
 $('kbmRoomName').value='Ruangan baru';await submit();
 assert.equal(rooms[0].name,'Ruangan baru');assert.equal($('kbmRoomSave').textContent,'Tambah ruang');assert.equal($('kbmRoomCancel').hidden,true);
 await button('Ruangan baru','Edit').onclick();$('kbmRoomCancel').onclick();assert.equal($('kbmRoomName').value,'');assert.equal($('kbmRoomCancel').hidden,true);
 confirmed=false;await button('Ruangan baru','Hapus').onclick();assert.equal(rooms.length,2);
 confirmed=true;await button('Ruangan baru','Hapus').onclick();assert.equal(rooms.length,1);
 await button('Ruang B','Hapus').onclick();assert.equal(rooms[0].active,false);
 assert(!$('kbmRoom').options.some(o=>o.value==='b'));await button('Ruang B','Aktifkan kembali').onclick();
 assert.equal(rooms[0].active,true);assert($('kbmRoom').options.some(o=>o.value==='b'));
 $('kbmRoomName').value='Ruang C';await submit();assert.equal(rooms[1].name,'Ruang C');
 assert(calls.some(c=>c.method==='PUT')&&calls.some(c=>c.method==='DELETE'));
});
