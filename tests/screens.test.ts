import { exits } from "@tinkered/cli/test";
import { createScope, resource } from "@tinkered/core";
import { makeTestClock } from "@tinkered/core/testing";
import { afterEach, expect, test } from "vite-plus/test";

import { records } from "@/records";
import { CHANGE, FIRST, type Wish } from "@/screens/shapes";
import { memory } from "@/stores/memory";
import type { Said } from "@/thread/said";

import { makeWalls, MASTER } from "./rights";
import { type Cut, makePapers, makeWorld } from "./world";

// The screens as a file: what it takes, how you get back, and how an agent changes one.

const closers: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

/** One server with these papers. Two of them can have the same ones. */
const makeServer = async (papers = makePapers()) => {
  const store = memory();
  const written = records({ book: papers.book });
  const walls = makeWalls({ book: papers.book, live: store.live, record: written.write });
  const scope = await createScope({
    clock: makeTestClock({ now: 1_000_000 }),
    capsules: [exits({ file: process.env.TINKER_EXITS }), store, written, walls],
  }).ready;
  closers.push(() => scope.close());

  const wish = (wish: Wish) => scope.run(walls.wish, { input: { thread: "a", wish } });
  return {
    file: () => scope.run(walls.file),
    save: (text: string, version = 0) =>
      scope.run(walls.save, { input: { text, version, by: "ann" } }),
    wish,
    shown: () => scope.run(walls.shown),
    undo: (version: number) => scope.run(walls.undo, { input: { version, by: "ann" } }),
    reset: (version: number) => scope.run(walls.reset, { input: { version, by: "ann" } }),
    change: (screen: string, blocks: unknown[], version = 0) =>
      wish({ kind: "change", screen, blocks, version }),
    act: (data: string, screen = "home", name: string = CHANGE) =>
      scope.run(walls.act, { input: { id: "1", name, input: screen, data, until: 2_000_000 } }),
    records: async () =>
      (await scope.run(written.last, { input: { days: 1 } })).map(({ what }) => what),
  };
};

const SMALL = "home:\n  - new-task:\n      place: top\n";

test("our own screens are a file that it takes back as it is", async () => {
  const { file, save, shown } = await makeServer();
  const { version, by, text } = await file();

  expect({ version, by }).toEqual({ version: 0, by: "turnyard" });
  expect(text).toContain("  - links:\n      to: [machines, presets]\n");
  expect(text).toContain("      states: [needs you, new, runs, waits, stopped, rests]\n");
  expect(await save(text)).toEqual({ kind: "kept", version: 0, isNew: false });
  expect((await shown()).screens).toEqual(FIRST);
});

test("all blocks and odd words stay the same through the file", async () => {
  const { file, save } = await makeServer();
  const all = `home:
  - text: { text: "true" }
  - text: { text: "Two: lines\\nand - a \\"mark\\"" }
  - counts: { project: all, states: [runs] }
  - button: { name: "On", project: home, task: "say #1: [x]" }
  - threads: { project: home, states: [runs, rests], group: agent, fold: [script], lines: 1 }
  - threads: { project: all, states: [rests], group: project, fold: [home], lines: 2 }
  - links: { to: [more, issues] }
  - machines
  - accounts: {}
more:
  - new-task: { place: bottom }
`;
  expect(await save(all)).toEqual({ kind: "kept", version: 1, isNew: true });

  const { text } = await file();
  expect(text).toContain('      name: "On"\n');
  expect(text).toContain("  - machines\n  - accounts\n\nmore:\n");
  expect(await save(text, 1)).toEqual({ kind: "kept", version: 1, isNew: false });
});

