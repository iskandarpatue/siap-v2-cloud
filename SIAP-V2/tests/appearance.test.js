'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const publicDir=path.join(__dirname,'../public'),source=fs.readFileSync(path.join(publicDir,'appearance.js'),'utf8');
const css=fs.readFileSync(path.join(publicDir,'appearance.css'),'utf8'),html=fs.readFileSync(path.join(publicDir,'index.html'),'utf8');
const key='siap.appearance.v1';
const themeValues=['bahari','emerald','royal','gold','slate','midnight'],backgroundValues=['solid','aurora','waves','grid'];
class Node{
 constructor(value){this.value=value;this.checked=false;this.listeners={};this.textContent='';this.open=false;this.focused=false}
 addEventListener(name,fn){this.listeners[name]=fn}
 fire(name,props={}){this.listeners[name]?.({currentTarget:this,...props})}
 showModal(){this.open=true}
 close(){this.open=false;this.fire('close')}
 focus(){this.focused=true}
 closest(){return null}
}
function launch(stored=null,deny=false){
 const themes=themeValues.map(v=>new Node(v)),backgrounds=backgroundValues.map(v=>new Node(v));
 const ids=Object.fromEntries(['loginAppearance','appAppearance','appearanceDialog','appearanceStatus','appearanceDone','appearanceCloseTop','appearanceReset'].map(id=>[id,new Node()]));
 ids.appearanceDialog.querySelectorAll=selector=>selector.includes('siapTheme')?themes:backgrounds;
 const root={dataset:{}},listeners={},docListeners={},writes=[],storage=new Map(stored!==null?[[key,stored]]:[]);
 const window={localStorage:{getItem(k){assert.equal(k,key);if(deny)throw Error('blocked');return storage.get(k)??null},setItem(k,v){assert.equal(k,key);if(deny)throw Error('blocked');writes.push(JSON.parse(v));storage.set(k,v)}},addEventListener:(n,fn)=>listeners[n]=fn};
 const document={documentElement:root,readyState:'loading',getElementById:id=>ids[id]??null,addEventListener:(n,fn)=>docListeners[n]=fn};
 vm.runInNewContext(source,{window,document});
 docListeners.DOMContentLoaded();
 function pickTheme(value){const input=themes.find(t=>t.value===value);input.checked=true;input.fire('change')}
 function pickBg(value){const input=backgrounds.find(b=>b.value===value);input.checked=true;input.fire('change')}
 return {root,ids,themes,backgrounds,writes,storage,listeners,pickTheme,pickBg};
}
test('Appearance menu on both login and dashboard: all 24 combinations persist and reset safely',()=>{
 const env=launch();
 assert.deepEqual(env.root.dataset,{siapTheme:'bahari',siapBackground:'aurora'});
 env.ids.loginAppearance.fire('click');assert.equal(env.ids.appearanceDialog.open,true);
 for(const theme of themeValues)for(const background of backgroundValues){
  env.pickTheme(theme);env.pickBg(background);
  assert.equal(env.root.dataset.siapTheme,theme);assert.equal(env.root.dataset.siapBackground,background);
  assert.deepEqual(JSON.parse(env.storage.get(key)),{theme,background});
  assert.deepEqual(env.themes.filter(t=>t.checked).map(t=>t.value),[theme]);
  assert.deepEqual(env.backgrounds.filter(b=>b.checked).map(b=>b.value),[background]);
  const reload=launch(env.storage.get(key));assert.deepEqual(reload.root.dataset,{siapTheme:theme,siapBackground:background});
 }
 env.ids.appearanceDone.fire('click');assert.equal(env.ids.appearanceDialog.open,false);assert.equal(env.ids.loginAppearance.focused,true);
 env.ids.appAppearance.fire('click');assert.equal(env.ids.appearanceDialog.open,true);
 env.ids.appearanceReset.fire('click');assert.deepEqual(JSON.parse(env.storage.get(key)),{theme:'bahari',background:'aurora'});
 env.ids.appearanceCloseTop.fire('click');assert.equal(env.ids.appAppearance.focused,true);
});
test('Invalid or blocked storage and cross-tab changes fail safely without extra data or requests',()=>{
 let env=launch('{"theme":"<script>","background":"unknown","password":"discard"}');
 assert.deepEqual(env.root.dataset,{siapTheme:'bahari',siapBackground:'aurora'});
 env.pickTheme('royal');assert.deepEqual(Object.keys(JSON.parse(env.storage.get(key))).sort(),['background','theme']);
 env.storage.set(key,JSON.stringify({theme:'midnight',background:'grid'}));env.listeners.storage({key});
 assert.deepEqual(env.root.dataset,{siapTheme:'midnight',siapBackground:'grid'});
 env=launch('invalid json');assert.equal(env.root.dataset.siapTheme,'bahari');
 env=launch(null,true);env.pickTheme('emerald');env.pickBg('waves');
 assert.deepEqual(env.root.dataset,{siapTheme:'emerald',siapBackground:'waves'});assert.match(env.ids.appearanceStatus.textContent,/tidak mengizinkan penyimpanan/);
 assert.equal(env.writes.length,0);
 assert.doesNotMatch(source,/\b(?:fetch|XMLHttpRequest|sendBeacon|innerHTML|eval)\b/);
});
function vars(block){return Object.fromEntries([...block.matchAll(/--([\w-]+):\s*(#[a-f0-9]{6})\b/gi)].map(m=>[m[1],m[2]]))}
function luminance(hex){return [0.2126,0.7152,0.0722].reduce((sum,w,i)=>{const c=parseInt(hex.slice(1+i*2,3+i*2),16)/255;return sum+w*(c<=0.04045?c/12.92:((c+0.055)/1.055)**2.4)},0)}
function ratio(a,b){const x=luminance(a),y=luminance(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05)}
test('Six palette definitions, four background options, print isolation and basic contrast',()=>{
 const defaults=vars(css.match(/:root\s*\{([^}]+)\}/)[1]);
 for(const theme of themeValues){
  const values=theme==='bahari'?defaults:{...defaults,...vars(css.match(new RegExp(':root\\[data-siap-theme="'+theme+'"\\]\\s*\\{([^}]+)\\}'))[1])};
  for(const [a,b] of [['text','surface'],['text','surface-alt'],['muted','surface'],['muted','surface-alt'],['head','surface'],['nav-text','surface'],['secondary-text','secondary'],['warning-text','surface'],['green-text','surface'],['red-text','surface'],['text','input']]){
   assert(ratio(values[a],values[b])>=4.5,theme+' '+a+'/'+b+' '+ratio(values[a],values[b]));
  }
  assert(ratio('#ffffff',values.blue)>=4.5,theme+' button contrast');
  assert(ratio('#e2ebf2',values['header-end'])>=4.5,theme+' header contrast');
  assert(html.includes('name="siapTheme" value="'+theme+'"'));
 }
 for(const background of backgroundValues){assert(html.includes('name="siapBackground" value="'+background+'"'));assert(css.includes('data-siap-background="'+background+'"'))}
 for(const id of ['loginAppearance','appAppearance','appearanceDone','appearanceCloseTop','appearanceReset','appearanceStatus','appearanceDialog'])assert.equal([...html.matchAll(new RegExp('id="'+id+'"','g'))].length,1,id);
 assert.match(html,/<link rel="stylesheet" href="\/appearance\.css\?v=20270101\.3">/);
 assert.match(html,/<script src="\/appearance\.js\?v=20270101\.3"><\/script>/);
 assert.match(css,/^\s*\/\*[^]*?\*\/\s*@media screen\s*\{/);
 assert.match(css,/@media print\s*\{\s*#appearanceDialog,\.appearance-trigger\s*\{display:none!important\}/);
});
test('Every theme defines a distinct, high-contrast full-height sidebar palette',()=>{
 const defaults=vars(css.match(/:root\s*\{([^}]+)\}/)[1]);
 const colors=new Set();
 for(const theme of themeValues){
  const vals=theme==='bahari'?defaults:{...defaults,...vars(css.match(new RegExp(':root\\[data-siap-theme="'+theme+'"\\]\\s*\\{([^}]+)\\}'))[1])};
  colors.add(vals['sidebar-start']);
  for(const k of ['sidebar-start','sidebar-end','sidebar-active']){
   assert(vals[k],theme+' missing '+k);
   assert(ratio('#ffffff',vals[k])>=4.5,theme+' '+k+' contrast '+ratio('#ffffff',vals[k]));
  }
  for(const k of ['sidebar-start','sidebar-end'])assert(ratio('#e6eef7',vals[k])>=4.5);
 }
 assert.equal(colors.size,6);
 assert.match(css,/#app nav\s*\{background:linear-gradient\(165deg,var\(--sidebar-start\),var\(--sidebar-end\)\)/);
 assert.match(css,/#app nav button\.selected,#app nav button\.selected:hover\s*\{background:var\(--sidebar-active\);color:#fff/);
});
test('School logo and matching versioned assets exist; MFA inputs remain required',()=>{
 const image=fs.readFileSync(path.join(publicDir,'logo-sekolah.png'));
 assert.equal(require('node:crypto').createHash('sha256').update(image).digest('hex'),'26d8d4367ed9ccf2b5ea7ee9b56732f979c5b7feabcb415ef62d5b3c12c09258');
 for(const asset of ['style.css','appearance.css','workspace.css','appearance.js','app.js','logo-sekolah.png']){
  assert(html.includes('/'+asset+'?v=20270101.3'),asset);
  assert(fs.existsSync(path.join(publicDir,asset)));
 }
 assert.match(html,/<img class="school-logo"[^>]*alt="Logo SMAN 1 Batudaa Pantai"/);
 assert.match(html,/<input id="password"[^>]*type="password"[^>]*required/);
 assert.match(html,/<input id="otp"[^>]*autocomplete="one-time-code"[^>]*required/);
 assert.match(html,/<button id="openActivation"/);
 const workspace=fs.readFileSync(path.join(publicDir,'workspace.css'),'utf8');
 assert.match(workspace,/#app \.layout > nav\s*\{[^}]+height:calc\(100dvh - 80px\)[^}]+background:linear-gradient\(165deg,var\(--sidebar-start\),var\(--sidebar-end\)\)/);
 assert.match(workspace,/#app nav button\[data-tab\]\.selected,#app nav button\[data-tab\]\.selected:hover\s*\{background:var\(--sidebar-active\);color:#fff/);
 assert.match(workspace,/#metrics \.dashboard-stat\s*\{[^}]+background:linear-gradient\(135deg,var\(--tile\),var\(--tile-end\)\)/);
});
test('SIAP favicon has local browser assets at useful sizes and independent screen-only credit',()=>{
 const png=fs.readFileSync(path.join(publicDir,'favicon.png'));
 assert.equal(png.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
 assert.equal(png.readUInt32BE(16),32);assert.equal(png.readUInt32BE(20),32);
 const ico=fs.readFileSync(path.join(publicDir,'favicon.ico'));
 assert.equal(ico.readUInt16LE(0),0);assert.equal(ico.readUInt16LE(2),1);
 const count=ico.readUInt16LE(4),sizes=[];
 for(let i=0;i<count;i++){const at=6+i*16;assert.equal(ico[at],ico[at+1]);sizes.push(ico[at]);const len=ico.readUInt32LE(at+8),offset=ico.readUInt32LE(at+12);assert(len>0&&offset+len<=ico.length)}
 assert.deepEqual(sizes.sort((a,b)=>a-b),[16,32,48,64]);
 assert.match(html,/<link rel="icon" href="\/favicon\.ico\?v=20270101\.3" type="image\/x-icon">/);
 assert.match(html,/<link rel="icon" href="\/favicon\.png\?v=20270101\.3" type="image\/png" sizes="32x32">/);
 assert.equal([...html.matchAll(/By\. Pk Guru Iskandar - Tim IT SMANBATPAN/g)].length,1);
 assert.match(html,/<footer id="siteCredit" class="site-credit no-print"><span>By\. Pk Guru Iskandar - Tim IT SMANBATPAN<\/span><\/footer>\s*<\/body>/);
 const workspace=fs.readFileSync(path.join(publicDir,'workspace.css'),'utf8');
 assert.match(workspace,/#siteCredit\s*\{[^}]*justify-content:flex-end[^}]*font-size:11px/);
 assert.match(workspace,/@media print\s*\{\s*#siteCredit\s*\{display:none!important\}/);
 assert.doesNotMatch(workspace,/#siteCredit\s*\{[^}]*position:\s*(?:fixed|absolute)/);
});
