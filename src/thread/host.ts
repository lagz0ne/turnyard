import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { wantShare } from "./family";
import { EFFECT, LEASE, RETRY, TRIES } from "./numbers";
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
  depends: { free, ask, step },
  run: ({ free, ask, step }, { input: { thread, now, why, again = 0, asks } }): Step => {
    const { turn } = thread;
    const rest = free.run({ input: { thread } });
    if (!turn) return step.run({ input: { thread: rest, now } });

    const tries = turn.tries + 1;
    const next = { ...rest, turn: { ...turn, tries } };
    const fault: Body = { kind: "fault", why, tries };
    if (asks || tries >= TRIES) {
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

/** The agent said that it is done, and the check fails. It goes on, and after too many times the thread
 * asks. */
const unproven = operation({
  label: "thread.unproven",
  input: z.object({
    thread: z.custom<Thread>(),
    turn: z.custom<NonNullable<Thread["turn"]>>(),
    now: z.number(),
    body: z.custom<Extract<Body, { kind: "checked" }>>(),
  }),
  depends: { step, free, ask },
  run: ({ step, free, ask }, { input: { thread, turn, now, body } }): Step => {
    const tries = turn.tries + 1;
    const next: Thread = {
      ...free.run({ input: { thread } }),
      turn: { ...turn, tries, check: "failed" },
    };
    if (tries < TRIES) return step.run({ input: { thread: next, now, bodies: [body] } });

    return ask.run({
      input: {
        thread: next,
        now,
        question: {
          about: "tries",
          ask: `The agent says that it is done, and its check still fails: ${body.run}`,
          choices: ["try again", "skip"],
        },
        before: body,
      },
    });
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
  depends: { step, free, checkOf, unproven },
  run: ({ step, free, checkOf, unproven }, { input: { thread, now, word } }): Step | No => {
    const { turn } = thread;
    const due = checkOf.run({ input: { thread } });
    if (!turn || !due) return { kind: "no", why: "This task has no check now." };

    const { when } = due;
    const { passed, run } = word;
    const body = { ...word, when };
    if (when === "before" && passed) {
      const text = `Nobody worked on it. Its check passes already, so it cannot show that the work is done: ${run}`;
      const close: Body = { kind: "close", task: turn.task.id, end: "skipped", text };
      const rest = { ...free.run({ input: { thread } }), turn: undefined };
      return step.run({ input: { thread: rest, now, bodies: [body, close] } });
    }
    if (when === "after" && !passed) return unproven.run({ input: { thread, turn, now, body } });

    const next: Thread = { ...thread, turn: { ...turn, check: passed ? "passed" : "failed" } };
    return step.run({ input: { thread: next, now, bodies: [body] } });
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
    const fresh = { to: undefined, session: undefined, unsaved: undefined };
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
  depends: { step, wantsHost, nextTask, goesTo, arrive, again },
  run: (deps, { input: { thread, now, input } }): Step | No => {
    const { step, wantsHost, nextTask, goesTo, arrive, again } = deps;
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
          ...taken,
          waiting: thread.waiting.filter((each) => each !== task),
          turn: { task, from: thread.last + there.bodies.length + 1, tries: 0 },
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
  depends: { step, free },
  run: ({ step, free }, { input: { thread, now, input } }): Step | Same => {
    if (thread.lease.n !== input.lease || thread.lease.host === undefined) return { kind: "same" };
    const { saved } = input;
    const files = saved ? { saved: saved.commit, unsaved: undefined } : {};
    const isNew = saved && saved.commit !== thread.saved;
    return step.run({
      input: {
        thread: { ...free.run({ input: { thread } }), ...files },
        now,
        bodies: isNew ? [{ kind: "saved", ...saved }] : [],
      },
    });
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
  }),
  depends: { step, ask, wantShare },
  run: ({ step, ask, wantShare }, { input: { thread, now, call, rule } }): Step | No => {
    const { turn } = thread;
    if (!turn || turn.effect) return { kind: "no", why: "One call at a time." };
    const { share } = call;
    if (share) return wantShare.run({ input: { thread, now, call, share, rule } });

    const id = `e${thread.last + 1}`;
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

/** The agent takes the words of a "now" task. Someone can have dropped it: then there are none. */
const took = operation({
  label: "thread.took",
  input: z.object({ thread: z.custom<Thread>(), now: z.number(), task: z.string() }),
  depends: { step },
  run: ({ step }, { input: { thread, now, task: id } }): Step => {
    const task = thread.waiting.find((each) => each.id === id && each.how === "now");
    return step.run({
      input: {
        thread: { ...thread, waiting: thread.waiting.filter((each) => each !== task) },
        now,
        bodies: task ? [{ kind: "task", task }] : [],
      },
    });
  },
});

type FileWord = Extract<Word, { kind: "saved" | "unsaved" | "joined" }>;

/** What happened to the files of the thread. */
const files = operation({
  label: "thread.files",
  input: z.object({ thread: z.custom<Thread>(), now: z.number(), word: z.custom<FileWord>() }),
  depends: { step },
  run: ({ step }, { input: { thread, now, word } }): Step => {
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
        const from = thread.turn?.task.from?.thread ?? "";
        return step.run({ input: { thread, now, bodies: [{ ...word, from }], tell: false } });
      }
    }
  },
});

/** The turn is done, when its check passed. A branch can start here, if the files are saved. */
const end = operation({
  label: "thread.end",
  input: z.object({
    thread: z.custom<Thread>(),
    now: z.number(),
    word: z.custom<Extract<Word, { kind: "end" }>>(),
  }),
  depends: { step, free, checkOf },
  run: ({ step, free, checkOf }, { input: { thread, now, word } }): Step | No => {
    if (checkOf.run({ input: { thread } }) && thread.turn?.check !== "passed") {
      return { kind: "no", why: "Its check did not pass." };
    }

    const { session, payer, saved: save, unsaved, turn } = thread;
    const mark = unsaved ? undefined : { session, point: word.point, payer, save };
    const task = turn?.task.id ?? "";
    return step.run({
      input: {
        thread: { ...free.run({ input: { thread } }), turn: undefined },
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

/** One word of the host that has the lease, with its effect. */
const word = operation({
  label: "thread.word",
  input: z.object({ ...given, input: z.custom<InputOf<"write">>() }),
  depends: { step, runs, free, ask, failed, want, took, files, checked, end },
  run: (deps, { input: { thread, now, input } }): Step | No => {
    const { step, runs, free, ask, failed, want, took, files, checked, end } = deps;
    const { word, rule, lease } = input;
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
      case "summary":
        return step.run({ input: { thread, now, bodies: [word], tell: false } });
      case "saved":
      case "unsaved":
      case "joined":
        return files.run({ input: { thread, now, word } });
      case "checked":
        return checked.run({ input: { thread, now, word } });
      case "took":
        return took.run({ input: { thread, now, task: word.task } });
      case "want":
        return want.run({ input: { thread, now, call: word.call, rule } });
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

/** Is a time over? A lease: the host is gone. A call: nobody knows if it happened. */
export const look = operation({
  label: "thread.look",
  input: z.object({ ...given, input: z.custom<InputOf<"look">>() }),
  depends: { failed, ask, step, free },
  run: ({ failed, ask, step, free }, { input: { thread, now } }): Step | Same => {
    const { lease, turn, question } = thread;
    if (lease.host !== undefined && lease.until <= now) {
      if (question) return step.run({ input: { thread: free.run({ input: { thread } }), now } });
      return failed.run({
        input: { thread, now, why: `The host "${lease.host}" did not answer any more.` },
      });
    }

    const effect = turn?.effect;
    if (!effect || question || effect.until > now) return { kind: "same" };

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
