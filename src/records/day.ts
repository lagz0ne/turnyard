import { operation } from "@tinkered/core";
import { z } from "zod/mini";

/** The name of the paper with the records of this day. */
export const nameOf = operation({
  label: "records.nameOf",
  input: z.object({ at: z.number() }),
  run: (_, { input: { at } }) => `records-${new Date(at).toISOString().slice(0, 10)}`,
});
