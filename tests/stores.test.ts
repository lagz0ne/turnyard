import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { makeTestClock } from "@tinkered/core/testing";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vite-plus/test";

import { agree } from "@/stores/agree";
import { isAlone, serverName } from "@/stores/alone";
import { bucket } from "@/stores/bucket";
import { copy } from "@/stores/copy";
import { memory, type Yard } from "@/stores/memory";
import { nats } from "@/stores/nats";
import { openStores } from "@/stores/open";
import { papers } from "@/stores/papers";
import { postgres } from "@/stores/postgres";
import { shelf } from "@/stores/shelf";
import {
  type Book,
  type Commit,
  type Limits,
  limitsSlot,
  type List,
  type Live,
  type Queue,
  type Row,
  type Threads,
  type Timers,
} from "@/stores/slots";
import { sqlite } from "@/stores/sqlite";
import type { Thread } from "@/thread/shapes";

import { makeWire, startBuckets, startNats, startPostgres } from "./stands";

// What each backend of a slot must do: one set of tests for all of them. `again` opens the same
// store a second time, as after a restart.

const closers: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

let stand: Awaited<ReturnType<typeof startPostgres>> | undefined;

let post: ReturnType<typeof startNats> | undefined;

let buckets: Awaited<ReturnType<typeof startBuckets>> | undefined;

beforeAll(async () => {
  post = startNats();
  [stand, buckets] = await Promise.all([startPostgres(), startBuckets()]);
}, 60_000);

afterAll(async () => {
  post?.end();
  buckets?.end();
  await stand?.end();
});

/** One server on this Postgres. */
const openPostgres = async (url: string) => {
  const store = postgres({ url });
  const stores = await open(store);
  await stores.scope.run(store.prepare);
  return stores;
};

type Stores = {
  threads: Threads;
  queue: Queue;
  timers: Timers;
  limits: Limits;
  list: List;
  again: () => Promise<number | undefined>;
};

const clock = makeTestClock({ now: 1000 });

