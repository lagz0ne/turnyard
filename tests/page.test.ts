import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { makeTestClock } from "@tinkered/core/testing";
import { afterEach, expect, test } from "vite-plus/test";

import { page } from "@/page";
import { chest } from "@/page/chest";
import { api } from "@/page/contract";
import { blocks, groups, hand, link, pages } from "@/page/hand";
import { endedBy, moved, rack } from "@/page/rack";
import { items } from "@/page/records";
import { filled, placeOf, screens as sheets } from "@/page/screens";
import { yard } from "@/page/yard";
import { WAITING } from "@/thread/numbers";
import type { Tap } from "@/thread/said";

import { makeHouse, TOKEN } from "./house";
import { enter, makePhone, makeShelf } from "./phone";
import { CREW, FREE, TOPICS } from "./rights";

// The page on a phone and the server, over a real port. Only the drawing is not here.

const closers: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0).toReversed()) await close();
});

type Phone = Awaited<ReturnType<typeof makePhone>>;

/** A server, and a phone that is signed in. */
const makeBoth = async (options: Parameters<typeof makeHouse>[0] = {}) => {
  const house = await makeHouse(options);
  closers.push(house.close);

  const { out } = await house.line(["phone", "my", "phone", "--json"]);
  const { cookie } = await enter(house.url, JSON.parse(out).link);

  const open = async (shelf = makeShelf()) => {
    const phone = await makePhone({ url: house.url, cookie, shelf });
    closers.push(phone.close);
    return phone;
  };

  return { ...house, open, cookie };
};

/** Keeps a part open, as a view does, until the end of the test. */
const hold = <T>(read: { get: () => T; watch: (hear: () => void) => () => void }) => {
  const end = read.watch(() => undefined);
  closers.push(async () => end());
  return () => read.get();
};

/** What the first screen shows. */
const openList = ({ scope }: Phone) => {
  const get = hold(scope.resolve(groups));
  return {
    shows: () => get()?.map(({ name, rows }) => [name, ...rows.map((row) => row.id)]),
    rows: () => get()?.flatMap((group) => group.rows) ?? [],
  };
};

/** What the screen of a thread shows. */
const openThread = ({ scope }: Phone, thread: string, at = 0) => {
  const state = hold(scope.resolve(page.board.threads.of({ id: thread })));
  const all = hold(scope.resolve(blocks({ thread, page: at })));
  return {
    state,
    grows: hold(scope.resolve(page.board.grows.of({ thread }))),
    pages: hold(scope.resolve(pages({ thread }))),
    lines: () =>
      all().flatMap((block) =>
        block.kind === "steps" ? [`${block.steps.length} steps`] : [block.line.body.kind],
      ),
    tasks: () =>
      all().flatMap(({ kind, ...of }) =>
        kind === "line" && "line" in of && of.line.body.kind === "task" ? [of.line.body.task] : [],
      ),
    ends: () =>
      all().flatMap(({ kind, ...of }) =>
        kind === "line" && "line" in of && of.line.body.kind === "close" ? [of.line.body.text] : [],
      ),
    texts: () =>
      all().flatMap(({ kind, ...of }) =>
        kind === "line" && "line" in of && of.line.body.kind === "text" ? [of.line.body.text] : [],
      ),
  };
};

const write = ({ scope }: Phone, thread: string, text: string) => {
  scope.run(hand.change, { input: { for: thread, text } });
  return scope.run(hand.send, { input: { for: thread } });
};

const tap = ({ scope }: Phone, thread: string, input: Tap) =>
  scope.run(page.api["thread.tell"], { input: { thread, tap: input } });

test("a phone sees a question, answers it, and sees the rest as it comes", async () => {
  const { line, open } = await makeBoth();
  const phone = await open();
  const list = openList(phone);
  await expect.poll(list.shows).toEqual([]);

  const text = "ask Which? | red | blue; say Bye";
  await line(["send", "shop", text]);
  await expect.poll(list.shows).toEqual([["needs you", "shop"]]);
  expect(list.rows()[0]).toMatchObject({ ask: "Which?", title: text });

  const shop = openThread(phone, "shop");
  await expect.poll(() => shop.state()?.question?.choices).toEqual(["red", "blue"]);
  const question = shop.state()?.question?.id ?? "";
  expect(await tap(phone, "shop", { kind: "answer", question, value: "2" })).toEqual({
    kind: "done",
  });
  await expect.poll(shop.texts).toEqual(["Bye"]);
  expect((await line(["read", "shop"])).out).toContain("= blue (my phone)");
  await expect.poll(() => shop.state()?.state).toBe("rests");
  expect(await tap(phone, "shop", { kind: "answer", question, value: "1" })).toMatchObject({
    kind: "no",
  });

  // You did not see the end yet. After a look it is not new.
  await expect.poll(list.shows).toEqual([["new", "shop"]]);
  phone.scope.run(hand.look, { input: { thread: "shop" } });
  phone.scope.run(hand.look, { input: { thread: "none" } });
  await expect.poll(list.shows).toEqual([["rests", "shop"]]);
  await phone.close();
  const again = openList(await open(phone.shelf));
  await expect.poll(again.shows).toEqual([["rests", "shop"]]);
});

