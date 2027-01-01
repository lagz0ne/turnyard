import { operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import { liveSlot } from "./slots";

export type Bell = {
  /** Waits until someone rings, or for `ms`. A ring from before this call counts too. */
  readonly wait: (ms: number, until: AbortSignal) => Promise<void>;
  readonly end: () => void;
};

/** Who listens in this server to rings that the other servers need not hear. */
const near = resource({
  label: "stores.near",
  factory: () => new Map<string, Set<() => void>>(),
});

/** Rings for the loops of this server only. */
export const ringNear = operation({
  label: "stores.ringNear",
  input: z.object({ topic: z.string() }),
  depends: { near },
  run: ({ near }, { input: { topic } }) => {
    for (const ring of near.get(topic) ?? []) ring();
  },
});

/** Hears `ringNear`. The answer ends it. */
const hearNear = operation({
  label: "stores.hearNear",
  input: z.object({ topic: z.string(), ring: z.custom<() => void>() }),
  depends: { near },
  run: ({ near }, { input: { topic, ring } }) => {
    const rings = near.get(topic) ?? new Set();
    near.set(topic, rings.add(ring));
    return () => void rings.delete(ring);
  },
});

/**
 * Listens to a topic, for a loop that looks, works and waits. Open it before the first look: then no
 * ring gets lost between the look and the wait. A word of `live` that is text is no ring.
 */
export const openBell = operation({
  label: "stores.openBell",
  input: z.object({ topic: z.string(), near: z.optional(z.boolean()) }),
  depends: { live: liveSlot.required, hearNear },
  run: ({ live, hearNear }, { input: { topic, near }, clock }): Bell => {
    let rung = Promise.withResolvers<void>();
    const ring = () => rung.resolve();
    const end = near
      ? hearNear.run({ input: { topic, ring } })
      : live.hear(topic, (word) => (word ? undefined : ring()));

    return {
      end,
      wait: async (ms, until) => {
        const over = new AbortController();
        const signal = AbortSignal.any([over.signal, until]);
        // It ends early when someone rings: that is no failure.
        const time = clock.sleep(ms, signal).catch(() => undefined);

        await Promise.race([rung.promise, time]);
        over.abort();
        rung = Promise.withResolvers<void>();
      },
    };
  },
});
