(() => {
  // The three kinds of extra work, on one line of time. The row of places is counted from the runs.
  const $ = (id) => document.getElementById(id);
  // a bar: [from, to, kind, words]. "run" and "ask on" use a place.
  const kinds = [
    { name: "Subagent", lanes: [
      ["shop-1", "the run of the thread", [[0, 100, "run", "one run, one place"]]],
      ["read the tests", "subagent", [[14, 56, "soft", "works"]]],
      ["find the callers", "subagent", [[14, 34, "soft", "works"], [34, 52, "you", "asks"], [52, 74, "soft", "works"]]],
    ], say: ["The agent starts two helpers inside its own program.", "One helper needs a yes. You see the question in shop-1, with the name of the helper. In this picture the run stays alive while you answer.", "The agent gets both answers and goes on. All tokens count for this turn."] },
    { name: "Background command", lanes: [
      ["shop-1", "the run of the thread", [[0, 100, "run", "one run, one place"]]],
      ["the agent's words", "", [[0, 42, "soft", "\"Tests run now\""], [80, 100, "soft", "\"All pass\""]]],
      ["bun test", "background command", [[24, 80, "soft", "runs"]]],
    ], say: ["The agent starts the tests in the background and says its words.", "The turn is not over, because the command still runs. After the last words it has 10 minutes.", "The command ends, and the agent speaks again. Now the turn is over."] },
    { name: "Child threads", lanes: [
      ["shop-1", "parent", [[0, 14, "run", "gives"], [14, 78, "wait", "3 children"], [78, 100, "run", "joins"]]],
      ["shop-1a", "child, Codex", [[14, 48, "run", "runs"]]],
      ["shop-1b", "child, Claude Code", [[14, 30, "run", "runs"], [30, 48, "you", "asks you"], [48, 66, "run", "goes on"]]],
      ["shop-1c", "child, Claude Code", [[14, 78, "run", "runs"]]],
    ], say: ["The parent starts three threads with one call of delegate. Its preset permits that. Its run ends, and it uses no place.", "Each child has its own folder and place. The one that asks you gives its place back while it waits.", "After the last child, the parent gets one task with the three results, and joins the branches."] },
  ];
  let at = 2;
  const draw = () => {
    const k = kinds[at];
    const cuts = [...new Set([0, 100, ...k.lanes.flatMap(([, , bars]) => bars.flatMap(([a, b]) => [a, b]))])].sort((a, b) => a - b);
    const uses = cuts.slice(1).map((to, i) => [cuts[i], to, k.lanes.flatMap((l) => l[2]).filter(([a, b, c]) => c === "run" && a <= cuts[i] && b >= to).length]);
    const use = uses.reduce((all, [a, b, n]) => { const last = all.at(-1); if (last && last[2] === n) last[1] = b; else all.push([a, b, n]); return all; }, []);
    $("paracts").innerHTML = kinds.map((x, i) => `<button data-i="${i}" class="${i === at ? "on" : ""}" aria-pressed="${i === at}">${x.name}</button>`).join("");
    $("par").innerHTML = `<div class="bars">${k.lanes.map(([n, w, bars]) => `<div class="bar1"><p class="n"><b>${n}</b><span>${w}</span></p><div class="trk">${bars.map(([a, b, c, t]) => `<i class="${c}" style="left:${a}%;width:${b - a}%">${t}</i>`).join("")}</div></div>`).join("")}
      <div class="bar1"><p class="n"><b>Places in use</b></p><div class="use">${use.map(([a, b, n]) => `<i style="width:${b - a}%">${n}</i>`).join("")}</div></div></div>
      <ol class="say">${k.say.map((x) => `<li>${x}</li>`).join("")}</ol>`;
  };
  $("paracts").onclick = (e) => { const b = e.target.closest("button"); if (b) { at = +b.dataset.i; draw(); } };
  draw();
})();
