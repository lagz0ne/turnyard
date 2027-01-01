import { capsule, operation, resource, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import { nameShape, type Sums, sumsShape } from "./shape";
import { addOne, addUp } from "./sums";

/** Takes what was counted since the last time. */
const keepSlot = tag<Operation.Handle<Promise<unknown>, { sums: Sums }>>({
  label: "numbers.keep",
});

/** How often it hands over what it counted. A stop that is hard loses so much. */
const EACH = 60_000;

/** What nobody took yet. */
const memory = resource({
  label: "numbers.memory",
  factory: (): { sums: Sums } => ({ sums: {} }),
});

const count = operation({
  label: "numbers.countOne",
  input: z.object({ name: nameShape, value: z.number() }),
  depends: { memory, addOne },
  run: ({ memory, addOne }, { input }) => {
    memory.sums = addOne.run({ input: { sums: memory.sums, ...input } });
  },
});

/** Another machine counted these. */
const add = operation({
  label: "numbers.add",
  input: z.object({ sums: sumsShape }),
  depends: { memory, addUp },
  run: async ({ memory, addUp }, { input: { sums } }) => {
    memory.sums = addUp.run({ input: { many: [memory.sums, sums] } });
  },
});

const handOver = operation({
  label: "numbers.handOver",
  depends: { memory, keep: keepSlot.required, addUp },
  run: async ({ memory, keep, addUp }) => {
    const { sums } = memory;
    if (!Object.keys(sums).length) return;

    memory.sums = {};
    const got = await keep.settle({ input: { sums } });
    // Nobody took them. They go with the next ones.
    if (got.status !== "success") {
      memory.sums = addUp.run({ input: { many: [sums, memory.sums] } });
    }
  },
});

/** Counts for a server, or for a machine that gives its numbers to a server. */
export const numbers = capsule({
  label: "numbers",
  config: { keep: keepSlot.required },
  exports: { count, add },
  hooks: {
    async start({ next, settle, closing, clock, defer }) {
      await next();
      const works = { role: "worker", explain: "Keeps the numbers" } as const;
      const loop = async () => {
        while (!closing.aborted) {
          await clock.sleep(EACH, closing).catch(() => undefined);
          await settle(handOver, {}, works);
        }
      };
      const looping = loop();
      defer(async () => {
        await looping;
      });
    },
  },
});
