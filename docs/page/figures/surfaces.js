{
const list=[
['Page','Watch',"You, signed in","Everything: text, choices, drawings","Buttons",`you open the thread\n  read after 0, then watch`],
['Terminal app','Watch',"You, with the key of this computer","Text, choices, tables. A drawing is a link to the page.","Keys 1, 2, 3",`$ turnyard\n  Needs you   shop-1  Which index?\n  Running     site-3  Fix the menu`],
['Command line','Wait, or ask',"You, or the key of a script","Text, or JSON for a program","A second command",`$ turnyard send shop-1 --wait \\\n    "Fix the search"\nneeds you: q7 Which index?\n  1 by name   2 by name and price\n$ echo $?\n10            # needs you\n$ turnyard answer shop-1 q7 2 --wait\ndone: pushed branch fix-search`],
['API','All four',"A key, and what it may do","JSON lines. Each has a number.","One call, if the key may",`POST /threads/shop-1/tasks\n  Idempotency-Key: ci-481\n  { "text": "Fix the search" }\n\nGET  /threads/shop-1/lines?after=12\nGET  /threads/shop-1/lines   # live\n  Last-Event-ID: 12`],
['Slack','Be told',"Your paired account. Others give information.","Text and up to a few buttons","Buttons in Slack",`you   @turnyard fix the slow search\nbot   I have it. Thread shop-1.\nbot   Which index?  [By name] [Both]\nyou   (tap)\nbot   Done. Branch fix-search.`],
['GitHub','Be told',"Who wrote the comment. Only you give a yes.","Text, one comment that we edit","Not here: a link to the page",`issue 42, label "turnyard"\n  = send({ thread: "issue-42",\n      id: "gh-issue-42", ... })\nbot   Working on it.\n      Done: pull request 57.`],
['Phone message','Be told',"You","One line of text","Two buttons, or open the page",`shop-1 needs you\nWhich index?\n[By name]  [Open]`],
['Another agent','Wait, or ask',"Its own key. Its words are never your yes.","Text","Never",`tools it gets over MCP:\n  send   put work in a thread\n  read   lines after a number\n  wait   until it ends or needs you`]];
const $=id=>document.getElementById(id);let at=2;
const draw=()=>{const s=list[at];$('suracts').innerHTML=list.map((x,i)=>`<button data-u="${i}" class="${i===at?'on':''}" aria-pressed="${i===at}">${x[0]}</button>`).join('');
$('sur').innerHTML=[['Stays in touch by',s[1]],['Who speaks',s[2]],['How it shows a result',s[3]],['How you answer a question',s[4]]].map(([a,b])=>`<div><b>${a}</b><span>${b}</span></div>`).join('');
$('surcode').textContent=s[5]};
$('suracts').addEventListener('click',e=>{const b=e.target.closest('button');if(!b)return;at=+b.dataset.u;draw()});draw();
}
