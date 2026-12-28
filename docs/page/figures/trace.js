(() => {
  // One run, seen in four ways. Times are seconds from the start of the run.
  const $ = (id) => document.getElementById(id);
  // depth, name, from, to, who makes the span, what it holds, OpenTelemetry name
  const spans = [
    [0, "Run r-31", 0, 60, "host program", "thread shop-1, task t-7, host box. A link to the send of the task.", "invoke_agent"],
    [1, "Make the folder", 0, 3, "host program", "base and own layer", "our own name"],
    [1, "Model call", 3, 10, "gate", "model, first word after 0.9 s, tokens, 92% from the cache", "chat"],
    [1, "Command", 10, 22, "agent", "kind of tool, exit code. Not the command.", "execute_tool"],
    [1, "Subagent", 22, 39, "agent", "name of the subagent, tokens", "invoke_agent"],
    [2, "Model call", 23, 31, "gate", "model, tokens", "chat"],
    [2, "Read a file", 31, 32, "agent", "size. Not the name or the content.", "execute_tool"],
    [2, "Model call", 32, 38, "gate", "model, tokens", "chat"],
    [1, "Model call", 39, 45, "gate", "model, tokens", "chat"],
    [1, "Push", 45, 50, "server", "effect e-3: wanted, outcome, answer 200", "execute_tool"],
    [1, "Model call", 50, 58, "gate", "model, tokens", "chat"],
    [1, "Last lines", 58, 60, "server", "lines 40 to 43, one commit in 3 ms", "our own name"],
  ];
  const views = ["Lines", "Trace", "Numbers", "Program log"];
  let view = 1, at = 0;
  const show = {
    0: () => `<ol class="lns">${[[36, "Run r-31 started: Claude Code on box"], [37, "Ran the tests, 2 fail"], [38, "Subagent \"read the tests\" is done"], [40, "Push to fix-search: wanted"], [41, "Push to fix-search: done"], [42, "\"The search uses the index now.\""], [43, "Result: branch fix-search"]].map(([n, t]) => `<li><b>${n}</b><span>${t}</span></li>`).join("")}</ol><p class="small">For you. The run line has the id of the trace.</p>`,
    1: () => { const s = spans[at]; return `<div class="bars">${spans.map(([d, n, a, b], i) => `<button data-s="${i}" class="bar1 ${i === at ? "on" : ""}" aria-pressed="${i === at}"><span class="n" style="padding-left:${d * 14}px"><b>${n}</b><span>${b - a} s</span></span><span class="trk"><i class="${d ? (d > 1 ? "soft" : "") : "you"}" style="left:${(a / 60) * 100}%;width:${((b - a) / 60) * 100}%"></i></span></button>`).join("")}</div>
      <div class="tdet" aria-live="polite"><p><b>${s[1]}</b>, second ${s[2]} to ${s[3]}</p><p>Made by: ${s[4]}</p><p>It holds: ${s[5]}</p><p>Name: ${s[6]}</p></div>`; },
    2: () => `<div class="bars">${[["Time from \"could start\" to \"started\"", "2 s"], ["Runs that ended well", "+1"], ["Tokens, from the cache", "+184,000"], ["Tokens, new", "+16,000"], ["Tasks that wait with no reason", "0"]].map(([n, v]) => `<div class="bar1"><p class="n"><b>${n}</b></p><p>${v}</p></div>`).join("")}</div><p class="small">What this run adds. The labels are agent, model, account and host. The thread is not a label.</p>`,
    3: () => `<pre style="margin-top:12px"><code>{ "level": "info",
  "message": "run started",
  "run": "r-31", "trace": "5f0c..." }
{ "level": "warn",
  "message": "model is full, wait 2 s",
  "run": "r-31", "trace": "5f0c..." }
{ "level": "info",
  "message": "run ended",
  "how": "result",
  "run": "r-31", "trace": "5f0c..." }</code></pre><p class="small">Each record has the id of the trace, and no words of the task.</p>`,
  };
  const draw = () => {
    $("tracts").innerHTML = views.map((v, i) => `<button data-v="${i}" class="${i === view ? "on" : ""}" aria-pressed="${i === view}">${v}</button>`).join("");
    $("tr").innerHTML = show[view]();
  };
  $("trace").onclick = (e) => {
    const b = e.target.closest("button"); if (!b) return;
    if (b.dataset.v) { view = +b.dataset.v; draw(); }
    else { at = +b.dataset.s; draw(); document.querySelector(`#tr [data-s="${at}"]`).focus({ preventScroll: true }); }
  };
  draw();
})();
