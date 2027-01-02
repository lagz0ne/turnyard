import { exits } from "@tinkered/cli/test";
import { createScope, resource } from "@tinkered/core";
import { makeTestClock } from "@tinkered/core/testing";
import { afterEach, expect, test } from "vite-plus/test";

import type { Recall } from "@/presets/shapes";
import { records } from "@/records";
import { memory } from "@/stores/memory";

import { CREW, makeKinds, MAKERS } from "./rights";
import { makePapers } from "./world";

// The memory of a project: what an agent keeps for later ones, how long it counts, and where it goes when
// the project moves to another preset.

const closers: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

const HOUR = 3_600_000;

/** One server with these papers. Two of them can have the same ones. */
const makeServer = async (papers = makePapers(), crew = CREW) => {
  const clock = makeTestClock({ now: 1_000_000 });
  const store = memory();
  const written = records({ book: papers.book });
  const around = { book: papers.book, live: store.live, list: store.list, record: written.write };
  const kinds = makeKinds(around, {});
  const scope = await createScope({
    clock,
    capsules: [exits({ file: process.env.TINKER_EXITS }), store, written, kinds],
  }).ready;
  closers.push(() => scope.close());

  await scope.run(kinds.begin);
  for (const text of [crew, MAKERS]) {
    expect(await scope.run(kinds.save, { input: { text, by: "ann" } })).toMatchObject({
      kind: "kept",
    });
  }
  await scope.run(kinds.select, { input: { project: "home", preset: "crew", by: "ann" } });

  const ask = async (role: string, ask: Recall, line = 7) => {
    const seat = await scope.run(kinds.placed, { input: { project: "home", role } });
    if (seat.kind === "no") throw new Error(seat.why);
    const input = { project: "home", thread: `${role}-1`, line, role: seat.role, ask };
    return scope.run(kinds.recall, { input });
  };
  let keys = 0;
  return {
    clock,
    papers,
    ask,
    keep: (
      role: string,
      bank: string,
      text: string,
      more: { supersedes?: number[]; key?: string } = {},
    ) => {
      keys += 1;
      const say = { key: `${role}-${keys}`, supersedes: [], ...more, bank, text };
      return ask(role, { kind: "remember", ...say });
    },
    start: async (role: string) => (await ask(role, { kind: "start" })).text,
    find: async (role: string, words: string) => (await ask(role, { kind: "recall", words })).text,
    all: async () =>
      (await scope.run(kinds.memories, { input: { project: "home" } })).map(
        ({ id, place, text, state }) => `${id} ${place} ${state}: ${text}`,
      ),
    shown: () => scope.run(kinds.memories, { input: { project: "home" } }),
    forget: (id: number) => scope.run(kinds.forget, { input: { project: "home", id, by: "ann" } }),
    forgetThreads: (...threads: string[]) =>
      scope.run(kinds.forgetThreads, { input: { project: "home", threads } }),
    records: () => scope.run(written.last, { input: { days: 1 } }),
    plan: (moves?: Record<string, string>) =>
      scope.run(kinds.planned, { input: { project: "home", preset: "makers", moves } }),
    migrate: (moves?: Record<string, string>) =>
      scope.run(kinds.migrate, {
        input: { project: "home", preset: "makers", from: "crew@1", by: "ann", moves },
      }),
  };
};

test("a later agent reads what an earlier one kept, and only from its own banks", async () => {
  const { keep, start, find, shown } = await makeServer();
  expect(await start("builder")).toBe("");
  expect(await keep("builder", "lessons", "Run the\nslow tests last.")).toEqual({
    text: 'It is memory 1 of "lessons".',
    good: true,
  });
  await keep("builder", "tries", "A cache did not help.");
  await keep("builder", "notes", "I know the store.");
  await keep("reviewer", "notes", "Look at names.");

  const lesson = "1 · lessons · 1970-01-01 · builder-1\n  Run the\n  slow tests last.";
  expect(await start("builder")).toBe(
    `${lesson}\n3 · notes/builder · 1970-01-01 · builder-1\n  I know the store.`,
  );
  expect(await start("reviewer")).toBe(
    `${lesson}\n4 · notes/reviewer · 1970-01-01 · reviewer-1\n  Look at names.`,
  );
  expect(await start("guest")).toBe("");

  // A bank that is not read at the start needs the tool.
  expect(await find("builder", "cache HELP")).toContain("A cache did not help.");
  expect(await find("reviewer", "cache")).toBe("There is no such memory.");
  expect(await find("reviewer", "the store")).toBe("There is no such memory.");
  expect((await shown())[0]).toMatchObject({ thread: "builder-1", line: 7, at: 1_000_000 });
});

