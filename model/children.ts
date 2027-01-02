import { createScope, operation } from "@tinkered/core";

import type { Rights, Seat } from "../src/presets/shapes";
import { decide } from "../src/thread/decide";
import { HERE } from "../src/thread/numbers";
import { seatSlot } from "../src/thread/seats";
import type { Decision, Input, Line, Share, Thread, Word } from "../src/thread/shapes";
import { heardOf, type Letter, lettersOf } from "../src/thread/tell-family";
import { awaits, childrenOf, orderOf, overAt, wantsHost } from "../src/thread/view";

// Threads that give work to other ones, new or old, in each order of events. It runs the app's own rules and letters.
// The server can stop between two letters, and a letter can come again at any later time. How one
// thread lives through its own cuts is in `rules.ts`: here each run is short and whole.
//
//   bun model/children.ts

/** What an agent does in one turn. "@o" is work for the thread o, "!o" are words for it at once, and
 * another word is work for a new one. */
type Act = { readonly give: readonly string[] } | "end";

type World = {
  /** The work of each thread, by its name. What is not here only ends. */
  readonly work: Readonly<Record<string, readonly Act[]>>;
  /** What the preset permits each thread. */
  readonly role: Rights;
  threads: Record<string, Thread>;
  /** They changed, and the server has not told the others yet. */
  news: string[];
  /** An agent works there. The number: how much of its turn is done. */
  runs: Record<string, number>;
  /** How often each thread gave work away. */
  gave: Record<string, number>;
  /** How many messages went out of each thread since a person wrote there. */
  sent: Record<string, number>;
  /** The tasks whose words came into a turn that was at work. */
  took: string[];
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

/** One role, and it gives work to others like itself. */
const makeRole = (more: Partial<NonNullable<Rights["delegate"]>[string]> = {}): Rights => ({
  preset: "team",
  version: 1,
  name: "agent",
  files: "write",
  tools: ["take"],
  maxTries: 5,
  maxDepth: 3,
  delegate: {
    agent: {
      threads: ["new", "own", "giver", "any"],
      delivery: ["queued", "immediate"],
      approval: "none",
      maxParallel: 8,
      maxTotal: 40,
      ...more,
    },
  },
});

const seat = operation({
  label: "model.seat",
  run: async (): Promise<Seat> => ({ agent: "a", role: makeRole() }),
});
const scope = createScope({ tags: [seatSlot(seat)] });
/** The limit of a task that has one, as its preset writes it and in milliseconds. */
const LIMIT = "1m";
const MINUTE = 60_000;

type Ask = { id: string; thread: Thread | undefined; input: Input; now: number };
type Rules = {
  readonly decide: (ask: Ask) => Decision;
  readonly letters: (thread: Thread) => Promise<Letter[]>;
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
  sent: { ...w.sent },
  took: [...w.took],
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
  if (body.kind === "shared") {
    w.gave[id] = (w.gave[id] ?? 0) + 1;
    w.sent[id] = (w.sent[id] ?? 0) + body.threads.length;
  }
  if (body.kind === "close") {
    const key = `${id} ${body.task}`;
    w.ends[key] = (w.ends[key] ?? 0) + 1;
  }
  if (body.kind !== "task") return;
  const key = `${id} ${body.task.id}`;
  if (w.ends[key] || w.took.includes(key)) w.bad = "a task started twice";
  if (w.threads[id]?.turn?.task.id !== body.task.id) w.took = [...w.took, key].toSorted();
};

const say = (w: World, r: Rules, id: string, input: Input, now = 0): Decision => {
  const thread = w.threads[id];
  const had =
    r.knows &&
    input.kind === "send" &&
    (w.ends[`${id} ${input.task.id}`] !== undefined ||
      w.took.includes(`${id} ${input.task.id}`) ||
      thread?.turn?.task.id === input.task.id ||
      thread?.waiting.some((task) => task.id === input.task.id) === true);
  const said = r.decide({
    id,
    thread,
    input: input.kind === "send" ? { ...input, had } : input,
    now,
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

type Gift = Share["tasks"][number];

/** One work, as the server fills it in. */
const giftOf = (w: World, id: string, text: string): Gift => {
  const thread = /^[@!]/.test(text) ? text.slice(1) : undefined;
  const isOwn = w.threads[id]?.groups?.some(({ children }) =>
    children.some((child) => child.id === thread),
  );
  return {
    text,
    role: "agent",
    agent: "a",
    thread,
    delivery: text.startsWith("!") ? "immediate" : "queued",
    kinds: thread === undefined ? ["new"] : isOwn ? ["own", "any"] : ["any"],
  };
};

type Next = { readonly say: string; readonly free: boolean; readonly world: World };

const next = async (w: World, r: Rules): Promise<Next[]> => {
  const all: Next[] = [];
  const add = (what: string, change: (c: World) => void, free = true) => {
    const c = copy(w);
    change(c);
    all.push({ say: what, free, world: c });
  };

  for (const id of w.news) {
    const thread = w.threads[id];
    if (!thread) continue;
    const letters = await r.letters(thread);
    add(`server: all news of ${id}`, (c) => {
      c.news = c.news.filter((one) => one !== id);
      for (const letter of letters) send(c, r, id, letter);
    });
    for (const [i, letter] of letters.entries()) {
      const name = `${id} to ${letter.to}: ${letter.input.kind}`;
      // The server stops after it: the news stay. Cut before the writer knows, or after it.
      if (w.cuts) {
        add(
          `${name} ** then the server stops **`,
          (c) => {
            c.cuts--;
            for (const one of letters.slice(0, i)) send(c, r, id, one);
            say(c, r, letter.to, letter.input);
          },
          false,
        );
        if (!w.late) {
          add(
            `${name} ** and a copy is late **`,
            (c) => {
              c.cuts--;
              c.late = letter;
              c.news = c.news.filter((one) => one !== id);
              for (const one of letters) send(c, r, id, one);
            },
            false,
          );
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
          c.sent[id] = value === "yes" ? (w.sent[id] ?? 0) + (c.sent[id] ?? 0) : 0;
        });
      }
    }
    if (thread.paused) add(`you: go on with ${id}`, (c) => void say(c, r, id, { kind: "go" }));
    if (w.stops) {
      add(
        `you: stop ${id}`,
        (c) => {
          c.stops--;
          say(c, r, id, { kind: "stop" });
        },
        false,
      );
      add(
        `you: stop ${id} and its threads`,
        (c) => {
          c.stops--;
          // What is over stays so. The stop is about the threads that still work.
          const open = (thread.groups ?? []).flatMap((group) =>
            group.children
              .filter((child) => !child.end)
              .map((child) => `${id} ${group.id} ${child.id}`),
          );
          c.gone = [...new Set([...c.gone, ...open])].toSorted();
          say(c, r, id, { kind: "stop", all: true });
        },
        false,
      );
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
    const slow = (thread.orders ?? []).some(
      (order) => scope.run(overAt, { input: order }) === MINUTE,
    );
    if (slow && turn && !turn.over) {
      add(
        `the time of ${id} is over`,
        (c) => void say(c, r, id, { kind: "look" }, MINUTE),
        false,
      );
    }
    if (!turn || question || turn.over) {
      add(`host: ${id} stopped`, (c) => {
        delete c.runs[id];
        if (turn?.over) {
          // The threads of this work stop with it.
          const orderIn = (task: string) => scope.run(orderOf, { input: { thread, task } })?.task;
          const mine = (thread.groups ?? []).filter(
            (group) => orderIn(group.task) === orderIn(turn.task.id),
          );
          const open = mine.flatMap((group) =>
            group.children
              .filter((child) => !child.end)
              .map((child) => `${id} ${group.id} ${child.id}`),
          );
          c.gone = [...new Set([...c.gone, ...open])].toSorted();
        }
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
              name: "delegate",
              input: "",
              share: { tasks: act.give.map((text) => giftOf(w, id, text)), back: "all" },
            },
          };
    add(`${id}: ${act === "end" ? "end" : "give"}`, (c) => {
      say(c, r, id, { kind: "write", lease: lease.n, n: lease.wrote + 1, word, rule: "yes" });
      if (act === "end") delete c.runs[id];
      else c.runs[id] = at + 1;
    });
    const now = thread.waiting.find(({ how }) => how === "now");
    if (now) {
      add(`${id}: hears the words of ${now.by}`, (c) => {
        const word = { kind: "took", task: now.id } as const;
        say(c, r, id, { kind: "write", lease: lease.n, n: lease.wrote + 1, word, rule: "yes" });
      });
    }
  }
  return all;
};

/** The limits of its preset. Words into a task that is open open none. */
const fits = (w: World, [id, thread]: [string, Thread]) => {
  const { maxParallel = 0, maxTotal = 0 } = w.role.delegate?.agent ?? {};
  const all = scope.run(childrenOf, { input: { thread } }).filter(({ steers }) => !steers);
  return all.length <= maxParallel && (w.sent[id] ?? 0) <= maxTotal;
};

const open = (thread: Thread) => scope.run(childrenOf, { input: { thread } }).length > 0;

const holds: Record<string, (w: World) => boolean> = {
  "no task starts twice, and no result comes twice or after the stop": (w) => !w.bad,
  "no thread gives more than its preset says": (w) =>
    Object.entries(w.threads).every((one) => fits(w, one)),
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

const check = async (first: World, r: Rules): Promise<Found> => {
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
    for (const each of await next(world, r)) {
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
  role: Rights,
  cuts: number,
  stops: number,
  /** You sent a task to each of these. */
  yours: readonly string[] = ["p"],
  /** Strangers write in these, and read their answers. */
  outside: readonly string[] = [],
): World => {
  const w: World = {
    work,
    role,
    threads: {},
    news: [],
    runs: {},
    gave: {},
    sent: {},
    took: [],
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
    say(w, base, id, {
      kind: "send",
      task,
      had: false,
      project: "p",
      agent: "a",
      role,
      outside: outside.includes(id) || undefined,
    });
  }
  return small(w);
};

const free = makeRole();
const asks = makeRole({ approval: "required" });
/** One after the other, and one in all. */
const narrow = makeRole({ maxParallel: 1 });
const scarce = makeRole({ maxTotal: 1 });

const two = { p: [{ give: ["x", "y"] }, "end"] } as const;
const deep = { p: [{ give: ["x"] }, "end"], "p.1": [{ give: ["y"] }, "end"] } as const;
const old = { p: [{ give: ["@o", "x"] }, "end"] } as const;
const both = { p: [{ give: ["@o"] }, "end"], q: [{ give: ["@o"] }, "end"] } as const;
const around = { p: [{ give: ["@o"] }, "end"], o: [{ give: ["@p"] }, "end"] } as const;

/** Its new thread writes back, and that makes it give again. */
const round = { p: [{ give: ["x"] }, "end"], "p.1": [{ give: ["@p"] }, "end"] } as const;

/** Words at once: for a thread that is at work, and for the one that it just started. */
const calls = { p: [{ give: ["!o"] }, "end"] } as const;
const steers = { p: [{ give: ["x"] }, { give: ["!p.1"] }, "end"] } as const;
const twice = { p: [{ give: ["x"] }, { give: ["y"] }, "end"] } as const;
/** The thread in the middle gives work away, and goes on with its own. */
const busy = { p: [{ give: ["x"] }, "end"], "p.1": [{ give: ["y"] }, "end"] } as const;
const quick = makeRole({ timeout: LIMIT });
const late = world(busy, quick, 1, 0);

const tight = world(twice, narrow, 1, 0);
const spare = world(twice, scarce, 0, 1);
const rounds = world(round, scarce, 1, 0);
const steered = world(steers, free, 1, 0);

const walled = world(old, free, 1, 1, ["p", "o"], ["p"]);
const fenced = world(old, free, 1, 1, ["p", "o"], ["o"]);
const nested = world(deep, free, 1, 0, ["p"], ["p"]);

const parts: Record<string, World> = {
  "two threads, one cut and one stop": world(two, free, 1, 1),
  "two threads, two cuts": world(two, free, 2, 0),
  "two threads, after your yes or no": world(two, asks, 1, 0),
  "a thread of a thread, one cut and one stop": world(deep, free, 1, 1),
  "a new thread and an old one, one cut and one stop": world(old, free, 1, 1, ["p", "o"]),
  "two threads give work to the same one": world(both, free, 1, 0, ["p", "q", "o"]),
  "two threads give work to the same one, with a stop": world(both, free, 0, 1, ["p", "q", "o"]),
  "strangers read a thread, and it gives work": walled,
  "strangers read a thread, and another one gives it work": fenced,
  "strangers read a thread, and the thread of its thread": nested,
  "words at once for a thread that works for you, one cut and one stop": world(calls, free, 1, 1, [
    "p",
    "o",
  ]),
  "words at once for its own thread, one cut": steered,
  "words at once for its own thread, with a stop": world(steers, free, 0, 1),
  "one thread at a time": tight,
  "one message in all": spare,
  "the time of some work is over, and it gave work too": late,
  "the time of words in the turn of somebody else is over": world(calls, quick, 1, 1, ["p", "o"]),
  "one message in all, and the answer makes it work again": rounds,
  "two threads that give work to each other": world(around, free, 0, 0, ["p", "o"]),
};

/** The same rules, for a thread with no wall. */
const blind =
  (kind: Input["kind"]): Rules["decide"] =>
  (ask) => {
    const thread =
      ask.input.kind === kind && ask.thread ? { ...ask.thread, outside: undefined } : ask.thread;
    const said = base.decide({ ...ask, thread });
    if (said.kind !== "step") return said;
    return {
      ...said,
      thread: { ...said.thread, outside: ask.thread?.outside ?? said.thread.outside },
    };
  };

/** The same rules, for a preset that permits more. */
const wide =
  (more: Parameters<typeof makeRole>[0]): Rules["decide"] =>
  (ask) => {
    const thread = ask.thread && { ...ask.thread, role: makeRole(more) };
    const said = base.decide({ ...ask, thread });
    if (said.kind !== "step") return said;
    return { ...said, thread: { ...said.thread, role: ask.thread?.role ?? said.thread.role } };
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
    letters: async (thread) =>
      (await base.letters(thread)).map((letter) => ({
        ...letter,
        input:
          letter.input.kind === "send" ? { ...letter.input, outside: undefined } : letter.input,
      })),
  },
  "the end of a thread is written in it": {
    ...base,
    letters: async (thread) =>
      (await base.letters(thread)).filter(({ input }) => input.kind !== "back"),
  },
  "a stop goes to the threads too": {
    ...base,
    letters: async (thread) =>
      (await base.letters(thread)).filter(({ input }) => input.kind !== "recall"),
  },
  "a thread that is not there yet is made, and then stopped": {
    ...base,
    letters: async (thread) => {
      const { groups = [] } = thread;
      const gone = groups.flatMap(({ children }) => children).filter((child) => child.recalled);
      return (await base.letters(thread)).filter(
        ({ to, input }) => input.kind !== "send" || !gone.some((child) => child.id === to),
      );
    },
  },
  "the thread counts what is open": {
    ...base,
    in: tight,
    decide: wide({ maxParallel: 8 }),
  },
  "the thread counts its messages": {
    ...base,
    in: spare,
    decide: wide({ maxTotal: 40 }),
  },
  "words that go round after one message of yours count together": {
    ...base,
    in: rounds,
    decide: (ask) => {
      const isRound = ask.input.kind === "send" && ask.input.order;
      const thread = isRound && ask.thread ? { ...ask.thread, given: undefined } : ask.thread;
      return base.decide({ ...ask, thread });
    },
  },
  "work whose time is over ends, when its host stopped": {
    ...base,
    in: late,
    decide: (ask) => {
      const { thread, input } = ask;
      if (input.kind !== "stopped" || !thread?.turn?.over) return base.decide(ask);
      const rest = { ...thread, turn: { ...thread.turn, over: undefined } };
      const said = base.decide({ ...ask, thread: rest });
      return said.kind === "step"
        ? { ...said, thread: { ...said.thread, turn: thread.turn } }
        : said;
    },
  },
  "its threads stop with it": {
    ...base,
    in: late,
    decide: (ask) => {
      const said = base.decide(ask);
      if (ask.input.kind !== "stopped" || !ask.thread?.turn?.over || said.kind !== "step") {
        return said;
      }
      return { ...said, thread: { ...said.thread, groups: ask.thread.groups } };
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
  const found = await check(first, base);
  show(name, found, start);
  if (found.breaks) process.exitCode = 1;
}
for (const [name, r] of Object.entries(without)) {
  const start = performance.now();
  const found = await check(r.in ?? world(two, free, 1, 1), r);
  if (found.breaks) console.log(`needed: ${name} (or: ${found.breaks})`);
  else {
    show(`without "${name}"`, found, start);
    process.exitCode = 1;
  }
}
