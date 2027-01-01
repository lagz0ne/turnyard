import { capsule, operation } from "@tinkered/core";

import { bookSlot } from "@/stores/slots";
import { LEASE } from "@/thread/numbers";

import { restoredShape } from "./shape";

// What a server must know of the last restore when it starts.

const since = operation({
  label: "restore.since",
  depends: { book: bookSlot.required },
  run: async ({ book }) => {
    const text = await book.read("restored");
    if (text === undefined) return { until: 0, above: 0 };
    const { at, above } = restoredShape.parse(JSON.parse(text));
    return { until: at + LEASE, above };
  },
});

export const lastRestore = capsule({
  label: "last-restore",
  config: { book: bookSlot.required },
  exports: { since },
});
