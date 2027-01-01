import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { open as openFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

import { capsule, operation, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import type { Joined, Saved, Thread } from "@/thread/shapes";

import type { Place } from "./folders";
import { signOf } from "./names";
import type { Project } from "./projects";
import type { Once } from "./runner";

// A save is a Git commit of ours with all files of a thread. The folder belongs to the agent, and
// its Git settings can hold commands. So a container reads it, with an index and settings of ours,
// and the Git of this machine only gets the pack.

type PlaceOf = { thread: Thread; repo?: string | undefined; image: string };

const projectSlot = tag<Operation.Handle<Project, { name: string }>>({ label: "saves.project" });
const openSlot = tag<Operation.Handle<Promise<Place>, PlaceOf>>({ label: "saves.open" });

const hasSlot = tag<Operation.Handle<Promise<boolean>, { thread: Thread }>>({ label: "saves.has" });

const onceSlot = tag<Once>({ label: "saves.once" });

/** One save has less than this. */
const MOST = 4 * 1024 ** 3;

const LEFT = 20;

/** Our own Git folder, that reads the objects of all others. */
const OURS = `set -eu
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
theirs() { git --git-dir=/work/.git "$@" 2>/dev/null || true; }
head=$(theirs rev-parse --verify --quiet "HEAD^{commit}")
branch=$(theirs symbolic-ref --quiet --short HEAD)
git init --quiet --bare /tmp/ours
export GIT_DIR=/tmp/ours GIT_WORK_TREE=/work GIT_INDEX_FILE=/own/index
for dir in "$@"; do echo "$dir/objects"; done > /tmp/ours/objects/info/alternates
[ ! -d /work/.git/objects ] || echo /work/.git/objects >> /tmp/ours/objects/info/alternates
rm -f /own/index.lock /own/pack
`;

/** Writes the pack, and answers the commit and what stays behind. With nothing new, no words. */
const SAVE = `before=$1; also=$2; most=$3; shift 3
${OURS}
git add --all 2>/dev/null
tree=$(git write-tree)
words="turnyard: a save

head: $head
branch: $branch"
if [ -z "$also" ] && [ -n "$before" ] && [ "$(git rev-parse "$before^{tree}")" = "$tree" ] &&
  [ "$(git log -1 --format=%B "$before")" = "$words" ]; then exit 0; fi
parents=
for one in $head $before $also; do
  case " $parents " in *" $one "*) ;; *) parents="$parents -p $one" ;; esac
done
export GIT_AUTHOR_NAME=turnyard GIT_AUTHOR_EMAIL=save@turnyard
export GIT_COMMITTER_NAME=turnyard GIT_COMMITTER_EMAIL=save@turnyard
commit=$(git commit-tree "$tree" $parents -m "$words")
{
  echo "$commit"
  for dir in "$@"; do git --git-dir="$dir" for-each-ref --format="^%(objectname)"; done
} | git pack-objects --revs --stdout --delta-base-offset -q > /own/pack
echo "$commit"
{
  git ls-files --others --ignored --exclude-standard --directory
  git ls-files --stage | sed -n "s/^160000 [^\t]*\t//p"
} | head -n "$most"`;

/** Writes the difference of two trees into the folder: all of it, or nothing. */
const WRITE = `from=$1; to=$2; shift 2
${OURS}
git read-tree -m -u "$from" "$to"`;

const git = operation({
  label: "saves.git",
  input: z.object({ store: z.string(), args: z.array(z.string()) }),
  run: async (_, { input: { store, args }, signal }) => {
    const { stdout } = await promisify(execFile)("git", ["-C", store, ...args], {
      signal,
      maxBuffer: 64 * 1024 * 1024,
    });
    return stdout;
  },
});

/** Puts the pack into the store of the project, and gives the commit a name there. */
const keep = operation({
  label: "saves.keep",
  input: z.object({ place: z.custom<Place>(), name: z.string(), commit: z.string() }),
  depends: { git },
  run: async ({ git }, { input: { place, name, commit }, signal }) => {
    const { saves: store, own } = place;
    // Never what a link points to.
    const pack = await openFile(join(own, "pack"), constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const args = ["-C", store, "index-pack", "--stdin", "--strict", `--max-input-size=${MOST}`];
      const child = promisify(execFile)("git", args, { signal });
      const { stdin } = child.child;
      if (stdin) pack.createReadStream({ autoClose: false }).pipe(stdin);
      await child;
    } finally {
      await pack.close();
    }
    await rm(join(own, "pack"), { force: true });
    await git.run({
      input: { store, args: ["update-ref", `refs/saves/${name}/${commit}`, `${commit}^{commit}`] },
    });
  },
});

const commitShape = z.string().check(z.regex(/^[0-9a-f]{40,64}$/));

const inPlace = {
  thread: z.custom<Thread>(),
  image: z.string(),
  place: z.custom<Place>(),
  before: z.optional(z.string()),
  also: z.optional(z.string()),
};

/** Saves a folder that is there. None: nothing changed since the last one. */
const write = operation({
  label: "saves.write",
  input: z.object(inPlace),
  depends: { once: onceSlot.required, keep, signOf },
  run: async ({ once, keep, signOf }, { input }): Promise<Saved | undefined> => {
    const { thread, image, place, before = "", also = "" } = input;
    const { work, own, reads } = place;
    const mounts = [`${own}:/own`, ...reads.map((path) => `${path}:${path}:ro`)];
    const args = [before, also, String(LEFT), ...reads];
    const take = () =>
      once.run({ input: { image, work, looks: true, mounts, script: SAVE, args } });
    const said = await take().catch(async () => {
      // Its index can be broken. It is only there to be fast.
      await rm(join(own, "index"), { force: true });
      return take();
    });
    if (!said) return undefined;

    const [first, ...left] = said.split("\n");
    const commit = commitShape.parse(first);
    await keep.run({
      input: { place, name: signOf.run({ input: { id: thread.id } }), commit },
    });
    return { commit, left };
  },
});

const threadIn = { thread: z.custom<Thread>(), also: z.optional(z.string()) };

/** Saves the files of a thread after a run. `also` is a save whose work is in them now. */
const save = operation({
  label: "saves.save",
  input: z.object(threadIn),
  depends: {
    has: hasSlot.required,
    project: projectSlot.required,
    open: openSlot.required,
    write,
  },
  run: async ({ has, project, open, write }, { input: { thread, also } }) => {
    // An agent that works with no files, such as the script.
    if (!(await has.run({ input: { thread } }))) return undefined;

    const { repo, image } = project.run({ input: { name: thread.project } });
    const place = await open.run({ input: { thread, repo, image } });
    return write.run({ input: { thread, image, place, before: thread.saved, also } });
  },
});

/** The files of two saves together, or the places that both changed. */
const merge = operation({
  label: "saves.merge",
  input: z.object({ store: z.string(), ours: z.string(), theirs: z.string() }),
  run: async (_, { input: { store, ours, theirs }, signal }) => {
    const flags = ["--write-tree", "--allow-unrelated-histories", "--name-only", "--no-messages"];
    const args = ["-C", store, "merge-tree", ...flags, "-z", ours, theirs];
    const said = z.object({ code: z.literal(1), stdout: z.string() });

    const { code, stdout } = await promisify(execFile)("git", args, { signal }).then(
      (got) => ({ code: 0, stdout: got.stdout }),
      (error: unknown) => {
        const got = said.safeParse(error);
        if (!got.success) throw error;
        return got.data;
      },
    );
    const [tree = "", ...both] = stdout.split("\0").filter(Boolean);
    return { tree, both: code === 0 ? [] : [...new Set(both)] };
  },
});

/** Brings the work of a save into the folder of a thread: all files, or none. */
const bring = operation({
  label: "saves.bring",
  input: z.object({ thread: z.custom<Thread>(), from: z.string() }),
  depends: {
    project: projectSlot.required,
    open: openSlot.required,
    once: onceSlot.required,
    write,
    merge,
    git,
  },
  run: async (deps, { input: { thread, from: theirs } }): Promise<Joined> => {
    const { repo, image } = deps.project.run({ input: { name: thread.project } });
    const place = await deps.open.run({ input: { thread, repo, image } });
    const { work, own, reads, saves: store } = place;
    const before = thread.saved;
    const now = await deps.write.run({ input: { thread, image, place, before } });
    const ours = now?.commit ?? before;
    if (ours === undefined) throw new Error("This thread has no save.");

    const { tree, both } = await deps.merge.run({ input: { store, ours, theirs } });
    if (both.length) return { files: [], both, saved: now };

    const names = await deps.git.run({
      input: { store, args: ["diff-tree", "-r", "-z", "--name-only", ours, tree] },
    });
    const mounts = [`${own}:/own`, ...reads.map((path) => `${path}:${path}:ro`)];
    await deps.once.run({
      input: { image, work, mounts, script: WRITE, args: [ours, tree, ...reads] },
    });
    const saved = await deps.write.run({
      input: { thread, image, place, before: ours, also: theirs },
    });
    return { files: names.split("\0").filter(Boolean), both: [], saved: saved ?? now };
  },
});

export const saves = capsule({
  label: "saves",
  config: {
    project: projectSlot.required,
    /** The folder of a thread. `open` makes it. */
    open: openSlot.required,
    has: hasSlot.required,
    /** Runs a script in a container. */
    once: onceSlot.required,
  },
  exports: { save, bring },
});
