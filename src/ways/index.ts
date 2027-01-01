import { operation } from "@tinkered/core";
import { z } from "zod/mini";

// A way of working is a thread whose agent reads one of our texts first. The queue does not know it: for
// the queue, it is a task like each other one.

export const wayShape = z.enum(["project-chat", "mission"]);

export type Way = z.infer<typeof wayShape>;

/** The words of the first task, with the way that its agent takes. */
export const inWay = operation({
  label: "ways.inWay",
  input: z.object({ text: z.string(), way: z.optional(wayShape) }),
  run: (_, { input: { text, way } }) =>
    way === undefined
      ? text
      : `${text}\n\n(Read "${way}" first, with the tool "way" of turnyard, and work like that in this thread.)`,
});