test("words that were sent, but got no answer, count once", async () => {
  const { open } = await makeBoth();
  const phone = await open();
  const list = openList(phone);
  await expect.poll(list.shows).toEqual([]);
  expect(await phone.scope.run(hand.send, { input: { for: "" } })).toMatchObject({ kind: "no" });

  const text = "say Một đường; say two";
  phone.scope.run(hand.change, { input: { for: "", text } });
  const sent = phone.scope.run(hand.send, { input: { for: "" } });
  phone.cut();
  await expect(sent).rejects.toThrow();

  // The phone was closed. Its words are still here, and go out again with the same id.
  await phone.close();
  const later = await open(phone.shelf);
  const got = await later.scope.run(hand.send, {
    input: { for: "", start: { project: "home", agent: "script" } },
  });
  expect(got).toMatchObject({
    kind: "done",
    thread: expect.stringMatching(/^say-mot-duong-say-\w{4}$/),
  });
  expect(later.scope.resolve(hand.drafts).get()).toEqual([]);

  const { thread = "" } = got;
  const mine = openThread(later, thread);
  await expect.poll(() => mine.state()?.state).toBe("rests");
  expect(mine.texts()).toEqual(["Một đường", "two"]);
});

test("a phone without a network shows it, and comes back with what it missed", async () => {
  const { line, open } = await makeBoth();
  const phone = await open();
  const list = openList(phone);
  const state = hold(phone.scope.resolve(link));
  await expect.poll(list.shows).toEqual([]);
  expect(state()).toBe("up");

  const shows: string[] = [];
  closers.push(async () => stop());
  const stop = phone.scope.resolve(link).watch((now) => void shows.push(now));
  phone.cut();
  await line(["send", "a", "say one"]);
  await expect.poll(list.shows).toEqual([["new", "a"]]);
  await expect.poll(state).toBe("up");
  expect(shows).toEqual(["down", "up"]);
});

test("only a phone that signed in sees something, until you forget it", async () => {
  const { line, url, open, cookie } = await makeBoth();
  await line(["send", "a", "say one"]);
  const stranger = await makePhone({ url });
  closers.push(stranger.close);
  const nothing = openList(stranger);
  const state = hold(stranger.scope.resolve(link));
  await expect.poll(state).toBe("signed out");
  expect(nothing.shows()).toBeUndefined();
  await expect(write(stranger, "a", "say two")).rejects.toMatchObject({ fault: "refused" });

  const phone = await open();
  const list = openList(phone);
  await expect.poll(list.shows).toEqual([["new", "a"]]);
  const mine = hold(phone.scope.resolve(link));
  const { out } = await line(["phones"]);
  expect(out).toMatch(/^\w{8} .* my phone\n$/);
  expect((await line(["phones", "--forget", out.slice(0, 8)])).out).toBe(
    "It must sign in again.\n",
  );
  expect((await line(["phones", "--forget", "nobody"])).note).toBe('There is no "nobody".\n');
  await expect(write(phone, "a", "say two")).rejects.toMatchObject({ fault: "refused" });
  await line(["send", "a", "say three"]);
  await expect.poll(mine).toBe("signed out");
  expect((await line(["phones"])).out).toContain("Nobody is signed in.");
  expect(cookie).toContain("HttpOnly");
});

test("a link works once, and only for a tap", async () => {
  const { line, url, ask } = await makeBoth();
  const { out } = await line(["phone", "desk"], { looks: true });
  expect(out).toContain("█");
  const where = out.split("\n").find((row) => row.startsWith("http")) ?? "";
  const seen = await fetch(new URL(new URL(where).pathname + new URL(where).search, url));
  expect(await seen.text()).toContain("<button>Sign in</button>");

  const first = await enter(url, where);
  expect(first).toMatchObject({ status: 303, cookie: expect.stringContaining("turnyard=") });
  const second = await enter(url, where);
  expect(second).toMatchObject({ status: 403, cookie: "" });
  expect(second.text).toContain("turnyard phone");
  const bare = await fetch(new URL("/in?code=%22%3E%3Cscript%3E", url));
  expect(await bare.text()).toContain('value="script"');
  expect((await ask("POST", "/phones", "{}")).status).toBe(400);
});

