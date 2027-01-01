import { afterEach, describe, expect, test } from "vite-plus/test";

import type { Said } from "@/thread/said";
import type { Body } from "@/thread/shapes";

import { type Cut, makeWorld } from "./world";

// A thread gives work to other threads: what starts, what comes back, and what a stop does.

const closers: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

const family = async (options: Parameters<typeof makeWorld>[0] = {}) => {
  const world = await makeWorld({ files: true, places: 3, ...options });
  closers.push(world.close);

  /** A surface says a thing again until it has an answer. */
  const insist = async <T>(say: (at: ReturnType<typeof world.at>) => Promise<T>): Promise<T> => {
    for (let tries = 0; ; tries += 1) {
      try {
        return await say(world.at());
      } catch (error) {
        if (tries > 9) throw error;
        await world.settle();
      }
    }
  };
  const state = (thread: string) =>
    insist(({ scope, core }) => scope.run(core.state, { input: { thread } }));
  const tell = (thread: string, said: Said) =>
    insist(({ scope, core }) => scope.run(core.tell, { input: { thread, said } }));
  const rows = () => insist(({ scope, core }) => scope.run(core.find, { input: {} }));
  return {
    world,
    state,
    tell,
    rows,
    send: (thread: string, id: string, text: string) =>
      insist(({ scope, core }) =>
        scope.run(core.send, { input: { thread, id, by: "duke", text } }),
      ),
    answer: async (thread: string, value: string) => {
      const question = (await state(thread))?.question?.id ?? "";
      return tell(thread, { kind: "answer", question, value, by: "duke" });
    },
    bodies: async (thread: string): Promise<Body[]> =>
      (
        await insist(({ scope, core }) => scope.run(core.read, { input: { thread, after: 0 } }))
      ).map(({ body }) => body),
    /** Goes on until each thread rests, or needs a person. */
    rest: () =>
      world.until(async () => {
        const all = await Promise.all([...world.yard.threads.keys()].map(state));
        return all.every((thread) => {
          if (!thread || thread.lease.host !== undefined) return false;
          const over = !thread.turn && !thread.waiting.length && !thread.groups;
          return thread.question !== undefined || over;
        });
      }),
    runs: (thread: string) =>
      world.until(async () =>
        (await rows()).some((row) => row.id === thread && row.state === "runs"),
      ),
  };
};

const closes = (bodies: Body[]) =>
  bodies.flatMap((body) => (body.kind === "close" ? [`${body.task} ${body.end}`] : []));

const results = (bodies: Body[]) =>
  bodies.flatMap((body) => (body.kind === "task" && body.task.results ? [body.task] : []));

test("two threads work at the same time, and one task brings both results", async () => {
  const { send, rest, state, bodies, rows } = await family();
  await send("a", "a1", "say one; give say two | say three");
  expect(await rest()).toBe(true);

  const all = await bodies("a");
  expect(all.filter((body) => body.kind === "shared")).toEqual([
    {
      kind: "shared",
      threads: [
        { id: "a.1", agent: "script", text: "say two" },
        { id: "a.2", agent: "script", text: "say three" },
      ],
    },
  ]);
  const [task, ...more] = results(all);
  expect(more).toEqual([]);
  expect(task).toMatchObject({ by: "turnyard", results: ["a.1", "a.2"] });
  expect(task?.text).toContain("## a.1: done");
  expect(task?.text).toContain("| git apply");
  expect(closes(all)).toEqual(["a1 done", `${task?.id} done`]);

  // Each child starts from the files that its parent had.
  expect(await state("a.1")).toMatchObject({
    parent: { thread: "a", depth: 1, save: "a1", end: { how: "done", text: "Done." } },
  });
  expect((await state("a.1"))?.saved).toContain("a1+");
  expect((await state("a"))?.groups).toBeUndefined();
  expect((await rows()).map(({ id, state }) => `${id} ${state}`).toSorted()).toEqual([
    "a rests",
    "a.1 rests",
    "a.2 rests",
  ]);
});

test("you say yes once for all of them, or no", async () => {
  const { send, rest, state, answer, bodies, rows } = await family({ rule: "ask" });
  await send("a", "a1", "give say two | say three");
  expect(await rest()).toBe(true);
  expect((await state("a"))?.question).toMatchObject({
    about: "may",
    ask: "May it start 2 threads?\n\n1. script: say two\n\n2. script: say three",
  });
  expect(await rows()).toHaveLength(1);

  await answer("a", "yes");
  expect(await rest()).toBe(true);
  expect(await rows()).toHaveLength(3);

  await send("a", "a2", "give say four");
  expect(await rest()).toBe(true);
  expect((await state("a"))?.question?.ask).toBe("May it start a thread?\n\n1. script: say four");
  await answer("a", "no");
  expect(await rest()).toBe(true);
  expect(await rows()).toHaveLength(3);
  expect((await bodies("a")).filter((body) => body.kind === "shared")).toHaveLength(1);
});

