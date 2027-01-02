import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { wantShare } from "./family";
import { EFFECT, LEASE, PUSHES, RETRY } from "./numbers";
import { closeOver, timeUp } from "./over";
import type {
  Body,
  Call,
  Decision,
  InputOf,
  Question,
  Rule,
  Step,
  Thread,
  Word,
  No,
  Same,
} from "./shapes";
import { checkOf, goesTo, homeOf, nextTask, step, wantsHost } from "./view";

// What a host and the server can say to a thread.

const given = { thread: z.custom<Thread>(), now: z.number() };

/** The thread is free: the agent does not work any more. */
const free = operation({
  label: "thread.free",
  input: z.object({ thread: z.custom<Thread>() }),
  run: (_, { input: { thread } }): Thread => ({
    ...thread,
    lease: { ...thread.lease, host: undefined, until: 0 },
  }),
});

type New<Q> = Q extends unknown ? Omit<Q, "id"> : never;

/** Opens a question. Its id comes from the number of its line. */
const ask = operation({
  label: "thread.ask",
  input: z.object({
    thread: z.custom<Thread>(),
    now: z.number(),
    question: z.custom<New<Question>>(),
    before: z.optional(z.custom<Body>()),
  }),
  depends: { step },
  run: ({ step }, { input: { thread, now, question, before } }): Step => {
    const bodies = before ? [before] : [];
    const open: Question = { ...question, id: `q${thread.last + bodies.length + 1}` };
    return step.run({
      input: {
        thread: { ...thread, question: open },
        now,
        bodies: [...bodies, { kind: "question", question: open }],
      },
    });
  },
});

/** So many tries failed that a person must decide. With no preset, the first one is too many. */
const tooOften = operation({
  label: "thread.tooOften",
  input: z.object({ thread: z.custom<Thread>(), tries: z.number() }),
  run: (_, { input: { thread, tries } }) => tries >= (thread.role?.maxTries ?? 1),
});

/** A try failed. The next one waits, and after too many the thread asks. */
const failed = operation({
  label: "thread.failed",
  input: z.object({
    thread: z.custom<Thread>(),
    now: z.number(),
    why: z.string(),
    again: z.optional(z.number()),
    asks: z.optional(z.boolean()),
  }),
  depends: { free, ask, step, tooOften },
  run: (deps, { input: { thread, now, why, again = 0, asks } }): Step => {
    const { free, ask, step, tooOften } = deps;
    const { turn } = thread;
    const rest = free.run({ input: { thread } });
    if (!turn) return step.run({ input: { thread: rest, now } });

    const tries = turn.tries + 1;
    const next = { ...rest, turn: { ...turn, tries } };
    const fault: Body = { kind: "fault", why, tries };
    if (asks || tooOften.run({ input: { thread, tries } })) {
      return ask.run({
        input: {
          thread: next,
          now,
          question: {
            about: "tries",
            ask: asks ? why : `It failed ${tries} times. ${why}`,
            choices: ["try again", "skip"],
          },
          before: fault,
        },
      });
    }

    const notBefore = now + Math.max(again, RETRY * 2 ** (tries - 1));
    return step.run({ input: { thread: { ...next, notBefore }, now, bodies: [fault] } });
  },
});

/** Its next run starts a fresh session, when this one is full. */
const renewed = operation({
  label: "thread.renewed",
  input: z.custom<Thread>(),
  run: (_, { input: thread }): Thread =>
    thread.full ? { ...thread, session: undefined, full: undefined } : thread,
});

/** The agent said that it is done, and it is not. It goes on, and after too many times the thread
 * asks. */
