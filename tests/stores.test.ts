import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { makeTestClock } from "@tinkered/core/testing";
import { afterEach, describe, expect, test } from "vite-plus/test";

import { memory, type Yard } from "@/stores/memory";
import type { Commit, Limits, List, Queue, Row, Threads, Timers } from "@/stores/slots";
import { sqlite } from "@/stores/sqlite";
import type { Thread } from "@/thread/shapes";

// What each backend of a slot must do: one set of tests for all of them. `again` opens the same
// store a second time, as after a restart.

const closers: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

type Stores = {
  threads: Threads;
  queue: Queue;
  timers: Timers;
  limits: Limits;
  list: List;
};

const clock = makeTestClock({ now: 1000 });

const open = async (store: ReturnType<typeof memory> | ReturnType<typeof sqlite>) => {
  const capsules = [exits({ file: process.env.TINKER_EXITS }), store];
  const scope = await createScope({ clock, capsules }).ready;
  closers.push(() => scope.close());
  const stores: Stores = {
    threads: scope.resolve(store.threads),
    queue: scope.resolve(store.queue),
    timers: scope.resolve(store.timers),
    limits: scope.resolve(store.limits),
    list: scope.resolve(store.list),
  };
  return stores;
};

const backends: [name: string, fresh: () => Promise<() => Promise<Stores>>][] = [
  [
    "memory",
    async () => {
      const yard: Yard = {
        threads: new Map(),
        queue: new Map(),
        timers: new Map(),
        limits: new Map(),
        list: new Map(),
      };
      return () => open(memory({ yard }));
    },
  ],
  [
    "sqlite",
    async () => {
      const file = join(await mkdtemp(join(tmpdir(), "turnyard-")), "yard.db");
      return () => open(sqlite({ file }));
    },
  ],
];

const thread = (id: string, rev: number): Thread => ({
  id,
  rev,
  title: "Fix it",
  project: "shop",
  agent: "script",
  lease: { n: 0, until: 0, wrote: 0 },
  waiting: [],
  paused: false,
  last: 0,
});

const commit = (id: string, rev: number, more: Partial<Commit> = {}): Commit => ({
  thread: thread(id, rev),
  lines: [],
  tell: true,
  busy: true,
  ...more,
});

const text = (n: number) => ({ n, at: n, body: { kind: "text", text: `line ${n}` } }) as const;

