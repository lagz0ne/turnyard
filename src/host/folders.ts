import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

import { capsule, operation, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import type { Thread } from "@/thread/shapes";

// Each thread has its own folder, so two agents never write in one place. A folder is a small Git
// clone: it reads the old objects from the store of its repository, and writes only its own.

const home = tag<string>({ label: "folders.home" });

/** A short script in a container of its own. */
export type Once = Operation.Handle<
  Promise<string>,
  { image: string; mounts: string[]; script: string; args: string[] }
>;

const onceSlot = tag<Once>({ label: "folders.once" });

/** Git on this machine, with your settings and sign-in. */
const git = operation({
  label: "folders.git",
  input: z.object({ args: z.array(z.string()) }),
  run: async (_, { input: { args }, signal }) => {
    // With no answer to ask for, it fails and does not wait for a password. And it never throws an
    // old object away: the folder of a thread can still need it.
    const flags = ["-c", "core.askPass=true", "-c", "gc.auto=0", "-c", "maintenance.auto=false"];
    const options = { signal, maxBuffer: 64 * 1024 * 1024 };
    const { stdout } = await promisify(execFile)("git", [...flags, ...args], options).catch(
      (error: unknown) => {
        const said = z.object({ stderr: z.string() }).safeParse(error).data?.stderr.trim();
        // An address can have a password in it.
        throw new Error(
          said ? said.replaceAll(/\/\/[^/@\s]+@/g, "//").slice(0, 600) : "Git failed.",
        );
      },
    );
    return stdout.trim();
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

/** What a new folder gets before it counts. */
const fillShape = z.optional(z.custom<(half: string) => Promise<void>>());

/** Makes a folder beside its place and moves it there, so that a half one never counts. */
const make = operation({
  label: "folders.make",
  input: z.object({
    path: z.string(),
    args: z.array(z.string()),
    fill: fillShape,
  }),
  depends: { git, isThere },
  run: async ({ git, isThere }, { input: { path, args, fill }, random }) => {
    if (await isThere.run({ input: { path } })) return;

    const half = `${path}.${random.uuid()}`;
    try {
      await git.run({ input: { args: [...args, half] } });
      await fill?.(half);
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
  /** The same of the thread that it branched from. */
  readonly origin?: string | undefined;
  /** The address that its Git knows. None: it has no repository. */
  readonly code?: string | undefined;
  /** The Git store with the saves of its project. */
  readonly saves: string;
  /** What only the host writes for its saves. */
  readonly own: string;
  /** Its Git needs these folders to read. */
  readonly reads: readonly string[];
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

const placeIn = { thread: z.custom<Thread>(), repo: z.optional(z.string()) };

/** The name of a folder. A thread can have any name, also "..". */
const dirOf = operation({
  label: "folders.dirOf",
  input: z.object({ id: z.string() }),
  run: (_, { input: { id } }) => encodeURIComponent(id).replaceAll(".", "%2E"),
});

const hashOf = operation({
  label: "folders.hashOf",
  input: z.object({ text: z.string() }),
  run: (_, { input: { text } }) => createHash("sha256").update(text).digest("hex").slice(0, 16),
});

/** The two Git stores of a project. */
const storesOf = operation({
  label: "folders.storesOf",
  input: z.object({ project: z.string(), repo: z.optional(z.string()) }),
  depends: { home: home.required, hashOf },
  run: ({ home, hashOf }, { input: { project, repo } }) => {
    const code = repo === undefined ? undefined : hashOf.run({ input: { text: repo } });
    const saves = hashOf.run({ input: { text: JSON.stringify([project, repo]) } });
    return {
      // The code of the repository. Projects can share it.
      code: code && join(home, "stores", `${code}.git`),
      // The saves. Only the threads of one project see them.
      saves: join(home, "saves", `${saves}.git`),
    };
  },
});

/** The names of its folders. None of them has to be there. */
const paths = operation({
  label: "folders.paths",
  input: z.object(placeIn),
  depends: { home: home.required, dirOf, storesOf },
  run: ({ home, dirOf, storesOf }, { input: { thread, repo } }) => {
    const name = dirOf.run({ input: { id: thread.id } });
    const from = thread.origin && dirOf.run({ input: { id: thread.origin.thread } });
    return {
      work: join(home, "threads", name),
      state: join(home, "agents", name),
      own: join(home, "own", name),
      origin: from && join(home, "agents", from),
      ...storesOf.run({ input: { project: thread.project, repo } }),
    };
  },
});

/** The two stores that the folders of a project read. */
const openStores = operation({
  label: "folders.openStores",
  input: z.object({
    repo: z.optional(z.string()),
    code: z.optional(z.string()),
    saves: z.string(),
  }),
  depends: { make, isThere },
  run: async ({ make, isThere }, { input: { repo, code, saves } }) => {
    if (repo !== undefined && code !== undefined) {
      await mkdir(dirname(code), { recursive: true });
      await make.run({ input: { path: code, args: ["clone", "--quiet", "--mirror", repo] } });
    }

    if (await isThere.run({ input: { path: saves } })) return;
    await mkdir(dirname(saves), { recursive: true });
    const args = ["init", "--quiet", "--bare"];
    const fill = async (half: string) => {
      if (code === undefined) return;
      await writeFile(join(half, "objects", "info", "alternates"), `${code}/objects\n`);
    };
    await make.run({ input: { path: saves, args, fill } });
  },
});

/** The store with the saves of a project. It reads the code of the repository too. */
const store = operation({
  label: "folders.store",
  input: z.object({ project: z.string(), repo: z.string() }),
  depends: { storesOf, openStores },
  run: async ({ storesOf, openStores }, { input }) => {
    const all = storesOf.run({ input });
    await openStores.run({ input: { ...all, repo: input.repo } });
    return all.saves;
  },
});

/** The files and the Git state of a save, in a new clone. */
const FROM_SAVE = `set -eu
save=$1
export GIT_ALTERNATE_OBJECT_DIRECTORIES=$2/objects
word() { git log -1 --format=%B "$save" | sed -n "s/^$1: //p"; }
head=$(word head)
branch=$(word branch)
[ -z "$branch" ] || git symbolic-ref HEAD "refs/heads/$branch"
if [ -n "$head" ]; then
  if [ -n "$branch" ]; then git update-ref "refs/heads/$branch" "$head"; else git update-ref --no-deref HEAD "$head"; fi
fi
git read-tree -u --reset "$save"
if [ -n "$head" ]; then git read-tree "$head"; else git read-tree --empty; fi
git update-index -q --refresh || true`;

/** A new folder with the newest commit of the repository. With none, it is empty. */
const fresh = operation({
  label: "folders.fresh",
  input: z.object({ work: z.string(), code: z.optional(z.string()), fill: fillShape }),
  depends: { git, make },
  run: async ({ git, make }, { input: { work, code, fill } }) => {
    if (code === undefined) {
      return make.run({ input: { path: work, args: ["init", "--quiet"], fill } });
    }

    await git.run({ input: { args: ["-C", code, "fetch", "--quiet", "--prune"] } });
    // A save brings its own files.
    const files = fill ? ["--no-checkout"] : [];
    const args = ["clone", "--quiet", "--shared", ...files, code];
    return make.run({ input: { path: work, args, fill } });
  },
});

/** The place of a thread. The first time, its folder is new, or it has the files of the save that
 * the thread branched from. */
const open = operation({
  label: "folders.open",
  input: z.object({ ...placeIn, image: z.string() }),
  depends: { fresh, isThere, nameOf, paths, openStores, once: onceSlot.required },
  run: async (deps, { input: { thread, repo, image } }): Promise<Place> => {
    const all = deps.paths.run({ input: { thread, repo } });
    const { work, state, own, saves, code } = all;
    for (const dir of [dirname(work), state, own]) await mkdir(dir, { recursive: true });
    await deps.openStores.run({ input: { repo, code, saves } });

    const reads = code === undefined ? [saves] : [code, saves];
    // It can look at the save of another thread.
    const sees = { GIT_ALTERNATE_OBJECT_DIRECTORIES: join(saves, "objects") };
    const place = { ...all, reads, env: { ...(await deps.nameOf.run()), ...sees } };
    if (await deps.isThere.run({ input: { path: work } })) return place;

    const save = thread.origin?.save;
    const fromSave = async (half: string) => {
      const mounts = [`${half}:/work`, ...reads.map((path) => `${path}:${path}:ro`)];
      const args = [save ?? "", saves];
      await deps.once.run({ input: { image, mounts, script: FROM_SAVE, args } });
    };
    await deps.fresh.run({ input: { work, code, fill: save ? fromSave : undefined } });
    return place;
  },
});

/** The thread has a folder on this machine. */
const has = operation({
  label: "folders.has",
  input: z.object({ thread: z.custom<Thread>() }),
  depends: { paths, isThere },
  run: ({ paths, isThere }, { input }) =>
    isThere.run({ input: { path: paths.run({ input }).work } }),
});

export const folders = capsule({
  label: "folders",
  config: {
    home: home.required,
    /** Runs a script in a container: files of an agent never meet the Git of this machine. */
    once: onceSlot.required,
  },
  exports: { open, has, store, git },
});
