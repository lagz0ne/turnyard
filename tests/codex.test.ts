import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, expect, test } from "vite-plus/test";

import { signIn } from "./chatgpt";
import {
  begin as beginWith,
  closeAll,
  closers,
  breakPlace,
  containers,
  makeRepo,
  type Options,
  slow,
  watchWords,
} from "./coder";
import { makeCodexModel } from "./codex-model";
import { SPELL } from "./model";

// The real Codex, with a model that plays a script. So each test shows what the program does, and
// costs nothing.

afterEach(closeAll);

const KEY = "sk-proj-false";

const begin = async (options: Options = {}) => {
  const model = makeCodexModel();
  closers.push(model.close);
  const all = await beginWith({ claude: model.url, agent: "codex", token: KEY, ...options });
  return { ...all, model };
};

test("it works on the files of its thread, and the thread shows each step", slow, async () => {
  const { model, house, folder, send } = await begin({ repo: await makeRepo() });

  const { code, out } = await send(
    "a",
    `run touch one; write new.txt hello; run ls /none; run echo "it's $HOME"; say Bye`,
  );

  expect(out).toContain("- done. Bye");
  expect(code).toBe(0);
  expect(out).toMatch(/\(codex 0\.\d+\.\d+, [\w.-]+, on box, work pays\)/);
  expect(out).toContain("Bash touch one: ");
  expect(out).toContain("Write new.txt: hello");
  expect(out).toContain("Bash ls /none: failed. ");
  expect(out).toContain("it's /home/agent");
  expect(out).toContain("(tokens: 1050 new, 15000 from the cache, 200 written, context 3210)");
  expect((await readdir(folder("a"))).toSorted()).toEqual([".git", "a.txt", "new.txt", "one"]);
  // The model got the sign-in from the gate, and nothing else was called.
  expect([...model.keys]).toEqual([`Bearer ${KEY}`]);
  expect([...model.paths]).toEqual(["/v1/responses"]);
  expect(containers(house.home)).toBe("");
});

test("you see what it does, while it does it", slow, async () => {
  const { house, send } = await begin();

  const { out } = await send("a", "run ls /gate; think I look at it first.; say Bye");

  expect(out).toContain("Bye");
  expect(house.does).toContain("Bash ls /gate");
  expect(house.does).toContain("Thinks");
  expect(house.does).toContain("I look at it first.");
});

test("you see its words while the model writes them", slow, async () => {
  const { house, send } = await begin();
  await send("a", "say Hi");
  const words = await watchWords(house, "a");

  const { out } = await send("a", "spell one two three four five six seven eight");

  expect(out).toContain("one two three four five six seven eight");
  expect(words.map(({ text }) => text).join("")).toBe("one two three four five six seven eight");
  const [first, last] = [words[0]?.at ?? 0, words.at(-1)?.at ?? 0];
  expect(last - first).toBeGreaterThan(4 * SPELL);
});

test("it works on a ChatGPT plan, and its container has no sign-in", slow, async () => {
  const { model, house, folder, send } = await begin();
  const account = join(house.home, "accounts", "work");
  await rm(account);
  const pass = await signIn(account, 864_000);

  const { code, out } = await send("a", "run env > seen; run cat ~/.codex/* >> seen; say Bye");
  expect(out).toContain("- done. Bye");
  expect(code).toBe(0);
  expect([...model.keys]).toEqual([`Bearer ${pass}`]);
  expect([...model.paths]).toEqual(["/plan/responses"]);
  const seen = await readFile(join(folder("a"), "seen"), "utf8");
  expect(seen).toContain("TURNYARD_PASS");
  expect(seen).not.toContain(pass);
  expect(seen).not.toContain("acct-1");
});

test("a question holds no program, and the answer goes on in the same session", slow, async () => {
  const { model, house, folder, send, answer } = await begin();
  const first = await send("a", "run echo x >> log; ask Which? | red | blue; say Bye");
  expect(first).toMatchObject({ code: 10 });
  expect(first.out).toContain("? Which?\n  1  red\n  2  blue\n");
  expect(containers(house.home)).toBe("");

  const second = await answer("a", "2");
  expect(second).toMatchObject({ code: 0 });
  expect(second.out).toContain("- done. Bye");
  expect(model.heard()).toContain('The answer to your question "Which?": blue');
  // It heard its task once.
  expect(model.heard().split("run echo x >> log")).toHaveLength(2);
  expect(await readdir(folder("a"))).toContain("log");
  // The next task is in the same session too.
  await send("a", "say Again");
  expect(model.heard()).toContain("say Again");
  expect(model.heard()).toContain("run echo x >> log");
});

test("its own question tool reaches the person too", slow, async () => {
  const { model, send, answer } = await begin();
  const first = await send("a", "wonder Which? | red | blue; say Bye");
  expect(first).toMatchObject({ code: 10 });
  expect(first.out).toContain("Which?\n  1  red\n  2  blue\n");
  expect(await answer("a", "red")).toMatchObject({ code: 0 });
  expect(model.heard()).toContain('The answer to your question "Which?": red');

  const both = await send("a", "wonder Which? | red | blue & How big? | small | large; say Bye");
  expect(both.out).toContain("Which?");
  expect(both.out).toContain("- large");
  expect(await answer("a", "red and small")).toMatchObject({ code: 0 });
  expect(model.heard()).toContain("red and small");
});

