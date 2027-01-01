import { readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { closeSlot, openSlot } from "./slots";

const START = "sealed";

/** Writes a closed file. A reader sees the old one or the new one, never a half. */
export const writeClosed = operation({
  label: "seal.writeClosed",
  input: z.object({ path: z.string(), name: z.string(), text: z.string() }),
  depends: { close: closeSlot.required },
  run: async ({ close }, { input: { path, name, text }, random }) => {
    const half = join(dirname(path), `.${random.uuid()}`);
    await writeFile(half, await close.run({ input: { name, text } }), { mode: 0o600 });
    await rename(half, path);
  },
});

/** Reads a closed file. One from before, that nobody closed, is closed now. None: there is no file. */
export const readClosed = operation({
  label: "seal.readClosed",
  input: z.object({ path: z.string(), name: z.string() }),
  depends: { open: openSlot.required, writeClosed },
  run: async ({ open, writeClosed }, { input: { path, name } }) => {
    const text = await readFile(path, "utf8").catch(() => undefined);
    if (text === undefined) return undefined;
    if (text.startsWith(START)) return open.run({ input: { name, text } });

    await writeClosed.run({ input: { path, name, text } });
    return text;
  },
});
