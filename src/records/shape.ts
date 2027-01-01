import { tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

// What we write down about safety: who was allowed to do what. Never the words of a person.

export const factShape = z.object({
  /** `yes`: an answer about a call to the outside. `key`: somebody used a key or an account. `rule`:
   * who may come in, or what is allowed, changed. */
  kind: z.enum(["yes", "key", "rule"]),
  what: z.string(),
  by: z.optional(z.string()),
  thread: z.optional(z.string()),
});

export type Fact = z.infer<typeof factShape>;

/** The same fact again on the same day counts up. */
export const recordShape = z.extend(factShape, {
  at: z.number(),
  last: z.number(),
  times: z.number(),
});

export type Recorded = z.infer<typeof recordShape>;

/** Writes a fact down. */
export const recordSlot = tag<Operation.Handle<Promise<void>, { fact: Fact }>>({
  label: "records.write",
});

/** Counts the use of a key or an account. It is written down soon. */
export const usedSlot = tag<Operation.Handle<void, { what: string; by: string }>>({
  label: "records.used",
});
