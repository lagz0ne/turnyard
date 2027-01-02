import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, expect, test } from "vite-plus/test";

import { begin, closeAll, git, makeRepo, slow } from "./coder";
import { PAIR } from "./rights";

// The files of the threads: a save after each run, work that goes from one to another, and branches.

afterEach(closeAll);

/** What a save holds: each file with its text. */
const makeSaves = (home: string) => {
  const store = async () => {
    const [name = ""] = await readdir(join(home, "saves"));
    return join(home, "saves", name);
  };
  return {
    store,
    of: async (thread: string) => {
      const at = await store();
      const name = Buffer.from(thread).toString("hex");
      const refs = git(at, "for-each-ref", "--format=%(objectname)", `refs/saves/${name}`);
      return refs.trim().split("\n").filter(Boolean);
    },
    files: async (commit: string) => {
      const at = await store();
      const names = git(at, "ls-tree", "-r", "--name-only", commit).trim().split("\n");
      return Object.fromEntries(names.map((name) => [name, git(at, "show", `${commit}:${name}`)]));
    },
  };
};

const savedIn = (out: string) => [...out.matchAll(/\(saved ([0-9a-f]{8})/g)].map(([, id]) => id);

test("a save has all files of a run, and leaves the Git of the agent alone", slow, async () => {
  const { house, folder, send } = await begin({ repo: await makeRepo() });
  const saves = makeSaves(house.home);

  const { out } = await send(
    "a",
    "run printf 'log\\n' > .gitignore && echo x > log && mkdir -p d && echo two > d/b.txt && rm a.txt; run git add d && git status --short; say Bye",
  );
  expect(out).toContain("A  d/b.txt");
  expect(out).toMatch(/\(saved [0-9a-f]{8}, without log\)/);
  const [first = ""] = await saves.of("a");
  expect(await saves.files(first)).toEqual({ ".gitignore": "log\n", "d/b.txt": "two\n" });
  expect(git(folder("a"), "log", "--format=%s")).toBe("one\n");
  expect(git(folder("a"), "status", "--short")).toBe(" D a.txt\nA  d/b.txt\n?? .gitignore\n");

  // A run that changes nothing makes no save.
  expect(savedIn((await send("a", "say Bye")).out)).toEqual([]);
  // A commit of the agent is in the next one.
  await send("a", "run git -c user.name=a -c user.email=a@a commit -qam mine; say Bye");
  const [last = ""] = (await saves.of("a")).filter((one) => one !== first);
  expect(git(await saves.store(), "log", "--format=%s", `${last}^1`)).toBe("mine\none\n");
});

test("settings in the folder of an agent run nothing on this machine", slow, async () => {
  const { house, folder, send } = await begin({ repo: await makeRepo() });
  const bad = `touch ${house.home}/hacked`;
  const { code, out } = await send(
    "a",
    [
      `run git config core.fsmonitor '${bad}'`,
      `run git config filter.x.clean '${bad}' && git config core.hooksPath hooks`,
      "write .gitattributes * filter=x",
      `run mkdir hooks && printf '#!/bin/sh\\n${bad}\\n' > hooks/post-checkout && chmod +x hooks/*`,
      "write new.txt hello",
      "say Bye",
    ].join("; "),
  );
  expect(code).toBe(0);
  expect(savedIn(out)).toHaveLength(1);
  expect((await house.line(["take", "a", "b", "--wait"])).out).toContain("new.txt");
  expect((await house.line(["branch", "a", "c", "script: say Bye", "--wait"])).code).toBe(0);

  expect(await readdir(folder("c"))).toContain("new.txt");
  expect(await readdir(house.home)).not.toContain("hacked");
});

test("take brings changes together, again and again", slow, async () => {
  const { house, folder, send } = await begin({ repo: await makeRepo() });
  const read = (thread: string, name: string) => readFile(join(folder(thread), name), "utf8");
  const take = async (from: string, to: string, ...words: string[]) =>
    house.line(["take", from, to, ...words, "--wait"]);
  await Promise.all([
    send("a", "write new.txt a; write d.txt a; say Bye"),
    send("b", "write b.txt b; say Bye"),
  ]);

  const first = await take("a", "b");
  expect(first.code).toBe(0);
  expect(first.out).toContain("> Take the work of a.");
  expect(first.out).toContain("From a: d.txt, new.txt");
  expect(first.out).toContain("- done. Took 2 files from a.");
  expect(await read("b", "new.txt")).toBe("a");
  expect(await read("b", "b.txt")).toBe("b");

  // The next time, only what is new comes: it also takes a file away.
  await send("a", "write new.txt a2; run rm d.txt; say Bye");
  expect((await take("a", "b")).out).toContain("From a: d.txt, new.txt");
  expect(await read("b", "new.txt")).toBe("a2");
  expect(await readdir(folder("b"))).not.toContain("d.txt");
  expect((await take("a", "b")).out).toContain("From a: nothing new");
  expect((await take("b", "a")).out).toContain("From b: b.txt");
});

test("when both changed one place, nothing is written and the agent gets it", slow, async () => {
  const { model, house, folder, send } = await begin({ repo: await makeRepo() });
  await Promise.all([
    send("a", "write a.txt from a; write free.txt a; say Bye"),
    send("b", "write a.txt from b; say Bye"),
  ]);

  const words =
    "script: run cat a.txt; run ls free.txt; write a.txt both; write free.txt a; say Bye";
  const { code, out } = await house.line(["take", "a", "b", words, "--wait"]);
  expect(code).toBe(0);
  expect(out).toContain("Both threads changed: a.txt");
  expect(out).toContain("Bash cat a.txt: from b");
  expect(out).toContain("Bash ls free.txt: failed. ");
  const heard = JSON.stringify(model.asked.at(-1)?.messages);
  const [, commit = ""] = /is the commit ([0-9a-f]{40})/.exec(heard) ?? [];
  expect(heard).toContain("both of you changed: a.txt");

  // Its Git can read the work of the other thread.
  const look = await send("b", `run git show ${commit}:a.txt; say Bye`);
  expect(look.out).toContain(": from a");
  // It is joined now, so it does not come again.
  expect((await house.line(["take", "a", "b", "--wait"])).out).toContain("nothing new");
  expect(await readFile(join(folder("b"), "a.txt"), "utf8")).toBe("both");
});

test("a branch knows the words and has the files of that moment", slow, async () => {
  const { model, house, folder, send } = await begin({ repo: await makeRepo() });
  await send("a", "run git checkout -q -b work; write a.txt one-a; say First");
  await send("a", "write a.txt two-a; write late.txt x; say Second");

  const words = ["script: write b.txt b; run git status --short --branch; say Bye", "--wait"];
  const { code, out } = await house.line(["branch", "a", "b", ...words, "--after", "1"]);
  expect(code).toBe(0);
  expect(out).toContain("## work\n M a.txt\n?? b.txt");
  expect((await readdir(folder("b"))).toSorted()).toEqual([".git", "a.txt", "b.txt"]);
  expect(await readFile(join(folder("b"), "a.txt"), "utf8")).toBe("one-a");
  const heard = JSON.stringify(model.asked.at(-1)?.messages);
  expect(heard).toContain("say First");
  expect(heard).not.toContain("say Second");

  // Both go on, each with its own.
  await send("b", "say Third");
  expect(JSON.stringify(model.asked.at(-1)?.messages)).toContain("say First");
  await send("a", "say Fourth");
  const old = JSON.stringify(model.asked.at(-1)?.messages);
  expect(old).toContain("say Second");
  expect(old).not.toContain("b.txt b");
  // A branch can take its work back to where it came from.
  expect((await house.line(["take", "b", "a", "--wait"])).out).toContain("From b: b.txt");
});

test("threads with no repository can save, take and branch too", slow, async () => {
  const { house, folder, send } = await begin();
  await send("a", "write x.txt x; say Bye");
  await send("b", "write y.txt y; say Bye");

  expect((await house.line(["take", "a", "b", "--wait"])).out).toContain("From a: x.txt");
  await house.line(["branch", "b", "c", "script: say Bye", "--wait"]);
  expect((await readdir(folder("c"))).toSorted()).toEqual([".git", "x.txt", "y.txt"]);
});

test("a save that fails is said, and the next one has all", slow, async () => {
  const { house, send } = await begin();
  await send("a", "write x.txt x; say Bye");
  const store = await makeSaves(house.home).store();
  const own = join(house.home, "own", "a");

  // A broken index is made again.
  await writeFile(join(own, "index"), "broken");
  expect(savedIn((await send("a", "write y.txt y; say Bye")).out)).toHaveLength(1);

  await mkdir(join(own, "pack"));
  const { code, out } = await send("a", "write z.txt z; say Bye");
  expect(code).toBe(0);
  expect(out).toContain("(not saved, so another thread cannot take it: ");
  expect((await house.line(["take", "a", "b"])).note).toContain("no save of its last files");
  expect((await house.line(["branch", "a", "b", "x"])).note).toContain("are not saved");
  expect(git(store, "for-each-ref").trim().split("\n")).toHaveLength(2);
});

test(
  "a role that only reads: what it took is fine, and a change of its own is not",
  slow,
  async () => {
    const { house, folder, send } = await begin({ repo: await makeRepo(), preset: PAIR });
    await send("w", "write b.txt two; say Written");

    const reads = ["send", "r", "--role", "reader", "--wait"];
    const looked = await house.line([...reads, "script: run cat a.txt; say Read"]);
    expect(looked).toMatchObject({ code: 0, out: expect.stringContaining("- done. Read") });
    const took = await house.line(["take", "w", "r", "--wait"]);
    expect(took).toMatchObject({ code: 0, out: expect.stringContaining("Took 1 files from w.") });
    expect(await readFile(join(folder("r"), "b.txt"), "utf8")).toBe("two");

    const wrote = await house.line([
      ...reads.slice(0, 2),
      "--wait",
      "script: write mine.txt x; say Fixed",
    ]);
    expect(wrote.code).toBe(10);
    expect(wrote.out).toMatch(/may not change files, and it did: mine\.txt/);
    expect(wrote.out).not.toContain("- done. Fixed");
  },
);
