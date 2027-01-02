import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { msOf } from "@/presets/time";
import type { Row } from "@/stores/slots";

import { HERE, RESULT } from "./numbers";
import type { Body, Child, Effect, End, Order, Step, Task, Thread } from "./shapes";

// What the state of a thread means. Each one only reads.

const at = z.object({ thread: z.custom<Thread>(), now: z.number() });

/** The machine with the files of a thread. None: no machine had it yet. */
export const homeOf = operation({
  label: "thread.homeOf",
  input: z.object({ thread: z.custom<Thread>() }),
  run: (_, { input: { thread } }) => thread.home ?? (thread.lease.n > 0 ? HERE : undefined),
});

/** The machine of its next run. None: each one that can. */
export const goesTo = operation({
  label: "thread.goesTo",
  input: z.object({ thread: z.custom<Thread>() }),
  depends: { homeOf },
  run: ({ homeOf }, { input }) => input.thread.to ?? homeOf.run({ input }),
});

/** The task whose turn starts next. A task for later does not block the ones behind it. */
export const nextTask = operation({
  label: "thread.nextTask",
  input: at,
  run: (_, { input: { thread, now } }): Task | undefined =>
    thread.paused ? undefined : thread.waiting.find((task) => (task.notBefore ?? 0) <= now),
});

/** Nobody can work on it now: a host has it, it waits for the person or for a call, or its time is over. */
const isHeld = operation({
  label: "thread.isHeld",
  input: z.object({ thread: z.custom<Thread>() }),
  run: (_, { input: { thread } }) => {
    const { lease, question, turn } = thread;
    return lease.host !== undefined || Boolean(question || turn?.effect || turn?.over);
  },
});

/** The thread wants a host now. */
export const wantsHost = operation({
  label: "thread.wantsHost",
  input: at,
  depends: { nextTask, isHeld },
  run: ({ nextTask, isHeld }, { input: { thread, now } }) => {
    const { turn, notBefore = 0 } = thread;
    if (notBefore > now || isHeld.run({ input: { thread } })) return false;
    return turn !== undefined || nextTask.run({ input: { thread, now } }) !== undefined;
  },
});

/** Nothing to do, and nothing to ask. */
export const atRest = operation({
  label: "thread.atRest",
  input: z.object({ thread: z.custom<Thread>() }),
  run: (_, { input: { thread } }) =>
    !thread.turn && !thread.waiting.length && thread.lease.host === undefined,
});

/** The threads that got work from it, and that still do it. */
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

/** Other threads still do a part of this task, or their results wait here. */
const hasParts = operation({
  label: "thread.hasParts",
  input: z.object({ thread: z.custom<Thread>(), task: z.string() }),
  run: (_, { input: { thread, task } }) =>
    [...(thread.groups ?? []), ...thread.waiting].some((one) => one.check?.of === task),
});

/** The check that the host must run next. None: this task has none, or its work is not over yet, because
 * other threads still do a part of it. */
export const checkOf = operation({
  label: "thread.checkOf",
  input: z.object({ thread: z.custom<Thread>() }),
  depends: { hasParts },
  run: (
    { hasParts },
    { input: { thread } },
  ): { readonly run: string; readonly when: "before" | "after" } | undefined => {
    const { turn } = thread;
    if (!turn?.task.check) return undefined;

    const { run, of } = turn.task.check;
    if (!of && !turn.check) return { run, when: "before" };
    const isOpen = hasParts.run({ input: { thread, task: of ?? turn.task.id } });
    return isOpen ? undefined : { run, when: "after" };
  },
});

/** What it does now, in one word. */
const stateOf = operation({
  label: "thread.stateOf",
  input: z.object({ thread: z.custom<Thread>() }),
  depends: { atRest, awaits },
  run: ({ atRest, awaits }, { input: { thread } }): Row["state"] => {
    if (thread.gone) return "gone";
    if (thread.question) return "needs you";
    if (atRest.run({ input: { thread } }) && !awaits.run({ input: { thread } })) return "rests";
    if (thread.turn && thread.lease.host !== undefined) return "runs";
    return thread.paused ? "stopped" : "waits";
  },
});

/** What a list shows of the thread. */
export const rowOf = operation({
  label: "thread.rowOf",
  input: at,
  depends: { stateOf },
  run: ({ stateOf }, { input: { thread, now } }): Row => {
    const { id, rev, title, project, agent, role } = thread;
    const state = stateOf.run({ input: { thread } });
    const { name = "", epoch = 0 } = role ?? {};
    return { id, rev, title, project, agent, role: name, epoch, at: now, state };
  },
});

