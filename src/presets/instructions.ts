import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { recordSlot } from "@/records/shape";
import { bookSlot } from "@/stores/slots";

import { load } from "./load";
import { addPaper, changeIndex, type Index, index, noProject } from "./papers";
import { pinShape } from "./shapes";

// What a person wrote for each agent of a project. Each version is a paper of its own, and it never
// changes: a thread keeps the one that it started with.

const paperShape = z.object({ text: z.string(), by: z.string(), at: z.number() });

/** One version of it. */
export type Instructions = { readonly version: number; readonly text: string };

export type Instructed =
  | { readonly kind: "kept"; readonly version: number; readonly isNew: boolean }
  | { readonly kind: "no"; readonly why: string };

/** The version of a project that counts now. 0: nobody wrote any. */
export const newestOf = operation({
  label: "instructions.newestOf",
  input: z.object({ project: z.string() }),
  depends: { index },
  run: async ({ index }, { input: { project } }) =>
    new Map(Object.entries((await index.run()).instructions ?? {})).get(project) ?? 0,
});

/** This version, or the one that counts now. None: nobody wrote any. */
export const instructionsOf = operation({
  label: "instructions.instructionsOf",
  input: z.object({ project: z.string(), version: z.optional(z.int()) }),
  depends: { newestOf, book: bookSlot.required },
  run: async ({ newestOf, book }, { input }): Promise<Instructions | undefined> => {
    const { project } = input;
    const version = input.version ?? (await newestOf.run({ input: { project } }));
    const text = await book.read(`instructions ${project}@${version}`);
    return text === undefined
      ? undefined
      : { version, text: paperShape.parse(JSON.parse(text)).text };
  },
});

/** A person writes them new. No words: there are none from now on. */
export const instruct = operation({
  label: "instructions.instruct",
  input: z.object({ project: z.string(), text: z.string(), by: z.string() }),
  depends: { noProject, instructionsOf, addPaper, changeIndex, record: recordSlot.required },
  run: async (deps, { input: { project, text, by }, clock }): Promise<Instructed> => {
    const { noProject, instructionsOf, addPaper, changeIndex, record } = deps;
    const why = noProject.run({ input: { project } });
    if (why !== undefined) return { kind: "no", why };
    const had = (await instructionsOf.run({ input: { project } })) ?? { version: 0, text: "" };
    if (had.text === text) return { kind: "kept", version: had.version, isNew: false };

    const paper = JSON.stringify({ text, by, at: clock.currentTimeMillis() });
    const name = `instructions ${project}`;
    const version = await addPaper.run({ input: { name, after: had.version, paper } });
    const change = (now: Index): Index => {
      const last = Math.max(version, now.instructions?.[project] ?? 0);
      return { ...now, instructions: { ...now.instructions, [project]: last } };
    };
    await changeIndex.run({ input: { change } });

    const what = `instructions of ${project}@${version} saved`;
    await record.run({ input: { fact: { kind: "rule", what, by } } });
    return { kind: "kept", version, isNew: true };
  },
});

/** What the agent of a role reads: the text of its role, and what you wrote for the project. */
export const wordsFor = operation({
  label: "instructions.wordsFor",
  input: z.extend(pinShape, { name: z.string(), project: z.string() }),
  depends: { load, instructionsOf },
  run: async ({ load, instructionsOf }, { input }) => {
    const { name, project, instructions: version } = input;
    const own = (await load.run({ input })).roles[name]?.instructions;
    const more = version && (await instructionsOf.run({ input: { project, version } }))?.text;
    const all = more
      ? `# Instructions of the project "${project}"\n\nA person wrote this for each agent in it:\n\n${more}`
      : undefined;
    return [own, all].filter(Boolean).join("\n\n");
  },
});
