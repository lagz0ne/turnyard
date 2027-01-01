import { mkdtemp, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, afterEach, beforeAll, expect, test } from "vite-plus/test";

import { groups } from "@/page/hand";

import { begin, closeAll, closers, git, makeLate, makeRepo, type Options } from "./coder";
import { enter, makePhone, makeShelf } from "./phone";
import { makeWire, startNats, startPostgres } from "./stands";

// Two servers on one queue, each with its own folder: with the real Postgres and NATS, the real Claude
// Code, and a model that plays a script.

const slow = { timeout: 90_000 };

let stand: Awaited<ReturnType<typeof startPostgres>> | undefined;
let post: ReturnType<typeof startNats> | undefined;

beforeAll(async () => {
  post = startNats();
  stand = await startPostgres();
}, 60_000);

afterAll(async () => {
  post?.end();
  await stand?.end();
});

afterEach(closeAll);

const natsAt = () => post?.url ?? "";

/** `line`: the way of the first server to NATS. */
const makeYard = async (options: Options = {}, line = natsAt()) => {
  const work = await makeRepo();
  const repo = `${work}.git`;
  git(work, "branch", "-M", "main");
  git(work, "clone", "--quiet", "--bare", work, repo);

  const stores = {
    postgres: (await stand?.fresh()) ?? "",
    nats: natsAt(),
    files: await mkdtemp(join(tmpdir(), "turnyard-shared-")),
  };
  const server = (name: string, more: Options = {}) =>
    begin({
      repo,
      machines: ["one", "two"],
      among: { name, ...stores },
      ...options,
      ...more,
    });
  const first = { among: { name: "one", ...stores, nats: line } };
  return { repo, stores, server, one: await server("one", first), two: await server("two") };
};

type Yard = Awaited<ReturnType<Awaited<ReturnType<typeof makeYard>>["server"]>>;

/** Sends a task to this server, for an agent on that one. */
const on = ({ house }: Yard, name: string, thread: string, script: string) =>
  house.line(["send", thread, `script: ${script}`, "--wait", "--on", name]);

test(
  "each server shows and runs the work of both, and the files go between them",
  slow,
  async () => {
    const { one, two } = await makeYard();
    const { out } = await on(one, "two", "a", "run echo two > b.txt; say Bye");
    expect(out).toContain("Bye");
    expect((await readdir(two.folder("a"))).toSorted()).toEqual([".git", "a.txt", "b.txt"]);
    expect((await one.house.line(["read", "a"])).out).toContain("Bye");

    await on(two, "one", "b", "run echo three > c.txt; say Here");
    const took = await two.house.line(["take", "a", "b", "--wait"]);
    expect(took.out).toContain("Took 1 files from a.");
    expect((await readdir(one.folder("b"))).toSorted()).toEqual([
      ".git",
      "a.txt",
      "b.txt",
      "c.txt",
    ]);

    const look = async () => (await one.house.line(["hosts", "--look"])).out;
    await expect.poll(look, { timeout: 20_000 }).toMatch(/one[^]*two/);
  },
);

test("your yes at one server makes the push of the other one, once", slow, async () => {
  const { repo, one, two } = await makeYard({ rule: "ask" });
  const script =
    "run echo two > two && git add -A && git -c user.name=a -c user.email=a@a commit -qm two; run git push 2>&1; say Bye";
  const asked = await on(one, "two", "a", script);
  expect(asked.out).toContain('? May it "git push main"? 1 commit: two');

  expect((await one.answer("a", "yes")).out).toMatch(/done\. "main" is at/);
  expect(git(repo, "log", "--format=%s", "main").trim().split("\n")).toEqual(["two", "one"]);
  expect((await two.house.line(["read", "a"])).out).toContain("Bye");
});

