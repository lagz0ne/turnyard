import { mkdir, mkdtemp, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { afterEach, expect, test } from "vite-plus/test";

import { keys } from "@/mediator/keys";
import { seal } from "@/seal";
import { sealedBook } from "@/seal/book";
import { ownSeal } from "@/seal/own";
import { agree } from "@/stores/agree";
import { openStores } from "@/stores/open";
import { papers } from "@/stores/papers";

const closers: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0).toReversed()) await close();
});

const MINE = "my seal, and it is long enough for it";

const makeHome = () => mkdtemp(join(tmpdir(), "turnyard-seal-"));

/** A folder whose sign-ins and papers are closed with this seal. */
const open = async (home: string, secret = MINE) => {
  const closer = seal({ secret });

  const ways = { close: closer.close, open: closer.open };
  const servers = keys({ dir: join(home, "servers"), ...ways });
  const own = papers({ dir: home });
  const closed = sealedBook({ book: own.book, ...ways });

  const capsules = [exits({ file: process.env.TINKER_EXITS }), closer, servers, own, closed];
  const scope = await createScope({ capsules }).ready;
  closers.push(() => scope.close());
  return {
    close: (name: string, text: string) => scope.run(closer.close, { input: { name, text } }),
    open: (name: string, text: string) => scope.run(closer.open, { input: { name, text } }),
    save: (name: string, key: string) => scope.run(servers.save, { input: { name, key } }),
    read: (name: string) => scope.run(servers.read, { input: { name } }),
    book: scope.resolve(closed.book),
  };
};

test("a closed text opens only with its name and its seal", async () => {
  const mine = await open(await makeHome());
  const closed = await mine.close("a", "my word");
  expect(closed).not.toContain("my word");
  expect(await mine.close("a", "my word")).not.toBe(closed);
  expect(await mine.open("a", closed)).toBe("my word");
  expect(await mine.open("a", "nobody closed it")).toBe("nobody closed it");

  await expect(mine.open("b", closed)).rejects.toThrow('"b" was closed with another seal');
});

test("another seal opens nothing, and says what to do", async () => {
  const mine = await open(await makeHome());
  const closed = await mine.close("a", "my word");
  const other = await open(await makeHome(), "another seal that is long enough too");
  await expect(other.open("a", closed)).rejects.toThrow('Put the old file "seal" back');
});

test("the first one makes the seal of a folder, and all others get the same", async () => {
  const scope = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS })] }).ready;
  closers.push(() => scope.close());
  const home = join(await makeHome(), "new");
  const all = await Promise.all(
    Array.from({ length: 8 }, () => scope.run(ownSeal, { input: { home } })),
  );
  expect(new Set(all).size).toBe(1);
  expect(all[0]).toHaveLength(43);
  expect(await readdir(home)).toEqual(["seal"]);
  expect((await stat(join(home, "seal"))).mode & 0o777).toBe(0o600);

  expect(await scope.run(ownSeal, { input: { home } })).toBe(all[0]);
  expect(await scope.run(ownSeal, { input: { home, given: MINE } })).toBe(MINE);
});

test("a sign-in is closed on disk, and one from before is closed when somebody reads it", async () => {
  const home = await makeHome();
  const { save, read } = await open(home);
  const file = (name: string) => readFile(join(home, "servers", name), "utf8");
  expect(await save("tracker", "tracker-key")).toEqual({ kind: "saved" });
  expect(await file("tracker")).toMatch(/^sealed1 [\w-]+$/);
  expect(await read("tracker")).toBe("tracker-key");
  expect(await read("none")).toBeUndefined();

  await mkdir(join(home, "servers"), { recursive: true });
  await writeFile(join(home, "servers", "old"), "old-key");
  expect(await read("old")).toBe("old-key");
  expect(await file("old")).toMatch(/^sealed1 /);
  expect(await read("old")).toBe("old-key");
});

test("a paper is closed too, and changes only from what it says now", async () => {
  const home = await makeHome();
  const { book } = await open(home);
  const file = () => readFile(join(home, "phones.json"), "utf8");
  await writeFile(join(home, "phones.json"), '["old"]');
  expect(await book.read("phones")).toBe('["old"]');
  expect(await file()).toMatch(/^sealed1 /);

  expect(await book.write({ name: "phones", was: '["other"]', text: "[]" })).toBe(false);
  expect(await book.write({ name: "phones", was: '["old"]', text: '["new"]' })).toBe(true);
  expect(await book.read("phones")).toBe('["new"]');
  expect(await file()).not.toContain("new");
  expect(await book.read("none")).toBeUndefined();
});

/** What a server asks the shared papers before its first call. */
const askIn = async (home: string, secret: string) => {
  const closer = seal({ secret });
  const own = papers({ dir: home });
  const closed = sealedBook({ book: own.book, close: closer.close, open: closer.open });

  const [shut, plain] = [agree({ book: closed.book }), agree({ book: own.book })];
  const capsules = [exits({ file: process.env.TINKER_EXITS }), closer, own, closed, shut];
  const scope = await createScope({ capsules }).ready;

  const bare = await createScope({
    capsules: [exits({ file: process.env.TINKER_EXITS }), own, plain],
  }).ready;
  closers.push(
    () => scope.close(),
    () => bare.close(),
  );
  return { check: () => scope.run(shut.check), mustBeOpen: () => bare.run(plain.mustBeOpen) };
};

test("the servers of one store must have the same seal", async () => {
  const home = await makeHome();
  const [one, other] = [await askIn(home, MINE), await askIn(home, `not ${MINE}`)];

  expect(await one.mustBeOpen()).toBeUndefined();
  expect(await one.check()).toBeUndefined();
  expect(await one.check()).toBeUndefined();

  await expect(other.check()).rejects.toThrow("another seal");
  await expect(other.mustBeOpen()).rejects.toThrow("Give this one the same TURNYARD_SEAL.");
});

test("a server does not start when its folder was closed with another seal", async () => {
  const scope = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS })] }).ready;
  closers.push(() => scope.close());
  const home = await makeHome();
  const s3 = { accessKeyId: "", secretAccessKey: "" };
  const start = (given?: string) => scope.run(openStores, { input: { home, s3, seal: given } });
  const opened = await start();
  expect(opened.place).toBeUndefined();
  expect(await readdir(home)).toContain("seal");

  await expect(start(MINE)).rejects.toThrow('"papers/seal" was closed with another seal');
  expect(await start()).toHaveProperty("key", opened.key);
});