describe.each(backends)("%s", (_, fresh) => {
  test("a thread changes only from the step before, and keeps its lines and tasks", async () => {
    const again = await fresh();
    const { threads } = await again();
    expect(await threads.load("a")).toBeUndefined();

    expect(await threads.commit(commit("a", 1, { lines: [text(1), text(2)], task: "t1" }))).toBe(
      true,
    );
    expect(await threads.commit(commit("a", 1, { lines: [text(1)], task: "t2" }))).toBe(false);
    expect(await threads.commit(commit("a", 3))).toBe(false);
    expect(await threads.commit(commit("a", 2, { lines: [text(3)] }))).toBe(true);

    const later = (await again()).threads;
    expect(await later.load("a")).toEqual(thread("a", 2));
    expect(await later.has({ id: "a", task: "t1" })).toBe(true);
    expect(await later.has({ id: "a", task: "t2" })).toBe(false);
    expect(await later.has({ id: "b", task: "t1" })).toBe(false);
    expect(await later.read({ id: "a", after: 1, most: 9 })).toEqual([text(2), text(3)]);
    expect(await later.read({ id: "a", after: 0, most: 1 })).toEqual([text(1)]);
    expect(await later.read({ id: "b", after: 0, most: 1 })).toEqual([]);
  });

  test("a step stays in the outbox until the others heard about it", async () => {
    const { threads } = await (await fresh())();
    await threads.commit(commit("a", 1));
    await threads.commit(commit("a", 2, { tell: false }));
    await threads.commit(commit("b", 1, { busy: false }));
    expect(await threads.outbox(9)).toEqual([
      { id: "a", rev: 1 },
      { id: "b", rev: 1 },
    ]);
    expect(await threads.outbox(1)).toHaveLength(1);

    await threads.commit(commit("a", 3));
    await threads.sent({ id: "a", rev: 1 });
    await threads.sent({ id: "b", rev: 1 });
    expect(await threads.outbox(9)).toEqual([{ id: "a", rev: 3 }]);

    await threads.sent({ id: "a", rev: 3 });
    expect(await threads.outbox(9)).toEqual([]);
    await threads.again();
    expect(await threads.outbox(9)).toEqual([{ id: "a", rev: 3 }]);
  });

  test("the queue gives the thread that waits longest, once", async () => {
    const { queue } = await (await fresh())();
    await queue.push({ thread: "b", since: 20, lane: "x" });
    await queue.push({ thread: "a", since: 10, lane: "x" });
    await queue.push({ thread: "c", since: 30, lane: "x" });
    await queue.push({ thread: "c", since: 5, lane: "x" });

    expect(await queue.take(["x"])).toBe("c");
    expect(await queue.take(["x"])).toBe("a");
    expect(await queue.take(["x"])).toBe("b");
    expect(await queue.take(["x"])).toBeUndefined();
  });

  test("the queue gives a thread only to who takes from its lane", async () => {
    const { queue } = await (await fresh())();
    await queue.push({ thread: "a", since: 10, lane: "x" });
    await queue.push({ thread: "b", since: 20, lane: "y" });
    await queue.push({ thread: "c", since: 30, lane: "z" });

    expect(await queue.take([])).toBeUndefined();
    expect(await queue.take(["y", "z"])).toBe("b");
    // It wants another one now.
    await queue.push({ thread: "a", since: 40, lane: "z" });
    expect(await queue.take(["x"])).toBeUndefined();
    expect(await queue.take(["y", "z"])).toBe("c");
    expect(await queue.take(["y", "z"])).toBe("a");
  });

  test("a thread has one time, and it comes once", async () => {
    const { timers } = await (await fresh())();
    expect(await timers.next()).toBeUndefined();
    await timers.set({ thread: "a", at: 10 });
    await timers.set({ thread: "b", at: 20 });
    await timers.set({ thread: "c", at: 5 });
    await timers.set({ thread: "a", at: 30 });
    await timers.set({ thread: "c" });

    expect(await timers.next()).toBe(20);
    expect(await timers.due(20)).toEqual(["b"]);
    expect(await timers.due(20)).toEqual([]);
    expect(await timers.next()).toBe(30);
  });

  test("a place is free again when someone gives it back, or after its time", async () => {
    const { limits } = await (await fresh())();
    const now = clock.currentTimeMillis();
    const take = (who: string, ms: number) =>
      limits.take({ name: "host", who, until: now + ms, most: 2 });
    expect(await take("a", 50)).toBe(true);
    expect(await take("b", 90)).toBe(true);
    expect(await take("c", 90)).toBe(false);
    expect(await take("b", 95)).toBe(true);
    expect(await limits.take({ name: "other", who: "c", until: now + 9, most: 1 })).toBe(true);

    clock.advance(50);
    expect(await limits.who("host")).toEqual([{ who: "b", until: now + 95 }]);
    expect(await take("c", 90)).toBe(true);
    await limits.give({ name: "host", who: "b" });
    expect(await limits.who("host")).toEqual([{ who: "c", until: now + 90 }]);
  });

  test("the list keeps the newest step of each thread", async () => {
    const { list } = await (await fresh())();
    const row = (id: string, rev: number, at: number, project = "shop"): Row => ({
      id,
      rev,
      title: `rev ${rev}`,
      project,
      agent: "script",
      state: "waits",
      at,
    });

    await list.put(row("a", 2, 20));
    await list.put(row("a", 1, 10));
    await list.put(row("b", 1, 30));
    await list.put(row("c", 1, 40, "home"));

    expect(await list.find({ project: "shop" })).toEqual([row("b", 1, 30), row("a", 2, 20)]);
    expect(await list.find({})).toHaveLength(3);
  });
});

test("live brings a word to each one that listens now", async () => {
  const store = memory();
  const scope = await createScope({ capsules: [store] }).ready;
  closers.push(() => scope.close());
  const live = scope.resolve(store.live);

  const heard: string[] = [];
  const end = live.hear("a", (word) => heard.push(`1 ${word}`));
  live.hear("a", (word) => heard.push(`2 ${word}`));

  await live.say("a", "x");
  end();
  await live.say("a", "y");
  await live.say("b", "z");
  expect(heard).toEqual(["1 x", "2 x", "2 y"]);
});
