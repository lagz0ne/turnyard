import { capsule, operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import type { Call, Thread } from "@/thread/shapes";

// What runs in a container can want a call to the outside, such as a push. It comes in at the gate,
// and here it finds the run of its thread.

/** Whose call it is. */
export type Caller = Pick<Thread, "id" | "project">;

/** What a call gave. None: the run is over, and the agent stops now. */
export type Told = { readonly end: string; readonly text: string } | undefined;

export type Hears = (call: Call) => Promise<Told>;

const runs = resource({ label: "wishes.runs", factory: () => new Map<string, Hears>() });

/** A run hears the wishes of its thread until it says stop. */
const listen = operation({
  label: "wishes.listen",
  input: z.object({ thread: z.string(), hears: z.custom<Hears>() }),
  depends: { runs },
  run: ({ runs }, { input: { thread, hears } }) => {
    runs.set(thread, hears);
    return () => {
      if (runs.get(thread) === hears) runs.delete(thread);
    };
  },
});

const tell = operation({
  label: "wishes.tell",
  input: z.object({ thread: z.string(), call: z.custom<Call>() }),
  depends: { runs },
  run: async ({ runs }, { input: { thread, call } }): Promise<Told> => runs.get(thread)?.(call),
});

export const wishes = capsule({ label: "wishes", exports: { listen, tell } });
