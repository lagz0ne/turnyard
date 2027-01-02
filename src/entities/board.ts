import { operation, resource, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import type { Model } from "@/presets/shapes";
import { changePaper } from "@/stores/book";
import { bookSlot, liveSlot } from "@/stores/slots";
import { ROWS, SERVED, tellAll } from "@/thread/hint";

import { EMPTY, needOf, waysFrom, write, type Done, type No, type Same, type Who } from "./rules";
import {
  type Board,
  boardShape,
  entryShape,
  type Entry,
  type Head,
  type Item,
  type Shown,
  type Write,
} from "./shapes";

// Where the records of a project are kept. One paper has the state of all of them, and each record has a
// paper with its lines. A line is in the first paper until it is in the second one, so none gets lost.

/** The rules of a project. None: it follows no preset. */
export const modelSlot = tag<Operation.Handle<Promise<Model | undefined>, { project: string }>>({
  label: "entities.model",
});

/** The projects of this server. */
export const projectsSlot = tag<readonly string[]>({ label: "entities.projects" });

const boardIn = operation({
  label: "entities.boardIn",
  input: z.object({ text: z.optional(z.string()) }),
  run: (_, { input: { text } }): Board =>
    text === undefined ? EMPTY : boardShape.parse(JSON.parse(text)),
});

const entriesShape = z.array(entryShape);

const entriesIn = operation({
  label: "entities.entriesIn",
  input: z.object({ text: z.optional(z.string()) }),
  run: (_, { input: { text } }): Entry[] =>
    text === undefined ? [] : entriesShape.parse(JSON.parse(text)),
});

const paperOf = operation({
  label: "entities.paperOf",
  input: z.object({ project: z.string(), key: z.optional(z.string()) }),
  run: (_, { input: { project, key } }) =>
    key === undefined ? `entities ${project}` : `entity ${project} ${key}`,
});

export const boardOf = operation({
  label: "entities.boardOf",
  input: z.object({ project: z.string() }),
  depends: { book: bookSlot.required, paperOf, boardIn },
  run: async ({ book, paperOf, boardIn }, { input }) =>
    boardIn.run({ input: { text: await book.read(paperOf.run({ input })) } }),
});

/** The projects where this server must do something now: a change left work. */
export const touched = resource({
  label: "entities.touched",
  factory: () => new Set<string>(),
});

/** Changes the board of a project. `change` can run more than once. When it answers the same board,
 * nothing is written. */
export const changeBoard = operation({
  label: "entities.changeBoard",
  input: z.object({ project: z.string(), change: z.custom<(board: Board) => Board>() }),
  depends: { paperOf, boardIn, changePaper, touched, tellAll, live: liveSlot.required },
  run: async (deps, { input: { project, change } }) => {
    const { paperOf, boardIn, changePaper, touched, tellAll, live } = deps;
    let isNew = false;

    const next = (text: string | undefined) => {
      const had = boardIn.run({ input: { text } });
      const board = change(had);
      isNew = board !== had;
      return isNew ? JSON.stringify(board) : (text ?? JSON.stringify(EMPTY));
    };
    await changePaper.run({ input: { name: paperOf.run({ input: { project } }), change: next } });
    if (!isNew) return;

    touched.add(project);
    await tellAll.run({ input: { kind: "records" } });
    // One can need you now, so your phone hears it. And the next work can start.
    await live.say(ROWS, "");
    await live.say(SERVED, "");
  },
});

/** Puts the new lines of a project into the papers of their records, and then takes them off the board. */
export const moveLines = operation({
  label: "entities.moveLines",
  input: z.object({ project: z.string() }),
  depends: { boardOf, paperOf, entriesIn, changePaper, changeBoard },
  run: async (deps, { input: { project } }) => {
    const { boardOf, paperOf, entriesIn, changePaper, changeBoard } = deps;
    const { fresh } = await boardOf.run({ input: { project } });
    if (!fresh.length) return;

    for (const [key, lines] of Map.groupBy(fresh, ({ key }) => key)) {
      const change = (text: string | undefined) => {
        const had = entriesIn.run({ input: { text } });
        const last = had.at(-1)?.n ?? 0;
        const more = lines.map(({ entry }) => entry).filter(({ n }) => n > last);
        return JSON.stringify([...had, ...more]);
      };
      await changePaper.run({ input: { name: paperOf.run({ input: { project, key } }), change } });
    }

    const moved = new Set(fresh.map(({ key, entry }) => `${key} ${entry.n}`));
    const change = (board: Board) => {
      const left = board.fresh.filter(({ key, entry }) => !moved.has(`${key} ${entry.n}`));
      return left.length === board.fresh.length ? board : { ...board, fresh: left };
    };
    await changeBoard.run({ input: { project, change } });
  },
});

/** The lines of a record, also the ones that are not in its paper yet. */
export const linesOf = operation({
  label: "entities.linesOf",
  input: z.object({ project: z.string(), key: z.string(), board: z.custom<Board>() }),
  depends: { book: bookSlot.required, paperOf, entriesIn },
  run: async ({ book, paperOf, entriesIn }, { input: { project, key, board } }) => {
    const text = await book.read(paperOf.run({ input: { project, key } }));
    const had = entriesIn.run({ input: { text } });
    const last = had.at(-1)?.n ?? 0;
    const more = board.fresh.filter((one) => one.key === key && one.entry.n > last);
    return [...had, ...more.map(({ entry }) => entry)];
  },
});

/** A record in a list, as people read it. */
export const headOf = operation({
  label: "entities.headOf",
  input: z.object({ project: z.string(), item: z.custom<Item>(), model: z.custom<Model>() }),
  depends: { needOf },
  run: ({ needOf }, { input: { project, item, model } }): Head => {
    const { key, entity, title, state, isFinal, last, changed, epoch, works, due } = item;
    return {
      project,
      key,
      entity,
      title,
      state,
      isFinal,
      isOld: epoch !== model.epoch,
      last,
      changed,
      works: Object.entries(works).map(([role, { thread }]) => ({ role, thread })),
      waits: Object.keys(due),
      need: needOf.run({ input: { item, model } }),
    };
  },
});

/** All records of a project: the ones that changed last are first. */
export const headsOf = operation({
  label: "entities.headsOf",
  input: z.object({ project: z.string() }),
  depends: { model: modelSlot.required, boardOf, headOf },
  run: async ({ model, boardOf, headOf }, { input: { project } }): Promise<Head[]> => {
    const rules = await model.run({ input: { project } });
    const { items } = await boardOf.run({ input: { project } });
    if (!rules) return [];
    return items
      .map((item) => headOf.run({ input: { project, item, model: rules } }))
      .toSorted((a, b) => b.changed - a.changed);
  },
});

/** One record, with what a person can do. */
export const showOne = operation({
  label: "entities.showOne",
  input: z.object({ project: z.string(), key: z.string() }),
  depends: { model: modelSlot.required, boardOf, headOf, linesOf, waysFrom },
  run: async (deps, { input: { project, key } }): Promise<Shown | undefined> => {
    const { model, boardOf, headOf, linesOf, waysFrom } = deps;
    const rules = await model.run({ input: { project } });
    const board = await boardOf.run({ input: { project } });
    const item = board.items.find((one) => one.key === key);
    if (!item || !rules) return undefined;

    const head = headOf.run({ input: { project, item, model: rules } });
    const entries = await linesOf.run({ input: { project, key, board } });
    const entity = head.isOld ? undefined : rules.entities[item.entity];
    if (!entity) return { ...head, entries, ways: [], names: [] };

    const { state } = item;
    const ways = waysFrom.run({ input: { entity, by: { kind: "person", name: "" }, state } });
    return {
      ...head,
      entries,
      ways: ways.map((name) => ({ name, to: entity.flow[name]?.to ?? state })),
      names: Object.keys(entity.wake[state] ?? {}),
    };
  },
});

/** Somebody changes a record, or makes one. */
export const writeOn = operation({
  label: "entities.writeOn",
  input: z.object({ project: z.string(), by: z.custom<Who>(), write: z.custom<Write>() }),
  depends: { model: modelSlot.required, changeBoard, write },
  run: async (deps, { input, clock }): Promise<Omit<Done, "board"> | No | Same> => {
    const { model, changeBoard, write } = deps;
    const { project, by, write: does } = input;
    const rules = await model.run({ input: { project } });
    if (!rules) return { kind: "no", why: `The project "${project}" follows no preset.` };

    const now = clock.currentTimeMillis();
    let got: Done | No | Same = { kind: "same" };
    const change = (board: Board) => {
      got = write.run({ input: { board, model: rules, by, now, write: does } });
      return got.kind === "done" ? got.board : board;
    };
    await changeBoard.run({ input: { project, change } });
    return got;
  },
});
