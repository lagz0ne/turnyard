import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { exits } from "@tinkered/cli/test";
import { createScope, operation } from "@tinkered/core";
import { makeTestClock } from "@tinkered/core/testing";
import { afterEach, expect, test } from "vite-plus/test";
import { z } from "zod/mini";

import { numbers } from "@/numbers";
import { days } from "@/numbers/days";
import type { Sums } from "@/numbers/shape";
import { upTo } from "@/numbers/sums";
import { papers } from "@/stores/papers";

import { closeAll, closers } from "./coder";
import { makeHouse } from "./house";
import { joinAs, makeShip } from "./ship";

// How well all runs go together: how long they take, what they cost, and how many broke.

afterEach(closeAll);

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** A clock that knows how often somebody went to sleep. */
const makeNaps = () => {
  const clock = makeTestClock({ now: Date.parse("2027-01-01T10:00:00Z") });
  let naps = 0;
  return {
    clock: {
      currentTimeMillis: () => clock.currentTimeMillis(),
      currentTimeNanos: () => clock.currentTimeNanos(),
      sleep: (ms: number, signal?: AbortSignal) => {
        naps += 1;
        return clock.sleep(ms, signal);
      },
    },
    /** Time goes on, and the work that it wakes is done. */
    pass: async (ms: number) => {
      const before = naps;
      clock.setTime(clock.currentTimeMillis() + ms);
      await expect.poll(() => naps).toBeGreaterThan(before);
    },
  };
};

const makeDiary = async () => {
  const { clock, pass } = makeNaps();
  const dir = await mkdtemp(join(tmpdir(), "turnyard-numbers-"));
  const book = papers({ dir });
  const diary = days({ book: book.book });

  const broken = { keep: false };
  const keep = operation({
    label: "test.keep",
    input: z.object({ sums: z.custom<Sums>() }),
    depends: { keep: diary.keep },
    run: async ({ keep }, { input }) => {
      if (broken.keep) throw new Error("The store did not answer.");
      await keep.run({ input });
    },
  });
  const counts = numbers({ keep });
  const scope = await createScope({
    clock,
    capsules: [exits({ file: process.env.TINKER_EXITS }), book, diary, counts],
  }).ready;
  closers.push(() => scope.close());
  return {
    dir,
    scope,
    counts,
    broken,
    pass,
    last: (days: number) => scope.run(diary.last, { input: { days } }),
  };
};

test("a day has the sum of all its values, and a month has all its days", async () => {
  const { dir, scope, counts, pass, last } = await makeDiary();
  for (const value of [100, 100, 100, 9000]) {
    scope.run(counts.count, { input: { name: "start", value } });
  }
  await pass(MINUTE);
  await scope.run(counts.add, { input: { sums: { start: { n: 1, all: 0, steps: { "-1": 1 } } } } });
  await pass(MINUTE);

  const { start } = await last(1);
  expect(start).toMatchObject({ n: 5, all: 9300 });
  const about = (of100: number) => start && scope.run(upTo, { input: { sum: start, of100 } });
  expect(about(10)).toBe(0);
  expect(about(50)).toBeGreaterThan(90);
  expect(about(50)).toBeLessThan(110);
  expect(about(95)).toBeGreaterThan(8100);
  expect(about(95)).toBeLessThan(9900);

  await pass(DAY);
  expect(await last(1)).toEqual({});
  scope.run(counts.count, { input: { name: "start", value: 5 } });
  await pass(MINUTE);
  expect((await last(1)).start?.n).toBe(1);
  expect((await last(2)).start?.n).toBe(6);

  // After 90 days, the first day is gone.
  await pass(89 * DAY);
  scope.run(counts.count, { input: { name: "broke", value: 1 } });
  await pass(MINUTE);
  expect(await readFile(join(dir, "numbers.json"), "utf8")).not.toContain("2027-01-01");
  expect((await last(90)).start?.n).toBe(1);
});

test("when the store does not answer, no number gets lost", async () => {
  const { broken, scope, counts, pass, last } = await makeDiary();
  broken.keep = true;
  scope.run(counts.count, { input: { name: "save", value: 50 } });
  await pass(MINUTE);
  expect(await last(1)).toEqual({});

  broken.keep = false;
  scope.run(counts.count, { input: { name: "save", value: 60 } });
  await pass(MINUTE);
  expect((await last(1)).save).toMatchObject({ n: 2, all: 110 });
});

test("the command line shows the runs of each machine together", async () => {
  const clock = makeTestClock({ now: Date.now() });
  const house = await makeHouse({ machines: ["box", "ship"], clock });
  closers.push(house.close);
  const numbersOf = async (...flags: string[]) => (await house.line(["numbers", ...flags])).out;
  expect(await numbersOf()).toBe("Today: 0 runs, 0 of them broke\n");

  await house.line(["send", "a", "say Hello", "--wait", "--on", "box"]);
  await house.line(["send", "b", "fail It broke", "--on", "box"]);
  await expect.poll(async () => (await house.line(["read", "b"])).out).toContain("It broke");
  // The run is counted a moment after its line, so a minute can end between them.
  await expect
    .poll(() => {
      clock.setTime(clock.currentTimeMillis() + MINUTE);
      return numbersOf();
    })
    .toMatch(/^Today: \d+ runs, [1-9]\d* of them broke\n +half +95%\n/);
  const out = await numbersOf("--days", "7");
  expect(out).toMatch(/^In 7 days: /);
  expect(out).toMatch(/to start +\d+\.\d+ s +\d+\.\d+ s\n/);
  expect(out).toMatch(/first word +\d+\.\d+ s +\d+\.\d+ s/);

  expect(JSON.parse(await numbersOf("--json")).sums).toHaveProperty("broke");
  const no = await house.line(["numbers", "--days", "900"]);
  expect(no.code).not.toBe(0);
  expect(no.note).toContain("1 to 90 days.");
});

test("a machine that joined gives its numbers to the server", async () => {
  const clock = makeTestClock({ now: Date.now() });
  const house = await makeHouse({ machines: ["box", "ship"], clock });
  closers.push(house.close);
  const { out } = await house.line(["hosts", "--add", "ship"]);
  const { home } = await joinAs(house.url, /turnyard join \S+ (\S+)/.exec(out)?.[1] ?? "");
  const ship = await makeShip({ home, clock });
  closers.push(ship.close);

  await house.line(["send", "a", "say Hello there", "--wait", "--on", "ship"]);
  const counted = async () =>
    (await (await house.ask("GET", "/numbers")).json()).sums.first?.n ?? 0;
  expect(await counted()).toBe(0);

  // The machine tells the server, and then the server writes it down.
  await expect
    .poll(async () => {
      clock.setTime(clock.currentTimeMillis() + MINUTE);
      return counted();
    })
    .toBe(1);
}, 30_000);
