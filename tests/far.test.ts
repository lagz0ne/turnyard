import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { afterEach, expect, test } from "vite-plus/test";

import { begin, closeAll, closers, git, makeOdd, makeRepo, slow } from "./coder";
import { TOKEN } from "./house";
import { FREE, PAIR } from "./rights";
import { joinAs, makeShip } from "./ship";
import { makeTracker } from "./tracker";

// The files of two machines: the real Claude Code works on each one, with a model that plays a
// script. The second machine has the code and the saves only through the server.

afterEach(closeAll);

const OWN = "sk-ant-api03-own";

const makeOrigin = async () => {
  const repo = await makeRepo();
  const origin = `${repo}.git`;
  git(repo, "branch", "-M", "main");
  git(repo, "clone", "--quiet", "--bare", repo, origin);
  return origin;
};

const both = async (options: Parameters<typeof begin>[0] = {}, there = {}) => {
  const repo = await makeOrigin();
  const all = await begin({ repo, machines: ["box", "ship"], ...options });
  const { house, model } = all;

  const { out } = await house.line(["hosts", "--add", "ship", "--json"]);
  const { home } = await joinAs(house.url, String(JSON.parse(out).code));
  const ship = await makeShip({ home, claude: model.url, secrets: { work: TOKEN }, ...there });
  closers.push(ship.close);

  const on = (name: string, thread: string, script: string) =>
    house.line(["send", thread, `script: ${script}`, "--wait", "--on", name]);
  return { ...all, repo, ship, on, far: (thread: string) => join(home, "threads", thread) };
};

test(
  "a thread there has the code, and its files come over with take and a branch",
  slow,
  async () => {
    const { house, send, on, far, folder } = await both();
    const { out } = await on("ship", "a", "run cat a.txt; run echo two > b.txt; say Bye");
    expect(out).toContain("Bye");
    expect(out).toMatch(/\(saved [0-9a-f]{8}\)/);
    expect((await readdir(far("a"))).toSorted()).toEqual([".git", "a.txt", "b.txt"]);
    // No way back to the repository, and no key, is in the folder that the agent sees.
    expect(await readFile(join(far("a"), ".git", "config"), "utf8")).not.toContain("earer");

    await on("box", "b", "run echo three > c.txt; say Here");
    const took = await house.line(["take", "a", "b", "--wait"]);
    expect(took.out).toContain("Took 1 files from a.");
    expect((await readdir(folder("b"))).toSorted()).toEqual([".git", "a.txt", "b.txt", "c.txt"]);
    const back = await house.line(["take", "b", "a", "--wait"]);
    expect(back.out).toContain("Took 1 files from b.");
    expect(await readdir(far("a"))).toContain("c.txt");

    // A branch goes where the files of its thread are.
    await house.line(["branch", "a", "a2", "script: run ls; say Branch", "--wait"]);
    expect(await readdir(far("a2"))).toContain("c.txt");
    await send("a2", "say More");
  },
);

test("an agent there works with an API key that stays at the server", slow, async () => {
  const { house, model, ship, on } = await both({ token: OWN }, { secrets: {} });
  const { code, out } = await on("ship", "a", "run env; say Hello");
  expect(code).toBe(0);
  expect(out).toContain("work pays");
  expect(out).toContain("- done. Hello");
  expect([...model.keys]).toEqual([OWN]);

  const all = await house.line(["read", "a", "--json"]);
  expect(all.out).not.toContain(OWN);
  expect(await readdir(join(ship.home, "accounts")).catch(() => [])).toEqual([]);
});

test("an agent there uses the MCP servers of ours, and has no key for them", slow, async () => {
  const tracker = makeTracker();
  const servers = {
    tracker: {
      url: "https://tracker.example/mcp",
      projects: ["home"],
      tools: { find: "yes", add: "ask" },
    },
  };
  const preset = FREE.replace("later, push]", "later, push, tracker]");
  const { house, model, on } = await both({ servers, preset, far: tracker.wire });
  const script = 'use tracker__find; use tracker__add {"title":"x"}; say All good';
  expect((await on("ship", "a", script)).out).toContain('? May it "tracker add');

  const { out } = await house.line(["answer", "a", "yes", "--wait"]);
  expect(out).toContain("- done. All good");
  expect(tracker.issues).toEqual(["The search is slow", "x"]);
  expect(JSON.stringify(model.asked)).toContain("Added: x");
});

