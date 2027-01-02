import { afterEach, expect, test } from "vite-plus/test";

import type { Acted } from "@/thread/change";
import type { Said } from "@/thread/said";

import { makeWorld } from "./world";

// The calls of the core that the surfaces and the hosts use.

const closers: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

type Sent = {
  agent: string;
  project: string;
  how: "now" | "next";
  take: string;
  branch: { thread: string; after?: string };
};

const calm = async (options: Parameters<typeof makeWorld>[0] = {}) => {
  const world = await makeWorld(options);
  closers.push(world.close);
  const { scope, core } = world.at();
  return {
    world,
    scope,
    core,
    send: (thread: string, id: string, text?: string, more: Partial<Sent> = {}) =>
      scope.run(core.send, { input: { thread, id, by: "ann", text, ...more } }),
    state: (thread: string) => scope.run(core.state, { input: { thread } }),
    bodies: async (thread: string) =>
      (await scope.run(core.read, { input: { thread, after: 0 } })).map(({ body }) => body),
    tell: (thread: string, said: Said) => scope.run(core.tell, { input: { thread, said } }),
    reason: async (thread: string) => (await scope.run(core.why, { input: { thread } }))?.reason,
    kinds: async (thread: string) =>
      (await scope.run(core.read, { input: { thread, after: 0 } })).map(({ body }) => body.kind),
  };
};

test("send and tell answer the new state, the same, or why not", async () => {
  const { send, tell, scope, core, world } = await calm();
  expect(await tell("a", { kind: "stop" })).toEqual({
    kind: "no",
    why: 'There is no thread "a".',
  });
  expect(await send("a", "a1", "wait 60s")).toMatchObject({ kind: "step", thread: { id: "a" } });
  expect(await send("a", "a1", "wait 60s")).toMatchObject({ kind: "same", thread: { id: "a" } });
  await send("a", "a2", "say hi");
  await world.settle();
  expect(await tell("a", { kind: "go" })).toMatchObject({ kind: "same" });
  for (let i = 3; i < 200; i += 1) await send("a", `a${i}`, "say hi");
  expect(await send("a", "more", "say hi")).toMatchObject({
    kind: "no",
    why: expect.stringContaining("the limit"),
  });

  expect(await tell("a", { kind: "stop" })).toMatchObject({
    kind: "step",
    thread: { paused: true },
  });
  await world.settle();
  expect(await scope.run(core.find, { input: { project: "home" } })).toMatchObject([
    { id: "a", state: "stopped" },
  ]);
  expect(await scope.run(core.find, { input: { project: "other" } })).toEqual([]);
});

test("a thread takes only an account that it can have", async () => {
  const { send, tell, state } = await calm();
  await send("a", "a1", "say hi");
  expect(await tell("a", { kind: "use", account: "other" })).toEqual({
    kind: "no",
    why: 'There is no "other".',
  });

  expect(await tell("a", { kind: "use", account: "own" })).toMatchObject({ kind: "step" });
  expect(await tell("a", { kind: "use", account: "own" })).toMatchObject({ kind: "same" });
  expect(await state("a")).toMatchObject({ account: "own" });
  expect(await tell("b", { kind: "use", account: "own" })).toMatchObject({ kind: "no" });
});

// An error that nobody catches fails the run of the tests, also without an assert here.
test("a server can close at each moment of a run", { timeout: 20_000 }, async () => {
  const turns = async (n: number) => {
    for (let i = 0; i < n; i += 1) await Promise.resolve();
  };

  for (let n = 0; n < 400; n += 1) {
    const world = await makeWorld({});
    const { scope, core } = world.at();
    const said = { kind: "use", account: "own" } as const;

    await scope.run(core.send, {
      input: { thread: "a", id: "a1", by: "ann", text: "say hi" },
    });
    await turns(n);
    const got = await scope.run(core.tell, { input: { thread: "a", said } });
    expect(got.kind).toBe("step");
    await turns(n % 20);
    await world.close();
  }
});

