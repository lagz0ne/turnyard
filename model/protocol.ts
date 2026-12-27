// The life of a task. `next(s)` gives each thing that can happen now, as a pure function.
// A cut (a lost answer, a dead host) is one more thing that can happen. No step exists only for a cut:
// each side does the next thing that the thread asks for, and says it again until it has an answer.

/** How long a lease lasts, and a call to the outside, in ticks of the clock. */
const LEASE = 2;
const CALL = 1;

export type Item = "line" | "ask" | "push" | "close";
export type Rules = {
  /** A task has an id: the same one twice is one. */ readonly ids: boolean;
  /** A line has the next number: the same one twice is one. */ readonly numbers: boolean;
  /** The thread takes a line only from the lease that it gave last. */ readonly lease: boolean;
  /** The host stops its agent when its time is over. */ readonly clock: boolean;
  /** A new host waits until the old one stopped, or its time is over. */ readonly wait: boolean;
  /** The host stops its agent first, and then says that the turn ends. */ readonly stopFirst: boolean;
  /** The thread writes down a push before it happens. */ readonly intent: boolean;
  /** The thread asks about a push only when its call can no longer happen. */ readonly callEnds: boolean;
};
export const allRules: Rules = { ids: true, numbers: true, lease: true, clock: true, wait: true, stopFirst: true, intent: true, callEnds: true };

type Phase = "none" | "waits" | "open" | "done" | "stopped";
/** An agent on a host. `on`: it may work. `ends`: the host stopped it and says so. */
export type Run = { lease: number; left: number; task: number; at: number; on: boolean; ends: boolean };
type Write = { readonly lease: number; readonly task: number; readonly at: number };

export type State = {
  /** What the agent does for each task. */
  work: Item[][];
  // On disk, in the thread.
  phase: Phase[]; copies: number[]; open: number; at: number; lines: number;
  lease: number; held: boolean; till: number;
  question: "" | "may I" | "did it happen"; push: "" | "wanted" | "done"; callTill: number;
  // What each other part knows. All of it can get lost.
  sent: boolean[]; seen: number; queued: boolean; db: boolean;
  call: { task: number; did: boolean } | null; runs: Run[]; late: Write | null;
  // The world outside, and how much may still go wrong.
  pushes: number[]; cuts: number; stops: number;
};

export const start = (work: Item[][], cuts: number, stops: number): State => ({
  work, phase: work.map(() => "none"), copies: work.map(() => 0), open: -1, at: 0, lines: 0,
  lease: 0, held: false, till: 0, question: "", push: "", callTill: 0,
  sent: work.map(() => false), seen: 0, queued: false, db: true, call: null, runs: [], late: null,
  pushes: work.map(() => 0), cuts, stops,
});

export type Place = "page" | "thread" | "queue" | "host" | "outside" | "";
export type Kind = "send" | "look" | "take" | "write" | "beat" | "stopped" | "call" | "answer" | "question" | "read" | "stop" | "late" | "back" | "time" | "dies" | "queue" | "away";
export type Step = { readonly kind: Kind; readonly from: Place; readonly to: Place; readonly say: string; readonly cut: string; readonly next: State };

const copy = (s: State): State => ({ ...s, phase: [...s.phase], copies: [...s.copies], sent: [...s.sent], call: s.call && { ...s.call }, runs: s.runs.map((x) => ({ ...x })), pushes: [...s.pushes] });
const over = (s: State) => s.phase.filter((x) => x === "done" || x === "stopped").length;
const oldest = (s: State) => (s.open >= 0 ? s.open : s.phase.indexOf("waits"));
/** The thread wants a host now. */
const wants = (s: State) => (s.open >= 0 ? s.question === "" && s.push !== "wanted" : s.phase.includes("waits"));
const freeFor = (s: State, r: Rules) => !r.wait || !s.held || s.till === 0;
export const ended = (s: State) => over(s) === s.phase.length && s.seen === s.phase.length && s.call === null && s.runs.length === 0;

/** What the thread does with a line of a host. It changes `c`. This is the only place that decides. */
const accept = (c: State, w: Write, r: Rules): "ok" | "have" | "busy" | "stop" => {
  if (c.open !== w.task || (r.lease && (w.lease !== c.lease || !c.held || c.till === 0))) return "stop";
  if (r.numbers && w.at < c.at) return "have";
  const item = c.work[w.task]?.[w.at];
  if (item === "push") {
    if (c.push === "wanted" || c.call) return "busy";
    c.push = r.intent ? "wanted" : ""; c.callTill = CALL; c.call = { task: w.task, did: false };
    return "busy";
  }
  c.at = w.at + 1;
  if (item === "line") c.lines++;
  if (item === "ask") c.question = "may I";
  if (item === "close") { c.phase[w.task] = "done"; c.open = -1; c.at = 0; c.lines = 0; c.push = ""; }
  // The host stopped its agent before it said this, so the lease ends here.
  if (item === "ask" || item === "close") { c.held = false; c.till = 0; }
  return "ok";
};

