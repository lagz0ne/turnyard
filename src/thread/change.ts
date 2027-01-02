import { operation, resource, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import { countSlot } from "@/numbers/shape";
import { recordSlot, usedSlot } from "@/records/shape";
import { ringNear } from "@/stores/bell";
import { limitsSlot, liveSlot, threadsSlot } from "@/stores/slots";

import { decide } from "./decide";
import { ENDS, tellAll } from "./hint";
import { seated } from "./seats";
import type { Effect, Input, Step, Thread } from "./shapes";
import { atRest } from "./view";

// The one way to a thread: only `change` writes one.

/** What a call to the outside gave. A throw: nobody knows, so the thread asks. */
export type Acted = { readonly end: "done" | "failed"; readonly text: string };

/** Makes a call to the outside. It must stop when its signal ends. None: this is not its call. */
export const actSlot = tag<Operation.Handle<Promise<Acted | undefined>, Effect>>({
  label: "harness.acts",
});

/** Writes a call down in another place than the threads, before it goes out: a restore needs that. */
export const noteSlot = tag<Operation.Handle<Promise<void>, { thread: string; effect: Effect }>>({
  label: "harness.note",
});

/** Calls to the outside that this server must make. They are gone when it dies: then a person
 * says if one happened. */
export const calls = resource({
  label: "harness.calls",
  factory: (): { thread: string; effect: Effect }[] => [],
});

/** The threads that the other stores must hear about: this server wrote a step. They are gone when
 * it dies: then another one finds them in the outbox. */
export const news = resource({ label: "harness.news", factory: () => new Set<string>() });

export type Changed =
  | (Omit<Step, "act" | "task" | "tell" | "wipe"> & { readonly thread: Thread })
  | { readonly kind: "same"; readonly thread: Thread }
  | { readonly kind: "no"; readonly why: string; readonly thread?: Thread };

/** Writes down who said yes or no to a call to the outside, and which account paid for a run. Not your
 * words: a question of the agent is not in it. */
const writeDown = operation({
  label: "harness.writeDown",
  input: z.object({ before: z.optional(z.custom<Thread>()), step: z.custom<Step>() }),
  depends: { record: recordSlot.required, used: usedSlot.required },
  run: async ({ record, used }, { input: { before, step } }) => {
    const { id } = step.thread;
    const { question } = before ?? {};
    for (const { body } of step.lines) {
      if (body.kind === "run" && body.account !== undefined) {
        used.run({ input: { what: `account ${body.account}`, by: id } });
      }

      if (body.kind !== "answer" || !question || !("call" in question)) continue;
      const what = `${body.value}: ${question.call.name}`;
      await record.run({ input: { fact: { kind: "yes", what, by: body.by, thread: id } } });
    }
  },
});

/** After a step is written: what must happen soon. All of it can get lost. */
const after = operation({
  label: "harness.after",
  input: z.object({ before: z.optional(z.custom<Thread>()), step: z.custom<Step>() }),
  depends: {
    live: liveSlot.required,
    limits: limitsSlot.required,
    count: countSlot.required,
    calls,
    news,
    tellAll,
    ringNear,
    writeDown,
  },
  run: async (deps, { input: { before, step } }) => {
    const { live, limits, count, calls, news, tellAll, ringNear, writeDown } = deps;
    const { thread, act, tell, lines } = step;
    const host = before?.lease.host;
    if (act) {
      calls.push({ thread: thread.id, effect: act });
      ringNear.run({ input: { topic: "calls" } });
    }
    if (host !== undefined && thread.lease.host === undefined) {
      await limits.give({ name: host, who: thread.id });
      await live.say("work", "");
      const broke = lines.some(({ body }) => body.kind === "fault");
      count.run({ input: { name: "broke", value: Number(broke) } });
      await live.say(ENDS, JSON.stringify({ thread: thread.id, broke }));
    }

    await live.say(`thread ${thread.id}`, "");
    const { id, last } = thread;
    await tellAll.run({ input: { kind: "step", thread: id, after: before?.last ?? 0, last } });
    if (tell) {
      news.add(id);
      ringNear.run({ input: { topic: "outbox" } });
    }
    // Last: the work goes on also when it cannot be written down.
    await writeDown.run({ input: { before, step } });
  },
});

/** Decides one step and writes it. When someone else was first, it decides again. */
export const change = operation({
  label: "harness.change",
  input: z.object({ id: z.string(), input: z.custom<Input>() }),
  depends: { threads: threadsSlot.required, decide, after, atRest, seated },
  run: async (deps, { input: { id, input }, clock, log }): Promise<Changed> => {
    const { threads, decide, after, atRest, seated } = deps;
    for (;;) {
      const had = await threads.load(id);
      const thread = had && (await seated.run({ input: { thread: had } }));
      const now = clock.currentTimeMillis();
      const said = decide.run({ input: { id, thread, input, now } });
      if (said.kind === "no") return { ...said, thread };
      if (said.kind === "same") {
        return thread ? { kind: "same", thread } : { kind: "no", why: `There is no "${id}".` };
      }

      const { tell, task, wipe } = said;
      const busy = !atRest.run({ input: { thread: said.thread } });
      const wrote = { thread: said.thread, lines: said.lines, tell, busy, task, wipe };
      if (!(await threads.commit(wrote))) continue;

      const soon = await after.settle({ input: { before: thread, step: said } });
      if (soon.status !== "success") log.warn("harness: a hint got lost", { thread: id });
      return { kind: "step", thread: said.thread, lines: said.lines };
    }
  },
});