test("why: each reason has its own words", async () => {
  const push = Promise.withResolvers<Acted>();
  const { world, send, tell, reason, scope, core } = await calm({ act: () => push.promise });
  expect(await reason("a")).toBeUndefined();
  await send("a", "a1", "push x");
  await send("b", "b1", "say b");
  await world.settle();
  expect(await reason("a")).toEqual({ kind: "runs", host: "box" });
  expect(await reason("b")).toEqual({
    kind: "place",
    hosts: [{ name: "box", most: 1, has: [{ id: "a", title: "push x" }], state: "ready" }],
  });

  // The host stops, and nobody knows yet if the push happened.
  const says = async (lease: number) =>
    scope.run(core.hostSays, {
      input: { thread: "a", host: "box", says: { kind: "stopped", lease } },
    });
  expect(await says(1)).toMatchObject({ kind: "step", thread: { lease: { n: 1 } } });
  expect(await says(1)).toMatchObject({ kind: "same" });
  expect(await reason("a")).toMatchObject({ kind: "call", call: "push x" });
  const asks = async () => (await reason("a"))?.kind === "you";
  expect(await world.until(asks)).toBe(true);
  expect(await reason("a")).toMatchObject({ ask: expect.stringContaining("push x") });

  await send("a", "a2", "say hi");
  await tell("a", { kind: "stop" });
  expect(await reason("a")).toEqual({ kind: "stopped" });
  // Its answer comes too late, and changes nothing.
  push.resolve({ end: "done", text: "Pushed x." });
  await tell("a", { kind: "go" });
  await world.settle();
  expect(await reason("a")).toEqual({ kind: "nothing" });
});

test("a host that lost its thread hears no", async () => {
  const { send, scope, core, world } = await calm();
  await send("a", "a1", "wait 60s");
  await world.settle();

  const says = { kind: "beat", lease: 9 } as const;
  const input = { thread: "a", host: "box", says };
  expect(await scope.run(core.hostSays, { input })).toMatchObject({ kind: "no" });
});

test('"now" words that come while a question waits reach the next run', async () => {
  const { world, send, tell, reason, bodies } = await calm();
  await send("a", "a1", "ask Which? | red | blue; say one");
  await world.settle();
  const asked = (await bodies("a")).findLast((body) => body.kind === "question");
  await send("a", "a2", "say two", { how: "now" });

  await tell("a", { kind: "answer", question: asked?.question.id ?? "", value: "red", by: "ann" });
  expect(await world.until(async () => (await reason("a"))?.kind === "nothing")).toBe(true);
  const texts = (await bodies("a")).flatMap((body) => (body.kind === "text" ? [body.text] : []));
  expect(texts).toEqual(["one", "two"]);
});

test("an agent that nobody has is a fault, and it waits longer each time", async () => {
  const { world, send, reason, kinds } = await calm({ agents: ["nobody"] });
  await send("a", "a1", "say hi", { agent: "nobody" });
  await world.settle();

  expect(await reason("a")).toMatchObject({ kind: "until", tries: 1 });
  expect(await world.until(async () => (await reason("a"))?.kind === "you")).toBe(true);
  expect(await kinds("a")).toEqual(["task", ...Array(5).fill("fault"), "question"]);
});

test("a follower gets each line once, and the text that grows between them", async () => {
  const { world, send, scope, core } = await calm();
  await send("a", "a1", "say one; wait 60s; say two");
  await world.settle();

  const left = new AbortController();
  const news = scope.run(core.follow, { input: { thread: "a", after: 1, until: left.signal } });
  const next = async () => (await news.next()).value;
  expect(await next()).toMatchObject({ kind: "line", line: { n: 2, body: { kind: "run" } } });
  expect(await next()).toMatchObject({ line: { n: 3, body: { text: "one" } } });

  const word = next();
  await world.settle();
  await scope.run(core.grow, { input: { all: [{ thread: "a", text: "tw" }] } });
  await world.settle();
  world.jump();
  expect(await word).toEqual({ kind: "grow", text: "tw" });

  left.abort();
  expect(await news.next()).toMatchObject({ done: true });
});