test("tasks that wait: change, move, drop, stop, go on", async () => {
  const { line, open } = await makeBoth();
  await line(["send", "a", "wait 60s", "--id", "a1"]);
  for (const name of ["two", "three", "four"]) {
    await line(["send", "a", `say ${name}`, "--id", name]);
  }
  const phone = await open();
  const a = openThread(phone, "a");
  const waiting = () => a.state()?.waiting.map((task) => task.text);
  await expect.poll(waiting).toEqual(["say two", "say three", "say four"]);
  expect(a.state()).toMatchObject({ state: "runs", task: "a1" });

  phone.scope.run(hand.edit, { input: { task: "two" } });
  expect(phone.scope.resolve(hand.editing).get()).toBe("two");
  await tap(phone, "a", { kind: "edit", task: "two", text: "say zwei" });
  await tap(phone, "a", { kind: "move", task: "three", before: "two" });
  await tap(phone, "a", { kind: "drop", task: "four" });
  await expect.poll(waiting).toEqual(["say three", "say zwei"]);
  expect(await tap(phone, "a", { kind: "drop", task: "four" })).toMatchObject({ kind: "no" });

  await tap(phone, "a", { kind: "stop" });
  await expect.poll(() => a.state()?.state).toBe("stopped");
  await tap(phone, "a", { kind: "go" });
  await expect.poll(a.texts).toEqual(["three", "zwei"]);
});

test("a list that is full takes no more, and your words stay", async () => {
  const { line, open } = await makeBoth();
  await line(["send", "a", "wait 60s"]);
  const phone = await open();

  const more = Array.from({ length: WAITING }, (_, at) => `say ${at}`);
  const got = await Promise.all(
    more.map((text) =>
      phone.scope.run(page.api["thread.send"], {
        input: { thread: "a", id: text, text, how: "next" },
      }),
    ),
  );

  expect(got.every(({ kind }) => kind === "done")).toBe(true);
  expect(await write(phone, "a", "say too much")).toMatchObject({
    kind: "no",
    why: `This thread has ${WAITING} waiting tasks. That is the limit.`,
  });
  const { text } = phone.scope.resolve(hand.drafts).get()[0] ?? {};
  expect(text).toBe("say too much");
});

test("a long thread comes in pages, and text shows while it grows", async () => {
  const { line, open } = await makeBoth({ pace: 10 });
  const many = Array.from({ length: 160 }, () => "say x; wait 0s; wait 0s").join("; ");
  await line(["send", "a", many, "--wait"]);
  const phone = await open();
  const last = openThread(phone, "a", 2);
  await expect.poll(last.pages).toEqual({ more: true, all: [1, 2] });
  await expect.poll(last.lines).toContain("2 steps");
  expect(openThread(phone, "a", 0).texts()).toEqual([]);
  phone.scope.run(hand.earlier, { input: { thread: "a" } });
  expect(last.pages()).toEqual({ more: false, all: [0, 1, 2] });
  await expect.poll(openThread(phone, "a", 0).lines).toContain("2 steps");

  const words = Array.from({ length: 50 }, (_, at) => `word-${at}`).join(" ");
  await line(["send", "a", `say ${words}`]);
  const grown: string[] = [];
  await expect
    .poll(
      () => {
        const { text } = last.grows() ?? {};
        if (text) grown.push(text);
        return last.texts().at(-1);
      },
      { interval: 15, timeout: 3000 },
    )
    .toBe(words);
  expect(last.grows()).toBeUndefined();
  expect(grown.length).toBeGreaterThan(1);
  expect(grown.every((text) => words.startsWith(text))).toBe(true);

  await phone.scope.run(hand.copy, { input: { text: "these" } });
  expect(phone.pasted).toEqual(["these"]);
}, 20_000);

test("the page reads a preset, and saves your changes", async () => {
  const { line, open } = await makeBoth();
  const { scope } = await open();
  const all = hold(scope.resolve(page.board.presets));
  await expect.poll(() => all()?.map(({ name }) => name)).toContain("chat");

  await scope.run(rack.show, { input: { name: "chat" } });
  const view = hold(scope.resolve(rack.view));
  const text = view()?.text ?? "";
  expect(text).toContain("maxTries: 5");

  const save = (text: string) => scope.run(rack.save, { input: { name: "chat", text } });
  expect(await save(text.replace("maxTries: 5\n", ""))).toEqual({
    kind: "no",
    why: "maxTries is missing.",
  });
  expect(view()?.version).toBe(1);
  expect(await save(text.replace("maxTries: 5", "maxTries: 2"))).toMatchObject({ kind: "done" });
  expect(view()).toMatchObject({ version: 2, text: expect.stringContaining("maxTries: 2") });

  expect((await line(["preset"])).out).toContain("chat@2");
});

test("you select the preset of a project on the page, once", async () => {
  const { line, open } = await makeBoth({ follows: "" });
  const { scope } = await open();
  const select = (preset: string) => scope.run(rack.select, { input: { project: "home", preset } });

  expect(await select("nothing")).toMatchObject({
    kind: "no",
    why: expect.stringContaining('There is no preset "nothing".'),
  });
  expect(await select("chat")).toEqual({ kind: "done" });
  expect(await select("mission")).toMatchObject({
    kind: "no",
    why: expect.stringContaining('"home" follows chat@1, and keeps it'),
  });
  expect((await line(["project"])).out).toContain("home  chat@1");
});

