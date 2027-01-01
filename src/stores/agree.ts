import { capsule, operation } from "@tinkered/core";
import { z } from "zod/mini";

import { changePaper } from "./book";
import { bookSlot } from "./slots";

// What the servers of one store agree on, before the first call.

/** The key of all servers of one store: the first one brings it. */
const key = operation({
  label: "agree.key",
  input: z.object({ mine: z.string() }),
  depends: { changePaper },
  run: async ({ changePaper }, { input: { mine } }) => {
    const text = await changePaper.run({
      input: { name: "key", change: (was) => was ?? JSON.stringify(mine) },
    });
    return z.string().parse(JSON.parse(text));
  },
});

export const agree = capsule({
  label: "agree",
  config: { book: bookSlot.required },
  exports: { key },
});
