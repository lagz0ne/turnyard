import { mkdir, readdir, readFile, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { exits } from "@tinkered/cli/test";
import { createScope, operation } from "@tinkered/core";
import { afterEach, expect, test } from "vite-plus/test";
import { z } from "zod/mini";

import { bases } from "@/host/bases";
import { folders } from "@/host/folders";
import { packStore } from "@/host/pack-store";
import { packs } from "@/host/packs";
import { type Project, projects, projectShape } from "@/host/projects";
import { shelf } from "@/stores/shelf";

import { begin, closeAll, closers, containers, git, makeRepo, slow } from "./coder";
import { makeRunner } from "./house";

// A base: the code with its packages, that all threads of a machine share.

afterEach(closeAll);

/** A repository that says what its packages are, in the file `lock`. */
const makeShop = async () => {
  const repo = await makeRepo();
  const commit = async (name: string, text: string) => {
    await writeFile(join(repo, name), text);
    git(repo, "add", "-A");
    git(repo, "commit", "--quiet", "-m", name);
  };
  await commit(".gitignore", "packages\n");
  await commit("lock", "1");
  return { repo, commit };
};

/** Each time that it runs, `packages/id` is another one. */
const install =
  "mkdir packages && cat lock > packages/lock && cat /proc/sys/kernel/random/uuid > packages/id";

const base: Project["base"] = { run: install, files: ["lock"] };

const idIn = (out: string) => /id=([0-9a-f-]{36})/.exec(out)?.[1];

const SHOW = "run echo id=$(cat packages/id) lock=$(cat packages/lock) $(ls)";

test("threads share a base, and each writes only in its own layer", slow, async () => {
  const { repo, commit } = await makeShop();
  const { house, send } = await begin({ repo, base });

  const first = await send("a", `${SHOW}; say Bye`);
  const id = idIn(first.out);
  expect(id).toBeDefined();
  await send("a", "run echo mine > packages/id && rm a.txt && echo new > b.txt; say Bye");

  // A new commit with the same packages needs no new base.
  await commit("c.txt", "three");
  const second = await send("b", `${SHOW}; say Bye`);
  expect(idIn(second.out)).toBe(id);
  expect(second.out).toContain("lock=1 a.txt c.txt lock packages");
  expect((await send("a", `run cat packages/id && ls; say Bye`)).out).toMatch(
    /mine\s+b\.txt\s+lock/,
  );

  // Other packages need one. The old threads keep theirs.
  await commit("lock", "2");
  const third = await send("c", `${SHOW}; say Bye`);
  expect(idIn(third.out)).not.toBe(id);
  expect(third.out).toContain("lock=2");
  expect(idIn((await send("b", `${SHOW}; say Bye`)).out)).toBe(id);
  expect(await readdir(join(house.home, "bases"))).toHaveLength(2);
  expect(containers(house.home)).toBe("");
});

test("save, take and branch work the same over a base", slow, async () => {
  const { repo } = await makeShop();
  const { house, send } = await begin({ repo, base });

  const { out } = await send("a", "run echo two > b.txt && rm a.txt; say Bye");
  expect(out).toMatch(/\(saved [0-9a-f]{8}, without packages\/\)/);
  await send("b", "run echo three > c.txt; say Bye");
  expect((await house.line(["take", "a", "b", "--wait"])).code).toBe(0);
  const { out: after } = await send("b", `${SHOW}; say Bye`);
  expect(after).toContain("b.txt c.txt lock packages");

  const branch = ["branch", "a", "d", `script: ${SHOW}; say Bye`, "--wait"];
  const { out: other } = await house.line(branch);
  expect(other).toContain("b.txt lock packages");
  expect(idIn(other)).toBe(idIn(after));
});

/** Only the folders, with no agent. `stores`: another server uses this object store too. */
const beginAlone = async (
  repo: string,
  home: string,
  more: Partial<Project> = {},
  { stores, worth = 0 }: { stores?: string; worth?: number } = {},
) => {
  const all = { home: projectShape.parse({ repo, accounts: ["work"], base, ...more }) };
  const work = projects({ all });
  const { tool, fast, runs, runner } = makeRunner(home, { PATH: process.env.PATH });
  const place = folders({ home, runner: runs, once: runner.once });
  const pass = operation({
    label: "bases.test.pass",
    input: z.object({ hosts: z.array(z.string()) }),
    run: async () => ({ pass: "p", end: () => undefined }),
  });
  const own = shelf({ dir: stores ?? home });
  const shed = packStore({ objects: own.objects, temp: join(home, "temp") });
  const packing = packs({
    home,
    once: runner.once,
    find: shed.find,
    read: shed.read,
    write: shed.write,
    done: shed.done,
    shared: stores !== undefined,
    worth,
  });
  const ground = bases({
    home,
    door: home,
    project: work.find,
    way: pass,
    once: runner.once,
    git: place.git,
    newest: place.newest,
    has: place.has,
    place: place.open,
    bring: packing.bring,
    mark: packing.mark,
    kind: "test",
  });
  const tools = [work, tool, fast, place, own, shed, packing, ground];
  const scope = await createScope({
    capsules: [exits({ file: process.env.TINKER_EXITS }), ...tools],
  }).ready;
  closers.push(() => scope.close());

  const open = (id: string, until?: AbortSignal) => {
    const lease = { n: 0, until: 0, wrote: 0 };
    const of = { id, project: "home", agent: "claude", title: "", rev: 0, lease, last: 0 };
    const thread = { ...of, waiting: [], paused: false };
    return scope.run(ground.open, { input: { thread, repo, image: "turnyard", until } });
  };
  /** Runs a script in the folder of a thread. */
  const run = async (id: string, script: string) => {
    const { work, reads } = await open(id);
    const mounts = reads.map((path) => `${path}:${path}:ro`);
    return scope.run(runner.once, {
      input: { image: "turnyard", work, mounts, script, args: [] },
    });
  };
  return { open, run, pack: () => scope.run(packing.round), shed, scope };
};

const makeHome = async () => join(await makeRepo(), "home");

test("a base that cannot be made says why, and leaves nothing behind", slow, async () => {
  const { repo } = await makeShop();
  const home = await makeHome();
  const { open: broken } = await beginAlone(repo, home, {
    base: { run: "echo no such package >&2; exit 3", files: ["lock"] },
  });
  await expect(broken("a")).rejects.toThrow(
    "The base of this project was not made. no such package",
  );
  expect(await readdir(join(home, "bases"))).toEqual([]);

  const { open: other } = await beginAlone(repo, home, {
    base: { run: install, files: ["bun.lock"] },
  });
  await expect(other("a")).rejects.toThrow('The base needs "bun.lock"');

  // A server that ends does not wait for the packages.
  const { open: long } = await beginAlone(repo, home, {
    base: { run: "sleep 50", files: ["lock"] },
  });
  const over = new AbortController();
  const one = long("a", over.signal);
  setTimeout(() => over.abort(), 1500);
  await expect(one).rejects.toThrow("The operation was aborted.");
  expect(containers(home)).toBe("");
});

test("two new threads wait for one base, and an old one goes away", slow, async () => {
  const { repo, commit } = await makeShop();
  const home = await makeHome();
  const { open } = await beginAlone(repo, home);
  const all = join(home, "bases");
  await Promise.all([open("a"), open("b")]);
  const [used = ""] = await readdir(all);
  expect(await readdir(all)).toEqual([used]);

  // Nobody has this one, and nobody wanted it for eight days.
  const long = new Date(Date.now() - 8 * 24 * 60 * 60_000);
  await mkdir(join(all, "old"));
  await mkdir(join(all, "new"));
  for (const name of ["old", used]) await utimes(join(all, name), long, long);
  await commit("lock", "2");
  const { work } = await open("c");
  expect(work).toMatchObject({ base: expect.stringContaining(all) });
  const left = await readdir(all);
  expect(left).toHaveLength(3);
  expect(left).toEqual(expect.arrayContaining([used, "new"]));
  expect(await readFile(join(all, used, "files", "packages", "lock"), "utf8")).toBe("1");
});

/** Two servers with one object store, each with its own disk. */
const beginTwo = async (more: Partial<Project> = {}) => {
  const shop = await makeShop();
  const stores = await makeHome();
  const [homeA, homeB] = [await makeHome(), await makeHome()];

  const a = await beginAlone(shop.repo, homeA, more, { stores });
  const b = await beginAlone(shop.repo, homeB, more, { stores });
  const packed = () => readdir(join(stores, "packs", "home")).catch(() => []);
  return { ...shop, stores, homeA, homeB, a, b, packed };
};

const ID = "cat packages/id packages/lock";

test("another host takes a packed base, and installs nothing", slow, async () => {
  const { commit, a, b, homeB, packed } = await beginTwo();
  const id = await a.run("a", ID);
  expect(await packed()).toEqual([]);
  expect(await a.pack()).toBe(1);
  // It is done once.
  expect(await a.pack()).toBe(0);
  expect(await packed()).toHaveLength(1);

  // The code is newer now, and the packages are the same ones.
  await commit("c.txt", "three");
  expect(await b.run("b", ID)).toBe(id);
  expect(await b.run("b", "ls; git status --short; git log --format=%s")).toBe(
    "a.txt\nc.txt\nlock\npackages\nc.txt\nlock\n.gitignore\none",
  );
  const config = await b.run("b", "git config remote.origin.url; cat .git/objects/info/alternates");
  expect(config.split("\n").every((line) => line.startsWith(homeB))).toBe(true);
  const [dir = ""] = await readdir(join(homeB, "bases"));
  expect((await readdir(join(homeB, "bases", dir))).toSorted()).toEqual(["commit", "files"]);
  // It was not made here, so it is not packed again.
  expect(await b.pack()).toBe(0);
});

test("a broken pack costs only time, and a thread says nothing of it", slow, async () => {
  const { stores, a, b, homeB } = await beginTwo();
  const id = await a.run("a", ID);
  await a.pack();
  const at = join(stores, "packs", "home");
  const files = await readdir(at, { recursive: true });
  const piece = files.find((file) => file.endsWith("/0")) ?? "";
  const whole = await readFile(join(at, piece));
  await writeFile(join(at, piece), whole.subarray(0, whole.length / 2));

  const other = await b.run("b", ID);
  expect(other).toMatch(/^[0-9a-f-]{36}\s1$/);
  expect(other).not.toBe(id);
  const [dir = ""] = await readdir(join(homeB, "bases"));
  // It made its own one. There is a pack already, so it brings no second one.
  expect((await readdir(join(homeB, "bases", dir))).toSorted()).toEqual([
    "commit",
    "files",
    "pack.json",
  ]);
  expect(await b.pack()).toBe(1);
  expect((await readdir(join(homeB, "bases", dir))).toSorted()).toEqual(["commit", "files"]);
  expect(await readdir(at, { recursive: true })).toHaveLength(files.length);
});

test("a base is packed only for another host, and only when it was slow", slow, async () => {
  const { repo } = await makeShop();
  const alone = await beginAlone(repo, await makeHome());
  await alone.open("a");
  expect(await alone.pack()).toBe(0);

  const stores = await makeHome();
  const quick = await beginAlone(repo, await makeHome(), {}, { stores, worth: 60_000 });
  await quick.open("a");
  expect(await quick.pack()).toBe(0);

  const two = await beginAlone(repo, await makeHome(), { machines: ["here", "desk"] });
  await two.open("a");
  expect(await two.pack()).toBe(1);
});

test("the newest pack counts, and an old one goes away", async () => {
  const at = await makeHome();
  const { scope, shed } = await beginAlone(at, at);
  const which = { project: "home", name: "0".repeat(24) };
  const commit = "a".repeat(40);
  const bring = async (age: number, text: string) => {
    const id = `${Date.now() - age}-00000000`;
    const bytes = new TextEncoder().encode(text);
    await scope.run(shed.write, { input: { ...which, id, piece: 0, bytes } });
    await scope.run(shed.done, { input: { ...which, pack: { id, commit, pieces: 1 } } });
    return id;
  };

  const find = () => scope.run(shed.find, { input: which });
  expect(await find()).toBeUndefined();
  // Nobody wanted this one for eight days: it goes as soon as it is whole.
  await bring(8 * 24 * 60 * 60_000, "old");
  expect(await find()).toBeUndefined();
  await bring(1000, "one");
  const id = await bring(0, "two");
  expect(await find()).toEqual({ id, commit, pieces: 1 });
  const bytes = await scope.run(shed.read, { input: { ...which, id, piece: 0 } });
  expect(new TextDecoder().decode(bytes)).toBe("two");
});
