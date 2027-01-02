import { exits } from "@tinkered/cli/test";
import { createScope, operation, resource, type Scope } from "@tinkered/core";
import { makeTestClock, makeTestRandom } from "@tinkered/core/testing";
import { z } from "zod/mini";

import { script } from "@/agents/script";
import { entities } from "@/entities";
import type { RecordAsk } from "@/entities/shapes";
import { host } from "@/host";
import type { Job, Talk } from "@/host/agent";
import { wishes } from "@/host/wishes";
import { numbers } from "@/numbers";
import type { Sums } from "@/numbers/shape";
import { type Paused, pauses } from "@/pauses";
import type { Recall } from "@/presets/shapes";
import { records } from "@/records";
import { restore } from "@/restore";
import { lastRestore } from "@/restore/last";
import type { Wish } from "@/screens/shapes";
import { memory, type Yard } from "@/stores/memory";
import type { Book } from "@/stores/slots";
import type { Acted } from "@/thread/change";
import { harness } from "@/thread/harness";
import type { Effect, Joined, Rule, Saved, Task, Thread } from "@/thread/shapes";

import { ALONE, keep, TEAM, FREE, makeKinds, makeWalls } from "./rights";

/** Nobody reads the numbers of this test. */
const unkept = operation({
  label: "test.unkept",
  input: z.object({ sums: z.custom<Sums>() }),
  run: async () => undefined,
});

// The whole server in memory, with its own time. Time jumps to the next moment that someone waits
// for, so hours take no time. At one point the test can cut it: a store does not answer, its
// answer gets lost, or the server dies and starts again.

export type Cut = "before" | "after" | "dies";

export type World = Awaited<ReturnType<typeof makeWorld>>;

const actInput = z.custom<Effect>();
const jobInput = z.custom<Job>();

/** One start of the server, until its end. */
type Life = { dead: boolean };

/** One call that can get the cut. */
type Through = <T>(call: () => Promise<T>) => Promise<T>;

type Core = ReturnType<typeof harness>;

type ScreenOp = Core["screen"];
type RecallOp = Core["recall"];
type EntityOp = ReturnType<typeof entities>["ask"];

/** What the scripted agent can call. */
type Calls = { readonly screen: ScreenOp; readonly recall: RecallOp; readonly entity: EntityOp };

type Now = {
  readonly scope: Scope.Handle;
  readonly core: Core;
  readonly items: ReturnType<typeof entities>;
};

type OpInput<K extends "next" | "wait" | "read" | "hostSays" | "grow"> = Parameters<
  Core[K]["run"]
>[1]["input"];

/** Time that waits until nobody has work, and then jumps. */
const makeTime = () => {
  const clock = makeTestClock({ now: 1_000_000 });
  const sleepers = new Set<{ at: number }>();
  return {
    clock: {
      currentTimeMillis: () => clock.currentTimeMillis(),
      currentTimeNanos: () => clock.currentTimeNanos(),
      sleep: async (ms: number, signal?: AbortSignal) => {
        const one = { at: clock.currentTimeMillis() + ms };
        sleepers.add(one);
        try {
          await clock.sleep(ms, signal);
        } finally {
          sleepers.delete(one);
        }
      },
    },
    jump: () => {
      const next = Math.min(...[...sleepers].map((one) => one.at));
      if (Number.isFinite(next)) clock.setTime(Math.max(next, clock.currentTimeMillis()));
    },
  };
};

const CALM = {
  rule: "yes",
  preset: undefined,
  agents: undefined,
  places: 1,
  seed: 7,
  cut: undefined,
  files: false,
  both: [],
  slow: 0,
  machines: ["box"],
} as const;

/** The files after a run: one for each task. An agent that may change none does it only with the word
 * "change", and puts it back at its next try, if the task does not say "always". */
