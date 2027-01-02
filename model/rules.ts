import { createScope } from "@tinkered/core";

import type { Rights } from "../src/presets/shapes";
import { decide } from "../src/thread/decide";
import { EARLY, LEASE } from "../src/thread/numbers";
import type { Decision, Input, Line, Rule, Thread } from "../src/thread/shapes";
import { nextLook, wantsHost } from "../src/thread/view";

// The rules of the app, in each order of events. This runs the app's own `decide`. Around it is a
// small world: a page, hosts with agents, and calls to the outside. A cut (a lost answer, a late
// copy, a host or a server that dies, a store that is away) is one more thing that can happen.
//
//   bun model/rules.ts             all parts, and each rule taken away once
//   bun model/rules.ts --part 0    one part

const TICK = 60_000;

/** So many tokens fit in a session, when its preset has a limit. */
const FULL = 5;

/** One task goes on in so many fresh sessions, before a person decides. */
const HANDED = 1;

/** "red" and "green": the check of the task fails before the work, and passes after it. "miss": the agent
 * says that it is done, and the check still fails. "mess": it says so too, and it changed files that its
 * role may only read. "pass": the check passes before the work, and its role permits that. "slow": the
 * agent works on and on, and another thread gave this task, with a limit for its time. "full": its session
 * has as much as its preset permits. "handoff" and "ends": the agent writes down the next step, and its
 * session ends, but not its task. */
type Item =
  | "text"
  | "ask"
  | "push"
  | "fault"
  | "pass"
  | "red"
  | "miss"
  | "green"
  | "mess"
  | "slow"
  | "full"
  | "handoff"
  | "ends"
  | "end";

/** What its preset permits. */
const role = (
  files: Rights["files"],
  checkBefore: Rights["checkBefore"] = "fails",
  maxContext: Rights["maxContext"] = "none",
): Rights => ({
  preset: "p",
  version: 1,
  name: "agent",
  files,
  checkBefore,
  maxContext,
  handoff: { limit: 1, maxTotal: HANDED },
  tools: ["ask", "push"],
  maxTries: 5,
});

/** One start of an agent. `age`: ticks since the last good beat was sent. */
type Run = {
  lease: number;
  /** The task that it works on. */
  task: number;
  age: number;
  n: number;
  at: number;
  /** The agent may work. */ on: boolean;
  /** The host stopped it for good, and says so. */ ends: boolean;
  /** The last word is on its way: the host says it until it has an answer. */ last: boolean;
};

/** What is in a backup. */
type Had = Pick<World, "thread" | "ids" | "over" | "got" | "place">;

type World = {
  readonly work: readonly (readonly Item[])[];
  readonly rule: Rule;
  now: number;
  thread: Thread | undefined;
  ids: string[];
  /** What the open turn has: one entry for each item of its work. */
  got: Item[];
  /** Each task that is over, in order. */
  over: number[];
  // What each other part knows. All of it can get lost.
  sent: boolean[];
  runs: Run[];
  calls: { effect: string; task: number; until: number; did: boolean }[];
  /** The machine whose files are the newest ones. */
  place: string;
  late: Input | undefined;
  away: boolean;
  // The world outside, and how much can still go wrong.
  pushes: number[];
  cuts: number;
  stops: number;
  moves: number;
  /** A backup can come back so often. */
  backs: number;
  had: Had | undefined;
  /** The tasks with a call that the backup does not know. */
  notes: number[];
  /** After a restore, no machine gets the thread before this time. */
  quiet: number;
  restored: boolean;
  /** You heard that a push of this task went out after the backup. */
  asked: boolean[];
  /** Its session is full, and its turn is over or went on. So no agent works with that session again. */
  spent: boolean;
  /** So many sessions handed its task on, since you said that it may go on. */
  handed: number;
  /** You can delete the thread so often. */
  deletes: number;
  /** It said yes to that. */
  deleted: boolean;
  /** A line that the thread should not have. */
  bad: string;
};

type Rules = {
  readonly decide: (input: Parameters<typeof ask>[0]) => Decision;
  /** The host freezes its agent before the lease is over. */ readonly clock: boolean;
  /** The host stops its agent, and only then says the last word. */ readonly stopFirst: boolean;
  /** A call that did not go out in its time never goes out. */ readonly callEnds: boolean;
  /** After a restore, no thread gives a lease for a time. */ readonly quiet: boolean;
  /** A note of each call is not in the backup. */ readonly notes: boolean;
  /** The world that needs this rule. None: two short tasks. */ readonly in?: World;
};

const scope = createScope();

