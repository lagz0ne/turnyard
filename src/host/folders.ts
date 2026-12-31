import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

import { capsule, operation, tag } from "@tinkered/core";
import { z } from "zod/mini";

// Each thread has its own folder, so two agents never write in one place. A folder is a small Git
// clone: it reads the old objects from the store of its repository, and writes only its own.

const home = tag<string>({ label: "folders.home" });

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

/** What a thread has on this machine. */
export type Place = {
  /** The files of its work. */
  readonly work: string;
  /** The home folder of its agent. It stays between runs. */
  readonly state: string;
  /** The Git store with the old objects. The folder needs it. */
  readonly store?: string;
  /** The name on its commits: the one that you use here. */
  readonly env: Readonly<Record<string, string>>;
};

/** What Git has for you on this machine. */
const settingOf = operation({
  label: "folders.settingOf",
  input: z.object({ key: z.string() }),
  run: (_, { input: { key } }) =>
    promisify(execFile)("git", ["config", "--global", key]).then(
      ({ stdout }) => stdout.trim(),
      () => "",
    ),
});

const nameOf = operation({
  label: "folders.nameOf",
  depends: { settingOf },
  run: async ({ settingOf }): Promise<Record<string, string>> => {
    const name = await settingOf.run({ input: { key: "user.name" } });
    const email = await settingOf.run({ input: { key: "user.email" } });
    if (!name || !email) return {};
    return {
      GIT_AUTHOR_NAME: name,
      GIT_AUTHOR_EMAIL: email,
      GIT_COMMITTER_NAME: name,
      GIT_COMMITTER_EMAIL: email,
    };
  },
});

/** The place of a thread. The first time, its folder holds the newest commit of the repository. */
const open = operation({
  label: "folders.open",
  input: z.object({ thread: z.string(), repo: z.optional(z.string()) }),
  depends: { home: home.required, git, make, isThere, nameOf },
  run: async (
    { home, git, make, isThere, nameOf },
    { input: { thread, repo } },
  ): Promise<Place> => {
    // A thread can have any name, also "..".
    const name = encodeURIComponent(thread).replaceAll(".", "%2E");
    const work = join(home, "threads", name);
    const state = join(home, "agents", name);
    await mkdir(join(home, "threads"), { recursive: true });
    await mkdir(state, { recursive: true });
    const env = await nameOf.run();
    if (repo === undefined) {
      await make.run({ input: { path: work, args: ["init", "--quiet"] } });
      return { work, state, env };
    }

    const id = createHash("sha256").update(repo).digest("hex").slice(0, 16);
    const store = join(home, "stores", `${id}.git`);
    if (await isThere.run({ input: { path: work } })) return { work, state, store, env };

    await mkdir(join(home, "stores"), { recursive: true });
    await make.run({
      input: { path: store, args: ["clone", "--quiet", "--mirror", repo] },
    });
    await git.run({ input: { args: ["-C", store, "fetch", "--quiet", "--prune"] } });
    await make.run({
      input: { path: work, args: ["clone", "--quiet", "--shared", store] },
    });
    return { work, state, store, env };
  },
});

export const folders = capsule({
  label: "folders",
  config: { home: home.required },
  exports: { open },
});
