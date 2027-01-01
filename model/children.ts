import { createScope } from "@tinkered/core";

import { decide } from "../src/thread/decide";
import { HERE } from "../src/thread/numbers";
import type { Decision, Input, Line, Rule, Thread, Word } from "../src/thread/shapes";
import { heardOf, type Letter, lettersOf } from "../src/thread/tell-family";
import { awaits, childrenOf, wantsHost } from "../src/thread/view";

// Threads that give work to other ones, new or old, in each order of events. It runs the app's own rules and letters.
// The server can stop between two letters, and a letter can come again at any later time. How one
// thread lives through its own cuts is in `rules.ts`: here each run is short and whole.
//
//   bun model/children.ts

/** What an agent does in one turn. "@o" is work for the thread o, and another word for a new one. */
type Act = { readonly give: readonly string[] } | "end";

type World = {
  /** The work of each thread, by its name. What is not here only ends. */
  readonly work: Readonly<Record<string, readonly Act[]>>;
  readonly rule: Rule;
  threads: Record<string, Thread>;
  /** They changed, and the server has not told the others yet. */
  news: string[];
  /** An agent works there. The number: how much of its turn is done. */
  runs: Record<string, number>;
  /** How often each thread gave work away. */
  gave: Record<string, number>;
  late: Letter | undefined;
  /** How often a letter can still come again, or you stop something. */
  cuts: number;
  stops: number;
  /** What came to each thread: the ends of its tasks, and the results that it heard of. */
  ends: Record<string, number>;
  heard: string[];
  /** You stopped this work together with the thread that gave it, before it was done. */
  gone: string[];
  bad: string;
};

const scope = createScope();
type Ask = { id: string; thread: Thread | undefined; input: Input; now: number };
type Rules = {
  readonly decide: (ask: Ask) => Decision;
  readonly letters: (thread: Thread) => Letter[];
  /** A store that knows which tasks a thread had. */
  readonly knows: boolean;
  /** The world that needs this rule. None: two threads, with a cut and a stop. */
  readonly in?: World;
};

const base: Rules = {
  decide: (ask) => scope.run(decide, { input: ask }),
  letters: (thread) => scope.run(lettersOf, { input: { thread, now: 0 } }),
  knows: true,
};

const copy = (w: World): World => ({
  ...w,
  threads: { ...w.threads },
  news: [...w.news],
  runs: { ...w.runs },
  gave: { ...w.gave },
  ends: { ...w.ends },
  heard: [...w.heard],
  gone: [...w.gone],
});

const note = (w: World, id: string, { body }: Line) => {
  if (body.kind === "task" && body.task.results) {
    const group = body.task.id.split(" ").at(-1);
    for (const one of body.task.results) {
      const child = `${id} ${group} ${one}`;
      if (w.heard.includes(child)) w.bad = `the result of ${child} came twice`;
      if (w.gone.includes(child)) w.bad = "results came after the stop";
      w.heard.push(child);
    }
  }
  // A thread that strangers read refuses the work.
  const wall = body.kind === "back" && w.threads[body.thread]?.outside && !w.threads[id]?.outside;
  if (body.kind === "back" && body.end.how === "failed" && !wall) {
    w.bad = "a thread that works has failed";
  }
  if (body.kind === "shared") w.gave[id] = (w.gave[id] ?? 0) + 1;
  if (body.kind === "close") {
    const key = `${id} ${body.task}`;
    w.ends[key] = (w.ends[key] ?? 0) + 1;
  }
  if (body.kind === "task" && w.ends[`${id} ${body.task.id}`]) w.bad = "a task started twice";
};

const say = (w: World, r: Rules, id: string, input: Input): Decision => {
  const thread = w.threads[id];
  const had =
    r.knows &&
    input.kind === "send" &&
    (w.ends[`${id} ${input.task.id}`] !== undefined ||
      thread?.turn?.task.id === input.task.id ||
      thread?.waiting.some((task) => task.id === input.task.id) === true);
  const said = r.decide({
    id,
    thread,
    input: input.kind === "send" ? { ...input, had } : input,
    now: 0,
  });
  if (said.kind !== "step") return said;
  if (input.kind === "send" && input.order) {
    const from = w.threads[input.order.thread]?.outside;
    if (input.order.old && (from || thread?.outside)) w.bad = "work went in or out over the wall";
    if (from && !said.thread.outside) w.bad = "a thread behind the wall made one before it";
  }
  w.threads[id] = said.thread;
  if (said.tell && !w.news.includes(id)) w.news = [...w.news, id].toSorted();
  for (const line of said.lines) note(w, id, line);
  return said;
};