test("you move a project to another preset on the page, and its threads end there", async () => {
  const { line, open } = await makeBoth({ follows: "chat" });
  const phone = await open();
  const { scope } = phone;
  await line(["send", "a", "say Hello", "--wait"]);
  const over = hold(scope.resolve(endedBy({ thread: "a" })));
  const all = hold(scope.resolve(moved({})));
  const thread = openThread(phone, "a");
  await expect.poll(thread.texts).toEqual(["Hello"]);
  expect(over()).toBeUndefined();

  const plan = (preset: string) => scope.run(rack.plan, { input: { project: "home", preset } });
  const migrate = (from: string) =>
    scope.run(rack.migrate, { input: { project: "home", preset: "mission@1", from, moves: {} } });
  expect(await plan("nothing")).toMatchObject({ kind: "no" });
  expect(await plan("mission@1")).toMatchObject({ plan: { from: "chat@1", ends: 1, open: [] } });
  expect(await migrate("chat@9")).toMatchObject({
    kind: "no",
    why: expect.stringContaining("Look at a new plan."),
  });
  expect(await migrate("chat@1")).toEqual({ kind: "done" });

  await expect.poll(over).toBe("mission@1");
  expect(all()).toMatchObject({ home: { preset: "mission@1", epoch: 1 } });
});

test("you see what agents kept, delete one, and write what each of them reads", async () => {
  const { line, recall, open } = await makeBoth({ preset: CREW, follows: "crew" });
  const { scope } = await open();
  await line(["send", "a", "say Hello", "--wait"]);
  for (const key of ["1", "2"]) {
    await recall("a", {
      kind: "remember",
      key,
      bank: "lessons",
      text: `No ${key}.`,
      supersedes: [],
    });
  }

  await scope.run(rack.showProject, { input: { project: "home" } });
  const view = hold(scope.resolve(rack.project));
  expect(view()).toMatchObject({ version: 0, text: "", memories: [{ text: "No 1." }, { id: 2 }] });

  const forget = (id: number) => scope.run(rack.forgetMemory, { input: { project: "home", id } });
  expect(await forget(1)).toEqual({ kind: "done" });
  expect(view()?.memories.map(({ state }) => state)).toEqual(["forgotten", "active"]);
  expect(await forget(1)).toEqual({ kind: "no", why: "There is no memory 1." });

  const instruct = (project: string) =>
    scope.run(rack.instruct, { input: { project, text: "Use bun." } });
  expect(await instruct("home")).toEqual({ kind: "done" });
  expect(view()).toMatchObject({ version: 1, text: "Use bun." });
  expect(await instruct("moon")).toMatchObject({
    kind: "no",
    why: expect.stringContaining('There is no project "moon"'),
  });
});

test("a page shows what the agent does now, until the line of it comes", async () => {
  const { line, open } = await makeBoth();
  const phone = await open();
  const thread = openThread(phone, "a");

  await line(["send", "a", "wait 0.3s; say Bye"]);

  await expect.poll(thread.grows, { interval: 15 }).toMatchObject({ text: "", now: "wait 0.3s" });
  await expect.poll(thread.texts).toEqual(["Bye"]);
  expect(thread.grows()).toBeUndefined();
});

test("steps in a row are one block, and a result that was just said shows once", async () => {
  const { line, open } = await makeBoth();
  const phone = await open();
  const thread = openThread(phone, "a");

  await line(["send", "a", "wait 0.001s; wait 0.001s; say Done.; wait 0.001s; say Bye"]);
  await expect.poll(() => thread.lines().at(-1)).toBe("close");
  expect(thread.lines()).toEqual(["task", "run", "2 steps", "text", "1 steps", "text", "close"]);
  expect(thread.texts()).toEqual(["Done.", "Bye"]);
  expect(thread.ends()).toEqual(["Done."]);

  await write(phone, "a", "say Done.");
  await expect.poll(thread.ends).toEqual(["Done.", "Done."]);
  expect(thread.texts()).toEqual(["Done.", "Bye"]);
});

test("a new thread can start with each agent that its project has an account for", async () => {
  const { open, line } = await makeBoth({ token: "sk-proj-false" });
  const phone = await open();
  const starts = hold(phone.scope.resolve(page.board.starts));
  await expect
    .poll(() => starts())
    .toEqual([
      { project: "home", agent: "script", accounts: [], machines: ["box"] },
      { project: "home", agent: "command", accounts: [], machines: ["box"] },
      { project: "home", agent: "codex", accounts: ["work"], machines: ["box"] },
    ]);

  phone.scope.run(hand.change, { input: { for: "", text: "hello" } });
  const start = {
    project: "home",
    agent: "codex",
    check: "ls made",
  } as const;
  const got = await phone.scope.run(hand.send, { input: { for: "", start } });
  expect(got).toMatchObject({ kind: "done" });
  const { threads } = JSON.parse((await line(["list", "--json"])).out);
  expect(threads).toMatchObject([{ project: "home", agent: "codex", title: "hello" }]);

  const thread = JSON.parse((await line(["read", threads[0].id, "--json"])).out);
  expect(JSON.stringify(thread)).toContain("hello");
  const { out } = await line(["read", threads[0].id]);
  expect(out).toContain("done when this passes: ls made");
});

