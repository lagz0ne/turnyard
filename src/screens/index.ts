import { capsule, operation } from "@tinkered/core";
import { z } from "zod/mini";

import { addPaper } from "@/presets/papers";
import { recordSlot } from "@/records/shape";
import { changePaper } from "@/stores/book";
import { bookSlot, liveSlot } from "@/stores/slots";
import type { Acted } from "@/thread/change";
import { tellAll } from "@/thread/hint";
import type { Effect } from "@/thread/shapes";

import { blocksOf, faults, parse, projects, refuse, screenText, textOf, yamlTag } from "./form";
import {
  blockShape,
  CHANGE,
  FIRST,
  type Screens,
  screensShape,
  type Shown,
  wishShape,
  type Wished,
} from "./shapes";

// The screens of all servers. Each version is a paper of its own, and it never changes. One more paper says
// which version counts, so a step back is one change.

const PAPER = "screens";

const nowShape = z.object({ version: z.int(), last: z.int() });

const paperShape = z.object({
  /** The version before it. */
  from: z.int(),
  screens: screensShape,
  by: z.string(),
  at: z.number(),
});

export type Kept =
  | { readonly kind: "kept"; readonly version: number; readonly isNew: boolean }
  | { readonly kind: "no"; readonly why: readonly string[] };

const nowOf = operation({
  label: "screens.nowOf",
  input: z.object({ text: z.optional(z.string()) }),
  run: (_, { input: { text } }) =>
    text === undefined ? { version: 0, last: 0 } : nowShape.parse(JSON.parse(text)),
});

/** One version. Ours is no paper. */
const paperOf = operation({
  label: "screens.paperOf",
  input: z.object({ version: z.int() }),
  depends: { book: bookSlot.required },
  run: async ({ book }, { input: { version } }) => {
    const text = version ? await book.read(`${PAPER}@${version}`) : undefined;
    return text === undefined
      ? { from: 0, screens: FIRST, by: "turnyard", at: 0 }
      : paperShape.parse(JSON.parse(text));
  },
});

/** What counts now. */
const shown = operation({
  label: "screens.shown",
  depends: { book: bookSlot.required, nowOf, paperOf },
  run: async ({ book, nowOf, paperOf }): Promise<Shown> => {
    const { version } = nowOf.run({ input: { text: await book.read(PAPER) } });
    const { screens, by } = await paperOf.run({ input: { version } });
    return { version, screens, by };
  },
});

/** The same as a file. */
const file = operation({
  label: "screens.file",
  depends: { shown, textOf },
  run: async ({ shown, textOf }) => {
    const { version, screens, by } = await shown.run();
    return { version, by, text: textOf.run({ input: screens }) };
  },
});

/** From this version to that one. False: another change was first. */
const turnTo = operation({
  label: "screens.turnTo",
  input: z.object({ from: z.int(), to: z.int() }),
  depends: { changePaper, nowOf, tellAll },
  run: async ({ changePaper, nowOf, tellAll }, { input: { from, to } }) => {
    let isMine = false;
    const change = (text?: string) => {
      const had = nowOf.run({ input: { text } });
      isMine = had.version === from;
      const next = { version: to, last: Math.max(had.last, to) };
      return JSON.stringify(isMine ? next : had);
    };
    await changePaper.run({ input: { name: PAPER, change } });
    if (isMine) await tellAll.run({ input: { kind: "screens" } });
    return isMine;
  },
});

const LATE = "Somebody changed the screens meanwhile. Read them again first.";

/** Writes the next version down. The same screens again are the same version. */
const keep = operation({
  label: "screens.keep",
  input: z.object({ from: z.int(), screens: screensShape, by: z.string(), what: z.string() }),
  depends: { shown, textOf, addPaper, turnTo, record: recordSlot.required },
  run: async (deps, { input: { from, screens, by, what }, clock }): Promise<Kept> => {
    const { shown, textOf, addPaper, turnTo, record } = deps;
    const had = await shown.run();
    if (textOf.run({ input: had.screens }) === textOf.run({ input: screens })) {
      return { kind: "kept", version: had.version, isNew: false };
    }
    if (had.version !== from) return { kind: "no", why: [LATE] };

    const paper = JSON.stringify({ from, screens, by, at: clock.currentTimeMillis() });
    const version = await addPaper.run({ input: { name: PAPER, after: from, paper } });
    if (!(await turnTo.run({ input: { from, to: version } }))) return { kind: "no", why: [LATE] };

    await record.run({ input: { fact: { kind: "rule", what, by } } });
    return { kind: "kept", version, isNew: true };
  },
});

/** A person writes the whole file new. `version`: the one that they read. */
const save = operation({
  label: "screens.save",
  input: z.object({ text: z.string(), version: z.int(), by: z.string() }),
  depends: { parse, keep },
  run: async ({ parse, keep }, { input: { text, version: from, by } }): Promise<Kept> => {
    const got = parse.run({ input: { text } });
    if (got.kind === "no") return got;
    return keep.run({ input: { from, screens: got.value, by, what: "screens saved" } });
  },
});

