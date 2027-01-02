import { createScope } from "@tinkered/core";

import { EMPTY, needOf, over, sent, settle, type Who, write } from "../src/entities/rules";
import type { Board, Entry, Item, Write } from "../src/entities/shapes";
import { flowOf } from "../src/presets/flow";
import type { Model } from "../src/presets/shapes";

// Records, and the agents that they start, in each order of events. It runs the app's own rules. The
// server can stop after each step, so each one comes twice.
//
//   bun model/records.ts

const scope = createScope();
const ops = {
  write: scope.controller(write),
  sent: scope.controller(sent),
  over: scope.controller(over),
  needOf: scope.controller(needOf),
  settle: scope.controller(settle),
};
type Rules = {
  readonly in?: World;
  readonly write: typeof ops.write.run;
  readonly sent: typeof ops.sent.run;
  readonly over: typeof ops.over.run;
};
const base: Rules = { write: ops.write.run, sent: ops.sent.run, over: ops.over.run };

type Job = {
  readonly key: string;
  readonly role: string;
  /** It wrote on its record. */
  readonly wrote: boolean;
  readonly is: "open" | "ended" | "over";
};

type World = {
  readonly model: Model;
  /** Each try of a person, and of an agent in its turn. */
  readonly person: readonly Say[];
  readonly agents: Readonly<Record<string, readonly Say[]>>;
  board: Board;
  /** The tasks in the threads, by their id. */
  jobs: Record<string, Job>;
  /** So many lines a person and the agents can still write. */
  persons: number;
  writes: number;
  /** Lines that a role must get, and did not yet. */
  owed: Record<string, number>;
  /** The tasks of the agents whose lines owe it. */
  givers: Record<string, string[]>;
  /** Turns since a person wrote, counted here again. */
  turns: Record<string, number>;
  bad: string;
};

type Say =
  | { readonly create: string; readonly text?: string; readonly with?: string }
  | { readonly comment: string }
  | { readonly use: string; readonly text?: string };

const flowIn = scope.controller(flowOf);
const entity = (
  flow: Record<string, string>,
  final: string[],
  more: Partial<Omit<Model["entities"][string], "flow" | "final">>,
) => ({
  flow: flowIn.run({ input: { flow, final, rights: {} } }),
  final,
  wake: {},
  rights: {},
  maxTotal: {},
  ...more,
});

const world = (one: Pick<World, "model" | "person" | "agents"> & Partial<World>): World => ({
  board: EMPTY,
  jobs: {},
  persons: 2,
  writes: 2,
  owed: {},
  givers: {},
  turns: {},
  bad: "",
  ...one,
});

const all = { builder: ["read", "comment", "open", "close"], reviewer: ["read", "comment", "close"] };

/** A talk: who is named starts. */
const talk = world({
  model: {
    preset: "talk@1",
    epoch: 0,
    maxTurns: 2,
    entities: {
      topic: entity({ open: "-> open", close: "open -> closed" }, ["closed"], {
        wake: { open: { builder: "mention", reviewer: "mention" } },
        rights: all,
        maxTotal: { open: 1 },
      }),
    },
    maxParallel: {},
  },
  person: [
    { create: "topic", text: "@builder" },
    { comment: "@reviewer and @builder" },
    { use: "close", text: "@builder" },
  ],
  agents: {
    builder: [{ comment: "@reviewer" }, { create: "topic", text: "@reviewer" }, { comment: "@builder" }],
    reviewer: [{ comment: "@builder" }, { use: "close" }],
  },
});

/** Work that goes from hand to hand, with one place for each role. */
const work = world({
  model: {
    preset: "work@1",
    epoch: 0,
    maxTurns: 3,
    entities: {
      leg: entity(
        { plan: "-> next", build: "next, back -> ready", back: "ready -> back", pass: "ready -> done" },
        ["done"],
        {
          wake: { next: { builder: "all" }, back: { builder: "all" }, ready: { reviewer: "all" } },
          rights: {
            builder: ["read", "build"],
            reviewer: ["read", "comment", "back", "pass"],
          },
        },
      ),
    },
    maxParallel: { builder: 1, reviewer: 1 },
  },
  person: [{ create: "leg" }, { comment: "go on" }, { use: "pass" }],
  agents: {
    builder: [{ use: "build" }],
    reviewer: [{ use: "back" }, { use: "pass" }, { comment: "hm" }],
  },
  persons: 2,
  writes: 3,
});

