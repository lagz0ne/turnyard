import { operation, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import { prefaceOf, toldIn } from "@/agents/words";
import { countSlot } from "@/numbers/shape";
import type { Grown } from "@/thread/hint";
import { WHOLE } from "@/thread/numbers";
import type { Body, Call, Joined, Line, Saved, Task, Thread } from "@/thread/shapes";
import { checkOf } from "@/thread/view";

import { agentSlot, type Heard, type Said, type Skills, type Talk } from "./agent";
import { type Lease, openLease } from "./lease";
import { beforeOf } from "./note";
import { linesAfter } from "./past";
import { recallSlot } from "./tools";
import type { Hears, Told } from "./wishes";

// One run: one start of an agent, for one turn of a thread.

export const growSlot = tag<Operation.Handle<Promise<void>, { all: Grown[] }>>({
  label: "host.grow",
});

/** Saves the files of a thread. `also` is a save whose work is in them now. None: nothing new. */
export const saveSlot = tag<
  Operation.Handle<Promise<Saved | undefined>, { thread: Thread; also?: string | undefined }>
>({ label: "host.save" });

/** Saves the files of a thread before its agent starts for the first time: its role may not change them. */
export const firstSlot = tag<Operation.Handle<Promise<Saved | undefined>, { thread: Thread }>>({
  label: "host.first",
});

/** The files of the skills that the folder of a thread has now. */
export const skillsSlot = tag<Operation.Handle<Promise<readonly string[]>, { thread: Thread }>>({
  label: "host.skills",
});

/** The files that a thread changed itself since this save: no thread that it took them from has them so. */
export const ownSlot = tag<
  Operation.Handle<
    Promise<readonly string[]>,
    { thread: Thread; base: string; takes: readonly string[] }
  >
>({ label: "host.own" });

/** What the preset of a thread says to its agent. */
export const wordsSlot = tag<Operation.Handle<Promise<string>, { thread: string }>>({
  label: "host.words",
});

/** Brings the files of a save into the folder of a thread: all of them, or none. */
export const bringSlot = tag<Operation.Handle<Promise<Joined>, { thread: Thread; from: string }>>({
  label: "host.bring",
});

/** Runs a command in the folder of a thread, in a container of its own, when no agent works there. */
export const checkSlot = tag<
  Operation.Handle<
    Promise<{ readonly passed: boolean; readonly text: string }>,
    { thread: Thread; run: string; until: AbortSignal }
  >
>({ label: "host.check" });

/** Puts the files that a person added where the agent can read them. */
export const giveSlot = tag<Operation.Handle<Promise<void>, { thread: Thread; task: Task }>>({
  label: "host.give",
});

/** From now on, this run hears what its container wants. It answers a stop. */
export const listenSlot = tag<Operation.Handle<() => void, { thread: string; hears: Hears }>>({
  label: "host.listen",
});

/** The skills that its agent is told about. Its preset can name one that is not there: the thread says so,
 * once. */
const skillsFor = operation({
  label: "run.skillsFor",
  input: z.object({ lease: z.custom<Lease>(), lines: z.custom<readonly Line[]>() }),
  depends: { look: skillsSlot.required },
  run: async ({ look }, { input: { lease, lines } }): Promise<Skills> => {
    const thread = lease.thread();
    const names = thread.role?.skills;
    if (!names || names.includes("any")) return { off: [] };

    const all = (await look.run({ input: { thread } })).map((file) => ({
      file,
      name: file.split("/").at(-2) ?? "",
    }));
    const lost = names.filter((name) => !all.some((one) => one.name === name));
    const isNew = thread.session === undefined && !lines.some(({ body }) => body.kind === "lacks");
    if (lost.length && isNew) await lease.say({ kind: "lacks", skills: lost });
    return { names, off: all.filter(({ name }) => !names.includes(name)).map(({ file }) => file) };
  },
});

/** What a session read before its first step, in characters. */
type Start = {
  /** It knew nothing before. */
  fresh: boolean;
  /** It said how long it is. */
  sized: boolean;
  readonly read: Map<string, number>;
};

/** Starts the agent that the thread wants. */
const startAgent = operation({
  label: "run.startAgent",
  input: z.object({ lease: z.custom<Lease>() }),
  depends: {
    agents: agentSlot.all,
    linesAfter,
    prefaceOf,
    beforeOf,
    words: wordsSlot.required,
    recall: recallSlot.required,
    skillsFor,
  },
  run: async (deps, { input: { lease } }): Promise<{ talk: Talk; start: Start }> => {
    const { agents, linesAfter, prefaceOf, beforeOf, words, recall, skillsFor } = deps;
    const { over: until } = lease;
    const thread = lease.thread();
    const after = (thread.turn?.from ?? 1) - 1;
    const all = await linesAfter.run({ input: { thread: thread.id, after } });
    // A fresh one in the same turn has room.
    const lines = thread.full ? all : all.filter(({ body }) => body.kind !== "full");
    const instructions = await words.run({ input: { thread: thread.id } });

    const tasks = lines.flatMap(({ body }) => (body.kind === "task" ? [body.task.text] : []));
    const read = new Map([
      ["its instructions", instructions.length],
      ["its task", tasks.join("").length],
    ]);
    const start: Start = { fresh: false, sized: false, read };

    const past = async () => {
      const ask = { kind: "start" } as const;
      const { text: memory } = await recall.run({ input: { thread: thread.id, ask } });
      const note = await beforeOf.run({ input: { thread } });

      start.fresh = true;
      read.set("the memory", memory.length).set("the note of this thread", note.length);

      return prefaceOf.run({ input: { past: note, memory } });
    };
    const skills = () => skillsFor.run({ input: { lease, lines } });
    for (const agent of agents) {
      const talk = agent.run({ input: { thread, lines, past, instructions, skills, until } });
      if (talk) return { talk, start };
    }
    throw new Error(`This host has no agent "${thread.agent}".`);
  },
});

/** Gives the agent what came since its last word: "now" tasks, and the outcome of its call. */
const hear = operation({
  label: "run.hear",
  input: z.object({ lease: z.custom<Lease>(), after: z.number() }),
  depends: { linesAfter, toldIn, give: giveSlot.required },
  run: async ({ linesAfter, toldIn, give }, { input: { lease, after } }) => {
    await lease.when((thread) => !thread.turn?.effect);
    for (const task of lease.thread().waiting) {
      if (task.how !== "now") continue;
      await give.run({ input: { thread: lease.thread(), task } });
      await lease.say({ kind: "took", task: task.id });
    }

    const heard: Heard = { words: [] };
    const { id, last } = lease.thread();
    if (last <= after) return { heard, after };

    const lines = await linesAfter.run({ input: { thread: id, after } });
    const words = toldIn.run({ input: { lines } });
    const outcome = lines.map(({ body }) => body).findLast((body) => body.kind === "outcome");
    return { heard: { words, outcome }, after: lines.at(-1)?.n ?? after };
  },
});

type Last = Extract<Said, { kind: "ask" | "fault" | "end" }>;

type Broken = { readonly status: string; readonly error?: unknown; readonly reason?: unknown };

type Passed = Exclude<Said, Last | { kind: "grow" | "now" | "used" | "context" }>;

/** What a person reads when something broke. */
const whyOf = operation({
  label: "run.whyOf",
  input: z.object({ got: z.custom<Broken>() }),
  run: (_, { input: { got } }) => {
    const error = got.error ?? got.reason;
    return error instanceof Error ? error.message : "It failed.";
  },
});

/** A save, with three tries. */
const trySave = operation({
  label: "run.trySave",
  input: z.object({ thread: z.custom<Thread>(), done: z.boolean() }),
  depends: { save: saveSlot.required, count: countSlot.required },
  run: async ({ save, count }, { input: { thread, done }, clock }) => {
    // A task that brought work in is done: from now on both threads have it.
    const also = done ? thread.turn?.task.from?.save : undefined;
    for (let left = 2; ; left -= 1) {
      const began = clock.currentTimeMillis();
      const got = await save.settle({ input: { thread, also } });
      if (got.status === "success") {
        count.run({ input: { name: "save", value: clock.currentTimeMillis() - began } });
        return got.value;
      }
      if (left === 0) throw got.status === "failed" ? got.error : got.reason;

      await clock.sleep(1000);
    }
  },
});

/** The threads that it starts get its files as they are now. None: they are not saved. */
const saveNow = operation({
  label: "run.saveNow",
  input: z.object({ lease: z.custom<Lease>() }),
  depends: { trySave, whyOf },
  run: async ({ trySave, whyOf }, { input: { lease } }): Promise<Told> => {
    const got = await trySave.settle({ input: { thread: lease.thread(), done: false } });
    if (got.status !== "success") {
      return { end: "failed", text: `Nothing started. ${whyOf.run({ input: { got } })}` };
    }
    if (got.value) await lease.say({ kind: "saved", ...got.value });
    return undefined;
  },
});

/** What the agent did goes into its thread. */
const passOn = operation({
  label: "run.passOn",
  input: z.object({ lease: z.custom<Lease>(), said: z.custom<Passed>(), trace: z.string() }),
  depends: { saveNow },
  run: async ({ saveNow }, { input: { lease, said, trace } }) => {
    if (said.kind === "run") return lease.say({ ...said, trace });
    if (said.kind === "want" && said.call.share) {
      const fault = await saveNow.run({ input: { lease } });
      if (fault) throw new Error(fault.text);
    }
    return lease.say(said);
  },
});

/** Since when it talks with the agent, if that said no word yet, and if its program is there. Then the
 * text that grows now, and when the pages got all of it. */
type Talked = {
  readonly began: number;
  silent: boolean;
  hears: boolean;
  text: string;
  told: number;
  readonly start: Start;
};

/** Counts the first word of a run, and its tokens. */
const countSaid = operation({
  label: "run.countSaid",
  input: z.object({ said: z.custom<Said>(), talked: z.custom<Talked>() }),
  depends: { count: countSlot.required },
  run: ({ count }, { input: { said, talked }, clock }) => {
    if (said.kind === "used") {
      const { fresh, written, cached, out } = said;
      count.run({ input: { name: "read", value: fresh + written + cached } });
      count.run({ input: { name: "cached", value: cached } });
      count.run({ input: { name: "wrote", value: out } });
    }
    if (!talked.silent || !["grow", "text", "end"].includes(said.kind)) return;

    talked.silent = false;
    count.run({ input: { name: "first", value: clock.currentTimeMillis() - talked.began } });
  },
});

/** Text grows, or the agent does something else. */
const passGrown = operation({
  label: "run.passGrown",
  input: z.object({
    thread: z.string(),
    said: z.custom<Extract<Said, { kind: "grow" | "now" }>>(),
    talked: z.custom<Talked>(),
  }),
  depends: { grow: growSlot.required },
  run: async ({ grow }, { input: { thread, said, talked }, clock }) => {
    if (said.kind === "now") {
      await grow.settle({ input: { all: [{ thread, text: "", now: said.text }] } });
      return;
    }

    talked.text += said.text;
    const isTime = clock.currentTimeMillis() - talked.told >= WHOLE;
    if (isTime) talked.told = clock.currentTimeMillis();
    const whole = isTime ? talked.text : undefined;
    await grow.settle({ input: { all: [{ thread, text: said.text, whole }] } });
  },
});

/** Its session has more tokens than its preset permits. The thread writes that down, once. */
const sayFull = operation({
  label: "run.sayFull",
  input: z.object({ lease: z.custom<Lease>(), size: z.number() }),
  run: async (_, { input: { lease, size } }) => {
    const { role, full } = lease.thread();
    const most = role?.maxContext;
    if (full || typeof most !== "number" || size < most) return;
    await lease.say({ kind: "full", size });
  },
});

/** A fresh session that is full at its first step: the next one would be full too, and each one costs
 * money. So a person hears at once what is too large. */
const tooLarge = operation({
  label: "run.tooLarge",
  input: z.object({ lease: z.custom<Lease>(), size: z.number(), start: z.custom<Start>() }),
  run: (_, { input: { lease, size, start } }) => {
    const isFirst = start.fresh && !start.sized;
    start.sized = true;
    const most = lease.thread().role?.maxContext;
    if (!isFirst || typeof most !== "number" || size < most) return undefined;

    const parts = [...start.read].filter(([, length]) => length).toSorted(([, a], [, b]) => b - a);
    const read = parts.map(([what, length]) => `${what} ${length}`).join(", ");
    const why = `Its fresh session has ${size} tokens from the start, and its preset permits ${most}. A next one would be full too. It read, in characters: ${read}. The rest is its program, its tools and the rules of the project.`;
    return { kind: "fault", why, asks: true } as const;
  },
});

type Step = Exclude<Said, Last>;

/** One step of its work goes where it belongs. False: the agent hears nothing now. Or its run ends. */
const pass = operation({
  label: "run.pass",
  input: z.object({
    lease: z.custom<Lease>(),
    said: z.custom<Step>(),
    talked: z.custom<Talked>(),
    trace: z.string(),
  }),
  depends: { passOn, passGrown, sayFull, tooLarge },
  run: async (deps, { input: { lease, said, talked, trace } }) => {
    const { passOn, passGrown, sayFull, tooLarge } = deps;
    const { start } = talked;
    switch (said.kind) {
      case "grow":
      case "now":
        await passGrown.run({ input: { thread: lease.thread().id, said, talked } });
        return false;
      case "used":
        await lease.say(said);
        // Its last word comes now. A task that it hears here would be lost.
        return false;
      case "context":
        await sayFull.run({ input: { lease, size: said.size } });
        // Its last word comes now, and ours would only make it start again. When it goes on after all,
        // it hears them at its next step.
        if (said.late) return false;
        return tooLarge.run({ input: { lease, size: said.size, start } }) ?? talked.hears;
      case "text":
        talked.text = "";
        await passOn.run({ input: { lease, said, trace } });
        return talked.hears;
      case "run":
        // A word that is taken and not heard is lost. So they wait until the program is there.
        talked.hears = true;
        await passOn.run({ input: { lease, said, trace } });
        return true;
      case "session":
      case "did":
      case "work":
      case "summary":
      case "want":
        await passOn.run({ input: { lease, said, trace } });
        return talked.hears;
    }
  },
});

/** One word of the agent: a step of its work, or its last one. */
const step = operation({
  label: "run.step",
  input: z.object({
    lease: z.custom<Lease>(),
    said: z.custom<Said>(),
    talked: z.custom<Talked>(),
    trace: z.string(),
  }),
  depends: { pass, countSaid },
  run: async ({ pass, countSaid }, { input: { lease, said, talked, trace } }) => {
    countSaid.run({ input: { said, talked } });
    return said.kind === "ask" || said.kind === "fault" || said.kind === "end"
      ? said
      : pass.run({ input: { lease, said, talked, trace } });
  },
});

/** Talks with the agent until it has said its last word. None: the lease is over. */
const talkWith = operation({
  label: "run.talkWith",
  input: z.object({
    lease: z.custom<Lease>(),
    talk: z.custom<Talk>(),
    start: z.custom<Start>(),
    trace: z.string(),
  }),
  depends: { hear, step },
  run: async (deps, { input: { lease, talk, start, trace }, clock }): Promise<Last | undefined> => {
    const { hear, step } = deps;
    const began = clock.currentTimeMillis();
    const talked = { began, silent: true, hears: false, text: "", told: began, start };

    let { last: after } = lease.thread();
    let heard: Heard = { words: [] };
    while (!lease.over.aborted) {
      const { done, value: said } = await talk.next(heard);
      if (lease.over.aborted) return undefined;
      if (done) return { kind: "fault", why: "The agent stopped and did not say why." };

      heard = { words: [] };
      const hears = await step.run({ input: { lease, said, talked, trace } });
      if (typeof hears !== "boolean") return hears;
      if (hears) ({ heard, after } = await hear.run({ input: { lease, after } }));
    }
    return undefined;
  },
});

type Join = Extract<Body, { kind: "joined" }>;

/** Before the agent: the work of another thread, once. */
const bringIn = operation({
  label: "run.bringIn",
  input: z.object({ lease: z.custom<Lease>(), from: z.string() }),
  depends: { bring: bringSlot.required, linesAfter, count: countSlot.required },
  run: async (
    { bring, linesAfter, count },
    { input: { lease, from }, clock },
  ): Promise<Pick<Join, "files" | "both">> => {
    const thread = lease.thread();
    const after = (thread.turn?.from ?? 1) - 1;
    const lines = await linesAfter.run({ input: { thread: thread.id, after } });
    const had = lines.map((line) => line.body).find((body): body is Join => body.kind === "joined");
    if (had) return had;

    const began = clock.currentTimeMillis();
    const { files, both, saved } = await bring.run({ input: { thread, from } });
    count.run({ input: { name: "take", value: clock.currentTimeMillis() - began } });
    if (saved) await lease.say({ kind: "saved", ...saved });
    await lease.say({ kind: "joined", files, both });
    return { files, both };
  },
});

/** Its task goes on in a fresh session, when this one is full. */
const handOn = operation({
  label: "run.handOn",
  input: z.object({ lease: z.custom<Lease>(), next: z.string() }),
  run: async (_, { input: { lease, next } }): Promise<Told> => {
    if (!lease.thread().full) {
      return { end: "refused", text: "Your session has room. Go on with the task." };
    }
    const wrote = await lease.say({ kind: "handoff", next });
    return wrote ? { end: "done", text: "" } : undefined;
  },
});

/** A call that something in the container wants. None: you must answer first, and the run ends. */
const wishFor = operation({
  label: "run.wishFor",
  input: z.object({ lease: z.custom<Lease>(), call: z.custom<Call>() }),
  depends: { linesAfter, saveNow, handOn },
  run: async ({ linesAfter, saveNow, handOn }, { input: { lease, call } }): Promise<Told> => {
    if (call.take) {
      const wrote = await lease.say({ kind: "takes", ...call.take });
      return wrote ? { end: "done", text: "" } : undefined;
    }

    if (call.handoff !== undefined) {
      return handOn.run({ input: { lease, next: call.handoff } });
    }

    const fault = call.share && (await saveNow.run({ input: { lease } }));
    if (fault) return fault;

    const { id, last: after } = lease.thread();
    if (!(await lease.say({ kind: "want", call }))) return undefined;
    await lease.when((thread) => !thread.turn?.effect);
    if (lease.over.aborted) return undefined;

    const lines = await linesAfter.run({ input: { thread: id, after } });
    return lines.map((line) => line.body).findLast((body) => body.kind === "outcome");
  },
});

/** Before its agent starts for the first time: the files as they are, when it may not change them. */
const keepBase = operation({
  label: "run.keepBase",
  input: z.object({ lease: z.custom<Lease>() }),
  depends: { first: firstSlot.required },
  run: async ({ first }, { input: { lease } }) => {
    const thread = lease.thread();
    if (thread.role?.files !== "read" || thread.base !== undefined) return;

    const saved = await first.run({ input: { thread } });
    if (!saved) return;
    await lease.say({ kind: "saved", ...saved });
    await lease.say({ kind: "base", save: saved.commit });
  },
});

/** Before the work, its check must fail, if its role does not say "any". False: nobody works on this task. */
const mayStart = operation({
  label: "run.mayStart",
  input: z.object({ lease: z.custom<Lease>() }),
  depends: { check: checkSlot.required, checkOf },
  run: async ({ check, checkOf }, { input: { lease } }) => {
    const thread = lease.thread();
    const due = checkOf.run({ input: { thread } });
    if (due?.when !== "before") return true;

    const { run } = due;
    const got = await check.run({ input: { thread, run, until: lease.over } });
    const wrote = await lease.say({ kind: "checked", run, ...got });
    return wrote && (!got.passed || thread.role?.checkBefore === "any");
  },
});

/** After the work, its check must pass. False: the thread is free, and its agent goes on later. */
const isProven = operation({
  label: "run.isProven",
  input: z.object({ lease: z.custom<Lease>(), text: z.string() }),
  depends: { check: checkSlot.required, checkOf },
  run: async ({ check, checkOf }, { input: { lease, text } }) => {
    const thread = lease.thread();
    const due = checkOf.run({ input: { thread } });
    if (!due) return true;

    const { run } = due;
    const got = await check.run({ input: { thread, run, until: lease.over } });
    // These were not its last words.
    if (!got.passed && text) await lease.say({ kind: "text", text });
    return (await lease.say({ kind: "checked", run, ...got })) && got.passed;
  },
});

/** Its role may not change files, so its result counts only when it did not. False: the thread is free,
 * and its agent goes on later. */
const isClean = operation({
  label: "run.isClean",
  input: z.object({ lease: z.custom<Lease>(), text: z.string() }),
  depends: { own: ownSlot.required },
  run: async ({ own }, { input: { lease, text } }) => {
    const thread = lease.thread();
    const { role, base, takes = [], unsaved } = thread;
    if (role?.files !== "read" || base === undefined) return true;
    if (unsaved) throw new Error("They are not saved.");

    const files = await own.run({ input: { thread, base, takes } });
    if (!files.length) return true;
    if (text) await lease.say({ kind: "text", text });
    await lease.say({ kind: "changed", files: [...files] });
    return false;
  },
});

/** The last word of a run. None: its work is not proven, or the thread is not ours any more. */
const provenOf = operation({
  label: "run.provenOf",
  input: z.object({ lease: z.custom<Lease>(), last: z.optional(z.custom<Last>()) }),
  depends: { isClean, isProven, whyOf },
  run: async (
    { isClean, isProven, whyOf },
    { input: { lease, last } },
  ): Promise<Last | undefined> => {
    if (last?.kind !== "end") return last;
    const clean = await isClean.settle({ input: { lease, text: last.text } });
    if (clean.status !== "success") {
      const why = whyOf.run({ input: { got: clean } });
      return { kind: "fault", why: `Nobody can say if it changed files. ${why}` };
    }
    if (!clean.value) return undefined;

    const got = await isProven.settle({ input: { lease, text: last.text } });
    if (got.status !== "success") {
      return { kind: "fault", why: `Its check did not run. ${whyOf.run({ input: { got } })}` };
    }
    return got.value ? last : undefined;
  },
});

/** The last word that the server hears. A task that goes on in a fresh session is not done yet, so
 * nobody looks at its result. */
const lastOf = operation({
  label: "run.lastOf",
  input: z.object({ lease: z.custom<Lease>(), last: z.optional(z.custom<Last>()) }),
  depends: { provenOf },
  run: async ({ provenOf }, { input }) =>
    input.lease.thread().turn?.handoff ? input.last : provenOf.run({ input }),
});

/** Starts the agent, talks with it, and stops it. After this it does not work any more. */
const workWith = operation({
  label: "run.workWith",
  input: z.object({ lease: z.custom<Lease>(), trace: z.string() }),
  depends: {
    keepBase,
    bringIn,
    mayStart,
    startAgent,
    talkWith,
    wishFor,
    give: giveSlot.required,
    listen: listenSlot.required,
  },
  run: async (deps, { input: { lease, trace } }) => {
    const { keepBase, bringIn, mayStart, startAgent, talkWith, wishFor, give, listen } = deps;
    await keepBase.run({ input: { lease } });
    const task = lease.thread().turn?.task;
    const from = task?.from;
    if (from) {
      const { files, both } = await bringIn.run({ input: { lease, from: from.save } });
      if (from.alone && !both.length) {
        const text = `Took ${files.length} files from ${from.thread}.`;
        return { kind: "end", text } satisfies Last;
      }
    }

    if (!(await mayStart.run({ input: { lease } }))) return undefined;

    if (task) await give.run({ input: { thread: lease.thread(), task } });

    // One after the other: a thread has one open call.
    let last: Promise<unknown> = Promise.resolve();
    const hears: Hears = (call) => {
      const next = last.then(() => wishFor.run({ input: { lease, call } }));
      last = next.catch(() => undefined);
      return next;
    };
    const deaf = listen.run({ input: { thread: lease.thread().id, hears } });
    const { talk, start } = await startAgent.run({ input: { lease } });
    try {
      return await talkWith.run({ input: { lease, talk, start, trace } });
    } finally {
      await talk.return().catch(() => undefined);
      deaf();
    }
  },
});

/** After the agent: a save of its files. When it fails, the thread says so and goes on. */
const saveAfter = operation({
  label: "run.saveAfter",
  input: z.object({ lease: z.custom<Lease>(), last: z.optional(z.custom<Last>()) }),
  depends: { trySave, whyOf },
  run: async ({ trySave, whyOf }, { input: { lease, last }, log }) => {
    const thread = lease.thread();
    const got = await trySave.settle({ input: { thread, done: last?.kind === "end" } });
    if (got.status === "success") {
      if (last && got.value) await lease.say({ kind: "saved", ...got.value });
      return got.value;
    }

    log.warn("host: a save failed", { thread: thread.id });
    const why = whyOf.run({ input: { got } });
    if (last) await lease.say({ kind: "unsaved", why });
    return undefined;
  },
});

/** Runs the agent for a thread that this host has. */
export const runOnce = operation({
  label: "host.run",
  input: z.object({
    thread: z.custom<Thread>(),
    host: z.string(),
    closing: z.instanceof(AbortSignal),
  }),
  depends: { openLease, workWith, whyOf, saveAfter, lastOf },
  run: async ({ openLease, workWith, whyOf, saveAfter, lastOf }, { input, obs, log }) => {
    const { id, lease: lent } = input.thread;
    obs.event("lent", { thread: id, lease: lent.n });
    const lease = openLease.run({ input });

    const got = await workWith.settle({ input: { lease, trace: obs.span?.traceId ?? "" } });
    if (got.status !== "success") log.warn("host: a run failed", { thread: id });
    const word: Last | undefined =
      got.status === "success" ? got.value : { kind: "fault", why: whyOf.run({ input: { got } }) };

    // The agent has stopped. Only now the server hears its last word.
    const saved = await saveAfter.run({ input: { lease, last: word } });
    const last = await lastOf.run({ input: { lease, last: word } });
    const heard = last !== undefined && (await lease.say(last));
    if (!heard) await lease.giveBack(saved);
    await lease.end();
  },
});
