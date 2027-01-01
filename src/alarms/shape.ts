import { z } from "zod/mini";

/** Something is wrong, and it needs you: what it is, and what you can do. */
export const alarmShape = z.object({
  /** The same trouble keeps its name until it is over. */
  id: z.string(),
  /** When it started to be an alarm. */
  since: z.number(),
  title: z.string(),
  text: z.string(),
  /** Some of the threads that it is about. */
  threads: z.array(z.string()),
});

export type Alarm = z.infer<typeof alarmShape>;