test("a file that you add goes with the task, and you can open it again", async () => {
  const { open, url, cookie } = await makeBoth();
  const phone = await open();
  const start = { project: "home", agent: "script" };
  const files = ["note one.txt", "../no.txt", "two.txt"].map((name) => new File([name], name));
  phone.scope.run(hand.attach, { input: { for: "", files } });
  phone.scope.run(hand.detach, { input: { for: "", at: 1 } });
  phone.scope.run(hand.change, { input: { for: "", text: "say Hello" } });
  const got = await phone.scope.run(hand.send, { input: { for: "", start } });
  expect(got).toMatchObject({ kind: "done" });
  expect(phone.scope.resolve(hand.added).get()).toEqual([]);

  const { thread = "" } = got;
  const mine = openThread(phone, thread);
  const given = () => mine.tasks()[0]?.files ?? [];
  await expect.poll(() => given().map(({ name }) => name)).toEqual(["note one.txt", "two.txt"]);
  const [{ save, name } = { save: "", name: "" }] = given();
  const about = new URLSearchParams({ thread, save, path: name });
  const back = await fetch(new URL(`/files?${about}`, url), { headers: { cookie } });
  expect(await back.text()).toBe("note one.txt");
});

test("a task that you plan waits for its time, and the box is empty again", async () => {
  const { open, line } = await makeBoth();
  const phone = await open();
  const when = "2099-01-02T09:30";
  phone.scope.run(hand.change, { input: { for: "plan", text: "say Hello" } });
  phone.scope.run(hand.change, { input: { for: "plan", when } });
  const start = { project: "home", agent: "script" };
  expect(await phone.scope.run(hand.send, { input: { for: "plan", start } })).toMatchObject({
    kind: "done",
  });
  expect(phone.scope.resolve(hand.drafts).get()).toEqual([]);

  const { thread } = JSON.parse((await line(["list", "--json"])).out).threads[0];
  const mine = openThread(phone, thread ?? "plan");
  await expect
    .poll(() => mine.state()?.waiting)
    .toMatchObject([{ text: "say Hello", notBefore: new Date(when).getTime() }]);
});

test("a page shows the blocks of its screens, and hears of each change", async () => {
  const { open, line } = await makeBoth();
  const { scope } = await open();
  const home = hold(scope.resolve(filled({ screen: "home" })));
  const more = hold(scope.resolve(filled({ screen: "more" })));
  const place = hold(scope.resolve(placeOf({ screen: "home" })));
  await line(["send", "a", "say One", "--wait"]);
  await line(["send", "b", "ask Which? | red", "--wait"]);

  await expect.poll(() => home()?.count).toBe(2);
  expect(home()).toMatchObject({ version: 0, isThere: true, hidden: [] });
  expect(more()).toMatchObject({ isThere: false, hidden: [{ id: "b" }] });
  expect(place()).toBe("bottom");

  await scope.run(sheets.see);
  expect(scope.resolve(sheets.file).get()).toMatchObject({ version: 0, by: "turnyard" });
  const save = (text: string, version: number) =>
    scope.run(sheets.save, { input: { text, version } });
  expect(await save("home: [chart]", 0)).toMatchObject({
    kind: "no",
    why: expect.stringContaining("home.1"),
  });
  const text = `home:
  - threads: { project: home, states: [needs you, new], group: agent, fold: [script], lines: 1 }
  - counts: { project: home, states: [new, runs] }
  - counts: { project: all, states: [needs you] }
  - links: { to: [more] }
more:
  - threads: { project: all, states: [rests, new], group: project, fold: [], lines: 2 }
  - button: { name: Say it, project: home, task: say Two }
`;
  expect(await save(text, 0)).toEqual({ kind: "done" });
  await expect.poll(() => home()?.version).toBe(1);

  // What needs you is in a closed group, so it stands above all blocks too.
  expect(home()).toMatchObject({
    by: "my phone",
    hidden: [{ id: "b" }],
    blocks: [
      { groups: [{ name: "script", folded: true, rows: [{ id: "b" }, { id: "a" }] }], lines: 1 },
      {
        counts: [
          { name: "new", count: 1 },
          { name: "runs", count: 0 },
        ],
      },
      { counts: [{ name: "needs you", count: 1 }] },
      { kind: "links", to: ["more"] },
    ],
  });
  expect(place()).toBeUndefined();
  expect(more()).toMatchObject({
    isThere: true,
    blocks: [{ groups: [{ name: "home", rows: [{ id: "a" }] }] }, { name: "Say it" }],
  });

  const back = (version: number, to: "last" | "first" = "last") =>
    scope.run(sheets.back, { input: { to, version } });
  expect(await back(0)).toMatchObject({ kind: "no" });
  expect(await back(1)).toEqual({ kind: "done" });
  await expect.poll(() => home()?.version).toBe(0);
  expect(await back(0, "first")).toEqual({ kind: "done" });
});

