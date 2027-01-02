import { operation, tag } from "@tinkered/core";
import { z } from "zod/mini";

import {
  ALL,
  type Block,
  blockShape,
  HOME,
  kindShape,
  PAGES,
  type Screens,
  settings,
  type Wished,
} from "./shapes";

// The screens as a person writes them. It refuses a block that is not complete, and a name that is not there.

/** Reads YAML. It throws on a text that is none. */
export const yamlTag = tag<(text: string) => unknown>({ label: "screens.yaml" });

/** The projects of `turnyard.json`. */
export const projects = tag<readonly string[]>({ label: "screens.projects" });

/** The blocks, or what is wrong with them. */
type Read<T> =
  | { readonly kind: "right"; readonly value: T }
  | { readonly kind: "no"; readonly why: string[] };

const loose = z.record(z.string(), z.unknown());

/** What is wrong with the settings of a block. */
const wordsOf = operation({
  label: "screens.wordsOf",
  input: z.object({ place: z.string(), issues: z.array(z.custom<z.core.$ZodIssue>()) }),
  run: (_, { input: { place, issues } }) =>
    issues.map((issue) =>
      issue.code === "unrecognized_keys"
        ? `${place}: there is no setting "${issue.keys.join('", "')}".`
        : `${[place, ...issue.path].join(".")}: ${issue.message}.`,
    ),
});

/** A block with its settings. */
const settle = operation({
  label: "screens.settle",
  input: z.object({ place: z.string(), kind: kindShape, had: loose }),
  depends: { wordsOf },
  run: ({ wordsOf }, { input: { place, kind, had } }): Read<Block> => {
    const less = Object.keys(settings[kind].shape).filter((field) => !(field in had));
    if (less.length) {
      return { kind: "no", why: less.map((field) => `${place}.${field} is missing.`) };
    }

    const block = blockShape.safeParse({ ...had, kind });
    return block.success
      ? { kind: "right", value: block.data }
      : { kind: "no", why: wordsOf.run({ input: { place, issues: block.error.issues } }) };
  },
});

/** One block: its name, or its name with the settings. */
const blockOf = operation({
  label: "screens.blockOf",
  input: z.object({ path: z.string(), one: z.unknown() }),
  depends: { settle },
  run: ({ settle }, { input: { path, one } }): Read<Block> => {
    const given = typeof one === "string" ? { [one]: {} } : loose.safeParse(one).data;
    const all = Object.entries(given ?? {});
    const [name, had] = all[0] ?? [];
    const kind = kindShape.safeParse(name);
    if (all.length !== 1 || !kind.success) {
      const there = Object.keys(settings).join(", ");
      return { kind: "no", why: [`${path}: this is no block. There is: ${there}.`] };
    }

    const place = `${path}.${kind.data}`;
    const some = loose.safeParse(had ?? {});
    return some.success
      ? settle.run({ input: { place, kind: kind.data, had: some.data } })
      : { kind: "no", why: [`${place}: its settings are names with values.`] };
  },
});

/** The blocks of one screen. */
export const blocksOf = operation({
  label: "screens.blocksOf",
  input: z.object({ screen: z.string(), blocks: z.array(z.unknown()) }),
  depends: { blockOf },
  run: ({ blockOf }, { input: { screen, blocks } }): Read<Block[]> => {
    const all = blocks.map((one, i) => blockOf.run({ input: { path: `${screen}.${i + 1}`, one } }));
    const why = all.flatMap((one) => (one.kind === "no" ? one.why : []));
    if (why.length) return { kind: "no", why };
    return { kind: "right", value: all.flatMap((one) => (one.kind === "right" ? one.value : [])) };
  },
});

/** The names that a block uses, and the ones that are there. */
const namesOf = operation({
  label: "screens.namesOf",
  input: z.object({ block: blockShape, screens: z.array(z.string()) }),
  depends: { projects: projects.required },
  run: ({ projects }, { input: { block, screens } }) => {
    const all = projects.length ? projects : ["home"];
    switch (block.kind) {
      case "links":
        return [{ what: "page or screen", names: block.to, there: [...PAGES, ...screens] }];
      case "button":
        return [{ what: "project", names: [block.project], there: all }];
      case "counts":
        return [{ what: "project", names: [block.project], there: [ALL, ...all] }];
      case "threads": {
        const { project, group, fold, states } = block;
        // An agent can be new at any time, so its name is no fault.
        const there = { state: states, project: all, agent: fold }[group];
        return [
          { what: "project", names: [project], there: [ALL, ...all] },
          { what: "group", names: fold, there },
        ];
      }
      case "new-task":
      case "text":
      case "machines":
      case "accounts":
        return [];
    }
  },
});

