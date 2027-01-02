import { readdir, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";

import { afterEach, expect, test } from "vite-plus/test";

import { guestsShape } from "@/host/guests";

import {
  begin as beginWith,
  breakPlace,
  closeAll,
  containers,
  makeOdd,
  makeRepo,
  type Options,
  slow,
  watchWords,
} from "./coder";
import { SPELL } from "./model";
import { FREE } from "./rights";

// Agents that you bring yourself. The first tests are with the real OpenCode and a model that plays
// a script. The others are with a small agent that does what a real one does seldom.

afterEach(closeAll);

const KEY = "sk-ant-api03-false";

const opencode = {
  command: [resolve("node_modules/opencode-linux-x64/bin/opencode"), "acp"],
  model: "anthropic/claude-sonnet-4-6",
  env: {
    OPENCODE_DISABLE_MODELS_FETCH: "1",
    OPENCODE_CONFIG_CONTENT: {
      autoupdate: false,
      share: "disabled",
      permission: { bash: "ask" },
      enabled_providers: ["anthropic"],
      provider: { anthropic: { options: { baseURL: "{url}/v1", apiKey: "{pass}" } } },
    },
  },
};

const begin = (options: Options = {}) =>
  beginWith({ agent: "opencode", guests: { opencode }, token: KEY, ...options });

test("it works on the files of its thread, and the thread shows each step", slow, async () => {
  const { model, house, folder, send } = await begin({ repo: await makeRepo() });

  const { code, out } = await send("a", "run touch one; run ls /none; run echo $HOME; say Bye");

  expect(out).toContain("- done. Bye");
  expect(code).toBe(0);
  expect(out).toMatch(
    /\(opencode \d+\.\d+\.\d+, anthropic\/claude-sonnet-4-6, on box, work pays\)/,
  );
  expect(out).toContain("Bash touch one");
  expect(out).toContain("/home/agent");
  expect(out).toContain("(tokens: ");
  expect((await readdir(folder("a"))).toSorted()).toEqual([".git", "a.txt", "one"]);
  // The model got the sign-in from the gate.
  expect([...model.keys]).toEqual([KEY]);
  expect(model.heard()).toContain("You work on the tasks of a queue.");
  expect(containers(house.home)).toBe("");
});

test("you see its words while the model writes them", slow, async () => {
  const { house, send } = await begin();
  await send("a", "run echo Hi; say Hi");
  expect(house.does.join("\n")).toContain("Bash ");
  const words = await watchWords(house, "a");

  const { out } = await send("a", "spell one two three four five six seven eight");

  expect(out).toContain("one two three four five six seven eight");
  expect(words.map(({ text }) => text).join("")).toBe("one two three four five six seven eight");
  const [first, last] = [words[0]?.at ?? 0, words.at(-1)?.at ?? 0];
  expect(last - first).toBeGreaterThan(4 * SPELL);
});

test("a question holds no program, and the answer goes on in the same session", slow, async () => {
  const { model, house, folder, send, answer } = await begin();
  const first = await send("a", "run echo x >> log; ask Which? | red | blue; say Bye");
  expect(first).toMatchObject({ code: 10 });
  expect(first.out).toContain("? Which?\n  1  red\n  2  blue\n");
  expect(containers(house.home)).toBe("");

  const second = await answer("a", "2");
  expect(second).toMatchObject({ code: 0 });
  expect(model.heard()).toContain('The answer to your question "Which?": blue');
  // It heard its task once.
  expect(model.heard().split("run echo x >> log")).toHaveLength(2);
  expect(await readFile(join(folder("a"), "log"), "utf8")).toBe("x\n");
  // The next task is in the same session too.
  await send("a", "say Again");
  expect(model.heard()).toContain("say Again");
  expect(model.heard()).toContain("run echo x >> log");
});

test("words for the agent that works get a turn of their own, and stop ends it", slow, async () => {
  const { model, house, folder, send } = await begin();
  const works = send("a", "run touch begins && sleep 2; say Bye");
  await expect.poll(() => readdir(folder("a")).catch(() => []), slow).toContain("begins");

  await house.line(["send", "a", "script: say Now", "--immediate"]);
  const { code, out } = await works;
  expect(code).toBe(0);
  expect(out).toContain("- done. Now");
  expect(model.heard().split("say Now")).toHaveLength(2);

  const stopped = send("a", "run touch two && sleep 2 && touch never; say Bye");
  await expect.poll(() => readdir(folder("a")), slow).toContain("two");
  await house.line(["stop", "a"]);
  expect(await stopped).toMatchObject({ code: 1 });
  expect(await send("a", "say Hello")).toMatchObject({ code: 0 });
  expect(await readdir(folder("a"))).not.toContain("never");
});

test("when its container breaks, it goes on with the task", slow, async () => {
  const { model, house, folder, send } = await begin();
  const works = send("a", "run touch begins && sleep 3; say Bye");
  await expect.poll(() => readdir(folder("a")).catch(() => []), slow).toContain("begins");

  breakPlace(house.home);

  const { code, out } = await works;
  expect(code).toBe(0);
  expect(out).toContain("! It ended too early.");
  expect(out).toContain("- done. ");
  expect(model.heard()).toContain("You were stopped in the middle of this task.");
});

test("it gives work to another thread, and hears the result", slow, async () => {
  const { model, house, send } = await begin({ preset: FREE });

  const { code, out } = await send("a", "give say Found; say Waits");

  expect(out).toContain("Found");
  expect(code).toBe(0);
  expect(model.heard()).toContain("Found");
  expect((await house.line(["list"])).out).toContain("a.1");
});

test("a lost session starts again with the text of its thread", slow, async () => {
  const { model, house, send } = await begin();
  await send("a", "say One");
  await rm(join(house.home, "agents", "a"), { recursive: true });

  expect(await send("a", "say Two")).toMatchObject({ code: 0 });
  expect(model.heard()).toContain("say One");
  expect(model.heard()).toContain("say Two");
});

test("a plan does not pay for it, and a model that it does not have is a fault", slow, async () => {
  const says = async (options: Options) => {
    const { house } = await begin(options);
    await house.line(["send", "a", "script: say Bye"]);
    const read = async () => (await house.line(["read", "a"])).out;
    await expect.poll(read, slow).toContain("(try 1)");
    return { read: await read(), look: (await house.line(["hosts", "--look"])).out };
  };
  const none = { ...opencode, command: ["no-such-agent"] };

  const [plan, model, missing] = await Promise.all([
    says({ token: "sk-ant-oat01-false" }),
    says({ guests: { opencode: { ...opencode, model: "anthropic/none" } } }),
    says({ guests: { opencode: none } }),
  ]);
  expect(plan.read).toContain("! No account of this project works in opencode: work. It needs");
  expect(plan.look).toMatch(/ok +agent opencode +\/.*\/opencode/);
  expect(model.read).toContain("! opencode: ");
  expect(missing.read).toContain('! The program "no-such-agent" of opencode is not here.');
  expect(missing.look).toContain('The program "no-such-agent" of opencode is not here.');
});

const beginOdd = async (mode: string, more = {}) =>
  begin({ agent: "odd", guests: { odd: await makeOdd(mode, more) } });

test(
  "an agent with a place for our words gets them there, and the past when it forgets",
  slow,
  async () => {
    const { send } = await beginOdd("plain");

    const one = await send("a", "say One");
    expect(one.out).toMatch(/\(odd 1\.2\.3, its own model, on box, work pays\)/);
    expect(one.out).toContain("- done. System: true. Heard: script: say One");

    const two = await send("a", "say Two");
    expect(two.out).toContain("a session that you do not have any more");
    expect(two.out).toContain("script: say One");
  },
);

test("a branch of it gets the text of its origin up to that task", slow, async () => {
  const { house, send } = await beginOdd("plain");
  await send("a", "say One");
  await send("a", "say Two");

  const { out } = await house.line(["branch", "a", "b", "Go on", "--after", "1", "--wait"]);

  expect(out).toContain("say One");
  expect(out).not.toContain("say Two");
  expect(out).toContain("Go on");
});

test("all that it says has a place in the thread", slow, async () => {
  const { house, send } = await beginOdd("busy");

  const { code, out } = await send("a", "say One");

  expect(code).toBe(0);
  expect(house.does.join("\n")).toContain("I look first");
  expect(out).toContain("First words.");
  expect(out).toContain("Second words.");
  expect(out).toContain("Edit Edit a file: a.txt");
  expect(out).toContain('weather {"city":"Hue"}: failed. No.');
  expect(out).toContain("- done. Bye");
});

test("what goes wrong in it is a clear fault", slow, async () => {
  const says = async (mode: string, more = {}) => {
    const { house } = await beginOdd(mode, more);
    await house.line(["send", "a", "Hello"]);
    const read = async () => (await house.line(["read", "a"])).out;
    await expect.poll(read, slow).toContain("(try 1)");
    return read();
  };

  const [tools, old, long, dies, model] = await Promise.all([
    says("no-tools"),
    says("old"),
    says("long"),
    says("dies"),
    says("plain", { model: "best" }),
  ]);
  expect(tools).toContain("! odd: It cannot use our tools: it has no MCP over HTTP.");
  expect(old).toContain("! odd: It speaks ACP 0, and we 1.");
  expect(long).toContain("! Its answer was too long for the model.");
  expect(dies).toContain("! It ended too early. No memory is left.");
  expect(model).toContain("! odd: This agent lets nobody choose its model.");
});

test("an agent of yours cannot have the name of one of ours", () => {
  const named = (name: string) => guestsShape.safeParse({ [name]: { command: ["x"] } }).success;
  expect(["claude", "codex", "script", "My agent"].map(named)).toEqual([
    false,
    false,
    false,
    false,
  ]);
  expect(named("opencode")).toBe(true);

  // Our own agent with a model of another maker needs all that is not the same for each model.
  const own = (more: object) =>
    guestsShape.safeParse({ deep: { agent: "loop", ...more } }).data ?? "no";
  const whole = { model: "deep/seek", calls: "codex", context: 20_000 };
  expect(own(whole)).toMatchObject({ loops: { deep: whole }, named: {}, yours: {} });
  expect(own({ model: "claude-haiku-5-5" })).toMatchObject({ loops: {}, named: { deep: {} } });
  expect(own({ model: "deep/seek", calls: "codex" })).toBe("no");
  expect(own({ ...whole, context: 10 })).toBe("no");
});