const unproven = operation({
  label: "thread.unproven",
  input: z.object({
    thread: z.custom<Thread>(),
    turn: z.custom<NonNullable<Thread["turn"]>>(),
    now: z.number(),
    body: z.custom<Extract<Body, { kind: "checked" | "changed" }>>(),
    /** What a person reads after too many times. */
    why: z.string(),
  }),
  depends: { step, free, ask, tooOften, renewed },
  run: (deps, { input: { thread, turn, now, body, why } }): Step => {
    const { step, free, ask, tooOften, renewed } = deps;
    const tries = turn.tries + 1;
    const next: Thread = {
      ...renewed.run({ input: free.run({ input: { thread } }) }),
      turn: { ...turn, tries, check: "failed" },
    };
    if (!tooOften.run({ input: { thread, tries } })) {
      return step.run({ input: { thread: next, now, bodies: [body] } });
    }

    return ask.run({
      input: {
        thread: next,
        now,
        question: {
          about: "tries",
          ask: why,
          choices: ["try again", "skip"],
        },
        before: body,
      },
    });
  },
});

/** The check ran before the work. When it passes already, nobody works on the task, if its role does not
 * permit that. It proves nothing about the work in each case. */
const checkedBefore = operation({
  label: "thread.checkedBefore",
  input: z.object({
    thread: z.custom<Thread>(),
    turn: z.custom<NonNullable<Thread["turn"]>>(),
    now: z.number(),
    body: z.custom<Extract<Body, { kind: "checked" }>>(),
  }),
  depends: { step, free },
  run: ({ step, free }, { input: { thread, turn, now, body } }) => {
    if (!body.passed || thread.role?.checkBefore === "any") {
      const next: Thread = { ...thread, turn: { ...turn, check: "failed" } };
      return step.run({ input: { thread: next, now, bodies: [body] } });
    }

    const text = `Nobody worked on it. Its check passes already, so it cannot show that the work is done: ${body.run}`;
    const close: Body = { kind: "close", task: turn.task.id, end: "skipped", text };
    const rest = { ...free.run({ input: { thread } }), turn: undefined };
    return step.run({ input: { thread: rest, now, bodies: [body, close] } });
  },
});

/** The check ran. Before the work it must fail: else it cannot show that somebody did the work. After
 * the work it must pass. */
const checked = operation({
  label: "thread.checked",
  input: z.object({
    thread: z.custom<Thread>(),
    now: z.number(),
    word: z.custom<Extract<Word, { kind: "checked" }>>(),
  }),
  depends: { step, checkedBefore, checkOf, unproven },
  run: (deps, { input: { thread, now, word } }): Step | No => {
    const { step, checkedBefore, checkOf, unproven } = deps;
    const { turn } = thread;
    const due = checkOf.run({ input: { thread } });
    if (!turn || !due) return { kind: "no", why: "This task has no check now." };

    const body = { ...word, when: due.when };
    if (due.when === "before") return checkedBefore.run({ input: { thread, turn, now, body } });
    if (!word.passed) {
      const why = `The agent says that it is done, and its check still fails: ${word.run}`;
      return unproven.run({ input: { thread, turn, now, body, why } });
    }

    const next: Thread = { ...thread, turn: { ...turn, check: "passed" } };
    return step.run({ input: { thread: next, now, bodies: [body] } });
  },
});

/** Its role may not change files, and it did. So its result does not count, and it goes on. */
const changed = operation({
  label: "thread.changed",
  input: z.object({ thread: z.custom<Thread>(), now: z.number(), files: z.array(z.string()) }),
  depends: { unproven },
  run: ({ unproven }, { input: { thread, now, files } }): Step | No => {
    const { turn, role } = thread;
    if (!turn || role?.files !== "read" || !files.length) {
      return { kind: "no", why: "It may have these files." };
    }

    const body: Body = { kind: "changed", files, base: thread.base ?? "", tries: turn.tries + 1 };
    const why = `The role "${role.name}" may not change files, and it did: ${files.join(", ")}`;
    return unproven.run({ input: { thread, turn, now, body, why } });
  },
});

/** The thread at the machine of its next run. After a move it starts there from its last save, and
 * with a new session: the files and the old session of its agent are on the other machine. */
