import { operation, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import type { Changed } from "@/thread/change";
import type { HostSays } from "@/thread/harness";
import { BEAT, EARLY, LEASE } from "@/thread/numbers";
import type { Line, Saved, Thread, Word } from "@/thread/shapes";

// A host and its server can lose each other at any time. So the host says each word until it has
// an answer, and stops its agent before the server can give the thread to another host.

export const saysSlot = tag<
  Operation.Handle<Promise<Changed>, { thread: string; host: string; says: HostSays }>
>({ label: "host.says" });

export const waitSlot = tag<
  Operation.Handle<Promise<Thread | undefined>, { thread: string; rev: number; until: AbortSignal }>
>({ label: "host.wait" });

export const readSlot = tag<
  Operation.Handle<
    Promise<readonly Line[]>,
    { thread: string; after: number; most?: number | undefined }
  >
>({ label: "host.read" });

/** The wait before the host says a word again. */
const AGAIN = 1000;

export type Lease = {
  /** When it ends, the agent must stop: someone else can get the thread. */
  readonly over: AbortSignal;
  /** The thread as the host knows it. */
  readonly thread: () => Thread;
  /** Says a word until the server has it. False: the thread is not ours any more. */
  readonly say: (word: Word) => Promise<boolean>;
  /** Waits until the thread is like this, or the lease is over. */
  readonly when: (test: (thread: Thread) => boolean) => Promise<void>;
  /** The agent stopped. Gives the thread back, with what it left in its folder. */
  readonly giveBack: (saved?: Saved) => Promise<void>;
  readonly end: () => Promise<void>;
};

/** The thread is lent to this lease, and the agent can work. */
const isMine = operation({
  label: "lease.isMine",
  input: z.object({ thread: z.custom<Thread>(), lease: z.number() }),
  run: (_, { input: { thread, lease } }) =>
    thread.lease.n === lease &&
    thread.lease.host !== undefined &&
    thread.turn !== undefined &&
    thread.question === undefined,
});

export const openLease = operation({
  label: "lease.open",
  input: z.object({
    thread: z.custom<Thread>(),
    host: z.string(),
    closing: z.instanceof(AbortSignal),
  }),
  depends: { says: saysSlot.required, wait: waitSlot.required, isMine },
  run: ({ says, wait, isMine }, { input, clock }): Lease => {
    const { host, closing } = input;
    const { id, lease } = input.thread;
    const over = new AbortController();
    const until = AbortSignal.any([over.signal, closing]);
    const rest = (ms: number) => clock.sleep(ms, until).catch(() => undefined);

    let thread = input.thread;
    let stopAt = clock.currentTimeMillis() + LEASE - EARLY;
    let wrote = 0;
    let change = Promise.withResolvers<void>();

    const note = (next: Thread) => {
      if (next.rev <= thread.rev) return;

      thread = next;
      if (!until.aborted && !isMine.run({ input: { thread, lease: lease.n } })) over.abort();
      change.resolve();
      change = Promise.withResolvers<void>();
    };

    const once = async (word: HostSays): Promise<Changed | undefined> => {
      const sent = clock.currentTimeMillis();
      const got = await says.settle({ input: { thread: id, host, says: word } });
      if (got.status !== "success") return undefined;

      if (got.value.kind === "no") over.abort();
      if (word.kind === "beat" && got.value.kind === "step") stopAt = sent + LEASE - EARLY;
      if (got.value.thread) note(got.value.thread);
      return got.value;
    };

    // One word at a time: the server counts them.
    let last: Promise<unknown> = Promise.resolve();
    const inTurn = <T>(work: () => Promise<T>) => {
      const next = last.then(work);
      last = next.catch(() => undefined);
      return next;
    };

    const say = (word: Word) =>
      inTurn(async () => {
        const n = (wrote += 1);
        while (!until.aborted) {
          const got = await once({ kind: "write", lease: lease.n, n, word });
          if (got) return got.kind !== "no";

          await rest(AGAIN);
        }
        return false;
      });

    const beats = async () => {
      await rest(BEAT);
      while (!until.aborted) {
        const got = await inTurn(() => once({ kind: "beat", lease: lease.n }));
        await rest(got ? BEAT : AGAIN);
      }
    };
    const hears = async () => {
      while (!until.aborted) {
        const got = await wait.settle({ input: { thread: id, rev: thread.rev, until } });
        if (got.status !== "success") await rest(AGAIN);
        else if (got.value) note(got.value);
      }
    };
    /** The last guard: it needs no answer from anyone. */
    const watches = async () => {
      while (!until.aborted) {
        const left = stopAt - clock.currentTimeMillis();
        if (left <= 0) over.abort();
        else await rest(left);
      }
    };
    const all = Promise.all([beats(), hears(), watches()]);

    return {
      over: until,
      thread: () => thread,
      say,
      when: async (test) => {
        const ended = new Promise<void>((resolve) => {
          until.addEventListener("abort", () => resolve(), { once: true });
          if (until.aborted) resolve();
        });
        while (!until.aborted && !test(thread)) await Promise.race([change.promise, ended]);
      },
      giveBack: (saved) =>
        inTurn(async () => {
          for (let tries = 0; tries < 3; tries += 1) {
            if (await once({ kind: "stopped", lease: lease.n, saved })) return;

            await clock.sleep(AGAIN);
          }
        }),
      end: async () => {
        over.abort();
        await all;
      },
    };
  },
});
