import { afterEach, describe, expect, test } from "vite-plus/test";
import { z } from "zod/mini";

import { recordShape } from "@/records/shape";

import { closeAll, closers } from "./coder";
import { makeHouse } from "./house";

// What is written down about safety: each yes, each use of a key, and each changed rule.

afterEach(closeAll);

type House = Awaited<ReturnType<typeof makeHouse>>;

const open = async (options: Parameters<typeof makeHouse>[0] = {}) => {
  const house = await makeHouse(options);
  closers.push(house.close);
  return house;
};

/** Without the presets: each house has one from its start. */
const read = async ({ line }: House, kind: string) => {
  const { out } = await line(["records", "--json"]);
  const { records } = z.object({ records: z.array(recordShape) }).parse(JSON.parse(out));
  return records.filter((one) => one.kind === kind && !/^(preset|project) /.test(one.what));
};

test("an answer about a push is written down, and the words of a question are not", async () => {
  const house = await open({ rule: "ask" });
  const { line } = house;
  await line(["send", "a", "push x"]);
  await expect.poll(async () => (await line(["list"])).out).toContain("needs you");
  await line(["answer", "a", "yes"]);
  await expect.poll(async () => (await line(["list"])).out).toMatch(/rests +a/);

  await line(["send", "b", "ask Which one?"]);
  await expect.poll(async () => (await line(["list"])).out).toContain("needs you");
  await line(["answer", "b", "my secret word"]);

  await expect.poll(() => read(house, "yes")).toMatchObject([{ what: "yes: push", thread: "a" }]);
  const all = (await line(["records"])).out;
  expect(all).toMatch(/\d{4}-\d\d-\d\d \d\d:\d\d {2}yes {3}yes: push\n +by .*, in a/);
  expect(all).not.toContain("my secret word");
});

test("the use of a key counts up, also when it was refused", { timeout: 20_000 }, async () => {
  const house = await open({ preset: "" });
  const { line, url } = house;
  expect((await line(["records"])).out).toBe("Nothing is written down yet.\n");
  const { key } = z
    .object({ key: z.string() })
    .parse(JSON.parse((await line(["keys", "--add", "ci", "--may", "read", "--json"])).out));

  const ask = (path: string) =>
    fetch(new URL(path, url), { headers: { authorization: `Bearer ${key}` } });
  await ask("/threads");
  await ask("/threads");
  expect((await ask("/records")).status).toBe(403);

  const by = 'the key "ci"';
  // Both can have the same time, so their order is not fixed.
  const used = async () =>
    (await read(house, "key")).toSorted((a, b) => b.what.localeCompare(a.what));
  await expect.poll(used, { timeout: 15_000 }).toMatchObject([
    { what: "refused: own", by, times: 1 },
    { what: "read", by, times: 2 },
  ]);
  await line(["keys", "--remove", "ci"]);
  expect((await read(house, "rule")).map(({ what }) => what)).toEqual([
    'The key of "ci" ended',
    '"ci" got a key: read',
  ]);
});

describe("turnyard.json", () => {
  const shop = { accounts: ["work"], push: "ask" };

  test("says which rules are other ones after a new start", async () => {
    const first = await makeHouse({ rules: { projects: { shop } } });
    await first.close();

    const rules = { projects: { shop: { ...shop, push: "yes" }, blog: shop } };
    const house = await open({ rules, home: first.home });
    expect((await read(house, "rule")).map(({ what }) => what).toSorted()).toEqual([
      "turnyard.json: projects.blog.accounts",
      "turnyard.json: projects.blog.push",
      "turnyard.json: projects.shop.push",
    ]);
  });
});

test("a number of days that is none gets a no", async () => {
  const { ask, line } = await open();
  expect((await ask("GET", "/records?days=0")).status).toBe(400);
  expect(await line(["records", "--days", "91"])).toMatchObject({
    code: 1,
    note: "1 to 90 days.\n",
  });
});
