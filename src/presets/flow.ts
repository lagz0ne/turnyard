import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import type { Entity, EntityRight, Flow, Model, Pin, Preset } from "./shapes";

// The states of a record, and the ways between them. A state is only a name in an arrow.

/** The rights that are no transition. */
export const VERBS: readonly string[] = ["read", "comment"];

/** The arrows of an entity, ready to use. */
export const flowOf = operation({
  label: "presets.flowOf",
  input: z.custom<Entity>(),
  run: (_, { input: { flow } }): Flow =>
    Object.fromEntries(
      Object.entries(flow).map(([name, arrow]) => {
        const [left = "", to = ""] = arrow.split("->");
        const from = left
          .split(",")
          .map((state) => state.trim())
          .filter(Boolean);
        return [name, { from, to: to.trim() }];
      }),
    ),
});

const inEntity = z.object({
  name: z.string(),
  entity: z.custom<Entity>(),
  preset: z.custom<Preset>(),
});

/** All states that a way leads to from these ones, with them. */
const reached = operation({
  label: "presets.reached",
  input: z.object({ flow: z.custom<Flow>(), from: z.array(z.string()) }),
  run: (_, { input: { flow, from } }) => {
    const seen = new Set(from);
    for (const state of seen) {
      for (const way of Object.values(flow)) if (way.from.includes(state)) seen.add(way.to);
    }
    return seen;
  },
});

/** What is wrong with one state. */
const wrongState = operation({
  label: "presets.wrongState",
  input: z.object({ flow: z.custom<Flow>(), final: z.array(z.string()), state: z.string() }),
  depends: { reached },
  run: ({ reached }, { input: { flow, final, state } }) => {
    const leaves = Object.entries(flow).find(([, { from }]) => from.includes(state))?.[0];
    if (final.includes(state)) {
      return leaves === undefined ? [] : [`"${state}" is final, and "${leaves}" leaves it.`];
    }
    const ends = [...reached.run({ input: { flow, from: [state] } })];
    return ends.some((one) => final.includes(one))
      ? []
      : [`no way leads from "${state}" to a final state.`];
  },
});

/** What is wrong with the states of an entity. */
const wrongFlow = operation({
  label: "presets.wrongFlow",
  input: inEntity,
  depends: { flowOf, reached, wrongState },
  run: ({ flowOf, reached, wrongState }, { input: { entity } }) => {
    const { final } = entity;
    const flow = flowOf.run({ input: entity });
    const ways = Object.values(flow);
    const made = ways.filter(({ from }) => !from.length).map(({ to }) => to);
    if (!made.length) return ['no transition creates it. One needs an arrow such as "-> open".'];

    const states = new Set([...ways.flatMap(({ from, to }) => [...from, to]), ...final]);
    const there = reached.run({ input: { flow, from: made } });
    return [
      ...VERBS.filter((verb) => Object.hasOwn(flow, verb)).map(
        (verb) => `"${verb}" is a right of its own, so no transition can have this name.`,
      ),
      ...[...states]
        .filter((state) => !there.has(state))
        .map((state) => `no way leads to "${state}".`),
      ...[...states].flatMap((state) => wrongState.run({ input: { flow, final, state } })),
    ];
  },
});

/** What is wrong with its rights. */
const wrongRights = operation({
  label: "presets.wrongRights",
  input: inEntity,
  run: (_, { input: { entity, preset } }) =>
    Object.entries(entity.rights).flatMap(([role, verbs]) => [
      ...(Object.hasOwn(preset.roles, role) ? [] : [`rights: there is no role "${role}".`]),
      ...verbs
        .filter((verb) => !VERBS.includes(verb) && !Object.hasOwn(entity.flow, verb))
        .map((verb) => `rights.${role}: the flow has no transition "${verb}".`),
      // It must know the state that it changes.
      ...(verbs.includes("read") ? [] : [`rights.${role}: "read" is missing.`]),
    ]),
});

/** What is wrong with its rules: what agents create has a limit, and nothing else has one. */
const wrongRules = operation({
  label: "presets.wrongRules",
  input: inEntity,
  depends: { flowOf },
  run: ({ flowOf }, { input: { entity } }) => {
    const { rules = {}, rights } = entity;
    const flow = flowOf.run({ input: entity });
    const byAgents = new Set(Object.values(rights).flat());
    const creates = (name: string) => flow[name]?.from.length === 0 && byAgents.has(name);

    return [
      ...Object.entries(rules).flatMap(([name, { maxTotal }]) => {
        if (!Object.hasOwn(flow, name)) return [`rules: the flow has no transition "${name}".`];
        if (creates(name)) {
          return maxTotal === undefined ? [`rules.${name}.maxTotal is missing.`] : [];
        }
        return [`rules.${name}: no agent creates a record with it, so it has no effect.`];
      }),
      ...Object.keys(flow)
        .filter((name) => creates(name) && !Object.hasOwn(rules, name))
        .map(
          (name) =>
            `an agent can create a record with "${name}", so rules.${name}.maxTotal is missing.`,
        ),
    ];
  },
});

/** What is wrong with one role that a state starts. */
const wrongStarter = operation({
  label: "presets.wrongStarter",
  input: z.object({
    role: z.string(),
    state: z.string(),
    entity: z.custom<Entity>(),
    preset: z.custom<Preset>(),
  }),
  run: (_, { input: { role, state, entity, preset } }) => {
    const one = Object.hasOwn(preset.roles, role) ? preset.roles[role] : undefined;
    if (!one) return [`wake.${state}: there is no role "${role}".`];
    return [
      ...(one.scope === undefined
        ? [`wake.${state} starts "${role}", so roles.${role}.scope is missing.`]
        : []),
      ...(Object.hasOwn(entity.rights, role)
        ? []
        : [`wake.${state} starts "${role}", which has no rights here.`]),
    ];
  },
});

