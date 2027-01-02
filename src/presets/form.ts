import { operation, tag } from "@tinkered/core";
import { z } from "zod/mini";

import { wokenIn, wrongEntities } from "./flow";
import { OWN, type Preset, presetShape, type Written, writtenShape } from "./shapes";

// Reads the text of a preset. It refuses one that is not complete, and a line that can have no effect:
// that is a mistake, and who reads it would trust it.

/** Reads YAML. It throws on a text that is none. */
export const yamlTag = tag<(text: string) => unknown>({ label: "presets.yaml" });

const issue = z.custom<z.core.$ZodIssue>();

/** What is wrong with the form, in words. */
const wordsOf = operation({
  label: "presets.wordsOf",
  input: z.object({ issues: z.array(issue) }),
  run: (_, { input: { issues } }) =>
    issues.map((one) => {
      const place = one.path.map(String).join(".") || "It";
      return one.code === "unrecognized_keys"
        ? `${place}: there is no field "${one.keys.join('", "')}".`
        : `${place}: ${one.message}.`;
    }),
});

/** The defaults that nobody uses. */
const unused = operation({
  label: "presets.unused",
  input: z.custom<Written>(),
  run: (_, { input: { defaults = {}, roles } }) => {
    const all = Object.values(roles);
    const uses = { role: all, delegate: all.flatMap((role) => Object.values(role.delegate ?? {})) };
    return (["role", "delegate"] as const).flatMap((kind) =>
      Object.keys(defaults[kind] ?? {})
        .filter((field) => uses[kind].every((one) => field in one))
        .map((field) => `Nothing uses defaults.${kind}.${field}.`),
    );
  },
});

/** Each role, and each line of `delegate`, with the defaults. Its own value wins as a whole. */
const filled = operation({
  label: "presets.filled",
  input: z.custom<Written>(),
  run: (_, { input: { defaults = {}, roles, ...top } }) => {
    const all = Object.entries(roles).map(([name, { delegate, ...role }]) => {
      const gives = Object.entries(delegate ?? {}).map(([to, one]) => [
        to,
        { ...defaults.delegate, ...one },
      ]);
      const own = delegate && { delegate: Object.fromEntries(gives) };
      return [name, { ...defaults.role, ...role, ...own }];
    });
    return {
      ...top,
      roles: z.record(z.string(), z.looseObject({})).parse(Object.fromEntries(all)),
    };
  },
});

type Filled = ReturnType<typeof filled.run>;

const ROLE = ["agent", "instructions", "files", "tools"];
const DELEGATE = ["threads", "delivery", "approval", "maxParallel", "maxTotal"];

/** They came later, so a version that was saved before has none of them. */
const LATER = { role: ["checkBefore", "skills", "maxContext", "handoff"], delegate: ["timeout"] };

const BANK = ["scope", "autoRecall", "ttl", "limit"];
const ENTITY = ["flow", "final", "rights"];

/** The fields of each right that is a part of its own. */
const RIGHTS = {
  screens: ["change", "approval"],
  secrets: ["use", "approval", "maxCalls"],
  handoff: ["limit", "maxTotal"],
};

const parts = z.record(z.string(), z.looseObject({}));

/** The fields that are not there, in each part of this name at the top. */
const lessIn = operation({
  label: "presets.lessIn",
  input: z.object({
    top: z.record(z.string(), z.unknown()),
    part: z.string(),
    fields: z.array(z.string()),
  }),
  run: (_, { input: { top, part, fields } }) =>
    Object.entries(parts.safeParse(top[part]).data ?? {}).flatMap(([name, one]) =>
      fields.filter((field) => !(field in one)).map((field) => `${part}.${name}.${field}`),
    ),
});

