import { operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import { recordSlot } from "@/records/shape";
import { listSlot, type Row, threadsSlot } from "@/stores/slots";

import { change, type Changed } from "./change";
import { forgetSlot } from "./seats";
import type { Body, Task, Thread } from "./shapes";

// You delete a thread. Its words go at once, in one step. Its files are on machines, and one of them can
// be off: each machine asks which threads are gone, and removes what it has.

/** What a machine must remove. */
export const goneShape = z.object({
  /** The threads that you deleted. */
  gone: z.array(
    z.object({
      id: z.string(),
      project: z.string(),
      /** Commits that do not have the name of the thread: the files that you gave it, and its pushes. */
      saves: z.array(z.string()),
    }),
  ),
  /** These commits stay: another thread still starts from them. */
  kept: z.array(z.string()),
});

export type Gone = z.infer<typeof goneShape>;

/** A call keeps its own data. Only a push has a commit in it. */
const pushShape = z.object({ commit: z.string() });

const commitOf = operation({
  label: "gone.commitOf",
  input: z.object({ data: z.optional(z.string()) }),
  run: (_, { input: { data } }): string[] => {
    const push = data === undefined ? undefined : pushShape.safeParse(JSON.parse(data)).data;
    return push ? [push.commit] : [];
  },
});

/** The commits that a line names. */
const savesIn = operation({
  label: "gone.savesIn",
  input: z.object({ body: z.custom<Body>() }),
  depends: { commitOf },
  run: ({ commitOf }, { input: { body } }): string[] => {
    if (body.kind === "task") return (body.task.files ?? []).map(({ save }) => save);
    if (body.kind === "wanted") return commitOf.run({ input: { data: body.data } });
    if (body.kind !== "question" || !("call" in body.question)) return [];
    return commitOf.run({ input: { data: body.question.call.data } });
  },
});

/** The commits that its tasks start from. */
const savesOf = operation({
  label: "gone.savesOf",
  input: z.object({ tasks: z.array(z.custom<Task>()) }),
  run: (_, { input: { tasks } }) =>
    tasks.flatMap(({ from, files = [] }) => [
      ...(from ? [from.save] : []),
      ...files.map(({ save }) => save),
    ]),
});

/** The commit of a push that waits, or that goes out now. */
const pushOf = operation({
  label: "gone.pushOf",
  input: z.object({ thread: z.custom<Thread>() }),
  depends: { commitOf },
  run: ({ commitOf }, { input: { thread } }) => {
    const { turn, question } = thread;
    const call = question && "call" in question ? question.call : turn?.effect;
    return commitOf.run({ input: { data: call?.data } });
  },
});

/** What a thread still needs of others: a thread that its first run starts from, and commits. */
const needsOf = operation({
  label: "gone.needsOf",
  input: z.object({ thread: z.custom<Thread>() }),
  depends: { pushOf, savesOf },
  run: ({ pushOf, savesOf }, { input: { thread } }) => {
    const { saved, origin, parent, waiting, turn, lease } = thread;
    // Until its files change, its last save is the one of the other thread.
    const first = [origin?.save, parent?.save].filter((save) => save !== undefined);

    return {
      threads: origin && lease.n === 0 ? [origin.thread] : [],
      saves: [
        ...first.filter((save) => save === saved),
        ...savesOf.run({ input: { tasks: turn ? [turn.task, ...waiting] : waiting } }),
        ...pushOf.run({ input: { thread } }),
      ],
    };
  },
});

type Needs = { readonly rev: number; readonly threads: string[]; readonly saves: string[] };

/** What each thread needs, as this server saw it last. */
const needs = resource({ label: "gone.needs", factory: () => new Map<string, Needs>() });

/** Each thread, with the number of its last change. */
const revsOf = operation({
  label: "gone.revsOf",
  depends: { threads: threadsSlot.required, list: listSlot.required },
  run: async ({ threads, list }) => {
    const rows = await list.find({});
    // A new one can be missing in the list for a moment.
    const all = new Map((await threads.busy("all")).map((id) => [id, Infinity]));
    for (const { id, rev } of rows) all.set(id, rev);
    return all;
  },
});

/** Looks again at each thread that changed. */
const readNeeds = operation({
  label: "gone.readNeeds",
  depends: { threads: threadsSlot.required, revsOf, needs, needsOf },
  run: async ({ threads, revsOf, needs, needsOf }) => {
    const revs = await revsOf.run();
    for (const id of needs.keys()) if (!revs.has(id)) needs.delete(id);

    for (const [id, rev] of revs) {
      const known = needs.get(id);
      if (known && known.rev >= rev) continue;

      const thread = await threads.load(id);
      if (thread) needs.set(id, { rev: thread.rev, ...needsOf.run({ input: { thread } }) });
    }
    return [...needs.values()];
  },
});

/** Another server can still write a step from the moment before. */
const SOON = 60_000;

/** The deleted threads whose files can go. One that another thread still starts from is not in it yet. */
export const gone = operation({
  label: "harness.gone",
  depends: {
    threads: threadsSlot.required,
    list: listSlot.required,
    forget: forgetSlot.required,
    readNeeds,
  },
  run: async ({ threads, list, forget, readNeeds }, { clock }): Promise<Gone> => {
    const now = clock.currentTimeMillis();
    const rows: readonly Row[] = (await list.gone()).filter(({ at }) => at + SOON <= now);
    if (!rows.length) return { gone: [], kept: [] };

    // The server that deleted one can have stopped right after that.
    for (const [project, some] of Map.groupBy(rows, (row) => row.project)) {
      await forget.run({ input: { project, threads: some.map(({ id }) => id) } });
    }

    const all = await readNeeds.run();
    const used = new Set(all.flatMap(({ threads }) => threads));
    const found: Gone["gone"] = [];
    for (const { id, project } of rows.filter(({ id }) => !used.has(id))) {
      const thread = await threads.load(id);
      if (!thread?.gone) continue;
      found.push({ id, project, saves: thread.gone.saves });
    }
    return { gone: found, kept: [...new Set(all.flatMap(({ saves }) => saves))] };
  },
});

/** You delete a thread that rests. */
export const remove = operation({
  label: "harness.remove",
  input: z.object({ thread: z.string(), by: z.string() }),
  depends: {
    threads: threadsSlot.required,
    change,
    savesIn,
    forget: forgetSlot.required,
    record: recordSlot.required,
  },
  run: async (deps, { input: { thread: id, by } }): Promise<Changed> => {
    const { threads, change, savesIn, forget, record } = deps;
    const saves = new Set<string>();
    let after = 0;
    for (;;) {
      const lines = await threads.read({ id, after, most: 500 });
      for (const { body } of lines) {
        for (const save of savesIn.run({ input: { body } })) saves.add(save);
      }
      const last = lines.at(-1);
      if (!last) break;
      after = last.n;
    }

    const got = await change.run({ input: { id, input: { kind: "delete", saves: [...saves] } } });
    if (got.kind === "step") {
      const { project } = got.thread;
      await forget.run({ input: { project, threads: [id] } });
      await record.run({
        input: { fact: { kind: "rule", what: "deleted a thread", by, thread: id } },
      });
    }
    return got;
  },
});
