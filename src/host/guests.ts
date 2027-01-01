import { access, constants, realpath } from "node:fs/promises";

import { capsule, operation, tag } from "@tinkered/core";
import { z } from "zod/mini";

import { coders } from "./accounts";

// The agents that you bring yourself. Each one speaks ACP, and its program is on this machine. The
// file `turnyard.json` of a machine names them, so a server cannot name a file of another machine.

/** These names are ours. */
const OURS = [...coders, "script", "command"];

export const guestShape = z.strictObject({
  /** Its program, a path or a name, and what it needs to speak ACP: `["opencode", "acp"]`. It must
   * be one file that runs on Linux alone. */
  command: z.array(z.string()).check(z.minLength(1)),
  /** Whose kind of model calls it makes: those of Anthropic or those of OpenAI. */
  calls: z._default(z.enum(coders), "claude"),
  /** One of the models that it has. None: the one that it takes by itself. */
  model: z.optional(z.string()),
  /** What its program finds in its environment. `{url}` is the address of our gate, and `{pass}` the
   * key for it. A value that is not text goes in as JSON. */
  env: z._default(z.record(z.string(), z.json()), {}),
});

export type Guest = z.infer<typeof guestShape>;

export type Guests = Readonly<Record<string, Guest>>;

export const guestsShape = z
  .record(z.string().check(z.regex(/^[a-z0-9][a-z0-9-]*$/)), guestShape)
  .check(
    z.refine((all) => !OURS.some((name) => Object.hasOwn(all, name)), {
      error: `An agent cannot have one of these names: ${OURS.join(", ")}.`,
    }),
  );

const all = tag<Guests>({ label: "guests.all" });

/** Where a program is, by its name. Only a start file knows the paths. */
const which = tag<(name: string) => string | null>({ label: "guests.which" });

/** None: it is no agent of yours. */
const find = operation({
  label: "guests.find",
  input: z.object({ name: z.string() }),
  depends: { all: all.required },
  run: ({ all }, { input: { name } }) => (Object.hasOwn(all, name) ? all[name] : undefined),
});

/** An agent with the file of its program. */
const load = operation({
  label: "guests.load",
  input: z.object({ name: z.string() }),
  depends: { find, which: which.required },
  run: async ({ find, which }, { input: { name } }) => {
    const guest = find.run({ input: { name } });
    if (!guest) throw new Error(`There is no agent "${name}" in turnyard.json.`);

    const [program = "", ...args] = guest.command;
    const file = await realpath(which(program) ?? program).catch(() => undefined);
    const runs =
      file &&
      (await access(file, constants.X_OK)
        .then(() => true)
        .catch(() => false));
    if (!file || !runs) throw new Error(`The program "${program}" of ${name} is not here.`);
    return { ...guest, name, file, args };
  },
});

/** Each of your agents, with the file of its program. No file: it is not here. */
const list = operation({
  label: "guests.list",
  depends: { all: all.required, load },
  run: ({ all, load }) =>
    Promise.all(
      Object.keys(all).map(async (name) => {
        const got = await load.settle({ input: { name } });
        return { name, file: got.status === "success" ? got.value.file : undefined };
      }),
    ),
});

export const guests = capsule({
  label: "guests",
  config: { all: all.required, which: which.required },
  exports: { find, load, list },
});