const arrive = operation({
  label: "thread.arrive",
  input: z.object({ thread: z.custom<Thread>(), host: z.string() }),
  depends: { homeOf },
  run: (
    { homeOf },
    { input: { thread, host } },
  ): { readonly thread: Thread; readonly bodies: readonly Body[] } => {
    const { to, saved, unsaved = false, moved } = thread;
    const from = homeOf.run({ input: { thread } });
    if (to === undefined || from === undefined) {
      return { thread: { ...thread, home: host }, bodies: [] };
    }

    const next = { n: (moved?.n ?? 0) + 1, save: saved };
    const fresh = { to: undefined, session: undefined, full: undefined, unsaved: undefined };
    return {
      thread: { ...thread, ...fresh, home: host, moved: next },
      bodies: [{ kind: "moved", from, to, lost: unsaved }],
    };
  },
});

/** An agent can change the files again. So what the check said before does not count any more. */
const again = operation({
  label: "thread.again",
  input: z.custom<Thread>(),
  run: (_, { input: thread }): Thread => {
    const { turn } = thread;
    return turn?.check ? { ...thread, turn: { ...turn, check: "failed" } } : thread;
  },
});

/** Lends the thread to a host, and starts the next turn when none is open. */
export const take = operation({
  label: "thread.take",
  input: z.object({ ...given, input: z.custom<InputOf<"take">>() }),
  depends: { step, wantsHost, nextTask, goesTo, arrive, again, renewed },
  run: (deps, { input: { thread, now, input } }): Step | No => {
    const { step, wantsHost, nextTask, goesTo, arrive, again, renewed } = deps;
    const { host, above = 0 } = input;
    const place = goesTo.run({ input: { thread } }) ?? host;
    if (place !== host) return { kind: "no", why: `Its place is ${place}.` };
    if (!wantsHost.run({ input: { thread, now } })) {
      return { kind: "no", why: "It does not want a host now." };
    }

    const there = arrive.run({ input: { thread: again.run({ input: thread }), host } });
    const n = Math.max(thread.lease.n + 1, above);
    const lease = { n, host, until: now + LEASE, wrote: 0 };
    const taken = { ...there.thread, lease, notBefore: undefined };
    const task = thread.turn ? undefined : nextTask.run({ input: { thread, now } });
    if (!task) return step.run({ input: { thread: taken, now, bodies: there.bodies } });

    return step.run({
      input: {
        thread: {
          ...renewed.run({ input: taken }),
          waiting: thread.waiting.filter((each) => each !== task),
          turn: {
            task,
            from: thread.last + there.bodies.length + 1,
            tries: 0,
          },
        },
        now,
        bodies: [...there.bodies, { kind: "task", task }],
      },
    });
  },
});

/** Whether this lease may still work. */
export const mayWork = operation({
  label: "thread.mayWork",
  input: z.object({ thread: z.custom<Thread>(), now: z.number(), lease: z.number() }),
  run: (_, { input: { thread, now, lease } }) =>
    thread.lease.n === lease &&
    thread.lease.host !== undefined &&
    thread.lease.until > now &&
    thread.turn !== undefined &&
    !thread.turn.over &&
    thread.question === undefined,
});

const stopNow = { kind: "no", why: "Stop the agent. The thread is not yours any more." } as const;

export const beat = operation({
  label: "thread.beat",
  input: z.object({ ...given, input: z.custom<InputOf<"beat">>() }),
  depends: { step, mayWork },
  run: ({ step, mayWork }, { input: { thread, now, input } }): Step | No => {
    if (!mayWork.run({ input: { thread, now, lease: input.lease } })) return stopNow;
    const lease = { ...thread.lease, until: now + LEASE };
    return step.run({ input: { thread: { ...thread, lease }, now, tell: false } });
  },
});

