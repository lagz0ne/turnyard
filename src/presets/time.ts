import { operation } from "@tinkered/core";
import { z } from "zod/mini";

const SIZES = { m: 60_000, h: 3_600_000, d: 86_400_000 } as const;

/** A time as a preset writes it, such as `10m`, in milliseconds. With `none` it never ends. */
export const msOf = operation({
  label: "presets.msOf",
  input: z.string(),
  run: (_, { input }) => {
    const size = Object.entries(SIZES).find(([unit]) => input.endsWith(unit));
    return size ? Number.parseInt(input) * size[1] : Infinity;
  },
});
