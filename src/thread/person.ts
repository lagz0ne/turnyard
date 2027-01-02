import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { startShare } from "./family";
import { EFFECT, KNOWN, WAITING } from "./numbers";
import type {
  Body,
  Decision,
  InputOf,
  Order,
  Question,
  Task,
  Thread,
  No,
  Same,
  Step,
} from "./shapes";
import { awaits, goesTo, homeOf, orderOf, ordersOf, step } from "./view";

// What a person, or a surface for that person, can say to a thread.

const given = { thread: z.custom<Thread>(), now: z.number() };

/** What a new thread keeps of the one that gave its first work. A record is no thread. */
const parentOf = operation({
  label: "thread.parentOf",
  input: z.custom<InputOf<"send">>(),
  run: (_, { input: { order } }) =>
    order && !order.record ? { thread: order.thread, save: order.save } : undefined,
});

/** A thread that has no lines yet. */
export const newThread = operation({
  label: "thread.new",
  input: z.object({ id: z.string(), input: z.custom<InputOf<"send">>() }),
  depends: { parentOf },
  run: ({ parentOf }, { input: { id, input } }): Thread => ({
    id,
    rev: 0,
    title: input.task.text.split("\n", 1).join("").slice(0, 60),
    project: input.project,
    agent: input.agent,
    model: input.model,
    role: input.role,
    home: input.home,
    lease: { n: 0, until: 0, wrote: 0 },
    account: input.account,
    // Its first save goes on from there.
    saved: (input.origin ?? input.order)?.save,
    base: input.role?.files === "read" ? (input.origin ?? input.order)?.save : undefined,
    origin: input.origin,
    parent: parentOf.run({ input }),
    serves: input.serves,
    waiting: [],
    paused: false,
    last: 0,
  }),
});

/** Its place, as a person reads it. */
const placeOf = operation({
  label: "thread.placeOf",
  input: z.object({ role: z.custom<Thread["role"]>() }),
  run: (_, { input: { role } }) => `"${role?.name}" of the preset "${role?.preset}"`,
});

/** Why another thread cannot give work to this one, which must be there. */
const noWork = operation({
  label: "thread.noWork",
  input: z.object({ thread: z.custom<Thread>(), input: z.custom<InputOf<"send">>() }),
  depends: { placeOf },
  run: ({ placeOf }, { input: { thread, input } }): string | undefined => {
    if (thread.rev === 0 || thread.project !== input.project) {
      return `There is no thread "${thread.id}" in this project.`;
    }

    const place = placeOf.run({ input: { role: thread.role } });
    if (place !== placeOf.run({ input: { role: input.role } })) {
      return `The role of "${thread.id}" is ${place}.`;
    }
    return thread.outside
      ? `Everybody can read "${thread.id}", so no agent gives it work.`
      : undefined;
  },
});

/** A task can need a thread that is there, or one that is not. */
const wrongPlace = operation({
  label: "thread.wrongPlace",
  input: z.object({ thread: z.custom<Thread>(), input: z.custom<InputOf<"send">>() }),
  depends: { noWork },
  run: ({ noWork }, { input: { thread, input } }): string | undefined => {
    const { origin, order } = input;
    if (order?.old) return noWork.run({ input: { thread, input } });

    return thread.rev > 0 && (origin ?? order)
      ? `"${thread.id}" is there already, and this needs a new thread.`
      : undefined;
  },
});

/** Why this thread cannot get this task. */
const refusal = operation({
  label: "thread.refusal",
  input: z.object({ thread: z.custom<Thread>(), input: z.custom<InputOf<"send">>() }),
  depends: { wrongPlace },
  run: ({ wrongPlace }, { input }): string | undefined => {
    const full = `This thread has ${WAITING} waiting tasks. That is the limit.`;
    const isFull = input.thread.waiting.length >= WAITING;
    return wrongPlace.run({ input }) ?? (isFull ? full : undefined);
  },
});

/** Its work for other threads, with this one. What the others know already goes at some time. */
const withOrder = operation({
  label: "thread.withOrder",
  input: z.object({ thread: z.custom<Thread>(), order: z.custom<Order>() }),
  depends: { ordersOf },
  run: ({ ordersOf }, { input: { thread, order } }): readonly Order[] => {
    const had = ordersOf.run({ input: { thread } });
    const kept = had.filter((one, i) => !one.told || i >= had.length - KNOWN);
    return [...kept, order.old ? { ...order, save: thread.saved } : order];
  },
});

