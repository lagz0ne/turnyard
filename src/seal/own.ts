import { chmod, link, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { operation } from "@tinkered/core";
import { z } from "zod/mini";

/** The seal of this folder: the one that you gave, or the file `seal`. The first one that needs it makes
 * the file, and all others get the same. */
export const ownSeal = operation({
  label: "seal.own",
  input: z.object({ home: z.string(), given: z.optional(z.string()) }),
  run: async (_, { input: { home, given }, random }) => {
    if (given !== undefined) return given;

    const file = join(home, "seal");
    const known = await readFile(file, "utf8").catch(() => undefined);
    if (known !== undefined) return known.trim();

    await mkdir(home, { recursive: true, mode: 0o700 });
    const half = join(home, `.${random.uuid()}`);
    const fresh = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
    await writeFile(half, `${fresh}\n`, { mode: 0o600 });
    await chmod(half, 0o600);
    // Somebody else can be first. Then that one counts.
    await link(half, file).catch(() => undefined);
    await rm(half);
    return (await readFile(file, "utf8")).trim();
  },
});
