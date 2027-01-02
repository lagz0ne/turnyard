import { capsule, data, operation } from "@tinkered/core";
import { z } from "zod/mini";

import { api, type Said } from "./contract";

// The presets, as you read and change them on a phone.

/** The one that you look at. None: the server did not say it yet, or it is not there. */
type Shown = { readonly preset: string; readonly version: number; readonly text: string };

const view = data<Shown | null>({ label: "rack.view", initial: null });

const show = operation({
  label: "rack.show",
  input: z.object({ name: z.string() }),
  depends: { view: view.controller, call: api["preset.show"] },
  run: async ({ view, call }, { input }) => {
    view.set(null);
    view.set(await call.run({ input }));
  },
});

/** Your text is the next version, when it is right. */
const save = operation({
  label: "rack.save",
  input: z.object({ name: z.string(), text: z.string() }),
  depends: { view: view.controller, save: api["preset.save"], call: api["preset.show"] },
  run: async ({ view, save, call }, { input: { name, text } }): Promise<Said> => {
    const got = await save.run({ input: { text } });
    if (got.kind === "done") view.set(await call.run({ input: { name } }));
    return got;
  },
});

/** A project follows this one from now on. */
const select = operation({
  label: "rack.select",
  input: z.object({ project: z.string(), preset: z.string() }),
  depends: { call: api["preset.select"] },
  run: ({ call }, { input }): Promise<Said> => call.run({ input }),
});

export const rack = capsule({ label: "rack", exports: { view, show, save, select } });
