import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { makeTestClock } from "@tinkered/core/testing";
import { afterEach, expect, test } from "vite-plus/test";

import { makeHouse } from "./house";
import { CREW, FREE, MAKERS, TOPICS } from "./rights";

// The command line and the API, over a real port.

const closers: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

const house = async (options: Parameters<typeof makeHouse>[0] = {}) => {
  const made = await makeHouse(options);
  closers.push(made.close);
  return made;
};

test("a task that asks: send, answer, list, why, read", async () => {
  const { line } = await house();
  const sent = await line([
    "send",
    "shop",
    "ask Which? | red | blue; push main; say Bye",
    "--wait",
  ]);
  expect(sent).toMatchObject({ code: 10, note: "" });
  expect(sent.out).toContain("? Which?\n  1  red\n  2  blue\n  turnyard answer shop 1");

  expect((await line(["list"])).out).toMatch(/^needs you +shop +ask Which\?/);
  expect((await line(["why", "shop"])).out).toMatch(
    /^It waits for you: Which\?\n.*\n {2}last run: 1 on box, trace \w+/,
  );
  const last = await line(["answer", "shop", "2", "--wait"]);
  expect(last.code).toBe(0);
  expect(last.out).toContain("= blue (ann)");
  expect(last.out).toContain("  push main ...\n  done. Pushed main.\nBye\n");
  expect(last.out).toContain('- done. Done, with "blue".');
  expect((await line(["answer", "shop", "2"])).note).toBe("shop has no open question.\n");

  const { out } = await line(["read", "shop", "--after", "1"]);
  expect(out).toMatch(/^ {2}\(script 1, none, on box\)\n\? Which\?/);
  expect((await line(["why", "shop"])).out).toContain("Nothing waits. Send it a task.");
  expect((await line(["list", "--project", "other"])).out).toBe("No threads yet.\n");
});

test("a new thread follows the preset of its project, in the role that you name", async () => {
  const { line } = await house({ follows: "project-chat" });
  await line(["send", "chat", "say Hello", "--wait"]);
  await line(["send", "work", "say Hello", "--role", "worker", "--wait"]);
  const { threads } = JSON.parse((await line(["list", "--json"])).out);
  expect(threads).toMatchObject([
    { id: "work", role: "worker" },
    { id: "chat", role: "coordinator" },
  ]);

  const wrong = await line(["send", "b", "say Hello", "--role", "boss"]);
  expect(wrong).toMatchObject({ code: 1, note: expect.stringContaining('"boss"') });
  const late = await line(["send", "chat", "say More", "--role", "worker"]);
  expect(late.note).toContain('"chat" has its role, and keeps it.');
  // The preset belongs to the project, so a task cannot name one.
  expect((await line(["send", "c", "say Hello", "--preset", "mission"])).code).toBe(2);
});

test("you read and save a preset", async () => {
  const { line, home } = await house();
  const presets = (await line(["preset"])).out;
  expect(presets).toContain("chat@1  agent\n");
  expect(presets).toContain("cookout@1  builder, reviewer");
  const text = (await line(["preset", "show", "project-chat"])).out;
  expect(text).toContain("maxParallel: 4");

  const path = join(home, "mine.yaml");
  await writeFile(path, text.replace("name: project-chat", "name: mine"));
  expect((await line(["preset", "save", path])).out).toMatch(/^Saved: mine@1\./);
  expect((await line(["preset", "save", path])).out).toMatch(/^It is there already: mine@1\./);
  await writeFile(path, text.replace("maxDepth: 2\n", ""));
  const wrong = await line(["preset", "save", path]);
  expect(wrong).toMatchObject({ code: 1, note: "maxDepth is missing.\n" });
  expect((await line(["preset", "save", join(home, "none")])).code).toBe(1);

  expect((await line(["records"])).out).toContain("preset mine@1 saved");
  expect((await line(["preset", "fly"])).code).toBe(2);
});