const open = async (
  store: ReturnType<typeof memory> | ReturnType<typeof sqlite> | ReturnType<typeof postgres>,
) => {
  const capsules = [exits({ file: process.env.TINKER_EXITS }), store];
  const scope = await createScope({ clock, capsules }).ready;
  closers.push(() => scope.close());
  const stores = {
    scope,
    threads: scope.resolve(store.threads),
    queue: scope.resolve(store.queue),
    timers: scope.resolve(store.timers),
    limits: scope.resolve(store.limits),
    list: scope.resolve(store.list),
    again: () => scope.run(store.again),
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
  [
    "postgres",
    async () => {
      const url = (await stand?.fresh()) ?? "";
      return () => openPostgres(url);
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

  test("after a backup came back, only the threads stay, and each one is news", async () => {
    const { threads, queue, timers, limits, list, again } = await (await fresh())();
    expect(await again()).toBeUndefined();

    await threads.commit(commit("a", 1, { lines: [text(7)] }));
    await threads.sent({ id: "a", rev: 1 });
    await queue.push({ thread: "a", since: 1, lane: "x" });
    await timers.set({ thread: "a", at: 5 });
    await limits.take({ name: "box", who: "a", until: 9_000_000_000_000, most: 1 });
    const row = {
      id: "a",
      rev: 1,
      title: "a",
      project: "p",
      agent: "s",
      role: "",
      epoch: 0,
      state: "rests",
    } as const;
    await list.put({ ...row, at: 1 });
    expect(await threads.outbox(9)).toEqual([]);

    expect(await again()).toBe(7);
    expect(await queue.take(["x"])).toBeUndefined();
    expect(await timers.next()).toBeUndefined();
    expect(await limits.who("box")).toEqual([]);
    expect(await list.find({})).toEqual([]);
    expect(await threads.outbox(9)).toEqual([{ id: "a", rev: 1 }]);
    expect(await threads.read({ id: "a", after: 0, most: 9 })).toEqual([text(7)]);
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
  });

  test("busy threads can be told again: all of them, or the free ones", async () => {
    const { threads } = await (await fresh())();
    await threads.commit(commit("a", 1));
    await threads.commit(commit("b", 1, { busy: false }));
    const { lease, ...rest } = thread("c", 1);
    await threads.commit(
      commit("c", 1, { thread: { ...rest, lease: { ...lease, host: "here" } } }),
    );

    expect((await threads.busy("all")).toSorted()).toEqual(["a", "c"]);
    expect(await threads.busy("free")).toEqual(["a"]);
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
    // A run that goes on keeps its place, whatever the limit is now.
    expect(await limits.take({ name: "other", who: "c", until: now + 9, most: Infinity })).toBe(
      true,
    );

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
      role: "",
      epoch: 0,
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

    await list.put({ ...row("a", 3, 50), state: "gone" });
    await list.put(row("a", 2, 20));
    expect((await list.find({})).map(({ id }) => id)).toEqual(["c", "b"]);
    expect(await list.find({ id: "a" })).toEqual([]);
    expect(await list.gone()).toEqual([{ ...row("a", 3, 50), state: "gone" }]);
  });

  test("the lines and tasks of a deleted thread go in the same step", async () => {
    const { threads } = await (await fresh())();
    await threads.commit(commit("a", 1, { lines: [text(1)], task: "t1" }));
    await threads.commit(commit("b", 1, { lines: [text(1)], task: "t1" }));
    expect(await threads.commit(commit("a", 1, { wipe: true }))).toBe(false);
    expect(await threads.read({ id: "a", after: 0, most: 9 })).toHaveLength(1);

    expect(await threads.commit(commit("a", 2, { wipe: true }))).toBe(true);
    expect(await threads.read({ id: "a", after: 0, most: 9 })).toEqual([]);
    expect(await threads.has({ id: "a", task: "t1" })).toBe(false);
    expect(await threads.load("a")).toEqual(thread("a", 2));
    expect(await threads.read({ id: "b", after: 0, most: 9 })).toHaveLength(1);
    expect(await threads.has({ id: "b", task: "t1" })).toBe(true);
  });
});

test("two servers on one Postgres: each thread, step and place goes to one of them", async () => {
  const url = (await stand?.fresh()) ?? "";
  // Both make the tables, at the same time.
  const both = await Promise.all([openPostgres(url), openPostgres(url)]);
  const ids = Array.from({ length: 40 }, (_, i) => `t${i}`);
  const [one] = both;
  for (const [i, id] of ids.entries()) await one.queue.push({ thread: id, since: i, lane: "x" });

  const takes = both.flatMap(({ queue }) =>
    Array.from({ length: 4 }, async () => {
      const got: string[] = [];
      for (let id = await queue.take(["x"]); id; id = await queue.take(["x"])) got.push(id);
      return got;
    }),
  );
  expect((await Promise.all(takes)).flat().toSorted()).toEqual(ids.toSorted());

  const steps = ids.map(async (id) => {
    const won = await Promise.all(both.map(({ threads }) => threads.commit(commit(id, 1))));
    return won.filter(Boolean).length;
  });
  expect(new Set(await Promise.all(steps))).toEqual(new Set([1]));

  const now = clock.currentTimeMillis();
  const places = ids.map((who, i) =>
    both[i % 2 ? 0 : 1].limits.take({ name: "host", who, until: now + 99, most: 3 }),
  );
  expect((await Promise.all(places)).filter(Boolean)).toHaveLength(3);
});

/** The book of one server, and of the next one. */
const openBook = async (store: ReturnType<typeof papers> | ReturnType<typeof postgres>) => {
  const own = agree({ book: store.book });
  const capsules = [exits({ file: process.env.TINKER_EXITS }), store, own];
  const scope = await createScope({ capsules }).ready;
  closers.push(() => scope.close());
  return { scope, own, book: scope.resolve(store.book) };
};

const books: [name: string, fresh: () => Promise<() => ReturnType<typeof openBook>>][] = [
  [
    "files",
    async () => {
      const dir = join(await mkdtemp(join(tmpdir(), "turnyard-")), "deep");
      return () => openBook(papers({ dir }));
    },
  ],
  [
    "postgres",
    async () => {
      const url = (await stand?.fresh()) ?? "";
      await openPostgres(url);
      return () => openBook(postgres({ url }));
    },
  ],
];

describe.each(books)("a book in %s", (_, fresh) => {
  test("a name with a slash is one paper, and no path", async () => {
    const { book } = await (await fresh())();
    expect(await book.write({ name: "a/../b", was: undefined, text: "1" })).toBe(true);
    expect(await book.read("a/../b")).toBe("1");
    expect(await book.read("b")).toBeUndefined();
  });

  test("a paper changes only from what it says", async () => {
    const again = await fresh();
    const { book } = await again();
    expect(await book.read("phones")).toBeUndefined();
    const write = (was: string | undefined, text: string) =>
      book.write({ name: "phones", was, text });
    expect(await write("[]", "[1]")).toBe(false);
    expect(await write(undefined, "[1]")).toBe(true);
    expect(await write(undefined, "[2]")).toBe(false);
    expect(await write("[1]", '["ạ 🙂"]')).toBe(true);

    const later: Book = (await again()).book;
    expect(await later.read("phones")).toBe('["ạ 🙂"]');
    expect(await later.read("hosts")).toBeUndefined();
  });

  test("many changes at the same time: none is lost", async () => {
    const { scope, own, book } = await (await fresh())();
    const keys = await Promise.all(
      ["a", "b", "c"].map((mine) => scope.run(own.key, { input: { mine } })),
    );
    expect(new Set(keys).size).toBe(1);

    const add = async (n: number): Promise<void> => {
      const was = await book.read("all");
      const text = JSON.stringify([...JSON.parse(was ?? "[]"), n]);
      if (!(await book.write({ name: "all", was, text }))) await add(n);
    };
    await Promise.all(Array.from({ length: 20 }, (_, n) => add(n)));
    expect(JSON.parse((await book.read("all")) ?? "")).toHaveLength(20);
  });
});

test("a copy brings the file and the papers into Postgres, once", async () => {
  const dir = await mkdtemp(join(tmpdir(), "turnyard-"));
  const from = sqlite({ file: join(dir, "yard.db") });
  const own = papers({ dir });
  const url = (await stand?.fresh()) ?? "";
  const to = postgres({ url });
  const all = copy({ everything: from.everything, book: own.book, fill: to.fill });
  const capsules = [exits({ file: process.env.TINKER_EXITS }), from, own, to, all];
  const scope = await createScope({ clock, capsules }).ready;
  closers.push(() => scope.close());
  await scope.run(to.prepare);

  const threads = scope.resolve(from.threads);
  const odd = "a\u0000b 'x' ạ 🙂";
  const lines = Array.from({ length: 1201 }, (_, i) => text(i + 1));
  await threads.commit(commit("a", 1, { lines, task: "t1" }));
  await threads.commit(
    commit("a", 2, { lines: [{ n: 1202, at: 9, body: { kind: "text", text: odd } }] }),
  );
  await threads.commit(commit("b", 1, { busy: false, tell: false }));
  const queue = scope.resolve(from.queue);
  for (const thread of ["b", "a"]) await queue.push({ thread, since: 5, lane: "x" });
  await scope.resolve(from.timers).set({ thread: "b", at: 77 });
  const row: Row = {
    id: "a",
    rev: 2,
    title: odd,
    role: "agent",
    epoch: 0,
    project: "shop",
    agent: "script",
    state: "needs you",
    at: 9,
  };
  await scope.resolve(from.list).put(row);
  await scope.resolve(own.book).write({ name: "phones", was: undefined, text: '[{"id":"x"}]' });

  expect(await scope.run(all.all)).toBe(true);
  // A second time it changes nothing.
  expect(await scope.run(all.all)).toBe(false);

  const got = scope.resolve(to.threads);
  expect(await got.load("a")).toEqual(thread("a", 2));
  expect(await got.has({ id: "a", task: "t1" })).toBe(true);
  expect(await got.read({ id: "a", after: 1200, most: 9 })).toMatchObject([
    { n: 1201 },
    { n: 1202, body: { text: odd } },
  ]);
  expect(await got.outbox(9)).toEqual([{ id: "a", rev: 2 }]);
  const waits = scope.resolve(to.queue);
  expect([await waits.take(["x"]), await waits.take(["x"])]).toEqual(["b", "a"]);
  expect(await scope.resolve(to.timers).next()).toBe(77);
  expect(await scope.resolve(to.list).find({})).toEqual([row]);
  expect(await scope.resolve(to.book).read("phones")).toBe('[{"id":"x"}]');
});

test("a server opens files in its folder, or Postgres with the key that is there", async () => {
  const capsules = [exits({ file: process.env.TINKER_EXITS })];
  const scope = await createScope({ capsules }).ready;
  closers.push(() => scope.close());
  const s3 = { accessKeyId: "", secretAccessKey: "" };
  const start = (home: string, more = {}) =>
    scope.run(openStores, { input: { home, s3, ...more } });
  const makeHome = () => mkdtemp(join(tmpdir(), "turnyard-open-"));

  const home = await makeHome();
  const alone = await start(home);
  const key = await readFile(join(home, "key"), "utf8");
  expect(alone).toMatchObject({ key });

  const both = { postgres: (await stand?.fresh()) ?? "", nats: post?.url };
  expect(await start(home, both)).toMatchObject({ key });
  // Another key in the folder: the one of the store counts.
  await Bun.write(join(home, "key"), "other");
  expect(await start(home, both)).toMatchObject({ key });
  expect(await readFile(join(home, "key"), "utf8")).toBe(key);

  // With one seal for all servers, also the papers in Postgres are closed.
  const sealed = { ...both, seal: "one seal for all of the servers" };
  expect(await start(home, sealed)).toMatchObject({ key });
  expect(await start(await makeHome(), sealed)).toMatchObject({ key });
  const wrong = { ...both, seal: "another seal for one of the servers" };
  await expect(start(await makeHome(), wrong)).rejects.toThrow("closed with another seal");
  await expect(start(await makeHome(), both)).rejects.toThrow("Give this one the same");

  const files = await makeHome();
  const other = await start(await makeHome(), { ...sealed, files });
  expect(other).toMatchObject({ key });
  expect(other).toHaveProperty("objects");
  expect(other).toMatchObject({ place: { shares: true } });
  expect(await start(home, { files: "s3://yard" })).toHaveProperty("objects");
});

const objectStores: [
  name: string,
  make: () => Promise<ReturnType<typeof shelf | typeof bucket>>,
][] = [
  ["a folder", async () => shelf({ dir: await mkdtemp(join(tmpdir(), "turnyard-shelf-")) })],
  [
    "a bucket",
    async () => {
      const at = await buckets?.fresh();
      if (!at) throw new Error("No bucket.");
      return bucket({ at });
    },
  ],
];

test.each(objectStores)("files in %s: each server reads what one wrote", async (_, make) => {
  const store = await make();
  const scope = await createScope({
    capsules: [exits({ file: process.env.TINKER_EXITS }), store],
  }).ready;
  closers.push(() => scope.close());
  const { put, get, list, drop } = scope.resolve(store.objects);
  const dir = await mkdtemp(join(tmpdir(), "turnyard-files-"));
  const file = join(dir, "in");
  const bytes = crypto.getRandomValues(new Uint8Array(60_000));
  await writeFile(file, bytes);

  expect(await list("saves/one/")).toEqual([]);
  const names = Array.from({ length: 12 }, (_, n) => `saves/one/${n}`);
  await Promise.all(names.map((name) => put({ name, file })));
  await put({ name: "saves/two/x", file });
  // The same once more changes nothing.
  await put({ name: "saves/two/x", file });

  expect((await list("saves/one/")).toSorted()).toEqual(names.toSorted());
  expect(await list("saves/two/")).toEqual(["saves/two/x"]);
  await get({ name: "saves/one/7", file: join(dir, "out") });
  expect(new Uint8Array(await readFile(join(dir, "out")))).toEqual(bytes);
  await expect(get({ name: "saves/one/none", file: join(dir, "no") })).rejects.toThrow();
  await drop("saves/two/x");
  // It can be gone already.
  await drop("saves/two/x");
  expect(await list("saves/two/")).toEqual([]);
});

test("only one server does a work, and another one goes on when it stopped", async () => {
  const time = makeTestClock({ now: 1000 });
  const store = memory();
  const seen = exits({ file: process.env.TINKER_EXITS });
  const scope = await createScope({ clock: time, capsules: [seen, store] }).ready;
  closers.push(() => scope.close());
  const isMe = async (server: string) => {
    const tags = [limitsSlot(store.limits), serverName(server)];
    return scope.run(isAlone, { input: { work: "mail" }, tags });
  };

  expect([await isMe("one"), await isMe("two"), await isMe("one")]).toEqual([true, false, true]);
  time.advance(61_000);
  expect([await isMe("two"), await isMe("one")]).toEqual([true, false]);
});

test("words with each character stay as they are in Postgres", async () => {
  const { threads } = await openPostgres((await stand?.fresh()) ?? "");
  const odd = "a\u0000b \ud800 \\u0000 'x' $1 ảạ 🙂";
  await threads.commit(
    commit("a", 1, { lines: [{ n: 1, at: 1, body: { kind: "text", text: odd } }], task: "o'k" }),
  );

  expect(await threads.read({ id: "a", after: 0, most: 9 })).toMatchObject([
    { body: { text: odd } },
  ]);
  expect(await threads.has({ id: "a", task: "o'k" })).toBe(true);
});

/** The live words of one server. */
const openLive = async (store: ReturnType<typeof memory> | ReturnType<typeof nats>) => {
  const capsules = [exits({ file: process.env.TINKER_EXITS }), store];
  const scope = await createScope({ capsules }).ready;
  closers.push(() => scope.close());
  return scope.resolve(store.live);
};

type Lives = (n: number) => Promise<Live>;

const words: [name: string, open: Lives][] = [
  ["memory", () => openLive(memory())],
  ["nats", () => openLive(nats({ url: post?.url ?? "" }))],
];

/** Says it until the other one hears: nobody knows when a line is up. */
const untilHeard = async (live: Live, heard: readonly string[], word: string) => {
  await expect
    .poll(
      async () => {
        await live.say("up", word);
        return heard;
      },
      { timeout: 20_000, interval: 50 },
    )
    .toContain(word);
};

test.each(words)("live in %s brings a word to each one that listens now", async (_, open) => {
  const live = await open(1);

  const heard: string[] = [];
  const end = live.hear("a", (word) => word && heard.push(`1 ${word}`));
  live.hear("a", (word) => word && heard.push(`2 ${word}`));

  await live.say("a", "x");
  end();
  await live.say("a", "y");
  await live.say("b", "z");
  expect(heard).toEqual(["1 x", "2 x", "2 y"]);
});

test("a word goes to each server once, and in order", async () => {
  const url = post?.url ?? "";
  const [one, two] = [await openLive(nats({ url })), await openLive(nats({ url }))];
  const near: string[] = [];
  const far: string[] = [];
  const up: string[] = [];
  two.hear("up", (word) => up.push(word));
  // A topic can hold each character.
  const topic = "thread a.b *> ảạ";
  one.hear(topic, (word) => word && near.push(word));
  const end = two.hear(topic, (word) => word && far.push(word));
  await untilHeard(one, up, "ready");

  const all = Array.from({ length: 200 }, (_, i) => `${i}`);
  for (const word of all) await one.say(topic, word);
  await expect.poll(() => far.length).toBe(200);
  expect(far).toEqual(all);
  expect(near).toEqual(all);

  end();
  await one.say(topic, "late");
  await untilHeard(one, up, "after");
  expect(far).toHaveLength(200);
});

test(
  "a server works with no NATS, and looks again when it is back",
  { timeout: 40_000 },
  async () => {
    const wire = makeWire(post?.address ?? "");
    closers.push(async () => wire.end());
    wire.cut();
    const one = await openLive(nats({ url: `nats://${await wire.address}` }));
    const two = await openLive(nats({ url: post?.url ?? "" }));
    const near: string[] = [];
    const far: string[] = [];
    one.hear("a", (word) => near.push(word));
    two.hear("up", (word) => far.push(word));

    // It is away from the start.
    await one.say("a", "alone");
    expect(near).toEqual(["alone"]);
    wire.mend();
    await expect.poll(() => near, { timeout: 10_000 }).toContain("");
    await untilHeard(one, far, "1");

    // It goes away later. What is said then does not pile up.
    near.length = 0;
    wire.cut();
    await Bun.sleep(300);
    await one.say("up", "lost");
    await one.say("a", "alone again");
    wire.mend();
    await expect.poll(() => near, { timeout: 10_000 }).toEqual(["alone again", ""]);
    await untilHeard(one, far, "2");
    expect(far).not.toContain("lost");
  },
);

test("NATS can ask for a name and a password, or for a token", { timeout: 40_000 }, async () => {
  const ways = [
    { flags: ["--user", "ann", "--pass", "a b"], papers: "ann:a%20b@" },
    { flags: ["--auth", "secret"], papers: "secret@" },
  ];
  for (const { flags, papers } of ways) {
    const box = startNats(...flags);
    closers.push(async () => box.end());
    const url = `nats://${papers}${box.address}`;
    const [one, two] = [await openLive(nats({ url })), await openLive(nats({ url }))];
    const heard: string[] = [];
    two.hear("up", (word) => heard.push(word));

    await untilHeard(one, heard, "in");
  }
});

test("a server ends while it looks for NATS", async () => {
  const scope = await createScope({ capsules: [nats({ url: "nats://name:pass@127.0.0.1:1" })] })
    .ready;
  await Bun.sleep(300);
  const begins = performance.now();
  await scope.close();
  expect(performance.now() - begins).toBeLessThan(1000);
});