const filesOf = operation({
  label: "cut.files",
  input: z.object({ thread: z.custom<Thread>(), mine: z.custom<readonly string[]>() }),
  run: (_, { input: { thread, mine } }) => {
    const { turn, role, base = "" } = thread;
    if (!turn) return [...mine];

    const { task, tries } = turn;
    const all = [...new Set([...mine, task.id])];
    if (role?.files !== "read" || task.text.includes("always")) return all;
    if (tries > 0) return base.split("+");
    return task.text.includes("change") ? all : [...mine];
  },
});

/** The book in memory, and its papers to look at. */
export const makePapers = () => {
  const all = new Map<string, string>();
  const book = resource({
    label: "test.book",
    factory: () => ({
      read: async (name: string) => all.get(name),
      write: async ({ name, was, text }: Parameters<Book["write"]>[0]) => {
        if (all.get(name) !== was) return false;
        all.set(name, text);
        return true;
      },
    }),
  });
  return { all, book };
};

export const makeWorld = async (
  options: {
    rule?: Rule;
    /** What the agents of new threads may do. None: as much as `rule` says. */
    preset?: string;
    /** Agents that the presets know, and no machine has. */
    agents?: string[];
    places?: number;
    seed?: number;
    /** The cut that a call gets, by its number. */
    cut?: (call: number) => Cut | undefined;
    act?: (effect: Effect, pushed: string[]) => Promise<Acted>;
    /** Each task leaves a file with its id, and each run a save. */
    files?: boolean;
    /** How long a save takes, in milliseconds. */
    slow?: number;
    /** Files that two threads changed in the same place. */
    both?: string[];
    /** Its machines. The first one is the one of the server. */
    machines?: string[];
  } = {},
) => {
  const { rule, preset, agents, places, seed, cut, files, both, slow, machines } = {
    ...CALM,
    ...options,
  };
  const [mine = "box", ...others] = machines;

  const time = makeTime();
  const random = makeTestRandom({ seed });
  const yard: Yard = {
    threads: new Map(),
    queue: new Map(),
    timers: new Map(),
    limits: new Map(),
    list: new Map(),
  };
  const pushed: string[] = [];
  /** What is not in a backup: the note of each call. */
  const notes = new Map<string, { thread: string; effect: Effect }>();
  const papers = makePapers();
  let back = { until: 0, above: 0 };
  // They are there before the first start, so no cut comes between.
  const shop = memory();
  const wrote = records({ book: papers.book });
  const kinds = makeKinds(
    { book: papers.book, live: shop.live, list: shop.list, record: wrote.write },
    { agents },
  );
  const before = await createScope({ clock: time.clock, capsules: [shop, wrote, kinds] }).ready;
  await before.run(kinds.begin);
  const mayDo = preset ?? { yes: FREE, ask: TEAM, no: ALONE }[rule];
  await keep(before, kinds, { text: mayDo });
  await before.close();
  /** The folder of each thread, on a disk that lives longer than the server. */
  const disk = new Map<string, string[]>();
  /** How often an agent started in each thread. */
  const starts = new Map<string, number>();
  /** What each start of an agent could read of its thread, when its session has a limit. */
  const pasts = new Map<string, string[]>();
  const atWork = new Set<{ readonly id: string; readonly life: Life }>();
  let mostAgents = 0;
  let calls = 0;
  let dies = false;

  /** What a machine does with its own hands: its agent and its folders. */
  const makeHands = (life: Life, through: Through, calls: Calls) => {
    /** The scripted agent, counted: two for one thread at one time is the worst fault of all. */
    const wanted = wishes();
    const player = script({ ...calls, wish: wanted.tell });
    const counted = operation({
      label: "cut.agent",
      input: jobInput,
      depends: { work: player.work, filesOf },
      run: ({ work, filesOf }, { input }): Talk | undefined => {
        const { id, origin, parent } = input.thread;
        const past = async () => {
          const text = await input.past();
          pasts.set(id, [...(pasts.get(id) ?? []), text]);
          return text;
        };
        const talk = work.run({ input: { ...input, past } });
        const mine = disk.get(id) ?? (origin ?? parent)?.save?.split("+") ?? [];
        const works = { id, life };

        disk.set(id, filesOf.run({ input: { thread: input.thread, mine } }));
        return (
          talk &&
          (async function* () {
            atWork.add(works);
            starts.set(id, (starts.get(id) ?? 0) + 1);
            mostAgents = Math.max(mostAgents, [...atWork].filter((one) => one.id === id).length);
            try {
              return yield* talk;
            } finally {
              atWork.delete(works);
            }
          })()
        );
      },
    });

    /** The name of a save says what is in it. */
    const save = operation({
      label: "cut.save",
      input: z.custom<{ thread: Thread; also?: string }>(),
      run: (_, { input: { thread, also = "" }, clock }) =>
        through(async (): Promise<Saved | undefined> => {
          if (slow) await clock.sleep(slow);
          const all = disk.get(thread.id);
          const commit = [...new Set([...(all ?? []), ...also.split("+")])]
            .filter(Boolean)
            .join("+");
          if (!files || !all || commit === thread.saved) return undefined;
          return { commit, left: [] };
        }),
    });
    const bring = operation({
      label: "cut.bring",
      input: z.custom<{ thread: Thread; from: string }>(),
      run: (_, { input: { thread, from } }) =>
        through(async (): Promise<Joined> => {
          const mine = disk.get(thread.id) ?? [];
          const more = from.split("+").filter((name) => !mine.includes(name));
          if (both.length) return { files: [], both: [...both] };
          disk.set(thread.id, [...mine, ...more]);
          return {
            files: more,
            both: [],
            saved: { commit: [...mine, ...more].join("+"), left: [] },
          };
        }),
    });

    /** "2 runs" passes when the agent had so many of them here. */
    const first = operation({
      label: "cut.first",
      input: z.custom<{ thread: Thread }>(),
      run: (_, { input: { thread } }) =>
        through(async (): Promise<Saved | undefined> => {
          const all = disk.get(thread.id) ?? (thread.origin ?? thread.parent)?.save?.split("+");
          return files ? { commit: (all ?? ["start"]).join("+"), left: [] } : undefined;
        }),
    });
    const changed = operation({
      label: "cut.changed",
      input: z.custom<{ thread: Thread }>(),
      run: (_, { input: { thread } }) => through(async () => disk.get(thread.id) ?? []),
    });
    const skills = operation({
      label: "cut.skills",
      input: z.custom<{ thread: Thread }>(),
      run: () =>
        through(async () => [".agents/skills/ship/SKILL.md", ".claude/skills/look/SKILL.md"]),
    });
    const own = operation({
      label: "cut.own",
      input: z.custom<{ thread: Thread; base: string; takes: readonly string[] }>(),
      run: (_, { input: { thread, base, takes } }) =>
        through(async () => {
          const known = new Set([base, ...takes].flatMap((save) => save.split("+")));
          return (disk.get(thread.id) ?? []).filter((name) => !known.has(name));
        }),
    });
    const check = operation({
      label: "cut.check",
      input: z.custom<{ thread: Thread; run: string; until: AbortSignal }>(),
      run: (_, { input: { thread, run } }) =>
        through(async () => {
          const had = starts.get(thread.id) ?? 0;
          return { passed: had >= Number.parseInt(run, 10), text: `${had} runs` };
        }),
    });
    const give = operation({
      label: "cut.give",
      input: z.custom<{ thread: Thread; task: Task }>(),
      run: async () => undefined,
    });
    const offers = operation({
      label: "cut.offers",
      run: async () => [{ project: "home", agent: "script", accounts: ["own"] }],
    });
    const folders = { save, bring, first, changed, own, skills, give, check };
    const made = { offers, ...folders, agents: [counted], listen: wanted.listen };
    return { made, parts: [player, wanted] };
  };

  /** A machine beside the server. It lives on when the server dies, and each call to it can get the
   * cut. */
  const makeFar = async (name: string) => {
    const wire = <T>(call: (at: Now) => Promise<T>) => now.through(() => call(now));

    const next = operation({
      label: "far.next",
      input: z.custom<OpInput<"next">>(),
      run: (_, { input }) => wire(({ scope, core }) => scope.run(core.next, { input })),
    });
    const wait = operation({
      label: "far.wait",
      input: z.custom<OpInput<"wait">>(),
      run: (_, { input }) => wire(({ scope, core }) => scope.run(core.wait, { input })),
    });
    const read = operation({
      label: "far.read",
      input: z.custom<OpInput<"read">>(),
      run: (_, { input }) => wire(({ scope, core }) => scope.run(core.read, { input })),
    });
    const says = operation({
      label: "far.says",
      input: z.custom<OpInput<"hostSays">>(),
      run: (_, { input }) => wire(({ scope, core }) => scope.run(core.hostSays, { input })),
    });
    const words = operation({
      label: "far.words",
      input: z.object({ thread: z.string() }),
      run: (_, { input }) => wire(({ scope, core }) => scope.run(core.words, { input })),
    });
    const recall = operation({
      label: "far.recall",
      input: z.custom<{ thread: string; ask: Recall }>(),
      run: (_, { input }) => wire(({ scope, core }) => scope.run(core.recall, { input })),
    });
    const screen = operation({
      label: "far.screen",
      input: z.custom<{ thread: string; wish: Wish }>(),
      run: (_, { input }) => wire(({ scope, core }) => scope.run(core.screen, { input })),
    });
    const entity = operation({
      label: "far.entity",
      input: z.custom<{ thread: string; ask: RecordAsk }>(),
      run: (_, { input }) => wire(({ scope, items }) => scope.run(items.ask, { input })),
    });
    const live = operation({
      label: "far.live",
      input: z.custom<OpInput<"grow">>(),
      run: async () => undefined,
    });

    const { made, parts } = makeHands({ dead: false }, (call) => call(), {
      screen,
      recall,
      entity,
    });
    const counts = numbers({ keep: unkept });
    const box = host({
      name,
      places,
      ...made,
      words,
      recall,
      next,
      wait,
      read,
      says,
      grow: live,
      count: counts.count,
    });
    return createScope({ clock: time.clock, random, capsules: [counts, box, ...parts] }).ready;
  };

  const start = async () => {
    const life: Life = { dead: false };

    /** One call that can get the cut. */
    const through = async <T>(call: () => Promise<T>): Promise<T> => {
      if (life.dead) throw new Error("The server is dead.");
      calls += 1;
      const mine = cut?.(calls);
      if (mine === "before") throw new Error("The store did not answer.");

      const got = await call();
      if (mine === "dies") {
        life.dead = true;
        dies = true;
      }
      if (mine) throw new Error("The answer got lost.");
      return got;
    };

    const store = memory({ yard });
    const threads = resource({
      label: "cut.threads",
      depends: { to: store.threads },
      factory: ({ to }) => ({
        load: (id: string) => through(() => to.load(id)),
        has: (at: Parameters<typeof to.has>[0]) => through(() => to.has(at)),
        commit: (at: Parameters<typeof to.commit>[0]) => through(() => to.commit(at)),
        read: (at: Parameters<typeof to.read>[0]) => through(() => to.read(at)),
        outbox: (most: number) => through(() => to.outbox(most)),
        sent: (at: Parameters<typeof to.sent>[0]) => through(() => to.sent(at)),
        busy: (which: "all" | "free") => through(() => to.busy(which)),
      }),
    });
    const queue = resource({
      label: "cut.queue",
      depends: { to: store.queue },
      factory: ({ to }) => ({
        push: (at: Parameters<typeof to.push>[0]) => through(() => to.push(at)),
        take: (lanes: readonly string[]) => through(() => to.take(lanes)),
      }),
    });
    const timers = resource({
      label: "cut.timers",
      depends: { to: store.timers },
      factory: ({ to }) => ({
        set: (at: Parameters<typeof to.set>[0]) => through(() => to.set(at)),
        due: (now: number) => through(() => to.due(now)),
        next: () => through(() => to.next()),
      }),
    });
    const limits = resource({
      label: "cut.limits",
      depends: { to: store.limits },
      factory: ({ to }) => ({
        take: (at: Parameters<typeof to.take>[0]) => through(() => to.take(at)),
        give: (at: Parameters<typeof to.give>[0]) => through(() => to.give(at)),
        who: (name: string) => through(() => to.who(name)),
      }),
    });
    const list = resource({
      label: "cut.list",
      depends: { to: store.list },
      factory: ({ to }) => ({
        put: (row: Parameters<typeof to.put>[0]) => through(() => to.put(row)),
        find: (what: { project?: string }) => through(() => to.find(what)),
        gone: () => through(() => to.gone()),
      }),
    });
    const live = resource({
      label: "cut.live",
      depends: { to: store.live },
      factory: ({ to }) => ({
        say: (topic: string, word: string) => through(() => to.say(topic, word)),
        hear: to.hear,
      }),
    });
    const push = async (effect: Effect): Promise<Acted> => {
      pushed.push(effect.input);
      return { end: "done", text: `Pushed ${effect.input}.` };
    };
    const act = operation({
      label: "cut.act",
      input: actInput,
      run: (_, { input }) =>
        through(() => (options.act ? options.act(input, pushed) : push(input))),
    });

    const note = operation({
      label: "cut.note",
      input: z.custom<{ thread: string; effect: Effect }>(),
      run: (_, { input }) =>
        through(async () => {
          notes.set(`${input.thread} ${input.effect.id} ${input.effect.until}`, input);
        }),
    });

    const ruled = operation({
      label: "cut.rule",
      input: z.custom<{ project: string; call: string }>(),
      run: () => rule,
    });
    const choose = operation({
      label: "cut.choose",
      input: z.custom<{ project: string; agent: string; account: string }>(),
      run: async (_, { input: { account } }) =>
        account === "own" ? undefined : `There is no "${account}".`,
    });
    const allowed = operation({
      label: "cut.allowed",
      input: z.custom<{ project: string }>(),
      run: () => machines,
    });
    const joined = operation({ label: "cut.joined", run: async () => others });
    const counts = numbers({ keep: unkept });
    const book = resource({
      label: "cut.book",
      depends: { to: papers.book },
      factory: ({ to }) => ({
        read: (name: string) => through(() => to.read(name)),
        write: (paper: Parameters<typeof to.write>[0]) => through(() => to.write(paper)),
      }),
    });
    const written = records({ book });
    const held = pauses({ book, live, record: written.write });
    const kinds = makeKinds({ book, live, list: store.list, record: written.write }, { agents });
    const walls = makeWalls({ book, live, record: written.write });
    const core = harness({
      pauses: held.now,
      record: written.write,
      used: written.use,
      threads,
      queue,
      timers,
      live,
      limits,
      list,
      acts: [walls.act, act],
      note,
      since: back,
      allowed,
      joined,
      placed: kinds.placed,
      seat: kinds.seatOf,
      ended: kinds.ended,
      words: kinds.wordsFor,
      memory: kinds.recall,
      forget: kinds.forgetThreads,
      screens: walls.wish,
      rule: ruled,
      choose,
      server: "here",
      count: counts.count,
    });
    const items = entities({
      book,
      live,
      limits,
      server: "here",
      model: kinds.model,
      projects: ["home"],
      serve: core.serve,
      served: core.served,
      state: core.state,
    });
    const { made, parts: own } = makeHands(life, through, {
      screen: core.screen,
      recall: core.recall,
      entity: items.ask,
    });
    const box = host({
      name: mine,
      places,
      ...made,
      words: core.words,
      recall: core.recall,
      next: core.next,
      wait: core.wait,
      read: core.read,
      says: core.hostSays,
      grow: core.grow,
      count: counts.count,
    });
    const all = [store, counts, written, held, kinds, walls, core, box, ...own];
    // A project with no records has no work for them. Else each story with a cut would count their calls.
    const parts = preset?.includes("entities:") ? [...all, items] : all;
    const scope = await createScope({
      clock: time.clock,
      random,
      // The stories with a cut reach nothing new. There are 1,700, so nobody records them.
      capsules: cut ? parts : [exits({ file: process.env.TINKER_EXITS }), ...parts],
    }).ready;
    return { life, scope, core, items, held, through, kinds, walls };
  };

  let now = await start();
  const far = await Promise.all(others.map(makeFar));

  /** Lets everyone work until nobody has work. A dead server starts again. */
  const settle = async () => {
    for (let quiet = 0, seen = calls; quiet < 3; quiet += 1) {
      await new Promise((resolve) => setImmediate(resolve));
      if (dies) {
        dies = false;
        for (const one of atWork) if (one.life.dead) atWork.delete(one);
        // A process that died does not clean up: nobody waits for it.
        void now.scope.close({ graceful: false });
        now = await start();
      }
      if (calls !== seen) quiet = 0;
      seen = calls;
    }
  };

  /** The server stops, and its stores get what they had then. A machine beside it knows nothing of it. */
  const restoreTo = async (had: Yard) => {
    now.life.dead = true;
    for (const one of atWork) if (one.life.dead) atWork.delete(one);
    void now.scope.close({ graceful: false });
    yard.threads.clear();
    for (const [id, kept] of had.threads) yard.threads.set(id, kept);

    const store = memory({ yard });
    const all = operation({
      label: "test.acts",
      run: async () =>
        [...notes]
          .map(([name, one]) => ({ name, ...one }))
          .toSorted((a, b) => a.effect.until - b.effect.until),
    });
    const drop = operation({
      label: "test.drop",
      input: z.object({ name: z.string() }),
      run: async (_, { input: { name } }) => void notes.delete(name),
    });
    const fits = restore({
      again: store.again,
      threads: store.threads,
      book: papers.book,
      acts: all,
      drop,
    });
    const last = lastRestore({ book: papers.book });
    const scope = await createScope({
      clock: time.clock,
      capsules: [exits({ file: process.env.TINKER_EXITS }), store, fits, last],
    }).ready;
    const said = await scope.run(fits.fit);
    back = await scope.run(last.since);
    await scope.close();
    now = await start();
    return said;
  };

  return {
    yard,
    papers: papers.all,
    notes,
    backup: () => structuredClone(yard),
    restoreTo,
    /** You pause something, or it goes on. */
    turn: (kind: Paused["kind"], name: string, on: boolean) =>
      now.scope.run(now.held.turn, { input: { kind, name, by: "you", on } }),
    pushed,
    disk,
    calls: () => calls,
    mostAgents: () => mostAgents,
    pastsOf: (thread: string) => pasts.get(thread) ?? [],
    now: () => time.clock.currentTimeMillis(),
    at: () => now,
    settle,
    jump: time.jump,
    /** Goes on until it is so. It ends after a day of its own time. */
    until: async (is: () => Promise<boolean>) => {
      const end = time.clock.currentTimeMillis() + 24 * 3600 * 1000;
      while (time.clock.currentTimeMillis() < end) {
        await settle();
        if (await is()) return true;
        time.jump();
      }
      return false;
    },
    close: async () => {
      const closed = Promise.all([now.scope, ...far].map((scope) => scope.close()));
      let open = true;
      void closed.then(() => (open = false));
      while (open) {
        await new Promise((resolve) => setImmediate(resolve));
        if (open) time.jump();
      }
    },
  };
};
