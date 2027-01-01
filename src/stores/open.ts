import { chmod, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { createScope, operation } from "@tinkered/core";
import { z } from "zod/mini";

import { agree } from "./agree";
import { memory } from "./memory";
import { nats } from "./nats";
import { papers } from "./papers";
import { postgres } from "./postgres";
import { sqlite } from "./sqlite";

/** A word that only this folder has. The first start makes it. */
const ownWord = operation({
  label: "stores.ownWord",
  input: z.object({ file: z.string() }),
  run: async (_, { input: { file }, random }) => {
    await writeFile(file, random.uuid(), { flag: "wx", mode: 0o600 }).catch(() => undefined);
    await chmod(file, 0o600);
    return (await readFile(file, "utf8")).trim();
  },
});

/** The stores of a server: files in its folder, or Postgres and NATS. */
export const openStores = operation({
  label: "stores.open",
  input: z.object({
    home: z.string(),
    postgres: z.optional(z.string()),
    nats: z.optional(z.string()),
  }),
  depends: { ownWord },
  run: async ({ ownWord }, { input, signal }) => {
    const { home } = input;
    const keyFile = join(home, "key");
    const mine = await ownWord.run({ input: { file: keyFile } });
    const line = input.nats === undefined ? memory() : nats({ url: input.nats });
    const { live } = line;
    if (input.postgres === undefined) {
      const store = sqlite({ file: join(home, "turnyard.db") });
      const paper = papers({ dir: home });
      return { key: mine, store, book: paper.book, live, stores: [store, paper, line] };
    }

    const store = postgres({ url: input.postgres });
    const { book } = store;
    const asks = agree({ book });
    const scope = createScope({ signal, capsules: [store, asks] });
    await scope.run(store.prepare);

    const folder = await ownWord.run({ input: { file: join(home, "folder") } });
    if (!(await scope.run(asks.folder, { input: { mine: folder } }))) {
      throw new Error("Another Turnyard uses this Postgres already, with another folder.");
    }
    const key = await scope.run(asks.key, { input: { mine } });
    // The commands on this machine read it here.
    await writeFile(keyFile, key, { mode: 0o600 });
    await scope.close();
    return { key, store, book, live, stores: [store, line] };
  },
});
