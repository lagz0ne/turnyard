import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { exits } from "@tinkered/cli/test";
import { capsule, createScope, operation } from "@tinkered/core";
import { makeTestClock } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";

import type { Coder } from "@/host/accounts";
import { warm } from "@/host/warm";

import { makeGuests } from "./house";

// The programs of the agents stay in memory: the host reads them again and again.

const begin = async (used: Coder[], codex: string | undefined, all = {}) => {
  const home = await mkdtemp(join(tmpdir(), "turnyard-warm-"));
  await writeFile(join(home, "claude"), "x".repeat(3_000_000));
  await writeFile(join(home, "codex"), "x".repeat(500));
  let looks = 0;

  const machine = capsule({
    label: "machine",
    exports: {
      claude: operation({
        label: "machine.claude",
        run: () => Promise.resolve<string | undefined>(join(home, "claude")),
      }),
      codex: operation({
        label: "machine.codex",
        run: async (): Promise<string | undefined> => {
          if (codex === "missing") throw new Error("Codex is not here.");
          return codex && join(home, codex);
        },
      }),
      needs: operation({
        label: "machine.needs",
        run: () => {
          looks += 1;
          return { accounts: ["work"] };
        },
      }),
      works: operation({ label: "machine.works", run: () => Promise.resolve(used) }),
    },
  });
  const { claude, codex: second, needs, works } = machine;
  const mine = makeGuests(all);
  const keeper = warm({ claude, codex: second, guests: mine.list, needs, works });
  const clock = makeTestClock({ now: 1_000_000 });
  const scope = await createScope({
    clock,
    capsules: [exits({ file: process.env.TINKER_EXITS }), machine, mine, keeper],
  }).ready;
  return { scope, keeper, clock, looks: () => looks };
};

test("it reads the whole program of each agent that a project can use", async () => {
  const { scope, keeper } = await begin(["claude", "codex"], "codex");

  expect(await scope.run(keeper.round)).toEqual([
    { agent: "claude", bytes: 3_000_000 },
    { agent: "codex", bytes: 500 },
  ]);
  await scope.close();
});

test("it reads the agents that you bring too", async () => {
  const all = { mine: { command: [process.execPath] }, missing: { command: ["no-such-agent"] } };
  const { scope, keeper } = await begin([], undefined, all);

  const read = await scope.run(keeper.round);

  expect(read.map(({ agent }) => agent)).toEqual(["mine"]);
  await scope.close();
});

test("an agent that nobody uses, or that is not here, does not matter", async () => {
  const unused = await begin(["claude"], "codex");
  expect(await unused.scope.run(unused.keeper.round)).toHaveLength(1);
  const missing = await begin(["claude", "codex"], "missing");
  expect(await missing.scope.run(missing.keeper.round)).toHaveLength(1);
  const source = await begin(["codex"], undefined);
  expect(await source.scope.run(source.keeper.round)).toEqual([]);

  for (const { scope } of [unused, missing, source]) await scope.close();
});

test("it does so each minute, also after a round that broke", async () => {
  const { scope, clock, looks } = await begin(["codex"], "gone");
  await expect.poll(looks).toBe(1);

  await expect
    .poll(() => {
      clock.setTime(clock.currentTimeMillis() + 30_000);
      return looks();
    })
    .toBeGreaterThan(3);
  await scope.close();

  const last = looks();
  clock.setTime(clock.currentTimeMillis() + 120_000);
  await Bun.sleep(20);
  expect(looks()).toBe(last);
});
