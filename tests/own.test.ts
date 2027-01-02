import { execFileSync } from "node:child_process";
import { chmod, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeAll, expect, test } from "vite-plus/test";

import { begin as beginWith, breakPlace, closeAll, makeRepo, type Options, slow } from "./coder";
import { FREE } from "./rights";

// Our own small agent in the container of a thread, as each other agent, with a model that plays a
// script.

afterEach(closeAll);

const KEY = "sk-ant-api03-false";

const made = { file: "" };

beforeAll(async () => {
  const dir = await mkdtemp(join(tmpdir(), "turnyard-own-"));
  const out = join(dir, "loop.js");

  execFileSync("bun", ["build", "cmds/loop.ts", "--target=bun", `--outfile=${out}`]);
  await writeFile(out, `#!/usr/bin/env bun\n${await readFile(out, "utf8")}`);
  await chmod(out, 0o755);
  made.file = out;
});

const begin = (options: Options = {}) =>
  beginWith({ agent: "loop", loop: made.file, token: KEY, ...options });

test("it works on the files of its thread, in one session", slow, async () => {
  const { model, folder, send } = await begin({ repo: await makeRepo() });

  const { code, out } = await send("a", "run touch one; run ls /none; run echo $HOME; say Bye");

  expect(out).toContain("- done. Bye");
  expect(code).toBe(0);
  expect(out).toMatch(/\(loop \d+\.\d+\.\d+, claude-opus-5-6, on box, work pays\)/);
  expect(out).toContain("Bash touch one");
  expect(out).toContain("/home/agent");
  expect(out).toContain("(tokens: ");
  expect((await readdir(folder("a"))).toSorted()).toEqual([".git", "a.txt", "one"]);
  expect([...model.keys]).toEqual([KEY]);

  await send("a", "say Again");
  expect(model.heard()).toContain("run touch one");
  expect(JSON.stringify(model.asked.at(-1)?.system)).toContain("You work on the tasks of a queue.");
});

test("it asks, holds no program, and goes on with the answer", slow, async () => {
  const { model, folder, send, answer } = await begin();
  const first = await send("a", "run echo x >> log; ask Which? | red | blue; say Bye");
  expect(first).toMatchObject({ code: 10 });

  expect(await answer("a", "2")).toMatchObject({ code: 0 });
  expect(model.heard()).toContain('The answer to your question "Which?": blue');
  expect(await readFile(join(folder("a"), "log"), "utf8")).toBe("x\n");
});

test("it gives work to another thread, and goes on after its container breaks", slow, async () => {
  const { model, house, folder, send } = await begin({ preset: FREE });
  expect(await send("a", "give say Found; say Waits")).toMatchObject({ code: 0 });
  expect(model.heard()).toContain("Found");

  const works = send("b", "run touch begins && sleep 3; say Bye");
  await expect.poll(() => readdir(folder("b")).catch(() => []), slow).toContain("begins");
  breakPlace(house.home);

  const { code, out } = await works;
  expect(code).toBe(0);
  expect(out).toContain("! It ended too early.");
  expect(out).toContain("- done. ");
});

test("a model of another maker works in it too", slow, async () => {
  const deep = { agent: "loop", model: "deep/seek", calls: "codex", context: 20_000 };
  const { model, folder, send } = await begin({
    agent: "deep",
    token: "sk-proj-false",
    guests: { deep },
  });

  const { code, out } = await send("a", "run touch one; say Bye");

  expect(out).toContain("- done. Bye");
  expect(code).toBe(0);
  expect(out).toMatch(/\(deep \d+\.\d+\.\d+, deep\/seek, on box, work pays\)/);
  expect(await readdir(folder("a"))).toContain("one");
  expect([...model.keys]).toEqual(["Bearer sk-proj-false"]);

  await send("a", "say Again");
  expect(model.heard()).toContain("run touch one");
});
