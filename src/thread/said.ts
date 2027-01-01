import { z } from "zod/mini";

// What a person says to a thread that is there.

/** An answer without who gave it. The server knows that from the sign-in of a page. */
const given = { kind: z.literal("answer"), question: z.string(), value: z.string() };

const orders = [
  /** `all`: the threads that it started stop too. */
  z.object({ kind: z.literal("stop"), all: z.optional(z.boolean()) }),
  z.object({ kind: z.literal("go") }),
  z.object({
    kind: z.literal("edit"),
    task: z.string(),
    text: z.string().check(z.minLength(1)),
  }),
  z.object({ kind: z.literal("move"), task: z.string(), before: z.optional(z.string()) }),
  z.object({ kind: z.literal("drop"), task: z.string() }),
  z.object({ kind: z.literal("use"), account: z.string().check(z.minLength(1)) }),
  z.object({ kind: z.literal("on"), host: z.string().check(z.minLength(1)) }),
] as const;

export const saidShape = z.discriminatedUnion("kind", [
  z.object({ ...given, by: z.string() }),
  ...orders,
]);

export type Said = z.infer<typeof saidShape>;

/** The same from a page. */
export const tapShape = z.discriminatedUnion("kind", [z.object(given), ...orders]);

export type Tap = z.infer<typeof tapShape>;
