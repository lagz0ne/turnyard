import { execFile } from "node:child_process";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

import { capsule, operation, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import type { Copy, Task, Thread } from "@/thread/shapes";

import { signOf } from "./names";

// The files that a person adds to a task. Each one is a small save with only this file in it, so it
// goes to each server and machine in the same way as all work.
// The agent reads it in a folder that only we write in.

const home = tag<string>({ label: "copies.home" });

const projectSlot = tag<Operation.Handle<{ readonly repo?: string | undefined }, { name: string }>>(
  { label: "copies.project" },
);

const storeSlot = tag<
  Operation.Handle<Promise<string>, { project: string; repo?: string | undefined }>
>({ label: "copies.store" });

const talkSlot = tag<Operation.Handle<Promise<void>, { project: string; way: "fetch" | "push" }>>({
  label: "copies.talk",
});

/** One file has less than this. */
export const LARGEST = 32 * 1024 * 1024;

/** The name on these saves. */
const WHO = ["-c", "user.name=turnyard", "-c", "user.email=save@turnyard"];

const git = operation({
  label: "copies.git",
  input: z.object({
    store: z.string(),
    args: z.array(z.string()),
    words: z.optional(z.union([z.string(), z.instanceof(Uint8Array<ArrayBuffer>)])),
  }),
  run: async (_, { input: { store, args, words = "" }, signal }) => {
    const options = { signal, encoding: "buffer", maxBuffer: LARGEST + 1024 } as const;
    const child = promisify(execFile)("git", ["-C", store, ...WHO, ...args], options);
    child.child.stdin?.end(words);
    return (await child).stdout;
  },
});

/** A name that is safe in a folder and in the words to an agent. */
const nameOf = operation({
  label: "copies.nameOf",
  input: z.object({ name: z.string() }),
  run: (_, { input: { name } }) => {
    const last = name.split(/[/\\]/).at(-1) ?? "";
    const safe = last.replaceAll(/[^\p{L}\p{N}._ -]/gu, "_").replace(/^[.\s]+/, "");
    return safe.slice(-100).trim() || "file";
  },
});

const storeOf = operation({
  label: "copies.storeOf",
  input: z.object({ project: z.string() }),
  depends: { project: projectSlot.required, store: storeSlot.required },
  run: ({ project: find, store }, { input: { project } }) => {
    const { repo } = find.run({ input: { name: project } });
    return store.run({ input: { project, repo } });
  },
});

/** Keeps one file that a person adds. It counts when each server can have it. */
const add = operation({
  label: "copies.add",
  input: z.object({
    project: z.string(),
    name: z.string(),
    body: z.instanceof(Uint8Array<ArrayBuffer>),
  }),
  depends: { git, nameOf, storeOf, talk: talkSlot.required },
  run: async (deps, { input: { project, name: given, body } }): Promise<Copy> => {
    const store = await deps.storeOf.run({ input: { project } });
    const say = async (args: string[], words?: string | Uint8Array<ArrayBuffer>) =>
      new TextDecoder().decode(await deps.git.run({ input: { store, args, words } })).trim();
    const name = deps.nameOf.run({ input: { name: given } });

    const blob = await say(["hash-object", "-w", "--stdin"], body);
    const tree = await say(["mktree", "-z"], `100644 blob ${blob}\t${name}\0`);
    const save = await say(["commit-tree", tree, "-m", "turnyard: a file that a person added"]);
    await say(["update-ref", `refs/saves/copies/${save}`, save]);

    await deps.talk.run({ input: { project, way: "push" } });
    return { name, save, size: body.byteLength };
  },
});

/** The folder with the files that this thread got. The agent can only read it. */
const folderOf = operation({
  label: "copies.folderOf",
  input: z.object({ thread: z.string() }),
  depends: { home: home.required, signOf },
  run: async ({ home, signOf }, { input: { thread: id } }) => {
    const dir = join(home, "given", signOf.run({ input: { id } }));
    await mkdir(dir, { recursive: true });
    return dir;
  },
});

/** Where the agent finds this file. */
export const placeOfCopy = operation({
  label: "copies.placeOfCopy",
  input: z.object({ copy: z.custom<Copy>() }),
  run: (_, { input: { copy } }) => `${copy.save.slice(0, 12)}/${copy.name}`,
});

const giveOne = operation({
  label: "copies.giveOne",
  input: z.object({ project: z.string(), dir: z.string(), copy: z.custom<Copy>() }),
  depends: { git, storeOf, talk: talkSlot.required },
  run: async ({ git, storeOf, talk }, { input: { project, dir, copy }, random }) => {
    const store = await storeOf.run({ input: { project } });
    const args = ["cat-file", "blob", `${copy.save}:${copy.name}`];
    const here = await git.settle({ input: { store, args } });
    // It can be on another server until now.
    if (here.status !== "success") await talk.run({ input: { project, way: "fetch" } });
    const body = here.status === "success" ? here.value : await git.run({ input: { store, args } });

    const half = join(dir, `.${random.uuid()}`);
    await mkdir(join(dir, copy.save.slice(0, 12)), { recursive: true });
    await writeFile(half, body, { mode: 0o644 });
    await rename(half, join(dir, copy.save.slice(0, 12), copy.name));
  },
});

/** Puts the files of a task where its agent can read them. */
const give = operation({
  label: "copies.give",
  input: z.object({ thread: z.custom<Thread>(), task: z.custom<Task>() }),
  depends: { folderOf, giveOne },
  run: async ({ folderOf, giveOne }, { input: { thread, task } }) => {
    if (!task.files?.length) return;
    const dir = await folderOf.run({ input: { thread: thread.id } });
    for (const copy of task.files) {
      await giveOne.run({ input: { project: thread.project, dir, copy } });
    }
  },
});

export const copies = capsule({
  label: "copies",
  config: {
    home: home.required,
    project: projectSlot.required,
    /** The Git store with the saves of a project. */
    store: storeSlot.required,
    talk: talkSlot.required,
  },
  exports: { add, folderOf, give },
});