/** The host stopped its agent, and gives the thread back. */
export const stopped = operation({
  label: "thread.stopped",
  input: z.object({ ...given, input: z.custom<InputOf<"stopped">>() }),
  depends: { step, free, closeOver },
  run: ({ step, free, closeOver }, { input: { thread, now, input } }): Step | Same => {
    if (thread.lease.n !== input.lease || thread.lease.host === undefined) return { kind: "same" };

    const { saved } = input;
    const files = saved ? { saved: saved.commit, unsaved: undefined } : {};
    const isNew = saved && saved.commit !== thread.saved;

    const next: Parameters<typeof step.run>[0]["input"] = {
      thread: { ...free.run({ input: { thread } }), ...files },
      now,
      bodies: isNew ? [{ kind: "saved", ...saved }] : [],
    };

    return thread.turn?.over ? closeOver.run({ input: next }) : step.run({ input: next });
  },
});

/** Its preset does not permit this call. */
const lacksPush = operation({
  label: "thread.lacksPush",
  input: z.object({ thread: z.custom<Thread>(), name: z.string() }),
  run: (_, { input: { thread, name } }) => {
    if (!PUSHES.includes(name) || thread.role?.tools.includes("push")) return undefined;

    const no = 'Your preset does not give you "push".';

    const { team } = thread.role ?? {};
    if (!team) return no;

    const can = Object.entries(team).filter(([, role]) => role.push);
    if (!can.length) return `${no} No role of it may push. Say in your result what is not pushed.`;

    const names = can.map(([role]) => `"${role}"`).join(" and ");
    return `${no} Only ${names} may push. Give the push to that role when you can. If you cannot, say in your result what is not pushed.`;
  },
});

/** The agent wants a call to the outside: do it, ask first, or refuse. */
const want = operation({
  label: "thread.want",
  input: z.object({
    thread: z.custom<Thread>(),
    now: z.number(),
    call: z.custom<Extract<Word, { kind: "want" }>["call"]>(),
    rule: z.custom<Rule>(),
    wrong: z.optional(z.string()),
  }),
  depends: { step, ask, wantShare, lacksPush },
  run: (deps, { input: { thread, now, call, rule, wrong } }): Step | No => {
    const { step, ask, wantShare, lacksPush } = deps;
    const { turn } = thread;
    if (!turn || turn.effect) return { kind: "no", why: "One call at a time." };

    const id = `e${thread.last + 1}`;
    const why = lacksPush.run({ input: { thread, name: call.name } }) ?? wrong;
    if (why !== undefined) {
      const body: Body = { kind: "outcome", effect: id, end: "refused", text: why };
      return step.run({ input: { thread, now, bodies: [body] } });
    }
    const { share } = call;
    if (share) return wantShare.run({ input: { thread, now, call, share } });

    switch (rule) {
      case "ask":
        return ask.run({
          // The agent still waits for its tool. So the host keeps the thread until it says "stopped".
          input: {
            thread,
            now,
            question: {
              about: "may",
              ask: [`May it "${call.name} ${call.input}"?`, call.note].filter(Boolean).join(" "),
              choices: ["yes", "no"],
              call,
            },
          },
        });
      case "no":
        return step.run({
          input: {
            thread,
            now,
            bodies: [
              { kind: "outcome", effect: id, end: "refused", text: `Your rule for ${call.name}.` },
            ],
          },
        });
      case "yes": {
        const effect = { ...call, id, until: now + EFFECT };
        return step.run({
          input: {
            thread: { ...thread, turn: { ...turn, effect } },
            now,
            bodies: [{ kind: "wanted", effect: id, ...call }],
            act: effect,
          },
        });
      }
    }
  },
});

/** The work of another thread whose words came into this turn. It ends with the turn, and its giver gets
 * the same result. Words into a task that the giver gave before are no work of their own. */
const into = operation({
  label: "thread.into",
  input: z.object({ thread: z.custom<Thread>(), task: z.string() }),
  run: (_, { input: { thread, task } }): Thread => {
    const { orders, turn } = thread;
    return {
      ...thread,
      orders: orders?.map((order) => {
        if (order.task !== task || order.end) return order;
        return order.steers
          ? { ...order, end: { how: "taken", text: "" } }
          : { ...order, into: turn?.task.id };
      }),
    };
  },
});

