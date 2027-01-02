{
const list=[
['Chat',[['You and one agent','It does the work itself'],['It gives no work away','It has no "delegate"'],['It may','ask, list, read, take, later, push']],`name: chat
start: agent
maxTries: 5
roles:
  agent:
    agent: claude
    files: write
    checkBefore: any
    skills: [any]
    maxContext: 150000
    handoff: { limit: 40000, maxTotal: 10 }
    tools: [ask, list, read,
      take, later, push]
    instructions: ""`],
['Project chat',[['You write in one thread','The role "coordinator"'],['Workers do the work','At most 4 at the same time'],['A worker can ask back','Only the one that gave it the task'],['No yes of yours for each worker','approval: none'],['What you decided is kept','Each new agent gets it at its start']],`name: project-chat
start: coordinator
maxTries: 3
maxDepth: 2
memory:
  decided:
    scope: project
    autoRecall: true
    ttl: none
    limit: 8000
  lessons: ...
roles:
  coordinator:
    files: read
    checkBefore: any
    memory:
      decided: write
      lessons: write
    delegate:
      worker:
        threads: [new, any]
        delivery: [queued, immediate]
        approval: none
        maxParallel: 4
        maxTotal: 20
        timeout: none`],
['Mission',[['One goal, and "done when"','The role "lead"'],['A leg of the road','A doer, with its own check'],['After 3 failed tries','You decide'],['A doer cannot push','"push" is not in its tools'],['What failed is kept for 7 days','So no doer tries it again']],`name: mission
start: lead
maxTries: 3
maxDepth: 2
memory:
  decided: ...
  deadEnds:
    scope: project
    autoRecall: true
    ttl: 7d
    limit: 4000
roles:
  lead:
    memory:
      decided: write
      deadEnds: write
    delegate:
      doer:
        threads: [new, own]
        delivery: [queued, immediate]
        approval: none
        maxParallel: 5
        maxTotal: 30
        timeout: none`]];
const $=id=>document.getElementById(id);let at=0;
const draw=()=>{const s=list[at];$('preacts').innerHTML=list.map((x,i)=>`<button data-u="${i}" class="${i===at?'on':''}" aria-pressed="${i===at}">${x[0]}</button>`).join('');
$('pre').innerHTML=s[1].map(([a,b])=>`<div><b>${a}</b><span>${b}</span></div>`).join('');$('precode').textContent=s[2]};
$('preacts').addEventListener('click',e=>{const b=e.target.closest('button');if(!b)return;at=+b.dataset.u;draw()});draw();
}
