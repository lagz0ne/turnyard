import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import type { Row } from "@/stores/slots";

import { RESULT } from "./numbers";
import type { Body, Child, Effect, Step, Task, Thread } from "./shapes";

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

/** The threads that it started, and that still work. */
export const childrenOf = operation({
  label: "thread.childrenOf",
  input: z.object({ thread: z.custom<Thread>() }),
  run: (_, { input: { thread } }): Child[] =>
    (thread.groups ?? []).flatMap((group) => group.children).filter((child) => !child.end),
});

/** It waits for what other threads give back. */
export const awaits = operation({
  label: "thread.awaits",
  input: z.object({ thread: z.custom<Thread>() }),
  run: (_, { input: { thread } }) => (thread.groups ?? []).some((group) => group.back !== "no"),
});

/** What a list shows of the thread. */
export const rowOf = operation({
  label: "thread.rowOf",
  input: at,
  depends: { atRest, awaits },
  run: ({ atRest, awaits }, { input: { thread, now } }): Row => {
    const { id, rev, title, project, agent } = thread;
    const row = { id, rev, title, project, agent, at: now };

    if (thread.question) return { ...row, state: "needs you" };
    const rests = atRest.run({ input: { thread } }) && !awaits.run({ input: { thread } });
    if (rests) return { ...row, state: "rests" };
    if (thread.turn && thread.lease.host !== undefined) return { ...row, state: "runs" };
    return { ...row, state: thread.paused ? "stopped" : "waits" };
  },
});

/** It is the task of its parent, or one with results for that task. */
export const isForParent = operation({
  label: "thread.isForParent",
  input: z.object({ thread: z.custom<Thread>(), task: z.string() }),
  run: (_, { input: { thread, task } }) => {
    const first = thread.parent?.task;
    return first !== undefined && (task === first || task.startsWith(`${first} `));
  },
});

/** Work for its parent is still to come: results that it waits for, or that wait for it. */
const hasMore = operation({
  label: "thread.hasMore",
  input: z.object({ thread: z.custom<Thread>() }),
  depends: { isForParent },
  run: ({ isForParent }, { input: { thread } }) => {
    const { groups = [], waiting } = thread;
    const open = groups.filter((group) => group.back !== "no").map((group) => group.task);
    return [...open, ...waiting.map(({ id }) => id)].some((task) =>
      isForParent.run({ input: { thread, task } }),
    );
  },
});

type Close = Extract<Body, { kind: "close" }>;

/** What its parent hears about the end of its work. */
const endOf = operation({
  label: "thread.endOf",
  input: z.object({ thread: z.custom<Thread>(), close: z.custom<Close>() }),
  run: (_, { input: { thread, close } }) => {
    const { saved, unsaved } = thread;
    const long = close.text.length > RESULT;
    const text = long ? `${close.text.slice(0, RESULT)}\n(The rest is cut.)` : close.text;
    if (!unsaved) return { how: close.end, text, save: saved };
    return { how: close.end, text: `${text}\n\n(Its files could not be saved.)`.trim() };
  },
});

/** When all work for its parent is over, the thread keeps its result for it. */
const withEnd = operation({
  label: "thread.withEnd",
  input: z.object({ thread: z.custom<Thread>(), bodies: z.custom<readonly Body[]>() }),
  depends: { isForParent, hasMore, endOf },
  run: ({ isForParent, hasMore, endOf }, { input: { thread, bodies } }): Thread => {
    const { parent } = thread;
    if (!parent || parent.end) return thread;

    const close = bodies
      .filter((body) => body.kind === "close")
      .findLast(({ task }) => isForParent.run({ input: { thread, task } }));
    if (!close) return thread;
    if (close.end === "done" && hasMore.run({ input: { thread } })) return thread;

    const end = endOf.run({ input: { thread, close } });
    return { ...thread, parent: { ...parent, end } };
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
  depends: { withEnd },
  run: ({ withEnd }, { input: { thread, now, bodies = [], tell = true, task, act } }): Step => ({
    kind: "step",
    thread: {
      ...withEnd.run({ input: { thread, bodies } }),
      rev: thread.rev + 1,
      last: thread.last + bodies.length,
    },
    lines: bodies.map((body, i) => ({ n: thread.last + i + 1, at: now, body })),
    tell,
    task,
    act,
  }),
});
