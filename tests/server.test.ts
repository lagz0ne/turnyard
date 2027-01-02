import { makeTestRandom } from "@tinkered/core/testing";
import { describe, expect, test } from "vite-plus/test";

import type { Body, Question, Task } from "@/thread/shapes";

import { LONG } from "./rights";
import { type Cut, makeWorld, type World } from "./world";

/** A surface: it says a thing again until it has an answer. */
const insist = async <T>(world: World, say: (at: ReturnType<World["at"]>) => Promise<T>) => {
  for (let tries = 0; tries < 9; tries += 1) {
    try {
      return await say(world.at());
    } catch {
      await world.settle();
    }
  }
  throw new Error("The server did not answer nine times.");
};

const bodies = async (world: World, thread: string): Promise<Body[]> => {
  const input = { thread, after: 0 };
  const lines = await insist(world, ({ scope, core }) => scope.run(core.read, { input }));
  expect(lines.map((line) => line.n)).toEqual(lines.map((_, i) => i + 1));
  return lines.map((line) => line.body);
};

const send = (world: World, thread: string, id: string, text: string, how: Task["how"] = "next") =>
  insist(world, ({ scope, core }) =>
    scope.run(core.send, { input: { thread, id, by: "ann", text, how } }),
  );

const say = (world: World, thread: string, kind: "stop" | "go") =>
  insist(world, ({ scope, core }) => scope.run(core.tell, { input: { thread, said: { kind } } }));

/** A person who looks before they say that a push happened. */
const valueFor = (world: World, question: Question) => {
  switch (question.about) {
    case "agent":
    case "tries":
      return question.choices.at(-1) ?? "yes";
    case "may":
      return "yes";
    case "happened":
      return world.pushed.includes(question.call.input) ? "it happened" : "run it again";
  }
};

/** The person looks at a thread, and answers. True: it has no more work. */
const visits = async (world: World, thread: string) => {
  const { scope, core } = world.at();
  const state = await scope.run(core.state, { input: { thread } });
  if (!state?.question) {
    return state && !state.turn && !state.waiting.length && state.lease.host === undefined;
  }

  const { question } = state;
  const value = valueFor(world, question);
  const said = { kind: "answer", question: question.id, value, by: "ann" } as const;
  await scope.run(core.tell, { input: { thread, said } });
  return false;
};

const untilRest = (world: World, threads: string[]) =>
  world.until(async () => {
    try {
      const all = await Promise.all(threads.map((thread) => visits(world, thread)));
      return all.every(Boolean);
    } catch {
      return false;
    }
  });

const story = async (options: Parameters<typeof makeWorld>[0]) => {
  const world = await makeWorld(options);

  await send(world, "a", "a1", "say one; push x; say two");
  await send(world, "a", "a2", "ask Which? | red | blue; say three");
  await send(world, "b", "b1", "wait 20s; push y; say four");
  const rested = await untilRest(world, ["a", "b"]);
  const calls = world.calls();
  const a = await bodies(world, "a");
  const b = await bodies(world, "b");
  await world.close();
  return { world, rested, calls, a, b };
};

const told = (lines: Body[]) =>
  lines.flatMap((body) => {
    if (body.kind === "text") return [body.text];
    if (body.kind === "close") return [`${body.task} ${body.end}`];
    return [];
  });

const check = ({ world, rested, a, b }: Awaited<ReturnType<typeof story>>) => {
  expect(rested).toBe(true);
  expect(told(a)).toEqual(["one", "two", "a1 done", "three", "a2 done"]);
  expect(told(b)).toEqual(["four", "b1 done"]);
  expect(world.pushed.toSorted()).toEqual(["x", "y"]);
  expect(world.mostAgents()).toBe(1);
};

/** Runs each one, and names the ones that do not hold. */
const each = async (many: number, run: (n: number) => Promise<void>) => {
  const broken: string[] = [];
  for (let n = 1; n <= many; n += 1) {
    try {
      await run(n);
    } catch (error) {
      broken.push(`${n}: ${error instanceof Error ? error.message.slice(0, 300) : ""}`);
    }
  }
  expect(broken).toEqual([]);
};

test("two threads share one place, and each task is done once and in order", async () => {
  const done = await story({});
  check(done);
  expect(done.a.map((body) => body.kind).join(" ")).toBe(
    "task run text wanted outcome text close task run question answer run text close",
  );
  expect(done.a.findLast((body) => body.kind === "close")).toMatchObject({
    text: 'Done, with "blue".',
  });
});

describe("a cut at each call changes nothing for the person", () => {
  const cuts: [what: string, cut: Cut][] = [
    ["a store does not answer", "before"],
    ["the answer gets lost", "after"],
    ["the server dies", "dies"],
  ];
  test.each(cuts)("%s", { timeout: 120_000 }, async (_, cut) => {
    const { calls } = await story({ rule: "ask" });
    expect(calls).toBeGreaterThan(300);
    await each(calls, async (at) => {
      check(await story({ rule: "ask", cut: (call) => (call === at ? cut : undefined) }));
    });
  });
});

/** Work goes from one thread to another, and a branch starts from its end. */
const moving = async (cut?: (call: number) => Cut | undefined) => {
  const world = await makeWorld({ files: true, cut });
  const input = { by: "ann" };

  await send(world, "a", "a1", "say one");
  await untilRest(world, ["a"]);
  await insist(world, ({ scope, core }) =>
    scope.run(core.send, {
      input: { ...input, thread: "b", id: "b1", take: "a" },
    }),
  );
  await insist(world, ({ scope, core }) =>
    scope.run(core.send, {
      input: {
        ...input,
        thread: "c",
        id: "c1",
        text: "say two",
        branch: { thread: "a" },
      },
    }),
  );
  const rested = await untilRest(world, ["b", "c"]);
  const saved = await Promise.all(
    ["a", "b", "c"].map(async (thread) => {
      const state = await insist(world, ({ scope, core }) =>
        scope.run(core.state, { input: { thread } }),
      );
      return state?.saved;
    }),
  );
  const b = await bodies(world, "b");
  const calls = world.calls();
  await world.close();
  return { rested, saved, calls, joined: b.filter((body) => body.kind === "joined").length };
};

