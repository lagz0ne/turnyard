import { execFile } from "node:child_process";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

import { capsule, operation, tag } from "@tinkered/core";
import { z } from "zod/mini";

// Each thread has its own folder, so two agents never write in one place. A folder is a small Git
// clone: it reads the old objects from the store of this host, and writes only its own.

const home = tag<string>({ label: "folders.home" });

/** The repository that the threads work on: an address or a path. None: each folder starts empty. */
const from = tag<string | undefined>({ label: "folders.from", default: undefined });

const git = operation({
  label: "folders.git",
  input: z.object({ args: z.array(z.string()) }),
  run: async (_, { input: { args }, signal }) => {
    // With no answer to ask for, it fails and does not wait for a password.
    await promisify(execFile)("git", ["-c", "core.askPass=true", ...args], { signal });
  },
});

const isThere = operation({
  label: "folders.isThere",
  input: z.object({ path: z.string() }),
  run: (_, { input: { path } }) =>
    stat(path).then(
      () => true,
      () => false,
    ),
});

/** Makes a folder beside its place and moves it there, so that a half one never counts. */
const make = operation({
  label: "folders.make",
  input: z.object({ path: z.string(), args: z.array(z.string()) }),
  depends: { git, isThere },
  run: async ({ git, isThere }, { input: { path, args }, random }) => {
    if (await isThere.run({ input: { path } })) return;

    const half = `${path}.${random.uuid()}`;
    try {
      await git.run({ input: { args: [...args, half] } });
      await rename(half, path);
    } catch (error) {
      await rm(half, { recursive: true, force: true });
      // Another run made it first.
      if (!(await isThere.run({ input: { path } }))) throw error;
    }
  },
});

/** The folder of a thread. The first time, it holds the newest commit of the repository. */
const open = operation({
  label: "folders.open",
  input: z.object({ thread: z.string() }),
  depends: { home: home.required, from, git, make, isThere },
  run: async ({ home, from, git, make, isThere }, { input: { thread } }) => {
    // A thread can have any name, also "..".
    const path = join(home, "threads", encodeURIComponent(thread).replaceAll(".", "%2E"));
    if (await isThere.run({ input: { path } })) return path;

    await mkdir(join(home, "threads"), { recursive: true });
    if (from === undefined) {
      await make.run({ input: { path, args: ["init", "--quiet"] } });
      return path;
    }

    const store = join(home, "store.git");
    await make.run({
      input: { path: store, args: ["clone", "--quiet", "--mirror", from] },
    });
    await git.run({ input: { args: ["-C", store, "fetch", "--quiet", "--prune"] } });
    await make.run({
      input: { path, args: ["clone", "--quiet", "--shared", store] },
    });
    return path;
  },
});

export const folders = capsule({
  label: "folders",
  config: { home: home.required, from },
  exports: { open },
});
