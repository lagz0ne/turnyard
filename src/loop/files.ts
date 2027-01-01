import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { work } from "./shell";

// The file tool of Claude, as its maker describes it. The container is the wall around it.

/** So many characters of a file go to the model at once. */
const MOST = 60_000;

export const editShape = z.discriminatedUnion("command", [
  z.object({
    command: z.literal("view"),
    path: z.string(),
    view_range: z.optional(z.tuple([z.number(), z.number()])),
  }),
  z.object({ command: z.literal("create"), path: z.string(), file_text: z.string() }),
  z.object({
    command: z.literal("str_replace"),
    path: z.string(),
    old_str: z.string(),
    new_str: z._default(z.string(), ""),
  }),
  z.object({
    command: z.literal("insert"),
    path: z.string(),
    insert_line: z.number(),
    insert_text: z.string(),
  }),
]);

export type Edit = z.infer<typeof editShape>;

/** What it did. `was` and `now` are what changed, for a person. */
type Did = {
  readonly text: string;
  readonly good: boolean;
  readonly was?: string;
  readonly now?: string;
};

const view = operation({
  label: "loop.view",
  input: z.object({ path: z.string(), range: z.optional(z.tuple([z.number(), z.number()])) }),
  run: async (_, { input: { path, range } }) => {
    if ((await stat(path)).isDirectory()) {
      const all = await readdir(path, { withFileTypes: true });
      const names = all.map((one) => (one.isDirectory() ? `${one.name}/` : one.name));
      return { text: names.toSorted().join("\n") || "(empty)", good: true };
    }

    const [from, to] = range ?? [1, -1];
    const lines = (await readFile(path, "utf8")).split("\n");
    const shown = lines.slice(from - 1, to < 0 ? undefined : to);
    const text = shown.map((line, i) => `${from + i}\t${line}`).join("\n");
    const more = text.length > MOST ? "\n(The rest is left out. Ask for a range.)" : "";
    return { text: `${text.slice(0, MOST)}${more}`, good: true };
  },
});

const replace = operation({
  label: "loop.replace",
  input: z.object({ path: z.string(), was: z.string(), now: z.string() }),
  run: async (_, { input: { path, was, now } }): Promise<Did> => {
    const text = await readFile(path, "utf8");
    const count = was ? text.split(was).length - 1 : 0;
    if (count !== 1) {
      const why = count ? `is there ${count} times` : "is not there";
      return { text: `The old text ${why}. It must be there once.`, good: false };
    }

    const at = text.indexOf(was);
    await writeFile(path, text.slice(0, at) + now + text.slice(at + was.length));
    return { text: "Done.", good: true, was, now };
  },
});

const insert = operation({
  label: "loop.insert",
  input: z.object({ path: z.string(), line: z.number(), now: z.string() }),
  run: async (_, { input: { path, line, now } }): Promise<Did> => {
    const lines = (await readFile(path, "utf8")).split("\n");
    if (line < 0 || line > lines.length) {
      return { text: `The file has ${lines.length} lines.`, good: false };
    }

    const text = now.endsWith("\n") ? now.slice(0, -1) : now;
    await writeFile(path, lines.toSpliced(line, 0, text).join("\n"));
    return { text: "Done.", good: true, now };
  },
});

/** One call of the file tool. */
export const edit = operation({
  label: "loop.edit",
  input: editShape,
  depends: { work: work.required, view, replace, insert },
  run: async ({ work, view, replace, insert }, { input }): Promise<Did> => {
    const path = resolve(work, input.path);
    switch (input.command) {
      case "view":
        return view.run({ input: { path, range: input.view_range } });
      case "create":
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, input.file_text);
        return { text: "Done.", good: true, now: input.file_text };
      case "str_replace":
        return replace.run({ input: { path, was: input.old_str, now: input.new_str } });
      case "insert":
        return insert.run({ input: { path, line: input.insert_line, now: input.insert_text } });
    }
  },
});