/** The fields that it needs and does not have. */
const missing = operation({
  label: "presets.missing",
  input: z.object({ all: z.custom<Filled>(), saved: z.optional(z.boolean()) }),
  depends: { lessIn },
  run: ({ lessIn }, { input: { all: filled, saved } }) => {
    const { roles, ...top } = filled;

    const later = saved ? { role: [], delegate: [] } : LATER;
    // Its work starts with a message, with a record, or with both.
    const needs = ["name", ...("entities" in top ? [] : ["start"]), "maxTries"];
    const tops = needs.filter((field) => !(field in top));
    const banks = lessIn.run({ input: { top, part: "memory", fields: BANK } });
    const entities = lessIn.run({ input: { top, part: "entities", fields: ENTITY } });

    const all = Object.entries(roles).flatMap(([name, role]) => {
      const gives = parts.safeParse(role["delegate"]).data ?? {};

      return [
        ...[...ROLE, ...later.role]
          .filter((field) => !(field in role))
          .map((field) => `roles.${name}.${field}`),
        ...Object.entries(RIGHTS).flatMap(([right, fields]) => {
          const has = z.looseObject({}).safeParse(role[right]).data;
          if (!has) return [];
          return fields
            .filter((field) => !(field in has))
            .map((field) => `roles.${name}.${right}.${field}`);
        }),
        ...Object.entries(gives).flatMap(([to, one]) =>
          [...DELEGATE, ...later.delegate]
            .filter((field) => !(field in one))
            .map((field) => `roles.${name}.delegate.${to}.${field}`),
        ),
      ];
    });

    return [...tops, ...banks, ...entities, ...all].map((field) => `${field} is missing.`);
  },
});

const whole = z.custom<Preset>();

/** How deep each role starts to work. A role that is not in it never starts. */
const depthsOf = operation({
  label: "presets.depthsOf",
  input: whole,
  depends: { wokenIn },
  run: ({ wokenIn }, { input: preset }) => {
    const { start, roles } = preset;
    const first = [...(start === undefined ? [] : [start]), ...wokenIn.run({ input: preset })];
    const depths = new Map(first.map((name) => [name, 0]));
    for (const [name, at] of depths) {
      for (const [to, rule] of Object.entries(roles[name]?.delegate ?? {})) {
        if (rule.threads.includes("new") && !depths.has(to)) depths.set(to, at + 1);
      }
    }
    return depths;
  },
});

/** What is wrong with one line of `delegate`. */
const wrongLine = operation({
  label: "presets.wrongLine",
  input: z.object({ preset: whole, from: z.string(), to: z.string() }),
  run: (_, { input: { preset, from, to } }) => {
    const rule = preset.roles[from]?.delegate?.[to];
    if (!rule) return [];

    const { threads, delivery, maxParallel, maxTotal } = rule;
    const path = `roles.${from}.delegate.${to}`;
    const isGiver = preset.roles[to]?.delegate?.[from] !== undefined;
    const onlyNew = threads.every((kind) => kind === "new");
    const all = [
      {
        isWrong: threads.includes("giver") && !isGiver,
        why: `"${to}" never gives work to "${from}", so it is no giver.`,
      },
      {
        isWrong: onlyNew && delivery.includes("immediate"),
        why: 'a new thread has no task yet, so "immediate" has no effect.',
      },
      { isWrong: maxTotal < maxParallel, why: "maxTotal is less than maxParallel." },
    ];
    return all.filter(({ isWrong }) => isWrong).map(({ why }) => `${path}: ${why}`);
  },
});

/** What is wrong with the depth. */
const wrongDepth = operation({
  label: "presets.wrongDepth",
  input: whole,
  depends: { depthsOf },
  run: ({ depthsOf }, { input: preset }) => {
    const { maxDepth, roles } = preset;
    const gives = Object.entries(roles).filter(([, role]) => role.delegate);
    if (maxDepth === undefined) return gives.length ? ["maxDepth is missing."] : [];
    if (!gives.length) return ["No role delegates, so maxDepth has no effect."];

    const depths = depthsOf.run({ input: preset });
    return gives
      .map(([name]) => ({ name, at: depths.get(name) ?? 0 }))
      .filter(({ at }) => at >= maxDepth)
      .map(
        ({ name, at }) => `roles.${name} delegates at depth ${at}, and maxDepth is ${maxDepth}.`,
      );
  },
});

/** The names that are not there, and the roles that nothing starts. */
const wrongNames = operation({
  label: "presets.wrongNames",
  input: z.object({ preset: whole, servers: z.array(z.string()) }),
  depends: { depthsOf },
  run: ({ depthsOf }, { input: { preset, servers } }) => {
    const { start, roles } = preset;
    const tools = [...OWN, ...servers];
    const named = [
      ...(start === undefined ? [] : [start]),
      ...Object.values(roles).flatMap((role) => Object.keys(role.delegate ?? {})),
    ];
    const depths = depthsOf.run({ input: preset });
    return [
      ...[...new Set(named)]
        .filter((name) => !Object.hasOwn(roles, name))
        .map((name) => `There is no role "${name}".`),
      ...Object.keys(roles)
        .filter((name) => !depths.has(name))
        .map((name) => `Nothing starts the role "${name}".`),
      ...Object.entries(roles).flatMap(([name, role]) =>
        role.tools
          .filter((tool) => !tools.includes(tool))
          .map(
            (tool) => `roles.${name}.tools: there is no "${tool}". There is: ${tools.join(", ")}.`,
          ),
      ),
    ];
  },
});

