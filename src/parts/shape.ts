import { z } from "zod/mini";

// What an agent can draw in its words: a block of code with the name of a part, and JSON in it. Tables,
// pictures, files and code changes are plain Markdown, so they need no part of ours.

const line = z.string().check(z.trim(), z.minLength(1));

/** You pick one, and the agent gets it as its next task. */
const choiceShape = z.object({
  ask: line,
  of: z.array(line).check(z.minLength(1), z.maxLength(12)),
});

const fieldShape = z.object({
  name: line,
  /** You pick one of these. None: you write. */
  of: z.optional(z.array(line).check(z.minLength(1), z.maxLength(50))),
  /** What is there at the start. */
  value: z.optional(z.string()),
  /** You can leave it empty. */
  maybe: z.optional(z.boolean()),
});

/** You fill in some fields, and send them together. */
const formShape = z.object({
  ask: line,
  fields: z.array(fieldShape).check(z.minLength(1), z.maxLength(12)),
});

export const shapes = { choice: choiceShape, form: formShape } as const;

export const nameShape = z.keyof(z.object(shapes));

/** The first part of some words is 0. */
type At = { readonly at: number };

export type Part =
  | ({ readonly kind: "choice" } & At & z.infer<typeof choiceShape>)
  | ({ readonly kind: "form" } & At & z.infer<typeof formShape>);

/** The words of an agent, cut at its parts. */
export type Piece =
  | { readonly kind: "words"; readonly text: string }
  | Part
  /** A part that still grows. */
  | { readonly kind: "open"; readonly name: Part["kind"] };
