import { chmod, mkdir, mkdtemp, readdir, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { exits } from "@tinkered/cli/test";
import { createScope, operation } from "@tinkered/core";
import { afterEach, describe, expect, test } from "vite-plus/test";

import { clear } from "@/host/clear";
import { docker } from "@/host/docker";
import { folders } from "@/host/folders";
import { dirOf, signOf } from "@/host/names";
import { shelf } from "@/stores/shelf";
import type { Gone } from "@/thread/gone";

import { begin, closeAll, closers, git, makeLate, makeRepo, slow } from "./coder";
import { makeHouse } from "./house";
import { joinAs, makeShip } from "./ship";
import { makeWorld } from "./world";

// You delete a thread: its words go at once, and its files on each machine soon after.

afterEach(closeAll);

const MINUTE = 60_000;
/** The save of a file that a person added. */
const FILE = "f".repeat(40);

const calm = async (options: Parameters<typeof makeWorld>[0] = {}) => {
  const world = await makeWorld(options);
  closers.push(world.close);
  const { scope, core } = world.at();
  const run = async (thread: string, id: string, text: string, more = {}) => {
    const got = await scope.run(core.send, {
      input: { thread, id, by: "ann", text, ...more },
    });
    await world.settle();
    return got;
  };
  return {
    world,
    run,
    remove: async (thread: string) => {
      const got = await scope.run(core.remove, { input: { thread, by: "ann" } });
      await world.settle();
      return got;
    },
    state: (thread: string) => scope.run(core.state, { input: { thread } }),
    lines: (thread: string) => scope.run(core.read, { input: { thread, after: 0 } }),
    find: async () => (await scope.run(core.find, { input: {} })).map(({ id }) => id),
    gone: () => scope.run(core.gone),
  };
};

describe("the thread", () => {
  test("goes with all its words, and nobody gets its name again", async () => {
    const { world, run, remove, state, lines, find, gone } = await calm();
    const files = [{ name: "a.txt", save: FILE, size: 1 }];
    await run("a", "a1", "say hi", { files });
    await run("b", "b1", "say hi");

    expect(await remove("a")).toMatchObject({ kind: "step", thread: { title: "", waiting: [] } });
    expect(await state("a")).toBeUndefined();
    expect(await lines("a")).toEqual([]);
    expect(await find()).toEqual(["b"]);

    const why = '"a" is deleted. Give a new thread another name.';
    expect(await run("a", "a1", "say hi")).toMatchObject({ kind: "no", why });
    expect(await remove("a")).toMatchObject({ kind: "same" });
    expect(await remove("c")).toMatchObject({ kind: "no", why: 'There is no thread "c".' });

    // A machine hears about it a minute later: then no step from before can come.
    expect(await gone()).toEqual({ gone: [], kept: [] });
    const since = world.now();
    expect(await world.until(async () => (await gone()).gone.length > 0)).toBe(true);
    expect(world.now() - since).toBeGreaterThan(MINUTE / 2);
    expect(await gone()).toEqual({
      gone: [{ id: "a", project: "home", saves: [FILE] }],
      kept: [],
    });
  });

  test("keeps its files while another thread still starts from them", async () => {
    const { world, run, remove, state, gone } = await calm({ files: true });
    const scope = world.at();
    await run("a", "a1", "say hi");
    const notBefore = world.now() + 60 * MINUTE;
    await run("b", "b1", "say hi", { branch: { thread: "a" }, notBefore });
    const files = [{ name: "a.txt", save: FILE, size: 1 }];
    await run("c", "c1", "say hi", { files });
    await run("d", "d1", "say hi", { files, notBefore });
    await remove("a");
    await remove("c");
    expect(await world.until(async () => (await gone()).gone.length > 0)).toBe(true);
    // `b` needs the files of `a`, and `d` the file that `c` had too.
    const first = (await state("b"))?.saved;
    expect(first).toBeDefined();
    const held = await gone();
    expect(held.gone).toEqual([{ id: "c", project: "home", saves: [FILE] }]);
    expect(new Set(held.kept)).toEqual(new Set([FILE, first]));

    expect(await world.until(async () => (await state("b"))?.saved !== first)).toBe(true);
    await world.settle();
    expect(await gone()).toMatchObject({ gone: [{ id: "a" }, { id: "c" }], kept: [] });

    // A branch or a take cannot start from it any more.
    const why = 'There is no thread "a".';
    expect(await run("e", "e1", "say hi", { branch: { thread: "a" } })).toMatchObject({ why });
    expect(await run("b", "b2", "say hi", { take: "a" })).toMatchObject({ why });
    expect(await scope.scope.run(scope.core.why, { input: { thread: "a" } })).toBeUndefined();
  });
});

const isThere = (path: string) =>
  stat(path).then(
    () => true,
    () => false,
  );

/** The cleaning of one machine, with threads that the test calls deleted. */
const makeClear = async (
  home: string,
  all: Gone["gone"],
  objects?: string,
  kept: string[] = [],
) => {
  const env = { PATH: process.env.PATH };
  const tool = docker({ home, env });
  const place = folders({ home, runner: "docker", once: tool.once });
  const bundles = objects === undefined ? undefined : shelf({ dir: objects });

  const gone = operation({ label: "test.gone", run: async () => ({ gone: all, kept }) });
  const own = clear({
    home,
    gone,
    git: place.git,
    volume: tool.dropVolume,
    objects: bundles?.objects,
  });

  const scope = await createScope({
    capsules: [
      exits({ file: process.env.TINKER_EXITS }),
      tool,
      place,
      ...(bundles ? [bundles] : []),
      own,
    ],
  }).ready;
  closers.push(() => scope.close());
  return { round: () => scope.run(own.round) };
};

test("each name of a thread is the name of a folder", async () => {
  const scope = createScope({ capsules: [exits({ file: process.env.TINKER_EXITS })] });
  closers.push(() => scope.close());
  const sign = (id: string) => scope.run(signOf, { input: { id } });

  expect(await sign("../a")).toBe("2e2e2f61");

  const long = "a".repeat(200);
  expect(await sign(long)).toHaveLength(165);
  expect(await sign(long)).not.toBe(await sign(`${long}b`));
  expect(await scope.run(dirOf, { input: { id: "../a", moves: 2 } })).toBe("%2E%2E%2Fa+2");
});

describe("its files", () => {
  test("go, and the ones of another thread stay", slow, async () => {
    const { house, send } = await begin({ repo: await makeRepo() });
    await send("a", "run echo two > b.txt; say Bye");
    await send("a.b", "run echo three > c.txt; say Bye");
    const has = async (kind: string) => (await readdir(join(house.home, kind))).toSorted();
    expect(await has("threads")).toEqual(["a", "a%2Eb"]);

    // What an agent can leave: a folder that nobody may open, and a file that you gave it.
    const closed = join(house.home, "threads", "a", "closed");
    await mkdir(join(closed, "deep"), { recursive: true });
    await chmod(closed, 0o000);
    await mkdir(join(house.home, "given", "61"), { recursive: true });
    // Its folder after a move, and its layers.
    await mkdir(join(house.home, "agents", "a+1"), { recursive: true });
    const layer = join(house.home, "layers", "a");
    await mkdir(join(layer, "one", "work", "work"), { recursive: true });
    const mark = { files: "/base", layer: "one" };
    await writeFile(join(layer, "mark"), JSON.stringify(mark));

    const { round } = await makeClear(house.home, [{ id: "a", project: "home", saves: [] }]);
    expect(await round()).toBeGreaterThan(5);
    for (const kind of ["threads", "agents", "own"]) expect(await has(kind)).toEqual(["a%2Eb"]);
    expect(await isThere(layer)).toBe(false);
    expect(await has("given")).toEqual(["612e62"]);

    const [name = ""] = await has("saves");
    const store = join(house.home, "saves", name);
    const refs = git(store, "for-each-ref", "--format=%(refname)", "refs/saves/")
      .trim()
      .split("\n");
    expect(refs).toHaveLength(1);
    expect(refs[0]).toContain(`refs/saves/${Buffer.from("a.b").toString("hex")}/`);
    // Nothing is left to do. And the other thread goes on.
    expect(await round()).toBe(0);
    expect((await send("a.b", "run cat c.txt; say Bye")).out).toContain("three");
  });
});

describe("its saves in the object store", () => {
  /** A store with one save for each thread. `b` goes on from the save of `a`. */
  const makeStores = async () => {
    const objects = await mkdtemp(join(tmpdir(), "turnyard-objects-"));
    const home = await mkdtemp(join(tmpdir(), "turnyard-home-"));
    const store = join(home, "saves", "s.git");
    await mkdir(join(home, "saves"), { recursive: true });
    git(home, "init", "--quiet", "--bare", store);
    await mkdir(join(objects, "saves", "s"), { recursive: true });

    const tree = git(store, "hash-object", "-t", "tree", "-w", "/dev/null").trim();
    const save = async (thread: string, ...parents: string[]) => {
      const before = parents.flatMap((parent) => ["-p", parent]);
      const commit = git(store, "commit-tree", tree, ...before, "-m", thread).trim();

      const sign = Buffer.from(thread).toString("hex");
      git(store, "update-ref", `refs/saves/${sign}/${commit}`, commit);
      git(store, "update-ref", `refs/vault/${commit}`, commit);
      await writeFile(join(objects, "saves", "s", commit), "a bundle");
      return commit;
    };
    const has = async () => (await readdir(join(objects, "saves", "s"))).toSorted();
    const refs = () =>
      git(store, "for-each-ref", "--format=%(refname)").split("\n").filter(Boolean);
    return { objects, home, store, save, has, refs };
  };

  const gone = (...ids: string[]) => ids.map((id) => ({ id, project: "home", saves: [] }));

  test("go, but not the ones that another thread goes on from", async () => {
    const { objects, home, save, has, refs } = await makeStores();
    const first = await save("a");
    const last = await save("a", first);
    const mine = await save("b", first);

    const one = await makeClear(home, gone("a"), objects);
    await one.round();
    expect(await has()).toEqual([first, mine].toSorted());
    expect(refs().filter((ref) => ref.endsWith(last))).toEqual([]);
    expect(refs().filter((ref) => ref.endsWith(first))).toHaveLength(2);

    const held = await makeClear(home, gone("a", "b"), objects, [mine]);
    await held.round();
    expect(await has()).toEqual([first, mine].toSorted());

    const both = await makeClear(home, gone("a", "b"), objects);
    await both.round();
    expect(await has()).toEqual([]);
    expect(refs()).toEqual([]);
  });

  test("Git makes its store small an hour later", async () => {
    const { home, store, save } = await makeStores();
    const commit = await save("a");
    const { round } = await makeClear(home, gone("a"));
    await round();
    const old = join(store, "turnyard-old");
    expect(await isThere(old)).toBe(true);
    // It is not the time yet.
    await round();
    expect(git(store, "cat-file", "-t", commit)).toBe("commit\n");

    const past = new Date(Date.now() - 3 * 60 * MINUTE);
    await utimes(old, past, past);
    const object = join(store, "objects", commit.slice(0, 2), commit.slice(2));
    await utimes(object, past, past);
    git(store, "update-ref", "-d", `refs/vault/${commit}`);
    await round();
    expect(await isThere(old)).toBe(false);
    expect(() => git(store, "cat-file", "-t", commit)).toThrow();
  });
});

test("you delete it in the command line, and a second machine hears it", slow, async () => {
  const { clock, pass } = makeLate();
  const house = await makeHouse({ machines: ["box", "ship"], clock });
  closers.push(house.close);
  const { out } = await house.line(["hosts", "--add", "ship"]);
  const [, code = ""] = /turnyard join \S+ (\S+)/.exec(out) ?? [];
  const { home } = await joinAs(house.url, code);
  const ship = await makeShip({ home });
  closers.push(ship.close);
  await house.line(["send", "a", "say hi", "--wait"]);
  await mkdir(join(home, "threads", "a"), { recursive: true });

  const asked = await house.line(["delete", "a"]);
  expect(asked.code).toBe(10);
  expect(asked.out).toContain("turnyard delete a --yes");
  expect((await house.line(["list"])).out).toContain("say hi");

  expect(await house.line(["delete", "a", "--yes"])).toMatchObject({
    code: 0,
    out: "a is deleted. Its files go in some minutes.\n",
  });
  await expect.poll(async () => (await house.line(["list"])).out).not.toContain("say hi");
  expect((await house.line(["read", "a"])).note).toContain('There is no "a".');
  expect((await house.line(["delete", "a", "--yes"])).out).toContain("is deleted");
  expect((await house.line(["records"])).out).toContain("deleted a thread");

  await ship.clear();
  expect(await isThere(join(home, "threads", "a"))).toBe(true);
  pass(2 * MINUTE);
  await ship.clear();
  expect(await isThere(join(home, "threads", "a"))).toBe(false);
});
