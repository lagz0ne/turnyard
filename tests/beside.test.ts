import { readdir } from "node:fs/promises";

import { afterEach, expect, test } from "vite-plus/test";

import { begin, breakPlace, closeAll, containers, slow } from "./coder";

// Subagents and background commands of the real Claude Code.

afterEach(closeAll);

test("a subagent shows its steps, and only the agent hears its words", slow, async () => {
  const { folder, send } = await begin();

  const { code, out } = await send("a", "helper Look | run touch sub, say Found; say Bye");

  expect(code).toBe(0);
  expect(out).toContain("  Agent Look ...\n");
  expect(out).toContain("  [Look] Bash touch sub: ");
  expect(out).toContain("  Agent Look done\n");
  expect(out).not.toContain("\nFound");
  expect(out).toContain("- done. Bye");
  expect(await readdir(folder("a"))).toContain("sub");
});

test("the turn is over when its background work is done too", slow, async () => {
  const { house, folder, send } = await begin();

  const { code, out } = await send(
    "a",
    "helpers One | run sleep 1, run touch one, say A & Two | run touch two, say B; say Bye",
  );

  expect(code).toBe(0);
  const order = ["Agent One ...", "Agent Two ...", "\nBye\n", "Agent One done", "- done. "];
  const places = order.map((part) => out.indexOf(part));
  expect(places).not.toContain(-1);
  expect(places).toEqual(places.toSorted((a, b) => a - b));
  expect(out).toContain("Agent Two done");
  expect(await readdir(folder("a"))).toEqual(expect.arrayContaining(["one", "two"]));
  expect(containers(house.home)).toBe("");
});

test("a command that ends while the agent talks is no second end", slow, async () => {
  const { send } = await begin();

  const { code, out } = await send("a", "back sleep 0.3; slowly Bye");

  expect(code).toBe(0);
  expect(out).toContain("  Bash sleep 0.3 ...\n");
  expect(out).toContain("  Bash sleep 0.3 done\n");
  expect(out.match(/- done/g)).toHaveLength(1);
  expect(await send("a", "say Again")).toMatchObject({ code: 0 });
});

test("background work that does not end is stopped", slow, async () => {
  const { house, send } = await begin({ linger: 1000 });

  const { code, out } = await send("a", "back sleep 50; say Bye");

  expect(code).toBe(0);
  expect(out).toContain("  Bash sleep 50 stopped\n");
  expect(out).toContain("- done. Bye");
  expect(containers(house.home)).toBe("");
});

test("a question stops it, because nothing waits in a container", slow, async () => {
  const { house, send, answer } = await begin();

  const { out } = await send("a", "back sleep 50; ask Which? | red | blue; say Bye");
  expect(out).toMatch(/ Bash sleep 50 stopped\n[^]*\? Which\?/);
  expect(containers(house.home)).toBe("");

  const last = await answer("a", "1");
  expect(last).toMatchObject({ code: 0 });
  expect(last.out).toContain("- done. ");
});

test("when its container breaks, the next run says what is lost, and goes on", slow, async () => {
  // The program says an end of its own about the lost work, before our words reach it.
  const { house, folder, send } = await begin({ slowWords: 500 });
  // It can do each command again: what it did last may not be in its session yet.
  const once = (name: string) => `test -e ${name} || (touch ${name} && sleep 50)`;
  const works = send("a", `back ${once("beside")}; run ${once("begins")}; say Bye`);
  // Both have begun: one that has not would sleep in the next try.
  await expect
    .poll(() => readdir(folder("a")).catch(() => []), slow)
    .toEqual(expect.arrayContaining(["beside", "begins"]));
  breakPlace(house.home);

  const { code, out } = await works;

  expect(code).toBe(0);
  const beside = `Bash ${once("beside")}`;
  const order = [`${beside} ...`, "(try 1)", `${beside} stopped`, "- done. Bye"];
  const places = order.map((part) => out.indexOf(part));
  expect(places).not.toContain(-1);
  expect(places).toEqual(places.toSorted((a, b) => a - b));
});
