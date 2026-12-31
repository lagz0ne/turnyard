import { execFileSync } from "node:child_process";
import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, test } from "vite-plus/test";

import { makeHouse } from "./house";
import { makeModel } from "./model";

// The real Claude Code, with a model that plays a script. So each test shows what the program does,
// and costs nothing.

const closers: (() => unknown)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0).toReversed()) await close();
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd }).toString();

const makeRepo = async () => {
  const repo = await mkdtemp(join(tmpdir(), "turnyard-repo-"));

  git(repo, "init", "--quiet");
  await writeFile(join(repo, "a.txt"), "one\n");
  git(repo, "add", "-A");
  git(repo, "commit", "--quiet", "-m", "one");

  return repo;
};

const begin = async (from?: string) => {
  const model = makeModel();
  closers.push(model.close);
  const house = await makeHouse({ claude: model.url, ...(from ? { from } : {}) });
  closers.push(house.close);

  const folder = (thread: string) => join(house.home, "threads", thread);
  /** Sends a script, and waits until it is done or needs an answer. */
  const send = (thread: string, script: string) =>
    house.line(["send", thread, `script: ${script}`, "--wait"]);
  const answer = (thread: string, value: string) => house.line(["answer", thread, value, "--wait"]);
  return { model, house, folder, send, answer };
};

const slow = { timeout: 30_000 };

test("it asks before a command, and goes on after the answer", slow, async () => {
  const { model, folder, send, answer } = await begin(await makeRepo());

  const asks = await send("a", "run touch one; write new.txt hello; run touch two; say Bye");
  expect(asks).toMatchObject({ code: 10 });
  expect(asks.out).toContain("? May it use Bash?\ntouch one\n");
  expect((await readdir(folder("a"))).toSorted()).toEqual([".git", "a.txt"]);

  const again = await answer("a", "yes");
  expect(again).toMatchObject({ code: 10 });
  expect(again.out).toContain("Bash touch one: ");
  expect(again.out).toContain("Write new.txt: ");

  // A "yes" is for one command. Any other words are a "no", and the agent hears them.
  const refused = await answer("a", "not this one");
  expect(refused).toMatchObject({ code: 0 });
  expect(refused.out).toContain("- done. Bye");
  expect(refused.out).toContain("Bash touch two: failed. The person said: not this one");
  expect(JSON.stringify(model.asked.at(-1)?.messages)).toContain("The person said: not this one");

  expect((await readdir(folder("a"))).toSorted()).toEqual([".git", "a.txt", "new.txt", "one"]);
  expect([...model.keys]).toEqual(["Bearer false-token"]);
});

test('"yes to all" counts until the task is done', slow, async () => {
  const { folder, send, answer } = await begin();
  await send("a", "run touch one; run touch two; say Bye");
  expect(await answer("a", "yes to all")).toMatchObject({ code: 0 });
  expect((await readdir(folder("a"))).toSorted()).toEqual([".git", "one", "two"]);

  const next = await send("a", "run touch three; say Bye");
  expect(next).toMatchObject({ code: 10 });
  expect(next.out).toContain("touch three");
});

test("its own questions come one by one, with what each choice means", slow, async () => {
  const { model, send, answer } = await begin();
  const first = await send(
    "a",
    "ask Which? | red=as today | blue & How big? | small | large; say Bye",
  );
  expect(first).toMatchObject({ code: 10 });
  expect(first.out).toContain("? Which?\nred: as today\n  1  red\n  2  blue\n");

  const second = await answer("a", "2");
  expect(second).toMatchObject({ code: 10 });
  expect(second.out).toContain("? How big?\n  1  small\n");

  expect(await answer("a", "in between")).toMatchObject({ code: 0 });
  const heard = JSON.stringify(model.asked.at(-1)?.messages);
  expect(heard).toContain(String.raw`\"Which?\"=\"blue\"`);
  expect(heard).toContain(String.raw`\"How big?\"=\"in between\"`);
});