type Ask = { id: string; thread: Thread | undefined; input: Input; now: number };
const ask = (input: Ask) => scope.run(decide, { input });
const wants = (thread: Thread, now: number) => scope.run(wantsHost, { input: { thread, now } });
const lookAt = (thread: Thread, now: number) => scope.run(nextLook, { input: { thread, now } });

const base: Rules = {
  decide: ask,
  clock: true,
  stopFirst: true,
  callEnds: true,
  quiet: true,
  notes: true,
};

/** The leases after a restore start above this. */
const ABOVE = 1000;

const taskNo = (id: string) => Number(id.slice(1));

const copy = (w: World): World => ({
  ...w,
  ids: [...w.ids],
  got: [...w.got],
  over: [...w.over],
  sent: [...w.sent],
  runs: w.runs.map((run) => ({ ...run })),
  calls: w.calls.map((call) => ({ ...call })),
  pushes: [...w.pushes],
  notes: [...w.notes],
  asked: [...w.asked],
});

/** The next item of the open turn. */
const itemNow = ({ thread, work, got }: World) =>
  thread?.turn && work[taskNo(thread.turn.task.id)]?.[got.length];

/** What a line means for the work of its task. */
const note = (w: World, { body }: Line) => {
  switch (body.kind) {
    case "task":
      if (w.over.includes(taskNo(body.task.id))) w.bad = "a task started twice";
      w.got = [];
      w.handed = 0;
      return;
    case "text":
      w.spent = w.got.at(-1) === "handoff";
      if (w.spent) w.handed += 1;
      w.got.push(w.spent ? "ends" : "text");
      return;
    case "full":
    case "handoff":
      w.got.push(body.kind);
      return;
    case "answer":
      if (body.value === "1" || body.value === "main") w.got.push("ask");
      w.handed = 0;
      return;
    case "outcome":
      // After a restore it can be a call that the work did not come to yet.
      if (body.end === "done" && (!w.restored || itemNow(w) === "push")) w.got.push("push");
      return;
    case "checked":
      if (body.when === "before") w.got.push(body.passed ? "pass" : "red");
      else w.got.push(body.passed ? "green" : "miss");
      return;
    case "changed":
      w.got.push("mess");
      return;
    case "close":
      w.spent = w.got.lastIndexOf("full") > w.got.lastIndexOf("ends");
      w.over.push(taskNo(body.task));
      if (body.end === "done") w.got.push("end");
      if (body.end === "done" && w.got.join() !== w.work[taskNo(body.task)]?.join()) {
        w.bad = `a turn ended with ${w.got.join()}`;
      }
      if (body.end === "skipped" && !w.work[taskNo(body.task)]?.includes("fault")) {
        w.bad = "nobody worked on a task";
      }
      w.got = [];
      return;
    case "run":
    case "did":
    case "wanted":
    case "question":
    case "fault":
    case "saved":
    case "unsaved":
    case "joined":
    case "summary":
    case "moved":
      return;
  }
};

/** A machine gets the thread. Another one than before must start from the last save, in a new folder,
 * and not with a session that only the old one has. */
const arrive = (w: World, host: string, now: Thread) => {
  const isMove = w.place !== "" && w.place !== host;
  const isNew = now.moved?.n !== w.thread?.moved?.n;
  if (isMove !== isNew) w.bad = "its agent works with old files";
  w.place = host;
  if (w.spent && now.session !== undefined) w.bad = "its agent goes on with a full session";
  w.spent = false;
  if (w.handed > HANDED) w.bad = "a task goes round for ever";
};

/** Says one thing to the thread, and changes the world by what it answers. */
const say = (w: World, r: Rules, input: Input): Decision => {
  const said = r.decide({ id: "t", thread: w.thread, input, now: w.now });
  if (said.kind !== "step") return said;

  if (input.kind === "take") arrive(w, input.host, said.thread);
  // The agent opens a session at once, when the thread has none.
  const session = input.kind === "take" ? (said.thread.session ?? "s") : said.thread.session;
  w.thread = { ...said.thread, session };
  if (input.kind === "delete") w.deleted = true;
  if (said.task) w.ids.push(said.task);
  for (const line of said.lines) note(w, line);
  if (said.act) {
    const task = taskNo(said.thread.turn?.task.id ?? "");
    w.calls.push({ effect: said.act.id, task, until: said.act.until, did: false });
    if (w.had && !w.notes.includes(task)) w.notes.push(task);
  }
  return said;
};

type Next = { readonly say: string; readonly cut: string; readonly world: World };