test("a cut at each call loses no file and takes them once", { timeout: 120_000 }, async () => {
  const { calls } = await moving();
  for (const cut of ["before", "after", "dies"] as const) {
    await each(calls, async (at) => {
      const { rested, saved, joined } = await moving((call) => (call === at ? cut : undefined));
      expect(rested).toBe(true);
      expect(joined).toBe(1);
      expect(saved).toEqual(["a1", "a1", "a1+c1"]);
    });
  }
});

/** A session gets full, and its task goes on in a fresh one. Then the next task. */
const filling = async (cut?: (call: number) => Cut | undefined) => {
  const world = await makeWorld({ preset: LONG, files: true, cut });
  await send(world, "a", "a1", "say one; context 6000; push x; handoff Say two.; say two");
  await send(world, "a", "a2", "say three");

  const rested = await untilRest(world, ["a"]);
  const calls = world.calls();
  const a = await bodies(world, "a");
  await world.close();
  return { world, rested, calls, a };
};

test(
  "a cut at each call, and a full session still hands its task on",
  { timeout: 120_000 },
  async () => {
    const { calls, a } = await filling();
    expect(a.map((body) => body.kind).join(" ")).toBe(
      "task run text full did wanted outcome handoff saved text run text close task run text saved close",
    );
    for (const cut of ["before", "after", "dies"] as const) {
      await each(calls, async (at) => {
        const { world, rested, a } = await filling((call) => (call === at ? cut : undefined));
        expect(rested).toBe(true);

        const full = "My session is full.";
        expect(told(a)).toEqual(["one", full, "two", "a1 done", "three", "a2 done"]);
        expect(a.filter(({ kind }) => kind === "full")).toHaveLength(1);
        expect(world.pushed).toEqual(["x"]);
        expect(world.mostAgents()).toBe(1);

        // The session after it knows what the full one wrote down.
        expect(world.pastsOf("a").at(-1)).toContain("You: two");
      });
    }
  },
);

/** A story that a seed makes: all kinds of tasks, a person who stops and goes on, and six cuts. */
const seeded = async (seed: number) => {
  const random = makeTestRandom({ seed });
  const one = <T>(...of: [T, ...T[]]): T => of[Math.floor(random.next() * of.length)] ?? of[0];
  const cuts = new Map(
    Array.from({ length: 6 }, () => {
      const at = Math.floor(random.next() * 900);
      return [at, one<Cut>("before", "after", "dies")] as const;
    }),
  );
  const world = await makeWorld({
    seed,
    rule: one("yes", "ask", "no"),
    places: one(1, 2),
    machines: seed % 2 ? ["box"] : ["box", "ship"],
    cut: (call) => cuts.get(call),
  });

  const sent: { thread: string; id: string }[] = [];
  for (let i = 0; i < 8; i += 1) {
    const thread = one("a", "b", "c");
    const id = `t${i}`;
    const text = one(
      `say ${id}`,
      `push p${i}; say ${id}`,
      `ask Which? | red | blue; say ${id}`,
      `wait 200s; say ${id}`,
      `say ${id}; fail no ${id}`,
    );
    await send(world, thread, id, text, one("next", "next", "now"));
    sent.push({ thread, id });
    if (random.next() < 0.3) await say(world, thread, one("stop", "go"));

    for (let jumps = Math.floor(random.next() * 6); jumps > 0; jumps -= 1) {
      await world.settle();
      world.jump();
    }
  }

  const threads = [...new Set(sent.map(({ thread }) => thread))];
  for (const thread of threads) await say(world, thread, "go");
  const rested = await untilRest(world, threads);
  const lines = new Map<string, Body[]>();
  for (const thread of threads) lines.set(thread, await bodies(world, thread));
  await world.close();
  return { world, rested, sent, lines };
};

test(
  "a hundred stories with many cuts: nothing is lost, and nothing happens twice",
  {
    timeout: 120_000,
  },
  async () => {
    await each(100, async (seed) => {
      const { world, rested, sent, lines } = await seeded(seed);
      expect(rested).toBe(true);
      expect(world.mostAgents()).toBe(1);
      expect(world.pushed).toEqual([...new Set(world.pushed)]);
      for (const { thread, id } of sent) {
        const all = lines.get(thread) ?? [];
        const starts = all.filter((body) => body.kind === "task" && body.task.id === id);
        const says = all.filter((body) => body.kind === "text" && body.text === id);
        expect(starts, id).toHaveLength(1);
        expect(says.length, id).toBeLessThanOrEqual(1);
      }

      // A thread stays on the machine with its files.
      for (const all of lines.values()) {
        const hosts = all.filter((body) => body.kind === "run").map(({ host }) => host);
        expect(new Set(hosts).size).toBeLessThanOrEqual(1);
      }

      const all = [...lines.values()].flat();
      const wanted = all.filter((body) => body.kind === "wanted").map((body) => body.input);
      const closed = all.filter((body) => body.kind === "close").map((body) => body.task);
      expect(closed).toEqual([...new Set(closed)]);
      expect(world.pushed.filter((name) => !wanted.includes(name))).toEqual([]);
    });
  },
);
