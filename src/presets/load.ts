import { operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import { bookSlot } from "@/stores/slots";

import { parse } from "./form";
import { pinShape, type Preset } from "./shapes";

// One version of a preset, from its paper.

const paperShape = z.object({ text: z.string(), by: z.string(), at: z.number() });

export const textOf = operation({
  label: "presets.textOf",
  input: pinShape,
  depends: { book: bookSlot.required },
  run: async ({ book }, { input: { preset, version } }) => {
    const paper = await book.read(`preset ${preset}@${version}`);
    return paper === undefined ? undefined : paperShape.parse(JSON.parse(paper));
  },
});

/** The ones that this server read already. They never change. */
const known = resource({ label: "presets.known", factory: () => new Map<string, Preset>() });

/** One version, ready to use. */
export const load = operation({
  label: "presets.load",
  input: pinShape,
  depends: { known, textOf, parse },
  run: async ({ known, textOf, parse }, { input }): Promise<Preset> => {
    const name = `${input.preset}@${input.version}`;
    const had = known.get(name);
    if (had) return had;

    const paper = await textOf.run({ input });
    if (!paper) throw new Error(`There is no preset "${name}".`);
    const got = parse.run({ input: { text: paper.text, saved: true } });
    if (got.kind === "no") throw new Error(`The preset "${name}" is broken: ${got.why.join(" ")}`);
    known.set(name, got.preset);
    return got.preset;
  },
});
