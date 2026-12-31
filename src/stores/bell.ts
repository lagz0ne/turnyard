import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { liveSlot } from "./slots";

export type Bell = {
  /** Waits until someone rings, or for `ms`. A ring from before this call counts too. */
  readonly wait: (ms: number, until: AbortSignal) => Promise<void>;
  readonly end: () => void;
};

/**
 * Listens to a topic of `live`, for a loop that looks, works and waits. Open it before the first
 * look: then no ring gets lost between the look and the wait.
 */
export const openBell = operation({
  label: "stores.openBell",
  input: z.object({ topic: z.string() }),
  depends: { live: liveSlot.required },
  run: ({ live }, { input: { topic }, clock }): Bell => {
    let rang = false;
    let wake = () => {};
    const end = live.hear(topic, () => {
      rang = true;
      wake();
    });

    return {
      end,
      wait: async (ms, until) => {
        const over = new AbortController();
        const ring = new Promise<void>((resolve) => {
          wake = resolve;
        });
        if (!rang && !until.aborted) {
          const signal = AbortSignal.any([over.signal, until]);
          // It ends early when someone rings: that is no failure.
          const time = clock.sleep(ms, signal).catch(() => undefined);
          await Promise.race([ring, time]);
          over.abort();
        }
        rang = false;
      },
    };
  },
});
