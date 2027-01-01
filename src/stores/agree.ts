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

/** All servers of one store have the same seal. Another one cannot open this paper. */
const check = operation({
  label: "agree.check",
  depends: { changePaper },
  run: async ({ changePaper }) => {
    const empty = JSON.stringify([]);
    await changePaper.run({ input: { name: "seal", change: (was) => was ?? empty } });
  },
});

/** This server has no seal for all servers, and another one closed the papers with it. */
const mustBeOpen = operation({
  label: "agree.mustBeOpen",
  depends: { book: bookSlot.required },
  run: async ({ book }) => {
    if ((await book.read("seal")) === undefined) return;
    throw new Error("The other servers have a seal. Give this one the same TURNYARD_SEAL.");
  },
});

export const agree = capsule({
  label: "agree",
  config: { book: bookSlot.required },
  exports: { key, check, mustBeOpen },
});