/** The agent takes the words of an immediate task. Someone can have dropped it: then there are none. */
const took = operation({
  label: "thread.took",
  input: z.object({ thread: z.custom<Thread>(), now: z.number(), task: z.string() }),
  depends: { step, into },
  run: ({ step, into }, { input: { thread, now, task: id } }): Step => {
    const task = thread.waiting.find((each) => each.id === id && each.how === "now");
    const waiting = thread.waiting.filter((each) => each !== task);
    return step.run({
      input: {
        thread: { ...into.run({ input: { thread, task: task?.id ?? "" } }), waiting },
        now,
        bodies: task ? [{ kind: "task", task }] : [],
      },
    });
  },
});

/** The files of another thread came in. Only a role that may not change files keeps that. */
const came = operation({
  label: "thread.came",
  input: z.object({ thread: z.custom<Thread>(), save: z.string() }),
  run: (_, { input: { thread, save } }): Thread =>
    thread.role?.files === "read" && save
      ? { ...thread, takes: [...new Set([...(thread.takes ?? []), save])] }
      : thread,
});

type FileWord = Extract<Word, { kind: "saved" | "unsaved" | "joined" | "base" | "takes" }>;

/** What happened to the files of the thread. */
const files = operation({
  label: "thread.files",
  input: z.object({ thread: z.custom<Thread>(), now: z.number(), word: z.custom<FileWord>() }),
  depends: { step, came },
  run: ({ step, came }, { input: { thread, now, word } }): Step => {
    switch (word.kind) {
      case "saved": {
        const next = { ...thread, saved: word.commit, unsaved: undefined };
        return step.run({ input: { thread: next, now, bodies: [word], tell: false } });
      }
      case "unsaved": {
        const next = { ...thread, unsaved: true };
        return step.run({ input: { thread: next, now, bodies: [word], tell: false } });
      }
      case "joined": {
        const { thread: from, save } = thread.turn?.task.from ?? { thread: "", save: "" };
        const next = came.run({ input: { thread, save } });
        return step.run({ input: { thread: next, now, bodies: [{ ...word, from }], tell: false } });
      }
      case "base": {
        const { save: base } = word;
        return step.run({ input: { thread: { ...thread, base }, now, tell: false } });
      }
      case "takes": {
        const next = came.run({ input: { thread, save: word.save } });
        return step.run({ input: { thread: next, now, bodies: [word], tell: false } });
      }
    }
  },
});

/** The thread after a turn. */
const turned = operation({
  label: "thread.turned",
  input: z.object({ thread: z.custom<Thread>() }),
  depends: { free },
  run: ({ free }, { input: { thread } }): Thread => ({
    ...free.run({ input: { thread } }),
    turn: undefined,
    // None of its own changes is in this save.
    base: thread.role?.files === "read" ? thread.saved : undefined,
    takes: undefined,
  }),
});

const fullIn = { thread: z.custom<Thread>(), now: z.number() };

/** Its session has more tokens than its preset permits. The thread says so once for each session. */
const filled = operation({
  label: "thread.filled",
  input: z.object({ ...fullIn, size: z.number() }),
  depends: { step },
  run: ({ step }, { input: { thread, now, size } }): Step => {
    const most = thread.role?.maxContext;
    if (thread.full || typeof most !== "number" || size < most) {
      return step.run({ input: { thread, now, tell: false } });
    }
    return step.run({
      input: {
        thread: { ...thread, full: true },
        now,
        bodies: [{ kind: "full", size, most }],
        tell: false,
      },
    });
  },
});

/** Its program made a summary by itself. Nobody knows what it forgot, so the next turn starts a fresh
 * session, if its preset says when. */
const shortened = operation({
  label: "thread.shortened",
  input: z.object({ ...fullIn, body: z.custom<Extract<Body, { kind: "summary" }>>() }),
  depends: { step },
  run: ({ step }, { input: { thread, now, body } }): Step => {
    const full = typeof thread.role?.maxContext === "number" || thread.full;
    return step.run({ input: { thread: { ...thread, full }, now, bodies: [body], tell: false } });
  },
});