const input = (w: World, run: Run, item: Exclude<Item, "slow">): Input => {
  const about = { kind: "write", lease: run.lease, n: run.n + 1, rule: w.rule } as const;
  switch (item) {
    case "text":
      return { ...about, word: { kind: "text", text: "." } };
    case "ask":
      return { ...about, word: { kind: "ask", ask: "Where?", choices: ["main", "other"] } };
    case "push":
      return { ...about, word: { kind: "want", call: { name: "push", input: "main" } } };
    case "fault":
      return { ...about, word: { kind: "fault", why: "full" } };
    case "pass":
    case "red":
    case "miss":
    case "green": {
      const passed = item === "green" || item === "pass";
      return { ...about, word: { kind: "checked", run: "c", passed, text: "" } };
    }
    case "mess":
      return { ...about, word: { kind: "changed", files: ["a"] } };
    case "full":
      return { ...about, word: { kind: "full", size: FULL } };
    case "handoff":
      return { ...about, word: { kind: "handoff", next: "go on" } };
    case "ends":
    case "end":
      return { ...about, word: { kind: "end", text: "done" } };
  }
};

/** The servers stop, and the stores get the backup. The machines know nothing of it. */
const restore = (w: World, r: Rules) => {
  const { had } = w;
  if (!had) return;
  Object.assign(w, {
    ...had,
    ids: [...had.ids],
    over: [...had.over],
    got: [...had.got],
    had: undefined,
    restored: true,
    backs: 0,
    calls: [],
  });
  w.sent = w.sent.map((_, n) => had.ids.includes(`t${n}`));
  // Nobody is signed in any more, and what a server was about to do is gone. Only a machine can still
  // say what it wanted to say.
  if (w.late && !("lease" in w.late)) w.late = undefined;
  if (r.quiet) w.quiet = w.now + LEASE;

  const lost = r.notes ? w.notes : [];
  w.notes = [];
  for (const task of lost) w.asked[task] = true;
  if (w.thread)
    say(w, r, { kind: "lost", calls: lost.map(() => ({ name: "push", input: "main" })) });
};

/** The true answer of a person who can look at the world outside. */
const trueAnswer = (w: World, thread: Thread) => {
  const { question, turn } = thread;
  switch (question?.about) {
    case "agent":
      return "1";
    case "may":
      return "yes";
    case "happened":
      // Without a turn, it is about a call from after the backup.
      if (!turn) return w.pushes.some(Boolean) ? "it happened" : "it did not happen";
      return (w.pushes[taskNo(turn.task.id)] ?? 0) > 0 ? "it happened" : "run it again";
    case "tries":
      return w.work[taskNo(turn?.task.id ?? "")]?.includes("fault") ? "skip" : "try again";
    case undefined:
      return "";
  }
};

