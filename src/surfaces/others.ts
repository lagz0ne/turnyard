import { operation } from "@tinkered/core";
import { z } from "zod/mini";

// What other people wrote where a task comes from. An agent gets it as information.

/** An agent gets at most this many letters from other people. */
const LONG = 20_000;

const quote = operation({
  label: "others.quote",
  input: z.object({ by: z.string(), text: z.string() }),
  run: (_, { input: { by, text } }) =>
    `${by} wrote:\n${text
      .slice(0, LONG)
      .split("\n")
      .map((line) => `> ${line}`.trimEnd())
      .join("\n")}`,
});

/** Each one as a quote. The newest ones stay when there are many. */
export const quotes = operation({
  label: "others.quotes",
  /** The oldest first. */
  input: z.array(z.object({ by: z.string(), text: z.string() })),
  depends: { quote },
  run: ({ quote }, { input }) => {
    const parts: string[] = [];
    let left = LONG;

    for (const one of input.toReversed()) {
      const part = quote.run({ input: one });
      left -= part.length;
      if (left < 0 && parts.length) break;
      parts.unshift(part);
    }
    return parts;
  },
});
