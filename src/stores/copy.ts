import { capsule, operation, tag, type Operation } from "@tinkered/core";

import { bookSlot, type Load } from "./slots";

// Brings what a server has in its folder into Postgres, once. The folder stays as it is.

const everythingSlot = tag<Operation.Handle<Generator<Load, void>, void>>({
  label: "copy.everything",
});

const fillSlot = tag<Operation.Handle<Promise<boolean>, { loads: AsyncIterable<Load> }>>({
  label: "copy.fill",
});

/** The papers that go with the threads. Each server brings its key by itself. */
const PAPERS = [
  "phones",
  "links",
  "hosts",
  "codes",
  "github",
  "bridge",
  "messages",
  "keys",
  "webhooks",
  "slack",
  "slack-threads",
  "pauses",
];

const loads = operation({
  label: "copy.loads",
  depends: { everything: everythingSlot.required, book: bookSlot.required },
  run: async function* ({ everything, book }): AsyncGenerator<Load, void> {
    yield* everything.run();
    for (const name of PAPERS) {
      const says = await book.read(name);
      if (says !== undefined) yield { table: "papers", rows: [{ name, says }] };
    }
  },
});

/** False: there are threads in Postgres already. */
const all = operation({
  label: "copy.all",
  depends: { loads, fill: fillSlot.required },
  run: ({ loads, fill }) => fill.run({ input: { loads: loads.run() } }),
});

export const copy = capsule({
  label: "copy",
  config: {
    everything: everythingSlot.required,
    book: bookSlot.required,
    fill: fillSlot.required,
  },
  exports: { all },
});
