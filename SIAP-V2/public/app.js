'use strict';
const $=id=>document.getElementById(id);let students=[], mode='arrival',scanner=null,scanning=false,starting=false, busy=false, lastCode='', lastAt=0,tab='dashboard';let classes=[],selected=new Set();
const show=(id,on)=>{$(id).hidden=!on};const say=(id,s)=>{$(id).textContent=s};
let sessionDeadline=0,sessionTimer=null;
function checkSessionDeadline(){if(sessionDeadline&&Date.now()>=sessionDeadline&&currentAccount){location.reload();}}
function updateSessionDeadline(r){
 const raw=r.headers.get('X-SIAP-Session-Remaining');if(raw===null)return;
 const seconds=Number(raw);if(!Number.isFinite(seconds)||seconds<0)return;
 sessionDeadline=Date.now()+seconds*1000;clearTimeout(sessionTimer);
 sessionTimer=setTimeout(checkSessionDeadline,Math.max(0,seconds*1000));
}
document.addEventListener('visibilitychange',checkSessionDeadline);
window.addEventListener('focus',checkSessionDeadline);
async function api(url,method='GET',body){
 const r=await fetch(url,{method,headers:body===undefined?{}:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
 if(r.status===401&&currentAccount&&url!=='/api/login'){location.reload();throw Error('Sesi telah berakhir.');}
 updateSessionDeadline(r);
 let b;try{b=await r.json();}catch{throw Error('Server tidak merespons dengan data yang diharapkan ('+r.status+').');}
 if(!r.ok)throw Error(b.message||'Permintaan gagal');return b;
}
function cell(row,value){const td=document.createElement('td');td.textContent=value??'—';row.append(td);return td;}
function button(label,fn){const b=document.createElement('button');b.type='button';b.textContent=label;b.onclick=()=>Promise.resolve().then(fn).catch(e=>{say('studentMsg',e.message)});return b;}
function globalMsg(s){say('global',s);show('global',!!s);}
let currentAccount=null;const roleLabel={admin:'Administrator',principal:'Kepala sekolah',teacher:'Wali kelas',attendance:'Petugas presensi',subject_teacher:'Guru mata pelajaran',piket:'Piket pembelajaran',library:'Petugas perpustakaan'};
// Deployment labels are derived from server configuration, not hostname or client storage.
function deploymentLabels(info){
 if(info?.siteRole==='standby')return {title:'V2 Recovery',login:'SIAP V2 Recovery · Standby (baca saja)',notice:'SIAP V2 RECOVERY · STANDBY (baca saja) · Snapshot cadangan, bukan data terkini. Jangan catat presensi di sini.',role:'RECOVERY · STANDBY'};
 if(info?.siteRole==='primary'&&info.mode==='production'&&info.edition==='production')return {title:'V2 Production Edition',login:'V2 Production Edition · Sistem utama',notice:'Sistem utama · Gunakan data sekolah yang sah; jaga kerahasiaan akun dan data.',role:'UTAMA · PRODUKSI'};
 if(info?.siteRole==='primary'&&(info.mode==='acceptance'||info.stage==='acceptance'))return {title:'V2 · Uji penerimaan',login:'V2 · Uji penerimaan — data fiktif saja',notice:'SIAP V2 · Sistem utama · Uji penerimaan hanya dengan data fiktif. Jangan masukkan data asli.',role:'UTAMA · UJI'};
 return {title:'V2',login:'Status sistem belum terverifikasi — jangan masukkan data asli.',notice:'Status sistem belum terverifikasi — jangan masukkan data asli.',role:'BELUM TERVERIFIKASI'};
}
async function loadDeploymentInfo(){
 try{const info=await api('/api/health');say('loginEdition',deploymentLabels(info.ok&&info.database==='ready'?info:null).login);}
 catch{say('loginEdition',deploymentLabels(null).login);}
}
async function enter(){const me=await api('/api/me');currentAccount=me;clearActivation();show('login',false);show('app',true);const labels=deploymentLabels(me);say('appEdition',labels.title);show('demo',true);say('demo',labels.notice);say('siteRole',labels.role);const resetDate=Date.parse(me.mfa_reset_at||'');const resetRecent=Number.isFinite(resetDate)&&Math.abs(Date.now()-resetDate)<7*86400000;show('mfaRecoveryNotice',resetRecent);say('mfaRecoveryNotice',resetRecent?'MFA akun ini diatur ulang pada '+new Date(resetDate).toLocaleString('id-ID',{timeZone:'Asia/Makassar'})+' WITA. Jika tidak meminta perubahan ini, segera hubungi pengelola.':'');say('currentUser',me.name+' · '+roleLabel[me.role]+(me.class_name?' · '+me.class_name:''));document.querySelectorAll('[data-tab],[data-jump]').forEach(b=>b.hidden=!me.tabs.includes(b.dataset.tab||b.dataset.jump));syncNavGroups();show('auditDetails',me.role==='admin');show('passwordNotice',me.must_change);$('reportDay').value=me.day;await goto(me.tabs[0]);}
function setLoginPasswordVisibility(visible){
 $('password').type=visible?'text':'password';$('loginShowSecret').textContent=visible?'Sembunyikan':'Tampilkan';$('loginShowSecret').setAttribute('aria-pressed',String(visible));$('loginShowSecret').setAttribute('aria-label',visible?'Sembunyikan password':'Tampilkan password');
}
$('loginShowSecret').onclick=()=>setLoginPasswordVisibility($('password').type==='password');
document.addEventListener('visibilitychange',()=>{if(document.hidden)setLoginPasswordVisibility(false);});
window.addEventListener('pagehide',()=>{$('password').value='';$('otp').value='';setLoginPasswordVisibility(false);});
$('loginForm').onsubmit=async e=>{e.preventDefault();setLoginPasswordVisibility(false);$('loginButton').disabled=true;say('loginMsg','');try{await api('/api/login','POST',{user:$('user').value,password:$('password').value,otp:$('otp').value});await enter();}catch(e){say('loginMsg',e.message);}finally{$('password').value='';$('otp').value='';setLoginPasswordVisibility(false);$('loginButton').disabled=false;}};
$('logout').onclick=async()=>{clearAccountSecrets();try{await kbmClose();await stopCamera();libEpoch++;await libStop();clearLibMember();$('libLabelDialog').close();await api('/api/logout','POST',{});$('cardDialog').close();$('correctionDialog').close();show('app',false);show('login',true);location.reload();}catch(e){globalMsg(e.message);}};
async function goto(t){if(!currentAccount?.tabs.includes(t))return;if(tab==='accounts'&&t!=='accounts')clearAccountSecrets();if(tab==='library'&&t!=='library'){libEpoch++;await libStop();clearLibMember();$('libLabelDialog').close();}if(tab==='scan'&&t!=='scan')await stopCamera();if(tab==='kbm'&&t!=='kbm')await kbmClose();if(tab==='report'&&t!=='report'){calendarInvalidate();$('calendarPanel').open=false;}tab=t;for(const id of ['dashboard','students','scan','report','classes','settings','schedule','recap','library','accounts','backup','password','kbm'])show(id==='password'?'passwordPanel':id,id===t);document.querySelectorAll('nav button[data-tab]').forEach(b=>{const current=b.dataset.tab===t;b.classList.toggle('selected',current);if(current)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current');});if(workspaceMobile.matches)setNavCollapsed(true);globalMsg('');try{if(t==='dashboard')await dashboard();if(t==='students')await loadStudents();if(t==='classes')await loadClasses();if(t==='settings')await loadSettings();if(t==='report')await loadReport();if(t==='schedule')await loadRules();if(t==='recap')await initRecap();if(t==='library'){await libRefresh();await libNavigate('catalog');}if(t==='scan')$('scanCode').focus();if(t==='accounts'){await loadAccounts();await loadSecurityAudit();}if(t==='password')$('passwordForm').reset();if(t==='backup')await refreshBackupV1();if(t==='kbm')await kbmEnter();}catch(e){globalMsg(e.message);}}
// Workspace navigation: preserve server-provided role tabs; collapse labels, not permissions.
const workspaceMobile=window.matchMedia('(max-width: 800px)');
function syncNavGroups(){document.querySelectorAll('[data-nav-group]').forEach(g=>g.hidden=![...g.querySelectorAll('[data-tab]')].some(b=>!b.hidden));}
function setNavCollapsed(value){$('app').classList.toggle('nav-collapsed',value);$('navToggle').setAttribute('aria-expanded',String(!value));$('navToggle').setAttribute('aria-label',value?'Buka menu navigasi':'Ringkas menu navigasi');}
setNavCollapsed(workspaceMobile.matches);
workspaceMobile.addEventListener('change',e=>setNavCollapsed(e.matches));
$('navToggle').onclick=()=>setNavCollapsed(!$('app').classList.contains('nav-collapsed'));
document.querySelectorAll('[data-tab],[data-jump]').forEach(b=>b.onclick=()=>goto(b.dataset.tab||b.dataset.jump));
$('dashRefresh').onclick=()=>dashboard().catch(e=>globalMsg(e.message));
let dashRequest=0;
async function dashboard(){
 const request=++dashRequest;
 const {day,rows}=await api('/api/report');if(request!==dashRequest||tab!=='dashboard')return;
 say('dashDay',new Date(day+'T00:00:00+08:00').toLocaleDateString('id-ID',{timeZone:'Asia/Makassar',weekday:'long',day:'numeric',month:'long',year:'numeric'})+' · WITA');
 const active=rows.filter(r=>r.active);
 const metrics=[['Murid aktif',active.length,'◎','blue'],['Sudah datang',active.filter(r=>r.arrival).length,'↘','green'],['Sudah pulang',active.filter(r=>r.departure).length,'↗','violet'],['Tepat waktu',active.filter(r=>r.arrival_status==='Tepat waktu').length,'✓','green'],['Terlambat',active.filter(r=>r.arrival_status==='Terlambat').length,'◷','amber'],['Pulang awal',active.filter(r=>r.departure_status==='Pulang awal').length,'◴','amber'],['Izin',active.filter(r=>r.arrival_status==='Izin').length,'I','violet'],['Sakit',active.filter(r=>r.arrival_status==='Sakit').length,'S','blue'],['Alpa',active.filter(r=>r.arrival_status==='Alpa').length,'A','red'],['Belum tercatat',active.filter(r=>r.arrival_status==='Belum tercatat').length,'?','neutral']];
 $('metrics').replaceChildren();
 for(const [label,value,icon,tone] of metrics){const card=document.createElement('div');card.className='metric dashboard-stat tone-'+tone;const top=document.createElement('div');top.className='stat-top';const title=document.createElement('span');title.textContent=label;const symbol=document.createElement('span');symbol.className='stat-symbol';symbol.textContent=icon;symbol.setAttribute('aria-hidden','true');top.append(title,symbol);const number=document.createElement('b');number.textContent=value;card.append(top,number);$('metrics').append(card);}
}
async function loadStudents(){say('studentDeleteMsg','');classes=await api('/api/classes');students=await api('/api/students');selected.clear();options();renderStudents();}
function visibleStudents(){const q=$('search').value.trim().toLowerCase(),c=$('classFilter').value;return students.filter(s=>(!c||s.class===c)&&[s.name,s.nis,s.class].join(' ').toLowerCase().includes(q));}
function selectedVisibleStudents(){return visibleStudents().filter(s=>selected.has(s.id));}
const pendingStudentDeletes=new Set();
let bulkDeleting=false,bulkPrinting=false,bulkDeleteTargets=[];
function canDeleteStudents(){return currentAccount?.role==='admin'&&currentAccount.siteRole==='primary';}
async function deleteStudent(s){
 if(!canDeleteStudents()||bulkDeleting||bulkPrinting||pendingStudentDeletes.has(s.id))return;
 if(!confirm('Hapus permanen '+s.name+' (NIS '+s.nis+')?\nKartu QR tidak berlaku lagi. Data dengan riwayat presensi atau perpustakaan tidak dapat dihapus.'))return;
 pendingStudentDeletes.add(s.id);renderStudents();say('studentDeleteMsg','Menghapus data…');
 try{
  await api('/api/students/'+s.id,'DELETE',{});
  if(String($('sid').value)===String(s.id))clearForm();
  students=students.filter(row=>row.id!==s.id);selected.delete(s.id);options();
  say('studentDeleteMsg','Data murid berhasil dihapus.');
 }catch(e){say('studentDeleteMsg',e.message);alert(e.message);}
 finally{pendingStudentDeletes.delete(s.id);renderStudents();}
}
function renderStudents(){
 $('studentRows').replaceChildren();const visible=visibleStudents();updateSelection();
 if(!visible.length){const row=document.createElement('tr');const td=cell(row,'Tidak ada murid yang cocok dengan filter.');td.colSpan=6;td.className='muted';$('studentRows').append(row);return;}
 for(const s of visible){
  const r=document.createElement('tr'),td=cell(r,''),cb=document.createElement('input');
  cb.type='checkbox';cb.className='check';cb.checked=selected.has(s.id);cb.disabled=bulkDeleting;cb.setAttribute('aria-label','Pilih '+s.name);
  cb.onchange=()=>{if(cb.checked)selected.add(s.id);else selected.delete(s.id);updateSelection();};td.append(cb);
  cell(r,s.nis);cell(r,s.name);cell(r,s.class);cell(r,s.active?'Aktif':'Tidak aktif');const a=cell(r,'');
  a.append(button('Edit',()=>editStudent(s)),button('Kartu',()=>openCard(s.id)),button('Ganti QR',async()=>{if(confirm('QR lama tidak akan berlaku. Buat QR pengganti?')){await api('/api/students/'+s.id+'/rotate','POST',{});say('studentMsg','QR baru dibuat. Cetak kartu pengganti.');}}));
  if(canDeleteStudents()){
   const del=button('Hapus',()=>deleteStudent(s));del.className='danger';del.disabled=bulkDeleting||bulkPrinting||pendingStudentDeletes.has(s.id);del.setAttribute('aria-label','Hapus '+s.name);a.append(del);
  }
  $('studentRows').append(r);
 }
}
function updateSelection(){
 const visible=visibleStudents(),n=visible.filter(x=>selected.has(x.id)).length,hidden=selected.size-n,all=$('selectAll');
 all.checked=visible.length>0&&n===visible.length;all.indeterminate=n>0&&n<visible.length;
 all.disabled=bulkDeleting||!visible.length;$('selectVisible').disabled=bulkDeleting||!visible.length;
 $('clearSelected').disabled=bulkDeleting||!selected.size;
 $('bulkPrint').disabled=bulkDeleting||bulkPrinting||pendingStudentDeletes.size>0||selected.size<1||selected.size>100;
 const del=$('bulkDelete');del.hidden=!canDeleteStudents();del.disabled=!canDeleteStudents()||bulkDeleting||bulkPrinting||pendingStudentDeletes.size>0||n<1||n>100;del.textContent='Hapus terpilih ('+n+')';
 say('studentVisibleCount',visible.length+' dari '+students.length+' murid ditampilkan');
 say('selectionCount',selected.size+' murid dipilih · '+n+' tampil'+(hidden?' · '+hidden+' di luar filter':'')+'. Maks. 100 per proses.'+(n>100?' Kurangi pilihan untuk menghapus.':'')+(selected.size>100?' Kurangi pilihan untuk mencetak.':''));
}
$('selectVisible').onclick=()=>{if(bulkDeleting)return;for(const s of visibleStudents())selected.add(s.id);renderStudents();};
$('clearSelected').onclick=()=>{if(bulkDeleting)return;selected.clear();renderStudents();};
$('search').oninput=renderStudents;
function openBulkDelete(){
 if(!canDeleteStudents()||bulkDeleting||bulkPrinting||pendingStudentDeletes.size)return;
 const rows=selectedVisibleStudents();
 if(!rows.length||rows.length>100)return;
 bulkDeleteTargets=rows.map(s=>({id:s.id,nis:s.nis,name:s.name,class:s.class}));
 say('bulkDeleteSummary',rows.length+' murid yang dicentang dan tampil akan dihapus permanen.'+(selected.size>rows.length?' '+(selected.size-rows.length)+' pilihan di luar filter tidak ikut dihapus.':''));
 $('bulkDeleteList').replaceChildren();
 for(const s of bulkDeleteTargets){const li=document.createElement('li');li.textContent=s.name+' · NIS '+s.nis+' · '+s.class;$('bulkDeleteList').append(li);}
 $('bulkDeleteWord').value='';$('bulkDeleteWord').disabled=false;$('bulkDeleteConfirm').disabled=true;$('bulkDeleteCancel').disabled=false;say('bulkDeleteDialogMsg','');
 $('bulkDeleteDialog').showModal();$('bulkDeleteWord').focus();
}
$('bulkDelete').onclick=openBulkDelete;
$('bulkDeleteWord').oninput=()=>{$('bulkDeleteConfirm').disabled=bulkDeleting||$('bulkDeleteWord').value.toUpperCase()!=='HAPUS';};
$('bulkDeleteCancel').onclick=()=>{if(!bulkDeleting)$('bulkDeleteDialog').close();};
$('bulkDeleteDialog').addEventListener('cancel',e=>{if(bulkDeleting)e.preventDefault();});
$('bulkDeleteDialog').addEventListener('close',()=>{if(!bulkDeleting){bulkDeleteTargets=[];$('bulkDeleteWord').value='';$('bulkDeleteList').replaceChildren();}});
$('bulkDeleteForm').onsubmit=async e=>{
 e.preventDefault();
 if(!canDeleteStudents()||bulkDeleting||pendingStudentDeletes.size||bulkPrinting||!$('bulkDeleteDialog').open||$('bulkDeleteWord').value.toUpperCase()!=='HAPUS'||!bulkDeleteTargets.length||bulkDeleteTargets.length>100)return;
 const targets=bulkDeleteTargets.map(s=>({...s})),ids=new Set(targets.map(s=>s.id));
 bulkDeleting=true;$('bulkDeleteConfirm').disabled=true;$('bulkDeleteCancel').disabled=true;$('bulkDeleteWord').disabled=true;
 say('bulkDeleteDialogMsg','Memproses penghapusan…');renderStudents();
 try{
  const result=await api('/api/students/bulk-delete','POST',{rows:targets,confirm:'HAPUS'});
  if(!result.ok||result.count!==ids.size||!Array.isArray(result.deleted)||result.deleted.length!==ids.size||new Set(result.deleted).size!==ids.size||result.deleted.some(id=>!ids.has(id)))throw Error('Respons penghapusan tidak sesuai. Muat ulang daftar sebelum mencoba kembali.');
  if(targets.some(s=>String(s.id)===String($('sid').value)))clearForm();
  students=students.filter(s=>!ids.has(s.id));for(const id of ids)selected.delete(id);options();
  say('studentDeleteMsg',ids.size+' murid berhasil dihapus. Kartu QR lama tidak berlaku.');
 }catch(e){say('studentDeleteMsg',e.message+'\nPeriksa daftar sebelum mengulangi penghapusan.');}
 finally{
  bulkDeleting=false;bulkDeleteTargets=[];$('bulkDeleteDialog').close();$('bulkDeleteWord').disabled=false;$('bulkDeleteCancel').disabled=false;
  renderStudents();$('studentDeleteMsg').focus();
 }
};
function editStudent(s){$('studentPhoto').value='';$('removePhoto').checked=false;for(const k of ['name','nis','nisn','class'])$(k).value=s[k];$('sid').value=s.id;$('active').value=String(!!s.active);$('name').focus();}
function clearForm(){$('studentForm').reset();$('sid').value='';$('active').value='true';}
$('reset').onclick=()=>{clearForm();say('studentMsg','');};
$('studentForm').onsubmit=async e=>{e.preventDefault();const id=$('sid').value,b={name:$('name').value,nis:$('nis').value,nisn:$('nisn').value,class:$('class').value,active:$('active').value==='true'};try{if($('studentPhoto').files[0])b.photo=await resizedImage($('studentPhoto').files[0],360);else if($('removePhoto').checked)b.photo='';await api('/api/students'+(id?'/'+id:''),id?'PUT':'POST',b);clearForm();say('studentMsg','Data berhasil disimpan.');await loadStudents();}catch(e){say('studentMsg',e.message);}};
function fillCard(s){const st=s.settings||{};putImage('cardPhoto',s.photo,'PAS FOTO 3×4');putImage('cardLogo1',st.logo1,'LOGO');putImage('cardLogo2',st.logo2,'LOGO');putImage('cardSign1',st.sign1,'________________');putImage('cardSign2',st.sign2,'________________');say('cardHeadName',st.headName||'');say('cardLibraryName',st.libraryName||'');say('cardHeadNip',st.headNip?'NIP. '+st.headNip:'');say('cardLibraryNip',st.libraryNip?'NIP. '+st.libraryNip:'');say('cardName','Nama: '+s.name);say('cardNis','NIS: '+s.nis);say('cardNisn',s.nisn?'NISN: '+s.nisn:'');say('cardClass','Kelas: '+s.class);$('testCode').value=s.token;for(const el of [$('frontQr'),$('backQr')]){if(s.qr){el.src=s.qr;el.hidden=false;}else{el.removeAttribute('src');el.hidden=true;}}}
let cardSnapshots=[];
function snapshotCard(s){fillCard(s);const copies=[...$('printArea').children].map(el=>{const clone=el.cloneNode(true);clone.removeAttribute('id');clone.querySelectorAll('[id]').forEach(x=>x.removeAttribute('id'));return clone;});return copies;}
function layoutCards(){const area=$('bulkArea'),layout=$('cardLayout').value,cap=layout==='pair'?5:10;area.replaceChildren();for(let start=0;start<cardSnapshots.length;start+=cap){const sheet=document.createElement('section');sheet.className='card-sheet';const batch=cardSnapshots.slice(start,start+cap);for(const pair of batch){for(const el of layout==='pair'?pair:layout==='front'?[pair[0]]:[pair[1]])sheet.append(el.cloneNode(true));}area.append(sheet);}say('cardPageCount',cardSnapshots.length+' murid · '+Math.ceil(cardSnapshots.length/cap)+' lembar A4 · maks. '+cap+' murid per lembar.');}
async function openCard(id){const s=await api('/api/students/'+id+'/card');cardSnapshots=[snapshotCard(s)];$('cardLayout').value='pair';layoutCards();show('printArea',false);show('bulkArea',true);show('codeArea',true);$('print').disabled=!s.qr;say('cardWarning',s.qr?'Periksa identitas dan aset kartu sebelum mencetak.':'QR belum tersedia. Jalankan npm install.');$('cardDialog').showModal();}
$('cardLayout').onchange=layoutCards;
function clearCardPrint(){document.body.classList.remove('print-cards');$('cardPrintRoot').replaceChildren();}
window.addEventListener('afterprint',clearCardPrint);
$('print').onclick=async()=>{const btn=$('print');btn.disabled=true;try{const root=$('cardPrintRoot');root.replaceChildren(...[...$('bulkArea').children].map(el=>el.cloneNode(true)));await Promise.all([...root.querySelectorAll('img')].map(img=>img.decode()));document.body.classList.add('print-cards');window.print();}catch(e){clearCardPrint();say('cardWarning','Gagal menyiapkan gambar kartu. Buka kembali pratinjau.');}finally{btn.disabled=false;}};$('closeCard').onclick=()=>$('cardDialog').close();$('copyCode').onclick=async()=>{try{await navigator.clipboard.writeText($('testCode').value);say('cardWarning','Kode uji disalin. Jangan bagikan.');}catch{$('testCode').select();say('cardWarning','Tekan Ctrl+C untuk menyalin kode uji.');}};
function setMode(m){mode=m;lastCode='';lastAt=0;for(const id of ['arrival','departure'])$(id).classList.toggle('selected',id===m);say('modeText','Mode aktif: '+(m==='arrival'?'DATANG':'PULANG'));say('scanResult','Siap menerima kartu.');$('scanResult').className='result';$('scanCode').focus();}
$('arrival').onclick=()=>setMode('arrival');$('departure').onclick=()=>setMode('departure');
function result(text,cl){say('scanResult',text);$('scanResult').className='result '+cl;}
async function submitScan(code,fromCamera=false){code=code.trim();if(!code||busy)return;if(fromCamera&&code===lastCode&&Date.now()-lastAt<4000)return;lastCode=code;lastAt=Date.now();busy=true;const submittedMode=mode;$('arrival').disabled=true;$('departure').disabled=true;try{const r=await api('/api/scan','POST',{mode:submittedMode,code});result(r.message+'\n'+r.student.name+' · '+r.student.class+'\n'+r.time+' WITA'+(r.classification?'\n'+r.classification:''),r.status==='saved'?'good':'warn');}catch(e){result(e.message,'bad');}finally{busy=false;$('arrival').disabled=false;$('departure').disabled=false;$('scanCode').value='';if(!fromCamera&&tab==='scan')$('scanCode').focus();}}
$('scanForm').onsubmit=e=>{e.preventDefault();submitScan($('scanCode').value);};
$('startCam').onclick=async()=>{if(scanning||starting)return;if(typeof Html5Qrcode==='undefined'){result('Pustaka kamera belum terpasang. Jalankan npm install.','bad');return;}starting=true;$('startCam').disabled=true;try{scanner=new Html5Qrcode('reader',{formatsToSupport:[Html5QrcodeSupportedFormats.QR_CODE],verbose:false});await scanner.start({facingMode:'environment'},{fps:10,qrbox:{width:220,height:220}},s=>submitScan(s,true),()=>{});scanning=true;if(tab!=='scan'||$('app').hidden)await stopCamera();}catch(e){result('Kamera gagal dibuka. Periksa izin kamera, HTTPS/localhost, atau gunakan scanner USB.','bad');scanner=null;}finally{starting=false;$('startCam').disabled=false;}};
async function stopCamera(){if(scanner&&scanning){try{await scanner.stop();scanner.clear();}catch(e){console.warn(e);}finally{scanner=null;scanning=false;}}}
$('stopCam').onclick=stopCamera;
let reportData=null,correctionTarget=null,reportRequest=0;
async function loadRules(){const r=await api('/api/attendance-rules');$('ruleDay').min=r.day;$('ruleDay').value=r.day;$('ruleStart').value=r.current?.start_time||'07:00';$('ruleEnd').value=r.current?.end_time||'14:30';say('currentRule',r.current?'Jadwal aktif: '+r.current.start_time+' – '+r.current.end_time+' WITA':'Jadwal belum tersedia');$('ruleRows').replaceChildren();for(const rule of r.rules){const tr=document.createElement('tr');for(const v of [rule.effective_day,rule.start_time,rule.end_time])cell(tr,v);$('ruleRows').append(tr);}}
$('ruleForm').onsubmit=async e=>{e.preventDefault();try{if(!confirm('Simpan jadwal mulai tanggal ini? Status pada hari yang terkena perubahan akan dihitung ulang.'))return;await api('/api/attendance-rules','PUT',{day:$('ruleDay').value,start:$('ruleStart').value,end:$('ruleEnd').value});await loadRules();say('ruleMsg','Jadwal berhasil disimpan.');}catch(e){say('ruleMsg',e.message);}};
function stateText(x){return x.absence|| (x.arrival?'Hadir: '+x.arrival+' / '+(x.departure||'belum pulang'):'Belum tercatat');}
async function loadReport(){const request=++reportRequest,day=$('reportDay').value;const [r,audit]=await Promise.all([api('/api/report?day='+encodeURIComponent(day)),api('/api/attendance-audit?day='+encodeURIComponent(day))]);if(request!==reportRequest)return;reportData=r;$('reportDay').value=r.day;$('export').href='/api/export?day='+encodeURIComponent(r.day);const filter=$('reportClass'),old=filter.value;filter.replaceChildren(new Option('Semua rombel',''),...[...new Set(r.rows.map(s=>s.class))].sort().map(c=>new Option(c,c)));if(old&&!([...filter.options].some(o=>o.value===old)))filter.append(new Option(old,old));filter.value=old;renderReport();$('auditRows').replaceChildren();for(const a of audit){const tr=document.createElement('tr');for(const v of [a.name+' · '+a.nis,new Date(a.changed_at).toLocaleString('id-ID',{timeZone:'Asia/Makassar'}),a.actor,stateText(a.before),stateText(a.after),a.reason])cell(tr,v);$('auditRows').append(tr);}if(!audit.length){const tr=document.createElement('tr');const td=cell(tr,'Belum ada koreksi.');td.colSpan=6;$('auditRows').append(tr);}}
function renderReport(){if(!reportData)return;const c=$('reportClass').value,status=$('reportStatus').value;const rows=reportData.rows.filter(s=>(!c||s.class===c)&&(!status||s.arrival_status===status));$('reportRows').replaceChildren();for(const s of rows){const tr=document.createElement('tr');for(const v of [s.nis,s.name,s.class,s.arrival,s.departure])cell(tr,v);for(const v of [s.arrival_status,s.departure_status]){const td=cell(tr,v);td.className=['Terlambat','Pulang awal'].includes(v)?'att-warn':['Tepat waktu','Sesuai jadwal'].includes(v)?'att-good':v==='Alpa'?'att-bad':'';}const action=cell(tr,'');if(currentAccount.role==='admin'&&currentAccount.siteRole==='primary')action.append(button('Koreksi',()=>openCorrection(s,reportData.day)));else action.textContent='Baca saja';$('reportRows').append(tr);}say('reportMsg',rows.length+' murid ditampilkan · CSV berisi rombel sesuai hak akses pada tanggal '+reportData.day+'.');}
$('loadReport').onclick=()=>loadReport().catch(e=>globalMsg(e.message));$('reportClass').onchange=renderReport;$('reportStatus').onchange=renderReport;
// Monthly calendar: read-only, one class at a time. Daily corrections stay in the existing audited flow.
let calendarEpoch=0,calendarClassRequest=0,calendarData=null;
const calendarCodes={H:['H','Hadir'],S:['S','Sakit'],I:['I','Izin'],A:['A','Alpa'],U:['?','Belum tercatat'],N:['—','Tidak dihitung']};
function calendarInvalidate(message='Pilih rombel dan bulan, kemudian klik Tampilkan kalender.'){
 calendarEpoch++;calendarData=null;show('calendarContent',false);$('calendarHead').replaceChildren();$('calendarRows').replaceChildren();say('calendarPeriod','');say('calendarMsg',message);
}
async function initCalendar(){
 if(tab!=='report'||!currentAccount?.tabs.includes('report')||!$('calendarPanel').open)return;
 const request=++calendarClassRequest;
 calendarInvalidate('Memuat rombel…');
 const month=$('calendarMonth');month.max=currentAccount.day.slice(0,7);if(!month.value||month.value>month.max)month.value=month.max;
 try{
  const data=await api('/api/attendance-calendar?month='+encodeURIComponent(month.value));
  if(request!==calendarClassRequest||tab!=='report'||!$('calendarPanel').open)return;
  const select=$('calendarClass'),old=select.value||$('reportClass').value;
  select.replaceChildren(new Option('Pilih rombel',''),...data.classes.map(c=>new Option(c,c)));
  if(data.classes.includes(old))select.value=old;else if(data.classes.length===1)select.value=data.classes[0];
  say('calendarMsg',data.classes.length?'Pilih rombel dan bulan, kemudian klik Tampilkan kalender.':'Belum ada rombel yang tersedia.');
 }catch(e){if(request===calendarClassRequest&&tab==='report'&&$('calendarPanel').open)say('calendarMsg',e.message);}
}
$('calendarPanel').addEventListener('toggle',()=>{if($('calendarPanel').open)initCalendar();else{calendarClassRequest++;calendarInvalidate();}});
for(const id of ['calendarClass','calendarMonth','calendarDays'])$(id).onchange=()=>calendarInvalidate('Filter berubah. Klik Tampilkan kalender.');
$('calendarLoad').onclick=loadCalendar;
async function loadCalendar(){
 calendarInvalidate('Memuat kalender…');const request=calendarEpoch;
 const cl=$('calendarClass').value,month=$('calendarMonth').value,days=$('calendarDays').value;
 if(!cl||!month){say('calendarMsg','Pilih rombel dan bulan terlebih dahulu.');return;}
 try{
  const query=new URLSearchParams({class:cl,month,days});
  const data=await api('/api/attendance-calendar?'+query);
  if(request!==calendarEpoch||tab!=='report'||!$('calendarPanel').open)return;
  if(data.className!==cl||data.month!==month||data.daysMode!==days)throw Error('Respons kalender tidak sesuai filter.');
  renderCalendar(data);calendarData=data;show('calendarContent',true);say('calendarMsg',data.rows.length+' murid ditampilkan.');
 }catch(e){if(request===calendarEpoch&&tab==='report'&&$('calendarPanel').open)say('calendarMsg',e.message);}
}
function renderCalendar(data){
 const dateFmt=new Intl.DateTimeFormat('id-ID',{timeZone:'UTC',month:'long',year:'numeric'});
 say('calendarPeriod',data.className+' · '+dateFmt.format(new Date(data.month+'-01T00:00:00Z'))+' · '+(data.daysMode==='all'?'Semua tanggal':'Senin–Jumat'));
 const header=document.createElement('tr');
 for(const label of ['Nama murid','NIS']){const th=document.createElement('th');th.textContent=label;header.append(th);}
 for(const d of data.dates){
  const th=document.createElement('th');
  if(d.counted){const b=document.createElement('button');b.type='button';b.className='calendar-day';b.textContent=d.day.slice(-2);b.title='Buka laporan '+d.day;b.setAttribute('aria-label',b.title);b.onclick=()=>openCalendarDay(d.day,data.className);th.append(b);}
  else{th.textContent=d.day.slice(-2);th.className='cal-excluded';th.title='Tanggal tidak dihitung';}
  header.append(th);
 }
 for(const key of ['H','S','I','A','U']){const th=document.createElement('th');th.textContent=calendarCodes[key][0];th.title='Jumlah '+calendarCodes[key][1];th.className='cal-total';header.append(th);}
 $('calendarHead').replaceChildren(header);$('calendarRows').replaceChildren();
 for(const row of data.rows){
  const tr=document.createElement('tr');cell(tr,row.name+(row.active?'':' (nonaktif)'));cell(tr,row.nis);
  for(const raw of row.cells){
   const status=Object.hasOwn(calendarCodes,raw)?raw:'N',td=cell(tr,'');const span=document.createElement('span');
   span.className='cal-'+status.toLowerCase();span.textContent=calendarCodes[status][0];span.title=calendarCodes[status][1];span.setAttribute('aria-label',calendarCodes[status][1]);td.append(span);
  }
  for(const key of ['H','S','I','A','U']){const td=cell(tr,row.totals[key]);td.className='cal-total';}
  $('calendarRows').append(tr);
 }
 if(!data.rows.length){const tr=document.createElement('tr');cell(tr,'Tidak ada murid untuk filter ini.').colSpan=2+data.dates.length+5;$('calendarRows').append(tr);}
}
$('calendarRecap').onclick=async()=>{
 const data=calendarData;if(!data||tab!=='report'||!currentAccount?.tabs.includes('recap'))return;
 const start=data.month+'-01',last=data.dates.at(-1).day,end=last<currentAccount.day?last:currentAccount.day;
 const filter=$('recapClass');if(![...filter.options].some(o=>o.value===data.className))filter.append(new Option(data.className,data.className));filter.value=data.className;
 $('recapPreset').value='custom';$('recapStart').value=start;$('recapEnd').value=end;$('recapDays').value=data.daysMode;$('recapStudent').value='';
 await goto('recap');
};
async function openCalendarDay(day,cl){
 if(tab!=='report'||!currentAccount?.tabs.includes('report')||day>currentAccount.day)return;
 $('reportDay').value=day;$('reportStatus').value='';
 // Add selected class before loading so the existing report never intentionally shows all classes.
 const filter=$('reportClass');if(![...filter.options].some(o=>o.value===cl))filter.append(new Option(cl,cl));filter.value=cl;
 try{await loadReport();if(tab!=='report'||$('reportDay').value!==day)return;if(![...filter.options].some(o=>o.value===cl))filter.append(new Option(cl,cl));filter.value=cl;renderReport();$('reportDailyAnchor').scrollIntoView({block:'start'});$('reportDailyAnchor').focus({preventScroll:true});}catch(e){globalMsg(e.message);}
}
function toggleTimes(){const present=$('correctionStatus').value==='Hadir';show('correctionTimes',present);$('correctionArrival').required=present;}
function openCorrection(s,day){correctionTarget={id:s.id,day};say('correctionIdentity',s.name+' · '+s.class+' · '+day);$('correctionStatus').value=s.absence||(s.arrival?'Hadir':'Belum tercatat');$('correctionArrival').value=s.arrival||'';$('correctionDeparture').value=s.departure||'';$('correctionReason').value='';say('correctionMsg','');toggleTimes();$('correctionDialog').showModal();}
$('correctionStatus').onchange=toggleTimes;$('closeCorrection').onclick=()=>$('correctionDialog').close();$('correctionForm').onsubmit=async e=>{e.preventDefault();const status=$('correctionStatus').value;if(!correctionTarget||!confirm('Simpan koreksi ini beserta alasan ke riwayat?'))return;const b={...correctionTarget,status,reason:$('correctionReason').value,arrival:status==='Hadir'?$('correctionArrival').value:'',departure:status==='Hadir'?$('correctionDeparture').value:''};$('saveCorrection').disabled=true;try{await api('/api/attendance-correction','PUT',b);$('correctionDialog').close();try{await loadReport();globalMsg('Koreksi berhasil disimpan.');}catch(e){globalMsg('Koreksi tersimpan, tetapi laporan gagal dimuat: '+e.message);}}catch(e){say('correctionMsg',e.message);}finally{$('saveCorrection').disabled=false;}};
function putImage(id,src,fallback){const el=$(id);el.replaceChildren();if(src){const img=document.createElement('img');img.src=src;img.alt='';el.append(img);}else el.textContent=fallback;}
function options(){const counts=new Map();for(const s of students)counts.set(s.class,(counts.get(s.class)||0)+1);for(const [id,empty] of [['class','Pilih rombel'],['classFilter','Semua kelas / rombel']]){const el=$(id),old=el.value;el.replaceChildren(new Option(empty,''),...classes.map(c=>new Option(id==='classFilter'?c.name+' ('+(counts.get(c.name)||0)+')':c.name,c.name)));if([...el.options].some(o=>o.value===old))el.value=old;}}
$('classFilter').onchange=renderStudents;$('selectAll').onchange=()=>{if(bulkDeleting)return;for(const s of visibleStudents())if($('selectAll').checked)selected.add(s.id);else selected.delete(s.id);renderStudents();};
async function loadClasses(){classes=await api('/api/classes');$('classRows').replaceChildren();for(const c of classes){const tr=document.createElement('tr');cell(tr,c.name);cell(tr,c.count);const a=cell(tr,'');const act=(label,fn)=>{const b=button(label,async()=>{try{await fn();await loadClasses();say('classMsg','Perubahan disimpan.');}catch(e){say('classMsg',e.message);}});a.append(b);};act('Edit',async()=>{const name=prompt('Nama rombel baru',c.name);if(name===null)return;await api('/api/classes','PUT',{old:c.name,name});});act('Hapus',async()=>{if(!confirm('Hapus rombel kosong ini?'))return;await api('/api/classes','DELETE',{old:c.name});});$('classRows').append(tr);}}
$('classForm').onsubmit=async e=>{e.preventDefault();try{await api('/api/classes','POST',{name:$('className').value});$('classForm').reset();await loadClasses();say('classMsg','Rombel ditambahkan.');}catch(e){say('classMsg',e.message);}};
async function resizedImage(file,max){if(!['image/png','image/jpeg'].includes(file.type)||file.size>10000000)throw Error('Pilih PNG/JPEG maksimal 10 MB.');const url=URL.createObjectURL(file);try{const img=new Image();img.src=url;await img.decode();const ratio=Math.min(1,max/Math.max(img.naturalWidth,img.naturalHeight));const canvas=document.createElement('canvas');canvas.width=Math.max(1,Math.round(img.naturalWidth*ratio));canvas.height=Math.max(1,Math.round(img.naturalHeight*ratio));canvas.getContext('2d').drawImage(img,0,0,canvas.width,canvas.height);let data=canvas.toDataURL('image/png');if(data.length>90000){const ctx=canvas.getContext('2d');ctx.globalCompositeOperation='destination-over';ctx.fillStyle='white';ctx.fillRect(0,0,canvas.width,canvas.height);data=canvas.toDataURL('image/jpeg',.7);for(let quality=.6;data.length>90000&&quality>=.2;quality-=.1)data=canvas.toDataURL('image/jpeg',quality);}if(data.length>90000)throw Error('Gambar terlalu besar.');return data;}finally{URL.revokeObjectURL(url);}}
const assetKeys=['logo1','logo2','sign1','sign2'],textKeys=['headName','headNip','libraryName','libraryNip'];
async function loadSettings(){const s=await api('/api/settings');$('settingsForm').reset();for(const k of textKeys)$(k).value=s[k]||'';say('settingsMsg','Aset tersimpan: '+assetKeys.filter(k=>s[k]).length+' dari 4.');}
$('settingsForm').onsubmit=async e=>{e.preventDefault();try{const b={};for(const k of textKeys)b[k]=$(k).value;for(const k of assetKeys){if($(k).files[0])b[k]=await resizedImage($(k).files[0],480);else if($(k+'Clear').checked)b[k]='';}await api('/api/settings','PUT',b);await loadSettings();say('settingsMsg','Pengaturan kartu disimpan.');}catch(e){say('settingsMsg',e.message);}};
function parseCsv(text){text=text.replace(/^\uFEFF/,'');const head=text.split(/\r?\n/)[0],sep=head.includes(';')&&!head.includes(',')?';':',';let rows=[],row=[],field='',quoted=false;for(let i=0;i<text.length;i++){const ch=text[i];if(quoted){if(ch==='"'&&text[i+1]==='"'){field+='"';i++;}else if(ch==='"')quoted=false;else field+=ch;}else if(ch==='"'&&field==='')quoted=true;else if(ch===sep){row.push(field);field='';}else if(ch==='\n'||ch==='\r'){if(ch==='\r'&&text[i+1]==='\n')i++;row.push(field);if(row.some(v=>v.trim()))rows.push(row);row=[];field='';}else field+=ch;}if(quoted)throw Error('CSV memiliki kutip yang belum ditutup.');row.push(field);if(row.some(v=>v.trim()))rows.push(row);return rows;}
$('templateCsv').href='data:text/csv;charset=utf-8,'+encodeURIComponent('nis,nisn,nama,kelas\r\n000004,,Murid Contoh D,X A\r\n');
$('importBtn').onclick=async()=>{try{const f=$('importFile').files[0];if(!f||f.size>1000000)throw Error('Pilih CSV maksimal 1 MB.');const data=parseCsv(await f.text());const h=(data.shift()||[]).map(v=>v.trim().toLowerCase());if(!['nis','nama','kelas'].every(k=>h.includes(k))||new Set(h).size!==h.length)throw Error('Kolom wajib: nis, nama, kelas; nisn opsional; header tidak boleh duplikat.');if(!data.length||data.length>1000||data.some(r=>r.length!==h.length))throw Error('Impor 1–1000 baris; jumlah kolom harus konsisten.');const rows=data.map(r=>({nis:r[h.indexOf('nis')],nisn:r[h.indexOf('nisn')],name:r[h.indexOf('nama')],class:r[h.indexOf('kelas')]}));if(!confirm('Impor '+rows.length+' baris? NIS lama dilewati.'))return;const result=await batchImport('/api/import',rows);await loadStudents();say('importResult','Berhasil: '+result.inserted+' | NIS dilewati: '+result.skipped+' | Kesalahan: '+result.errors.length+'\n'+result.errors.map(e=>'Baris data '+e.row+': '+e.message).join('\n'));}catch(e){say('importResult',e.message);}};
$('bulkPrint').onclick=async()=>{if(bulkPrinting||bulkDeleting||pendingStudentDeletes.size)return;const ids=students.filter(s=>selected.has(s.id)).map(s=>s.id);if(!ids.length||ids.length>100){say('studentMsg','Pilih 1–100 murid.');return;}const btn=$('bulkPrint');bulkPrinting=true;renderStudents();btn.textContent='Menyiapkan kartu…';try{const snapshots=[];for(let i=0;i<ids.length;i++){const s=await api('/api/students/'+ids[i]+'/card');if(!s.qr)throw Error('QR belum tersedia. Jalankan npm install.');snapshots.push(snapshotCard(s));btn.textContent='Menyiapkan '+(i+1)+'/'+ids.length+'…';}cardSnapshots=snapshots;$('cardLayout').value='pair';layoutCards();show('printArea',false);show('bulkArea',true);show('codeArea',false);$('print').disabled=false;say('cardWarning','Periksa nama, QR dan susunan kartu. Pilih format cetak di bawah.');$('cardDialog').showModal();}catch(e){say('studentMsg',e.message);}finally{bulkPrinting=false;btn.textContent='Pratinjau cetak A4';renderStudents();}};

// Tahap 4: seluruh tampilan rekap menggunakan respons backend yang sama dengan ekspor.
let recapData=null,recapRoster=[],recapToday='',recapQuery='',recapRequest=0;
const recapKeys=['days','present','onTime','late','noRule','departed','early','missingDeparture','izin','sakit','alpa','unrecorded','verified','rate','coverage'];
const recapLabels=['Hari-murid','Hadir','Tepat waktu','Terlambat','Tanpa jadwal','Sudah pulang','Pulang awal','Belum scan pulang','Izin','Sakit','Alpa','Belum tercatat','Terverifikasi','Hadir (%)','Kelengkapan (%)'];
const recapFmt=v=>v===null||v===undefined?'—':typeof v==='number'?v.toLocaleString('id-ID',{maximumFractionDigits:2}):v;
function recapPreset(){const kind=$('recapPreset').value;if(kind==='custom')return;let start=recapToday;const d=new Date(recapToday+'T00:00:00Z');if(kind==='week'){d.setUTCDate(d.getUTCDate()-(d.getUTCDay()+6)%7);start=d.toISOString().slice(0,10);}else if(kind==='month')start=recapToday.slice(0,7)+'-01';else if(kind==='threeMonths'){d.setUTCDate(1);d.setUTCMonth(d.getUTCMonth()-2);start=d.toISOString().slice(0,10);}else if(kind==='semester')start=recapToday.slice(0,4)+(d.getUTCMonth()<6?'-01-01':'-07-01');$('recapStart').value=start;$('recapEnd').value=recapToday;}
function recapStudentOptions(){const c=$('recapClass').value,el=$('recapStudent'),old=el.value;el.replaceChildren(new Option('Semua murid',''),...recapRoster.filter(s=>!c||s.class===c).map(s=>new Option(s.name+' · '+s.nis+(!s.active?' (nonaktif)':''),s.id)));if([...el.options].some(o=>o.value===old))el.value=old;}
async function initRecap(){const [me,roster]=await Promise.all([api('/api/me'),api('/api/students')]);recapToday=me.day;recapRoster=roster;const el=$('recapClass'),old=el.value;el.replaceChildren(new Option('Semua rombel',''),...[...new Set(roster.map(s=>s.class))].sort().map(c=>new Option(c,c)));if([...el.options].some(o=>o.value===old))el.value=old;recapStudentOptions();$('recapStart').max=recapToday;$('recapEnd').max=recapToday;if($('recapPreset').value!=='custom'||!$('recapStart').value)recapPreset();await loadRecap();}
function invalidateRecap(){recapRequest++;recapData=null;show('recapContent',false);say('recapPeriod','');say('recapMsg','Filter berubah. Klik Tampilkan rekap.');}
$('recapPreset').onchange=()=>{recapPreset();invalidateRecap();};for(const k of ['recapStart','recapEnd'])$(k).onchange=()=>{$('recapPreset').value='custom';invalidateRecap();};$('recapDays').onchange=invalidateRecap;$('recapClass').onchange=()=>{recapStudentOptions();invalidateRecap();};$('recapStudent').onchange=invalidateRecap;
async function loadRecap(){const request=++recapRequest;show('recapContent',false);recapData=null;say('recapPeriod','');say('recapMsg','Memuat rekap…');if(!$('recapStart').value||!$('recapEnd').value){say('recapMsg','Isi kedua tanggal terlebih dahulu.');return;}const q=new URLSearchParams({start:$('recapStart').value,end:$('recapEnd').value,days:$('recapDays').value,class:$('recapClass').value,student:$('recapStudent').value}).toString();try{const r=await api('/api/recap?'+q);if(request!==recapRequest)return;recapData=r;recapQuery=q;renderRecap();say('recapMsg','');show('recapContent',true);}catch(e){if(request===recapRequest)say('recapMsg',e.message);}}
function renderRecap(){const r=recapData;if(!r)return;const t=r.total,f=r.filters,student=recapRoster.find(s=>String(s.id)===f.id);say('recapPeriod',f.start+' – '+f.end+' · '+r.calendarDays+' tanggal · '+(f.daysMode==='all'?'Semua hari':'Senin–Jumat')+' · '+(f.cl||'Semua rombel')+' · '+(student?student.name+' ('+student.nis+')':'Semua murid'));
 $('recapMetrics').replaceChildren();for(const [label,v] of [['Hadir',t.present],['Tepat waktu',t.onTime],['Terlambat',t.late],['Pulang awal',t.early],['Izin',t.izin],['Sakit',t.sakit],['Alpa',t.alpa],['Belum tercatat',t.unrecorded],['Persentase hadir',t.rate===null?'—':recapFmt(t.rate)+'%'],['Kelengkapan',t.coverage===null?'—':recapFmt(t.coverage)+'%']]){const div=document.createElement('div');div.className='metric';const a=document.createElement('span');a.textContent=label;const b=document.createElement('b');b.textContent=recapFmt(v);div.append(a,b);$('recapMetrics').append(div);}
 $('recapBars').replaceChildren();for(const [label,n,color] of [['Tepat waktu',t.onTime,'green'],['Terlambat',t.late,'amber'],['Hadir tanpa jadwal',t.noRule,'blue'],['Izin',t.izin,'blue'],['Sakit',t.sakit,'purple'],['Alpa',t.alpa,'red'],['Belum tercatat',t.unrecorded,'gray']]){const row=document.createElement('div');row.className='recap-bar-row';const a=document.createElement('span');a.textContent=label;const progress=document.createElement('progress');progress.className='bar-'+color;progress.max=Math.max(1,t.days);progress.value=n;progress.setAttribute('aria-label',label);const b=document.createElement('span');b.textContent=recapFmt(n);row.append(a,progress,b);$('recapBars').append(row);}renderRecapTable();}
function renderRecapTable(){if(!recapData)return;const type=$('recapView').value,ids=type==='students'?['nis','name','class']:type==='classes'?['class']:['day'],titles=type==='students'?['NIS','Nama','Rombel']:type==='classes'?['Rombel']:['Tanggal'];say('recapTableTitle','Rekap '+(type==='students'?'per murid':type==='classes'?'per rombel':'per tanggal'));const tr=document.createElement('tr');for(const title of [...titles,...recapLabels]){const th=document.createElement('th');th.textContent=title;tr.append(th);}$('recapHead').replaceChildren(tr);$('recapRows').replaceChildren();for(const row of recapData[type]){const tr=document.createElement('tr');for(const k of [...ids,...recapKeys])cell(tr,recapFmt(row[k]));$('recapRows').append(tr);}if(!recapData[type].length){const tr=document.createElement('tr');cell(tr,'Tidak ada data untuk filter ini.').colSpan=ids.length+recapKeys.length;$('recapRows').append(tr);}$('recapExport').href='/api/recap-export?'+recapQuery+'&type='+type;}
$('loadRecap').onclick=loadRecap;$('recapView').onchange=renderRecapTable;$('printRecap').onclick=()=>{if(!recapData)return;document.body.classList.add('print-recap');try{window.print();}finally{document.body.classList.remove('print-recap');}};

// Tahap 5
const libMetaKeys=["isbn", "edition", "publisher", "publish_place", "publish_year", "physical", "series", "classification", "call_number", "language", "gmd", "subject", "notes", "location", "collection_type", "source"];
let libVerifySeq=0,libVerifying=false;
let libBooks=[],libView='catalog',libMember='',libCam=null,libCamStarting=false,libCamRunning=false,libEpoch=0;
function libMessage(t){say('libMsg',t);}
function libAction(label,fn){const b=button(label,async()=>{try{await fn();}catch(e){libMessage(e.message);}});return b;}
async function libStop(){if(libCamRunning&&libCam){try{await libCam.stop();libCam.clear();}catch(e){console.warn(e);}finally{libCamRunning=false;libCam=null;}}}
function clearLibMember(){libVerifySeq++;libVerifying=false;libMember='';$('libMemberCode').value='';$('libBorrowCode').value='';say('libMemberInfo','Belum ada peminjam.');libHint();}
function libHint(){say('libScanHint',libView==='return'?'Arahkan QR buku yang dikembalikan.':libMember?'Anggota terverifikasi. Arahkan QR buku.':'Arahkan QR kartu perpustakaan untuk verifikasi otomatis.');}
async function libNavigate(v){libEpoch++;await libStop();if(v!==libView)clearLibMember();libView=v;libHint();for(const [name,id] of [['catalog','libCatalog'],['borrow','libBorrow'],['return','libReturn'],['history','libHistory']])show(id,name===v);show('libCameraPanel',v==='borrow'||v==='return');document.querySelectorAll('[data-libview]').forEach(b=>b.classList.toggle('selected',b.dataset.libview===v));libMessage('');if(v==='borrow'){$('libMemberCode').focus();}if(v==='return')$('libReturnCode').focus();if(v==='history')await libHistory();}
async function libRefresh(){const [books,loans]=await Promise.all([api('/api/library/books'),api('/api/library/loans')]);libBooks=books;$('libMetrics').replaceChildren();for(const [k,v] of [['Eksemplar aktif',books.filter(b=>b.active).length],['Tersedia',books.filter(b=>b.status==='Tersedia').length],['Sedang dipinjam',loans.summary.open],['Lewat jatuh tempo',loans.summary.late],['Sudah dikembalikan',loans.summary.returned]]){const d=document.createElement('div');d.className='metric';const a=document.createElement('span');a.textContent=k;const b=document.createElement('b');b.textContent=v;d.append(a,b);$('libMetrics').append(d);}const cats=[...new Set(books.map(b=>b.category))].sort();$('libCategories').replaceChildren(...cats.map(c=>new Option(c,c)));const old=$('libCatFilter').value;$('libCatFilter').replaceChildren(new Option('Semua kategori',''),...cats.map(c=>new Option(c,c)));if(cats.includes(old))$('libCatFilter').value=old;libRender();}
function libRender(){const q=$('libSearch').value.trim().toLowerCase(),cat=$('libCatFilter').value;$('libBookRows').replaceChildren();for(const b of libBooks.filter(b=>(!cat||b.category===cat)&&(!q||[b.title,b.accession,b.category,b.author,b.isbn,b.call_number,b.publisher,b.subject].some(x=>String(x||'').toLowerCase().includes(q))))){const r=document.createElement('tr');for(const v of [b.accession,b.title,b.author,b.isbn,[b.publisher,b.publish_year].filter(Boolean).join(' / '),b.call_number,b.location,b.category,b.status])cell(r,v||'—');const a=cell(r,'');a.append(libAction('Edit',()=>libEdit(b)),libAction('QR',()=>libLabel(b.id)));$('libBookRows').append(r);}if(!$('libBookRows').children.length){const r=document.createElement('tr');cell(r,'Belum ada buku untuk pencarian ini.').colSpan=10;$('libBookRows').append(r);}}
function libEdit(b){$('libId').value=b.id;$('libAccession').value=b.accession;$('libTitle').value=b.title;$('libAuthor').value=b.author;$('libCategory').value=b.category;for(const k of libMetaKeys)$('libMeta_'+k).value=b[k]||'';$('libActive').checked=!!b.active;$('libActive').disabled=false;$('libAccession').focus();}
function libReset(){$('libForm').reset();$('libId').value='';$('libActive').checked=true;$('libActive').disabled=true;}
$('libReset').onclick=libReset;$('libSearch').oninput=libRender;$('libCatFilter').onchange=libRender;
$('libForm').onsubmit=async e=>{e.preventDefault();const id=$('libId').value,b={accession:$('libAccession').value,title:$('libTitle').value,author:$('libAuthor').value,category:$('libCategory').value,active:$('libActive').checked};for(const k of libMetaKeys)b[k]=$('libMeta_'+k).value;try{await api('/api/library/books'+(id?'/'+id:''),id?'PUT':'POST',b);libReset();await libRefresh();libMessage('Data buku berhasil disimpan.');}catch(e){libMessage(e.message);}};
async function libLabel(id){const b=await api('/api/library/books/'+id+'/qr');say('libLabelAccession',b.accession);say('libLabelTitle',b.title);$('libTestCode').value=b.token;$('libQrImage').hidden=!b.qr;if(b.qr)$('libQrImage').src=b.qr;else $('libQrImage').removeAttribute('src');$('libPrintLabel').disabled=!b.qr;say('libLabelMsg',b.qr?'Cetak dengan skala 100%.':'QR belum tersedia. Jalankan npm install.');$('libLabelDialog').showModal();}
$('libCloseLabel').onclick=()=>$('libLabelDialog').close();$('libPrintLabel').onclick=()=>{document.body.classList.add('print-book');try{window.print();}finally{document.body.classList.remove('print-book');}};
$('libMemberCode').oninput=()=>{libVerifySeq++;libVerifying=false;libMember='';$('libBorrowCode').value='';say('libMemberInfo','Verifikasi kartu terlebih dahulu.');libHint();};$('libClearMember').onclick=()=>{clearLibMember();$('libMemberCode').focus();};
async function verifyLibMember(code){if(libVerifying||libBusy||tab!=='library'||libView!=='borrow')return;const seq=++libVerifySeq,epoch=libEpoch;libMember='';libVerifying=true;$('libMemberCode').value=code;$('libBorrowCode').value='';say('libMemberInfo','Memverifikasi kartu...');try{const s=await api('/api/library/member','POST',{code});if(seq!==libVerifySeq||epoch!==libEpoch||tab!=='library'||libView!=='borrow'||$('libMemberCode').value.trim()!==code)return;libMember=code;say('libMemberInfo','✓ '+s.name+' · '+s.class+' · NIS '+s.nis);$('libBorrowCode').focus();libMessage('Murid terverifikasi. Scan QR buku.');libHint();}catch(e){if(seq===libVerifySeq&&epoch===libEpoch){say('libMemberInfo','Belum ada peminjam.');libMessage(e.message);}}finally{if(seq===libVerifySeq)libVerifying=false;}}
$('libMemberForm').onsubmit=e=>{e.preventDefault();verifyLibMember($('libMemberCode').value.trim());};
$('libScanMember').onclick=()=>{if(libBusy)return;clearLibMember();$('libCameraPanel').scrollIntoView({block:'nearest'});if(!libCamRunning&&!libCamStarting)$('libCamStart').click();};
let libBusy=false;
$('libBorrowForm').onsubmit=async e=>{e.preventDefault();if(libBusy)return;if(!libMember){libMessage('Verifikasi kartu murid terlebih dahulu.');return;}libBusy=true;try{const r=await api('/api/library/borrow','POST',{member:libMember,book:$('libBorrowCode').value});$('libBorrowCode').value='';await libRefresh();libMessage('Peminjaman berhasil: '+r.title+' · '+r.student+' · kembali paling lambat '+r.due);$('libBorrowCode').focus();}catch(e){libMessage(e.message);}finally{libBusy=false;}};
$('libReturnForm').onsubmit=async e=>{e.preventDefault();if(libBusy)return;libBusy=true;try{const r=await api('/api/library/return','POST',{book:$('libReturnCode').value});$('libReturnCode').value='';await libRefresh();libMessage('Pengembalian berhasil: '+r.title+' · '+r.student+(r.late?' · Terlambat, verifikasi sesuai tata tertib.':''));$('libReturnCode').focus();}catch(e){libMessage(e.message);}finally{libBusy=false;}};
function libLoanQuery(){return new URLSearchParams({status:$('libLoanStatus').value,q:$('libLoanSearch').value}).toString();}
let libHistoryRequest=0;async function libHistory(){const q=libLoanQuery(),n=++libHistoryRequest;const d=await api('/api/library/loans?'+q);if(n!==libHistoryRequest)return;$('libLoanRows').replaceChildren();for(const l of d.rows){const r=document.createElement('tr');for(const k of ['accession','book_title','student_name','class','borrowed_day','due_day','returned_day','status'])cell(r,k==='status'&&l.returned_day&&l.late?'Dikembalikan terlambat':l[k]);$('libLoanRows').append(r);}if(!d.rows.length){const r=document.createElement('tr');cell(r,'Tidak ada transaksi untuk filter ini.').colSpan=8;$('libLoanRows').append(r);}$('libExport').href='/api/library/export?'+q;}
$('libLoadHistory').onclick=()=>libHistory().catch(e=>libMessage(e.message));for(const k of ['libLoanStatus','libLoanSearch'])$(k).onchange=()=>libHistory().catch(e=>libMessage(e.message));
document.querySelectorAll('[data-libview]').forEach(b=>b.onclick=()=>libNavigate(b.dataset.libview).catch(e=>libMessage(e.message)));
let libLastMemberCode='',libLastMemberAt=0;
$('libCamStop').onclick=()=>{libEpoch++;if(libVerifying)clearLibMember();libStop();};$('libCamStart').onclick=async()=>{if(libCamStarting||libCamRunning)return;if(typeof Html5Qrcode==='undefined'){libMessage('Pustaka kamera belum tersedia.');return;}libCamStarting=true;$('libCamStart').disabled=true;const epoch=libEpoch;try{libCam=new Html5Qrcode('libReader',{formatsToSupport:[Html5QrcodeSupportedFormats.QR_CODE],verbose:false});await libCam.start({facingMode:'environment'},{fps:10,qrbox:{width:220,height:220}},code=>{if(epoch!==libEpoch||tab!=='library')return;if(libBusy||libVerifying)return;code=code.trim();const dest=libView==='return'?'libReturnCode':libMember?'libBorrowCode':'libMemberCode';if(dest==='libMemberCode'){if(!/^SIAP2-[a-f0-9]{36}$/.test(code))return;const now=Date.now();if(code===libLastMemberCode&&now-libLastMemberAt<2500)return;libLastMemberCode=code;libLastMemberAt=now;verifyLibMember(code);}else if(/^SIAPB2-[a-f0-9]{36}$/.test(code)&&$(dest).value!==code){$(dest).value=code;libMessage('QR buku terbaca. Periksa buku, kemudian konfirmasi transaksi.');}},()=>{});libCamRunning=true;if(epoch!==libEpoch||tab!=='library'||$('app').hidden)await libStop();}catch(e){libMessage('Kamera gagal dibuka. Periksa izin kamera atau gunakan scanner USB.');libCam=null;}finally{libCamStarting=false;$('libCamStart').disabled=false;}};
const libImportHeaders=["nomor_inventaris", "judul", "pengarang", "kategori", "isbn", "edisi", "penerbit", "tempat_terbit", "tahun_terbit", "deskripsi_fisik", "judul_seri", "klasifikasi", "nomor_panggil", "bahasa", "gmd", "subjek", "catatan", "lokasi", "tipe_koleksi", "sumber_perolehan"];
const libImportKeys=["accession", "title", "author", "category", "isbn", "edition", "publisher", "publish_place", "publish_year", "physical", "series", "classification", "call_number", "language", "gmd", "subject", "notes", "location", "collection_type", "source"];
$('libTemplate').onclick=()=>{const sample=["BKU-0001", "Buku Contoh", "Penulis Contoh", "Pelajaran", "", "1", "Penerbit Contoh", "Gorontalo", "2025", "120 hlm.; 21 cm", "", "530", "530 CON b", "Indonesia", "Text", "Fisika", "", "Rak A", "Buku teks", "Pembelian"];const text='\uFEFF'+[libImportHeaders,sample].map(r=>r.map(v=>'"'+v.replace(/"/g,'""')+'"').join(',')).join('\r\n');const url=URL.createObjectURL(new Blob([text],{type:'text/csv;charset=utf-8'}));const link=document.createElement('a');link.href=url;link.download='template_buku_siap.csv';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};
$('libImportBtn').onclick=async()=>{const btn=$('libImportBtn');btn.disabled=true;say('libImportResult','');try{const f=$('libImportFile').files[0];if(!f||f.size>1000000)throw Error('Pilih file CSV maksimal 1 MB.');const data=parseCsv(await f.text());const h=(data.shift()||[]).map(x=>x.trim().toLowerCase());if(!['nomor_inventaris','judul','kategori'].every(k=>h.includes(k))||new Set(h).size!==h.length)throw Error('Header wajib: nomor_inventaris, judul, kategori. Jangan duplikasi kolom. Gunakan template SIAP.');if(data.length<1||data.length>1000)throw Error('Impor 1–1000 baris per proses.');if(data.some(r=>r.length!==h.length))throw Error('Jumlah kolom tidak konsisten. Periksa CSV.');const rows=data.map(r=>Object.fromEntries(libImportHeaders.flatMap((k,i)=>h.includes(k)?[[libImportKeys[i],r[h.indexOf(k)]]]:[])));if(!confirm('Impor '+rows.length+' eksemplar? Nomor inventaris yang sudah ada tidak diubah.'))return;const out=await batchImport('/api/library/import',rows);say('libImportResult',['Berhasil: '+out.inserted+' | Duplikat dilewati: '+out.skipped+' | Tidak valid: '+out.errors.length,...out.duplicates.map(x=>'Baris data '+x.row+': duplikat '+x.accession),...out.errors.map(x=>'Baris data '+x.row+': '+x.message)].join('\n'));await libRefresh();}catch(e){say('libImportResult',e.message);}finally{btn.disabled=false;}};
libReset();

function accountRoleChanged(){show('accountClassLabel',$('accountRole').value==='teacher');$('accountClass').required=$('accountRole').value==='teacher';}
function resetAccount(){$('accountForm').reset();setSecretVisibility('accountSecret','accountShowSecret',false);$('accountId').value='';$('accountSecret').required=true;$('accountSecret').placeholder='Minimal 12 karakter';accountRoleChanged();}
$('accountRole').onchange=accountRoleChanged;$('accountReset').onclick=resetAccount;
async function loadAccounts(){const [list,cls,audit]=await Promise.all([api('/api/users'),api('/api/classes'),api('/api/account-audit')]);$('accountClass').replaceChildren(new Option('Pilih rombel',''),...cls.map(c=>new Option(c.name,c.name)));resetAccount();$('accountRows').replaceChildren();for(const u of list){const tr=document.createElement('tr');for(const v of [u.login,u.display_name,roleLabel[u.role],u.class_name||'—',u.active?(u.must_change?'Aktif · password awal':'Aktif'):'Nonaktif',u.mfa_enabled?'Terdaftar':u.mfa_reset_at?'Pemulihan · belum terdaftar':'Belum terdaftar'])cell(tr,v);const a=cell(tr,'');a.append(button('Edit / reset',()=>{$('accountId').value=u.id;$('accountName').value=u.display_name;$('accountLogin').value=u.login;$('accountRole').value=u.role;$('accountClass').value=u.class_name;$('accountActive').value=String(!!u.active);$('accountSecret').value='';setSecretVisibility('accountSecret','accountShowSecret',false);$('accountSecret').required=false;$('accountSecret').placeholder='Kosongkan jika tidak diubah';accountRoleChanged();$('accountName').focus();}));if(u.active&&u.must_change&&!u.mfa_enabled)a.append(button('Aktivasi MFA',()=>openInvite(u)));if(u.active&&u.mfa_enabled){const resetBtn=button('Reset MFA',()=>openMfaReset(u));resetBtn.classList.add('danger');a.append(resetBtn);}$('accountRows').append(tr);}if(!list.length){const tr=document.createElement('tr');cell(tr,'Belum ada akun tambahan.').colSpan=7;$('accountRows').append(tr);}$('accountAuditRows').replaceChildren();for(const r of audit){const tr=document.createElement('tr');for(const v of [new Date(r.at).toLocaleString('id-ID',{timeZone:'Asia/Makassar'}),r.actor,r.action,r.target])cell(tr,v);$('accountAuditRows').append(tr);}}
async function loadSecurityAudit(){
 $('securityAuditRows').replaceChildren();say('securityAuditMsg','Memuat riwayat…');
 try{const data=await api('/api/security-audit');for(const r of data){const tr=document.createElement('tr');for(const v of [new Date(r.at).toLocaleString('id-ID',{timeZone:'Asia/Makassar'}),r.actor,r.event])cell(tr,v);$('securityAuditRows').append(tr);}say('securityAuditMsg',data.length?'':'Belum ada riwayat.');}catch(e){say('securityAuditMsg',e.message);}
}
$('refreshSecurityAudit').onclick=loadSecurityAudit;
$('accountForm').onsubmit=async e=>{e.preventDefault();const id=$('accountId').value,b={login:$('accountLogin').value,display_name:$('accountName').value,role:$('accountRole').value,class_name:$('accountClass').value,active:$('accountActive').value==='true',password:$('accountSecret').value};const submit=e.currentTarget.querySelector('button[type=submit],button:not([type])');submit.disabled=true;try{await api('/api/users'+(id?'/'+id:''),id?'PUT':'POST',b);$('accountSecret').value='';setSecretVisibility('accountSecret','accountShowSecret',false);say('accountMsg','Akun berhasil disimpan.');if(tab==='accounts'&&currentAccount?.role==='admin'&&b.password)openSavedSecret(b.login.trim().toLowerCase(),b.password);try{await loadAccounts();}catch(e){say('accountMsg','Akun berhasil disimpan, tetapi daftar gagal dimuat ulang. '+e.message);}}catch(e){say('accountMsg',e.message);}finally{b.password='';submit.disabled=false;}};
$('passwordForm').onsubmit=async e=>{e.preventDefault();try{if($('newSecret').value!==$('confirmSecret').value)throw Error('Konfirmasi password tidak sama.');await api('/api/password','PUT',{current:$('oldSecret').value,password:$('newSecret').value});$('passwordForm').reset();alert('Password berhasil diganti. Silakan login kembali.');location.reload();}catch(e){say('passwordMsg',e.message);}};
function setSecretVisibility(inputId,buttonId,visible){$(inputId).type=visible?'text':'password';$(buttonId).textContent=visible?'Sembunyikan':'Tampilkan';$(buttonId).setAttribute('aria-pressed',String(visible));}
function toggleSecret(inputId,buttonId){setSecretVisibility(inputId,buttonId,$(inputId).type==='password');}
async function copySecret(inputId,msgId){const field=$(inputId);if(!field.value){say(msgId,'Isi atau generate password terlebih dahulu.');return;}try{if(!navigator.clipboard?.writeText)throw Error('Clipboard tidak tersedia');await navigator.clipboard.writeText(field.value);say(msgId,'Password disalin. Hapus dari clipboard setelah disampaikan secara pribadi.');}catch{const toggle=inputId==='accountSecret'?'accountShowSecret':'savedShowSecret';setSecretVisibility(inputId,toggle,true);field.focus();field.select();say(msgId,'Salin manual dengan Ctrl+C.');}}
function generateAccountSecret(){const bytes=crypto.getRandomValues(new Uint8Array(18));return 'Aa1!'+Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');}
function openSavedSecret(login,pw){$('savedAccountLogin').value=login;$('savedAccountSecret').value=pw;setSecretVisibility('savedAccountSecret','savedShowSecret',false);say('savedSecretMsg','');if(!$('accountSecretDialog').open)$('accountSecretDialog').showModal();}
function clearSavedSecret(){$('savedAccountLogin').value='';$('savedAccountSecret').value='';setSecretVisibility('savedAccountSecret','savedShowSecret',false);say('savedSecretMsg','');}
function clearAccountSecrets(){if($('mfaResetDialog').open)$('mfaResetDialog').close();clearMfaReset();if($('inviteDialog').open)$('inviteDialog').close();clearInvite();$('accountSecret').value='';setSecretVisibility('accountSecret','accountShowSecret',false);if($('accountSecretDialog').open)$('accountSecretDialog').close();clearSavedSecret();}
$('accountShowSecret').onclick=()=>toggleSecret('accountSecret','accountShowSecret');
$('accountGenerateSecret').onclick=()=>{try{$('accountSecret').value=generateAccountSecret();setSecretVisibility('accountSecret','accountShowSecret',true);say('accountMsg','Password sementara dibuat. Klik Simpan akun untuk mengaktifkannya.');}catch{say('accountMsg','Pembuatan password acak tidak tersedia di browser ini. Isi secara manual.');}};
$('accountCopySecret').onclick=()=>copySecret('accountSecret','accountMsg');
$('savedShowSecret').onclick=()=>toggleSecret('savedAccountSecret','savedShowSecret');
$('savedCopySecret').onclick=()=>copySecret('savedAccountSecret','savedSecretMsg');
$('savedCloseSecret').onclick=()=>{$('accountSecretDialog').close();clearSavedSecret();};
$('accountSecretDialog').addEventListener('close',clearSavedSecret);
let mfaResetTarget=null,mfaResetEpoch=0,mfaResetBusy=false;
function mfaResetVisibility(visible){
 for(const id of ['mfaResetTemp','mfaResetCode'])$(id).type=visible?'text':'password';
 $('mfaResetShow').textContent=visible?'Sembunyikan':'Tampilkan';$('mfaResetShow').setAttribute('aria-pressed',String(visible));
}
function clearMfaReset(){
 mfaResetEpoch++;mfaResetTarget=null;mfaResetBusy=false;$('mfaResetForm').reset();
 for(const id of ['mfaResetResultLogin','mfaResetTemp','mfaResetCode'])$(id).value='';
 mfaResetVisibility(false);say('mfaResetLogin','');say('mfaResetMsg','');show('mfaResetForm',true);show('mfaResetResult',false);
 $('mfaResetSubmit').disabled=false;$('mfaResetClose').disabled=false;
}
function openMfaReset(u){
 clearMfaReset();mfaResetTarget={id:u.id,login:u.login};say('mfaResetLogin','Akun: '+u.login+' · '+u.display_name);$('mfaResetDialog').showModal();
}
$('mfaResetForm').onsubmit=async e=>{
 e.preventDefault();if(!mfaResetTarget||mfaResetBusy)return;
 const target=mfaResetTarget,epoch=mfaResetEpoch;
 if($('mfaResetConfirm').value.trim()!==target.login){say('mfaResetMsg','Konfirmasi username tidak cocok.');return;}
 const data={password:$('mfaResetPassword').value,otp:$('mfaResetOtp').value,reason:$('mfaResetReason').value,targetLogin:$('mfaResetConfirm').value.trim(),identityConfirmed:$('mfaResetIdentity').checked};
 if(!confirm('Reset MFA untuk '+target.login+'? Password, kode MFA, dan sesi lama akan dicabut.')){data.password='';data.otp='';$('mfaResetPassword').value='';$('mfaResetOtp').value='';return;}
 mfaResetBusy=true;$('mfaResetSubmit').disabled=true;$('mfaResetClose').disabled=true;say('mfaResetMsg','Memproses…');
 try{
  const r=await api('/api/users/'+target.id+'/mfa-reset','POST',data);
  if(mfaResetEpoch!==epoch||!$('mfaResetDialog').open)return;
  $('mfaResetResultLogin').value=r.login;$('mfaResetTemp').value=r.temporaryPassword;$('mfaResetCode').value=r.code;mfaResetVisibility(false);
  show('mfaResetForm',false);show('mfaResetResult',true);say('mfaResetMsg','Reset MFA berhasil. Akun wajib melakukan aktivasi baru dalam 30 menit.');
  try{await loadAccounts();await loadSecurityAudit();}catch(e){say('accountMsg','Reset berhasil; muat ulang daftar pengguna.');}
 }catch(e){if(mfaResetEpoch===epoch)say('mfaResetMsg',e.message);}
 finally{
  data.password='';data.otp='';
  if(mfaResetEpoch===epoch){$('mfaResetPassword').value='';$('mfaResetOtp').value='';mfaResetBusy=false;$('mfaResetSubmit').disabled=false;$('mfaResetClose').disabled=false;}
 }
};
$('mfaResetShow').onclick=()=>mfaResetVisibility($('mfaResetTemp').type==='password');
async function copyRecovery(id){const f=$(id);if(!f.value)return;try{await navigator.clipboard.writeText(f.value);say('mfaResetMsg','Disalin. Sampaikan secara privat dan bersihkan clipboard.');}catch{mfaResetVisibility(true);f.focus();f.select();say('mfaResetMsg','Salin manual dengan Ctrl+C.');}}
$('mfaResetCopyPass').onclick=()=>copyRecovery('mfaResetTemp');
$('mfaResetCopyCode').onclick=()=>copyRecovery('mfaResetCode');
$('mfaResetClose').onclick=()=>{if(!mfaResetBusy)$('mfaResetDialog').close();};
$('mfaResetDialog').addEventListener('cancel',e=>{if(mfaResetBusy)e.preventDefault();});
$('mfaResetDialog').addEventListener('close',clearMfaReset);
document.addEventListener('visibilitychange',()=>{if(document.hidden)mfaResetVisibility(false);});
let inviteTarget=null,activationTicket='',inviteEpoch=0,activationEpoch=0;
function clearInvite(){
 inviteEpoch++;inviteTarget=null;$('inviteForm').reset();$('issuedInvite').value='';say('inviteLogin','');say('inviteMsg','');show('inviteForm',true);show('inviteResult',false);
}
function openInvite(u){
 clearInvite();inviteTarget=u.id;say('inviteLogin','Akun: '+u.login+' · '+u.display_name);$('inviteDialog').showModal();
}
$('inviteForm').onsubmit=async e=>{
 e.preventDefault();const target=inviteTarget,epoch=inviteEpoch;if(target===null)return;
 const btn=e.currentTarget.querySelector('button[type=submit]');btn.disabled=true;
 try{
  const r=await api('/api/users/'+target+'/mfa-invite','POST',{password:$('inviteAdminPassword').value,otp:$('inviteAdminOtp').value});
  if(inviteEpoch!==epoch||inviteTarget!==target||!$('inviteDialog').open)return;
  $('issuedInvite').value=r.code;show('inviteForm',false);show('inviteResult',true);say('inviteMsg','Kode diterbitkan. Berlaku 30 menit.');
 }catch(e){if(inviteEpoch===epoch&&inviteTarget===target)say('inviteMsg',e.message);}
 finally{$('inviteForm').reset();btn.disabled=false;}
};
$('copyInvite').onclick=async()=>{try{await navigator.clipboard.writeText($('issuedInvite').value);say('inviteMsg','Kode disalin. Sampaikan hanya secara privat.');}catch{$('issuedInvite').select();say('inviteMsg','Salin manual dengan Ctrl+C.');}};
$('closeInvite').onclick=()=>$('inviteDialog').close();
$('inviteDialog').addEventListener('close',clearInvite);
function clearActivation(){
 activationEpoch++;activationTicket='';$('activationStart').reset();$('activationFinish').reset();$('activationKey').value='';$('activationLabel').value='';show('activationStart',true);show('activationFinish',false);show('activationPanel',false);show('loginForm',true);show('openActivation',true);say('activationMsg','');
}
$('openActivation').onclick=()=>{
 clearActivation();$('loginForm').reset();setLoginPasswordVisibility(false);say('loginMsg','');show('loginForm',false);show('openActivation',false);show('activationPanel',true);$('activationUser').focus();
};
$('cancelActivation').onclick=()=>{clearActivation();say('loginMsg','Jika kode aktivasi sudah dipakai, minta kode baru kepada administrator.');};
$('activationStart').onsubmit=async e=>{
 e.preventDefault();const btn=e.currentTarget.querySelector('button[type=submit]');btn.disabled=true;
 const user=$('activationUser').value.trim().toLowerCase(),epoch=activationEpoch;
 try{
  const r=await api('/api/mfa/activate/start','POST',{user,password:$('activationTemp').value,code:$('activationCode').value.trim()});
  if(activationEpoch!==epoch||$('activationPanel').hidden)return;
  activationTicket=r.ticket;$('activationKey').value=r.setupKey;$('activationLabel').value='SIAP V1 ('+user+')';show('activationStart',false);show('activationFinish',true);say('activationMsg','Daftarkan autentikator, lalu buat password pribadi.');
 }catch(e){if(activationEpoch===epoch&&!$('activationPanel').hidden)say('activationMsg',e.message);}
 finally{$('activationTemp').value='';$('activationCode').value='';btn.disabled=false;}
};
$('activationFinish').onsubmit=async e=>{
 e.preventDefault();const btn=e.currentTarget.querySelector('button[type=submit]'),epoch=activationEpoch;btn.disabled=true;
 try{
  if(!activationTicket)throw Error('Aktivasi baru diperlukan.');
  if($('activationNew').value!==$('activationAgain').value)throw Error('Konfirmasi password tidak sama.');
  await api('/api/mfa/activate/finish','POST',{ticket:activationTicket,password:$('activationNew').value,otp:$('activationOtp').value});
  if(activationEpoch!==epoch)return;clearActivation();say('loginMsg','MFA aktif. Login dengan password baru dan kode OTP berikutnya setelah kode berubah.');
 }catch(e){if(activationEpoch===epoch&&!$('activationPanel').hidden)say('activationMsg',e.message);}
 finally{$('activationNew').value='';$('activationAgain').value='';$('activationOtp').value='';btn.disabled=false;}
};
window.addEventListener('pagehide',clearActivation);
window.addEventListener('pagehide',clearAccountSecrets);
// E-jurnal KBM: do not call geolocation except after explicit user action.
let kbmRoomTarget=null,kbmRoomCheckTimer=null,kbmRoomCheckEpoch=0;
let kbmData=null,kbmTarget=null,kbmCamera=null,kbmStarting=null,kbmStopping=null,kbmEpoch=0,kbmReviewTarget=null,kbmReq=0;
const kbmIsTeacher=()=>['teacher','subject_teacher'].includes(currentAccount?.role);
const kbmMayReview=()=>['admin','piket','attendance'].includes(currentAccount?.role)&&currentAccount?.siteRole==='primary';
const kbmPhaseLabel={in:'Check-in',mid:'Verifikasi tengah',out:'Check-out'};
const kbmLocLabel={within:'Dalam area',outside:'Di luar area',uncertain:'Akurasi/area belum pasti',unavailable:'Lokasi tidak tersedia'};
const kbmRoomCheckLabel={verified:'Kode ruang & area tercatat',review:'Area belum terverifikasi — tinjau',pending:'Menunggu konfirmasi guru',expired:'Kode kedaluwarsa — tinjau'};
const kbmReviewLabel={confirmed:'Dikonfirmasi piket',excused:'Izin / penugasan lain',followup:'Perlu tindak lanjut'};
const kbmTime=s=>new Date(s).toLocaleString('id-ID',{timeZone:'Asia/Makassar',hour:'2-digit',minute:'2-digit',second:'2-digit'});
function kbmPosition(){return new Promise((resolve,reject)=>{if(!navigator.geolocation)return reject(Error('Lokasi tidak tersedia di perangkat ini.'));
 navigator.geolocation.getCurrentPosition(p=>resolve({lat:p.coords.latitude,lon:p.coords.longitude,accuracy:p.coords.accuracy}),()=>reject(Error('Lokasi ditolak, tidak tersedia, atau waktu permintaan habis.')), {enableHighAccuracy:true,maximumAge:0,timeout:15000});
});}
function kbmAction(label,fn,msg='kbmMsg'){const b=document.createElement('button');b.type='button';b.textContent=label;b.onclick=async()=>{b.disabled=true;try{await fn();}catch(e){say(msg,e.message);}finally{b.disabled=false;}};return b;}
function kbmEl(tag,t,cl){const el=document.createElement(tag);el.textContent=t;if(cl)el.className=cl;return el;}
async function kbmLoadConfig(loadArea=true){
 const r=await api('/api/kbm/config');if(tab!=='kbm')return;
 if(loadArea&&r.config){for(const [id,k] of [['kbmLat','latitude'],['kbmLon','longitude'],['kbmRadius','radius'],['kbmAccuracy','accuracy']])$(id).value=r.config[k];}
 for(const [id,list,lk,vk] of [['kbmTeacher',r.teachers,'display_name','id'],['kbmClass',r.classes,'name','name'],['kbmRoom',r.rooms.filter(x=>x.active),'name','id']]){
  const e=$(id),prev=e.value;e.replaceChildren(new Option('Pilih…',''),...list.map(o=>new Option(o[lk],o[vk])));if([...e.options].some(o=>o.value===prev))e.value=prev;
 }
 $('kbmRoomRows').replaceChildren();
 for(const r0 of r.rooms){
  const tr=document.createElement('tr');cell(tr,r0.name);cell(tr,r0.active?'Aktif':'Diarsipkan');const a=cell(tr,'');
  const buttons=kbmEl('div','','actions');
  const action=(label,fn)=>kbmAction(label,fn,'kbmRoomMsg');
  buttons.append(action('Edit',()=>{kbmRoomTarget=r0.id;$('kbmRoomName').value=r0.name;say('kbmRoomSave','Simpan perubahan');show('kbmRoomCancel',true);say('kbmRoomMsg','Edit nama ruang: '+r0.name);$('kbmRoomName').focus();}));
  if(r0.active){
   buttons.append(action('QR / cetak',async()=>{const r=await api('/api/kbm/rooms/'+r0.id+'/qr');say('kbmQrName',r.name);say('kbmQrCode',r.code);$('kbmQrImg').src=r.qr;$('kbmQrDialog').showModal();}),
    action('Ganti QR',async()=>{if(confirm('QR lama tidak berlaku. Cetak label baru?')){await api('/api/kbm/rooms/'+r0.id+'/qr','POST',{});say('kbmRoomMsg','QR ruang diganti. Cetak label baru.');}}));
   const del=action('Hapus',async()=>{
    if(!confirm('Hapus ruang "'+r0.name+'"? Ruang tanpa jadwal dihapus permanen; ruang bersejarah diarsipkan tanpa menghapus riwayat. Ruang dengan jadwal aktif/mendatang tidak dapat dihapus.'))return;
    const result=await api('/api/kbm/rooms/'+r0.id,'DELETE',{});
    if(kbmRoomTarget===r0.id)kbmResetRoomEdit();
    await kbmLoadConfig(false);await kbmLoad();say('kbmRoomMsg',result.archived?'Ruang diarsipkan. Riwayat tetap tersedia.':'Ruang dihapus.');
   });del.classList.add('danger');buttons.append(del);
  }else{
   buttons.append(action('Aktifkan kembali',async()=>{
    if(!confirm('Aktifkan ruang "'+r0.name+'"? QR baru akan dibuat; cetak label baru.'))return;
    await api('/api/kbm/rooms/'+r0.id+'/activate','POST',{});await kbmLoadConfig(false);say('kbmRoomMsg','Ruang diaktifkan. Cetak QR baru.');
   }));
  }
  a.append(buttons);$('kbmRoomRows').append(tr);
 }

}
async function kbmEnter(){
 show('kbmAdmin',currentAccount.role==='admin'&&currentAccount.siteRole==='primary');
 $('kbmDay').value=currentAccount.day;$('kbmTo').value='';$('kbmStartDay').value=currentAccount.day;$('kbmStartDay').min=currentAccount.day;
 if(!$('kbmAdmin').hidden)await kbmLoadConfig();
 await kbmLoad();
}
async function kbmLoad(){
 const req=++kbmReq,day=$('kbmDay').value;
 const r=await api('/api/kbm/sessions?'+new URLSearchParams({day,to:$('kbmTo').value||day}));if(req!==kbmReq||tab!=='kbm')return;
 kbmData=r;say('kbmMsg',r.configured?'Jadwal '+r.day+(r.to&&r.to!==r.day?' s.d. '+r.to:'')+' · waktu WITA':'Area sekolah belum diatur; minta administrator mengaturnya.');
 const checks=s=>s.roomChecks||[],needs=s=>['Perlu verifikasi','Belum check-in'].includes(s.status)||checks(s).some(c=>['expired','review'].includes(c.state));
 const stats=[['Jadwal',r.rows.filter(s=>!s.cancelled).length],['Check-in tercatat',r.rows.filter(s=>s.events.some(e=>e.phase==='in')).length],['Tiga verifikasi lengkap',r.rows.filter(s=>s.status.startsWith('Lengkap')).length],['Sesi dengan bukti ruang',r.rows.filter(s=>checks(s).some(c=>c.state==='verified')).length],['Permintaan ruang aktif',r.rows.filter(s=>checks(s).some(c=>c.state==='pending')).length],['Sesi perlu ditinjau',r.rows.filter(needs).length]];
 $('kbmMetrics').replaceChildren(...stats.map(([l,v])=>{const el=document.createElement('div');el.className='metric';el.append(kbmEl('span',l),kbmEl('b',v));return el;}));
 $('kbmRows').replaceChildren();
 for(const s of r.rows){
  const art=kbmEl('article','','kbm-entry');const header=kbmEl('div','','kbm-entry-header');
  const title=kbmEl('div','');title.append(kbmEl('h3',s.subject+' · '+s.class_name),kbmEl('p',s.day+' · '+s.teacher_name+' · '+s.room_name+' · Jam '+s.period+' · '+s.starts+'–'+s.ends+' WITA','muted'));
  header.append(title,kbmEl('strong',s.status,'kbm-status '+(s.status.startsWith('Lengkap')?'kbm-ok':s.status==='Perlu verifikasi'||s.status==='Belum check-in'?'kbm-warn':'')));art.append(header);
  const steps=kbmEl('div','','kbm-steps');
  for(const phase of ['in','mid','out']){
   const e=s.events.find(x=>x.phase===phase),box=kbmEl('div','','kbm-step');box.append(kbmEl('strong',kbmPhaseLabel[phase]));
   if(e){box.append(kbmEl('span',kbmTime(e.recorded_at)),kbmEl('span',(e.qr_ok?'QR sesuai':'QR tidak terverifikasi')+' · '+kbmLocLabel[e.location_result]+(e.early?' · Pulang lebih awal':''),'muted'));if(phase==='in'&&Date.parse(e.recorded_at)>Date.parse(s.day+'T'+s.starts+':00+08:00')+600000)box.append(kbmEl('span','Check-in lewat toleransi 10 menit','muted'));if(e.note)box.append(kbmEl('p',e.note));}
   else box.append(kbmEl('span','Belum tercatat','muted'));
   steps.append(box);
  }art.append(steps);
  const roomBox=kbmEl('div','','kbm-room-evidence');roomBox.append(kbmEl('strong','Pemeriksaan ruang langsung'));
  if(!(s.roomChecks||[]).length)roomBox.append(kbmEl('p','Belum ada pemeriksaan ruang tambahan. Tiga verifikasi biasa tetap berlaku.','muted'));
  for(const c of s.roomChecks||[]){
   const item=kbmEl('div','','kbm-room-evidence-row');
   item.append(kbmEl('span',kbmRoomCheckLabel[c.state]||'Status tidak tersedia','kbm-status '+(c.state==='verified'?'kbm-ok':c.state==='pending'?'':'kbm-warn')),
    kbmEl('span','Piket: '+c.issuer_name+' · '+(c.verified_at?'Tercatat '+kbmTime(c.verified_at):'Batas '+kbmTime(c.expires_at))+' WITA'+(c.location_result?' · '+kbmLocLabel[c.location_result]:''),'muted'));
   roomBox.append(item);
  }
  art.append(roomBox);
  if(kbmIsTeacher()&&s.windows&&!s.cancelled){
   const w=s.windows;
   const winText='Check-in '+kbmTime(w.checkInFrom)+'–'+kbmTime(w.checkInUntil)+' · Tengah '+kbmTime(w.midFrom)+'–'+kbmTime(w.midUntil)+' · Check-out normal '+kbmTime(w.checkOutFrom)+'–'+kbmTime(w.checkOutUntil)+' WITA.';
   art.append(kbmEl('p',winText+' Verifikasi tengah juga harus ≥5 menit setelah check-in. Muat ulang jika waktu berubah.','muted'));
  }
  for(const v of s.reviews){art.append(kbmEl('p',kbmReviewLabel[v.outcome]+' · '+v.reviewer_name+' · '+kbmTime(v.reviewed_at)+' — '+v.note,'kbm-review'));}
  const actions=kbmEl('div','','actions kbm-row-actions');
  for(const phase of s.actions)actions.append(kbmAction(kbmPhaseLabel[phase],()=>kbmOpenEvent(s,phase)));
  if(s.canRequestRoomCheck)actions.append(kbmAction('QR verifikasi ruang',()=>kbmIssueRoomCheck(s)));
  if(s.canConfirmRoomCheck)actions.append(kbmAction('Konfirmasi ruang',()=>kbmOpenEvent(s,'room',s.canConfirmRoomCheck)));
  if(kbmMayReview()&&!s.cancelled&&Date.parse(r.now)>=Date.parse(s.day+'T'+s.starts+':00+08:00'))actions.append(kbmAction('Pemeriksaan piket',()=>kbmOpenReview(s)));
  if(currentAccount.role==='admin'&&currentAccount.siteRole==='primary'&&!s.cancelled&&!s.events.length&&!(s.roomChecks||[]).length&&Date.parse(r.now)<Date.parse(s.day+'T'+s.ends+':00+08:00'))actions.append(kbmAction('Batalkan jadwal',async()=>{if(confirm('Batalkan jadwal ini? Riwayat jadwal tetap tercatat.')){await api('/api/kbm/sessions/'+s.id+'/cancel','POST',{});await kbmLoad();}}));
  art.append(actions);$('kbmRows').append(art);
 }
 if(!r.rows.length)$('kbmRows').append(kbmEl('p','Tidak ada jadwal pada tanggal ini.','muted'));
}
async function kbmForm(e,operation,msg='kbmMsg'){e.preventDefault();const btn=e.currentTarget.querySelector('button[type=submit],button:not([type])');if(btn)btn.disabled=true;try{await operation();}catch(e){say(msg,e.message);}finally{if(btn)btn.disabled=false;}}
$('kbmConfig').onsubmit=e=>kbmForm(e,async()=>{await api('/api/kbm/config','PUT',{latitude:Number($('kbmLat').value),longitude:Number($('kbmLon').value),radius:Number($('kbmRadius').value),accuracy:Number($('kbmAccuracy').value)});await kbmLoad();say('kbmMsg','Area sekolah disimpan.');});
$('kbmCenter').onclick=async()=>{if(!confirm('Ambil koordinat perangkat saat ini sebagai titik pusat sekolah? Gunakan hanya ketika berada di sekolah.'))return;try{const p=await kbmPosition();$('kbmLat').value=p.lat;$('kbmLon').value=p.lon;say('kbmMsg','Titik diisi. Perkiraan akurasi '+Math.round(p.accuracy)+' m. Periksa dan simpan area.');}catch(e){say('kbmMsg',e.message);}};
function kbmResetRoomEdit(){kbmRoomTarget=null;$('kbmRoomForm').reset();say('kbmRoomSave','Tambah ruang');show('kbmRoomCancel',false);}
$('kbmRoomCancel').onclick=()=>{kbmResetRoomEdit();say('kbmRoomMsg','Edit dibatalkan.');};
$('kbmRoomForm').onsubmit=e=>kbmForm(e,async()=>{
 const target=kbmRoomTarget,b={name:$('kbmRoomName').value};
 if(target)await api('/api/kbm/rooms/'+target,'PUT',b);else await api('/api/kbm/rooms','POST',b);
 kbmResetRoomEdit();await kbmLoadConfig(false);await kbmLoad();say('kbmRoomMsg',target?'Nama ruang diperbarui. QR tetap berlaku; riwayat tidak berubah.':'Ruang ditambahkan.');
},'kbmRoomMsg');
$('kbmSchedule').onsubmit=e=>kbmForm(e,async()=>{const b={teacher_id:+$('kbmTeacher').value,class_name:$('kbmClass').value,room_id:$('kbmRoom').value,subject:$('kbmSubject').value,period:$('kbmPeriod').value,day:$('kbmStartDay').value,starts:$('kbmStart').value,ends:$('kbmEnd').value,repeat:+$('kbmRepeat').value};const r=await api('/api/kbm/sessions','POST',b);$('kbmDay').value=b.day;$('kbmTo').value='';await kbmLoad();say('kbmMsg',r.created+' jadwal ditambahkan.');});
$('kbmRefresh').onclick=()=>kbmLoad().catch(e=>say('kbmMsg',e.message));$('kbmDay').onchange=()=>{if($('kbmTo').value&&$('kbmTo').value<$('kbmDay').value)$('kbmTo').value='';$('kbmRefresh').onclick();};$('kbmTo').onchange=$('kbmRefresh').onclick;
$('kbmMonth').onclick=()=>{const day=$('kbmDay').value||currentAccount.day,[y,m]=day.split('-').map(Number);if(!y||!m)return;const last=new Date(Date.UTC(y,m,0)).getUTCDate();$('kbmDay').value=day.slice(0,7)+'-01';$('kbmTo').value=day.slice(0,7)+'-'+String(last).padStart(2,'0');$('kbmRefresh').onclick();};
function kbmClearRoomCheckCode(){clearTimeout(kbmRoomCheckTimer);kbmRoomCheckTimer=null;$('kbmRoomCheckImg').removeAttribute('src');show('kbmRoomCheckImg',false);$('kbmRoomCheckCode').value='';}
async function kbmIssueRoomCheck(s){
 if(!confirm('Saya berada langsung di '+s.room_name+' dan akan memperlihatkan QR sementara kepada guru yang dijadwalkan di ruangan ini. Lanjutkan? Jika tidak, gunakan pemeriksaan manual.'))return;
 const epoch=++kbmRoomCheckEpoch;
 const r=await api('/api/kbm/sessions/'+s.id+'/room-check','POST',{inRoom:true});
 if(tab!=='kbm'||epoch!==kbmRoomCheckEpoch)return;
 kbmClearRoomCheckCode();say('kbmRoomCheckIdentity',s.teacher_name+' · '+s.room_name+' · '+s.subject);
 say('kbmRoomCheckExpiry','Berlaku sampai '+kbmTime(r.expires_at)+' WITA');
 $('kbmRoomCheckImg').src=r.qr;show('kbmRoomCheckImg',true);$('kbmRoomCheckCode').value=r.code;$('kbmRoomCheckDialog').showModal();
 // Use server time remaining rather than trusting the handset wall clock.
 kbmRoomCheckTimer=setTimeout(()=>{kbmClearRoomCheckCode();say('kbmRoomCheckExpiry','Kode kedaluwarsa. Tutup dan muat ulang.');},Math.max(0,r.remainingMs||0));
 await kbmLoad();
}
$('kbmRoomCheckClose').onclick=()=>$('kbmRoomCheckDialog').close();
$('kbmRoomCheckDialog').onclose=()=>{kbmRoomCheckEpoch++;kbmClearRoomCheckCode();};
function kbmOpenEvent(s,phase,checkId=null){
 kbmTarget={id:s.id,phase,checkId};kbmEpoch++;$('kbmEventForm').reset();say('kbmEventTitle',phase==='room'?'Konfirmasi ruang langsung':kbmPhaseLabel[phase]);show('kbmNoteLabel',phase!=='room');say('kbmCodeLabel',phase==='room'?'Kode QR sementara dari piket':'Kode QR ruang');$('kbmCode').placeholder=phase==='room'?'Scan QR sementara':'Scan QR atau ketik kode pada label';say('kbmEventIdentity',s.subject+' · '+s.class_name+' · '+s.room_name);$('kbmNote').required=phase==='in';$('kbmNote').placeholder=phase==='in'?'Tujuan pembelajaran (wajib)':'Catatan pembelajaran (opsional)';say('kbmEventMsg','');$('kbmEventDialog').showModal();
}
async function kbmStopCamera(){
 if(kbmStopping)return kbmStopping;
 const camera=kbmCamera,starting=kbmStarting;kbmCamera=null;
 kbmStopping=(async()=>{if(starting)await starting.catch(()=>{});
 if(camera){try{await camera.stop();}catch{}try{camera.clear();}catch{}}
 show('kbmCamera',false);})();
 try{await kbmStopping;}finally{kbmStopping=null;}
}
$('kbmScan').onclick=async()=>{
 if(kbmCamera||kbmStopping||kbmStarting||!kbmTarget)return;
 const epoch=kbmEpoch;
 try{show('kbmCamera',true);const c=new Html5Qrcode('kbmCamera');kbmCamera=c;
  kbmStarting=c.start({facingMode:'environment'},{fps:8,qrbox:220},value=>{if(kbmEpoch!==epoch||!kbmTarget)return;const valid=kbmTarget.phase==='room'?/^SIAPKBM-CHECK-[a-f0-9]{40}$/.test(value):/^SIAPKBM-[a-f0-9]{36}$/.test(value);if(!valid){say('kbmEventMsg',kbmTarget.phase==='room'?'Scan QR sementara dari piket.':'Scan QR tetap pada label ruang.');return;}$('kbmCode').value=value;void kbmStopCamera();});
  await kbmStarting;if(kbmEpoch!==epoch)await kbmStopCamera();
 }catch(e){say('kbmEventMsg','Kamera tidak tersedia. Ketik kode pada label ruang.');await kbmStopCamera();}finally{kbmStarting=null;}
};
$('kbmEventForm').onsubmit=async e=>{
 e.preventDefault();if(!kbmTarget||$('kbmSend').disabled)return;
 const target={...kbmTarget},epoch=kbmEpoch,skipLocation=$('kbmNoLocation').checked,requestReview=$('kbmReviewFallback').checked||skipLocation,body={phase:target.phase,note:$('kbmNote').value,code:$('kbmCode').value.trim(),confirmed:$('kbmConfirm').checked,requestReview,location:null};
 if(!body.confirmed){say('kbmEventMsg','Konfirmasi bahwa catatan sesuai keadaan sebenarnya.');return;}
 $('kbmSend').disabled=true;say('kbmEventMsg',skipLocation?'Mengirim tanpa lokasi…':'Memeriksa lokasi…');
 try{await kbmStopCamera();if(!skipLocation){try{body.location=await kbmPosition();}catch(e){if(!requestReview)throw e;}}
 if(epoch!==kbmEpoch||!$('kbmEventDialog').open||tab!=='kbm')return;
 const r=await api('/api/kbm/sessions/'+target.id+(target.phase==='room'?'/room-check/'+target.checkId:'/event'),'POST',body);if(epoch!==kbmEpoch)return;$('kbmEventDialog').close();await kbmLoad();say('kbmMsg',r.needsReview?'Catatan disimpan; piket perlu memeriksa.':'Catatan verifikasi disimpan.');
 }catch(e){if(epoch===kbmEpoch)say('kbmEventMsg',e.message);}finally{body.location=null;$('kbmSend').disabled=false;}
};
$('kbmEventClose').onclick=()=>$('kbmEventDialog').close();
$('kbmEventDialog').onclose=()=>{kbmEpoch++;kbmTarget=null;$('kbmEventForm').reset();void kbmStopCamera();};
function kbmOpenReview(s){kbmReviewTarget=s.id;$('kbmReviewForm').reset();say('kbmReviewIdentity',s.teacher_name+' · '+s.subject+' · '+s.class_name+' · '+s.day);say('kbmReviewMsg','');$('kbmReviewDialog').showModal();}
$('kbmReviewForm').onsubmit=e=>kbmForm(e,async()=>{if(!kbmReviewTarget)return;await api('/api/kbm/sessions/'+kbmReviewTarget+'/review','POST',{outcome:$('kbmOutcome').value,note:$('kbmReviewNote').value});$('kbmReviewDialog').close();await kbmLoad();say('kbmMsg','Hasil pemeriksaan disimpan.');},'kbmReviewMsg');
$('kbmReviewClose').onclick=()=>$('kbmReviewDialog').close();$('kbmReviewDialog').onclose=()=>{kbmReviewTarget=null;$('kbmReviewForm').reset();};
$('kbmQrClose').onclick=()=>$('kbmQrDialog').close();$('kbmQrDialog').onclose=()=>{$('kbmQrImg').removeAttribute('src');say('kbmQrCode','');};
async function kbmClose(){kbmRoomCheckEpoch++;kbmClearRoomCheckCode();kbmResetRoomEdit();say('kbmRoomMsg','');kbmReq++;kbmEpoch++;for(const id of ['kbmEventDialog','kbmReviewDialog','kbmQrDialog','kbmRoomCheckDialog'])if($(id).open)$(id).close();await kbmStopCamera();kbmData=null;}
$('kbmQrPrint').onclick=()=>{document.body.classList.add('print-kbm-qr');window.print();document.body.classList.remove('print-kbm-qr');};
$('kbmPrint').onclick=()=>{document.body.classList.add('print-kbm');window.print();document.body.classList.remove('print-kbm');};
$('kbmCsv').onclick=()=>{
 if(!kbmData)return;const esc=x=>{let s=String(x??'');if(/^[\s]*[=+\-@]/.test(s)||/^[\t\r\n]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"';};
 const rows=[['Tanggal','Guru','Rombel','Ruang','Mapel','Jam ke','Mulai','Selesai','Status verifikasi','Check-in WITA','Tengah WITA','Check-out WITA','Tujuan pembelajaran','Catatan akhir','Rincian verifikasi','Pemeriksaan ruang langsung','Pemeriksaan piket']];
 for(const s of kbmData.rows){const e=p=>s.events.find(v=>v.phase===p),time=p=>e(p)?kbmTime(e(p).recorded_at):'';rows.push([s.day,s.teacher_name,s.class_name,s.room_name,s.subject,s.period,s.starts,s.ends,s.status,time('in'),time('mid'),time('out'),e('in')?.note,e('out')?.note,s.events.map(v=>kbmPhaseLabel[v.phase]+': '+kbmLocLabel[v.location_result]+'; QR '+(v.qr_ok?'sesuai':'belum')+(v.early?'; awal':'' )).join(' | '),(s.roomChecks||[]).map(c=>kbmRoomCheckLabel[c.state]+' - '+c.issuer_name+' - '+kbmTime(c.verified_at||c.expires_at)+(c.location_result?' - '+kbmLocLabel[c.location_result]:'')).join(' | '),s.reviews.map(v=>kbmReviewLabel[v.outcome]+' - '+v.reviewer_name+' - '+v.note).join(' | ')]);}
 const url=URL.createObjectURL(new Blob(['\ufeff'+rows.map(r=>r.map(esc).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'}));const a=document.createElement('a');a.href=url;a.download='SIAP-KBM-'+kbmData.day+(kbmData.to&&kbmData.to!==kbmData.day?'_'+kbmData.to:'')+'.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
};
window.addEventListener('pagehide',()=>{kbmEpoch++;kbmRoomCheckEpoch++;kbmClearRoomCheckCode();void kbmStopCamera();});

loadDeploymentInfo();
enter().catch(()=>{});

async function refreshBackupV1(){const b=await api('/api/backup-status');say('backupV1Status','Perkiraan ukuran total database PostgreSQL: '+(b.databaseBytes/1000000).toFixed(2)+' MB (termasuk overhead).');}

async function batchImport(url,rows){const out={inserted:0,skipped:0,errors:[],duplicates:[]};for(let i=0;i<rows.length;i+=50){let r;try{r=await api(url,'POST',{rows:rows.slice(i,i+50)});}catch(e){throw Error('Impor berhenti setelah '+i+' baris diproses; '+e.message+' — ulangi file, duplikat akan dilewati.');}out.inserted+=r.inserted;out.skipped+=r.skipped;for(const field of ['errors','duplicates'])for(const e of r[field]||[])out[field].push({...e,row:e.row+i});}return out;}
