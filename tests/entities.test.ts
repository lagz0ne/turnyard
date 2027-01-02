import { afterEach, expect, test } from "vite-plus/test";

import type { Write } from "@/entities/shapes";

import { TOPICS } from "./rights";
import { type Cut, makeWorld } from "./world";

// What people and agents work on together: a topic has a state, and a line in it can start an agent. In the
// words here, "\\n" starts a line, so one agent can write the steps of the next one.

const closers: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

const begin = async (options: Parameters<typeof makeWorld>[0] = {}) => {
  const world = await makeWorld({ preset: TOPICS, places: 3, ...options });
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
  let ids = 0;
  const write = (write: Write) =>
    insist(({ scope, items }) =>
      scope.run(items.change, { input: { project: "home", by: "ann", write } }),
    );
  const show = (key: string) =>
    insist(({ scope, items }) => scope.run(items.show, { input: { project: "home", key } }));
  const list = (project?: string) =>
    insist(({ scope, items }) => scope.run(items.list, { input: { project } }));
  const nextId = () => `ann ${(ids += 1)}`;

  return {
    world,
    write,
    show,
    list,
    create: (text: string, title = "Pay") =>
      write({ kind: "create", id: nextId(), entity: "topic", title, text }),
    comment: (record: string, text: string) =>
      write({ kind: "comment", id: nextId(), record, text }),
    move: (record: string, transition: string, saw: string, text = "") =>
      write({ kind: "transition", id: nextId(), record, transition, saw, text }),
    /** What a person reads in a record: who, the transition, and the first line of the words. */
    lines: async (key: string) =>
      ((await show(key))?.entries ?? []).map(({ n, by, transition, text }) => {
        const who = by.kind === "agent" ? by.role : by.kind;
        return [n, who, transition, text.split("\n")[0]].filter(Boolean).join(" ");
      }),
    /** Until no agent works on a record, or waits to. */
    rest: () =>
      world.until(async () =>
        (await list()).every(({ works, waits }) => !works.length && !waits.length),
      ),
  };
};

/** A person asks the builder, the builder answers, and that starts the reviewer, who closes it. */
const STORY =
  "@builder please.\nsay I build; transition topic/1 answer open Ready.\\ncomment topic/1 I ran it\\ntransition topic/1 close answered Approved";

const DONE = [
  "1 person open @builder please.",
  "2 builder answer Ready.",
  "3 reviewer I ran it",
  "4 reviewer close Approved",
];

test("a name starts an agent, a state starts the next one, and the topic is closed", async () => {
  const { create, rest, lines, show, world } = await begin();
  expect(await create(STORY)).toEqual({ kind: "done", key: "topic/1" });
  expect(await rest()).toBe(true);

  expect(await lines("topic/1")).toEqual(DONE);
  expect(await show("topic/1")).toMatchObject({ state: "closed", isFinal: true, works: [] });
  expect([...world.yard.threads.keys()].toSorted()).toEqual([
    "home-reviewer",
    "home-topic-1-builder",
  ]);
});

test("who an agent starts waits for the end of its turn, because its files are saved then", async () => {
  const { world, create, comment, rest, lines, show } = await begin();
  const works = async () => (await show("topic/1"))?.works.map(({ role }) => role);
  await create(
    "@builder go.\ntransition topic/1 answer open Ready.\\ncomment topic/1 I saw it\nwait 60",
  );
  expect(await world.until(async () => (await lines("topic/1")).length === 2)).toBe(true);
  expect(await works()).toEqual(["builder"]);

  expect(await rest()).toBe(true);
  expect((await lines("topic/1")).at(-1)).toBe("3 reviewer I saw it");
});

test("who a person names starts at once, also while another agent works", async () => {
  const { world, create, comment, rest, show } = await begin();
  const works = async () => (await show("topic/1"))?.works.map(({ role }) => role) ?? [];
  await create("@builder go.\nwait 60");
  expect(await world.until(async () => (await works()).includes("builder"))).toBe(true);

  await comment("topic/1", "@reviewer look.\nwait 1");
  expect(await works()).toEqual(["builder", "reviewer"]);
  expect(await rest()).toBe(true);
});

