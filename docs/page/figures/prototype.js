{
const $=id=>document.getElementById(id);
const esc=s=>String(s).replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';');
// What a scripted turn does: how long it works, then a question, a fault or a result.
const S={
 sort:[[3,'question','The list has two sorts. Which one stays?',['By date','By price']],[2,'result','The list sorts by one rule. 4 files changed, tests pass.']],
 search:[[3,'result','Search reads an index now. 3 files changed, tests pass.']],
 notes:[[3,'result','The release notes are ready to read.']],
 login:[[2,'question','2 links go to the old page. Remove them too?',['Remove','Keep']],[2,'result','The old page is gone. 5 files changed, tests pass.']],
 pay:[[2,'fault','The test payment service did not answer, 5 times.'],[2,'result','The payment test runs again.']],
 any:[[3,'result','Done. The change is in the folder of this thread.']]};
const L=(name)=>({kind:'link',name}),C=(name)=>({kind:'copy',name}),F=(name)=>({kind:'from',name});
let s,timer=0;
const start=()=>{
 const m=(id,text,script,w=[],by='')=>({id,text,script,with:w,by});
 const c=(id,title,project,x)=>({id,title,project,lines:[],queue:[],turn:null,ask:null,hold:false,unread:false,since:0,...x});
 const t=(msg,stage,on,left)=>({msg,stage,on,left});
 const a=m(1,'Keep only one sort in the order list','sort',[L('Issue 42')]),b=m(2,'Write the release notes','notes'),d=m(3,'Remove the old sign-in page','login');
 return {places:2,t:9,n:20,at:null,pick:[],open:false,threads:[
  c('shop-1','Order list','shop',{lines:[['you',a.text,a.with],['agent',S.sort[0][2]]],turn:t(a,0,false,0),ask:S.sort[0],since:1,queue:[m(4,'Then do the same for the customer list','any')]}),
  c('shop-2','Faster search','shop',{lines:[['you','Make the search fast',[C('error.log')]],['agent',S.search[0][2]]],unread:true,since:2}),
  c('docs-1','Release notes','docs',{lines:[['you',b.text,[F('Order list')]]],turn:t(b,0,true,1)}),
  c('site-1','Sign-in page','site',{lines:[['you',d.text,[]]],turn:t(d,0,true,2)}),
  c('shop-3','Payment test','shop',{since:3,queue:[m(5,'The payment test fails at night. Repair it.','pay',[L('Issue 57'),C('issue text')],'mai on GitHub')]}),
  c('site-2','Menu on phones','site',{lines:[['you','Make the menu fit a small phone',[]],['agent','The menu fits now.']]})],
 feed:[['shop-1','has a question, and gives its place back'],['site-1','starts a turn'],['docs-1','starts a turn'],['docs-1','gets the end of "Order list" as text'],['shop-3','a task waits for a place']]};
};
const say=(who,what)=>{s.feed.unshift([who,what]);s.feed.length=Math.min(s.feed.length,12)};
const get=id=>s.threads.find(c=>c.id===id);
const stage=c=>S[c.turn.msg.script][Math.min(c.turn.stage,S[c.turn.msg.script].length-1)];
const kind=c=>c.ask?'you':c.turn&&c.turn.on?'run':c.hold?'hold':c.turn||c.queue.length?'wait':c.unread?'new':'quiet';
const of=k=>s.threads.filter(c=>kind(c)===k).sort((a,b)=>a.since-b.since);
// The thread that waits longest gets the free place. One turn at a time in each thread.
const admit=()=>{while(of('run').length<s.places){const c=of('wait')[0];if(!c)return;
 if(c.turn){c.turn.on=true;c.turn.left=stage(c)[0];say(c.id,'goes on with your answer');continue}
 const msg=c.queue.shift();c.turn={msg,stage:0,on:true,left:S[msg.script][0][0]};c.lines.push([msg.by||'you',msg.text,msg.with]);
 for(const p of msg.with)say(c.id,p.kind==='link'?`opens "${p.name}" now, in its newest state`:p.kind==='copy'?`gets the copy "${p.name}", as you sent it`:`gets the end of "${p.name}" as text`);
 say(c.id,'starts a turn');}};
const work=()=>{let hit=false;s.t++;
 for(const c of of('run')){if(--c.turn.left>0)continue;hit=true;
  const w=stage(c);c.since=s.t;c.lines.push([w[1]==='fault'?'fault':'agent',w[2],[]]);
  if(w[1]==='result'){c.turn=null;c.unread=s.at!==c.id;say(c.id,'the turn ends with a result')}
  else{c.turn.on=false;c.ask=w;say(c.id,`has a ${w[1]}, and gives its place back`)}}
 admit();return hit};
