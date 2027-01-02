import { type Operation, tag } from "@tinkered/core";
import { z } from "zod/mini";

import type { Caller } from "@/host/wishes";

// A secret is a password or a key that an agent can use and never sees. In its container there is only a
// stand-in: a text that opens nothing. The real one goes in on the way out, and only for its addresses.

/** An agent finds the stand-in under this name in its environment. So no name that a program needs. */
const TAKEN =
  /^(PATH|HOME|USER|SHELL|LANG|TERM|PWD|TMPDIR|CI|(HTTP|HTTPS|NO|ALL)_PROXY|(LC|LD|DYLD|BUN|SSL|CURL|REQUESTS|ANTHROPIC|CLAUDE|OPENAI|CODEX|TURNYARD|NPM_CONFIG|GIT(?!_TOKEN$|_PASSWORD$)|NODE(?!_AUTH_TOKEN$))_.*)$/;

export const nameShape = z.string().check(
  z.regex(/^[A-Z][A-Z0-9_]{1,63}$/, {
    error: "The name has only big letters, numbers and _, such as SHOP_KEY.",
  }),
  z.refine((name) => !TAKEN.test(name), { error: "Programs use this name already." }),
);

/** As in `hosts` of a project: HTTPS, and another port with its number. */
export const hostShape = z.string().check(
  z.regex(/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+(:[1-9]\d{0,4})?$/, {
    error: "It needs the name of a host, such as api.shop.example, with no https:// and no path.",
  }),
);

/** A short one stands in other words too, and would hide them. */
const textShape = z
  .string()
  .check(
    z.minLength(8, { error: "It has fewer than 8 characters." }),
    z.maxLength(16_384, { error: "It is too long." }),
    z.regex(/^[\x20-\x7e]+$/, { error: "It needs one line of plain characters." }),
  );

/** What a person says about a secret. With no text, the old one stays. */
export const newShape = z.object({
  name: nameShape,
  text: z.optional(textShape),
  hosts: z.array(hostShape).check(z.minLength(1, { error: "It needs at least one address." })),
  projects: z.array(z.string()).check(z.minLength(1, { error: "It needs at least one project." })),
});

export type NewSecret = z.infer<typeof newShape>;

/** Where the real text is. */
const valueShape = z.discriminatedUnion("from", [
  z.object({ from: z.literal("turnyard"), text: z.string() }),
]);

export const secretShape = z.object({
  hosts: z.array(z.string()),
  projects: z.array(z.string()),
  /** It stays the same for ever: an agent can have it in its old words. */
  standIn: z.string(),
  value: valueShape,
  /** You said yes to these threads. */
  threads: z.array(z.string()),
  by: z.string(),
  at: z.number(),
});

export type Secret = z.infer<typeof secretShape>;

/** What you see of a secret. Never its text. */
export const listedShape = z.object({
  name: z.string(),
  ...z.pick(secretShape, { hosts: true, projects: true, threads: true, by: true, at: true }).shape,
});

export type Listed = z.infer<typeof listedShape>;

/** What an agent knows of a secret. */
export const mineShape = z.object({
  name: z.string(),
  hosts: z.array(z.string()),
  standIn: z.string(),
  /** false: a person must say yes first. */
  isOpen: z.boolean(),
});

export type Mine = z.infer<typeof mineShape>;

/** The secrets that a thread can use now. */
export const mineSlot = tag<Operation.Handle<Promise<readonly Mine[]>, { who: Caller }>>({
  label: "secrets.mine",
});

/** One request of an agent to an address that has a secret. */
export const requestShape = z.object({
  /** With its port, when that is not 443. */
  host: z.string(),
  method: z.string(),
  /** With the search. */
  path: z.string(),
  headers: z.array(z.tuple([z.string(), z.string()])),
});

export type Asked = z.infer<typeof requestShape> & {
  readonly who: Caller;
  readonly body: Uint8Array<ArrayBuffer>;
  readonly until: AbortSignal;
};

/** The names of our two calls in a thread. */
export const USE = "use secret";
export const NEW = "new secret";

/** What such a call carries. */
export const wishShape = z.object({
  project: z.string(),
  thread: z.string(),
  hosts: z.array(z.string()),
});

/** The answer, or the secret that needs your yes first. */
export type Sent =
  | { readonly kind: "got"; readonly got: Response }
  | { readonly kind: "ask"; readonly name: string; readonly hosts: readonly string[] };

/** What a surface asks before words go into a thread. It answers why they must not. None: they can. */
export const guardSlot = tag<Operation.Handle<Promise<string | undefined>, { text: string }>>({
  label: "secrets.guard",
});

export const sendSlot = tag<Operation.Handle<Promise<Sent>, Asked>>({ label: "secrets.send" });