/** All work that came from other threads, the oldest first. */
export const ordersOf = operation({
  label: "thread.ordersOf",
  input: z.object({ thread: z.custom<Thread>() }),
  run: (_, { input: { thread } }): readonly Order[] => {
    const { orders, parent } = thread;
    if (orders || parent?.task === undefined) return orders ?? [];
    return [{ ...parent, task: parent.task, depth: parent.depth ?? 1 }];
  },
});

/** The work that a task belongs to: it is this task, or one with results for it. None: a person
 * sent it. */
export const orderOf = operation({
  label: "thread.orderOf",
  input: z.object({ thread: z.custom<Thread>(), task: z.string() }),
  depends: { ordersOf },
  run: ({ ordersOf }, { input: { thread, task } }): Order | undefined =>
    ordersOf
      .run({ input: { thread } })
      .find((order) => task === order.task || task.startsWith(`${order.task} `)),
});

/** An agent works on it at this moment. Not when it waits: for a person, for a machine, or for the work
 * that it gave away. */
const isAtWork = operation({
  label: "thread.isAtWork",
  input: z.object({ thread: z.custom<Thread>(), order: z.custom<Order>() }),
  depends: { orderOf },
  run: ({ orderOf }, { input: { thread, order } }) => {
    const { turn, lease, question } = thread;
    if (!turn || question || lease.host === undefined || order.end) return false;
    const task = turn.task.id;
    return order.into === task || orderOf.run({ input: { thread, task } })?.task === order.task;
  },
});

/** When the time of this work is over. None: it has no limit, or it is not at work now. */
export const overAt = operation({
  label: "thread.overAt",
  input: z.custom<Order>(),
  depends: { msOf },
  run: ({ msOf }, { input: { timeout, since, spent = 0, end } }): number | undefined =>
    timeout === undefined || since === undefined || end
      ? undefined
      : since + msOf.run({ input: timeout }) - spent,
});

/** The times that end something: a lease, a call, work. */
const endsAt = operation({
  label: "thread.endsAt",
  input: at,
  depends: { overAt, ordersOf },
  run: ({ overAt, ordersOf }, { input: { thread, now } }): (number | undefined)[] => {
    const { lease, turn, question } = thread;
    const held = lease.host === undefined ? undefined : lease.until;
    if (turn?.over) return [held ?? now];

    const orders = ordersOf.run({ input: { thread } });
    return [
      question ? undefined : turn?.effect?.until,
      held,
      ...orders.map((order) => overAt.run({ input: order })),
    ];
  },
});

/** When the server must look at the thread again. A time that is over already is `now`. */
export const nextLook = operation({
  label: "thread.nextLook",
  input: at,
  depends: { endsAt },
  run: ({ endsAt }, { input: { thread, now } }): number | undefined => {
    const { turn, notBefore, waiting, paused } = thread;
    const ends = endsAt.run({ input: { thread, now } });
    const starts = [notBefore, ...(turn || paused ? [] : waiting.map((task) => task.notBefore))];
    const next = Math.min(
      ...ends.filter((time) => time !== undefined).map((time) => Math.max(time, now)),
      ...starts.filter((time) => time !== undefined).filter((time) => time > now),
    );
    return Number.isFinite(next) ? next : undefined;
  },
});

/** More of this work is still to come: results that it waits for, or that wait for it. */
const hasMore = operation({
  label: "thread.hasMore",
  input: z.object({ thread: z.custom<Thread>(), order: z.custom<Order>() }),
  depends: { orderOf },
  run: ({ orderOf }, { input: { thread, order } }) => {
    const { groups = [], waiting } = thread;
    const open = groups.filter((group) => group.back !== "no").map((group) => group.task);
    return [...open, ...waiting.map(({ id }) => id)].some(
      (task) => orderOf.run({ input: { thread, task } })?.task === order.task,
    );
  },
});

type Close = Extract<Body, { kind: "close" }>;

/** It may not change files, and it ended before anybody looked if it did. */
const isLoose = operation({
  label: "thread.isLoose",
  input: z.object({
    thread: z.custom<Thread>(),
    order: z.custom<Order>(),
    end: z.custom<Close["end"]>(),
  }),
  run: (_, { input: { thread, order, end } }) =>
    thread.role?.files === "read" && end !== "done" && thread.saved !== order.save,
});