test("each tap on a button starts its task in a new thread", async () => {
  const { open, line } = await makeBoth();
  const { scope } = await open();
  const press = (project = "home") =>
    scope.run(hand.press, { input: { name: "Say it", project, task: "say Two" } });

  const one = await press();
  expect(one).toMatchObject({ kind: "done", thread: expect.stringMatching(/^say-two/) });
  const two = await press();
  expect(two.kind === "done" && two.thread).not.toBe(one.kind === "done" && one.thread);
  expect(JSON.parse((await line(["list", "--json"])).out).threads).toHaveLength(2);
  expect(await press("moon")).toMatchObject({ kind: "no" });
});

test("the machines of a screen stay new, while a screen shows them", async () => {
  const { open, line } = await makeBoth();
  const { scope } = await open();
  const view = hold(scope.resolve(yard.view));
  expect(view()).toBeNull();

  const text = "home:\n  - machines\n  - accounts\n";
  await scope.run(sheets.save, { input: { text, version: 0 } });
  await expect.poll(() => view()?.hosts.length).toBe(1);
  await line(["pause"]);
  await expect.poll(() => Boolean(view()?.paused)).toBe(true);
  await line(["resume"]);
  await expect.poll(() => Boolean(view()?.paused)).toBe(false);
});

test("a phone changes the account of a thread, and hears why not", async () => {
  const { open, line } = await makeBoth({ token: TOKEN, more: { own: "sk-ant-api03-own" } });
  await line(["send", "a", "Look", "--agent", "claude", "--at", "2099-01-01T02:00:00"]);
  const phone = await open();
  const { state } = openThread(phone, "a");
  await expect.poll(() => state()?.agent).toBe("claude");

  const use = (account: string) =>
    phone.scope.run(api["thread.tell"], { input: { thread: "a", tap: { kind: "use", account } } });
  expect(await use("other")).toMatchObject({ kind: "no" });
  await use("own");
  await expect.poll(() => state()?.account).toBe("own");
});

test("a phone deletes a thread that rests, and hears why not", async () => {
  const { open, line } = await makeBoth();
  await line(["send", "a", "ask Which? | red | blue; say Bye"]);
  const phone = await open();
  const list = openList(phone);
  await expect.poll(list.shows).toEqual([["needs you", "a"]]);

  const remove = () => phone.scope.run(api["thread.remove"], { input: { thread: "a" } });
  expect(await remove()).toEqual({ kind: "no", why: '"a" works now. Stop it first.' });
  await line(["answer", "a", "red", "--wait"]);
  await expect.poll(remove).toEqual({ kind: "done" });
  await expect.poll(list.shows).toEqual([]);
});

test("a phone moves a thread to another machine, and hears why not", async () => {
  const { open, line } = await makeBoth({ machines: ["box", "ship"] });
  await line(["send", "a", "say Hello", "--wait", "--on", "box"]);
  const phone = await open();
  const { state } = openThread(phone, "a");
  await expect.poll(() => state()?.place).toBe("box");
  const starts = hold(phone.scope.resolve(page.board.starts));
  await expect.poll(() => starts()?.[0]?.machines).toEqual(["box", "ship"]);

  expect(await tap(phone, "a", { kind: "on", host: "moon" })).toMatchObject({ kind: "no" });
  await tap(phone, "a", { kind: "on", host: "ship" });
  await expect.poll(() => state()?.place).toBe("ship");
});

test("a thread shows who started it, and its stop can be for its threads too", async () => {
  const { line, open } = await makeBoth({ preset: FREE });
  const phone = await open();
  const shop = openThread(phone, "shop");
  const child = openThread(phone, "shop.1");

  await line(["send", "shop", "give wait 600s | wait 600s; say Started"]);
  await expect.poll(() => shop.state()).toMatchObject({ children: 2, state: "waits" });
  expect(shop.lines()).toContain("shared");
  // These words are for the agent.
  expect(shop.lines()).not.toContain("outcome");
  await expect.poll(() => child.state()).toMatchObject({ parent: "shop", children: 0 });
  expect(shop.state()?.parent).toBeUndefined();

  expect(await tap(phone, "shop", { kind: "stop", all: true })).toEqual({ kind: "done" });
  await expect.poll(() => shop.state()).toMatchObject({ children: 0, state: "rests" });
  expect(shop.lines().filter((kind) => kind === "back")).toHaveLength(2);
  expect(child.ends()).toHaveLength(1);
});

test("a page reads again when words between servers got lost", async () => {
  const { open, missed } = await makeBoth();
  const list = openList(await open());
  await expect.poll(list.shows).toEqual([]);

  await missed({
    id: "shop",
    rev: 1,
    title: "Fix it",
    project: "home",
    agent: "script",
    role: "agent",
    epoch: 0,
    state: "rests",
    at: 1,
  });
  await expect.poll(list.shows).toEqual([["new", "shop"]]);
});

