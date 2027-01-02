import { operation, tag } from "@tinkered/core";
import { z } from "zod/mini";

import { changePaper } from "@/stores/book";
import { bookSlot } from "@/stores/slots";
import { tellAll } from "@/thread/hint";

import { type Follow, followShape, type Pin } from "./shapes";

// One paper for all servers: the last version of each preset, and the version that each project follows.

const indexShape = z.object({
  /** The starters came already. So one that you take away stays away. */
  begun: z.optional(z.boolean()),
  /** The last change of the starters that came. */
  starters: z.optional(z.int()),
  /** The last version of each one. */
  last: z.record(z.string(), z.int()),
  /** The version that a project follows, by the name of the project. A person selected it, once. */
  follows: z.optional(z.record(z.string(), followShape)),
  /** The last version of what a person wrote for each agent of a project. */
  instructions: z.optional(z.record(z.string(), z.int())),
});

export type Index = z.infer<typeof indexShape>;

/** The projects of `turnyard.json`. */
export const projects = tag<readonly string[]>({ label: "presets.projects" });

const indexOf = operation({
  label: "presets.indexOf",
  input: z.object({ text: z.optional(z.string()) }),
  run: (_, { input: { text } }): Index =>
    text === undefined ? { last: {} } : indexShape.parse(JSON.parse(text)),
});

export const index = operation({
  label: "presets.index",
  depends: { book: bookSlot.required, indexOf },
  run: async ({ book, indexOf }) => indexOf.run({ input: { text: await book.read("presets") } }),
});

/** Changes the paper with the last versions. Each page hears of it. */
export const changeIndex = operation({
  label: "presets.changeIndex",
  input: z.object({ change: z.custom<(had: Index) => Index>() }),
  depends: { changePaper, indexOf, tellAll },
  run: async ({ changePaper, indexOf, tellAll }, { input: { change } }) => {
    const next = (text?: string) => JSON.stringify(change(indexOf.run({ input: { text } })));
    await changePaper.run({ input: { name: "presets", change: next } });
    await tellAll.run({ input: { kind: "presets" } });
  },
});

/** Writes the next version down. Another one can take the same number first: then it takes the one
 * after it. */
export const addPaper = operation({
  label: "presets.addPaper",
  input: z.object({ name: z.string(), after: z.int(), paper: z.string() }),
  depends: { book: bookSlot.required },
  run: async ({ book }, { input: { name, after, paper: text } }) => {
    let version = after + 1;
    while (!(await book.write({ name: `${name}@${version}`, was: undefined, text }))) version += 1;
    return version;
  },
});

const NAMED = /^([a-z][a-z0-9-]*)(?:@(\d+))?$/;

/** "mission" is its last version, and "mission@2" the second one. None: it is not there. */
export const pinOf = operation({
  label: "presets.pinOf",
  input: z.object({ name: z.string() }),
  depends: { index },
  run: async ({ index }, { input: { name } }): Promise<Pin | undefined> => {
    const [, preset = "", given] = name.match(NAMED) ?? [];
    const { last } = await index.run();
    const newest = new Map(Object.entries(last)).get(preset) ?? 0;

    const version = Number(given ?? newest);
    return version >= 1 && version <= newest ? { preset, version } : undefined;
  },
});

/** All names, for a person. */
export const lastOf = operation({
  label: "presets.lastOf",
  depends: { index },
  run: async ({ index }) => Object.keys((await index.run()).last).join(", "),
});

/** What a project follows. None: nobody selected it yet. */
export const followed = operation({
  label: "presets.followed",
  input: z.object({ project: z.string() }),
  depends: { index },
  run: async ({ index }, { input: { project } }): Promise<Follow | undefined> =>
    new Map(Object.entries((await index.run()).follows ?? {})).get(project),
});

/** With no settings, there is one project: a thread is in it when nobody names another one. */
export const named = operation({
  label: "presets.named",
  depends: { projects: projects.required },
  run: ({ projects }) => (projects.length ? projects : ["home"]),
});

/** Why there is no such project. */
export const noProject = operation({
  label: "presets.noProject",
  input: z.object({ project: z.string() }),
  depends: { named },
  run: ({ named }, { input: { project } }) => {
    const all = named.run();
    return all.includes(project)
      ? undefined
      : `There is no project "${project}" in turnyard.json. There is: ${all.join(", ")}.`;
  },
});