const answer=(c,v)=>{c.ask=null;c.turn.stage++;c.since=s.t;c.lines.push(['you',v,[]]);say(c.id,`has your answer: "${v}"`);admit()};
const chips=w=>w.length?`<div class="chips">${w.map(p=>`<i class="${p.kind}">${p.kind==='from'?'thread: ':p.kind+': '}${esc(p.name)}</i>`).join('')}</div>`:'';
const acts=c=>{if(!c.ask)return'';const b=(a,t,k='')=>`<button data-a="${a}" data-c="${c.id}" data-v="${esc(t)}" class="${k}">${esc(t)}</button>`;
 return `<div class="acts">${c.ask[1]==='question'?c.ask[3].map(t=>b('answer',t)).join(''):b('answer','Try again','on')+b('skip','Skip')}</div>`};
const last=c=>c.lines.at(-1)?.[1]||c.queue[0]?.text||'';
const row=c=>{const k=kind(c),n=c.queue.length,meta=n?`${n} wait${n>1?'':'s'}`:c.project;
 return `<div class="job"><button class="open" data-a="open" data-c="${c.id}"><b>${esc(c.title)}</b><span>${meta}</span></button><p class="ask${k==='you'?'':' dim'}">${esc(k==='wait'&&!c.turn?c.queue[0].text:last(c))}</p>${acts(c)}${k==='run'?`<div class="pulse"><i style="width:${Math.max(8,100*(1-c.turn.left/stage(c)[0]))}%"></i></div>`:''}</div>`};
const head=(k,t,r)=>`<div class="lane ${k}"><i></i>${t}<em>${r}</em></div>`;
const list=()=>{const g=(k,t,r)=>{const l=of(k);return l.length?head(k,t,r??l.length)+l.map(row).join(''):''};
 return `<div class="bar"><b>Threads</b><span>${of('run').length} of ${s.places} run</span></div><div class="scroll">${g('you','Needs you')||head('you','Needs you','')+'<p class="none">Nothing needs you.</p>'}${g('new','New result')}${g('run','Running',`${of('run').length} of ${s.places}`)}${g('wait','Waiting for a place')}${g('hold','Stopped by you')}${g('quiet','Quiet','')}</div>
 ${box('new','New thread: what do you want?','')}`};
const opts=()=>[L('Issue 42'),C('error.log'),F(s.at==='shop-2'?'Order list':'Faster search')];
const box=(f,ph,btns)=>`<form class="writer" data-f="${f}">${s.open?`<div class="pick">${opts().map((p,i)=>`<button type="button" data-a="part" data-v="${i}" aria-pressed="${s.pick.includes(i)}" class="${s.pick.includes(i)?'on':''}">${p.kind==='from'?'thread':p.kind}: ${esc(p.name)}</button>`).join('')}</div>`:''}
<input id="words" name="t" aria-label="Task" placeholder="${ph}" autocomplete="off"><div class="sendrow"><button type="button" data-a="ctx" aria-expanded="${s.open}">Context${s.pick.length?' '+s.pick.length:''}</button>${btns}<button class="on" value="next">${f==='new'?'Send':'Queue'}</button></div></form>`;
const name={you:'Needs you',run:'Running',wait:'Waiting',hold:'Stopped',new:'New result',quiet:'Quiet'};
const one=c=>{const k=kind(c);
 return `<div class="bar"><button data-a="list">Threads</button><b style="font-size:15px;letter-spacing:0">${esc(c.title)}</b><span>${name[k]}</span>${k==='run'?`<button data-a="stop" data-c="${c.id}">Stop</button>`:''}</div><div class="scroll">
<ul class="log">${c.lines.map(([w,t,p=[]])=>`<li><span>${esc(w)}</span><div>${esc(t)}${chips(p)}</div></li>`).join('')}</ul>${c.ask?`<div class="job">${acts(c)}</div>`:''}${k==='hold'?`<div class="job"><div class="acts"><button class="on" data-a="goon" data-c="${c.id}">Go on</button></div></div>`:''}
${c.queue.length?head('','Waits in this thread',c.queue.length)+c.queue.map((m,i)=>`<div class="job"><p class="ask" style="margin:0">${esc(m.text)}</p>${m.by?`<p class="small" style="margin-top:3px">Written by ${esc(m.by)}</p>`:''}${chips(m.with)}<div class="acts">${k==='run'?`<button data-a="now" data-c="${c.id}" data-v="${i}">Now</button>`:''}${i?`<button data-a="up" data-c="${c.id}" data-v="${i}">Up</button>`:''}<button data-a="edit" data-c="${c.id}" data-v="${i}">Edit</button><button data-a="drop" data-c="${c.id}" data-v="${i}">Take back</button></div></div>`).join(''):''}</div>
${c.ask&&c.ask[1]==='question'?`<form class="write" data-f="answer"><input id="words" name="t" aria-label="Your answer" placeholder="Or write your answer" autocomplete="off"><button class="on">Answer</button></form>`:box('thread','Next task',k==='run'?'<button value="now">Now</button>':'')}`};
let was='';
const draw=(fill)=>{const c=s.at&&get(s.at),el=$('phone'),top=el.querySelector('.scroll')?.scrollTop||0,typed=fill??(el.querySelector('input')?.value||''),focus=document.activeElement===el.querySelector('input');
 if(c)c.unread=false;
 el.innerHTML=c?one(c):list();const i=el.querySelector('input');
 if(was===String(s.at)){el.querySelector('.scroll').scrollTop=top;i.value=typed;if(focus||fill)i.focus({preventScroll:true})}
 was=String(s.at);$('places').textContent=s.places;$('next').disabled=!of('run').length;
 $('feed').innerHTML=s.feed.map(([w,t])=>`<li><b>${esc(w)}</b><span>${esc(t)}</span></li>`).join('')};
