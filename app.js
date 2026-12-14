/* Waymark cloud edition — private Supabase Auth + RLS data + private Storage. */
const $=s=>document.querySelector(s); const el=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e};
const escapeHTML=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const uid=()=>Math.random().toString(36).slice(2,11)+Date.now().toString(36);
const fmt=d=>new Date(d+'T12:00:00').toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric'});const ym=d=>d.slice(0,7);
// Expand trip boundaries to cover every saved journey step; never shorten dates automatically.
function expandTripDates(t){let changed=false;for(const leg of t.legs||[]){const d=leg.date;if(!/^\d{4}-\d{2}-\d{2}$/.test(d||''))continue;if(!t.start||d<t.start){t.start=d;changed=true}if(!t.end||d>t.end){t.end=d;changed=true}}return changed}
// One-time consolidation: keep existing per-step tasks when removing step checklists.
// Retain the source journey label so the context is not lost.
function consolidateStepTasks(t){
  let changed=false;
  if(!Array.isArray(t.tasks)){t.tasks=[];changed=true}
  const existingIds=new Set(t.tasks.map(task=>task.id));
  for(const leg of t.legs||[]){
    if(!Array.isArray(leg.tasks)||!leg.tasks.length)continue;
    for(const task of leg.tasks){
      if(existingIds.has(task.id))continue;
      t.tasks.push({...task,text:(task.text||'Task')+' ('+(leg.title||'Journey step')+')'});
      existingIds.add(task.id);
    }
    leg.tasks=[];
    changed=true;
  }
  return changed;
}
function preserveJourneySections(t){let changed=false;for(const leg of t.legs||[]){if(leg.journey!=='outbound'&&leg.journey!=='return'){leg.journey=journeyOf(t,leg);changed=true}}return changed}
const seed=()=>[{id:uid(),name:'Madrid & Valencia',destination:'Spain',start:'2026-12-04',end:'2026-12-07',status:'upcoming',legs:[{id:uid(),type:'bus',title:'Coach to airport',from:'Central London',to:'Stansted Airport',date:'2026-12-04',time:'03:18',arrival:'05:00',details:'Check coach stop and live status',tasks:[{id:uid(),text:'Save coach ticket',done:false}],documents:[]},{id:uid(),type:'plane',title:'Flight to Madrid',from:'Stansted',to:'Madrid',date:'2026-12-04',time:'06:15',arrival:'09:20',details:'Arrival time is local. Allow time for security and baggage.',tasks:[{id:uid(),text:'Check in online',done:false},{id:uid(),text:'Confirm baggage allowance',done:false}],documents:[]},{id:uid(),type:'train',title:'Train to Valencia',from:'Madrid',to:'Valencia',date:'2026-12-05',time:'07:15',arrival:'09:15',details:'Illustrative rail connection',tasks:[],documents:[]},{id:uid(),type:'plane',title:'Flight home',from:'Valencia',to:'London',date:'2026-12-07',time:'11:10',arrival:'13:10',details:'Arrival time is London local time',tasks:[{id:uid(),text:'Save return boarding pass',done:false}],documents:[]}]}];
let trips=[],currentTrip=null,currentLeg=null,view='overview',month=new Date(),annualYear=new Date().getFullYear();
let bankHolidays=new Map();
async function loadBankHolidays(){
  // Official England & Wales calendar, including substitute bank holidays.
  try{
    const cached=localStorage.getItem('tripplan-ew-bank-holidays');
    if(cached){const data=JSON.parse(cached);bankHolidays=new Map(data.map(e=>[e.date,e.title]));}
  }catch(e){console.warn('Bank holiday cache unavailable',e)}
  try{
    const response=await fetch('https://www.gov.uk/bank-holidays.json');
    if(!response.ok)throw Error('Bank holiday request failed');
    const json=await response.json();
    const events=json['england-and-wales']?.events||[];
    if(!Array.isArray(events)||!events.length)throw Error('Bank holiday data unavailable');
    bankHolidays=new Map(events.map(e=>[e.date,e.title]));
    try{localStorage.setItem('tripplan-ew-bank-holidays',JSON.stringify(events.map(e=>({date:e.date,title:e.title}))))}catch(e){}
    if(cloudUser&&(view==='overview'||view==='annual')&&!currentTrip)render();
  }catch(e){console.warn('Bank holidays unavailable; keeping cached dates',e)}
}

