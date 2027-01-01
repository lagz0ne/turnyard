import { tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

// Is the whole app well? Numbers about all runs together. They never say which thread it was.

/** So many days are kept. */
export const DAYS = 90;

/** Times are in milliseconds. */
export const nameShape = z.enum([
  /** From the moment a task could start, until a machine has it. */
  "start",
  /** From there to the first word of the agent. */
  "first",
  /** A piece of text, from a machine to the server. */
  "delay",
  "save",
  "take",
  /** One for each run: 1 when it broke. */
  "broke",
  /** Tokens of a run: what the model read, the part of it from the cache, and what it wrote. */
  "read",
  "cached",
  "wrote",
  /** Trace records that no collector took. */
  "lost",
]);

export type Name = z.infer<typeof nameShape>;

/** Many values, without each of them: how many there are, and about how large they are. */
export const sumShape = z.object({
  n: z.number(),
  all: z.number(),
  /** How many values are in each step. A step is a fifth larger than the one before it. */
  steps: z.record(z.string(), z.number()),
});

export type Sum = z.infer<typeof sumShape>;

export const sumsShape = z.partialRecord(nameShape, sumShape);

export type Sums = z.infer<typeof sumsShape>;

export type Count = Operation.Handle<void, { name: Name; value: number }>;

/** Counts one value. */
export const countSlot = tag<Count>({
  label: "numbers.count",
});
