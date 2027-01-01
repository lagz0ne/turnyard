import { chmod, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { createScope, operation } from "@tinkered/core";
import { z } from "zod/mini";

import { agree } from "./agree";
import { bucket, type Bucket } from "./bucket";
import { memory } from "./memory";
import { nats } from "./nats";
import { papers } from "./papers";
import { postgres } from "./postgres";
import { shelf } from "./shelf";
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

/** The files that each server can read, and a place for small notes. With one server, the notes are in
 * its folder. */
const openFiles = operation({
  label: "stores.openFiles",
  input: z.object({
    home: z.string(),
    at: z.optional(z.string()),
    s3: z.custom<Omit<Bucket, "bucket">>(),
  }),
  run: (_, { input: { home, at, s3 } }) => {
    if (at === undefined) {
      const own = shelf({ dir: home });
      return { objects: undefined, notes: own.objects, files: [own] };
    }

    const name = /^s3:\/\/(.+)$/.exec(at)?.[1];
    const files = name === undefined ? shelf({ dir: at }) : bucket({ at: { ...s3, bucket: name } });
    return { objects: files.objects, notes: files.objects, files: [files] };
  },
});

/** The stores of a server: files in its folder, or Postgres, NATS and an object store. */
export const openStores = operation({
  label: "stores.open",
  input: z.object({
    home: z.string(),
    postgres: z.optional(z.string()),
    nats: z.optional(z.string()),
    /** A folder that all servers see, or `s3://bucket`. */
    files: z.optional(z.string()),
    s3: z.custom<Omit<Bucket, "bucket">>(),
  }),
  depends: { ownWord, openFiles },
  run: async ({ ownWord, openFiles }, { input, signal }) => {
    const { home, files: at, s3 } = input;
    const { objects, notes, files } = openFiles.run({ input: { home, at, s3 } });
    const keyFile = join(home, "key");
    const mine = await ownWord.run({ input: { file: keyFile } });
    const line = input.nats === undefined ? memory() : nats({ url: input.nats });
    const { live } = line;
    if (input.postgres === undefined) {
      const store = sqlite({ file: join(home, "turnyard.db") });
      const paper = papers({ dir: home });
      return {
        key: mine,
        store,
        book: paper.book,
        live,
        objects,
        notes,
        place: undefined,
        stores: [store, paper, line, ...files],
      };
    }

    const store = postgres({ url: input.postgres });
    const { book } = store;
    const asks = agree({ book });
    const scope = createScope({ signal, capsules: [store, asks] });
    await scope.run(store.prepare);

    const folder = await ownWord.run({ input: { file: join(home, "folder") } });
    const key = await scope.run(asks.key, { input: { mine } });
    // The commands on this machine read it here.
    await writeFile(keyFile, key, { mode: 0o600 });
    await scope.close();
    const place = { folder, shares: objects !== undefined && input.nats !== undefined };
    return { key, store, book, live, objects, notes, place, stores: [store, line, ...files] };
  },
});