const next = (w: World, r: Rules): Next[] => {
  const all: Next[] = [];
  const add = (what: string, change: (c: World) => void, cut = "") => {
    if (cut && !w.cuts) return;
    const c = copy(w);
    if (cut) c.cuts--;
    change(c);
    all.push({ say: what, cut, world: c });
  };
  /** Says it, and what the one who said it does with the answer. The answer can get lost. */
  const tell = (
    who: string,
    what: Input,
    then: (c: World, said: Decision) => void,
    before: (c: World) => void = () => {},
  ) => {
    const name = `${who}: ${JSON.stringify("word" in what ? what.word : what)}`;
    add(name, (c) => {
      before(c);
      then(c, say(c, r, what));
    });
    add(
      name,
      (c) => {
        before(c);
        say(c, r, what);
      },
      "its answer gets lost",
    );
    if (!w.late) {
      add(
        name,
        (c) => {
          before(c);
          then(c, say(c, r, what));
          c.late = what;
        },
        "a copy of it is still on the way",
      );
    }
  };

  const { thread } = w;
  if (w.backs && !w.had) {
    add("a backup", (c) => {
      const { ids, over, got, place } = copy(w);
      c.had = { thread, ids, over, got, place };
    });
  }
  if (w.had) add("the backup comes back", (c) => restore(c, r));

  if (w.away) add("the store is back", (c) => void (c.away = false));
  else {
    add("", (c) => void (c.away = true), "the store is away");

    const n = w.sent.indexOf(false);
    if (n >= 0) {
      const id = `t${n}`;
      const all = w.work.flat();
      const work = w.work[n] ?? [];
      const check = work.includes("red") || work.includes("pass") ? { run: "c" } : undefined;
      const order = { thread: "q", task: id, depth: 1, timeout: "2m" } as const;
      const task = { id, by: "me", text: "go", how: "next", at: 0, check } as const;
      const send = {
        kind: "send",
        task,
        had: w.ids.includes(id),
        project: "p",
        agent: "a",
        role: role(
          all.includes("mess") ? "read" : "write",
          all.includes("pass") ? "any" : "fails",
          all.includes("full") ? FULL : "none",
        ),
        order: work.includes("slow") ? order : undefined,
      } as const;
      const know = (c: World) => void (c.sent[n] = !c.deleted);
      add(`page: task ${n}`, (c) => {
        say(c, r, send);
        know(c);
      });
      add(`page: task ${n}`, (c) => void say(c, r, send), "its answer gets lost");
    }

    if (w.late) {
      const { late } = w;
      add(`a late copy: ${JSON.stringify(late)}`, (c) => {
        c.late = undefined;
        say(c, r, late);
      });
    }
  }

  if (thread && !w.away) {
    if (thread.question) {
      const value = trueAnswer(w, thread);
      tell("page", { kind: "answer", question: thread.question.id, value, by: "me" }, () => {});
    }
    if (w.stops && thread.turn) {
      add("page: stop", (c) => {
        c.stops--;
        say(c, r, { kind: "stop" });
      });
    }
    if (w.stops && !thread.account) {
      add("page: use another account", (c) => {
        c.stops--;
        say(c, r, { kind: "use", account: "own" });
      });
    }
    if (w.moves && w.place) {
      const host = w.place === "h" ? "g" : "h";
      add("page: move it to the other machine", (c) => {
        c.moves--;
        say(c, r, { kind: "on", host });
      });
    }
    if (w.deletes) {
      tell("page", { kind: "delete", saves: [] }, (c, said) => {
        if (said.kind === "step") c.deletes--;
      });
    }
    if (thread.paused) add("page: go on", (c) => void say(c, r, { kind: "go" }));
    if ((lookAt(thread, w.now) ?? Infinity) <= w.now) {
      add("server: look", (c) => void say(c, r, { kind: "look" }));
    }
    if (w.now >= w.quiet && wants(thread, w.now) && w.runs.length < 2) {
      // The other machine asks too, when the first one had it.
      for (const host of w.place ? ["h", "g"] : ["h"]) {
        tell("host", { kind: "take", host, above: w.restored ? ABOVE : 0 }, (c, said) => {
          if (said.kind !== "step") return;
          const { n: lease } = said.thread.lease;
          // The agent can change the files again, so the host must check them again.
          if (c.got.at(-1) === "green") c.got.pop();
          const fresh = { age: 0, n: 0, on: true, ends: false, last: false };
          const task = taskNo(said.thread.turn?.task.id ?? "t0");
          c.runs.push({ ...fresh, lease, task, at: c.got.length });
        });
      }
    }
    for (const [i, { did, effect }] of w.calls.entries()) {
      if (!did) continue;
      tell("server", { kind: "outcome", effect, end: "done", text: "" }, (c) => {
        c.calls.splice(i, 1);
      });
    }
  }

  for (const [i, run] of w.runs.entries()) {
    const mine = (c: World, change: (run: Run) => void) => {
      const own = c.runs[i];
      if (own) change(own);
    };
    const drop = (c: World) => void c.runs.splice(i, 1);

    add("", drop, "the host dies");
    if (w.away) continue;

    if (run.ends) {
      tell("host", { kind: "stopped", lease: run.lease }, drop);
      continue;
    }

    const item = w.work[run.task]?.[run.at];
    const waits = item === "push" && thread?.lease.n === run.lease && thread.lease.wrote > run.n;
    if (item && item !== "slow" && (run.on || run.last) && !waits) {
      const last = ["ask", "fault", "miss", "mess", "ends", "end"].includes(item);
      if (item === "green" && run.on) {
        tell("a host that forgets the check", input(w, run, "end"), (c, said) => {
          if (said.kind === "step") return drop(c);
          mine(c, (own) => Object.assign(own, { on: false, ends: true }));
        });
      }
      if (item === "full" && run.on) {
        tell("a host that hands on a session with room", input(w, run, "handoff"), (c, said) => {
          if (said.kind === "no") mine(c, (own) => Object.assign(own, { on: false, ends: true }));
        });
      }
      tell(
        "host",
        input(w, run, item),
        (c, said) => {
          if (said.kind === "no") {
            mine(c, (own) => Object.assign(own, { on: false, ends: true, last: false }));
          } else if (last) drop(c);
          else if (["text", "pass", "red", "green", "full", "handoff"].includes(item))
            mine(c, (own) => Object.assign(own, { n: own.n + 1, at: own.at + 1 }));
        },
        (c) => {
          if (last && r.stopFirst) mine(c, (own) => Object.assign(own, { on: false, last: true }));
        },
      );
    }

    // A frozen agent, or one that waits for its call, learns by a beat how it goes on.
    if (!run.last) {
      tell("host", { kind: "beat", lease: run.lease }, (c, said) => {
        mine(c, (own) => {
          if (said.kind !== "step") return Object.assign(own, { on: false, ends: true });
          Object.assign(own, { age: 0, on: true });
          if (waits && !said.thread.turn?.effect) {
            Object.assign(own, { n: said.thread.lease.wrote, at: c.got.length });
          }
          return own;
        });
      });
    }
  }

  for (const [i, { did, task }] of w.calls.entries()) {
    add("", (c) => void c.calls.splice(i, 1), "the server dies in the call");
    if (did) continue;
    add("outside: the push happens", (c) => {
      const call = c.calls[i];
      if (call) call.did = true;
      c.pushes[task] = Math.min(2, (c.pushes[task] ?? 0) + 1);
    });
  }

  const later = thread && lookAt(thread, w.now) !== undefined;
  if (later || w.now < w.quiet || w.calls.length || w.runs.some((run) => run.age * TICK < LEASE)) {
    add("a minute goes by", (c) => {
      c.now += TICK;
      for (const run of c.runs) {
        run.age++;
        if (r.clock && run.age * TICK >= LEASE - EARLY) run.on = false;
      }
      if (r.callEnds) c.calls = c.calls.filter((call) => call.did || call.until > c.now);
    });
  }
  return all;
};

