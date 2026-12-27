(() => {
  // How the words fit together. Each box can show the name that an agent has for it.
  const $ = (id) => document.getElementById(id);
  const [heads, ...rows] = NAMES;
  let at = 0;
  const esc = (t) => t.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);
  const its = (word) => {
    const row = rows.find((r) => r[0] === word);
    return at && row ? `<i>${esc(row[at])}</i>` : "";
  };
  const box = (cls, word, say, inside = "", title = word) =>
    `<div class="w ${cls}"><p><b>${title}</b> <span>${say}</span>${its(word)}</p>${inside}</div>`;
  // Codex and ACP agents cannot stop and go on days later, so they stay in one run.
  const stays = () => at === 2 || at === 3;
  const run = (n, end, say = "one lease, one start of the agent") =>
    box("theirs", "Run", say,
      `<div class="w row">${box("soft", "Model call", "it thinks")}${box("soft", "Tool call", "it acts, then again")}</div><p><span>${end}</span></p>`, `Run ${n}`);
  const draw = () => {
    $("wacts").innerHTML = heads.map((h, i) => `<button data-i="${i}" aria-pressed="${i === at}" class="${i === at ? "on" : ""}">${h}</button>`).join("");
    $("wpic").innerHTML = box("", "Thread", "one agent, one folder, one queue, on one host",
      `<div class="wq">${box("soft", "", "done", "", "Task 1")}${box("", "", "now", "", "Task 2")}${box("soft", "", "waits", "", "Task 3")}</div>` +
      box("", "Task", "what you want, with links and files",
        box("", "Turn", "all the work on this task",
          `<div class="wruns">${run(1, stays() ? "It stays alive while it waits." : "It ends when the agent has a question.")}${box("", "Question", stays() ? "it waits for your answer, and keeps its place" : "it waits for your answer, and uses no place")}${stays() ? run(1, "It ends with the turn.", "the same run goes on") : run(2, "It goes on in the same session.")}</div>` +
          box("", "Result", "the last words, files, a branch")), "Task 2")) +
      `<div class="key wkey" style="margin-top:9px"><span>our server keeps it</span><span class="x">the agent's program does it</span></div>`;
  };
  $("wacts").onclick = (e) => {
    const b = e.target.closest("button");
    if (b) { at = +b.dataset.i; draw(); }
  };
  draw();
})();