test("each run leaves a save, and one task takes it into another thread", async () => {
  const { world, send, state, bodies } = await calm({ files: true });
  await send("a", "a1", "say one");
  await send("b", "b1", "say two");
  await world.settle();
  expect(await state("a")).toMatchObject({ saved: "a1" });

  await send("b", "b2", undefined, { take: "a" });
  await send("a", "a2", "say more");
  await world.settle();

  const lines = (await bodies("b")).slice(-4);
  expect(lines).toMatchObject([
    { kind: "task", task: { text: "Take the work of a.", from: { save: "a1", alone: true } } },
    { kind: "saved", commit: "b1+a1" },
    { kind: "joined", from: "a", files: ["a1"], both: [] },
    { kind: "close", end: "done", text: "Took 1 files from a." },
  ]);
  // The later work of "a" is not in it.
  expect(await state("b")).toMatchObject({ saved: "b1+a1" });
});

test("with words, or when both changed the same place, the agent goes on", async () => {
  const { world, send, state, bodies } = await calm({ files: true, both: ["x"] });
  await send("a", "a1", "say one");
  await send("b", "b1", "say two", { take: "nobody" });
  await world.settle();
  expect(await state("b")).toBeUndefined();

  await send("b", "b1", undefined, { take: "a" });
  await world.settle();
  const kinds = (await bodies("b")).map((body) => body.kind);
  expect(kinds).toEqual(["task", "joined", "run", "text", "saved", "close"]);
  // The agent joined them, so both are in this save.
  expect(await state("b")).toMatchObject({ saved: "b1+a1" });
});

test("a take waits for the save of a thread whose push waits for a yes", async () => {
  // Each step: how long the save takes, and what the take gets.
  for (const [slow, got] of [
    [20_000, { kind: "step", thread: { waiting: [{ from: { save: "a1+a2" } }] } }],
    [60_000, { kind: "no", why: '"a" still saves its files. Try again soon.' }],
  ] as const) {
    const { world, send, state } = await calm({
      files: true,
      places: 2,
      slow,
      rule: "ask",
    });
    await send("a", "a1", "say one");
    expect(await world.until(async () => (await state("a"))?.saved === "a1")).toBe(true);
    await send("a", "a2", "push main");
    expect(await world.until(async () => (await state("a"))?.question !== undefined)).toBe(true);
    expect(await state("a")).toMatchObject({ saved: "a1", lease: { host: "box" } });

    const taken = send("b", "b1", undefined, { take: "a" });
    const over = taken.then(() => true);
    while (!(await Promise.race([over, world.settle().then(() => false)]))) world.jump();
    expect(await taken).toMatchObject(got);
  }
});

test("a task that cannot take says why", async () => {
  const { world, send } = await calm({ files: true });
  await send("a", "a1", "wait 60s", { project: "shop" });
  await send("c", "c1", "wait 60s");

  const why = async (...sent: Parameters<typeof send>) => {
    const got = await send(...sent);
    return got.kind === "no" ? got.why : got.kind;
  };
  expect(await why("b", "b1")).toBe("A task needs words.");
  expect(await why("b", "b1", "x", { take: "a", how: "now" })).toContain("between two runs");
  expect(await why("b", "b1", "x", { take: "a" })).toBe('"a" is in the project "shop".');
  expect(await why("b", "b1", "x", { take: "c" })).toBe('"c" has no save of its last files.');
  expect(await why("b", "b1", "x", { branch: { thread: "z" } })).toBe('There is no thread "z".');
  expect(await why("b", "b1", "x", { branch: { thread: "a" } })).toContain("no task that is done");
  expect(await why("b", "b1", "x", { branch: { thread: "a", after: "a7" } })).toContain('"a7"');
  await world.settle();
});