test.each<Cut>(["before", "after", "dies"])(
  "the same lines, each one once, when a call is cut at any time: %s",
  // The whole story once for each call.
  { timeout: 60_000 },
  async (kind) => {
    const { world: calm, create, rest } = await begin();
    const first = calm.calls();
    await create(STORY);
    await rest();
    const last = calm.calls();

    for (let at = first + 1; at <= last; at += 1) {
      const cut = (call: number) => (call === at ? kind : undefined);
      const { world, create, rest, lines } = await begin({ cut });
      await create(STORY);

      expect(await rest(), `cut ${at}`).toBe(true);
      expect(await lines("topic/1"), `cut ${at}`).toEqual(DONE);
      expect(world.mostAgents(), `cut ${at}`).toBe(1);
    }
  },
);

test("an agent that wrote nothing: the topic has its last words, and needs the person", async () => {
  const { create, rest, lines, show, comment } = await begin();
  await create("@builder look.\nsay I found nothing");
  expect(await rest()).toBe(true);

  const shown = await show("topic/1");
  expect(shown?.entries.at(-1)?.text).toBe(
    "builder ended its turn and wrote nothing here. Its last words:\n\nDone.",
  );
  expect(shown?.need).toBe("An agent ended its turn, and nobody goes on with it.");

  // A line of the person goes on with the same agent, in the same thread.
  await comment("topic/1", "@builder again.\ncomment topic/1 Now I see it");
  expect(await rest()).toBe(true);
  expect((await lines("topic/1")).at(-1)).toBe("4 builder Now I see it");
});

test("an agent that fails does not stop the topic: it says why, and waits for the person", async () => {
  const { world, create, rest, show } = await begin();
  await create("@builder go.\nfail No disk");
  const isAsked = async () => {
    const { scope, core } = world.at();
    const got = await scope.run(core.state, { input: { thread: "home-topic-1-builder" } });
    return got?.question !== undefined;
  };
  // After its tries, its thread asks the person. The work goes on until the answer.
  expect(await world.until(isAsked)).toBe(true);
  expect((await show("topic/1"))?.works).toEqual([
    { role: "builder", thread: "home-topic-1-builder" },
  ]);

  const { scope, core } = world.at();
  const thread = "home-topic-1-builder";
  const { question } = (await scope.run(core.state, { input: { thread } })) ?? {};
  await scope.run(core.tell, {
    input: {
      thread,
      said: { kind: "answer", question: question?.id ?? "", value: "skip", by: "ann" },
    },
  });
  expect(await rest()).toBe(true);
  expect((await show("topic/1"))?.entries.at(-1)?.text).toBe("The work of builder was given up.");
});

test("agents have so many turns on one topic, until the person writes there again", async () => {
  const preset = TOPICS.replace("maxTurns: 6", "maxTurns: 1");
  const { world, create, rest, show, comment, lines } = await begin({ preset });
  await create(STORY);
  const isFull = async () => (await show("topic/1"))?.need !== undefined;
  expect(await world.until(isFull)).toBe(true);
  expect(await lines("topic/1")).toEqual(DONE.slice(0, 2));
  expect(await show("topic/1")).toMatchObject({ state: "answered", waits: ["reviewer"] });

  // The reviewer gets all lines that it did not see, also the ones from before.
  await comment("topic/1", "Go on.");
  expect(await rest()).toBe(true);
  expect(await lines("topic/1")).toEqual([
    ...DONE.slice(0, 2),
    "3 person Go on.",
    "4 reviewer I ran it",
    "5 reviewer close Approved",
  ]);
});

test("one builder at a time: the second topic waits for its place", async () => {
  const { world, create, rest, list, lines } = await begin();
  await create("@builder\nwait 60s; comment topic/1 One");
  await create("@builder\ncomment topic/2 Two");
  await world.settle();
  const heads = await list("home");
  expect(heads.map(({ key, works, waits }) => [key, works.length, waits])).toEqual([
    ["topic/1", 1, []],
    ["topic/2", 0, ["builder"]],
  ]);

  expect(await rest()).toBe(true);
  expect((await lines("topic/1")).at(-1)).toBe("2 builder One");
  expect((await lines("topic/2")).at(-1)).toBe("2 builder Two");
});

