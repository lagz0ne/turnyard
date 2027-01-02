import { capsule, data, operation, resource, tag } from "@tinkered/core";
import { z } from "zod/mini";

import { piecesOf } from "@/parts";
import type { Piece } from "@/parts/shape";
import { STATES } from "@/screens/shapes";
import { copiesShape } from "@/thread/shapes";

import { api, board, type LineView, PAGE, type RowView, type Said } from "./contract";

// What only this phone knows: words that are not sent yet, what you saw already, and how the parts
// of the server become a picture. The views read this and call it. They keep nothing.

/** Keeps a word on this phone, such as `localStorage`. */
type Shelf = Pick<Storage, "getItem" | "setItem">;

const shelf = tag<Shelf>({ label: "hand.shelf" });
/** Puts text where you can paste it. */
const paste = tag<Pick<Clipboard, "writeText">>({ label: "hand.paste" });

const draftShape = z.object({
  /** A thread, a question, or "" for a new thread. */
  for: z.string(),
  text: z.string(),
  how: z.enum(["next", "now"]),
  /** The time of this place at which it starts, such as "2027-01-02T09:00". */
  when: z.optional(z.string()),
  /** It was sent, and no answer came. The same words go out with the same id, so they count once. */
  tried: z.optional(z.object({ id: z.string(), text: z.string() })),
});

type Draft = z.infer<typeof draftShape>;

const drafts = data({
  label: "hand.drafts",
  mode: "keyed",
  parse: draftShape,
  key: (draft: Draft) => ({ for: draft.for }),
});

/** The files that go with the next task. They are not kept when you close the page. */
const added = data({
  label: "hand.added",
  mode: "keyed",
  parse: z.object({ for: z.string(), files: z.array(z.instanceof(File)) }),
  key: (one: { for: string }) => ({ for: one.for }),
});

/** The network. Files go by it, and all else by the link of the page. */
const wire = tag<(to: string, how: RequestInit) => Promise<Response>>({ label: "hand.wire" });

/** When each thread last changed before you left it. */
const seen = data<Readonly<Record<string, number>>>({ label: "hand.seen", initial: {} });

/** The waiting task whose words you change. */
const editing = data<string | null>({ label: "hand.editing", initial: null });

/** How many pages of a thread you look at. */
const depth = data({
  label: "hand.depth",
  mode: "keyed",
  parse: z.object({ thread: z.string(), pages: z.number() }),
  key: ({ thread }) => ({ thread }),
});

const keep = operation({
  label: "hand.keep",
  depends: { drafts, seen, shelf: shelf.required },
  run: ({ drafts, seen, shelf }) => {
    shelf.setItem("drafts", JSON.stringify(drafts));
    shelf.setItem("seen", JSON.stringify(seen));
  },
});

const change = operation({
  label: "hand.change",
  input: z.object({
    for: z.string(),
    text: z.optional(z.string()),
    how: z.optional(z.enum(["next", "now"])),
    when: z.optional(z.string()),
    tried: z.optional(z.object({ id: z.string(), text: z.string() })),
  }),
  depends: { drafts: drafts.controller, keep },
  run: ({ drafts, keep }, { input }) => {
    const had = drafts.of({ for: input.for }).get() ?? { for: input.for, text: "", how: "next" };
    const { text = had.text, how = had.how, when = had.when, tried = had.tried } = input;
    drafts.set({ for: input.for, text, how, when, tried });
    keep.run();
  },
});

const attach = operation({
  label: "hand.attach",
  input: z.object({ for: z.string(), files: z.array(z.instanceof(File)) }),
  depends: { added: added.controller },
  run: ({ added }, { input }) => {
    const had = added.of({ for: input.for }).get()?.files ?? [];
    added.set({ for: input.for, files: [...had, ...input.files].slice(0, 10) });
  },
});

const detach = operation({
  label: "hand.detach",
  input: z.object({ for: z.string(), at: z.number() }),
  depends: { added: added.controller },
  run: ({ added }, { input }) => {
    const had = added.of({ for: input.for }).get()?.files ?? [];
    added.set({ for: input.for, files: had.toSpliced(input.at, 1) });
  },
});

const clear = operation({
  label: "hand.clear",
  input: z.object({ for: z.string() }),
  depends: { drafts: drafts.controller, added: added.controller, keep },
  run: ({ drafts, added, keep }, { input }) => {
    drafts.delete({ for: input.for });
    added.delete({ for: input.for });
    keep.run();
  },
});

/** A name that you can also type in a terminal. */
const nameOf = operation({
  label: "hand.nameOf",
  input: z.object({ text: z.string(), id: z.string() }),
  run: (_, { input: { text, id } }) => {
    const plain = text.normalize("NFD").replaceAll(/\p{M}/gu, "").replaceAll(/[đĐ]/g, "d");
    const words = plain.toLowerCase().match(/[a-z0-9]+/g) ?? ["thread"];
    return `${words.slice(0, 4).join("-").slice(0, 32)}-${id.slice(0, 4)}`;
  },
});