let name='Traveller',email='',fileTarget=null,cloudUser=null,client=null,writeQueue=Promise.resolve(),loadingUser=false;
const cfg=window.WAYMARK_CONFIG||{};
const configured=Boolean(cfg.supabaseUrl&&cfg.supabasePublishableKey&&!cfg.supabaseUrl.includes('YOUR_'));
let state=null, ready=false, busy=false, failed=false, verified=false
const storageKey=id=>'waymark-phone:'+id
const authKey=configured?"sb-"+new URL(cfg.supabaseUrl).hostname.split(".")[0]+"-auth-token":""
function persist(){
  if(!state.local)return
  try{
    localStorage.setItem(storageKey(state.id),JSON.stringify(state))
    failed=false
  }catch{
    failed=true
    alert('Phone storage unavailable. Keep this window open until synced.')
  }
}
function stateChip(){
  if(!state)return
  const online=navigator.onLine
  const label=state.remote?'Conflict · sync paused':state.dirty?
    (state.local&&!failed?'Saved on phone · pending sync':'Unsynced · keep open'):
    (online&&verified?'Synced':'Last synced copy')
  $('.local-chip').textContent=online?'Online':'Offline'
  $('#flight span').textContent=[label,state.local?(failed?'Phone copy failed':ready?'Ready offline':'Offline setup incomplete'):'No phone copy','Documents online only'].join(' · ')
  $('#phone').textContent=state.local?'Remove phone copy':'Make trips available offline'
  $('#phone').disabled=state.local?state.dirty:(!ready||!verified||!online)
  $('#review').style.display=state.remote?"":"none"
}
$('#phone').onclick=()=>{
  if(state.local){
    localStorage.removeItem(storageKey(state.id))
    state.local=false
  }else{
    if(!confirm('Save all trips, notes and document names on this device? Anyone with access to this browser can read them. Files stay online.'))return
    state.local=true
    persist()
    navigator.storage?.persist?.().catch(()=>{})
  }
  stateChip()
}
$('#review').onclick=()=>{
  const s=state, other=s.remote
  modal('Another device changed your trips',`<p>Compare and copy any details first. Your choice replaces the entire other trip list.</p>
    <details><summary>This device</summary><pre style="white-space:pre-wrap">${escapeHTML(JSON.stringify(trips,null,2))}</pre></details>
    <details><summary>Cloud</summary><pre style="white-space:pre-wrap">${escapeHTML(JSON.stringify(other.trips,null,2))}</pre></details>
    <button class="btn ghost" id="use-cloud">Use cloud</button> <button class="btn primary" id="use-phone">Use this device</button>`)
  for(const local of [true,false])$(local?'#use-phone':'#use-cloud').onclick=()=>{
    if(s!==state||!confirm(local?'Replace all cloud trips with this copy?':'Discard all pending changes on this device?'))return
    s.base=other.updated_at
    s.remote=null
    if(!local){s.dirty=false;s.trips=trips=other.trips;currentTrip=null;render()}
    closeModal();persist();stateChip();sync()
  }
}
async function readCloud(id){
  const {data,error}=await client.from('waymark_workspaces').select('trips,updated_at').eq('user_id',id).maybeSingle()
  if(error)throw error
  return data||{trips:[],updated_at:null}
}
// Postgres JSONB can return keys in a different order after a lost acknowledgement.
function canonical(value){
  return JSON.stringify(value,(_,v)=>v&&typeof v==='object'&&!Array.isArray(v)
    ?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v)
}
async function sync(){
  const s=state
  if(!s||busy||!verified||!navigator.onLine||!s.dirty||s.remote)return
  busy=true
  try{
    while(s===state&&s.dirty&&navigator.onLine){
      const snapshot=structuredClone(trips), stamp=new Date(Math.max(Date.now(),Date.parse(s.base||0)+1)).toISOString()
      const table=client.from('waymark_workspaces')
      const values={trips:snapshot,updated_at:stamp}
      const query=s.base?table.update(values).eq('user_id',s.id).eq('updated_at',s.base):table.insert({...values,user_id:s.id})
      const {data,error}=await query.select('updated_at').maybeSingle()
      if(error&&error.code!=='23505')throw error
      if(s!==state)return
      if(!data){
        const remote=await readCloud(s.id)
        if(s!==state)return
        if(canonical(remote.trips)===canonical(snapshot)){
          s.base=remote.updated_at
          s.dirty=canonical(snapshot)!==canonical(trips)
          persist()
          continue
        }
        s.remote=remote
        persist()
        break
      }
      s.base=data.updated_at
      s.dirty=JSON.stringify(snapshot)!==JSON.stringify(trips)
      persist()
    }
  }catch{toast('Sync pending. Will retry when connected.')}
  finally{busy=false;stateChip()}
}
function save(){
  if(!state)throw Error('Sign in required')
  state.trips=trips
  state.dirty=true
  persist();stateChip()
  writeQueue=sync()
  return state.local&&!failed?Promise.resolve():writeQueue
}
function restore(){
  try{
    const user=JSON.parse(localStorage.getItem(authKey))?.user
    const saved=user&&JSON.parse(localStorage.getItem(storageKey(user.id)))
    if(saved?.id&&saved.id===user.id){
      state=saved;trips=state.trips;cloudUser=user
      name=user.email?.split('@')[0]||'Traveller'
      showApp();stateChip()
    }
  }catch{}
}
async function startSession(user){
  if(loadingUser||verified&&state?.id===user.id)return
  loadingUser=true
  if(state?.id!==user.id){
    verified=false;state=null;trips=[];currentTrip=null;closeModal();$('#app').classList.add('hidden')
  }
  cloudUser=user;name=user.user_metadata?.full_name||user.email?.split('@')[0]||'Traveller';email=user.email||''
  try{
    const local=state||JSON.parse(localStorage.getItem(storageKey(user.id)))
    const row=local?.dirty?null:await readCloud(user.id)
    if(cloudUser!==user)return
    verified=true
    if(local?.dirty){state=local;trips=state.trips;showApp();stateChip();sync();return}
    trips=row.trips
    state={id:user.id,trips,local:!!local,base:row.updated_at,dirty:false}
    const changed=trips.reduce((prev,t)=>{
      const a=preserveJourneySections(t),b=expandTripDates(t),c=consolidateStepTasks(t)
      return prev||a||b||c
    },false)
    persist();showApp();stateChip()
    if(changed)save()
  }catch{
    $('#auth-message').textContent='Could not load private workspace. Check connection.'
  }finally{loadingUser=false}
}
function reconnect(){
  stateChip()
  if(!navigator.onLine)return
  if(!client)boot()
  else if(!verified&&cloudUser)startSession(cloudUser)
  else sync()
}
async function boot(){
  loadBankHolidays();
  if(!configured){$('#auth-message').textContent='Cloud setup required: configure a dedicated Supabase project first. See README.';$('#auth-submit').disabled=true;return}
  try{
    const sdk=await import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.49.1/+esm');
    client=sdk.createClient(cfg.supabaseUrl,cfg.supabasePublishableKey,{auth:{autoRefreshToken:true,persistSession:true,detectSessionInUrl:true}});
    client.auth.onAuthStateChange((event,session)=>{
      if(event==='PASSWORD_RECOVERY'){queueMicrotask(()=>showPasswordRecovery());}
      if(event==='SIGNED_OUT') {state=null;verified=false;closeModal();$('#content').replaceChildren();cloudUser=null;trips=[];currentTrip=null;$('#app').classList.add('hidden');$('#auth').classList.remove('hidden');stateChip()}
      else if(session?.user&&(event==='SIGNED_IN'||event==='INITIAL_SESSION'||event==='USER_UPDATED')){
        queueMicrotask(()=>startSession(session.user));
      }
    });
    const {data,error}=await client.auth.getUser();if(error&&error.name!=='AuthSessionMissingError')console.warn('Auth:',error.message);
    if(data?.user)await startSession(data.user)
  }catch(e){$('#auth-message').textContent='Unable to load authentication. Check the configuration or your internet connection.';console.error(e)}
}
function toast(s){$('#toast').textContent=s;$('#toast').classList.remove('hidden');clearTimeout(window.__toast);window.__toast=setTimeout(()=>$('#toast').classList.add('hidden'),2700)}
function modal(title,content){$('#modal-title').textContent=title;$('#modal-content').innerHTML=content;$('#modal-overlay').classList.remove('hidden')};function closeModal(){$('#modal-overlay').classList.add('hidden')}
$('#close-modal').onclick=closeModal;$('#modal-overlay').addEventListener('click',e=>{if(e.target===$('#modal-overlay'))closeModal()});
function showPasswordRecovery(){
  modal('Set a new password',`<form id="recover-form"><div class="input-wrap"><label>New password</label><input type="password" id="new-password" required minlength="8" autocomplete="new-password"></div><button class="btn primary">Update password</button></form>`);
  $('#recover-form').onsubmit=async e=>{e.preventDefault();const password=$('#new-password').value;const {error}=await client.auth.updateUser({password});if(error){toast(error.message);return}closeModal();toast('Password updated')};
}
function authMode(mode){$('#auth-submit').textContent=mode==='reset'?'Send reset email →':'Sign in';$('#password-wrap').classList.toggle('hidden',mode==='reset');$('#tab-signup').classList.toggle('hidden',mode==='reset');$('#tab-login').classList.toggle('hidden',mode!=='reset');$('#forgot').classList.toggle('hidden',mode==='reset');$('#auth-mode').value=mode;$('#auth-message').textContent=''}
$('#tab-login').onclick=()=>authMode('login');$('#tab-signup').onclick=()=>{authMode('signup');$('#auth-form').requestSubmit()};$('#forgot').onclick=()=>authMode('reset');
$('#auth-submit').addEventListener('click',()=>{if($('#auth-mode').value!=='reset')$('#auth-mode').value='login'});
$('#auth-form').onsubmit=async e=>{
  e.preventDefault();if(!client)return;
  const mode=$('#auth-mode').value,mail=$('#auth-email').value.trim(),password=$('#auth-password').value;
  $('#auth-submit').disabled=true;$('#auth-message').textContent='Working…';
  try{
    let error,data;
    if(mode==='signup')({error,data}=await client.auth.signUp({email:mail,password,options:{emailRedirectTo:location.origin}}));
    else if(mode==='reset')({error}=await client.auth.resetPasswordForEmail(mail,{redirectTo:location.origin}));
    else ({error,data}=await client.auth.signInWithPassword({email:mail,password}));
    if(error)throw error;
    $('#auth-message').textContent=mode==='reset'?'If the address is registered, a reset email will be sent.':mode==='signup'&&!data?.session?'Check your email to verify your account.':'Signed in.';
  }catch(err){$('#auth-message').textContent=err.message||'Authentication failed'}
  finally{$('#auth-submit').disabled=false}
};
function showApp(){$('#auth').classList.add('hidden');$('#app').classList.remove('hidden');$('#avatar').textContent=name[0].toUpperCase();$('#profile-name').textContent=name;render()}
$('#logout').onclick=async()=>{if(state?.dirty||!client||!navigator.onLine)return toast('Connect and sync before signing out');localStorage.removeItem(storageKey(state.id));try{await writeQueue;const {error}=await client.auth.signOut();if(error)throw error}catch(e){toast('Sign out failed: '+e.message)}};
$('#mobile-nav').onclick=()=>$('.sidebar').classList.toggle('open');$('#new-trip').onclick=()=>addTripModal();
$('#reset-demo').onclick=async()=>{if(!cloudUser)return;if(confirm('Delete all cloud trip metadata for your account? Remove attached documents first if you also want to delete their stored files.')){trips=[];await save();currentTrip=null;view='overview';render()}};
for(const b of document.querySelectorAll('.nav'))b.onclick=()=>{view=b.dataset.view;currentTrip=null;$('.sidebar').classList.remove('open');render()};
function setTitle(title,subtitle){$('#page-title').innerHTML=escapeHTML(title)+'<span class="brand-dot">.</span>';$('#page-subtitle').textContent=subtitle;for(const b of document.querySelectorAll('.nav'))b.classList.toggle('active',b.dataset.view===view)}
function render(){if(currentTrip){renderTrip();return}if(view==='documents')renderWallet();else if(view==='checklist')renderChecklist();else if(view==='annual')renderAnnualCalendar();else renderOverview()}
function monthLabel(){return month.toLocaleDateString('en-GB',{month:'long',year:'numeric'})}
function changeMonth(n){month=new Date(month.getFullYear(),month.getMonth()+n,1);render()}
function goToday(){const now=new Date();month=new Date(now.getFullYear(),now.getMonth(),1);currentTrip=null;view='overview';render()}
// Label travel days by their actual journey direction; avoid calling holiday days "Outbound".
function calendarTripLabel(t,date){
  const steps=(t.legs||[]).filter(l=>l.date===date);
  const directions=[...new Set(steps.map(l=>journeyOf(t,l)))];
  if(!directions.length){
    if(date===t.start)directions.push('outbound');
    else if(date===t.end)directions.push('return');
  }
  if(!directions.length)return t.name;
  return directions.map(d=>t.name+' ('+(d==='return'?'Return':'Outbound')+')').join(' · ');
}
function calendarHTML(){const year=month.getFullYear(),m=month.getMonth(),days=new Date(year,m+1,0).getDate(),offset=(new Date(year,m,1).getDay()+6)%7;let html='<div class="card-header"><h3>'+monthLabel()+'</h3><div class="calendar-nav"><button class="today-btn" type="button" data-today title="Jump to current month">Today</button><button class="icon-btn" data-month="-1" aria-label="Previous month">‹</button><button class="icon-btn" data-month="1" aria-label="Next month">›</button></div></div><div class="calendar-grid">';for(const d of ['M','T','W','T','F','S','S'])html+='<div class="dow">'+d+'</div>';for(let i=0;i<offset;i++)html+='<div class="date-cell empty"></div>';for(let i=1;i<=days;i++){const date=year+'-'+String(m+1).padStart(2,'0')+'-'+String(i).padStart(2,'0');const matching=trips.filter(t=>t.start<=date&&t.end>=date);const has=matching.length>0;const tripStatus=matching.some(t=>t.status!=='completed')?'planned':'completed';const today=new Date();const isToday=today.getFullYear()===year&&today.getMonth()===m&&today.getDate()===i;const holiday=bankHolidays.get(date);const weekend=(new Date(year,m,i).getDay()%6===0);const tripNames=matching.map(t=>calendarTripLabel(t,date)).join(' · ');const tooltip=[holiday,tripNames].filter(Boolean).join(' · ');const accessible=(isToday?'Today, ':'')+fmt(date)+(holiday?', '+holiday:'')+(has?', '+tripNames+' ('+tripStatus+')':'');html+='<button class="date-cell '+(has?'has-trip '+tripStatus+' ':'')+(isToday?'is-today ':'')+(weekend?'is-weekend ':'')+(holiday?'is-bank-holiday ':'')+'" data-date="'+date+'" aria-label="'+escapeHTML(accessible)+'"'+(isToday?' aria-current="date"':'')+(holiday?' title="'+escapeHTML(holiday)+'"':'')+(tooltip?' data-trip-tooltip="'+escapeHTML(tooltip)+'"':'')+'>'+i+(has?'<span class="dot"></span>':'')+(holiday?'<span class="holiday-mark" aria-hidden="true"></span>':'')+'</button>'}return html+'</div>'}
function bindCal(){for(const b of document.querySelectorAll('[data-today]'))b.onclick=goToday;for(const b of document.querySelectorAll('[data-month]'))b.onclick=()=>changeMonth(Number(b.dataset.month));for(const b of document.querySelectorAll('[data-date]'))b.onclick=()=>{const date=b.dataset.date;const matching=trips.filter(t=>t.start<=date&&t.end>=date);if(matching.length){currentTrip=matching[0].id;currentLeg=null;render()}else toast('No trip on '+fmt(date)+' — create one to get started')}}
function tripItem(t){return `<button class="trip-item" data-trip="${t.id}"><span class="trip-icon">✈</span><span class="trip-copy"><span class="trip-title">${escapeHTML(t.name)}</span><span class="trip-meta">${fmt(t.start)} – ${fmt(t.end)} · ${t.legs.length} journey steps</span></span><span class="badge ${t.status==='completed'?'complete':'planned'}">${t.status==='completed'?'Completed':'Planned'}</span></button>`}
function bindTrips(){document.querySelectorAll('[data-trip]').forEach(b=>b.onclick=()=>{currentTrip=b.dataset.trip;currentLeg=null;render()})}
function annualMonthHTML(year,m){
  const monthStart=`${year}-${String(m+1).padStart(2,'0')}-01`,monthEnd=`${year}-${String(m+1).padStart(2,'0')}-${String(new Date(year,m+1,0).getDate()).padStart(2,'0')}`;
  const monthTrips=trips.filter(t=>t.start<=monthEnd&&t.end>=monthStart);
  const days=new Date(year,m+1,0).getDate(),offset=(new Date(year,m,1).getDay()+6)%7;
  const label=new Date(year,m,1).toLocaleDateString('en-GB',{month:'long'});
  let daysHTML='<div class="annual-weekdays">'+['M','T','W','T','F','S','S'].map(d=>`<span>${d}</span>`).join('')+'</div><div class="annual-days">';
  for(let i=0;i<offset;i++)daysHTML+='<span class="annual-day annual-empty" aria-hidden="true"></span>';
  for(let day=1;day<=days;day++){
    const date=`${year}-${String(m+1).padStart(2,'0')}-${String(day).padStart(2,'0')}`;
    const matching=trips.filter(t=>t.start<=date&&t.end>=date);
    const status=matching.some(t=>t.status!=='completed')?'planned':'completed';
    const tripNames=matching.map(t=>t.name).join(' · ');
    const today=new Date(),isToday=today.getFullYear()===year&&today.getMonth()===m&&today.getDate()===day;
    const holiday=bankHolidays.get(date),weekend=(new Date(year,m,day).getDay()%6===0);
    const classes=`annual-day${matching.length?' has-trip '+status:''}${isToday?' is-today':''}${weekend?' is-weekend':''}${holiday?' is-bank-holiday':''}`;
    const accessible=[fmt(date),holiday,tripNames,matching.length?(status==='completed'?'completed':'planned'):''].filter(Boolean).join(', ');
    daysHTML+=`<span class="${classes}" aria-label="${escapeHTML(accessible)}"${holiday||tripNames?` title="${escapeHTML([holiday,tripNames].filter(Boolean).join(' · '))}"`:''}>${day}${matching.length?'<i aria-hidden="true"></i>':''}${holiday?'<b class="annual-holiday-mark" aria-hidden="true"></b>':''}</span>`;
  }
  const chips=monthTrips.map(t=>`<span class="annual-trip-chip ${t.status==='completed'?'completed':'planned'}"><i aria-hidden="true"></i>${escapeHTML(t.name)}</span>`).join('');
  return `<section class="annual-month"><h3 class="annual-month-title">${label}</h3>${daysHTML}</div>${chips?`<div class="annual-trip-chips">${chips}</div>`:'<p class="annual-empty-note">No trips</p>'}</section>`;
}
function renderAnnualCalendar(){
  setTitle('Annual Calendar','YOUR TRAVEL YEAR');
  const yearStart=`${annualYear}-01-01`,yearEnd=`${annualYear}-12-31`,yearTrips=trips.filter(t=>t.start<=yearEnd&&t.end>=yearStart);
  const completed=yearTrips.filter(t=>t.status==='completed').length,planned=yearTrips.length-completed;
  $('#content').innerHTML=`<div class="annual-intro"><div><div class="eyebrow">MY TRIP PLANS · ANNUAL CALENDAR</div><h2>${annualYear} at a glance</h2><p>Every planned and completed journey across the year.</p></div><div class="annual-year-nav"><button class="icon-btn" type="button" data-annual-year="-1" aria-label="Previous year">‹</button><strong>${annualYear}</strong><button class="icon-btn" type="button" data-annual-year="1" aria-label="Next year">›</button><button class="today-btn" type="button" data-annual-today>Current year</button></div></div><div class="annual-legend"><span><i class="annual-key planned"></i> Planned ${planned?`(${planned})`:''}</span><span><i class="annual-key completed"></i> Completed ${completed?`(${completed})`:''}</span><span><i class="annual-key holiday"></i> England &amp; Wales bank holiday</span><span><i class="annual-key weekend"></i> Weekend</span></div><div class="annual-grid">${Array.from({length:12},(_,m)=>annualMonthHTML(annualYear,m)).join('')}</div>`;
  document.querySelectorAll('[data-annual-year]').forEach(b=>b.onclick=()=>{annualYear+=Number(b.dataset.annualYear);render()});
  document.querySelector('[data-annual-today]').onclick=()=>{annualYear=new Date().getFullYear();render()};
}
function renderOverview(){
  setTitle('Monthly Calendar','YOUR TRAVEL WORKSPACE');
  const upcoming=trips.filter(t=>t.status!=='completed').sort((a,b)=>a.start.localeCompare(b.start));
  const archived=trips.filter(t=>t.status==='completed').sort((a,b)=>b.end.localeCompare(a.end));
  const t=upcoming[0];
  $('#content').innerHTML=`<div class="welcome"><div><h2>Your journeys at a glance</h2><p>One space for every connection, ticket and travel detail.</p></div></div>
    <div class="grid-main">
      <div><div class="card"><div id="calendar-holder">${calendarHTML()}</div><div class="helper"><span class="calendar-legend"><span class="legend-item"><i class="legend-dot trip-dot"></i> Trip</span><span class="legend-item"><i class="legend-dot bank-dot"></i> England &amp; Wales bank holiday</span><span class="legend-item"><i class="legend-dot weekend-dot"></i> Weekend</span></span></div></div></div>
      <div>
        <div class="upcoming-hero"><div class="eyebrow">NEXT ADVENTURE</div><h3>${t?escapeHTML(t.name):'Your next journey awaits'}</h3><p>${t?`${fmt(t.start)} – ${fmt(t.end)} · ${t.legs.length} steps ready to organise`:'Start a trip and build your first travel timeline.'}</p><button class="btn" id="hero-open">${t?'Open journey →':'Create a trip →'}</button></div>
        <div class="card">
          <div class="section-title"><h3>Upcoming &amp; Active</h3><span class="muted small">${upcoming.length} ${upcoming.length===1?'trip':'trips'}</span></div>
          <div class="trip-list">${upcoming.length?upcoming.map(tripItem).join(''):'<div class="archive-empty">No upcoming trips. Create a new trip to get started.</div>'}</div>
          <details class="trip-archive" id="trip-archive">
            <summary><span class="archive-heading"><span aria-hidden="true">▤</span> Trip Archive</span><span class="archive-summary-end"><span class="muted small">${archived.length} ${archived.length===1?'trip':'trips'}</span><span class="archive-chevron" aria-hidden="true">⌄</span></span></summary>
            <div class="trip-list archive-list">${archived.length?archived.map(tripItem).join(''):'<div class="archive-empty">Completed trips will appear here. Mark a trip as Completed using Edit trip &amp; dates.</div>'}</div>
          </details>
        </div>
      </div>
    </div>`;
  bindCal();bindTrips();
  $('#hero-open').onclick=()=>{if(t){currentTrip=t.id;currentLeg=null;render()}else addTripModal()};
}
function selectedTrip(){return trips.find(t=>t.id===currentTrip)}
function getLeg(t){return t.legs.find(l=>l.id===currentLeg)||t.legs[0]}
const legEmoji={plane:'✈',bus:'🚌',train:'▰',underground:'Ⓤ',car:'🚗',walk:'↟',taxi:'◆',other:'◉'};
// Existing steps retain their data. Legacy steps on the trip end date are shown as return travel.
function journeyOf(t,l){return l.journey==='return'||l.journey==='outbound'?l.journey:(t.end!==t.start&&l.date===t.end?'return':'outbound')}
function renderJourneySections(t,sorted,l){
  const stepHTML=x=>`<div class="leg"><div class="leg-time">${escapeHTML(x.time||'—')}<div class="muted small">${fmt(x.date).replace(/ 2026| 2027/g,'')}</div></div><div class="rail"></div><button class="leg-box ${l&&l.id===x.id?'on':''}" data-leg="${x.id}"><span style="text-align:left"><strong>${escapeHTML(x.title)}</strong>${x.travelStatus&&x.travelStatus!=='scheduled'?`<small class="status-text">${escapeHTML(x.travelStatus)}</small>`:''}<small>${escapeHTML(x.from)} → ${escapeHTML(x.to)}</small></span><span class="leg-icon">${legEmoji[x.type]||'◉'}</span></button></div>`;
  return ['outbound','return'].map(section=>{
    const items=sorted.filter(x=>journeyOf(t,x)===section);
    const isReturn=section==='return';
    const label=isReturn?'Return journey':'Outbound journey';
    const date=isReturn?t.end:t.start;
    const header='<div class="journey-section-header"><div><span class="journey-section-kicker">'+(isReturn?'HOMEWARD JOURNEY':'START OF YOUR TRIP')+'</span><h4>'+label+'</h4><span class="muted small">'+fmt(date)+' · '+items.length+' step'+(items.length===1?'':'s')+'</span></div><button class="btn ghost smallbtn" type="button" data-add-journey="'+section+'">＋ Add step</button></div>';
    const body=items.length?items.map(stepHTML).join(''):'<div class="journey-empty">No '+label.toLowerCase()+' steps yet. Use “Add step” to plan this part of your trip.</div>';
    return '<section class="journey-section journey-'+section+'">'+header+body+'</section>';
  }).join('');
}
function renderTrip(){const t=selectedTrip();if(!t){currentTrip=null;render();return}setTitle('Your journey','TRIP DETAILS');const sorted=t.legs.slice().sort((a,b)=>(a.date+' '+a.time).localeCompare(b.date+' '+b.time));if(!currentLeg&&sorted.length)currentLeg=sorted[0].id;const l=getLeg(t);const allTasks=t.tasks||[];const checked=allTasks.filter(x=>x.done).length;const progress=allTasks.length?Math.round(100*checked/allTasks.length):0;$('#content').innerHTML=`<button class="back" id="back">← Back to overview</button><div class="detail-head"><div><h2 class="detail-title">${escapeHTML(t.name)}</h2><div class="detail-sub">${escapeHTML(t.destination)} · ${fmt(t.start)} – ${fmt(t.end)}</div></div><div class="actions-row"><button class="btn ghost smallbtn" id="edit-trip">✎ Edit trip & dates</button><button class="btn primary smallbtn" id="add-leg">＋ Journey step</button><button class="btn ghost smallbtn" id="add-general-task">＋ Add general task</button></div></div><div class="detail-layout"><div class="card"><div class="card-header"><h3>Journey timeline</h3><span class="muted small">${sorted.length} steps</span></div>${sorted.length?renderJourneySections(t,sorted,l):'<div class="empty-state"><div class="big">✈</div><strong>No journey steps</strong>Start with your journey from home, or add a flight.</div>'}</div><div><div class="card"><div class="card-header"><h3>Trip readiness</h3><span class="badge">${progress}%</span></div><p class="muted small">${checked} of ${allTasks.length} trip tasks completed</p><div class="progress-bar"><div class="progress-fill" style="width:${progress}%"></div></div><div class="quick-note">✦ Keep tickets and travel details with each journey step. Manage all your tasks in To-do / Checklist.</div></div><div class="card" style="margin-top:20px" id="leg-detail"></div></div></div>`;$('#back').onclick=()=>{currentTrip=null;view='overview';render()};$('#add-leg').onclick=()=>legModal(t);$('#add-general-task').onclick=()=>generalTaskModal(t);document.querySelectorAll('[data-add-journey]').forEach(b=>b.onclick=()=>legModal(t,null,b.dataset.addJourney));$('#edit-trip').onclick=()=>addTripModal(t);document.querySelectorAll('[data-leg]').forEach(b=>b.onclick=()=>{currentLeg=b.dataset.leg;renderTrip()});renderLegPanel(t,l)}
let tab='docs';function renderLegPanel(t,l){const host=$('#leg-detail');if(!l){host.innerHTML='<div class="empty-state">Add a journey step to start saving tickets and travel details.</div>';return}host.innerHTML=`<div class="card-header"><div><div class="eyebrow">SELECTED STEP</div><h3 style="margin-top:8px">${escapeHTML(l.title)}</h3>${l.travelStatus&&l.travelStatus!=='scheduled'?`<span class="badge travel-${escapeHTML(l.travelStatus)}">${escapeHTML(l.travelStatus)}</span>`:''}</div><button class="btn ghost smallbtn" id="edit-leg">✎ Edit step</button></div><div class="tab-strip"><button class="tab ${tab==='docs'?'active':''}" data-tab="docs">Documents</button><button class="tab ${tab==='info'?'active':''}" data-tab="info">Details</button></div><div id="tab-content"></div>`;$('#edit-leg').onclick=()=>legModal(t,l);document.querySelectorAll('[data-tab]').forEach(b=>b.onclick=()=>{tab=b.dataset.tab;renderLegPanel(t,l)});const target=$('#tab-content');if(tab==='docs'){target.innerHTML=`${l.documents.length?l.documents.map(d=>`<div class="doc-row"><span class="doc-icon">${d.type==='application/pdf'?'▤':'▧'}</span><div style="min-width:0;flex:1"><strong style="word-break:break-word">${escapeHTML(d.name)}</strong><small>${Math.ceil(d.size/1024)} KB · Private cloud</small></div><button class="btn ghost smallbtn" data-open-doc="${d.id}" title="Open document">Open</button><button class="btn ghost smallbtn" data-replace-doc="${d.id}" title="Replace document">Replace</button><button class="btn ghost smallbtn" data-rename-doc="${d.id}" title="Rename document">Edit</button><button class="btn ghost smallbtn danger" data-delete-doc="${d.id}" title="Remove document">Remove</button></div>`).join(''):'<div class="empty-state"><div class="big">▤</div><strong>No documents yet</strong>Attach an original boarding pass, screenshot or PDF.</div>'}<div class="actions-row"><button class="btn primary smallbtn" id="add-doc">＋ Add screenshot / PDF</button></div><p class="helper">Files are kept in private cloud storage. Some airlines require an official live boarding pass.</p>`;$('#add-doc').onclick=()=>{fileTarget={tripId:t.id,legId:l.id};$('#file-input').click()};target.querySelectorAll('[data-open-doc]').forEach(b=>b.onclick=()=>openFile(b.dataset.openDoc));target.querySelectorAll('[data-replace-doc]').forEach(b=>b.onclick=()=>{fileTarget={tripId:t.id,legId:l.id,replaceId:b.dataset.replaceDoc};$('#file-input').click()});target.querySelectorAll('[data-rename-doc]').forEach(b=>b.onclick=()=>{const doc=l.documents.find(d=>d.id===b.dataset.renameDoc);if(!doc)return;const updated=prompt('Document name:',doc.name);if(updated!==null&&updated.trim()){doc.name=updated.trim();save();renderLegPanel(t,l);toast('Document name updated')}});target.querySelectorAll('[data-delete-doc]').forEach(b=>b.onclick=async()=>{if(confirm('Remove this saved document permanently?')){await deleteFile(b.dataset.deleteDoc);l.documents=l.documents.filter(d=>d.id!==b.dataset.deleteDoc);save();renderLegPanel(t,l)}})}else{target.innerHTML=`<div class="subheading">Travel details</div><p><strong>${escapeHTML(l.from)}</strong> → <strong>${escapeHTML(l.to)}</strong></p><p class="muted">${fmt(l.date)} · Departure ${escapeHTML(l.time||'Not set')} · Arrival ${escapeHTML(l.arrival||'Not set')}</p><div class="subheading">Notes</div><p style="white-space:pre-wrap;line-height:1.6">${escapeHTML(l.details||'No notes added.')}</p><button class="btn ghost smallbtn" id="edit-more">✎ Edit times & details</button>`;$('#edit-more').onclick=()=>legModal(t,l)}}
function generalTaskModal(t){
  modal('Add general trip task',`<form id="general-task-form">
    <p class="muted small">Add a task for <strong>${escapeHTML(t.name)}</strong>. It will appear in To-do / Checklist, not in a journey step.</p>
    <div class="input-wrap"><label for="general-task-text">Task</label><input id="general-task-text" name="text" required maxlength="200" placeholder="e.g. Buy tea for my sister" autocomplete="off"></div>
    <div class="form-actions"><button type="button" class="btn ghost" id="cancel-general-task">Cancel</button><button type="submit" class="btn primary" id="save-general-task">Save task</button></div>
  </form>`);
  $('#cancel-general-task').onclick=closeModal;
  $('#general-task-text').focus();
  $('#general-task-form').onsubmit=async e=>{
    e.preventDefault();
    const text=$('#general-task-text').value.trim();
    if(!text)return;
    const button=$('#save-general-task');
    button.disabled=true;button.textContent='Saving…';
    const task={id:uid(),text,done:false};
    (t.tasks||(t.tasks=[])).push(task);
    try{
      await save();
      closeModal();
      toast('General task saved · Find it in To-do / Checklist');
    }catch(err){
      t.tasks=t.tasks.filter(x=>x.id!==task.id);
      button.disabled=false;button.textContent='Save task';
      toast('Task not saved: '+(err.message||'Please try again'));
    }
  };
}
function addTripModal(existing){const t=existing||{};modal(existing?'Edit trip':'Create your next trip',`<form id="trip-form"><div class="input-wrap"><label>Trip name</label><input name="name" required maxlength="90" placeholder="e.g. London → Madrid → Valencia" value="${escapeHTML(t.name||'')}"></div><div class="input-wrap"><label>Destination</label><input name="destination" placeholder="e.g. Spain" value="${escapeHTML(t.destination||'')}"></div><div class="field-row"><div class="input-wrap"><label>Start date</label><input name="start" type="date" required value="${t.start||''}"></div><div class="input-wrap"><label>End date</label><input name="end" type="date" required value="${t.end||''}"></div></div><div class="input-wrap"><label>Trip status</label><select name="status"><option value="upcoming" ${t.status!=='completed'?'selected':''}>Planned / upcoming</option><option value="completed" ${t.status==='completed'?'selected':''}>Completed</option></select></div><div class="form-actions"><button type="button" class="btn ghost" id="cancel">Cancel</button><button class="btn primary">${existing?'Save changes':'Create trip'}</button></div></form>`);$('#cancel').onclick=closeModal;$('#trip-form').onsubmit=async e=>{
  e.preventDefault();
  const form=e.currentTarget,values=Object.fromEntries(new FormData(form));
  if(values.end<values.start){toast('End date must be after start date');return}
  if(!state){toast('Sign in before saving your trip');return}
  const button=form.querySelector('button[type="submit"],button:not([type])');
  if(button){button.disabled=true;button.textContent='Saving…'}
  const previous=structuredClone(trips),previousTrip=currentTrip,previousLeg=currentLeg;
  try{
    if(existing){Object.assign(existing,values);expandTripDates(existing)}
    else{const v={id:uid(),...values,legs:[]};trips.push(v);currentTrip=v.id;currentLeg=null}
    await save();
    closeModal();tab='docs';render();
    toast(existing?'Trip updated and saved':'Trip created and saved');
  }catch(err){
    trips=previous;currentTrip=previousTrip;currentLeg=previousLeg;
    console.error('Trip save failed',err);
    toast('Trip not saved: '+(err.message||'Check your connection and retry'));
    if(button){button.disabled=false;button.textContent=existing?'Save changes':'Create trip'}
  }
}}
function legModal(t,existing,journey='outbound'){const l=existing||{};modal(existing?'Edit journey step':'Add journey step',`<form id="leg-form"><div class="input-wrap"><label>Journey section</label><select name="journey"><option value="outbound" ${(existing?journeyOf(t,l):journey)==='outbound'?'selected':''}>Outbound journey</option><option value="return" ${(existing?journeyOf(t,l):journey)==='return'?'selected':''}>Return journey</option></select></div><div class="input-wrap"><label>Transport type</label><select name="type">${['plane','bus','train','underground','car','walk','taxi','other'].map(k=>`<option value="${k}" ${l.type===k?'selected':''}>${k==='underground'?'Underground (Tube)':k==='car'?'Car (Driving)':k==='other'?'Other':k[0].toUpperCase()+k.slice(1)}</option>`).join('')}</select></div><div class="input-wrap"><label>Step title</label><input name="title" required maxlength="100" placeholder="e.g. National Express to Stansted" value="${escapeHTML(l.title||'')}"></div><div class="field-row"><div class="input-wrap"><label>From</label><input name="from" placeholder="Departure location" value="${escapeHTML(l.from||'')}"></div><div class="input-wrap"><label>To</label><input name="to" placeholder="Arrival location" value="${escapeHTML(l.to||'')}"></div></div><div class="field-row"><div class="input-wrap"><label>Date</label><input name="date" type="date" required value="${l.date||(journey==='return'?t.end:t.start)}"></div><div class="input-wrap"><label>Departure time</label><input name="time" type="time" value="${l.time||''}"></div></div><div class="input-wrap"><label>Arrival time (as shown locally)</label><input name="arrival" type="time" value="${l.arrival||''}"></div><div class="input-wrap"><label>Journey status</label><select name="travelStatus">${[['scheduled','Scheduled'],['delayed','Delayed'],['rescheduled','Rescheduled'],['cancelled','Cancelled'],['completed','Completed'],...(l.type==='plane'?[['landed','Landed']]:[])].map(([val,label])=>`<option value="${val}" ${l.travelStatus===val?'selected':''}>${label}</option>`).join('')}</select></div><div class="input-wrap"><label>Notes / references</label><textarea name="details" rows="3" placeholder="Platform, luggage, instructions, booking reference...">${escapeHTML(l.details||'')}</textarea></div><p class="helper">Changing the departure date updates its position on the timeline. Trip start and end dates automatically extend to include all steps; they never shorten automatically.</p><div class="form-actions"><button type="button" class="btn ghost" id="cancel">Cancel</button>${existing?'<button type="button" class="btn ghost" id="delete-leg" style="color:#bc574e">Delete</button>':''}<button class="btn primary">Save step</button></div></form>`);$('#cancel').onclick=closeModal;if(existing)$('#delete-leg').onclick=async()=>{if(existing.documents.length&&(!navigator.onLine||!verified||state.dirty))return toast('Connect to remove documents');if(confirm('Delete this journey step, including its stored documents?')){for(const doc of existing.documents){try{await deleteFile(doc.id)}catch(e){toast('Some stored files could not be deleted')}}t.legs=t.legs.filter(x=>x.id!==existing.id);currentLeg=null;save();closeModal();renderTrip()}};$('#leg-form').onsubmit=e=>{e.preventDefault();const v=Object.fromEntries(new FormData(e.target));if(existing)Object.assign(existing,v);else{const n={id:uid(),...v,tasks:[],documents:[]};t.legs.push(n);currentLeg=n.id}const datesExtended=expandTripDates(t);save();closeModal();tab='docs';renderTrip();toast(datesExtended?'Journey step saved · Trip dates extended':'Journey step saved')}}
// A single view of the same per-step tasks used by each trip's Checklist tab.
let checklistFilter='pending';
function renderChecklist(){
  setTitle('To-do / Checklist','YOUR TRAVEL TASKS');
  const activeTrips=trips.filter(t=>t.status!=='completed').sort((a,b)=>a.start.localeCompare(b.start));
  const all=activeTrips.flatMap(t=>(t.tasks||[]).map(task=>({t,task})));
  const doneCount=all.filter(x=>x.task.done).length;
  const pendingCount=all.length-doneCount;
  const visible=task=>checklistFilter==='all'||(checklistFilter==='completed'?task.done:!task.done);
  const groups=activeTrips.map(t=>{
    const tripTasks=all.filter(x=>x.t.id===t.id);
    const generalTasks=(t.tasks||[]).filter(visible);
    const generalHTML=`<section class="checklist-general"><div class="checklist-general-title"><div><h4>General trip tasks</h4><span class="muted small">For things unrelated to a particular journey step</span></div></div>
      ${generalTasks.map(task=>`<div class="checklist-general-row"><label class="checklist-task ${task.done?'is-complete':''}"><input type="checkbox" data-general-trip="${escapeHTML(t.id)}" data-general-task="${escapeHTML(task.id)}" ${task.done?'checked':''}><span>${escapeHTML(task.text)}</span></label><button type="button" class="icon-btn checklist-delete" data-general-remove-trip="${escapeHTML(t.id)}" data-general-remove-task="${escapeHTML(task.id)}" aria-label="Remove task">×</button></div>`).join('')||'<p class="muted small checklist-no-tasks">No tasks in this filter.</p>'}
      <form class="checklist-add-form" data-general-add="${escapeHTML(t.id)}"><input name="text" required maxlength="200" placeholder="e.g. Buy tea for my sister" aria-label="New general trip task"><button type="submit" class="btn primary smallbtn">＋ Add task</button></form></section>`;
    return `<section class="checklist-trip"><div class="checklist-trip-header"><div><h3>${escapeHTML(t.name)}</h3><p class="muted small">${fmt(t.start)} – ${fmt(t.end)} · ${tripTasks.filter(x=>x.task.done).length}/${tripTasks.length} completed</p></div><button class="btn ghost smallbtn" data-check-trip-open="${escapeHTML(t.id)}">Open trip</button></div>${generalHTML}</section>`;
  }).join('');
  $('#content').innerHTML=`<div class="welcome"><div><h2>Everything left to do</h2><p>Manage general tasks for each trip. Flight and transfer checklists remain inside their journey steps.</p></div></div>
    <div class="card checklist-dashboard"><div class="checklist-summary"><div><strong>${pendingCount}</strong><span>To do</span></div><div><strong>${doneCount}</strong><span>Completed</span></div><div><strong>${all.length?Math.round(100*doneCount/all.length):0}%</strong><span>Ready</span></div></div>
    <div class="checklist-filters"><button type="button" class="btn smallbtn ${checklistFilter==='pending'?'primary':'ghost'}" data-check-filter="pending">To do</button><button type="button" class="btn smallbtn ${checklistFilter==='completed'?'primary':'ghost'}" data-check-filter="completed">Completed</button><button type="button" class="btn smallbtn ${checklistFilter==='all'?'primary':'ghost'}" data-check-filter="all">All tasks</button></div></div>
    ${groups||'<div class="card checklist-empty"><strong>No active trips yet</strong><p class="muted small">Create a trip to start your checklist.</p></div>'}`;
  document.querySelectorAll('[data-check-filter]').forEach(b=>b.onclick=()=>{checklistFilter=b.dataset.checkFilter;renderChecklist()});
  document.querySelectorAll('[data-check-trip-open]').forEach(b=>b.onclick=()=>{currentTrip=b.dataset.checkTripOpen;currentLeg=null;tab='docs';render()});
  document.querySelectorAll('[data-general-add]').forEach(form=>form.onsubmit=async e=>{
    e.preventDefault();const t=trips.find(x=>x.id===form.dataset.generalAdd);
    const text=form.elements.text.value.trim();if(!t||!text)return;
    const task={id:uid(),text,done:false};(t.tasks||(t.tasks=[])).push(task);
    const button=form.querySelector('button');button.disabled=true;
    try{await save();checklistFilter='pending';renderChecklist();toast('General trip task saved')}
    catch(err){t.tasks=t.tasks.filter(x=>x.id!==task.id);button.disabled=false;toast('Task not saved: '+err.message)}
  });
  document.querySelectorAll('[data-general-task]').forEach(b=>b.onchange=async()=>{
    const t=trips.find(x=>x.id===b.dataset.generalTrip);
    const task=(t?.tasks||[]).find(x=>x.id===b.dataset.generalTask);
    if(!task)return;const old=task.done;task.done=b.checked;b.disabled=true;
    try{await save();renderChecklist()}
    catch(err){task.done=old;b.checked=old;b.disabled=false;toast('Task not saved: '+err.message)}
  });
  document.querySelectorAll('[data-general-remove-task]').forEach(b=>b.onclick=async()=>{
    const t=trips.find(x=>x.id===b.dataset.generalRemoveTrip);if(!t)return;
    const old=(t.tasks||[]).slice();t.tasks=old.filter(task=>task.id!==b.dataset.generalRemoveTask);b.disabled=true;
    try{await save();renderChecklist();toast('Task removed')}
    catch(err){t.tasks=old;b.disabled=false;toast('Could not remove task: '+err.message)}
  });
}
function renderWalletJourneys(t,steps){
  const stepHTML=({l,docs})=>`
        <div class="wallet-step-group">
          <div class="wallet-step-header">
            <div><strong>${escapeHTML(l.title)}</strong><div class="muted small">${escapeHTML(l.date?fmt(l.date):fmt(t.start))}${l.time?' · '+escapeHTML(l.time):''} · ${docs.length} file(s)</div></div>
            <button class="btn ghost smallbtn" data-wallet-trip="${t.id}" data-wallet-leg="${l.id}">View step</button>
          </div>
          <div class="wallet-grid">${docs.map(d=>`
            <div class="wallet-card">
              <div class="doc-icon">▤</div>
              <strong style="margin-top:13px;word-break:break-word">${escapeHTML(d.name)}</strong>
              <small>${escapeHTML(l.title)}</small>
              <div class="actions-row"><button class="btn ghost smallbtn" data-wallet-open="${d.id}">Open file ↗</button></div>
            </div>`).join('')}</div>
        </div>`;
  return ['outbound','return'].map(section=>{
    const sectionSteps=steps.filter(({l})=>journeyOf(t,l)===section).sort((a,b)=>(a.l.date+' '+(a.l.time||'')).localeCompare(b.l.date+' '+(b.l.time||'')));
    if(!sectionSteps.length)return '';
    const title=section==='return'?'Return journey':'Outbound journey';
    return '<div class="wallet-journey-header"><strong>'+title+'</strong><span>'+sectionSteps.length+' step'+(sectionSteps.length===1?'':'s')+'</span></div>'+sectionSteps.map(stepHTML).join('');
  }).join('');
}
function renderWallet(){
  setTitle('Document wallet','YOUR SAVED TRAVEL FILES');
  const groups=trips.map(t=>({
    t,
    steps:t.legs.map(l=>({l,docs:l.documents||[]})).filter(x=>x.docs.length)
  })).filter(g=>g.steps.length).sort((a,b)=>b.t.start.localeCompare(a.t.start));
  const total=groups.reduce((n,g)=>n+g.steps.reduce((a,s)=>a+s.docs.length,0),0);
  const sections=groups.map(({t,steps})=>`
    <section class="wallet-trip-group">
      <div class="wallet-trip-header">
        <div><div class="eyebrow">TRIP · ${escapeHTML(fmt(t.start))} – ${escapeHTML(fmt(t.end))}</div>
          <h3>${escapeHTML(t.name)}</h3>
          <p class="muted small">${escapeHTML(t.destination||'')} · ${steps.reduce((n,s)=>n+s.docs.length,0)} saved file(s)</p></div>
        <button class="btn ghost smallbtn" data-wallet-trip="${t.id}">View trip</button>
      </div>
      ${renderWalletJourneys(t,steps)}
    </section>`).join('');
  $('#content').innerHTML=`<div class="welcome"><div><h2>Travel documents by journey</h2><p>Find each ticket beneath its trip and the flight, train, or transfer it belongs to.</p></div></div><div class="card"><div class="section-title"><h3>Saved files</h3><span class="muted small">${total} documents</span></div>${groups.length?sections:'<div class="empty-state"><div class="big">▤</div><strong>Nothing saved yet</strong>Open a journey step to attach a screenshot, PDF or ticket.</div>'}<p class="helper">Private files sync with your signed-in account. Open files through short-lived secure links.</p></div>`;
  document.querySelectorAll('[data-wallet-open]').forEach(b=>b.onclick=()=>openFile(b.dataset.walletOpen));
  document.querySelectorAll('[data-wallet-trip]').forEach(b=>b.onclick=()=>{
    currentTrip=b.dataset.walletTrip;currentLeg=b.dataset.walletLeg||null;tab='docs';renderTrip()
  });
}
// Files live in a private Supabase Storage bucket. Every path begins with the current user's UUID.
const bucket='waymark-documents';
const docLocation=id=>{for(const t of trips)for(const l of t.legs)for(const d of l.documents){if(d.id===id)return d}return null};
async function deleteFile(id){const d=docLocation(id);if(!d?.path)return;const {error}=await client.storage.from(bucket).remove([d.path]);if(error)throw error}
async function openFile(id){if(!navigator.onLine||!verified)return toast('Documents require a connection');
  // Open the tab during the user's tap, before awaiting a signed URL.
  // Mobile Safari blocks window.open() when called after asynchronous work.
  const d=docLocation(id);
  if(!d?.path){toast('File not found. Please try uploading it again.');return}
  const preview=window.open('about:blank','_blank');
  if(preview){try{preview.opener=null;preview.document.title='Opening document…';preview.document.body.textContent='Opening your private document…'}catch(e){}}
  try{
    const {data,error}=await client.storage.from(bucket).createSignedUrl(d.path,120);
    if(error)throw error;
    if(!data?.signedUrl)throw Error('Secure link unavailable');
    if(preview&&!preview.closed)preview.location.replace(data.signedUrl);
    else window.location.assign(data.signedUrl);
  }catch(e){
    if(preview&&!preview.closed)preview.close();
    toast('Unable to open private file: '+e.message);
  }
}
$('#file-input').onchange=async e=>{
  if(!navigator.onLine||!verified||state.dirty)return toast('Uploads require a connection');const target=fileTarget,file=e.target.files[0];e.target.value='';if(!file||!target||!cloudUser)return;
  const allowed=['application/pdf','image/png','image/jpeg','image/webp'];
  if(!allowed.includes(file.type)){toast('Use PDF, PNG, JPEG or WebP');return}
  if(file.size>15*1024*1024){toast('15 MB maximum');return}
  try{
    const t=trips.find(x=>x.id===target.tripId),l=t?.legs.find(x=>x.id===target.legId);if(!l)throw Error('Journey step not found');
    const old=target.replaceId?l.documents.find(d=>d.id===target.replaceId):null;if(target.replaceId&&!old)throw Error('Original document not found');
    const id=old?.id||uid(),path=`${cloudUser.id}/${id}/${crypto.randomUUID()}`;
    const {error}=await client.storage.from(bucket).upload(path,file,{contentType:file.type,upsert:false});if(error)throw error;
    const previous=old?.path;
    if(old)Object.assign(old,{name:file.name,size:file.size,type:file.type,path});
    else l.documents.push({id,name:file.name,size:file.size,type:file.type,path});
    await save();await writeQueue;if(state?.dirty)return toast('Document uploaded · metadata sync pending');
    if(previous){const {error:removeError}=await client.storage.from(bucket).remove([previous]);if(removeError)console.warn('Old file cleanup failed',removeError)}
    renderTrip();toast(old?'Private document replaced':'Private document uploaded')
  }catch(err){console.error(err);toast('Upload failed: '+err.message)}
};

document.addEventListener('click',e=>{
  if(e.target.closest('#add-doc,[data-replace-doc],[data-delete-doc],[data-open-doc]')&&(!navigator.onLine||!verified||state?.dirty)){
    e.stopPropagation();toast('Connect and sync before managing files')
  }
},true)
if('serviceWorker' in navigator){
  navigator.serviceWorker.register('/sw.js').then(()=>navigator.serviceWorker.ready).then(async()=>{
    const cache=await caches.open('trip-shell-1')
    ready=(await Promise.all(['/','/app.js','/config.js','/styles.css'].map(p=>cache.match(p)))).every(Boolean)
    stateChip()
  }).catch(()=>toast('Offline setup unavailable'))
}
restore()
addEventListener('online',reconnect)
addEventListener('offline',stateChip)
addEventListener('pageshow',()=>{if(verified)sync()})
setInterval(()=>{if(state?.dirty)reconnect()},30000)
if(navigator.onLine)boot()