const names = { line: "some text.", ask: "may I push?", push: "push, please.", close: "the turn is over." };

export const next = (s: State, r: Rules = allRules): Step[] => {
  const steps: Step[] = [];
  const add = (kind: Kind, from: Place, to: Place, say: string, change: (c: State) => void, cut = "") => {
    if (cut !== "" && s.cuts === 0) return;
    const c = copy(s);
    if (cut !== "") c.cuts--;
    change(c);
    steps.push({ kind, from, to, say, cut, next: c });
  };
  const lost = "The answer gets lost";

  if (s.db) {
    const n = s.sent.indexOf(false);
    if (n >= 0) {
      const has = s.phase[n] !== "none";
      const save = (c: State) => { if (has && r.ids) return; c.copies[n] = (c.copies[n] ?? 0) + 1; if (!has) c.phase[n] = "waits"; };
      add("send", "page", "thread", has ? `task ${n + 1} again. The thread has it.` : `task ${n + 1}`, (c) => { save(c); c.sent[n] = true; });
      if (!has) add("send", "page", "thread", `task ${n + 1}`, save, lost);
    }
    if (s.question !== "") {
      const did = (s.pushes[s.open] ?? 0) > 0;
      add("answer", "page", "thread", s.question === "may I" ? "yes" : did ? "it happened" : "it did not happen, try it", (c) => {
        if (c.question === "did it happen") { c.push = did ? "done" : ""; if (did) c.at++; }
        c.question = "";
      });
    }
    if (s.stops > 0 && s.open >= 0) add("stop", "page", "thread", "stop", (c) => { c.stops--; c.phase[c.open] = "stopped"; c.open = -1; c.at = 0; c.lines = 0; c.question = ""; c.push = ""; });
    if (s.seen < over(s)) add("read", "thread", "page", "all lines after the last one that it has", (c) => { c.seen = over(c); });
    if (wants(s) && freeFor(s, r) && !s.queued) add("look", "thread", "queue", "look at this thread", (c) => { c.queued = true; });
    if (s.push === "wanted" && s.question === "" && (!r.callEnds || s.callTill === 0)) add("question", "thread", "page", "I do not know if the push happened. Did it?", (c) => { c.question = "did it happen"; });
    if (s.queued && s.runs.length < 2) {
      const yes = wants(s) && freeFor(s, r);
      const give = (c: State) => { c.queued = false; if (!yes) return; c.open = oldest(c); c.phase[c.open] = "open"; c.lease++; c.held = true; c.till = LEASE; };
      add("take", "host", "thread", yes ? `take task ${oldest(s) + 1}, go on at line ${s.at + 1}` : "take. The thread has nothing to do.", (c) => { give(c); if (yes) c.runs.push({ lease: c.lease, left: LEASE, task: c.open, at: c.at, on: true, ends: false }); });
      if (yes) add("take", "host", "thread", `take task ${oldest(s) + 1}`, give, lost);
    }
    s.runs.forEach((x, i) => {
      const item = s.work[x.task]?.[x.at];
      const mine = !r.lease || (x.lease === s.lease && s.held && s.open === x.task);
      const change = (c: State, f: (x: Run) => void) => { const y = c.runs[i]; if (y) f(y); };
      if (x.ends) {
        const free = (c: State) => { if (c.lease === x.lease) { c.held = false; c.till = 0; } };
        add("stopped", "host", "thread", "the agent stopped", (c) => { free(c); c.runs.splice(i, 1); });
        return;
      }
      if (x.left > 0 && item && !(item === "push" && mine && (s.push === "wanted" || s.at > x.at))) {
        const w: Write = { lease: x.lease, task: x.task, at: x.at };
        const last = item === "ask" || item === "close";
        const said = accept(copy(s), w, r);
        const line = `line ${x.at + 1}: ${names[item]}`;
        const before = (c: State) => { if (last && r.stopFirst) change(c, (y) => { y.on = false; }); };
        const after = (c: State) => change(c, (y) => { if (said === "stop") { y.on = false; y.ends = true; } else if (said !== "busy") y.at++; });
        const done = (c: State) => { before(c); accept(c, w, r); if (last && said !== "stop") c.runs.splice(i, 1); else after(c); };
        add("write", "host", "thread", said === "have" ? `${line} The thread has it already.` : said === "stop" ? `${line} Refused: stop.` : line, done);
        if (said === "ok" || said === "busy") {
          add("write", "host", "thread", line, (c) => { before(c); accept(c, w, r); }, lost);
          if (s.late === null) add("write", "host", "thread", line, (c) => { done(c); c.late = w; }, "A copy of it is still on the way");
        }
      }
      if (item === "push" && mine && s.at > x.at) add("read", "thread", "host", "the push is done", (c) => change(c, (y) => { y.at = s.at; }));
      if (x.left < LEASE || !mine) add("beat", "host", "thread", mine ? "still there. Go on." : "still there. No: stop.", (c) => {
        if (mine) c.till = LEASE;
        change(c, (y) => { if (mine) { y.left = LEASE; y.at = Math.max(y.at, c.at); } else { y.on = false; y.ends = true; } });
      });
    });
    if (s.call?.did) add("call", "outside", "thread", "the push is done", (c) => { const m = s.call?.task; c.call = null; if (c.open === m && c.push !== "done" && c.work[c.open]?.[c.at] === "push") { c.push = "done"; c.at++; if (c.question === "did it happen") c.question = ""; } });
    if (s.late) { const w = s.late; const said = accept(copy(s), w, r); add("late", "host", "thread", said === "ok" ? "the late copy" : "the late copy. It changes nothing.", (c) => { c.late = null; accept(c, w, r); }); }
    add("away", "thread", "thread", "", (c) => { c.db = false; }, "The database is away");
  } else add("back", "thread", "thread", "the database is back", (c) => { c.db = true; });

  if (s.call && !s.call.did) add("call", "thread", "outside", "push, with our key", (c) => { if (c.call) { c.call.did = true; c.pushes[c.call.task] = (c.pushes[c.call.task] ?? 0) + 1; } });
  if (s.call) add("dies", "thread", "thread", "", (c) => { c.call = null; }, "The app server dies");
  s.runs.forEach((_, i) => add("dies", "host", "host", "", (c) => { c.runs.splice(i, 1); }, "The host dies"));
  add("queue", "queue", "queue", "", (c) => { c.queued = !c.queued; }, s.queued ? "The queue is emptied" : "The queue says it twice");
  if (s.till > 0 || s.callTill > 0 || s.runs.some((x) => x.left > 0)) add("time", "", "", "time goes by", (c) => {
    c.till = Math.max(0, c.till - 1); c.callTill = Math.max(0, c.callTill - 1);
    for (const x of c.runs) { x.left = Math.max(0, x.left - 1); if (x.left === 0 && !r.clock) x.left = 1; }
    if (c.callTill === 0 && c.call && !c.call.did && r.callEnds) c.call = null;
  });
  return steps;
};

