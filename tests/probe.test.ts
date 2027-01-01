import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, expect, test } from "vite-plus/test";

import { begin, closeAll, closers, slow } from "./coder";
import { makeHouse } from "./house";

// The look at a machine: what works on it, and what you must do.

afterEach(closeAll);

test("a machine that is ready says what it has, and who works there", slow, async () => {
  const { model, house, send } = await begin();
  await expect.poll(async () => (await house.line(["hosts"])).out, slow).toContain("Docker");

  const works = send("a", "run sleep 3; say Bye");
  await expect.poll(async () => (await house.line(["hosts"])).out, slow).toContain("1 of 1 places");
  const { code, out } = await house.line(["hosts", "--look"]);

  expect(code).toBe(0);
  expect(out).toMatch(/^box: 1 of 1 places taken\n {4}a {2}script: run sleep 3; say Bye\n/);
  expect(out).toContain("  0 seconds ago:\n");
  expect(out).toMatch(/ok +Docker +\d+\./);
  expect(out).toMatch(/ok +Claude Code +from the source/);
  expect(out).toMatch(/ok +image turnyard +\w+/);
  expect(out).toMatch(/ok +account work +the token of a plan/);
  await works;
  // The look asked no model.
  expect(model.asked).toHaveLength(2);
});

test("a server that just started waits for its own machine", async () => {
  const late = Promise.withResolvers<void>();
  const house = await makeHouse({ late: late.promise });
  closers.push(house.close);

  const look = house.line(["hosts", "--look"]);
  expect((await house.line(["hosts"])).out).toBe("\n");
  late.resolve();

  expect((await look).out).toMatch(/^box: 0 of 1 places taken/);
});

test("what is missing says what to do", slow, async () => {
  const { house } = await begin({ docker: { PATH: "/none" }, image: "not-there" });
  const file = join(house.home, "accounts", "work");

  const first = (await house.line(["hosts", "--look"])).out;
  expect(first).toMatch(/missing +Docker +Docker does not work here\./);
  expect(first).toMatch(/missing +image not-there +Docker does not/);

  await writeFile(file, "{}");
  expect((await house.line(["hosts", "--look"])).out).toMatch(/missing +account work/);

  const proxy = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: () => new Response(null, { status: 404 }),
  });
  closers.push(() => proxy.stop(true));
  const url = `http://127.0.0.1:${proxy.port}`;
  await writeFile(file, JSON.stringify({ url, key: "door-key" }));
  expect((await house.line(["hosts", "--look"])).out).toContain(`the proxy ${url}`);

  await proxy.stop(true);
  const { hosts } = JSON.parse((await house.line(["hosts", "--look", "--json"])).out);
  expect(hosts[0].facts).toContainEqual({
    name: "account work",
    ok: false,
    text: `Its proxy ${url} does not answer.`,
  });
});
