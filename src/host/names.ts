import { createHash } from "node:crypto";

import { operation } from "@tinkered/core";
import { z } from "zod/mini";

// A thread can have any name, also "..". These are the names of its files.

/** The name of its saves, and of the folder with the files that you gave it. */
export const signOf = operation({
  label: "host.signOf",
  input: z.object({ id: z.string() }),
  run: (_, { input: { id } }) => {
    const hex = Buffer.from(id).toString("hex");
    if (hex.length <= 200) return hex;
    // No file can have such a long name.
    return `${hex.slice(0, 100)}-${createHash("sha256").update(id).digest("hex")}`;
  },
});

/** The name of its folders. After each move it gets a new one, so a thread that comes back does not find
 * its old files. */
export const dirOf = operation({
  label: "host.dirOf",
  input: z.object({ id: z.string(), moves: z.optional(z.number()) }),
  run: (_, { input: { id, moves } }) => {
    const name = encodeURIComponent(id).replaceAll(".", "%2E");
    return moves === undefined ? name : `${name}+${moves}`;
  },
});