/** Sends the words that wait here. They stay until the server has them. */
/** When it starts. None: now. */
const startsAt = operation({
  label: "hand.startsAt",
  input: z.object({ when: z.optional(z.string()) }),
  run: (_, { input: { when } }) => (when ? new Date(when).getTime() : undefined),
});

const addFile = operation({
  label: "hand.addFile",
  input: z.object({
    thread: z.string(),
    project: z.optional(z.string()),
    file: z.instanceof(File),
  }),
  depends: { wire: wire.required },
  run: async ({ wire }, { input: { thread, project = "", file } }) => {
    const about = new URLSearchParams({ thread, project, name: file.name });
    const got = await wire(`/files?${about}`, { method: "POST", body: file });
    if (!got.ok) throw new Error("This file did not reach the server.");
    const copy: unknown = await got.json();
    return copy;
  },
});

/** The files are on the server before the task names them. */
const carryAll = operation({
  label: "hand.carryAll",
  input: z.object({ for: z.string(), project: z.optional(z.string()) }),
  depends: { added, addFile },
  run: async ({ added, addFile }, { input: { for: thread, project } }) => {
    const files = added.find((one) => one.for === thread)?.files;
    if (!files?.length) return undefined;
    return copiesShape.parse(
      await Promise.all(files.map((file) => addFile.run({ input: { thread, project, file } }))),
    );
  },
});

/** For a new thread. */
const startShape = z.optional(
  z.object({
    project: z.string(),
    agent: z.optional(z.string()),
    check: z.optional(z.string()),
  }),
);

/** The draft as the server wants it. */
const sentOf = operation({
  label: "hand.sentOf",
  input: z.object({
    draft: draftShape,
    thread: z.string(),
    id: z.string(),
    start: startShape,
  }),
  depends: { startsAt, carryAll },
  run: async ({ startsAt, carryAll }, { input: { draft, thread, id, start } }) => {
    const { how, when, text } = draft;
    const notBefore = startsAt.run({ input: { when } });
    const files = await carryAll.run({ input: { for: draft.for, project: start?.project } });
    return { thread, id, text: text.trim(), how, notBefore, files, ...start };
  },
});

/** The thread of these words. They start a new one when they are for none. */
const threadOf = operation({
  label: "hand.threadOf",
  input: z.object({
    for: z.string(),
    text: z.string(),
    id: z.string(),
    isNew: z.optional(z.boolean()),
  }),
  depends: { nameOf },
  run: ({ nameOf }, { input: { text, id, isNew, ...to } }) =>
    isNew || !to.for ? nameOf.run({ input: { text, id } }) : to.for,
});

const send = operation({
  label: "hand.send",
  /** `isNew`: these words start a new thread, also when they have a name. */
  input: z.object({
    for: z.string(),
    start: startShape,
    isNew: z.optional(z.boolean()),
    /** You saw that there is a key in these words, and want to send them. */
    anyway: z.optional(z.boolean()),
  }),
  depends: { drafts, change, clear, threadOf, sentOf, call: api["thread.send"] },
  run: async (
    { drafts, change, clear, threadOf, sentOf, call },
    { input, random },
  ): Promise<Said & { thread?: string }> => {
    const draft = drafts.find((one) => one.for === input.for);
    const text = draft?.text.trim();
    if (!draft || !text) return { kind: "no", why: "Write something first." };

    const id = draft.tried?.text === text ? draft.tried.id : random.uuid();
    change.run({ input: { for: input.for, tried: { id, text } } });
    const thread = threadOf.run({ input: { ...input, text, id } });

    const sent = await sentOf.run({ input: { draft, thread, id, start: input.start } });
    const got = await call.run({ input: { ...sent, anyway: input.anyway } });
    if (got.kind === "done") clear.run({ input: { for: input.for } });
    return { ...got, thread };
  },
});

/** You tap a button of a screen: its task starts in a new thread. */
const press = operation({
  label: "hand.press",
  input: z.object({ name: z.string(), project: z.string(), task: z.string() }),
  depends: { change, send },
  run: ({ change, send }, { input: { name, project, task: text } }) => {
    const words = `button ${project} ${name}`;
    change.run({ input: { for: words, text } });
    return send.run({ input: { for: words, start: { project }, isNew: true } });
  },
});

/** You saw all of this thread. */
const look = operation({
  label: "hand.look",
  input: z.object({ thread: z.string() }),
  depends: { rows: board.rows.where({}), seen: seen.controller, keep },
  run: ({ rows, seen, keep }, { input: { thread } }) => {
    const row = rows.get().find((one) => one.id === thread);
    if (!row) return;
    seen.update((all) => ({ ...all, [thread]: row.at }));
    keep.run();
  },
});

