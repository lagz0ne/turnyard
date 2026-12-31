import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import type { Row } from "@/stores/slots";

import type { Body, Effect, Step, Task, Thread } from "./shapes";

// What the state of a thread means. Each one only reads.

const at = z.object({ thread: z.custom<Thread>(), now: z.number() });

/** The task whose turn starts next. A task for later does not block the ones behind it. */
export const nextTask = operation({
  label: "thread.nextTask",
  input: at,
  run: (_, { input: { thread, now } }): Task | undefined =>
    thread.paused ? undefined : thread.waiting.find((task) => (task.notBefore ?? 0) <= now),
});

/** The thread wants a host now. */
export const wantsHost = operation({
  label: "thread.wantsHost",
  input: at,
  depends: { nextTask },
  run: ({ nextTask }, { input: { thread, now } }) => {
    const { lease, question, turn, notBefore = 0 } = thread;
    if (lease.host !== undefined || question || turn?.effect || notBefore > now) return false;
    return turn !== undefined || nextTask.run({ input: { thread, now } }) !== undefined;
  },
});

/** When the server must look at the thread again. A time that is over already is `now`. */
export const nextLook = operation({
  label: "thread.nextLook",
  input: at,
  run: (_, { input: { thread, now } }): number | undefined => {
    const { lease, turn, question, notBefore, waiting, paused } = thread;
    const ends = [
      lease.host === undefined ? undefined : lease.until,
      question ? undefined : turn?.effect?.until,
    ];
    const starts = [notBefore, ...(turn || paused ? [] : waiting.map((task) => task.notBefore))];
    const next = Math.min(
      ...ends.filter((time) => time !== undefined).map((time) => Math.max(time, now)),
      ...starts.filter((time) => time !== undefined).filter((time) => time > now),
    );
    return Number.isFinite(next) ? next : undefined;
  },
});

/** Nothing to do, and nothing to ask. */
export const atRest = operation({
  label: "thread.atRest",
  input: z.object({ thread: z.custom<Thread>() }),
  run: (_, { input: { thread } }) =>
    !thread.turn && !thread.waiting.length && thread.lease.host === undefined,
});

/** What a list shows of the thread. */
export const rowOf = operation({
  label: "thread.rowOf",
  input: at,
  depends: { atRest },
  run: ({ atRest }, { input: { thread, now } }): Row => {
    const { id, rev, title, project, agent } = thread;
    const row = { id, rev, title, project, agent, at: now };

    if (thread.question) return { ...row, state: "needs you" };
    if (atRest.run({ input: { thread } })) return { ...row, state: "rests" };
    if (thread.turn && thread.lease.host !== undefined) return { ...row, state: "runs" };
    return { ...row, state: thread.paused ? "stopped" : "waits" };
  },
});

/** The next state with its lines. The only place that counts lines and steps. */
export const step = operation({
  label: "thread.step",
  input: z.object({
    thread: z.custom<Thread>(),
    now: z.number(),
    bodies: z.optional(z.custom<readonly Body[]>()),
    tell: z.optional(z.boolean()),
    task: z.optional(z.string()),
    act: z.optional(z.custom<Effect>()),
  }),
  run: (_, { input: { thread, now, bodies = [], tell = true, task, act } }): Step => ({
    kind: "step",
    thread: { ...thread, rev: thread.rev + 1, last: thread.last + bodies.length },
    lines: bodies.map((body, i) => ({ n: thread.last + i + 1, at: now, body })),
    tell,
    task,
    act,
  }),
});
