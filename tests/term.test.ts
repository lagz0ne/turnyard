import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, expect, test } from "vite-plus/test";

import { seat } from "@/term/seat";
import { lineShape } from "@/thread/shapes";

import { makeHouse } from "./house";
import { CREW } from "./rights";
import { makeScreen } from "./screen";

// The terminal app and the server, over a real port.

const closers: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0).toReversed()) await close();
});

const begin = async (options: Parameters<typeof makeHouse>[0] = {}) => {
  const house = await makeHouse(options);
  closers.push(house.close);

  const open = async (more: Partial<Parameters<typeof makeScreen>[0]> = {}) => {
    const screen = await makeScreen({ url: house.url, key: "the key", ...more });
    closers.push(screen.close);
    return screen;
  };
  /** What somebody said in this thread, and who. */
  const said = async (thread: string) => {
    const { out } = await house.line(["read", thread, "--json"]);
    const lines = out.trim().split("\n");
    return lines.flatMap((one) => {
      const { body } = lineShape.parse(JSON.parse(one));
      if (body.kind === "task") return [[body.task.text, body.task.by]];
      return body.kind === "answer" ? [[body.value, body.by]] : [];
    });
  };
  return { ...house, open, said };
};

test("you open a thread, give it a task, and go back", async () => {
  const { line, open, said } = await begin();
  await line(["send", "a", "say Hello", "--wait"]);
  const { sees, press, type } = await open({ width: 120 });
  await sees(/\* say Hello\s+new · a · script/);

  await press("RETURN");
  await sees(/│ say Hello[^]+Hello[^]+- done/);
  await type("say **Bye**");
  await press("j", { ctrl: true });
  await type("say More");
  await press("RETURN");
  await sees(/rests · script[^]+Bye +\n[^]+More[^]+- done/);
  expect((await said("a")).at(-1)).toEqual(["say **Bye**\nsay More", "ann"]);

  // The list hears of the end a moment after the thread. You saw it, so it is not new any more.
  await sees(/new · a · script/);
  await press("ESCAPE");
  await sees(/ {2}say Hello\s+rests · a/);
});

test("a question: you pick a choice, or write your own words", async () => {
  const { line, open, said } = await begin();
  await line(["send", "a", "ask Which one? | red | blue; say Good; ask Why?; say Fine"]);
  const { sees, press, type, news } = await open({ width: 120 });
  await sees(/\? ask Which[^]+needs you · Which one\?/);
  expect(news.at(-1)).toEqual({
    title: "(1) Turnyard",
    message: "Which one?",
    state: "blocked",
    kind: "question",
  });

  await press("RETURN");
  await sees(/Which one\?[^]+red[^]+blue[^]+In your own words/);
  await press("ARROW_DOWN");
  await press("RETURN");
  await sees(/│ blue[^]+Why\?[^]+Your answer/);
  await type("Because");
  await press("RETURN");
  await sees(/│ Because[^]+Fine[^]+- done/);
  await expect.poll(() => news.at(-1)?.state).toBe("idle");
  expect((await said("a")).slice(1)).toEqual([
    ["blue", "ann"],
    ["Because", "ann"],
  ]);
});

test("the mark stays on its thread when the list changes", async () => {
  const { line, open } = await begin();
  await line(["send", "a", "say One", "--wait"]);
  await line(["send", "b", "say Two", "--wait"]);
  const { sees, press } = await open();
  await sees(/▶ \* say Two[^]+\* say One/);
  await press("ARROW_DOWN");
  await sees(/▶ \* say One/);

  await line(["send", "c", "say Three", "--wait"]);
  await sees(/say Three[^]+▶ \* say One/);
  await press("RETURN");
  await sees(/│ say One[^]+- done/);
});

test("your own words in place of a choice, and one step back", async () => {
  const { line, open } = await begin();
  await line(["send", "a", "ask Which one? | red | blue; say Fine"]);
  const { sees, press, type } = await open();
  await sees("needs you");
  await press("RETURN");
  await sees("In your own words");
  for (const key of ["ARROW_DOWN", "ARROW_DOWN", "RETURN"] as const) await press(key);
  await sees("Your answer");
  await press("ESCAPE");
  await sees(/red[^]+blue/);

  for (const key of ["ARROW_DOWN", "ARROW_DOWN", "RETURN"] as const) await press(key);
  await sees("Your answer");
  await type("green");
  await press("RETURN");
  await sees(/│ green[^]+Fine/);
});

