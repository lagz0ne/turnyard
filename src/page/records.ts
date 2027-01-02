import { capsule, data, operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import type { Shown, Write } from "@/entities/shapes";

import { api, board } from "./contract";
import { hand } from "./hand";

// The records, as you read and change them on a phone.

/** The one that you look at. None: you looked at none yet. */
const at = data<{ readonly project: string; readonly key: string } | null>({
  label: "items.at",
  initial: null,
});

/** None: the server did not say it yet. "gone": it is not there. */
const view = data<Shown | "gone" | null>({ label: "items.view", initial: null });

const look = operation({
  label: "items.look",
  input: z.object({ project: z.string(), key: z.string() }),
  depends: { at: at.controller, view: view.controller, call: api["record.show"] },
  run: async ({ at, view, call }, { input }) => {
    const { project, key } = input;
    const isHere = () => at.get()?.project === project && at.get()?.key === key;
    if (!isHere()) view.set(null);
    at.set(input);

    const got = await call.run({ input });
    // You can be at another one by now.
    if (isHere()) view.set(got ?? "gone");
  },
});

/** The words that you write for a record. "": for a new one. */
export const draftOf = operation({
  label: "items.draftOf",
  input: z.object({ project: z.string(), key: z.string() }),
  run: (_, { input: { project, key } }) => (key ? `record ${project} ${key}` : "record"),
});

type Without<T> = T extends unknown ? Omit<T, "id"> : never;

/** You change a record, or create one. Your words stay on this phone until the server has them. */
const write = operation({
  label: "items.write",
  input: z.object({
    project: z.string(),
    /** The record. "": a new one. */
    key: z.string(),
    write: z.custom<Without<Write>>(),
    anyway: z.boolean(),
  }),
  depends: {
    draftOf,
    drafts: hand.drafts,
    change: hand.change,
    clear: hand.clear,
    call: api["record.write"],
  },
  run: async (
    { draftOf, drafts, change, clear, call },
    { input: { project, key, write, anyway }, random },
  ) => {
    const words = draftOf.run({ input: { project, key } });
    const tried = drafts.get().find((one) => one.for === words)?.tried;
    const text = JSON.stringify([project, write]);
    // No answer came the last time: the same words go out with the same id, so they count once.
    const id = tried?.text === text ? tried.id : random.uuid();
    change.run({ input: { for: words, tried: { id, text } } });

    const got = await call.run({ input: { project, write: { ...write, id }, anyway } });
    if (got.kind === "done") clear.run({ input: { for: words } });
    return got;
  },
});

/** What changes the record that you look at. "": nothing known. */
const news = resource({
  label: "items.news",
  config: {},
  depends: () => ({ at, records: board.records }),
  factory: ({ at, records }) => {
    const mine = records.get().find((one) => one.project === at?.project && one.key === at.key);
    return mine ? JSON.stringify(mine) : "";
  },
});

/** While you look at a record, it asks the server at each change. */
const held = resource({
  label: "items.held",
  depends: { news: news({}), at: at.controller, look },
  factory: ({ news, at, look }, { defer, closing }) => {
    const again = () => {
      const input = at.get();
      if (!closing.aborted && input && news.get()) void look.settle({ input });
    };
    defer(news.watch(again));
    return true;
  },
});

export const items = capsule({
  label: "items",
  exports: { view, look, write },
  hooks: {
    async start({ next, load }) {
      const done = await next();
      await load(held, { role: "worker", explain: "Keeps the record on the screen new" });
      return done;
    },
  },
});
