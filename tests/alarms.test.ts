import { exits } from "@tinkered/cli/test";
import { createScope, operation, resource } from "@tinkered/core";
import { makeTestClock } from "@tinkered/core/testing";
import { afterEach, describe, expect, test } from "vite-plus/test";
import { z } from "zod/mini";

import { alarms } from "@/alarms";
import { numbers } from "@/numbers";
import type { Sums } from "@/numbers/shape";
import { board } from "@/page/contract";
import { told } from "@/page/told";
import { pauses } from "@/pauses";
import { records } from "@/records";
import { memory } from "@/stores/memory";
import { harness } from "@/thread/harness";
import type { Effect } from "@/thread/shapes";

import { closeAll, closers } from "./coder";
import { makeHouse } from "./house";
import { makeMaker } from "./maker";
import { enter, makePhone } from "./phone";
import { keep, makeKinds, makeWalls } from "./rights";

/** No backup comes back in this test. */
const unnoted = operation({
  label: "test.unnoted",
  input: z.object({ thread: z.string(), effect: z.custom<Effect>() }),
  run: async () => undefined,
});

/** Nobody reads the numbers of this test. */
const unkept = operation({
  label: "test.unkept",
  input: z.object({ sums: z.custom<Sums>() }),
  run: async () => undefined,
});

// Turnyard tells you when something is wrong with itself: what it is, and what you can do.

afterEach(closeAll);

const SECOND = 1000;

/** The rules and the alarms, with machines that only the test moves. */
const makeCore = async () => {
  const clock = makeTestClock({ now: 1_000_000 });
  const store = memory({});
  const broken = { queue: false };
  const queue = resource({
    label: "test.queue",
    depends: { to: store.queue },
    factory: ({ to }) => ({
      push: async (item: Parameters<typeof to.push>[0]) => {
        if (broken.queue) throw new Error("The queue did not answer.");
        await to.push(item);
      },
      take: to.take,
    }),
  });
  const papers = new Map<string, string>();
  const book = resource({
    label: "test.book",
    factory: () => ({
      read: async (name: string) => papers.get(name),
      write: async ({ name, text }: { name: string; text: string }) => {
        papers.set(name, text);
        return true;
      },
    }),
  });
  const counts = numbers({ keep: unkept });
  const written = records({ book });
  const held = pauses({ book, live: store.live, record: written.write });
  const kinds = makeKinds({ book, live: store.live, list: store.list, record: written.write });
  const walls = makeWalls({ book, live: store.live, record: written.write });
  const core = harness({
    pauses: held.now,
    record: written.write,
    used: written.use,
    ...store,
    queue,
    acts: [],
    note: unnoted,
    allowed: operation({
      label: "test.allowed",
      input: z.custom<{ project: string }>(),
      run: () => ["box", "ship"],
    }),
    joined: operation({ label: "test.joined", run: async () => ["ship"] }),
    placed: kinds.placed,
    seat: kinds.seatOf,
    ended: kinds.ended,
    words: kinds.wordsFor,
    memory: kinds.recall,
    forget: kinds.forgetThreads,
    screens: walls.wish,
    rule: operation({
      label: "test.rule",
      input: z.custom<{ project: string; call: string }>(),
      run: () => "yes" as const,
    }),
    choose: operation({
      label: "test.choose",
      input: z.custom<{ project: string; agent: string; account: string }>(),
      run: async () => undefined,
    }),
    server: "one",
    count: counts.count,
  });
  const wrong = alarms({
    book,
    live: store.live,
    limits: store.limits,
    server: "one",
    stuck: core.stuck,
  });
  const scope = await createScope({
    clock,
    capsules: [
      exits({ file: process.env.TINKER_EXITS }),
      store,
      counts,
      written,
      held,
      kinds,
      walls,
      core,
      wrong,
    ],
  }).ready;
  await scope.run(kinds.begin);
  await keep(scope, kinds);
  closers.push(() => scope.close());

  /** The machines that are there now. They say it all the time. */
  const there = new Set<string>();
  const ask = (host: string, until: AbortSignal) =>
    scope.run(core.next, {
      input: {
        host,
        places: 2,
        offers: [{ project: "home", agent: "script", accounts: ["own"] }],
        has: [],
        until,
      },
    });
  const beat = async () => {
    for (const host of there) await ask(host, AbortSignal.abort());
  };
  return {
    broken,
    there,
    papers,
    now: () => clock.currentTimeMillis(),
    send: (thread: string, more: { on?: string } = {}) =>
      scope.run(core.send, {
        input: {
          thread,
          id: `${thread}1`,
          by: "you",
          text: "say Bye",
          project: "home",
          ...more,
        },
      }),
    /** The machine takes work. */
    take: (host: string) => ask(host, new AbortController().signal),
    /** Time goes by, and all that waited for it happens. */
    pass: async (seconds: number) => {
      for (let left = seconds; left > 0; left -= 5) {
        clock.setTime(clock.currentTimeMillis() + 5 * SECOND);
        await beat();
        for (let i = 0; i < 30; i += 1) await new Promise((go) => setImmediate(go));
      }
    },
    old: (host: string) => scope.run(core.hostOld, { input: { host } }),
    alarms: () => scope.run(wrong.all),
    pause: (name: string) =>
      scope.run(held.turn, { input: { kind: "machine", name, by: "you", on: true } }),
  };
};

