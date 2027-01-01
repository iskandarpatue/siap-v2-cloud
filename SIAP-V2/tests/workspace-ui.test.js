'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const read=name=>fs.readFileSync(path.join(__dirname,'../public',name),'utf8');
const js=read('app.js'),html=read('index.html'),css=read('workspace.css');
class El {
 constructor(){this.children=[];this.hidden=false;this.value='';this.textContent='';this.attrs={};this.listeners={};this.open=false;this.classes=new Set();this.classList={toggle:(c,v)=>{if(v)this.classes.add(c);else this.classes.delete(c)},contains:c=>this.classes.has(c)}}
 get options(){return this.children}
 append(...xs){this.children.push(...xs)}
 replaceChildren(...xs){this.children=xs}
 setAttribute(k,v){this.attrs[k]=v}
 removeAttribute(k){delete this.attrs[k]}
 addEventListener(k,fn){this.listeners[k]=fn}
 focus(){this.focused=true}
 scrollIntoView(){this.scrolled=true}
}
function dom(){const ids=new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(m=>m[1]));const els=new Map(),$=id=>{assert(ids.has(id),id);if(!els.has(id))els.set(id,new El());return els.get(id)};return {$,els};}
function Option(label,value){const el=new El();el.textContent=label;el.value=value;return el;}
function cell(tr,value){const el=new El();el.textContent=value??'—';tr.append(el);return el;}
test('Navigation preserves role-filtered groups, supports desktop collapse and mobile menu',()=>{
 const {$}=dom(),a=new El(),b=new El(),c=new El();
 a.hidden=false;b.hidden=true;c.hidden=true;
 const group1=new El(),group2=new El();group1.querySelectorAll=()=>[a,b];group2.querySelectorAll=()=>[c];
 const media={matches:false,addEventListener:(key,fn)=>media.change=fn};
 const ctx=vm.createContext({$,window:{matchMedia:()=>media},document:{querySelectorAll:s=>s==='[data-nav-group]'?[group1,group2]:[]},goto:()=>{},dashboard:async()=>{},globalMsg:()=>{}});
 vm.runInContext(js.slice(js.indexOf('// Workspace navigation:'),js.indexOf('let dashRequest=')),ctx);
 vm.runInContext('syncNavGroups()',ctx);assert.equal(group1.hidden,false);assert.equal(group2.hidden,true);
 assert.equal($('navToggle').attrs['aria-expanded'],'true');
 $('navToggle').onclick();assert.equal($('app').classList.contains('nav-collapsed'),true);assert.equal($('navToggle').attrs['aria-expanded'],'false');
 $('navToggle').onclick();assert.equal($('app').classList.contains('nav-collapsed'),false);
 media.change({matches:true});assert.equal($('app').classList.contains('nav-collapsed'),true);
 assert.equal([...html.matchAll(/data-tab="[^"]+"/g)].length,13);
 assert.match(css,/@media\(max-width:800px\)/);
 assert.match(html,/<link rel="stylesheet" href="\/workspace\.css\?v=20270101\.3">/);
});
test('Calendar uses authorized read-only API, displays actual statuses, drills into daily report and recap',async()=>{
 const {$}=dom(),requests=[],data={className:'X A',month:'2024-02',daysMode:'all',dates:[{day:'2024-02-01',counted:true},{day:'2024-02-02',counted:true},{day:'2024-02-03',counted:false}],rows:[{name:'Murid uji',nis:'001',active:true,cells:['H','U',null],totals:{H:1,S:0,I:0,A:0,U:1}}]};
 const api=async(url)=>{requests.push(url);return url.includes('class=')?data:{today:'2024-02-02',month:'2024-02',classes:['X A']}};
 let target,loads=0;
 const ctx=vm.createContext({$,Option,cell,URLSearchParams,Date,Intl,document:{createElement:()=>new El()},tab:'report',currentAccount:{role:'teacher',day:'2024-02-02',tabs:['report','recap']},api,show:(id,on)=>{$(id).hidden=!on},say:(id,v)=>{$(id).textContent=v},loadReport:async()=>{loads++;},renderReport:()=>{},globalMsg:x=>{throw Error(x)},goto:async t=>{target=t}});
 vm.runInContext(js.slice(js.indexOf('// Monthly calendar:'),js.indexOf('function toggleTimes()')),ctx);
 $('calendarPanel').open=true;
 await vm.runInContext('initCalendar()',ctx);
 assert.equal($('calendarClass').value,'X A');assert.equal($('calendarMonth').value,'2024-02');
 $('calendarDays').value='all';await $('calendarLoad').onclick();
 assert.equal($('calendarContent').hidden,false);
 const row=$('calendarRows').children[0];
 assert.deepEqual(row.children.slice(2,5).map(td=>td.children[0].textContent),['H','?','—']);
 const heads=$('calendarHead').children[0].children;
 assert.equal(heads[4].children.length,0,'future/excluded not clickable');
 await heads[2].children[0].onclick();assert.equal($('reportDay').value,'2024-02-01');assert.equal($('reportClass').value,'X A');assert.equal(loads,1);
 assert.equal($('reportDailyAnchor').focused,true);
 await $('calendarRecap').onclick();assert.equal(target,'recap');assert.equal($('recapStart').value,'2024-02-01');assert.equal($('recapEnd').value,'2024-02-02');assert.equal($('recapClass').value,'X A');assert.equal($('recapPreset').value,'custom');
 $('calendarMonth').onchange();assert.equal($('calendarContent').hidden,true);assert.equal($('calendarRows').children.length,0);
 assert(requests.every(r=>r.startsWith('/api/attendance-calendar?')));
});
