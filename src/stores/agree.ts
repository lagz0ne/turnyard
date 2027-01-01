import { capsule, operation } from "@tinkered/core";
import { z } from "zod/mini";

import { changePaper } from "./book";
import { bookSlot } from "./slots";

// What a server says to a store that others can use too, before its first call.

/** What a paper says. With no paper yet, ours counts. */
const first = operation({
  label: "agree.first",
  input: z.object({ name: z.string(), mine: z.string() }),
  depends: { changePaper },
  run: async ({ changePaper }, { input: { name, mine } }) => {
    const text = await changePaper.run({
      input: { name, change: (was) => was ?? JSON.stringify(mine) },
    });
    return z.string().parse(JSON.parse(text));
  },
});

/** The key of all servers of one store: the first one brings it. */
const key = operation({
  label: "agree.key",
  input: z.object({ mine: z.string() }),
  depends: { first },
  run: ({ first }, { input: { mine } }) => first.run({ input: { name: "key", mine } }),
});

/** One data folder for one store: it has the files of the threads. `folder` is the name of ours, and
 * the first one keeps the place. */
const folder = operation({
  label: "agree.folder",
  input: z.object({ mine: z.string() }),
  depends: { first },
  run: async ({ first }, { input: { mine } }) =>
    (await first.run({ input: { name: "folder", mine } })) === mine,
});

export const agree = capsule({
  label: "agree",
  config: { book: bookSlot.required },
  exports: { key, folder },
});
