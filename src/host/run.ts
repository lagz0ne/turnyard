import { operation, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import type { Line, Thread } from "@/thread/shapes";

import { agentSlot, type Heard, type Said, type Talk } from "./agent";
import { type Lease, openLease, readSlot } from "./lease";

// One run: one start of an agent, for one turn of a thread.

export const growSlot = tag<Operation.Handle<Promise<void>, { thread: string; text: string }>>({
  label: "host.grow",
});

/** All lines after this one. */
const linesAfter = operation({
  label: "run.linesAfter",
  input: z.object({ thread: z.string(), after: z.number() }),
  depends: { read: readSlot.required },
  run: async ({ read }, { input: { thread, after } }) => {
    const lines: Line[] = [];
    for (;;) {
      const next = await read.run({ input: { thread, after: lines.at(-1)?.n ?? after } });
      if (!next.length) return lines;
      lines.push(...next);
    }
  },
});

/** Starts the agent that the thread wants. */
const startAgent = operation({
  label: "run.startAgent",
  input: z.object({ thread: z.custom<Thread>(), until: z.instanceof(AbortSignal) }),
  depends: { agents: agentSlot.all, linesAfter },
  run: async ({ agents, linesAfter }, { input: { thread, until } }): Promise<Talk> => {
    const after = (thread.turn?.from ?? 1) - 1;
    const lines = await linesAfter.run({ input: { thread: thread.id, after } });
    for (const agent of agents) {
      const talk = agent.run({ input: { thread, lines, until } });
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

/** Talks with the agent until it has said its last word. None: the lease is over. */
const talkWith = operation({
  label: "run.talkWith",
  input: z.object({ lease: z.custom<Lease>(), talk: z.custom<Talk>(), trace: z.string() }),
  depends: { hear, grow: growSlot.required },
  run: async ({ hear, grow }, { input: { lease, talk, trace } }): Promise<Last | undefined> => {
    let { last: after } = lease.thread();
    let heard: Heard = { words: [] };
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
          await grow.settle({ input: { thread: id, text: said.text } });
          heard = { words: [] };
          continue;
        case "run":
          await lease.say({ ...said, trace });
          break;
        case "session":
        case "text":
        case "did":
        case "want":
          await lease.say(said);
          break;
      }
      ({ heard, after } = await hear.run({ input: { lease, after } }));
      if (lease.over.aborted) return undefined;
    }
  },
});

/** Starts the agent, talks with it, and stops it. After this it does not work any more. */
const workWith = operation({
  label: "run.workWith",
  input: z.object({ lease: z.custom<Lease>(), trace: z.string() }),
  depends: { startAgent, talkWith },
  run: async ({ startAgent, talkWith }, { input: { lease, trace } }) => {
    const talk = await startAgent.run({ input: { thread: lease.thread(), until: lease.over } });
    try {
      return await talkWith.run({ input: { lease, talk, trace } });
    } finally {
      await talk.return().catch(() => undefined);
    }
  },
});

/** What a person reads when an agent broke. */
const faultOf = operation({
  label: "run.faultOf",
  input: z.object({ error: z.unknown() }),
  run: (_, { input: { error } }): Extract<Last, { kind: "fault" }> => ({
    kind: "fault",
    why: error instanceof Error ? error.message : "The agent failed.",
  }),
});

/** Runs the agent for a thread that this host has. */
export const runOnce = operation({
  label: "host.run",
  input: z.object({
    thread: z.custom<Thread>(),
    host: z.string(),
    closing: z.instanceof(AbortSignal),
  }),
  depends: { openLease, workWith, faultOf },
  run: async ({ openLease, workWith, faultOf }, { input, obs, log }) => {
    const { id, lease: lent } = input.thread;
    obs.event("lent", { thread: id, lease: lent.n });
    const lease = openLease.run({ input });

    const got = await workWith.settle({ input: { lease, trace: obs.span?.traceId ?? "" } });
    if (got.status !== "success") log.warn("host: a run failed", { thread: id });
    const last =
      got.status === "success"
        ? got.value
        : faultOf.run({ input: { error: got.status === "failed" ? got.error : got.reason } });

    // The agent has stopped. Only now the server hears its last word.
    const heard = last !== undefined && (await lease.say(last));
    if (!heard) await lease.giveBack();
    await lease.end();
  },
});