/** A person takes the last change back. All of it goes, and the version before it counts again. */
const undo = operation({
  label: "screens.undo",
  input: z.object({ version: z.int(), by: z.string() }),
  depends: { paperOf, turnTo, record: recordSlot.required },
  run: async ({ paperOf, turnTo, record }, { input: { version, by } }): Promise<Kept> => {
    if (version === 0) return { kind: "no", why: ["Nobody changed the screens yet."] };

    const { from } = await paperOf.run({ input: { version } });
    if (!(await turnTo.run({ input: { from: version, to: from } }))) {
      return { kind: "no", why: [LATE] };
    }
    await record.run({
      input: { fact: { kind: "rule", what: `screens: back to version ${from}`, by } },
    });
    return { kind: "kept", version: from, isNew: true };
  },
});

/** A person wants our own screens again. You can undo that too. */
const reset = operation({
  label: "screens.reset",
  input: z.object({ version: z.int(), by: z.string() }),
  depends: { keep },
  run: ({ keep }, { input: { version: from, by } }): Promise<Kept> =>
    keep.run({ input: { from, screens: FIRST, by, what: "screens: ours again" } }),
});

const dataShape = z.object({ version: z.int(), by: z.string(), blocks: z.array(blockShape) });

/** All screens, with this one as it must be. No blocks: it goes away. */
const withOne = operation({
  label: "screens.withOne",
  input: z.object({ screens: screensShape, screen: z.string(), blocks: z.array(blockShape) }),
  run: (_, { input: { screens, screen, blocks } }): Screens => {
    const { [screen]: _old, ...rest } = screens;
    if (!blocks.length) return rest;
    return Object.hasOwn(screens, screen)
      ? { ...screens, [screen]: blocks }
      : { ...rest, [screen]: blocks };
  },
});

/** An agent reads the screens, or wants to change one. A change that is right is a call: so the thread writes
 * it down, and its preset says if you must say yes first. */
const wish = operation({
  label: "screens.wish",
  input: z.object({ thread: z.string(), wish: wishShape }),
  depends: { file, shown, blocksOf, withOne, faults, screenText, refuse },
  run: async (deps, { input: { thread, wish } }): Promise<Wished> => {
    const { file, shown, blocksOf, withOne, faults, screenText, refuse } = deps;
    if (wish.kind === "read") {
      const { version, by, text } = await file.run();
      return { kind: "text", text: `Version ${version}, by ${by}.\n\n${text}`, good: true };
    }

    const { screen, version } = wish;
    const had = await shown.run();
    if (had.version !== version) {
      return refuse.run({ input: [`The screens have version ${had.version}. ${LATE}`] });
    }

    const got = blocksOf.run({ input: { screen, blocks: wish.blocks } });
    if (got.kind === "no") return refuse.run({ input: got.why });

    const blocks = got.value;
    const why = faults.run({
      input: withOne.run({ input: { screens: had.screens, screen, blocks } }),
    });
    if (why.length) return refuse.run({ input: why });

    const text = blocks.length
      ? `Then it is:\n\n\`\`\`yaml\n${screenText.run({ input: { screen, blocks } })}\n\`\`\``
      : "Then this screen is gone.";
    const data = { version, by: `an agent, in the thread "${thread}"`, blocks };
    return {
      kind: "call",
      call: { name: CHANGE, input: screen, note: text, data: JSON.stringify(data) },
    };
  },
});

/** The change itself. It can come twice, and counts once. */
const act = operation({
  label: "screens.act",
  input: z.custom<Effect>(),
  depends: { shown, withOne, faults, keep },
  run: async (deps, { input: { name, input: screen, data = "" } }): Promise<Acted | undefined> => {
    const { shown, withOne, faults, keep } = deps;
    if (name !== CHANGE) return undefined;

    const { version: from, by, blocks } = dataShape.parse(JSON.parse(data));
    const had = await shown.run();
    const screens = withOne.run({ input: { screens: had.screens, screen, blocks } });
    const wrong = faults.run({ input: screens });
    if (wrong.length) return { end: "failed", text: wrong.join("\n") };

    const what = `screen ${screen} changed`;
    const got = await keep.run({ input: { from, screens, by, what } });
    return got.kind === "no"
      ? { end: "failed", text: got.why.join("\n") }
      : {
          end: "done",
          text: `The person sees it now. It is version ${got.version}, and they can take it back.`,
        };
  },
});

export const screens = capsule({
  label: "screens",
  config: {
    book: bookSlot.required,
    live: liveSlot.required,
    record: recordSlot.required,
    yaml: yamlTag.required,
    projects: projects.required,
  },
  exports: { shown, file, save, undo, reset, wish, act },
});
