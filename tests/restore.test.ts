import { mkdtemp, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { makeTestClock } from "@tinkered/core/testing";
import { afterEach, describe, expect, test } from "vite-plus/test";

import { acts } from "@/restore/acts";
import { lastRestore } from "@/restore/last";
import { shelf } from "@/stores/shelf";
import { LEASE } from "@/thread/numbers";

import { makePapers, makeWorld } from "./world";

// A backup comes back: the threads are as they were then, and the world outside is not.

const closers: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

const open = async (options: Parameters<typeof makeWorld>[0] = {}) => {
  const world = await makeWorld(options);
  closers.push(world.close);

  const run = {
    send: (thread: string, id: string, text: string, on?: string) => {
      const { scope, core } = world.at();
      return scope.run(core.send, {
        input: { thread, id, by: "ann", text, on },
      });
    },
    state: (thread: string) => {
      const { scope, core } = world.at();
      return scope.run(core.state, { input: { thread } });
    },
    why: async (thread: string) => {
      const { scope, core } = world.at();
      return (await scope.run(core.why, { input: { thread } }))?.reason;
    },
    answer: (thread: string, question: string, value: string) => {
      const { scope, core } = world.at();
      const said = { kind: "answer", question, value, by: "ann" } as const;
      return scope.run(core.tell, { input: { thread, said } });
    },
    kinds: async (thread: string) => {
      const { scope, core } = world.at();
      const lines = await scope.run(core.read, { input: { thread, after: 0 } });
      return lines.map(({ body }) => body.kind);
    },
  };
  const rests = (thread: string) => async () => {
    const state = await run.state(thread);
    return state !== undefined && !state.turn && !state.waiting.length;
  };
  const asks = (thread: string) => async () => (await run.state(thread))?.question !== undefined;
  return { world, ...run, rests, asks };
};

test("a push from after the backup does not go out again before you say so", async () => {
  const { world, send, state, answer, kinds, rests, asks } = await open();
  await send("shop", "one", "say hi");
  await world.until(rests("shop"));
  const had = world.backup();

  await send("shop", "two", "push a; push b");
  await world.until(rests("shop"));
  expect(world.pushed).toEqual(["a", "b"]);

  const said = await world.restoreTo(had);
  expect(said).toMatchObject({ asks: ["shop"], gone: [], above: 1_000_000 });
  await world.until(asks("shop"));
  const question = (await state("shop"))?.question;
  expect(question).toMatchObject({
    about: "happened",
    ask: 'This thread is from a backup. After that backup, "push b" went out. Did it happen? Before it came "push a". Look at these too.',
    choices: ["it happened", "it did not happen"],
  });
  expect((await kinds("shop")).slice(-3)).toEqual(["wanted", "wanted", "question"]);

  await answer("shop", question?.id ?? "", "it happened");
  await send("shop", "three", "say hi");
  await world.until(rests("shop"));
  expect(world.pushed).toEqual(["a", "b"]);
  expect((await kinds("shop")).filter((kind) => kind === "outcome")).toHaveLength(1);
  // It asked about them, so a second restore does not.
  expect(await world.restoreTo(world.backup())).toMatchObject({ asks: [], above: 2_000_000 });
});

test("a push that the backup knows is no question", async () => {
  const { world, send, rests } = await open();
  await send("shop", "one", "push a");
  await world.until(rests("shop"));

  const said = await world.restoreTo(world.backup());
  expect(said).toMatchObject({ asks: [], gone: [] });
  expect(said.newest).toBeGreaterThan(0);
  expect(world.notes.size).toBe(1);
});

test("a thread that the backup does not have cannot ask, so you hear its calls", async () => {
  const { world, send, state, rests } = await open();
  const had = world.backup();
  await send("late", "one", "push a");
  await world.until(rests("late"));

  const said = await world.restoreTo(had);
  expect(said).toMatchObject({ asks: [], gone: [{ thread: "late", call: "push a" }] });
  expect(said.newest).toBeUndefined();
  expect(await state("late")).toBeUndefined();
});

test("the work that waited goes on, and only when no old agent can work", async () => {
  const { world, send, why, rests } = await open({ machines: ["box", "desk"] });
  await send("shop", "one", "wait 600s; say hi", "desk");
  await world.until(async () => world.mostAgents() === 1);
  const had = world.backup();
  await send("next", "two", "say hi");
  await world.until(rests("next"));

  // An agent on "desk" can still work then. Nobody told it.
  await world.restoreTo(had);
  const back = world.now();
  await world.settle();
  expect(await why("shop")).toMatchObject({ kind: expect.stringMatching(/until|runs/) });
  await send("new", "three", "say hi");
  await world.settle();
  expect(await why("new")).toMatchObject({ kind: "until", until: back + LEASE });

  expect(await world.until(rests("new"))).toBe(true);
  expect(world.now()).toBeGreaterThanOrEqual(back + LEASE);
  expect(await world.until(rests("shop"))).toBe(true);
  expect(world.mostAgents()).toBe(1);
});

describe("every one signs in again", () => {
  test("phones, links and machines are out, and a server keeps its place", async () => {
    const { world } = await open();
    world.papers.set("phones", JSON.stringify([{ id: "1", name: "phone", at: 1, hash: "x" }]));
    world.papers.set(
      "hosts",
      JSON.stringify([
        { name: "desk", at: 1, hash: "x" },
        { name: "two", at: 1, hash: "y", folder: "f" },
      ]),
    );

    await world.restoreTo(world.backup());
    expect(world.papers.get("phones")).toBe("[]");
    expect(world.papers.get("links")).toBe("[]");
    expect(world.papers.get("codes")).toBe("[]");
    expect(JSON.parse(world.papers.get("hosts") ?? "")).toEqual([
      { name: "two", at: 1, hash: "y", folder: "f" },
    ]);
  });
});

test("a server knows at its start how long an old agent can still work", async () => {
  const papers = makePapers();
  const last = lastRestore({ book: papers.book });
  const capsules = [exits({ file: process.env.TINKER_EXITS }), last];
  const scope = await createScope({ capsules }).ready;
  closers.push(() => scope.close());
  expect(await scope.run(last.since)).toEqual({ until: 0, above: 0 });

  const paper = { at: 1_798_800_000_000, above: 1_000_000, asks: [], gone: [] };
  papers.all.set("restored", JSON.stringify(paper));
  expect(await scope.run(last.since)).toEqual({ until: paper.at + LEASE, above: 1_000_000 });
});

test("the note of a call stays for a month", async () => {
  const dir = await mkdtemp(join(tmpdir(), "turnyard-acts-"));
  const clock = makeTestClock({ now: 1_798_800_000_000 });
  const start = async () => {
    const files = shelf({ dir });
    const own = acts({ objects: files.objects, temp: join(dir, "temp") });
    const capsules = [exits({ file: process.env.TINKER_EXITS }), files, own];
    const scope = await createScope({ clock, capsules }).ready;
    return { scope, own };
  };

  const { scope, own } = await start();
  const effect = { id: "e4", name: "push", input: "main", until: 1_798_800_060_000 };
  const other = { ...effect, id: "e9", until: effect.until - 1000 };
  await scope.run(own.note, { input: { thread: "a", effect } });
  await scope.run(own.note, { input: { thread: "b", effect: other } });
  const all = await scope.run(own.all);
  expect(all).toMatchObject([
    { thread: "b", effect: other },
    { thread: "a", effect },
  ]);
  await scope.run(own.drop, { input: { name: all[0]?.name ?? "" } });
  expect(await scope.run(own.all)).toHaveLength(1);
  await scope.run(own.sweep);
  expect(await readdir(join(dir, "acts"))).toHaveLength(1);
  await scope.close();

  clock.setTime(1_798_800_000_000 + 31 * 24 * 3_600_000);
  await (await start()).scope.close();
  expect(await readdir(join(dir, "acts"))).toEqual([]);
});
