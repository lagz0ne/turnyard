import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { limitsSlot, listSlot, threadsSlot } from "@/stores/slots";

import { hosts } from "./change";
import type { Line, Thread } from "./shapes";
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
    /** It could start now. `hosts` shows who has the places. */
    | {
        readonly kind: "place";
        readonly hosts: readonly {
          readonly name: string;
          readonly most: number;
          readonly has: readonly { readonly id: string; readonly title: string }[];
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
const ownReason = operation({
  label: "why.ownReason",
  input: z.object({ thread: z.custom<Thread>(), now: z.number() }),
  depends: { wantsHost, notYet },
  run: (
    { wantsHost, notYet },
    { input },
  ): Exclude<Why["reason"], { kind: "place" }> | undefined => {
    const { question, lease, paused } = input.thread;
    if (question) return { kind: "you", question: question.id, ask: question.ask };
    if (lease.host !== undefined) return { kind: "runs", host: lease.host };
    if (paused) return { kind: "stopped" };
    return wantsHost.run({ input }) ? undefined : notYet.run({ input });
  },
});

/** Who has the places of each host. */
export const places = operation({
  label: "why.places",
  depends: { hosts: hosts.required, limits: limitsSlot.required, list: listSlot.required },
  run: async ({ hosts, limits, list }) => {
    const rows = new Map((await list.find({})).map((row) => [row.id, row.title]));
    return Promise.all(
      Object.entries(hosts).map(async ([name, most]) => {
        const has = (await limits.who(name)).map(({ who: id }) => ({
          id,
          title: rows.get(id) ?? "",
        }));
        return { name, most, has };
      }),
    );
  },
});

export const why = operation({
  label: "harness.why",
  input: z.object({ thread: z.string() }),
  depends: { threads: threadsSlot.required, ownReason, places },
  run: async (deps, { input: { thread: id }, clock }): Promise<Why | undefined> => {
    const { threads, ownReason, places } = deps;
    const thread = await threads.load(id);
    if (!thread) return undefined;

    const now = clock.currentTimeMillis();
    const own = ownReason.run({ input: { thread, now } });
    const reason = own ?? ({ kind: "place", hosts: await places.run() } as const);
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