test("the preset says who may write, and how much room there is", async () => {
  const { keep, all } = await makeServer();
  const no = (text: string) => ({ text, good: false });
  const deny = 'Your role may not write to the bank "lessons".';
  expect(await keep("reviewer", "lessons", "x")).toEqual(no(deny));
  expect(await keep("guest", "lessons", "x")).toEqual(no(deny));
  expect(await keep("builder", "nothing", "x")).toMatchObject({ good: false });

  await keep("builder", "lessons", "a".repeat(40));
  expect(await keep("builder", "lessons", "b".repeat(30))).toEqual(
    no(
      'The bank "lessons" has room for 60 characters, and this makes 70. Consolidate first: write one short memory that supersedes some old ones.',
    ),
  );

  // One that supersedes the old one takes its room.
  expect(await keep("builder", "lessons", "b".repeat(60), { supersedes: [1] })).toMatchObject({
    good: true,
  });
  expect(await keep("builder", "tries", "x", { supersedes: [1] })).toEqual(
    no("There is no memory 1 that you can supersede."),
  );
  await keep("builder", "notes", "mine");
  expect(await keep("reviewer", "notes", "x", { supersedes: [3] })).toMatchObject({ good: false });
  expect(await keep("reviewer", "notes", "x", { supersedes: [2] })).toMatchObject({ good: false });
  expect((await all()).map((line) => line.split(":")[0])).toEqual([
    "1 lessons superseded",
    "2 lessons active",
    "3 notes/builder active",
  ]);
});

test("a memory ends with its time, and the tool still finds it", async () => {
  const { clock, keep, start, find, all } = await makeServer();
  await keep("builder", "tries", "Plan A failed.");
  await keep("builder", "notes", "Plan B is next.");

  clock.advance(24 * HOUR);
  expect(await all()).toEqual([
    "1 tries expired: Plan A failed.",
    "2 notes/builder active: Plan B is next.",
  ]);
  // What counts now comes first.
  expect(await find("builder", "plan")).toBe(
    [
      "2 · notes/builder · 1970-01-01 · builder-1",
      "  Plan B is next.",
      "1 · tries · 1970-01-01 · builder-1 · expired",
      "  Plan A failed.",
    ].join("\n"),
  );

  clock.advance(6 * 24 * HOUR);
  expect(await start("builder")).toBe("");

  // A short one in another bank keeps the lesson for good.
  const late = await keep("builder", "lessons", "Plan A fails.", { supersedes: [1] });
  expect(late.good).toBe(false);
});

test("a long answer says how many are left", async () => {
  const { keep, find } = await makeServer();
  const long = "word ".repeat(39).trim();
  for (let at = 0; at < 110; at += 1) {
    const supersedes = at ? [at] : [];
    await keep("builder", "notes", long, { supersedes });
  }

  const text = await find("builder", "word");
  expect(text).toMatch(/^110 · notes\/builder · 1970-01-01 · builder-1\n/);
  expect(text).toMatch(/\n\d+ more\. Use more words\.$/);
  expect(text.length).toBeLessThan(20_100);
});

test("two servers at the same time keep both, and the same call twice keeps one", async () => {
  const papers = makePapers();
  const one = await makeServer(papers);
  const two = await makeServer(papers);

  await Promise.all([
    one.keep("builder", "notes", "one"),
    two.keep("builder", "notes", "two", { key: "b" }),
    two.keep("reviewer", "notes", "three"),
  ]);
  expect(await two.keep("builder", "notes", "two", { key: "b" })).toMatchObject({ good: true });

  const all = await one.all();
  expect(all.map((line) => line.split(": ")[1]).toSorted()).toEqual(["one", "three", "two"]);
  expect(all.map((line) => line.split(" ")[0])).toEqual(["1", "2", "3"]);
});

test.each(["before", "after"])("a stop %s the write keeps a memory once", async (when) => {
  const papers = makePapers();
  const { all } = await makeServer(papers);

  let isCut = true;
  const book = resource({
    label: "test.cutBook",
    depends: { book: papers.book },
    factory: ({ book }) => ({
      read: book.read,
      write: async (paper: Parameters<typeof book.write>[0]) => {
        if (!isCut || paper.name !== "memory home") return book.write(paper);
        isCut = false;
        if (when === "after") await book.write(paper);
        throw new Error("cut");
      },
    }),
  });
  const cut = await makeServer({ all: papers.all, book });
  await expect(cut.keep("builder", "lessons", "Once.", { key: "k" })).rejects.toThrow("cut");

  // The machine asks again, here another server.
  const again = await (await makeServer(papers)).keep("builder", "lessons", "Once.", { key: "k" });
  expect(again).toEqual({ text: 'It is memory 1 of "lessons".', good: true });
  expect(await all()).toEqual(["1 lessons active: Once."]);
});

