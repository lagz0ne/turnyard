import { afterEach, expect, test } from "vite-plus/test";

import type { Acted } from "@/thread/change";
import type { Said } from "@/thread/harness";

import { makeWorld } from "./world";

// The calls of the core that the surfaces and the hosts use.

const closers: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

const calm = async (options: Parameters<typeof makeWorld>[0] = {}) => {
  const world = await makeWorld(options);
  closers.push(world.close);
  const { scope, core } = world.at();
  return {
    world,
    scope,
    core,
    send: (thread: string, id: string, text: string, more: { agent?: string } = {}) =>
      scope.run(core.send, { input: { thread, id, by: "duke", text, ...more } }),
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
    hosts: [{ name: "box", most: 1, has: [{ id: "a", title: "push x" }] }],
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

test("an agent that nobody has is a fault, and it waits longer each time", async () => {
  const { world, send, reason, kinds } = await calm();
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
  await scope.run(core.grow, { input: { thread: "a", text: "tw" } });
  await world.settle();
  world.jump();
  expect(await word).toEqual({ kind: "grow", text: "tw" });

  left.abort();
  expect(await news.next()).toMatchObject({ done: true });
});