describe("an alarm", () => {
  test("comes when a machine has a free place and takes no work", async () => {
    const { there, send, take, pass, alarms } = await makeCore();
    there.add("box");
    await pass(60);
    await send("a");
    await send("b");
    await pass(50);
    expect(await alarms()).toEqual([]);

    await pass(45);
    const [one] = await alarms();
    expect(one).toMatchObject({
      id: "still box",
      title: "2 tasks do not start",
      threads: ["a", "b"],
    });

    // It is the same alarm until the work starts.
    await pass(60);
    expect(await alarms()).toEqual([one]);
    expect(await take("box")).toHaveLength(2);
    await pass(30);
    expect(await alarms()).toEqual([]);
  });

  test("comes when a thread needs a machine that is off", async () => {
    const { there, send, pass, alarms } = await makeCore();
    there.add("box");
    await send("a", { on: "ship" });
    await pass(65);
    expect(await alarms()).toMatchObject([
      {
        title: '"ship" is off',
        text: expect.stringMatching(/^1 thread waits for it/),
        threads: ["a"],
      },
    ]);

    there.add("ship");
    await pass(30);
    expect(await alarms()).toEqual([]);
  });

  test("says it when that machine came with a Turnyard that is too old", async () => {
    const { there, send, old, pass, alarms } = await makeCore();
    there.add("box");
    await send("a", { on: "ship" });
    await old("ship");
    await pass(65);

    await old("ship");
    await old("ship");
    expect(await alarms()).toMatchObject([
      {
        title: '"ship" is too old',
        text: "1 thread waits for it. Update Turnyard there, or choose another machine for the work.",
        threads: ["a"],
      },
    ]);
  });

  test("says for a day that the data is from a backup", async () => {
    const { papers, now, pass, alarms } = await makeCore();
    const push = { thread: "b", call: "push main" };
    const newest = Date.UTC(2027, 0, 1, 8, 30);
    const last = { at: now(), newest, above: 1, asks: ["a"], gone: [push] };
    papers.set("restored", JSON.stringify(last));
    await pass(65);
    const [one] = await alarms();
    expect(one).toMatchObject({ title: "The data is from a backup", threads: ["a"] });
    expect(one?.text).toContain("2027-01-01 08:30 UTC");
    expect(one?.text).toContain('"push main" of b');

    const empty = { at: now(), above: 1, asks: [], gone: [] };
    papers.set("restored", JSON.stringify(empty));
    await pass(35);
    expect((await alarms())[0]?.text).toMatch(/^It is empty/);

    papers.set("restored", JSON.stringify({ ...empty, at: now() - 25 * 60 * 60 * SECOND }));
    await pass(35);
    expect(await alarms()).toEqual([]);
  });

  test("does not come when another machine can do the work", async () => {
    const { there, send, pass, alarms } = await makeCore();
    there.add("box");

    await pass(60);
    await send("a");
    await pass(30);
    expect(await alarms()).toEqual([]);
  });

  test("comes when the other stores hear nothing for a minute", async () => {
    const { there, broken, send, pass, alarms } = await makeCore();
    there.add("box");
    broken.queue = true;
    await send("a");
    await pass(65);
    expect(await alarms()).toEqual([]);

    await pass(60);
    const posts = async () => (await alarms()).find(({ id }) => id === "posts");
    expect(await posts()).toMatchObject({ threads: ["a"] });

    broken.queue = false;
    await pass(35);
    expect(await posts()).toBeUndefined();
  });
});

test("half of the runs break: you see it in the list, on the page and on your phone, once", async () => {
  const clock = makeTestClock({ now: 1_000_000 });
  const maker = makeMaker();
  const house = await makeHouse({ clock, maker: maker.wire });
  closers.push(house.close);

  const { out } = await house.line(["phone", "mine", "--json"]);
  const { cookie } = await enter(house.url, JSON.parse(out).link);
  const phone = await makePhone({ url: house.url, cookie, messages: maker.makeBrowser() });
  closers.push(phone.close);
  await phone.scope.run(told.turnOn);

  for (const thread of ["a", "b"]) await house.line(["send", thread, "fail It broke"]);
  const timer = setInterval(() => clock.setTime(clock.currentTimeMillis() + 5 * SECOND), 5);
  closers.push(async () => clearInterval(timer));

  const list = async () => (await house.line(["list"])).out;
  await expect
    .poll(list, { timeout: 20_000 })
    .toMatch(/^! \d+ of \d+ runs broke\. .*\((a|b), (a|b)\)\n/);
  const seen = phone.scope.resolve(board.alarms);
  await expect.poll(() => seen.get()).toMatchObject([{ id: "broken" }]);
  const json = JSON.parse((await house.line(["list", "--json"])).out);
  expect(json.alarms).toMatchObject([{ id: "broken" }]);

  const rings = () => maker.got.filter(({ note }) => JSON.stringify(note).includes(" runs broke"));
  await expect.poll(rings).toHaveLength(1);
  expect(rings()[0]?.note).not.toHaveProperty("thread");

  // They ask you now what to do, and nothing breaks for 10 minutes.
  await expect.poll(list, { timeout: 20_000 }).not.toContain("!");
  expect(rings()).toHaveLength(1);
  await expect.poll(() => seen.get()).toEqual([]);
}, 60_000);
