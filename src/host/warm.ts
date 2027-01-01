import { createReadStream } from "node:fs";
import { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";

import { capsule, operation, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import { WARM } from "@/thread/numbers";

import { coders, type Coder } from "./accounts";

// The program of an agent is a file of some 300 MB. Linux forgets it when a machine is busy, and a
// start then reads it in small pieces: on a slow disk that takes half a minute. So the host reads it
// again each minute, which costs nothing while Linux still has it.

/** The file of its program. None: it is not ours to read. */
type FileOf = Operation.Handle<Promise<string | undefined>, void>;

const claudeSlot = tag<FileOf>({ label: "warm.claude" });
const codexSlot = tag<FileOf>({ label: "warm.codex" });

const needsSlot = tag<Operation.Handle<{ accounts: string[] }, void>>({ label: "warm.needs" });

/** The agents that these accounts work in. */
const worksSlot = tag<Operation.Handle<Promise<readonly Coder[]>, { names: string[] }>>({
  label: "warm.works",
});

/** Reads a file to its end, and keeps nothing of it. */
const readAll = operation({
  label: "warm.readAll",
  input: z.object({ file: z.string() }),
  run: async (_, { input: { file }, signal }) => {
    let bytes = 0;
    const nothing = new Writable({
      write: (piece: Uint8Array, _encoding, done) => {
        bytes += piece.length;
        done();
      },
    });
    await pipeline(createReadStream(file, { highWaterMark: 1024 * 1024 }), nothing, { signal });
    return bytes;
  },
});

/** Reads the program of each agent that a project can use. */
const round = operation({
  label: "warm.round",
  depends: {
    claude: claudeSlot.required,
    codex: codexSlot.required,
    needs: needsSlot.required,
    works: worksSlot.required,
    readAll,
  },
  run: async ({ needs, works, readAll, ...files }, { signal }) => {
    const used = await works.run({ input: { names: needs.run().accounts } });
    const read: { agent: Coder; bytes: number }[] = [];
    for (const agent of coders.filter((one) => used.includes(one))) {
      const found = await files[agent].settle();
      // Nobody got this agent yet. The look at the machine says so.
      if (found.status !== "success" || found.value === undefined) continue;

      const got = await readAll.settle({ input: { file: found.value }, signal });
      if (got.status === "success") read.push({ agent, bytes: got.value });
    }
    return read;
  },
});

export const warm = capsule({
  label: "warm",
  config: {
    claude: claudeSlot.required,
    codex: codexSlot.required,
    /** The accounts of all projects. */
    needs: needsSlot.required,
    works: worksSlot.required,
  },
  exports: { round },
  hooks: {
    async start({ next, settle, closing, clock, log, defer }) {
      await next();
      const reads = { role: "worker", explain: "Keeps the agents in memory" } as const;

      const reading = async () => {
        while (!closing.aborted) {
          const got = await settle(round, { signal: closing }, reads);
          if (got.status === "failed") log.warn("warm: a round broke");
          await clock.sleep(WARM, closing).catch(() => undefined);
        }
      };
      const loop = reading();
      defer(async () => {
        await loop;
      });
    },
  },
});