test.each([
  ["no YAML", "a: [", "This is no YAML."],
  ["no list", "home: 3", "Each screen is a name with a list of blocks."],
  ["no first screen", "more: [machines]", 'The screen "home" needs a block: you see it first.'],
  ["an empty first screen", "home: []", 'The screen "home" needs a block: you see it first.'],
  ["a name of a page", "home: [machines]\nslack: [machines]", '"slack" is no name for a screen.'],
  ["a wrong name", "home: [machines]\nA b: [machines]", '"A b" is no name for a screen.'],
  [
    "an unknown block",
    "home: [chart]",
    "home.1: this is no block. There is: new-task, threads, counts, button, text, links, machines, accounts.",
  ],
  ["two in one", "home: [{machines: {}, accounts: {}}]", /^home\.1: this is no block/],
  ["no settings", "home: [{text: hello}]", "home.1.text: its settings are names with values."],
  ["a missing setting", "home: [new-task]", "home.1.new-task.place is missing."],
  ["a wrong value", "home: [{new-task: {place: left}}]", /^home\.1\.new-task\.place: /],
  [
    "a setting that is not there",
    "home: [{machines: {color: red}}]",
    'home.1.machines: there is no setting "color".',
  ],
  [
    "two places to write",
    "home: [{new-task: {place: top}}, {new-task: {place: top}}]",
    'home: one "new-task" is enough.',
  ],
  [
    "a project that is not there",
    "home: [{counts: {project: moon, states: [runs]}}]",
    /^home\.1\.counts: There is no project "moon"\. There is: all, home/,
  ],
  [
    "a link to nowhere",
    "home: [{links: {to: [more]}}]",
    'home.1.links: There is no page or screen "more". There is: machines, presets, issues, slack, home.',
  ],
  [
    "a button for all projects",
    "home: [{button: {name: Go, project: all, task: say One}}]",
    /^home\.1\.button: There is no project "all"/,
  ],
  [
    "a closed group that is not there",
    "home: [{threads: {project: all, states: [runs], group: state, fold: [rests], lines: 2}}]",
    'home.1.threads: There is no group "rests". There is: runs.',
  ],
])("it refuses %s, and says why", async (_, text, why) => {
  const { save, file } = await makeServer();
  const got = await save(text);
  expect(got).toMatchObject({ kind: "no" });
  expect(got.kind === "no" && got.why.join("\n")).toMatch(why);
  expect((await file()).version).toBe(0);
});

test("you take changes back one by one, and a new one takes a new number", async () => {
  const { file, save, undo, reset, records } = await makeServer();
  expect(await undo(0)).toEqual({ kind: "no", why: ["Nobody changed the screens yet."] });

  await save(SMALL);
  const more = `${SMALL}  - machines\n`;
  await save(more, 1);
  expect(await undo(2)).toEqual({ kind: "kept", version: 1, isNew: true });
  expect(await file()).toEqual({ version: 1, by: "ann", text: SMALL });
  expect(await save(`${SMALL}  - accounts\n`, 1)).toMatchObject({ kind: "kept", version: 3 });

  // Ours again is a version too, so you can take it back.
  expect(await reset(3)).toMatchObject({ kind: "kept", version: 4 });
  expect(await undo(4)).toMatchObject({ kind: "kept", version: 3 });
  expect(await undo(3)).toMatchObject({ kind: "kept", version: 1 });
  expect(await undo(1)).toMatchObject({ kind: "kept", version: 0 });
  expect((await file()).by).toBe("turnyard");
  expect(await records()).toContain("screens: back to version 0");
});

test("a change from an old version is refused, on each server", async () => {
  const papers = makePapers();
  const [one, two] = [await makeServer(papers), await makeServer(papers)];
  const both = await Promise.all([one.save(SMALL), two.save(`${SMALL}  - machines\n`)]);
  expect(both.map(({ kind }) => kind).toSorted()).toEqual(["kept", "no"]);

  const now = await one.file();
  expect(await two.file()).toEqual(now);
  const late = {
    kind: "no",
    why: ["Somebody changed the screens meanwhile. Read them again first."],
  };
  expect(await two.save(`${SMALL}  - accounts\n`)).toEqual(late);
  expect(await two.reset(0)).toEqual(late);
  await two.undo(now.version);
  expect(await one.undo(now.version)).toEqual(late);
});

