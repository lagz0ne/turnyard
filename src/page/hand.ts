import { capsule, data, operation, resource, tag } from "@tinkered/core";
import { z } from "zod/mini";

import { wayShape } from "@/ways";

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
    tried: z.optional(z.object({ id: z.string(), text: z.string() })),
  }),
  depends: { drafts: drafts.controller, keep },
  run: ({ drafts, keep }, { input }) => {
    const had = drafts.of({ for: input.for }).get() ?? { for: input.for, text: "", how: "next" };
    const { text = had.text, how = had.how, tried = had.tried } = input;
    drafts.set({ for: input.for, text, how, tried });
    keep.run();
  },
});

const clear = operation({
  label: "hand.clear",
  input: z.object({ for: z.string() }),
  depends: { drafts: drafts.controller, keep },
  run: ({ drafts, keep }, { input }) => {
    drafts.delete({ for: input.for });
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
const send = operation({
  label: "hand.send",
  input: z.object({
    for: z.string(),
    /** For a new thread. */
    start: z.optional(
      z.object({
        project: z.string(),
        agent: z.string(),
        way: z.optional(wayShape),
        check: z.optional(z.string()),
      }),
    ),
  }),
  depends: { drafts, change, clear, nameOf, call: api["thread.send"] },
  run: async (
    { drafts, change, clear, nameOf, call },
    { input, random },
  ): Promise<Said & { thread?: string }> => {
    const draft = drafts.find((one) => one.for === input.for);
    const text = draft?.text.trim();
    if (!draft || !text) return { kind: "no", why: "Write something first." };

    const id = draft.tried?.text === text ? draft.tried.id : random.uuid();
    change.run({ input: { for: input.for, tried: { id, text } } });
    const thread = input.for || nameOf.run({ input: { text, id } });
    const { how } = draft;
    const got = await call.run({ input: { thread, id, text, how, ...input.start } });
    if (got.kind === "done") clear.run({ input: { for: input.for } });
    return { ...got, thread };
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

const ORDER = ["needs you", "new", "runs", "waits", "stopped", "rests"] as const;

/** The list: first what needs you, then what you did not see yet. */
export const groups = resource({
  label: "hand.groups",
  config: {},
  depends: () => {
    const rows = board.rows.where({});
    return { rows, state: board.status(rows), seen };
  },
  factory: ({ rows, state, seen }) => {
    if (!rows.get().length && state.get()?.status !== "ready") return undefined;

    const nameOfRow = (row: RowView) =>
      row.state === "rests" && row.at > (seen[row.id] ?? 0) ? "new" : row.state;
    const all = rows.get().toSorted((a, b) => b.at - a.at);
    return ORDER.map((name) => ({
      name,
      rows: all.filter((row) => nameOfRow(row) === name),
    })).filter((group) => group.rows.length);
  },
});

const thread = tag<string>({ label: "hand.thread" });
const page = tag<number>({ label: "hand.page" });

type Did = { readonly n: number } & Extract<LineView["body"], { kind: "did" }>;

/** What one page of a thread shows. Steps in a row are one block. */
export type Block =
  | { readonly kind: "steps"; readonly n: number; readonly steps: readonly Did[] }
  | { readonly kind: "line"; readonly n: number; readonly line: LineView };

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
      const rest = isSaid.run({ input: { before, line } }) ? all.slice(0, -1) : all;
      return [...rest, { kind: "line", n, line }];
    }

    const step = { n, ...body };
    return before?.kind === "steps"
      ? [...all.slice(0, -1), { ...before, steps: [...before.steps, step] }]
      : [...all, { kind: "steps", n, steps: [step] }];
  },
});

export const blocks = resource({
  label: "hand.blocks",
  config: { thread: thread.required, page: page.required },
  depends: ({ thread, page }) => ({ lines: board.lines.where({ thread, page }), join }),
  factory: ({ lines, join }) => {
    const sorted = lines.get().toSorted((a, b) => a.n - b.n);
    return sorted.reduce<readonly Block[]>((all, line) => join.run({ input: { all, line } }), []);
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
  config: { shelf: shelf.required, paste: paste.required },
  exports: {
    drafts,
    editing,
    change,
    clear,
    send,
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
