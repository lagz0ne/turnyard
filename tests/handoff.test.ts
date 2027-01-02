import { afterEach, expect, test } from "vite-plus/test";

import { LONG } from "./rights";
import { makeWorld } from "./world";

// A session that is full ends, and its thread goes on with a fresh one that reads a note.

const closers: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

const calm = async (preset = LONG) => {
  const world = await makeWorld({ preset, files: true });
  closers.push(world.close);
  const { scope, core } = world.at();
  const state = (thread: string) => scope.run(core.state, { input: { thread } });

  const ask = async (thread: string, id: string, text: string) => {
    await scope.run(core.send, { input: { thread, id, by: "ann", text } });
    await world.until(async () => (await state(thread))?.question !== undefined);

    return (await state(thread))?.question;
  };

  return {
    world,
    state,
    /** Sends a task, and waits for the question that comes of it. */
    ask,
    answer: async (thread: string, value: string) => {
      const question = (await state(thread))?.question?.id ?? "";
      const said = { kind: "answer", question, value, by: "ann" } as const;
      await scope.run(core.tell, { input: { thread, said } });
    },
    send: async (thread: string, id: string, text: string) => {
      await scope.run(core.send, { input: { thread, id, by: "ann", text } });
      await world.until(async () => (await state(thread))?.turn === undefined);
    },
    bodies: async (thread: string) =>
      (await scope.run(core.read, { input: { thread, after: 0 } })).map(({ body }) => body),
    remove: (thread: string) => scope.run(core.remove, { input: { thread, by: "ann" } }),
  };
};

test("a full session ends, and its task goes on in a fresh one with a note", async () => {
  const { world, send, bodies, state } = await calm();
  await send(
    "a",
    "a1",
    "say one; keep diary Red was wrong.; context 5000; handoff Say two.; say two",
  );

  const all = await bodies("a");
  expect(all.map(({ kind }) => kind).join(" ")).toBe(
    "task run text did full did handoff saved text run text close",
  );
  expect(all.find(({ kind }) => kind === "full")).toEqual({ kind: "full", size: 5000, most: 5000 });
  expect(all.find(({ kind }) => kind === "handoff")).toEqual({ kind: "handoff", next: "Say two." });
  expect((await state("a"))?.full).toBeUndefined();

  const [first = "", second = "", ...more] = world.pastsOf("a");
  expect(more).toEqual([]);
  expect(first).not.toContain("Say two.");
  expect(second).toContain("The next step, as you wrote it down:\n- Say two.");
  expect(second).toContain("1 · diary · 1970-01-01 · a\n  Red was wrong.");
  expect(second).toContain("You: one");
  expect(second).toContain('give it your own thread "a" and a "query"');
});

test("a task that goes from session to session asks you", async () => {
  const { world, ask, answer, bodies, state } = await calm(
    LONG.replace("maxTotal: 10", "maxTotal: 2"),
  );
  const round = "context 9000; handoff Again.";
  const question = await ask("a", "a1", `${Array(5).fill(round).join("; ")}; say end`);

  expect(question).toMatchObject({
    about: "tries",
    ask: "2 fresh sessions went on with this task, and it is not done.",
    choices: ["try again", "skip"],
  });
  const handoffs = async () => (await bodies("a")).filter(({ kind }) => kind === "handoff").length;
  expect(await handoffs()).toBe(3);

  // Your "try again" starts the count again.
  await answer("a", "try again");
  await world.until(async () => (await state("a"))?.turn === undefined);
  expect(await handoffs()).toBe(5);
  expect((await bodies("a")).at(-1)).toMatchObject({ kind: "close", end: "done" });
});

test("a fresh session that is full at its start asks you at once, and says what is too large", async () => {
  const { ask, bodies } = await calm();
  const question = await ask("a", "a1", `say ${"x".repeat(20_100)}; say two`);

  expect(question?.about).toBe("tries");
  expect(question?.ask).toMatch(
    /^Its fresh session has 50\d\d tokens from the start, and its preset permits 5000\. .* in characters: its task 20113\. The rest/,
  );
  expect((await bodies("a")).map(({ kind }) => kind).join(" ")).toBe(
    "task run full saved fault question",
  );
});

test("a session with room does not hand its task on", async () => {
  const { send, bodies } = await calm();
  await send("a", "a1", "context 4999; handoff Later.; say two");

  const all = await bodies("a");
  expect(all.map(({ kind }) => kind).join(" ")).toBe("task run did text text saved close");
  expect(all.find(({ kind }) => kind === "text")).toMatchObject({
    text: "Your session has room. Go on with the task.",
  });
});

test("the task after a full session starts a fresh one", async () => {
  const { send, bodies, state } = await calm();
  await send("a", "a1", "context 9000; say one");
  expect((await state("a"))?.full).toBe(true);
  expect((await bodies("a")).at(-1)).toMatchObject({ kind: "close", mark: { save: "a1" } });

  // It has room again, so it can get full again. It says so once.
  await send("a", "a2", "context 9000; context 9500; say two");
  expect((await bodies("a")).filter(({ kind }) => kind === "full")).toHaveLength(2);
});

test("without a number, a session is never full", async () => {
  const { send, bodies } = await calm(LONG.replace("maxContext: 5000", "maxContext: none"));
  await send("a", "a1", "context 900000; handoff Later.; say one");
  expect((await bodies("a")).some(({ kind }) => kind === "full" || kind === "handoff")).toBe(false);
});

test("the notes of a thread are its own, and go with it", async () => {
  const { world, send, remove } = await calm();
  await send("a", "a1", "keep diary Red was wrong.");
  await send("b", "b1", "say one");

  expect(world.pastsOf("b").join("")).not.toContain("Red was wrong.");
  await send("a", "a2", "say two");
  expect(world.pastsOf("a").at(-1)).toContain("Red was wrong.");

  expect(world.papers.get("memory home")).toContain("Red was wrong.");
  await remove("a");
  expect(world.papers.get("memory home")).not.toContain("Red was wrong.");
});

test("the note has a limit, and says first what helps most", async () => {
  const { world, send } = await calm();
  const long = "x".repeat(300);

  await send(
    "a",
    "a1",
    `say ${long}; say ${long}; say ${long}; context 9000; handoff Go on.; say end`,
  );

  const note = world.pastsOf("a").at(-1) ?? "";
  expect(note).toContain("Go on.");
  expect(note.length).toBeLessThan(2 * 900 + 600);
  expect(note.indexOf("The next step")).toBeLessThan(note.indexOf("The last entries"));
});