/** A newer message of a person starts the counts again, of messages and of handoffs, also when it came through other
 * threads. Words that go round after the same message do not. */
const askedAt = operation({
  label: "thread.askedAt",
  input: z.object({ thread: z.custom<Thread>(), at: z.number() }),
  run: (_, { input: { thread, at } }): Thread =>
    at > (thread.asked ?? 0)
      ? {
          ...thread,
          asked: at,
          given: undefined,
          turn: thread.turn && { ...thread.turn, handoffs: undefined },
        }
      : thread,
});

/** A person wrote here. Two servers can have other clocks, so it is always the newest. */
const askedNow = operation({
  label: "thread.askedNow",
  input: z.object({ thread: z.custom<Thread>(), now: z.number() }),
  depends: { askedAt },
  run: ({ askedAt }, { input: { thread, now } }) =>
    askedAt.run({ input: { thread, at: Math.max(now, (thread.asked ?? 0) + 1) } }),
});

/** The thread after this task came. Your stop counts more
 * than the work of another thread, and than what the agent plans itself. */
const welcomed = operation({
  label: "thread.welcomed",
  input: z.object({ thread: z.custom<Thread>(), input: z.custom<InputOf<"send">>() }),
  depends: { withOrder, askedAt, askedNow },
  run: ({ withOrder, askedAt, askedNow }, { input: { thread, input } }): Thread => {
    const { task, order, outside = thread.outside } = input;
    if (order) {
      const orders = [...withOrder.run({ input: { thread, order } })];
      const next = { ...thread, outside, orders };
      return askedAt.run({ input: { thread: next, at: order.asked ?? 0 } });
    }
    if (task.other) return { ...thread, outside };
    const next = { ...thread, outside, paused: false };
    return askedNow.run({ input: { thread: next, now: task.at } });
  },
});

/** Puts a task in the list. An immediate one goes before each queued one, and behind each other immediate
 * one. */
export const send = operation({
  label: "thread.send",
  input: z.object({ ...given, input: z.custom<InputOf<"send">>() }),
  depends: { step, refusal, welcomed },
  run: ({ step, refusal, welcomed }, { input: { thread, now, input } }): Decision => {
    if (input.had) return { kind: "same" };
    const why = refusal.run({ input: { thread, input } });
    if (why !== undefined) return { kind: "no", why };

    const { task } = input;
    const place = thread.waiting.filter((each) => each.how === "now").length;
    const waiting: Task[] =
      task.how === "now" ? thread.waiting.toSpliced(place, 0, task) : [...thread.waiting, task];
    const next = welcomed.run({ input: { thread, input } });
    return step.run({ input: { thread: { ...next, waiting }, now, task: task.id } });
  },
});

const open = {
  thread: z.custom<Thread>(),
  now: z.number(),
  value: z.string(),
  line: z.custom<Body>(),
};

type AboutCall = Extract<Question, { call: unknown }>;

/** The call goes out, for the first time or once more. */
const callNow = operation({
  label: "thread.callNow",
  input: z.object({ ...open, question: z.custom<AboutCall>() }),
  depends: { step, startShare },
  run: ({ step, startShare }, { input: { thread, now, question, line } }): Step => {
    const { turn } = thread;
    const { call } = question;
    const { share } = call;
    if (share) return startShare.run({ input: { thread, now, share, before: line } });

    const effect = { ...call, id: `e${thread.last + 2}`, until: now + EFFECT };
    return step.run({
      input: {
        thread: { ...thread, turn: turn && { ...turn, effect } },
        now,
        bodies: [line, { kind: "wanted", effect: effect.id, ...call }],
        act: effect,
      },
    });
  },
});

const ends: Readonly<Record<string, "refused" | "done">> = {
  no: "refused",
  "it happened": "done",
};

/** The call will not go out any more: its outcome is known now. */
const callOver = operation({
  label: "thread.callOver",
  input: z.object({ ...open, question: z.custom<AboutCall>() }),
  depends: { step },
  run: ({ step }, { input: { thread, now, question, value, line } }): Step => {
    const { turn } = thread;
    const effect = question.about === "happened" ? question.effect : question.id;
    const end = ends[value] ?? "skipped";
    return step.run({
      input: {
        thread: { ...thread, turn: turn && { ...turn, effect: undefined } },
        now,
        bodies: [line, { kind: "outcome", effect, end, text: "" }],
      },
    });
  },
});