test("only the words go when a person deletes a memory", async () => {
  const { keep, forget, all, find, records } = await makeServer();
  await keep("builder", "lessons", "A wrong thing.");
  await keep("builder", "lessons", "A right thing.");

  expect(await forget(1)).toBe(true);
  expect(await forget(1)).toBe(false);
  expect(await forget(9)).toBe(false);

  expect(await all()).toEqual(["1 lessons forgotten: ", "2 lessons active: A right thing."]);
  expect(await find("builder", "")).toMatch(/^2 · .*\n {2}A right thing\.$/);
  const said = JSON.stringify(await records());
  expect(said).toContain("memory 1 of home deleted");
  expect(said).not.toContain("wrong thing");
});

/** Each of its builders keeps a diary for itself too. */
const DIARY = CREW.replace(
  "memory:\n",
  "memory:\n  diary: { scope: thread, autoRecall: true, ttl: none, limit: 20 }\n",
).replace("memory: { lessons: write,", "memory: { diary: write, lessons: write,");

test("what a thread keeps for itself has its own room, and goes with the thread", async () => {
  const { keep, start, find, all, forgetThreads } = await makeServer(undefined, DIARY);
  await keep("builder", "diary", "Try B next.");
  await keep("builder", "lessons", "No cache.");

  expect(await start("builder")).toContain("Try B next.");
  expect(await find("reviewer", "try")).toBe("There is no such memory.");
  expect(await keep("builder", "diary", "Too much for it.")).toMatchObject({ good: false });

  await forgetThreads("reviewer-1");
  expect((await all())[0]).toBe("1 diary@builder-1 active: Try B next.");
  await forgetThreads("builder-1", "builder-2");
  await forgetThreads("builder-1");
  expect(await all()).toEqual(["1 diary@builder-1 forgotten: ", "2 lessons active: No cache."]);
});

test("a migration does not ask for a place for the words of a thread", async () => {
  const { keep, plan, migrate, all } = await makeServer(undefined, DIARY);
  await keep("builder", "diary", "Try B next.");
  await keep("builder", "lessons", "No cache.");

  expect(await plan()).toMatchObject({
    kind: "plan",
    plan: { memory: [{ from: "lessons", count: 1, to: "lessons" }] },
  });
  expect(await migrate()).toMatchObject({ kind: "done" });
  expect((await all())[1]).toBe("2 lessons active: No cache.");
});

test("a migration gives each memory a place, or it does not start", async () => {
  const { keep, plan, migrate, all, start } = await makeServer();
  await keep("builder", "lessons", "The Builder runs tests.");
  await keep("builder", "tries", "No cache.");
  await keep("builder", "notes", "Old habit.");
  await keep("reviewer", "notes", "Names.");

  const got = await plan();
  expect(got).toMatchObject({
    kind: "plan",
    plan: {
      memory: [
        { from: "lessons", count: 1, to: "lessons" },
        { from: "tries", count: 1 },
        { from: "notes/builder", count: 1 },
        { from: "notes/reviewer", count: 1 },
      ],
      places: ["lessons", "notes/maker"],
      // It names a role that is gone.
      look: [{ id: 1, text: "The Builder runs tests." }],
    },
  });
  expect(await migrate()).toEqual({
    kind: "no",
    why: [
      '1 memories of "tries" need a place: lessons, notes/maker, archive.',
      '1 memories of "notes/builder" need a place: lessons, notes/maker, archive.',
      '1 memories of "notes/reviewer" need a place: lessons, notes/maker, archive.',
    ],
  });

  const moves = {
    tries: "archive",
    "notes/builder": "notes/maker",
    "notes/reviewer": "notes/maker",
  };
  expect(await migrate(moves)).toMatchObject({ kind: "done" });
  expect(await all()).toEqual([
    "1 lessons active: The Builder runs tests.",
    "2 archive archived: No cache.",
    "3 notes/maker active: Old habit.",
    "4 notes/maker active: Names.",
  ]);
  expect(await start("maker")).toContain("Old habit.");
});

test("a migration refuses a place that is not there, and a bank that gets too much", async () => {
  const { keep, plan } = await makeServer();
  await keep("builder", "lessons", "a".repeat(25));
  await keep("builder", "notes", "b".repeat(25));

  expect(await plan({ "notes/builder": "lessons", tries: "attic" })).toEqual({
    kind: "no",
    why: [
      'There are no memories in "tries".',
      'There is no place "attic". There is: lessons, notes/maker, archive.',
      '"lessons" has room for 30 characters, and would get 50. Forget some, or archive them.',
    ],
  });
  expect(await plan({ "notes/builder": "lessons", lessons: "archive" })).toMatchObject({
    kind: "plan",
    plan: { look: [] },
  });
});
