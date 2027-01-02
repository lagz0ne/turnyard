import { operation, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import type { Pin, Seat } from "@/presets/shapes";
import { threadsSlot } from "@/stores/slots";

import type { Share, Thread } from "./shapes";
import { childrenOf, orderOf } from "./view";

// What the presets say about a thread. It gets its place from one version, and keeps it.

/** A place in the preset of its project, for a thread that is new. Or why there is none. */
export const placedSlot = tag<
  Operation.Handle<
    Promise<(Seat & { readonly kind: "seat" }) | { readonly kind: "no"; readonly why: string }>,
    {
      project: string;
      role?: string | undefined;
      agent?: string | undefined;
    }
  >
>({ label: "harness.placed" });

/** A place in this version. No role: the one that starts. None: it has no such role. */
export const seatSlot = tag<
  Operation.Handle<Promise<Seat | undefined>, { pin: Pin; role?: string | undefined }>
>({ label: "harness.seat" });

/** What the agent of a role reads. */
export const wordsSlot = tag<Operation.Handle<Promise<string>, Pin & { name: string }>>({
  label: "harness.presetWords",
});

/** A thread from before presets gets the one that says what it could do until now. */
export const seated = operation({
  label: "harness.seated",
  input: z.object({ thread: z.custom<Thread>() }),
  depends: { seat: seatSlot.required },
  run: async ({ seat }, { input: { thread } }): Promise<Thread> => {
    if (thread.role || thread.gone) return thread;
    const { way: preset = "before-presets", ...rest } = thread;
    const got = await seat.run({ input: { pin: { preset, version: 1 } } });
    return got ? { ...rest, role: got.role } : thread;
  },
});

type Gift = Share["tasks"][number];

type Filled = { readonly gift: Gift } | { readonly wrong: string };

/** What a thread that is there is for the one that gives it work. */
const kindsOf = operation({
  label: "harness.kindsOf",
  input: z.object({ thread: z.custom<Thread>(), other: z.custom<Thread>() }),
  depends: { orderOf },
  run: ({ orderOf }, { input: { thread, other } }): NonNullable<Gift["kinds"]> => {
    const giver = orderOf.run({ input: { thread, task: thread.turn?.task.id ?? "" } })?.thread;
    const own = other.parent?.thread === thread.id ? (["own"] as const) : [];
    return [...own, ...(giver === other.id ? (["giver"] as const) : []), "any"];
  },
});

/** It gave work to this new thread a moment ago, and nobody made it yet. The words come after that
 * work. */
const fillYoung = operation({
  label: "harness.fillYoung",
  input: z.object({ thread: z.custom<Thread>(), gift: z.custom<Gift>() }),
  depends: { childrenOf },
  run: ({ childrenOf }, { input: { thread, gift } }): Filled => {
    const all = childrenOf.run({ input: { thread } });
    const young = all.find(({ id, role }) => id === gift.thread && role === gift.role);
    return young
      ? { gift: { ...gift, agent: young.agent, kinds: ["own", "any"] } }
      : { wrong: `There is no thread "${gift.thread}" in this project.` };
  },
});

/** A task for a thread that is there. */
const fillOld = operation({
  label: "harness.fillOld",
  input: z.object({ thread: z.custom<Thread>(), pin: z.custom<Pin>(), gift: z.custom<Gift>() }),
  depends: { threads: threadsSlot.required, seated, kindsOf, fillYoung },
  run: async (deps, { input: { thread, pin, gift } }): Promise<Filled> => {
    const { threads, seated, kindsOf, fillYoung } = deps;
    const had = await threads.load(gift.thread ?? "");
    if (!had) return fillYoung.run({ input: { thread, gift } });
    if (had.gone || had.project !== thread.project) {
      return { wrong: `There is no thread "${gift.thread}" in this project.` };
    }

    const other = await seated.run({ input: { thread: had } });
    const { name, preset } = other.role ?? {};
    if (preset !== pin.preset || name !== gift.role) {
      return { wrong: `The role of "${other.id}" is "${name}" of the preset "${preset}".` };
    }
    const kinds = kindsOf.run({ input: { thread, other } });
    return { gift: { ...gift, agent: other.agent, kinds } };
  },
});

/** One task of an agent, with what only the server knows: who does it, and what that thread is to it. */
const fill = operation({
  label: "harness.fill",
  input: z.object({ thread: z.custom<Thread>(), gift: z.custom<Gift>() }),
  depends: { seat: seatSlot.required, fillOld },
  run: async ({ seat, fillOld }, { input: { thread, gift } }): Promise<Filled> => {
    const { role: pin } = thread;
    if (!pin) return { wrong: "This thread has no preset." };
    if (gift.thread !== undefined) return fillOld.run({ input: { thread, pin, gift } });

    const got = await seat.run({ input: { pin, role: gift.role } });
    return got
      ? { gift: { ...gift, agent: got.agent, kinds: ["new"] } }
      : { wrong: `Your preset has no role "${gift.role}".` };
  },
});

/** The work that an agent wants to give away, ready for the rules. Or why it cannot be. */
export const filled = operation({
  label: "harness.filled",
  input: z.object({ thread: z.custom<Thread>(), share: z.custom<Share>() }),
  depends: { seated, fill },
  run: async (
    { seated, fill },
    { input: { thread: had, share } },
  ): Promise<{ readonly share: Share } | { readonly wrong: string }> => {
    const thread = await seated.run({ input: { thread: had } });
    const tasks: Gift[] = [];
    for (const gift of share.tasks) {
      const got = await fill.run({ input: { thread, gift } });
      if ("wrong" in got) return got;
      tasks.push(got.gift);
    }
    return { share: { ...share, tasks } };
  },
});