/** One letter, and what its writer does with the answer. */
const send = (w: World, r: Rules, from: string, letter: Letter) => {
  const said = say(w, r, letter.to, letter.input);
  const why = said.kind === "no" ? said.why : undefined;
  const heard = scope.run(heardOf, { input: { letter, why } });
  if (heard) say(w, r, from, heard);
};

type Next = { readonly say: string; readonly free: boolean; readonly world: World };

const next = (w: World, r: Rules): Next[] => {
  const all: Next[] = [];
  const add = (what: string, change: (c: World) => void, free = true) => {
    const c = copy(w);
    change(c);
    all.push({ say: what, free, world: c });
  };

  for (const id of w.news) {
    const thread = w.threads[id];
    if (!thread) continue;
    const letters = r.letters(thread);
    add(`server: all news of ${id}`, (c) => {
      c.news = c.news.filter((one) => one !== id);
      for (const letter of letters) send(c, r, id, letter);
    });
    for (const [i, letter] of letters.entries()) {
      const name = `${id} to ${letter.to}: ${letter.input.kind}`;
      // The server stops after it: the news stay. Cut before the writer knows, or after it.
      if (w.cuts) {
        add(`${name} ** then the server stops **`, (c) => {
          c.cuts--;
          for (const one of letters.slice(0, i)) send(c, r, id, one);
          say(c, r, letter.to, letter.input);
        }, false);
        if (!w.late) {
          add(`${name} ** and a copy is late **`, (c) => {
            c.cuts--;
            c.late = letter;
            c.news = c.news.filter((one) => one !== id);
            for (const one of letters) send(c, r, id, one);
          }, false);
        }
      }
    }
  }
  const { late } = w;
  if (late) {
    add(`the late copy to ${late.to}: ${late.input.kind}`, (c) => {
      c.late = undefined;
      say(c, r, late.to, late.input);
    });
  }

  for (const [id, thread] of Object.entries(w.threads)) {
    const { question, turn, lease } = thread;
    if (question) {
      for (const value of ["yes", "no"]) {
        add(`you: ${value} to ${id}`, (c) => {
          say(c, r, id, { kind: "answer", question: question.id, value, by: "me" });
        });
      }
    }
    if (thread.paused) add(`you: go on with ${id}`, (c) => void say(c, r, id, { kind: "go" }));
    if (w.stops) {
      add(`you: stop ${id}`, (c) => {
        c.stops--;
        say(c, r, id, { kind: "stop" });
      }, false);
      add(`you: stop ${id} and its threads`, (c) => {
        c.stops--;
        // What is over stays so. The stop is about the threads that still work.
        const open = (thread.groups ?? []).flatMap((group) =>
          group.children
            .filter((child) => !child.end)
            .map((child) => `${id} ${group.id} ${child.id}`),
        );
        c.gone = [...new Set([...c.gone, ...open])].toSorted();
        say(c, r, id, { kind: "stop", all: true });
      }, false);
    }

    const at = w.runs[id];
    if (at === undefined) {
      if (scope.run(wantsHost, { input: { thread, now: 0 } })) {
        add(`host: take ${id}`, (c) => {
          say(c, r, id, { kind: "take", host: HERE });
          const { turn: now } = c.threads[id] ?? {};
          // A turn that goes on after a question: its threads are there, or you said no.
          c.runs[id] = turn && now ? 1 : 0;
          if (now?.task.results) c.runs[id] = 9;
        });
      }
      continue;
    }
    if (!turn || question) {
      add(`host: ${id} stopped`, (c) => {
        delete c.runs[id];
        say(c, r, id, { kind: "stopped", lease: lease.n });
      });
      continue;
    }
    const act = w.work[id]?.[at] ?? "end";
    const word: Word =
      act === "end"
        ? { kind: "end", text: "done" }
        : {
            kind: "want",
            call: {
              name: "send",
              input: "",
              share: {
                tasks: act.give.map((text) => ({
                  text,
                  thread: text.startsWith("@") ? text.slice(1) : undefined,
                })),
                back: "all",
              },
            },
          };
    add(`${id}: ${act === "end" ? "end" : "give"}`, (c) => {
      say(c, r, id, { kind: "write", lease: lease.n, n: lease.wrote + 1, word, rule: w.rule });
      if (act === "end") delete c.runs[id];
      else c.runs[id] = at + 1;
    });
  }
  return all;
};

const open = (thread: Thread) => scope.run(childrenOf, { input: { thread } }).length > 0;

