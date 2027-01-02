import { afterEach, expect, test } from "vite-plus/test";

import type { Said } from "@/thread/said";
import type { Body } from "@/thread/shapes";

import { type Cut, makeWorld } from "./world";

// What a preset permits an agent, and where it stops: each right and each number, with real threads.

const closers: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

type Numbers = {
  approval?: string;
  maxParallel?: number;
  maxTotal?: number;
  threads?: string;
  timeout?: string;
};

/** A lead that reads, and a worker that writes and can write back. */
const teamOf = (more: Numbers = {}) => {
  const { approval = "none", maxParallel = 2, maxTotal = 9 } = more;
  const { threads = "new, own", timeout = "none" } = more;
  return `name: team
start: lead
maxTries: 2
maxDepth: 2
roles:
  lead:
    agent: script
    files: read
    checkBefore: fails
    skills: [any]
    maxContext: none
    handoff: { limit: 40000, maxTotal: 10 }
    tools: [ask, list, read, take]
    delegate:
      worker:
        threads: [${threads}]
        delivery: [queued, immediate]
        approval: ${approval}
        maxParallel: ${maxParallel}
        maxTotal: ${maxTotal}
        timeout: ${timeout}
    instructions: Lead.
  worker:
    agent: script
    files: write
    checkBefore: fails
    skills: [any]
    maxContext: none
    handoff: { limit: 40000, maxTotal: 10 }
    tools: [read, push]
    delegate:
      lead:
        threads: [giver]
        delivery: [queued, immediate]
        approval: none
        maxParallel: 1
        maxTotal: 5
        timeout: none
    instructions: Work.
`;
};

const makeTeam = async (more: Numbers = {}, cut?: (call: number) => Cut | undefined) => {
  const world = await makeWorld({ files: true, places: 4, preset: teamOf(more), cut });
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
  const bodies = async (thread: string): Promise<Body[]> =>
    (await insist(({ scope, core }) => scope.run(core.read, { input: { thread, after: 0 } }))).map(
      ({ body }) => body,
    );
  return {
    world,
    state,
    bodies,
    send: (thread: string, id: string, text: string, role?: string) =>
      insist(({ scope, core }) =>
        scope.run(core.send, { input: { thread, id, by: "ann", text, role } }),
      ),
    tell: (thread: string, said: Said) =>
      insist(({ scope, core }) => scope.run(core.tell, { input: { thread, said } })),
    /** What it was refused. */
    refused: async (thread: string) =>
      (await bodies(thread)).flatMap((body) =>
        body.kind === "outcome" && body.end === "refused" ? [body.text] : [],
      ),
    tasks: async (thread: string) =>
      (await bodies(thread)).flatMap((body) => (body.kind === "task" ? [body.task] : [])),
    closes: async (thread: string) =>
      (await bodies(thread)).flatMap((body) => (body.kind === "close" ? [body.end] : [])),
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
    does: (thread: string, name: string) =>
      world.until(async () =>
        (await bodies(thread)).some((body) => body.kind === "text" && body.text === name),
      ),
  };
};

test("a new thread has the role and the agent that the preset names", async () => {
  const { send, rest, state } = await makeTeam();
  await send("a", "a1", "give say one");
  expect(await rest()).toBe(true);
  expect(await state("a")).toMatchObject({ role: { preset: "team", name: "lead" } });
  expect(await state("a.1")).toMatchObject({
    role: { preset: "team", version: 1, name: "worker", maxTries: 2 },
  });
});

