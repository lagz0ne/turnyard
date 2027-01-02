import { capsule, data, operation, resource, tag } from "@tinkered/core";
import { z } from "zod/mini";

import { ALL, type Block, type Kind, type Shown, STATES } from "@/screens/shapes";

import { api, board, type RowView, type Said } from "./contract";
import { hand, stateOf } from "./hand";

// The screens with their threads in them, for each front that draws them: the page and the terminal.

type State = (typeof STATES)[number];

type Seen = { readonly row: RowView; readonly state: string };

export type Group = {
  readonly name: string;
  readonly rows: readonly RowView[];
  /** It is closed until you open it. */
  readonly folded: boolean;
};

/** A block with what is in it now. */
export type Filled =
  | Exclude<Block, { kind: "threads" | "counts" }>
  | { readonly kind: "threads"; readonly groups: readonly Group[]; readonly lines: 1 | 2 }
  | {
      readonly kind: "counts";
      readonly counts: readonly { readonly name: State; readonly count: number }[];
    };

const seenShape = z.custom<Seen>();

/** The threads of one block, in their groups. The first group is the one with the newest thread, or as the
 * states stand in the file. */
const groupsOf = operation({
  label: "pageScreens.groupsOf",
  input: z.object({
    block: z.custom<Extract<Block, { kind: "threads" }>>(),
    all: z.array(seenShape),
  }),
  run: (_, { input: { block, all } }): Group[] => {
    const { project, states, group, fold } = block;
    const mine = all.filter(
      ({ row, state }) =>
        states.some((one) => one === state) && (project === ALL || row.project === project),
    );
    const names = group === "state" ? states : [...new Set(mine.map(({ row }) => row[group]))];
    return names
      .map((name) => ({
        name,
        rows: mine
          .filter(({ row, state }) => (group === "state" ? state : row[group]) === name)
          .map(({ row }) => row),
        folded: fold.includes(name),
      }))
      .filter(({ rows }) => rows.length);
  },
});

const fill = operation({
  label: "pageScreens.fill",
  input: z.object({ block: z.custom<Block>(), all: z.array(seenShape) }),
  depends: { groupsOf },
  run: ({ groupsOf }, { input: { block, all } }): Filled => {
    if (block.kind === "threads") {
      const { kind, lines } = block;
      return { kind, lines, groups: groupsOf.run({ input: { block, all } }) };
    }
    if (block.kind !== "counts") return block;

    const { kind, project, states } = block;
    const count = (name: State) =>
      all.filter(({ row, state }) => state === name && (project === ALL || row.project === project))
        .length;
    return { kind, counts: states.map((name) => ({ name, count: count(name) })) };
  },
});

const screen = tag<string>({ label: "pageScreens.screen" });

/** One screen as it is now. `hidden`: what needs you, and no open group of this screen shows it. So each front
 * shows it above the blocks. None: the server did not say it yet. */
export const filled = resource({
  label: "pageScreens.filled",
  config: { screen: screen.required },
  depends: () => {
    const rows = board.rows.where({});
    return {
      shown: board.screens,
      rows,
      state: board.status(rows),
      seen: hand.seen,
      stateOf,
      fill,
    };
  },
  factory: ({ shown, rows, state, seen, stateOf, fill }, { config: { screen } }) => {
    const now: Shown | null = shown.get();
    if (!now || (!rows.get().length && state.get()?.status !== "ready")) return undefined;

    const all = rows
      .get()
      .toSorted((a, b) => b.at - a.at)
      .map((row) => ({ row, state: stateOf.run({ input: { row, seen: seen.get() } }) }));
    const own = Object.hasOwn(now.screens, screen) ? now.screens[screen] : undefined;
    const blocks = (own ?? []).map((block) => fill.run({ input: { block, all } }));
    const open = new Set(
      blocks
        .flatMap((block) => (block.kind === "threads" ? block.groups : []))
        .filter(({ folded }) => !folded)
        .flatMap((group) => group.rows.map(({ id }) => id)),
    );
    const hidden = all.filter(({ row, state }) => state === "needs you" && !open.has(row.id));
    return {
      version: now.version,
      by: now.by,
      isThere: own !== undefined,
      count: all.length,
      blocks,
      hidden: hidden.map(({ row }) => row),
    };
  },
});

/** Where you write a new task in this screen. None: it has no such block. */
export const placeOf = resource({
  label: "pageScreens.placeOf",
  config: { screen: screen.required },
  depends: ({ screen }) => ({ now: filled({ screen }) }),
  factory: ({ now }) => now.get()?.blocks.find((block) => block.kind === "new-task")?.place,
});

/** The text that you look at. None: the server did not say it yet. */
const file = data<{ readonly version: number; readonly by: string; readonly text: string } | null>({
  label: "pageScreens.file",
  initial: null,
});

const see = operation({
  label: "pageScreens.see",
  depends: { file: file.controller, call: api["screens.file"] },
  run: async ({ file, call }) => file.set(await call.run({ input: {} })),
});

/** Your text is the next version, when it is right. */
const save = operation({
  label: "pageScreens.save",
  input: api["screens.save"].input,
  depends: { call: api["screens.save"], see },
  run: async ({ call, see }, { input }): Promise<Said> => {
    const got = await call.run({ input });
    if (got.kind === "done") await see.run();
    return got;
  },
});

/** The last change goes, or all of them. */
const back = operation({
  label: "pageScreens.back",
  input: api["screens.back"].input,
  depends: { call: api["screens.back"], see },
  run: async ({ call, see }, { input }): Promise<Said> => {
    const got = await call.run({ input });
    if (got.kind === "done") await see.run();
    return got;
  },
});

export const screens = capsule({
  label: "pageScreens",
  exports: { file, see, save, back },
});