const holds: Record<string, (w: World) => boolean> = {
  "no task starts twice, and no result comes twice or after the stop": (w) => !w.bad,
  "each task ends once": (w) => Object.values(w.ends).every((n) => n === 1),
  "what you stopped with its parent does not go on": (w) =>
    w.news.length > 0 ||
    w.late !== undefined ||
    w.gone.every((work) => {
      const at = work.lastIndexOf(" ");
      const { turn, waiting = [] } = w.threads[work.slice(at + 1)] ?? {};
      const tasks = [...(turn ? [turn.task] : []), ...waiting];
      return !tasks.some(({ id }) => `${id} `.startsWith(`${work.slice(0, at)} `));
    }),
};

/** Nothing moves any more, and nobody waits for anything. */
const ended = (w: World) =>
  !w.news.length &&
  !w.late &&
  !Object.keys(w.runs).length &&
  Object.values(w.threads).every(
    (thread) =>
      !thread.turn &&
      !thread.waiting.length &&
      !open(thread) &&
      !scope.run(awaits, { input: { thread } }),
  );

/** The numbers of leases and steps do not matter here. */
const small = (w: World): World => ({
  ...w,
  threads: Object.fromEntries(
    Object.entries(w.threads).map(([id, thread]) => [
      id,
      {
        ...thread,
        rev: 1,
        // The name of some work has this number in it, and no name comes twice.
        last: 5 + 10 * (w.gave[id] ?? 0),
        answered: undefined,
        lease: { ...thread.lease, n: 1, wrote: 0 },
        turn: thread.turn && { ...thread.turn, from: 0 },
      },
    ]),
  ),
  heard: w.heard.toSorted(),
});

type Found = { readonly states: number; readonly breaks?: string; readonly way: readonly string[] };

const check = (first: World, r: Rules): Found => {
  const key = (w: World) =>
    JSON.stringify([w, Object.keys(w.threads).toSorted(), Object.keys(w.ends).toSorted()]);
  const seen = new Map([[key(first), 0]]);
  const from: ([number, string] | undefined)[] = [undefined];
  const back: number[][] = [[]];
  const worlds = [first];
  const way = (to: number) => {
    const steps: string[] = [];
    for (let at = from[to]; at; at = from[at[0]]) steps.unshift(at[1]);
    return steps;
  };

  const good: boolean[] = [];
  for (let n = 0; n < worlds.length; n++) {
    const world = worlds[n];
    if (!world) continue;
    good[n] = ended(world);
    for (const each of next(world, r)) {
      const to = small(each.world);
      const name = key(to);
      let at = seen.get(name);
      if (at === undefined) {
        at = worlds.length;
        seen.set(name, at);
        worlds.push(to);
        from.push([n, each.say]);
        back.push([]);
        const broken = Object.entries(holds).find(([, hold]) => !hold(to));
        if (broken) {
          return { states: n, breaks: `${broken[0]} ${to.bad}`.trim(), way: way(at) };
        }
      }
      if (each.free) back[at]?.push(n);
    }
  }

  const todo = good.flatMap((end, n) => (end ? [n] : []));
  for (let n = todo.pop(); n !== undefined; n = todo.pop()) {
    for (const at of back[n] ?? []) {
      if (!good[at]) todo.push(at);
      good[at] = true;
    }
  }
  const stuck = good.indexOf(false);
  if (stuck < 0) return { states: worlds.length, way: [] };
  return { states: worlds.length, breaks: "all work has a way to its end", way: way(stuck) };
};

const world = (
  work: World["work"],
  rule: Rule,
  cuts: number,
  stops: number,
  /** You sent a task to each of these. */
  yours: readonly string[] = ["p"],
  /** Strangers write in these, and read their answers. */
  outside: readonly string[] = [],
): World => {
  const w: World = {
    work,
    rule,
    threads: {},
    news: [],
    runs: {},
    gave: {},
    late: undefined,
    cuts,
    stops,
    ends: {},
    heard: [],
    gone: [],
    bad: "",
  };
  const task = { id: "t", by: "me", text: "go", how: "next", at: 0 } as const;
  for (const id of yours) {
    say(w, base, id, { kind: "send", task, had: false, project: "p", agent: "a", outside: outside.includes(id) || undefined });
  }
  return small(w);
};

const two = { p: [{ give: ["x", "y"] }, "end"] } as const;
const deep = { p: [{ give: ["x"] }, "end"], "p.1": [{ give: ["y"] }, "end"] } as const;
const old = { p: [{ give: ["@o", "x"] }, "end"] } as const;
const both = { p: [{ give: ["@o"] }, "end"], q: [{ give: ["@o"] }, "end"] } as const;
const around = { p: [{ give: ["@o"] }, "end"], o: [{ give: ["@p"] }, "end"] } as const;

