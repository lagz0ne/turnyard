import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { capsule, operation, resource, tag } from "@tinkered/core";
import { z } from "zod/mini";

import type { Book } from "./slots";

// The book as files in one folder, for one server. Only you can read them.

const dir = tag<string>({ label: "papers.dir" });

/** A name such as "entity home topic/1" is one file, and never a path to another folder. */
const fileOf = operation({
  label: "papers.fileOf",
  input: z.object({ name: z.string() }),
  depends: { dir: dir.required },
  run: ({ dir }, { input: { name } }) => join(dir, `${name.replaceAll("/", " ")}.json`),
});

const read = operation({
  label: "papers.read",
  input: z.object({ name: z.string() }),
  depends: { fileOf },
  run: ({ fileOf }, { input }) => readFile(fileOf.run({ input }), "utf8").catch(() => undefined),
});

/** All of it or nothing: a reader never sees half a paper. */
const write = operation({
  label: "papers.write",
  input: z.object({ name: z.string(), text: z.string() }),
  depends: { dir: dir.required, fileOf },
  run: async ({ dir, fileOf }, { input: { name, text }, random }) => {
    const half = join(dir, `.${random.uuid()}`);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await writeFile(half, text, { mode: 0o600 });
    await rename(half, fileOf.run({ input: { name } }));
  },
});

const book = resource({
  label: "papers.book",
  depends: { read, write },
  factory: ({ read, write }): Book => {
    // One change at a time, or the second one would lose the first.
    let last: Promise<unknown> = Promise.resolve();
    return {
      read: (name) => read.run({ input: { name } }),
      write: ({ name, was, text }) => {
        const mine = last.then(async () => {
          if ((await read.run({ input: { name } })) !== was) return false;
          await write.run({ input: { name, text } });
          return true;
        });
        last = mine.catch(() => undefined);
        return mine;
      },
    };
  },
});

export const papers = capsule({
  label: "papers",
  config: { dir: dir.required },
  exports: { book },
});