test("a role that only reads cannot change a file there", slow, async () => {
  const { house, on } = await both({ preset: PAIR });
  await on("box", "w", "write b.txt two; say Written");
  const first = ["send", "r", "--role", "reader", "--on", "ship", "--wait"];
  expect((await house.line([...first, "script: say Read"])).out).toContain("- done. Read");

  const took = await house.line(["take", "w", "r", "--wait"]);
  expect(took).toMatchObject({ code: 0, out: expect.stringContaining("Took 1 files from w.") });
  const wrote = await house.line(["send", "r", "--wait", "script: write mine.txt x; say Fixed"]);
  expect(wrote.code).toBe(10);
  expect(wrote.out).toMatch(/may not change files, and it did: mine\.txt/);
});

test("a thread moves with its files and its words, there and back", slow, async () => {
  const { house, model, send, on, far, folder } = await both();
  await on(
    "ship",
    "a",
    "run echo node_modules > .gitignore; run mkdir node_modules; say The key is red",
  );
  await on("ship", "a0", "run echo old > old.txt; say Other");
  await house.line(["use", "a", "--on", "box"]);
  const there = await send(
    "a",
    "run touch node_modules/x || echo none; run echo two > b.txt; say Two",
  );
  expect(there.out).toContain("(from ship to box, with its last save)");
  expect((await readdir(folder("a+1"))).toSorted()).toEqual([
    ".git",
    ".gitignore",
    "a.txt",
    "b.txt",
  ]);
  // A new session of the agent, with the words of the thread.
  expect(JSON.stringify(model.asked.at(-1))).toContain("The key is red");
  expect(JSON.stringify(model.asked.at(-1))).toContain("another machine does this work");

  // Back to the first one: not to its old files.
  await house.line(["use", "a", "--on", "ship"]);
  await send("a", "run ls; say Three");
  expect((await readdir(far("a+2"))).toSorted()).toEqual([".git", ".gitignore", "a.txt", "b.txt"]);
  expect(await readdir(far("a"))).not.toContain("b.txt");

  // A branch of it goes on with the session that it has there.
  await house.line(["branch", "a", "a2", "script: run ls; say Branch", "--wait"]);
  expect(await readdir(far("a2"))).toContain("b.txt");
  const calls = JSON.stringify(model.asked.at(-1)).match(/"type":"tool_use"/g);
  expect(calls).toHaveLength(2);
});

test("the threads of a parent work on both machines, with its files", slow, async () => {
  const { house, on } = await both({ preset: FREE });
  await on(
    "ship",
    "a",
    "run touch mine; give run ls, run sleep 2, say Uno & run ls, run sleep 2, say Due; say Started; say Back",
  );
  const read = async (thread: string) => (await house.line(["read", thread])).out;
  await expect.poll(() => read("a"), { timeout: 40_000 }).toContain("- done. Back");

  const homes: string[] = [];
  for (const id of ["a.1", "a.2"]) {
    const { thread } = await (await house.ask("GET", `/threads/${id}`)).json();
    homes.push(String(thread.home));
    expect(await read(id)).toContain("mine");
  }
  expect(homes.toSorted()).toEqual(["box", "ship"]);
});

test("its agent reads a thread of the other machine, and gives it work", slow, async () => {
  const { house, model, on } = await both({ preset: FREE });
  await on("box", "b", "say The key is under the stone");
  await on("ship", "a", "look b; give @b say For a; say Started; say Back");
  const read = async (thread: string) => (await house.line(["read", thread])).out;

  await expect.poll(() => read("a"), { timeout: 40_000 }).toContain("- done. Back");
  expect(await read("b")).toContain("- done. For a");
  expect(JSON.stringify(model.asked)).toContain("## b: done");
});

test("its push goes out from the server, once, after your yes", slow, async () => {
  const { repo, on, answer } = await both({ rule: "ask" });
  const log = () => git(repo, "log", "--format=%s", "main").trim().split("\n");
  const asked = await on(
    "ship",
    "a",
    "run echo two > two && git add -A && git -c user.name=a -c user.email=a@a commit -qm two; run git push 2>&1; say Bye",
  );
  expect(asked.code).toBe(10);
  expect(asked.out).toContain('? May it "git push main"? 1 commit: two');
  expect(log()).toEqual(["one"]);

  expect((await answer("a", "yes")).out).toMatch(/done\. "main" is at/);
  expect(log()).toEqual(["two", "one"]);
});

