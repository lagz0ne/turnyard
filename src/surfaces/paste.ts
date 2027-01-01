import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { text } from "node:stream/consumers";

import { capsule, operation } from "@tinkered/core";
import { z } from "zod/mini";

// How the command line takes a secret: from the keyboard, or from the program in front of it.

const take = operation({
  label: "paste.take",
  input: z.object({
    what: z.string(),
    from: z.custom<NodeJS.ReadableStream>(),
    to: z.custom<{ readonly write: (text: string) => unknown }>(),
    keyboard: z.boolean(),
  }),
  run: async (_, { input: { what, from, to, keyboard }, signal }) => {
    if (!keyboard) return text(from);
    to.write(`Paste ${what}. You will not see it.\n`);

    // The screen does not get what you type.
    const output = new Writable({ write: (_part, _code, done) => done() });
    const line = createInterface({ input: from, output, terminal: true });
    const given = await line.question("", { signal });

    line.close();
    return given;
  },
});

export const paste = capsule({ label: "paste", exports: { take } });
