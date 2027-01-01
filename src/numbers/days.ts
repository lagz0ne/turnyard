import { capsule, operation } from "@tinkered/core";
import { z } from "zod/mini";

import { changePaper } from "@/stores/book";
import { bookSlot } from "@/stores/slots";

import { DAYS, sumsShape } from "./shape";
import { addUp } from "./sums";

// The numbers of each day, for all servers, in one paper.

const PAPER = "numbers";
const DAY = 24 * 3600 * 1000;

const daysShape = z.record(z.string(), sumsShape);

const dayOf = operation({
  label: "numbers.dayOf",
  input: z.object({ at: z.number() }),
  run: (_, { input: { at } }) => new Date(at).toISOString().slice(0, 10),
});

/** Adds these to the numbers of today. */
const keep = operation({
  label: "numbers.keepDay",
  input: z.object({ sums: sumsShape }),
  depends: { changePaper, dayOf, addUp },
  run: async ({ changePaper, dayOf, addUp }, { input: { sums }, clock }) => {
    const now = clock.currentTimeMillis();
    const today = dayOf.run({ input: { at: now } });
    const oldest = dayOf.run({ input: { at: now - (DAYS - 1) * DAY } });

    const change = (text = "{}") => {
      const had = daysShape.parse(JSON.parse(text));
      const mine = addUp.run({ input: { many: [had[today] ?? {}, sums] } });
      const young = Object.entries(had).filter(([day]) => day >= oldest);
      return JSON.stringify({ ...Object.fromEntries(young), [today]: mine });
    };
    await changePaper.run({ input: { name: PAPER, change } });
  },
});

/** The last days together. One is today. */
const last = operation({
  label: "numbers.lastDays",
  input: z.object({ days: z.number() }),
  depends: { book: bookSlot.required, dayOf, addUp },
  run: async ({ book, dayOf, addUp }, { input: { days }, clock }) => {
    const had = daysShape.parse(JSON.parse((await book.read(PAPER)) ?? "{}"));
    const from = dayOf.run({ input: { at: clock.currentTimeMillis() - (days - 1) * DAY } });
    const many = Object.entries(had).flatMap(([day, sums]) => (day >= from ? [sums] : []));
    return addUp.run({ input: { many } });
  },
});

export const days = capsule({
  label: "days",
  config: { book: bookSlot.required },
  exports: { keep, last },
});
