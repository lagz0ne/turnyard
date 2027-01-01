import { operation, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import type { Body, Call, Joined, Saved, Thread } from "@/thread/shapes";

import { agentSlot, type Heard, type Said, type Talk } from "./agent";
import { type Lease, openLease } from "./lease";
import { linesAfter, pastOf } from "./past";
import type { Hears, Told } from "./wishes";

// One run: one start of an agent, for one turn of a thread.

export const growSlot = tag<Operation.Handle<Promise<void>, { thread: string; text: string }>>({
  label: "host.grow",
});

export const nowSlot = tag<Operation.Handle<Promise<void>, { thread: string; text: string }>>({
  label: "host.now",
});

/** Saves the files of a thread. `also` is a save whose work is in them now. None: nothing new. */
export const saveSlot = tag<
  Operation.Handle<Promise<Saved | undefined>, { thread: Thread; also?: string | undefined }>
>({ label: "host.save" });

/** Brings the files of a save into the folder of a thread: all of them, or none. */
export const bringSlot = tag<Operation.Handle<Promise<Joined>, { thread: Thread; from: string }>>({
  label: "host.bring",
});

/** From now on, this run hears what its container wants. It answers a stop. */
export const listenSlot = tag<Operation.Handle<() => void, { thread: string; hears: Hears }>>({
  label: "host.listen",
});

/** Starts the agent that the thread wants. */
const startAgent = operation({
  label: "run.startAgent",
  input: z.object({ thread: z.custom<Thread>(), until: z.instanceof(AbortSignal) }),
  depends: { agents: agentSlot.all, linesAfter, pastOf },
  run: async ({ agents, linesAfter, pastOf }, { input: { thread, until } }): Promise<Talk> => {
    const after = (thread.turn?.from ?? 1) - 1;
    const lines = await linesAfter.run({ input: { thread: thread.id, after } });
    const past = () => pastOf.run({ input: { thread } });
    for (const agent of agents) {
      const talk = agent.run({ input: { thread, lines, past, until } });
      if (talk) return talk;
    }
    throw new Error(`This host has no agent "${thread.agent}".`);
  },
});

/** Gives the agent what came since its last word: "now" tasks, and the outcome of its call. */
const hear = operation({
  label: "run.hear",
  input: z.object({ lease: z.custom<Lease>(), after: z.number() }),
  depends: { linesAfter },
  run: async ({ linesAfter }, { input: { lease, after } }) => {
    await lease.when((thread) => !thread.turn?.effect);
    for (const task of lease.thread().waiting) {
      if (task.how === "now") await lease.say({ kind: "took", task: task.id });
    }

    const heard: Heard = { words: [] };
    const { id, last } = lease.thread();
    if (last <= after) return { heard, after };

    const lines = await linesAfter.run({ input: { thread: id, after } });
    const bodies = lines.map((line) => line.body);
    const words = bodies.filter((body) => body.kind === "task").map((body) => body.task);
    const outcome = bodies.findLast((body) => body.kind === "outcome");
    return { heard: { words, outcome }, after: lines.at(-1)?.n ?? after };
  },
});

type Last = Extract<Said, { kind: "ask" | "fault" | "end" }>;

type Broken = { readonly status: string; readonly error?: unknown; readonly reason?: unknown };

type Passed = Exclude<Said, Last | { kind: "grow" | "now" | "used" }>;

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
  depends: { save: saveSlot.required },
  run: async ({ save }, { input: { thread, done }, clock }) => {
    // A task that brought work in is done: from now on both threads have it.
    const also = done ? thread.turn?.task.from?.save : undefined;
    for (let left = 2; ; left -= 1) {
      const got = await save.settle({ input: { thread, also } });
      if (got.status === "success") return got.value;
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

/** Talks with the agent until it has said its last word. None: the lease is over. */
const talkWith = operation({
  label: "run.talkWith",
  input: z.object({ lease: z.custom<Lease>(), talk: z.custom<Talk>(), trace: z.string() }),
  depends: { hear, passOn, grow: growSlot.required, now: nowSlot.required },
  run: async (deps, { input: { lease, talk, trace } }): Promise<Last | undefined> => {
    const { hear, passOn, ...live } = deps;

    let { last: after } = lease.thread();
    let heard: Heard = { words: [] };
    let hears = false;
    const { id } = lease.thread();
    for (;;) {
      const { done, value: said } = await talk.next(heard);
      if (lease.over.aborted) return undefined;
      if (done) return { kind: "fault", why: "The agent stopped and did not say why." };

      switch (said.kind) {
        case "ask":
        case "fault":
        case "end":
          return said;
        case "grow":
        case "now":
          await live[said.kind].settle({ input: { thread: id, text: said.text } });
          heard = { words: [] };
          continue;
        case "used":
          await lease.say(said);
          // Its last word comes now. A task that it hears here would be lost.
          heard = { words: [] };
          continue;
        case "run":
          hears = true;
          await passOn.run({ input: { lease, said, trace } });
          break;
        case "session":
        case "text":
        case "did":
        case "work":
        case "summary":
        case "want":
          await passOn.run({ input: { lease, said, trace } });
          break;
      }
      // A word that is taken and not heard is lost. So they wait until the program is there.
      if (hears) ({ heard, after } = await hear.run({ input: { lease, after } }));
      if (lease.over.aborted) return undefined;
    }
  },
});

type Join = Extract<Body, { kind: "joined" }>;

/** Before the agent: the work of another thread, once. */
const bringIn = operation({
  label: "run.bringIn",
  input: z.object({ lease: z.custom<Lease>(), from: z.string() }),
  depends: { bring: bringSlot.required, linesAfter },
  run: async (
    { bring, linesAfter },
    { input: { lease, from } },
  ): Promise<Pick<Join, "files" | "both">> => {
    const thread = lease.thread();
    const after = (thread.turn?.from ?? 1) - 1;
    const lines = await linesAfter.run({ input: { thread: thread.id, after } });
    const had = lines.map((line) => line.body).find((body): body is Join => body.kind === "joined");
    if (had) return had;

    const { files, both, saved } = await bring.run({ input: { thread, from } });
    if (saved) await lease.say({ kind: "saved", ...saved });
    await lease.say({ kind: "joined", files, both });
    return { files, both };
  },
});

/** A call that something in the container wants. None: you must answer first, and the run ends. */
const wishFor = operation({
  label: "run.wishFor",
  input: z.object({ lease: z.custom<Lease>(), call: z.custom<Call>() }),
  depends: { linesAfter, saveNow },
  run: async ({ linesAfter, saveNow }, { input: { lease, call } }): Promise<Told> => {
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

/** Starts the agent, talks with it, and stops it. After this it does not work any more. */
const workWith = operation({
  label: "run.workWith",
  input: z.object({ lease: z.custom<Lease>(), trace: z.string() }),
  depends: { bringIn, startAgent, talkWith, wishFor, listen: listenSlot.required },
  run: async (deps, { input: { lease, trace } }) => {
    const { bringIn, startAgent, talkWith, wishFor, listen } = deps;
    const { from } = lease.thread().turn?.task ?? {};
    if (from) {
      const { files, both } = await bringIn.run({ input: { lease, from: from.save } });
      if (from.alone && !both.length) {
        const text = `Took ${files.length} files from ${from.thread}.`;
        return { kind: "end", text } satisfies Last;
      }
    }

    // One after the other: a thread has one open call.
    let last: Promise<unknown> = Promise.resolve();
    const hears: Hears = (call) => {
      const next = last.then(() => wishFor.run({ input: { lease, call } }));
      last = next.catch(() => undefined);
      return next;
    };
    const deaf = listen.run({ input: { thread: lease.thread().id, hears } });
    const talk = await startAgent.run({ input: { thread: lease.thread(), until: lease.over } });
    try {
      return await talkWith.run({ input: { lease, talk, trace } });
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
  depends: { openLease, workWith, whyOf, saveAfter },
  run: async ({ openLease, workWith, whyOf, saveAfter }, { input, obs, log }) => {
    const { id, lease: lent } = input.thread;
    obs.event("lent", { thread: id, lease: lent.n });
    const lease = openLease.run({ input });

    const got = await workWith.settle({ input: { lease, trace: obs.span?.traceId ?? "" } });
    if (got.status !== "success") log.warn("host: a run failed", { thread: id });
    const last: Last | undefined =
      got.status === "success" ? got.value : { kind: "fault", why: whyOf.run({ input: { got } }) };

    // The agent has stopped. Only now the server hears its last word.
    const saved = await saveAfter.run({ input: { lease, last } });
    const heard = last !== undefined && (await lease.say(last));
    if (!heard) await lease.giveBack(saved);
    await lease.end();
  },
});
