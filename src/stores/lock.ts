import { Database } from "bun:sqlite";

import { capsule, resource, tag } from "@tinkered/core";

const file = tag<string>({ label: "lock.file" });

/** The lock goes away with its program, also after a crash. */
const held = resource({
  label: "lock.held",
  depends: { file },
  factory: ({ file }, { defer }) => {
    const db = new Database(file, { create: true });
    defer(() => db.close());
    try {
      db.run("BEGIN EXCLUSIVE");
    } catch {
      throw new Error(`Another Turnyard uses this folder already (${file}).`);
    }
    return true;
  },
});

/** One server for one data folder: two would give the same thread to two hosts. */
export const lock = capsule({
  label: "lock",
  config: { file: file.required },
  hooks: {
    async start({ load, next }) {
      await load(held, { role: "state", explain: "Keeps other servers out of the folder" });
      await next();
    },
  },
});
