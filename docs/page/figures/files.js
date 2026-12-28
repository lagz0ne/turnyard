(() => {
  // Two hosts and our server. Each move lights what is read, what is written, and what travels.
  const $ = (id) => document.getElementById(id);
  const boxes = {
    a: ["Thread shop-1a", "own layer"], b: ["Thread shop-1", "own layer"], g: ["Git store", "saves"], p: ["Base", "code + packages, nobody writes"],
    s: ["Our server", "files: small packs"], c: ["Thread on host 2", "own layer"], h: ["Git store", "saves"], q: ["Base", "its own"],
  };
  const moves = [
    ["New thread", { p: "read", b: "new" }, "The thread sees the base at once and gets an empty layer. Nothing is copied.", "Moves: nothing"],
    ["Save", { a: "read", g: "new", s: "new" }, "The host looks at the layer and keeps what changed as a Git commit. A small pack goes to our server.", "Moves: 5 changed files"],
    ["Take", { g: "read", b: "new" }, "The other thread gets the save. The host writes only the files that differ.", "Moves: 5 changed files"],
    ["Other host", { s: "read", h: "new", q: "read", c: "new" }, "Host 2 has its own base. It gets the pack and writes the changed files.", "Moves: one small pack"],
    ["Host is gone", { a: "off", b: "off", g: "off", p: "off", s: "read", h: "new", c: "new" }, "All saves up to the last run are on our server. The thread goes on at host 2.", "Lost: only what the last run did not finish"],
    ["Same line", { g: "read", b: "stop" }, "Both threads changed the same line. Nothing is written. The agent gets the list of files and repairs it.", "Moves: nothing"],
  ];
  const box = (k, on) => `<div class="fb ${on[k] ?? ""}"><b>${boxes[k][0]}</b><span>${boxes[k][1]}</span></div>`;
  let at = 1;
  const draw = () => {
    const [, on, say, cost] = moves[at];
    $("fileacts").innerHTML = moves.map(([n], i) => `<button data-i="${i}" class="${i === at ? "on" : ""}" aria-pressed="${i === at}">${n}</button>`).join("");
    $("filepic").innerHTML = `<div class="fh"><h4>Host 1</h4><div class="f2">${box("a", on)}${box("b", on)}</div>${box("g", on)}${box("p", on)}</div><div class="fs">${box("s", on)}</div><div class="fh"><h4>Host 2</h4>${box("c", on)}${box("h", on)}${box("q", on)}</div>`;
    $("filesay").innerHTML = `<b>${cost}</b> ${say}`;
  };
  $("fileacts").onclick = (e) => { const b = e.target.closest("button"); if (!b) return; at = +b.dataset.i; draw(); $("fileacts").children[at].focus(); };
  draw();
})();
