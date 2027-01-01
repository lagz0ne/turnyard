import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { bookSlot } from "./slots";

/** Changes a paper from what it says now, and answers the new one. When somebody else was first, it
 * starts again from the new words: so `change` can run more than once. */
export const changePaper = operation({
  label: "stores.changePaper",
  input: z.object({
    name: z.string(),
    change: z.custom<(text: string | undefined) => string | Promise<string>>(),
  }),
  depends: { book: bookSlot.required },
  run: async ({ book }, { input: { name, change } }) => {
    for (;;) {
      const was = await book.read(name);
      const text = await change(was);
      if (text === was || (await book.write({ name, was, text }))) return text;
    }
  },
});
