import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { EFFECT, WAITING } from "./numbers";
import type { Body, Decision, InputOf, Question, Task, Thread, No, Same, Step } from "./shapes";
import { step } from "./view";

// What a person, or a surface for that person, can say to a thread.

const given = { thread: z.custom<Thread>(), now: z.number() };

/** A thread that has no lines yet. */
export const newThread = operation({
  label: "thread.new",
  input: z.object({ id: z.string(), input: z.custom<InputOf<"send">>() }),
  run: (_, { input: { id, input } }): Thread => ({
    id,
    rev: 0,
    title: input.task.text.split("\n", 1).join("").slice(0, 60),
    project: input.project,
    agent: input.agent,
    lease: { n: 0, until: 0, wrote: 0 },
    // Its first save goes on from there.
    saved: input.origin?.save,
    origin: input.origin,
    waiting: [],
    paused: false,
    last: 0,
  }),
});

/** Puts a task in the list. "Now" goes before each "next", and behind each other "now". */
export const send = operation({
  label: "thread.send",
  input: z.object({ ...given, input: z.custom<InputOf<"send">>() }),
  depends: { step },
  run: ({ step }, { input: { thread, now, input } }): Decision => {
    if (input.had) return { kind: "same" };
    if (input.origin && thread.rev > 0) {
      return { kind: "no", why: `"${thread.id}" is there already. A branch is a new thread.` };
    }
    if (thread.waiting.length >= WAITING) {
      return { kind: "no", why: `This thread has ${WAITING} waiting tasks. That is the limit.` };
    }

    const { task } = input;
    const place = thread.waiting.filter((each) => each.how === "now").length;
    const waiting: Task[] =
      task.how === "now" ? thread.waiting.toSpliced(place, 0, task) : [...thread.waiting, task];
    return step.run({
      input: { thread: { ...thread, waiting, paused: false }, now, task: task.id },
    });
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
  depends: { step },
  run: ({ step }, { input: { thread, now, question, line } }): Step => {
    const { turn } = thread;
    const { call } = question;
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
      return step.run({
        input: { thread: { ...thread, turn: { ...turn, tries: 0 } }, now, bodies: [line] },
      });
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
  depends: { step, callNow, callOver, answerTries },
  run: ({ step, callNow, callOver, answerTries }, { input }): Step => {
    const { question, value, thread, now, line } = input;
    switch (question.about) {
      case "agent":
        return step.run({ input: { thread, now, bodies: [line] } });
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

/** Ends the turn. The tasks behind it wait for "go on", or for a new task. */
export const stop = operation({
  label: "thread.stop",
  input: z.object({ ...given, input: z.custom<InputOf<"stop">>() }),
  depends: { step },
  run: ({ step }, { input: { thread, now } }): Step | Same => {
    const { turn, waiting } = thread;
    const paused = waiting.length > 0;
    if (!turn) {
      if (thread.paused === paused) return { kind: "same" };
      return step.run({ input: { thread: { ...thread, paused }, now } });
    }

    const text = turn.effect
      ? `"${turn.effect.name} ${turn.effect.input}" was on its way. Look if it happened.`
      : "";
    return step.run({
      input: {
        thread: { ...thread, turn: undefined, question: undefined, notBefore: undefined, paused },
        now,
        bodies: [{ kind: "close", task: turn.task.id, end: "stopped", text }],
      },
    });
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