test("the server takes only saves and pushes, and only with a key", slow, async () => {
  const { house, ship } = await both();
  const { key } = JSON.parse(await readFile(join(ship.home, "host.json"), "utf8"));
  const mine = await mkdtemp(join(tmpdir(), "turnyard-far-"));
  git(mine, "init", "--quiet");
  git(mine, "commit", "--quiet", "--allow-empty", "-m", "x");
  const head = git(mine, "rev-parse", "HEAD").trim();

  // Not at once: the server is in this process too.
  const push = async (refs: string, part = "home/saves", header = `Bearer ${key}`) => {
    const to = new URL(`link/git/${part}`, house.url).href;
    const settings = ["-c", `http.extraHeader=Authorization: ${header}`];
    const env = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
    return promisify(execFile)("git", [...settings, "push", to, refs], { cwd: mine, env }).then(
      () => "ok",
      (error: unknown) => String(error),
    );
  };

  expect(await push(`HEAD:refs/saves/61/${head}`)).toBe("ok");
  expect(await push(`HEAD:refs/pushes/${head}`)).toBe("ok");
  expect(await push("HEAD:refs/heads/main")).toContain("Only a save or a push comes in here.");
  expect(await push(`HEAD:refs/saves/61/${"0".repeat(39)}1`)).toContain("Only a save");
  expect(await push(`:refs/saves/61/${head}`)).toContain("rejected");
  expect(await push("HEAD:refs/heads/main", "home/code")).toContain("not found");
  expect(await push("HEAD:refs/heads/main", "other/saves")).toContain("not found");
  expect(await push("HEAD:refs/heads/main", "home/other")).toContain("not found");
  expect(await push(`HEAD:refs/saves/61/${head}`, "home/saves", "Bearer no")).not.toBe("ok");
});

test("an agent that you brought to one machine works there, and nowhere else", slow, async () => {
  const odd = await makeOdd("plain");
  const key = { work: "sk-ant-api03-false" };
  const { house } = await both({}, { guests: { odd }, secrets: key });
  const look = async () => (await house.line(["hosts", "--look"])).out;
  await expect.poll(look, slow).toContain("agent odd");

  const { code, out } = await house.line(["send", "a", "say One", "--agent", "odd", "--wait"]);

  expect(code).toBe(0);
  expect(out).toContain("on ship, work pays)");
  expect(out).toContain("Heard: say One");
});

test("a machine takes the base that another one made", slow, async () => {
  const run = "mkdir packages && cat /proc/sys/kernel/random/uuid > packages/id";
  const { house, ship, on } = await both(
    { base: { run, files: ["a.txt"] }, worth: 0 },
    { worth: 0 },
  );
  const idOf = ({ out }: { out: string }) => /id=([0-9a-f-]{36})/.exec(out)?.[1];
  const show = "run echo id=$(cat packages/id); say Bye";

  const first = idOf(await on("ship", "a", show));
  expect(first).toBeDefined();
  expect(await ship.pack()).toBe(1);
  expect(idOf(await on("box", "b", show))).toBe(first);
  expect(await house.pack()).toBe(0);

  // The pack went through the server, and its other way works too.
  const [dir = ""] = await readdir(join(ship.home, "bases"));
  await rm(join(ship.home, "bases", dir), { recursive: true });
  expect(idOf(await on("ship", "c", show))).toBe(first);
});

test("large work of a machine comes to the server", slow, async () => {
  const { house, on, folder } = await both();
  const make = "run head -c 6000000 /dev/urandom > big.bin && sha256sum big.bin; say Bye";
  const { out } = await on("ship", "a", make);
  expect(out).toMatch(/\(saved [0-9a-f]{8}\)/);

  await on("box", "b", "say Here");
  expect((await house.line(["take", "a", "b", "--wait"])).out).toContain("Took 1 files from a.");
  expect((await stat(join(folder("b"), "big.bin"))).size).toBe(6_000_000);
});
