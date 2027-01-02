import { capsule, data, operation, resource, tag } from "@tinkered/core";
import { z } from "zod/mini";

import { api, board, type RowView, type YardView } from "@/page/contract";
import { hand } from "@/page/hand";
import { filled, type Filled, type Group } from "@/page/screens";
import { yard } from "@/page/yard";
import { HOME, PAGES } from "@/screens/shapes";

import { seat } from "./seat";

// A screen in the terminal: the same blocks as on the page. What you can open or press is one list, and what
// you can only read stands above it.

/** The screen that you look at. */
const screen = data<string>({ label: "wall.screen", initial: HOME });

/** The groups that you opened, by the screen, the place of the block and the name. */
const opened = data<readonly string[]>({ label: "wall.opened", initial: [] });

/** Why the last thing did not happen. */
const why = data<string>({ label: "wall.why", initial: "" });

type Act =
  | { readonly kind: "thread"; readonly thread: string }
  | { readonly kind: "group"; readonly group: string }
  | { readonly kind: "screen"; readonly screen: string }
  | {
      readonly kind: "press";
      readonly name: string;
      readonly project: string;
      readonly task: string;
    }
  | { readonly kind: "undo"; readonly version: number };

/** One line that you can pick. `value` is its name for the mark. */
export type Option = {
  readonly name: string;
  readonly description: string;
  readonly value: string;
  readonly act: Act;
};

const MARKS: Readonly<Record<string, string>> = { "needs you": "?", new: "*", runs: ">" };

const FRESH: Option = {
  name: "+ New thread",
  description: "",
  value: "",
  act: { kind: "thread", thread: "" },
};

/** The line of one thread. */
const lineOf = operation({
  label: "wall.lineOf",
  input: z.object({
    row: z.custom<RowView>(),
    group: z.string(),
    lines: z.union([z.literal(1), z.literal(2)]),
  }),
  run: (_, { input: { row, group, lines } }): Option => {
    const { id, title, ask, agent } = row;
    const small = `  ${group} · ${(ask ?? `${id} · ${agent}`).replaceAll(/\s+/g, " ")}`;
    return {
      name: `${MARKS[group] ?? " "} ${title}`,
      description: lines === 2 ? small : "",
      value: id,
      act: { kind: "thread", thread: id },
    };
  },
});

/** The lines of a group. One that is closed is one line, until you open it. */
const groupOf = operation({
  label: "wall.groupOf",
  input: z.object({
    key: z.string(),
    group: z.custom<Group>(),
    lines: z.union([z.literal(1), z.literal(2)]),
    opened: z.custom<readonly string[]>(),
  }),
  depends: { lineOf },
  run: ({ lineOf }, { input: { key, group, lines, opened } }): Option[] => {
    const { name, rows, folded } = group;
    const all = rows.map((row) => lineOf.run({ input: { row, group: name, lines } }));
    if (!folded) return all;

    const isOpen = opened.includes(key);
    const head: Option = {
      name: `${isOpen ? "-" : "+"} ${name} (${rows.length})`,
      description: isOpen ? "Close it" : "Open it",
      value: `group ${key}`,
      act: { kind: "group", group: key },
    };
    return isOpen ? [head, ...all] : [head];
  },
});

/** What you can pick in one block. */
const optionsOf = operation({
  label: "wall.optionsOf",
  input: z.object({
    key: z.string(),
    block: z.custom<Filled>(),
    opened: z.custom<readonly string[]>(),
  }),
  depends: { groupOf },
  run: ({ groupOf }, { input: { key, block, opened } }): Option[] => {
    switch (block.kind) {
      case "threads":
        return block.groups.flatMap((group) => {
          const input = { key: `${key} ${group.name}`, group, lines: block.lines, opened };
          return groupOf.run({ input });
        });
      case "button": {
        const { name, project, task } = block;
        const act = { kind: "press", name, project, task } as const;
        return [{ name, description: `  ${project}: ${task}`, value: `press ${key}`, act }];
      }
      case "links":
        // The other pages are forms for a browser, and the command line has them for a terminal.
        return block.to
          .filter((name) => !PAGES.some((page) => page === name))
          .map((name) => ({
            name: `Open ${name}`,
            description: "  A screen",
            value: `screen ${name}`,
            act: { kind: "screen", screen: name },
          }));
      case "new-task":
      case "counts":
      case "text":
      case "machines":
      case "accounts":
        return [];
    }
  },
});

