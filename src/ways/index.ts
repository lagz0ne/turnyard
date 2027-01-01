import { operation } from "@tinkered/core";
import { z } from "zod/mini";

// A way of working is a thread whose agent reads one of our texts first. The queue does not know it: for
// the queue, it is a task like each other one.

export const wayShape = z.enum(["project-chat", "mission"]);

export type Way = z.infer<typeof wayShape>;

/** The words of the first task, with the way that its agent takes. A new session has the text of the
 * way from its start, but one that is there already has not. */
export const inWay = operation({
  label: "ways.inWay",
  input: z.object({ text: z.string(), way: z.optional(wayShape) }),
  run: (_, { input: { text, way } }) =>
    way === undefined
      ? text
      : `${text}\n\n(Work in the way "${way}" in this thread. When you do not have its text, read it first with the tool "way" of turnyard.)`,
});