/** The task is not done, and a fresh session goes on with it. Only a full one can say that. */
const handOff = operation({
  label: "thread.handOff",
  input: z.object({ ...fullIn, body: z.custom<Extract<Body, { kind: "handoff" }>>() }),
  depends: { step },
  run: ({ step }, { input: { thread, now, body } }): Step | No => {
    const { turn, full } = thread;
    if (!turn || !full) return { kind: "no", why: "Its session is not full." };
    return step.run({
      input: {
        thread: { ...thread, turn: { ...turn, handoff: true } },
        now,
        bodies: [body],
        tell: false,
      },
    });
  },
});

/** The session ended its turn, and the turn of the thread goes on with a fresh one. After too many of
 * them the thread asks, so a task cannot go round for ever. */
const goesOn = operation({
  label: "thread.goesOn",
  input: z.object({
    ...fullIn,
    turn: z.custom<NonNullable<Thread["turn"]>>(),
    text: z.string(),
  }),
  depends: { step, free, renewed, ask },
  run: ({ step, free, renewed, ask }, { input: { thread, now, turn, text } }): Step => {
    const { handoffs = 0 } = turn;
    const rest = renewed.run({ input: free.run({ input: { thread } }) });
    const next = { ...rest, turn: { ...turn, handoff: undefined, handoffs: handoffs + 1 } };
    const before: Body | undefined = text ? { kind: "text", text } : undefined;
    if (handoffs < (thread.role?.handoff?.maxTotal ?? Infinity)) {
      return step.run({ input: { thread: next, now, bodies: before ? [before] : [] } });
    }

    return ask.run({
      input: {
        thread: next,
        now,
        question: {
          about: "tries",
          ask: `${handoffs} fresh sessions went on with this task, and it is not done.`,
          choices: ["try again", "skip"],
        },
        before,
      },
    });
  },
});

/** Where a branch can start, if the files are saved. One with a full session would be full too. */
const markOf = operation({
  label: "thread.markOf",
  input: z.object({ thread: z.custom<Thread>(), point: z.optional(z.string()) }),
  run: (_, { input: { thread, point } }) => {
    const { session, payer, saved: save, unsaved, full } = thread;
    if (unsaved) return undefined;
    return full ? { payer, save } : { session, point, payer, save };
  },
});

/** The turn is done, when its check passed. */
const end = operation({
  label: "thread.end",
  input: z.object({
    thread: z.custom<Thread>(),
    now: z.number(),
    word: z.custom<Extract<Word, { kind: "end" }>>(),
  }),
  depends: { step, turned, checkOf, goesOn, markOf },
  run: (deps, { input: { thread, now, word } }): Step | No => {
    const { step, turned, checkOf, goesOn, markOf } = deps;
    const { turn } = thread;
    if (turn?.handoff) return goesOn.run({ input: { thread, now, turn, text: word.text } });
    if (checkOf.run({ input: { thread } }) && turn?.check !== "passed") {
      return { kind: "no", why: "Its check did not pass." };
    }

    const mark = markOf.run({ input: { thread, point: word.point } });
    const task = turn?.task.id ?? "";
    return step.run({
      input: {
        thread: turned.run({ input: { thread } }),
        now,
        bodies: [{ kind: "close", task, end: "done", text: word.text, mark }],
      },
    });
  },
});

/** What runs now, and who pays. That a backup pays is said once, not for each run. */
const runs = operation({
  label: "thread.runs",
  input: z.object({
    thread: z.custom<Thread>(),
    now: z.number(),
    lease: z.number(),
    word: z.custom<Extract<Word, { kind: "run" }>>(),
  }),
  depends: { step },
  run: ({ step }, { input: { thread, now, lease, word } }): Step => {
    const { account } = word;
    const { host = "" } = thread.lease;
    const instead = account === thread.payer ? undefined : word.instead;
    return step.run({
      input: {
        thread: { ...thread, payer: account },
        now,
        bodies: [{ ...word, instead, lease, host }],
      },
    });
  },
});

