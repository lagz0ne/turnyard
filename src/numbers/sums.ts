import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { nameShape, type Sum, type Sums } from "./shape";

/** Each step is so much larger than the one before it. So a time is right to a tenth or so. */
const STEP = Math.log(1.2);

const none: Sum = { n: 0, all: 0, steps: {} };

/** One more value. */
export const addOne = operation({
  label: "numbers.addOne",
  input: z.object({ sums: z.custom<Sums>(), name: nameShape, value: z.number() }),
  run: (_, { input: { sums, name, value } }): Sums => {
    const { n, all, steps } = sums[name] ?? none;
    const step = String(value < 1 ? -1 : Math.floor(Math.log(value) / STEP));
    const more = { ...steps, [step]: (steps[step] ?? 0) + 1 };
    return { ...sums, [name]: { n: n + 1, all: all + value, steps: more } };
  },
});

/** All values of some sums together. */
export const addUp = operation({
  label: "numbers.addUp",
  input: z.object({ many: z.custom<readonly Sums[]>() }),
  run: (_, { input: { many } }): Sums => {
    const sum: Sums = {};
    for (const name of nameShape.options) {
      const parts = many.flatMap((one) => one[name] ?? []);
      if (!parts.length) continue;

      const steps: Record<string, number> = {};
      for (const [step, n] of parts.flatMap((one) => Object.entries(one.steps))) {
        steps[step] = (steps[step] ?? 0) + n;
      }
      const n = parts.reduce((all, one) => all + one.n, 0);
      sum[name] = { n, all: parts.reduce((all, one) => all + one.all, 0), steps };
    }
    return sum;
  },
});

/** So many of 100 values are not larger than this. */
export const upTo = operation({
  label: "numbers.upTo",
  input: z.object({ sum: z.custom<Sum>(), of100: z.number() }),
  run: (_, { input: { sum, of100 } }) => {
    const steps = Object.entries(sum.steps)
      .map(([step, n]) => ({ step: Number(step), n }))
      .toSorted((a, b) => a.step - b.step);
    let left = (sum.n * of100) / 100;
    for (const { step, n } of steps) {
      left -= n;
      // The middle of the step.
      if (left <= 0) return step < 0 ? 0 : Math.exp((step + 0.5) * STEP);
    }
    return 0;
  },
});