/** What must be true in each state. Written apart from the rules. */
const holds: Record<string, (w: World) => boolean> = {
  "a deleted thread stays deleted": (w) => !w.deleted || w.thread?.gone !== undefined,
  "no agent works on a deleted thread": (w) => !w.deleted || !w.runs.some((run) => run.on),
  "never two agents on one thread": (w) => w.runs.filter((run) => run.on).length <= 1,
  "a sent task is kept": (w) => w.sent.every((yes, n) => !yes || w.ids.includes(`t${n}`)),
  "a task is there once": (w) => new Set(w.ids).size === w.ids.length,
  "each task ends once, in order": (w) => w.over.every((n, i) => n === i),
  "its agent has the newest files": (w) => w.bad !== "its agent works with old files",
  "no task goes round for ever": (w) => w.bad !== "a task goes round for ever",
  "no agent goes on with a full session": (w) => w.bad !== "its agent goes on with a full session",
  "no line is lost or double": (w) => {
    const work = w.work[taskNo(w.thread?.turn?.task.id ?? "t0")] ?? [];
    return !w.bad && w.got.every((item, i) => item === work[i]);
  },
  "a push happens at most once, or you hear of it": (w) =>
    w.pushes.every((n, task) => n <= 1 || w.asked[task] === true),
};

const ended = (w: World) => {
  if (w.runs.length || w.calls.length) return false;
  return w.deleted || (w.over.length === w.work.length && w.sent.every(Boolean));
};