test("lines that come while an agent works wake it one more time, for all of them", async () => {
  const { world, create, comment, rest, lines } = await begin();
  await create("@builder\nwait 60s; comment topic/1 First");
  await world.settle();

  await comment("topic/1", "@builder also this");
  await comment("topic/1", "@builder and this\ncomment topic/1 Both");
  expect(await rest()).toBe(true);
  expect(await lines("topic/1")).toEqual([
    "1 person open @builder",
    "2 person @builder also this",
    "3 person @builder and this",
    "4 builder First",
    "5 builder Both",
  ]);
});

test("an agent creates so many topics for one message of a person, and its thread says the limit", async () => {
  const { world, create, rest, list } = await begin();
  await create(
    "@builder\ncreate topic A; create topic B; create topic C; comment topic/1 I made them",
  );
  expect(await rest()).toBe(true);
  expect((await list()).map(({ title }) => title).toSorted()).toEqual(["A", "B", "Pay"]);

  const ask = { kind: "create", id: "x", entity: "topic", title: "D", text: "" } as const;
  const { scope, items } = world.at();
  const got = await scope.run(items.ask, { input: { thread: "home-topic-1-builder", ask } });
  expect(got.good).toBe(false);
  expect(got.text).toContain("NOT CREATED. maxTotal is 2");
});

test("who creates, with which transition, and why not", async () => {
  // Two ways to create, and the reviewer has none of them.
  const preset = TOPICS.replace("open: -> open", "open: -> open\n      ask: -> answered");
  const { world, create, write, rest } = await begin({ preset });
  const made = { kind: "create", id: "1", entity: "topic", title: "A", text: "" } as const;
  expect(await write(made)).toEqual({
    kind: "no",
    why: "Name the transition that creates it: open, ask.",
  });
  expect(await write({ ...made, transition: "ask" })).toMatchObject({ kind: "done" });

  await rest();
  const { scope, items, core } = world.at();
  const got = await scope.run(items.ask, {
    input: { thread: "home-reviewer", ask: { ...made, id: "2" } },
  });
  expect(got.text).toContain('The preset does not let "reviewer" create a topic.');

  // The project moved a moment ago, and this role is not there any more.
  const start = { project: "home", role: "boss", only: false, record: "topic/1" };
  expect(
    await scope.run(core.serve, { input: { ...start, task: "t", text: "Go", asked: 1 } }),
  ).toEqual({ kind: "no", why: 'The preset "team" has no role "boss".' });
});

test("what a person cannot do, and why", async () => {
  const { create, move, comment, write } = await begin();
  await create("A question.");
  const no = async (got: Promise<Awaited<ReturnType<typeof write>>>) => {
    const end = await got;
    return end.kind === "no" ? end.why : "done";
  };
  expect(await no(move("topic/1", "close", "answered"))).toBe(
    '"topic/1" went from "answered" to "open". You can use: answer, close.',
  );
  expect(await no(move("topic/1", "reopen", "open"))).toContain('"reopen" is not for you there');
  expect(await no(comment("topic/9", "Hello"))).toBe('There is no record "topic/9" for you.');
  expect(await no(write({ kind: "create", id: "1", entity: "ticket", title: "A", text: "" }))).toBe(
    'There is no entity "ticket" in team@1. There is: topic.',
  );

  // The same call twice is one line. In a final state, a person can still write.
  expect(await no(move("topic/1", "close", "open", "Found it."))).toBe("done");
  const same = { kind: "comment", id: "twice", record: "topic/1", text: "Thanks" } as const;
  expect(await write(same)).toEqual({ kind: "done", key: "topic/1" });
  expect(await write(same)).toEqual({ kind: "done", key: "topic/1" });
});

