import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { capsule, operation, tag } from "@tinkered/core";
import { z } from "zod/mini";

import { serverName } from "./shapes";

// The sign-ins for the MCP servers: one file for each, that only you can read. Only the mediator reads
// them. They stay on the machine of the server.

const dir = tag<string>({ label: "keys.dir" });

const keyShape = z.string().check(z.regex(/^[\x21-\x7e]+$/));

const save = operation({
  label: "keys.save",
  input: z.object({ name: z.string(), key: z.string() }),
  depends: { dir: dir.required },
  run: async ({ dir }, { input: { name, key }, random }) => {
    if (!serverName.safeParse(name).success) return { kind: "bad name" } as const;
    const known = keyShape.safeParse(key.trim());
    if (!known.success) return { kind: "bad key" } as const;

    await mkdir(dir, { recursive: true, mode: 0o700 });
    await chmod(dir, 0o700);
    const half = join(dir, `.${random.uuid()}`);
    await writeFile(half, known.data, { mode: 0o600 });
    await rename(half, join(dir, name));
    return { kind: "saved" } as const;
  },
});

/** Read for each call, so a new sign-in works at once. None: the server gets no sign-in. */
const read = operation({
  label: "keys.read",
  input: z.object({ name: serverName }),
  depends: { dir: dir.required },
  run: ({ dir }, { input: { name } }) => readFile(join(dir, name), "utf8").catch(() => undefined),
});

export const keys = capsule({
  label: "keys",
  config: { dir: dir.required },
  exports: { save, read },
});
