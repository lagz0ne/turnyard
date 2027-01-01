import { z } from "zod/mini";

/** The last restore, as the paper "restored" has it. */
export const restoredShape = z.object({
  at: z.number(),
  /** The newest line of the backup. What came after it is gone. */
  newest: z.optional(z.number()),
  /** Each lease from before has a smaller number. */
  above: z.number(),
  /** Threads that ask about a call from after the backup. */
  asks: z.array(z.string()),
  /** Calls of threads that the backup does not have. */
  gone: z.array(z.object({ thread: z.string(), call: z.string() })),
});

export type Restored = z.infer<typeof restoredShape>;