const edit = operation({
  label: "hand.edit",
  input: z.object({ task: z.nullable(z.string()) }),
  depends: { editing: editing.controller },
  run: ({ editing }, { input: { task } }) => editing.set(task),
});

const earlier = operation({
  label: "hand.earlier",
  input: z.object({ thread: z.string() }),
  depends: { depth: depth.controller },
  run: ({ depth }, { input: { thread } }) => {
    const { pages = 1 } = depth.of({ thread }).get() ?? {};
    depth.set({ thread, pages: pages + 1 });
  },
});

const copy = operation({
  label: "hand.copy",
  input: z.object({ text: z.string() }),
  depends: { paste: paste.required },
  run: ({ paste }, { input: { text } }) => paste.writeText(text),
});

/** Does this page reach the server, and may it? */
export const link = resource({
  label: "hand.link",
  config: {},
  depends: () => ({ faults: board.faults }),
  factory: ({ faults }) => {
    const all = Object.values(faults.get()).map((fault) => fault?.fault);
    if (all.includes("refused")) return "signed out" as const;
    return all.includes("link") ? ("down" as const) : ("up" as const);
  },
});

/** What a row says to you. One that rests and that you did not see yet is new. */
export const stateOf = operation({
  label: "hand.stateOf",
  input: z.object({ row: z.custom<RowView>(), seen: z.record(z.string(), z.number()) }),
  run: (_, { input: { row, seen } }) =>
    row.state === "rests" && row.at > (seen[row.id] ?? 0) ? "new" : row.state,
});

/** The list: first what needs you, then what you did not see yet. */
export const groups = resource({
  label: "hand.groups",
  config: {},
  depends: () => {
    const rows = board.rows.where({});
    return { rows, state: board.status(rows), seen, stateOf };
  },
  factory: ({ rows, state, seen, stateOf }) => {
    if (!rows.get().length && state.get()?.status !== "ready") return undefined;

    const all = rows.get().toSorted((a, b) => b.at - a.at);
    return STATES.map((name) => ({
      name,
      rows: all.filter((row) => stateOf.run({ input: { row, seen } }) === name),
    })).filter((group) => group.rows.length);
  },
});

const thread = tag<string>({ label: "hand.thread" });
const page = tag<number>({ label: "hand.page" });

type Did = { readonly n: number } & Extract<LineView["body"], { kind: "did" }>;

/** What one page of a thread shows. Steps in a row are one block. */
export type Block =
  | { readonly kind: "steps"; readonly n: number; readonly steps: readonly Did[] }
  | {
      readonly kind: "line";
      readonly n: number;
      readonly line: LineView;
      /** The line that said the same just before, or this one. */
      readonly first: number;
      /** The words of an agent, with the parts that it drew. */
      readonly drawn?: Drawn;
    };

export type Drawn = {
  readonly pieces: readonly Piece[];
  /** The line where the agent said it first. None: it still grows. */
  readonly line?: number;
  /** The save that has the files of these words. "": the newest. None: it comes at the end of the task. */
  readonly save?: string | undefined;
};

/** Was this said just before? The result of a task often is. */
const isSaid = operation({
  label: "hand.isSaid",
  input: z.object({ before: z.optional(z.custom<Block>()), line: z.custom<LineView>() }),
  run: (_, { input: { before, line } }) => {
    if (before?.kind !== "line" || before.line.body.kind !== "text") return false;
    return line.body.kind === "close" && line.body.text === before.line.body.text;
  },
});

/** The agent hears what happens with the threads that it started. You see these threads. */
const isForAgent = operation({
  label: "hand.isForAgent",
  input: z.object({ before: z.optional(z.custom<Block>()), line: z.custom<LineView>() }),
  run: (_, { input: { before, line } }) =>
    line.body.kind === "outcome" && before?.kind === "line" && before.line.body.kind === "shared",
});

/** Puts the next line behind the blocks. Steps in a row are one block, and a result shows once. */
const join = operation({
  label: "hand.join",
  input: z.object({ all: z.custom<readonly Block[]>(), line: z.custom<LineView>() }),
  depends: { isSaid, isForAgent },
  run: ({ isSaid, isForAgent }, { input: { all, line } }): readonly Block[] => {
    const before = all.at(-1);
    if (isForAgent.run({ input: { before, line } })) return all;

    const { n, body } = line;
    if (body.kind !== "did") {
      const same = isSaid.run({ input: { before, line } });
      const first = same && before ? before.n : n;
      return [...(same ? all.slice(0, -1) : all), { kind: "line", n, line, first }];
    }

    const step = { n, ...body };
    return before?.kind === "steps"
      ? [...all.slice(0, -1), { ...before, steps: [...before.steps, step] }]
      : [...all, { kind: "steps", n, steps: [step] }];
  },
});