test("you read the file of the screens, change it, and go back", async () => {
  const { ask, line, home } = await house();
  const first = (await line(["screens"])).out;
  expect(first).toMatch(/^# Version 0, by turnyard\.\nhome:\n/);
  expect(JSON.parse((await line(["screens", "--json"])).out)).toMatchObject({ version: 0 });

  const path = join(home, "screens.yaml");
  await writeFile(path, first.replace("place: bottom", "place: top"));
  const save = () => line(["screens", "--save", path]);
  expect((await save()).out).toBe("Your screens have version 1.\n");
  expect((await save()).out).toBe("Nothing is different. They have version 1.\n");
  expect((await line(["screens"])).out).toMatch(/^# Version 1, by [^]*place: top/);
  expect((await line(["screens", "--undo"])).out).toBe("Your screens have version 0.\n");
  expect(await line(["screens", "--undo"])).toMatchObject({
    code: 1,
    note: "Nobody changed the screens yet.\n",
  });
  await save();
  const { out } = await line(["screens", "--first", "--json"]);
  expect(JSON.parse(out)).toEqual({ version: 3, isNew: true });

  await writeFile(path, "home: [chart]");
  expect(await save()).toMatchObject({ code: 1, note: expect.stringContaining("no block") });
  expect((await line(["screens", "--save", join(home, "none")])).code).toBe(1);
  expect((await line(["screens", "--undo", "--first"])).code).toBe(2);
  expect((await ask("PUT", "/screens", "{}")).status).toBe(400);
  expect((await ask("POST", "/screens/back", "{}")).status).toBe(400);
});

test("a project follows one preset: with none nothing starts, and you select it once", async () => {
  const { ask, line } = await house({ follows: "" });
  expect((await line(["project"])).out).toContain("home  no preset yet, so nothing starts there\n");
  const task = JSON.stringify({ text: "say Hello", by: "ann" });
  const got = await ask("POST", "/threads/a/tasks", task);
  expect(got.status).toBe(400);
  expect(await got.text()).toContain("turnyard project home --preset <name>. There is: chat");

  const sprint = await line(["project", "home", "--preset", "sprint"]);
  expect(sprint).toMatchObject({
    code: 1,
    note: expect.stringMatching(/^There is no preset "sprint"\. There is: chat, project-chat/),
  });
  expect(await line(["project", "home", "--preset", "chat"])).toMatchObject({
    code: 0,
    out: "home follows chat@1.\n",
  });
  expect((await line(["project"])).out).toContain("home  chat@1\n");
  expect((await line(["records"])).out).toContain("project home follows chat@1");
  expect((await line(["send", "a", "say Hello", "--wait"])).code).toBe(0);

  const late = await line(["project", "home", "--preset", "mission"]);
  expect(late).toMatchObject({ code: 1, note: expect.stringContaining("is a migration") });
  expect((await ask("POST", "/projects/home/preset", "{}")).status).toBe(400);
  expect((await line(["project", "--preset", "chat"])).code).toBe(2);
});

test("you write what each agent of a project reads, and delete what one of them kept", async () => {
  const { ask, line, recall, home } = await house({ preset: CREW, follows: "crew" });
  const none = await line(["project", "home"]);
  expect(none.out).toBe("You wrote no instructions yet.\nAgents kept nothing yet.\n");

  const file = join(home, "told.md");
  await writeFile(file, "Use bun.\nNot npm.\n");
  const save = (...more: string[]) => line(["project", "home", "--instructions", file, ...more]);
  expect((await save()).out).toBe(
    "Saved: version 1. Each thread of home that starts from now on reads it.\n",
  );
  expect((await save()).out).toContain("It is there already: version 1.");
  expect(JSON.parse((await save("--json")).out)).toEqual({ version: 1, isNew: false });
  expect(await line(["project", "home", "--instructions", "/no/file"])).toMatchObject({
    code: 1,
    note: 'There is no file "/no/file".\n',
  });
  expect(await line(["project", "moon", "--instructions", file])).toMatchObject({
    code: 1,
    note: expect.stringContaining('There is no project "moon"'),
  });

  await line(["send", "a", "say Hello", "--wait"]);
  const keep = (key: string, text: string) =>
    recall("a", { kind: "remember", key, bank: "lessons", text, supersedes: [] });
  expect((await keep("1", "One.\nTwo.")).good).toBe(true);
  await keep("2", "Three.");
  expect((await line(["project", "home"])).out).toMatch(
    /^Instructions, version 1:\n {2}Use bun\.\n {2}Not npm\.\nMemories:\n {2}1 {2}lessons {2}active {2}from a\n {6}One\.\n {6}Two\.\n/,
  );

  expect((await line(["project", "home", "--forget", "1"])).out).toBe(
    "The words of memory 1 are gone.\n",
  );
  expect((await line(["project", "home", "--forget", "2", "--json"])).out).toBe("{}\n");
  expect(await line(["project", "home", "--forget", "1"])).toMatchObject({
    code: 1,
    note: "There is no memory 1.\n",
  });
  const left = JSON.parse((await line(["project", "home", "--json"])).out);
  expect(left).toMatchObject({
    instructions: { version: 1 },
    memories: [
      { id: 1, text: "", state: "forgotten" },
      { id: 2, text: "", state: "forgotten" },
    ],
  });
  expect((await line(["records"])).out).toContain("memory 1 of home deleted");
  expect((await ask("PUT", "/projects/home/instructions", "{}")).status).toBe(400);
});

test("a move says where the memories go, and needs a place for each", async () => {
  const { line, recall, preset } = await house({ preset: CREW, follows: "crew" });
  await preset(MAKERS);
  await line(["send", "a", "say Hello", "--wait"]);
  const keep = (key: string, bank: string, text: string) =>
    recall("a", { kind: "remember", key, bank, text, supersedes: [] });
  await keep("1", "lessons", "The builder tests.\nAlways.");
  await keep("2", "tries", "No cache.");
  await keep("3", "notes", "Mine.");
  const move = (...flags: string[]) => line(["project", "home", "--preset", "makers", ...flags]);

  expect((await move("--plan")).out).toBe(
    [
      "home: from crew@1 to makers@1. 1 thread will end. You can read them, and branch them to go on.",
      "Memories:",
      "  lessons  1  stays",
      "  tries  1  needs a place",
      "  notes/builder  1  needs a place",
      "Places: lessons, notes/maker, archive",
      "These name a role that is gone. They stay:",
      "  1  The builder tests.",
      "Give each memory a place: turnyard project home --preset makers@1 --move tries=<place>,notes/builder=<place> --plan",
      "",
    ].join("\n"),
  );
  expect(await move("--migrate")).toMatchObject({
    code: 1,
    note: expect.stringContaining('1 memories of "tries" need a place'),
  });
  expect(await move("--plan", "--move", "tries")).toMatchObject({
    code: 1,
    note: expect.stringContaining('There is no place "".'),
  });

  const where = ["--move", "tries=archive,notes/builder=notes/maker"];
  const plan = await move("--plan", ...where);
  expect(plan.out).toContain("  notes/builder  1  goes to notes/maker\n");
  expect(plan.out).toContain(
    "To do it: turnyard project home --preset makers@1 --move tries=archive,notes/builder=notes/maker --migrate\n",
  );
  expect(await move("--migrate", ...where)).toMatchObject({
    code: 0,
    out: "home moved from crew@1 to makers@1. 1 thread ended.\n",
  });
  expect((await line(["project", "home"])).out).toContain("  3  notes/maker  active  from a\n");
});

test("a project moves to another preset, with a plan first", async () => {
  const { ask, line } = await house({ follows: "chat" });
  await line(["send", "a", "say Hello", "--wait"]);
  await line(["send", "b", "ask Which? | red", "--wait"]);
  const move = (...flags: string[]) =>
    line(["project", "home", "--preset", "project-chat", ...flags]);

  const open = await move("--plan");
  expect(open.out).toBe(
    "home: from chat@1 to project-chat@1. These must be over first:\n  b  needs you  ask Which? | red\n",
  );
  expect(await move("--migrate")).toMatchObject({
    code: 1,
    note: expect.stringContaining("These threads are not over yet:\nb: needs you"),
  });

  await line(["answer", "b", "1", "--wait"]);
  const plan = await move("--plan");
  expect(plan.out).toContain("home: from chat@1 to project-chat@1. 2 threads will end.");
  expect(plan.out).toContain("turnyard project home --preset project-chat@1 --migrate");
  expect(await move("--migrate")).toEqual({
    code: 0,
    note: "",
    out: "home moved from chat@1 to project-chat@1. 2 threads ended.\n",
  });
  expect((await line(["records"])).out).toContain("project home moved from chat@1 to");

  const late = await line(["send", "a", "say More"]);
  expect(late).toMatchObject({ code: 1, note: expect.stringContaining('"a" ended when "home"') });
  // You can go on from it in a new one, which has the new preset.
  expect((await line(["branch", "a", "a2", "say More", "--wait"])).code).toBe(0);
  expect((await line(["list", "--json"])).out).toMatch(/"id":"a2"[^}]*"role":"coordinator"/);

  expect((await ask("GET", "/projects/home/migration")).status).toBe(400);
  expect((await ask("POST", "/projects/home/migration", "{}")).status).toBe(400);
  const one = await line(["project", "home", "--preset", "chat", "--migrate", "--json"]);
  expect(JSON.parse(one.out)).toMatchObject({ to: "chat@1", ends: 1 });
});

test("records: create, read, write a line, change the state, and the list", async () => {
  const { ask, line } = await house({ preset: TOPICS });
  const entity = (...words: string[]) => line(["entity", "home", ...words]);
  expect((await entity()).out).toBe("You can create: topic (open).\n");
  expect((await line(["entity", "nowhere"])).out).toContain("has no records");

  const made = await entity("topic", "Pay", "@builder\ncomment topic/1 Which bank?", "--id", "a");
  expect(made).toMatchObject({ code: 0, out: "Written: topic/1.\n" });
  // The same id is the same record.
  await entity("topic", "Pay", "@builder\ncomment topic/1 Which bank?", "--id", "a");
  await expect.poll(async () => (await entity()).out).toContain("    it needs you: ");
  expect((await entity()).out.split("\n")[0]).toBe("topic/1  open  Pay");

  const one = await entity("topic/1");
  expect(one.code).toBe(10);
  expect(one.out).toContain("2  builder (in home-topic-1-builder)\n    Which bank?\n");
  expect(one.out).toContain("You can: answer (then answered), close (then closed).");
  expect(one.out).toContain("A line can start: @builder, @reviewer.");

  expect((await entity("topic/1", "The", "first", "one")).out).toBe("Written: topic/1.\n");
  expect(await entity("topic/1", "--transition", "reopen")).toMatchObject({
    code: 1,
    note: expect.stringContaining('"reopen" is not for you there'),
  });
  expect((await entity("topic/1", "Done.", "--transition", "close", "--json")).out).toBe(
    '{"record":"topic/1"}\n',
  );
  const closed = await entity("topic/1", "--json");
  expect(closed.code).toBe(0);
  expect(JSON.parse(closed.out).record).toMatchObject({ state: "closed", ways: [] });
  expect(JSON.parse((await entity("--json")).out).records).toHaveLength(1);

  expect(await entity("topic/9")).toMatchObject({ code: 1 });
  expect((await ask("POST", "/projects/home/entities", "{}")).status).toBe(400);
  const key = JSON.stringify({ text: `sk-ant-api03-${"a1B2".repeat(20)}` });
  const path = "/projects/home/entities/topic/1/comments";
  expect((await ask("POST", path, key)).status).toBe(422);
});

test("a task is done only when its check passes", async () => {
  const { line, ask } = await house();
  const sent = await line(["send", "a", "say Hello", "--check", "ls made", "--wait"]);
  expect(sent.out).toContain("The check fails before the work: ls made");
  expect(sent.code).toBe(10);
  expect(sent.out).toContain("its check still fails: ls made");

  const text = JSON.stringify({ text: "say Bye", check: "true" });
  expect((await ask("POST", "/threads/b/tasks", text)).status).toBe(200);
  await expect
    .poll(async () => (await line(["read", "b"])).out)
    .toContain("- skipped. Nobody worked on it.");

  const quiet = await line(["send", "c", "--check", "ls"]);
  expect(quiet.code).not.toBe(0);
  // Each check is a container of its own.
}, 60_000);

test("a list that waits: edit, move, drop, stop, go", async () => {
  const { line } = await house();
  const id = (name: string) => ["--id", name];
  await line(["send", "a", "wait 60s", ...id("a1")]);
  expect((await line(["send", "a", "say two", ...id("a2")])).out).toBe(
    "Sent to a. The task is a2.\n",
  );
  await line(["send", "a", "say three", ...id("a3")]);
  await line(["send", "a", "say four", ...id("a4")]);
  expect((await line(["edit", "a", "a2", "say", "zwei"])).out).toBe("Changed.\n");
  expect((await line(["move", "a", "a3", "--before", "a2"])).out).toBe("Moved.\n");
  expect((await line(["drop", "a", "a4"])).out).toBe("Dropped.\n");
  expect((await line(["drop", "a", "a4"])).code).toBe(1);
  expect((await line(["why", "a"])).out).toContain("It works now, on box.");

  // The one place is taken.
  await line(["send", "b", "say b", ...id("b1")]);
  expect((await line(["why", "b"])).out).toBe(
    "It waits for a free place.\n  box: 1 of 1 places taken\n    a  wait 60s\n",
  );

  expect((await line(["stop", "a"])).out).toBe("Stopped a.\n");
  await expect.poll(async () => (await line(["why", "a"])).out).toContain("Someone stopped it.");
  expect((await line(["go", "a"])).out).toBe("a goes on.\n");
  expect((await line(["send", "a", "say two", ...id("a2"), "--wait"])).code).toBe(0);
  const { out } = await line(["read", "a", "--json"]);
  const words = out
    .split("\n")
    .flatMap((row) => /"kind":"text","text":"(\w+)"/.exec(row)?.[1] ?? []);
  expect(words).toEqual(["three", "zwei"]);
});

test("a thread starts other ones: read, and stop all of them", async () => {
  const { line } = await house({ preset: FREE });
  // It waits for the results too.
  const { code, out } = await line(["send", "a", "give say Uno; say Started", "--wait"]);
  expect(code).toBe(0);
  expect((await line(["list"])).out.match(/^rests/gm)).toHaveLength(2);
  expect(out).toContain("+ a.1 (agent, script) say Uno\n");
  expect(out).toContain("  a.1: done\n> The results of a.1\n");

  await line(["send", "b", "give wait 600s; say Started"]);
  await expect.poll(async () => (await line(["read", "b"])).out).toContain("- done.");
  expect((await line(["why", "b"])).out).toMatch(/^It waits for its threads: b.1\n/);
  expect((await line(["stop", "b", "--all"])).code).toBe(0);
  await expect.poll(async () => (await line(["read", "b.1"])).out).toContain("- stopped.");
  await expect.poll(async () => (await line(["read", "b"])).out).toContain("  b.1: stopped\n");
});

test("you choose the account that pays for a thread", async () => {
  const { line } = await house({ more: { own: "sk-ant-api03-own" } });
  await line(["send", "a", "Look", "--agent", "claude", "--at", "2099-01-01T02:00:00"]);
  expect((await line(["use", "a", "own"])).out).toBe("own pays for a, from the next run on.\n");
  expect((await line(["use", "a", "other"])).note).toBe(
    'The project "home" has no account "other". It has: work, own.\n',
  );
  expect((await line(["use", "b", "own"])).note).toBe('There is no thread "b".\n');

  await line(["send", "b", "say hi", "--agent", "script"]);
  expect((await line(["use", "b", "own"])).note).toBe('The agent "script" has no account.\n');
});

test("a task can wait for its time, or fail and wait longer", async () => {
  const { line } = await house();
  await line(["send", "late", "say hi", "--at", "2099-01-01T02:00:00"]);
  expect((await line(["why", "late"])).out).toMatch(/^It waits until .*2:00:00/);
  expect((await line(["send", "soon", "say hi", "--at", "02:00"])).code).toBe(0);
  expect((await line(["why", "soon"])).out).toMatch(/^It waits until .*2:00:00/);
  expect((await line(["send", "bad", "say hi", "--at", "noon"])).note).toBe(
    '"noon" is not a time, such as 02:00.\n',
  );

  await line(["send", "x", "fail No disk."]);
  await expect.poll(async () => (await line(["why", "x"])).out).toMatch(/^Try 1 failed\. The next/);
  expect((await line(["read", "x"])).out).toContain("! No disk. (try 1)");
});

test("the words grow for someone who looks, and a terminal hears the state", async () => {
  const { line, traces } = await house({ pace: 30, rule: "ask" });
  const looks = await line(["send", "a", "say one two three; push main", "--wait"], {
    looks: true,
  });
  expect(looks.code).toBe(10);
  expect(looks.out).toContain("one two three\n");
  expect(looks.note).toContain("two ");
  expect(looks.note).toContain("7501;state=working:app=turnyard");
  expect(looks.note).toContain("7501;state=blocked:kind=question:app=turnyard");

  expect(await line(["answer", "a", "maybe"])).toMatchObject({
    code: 1,
    note: "Pick one of: yes, no\n",
  });
  expect((await line(["answer", "a", "yes", "--wait"], { looks: true })).note).toContain(
    "7501;state=done",
  );
  // The words of a task are never in a trace.
  await expect.poll(traces).toContain('"name":"harness.callOutside"');
  expect(await traces()).toContain('"name":"host.run"');
  expect(await traces()).not.toContain("three");
});

test("words with control characters can not play with your terminal", async () => {
  const { line } = await house();
  const bad = "say A\u001b]52:QQ==\u0007B\u009b2JC\rD\tE";
  const got = await line(["send", "a", bad, "--wait"], { looks: true });
  expect(got.out).toContain("\nA]52:QQ==B2JCD\tE\n");
  expect(got.note).not.toContain("\u0007");
});

test("wrong words, a wrong key, and no server", async () => {
  const { line } = await house();
  expect(await line(["help"])).toMatchObject({
    code: 0,
    note: expect.stringContaining("--follow"),
  });

  for (const argv of [["dance"], ["send", "a"], ["list", "--dance"]]) {
    expect((await line(argv)).code).toBe(2);
  }
  expect((await line(["read", "a", "--after", "x"])).note).toBe("--after needs a number.\n");
  expect((await line(["read", "nobody", "--follow"])).note).toBe('There is no "nobody".\n');
  expect((await line(["list"], { key: "no" })).note).toBe("The key is missing or wrong.\n");
  expect((await line(["list"], { url: "http://127.0.0.1:1" })).note).toBe(
    "The server did not answer. Is it on?\n",
  );
});

test("the API says what is wrong", async () => {
  const { ask } = await house();
  const says = async (...of: Parameters<typeof ask>) => {
    const got = await ask(...of);
    const { why }: { why: string } = await got.json();
    return `${got.status} ${why}`;
  };
  expect(await says("GET", "/threads/a/dance")).toBe("404 There is no such call.");
  expect(await says("GET", "/threads/%", undefined)).toBe("400 This is not JSON, or not a path.");
  expect(await says("POST", "/threads/a/tasks", "{")).toMatch(/^400 This is not JSON/);
  expect(await says("POST", "/threads/a/tasks", "{}")).toBe("400 A task needs words.");
  expect(await says("POST", "/threads/a/answers", "{}")).toMatch(/^400 .*question/s);
  expect(await says("POST", "/threads/a/stop")).toBe('404 There is no thread "a".');
  expect(await says("GET", "/threads/a")).toBe('404 There is no "a".');
  expect(await says("GET", "/threads/a/why")).toBe('404 There is no "a".');
  expect(await says("GET", "/threads/a/lines?after=-1")).toMatch(/^400 "-1" is not the number/);

  const twice = { "idempotency-key": "one" };
  const task = JSON.stringify({ text: "say hi" });
  expect(await (await ask("POST", "/threads/a/tasks", task, twice)).json()).toMatchObject({
    kind: "step",
    task: "one",
  });
  expect(await (await ask("POST", "/threads/a/tasks", task, twice)).json()).toMatchObject({
    kind: "same",
  });
});

test("a page that comes back goes on after its last line, and a quiet line stays open", async () => {
  const clock = makeTestClock({ now: 1_000_000 });
  const { ask } = await house({ clock });
  await ask("POST", "/threads/a/tasks", JSON.stringify({ text: "say hi" }));
  const lines = async (): Promise<{ lines: unknown[] }> =>
    (await ask("GET", "/threads/a/lines")).json();
  await expect.poll(async () => (await lines()).lines.length).toBe(4);

  const got = await ask("GET", "/threads/a/lines", undefined, {
    accept: "text/event-stream",
    "last-event-id": "3",
  });
  const from = got.body?.getReader();
  const next = async () => new TextDecoder().decode((await from?.read())?.value);
  expect(await next()).toMatch(/^id: 4\ndata: \{/);
  const quiet = next();
  for (let i = 0; i < 20; i += 1) {
    clock.setTime(clock.currentTimeMillis() + 1000);
    await Bun.sleep(5);
  }
  expect(await quiet).toBe(": still here\n\n");
  await from?.cancel();
  // Time stands still in this house. So it moves while the house closes.
  closers.unshift(async () => {
    const timer = setInterval(() => clock.setTime(clock.currentTimeMillis() + 1000), 5);
    setTimeout(() => clearInterval(timer), 500);
  });
});

test("you keep a secret from a pipe, and nobody shows its text again", async () => {
  const { ask, line, records } = await house();
  expect((await line(["secrets"])).out).toBe("No secrets yet.\n");

  const places = ["--host", "api.shop.test", "--project", "home"];
  const pipe = "a real key 4711\n";
  const keep = await line(["secret", "SHOP_KEY", ...places], { pipe });
  expect(keep).toMatchObject({ code: 0, out: "SHOP_KEY is kept, for api.shop.test.\n" });
  expect((await line(["secrets"])).out).toBe("SHOP_KEY\n    for api.shop.test, in home\n");

  const more = ["secret", "SHOP_KEY", "--keep", "--host", "pay.shop.test"];
  expect((await line(more)).out).toBe("SHOP_KEY is changed, for pay.shop.test.\n");
  const { out } = await line(["secrets", "--json"]);
  expect(JSON.parse(out).secrets).toMatchObject([{ hosts: ["pay.shop.test"], by: "ann" }]);
  expect(out + JSON.stringify(await records())).not.toContain("4711");

  const wrong = await line(["secret", "shop", ...places], { pipe });
  expect(wrong).toMatchObject({ code: 1, note: expect.stringContaining("only big letters") });
  expect((await ask("PUT", "/secrets/SHOP_KEY", "[]")).status).toBe(400);

  const close = ["secret", "SHOP_KEY", "--close"];
  expect((await line(close)).out).toBe("Each yes for SHOP_KEY is over.\n");
  expect((await line(["secret", "SHOP_KEY", "--remove"])).out).toContain("SHOP_KEY is gone.");
  for (const last of ["--close", "--remove"]) {
    expect((await line(["secret", "SHOP_KEY", last])).code).toBe(1);
  }
});

test("a task, an answer and a change with a key in them stop, until you say anyway", async () => {
  const { ask, line } = await house();
  // Made up, in the form of GitHub.
  const text = `say ghp_${"aB3d".repeat(9)}`;
  const stops = { code: 1, note: expect.stringContaining("a token of GitHub") };

  const held = await line(["send", "a", text]);
  expect(held).toMatchObject(stops);
  expect(held.note).toContain("--anyway");
  expect((await line(["list"])).out).not.toContain("ghp_");
  expect((await line(["send", "a", text, "--anyway", "--wait"])).code).toBe(0);

  const got = await ask("POST", "/threads/b/tasks", JSON.stringify({ text }));
  expect(got.status).toBe(422);
  expect(await got.json()).toEqual({ isKey: true, why: expect.stringContaining("not sent") });

  await line(["send", "b", "ask Which?; say Bye", "--wait"]);
  expect(await line(["answer", "b", text])).toMatchObject(stops);
  expect((await line(["answer", "b", text, "--anyway", "--wait"])).code).toBe(0);
});
