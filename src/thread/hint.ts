import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { liveSlot } from "@/stores/slots";

// A word about any thread, for whoever shows many of them. It can get lost, as each word of `live`.

export const ALL = "threads";
/** The list shows something new. Only a ring, for a loop that reads the list. */
export const ROWS = "rows";

export const hintShape = z.discriminatedUnion("kind", [
  /** A step is written. It has the lines after `after`, up to `last`. */
  z.object({
    kind: z.literal("step"),
    thread: z.string(),
    after: z.number(),
    last: z.number(),
  }),
  /** The list shows something new for it. */
  z.object({ kind: z.literal("row"), thread: z.string() }),
  /** Text that still grows. */
  z.object({ kind: z.literal("grow"), thread: z.string(), text: z.string() }),
  /** What its agent does now. */
  z.object({ kind: z.literal("now"), thread: z.string(), text: z.string() }),
]);

export type Hint = z.infer<typeof hintShape>;

export const tellAll = operation({
  label: "harness.tellAll",
  input: hintShape,
  depends: { live: liveSlot.required },
  run: ({ live }, { input }) => live.say(ALL, JSON.stringify(input)),
});
