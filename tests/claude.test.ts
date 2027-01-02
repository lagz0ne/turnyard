import { execFileSync } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, test } from "vite-plus/test";

import {
  begin,
  closeAll,
  closers,
  containers,
  git,
  makeRepo,
  type Options,
  slow,
  watchWords,
} from "./coder";
import { TOKEN } from "./house";
import { makeModel, SPELL } from "./model";

// The real Claude Code, with a model that plays a script. So each test shows what the program does,
// and costs nothing.

afterEach(closeAll);

test("it runs commands with no question, on the files of its thread", slow, async () => {
  const { model, house, folder, send } = await begin({ repo: await makeRepo() });

  const { code, out } = await send(
    "a",
    "run touch one; write new.txt hello; run git log --format=%s; run ls /none; say Bye",
  );

  expect(code).toBe(0);
  expect(out).toContain("Bash touch one: ");
  expect(out).toContain("Write new.txt: ");
  expect(out).toContain("Bash git log --format=%s: one\n");
  expect(out).toContain("Bash ls /none: failed. ");
  expect(out).toContain("- done. Bye");
  expect((await readdir(folder("a"))).toSorted()).toEqual([".git", "a.txt", "new.txt", "one"]);
  // The model got the sign-in from the gate.
  expect([...model.keys]).toEqual([`Bearer ${TOKEN}`]);
  expect(containers(house.home)).toBe("");
});

test("a check runs where the agent worked, and the agent hears that it fails", slow, async () => {
  const { house, model, send } = await begin({ repo: await makeRepo() });
  const check = 'git log --format=%s -1; ls two && test -z "$(env | grep -i oauth)"';

  const script = "run touch one; say First; run touch two; say Bye";
  const { code, out } = await send("a", script, "--check", check);

  expect(code).toBe(0);
  expect(out).toContain("The check fails before the work");
  expect(out).toContain("First");
  expect(out).toContain("The check fails after the work");
  // It saw the files of this thread, and what went wrong.
  expect(out).toContain("ls: cannot access 'two'");
  expect(out).toContain("The check passes after the work");
  expect(out).toContain("- done. Bye");
  expect(containers(house.home)).toBe("");
  expect(model.heard()).toContain("You said that you are done, and the check of this task fails");
  expect(model.heard()).toContain("ls: cannot access 'two'");

  // It passes already, so nobody works.
  const again = await send("a", "say Hello", "--check", "ls one");
  expect(again.out).toContain("passes already");
  expect(again.out).not.toContain("(claude");
});