const walled = world(old, "yes", 1, 1, ["p", "o"], ["p"]);
const fenced = world(old, "yes", 1, 1, ["p", "o"], ["o"]);
const nested = world(deep, "yes", 1, 0, ["p"], ["p"]);

const parts: Record<string, World> = {
  "two threads, one cut and one stop": world(two, "yes", 1, 1),
  "two threads, two cuts": world(two, "yes", 2, 0),
  "two threads, after your yes or no": world(two, "ask", 1, 0),
  "a thread of a thread, one cut and one stop": world(deep, "yes", 1, 1),
  "a new thread and an old one, one cut and one stop": world(old, "yes", 1, 1, ["p", "o"]),
  "two threads give work to the same one": world(both, "yes", 1, 0, ["p", "q", "o"]),
  "the same, with a stop": world(both, "yes", 0, 1, ["p", "q", "o"]),
  "strangers read a thread, and it gives work": walled,
  "strangers read a thread, and another one gives it work": fenced,
  "strangers read a thread, and the thread of its thread": nested,
  "two threads that give work to each other": world(around, "yes", 0, 0, ["p", "o"]),
};

/** The same rules, for a thread with no wall. */
const blind =
  (kind: Input["kind"]): Rules["decide"] =>
  (ask) => {
    const thread = ask.input.kind === kind && ask.thread ? { ...ask.thread, outside: undefined } : ask.thread;
    const said = base.decide({ ...ask, thread });
    if (said.kind !== "step") return said;
    return { ...said, thread: { ...said.thread, outside: ask.thread?.outside ?? said.thread.outside } };
  };

/** The same rules with one of them taken away. */
const without: Record<string, Rules> = {
  "a thread knows the task that made it": { ...base, knows: false },
  "the first end of a thread counts": {
    ...base,
    decide: (ask) => {
      const { thread, input } = ask;
      if (input.kind !== "back" || !thread?.groups) return base.decide(ask);
      const groups = thread.groups.map((group) => ({
        ...group,
        children: group.children.map((child) => ({ ...child, end: undefined })),
      }));
      return base.decide({ ...ask, thread: { ...thread, groups } });
    },
  },
  "a thread that strangers read gives no work to old ones": {
    ...base,
    in: walled,
    decide: blind("write"),
  },
  "a thread that strangers read gets no work from others": {
    ...base,
    in: fenced,
    decide: blind("send"),
  },
  "strangers read its new threads too": {
    ...base,
    in: nested,
    letters: (thread) =>
      base.letters(thread).map((letter) => ({
        ...letter,
        input: letter.input.kind === "send" ? { ...letter.input, outside: undefined } : letter.input,
      })),
  },
  "the end of a thread is written in it": {
    ...base,
    letters: (thread) => base.letters(thread).filter(({ input }) => input.kind !== "back"),
  },
  "a stop goes to the threads too": {
    ...base,
    letters: (thread) => base.letters(thread).filter(({ input }) => input.kind !== "recall"),
  },
  "a thread that is not there yet is made, and then stopped": {
    ...base,
    letters: (thread) => {
      const { groups = [] } = thread;
      const gone = groups.flatMap(({ children }) => children).filter((child) => child.recalled);
      return base
        .letters(thread)
        .filter(({ to, input }) => input.kind !== "send" || !gone.some((child) => child.id === to));
    },
  },
  "after the stop nothing comes back": {
    ...base,
    decide: (ask) => {
      const said = base.decide(ask);
      if (ask.input.kind !== "stop" || said.kind !== "step") return said;
      const groups = said.thread.groups?.map((group) => ({ ...group, back: "all" as const }));
      return { ...said, thread: { ...said.thread, groups } };
    },
  },
};

const show = (name: string, { states, breaks, way }: Found, start: number) => {
  const time = ((performance.now() - start) / 1000).toFixed(1);
  console.log(`${breaks ? `BREAKS: ${breaks}` : "holds"} | ${name} | ${states} states, ${time} s`);
  if (breaks) for (const [i, each] of way.entries()) console.log(`  ${i + 1}. ${each}`);
};

for (const [name, first] of Object.entries(parts)) {
  const start = performance.now();
  const found = check(first, base);
  show(name, found, start);
  if (found.breaks) process.exitCode = 1;
}
for (const [name, r] of Object.entries(without)) {
  const start = performance.now();
  const found = check(r.in ?? world(two, "yes", 1, 1), r);
  if (found.breaks) console.log(`needed: ${name} (or: ${found.breaks})`);
  else {
    show(`without "${name}"`, found, start);
    process.exitCode = 1;
  }
}