// What must be true in each state. Written apart from the rules above.
export const holds = {
  oneAgent: (s: State) => s.runs.filter((x) => x.on && x.left > 0).length <= 1,
  sentIsKept: (s: State) => s.sent.every((yes, i) => !yes || s.phase[i] !== "none"),
  noTaskTwice: (s: State) => s.copies.every((n) => n <= 1),
  noLineTwice: (s: State) => s.open < 0 || s.lines === (s.work[s.open] ?? []).slice(0, s.at).filter((x) => x === "line").length,
  pushAtMostOnce: (s: State) => s.pushes.every((n) => n <= 1),
  doneMeansPushed: (s: State) => s.phase.every((x, i) => x !== "done" || !s.work[i]?.includes("push") || s.pushes[i] === 1),
  inOrder: (s: State) => s.phase.every((x, i) => x === "none" || x === "waits" || s.phase.slice(0, i).every((y) => y === "done" || y === "stopped")),
};

/** The same state with other lease numbers is the same state. */
export const small = (s: State): State => {
  const all = [...new Set([s.lease, ...s.runs.map((x) => x.lease), ...(s.late ? [s.late.lease] : [])])].sort((a, b) => a - b);
  const n = (x: number) => all.indexOf(x);
  const c = copy(s); c.lease = n(s.lease);
  c.runs = c.runs.map((x) => ({ ...x, lease: n(x.lease) })).sort((a, b) => a.lease - b.lease);
  c.late = s.late && { ...s.late, lease: n(s.late.lease) };
  return c;
};

/** The shortest way on, with no more cuts and no stop. */
export const finish = (from: State, done: (s: State) => boolean = ended): Step[] | null => {
  const seen = new Map<string, readonly [Step, string] | null>([[JSON.stringify(small(from)), null]]);
  let edge = [from];
  while (edge.length > 0) {
    const more: State[] = [];
    for (const s of edge) {
      const at = JSON.stringify(small(s));
      if (done(s)) { const way: Step[] = []; for (let k = seen.get(at); k; k = seen.get(k[1])) way.unshift(k[0]); return way; }
      for (const step of next(s)) { if (step.cut !== "" || step.kind === "stop") continue; const k = JSON.stringify(small(step.next)); if (!seen.has(k)) { seen.set(k, [step, at]); more.push(step.next); } }
    }
    edge = more;
  }
  return null;
};