test("an agent reads the file, and its change is a call with the new text", async () => {
  const { wish, change, act, file } = await makeServer();
  const read = await wish({ kind: "read" });
  expect(read).toMatchObject({ kind: "text", good: true });
  expect(read.kind === "text" && read.text).toMatch(/^Version 0, by turnyard\.\n\nhome:\n/);

  const got = await change("home", [{ "new-task": { place: "top" } }]);
  if (got.kind !== "call") throw new Error("no call");
  expect(got.call).toMatchObject({
    name: "change screen",
    input: "home",
    note: `Then it is:\n\n\`\`\`yaml\n${SMALL.trimEnd()}\n\`\`\``,
  });
  // Nothing is different before the call itself.
  expect((await file()).version).toBe(0);
  expect(await act(got.call.data, "main", "push")).toBeUndefined();
  expect(await act(got.call.data)).toMatchObject({
    end: "done",
    text: expect.stringContaining("It is version 1"),
  });
  expect(await file()).toEqual({ version: 1, by: 'an agent, in the thread "a"', text: SMALL });
});

test("an agent adds a screen and takes it away, and hears what is wrong", async () => {
  const { change, act, shown, save } = await makeServer();
  const made = await change("more", ["machines"]);
  if (made.kind !== "call") throw new Error("no call");
  await act(made.call.data, made.call.input);
  expect((await shown()).screens).toEqual({ ...FIRST, more: [{ kind: "machines" }] });

  const no = (text: string | RegExp) => ({
    kind: "text",
    good: false,
    text: expect.stringMatching(text),
  });
  expect(await change("home", ["chart"], 1)).toEqual(no(/^home\.1: this is no block/));
  expect(await change("home", [], 1)).toEqual(no(/needs a block/));
  expect(await change("home", ["accounts"], 0)).toEqual(no(/^The screens have version 1/));

  await save("home:\n  - links: { to: [more] }\nmore:\n  - machines\n", 1);
  expect(await change("more", [], 2)).toEqual(no(/There is no page or screen "more"/));
  await save("home:\n  - accounts\nmore:\n  - machines\n", 2);
  expect(await change("more", [], 3)).toMatchObject({
    kind: "call",
    call: { note: "Then this screen is gone." },
  });
});

test("a yes that comes too late changes nothing", async () => {
  const { change, act, save, file } = await makeServer();
  const got = await change("home", ["machines"]);
  if (got.kind !== "call") throw new Error("no call");

  await save(SMALL);
  expect(await act(got.call.data)).toEqual({
    end: "failed",
    text: "Somebody changed the screens meanwhile. Read them again first.",
  });
  expect((await file()).text).toBe(SMALL);

  // A screen that it links to went away.
  const { change: again, act: late, save: keep } = await makeServer();
  await keep("home:\n  - accounts\nmore:\n  - machines\n");
  const link = await again("home", [{ links: { to: ["more"] } }], 1);
  if (link.kind !== "call") throw new Error("no call");
  await keep("home:\n  - accounts\n", 1);
  expect(await late(link.call.data)).toMatchObject({
    end: "failed",
    text: expect.stringContaining('no page or screen "more"'),
  });
});

test.each(["before", "after"] as const)(
  "a stop %s each write: the same call again makes the change once",
  async (when) => {
    for (let at = 1; at <= 3; at += 1) {
      const papers = makePapers();
      let writes = 0;
      const book = resource({
        label: "test.cutBook",
        depends: { book: papers.book },
        factory: ({ book }) => ({
          read: book.read,
          write: async (paper: Parameters<typeof book.write>[0]) => {
            writes += 1;
            if (writes !== at) return book.write(paper);
            if (when === "after") await book.write(paper);
            throw new Error("cut");
          },
        }),
      });
      const cut = await makeServer({ all: papers.all, book });
      const got = await cut.change("home", [{ "new-task": { place: "top" } }]);
      if (got.kind !== "call") throw new Error("no call");
      await expect(cut.act(got.call.data)).rejects.toThrow("cut");

      const other = await makeServer(papers);
      expect(await other.act(got.call.data), `${when} ${at}`).toMatchObject({ end: "done" });
      const { text, version } = await other.file();
      expect(text).toBe(SMALL);
      expect((await other.undo(version)).kind).toBe("kept");
      expect((await other.file()).version).toBe(0);
    }
  },
);