/** The banks that no role uses, and the names that are no bank. */
const wrongBanks = operation({
  label: "presets.wrongBanks",
  input: whole,
  run: (_, { input: { memory = {}, roles } }) => {
    const uses = Object.entries(roles).flatMap(([name, role]) =>
      Object.keys(role.memory ?? {}).map((bank) => ({ name, bank })),
    );
    return [
      ...Object.keys(memory)
        .filter((bank) => !uses.some((use) => use.bank === bank))
        .map((bank) => `memory.${bank}: no role may read or write it, so it has no effect.`),
      ...uses
        .filter(({ bank }) => !Object.hasOwn(memory, bank))
        .map(({ name, bank }) => `roles.${name}.memory: there is no bank "${bank}".`),
    ];
  },
});

/** The notes that could fill the session that starts with them. */
const wrongNotes = operation({
  label: "presets.wrongNotes",
  input: whole,
  run: (_, { input: { roles } }) =>
    Object.entries(roles).flatMap(([name, { maxContext, handoff }]) =>
      handoff && typeof maxContext === "number" && handoff.limit >= maxContext
        ? [`roles.${name}.handoff.limit: it must be less than maxContext.`]
        : [],
    ),
});

/** All that is wrong with a complete one. */
const faults = operation({
  label: "presets.faults",
  input: z.object({ preset: whole, servers: z.array(z.string()) }),
  depends: { wrongNames, wrongDepth, wrongBanks, wrongNotes, wrongLine, wrongEntities },
  run: (deps, { input }) => {
    const { wrongNames, wrongDepth, wrongBanks, wrongNotes, wrongLine, wrongEntities } = deps;
    const { preset } = input;
    return [
      ...wrongNames.run({ input }),
      ...wrongDepth.run({ input: preset }),
      ...wrongBanks.run({ input: preset }),
      ...wrongNotes.run({ input: preset }),
      ...wrongEntities.run({ input: preset }),
      ...Object.entries(preset.roles).flatMap(([from, { delegate = {} }]) =>
        Object.keys(delegate).flatMap((to) => wrongLine.run({ input: { preset, from, to } })),
      ),
    ];
  },
});

/** A preset, or each thing that is wrong with its text. */
export type Parsed =
  | { readonly kind: "preset"; readonly preset: Preset }
  | { readonly kind: "no"; readonly why: readonly string[] };

const yamlOf = operation({
  label: "presets.yamlOf",
  input: z.object({ text: z.string() }),
  depends: { yaml: yamlTag.required },
  run: ({ yaml }, { input: { text } }) => {
    try {
      return { value: yaml(text) };
    } catch {
      return undefined;
    }
  },
});

/** Reads the form, and not yet if its names make sense. */
export const parse = operation({
  label: "presets.parse",
  input: z.object({
    text: z.string(),
    /** It is a version that somebody saved already. */
    saved: z.optional(z.boolean()),
  }),
  depends: { yamlOf, wordsOf, unused, filled, missing },
  run: (deps, { input: { text, saved } }): Parsed => {
    const { yamlOf, wordsOf, unused, filled, missing } = deps;
    const read = yamlOf.run({ input: { text } });
    if (!read) return { kind: "no", why: ["This is no YAML."] };

    const written = writtenShape.safeParse(read.value);
    if (!written.success) {
      return { kind: "no", why: wordsOf.run({ input: { issues: written.error.issues } }) };
    }

    const all = filled.run({ input: written.data });
    const less = [
      ...unused.run({ input: written.data }),
      ...missing.run({ input: { all, saved } }),
    ];
    if (less.length) return { kind: "no", why: less };

    const whole = presetShape.safeParse(all);
    return whole.success
      ? { kind: "preset", preset: whole.data }
      : { kind: "no", why: wordsOf.run({ input: { issues: whole.error.issues } }) };
  },
});

/** The same, and each name and each limit must make sense. */
export const check = operation({
  label: "presets.check",
  input: z.object({ text: z.string(), servers: z.array(z.string()) }),
  depends: { parse, faults },
  run: ({ parse, faults }, { input: { text, servers } }): Parsed => {
    const got = parse.run({ input: { text } });
    if (got.kind === "no") return got;

    const why = faults.run({ input: { preset: got.preset, servers } });
    return why.length ? { kind: "no", why } : got;
  },
});