/** The same world with other numbers for its leases, its ids and its clock is the same world. */
const small = (w: World): World => {
  const c = copy(w);
  const { late, thread, had } = c;
  const leases = [
    thread?.lease.n,
    had?.thread?.lease.n,
    ...c.runs.map((run) => run.lease),
    late && "lease" in late ? late.lease : undefined,
  ];
  const order = [...new Set(leases.filter((n) => n !== undefined))].toSorted((a, b) => a - b);
  // None at all stays 0: no machine had the thread yet.
  const lease = (n: number) => n && order.indexOf(n) + 1;

  const lateId =
    late?.kind === "answer" ? late.question : late?.kind === "outcome" ? late.effect : undefined;
  const idsOf = ({ question, answered, turn }: Partial<Thread>) => [
    question?.id,
    answered?.question === lateId ? lateId : undefined,
    turn?.effect?.id,
    question && "effect" in question ? question.effect : undefined,
  ];
  const found = [
    ...idsOf(thread ?? {}),
    ...idsOf(had?.thread ?? {}),
    ...c.calls.map((call) => call.effect),
    lateId,
  ]
    .filter((id) => id !== undefined)
    .toSorted((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
  const ids = [...new Set(found)];
  const id = (old: string) => `${old.slice(0, 1)}${ids.indexOf(old) + 1}`;
  const time = (at: number) => Math.max(0, at - c.now);

  const smallThread = (one: Thread): Thread => {
    const { question, answered, turn } = one;
    const { effect } = turn ?? {};
    const known = answered?.question === lateId ? answered : undefined;
    const renamed =
      question?.about === "happened"
        ? { ...question, id: id(question.id), effect: id(question.effect), ask: "" }
        : question && { ...question, id: id(question.id), ask: "" };
    return {
      ...one,
      rev: 0,
      last: ids.length,
      lease: { ...one.lease, n: lease(one.lease.n), until: time(one.lease.until) },
      turn: turn && {
        ...turn,
        from: 0,
        effect: effect && { ...effect, id: id(effect.id), until: time(effect.until) },
      },
      question: renamed,
      answered: known && { ...known, question: id(known.question) },
      notBefore: time(one.notBefore ?? 0) || undefined,
      // So long it was at work already.
      orders: one.orders?.map((order) =>
        order.since === undefined
          ? order
          : {
              ...order,
              since: 0,
              spent: Math.min(2 * TICK, (order.spent ?? 0) + c.now - order.since),
            },
      ),
    };
  };

  if (late && "lease" in late) c.late = { ...late, lease: lease(late.lease) };
  if (late?.kind === "answer") c.late = { ...late, question: id(late.question) };
  if (late?.kind === "outcome") c.late = { ...late, effect: id(late.effect) };
  c.calls = c.calls.map((call) => ({
    ...call,
    effect: id(call.effect),
    until: time(call.until),
  }));
  c.runs = c.runs
    .map((run) => ({ ...run, lease: lease(run.lease), age: Math.min(run.age, 3) }))
    .toSorted((a, b) => a.lease - b.lease);
  if (thread) c.thread = smallThread(thread);
  if (had?.thread) c.had = { ...had, thread: smallThread(had.thread) };
  c.quiet = time(c.quiet);
  c.now = 0;
  return c;
};

type Found = { readonly states: number; readonly breaks?: string; readonly way: readonly string[] };

const check = (first: World, r: Rules): Found => {
  // 64 bits of each state in place of its words, as TLC does it: millions of them must fit.
  const key = (w: World) => Bun.hash(JSON.stringify(w));
  const seen = new Map([[key(first), 0]]);
  const from: ([at: number, next: Next] | undefined)[] = [undefined];
  const back: number[][] = [[]];
  const worlds: (World | undefined)[] = [first];
  const ends: boolean[] = [];

  const way = (to: number) => {
    const steps: string[] = [];
    for (let at = from[to]; at; at = from[at[0]]) {
      steps.unshift(at[1].cut ? `${at[1].say} ** ${at[1].cut} **` : at[1].say);
    }
    return steps;
  };

  for (let n = 0; n < worlds.length; n++) {
    const world = worlds[n];
    if (!world) continue;
    worlds[n] = undefined;
    ends[n] = ended(world);
    for (const each of next(world, r)) {
      const to = small(each.world);
      const name = key(to);
      let at = seen.get(name);
      if (at === undefined) {
        at = worlds.length;
        seen.set(name, at);
        worlds.push(to);
        from.push([n, { ...each, world: first }]);
        back.push([]);
        const broken = Object.entries(holds).find(([, hold]) => !hold(to));
        if (broken) return { states: n, breaks: broken[0], way: way(at) };
      }
      if (!each.cut && each.say !== "page: stop") back[at]?.push(n);
    }
  }

  // From each state there must be a way to the end, with no more cuts.
  const good = [...ends];
  const todo = ends.flatMap((end, n) => (end ? [n] : []));
  for (let n = todo.pop(); n !== undefined; n = todo.pop()) {
    for (const at of back[n] ?? []) {
      if (!good[at]) todo.push(at);
      good[at] = true;
    }
  }
  const stuck = good.indexOf(false);
  if (stuck < 0) return { states: worlds.length, way: [] };
  return { states: worlds.length, breaks: "each task has a way to its end", way: way(stuck) };
};

const world = (
  work: Item[][],
  rule: Rule,
  cuts: number,
  stops: number,
  moves = 0,
  backs = 0,
  deletes = 0,
): World => ({
  work,
  rule,
  now: 0,
  thread: undefined,
  ids: [],
  got: [],
  over: [],
  sent: work.map(() => false),
  runs: [],
  calls: [],
  place: "",
  late: undefined,
  away: false,
  pushes: work.map(() => 0),
  cuts,
  stops,
  moves,
  backs,
  deletes,
  spent: false,
  handed: 0,
  deleted: false,
  had: undefined,
  notes: [],
  quiet: 0,
  restored: false,
  asked: work.map(() => false),
  bad: "",
});

const short: Item[][] = [["text", "push", "end"], ["end"]];
const one: Item[][] = [["push", "end"]];
const proven: Item[][] = [["red", "text", "miss", "text", "green", "end"], ["end"]];
const reads: Item[][] = [["text", "mess", "text", "end"], ["end"]];
const looks: Item[][] = [["pass", "text", "green", "end"], ["end"]];
const slow: Item[][] = [["text", "slow"], ["end"]];
const round: Item[][] = [["full", "handoff", "ends", "full", "handoff", "ends", "end"]];
const filled: Item[][] = [["full", "handoff", "ends", "full", "end"], ["end"]];

/** The same rules with one of them taken away. */
const without: Record<string, Rules> = {
  "a task has an id": {
    ...base,
    decide: (a) => ask(a.input.kind === "send" ? { ...a, input: { ...a.input, had: false } } : a),
  },
  "a word has a number": {
    ...base,
    decide: (a) => {
      const n = (a.thread?.lease.wrote ?? 0) + 1;
      return ask(a.input.kind === "write" ? { ...a, input: { ...a.input, n } } : a);
    },
  },
  "a word names its lease": {
    ...base,
    decide: (a) => {
      const lease = a.thread?.lease.n ?? 0;
      return ask("lease" in a.input ? { ...a, input: { ...a.input, lease } } : a);
    },
  },
  "a new host waits for the old one": {
    ...base,
    decide: (a) => {
      const { thread } = a;
      if (!thread || a.input.kind !== "look") return ask(a);
      return ask({ ...a, thread: { ...thread, lease: { ...thread.lease, until: a.now } } });
    },
  },
  "a thread stays on its machine": {
    ...base,
    decide: (a) => {
      const { thread } = a;
      if (!thread || a.input.kind !== "take") return ask(a);
      return ask({ ...a, thread: { ...thread, home: a.input.host, to: undefined } });
    },
  },
  "a move starts from the last save": {
    ...base,
    decide: (a) => {
      const said = ask(a);
      if (said.kind !== "step" || a.input.kind !== "take") return said;
      return { ...said, thread: { ...said.thread, moved: a.thread?.moved } };
    },
  },
  "another account waits for the next run": {
    ...base,
    decide: (a) => {
      const said = ask(a);
      if (said.kind !== "step" || a.input.kind !== "use") return said;
      const { lease } = said.thread;
      return {
        ...said,
        thread: { ...said.thread, lease: { ...lease, host: undefined, until: 0 } },
      };
    },
  },
  "a push is written down first": {
    ...base,
    decide: (a) => {
      const said = ask(a);
      if (said.kind !== "step" || !said.act || !said.thread.turn) return said;
      return {
        ...said,
        thread: { ...said.thread, turn: { ...said.thread.turn, effect: undefined } },
      };
    },
  },
  "a host stops its agent in time": { ...base, clock: false },
  "a host stops its agent, then says the last word": { ...base, stopFirst: false },
  "a call goes out in its time, or never": { ...base, callEnds: false },
  "after a restore, no lease for 180 seconds": {
    ...base,
    in: world(one, "yes", 0, 0, 0, 1),
    quiet: false,
  },
  "after a restore, the leases have larger numbers": {
    ...base,
    in: world(one, "yes", 0, 0, 0, 1),
    decide: (a) => ask(a.input.kind === "take" ? { ...a, input: { ...a.input, above: 0 } } : a),
  },
  "a note of each call is not in the backup": {
    ...base,
    in: world(one, "yes", 0, 0, 0, 1),
    notes: false,
  },
  "a deleted thread leaves its name behind": {
    ...base,
    in: world(one, "yes", 1, 1, 0, 0, 1),
    decide: (a) => {
      if (!a.thread?.gone) return ask(a);
      // With nothing left of it, nobody knows its tasks either.
      const input = a.input.kind === "send" ? { ...a.input, had: false } : a.input;
      return ask({ ...a, thread: undefined, input });
    },
  },
  "a task with a check needs one that passed": {
    ...base,
    in: world(proven, "yes", 0, 0),
    decide: (a) => {
      const { thread } = a;
      if (!thread?.turn || a.input.kind !== "write" || a.input.word.kind !== "end") return ask(a);
      return ask({ ...a, thread: { ...thread, turn: { ...thread.turn, check: "passed" } } });
    },
  },
  "a result with changes that its role may not make does not count": {
    ...base,
    in: world(reads, "yes", 0, 0),
    decide: (a) => {
      const { thread } = a;
      if (!thread || a.input.kind !== "write" || a.input.word.kind !== "changed") return ask(a);
      return ask({ ...a, thread: { ...thread, role: role("write") } });
    },
  },
  "a role says that a check may pass before the work": {
    ...base,
    in: world(looks, "yes", 0, 0),
    decide: (a) => {
      const { thread } = a;
      if (!thread || a.input.kind !== "write" || a.input.word.kind !== "checked") return ask(a);
      return ask({ ...a, thread: { ...thread, role: role("write") } });
    },
  },
  "work whose time is over ends after its agent stopped": {
    ...base,
    in: world(slow, "yes", 0, 0),
    decide: (a) => {
      const said = ask(a);
      if (said.kind !== "step" || a.input.kind !== "look" || !said.thread.turn?.over) return said;
      const { lease } = said.thread;
      return ask({ ...a, thread: { ...said.thread, lease: { ...lease, host: undefined } } });
    },
  },
  "only a full session hands its task on": {
    ...base,
    in: world(filled, "yes", 0, 0),
    decide: (a) => {
      const { thread } = a;
      if (!thread || a.input.kind !== "write" || a.input.word.kind !== "handoff") return ask(a);
      return ask({ ...a, thread: { ...thread, full: true } });
    },
  },
  "a task that goes on in a fresh session is not done": {
    ...base,
    in: world(filled, "yes", 0, 0),
    decide: (a) => {
      const { thread } = a;
      if (!thread?.turn || a.input.kind !== "write" || a.input.word.kind !== "end") return ask(a);
      return ask({ ...a, thread: { ...thread, turn: { ...thread.turn, handoff: undefined } } });
    },
  },
  "a task does not go round for ever": {
    ...base,
    in: world(round, "yes", 0, 0),
    decide: (a) => {
      const { thread } = a;
      if (!thread?.turn || a.input.kind !== "write" || a.input.word.kind !== "end") return ask(a);
      return ask({ ...a, thread: { ...thread, turn: { ...thread.turn, handoffs: 0 } } });
    },
  },
  "a full session does not go on": {
    ...base,
    in: world(filled, "yes", 0, 0),
    decide: (a) => {
      const said = ask(a);
      if (said.kind !== "step" || !a.thread) return said;
      return { ...said, thread: { ...said.thread, session: a.thread.session } };
    },
  },
  "a new run checks again": {
    ...base,
    in: world(proven, "yes", 1, 0),
    decide: (a) => {
      const said = ask(a);
      const turn = said.kind === "step" && a.input.kind === "take" ? said.thread.turn : undefined;
      if (said.kind !== "step" || !turn || !a.thread?.turn) return said;
      const { check } = a.thread.turn;
      return { ...said, thread: { ...said.thread, turn: { ...turn, check } } };
    },
  },
};

const flag = (name: string) => {
  const at = process.argv.indexOf(name);
  return at < 0 ? undefined : (process.argv[at + 1] ?? "");
};

/** The parts of the check. Each one can run alone, and all of them at the same time. */
const parts: Record<string, World> = {
  "a push that you allow always": world(
    [
      ["text", "ask", "push", "end"],
      ["text", "end"],
    ],
    "yes",
    1,
    1,
  ),
  "a push that asks you first": world(
    [
      ["text", "ask", "push", "end"],
      ["text", "end"],
    ],
    "ask",
    1,
    1,
  ),
  "an agent that always fails": world([["text", "fault"], ["end"]], "yes", 1, 1),
  "a thread that goes to another machine and back": world(
    [["text", "ask", "end"], ["end"]],
    "yes",
    1,
    0,
    2,
  ),
  "a task with a check": world(proven, "yes", 1, 1),
  "a role that only reads": world(reads, "yes", 1, 1),
  "a role whose check may pass before the work": world(looks, "yes", 1, 1),
  "a task that takes too long": world(slow, "yes", 1, 1),
  "a session that gets full": world(filled, "yes", 1, 1),
  "a task that goes from session to session": world(round, "yes", 1, 1),
  "a thread that you delete": world(one, "yes", 1, 1, 0, 0, 1),
  "a backup that comes back": world(one, "yes", 0, 0, 0, 1),
  "a push, with more cuts": world(short, "yes", Number(flag("--cuts") ?? 2), 0),
};

const show = (name: string, { states, breaks, way }: Found, start: number) => {
  const time = ((performance.now() - start) / 1000).toFixed(1);
  console.log(`${breaks ? `BREAKS: ${breaks}` : "holds"} | ${name} | ${states} states, ${time} s`);
  if (breaks) for (const [i, each] of way.entries()) console.log(`  ${i + 1}. ${each}`);
};

const part = flag("--part");
if (part !== undefined) {
  const start = performance.now();
  const [name, first] = Object.entries(parts)[Number(part)] ?? [];
  if (!name || !first) throw new Error(`There is no part ${part}.`);
  const found = check(small(first), base);
  show(
    `${name}: ${first.cuts} cut(s), ${first.stops} stop(s), ${first.moves} move(s)`,
    found,
    start,
  );
  process.exitCode = found.breaks ? 1 : 0;
} else {
  // Each rule on its own must be needed: without it, something breaks.
  for (const [name, r] of Object.entries(without)) {
    const start = performance.now();
    const found = check(small(r.in ?? world(short, "yes", 1, 1, 1)), r);
    if (found.breaks) console.log(`needed: ${name} (or: ${found.breaks})`);
    else {
      show(`without "${name}"`, found, start);
      process.exitCode = 1;
    }
  }

  const codes = Object.keys(parts).map((_, n) => {
    const run = Bun.spawn([process.execPath, import.meta.path, "--part", String(n)], {
      stdout: "inherit",
      stderr: "inherit",
    });
    return run.exited;
  });
  if ((await Promise.all(codes)).some(Boolean)) process.exitCode = 1;
}
