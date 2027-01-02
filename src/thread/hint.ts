import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { liveSlot } from "@/stores/slots";

// A word about any thread, for whoever shows many of them. It can get lost, as each word of `live`.

export const ALL = "threads";
/** The list shows something new. Only a ring, for a loop that reads the list. */
export const ROWS = "rows";
/** Work that a record started is over in this thread. With no name: a ring for the loop that looks. */
export const SERVED = "served";
/** A run ended. */
export const ENDS = "ends";

export const overShape = z.object({ thread: z.string(), broke: z.boolean() });

/** What an agent writes now, and what it does. Nobody keeps it: the whole text comes as a line. */
export const grownShape = z.object({
  thread: z.string(),
  /** The next piece of its text. */
  text: z.string(),
  /** All of its text until now, with this piece. Only now and then: a page can miss a piece. */
  whole: z.optional(z.string()),
  /** What it does after this piece. None: it writes. */
  now: z.optional(z.string()),
});

export type Grown = z.infer<typeof grownShape>;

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
  /** Something is wrong, or well again. */
  z.object({ kind: z.literal("alarms") }),
  /** You paused something, or it goes on. */
  z.object({ kind: z.literal("pauses") }),
  /** A preset is new, or another one counts for a project. */
  z.object({ kind: z.literal("presets") }),
  /** The records of a project changed. */
  z.object({ kind: z.literal("records") }),
  /** Another version of the screens counts. */
  z.object({ kind: z.literal("screens") }),
  /** Text that still grows, of some threads together. */
  z.object({ kind: z.literal("grows"), all: z.array(grownShape) }),
]);

export type Hint = z.infer<typeof hintShape>;

export const tellAll = operation({
  label: "harness.tellAll",
  input: hintShape,
  depends: { live: liveSlot.required },
  run: ({ live }, { input }) => live.say(ALL, JSON.stringify(input)),
});
