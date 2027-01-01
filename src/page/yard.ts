import { capsule, data, operation } from "@tinkered/core";
import { z } from "zod/mini";

import { api, type YardView } from "./contract";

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

export const yard = capsule({ label: "yard", exports: { view, see, turn } });