/** The save that has the files of a line: the last one when its task ended. */
const saveOf = operation({
  label: "hand.saveOf",
  input: z.object({ n: z.number(), sorted: z.custom<readonly LineView[]>() }),
  run: (_, { input: { n, sorted } }) => {
    const end = sorted.find((line) => line.n >= n && line.body.kind === "close");
    if (!end) return undefined;
    const last = sorted.findLast((line) => line.n <= end.n && line.body.kind === "saved");
    return last?.body.kind === "saved" ? last.body.commit : "";
  },
});

/** Finds the parts in the words of a block. */
const draw = operation({
  label: "hand.draw",
  input: z.object({ block: z.custom<Block>(), sorted: z.custom<readonly LineView[]>() }),
  depends: { piecesOf, saveOf },
  run: ({ piecesOf, saveOf }, { input: { block, sorted } }): Block => {
    if (block.kind === "steps") return block;
    const { n, first, line } = block;
    const { body } = line;
    if (body.kind !== "text" && body.kind !== "close") return block;

    const drawn = {
      pieces: piecesOf.run({ input: { text: body.text } }),
      line: first,
      save: saveOf.run({ input: { n, sorted } }),
    };
    return { ...block, drawn };
  },
});

/** The words that grow now, with the parts that are complete. */
export const growing = resource({
  label: "hand.growing",
  config: { thread: thread.required },
  depends: ({ thread }) => ({ grows: board.grows.of({ thread }), piecesOf }),
  factory: ({ grows, piecesOf }): { readonly drawn: Drawn; readonly now: string } => {
    const { text = "", now = "" } = grows.get() ?? {};
    return { drawn: { pieces: piecesOf.run({ input: { text } }) }, now };
  },
});

/** What you said with the parts of one page: the text of each task by its id. It is the next task, so it
 * is on this page or on the one after it. When it is not, the server still knows it. */
export const picked = resource({
  label: "hand.picked",
  config: { thread: thread.required, page: page.required },
  depends: ({ thread, page }) => ({
    here: board.lines.where({ thread, page }),
    after: board.lines.where({ thread, page: page + 1 }),
    state: board.threads.of({ id: thread }),
  }),
  factory: ({ here, after, state }): ReadonlyMap<string, string> => {
    const lines = [...here.get(), ...after.get()];
    const begun = lines.flatMap(({ body }) => (body.kind === "task" ? [body.task] : []));
    const all = [...begun, ...(state.get()?.waiting ?? [])];
    return new Map(all.map(({ id, text }) => [id, text]));
  },
});

export const blocks = resource({
  label: "hand.blocks",
  config: { thread: thread.required, page: page.required },
  depends: ({ thread, page }) => ({ lines: board.lines.where({ thread, page }), join, draw }),
  factory: ({ lines, join, draw }) => {
    const sorted = lines.get().toSorted((a, b) => a.n - b.n);
    return sorted
      .reduce<readonly Block[]>((all, line) => join.run({ input: { all, line } }), [])
      .map((block) => draw.run({ input: { block, sorted } }));
  },
});

/** The numbers of the pages that you look at, and if there are more before them. */
export const pages = resource({
  label: "hand.pages",
  config: { thread: thread.required },
  depends: ({ thread }) => ({
    state: board.threads.of({ id: thread }),
    depth: depth.of({ thread }),
  }),
  factory: ({ state, depth }) => {
    const last = Math.floor(Math.max((state.get()?.last ?? 1) - 1, 0) / PAGE);
    // A page that just began is short, so the one before it comes too.
    const first = Math.max(0, last - (depth.get()?.pages ?? 1));
    return {
      more: first > 0,
      all: Array.from({ length: last - first + 1 }, (_, i) => first + i),
    };
  },
});

export const hand = capsule({
  label: "hand",
  config: { shelf: shelf.required, paste: paste.required, wire: wire.required },
  exports: {
    seen,
    drafts,
    added,
    editing,
    attach,
    detach,
    change,
    clear,
    send,
    press,
    look,
    edit,
    earlier,
    copy,
  },
  hooks: {
    async start({ next, load, config }) {
      const { shelf } = config;
      const back = { role: "state", explain: "What this phone kept" } as const;
      const had = z.array(draftShape).safeParse(JSON.parse(shelf.getItem("drafts") ?? "[]"));
      const saw = z
        .record(z.string(), z.number())
        .safeParse(JSON.parse(shelf.getItem("seen") ?? "{}"));

      if (had.success) load(drafts, back).setMany(had.data);
      if (saw.success) load(seen, back).set(saw.data);

      return next();
    },
  },
});
