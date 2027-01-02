{
const $=id=>document.getElementById(id);
/* A box: [id, name, kind, type, words, column, first row, last row or [row, part], level below] */
/* A line: [from, to, words, by what, path]. The path is a list of points on the grid. */
const c=(col,f=.5)=>({col,f}),g=(col,f=.5)=>({gap:col,f}),r=(row,f=.5)=>({row,f}),h=(row,f=.5)=>({low:row,f});
const across=(a,b,row,at)=>({pts:[[c(a,b>a?1:0),row],[c(b,b>a?0:1),row]],at:[g(at??(b>a?a:a-1)),row]});
const down=(col,a,b,f=.5,at)=>({pts:[[c(col,f),r(a,b>a?1:0)],[c(col,f),r(b,b>a?0:1)]],at:[c(col,f),h(at??Math.min(a,b))],side:true});
const views={
app:{tab:'1 System',title:'System',say:'Who uses it, and what it talks to.',cols:3,rows:4,
 box:[['you','You','who','Person','Write tasks and answer questions, from a phone or a computer.',0,1,2],
  ['app','Turnyard','app','Software system','A queue of tasks in each thread. It gives each turn to a coding agent.',1,0,3,'parts'],
  ['mcp','Other MCP servers','ext','Software system','For example Linear or Sentry.',2,0,0],
  ['git','GitHub','ext','Software system','Your code, and issues as tasks.',2,1,1],
  ['agent','Coding agents','ext','Software system','Claude Code, Codex, and other agents.',2,2,2],
  ['model','Models','ext','Software system','Anthropic, OpenAI.',2,3,3]],
 line:[['you','app','You write and answer','page, terminal, Slack, API',across(0,1,r(1))],
  ['app','you','It calls you when a thread needs you','push message',across(1,0,r(2))],
  ['app','mcp','It uses their tools for the agents','MCP',across(1,2,r(0))],
  ['app','git','It gets the code and pushes branches','Git',across(1,2,r(1))],
  ['app','agent','It starts turns and gives tools','Agent SDK, App Server, ACP',across(1,2,r(2))],
  ['app','model','It passes on model calls, with the API key','HTTPS',across(1,2,r(3))],
  ['agent','model','Call it with your plan, through our gate on the host','HTTPS',down(2,2,3)]]},
parts:{tab:'2 Containers',title:'Containers',say:'Each box is a program or a store. One host program runs on each machine.',cols:4,rows:7,
 edge:[[c(1,'-'),r(0,'-')],[c(3,'+'),r(0,'-')],[c(3,'+'),r(2,'+')],[c(2,'+'),r(2,'+')],[c(2,'+'),r(5,'+')],[c(2,'-'),r(5,'+')],[c(2,'-'),r(3,'+')],[c(1,'-'),r(3,'+')]],
 box:[['you','You','who','Person','',0,1,1],
  ['page','Page','','Browser, React','Your threads, their queues and questions.',1,1,1,'page'],
  ['server','Server','','Bun, Tinker','All rules. It keeps the keys and decides what runs.',2,0,5,'server'],
  ['log','Thread store','','SQLite or Postgres','The only truth. All else can be made again from it.',3,0,0],
  ['queue','Queue and timers','','SQLite or Postgres','What is next, and when.',3,1,1],
  ['disk','File store','','Disk or object store','Copies that you add to a task.',3,2,2],
  ['host','Host program','','Bun, Tinker','One on each machine. Runs the turns.',1,3,3,'host'],
  ['mcp','GitHub, MCP servers','ext','Software systems','',3,4,4],
  ['agent','Coding agent','ext','Program on the host','Claude Code or Codex.',1,5,6],
  ['model','Models','ext','Software system','',3,5,6]],
 line:[['you','page','You write and answer','browser',across(0,1,r(1))],
  ['page','server','Sends tasks, reads the thread live','HTTPS, WebSocket',across(1,2,r(1))],
  ['server','log','Writes each step before it acts','SQL',across(2,3,r(0))],
  ['server','queue','Puts threads in line, sets alarms','SQL',across(2,3,r(1))],
  ['server','disk','Keeps the copies','files',across(2,3,r(2))],
  ['host','server','Asks for a turn, sends each step','WebSocket',across(1,2,r(3))],
  ['host','agent','Starts a turn with your words','Agent SDK, App Server, ACP',{pts:[[c(1),r(3,1)],[c(1),r(5,0)]],at:[c(1),r(4)],side:true}],
  ['agent','server','Uses tools, Git and the model, with a pass','MCP, Git, HTTPS',across(1,2,r(5))],
  ['server','mcp','Adds the key and sends the call or the push','MCP, Git',across(2,3,r(4))],
  ['server','model','Adds the API key and sends the call','HTTPS',across(2,3,r(5))],
  ['agent','model','With your plan: through the gate of its host','HTTPS',{pts:[[c(1,1),r(6,.6)],[c(3,0),r(6,.6)]],at:[c(2),r(6,.6)]}],
  ['server','you','Tells you when a thread needs you','push message',{pts:[[c(2,0),r(0,.4)],[c(0),r(0,.4)],[c(0),r(1,0)]],at:[c(0,1),r(0,.4)]}]],
 walk:[[0,'You write "Fix the slow search" in a thread, and add a link.'],[1,'The page sends the task.'],[2,'The server writes it into the thread. From here it cannot be lost.'],[3,'The thread goes in line. If a turn runs there, the task waits behind it.'],[5,'A host with a free place asks for work, and gets the thread.'],[5,'The host makes a folder for the thread. The code comes through the server.'],[6,'It starts the agent with your words. The link is opened now, not before.'],[7,'The agent asks the model and uses tools. It has only a pass, not a key.'],[9,'The server adds the real key and passes the model call on.'],[2,'Each piece of the text goes to the open page at once. A whole block is a line in the thread.'],[11,'The turn is over, or the agent has a question. You get a message.']]},
doors:{tab:'3 Surfaces',title:'All ways in and out',say:'On the left they call us. On the right we call them. Slack and GitHub also send your words in. Each call says who speaks, and "sign-in" decides what that person may do.',cols:4,rows:5,
 edge:[[c(1,'-'),r(0,'-')],[c(2,'+'),r(0,'-')],[c(2,'+'),r(4,'+')],[c(1,'-'),r(4,'+')]],
 box:[['page','Page','ext','Browser','Watches.',0,0,0,'page'],
  ['tui','Terminal app','ext','Program','Watches.',0,1,1],
  ['cli','CLI','ext','Program','Waits, or asks.',0,2,2],
  ['prog','Scripts','ext','CI, your programs','Ask, wait, watch or be told.',0,3,3],
  ['ai','Other agents','ext','MCP','Wait, or ask.',0,4,4],
  ['sign','sign-in','','Capsule','Who speaks, and what may they do?',1,0,4],
  ['harness','harness','','Capsule','Send, answer, stop, read, follow.',2,0,0],
  ['slack','slack','','Capsule','Bridge.',2,1,1],['hub','github','','Capsule','Bridge.',2,2,2],['phone','phone','','Capsule','Sends push messages.',2,3,3],['hook','webhook','','Capsule','Calls an address of yours.',2,4,4],
  ['log','Thread store','ext','Container','',3,0,0],['xs','Slack','ext','Software system','',3,1,1],['xg','GitHub','ext','Software system','',3,2,2],['xp','Your phone','ext','Device','',3,3,3],['xh','Your server','ext','Software system','',3,4,4]],
 line:[['page','sign','Sends, reads and watches','WebSocket',across(0,1,r(0))],['tui','sign','Sends, reads and watches','WebSocket',across(0,1,r(1))],['cli','sign','Sends, and waits for the end','HTTPS',across(0,1,r(2))],['prog','sign','Send, with a key that can be small','HTTPS',across(0,1,r(3))],['ai','sign','Put work in a thread, and wait','MCP',across(0,1,r(4))],
  ['sign','harness','The calls, with the name of the person','direct call',across(1,2,r(0))],
  ['harness','log','Writes each step before it acts','SQL',across(2,3,r(0))],
  ['harness','slack','Has news. The same for all four.','direct call',down(2,0,1)],
  ['slack','xs','Writes in Slack, and gets the taps','HTTPS',across(2,3,r(1))],['hub','xg','Edits one comment, and gets new ones','HTTPS',across(2,3,r(2))],['phone','xp','Tells you that a thread needs you','push message',across(2,3,r(3))],['hook','xh','Sends the line, with an id and a signature','HTTPS',across(2,3,r(4))]]},
server:{tab:'3 Server',title:'Inside the server',say:'Each box in the middle is one capsule. The surfaces have their own picture.',cols:4,rows:7,
 edge:[[c(1,'-'),r(0,'-')],[c(2,'+'),r(0,'-')],[c(2,'+'),r(6,'+')],[c(1,'-'),r(6,'+')]],
 box:[['page','Page','ext','Container','',0,1,1,'page'],
  ['sign','sign-in','','Capsule','Who calls? Only you may.',1,1,1],
  ['files','files','','Capsule','Packs and copies, in and out.',2,0,0],
  ['disk','File store','ext','Container','',3,0,0],
  ['harness','harness','','Capsule','Threads, queues, turns, leases, retries, timers. Only it changes a thread.',2,1,[4,.4]],
  ['log','Thread store','ext','Container','',3,1,1],
  ['queue','Queue and timers','ext','Container','',3,2,2],
  ['host','Host program','ext','Container','',0,2,2,'host'],
  ['hosts','hosts','','Capsule','Each host, its key, its state. Which thread may it take?',1,2,2],
  ['agent','Coding agent','ext','Program on the host','',0,3,6],
  ['tools','tools','','Capsule','Our tools: ask, later, list, read, take, delegate.',1,3,3],
  ['med','mediator','','Capsule','Your rule for each tool of another server.',1,4,4],
  ['mcp','Other MCP servers','ext','Software system','',3,4,4],
  ['acc','accounts','','Capsule','The keys and their limits.',2,5,5],
  ['gate','gate','','Capsule','The door to the models and to Git.',1,6,6],
  ['model','Models, GitHub','ext','Software systems','',3,6,6]],
 line:[['page','sign','Each call goes in here','HTTPS, WebSocket',across(0,1,r(1))],
  ['sign','harness','Send, edit, stop, answer','direct call',across(1,2,r(1))],
  ['harness','files','Wants the copies','direct call',down(2,1,0)],
  ['files','disk','Keeps and reads','files',across(2,3,r(0))],
  ['harness','log','Writes lines, and jobs to pass on','SQL',across(2,3,r(1))],
  ['harness','queue','Puts threads in line, sets alarms','SQL',across(2,3,r(2))],
  ['host','hosts','Says hello, what works, and asks for a turn','WebSocket',across(0,1,r(2))],
  ['hosts','harness','Takes a thread that fits this host','direct call',across(1,2,r(2))],
  ['agent','tools','Uses our tools','MCP',across(0,1,r(3))],
  ['tools','harness','Puts the question into the thread, waits for you','direct call',across(1,2,r(3))],
  ['agent','med','Uses tools of others','MCP',across(0,1,r(4))],
  ['med','harness','Records the call, asks you if the rule says so','direct call',across(1,2,r(4,.2))],
  ['med','mcp','Sends the call on, with the key','MCP',{pts:[[c(1,1),r(4,.78)],[c(3,0),r(4,.78)]],at:[g(2),r(4,.78)]}],
  ['med','acc','Asks for the key of that server','direct call',{pts:[[c(1),r(4,1)],[c(1),r(5,.3)],[c(2,0),r(5,.3)]],at:[g(1),r(5,.3)]}],
  ['gate','acc','Asks for the key of the account','direct call',{pts:[[c(1),r(6,0)],[c(1),r(5,.75)],[c(2,0),r(5,.75)]],at:[g(1),r(5,.75)],under:true}],
  ['agent','gate','Calls the model and uses Git, with a pass','HTTPS',across(0,1,r(6))],
  ['gate','model','Sends the call on, with the key','HTTPS',across(1,3,r(6),2)]]},
host:{tab:'3 Host',title:'Inside the host program',say:'It has no database and no key of ours. If it dies, it starts, cleans up and takes the thread again.',cols:4,rows:8,
 edge:[[c(1,'-'),r(0,'-')],[c(2,'+'),r(0,'-')],[c(2,'+'),r(5,'+')],[c(1,'-'),r(5,'+')]],group:[[2,1],[2,4]],
 box:[['server','Server','ext','Container','',0,0,5,'server'],
  ['worker','worker','','Capsule','Takes a thread, runs one turn, sends each step. It counts the places.',1,0,2],
  ['probe','probe','','Capsule','What is installed, signed in, and ready?',1,3,4],
  ['folder','folder','','Capsule','Base, own layer, save and take.',2,0,0],
  ['git','Server gate','ext','Adds the keys','',3,0,0],
  ['a1','Claude Code adapter','','Capsule','',2,1,1],['a2','Codex adapter','','Capsule','',2,2,2],['a3','ACP adapter','','Capsule','',2,3,3],['own','Our own loop','','Capsule','Model and tools are slots.',2,4,4],
  ['p1','Claude Code','ext','Program','',3,1,1],['p2','Codex','ext','Program','',3,2,2],['p3','Other agents','ext','Program','',3,3,3],
  ['gate','gate','','Capsule','For your plans. Checks the pass, picks the account, counts.',2,5,5],
  ['proxy','CLI Proxy API','ext','Program','Signs in to your plans.',3,5,5],
  ['model','Models','ext','Software system','',3,7,7]],
 line:[['worker','server','Asks for a turn, sends each step','WebSocket',across(1,0,r(1))],
  ['probe','server','Tells what works on this host','WebSocket',across(1,0,r(3))],
  ['worker','folder','Wants a folder for the thread','direct call',across(1,2,r(0))],
  ['folder','git','Gets the code, sends saves and pushes','Git',across(2,3,r(0))],
  ['worker','a1 a2 a3 own','Gives the turn to the agent of this thread','direct call',across(1,2,r(2))],
  ['probe','a1 a2 a3 own','Asks each one, with no model call','direct call',across(1,2,r(4))],
  ['a1','p1','Starts it and reads its steps','Agent SDK',across(2,3,r(1))],
  ['a2','p2','Starts it and reads its steps','App Server',across(2,3,r(2))],
  ['a3','p3','Starts it and reads its steps','ACP',across(2,3,r(3))],
  ['own','server','Uses the gate of the server','HTTPS',{pts:[[c(2),r(4,1)],[c(2),h(4)],[c(0,1),h(4)]],at:[c(1),h(4)],under:true}],
  ['p1 p2 p3','gate','Call the model, with only a pass','HTTPS',{pts:[[c(3),r(3,1)],[c(3),r(4,.5)],[g(2),r(4,.5)],[g(2),r(5,.15)],[c(2,1),r(5,.15)]],at:[c(3),r(4,.5)],under:true}],
  ['gate','proxy','Sends it to one account','HTTP',across(2,3,r(5,.8))],
  ['proxy','model','Adds the sign-in and sends the call','HTTPS',{...down(3,5,7),at:[c(3,.5),r(6,.4)]}],
  ['gate','server','Tells tokens and limits','WebSocket',{pts:[[c(2,0),r(5,.8)],[c(0,1),r(5,.8)]],at:[c(1),r(5,.8)]}]]},
page:{tab:'3 Page',title:'Inside the page',say:'It keeps nothing of its own. Close it, open it on another phone, and the same thread is there.',cols:4,rows:4,
 edge:[[c(1,'-'),r(0,'-')],[c(2,'+'),r(0,'-')],[c(2,'+'),r(3,'+')],[c(1,'-'),r(3,'+')]],
 box:[['you','You','who','Person','',0,0,3],
  ['threads','threads','','Capsule','The list, and the box to write.',1,0,0],
  ['thread','thread','','Capsule','One thread: text, questions, waiting tasks.',1,1,3],
  ['feed','feed','','Capsule','Turns log lines into rows.',2,1,1],
  ['paint','painter','','Capsule','Draws a row. Another client has its own.',2,2,2],
  ['cat','catalog','','Capsule','The parts that an agent may draw.',2,3,3],
  ['server','Server','ext','Container','',3,0,3,'server']],
 line:[['you','threads','Pick a thread, write a task','browser',across(0,1,r(0))],
  ['you','thread','Read, and answer','browser',across(0,1,r(2))],
  ['threads','server','Sends tasks, reads the list','WebSocket',across(1,3,r(0),2)],
  ['thread','feed','Asks for the rows','direct call',across(1,2,r(1))],
  ['feed','server','Follows the thread from its last line','WebSocket',across(2,3,r(1))],
  ['thread','paint','Gives it the rows to draw','direct call',across(1,2,r(2))],
  ['paint','cat','Looks up each part','direct call',down(2,2,3)],
  ['server','cat','Gives the agent the same list','shared code',across(3,2,r(3))],
  ['thread','server','Sends your tap','WebSocket',{pts:[[c(1),r(3,1)],[c(1),r(3,'++')],[c(3),r(3,'++')],[c(3),r(3,1)]],at:[c(2),r(3,'++')]}]]},
servers:{tab:'Many servers',title:'Many servers',say:'One program with four roles, in 4 to 8 copies and three zones. Each copy does all four. All roles read and write the main Postgres.',cols:4,rows:6,
 edge:[[c(1,'-'),r(0,'-')],[c(1,'+'),r(0,'-')],[c(1,'+'),r(5,'+')],[c(1,'-'),r(5,'+')]],
 box:[['pages','Pages','','Browser','5,000 open at once.',0,0,1,'page'],
  ['hosts','Hosts','','Machine or container','300. Each one keeps the folders of its threads.',0,2,5,'host'],
  ['rp','Page role','','App server','Sign-in, send, read.',1,0,0,'server'],
  ['rr','Relay role','','App server','Passes jobs on.',1,1,1,'server'],
  ['rw','Work role','','App server','Gives turns to hosts, takes their text.',1,2,2,'server'],
  ['rg','Gate role','','App server','The way out: models, tools, a push. It adds the keys.',1,3,5,'server'],
  ['live','NATS','','Three zones','Growing text, and the wake.',2,0,0],
  ['main','Main Postgres','','Zone A','Threads, queue, timers, limits, list, book.',2,1,3],
  ['kms','Key service','','Managed','Opens the keys of your accounts.',2,4,4],
  ['obj','Object store','','Managed','Files, the backup, and a note of each effect.',3,0,1],
  ['copy','Two copies','','Postgres, zones B and C','One must confirm each write.',3,2,3],
  ['out','Models, GitHub, MCP','ext','Software systems','',3,5,5]],
 line:[['pages','rp','Send and read, on any server','WebSocket',across(0,1,r(0))],
  ['live','rp','Brings text, and "this thread changed"','NATS',across(2,1,r(0))],
  ['rr','main','Takes the jobs that are not sent','SQL',across(1,2,r(1))],
  ['hosts','rw','Say that they live, take a thread, send text','WebSocket',across(0,1,r(2))],
  ['rw','main','Checks the lease, writes lines','SQL',across(1,2,r(2))],
  ['rg','main','Checks the lease before each effect','SQL',across(1,2,r(3))],
  ['main','obj','Backup, all the time','archive',across(2,3,r(1))],
  ['main','copy','Each write waits for one copy','replication',across(2,3,r(3))],
  ['hosts','rg','Model calls, tools and pushes, with a pass','HTTPS',across(0,1,r(4))],
  ['rg','kms','Opens a key','HTTPS',across(1,2,r(4))],
  ['rg','out','Sends the call on, with the key','HTTPS',across(1,3,r(5),2)]]}};
let at='app',sel=null,step=-1;
const esc=s=>s.replace(/&/g,'&amp;').replace(/</g,'&lt;');
const draw=()=>{const v=views[at],pic=$('c4pic'),W=pic.clientWidth,wide=W>=700;
 const n=v.cols,gx=wide?(n===3?150:104):(n===3?40:30),rh=wide?92:58,gy=wide?26:20,cw=(W-gx*(n-1)-12)/n,pad=wide?11:7,top=pad+3;
 const X=p=>p.gap!==undefined?6+(p.gap+1)*cw+p.gap*gx+p.f*gx:6+p.col*(cw+gx)+(p.f==='-'?-pad:p.f==='+'?cw+pad:p.f*cw);
 const Y=p=>p.low!==undefined?top+p.low*(rh+gy)+rh+p.f*gy:top+p.row*(rh+gy)+(p.f==='-'?-pad:p.f==='+'?rh+pad:p.f==='++'?rh+pad+(wide?24:15):p.f*rh);
 const low=v.line.some(l=>l[4].pts.some(p=>p[1].f==='++'));pic.style.height=top+v.rows*(rh+gy)-gy+pad+(low?(wide?30:22):4)+'px';
 const line=pts=>pts.map((p,i)=>(i?'L':'M')+X(p[0]).toFixed(1)+' '+Y(p[1]).toFixed(1)).join('');
 const active=step>=0?[v.walk[step][0]]:sel?v.line.flatMap((l,i)=>l[0].split(' ').includes(sel)||l[1].split(' ').includes(sel)?[i]:[]):[];
 const lit=new Set(active.flatMap(i=>[...v.line[i][0].split(' '),...v.line[i][1].split(' ')]));if(sel)lit.add(sel);
 pic.className='c4'+(lit.size?' pick':'');pic.setAttribute('aria-label',v.title);
 const head=(on)=>`<marker id="c4a${on?1:0}" viewBox="0 0 8 8" refX="7.5" refY="4" markerWidth="${on?5:7}" markerHeight="${on?5:7}" orient="auto"><path d="M0 0L8 4L0 8z" style="stroke:none;fill:${on?'#d8180c':lit.size?'#ccc':'#111'}"/></marker>`;
 const box=v.box.map(b=>{const [id,name,kind,type,words,col,a,z,to]=b,x=X(c(col,0)),y=Y(r(a,0)),end=Array.isArray(z)?Y(r(z[0],z[1])):Y(r(z,1));
  return `<button data-id="${id}" class="${kind}${to?' zoom':''}${lit.has(id)?' lit':''}${sel===id?' sel':''}" style="left:${x.toFixed(1)}px;top:${y.toFixed(1)}px;width:${cw.toFixed(1)}px;height:${(end-y).toFixed(1)}px">${name}<small>${esc(type)}</small>${words&&(end-y>100||words.length<44)?`<span>${esc(words)}</span>`:''}</button>`}).join('');
 const marks=v.line.map((l,i)=>{const on=active.includes(i),p=l[4],q=p.pts,x=X(p.at[0])+(wide||p.at[0].gap===undefined?(!wide&&p.at[1].low!==undefined?16:0):(X(q.at(-1)[0])>X(q[0][0])?-6:6)),y=Y(p.at[1]);
  return wide?`<i class="t${p.side?' side':p.under?' under':''}${on?' lit':''}" style="left:${x.toFixed(1)}px;top:${(p.side?y:p.under?y+4:y-4).toFixed(1)}px;width:${p.side?Math.min(cw/2+gx-20,W-x-10):(p.at[0].gap===undefined?cw:gx-8)}px"><b>${i+1}</b> ${esc(p.short??short(l[2]))}</i>`:`<i class="n${on?' lit':''}" style="left:${x.toFixed(1)}px;top:${y.toFixed(1)}px">${i+1}</i>`}).join('');
 const group=v.group?`<path class="group" d="${line([[c(v.group[0][0],'-'),r(v.group[0][1],'-')]]).replace(/^/,'')}H${X(c(v.group[0][0],1))+(wide?6:4)}V${Y(r(v.group[1][1],1))+(wide?6:4)}H${X(c(v.group[0][0],'-'))}Z"/>`:'';
 pic.innerHTML=`<svg aria-hidden="true"><defs>${head(0)}${head(1)}</defs>${v.edge?`<path class="edge" d="${line(v.edge)}Z"/>`:''}${group}${v.line.map((l,i)=>`<path class="rel${active.includes(i)?' lit':''}" marker-end="url(#c4a${active.includes(i)?1:0})" d="${line(l[4].pts)}"/>`).join('')}</svg>${box}${marks}`;
 $('c4title').textContent=v.title;$('c4say').textContent=v.say;
 $('c4tabs').innerHTML=Object.entries(views).map(([k,o])=>`<button data-go="${k}" class="${k===at?'on':''}" aria-pressed="${k===at}">${o.tab}</button>`).join('');
 const name=id=>id.split(' ').length>1?'the agent':v.box.find(b=>b[0]===id)[1],b=sel&&v.box.find(x=>x[0]===sel);
 const list=(is,many)=>`<ol class="${many?'many':''}">${is.map(i=>{const l=v.line[i];return `<li><b>${i+1}</b><div><p>${name(l[0])} to ${name(l[1])}</p><p>${esc(l[2])} (${esc(l[3])}).</p></div></li>`}).join('')}</ol>`;
 $('c4side').innerHTML=step>=0?`<h3>Step ${step+1} of ${v.walk.length}</h3><p>${esc(v.walk[step][1])}</p><div class="acts"><button data-s="-1" ${step?'':'disabled'}>Back</button><button data-s="1" class="on" ${step<v.walk.length-1?'':'disabled'}>Next step</button><button data-s="0">Close</button></div>`
  :b?`<h3>${b[1]}</h3><p>${esc(b[4]||'')} ${esc(b[9]||'')} <span class="small">${esc(b[3])}.${b[2]==='new'?' New.':''}</span></p><div class="acts" style="margin-bottom:10px">${b[8]?`<button data-go="${b[8]}" class="on">Look inside</button>`:''}<button data-all="1">Show all</button></div>${list(active)}`
  :`${v.walk?'<div class="acts" style="margin:0 0 12px"><button data-s="1" class="red">Follow one task</button></div>':''}${list(v.line.map((_,i)=>i),true)}`;
$('c4out').textContent=at==='app'||at==='parts'||at==='servers'?'not ours':'outside this box';$('c4side').className='c4side'+(step>=0?' steps':'')};
const short=s=>s;
const go=k=>{at=k;sel=null;step=-1;draw()};
$('c4').addEventListener('click',e=>{const b=e.target.closest('button');if(!b)return;const d=b.dataset;
 if(d.go)return go(d.go);
 if(d.s!==undefined){const first=step<0;sel=null;step=+d.s===0?-1:step+ +d.s;draw();if(first)$('c4tabs').scrollIntoView({block:'start'});return}
 if(d.all){sel=null;return draw()}
 if(d.id){step=-1;sel=sel===d.id?null:d.id;draw()}});
let wasW=0;new ResizeObserver(()=>{const w=$('c4pic').clientWidth;if(w!==wasW){wasW=w;draw()}}).observe($('c4pic'));
draw();
}