/** After too many tries: try again, or give this task up. */
const answerTries = operation({
  label: "thread.answerTries",
  input: z.object(open),
  depends: { step },
  run: ({ step }, { input: { thread, now, value, line } }): Step => {
    const { turn } = thread;
    if (turn && value !== "skip") {
      const again = { ...turn, tries: 0, handoffs: undefined };
      return step.run({ input: { thread: { ...thread, turn: again }, now, bodies: [line] } });
    }

    const close: Body = { kind: "close", task: turn?.task.id ?? "", end: "skipped", text: "" };
    return step.run({
      input: { thread: { ...thread, turn: undefined }, now, bodies: [line, close] },
    });
  },
});

/** What an answer changes, for each kind of question. */
const answered = operation({
  label: "thread.answered",
  input: z.object({ ...open, question: z.custom<Question>() }),
  depends: { step, callNow, callOver, answerTries, askedNow },
  run: ({ step, callNow, callOver, answerTries, askedNow }, { input }): Step => {
    const { question, value, thread, now, line } = input;
    switch (question.about) {
      case "agent":
        // These are words of a person too.
        return step.run({
          input: { thread: askedNow.run({ input: { thread, now } }), now, bodies: [line] },
        });
      case "may":
      case "happened":
        return value === "yes" || value === "run it again"
          ? callNow.run({ input: { ...input, question } })
          : callOver.run({ input: { ...input, question } });
      case "tries":
        return answerTries.run({ input });
    }
  },
});

/** The choice that a value means: its text, or its number. */
const choice = operation({
  label: "thread.choice",
  input: z.object({ question: z.custom<Question>(), value: z.string() }),
  run: (_, { input: { question, value } }): string | undefined => {
    const { choices, about } = question;
    if (choices.includes(value)) return value;
    return choices[Number(value) - 1] ?? (about === "agent" ? value : undefined);
  },
});

/** The first answer counts. A number picks a choice. */
export const answer = operation({
  label: "thread.answer",
  input: z.object({ ...given, input: z.custom<InputOf<"answer">>() }),
  depends: { answered, choice },
  run: ({ answered, choice }, { input: { thread, now, input } }): Decision => {
    const { question, answered: last } = thread;
    if (question?.id !== input.question) {
      if (last?.question !== input.question) {
        return { kind: "no", why: `The question ${input.question} is not open.` };
      }
      return last.value === input.value
        ? { kind: "same" }
        : { kind: "no", why: `It has an answer already: ${last.value}` };
    }

    const value = choice.run({ input: { question, value: input.value } });
    if (value === undefined) {
      return { kind: "no", why: `Pick one of: ${question.choices.join(", ")}` };
    }

    return answered.run({
      input: {
        thread: {
          ...thread,
          question: undefined,
          answered: { question: question.id, value: input.value },
        },
        now,
        question,
        value,
        line: { kind: "answer", question: question.id, value, by: input.by },
      },
    });
  },
});

/** The threads that got work from it stop too, and nothing comes back from them. */
export const recallAll = operation({
  label: "thread.recallAll",
  input: z.object({
    thread: z.custom<Thread>(),
    /** Only what it gave away for this work. */
    order: z.optional(z.custom<Order>()),
  }),
  depends: { orderOf },
  run: ({ orderOf }, { input: { thread, order } }): Thread => ({
    ...thread,
    groups: thread.groups?.map((group) => {
      const own = orderOf.run({ input: { thread, task: group.task } });
      if (order && own?.task !== order.task) return group;
      const children = group.children.map((child) =>
        child.end ? child : { ...child, recalled: true },
      );
      return { ...group, back: "no", children };
    }),
  }),
});

/** A stop of work that has no turn now. It is over, and the thread that gave it hears this. */
const stopEarly = operation({
  label: "thread.stopEarly",
  input: z.object({ ...given, orders: z.custom<readonly Order[]>() }),
  depends: { step, orderOf, ordersOf },
  run: ({ step, orderOf, ordersOf }, { input: { thread, now, orders } }): Step => {
    const names = orders.map(({ task }) => task);
    const mine = thread.waiting.filter(({ id }) => {
      const order = orderOf.run({ input: { thread, task: id } });
      return order !== undefined && names.includes(order.task);
    });
    const waiting = thread.waiting.filter((task) => !mine.includes(task));
    const all = ordersOf.run({ input: { thread } }).map((order) => {
      if (!names.includes(order.task)) return order;
      const end = { how: "stopped", text: "", from: order.save, save: thread.saved } as const;
      return { ...order, end };
    });
    return step.run({
      input: {
        thread: {
          ...thread,
          waiting,
          paused: thread.paused && waiting.length > 0,
          orders: all.length ? all : undefined,
        },
        now,
        bodies: mine.map(({ id }) => ({ kind: "close", task: id, end: "stopped", text: "" })),
      },
    });
  },
});

