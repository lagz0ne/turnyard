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
      insist(({ scope, core }) => scope.run(core.send, { input: { thread, id, by: "ann", text } })),
    answer: async (thread: string, value: string) => {
      const question = (await state(thread))?.question?.id ?? "";
      return tell(thread, { kind: "answer", question, value, by: "ann" });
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
        { id: "a.1", agent: "script", role: "agent", text: "say two" },
        { id: "a.2", agent: "script", role: "agent", text: "say three" },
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
    parent: { thread: "a", save: "a1" },
    orders: [
      { thread: "a", depth: 1, save: "a1", told: true, end: { how: "done", text: "Done." } },
    ],
  });
  expect((await state("a.1"))?.saved).toContain("a1+");
  expect((await state("a"))?.groups).toBeUndefined();
  expect((await rows()).map(({ id, state }) => `${id} ${state}`).toSorted()).toEqual([
    "a rests",
    "a.1 rests",
    "a.2 rests",
  ]);
});

test("a thread hears that the agent of another one wrote its task", async () => {
  const { send, rest, bodies } = await family();
  await send("a", "a1", "give say two");
  expect(await rest()).toBe(true);

  const [first] = (await bodies("a.1")).filter((body) => body.kind === "task");
  expect(first?.task).toMatchObject({ by: "a", other: true });
});

test("a thread that everybody can read stays away from the old ones", async () => {
  const { world, send, rest, state, bodies } = await family();
  const { scope, core } = world.at();
  const input = { thread: "a", id: "a1", by: "ann", outside: true };
  await send("b", "b1", "say one");
  await scope.run(core.send, { input: { ...input, text: "give @b say two" } });
  expect(await rest()).toBe(true);
  expect(closes(await bodies("b"))).toEqual(["b1 done"]);
  expect(JSON.stringify(await bodies("a"))).toContain("it gives work only to new ones");

  // It stays so, and a thread that it starts is the same.
  await send("a", "a2", "give say three");
  expect(await rest()).toBe(true);
  expect(await state("a")).toMatchObject({ outside: true });
  expect(await state("a.1")).toMatchObject({ outside: true });

  // And no other agent gives it work: everybody would read it.
  await send("b", "b2", "give @a say four");
  expect(await rest()).toBe(true);
  expect(JSON.stringify(await bodies("b"))).toContain("so no agent gives it work");
});

test("you say yes once for all of them, or no", async () => {
  const { send, rest, state, answer, bodies, rows } = await family({ rule: "ask" });
  await send("a", "a1", "give say two | say three");
  expect(await rest()).toBe(true);
  expect((await state("a"))?.question).toMatchObject({
    about: "may",
    ask: "May it give work to 2 threads?\n\n1. new agent, script: say two\n\n2. new agent, script: say three",
  });
  expect(await rows()).toHaveLength(1);

  await answer("a", "yes");
  expect(await rest()).toBe(true);
  expect(await rows()).toHaveLength(3);

  await send("a", "a2", "give say four");
  expect(await rest()).toBe(true);
  expect((await state("a"))?.question?.ask).toBe(
    "May it give work to a thread?\n\n1. new agent, script: say four",
  );
  await answer("a", "no");
  expect(await rest()).toBe(true);
  expect(await rows()).toHaveLength(3);
  expect((await bodies("a")).filter((body) => body.kind === "shared")).toHaveLength(1);
});

test("a preset can permit none, and its numbers are the limits", async () => {
  const no = await family({ rule: "no" });
  await no.send("a", "a1", "give say two");
  expect(await no.rest()).toBe(true);
  expect(await no.bodies("a")).toContainEqual(
    expect.objectContaining({ end: "refused", text: expect.stringContaining("Your preset") }),
  );

  const { send, rest, bodies, rows } = await family();
  const nine = Array.from({ length: 9 }, () => "say x").join(" | ");
  await send("a", "a1", `give ${nine}`);
  await send("b", "b1", "give give give give say deep");
  expect(await rest()).toBe(true);
  expect(await bodies("a")).toContainEqual(
    expect.objectContaining({ end: "refused", text: expect.stringContaining("maxParallel: 8") }),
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
    expect.objectContaining({ end: "refused", text: expect.stringContaining("maxDepth: 3") }),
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
    expect((await all.state(id))?.orders?.[0]?.end, id).toMatchObject({ how: "stopped" });
  }
  // You stopped them, so nothing comes back to the agent.
  expect(results(await all.bodies("a"))).toEqual([]);
});

