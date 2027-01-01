import { operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import { type Bell, openBell } from "@/stores/bell";
import { liveSlot } from "@/stores/slots";

import { places, TOPIC } from "./hosts";
import { LOOKED, REPAIR } from "./numbers";

// What each host says about itself: what works there, and what is missing. The server never calls
// a host. A host waits here for your press, and then it looks again.

export const factShape = z.object({
  name: z.string(),
  ok: z.boolean(),
  /** What is there, or what to do. */
  text: z.string(),
});

export type Fact = z.infer<typeof factShape>;

type Look = { readonly at: number; readonly facts: readonly Fact[]; readonly press: number };

/** Nobody keeps it: a host looks when it starts, and it starts again with its server. */
const looks = resource({
  label: "harness.looks",
  factory: () => ({ of: new Map<string, Look>(), presses: new Map<string, number>() }),
});

/** A host looked at itself. `press` is the last press that it heard. */
export const hostLooked = operation({
  label: "harness.hostLooked",
  input: z.object({ host: z.string(), facts: z.array(factShape), press: z.number() }),
  depends: { looks, live: liveSlot.required },
  run: async ({ looks, live }, { input: { host, facts, press }, clock }) => {
    looks.of.set(host, { at: clock.currentTimeMillis(), facts, press });
    await live.say(TOPIC, "");
  },
});

/** Waits for a press that the host did not hear yet. After this time it answers the old one. */
export const pressed = operation({
  label: "harness.pressed",
  input: z.object({
    host: z.string(),
    after: z.number(),
    most: z.number(),
    until: z.instanceof(AbortSignal),
  }),
  depends: { looks, openBell },
  run: async ({ looks, openBell }, { input: { host, after, most, until }, clock }) => {
    const bell = openBell.run({ input: { topic: TOPIC } });
    const end = clock.currentTimeMillis() + most;
    try {
      for (;;) {
        const press = looks.presses.get(host) ?? 0;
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
  depends: { looks, places },
  run: async ({ looks, places }, { clock }) => {
    const hosts = (await places.run()).map((host) => {
      const { at, facts } = looks.of.get(host.name) ?? {};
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
  depends: { looks, openBell, live: liveSlot.required, firstThere, machines },
  run: async (deps, { clock, signal }) => {
    const { looks, openBell, live, firstThere, machines } = deps;
    const bell = openBell.run({ input: { topic: TOPIC } });
    const end = clock.currentTimeMillis() + LOOKED;
    try {
      const there = await firstThere.run({ input: { bell, end } });
      const wants = there.map(({ name }) => {
        const press = (looks.presses.get(name) ?? 0) + 1;
        looks.presses.set(name, press);
        return { name, press };
      });
      await live.say(TOPIC, "");

      for (;;) {
        const all = wants.every(({ name, press }) => (looks.of.get(name)?.press ?? 0) >= press);
        const left = end - clock.currentTimeMillis();
        if (all || left <= 0 || signal.aborted) return await machines.run();

        await bell.wait(Math.min(REPAIR, left), signal);
      }
    } finally {
      bell.end();
    }
  },
});
