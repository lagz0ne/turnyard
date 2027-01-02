import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { threadsSlot } from "@/stores/slots";

import { change } from "./change";
import { endedSlot, placedSlot } from "./seats";
import type { End, InputOf, No, Thread } from "./shapes";

// A record starts a role: its task goes into a thread that is for this record, or for all records of the
// project. The names follow one rule, so the same start twice finds the same thread.

const startShape = z.object({
  project: z.string(),
  role: z.string(),
  /** The thread is for this record only. None: for all of them. */
  only: z.boolean(),
  /** Such as "topic/3". */
  record: z.string(),
  task: z.string(),
  text: z.string(),
  /** The message of a person that it comes from, by its time. */
  asked: z.number(),
});

type Start = z.infer<typeof startShape>;

/** This thread can have the work: records of this kind started it, and its project did not move. */
const fits = operation({
  label: "harness.fits",
  input: z.object({ thread: z.custom<Thread>(), start: z.custom<Start>() }),
  depends: { ended: endedSlot.required },
  run: async ({ ended }, { input: { thread, start } }) => {
    const { project, role, serves, gone } = thread;
    if (gone || !serves || !role) return false;

    const own = [project, role.name, serves.record].join(" ");
    const wants = [start.project, start.role, start.only ? start.record : undefined].join(" ");
    if (own !== wants) return false;
    return (await ended.run({ input: { project, epoch: role.epoch ?? 0 } })) === undefined;
  },
});

/** The first name that is free, or that has a thread for this work. */
const findThread = operation({
  label: "harness.findThread",
  input: startShape,
  depends: { threads: threadsSlot.required, fits },
  run: async ({ threads, fits }, { input: start }) => {
    const { project, record, role, only, task } = start;
    const name = [project, ...(only ? [record.replace("/", "-")] : []), role].join("-");
    for (let n = 1; ; n += 1) {
      const id = n === 1 ? name : `${name}-${n}`;
      const thread = await threads.load(id);
      if (!thread || (await threads.has({ id, task }))) return { id, thread };
      if (await fits.run({ input: { thread, start } })) return { id, thread };
    }
  },
});

/** Where its work is done. Or why nobody can do it. */
export type Served =
  | { readonly kind: "served"; readonly thread: string }
  | { readonly kind: "no"; readonly why: string };

/** What the thread hears: the task, with its place when it is new. */
const inputOf = operation({
  label: "harness.serveInput",
  input: z.object({ start: z.custom<Start>(), old: z.optional(z.custom<Thread>()) }),
  depends: { placed: placedSlot.required },
  run: async ({ placed }, { input: { start, old }, clock }): Promise<InputOf<"send"> | No> => {
    const { project, role, only, record, text, asked, task } = start;
    const seat = old ?? (await placed.run({ input: { project, role } }));
    if ("why" in seat) return seat;

    const at = clock.currentTimeMillis();
    return {
      kind: "send",
      had: false,
      task: { id: task, by: record, text, how: "next", at, other: true },
      project,
      agent: seat.agent,
      model: seat.model,
      role: seat.role,
      serves: only ? { record } : {},
      order: { thread: record, task, depth: 0, asked, old: old !== undefined, record: true },
    };
  },
});

/** Gives the work of a record to its thread, and makes that thread when there is none. */
export const serve = operation({
  label: "harness.serve",
  input: startShape,
  depends: { threads: threadsSlot.required, findThread, inputOf, change },
  run: async ({ threads, findThread, inputOf, change }, { input: start }): Promise<Served> => {
    for (;;) {
      const { id, thread: old } = await findThread.run({ input: start });
      if (old && (await threads.has({ id, task: start.task }))) {
        return { kind: "served", thread: id };
      }

      const input = await inputOf.run({ input: { start, old } });
      const said = input.kind === "no" ? input : await change.run({ input: { id, input } });
      if (said.kind !== "no") return { kind: "served", thread: id };
      // Somebody made this thread a moment ago. Look again.
      if (!old && (await threads.load(id))) continue;
      return { kind: "no", why: said.why };
    }
  },
});

/** The work of records that is over in this thread. None: the thread is gone. */
export type Over = readonly {
  readonly record: string;
  readonly task: string;
  readonly end: End;
}[];

/** What came of the work that records started here. `heard`: the record knows the end of this task. */
export const served = operation({
  label: "harness.served",
  input: z.object({ thread: z.string(), heard: z.optional(z.string()) }),
  depends: { threads: threadsSlot.required, change },
  run: async (
    { threads, change },
    { input: { thread: id, heard } },
  ): Promise<{ readonly project: string; readonly over: Over } | undefined> => {
    if (heard !== undefined) {
      await change.run({ input: { id, input: { kind: "told", task: heard } } });
    }

    const thread = await threads.load(id);
    if (!thread || thread.gone) return undefined;

    const { project, orders = [] } = thread;
    const over = orders.flatMap(({ record, thread: key, task, end, told }) =>
      record && end && !told ? [{ record: key, task, end }] : [],
    );
    return { project, over };
  },
});