test("a project can start none, and there are limits", async () => {
  const no = await family({ rule: "no" });
  await no.send("a", "a1", "give say two");
  expect(await no.rest()).toBe(true);
  expect(await no.bodies("a")).toContainEqual(
    expect.objectContaining({ end: "refused", text: "This project starts no threads." }),
  );

  const { send, rest, bodies, rows } = await family();
  const nine = Array.from({ length: 9 }, () => "say x").join(" | ");
  await send("a", "a1", `give ${nine}`);
  await send("b", "b1", "give give give give say deep");
  expect(await rest()).toBe(true);
  expect(await bodies("a")).toContainEqual(
    expect.objectContaining({ end: "refused", text: expect.stringContaining("At most 8") }),
  );
  // The last one does it itself.
  expect((await rows()).map(({ id }) => id).toSorted()).toEqual([
    "a",
    "b",
    "b.1",
    "b.1.1",
    "b.1.1.1",
  ]);
  expect(await bodies("b.1.1.1")).toContainEqual(
    expect.objectContaining({ end: "refused", text: expect.stringContaining("3 deep") }),
  );
  // Each one is done for its parent only after its own results.
  for (const id of ["b", "b.1", "b.1.1"]) expect(results(await bodies(id))).toHaveLength(1);
});

test("a stop is for one thread, or for its threads too", async () => {
  const one = await family();
  await one.send("a", "a1", "give wait 600s; wait 900s");
  expect(await one.runs("a.1")).toBe(true);
  await one.tell("a", { kind: "stop" });
  await one.world.settle();
  expect(closes(await one.bodies("a"))).toEqual(["a1 stopped"]);
  expect(closes(await one.bodies("a.1"))).toEqual([]);

  const all = await family();
  await all.send("a", "a1", "give wait 600s | give wait 700s; wait 900s");
  expect(await all.runs("a.2.1")).toBe(true);
  await all.tell("a", { kind: "stop", all: true });
  expect(await all.rest()).toBe(true);
  for (const id of ["a.1", "a.2", "a.2.1"]) {
    expect((await all.state(id))?.parent?.end, id).toMatchObject({ how: "stopped" });
  }
  // You stopped them, so nothing comes back to the agent.
  expect(results(await all.bodies("a"))).toEqual([]);
});

test("someone else has a thread with that name", async () => {
  const { send, rest, bodies } = await family();
  await send("a.1", "x", "say mine");
  await send("a", "a1", "give say two");
  expect(await rest()).toBe(true);

  expect(results(await bodies("a"))).toMatchObject([
    { text: expect.stringContaining("## a.1: failed") },
  ]);
  expect(closes(await bodies("a.1"))).toEqual(["x done"]);
});

describe("a cut at each call: each thread starts once, and comes back once", () => {
  const story = async (stop: boolean, cut?: (call: number) => Cut | undefined) => {
    const { world, send, rest, runs, tell, bodies, rows } = await family({ cut });

    await send("a", "a1", "give say two | wait 5s");
    if (stop) {
      await runs("a.2");
      await tell("a", { kind: "stop", all: true });
      await world.settle();
      await tell("a", { kind: "go" });
    }

    const rested = await rest();
    const ids = (await rows()).map(({ id }) => id).toSorted();
    const all = await bodies("a");
    const children = [closes(await bodies("a.1")).length, closes(await bodies("a.2")).length];
    return { rested, ids, children, calls: world.calls(), back: results(all).length, all };
  };

  test.each(["before", "after", "dies"] as const)("%s", { timeout: 120_000 }, async (cut) => {
    for (const stop of [false, true]) {
      const { calls } = await story(stop);

      for (let at = 1; at <= calls; at += 1) {
        const got = await story(stop, (call) => (call === at ? cut : undefined));
        expect(got, `${cut} at ${at}`).toMatchObject({
          rested: true,
          ids: ["a", "a.1", "a.2"],
          children: [1, 1],
          back: stop ? 0 : 1,
        });
      }

      for (const close of closers.splice(0)) await close();
    }
  });
});
