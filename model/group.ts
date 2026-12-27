// A thread starts a group of child threads. Jobs between threads come late, twice, in any order.
const N = 3; type C = "none" | "waits" | "runs" | "ended";
type S = { stop: boolean; got: boolean[]; joins: number; child: C[]; jobs: string[]; ends: number[] };
type R = { once: boolean; mark: boolean; first: boolean };
const step = (s: S, r: R): [string, S][] => { const out: [string, S][] = []; const go = (n: string, f: (t: S) => void) => { const t = structuredClone(s); f(t); t.jobs = [...new Set(t.jobs)].sort(); out.push([n, t]); };
  if (!s.stop && s.joins === 0) go("you stop the parent and its threads", (t) => { t.stop = true; for (let i = 0; i < N; i++) t.jobs.push(`stop ${i}`); });
  const end = (t: S, i: number) => { t.child[i] = "ended"; t.ends[i]!++; t.jobs.push(`end ${i}`); };
  s.child.forEach((c, i) => { if (c === "waits") go(`child ${i} starts`, (t) => { t.child[i] = "runs"; }); if (c === "runs") go(`child ${i} ends`, (t) => end(t, i)); });
  for (const j of s.jobs) for (const again of [false, true]) { const [k, x] = j.split(" "); const i = +x!; go(`${j}${again ? ", and it will come again" : ""}`, (t) => { if (!again) t.jobs = t.jobs.filter((y) => y !== j);
    if (k === "make" && (t.child[i] === "none" || (!r.mark && t.child[i] === "ended" && t.ends[i] === 0))) t.child[i] = "waits";
    if (k === "stop") { if (t.child[i] === "none") { if (r.first) end(t, i); } else if (t.child[i] !== "ended") end(t, i); }
    if (k === "end") { if (r.once && t.got[i]) return; t.got[i] = true; if (t.got.every(Boolean) && !t.stop) t.joins++; } }); }
  return out; };
const check = (name: string, r: R) => { const a: S = { stop: false, got: Array(N).fill(false), joins: 0, child: Array(N).fill("none"), jobs: Array.from({ length: N }, (_, i) => `make ${i}`), ends: Array(N).fill(0) };
  const key = (s: S) => JSON.stringify(s); const seen = new Map<string, { s: S; from?: string; by?: string }>([[key(a), { s: a }]]); const back = new Map<string, string[]>(); const q = [a]; let bad = "", why = "";
  const good = (s: S) => s.jobs.length === 0 && s.child.every((c) => c === "ended") && s.got.every(Boolean) && s.joins === (s.stop ? 0 : 1);
  for (let h = 0; h < q.length && !bad; h++) { const s = q[h]!; const k = key(s); const next = step(s, r);
    if (s.joins > 1) { bad = k; why = "two tasks for one group"; } if (s.stop && s.joins) { bad = k; why = "a stopped group starts a task"; } if (next.length === 0 && !good(s)) { bad = k; why = "stuck"; }
    if (s.stop && s.child.includes("runs") && s.jobs.every((j) => !j.startsWith("stop"))) { bad = k; why = "a child runs after the stop came to all"; }
    for (const [n, t] of next) { const tk = key(t); (back.get(tk) ?? back.set(tk, []).get(tk)!).push(k); if (!seen.has(tk)) { seen.set(tk, { s: t, from: k, by: n }); q.push(t); } } }
  if (!bad) { const ok = new Set([...seen].filter(([, v]) => good(v.s)).map(([k]) => k)); const w = [...ok]; while (w.length) for (const p of back.get(w.pop()!) ?? []) if (!ok.has(p)) { ok.add(p); w.push(p); } const x = [...seen.keys()].find((k) => !ok.has(k)); if (x) { bad = x; why = "no way to the end"; } }
  const path: string[] = []; for (let k: string | undefined = bad; k; k = seen.get(k)!.from) if (seen.get(k)!.by) path.unshift(seen.get(k)!.by!); console.log(name.padEnd(34), seen.size, "states", bad ? `BREAKS: ${why}: ${path.join(" > ")}` : "holds"); };
const all = { once: true, mark: true, first: true }; check("all rules", all); check("without: an end counts once", { ...all, once: false }); check("without: a stop makes a mark", { ...all, first: false });