test("a thread that is there already gets work, from two others", async () => {
  const { send, rest, state, bodies, rows } = await family();
  await send("c", "c1", "say here");
  expect(await rest()).toBe(true);
  const before = (await state("c"))?.saved;

  await send("a", "a1", "give @c wait 2s");
  await send("b", "b1", "give @c say for b | say new");
  await send("c", "c2", "say mine");
  expect(await rest()).toBe(true);

  expect((await rows()).map(({ id }) => id).toSorted()).toEqual(["a", "b", "b.1", "c"]);
  expect(closes(await bodies("c"))).toHaveLength(4);
  const [fromA, ...more] = results(await bodies("a"));
  expect(more).toEqual([]);
  expect(fromA?.results).toEqual(["c"]);
  // Only what changed since the work came.
  expect(fromA?.text).toContain(`git diff --binary ${before} `);
  expect(results(await bodies("b"))).toMatchObject([{ results: ["c", "b.1"] }]);
  const tasks = (await bodies("c")).flatMap((body) => (body.kind === "task" ? [body.task] : []));
  expect(
    tasks
      .filter(({ other }) => other)
      .map(({ by }) => by)
      .toSorted(),
  ).toEqual(["a", "b"]);
});

test("a stop takes back only its own work", async () => {
  const { world, send, rest, state, tell, runs, bodies } = await family();
  await send("c", "c1", "say here");
  expect(await rest()).toBe(true);
  await send("a", "a1", "give @c wait 600s");
  expect(await runs("c")).toBe(true);
  await send("c", "c2", "say mine");
  await send("b", "b1", "give @c say for b");
  await world.settle();
  await tell("a", { kind: "stop", all: true });
  expect(await rest()).toBe(true);

  const said = closes(await bodies("c")).map((one) => one.split(" ").at(-1));
  expect(said).toEqual(["done", "stopped", "done", "done"]);
  expect(results(await bodies("b"))).toHaveLength(1);
  expect(results(await bodies("a"))).toEqual([]);

  // Your own stop of that thread counts more than new work for it.
  await send("c", "c3", "wait 600s");
  expect(await runs("c")).toBe(true);
  await send("c", "c4", "say later");
  await tell("c", { kind: "stop" });
  await send("b", "b2", "give @c say again");
  await world.settle();
  expect((await state("c"))?.paused).toBe(true);
  expect((await state("c"))?.turn).toBeUndefined();
  await tell("c", { kind: "go" });
  expect(await rest()).toBe(true);
  expect(results(await bodies("b"))).toHaveLength(2);
});

test("work that no thread can get", async () => {
  const { send, rest, bodies } = await family();
  const refused = async (id: string) =>
    (await bodies(id)).flatMap((body) =>
      body.kind === "outcome" && body.end === "refused" ? [body.text] : [],
    );

  await send("b", "b1", "say here");
  expect(await rest()).toBe(true);
  await send("a", "a1", "give @a say me; give @b say one | @b say two; give @none say x");
  expect(await rest()).toBe(true);
  expect(await refused("a")).toEqual([
    "This is your own thread.",
    "Give a thread one task at a time.",
    'There is no thread "none" in this project.',
  ]);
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
  const ways = {
    new: { names: ["a.1", "a.2"], before: [], script: "give say two | wait 5s", had: 0 },
    old: { names: ["b", "c"], before: ["b", "c"], script: "give @b say two | @c wait 5s", had: 1 },
  } as const;

  const story = async (
    stop: boolean,
    way: keyof typeof ways,
    cut?: (call: number) => Cut | undefined,
  ) => {
    const { world, send, rest, runs, tell, bodies, rows } = await family({ cut });

    const { names, before, script, had } = ways[way];
    for (const id of before) await send(id, `${id}1`, "say here");
    await rest();
    await send("a", "a1", script);
    if (stop) {
      await runs(names[1]);
      await tell("a", { kind: "stop", all: true });
      await world.settle();
      await tell("a", { kind: "go" });
    }

    const rested = await rest();
    const ids = (await rows()).map(({ id }) => id).toSorted();
    const all = await bodies("a");
    const children: number[] = [];
    for (const id of names) children.push(closes(await bodies(id)).length - had);
    return { rested, ids, children, calls: world.calls(), back: results(all).length, all };
  };

  test.each(["before", "after", "dies"] as const)("%s", { timeout: 120_000 }, async (cut) => {
    for (const [stop, way] of [
      [false, "new"],
      [true, "new"],
      [false, "old"],
      [true, "old"],
    ] as const) {
      const { calls } = await story(stop, way);

      for (let at = 1; at <= calls; at += 1) {
        const got = await story(stop, way, (call) => (call === at ? cut : undefined));
        expect(got, `${cut} at ${at}, ${way}`).toMatchObject({
          rested: true,
          ids: ["a", ...ways[way].names],
          children: [1, 1],
          back: stop ? 0 : 1,
        });
      }

      for (const close of closers.splice(0)) await close();
    }
  });
});