/** A call that went out, and nobody knows yet if it happened. */
export const onItsWay = operation({
  label: "thread.onItsWay",
  input: z.object({ turn: z.custom<Thread["turn"]>() }),
  run: (_, { input: { turn } }) =>
    turn?.effect
      ? `"${turn.effect.name} ${turn.effect.input}" was on its way. Look if it happened.`
      : "",
});

/** Ends the turn. The tasks behind it wait for "go on", or for a new task. So do the results of
 * the threads that got work from it. */
export const stop = operation({
  label: "thread.stop",
  input: z.object({ ...given, input: z.custom<InputOf<"stop">>() }),
  depends: { step, awaits, recallAll, stopEarly, ordersOf, onItsWay },
  run: (deps, { input: { thread: had, now, input } }): Step | Same => {
    const { step, awaits, recallAll, stopEarly, ordersOf, onItsWay } = deps;
    const all = input.all === true && had.groups !== undefined;
    const thread = all ? recallAll.run({ input: { thread: had } }) : had;
    const { turn, waiting } = thread;
    const paused = waiting.length > 0 || awaits.run({ input: { thread } });
    if (!turn) {
      if (had.paused === paused && !all) return { kind: "same" };
      const orders = ordersOf.run({ input: { thread } }).filter(({ end }) => !end);
      return stopEarly.run({ input: { thread: { ...thread, paused }, now, orders } });
    }

    const text = onItsWay.run({ input: { turn } });
    return step.run({
      input: {
        thread: { ...thread, turn: undefined, question: undefined, notBefore: undefined, paused },
        now,
        bodies: [{ kind: "close", task: turn.task.id, end: "stopped", text }],
      },
    });
  },
});

/** The thread that gave this work stopped it. All other tasks stay. */
export const recall = operation({
  label: "thread.recall",
  input: z.object({ ...given, input: z.custom<InputOf<"recall">>() }),
  depends: { stop, stopEarly, recallAll, orderOf, ordersOf },
  run: (deps, { input: { thread: had, now, input } }): Step | Same => {
    const { stop, stopEarly, recallAll, orderOf, ordersOf } = deps;
    const order = ordersOf.run({ input: { thread: had } }).find(({ task }) => task === input.task);
    if (!order || order.end) return { kind: "same" };

    const thread = recallAll.run({ input: { thread: had, order } });
    const { turn } = thread;
    const isMine = (task: string) => orderOf.run({ input: { thread, task } })?.task === order.task;
    if (!turn || !isMine(turn.task.id)) {
      return stopEarly.run({ input: { thread, now, orders: [order] } });
    }

    // Results that wait for this turn are for nobody now.
    const waiting = thread.waiting.filter(({ id }) => !isMine(id));
    const said = stop.run({
      input: { thread: { ...thread, waiting }, now, input: { kind: "stop" } },
    });
    // A thread that had its own work before goes on with it.
    if (said.kind === "same" || !order.old) return said;
    return { ...said, thread: { ...said.thread, paused: had.paused } };
  },
});

/** The thread that gave this work knows its end. */
export const told = operation({
  label: "thread.told",
  input: z.object({ ...given, input: z.custom<InputOf<"told">>() }),
  depends: { step, ordersOf },
  run: ({ step, ordersOf }, { input: { thread, now, input } }): Step | Same => {
    const had = ordersOf.run({ input: { thread } });
    const order = had.find(({ task }) => task === input.task);
    if (!order?.end || order.told) return { kind: "same" };

    const orders = had.map((one) => (one === order ? { ...one, told: true } : one));
    return step.run({ input: { thread: { ...thread, orders }, now, tell: false } });
  },
});

/** After a stop: go on with the list. After a failed try: try again now. */
export const goOn = operation({
  label: "thread.goOn",
  input: z.object({ ...given, input: z.custom<InputOf<"go">>() }),
  depends: { step },
  run: ({ step }, { input: { thread, now } }): Step | Same => {
    if (!thread.paused && (thread.notBefore ?? 0) <= now) return { kind: "same" };
    return step.run({ input: { thread: { ...thread, paused: false, notBefore: undefined }, now } });
  },
});

const gone = {
  kind: "no",
  why: "This task does not wait any more, or the thread does not have it.",
} as const;

