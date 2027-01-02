import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

import { capsule, operation, resource, tag } from "@tinkered/core";
import { z } from "zod/mini";

import type { Thread } from "@/thread/shapes";

import { dirOf } from "./names";
import type { Once, Work } from "./runner";

// Each thread has its own folder, so two agents never write in one place. A folder is a small Git
// clone: it reads the old objects from the store of its repository, and writes only its own.

const home = tag<string>({ label: "folders.home" });

const onceSlot = tag<Once>({ label: "folders.once" });

/** What makes the closed places of this server. */
const runner = tag<"docker" | "bwrap">({ label: "folders.runner" });

type Env = Readonly<Record<string, string | undefined>>;

/** What Git gets in its environment. None: the same as this program. */
const gitEnv = tag<Env | undefined>({ label: "folders.gitEnv", default: undefined });

/** Git on this machine, with your settings and sign-in. */
const git = operation({
  label: "folders.git",
  input: z.object({ args: z.array(z.string()) }),
  depends: { gitEnv },
  run: async ({ gitEnv }, { input: { args }, signal }) => {
    // With no answer to ask for, it fails and does not wait for a password. And it never throws an
    // old object away: the folder of a thread can still need it.
    const flags = ["-c", "core.askPass=true", "-c", "gc.auto=0", "-c", "maintenance.auto=false"];
    const options = { signal, env: gitEnv, maxBuffer: 64 * 1024 * 1024 };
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
  readonly work: Work;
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
    const { id, moved, origin } = thread;
    const name = dirOf.run({ input: { id, moves: moved?.n } });
    // After a move, its agent goes on from the text. The session of its origin is too old.
    const from =
      origin && !moved && dirOf.run({ input: { id: origin.thread, moves: origin.moves } });
    return {
      // A folder of its own, or a layer over a base.
      plain: join(home, "threads", name),
      layer: join(home, "layers", name),
      state: join(home, "agents", name),
      own: join(home, "own", name),
      origin: from ? join(home, "agents", from) : undefined,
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
  input: z.object({ project: z.string(), repo: z.optional(z.string()) }),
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

/** The last fetch of each store: two at once stand in each other's way. */
const fetches = resource({
  label: "folders.fetches",
  factory: () => new Map<string, Promise<unknown>>(),
});

/** The store of the code has the branches that the repository has now. */
const fetched = operation({
  label: "folders.fetched",
  input: z.object({ code: z.string() }),
  depends: { git, fetches },
  run: async ({ git, fetches }, { input: { code } }) => {
    const args = ["-C", code, "fetch", "--quiet", "--prune"];
    const before = fetches.get(code) ?? Promise.resolve();
    const mine = before.catch(() => undefined).then(() => git.run({ input: { args } }));
    fetches.set(code, mine);

    await mine;
  },
});

/** What a folder calls `origin` is the repository of now. It matters where Git reads the store, and
 * not our gate: in a check, and in a command that is the agent. */
const renew = operation({
  label: "folders.renew",
  input: z.object({ project: z.string(), repo: z.string() }),
  depends: { storesOf, openStores, fetched },
  run: async ({ storesOf, openStores, fetched }, { input }) => {
    const { code = "", saves } = storesOf.run({ input });
    await openStores.run({ input: { repo: input.repo, code, saves } });
    await fetched.run({ input: { code } });
  },
});

/** The commits of its branches, as the store has them now. */
const tips = operation({
  label: "folders.tips",
  input: z.object({ project: z.string(), repo: z.string() }),
  depends: { storesOf, openStores, git },
  run: async ({ storesOf, openStores, git }, { input }): Promise<readonly string[]> => {
    const { code = "", saves } = storesOf.run({ input });
    await openStores.run({ input: { repo: input.repo, code, saves } });
    const args = ["-C", code, "for-each-ref", "--format=%(objectname)", "refs/heads"];
    return (await git.run({ input: { args } })).split("\n").filter(Boolean);
  },
});

/** The newest commit of a repository, and the store that has it. */
const newest = operation({
  label: "folders.newest",
  input: z.object({ project: z.string(), repo: z.string() }),
  depends: { storesOf, openStores, fetched, git },
  run: async ({ storesOf, openStores, fetched, git }, { input }) => {
    const { code = "", saves } = storesOf.run({ input });
    await openStores.run({ input: { repo: input.repo, code, saves } });
    await fetched.run({ input: { code } });
    return { code, commit: await git.run({ input: { args: ["-C", code, "rev-parse", "HEAD"] } }) };
  },
});

/** A base, for a thread that has no folder yet. */
export type Base = {
  /** Its files. Nobody writes there. */
  readonly files: string;
  /** The commit that it was made from, and the one that the thread starts with. */
  readonly made: string;
  readonly commit: string;
};

/** From the commit of a base to the newest one. Only the changed files go into the own layer. */
const TO_NEWEST = `set -eu
git fetch --quiet --prune origin
git remote set-head origin --auto > /dev/null
git reset --quiet --hard "$1"
shift
`;

const markShape = z.object({
  files: z.string(),
  layer: z.string(),
  runner: z._default(z.enum(["docker", "bwrap"]), "docker"),
});

/** The layers of a thread. None: it has a plain folder, or none yet. */
const layersOf = operation({
  label: "folders.layersOf",
  input: z.object({ layer: z.string() }),
  depends: { runner: runner.required },
  run: async (deps, { input: { layer } }): Promise<Work | undefined> => {
    const mark = await readFile(join(layer, "mark"), "utf8").catch(() => undefined);
    if (mark === undefined) return undefined;
    const { files, layer: own, runner } = markShape.parse(JSON.parse(mark));
    if (runner !== deps.runner) {
      // Each of them writes down in its own way what a thread deleted. The other cannot read it.
      throw new Error(
        `The files of this thread need TURNYARD_RUNNER=${runner}. Or branch it: a branch starts from its save.`,
      );
    }
    return { base: files, files: join(layer, own, "files"), work: join(layer, own, "work") };
  },
});

/** A new layer over a base. It counts when its mark is there. */
const layOver = operation({
  label: "folders.layOver",
  input: z.object({
    layer: z.string(),
    base: z.custom<Base>(),
    fill: z.custom<(work: Work, before: string) => Promise<void>>(),
  }),
  depends: { runner: runner.required },
  run: async ({ runner }, { input: { layer, base, fill }, random }): Promise<Work> => {
    const own = random.uuid();
    const work = {
      base: base.files,
      files: join(layer, own, "files"),
      work: join(layer, own, "work"),
    };
    for (const dir of [work.files, work.work]) await mkdir(dir, { recursive: true });
    await fill(work, base.made === base.commit ? "" : TO_NEWEST);

    const mark = join(layer, own, "mark");
    await writeFile(mark, JSON.stringify({ files: base.files, layer: own, runner }));
    await rename(mark, join(layer, "mark"));
    return work;
  },
});

/** A new folder with the newest commit of the repository. With none, it is empty. */
const fresh = operation({
  label: "folders.fresh",
  input: z.object({ work: z.string(), code: z.optional(z.string()), fill: fillShape }),
  depends: { fetched, make },
  run: async ({ fetched, make }, { input: { work, code, fill } }) => {
    if (code === undefined) {
      return make.run({ input: { path: work, args: ["init", "--quiet"], fill } });
    }

    await fetched.run({ input: { code } });
    // A save brings its own files.
    const files = fill ? ["--no-checkout"] : [];
    const args = ["clone", "--quiet", "--shared", ...files, code];
    return make.run({ input: { path: work, args, fill } });
  },
});

/** The files of a thread, when it has a folder on this machine. */
const workOf = operation({
  label: "folders.workOf",
  input: z.object({ plain: z.string(), layer: z.string() }),
  depends: { isThere, layersOf },
  run: async ({ isThere, layersOf }, { input: { plain, layer } }): Promise<Work | undefined> => {
    const there = await isThere.run({ input: { path: plain } });
    return there ? plain : layersOf.run({ input: { layer } });
  },
});

/** The save that a new folder starts from. None: it starts from the code alone. */
const startOf = operation({
  label: "folders.startOf",
  input: z.object({ thread: z.custom<Thread>() }),
  run: (_, { input: { thread } }) => (thread.moved ?? thread.origin ?? thread.parent)?.save,
});

/** The place of a thread. The first time, its folder is new, or it has the files of a save: the one
 * that the thread branched from, or its last one on another machine. */
const open = operation({
  label: "folders.open",
  input: z.object({ ...placeIn, image: z.string(), base: z.optional(z.custom<Base>()) }),
  depends: { startOf, fresh, workOf, layOver, nameOf, paths, openStores, once: onceSlot.required },
  run: async (deps, { input: { thread, repo, image, base } }): Promise<Place> => {
    const { plain, layer, ...all } = deps.paths.run({ input: { thread, repo } });
    const { state, own, saves, code } = all;
    for (const dir of [dirname(plain), state, own]) await mkdir(dir, { recursive: true });
    await deps.openStores.run({ input: { repo, code, saves } });

    const reads = code === undefined ? [saves] : [code, saves];
    // It can look at the save of another thread.
    const sees = { GIT_ALTERNATE_OBJECT_DIRECTORIES: join(saves, "objects") };
    const place = { ...all, reads, env: { ...(await deps.nameOf.run()), ...sees } };
    const work = await deps.workOf.run({ input: { plain, layer } });
    if (work !== undefined) return { ...place, work };

    const save = deps.startOf.run({ input: { thread } });
    const fill = async (half: Work, before: string) => {
      const script = before + (save ? FROM_SAVE : "");
      if (!script) return;
      const mounts = reads.map((path) => `${path}:${path}:ro`);
      // The script of a base reads a commit, and the one of a save takes that and a store.
      const args = before ? [base?.commit ?? "", save ?? "", saves] : [save ?? "", saves];
      await deps.once.run({ input: { image, work: half, mounts, script, args } });
    };
    if (base) return { ...place, work: await deps.layOver.run({ input: { layer, base, fill } }) };

    const fromSave = (half: string) => fill(half, "");
    await deps.fresh.run({ input: { work: plain, code, fill: save ? fromSave : undefined } });
    return { ...place, work: plain };
  },
});

/** The thread has a folder on this machine. */
const has = operation({
  label: "folders.has",
  input: z.object({ thread: z.custom<Thread>() }),
  depends: { paths, workOf },
  run: async ({ paths, workOf }, { input }) =>
    (await workOf.run({ input: paths.run({ input }) })) !== undefined,
});

export const folders = capsule({
  label: "folders",
  config: {
    home: home.required,
    /** Runs a script in a container: files of an agent never meet the Git of this machine. */
    runner: runner.required,
    once: onceSlot.required,
    gitEnv,
  },
  exports: { open, has, newest, renew, store, tips, git },
});