test("a thread ends when its project moves to another preset", async () => {
  const { world, send, rest, refused, state } = await makeTeam();
  await send("a", "a1", "give say one");
  expect(await rest()).toBe(true);

  const { scope, kinds } = world.at();
  const text = teamOf({}).replace("maxTries: 2", "maxTries: 3");
  await scope.run(kinds.save, { input: { text, by: "ann" } });
  const move = { project: "home", preset: "team", from: "team@1", by: "ann" };
  expect(await scope.run(kinds.migrate, { input: move })).toMatchObject({ kind: "done" });

  expect(await send("a", "a2", "say more")).toMatchObject({
    kind: "no",
    why: expect.stringMatching(/^"a" ended when "home" moved to team@2\. Start a new thread/),
  });
  // The same message again is not a new one.
  expect(await send("a", "a1", "give say one")).toMatchObject({ kind: "same" });

  await send("b", "b1", "give @a.1 say two; give say three");
  expect(await rest()).toBe(true);
  expect(await refused("b")).toEqual(['"a.1" ended, because the project moved to another preset.']);
  expect(await state("b.1")).toMatchObject({ role: { version: 2, epoch: 1, maxTries: 3 } });
  expect((await state("a.1"))?.waiting).toEqual([]);
});

test("maxTotal counts all messages to a role, until a person writes again", async () => {
  const { send, rest, refused, state } = await makeTeam({ maxTotal: 2 });
  await send("a", "a1", "give say one; wait 9s; give say two; wait 9s; give say three");
  expect(await rest()).toBe(true);
  expect(await refused("a")).toEqual([
    'For "worker", your preset has maxTotal: 2, and you gave 2 since the last message of a person. Say how far you are, and end your turn.',
  ]);

  await send("a", "a2", "give say four");
  expect(await rest()).toBe(true);
  expect(await refused("a")).toHaveLength(1);
  expect((await state("a"))?.given).toEqual({ worker: 1 });
  expect(await state("a.3")).toMatchObject({ title: "say four" });
});

test("maxTotal starts again with a message of a person that came through another thread", async () => {
  const { send, rest, refused, state } = await makeTeam({ maxTotal: 9 });
  await send("a", "a0", "give say one");
  expect(await rest()).toBe(true);

  // Each time, the worker writes back to the lead. Its own limit is 5.
  for (const n of [1, 2, 3, 4, 5, 6, 7]) {
    await send("a", `a${n}`, "give @a.1 give @a say q");
    expect(await rest()).toBe(true);
  }
  expect(await refused("a.1")).toEqual([]);
  expect((await state("a.1"))?.given).toEqual({ lead: 1 });
});

test("words that go round after one message of a person come to an end", async () => {
  const { send, rest, refused } = await makeTeam({ maxTotal: 2 });
  await send("a", "a1", "give say one");
  expect(await rest()).toBe(true);

  await send("a", "a2", `${"give @a.1 give @a ".repeat(4)}say end`);
  expect(await rest()).toBe(true);
  expect(await refused("a")).toHaveLength(1);
});

test("maxParallel counts what is open, and a correction opens nothing", async () => {
  const { send, rest, refused, does, closes, tasks } = await makeTeam({ maxParallel: 1 });
  await send("a", "a1", "give say on; give say two");
  expect(await rest()).toBe(true);
  expect(await refused("a")).toEqual([
    'For "worker", your preset has maxParallel: 1, and 1 are open.',
  ]);

  // The worker is at its task, and the lead writes into it.
  await send("a", "a2", "give @a.1 wait 60s; wait 9s; give !@a.1 say corrected");
  await send("a.1", "x1", "say mine");
  expect(await rest()).toBe(true);
  expect(await refused("a")).toHaveLength(1);
  expect(await does("a.1", "corrected")).toBe(true);
  expect((await tasks("a")).filter(({ results }) => results)).toHaveLength(2);
  expect(new Set(await closes("a.1"))).toEqual(new Set(["done"]));
});