/** What you only read in one block. */
const notesOf = operation({
  label: "wall.notesOf",
  input: z.object({ block: z.custom<Filled>(), yard: z.nullable(z.custom<YardView>()) }),
  run: (_, { input: { block, yard } }): string[] => {
    switch (block.kind) {
      case "text":
        return [block.text];
      case "counts":
        return [block.counts.map(({ name, count }) => `${count} ${name}`).join(" · ")];
      case "machines":
        return (yard?.hosts ?? []).map(({ name, off, paused, most, has }) => {
          const state = [off && "no connection", paused && "paused"].filter(Boolean).join(", ");
          return `${name}: ${has.length} of ${most} work${state && ` (${state})`}`;
        });
      case "accounts":
        return (yard?.accounts ?? []).map(({ name, paused }) =>
          paused ? `${name}: paused` : name,
        );
      case "threads":
      case "button":
      case "links":
      case "new-task":
        return [];
    }
  },
});

const name = tag<string>({ label: "wall.name" });

/** One screen in lines. What needs you, and no open group shows, comes first. None: the server did not say
 * it yet. */
export const wallOf = resource({
  label: "wall.of",
  config: { screen: name.required },
  depends: ({ screen }) => ({
    now: filled({ screen }),
    opened,
    yard: yard.view,
    optionsOf,
    notesOf,
    lineOf,
  }),
  factory: ({ now, opened, yard, optionsOf, notesOf, lineOf }, { config: { screen } }) => {
    const { blocks, hidden, version, by, isThere } = now.get() ?? {};
    if (!blocks || !hidden) return undefined;

    const first = hidden.map((row) => lineOf.run({ input: { row, group: "needs you", lines: 2 } }));
    const fresh = blocks.some(({ kind }) => kind === "new-task") ? [FRESH] : [];
    const rest = blocks.flatMap((block, i) =>
      optionsOf.run({ input: { key: `${screen} ${i}`, block, opened } }),
    );
    const undo: Option[] = version
      ? [
          {
            name: "Take the last change of the screens back",
            description: `  Version ${version}, by ${by}`,
            value: "undo",
            act: { kind: "undo", version },
          },
        ]
      : [];
    // The same thread can stand in two blocks. The mark needs one line for a name.
    const options = [
      ...new Map([...fresh, ...first, ...rest, ...undo].map((one) => [one.value, one])).values(),
    ];
    return {
      options,
      notes: [
        ...(isThere ? [] : [`There is no screen "${screen}".`]),
        ...blocks.flatMap((block) => notesOf.run({ input: { block, yard: yard.get() } })),
      ],
    };
  },
});

const NO_ANSWER = "No answer from the server. Try again.";

/** The task of a button starts, and you see its thread. */
const press = operation({
  label: "wall.press",
  input: hand.press.input,
  depends: { press: hand.press, open: seat.open, why: why.controller },
  run: async ({ press, open, why }, { input }) => {
    const got = await press.settle({ input });
    if (got.status !== "success") return why.set(NO_ANSWER);
    if (got.value.kind === "no") return why.set(got.value.why);
    if (got.value.thread) await open.run({ input: { thread: got.value.thread } });
  },
});

const undo = operation({
  label: "wall.undo",
  input: z.object({ version: z.number() }),
  depends: { back: api["screens.back"], why: why.controller },
  run: async ({ back, why }, { input: { version } }) => {
    const got = await back.settle({ input: { to: "last", version } });
    if (got.status !== "success") why.set(NO_ANSWER);
    else if (got.value.kind === "no") why.set(got.value.why);
  },
});

/** You picked a line. */
const choose = operation({
  label: "wall.choose",
  input: z.custom<Act>(),
  depends: {
    screen: screen.controller,
    opened: opened.controller,
    why: why.controller,
    open: seat.open,
    press,
    undo,
  },
  run: async ({ screen, opened, why, open, press, undo }, { input: act }) => {
    why.set("");
    switch (act.kind) {
      case "thread":
        await open.run({ input: { thread: act.thread } });
        return;
      case "group":
        opened.update((all) =>
          all.includes(act.group) ? all.filter((one) => one !== act.group) : [...all, act.group],
        );
        return;
      case "screen":
        screen.set(act.screen);
        return;
      case "press": {
        const { name, project, task } = act;
        await press.run({ input: { name, project, task } });
        return;
      }
      case "undo":
        await undo.run({ input: { version: act.version } });
    }
  },
});

/** The first screen again. */
const home = operation({
  label: "wall.home",
  depends: { screen: screen.controller, why: why.controller },
  run: ({ screen, why }) => {
    why.set("");
    screen.set(HOME);
  },
});

export const wall = capsule({
  label: "wall",
  exports: { screen, why, choose, home },
});
