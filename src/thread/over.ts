import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { onItsWay, recallAll } from "./person";
import type { Body, Step, Thread } from "./shapes";
import { endOf, orderOf, overAt, step } from "./view";

// The time of work that another thread gave can be over. First the host stops the agent and saves its
// files. Then the work ends, and its giver gets what is there.

/** Ends the turn whose time is over. The threads that got work from it stop too. All other tasks of
 * the thread go on. */
export const closeOver = operation({
  label: "thread.closeOver",
  input: z.object({
    thread: z.custom<Thread>(),
    now: z.number(),
    bodies: z.optional(z.custom<readonly Body[]>()),
  }),
  depends: { step, orderOf, recallAll, onItsWay },
  run: (deps, { input: { thread: had, now, bodies = [] } }): Step => {
    const { step, orderOf, recallAll, onItsWay } = deps;
    const { turn } = had;
    const task = turn?.task.id ?? "";
    const order = orderOf.run({ input: { thread: had, task } });
    const thread = recallAll.run({ input: { thread: had, order } });

    // Results that wait for this turn are for nobody now.
    const waiting = thread.waiting.filter(
      ({ id }) => orderOf.run({ input: { thread, task: id } })?.task !== order?.task,
    );
    const first = `Its time is over: ${order?.timeout} of work.`;
    const text = [first, turn?.said, onItsWay.run({ input: { turn } })]
      .filter(Boolean)
      .join("\n\n");
    return step.run({
      input: {
        thread: { ...thread, waiting, turn: undefined, notBefore: undefined },
        now,
        bodies: [...bodies, { kind: "close", task, end: "timeout", text }],
      },
    });
  },
});

/** The first work whose time is over. Words that came into the turn of somebody else end alone: the turn
 * goes on. Else the host must stop its agent now. */
export const timeUp = operation({
  label: "thread.timeUp",
  input: z.object({ thread: z.custom<Thread>(), now: z.number() }),
  depends: { step, overAt, endOf },
  run: ({ step, overAt, endOf }, { input: { thread, now } }): Step | undefined => {
    const { orders = [], turn } = thread;
    const order = orders.find((one) => (overAt.run({ input: one }) ?? Infinity) <= now);
    if (!order || !turn || turn.over) return undefined;
    if (order.into === undefined) {
      return step.run({ input: { thread: { ...thread, turn: { ...turn, over: true } }, now } });
    }

    const text = [`Its time is over: ${order.timeout} of work.`, turn.said].filter(Boolean);
    const close = { end: "timeout", text: text.join("\n\n") } as const;
    const end = endOf.run({ input: { thread, order, close } });
    const next = orders.map((one) => (one === order ? { ...order, end } : one));
    return step.run({ input: { thread: { ...thread, orders: next }, now } });
  },
});