const parts: Record<string, World> = {
  "a talk, where a name starts an agent": talk,
  "work from hand to hand, with one place for each role": work,
};

const copy = (w: World): World => structuredClone(w);
/** Each line has its own time. */
const nowOf = (w: World) => 1 + w.board.items.reduce((sum, { last }) => sum + last, 0);

/** The roles that this line must start, by the words of the spec. */
const mustStart = (w: World, item: Item, entry: Entry) => {
  const { by, text, transition } = entry;
  if (item.isFinal || by.kind === "turnyard") return [];
  const wake = Object.entries(w.model.entities[item.entity]?.wake[item.state] ?? {});
  return wake
    .filter(([role, how]) => {
      const own = by.kind === "agent" && by.role === role;
      const isNamed = text.split(/\s+/).includes(`@${role}`) && !own;
      return isNamed || (how === "all" && (transition !== undefined || !own));
    })
    .map(([role]) => role);
};

/** Looks at the change from one board to the next. */
const judge = (w: World, next: Board, giver?: string): void => {
  const had = new Map(w.board.items.map((item) => [item.key, item]));
  const { fresh } = next;
  for (const item of next.items) {
    const old = had.get(item.key);
    const news = fresh.filter(({ key }) => key === item.key).map(({ entry }) => entry);
    const ns = news.map(({ n }) => n).join();
    const wants = Array.from({ length: item.last - (old?.last ?? 0) }, (_, i) => (old?.last ?? 0) + i + 1);
    if (ns !== wants.join()) w.bad = `the lines of ${item.key} are ${ns}`;
    for (const entry of news) {
      if (old?.isFinal && entry.transition !== undefined) w.bad = `${item.key} moved after its end`;
      if (entry.by.kind === "person") w.turns[item.key] = 0;
      for (const role of mustStart(w, item, entry)) {
        const name = `${item.key} ${role}`;
        w.owed[name] = entry.n;
        if (giver !== undefined) w.givers[name] = [...(w.givers[name] ?? []), giver];
      }
    }
    for (const [role, one] of Object.entries(item.works)) {
      if (old?.works[role]?.task === one.task) continue;
      if (w.jobs[one.task]) w.bad = `the task ${one.task} came twice`;
      w.turns[item.key] = (w.turns[item.key] ?? 0) + 1;
      const owed = w.owed[`${item.key} ${role}`];
      if (owed === undefined) w.bad = `${role} starts on ${item.key} for nothing`;
      if (owed !== undefined && one.after < owed && owed <= one.line) {
        delete w.owed[`${item.key} ${role}`];
      }
      const early = (w.givers[`${item.key} ${role}`] ?? []).filter((id) => w.jobs[id]?.is !== "over");
      if (early.length) w.bad = `${role} starts on ${item.key} before ${early} is over`;
      delete w.givers[`${item.key} ${role}`];
      if (item.isFinal) w.bad = `${role} starts on ${item.key} after its end`;
    }
    if ((w.turns[item.key] ?? 0) > w.model.maxTurns) w.bad = `more than maxTurns on ${item.key}`;
  }
  for (const [role, most] of Object.entries(w.model.maxParallel)) {
    const busy = next.items.filter(({ works }) => works[role]).length;
    if (busy > most) w.bad = `${role} works on ${busy} records`;
  }
  // They go into the paper of their record, and no rule reads them.
  w.board = { ...next, fresh: [] };
};

type Step = { readonly name: string; readonly world: World };

const writeOf = (say: Say, item: Item | undefined, id: string): Write | undefined => {
  if ("create" in say) {
    const way = say.with === undefined ? {} : { transition: say.with };
    return { kind: "create", id, entity: say.create, title: "x", text: say.text ?? "", ...way };
  }
  if (!item) return undefined;
  if ("comment" in say) return { kind: "comment", id, record: item.key, text: say.comment };
  const { use: transition, text = "" } = say;
  return { kind: "transition", id, record: item.key, transition, saw: item.state, text };
};