/** A server and its agents in memory, which can stop at each call. */
const makeThread = async (preset: string, cut?: (call: number) => Cut | undefined) => {
  const world = await makeWorld({ preset, cut });
  closers.push(world.close);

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
    send: (id: string, text: string, outside = false) =>
      insist(({ scope, core }) =>
        scope.run(core.send, { input: { thread: "a", id, by: "ann", text, outside } }),
      ),
    tell: (said: Said) =>
      insist(({ scope, core }) => scope.run(core.tell, { input: { thread: "a", said } })),
    bodies: async () =>
      (
        await insist(({ scope, core }) =>
          scope.run(core.read, { input: { thread: "a", after: 0 } }),
        )
      ).map(({ body }) => body),
    rest: () =>
      world.until(async () => {
        const now = await state("a");
        if (!now || now.lease.host !== undefined) return false;
        return now.question !== undefined || (!now.turn && !now.waiting.length);
      }),
    shown: () => insist(({ scope, walls }) => scope.run(walls.shown)),
  };
};

const TOP = 'screen home [{"new-task": {"place": "top"}}]';

test("with the right in its preset, an agent changes a screen at once", async () => {
  const { send, rest, shown, bodies } = await makeThread(MASTER);
  await send("1", `${TOP}; say Done`);
  expect(await rest()).toBe(true);

  expect(await shown()).toMatchObject({
    version: 1,
    screens: { home: [{ kind: "new-task", place: "top" }] },
  });
  expect((await bodies()).find((body) => body.kind === "outcome")).toMatchObject({ end: "done" });
});

test("when the preset wants your yes, you see the new screen first", async () => {
  const { send, rest, shown, state, tell } = await makeThread(
    MASTER.replace("approval: none", "approval: required"),
  );
  await send("1", `${TOP}; say Done`);
  await rest();
  const question = (await state("a"))?.question;
  expect(question?.ask).toMatch(/^May it "change screen home"\? Then it is:\n\n```yaml\nhome:/);
  expect((await shown()).version).toBe(0);

  await tell({ kind: "answer", question: question?.id ?? "", value: "yes", by: "ann" });
  await rest();
  expect((await shown()).version).toBe(1);
});

test.each([
  ["no right", MASTER.replace(/ {4}screens:.*\n/, ""), false, "gives you no screens"],
  [
    "another screen",
    MASTER.replace("change: [any]", "change: [more]"),
    false,
    "change only: more.",
  ],
  ["words of strangers", MASTER, true, "gives you no screens"],
])("with %s, an agent changes nothing", async (_, preset, outside, why) => {
  const { send, rest, shown, bodies } = await makeThread(preset);
  await send("1", TOP, outside);
  await rest();
  expect((await shown()).version).toBe(0);

  const said = (await bodies()).flatMap((body) => (body.kind === "text" ? [body.text] : []));
  expect(said.join("\n")).toContain(why);
});

test.each(["before", "after", "dies"] as const)(
  "with a cut at each call, %s: the screen changes once",
  { timeout: 120_000 },
  async (cut) => {
    const story = async (at?: number) => {
      const { world, send, rest, shown, state, tell } = await makeThread(MASTER, (call) =>
        call === at ? cut : undefined,
      );
      await send("1", `${TOP}; say Done`);
      let rested = await rest();

      // Nobody knows if the call happened, so you say that it goes again. That is no second change.
      const question = (await state("a"))?.question;
      if (question) {
        expect(question.about).toBe("happened");
        const again = { question: question.id, value: "run it again" } as const;
        await tell({ kind: "answer", ...again, by: "ann" });
        rested = await rest();
      }
      const { screens, by } = await shown();
      const open = (await state("a"))?.question;
      return { calls: world.calls(), rested, screens, by, open };
    };

    const { calls } = await story();
    for (let at = 1; at <= calls; at += 1) {
      expect(await story(at), `${cut} at ${at}`).toMatchObject({
        rested: true,
        screens: { home: [{ kind: "new-task", place: "top" }] },
        by: 'an agent, in the thread "a"',
        open: undefined,
      });
      for (const close of closers.splice(0)) await close();
    }
  },
);
