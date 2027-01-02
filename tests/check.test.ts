import { afterEach, expect, test } from "vite-plus/test";

import type { Said } from "@/thread/said";
import type { Body } from "@/thread/shapes";

import { type Cut, makeWorld } from "./world";

// The check of a task: a command that the host runs before the work and after it. Here, "2 runs" passes
// when the agent had two of them.

const closers: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

const begin = async (options: Parameters<typeof makeWorld>[0] = {}) => {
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
  return {
    world,
    state,
    send: (thread: string, id: string, text: string, check?: string, how?: "now") =>
      insist(({ scope, core }) =>
        scope.run(core.send, {
          input: { thread, id, by: "ann", text, check, how },
        }),
      ),
    tell: (thread: string, said: Said) =>
      insist(({ scope, core }) => scope.run(core.tell, { input: { thread, said } })),
    bodies: async (thread: string): Promise<Body[]> =>
      (
        await insist(({ scope, core }) => scope.run(core.read, { input: { thread, after: 0 } }))
      ).map(({ body }) => body),
    /** Until nothing moves without a person. */
    rest: () =>
      world.until(async () => {
        const all = await Promise.all([...world.yard.threads.keys()].map(state));
        return all.every((thread) => {
          if (!thread || thread.lease.host !== undefined) return false;
          return (
            thread.question !== undefined ||
            (!thread.turn && !thread.waiting.length && !thread.groups)
          );
        });
      }),
  };
};

const checks = (bodies: Body[]) =>
  bodies.flatMap((body) =>
    body.kind === "checked" ? [`${body.when} ${body.passed ? "passes" : "fails"}`] : [],
  );

const ends = (bodies: Body[]) =>
  bodies.flatMap((body) => (body.kind === "close" ? [`${body.task} ${body.end}`] : []));

test("the agent goes on until the check passes, and only then the task is done", async () => {
  const { send, rest, bodies, state } = await begin();
  await send("a", "a1", "say one", "2 runs");
  await send("a", "a2", "say two");
  expect(await rest()).toBe(true);

  const all = await bodies("a");
  expect(checks(all)).toEqual(["before fails", "after fails", "after passes"]);
  expect(ends(all)).toEqual(["a1 done", "a2 done"]);
  // The words before a check that fails are not lost, and what the check wrote is there.
  expect(all).toContainEqual({ kind: "text", text: "Done." });
  expect(all).toContainEqual(
    expect.objectContaining({ kind: "checked", run: "2 runs", text: "1 runs" }),
  );
  expect((await state("a"))?.question).toBeUndefined();
});

test("nobody works when the check passes already: it shows nothing", async () => {
  const { send, rest, bodies } = await begin();
  await send("a", "a1", "say one", "0 runs");
  await send("a", "a2", "say two");
  expect(await rest()).toBe(true);

  const all = await bodies("a");
  expect(ends(all)).toEqual(["a1 skipped", "a2 done"]);
  expect(all).toContainEqual(
    expect.objectContaining({ kind: "close", text: expect.stringContaining("passes already") }),
  );
  // Only the second task had an agent.
  expect(all.filter((body) => body.kind === "run")).toHaveLength(1);
});

test("a check that fails too often is a question for you", async () => {
  const { send, rest, bodies, state, tell } = await begin();
  await send("a", "a1", "say one", "7 runs");
  expect(await rest()).toBe(true);
  const question = (await state("a"))?.question;
  expect(question).toMatchObject({
    about: "tries",
    ask: "The agent says that it is done, and its check still fails: 7 runs",
  });
  expect(checks(await bodies("a"))).toHaveLength(6);

  await tell("a", { kind: "answer", question: question?.id ?? "", value: "try again", by: "ann" });
  expect(await rest()).toBe(true);
  expect(checks(await bodies("a")).at(-1)).toBe("after passes");
  expect(ends(await bodies("a"))).toEqual(["a1 done"]);
});

test("work that it gives away counts too: the check runs when the results are in", async () => {
  const { send, rest, bodies } = await begin();
  await send("a", "a1", "give say two | say three", "2 runs");
  expect(await rest()).toBe(true);

  // The turn that gave the work away ends with no check. The results have a run of their own.
  const all = await bodies("a");
  expect(checks(all)).toEqual(["before fails", "after passes"]);
  expect(ends(all)).toHaveLength(2);
  const at = (kind: string) => all.findLastIndex((body) => body.kind === kind);
  expect(at("checked")).toBeGreaterThan(at("back"));
});

test("a task with a check needs words, and a turn of its own", async () => {
  const { send, world } = await begin();
  const { scope, core } = world.at();
  expect(await send("a", "a1", "say one", "1 runs", "now")).toMatchObject({
    kind: "no",
    why: expect.stringContaining("its own turn"),
  });
  const take = { thread: "a", id: "a1", by: "ann", take: "b", check: "1 runs" };
  expect(await scope.run(core.send, { input: take })).toMatchObject({ why: "A task needs words." });
});

test(
  "a cut at any point: the task is done once, and never with no check that passed",
  { timeout: 60_000 },
  async () => {
    const story = async (cut?: (call: number) => Cut | undefined) => {
      const { send, rest, bodies, world } = await begin({ cut });
      await send("a", "a1", "say one", "1 runs");
      expect(await rest()).toBe(true);

      const all = await bodies("a");
      expect(ends(all)).toEqual(["a1 done"]);
      const last = all.findLast((body) => body.kind === "checked");
      expect(last).toMatchObject({ when: "after", passed: true });
      return world.calls();
    };
    const calls = await story();
    for (const how of ["before", "after", "dies"] as const) {
      for (let at = 1; at <= calls; at += 1) {
        await story((n) => (n === at ? how : undefined));
        for (const close of closers.splice(0)) await close();
      }
    }
  },
);
