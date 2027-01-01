import { capsule, operation, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import { changePaper } from "@/stores/book";
import { againSlot, bookSlot, threadsSlot } from "@/stores/slots";
import { decide } from "@/thread/decide";
import { EFFECT } from "@/thread/numbers";
import { atRest } from "@/thread/view";

import type { Act } from "./acts";
import { restoredShape, type Restored } from "./shape";

// You put a backup back, and no server runs. This makes the rest fit to it, before the first start:
//
// - Each sign-in and each key of a machine from before is dead: some of them ended after the backup.
// - The queue, the timers and the list are made again from the threads.
// - Machines can still work with a lease that the backup does not know. So the next leases have much
//   larger numbers, and for a time no thread gives one.
// - A call to the outside that a thread does not know becomes a question to you.

const actsSlot = tag<Operation.Handle<Promise<readonly Act[]>, void>>({ label: "restore.acts" });
const dropSlot = tag<Operation.Handle<Promise<void>, { name: string }>>({ label: "restore.drop" });

/** A thread gives no more leases than this between two restores. */
const JUMP = 1_000_000;

const hostsShape = z.array(z.looseObject({ folder: z.optional(z.string()) }));

/** What stays of a list of who may come in: only the servers, because each gets a new key at its start. */
const stays = operation({
  label: "restore.stays",
  input: z.object({ name: z.string(), text: z.optional(z.string()) }),
  run: (_, { input: { name, text = "[]" } }) => {
    if (name !== "hosts") return "[]";
    const all = hostsShape.parse(JSON.parse(text));
    return JSON.stringify(all.filter(({ folder }) => folder !== undefined));
  },
});

/** Every one signs in again. */
const signOut = operation({
  label: "restore.signOut",
  depends: { changePaper, stays },
  run: async ({ changePaper, stays }) => {
    for (const name of ["phones", "links", "codes", "keys", "hosts"]) {
      const change = (text?: string) => stays.run({ input: { name, text } });
      await changePaper.run({ input: { name, change } });
    }
  },
});

/** The thread has this call in its lines. */
const knows = operation({
  label: "restore.knows",
  input: z.custom<Act>(),
  depends: { threads: threadsSlot.required },
  run: async ({ threads }, { input: { thread, effect } }) => {
    const after = Number.parseInt(effect.id.slice(1), 10) - 1;
    const [line] = await threads.read({ id: thread, after, most: 1 });
    // After the backup, another line can have this number. But not at this time.
    return line?.body.kind === "wanted" && line.at + EFFECT === effect.until;
  },
});

/** The thread is free, and asks about its calls. False: there is nothing to ask, or the backup does not
 * have this thread. */
const askAbout = operation({
  label: "restore.askAbout",
  input: z.object({ thread: z.string(), acts: z.custom<readonly Act[]>() }),
  depends: { threads: threadsSlot.required, decide, atRest },
  run: async ({ threads, decide, atRest }, { input: { thread: id, acts }, clock }) => {
    const thread = await threads.load(id);
    const calls = acts.map(({ effect: { name, input, note, data } }) => ({
      name,
      input,
      note,
      data,
    }));
    const now = clock.currentTimeMillis();
    const said = decide.run({ input: { id, thread, input: { kind: "lost", calls }, now } });
    if (said.kind !== "step") return false;

    const busy = !atRest.run({ input: { thread: said.thread } });
    return threads.commit({ thread: said.thread, lines: said.lines, tell: true, busy });
  },
});

/** Everything that the command does. It answers what you must know. */
const fit = operation({
  label: "restore.fit",
  depends: {
    again: againSlot.required,
    threads: threadsSlot.required,
    acts: actsSlot.required,
    drop: dropSlot.required,
    signOut,
    knows,
    askAbout,
    changePaper,
  },
  run: async (deps, { clock }): Promise<Restored> => {
    const { again, threads, acts, drop, signOut, knows, askAbout, changePaper } = deps;
    await signOut.run();
    const newest = await again.run();

    const noted = await acts.run();
    const known = await Promise.all(noted.map((input) => knows.run({ input })));
    const lost = Map.groupBy(
      noted.filter((_, i) => !known[i]),
      ({ thread }) => thread,
    );
    const asks: string[] = [];
    const gone: Restored["gone"] = [];
    for (const [thread, acts] of lost) {
      if (await askAbout.run({ input: { thread, acts } })) asks.push(thread);
      else {
        gone.push(
          ...acts.map(({ effect }) => ({ thread, call: `${effect.name} ${effect.input}` })),
        );
      }
      for (const { name } of acts) await drop.run({ input: { name } });
    }

    for (const thread of await threads.busy("all")) {
      if (!lost.has(thread)) await askAbout.run({ input: { thread, acts: [] } });
    }

    const at = clock.currentTimeMillis();
    const text = await changePaper.run({
      input: {
        name: "restored",
        change: (was) => {
          const above = (was ? restoredShape.parse(JSON.parse(was)).above : 0) + JUMP;
          const all: Restored = { at, newest, above, asks, gone };
          return JSON.stringify(all);
        },
      },
    });
    return restoredShape.parse(JSON.parse(text));
  },
});

export const restore = capsule({
  label: "restore",
  config: {
    again: againSlot.required,
    threads: threadsSlot.required,
    book: bookSlot.required,
    acts: actsSlot.required,
    drop: dropSlot.required,
  },
  exports: { fit },
});
