import { access, constants, realpath } from "node:fs/promises";

import { capsule, operation, resource, tag } from "@tinkered/core";
import { z } from "zod/mini";

import { coders } from "./accounts";

// The agents that you bring yourself. Each one speaks ACP, and its program is on this machine. The
// file `turnyard.json` of a machine names them, so a server cannot name a file of another machine.

/** These names are ours. */
const OURS = [...coders, "loop", "script", "command"];

export const guestShape = z.strictObject({
  /** Its program, a path or a name, and what it needs to speak ACP: `["opencode", "acp"]`. It must
   * be one file that runs on Linux alone. */
  command: z.array(z.string()).check(z.minLength(1)),
  /** Whose kind of model calls it makes: those of Anthropic or those of OpenAI. */
  calls: z._default(z.enum(coders), "claude"),
  /** One of the models that it has. None: the one that it takes by itself. */
  model: z.optional(z.string()),
  /** What its program finds in its environment. `{url}` is the address of our gate, `{pass}` the
   * key for it, and `{model}` its model. `{skills}` are the names of the skills that it may use, with a
   * comma between two of them, or "any". A value that is not text goes in as JSON. */
  env: z._default(z.record(z.string(), z.json()), {}),
});

export type Guest = z.infer<typeof guestShape>;

export type Guests = Readonly<Record<string, Guest>>;

/** Another name for an agent, with its model. So a preset says "strong", and you say here what it is. */
const namedShape = z.strictObject({ agent: z.string(), model: z.optional(z.string()) });

export type Named = z.infer<typeof namedShape>;

/** Our own small agent with a model of another maker. Its provider has OpenAI's form of calls, as most of
 * them have. */
const loopShape = z.strictObject({
  agent: z.literal("loop"),
  model: z.string(),
  calls: z.literal("codex"),
  /** So many tokens this model can read. Before that, the agent makes its session short. */
  context: z.int().check(z.minimum(16_000)),
});

export type Loop = z.infer<typeof loopShape>;

const oneShape = z.union([guestShape, loopShape, namedShape], {
  error:
    "It needs `command` for a program of yours, or `agent` for another name of an agent. `loop` can have `model`, `calls: codex` and `context`, all three.",
});

const allShape = z.record(z.string().check(z.regex(/^[a-z0-9][a-z0-9-]*$/)), oneShape).check(
  z.refine((all) => !OURS.some((name) => Object.hasOwn(all, name)), {
    error: `An agent cannot have one of these names: ${OURS.join(", ")}.`,
  }),
  z.refine(
    (all) =>
      Object.values(all).every((one) => {
        if ("command" in one || OURS.includes(one.agent)) return true;
        const other = Object.hasOwn(all, one.agent) ? all[one.agent] : undefined;
        return other !== undefined && "command" in other;
      }),
    { error: "`agent` must be one that comes with Turnyard, or one with a `command` here." },
  ),
);

/** Your programs, our own agent with other models, and the other names that you gave. */
export const guestsShape = z.pipe(
  allShape,
  z.transform((all) => {
    const each = Object.entries(all);
    const yours = each.flatMap(([name, one]) => ("command" in one ? [[name, one] as const] : []));
    const loops = each.flatMap(([name, one]) => ("context" in one ? [[name, one] as const] : []));
    const named = each.flatMap(([name, one]) =>
      "command" in one || "context" in one ? [] : [[name, one] as const],
    );
    return {
      yours: Object.fromEntries(yours),
      loops: Object.fromEntries(loops),
      named: Object.fromEntries(named),
    };
  }),
);

const yours = tag<Guests>({ label: "guests.yours" });

/** Our own small agent: how it starts, its model, and the other names with other models. None: it is not
 * on this machine. */
const own = tag<{
  readonly command: string[] | undefined;
  readonly model: string;
  readonly loops: Readonly<Record<string, Loop>>;
}>({ label: "guests.own" });

/** Our own agent comes in the same way as yours. */
const all = resource({
  label: "guests.all",
  depends: { yours: yours.required, own: own.required },
  factory: ({ yours, own: { command, model, loops } }): Guests => {
    if (!command) return yours;

    const env = {
      TURNYARD_LOOP_URL: "{url}",
      TURNYARD_LOOP_PASS: "{pass}",
      TURNYARD_LOOP_MODEL: "{model}",
      TURNYARD_LOOP_SKILLS: "{skills}",
      TURNYARD_LOOP_LIMIT: "{maxContext}",
    };
    const others = Object.entries(loops).map(([name, { model, calls, context }]) => {
      const more = { TURNYARD_LOOP_CALLS: calls, TURNYARD_LOOP_CONTEXT: String(context) };
      return [name, { command, calls, model, env: { ...env, ...more } }] as const;
    });
    const mine = {
      command,
      calls: "claude",
      model,
      env: { ...env, TURNYARD_LOOP_CALLS: "claude" },
    };
    return { ...yours, ...Object.fromEntries(others), loop: { ...mine, calls: "claude" } };
  },
});

/** Where a program is, by its name. Only a start file knows the paths. */
const which = tag<(name: string) => string | null>({ label: "guests.which" });

/** None: it is no agent of yours. */
const find = operation({
  label: "guests.find",
  input: z.object({ name: z.string() }),
  depends: { all },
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
  depends: { all, load },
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
  config: { all: yours.required, own: own.required, which: which.required },
  exports: { find, load, list },
});