const now=(c,m)=>{c.lines.push([m.by||'you',m.text,m.with]);say(c.id,'your words go into the turn that runs')};
const act={
 open:c=>{s.at=c.id;s.pick=[];s.open=false},list:()=>{s.at=null;s.pick=[];s.open=false},answer,
 skip:c=>{c.ask=null;c.turn=null;c.since=s.t;c.lines.push(['you','Skip',[]]);say(c.id,'skips this task');admit()},
 stop:c=>{c.turn=null;c.hold=c.queue.length>0;c.since=s.t;c.lines.push(['you','Stop',[]]);say(c.id,c.hold?'stops, and holds its tasks':'stops');admit()},
 goon:c=>{c.hold=false;c.since=s.t;admit()},
 now:(c,v)=>now(c,c.queue.splice(+v,1)[0]),up:(c,v)=>{c.queue.splice(v-1,0,c.queue.splice(+v,1)[0])},
 drop:(c,v)=>{c.queue.splice(+v,1);if(!c.queue.length)c.hold=false;say(c.id,'one task is taken back')},
 edit:(c,v)=>{const m=c.queue.splice(+v,1)[0];s.pick=opts().flatMap((p,i)=>m.with.some(w=>w.name===p.name)?[i]:[]);return m.text},
 ctx:()=>{s.open=!s.open},part:(c,v)=>{s.pick=s.pick.includes(+v)?s.pick.filter(x=>x!==+v):[...s.pick,+v]}};
$('phone').addEventListener('click',e=>{const b=e.target.closest('[data-a]');if(!b)return;draw(act[b.dataset.a](get(b.dataset.c),b.dataset.v))});
$('phone').addEventListener('submit',e=>{e.preventDefault();const f=e.target,v=f.t.value.trim();if(!v)return;f.t.value='';
 if(f.dataset.f==='answer'){answer(get(s.at),v);return draw()}
 const msg={id:s.n++,text:v,script:'any',with:s.pick.map(i=>opts()[i]),by:''};s.pick=[];s.open=false;
 if(f.dataset.f==='new'){const id='new-'+(s.n-20);s.threads.push({id,title:v.slice(0,34),project:'shop',lines:[],queue:[msg],turn:null,ask:null,hold:false,unread:false,since:s.t});say(id,'a new thread, with its first task')}
 else{const c=get(s.at);if(e.submitter?.value==='now')now(c,msg);else{if(!c.queue.length&&!c.turn)c.since=s.t;c.queue.push(msg);c.hold=false;say(c.id,'your task waits in the thread')}}
 admit();draw()});
document.querySelectorAll('[data-d]').forEach(b=>b.addEventListener('click',()=>{s.places=Math.min(4,Math.max(1,s.places+ +b.dataset.d));say('worker',`has ${s.places} place${s.places>1?'s':''}`);admit();draw()}));
$('next').addEventListener('click',()=>{for(let i=0;i<6&&of('run').length;i++)if(work())break;draw()});
const play=on=>{clearInterval(timer);timer=on?setInterval(()=>{if(!of('run').length)return play(false);work();draw()},1100):0;$('play').textContent=on?'Pause':'Play';$('play').setAttribute('aria-pressed',on)};
$('play').addEventListener('click',()=>play(!timer));
$('again').addEventListener('click',()=>{play(false);s=start();draw()});
const hot=window.claude?.hot;hot?.snapshot?.(()=>s);
s=start();draw();
hot?.ready?.(d=>{if(d&&d.threads){s=d;draw()}});
}