test("words for the agent that works come into its turn, and stop ends it", slow, async () => {
  const { house, folder, send } = await begin();
  const works = send("a", "run touch begins && sleep 2; say Bye");
  await expect.poll(() => readdir(folder("a")).catch(() => []), slow).toContain("begins");

  await house.line(["send", "a", "script: write now.txt x; say Now", "--immediate"]);
  const { code, out } = await works;
  expect(code).toBe(0);
  expect(out).toContain("- done. Now");
  expect(await readdir(folder("a"))).toContain("now.txt");

  const stopped = send("a", "run touch two && sleep 2 && touch never; say Bye");
  await expect.poll(() => readdir(folder("a")), slow).toContain("two");
  await house.line(["stop", "a"]);
  expect(await stopped).toMatchObject({ code: 1 });
  expect(await send("a", "say Hello")).toMatchObject({ code: 0 });
  expect(await readdir(folder("a"))).not.toContain("never");
});

test("words in its last moment are not lost", slow, async () => {
  const { model, house, send } = await begin();
  const works = send("a", "slowly Bye");
  await expect.poll(() => model.asked.length, slow).toBe(1);
  await house.line(["send", "a", "script: say Now", "--immediate"]);

  expect(await works).toMatchObject({ code: 0 });
  await expect.poll(() => model.heard(), slow).toContain("say Now");
});

test("when its container breaks, it goes on with the task", slow, async () => {
  const { model, house, folder, send } = await begin();
  const works = send("a", "run touch begins && sleep 3; say Bye");
  await expect.poll(() => readdir(folder("a")).catch(() => []), slow).toContain("begins");

  breakPlace(house.home);

  const { code, out } = await works;
  expect(code).toBe(0);
  expect(out).toContain("! Codex ended too early.");
  expect(out).toContain("- done. ");
  expect(model.heard()).toContain("You were stopped in the middle of this task.");
});

test("a full plan says when it has room again", slow, async () => {
  const { model, house } = await begin();
  model.fill(Math.floor(Date.now() / 1000) + 3600);
  await house.line(["send", "a", "script: say Bye"]);
  const read = async () => (await house.line(["read", "a"])).out;
  await expect.poll(read, slow).toContain("(try 1)");

  const { out } = await house.line(["why", "a"]);
  expect(out).toContain("Try 1 failed");
  expect(out).toMatch(/The next one is in 3(59\d|600) seconds/);
});

test("a branch knows its origin up to that task, and can still ask", slow, async () => {
  const { model, house, send } = await begin();
  await send("a", "say One");
  await send("a", "say Two");

  const made = await house.line([
    "branch",
    "a",
    "b",
    "script: ask Which? | red | blue; say Three",
    "--after",
    "1",
    "--wait",
  ]);
  expect(made).toMatchObject({ code: 10 });
  expect(model.heard()).toContain("say One");
  expect(model.heard()).not.toContain("say Two");
  expect(await house.line(["answer", "b", "1", "--wait"])).toMatchObject({ code: 0 });
  expect(model.heard()).toContain("say One");
});

test("a lost session starts again with the text of its thread", slow, async () => {
  const { model, house, send } = await begin();
  await send("a", "say One");
  await rm(join(house.home, "agents", "a"), { recursive: true });

  expect(await send("a", "say Two")).toMatchObject({ code: 0 });
  expect(model.heard()).toContain("say One");
  expect(model.heard()).toContain("say Two");
});

test("an account works only in its own agent", slow, async () => {
  const { house } = await begin({ token: "sk-ant-api03-false" });
  await house.line(["send", "a", "script: say Bye"]);
  const read = async () => (await house.line(["read", "a"])).out;
  await expect.poll(read, slow).toContain("! No account of this project works in codex: work.");

  await writeFile(join(house.home, "accounts", "work"), KEY);
  expect((await house.line(["hosts", "--look"])).out).toMatch(/ok +Codex +0\.\d+/);
});

test("another account starts a new session, with the text of the thread", slow, async () => {
  const { model, house, send } = await begin({
    more: { own: "sk-proj-own", spare: "sk-proj-spare" },
    backup: { ended: "spare" },
  });
  const sessions = async () =>
    new Set((await house.line(["read", "a", "--json"])).out.match(/"session":"[^"]+"/g));
  await send("a", "say One");
  await house.line(["use", "a", "own"]);
  expect((await send("a", "say Two")).out).toContain("- done. Two");
  expect(model.heard()).toContain("say One");
  expect(await sessions()).toHaveProperty("size", 2);

  model.refuse("Bearer sk-proj-own");
  const { code, out } = await send("a", "say Three");
  expect(code).toBe(0);
  expect(out).toContain('! The account "own" does not take calls any more. Now "spare" pays.');
  expect(model.heard()).toContain("say Two");
  expect([...model.keys]).toEqual([`Bearer ${KEY}`, "Bearer sk-proj-own", "Bearer sk-proj-spare"]);

  // A branch from there cannot read the old thoughts either.
  await house.line(["use", "a", "own"]);
  const made = await house.line(["branch", "a", "b", "script: say Four", "--wait"]);
  expect(made.out).toContain("- done. Four");
});
