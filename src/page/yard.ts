import { capsule, data, operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import { api, board, type YardView } from "./contract";

// The machines and the accounts, as you see them on a phone: what works there, and the switch.

/** None: the server did not say it yet. */
const view = data<YardView | null>({ label: "yard.view", initial: null });

/** `look`: each machine looks at itself now. */
const see = operation({
  label: "yard.see",
  input: z.object({ look: z.boolean() }),
  depends: { view: view.controller, call: api["yard.see"] },
  run: async ({ view, call }, { input }) => view.set(await call.run({ input })),
});

/** You pause something, or it goes on. Then it shows how it is now. */
const turn = operation({
  label: "yard.turn",
  input: api["yard.turn"].input,
  depends: { view: view.controller, call: api["yard.turn"] },
  run: async ({ view, call }, { input }) => view.set(await call.run({ input })),
});

/** What changes them: which threads run, what you paused, and what is wrong. "": no screen shows them. */
const news = resource({
  label: "yard.news",
  config: {},
  depends: () => ({
    shown: board.screens,
    rows: board.rows.where({}),
    paused: board.paused,
    alarms: board.alarms,
  }),
  // It hears a last change while the page closes. Then no operation can run any more, so it calls none.
  factory: ({ shown, rows, paused, alarms }) => {
    const blocks = Object.values(shown.get()?.screens ?? {}).flat();
    if (!blocks.some(({ kind }) => kind === "machines" || kind === "accounts")) return "";

    const runs = rows.get().filter(({ state }) => state === "runs");
    return JSON.stringify([
      runs.map(({ id }) => id).toSorted(),
      paused.get(),
      alarms.get().map(({ id }) => id),
    ]);
  },
});

/** While a screen shows them, it asks the server at each change. */
const held = resource({
  label: "yard.held",
  depends: { news: news({}), see },
  factory: ({ news, see }, { defer, closing }) => {
    const look = () => {
      if (!closing.aborted && news.get()) void see.settle({ input: { look: false } });
    };
    look();
    defer(news.watch(look));
    return true;
  },
});

export const yard = capsule({
  label: "yard",
  exports: { view, see, turn },
  hooks: {
    async start({ next, load }) {
      const done = await next();
      await load(held, { role: "worker", explain: "Keeps the machines of a screen new" });
      return done;
    },
  },
});