export const edit = operation({
  label: "thread.edit",
  input: z.object({ ...given, input: z.custom<InputOf<"edit">>() }),
  depends: { step },
  run: ({ step }, { input: { thread, now, input } }): Decision => {
    const task = thread.waiting.find((each) => each.id === input.task);
    if (!task) return gone;
    if (task.text === input.text) return { kind: "same" };

    const waiting = thread.waiting.map((each) =>
      each === task ? { ...task, text: input.text } : each,
    );
    return step.run({ input: { thread: { ...thread, waiting }, now } });
  },
});

export const move = operation({
  label: "thread.move",
  input: z.object({ ...given, input: z.custom<InputOf<"move">>() }),
  depends: { step },
  run: ({ step }, { input: { thread, now, input } }): Decision => {
    const task = thread.waiting.find((each) => each.id === input.task);
    const others = thread.waiting.filter((each) => each !== task);
    const place =
      input.before === undefined
        ? others.length
        : others.findIndex((each) => each.id === input.before);
    if (!task || place < 0) return gone;
    if (thread.waiting[place] === task) return { kind: "same" };

    const waiting = others.toSpliced(place, 0, task);
    return step.run({ input: { thread: { ...thread, waiting }, now } });
  },
});

export const drop = operation({
  label: "thread.drop",
  input: z.object({ ...given, input: z.custom<InputOf<"drop">>() }),
  depends: { step },
  run: ({ step }, { input: { thread, now, input } }): Step | No => {
    const waiting = thread.waiting.filter((each) => each.id !== input.task);
    if (waiting.length === thread.waiting.length) return gone;

    return step.run({
      input: {
        thread: { ...thread, waiting, paused: thread.paused && waiting.length > 0 },
        now,
        bodies: [{ kind: "close", task: input.task, end: "dropped", text: "" }],
      },
    });
  },
});

/** Another account pays, from the next run on. A turn that waits for its next try tries now. */
export const use = operation({
  label: "thread.use",
  input: z.object({ ...given, input: z.custom<InputOf<"use">>() }),
  depends: { step },
  run: ({ step }, { input: { thread, now, input } }): Step | Same => {
    const { account } = input;
    if (thread.account === account) return { kind: "same" };
    return step.run({ input: { thread: { ...thread, account, notBefore: undefined }, now } });
  },
});

/** Another machine works on it, from the next run on. Until then its files stay where they are. */
export const on = operation({
  label: "thread.on",
  input: z.object({ ...given, input: z.custom<InputOf<"on">>() }),
  depends: { step, homeOf, goesTo },
  run: ({ step, homeOf, goesTo }, { input: { thread, now, input } }): Step | Same => {
    const { host } = input;
    if (goesTo.run({ input: { thread } }) === host) return { kind: "same" };

    // No machine has files of it yet, so there is nothing to move.
    const isNew = thread.lease.n === 0;
    const isBack = homeOf.run({ input: { thread } }) === host;
    const place = isNew ? { home: host } : { to: isBack ? undefined : host };
    return step.run({ input: { thread: { ...thread, ...place, notBefore: undefined }, now } });
  },
});

/** Why a thread cannot go now. */
const stays = operation({
  label: "thread.stays",
  input: z.object({ thread: z.custom<Thread>() }),
  depends: { awaits, ordersOf },
  run: ({ awaits, ordersOf }, { input: { thread } }): string | undefined => {
    const { id, turn, lease } = thread;
    if (turn || lease.host !== undefined) return `"${id}" works now. Stop it first.`;
    if (thread.waiting.length && !thread.paused) return `"${id}" has tasks. Stop it first.`;
    if (awaits.run({ input: { thread } })) return `Other threads still work for "${id}".`;

    const order = ordersOf.run({ input: { thread } }).find(({ told }) => !told);
    return order && `"${order.thread}" still waits for the result of "${id}".`;
  },
});

/** The thread goes. Its name stays: a late word of a machine must not make it new. */
export const remove = operation({
  label: "thread.remove",
  input: z.object({ ...given, input: z.custom<InputOf<"delete">>() }),
  depends: { stays },
  run: ({ stays }, { input: { thread, input } }): Step | No => {
    const why = stays.run({ input: { thread } });
    if (why !== undefined) return { kind: "no", why };

    const { id, rev, project, agent, lease, moved, last } = thread;
    const left = { id, rev: rev + 1, project, agent, lease, moved, last };
    const gone = { saves: [...input.saves] };
    return {
      kind: "step",
      thread: { ...left, title: "", waiting: [], paused: false, gone },
      lines: [],
      tell: true,
      wipe: true,
    };
  },
});