test("a branch is a new thread that starts at the end of a task", async () => {
  const { world, send, state } = await calm({ files: true });
  await send("a", "a1", "say one", { project: "shop" });
  await send("a", "a2", "say two");
  await world.settle();

  await send("b", "b1", "say three", { branch: { thread: "a", after: "a1" } });
  expect(await state("b")).toMatchObject({
    project: "shop",
    saved: "a1",
    origin: { thread: "a", task: "a1", save: "a1" },
  });
  await send("c", "c1", "say three", { branch: { thread: "a" } });
  expect(await state("c")).toMatchObject({ origin: { task: "a2", save: "a1+a2" } });

  expect(await send("b", "b1", "say three", { branch: { thread: "a" } })).toMatchObject({
    kind: "same",
  });
  expect(await send("b", "b2", "x", { branch: { thread: "a" } })).toMatchObject({
    kind: "no",
    why: expect.stringContaining("is there already"),
  });
  await world.settle();
});

test("a stop keeps the files: the thread is free only with its save", async () => {
  const { world, send, tell, state, bodies } = await calm({ files: true });
  await send("a", "a1", "say one; wait 60s");
  await world.settle();
  await tell("a", { kind: "stop" });
  await world.settle();

  expect(await state("a")).toMatchObject({ saved: "a1", lease: { until: 0 } });
  expect((await bodies("a")).slice(-2).map((body) => body.kind)).toEqual(["close", "saved"]);
});

test("two machines: the files of a thread choose its machine", async () => {
  const machines = ["box", "ship"];
  const { world, scope, core, send, state, reason } = await calm({ machines });
  const rest = async (thread: string) => {
    await world.until(async () => (await state(thread))?.turn === undefined);
    return (await state(thread))?.home;
  };
  await scope.run(core.send, {
    input: { thread: "a", id: "1", by: "ann", text: "say One", on: "ship" },
  });
  expect(await rest("a")).toBe("ship");

  // A branch needs the files of its origin.
  expect(await send("b", "1", "say Two", { branch: { thread: "a" } })).toMatchObject({
    kind: "step",
  });
  expect(await rest("b")).toBe("ship");

  // You move it: its next run is on the other machine, and a branch of it goes there too.
  const tell = (host: string) =>
    scope.run(core.tell, { input: { thread: "a", said: { kind: "on", host } } });
  expect(await tell("moon")).toEqual({
    kind: "no",
    why: 'The project "home" is not on "moon". It is on: box, ship.',
  });
  expect(await tell("box")).toMatchObject({ kind: "step", thread: { home: "ship", to: "box" } });
  await send("a", "2", "say Moved");
  expect(await rest("a")).toBe("box");
  await send("c", "1", "say Branch", { branch: { thread: "a" } });
  expect(await rest("c")).toBe("box");
  expect(await state("c")).toMatchObject({ origin: { moves: 1 } });
  await tell("ship");
  await send("a", "3", "say Back");
  expect(await rest("a")).toBe("ship");

  // The project does not name the machine any more.
  machines.pop();
  await send("a", "4", "say Three");
  expect(await reason("a")).toEqual({
    kind: "place",
    hosts: [{ name: "ship", most: 0, has: [], state: "out" }],
  });
  const refused = await scope.run(core.send, {
    input: { thread: "d", id: "1", by: "ann", text: "say No", on: "ship" },
  });
  expect(refused).toEqual({
    kind: "no",
    why: 'The project "home" is not on "ship". It is on: box.',
  });
});

test("a machine gets threads for all its free places with one question, eight at the most", async () => {
  const { world, send, scope, core, state } = await calm({ places: 0 });
  for (let n = 1; n <= 12; n += 1) await send(`t${n}`, "1", "say hi");
  await world.settle();

  const ask = async (places: number, has: string[]) => {
    const offers = [{ project: "home", agent: "script", accounts: [] }];
    const until = AbortSignal.timeout(300);
    const input = { host: "box", places, offers, has, until };
    return (await scope.run(core.next, { input })).map(({ id }) => id);
  };
  const first = await ask(3, []);
  expect(first).toHaveLength(3);
  expect(await ask(3, first)).toEqual([]);

  const more = await ask(20, first);
  expect(more).toHaveLength(8);
  expect(new Set([...first, ...more]).size).toBe(11);

  // The answer with these got lost: the machine does not know them, so they go out again.
  expect(await ask(20, first)).toHaveLength(8);
  expect(await state(first[0] ?? "")).toMatchObject({ lease: { host: "box" } });
});