test("you select the preset of a project, and a new thread follows it", async () => {
  const { open, line } = await begin({ follows: "" });
  const { sees, press, type } = await open();
  await sees("+ New thread");
  await press("RETURN");
  await sees(/home · no preset yet/);
  await press("p", { ctrl: true });
  await sees(/home follows chat[^]+home follows project-chat[^]+home follows mission/);
  await press("ARROW_DOWN");
  await press("RETURN");
  await sees(/home · project-chat@1/);

  await type("Look at it");
  await press("RETURN");
  await sees(/You said: Look at it[^]+- done/);
  expect((await line(["list"])).out).toMatch(/look-at-it-\w{4}/);
});

/** Goes down to this line of the menu, and takes it. */
const choose = async (at: Awaited<ReturnType<typeof makeScreen>>, name: string) => {
  const { press, sees, shows } = at;
  await press("p", { ctrl: true });
  await sees("What to do");
  for (let i = 0; i < 20 && !(await shows()).includes(`▶ ${name}`); i += 1) {
    await press("ARROW_DOWN");
  }
  await press("RETURN");
};

test("you move a project to another preset, with a plan first", async () => {
  const { open, line } = await begin({ follows: "chat" });
  await line(["send", "a", "ask Which? | red", "--wait"]);
  const screen = await open({ width: 120 });
  const { sees, press } = screen;
  await sees(/needs you · Which/);
  await press("ARROW_UP");
  await press("RETURN");
  await sees(/home · chat@1/);

  // A thread that is open stops it.
  await choose(screen, "Move home to another");
  await sees(/home to project-chat@1/);
  await press("RETURN");
  await sees(/Open a [^]+It must be over first: needs you, ask Which\?/);
  await press("ESCAPE");
  await sees(/What do you want done/);
  await line(["answer", "a", "1", "--wait"]);

  await choose(screen, "Move home to another");
  await sees(/home to project-chat@1/);
  await press("RETURN");
  await sees(/Move home from chat@1 to project-chat@1[^]+Threads that end: 1/);
  await press("RETURN");
  await sees(/home · project-chat@1/);

  await press("ESCAPE");
  await sees(/^(?![^]*What do you want done)/);
  await press("ARROW_DOWN");
  await press("RETURN");
  await sees(/ended when home moved to project-chat@1/);
  await sees(/^(?![^]*The next task)/);
});

test("memories with no place in the new preset stop the move, and it says what to do", async () => {
  const { open, line } = await begin({ preset: CREW, follows: "crew" });
  await line(["send", "a", "keep lessons Tests need Docker.", "--wait"]);
  const screen = await open({ width: 140 });
  await screen.sees(/New thread/);
  await screen.press("ARROW_UP");
  await screen.press("RETURN");
  await screen.sees(/home · crew@1/);

  await choose(screen, "Move home to another");
  await screen.sees(/home to chat@1/);
  await screen.press("RETURN");
  await screen.sees(/Memories need a place: lessons/);
  await screen.sees(/turnyard project home --preset chat@1 --plan/);
});

test("the tasks that wait: change one, move it up, drop it, then stop", async () => {
  const { line, open, said } = await begin();
  await line(["send", "a", "say One; wait 60s"]);
  await line(["send", "a", "say Two"]);
  await line(["send", "a", "say Three"]);
  const screen = await open({ width: 120 });
  const { sees, type, press } = screen;
  await sees(/> say One/);
  await press("RETURN");
  await sees(/runs · script[^]*2 wait: say Two/);

  await choose(screen, "Move a task up");
  await sees("2 wait: say Three");
  await choose(screen, "Change a task");
  await sees(/│ say Three +│/);
  await type(" and Four");
  await press("RETURN");
  await sees("2 wait: say Three and Four");
  await choose(screen, "Drop a task");
  await sees("1 wait: say Two");

  await choose(screen, "Tell it immediately");
  await sees(/│ Tell it immediately +│/);
  await type("say Quick");
  await press("RETURN");
  await sees("│ say Quick");
  await choose(screen, "Stop");
  await sees(/stopped · script/);
  await choose(screen, "Go on");
  await sees(/│ say Two[^]+Two/);
  expect((await said("a")).map(([text]) => text)).not.toContain("say Three and Four");
});

test("a change that you leave stays as it was", async () => {
  const { line, open } = await begin();
  await line(["send", "a", "wait 60s"]);
  await line(["send", "a", "say Two"]);
  const screen = await open();
  await screen.scope.run(seat.open, { input: { thread: "a" } });
  await screen.sees("1 wait: say Two");
  const works = { title: "Turnyard", message: "wait 60s", state: "working" };
  await expect.poll(() => screen.news.at(-1)).toEqual(works);

  await choose(screen, "Change a task");
  await screen.sees(/│ say Two +│/);
  await screen.press("ESCAPE");
  await screen.sees(/│ The next task +│/);
  await line(["stop", "a"]);
});