test("what an agent reads, and what its rights do not give it", async () => {
  const { world, create, move, rest } = await begin();
  await create("@builder\ncomment topic/1 Seen");
  await create("Another.", "Ship");
  await move("topic/2", "close", "open");
  expect(await rest()).toBe(true);

  const { scope, items, core } = world.at();
  const thread = "home-topic-1-builder";
  const ask = (ask: Parameters<typeof items.ask.run>[1]["input"]["ask"], from = thread) =>
    scope.run(items.ask, { input: { thread: from, ask } });
  expect(await ask({ kind: "list" })).toEqual({
    text: "topic/1 · open · Pay\ntopic/2 · closed · Ship",
    good: true,
  });
  const read = await ask({ kind: "read", record: "topic/1" });
  expect(read.text).toContain('topic/1 is in "open". Its title: Pay');
  expect(read.text).toContain('You can use: answer (to "answered"). You can comment.');
  expect(read.text).toContain("builder (an agent, in the thread home-topic-1-builder)\n  Seen");
  expect(await ask({ kind: "read", record: "topic/7" })).toMatchObject({ good: false });

  const close = { kind: "transition", id: "c", record: "topic/1", transition: "close" } as const;
  expect(await ask({ ...close, saw: "open", text: "" })).toEqual({
    text: 'NOT MOVED. "topic/1" is in "open", and "close" is not for you there. You can use: answer.',
    good: false,
  });
  expect(await ask({ kind: "comment", id: "d", record: "topic/1", text: "More" })).toMatchObject({
    text: 'Done. topic/1 is in "open". You can use: answer (to "answered"). You can comment.',
    good: true,
  });
  expect(await ask({ kind: "list" }, "nobody")).toEqual({
    text: "You have no rights to records.",
    good: false,
  });

  // The task of an agent names the record, and quotes the lines as lines of other people.
  const lines = await scope.run(core.read, { input: { thread, after: 0 } });
  const task = lines.flatMap(({ body }) => (body.kind === "task" ? [body.task.text] : []))[0];
  expect(task).toContain("topic/1: Pay");
  expect(task).toContain("A line names you, as @builder.");
  expect(task).toContain("ann (a person) · open:  -> open\n  @builder");
});

test("a project moves to another preset only when its topics are closed, and then they stay as they are", async () => {
  const { world, create, move, comment, list, write } = await begin();
  await create("One.");
  await create("Two.");
  await move("topic/2", "close", "open");

  const { scope, items, kinds } = world.at();
  expect(await scope.run(items.makes)).toContainEqual({
    project: "home",
    entity: "topic",
    transition: "open",
    names: ["builder", "reviewer"],
  });
  const next = TOPICS.replace("maxTurns: 6", "maxTurns: 7");
  await scope.run(kinds.save, { input: { text: next, by: "ann" } });
  const to = { project: "home", preset: "team@2", from: "team@1", by: "ann" };
  expect(await scope.run(kinds.migrate, { input: to })).toMatchObject({
    kind: "no",
    why: ["These records are not done yet:", "topic/1: open"],
  });

  await move("topic/1", "close", "open");
  expect(await scope.run(kinds.migrate, { input: to })).toMatchObject({ kind: "done" });
  expect((await list("home")).map(({ key, isOld }) => [key, isOld])).toEqual([
    ["topic/1", true],
    ["topic/2", true],
  ]);
  expect(await comment("topic/1", "Late")).toMatchObject({ kind: "no" });
  const fresh = { kind: "create", id: "n", entity: "topic", title: "New", text: "" } as const;
  expect(await write(fresh)).toEqual({ kind: "done", key: "topic/3" });
});

test("you delete the thread of an agent: its topic does not wait for it", async () => {
  const { world, create, rest, show } = await begin();
  await create("@builder\nwait 3000s");
  await world.settle();

  world.yard.threads.delete("home-topic-1-builder");
  expect(await rest()).toBe(true);
  expect((await show("topic/1"))?.entries.at(-1)?.text).toBe(
    "The work of builder was dropped. Its last words:\n\nYou deleted its thread.",
  );
});

test("the agent works on another machine, and writes through the server", async () => {
  const { create, rest, lines } = await begin({ machines: ["box", "far"], places: 1 });
  await create(STORY);
  await create("@builder\ncomment topic/2 Here too");

  expect(await rest()).toBe(true);
  expect(await lines("topic/1")).toEqual(DONE);
  expect((await lines("topic/2")).at(-1)).toBe("2 builder Here too");
});
