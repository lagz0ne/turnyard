import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { capsule, operation, tag } from "@tinkered/core";
import { z } from "zod/mini";

// The sign-ins of this machine: one file for each account, that only you can read. Only the gate
// reads them, and only for a call that it lets through.

const dir = tag<string>({ label: "accounts.dir" });

/** A name is a file name too, so it can be no path. */
const nameShape = z.string().check(z.regex(/^[a-z0-9][a-z0-9-]*$/i));

/** An API key, or what `claude setup-token` prints. */
const tokenShape = z.string().check(z.regex(/^sk-ant-(api|oat)[\w-]+$/));

const save = operation({
  label: "accounts.save",
  input: z.object({ name: z.string(), token: z.string() }),
  depends: { dir: dir.required },
  run: async ({ dir }, { input: { name, token }, random }) => {
    if (!nameShape.safeParse(name).success) return { kind: "bad name" } as const;
    if (!tokenShape.safeParse(token.trim()).success) return { kind: "bad token" } as const;

    await mkdir(dir, { recursive: true, mode: 0o700 });
    const half = join(dir, `.${random.uuid()}`);
    await writeFile(half, token.trim(), { mode: 0o600 });
    await rename(half, join(dir, name));
    return { kind: "saved" } as const;
  },
});

/** Read for each call, so a new sign-in works at once. */
const read = operation({
  label: "accounts.read",
  input: z.object({ name: nameShape }),
  depends: { dir: dir.required },
  run: ({ dir }, { input: { name } }) =>
    readFile(join(dir, name), "utf8").catch(() => {
      throw new Error(`Nobody signed in to "${name}" here. Run: turnyard login ${name}`);
    }),
});

export const accounts = capsule({
  label: "accounts",
  config: { dir: dir.required },
  exports: { save, read },
});