test("immediate words go into the task that runs, and one result comes back", async () => {
  const { send, rest, tasks, closes, bodies, state } = await makeTeam({ maxParallel: 1 });
  await send("a", "a1", "give wait 60s; wait 20s; give !@a.1 say corrected; say Given");
  expect(await rest()).toBe(true);

  // One turn of the worker has both, and the lead hears of it once.
  expect(await tasks("a.1")).toMatchObject([
    { text: "wait 60s", how: "next", by: "a", other: true },
    { text: "say corrected", how: "now", by: "a", other: true },
  ]);
  expect(await closes("a.1")).toEqual(["done"]);
  expect((await tasks("a")).filter(({ results }) => results)).toHaveLength(1);
  expect((await bodies("a")).filter((body) => body.kind === "back")).toMatchObject([
    { end: { how: "taken" } },
    { end: { how: "done" } },
  ]);
  expect((await state("a"))?.groups).toBeUndefined();
});

test("immediate words for a thread that does not work are its next task", async () => {
  const { send, rest, tasks, closes } = await makeTeam();
  await send("a", "a1", "give say one");
  expect(await rest()).toBe(true);

  await send("a", "a2", "give !@a.1 say two");
  expect(await rest()).toBe(true);
  expect(await closes("a.1")).toEqual(["done", "done"]);
  expect((await tasks("a")).filter(({ results }) => results)).toHaveLength(2);
});

test("a worker writes to the thread that gave it the task, and to no other one", async () => {
  const { send, rest, refused, closes } = await makeTeam();
  await send("b", "b1", "say here");
  await send("a", "a1", "give give @a say seen | give @b say seen | give #worker say x");
  expect(await rest()).toBe(true);

  expect(await refused("a")).toEqual([
    'For "worker", your preset has maxParallel: 2, and 0 are open.',
  ]);
  await send("a", "a2", "give give @a say seen | give @b say seen");
  expect(await rest()).toBe(true);
  expect(await refused("a.1")).toEqual([]);
  expect(await refused("a.2")).toEqual(['For "lead", your preset has threads: [giver].']);
  expect(await closes("b")).toEqual(["done"]);
});

test("its own threads are not the ones of somebody else", async () => {
  const { send, rest, refused } = await makeTeam();
  await send("w", "w1", "say here", "worker");
  await send("a", "a1", "give @w say two; give #lead say three; give #lead @w say four");
  expect(await rest()).toBe(true);
  expect(await refused("a")).toEqual([
    'For "worker", your preset has threads: [new, own].',
    'Your preset does not let "lead" give work to "lead".',
    'The role of "w" is "worker" of the preset "team".',
  ]);
});

test("the person says yes first, when the preset wants it", async () => {
  const { send, rest, state, tell } = await makeTeam({ approval: "required" });
  await send("a", "a1", "give say one");
  expect(await rest()).toBe(true);

  const question = (await state("a"))?.question;
  expect(question?.ask).toContain("1. new worker, script: say one");
  await tell("a", { kind: "answer", question: question?.id ?? "", value: "yes", by: "ann" });
  expect(await rest()).toBe(true);
  expect(await state("a.1")).toBeDefined();
});

test("a worker that takes too long stops, and the lead gets what is there", async () => {
  const { send, rest, closes, bodies, state } = await makeTeam({ timeout: "2m" });
  await send("a", "a1", "give wait 1800s");
  expect(await rest()).toBe(true);

  expect(await closes("a.1")).toEqual(["timeout"]);
  expect((await bodies("a")).filter((body) => body.kind === "back")).toMatchObject([
    { thread: "a.1", end: { how: "timeout", text: "Its time is over: 2m of work." } },
  ]);
  expect((await state("a.1"))?.lease.host).toBeUndefined();
  expect(await closes("a")).toEqual(["done", "done"]);

  // It can get work again, with a new time.
  await send("a", "a2", "give @a.1 say again");
  expect(await rest()).toBe(true);
  expect(await closes("a.1")).toEqual(["timeout", "done"]);
});

