import { chmod, mkdir } from "node:fs/promises";
import { join } from "node:path";

import { capsule, operation, tag } from "@tinkered/core";
import { z } from "zod/mini";

import { readClosed, writeClosed } from "@/seal/files";
import { closeSlot, openSlot } from "@/seal/slots";

import { serverName } from "./shapes";

// The sign-ins for the MCP servers: one closed file for each. Only the mediator reads
// them. They stay on the machine of the server.

const dir = tag<string>({ label: "keys.dir" });

const keyShape = z.string().check(z.regex(/^[\x21-\x7e]+$/));

const save = operation({
  label: "keys.save",
  input: z.object({ name: z.string(), key: z.string() }),
  depends: { dir: dir.required, writeClosed },
  run: async ({ dir, writeClosed }, { input: { name, key } }) => {
    if (!serverName.safeParse(name).success) return { kind: "bad name" } as const;
    const known = keyShape.safeParse(key.trim());
    if (!known.success) return { kind: "bad key" } as const;

    await mkdir(dir, { recursive: true, mode: 0o700 });
    await chmod(dir, 0o700);
    const path = join(dir, name);
    await writeClosed.run({ input: { path, name: `servers/${name}`, text: known.data } });
    return { kind: "saved" } as const;
  },
});

/** Read for each call, so a new sign-in works at once. None: the server gets no sign-in. */
const read = operation({
  label: "keys.read",
  input: z.object({ name: serverName }),
  depends: { dir: dir.required, readClosed },
  run: ({ dir, readClosed }, { input: { name } }) =>
    readClosed.run({ input: { path: join(dir, name), name: `servers/${name}` } }),
});

export const keys = capsule({
  label: "keys",
  config: { dir: dir.required, close: closeSlot.required, open: openSlot.required },
  exports: { save, read },
});