test("a thread that you delete at one server goes on both, with its push", slow, async () => {
  const { clock, pass } = makeLate();
  const { stores, one, two } = await makeYard({ clock });
  const script =
    "run echo two > two && git add -A && git -c user.name=a -c user.email=a@a commit -qm two; run git push origin HEAD:side 2>&1; say Bye";
  await on(one, "two", "a", script);
  await on(one, "one", "b", "run echo three > c.txt; say Here");
  const saves = async () => {
    const [name = ""] = await readdir(join(stores.files, "saves"));
    return readdir(join(stores.files, "saves", name));
  };
  const all = await saves();
  const refsIn = async ({ house }: Yard) => {
    const [name = ""] = (await readdir(join(house.home, "saves"))).filter((one) =>
      one.endsWith(".git"),
    );
    return git(join(house.home, "saves", name), "for-each-ref", "--format=%(refname)");
  };
  expect(await refsIn(two)).toContain("refs/pushes/");

  expect((await one.house.line(["delete", "a", "--yes"])).out).toContain("a is deleted.");
  pass(120_000);
  for (const each of [two, one]) {
    const left = async () => {
      await each.house.clear();
      return readdir(join(each.house.home, "threads"));
    };
    // The list of the threads can come a moment later than the thread.
    await expect.poll(left, { timeout: 20_000 }).not.toContain("a");

    const refs = await refsIn(each);
    expect(refs).not.toContain("refs/pushes/");
    expect(refs).not.toContain("refs/saves/61/");
  }
  const rest = await saves();
  expect(rest.length).toBeGreaterThan(0);
  expect(rest.length).toBeLessThan(all.length);
  expect((await one.send("b", "run cat c.txt; say Bye")).out).toContain("three");
});

test("one server goes away: the other one works on, and can take its threads", slow, async () => {
  const { server, one, two } = await makeYard();
  await on(two, "one", "a", "run echo two > b.txt; say The key is red");
  await one.house.close();
  closers.splice(closers.indexOf(one.house.close), 1);

  expect((await on(two, "two", "b", "say Still here")).out).toContain("Still here");
  await two.house.line(["use", "a", "--on", "two"]);
  const there = await two.send("a", "run ls; say Moved");
  expect(there.out).toContain("(from one to two, with its last save)");
  expect(await readdir(two.folder("a+1"))).toContain("b.txt");

  // It comes back with its folder.
  const again = await server("one", { home: one.house.home });
  expect((await on(two, "one", "c", "say Back again")).out).toContain("Back again");
  expect((await again.house.line(["read", "a"])).out).toContain("Moved");
});

test("a page shows what it missed while its server had no line to NATS", slow, async () => {
  const address = new URL(natsAt());
  const wire = makeWire(address.host);
  closers.push(async () => wire.end());
  address.host = await wire.address;
  const { one, two } = await makeYard({}, address.href);

  const { out } = await one.house.line(["phone", "my", "phone", "--json"]);
  const { cookie } = await enter(one.house.url, JSON.parse(out).link);
  const page = await makePhone({ url: one.house.url, cookie, shelf: makeShelf() });
  closers.push(page.close);
  const list = page.scope.resolve(groups);
  const end = list.watch(() => undefined);
  closers.push(async () => end());
  const shown = () => JSON.stringify(list.get());
  await on(two, "two", "before", "say Bye");
  await expect.poll(shown).toContain('"before"');

  wire.cut();
  await on(two, "two", "missed", "say Bye");
  expect(shown()).not.toContain('"missed"');
  wire.mend();
  await expect.poll(shown, { timeout: 10_000 }).toContain('"missed"');
});

test("a name is for one folder", slow, async () => {
  const { server } = await makeYard();
  await expect(server("two")).rejects.toThrow('There is a machine "two" already');
});

test("a server that does not share its saves stays alone", slow, async () => {
  const at = { postgres: (await stand?.fresh()) ?? "", nats: post?.url ?? "" };
  await begin({ among: { name: "one", ...at } });
  const files = await mkdtemp(join(tmpdir(), "turnyard-shared-"));
  await expect(begin({ among: { name: "two", ...at, files } })).rejects.toThrow("TURNYARD_FILES");
});
