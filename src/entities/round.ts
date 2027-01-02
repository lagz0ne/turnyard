import { operation, resource, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import type { Model } from "@/presets/shapes";
import { isAlone } from "@/stores/alone";
import { bookSlot, liveSlot } from "@/stores/slots";
import { SERVED } from "@/thread/hint";
import { REPAIR } from "@/thread/numbers";
import type { Over, Served } from "@/thread/serve";

import {
  boardOf,
  changeBoard,
  linesOf,
  modelSlot,
  moveLines,
  projectsSlot,
  touched,
} from "./board";
import { over, sent } from "./rules";
import type { Board, Item, Work } from "./shapes";
import { taskWords } from "./words";

// The board says which role works on which record. This gives the work to the threads, and brings its end
// back. Each step can come twice: the second one changes nothing. So a server that stops in the middle
// is no problem: another one goes on.

/** Gives work to a thread. */
export const serveSlot = tag<
  Operation.Handle<
    Promise<Served>,
    {
      project: string;
      role: string;
      only: boolean;
      record: string;
      task: string;
      text: string;
      asked: number;
    }
  >
>({ label: "entities.serve" });

/** What is over in a thread. `heard`: we know the end of this task now. None: the thread is gone. */
export const servedSlot = tag<
  Operation.Handle<
    Promise<{ readonly project: string; readonly over: Over } | undefined>,
    { thread: string; heard?: string | undefined }
  >
>({ label: "entities.served" });

const jobShape = z.object({
  project: z.string(),
  model: z.custom<Model>(),
  board: z.custom<Board>(),
  item: z.custom<Item>(),
  role: z.string(),
  work: z.custom<Work>(),
});

/** The work of a role on a record ends. */
const endWork = operation({
  label: "entities.endWork",
  input: z.object({
    project: z.string(),
    key: z.string(),
    task: z.string(),
    how: z.string(),
    text: z.string(),
  }),
  depends: { model: modelSlot.required, changeBoard, over },
  run: async (deps, { input, clock }) => {
    const { model, changeBoard, over } = deps;
    const { project, key, task, how, text } = input;
    const rules = await model.run({ input: { project } });
    if (!rules) return;

    const now = clock.currentTimeMillis();
    const change = (board: Board) => {
      const { works = {} } = board.items.find((item) => item.key === key) ?? {};
      const role = Object.keys(works).find((name) => works[name]?.task === task);
      if (role === undefined) return board;
      const end = { how, text };
      return over.run({ input: { board, model: rules, now, key, role, task, end } });
    };
    await changeBoard.run({ input: { project, change } });
  },
});

/** Gives one piece of work to its thread. When nobody can do it, it ends, and the record says why. */
const give = operation({
  label: "entities.give",
  input: jobShape,
  depends: { serve: serveSlot.required, linesOf, taskWords, changeBoard, sent, endWork },
  run: async (deps, { input }) => {
    const { serve, linesOf, taskWords, changeBoard, sent, endWork } = deps;
    const { project, model, board, item, role, work } = input;
    const { key, asked, entity } = item;
    const { task } = work;

    const entries = await linesOf.run({ input: { project, key, board } });
    const { flow = {}, final = [], rights = {}, maxTotal = {} } = model.entities[entity] ?? {};
    const right = { flow, final: [...final], may: rights[role] ?? [], maxTotal };
    const text = taskWords.run({ input: { item, work, role, entries, right } });
    const only = model.maxParallel[role] !== undefined;
    const got = await serve.run({ input: { project, role, only, record: key, task, text, asked } });
    if (got.kind === "no") {
      await endWork.run({ input: { project, key, task, how: "failed", text: got.why } });
      return;
    }

    const { thread } = got;
    const change = (now: Board) => sent.run({ input: { board: now, key, role, task, thread } });
    await changeBoard.run({ input: { project, change } });
  },
});

/** Brings back what is over in a thread, and then tells it that we know. */
const bring = operation({
  label: "entities.bring",
  input: z.object({ thread: z.string() }),
  depends: { served: servedSlot.required, endWork },
  run: async ({ served, endWork }, { input: { thread } }) => {
    const got = await served.run({ input: { thread } });
    if (!got) return false;

    const { project, over } = got;
    for (const { record: key, task, end } of over) {
      const { how, text } = end;
      await endWork.run({ input: { project, key, task, how, text } });
      await served.run({ input: { thread, heard: task } });
    }
    return true;
  },
});

/** Each piece of work on a board. */
const worksOn = operation({
  label: "entities.worksOn",
  input: z.object({ board: z.custom<Board>() }),
  run: (_, { input: { board } }) =>
    board.items.flatMap((item) =>
      Object.entries(item.works).map(([role, work]) => ({ item, role, work })),
    ),
});

/** All that a board wants now: its lines go into their papers, and its work to the threads. */
const serveBoard = operation({
  label: "entities.serveBoard",
  input: z.object({ project: z.string() }),
  depends: { model: modelSlot.required, moveLines, boardOf, worksOn, give },
  run: async ({ model, moveLines, boardOf, worksOn, give }, { input: { project } }) => {
    await moveLines.run({ input: { project } });
    const rules = await model.run({ input: { project } });
    if (!rules) return;

    const board = await boardOf.run({ input: { project } });
    for (const { item, role, work } of worksOn.run({ input: { board } })) {
      if (work.thread !== undefined) continue;
      await give.run({ input: { project, model: rules, board, item, role, work } });
    }
  },
});

/** The words of a lost server, and of a lost ring: looks at all work of one project again. */
const repairBoard = operation({
  label: "entities.repairBoard",
  input: z.object({ project: z.string() }),
  depends: { book: bookSlot.required, boardOf, worksOn, bring, endWork, serveBoard },
  run: async (deps, { input: { project } }) => {
    const { book, boardOf, worksOn, bring, endWork, serveBoard } = deps;
    if ((await book.read(`entities ${project}`)) === undefined) return;

    const board = await boardOf.run({ input: { project } });
    for (const { item, work } of worksOn.run({ input: { board } })) {
      const { task, thread } = work;
      if (thread === undefined || (await bring.run({ input: { thread } }))) continue;
      const text = "You deleted its thread.";
      await endWork.run({ input: { project, key: item.key, task, how: "dropped", text } });
    }
    await serveBoard.run({ input: { project } });
  },
});

/** The threads whose work is over, from any server. */
export const overs = resource({
  label: "entities.overs",
  depends: { live: liveSlot.required },
  factory: ({ live }, { defer }) => {
    const threads = new Set<string>();
    defer(live.hear(SERVED, (thread) => void (thread && threads.add(thread))));
    return threads;
  },
});

/** When this server last looked at all. */
const looked = resource({ label: "entities.looked", factory: () => ({ at: 0 }) });

const repair = operation({
  label: "entities.repair",
  depends: { projects: projectsSlot.required, looked, isAlone, repairBoard },
  run: async ({ projects, looked, isAlone, repairBoard }, { clock }) => {
    const now = clock.currentTimeMillis();
    if (now < looked.at + REPAIR) return;
    looked.at = now;
    if (!(await isAlone.run({ input: { work: "records" } }))) return;

    for (const project of projects) await repairBoard.run({ input: { project } });
  },
});

/** One round. It answers how long the next one can wait. */
export const round = operation({
  label: "entities.round",
  depends: { overs, touched, looked, bring, serveBoard, repair },
  run: async ({ overs, touched, looked, bring, serveBoard, repair }, { clock }) => {
    for (const thread of overs) {
      overs.delete(thread);
      await bring.run({ input: { thread } });
    }
    await repair.run();

    for (const project of touched) {
      touched.delete(project);
      await serveBoard.run({ input: { project } });
    }
    if (overs.size || touched.size) return 0;
    return Math.max(0, looked.at + REPAIR - clock.currentTimeMillis());
  },
});
