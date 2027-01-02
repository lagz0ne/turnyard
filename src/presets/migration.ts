import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { boardOf } from "@/entities/board";
import { recordSlot } from "@/records/shape";
import { listSlot } from "@/stores/slots";

import { planMemory } from "./memory";
import { changeIndex, followed, type Index, lastOf, named, pinOf } from "./papers";
import { ARCHIVE, type Follow, movesShape, type Pin, pinShape, type Plan } from "./shapes";

// A project moves to another preset as a whole: a plan first, and then one write. Its threads end, because
// each one keeps the version that it started with. So nothing may be open.

type No = { readonly kind: "no"; readonly why: readonly string[] };

export type Planned = { readonly kind: "plan"; readonly plan: Plan } | No;

export type Migrated = { readonly kind: "done"; readonly plan: Plan } | No;

type Ends = { readonly kind: "ends"; readonly from: Follow; readonly to: Pin };

const nameOf = operation({
  label: "migration.nameOf",
  input: pinShape,
  run: (_, { input: { preset, version } }) => `${preset}@${version}`,
});

const way = { project: z.string(), preset: z.string() };

const asked = z.object({
  ...way,
  /** Where memories go that have no place of the same name there. */
  moves: z.optional(movesShape),
});

/** From where, and to where. */
const endsOf = operation({
  label: "migration.endsOf",
  input: z.object(way),
  depends: { named, followed, pinOf, lastOf, nameOf },
  run: async (deps, { input: { project, preset } }): Promise<Ends | No> => {
    const { named, followed, pinOf, lastOf, nameOf } = deps;
    const from = await followed.run({ input: { project } });
    if (!from || !named.run().includes(project)) {
      return { kind: "no", why: [`There is no project "${project}" that follows a preset.`] };
    }

    const to = await pinOf.run({ input: { name: preset } });
    if (!to) {
      const why = `There is no preset "${preset}". There is: ${await lastOf.run()}.`;
      return { kind: "no", why: [why] };
    }

    const name = nameOf.run({ input: to });
    return name === nameOf.run({ input: from })
      ? { kind: "no", why: [`"${project}" follows ${name} already.`] }
      : { kind: "ends", from, to };
  },
});

/** The threads that end, what is open now, and where the memories go. */
const planOf = operation({
  label: "migration.planOf",
  input: z.object({ project: z.string(), ends: z.custom<Ends>(), moves: movesShape }),
  depends: { list: listSlot.required, nameOf, planMemory, boardOf },
  run: async (
    { list, nameOf, planMemory, boardOf },
    { input: { project, ends, moves } },
  ): Promise<Planned> => {
    const { from, to } = ends;
    const memory = await planMemory.run({ input: { project, from, to, moves } });
    if (memory.kind === "no") return memory;

    const { kind: _kind, ...goes } = memory;
    const rows = await list.find({ project });
    const { items } = await boardOf.run({ input: { project } });
    const now = from.epoch ?? 0;
    const plan: Plan = {
      ...goes,
      project,
      from: nameOf.run({ input: from }),
      to: nameOf.run({ input: to }),
      // The others ended at an earlier migration.
      ends: rows.filter(({ epoch }) => epoch === now).length,
      open: rows
        .filter(({ state }) => state !== "rests")
        .map(({ id, title, state }) => ({ id, title, state })),
      records: items
        .filter(({ isFinal, epoch }) => !isFinal && epoch === now)
        .map(({ key, title, state }) => ({ key, title, state })),
    };
    return { kind: "plan", plan };
  },
});

/** Says what a migration does. It changes nothing. */
export const planned = operation({
  label: "migration.planned",
  input: asked,
  depends: { endsOf, planOf },
  run: async ({ endsOf, planOf }, { input }): Promise<Planned> => {
    const ends = await endsOf.run({ input });
    if (ends.kind === "no") return ends;
    const { project, moves = {} } = input;
    return planOf.run({ input: { project, ends, moves } });
  },
});

/** The project follows the new one from here on. False: somebody else moved it first. */
const write = operation({
  label: "migration.write",
  input: z.object({
    project: z.string(),
    ends: z.custom<Ends>(),
    memory: z.custom<Plan["memory"]>(),
  }),
  depends: { changeIndex, nameOf },
  run: async ({ changeIndex, nameOf }, { input: { project, ends, memory } }) => {
    const { from, to } = ends;
    const epoch = from.epoch ?? 0;
    // The memories stay as they are. This says where they are from now on, so it is one write.
    const went = Object.fromEntries(memory.map(({ from, to = from }) => [from, to]));
    const moves = { ...from.moves, [epoch]: went };
    let isMine = false;
    const change = (had: Index): Index => {
      const now = new Map(Object.entries(had.follows ?? {})).get(project);
      isMine =
        now !== undefined &&
        (now.epoch ?? 0) === epoch &&
        nameOf.run({ input: now }) === nameOf.run({ input: from });
      if (!isMine) return had;
      return { ...had, follows: { ...had.follows, [project]: { ...to, epoch: epoch + 1, moves } } };
    };

    await changeIndex.run({ input: { change } });
    return isMine;
  },
});

/** What stops a migration. */
const openIn = operation({
  label: "migration.openIn",
  input: z.custom<Plan>(),
  run: (_, { input: { open, records, memory, places } }) => {
    const homeless = memory.filter(({ to }) => to === undefined);
    return [
      ...(open.length ? ["These threads are not over yet:"] : []),
      ...open.map(({ id, state }) => `${id}: ${state}`),
      ...(records.length ? ["These records are not done yet:"] : []),
      ...records.map(({ key, state }) => `${key}: ${state}`),
      ...homeless.map(
        ({ from, count }) =>
          `${count} memories of "${from}" need a place: ${[...places, ARCHIVE].join(", ")}.`,
      ),
    ];
  },
});

/** Moves the whole project, in one step. A task that came at the same moment goes to its end, with the
 * old preset. */
export const migrate = operation({
  label: "migration.migrate",
  input: z.extend(asked, {
    /** What you saw in the plan, such as "chat@1". */
    from: z.string(),
    by: z.string(),
  }),
  depends: { endsOf, planOf, openIn, write, record: recordSlot.required },
  run: async (
    { endsOf, planOf, openIn, write, record },
    { input: { project, preset, moves = {}, from, by } },
  ): Promise<Migrated> => {
    const ends = await endsOf.run({ input: { project, preset } });
    if (ends.kind === "no") return ends;

    const got = await planOf.run({ input: { project, ends, moves } });
    if (got.kind === "no") return got;
    const { plan } = got;
    const why = openIn.run({ input: plan });
    if (why.length) return { kind: "no", why };

    const { memory } = plan;
    const isMine = plan.from === from && (await write.run({ input: { project, ends, memory } }));
    if (!isMine) {
      const why = `"${project}" does not follow ${from} any more. Look at a new plan.`;
      return { kind: "no", why: [why] };
    }

    const what = `project ${project} moved from ${plan.from} to ${plan.to}`;
    await record.run({ input: { fact: { kind: "rule", what, by } } });
    return { kind: "done", plan };
  },
});

/** The preset that a project moved to after this thread started. None: the thread goes on. */
export const ended = operation({
  label: "migration.ended",
  input: z.object({ project: z.string(), epoch: z.number() }),
  depends: { followed, nameOf },
  run: async ({ followed, nameOf }, { input: { project, epoch } }): Promise<string | undefined> => {
    const now = await followed.run({ input: { project } });
    return now && (now.epoch ?? 0) > epoch ? nameOf.run({ input: now }) : undefined;
  },
});