/** A person or an agent writes. The call can come twice. */
const say = (w: World, r: Rules, by: Who, one: Say, item: Item | undefined): World | undefined => {
  const next = copy(w);
  const id = `call ${w.persons} ${w.writes}`;
  const does = writeOf(one, item, id);
  if (!does) return undefined;
  const input = { board: w.board, model: w.model, by, now: nowOf(w), write: does };
  const got = r.write({ input });
  if (got.kind !== "done") return undefined;
  judge(next, got.board, by.task);
  const again = r.write({ input: { ...input, board: got.board } });
  if (again.kind !== "same") next.bad = "the same call counted twice";
  return next;
};

const personSteps = (w: World, r: Rules): Step[] => {
  if (!w.persons) return [];
  const items = [undefined, ...w.board.items];
  return w.person.flatMap((one) =>
    items.flatMap((item) => {
      if ("create" in one !== (item === undefined)) return [];
      const next = say(w, r, { kind: "person", name: "you" }, one, item);
      if (!next) return [];
      next.persons -= 1;
      return [{ name: `you: ${JSON.stringify(one)} ${item?.key ?? ""}`, world: next }];
    }),
  );
};

const agentSteps = (w: World, r: Rules): Step[] =>
  Object.entries(w.jobs).flatMap(([task, job]) => {
    if (job.is !== "open") return [];
    const { key, role } = job;
    const item = w.board.items.find((one) => one.key === key);
    const ended = (how: string) => {
      const next = copy(w);
      next.jobs[task] = { ...job, is: "ended" };
      return { name: `${role} ends on ${key}: ${how}`, world: next };
    };
    const says = w.writes ? (w.agents[role] ?? []) : [];
    const by: Who = { kind: "agent", role, thread: role, asked: item?.asked, task };
    return [
      ended("done"),
      ...says.flatMap((one) => {
        const next = say(w, r, by, one, item);
        if (!next) return [];
        next.writes -= 1;
        if (!("create" in one)) next.jobs[task] = { ...job, wrote: true };
        return [{ name: `${role} on ${key}: ${JSON.stringify(one)}`, world: next }];
      }),
    ];
  });

/** What the server does: sends the work, notes it, and brings back the end. When it stopped after a step,
 * it does the step again: that changes nothing. */
const serverSteps = (w: World, r: Rules): Step[] => {
  const steps: Step[] = [];
  const same = (next: World, had: Board, again: Board, name: string) => {
    if (again !== had) next.bad = `it counts twice: ${name}`;
    steps.push({ name, world: next });
  };

  for (const { key, works } of w.board.items) {
    for (const [role, { task, thread }] of Object.entries(works)) {
      if (thread !== undefined) continue;
      const next = copy(w);
      if (!w.jobs[task]) {
        next.jobs[task] = { key, role, wrote: false, is: "open" };
        steps.push({ name: `${role} gets its task on ${key}`, world: next });
        continue;
      }
      const note = { key, role, task, thread: role };
      const board = r.sent({ input: { board: w.board, ...note } });
      judge(next, board);
      same(next, board, r.sent({ input: { board, ...note } }), `noted: ${role} works on ${key}`);
    }
  }

  for (const [task, { key, role, wrote, is }] of Object.entries(w.jobs)) {
    if (is !== "ended") continue;
    const next = copy(w);
    next.jobs[task] = { key, role, wrote, is: "over" };
    const end = { model: w.model, now: nowOf(w), key, role, task, end: { how: "done", text: "bye" } };
    const board = r.over({ input: { board: w.board, ...end } });
    const notes = board.fresh.length;
    judge(next, board);
    if (notes !== (wrote ? 0 : 1)) next.bad = `${role} wrote ${wrote}, and ${notes} notes`;
    same(next, board, r.over({ input: { board, ...end } }), `the end of ${role} on ${key}`);
  }
  return steps;
};

/** Nothing of the server and no agent is at work. */
const wrongAtRest = (w: World): string => {
  for (const item of w.board.items) {
    const { key, works, due, turns } = item;
    if (Object.keys(works).length) return `${key} waits for an agent that is not there`;
    const owed = Object.keys(w.owed).filter((one) => one.startsWith(`${key} `));
    const isFull = turns >= w.model.maxTurns;
    if (owed.length && !item.isFinal && !isFull) return `nobody starts for ${owed}`;
    const need = ops.needOf.run({ input: { item, model: w.model } });
    const waits = owed.length || item.left !== undefined;
    if (!item.isFinal && waits && need === undefined) return `${key} does not say that it needs you`;
    if (item.isFinal && (need !== undefined || Object.keys(due).length)) return `${key} is over`;
  }
  return "";
};

