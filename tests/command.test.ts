import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, expect, test } from "vite-plus/test";

import { begin, closeAll, containers, makeRepo, slow, watchWords } from "./coder";

// A plain command is the agent: no model, no account, in the folder of its thread.

afterEach(closeAll);

const open = async () => {
  const { house, folder } = await begin({ repo: await makeRepo() });
  const run = (thread: string, command: string, ...more: string[]) =>
    house.line(["send", thread, command, "--agent", "command", "--wait", ...more]);
  return { house, folder, run };
};

test(
  "a command works in the folder of its thread, and its words are the answer",
  slow,
  async () => {
    const { house, run } = await open();
    const first = await run("a", "cat a.txt; echo two > b.txt; echo oh >&2");
    expect(first).toMatchObject({ code: 0 });
    expect(first.out).toContain("```\none\noh\n```");
    expect((await run("a", "ls")).out).toContain("a.txt\nb.txt");
    expect((await run("a", "true")).out).toContain("It wrote nothing.");

    // No account, and no other address than those of the project.
    const closed =
      'env | grep -c "sk-ant\\|ANTHROPIC"; curl -sS -m 5 https://example.com 2>&1; true';
    const { out } = await run("a", closed);
    expect(out).toContain("\n0\n");
    expect(out).toMatch(/curl: \(\d+\)/);
    expect(containers(house.home)).toBe("");

    // Another thread can go on with its files.
    expect((await house.line(["take", "a", "b", "--wait"])).out).toContain("Took 1 files from a.");
  },
);

test("words that come now run after it, and no command runs twice", slow, async () => {
  const { house, folder, run } = await open();
  const both = run("a", "echo one >> n.txt; sleep 1; echo first");
  await expect
    .poll(async () => (await house.line(["list"])).out, { timeout: 20_000 })
    .toContain("runs");
  await house.line(["send", "a", "echo two >> n.txt; cat n.txt; test -f ready", "--immediate"]);
  const { out } = await both;
  expect(out).toContain("first");
  expect(out).toContain("one\ntwo");

  await writeFile(join(folder("a"), "ready"), "");
  const again = await house.line(["answer", "a", "try again", "--wait"]);
  expect(again.out).toContain("one\ntwo\ntwo");
});

test(
  "one that does not end with 0 asks you at once, and runs again when you say so",
  slow,
  async () => {
    const { house, folder, run } = await open();
    const asked = await run("a", "echo no; test -f ready && echo yes");
    expect(asked.code).toBe(10);
    expect(asked.out).toContain("It ended with 1: echo no; test -f ready && echo yes");

    await writeFile(join(folder("a"), "ready"), "");
    const again = await house.line(["answer", "a", "try again", "--wait"]);
    expect(again).toMatchObject({ code: 0 });
    expect(again.out).toContain("no\nyes");

    await run("a", "exit 3");
    expect((await house.line(["answer", "a", "skip", "--wait"])).out).toContain("skipped");
  },
);

test("its words grow while it works, and a stop ends all that it started", slow, async () => {
  const { house, run } = await open();
  await run("a", "true");
  const words = await watchWords(house, "a");
  const works = run("a", "for i in 1 2 3; do echo part $i; sleep 0.3; done; sleep 60 & sleep 60");
  await expect
    .poll(() => words.map(({ text }) => text).join(""), { timeout: 20_000 })
    .toContain("part 3");
  const times = words.filter(({ text }) => text.includes("part")).map(({ at }) => at);
  expect((times.at(-1) ?? 0) - (times[0] ?? 0)).toBeGreaterThan(300);

  await house.line(["stop", "a"]);
  await works;
  await expect.poll(() => containers(house.home), { timeout: 20_000 }).toBe("");
});

test("a command that says very much keeps the end of it", slow, async () => {
  const { run } = await open();
  const { out } = await run("a", "seq 1 20000; echo '```'; echo the end");
  expect(out).toContain("characters before this are not here.)");
  expect(out).toContain("the end\n````");
  expect(out.length).toBeLessThan(70_000);
});

test("it tests the work of another thread, but cannot join two", slow, async () => {
  const { house, folder, run } = await open();
  await run("a", "echo two > a.txt");
  await run("b", "cat a.txt");
  const took = await house.line(["take", "a", "b", "cat a.txt", "--wait"]);
  expect(took.out).toContain("```\ntwo\n```");

  await run("a", "echo three > a.txt");
  await run("b", "echo four > a.txt");
  const both = await house.line(["take", "a", "b", "cat a.txt", "--wait"]);
  expect(both).toMatchObject({ code: 10 });
  expect(both.out).toContain("Both threads changed a.txt. A command cannot join them.");
  expect(await readFile(join(folder("b"), "a.txt"), "utf8")).toBe("four\n");
});
