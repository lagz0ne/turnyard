import { allRules, ended, holds, next, small, start, type State, type Step } from "./protocol";
const cuts = Number(process.argv[2] ?? 1), off = process.argv[3], stops = Number(process.argv[4] ?? 1);
const r = off ? { ...allRules, [off]: false } : allRules, s0 = start([["line", "ask", "push", "close"], ["line", "close"]], cuts, stops), t0 = Date.now();
const id = new Map([[JSON.stringify(s0), 0]]), from: ([number, Step] | null)[] = [null], back: number[][] = [[]]; const states: (State | null)[] = [s0], end: boolean[] = [];
const path = (j: number) => { const p: string[] = []; for (let a = j; from[a]; a = from[a]![0]) { const x = from[a]![1]; p.unshift(`   ${x.cut ? `** ${x.cut} ** ` : ""}${x.from}>${x.to} ${x.kind}: ${x.say}`); } return p; };
let n = 0;
for (; n < states.length; n++) { const s = states[n]!; end.push(ended(s)); states[n] = null;
  for (const st of next(s, r)) { const c = small(st.next), k = JSON.stringify(c); let j = id.get(k);
    if (j === undefined) { j = states.length; id.set(k, j); states.push(c); from.push([n, { ...st, next: s0 }]); back.push([]);
      const bad = Object.entries(holds).find(([, f]) => !f(c)); if (bad) { const p = path(j); console.log(`BREAKS ${off ? `without ${off}` : ""}: ${bad[0]}, in ${p.length} steps (${n} states)\n${p.join("\n")}`); process.exit(); } }
    if (!st.cut && st.kind !== "stop") back[j]!.push(n); } }
const ok = new Uint8Array(n), todo: number[] = []; end.forEach((e, i) => { if (e) { ok[i] = 1; todo.push(i); } });
while (todo.length) for (const j of back[todo.pop()!]!) if (!ok[j]) { ok[j] = 1; todo.push(j); }
const no = ok.indexOf(0);
console.log(`${off ? `without ${off}` : "all rules"}, up to ${cuts} cuts, ${stops} stop: ${n} states, all rules hold, ${ok.filter((x) => !x).length} states with no way to the end, ${((Date.now() - t0) / 1000).toFixed(1)} s`);
if (no >= 0) console.log("first with no way:\n" + path(no).join("\n") + "\n" + [...id.keys()][no]);
