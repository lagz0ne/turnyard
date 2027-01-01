import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { changePaper } from "@/stores/book";
import { bookSlot } from "@/stores/slots";

/** What a program wants to hear: a question waits, or a task is over. */
export const wantShape = z.enum(["question", "end"]);

const hookShape = z.object({
  id: z.string(),
  thread: z.string(),
  url: z.string(),
  want: z.array(wantShape),
  /** Who made it. */
  by: z.string(),
  /** It proves that a call is from us. */
  secret: z.string(),
  /** The last line that it knows. */
  told: z.number(),
  /** How often the next call failed, and when we try again. */
  failed: z.optional(z.object({ times: z.number(), next: z.number() })),
  /** We do not call it any more. */
  off: z.optional(z.boolean()),
});

export type Hook = z.infer<typeof hookShape>;

const hooksShape = z.array(hookShape);

export const readHooks = operation({
  label: "webhooks.readHooks",
  depends: { book: bookSlot.required },
  run: async ({ book }) => hooksShape.parse(JSON.parse((await book.read("webhooks")) ?? "[]")),
});

export const changeHooks = operation({
  label: "webhooks.changeHooks",
  input: z.object({ change: z.custom<(hooks: readonly Hook[]) => readonly Hook[]>() }),
  depends: { changePaper },
  run: async ({ changePaper }, { input: { change } }) => {
    await changePaper.run({
      input: {
        name: "webhooks",
        change: (text = "[]") => JSON.stringify(change(hooksShape.parse(JSON.parse(text)))),
      },
    });
  },
});