/** The names in one block that are not there. */
const lost = operation({
  label: "screens.lost",
  input: z.object({ block: blockShape, screens: z.array(z.string()) }),
  depends: { namesOf },
  run: ({ namesOf }, { input }) =>
    namesOf
      .run({ input })
      .flatMap(({ what, names, there }) =>
        names
          .filter((name) => !there.some((one) => one === name))
          .map((name) => `There is no ${what} "${name}". There is: ${there.join(", ")}.`),
      ),
});

const NAME = /^[a-z][a-z0-9-]{0,39}$/;

/** All that is wrong with complete screens. */
export const faults = operation({
  label: "screens.faults",
  input: z.custom<Screens>(),
  depends: { lost },
  run: ({ lost }, { input }) => {
    const names = Object.keys(input);
    const taken: readonly string[] = PAGES;
    return [
      ...(input[HOME]?.length ? [] : [`The screen "${HOME}" needs a block: you see it first.`]),
      ...names
        .filter((name) => !NAME.test(name) || taken.includes(name))
        .map((name) => `"${name}" is no name for a screen.`),
      ...Object.entries(input).flatMap(([name, blocks]) => [
        ...(blocks.filter(({ kind }) => kind === "new-task").length > 1
          ? [`${name}: one "new-task" is enough.`]
          : []),
        ...blocks.flatMap((block, i) =>
          lost
            .run({ input: { block, screens: names } })
            .map((why) => `${name}.${i + 1}.${block.kind}: ${why}`),
        ),
      ]),
    ];
  },
});

/** A whole file. */
export const parse = operation({
  label: "screens.parse",
  input: z.object({ text: z.string() }),
  depends: { yaml: yamlTag.required, blocksOf, faults },
  run: ({ yaml, blocksOf, faults }, { input: { text } }): Read<Screens> => {
    let read: unknown;
    try {
      read = yaml(text);
    } catch {
      return { kind: "no", why: ["This is no YAML."] };
    }
    const given = z.record(z.string(), z.array(z.unknown())).safeParse(read);
    if (!given.success) {
      return { kind: "no", why: ["Each screen is a name with a list of blocks."] };
    }

    const all = Object.entries(given.data).map(([screen, blocks]) => ({
      screen,
      got: blocksOf.run({ input: { screen, blocks } }),
    }));
    const wrong = all.flatMap(({ got }) => (got.kind === "no" ? got.why : []));
    if (wrong.length) return { kind: "no", why: wrong };

    const value = Object.fromEntries(
      all.flatMap(({ screen, got }) => (got.kind === "right" ? [[screen, got.value]] : [])),
    );
    const why = faults.run({ input: value });
    return why.length ? { kind: "no", why } : { kind: "right", value };
  },
});

/** Words that YAML reads as themselves. */
const PLAIN = /^[a-z][a-z0-9 -]*[a-z0-9]$/i;
const NO_WORDS = ["true", "false", "null", "yes", "no", "on", "off"];

const wordText = operation({
  label: "screens.wordText",
  input: z.union([z.string(), z.number()]),
  run: (_, { input }) =>
    typeof input === "string" && PLAIN.test(input) && !NO_WORDS.includes(input.toLowerCase())
      ? input
      : JSON.stringify(input),
});

const valueText = operation({
  label: "screens.valueText",
  input: z.union([z.string(), z.number(), z.array(z.string())]),
  depends: { wordText },
  run: ({ wordText }, { input }) =>
    Array.isArray(input)
      ? `[${input.map((one) => wordText.run({ input: one })).join(", ")}]`
      : wordText.run({ input }),
});

/** The answer to an agent when a wish cannot be. */
export const refuse = operation({
  label: "screens.refuse",
  input: z.array(z.string()),
  run: (_, { input }) => ({ kind: "text" as const, text: input.join("\n"), good: false }),
});

/** The blocks of one screen, as in the file. */
export const screenText = operation({
  label: "screens.screenText",
  input: z.object({ screen: z.string(), blocks: z.array(blockShape) }),
  depends: { valueText },
  run: ({ valueText }, { input: { screen, blocks } }) => {
    const lines = blocks.flatMap(({ kind, ...had }) => {
      const all = Object.entries(had);
      return all.length
        ? [
            `  - ${kind}:`,
            ...all.map(([name, value]) => `      ${name}: ${valueText.run({ input: value })}`),
          ]
        : [`  - ${kind}`];
    });
    return [`${screen}:`, ...lines].join("\n");
  },
});

/** All screens as a file. `parse` reads it back. */
export const textOf = operation({
  label: "screens.textOf",
  input: z.custom<Screens>(),
  depends: { screenText },
  run: ({ screenText }, { input }) =>
    `${Object.entries(input)
      .map(([screen, blocks]) => screenText.run({ input: { screen, blocks } }))
      .join("\n\n")}\n`,
});