/** What is wrong with the states that start somebody. */
const wrongWake = operation({
  label: "presets.wrongWake",
  input: inEntity,
  depends: { flowOf, wrongStarter },
  run: ({ flowOf, wrongStarter }, { input: { entity, preset } }) => {
    const states = new Set(
      Object.values(flowOf.run({ input: entity })).flatMap(({ from, to }) => [...from, to]),
    );
    return Object.entries(entity.wake ?? {}).flatMap(([state, roles]) => {
      if (!states.has(state)) return [`wake: the flow has no state "${state}".`];
      if (entity.final.includes(state)) {
        return [`wake.${state}: it is final, so nobody starts there.`];
      }
      return Object.keys(roles).flatMap((role) =>
        wrongStarter.run({ input: { role, state, entity, preset } }),
      );
    });
  },
});

/** The roles that a record starts. */
export const wokenIn = operation({
  label: "presets.wokenIn",
  input: z.custom<Preset>(),
  run: (_, { input: { entities = {} } }) =>
    new Set(
      Object.values(entities).flatMap(({ wake = {} }) => Object.values(wake).flatMap(Object.keys)),
    ),
});

/** The fields that only make sense when a record starts somebody. */
const wrongLimits = operation({
  label: "presets.wrongLimits",
  input: z.custom<Preset>(),
  depends: { wokenIn },
  run: ({ wokenIn }, { input: preset }) => {
    const { maxTurns, roles } = preset;
    const woken = wokenIn.run({ input: preset });
    const turns = maxTurns !== undefined;
    return [
      ...(woken.size && !turns ? ["maxTurns is missing."] : []),
      ...(!woken.size && turns ? ["No record starts an agent, so maxTurns has no effect."] : []),
      ...Object.entries(roles).flatMap(([name, { scope, maxParallel }]) => {
        const has = maxParallel !== undefined;
        if (scope === "record" && !has) return [`roles.${name}.maxParallel is missing.`];
        if (scope !== "record" && has) {
          return [
            `roles.${name}.maxParallel: only the scope "record" has more than one thread, so it has no effect.`,
          ];
        }
        return scope !== undefined && !woken.has(name)
          ? [`roles.${name}.scope: no record starts this role, so it has no effect.`]
          : [];
      }),
    ];
  },
});

/** All that is wrong with the entities of a preset. */
export const wrongEntities = operation({
  label: "presets.wrongEntities",
  input: z.custom<Preset>(),
  depends: { wrongFlow, wrongRights, wrongRules, wrongWake, wrongLimits },
  run: (deps, { input: preset }) => {
    const { wrongFlow, wrongRights, wrongRules, wrongWake, wrongLimits } = deps;
    return [
      ...Object.entries(preset.entities ?? {}).flatMap(([name, entity]) => {
        const input = { name, entity, preset };
        return [
          ...wrongFlow.run({ input }),
          ...wrongRights.run({ input }),
          ...wrongRules.run({ input }),
          ...wrongWake.run({ input }),
        ].map((why) => `entities.${name}: ${why}`);
      }),
      ...wrongLimits.run({ input: preset }),
    ];
  },
});

/** So many records agents may create, for each transition that creates. */
const totalsOf = operation({
  label: "presets.totalsOf",
  input: z.custom<Entity>(),
  run: (_, { input: { rules = {} } }) =>
    Object.fromEntries(
      Object.entries(rules).flatMap(([way, { maxTotal }]) =>
        maxTotal === undefined ? [] : [[way, maxTotal] as const],
      ),
    ),
});

/** All rules for the records of a project. */
export const modelOf = operation({
  label: "presets.modelOf",
  input: z.object({ preset: z.custom<Preset>(), pin: z.custom<Pin>() }),
  depends: { flowOf, totalsOf },
  run: ({ flowOf, totalsOf }, { input: { preset, pin } }): Model => {
    const { entities = {}, roles, maxTurns = 0 } = preset;
    const all = Object.entries(entities).map(([name, entity]) => {
      const { final, wake = {}, rights } = entity;
      const flow = flowOf.run({ input: entity });
      return [
        name,
        { flow, final, wake, rights, maxTotal: totalsOf.run({ input: entity }) },
      ] as const;
    });
    const many = Object.entries(roles).flatMap(([name, { maxParallel }]) =>
      maxParallel === undefined ? [] : [[name, maxParallel] as const],
    );
    return {
      preset: `${pin.preset}@${pin.version}`,
      epoch: pin.epoch ?? 0,
      maxTurns,
      entities: Object.fromEntries(all),
      maxParallel: Object.fromEntries(many),
    };
  },
});

/** What one role may do with the records of each entity. */
export const entitiesOf = operation({
  label: "presets.entitiesOf",
  input: z.object({ preset: z.custom<Preset>(), role: z.string() }),
  depends: { flowOf, totalsOf },
  run: (
    { flowOf, totalsOf },
    { input: { preset, role } },
  ): Record<string, EntityRight> | undefined => {
    const all = Object.entries(preset.entities ?? {}).flatMap(([name, entity]) => {
      const may = entity.rights[role];
      if (!may) return [];
      const maxTotal = totalsOf.run({ input: entity });
      const right = { flow: flowOf.run({ input: entity }), final: entity.final, may, maxTotal };
      return [[name, right] as const];
    });
    return all.length ? Object.fromEntries(all) : undefined;
  },
});
