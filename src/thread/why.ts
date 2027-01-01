import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { pausesSlot } from "@/pauses";
import { threadsSlot } from "@/stores/slots";

import { waitsFor } from "./hosts";
import type { Line, Thread } from "./shapes";
import { sinceTag } from "./since";
import { awaits, childrenOf, wantsHost } from "./view";

// The first question when something is slow: why does it wait?

export type Why = {
  readonly thread: Thread;
  readonly now: number;
  readonly reason:
    | { readonly kind: "nothing" }
    | { readonly kind: "you"; readonly question: string; readonly ask: string }
    | { readonly kind: "runs"; readonly host: string }
    | { readonly kind: "stopped" }
    /** These threads give something back. */
    | { readonly kind: "children"; readonly threads: readonly string[] }
    | { readonly kind: "call"; readonly call: string; readonly until: number }
    | { readonly kind: "until"; readonly until: number; readonly tries: number }
    /** You paused all new work. */
    | { readonly kind: "paused" }
    /** It wants a machine now. `hosts` shows what stops each one that it could have. */
    | {
        readonly kind: "place";
        readonly hosts: readonly {
          readonly name: string;
          readonly most: number;
          readonly has: readonly { readonly id: string; readonly title: string }[];
          /** `cannot`: it has no account for this agent. `out`: the project does not name it.
           * `paused`: you paused it. `unpaid`: you paused `account`. */
          readonly state: "ready" | "off" | "old" | "cannot" | "out" | "paused" | "unpaid";
          readonly account?: string | undefined;
        }[];
      };
  /** The last start of an agent. */
  readonly run?: { readonly lease: number; readonly host: string; readonly trace: string };
};

type Reason<K extends Why["reason"]["kind"]> = Extract<Why["reason"], { kind: K }>;

/** It has no task now. */
const noWork = operation({
  label: "why.noWork",
  input: z.object({ thread: z.custom<Thread>() }),
  depends: { awaits, childrenOf },
  run: ({ awaits, childrenOf }, { input }): Reason<"nothing" | "children"> => {
    if (!awaits.run({ input })) return { kind: "nothing" };
    return { kind: "children", threads: childrenOf.run({ input }).map(({ id }) => id) };
  },
});

/** The turn cannot go on yet, or there is none to start. */
const notYet = operation({
  label: "why.notYet",
  input: z.object({ thread: z.custom<Thread>(), now: z.number() }),
  depends: { noWork },
  run: (
    { noWork },
    { input: { thread, now } },
  ): Reason<"nothing" | "children" | "call" | "until"> => {
    const { turn, waiting, notBefore } = thread;
    if (!turn && !waiting.length) return noWork.run({ input: { thread } });

    const { effect, tries = 0 } = turn ?? {};
    if (effect) {
      return { kind: "call", call: `${effect.name} ${effect.input}`, until: effect.until };
    }

    const until = notBefore ?? Math.min(...waiting.map((task) => task.notBefore ?? now));
    return { kind: "until", until, tries };
  },
});

/** Why a thread waits, from its state alone. None: it could start now. */
export const ownReason = operation({
  label: "why.ownReason",
  input: z.object({ thread: z.custom<Thread>(), now: z.number() }),
  depends: { wantsHost, notYet },
  run: (
    { wantsHost, notYet },
    { input },
  ): Exclude<Why["reason"], { kind: "place" | "paused" }> | undefined => {
    const { question, lease, paused } = input.thread;
    if (question) return { kind: "you", question: question.id, ask: question.ask };
    if (lease.host !== undefined) return { kind: "runs", host: lease.host };
    if (paused) return { kind: "stopped" };
    return wantsHost.run({ input }) ? undefined : notYet.run({ input });
  },
});

/** It could start now. What stops it is the machines, or the time after a restore. */
const placeOf = operation({
  label: "why.placeOf",
  input: z.object({ thread: z.custom<Thread>() }),
  depends: { since: sinceTag, pauses: pausesSlot.required, waitsFor },
  run: async (deps, { input, clock }): Promise<Reason<"until" | "place" | "paused">> => {
    const { since, pauses, waitsFor } = deps;
    if (clock.currentTimeMillis() < since.until) {
      return { kind: "until", until: since.until, tries: input.thread.turn?.tries ?? 0 };
    }
    if ((await pauses.run()).all) return { kind: "paused" };
    return { kind: "place", hosts: await waitsFor.run({ input }) };
  },
});

export const why = operation({
  label: "harness.why",
  input: z.object({ thread: z.string() }),
  depends: { threads: threadsSlot.required, ownReason, placeOf },
  run: async (deps, { input: { thread: id }, clock }): Promise<Why | undefined> => {
    const { threads, ownReason, placeOf } = deps;
    const thread = await threads.load(id);
    if (!thread || thread.gone) return undefined;

    const now = clock.currentTimeMillis();
    const own = ownReason.run({ input: { thread, now } });
    const reason = own ?? (await placeOf.run({ input: { thread } }));
    const lines: readonly Line[] = await threads.read({
      id,
      after: Math.max(0, thread.last - 500),
      most: 500,
    });
    const last = lines.findLast(({ body }) => body.kind === "run")?.body;
    const run = last?.kind === "run" ? last : undefined;
    return { thread, now, reason, run };
  },
});
