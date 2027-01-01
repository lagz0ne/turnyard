import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { type Bell, openBell } from "@/stores/bell";

import { crew, pressAll, TOPIC } from "./crew";
import { places } from "./hosts";
import { LOOKED, REPAIR } from "./numbers";

// What each host says about itself: what works there, and what is missing. The server never calls
// a host. A host waits here for your press, and then it looks again.

/** Waits for a press that the host did not hear yet. After this time it answers the old one. */
export const pressed = operation({
  label: "harness.pressed",
  input: z.object({
    host: z.string(),
    after: z.number(),
    most: z.number(),
    until: z.instanceof(AbortSignal),
  }),
  depends: { crew, openBell },
  run: async ({ crew, openBell }, { input: { host, after, most, until }, clock }) => {
    const bell = openBell.run({ input: { topic: TOPIC } });
    const end = clock.currentTimeMillis() + most;
    try {
      for (;;) {
        const press = crew.presses.get(host) ?? 0;
        const left = end - clock.currentTimeMillis();
        if (press > after || left <= 0 || until.aborted) return Math.max(press, after);

        await bell.wait(Math.min(REPAIR, left), until);
      }
    } finally {
      bell.end();
    }
  },
});

/** Each host, with its places and its last look. */
export const machines = operation({
  label: "harness.machines",
  depends: { crew, places },
  run: async ({ crew, places }, { clock }) => {
    const hosts = (await places.run()).map((host) => {
      const { at, facts } = crew.looks.get(host.name) ?? {};
      return { ...host, looked: at, facts };
    });
    return { now: clock.currentTimeMillis(), hosts };
  },
});

export type Machines = Awaited<ReturnType<typeof machines.run>>;

/** The hosts that are there. A server that just started waits for its first one. */
const firstThere = operation({
  label: "harness.firstThere",
  input: z.object({ bell: z.custom<Bell>(), end: z.number() }),
  depends: { places },
  run: async ({ places }, { input: { bell, end }, clock, signal }) => {
    for (;;) {
      const hosts = await places.run();
      const left = end - clock.currentTimeMillis();
      if (hosts.some(({ heard }) => heard !== undefined) || left <= 0 || signal.aborted) {
        return hosts.filter(({ off }) => !off);
      }

      await bell.wait(Math.min(REPAIR, left), signal);
    }
  },
});

/** Your press: each host looks now. It waits for them, but not for one that is off. */
export const press = operation({
  label: "harness.press",
  depends: { crew, openBell, pressAll, firstThere, machines },
  run: async (deps, { clock, signal }) => {
    const { crew, openBell, pressAll, firstThere, machines } = deps;
    const bell = openBell.run({ input: { topic: TOPIC } });
    const end = clock.currentTimeMillis() + LOOKED;
    try {
      const there = await firstThere.run({ input: { bell, end } });
      const wants = await pressAll.run({ input: { hosts: there.map(({ name }) => name) } });

      for (;;) {
        const all = wants.every(({ host, press }) => (crew.looks.get(host)?.press ?? 0) >= press);
        const left = end - clock.currentTimeMillis();
        if (all || left <= 0 || signal.aborted) return await machines.run();

        await bell.wait(Math.min(REPAIR, left), signal);
      }
    } finally {
      bell.end();
    }
  },
});