/** What the other thread hears about the end of its work. */
export const endOf = operation({
  label: "thread.endOf",
  input: z.object({
    thread: z.custom<Thread>(),
    order: z.custom<Order>(),
    close: z.custom<Pick<Close, "end" | "text">>(),
  }),
  depends: { isLoose },
  run: ({ isLoose }, { input: { thread, order, close } }): End => {
    const { saved, unsaved } = thread;
    const long = close.text.length > RESULT;
    const text = long ? `${close.text.slice(0, RESULT)}\n(The rest is cut.)` : close.text;

    if (isLoose.run({ input: { thread, order, end: close.end } })) {
      const why = "(It may not change files, so you get none from it.)";
      return { how: close.end, text: `${text}\n\n${why}`.trim() };
    }
    if (!unsaved) return { how: close.end, text, from: order.save, save: saved };
    return { how: close.end, text: `${text}\n\n(Its files could not be saved.)`.trim() };
  },
});

/** This line ends this work. */
const endsIt = operation({
  label: "thread.endsIt",
  input: z.object({
    thread: z.custom<Thread>(),
    order: z.custom<Order>(),
    task: z.string(),
  }),
  depends: { orderOf },
  run: ({ orderOf }, { input: { thread, order, task } }) =>
    order.into === undefined
      ? orderOf.run({ input: { thread, task } })?.task === order.task
      : order.into === task,
});

/** This work with its end, when one of these lines ends it. */
const closed = operation({
  label: "thread.closed",
  input: z.object({
    thread: z.custom<Thread>(),
    order: z.custom<Order>(),
    bodies: z.custom<readonly Body[]>(),
  }),
  depends: { endsIt, hasMore, endOf },
  run: ({ endsIt, hasMore, endOf }, { input: { thread, order, bodies } }): Order => {
    if (order.end) return order;

    const close = bodies
      .filter((body) => body.kind === "close")
      .findLast(({ task }) => endsIt.run({ input: { thread, order, task } }));
    if (!close) return order;
    const isWhole = order.into === undefined && close.end === "done";
    if (isWhole && hasMore.run({ input: { thread, order } })) return order;
    return { ...order, end: endOf.run({ input: { thread, order, close } }) };
  },
});

/** When all of some work is over, the thread keeps its result for the one that gave it. */
const withEnds = operation({
  label: "thread.withEnds",
  input: z.object({ thread: z.custom<Thread>(), bodies: z.custom<readonly Body[]>() }),
  depends: { ordersOf, closed },
  run: ({ ordersOf, closed }, { input: { thread, bodies } }): Thread => {
    const had = ordersOf.run({ input: { thread } });
    if (had.every(({ end }) => end)) return thread;
    return {
      ...thread,
      orders: had.map((order) => closed.run({ input: { thread, order, bodies } })),
    };
  },
});

/** The same work, with the time that it was at work until now. */
const timed = operation({
  label: "thread.timed",
  input: z.object({ thread: z.custom<Thread>(), order: z.custom<Order>(), now: z.number() }),
  depends: { isAtWork },
  run: ({ isAtWork }, { input: { thread, order, now } }): Order => {
    const { since, spent = 0 } = order;
    const works = isAtWork.run({ input: { thread, order } });
    if (works === (since !== undefined)) return order;
    return works
      ? { ...order, since: now }
      : { ...order, since: undefined, spent: spent + now - (since ?? now) };
  },
});

/** Counts the time of work that has a limit, and keeps the last words of its agent. */
const withTimes = operation({
  label: "thread.withTimes",
  input: z.object({
    thread: z.custom<Thread>(),
    now: z.number(),
    bodies: z.custom<readonly Body[]>(),
  }),
  depends: { timed },
  run: ({ timed }, { input: { thread, now, bodies } }): Thread => {
    const { orders, turn } = thread;
    if (!orders?.some(({ timeout }) => timeout !== undefined)) return thread;

    const said = bodies.findLast((body) => body.kind === "text")?.text.slice(0, RESULT);
    return {
      ...thread,
      turn: turn && said !== undefined ? { ...turn, said } : turn,
      orders: orders.map((order) =>
        order.timeout === undefined ? order : timed.run({ input: { thread, order, now } }),
      ),
    };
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
  depends: { withEnds, withTimes },
  run: (
    { withEnds, withTimes },
    { input: { thread, now, bodies = [], tell = true, task, act } },
  ): Step => ({
    kind: "step",
    thread: {
      ...withTimes.run({
        input: { thread: withEnds.run({ input: { thread, bodies } }), now, bodies },
      }),
      rev: thread.rev + 1,
      last: thread.last + bodies.length,
    },
    lines: bodies.map((body, i) => ({ n: thread.last + i + 1, at: now, body })),
    tell,
    task,
    act,
  }),
});