test("a link that signs in a phone is good after a restart, and only once", async () => {
  const home = await mkdtemp(join(tmpdir(), "turnyard-links-"));
  const first = await makeHouse({ home });
  const { link } = JSON.parse((await first.line(["phone", "mine", "--json"])).out);
  await first.close();

  const second = await makeHouse({ home });
  closers.push(second.close);
  const own = new URL(link);
  const again = new URL(own.pathname + own.search, second.url).href;
  const { cookie } = await enter(second.url, again);
  const phone = await makePhone({ url: second.url, cookie, shelf: makeShelf() });
  closers.push(phone.close);
  await expect.poll(openList(phone).shows).toEqual([]);

  expect((await second.line(["phones"])).out).toContain("mine");
  expect((await enter(second.url, again)).cookie).toBe("");
});

test("two agents write at the same time, and each page shows its own text grow", async () => {
  const { grow, open } = await makeBoth();
  const [a, b] = [openThread(await open(), "a"), openThread(await open(), "b")];
  const both = (one: string, two: string) =>
    grow([
      { thread: "a", text: one },
      { thread: "b", text: two },
    ]);

  await both("One ", "Two ");
  await expect.poll(a.grows).toMatchObject({ text: "One " });
  await expect.poll(b.grows).toMatchObject({ text: "Two " });
  await both("more", "too");
  await expect.poll(a.grows).toMatchObject({ text: "One more" });
  await expect.poll(b.grows).toMatchObject({ text: "Two too" });

  // A piece got lost. The next whole text has it.
  await grow([{ thread: "a", text: "now", whole: "One more here now" }]);
  await expect.poll(a.grows).toMatchObject({ text: "One more here now" });
});

test("the whole text goes out again each 5 seconds while it grows", async () => {
  const clock = makeTestClock({ now: Date.now() });
  const { line, wholes } = await makeBoth({ pace: 2000, clock });
  await line(["send", "a", "say one two three four five six seven"]);
  await expect
    .poll(async () => {
      clock.setTime(clock.currentTimeMillis() + 2000);
      return (await line(["read", "a"])).out;
    })
    .toContain("- done");

  expect(wholes.length).toBeGreaterThan(0);
  expect(wholes.length).toBeLessThan(4);
  expect(wholes.every((text) => "one two three four five six seven".startsWith(text))).toBe(true);
});

/** Made up, in the form of a token of GitHub. */
const LOOKS = `ghp_${"aB3d".repeat(9)}`;

test("you keep a secret on the page, change it, take your yes back, and delete it", async () => {
  const { open, secrets } = await makeBoth();
  const { scope } = await open();
  const view = hold(scope.resolve(chest.view));
  await scope.run(chest.see);
  expect(view()).toEqual({ secrets: [], projects: ["home"] });

  const shop = { name: "SHOP_KEY", text: "a real key 4711", projects: ["home"] };
  const save = (more: object) => scope.run(chest.save, { input: { ...shop, hosts: "", ...more } });
  expect(await save({})).toEqual({
    kind: "no",
    why: expect.stringContaining("at least one address"),
  });
  expect(await save({ hosts: "api.shop.test, pay.shop.test api.shop.test" })).toMatchObject({
    kind: "done",
  });
  expect(view()?.secrets).toMatchObject([
    { name: "SHOP_KEY", hosts: ["api.shop.test", "pay.shop.test"], threads: [] },
  ]);
  expect(JSON.stringify(view())).not.toContain("4711");

  // With an empty field the text stays.
  expect(await save({ text: "", hosts: "api.shop.test" })).toMatchObject({ kind: "done" });
  expect((await secrets())[0]?.hosts).toEqual(["api.shop.test"]);

  const name = { input: { name: "SHOP_KEY" } };
  expect(await scope.run(chest.close, name)).toMatchObject({ kind: "done" });
  expect(await scope.run(chest.remove, name)).toMatchObject({ kind: "done" });
  expect(view()?.secrets).toEqual([]);

  const gone = { kind: "no", why: "This secret is not there any more." };
  expect(await scope.run(chest.close, name)).toEqual(gone);
  expect(await scope.run(chest.remove, name)).toEqual(gone);
});

test("you give a secret to the agent that asks, and your yes goes with it", async () => {
  const { line, open, secret, secrets } = await makeBoth();
  await line(["send", "a", "ask A key? | yes | no; say Bye"]);
  await secret({
    name: "SHOP_KEY",
    text: "the first one",
    hosts: ["pay.shop.test"],
    projects: ["home"],
  });
  const phone = await open();
  const a = openThread(phone, "a");
  await expect.poll(() => a.state()?.question?.ask).toBe("A key?");

  const given = { name: "SHOP_KEY", hosts: "api.shop.test", projects: ["home"] };
  const give = (text: string) =>
    phone.scope.run(chest.give, {
      input: { ...given, text, thread: "a", question: a.state()?.question?.id ?? "" },
    });
  expect(await give("short")).toMatchObject({ kind: "no" });
  expect(a.state()?.question?.ask).toBe("A key?");

  expect(await give("a real key 4711")).toMatchObject({ kind: "done" });
  await expect.poll(a.texts).toEqual(["Bye"]);
  expect((await secrets())[0]?.hosts).toEqual(["api.shop.test", "pay.shop.test"]);
});