test("the time of words in the turn of somebody else ends alone", async () => {
  const { send, rest, closes, bodies } = await makeTeam({
    timeout: "2m",
    threads: "new, own, any",
  });
  await send("w", "w1", "wait 10s; wait 600s; say mine", "worker");
  await send("a", "a1", "wait 5s; give !@w say yours");
  expect(await rest()).toBe(true);

  expect(await closes("w")).toEqual(["done"]);
  expect((await bodies("a")).filter((body) => body.kind === "back")).toMatchObject([
    { thread: "w", end: { how: "timeout", text: expect.stringContaining("2m of work") } },
  ]);
});

test("a push needs the right", async () => {
  const { send, rest, refused, world } = await makeTeam();
  await send("a", "a1", "push main");
  await send("w", "w1", "push main", "worker");
  expect(await rest()).toBe(true);

  expect(await refused("a")).toEqual([
    'Your preset does not give you "push". Only "worker" may push. Give the push to that role when you can. If you cannot, say in your result what is not pushed.',
  ]);
  expect(await refused("w")).toEqual([]);
  expect(world.pushed).toHaveLength(1);
});

test("a role that only reads: a result with its own changes does not count", async () => {
  const { send, rest, bodies, closes, state } = await makeTeam();
  await send("a", "a1", "say change");
  expect(await rest()).toBe(true);
  expect((await bodies("a")).filter((body) => body.kind === "changed")).toMatchObject([
    { files: ["a1"], tries: 1 },
  ]);
  // It put them back, and said its result again.
  expect(await closes("a")).toEqual(["done"]);

  await send("b", "b1", "say change always");
  expect(await rest()).toBe(true);
  expect((await state("b"))?.question).toMatchObject({ about: "tries" });
  expect(await closes("b")).toEqual([]);
});

test("files that it takes from a worker are not its own changes", async () => {
  const { send, rest, bodies, closes } = await makeTeam();
  await send("a", "a1", "give say one; say change");
  expect(await rest()).toBe(true);

  expect((await closes("a")).every((end) => end === "done")).toBe(true);
  expect(await closes("a.1")).toEqual(["done"]);
  expect((await bodies("a.1")).filter((body) => body.kind === "changed")).toEqual([]);
});

test.each(["before", "after", "dies"] as const)(
  "the time of a worker ends, with a cut at each call, %s: one result comes back",
  { timeout: 120_000 },
  async (cut) => {
    const story = async (at?: number) => {
      const { world, send, rest, closes, bodies } = await makeTeam({ timeout: "1m" }, (call) =>
        call === at ? cut : undefined,
      );
      await send("a", "a1", "give wait 1800s");
      const rested = await rest();
      const backs = (await bodies("a")).filter((body) => body.kind === "back");
      return { calls: world.calls(), rested, backs: backs.length, ends: await closes("a.1") };
    };

    const { calls } = await story();
    for (let at = 1; at <= calls; at += 1) {
      const got = await story(at);
      expect(got, `${cut} at ${at}`).toMatchObject({ rested: true, backs: 1, ends: ["timeout"] });
      for (const close of closers.splice(0)) await close();
    }
  },
);

test.each(["before", "after", "dies"] as const)(
  "immediate words with a cut at each call, %s: they come once",
  { timeout: 120_000 },
  async (cut) => {
    const story = async (at?: number) => {
      const { world, send, rest, tasks, closes } = await makeTeam({}, (call) =>
        call === at ? cut : undefined,
      );
      await send("a", "a1", "give wait 9s; wait 3s; give !@a.1 say corrected");
      const rested = await rest();
      const all = await tasks("a.1");
      return {
        calls: world.calls(),
        rested,
        // A cut can move the words behind the task: then they are a task of their own.
        texts: all.map(({ text }) => text).toSorted(),
        ends: [...new Set(await closes("a.1"))],
      };
    };

    const { calls } = await story();
    for (let at = 1; at <= calls; at += 1) {
      expect(await story(at), `${cut} at ${at}`).toMatchObject({
        rested: true,
        texts: ["say corrected", "wait 9s"],
        ends: ["done"],
      });
      for (const close of closers.splice(0)) await close();
    }
  },
);
