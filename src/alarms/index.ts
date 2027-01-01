import { capsule, operation, resource, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import { restoredShape } from "@/restore/shape";
import { isAlone, serverName } from "@/stores/alone";
import { openBell } from "@/stores/bell";
import { bookSlot, limitsSlot, liveSlot } from "@/stores/slots";
import { ENDS, overShape, ROWS, tellAll } from "@/thread/hint";
import type { Stuck } from "@/thread/stuck";

import { type Alarm, alarmShape } from "./shape";

// Turnyard looks at itself, and tells you when something is wrong. An alarm comes like a question:
// what is wrong, and what you can do. One server looks, and what it finds is for all of them.

/** The look for work that stands still. */
const stuckSlot = tag<Operation.Handle<Promise<Stuck>, void>>({ label: "alarms.stuck" });

const SECOND = 1000;
/** How often it looks. */
const EACH = 30 * SECOND;
/** Work that stands still for this long. A machine says more often that it is there, so the first
 * look waits this long too. */
const STILL = 60 * SECOND;
/** It counts the runs that ended in this time. */
const WINDOW = 10 * 60 * SECOND;
/** One or two broken runs are no trouble of the whole app: each of them tries again. */
const LEAST = 4;
const DAY = 24 * 60 * 60 * SECOND;
/** An alarm names so many threads at the most. */
const NAMES = 3;

const PAPER = "alarms";

type End = { readonly at: number; readonly thread: string; readonly broke: boolean };

/** What this server saw: since when something is so, and how the last runs ended. */
const memory = resource({
  label: "alarms.memory",
  factory: (): { seen: Map<string, number>; ends: End[] } => ({ seen: new Map(), ends: [] }),
});

/** Something that may become an alarm. `key` is new when it is not the same trouble any more. */
type Found = Omit<Alarm, "since"> & { readonly key: string; readonly after: number };

const many = operation({
  label: "alarms.many",
  input: z.object({ n: z.number(), one: z.string(), more: z.string() }),
  run: (_, { input: { n, one, more } }) => `${n} ${n === 1 ? one : more}`,
});

/** Tasks that could start on a machine, and do not. The oldest one is the next to start: when it
 * stands still, the machine takes nothing. */
const standing = operation({
  label: "alarms.standing",
  input: z.custom<Stuck["still"][number]>(),
  depends: { many },
  run: ({ many }, { input: { host, threads } }): Found => ({
    id: `still ${host}`,
    key: `still ${host} ${threads[0]?.id} ${threads[0]?.rev}`,
    after: STILL,
    title: many.run({
      input: { n: threads.length, one: "task does not start", more: "tasks do not start" },
    }),
    text: `"${host}" has a free place, and it takes no work. Start Turnyard there again.`,
    threads: threads.map(({ id }) => id),
  }),
});

const goneHost = operation({
  label: "alarms.goneHost",
  input: z.custom<Stuck["off"][number]>(),
  depends: { many },
  run: ({ many }, { input: { host, old, threads } }): Found => {
    const todo = old ? "Update Turnyard there" : "Start Turnyard there again";
    const wait = many.run({
      input: { n: threads.length, one: "thread waits", more: "threads wait" },
    });
    return {
      id: `off ${host}`,
      key: `${old ? "old" : "off"} ${host}`,
      after: 0,
      title: `"${host}" is ${old ? "too old" : "off"}`,
      text: `${wait} for it. ${todo}, or choose another machine for the work.`,
      threads: [...threads],
    };
  },
});

/** Steps that the list, the queue and the timers did not hear about. */
const untold = operation({
  label: "alarms.untold",
  input: z.custom<Stuck["posts"]>(),
  depends: { memory },
  run: ({ memory: { seen } }, { input, clock }): Found[] => {
    const now = clock.currentTimeMillis();
    const keys = input.map(({ id, rev }) => ({ id, key: `post ${id} ${rev}` }));
    const old = keys.filter(({ key }) => now - (seen.get(key) ?? now) >= STILL);
    return keys.map(({ key }) => ({
      id: "posts",
      key,
      after: STILL,
      title: "News does not arrive",
      text: "Threads changed, and the list and the queue do not know it. Look if the stores answer, and start the server again.",
      threads: old.map(({ id }) => id),
    }));
  },
});

/** Half of the last runs broke. */
const broken = operation({
  label: "alarms.broken",
  depends: { memory },
  run: ({ memory }, { clock }): Found[] => {
    const from = clock.currentTimeMillis() - WINDOW;
    memory.ends = memory.ends.filter(({ at }) => at > from);

    const { length: all } = memory.ends;
    const bad = memory.ends.filter(({ broke }) => broke);
    if (all < LEAST || bad.length * 2 < all) return [];
    return [
      {
        id: "broken",
        key: "broken",
        after: 0,
        title: `${bad.length} of ${all} runs broke`,
        text: "That is in the last 10 minutes. Open one of them to see why.",
        threads: [...new Set(bad.toReversed().map(({ thread }) => thread))],
      },
    ];
  },
});

/** The data came back from a backup. You hear that for a day. */
const restored = operation({
  label: "alarms.restored",
  depends: { book: bookSlot.required },
  run: async ({ book }, { clock }): Promise<Found[]> => {
    const text = await book.read("restored");
    if (text === undefined) return [];

    const { at, newest, asks, gone } = restoredShape.parse(JSON.parse(text));
    if (clock.currentTimeMillis() > at + DAY) return [];
    const last = newest && new Date(newest).toISOString().slice(0, 16).replace("T", " ");
    const calls = gone.map(({ thread, call }) => `"${call}" of ${thread}`);
    return [
      {
        id: "restored",
        key: `restored ${at}`,
        after: 0,
        title: "The data is from a backup",
        text: [
          last
            ? `Its last line is from ${last} UTC. What came after that is gone.`
            : "It is empty.",
          "Each machine must join again.",
          calls.length ? `These went out, and their threads are gone: ${calls.join(", ")}.` : "",
        ]
          .filter(Boolean)
          .join(" "),
        threads: asks,
      },
    ];
  },
});

const paperShape = z.object({ alarms: z.array(alarmShape) });

/** The alarms of now, for each server. */
const all = operation({
  label: "alarms.all",
  depends: { book: bookSlot.required },
  run: async ({ book }): Promise<Alarm[]> => {
    const text = await book.read(PAPER);
    return paperShape.safeParse(JSON.parse(text ?? "null")).data?.alarms ?? [];
  },
});

/** What is wrong for long enough. One alarm for each name. */
const ripe = operation({
  label: "alarms.ripe",
  input: z.object({ found: z.custom<readonly Found[]>(), had: z.custom<readonly Alarm[]>() }),
  depends: { memory },
  run: ({ memory: { seen } }, { input: { found, had }, clock }): Alarm[] => {
    const now = clock.currentTimeMillis();
    const keys = new Set(found.map(({ key }) => key));
    for (const key of seen.keys()) if (!keys.has(key)) seen.delete(key);
    for (const key of keys) if (!seen.has(key)) seen.set(key, now);

    const old = found.filter(({ key, after }) => now - (seen.get(key) ?? now) >= after);
    return [...new Map(old.map((one) => [one.id, one])).values()].map(
      ({ id, title, text, threads }) => ({
        id,
        since: had.find((one) => one.id === id)?.since ?? now,
        title,
        text,
        threads: threads.slice(0, NAMES),
      }),
    );
  },
});

/** One look. Only when something changed, the others hear of it. */
const look = operation({
  label: "alarms.look",
  depends: {
    isAlone,
    stuck: stuckSlot.required,
    standing,
    goneHost,
    untold,
    broken,
    restored,
    all,
    ripe,
    book: bookSlot.required,
    live: liveSlot.required,
    tellAll,
  },
  run: async (deps) => {
    if (!(await deps.isAlone.run({ input: { work: "alarms" } }))) return;

    const { still, off, posts } = await deps.stuck.run();
    const found = [
      ...off.map((input) => deps.goneHost.run({ input })),
      ...still.map((input) => deps.standing.run({ input })),
      ...deps.untold.run({ input: posts }),
      ...deps.broken.run(),
      ...(await deps.restored.run()),
    ];
    const was = await deps.book.read(PAPER);
    const had = await deps.all.run();
    const alarms = deps.ripe.run({ input: { found, had } });
    if (JSON.stringify(alarms) === JSON.stringify(had)) return;

    const text = JSON.stringify({ alarms });
    if (!(await deps.book.write({ name: PAPER, was, text }))) return;
    await deps.tellAll.run({ input: { kind: "alarms" } });
    await deps.live.say(ROWS, "");
  },
});

/** Hears how each run ends, on all servers. */
const ear = resource({
  label: "alarms.ear",
  depends: { live: liveSlot.required, memory },
  factory: ({ live, memory }, { defer, clock }) => {
    defer(
      live.hear(ENDS, (word) => {
        if (!word) return;
        const over = overShape.parse(JSON.parse(word));
        memory.ends.push({ ...over, at: clock.currentTimeMillis() });
      }),
    );
    return true;
  },
});

export const alarms = capsule({
  label: "alarms",
  config: {
    book: bookSlot.required,
    live: liveSlot.required,
    limits: limitsSlot.required,
    /** The name of this server: only one of them looks. */
    server: serverName.required,
    stuck: stuckSlot.required,
  },
  exports: { all },
  hooks: {
    async start({ next, load, run, settle, closing, log, defer }) {
      await next();
      await load(ear, { role: "worker", explain: "Hears how runs end" });
      const looks = { role: "worker", explain: "Looks if something is wrong" } as const;
      const rings = { role: "worker", explain: "Wakes a loop" } as const;

      const looking = async () => {
        const bell = await run(openBell, { input: { topic: "alarms", near: true } }, rings);
        await bell.wait(STILL, closing);
        while (!closing.aborted) {
          const got = await settle(look, {}, looks);
          if (got.status !== "success") log.warn("alarms: a look broke");
          await bell.wait(EACH, closing);
        }
        bell.end();
      };
      const loop = looking();
      defer(async () => {
        await loop;
      });
    },
  },
});
