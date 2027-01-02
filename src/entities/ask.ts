import { operation, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import type { Rights } from "@/presets/shapes";
import type { Thread } from "@/thread/shapes";
import { orderOf } from "@/thread/view";

import { boardOf, headsOf, linesOf, modelSlot, writeOn } from "./board";
import { findFor } from "./rules";
import { type RecordAnswer, type RecordAsk, recordAskShape } from "./shapes";
import { canWords, listWords, recordWords } from "./words";

// What an agent does with records. Its rights come from the preset version of its thread.

export const stateSlot = tag<Operation.Handle<Promise<Thread | undefined>, { thread: string }>>({
  label: "entities.state",
});

/** An agent that asks: its thread, and the work that it does now. */
type Asker = {
  readonly project: string;
  readonly thread: string;
  readonly role: Rights;
  /** The message of a person that its work comes from, and the task that a record gave it. */
  readonly asked?: number | undefined;
  readonly task?: string | undefined;
};

const asker = z.custom<Asker>();

const whoOf = operation({
  label: "entities.whoOf",
  input: asker,
  run: (_, { input: { thread, role, asked, task } }) => ({
    kind: "agent" as const,
    role: role.name,
    thread,
    asked,
    task,
  }),
});

const readOne = operation({
  label: "entities.readOne",
  input: z.object({ asker, key: z.string() }),
  depends: { model: modelSlot.required, whoOf, boardOf, findFor, linesOf, recordWords },
  run: async (deps, { input: { asker, key } }): Promise<RecordAnswer> => {
    const { model, whoOf, boardOf, findFor, linesOf, recordWords } = deps;
    const { project, role } = asker;
    const rules = await model.run({ input: { project } });
    if (!rules) return { text: "This project has no records.", good: false };

    const board = await boardOf.run({ input: { project } });
    const by = whoOf.run({ input: asker });
    const found = findFor.run({ input: { board, model: rules, by, key } });
    const right = found.kind === "found" ? role.entities?.[found.item.entity] : undefined;
    if (found.kind === "no" || !right) {
      return { text: "why" in found ? found.why : "Your role has no rights here.", good: false };
    }

    const entries = await linesOf.run({ input: { project, key, board } });
    return { text: recordWords.run({ input: { item: found.item, entries, right } }), good: true };
  },
});

/** What came of a write, with what the agent can do now. */
const writeOne = operation({
  label: "entities.writeOne",
  input: z.object({
    asker,
    ask: z.custom<Exclude<RecordAsk, { kind: "list" } | { kind: "read" }>>(),
  }),
  depends: { whoOf, writeOn, boardOf, canWords },
  run: async (deps, { input: { asker, ask } }): Promise<RecordAnswer> => {
    const { whoOf, writeOn, boardOf, canWords } = deps;
    const { project, role } = asker;
    const by = whoOf.run({ input: asker });
    const got = await writeOn.run({ input: { project, by, write: ask } });
    if (got.kind === "no") {
      const what = { create: "NOT CREATED", transition: "NOT MOVED", comment: "NOT WRITTEN" };
      return { text: `${what[ask.kind]}. ${got.why}`, good: false };
    }

    const { items } = await boardOf.run({ input: { project } });
    const item = items.find(({ key }) => key === got.key);
    const right = item && role.entities?.[item.entity];
    const can = right ? ` ${canWords.run({ input: { right, state: item.state } })}` : "";
    return { text: `Done. ${got.key} is in "${item?.state}".${can}`, good: true };
  },
});

/** The thread that asks. None: it has no records. */
const askerOf = operation({
  label: "entities.askerOf",
  input: z.object({ thread: z.string() }),
  depends: { state: stateSlot.required, orderOf },
  run: async ({ state, orderOf }, { input }): Promise<Asker | undefined> => {
    const thread = await state.run({ input });
    // Strangers can write in it, so its agent sees no records.
    if (!thread?.role?.entities || thread.outside) return undefined;

    const { id, project, role, asked = 0, turn } = thread;
    const order = turn && orderOf.run({ input: { thread, task: turn.task.id } });
    return { project, thread: id, role, asked, task: order?.task };
  },
});

/** An agent asks for records, or changes them. */
export const ask = operation({
  label: "entities.ask",
  input: z.object({ thread: z.string(), ask: recordAskShape }),
  depends: { askerOf, headsOf, listWords, readOne, writeOne },
  run: async (deps, { input: { thread, ask } }): Promise<RecordAnswer> => {
    const { askerOf, headsOf, listWords, readOne, writeOne } = deps;
    const asker = await askerOf.run({ input: { thread } });
    if (!asker) return { text: "You have no rights to records.", good: false };

    const { project, role } = asker;
    switch (ask.kind) {
      case "list": {
        const heads = await headsOf.run({ input: { project } });
        return { text: listWords.run({ input: { heads, role } }), good: true };
      }
      case "read":
        return readOne.run({ input: { asker, key: ask.record } });
      case "create":
      case "transition":
      case "comment":
        return writeOne.run({ input: { asker, ask } });
    }
  },
});