type Found = { states: number; breaks: string; way: string[] };

const check = (first: World, r: Rules): Found => {
  const keyOf = (w: World) =>
    Bun.hash(JSON.stringify([w.board, w.jobs, w.persons, w.writes, w.owed, w.givers, w.turns]));
  const ways = new Map<number | bigint, { from: number | bigint | undefined; name: string }>();
  const start = keyOf(first);
  ways.set(start, { from: undefined, name: "start" });
  let edge: { key: number | bigint; world: World }[] = [{ key: start, world: first }];
  const wayTo = (key: number | bigint) => {
    const way: string[] = [];
    for (let at = ways.get(key); at; at = at.from === undefined ? undefined : ways.get(at.from)) {
      way.unshift(at.name);
    }
    return way;
  };

  while (edge.length) {
    const more: typeof edge = [];
    for (const { key, world } of edge) {
      const inner = [...agentSteps(world, r), ...serverSteps(world, r)];
      if (!inner.length) {
        const breaks = wrongAtRest(world);
        if (breaks) return { states: ways.size, breaks, way: wayTo(key) };
      }
      const steps = [...inner, ...personSteps(world, r)];
      for (const { name, world: next } of steps) {
        const to = keyOf(next);
        if (ways.has(to)) continue;
        ways.set(to, { from: key, name });
        if (next.bad) return { states: ways.size, breaks: next.bad, way: wayTo(to) };
        more.push({ key: to, world: next });
      }
    }
    edge = more;
  }
  return { states: ways.size, breaks: "", way: [] };
};

const loose = (model: Partial<Model>): Model => ({ ...work.model, ...model });

/** The same rules with one of them taken away. */
const without: Record<string, Rules> = {
  "a role has so many records at the same time": {
    ...base,
    in: work,
    write: (ask) => base.write({ ...ask, input: { ...ask.input, model: loose({ maxParallel: {} }) } }),
  },
  "agents have so many turns": {
    ...base,
    in: { ...work, model: loose({ maxTurns: 1 }) },
    write: (ask) => base.write({ ...ask, input: { ...ask.input, model: work.model } }),
  },
  "a line for a role at work starts it again afterwards": {
    ...base,
    in: talk,
    over: (ask) => {
      const board = {
        ...ask.input.board,
        items: ask.input.board.items.map((item) => ({ ...item, due: {} })),
      };
      const isOld = !ask.input.board.items.some(
        ({ key, works }) => key === ask.input.key && works[ask.input.role]?.task === ask.input.task,
      );
      return isOld ? ask.input.board : base.over({ ...ask, input: { ...ask.input, board } });
    },
  },
  "who an agent names starts after its turn": {
    ...base,
    in: talk,
    write: (ask) => {
      const got = base.write(ask);
      if (got.kind !== "done") return got;
      const items = got.board.items.map((item) => ({
        ...item,
        due: Object.fromEntries(
          Object.entries(item.due).map(([role, due]) => [role, { ...due, givers: [] }]),
        ),
      }));
      const board = ops.settle.run({ input: { board: { ...got.board, items }, model: talk.model } });
      return { ...got, board };
    },
  },
  "the same call is one line": {
    ...base,
    in: talk,
    write: (ask) => {
      const board = { ...ask.input.board, calls: [] };
      return base.write({ ...ask, input: { ...ask.input, board } });
    },
  },
  "a record that ends starts nobody": {
    ...base,
    in: talk,
    write: (ask) => {
      const { topic } = talk.model.entities;
      if (!topic) return base.write(ask);
      const entities = { topic: { ...topic, final: [], wake: { ...topic.wake, closed: { builder: "mention" as const } } } };
      const got = base.write({ ...ask, input: { ...ask.input, model: { ...talk.model, entities } } });
      if (got.kind !== "done") return got;
      const items = got.board.items.map((item) => ({ ...item, isFinal: item.state === "closed" }));
      return { ...got, board: { ...got.board, items } };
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
  const found = check(r.in ?? talk, r);
  if (found.breaks) console.log(`needed: ${name} (or: ${found.breaks})`);
  else {
    show(`without "${name}"`, found, start);
    process.exitCode = 1;
  }
}