test("two commands at once: it gets them one after the other", slow, async () => {
  const { folder, send, answer } = await begin();
  expect((await send("a", "both touch one & touch two; run touch two; say Bye")).out).toContain(
    "touch one",
  );
  expect(await answer("a", "yes")).toMatchObject({ code: 10 });
  expect(await answer("a", "yes")).toMatchObject({ code: 0 });
  expect((await readdir(folder("a"))).toSorted()).toEqual([".git", "one", "two"]);
});

test("it writes only in the folder of its thread", slow, async () => {
  const { house, folder, send } = await begin();
  const outside = join(house.home, "outside.txt");

  const { code, out } = await send(
    "a",
    `write ${outside} x; write .claude/settings.json x; write in.txt x; say Bye`,
  );

  expect(code).toBe(0);
  expect(out.match(/failed\. Not allowed/g)).toHaveLength(2);
  expect((await readdir(folder("a"))).toSorted()).toEqual([".git", "in.txt"]);
  expect(await readdir(house.home)).not.toContain("outside.txt");
});

test("each thread has its own folder, from the newest commit", slow, async () => {
  const repo = await makeRepo();
  const { folder, send } = await begin(repo);
  await Promise.all([send("a", "write a.txt two; say Bye"), send("v1.2/x", "say Bye")]);
  expect(await readFile(join(folder("a"), "a.txt"), "utf8")).toBe("two");
  expect(await readFile(join(folder("v1%2E2%2Fx"), "a.txt"), "utf8")).toBe("one\n");

  await writeFile(join(repo, "b.txt"), "b");
  git(repo, "add", "-A");
  git(repo, "commit", "--quiet", "-m", "two");
  await send("c", "say Bye");
  expect(await readdir(folder("c"))).toContain("b.txt");
  // Its work does not go to the repository.
  expect(git(repo, "status", "--short")).toBe("");
});

test("words for the agent that works come into its turn", slow, async () => {
  const { house, folder, send, answer } = await begin();
  await send("a", "run sleep 2; say Bye");

  const works = answer("a", "yes");
  await Bun.sleep(700);
  await house.line(["send", "a", "script: write now.txt x; say Now", "--now"]);

  const { code, out } = await works;
  expect(code).toBe(0);
  expect(out).toContain("> script: write now.txt x; say Now");
  expect(await readdir(folder("a"))).toContain("now.txt");
});

test("stop ends the program and its command", slow, async () => {
  const { house, folder, send, answer } = await begin();
  await send("a", "run sleep 2 && touch never; say Bye");
  const works = answer("a", "yes");
  await Bun.sleep(700);
  await house.line(["stop", "a"]);
  expect(await works).toMatchObject({ code: 1 });

  // The next task goes on in the same session and folder.
  await Bun.sleep(1800);
  expect(await send("a", "write next.txt x; say Bye")).toMatchObject({ code: 0 });
  expect((await readdir(folder("a"))).toSorted()).toEqual([".git", "next.txt"]);
});

test("a full provider is a fault, and the thread waits", slow, async () => {
  const { model, house } = await begin();

  model.fill(100);
  await house.line(["send", "a", "script: say Bye"]);

  await expect.poll(async () => (await house.line(["read", "a"])).out, slow).toContain("(try 1)");
  expect((await house.line(["why", "a"])).out).toContain("Try 1 failed");
});

test("a program that an earlier server left behind ends first", slow, async () => {
  const { house, send } = await begin();
  await send("a", "say Hello");
  const { out } = await house.line(["read", "a", "--json"]);
  const session = /"session":"([^"]+)"/.exec(out)?.[1] ?? "";
  expect(session).not.toBe("");

  const old = Bun.spawn(["sh", "-c", `while :; do sleep 0.1; done # ${session}`], {
    detached: true,
    stdio: ["ignore", "ignore", "ignore"],
  });
  await writeFile(join(house.home, "claude", "running", session), `${old.pid}`);
  expect(await send("a", "say Again")).toMatchObject({ code: 0 });
  expect(old.signalCode).toBe("SIGTERM");
});