test("a stop ends a check, and so does the end of the server", slow, async () => {
  const { house, folder, send } = await begin();
  const check = "touch on && sleep 2 && touch never; sleep 600";
  const on = (thread: string) =>
    expect.poll(() => readdir(folder(thread)).catch(() => []), slow).toContain("on");
  const sent = send("a", "say Hello", "--check", check);
  await on("a");

  await house.line(["stop", "a"]);
  expect((await sent).out).toContain("- stopped.");
  await Bun.sleep(1800);
  expect(await readdir(folder("a"))).not.toContain("never");

  await house.line(["send", "b", "script: say Hello", "--check", check]);
  await on("b");
  const begins = performance.now();
  await house.close();
  expect(performance.now() - begins).toBeLessThan(10_000);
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

test("it cannot see the sign-in, another thread or this machine", slow, async () => {
  const { house, send } = await begin();
  await send("b", "write secret.txt x; say Bye");

  const { code, out } = await send(
    "a",
    `run env && cat /proc/1/environ | tr '\\0' ' '; run ls -A / /work /home/agent /gate; run ls ${house.home}; write ${house.home}/key x; say Bye`,
  );

  expect(code).toBe(0);
  expect(out).toContain("ANTHROPIC_BASE_URL=http://127.0.0.1:4000");
  expect(out).not.toContain(TOKEN);
  expect(out).not.toContain("secret.txt");
  expect(out).toContain("gate.sock");
  // Only the way to the saves of its own project.
  expect(out).toContain(`Bash ls ${house.home}: saves\n`);
  // What it writes there stays in its container.
  expect(await readdir(house.home)).not.toContain("key");
});

test("the gate has only model calls and listed addresses", slow, async () => {
  const far = makeModel();
  closers.push(far.close);
  const { port } = new URL(far.url);
  const { send } = await begin({ hosts: [`localhost:${port}`] });
  const status = `curl -sS -o /dev/null -w '%{http_code}. ' -m 5`;
  // The program hides its pass from its commands, but not the one in this address.
  const pass = `-H "authorization: Bearer $(echo $HTTPS_PROXY | sed 's/.*run:\\(.*\\)@.*/\\1/')"`;

  const { code, out } = await send(
    "a",
    [
      `run ${status} -X POST ${pass} $ANTHROPIC_BASE_URL/v1/files`,
      `run ${status} ${pass} $ANTHROPIC_BASE_URL/v1/messages`,
      `run ${status} -X POST -H "authorization: Bearer wrong" $ANTHROPIC_BASE_URL/v1/messages`,
      `run ${status} -p http://localhost:${port}/hello`,
      `run ${status} https://example.com`,
      `run ${status} http://example.com`,
      `run ${status} --noproxy 1.1.1.1 http://1.1.1.1`,
      "say Bye",
    ].join("; "),
  );

  expect(code).toBe(0);
  const [files, read, wrong, listed, other, plain, direct] = out
    .split("\n")
    .filter((line) => line.includes("Bash curl"));
  expect(files).toContain(": 403.");
  expect(read).toContain(": 403.");
  expect(wrong).toContain(": 401.");
  expect(listed).toContain(": 200.");
  expect(other).toContain(": failed. ");
  expect(plain).toMatch(/: 40[13]\./);
  expect(direct).toContain(": failed. ");
});

test("what is missing is a clear fault", slow, async () => {
  const says = async (options: Options, project = "home") => {
    const { house } = await begin(options);
    await house.line(["send", "a", "script: say Bye", "--project", project]);
    const read = async () => (await house.line(["read", "a"])).out;
    await expect.poll(read, slow).toContain("(try 1)");
    return read();
  };

  const [project, image, docker] = await Promise.all([
    says({}, "other"),
    says({ image: "turnyard-none" }),
    says({ docker: { DOCKER_HOST: "unix:///nowhere.sock" } }),
  ]);
  expect(project).toContain('! There is no project "other" in turnyard.json.');
  expect(image).toContain('! There is no image "turnyard-none".');
  expect(docker).toContain("! Docker does not work here. ");
});

test("it goes on when Docker is there again", slow, async () => {
  const bin = await mkdtemp(join(tmpdir(), "turnyard-bin-"));
  const broken = join(bin, "docker");
  await writeFile(broken, "#!/bin/sh\necho It is off. >&2\nexit 1\n", { mode: 0o755 });
  const { house } = await begin({ docker: { PATH: `${bin}:${process.env.PATH}` } });
  await house.line(["send", "a", "script: say Bye"]);
  const read = async () => (await house.line(["read", "a"])).out;
  await expect.poll(read, slow).toContain("! Docker does not work here. It is off. (try 1)");

  await rm(broken);
  await expect.poll(read, slow).toContain("- done. Bye");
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

test("it can ask after a command, and does not run that one again", slow, async () => {
  const { folder, send, answer } = await begin();
  const first = await send("a", "both echo x >> log & touch two; ask Go on? | yes | no; say Bye");
  expect(first).toMatchObject({ code: 10 });

  expect(await answer("a", "yes")).toMatchObject({ code: 0 });
  expect(await readFile(join(folder("a"), "log"), "utf8")).toBe("x\n");
});

test("each thread has its own folder, from the newest commit", slow, async () => {
  const repo = await makeRepo();
  const { folder, send } = await begin({ repo });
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
  const { house, folder, send } = await begin();
  const works = send("a", "run touch begins && sleep 2; say Bye");
  await expect.poll(() => readdir(folder("a")).catch(() => []), slow).toContain("begins");
  await house.line(["send", "a", "script: write now.txt x; say Now", "--immediate"]);

  const { code, out } = await works;
  expect(code).toBe(0);
  expect(out).toContain("> script: write now.txt x; say Now");
  expect(await readdir(folder("a"))).toContain("now.txt");
});

test("words in its last moment are not lost", slow, async () => {
  const { model, house, send } = await begin();
  const works = send("a", "slowly Bye");
  await expect.poll(() => model.asked.length, slow).toBe(1);
  await house.line(["send", "a", "script: say Now", "--immediate"]);

  expect(await works).toMatchObject({ code: 0 });
  await expect.poll(() => JSON.stringify(model.asked.at(-1)), slow).toContain("say Now");
});

test("words that come while a question waits are in its next start", slow, async () => {
  const { house, folder, send, answer } = await begin();
  expect(await send("a", "ask Which? | red | blue; say Bye")).toMatchObject({ code: 10 });
  await house.line(["send", "a", "script: write now.txt x; say Now", "--immediate"]);

  expect(await answer("a", "1")).toMatchObject({ code: 0 });
  expect(await readdir(folder("a"))).toContain("now.txt");
});

test("stop ends the program and its command", slow, async () => {
  const { house, folder, send } = await begin();
  const works = send("a", "run touch begins && sleep 2 && touch never; say Bye");
  await expect.poll(() => readdir(folder("a")).catch(() => []), slow).toContain("begins");
  await house.line(["stop", "a"]);
  expect(await works).toMatchObject({ code: 1 });

  // The next task goes on in the same session and folder.
  await Bun.sleep(1800);
  expect(await send("a", "write next.txt x; say Bye")).toMatchObject({ code: 0 });
  expect((await readdir(folder("a"))).toSorted()).toEqual([".git", "begins", "next.txt"]);
});

test("a full provider is a fault, and the thread waits", slow, async () => {
  const { model, house } = await begin();

  model.fill(100);
  await house.line(["send", "a", "script: say Bye"]);

  await expect.poll(async () => (await house.line(["read", "a"])).out, slow).toContain("(try 1)");
  expect((await house.line(["why", "a"])).out).toContain("Try 1 failed");
});

test("a container that an earlier server left behind ends first", slow, async () => {
  const { house, send } = await begin();
  const label = `turnyard=${house.home}`;
  execFileSync("docker", ["run", "-d", "--label", label, "turnyard", "sleep", "60"]);
  expect(containers(house.home)).not.toBe("");

  expect(await send("a", "say Hello")).toMatchObject({ code: 0 });
  expect(containers(house.home)).toBe("");
});

test("with an API key it works the same way", slow, async () => {
  const { model, send } = await begin({ token: "sk-ant-api03-false" });
  const { code, out } = await send("a", "run echo hello; say Bye");
  expect(code).toBe(0);
  expect(out).toContain("hello");
  expect([...model.keys]).toEqual(["sk-ant-api03-false"]);
});

const OWN = "sk-ant-api03-own";

test("a backup pays when its account ended, and the session goes on", slow, async () => {
  const { model, house, send } = await begin({ more: { own: OWN }, backup: { ended: "own" } });
  await send("a", "say One");

  model.refuse(`Bearer ${TOKEN}`);
  const { code, out } = await send("a", "say Two");

  expect(code).toBe(0);
  expect(out).toContain('! The account "work" does not take calls any more. Now "own" pays.');
  expect(out).toContain("- done. Two");
  expect([...model.keys]).toEqual([`Bearer ${TOKEN}`, OWN]);
  expect(model.heard()).toContain("say One");
  // It says so once.
  expect((await send("a", "say Three")).out).not.toContain("does not take calls");
  expect((await house.line(["read", "a"])).out.match(/Now "own" pays/g)).toHaveLength(1);
});

test("an API key pays while the plan is full", slow, async () => {
  const { model, send } = await begin({ more: { own: OWN }, backup: { full: "own" } });
  model.fillPlan(`Bearer ${TOKEN}`, Math.floor(Date.now() / 1000) + 3600);

  const { code, out } = await send("a", "say Hello");

  expect(code).toBe(0);
  expect(out).toContain('! The account "work" is full. Now "own" pays.');
  expect(out).toContain("- done. Hello");
});

test("you choose the account of a thread", slow, async () => {
  const { model, house, send } = await begin({ more: { own: OWN } });
  await send("a", "say One");
  expect((await house.line(["use", "a", "other"])).note).toContain('has no account "other"');
  expect((await house.line(["use", "a", "own"])).out).toBe(
    "own pays for a, from the next run on.\n",
  );

  expect((await send("a", "say Two")).out).toContain("own pays");
  expect([...model.keys]).toEqual([`Bearer ${TOKEN}`, OWN]);
  expect(model.heard()).toContain("say One");
  expect((await send("b", "say Three")).out).toContain("work pays");
});