test("words with a key in them stop on the page, until you say that they go anyway", async () => {
  const { line, open } = await makeBoth();
  await line(["send", "a", "wait 60s", "--id", "a1"]);
  await line(["send", "a", "say two", "--id", "two"]);
  const phone = await open();
  const a = openThread(phone, "a");
  const held = { kind: "no", isKey: true, why: expect.stringContaining("a token of GitHub") };
  const waiting = () => a.state()?.waiting.map((task) => task.text);
  await expect.poll(waiting).toEqual(["say two"]);

  const text = `say ${LOOKS}`;
  const edit = { kind: "edit", task: "two", text } as const;
  const tell = (anyway?: boolean) =>
    phone.scope.run(page.api["thread.tell"], { input: { thread: "a", tap: edit, anyway } });
  expect(await tell()).toEqual(held);
  expect(waiting()).toEqual(["say two"]);
  expect(await tell(true)).toMatchObject({ kind: "done" });
  await expect.poll(waiting).toEqual([text]);

  const send = (anyway?: boolean) => phone.scope.run(hand.send, { input: { for: "a", anyway } });
  phone.scope.run(hand.change, { input: { for: "a", text } });
  expect(await send()).toMatchObject(held);
  expect(await send(true)).toMatchObject({ kind: "done" });
  await expect.poll(waiting).toEqual([text, text]);
});

test("a phone creates a record, sees what agents write in it, and closes it", async () => {
  const { line, open } = await makeBoth({ preset: TOPICS });
  const phone = await open();
  const { scope } = phone;
  const makes = hold(scope.resolve(page.board.makes));
  const following = hold(scope.resolve(page.board.following));
  const records = hold(scope.resolve(page.board.records));
  const view = hold(scope.resolve(items.view));
  await expect.poll(() => makes()?.map(({ project }) => project)).toContain("home");
  expect(makes()?.[0]).toMatchObject({ entity: "topic", names: ["builder", "reviewer"] });
  // No message starts a thread there.
  expect(following()).toContainEqual({
    project: "home",
    starts: false,
    preset: "team@1",
    epoch: 0,
  });

  const write = (key: string, write: Parameters<typeof items.write.run>[1]["input"]["write"]) =>
    scope.run(items.write, { input: { project: "home", key, write, anyway: false } });
  const text = "@builder\ncomment topic/1 Which bank?";
  const make = { kind: "create", entity: "topic", title: "Pay", text } as const;
  expect(await write("", make)).toEqual({ kind: "done", key: "topic/1" });

  await scope.run(items.look, { input: { project: "home", key: "topic/1" } });
  // It hears each change while you look at it.
  await expect.poll(view).toMatchObject({
    title: "Pay",
    state: "open",
    entries: [{ text }, { by: { kind: "agent", role: "builder" }, text: "Which bank?" }],
    need: expect.any(String),
  });
  await expect.poll(records).toMatchObject([{ key: "topic/1", need: expect.any(String) }]);

  const close = { kind: "transition", record: "topic/1", transition: "close" } as const;
  expect(await write("topic/1", { ...close, saw: "answered", text: "" })).toMatchObject({
    kind: "no",
  });
  expect(await write("topic/1", { ...close, saw: "open", text: "Mine." })).toMatchObject({
    kind: "done",
  });
  await expect.poll(view).toMatchObject({ state: "closed" });
  await expect.poll(records).toMatchObject([{ key: "topic/1", isFinal: true }]);

  await scope.run(items.look, { input: { project: "home", key: "topic/9" } });
  expect(view()).toBe("gone");
  expect((await line(["entity", "home", "topic/1"])).out).toContain("my phone  close: now closed");
});

test("a line for a record that got no answer counts once, and a key in it stops", async () => {
  const { line, open } = await makeBoth({ preset: TOPICS });
  const phone = await open();
  const { scope } = phone;
  await expect.poll(hold(scope.resolve(page.board.makes))).not.toBeNull();
  await line(["entity", "home", "topic", "Pay"]);

  const say = (text: string, anyway = false) => {
    const write = { kind: "comment", record: "topic/1", text } as const;
    return scope.run(items.write, { input: { project: "home", key: "topic/1", write, anyway } });
  };
  // The words are away, and the network too.
  const first = say("Hello").catch(() => "no answer");
  phone.cut();
  if ((await first) === "no answer") await say("Hello");
  const { out } = await line(["entity", "home", "topic/1", "--json"]);
  expect(JSON.parse(out).record.entries).toHaveLength(2);

  const key = `sk-ant-api03-${"a1B2".repeat(20)}`;
  expect(await say(key)).toMatchObject({ kind: "no" });
  expect(await say(key, true)).toMatchObject({ kind: "done" });
});
