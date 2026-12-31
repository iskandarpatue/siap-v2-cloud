'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
// DOM/API contract test, with virtual time and mocked location. Not real camera/GPS.
test('Room challenge UI, no-location choice, one-shot code cleanup and month range',async()=>{
 const html=fs.readFileSync(path.join(__dirname,'../public/index.html'),'utf8'),js=fs.readFileSync(path.join(__dirname,'../public/app.js'),'utf8');
 const ids=new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(m=>m[1]));
 class El{
  constructor(){this.children=[];this.textContent='';this.value='';this.checked=false;this.hidden=false;this.disabled=false;this.open=false;this.classList={add(){}};}
  append(...x){this.children.push(...x);}replaceChildren(...x){this.children=x;}
  removeAttribute(k){delete this[k];}
  showModal(){this.open=true;}close(){this.open=false;this.onclose?.();}
  reset(){}
 }
 const els=new Map(),$=id=>{assert(ids.has(id),'Missing HTML id '+id);if(!els.has(id))els.set(id,new El());return els.get(id);};
 const requests=[],session={id:'session',teacher_name:'Guru Fiktif',subject:'Fisika',class_name:'X A',room_name:'Ruang X A'},token='SIAPKBM-CHECK-'+'a'.repeat(40);
 let locCalls=0,timer,allow=true;
 const api=async(url,method='GET',body)=>{
  requests.push({url,method,body:body?JSON.parse(JSON.stringify(body)):undefined});
  if(url==='/api/kbm/sessions/session/room-check')return {id:'check',code:token,qr:'data:image/png;base64,AA==',expires_at:'2027-01-04T00:13:00Z',remainingMs:180000};
  if(url==='/api/kbm/sessions/session/room-check/check')return {ok:true,needsReview:!body.location};
  if(url.startsWith('/api/kbm/sessions?'))return {day:'2027-01-04',now:'2027-01-04T00:10:00Z',configured:true,rows:[]};
  throw Error('Unexpected '+url);
 };
 $('kbmDay').value='2027-01-04';
 $('kbmEventForm').reset=()=>{for(const id of ['kbmConfirm','kbmNoLocation','kbmReviewFallback'])$(id).checked=false;$('kbmCode').value='';};
 const context=vm.createContext({$,api,tab:'kbm',currentAccount:{role:'piket',siteRole:'primary',day:'2027-01-04'},session,document:{createElement:()=>new El()},URLSearchParams,
 show:(id,on)=>{$(id).hidden=!on;},say:(id,s)=>{$(id).textContent=s;},confirm:()=>allow,
 setTimeout:f=>{timer=f;return 1;},clearTimeout:()=>{},navigator:{geolocation:{getCurrentPosition(ok){locCalls++;ok({coords:{latitude:0,longitude:0,accuracy:10}});}}}});
 vm.runInContext(js.slice(js.indexOf('// E-jurnal KBM:'),js.indexOf("window.addEventListener('pagehide',()=>{kbmEpoch++")),context);
 allow=false;await vm.runInContext('kbmIssueRoomCheck(session)',context);assert.equal(requests.length,0);
 allow=true;await vm.runInContext('kbmIssueRoomCheck(session)',context);assert.equal($('kbmRoomCheckCode').value,token);assert.equal($('kbmRoomCheckDialog').open,true);assert.equal(locCalls,0);
 timer();assert.equal($('kbmRoomCheckCode').value,'');assert.equal($('kbmRoomCheckImg').hidden,true);
 $('kbmRoomCheckClose').onclick();
 context.currentAccount.role='subject_teacher';
 vm.runInContext("kbmOpenEvent(session,'room','check')",context);
 $('kbmConfirm').checked=true;$('kbmNoLocation').checked=true;$('kbmCode').value=token;
 await $('kbmEventForm').onsubmit({preventDefault(){}});
 const sent=requests.find(r=>r.url.endsWith('/room-check/check'));
 assert(sent);assert.equal(sent.body.location,null);assert.equal(sent.body.requestReview,true);assert.equal(locCalls,0);
 vm.runInContext("kbmOpenEvent(session,'room','check')",context);
 $('kbmCode').value=token;
 await $('kbmEventForm').onsubmit({preventDefault(){}});
 assert.equal(locCalls,0);
 $('kbmConfirm').checked=true;
 await $('kbmEventForm').onsubmit({preventDefault(){}});
 assert.equal(locCalls,1);
 assert.equal(requests.filter(r=>r.url.endsWith('/room-check/check')).at(-1).body.location.accuracy,10);
 $('kbmDay').value='2028-02-10';$('kbmMonth').onclick();
 assert.equal($('kbmDay').value,'2028-02-01');assert.equal($('kbmTo').value,'2028-02-29');
});