type SessionWord = Extract<Word, { kind: "full" | "summary" | "handoff" }>;

/** How its session is doing. */
const sessions = operation({
  label: "thread.sessions",
  input: z.object({ ...fullIn, word: z.custom<SessionWord>() }),
  depends: { filled, shortened, handOff },
  run: (deps, { input: { thread, now, word } }): Step | No => {
    switch (word.kind) {
      case "full":
        return deps.filled.run({ input: { thread, now, size: word.size } });
      case "summary":
        return deps.shortened.run({ input: { thread, now, body: word } });
      case "handoff":
        return deps.handOff.run({ input: { thread, now, body: word } });
    }
  },
});

/** One word of the host that has the lease, with its effect. */
const word = operation({
  label: "thread.word",
  input: z.object({ ...given, input: z.custom<InputOf<"write">>() }),
  depends: {
    step,
    runs,
    free,
    ask,
    failed,
    want,
    took,
    files,
    checked,
    changed,
    sessions,
    end,
  },
  run: (deps, { input: { thread, now, input } }): Step | No => {
    const { step, runs, free, ask, failed, want, took, files, checked, changed, end } = deps;
    const { word, rule, wrong, lease } = input;
    switch (word.kind) {
      case "run":
        return runs.run({ input: { thread, now, lease, word } });
      case "session":
        return step.run({
          input: { thread: { ...thread, session: word.session }, now, bodies: [word], tell: false },
        });
      case "text":
      case "did":
      case "work":
      case "used":
      case "lacks":
        return step.run({ input: { thread, now, bodies: [word], tell: false } });
      case "full":
      case "summary":
      case "handoff":
        return deps.sessions.run({ input: { thread, now, word } });
      case "saved":
      case "unsaved":
      case "joined":
      case "base":
      case "takes":
        return files.run({ input: { thread, now, word } });
      case "changed":
        return changed.run({ input: { thread, now, files: word.files } });
      case "checked":
        return checked.run({ input: { thread, now, word } });
      case "took":
        return took.run({ input: { thread, now, task: word.task } });
      case "want":
        return want.run({ input: { thread, now, call: word.call, rule, wrong } });
      case "ask":
        return ask.run({
          input: {
            thread: free.run({ input: { thread } }),
            now,
            question: { about: "agent", ask: word.ask, choices: word.choices },
          },
        });
      case "fault":
        return failed.run({ input: { thread, now, ...word } });
      case "end":
        return end.run({ input: { thread, now, word } });
    }
  },
});

/** A word counts once, in order, and only from the host that has the thread. */
export const write = operation({
  label: "thread.write",
  input: z.object({ ...given, input: z.custom<InputOf<"write">>() }),
  depends: { mayWork, word },
  run: ({ mayWork, word }, { input: { thread, now, input } }): Decision => {
    const { lease } = thread;
    if (lease.n === input.lease && input.n <= lease.wrote) return { kind: "same" };
    if (!mayWork.run({ input: { thread, now, lease: input.lease } })) return stopNow;
    if (input.n > lease.wrote + 1) return { kind: "no", why: "One before it is missing." };

    return word.run({
      input: { thread: { ...thread, lease: { ...lease, wrote: input.n } }, now, input },
    });
  },
});

/** What a call to the outside gave. It can come late: then someone answered already. */
export const outcome = operation({
  label: "thread.outcome",
  input: z.object({ ...given, input: z.custom<InputOf<"outcome">>() }),
  depends: { step },
  run: ({ step }, { input: { thread, now, input } }): Step | Same => {
    const { turn, question } = thread;
    if (!turn || turn.effect?.id !== input.effect) return { kind: "same" };

    return step.run({
      input: {
        thread: {
          ...thread,
          turn: { ...turn, effect: undefined },
          question: question?.about === "happened" ? undefined : question,
        },
        now,
        bodies: [{ ...input, kind: "outcome" }],
      },
    });
  },
});

