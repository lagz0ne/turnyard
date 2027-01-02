import { capsule, operation } from "@tinkered/core";
import { z } from "zod/mini";

import { serverName } from "@/stores/alone";
import { openBell } from "@/stores/bell";
import { bookSlot, limitsSlot, liveSlot } from "@/stores/slots";
import { SERVED } from "@/thread/hint";

import { ask, stateSlot } from "./ask";
import { headsOf, modelSlot, projectsSlot, showOne, writeOn } from "./board";
import { overs, round, servedSlot, serveSlot } from "./round";
import { waysFrom } from "./rules";
import { type Head, type Make, type Shown, writeShape } from "./shapes";

// The records of a project: what people and agents work on together, as its preset says it. A record has a
// state, and a line of a person or an agent can start the role that works there.

/** The records of one project, or of all. */
const list = operation({
  label: "entities.list",
  input: z.object({ project: z.optional(z.string()) }),
  depends: { projects: projectsSlot.required, headsOf },
  run: async ({ projects, headsOf }, { input: { project: one } }): Promise<Head[]> => {
    const names = projects.filter((name) => one === undefined || name === one);
    const all = await Promise.all(names.map((project) => headsOf.run({ input: { project } })));
    return all.flat().toSorted((a, b) => b.changed - a.changed);
  },
});

const show = operation({
  label: "entities.show",
  input: z.object({ project: z.string(), key: z.string() }),
  depends: { showOne },
  run: ({ showOne }, { input }): Promise<Shown | undefined> => showOne.run({ input }),
});

/** A person changes a record, or makes one. */
const change = operation({
  label: "entities.change",
  input: z.object({ project: z.string(), by: z.string(), write: writeShape }),
  depends: { writeOn },
  run: async (
    { writeOn },
    { input: { project, by: name, write } },
  ): Promise<
    { readonly kind: "done"; readonly key: string } | { readonly kind: "no"; readonly why: string }
  > => {
    const got = await writeOn.run({ input: { project, by: { kind: "person", name }, write } });
    return got.kind === "no" ? got : { kind: "done", key: got.key ?? "" };
  },
});

const PERSON = { kind: "person", name: "" } as const;

/** What a person can create, in each project. */
const makes = operation({
  label: "entities.makes",
  depends: { projects: projectsSlot.required, model: modelSlot.required, waysFrom },
  run: async ({ projects, model, waysFrom }): Promise<Make[]> => {
    const all = await Promise.all(
      projects.map(async (project) => {
        const rules = await model.run({ input: { project } });

        return Object.entries(rules?.entities ?? {}).flatMap(([name, entity]) =>
          waysFrom.run({ input: { entity, by: PERSON, state: "" } }).map((transition) => {
            const names = Object.keys(entity.wake[entity.flow[transition]?.to ?? ""] ?? {});
            return { project, entity: name, transition, names };
          }),
        );
      }),
    );
    return all.flat();
  },
});

export const entities = capsule({
  label: "entities",
  config: {
    book: bookSlot.required,
    live: liveSlot.required,
    limits: limitsSlot.required,
    server: serverName.required,
    model: modelSlot.required,
    projects: projectsSlot.required,
    serve: serveSlot.required,
    served: servedSlot.required,
    state: stateSlot.required,
  },
  exports: { list, show, makes, change, ask },
  hooks: {
    async start({ load, run, settle, next, closing, log, defer }) {
      await next();
      const works = { role: "worker", explain: "Starts agents for the records" } as const;
      const rings = { role: "worker", explain: "Wakes a loop" } as const;
      await load(overs, { role: "state", explain: "Threads with work that is over" });

      const rounds = async () => {
        const bell = await run(openBell, { input: { topic: SERVED } }, rings);
        while (!closing.aborted) {
          const done = await settle(round, {}, works);
          if (done.status !== "success") log.warn("records: a store did not answer");
          await bell.wait(done.status === "success" ? done.value : 1000, closing);
        }
        bell.end();
      };
      const loop = rounds();
      defer(async () => {
        await loop;
      });
    },
  },
});