test("what you wrote waits for the next time, and for the server", async () => {
  const { line, open } = await begin();
  await line(["send", "a", "say Hello", "--wait"]);
  const first = await open();
  await first.scope.run(seat.open, { input: { thread: "a" } });
  await first.sees("The next task");
  await first.type("say Later");
  await first.sees(/│ say Later/);
  await first.close();
  closers.pop();

  const next = await open({ shelf: first.shelf });
  await next.scope.run(seat.open, { input: { thread: "a" } });
  await next.sees(/│ say Later/);
  await next.press("RETURN");
  await next.sees(/Later[^]+- done/);
});

test("with a wrong key you see nothing, and why", async () => {
  const { line, open } = await begin();
  await line(["send", "a", "say Secret", "--wait"]);
  const { sees, shows } = await open({ key: "no" });
  await sees("The server does not know this key.");
  expect(await shows()).not.toContain("Secret");
});

test("when the server goes away, you see it, and your words stay", async () => {
  const { line, open } = await begin();
  await line(["send", "a", "say Hello", "--wait"]);
  const { scope, sees, type, press, cut } = await open();
  await scope.run(seat.open, { input: { thread: "a" } });
  await sees("- done");
  await type("say More");

  cut();
  await sees("No connection.");
  await press("RETURN");
  await sees(/No answer from the server[^]+│ say More/);
});

test("a thread that is not there", async () => {
  const { open } = await begin();
  const { scope, sees } = await open();
  await scope.run(seat.open, { input: { thread: "none" } });
  await sees('There is no thread "none".');
});

test("what you mark with the mouse is copied", async () => {
  const { line, open } = await begin();
  await line(["send", "a", "say Hello there", "--wait"]);
  const { scope, sees, shows, mockMouse, copied } = await open();
  await scope.run(seat.open, { input: { thread: "a" } });
  await sees("- done");

  const rows = (await shows()).split("\n");
  const y = rows.findIndex((row) => row.startsWith(" Hello there"));
  await mockMouse.drag(1, y, 6, y);
  await expect.poll(() => copied.at(-1)).toMatch(/^Hello/);
});

test("the blocks of a screen: a group that opens, a button, another screen, and the way back", async () => {
  const { line, open, home } = await begin();
  await line(["send", "a", "say One", "--wait"]);
  await line(["send", "b", "ask Which? | red", "--wait"]);
  const { sees, press } = await open();
  await sees("+ New thread");

  const path = join(home, "screens.yaml");
  const text = `home:
  - text: { text: Good morning }
  - counts: { project: all, states: [needs you, runs] }
  - machines
  - accounts
  - threads: { project: all, states: [needs you, new], group: project, fold: [home], lines: 1 }
  - links: { to: [machines, more] }
more:
  - button: { name: Say it, project: home, task: say Two }
`;
  await writeFile(path, text);
  await line(["screens", "--save", path]);

  // What needs you is never in a closed group only.
  await sees(/Good morning\s+1 needs you · 0 runs\s+\S+: \d of \d+ work/);
  await sees(/\? ask Which[^]+\+ home \(2\)\s+Open it[^]+Open more[^]+Take the last change/);
  await press("ARROW_DOWN");
  await press("RETURN");
  await sees(/- home \(2\)[^]+say One/);
  await press("RETURN");
  await sees(/\+ home \(2\)/);

  await press("ARROW_DOWN");
  await press("RETURN");
  await sees(/Say it\s+home: say Two[^]+esc first screen/);
  await press("ESCAPE");
  await sees("Good morning");
  await press("RETURN");
  await sees("Say it");
  await press("ARROW_DOWN");
  await press("RETURN");
  await sees(/│ say Two[^]+Two/);
  await press("ESCAPE");

  await sees("Say it");
  await press("ARROW_DOWN");
  await press("RETURN");
  await sees(/There is no screen "more"/);
  await press("ESCAPE");
  await sees("+ New thread");
});

test("words with a key in them go only when you press Enter again", async () => {
  const { line, open, said } = await begin();
  await line(["send", "a", "say Hello; ask Why?; say Bye", "--wait"]);
  const { sees, press, type } = await open({ width: 160 });
  await sees(/\? say Hello/);
  await press("RETURN");
  await sees(/Your answer/);

  // Made up, in the form of GitHub.
  const key = `ghp_${"aB3d".repeat(9)}`;
  await type(key);
  await press("RETURN");
  await sees(/a token of GitHub[^]+Enter\s[^]*again to send it anyway/);
  expect(await said("a")).toHaveLength(1);
  await press("RETURN");
  await sees(/- done/);
  expect((await said("a")).at(-1)).toEqual([key, "ann"]);

  await type(`say ${key}`);
  await press("RETURN");
  await sees(/a token of GitHub[^]+Enter\s[^]*again to send it anyway/);
  await press("RETURN");
  await expect.poll(async () => (await said("a")).at(-1)).toEqual([`say ${key}`, "ann"]);
});
