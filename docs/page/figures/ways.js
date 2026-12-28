{
const list=[
['Project chat',[['You write in one place','One thread, with a skill'],['It gives the work to others','list, read, send'],['It remembers','Notes in a file of the project'],['It asks you','A question, as in each thread']],`you    Search is slow
chat   list({ project: "shop" })
       send({ thread: "search",
         id: "chat-1",
         text: "Search is slow" })`],
['Mission',[['A goal, and "done when"','A file in the project'],['A leg of the road','A task in its own thread'],['One leg waits for another','It sends the next task later'],['Proof of the end','A task for a command']],`mission({
  goal: "Search under 100 ms",
  check: "bun run bench:search",
  road: [
    { id: "index",
      text: "Add an index" },
    { id: "use", text: "Use it",
      after: ["index"] },
  ],
})`],
['Board',[['A card','A thread'],['A column','What the thread does now: list'],['A new card','send'],['Move a card up','move']],`Waits      Runs       Needs you
menu       search     shop-1
docs                  Which index?`]];
const $=id=>document.getElementById(id);let at=0;
const draw=()=>{const s=list[at];$('wayacts').innerHTML=list.map((x,i)=>`<button data-u="${i}" class="${i===at?'on':''}" aria-pressed="${i===at}">${x[0]}</button>`).join('');
$('way').innerHTML=s[1].map(([a,b])=>`<div><b>${a}</b><span>${b}</span></div>`).join('');$('waycode').textContent=s[2]};
$('wayacts').addEventListener('click',e=>{const b=e.target.closest('button');if(!b)return;at=+b.dataset.u;draw()});draw();
}