/** A call went out, and no answer came in time. Only the person can say if it happened. */
const unheard = operation({
  label: "thread.unheard",
  input: z.object(given),
  depends: { ask },
  run: ({ ask }, { input: { thread, now } }): Step | Same => {
    const effect = thread.turn?.effect;
    if (!effect || thread.question || effect.until > now) return { kind: "same" };

    const { name, input, note, data } = effect;
    return ask.run({
      input: {
        thread,
        now,
        question: {
          about: "happened",
          ask: `Nobody knows if "${name} ${input}" happened. Did it?`,
          choices: ["it happened", "run it again", "skip it"],
          call: { name, input, note, data },
          effect: effect.id,
        },
      },
    });
  },
});

/** The host is gone. A thread that waits for the person goes on without it. */
const abandoned = operation({
  label: "thread.abandoned",
  input: z.object(given),
  depends: { failed, step, free },
  run: ({ failed, step, free }, { input: { thread, now } }) =>
    thread.question
      ? step.run({ input: { thread: free.run({ input: { thread } }), now } })
      : failed.run({
          input: { thread, now, why: `The host "${thread.lease.host}" did not answer any more.` },
        }),
});

/** Is a time over? A lease: the host is gone. A call: nobody knows if it happened. Work: it took too long. */
export const look = operation({
  label: "thread.look",
  input: z.object({ ...given, input: z.custom<InputOf<"look">>() }),
  depends: { abandoned, unheard, free, timeUp, closeOver },
  run: (deps, { input: { thread, now } }): Step | Same => {
    const { abandoned, unheard, free, timeUp, closeOver } = deps;
    const { lease, turn } = thread;
    const isHeld = lease.host !== undefined && lease.until > now;
    if (turn?.over) {
      // Its host stops the agent, or it is gone.
      if (isHeld) return { kind: "same" };
      return closeOver.run({ input: { thread: free.run({ input: { thread } }), now } });
    }

    const over = timeUp.run({ input: { thread, now } });
    if (over) return over;
    if (isHeld || lease.host === undefined) return unheard.run({ input: { thread, now } });
    return abandoned.run({ input: { thread, now } });
  },
});

const nameOf = operation({
  label: "thread.nameOf",
  input: z.custom<Call>(),
  run: (_, { input: { name, input } }) => `"${name} ${input}"`,
});

/** After a restore no machine has the thread: a lease that the backup knows is over. Each of these calls
 * went out after the backup, and maybe it happened. The thread writes them down, and asks for the newest
 * one. A question from before the backup is not the one to answer now. */
export const lost = operation({
  label: "thread.lost",
  input: z.object({ ...given, input: z.custom<InputOf<"lost">>() }),
  depends: { step, free, nameOf },
  run: ({ step, free, nameOf }, { input: { thread, now, input } }): Step | Same => {
    const { calls } = input;
    const call = calls.at(-1);
    const rest = free.run({ input: { thread } });
    if (!call) {
      return thread.lease.host === undefined
        ? { kind: "same" }
        : step.run({ input: { thread: rest, now } });
    }

    const first = thread.last + 1;
    const wanted = calls.map((one, i): Body => ({
      ...one,
      kind: "wanted",
      effect: `e${first + i}`,
    }));
    const effect = `e${first + calls.length - 1}`;
    const { turn } = thread;
    const older = calls.slice(0, -1).map((input) => nameOf.run({ input }));
    const also = older.length ? ` Before it came ${older.join(", ")}. Look at these too.` : "";
    const question: Question = {
      about: "happened",
      id: `q${first + calls.length}`,
      ask: `This thread is from a backup. After that backup, ${nameOf.run({ input: call })} went out. Did it happen?${also}`,
      // Only an agent at work can wait for a call.
      choices: turn
        ? ["it happened", "run it again", "skip it"]
        : ["it happened", "it did not happen"],
      call,
      effect,
    };
    return step.run({
      input: {
        thread: {
          ...rest,
          turn: turn && { ...turn, effect: undefined },
          question,
        },
        now,
        bodies: [...wanted, { kind: "question", question }],
      },
    });
  },
});
